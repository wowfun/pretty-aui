import {
  DEFAULT_MAX_ITEM_CHARS,
  DEFAULT_MAX_TOOL_LIFETIME_CHARS,
  DEFAULT_MAX_TOOL_OUTPUT_CHARS,
  createTailBuffer,
  sliceSurrogatePrefix,
  type TailBuffer,
} from "./buffer.js";
import {
  SessionError,
  createComposerManager,
  type ComposerActionFn,
  type ComposerAttachment,
  type ComposerDraftSnapshot,
  type ComposerManager,
  type ComposerManagerOptions,
  type SessionKey,
} from "./composer.js";
import {
  createNeutralInteractionResolution,
  validatePermissionResolution,
  type InteractionResolution,
  type PendingInteraction,
} from "./interaction.js";
import {
  createMutableToolRecord,
  type MutableToolRecord,
  type SessionToolItem,
  type SessionToolUpdateInput,
} from "./tools.js";

export const DEFAULT_MAX_SESSIONS = 16;
export const DEFAULT_MAX_ITEMS_PER_SESSION = 1_000;
export const DEFAULT_MAX_NOTICES_PER_SESSION = 64;
export const DEFAULT_MAX_COLLECTION_ITEMS = 256;
export const DEFAULT_MAX_PENDING_INTERACTIONS = 16;

export type ConnectionPhase =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "error"
  | "destroyed";

export type SessionPhase =
  | "idle"
  | "running"
  | "requires_action"
  | "cancelling"
  | "expired"
  | "closed"
  | "error";

export type ContentBlock =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "image";
      readonly mimeType: string;
      readonly data: string;
      readonly uri?: string;
    }
  | {
      readonly type: "resource_link";
      readonly uri: string;
      readonly name?: string;
      readonly mimeType?: string;
    };

export interface SessionConfigOption {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly category?: string;
  readonly type: "select" | "boolean";
  readonly currentValue: string | boolean;
  readonly options?: readonly {
    readonly id: string;
    readonly name: string;
    readonly description?: string;
  }[];
}

export interface SessionCommandDescriptor {
  readonly name: string;
  readonly description?: string;
  readonly inputHint?: string;
}

export interface PlanEntryItem {
  readonly content: string;
  readonly status: string;
  readonly priority?: string;
}

export interface EvictedToolSummary {
  readonly title: string;
  readonly toolKind?: string;
  readonly locations: readonly string[];
}

export interface SessionGapItem {
  readonly kind: "gap";
  readonly id: string;
  readonly omittedItems: number;
  readonly omittedEvents: number;
  readonly evictedTools: readonly EvictedToolSummary[];
}

export interface SessionMessageItem {
  readonly kind: "message";
  readonly id: string;
  readonly role: "user" | "assistant" | "thought";
  readonly turnId?: string;
  readonly text: string;
  readonly contentRevision: number;
  readonly truncated: boolean;
  readonly streaming: boolean;
  readonly attachments?: readonly ComposerAttachment[];
}

export interface SessionPlanItem {
  readonly kind: "plan";
  readonly id: string;
  readonly turnId?: string;
  readonly entries: readonly PlanEntryItem[];
}

export interface SessionNoticeItem {
  readonly id: string;
  readonly tone: "info" | "warn" | "error";
  readonly text: string;
  readonly turnId?: string;
}

export type TranscriptItem =
  SessionGapItem | SessionMessageItem | SessionToolItem | SessionPlanItem;

export interface TurnRecordSnapshot {
  readonly turnId: string;
  readonly status:
    "dispatched" | "running" | "completed" | "cancelled" | "failed";
  readonly stopReason?: string;
  readonly diagnostic?: string;
}

export interface SessionSnapshot {
  readonly sessionKey: SessionKey;
  readonly remoteSessionId: string;
  readonly title?: string;
  readonly cwd?: string;
  readonly phase: SessionPhase;
  readonly historyGap: boolean;
  readonly activeTurnId: string | null;
  readonly cancellingFenceCount: number;
  readonly items: readonly TranscriptItem[];
  readonly notices: readonly SessionNoticeItem[];
  readonly configOptions: readonly SessionConfigOption[];
  readonly commands: readonly SessionCommandDescriptor[];
  readonly pendingInteractions: readonly PendingInteraction[];
  readonly turns: readonly TurnRecordSnapshot[];
  readonly composer: ComposerDraftSnapshot;
}

export interface SessionSummarySnapshot {
  readonly sessionKey: SessionKey;
  readonly remoteSessionId: string;
  readonly title?: string;
  readonly phase: SessionPhase;
  readonly pendingInteractionCount: number;
}

export interface StoreSnapshot {
  readonly mutationSeq: number;
  readonly connectionPhase: ConnectionPhase;
  readonly protocolVersion: 1 | 2 | null;
  readonly agentName?: string;
  readonly activeSessionKey: SessionKey | null;
  readonly sessions: readonly SessionSnapshot[];
}

export type DiagnosticCode =
  | "COMPOSER_ACTION_STALE"
  | "INTERACTION_LIMIT"
  | "CANCEL_ACK_TIMEOUT"
  | "UNCORRELATED_IDLE_IGNORED"
  | "STALE_SESSION_STATE"
  | "COLLECTION_TRUNCATED"
  | "HISTORY_EVICTED";

export type LifecycleEvent =
  | {
      readonly type: "phase_changed";
      readonly connectionPhase: ConnectionPhase;
      readonly sessionKey?: SessionKey;
      readonly sessionPhase?: SessionPhase;
    }
  | {
      readonly type: "session_selected";
      readonly sessionKey: SessionKey | null;
    }
  | {
      readonly type: "turn_started";
      readonly sessionKey: SessionKey;
      readonly turnId: string;
    }
  | {
      readonly type: "turn_settled";
      readonly sessionKey: SessionKey;
      readonly turnId: string;
      readonly status: "completed" | "cancelled" | "failed";
      readonly stopReason?: string;
    }
  | {
      readonly type: "interaction_added";
      readonly sessionKey: SessionKey;
      readonly interaction: PendingInteraction;
    }
  | {
      readonly type: "interaction_resolved";
      readonly sessionKey: SessionKey;
      readonly interactionId: string;
    }
  | {
      readonly type: "gap_updated";
      readonly sessionKey: SessionKey;
      readonly gap: SessionGapItem;
    }
  | {
      readonly type: "error";
      readonly error: SessionError;
      readonly sessionKey?: SessionKey;
    }
  | {
      readonly type: "diagnostic";
      readonly code: DiagnosticCode;
      readonly sessionKey?: SessionKey;
      readonly sessionId?: string;
      readonly detail?: string;
    };

export const DirtyMask = {
  NONE: 0,
  TEXT: 1 << 0,
  STATUS: 1 << 1,
  META: 1 << 2,
  CHROME: 1 << 3,
  STRUCTURE: 1 << 4,
} as const;

export type ViewScope =
  | { readonly kind: "active-session" }
  | { readonly kind: "session"; readonly sessionKey: SessionKey }
  | {
      readonly kind: "pinned-turn";
      readonly sessionKey: SessionKey;
      readonly turnId: string;
    };

export interface FrameScheduler {
  schedule(callback: () => void): () => void;
}

export const defaultFrameScheduler: FrameScheduler = {
  schedule(callback) {
    if (typeof requestAnimationFrame === "function") {
      const id = requestAnimationFrame(() => callback());
      return () => cancelAnimationFrame(id);
    }
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) callback();
    });
    return () => {
      cancelled = true;
    };
  },
};

