import { ModelMenu } from "./ModelMenu.js";
import { ComposerImages } from "./ComposerImages.js";
import {
  EMPTY_DRAFT,
  MAX_DRAFT_IMAGE_BYTES,
  imageBytes,
} from "../core/composer.js";
import {
  ComposerMenu,
  fitComposerPanel,
  moveMenuFocus,
} from "./ComposerMenu.js";
import { ImageInputError, readComposerImages } from "./composer-images.js";
import DOMPurify from "isomorphic-dompurify";
import { Marked, Renderer } from "marked";
import {
  Component,
  createContext,
  memo,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createChat } from "../core/chat-controller.js";
import type {
  ComposerAction,
  ChatActivity,
  ChatContextActivity,
  ChatController,
  ChatConfigOption,
  ChatMessage,
  ChatOptions,
  ChatSnapshot,
  ChatToolCall,
  ContentBlock,
  ElicitationInteraction,
  PermissionInteraction,
  SessionInfo,
} from "../core/types.js";
import { defaultLabels } from "./types.js";
import type {
  ChatLabels,
  ChatProps,
  ChatRootProps,
  ToolActivityRenderer,
} from "./types.js";
import type {
  SessionDecoration,
  SessionOrganization,
} from "../presentation.js";
import { MessageActions } from "./MessageActions.js";
import { BuiltInToolBody } from "./ToolBlocks.js";
import { formatToolValue } from "./tool-block-model.js";

interface ChatContextValue {
  readonly sessionOrganization?: SessionOrganization | undefined;
  readonly controller: ChatController;
  readonly snapshot: ChatSnapshot;
  readonly labels: ChatLabels;
  readonly toolActivityRenderer?: ToolActivityRenderer | undefined;
  readonly actionError?: string | undefined;
  readonly runAction: (operation: () => Promise<unknown>) => void;
  readonly ids: {
    readonly instance: string;
    readonly sessionsTitle: string;
  };
}

const ChatContext = createContext<ChatContextValue | undefined>(undefined);
const controllerKeys = new WeakMap<ChatController, number>();
let controllerKeyCounter = 0;

const CONNECTING_SNAPSHOT: ChatSnapshot = {
  draft: EMPTY_DRAFT,
  promptCapabilities: { image: false, audio: false, embeddedContext: false },
  phase: "connecting",
  loadedSessions: [],
  sessionTrail: [],
  historyGap: false,
  activities: [],
  configOptions: [],
  commands: [],
  contextSelection: {
    items: [],
    canAdd: false,
    canRemove: false,
    busy: false,
  },
  interactions: [],
  authMethods: [],
  capabilities: {
    listSessions: false,
    loadSession: false,
    resumeSession: false,
    closeSession: false,
    deleteSession: false,
  },
};

const CONNECTING_CONTROLLER: ChatController = {
  setDraft() {},
  appendDraft() {},
  addDraftImages() {},
  removeDraftImage() {},
  selectCommand() {},
  recoverDraft() {},
  refreshComposerActions() {},
  getComposerActions: () => [],
  async runComposerAction() {
    return false;
  },
  sendDraft() {
    throw new Error("The chat session is still connecting");
  },
  ready: new Promise<void>(() => undefined),
  getSnapshot: () => CONNECTING_SNAPSHOT,
  subscribe: () => () => undefined,
  appendNotice: () => false,
  send() {
    throw new Error("The chat session is still connecting");
  },
  async cancel() {},
  async addContext() {},
  async removeContext() {},
  async reconnect() {},
  async newSession() {},
  async listSessions() {
    return { sessions: [] };
  },
  async openSession() {},
  async openChildSession() {},
  async openAncestorSession() {},
  async closeSession() {},
  async deleteSession() {},
  async setConfigOption() {},
  async authenticate() {},
  async logout() {},
  respondPermission: () => false,
  respondElicitation: () => false,
  async destroy() {},
};

function useChatContext(macro: string): ChatContextValue {
  const value = useContext(ChatContext);
  if (!value) {
    throw new Error(`pretty-aui: ${macro} must be rendered inside a ChatRoot.`);
  }
  return value;
}

/**
 * Renders the normalized chat timeline and ACP interactions.
 *
 * A controller created from `options` is destroyed on unmount. A controller
 * passed through `controller` remains owned by the caller.
 */
export function Chat(props: ChatProps) {
  return (
    <ChatRoot {...props}>
      <ChatHeader />
      <ChatTranscript />
      <ChatInteractions />
      <ChatComposer />
    </ChatRoot>
  );
}

/** Owns or borrows one controller and provides one snapshot subscription. */
export function ChatRoot(props: ChatRootProps) {
  if ("controller" in props) {
    const { controller, ...presentation } = props;
    return (
      <SubscribedChatRoot
        key={controllerKey(controller)}
        {...presentation}
        controller={controller}
      />
    );
  }

  const { options, ...presentation } = props;
  return <OwnedChatRoot {...presentation} options={options} />;
}

type RootPresentationProps = Omit<ChatRootProps, "controller" | "options">;

function OwnedChatRoot(
  props: RootPresentationProps & { readonly options: ChatOptions },
) {
  const { options, ...presentation } = props;
  const immutableOptions = useRef(options);
  const [controller, setController] = useState<ChatController>();

  useEffect(() => {
    const ownedController = createChat(immutableOptions.current);
    setController(ownedController);
    return () => {
      void ownedController.destroy();
    };
  }, []);

  if (!controller) {
    return (
      <SubscribedChatRoot
        key="connecting"
        {...presentation}
        controller={CONNECTING_CONTROLLER}
      />
    );
  }

  return (
    <SubscribedChatRoot
      key={controllerKey(controller)}
      {...presentation}
      controller={controller}
    />
  );
}

function SubscribedChatRoot(
  props: RootPresentationProps & { readonly controller: ChatController },
) {
  const { controller } = props;
  const snapshot = useSyncExternalStore(
    useCallback(
      (listener) => subscribeOnAnimationFrame(controller, listener),
      [controller],
    ),
    useCallback(() => controller.getSnapshot(), [controller]),
    useCallback(() => controller.getSnapshot(), [controller]),
  );
  const labels = useMemo(
    () => ({ ...defaultLabels, ...props.labels }),
    [props.labels],
  );
  const id = useId().replaceAll(":", "");
  const [actionError, setActionError] = useState<string>();
  const runAction = useCallback((operation: () => Promise<unknown>) => {
    setActionError(undefined);
    void operation().catch((reason: unknown) => {
      setActionError(reason instanceof Error ? reason.message : String(reason));
    });
  }, []);
  const colorScheme = props.colorScheme ?? "system";
  const surface = props.surface ?? "inline";
  const value = useMemo<ChatContextValue>(
    () => ({
      controller,
      snapshot,
      labels,
      sessionOrganization: props.sessionOrganization,
      toolActivityRenderer: props.toolActivityRenderer,
      actionError,
      runAction,
      ids: {
        instance: `paui-${id}`,
        sessionsTitle: `paui-${id}-sessions-title`,
      },
    }),
    [
      actionError,
      controller,
      id,
      labels,
      props.sessionOrganization,
      props.toolActivityRenderer,
      runAction,
      snapshot,
    ],
  );

  return (
    <section
      className={["pretty-aui", props.className].filter(Boolean).join(" ")}
      data-pretty-aui-slot="root"
      data-surface={surface}
      data-scheme={colorScheme}
      data-phase={snapshot.phase}
      style={props.style}
      aria-label={snapshot.agentName ?? labels.assistantName}
    >
      <ChatContext.Provider value={value}>
        {props.children}
      </ChatContext.Provider>
    </section>
  );
}

const SESSION_DATE_FORMAT = new Intl.DateTimeFormat(undefined, {
  dateStyle: "long",
  timeStyle: "medium",
});
const EMPTY_DECORATIONS: ReadonlyMap<string, SessionDecoration> = new Map();

function applyDecoration(
  rows: Map<string, SessionDecoration>,
  id: string,
  row: SessionDecoration | null,
) {
  if (row) rows.set(id, row);
  else rows.delete(id);
}

/** Renders session identity, protocol state, new-session, and history actions. */
export function ChatHeader() {
  const { controller, snapshot, labels, runAction, sessionOrganization } =
    useChatContext("ChatHeader");
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [organization, setOrganization] = useState<{
    adapter: SessionOrganization;
    rows?: ReadonlyMap<string, SessionDecoration> | undefined;
    error?: string;
  }>();
  const pendingRead = useRef<{
    adapter: SessionOrganization;
    writes: Map<string, SessionDecoration | null>;
  } | null>(null);
  const cached =
    organization?.adapter === sessionOrganization ? organization : undefined;
  const decorations = cached?.rows ?? EMPTY_DECORATIONS;
  const refreshOrganization = useCallback(async () => {
    if (
      !sessionOrganization ||
      pendingRead.current?.adapter === sessionOrganization
    )
      return;
    const read = {
      adapter: sessionOrganization,
      writes: new Map<string, SessionDecoration | null>(),
    };
    pendingRead.current = read;
    try {
      const rows = await read.adapter.list();
      if (pendingRead.current !== read) return;
      const next = new Map(rows.map((row) => [row.sessionId, row]));
      // A slow list response can arrive after a successful local edit.
      for (const [id, row] of read.writes) applyDecoration(next, id, row);
      setOrganization({ adapter: read.adapter, rows: next });
    } catch (reason) {
      if (pendingRead.current !== read) return;
      setOrganization((previous) => ({
        adapter: read.adapter,
        rows: previous?.adapter === read.adapter ? previous.rows : undefined,
        error: reason instanceof Error ? reason.message : String(reason),
      }));
    } finally {
      if (pendingRead.current === read) pendingRead.current = null;
    }
  }, [sessionOrganization]);
  useEffect(() => {
    void refreshOrganization();
    return () => {
      pendingRead.current = null;
    };
  }, [refreshOrganization]);
  const updateDecoration = cached?.rows
    ? async (
        session: SessionInfo,
        changes: Pick<SessionDecoration, "alias" | "pinned" | "archived">,
      ) => {
        const row = await cached.adapter.patch(session, changes);
        const read = pendingRead.current;
        if (read?.adapter === cached.adapter)
          read.writes.set(session.sessionId, row);
        setOrganization((previous) => {
          if (!previous?.rows || previous.adapter !== cached.adapter)
            return previous;
          const rows = new Map(previous.rows);
          applyDecoration(rows, session.sessionId, row);
          return { ...previous, rows };
        });
      }
    : undefined;
  const currentTitle =
    decorations.get(snapshot.sessionId ?? "")?.alias ||
    (snapshot.sessionTitle ?? labels.sessionUntitled);
  const parent = snapshot.sessionTrail.at(-1);
  const canCreateSession =
    snapshot.protocolVersion !== undefined &&
    snapshot.phase !== "connecting" &&
    snapshot.phase !== "auth_required" &&
    snapshot.phase !== "closed" &&
    snapshot.loadedSessions.length < 16;
  return (
    <>
      <header className="paui-header" data-pretty-aui-slot="header">
        <div
          className={`paui-identity${parent ? " paui-identity--child" : ""}`}
        >
          <span
            className="paui-presence"
            data-phase={snapshot.phase}
            aria-hidden="true"
          />
          {parent ? (
            <div
              className="paui-lineage"
              data-depth={snapshot.sessionTrail.length}
            >
              <button
                className="paui-lineage__back"
                type="button"
                disabled={snapshot.phase !== "idle"}
                aria-label={labels.backToSession(
                  parent.title ?? parent.sessionId,
                )}
                onClick={() =>
                  runAction(() =>
                    controller.openAncestorSession(parent.sessionId),
                  )
                }
              >
                <BackIcon />
              </button>
              <div className="paui-lineage__titles">
                {snapshot.sessionTrail.map((ancestor) => {
                  const title = ancestor.title ?? ancestor.sessionId;
                  return (
                    <span
                      className="paui-lineage__ancestor"
                      key={ancestor.sessionId}
                    >
                      <button
                        type="button"
                        disabled={snapshot.phase !== "idle"}
                        onClick={() =>
                          runAction(() =>
                            controller.openAncestorSession(ancestor.sessionId),
                          )
                        }
                      >
                        {title}
                      </button>
                      <span aria-hidden="true">/</span>
                    </span>
                  );
                })}
                <strong>{currentTitle}</strong>
              </div>
              <span className="paui-protocol">
                {snapshot.protocolVersion
                  ? `ACP v${snapshot.protocolVersion}`
                  : snapshot.phase}
              </span>
            </div>
          ) : (
            <div>
              <strong>{currentTitle}</strong>
              <span className="paui-protocol">
                {snapshot.protocolVersion
                  ? `ACP v${snapshot.protocolVersion}`
                  : snapshot.phase}
              </span>
            </div>
          )}
        </div>
        <div className="paui-header__actions">
          {snapshot.usage ? (
            <span className="paui-usage">
              {labels.usage(snapshot.usage.used, snapshot.usage.size)}
            </span>
          ) : null}
          {snapshot.capabilities.listSessions ||
          sessionOrganization ||
          snapshot.loadedSessions.length > 1 ? (
            <button
              className="paui-icon-button"
              type="button"
              onClick={() => {
                setSessionsOpen(true);
                void refreshOrganization();
              }}
            >
              <HistoryIcon />
              <span className="paui-sr-only">{labels.sessions}</span>
            </button>
          ) : null}
          <button
            className="paui-icon-button"
            type="button"
            disabled={!canCreateSession}
            onClick={() => runAction(() => controller.newSession())}
          >
            <NewChatIcon />
            <span className="paui-sr-only">{labels.newChat}</span>
          </button>
        </div>
      </header>
      {sessionsOpen ? (
        <SessionDrawer
          controller={controller}
          snapshot={snapshot}
          labels={labels}
          decorations={decorations}
          organizationError={cached?.error}
          updateDecoration={updateDecoration}
          onClose={() => setSessionsOpen(false)}
        />
      ) : null}
    </>
  );
}

