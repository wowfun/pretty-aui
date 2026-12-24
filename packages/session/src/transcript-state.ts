import {
  DEFAULT_MAX_ITEM_CHARS,
  DEFAULT_MAX_TOOL_LIFETIME_CHARS,
  DEFAULT_MAX_TOOL_OUTPUT_CHARS,
  createTailBuffer,
  sliceSurrogatePrefix,
  type TailBuffer,
} from "./buffer.js";
import { SessionError } from "./errors.js";
import {
  DEFAULT_MAX_DRAFT_CHARS,
  type ComposerActionFn,
  type ComposerAttachment,
  type ComposerDraftSnapshot,
  type ComposerManager,
  type ComposerManagerOptions,
  type SessionKey,
} from "./composer.js";
import {
  DEFAULT_INTERACTION_SUBMIT_TIMEOUT_MS,
  createNeutralInteractionResolution,
  createRecommendedTimeoutResolution,
  prepareUserInputSubmission,
  summarizeSettledUserInput,
  validatePermissionResolution,
  type InteractionOutcome,
  type InteractionResolution,
  type PendingInteraction,
  type SettledInteractionItem,
} from "./interaction.js";
import {
  DEFAULT_MAX_NOTICES_PER_SESSION,
  appendBoundedNotice,
  filterNoticesForTurn,
} from "./notices.js";
import { defaultFrameScheduler, type FrameScheduler } from "./scheduler.js";
import {
  createMutableToolRecord,
  isToolStatusActive,
  type MutableToolRecord,
  type SessionToolItem,
  type SessionToolUpdateInput,
} from "./tools.js";

export { DEFAULT_MAX_NOTICES_PER_SESSION };
export const DEFAULT_MAX_SESSIONS = 16;
export const DEFAULT_MAX_ITEMS_PER_SESSION = 1_000;
export const DEFAULT_MAX_CHARS_PER_SESSION = 8_388_608;
export const DEFAULT_MAX_COLLECTION_ITEMS = 256;
export const DEFAULT_MAX_PENDING_INTERACTIONS = 16;
const MAX_SETTLED_INTERACTIONS_PER_SESSION = 64;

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
  readonly readOnly?: boolean;
  readonly options?: readonly {
    readonly id: string;
    readonly name: string;
    readonly group?: string;
    readonly description?: string;
  }[];
}

export interface TruncatedTurnOutputInfo {
  readonly turnId: string;
  readonly loadedChars: number;
  readonly nextByteOffset: number;
  readonly totalBytes?: number;
  readonly totalChars?: number;
}

export interface SessionCommandDescriptor {
  readonly name: string;
  readonly description?: string;
  readonly inputHint?: string;
}

export interface SessionTokenUsage {
  readonly scope: "turn" | "session";
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cachedReadTokens?: number;
  readonly cachedWriteTokens?: number;
  readonly reasoningTokens?: number;
  readonly totalTokens?: number;
}

