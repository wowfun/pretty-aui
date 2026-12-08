import { DEFAULT_MAX_ITEM_CHARS, sliceSurrogateTail } from "./buffer.js";
import type { SessionKey } from "./composer.js";
import {
  createNeutralInteractionResolution,
  validatePermissionResolution,
  type InteractionResolution,
  type PendingInteraction,
  type PermissionOptionItem,
  type UserInputQuestionItem,
} from "./interaction.js";
import {
  defaultFrameScheduler,
  type AttachedViewHandle,
  type FrameScheduler,
  type PendingInteractionInput,
  type PlanEntryItem,
  type SessionMessageItem,
  type SessionPhase,
  type SessionPlanItem,
  type SessionSnapshot,
  type TranscriptItem,
  type ViewScope,
} from "./store.js";
import type {
  SessionToolItem,
  SessionToolUpdateInput,
  ToolStatus,
} from "./tools.js";

const TURN_EVENT_STARTED = 1 << 0;
const TURN_EVENT_COMPLETED = 1 << 1;
const TURN_EVENT_TEXT_DELTA = 1 << 2;

export type CardSessionSnapshot = Pick<
  SessionSnapshot,
  "sessionKey" | "phase" | "items" | "pendingInteractions"
>;

export interface CardViewSink {
  onHydrate(session: CardSessionSnapshot | null): void;
  onFlush(batch: { readonly session: CardSessionSnapshot | null }): void;
}

export interface CardViewStore {
  attachView(params: {
    scope: ViewScope;
    sink: CardViewSink;
    scheduler?: FrameScheduler;
  }): AttachedViewHandle;
  respondInteraction(params: {
    sessionKey: SessionKey;
    interactionId: string;
    expectedTurnId?: string;
    resolution: InteractionResolution;
  }): void;
}

export interface HarnessStoreSink {
  beginTurn(params: {
    sessionKey: SessionKey;
    turnId?: string;
    userText?: string;
  }): { turnId: string; userMessageId: string | null };
  appendMessageDelta(params: {
    sessionKey: SessionKey;
    role: "assistant" | "thought";
    delta: string;
    turnId?: string;
  }): string;
  replaceTurnAssistantText(params: {
    sessionKey: SessionKey;
    turnId: string;
    text: string;
    streaming?: boolean;
  }): string;
  upsertToolCall(
    sessionKey: SessionKey,
    update: SessionToolUpdateInput,
  ): string;
  updatePlan(
    sessionKey: SessionKey,
    entries: readonly PlanEntryItem[],
    turnId?: string,
  ): string;
  addNotice(
    sessionKey: SessionKey,
    notice: { tone: "info" | "warn" | "error"; text: string; turnId?: string },
  ): string;
  recordGap(sessionKey: SessionKey, omittedEvents: number): void;
  settleTurn(params: {
    sessionKey: SessionKey;
    turnId: string;
    status: "completed" | "cancelled" | "failed";
    stopReason?: string;
    diagnostic?: string;
  }): void;
  setSessionPhase(sessionKey: SessionKey, phase: SessionPhase): void;
  registerInteraction(params: {
    sessionKey: SessionKey;
    interaction: PendingInteractionInput;
  }): {
    readonly accepted: boolean;
    readonly interactionId: string;
    readonly resolution: Promise<InteractionResolution>;
  };
  revokeInteraction(
    interactionId: string,
    wireCancelResolution?: InteractionResolution,
    sessionKey?: SessionKey,
  ): boolean;
  clearSessionTranscript?(sessionKey: SessionKey): void;
}

export interface CardStore extends CardViewStore, HarnessStoreSink {
  readonly sessionKey: SessionKey;
  getSessionSnapshot(): CardSessionSnapshot;
  clearSessionTranscript(sessionKey?: SessionKey): void;
  destroy(): void;
}

export interface CreateCardStoreOptions {
  sessionKey?: SessionKey;
  maxItems?: number;
  maxItemChars?: number;
  onInteractionResolved?: (
    interactionId: string,
    resolution: InteractionResolution,
  ) => void;
}

interface PendingInteractionEntry {
  readonly interaction: PendingInteraction;
  readonly resolve: (resolution: InteractionResolution) => void;
  readonly promise: Promise<InteractionResolution>;
}

interface CardViewSubscription {
  scope: ViewScope;
  readonly sink: CardViewSink;
  readonly scheduler: FrameScheduler;
  cancelScheduled: (() => void) | null;
  detached: boolean;
}

