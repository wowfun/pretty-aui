import { DEFAULT_MAX_ITEM_CHARS, sliceSurrogateTail } from "./buffer.js";
import type { ComposerAttachment, SessionKey } from "./composer.js";
import { createStoreInternal } from "./transcript-state.js";
import {
  type InteractionOutcome,
  type InteractionResolution,
  type PendingInteraction,
  type PermissionOptionItem,
  type UserInputQuestionItem,
} from "./interaction.js";
import type { FrameScheduler } from "./scheduler.js";
import type {
  AttachedViewHandle,
  ExternalInteractionSettlementInput,
  OnRespondInteractionHandler,
  PendingInteractionInput,
  PlanEntryItem,
  SessionCommandDescriptor,
  SessionNoticeInput,
  SessionPhase,
  SessionSnapshot,
  TruncatedTurnOutputInfo,
  ViewScope,
} from "./store.js";
import type {
  SessionToolUpdateInput,
  ToolPresentation,
  ToolStatus,
} from "./tools.js";

const MAX_RETAINED_ADAPTER_TURN_BODIES = 32;
const sharedUtf8Encoder = new TextEncoder();

function encodedUtf8Bytes(text: string): number {
  return text.length === 0 ? 0 : sharedUtf8Encoder.encode(text).byteLength;
}

export type CardSessionSnapshot = Pick<
  SessionSnapshot,
  | "sessionKey"
  | "phase"
  | "items"
  | "notices"
  | "pendingInteractions"
  | "turns"
  | "truncatedTurnOutputs"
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
    expectedRegistrationId?: string;
    resolution: InteractionResolution;
  }): void;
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
}