export interface SessionContextOccupancy {
  readonly usedTokens: number;
  readonly contextWindow: number;
  readonly breakdown?: {
    readonly systemTokens?: number;
    readonly toolsTokens?: number;
    readonly messagesTokens?: number;
  };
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
  readonly segmentId?: string;
  readonly text: string;
  readonly contentRevision: number;
  readonly outputEpoch?: number;
  readonly streamOffset?: number;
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

export type SessionNoticeKind =
  "status_note" | "steer_injected" | "action_revoked";

export interface SessionNoticeInput {
  readonly tone: "info" | "warn" | "error";
  readonly text: string;
  readonly turnId?: string;
  readonly afterItemId?: string | null;
  readonly kind?: SessionNoticeKind;
  readonly origin?: "parent" | "ui";
  readonly requestId?: string;
}

export interface SessionNoticeItem extends SessionNoticeInput {
  readonly id: string;
}

export type TranscriptItem =
  SessionGapItem | SessionMessageItem | SessionToolItem | SessionPlanItem;

export interface TurnRecordSnapshot {
  readonly turnId: string;
  readonly status:
    "dispatched" | "running" | "completed" | "cancelled" | "failed";
  readonly stopReason?: string;
  readonly diagnostic?: string;
  readonly deliveryUncertain?: boolean;
  readonly closingSegmentId?: string;
  readonly startedAt?: number;
  readonly firstTokenAt?: number;
  readonly completedAt?: number;
  readonly usage?: SessionTokenUsage;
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
  readonly settledInteractions: readonly SettledInteractionItem[];
  readonly turns: readonly TurnRecordSnapshot[];
  readonly canSteer?: boolean;
  readonly truncatedTurnOutputs?: Readonly<
    Record<string, TruncatedTurnOutputInfo>
  >;
  readonly usage?: SessionTokenUsage;
  readonly contextOccupancy?: SessionContextOccupancy;
  readonly composer: ComposerDraftSnapshot;
}

export interface SessionSummarySnapshot {
  readonly sessionKey: SessionKey;
  readonly remoteSessionId: string;
  readonly title?: string;
  readonly phase: SessionPhase;
  readonly pendingInteractionCount: number;
}

export interface SessionMetaSnapshot {
  readonly sessionKey: SessionKey;
  readonly remoteSessionId: string;
  readonly title?: string;
  readonly cwd?: string;
  readonly phase: SessionPhase;
  readonly activeTurnId: string | null;
  readonly cancellingFenceCount: number;
  readonly configOptions: readonly SessionConfigOption[];
  readonly hasPendingInteractions: boolean;
  readonly hasStreamingMessages: boolean;
}

export interface StoreHeaderSnapshot {
  readonly mutationSeq: number;
  readonly connectionPhase: ConnectionPhase;
  readonly protocolVersion: 1 | 2 | null;
  readonly agentName?: string;
  readonly activeSessionKey: SessionKey | null;
  readonly sessionSummaries: readonly SessionSummarySnapshot[];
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

export type ViewScope =
  | { readonly kind: "active-session" }
  | { readonly kind: "session"; readonly sessionKey: SessionKey }
  | {
      readonly kind: "pinned-turn";
      readonly sessionKey: SessionKey;
      readonly turnId: string;
    };

export { defaultFrameScheduler, type FrameScheduler } from "./scheduler.js";

export interface ViewFlushBatch {
  readonly mutationSeq: number;
  readonly session: SessionSnapshot | null;
  readonly activeSessionKey: SessionKey | null;
  readonly sessionSummaries: readonly SessionSummarySnapshot[];
  readonly connectionPhase: ConnectionPhase;
  readonly dirtyItems: ReadonlySet<string>;
  readonly sessionChromeDirty: boolean;
}

export interface SessionViewSink {
  onHydrate(
    session: SessionSnapshot | null,
    store: StoreHeaderSnapshot,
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

export type OnRespondInteractionHandler = (params: {
  readonly sessionKey: SessionKey;
  readonly interactionId: string;
  readonly interaction: PendingInteraction;
  readonly resolution: InteractionResolution;
}) => void | InteractionResolution | Promise<void | InteractionResolution>;

export interface ExternalInteractionSettlementInput {
  readonly sessionKey?: SessionKey;
  readonly interactionId: string;
  readonly outcome?: InteractionOutcome;
  readonly selectedOption?: { readonly id: string; readonly name: string };
  readonly resolution?: InteractionResolution;
}

export interface RespondInteractionParams {
  readonly sessionKey: SessionKey;
  readonly interactionId: string;
  readonly expectedTurnId?: string;
  readonly expectedRegistrationId?: string;
  readonly resolution: InteractionResolution;
}

export interface ConversationStoreOptions {
  maxSessions?: number;
  maxItemsPerSession?: number;
  maxCharsPerSession?: number;
  maxNoticesPerSession?: number;
  maxCollectionItems?: number;
  maxPendingInteractions?: number;
  maxItemChars?: number;
  maxToolOutputChars?: number;
  maxToolLifetimeChars?: number;
  maxDraftChars?: number;
  maxSingleImageBytes?: number;
  maxSingleFileBytes?: number;
  allowFiles?: boolean;
  maxAttachmentsPerDraft?: number;
  maxSentImagePreviews?: number;
  maxTransportFrameChars?: number;
  interactionSubmitTimeoutMs?: number;
  onRespondInteraction?: OnRespondInteractionHandler;
}

export interface SessionStore {
  readonly isDestroyed: boolean;
  readonly mutationSeq: number;
  readonly connectionPhase: ConnectionPhase;
  readonly activeSessionKey: SessionKey | null;

  getSnapshot(): StoreSnapshot;
  getHeaderSnapshot(): StoreHeaderSnapshot;
  getSessionSummaries(): readonly SessionSummarySnapshot[];
  getSessionMeta(sessionKey: SessionKey): SessionMetaSnapshot | null;
  getSessionSnapshot(
    sessionKey: SessionKey,
    pinnedTurnId?: string,
  ): SessionSnapshot | null;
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
  setSessionCanSteer(sessionKey: SessionKey, canSteer: boolean): void;
  setTruncatedTurnOutput(
    sessionKey: SessionKey,
    turnId: string,
    info: TruncatedTurnOutputInfo | null,
  ): void;
  setCancellingFence(sessionKey: SessionKey, count: number): void;
  setConfigOptions(
    sessionKey: SessionKey,
    options: readonly SessionConfigOption[],
  ): void;
  setCommands(
    sessionKey: SessionKey,
    commands: readonly SessionCommandDescriptor[],
  ): void;
  setSessionTelemetry(
    sessionKey: SessionKey,
    telemetry: {
      readonly usage?: SessionTokenUsage;
      readonly contextOccupancy?: SessionContextOccupancy;
    },
  ): void;

  beginTurn(params: {
    sessionKey: SessionKey;
    turnId?: string;
    userText?: string;
    attachments?: readonly ComposerAttachment[];
    startedAt?: number;
  }): { turnId: string; userMessageId: string | null };
  appendMessageDelta(params: {
    sessionKey: SessionKey;
    role: "user" | "assistant" | "thought";
    delta: string;
    turnId?: string;
    messageId?: string;
    timestampMs?: number;
  }): string;
  upsertMessageSegment(params: {
    sessionKey: SessionKey;
    turnId: string;
    segmentId: string;
    role: "assistant" | "thought";
    mode: "append" | "replace";
    text: string;
    streaming?: boolean;
    isClosing?: boolean;
    timestampMs?: number;
    insertBeforeItemId?: string;
  }): string | null;
  updateTurnMetadata(params: {
    sessionKey: SessionKey;
    turnId: string;
    startedAt?: number;
    completedAt?: number;
    stopReason?: string;
    diagnostic?: string;
    deliveryUncertain?: boolean;
    closingSegmentId?: string;
  }): void;
  replaceTurnUserText(params: {
    sessionKey: SessionKey;
    turnId: string;
    text: string;
  }): string;
  replaceTurnAssistantText(params: {
    sessionKey: SessionKey;
    turnId: string;
    text: string;
    streaming?: boolean;
  }): string;
  appendTurnAssistantSlice?(params: {
    sessionKey: SessionKey;
    turnId: string;
    slice: string;
    streaming?: boolean;
  }): string;
  readTurnAssistantText?(
    sessionKey: SessionKey,
    turnId: string,
  ): string | undefined;
  readMessageSegmentText?(
    sessionKey: SessionKey,
    turnId: string,
    segmentId: string,
  ): string | undefined;
  removeMessageSegment?(
    sessionKey: SessionKey,
    turnId: string,
    segmentId: string,
  ): boolean;
  hasRetainedTurn?(sessionKey: SessionKey, turnId: string): boolean;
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
  addNotice(sessionKey: SessionKey, notice: SessionNoticeInput): string;
  recordGap(sessionKey: SessionKey, omittedEvents: number): void;
  settleTurn(params: {
    sessionKey: SessionKey;
    turnId: string;
    status: "completed" | "cancelled" | "failed";
    stopReason?: string;
    diagnostic?: string;
    deliveryUncertain?: boolean;
    closingSegmentId?: string;
    startedAt?: number;
    completedAt?: number;
    usage?: SessionTokenUsage;
    nextSessionPhase?: SessionPhase;
  }): void;

  registerInteraction(params: {
    sessionKey: SessionKey;
    interaction: PendingInteractionInput;
  }): {
    readonly accepted: boolean;
    readonly interactionId: string;
    readonly registrationId: string;
    readonly resolution: Promise<InteractionResolution>;
  };
  respondInteraction(params: RespondInteractionParams): void;
  pauseInteractionTimer(
    sessionKey: SessionKey,
    interactionId: string,
    nowMs?: number,
    expectedRegistrationId?: string,
  ): boolean;
  resumeInteractionTimer(
    sessionKey: SessionKey,
    interactionId: string,
    nowMs?: number,
    expectedRegistrationId?: string,
  ): boolean;
  holdInteractionTimer(
    sessionKey: SessionKey,
    interactionId: string,
    expectedRegistrationId?: string,
  ): boolean;
  getInteractionState?(
    sessionKey: SessionKey,
    interactionId: string,
    registrationId?: string,
  ): "pending" | "expired" | "settled" | "missing";
  completeElicitationById(elicitationId: string): boolean;
  settleExternalInteraction(
    params: ExternalInteractionSettlementInput,
  ): boolean;
  revokeInteraction(
    interactionId: string,
    wireCancelResolution?: InteractionResolution,
    sessionKey?: SessionKey,
  ): boolean;
  revokeSessionInteractions(sessionKey: SessionKey): number;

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
      segmentId: string | undefined;
      buffer: TailBuffer;
      contentRevision: number;
      streaming: boolean;
      attachments: ComposerAttachment[];
      cachedSnapshot: SessionMessageItem | null;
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
      cachedSnapshot: SessionPlanItem | null;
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
  totalRetainedItemCount: number;
  retainedChars: number;
  turnItemCounts: Map<string, number>;
  sessionMutationSeq: number;
  pinnedSnapshotCache: Map<
    string,
    { readonly seq: number; readonly snap: SessionSnapshot }
  >;
  itemById: Map<string, InternalTranscriptItem>;
  segmentsByTurn: Map<
    string,
    Map<string, Extract<InternalTranscriptItem, { kind: "message" }>>
  >;
  toolsByCallId: Map<string, MutableToolRecord>;
  topLevelToolItemByCallId: Map<string, InternalTranscriptItem>;
  provisionalChildrenByParentCallId: Map<string, Set<string>>;
  registrationOutcomes: Map<string, InteractionOutcome>;
  lastStreamMessageIds: {
    user: string | null;
    assistant: string | null;
    thought: string | null;
  };
  notices: SessionNoticeItem[];
  cachedNoticesArray: readonly SessionNoticeItem[] | null;
  settledInteractions: SettledInteractionItem[];
  cachedSettledInteractions: readonly SettledInteractionItem[] | null;
  cachedPendingInteractions: readonly PendingInteraction[] | null;
  configOptions: readonly SessionConfigOption[];
  commands: readonly SessionCommandDescriptor[];
  turns: Map<string, TurnRecordSnapshot>;
  cachedTurnsArray: readonly TurnRecordSnapshot[] | null;
  canSteer: boolean;
  truncatedTurnOutputs: Map<string, TruncatedTurnOutputInfo>;
  cachedTruncatedRecord:
    Record<string, TruncatedTurnOutputInfo> | undefined | null;
  cachedItemsArray: readonly TranscriptItem[] | null;
  cachedSnapshot: SessionSnapshot | null;
  usage: SessionTokenUsage | undefined;
  contextOccupancy: SessionContextOccupancy | undefined;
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
  maxDraftChars = DEFAULT_MAX_DRAFT_CHARS,
): ComposerDraftSnapshot {
  return {
    sessionKey,
    text: "",
    maxDraftChars,
    attachments: [],
    queuedPrompts: [],
    pendingConfigIds: [],
    optimisticConfigValues: {},
    draftEpoch: 1,
    locked: false,
    recoverableSubmission: null,
  };
}

function sameConfigOptions(
  a: readonly SessionConfigOption[],
  b: readonly SessionConfigOption[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (
      left.id !== right.id ||
      left.name !== right.name ||
      left.description !== right.description ||
      left.category !== right.category ||
      left.type !== right.type ||
      left.currentValue !== right.currentValue ||
      Boolean(left.readOnly) !== Boolean(right.readOnly)
    ) {
      return false;
    }
    const lo = left.options ?? [];
    const ro = right.options ?? [];
    if (lo.length !== ro.length) return false;
    for (let j = 0; j < lo.length; j += 1) {
      if (
        lo[j]!.id !== ro[j]!.id ||
        lo[j]!.name !== ro[j]!.name ||
        lo[j]!.group !== ro[j]!.group ||
        lo[j]!.description !== ro[j]!.description
      ) {
        return false;
      }
    }
  }
  return true;
}

function sameCommands(
  a: readonly SessionCommandDescriptor[],
  b: readonly SessionCommandDescriptor[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (
      left.name !== right.name ||
      left.description !== right.description ||
      left.inputHint !== right.inputHint
    ) {
      return false;
    }
  }
  return true;
}

function sameTokenUsage(
  a: SessionTokenUsage | undefined,
  b: SessionTokenUsage | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.scope === b.scope &&
    a.inputTokens === b.inputTokens &&
    a.outputTokens === b.outputTokens &&
    a.cachedReadTokens === b.cachedReadTokens &&
    a.cachedWriteTokens === b.cachedWriteTokens &&
    a.reasoningTokens === b.reasoningTokens &&
    a.totalTokens === b.totalTokens
  );
}

function sameContextOccupancy(
  a: SessionContextOccupancy | undefined,
  b: SessionContextOccupancy | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.usedTokens === b.usedTokens &&
    a.contextWindow === b.contextWindow &&
    a.breakdown?.systemTokens === b.breakdown?.systemTokens &&
    a.breakdown?.toolsTokens === b.breakdown?.toolsTokens &&
    a.breakdown?.messagesTokens === b.breakdown?.messagesTokens
  );
}

function sanitizeTranscriptAttachments(
  attachments: readonly ComposerAttachment[],
): ComposerAttachment[] {
  if (attachments.length === 0) return [];
  return attachments.map((att) => ({
    id: att.id,
    ...(att.kind !== undefined ? { kind: att.kind } : {}),
    name: sliceSurrogatePrefix(att.name, 512),
    mimeType: sliceSurrogatePrefix(att.mimeType, 128),
    byteLength: att.byteLength,
    ...(att.previewUrl !== undefined ? { previewUrl: att.previewUrl } : {}),
    ...(att.width !== undefined ? { width: att.width } : {}),
    ...(att.height !== undefined ? { height: att.height } : {}),
  }));
}

function sumPlanEntriesChars(entries: readonly PlanEntryItem[]): number {
  let sum = 0;
  for (const e of entries) {
    sum += e.content.length;
  }
  return sum;
}

function clampPlanEntry(entry: PlanEntryItem): PlanEntryItem {
  const content = sliceSurrogatePrefix(entry.content, 4_096);
  return content === entry.content ? entry : { ...entry, content };
}

function clampConfigOption(opt: SessionConfigOption): SessionConfigOption {
  const id = sliceSurrogatePrefix(opt.id, 256);
  const name = sliceSurrogatePrefix(opt.name, 512);
  const description =
    opt.description !== undefined
      ? sliceSurrogatePrefix(opt.description, 2_048)
      : undefined;
  const currentValue =
    typeof opt.currentValue === "string"
      ? sliceSurrogatePrefix(opt.currentValue, 1_024)
      : opt.currentValue;
  const options = opt.options?.slice(0, 256).map((item) => ({
    id: sliceSurrogatePrefix(item.id, 256),
    name: sliceSurrogatePrefix(item.name, 512),
    ...(item.group !== undefined
      ? { group: sliceSurrogatePrefix(item.group, 256) }
      : {}),
    ...(item.description !== undefined
      ? { description: sliceSurrogatePrefix(item.description, 2_048) }
      : {}),
  }));
  return {
    ...opt,
    id,
    name,
    ...(description !== undefined ? { description } : {}),
    currentValue,
    ...(options !== undefined ? { options } : {}),
  };
}

function clampCommandDescriptor(
  cmd: SessionCommandDescriptor,
): SessionCommandDescriptor {
  return {
    name: sliceSurrogatePrefix(cmd.name, 256),
    ...(cmd.description !== undefined
      ? { description: sliceSurrogatePrefix(cmd.description, 2_048) }
      : {}),
    ...(cmd.inputHint !== undefined
      ? { inputHint: sliceSurrogatePrefix(cmd.inputHint, 512) }
      : {}),
  };
}

function interactionLookupKey(sessionKey: SessionKey, id: string): string {
  return `${sessionKey}\u0000${id}`;
}

function segmentItemId(turnId: string, segmentId: string): string {
  return `seg:${turnId.length}:${turnId}:${segmentId}`;
}

function buildSettledSummary(
  id: string,
  interaction: PendingInteraction,
  resolution: InteractionResolution,
  lockedTurnId?: string,
): SettledInteractionItem {
  const effectiveTurnId = lockedTurnId ?? interaction.turnId;
  const base = {
    id,
    interactionId: interaction.id,
    ...(interaction.registrationId !== undefined
      ? { registrationId: interaction.registrationId }
      : {}),
    ...(effectiveTurnId !== undefined ? { turnId: effectiveTurnId } : {}),
    interactionType: interaction.type,
    settledAt: Date.now(),
  };

  if (interaction.type === "permission" && resolution.type === "permission") {
    const d = resolution.decision;
    const matchedOpt =
      d.outcome === "selected"
        ? interaction.options.find((o) => o.id === d.optionId)
        : undefined;
    return {
      ...base,
      title: interaction.title,
      outcome:
        d.outcome === "approved"
          ? d.rememberForSession
            ? "allowed_for_session"
            : "allowed"
          : d.outcome,
      ...(d.outcome === "selected"
        ? {
            selectedOption: {
              id: d.optionId,
              name: matchedOpt?.name ?? d.optionId,
            },
          }
        : {}),
      cancelled: d.outcome === "cancelled" || d.outcome === "denied",
    };
  }

  if (interaction.type === "user_input" && resolution.type === "user_input") {
    const questionAnswers = summarizeSettledUserInput(
      interaction.questions,
      resolution.answers,
    );
    const hasAny = Object.keys(resolution.answers).length > 0;
    return {
      ...base,
      title: interaction.title,
      outcome: hasAny ? "answered" : "skipped",
      cancelled: !hasAny,
      questionAnswers,
    };
  }

  if (interaction.type === "plan_review" && resolution.type === "plan_review") {
    const d = resolution.decision;
    return {
      ...base,
      title: interaction.title,
      outcome:
        d.action === "approve"
          ? "approved_plan"
          : d.action === "revise"
            ? "requested_changes"
            : "cancelled",
      cancelled: d.action === "cancel",
      ...(d.action !== "cancel" && d.feedback ? { feedback: d.feedback } : {}),
    };
  }

  if (interaction.type === "elicitation" && resolution.type === "elicitation") {
    const d = resolution.decision;
    return {
      ...base,
      title: interaction.message,
      outcome:
        d.action === "accept"
          ? "submitted"
          : d.action === "decline"
            ? "declined"
            : "cancelled",
      cancelled: d.action !== "accept",
    };
  }

  return {
    ...base,
    title:
      interaction.type === "elicitation"
        ? interaction.message
        : interaction.title,
    outcome: "cancelled",
    cancelled: true,
  };
}

export function createStoreInternal<THook extends ComposerHook | null>(
  options: ConversationStoreOptions & {
    singleSessionKey?: SessionKey;
    onMutate?: () => void;
    onInteractionResolved?: (
      id: string,
      resolution: InteractionResolution,
    ) => void;
  },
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
  const maxCharsPerSession = Math.max(
    256,
    options.maxCharsPerSession ?? DEFAULT_MAX_CHARS_PER_SESSION,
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

  const maxDraftChars = Math.max(
    1,
    options.maxDraftChars ?? DEFAULT_MAX_DRAFT_CHARS,
  );

  let destroyed = false;
  let mutationSeq = 0;
  let nextIncarnationId = 1;
  let nextItemId = 1;
  let nextTurnSeq = 1;
  let nextInteractionSeq = 1;
  let nextInteractionRegistrationSeq = 1;
  let nextSettledSeq = 1;
  let selectionClock = 1;
  let reservedSlots = 0;

  let connectionPhase: ConnectionPhase = "disconnected";
  let protocolVersion: 1 | 2 | null = null;
  let agentName: string | undefined;
  let activeSessionKey: SessionKey | null = null;

  const sessions = new Map<SessionKey, InternalSessionState>();
  let cachedSummaries: readonly SessionSummarySnapshot[] | null = null;
  const invalidateSummaries = () => {
    cachedSummaries = null;
  };

  interface PendingInteractionRecord {
    readonly sessionKey: SessionKey;
    readonly id: string;
    interaction: PendingInteraction;
    timer: ReturnType<typeof setTimeout> | null;
    submitTimer: ReturnType<typeof setTimeout> | null;
    submitAttemptSeq: number;
    readonly resolve: (resolution: InteractionResolution) => void;
    readonly promise: Promise<InteractionResolution>;
  }
  const interactions = new Map<string, PendingInteractionRecord>();
  const lifecycleListeners = new Set<(event: LifecycleEvent) => void>();

  interface AttachedViewSubscription {
    scope: ViewScope;
    readonly sink: SessionViewSink;
    readonly scheduler: FrameScheduler;
    readonly dirtyItems: Set<string>;
    hasPendingFlush: boolean;
    sessionChromeDirty: boolean;
    refreshRetainedItems: boolean;
    cancelScheduled: (() => void) | null;
    detached: boolean;
  }
  const views = new Set<AttachedViewSubscription>();

  const emitLifecycle = (event: LifecycleEvent) => {
    for (const listener of [...lifecycleListeners]) {
      listener(event);
    }
  };

  const clearInteractionTimer = (record: PendingInteractionRecord) => {
    if (record.timer !== null) {
      clearTimeout(record.timer);
      record.timer = null;
    }
  };

  const clearInteractionSubmitTimer = (record: PendingInteractionRecord) => {
    if (record.submitTimer !== null) {
      clearTimeout(record.submitTimer);
      record.submitTimer = null;
    }
  };

  const MAX_SAFE_TIMEOUT_MS = 2_147_483_647;

  const armInteractionTimer = (
    key: string,
    record: PendingInteractionRecord,
  ) => {
    clearInteractionTimer(record);
    if (
      record.interaction.holdIndefinitely ||
      record.interaction.pausedRemainingMs !== undefined ||
      record.interaction.deadlineAtMs === undefined ||
      !Number.isFinite(record.interaction.deadlineAtMs)
    ) {
      return;
    }
    const remainingMs = Math.max(
      0,
      record.interaction.deadlineAtMs - Date.now(),
    );
    if (remainingMs > MAX_SAFE_TIMEOUT_MS) {
      return;
    }
    record.timer = setTimeout(() => {
      record.timer = null;
      const current = interactions.get(key);
      if (current !== record || record.interaction.submitting) return;
      const recommended = createRecommendedTimeoutResolution(
        record.interaction,
      );
      if (recommended !== null) {
        store.respondInteraction({
          sessionKey: record.sessionKey,
          interactionId: record.id,
          ...(record.interaction.registrationId !== undefined
            ? { expectedRegistrationId: record.interaction.registrationId }
            : {}),
          resolution: recommended,
        });
        return;
      }
      settleInteractionRecord(
        key,
        record,
        createNeutralInteractionResolution(record.interaction),
        true,
        true,
        { outcome: "expired" },
      );
    }, remainingMs);
  };

  const composerHook = (
    makeComposer
      ? makeComposer({
          isSessionAlive: (sessionKey) =>
            !destroyed && sessions.has(sessionKey),
          onDraftChanged: (sessionKey) =>
            bumpDirty(sessionKey, null, true, false, true),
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
              item.cachedSnapshot = null;
              bumpDirty(sessionKey, itemId, false);
            }
          },
          onDiagnostic: ({ code, sessionKey }) =>
            emitLifecycle({ type: "diagnostic", code, sessionKey }),
        })
      : null
  ) as THook;