/** Renders normalized conversation history and owns transcript scrolling. */
export function ChatTranscript() {
  const { snapshot, labels, toolActivityRenderer } =
    useChatContext("ChatTranscript");
  const scrollerRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const sessionKey = sessionCacheKey(snapshot);
  const sessionRef = useRef(sessionKey);
  const sessionScrollRef = useRef(
    new Map<
      string | undefined,
      { readonly top: number; readonly pinned: boolean }
    >(),
  );
  const [pinned, setPinned] = useState(true);
  const scrollToBottom = useCallback((behavior: ScrollBehavior = "auto") => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    if (typeof scroller.scrollTo === "function") {
      scroller.scrollTo({ top: scroller.scrollHeight, behavior });
    } else {
      scroller.scrollTop = scroller.scrollHeight;
    }
    lastScrollTopRef.current = scroller.scrollTop;
    pinnedRef.current = true;
    setPinned(true);
  }, []);
  const updatePinned = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const distance =
      scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    const movedUp = scroller.scrollTop < lastScrollTopRef.current - 1;
    const next = distance <= 24 ? true : movedUp ? false : pinnedRef.current;
    lastScrollTopRef.current = scroller.scrollTop;
    pinnedRef.current = next;
    sessionScrollRef.current.set(sessionKey, {
      top: scroller.scrollTop,
      pinned: next,
    });
    setPinned(next);
  }, [sessionKey]);

  useLayoutEffect(() => {
    const previousSessionKey = sessionRef.current;
    if (previousSessionKey === sessionKey) return;
    const scroller = scrollerRef.current;
    if (!scroller) return;
    sessionScrollRef.current.set(previousSessionKey, {
      top: scroller.scrollTop,
      pinned: pinnedRef.current,
    });
    sessionRef.current = sessionKey;
    const restored = sessionScrollRef.current.get(sessionKey);
    if (restored) {
      scroller.scrollTop = restored.top;
      lastScrollTopRef.current = restored.top;
      pinnedRef.current = restored.pinned;
      setPinned(restored.pinned);
    } else {
      scrollToBottom();
    }
  }, [scrollToBottom, sessionKey]);

  useLayoutEffect(() => {
    if (pinnedRef.current) scrollToBottom();
  }, [scrollToBottom, snapshot.activities, snapshot.historyGap]);

  useEffect(() => {
    const content = contentRef.current;
    if (!content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (pinnedRef.current) scrollToBottom();
    });
    observer.observe(content);
    if (scrollerRef.current) observer.observe(scrollerRef.current);
    return () => observer.disconnect();
  }, [scrollToBottom]);

  const turns = useMemo(
    () => groupTurns(snapshot.activities),
    [snapshot.activities],
  );
  const [disclosures, setDisclosures] = useState(
    () =>
      new Map<
        string | undefined,
        { instance: string | undefined; turns: Set<string> }
      >(),
  );
  const saved = disclosures.get(snapshot.sessionId);
  const expandedTurns =
    saved?.instance === snapshot.sessionInstanceId ? saved?.turns : undefined;
  const toggleTurn = (id: string) => {
    // Retain only loaded sessions and turns still present, on a user toggle
    // rather than scanning retained disclosures on every streaming update.
    const next = new Map(disclosures);
    for (const session of next.keys()) {
      if (
        session !== snapshot.sessionId &&
        !snapshot.loadedSessions.some((row) => row.sessionId === session)
      )
        next.delete(session);
    }
    const ids = new Set(
      turns
        .filter((turn) => expandedTurns?.has(turn.id))
        .map((turn) => turn.id),
    );
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    if (ids.size)
      next.set(snapshot.sessionId, {
        instance: snapshot.sessionInstanceId,
        turns: ids,
      });
    else next.delete(snapshot.sessionId);
    setDisclosures(next);
  };
  const turnActive =
    snapshot.phase === "running" ||
    snapshot.phase === "awaiting_user" ||
    snapshot.phase === "cancelling";
  return (
    <>
      <main
        ref={scrollerRef}
        className="paui-body"
        data-pretty-aui-slot="transcript"
        tabIndex={0}
        onScroll={updatePinned}
      >
        <div className="paui-transcript" ref={contentRef}>
          {snapshot.historyGap ? (
            <aside className="paui-notice" role="status">
              <InfoIcon />
              <div>
                <strong>{labels.historyGapTitle}</strong>
                <span>{labels.historyGap}</span>
              </div>
            </aside>
          ) : null}
          {!snapshot.activities.length ? (
            <div className="paui-empty">
              <SparkIcon />
              <strong>{labels.emptyTitle}</strong>
              <p>{labels.emptyDescription}</p>
            </div>
          ) : null}
          {turns.map((turn, index) => (
            <TurnGroup
              key={sessionKey + turn.id}
              turn={turn}
              followedByTurn={index < turns.length - 1}
              labels={labels}
              expanded={expandedTurns?.has(turn.id) ?? false}
              onToggle={toggleTurn}
              toolActivityRenderer={toolActivityRenderer}
              active={turnActive && index === turns.length - 1}
            />
          ))}
        </div>
      </main>
      {!pinned ? (
        <div className="paui-to-bottom-row">
          <button
            className="paui-to-bottom"
            type="button"
            onClick={() => scrollToBottom("smooth")}
            aria-label={labels.scrollToLatest}
          >
            <DownIcon />
          </button>
        </div>
      ) : null}
    </>
  );
}

/** Renders authentication, ACP interactions, and reconnectable errors. */
export function ChatInteractions() {
  const { controller, snapshot, labels, actionError, runAction } =
    useChatContext("ChatInteractions");
  const interactionsRef = useRef<HTMLDivElement>(null);
  const interactionIdentity = snapshot.interactions
    .map((interaction) => interaction.id)
    .join("\u0000");
  useEffect(() => {
    if (!snapshot.interactions.length) return;
    const root = interactionsRef.current;
    if (!root) return;
    const activeElement = activeElementFor(root);
    if (activeElement && root.contains(activeElement)) return;
    root.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)?.focus();
  }, [interactionIdentity, snapshot.interactions.length]);
  return (
    <div
      ref={interactionsRef}
      className="paui-interactions"
      data-pretty-aui-slot="interactions"
    >
      {snapshot.phase === "auth_required" ? <AuthPanel /> : null}
      {snapshot.interactions.map((interaction) =>
        interaction.type === "permission" ? (
          <PermissionCard
            key={interaction.id}
            interaction={interaction}
            controller={controller}
            labels={labels}
          />
        ) : (
          <ElicitationCard
            key={interaction.id}
            interaction={interaction}
            controller={controller}
            labels={labels}
          />
        ),
      )}
      {snapshot.error ? (
        <aside className="paui-error" role="alert">
          <div>
            <strong>{labels.error}</strong>
            <span>{snapshot.error.message}</span>
          </div>
          {snapshot.error.retryable ? (
            <button
              type="button"
              onClick={() => runAction(() => controller.reconnect())}
            >
              {labels.retry}
            </button>
          ) : null}
        </aside>
      ) : null}
      {actionError && !snapshot.error ? (
        <aside className="paui-error" role="alert">
          <div>
            <strong>{labels.error}</strong>
            <span>{actionError}</span>
          </div>
        </aside>
      ) : null}
    </div>
  );
}

interface TranscriptTurn {
  id: string;
  user?: ChatMessage;
  answer?: ChatMessage;
  last?: ChatActivity;
  steps: number;
  groups: { notice: boolean; activities: ChatActivity[] }[];
}

// Notices keep their own flow rows without breaking the surrounding turn.
function groupTurns(activities: readonly ChatActivity[]): TranscriptTurn[] {
  const turns: TranscriptTurn[] = [];
  let turn: TranscriptTurn | undefined;
  for (const activity of activities) {
    const user = activity.type === "message" && activity.role === "user";
    if (user || !turn) {
      turn = { id: activity.id, steps: 0, groups: [] };
      turns.push(turn);
      if (user) {
        turn.user = activity;
        turn.groups.push({ notice: false, activities: [] });
        continue;
      }
    }
    const notice = activity.type === "notice";
    let group = turn.groups.at(-1);
    if (!group || group.notice !== notice) {
      group = { notice, activities: [] };
      turn.groups.push(group);
    }
    group.activities.push(activity);
    if (!notice) {
      turn.steps++;
      turn.last = activity;
      if (activity.type === "message" && activity.role === "assistant")
        turn.answer = activity;
    }
  }
  return turns;
}

function TurnGroup({
  turn,
  followedByTurn,
  active,
  labels,
  toolActivityRenderer,
  expanded,
  onToggle,
}: {
  turn: TranscriptTurn;
  followedByTurn: boolean;
  active: boolean;
  labels: ChatLabels;
  toolActivityRenderer?: ToolActivityRenderer | undefined;
  expanded: boolean;
  onToggle: (id: string) => void;
}) {
  const { user, answer } = turn;
  const fold =
    !active &&
    user &&
    answer &&
    turn.steps > 1 &&
    (answer.replayCompleted ??
      (answer.timestamp !== undefined ||
        (followedByTurn &&
          user.timestamp === undefined &&
          turn.last === answer)));
  const seconds =
    fold && user.timestamp !== undefined && answer.timestamp !== undefined
      ? Math.max(0, Math.floor((answer.timestamp - user.timestamp) / 1000))
      : undefined;
  const row = (activity: ChatActivity) => (
    <ActivityRow
      key={activity.id}
      activity={activity}
      labels={labels}
      toolActivityRenderer={toolActivityRenderer}
      running={active && activity === turn.last}
      showMessageActions={!active && activity === answer}
    />
  );
  return (
    <>
      {turn.groups.map((group, index) => {
        if (group.notice)
          return (
            <div className="paui-notice-group" key={index}>
              {group.activities.map(row)}
            </div>
          );
        const visible =
          fold && !expanded
            ? group.activities.includes(answer)
              ? row(answer)
              : null
            : group.activities.map(row);
        if (index > 0 && !visible) return null;
        return (
          <article className="paui-turn" key={index}>
            {index === 0 && user && (
              <MessageView message={user} labels={labels} showActions />
            )}
            {(group.activities.length > 0 || fold) && (
              <div className="paui-activities">
                {index === 0 && fold && (
                  <button
                    type="button"
                    className="paui-turn-summary"
                    aria-expanded={expanded}
                    onClick={() => onToggle(turn.id)}
                  >
                    {labels.turnCompleted(seconds)}{" "}
                    <span aria-hidden="true">{expanded ? "⌃" : "⌄"}</span>
                  </button>
                )}
                {visible}
              </div>
            )}
          </article>
        );
      })}
    </>
  );
}

const ActivityRow = memo(function ActivityRow({
  activity,
  labels,
  toolActivityRenderer,
  running,
  showMessageActions,
}: {
  activity: ChatActivity;
  labels: ChatLabels;
  toolActivityRenderer?: ToolActivityRenderer | undefined;
  running: boolean;
  showMessageActions: boolean;
}) {
  return (
    <div
      className="paui-activity"
      data-pretty-aui-slot="activity"
      data-kind={
        activity.type === "message"
          ? activity.role
          : activity.type === "tool" && activity.subagent
            ? "subagent"
            : activity.type
      }
      data-level={activity.type === "notice" ? activity.level : undefined}
      data-status={activityStatus(activity)}
    >
      <ActivityView
        activity={activity}
        labels={labels}
        toolActivityRenderer={toolActivityRenderer}
        running={running}
        showMessageActions={showMessageActions}
      />
    </div>
  );
});