export function createCardStore(
  options: CreateCardStoreOptions = {},
): CardStore {
  const sessionKey = options.sessionKey ?? "sk_1";
  const maxItems = Math.max(4, options.maxItems ?? 256);
  const maxItemChars = Math.max(
    256,
    options.maxItemChars ?? DEFAULT_MAX_ITEM_CHARS,
  );

  let phase: SessionPhase = "idle";
  let activeTurnId: string | null = null;
  let omittedItems = 0;
  let omittedEvents = 0;
  let nextId = 1;
  let items: TranscriptItem[] = [];
  let lastMessageIdByRole: Record<string, string | null> = {};
  const interactions = new Map<string, PendingInteractionEntry>();
  const subscriptions = new Set<CardViewSubscription>();

  const clampTextTail = (text: string) =>
    sliceSurrogateTail(text, maxItemChars);

  const revokeAllInteractions = () => {
    for (const entry of interactions.values()) {
      entry.resolve(createNeutralInteractionResolution(entry.interaction));
    }
    interactions.clear();
  };

  const buildSnapshot = (pinnedTurnId?: string): CardSessionSnapshot => {
    const visibleItems: TranscriptItem[] = [];
    if (!pinnedTurnId && (omittedItems > 0 || omittedEvents > 0)) {
      visibleItems.push({
        kind: "gap",
        id: `gap_${sessionKey}`,
        omittedItems,
        omittedEvents,
        evictedTools: [],
      });
    }
    for (const item of items) {
      if (
        item.kind !== "gap" &&
        (!pinnedTurnId || !item.turnId || item.turnId === pinnedTurnId)
      ) {
        visibleItems.push(item);
      }
    }
    const pendingInteractions: PendingInteraction[] = [];
    for (const entry of interactions.values()) {
      if (
        !pinnedTurnId ||
        !entry.interaction.turnId ||
        entry.interaction.turnId === pinnedTurnId
      ) {
        pendingInteractions.push(entry.interaction);
      }
    }
    return {
      sessionKey,
      phase,
      items: visibleItems,
      pendingInteractions,
    };
  };

  const snapshotForScope = (scope: ViewScope) =>
    scope.kind === "pinned-turn"
      ? buildSnapshot(scope.turnId)
      : buildSnapshot();

  const notifySubscribers = () => {
    for (const subscription of subscriptions) {
      if (subscription.detached || subscription.cancelScheduled) continue;
      subscription.cancelScheduled = subscription.scheduler.schedule(() => {
        subscription.cancelScheduled = null;
        if (!subscription.detached) {
          subscription.sink.onFlush({
            session: snapshotForScope(subscription.scope),
          });
        }
      });
    }
  };

  const settleInteraction = (
    interactionId: string,
    entry: PendingInteractionEntry,
    resolution: InteractionResolution,
    notifyCallback: boolean,
  ) => {
    interactions.delete(interactionId);
    entry.resolve(resolution);
    if (notifyCallback) {
      options.onInteractionResolved?.(interactionId, resolution);
    }
    if (interactions.size === 0 && phase === "requires_action") {
      phase = activeTurnId ? "running" : "idle";
    }
    notifySubscribers();
  };

  const trimExcessItems = () => {
    while (items.length > maxItems) {
      const evictIndex = items.findIndex(
        (item) =>
          item.kind !== "gap" &&
          (!activeTurnId || item.turnId !== activeTurnId),
      );
      if (evictIndex < 0) break;
      items.splice(evictIndex, 1);
      omittedItems += 1;
    }
  };

  const appendItem = (item: TranscriptItem) => {
    items.push(item);
    trimExcessItems();
    notifySubscribers();
    return item.id;
  };

  const createMessageItem = (
    role: "user" | "assistant" | "thought",
    text: string,
    turnId: string | undefined,
    streaming: boolean,
  ): SessionMessageItem => {
    const clamped = clampTextTail(text);
    return {
      kind: "message",
      id: `msg_${nextId++}`,
      role,
      ...(turnId !== undefined ? { turnId } : {}),
      text: clamped.text,
      contentRevision: 1,
      truncated: clamped.truncated,
      streaming,
    };
  };

  const updateMessageItem = (
    existing: SessionMessageItem,
    nextText: string,
    forceBumpRevision: boolean,
    preserveTruncatedFlag: boolean,
    streaming: boolean,
  ): SessionMessageItem => {
    const clamped = clampTextTail(nextText);
    return {
      ...existing,
      text: clamped.text,
      contentRevision:
        existing.contentRevision +
        (forceBumpRevision || clamped.truncated ? 1 : 0),
      truncated:
        (preserveTruncatedFlag && existing.truncated) || clamped.truncated,
      streaming,
    };
  };

  return {
    sessionKey,
    getSessionSnapshot: () => buildSnapshot(),
    attachView({ scope, sink, scheduler }) {
      const subscription: CardViewSubscription = {
        scope: { ...scope },
        sink,
        scheduler: scheduler ?? defaultFrameScheduler,
        cancelScheduled: null,
        detached: false,
      };
      const clearPending = () => {
        subscription.cancelScheduled?.();
        subscription.cancelScheduled = null;
      };
      subscriptions.add(subscription);
      sink.onHydrate(snapshotForScope(subscription.scope));
      return {
        get scope() {
          return subscription.scope;
        },
        setScope(nextScope) {
          if (subscription.detached) return;
          clearPending();
          subscription.scope = { ...nextScope };
          sink.onHydrate(snapshotForScope(subscription.scope));
        },
        flushNow() {
          if (subscription.detached) return;
          clearPending();
          sink.onFlush({ session: snapshotForScope(subscription.scope) });
        },
        detach() {
          subscription.detached = true;
          clearPending();
          subscriptions.delete(subscription);
        },
      };
    },
    beginTurn(params) {
      const turnId = params.turnId ?? `turn_${nextId++}`;
      activeTurnId = turnId;
      lastMessageIdByRole = {};
      phase = "running";
      const userMessageId = params.userText
        ? appendItem(createMessageItem("user", params.userText, turnId, false))
        : null;
      if (!userMessageId) notifySubscribers();
      return { turnId, userMessageId };
    },
    appendMessageDelta(params) {
      const turnId = params.turnId ?? activeTurnId ?? undefined;
      const existingId = lastMessageIdByRole[params.role];
      const existingIndex = existingId
        ? items.findIndex((item) => item.id === existingId)
        : -1;
      const existing =
        existingIndex >= 0
          ? (items[existingIndex] as SessionMessageItem)
          : null;
      if (
        existing &&
        existing.role === params.role &&
        (!turnId || existing.turnId === turnId)
      ) {
        items[existingIndex] = updateMessageItem(
          existing,
          existing.text + params.delta,
          false,
          true,
          true,
        );
        notifySubscribers();
        return existing.id;
      }
      const message = createMessageItem(
        params.role,
        params.delta,
        turnId,
        true,
      );
      lastMessageIdByRole[params.role] = message.id;
      if (params.role === "assistant") {
        lastMessageIdByRole["thought"] = null;
      }
      return appendItem(message);
    },
    replaceTurnAssistantText(params) {
      for (let i = items.length - 1; i >= 0; i -= 1) {
        const item = items[i]!;
        if (
          item.kind === "message" &&
          item.role === "assistant" &&
          item.turnId === params.turnId
        ) {
          items[i] = updateMessageItem(
            item,
            params.text,
            true,
            false,
            params.streaming ?? item.streaming,
          );
          notifySubscribers();
          return item.id;
        }
      }
      return appendItem(
        createMessageItem(
          "assistant",
          params.text,
          params.turnId,
          params.streaming ?? false,
        ),
      );
    },
    upsertToolCall(_sessionKey, update) {
      const existingIndex = items.findIndex(
        (item) => item.kind === "tool" && item.toolCallId === update.toolCallId,
      );
      const previous =
        existingIndex >= 0 ? (items[existingIndex] as SessionToolItem) : null;
      const turnId =
        update.turnId ?? previous?.turnId ?? activeTurnId ?? undefined;
      const outputMode = update.outputMode ?? previous?.outputMode ?? "append";
      const combinedOutput =
        update.outputText !== undefined
          ? outputMode === "replace" || !previous
            ? update.outputText
            : previous.outputText + update.outputText
          : (previous?.outputText ?? "");
      const clamped = clampTextTail(combinedOutput);
      const presentation = update.presentation ??
        previous?.presentation ?? { kind: "generic" as const };
      const id = previous?.id ?? `tool_${nextId++}`;
      const resolvedToolKind = update.toolKind ?? previous?.toolKind;
      const nextTool: SessionToolItem = {
        kind: "tool",
        id,
        toolCallId: update.toolCallId,
        ...(turnId !== undefined ? { turnId } : {}),
        title: update.title ?? previous?.title ?? update.toolCallId,
        ...(resolvedToolKind !== undefined
          ? { toolKind: resolvedToolKind }
          : {}),
        status: update.status ?? previous?.status ?? "in_progress",
        locations: update.locations
          ? [...update.locations]
          : (previous?.locations ?? []),
        outputMode,
        outputText: clamped.text,
        copyText:
          clamped.text ||
          (presentation.kind === "diff"
            ? presentation.newText || presentation.oldText || ""
            : ""),
        outputTruncated: Boolean(
          previous?.outputTruncated || clamped.truncated,
        ),
        outputLifetimeCapped: false,
        presentation,
        supplementary: update.supplementary
          ? [...update.supplementary]
          : (previous?.supplementary ?? []),
      };
      if (previous) {
        items[existingIndex] = nextTool;
      } else {
        lastMessageIdByRole = {};
        items.push(nextTool);
        trimExcessItems();
      }
      notifySubscribers();
      return id;
    },
    updatePlan(_sessionKey, entries, turnId) {
      const resolvedTurnId = turnId ?? activeTurnId ?? undefined;
      const existingIndex = items.findIndex(
        (item) => item.kind === "plan" && item.turnId === resolvedTurnId,
      );
      const id =
        existingIndex >= 0
          ? (items[existingIndex] as SessionPlanItem).id
          : `plan_${nextId++}`;
      const plan: SessionPlanItem = {
        kind: "plan",
        id,
        ...(resolvedTurnId !== undefined ? { turnId: resolvedTurnId } : {}),
        entries: [...entries],
      };
      if (existingIndex >= 0) items[existingIndex] = plan;
      else items.push(plan);
      trimExcessItems();
      notifySubscribers();
      return id;
    },
    addNotice: () => `notice_${nextId++}`,
    recordGap(_sessionKey, eventCount) {
      if (eventCount > 0) {
        omittedEvents += eventCount;
        notifySubscribers();
      }
    },
    settleTurn(params) {
      items = items.map((item) =>
        item.kind === "message" &&
        item.streaming &&
        (!item.turnId || item.turnId === params.turnId)
          ? { ...item, streaming: false }
          : item,
      );
      if (activeTurnId === params.turnId) activeTurnId = null;
      phase = params.status === "failed" ? "error" : "idle";
      notifySubscribers();
    },
    setSessionPhase(_sessionKey, nextPhase) {
      if (phase !== nextPhase) {
        phase = nextPhase;
        notifySubscribers();
      }
    },
    registerInteraction({ interaction: rawInteraction }) {
      const id = rawInteraction.id ?? `int_${nextId++}`;
      const existing = interactions.get(id);
      if (existing) {
        return {
          accepted: true,
          interactionId: id,
          resolution: existing.promise,
        };
      }
      const interaction = { ...rawInteraction, id } as PendingInteraction;
      if (interactions.size >= 16) {
        return {
          accepted: false,
          interactionId: id,
          resolution: Promise.resolve(
            createNeutralInteractionResolution(interaction),
          ),
        };
      }
      let resolve!: (resolution: InteractionResolution) => void;
      const promise = new Promise<InteractionResolution>((res) => {
        resolve = res;
      });
      interactions.set(id, { interaction, resolve, promise });
      if (phase === "running" || phase === "idle") {
        phase = "requires_action";
      }
      notifySubscribers();
      return { accepted: true, interactionId: id, resolution: promise };
    },
    respondInteraction({ interactionId, expectedTurnId, resolution }) {
      const entry = interactions.get(interactionId);
      if (
        !entry ||
        (expectedTurnId &&
          entry.interaction.turnId &&
          entry.interaction.turnId !== expectedTurnId)
      ) {
        throw new Error("Stale interaction");
      }
      if (
        entry.interaction.type === "permission" &&
        resolution.type === "permission" &&
        !validatePermissionResolution(entry.interaction, resolution.decision)
      ) {
        throw new Error("Invalid resolution");
      }
      settleInteraction(interactionId, entry, resolution, true);
    },
    revokeInteraction(interactionId, wireCancelResolution) {
      const entry = interactions.get(interactionId);
      if (!entry) return false;
      settleInteraction(
        interactionId,
        entry,
        wireCancelResolution ??
          createNeutralInteractionResolution(entry.interaction),
        false,
      );
      return true;
    },
    clearSessionTranscript() {
      revokeAllInteractions();
      items = [];
      omittedItems = 0;
      omittedEvents = 0;
      activeTurnId = null;
      lastMessageIdByRole = {};
      phase = "idle";
      notifySubscribers();
    },
    destroy() {
      for (const subscription of subscriptions) {
        subscription.detached = true;
        subscription.cancelScheduled?.();
      }
      subscriptions.clear();
      revokeAllInteractions();
    },
  };
}