  const getItemTurnId = (item: InternalTranscriptItem): string | undefined =>
    item.kind === "tool" ? item.record.turnId : item.turnId;

  const markTurnFirstToken = (
    session: InternalSessionState,
    turnId: string | undefined,
    timestampMs: number | undefined,
  ) => {
    if (!turnId || timestampMs === undefined) return;
    const existing = session.turns.get(turnId);
    if (existing && existing.firstTokenAt === undefined) {
      session.turns.set(turnId, { ...existing, firstTokenAt: timestampMs });
      session.cachedTurnsArray = null;
    }
  };

  const incrementTurnItemCount = (
    session: InternalSessionState,
    turnId: string | undefined,
  ) => {
    if (!turnId) return;
    session.turnItemCounts.set(
      turnId,
      (session.turnItemCounts.get(turnId) ?? 0) + 1,
    );
  };

  const decrementTurnItemCount = (
    session: InternalSessionState,
    turnId: string | undefined,
  ) => {
    if (!turnId) return;
    const prev = session.turnItemCounts.get(turnId) ?? 0;
    if (prev <= 1) {
      session.turnItemCounts.delete(turnId);
    } else {
      session.turnItemCounts.set(turnId, prev - 1);
    }
  };

  const retireTurnRecord = (session: InternalSessionState, turnId: string) => {
    if (session.turns.delete(turnId)) {
      session.cachedTurnsArray = null;
    }
    if (session.truncatedTurnOutputs.delete(turnId)) {
      session.cachedTruncatedRecord = null;
    }
  };

  const pruneOrphanTurnRecord = (
    session: InternalSessionState,
    turnId: string | undefined,
  ) => {
    if (!turnId || turnId === session.activeTurnId) {
      return;
    }
    if ((session.turnItemCounts.get(turnId) ?? 0) > 0) return;
    if (
      !session.turns.has(turnId) &&
      !session.truncatedTurnOutputs.has(turnId)
    ) {
      return;
    }
    retireTurnRecord(session, turnId);
  };

  const pruneExcessTurns = (session: InternalSessionState) => {
    if (session.turns.size > maxItemsPerSession) {
      for (const key of [...session.turns.keys()]) {
        if (session.turns.size <= maxItemsPerSession) break;
        if (key !== session.activeTurnId) {
          retireTurnRecord(session, key);
        }
      }
    }
    if (session.truncatedTurnOutputs.size > maxItemsPerSession) {
      for (const key of [...session.truncatedTurnOutputs.keys()]) {
        if (session.truncatedTurnOutputs.size <= maxItemsPerSession) break;
        if (key !== session.activeTurnId && !session.turns.has(key)) {
          session.truncatedTurnOutputs.delete(key);
          session.cachedTruncatedRecord = null;
        }
      }
      if (session.truncatedTurnOutputs.size > maxItemsPerSession) {
        for (const key of [...session.truncatedTurnOutputs.keys()]) {
          if (session.truncatedTurnOutputs.size <= maxItemsPerSession) break;
          if (key !== session.activeTurnId) {
            session.truncatedTurnOutputs.delete(key);
            session.cachedTruncatedRecord = null;
          }
        }
      }
    }
  };

  const snapshotGap = (session: InternalSessionState): SessionGapItem => ({
    kind: "gap",
    id: session.gap.id,
    omittedItems: session.gap.omittedItems,
    omittedEvents: session.gap.omittedEvents,
    evictedTools: [...session.gap.evictedTools],
  });

  const deleteToolSubtreeFromMaps = (
    session: InternalSessionState,
    rec: MutableToolRecord,
    recordAsEviction: boolean,
  ): number => {
    let removedCount = 1;
    session.retainedChars = Math.max(
      0,
      session.retainedChars - rec.ownRetainedChars,
    );
    decrementTurnItemCount(session, rec.turnId);
    session.toolsByCallId.delete(rec.toolCallId);
    session.topLevelToolItemByCallId.delete(rec.toolCallId);
    session.provisionalChildrenByParentCallId.delete(rec.toolCallId);
    if (rec.parentCallId) {
      const waitSet = session.provisionalChildrenByParentCallId.get(
        rec.parentCallId,
      );
      if (waitSet) {
        waitSet.delete(rec.toolCallId);
        if (waitSet.size === 0) {
          session.provisionalChildrenByParentCallId.delete(rec.parentCallId);
        }
      }
    }
    if (recordAsEviction && session.gap.evictedTools.length < 16) {
      session.gap.evictedTools.push({
        title: rec.title,
        ...(rec.toolKind !== undefined ? { toolKind: rec.toolKind } : {}),
        locations: [...rec.locations.slice(0, 4)],
      });
    }
    for (const child of rec.subCalls) {
      removedCount += deleteToolSubtreeFromMaps(
        session,
        child,
        recordAsEviction,
      );
    }
    return removedCount;
  };

  const invalidateSessionItems = (session: InternalSessionState) => {
    session.cachedItemsArray = null;
    session.cachedSnapshot = null;
    session.pinnedSnapshotCache.clear();
  };

  const invalidateSessionChrome = (session: InternalSessionState) => {
    session.cachedNoticesArray = null;
    session.cachedPendingInteractions = null;
    session.cachedSettledInteractions = null;
    session.cachedTruncatedRecord = null;
    session.cachedSnapshot = null;
    session.pinnedSnapshotCache.clear();
  };

  const cleanupRemovedItem = (
    session: InternalSessionState,
    removed: InternalTranscriptItem,
    recordAsEviction: boolean,
  ): number => {
    invalidateSessionItems(session);
    session.itemById.delete(removed.id);
    let removedCount = 1;
    if (removed.kind === "message") {
      if (removed.turnId !== undefined && removed.segmentId !== undefined) {
        const turnSegs = session.segmentsByTurn.get(removed.turnId);
        if (turnSegs) {
          turnSegs.delete(removed.segmentId);
          if (turnSegs.size === 0) {
            session.segmentsByTurn.delete(removed.turnId);
          }
        }
      }
      session.retainedChars = Math.max(
        0,
        session.retainedChars - removed.buffer.length,
      );
      decrementTurnItemCount(session, removed.turnId);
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
      removedCount = deleteToolSubtreeFromMaps(
        session,
        removed.record,
        recordAsEviction,
      );
    } else {
      session.retainedChars = Math.max(
        0,
        session.retainedChars - sumPlanEntriesChars(removed.entries),
      );
      decrementTurnItemCount(session, removed.turnId);
    }
    session.totalRetainedItemCount = Math.max(
      0,
      session.totalRetainedItemCount - removedCount,
    );
    return removedCount;
  };

  const removeItemAt = (
    session: InternalSessionState,
    index: number,
    recordAsEviction: boolean,
    emitEvictionSignal = true,
  ): number => {
    const removed = session.items[index]!;
    const turnId = getItemTurnId(removed);
    session.items.splice(index, 1);
    const removedCount = cleanupRemovedItem(session, removed, recordAsEviction);

    pruneOrphanTurnRecord(session, turnId);
    if (recordAsEviction) {
      session.historyGap = true;
      session.gap.omittedItems += removedCount;
      if (emitEvictionSignal) {
        bumpDirty(session.sessionKey, session.gap.id, false);
        emitLifecycle({
          type: "gap_updated",
          sessionKey: session.sessionKey,
          gap: snapshotGap(session),
        });
      }
    } else {
      bumpDirty(session.sessionKey, removed.id, false);
    }
    return removedCount;
  };

  const evictOldestUnit = (
    session: InternalSessionState,
    allowActiveTurn: boolean,
    pendingTurnIds: ReadonlySet<string>,
    minRemainingTopLevel = 0,
  ): boolean => {
    if (session.items.length <= minRemainingTopLevel) return false;
    for (let i = 0; i < session.items.length; i += 1) {
      if (session.items.length <= minRemainingTopLevel) return false;
      const candidate = session.items[i]!;
      const turnId = getItemTurnId(candidate);
      if (
        !allowActiveTurn &&
        session.activeTurnId !== null &&
        turnId === session.activeTurnId
      ) {
        continue;
      }
      if (turnId !== undefined && pendingTurnIds.has(turnId)) continue;

      // Atomic O(n) turn eviction for complete non-active turns!
      if (turnId !== undefined && turnId !== session.activeTurnId) {
        let matchingTopLevel = 0;
        for (let j = i; j < session.items.length; j += 1) {
          if (getItemTurnId(session.items[j]!) === turnId) {
            matchingTopLevel += 1;
          }
        }
        if (session.items.length - matchingTopLevel >= minRemainingTopLevel) {
          let writeIdx = i;
          let totalRemoved = 0;
          for (let j = i; j < session.items.length; j += 1) {
            const item = session.items[j]!;
            if (getItemTurnId(item) === turnId) {
              totalRemoved += cleanupRemovedItem(session, item, true);
            } else {
              session.items[writeIdx++] = item;
            }
          }
          session.items.length = writeIdx;
          retireTurnRecord(session, turnId);
          if (totalRemoved > 0) {
            session.historyGap = true;
            session.gap.omittedItems += totalRemoved;
            bumpDirty(session.sessionKey, session.gap.id, false);
            emitLifecycle({
              type: "gap_updated",
              sessionKey: session.sessionKey,
              gap: snapshotGap(session),
            });
            return true;
          }
        }
      }

      removeItemAt(session, i, true, true);
      return true;
    }
    if (
      allowActiveTurn &&
      session.items.length > minRemainingTopLevel &&
      !pendingTurnIds.has(getItemTurnId(session.items[0]!) ?? "")
    ) {
      removeItemAt(session, 0, true, true);
      return true;
    }
    return false;
  };

  const isToolSubtreeSettled = (node: MutableToolRecord): boolean => {
    if (isToolStatusActive(node.status)) return false;
    for (const child of node.subCalls) {
      if (!isToolSubtreeSettled(child)) return false;
    }
    return true;
  };