function ActivityView({
  activity,
  labels,
  toolActivityRenderer,
  running,
  showMessageActions,
}: {
  activity: ChatActivity;
  labels: ChatLabels;
  toolActivityRenderer?: ToolActivityRenderer | undefined;
  running: boolean;
  showMessageActions: boolean;
}) {
  switch (activity.type) {
    case "message":
      return (
        <MessageView
          message={activity}
          labels={labels}
          running={running}
          showActions={showMessageActions}
        />
      );
    case "context":
      return <ContextActivity activity={activity} labels={labels} />;
    case "notice":
      return (
        <div
          className="paui-host-notice"
          role={activity.level === "error" ? "alert" : "status"}
        >
          <span className="paui-host-notice__icon" aria-hidden="true">
            {activity.level === "error" ? <WarningIcon /> : <InfoIcon />}
          </span>
          <span>{activity.text}</span>
        </div>
      );
    case "tool":
      if (activity.subagent) {
        return (
          <SubagentActivity
            tool={activity}
            labels={labels}
            renderer={toolActivityRenderer}
          />
        );
      }
      return (
        <details
          className="paui-disclosure paui-tool"
          data-state={activity.status}
        >
          <summary className="paui-flow-summary">
            <DisclosureLeading icon={<ToolKindIcon kind={activity.kind} />} />
            <span className="paui-flow-title">
              {flowTitle(activity.kind, labels.tool)}
            </span>
            <span className="paui-flow-separator" aria-hidden="true" />
            <span className="paui-flow-preview">{activity.title}</span>
            <span className="paui-sr-only">{activity.status}</span>
          </summary>
          <div className="paui-disclosure__body">
            <ToolBody
              tool={activity}
              labels={labels}
              renderer={toolActivityRenderer}
            />
          </div>
        </details>
      );
    case "plan":
      return (
        <details className="paui-disclosure paui-plan" open>
          <summary>
            <PlanIcon />
            <span>{labels.plan}</span>
            <StatusBadge status={planStatus(activity.entries)} />
          </summary>
          <ol className="paui-plan__list">
            {activity.entries.map((entry, index) => (
              <li key={`${entry.content}-${index}`} data-status={entry.status}>
                <span className="paui-plan__mark" aria-hidden="true" />
                <span>{entry.content}</span>
              </li>
            ))}
          </ol>
        </details>
      );
    case "terminal":
      return (
        <details className="paui-disclosure paui-terminal">
          <summary>
            <TerminalIcon />
            <span>{activity.title}</span>
            <StatusBadge
              status={activity.exited ? "completed" : "in_progress"}
            />
          </summary>
          <pre>{activity.output}</pre>
        </details>
      );
    case "unsupported":
      return (
        <div className="paui-unsupported">
          {labels.unsupportedContent(activity.kind)}
        </div>
      );
  }
}

function ContextActivity({
  activity,
  labels,
}: {
  readonly activity: ChatContextActivity;
  readonly labels: ChatLabels;
}) {
  return (
    <details className="paui-disclosure paui-context-injection">
      <summary className="paui-flow-summary">
        <DisclosureLeading icon={<ContextIcon />} />
        <span className="paui-flow-title">{labels.contextInjection}</span>
        <span className="paui-flow-separator" aria-hidden="true" />
        <span className="paui-flow-preview">{activity.label}</span>
      </summary>
      <div className="paui-context-injection__body" tabIndex={0}>
        {activity.content.map((block, index) => (
          <ContextBlockView
            block={block}
            labels={labels}
            key={`${activity.id}:${index}`}
          />
        ))}
      </div>
    </details>
  );
}

function ContextBlockView({
  block,
  labels,
}: {
  readonly block: ContentBlock;
  readonly labels: ChatLabels;
}) {
  if (block.type === "text" && typeof block.text === "string") {
    return <ContextLiteralText text={block.text} labels={labels} />;
  }
  if (block.type === "resource" && isRecord(block.resource)) {
    const resource = block.resource;
    return (
      <section className="paui-context-block">
        <div className="paui-context-meta">
          <span>{String(resource.uri ?? labels.resource)}</span>
          {typeof resource.mimeType === "string" ? (
            <span>{resource.mimeType}</span>
          ) : null}
        </div>
        {typeof resource.text === "string" ? (
          <ContextLiteralText text={resource.text} labels={labels} />
        ) : typeof resource.blob === "string" ? (
          <span className="paui-muted">
            {`Binary resource · ${resource.blob.length.toLocaleString()} base64 characters`}
          </span>
        ) : null}
      </section>
    );
  }
  if (block.type === "resource_link" && typeof block.uri === "string") {
    const title =
      typeof block.title === "string"
        ? block.title
        : typeof block.name === "string"
          ? block.name
          : labels.resource;
    const mimeType =
      typeof block.mimeType === "string" ? block.mimeType : undefined;
    const description =
      typeof block.description === "string" ? block.description : undefined;
    return (
      <section className="paui-context-block">
        <div className="paui-context-meta">
          <span>{title}</span>
          {mimeType ? <span>{mimeType}</span> : null}
        </div>
        <span className="paui-context-identifier">{block.uri}</span>
        {description ? <span>{description}</span> : null}
      </section>
    );
  }
  if (
    (block.type === "image" || block.type === "audio") &&
    typeof block.mimeType === "string" &&
    typeof block.data === "string"
  ) {
    return (
      <span className="paui-context-meta">
        {`${flowTitle(block.type, block.type)} · ${block.mimeType} · ${block.data.length.toLocaleString()} base64 characters`}
      </span>
    );
  }
  return <ContextLiteralText text={formatToolValue(block)} labels={labels} />;
}

function ContextLiteralText({
  text,
  labels,
}: {
  readonly text: string;
  readonly labels: ChatLabels;
}) {
  const bounded = boundContextText(text);
  return (
    <>
      <pre className="paui-context-text">{bounded.text}</pre>
      {bounded.truncated ? (
        <span className="paui-context-truncated">
          {labels.contextTruncated(text.length)}
        </span>
      ) : null}
    </>
  );
}

function boundContextText(text: string): {
  readonly text: string;
  readonly truncated: boolean;
} {
  if (text.length <= 20_000) return { text, truncated: false };
  let end = 20_000;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return { text: text.slice(0, end), truncated: true };
}

function SubagentActivity({
  tool,
  labels,
  renderer,
}: {
  readonly tool: ChatToolCall;
  readonly labels: ChatLabels;
  readonly renderer?: ToolActivityRenderer | undefined;
}) {
  const { controller, snapshot, runAction } = useChatContext("ChatTranscript");
  const subagent = tool.subagent!;
  const running = tool.status === "pending" || tool.status === "in_progress";
  const observed = useObservedDuration(tool.id, running);
  const status = subagentStatus(tool, labels);
  const canOpen =
    snapshot.capabilities.loadSession || snapshot.capabilities.resumeSession;
  return (
    <div className="paui-subagent-row">
      <details
        className="paui-disclosure paui-subagent"
        data-state={tool.status}
        data-running={running || undefined}
      >
        <summary className="paui-flow-summary">
          <DisclosureLeading icon={<AgentIcon />} />
          <span className="paui-flow-title">
            {labels.agentName(subagent.agent)}
          </span>
          {subagent.description ? (
            <>
              <span className="paui-flow-separator" aria-hidden="true" />
              <span className="paui-flow-preview">{subagent.description}</span>
            </>
          ) : null}
          <span className="paui-subagent-status" data-status={tool.status}>
            {running ? (
              <span className="paui-subagent-status__ongoing">
                <span
                  className="paui-subagent-status__spinner"
                  aria-hidden="true"
                />
                <span>{labels.agentOngoing}</span>
              </span>
            ) : (
              <span>{status}</span>
            )}
            {observed ? <span>{labels.agentObserved(observed)}</span> : null}
          </span>
        </summary>
        <div className="paui-disclosure__body">
          <ToolBody tool={tool} labels={labels} renderer={renderer} />
        </div>
      </details>
      {subagent.sessionId ? (
        <button
          className="paui-subagent-open"
          type="button"
          disabled={!canOpen || snapshot.phase !== "idle"}
          aria-label={labels.openChildSession}
          onClick={() =>
            runAction(() => controller.openChildSession(subagent.sessionId!))
          }
        >
          <OpenChildIcon />
        </button>
      ) : null}
    </div>
  );
}

function useObservedDuration(id: string, running: boolean): string | undefined {
  const startedAt = useRef(Date.now());
  const [now, setNow] = useState(startedAt.current);

  useEffect(() => {
    startedAt.current = Date.now();
    setNow(startedAt.current);
  }, [id]);

  useEffect(() => {
    if (!running) return;
    const interval = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(interval);
  }, [running]);

  return running ? formatObservedDuration(now - startedAt.current) : undefined;
}

function formatObservedDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1_000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  if (minutes < 60) return `${minutes}m ${String(remainder).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

function subagentStatus(tool: ChatToolCall, labels: ChatLabels): string {
  if (tool.subagent?.background && tool.status === "completed") {
    return labels.agentBackground;
  }
  if (tool.status === "completed") return labels.agentCompleted;
  if (tool.status === "failed") return labels.agentFailed;
  if (tool.status === "cancelled") return labels.agentCancelled;
  return flowTitle(tool.status, labels.agentCompleted);
}

function MessageView({
  message,
  labels,
  running = false,
  showActions = false,
}: {
  message: Extract<ChatActivity, { type: "message" }>;
  labels: ChatLabels;
  running?: boolean | undefined;
  showActions?: boolean | undefined;
}) {
  if (message.role === "thought") {
    return (
      <ThoughtDisclosure message={message} labels={labels} running={running} />
    );
  }
  return (
    <div
      className="paui-message"
      data-pretty-aui-slot="message"
      data-role={message.role}
      data-pending={message.pending || undefined}
      aria-live={message.role === "assistant" && running ? "polite" : undefined}
      aria-atomic={
        message.role === "assistant" && running ? "false" : undefined
      }
    >
      <div className="paui-message__bubble">
        <span className="paui-message__label">
          {message.role === "user" ? labels.you : labels.assistantName}
        </span>
        <div className="paui-message__content">
          {message.content.map((block, index) => (
            <ContentView block={block} labels={labels} key={index} />
          ))}
        </div>
      </div>
      {showActions ? (
        <MessageActions
          content={message.content}
          timestamp={message.timestamp}
          clock={message.role === "user" ? "start" : "end"}
          labels={labels}
        />
      ) : null}
    </div>
  );
}

function ThoughtDisclosure({
  message,
  labels,
  running,
}: {
  message: Extract<ChatActivity, { type: "message" }>;
  labels: ChatLabels;
  running: boolean;
}) {
  const previewRef = useRef<HTMLSpanElement>(null);
  const preview = thoughtPreview(message.content, running);

  useLayoutEffect(() => {
    const element = previewRef.current;
    if (!element) return;
    element.scrollLeft = running
      ? element.scrollWidth - element.clientWidth
      : 0;
  }, [preview, running]);

  return (
    <details className="paui-thought" data-running={running || undefined}>
      <summary className="paui-flow-summary">
        <DisclosureLeading icon={<ThoughtIcon />} />
        <span className="paui-flow-title">{labels.thinking}</span>
        {preview ? (
          <>
            <span className="paui-flow-separator" aria-hidden="true" />
            <span
              ref={previewRef}
              className="paui-flow-preview"
              data-follow-end={running || undefined}
            >
              {preview}
            </span>
          </>
        ) : null}
      </summary>
      <div className="paui-thought__body">
        {message.content.map((block, index) => (
          <ContentView block={block} labels={labels} key={index} />
        ))}
      </div>
    </details>
  );
}

function DisclosureLeading({ icon }: { readonly icon: ReactNode }) {
  return (
    <span className="paui-flow-leading" aria-hidden="true">
      <span className="paui-flow-icon">{icon}</span>
      <span className="paui-flow-chevron">
        <ChevronIcon />
      </span>
    </span>
  );
}

function thoughtPreview(
  content: readonly ContentBlock[],
  running: boolean,
): string {
  if (running) {
    for (let index = content.length - 1; index >= 0; index -= 1) {
      const text = contentPlainText(content[index]!).trimEnd();
      if (!text) continue;
      return text
        .slice(text.lastIndexOf("\n") + 1)
        .replace(/\r$/, "")
        .trim();
    }
    return "";
  }
  const text = content
    .map(contentPlainText)
    .filter(Boolean)
    .join("\n")
    .trimEnd();
  if (!text) return "";
  const lines = text.split(/\r?\n/);
  return lines[0]?.trim() ?? "";
}

function contentPlainText(block: ContentBlock): string {
  if (block.type === "text" && typeof block.text === "string") {
    return block.text;
  }
  if (
    block.type === "resource" &&
    isRecord(block.resource) &&
    typeof block.resource.text === "string"
  ) {
    return block.resource.text;
  }
  return "";
}

function flowTitle(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  const words = value.replaceAll(/[_-]+/g, " ").trim();
  return words ? `${words[0]!.toUpperCase()}${words.slice(1)}` : fallback;
}

function ToolKindIcon({ kind }: { readonly kind?: string | undefined }) {
  const normalized = kind?.toLowerCase() ?? "";
  if (
    normalized.includes("read") ||
    normalized.includes("browse") ||
    normalized.includes("context")
  ) {
    return <ReadToolIcon />;
  }
  if (normalized.includes("search") || normalized.includes("find")) {
    return <SearchToolIcon />;
  }
  if (
    normalized.includes("bash") ||
    normalized.includes("shell") ||
    normalized.includes("terminal") ||
    normalized.includes("execute")
  ) {
    return <TerminalIcon />;
  }
  return <ToolIcon />;
}

function ToolBody({
  tool,
  labels,
  renderer,
}: {
  tool: ChatToolCall;
  labels: ChatLabels;
  renderer?: ToolActivityRenderer | undefined;
}) {
  const fallback = <DefaultToolBody tool={tool} labels={labels} />;
  return renderer ? (
    <ToolRendererBoundary fallback={fallback} resetKey={tool.id} key={tool.id}>
      <CustomToolBody tool={tool} renderer={renderer} fallback={fallback} />
    </ToolRendererBoundary>
  ) : (
    fallback
  );
}

function DefaultToolBody({
  tool,
  labels,
}: {
  tool: ChatToolCall;
  labels: ChatLabels;
}) {
  return (
    <BuiltInToolBody
      tool={tool}
      labels={labels}
      renderContent={(value, key) => (
        <ToolContentView key={key} value={value} labels={labels} />
      )}
    />
  );
}

function CustomToolBody({
  tool,
  renderer,
  fallback,
}: {
  tool: ChatToolCall;
  renderer: ToolActivityRenderer;
  fallback: ReactNode;
}) {
  const rendered = renderer(tool);
  return rendered === undefined ? fallback : rendered;
}

interface ToolRendererBoundaryProps {
  readonly children: ReactNode;
  readonly fallback: ReactNode;
  readonly resetKey: unknown;
}

class ToolRendererBoundary extends Component<
  ToolRendererBoundaryProps,
  { readonly failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("pretty-aui: custom tool renderer failed", error);
  }

  componentDidUpdate(previous: ToolRendererBoundaryProps) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) {
      this.setState({ failed: false });
    }
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function ContentView({
  block,
  labels,
}: {
  block: ContentBlock;
  labels: ChatLabels;
}) {
  const markdownHtml = useMemo(
    () =>
      block.type === "text" && typeof block.text === "string"
        ? renderMarkdown(block.text)
        : undefined,
    [block],
  );
  if (markdownHtml !== undefined) {
    return (
      <div
        className="paui-markdown"
        dangerouslySetInnerHTML={{ __html: markdownHtml }}
      />
    );
  }
  if (block.type === "image_unavailable")
    return (
      <span title={labels.imageUnavailableDetails}>
        {labels.imageUnavailable}
      </span>
    );
  if (
    block.type === "image" &&
    typeof block.data === "string" &&
    typeof block.mimeType === "string" &&
    block.mimeType.startsWith("image/")
  ) {
    return (
      <img
        className="paui-media"
        src={`data:${block.mimeType};base64,${block.data}`}
        alt=""
      />
    );
  }
  if (
    block.type === "audio" &&
    typeof block.data === "string" &&
    typeof block.mimeType === "string" &&
    block.mimeType.startsWith("audio/")
  ) {
    return (
      <audio
        className="paui-media"
        controls
        src={`data:${block.mimeType};base64,${block.data}`}
      />
    );
  }
  if (block.type === "resource_link" && typeof block.uri === "string") {
    const title =
      typeof block.title === "string"
        ? block.title
        : typeof block.name === "string"
          ? block.name
          : block.uri;
    return safeUrl(block.uri) ? (
      <a
        className="paui-resource"
        href={block.uri}
        target="_blank"
        rel="noreferrer"
      >
        <LinkIcon />
        <span>{title}</span>
      </a>
    ) : (
      <span className="paui-unsupported">
        {labels.unsupportedContent(labels.unsafeResourceLink)}
      </span>
    );
  }
  if (block.type === "resource" && isRecord(block.resource)) {
    const resource = block.resource;
    const uri =
      typeof resource.uri === "string" ? resource.uri : labels.resource;
    if (typeof resource.text === "string") {
      return (
        <details className="paui-resource">
          <summary>
            <FileIcon />
            {uri}
          </summary>
          <pre>{resource.text}</pre>
        </details>
      );
    }
    return (
      <span className="paui-resource">
        <FileIcon />
        {uri}
      </span>
    );
  }
  return (
    <span className="paui-unsupported">
      {labels.unsupportedContent(block.type)}
    </span>
  );
}

function ToolContentView({
  value,
  labels,
}: {
  value: unknown;
  labels: ChatLabels;
}) {
  if (!isRecord(value)) return null;
  if (
    value.type === "content" &&
    isRecord(value.content) &&
    typeof value.content.type === "string"
  ) {
    return (
      <ContentView block={value.content as ContentBlock} labels={labels} />
    );
  }
  if (value.type === "diff") {
    const path =
      typeof value.path === "string" ? value.path : labels.changedFiles;
    const patch =
      typeof value.patch === "string"
        ? value.patch
        : typeof value.newText === "string"
          ? value.newText
          : undefined;
    return (
      <details className="paui-diff">
        <summary>
          <DiffIcon />
          {path}
        </summary>
        {patch ? (
          <pre>{patch}</pre>
        ) : (
          <span className="paui-muted">{labels.binaryChange}</span>
        )}
      </details>
    );
  }
  if (value.type === "terminal") {
    return (
      <span className="paui-muted">
        <TerminalIcon /> {labels.terminalOutputInActivity}
      </span>
    );
  }
  return (
    <span className="paui-unsupported">
      {labels.unsupportedContent(
        typeof value.type === "string" ? value.type : labels.toolResult,
      )}
    </span>
  );
}

/** Renders draft entry, commands, context, configuration, send, and cancel. */
export function ChatComposer() {
  const { controller, snapshot, labels, runAction, ids } =
    useChatContext("ChatComposer");
  const value = snapshot.draft.text;
  const [commandIndex, setCommandIndex] = useState(0);
  const [commandsDismissed, setCommandsDismissed] = useState(false);
  const composingRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const commandsRef = useRef<HTMLDivElement>(null);
  const sessionKey = sessionCacheKey(snapshot);
  const fileRef = useRef<HTMLInputElement>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
  }, []);
  const imageOwnerRef = useRef(0);
  useLayoutEffect(() => {
    imageOwnerRef.current++;
    return () => {
      imageOwnerRef.current++;
    };
  }, [sessionKey]);
  const addImages = (files: readonly File[]) =>
    runAction(async () => {
      const owner = snapshot.sessionInstanceId;
      const generation = imageOwnerRef.current;
      if (!snapshot.promptCapabilities.image)
        throw new Error(labels.imagesUnsupported);
      const images = await readComposerImages(
        files,
        controller.getSnapshot().draft.images,
      ).catch((error) => {
        if (error instanceof ImageInputError)
          throw new Error(labels.imageError(error.issue));
        throw error;
      });
      if (
        owner !== controller.getSnapshot().sessionInstanceId ||
        imageOwnerRef.current !== generation
      )
        return;
      controller.addDraftImages(images);
    });
  const hostActions = useMemo(
    () => controller.getComposerActions(),
    [controller, snapshot.composerActionsRevision],
  );
  const chooseAction = (action: ComposerAction) =>
    runAction(async () => {
      if (await controller.runComposerAction(action))
        textareaRef.current?.focus();
    });
  const mode = snapshot.configOptions.find(
    (o) => o.category === "mode" || o.id === "mode",
  );
  const model = snapshot.configOptions.find(
    (o) => o.type === "select" && (o.category === "model" || o.id === "model"),
  );
  const effort = snapshot.configOptions.find(
    (o) =>
      o.type === "select" &&
      (o.category === "thought_level" || o.id === "effort"),
  );
  const addActions = (): ComposerAction[] => [
    {
      id: "images",
      label: labels.addImages,
      disabled: !snapshot.promptCapabilities.image,
      ...(!snapshot.promptCapabilities.image
        ? { description: labels.imagesUnsupported }
        : {}),
      run: () => {
        fileRef.current?.click();
        return undefined;
      },
    },
    ...(snapshot.contextSelection.canAdd
      ? [
          {
            id: "context",
            label: labels.addContext,
            disabled: snapshot.contextSelection.busy,
            run: async () => {
              await controller.addContext();
              return undefined;
            },
          },
        ]
      : []),
    ...hostActions.filter((action) => !action.placement),
    {
      id: "commands",
      label: labels.commands,
      children: snapshot.commands.map((cmd) => ({
        id: `command:${cmd.name}`,
        label: `/${cmd.name}`,
        description: cmd.description,
        run: () => {
          controller.selectCommand(cmd.name);
          textareaRef.current?.focus();
          return undefined;
        },
      })),
    },
  ];
  const placement =
    snapshot.activities.some((activity) => activity.type !== "notice") ||
    snapshot.interactions.length ||
    snapshot.phase === "auth_required" ||
    snapshot.error
      ? "docked"
      : "hero";
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "0px";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 336)}px`;
  }, [placement, value]);
  const unavailable =
    !snapshot.sessionId ||
    snapshot.phase === "connecting" ||
    snapshot.phase === "auth_required" ||
    snapshot.phase === "closed";
  const disabled = unavailable || snapshot.draft.locked;
  const running =
    snapshot.phase === "running" ||
    snapshot.phase === "awaiting_user" ||
    snapshot.phase === "cancelling";
  const submit = () => {
    if ((!value.trim() && !snapshot.draft.images.length) || disabled || running)
      return;
    setCommandsDismissed(true);
    runAction(async () => {
      await controller.sendDraft().done;
    });
  };
  const matchingCommands =
    !snapshot.draft.locked &&
    value.startsWith("/") &&
    !/\s/.test(value.slice(1)) &&
    !commandsDismissed
      ? snapshot.commands.filter((command) =>
          command.name.startsWith(value.slice(1).split(/\s/, 1)[0] ?? ""),
        )
      : [];
  const selectedCommandIndex = Math.min(
    commandIndex,
    Math.max(0, matchingCommands.length - 1),
  );
  const chooseCommand = (name: string) => {
    controller.setDraft(`/${name} `);
    setCommandsDismissed(true);
    textareaRef.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.repeat) return;
    if (matchingCommands.length && event.key === "ArrowDown") {
      event.preventDefault();
      setCommandIndex((selectedCommandIndex + 1) % matchingCommands.length);
      return;
    }
    if (matchingCommands.length && event.key === "ArrowUp") {
      event.preventDefault();
      setCommandIndex(
        (selectedCommandIndex - 1 + matchingCommands.length) %
          matchingCommands.length,
      );
      return;
    }
    if (matchingCommands.length && event.key === "Escape") {
      event.preventDefault();
      setCommandsDismissed(true);
      return;
    }
    if (matchingCommands.length && event.key === "Tab" && !event.shiftKey) {
      event.preventDefault();
      const command = matchingCommands[selectedCommandIndex];
      if (command) chooseCommand(command.name);
      return;
    }
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !composingRef.current &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      const command = matchingCommands[selectedCommandIndex];
      if (command) chooseCommand(command.name);
      else submit();
    }
  };
  const commandsId = `${ids.instance}-commands`;
  useLayoutEffect(
    () => fitComposerPanel(commandsRef.current),
    [matchingCommands.length, placement],
  );
  useLayoutEffect(() => {
    const listbox = commandsRef.current;
    const option = listbox?.querySelector<HTMLElement>(
      `#${commandsId}-${selectedCommandIndex}`,
    );
    if (!listbox || !option) return;
    if (option.offsetTop < listbox.scrollTop) {
      listbox.scrollTop = option.offsetTop;
    } else if (
      option.offsetTop + option.offsetHeight >
      listbox.scrollTop + listbox.clientHeight
    ) {
      listbox.scrollTop =
        option.offsetTop + option.offsetHeight - listbox.clientHeight;
    }
  }, [commandsId, matchingCommands.length, selectedCommandIndex]);
  return (
    <footer
      className="paui-composer-wrap"
      data-pretty-aui-slot="composer"
      data-placement={placement}
    >
      {matchingCommands.length ? (
        <div
          ref={commandsRef}
          className="paui-commands"
          role="listbox"
          id={commandsId}
          aria-label={labels.commands}
        >
          {matchingCommands.map((command, index) => (
            <button
              type="button"
              key={command.name}
              id={`${commandsId}-${index}`}
              role="option"
              aria-selected={index === selectedCommandIndex}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => chooseCommand(command.name)}
            >
              <code>/{command.name}</code>
              <span>{command.description}</span>
            </button>
          ))}
        </div>
      ) : null}
      <div className="paui-composer-unit">
        {hostActions.some((action) => action.placement === "shortcut") && (
          <div className="paui-shortcuts">
            {hostActions
              .filter((action) => action.placement === "shortcut")
              .map((action) =>
                action.children ? (
                  <ComposerMenu
                    key={sessionKey + action.id}
                    label={action.label}
                    variant="shortcut"
                    actions={action.children}
                    disabled={disabled || !!action.disabled}
                    onOpen={() => setCommandsDismissed(true)}
                    onChoose={chooseAction}
                  />
                ) : (
                  <button
                    className="paui-shortcut"
                    type="button"
                    key={action.id}
                    disabled={disabled || action.disabled}
                    onClick={() => chooseAction(action)}
                  >
                    {action.label}
                  </button>
                ),
              )}
          </div>
        )}
        <div
          className="paui-composer"
          data-pretty-aui-slot="composer-input"
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes("Files"))
              event.preventDefault();
          }}
          onDrop={(event) => {
            if (!event.dataTransfer.files.length) return;
            event.preventDefault();
            event.stopPropagation();
            if (!disabled) addImages(Array.from(event.dataTransfer.files));
          }}
        >
          {mounted && (
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              hidden
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = "";
                if (files.length) addImages(files);
              }}
            />
          )}
          {snapshot.draft.images.length > 0 && (
            <div
              className="paui-composer-images"
              role="group"
              aria-label={labels.addImages}
            >
              <ComposerImages
                images={snapshot.draft.images}
                sessionInstanceId={snapshot.sessionInstanceId}
                disabled={disabled}
                remove={(id) => controller.removeDraftImage(id)}
                labels={labels}
              />
              <small>
                {labels.imageBudget(
                  imageBytes(snapshot.draft.images),
                  MAX_DRAFT_IMAGE_BYTES - imageBytes(snapshot.draft.images),
                )}
              </small>
            </div>
          )}
          {snapshot.draft.recoverable.map((item, index) => {
            const preview = (
              item.text || item.images.map((image) => image.name).join(", ")
            )
              .replace(/\s+/g, " ")
              .slice(0, 80);
            return (
              <button
                key={item.id}
                type="button"
                disabled={disabled}
                aria-label={`${labels.recoverDraft} ${index + 1}: ${preview}`}
                onClick={() =>
                  runAction(async () => controller.recoverDraft(item.id))
                }
              >
                {labels.recoverDraft}{" "}
                <small>
                  {index + 1}. {preview}
                </small>
              </button>
            );
          })}
          {snapshot.contextSelection.items.length ? (
            <div
              className="paui-composer__context"
              data-pretty-aui-slot="composer-context"
              role="group"
              aria-label={labels.contextSelection}
            >
              {snapshot.contextSelection.items.map((item) => (
                <span
                  className="paui-context-chip"
                  data-pretty-aui-slot="composer-context-item"
                  key={item.id}
                  title={item.label}
                >
                  <span className="paui-context-chip__label">{item.label}</span>
                  {snapshot.contextSelection.canRemove ? (
                    <button
                      type="button"
                      aria-label={labels.removeContext(item.label)}
                      title={labels.removeContext(item.label)}
                      disabled={
                        disabled || running || snapshot.contextSelection.busy
                      }
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() =>
                        runAction(() => controller.removeContext(item.id))
                      }
                    >
                      <span aria-hidden="true">×</span>
                    </button>
                  ) : null}
                </span>
              ))}
            </div>
          ) : null}
          <textarea
            ref={textareaRef}
            rows={1}
            value={value}
            disabled={unavailable}
            readOnly={snapshot.draft.locked}
            aria-busy={snapshot.draft.locked || undefined}
            onPaste={(event) => {
              if (event.clipboardData.getData("text/plain")) return;
              const files = Array.from(event.clipboardData.files);
              if (files.length) {
                event.preventDefault();
                if (!disabled) addImages(files);
              }
            }}
            placeholder={labels.composerPlaceholder}
            aria-label={labels.composerPlaceholder}
            role="combobox"
            aria-autocomplete="list"
            aria-haspopup="listbox"
            aria-controls={matchingCommands.length ? commandsId : undefined}
            aria-expanded={Boolean(matchingCommands.length)}
            aria-activedescendant={
              matchingCommands.length
                ? `${commandsId}-${selectedCommandIndex}`
                : undefined
            }
            onInput={(event) => {
              if (snapshot.draft.locked) return;
              const nextValue = event.currentTarget.value;
              controller.setDraft(nextValue);
              setCommandIndex(0);
              setCommandsDismissed(false);
            }}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            onKeyDown={onKeyDown}
          />
          <div
            className="paui-composer__actions"
            data-pretty-aui-slot="composer-actions"
          >
            <ComposerMenu
              key={sessionKey}
              label={labels.composerAdd}
              variant="add"
              actions={addActions}
              disabled={disabled}
              onOpen={() => setCommandsDismissed(true)}
              onChoose={chooseAction}
            />
            {mode && <ConfigBar controller={controller} options={[mode]} />}
            <ConfigBar
              controller={controller}
              options={snapshot.configOptions.filter(
                (o) => o !== mode && o !== model && o !== effort,
              )}
            />
            <span className="paui-composer-spacer" />
            {model ? (
              <ModelMenu
                key={sessionKey + model.id}
                model={model}
                effort={effort}
                labels={labels}
                onSelect={(id, value) => controller.setConfigOption(id, value)}
                runAction={runAction}
              />
            ) : (
              effort && (
                <ConfigSelect
                  key={sessionKey + effort.id}
                  controller={controller}
                  label={effort.name}
                  option={effort}
                />
              )
            )}
            {running ? (
              <button
                className="paui-send paui-stop"
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => runAction(() => controller.cancel())}
                disabled={snapshot.phase === "cancelling"}
              >
                <StopIcon />
                <span className="paui-sr-only">{labels.stop}</span>
              </button>
            ) : (
              <button
                className="paui-send"
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={submit}
                disabled={
                  disabled || (!value.trim() && !snapshot.draft.images.length)
                }
              >
                <SendIcon />
                <span className="paui-sr-only">{labels.send}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </footer>
  );
}