export interface ViewFlushBatch {
  readonly mutationSeq: number;
  readonly session: SessionSnapshot | null;
  readonly activeSessionKey: SessionKey | null;
  readonly sessionSummaries: readonly SessionSummarySnapshot[];
  readonly connectionPhase: ConnectionPhase;
  readonly dirtyItems: ReadonlyMap<string, number>;
  readonly sessionDirtyMask: number;
}

export interface SessionViewSink {
  onHydrate(
    session: SessionSnapshot | null,
    store: StoreSnapshot,
    mutationSeq: number,
  ): void;
  onFlush(batch: ViewFlushBatch): void;
}

export interface AttachedViewHandle {
  readonly scope: ViewScope;
  setScope(nextScope: ViewScope): void;
  flushNow(): void;
  detach(): void;
}

export type PendingInteractionInput = PendingInteraction extends infer U
  ? U extends PendingInteraction
    ? Omit<U, "id"> & { readonly id?: string }
    : never
  : never;

export interface TurnSubmission {
  readonly sessionKey: SessionKey;
  readonly turnId: string;
  readonly dispatched: Promise<void>;
  readonly settled: Promise<{
    readonly status: "completed" | "cancelled" | "failed";
    readonly stopReason?: string;
  }>;
}

export interface ConversationStoreOptions {
  maxSessions?: number;
  maxItemsPerSession?: number;
  maxNoticesPerSession?: number;
  maxCollectionItems?: number;
  maxPendingInteractions?: number;
  maxItemChars?: number;
  maxToolOutputChars?: number;
  maxToolLifetimeChars?: number;
  maxSingleImageBytes?: number;
  maxAttachmentsPerDraft?: number;
  maxSentImagePreviews?: number;
}

export interface SessionStore {
  readonly isDestroyed: boolean;
  readonly mutationSeq: number;

  getSnapshot(): StoreSnapshot;
  getSessionSummaries(): readonly SessionSummarySnapshot[];
  getSessionSnapshot(sessionKey: SessionKey): SessionSnapshot | null;
  findSessionKeyByRemoteId(remoteSessionId: string): SessionKey | null;

  onLifecycle(listener: (event: LifecycleEvent) => void): () => void;
  attachView(params: {
    scope: ViewScope;
    sink: SessionViewSink;
    scheduler?: FrameScheduler;
  }): AttachedViewHandle;

  setConnectionState(params: {
    phase: ConnectionPhase;
    protocolVersion?: 1 | 2 | null;
    agentName?: string;
  }): void;

  reserveSessionSlot(): () => void;
  createSession(params: {
    remoteSessionId: string;
    title?: string;
    cwd?: string;
    historyGap?: boolean;
    configOptions?: readonly SessionConfigOption[];
    commands?: readonly SessionCommandDescriptor[];
    select?: boolean;
  }): SessionKey;
  rebindRemoteSessionId(
    sessionKey: SessionKey,
    nextRemoteSessionId: string,
  ): void;
  removeSession(sessionKey: SessionKey): void;
  selectSession(sessionKey: SessionKey | null): void;
  setSessionPhase(sessionKey: SessionKey, phase: SessionPhase): void;
  setSessionTitle(sessionKey: SessionKey, title: string | undefined): void;
  setCancellingFence(sessionKey: SessionKey, count: number): void;
  setConfigOptions(
    sessionKey: SessionKey,
    options: readonly SessionConfigOption[],
  ): void;
  setCommands(
    sessionKey: SessionKey,
    commands: readonly SessionCommandDescriptor[],
  ): void;

  beginTurn(params: {
    sessionKey: SessionKey;
    turnId?: string;
    userText?: string;
    attachments?: readonly ComposerAttachment[];
  }): { turnId: string; userMessageId: string | null };
  appendMessageDelta(params: {
    sessionKey: SessionKey;
    role: "user" | "assistant" | "thought";
    delta: string;
    turnId?: string;
    messageId?: string;
  }): string;
  replaceTurnAssistantText(params: {
    sessionKey: SessionKey;
    turnId: string;
    text: string;
    streaming?: boolean;
  }): string;
  replaceMessageText(params: {
    sessionKey: SessionKey;
    role: "user" | "assistant" | "thought";
    text: string;
    messageId?: string;
    turnId?: string;
    streaming?: boolean;
    clearIfEmpty?: boolean;
  }): string | null;
  removeItem(sessionKey: SessionKey, itemId: string): boolean;
  abortTurn(params: {
    sessionKey: SessionKey;
    turnId: string;
    userMessageId?: string | null;
  }): void;
  clearSessionTranscript(sessionKey: SessionKey): void;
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
    nextSessionPhase?: SessionPhase;
  }): void;

  registerInteraction(params: {
    sessionKey: SessionKey;
    interaction: PendingInteractionInput;
  }): {
    readonly accepted: boolean;
    readonly interactionId: string;
    readonly resolution: Promise<InteractionResolution>;
  };
  respondInteraction(params: {
    sessionKey: SessionKey;
    interactionId: string;
    expectedTurnId?: string;
    resolution: InteractionResolution;
  }): void;
  completeElicitationById(elicitationId: string): boolean;
  revokeInteraction(
    interactionId: string,
    wireCancelResolution?: InteractionResolution,
    sessionKey?: SessionKey,
  ): boolean;

  emitDiagnostic(params: {
    code: DiagnosticCode;
    sessionKey?: SessionKey;
    sessionId?: string;
    detail?: string;
  }): void;
  emitError(error: SessionError, sessionKey?: SessionKey): void;

  destroy(): void;
}

export interface ConversationStore extends SessionStore {
  readonly composer: ComposerManager;
  runComposerAction(
    sessionKey: SessionKey,
    action: ComposerActionFn,
  ): Promise<boolean>;
}

type InternalTranscriptItem =
  | {
      kind: "message";
      id: string;
      role: "user" | "assistant" | "thought";
      turnId: string | undefined;
      buffer: TailBuffer;
      contentRevision: number;
      streaming: boolean;
      attachments: ComposerAttachment[];
    }
  | {
      kind: "tool";
      id: string;
      record: MutableToolRecord;
    }
  | {
      kind: "plan";
      id: string;
      turnId: string | undefined;
      entries: PlanEntryItem[];
    };

interface InternalSessionState {
  readonly sessionKey: SessionKey;
  remoteSessionId: string;
  title: string | undefined;
  cwd: string | undefined;
  phase: SessionPhase;
  historyGap: boolean;
  gap: {
    id: string;
    omittedItems: number;
    omittedEvents: number;
    evictedTools: EvictedToolSummary[];
  };
  activeTurnId: string | null;
  cancellingFenceCount: number;
  items: InternalTranscriptItem[];
  itemById: Map<string, InternalTranscriptItem>;
  toolsByCallId: Map<string, MutableToolRecord>;
  lastStreamMessageIds: {
    user: string | null;
    assistant: string | null;
    thought: string | null;
  };
  notices: SessionNoticeItem[];
  configOptions: SessionConfigOption[];
  commands: SessionCommandDescriptor[];
  turns: Map<string, TurnRecordSnapshot>;
  lastSelectedOrder: number;
}

interface ComposerHook {
  ensureSession(sessionKey: SessionKey): void;
  getSnapshot(sessionKey: SessionKey): ComposerDraftSnapshot;
  deleteSession(sessionKey: SessionKey): void;
  releaseSentImagesForItem(sessionKey: SessionKey, itemId: string): void;
  destroy(): void;
}