  const compactRetainedTreeChars = (session: InternalSessionState) => {
    if (session.retainedChars <= maxCharsPerSession) return;
    let gapChanged = false;
    const dirtyRootIds = new Set<string>();

    // Pass 1: Evict oldest settled descendant subcalls bottom-up
    const evictSettledDescendants = (
      parent: MutableToolRecord,
      rootId: string,
    ) => {
      let idx = 0;
      while (
        idx < parent.subCalls.length &&
        session.retainedChars > maxCharsPerSession
      ) {
        const child = parent.subCalls[idx]!;
        evictSettledDescendants(child, rootId);
        if (session.retainedChars <= maxCharsPerSession) break;
        if (isToolSubtreeSettled(child)) {
          parent.detachSubCall(child.toolCallId);
          const removedCount = deleteToolSubtreeFromMaps(session, child, true);
          session.totalRetainedItemCount = Math.max(
            0,
            session.totalRetainedItemCount - removedCount,
          );
          pruneOrphanTurnRecord(session, child.turnId);
          session.historyGap = true;
          session.gap.omittedItems += removedCount;
          gapChanged = true;
          dirtyRootIds.add(rootId);
          continue;
        }
        idx += 1;
      }
    };

    for (const item of session.items) {
      if (session.retainedChars <= maxCharsPerSession) break;
      if (item.kind === "tool") {
        evictSettledDescendants(item.record, item.id);
      }
    }

    // Pass 2: Trim TailBuffers (settled tool outputs first, then older items/ancestors before newest leaf)
    if (session.retainedChars > maxCharsPerSession) {
      type BufferCandidate =
        | {
            readonly kind: "tool";
            readonly rootId: string;
            readonly record: MutableToolRecord;
          }
        | {
            readonly kind: "message";
            readonly rootId: string;
            readonly item: Extract<InternalTranscriptItem, { kind: "message" }>;
          };
      const settledTools: BufferCandidate[] = [];
      const activeOrMessages: BufferCandidate[] = [];

      const collectToolBuffers = (node: MutableToolRecord, rootId: string) => {
        if (node.outputBuffer.length > 0) {
          const entry: BufferCandidate = {
            kind: "tool",
            rootId,
            record: node,
          };
          if (!isToolStatusActive(node.status)) {
            settledTools.push(entry);
          } else {
            activeOrMessages.push(entry);
          }
        }
        for (const child of node.subCalls) {
          collectToolBuffers(child, rootId);
        }
      };

      for (const item of session.items) {
        if (item.kind === "tool") {
          collectToolBuffers(item.record, item.id);
        } else if (item.kind === "message" && item.buffer.length > 0) {
          activeOrMessages.push({
            kind: "message",
            rootId: item.id,
            item,
          });
        }
      }

      for (const candidate of [...settledTools, ...activeOrMessages]) {
        if (session.retainedChars <= maxCharsPerSession) break;
        const excess = session.retainedChars - maxCharsPerSession;
        const buf =
          candidate.kind === "tool"
            ? candidate.record.outputBuffer
            : candidate.item.buffer;
        const before = buf.length;
        if (before === 0) continue;
        buf.trimToChars(Math.max(0, before - excess));
        const droppedDelta = before - buf.length;
        if (droppedDelta > 0) {
          session.retainedChars = Math.max(
            0,
            session.retainedChars - droppedDelta,
          );
          if (candidate.kind === "tool") {
            candidate.record.invalidateSnapshot();
          } else {
            candidate.item.contentRevision += 1;
            candidate.item.cachedSnapshot = null;
          }
          if (!session.historyGap) {
            session.historyGap = true;
            gapChanged = true;
          }
          dirtyRootIds.add(candidate.rootId);
        }
      }
    }

    // Pass 3: If metadata/presentations of wide active subcall trees still exceed budget, evict oldest subcalls
    if (session.retainedChars > maxCharsPerSession) {
      const evictAnyOldestDescendants = (
        parent: MutableToolRecord,
        rootId: string,
      ) => {
        while (
          parent.subCalls.length > 0 &&
          session.retainedChars > maxCharsPerSession
        ) {
          const child = parent.subCalls[0]!;
          if (child.subCalls.length > 0) {
            evictAnyOldestDescendants(child, rootId);
            if (session.retainedChars <= maxCharsPerSession) break;
          }
          parent.detachSubCall(child.toolCallId);
          const removedCount = deleteToolSubtreeFromMaps(session, child, true);
          session.totalRetainedItemCount = Math.max(
            0,
            session.totalRetainedItemCount - removedCount,
          );
          pruneOrphanTurnRecord(session, child.turnId);
          session.historyGap = true;
          session.gap.omittedItems += removedCount;
          gapChanged = true;
          dirtyRootIds.add(rootId);
        }
      };

      for (const item of session.items) {
        if (session.retainedChars <= maxCharsPerSession) break;
        if (item.kind === "tool") {
          evictAnyOldestDescendants(item.record, item.id);
        }
      }
    }

    if (dirtyRootIds.size > 0) {
      invalidateSessionItems(session);
      for (const rootId of dirtyRootIds) {
        bumpDirty(session.sessionKey, rootId, false);
      }
    }
    if (gapChanged) {
      bumpDirty(session.sessionKey, session.gap.id, false);
      emitLifecycle({
        type: "gap_updated",
        sessionKey: session.sessionKey,
        gap: snapshotGap(session),
      });
    }
  };

  const enforceRetentionLimits = (session: InternalSessionState) => {
    if (
      session.totalRetainedItemCount <= maxItemsPerSession &&
      session.retainedChars <= maxCharsPerSession
    ) {
      return;
    }
    const pendingTurnIds = new Set<string>();
    for (const entry of interactions.values()) {
      if (
        entry.sessionKey === session.sessionKey &&
        entry.interaction.turnId !== undefined
      ) {
        pendingTurnIds.add(entry.interaction.turnId);
      }
    }
    while (
      session.totalRetainedItemCount > maxItemsPerSession ||
      (session.items.length > 1 && session.retainedChars > maxCharsPerSession)
    ) {
      const overItems = session.totalRetainedItemCount > maxItemsPerSession;
      const minTopLevel = overItems ? 0 : 1;
      if (
        !evictOldestUnit(session, false, pendingTurnIds, minTopLevel) &&
        !evictOldestUnit(session, true, pendingTurnIds, minTopLevel)
      ) {
        break;
      }
    }
    if (session.retainedChars > maxCharsPerSession) {
      compactRetainedTreeChars(session);
    }
  };

  const snapshotItem = (item: InternalTranscriptItem): TranscriptItem => {
    if (item.kind === "message") {
      if (item.cachedSnapshot !== null) return item.cachedSnapshot;
      const snap: SessionMessageItem = {
        kind: "message",
        id: item.id,
        role: item.role,
        ...(item.turnId !== undefined ? { turnId: item.turnId } : {}),
        ...(item.segmentId !== undefined ? { segmentId: item.segmentId } : {}),
        text: item.buffer.toString(),
        contentRevision: item.contentRevision,
        outputEpoch: item.buffer.epoch,
        streamOffset: item.buffer.streamOffset,
        truncated: item.buffer.truncated,
        streaming: item.streaming,
        ...(item.attachments.length > 0
          ? { attachments: [...item.attachments] }
          : {}),
      };
      item.cachedSnapshot = snap;
      return snap;
    }
    if (item.kind === "tool") return item.record.snapshot();
    if (item.cachedSnapshot !== null) return item.cachedSnapshot;
    const planSnap: SessionPlanItem = {
      kind: "plan",
      id: item.id,
      ...(item.turnId !== undefined ? { turnId: item.turnId } : {}),
      entries: [...item.entries],
    };
    item.cachedSnapshot = planSnap;
    return planSnap;
  };

  const getSessionSummaries = (): readonly SessionSummarySnapshot[] => {
    if (cachedSummaries !== null) return cachedSummaries;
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
    cachedSummaries = summaries;
    return summaries;
  };

  const getStoreHeaderSnapshot = (): StoreHeaderSnapshot => ({
    mutationSeq,
    connectionPhase,
    protocolVersion,
    ...(agentName !== undefined ? { agentName } : {}),
    activeSessionKey,
    sessionSummaries: getSessionSummaries(),
  });

  const getSessionMeta = (
    sessionKey: SessionKey,
  ): SessionMetaSnapshot | null => {
    const session = sessions.get(sessionKey);
    if (!session) return null;
    let hasPendingInteractions = false;
    for (const entry of interactions.values()) {
      if (entry.sessionKey === sessionKey) {
        hasPendingInteractions = true;
        break;
      }
    }
    let hasStreamingMessages = false;
    for (let i = session.items.length - 1; i >= 0; i -= 1) {
      const it = session.items[i]!;
      if (it.kind === "message" && it.streaming) {
        hasStreamingMessages = true;
        break;
      }
    }
    return {
      sessionKey: session.sessionKey,
      remoteSessionId: session.remoteSessionId,
      ...(session.title !== undefined ? { title: session.title } : {}),
      ...(session.cwd !== undefined ? { cwd: session.cwd } : {}),
      phase: session.phase,
      activeTurnId: session.activeTurnId,
      cancellingFenceCount: session.cancellingFenceCount,
      configOptions: session.configOptions,
      hasPendingInteractions,
      hasStreamingMessages,
    };
  };

  const snapshotSession = (
    session: InternalSessionState,
    pinnedTurnId?: string,
  ): SessionSnapshot => {
    if (pinnedTurnId === undefined) {
      if (session.cachedSnapshot !== null) {
        return session.cachedSnapshot;
      }
    } else {
      const hit = session.pinnedSnapshotCache.get(pinnedTurnId);
      if (hit && hit.seq === session.sessionMutationSeq) {
        return hit.snap;
      }
    }

    let items: readonly TranscriptItem[];
    if (pinnedTurnId === undefined) {
      if (session.cachedItemsArray !== null) {
        items = session.cachedItemsArray;
      } else {
        const built: TranscriptItem[] = [];
        if (
          session.historyGap ||
          session.gap.omittedItems > 0 ||
          session.gap.omittedEvents > 0
        ) {
          built.push(snapshotGap(session));
        }
        for (const item of session.items) {
          built.push(snapshotItem(item));
        }
        session.cachedItemsArray = built;
        items = built;
      }
    } else {
      const hasConflictingToolTurn = (
        rec: MutableToolRecord,
        targetTurnId: string,
      ): boolean => {
        if (rec.turnId !== undefined && rec.turnId !== targetTurnId) {
          return true;
        }
        for (const child of rec.subCalls) {
          if (hasConflictingToolTurn(child, targetTurnId)) return true;
        }
        return false;
      };
      const built: TranscriptItem[] = [];
      for (const item of session.items) {
        const turnId = getItemTurnId(item);
        if (turnId !== undefined && turnId !== pinnedTurnId) continue;
        if (
          item.kind === "tool" &&
          hasConflictingToolTurn(item.record, pinnedTurnId)
        ) {
          continue;
        }
        built.push(snapshotItem(item));
      }
      items = built;
    }

    const pinnedTurn =
      pinnedTurnId !== undefined ? session.turns.get(pinnedTurnId) : undefined;
    const isPinnedTurnSettled = Boolean(
      pinnedTurn &&
      (pinnedTurn.status === "completed" ||
        pinnedTurn.status === "cancelled" ||
        pinnedTurn.status === "failed"),
    );

    let pendingInteractions: readonly PendingInteraction[];
    if (pinnedTurnId === undefined) {
      if (session.cachedPendingInteractions !== null) {
        pendingInteractions = session.cachedPendingInteractions;
      } else {
        const builtPending: PendingInteraction[] = [];
        for (const entry of interactions.values()) {
          if (entry.sessionKey === session.sessionKey) {
            builtPending.push(entry.interaction);
          }
        }
        session.cachedPendingInteractions = builtPending;
        pendingInteractions = builtPending;
      }
    } else {
      const builtPending: PendingInteraction[] = [];
      for (const entry of interactions.values()) {
        if (entry.sessionKey !== session.sessionKey) continue;
        if (
          entry.interaction.turnId !== undefined &&
          entry.interaction.turnId !== pinnedTurnId
        ) {
          continue;
        }
        if (
          entry.interaction.turnId === undefined &&
          (isPinnedTurnSettled ||
            (session.activeTurnId !== null &&
              session.activeTurnId !== pinnedTurnId))
        ) {
          continue;
        }
        builtPending.push(entry.interaction);
      }
      pendingInteractions = builtPending;
    }

    let settledInteractions: readonly SettledInteractionItem[];
    if (pinnedTurnId === undefined) {
      if (session.cachedSettledInteractions !== null) {
        settledInteractions = session.cachedSettledInteractions;
      } else {
        session.cachedSettledInteractions = [...session.settledInteractions];
        settledInteractions = session.cachedSettledInteractions;
      }
    } else {
      settledInteractions = session.settledInteractions.filter(
        (s) => s.turnId === undefined || s.turnId === pinnedTurnId,
      );
    }

    if (!session.cachedTurnsArray) {
      session.cachedTurnsArray = [...session.turns.values()];
    }

    let notices: readonly SessionNoticeItem[];
    if (pinnedTurnId === undefined) {
      if (session.cachedNoticesArray !== null) {
        notices = session.cachedNoticesArray;
      } else {
        session.cachedNoticesArray = [...session.notices];
        notices = session.cachedNoticesArray;
      }
    } else {
      notices = filterNoticesForTurn(session.notices, pinnedTurnId);
    }

    const effectivePhase: SessionPhase =
      pinnedTurnId === undefined
        ? session.phase
        : session.phase === "expired"
          ? "expired"
          : pendingInteractions.length > 0
            ? "requires_action"
            : isPinnedTurnSettled
              ? pinnedTurn!.status === "failed"
                ? "error"
                : "idle"
              : session.activeTurnId !== null &&
                  session.activeTurnId !== pinnedTurnId
                ? "idle"
                : session.phase;

    let truncatedTurnOutputs:
      Record<string, TruncatedTurnOutputInfo> | undefined;
    if (pinnedTurnId === undefined) {
      if (session.cachedTruncatedRecord !== null) {
        truncatedTurnOutputs = session.cachedTruncatedRecord;
      } else {
        truncatedTurnOutputs =
          session.truncatedTurnOutputs.size > 0
            ? Object.fromEntries(session.truncatedTurnOutputs)
            : undefined;
        session.cachedTruncatedRecord = truncatedTurnOutputs;
      }
    } else if (session.truncatedTurnOutputs.size > 0) {
      const single = session.truncatedTurnOutputs.get(pinnedTurnId);
      if (single) truncatedTurnOutputs = { [pinnedTurnId]: single };
    }

    const snap: SessionSnapshot = {
      sessionKey: session.sessionKey,
      remoteSessionId: session.remoteSessionId,
      ...(session.title !== undefined ? { title: session.title } : {}),
      ...(session.cwd !== undefined ? { cwd: session.cwd } : {}),
      phase: effectivePhase,
      historyGap: session.historyGap,
      activeTurnId: session.activeTurnId,
      cancellingFenceCount: session.cancellingFenceCount,
      items,
      notices,
      configOptions: session.configOptions,
      commands: session.commands,
      pendingInteractions,
      settledInteractions,
      turns: session.cachedTurnsArray,
      ...(session.canSteer ? { canSteer: true } : {}),
      ...(truncatedTurnOutputs !== undefined ? { truncatedTurnOutputs } : {}),
      ...(session.usage !== undefined ? { usage: session.usage } : {}),
      ...(session.contextOccupancy !== undefined
        ? { contextOccupancy: session.contextOccupancy }
        : {}),
      composer: composerHook
        ? composerHook.getSnapshot(session.sessionKey)
        : createEmptyDraftSnapshot(session.sessionKey, maxDraftChars),
    };
    if (pinnedTurnId === undefined) {
      session.cachedSnapshot = snap;
    } else {
      if (session.pinnedSnapshotCache.size >= 16) {
        const oldestKey = session.pinnedSnapshotCache.keys().next().value;
        if (oldestKey !== undefined) {
          session.pinnedSnapshotCache.delete(oldestKey);
        }
      }
      session.pinnedSnapshotCache.set(pinnedTurnId, {
        seq: session.sessionMutationSeq,
        snap,
      });
    }
    return snap;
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
    invalidateSummaries();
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
    insertBeforeItemId?: string,
    segmentId?: string,
  ) => {
    const cleanAttachments = sanitizeTranscriptAttachments(attachments);
    const item: Extract<InternalTranscriptItem, { kind: "message" }> = {
      kind: "message",
      id,
      role,
      turnId,
      segmentId,
      buffer,
      contentRevision: 1,
      streaming,
      attachments: cleanAttachments,
      cachedSnapshot: null,
    };
    invalidateSessionItems(session);
    if (insertBeforeItemId) {
      const idx = session.items.findIndex((it) => it.id === insertBeforeItemId);
      if (idx !== -1) {
        session.items.splice(idx, 0, item);
      } else {
        session.items.push(item);
      }
    } else {
      session.items.push(item);
    }
    session.itemById.set(id, item);
    if (turnId !== undefined && segmentId !== undefined) {
      let turnSegs = session.segmentsByTurn.get(turnId);
      if (!turnSegs) {
        turnSegs = new Map();
        session.segmentsByTurn.set(turnId, turnSegs);
      }
      turnSegs.set(segmentId, item);
    }
    session.totalRetainedItemCount += 1;
    session.retainedChars += buffer.length;
    incrementTurnItemCount(session, turnId);
    return item;
  };