function ConfigBar({
  controller,
  options,
}: {
  controller: ChatController;
  options: ChatSnapshot["configOptions"];
}) {
  const { labels, runAction } = useChatContext("ChatComposer");
  return (
    <div className="paui-config">
      {options.map((option) => {
        const label = configOptionLabel(option, labels);
        return option.type === "boolean" ? (
          <label key={option.id} title={option.description}>
            <input
              type="checkbox"
              checked={Boolean(option.currentValue)}
              onChange={(event) =>
                runAction(() =>
                  controller.setConfigOption(option.id, event.target.checked),
                )
              }
            />
            <span>{label}</span>
          </label>
        ) : option.type === "select" ? (
          <ConfigSelect
            controller={controller}
            label={label}
            option={option}
            key={option.id}
          />
        ) : null;
      })}
    </div>
  );
}

function ConfigSelect({
  controller,
  label,
  option,
}: {
  controller: ChatController;
  label: string;
  option: ChatConfigOption;
}) {
  const { runAction } = useChatContext("ChatComposer");
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listboxRef = useRef<HTMLDivElement>(null);
  const id = useId().replaceAll(":", "");
  const listboxId = `paui-config-${id}`;
  const choices = option.options ?? [];
  const selectedIndex = choices.findIndex(
    (choice) => choice.value === String(option.currentValue),
  );
  const selected = selectedIndex >= 0 ? choices[selectedIndex] : undefined;
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(Math.max(0, selectedIndex));

  const openList = (index = Math.max(0, selectedIndex)) => {
    if (!choices.length) return;
    setActiveIndex(index);
    setOpen(true);
  };
  const closeList = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  };
  const choose = (index: number) => {
    const choice = choices[index];
    if (!choice) return;
    closeList(true);
    if (choice.value !== String(option.currentValue)) {
      runAction(() => controller.setConfigOption(option.id, choice.value));
    }
  };
  const move = (delta: number) => {
    if (!choices.length) return;
    setActiveIndex(
      (index) => (index + delta + choices.length) % choices.length,
    );
  };

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && event.composedPath().includes(rootRef.current)) {
        return;
      }
      setOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const activeOption = listboxRef.current?.querySelector<HTMLElement>(
      `#${listboxId}-option-${activeIndex}`,
    );
    activeOption?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, listboxId, open]);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      if (!open) {
        const start = selectedIndex >= 0 ? selectedIndex : 0;
        openList((start + delta + choices.length) % choices.length);
      } else move(delta);
      return;
    }
    if (event.key === "Home" && open) {
      event.preventDefault();
      setActiveIndex(0);
      return;
    }
    if (event.key === "End" && open) {
      event.preventDefault();
      setActiveIndex(Math.max(0, choices.length - 1));
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (open) choose(activeIndex);
      else openList();
      return;
    }
    if (event.key === "Escape" && open) {
      event.preventDefault();
      closeList(true);
      return;
    }
    if (event.key === "Tab") closeList();
  };

  return (
    <div className="paui-config__field" ref={rootRef}>
      <button
        ref={triggerRef}
        className="paui-config__trigger"
        type="button"
        role="combobox"
        aria-label={label}
        aria-controls={open ? listboxId : undefined}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-activedescendant={
          open ? `${listboxId}-option-${activeIndex}` : undefined
        }
        title={option.description}
        disabled={!choices.length}
        onClick={() => (open ? closeList() : openList())}
        onKeyDown={onKeyDown}
      >
        <span>{selected?.name ?? String(option.currentValue)}</span>
        <ChevronIcon />
      </button>
      {open ? (
        <div
          ref={listboxRef}
          className="paui-config__listbox"
          id={listboxId}
          role="listbox"
          aria-label={label}
        >
          {choices.map((choice, index) => (
            <button
              id={`${listboxId}-option-${index}`}
              className="paui-config__option"
              type="button"
              role="option"
              aria-selected={choice.value === String(option.currentValue)}
              data-active={index === activeIndex || undefined}
              title={choice.description}
              tabIndex={-1}
              key={choice.value}
              onMouseMove={
                index === activeIndex ? undefined : () => setActiveIndex(index)
              }
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(index)}
            >
              <span>{choice.name}</span>
              <span className="paui-config__check" aria-hidden="true">
                {choice.value === String(option.currentValue) ? (
                  <ConfigCheckIcon />
                ) : null}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function configOptionLabel(
  option: ChatConfigOption,
  labels: ChatLabels,
): string {
  return option.category === "mode" || option.id === "mode"
    ? labels.mode
    : option.name;
}

function PermissionCard({
  interaction,
  controller,
  labels,
}: {
  interaction: PermissionInteraction;
  controller: ChatController;
  labels: ChatLabels;
}) {
  const { ids } = useChatContext("ChatInteractions");
  const titleId = `${ids.instance}-${interaction.id}-title`;
  return (
    <section
      className="paui-interaction"
      role="alertdialog"
      aria-labelledby={titleId}
    >
      <div className="paui-interaction__icon">
        <ShieldIcon />
      </div>
      <div className="paui-interaction__content">
        <strong id={titleId}>{interaction.title || labels.permission}</strong>
        {interaction.description ? <p>{interaction.description}</p> : null}
        <div className="paui-interaction__actions">
          {interaction.options.map((option, index) => (
            <button
              type="button"
              className={
                option.kind.startsWith("reject")
                  ? "paui-button-secondary"
                  : index === 0
                    ? "paui-button-primary"
                    : "paui-button-secondary"
              }
              key={option.id}
              onClick={() =>
                controller.respondPermission(interaction.id, {
                  outcome: "selected",
                  optionId: option.id,
                })
              }
            >
              {option.name}
            </button>
          ))}
          <button
            type="button"
            className="paui-button-ghost"
            onClick={() =>
              controller.respondPermission(interaction.id, {
                outcome: "cancelled",
              })
            }
          >
            {labels.cancel}
          </button>
        </div>
      </div>
    </section>
  );
}

function ElicitationCard({
  interaction,
  controller,
  labels,
}: {
  interaction: ElicitationInteraction;
  controller: ChatController;
  labels: ChatLabels;
}) {
  const { ids } = useChatContext("ChatInteractions");
  const titleId = `${ids.instance}-${interaction.id}-title`;
  if (interaction.mode === "url" && interaction.url) {
    const canOpen = safeUrl(interaction.url);
    return (
      <section
        className="paui-interaction"
        role="dialog"
        aria-labelledby={titleId}
      >
        <div className="paui-interaction__icon">
          <LinkIcon />
        </div>
        <div className="paui-interaction__content">
          <strong id={titleId}>{interaction.message}</strong>
          <code className="paui-url">{interaction.url}</code>
          <div className="paui-interaction__actions">
            <button
              className="paui-button-primary"
              type="button"
              disabled={!canOpen}
              onClick={() =>
                canOpen
                  ? window.open(
                      interaction.url,
                      "_blank",
                      "noopener,noreferrer",
                    )
                  : undefined
              }
            >
              {labels.openLink}
            </button>
            <button
              className="paui-button-secondary"
              type="button"
              onClick={() =>
                controller.respondElicitation(interaction.id, {
                  action: "accept",
                })
              }
            >
              {labels.finish}
            </button>
            <button
              className="paui-button-ghost"
              type="button"
              onClick={() =>
                controller.respondElicitation(interaction.id, {
                  action: "decline",
                })
              }
            >
              {labels.decline}
            </button>
          </div>
        </div>
      </section>
    );
  }
  return (
    <ElicitationForm
      interaction={interaction}
      controller={controller}
      labels={labels}
      titleId={titleId}
    />
  );
}

function ElicitationForm({
  interaction,
  controller,
  labels,
  titleId,
}: {
  interaction: ElicitationInteraction;
  controller: ChatController;
  labels: ChatLabels;
  titleId: string;
}) {
  const schema = interaction.requestedSchema;
  const properties = isRecord(schema?.properties) ? schema.properties : {};
  const required = Array.isArray(schema?.required)
    ? schema.required.filter((key): key is string => typeof key === "string")
    : [];
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const content: Record<
      string,
      string | number | boolean | readonly string[]
    > = {};
    for (const [name, property] of Object.entries(properties)) {
      if (!isRecord(property)) continue;
      if (property.type === "boolean") content[name] = data.get(name) === "on";
      else if (property.type === "number" || property.type === "integer") {
        const raw = data.get(name);
        if (typeof raw !== "string" || raw.trim() === "") continue;
        const number = Number(raw);
        if (Number.isFinite(number)) content[name] = number;
      } else if (property.type === "array")
        content[name] = data.getAll(name).map(String);
      else content[name] = String(data.get(name) ?? "");
    }
    controller.respondElicitation(interaction.id, {
      action: "accept",
      content,
    });
  };
  return (
    <form
      className="paui-interaction paui-form"
      onSubmit={submit}
      aria-labelledby={titleId}
    >
      <div className="paui-interaction__icon">
        <FormIcon />
      </div>
      <div className="paui-interaction__content">
        <strong id={titleId}>{interaction.message}</strong>
        <div className="paui-fields">
          {Object.entries(properties).map(([name, raw]) =>
            isRecord(raw) ? (
              <ElicitationField
                key={name}
                name={name}
                schema={raw}
                required={required.includes(name)}
              />
            ) : null,
          )}
        </div>
        <div className="paui-interaction__actions">
          <button className="paui-button-primary" type="submit">
            {labels.accept}
          </button>
          <button
            className="paui-button-ghost"
            type="button"
            onClick={() =>
              controller.respondElicitation(interaction.id, {
                action: "decline",
              })
            }
          >
            {labels.decline}
          </button>
        </div>
      </div>
    </form>
  );
}

function ElicitationField({
  name,
  schema,
  required,
}: {
  name: string;
  schema: Record<string, unknown>;
  required: boolean;
}) {
  const label = typeof schema.title === "string" ? schema.title : name;
  const description =
    typeof schema.description === "string" ? schema.description : undefined;
  const choices = Array.isArray(schema.enum)
    ? schema.enum.filter((value): value is string => typeof value === "string")
    : [];
  if (schema.type === "boolean") {
    return (
      <label className="paui-field paui-field--check">
        <input name={name} type="checkbox" />
        <span>{label}</span>
      </label>
    );
  }
  if (choices.length) {
    return (
      <label className="paui-field">
        <span>{label}</span>
        <select name={name} required={required}>
          {choices.map((choice) => (
            <option key={choice}>{choice}</option>
          ))}
        </select>
        {description ? <small>{description}</small> : null}
      </label>
    );
  }
  return (
    <label className="paui-field">
      <span>{label}</span>
      <input
        name={name}
        required={required}
        type={
          schema.type === "number" || schema.type === "integer"
            ? "number"
            : "text"
        }
      />
      {description ? <small>{description}</small> : null}
    </label>
  );
}

function AuthPanel() {
  const { controller, snapshot, labels, runAction } =
    useChatContext("ChatInteractions");
  return (
    <section className="paui-auth">
      <ShieldIcon />
      <strong>{labels.authRequired}</strong>
      <div>
        {snapshot.authMethods.map((method) => (
          <button
            type="button"
            key={method.id}
            onClick={() => runAction(() => controller.authenticate(method.id))}
          >
            {method.name}
          </button>
        ))}
      </div>
    </section>
  );
}

function SessionDrawer({
  controller,
  snapshot,
  labels,
  decorations,
  organizationError,
  updateDecoration,
  onClose,
}: {
  controller: ChatController;
  snapshot: ChatSnapshot;
  labels: ChatLabels;
  decorations: ReadonlyMap<string, SessionDecoration>;
  organizationError?: string | undefined;
  updateDecoration?:
    | ((
        session: SessionInfo,
        changes: Pick<SessionDecoration, "alias" | "pinned" | "archived">,
      ) => Promise<void>)
    | undefined;
  onClose: () => void;
}) {
  const { ids } = useChatContext("ChatHeader");
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuItemRef = useRef<HTMLButtonElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [menuSessionId, setMenuSessionId] = useState<string>();
  const [menuPosition, setMenuPosition] = useState<{
    readonly left: number;
    readonly top: number;
  }>();
  const openMenu = (trigger: HTMLButtonElement, sessionId: string) => {
    menuTriggerRef.current = trigger;
    setMenuSessionId(sessionId);
  };
  const [archived, setArchived] = useState(false);
  const [renaming, setRenaming] = useState<string>();
  const [name, setName] = useState("");
  const returnToSession = useRef<string | undefined>(undefined);
  const returnAction = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!returnToSession.current || loading || renaming) return;
    returnToSession.current = undefined;
    const drawer = dialogRef.current;
    if (!drawer?.contains(activeElementFor(drawer)))
      (returnAction.current ?? closeRef.current)?.focus();
  }, [loading, renaming]);
  const sessions = useMemo(
    () => mergeDrawerSessions(snapshot, decorations, archived),
    [snapshot.sessions, snapshot.loadedSessions, decorations, archived],
  );
  const sections = useMemo(() => {
    const groups = new Map<string, typeof sessions>();
    for (const row of sessions) {
      const key = row.pinned ? "pinned" : "cwd:" + (row.cwd ?? "");
      const group = groups.get(key);
      if (group) group.push(row);
      else groups.set(key, [row]);
    }
    return [...groups];
  }, [sessions]);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [preview, setPreview] = useState<{
    id: string;
    y: number;
    below: boolean;
  }>();
  const previewSession =
    preview && sessions.find((row) => row.sessionId === preview.id);
  const showPreview = (element: HTMLElement, id: string) => {
    const box = element.getBoundingClientRect();
    const drawer = dialogRef.current!.getBoundingClientRect();
    const below = box.top - drawer.top < drawer.height / 2;
    setPreview({
      id,
      below,
      y: below ? box.top - drawer.top : drawer.bottom - box.bottom,
    });
  };
  const menuSession = sessions.find(
    (session) => session.sessionId === menuSessionId,
  );
  const drawerNow = Date.now();
  const menuDeleteDisabled =
    loading ||
    menuSession?.loaded?.phase === "running" ||
    menuSession?.loaded?.phase === "cancelling" ||
    (menuSession?.loaded?.interactionCount ?? 0) > 0;
  const closeMenu = useCallback((restoreFocus = false) => {
    const trigger = menuTriggerRef.current;
    setMenuSessionId(undefined);
    setMenuPosition(undefined);
    if (restoreFocus && trigger?.isConnected) trigger.focus();
  }, []);
  useEffect(() => {
    const activeElement = activeElementFor(dialogRef.current);
    const previousFocus =
      activeElement instanceof HTMLElement ? activeElement : undefined;
    closeRef.current?.focus();
    return () => {
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);
  useEffect(() => {
    if (snapshot.capabilities.listSessions && !snapshot.sessions) {
      setLoading(true);
      void controller
        .listSessions()
        .catch((reason: unknown) =>
          setError(reason instanceof Error ? reason.message : String(reason)),
        )
        .finally(() => setLoading(false));
    }
  }, [controller, snapshot.capabilities.listSessions, snapshot.sessions]);
  useLayoutEffect(() => {
    if (!menuSessionId) return;
    const drawer = dialogRef.current;
    const menu = menuRef.current;
    const trigger = menuTriggerRef.current;
    if (!drawer || !menu || !trigger) return;
    const drawerRect = drawer.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const triggerRect = trigger.getBoundingClientRect();
    const margin = 8;
    const gap = 4;
    const maxLeft = Math.max(
      margin,
      drawerRect.width - menuRect.width - margin,
    );
    const left = Math.min(
      Math.max(triggerRect.right - drawerRect.left - menuRect.width, margin),
      maxLeft,
    );
    const below = triggerRect.bottom - drawerRect.top + gap;
    const above = triggerRect.top - drawerRect.top - menuRect.height - gap;
    const preferredTop =
      below + menuRect.height <= drawerRect.height - margin ? below : above;
    const maxTop = Math.max(
      margin,
      drawerRect.height - menuRect.height - margin,
    );
    const top = Math.min(Math.max(preferredTop, margin), maxTop);
    setMenuPosition({ left, top });
  }, [menuSessionId]);
  useLayoutEffect(() => {
    if (menuSessionId && menuPosition) menuItemRef.current?.focus();
  }, [menuPosition, menuSessionId]);
  useEffect(() => {
    if (!menuSessionId) return;
    const onPointerDown = (event: PointerEvent) => {
      const path = event.composedPath();
      if (
        (menuRef.current && path.includes(menuRef.current)) ||
        (menuTriggerRef.current && path.includes(menuTriggerRef.current))
      )
        return;
      closeMenu();
    };
    const onGeometryChange = () => closeMenu();
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onGeometryChange, true);
    window.addEventListener("resize", onGeometryChange);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onGeometryChange, true);
      window.removeEventListener("resize", onGeometryChange);
    };
  }, [closeMenu, menuSessionId]);
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (menuSessionId) {
          event.stopPropagation();
          closeMenu(true);
          return;
        }
        if (renaming) {
          returnToSession.current = renaming;
          setRenaming(undefined);
          return;
        }
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = dialogRef.current
        ? [
            ...dialogRef.current.querySelectorAll<HTMLElement>(
              FOCUSABLE_SELECTOR,
            ),
          ].filter((element) => !element.hasAttribute("disabled"))
        : [];
      const visible = (element: HTMLElement) =>
        getComputedStyle(element).display !== "none";
      const first = focusable.find(visible);
      const last = focusable.reverse().find(visible);
      if (!first || !last) return;
      const activeElement = activeElementFor(dialogRef.current);
      if (event.shiftKey && activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (
        !activeElement ||
        !dialogRef.current?.contains(activeElement)
      ) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [closeMenu, menuSessionId, onClose, renaming]);
  const select = async (sessionId: string) => {
    setLoading(true);
    setError(undefined);
    try {
      await controller.openSession(sessionId);
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  };
  const loadMore = async (cursor: string) => {
    setLoading(true);
    setError(undefined);
    try {
      await controller.listSessions(cursor);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  };
  const apply = async (
    session: DrawerSession,
    changes: Pick<SessionDecoration, "alias" | "pinned" | "archived">,
  ) => {
    returnToSession.current = session.sessionId;
    closeMenu();
    setPreview(undefined);
    setLoading(true);
    setError(undefined);
    try {
      await updateDecoration?.(session, changes);
      setRenaming(undefined);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  };
  const deleteSession = async (session: DrawerSession) => {
    const title = session.title ?? labels.sessionUntitled;
    if (!window.confirm(labels.confirmDeleteSession(title))) {
      closeMenu(true);
      return;
    }
    returnToSession.current = session.sessionId;
    closeMenu();
    setLoading(true);
    setError(undefined);
    try {
      await controller.deleteSession(session.sessionId);
      if (decorations.has(session.sessionId))
        await updateDecoration?.(session, {
          pinned: false,
          archived: false,
          alias: "",
        });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  };
  return (
    <div
      className="paui-drawer-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside
        ref={dialogRef}
        className="paui-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby={ids.sessionsTitle}
      >
        <header>
          <strong id={ids.sessionsTitle}>
            {archived ? labels.archivedSessions : labels.sessions}
          </strong>
          {updateDecoration && (
            <button
              className="paui-session-switch"
              type="button"
              onClick={() => {
                setArchived(!archived);
                setRenaming(undefined);
                closeMenu();
              }}
            >
              {archived ? labels.sessions : labels.archivedSessions}
            </button>
          )}
          <button
            ref={closeRef}
            className="paui-icon-button"
            type="button"
            onClick={onClose}
          >
            <CloseIcon />
            <span className="paui-sr-only">{labels.close}</span>
          </button>
        </header>
        <div
          className="paui-session-list"
          onScroll={() => setPreview(undefined)}
        >
          {loading && !snapshot.sessions ? (
            <span className="paui-muted">…</span>
          ) : null}
          {!loading && !sessions.length ? (
            <span className="paui-muted">{labels.noSessions}</span>
          ) : null}
          {sections.map(([key, members], groupIndex) => {
            const cwd = members[0]?.cwd;
            const groupName =
              key === "pinned"
                ? labels.pinned
                : cwd?.split(/[\\/]/).filter(Boolean).at(-1) ||
                  cwd ||
                  labels.defaultWorkspace;
            return (
              <div key={key} role="group" aria-label={groupName}>
                <button
                  type="button"
                  className="paui-session-group"
                  title={key === "pinned" ? groupName : cwd}
                  aria-expanded={!collapsed.has(key)}
                  onClick={() => {
                    setCollapsed((current) => {
                      const next = new Set(current);
                      if (next.has(key)) next.delete(key);
                      else next.add(key);
                      return next;
                    });
                    closeMenu();
                    setPreview(undefined);
                  }}
                >
                  {key === "pinned" ? <PinIcon /> : <FolderIcon />}
                  <span>{groupName}</span>
                </button>
                {!collapsed.has(key) &&
                  members.map((session, index) => {
                    const active = session.sessionId === snapshot.sessionId;
                    const title =
                      session.alias ||
                      (session.title ?? labels.sessionUntitled);
                    const status = session.loaded?.interactionCount
                      ? labels.pendingInteractions(
                          session.loaded.interactionCount,
                        )
                      : session.loaded && session.loaded.phase !== "idle"
                        ? labels.sessionPhase(session.loaded.phase)
                        : formatSessionAge(
                            session.updatedAt,
                            drawerNow,
                            labels.sessionAge,
                          ) || labels.sessionTimeUnknown;
                    const hasActions =
                      !!updateDecoration ||
                      (snapshot.capabilities.deleteSession && !active);
                    const menuOpen = session.sessionId === menuSessionId;
                    const statusId = `${ids.instance}-status-${groupIndex}-${index}`;
                    return (
                      <div
                        className="paui-session"
                        onContextMenu={(e) => {
                          if (
                            e.target instanceof Element &&
                            e.target.closest("form, .paui-session__actions")
                          )
                            return;
                          const trigger =
                            e.currentTarget.querySelector<HTMLButtonElement>(
                              "[aria-haspopup=menu]:enabled",
                            );
                          if (!trigger) return;
                          e.preventDefault();
                          openMenu(trigger, session.sessionId);
                        }}
                        onPointerEnter={(e) => {
                          if (e.pointerType === "mouse")
                            showPreview(e.currentTarget, session.sessionId);
                        }}
                        onPointerLeave={() => setPreview(undefined)}
                        onFocusCapture={(e) =>
                          showPreview(e.currentTarget, session.sessionId)
                        }
                        onBlurCapture={(e) => {
                          if (!e.currentTarget.contains(e.relatedTarget))
                            setPreview(undefined);
                        }}
                        data-active={active || undefined}
                        data-has-actions={hasActions || undefined}
                        data-loaded={session.loaded !== undefined || undefined}
                        data-menu-open={menuOpen || undefined}
                        key={session.sessionId}
                      >
                        {renaming === session.sessionId ? (
                          <form
                            className="paui-session__rename"
                            onSubmit={(e) => {
                              e.preventDefault();
                              void apply(session, { alias: name.trim() });
                            }}
                          >
                            <input
                              autoFocus
                              aria-label={labels.renameSession}
                              maxLength={256}
                              value={name}
                              onChange={(e) => setName(e.target.value)}
                            />
                            <button type="submit" disabled={loading}>
                              {labels.accept}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                returnToSession.current = session.sessionId;
                                setRenaming(undefined);
                              }}
                            >
                              {labels.cancel}
                            </button>
                          </form>
                        ) : (
                          <button
                            className="paui-session__select"
                            type="button"
                            aria-current={active ? "page" : undefined}
                            aria-describedby={
                              session.fullTime
                                ? `${statusId} ${statusId}-time`
                                : statusId
                            }
                            disabled={loading || active}
                            onClick={() => void select(session.sessionId)}
                          >
                            {session.loaded?.phase === "running" ? (
                              <span
                                className="paui-session__spinner"
                                aria-hidden="true"
                              />
                            ) : null}
                            {session.pinned && (
                              <span
                                role="img"
                                aria-label={labels.pinned}
                                title={labels.pinned}
                              >
                                <PinIcon />
                              </span>
                            )}
                            <strong className="paui-session__title">
                              <span>{title}</span>
                            </strong>
                          </button>
                        )}
                        <span className="paui-session__trailing">
                          <span className="paui-session__meta" id={statusId}>
                            {status}
                          </span>
                          {session.fullTime && (
                            <span hidden id={`${statusId}-time`}>
                              {session.fullTime}
                            </span>
                          )}
                          {hasActions && !renaming ? (
                            <span className="paui-session__actions">
                              <button
                                className="paui-session__action"
                                type="button"
                                ref={
                                  returnToSession.current === session.sessionId
                                    ? returnAction
                                    : undefined
                                }
                                aria-controls={
                                  menuOpen
                                    ? `${ids.instance}-session-menu`
                                    : undefined
                                }
                                aria-expanded={menuOpen}
                                aria-haspopup="menu"
                                aria-label={labels.sessionActions(title)}
                                disabled={loading}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  if (menuOpen) {
                                    closeMenu(true);
                                    return;
                                  }
                                  openMenu(
                                    event.currentTarget,
                                    session.sessionId,
                                  );
                                }}
                              >
                                <EllipsisIcon />
                              </button>
                              {updateDecoration && (
                                <>
                                  <button
                                    type="button"
                                    className="paui-session__action paui-session__quick"
                                    aria-label={
                                      session.archived
                                        ? labels.restoreSession
                                        : labels.archiveSession
                                    }
                                    title={
                                      session.archived
                                        ? labels.restoreSession
                                        : labels.archiveSession
                                    }
                                    disabled={loading}
                                    onClick={() =>
                                      void apply(session, {
                                        archived: !session.archived,
                                      })
                                    }
                                  >
                                    <ArchiveIcon />
                                  </button>
                                  <button
                                    type="button"
                                    className="paui-session__action paui-session__quick"
                                    aria-label={
                                      session.pinned
                                        ? labels.unpinSession
                                        : labels.pinSession
                                    }
                                    aria-pressed={!!session.pinned}
                                    title={
                                      session.pinned
                                        ? labels.unpinSession
                                        : labels.pinSession
                                    }
                                    disabled={loading}
                                    onClick={() =>
                                      void apply(session, {
                                        pinned: !session.pinned,
                                      })
                                    }
                                  >
                                    <PinIcon />
                                  </button>
                                </>
                              )}
                            </span>
                          ) : null}
                        </span>
                      </div>
                    );
                  })}
              </div>
            );
          })}
          {snapshot.sessions?.nextCursor ? (
            <button
              className="paui-load-more"
              type="button"
              disabled={loading}
              onClick={() =>
                void loadMore(snapshot.sessions?.nextCursor as string)
              }
            >
              {labels.loadMore}
            </button>
          ) : null}
          {error || organizationError ? (
            <span className="paui-error-text" role="alert">
              {error ?? organizationError}
            </span>
          ) : null}
        </div>
        {previewSession && preview && !menuSession && !renaming && (
          <div
            className="paui-session-preview"
            role="tooltip"
            style={preview.below ? { top: preview.y } : { bottom: preview.y }}
          >
            <strong>
              {previewSession.alias ||
                previewSession.title ||
                labels.sessionUntitled}
            </strong>
            {previewSession.cwd && <small>{previewSession.cwd}</small>}
            {previewSession.fullTime && (
              <small>{previewSession.fullTime}</small>
            )}
            {previewSession.loaded && (
              <small className="paui-session-preview__state">
                {previewSession.loaded.interactionCount
                  ? labels.pendingInteractions(
                      previewSession.loaded.interactionCount,
                    )
                  : labels.sessionPhase(previewSession.loaded.phase)}
              </small>
            )}
          </div>
        )}
        {menuSession ? (
          <div
            ref={menuRef}
            id={`${ids.instance}-session-menu`}
            className="paui-session-menu"
            onKeyDown={moveMenuFocus}
            role="menu"
            aria-label={labels.sessionActions(
              menuSession.alias ||
                (menuSession.title ?? labels.sessionUntitled),
            )}
            style={menuPosition ?? { visibility: "hidden" }}
          >
            {updateDecoration && (
              <>
                <button
                  ref={menuItemRef}
                  type="button"
                  role="menuitem"
                  onClick={() =>
                    void apply(menuSession, { pinned: !menuSession.pinned })
                  }
                >
                  {menuSession.pinned ? labels.unpinSession : labels.pinSession}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setRenaming(menuSession.sessionId);
                    setName(menuSession.alias || (menuSession.title ?? ""));
                    closeMenu();
                  }}
                >
                  {labels.renameSession}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() =>
                    void apply(menuSession, { archived: !menuSession.archived })
                  }
                >
                  {menuSession.archived
                    ? labels.restoreSession
                    : labels.archiveSession}
                </button>
              </>
            )}
            {snapshot.capabilities.deleteSession &&
              menuSession.sessionId !== snapshot.sessionId && (
                <button
                  ref={updateDecoration ? undefined : menuItemRef}
                  type="button"
                  role="menuitem"
                  data-danger="true"
                  aria-disabled={menuDeleteDisabled}
                  onClick={() => {
                    if (menuDeleteDisabled) return;
                    void deleteSession(menuSession);
                  }}
                >
                  <TrashIcon />
                  <span>{labels.deleteSession}</span>
                </button>
              )}
          </div>
        ) : null}
      </aside>
    </div>
  );
}