export interface HarnessTurnRecord {
  readonly turnId: string;
  readonly turnNumber: number;
  readonly origin: "parent" | "worker" | "user_resume";
  readonly promptText: string;
  readonly permissionTier?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly startedAt: number;
  readonly completedAt?: number;
  readonly stopReason?: string;
  readonly diagnostic?: string;
  readonly autoDeniedCount?: number;
  readonly outputPreview?: string;
  readonly outputText?: string;
  readonly outputTotalChars?: number;
  readonly outputTruncated?: boolean;
}

export type HarnessEventPayload =
  | {
      readonly type: "turn_started";
      readonly turnId: string;
      readonly origin?: "parent" | "worker" | "user_resume";
      readonly promptPreview?: string;
    }
  | {
      readonly type: "steer_injected";
      readonly turnId: string;
      readonly origin: "parent" | "ui";
      readonly messagePreview: string;
    }
  | { readonly type: "text_delta"; readonly text: string }
  | { readonly type: "thought_delta"; readonly text: string }
  | {
      readonly type: "status_note";
      readonly text: string;
      readonly tone?: "info" | "warn";
    }
  | {
      readonly type: "tool_call";
      readonly toolCallId: string;
      readonly title: string;
      readonly kind?: string;
      readonly status: ToolStatus;
      readonly locations?: readonly string[];
      readonly outputDelta?: string;
      readonly outputSnapshot?: string;
    }
  | {
      readonly type: "plan_updated";
      readonly entries: readonly {
        readonly content: string;
        readonly status: string;
      }[];
    }
  | {
      readonly type: "action_required";
      readonly requestId: string;
      readonly kind: "permission" | "user_input" | "elicitation";
      readonly title: string;
    }
  | {
      readonly type: "action_resolved";
      readonly requestId: string;
      readonly outcome: string;
    }
  | {
      readonly type: "action_revoked";
      readonly requestId: string;
      readonly reason: string;
    }
  | {
      readonly type: "gap";
      readonly omittedEvents: number;
      readonly beforeSeq: number;
    }
  | {
      readonly type: "turn_completed";
      readonly turnId: string;
      readonly stopReason: string;
      readonly finalText: string;
      readonly diagnostic?: string;
    };