  const flushSubscription = (subscription: AttachedViewSubscription) => {
    if (subscription.detached) return;
    cancelScheduledFlush(subscription);
    if (
      !subscription.hasPendingFlush &&
      subscription.dirtyItems.size === 0 &&
      !subscription.sessionChromeDirty &&
      !subscription.refreshRetainedItems
    ) {
      return;
    }
    const session = resolveViewSession(subscription.scope);
    const dirtyItems = new Set(subscription.dirtyItems);
    if (subscription.refreshRetainedItems) {
      for (const item of session?.items ?? []) {
        dirtyItems.add(item.id);
      }
      subscription.refreshRetainedItems = false;
    }
    const sessionChromeDirty = subscription.sessionChromeDirty;
    subscription.dirtyItems.clear();
    subscription.hasPendingFlush = false;
    subscription.sessionChromeDirty = false;
    subscription.sink.onFlush({
      mutationSeq,
      session,
      activeSessionKey,
      sessionSummaries: getSessionSummaries(),
      connectionPhase,
      dirtyItems,
      sessionChromeDirty,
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
    chromeDirty = itemId === null,
    summaryChanged = false,
    draftOnly = false,
  ) => {
    if (sessionKey !== null) {
      const target = sessions.get(sessionKey);
      if (target) {
        target.sessionMutationSeq += 1;
        target.cachedSnapshot = null;
        target.pinnedSnapshotCache.clear();
        if (itemId !== null) {
          target.cachedItemsArray = null;
        }
        if (
          !draftOnly &&
          (chromeDirty || itemId === null || !target.itemById.has(itemId))
        ) {
          invalidateSessionChrome(target);
        }
      }
    } else {
      for (const s of sessions.values()) {
        s.sessionMutationSeq += 1;
        invalidateSessionChrome(s);
      }
    }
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
          subscription.hasPendingFlush = true;
          subscription.sessionChromeDirty = true;
          scheduleSubscriptionFlush(subscription);
        }
        continue;
      }
      subscription.hasPendingFlush = true;
      if (chromeDirty) {
        subscription.sessionChromeDirty = true;
      }
      if (!subscription.refreshRetainedItems && itemId !== null) {
        subscription.dirtyItems.add(itemId);
        if (subscription.dirtyItems.size > maxItemsPerSession) {
          subscription.dirtyItems.clear();
          subscription.sessionChromeDirty = true;
          subscription.refreshRetainedItems = true;
        }
      }
      scheduleSubscriptionFlush(subscription);
    }
    options.onMutate?.();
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
    mapItem?: (item: T) => T,
  ): readonly T[] => {
    const withinCap = rawItems.length <= maxCollectionItems;
    if (!withinCap) {
      emitLifecycle({
        type: "diagnostic",
        code: "COLLECTION_TRUNCATED",
        sessionKey,
        detail: `${label} truncated to ${maxCollectionItems}`,
      });
    }
    const sliced = withinCap ? rawItems : rawItems.slice(0, maxCollectionItems);
    return mapItem ? sliced.map(mapItem) : sliced;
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
    recordSettledHistory = false,
    externalSummaryOverride?: {
      readonly outcome: InteractionOutcome;
      readonly selectedOption?: {
        readonly id: string;
        readonly name: string;
      };
    },
  ) => {
    if (!interactions.delete(key)) return;
    invalidateSummaries();
    clearInteractionTimer(record);
    clearInteractionSubmitTimer(record);
    record.submitAttemptSeq += 1;

    let wireResolution = resolution;
    if (
      record.interaction.type === "user_input" &&
      resolution.type === "user_input"
    ) {
      wireResolution = {
        type: "user_input",
        answers: prepareUserInputSubmission(
          record.interaction.questions,
          resolution.answers,
        ),
      };
    }

    if (recordSettledHistory) {
      const session = sessions.get(record.sessionKey);
      if (session) {
        let lockedTurnId =
          record.interaction.turnId ?? session.activeTurnId ?? undefined;
        if (lockedTurnId === undefined && session.turns.size > 0) {
          for (const tId of session.turns.keys()) {
            lockedTurnId = tId;
          }
        }
        if (lockedTurnId === undefined) {
          for (let i = session.items.length - 1; i >= 0; i -= 1) {
            const tId = getItemTurnId(session.items[i]!);
            if (tId !== undefined) {
              lockedTurnId = tId;
              break;
            }
          }
        }
        const baseSummary = buildSettledSummary(
          `settled_${nextSettledSeq++}`,
          record.interaction,
          wireResolution,
          lockedTurnId,
        );
        let finalSummary: SettledInteractionItem;
        if (externalSummaryOverride) {
          const outcome = externalSummaryOverride.outcome;
          const cancelled =
            outcome === "cancelled" ||
            outcome === "expired" ||
            outcome === "denied" ||
            outcome === "declined" ||
            outcome === "skipped";
          finalSummary = {
            ...baseSummary,
            outcome,
            ...(externalSummaryOverride.selectedOption !== undefined
              ? { selectedOption: externalSummaryOverride.selectedOption }
              : {}),
            cancelled,
          };
        } else {
          finalSummary = baseSummary;
        }
        session.settledInteractions.push(finalSummary);
        if (record.interaction.registrationId !== undefined) {
          session.registrationOutcomes.set(
            record.interaction.registrationId,
            finalSummary.outcome,
          );
          if (session.registrationOutcomes.size > 256) {
            const oldestReg = session.registrationOutcomes.keys().next().value;
            if (oldestReg !== undefined) {
              session.registrationOutcomes.delete(oldestReg);
            }
          }
        }
        if (
          session.settledInteractions.length >
          MAX_SETTLED_INTERACTIONS_PER_SESSION
        ) {
          session.settledInteractions.splice(
            0,
            session.settledInteractions.length -
              MAX_SETTLED_INTERACTIONS_PER_SESSION,
          );
        }
      }
    }

    record.resolve(wireResolution);
    if (releasePhase) {
      releaseInteractionPhase(record.sessionKey);
      bumpDirty(record.sessionKey, null, true, true);
    }
    emitLifecycle({
      type: "interaction_resolved",
      sessionKey: record.sessionKey,
      interactionId: record.id,
    });
    return wireResolution;
  };

  const canToolsShareTurn = (
    parentTurnId: string | undefined,
    childTurnId: string | undefined,
  ): boolean =>
    parentTurnId === undefined ||
    childTurnId === undefined ||
    parentTurnId === childTurnId;

  const enqueueProvisionalChild = (
    session: InternalSessionState,
    parentCallId: string,
    childCallId: string,
  ) => {
    let waitSet = session.provisionalChildrenByParentCallId.get(parentCallId);
    if (!waitSet) {
      waitSet = new Set();
      session.provisionalChildrenByParentCallId.set(parentCallId, waitSet);
    }
    waitSet.add(childCallId);
  };

  const removeProvisionalWait = (
    session: InternalSessionState,
    parentCallId: string | undefined,
    childCallId: string,
  ) => {
    if (!parentCallId) return;
    const waitSet = session.provisionalChildrenByParentCallId.get(parentCallId);
    if (!waitSet) return;
    waitSet.delete(childCallId);
    if (waitSet.size === 0) {
      session.provisionalChildrenByParentCallId.delete(parentCallId);
    }
  };

  const promoteDetachedToolToTopLevel = (
    session: InternalSessionState,
    childRecord: MutableToolRecord,
  ) => {
    if (session.topLevelToolItemByCallId.has(childRecord.toolCallId)) return;
    const item: InternalTranscriptItem = {
      kind: "tool",
      id: childRecord.id,
      record: childRecord,
    };
    session.items.push(item);
    session.itemById.set(item.id, item);
    session.topLevelToolItemByCallId.set(childRecord.toolCallId, item);
    invalidateSessionItems(session);
  };

  const tryAdoptToolParent = (
    session: InternalSessionState,
    childRecord: MutableToolRecord,
  ): MutableToolRecord | null => {
    if (!childRecord.parentCallId || childRecord.parentRecord !== null) {
      return null;
    }
    const parentRecord = session.toolsByCallId.get(childRecord.parentCallId);
    if (!parentRecord) {
      enqueueProvisionalChild(
        session,
        childRecord.parentCallId,
        childRecord.toolCallId,
      );
      return null;
    }
    removeProvisionalWait(
      session,
      childRecord.parentCallId,
      childRecord.toolCallId,
    );
    if (!parentRecord.attachSubCall(childRecord)) {
      return null;
    }
    const topItem = session.topLevelToolItemByCallId.get(
      childRecord.toolCallId,
    );
    if (topItem) {
      session.topLevelToolItemByCallId.delete(childRecord.toolCallId);
      session.itemById.delete(topItem.id);
      const idx = session.items.indexOf(topItem);
      if (idx !== -1) {
        session.items.splice(idx, 1);
        invalidateSessionItems(session);
      }
    }
    return parentRecord;
  };

  const adoptProvisionalChildren = (
    session: InternalSessionState,
    parentRecord: MutableToolRecord,
  ) => {
    const waiting = session.provisionalChildrenByParentCallId.get(
      parentRecord.toolCallId,
    );
    if (!waiting || waiting.size === 0) return;
    session.provisionalChildrenByParentCallId.delete(parentRecord.toolCallId);

    for (const childCallId of waiting) {
      const childRecord = session.toolsByCallId.get(childCallId);
      if (!childRecord) continue;
      tryAdoptToolParent(session, childRecord);
    }
  };

  const reconcileToolTurnLinks = (
    session: InternalSessionState,
    record: MutableToolRecord,
  ) => {
    if (
      record.parentRecord &&
      !canToolsShareTurn(record.parentRecord.turnId, record.turnId)
    ) {
      let oldRoot = record.parentRecord;
      while (oldRoot.parentRecord) oldRoot = oldRoot.parentRecord;
      record.parentRecord.detachSubCall(record.toolCallId);
      promoteDetachedToolToTopLevel(session, record);
      bumpDirty(session.sessionKey, oldRoot.id, false);
    }
    for (const child of [...record.subCalls]) {
      if (!canToolsShareTurn(record.turnId, child.turnId)) {
        record.detachSubCall(child.toolCallId);
        promoteDetachedToolToTopLevel(session, child);
        bumpDirty(session.sessionKey, child.id, false);
      }
    }
  };

  const resolveProducerSegmentId = (
    session: InternalSessionState,
    turnId: string,
    rawClosingId: string,
  ): string => {
    if (session.segmentsByTurn.get(turnId)?.has(rawClosingId)) {
      return rawClosingId;
    }
    const byItemId = session.itemById.get(rawClosingId);
    if (
      byItemId &&
      byItemId.kind === "message" &&
      byItemId.turnId === turnId &&
      byItemId.segmentId !== undefined
    ) {
      return byItemId.segmentId;
    }
    return rawClosingId;
  };