interface DrawerSession extends SessionDecoration {
  readonly loaded?: ChatSnapshot["loadedSessions"][number];
}

function mergeDrawerSessions(
  snapshot: ChatSnapshot,
  decorations: ReadonlyMap<string, SessionDecoration>,
  archived: boolean,
) {
  const rows = new Map<string, DrawerSession>();
  for (const row of snapshot.sessions?.sessions ?? [])
    rows.set(row.sessionId, row);
  for (const loaded of snapshot.loadedSessions) {
    const catalog = rows.get(loaded.sessionId);
    const updatedAt =
      (Date.parse(catalog?.updatedAt ?? "") || 0) >
      (Date.parse(loaded.updatedAt ?? "") || 0)
        ? catalog?.updatedAt
        : (loaded.updatedAt ?? catalog?.updatedAt);
    rows.set(loaded.sessionId, { ...catalog, ...loaded, updatedAt, loaded });
  }
  for (const [id, metadata] of decorations) {
    const row = rows.get(id);
    if (row || metadata.pinned || metadata.archived)
      rows.set(id, {
        ...metadata,
        ...row,
        title: row?.title ?? metadata.title,
        updatedAt: row?.updatedAt ?? metadata.updatedAt,
      });
  }
  return [...rows.values()]
    .filter((row) => !!row.archived === archived)
    .map((row) => {
      const timestamp = Date.parse(row.updatedAt ?? "");
      return {
        ...row,
        activityTime: timestamp || 0,
        fullTime: Number.isFinite(timestamp)
          ? SESSION_DATE_FORMAT.format(timestamp)
          : undefined,
      };
    })
    .sort(
      (a, b) =>
        Number(!!b.pinned) - Number(!!a.pinned) ||
        b.activityTime - a.activityTime,
    );
}