export interface HarnessSessionEvent {
  readonly seq: number;
  readonly timestamp: number;
  readonly turnId?: string;
  readonly payload: HarnessEventPayload;
}

export interface HarnessPendingRequest {
  readonly requestId: string;
  readonly sessionId: string;
  readonly turnId?: string;
  readonly kind: "permission" | "user_input" | "elicitation";
  readonly title: string;
  readonly requiresExplicitSelection?: boolean;
  readonly locations?: readonly string[];
  readonly detailsPreview?: string;
  readonly questions?: readonly UserInputQuestionItem[];
  readonly options?: readonly {
    readonly optionId: string;
    readonly label: string;
    readonly kind: string;
  }[];
  readonly requestedSchema?: Readonly<Record<string, unknown>>;
}

export interface HarnessTranscriptPage {
  readonly status: "live" | "retained" | "expired";
  readonly session?: {
    readonly sessionId: string;
    readonly state?: string;
    readonly title?: string;
    readonly cwd?: string;
    readonly activeTurnId?: string;
  };
  readonly cursor: number;
  readonly gapBeforeSeq?: number;
  readonly events: readonly HarnessSessionEvent[];
  readonly turns: readonly HarnessTurnRecord[];
  readonly totalTurns?: number;
  readonly turnsHasMore?: boolean;
  readonly turnsVersion?: string;
  readonly turnsOmitted?: boolean;
  readonly pendingRequests: readonly HarnessPendingRequest[];
}

export type HarnessAdapterScope =
  | { readonly kind: "full" }
  | { readonly kind: "card"; readonly pinnedTurnId: string };

export interface HarnessTranscriptAdapterOptions {
  sessionId: string;
  viewToken?: string;
  scope?: HarnessAdapterScope;
  store?: HarnessStoreSink;
  sessionKey?: SessionKey;
  onActionRequired?: (request: HarnessPendingRequest) => void;
}