function createEmptyDraftSnapshot(
  sessionKey: SessionKey,
): ComposerDraftSnapshot {
  return {
    sessionKey,
    text: "",
    attachments: [],
    draftEpoch: 1,
    editRevision: 0,
    locked: false,
    pendingActionCount: 0,
    recoverableSubmission: null,
  };
}

function interactionLookupKey(sessionKey: SessionKey, id: string): string {
  return `${sessionKey}\u0000${id}`;
}

function createStoreInternal<THook extends ComposerHook | null>(
  options: ConversationStoreOptions,
  makeComposer?: (
    hooks: Pick<
      ComposerManagerOptions,
      | "isSessionAlive"
      | "onDraftChanged"
      | "onSentImageEvicted"
      | "onDiagnostic"
    >,
  ) => THook,
): {
  store: SessionStore;
  composerHook: THook;
  requireSession(sessionKey: SessionKey): InternalSessionState;
} {
  const maxSessions = Math.max(1, options.maxSessions ?? DEFAULT_MAX_SESSIONS);
  const maxItemsPerSession = Math.max(
    4,
    options.maxItemsPerSession ?? DEFAULT_MAX_ITEMS_PER_SESSION,
  );
  const maxNoticesPerSession = Math.max(
    1,
    options.maxNoticesPerSession ?? DEFAULT_MAX_NOTICES_PER_SESSION,
  );
  const maxCollectionItems = Math.max(
    1,
    options.maxCollectionItems ?? DEFAULT_MAX_COLLECTION_ITEMS,
  );
  const maxPendingInteractions = Math.max(
    1,
    options.maxPendingInteractions ?? DEFAULT_MAX_PENDING_INTERACTIONS,
  );
  const maxItemChars = Math.max(
    64,
    options.maxItemChars ?? DEFAULT_MAX_ITEM_CHARS,
  );
  const maxToolOutputChars = Math.max(
    64,
    options.maxToolOutputChars ?? DEFAULT_MAX_TOOL_OUTPUT_CHARS,
  );
  const maxToolLifetimeChars = Math.max(
    maxToolOutputChars,
    options.maxToolLifetimeChars ?? DEFAULT_MAX_TOOL_LIFETIME_CHARS,
  );

  let destroyed = false;
  let mutationSeq = 0;
  let nextIncarnationId = 1;
  let nextItemId = 1;
  let nextTurnSeq = 1;
  let nextInteractionSeq = 1;
  let selectionClock = 1;
  let reservedSlots = 0;

  let connectionPhase: ConnectionPhase = "disconnected";
  let protocolVersion: 1 | 2 | null = null;
  let agentName: string | undefined;
  let activeSessionKey: SessionKey | null = null;

  const sessions = new Map<SessionKey, InternalSessionState>();

  interface PendingInteractionRecord {
    readonly sessionKey: SessionKey;
    readonly id: string;
    readonly interaction: PendingInteraction;
    readonly resolve: (resolution: InteractionResolution) => void;
    readonly promise: Promise<InteractionResolution>;
  }
  const interactions = new Map<string, PendingInteractionRecord>();
  const lifecycleListeners = new Set<(event: LifecycleEvent) => void>();

  interface AttachedViewSubscription {
    scope: ViewScope;
    readonly sink: SessionViewSink;
    readonly scheduler: FrameScheduler;
    readonly dirtyItems: Map<string, number>;
    sessionDirtyMask: number;
    forceHydrate: boolean;
    cancelScheduled: (() => void) | null;
    detached: boolean;
  }
  const views = new Set<AttachedViewSubscription>();

  const emitLifecycle = (event: LifecycleEvent) => {
    for (const listener of [...lifecycleListeners]) {
      listener(event);
    }
  };

  const composerHook = (
    makeComposer
      ? makeComposer({
          isSessionAlive: (sessionKey) =>
            !destroyed && sessions.has(sessionKey),
          onDraftChanged: (sessionKey) =>
            bumpDirty(sessionKey, null, DirtyMask.CHROME),
          onSentImageEvicted: (sessionKey, itemId, attachmentId) => {
            const item = sessions.get(sessionKey)?.itemById.get(itemId);
            if (
              item &&
              item.kind === "message" &&
              item.attachments.length > 0
            ) {
              item.attachments = item.attachments.map((attachment) =>
                attachment.id === attachmentId
                  ? {
                      id: attachment.id,
                      name: attachment.name,
                      mimeType: attachment.mimeType,
                      byteLength: attachment.byteLength,
                    }
                  : attachment,
              );
              bumpDirty(sessionKey, itemId, DirtyMask.META);
            }
          },
          onDiagnostic: ({ code, sessionKey }) =>
            emitLifecycle({ type: "diagnostic", code, sessionKey }),
        })
      : null
  ) as THook;

  const getItemTurnId = (item: InternalTranscriptItem): string | undefined =>
    item.kind === "tool" ? item.record.turnId : item.turnId;

  const hasPendingInteractionForTurn = (
    session: InternalSessionState,
    turnId: string | undefined,
  ): boolean => {
    if (turnId === undefined) return false;
    for (const entry of interactions.values()) {
      if (
        entry.sessionKey === session.sessionKey &&
        entry.interaction.turnId === turnId
      ) {
        return true;
      }
    }
    return false;
  };

  const pruneOrphanTurnRecord = (
    session: InternalSessionState,
    turnId: string | undefined,
  ) => {
    if (
      !turnId ||
      turnId === session.activeTurnId ||
      !session.turns.has(turnId)
    ) {
      return;
    }
    for (const item of session.items) {
      if (getItemTurnId(item) === turnId) return;
    }
    session.turns.delete(turnId);
  };

  const pruneExcessTurns = (session: InternalSessionState) => {
    if (session.turns.size <= maxItemsPerSession) return;
    for (const key of [...session.turns.keys()]) {
      if (session.turns.size <= maxItemsPerSession) break;
      if (key !== session.activeTurnId) session.turns.delete(key);
    }
  };

  const snapshotGap = (session: InternalSessionState): SessionGapItem => ({
    kind: "gap",
    id: session.gap.id,
    omittedItems: session.gap.omittedItems,
    omittedEvents: session.gap.omittedEvents,
    evictedTools: [...session.gap.evictedTools],
  });

  const removeItemAt = (
    session: InternalSessionState,
    index: number,
    recordAsEviction: boolean,
  ): void => {
    const removed = session.items[index]!;
    const turnId = getItemTurnId(removed);
    session.items.splice(index, 1);
    session.itemById.delete(removed.id);

    if (removed.kind === "message") {
      if (session.lastStreamMessageIds.user === removed.id) {
        session.lastStreamMessageIds.user = null;
      }
      if (session.lastStreamMessageIds.assistant === removed.id) {
        session.lastStreamMessageIds.assistant = null;
      }
      if (session.lastStreamMessageIds.thought === removed.id) {
        session.lastStreamMessageIds.thought = null;
      }
      composerHook?.releaseSentImagesForItem(session.sessionKey, removed.id);
    } else if (removed.kind === "tool") {
      session.toolsByCallId.delete(removed.record.toolCallId);
      if (recordAsEviction && session.gap.evictedTools.length < 16) {
        session.gap.evictedTools.push({
          title: removed.record.title,
          ...(removed.record.toolKind !== undefined
            ? { toolKind: removed.record.toolKind }
            : {}),
          locations: [...removed.record.locations.slice(0, 4)],
        });
      }
    }

    pruneOrphanTurnRecord(session, turnId);
    if (recordAsEviction) {
      session.historyGap = true;
      session.gap.omittedItems += 1;
      bumpDirty(session.sessionKey, session.gap.id, DirtyMask.STRUCTURE);
      emitLifecycle({
        type: "gap_updated",
        sessionKey: session.sessionKey,
        gap: snapshotGap(session),
      });
    } else {
      bumpDirty(session.sessionKey, removed.id, DirtyMask.STRUCTURE);
    }
  };

  const evictOldestItem = (
    session: InternalSessionState,
    allowActiveTurn: boolean,
  ): boolean => {
    for (let i = 0; i < session.items.length; i += 1) {
      const turnId = getItemTurnId(session.items[i]!);
      if (
        !allowActiveTurn &&
        session.activeTurnId !== null &&
        turnId === session.activeTurnId
      ) {
        continue;
      }
      if (hasPendingInteractionForTurn(session, turnId)) continue;
      removeItemAt(session, i, true);
      return true;
    }
    if (allowActiveTurn && session.items.length > 0) {
      removeItemAt(session, 0, true);
      return true;
    }
    return false;
  };

  const enforceRetentionLimits = (session: InternalSessionState) => {
    if (session.notices.length > maxNoticesPerSession) {
      session.notices.splice(0, session.notices.length - maxNoticesPerSession);
      bumpDirty(session.sessionKey, null, DirtyMask.CHROME);
    }
    while (session.items.length > maxItemsPerSession) {
      if (!evictOldestItem(session, false) && !evictOldestItem(session, true)) {
        break;
      }
    }
  };

  const snapshotItem = (item: InternalTranscriptItem): TranscriptItem => {
    if (item.kind === "message") {
      return {
        kind: "message",
        id: item.id,
        role: item.role,
        ...(item.turnId !== undefined ? { turnId: item.turnId } : {}),
        text: item.buffer.toString(),
        contentRevision: item.contentRevision,
        truncated: item.buffer.truncated,
        streaming: item.streaming,
        ...(item.attachments.length > 0
          ? { attachments: [...item.attachments] }
          : {}),
      };
    }
    if (item.kind === "tool") return item.record.snapshot();
    return {
      kind: "plan",
      id: item.id,
      ...(item.turnId !== undefined ? { turnId: item.turnId } : {}),
      entries: [...item.entries],
    };
  };

  const getSessionSummaries = (): SessionSummarySnapshot[] => {
    const interactionCounts = new Map<SessionKey, number>();
    for (const entry of interactions.values()) {
      interactionCounts.set(
        entry.sessionKey,
        (interactionCounts.get(entry.sessionKey) ?? 0) + 1,
      );
    }
    const summaries: SessionSummarySnapshot[] = [];
    for (const session of sessions.values()) {
      summaries.push({
        sessionKey: session.sessionKey,
        remoteSessionId: session.remoteSessionId,
        ...(session.title !== undefined ? { title: session.title } : {}),
        phase: session.phase,
        pendingInteractionCount: interactionCounts.get(session.sessionKey) ?? 0,
      });
    }
    return summaries;
  };

  const snapshotSession = (
    session: InternalSessionState,
    pinnedTurnId?: string,
  ): SessionSnapshot => {
    const items: TranscriptItem[] = [];
    if (
      !pinnedTurnId &&
      (session.historyGap ||
        session.gap.omittedItems > 0 ||
        session.gap.omittedEvents > 0)
    ) {
      items.push(snapshotGap(session));
    }
    for (const item of session.items) {
      if (pinnedTurnId !== undefined) {
        const turnId = getItemTurnId(item);
        if (turnId !== undefined && turnId !== pinnedTurnId) continue;
      }
      items.push(snapshotItem(item));
    }
    const pendingInteractions: PendingInteraction[] = [];
    for (const entry of interactions.values()) {
      if (entry.sessionKey !== session.sessionKey) continue;
      if (
        pinnedTurnId !== undefined &&
        entry.interaction.turnId !== undefined &&
        entry.interaction.turnId !== pinnedTurnId
      ) {
        continue;
      }
      pendingInteractions.push(entry.interaction);
    }
    return {
      sessionKey: session.sessionKey,
      remoteSessionId: session.remoteSessionId,
      ...(session.title !== undefined ? { title: session.title } : {}),
      ...(session.cwd !== undefined ? { cwd: session.cwd } : {}),
      phase: session.phase,
      historyGap: session.historyGap,
      activeTurnId: session.activeTurnId,
      cancellingFenceCount: session.cancellingFenceCount,
      items,
      notices: pinnedTurnId
        ? session.notices.filter(
            (notice) =>
              notice.turnId === undefined || notice.turnId === pinnedTurnId,
          )
        : [...session.notices],
      configOptions: [...session.configOptions],
      commands: [...session.commands],
      pendingInteractions,
      turns: [...session.turns.values()],
      composer: composerHook
        ? composerHook.getSnapshot(session.sessionKey)
        : createEmptyDraftSnapshot(session.sessionKey),
    };
  };

  const getStoreSnapshot = (): StoreSnapshot => ({
    mutationSeq,
    connectionPhase,
    protocolVersion,
    ...(agentName !== undefined ? { agentName } : {}),
    activeSessionKey,
    sessions: [...sessions.values()].map((session) => snapshotSession(session)),
  });

  const resolveViewSession = (scope: ViewScope): SessionSnapshot | null => {
    if (scope.kind === "active-session") {
      const activeSession = activeSessionKey
        ? sessions.get(activeSessionKey)
        : undefined;
      return activeSession ? snapshotSession(activeSession) : null;
    }
    const targetSession = sessions.get(scope.sessionKey);
    if (!targetSession) return null;
    return scope.kind === "pinned-turn"
      ? snapshotSession(targetSession, scope.turnId)
      : snapshotSession(targetSession);
  };

  const cancelScheduledFlush = (subscription: AttachedViewSubscription) => {
    subscription.cancelScheduled?.();
    subscription.cancelScheduled = null;
  };

  const resetStreamMessageIds = (session: InternalSessionState) => {
    session.lastStreamMessageIds.user = null;
    session.lastStreamMessageIds.assistant = null;
    session.lastStreamMessageIds.thought = null;
  };

  const updateSessionPhase = (
    session: InternalSessionState,
    nextPhase: SessionPhase,
  ) => {
    if (session.phase === nextPhase) return;
    session.phase = nextPhase;
    emitLifecycle({
      type: "phase_changed",
      connectionPhase,
      sessionKey: session.sessionKey,
      sessionPhase: nextPhase,
    });
  };

  const insertMessageItem = (
    session: InternalSessionState,
    id: string,
    role: "user" | "assistant" | "thought",
    turnId: string | undefined,
    buffer: TailBuffer,
    streaming: boolean,
    attachments: ComposerAttachment[] = [],
  ) => {
    const item: InternalTranscriptItem = {
      kind: "message",
      id,
      role,
      turnId,
      buffer,
      contentRevision: 1,
      streaming,
      attachments,
    };
    session.items.push(item);
    session.itemById.set(id, item);
    return item;
  };

  const flushSubscription = (subscription: AttachedViewSubscription) => {
    if (subscription.detached) return;
    cancelScheduledFlush(subscription);
    if (subscription.forceHydrate) {
      subscription.forceHydrate = false;
      subscription.dirtyItems.clear();
      subscription.sessionDirtyMask = 0;
      subscription.sink.onHydrate(
        resolveViewSession(subscription.scope),
        getStoreSnapshot(),
        mutationSeq,
      );
      return;
    }
    if (
      subscription.dirtyItems.size === 0 &&
      subscription.sessionDirtyMask === 0
    ) {
      return;
    }
    const dirtyItems = new Map(subscription.dirtyItems);
    const sessionDirtyMask = subscription.sessionDirtyMask;
    subscription.dirtyItems.clear();
    subscription.sessionDirtyMask = 0;
    subscription.sink.onFlush({
      mutationSeq,
      session: resolveViewSession(subscription.scope),
      activeSessionKey,
      sessionSummaries: getSessionSummaries(),
      connectionPhase,
      dirtyItems,
      sessionDirtyMask,
    });
  };

  const scheduleSubscriptionFlush = (
    subscription: AttachedViewSubscription,
  ) => {
    if (!subscription.cancelScheduled) {
      subscription.cancelScheduled = subscription.scheduler.schedule(() => {
        subscription.cancelScheduled = null;
        flushSubscription(subscription);
      });
    }
  };

  const bumpDirty = (
    sessionKey: SessionKey | null,
    itemId: string | null,
    mask: number,
    summaryChanged = false,
  ) => {
    mutationSeq += 1;
    for (const subscription of views) {
      if (subscription.detached) continue;
      const matchesScope =
        sessionKey === null ||
        (subscription.scope.kind === "active-session"
          ? activeSessionKey === sessionKey
          : subscription.scope.sessionKey === sessionKey);
      if (!matchesScope) {
        if (summaryChanged && subscription.scope.kind === "active-session") {
          subscription.sessionDirtyMask |= DirtyMask.CHROME;
          scheduleSubscriptionFlush(subscription);
        }
        continue;
      }
      if (!subscription.forceHydrate) {
        if (itemId !== null) {
          subscription.dirtyItems.set(
            itemId,
            (subscription.dirtyItems.get(itemId) ?? 0) | mask,
          );
          if (subscription.dirtyItems.size > 256) {
            subscription.dirtyItems.clear();
            subscription.sessionDirtyMask = 0;
            subscription.forceHydrate = true;
          }
        } else {
          subscription.sessionDirtyMask |= mask;
        }
      }
      scheduleSubscriptionFlush(subscription);
    }
  };

  const requireAlive = () => {
    if (destroyed) {
      throw new SessionError("CONTROLLER_DESTROYED", "Store destroyed");
    }
  };

  const requireSession = (sessionKey: SessionKey): InternalSessionState => {
    requireAlive();
    const session = sessions.get(sessionKey);
    if (!session) {
      throw new SessionError(
        "SESSION_NOT_FOUND",
        `Unknown SessionKey: ${sessionKey}`,
      );
    }
    return session;
  };

  const clampCollection = <T>(
    rawItems: readonly T[],
    sessionKey: SessionKey,
    label: string,
  ): T[] => {
    if (rawItems.length <= maxCollectionItems) {
      return [...rawItems];
    }
    emitLifecycle({
      type: "diagnostic",
      code: "COLLECTION_TRUNCATED",
      sessionKey,
      detail: `${label} truncated to ${maxCollectionItems}`,
    });
    return rawItems.slice(0, maxCollectionItems);
  };

  const releaseInteractionPhase = (sessionKey: SessionKey) => {
    const session = sessions.get(sessionKey);
    if (session && session.phase === "requires_action") {
      for (const entry of interactions.values()) {
        if (entry.sessionKey === sessionKey) return;
      }
      updateSessionPhase(
        session,
        session.activeTurnId !== null ? "running" : "idle",
      );
    }
  };

  const settleInteractionRecord = (
    key: string,
    record: PendingInteractionRecord,
    resolution: InteractionResolution,
    releasePhase: boolean,
  ) => {
    interactions.delete(key);
    record.resolve(resolution);
    if (releasePhase) {
      releaseInteractionPhase(record.sessionKey);
      bumpDirty(
        record.sessionKey,
        null,
        DirtyMask.STATUS | DirtyMask.STRUCTURE,
        true,
      );
    }
    emitLifecycle({
      type: "interaction_resolved",
      sessionKey: record.sessionKey,
      interactionId: record.id,
    });
  };

  const store: SessionStore = {
    get isDestroyed() {
      return destroyed;
    },
    get mutationSeq() {
      return mutationSeq;
    },
    getSnapshot: getStoreSnapshot,
    getSessionSummaries,
    getSessionSnapshot(sessionKey) {
      const session = sessions.get(sessionKey);
      return session ? snapshotSession(session) : null;
    },
    findSessionKeyByRemoteId(remoteSessionId) {
      let matchedKey: SessionKey | null = null;
      for (const session of sessions.values()) {
        if (session.remoteSessionId === remoteSessionId) {
          matchedKey = session.sessionKey;
        }
      }
      return matchedKey;
    },
    onLifecycle(listener) {
      lifecycleListeners.add(listener);
      return () => {
        lifecycleListeners.delete(listener);
      };
    },
    attachView({ scope, sink, scheduler }) {
      const subscription: AttachedViewSubscription = {
        scope: { ...scope },
        sink,
        scheduler: scheduler ?? defaultFrameScheduler,
        dirtyItems: new Map(),
        sessionDirtyMask: 0,
        forceHydrate: false,
        cancelScheduled: null,
        detached: false,
      };
      views.add(subscription);
      sink.onHydrate(
        resolveViewSession(subscription.scope),
        getStoreSnapshot(),
        mutationSeq,
      );
      return {
        get scope() {
          return subscription.scope;
        },
        setScope(nextScope) {
          if (subscription.detached) return;
          cancelScheduledFlush(subscription);
          subscription.dirtyItems.clear();
          subscription.sessionDirtyMask = 0;
          subscription.forceHydrate = false;
          subscription.scope = { ...nextScope };
          sink.onHydrate(
            resolveViewSession(subscription.scope),
            getStoreSnapshot(),
            mutationSeq,
          );
        },
        flushNow() {
          flushSubscription(subscription);
        },
        detach() {
          if (subscription.detached) return;
          subscription.detached = true;
          cancelScheduledFlush(subscription);
          subscription.dirtyItems.clear();
          views.delete(subscription);
        },
      };
    },
    setConnectionState(params) {
      if (destroyed && params.phase !== "destroyed") return;
      connectionPhase = params.phase;
      if (params.protocolVersion !== undefined) {
        protocolVersion = params.protocolVersion;
      }
      if (params.agentName !== undefined) {
        agentName = params.agentName;
      }
      bumpDirty(null, null, DirtyMask.CHROME);
      emitLifecycle({ type: "phase_changed", connectionPhase });
    },
    reserveSessionSlot() {
      requireAlive();
      if (sessions.size + reservedSlots >= maxSessions) {
        throw new SessionError(
          "SESSION_LIMIT_REACHED",
          `Maximum ${maxSessions} loaded sessions reached`,
        );
      }
      reservedSlots += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        reservedSlots = Math.max(0, reservedSlots - 1);
      };
    },
    createSession(params) {
      requireAlive();
      if (sessions.size >= maxSessions) {
        throw new SessionError(
          "SESSION_LIMIT_REACHED",
          `Maximum ${maxSessions} loaded sessions reached`,
        );
      }
      const sessionKey = `sk_${nextIncarnationId++}`;
      const configOptions = params.configOptions
        ? clampCollection(params.configOptions, sessionKey, "configOptions")
        : [];
      const commands = params.commands
        ? clampCollection(params.commands, sessionKey, "commands")
        : [];
      const session: InternalSessionState = {
        sessionKey,
        remoteSessionId: String(params.remoteSessionId),
        title: params.title,
        cwd: params.cwd,
        phase: "idle",
        historyGap: Boolean(params.historyGap),
        gap: {
          id: `gap_${sessionKey}`,
          omittedItems: 0,
          omittedEvents: 0,
          evictedTools: [],
        },
        activeTurnId: null,
        cancellingFenceCount: 0,
        items: [],
        itemById: new Map(),
        toolsByCallId: new Map(),
        lastStreamMessageIds: { user: null, assistant: null, thought: null },
        notices: [],
        configOptions,
        commands,
        turns: new Map(),
        lastSelectedOrder: selectionClock++,
      };
      sessions.set(sessionKey, session);
      composerHook?.ensureSession(sessionKey);
      if (params.select !== false || activeSessionKey === null) {
        activeSessionKey = sessionKey;
        session.lastSelectedOrder = selectionClock++;
        emitLifecycle({ type: "session_selected", sessionKey });
      }
      bumpDirty(null, null, DirtyMask.STRUCTURE);
      return sessionKey;
    },
    rebindRemoteSessionId(sessionKey, nextRemoteSessionId) {
      requireSession(sessionKey).remoteSessionId = nextRemoteSessionId;
      bumpDirty(sessionKey, null, DirtyMask.CHROME, true);
    },
    removeSession(sessionKey) {
      const session = sessions.get(sessionKey);
      if (!session) return;
      for (const [key, record] of [...interactions.entries()]) {
        if (record.sessionKey === sessionKey) {
          settleInteractionRecord(
            key,
            record,
            createNeutralInteractionResolution(record.interaction),
            false,
          );
        }
      }
      composerHook?.deleteSession(sessionKey);
      sessions.delete(sessionKey);
      if (activeSessionKey === sessionKey) {
        const nextActiveKey =
          [...sessions.values()].sort(
            (a, b) => b.lastSelectedOrder - a.lastSelectedOrder,
          )[0]?.sessionKey ?? null;
        activeSessionKey = nextActiveKey;
        emitLifecycle({ type: "session_selected", sessionKey: nextActiveKey });
      }
      bumpDirty(null, null, DirtyMask.STRUCTURE);
    },
    selectSession(sessionKey) {
      requireAlive();
      if (sessionKey !== null && !sessions.has(sessionKey)) {
        throw new SessionError(
          "SESSION_NOT_FOUND",
          `Unknown SessionKey: ${sessionKey}`,
        );
      }
      if (activeSessionKey === sessionKey) return;
      activeSessionKey = sessionKey;
      if (sessionKey !== null) {
        sessions.get(sessionKey)!.lastSelectedOrder = selectionClock++;
      }
      bumpDirty(null, null, DirtyMask.STRUCTURE);
      emitLifecycle({ type: "session_selected", sessionKey });
    },
    setSessionPhase(sessionKey, phase) {
      const session = requireSession(sessionKey);
      if (session.phase === phase) return;
      updateSessionPhase(session, phase);
      bumpDirty(sessionKey, null, DirtyMask.STATUS, true);
    },
    setSessionTitle(sessionKey, title) {
      const session = requireSession(sessionKey);
      const nextTitle = title?.trim() ? title.trim() : undefined;
      if (session.title === nextTitle) return;
      session.title = nextTitle;
      bumpDirty(sessionKey, null, DirtyMask.CHROME, true);
    },
    setCancellingFence(sessionKey, count) {
      requireSession(sessionKey).cancellingFenceCount = Math.max(0, count);
      bumpDirty(sessionKey, null, DirtyMask.STATUS);
    },
    setConfigOptions(sessionKey, optionsList) {
      requireSession(sessionKey).configOptions = clampCollection(
        optionsList,
        sessionKey,
        "configOptions",
      );
      bumpDirty(sessionKey, null, DirtyMask.CHROME);
    },
    setCommands(sessionKey, commandList) {
      requireSession(sessionKey).commands = clampCollection(
        commandList,
        sessionKey,
        "commands",
      );
      bumpDirty(sessionKey, null, DirtyMask.CHROME);
    },
    beginTurn(params) {
      const session = requireSession(params.sessionKey);
      const turnId = params.turnId ?? `turn_${nextTurnSeq++}`;
      session.activeTurnId = turnId;
      resetStreamMessageIds(session);
      session.turns.set(turnId, { turnId, status: "running" });
      pruneExcessTurns(session);

      let userMessageId: string | null = null;
      if (params.userText?.length || params.attachments?.length) {
        userMessageId = `msg_${nextItemId++}`;
        const buffer = createTailBuffer({ maxRetainedChars: maxItemChars });
        if (params.userText) buffer.append(params.userText);
        insertMessageItem(
          session,
          userMessageId,
          "user",
          turnId,
          buffer,
          false,
          params.attachments ? [...params.attachments] : [],
        );
        bumpDirty(session.sessionKey, userMessageId, DirtyMask.STRUCTURE);
      }
      updateSessionPhase(session, "running");
      enforceRetentionLimits(session);
      bumpDirty(session.sessionKey, null, DirtyMask.STATUS, true);
      emitLifecycle({
        type: "turn_started",
        sessionKey: session.sessionKey,
        turnId,
      });
      return { turnId, userMessageId };
    },
    appendMessageDelta(params) {
      const session = requireSession(params.sessionKey);
      const turnId = params.turnId ?? session.activeTurnId ?? undefined;
      const existingId =
        params.messageId ?? session.lastStreamMessageIds[params.role];
      const existingItem = existingId
        ? session.itemById.get(existingId)
        : undefined;
      if (
        !existingItem ||
        existingItem.kind !== "message" ||
        existingItem.role !== params.role ||
        (turnId !== undefined && existingItem.turnId !== turnId)
      ) {
        const id = params.messageId ?? `msg_${nextItemId++}`;
        const buffer = createTailBuffer({ maxRetainedChars: maxItemChars });
        buffer.append(params.delta);
        insertMessageItem(session, id, params.role, turnId, buffer, true);
        session.lastStreamMessageIds[params.role] = id;
        if (params.role === "user") {
          session.lastStreamMessageIds.assistant = null;
          session.lastStreamMessageIds.thought = null;
        } else if (params.role === "assistant") {
          session.lastStreamMessageIds.user = null;
          session.lastStreamMessageIds.thought = null;
        }
        enforceRetentionLimits(session);
        bumpDirty(session.sessionKey, id, DirtyMask.STRUCTURE | DirtyMask.TEXT);
        return id;
      }

      const previousDropped = existingItem.buffer.droppedChars;
      existingItem.buffer.append(params.delta);
      if (existingItem.buffer.droppedChars > previousDropped) {
        existingItem.contentRevision += 1;
      }
      existingItem.streaming = true;
      bumpDirty(session.sessionKey, existingItem.id, DirtyMask.TEXT);
      return existingItem.id;
    },
    replaceTurnAssistantText(params) {
      return (
        store.replaceMessageText({
          sessionKey: params.sessionKey,
          role: "assistant",
          turnId: params.turnId,
          text: params.text,
          ...(params.streaming !== undefined
            ? { streaming: params.streaming }
            : {}),
        }) ?? `msg_${nextItemId}`
      );
    },
    replaceMessageText(params) {
      const session = requireSession(params.sessionKey);
      const turnId = params.turnId ?? session.activeTurnId ?? undefined;
      let foundIndex = -1;
      if (params.messageId !== undefined) {
        foundIndex = session.items.findIndex(
          (item) => item.kind === "message" && item.id === params.messageId,
        );
      }
      if (
        foundIndex < 0 &&
        session.lastStreamMessageIds[params.role] !== null
      ) {
        const lastId = session.lastStreamMessageIds[params.role]!;
        const candidateIndex = session.items.findIndex(
          (item) => item.id === lastId,
        );
        const candidate =
          candidateIndex >= 0 ? session.items[candidateIndex] : undefined;
        if (
          candidate &&
          candidate.kind === "message" &&
          candidate.role === params.role &&
          (turnId === undefined || candidate.turnId === turnId)
        ) {
          foundIndex = candidateIndex;
        }
      }
      if (foundIndex < 0 && turnId !== undefined) {
        for (let i = session.items.length - 1; i >= 0; i -= 1) {
          const item = session.items[i]!;
          if (
            item.kind === "message" &&
            item.role === params.role &&
            item.turnId === turnId
          ) {
            foundIndex = i;
            break;
          }
        }
      }

      if (params.clearIfEmpty && params.text.length === 0) {
        if (foundIndex >= 0) removeItemAt(session, foundIndex, false);
        return null;
      }

      if (foundIndex < 0) {
        const id = params.messageId ?? `msg_${nextItemId++}`;
        const buffer = createTailBuffer({ maxRetainedChars: maxItemChars });
        buffer.replace(params.text);
        const streaming = params.streaming ?? false;
        insertMessageItem(session, id, params.role, turnId, buffer, streaming);
        if (streaming) session.lastStreamMessageIds[params.role] = id;
        enforceRetentionLimits(session);
        bumpDirty(session.sessionKey, id, DirtyMask.STRUCTURE | DirtyMask.TEXT);
        return id;
      }

      const foundItem = session.items[foundIndex] as Extract<
        InternalTranscriptItem,
        { kind: "message" }
      >;
      foundItem.buffer.replace(params.text);
      foundItem.contentRevision += 1;
      if (params.streaming !== undefined) {
        foundItem.streaming = params.streaming;
      }
      bumpDirty(
        session.sessionKey,
        foundItem.id,
        DirtyMask.TEXT | DirtyMask.STATUS,
      );
      return foundItem.id;
    },
    removeItem(sessionKey, itemId) {
      const session = requireSession(sessionKey);
      const index = session.items.findIndex((item) => item.id === itemId);
      if (index < 0) return false;
      removeItemAt(session, index, false);
      return true;
    },
    abortTurn({ sessionKey, turnId, userMessageId }) {
      const session = requireSession(sessionKey);
      if (userMessageId) {
        const index = session.items.findIndex(
          (item) => item.id === userMessageId,
        );
        if (index >= 0) removeItemAt(session, index, false);
      }
      session.turns.delete(turnId);
      if (session.activeTurnId === turnId) {
        session.activeTurnId = null;
        resetStreamMessageIds(session);
        let hasPendingInteractions = false;
        for (const entry of interactions.values()) {
          if (entry.sessionKey === sessionKey) {
            hasPendingInteractions = true;
            break;
          }
        }
        updateSessionPhase(
          session,
          hasPendingInteractions ? "requires_action" : "idle",
        );
      }
      bumpDirty(sessionKey, null, DirtyMask.STATUS | DirtyMask.STRUCTURE, true);
    },
    clearSessionTranscript(sessionKey) {
      const session = requireSession(sessionKey);
      for (const item of session.items) {
        if (item.kind === "message") {
          composerHook?.releaseSentImagesForItem(sessionKey, item.id);
        }
      }
      for (const [key, record] of [...interactions.entries()]) {
        if (record.sessionKey === sessionKey) {
          settleInteractionRecord(
            key,
            record,
            createNeutralInteractionResolution(record.interaction),
            false,
          );
        }
      }
      session.items = [];
      session.itemById.clear();
      session.toolsByCallId.clear();
      session.notices = [];
      session.turns.clear();
      resetStreamMessageIds(session);
      session.activeTurnId = null;
      session.historyGap = false;
      session.gap = {
        id: `gap_${sessionKey}`,
        omittedItems: 0,
        omittedEvents: 0,
        evictedTools: [],
      };
      updateSessionPhase(session, "idle");
      bumpDirty(
        sessionKey,
        null,
        DirtyMask.STRUCTURE | DirtyMask.STATUS | DirtyMask.CHROME,
        true,
      );
    },
    upsertToolCall(sessionKey, update) {
      const session = requireSession(sessionKey);
      const turnId = update.turnId ?? session.activeTurnId ?? undefined;
      const normalizedUpdate: SessionToolUpdateInput =
        turnId !== undefined ? { ...update, turnId } : update;
      const existingTool = session.toolsByCallId.get(update.toolCallId);
      if (existingTool) {
        existingTool.applyUpdate(normalizedUpdate);
        bumpDirty(
          session.sessionKey,
          existingTool.id,
          DirtyMask.TEXT | DirtyMask.STATUS | DirtyMask.META,
        );
        return existingTool.id;
      }
      resetStreamMessageIds(session);
      const id = `tool_${nextItemId++}`;
      const record = createMutableToolRecord(
        id,
        normalizedUpdate,
        maxToolOutputChars,
        maxToolLifetimeChars,
      );
      const item: InternalTranscriptItem = { kind: "tool", id, record };
      session.items.push(item);
      session.itemById.set(id, item);
      session.toolsByCallId.set(update.toolCallId, record);
      enforceRetentionLimits(session);
      bumpDirty(session.sessionKey, id, DirtyMask.STRUCTURE | DirtyMask.TEXT);
      return id;
    },
    updatePlan(sessionKey, rawEntries, turnId) {
      const session = requireSession(sessionKey);
      const entries = clampCollection(rawEntries, sessionKey, "planEntries");
      const resolvedTurnId = turnId ?? session.activeTurnId ?? undefined;
      for (let i = session.items.length - 1; i >= 0; i -= 1) {
        const item = session.items[i]!;
        if (item.kind === "plan" && item.turnId === resolvedTurnId) {
          item.entries = entries;
          bumpDirty(session.sessionKey, item.id, DirtyMask.META);
          return item.id;
        }
      }
      const id = `plan_${nextItemId++}`;
      const item: InternalTranscriptItem = {
        kind: "plan",
        id,
        turnId: resolvedTurnId,
        entries,
      };
      session.items.push(item);
      session.itemById.set(id, item);
      enforceRetentionLimits(session);
      bumpDirty(session.sessionKey, id, DirtyMask.STRUCTURE);
      return id;
    },
    addNotice(sessionKey, notice) {
      const session = requireSession(sessionKey);
      const id = `notice_${nextItemId++}`;
      session.notices.push({
        id,
        tone: notice.tone,
        text: sliceSurrogatePrefix(notice.text, 16_384),
        ...(notice.turnId !== undefined ? { turnId: notice.turnId } : {}),
      });
      enforceRetentionLimits(session);
      bumpDirty(session.sessionKey, null, DirtyMask.CHROME);
      return id;
    },
    recordGap(sessionKey, omittedEvents) {
      const session = requireSession(sessionKey);
      if (omittedEvents <= 0) return;
      session.historyGap = true;
      session.gap.omittedEvents += omittedEvents;
      bumpDirty(session.sessionKey, session.gap.id, DirtyMask.STRUCTURE);
      emitLifecycle({
        type: "gap_updated",
        sessionKey: session.sessionKey,
        gap: snapshotGap(session),
      });
    },
    settleTurn(params) {
      const session = requireSession(params.sessionKey);
      for (const item of session.items) {
        if (
          item.kind === "message" &&
          item.streaming &&
          (item.turnId === params.turnId || item.turnId === undefined)
        ) {
          item.streaming = false;
          bumpDirty(session.sessionKey, item.id, DirtyMask.STATUS);
        }
      }
      resetStreamMessageIds(session);
      if (session.activeTurnId === params.turnId) {
        session.activeTurnId = null;
      }
      session.turns.set(params.turnId, {
        turnId: params.turnId,
        status: params.status,
        ...(params.stopReason !== undefined
          ? { stopReason: params.stopReason }
          : {}),
        ...(params.diagnostic !== undefined
          ? { diagnostic: params.diagnostic }
          : {}),
      });
      pruneExcessTurns(session);
      updateSessionPhase(
        session,
        params.nextSessionPhase ??
          (params.status === "failed" ? "error" : "idle"),
      );
      enforceRetentionLimits(session);
      bumpDirty(session.sessionKey, null, DirtyMask.STATUS, true);
      emitLifecycle({
        type: "turn_settled",
        sessionKey: session.sessionKey,
        turnId: params.turnId,
        status: params.status,
        ...(params.stopReason !== undefined
          ? { stopReason: params.stopReason }
          : {}),
      });
    },
    registerInteraction({ sessionKey, interaction: rawInteraction }) {
      const session = requireSession(sessionKey);
      const interactionId = rawInteraction.id ?? `int_${nextInteractionSeq++}`;
      const key = interactionLookupKey(sessionKey, interactionId);
      const existing = interactions.get(key);
      if (existing) {
        return {
          accepted: true,
          interactionId,
          resolution: existing.promise,
        };
      }
      const turnId = rawInteraction.turnId ?? session.activeTurnId ?? undefined;
      const interaction = {
        ...rawInteraction,
        id: interactionId,
        ...(turnId !== undefined ? { turnId } : {}),
      } as PendingInteraction;

      if (interactions.size >= maxPendingInteractions) {
        emitLifecycle({
          type: "diagnostic",
          code: "INTERACTION_LIMIT",
          sessionKey,
          sessionId: session.remoteSessionId,
        });
        return {
          accepted: false,
          interactionId,
          resolution: Promise.resolve(
            createNeutralInteractionResolution(interaction),
          ),
        };
      }

      let resolve!: (resolution: InteractionResolution) => void;
      const promise = new Promise<InteractionResolution>((res) => {
        resolve = res;
      });
      interactions.set(key, {
        sessionKey,
        id: interactionId,
        interaction,
        resolve,
        promise,
      });
      if (session.phase === "running" || session.phase === "idle") {
        updateSessionPhase(session, "requires_action");
      }
      bumpDirty(sessionKey, null, DirtyMask.STATUS | DirtyMask.STRUCTURE, true);
      emitLifecycle({ type: "interaction_added", sessionKey, interaction });
      return { accepted: true, interactionId, resolution: promise };
    },
    respondInteraction({
      sessionKey,
      interactionId,
      expectedTurnId,
      resolution,
    }) {
      requireSession(sessionKey);
      const key = interactionLookupKey(sessionKey, interactionId);
      const record = interactions.get(key);
      if (!record || record.sessionKey !== sessionKey) {
        throw new SessionError("STALE_INTERACTION", "Stale interaction");
      }
      if (
        expectedTurnId !== undefined &&
        record.interaction.turnId !== undefined &&
        record.interaction.turnId !== expectedTurnId
      ) {
        throw new SessionError("STALE_INTERACTION", "Turn mismatch");
      }
      if (record.interaction.type !== resolution.type) {
        throw new SessionError("INVALID_CONFIGURATION", "Resolution mismatch");
      }
      if (
        record.interaction.type === "permission" &&
        resolution.type === "permission" &&
        !validatePermissionResolution(record.interaction, resolution.decision)
      ) {
        throw new SessionError(
          "INVALID_CONFIGURATION",
          "Explicit option selection required",
        );
      }
      settleInteractionRecord(key, record, resolution, true);
    },
    completeElicitationById(elicitationId) {
      if (!elicitationId) return false;
      for (const [key, record] of interactions.entries()) {
        if (
          record.interaction.type === "elicitation" &&
          record.interaction.elicitationId === elicitationId
        ) {
          settleInteractionRecord(
            key,
            record,
            { type: "elicitation", decision: { action: "accept" } },
            true,
          );
          return true;
        }
      }
      return false;
    },
    revokeInteraction(interactionId, wireCancelResolution, sessionKey) {
      let revoked = false;
      for (const [key, record] of [...interactions.entries()]) {
        if (
          record.id === interactionId &&
          (sessionKey === undefined || record.sessionKey === sessionKey)
        ) {
          settleInteractionRecord(
            key,
            record,
            wireCancelResolution ??
              createNeutralInteractionResolution(record.interaction),
            true,
          );
          revoked = true;
        }
      }
      return revoked;
    },
    emitDiagnostic(params) {
      if (destroyed) return;
      emitLifecycle({
        type: "diagnostic",
        code: params.code,
        ...(params.sessionKey !== undefined
          ? { sessionKey: params.sessionKey }
          : {}),
        ...(params.sessionId !== undefined
          ? { sessionId: params.sessionId }
          : {}),
        ...(params.detail !== undefined ? { detail: params.detail } : {}),
      });
    },
    emitError(error, sessionKey) {
      if (destroyed) return;
      emitLifecycle({
        type: "error",
        error,
        ...(sessionKey !== undefined ? { sessionKey } : {}),
      });
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const subscription of [...views]) {
        cancelScheduledFlush(subscription);
        subscription.detached = true;
      }
      views.clear();
      for (const record of interactions.values()) {
        record.resolve(createNeutralInteractionResolution(record.interaction));
      }
      interactions.clear();
      composerHook?.destroy();
      sessions.clear();
      activeSessionKey = null;
      connectionPhase = "destroyed";
      emitLifecycle({ type: "phase_changed", connectionPhase: "destroyed" });
      lifecycleListeners.clear();
    },
  };

  return { store, composerHook, requireSession };
}

export function createSessionStore(
  options: ConversationStoreOptions = {},
): SessionStore {
  return createStoreInternal<null>(options).store;
}

export function createConversationStore(
  options: ConversationStoreOptions = {},
): ConversationStore {
  const { store, composerHook, requireSession } =
    createStoreInternal<ComposerManager>(options, (hooks) =>
      createComposerManager({
        ...hooks,
        ...(options.maxSingleImageBytes !== undefined
          ? { maxSingleImageBytes: options.maxSingleImageBytes }
          : {}),
        ...(options.maxAttachmentsPerDraft !== undefined
          ? { maxAttachmentsPerDraft: options.maxAttachmentsPerDraft }
          : {}),
        ...(options.maxSentImagePreviews !== undefined
          ? { maxSentImagePreviews: options.maxSentImagePreviews }
          : {}),
      }),
    );

  return {
    ...store,
    get isDestroyed() {
      return store.isDestroyed;
    },
    get mutationSeq() {
      return store.mutationSeq;
    },
    composer: composerHook,
    runComposerAction(sessionKey, action) {
      requireSession(sessionKey);
      return composerHook.runAction(sessionKey, action);
    },
  };
}