function activeElementFor(element: Element | null): Element | null {
  const root = element?.getRootNode();
  if (root instanceof Document || root instanceof ShadowRoot) {
    return root.activeElement;
  }
  return document.activeElement;
}

const markdown = new Marked({ gfm: true, breaks: true });
const FOCUSABLE_SELECTOR =
  'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';
const markdownRenderer = new Renderer();
markdownRenderer.html = ({ text }) => escapeHtml(text);
markdownRenderer.image = ({ text }) =>
  `<span class="paui-markdown-image-alt">${escapeHtml(text)}</span>`;
markdownRenderer.checkbox = ({ checked }) => (checked ? "[x] " : "[ ] ");
markdownRenderer.table = function (token) {
  const table = Renderer.prototype.table.call(this, token);
  return `<div class="paui-markdown-table">${table}</div>`;
};
markdownRenderer.link = ({ href, title, tokens }) => {
  const content = escapeHtml(tokens.map((token) => token.raw).join(""));
  if (!safeUrl(href)) return content;
  return `<a href="${escapeAttribute(href)}" target="_blank" rel="noopener noreferrer"${title ? ` title="${escapeAttribute(title)}"` : ""}>${content}</a>`;
};
markdown.use({ renderer: markdownRenderer });

function renderMarkdown(source: string): string {
  const rendered = markdown.parse(source) as string;
  return DOMPurify.sanitize(rendered, {
    USE_PROFILES: { html: true },
    ADD_ATTR: ["target", "rel"],
    FORBID_TAGS: [
      "style",
      "form",
      "input",
      "button",
      "textarea",
      "select",
      "option",
    ],
    FORBID_ATTR: ["style"],
  });
}