export interface ApplyTranscriptPageResult {
  readonly status: "live" | "retained" | "expired";
  readonly resetTriggered: boolean;
  readonly needsReloadFromZero: boolean;
  readonly shouldContinuePolling: boolean;
  readonly nextAfterSeq: number;
  readonly knownTurnsVersion: string | undefined;
  readonly appliedEventsCount: number;
}

export interface AppendTurnOutputSliceParams {
  readonly turnId: string;
  readonly offset: number;
  readonly slice: string;
  readonly totalChars?: number;
  readonly truncated?: boolean;
}

export interface HarnessAdapterSnapshot {
  readonly sessionId: string;
  readonly viewToken?: string;
  readonly scope: HarnessAdapterScope;
  readonly status: "live" | "retained" | "expired";
  readonly cursor: number;
  readonly knownTurnsVersion?: string;
  readonly turns: readonly HarnessTurnRecord[];
  readonly pendingRequests: readonly HarnessPendingRequest[];
  readonly gapBeforeSeq: number;
}

export interface HarnessTranscriptAdapter {
  getSnapshot(): HarnessAdapterSnapshot;
  getNextPollParams(): {
    readonly sessionId: string;
    readonly afterSeq: number;
    readonly knownTurnsVersion?: string;
  };
  setSession(nextSessionId: string, nextScope?: HarnessAdapterScope): void;
  applyTranscriptPage(
    page: HarnessTranscriptPage,
    requestedAfterSeq?: number,
  ): ApplyTranscriptPageResult;
  appendTurnOutputSlice(params: AppendTurnOutputSliceParams): {
    readonly applied: boolean;
    readonly currentLength: number;
    readonly nextOffset: number;
  };
}

function areAdapterScopesEqual(
  left: HarnessAdapterScope,
  right: HarnessAdapterScope,
): boolean {
  if (left.kind !== right.kind) return false;
  return left.kind === "full"
    ? true
    : left.pinnedTurnId === (right as { pinnedTurnId: string }).pinnedTurnId;
}

function parseTurnsVersion(
  version: string | undefined,
): { turnCount: number; epoch: string } | null {
  if (!version) return null;
  const match =
    /^(?:(\d+):(.+)|(?:live|retained)(?:-card)?:(\d+):[^:]*:[^:]*:([^:]+))/.exec(
      version,
    );
  if (!match) return null;
  const turnCount = Number(match[1] ?? match[3]);
  return Number.isSafeInteger(turnCount) && turnCount >= 0
    ? { turnCount, epoch: (match[2] ?? match[4])! }
    : null;
}

function stopReasonToTurnStatus(
  stopReason: string | undefined,
): "completed" | "cancelled" | "failed" {
  return stopReason === "cancelled"
    ? "cancelled"
    : stopReason === "error" || stopReason === "failed"
      ? "failed"
      : "completed";
}

interface TurnSliceState {
  totalLength: number;
  tailText: string;
  truncated: boolean;
}