export interface HarnessStoreSink {
  beginTurn(params: {
    sessionKey: SessionKey;
    turnId?: string;
    userText?: string;
    attachments?: readonly ComposerAttachment[];
    startedAt?: number;
  }): { turnId: string; userMessageId: string | null };
  appendMessageDelta(params: {
    sessionKey: SessionKey;
    role: "assistant" | "thought";
    delta: string;
    turnId?: string;
  }): string;
  upsertMessageSegment?(params: {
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
  updateTurnMetadata?(params: {
    sessionKey: SessionKey;
    turnId: string;
    startedAt?: number;
    completedAt?: number;
    stopReason?: string;
    diagnostic?: string;
    deliveryUncertain?: boolean;
    closingSegmentId?: string;
  }): void;
  setCommands?(
    sessionKey: SessionKey,
    commands: readonly SessionCommandDescriptor[],
  ): void;
  replaceTurnUserText?(params: {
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
  }): void;
  setSessionPhase(sessionKey: SessionKey, phase: SessionPhase): void;
  setSessionCanSteer?(sessionKey: SessionKey, canSteer: boolean): void;
  setTruncatedTurnOutput?(
    sessionKey: SessionKey,
    turnId: string,
    info: TruncatedTurnOutputInfo | null,
  ): void;
  registerInteraction(params: {
    sessionKey: SessionKey;
    interaction: PendingInteractionInput;
  }): {
    readonly accepted: boolean;
    readonly interactionId: string;
    readonly registrationId?: string;
    readonly resolution: Promise<InteractionResolution>;
  };
  getInteractionState?(
    sessionKey: SessionKey,
    interactionId: string,
    registrationId?: string,
  ): "pending" | "expired" | "settled" | "missing";
  settleExternalInteraction?(
    params: ExternalInteractionSettlementInput,
  ): boolean;
  revokeInteraction(
    interactionId: string,
    wireCancelResolution?: InteractionResolution,
    sessionKey?: SessionKey,
  ): boolean;
  clearSessionTranscript?(sessionKey: SessionKey): void;
}

export interface CardStore extends CardViewStore, HarnessStoreSink {
  readonly sessionKey: SessionKey;
  getSessionSnapshot(pinnedTurnId?: string): CardSessionSnapshot;
  clearSessionTranscript(sessionKey?: SessionKey): void;
  destroy(): void;
}

export interface CreateCardStoreOptions {
  sessionKey?: SessionKey;
  maxItems?: number;
  maxItemChars?: number;
  maxNotices?: number;
  onMutate?: () => void;
  interactionSubmitTimeoutMs?: number;
  onRespondInteraction?: OnRespondInteractionHandler;
  onInteractionResolved?: (
    interactionId: string,
    resolution: InteractionResolution,
  ) => void;
}

export function createCardStore(
  options: CreateCardStoreOptions = {},
): CardStore {
  let initialized = false;
  const { store } = createStoreInternal<null>({
    ...options,
    onMutate: () => {
      if (initialized) options.onMutate?.();
    },
    singleSessionKey: options.sessionKey ?? "sk_1",
    maxSessions: 1,
    maxItemsPerSession: options.maxItems ?? 256,
    ...(options.maxItemChars !== undefined
      ? { maxToolOutputChars: options.maxItemChars }
      : {}),
    ...(options.maxNotices !== undefined
      ? { maxNoticesPerSession: options.maxNotices }
      : {}),
  });
  const sessionKey = store.createSession({
    remoteSessionId: options.sessionKey ?? "harness",
  });
  initialized = true;
  return {
    sessionKey,
    getSessionSnapshot: (turnId) =>
      store.getSessionSnapshot(sessionKey, turnId)!,
    attachView: store.attachView,
    beginTurn: store.beginTurn,
    appendMessageDelta: store.appendMessageDelta,
    upsertMessageSegment: store.upsertMessageSegment,
    updateTurnMetadata: store.updateTurnMetadata,
    setCommands: store.setCommands,
    replaceTurnUserText: store.replaceTurnUserText,
    replaceTurnAssistantText: store.replaceTurnAssistantText,
    ...(store.appendTurnAssistantSlice
      ? { appendTurnAssistantSlice: store.appendTurnAssistantSlice }
      : {}),
    ...(store.readTurnAssistantText
      ? { readTurnAssistantText: store.readTurnAssistantText }
      : {}),
    ...(store.readMessageSegmentText
      ? { readMessageSegmentText: store.readMessageSegmentText }
      : {}),
    ...(store.removeMessageSegment
      ? { removeMessageSegment: store.removeMessageSegment }
      : {}),
    ...(store.hasRetainedTurn
      ? { hasRetainedTurn: store.hasRetainedTurn }
      : {}),
    upsertToolCall: store.upsertToolCall,
    updatePlan: store.updatePlan,
    addNotice: store.addNotice,
    recordGap: store.recordGap,
    settleTurn: store.settleTurn,
    setSessionPhase: store.setSessionPhase,
    setSessionCanSteer: store.setSessionCanSteer,
    setTruncatedTurnOutput: store.setTruncatedTurnOutput,
    registerInteraction: store.registerInteraction,
    respondInteraction: store.respondInteraction,
    pauseInteractionTimer: store.pauseInteractionTimer,
    resumeInteractionTimer: store.resumeInteractionTimer,
    holdInteractionTimer: store.holdInteractionTimer,
    ...(store.getInteractionState
      ? { getInteractionState: store.getInteractionState }
      : {}),
    settleExternalInteraction: store.settleExternalInteraction,
    revokeInteraction: store.revokeInteraction,
    clearSessionTranscript: (key = sessionKey) =>
      store.clearSessionTranscript(key),
    destroy: store.destroy,
  };
}

export type HarnessTurnOrigin =
  "parent" | "worker" | "user_resume" | "user_side" | "model_seeded";

export interface HarnessTurnAttachmentSummary {
  readonly kind: "image" | "file";
  readonly name: string;
  readonly mimeType: string;
  readonly byteLength: number;
}

export interface HarnessTurnSegmentDescriptor {
  readonly segmentId: string;
  readonly firstSeq: number;
  readonly charOffset: number;
  readonly charLength: number;
  readonly byteOffset: number;
  readonly byteLength: number;
  readonly afterTool?: boolean;
  readonly isClosing?: boolean;
}

export interface HarnessTranscriptBaseline {
  readonly epochId: string;
  readonly scopeKey: string;
  readonly turnsRevision: number;
}

export interface HarnessTurnRecord {
  readonly turnId: string;
  readonly turnNumber: number;
  readonly origin: HarnessTurnOrigin;
  readonly promptText: string;
  readonly attachments?: readonly HarnessTurnAttachmentSummary[];
  readonly permissionTier?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly startedAt?: number;
  readonly completedAt?: number;
  readonly timingProvenance?: "measured" | "unmeasured";
  readonly stopReason?: string;
  readonly diagnostic?: string;
  readonly deliveryUncertain?: boolean;
  readonly autoDeniedCount?: number;
  readonly closingSegmentId?: string;
  readonly segments?: readonly HarnessTurnSegmentDescriptor[];
  readonly segmentsComplete?: boolean;
  readonly outputPreview?: string;
  readonly outputText?: string;
  readonly outputTotalChars?: number;
  readonly outputByteLength?: number;
  readonly outputNextByteOffset?: number;
  readonly outputTruncated?: boolean;
}

export type HarnessEventPayload =
  | {
      readonly type: "turn_started";
      readonly turnId: string;
      readonly origin?: HarnessTurnOrigin;
      readonly promptPreview?: string;
      readonly startedAt?: number;
    }
  | {
      readonly type: "steer_injected";
      readonly turnId: string;
      readonly origin: "parent" | "ui";
      readonly messagePreview: string;
    }
  | {
      readonly type: "message_segment";
      readonly segmentId: string;
      readonly role: "assistant" | "thought";
      readonly mode: "append" | "replace";
      readonly text: string;
      readonly phase?: "commentary" | "partial_answer" | "final_answer";
      readonly final?: boolean;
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
      readonly parentCallId?: string;
      readonly title: string;
      readonly kind?: string;
      readonly status: ToolStatus;
      readonly locations?: readonly string[];
      readonly inputText?: string;
      readonly outputDelta?: string;
      readonly outputSnapshot?: string;
      readonly presentation?: ToolPresentation;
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
      readonly finalText?: string;
      readonly outputPreview?: string;
      readonly diagnostic?: string;
      readonly deliveryUncertain?: boolean;
      readonly closingSegmentId?: string;
      readonly startedAt?: number;
      readonly completedAt?: number;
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

export interface HarnessResolvedInteraction {
  readonly requestId: string;
  readonly turnId?: string;
  readonly outcome: string;
  readonly selectedOptionId?: string;
  readonly selectedOptionLabel?: string;
}

export interface HarnessTranscriptPage {
  readonly status: "live" | "retained" | "expired";
  readonly epochId?: string;
  readonly stateRevision?: number;
  readonly waited?: boolean;
  readonly session?: {
    readonly sessionId: string;
    readonly state?: string;
    readonly title?: string;
    readonly cwd?: string;
    readonly activeTurnId?: string;
    readonly canSteer?: boolean;
  };
  readonly cursor: number;
  readonly nextCursor?: number;
  readonly gapBeforeSeq?: number;
  readonly events: readonly HarnessSessionEvent[];
  readonly turns: readonly HarnessTurnRecord[];
  readonly totalTurns?: number;
  readonly turnsHasMore?: boolean;
  readonly turnsVersion?: string;
  readonly baseline?: HarnessTranscriptBaseline;
  readonly turnsSnapshotSeq?: number;
  readonly turnsOmitted?: boolean;
  readonly commands?: readonly SessionCommandDescriptor[];
  readonly commandsOmitted?: boolean;
  readonly pendingRequests: readonly HarnessPendingRequest[];
  readonly resolvedInteractions?: readonly HarnessResolvedInteraction[];
}

export type HarnessAdapterScope =
  | { readonly kind: "full" }
  | { readonly kind: "card"; readonly pinnedTurnId: string };

export interface HarnessPollRequestOwner {
  readonly sessionId?: string;
  readonly scope?: HarnessAdapterScope;
  readonly pinnedTurnId?: string;
  readonly requestGeneration?: number;
  readonly requestSeq?: number;
  readonly afterSeq?: number;
}

export interface HarnessNextPollParams {
  readonly sessionId: string;
  readonly scope: HarnessAdapterScope;
  readonly pinnedTurnId?: string;
  readonly requestGeneration: number;
  readonly requestSeq: number;
  readonly afterSeq: number;
  readonly knownTurnsVersion?: string;
  readonly knownBaseline?: HarnessTranscriptBaseline;
}

export interface HarnessSliceFetchRequest {
  readonly sessionId: string;
  readonly turnId: string;
  readonly scope: HarnessAdapterScope;
  readonly pinnedTurnId?: string;
  readonly requestGeneration: number;
  readonly offset: number;
  readonly nextByteOffset: number;
}

export interface HarnessTranscriptAdapterOptions {
  sessionId: string;
  viewToken?: string;
  scope?: HarnessAdapterScope;
  store?: HarnessStoreSink;
  sessionKey?: SessionKey;
  hydrateOutputPreview?: boolean;
  onActionRequired?: (request: HarnessPendingRequest) => void;
  fetchPage?: (params: HarnessNextPollParams) => Promise<HarnessTranscriptPage>;
  fetchTurnOutputSlice?: (
    request: HarnessSliceFetchRequest,
  ) => Promise<
    Omit<
      AppendTurnOutputSliceParams,
      "turnId" | "sessionId" | "scope" | "pinnedTurnId" | "requestGeneration"
    >
  >;
}

export interface ApplyTranscriptPageResult {
  readonly status: "live" | "retained" | "expired";
  readonly stale?: boolean;
  readonly resetTriggered: boolean;
  readonly needsReloadFromZero: boolean;
  readonly shouldContinuePolling: boolean;
  readonly nextAfterSeq: number;
  readonly knownTurnsVersion: string | undefined;
  readonly knownBaseline?: HarnessTranscriptBaseline;
  readonly appliedEventsCount: number;
}

export interface AppendTurnOutputSliceParams {
  readonly turnId: string;
  readonly offset: number;
  readonly slice: string;
  readonly totalChars?: number;
  readonly totalBytes?: number;
  readonly nextByteOffset?: number;
  readonly truncated?: boolean;
  readonly sessionId?: string;
  readonly scope?: HarnessAdapterScope;
  readonly pinnedTurnId?: string;
  readonly requestGeneration?: number;
}

export interface HarnessAdapterSnapshot {
  readonly sessionId: string;
  readonly viewToken?: string;
  readonly scope: HarnessAdapterScope;
  readonly requestGeneration: number;
  readonly status: "live" | "retained" | "expired";
  readonly epochId?: string;
  readonly stateRevision?: number;
  readonly cursor: number;
  readonly knownTurnsVersion?: string;
  readonly knownBaseline?: HarnessTranscriptBaseline;
  readonly turns: readonly HarnessTurnRecord[];
  readonly pendingRequests: readonly HarnessPendingRequest[];
  readonly gapBeforeSeq: number;
}

export interface HarnessTranscriptAdapter {
  readonly requestGeneration: number;
  getSnapshot(): HarnessAdapterSnapshot;
  getNextPollParams(): HarnessNextPollParams;
  setSession(nextSessionId: string, nextScope?: HarnessAdapterScope): void;
  setPinnedTurnId(pinnedTurnId: string | undefined): void;
  reset(): void;
  destroy(): void;
  applyTranscriptPage(
    page: HarnessTranscriptPage,
    requestedAfterOrOwner?: number | HarnessPollRequestOwner,
  ): ApplyTranscriptPageResult;
  appendTurnOutputSlice(params: AppendTurnOutputSliceParams): {
    readonly applied: boolean;
    readonly currentLength: number;
    readonly nextOffset: number;
  };
  fetchPage(
    loader?: (params: HarnessNextPollParams) => Promise<HarnessTranscriptPage>,
  ): Promise<ApplyTranscriptPageResult>;
  fetchTurnOutputSlice(
    turnId: string,
    loader?: (
      request: HarnessSliceFetchRequest,
    ) => Promise<
      Omit<
        AppendTurnOutputSliceParams,
        "turnId" | "sessionId" | "scope" | "pinnedTurnId" | "requestGeneration"
      >
    >,
  ): Promise<{
    readonly applied: boolean;
    readonly currentLength: number;
    readonly nextOffset: number;
  }>;
}

function parseTurnsVersion(v?: string): readonly [number, string] | null {
  if (!v) return null;
  const m =
    /^(?:(\d+):(.+)|(?:live|retained)(?:-card)?:(\d+):[^:]*:[^:]*:([^:]+))/.exec(
      v,
    );
  const n = m ? Number(m[1] ?? m[3]) : -1;
  return m && Number.isSafeInteger(n) && n >= 0 ? [n, (m[2] ?? m[4])!] : null;
}

const VALID_INTERACTION_OUTCOMES = new Set<InteractionOutcome>([
  "selected",
  "allowed",
  "allowed_for_session",
  "denied",
  "cancelled",
  "expired",
  "answered",
  "skipped",
  "approved_plan",
  "requested_changes",
  "submitted",
  "declined",
]);

function normalizeExternalOutcome(raw: string): InteractionOutcome {
  const clean = raw.trim().toLowerCase();
  if (VALID_INTERACTION_OUTCOMES.has(clean as InteractionOutcome)) {
    return clean as InteractionOutcome;
  }
  if (clean === "approved" || clean === "allow" || clean === "allow_once") {
    return "allowed";
  }
  if (clean === "allow_always") return "allowed_for_session";
  if (clean === "rejected" || clean === "reject" || clean === "deny") {
    return "denied";
  }
  if (clean === "accept" || clean === "accepted") return "submitted";
  if (clean === "decline") return "declined";
  return "cancelled";
}

function stableSerialize(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableSerialize).join(",")}]`;
  }
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys
    .filter((k) => rec[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableSerialize(rec[k])}`)
    .join(",")}}`;
}

function computePendingRequestSignature(r: HarnessPendingRequest): string {
  return stableSerialize([
    r.sessionId,
    r.turnId ?? null,
    r.kind,
    r.title,
    r.requiresExplicitSelection ?? null,
    r.detailsPreview ?? null,
    r.locations ?? null,
    r.questions ?? null,
    r.options ?? null,
    r.requestedSchema ?? null,
  ]);
}

function segmentCoverageKey(turnId: string, segmentId: string): string {
  return `${turnId.length}:${turnId}:${segmentId}`;
}

interface TurnSliceState {
  length: number;
  nextByteOffset: number;
  tail: string | undefined;
  truncated: boolean;
}

interface TurnSyncState {
  started: boolean;
  settled: boolean;
  userPromptFull: boolean;
  segmented: boolean;
  loadedLength: number;
  authoritative: boolean;
  hydratedSegmentIds: Set<string> | null;
  closingSegmentId: string | undefined;
  slice: TurnSliceState | null;
}

interface MirroredRequestEntry {
  readonly interactionId: string;
  readonly registrationId: string | undefined;
  readonly signature: string;
}

export function createHarnessTranscriptAdapter(
  options: HarnessTranscriptAdapterOptions,
): HarnessTranscriptAdapter {
  const { store, sessionKey, viewToken, onActionRequired } = options;
  const hydrateOutputPreview = options.hydrateOutputPreview ?? true;
  let sessionId = options.sessionId;
  let scope: HarnessAdapterScope = options.scope
    ? { ...options.scope }
    : { kind: "full" };
  let requestGeneration = 1;
  let nextPollRequestSeq = 0;
  let lastAppliedRequestSeq = 0;
  let destroyed = false;
  let status: "live" | "retained" | "expired" = "live";
  let appliedEpochId: string | undefined;
  let appliedStateRevision: number | undefined;
  let cursor = 0;
  let knownTurnsVersion: string | undefined;
  let knownBaseline: HarnessTranscriptBaseline | undefined;
  let gapBeforeSeq = 0;
  let turnsById = new Map<string, HarnessTurnRecord>();
  let order: string[] = [];
  let pendingRequests: HarnessPendingRequest[] = [];
  interface SnapshotSegmentHydration {
    readonly turnIndex: number;
    readonly seq: number;
    readonly turn: HarnessTurnRecord;
    readonly seg: HarnessTurnSegmentDescriptor;
    readonly text: string;
  }
  let pendingSegmentHydrations: SnapshotSegmentHydration[] = [];
  let pendingDeferredTurns: HarnessTurnRecord[] = [];
  let pendingSnapshotSeq = 0;
  let pendingCoveredSnapshotTurnIds = new Set<string>();
  let pendingCoveredSnapshotSegments = new Set<string>();
  const mirroredRequests = new Map<string, MirroredRequestEntry>();
  const turnStates = new Map<string, TurnSyncState>();

  const getOrCreateTurnState = (turnId: string): TurnSyncState => {
    let state = turnStates.get(turnId);
    if (!state) {
      state = {
        started: false,
        settled: false,
        userPromptFull: false,
        segmented: false,
        loadedLength: 0,
        authoritative: false,
        hydratedSegmentIds: null,
        closingSegmentId: undefined,
        slice: null,
      };
      turnStates.set(turnId, state);
    }
    return state;
  };

  const getPinnedTurnId = (s: HarnessAdapterScope): string | undefined =>
    s.kind === "card" ? s.pinnedTurnId : undefined;

  const sameScope = (a: HarnessAdapterScope, b: HarnessAdapterScope): boolean =>
    a.kind === b.kind &&
    (a.kind === "full" ||
      a.pinnedTurnId === (b as { pinnedTurnId: string }).pinnedTurnId);

  const extractMeasuredTiming = (
    turn?: Pick<
      HarnessTurnRecord,
      "startedAt" | "completedAt" | "timingProvenance"
    >,
    eventStart?: number,
    eventEnd?: number,
  ): { startedAt?: number; completedAt?: number } => {
    if (turn?.timingProvenance === "unmeasured") {
      return {};
    }
    const rawStart = turn?.startedAt ?? eventStart;
    const startedAt =
      rawStart !== undefined && Number.isFinite(rawStart) && rawStart >= 0
        ? rawStart
        : undefined;
    const rawEnd = turn?.completedAt ?? eventEnd;
    const completedAt =
      startedAt !== undefined &&
      rawEnd !== undefined &&
      Number.isFinite(rawEnd) &&
      rawEnd >= startedAt
        ? rawEnd
        : undefined;
    return {
      ...(startedAt !== undefined ? { startedAt } : {}),
      ...(completedAt !== undefined ? { completedAt } : {}),
    };
  };

  const clampDetachedTail = (s: {
    tail: string | undefined;
    truncated: boolean;
  }): string => {
    if (!s.tail) return "";
    const c = sliceSurrogateTail(s.tail, DEFAULT_MAX_ITEM_CHARS);
    s.tail = c.text;
    if (c.truncated) s.truncated = true;
    return c.text;
  };

  const inScope = (targetTurnId?: string) =>
    scope.kind === "full" ||
    !targetTurnId ||
    targetTurnId === scope.pinnedTurnId;

  const ensureTurnStarted = (
    turnId: string,
    userText?: string,
    isFullPrompt = false,
    eventStartedAt?: number,
  ) => {
    if (!store || !sessionKey) return;
    const state = getOrCreateTurnState(turnId);
    const knownTurn = turnsById.get(turnId);
    const knownFull = knownTurn?.promptText || undefined;
    const timing = extractMeasuredTiming(knownTurn, eventStartedAt);
    if (state.started) {
      const upgradeText = knownFull ?? (isFullPrompt ? userText : undefined);
      if (upgradeText && !state.userPromptFull) {
        store.replaceTurnUserText?.({
          sessionKey,
          turnId,
          text: upgradeText,
        });
        state.userPromptFull = true;
      }
      if (timing.startedAt !== undefined) {
        store.updateTurnMetadata?.({
          sessionKey,
          turnId,
          startedAt: timing.startedAt,
        });
      }
      return;
    }
    state.started = true;
    const promptText = knownFull ?? userText;
    if (knownFull || (isFullPrompt && userText)) {
      state.userPromptFull = true;
    }
    const hydratedAttachments: ComposerAttachment[] | undefined = knownTurn
      ?.attachments?.length
      ? knownTurn.attachments.map((att, idx) => ({
          id: `att-${turnId}-${idx}`,
          kind: att.kind,
          name: att.name,
          mimeType: att.mimeType,
          byteLength: att.byteLength,
          dataBase64: "",
        }))
      : undefined;
    store.beginTurn({
      sessionKey,
      turnId,
      ...(promptText !== undefined ? { userText: promptText } : {}),
      ...(hydratedAttachments ? { attachments: hydratedAttachments } : {}),
      ...(timing.startedAt !== undefined
        ? { startedAt: timing.startedAt }
        : {}),
    });
  };

  const settleTurn = (
    turnId: string,
    stopReason?: string,
    diagnostic?: string,
    extra?: {
      readonly startedAt?: number;
      readonly completedAt?: number;
      readonly deliveryUncertain?: boolean;
      readonly closingSegmentId?: string;
    },
  ) => {
    const state = getOrCreateTurnState(turnId);
    if (!store || !sessionKey) {
      state.settled = true;
      return;
    }
    const knownTurn = turnsById.get(turnId);
    const timing = extractMeasuredTiming(
      knownTurn,
      extra?.startedAt,
      extra?.completedAt,
    );
    const deliveryUncertain =
      extra?.deliveryUncertain ?? knownTurn?.deliveryUncertain;
    const closingSegmentId =
      extra?.closingSegmentId ?? knownTurn?.closingSegmentId;
    if (state.settled) {
      store.updateTurnMetadata?.({
        sessionKey,
        turnId,
        ...(timing.startedAt !== undefined
          ? { startedAt: timing.startedAt }
          : {}),
        ...(timing.completedAt !== undefined
          ? { completedAt: timing.completedAt }
          : {}),
        ...(stopReason !== undefined ? { stopReason } : {}),
        ...(diagnostic !== undefined ? { diagnostic } : {}),
        ...(deliveryUncertain !== undefined ? { deliveryUncertain } : {}),
        ...(closingSegmentId !== undefined ? { closingSegmentId } : {}),
      });
      return;
    }
    state.settled = true;
    store.settleTurn({
      sessionKey,
      turnId,
      status:
        stopReason === "cancelled" || stopReason === "interrupted"
          ? "cancelled"
          : stopReason === "error" || stopReason === "failed"
            ? "failed"
            : "completed",
      ...(stopReason !== undefined ? { stopReason } : {}),
      ...(diagnostic !== undefined ? { diagnostic } : {}),
      ...(deliveryUncertain !== undefined ? { deliveryUncertain } : {}),
      ...(closingSegmentId !== undefined ? { closingSegmentId } : {}),
      ...(timing.startedAt !== undefined
        ? { startedAt: timing.startedAt }
        : {}),
      ...(timing.completedAt !== undefined
        ? { completedAt: timing.completedAt }
        : {}),
    });
  };

  const replaceAssistantText = (
    turnId: string,
    text: string,
    streaming: boolean,
  ) => {
    if (store && sessionKey)
      store.replaceTurnAssistantText({ sessionKey, turnId, text, streaming });
  };

  const syncTruncatedState = (
    turn: HarnessTurnRecord,
    loadedChars: number,
    explicitNextByteOffset?: number,
    explicitTruncated?: boolean,
  ) => {
    if (!store?.setTruncatedTurnOutput || !sessionKey || !inScope(turn.turnId))
      return;
    const isTruncated =
      explicitTruncated ??
      Boolean(
        turn.outputTruncated &&
        (turn.outputTotalChars === undefined ||
          loadedChars < turn.outputTotalChars),
      );
    if (!isTruncated) {
      store.setTruncatedTurnOutput(sessionKey, turn.turnId, null);
      return;
    }
    const nextByteOffset =
      explicitNextByteOffset ??
      turn.outputNextByteOffset ??
      (turn.outputText ? encodedUtf8Bytes(turn.outputText) : loadedChars);
    store.setTruncatedTurnOutput(sessionKey, turn.turnId, {
      turnId: turn.turnId,
      loadedChars,
      nextByteOffset,
      ...(turn.outputByteLength !== undefined
        ? { totalBytes: turn.outputByteLength }
        : {}),
      ...(turn.outputTotalChars !== undefined
        ? { totalChars: turn.outputTotalChars }
        : {}),
    });
  };

  const reset = () => {
    requestGeneration += 1;
    lastAppliedRequestSeq = 0;
    cursor = gapBeforeSeq = 0;
    appliedEpochId = undefined;
    appliedStateRevision = undefined;
    knownTurnsVersion = undefined;
    knownBaseline = undefined;
    turnsById = new Map();
    order = [];
    pendingRequests = [];
    pendingSegmentHydrations = [];
    pendingDeferredTurns = [];
    pendingSnapshotSeq = 0;
    pendingCoveredSnapshotTurnIds = new Set();
    pendingCoveredSnapshotSegments = new Set();
    turnStates.clear();
    if (store) {
      if (sessionKey && store.clearSessionTranscript)
        store.clearSessionTranscript(sessionKey);
      else
        for (const entry of mirroredRequests.values())
          store.revokeInteraction(entry.interactionId, undefined, sessionKey);
    }
    mirroredRequests.clear();
  };

  const pruneRetainedTurnBodies = () => {
    const pinnedId = getPinnedTurnId(scope);
    const hasStoreRetentionCheck = Boolean(
      store?.hasRetainedTurn && sessionKey,
    );
    const keepFloor = Math.max(
      0,
      order.length - MAX_RETAINED_ADAPTER_TURN_BODIES,
    );
    const pendingHydrationTurnIds =
      pendingDeferredTurns.length > 0 || pendingSegmentHydrations.length > 0
        ? new Set<string>([
            ...pendingDeferredTurns.map((t) => t.turnId),
            ...pendingSegmentHydrations.map((h) => h.turn.turnId),
          ])
        : null;
    let activeSliceCount = 0;
    for (let i = order.length - 1; i >= 0; i -= 1) {
      const id = order[i]!;
      const rec = turnsById.get(id);
      const state = turnStates.get(id);
      const isSettled = Boolean(
        state?.settled ||
        rec?.completedAt !== undefined ||
        rec?.stopReason !== undefined,
      );
      const isPinned = pinnedId !== undefined && id === pinnedId;
      const retainedInStore = hasStoreRetentionCheck
        ? store!.hasRetainedTurn!(sessionKey!, id)
        : true;
      const isLoadableTruncated = Boolean(
        inScope(id) &&
        retainedInStore &&
        rec?.outputTruncated &&
        (rec.outputTotalChars === undefined ||
          (state?.loadedLength ?? 0) < rec.outputTotalChars),
      );
      const keepBody =
        !isSettled ||
        Boolean(pendingHydrationTurnIds?.has(id)) ||
        isPinned ||
        isLoadableTruncated ||
        (retainedInStore && i >= keepFloor);

      if (!keepBody) {
        if (rec && rec.outputText !== undefined) {
          const { outputText: _dropped, ...lightweight } = rec;
          turnsById.set(id, lightweight);
        }
        if (state) {
          state.slice = null;
          state.hydratedSegmentIds = null;
        }
      } else if (state?.slice) {
        activeSliceCount += 1;
        if (
          activeSliceCount > MAX_RETAINED_ADAPTER_TURN_BODIES &&
          !isPinned &&
          !isLoadableTruncated
        ) {
          state.slice = null;
        }
      }
    }
  };

  const syncPendingRequests = (
    list: readonly HarnessPendingRequest[],
    resolvedMap?: ReadonlyMap<string, HarnessResolvedInteraction>,
  ) => {
    if (!store || !sessionKey) return;
    const live = new Set(list.map((r) => r.requestId));
    for (const [requestId, entry] of [...mirroredRequests.entries()]) {
      if (!live.has(requestId)) {
        const resolved = resolvedMap?.get(requestId);
        if (resolved && store.settleExternalInteraction) {
          store.settleExternalInteraction({
            sessionKey,
            interactionId: entry.interactionId,
            outcome: normalizeExternalOutcome(resolved.outcome),
            ...(resolved.selectedOptionId !== undefined
              ? {
                  selectedOption: {
                    id: resolved.selectedOptionId,
                    name:
                      resolved.selectedOptionLabel ?? resolved.selectedOptionId,
                  },
                }
              : {}),
          });
        } else {
          store.revokeInteraction(entry.interactionId, undefined, sessionKey);
        }
        mirroredRequests.delete(requestId);
      }
    }
    for (const r of list) {
      const signature = computePendingRequestSignature(r);
      const existing = mirroredRequests.get(r.requestId);
      if (existing) {
        if (existing.signature !== signature) {
          store.revokeInteraction(
            existing.interactionId,
            undefined,
            sessionKey,
          );
          mirroredRequests.delete(r.requestId);
        } else {
          const localState = store.getInteractionState
            ? store.getInteractionState(
                sessionKey,
                existing.interactionId,
                existing.registrationId,
              )
            : "pending";
          if (localState === "pending" || localState === "settled") {
            continue;
          }
          mirroredRequests.delete(r.requestId);
        }
      }
      const b = {
        id: r.requestId,
        sessionId: r.sessionId,
        ...(r.turnId ? { turnId: r.turnId } : {}),
      };
      const interaction: PendingInteraction =
        r.kind === "user_input"
          ? {
              ...b,
              type: "user_input",
              title: r.title,
              questions: r.questions ? [...r.questions] : [],
            }
          : r.kind === "elicitation"
            ? {
                ...b,
                type: "elicitation",
                mode: "form",
                message: r.title,
                ...(r.requestedSchema
                  ? { requestedSchema: r.requestedSchema }
                  : {}),
              }
            : {
                ...b,
                type: "permission",
                title: r.title,
                ...(r.detailsPreview ? { description: r.detailsPreview } : {}),
                ...(r.locations ? { locations: [...r.locations] } : {}),
                ...(r.requiresExplicitSelection !== undefined
                  ? { requiresExplicitSelection: r.requiresExplicitSelection }
                  : {}),
                options: (r.options ?? []).map((o): PermissionOptionItem => ({
                  id: o.optionId,
                  name: o.label,
                  kind: o.kind,
                })),
              };
      const reg = store.registerInteraction({ sessionKey, interaction });
      if (reg.accepted) {
        mirroredRequests.set(r.requestId, {
          interactionId: reg.interactionId,
          registrationId: reg.registrationId,
          signature,
        });
        onActionRequired?.(r);
      }
    }
  };

  const makeStaleResult = (): ApplyTranscriptPageResult => ({
    status,
    stale: true,
    resetTriggered: false,
    needsReloadFromZero: false,
    shouldContinuePolling: !destroyed && status === "live",
    nextAfterSeq: cursor,
    knownTurnsVersion,
    ...(knownBaseline !== undefined ? { knownBaseline } : {}),
    appliedEventsCount: 0,
  });

  const adapter: HarnessTranscriptAdapter = {
    get requestGeneration() {
      return requestGeneration;
    },
    getSnapshot: () => ({
      sessionId,
      ...(viewToken !== undefined ? { viewToken } : {}),
      scope,
      requestGeneration,
      status,
      ...(appliedEpochId !== undefined ? { epochId: appliedEpochId } : {}),
      ...(appliedStateRevision !== undefined
        ? { stateRevision: appliedStateRevision }
        : {}),
      cursor,
      ...(knownTurnsVersion !== undefined ? { knownTurnsVersion } : {}),
      ...(knownBaseline !== undefined ? { knownBaseline } : {}),
      turns: order.flatMap((id) => {
        const t = turnsById.get(id);
        if (!t) return [];
        const outputSlice = turnStates.get(id)?.slice ?? null;
        if (!outputSlice) return [t];
        const liveStoreText =
          store?.readTurnAssistantText && sessionKey
            ? store.readTurnAssistantText(sessionKey, id)
            : undefined;
        const resolvedText =
          liveStoreText !== undefined
            ? liveStoreText
            : outputSlice.tail !== undefined
              ? outputSlice.tail
              : (t.outputText ?? "");
        return [
          {
            ...t,
            outputText: resolvedText,
            outputTotalChars: t.outputTotalChars ?? outputSlice.length,
            outputTruncated: Boolean(
              t.outputTruncated || outputSlice.truncated,
            ),
          },
        ];
      }),
      pendingRequests: [...pendingRequests],
      gapBeforeSeq,
    }),
    getNextPollParams: () => {
      const pinnedTurnId = getPinnedTurnId(scope);
      const requestSeq = ++nextPollRequestSeq;
      return {
        sessionId,
        scope: { ...scope },
        ...(pinnedTurnId !== undefined ? { pinnedTurnId } : {}),
        requestGeneration,
        requestSeq,
        afterSeq: cursor,
        ...(knownTurnsVersion !== undefined ? { knownTurnsVersion } : {}),
        ...(knownBaseline !== undefined ? { knownBaseline } : {}),
      };
    },
    setSession(nextId, nextScope) {
      if (destroyed) return;
      const targetScope = nextScope ?? scope;
      if (nextId !== sessionId || !sameScope(targetScope, scope)) {
        sessionId = nextId;
        scope = { ...targetScope };
        status = "live";
        reset();
      }
    },
    setPinnedTurnId(pinnedTurnId) {
      if (destroyed) return;
      const nextScope: HarnessAdapterScope =
        pinnedTurnId !== undefined
          ? { kind: "card", pinnedTurnId }
          : { kind: "full" };
      if (!sameScope(nextScope, scope)) {
        scope = nextScope;
        status = "live";
        reset();
      }
    },
    reset() {
      if (destroyed) return;
      status = "live";
      reset();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      requestGeneration += 1;
      lastAppliedRequestSeq = 0;
      pendingRequests = [];
      if (store) {
        for (const entry of mirroredRequests.values()) {
          store.revokeInteraction(entry.interactionId, undefined, sessionKey);
        }
      }
      mirroredRequests.clear();
      turnStates.clear();
      pendingSegmentHydrations = [];
      pendingDeferredTurns = [];
      pendingSnapshotSeq = 0;
      pendingCoveredSnapshotTurnIds.clear();
      pendingCoveredSnapshotSegments.clear();
    },
    async fetchPage(loader) {
      const fn = loader ?? options.fetchPage;
      if (!fn) {
        throw new Error("No fetchPage loader configured");
      }
      const reqParams = adapter.getNextPollParams();
      const page = await fn(reqParams);
      return adapter.applyTranscriptPage(page, reqParams);
    },
    async fetchTurnOutputSlice(turnId, loader) {
      const fn = loader ?? options.fetchTurnOutputSlice;
      if (!fn) {
        throw new Error("No fetchTurnOutputSlice loader configured");
      }
      const capturedSessionId = sessionId;
      const capturedScope: HarnessAdapterScope = { ...scope };
      const capturedPinnedTurnId = getPinnedTurnId(scope);
      const capturedGeneration = requestGeneration;
      const knownTurn = turnsById.get(turnId);
      const state = turnStates.get(turnId);
      const offset = state?.slice
        ? state.slice.length
        : (state?.loadedLength ?? knownTurn?.outputText?.length ?? 0);
      const nextByteOffset = state?.slice
        ? state.slice.nextByteOffset
        : (knownTurn?.outputNextByteOffset ??
          (knownTurn?.outputText ? encodedUtf8Bytes(knownTurn.outputText) : 0));
      const sliceResult = await fn({
        sessionId: capturedSessionId,
        turnId,
        scope: capturedScope,
        ...(capturedPinnedTurnId !== undefined
          ? { pinnedTurnId: capturedPinnedTurnId }
          : {}),
        requestGeneration: capturedGeneration,
        offset,
        nextByteOffset,
      });
      return adapter.appendTurnOutputSlice({
        ...sliceResult,
        turnId,
        sessionId: capturedSessionId,
        scope: capturedScope,
        ...(capturedPinnedTurnId !== undefined
          ? { pinnedTurnId: capturedPinnedTurnId }
          : {}),
        requestGeneration: capturedGeneration,
      });
    },
    applyTranscriptPage(page, requestedAfterOrOwner) {
      const ownerObj =
        typeof requestedAfterOrOwner === "object" &&
        requestedAfterOrOwner !== null
          ? requestedAfterOrOwner
          : undefined;
      const explicitRequestedAfter =
        typeof requestedAfterOrOwner === "number"
          ? requestedAfterOrOwner
          : ownerObj?.afterSeq;
      const requestedAfter = explicitRequestedAfter ?? cursor;

      // 1. Ownership & generation fence BEFORE touching expired status, sessionId, reset, or watermarks!
      if (destroyed) {
        return makeStaleResult();
      }
      if (ownerObj) {
        if (
          (ownerObj.requestGeneration !== undefined &&
            ownerObj.requestGeneration !== requestGeneration) ||
          (ownerObj.sessionId !== undefined &&
            ownerObj.sessionId !== sessionId) ||
          (ownerObj.scope !== undefined && !sameScope(ownerObj.scope, scope)) ||
          (ownerObj.pinnedTurnId !== undefined &&
            ownerObj.pinnedTurnId !== getPinnedTurnId(scope)) ||
          ("pinnedTurnId" in ownerObj &&
            ownerObj.pinnedTurnId === undefined &&
            getPinnedTurnId(scope) !== undefined) ||
          (ownerObj.requestSeq !== undefined &&
            ownerObj.requestSeq < lastAppliedRequestSeq)
        ) {
          return makeStaleResult();
        }
      }
      if (
        page.session?.sessionId !== undefined &&
        page.session.sessionId !== sessionId
      ) {
        return makeStaleResult();
      }

      const incomingEpoch =
        page.epochId ??
        page.baseline?.epochId ??
        parseTurnsVersion(page.turnsVersion)?.[1];

      if (page.status === "expired") {
        const staleByRevision =
          page.stateRevision !== undefined &&
          appliedStateRevision !== undefined &&
          page.stateRevision < appliedStateRevision;
        const staleByEpoch =
          incomingEpoch !== undefined &&
          appliedEpochId !== undefined &&
          incomingEpoch !== appliedEpochId &&
          explicitRequestedAfter !== undefined &&
          explicitRequestedAfter < cursor;
        const purgedExpiryAtCurrentCursor =
          page.cursor === 0 &&
          page.stateRevision === undefined &&
          incomingEpoch === undefined &&
          requestedAfter >= cursor;
        const staleByCursor =
          (explicitRequestedAfter !== undefined &&
            explicitRequestedAfter < cursor) ||
          (page.cursor < cursor && !purgedExpiryAtCurrentCursor);
        if (staleByRevision || staleByEpoch || staleByCursor) {
          return makeStaleResult();
        }
        if (
          ownerObj?.requestSeq !== undefined &&
          ownerObj.requestSeq > lastAppliedRequestSeq
        ) {
          lastAppliedRequestSeq = ownerObj.requestSeq;
        }
        status = "expired";
        if (store && sessionKey) store.setSessionPhase(sessionKey, "expired");
        pendingRequests = [];
        syncPendingRequests([]);
        return {
          status: "expired",
          resetTriggered: false,
          needsReloadFromZero: false,
          shouldContinuePolling: false,
          nextAfterSeq: cursor,
          knownTurnsVersion,
          ...(knownBaseline !== undefined ? { knownBaseline } : {}),
          appliedEventsCount: 0,
        };
      }

      let resetTriggered = false;
      if (
        incomingEpoch !== undefined &&
        appliedEpochId !== undefined &&
        incomingEpoch !== appliedEpochId
      ) {
        reset();
        resetTriggered = true;
      } else if (incomingEpoch === undefined && page.cursor < requestedAfter) {
        reset();
        resetTriggered = true;
      } else {
        // Same epoch monotonic watermark gate: reject out-of-order stale responses before touching any state!
        if (
          page.cursor < cursor ||
          (page.stateRevision !== undefined &&
            appliedStateRevision !== undefined &&
            page.stateRevision < appliedStateRevision)
        ) {
          return makeStaleResult();
        }

        if (page.baseline !== undefined && knownBaseline !== undefined) {
          if (
            page.baseline.epochId !== knownBaseline.epochId ||
            page.baseline.scopeKey !== knownBaseline.scopeKey ||
            page.baseline.turnsRevision < knownBaseline.turnsRevision
          ) {
            reset();
            resetTriggered = true;
          } else if (
            page.turnsOmitted === true &&
            page.baseline.turnsRevision !== knownBaseline.turnsRevision
          ) {
            return {
              status: page.status,
              resetTriggered: false,
              needsReloadFromZero: true,
              shouldContinuePolling: page.status === "live",
              nextAfterSeq: 0,
              knownTurnsVersion: undefined,
              appliedEventsCount: 0,
            };
          }
        } else if (
          page.baseline === undefined &&
          knownTurnsVersion !== undefined &&
          page.turnsVersion !== undefined &&
          page.turnsVersion !== knownTurnsVersion
        ) {
          const previousVersion = parseTurnsVersion(knownTurnsVersion);
          const nextVersion = parseTurnsVersion(page.turnsVersion);
          if (
            !previousVersion ||
            !nextVersion ||
            previousVersion[1] !== nextVersion[1] ||
            nextVersion[0] < previousVersion[0] ||
            (page.cursor === cursor &&
              requestedAfter > 0 &&
              page.turnsOmitted === true)
          ) {
            reset();
            resetTriggered = true;
          }
        }

        // Reject omitted-turns page if an event ring gap skipped unrecovered events!
        if (
          !resetTriggered &&
          page.turnsOmitted === true &&
          ((knownBaseline === undefined && knownTurnsVersion === undefined) ||
            (page.gapBeforeSeq !== undefined && page.gapBeforeSeq > cursor + 1))
        ) {
          return {
            status: page.status,
            resetTriggered: false,
            needsReloadFromZero: true,
            shouldContinuePolling: page.status === "live",
            nextAfterSeq: 0,
            knownTurnsVersion: undefined,
            appliedEventsCount: 0,
          };
        }
      }

      if (
        !resetTriggered &&
        ownerObj?.requestSeq !== undefined &&
        ownerObj.requestSeq > lastAppliedRequestSeq
      ) {
        lastAppliedRequestSeq = ownerObj.requestSeq;
      }

      status = page.status;

      if (
        resetTriggered &&
        (requestedAfter > 0 || page.turnsOmitted === true)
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

      if (
        ownerObj?.requestSeq !== undefined &&
        ownerObj.requestSeq > lastAppliedRequestSeq
      ) {
        lastAppliedRequestSeq = ownerObj.requestSeq;
      }

      if (incomingEpoch !== undefined) appliedEpochId = incomingEpoch;
      if (
        page.stateRevision !== undefined &&
        (appliedStateRevision === undefined ||
          page.stateRevision >= appliedStateRevision)
      ) {
        appliedStateRevision = page.stateRevision;
      }
      if (page.turnsVersion !== undefined)
        knownTurnsVersion = page.turnsVersion;
      if (page.baseline !== undefined) knownBaseline = { ...page.baseline };
      if (page.gapBeforeSeq !== undefined && page.gapBeforeSeq > gapBeforeSeq) {
        const d = page.gapBeforeSeq - Math.max(gapBeforeSeq, cursor);
        gapBeforeSeq = page.gapBeforeSeq;
        if (d > 0 && store && sessionKey) store.recordGap(sessionKey, d);
      }

      const newEvents = page.events
        .filter((e) => e.seq > cursor)
        .sort((a, b) => a.seq - b.seq);

      const prev = turnsById;
      const coveredSnapshotTurnIds = page.turnsOmitted
        ? new Set(pendingCoveredSnapshotTurnIds)
        : new Set<string>();
      const coveredSnapshotSegments = page.turnsOmitted
        ? new Set(pendingCoveredSnapshotSegments)
        : new Set<string>();
      const snapshotSeq = !page.turnsOmitted
        ? (page.turnsSnapshotSeq ?? (requestedAfter === 0 ? page.cursor : 0))
        : pendingSnapshotSeq;

      const turnOrderList: readonly HarnessTurnRecord[] = !page.turnsOmitted
        ? page.turns
        : pendingDeferredTurns;
      const turnIndexById = new Map<string, number>();
      for (let i = 0; i < turnOrderList.length; i += 1) {
        turnIndexById.set(turnOrderList[i]!.turnId, i);
      }

      if (!page.turnsOmitted) {
        pendingSegmentHydrations = [];
        pendingDeferredTurns = [];
        pendingSnapshotSeq = 0;
        pendingCoveredSnapshotTurnIds.clear();
        pendingCoveredSnapshotSegments.clear();
        const nextOrder: string[] = [];
        const nextMap = new Map<string, HarnessTurnRecord>();
        for (const incomingTurn of page.turns) {
          const previousTurn = prev.get(incomingTurn.turnId);
          nextOrder.push(incomingTurn.turnId);
          let rec: HarnessTurnRecord = { ...incomingTurn };
          if (
            incomingTurn.outputText === undefined &&
            previousTurn?.outputText !== undefined &&
            !incomingTurn.segments?.length
          ) {
            const m: Record<string, unknown> = { ...previousTurn };
            for (const [k, v] of Object.entries(incomingTurn))
              if (v !== undefined) m[k] = v;
            rec = m as unknown as HarnessTurnRecord;
          }
          nextMap.set(incomingTurn.turnId, rec);
        }
        order = nextOrder;
        turnsById = nextMap;
        const liveTurnIds = new Set(nextOrder);
        for (const id of [...turnStates.keys()]) {
          if (!liveTurnIds.has(id)) turnStates.delete(id);
        }
      }

      const resolvedByRequestId = new Map<string, HarnessResolvedInteraction>();
      for (const r of page.resolvedInteractions ?? []) {
        resolvedByRequestId.set(r.requestId, r);
      }

      const segmentHydrations: SnapshotSegmentHydration[] = page.turnsOmitted
        ? [...pendingSegmentHydrations]
        : [];
      if (page.turnsOmitted) {
        pendingSegmentHydrations = [];
      }
      if (!page.turnsOmitted) {
        for (let turnIdx = 0; turnIdx < page.turns.length; turnIdx += 1) {
          const incomingTurn = page.turns[turnIdx]!;
          if (incomingTurn.outputText === undefined) {
            continue;
          }
          const state = getOrCreateTurnState(incomingTurn.turnId);
          const outText = incomingTurn.outputText;
          const isTurnSettled =
            incomingTurn.completedAt !== undefined ||
            incomingTurn.stopReason !== undefined;

          if (!store || !sessionKey) {
            // Detached mode slice reconciliation
            if (incomingTurn.outputTruncated) {
              if (!(
                state.slice &&
                state.slice.length > outText.length &&
                state.slice.tail !== undefined &&
                state.slice.tail.startsWith(outText)
              )) {
                state.slice = null;
                state.loadedLength = outText.length;
                state.authoritative = false;
              }
            } else {
              state.slice = null;
              state.loadedLength = outText.length;
              state.authoritative = true;
            }
            continue;
          }

          if (!inScope(incomingTurn.turnId)) {
            continue;
          }

          if (!incomingTurn.segments?.length || !store.upsertMessageSegment) {
            coveredSnapshotTurnIds.add(incomingTurn.turnId);
            continue;
          }

          state.segmented = true;
          coveredSnapshotTurnIds.add(incomingTurn.turnId);

          let canPreserveLoadedSlices =
            Boolean(incomingTurn.outputTruncated) &&
            state.loadedLength > outText.length &&
            Boolean(store.readMessageSegmentText);
          if (canPreserveLoadedSlices) {
            for (const seg of incomingTurn.segments) {
              if (seg.charOffset >= outText.length) continue;
              const endChar = Math.min(
                outText.length,
                seg.charOffset + seg.charLength,
              );
              const previewSegText =
                seg.charOffset < endChar
                  ? outText.slice(seg.charOffset, endChar)
                  : "";
              const existingSegText = store.readMessageSegmentText!(
                sessionKey,
                incomingTurn.turnId,
                seg.segmentId,
              );
              if (
                existingSegText === undefined ||
                !existingSegText.startsWith(previewSegText)
              ) {
                canPreserveLoadedSlices = false;
                break;
              }
            }
          }

          if (canPreserveLoadedSlices) {
            for (const seg of incomingTurn.segments) {
              if (seg.charOffset < state.loadedLength) {
                coveredSnapshotSegments.add(
                  segmentCoverageKey(incomingTurn.turnId, seg.segmentId),
                );
              }
            }
            continue;
          }

          state.slice = null;
          const hydratedIds = (state.hydratedSegmentIds ??= new Set());
          const incomingSegIds = new Set<string>();
          let totalHydratedChars = 0;

          for (const seg of incomingTurn.segments) {
            incomingSegIds.add(seg.segmentId);
            if (
              seg.charOffset >= outText.length &&
              incomingTurn.outputTruncated
            ) {
              continue;
            }
            const endChar = Math.min(
              outText.length,
              seg.charOffset + seg.charLength,
            );
            const segText =
              seg.charOffset < endChar
                ? outText.slice(seg.charOffset, endChar)
                : "";
            totalHydratedChars = Math.max(totalHydratedChars, endChar);
            coveredSnapshotSegments.add(
              segmentCoverageKey(incomingTurn.turnId, seg.segmentId),
            );

            const existingSegText = store.readMessageSegmentText?.(
              sessionKey,
              incomingTurn.turnId,
              seg.segmentId,
            );
            const needsUpsert =
              existingSegText !== segText ||
              state.settled !== isTurnSettled ||
              Boolean(
                seg.isClosing && state.closingSegmentId !== seg.segmentId,
              );
            if (needsUpsert) {
              segmentHydrations.push({
                turnIndex: turnIdx,
                seq: seg.firstSeq,
                turn: incomingTurn,
                seg,
                text: segText,
              });
            }
            hydratedIds.add(seg.segmentId);
          }

          if (!incomingTurn.outputTruncated && store.removeMessageSegment) {
            for (const oldSegId of [...hydratedIds]) {
              if (!incomingSegIds.has(oldSegId)) {
                store.removeMessageSegment(
                  sessionKey,
                  incomingTurn.turnId,
                  oldSegId,
                );
                hydratedIds.delete(oldSegId);
              }
            }
          }

          state.loadedLength = totalHydratedChars;
          state.authoritative = !incomingTurn.outputTruncated;
          state.closingSegmentId = incomingTurn.closingSegmentId;
        }
        segmentHydrations.sort(
          (a, b) => a.seq - b.seq || a.turnIndex - b.turnIndex,
        );
      }

      const lastEventIdxByTurn = new Map<string, number>();
      for (let i = 0; i < newEvents.length; i += 1) {
        const ev = newEvents[i]!;
        const evTurnId =
          ev.turnId ??
          (ev.payload.type === "turn_started" ||
          ev.payload.type === "turn_completed" ||
          ev.payload.type === "steer_injected"
            ? ev.payload.turnId
            : undefined);
        if (evTurnId) lastEventIdxByTurn.set(evTurnId, i);
      }

      const hydrateTurnFromSnapshot = (
        incomingTurn: HarnessTurnRecord,
        allowSettle: boolean,
      ): void => {
        if (!store || !sessionKey || !inScope(incomingTurn.turnId)) return;
        const state = getOrCreateTurnState(incomingTurn.turnId);
        const prevTurn = prev.get(incomingTurn.turnId);
        if (!state.started) {
          ensureTurnStarted(
            incomingTurn.turnId,
            incomingTurn.promptText || undefined,
            Boolean(incomingTurn.promptText),
            incomingTurn.startedAt,
          );
        } else {
          if (
            incomingTurn.promptText &&
            (!state.userPromptFull ||
              prevTurn?.promptText !== incomingTurn.promptText)
          ) {
            store.replaceTurnUserText?.({
              sessionKey,
              turnId: incomingTurn.turnId,
              text: incomingTurn.promptText,
            });
            state.userPromptFull = true;
          }
          const timing = extractMeasuredTiming(incomingTurn);
          if (
            timing.startedAt !== undefined ||
            incomingTurn.closingSegmentId !== undefined ||
            incomingTurn.deliveryUncertain !== undefined
          ) {
            store.updateTurnMetadata?.({
              sessionKey,
              turnId: incomingTurn.turnId,
              ...(timing.startedAt !== undefined
                ? { startedAt: timing.startedAt }
                : {}),
              ...(timing.completedAt !== undefined
                ? { completedAt: timing.completedAt }
                : {}),
              ...(incomingTurn.closingSegmentId !== undefined
                ? { closingSegmentId: incomingTurn.closingSegmentId }
                : {}),
              ...(incomingTurn.deliveryUncertain !== undefined
                ? { deliveryUncertain: incomingTurn.deliveryUncertain }
                : {}),
            });
          }
        }

        if (incomingTurn.segmentsComplete === false) {
          store.recordGap(sessionKey, 0);
        }

        const isTurnSettled =
          incomingTurn.completedAt !== undefined ||
          incomingTurn.stopReason !== undefined;

        if (!state.segmented) {
          if (incomingTurn.outputText !== undefined) {
            const outText = incomingTurn.outputText;
            const existingStoreText = store.readTurnAssistantText
              ? store.readTurnAssistantText(sessionKey, incomingTurn.turnId)
              : prevTurn?.outputText;
            const hasNonEmptyChange =
              outText.length > 0
                ? existingStoreText !== outText
                : Boolean(existingStoreText && existingStoreText.length > 0);
            if (incomingTurn.outputTruncated) {
              const canPreserveSlices =
                state.loadedLength > outText.length &&
                existingStoreText !== undefined &&
                existingStoreText.startsWith(outText);
              if (!canPreserveSlices) {
                state.slice = null;
                if (hasNonEmptyChange) {
                  replaceAssistantText(
                    incomingTurn.turnId,
                    outText,
                    !isTurnSettled,
                  );
                }
                state.loadedLength = outText.length;
                state.authoritative = false;
              }
            } else {
              const snapshotIsLatest =
                isTurnSettled || snapshotSeq >= cursor || !state.authoritative;
              if (
                snapshotIsLatest &&
                (isTurnSettled ||
                  snapshotSeq >= cursor ||
                  outText.length >= state.loadedLength)
              ) {
                state.slice = null;
                if (hasNonEmptyChange) {
                  replaceAssistantText(
                    incomingTurn.turnId,
                    outText,
                    !isTurnSettled,
                  );
                }
                state.loadedLength = outText.length;
                state.authoritative = true;
              }
            }
          } else if (
            state.loadedLength === 0 &&
            hydrateOutputPreview &&
            incomingTurn.outputPreview
          ) {
            replaceAssistantText(
              incomingTurn.turnId,
              incomingTurn.outputPreview,
              !isTurnSettled,
            );
          }
        }

        if (state.slice) {
          syncTruncatedState(
            incomingTurn,
            state.slice.length,
            state.slice.nextByteOffset,
          );
        } else {
          const finalLoadedChars = Math.max(
            state.loadedLength,
            incomingTurn.outputText?.length ?? 0,
          );
          syncTruncatedState(incomingTurn, finalLoadedChars);
        }

        if (allowSettle && state.started && isTurnSettled) {
          settleTurn(
            incomingTurn.turnId,
            incomingTurn.stopReason,
            incomingTurn.diagnostic,
            {
              ...(incomingTurn.startedAt !== undefined
                ? { startedAt: incomingTurn.startedAt }
                : {}),
              ...(incomingTurn.completedAt !== undefined
                ? { completedAt: incomingTurn.completedAt }
                : {}),
              ...(incomingTurn.deliveryUncertain !== undefined
                ? { deliveryUncertain: incomingTurn.deliveryUncertain }
                : {}),
              ...(incomingTurn.closingSegmentId !== undefined
                ? { closingSegmentId: incomingTurn.closingSegmentId }
                : {}),
            },
          );
        }
      };

      const hasMoreEventPages = page.nextCursor !== undefined;
      const segHydrationCursor = { index: 0 };
      const flushedSegmentHydrations = new Set<SnapshotSegmentHydration>();
      const segmentHydrationsByTurnId = new Map<
        string,
        SnapshotSegmentHydration[]
      >();
      for (const h of segmentHydrations) {
        const list = segmentHydrationsByTurnId.get(h.turn.turnId);
        if (list) list.push(h);
        else segmentHydrationsByTurnId.set(h.turn.turnId, [h]);
      }
      let nextChronologicalTurnIdx = 0;
      let currentEventIdx = 0;

      const emitSegmentHydration = (h: SnapshotSegmentHydration): void => {
        if (!store?.upsertMessageSegment || !sessionKey) return;
        flushedSegmentHydrations.add(h);
        ensureTurnStarted(
          h.turn.turnId,
          h.turn.promptText || undefined,
          Boolean(h.turn.promptText),
          h.turn.startedAt,
        );
        store.upsertMessageSegment({
          sessionKey,
          turnId: h.turn.turnId,
          segmentId: h.seg.segmentId,
          role: "assistant",
          mode: "replace",
          text: h.text,
          streaming:
            h.turn.completedAt === undefined && h.turn.stopReason === undefined,
          ...(h.seg.isClosing ? { isClosing: true } : {}),
        });
      };

      const ensurePriorTurnsMaterialized = (
        targetTurnId?: string,
        targetSeq = Number.POSITIVE_INFINITY,
      ): void => {
        if (!store || !sessionKey || !targetTurnId) return;
        const targetIdx = turnIndexById.get(targetTurnId);
        if (targetIdx === undefined) return;
        while (nextChronologicalTurnIdx < targetIdx) {
          const priorTurn = turnOrderList[nextChronologicalTurnIdx]!;
          nextChronologicalTurnIdx += 1;
          if (!inScope(priorTurn.turnId)) continue;
          const hasRemainingEvents =
            (lastEventIdxByTurn.get(priorTurn.turnId) ?? -1) >= currentEventIdx;
          const priorHydrations = segmentHydrationsByTurnId.get(
            priorTurn.turnId,
          );
          let hasLaterUnflushedSegment = false;
          if (priorHydrations) {
            for (const h of priorHydrations) {
              if (flushedSegmentHydrations.has(h)) continue;
              if (h.seq <= targetSeq) {
                emitSegmentHydration(h);
              } else {
                hasLaterUnflushedSegment = true;
              }
            }
          }
          if (!hasRemainingEvents && !hasLaterUnflushedSegment) {
            hydrateTurnFromSnapshot(priorTurn, !hasMoreEventPages);
          } else {
            ensureTurnStarted(
              priorTurn.turnId,
              priorTurn.promptText || undefined,
              Boolean(priorTurn.promptText),
              priorTurn.startedAt,
            );
          }
        }
      };

      const flushSegmentsThroughSeq = (
        maxSeq: number,
        segCursor: { index: number },
      ) => {
        if (!store?.upsertMessageSegment || !sessionKey) return;
        while (
          segCursor.index < segmentHydrations.length &&
          segmentHydrations[segCursor.index]!.seq <= maxSeq
        ) {
          const h = segmentHydrations[segCursor.index++]!;
          if (flushedSegmentHydrations.has(h)) continue;
          ensurePriorTurnsMaterialized(h.turn.turnId, h.seq);
          if (flushedSegmentHydrations.has(h)) continue;
          emitSegmentHydration(h);
        }
      };

      let appliedEventsCount = 0;
      for (let evIdx = 0; evIdx < newEvents.length; evIdx += 1) {
        currentEventIdx = evIdx;
        const e = newEvents[evIdx]!;
        if (e.payload.type !== "turn_started") {
          flushSegmentsThroughSeq(e.seq, segHydrationCursor);
        }
        cursor = e.seq;
        appliedEventsCount += 1;
        if (e.payload.type === "action_resolved") {
          if (!resolvedByRequestId.has(e.payload.requestId)) {
            resolvedByRequestId.set(e.payload.requestId, {
              requestId: e.payload.requestId,
              ...(e.turnId !== undefined ? { turnId: e.turnId } : {}),
              outcome: e.payload.outcome,
            });
          }
        }
        if (!store || !sessionKey || !inScope(e.turnId)) continue;
        const p = e.payload;
        const turnFields = e.turnId ? { turnId: e.turnId } : {};
        if (p.type === "turn_started") {
          ensurePriorTurnsMaterialized(p.turnId, e.seq);
          ensureTurnStarted(p.turnId, p.promptPreview, false, p.startedAt);
          flushSegmentsThroughSeq(e.seq, segHydrationCursor);
        } else if (p.type === "message_segment") {
          const targetTurnId = e.turnId ?? page.session?.activeTurnId;
          if (!targetTurnId) continue;
          ensurePriorTurnsMaterialized(targetTurnId, e.seq);
          ensureTurnStarted(targetTurnId);
          const tState = getOrCreateTurnState(targetTurnId);
          tState.segmented = true;
          if (
            p.role === "assistant" &&
            snapshotSeq > 0 &&
            e.seq <= snapshotSeq &&
            coveredSnapshotSegments.has(
              segmentCoverageKey(targetTurnId, p.segmentId),
            )
          ) {
            continue;
          }
          if (p.role === "assistant") {
            tState.loadedLength =
              p.mode === "replace"
                ? p.text.length
                : tState.loadedLength + p.text.length;
          }
          if (store.upsertMessageSegment) {
            if (p.role === "assistant") {
              (tState.hydratedSegmentIds ??= new Set()).add(p.segmentId);
            }
            store.upsertMessageSegment({
              sessionKey,
              turnId: targetTurnId,
              segmentId: p.segmentId,
              role: p.role,
              mode: p.mode,
              text: p.text,
              streaming: !p.final,
              ...(p.phase === "final_answer" ? { isClosing: true } : {}),
            });
          } else {
            store.appendMessageDelta({
              sessionKey,
              role: p.role,
              delta: p.text,
              turnId: targetTurnId,
            });
          }
        } else if (p.type === "text_delta" || p.type === "thought_delta") {
          if (e.turnId) {
            ensurePriorTurnsMaterialized(e.turnId, e.seq);
            ensureTurnStarted(e.turnId);
          }
          if (
            p.type === "text_delta" &&
            e.turnId &&
            snapshotSeq > 0 &&
            e.seq <= snapshotSeq &&
            coveredSnapshotTurnIds.has(e.turnId)
          ) {
            continue;
          }
          if (p.type === "text_delta" && e.turnId) {
            const tState = getOrCreateTurnState(e.turnId);
            tState.loadedLength += p.text.length;
          }
          store.appendMessageDelta({
            sessionKey,
            role: p.type === "text_delta" ? "assistant" : "thought",
            delta: p.text,
            ...turnFields,
          });
        } else if (p.type === "tool_call") {
          if (e.turnId) {
            ensurePriorTurnsMaterialized(e.turnId, e.seq);
            ensureTurnStarted(e.turnId);
          }
          const fallbackCommand =
            p.inputText ??
            (p.title && p.title !== "tool" && p.title !== "commandExecution"
              ? p.title
              : undefined);
          const fallbackPresentation: ToolPresentation | undefined =
            p.presentation !== undefined
              ? p.presentation
              : p.kind === "execute" ||
                  p.kind === "terminal" ||
                  p.kind === "bash"
                ? {
                    kind: "terminal",
                    ...(fallbackCommand ? { command: fallbackCommand } : {}),
                  }
                : p.kind === "read" && p.locations?.[0]
                  ? { kind: "read", path: p.locations[0] }
                  : undefined;
          store.upsertToolCall(sessionKey, {
            toolCallId: p.toolCallId,
            ...(p.parentCallId ? { parentCallId: p.parentCallId } : {}),
            ...turnFields,
            title: p.title,
            ...(p.kind ? { toolKind: p.kind } : {}),
            status: p.status,
            ...(p.locations ? { locations: p.locations } : {}),
            ...(p.inputText !== undefined ? { inputText: p.inputText } : {}),
            ...(fallbackPresentation !== undefined
              ? { presentation: fallbackPresentation }
              : {}),
            ...(p.outputSnapshot !== undefined
              ? { outputMode: "replace", outputText: p.outputSnapshot }
              : p.outputDelta !== undefined
                ? { outputMode: "append", outputText: p.outputDelta }
                : {}),
          });
        } else if (p.type === "plan_updated") {
          if (e.turnId) {
            ensurePriorTurnsMaterialized(e.turnId, e.seq);
            ensureTurnStarted(e.turnId);
          }
          store.updatePlan(sessionKey, p.entries, e.turnId);
        } else if (p.type === "status_note") {
          if (e.turnId) {
            ensurePriorTurnsMaterialized(e.turnId, e.seq);
            ensureTurnStarted(e.turnId);
          }
          store.addNotice(sessionKey, {
            tone: p.tone ?? "info",
            text: p.text,
            kind: "status_note",
            ...turnFields,
          });
        } else if (p.type === "steer_injected") {
          const targetTurnId = p.turnId || e.turnId;
          if (targetTurnId) {
            ensurePriorTurnsMaterialized(targetTurnId, e.seq);
            ensureTurnStarted(targetTurnId);
          }
          store.addNotice(sessionKey, {
            tone: "info",
            text: p.messagePreview,
            kind: "steer_injected",
            origin: p.origin,
            ...(targetTurnId ? { turnId: targetTurnId } : {}),
          });
        } else if (p.type === "action_revoked") {
          if (e.turnId) {
            ensurePriorTurnsMaterialized(e.turnId, e.seq);
            ensureTurnStarted(e.turnId);
          }
          store.addNotice(sessionKey, {
            tone: "info",
            text: p.reason,
            kind: "action_revoked",
            requestId: p.requestId,
            ...turnFields,
          });
        } else if (p.type === "gap")
          store.recordGap(sessionKey, p.omittedEvents);
        else if (p.type === "turn_completed") {
          ensurePriorTurnsMaterialized(p.turnId, e.seq);
          ensureTurnStarted(p.turnId, undefined, false, p.startedAt);
          flushSegmentsThroughSeq(e.seq, segHydrationCursor);
          const tState = getOrCreateTurnState(p.turnId);
          const knownTurn = turnsById.get(p.turnId);
          const curLen = tState.loadedLength;
          if (!tState.segmented) {
            if (
              p.finalText &&
              knownTurn?.outputText === undefined &&
              p.finalText.length >= curLen
            ) {
              replaceAssistantText(p.turnId, p.finalText, false);
              tState.loadedLength = p.finalText.length;
            } else if (
              p.outputPreview &&
              hydrateOutputPreview &&
              curLen === 0 &&
              knownTurn?.outputText === undefined
            ) {
              replaceAssistantText(p.turnId, p.outputPreview, false);
            }
          }
          settleTurn(p.turnId, p.stopReason, p.diagnostic, {
            ...(p.startedAt !== undefined ? { startedAt: p.startedAt } : {}),
            ...(p.completedAt !== undefined
              ? { completedAt: p.completedAt }
              : {}),
            ...(p.deliveryUncertain !== undefined
              ? { deliveryUncertain: p.deliveryUncertain }
              : {}),
            ...(p.closingSegmentId !== undefined
              ? { closingSegmentId: p.closingSegmentId }
              : {}),
          });
        }
      }
      currentEventIdx = newEvents.length;
      if (page.cursor > cursor) cursor = page.cursor;

      if (hasMoreEventPages) {
        flushSegmentsThroughSeq(cursor, segHydrationCursor);
        pendingSegmentHydrations = segmentHydrations.filter(
          (h) => !flushedSegmentHydrations.has(h),
        );
        pendingSnapshotSeq = snapshotSeq;
        pendingCoveredSnapshotTurnIds = coveredSnapshotTurnIds;
        pendingCoveredSnapshotSegments = coveredSnapshotSegments;
      } else {
        flushSegmentsThroughSeq(Number.POSITIVE_INFINITY, segHydrationCursor);
        pendingSegmentHydrations = [];
        pendingSnapshotSeq = 0;
        pendingCoveredSnapshotTurnIds.clear();
        pendingCoveredSnapshotSegments.clear();
      }

      if (turnOrderList.length > 0 && store && sessionKey) {
        if (hasMoreEventPages) {
          const deferred: HarnessTurnRecord[] = [];
          for (const incomingTurn of turnOrderList) {
            const state = turnStates.get(incomingTurn.turnId);
            if (state?.started) {
              hydrateTurnFromSnapshot(incomingTurn, false);
            }
            if (!turnStates.get(incomingTurn.turnId)?.settled) {
              deferred.push(incomingTurn);
            }
          }
          pendingDeferredTurns = deferred;
        } else {
          for (const incomingTurn of turnOrderList) {
            hydrateTurnFromSnapshot(incomingTurn, true);
          }
          pendingDeferredTurns = [];
        }
      }

      pruneRetainedTurnBodies();

      if (
        store?.setCommands &&
        sessionKey &&
        page.commandsOmitted !== true &&
        page.commands !== undefined
      ) {
        store.setCommands(sessionKey, page.commands);
      }

      const pin = scope.kind === "card" ? scope.pinnedTurnId : null;
      pendingRequests =
        pin !== null
          ? page.pendingRequests.filter(
              (r) => r.turnId === undefined || r.turnId === pin,
            )
          : [...page.pendingRequests];
      syncPendingRequests(pendingRequests, resolvedByRequestId);

      if (store && sessionKey && page.session?.canSteer !== undefined) {
        store.setSessionCanSteer?.(sessionKey, page.session.canSteer);
      }

      const st = page.session?.state;
      if (store && sessionKey && st) {
        store.setSessionPhase(
          sessionKey,
          pendingRequests.length > 0
            ? "requires_action"
            : st === "running" || st === "starting"
              ? "running"
              : st === "closing"
                ? "cancelling"
                : st === "closed"
                  ? "closed"
                  : st === "failed"
                    ? "error"
                    : "idle",
        );
      }

      return {
        status: page.status,
        resetTriggered,
        needsReloadFromZero: false,
        shouldContinuePolling:
          page.status === "live" && st !== "closed" && st !== "failed",
        nextAfterSeq: cursor,
        knownTurnsVersion,
        ...(knownBaseline !== undefined ? { knownBaseline } : {}),
        appliedEventsCount,
      };
    },
    appendTurnOutputSlice(p) {
      const previousTurn = turnsById.get(p.turnId);
      const existingState = turnStates.get(p.turnId);
      const currentLength = existingState?.slice
        ? existingState.slice.length
        : (existingState?.loadedLength ??
          previousTurn?.outputText?.length ??
          0);

      // Ownership & generation check FIRST (and never materialize unknown turns at offset 0!)
      if (
        destroyed ||
        (p.requestGeneration !== undefined &&
          p.requestGeneration !== requestGeneration) ||
        (p.sessionId !== undefined && p.sessionId !== sessionId) ||
        (p.scope !== undefined && !sameScope(p.scope, scope)) ||
        (p.pinnedTurnId !== undefined &&
          p.pinnedTurnId !== getPinnedTurnId(scope)) ||
        ("pinnedTurnId" in p &&
          p.pinnedTurnId === undefined &&
          getPinnedTurnId(scope) !== undefined) ||
        !inScope(p.turnId) ||
        !previousTurn
      ) {
        return {
          applied: false,
          currentLength,
          nextOffset: currentLength,
        };
      }

      if (
        p.offset < 0 ||
        !Number.isSafeInteger(p.offset) ||
        (p.offset > 0 && currentLength !== p.offset)
      ) {
        return {
          applied: false,
          currentLength,
          nextOffset: currentLength,
        };
      }
      const state = getOrCreateTurnState(p.turnId);
      const attachedInScope = Boolean(
        (store?.appendTurnAssistantSlice || store?.upsertMessageSegment) &&
        (store.readTurnAssistantText || store.readMessageSegmentText) &&
        sessionKey &&
        inScope(p.turnId),
      );
      let outputSlice = state.slice;
      if (!outputSlice) {
        const initialText =
          p.offset > 0 && previousTurn.outputText
            ? previousTurn.outputText
            : "";
        const c = attachedInScope
          ? {
              text: undefined,
              truncated: initialText.length > DEFAULT_MAX_ITEM_CHARS,
            }
          : sliceSurrogateTail(initialText, DEFAULT_MAX_ITEM_CHARS);
        outputSlice = {
          length: p.offset,
          nextByteOffset:
            p.offset > 0
              ? (previousTurn.outputNextByteOffset ??
                encodedUtf8Bytes(initialText))
              : 0,
          tail: c.text,
          truncated: c.truncated,
        };
        state.slice = outputSlice;
      }
      if (p.offset === 0) {
        const c = attachedInScope
          ? {
              text: undefined,
              truncated: p.slice.length > DEFAULT_MAX_ITEM_CHARS,
            }
          : sliceSurrogateTail(p.slice, DEFAULT_MAX_ITEM_CHARS);
        outputSlice.tail = c.text;
        outputSlice.truncated = c.truncated;
        outputSlice.length = p.slice.length;
        outputSlice.nextByteOffset =
          p.nextByteOffset ?? (p.truncated ? encodedUtf8Bytes(p.slice) : 0);
      } else {
        if (attachedInScope) {
          outputSlice.tail = undefined;
          if (outputSlice.length + p.slice.length > DEFAULT_MAX_ITEM_CHARS) {
            outputSlice.truncated = true;
          }
        } else {
          outputSlice.tail = (outputSlice.tail ?? "") + p.slice;
          if (outputSlice.tail.length > DEFAULT_MAX_ITEM_CHARS) {
            clampDetachedTail(outputSlice);
          }
        }
        outputSlice.length += p.slice.length;
        outputSlice.nextByteOffset =
          p.nextByteOffset ??
          (p.truncated
            ? outputSlice.nextByteOffset + encodedUtf8Bytes(p.slice)
            : outputSlice.nextByteOffset);
      }
      state.loadedLength = outputSlice.length;
      const hasMoreRemote = Boolean(p.truncated);
      if (!hasMoreRemote) {
        state.authoritative = true;
      }
      const isTr = Boolean(
        hasMoreRemote ||
        outputSlice.truncated ||
        (outputSlice.tail !== undefined &&
          outputSlice.tail.length > DEFAULT_MAX_ITEM_CHARS),
      );
      const { outputText: prevOutText, ...baseTurn } = previousTurn;
      const updated: HarnessTurnRecord = {
        ...baseTurn,
        ...(!attachedInScope && prevOutText !== undefined
          ? { outputText: prevOutText }
          : {}),
        outputTotalChars: p.totalChars ?? outputSlice.length,
        ...(p.totalBytes !== undefined
          ? { outputByteLength: p.totalBytes }
          : {}),
        outputNextByteOffset: outputSlice.nextByteOffset,
        ...(p.truncated !== undefined || isTr ? { outputTruncated: isTr } : {}),
      };
      turnsById.set(p.turnId, updated);
      if (store && sessionKey && inScope(p.turnId)) {
        ensureTurnStarted(
          p.turnId,
          updated.promptText || undefined,
          Boolean(updated.promptText),
          updated.startedAt,
        );
        const isStreaming =
          updated.completedAt === undefined && updated.stopReason === undefined;
        if (updated.segments?.length && store.upsertMessageSegment) {
          state.segmented = true;
          const hydratedIds = (state.hydratedSegmentIds ??= new Set());
          const sliceStart = p.offset;
          const sliceEnd = p.offset + p.slice.length;
          for (const seg of updated.segments) {
            const segEnd = seg.charOffset + seg.charLength;
            const overlapStart = Math.max(sliceStart, seg.charOffset);
            const overlapEnd = Math.min(sliceEnd, segEnd);
            if (overlapEnd <= overlapStart) continue;
            const subSlice = p.slice.slice(
              overlapStart - sliceStart,
              overlapEnd - sliceStart,
            );
            hydratedIds.add(seg.segmentId);
            store.upsertMessageSegment({
              sessionKey,
              turnId: p.turnId,
              segmentId: seg.segmentId,
              role: "assistant",
              mode: overlapStart === seg.charOffset ? "replace" : "append",
              text: subSlice,
              streaming: isStreaming && overlapEnd < segEnd,
              ...(seg.isClosing ? { isClosing: true } : {}),
            });
          }
        } else if (p.offset === 0) {
          replaceAssistantText(
            p.turnId,
            sliceSurrogateTail(p.slice, DEFAULT_MAX_ITEM_CHARS).text,
            isStreaming,
          );
        } else if (p.slice.length > 0) {
          if (store.appendTurnAssistantSlice) {
            store.appendTurnAssistantSlice({
              sessionKey,
              turnId: p.turnId,
              slice: p.slice,
              streaming: isStreaming,
            });
          } else if (!isStreaming) {
            replaceAssistantText(
              p.turnId,
              clampDetachedTail(outputSlice),
              false,
            );
          } else {
            store.appendMessageDelta({
              sessionKey,
              role: "assistant",
              delta: p.slice,
              turnId: p.turnId,
            });
          }
        }
        syncTruncatedState(
          updated,
          outputSlice.length,
          outputSlice.nextByteOffset,
          hasMoreRemote,
        );
      }
      return {
        applied: true,
        currentLength: outputSlice.length,
        nextOffset: outputSlice.length,
      };
    },
  };
  return adapter;
}