function escapeAttribute(value: string): string {
  return escapeHtml(value).replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function safeUrl(value: string): boolean {
  try {
    const url = new URL(
      value,
      globalThis.location?.href ?? "https://example.invalid",
    );
    return ["http:", "https:", "mailto:"].includes(url.protocol);
  } catch {
    return false;
  }
}

function controllerKey(controller: ChatController): number {
  const existing = controllerKeys.get(controller);
  if (existing !== undefined) return existing;
  const key = ++controllerKeyCounter;
  controllerKeys.set(controller, key);
  return key;
}

function sessionCacheKey(snapshot: ChatSnapshot): string | undefined {
  if (!snapshot.sessionId) return undefined;
  return snapshot.sessionInstanceId
    ? `${snapshot.sessionId}\u0000${snapshot.sessionInstanceId}`
    : snapshot.sessionId;
}

function subscribeOnAnimationFrame(
  controller: ChatController,
  listener: () => void,
): () => void {
  if (typeof globalThis.requestAnimationFrame !== "function") {
    return controller.subscribe(listener);
  }
  let frame: number | undefined;
  let previous = controller.getSnapshot();
  const unsubscribe = controller.subscribe(() => {
    const next = controller.getSnapshot();
    const streaming = previous.phase === "running" && next.phase === "running";
    previous = next;
    if (!streaming) {
      if (frame !== undefined) {
        if (typeof globalThis.cancelAnimationFrame === "function") {
          globalThis.cancelAnimationFrame(frame);
        }
        frame = undefined;
      }
      listener();
      return;
    }
    if (frame !== undefined) return;
    frame = globalThis.requestAnimationFrame(() => {
      frame = undefined;
      listener();
    });
  });
  return () => {
    unsubscribe();
    if (
      frame !== undefined &&
      typeof globalThis.cancelAnimationFrame === "function"
    ) {
      globalThis.cancelAnimationFrame(frame);
    }
  };
}

function planStatus(entries: readonly { status: string }[]): string {
  if (entries.some((entry) => entry.status === "in_progress"))
    return "in_progress";
  if (entries.length && entries.every((entry) => entry.status === "completed"))
    return "completed";
  return "pending";
}

function activityStatus(activity: ChatActivity): string | undefined {
  switch (activity.type) {
    case "tool":
      return activity.status;
    case "plan":
      return planStatus(activity.entries);
    case "terminal":
      return activity.exited ? "completed" : "in_progress";
    case "message":
      return activity.pending ? "pending" : undefined;
    case "unsupported":
      return "unsupported";
    case "context":
    case "notice":
      return undefined;
  }
}

export function formatSessionAge(
  value?: string,
  now: number = Date.now(),
  format: ChatLabels["sessionAge"] = defaultLabels.sessionAge,
): string {
  if (!value) return "";
  const at = new Date(value).valueOf();
  if (Number.isNaN(at)) return value;
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  const diff = Math.max(0, now - at);
  if (diff < minute) return format(0, "now");
  if (diff < hour) return format(Math.floor(diff / minute), "minute");
  if (diff < day) return format(Math.floor(diff / hour), "hour");
  if (diff < 7 * day) return format(Math.floor(diff / day), "day");
  if (diff < 30 * day) return format(Math.floor(diff / (7 * day)), "week");
  if (diff < 365 * day) return format(Math.floor(diff / (30 * day)), "month");
  return format(Math.floor(diff / (365 * day)), "year");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function StatusBadge({ status }: { status: string }) {
  return (
    <span className="paui-status" data-status={status}>
      {status.replaceAll("_", " ")}
    </span>
  );
}

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

const HistoryIcon = () => (
  <Icon>
    <path d="M3 10a7 7 0 1 0 2-4.9M3 3v4h4M10 6v4l3 2" />
  </Icon>
);
const NewChatIcon = () => (
  <Icon>
    <path d="M4 4h8a3 3 0 0 1 3 3v4a3 3 0 0 1-3 3H8l-4 3v-3a3 3 0 0 1-1-2V7a3 3 0 0 1 3-3M10 7v5M7.5 9.5h5" />
  </Icon>
);
const CloseIcon = () => (
  <Icon>
    <path d="m5 5 10 10M15 5 5 15" />
  </Icon>
);
const EllipsisIcon = () => (
  <Icon>
    <circle cx="5" cy="10" r="1" fill="currentColor" stroke="none" />
    <circle cx="10" cy="10" r="1" fill="currentColor" stroke="none" />
    <circle cx="15" cy="10" r="1" fill="currentColor" stroke="none" />
  </Icon>
);
const PinIcon = () => (
  <Icon>
    <path d="m12 3 5 5-2 1-1.5 4-2 2-2.5-3-5 5 4-6-2.5-2.5 2-2 4-1.5z" />
  </Icon>
);
const ArchiveIcon = () => (
  <Icon>
    <rect x="3" y="4" width="14" height="3" rx="1" />
    <path d="M4.5 7v9h11V7M8 10h4" />
  </Icon>
);
const FolderIcon = () => (
  <Icon>
    <path d="M2.5 6V4.5h6l2 2H17v2.2M2.5 7.5h15l-2 8h-12z" />
  </Icon>
);
const TrashIcon = () => (
  <Icon>
    <path d="M4 6h12M8 3h4l1 3M6 6l1 11h6l1-11M9 9v5M12 9v5" />
  </Icon>
);
const SendIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
    <path
      d="M8.3125.9802c.3552.0729.6665.224 0.9502.4521.2245.1807.4676.4256.7168.6748L14.707 6.8347 13.293 8.2487 9 3.9558v11.0859H7V3.9558L2.707 8.2487 1.293 6.8347l4.7275-4.7276c.2492-.2492.4923-.4941.7168-.6748.2393-.1924.5471-.3883.9502-.4521.2098-.0332.4156-.025.625 0Z"
      fill="currentColor"
    />
  </svg>
);
const StopIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
    <rect x="3" y="3" width="10" height="10" rx="3" fill="currentColor" />
  </svg>
);
const DownIcon = () => (
  <Icon>
    <path d="m5 8 5 5 5-5" />
  </Icon>
);
const BackIcon = () => (
  <Icon>
    <path d="m12.5 4.5-5 5 5 5" />
  </Icon>
);
const ChevronIcon = () => (
  <svg viewBox="0 0 14 14" aria-hidden="true" focusable="false">
    <path d="m4 5.5 3 3 3-3" />
  </svg>
);
const ConfigCheckIcon = () => (
  <svg viewBox="0 0 14 14" aria-hidden="true" focusable="false">
    <path d="m3 7 2.5 2.5L11 4" />
  </svg>
);
const ToolIcon = () => (
  <Icon>
    <path d="M12.5 4.2a4 4 0 0 0-5 5L3 13.7 6.3 17l4.5-4.5a4 4 0 0 0 5-5l-2.3 2.3-3.3-3.3 2.3-2.3Z" />
  </Icon>
);
const AgentIcon = () => (
  <Icon>
    <circle cx="10" cy="5" r="2" />
    <circle cx="5" cy="14" r="2" />
    <circle cx="15" cy="14" r="2" />
    <path d="m8.8 6.7-2.6 5.6M11.2 6.7l2.6 5.6M7 14h6" />
  </Icon>
);
const OpenChildIcon = () => (
  <Icon>
    <path d="M5 5h5v5M10 5 4.5 10.5M9 9h6v6H9" />
  </Icon>
);
const PlanIcon = () => (
  <Icon>
    <path d="M6 5h10M6 10h10M6 15h10M3 5h.01M3 10h.01M3 15h.01" />
  </Icon>
);
const ThoughtIcon = () => (
  <svg
    className="paui-think-icon"
    viewBox="0 0 14 14"
    aria-hidden="true"
    focusable="false"
  >
    <path
      d="M7.06431 5.93342C7.68763 5.93342 8.19307 6.43904 8.19322 7.06233C8.19322 7.68573 7.68772 8.19123 7.06431 8.19123C6.44099 8.19113 5.9354 7.68567 5.9354 7.06233C5.93555 6.43911 6.44108 5.93353 7.06431 5.93342Z"
      fill="currentColor"
    />
    <path
      fillRule="evenodd"
      clipRule="evenodd"
      d="M8.6815.963693c1.4354-.516674 2.9451-.588864 3.8818.347657.9367.9367.8644 2.44641.3477 3.88184-.1984.55112-.4724 1.12477-.8145 1.7041.4004.64909.7176 1.29289.9395 1.90918.5167 1.43543.5891 2.94513-.3477 3.88183-.9367.9367-2.4463.8644-3.8818.3477-.61628-.2219-1.26009-.5391-1.90918-.9395-.57935.3421-1.15297.616-1.7041.8145-1.43545.5166-2.94512.589-3.88184-.3477-.936521-.9367-.864331-2.4465-.347656-3.88188.208126-.57809.499486-1.18084.865236-1.78907-.30714-.53529-.55661-1.06415-.74024-1.57421C.572068 3.88278.499714 2.37306 1.43638 1.43635c.9367-.936695 2.44642-.864306 3.88184-.34766.51006.18363 1.03893.43311 1.57421.74024.60823-.36575 1.21098-.65712 1.78907-.865237ZM11.3573 8.01154c-.449.61099-.9672 1.21719-1.54787 1.79786-.58066.5807-1.18688 1.0989-1.79785 1.5478.41412.2269.81712.4115 1.20117.5499 1.33285.4797 2.21185.3476 2.62695-.0674.4151-.4151.5472-1.2941.0674-2.62698-.1383-.38406-.323-.78704-.5498-1.20118ZM2.56529 8.02912c-.19185.3641-.35034.71884-.47266 1.0586-.47972 1.33268-.34751 2.21178.06738 2.62698.41504.415 1.29414.5471 2.62696.0674.3236-.1165.66089-.2657 1.00683-.4454-.5448-.4144-1.08458-.8834-1.60351-1.4023-.61451-.61453-1.1586-1.25807-1.625-1.90528Zm4.34179-4.78222c-.66643.45789-1.34248 1.01631-1.99316 1.66699-.65067.65067-1.2091 1.32674-1.66699 1.99316.47981.7262 1.08084 1.46754 1.79199 2.17871.61051.61051 1.24291 1.14074 1.86914 1.58204.68562-.4653 1.38274-1.03704 2.05273-1.70704.67001-.67001 1.24171-1.3671 1.70701-2.05273-.4413-.62623-.97149-1.25863-1.58201-1.86914-.71117-.71116-1.45251-1.31217-2.17871-1.79199Zm4.80762-1.08692c-.4151-.41489-1.2943-.5471-2.62695-.06738-.3394.12219-.69393.28011-1.05762.47168.64715.46637 1.28982 1.01152 1.9043 1.62598.51897.51894.98787 1.0587 1.40237 1.60351.1796-.34592.3288-.68325.4453-1.00683.4797-1.33278.3476-2.21192-.0674-2.62696ZM4.91197 2.2176c-1.33275-.47972-2.21193-.34765-2.62696.06738-.415.41505-.5471 1.29422-.06738 2.62696.09946.27628.22349.56233.36914.85546.43254-.5787.92797-1.1516 1.47852-1.70214.55055-.55056 1.12343-1.04598 1.70214-1.47852-.29312-.14564-.57919-.26968-.85546-.36914Z"
      fill="currentColor"
    />
  </svg>
);
const ReadToolIcon = () => (
  <Icon>
    <path d="M5 3h10v14H5zM8 7h4M8 10h4" />
  </Icon>
);
const SearchToolIcon = () => (
  <Icon>
    <circle cx="8.5" cy="8.5" r="5.5" />
    <path d="m12.5 12.5 4 4" />
  </Icon>
);
const TerminalIcon = () => (
  <Icon>
    <path d="m4 6 4 4-4 4M10 14h6" />
  </Icon>
);
const ShieldIcon = () => (
  <Icon>
    <path d="M10 2 16 5v5c0 4-2.5 6.5-6 8-3.5-1.5-6-4-6-8V5l6-3Zm-2 8 1.5 1.5L13 8" />
  </Icon>
);
const LinkIcon = () => (
  <Icon>
    <path d="M8 12 12 8M6.5 13.5l-1 1a3 3 0 0 1-4-4l3-3a3 3 0 0 1 4 0M13.5 6.5l1-1a3 3 0 0 1 4 4l-3 3a3 3 0 0 1-4 0" />
  </Icon>
);
const FileIcon = () => (
  <Icon>
    <path d="M5 2h7l4 4v12H5V2Zm7 0v5h4" />
  </Icon>
);
const DiffIcon = () => (
  <Icon>
    <path d="M5 3v14M3 5l2-2 2 2M15 17V3M13 15l2 2 2-2M9 7h3M9 13h3" />
  </Icon>
);
const ContextIcon = () => (
  <Icon>
    <path d="M6 5h10v10H6zM3 8v9h9" />
  </Icon>
);
const InfoIcon = () => (
  <Icon>
    <circle cx="10" cy="10" r="7" />
    <path d="M10 9v5M10 6h.01" />
  </Icon>
);
const WarningIcon = () => (
  <Icon>
    <path d="M10 2 19 18H1L10 2Z" />
    <path d="M10 7v5M10 15h.01" />
  </Icon>
);
const SparkIcon = () => (
  <Icon>
    <path d="m10 2 1.5 4.5L16 8l-4.5 1.5L10 14l-1.5-4.5L4 8l4.5-1.5L10 2ZM15.5 13l.7 2.3 2.3.7-2.3.7-.7 2.3-.7-2.3-2.3-.7 2.3-.7.7-2.3Z" />
  </Icon>
);
const FormIcon = () => (
  <Icon>
    <path d="M4 3h12v14H4zM7 7h6M7 10h6M7 13h3" />
  </Icon>
);