export function createHarnessTranscriptAdapter(
  options: HarnessTranscriptAdapterOptions,
): HarnessTranscriptAdapter {
  const { store, sessionKey, viewToken, onActionRequired } = options;
  let sessionId = options.sessionId;
  let scope: HarnessAdapterScope = options.scope
    ? { ...options.scope }
    : { kind: "full" };
  let status: "live" | "retained" | "expired" = "live";
  let cursor = 0;
  let knownTurnsVersion: string | undefined;
  let gapBeforeSeq = 0;
  let turnsById = new Map<string, HarnessTurnRecord>();
  let turnOrder: string[] = [];
  let visibleRequests: HarnessPendingRequest[] = [];
  const mirroredRequestIds = new Map<string, string>();
  const startedTurns = new Set<string>();
  const settledTurns = new Set<string>();
  const sliceStates = new Map<string, TurnSliceState>();

  const clampSliceTail = (text: string) =>
    sliceSurrogateTail(text, DEFAULT_MAX_ITEM_CHARS);

  const readClampedSliceTail = (sliceState: TurnSliceState) => {
    const clamped = clampSliceTail(sliceState.tailText);
    sliceState.tailText = clamped.text;
    if (clamped.truncated) sliceState.truncated = true;
    return clamped.text;
  };

  const isTurnInScope = (turnId?: string) =>
    scope.kind === "full" || !turnId || turnId === scope.pinnedTurnId;

  const ensureTurnStarted = (turnId: string, userText?: string) => {
    if (!store || !sessionKey || startedTurns.has(turnId)) return;
    startedTurns.add(turnId);
    const promptText =
      userText ?? (turnsById.get(turnId)?.promptText || undefined);
    store.beginTurn({
      sessionKey,
      turnId,
      ...(promptText !== undefined ? { userText: promptText } : {}),
    });
  };

  const settleTurnInStore = (
    turnId: string,
    stopReason?: string,
    diagnostic?: string,
  ) => {
    if (!store || !sessionKey || settledTurns.has(turnId)) return;
    settledTurns.add(turnId);
    store.settleTurn({
      sessionKey,
      turnId,
      status: stopReasonToTurnStatus(stopReason),
      ...(stopReason !== undefined ? { stopReason } : {}),
      ...(diagnostic !== undefined ? { diagnostic } : {}),
    });
  };

  const replaceAssistantText = (
    turnId: string,
    text: string,
    streaming: boolean,
  ) => {
    if (store && sessionKey) {
      store.replaceTurnAssistantText({
        sessionKey,
        turnId,
        text,
        streaming,
      });
    }
  };

  const resetAdapterState = () => {
    cursor = 0;
    knownTurnsVersion = undefined;
    gapBeforeSeq = 0;
    turnsById = new Map();
    turnOrder = [];
    visibleRequests = [];
    startedTurns.clear();
    settledTurns.clear();
    sliceStates.clear();
    if (store) {
      if (sessionKey && store.clearSessionTranscript) {
        store.clearSessionTranscript(sessionKey);
      } else {
        for (const interactionId of mirroredRequestIds.values()) {
          store.revokeInteraction(interactionId, undefined, sessionKey);
        }
      }
    }
    mirroredRequestIds.clear();
  };

  const syncMirroredInteractions = (
    requests: readonly HarnessPendingRequest[],
  ) => {
    if (!store || !sessionKey) return;
    const incomingIds = new Set(requests.map((request) => request.requestId));
    for (const [requestId, interactionId] of mirroredRequestIds) {
      if (!incomingIds.has(requestId)) {
        store.revokeInteraction(interactionId, undefined, sessionKey);
        mirroredRequestIds.delete(requestId);
      }
    }
    for (const request of requests) {
      if (mirroredRequestIds.has(request.requestId)) continue;
      const baseFields = {
        id: request.requestId,
        sessionId: request.sessionId,
        ...(request.turnId ? { turnId: request.turnId } : {}),
      };
      const interaction: PendingInteraction =
        request.kind === "user_input"
          ? {
              ...baseFields,
              type: "user_input",
              title: request.title,
              questions: request.questions ? [...request.questions] : [],
            }
          : request.kind === "elicitation"
            ? {
                ...baseFields,
                type: "elicitation",
                mode: "form",
                message: request.title,
                ...(request.requestedSchema
                  ? { requestedSchema: request.requestedSchema }
                  : {}),
              }
            : {
                ...baseFields,
                type: "permission",
                title: request.title,
                ...(request.detailsPreview
                  ? { description: request.detailsPreview }
                  : {}),
                ...(request.locations
                  ? { locations: [...request.locations] }
                  : {}),
                ...(request.requiresExplicitSelection !== undefined
                  ? {
                      requiresExplicitSelection:
                        request.requiresExplicitSelection,
                    }
                  : {}),
                options: (request.options ?? []).map(
                  (option): PermissionOptionItem => ({
                    id: option.optionId,
                    name: option.label,
                    kind: option.kind,
                  }),
                ),
              };
      const registered = store.registerInteraction({ sessionKey, interaction });
      if (registered.accepted) {
        mirroredRequestIds.set(request.requestId, registered.interactionId);
        onActionRequired?.(request);
      }
    }
  };

  const applySessionEvent = (event: HarnessSessionEvent) => {
    if (!store || !sessionKey || !isTurnInScope(event.turnId)) return;
    const payload = event.payload;
    const turnField = event.turnId ? { turnId: event.turnId } : {};

    if (payload.type === "turn_started") {
      ensureTurnStarted(payload.turnId, payload.promptPreview);
    } else if (
      payload.type === "text_delta" ||
      payload.type === "thought_delta"
    ) {
      store.appendMessageDelta({
        sessionKey,
        role: payload.type === "text_delta" ? "assistant" : "thought",
        delta: payload.text,
        ...turnField,
      });
    } else if (payload.type === "tool_call") {
      store.upsertToolCall(sessionKey, {
        toolCallId: payload.toolCallId,
        ...turnField,
        title: payload.title,
        ...(payload.kind ? { toolKind: payload.kind } : {}),
        status: payload.status,
        ...(payload.locations ? { locations: payload.locations } : {}),
        ...(payload.outputSnapshot !== undefined
          ? { outputMode: "replace", outputText: payload.outputSnapshot }
          : payload.outputDelta !== undefined
            ? { outputMode: "append", outputText: payload.outputDelta }
            : {}),
      });
    } else if (payload.type === "plan_updated") {
      store.updatePlan(sessionKey, payload.entries, event.turnId);
    } else if (payload.type === "status_note") {
      store.addNotice(sessionKey, {
        tone: payload.tone ?? "info",
        text: payload.text,
        ...turnField,
      });
    } else if (payload.type === "gap") {
      store.recordGap(sessionKey, payload.omittedEvents);
    } else if (payload.type === "turn_completed") {
      ensureTurnStarted(payload.turnId);
      if (payload.finalText) {
        replaceAssistantText(payload.turnId, payload.finalText, false);
      }
      settleTurnInStore(payload.turnId, payload.stopReason, payload.diagnostic);
    }
  };

  return {
    getSnapshot: () => ({
      sessionId,
      ...(viewToken !== undefined ? { viewToken } : {}),
      scope,
      status,
      cursor,
      ...(knownTurnsVersion !== undefined ? { knownTurnsVersion } : {}),
      turns: turnOrder
        .map((turnId) => {
          const turn = turnsById.get(turnId);
          if (!turn) return undefined;
          const sliceState = sliceStates.get(turnId);
          return sliceState
            ? {
                ...turn,
                outputText: readClampedSliceTail(sliceState),
                outputTotalChars:
                  turn.outputTotalChars ?? sliceState.totalLength,
                outputTruncated: Boolean(
                  turn.outputTruncated || sliceState.truncated,
                ),
              }
            : turn;
        })
        .filter((turn): turn is HarnessTurnRecord => turn !== undefined),
      pendingRequests: [...visibleRequests],
      gapBeforeSeq,
    }),
    getNextPollParams: () => ({
      sessionId,
      afterSeq: cursor,
      ...(knownTurnsVersion !== undefined ? { knownTurnsVersion } : {}),
    }),
    setSession(nextSessionId, nextScope) {
      if (
        nextSessionId !== sessionId ||
        (nextScope && !areAdapterScopesEqual(nextScope, scope))
      ) {
        sessionId = nextSessionId;
        if (nextScope) scope = { ...nextScope };
        status = "live";
        resetAdapterState();
      }
    },
    applyTranscriptPage(page, requestedAfterSeq = cursor) {
      status = page.status;
      if (page.status === "expired") {
        if (store && sessionKey) store.setSessionPhase(sessionKey, "expired");
        visibleRequests = [];
        syncMirroredInteractions([]);
        return {
          status: "expired",
          resetTriggered: false,
          needsReloadFromZero: false,
          shouldContinuePolling: false,
          nextAfterSeq: cursor,
          knownTurnsVersion,
          appliedEventsCount: 0,
        };
      }

      let resetTriggered = false;
      if (page.session?.sessionId && page.session.sessionId !== sessionId) {
        sessionId = page.session.sessionId;
        resetAdapterState();
        resetTriggered = true;
      }
      if (!resetTriggered && page.cursor < requestedAfterSeq) {
        resetAdapterState();
        resetTriggered = true;
      }
      if (
        !resetTriggered &&
        knownTurnsVersion !== undefined &&
        page.turnsVersion !== undefined &&
        page.turnsVersion !== knownTurnsVersion
      ) {
        const previousVersion = parseTurnsVersion(knownTurnsVersion);
        const nextVersion = parseTurnsVersion(page.turnsVersion);
        if (
          !previousVersion ||
          !nextVersion ||
          previousVersion.epoch !== nextVersion.epoch ||
          nextVersion.turnCount < previousVersion.turnCount ||
          (page.cursor === cursor &&
            requestedAfterSeq > 0 &&
            page.turnsOmitted === true)
        ) {
          resetAdapterState();
          resetTriggered = true;
        }
      }

      if (
        resetTriggered &&
        (requestedAfterSeq > 0 || page.turnsOmitted === true)
      ) {
        return {
          status: page.status,
          resetTriggered: true,
          needsReloadFromZero: true,
          shouldContinuePolling: page.status === "live",
          nextAfterSeq: 0,
          knownTurnsVersion: undefined,
          appliedEventsCount: 0,
        };
      }

      if (page.turnsVersion !== undefined) {
        knownTurnsVersion = page.turnsVersion;
      }
      if (page.gapBeforeSeq !== undefined && page.gapBeforeSeq > gapBeforeSeq) {
        const omittedDelta = page.gapBeforeSeq - Math.max(gapBeforeSeq, cursor);
        gapBeforeSeq = page.gapBeforeSeq;
        if (omittedDelta > 0 && store && sessionKey) {
          store.recordGap(sessionKey, omittedDelta);
        }
      }

      const newEvents = page.events
        .filter((event) => event.seq > cursor)
        .sort((a, b) => a.seq - b.seq);
      const turnEventFlags = new Map<string, number>();
      const recordTurnEventFlag = (turnId: string | undefined, bit: number) => {
        if (turnId) {
          turnEventFlags.set(turnId, (turnEventFlags.get(turnId) ?? 0) | bit);
        }
      };
      for (const event of newEvents) {
        const payload = event.payload;
        if (payload.type === "turn_started") {
          recordTurnEventFlag(payload.turnId, TURN_EVENT_STARTED);
        } else if (payload.type === "turn_completed") {
          recordTurnEventFlag(payload.turnId, TURN_EVENT_COMPLETED);
        } else if (payload.type === "text_delta") {
          recordTurnEventFlag(event.turnId, TURN_EVENT_TEXT_DELTA);
        }
      }

      const previousTurnsById = turnsById;
      if (!page.turnsOmitted) {
        const nextOrder: string[] = [];
        const nextTurnsById = new Map<string, HarnessTurnRecord>();
        for (const incomingTurn of page.turns) {
          const existingTurn = previousTurnsById.get(incomingTurn.turnId);
          const sliceState = sliceStates.get(incomingTurn.turnId);
          if (
            incomingTurn.outputText !== undefined &&
            sliceState &&
            incomingTurn.outputText.length >= sliceState.totalLength
          ) {
            const clamped = clampSliceTail(incomingTurn.outputText);
            sliceState.tailText = clamped.text;
            sliceState.truncated = clamped.truncated;
            sliceState.totalLength = incomingTurn.outputText.length;
          }
          nextOrder.push(incomingTurn.turnId);
          let mergedRecord: HarnessTurnRecord = { ...incomingTurn };
          if (
            incomingTurn.outputText === undefined &&
            existingTurn?.outputText !== undefined
          ) {
            const merged: Record<string, unknown> = { ...existingTurn };
            for (const [key, value] of Object.entries(incomingTurn)) {
              if (value !== undefined) merged[key] = value;
            }
            mergedRecord = merged as unknown as HarnessTurnRecord;
          }
          nextTurnsById.set(incomingTurn.turnId, mergedRecord);
        }
        turnOrder = nextOrder;
        turnsById = nextTurnsById;

        if (store && sessionKey) {
          for (const incomingTurn of page.turns) {
            if (!isTurnInScope(incomingTurn.turnId)) continue;
            const flags = turnEventFlags.get(incomingTurn.turnId) ?? 0;
            let hydrateText: string | undefined;
            if (
              !startedTurns.has(incomingTurn.turnId) &&
              (flags & TURN_EVENT_STARTED) === 0
            ) {
              ensureTurnStarted(
                incomingTurn.turnId,
                incomingTurn.promptText || undefined,
              );
              hydrateText =
                incomingTurn.outputText ?? incomingTurn.outputPreview;
            } else if (
              startedTurns.has(incomingTurn.turnId) &&
              incomingTurn.outputText !== undefined &&
              (flags & (TURN_EVENT_COMPLETED | TURN_EVENT_TEXT_DELTA)) === 0 &&
              incomingTurn.outputText !==
                previousTurnsById.get(incomingTurn.turnId)?.outputText
            ) {
              hydrateText = incomingTurn.outputText;
            }
            if (hydrateText) {
              replaceAssistantText(
                incomingTurn.turnId,
                hydrateText,
                incomingTurn.completedAt === undefined,
              );
            }
          }
        }
      }

      let appliedEventsCount = 0;
      for (const event of newEvents) {
        cursor = event.seq;
        appliedEventsCount += 1;
        applySessionEvent(event);
      }
      if (page.cursor > cursor) cursor = page.cursor;

      if (!page.turnsOmitted) {
        for (const incomingTurn of page.turns) {
          if (
            isTurnInScope(incomingTurn.turnId) &&
            startedTurns.has(incomingTurn.turnId) &&
            incomingTurn.completedAt !== undefined
          ) {
            settleTurnInStore(
              incomingTurn.turnId,
              incomingTurn.stopReason,
              incomingTurn.diagnostic,
            );
          }
        }
      }

      const pinnedTurnId = scope.kind === "card" ? scope.pinnedTurnId : null;
      visibleRequests =
        pinnedTurnId !== null
          ? page.pendingRequests.filter(
              (request) =>
                request.turnId === undefined || request.turnId === pinnedTurnId,
            )
          : [...page.pendingRequests];
      syncMirroredInteractions(visibleRequests);

      if (store && sessionKey && page.session?.state) {
        const sessionState = page.session.state;
        store.setSessionPhase(
          sessionKey,
          visibleRequests.length > 0
            ? "requires_action"
            : sessionState === "running" || sessionState === "starting"
              ? "running"
              : sessionState === "closing"
                ? "cancelling"
                : sessionState === "closed"
                  ? "closed"
                  : sessionState === "failed"
                    ? "error"
                    : "idle",
        );
      }

      const isTerminal =
        page.session?.state === "closed" || page.session?.state === "failed";
      return {
        status: page.status,
        resetTriggered,
        needsReloadFromZero: false,
        shouldContinuePolling: page.status === "live" && !isTerminal,
        nextAfterSeq: cursor,
        knownTurnsVersion,
        appliedEventsCount,
      };
    },
    appendTurnOutputSlice(params) {
      const existingTurn = turnsById.get(params.turnId);
      let sliceState = sliceStates.get(params.turnId);
      const currentLength = sliceState
        ? sliceState.totalLength
        : (existingTurn?.outputText?.length ?? 0);
      if (
        params.offset < 0 ||
        !Number.isSafeInteger(params.offset) ||
        (params.offset > 0 && currentLength !== params.offset)
      ) {
        return {
          applied: false,
          currentLength,
          nextOffset: currentLength,
        };
      }
      if (!sliceState) {
        const clamped = clampSliceTail(
          params.offset > 0 && existingTurn?.outputText
            ? existingTurn.outputText
            : "",
        );
        sliceState = {
          totalLength: params.offset,
          tailText: clamped.text,
          truncated: clamped.truncated,
        };
        sliceStates.set(params.turnId, sliceState);
      }
      if (params.offset === 0) {
        const clamped = clampSliceTail(params.slice);
        sliceState.tailText = clamped.text;
        sliceState.truncated = clamped.truncated;
        sliceState.totalLength = params.slice.length;
      } else {
        sliceState.tailText += params.slice;
        if (sliceState.tailText.length > DEFAULT_MAX_ITEM_CHARS * 2) {
          readClampedSliceTail(sliceState);
        }
        sliceState.totalLength += params.slice.length;
      }
      const baseTurn: HarnessTurnRecord = existingTurn ?? {
        turnId: params.turnId,
        turnNumber: turnOrder.length + 1,
        origin: "worker",
        promptText: "",
        startedAt: Date.now(),
      };
      const isTruncated = Boolean(
        params.truncated ||
        sliceState.truncated ||
        sliceState.tailText.length > DEFAULT_MAX_ITEM_CHARS,
      );
      const updatedTurn: HarnessTurnRecord = {
        ...baseTurn,
        outputTotalChars: params.totalChars ?? sliceState.totalLength,
        ...(params.truncated !== undefined || isTruncated
          ? { outputTruncated: isTruncated }
          : {}),
      };
      if (!turnsById.has(params.turnId)) turnOrder.push(params.turnId);
      turnsById.set(params.turnId, updatedTurn);
      if (store && sessionKey && isTurnInScope(params.turnId)) {
        ensureTurnStarted(params.turnId, updatedTurn.promptText || undefined);
        if (params.offset === 0 || updatedTurn.completedAt !== undefined) {
          replaceAssistantText(
            params.turnId,
            readClampedSliceTail(sliceState),
            updatedTurn.completedAt === undefined,
          );
        } else if (params.slice.length > 0) {
          store.appendMessageDelta({
            sessionKey,
            role: "assistant",
            delta: params.slice,
            turnId: params.turnId,
          });
        }
      }
      return {
        applied: true,
        currentLength: sliceState.totalLength,
        nextOffset: sliceState.totalLength,
      };
    },
  };
}