  const store: SessionStore = {
    get isDestroyed() {
      return destroyed;
    },
    get mutationSeq() {
      return mutationSeq;
    },
    get connectionPhase() {
      return connectionPhase;
    },
    get activeSessionKey() {
      return activeSessionKey;
    },
    getSnapshot: getStoreSnapshot,
    getHeaderSnapshot: getStoreHeaderSnapshot,
    getSessionSummaries,
    getSessionMeta,
    getSessionSnapshot(sessionKey, pinnedTurnId) {
      const session = sessions.get(sessionKey);
      return session ? snapshotSession(session, pinnedTurnId) : null;
    },
    findSessionKeyByRemoteId(remoteSessionId) {
      for (const session of sessions.values()) {
        if (session.remoteSessionId === remoteSessionId) {
          return session.sessionKey;
        }
      }
      return null;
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
        dirtyItems: new Set(),
        hasPendingFlush: false,
        sessionChromeDirty: false,
        refreshRetainedItems: false,
        cancelScheduled: null,
        detached: false,
      };
      views.add(subscription);
      sink.onHydrate(
        resolveViewSession(subscription.scope),
        getStoreHeaderSnapshot(),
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
          subscription.hasPendingFlush = false;
          subscription.sessionChromeDirty = false;
          subscription.refreshRetainedItems = false;
          subscription.scope = { ...nextScope };
          sink.onHydrate(
            resolveViewSession(subscription.scope),
            getStoreHeaderSnapshot(),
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
      bumpDirty(null, null, true);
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
        reservedSlots -= 1;
      };
    },
    createSession(params) {
      requireAlive();
      if (sessions.size + reservedSlots >= maxSessions) {
        throw new SessionError(
          "SESSION_LIMIT_REACHED",
          `Maximum ${maxSessions} loaded sessions reached`,
        );
      }
      const sessionKey =
        options.singleSessionKey ?? `sk_${nextIncarnationId++}`;
      const configOptions = params.configOptions
        ? clampCollection(
            params.configOptions,
            sessionKey,
            "configOptions",
            clampConfigOption,
          )
        : [];
      const commands = params.commands
        ? clampCollection(
            params.commands,
            sessionKey,
            "commands",
            clampCommandDescriptor,
          )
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
        totalRetainedItemCount: 0,
        retainedChars: 0,
        turnItemCounts: new Map(),
        sessionMutationSeq: 0,
        pinnedSnapshotCache: new Map(),
        itemById: new Map(),
        segmentsByTurn: new Map(),
        toolsByCallId: new Map(),
        topLevelToolItemByCallId: new Map(),
        provisionalChildrenByParentCallId: new Map(),
        registrationOutcomes: new Map(),
        lastStreamMessageIds: { user: null, assistant: null, thought: null },
        notices: [],
        cachedNoticesArray: [],
        settledInteractions: [],
        cachedSettledInteractions: [],
        cachedPendingInteractions: [],
        configOptions,
        commands,
        turns: new Map(),
        cachedTurnsArray: [],
        canSteer: false,
        truncatedTurnOutputs: new Map(),
        cachedTruncatedRecord: undefined,
        cachedItemsArray: [],
        cachedSnapshot: null,
        usage: undefined,
        contextOccupancy: undefined,
        lastSelectedOrder: selectionClock++,
      };
      sessions.set(sessionKey, session);
      invalidateSummaries();
      composerHook?.ensureSession(sessionKey);
      if (params.select !== false || activeSessionKey === null) {
        activeSessionKey = sessionKey;
        session.lastSelectedOrder = selectionClock++;
        emitLifecycle({ type: "session_selected", sessionKey });
      }
      bumpDirty(null, null, true);
      return sessionKey;
    },
    rebindRemoteSessionId(sessionKey, nextRemoteSessionId) {
      const session = requireSession(sessionKey);
      if (session.remoteSessionId === nextRemoteSessionId) return;
      session.remoteSessionId = nextRemoteSessionId;
      invalidateSummaries();
      bumpDirty(sessionKey, null, true, true);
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
            false,
          );
        }
      }
      composerHook?.deleteSession(sessionKey);
      sessions.delete(sessionKey);
      invalidateSummaries();
      if (activeSessionKey === sessionKey) {
        const nextActiveKey =
          [...sessions.values()].sort(
            (a, b) => b.lastSelectedOrder - a.lastSelectedOrder,
          )[0]?.sessionKey ?? null;
        activeSessionKey = nextActiveKey;
        emitLifecycle({ type: "session_selected", sessionKey: nextActiveKey });
      }
      bumpDirty(null, null, true);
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
      bumpDirty(null, null, true);
      emitLifecycle({ type: "session_selected", sessionKey });
    },
    setSessionPhase(sessionKey, phase) {
      const session = requireSession(sessionKey);
      if (session.phase === phase) return;
      updateSessionPhase(session, phase);
      bumpDirty(sessionKey, null, true, true);
    },
    setSessionTitle(sessionKey, title) {
      const session = requireSession(sessionKey);
      const nextTitle = title?.trim() ? title.trim() : undefined;
      if (session.title === nextTitle) return;
      session.title = nextTitle;
      invalidateSummaries();
      bumpDirty(sessionKey, null, true, true);
    },
    setSessionCanSteer(sessionKey, canSteer) {
      const session = requireSession(sessionKey);
      const next = Boolean(canSteer);
      if (session.canSteer === next) return;
      session.canSteer = next;
      bumpDirty(sessionKey, null, true);
    },
    setTruncatedTurnOutput(sessionKey, turnId, info) {
      const session = requireSession(sessionKey);
      if (info === null) {
        if (!session.truncatedTurnOutputs.delete(turnId)) return;
      } else {
        const prev = session.truncatedTurnOutputs.get(turnId);
        if (
          prev &&
          prev.loadedChars === info.loadedChars &&
          prev.nextByteOffset === info.nextByteOffset &&
          prev.totalBytes === info.totalBytes &&
          prev.totalChars === info.totalChars
        ) {
          return;
        }
        session.truncatedTurnOutputs.set(turnId, { ...info });
      }
      bumpDirty(sessionKey, null, false);
    },
    setCancellingFence(sessionKey, count) {
      const session = requireSession(sessionKey);
      const next = Math.max(0, count);
      if (session.cancellingFenceCount === next) return;
      session.cancellingFenceCount = next;
      bumpDirty(sessionKey, null, true);
    },
    setConfigOptions(sessionKey, optionsList) {
      const session = requireSession(sessionKey);
      if (
        optionsList.length <= maxCollectionItems &&
        sameConfigOptions(session.configOptions, optionsList)
      ) {
        return;
      }
      const next = clampCollection(
        optionsList,
        sessionKey,
        "configOptions",
        clampConfigOption,
      );
      if (sameConfigOptions(session.configOptions, next)) return;
      session.configOptions = next;
      bumpDirty(sessionKey, null, true);
    },
    setCommands(sessionKey, commandList) {
      const session = requireSession(sessionKey);
      if (
        commandList.length <= maxCollectionItems &&
        sameCommands(session.commands, commandList)
      ) {
        return;
      }
      const next = clampCollection(
        commandList,
        sessionKey,
        "commands",
        clampCommandDescriptor,
      );
      if (sameCommands(session.commands, next)) return;
      session.commands = next;
      bumpDirty(sessionKey, null, true);
    },
    setSessionTelemetry(sessionKey, telemetry) {
      const session = requireSession(sessionKey);
      let changed = false;
      if (
        telemetry.usage !== undefined &&
        !sameTokenUsage(session.usage, telemetry.usage)
      ) {
        session.usage = telemetry.usage;
        changed = true;
      }
      if (
        telemetry.contextOccupancy !== undefined &&
        !sameContextOccupancy(
          session.contextOccupancy,
          telemetry.contextOccupancy,
        )
      ) {
        session.contextOccupancy = telemetry.contextOccupancy;
        changed = true;
      }
      if (!changed) return;
      bumpDirty(sessionKey, null, true);
    },
    beginTurn(params) {
      const session = requireSession(params.sessionKey);
      const turnId = params.turnId ?? `turn_${nextTurnSeq++}`;
      session.activeTurnId = turnId;
      resetStreamMessageIds(session);
      session.turns.set(turnId, {
        turnId,
        status: "running",
        ...(params.startedAt !== undefined
          ? { startedAt: params.startedAt }
          : {}),
      });
      session.cachedTurnsArray = null;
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
        bumpDirty(session.sessionKey, userMessageId, false);
      }
      updateSessionPhase(session, "running");
      enforceRetentionLimits(session);
      bumpDirty(session.sessionKey, null, true, true);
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
      if (params.role !== "user") {
        markTurnFirstToken(session, turnId, params.timestampMs);
      }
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
        resetStreamMessageIds(session);
        session.lastStreamMessageIds[params.role] = id;
        enforceRetentionLimits(session);
        bumpDirty(session.sessionKey, id, false);
        return id;
      }

      const previousDropped = existingItem.buffer.droppedChars;
      const previousLen = existingItem.buffer.length;
      existingItem.buffer.append(params.delta);
      session.retainedChars = Math.max(
        0,
        session.retainedChars + (existingItem.buffer.length - previousLen),
      );
      if (existingItem.buffer.droppedChars > previousDropped) {
        existingItem.contentRevision += 1;
      }
      existingItem.streaming = true;
      existingItem.cachedSnapshot = null;
      if (session.retainedChars > maxCharsPerSession) {
        enforceRetentionLimits(session);
      }
      bumpDirty(session.sessionKey, existingItem.id, false);
      return existingItem.id;
    },
    upsertMessageSegment(params) {
      const session = requireSession(params.sessionKey);
      markTurnFirstToken(session, params.turnId, params.timestampMs);
      const existing = session.segmentsByTurn
        .get(params.turnId)
        ?.get(params.segmentId);
      const itemId = existing
        ? existing.id
        : segmentItemId(params.turnId, params.segmentId);
      const nextStreaming = params.streaming ?? true;

      if (params.isClosing && params.role === "assistant") {
        const curTurn = session.turns.get(params.turnId);
        if (curTurn && curTurn.closingSegmentId !== params.segmentId) {
          session.turns.set(params.turnId, {
            ...curTurn,
            closingSegmentId: params.segmentId,
          });
          session.cachedTurnsArray = null;
        }
      }

      if (existing && existing.kind === "message") {
        const roleChanged = existing.role !== params.role;
        if (roleChanged) {
          if (session.lastStreamMessageIds[existing.role] === itemId) {
            session.lastStreamMessageIds[existing.role] = null;
          }
          existing.role = params.role;
          invalidateSessionItems(session);
          const curTurn = session.turns.get(params.turnId);
          if (
            params.role !== "assistant" &&
            (curTurn?.closingSegmentId === params.segmentId ||
              curTurn?.closingSegmentId === itemId)
          ) {
            const { closingSegmentId: _removed, ...rest } = curTurn;
            session.turns.set(params.turnId, rest);
            session.cachedTurnsArray = null;
          }
        }
        if (params.mode === "replace") {
          if (params.text.length === 0 && !nextStreaming) {
            const idx = session.items.indexOf(existing);
            if (idx >= 0) removeItemAt(session, idx, false);
            return null;
          }
          if (existing.buffer.toString() !== params.text) {
            const prevLen = existing.buffer.length;
            existing.buffer.replace(params.text);
            session.retainedChars = Math.max(
              0,
              session.retainedChars + (existing.buffer.length - prevLen),
            );
            existing.contentRevision += 1;
          }
        } else if (params.text.length > 0) {
          const prevDropped = existing.buffer.droppedChars;
          const prevLen = existing.buffer.length;
          existing.buffer.append(params.text);
          session.retainedChars = Math.max(
            0,
            session.retainedChars + (existing.buffer.length - prevLen),
          );
          if (existing.buffer.droppedChars > prevDropped) {
            existing.contentRevision += 1;
          }
          if (session.retainedChars > maxCharsPerSession) {
            enforceRetentionLimits(session);
          }
        }
        existing.streaming = nextStreaming;
        existing.cachedSnapshot = null;
        if (nextStreaming) {
          session.lastStreamMessageIds[params.role] = itemId;
        } else if (session.lastStreamMessageIds[params.role] === itemId) {
          session.lastStreamMessageIds[params.role] = null;
        }
        if (params.mode === "replace") {
          enforceRetentionLimits(session);
        }
        bumpDirty(session.sessionKey, itemId, roleChanged);
        return itemId;
      }

      if (params.text.length === 0 && !nextStreaming) {
        return null;
      }
      const buffer = createTailBuffer({ maxRetainedChars: maxItemChars });
      if (params.mode === "replace") {
        buffer.replace(params.text);
      } else if (params.text.length > 0) {
        buffer.append(params.text);
      }
      insertMessageItem(
        session,
        itemId,
        params.role,
        params.turnId,
        buffer,
        nextStreaming,
        [],
        params.insertBeforeItemId,
        params.segmentId,
      );
      if (nextStreaming) {
        resetStreamMessageIds(session);
        session.lastStreamMessageIds[params.role] = itemId;
      }
      enforceRetentionLimits(session);
      bumpDirty(session.sessionKey, itemId, false);
      return itemId;
    },
    updateTurnMetadata(params) {
      const session = requireSession(params.sessionKey);
      const existing = session.turns.get(params.turnId);
      if (!existing) return;
      const validStart =
        params.startedAt !== undefined && Number.isFinite(params.startedAt)
          ? params.startedAt
          : existing.startedAt;
      const validEnd =
        params.completedAt !== undefined &&
        Number.isFinite(params.completedAt) &&
        validStart !== undefined &&
        params.completedAt >= validStart
          ? params.completedAt
          : existing.completedAt;
      const nextClosing =
        params.closingSegmentId !== undefined
          ? resolveProducerSegmentId(
              session,
              params.turnId,
              params.closingSegmentId,
            )
          : existing.closingSegmentId;
      const nextStopReason = params.stopReason ?? existing.stopReason;
      const nextDiagnostic = params.diagnostic ?? existing.diagnostic;
      const nextUncertain =
        params.deliveryUncertain ?? existing.deliveryUncertain;

      if (
        validStart === existing.startedAt &&
        validEnd === existing.completedAt &&
        nextClosing === existing.closingSegmentId &&
        nextStopReason === existing.stopReason &&
        nextDiagnostic === existing.diagnostic &&
        nextUncertain === existing.deliveryUncertain
      ) {
        return;
      }
      session.turns.set(params.turnId, {
        ...existing,
        ...(validStart !== undefined ? { startedAt: validStart } : {}),
        ...(validEnd !== undefined ? { completedAt: validEnd } : {}),
        ...(nextClosing !== undefined ? { closingSegmentId: nextClosing } : {}),
        ...(nextStopReason !== undefined ? { stopReason: nextStopReason } : {}),
        ...(nextDiagnostic !== undefined ? { diagnostic: nextDiagnostic } : {}),
        ...(nextUncertain !== undefined
          ? { deliveryUncertain: nextUncertain }
          : {}),
      });
      session.cachedTurnsArray = null;
      bumpDirty(session.sessionKey, null, true);
    },
    replaceTurnUserText(params) {
      return (
        store.replaceMessageText({
          sessionKey: params.sessionKey,
          role: "user",
          turnId: params.turnId,
          text: params.text,
          streaming: false,
        }) ?? `msg_${nextItemId}`
      );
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
    appendTurnAssistantSlice(params) {
      const session = requireSession(params.sessionKey);
      let foundItem: Extract<
        InternalTranscriptItem,
        { kind: "message" }
      > | null = null;
      for (let i = session.items.length - 1; i >= 0; i -= 1) {
        const item = session.items[i]!;
        if (
          item.kind === "message" &&
          item.role === "assistant" &&
          item.turnId === params.turnId
        ) {
          foundItem = item;
          break;
        }
      }
      if (!foundItem) {
        const id = `msg_${nextItemId++}`;
        const buffer = createTailBuffer({ maxRetainedChars: maxItemChars });
        buffer.append(params.slice);
        const streaming = params.streaming ?? false;
        insertMessageItem(
          session,
          id,
          "assistant",
          params.turnId,
          buffer,
          streaming,
        );
        if (streaming) session.lastStreamMessageIds.assistant = id;
        enforceRetentionLimits(session);
        bumpDirty(session.sessionKey, id, false);
        return id;
      }
      const prevDropped = foundItem.buffer.droppedChars;
      const prevLen = foundItem.buffer.length;
      foundItem.buffer.append(params.slice);
      session.retainedChars = Math.max(
        0,
        session.retainedChars + (foundItem.buffer.length - prevLen),
      );
      if (foundItem.buffer.droppedChars > prevDropped) {
        foundItem.contentRevision += 1;
      }
      if (params.streaming !== undefined) {
        foundItem.streaming = params.streaming;
      }
      foundItem.cachedSnapshot = null;
      if (session.retainedChars > maxCharsPerSession) {
        enforceRetentionLimits(session);
      }
      bumpDirty(session.sessionKey, foundItem.id, false);
      return foundItem.id;
    },
    readTurnAssistantText(sessionKey, turnId) {
      const session = sessions.get(sessionKey);
      if (!session) return undefined;
      for (let i = session.items.length - 1; i >= 0; i -= 1) {
        const item = session.items[i]!;
        if (
          item.kind === "message" &&
          item.role === "assistant" &&
          item.turnId === turnId
        ) {
          return item.buffer.toString();
        }
      }
      return undefined;
    },
    readMessageSegmentText(sessionKey, turnId, segmentId) {
      return sessions
        .get(sessionKey)
        ?.segmentsByTurn.get(turnId)
        ?.get(segmentId)
        ?.buffer.toString();
    },
    removeMessageSegment(sessionKey, turnId, segmentId) {
      const session = requireSession(sessionKey);
      const target = session.segmentsByTurn.get(turnId)?.get(segmentId);
      if (!target) return false;
      const idx = session.items.indexOf(target);
      if (idx < 0) return false;
      removeItemAt(session, idx, false);
      return true;
    },
    hasRetainedTurn(sessionKey, turnId) {
      const session = sessions.get(sessionKey);
      return Boolean(
        session &&
        (session.turns.has(turnId) ||
          (session.turnItemCounts.get(turnId) ?? 0) > 0),
      );
    },
    replaceMessageText(params) {
      const session = requireSession(params.sessionKey);
      const turnId = params.turnId ?? session.activeTurnId ?? undefined;
      let foundItem: Extract<
        InternalTranscriptItem,
        { kind: "message" }
      > | null = null;

      if (params.messageId !== undefined) {
        const direct = session.itemById.get(params.messageId);
        if (direct && direct.kind === "message") foundItem = direct;
      }
      if (!foundItem && session.lastStreamMessageIds[params.role] !== null) {
        const candidate = session.itemById.get(
          session.lastStreamMessageIds[params.role]!,
        );
        if (
          candidate &&
          candidate.kind === "message" &&
          candidate.role === params.role &&
          (turnId === undefined || candidate.turnId === turnId)
        ) {
          foundItem = candidate;
        }
      }
      if (!foundItem && turnId !== undefined) {
        for (let i = session.items.length - 1; i >= 0; i -= 1) {
          const item = session.items[i]!;
          if (
            item.kind === "message" &&
            item.role === params.role &&
            item.turnId === turnId
          ) {
            foundItem = item;
            break;
          }
        }
      }

      if (params.clearIfEmpty && params.text.length === 0) {
        if (foundItem) {
          const idx = session.items.indexOf(foundItem);
          if (idx >= 0) removeItemAt(session, idx, false);
        }
        return null;
      }

      if (!foundItem) {
        const id = params.messageId ?? `msg_${nextItemId++}`;
        const buffer = createTailBuffer({ maxRetainedChars: maxItemChars });
        buffer.replace(params.text);
        const streaming = params.streaming ?? false;
        insertMessageItem(session, id, params.role, turnId, buffer, streaming);
        if (streaming) session.lastStreamMessageIds[params.role] = id;
        enforceRetentionLimits(session);
        bumpDirty(session.sessionKey, id, false);
        return id;
      }

      const textChanged = foundItem.buffer.toString() !== params.text;
      const streamingChanged =
        params.streaming !== undefined &&
        foundItem.streaming !== params.streaming;
      if (!textChanged && !streamingChanged) {
        return foundItem.id;
      }
      if (textChanged) {
        const prevLen = foundItem.buffer.length;
        foundItem.buffer.replace(params.text);
        session.retainedChars = Math.max(
          0,
          session.retainedChars + (foundItem.buffer.length - prevLen),
        );
        foundItem.contentRevision += 1;
      }
      if (params.streaming !== undefined) {
        foundItem.streaming = params.streaming;
      }
      foundItem.cachedSnapshot = null;
      enforceRetentionLimits(session);
      bumpDirty(session.sessionKey, foundItem.id, false);
      return foundItem.id;
    },
    removeItem(sessionKey, itemId) {
      const session = requireSession(sessionKey);
      const target = session.itemById.get(itemId);
      if (!target) return false;
      const index = session.items.indexOf(target);
      if (index < 0) return false;
      removeItemAt(session, index, false);
      return true;
    },
    abortTurn({ sessionKey, turnId, userMessageId }) {
      const session = requireSession(sessionKey);
      if (userMessageId) {
        const target = session.itemById.get(userMessageId);
        if (target) {
          const index = session.items.indexOf(target);
          if (index >= 0) removeItemAt(session, index, false);
        }
      }
      retireTurnRecord(session, turnId);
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
      bumpDirty(sessionKey, null, true, true);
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
            false,
          );
        }
      }
      session.items = [];
      session.totalRetainedItemCount = 0;
      session.retainedChars = 0;
      session.turnItemCounts.clear();
      session.pinnedSnapshotCache.clear();
      session.itemById.clear();
      session.segmentsByTurn.clear();
      session.toolsByCallId.clear();
      session.topLevelToolItemByCallId.clear();
      session.provisionalChildrenByParentCallId.clear();
      session.registrationOutcomes.clear();
      session.notices = [];
      session.cachedNoticesArray = [];
      session.settledInteractions = [];
      session.cachedSettledInteractions = [];
      session.cachedPendingInteractions = [];
      session.turns.clear();
      session.cachedTurnsArray = [];
      session.truncatedTurnOutputs.clear();
      session.cachedTruncatedRecord = undefined;
      session.cachedItemsArray = [];
      session.cachedSnapshot = null;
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
      bumpDirty(sessionKey, null, true, true);
    },
    upsertToolCall(sessionKey, update) {
      const session = requireSession(sessionKey);
      const existingTool = session.toolsByCallId.get(update.toolCallId);
      const turnId =
        update.turnId ??
        (existingTool ? existingTool.turnId : undefined) ??
        session.activeTurnId ??
        undefined;
      markTurnFirstToken(session, turnId, update.startedAt);
      const normalizedUpdate: SessionToolUpdateInput =
        turnId !== undefined ? { ...update, turnId } : update;
      if (existingTool) {
        const hadParent = existingTool.parentCallId;
        const prevOwnChars = existingTool.ownRetainedChars;
        const prevTurnId = existingTool.turnId;
        existingTool.applyUpdate(normalizedUpdate);
        session.retainedChars = Math.max(
          0,
          session.retainedChars +
            (existingTool.ownRetainedChars - prevOwnChars),
        );
        if (existingTool.turnId !== prevTurnId) {
          decrementTurnItemCount(session, prevTurnId);
          incrementTurnItemCount(session, existingTool.turnId);
          pruneOrphanTurnRecord(session, prevTurnId);
          reconcileToolTurnLinks(session, existingTool);
          adoptProvisionalChildren(session, existingTool);
        }
        if (
          !hadParent &&
          existingTool.parentCallId &&
          existingTool.parentRecord === null
        ) {
          const adoptedParent = tryAdoptToolParent(session, existingTool);
          if (adoptedParent) {
            if (session.retainedChars > maxCharsPerSession) {
              enforceRetentionLimits(session);
            }
            let root = adoptedParent;
            while (root.parentRecord) root = root.parentRecord;
            bumpDirty(session.sessionKey, root.id, false);
            return existingTool.id;
          }
        }
        if (session.retainedChars > maxCharsPerSession) {
          enforceRetentionLimits(session);
        }
        let root = existingTool;
        while (root.parentRecord) root = root.parentRecord;
        bumpDirty(session.sessionKey, root.id, false);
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
      session.toolsByCallId.set(update.toolCallId, record);
      session.totalRetainedItemCount += 1;
      session.retainedChars += record.ownRetainedChars;
      incrementTurnItemCount(session, record.turnId);

      const adoptedParent = tryAdoptToolParent(session, record);
      if (!adoptedParent) {
        const item: InternalTranscriptItem = { kind: "tool", id, record };
        session.items.push(item);
        session.itemById.set(id, item);
        session.topLevelToolItemByCallId.set(update.toolCallId, item);
      }

      // If any provisional children arrived earlier waiting for `update.toolCallId`, adopt them now!
      adoptProvisionalChildren(session, record);

      enforceRetentionLimits(session);
      let rootRecord = record;
      while (rootRecord.parentRecord) rootRecord = rootRecord.parentRecord;
      bumpDirty(session.sessionKey, rootRecord.id, false);
      return id;
    },
    updatePlan(sessionKey, rawEntries, turnId) {
      const session = requireSession(sessionKey);
      const entries = [
        ...clampCollection(
          rawEntries,
          sessionKey,
          "planEntries",
          clampPlanEntry,
        ),
      ];
      const nextPlanChars = sumPlanEntriesChars(entries);
      const resolvedTurnId = turnId ?? session.activeTurnId ?? undefined;
      for (let i = session.items.length - 1; i >= 0; i -= 1) {
        const item = session.items[i]!;
        if (item.kind === "plan" && item.turnId === resolvedTurnId) {
          const prevPlanChars = sumPlanEntriesChars(item.entries);
          item.entries = entries;
          session.retainedChars = Math.max(
            0,
            session.retainedChars + (nextPlanChars - prevPlanChars),
          );
          item.cachedSnapshot = null;
          enforceRetentionLimits(session);
          bumpDirty(session.sessionKey, item.id, false);
          return item.id;
        }
      }
      const id = `plan_${nextItemId++}`;
      const item: InternalTranscriptItem = {
        kind: "plan",
        id,
        turnId: resolvedTurnId,
        entries,
        cachedSnapshot: null,
      };
      session.items.push(item);
      session.itemById.set(id, item);
      session.totalRetainedItemCount += 1;
      session.retainedChars += nextPlanChars;
      incrementTurnItemCount(session, resolvedTurnId);
      enforceRetentionLimits(session);
      bumpDirty(session.sessionKey, id, false);
      return id;
    },
    addNotice(sessionKey, notice) {
      const session = requireSession(sessionKey);
      const id = `notice_${nextItemId++}`;
      let resolvedNotice = notice;
      if (notice.turnId !== undefined) {
        resetStreamMessageIds(session);
        if (notice.afterItemId === undefined) {
          let anchorId: string | null = null;
          for (let i = session.items.length - 1; i >= 0; i -= 1) {
            const candidate = session.items[i]!;
            const candidateTurnId =
              candidate.kind === "tool"
                ? candidate.record.turnId
                : candidate.turnId;
            if (candidateTurnId === notice.turnId) {
              anchorId = candidate.id;
              break;
            }
          }
          resolvedNotice = { ...notice, afterItemId: anchorId };
        }
      }
      appendBoundedNotice(
        session.notices,
        id,
        resolvedNotice,
        maxNoticesPerSession,
      );
      bumpDirty(session.sessionKey, null, true);
      return id;
    },
    recordGap(sessionKey, omittedEvents) {
      const session = requireSession(sessionKey);
      if (omittedEvents <= 0) return;
      session.historyGap = true;
      session.gap.omittedEvents += omittedEvents;
      bumpDirty(session.sessionKey, session.gap.id, false);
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
          item.cachedSnapshot = null;
          bumpDirty(session.sessionKey, item.id, false);
        }
      }
      resetStreamMessageIds(session);
      if (session.activeTurnId === params.turnId) {
        session.activeTurnId = null;
      }
      const priorTurn = session.turns.get(params.turnId);
      const validStartedAt =
        params.startedAt !== undefined && Number.isFinite(params.startedAt)
          ? params.startedAt
          : priorTurn?.startedAt;
      const validCompletedAt =
        params.completedAt !== undefined &&
        Number.isFinite(params.completedAt) &&
        (validStartedAt === undefined || params.completedAt >= validStartedAt)
          ? params.completedAt
          : priorTurn?.completedAt;
      const resolvedClosingId =
        params.closingSegmentId !== undefined
          ? resolveProducerSegmentId(
              session,
              params.turnId,
              params.closingSegmentId,
            )
          : priorTurn?.closingSegmentId;
      const resolvedUncertain =
        params.deliveryUncertain ?? priorTurn?.deliveryUncertain;
      session.turns.set(params.turnId, {
        turnId: params.turnId,
        status: params.status,
        ...(validStartedAt !== undefined ? { startedAt: validStartedAt } : {}),
        ...(priorTurn?.firstTokenAt !== undefined
          ? { firstTokenAt: priorTurn.firstTokenAt }
          : {}),
        ...(validCompletedAt !== undefined
          ? { completedAt: validCompletedAt }
          : {}),
        ...(params.usage !== undefined
          ? { usage: params.usage }
          : priorTurn?.usage !== undefined
            ? { usage: priorTurn.usage }
            : {}),
        ...(params.stopReason !== undefined
          ? { stopReason: params.stopReason }
          : priorTurn?.stopReason !== undefined
            ? { stopReason: priorTurn.stopReason }
            : {}),
        ...(params.diagnostic !== undefined
          ? { diagnostic: params.diagnostic }
          : priorTurn?.diagnostic !== undefined
            ? { diagnostic: priorTurn.diagnostic }
            : {}),
        ...(resolvedUncertain !== undefined
          ? { deliveryUncertain: resolvedUncertain }
          : {}),
        ...(resolvedClosingId !== undefined
          ? { closingSegmentId: resolvedClosingId }
          : {}),
      });
      session.cachedTurnsArray = null;
      if (params.usage?.scope === "session") {
        session.usage = params.usage;
      }
      pruneExcessTurns(session);
      updateSessionPhase(
        session,
        params.nextSessionPhase ??
          (params.status === "failed" ? "error" : "idle"),
      );
      enforceRetentionLimits(session);
      bumpDirty(session.sessionKey, null, true, true);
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
          registrationId: existing.interaction.registrationId!,
          resolution: existing.promise,
        };
      }
      const registrationId = `ireg_${nextInteractionRegistrationSeq++}`;
      const turnId = rawInteraction.turnId ?? session.activeTurnId ?? undefined;
      const interaction = {
        ...rawInteraction,
        id: interactionId,
        registrationId,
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
          registrationId,
          resolution: Promise.resolve(
            createNeutralInteractionResolution(interaction),
          ),
        };
      }

      let resolve!: (resolution: InteractionResolution) => void;
      const promise = new Promise<InteractionResolution>((res) => {
        resolve = res;
      });
      const record: PendingInteractionRecord = {
        sessionKey,
        id: interactionId,
        interaction,
        timer: null,
        submitTimer: null,
        submitAttemptSeq: 0,
        resolve,
        promise,
      };
      interactions.set(key, record);
      invalidateSummaries();
      armInteractionTimer(key, record);
      if (session.phase === "running" || session.phase === "idle") {
        updateSessionPhase(session, "requires_action");
      }
      bumpDirty(sessionKey, null, true, true);
      emitLifecycle({ type: "interaction_added", sessionKey, interaction });
      return {
        accepted: true,
        interactionId,
        registrationId,
        resolution: promise,
      };
    },
    respondInteraction({
      sessionKey,
      interactionId,
      expectedTurnId,
      expectedRegistrationId,
      resolution,
    }) {
      requireSession(sessionKey);
      const key = interactionLookupKey(sessionKey, interactionId);
      const record = interactions.get(key);
      if (!record || record.sessionKey !== sessionKey) {
        throw new SessionError("STALE_INTERACTION", "Stale interaction");
      }
      if (
        expectedRegistrationId !== undefined &&
        record.interaction.registrationId !== expectedRegistrationId
      ) {
        throw new SessionError("STALE_INTERACTION", "Registration mismatch");
      }
      if (
        expectedTurnId !== undefined &&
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
      if (!options.onRespondInteraction) {
        const wireResolution = settleInteractionRecord(
          key,
          record,
          resolution,
          true,
          true,
        );
        if (wireResolution)
          options.onInteractionResolved?.(interactionId, wireResolution);
        return;
      }

      if (record.interaction.submitting) {
        return;
      }

      const wireResolution: InteractionResolution =
        record.interaction.type === "user_input" &&
        resolution.type === "user_input"
          ? {
              type: "user_input",
              answers: prepareUserInputSubmission(
                record.interaction.questions,
                resolution.answers,
              ),
            }
          : resolution;

      if (
        !record.interaction.holdIndefinitely &&
        record.interaction.pausedRemainingMs === undefined &&
        record.interaction.deadlineAtMs !== undefined
      ) {
        clearInteractionTimer(record);
        const remaining = Math.max(
          0,
          record.interaction.deadlineAtMs - Date.now(),
        );
        const { deadlineAtMs: _omittedDeadline, ...restTimer } =
          record.interaction;
        record.interaction = {
          ...restTimer,
          pausedRemainingMs: remaining,
        } as PendingInteraction;
      }

      clearInteractionSubmitTimer(record);
      const attemptSeq = ++record.submitAttemptSeq;
      const { submitError: _clearedErr, ...baseInteraction } =
        record.interaction;
      record.interaction = {
        ...baseInteraction,
        submitting: true,
      } as PendingInteraction;
      bumpDirty(sessionKey, null, false, true);

      const rawTimeoutMs =
        options.interactionSubmitTimeoutMs ??
        DEFAULT_INTERACTION_SUBMIT_TIMEOUT_MS;
      const timeoutMs = Number.isFinite(rawTimeoutMs)
        ? Math.min(MAX_SAFE_TIMEOUT_MS, Math.max(1, Math.floor(rawTimeoutMs)))
        : null;
      const failAttempt = (errorMessage: string) => {
        if (
          destroyed ||
          interactions.get(key) !== record ||
          record.submitAttemptSeq !== attemptSeq
        ) {
          return;
        }
        clearInteractionSubmitTimer(record);
        record.submitAttemptSeq += 1;
        record.interaction = {
          ...record.interaction,
          submitting: false,
          submitError: errorMessage,
        } as PendingInteraction;
        bumpDirty(sessionKey, null, false, true);
      };

      if (timeoutMs !== null) {
        record.submitTimer = setTimeout(() => {
          record.submitTimer = null;
          failAttempt(
            `Response timed out after ${Math.ceil(timeoutMs / 1000)}s. Please try again.`,
          );
        }, timeoutMs);
      }

      const respondHandler = options.onRespondInteraction;
      let invocation: Promise<InteractionResolution | void>;
      try {
        invocation = Promise.resolve(
          respondHandler({
            sessionKey,
            interactionId,
            interaction: record.interaction,
            resolution: wireResolution,
          }),
        );
      } catch (err: unknown) {
        invocation = Promise.reject(err);
      }
      void invocation
        .then((overrideResolution) => {
          if (
            destroyed ||
            interactions.get(key) !== record ||
            record.submitAttemptSeq !== attemptSeq
          ) {
            return;
          }
          clearInteractionSubmitTimer(record);
          const settledWire = settleInteractionRecord(
            key,
            record,
            overrideResolution ?? wireResolution,
            true,
            true,
          );
          if (settledWire) {
            options.onInteractionResolved?.(interactionId, settledWire);
          }
        })
        .catch((err: unknown) => {
          const message =
            err instanceof Error && err.message
              ? err.message
              : String(err || "Failed to submit response");
          failAttempt(message);
        });
    },
    pauseInteractionTimer(
      sessionKey,
      interactionId,
      nowMs = Date.now(),
      expectedRegistrationId,
    ) {
      requireSession(sessionKey);
      const key = interactionLookupKey(sessionKey, interactionId);
      const record = interactions.get(key);
      if (
        !record ||
        (expectedRegistrationId !== undefined &&
          record.interaction.registrationId !== expectedRegistrationId) ||
        record.interaction.submitting ||
        record.interaction.holdIndefinitely ||
        record.interaction.pausedRemainingMs !== undefined ||
        record.interaction.deadlineAtMs === undefined
      ) {
        return false;
      }
      clearInteractionTimer(record);
      const remaining = Math.max(0, record.interaction.deadlineAtMs - nowMs);
      const { deadlineAtMs: _omitted, ...rest } = record.interaction;
      record.interaction = {
        ...rest,
        pausedRemainingMs: remaining,
      } as PendingInteraction;
      bumpDirty(sessionKey, null, false);
      return true;
    },
    resumeInteractionTimer(
      sessionKey,
      interactionId,
      nowMs = Date.now(),
      expectedRegistrationId,
    ) {
      requireSession(sessionKey);
      const key = interactionLookupKey(sessionKey, interactionId);
      const record = interactions.get(key);
      if (
        !record ||
        (expectedRegistrationId !== undefined &&
          record.interaction.registrationId !== expectedRegistrationId) ||
        record.interaction.submitting ||
        record.interaction.holdIndefinitely ||
        record.interaction.pausedRemainingMs === undefined
      ) {
        return false;
      }
      const nextDeadline = nowMs + record.interaction.pausedRemainingMs;
      const { pausedRemainingMs: _omitted, ...rest } = record.interaction;
      record.interaction = {
        ...rest,
        deadlineAtMs: nextDeadline,
      } as PendingInteraction;
      armInteractionTimer(key, record);
      bumpDirty(sessionKey, null, false);
      return true;
    },
    holdInteractionTimer(sessionKey, interactionId, expectedRegistrationId) {
      requireSession(sessionKey);
      const key = interactionLookupKey(sessionKey, interactionId);
      const record = interactions.get(key);
      if (
        !record ||
        (expectedRegistrationId !== undefined &&
          record.interaction.registrationId !== expectedRegistrationId) ||
        record.interaction.submitting ||
        record.interaction.holdIndefinitely
      ) {
        return false;
      }
      clearInteractionTimer(record);
      const {
        deadlineAtMs: _d,
        pausedRemainingMs: _p,
        ...rest
      } = record.interaction;
      record.interaction = {
        ...rest,
        holdIndefinitely: true,
      } as PendingInteraction;
      bumpDirty(sessionKey, null, false);
      return true;
    },
    getInteractionState(sessionKey, interactionId, registrationId) {
      const key = interactionLookupKey(sessionKey, interactionId);
      const record = interactions.get(key);
      if (
        record &&
        (registrationId === undefined ||
          record.interaction.registrationId === registrationId)
      ) {
        return "pending";
      }
      const session = sessions.get(sessionKey);
      if (!session) return "missing";
      if (registrationId !== undefined) {
        const outcome = session.registrationOutcomes.get(registrationId);
        if (outcome === "expired") return "expired";
        return outcome !== undefined ? "settled" : "missing";
      }
      for (let i = session.settledInteractions.length - 1; i >= 0; i -= 1) {
        const settled = session.settledInteractions[i]!;
        if (settled.interactionId === interactionId) {
          return settled.outcome === "expired" ? "expired" : "settled";
        }
      }
      return "missing";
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
            true,
          );
          return true;
        }
      }
      return false;
    },
    settleExternalInteraction(params) {
      for (const [key, record] of [...interactions.entries()]) {
        if (
          record.id !== params.interactionId ||
          (params.sessionKey !== undefined &&
            record.sessionKey !== params.sessionKey)
        ) {
          continue;
        }
        if (params.resolution) {
          return (
            settleInteractionRecord(
              key,
              record,
              params.resolution,
              true,
              true,
            ) !== undefined
          );
        }
        return (
          settleInteractionRecord(
            key,
            record,
            createNeutralInteractionResolution(record.interaction),
            true,
            true,
            {
              outcome: params.outcome ?? "cancelled",
              ...(params.selectedOption !== undefined
                ? { selectedOption: params.selectedOption }
                : {}),
            },
          ) !== undefined
        );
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
            false,
          );
          revoked = true;
        }
      }
      return revoked;
    },
    revokeSessionInteractions(sessionKey) {
      let count = 0;
      for (const [key, record] of [...interactions.entries()]) {
        if (record.sessionKey === sessionKey) {
          settleInteractionRecord(
            key,
            record,
            createNeutralInteractionResolution(record.interaction),
            true,
            false,
          );
          count += 1;
        }
      }
      return count;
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
        clearInteractionTimer(record);
        clearInteractionSubmitTimer(record);
        record.resolve(createNeutralInteractionResolution(record.interaction));
      }
      interactions.clear();
      composerHook?.destroy();
      sessions.clear();
      invalidateSummaries();
      activeSessionKey = null;
      connectionPhase = "destroyed";
      emitLifecycle({ type: "phase_changed", connectionPhase: "destroyed" });
      lifecycleListeners.clear();
    },
  };

  return { store, composerHook, requireSession };
}
