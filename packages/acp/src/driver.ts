import "./zod-csp-init.js";
import packageInfo from "../package.json" with { type: "json" };
import * as acpV1 from "@agentclientprotocol/sdk";
import { RequestError } from "@agentclientprotocol/sdk";
import * as acpV2 from "@agentclientprotocol/sdk/experimental/v2";
import {
  SessionError,
  type ComposerAttachment,
  type SessionKey,
} from "@pretty-aui/session/composer";
import {
  createConversationStore,
  type ContentBlock,
  type ConversationStore,
  type ConversationStoreOptions,
  type PlanEntryItem,
  type SessionCommandDescriptor,
  type SessionConfigOption,
  type SessionContextOccupancy,
  type SessionTokenUsage,
  type TurnSubmission,
} from "@pretty-aui/session/store";
import {
  findMatchingApprovalOption,
  type ElicitationFieldValue,
  type ElicitationResolution,
  type PermissionOptionItem,
  type PermissionResolution,
} from "@pretty-aui/session/interaction";
import {
  isToolStatusActive,
  normalizeToolStatus,
  type SupplementaryBlock,
  type ToolPresentation,
  type ToolStatus,
} from "@pretty-aui/session/tools";
import {
  type AcpConnector,
  type AcpProtocolPolicy,
  type AcpProtocolVersion,
  type AcpWireStream,
} from "./transport.js";

export const DEFAULT_CANCEL_ACK_TIMEOUT_MS = 15_000;

export interface AcpClientInfo {
  readonly name: string;
  readonly version: string;
  readonly title?: string;
}

export type AcpMcpServer =
  | {
      readonly type: "stdio";
      readonly name: string;
      readonly command: string;
      readonly args?: readonly string[];
      readonly env?: readonly {
        readonly name: string;
        readonly value: string;
      }[];
    }
  | {
      readonly type: "http" | "sse";
      readonly name: string;
      readonly url: string;
      readonly headers?: readonly {
        readonly name: string;
        readonly value: string;
      }[];
    };

export interface AcpSessionOptions {
  readonly cwd: string;
  readonly additionalDirectories?: readonly string[];
  readonly mcpServers?: readonly AcpMcpServer[];
}

export interface AcpSessionSummary {
  readonly sessionId: string;
  readonly title?: string;
  readonly updatedAt?: string;
  readonly cwd?: string;
}

export interface AcpSessionListPage {
  readonly sessions: readonly AcpSessionSummary[];
  readonly nextCursor?: string;
}

export interface AcpAuthMethod {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly type: string;
}

export interface AcpPromptCapabilities {
  readonly image: boolean;
  readonly audio: boolean;
  readonly embeddedContext: boolean;
}

export interface AcpCapabilities {
  readonly listSessions: boolean;
  readonly loadSession: boolean;
  readonly resumeSession: boolean;
  readonly closeSession: boolean;
  readonly deleteSession: boolean;
}

export interface AcpHostHooks {
  readonly terminalAuth?: (method: AcpAuthMethod) => Promise<void>;
}

export interface AcpControllerOptions {
  readonly connector: AcpConnector;
  readonly store?: ConversationStore;
  readonly limits?: ConversationStoreOptions;
  readonly protocol?: AcpProtocolPolicy;
  readonly clientInfo?: AcpClientInfo;
  readonly defaultSession?: AcpSessionOptions;
  readonly newSessionMode?: string;
  readonly modelPreference?: string;
  readonly allowAuthentication?: boolean;
  readonly cancelAckTimeoutMs?: number;
  readonly host?: AcpHostHooks;
}

export type AcpEmbeddedResourceContents =
  | {
      readonly uri: string;
      readonly mimeType?: string;
      readonly text: string;
    }
  | {
      readonly uri: string;
      readonly mimeType?: string;
      readonly blob: string;
    };

export interface AcpEmbeddedResourceBlock {
  readonly type: "resource";
  readonly resource: AcpEmbeddedResourceContents;
}

export type AcpContentBlock = ContentBlock | AcpEmbeddedResourceBlock;

export interface AcpController {
  readonly store: ConversationStore;
  readonly protocolVersion: AcpProtocolVersion | null;
  readonly authMethods: readonly AcpAuthMethod[];
  readonly capabilities: AcpCapabilities;
  readonly promptCapabilities: AcpPromptCapabilities;

  connect(): Promise<void>;
  reconnect(options?: { readonly preserveSessions?: boolean }): Promise<void>;

  newSession(
    options?: AcpSessionOptions,
    select?: boolean,
  ): Promise<SessionKey>;
  openSession(
    remoteSessionId: string,
    options?: AcpSessionOptions & {
      readonly history?: "all" | "none";
      readonly select?: boolean;
    },
  ): Promise<SessionKey>;
  closeSession(sessionKey: SessionKey): Promise<void>;
  deleteSession(remoteSessionId: string): Promise<void>;
  listSessions(cwd?: string, cursor?: string): Promise<AcpSessionListPage>;
  selectSession(sessionKey: SessionKey): void;

  /**
   * Unblocks a wedged `cancelling` or errored session without `reconnect()` and
   * without disturbing concurrent background sessions.
   */
  resetSession(
    sessionKey: SessionKey,
    options?: AcpSessionOptions,
  ): Promise<SessionKey>;

  send(
    sessionKey: SessionKey,
    explicitBlocks?: readonly AcpContentBlock[],
  ): TurnSubmission;
  interrupt(sessionKey: SessionKey, turnId?: string): Promise<void>;
  setConfigOption(
    sessionKey: SessionKey,
    configId: string,
    value: string | boolean,
  ): Promise<void>;

  authenticate(methodId: string): Promise<void>;
  logout(): Promise<void>;
  destroy(): Promise<void>;
}

interface InternalDriverSessionResult {
  readonly sessionId: string;
  readonly configOptions: readonly SessionConfigOption[];
  readonly historyGap?: boolean;
}

interface InternalProtocolDriver {
  readonly version: AcpProtocolVersion;
  readonly agentName: string | undefined;
  readonly authMethods: readonly AcpAuthMethod[];
  readonly capabilities: AcpCapabilities;
  readonly promptCapabilities: AcpPromptCapabilities;
  readonly additionalDirectories: boolean;
  readonly mcp: {
    readonly stdio: boolean;
    readonly http: boolean;
    readonly sse: boolean;
  };
  newSession(options: AcpSessionOptions): Promise<InternalDriverSessionResult>;
  openSession(
    sessionId: string,
    options: AcpSessionOptions,
    history: "all" | "none",
  ): Promise<InternalDriverSessionResult>;
  listSessions(cwd: string, cursor?: string): Promise<AcpSessionListPage>;
  closeSession(sessionId: string): Promise<void>;
  deleteSession(sessionId: string): Promise<void>;
  sendPrompt(
    sessionId: string,
    blocks: readonly AcpContentBlock[],
    onDispatched: () => void,
    onWriteFailed: (err: unknown) => void,
    onRpcAcknowledged: (response: unknown) => void,
  ): Promise<unknown>;
  cancel(sessionId: string): Promise<void>;
  setConfigOption(
    sessionId: string,
    configId: string,
    value: string | boolean,
  ): Promise<readonly SessionConfigOption[]>;
  authenticate(method: AcpAuthMethod): Promise<void>;
  logout(): Promise<void>;
  close(reason?: unknown): Promise<void>;
}

interface ActiveTurnContext {
  readonly sessionKey: SessionKey;
  readonly remoteSessionId: string;
  readonly turnId: string;
  readonly userMessageId: string | null;
  readonly hasLockedDraft: boolean;
  readonly generation: number;
  dispatched: boolean;
  promptRpcResolved: boolean;
  sawTurnProgress: boolean;
  firstTokenStamped?: boolean;
  earlyIdleStopReason: string | null;
  remoteTurnId: string | undefined;
  writeError: unknown;
  readonly rejectDispatched: (err: unknown) => void;
  readonly resolveSettled: (stopReason: string) => void;
  readonly rejectSettled: (err: unknown) => void;
}

interface TombstoneEntry {
  readonly generation: number;
  closeConfirmed: boolean;
}

interface ReplaySessionState {
  readonly generation: number;
  currentTurnId: string | null;
  lastRole: "user" | "assistant" | "thought" | null;
  turnSeq: number;
}

interface ConfigFieldOrderState {
  latestClientReqSeq: number;
  pendingClientReqSeq: number | null;
  appliedSeq: number;
}

interface SessionConfigOrderState {
  nextSeq: number;
  latestStructureSeq: number;
  readonly fields: Map<string, ConfigFieldOrderState>;
}

export function createAcpController(
  options: AcpControllerOptions,
): AcpController {
  const store = options.store ?? createConversationStore(options.limits);
  if (
    typeof options.connector.maxMessageBytes === "number" &&
    options.connector.maxMessageBytes > 0 &&
    store.composer.maxTransportFrameChars === undefined
  ) {
    store.composer.setMaxTransportFrameChars(options.connector.maxMessageBytes);
  }
  const protocolPolicy: AcpProtocolPolicy = options.protocol ?? "auto";
  const allowAuthentication = options.allowAuthentication ?? true;
  const cancelAckTimeoutMs = Math.max(
    50,
    options.cancelAckTimeoutMs ?? DEFAULT_CANCEL_ACK_TIMEOUT_MS,
  );
  const clientInfo: AcpClientInfo = options.clientInfo ?? {
    name: "pretty-aui",
    version: packageInfo.version,
  };

  let driver: InternalProtocolDriver | null = null;
  let restoringDriver: InternalProtocolDriver | null = null;
  let connectAbort: AbortController | null = null;
  let connectionGeneration = 0;
  let nextControllerTurnSeq = 1;
  let destroyed = false;

  const sessionOptionsByKey = new Map<SessionKey, AcpSessionOptions>();
  const activeTurnsByKey = new Map<SessionKey, ActiveTurnContext>();
  const postCancelReplacementGuard = new Set<SessionKey>();
  const inFlightOpensByRemoteId = new Map<string, Promise<SessionKey>>();
  const preservingHistory = new Map<SessionKey, number>();
  const restoringSessions = new Map<SessionKey, number>();
  const replayByKey = new Map<SessionKey, ReplaySessionState>();
  const configOrderByKey = new Map<SessionKey, SessionConfigOrderState>();
  const terminalDecoders = new Map<string, TextDecoder>();
  const cancelTimersByKey = new Map<
    SessionKey,
    ReturnType<typeof setTimeout>
  >();
  const retiredTombstones = new Map<string, TombstoneEntry>();

  const ensureConfigOrderState = (
    sessionKey: SessionKey,
  ): SessionConfigOrderState => {
    let state = configOrderByKey.get(sessionKey);
    if (!state) {
      state = {
        nextSeq: 0,
        latestStructureSeq: 0,
        fields: new Map(),
      };
      configOrderByKey.set(sessionKey, state);
    }
    return state;
  };

  const ensureConfigFieldOrder = (
    state: SessionConfigOrderState,
    optionId: string,
  ): ConfigFieldOrderState => {
    let field = state.fields.get(optionId);
    if (!field) {
      field = {
        latestClientReqSeq: 0,
        pendingClientReqSeq: null,
        appliedSeq: 0,
      };
      state.fields.set(optionId, field);
    }
    return field;
  };

  const clearSessionConfigState = (sessionKey: SessionKey): void => {
    configOrderByKey.delete(sessionKey);
  };

  const resetAndSetConfigOptions = (
    sessionKey: SessionKey,
    opts: readonly SessionConfigOption[],
  ): void => {
    configOrderByKey.delete(sessionKey);
    store.setConfigOptions(sessionKey, opts);
  };

  const isSessionRestoring = (sessionKey: SessionKey): boolean => {
    if (restoringSessions.get(sessionKey) === connectionGeneration) return true;
    if (preservingHistory.get(sessionKey) === connectionGeneration) return true;
    const rep = replayByKey.get(sessionKey);
    return rep !== undefined && rep.generation === connectionGeneration;
  };

  const clearTerminalDecodersForSession = (sessionKey: SessionKey): void => {
    const prefix = `${sessionKey}\u0000`;
    for (const k of [...terminalDecoders.keys()]) {
      if (k.startsWith(prefix)) terminalDecoders.delete(k);
    }
  };

  const runWithReplayLoad = async <T>(
    sessionKey: SessionKey,
    expectedGeneration: number,
    fn: () => Promise<T>,
  ): Promise<T> => {
    const entry: ReplaySessionState = {
      generation: expectedGeneration,
      currentTurnId: null,
      lastRole: null,
      turnSeq: 0,
    };
    replayByKey.set(sessionKey, entry);
    try {
      return await fn();
    } finally {
      if (replayByKey.get(sessionKey) === entry) {
        replayByKey.delete(sessionKey);
        if (!destroyed && connectionGeneration === expectedGeneration) {
          const meta = store.getSessionMeta(sessionKey);
          if (meta) {
            const turnToSettle = entry.currentTurnId ?? meta.activeTurnId;
            if (turnToSettle) {
              store.settleTurn({
                sessionKey,
                turnId: turnToSettle,
                status: "completed",
              });
            } else if (meta.hasStreamingMessages) {
              store.settleTurn({
                sessionKey,
                turnId: "replay_init",
                status: "completed",
              });
            }
          }
        }
      }
    }
  };

  const clearCancelTimer = (sessionKey: SessionKey): void => {
    const t = cancelTimersByKey.get(sessionKey);
    if (t !== undefined) {
      clearTimeout(t);
      cancelTimersByKey.delete(sessionKey);
    }
  };

  const isRetiredRemoteSession = (remoteSessionId: string): boolean => {
    const tomb = retiredTombstones.get(remoteSessionId);
    if (!tomb) return false;
    return tomb.generation === connectionGeneration && !tomb.closeConfirmed;
  };

  const resolveLiveSessionKey = (
    remoteSessionId: string,
  ): SessionKey | null => {
    if (isRetiredRemoteSession(remoteSessionId)) {
      return null;
    }
    return store.findSessionKeyByRemoteId(remoteSessionId);
  };

  const handlePermissionRequest = async (
    remoteSessionId: string,
    version: AcpProtocolVersion,
    rawParams: unknown,
    sourceGeneration: number,
  ): Promise<{
    outcome:
      { outcome: "selected"; optionId: string } | { outcome: "cancelled" };
  }> => {
    if (destroyed || sourceGeneration !== connectionGeneration) {
      return { outcome: { outcome: "cancelled" } };
    }
    if (isRetiredRemoteSession(remoteSessionId)) {
      store.emitDiagnostic({
        code: "STALE_SESSION_STATE",
        sessionId: remoteSessionId,
      });
      return { outcome: { outcome: "cancelled" } };
    }
    const sessionKey = resolveLiveSessionKey(remoteSessionId);
    if (!sessionKey) {
      return { outcome: { outcome: "cancelled" } };
    }
    const activeForPerm = activeTurnsByKey.get(sessionKey);
    if (activeForPerm && activeForPerm.dispatched) {
      activeForPerm.sawTurnProgress = true;
      postCancelReplacementGuard.delete(sessionKey);
    }

    const params = isRecord(rawParams) ? rawParams : {};
    const toolCall = isRecord(params["toolCall"]) ? params["toolCall"] : {};
    const title =
      version === 2
        ? (asString(params["title"]) ?? "Permission required")
        : (asString(toolCall["title"]) ??
          asString(params["title"]) ??
          "Permission required");
    const description = asString(params["description"]);
    const optionsList = normalizePermissionOptions(params["options"]);

    const reg = store.registerInteraction({
      sessionKey,
      interaction: {
        type: "permission",
        sessionId: remoteSessionId,
        title,
        ...(description !== undefined ? { description } : {}),
        options: optionsList,
      },
    });

    const resolved = await reg.resolution;
    if (resolved.type !== "permission") {
      return { outcome: { outcome: "cancelled" } };
    }
    const d: PermissionResolution = resolved.decision;
    if (d.outcome === "selected") {
      return { outcome: { outcome: "selected", optionId: d.optionId } };
    }
    if (d.outcome === "approved") {
      const allowOpt = findMatchingApprovalOption(
        optionsList,
        d.rememberForSession,
      );
      if (allowOpt) {
        return { outcome: { outcome: "selected", optionId: allowOpt.id } };
      }
      return { outcome: { outcome: "cancelled" } };
    }
    if (d.outcome === "denied") {
      const rejectOpt = optionsList.find((o) => o.kind.startsWith("reject"));
      if (rejectOpt) {
        return { outcome: { outcome: "selected", optionId: rejectOpt.id } };
      }
    }
    return { outcome: { outcome: "cancelled" } };
  };

  const handleElicitationRequest = async (
    remoteSessionId: string | undefined,
    rawParams: unknown,
    sourceGeneration: number,
  ): Promise<
    | { action: "accept"; content?: Record<string, ElicitationFieldValue> }
    | { action: "decline" | "cancel" }
  > => {
    if (destroyed || sourceGeneration !== connectionGeneration) {
      return { action: "cancel" };
    }
    if (remoteSessionId && isRetiredRemoteSession(remoteSessionId)) {
      store.emitDiagnostic({
        code: "STALE_SESSION_STATE",
        sessionId: remoteSessionId,
      });
      return { action: "cancel" };
    }

    const sessionKey = remoteSessionId
      ? resolveLiveSessionKey(remoteSessionId)
      : store.activeSessionKey;
    if (!sessionKey) {
      return { action: "cancel" };
    }
    const activeForElic = activeTurnsByKey.get(sessionKey);
    if (activeForElic && activeForElic.dispatched) {
      activeForElic.sawTurnProgress = true;
      postCancelReplacementGuard.delete(sessionKey);
    }

    const params = isRecord(rawParams) ? rawParams : {};
    const mode =
      params["mode"] === "form" || params["mode"] === "url"
        ? params["mode"]
        : "unknown";
    const elicitationId = asString(params["elicitationId"]);
    const message =
      asString(params["message"]) ?? "Additional information requested";
    const url = asHttpUrl(params["url"]);
    const requestedSchema = isRecord(params["requestedSchema"])
      ? params["requestedSchema"]
      : undefined;

    const reg = store.registerInteraction({
      sessionKey,
      interaction: {
        type: "elicitation",
        sessionId:
          remoteSessionId ??
          store.getSessionMeta(sessionKey)?.remoteSessionId ??
          "",
        mode,
        message,
        ...(elicitationId !== undefined ? { elicitationId } : {}),
        ...(url !== undefined ? { url } : {}),
        ...(requestedSchema !== undefined ? { requestedSchema } : {}),
      },
    });

    const resolved = await reg.resolution;
    if (resolved.type !== "elicitation") {
      return { action: "cancel" };
    }
    const dec: ElicitationResolution = resolved.decision;
    if (dec.action !== "accept") {
      return { action: dec.action };
    }
    if (!dec.content) {
      return { action: "accept" };
    }
    const cleanContent: Record<string, ElicitationFieldValue> = {};
    for (const [k, v] of Object.entries(dec.content)) {
      cleanContent[k] = Array.isArray(v) ? [...v] : v;
    }
    return { action: "accept", content: cleanContent };
  };

  const handleSessionUpdate = (
    remoteSessionId: string,
    rawUpdate: unknown,
    version: AcpProtocolVersion,
    sourceGeneration: number,
  ): void => {
    if (
      destroyed ||
      sourceGeneration !== connectionGeneration ||
      !isRecord(rawUpdate)
    ) {
      return;
    }
    if (isRetiredRemoteSession(remoteSessionId)) {
      store.emitDiagnostic({
        code: "STALE_SESSION_STATE",
        sessionId: remoteSessionId,
      });
      return;
    }
    const sessionKey = resolveLiveSessionKey(remoteSessionId);
    if (!sessionKey) return;

    const kind = asString(rawUpdate["sessionUpdate"]);
    if (!kind) return;
    if (
      preservingHistory.get(sessionKey) === sourceGeneration &&
      kind !== "session_info_update" &&
      kind !== "config_options_update" &&
      kind !== "config_option_update" &&
      kind !== "current_mode_update"
    )
      return;

    if (kind === "state_update" && version === 2) {
      const state = asString(rawUpdate["state"]);
      if (state === "running" || state === "requires_action") {
        const activeTurn = activeTurnsByKey.get(sessionKey);
        if (activeTurn && activeTurn.dispatched) {
          const updateTurnId = asString(rawUpdate["turnId"]);
          if (
            updateTurnId === undefined ||
            activeTurn.remoteTurnId === undefined ||
            updateTurnId === activeTurn.remoteTurnId
          ) {
            activeTurn.sawTurnProgress = true;
            if (updateTurnId && !activeTurn.remoteTurnId) {
              activeTurn.remoteTurnId = updateTurnId;
            }
            postCancelReplacementGuard.delete(sessionKey);
          }
        }
        return;
      }
      if (state === "idle") {
        const meta = store.getSessionMeta(sessionKey);
        if (!meta) return;

        // 1. If session is in `cancelling` fence, consume fence acknowledgement!
        if (meta.cancellingFenceCount > 0) {
          const nextFence = meta.cancellingFenceCount - 1;
          store.setCancellingFence(sessionKey, nextFence);
          if (nextFence === 0) {
            clearCancelTimer(sessionKey);
            if (meta.phase === "cancelling") {
              store.setSessionPhase(sessionKey, "idle");
            }
          }
          return;
        }

        // 2. Duplicate/uncorrelated `idle` protection:
        //    - Ignore if no active turn exists or prompt hasn't even dispatched (`UNCORRELATED_IDLE_IGNORED`).
        //    - Ignore if `update.turnId` mismatches a known `remoteTurnId`.
        //    - Ignore ambiguous post-cancellation duplicate `idle` arriving before replacement turn acknowledges or emits progress.
        const activeTurn = activeTurnsByKey.get(sessionKey);
        const updateTurnId = asString(rawUpdate["turnId"]);
        if (
          !activeTurn ||
          !activeTurn.dispatched ||
          (updateTurnId !== undefined &&
            activeTurn.remoteTurnId !== undefined &&
            updateTurnId !== activeTurn.remoteTurnId)
        ) {
          store.emitDiagnostic({
            code: "UNCORRELATED_IDLE_IGNORED",
            sessionKey,
            sessionId: remoteSessionId,
          });
          return;
        }
        if (
          !activeTurn.promptRpcResolved &&
          !activeTurn.sawTurnProgress &&
          postCancelReplacementGuard.has(sessionKey) &&
          (updateTurnId === undefined || activeTurn.remoteTurnId === undefined)
        ) {
          postCancelReplacementGuard.delete(sessionKey);
          store.emitDiagnostic({
            code: "UNCORRELATED_IDLE_IGNORED",
            sessionKey,
            sessionId: remoteSessionId,
          });
          return;
        }

        const stopReason = asString(rawUpdate["stopReason"]) ?? "end_turn";
        postCancelReplacementGuard.delete(sessionKey);
        if (activeTurn.promptRpcResolved) {
          activeTurnsByKey.delete(sessionKey);
          activeTurn.resolveSettled(stopReason);
        } else {
          // Valid early v2 completion while empty prompt RPC ack is still in flight!
          activeTurn.earlyIdleStopReason = stopReason;
        }
      }
      return;
    }

    const markActiveTurnProgress = (): void => {
      const active = activeTurnsByKey.get(sessionKey);
      if (active && active.dispatched) {
        active.sawTurnProgress = true;
        postCancelReplacementGuard.delete(sessionKey);
      }
    };

    const activeReplay = replayByKey.get(sessionKey);
    const isReplay =
      activeReplay !== undefined &&
      activeReplay.generation === sourceGeneration;

    const ensureReplayTurn = (
      role: "user" | "assistant" | "thought",
    ): string | undefined => {
      const rep = isReplay ? activeReplay : undefined;
      if (!rep) return undefined;
      if (role === "user") {
        if (!rep.currentTurnId || rep.lastRole !== "user") {
          if (rep.currentTurnId) {
            store.settleTurn({
              sessionKey,
              turnId: rep.currentTurnId,
              status: "completed",
            });
          }
          rep.currentTurnId = `replay_turn_${++rep.turnSeq}`;
          store.beginTurn({ sessionKey, turnId: rep.currentTurnId });
        }
      } else if (!rep.currentTurnId) {
        rep.currentTurnId = `replay_turn_${++rep.turnSeq}`;
        store.beginTurn({ sessionKey, turnId: rep.currentTurnId });
      }
      rep.lastRole = role;
      return rep.currentTurnId;
    };
    const metaObj = isRecord(rawUpdate["_meta"])
      ? rawUpdate["_meta"]
      : undefined;
    const timingObj =
      metaObj && isRecord(metaObj["timing"]) ? metaObj["timing"] : undefined;

    const isUsageUpdateKind =
      kind === "usage_update" ||
      kind === "_usage_update" ||
      kind === "session_usage_update" ||
      kind === "_session_usage_update" ||
      kind === "context_occupancy_update" ||
      kind === "_context_occupancy_update";

    const rawUsage = rawUpdate["usage"] ?? metaObj?.["usage"];
    const rawOccupancy =
      rawUpdate["contextOccupancy"] ??
      metaObj?.["contextOccupancy"] ??
      (isUsageUpdateKind ? rawUpdate : undefined);
    if (rawUsage !== undefined || rawOccupancy !== undefined) {
      const usage =
        rawUsage !== undefined
          ? parseWireTokenUsage(
              rawUsage,
              rawUpdate["scope"] === "turn" ? "turn" : "session",
            )
          : undefined;
      const contextOccupancy =
        rawOccupancy !== undefined
          ? parseWireContextOccupancy(rawOccupancy)
          : undefined;
      if (usage || contextOccupancy) {
        store.setSessionTelemetry(sessionKey, {
          ...(usage ? { usage } : {}),
          ...(contextOccupancy ? { contextOccupancy } : {}),
        });
      }
    }

    if (isUsageUpdateKind) {
      return;
    }

    if (
      kind === "agent_message_chunk" ||
      kind === "agent_thought_chunk" ||
      kind === "user_message_chunk"
    ) {
      const text = extractChunkText(rawUpdate["content"]);
      const msgId = asString(rawUpdate["messageId"]);
      if (kind !== "user_message_chunk") {
        markActiveTurnProgress();
      }
      if (text.length === 0) return;
      const role: "user" | "assistant" | "thought" =
        kind === "user_message_chunk"
          ? "user"
          : kind === "agent_thought_chunk"
            ? "thought"
            : "assistant";
      if (role === "user" && !isReplay && activeTurnsByKey.has(sessionKey)) {
        return;
      }
      const activeTurnForChunk = activeTurnsByKey.get(sessionKey);
      const needsFirstTokenClock =
        !isReplay &&
        role !== "user" &&
        (!activeTurnForChunk || !activeTurnForChunk.firstTokenStamped);
      const replayTurnId = ensureReplayTurn(role);
      const explicitTs = asFiniteTimestamp(
        timingObj?.["firstTokenAt"] ?? timingObj?.["timestampMs"],
      );
      const timestampMs =
        explicitTs ?? (needsFirstTokenClock ? Date.now() : undefined);
      if (timestampMs !== undefined && activeTurnForChunk) {
        activeTurnForChunk.firstTokenStamped = true;
      }
      store.appendMessageDelta({
        sessionKey,
        role,
        delta: text,
        ...(replayTurnId !== undefined ? { turnId: replayTurnId } : {}),
        ...(msgId !== undefined ? { messageId: msgId } : {}),
        ...(timestampMs !== undefined ? { timestampMs } : {}),
      });
      return;
    }

    if (
      kind === "agent_message" ||
      kind === "agent_thought" ||
      kind === "user_message" ||
      kind === "message"
    ) {
      const text = extractChunkText(rawUpdate["content"]);
      const msgId = asString(rawUpdate["messageId"]);
      const role: "user" | "assistant" | "thought" =
        kind === "agent_thought"
          ? "thought"
          : kind === "user_message"
            ? "user"
            : kind === "message"
              ? rawUpdate["role"] === "user"
                ? "user"
                : rawUpdate["role"] === "thought"
                  ? "thought"
                  : "assistant"
              : "assistant";
      if (role !== "user") {
        markActiveTurnProgress();
      } else if (!isReplay && activeTurnsByKey.has(sessionKey)) {
        return;
      }
      const replayTurnId = ensureReplayTurn(role);
      store.replaceMessageText({
        sessionKey,
        role,
        text,
        ...(replayTurnId !== undefined ? { turnId: replayTurnId } : {}),
        ...(msgId !== undefined ? { messageId: msgId } : {}),
        streaming:
          typeof rawUpdate["streaming"] === "boolean"
            ? rawUpdate["streaming"]
            : role !== "user" && activeTurnsByKey.has(sessionKey),
        clearIfEmpty: true,
      });
      return;
    }

    if (
      kind === "tool_call" ||
      kind === "tool_call_update" ||
      kind === "tool_call_content_chunk"
    ) {
      const toolCallId = asString(rawUpdate["toolCallId"]);
      if (!toolCallId) return;
      markActiveTurnProgress();
      const replayTurnId = ensureReplayTurn("assistant");
      const projected = projectAcpToolUpdate(
        toolCallId,
        rawUpdate,
        kind,
        !isReplay,
      );
      store.upsertToolCall(sessionKey, {
        ...projected,
        ...(replayTurnId !== undefined ? { turnId: replayTurnId } : {}),
      });
      return;
    }

    if (kind === "terminal_update" || kind === "terminal_output_chunk") {
      const terminalId = asString(rawUpdate["terminalId"]);
      if (!terminalId) return;
      markActiveTurnProgress();
      const replayTurnId = ensureReplayTurn("assistant");
      const cmd = Array.isArray(rawUpdate["command"])
        ? rawUpdate["command"]
            .filter((x): x is string => typeof x === "string")
            .join(" ")
        : asString(rawUpdate["command"]);
      const maxB64Chars = options.connector.maxMessageBytes * 2;
      const b64 =
        kind === "terminal_output_chunk"
          ? asWirePayloadString(rawUpdate["data"], maxB64Chars)
          : isRecord(rawUpdate["output"])
            ? asWirePayloadString(rawUpdate["output"]["data"], maxB64Chars)
            : undefined;
      const exited =
        Object.prototype.hasOwnProperty.call(rawUpdate, "exitStatus") &&
        rawUpdate["exitStatus"] !== null;
      const hasExplicitOutput =
        kind === "terminal_update" &&
        Object.prototype.hasOwnProperty.call(rawUpdate, "output");
      const decKey = `${sessionKey}\u0000${terminalId}`;
      let decoded: string | undefined;
      let terminalOutputMode: "append" | "replace" = "append";
      if (kind === "terminal_output_chunk") {
        let decoder = terminalDecoders.get(decKey);
        if (b64 !== undefined) {
          if (!decoder) {
            decoder = new TextDecoder("utf-8");
            terminalDecoders.set(decKey, decoder);
          }
          decoded = decodeBase64Bytes(b64, decoder, !exited);
          if (exited) terminalDecoders.delete(decKey);
        }
      } else if (hasExplicitOutput) {
        terminalDecoders.delete(decKey);
        terminalOutputMode = "replace";
        decoded =
          b64 !== undefined
            ? decodeBase64Bytes(b64, new TextDecoder("utf-8"), false)
            : "";
      } else if (exited) {
        const decoder = terminalDecoders.get(decKey);
        if (decoder) {
          const tail = decoder.decode(new Uint8Array(0), { stream: false });
          if (tail.length > 0) decoded = tail;
          terminalDecoders.delete(decKey);
        }
      }
      const exitStatusObj = isRecord(rawUpdate["exitStatus"])
        ? rawUpdate["exitStatus"]
        : undefined;
      const exitCode =
        typeof exitStatusObj?.["exitCode"] === "number"
          ? exitStatusObj["exitCode"]
          : typeof rawUpdate["exitStatus"] === "number"
            ? rawUpdate["exitStatus"]
            : undefined;
      const exitSignal = asString(exitStatusObj?.["signal"]);
      const termCwd = asString(rawUpdate["cwd"]);
      const nowTs = !isReplay ? Date.now() : undefined;
      store.upsertToolCall(sessionKey, {
        toolCallId: `terminal:${terminalId}`,
        ...(replayTurnId !== undefined ? { turnId: replayTurnId } : {}),
        ...(cmd !== undefined ? { title: cmd } : {}),
        toolKind: "terminal",
        status: exited
          ? (exitCode !== undefined && exitCode !== 0) ||
            (exitSignal !== undefined && exitSignal.length > 0)
            ? "failed"
            : "completed"
          : "in_progress",
        ...(nowTs !== undefined && !exited ? { startedAt: nowTs } : {}),
        ...(nowTs !== undefined && exited ? { completedAt: nowTs } : {}),
        presentation: {
          kind: "terminal",
          ...(cmd !== undefined ? { command: cmd } : {}),
          ...(termCwd !== undefined ? { cwd: termCwd } : {}),
          ...(exitCode !== undefined ? { exitCode } : {}),
          ...(exitSignal !== undefined ? { signal: exitSignal } : {}),
        },
        ...(decoded !== undefined
          ? {
              outputMode: terminalOutputMode,
              outputText: decoded,
            }
          : {}),
      });
      return;
    }

    if (kind === "plan" || kind === "plan_update") {
      markActiveTurnProgress();
      const replayTurnId = ensureReplayTurn("assistant");
      const planObj = isRecord(rawUpdate["plan"])
        ? rawUpdate["plan"]
        : rawUpdate;
      const rawEntries = Array.isArray(planObj["entries"])
        ? planObj["entries"]
        : [];
      const entries: PlanEntryItem[] = [];
      for (const item of rawEntries.slice(0, 256)) {
        if (!isRecord(item)) continue;
        const content = asString(item["content"]) ?? "";
        const status = asString(item["status"]) ?? "pending";
        const priority = asString(item["priority"]);
        entries.push({
          content,
          status,
          ...(priority !== undefined ? { priority } : {}),
        });
      }
      store.updatePlan(sessionKey, entries, replayTurnId);
      return;
    }

    if (kind === "available_commands_update") {
      const cmds = normalizeCommands(rawUpdate["availableCommands"]);
      store.setCommands(sessionKey, cmds);
      return;
    }

    if (kind === "config_option_update" || kind === "config_options_update") {
      const opts = normalizeConfigOptions(rawUpdate["configOptions"]);
      if (opts.length > 0) {
        const meta = store.getSessionMeta(sessionKey);
        if (meta) {
          const state = ensureConfigOrderState(sessionKey);
          const notifSeq = ++state.nextSeq;
          state.latestStructureSeq = notifSeq;
          const currentById = new Map(
            meta.configOptions.map((o) => [o.id, o] as const),
          );
          const merged = opts.map((inc) => {
            const f = ensureConfigFieldOrder(state, inc.id);
            const cur = currentById.get(inc.id);
            if (f.pendingClientReqSeq !== null) {
              return cur
                ? {
                    ...inc,
                    currentValue: cur.currentValue,
                  }
                : inc;
            }
            if (!cur || !areConfigOptionsEqual(cur, inc)) {
              f.appliedSeq = notifSeq;
            }
            return inc;
          });
          store.setConfigOptions(sessionKey, merged);
        }
      }
      return;
    }

    if (kind === "session_info_update") {
      if (Object.prototype.hasOwnProperty.call(rawUpdate, "title")) {
        store.setSessionTitle(sessionKey, asString(rawUpdate["title"]));
      }
      return;
    }

    if (kind === "current_mode_update") {
      const modeId = asString(rawUpdate["currentModeId"]);
      if (modeId) {
        const meta = store.getSessionMeta(sessionKey);
        if (meta) {
          const state = ensureConfigOrderState(sessionKey);
          const modeField = ensureConfigFieldOrder(state, "mode");
          if (modeField.pendingClientReqSeq === null) {
            modeField.appliedSeq = ++state.nextSeq;
            const updated = meta.configOptions.map((opt) =>
              opt.id === "mode" ? { ...opt, currentValue: modeId } : opt,
            );
            store.setConfigOptions(sessionKey, updated);
          }
        }
      }
    }
  };

  const handleUnexpectedDisconnect = (sourceGeneration: number): void => {
    if (destroyed || sourceGeneration !== connectionGeneration) return;
    driver = null;
    restoringDriver = null;
    inFlightOpensByRemoteId.clear();
    terminalDecoders.clear();
    preservingHistory.clear();
    restoringSessions.clear();
    replayByKey.clear();
    for (const [sk, active] of [...activeTurnsByKey.entries()]) {
      activeTurnsByKey.delete(sk);
      const err =
        !active.dispatched && active.writeError instanceof SessionError
          ? active.writeError
          : new SessionError(
              "TURN_INTERRUPTED",
              "Connection closed before the turn completed",
              {
                phase: "prompt",
                retryable: !active.dispatched,
                accepted: active.dispatched,
                completionUnknown: active.dispatched,
              },
            );
      if (!active.dispatched) {
        store.abortTurn({
          sessionKey: sk,
          turnId: active.turnId,
          userMessageId: active.userMessageId,
        });
        if (active.hasLockedDraft) {
          store.composer.abortSend(sk, {
            definitelyNotDelivered: true,
            moveToRecoverable: true,
            errorCode: err.code,
            errorMessage: err.message,
          });
        }
        active.rejectDispatched(err);
      } else {
        store.settleTurn({
          sessionKey: sk,
          turnId: active.turnId,
          status: "failed",
          diagnostic: err.message,
          completedAt: Date.now(),
          ...(err.completionUnknown ? { deliveryUncertain: true } : {}),
          nextSessionPhase: "error",
        });
      }
      active.rejectSettled(err);
    }
    for (const sk of cancelTimersByKey.keys()) {
      clearCancelTimer(sk);
    }
    for (const summary of store.getSessionSummaries()) {
      store.revokeSessionInteractions(summary.sessionKey);
    }
    store.setConnectionState({ phase: "error" });
    store.emitError(
      new SessionError("CONNECTION_CLOSED", "ACP transport disconnected", {
        phase: "transport",
        retryable: true,
      }),
    );
  };

  const openNegotiatedDriver = async (
    signal: AbortSignal,
    attemptGeneration: number,
  ): Promise<InternalProtocolDriver> => {
    const openAttempt = async (
      version: AcpProtocolVersion,
      attempt: number,
    ): Promise<AcpWireStream> =>
      options.connector.open({
        protocol: version,
        attempt,
        signal,
      });

    if (protocolPolicy === 1) {
      const stream = await openAttempt(1, 1);
      return connectV1Driver(stream, attemptGeneration);
    }
    if (protocolPolicy === 2) {
      const stream = await openAttempt(2, 1);
      return connectV2Driver(stream, attemptGeneration);
    }

    // `"auto"`: probe v2 on attempt 1; if agent negotiates version 1, close probe cleanly
    // without emitting disconnect errors and open a fresh v1 transport on attempt 2!
    const probeStream = await openAttempt(2, 1);
    const observed = observeInitializeVersion(probeStream);
    try {
      return await connectV2Driver(observed.stream, attemptGeneration);
    } catch (err) {
      if (observed.getNegotiatedVersion() !== 1) {
        throw err;
      }
      await closeWireStreamQuietly(probeStream);
      const v1Stream = await openAttempt(1, 2);
      return connectV1Driver(v1Stream, attemptGeneration);
    }
  };

  const connectV2Driver = async (
    rawStream: AcpWireStream,
    attemptGeneration: number,
  ): Promise<InternalProtocolDriver> => {
    const dispatchTracked = trackPromptWireDispatch(rawStream);
    const stream = dispatchTracked.stream;
    let reportDisconnect = false;
    const app = acpV2
      .client({ name: clientInfo.name })
      .onRequest(
        acpV2.methods.client.session.requestPermission,
        async ({ params }) =>
          handlePermissionRequest(
            params.sessionId,
            2,
            params as unknown,
            attemptGeneration,
          ),
      )
      .onRequest(acpV2.methods.client.elicitation.create, async ({ params }) =>
        handleElicitationRequest(
          "sessionId" in params && typeof params.sessionId === "string"
            ? params.sessionId
            : undefined,
          params as unknown,
          attemptGeneration,
        ),
      )
      .onNotification(acpV2.methods.client.session.update, ({ params }) => {
        handleSessionUpdate(
          params.sessionId,
          params.update,
          2,
          attemptGeneration,
        );
      })
      .onNotification(
        acpV2.methods.client.elicitation.complete,
        ({ params }) => {
          if (destroyed || attemptGeneration !== connectionGeneration) return;
          store.completeElicitationById(params.elicitationId);
        },
      );

    const connection = app.connect(stream as acpV2.Stream);
    void connection.closed.then(() => {
      if (reportDisconnect) handleUnexpectedDisconnect(attemptGeneration);
    });

    let response: acpV2.InitializeResponse;
    try {
      response = await connection.agent.request(
        acpV2.methods.agent.initialize,
        {
          protocolVersion: 2,
          info: {
            name: clientInfo.name,
            version: clientInfo.version,
            ...(clientInfo.title ? { title: clientInfo.title } : {}),
          },
          capabilities: {
            auth: { ...(options.host?.terminalAuth ? { terminal: {} } : {}) },
            elicitation: { form: {}, url: {} },
          },
        },
      );
      if (connection.signal.aborted) throw connection.signal.reason;
    } catch (cause) {
      connection.close(cause);
      throw new SessionError(
        "INITIALIZE_REJECTED",
        "ACP v2 initialization failed",
        { cause, protocol: 2, phase: "initialize", retryable: true },
      );
    }

    if (response.protocolVersion !== 2) {
      connection.close();
      throw new SessionError(
        "PROTOCOL_VERSION_MISMATCH",
        `Requested ACP v2 but agent selected v${response.protocolVersion}`,
        { protocol: 2, phase: "initialize" },
      );
    }
    if (response.capabilities?.session == null) {
      connection.close();
      throw new SessionError(
        "CAPABILITY_REQUIRED",
        "ACP v2 agent does not advertise session capabilities",
        { protocol: 2, phase: "initialize" },
      );
    }

    const sc = response.capabilities.session;
    const authMethods = normalizeAuthMethods(response.authMethods);
    const agentName = response.info.title ?? response.info.name;
    reportDisconnect = true;

    const drv: InternalProtocolDriver = {
      version: 2,
      agentName,
      authMethods,
      capabilities: {
        listSessions: true,
        loadSession: true,
        resumeSession: true,
        closeSession: true,
        deleteSession: sc.delete != null,
      },
      promptCapabilities: {
        image: sc.prompt?.image != null,
        audio: sc.prompt?.audio != null,
        embeddedContext: sc.prompt?.embeddedContext != null,
      },
      additionalDirectories: sc.additionalDirectories != null,
      mcp: {
        stdio: sc.mcp?.stdio != null,
        http: sc.mcp?.http != null,
        sse: false,
      },
      async newSession(sessOpts) {
        validateSessionOpts(sessOpts, drv, "session/new");
        const res = await wrapSessionRpc(
          () =>
            connection.agent.request(
              acpV2.methods.agent.session.new,
              toV2SessionReq(sessOpts),
            ),
          2,
          "session/new",
          allowAuthentication,
        );
        return {
          sessionId: res.sessionId,
          configOptions: normalizeConfigOptions(res.configOptions),
        };
      },
      async openSession(sessionId, sessOpts, history) {
        validateSessionOpts(sessOpts, drv, "session/open");
        const res = await wrapSessionRpc(
          () =>
            connection.agent.request(acpV2.methods.agent.session.resume, {
              ...toV2SessionReq(sessOpts),
              sessionId,
              ...(history === "all"
                ? { replayFrom: { type: "start" as const } }
                : {}),
            }),
          2,
          "session/open",
          allowAuthentication,
        );
        return {
          sessionId,
          configOptions: normalizeConfigOptions(res.configOptions),
        };
      },
      async listSessions(cwd, cursor) {
        const res = await connection.agent.request(
          acpV2.methods.agent.session.list,
          { cwd, ...(cursor ? { cursor } : {}) },
        );
        return normalizeSessionList(res);
      },
      async closeSession(sessionId) {
        await connection.agent.request(acpV2.methods.agent.session.close, {
          sessionId,
        });
      },
      async deleteSession(sessionId) {
        if (!drv.capabilities.deleteSession) {
          throw new SessionError(
            "CAPABILITY_REQUIRED",
            "Agent does not support session/delete",
            { protocol: 2, phase: "session/delete" },
          );
        }
        await connection.agent.request(acpV2.methods.agent.session.delete, {
          sessionId,
        });
      },
      async sendPrompt(
        sessionId,
        blocks,
        onDispatched,
        onWriteFailed,
        onRpcAcknowledged,
      ) {
        let localRejectErr: unknown = null;
        dispatchTracked.onNextPromptWrite(sessionId, onDispatched, (err) => {
          localRejectErr = err;
          onWriteFailed(err);
        });
        try {
          const res = await connection.agent.request(
            acpV2.methods.agent.session.prompt,
            {
              sessionId,
              prompt: blocks as unknown as acpV2.ContentBlock[],
            },
          );
          if (localRejectErr !== null) throw localRejectErr;
          onRpcAcknowledged(res);
          return res;
        } catch (err) {
          throw localRejectErr ?? err;
        }
      },
      async cancel(sessionId) {
        await connection.agent.notify(acpV2.methods.agent.session.cancel, {
          sessionId,
        });
      },
      async setConfigOption(sessionId, configId, value) {
        const res = await connection.agent.request(
          acpV2.methods.agent.session.setConfigOption,
          {
            sessionId,
            configId,
            type: typeof value === "boolean" ? "boolean" : "id",
            value,
          },
        );
        return normalizeConfigOptions(res.configOptions);
      },
      async authenticate(method) {
        if (!allowAuthentication) {
          throw new SessionError(
            "AUTH_REQUIRED",
            "Authentication is disabled by controller policy",
            { protocol: 2, phase: "auth" },
          );
        }
        if (method.type === "terminal") {
          if (!options.host?.terminalAuth) {
            throw new SessionError(
              "CAPABILITY_REQUIRED",
              "Terminal authentication requires a host handler",
              { protocol: 2, phase: "auth" },
            );
          }
          await options.host.terminalAuth(method);
          return;
        }
        await connection.agent.request(acpV2.methods.agent.auth.login, {
          methodId: method.id,
        });
      },
      async logout() {
        await connection.agent.request(acpV2.methods.agent.auth.logout, {});
      },
      async close(reason) {
        reportDisconnect = false;
        connection.close(reason);
        await connection.closed.catch(() => undefined);
      },
    };
    return drv;
  };

  const connectV1Driver = async (
    rawStream: AcpWireStream,
    attemptGeneration: number,
  ): Promise<InternalProtocolDriver> => {
    const dispatchTracked = trackPromptWireDispatch(rawStream);
    const stream = dispatchTracked.stream;
    let reportDisconnect = false;
    const modeOnlyBySession = new Map<string, boolean>();
    const app = acpV1
      .client({ name: clientInfo.name })
      .onRequest(
        acpV1.methods.client.session.requestPermission,
        async ({ params }) =>
          handlePermissionRequest(
            params.sessionId,
            1,
            params as unknown,
            attemptGeneration,
          ),
      )
      .onRequest(acpV1.methods.client.elicitation.create, async ({ params }) =>
        handleElicitationRequest(
          "sessionId" in params && typeof params.sessionId === "string"
            ? params.sessionId
            : undefined,
          params as unknown,
          attemptGeneration,
        ),
      )
      .onNotification(acpV1.methods.client.session.update, ({ params }) => {
        handleSessionUpdate(
          params.sessionId,
          params.update,
          1,
          attemptGeneration,
        );
      })
      .onNotification(
        acpV1.methods.client.elicitation.complete,
        ({ params }) => {
          if (destroyed || attemptGeneration !== connectionGeneration) return;
          store.completeElicitationById(params.elicitationId);
        },
      );

    const connection = app.connect(stream as acpV1.Stream);
    void connection.closed.then(() => {
      if (reportDisconnect) handleUnexpectedDisconnect(attemptGeneration);
    });

    let response: acpV1.InitializeResponse;
    try {
      response = await connection.agent.request(
        acpV1.methods.agent.initialize,
        {
          protocolVersion: 1,
          clientInfo: {
            name: clientInfo.name,
            version: clientInfo.version,
            ...(clientInfo.title ? { title: clientInfo.title } : {}),
          },
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
            session: { configOptions: { boolean: {} } },
            auth: { terminal: Boolean(options.host?.terminalAuth) },
            elicitation: { form: {}, url: {} },
          },
        },
      );
      if (connection.signal.aborted) throw connection.signal.reason;
    } catch (cause) {
      connection.close(cause);
      throw new SessionError(
        "INITIALIZE_REJECTED",
        "ACP v1 initialization failed",
        { cause, protocol: 1, phase: "initialize", retryable: true },
      );
    }

    if (response.protocolVersion !== 1) {
      connection.close();
      throw new SessionError(
        "PROTOCOL_VERSION_MISMATCH",
        `Requested ACP v1 but agent selected v${response.protocolVersion}`,
        { protocol: 1, phase: "initialize" },
      );
    }

    const caps = response.agentCapabilities;
    const sc = caps?.sessionCapabilities;
    const authMethods = normalizeAuthMethods(response.authMethods);
    const agentName = response.agentInfo?.title ?? response.agentInfo?.name;
    reportDisconnect = true;

    const drv: InternalProtocolDriver = {
      version: 1,
      agentName,
      authMethods,
      capabilities: {
        listSessions: sc?.list != null,
        loadSession: caps?.loadSession === true,
        resumeSession: sc?.resume != null,
        closeSession: sc?.close != null,
        deleteSession: sc?.delete != null,
      },
      promptCapabilities: {
        image: caps?.promptCapabilities?.image === true,
        audio: caps?.promptCapabilities?.audio === true,
        embeddedContext: caps?.promptCapabilities?.embeddedContext === true,
      },
      additionalDirectories: sc?.additionalDirectories != null,
      mcp: {
        stdio: true,
        http: caps?.mcpCapabilities?.http === true,
        sse: caps?.mcpCapabilities?.sse === true,
      },
      async newSession(sessOpts) {
        validateSessionOpts(sessOpts, drv, "session/new");
        const res = await wrapSessionRpc(
          () =>
            connection.agent.request(
              acpV1.methods.agent.session.new,
              toV1SessionReq(sessOpts),
            ),
          1,
          "session/new",
          allowAuthentication,
        );
        const cfgs = normalizeConfigOptions(res.configOptions);
        const finalCfgs = cfgs.length > 0 ? cfgs : normalizeModes(res.modes);
        modeOnlyBySession.set(
          res.sessionId,
          cfgs.length === 0 && Boolean(res.modes),
        );
        return {
          sessionId: res.sessionId,
          configOptions: finalCfgs,
        };
      },
      async openSession(sessionId, sessOpts, history) {
        validateSessionOpts(sessOpts, drv, "session/open");
        const req = { ...toV1SessionReq(sessOpts), sessionId };
        if (history === "all" && drv.capabilities.loadSession) {
          const res = await wrapSessionRpc(
            () =>
              connection.agent.request(acpV1.methods.agent.session.load, req),
            1,
            "session/open",
            allowAuthentication,
          );
          const cfgs = normalizeConfigOptions(res.configOptions);
          modeOnlyBySession.set(
            sessionId,
            cfgs.length === 0 && Boolean(res.modes),
          );
          return {
            sessionId,
            configOptions: cfgs.length > 0 ? cfgs : normalizeModes(res.modes),
          };
        }
        if (!drv.capabilities.resumeSession) {
          throw new SessionError(
            "CAPABILITY_REQUIRED",
            "Agent cannot open existing sessions",
            { protocol: 1, phase: "session/resume" },
          );
        }
        const res = await wrapSessionRpc(
          () =>
            connection.agent.request(acpV1.methods.agent.session.resume, req),
          1,
          "session/open",
          allowAuthentication,
        );
        const cfgs = normalizeConfigOptions(res.configOptions);
        modeOnlyBySession.set(
          sessionId,
          cfgs.length === 0 && Boolean(res.modes),
        );
        return {
          sessionId,
          configOptions: cfgs.length > 0 ? cfgs : normalizeModes(res.modes),
          ...(history === "all" ? { historyGap: true } : {}),
        };
      },
      async listSessions(cwd, cursor) {
        if (!drv.capabilities.listSessions) {
          throw new SessionError(
            "CAPABILITY_REQUIRED",
            "Agent does not support session/list",
            { protocol: 1, phase: "session/list" },
          );
        }
        const res = await connection.agent.request(
          acpV1.methods.agent.session.list,
          { cwd, ...(cursor ? { cursor } : {}) },
        );
        return normalizeSessionList(res);
      },
      async closeSession(sessionId) {
        modeOnlyBySession.delete(sessionId);
        if (!drv.capabilities.closeSession) return;
        await connection.agent.request(acpV1.methods.agent.session.close, {
          sessionId,
        });
      },
      async deleteSession(sessionId) {
        if (!drv.capabilities.deleteSession) {
          throw new SessionError(
            "CAPABILITY_REQUIRED",
            "Agent does not support session/delete",
            { protocol: 1, phase: "session/delete" },
          );
        }
        await connection.agent.request(acpV1.methods.agent.session.delete, {
          sessionId,
        });
        modeOnlyBySession.delete(sessionId);
      },
      async sendPrompt(
        sessionId,
        blocks,
        onDispatched,
        onWriteFailed,
        onRpcAcknowledged,
      ) {
        let localRejectErr: unknown = null;
        dispatchTracked.onNextPromptWrite(sessionId, onDispatched, (err) => {
          localRejectErr = err;
          onWriteFailed(err);
        });
        try {
          const res = await connection.agent.request(
            acpV1.methods.agent.session.prompt,
            {
              sessionId,
              prompt: blocks as unknown as acpV1.ContentBlock[],
            },
          );
          if (localRejectErr !== null) throw localRejectErr;
          onRpcAcknowledged(res);
          return res;
        } catch (err) {
          throw localRejectErr ?? err;
        }
      },
      async cancel(sessionId) {
        await connection.agent.notify(acpV1.methods.agent.session.cancel, {
          sessionId,
        });
      },
      async setConfigOption(sessionId, configId, value) {
        if (
          modeOnlyBySession.get(sessionId) &&
          configId === "mode" &&
          typeof value === "string"
        ) {
          await connection.agent.request(acpV1.methods.agent.session.setMode, {
            sessionId,
            modeId: value,
          });
          return [];
        }
        const res = await connection.agent.request(
          acpV1.methods.agent.session.setConfigOption,
          {
            sessionId,
            configId,
            value,
            ...(typeof value === "boolean" ? { type: "boolean" as const } : {}),
          },
        );
        return normalizeConfigOptions(
          (res as { configOptions?: unknown }).configOptions,
        );
      },
      async authenticate(method) {
        if (!allowAuthentication) {
          throw new SessionError(
            "AUTH_REQUIRED",
            "Authentication is disabled by controller policy",
            { protocol: 1, phase: "auth" },
          );
        }
        if (method.type === "terminal") {
          if (!options.host?.terminalAuth) {
            throw new SessionError(
              "CAPABILITY_REQUIRED",
              "Terminal authentication requires a host handler",
              { protocol: 1, phase: "auth" },
            );
          }
          await options.host.terminalAuth(method);
          return;
        }
        await connection.agent.request(acpV1.methods.agent.authenticate, {
          methodId: method.id,
        });
      },
      async logout() {
        await connection.agent.request(acpV1.methods.agent.logout, {});
        modeOnlyBySession.clear();
      },
      async close(reason) {
        reportDisconnect = false;
        modeOnlyBySession.clear();
        connection.close(reason);
        await connection.closed.catch(() => undefined);
      },
    };
    return drv;
  };

  /**
   * Applies `newSessionMode` and `modelPreference` strictly to genuinely new sessions,
   * never overwriting Agent-owned configuration on `openSession` or `resume`!
   */
  const applyFreshSessionPreferences = async (
    drv: InternalProtocolDriver,
    sessionKey: SessionKey,
    remoteSessionId: string,
    currentOptions: readonly SessionConfigOption[],
    isStillCurrent: () => boolean = () => !destroyed && driver === drv,
  ): Promise<void> => {
    let latest = currentOptions;
    if (options.newSessionMode) {
      const modeOpt = latest.find(
        (o) =>
          (o.id === "mode" || o.category === "mode") &&
          o.type === "select" &&
          o.options?.some((c) => c.id === options.newSessionMode),
      );
      if (modeOpt && modeOpt.currentValue !== options.newSessionMode) {
        const next = await drv.setConfigOption(
          remoteSessionId,
          modeOpt.id,
          options.newSessionMode,
        );
        if (!isStillCurrent() || !store.getSessionMeta(sessionKey)) return;
        if (next.length > 0) latest = next;
        else {
          latest = latest.map((o) =>
            o.id === modeOpt.id
              ? { ...o, currentValue: options.newSessionMode! }
              : o,
          );
        }
        resetAndSetConfigOptions(sessionKey, latest);
      }
    }
    if (options.modelPreference) {
      const modelOpt = latest.find(
        (o) =>
          (o.id === "model" || o.category === "model") &&
          o.type === "select" &&
          o.options?.some((c) => c.id === options.modelPreference),
      );
      if (modelOpt && modelOpt.currentValue !== options.modelPreference) {
        const next = await drv.setConfigOption(
          remoteSessionId,
          modelOpt.id,
          options.modelPreference,
        );
        if (!isStillCurrent() || !store.getSessionMeta(sessionKey)) return;
        if (next.length > 0) latest = next;
        else {
          latest = latest.map((o) =>
            o.id === modelOpt.id
              ? { ...o, currentValue: options.modelPreference! }
              : o,
          );
        }
        resetAndSetConfigOptions(sessionKey, latest);
      }
    }
  };

  const requireConnectedDriver = (): InternalProtocolDriver => {
    if (destroyed) {
      throw new SessionError(
        "CONTROLLER_DESTROYED",
        "ACP controller has been destroyed",
      );
    }
    if (!driver) {
      throw new SessionError(
        "CONNECTION_CLOSED",
        restoringDriver
          ? "ACP controller is restoring sessions during reconnect"
          : "ACP controller is not connected",
        {
          phase: "connection",
          retryable: true,
          accepted: false,
          completionUnknown: false,
        },
      );
    }
    return driver;
  };

  return {
    store,
    get protocolVersion() {
      return driver?.version ?? null;
    },
    get authMethods() {
      return driver?.authMethods ?? [];
    },
    get capabilities() {
      return (
        driver?.capabilities ?? {
          listSessions: false,
          loadSession: false,
          resumeSession: false,
          closeSession: false,
          deleteSession: false,
        }
      );
    },
    get promptCapabilities() {
      return (
        driver?.promptCapabilities ?? {
          image: false,
          audio: false,
          embeddedContext: false,
        }
      );
    },

    async connect() {
      if (destroyed) {
        throw new SessionError(
          "CONTROLLER_DESTROYED",
          "ACP controller has been destroyed",
        );
      }
      if (driver) return;
      connectAbort?.abort();
      const abort = new AbortController();
      connectAbort = abort;
      const attemptGen = ++connectionGeneration;
      const isCurrentAttempt = (): boolean =>
        !destroyed &&
        connectionGeneration === attemptGen &&
        connectAbort === abort;

      const prevRestoring = restoringDriver;
      restoringDriver = null;
      retiredTombstones.clear();
      inFlightOpensByRemoteId.clear();
      postCancelReplacementGuard.clear();
      terminalDecoders.clear();
      preservingHistory.clear();
      restoringSessions.clear();
      replayByKey.clear();
      store.setConnectionState({ phase: "connecting" });

      if (prevRestoring) {
        await prevRestoring.close();
        if (!isCurrentAttempt()) return;
      }

      try {
        const drv = await openNegotiatedDriver(abort.signal, attemptGen);
        if (!isCurrentAttempt()) {
          await drv.close();
          return;
        }
        driver = drv;
        store.setConnectionState({
          phase: "connected",
          protocolVersion: drv.version,
          ...(drv.agentName !== undefined ? { agentName: drv.agentName } : {}),
        });
      } catch (err) {
        if (!isCurrentAttempt()) return;
        const sessErr =
          err instanceof SessionError
            ? err
            : new SessionError(
                "CONNECTION_CLOSED",
                err instanceof Error ? err.message : String(err),
                { cause: err, phase: "connect", retryable: true },
              );
        store.setConnectionState({ phase: "error" });
        store.emitError(sessErr);
        throw sessErr;
      }
    },

    async reconnect({ preserveSessions = false } = {}) {
      if (destroyed) {
        throw new SessionError(
          "CONTROLLER_DESTROYED",
          "ACP controller has been destroyed",
        );
      }
      const priorActiveKey = store.activeSessionKey;
      const metas = store
        .getSessionSummaries()
        .map((s) => store.getSessionMeta(s.sessionKey))
        .filter((m): m is NonNullable<typeof m> => m !== null);
      for (const s of metas) {
        const hasLiveActiveTurn =
          activeTurnsByKey.has(s.sessionKey) ||
          (s.activeTurnId !== null && !replayByKey.has(s.sessionKey));
        if (hasLiveActiveTurn || s.hasPendingInteractions) {
          throw new SessionError(
            "RECONNECT_BLOCKED",
            "Cannot reconnect while a session has an active turn or pending interaction",
            { phase: "reconnect" },
          );
        }
      }

      connectAbort?.abort();
      const abort = new AbortController();
      connectAbort = abort;
      const attemptGen = ++connectionGeneration;
      const isCurrentAttempt = (): boolean =>
        !destroyed &&
        connectionGeneration === attemptGen &&
        connectAbort === abort;

      const prevDriver = driver;
      const prevRestoring = restoringDriver;
      driver = null;
      restoringDriver = null;

      for (const sk of cancelTimersByKey.keys()) {
        clearCancelTimer(sk);
      }
      retiredTombstones.clear();
      inFlightOpensByRemoteId.clear();
      postCancelReplacementGuard.clear();
      terminalDecoders.clear();
      preservingHistory.clear();
      replayByKey.clear();
      restoringSessions.clear();
      for (const s of metas) {
        restoringSessions.set(s.sessionKey, attemptGen);
        if (s.activeTurnId !== null || s.hasStreamingMessages) {
          store.settleTurn({
            sessionKey: s.sessionKey,
            turnId: s.activeTurnId ?? "replay_init",
            status: "completed",
          });
        }
      }

      store.setConnectionState({ phase: "reconnecting" });

      const cleanupAttemptRestorationFlags = (): void => {
        for (const [sk, gen] of [...restoringSessions.entries()]) {
          if (gen === attemptGen) restoringSessions.delete(sk);
        }
        for (const [sk, gen] of [...preservingHistory.entries()]) {
          if (gen === attemptGen) preservingHistory.delete(sk);
        }
        for (const [sk, entry] of [...replayByKey.entries()]) {
          if (entry.generation === attemptGen) replayByKey.delete(sk);
        }
      };

      try {
        if (prevDriver) {
          await prevDriver.close();
        }
        if (prevRestoring && prevRestoring !== prevDriver) {
          await prevRestoring.close();
        }
        if (!isCurrentAttempt()) {
          return;
        }

        let drv: InternalProtocolDriver;
        try {
          drv = await openNegotiatedDriver(abort.signal, attemptGen);
        } catch (err) {
          if (!isCurrentAttempt()) {
            return;
          }
          const sessErr =
            err instanceof SessionError
              ? err
              : new SessionError(
                  "CONNECTION_CLOSED",
                  err instanceof Error ? err.message : String(err),
                  { cause: err, phase: "reconnect", retryable: true },
                );
          store.setConnectionState({ phase: "error" });
          store.emitError(sessErr);
          throw sessErr;
        }
        if (!isCurrentAttempt()) {
          await drv.close();
          return;
        }
        restoringDriver = drv;

        // Restore activeSessionKey first, then background sessions serially!
        const orderedSessions = [...metas].sort((a, b) => {
          const aIsActive = a.sessionKey === priorActiveKey ? 0 : 1;
          const bIsActive = b.sessionKey === priorActiveKey ? 0 : 1;
          return aIsActive - bIsActive;
        });

        for (const s of orderedSessions) {
          if (!isCurrentAttempt()) {
            if (restoringDriver === drv) restoringDriver = null;
            await drv.close();
            return;
          }
          if (!store.getSessionMeta(s.sessionKey)) {
            if (restoringSessions.get(s.sessionKey) === attemptGen) {
              restoringSessions.delete(s.sessionKey);
            }
            continue;
          }
          const wasActive = s.sessionKey === priorActiveKey;
          store.setCancellingFence(s.sessionKey, 0);
          const sessOpts =
            sessionOptionsByKey.get(s.sessionKey) ??
            (s.cwd ? { cwd: s.cwd } : options.defaultSession);
          if (!sessOpts) {
            clearTerminalDecodersForSession(s.sessionKey);
            clearSessionConfigState(s.sessionKey);
            if (restoringSessions.get(s.sessionKey) === attemptGen) {
              restoringSessions.delete(s.sessionKey);
            }
            store.removeSession(s.sessionKey);
            continue;
          }
          clearSessionConfigState(s.sessionKey);
          try {
            if (drv.capabilities.resumeSession) {
              const reopened = await drv.openSession(
                s.remoteSessionId,
                sessOpts,
                "none",
              );
              if (!isCurrentAttempt()) {
                if (restoringDriver === drv) restoringDriver = null;
                await drv.close();
                return;
              }
              if (
                reopened.configOptions.length > 0 ||
                !configOrderByKey.has(s.sessionKey)
              ) {
                resetAndSetConfigOptions(s.sessionKey, reopened.configOptions);
              }
              store.setSessionPhase(s.sessionKey, "idle");
            } else if (drv.capabilities.loadSession && preserveSessions) {
              preservingHistory.set(s.sessionKey, attemptGen);
              try {
                const reopened = await drv.openSession(
                  s.remoteSessionId,
                  sessOpts,
                  "all",
                );
                if (!isCurrentAttempt()) {
                  if (restoringDriver === drv) restoringDriver = null;
                  await drv.close();
                  return;
                }
                if (
                  reopened.configOptions.length > 0 ||
                  !configOrderByKey.has(s.sessionKey)
                ) {
                  resetAndSetConfigOptions(
                    s.sessionKey,
                    reopened.configOptions,
                  );
                }
                store.setSessionPhase(s.sessionKey, "idle");
              } finally {
                if (preservingHistory.get(s.sessionKey) === attemptGen) {
                  preservingHistory.delete(s.sessionKey);
                }
              }
            } else if (drv.capabilities.loadSession) {
              store.clearSessionTranscript(s.sessionKey);
              const reopened = await runWithReplayLoad(
                s.sessionKey,
                attemptGen,
                () => drv.openSession(s.remoteSessionId, sessOpts, "all"),
              );
              if (!isCurrentAttempt()) {
                if (restoringDriver === drv) restoringDriver = null;
                await drv.close();
                return;
              }
              if (
                reopened.configOptions.length > 0 ||
                !configOrderByKey.has(s.sessionKey)
              ) {
                resetAndSetConfigOptions(s.sessionKey, reopened.configOptions);
              }
              if (reopened.historyGap) {
                store.recordGap(s.sessionKey, 1);
              }
              store.setSessionPhase(s.sessionKey, "idle");
            } else {
              throw new SessionError(
                "CAPABILITY_REQUIRED",
                "Agent supports neither session/resume nor session/load",
                { protocol: drv.version, phase: "session/open" },
              );
            }
            if (restoringSessions.get(s.sessionKey) === attemptGen) {
              restoringSessions.delete(s.sessionKey);
            }
          } catch (error) {
            if (!isCurrentAttempt()) {
              if (restoringDriver === drv) restoringDriver = null;
              await drv.close();
              return;
            }
            if (preserveSessions) {
              if (restoringDriver === drv) restoringDriver = null;
              await drv.close();
              if (isCurrentAttempt()) {
                store.setConnectionState({ phase: "error" });
              }
              throw error;
            }
            // Fallback: allocate a fresh local SessionKey incarnation so old transcript history
            // is never displayed against a newly created remote conversation!
            try {
              const fresh = await drv.newSession(sessOpts);
              if (!isCurrentAttempt()) {
                if (restoringDriver === drv) restoringDriver = null;
                await drv.close();
                return;
              }
              clearTerminalDecodersForSession(s.sessionKey);
              sessionOptionsByKey.delete(s.sessionKey);
              postCancelReplacementGuard.delete(s.sessionKey);
              clearSessionConfigState(s.sessionKey);
              if (restoringSessions.get(s.sessionKey) === attemptGen) {
                restoringSessions.delete(s.sessionKey);
              }
              store.removeSession(s.sessionKey);
              const freshKey = store.createSession({
                remoteSessionId: fresh.sessionId,
                cwd: sessOpts.cwd,
                configOptions: fresh.configOptions,
                select: wasActive,
              });
              clearSessionConfigState(freshKey);
              sessionOptionsByKey.set(freshKey, sessOpts);
              await applyFreshSessionPreferences(
                drv,
                freshKey,
                fresh.sessionId,
                fresh.configOptions,
                isCurrentAttempt,
              );
              if (!isCurrentAttempt()) {
                if (restoringDriver === drv) restoringDriver = null;
                await drv.close();
                return;
              }
            } catch {
              if (!isCurrentAttempt()) {
                if (restoringDriver === drv) restoringDriver = null;
                await drv.close();
                return;
              }
              clearTerminalDecodersForSession(s.sessionKey);
              sessionOptionsByKey.delete(s.sessionKey);
              postCancelReplacementGuard.delete(s.sessionKey);
              clearSessionConfigState(s.sessionKey);
              if (restoringSessions.get(s.sessionKey) === attemptGen) {
                restoringSessions.delete(s.sessionKey);
              }
              store.removeSession(s.sessionKey);
            }
          }
        }

        if (!isCurrentAttempt()) {
          if (restoringDriver === drv) restoringDriver = null;
          await drv.close();
          return;
        }
        restoringDriver = null;
        driver = drv;
        store.setConnectionState({
          phase: "connected",
          protocolVersion: drv.version,
          ...(drv.agentName !== undefined ? { agentName: drv.agentName } : {}),
        });
      } finally {
        cleanupAttemptRestorationFlags();
      }
    },

    async newSession(rawOpts, select = true) {
      const drv = requireConnectedDriver();
      const openGen = connectionGeneration;
      const sessOpts = rawOpts ?? options.defaultSession;
      if (!sessOpts) {
        throw new SessionError(
          "INVALID_CONFIGURATION",
          "Session cwd is required for newSession",
          { protocol: drv.version, phase: "session/new" },
        );
      }
      const releaseSlot = store.reserveSessionSlot();
      try {
        const res = await drv.newSession(sessOpts);
        if (destroyed || connectionGeneration !== openGen) {
          throw new SessionError(
            "CONNECTION_CLOSED",
            "ACP connection changed during session/new",
            { phase: "session/new", retryable: true },
          );
        }
        releaseSlot();
        const sk = store.createSession({
          remoteSessionId: res.sessionId,
          cwd: sessOpts.cwd,
          configOptions: res.configOptions,
          select,
        });
        clearSessionConfigState(sk);
        sessionOptionsByKey.set(sk, sessOpts);
        await applyFreshSessionPreferences(
          drv,
          sk,
          res.sessionId,
          res.configOptions,
          () =>
            !destroyed && connectionGeneration === openGen && driver === drv,
        );
        return sk;
      } finally {
        releaseSlot();
      }
    },

    async openSession(remoteSessionId, rawOpts) {
      const drv = requireConnectedDriver();
      const openGen = connectionGeneration;
      if (isRetiredRemoteSession(remoteSessionId)) {
        throw new SessionError(
          "SESSION_WEDGED",
          `Session '${remoteSessionId}' is awaiting close confirmation after cancellation/reset`,
          { protocol: drv.version, phase: "session/open" },
        );
      }
      const select = rawOpts?.select ?? true;
      const existingKey = resolveLiveSessionKey(remoteSessionId);
      if (existingKey !== null) {
        if (select) {
          store.selectSession(existingKey);
        }
        return existingKey;
      }
      const inFlight = inFlightOpensByRemoteId.get(remoteSessionId);
      if (inFlight) {
        const key = await inFlight;
        if (select && store.getSessionMeta(key)) {
          store.selectSession(key);
        }
        return key;
      }

      const sessOpts: AcpSessionOptions | undefined = rawOpts?.cwd
        ? rawOpts
        : options.defaultSession;
      if (!sessOpts) {
        throw new SessionError(
          "INVALID_CONFIGURATION",
          "Session cwd is required for openSession",
          { protocol: drv.version, phase: "session/open" },
        );
      }
      const history = rawOpts?.history ?? "all";

      const openPromise = (async (): Promise<SessionKey> => {
        const releaseSlot = store.reserveSessionSlot();
        try {
          // Create local session record before replay so streamed replay updates land directly in it!
          releaseSlot();
          const sk = store.createSession({
            remoteSessionId,
            cwd: sessOpts.cwd,
            select,
          });
          clearSessionConfigState(sk);
          sessionOptionsByKey.set(sk, sessOpts);
          restoringSessions.set(sk, openGen);
          try {
            const res =
              history === "all"
                ? await runWithReplayLoad(sk, openGen, () =>
                    drv.openSession(remoteSessionId, sessOpts, history),
                  )
                : await drv.openSession(remoteSessionId, sessOpts, history);
            if (destroyed || connectionGeneration !== openGen) {
              throw new SessionError(
                "CONNECTION_CLOSED",
                "ACP connection changed while opening session",
                { phase: "session/open", retryable: true },
              );
            }
            if (res.configOptions.length > 0 || !configOrderByKey.has(sk)) {
              resetAndSetConfigOptions(sk, res.configOptions);
            }
            if (res.historyGap) {
              store.recordGap(sk, 1);
            }
            // Intentionally DO NOT apply `newSessionMode` or `modelPreference` on openSession!
            return sk;
          } catch (err) {
            if (!destroyed && connectionGeneration === openGen) {
              clearTerminalDecodersForSession(sk);
              clearSessionConfigState(sk);
              sessionOptionsByKey.delete(sk);
              store.removeSession(sk);
            }
            throw err;
          } finally {
            if (restoringSessions.get(sk) === openGen) {
              restoringSessions.delete(sk);
            }
          }
        } finally {
          releaseSlot();
        }
      })();

      inFlightOpensByRemoteId.set(remoteSessionId, openPromise);
      try {
        return await openPromise;
      } finally {
        if (inFlightOpensByRemoteId.get(remoteSessionId) === openPromise) {
          inFlightOpensByRemoteId.delete(remoteSessionId);
        }
      }
    },

    async closeSession(sessionKey) {
      const drv = requireConnectedDriver();
      const meta = store.getSessionMeta(sessionKey);
      if (!meta) return;

      const wasCancelling =
        meta.phase === "cancelling" || meta.cancellingFenceCount > 0;
      const remoteId = meta.remoteSessionId;
      clearCancelTimer(sessionKey);
      clearTerminalDecodersForSession(sessionKey);
      clearSessionConfigState(sessionKey);
      restoringSessions.delete(sessionKey);
      preservingHistory.delete(sessionKey);
      replayByKey.delete(sessionKey);
      postCancelReplacementGuard.delete(sessionKey);
      activeTurnsByKey.delete(sessionKey);
      sessionOptionsByKey.delete(sessionKey);

      if (wasCancelling) {
        const tomb: TombstoneEntry = {
          generation: connectionGeneration,
          closeConfirmed: false,
        };
        retiredTombstones.set(remoteId, tomb);
        store.removeSession(sessionKey);
        try {
          await drv.closeSession(remoteId);
          tomb.closeConfirmed = true;
          retiredTombstones.delete(remoteId);
        } catch (err) {
          throw err;
        }
        return;
      }

      await drv.closeSession(remoteId);
      store.removeSession(sessionKey);
    },

    async deleteSession(remoteSessionId) {
      const drv = requireConnectedDriver();
      await drv.deleteSession(remoteSessionId);
      const sk = store.findSessionKeyByRemoteId(remoteSessionId);
      if (sk) {
        clearCancelTimer(sk);
        clearTerminalDecodersForSession(sk);
        clearSessionConfigState(sk);
        restoringSessions.delete(sk);
        preservingHistory.delete(sk);
        replayByKey.delete(sk);
        postCancelReplacementGuard.delete(sk);
        activeTurnsByKey.delete(sk);
        sessionOptionsByKey.delete(sk);
        store.removeSession(sk);
      }
    },

    async listSessions(cwd, cursor) {
      const drv = requireConnectedDriver();
      const resolvedCwd = cwd ?? options.defaultSession?.cwd ?? "/";
      return drv.listSessions(resolvedCwd, cursor);
    },

    selectSession(sessionKey) {
      store.selectSession(sessionKey);
    },

    async resetSession(sessionKey, overrideOptions) {
      const drv = requireConnectedDriver();
      const meta = store.getSessionMeta(sessionKey);
      if (!meta) {
        throw new SessionError(
          "SESSION_NOT_FOUND",
          `Unknown SessionKey: ${sessionKey}`,
        );
      }

      const wasActive = store.activeSessionKey === sessionKey;
      const savedOpts =
        overrideOptions ??
        sessionOptionsByKey.get(sessionKey) ??
        (meta.cwd ? { cwd: meta.cwd } : options.defaultSession);

      if (!savedOpts) {
        throw new SessionError(
          "INVALID_CONFIGURATION",
          "Cannot reset session without a known cwd",
          { protocol: drv.version, phase: "session/reset" },
        );
      }

      const oldRemoteId = meta.remoteSessionId;
      const tomb: TombstoneEntry = {
        generation: connectionGeneration,
        closeConfirmed: false,
      };
      retiredTombstones.set(oldRemoteId, tomb);

      clearCancelTimer(sessionKey);
      clearTerminalDecodersForSession(sessionKey);
      clearSessionConfigState(sessionKey);
      restoringSessions.delete(sessionKey);
      preservingHistory.delete(sessionKey);
      replayByKey.delete(sessionKey);
      postCancelReplacementGuard.delete(sessionKey);
      const active = activeTurnsByKey.get(sessionKey);
      if (active) {
        activeTurnsByKey.delete(sessionKey);
        if (!active.dispatched) {
          active.rejectDispatched(
            new SessionError("TURN_INTERRUPTED", "Session was reset", {
              phase: "session/reset",
              retryable: true,
              accepted: false,
              completionUnknown: false,
            }),
          );
        }
        active.resolveSettled("cancelled");
      }
      sessionOptionsByKey.delete(sessionKey);
      store.removeSession(sessionKey);

      // Best-effort remote session/close in background; clear tombstone only if confirmed!
      void drv
        .closeSession(oldRemoteId)
        .then(() => {
          tomb.closeConfirmed = true;
          retiredTombstones.delete(oldRemoteId);
        })
        .catch(() => undefined);

      // Create fresh SessionKey incarnation without touching any other running background sessions!
      return this.newSession(savedOpts, wasActive);
    },

    send(sessionKey, explicitBlocks) {
      const submissionTurnId = `turn_${nextControllerTurnSeq++}`;
      let dispatchSettled = false;
      let resolveDispatched!: () => void;
      let rejectDispatched!: (err: unknown) => void;
      const dispatched = new Promise<void>((res, rej) => {
        resolveDispatched = res;
        rejectDispatched = rej;
      });
      void dispatched.catch(() => undefined);

      const markDispatched = (): void => {
        if (dispatchSettled) return;
        dispatchSettled = true;
        resolveDispatched();
      };

      const failDispatched = (err: unknown): void => {
        if (dispatchSettled) return;
        dispatchSettled = true;
        rejectDispatched(err);
      };

      const settled = (async (): Promise<{
        readonly status: "completed" | "cancelled" | "failed";
        readonly stopReason?: string;
      }> => {
        try {
          const drv = requireConnectedDriver();
          const meta = store.getSessionMeta(sessionKey);
          if (!meta) {
            throw new SessionError(
              "SESSION_NOT_FOUND",
              `Unknown SessionKey: ${sessionKey}`,
            );
          }
          if (isSessionRestoring(sessionKey)) {
            throw new SessionError(
              "SESSION_BUSY",
              "Session is still restoring history",
              {
                protocol: drv.version,
                phase: "prompt",
                retryable: true,
                accepted: false,
                completionUnknown: false,
              },
            );
          }
          if (meta.phase === "cancelling" || meta.cancellingFenceCount > 0) {
            throw new SessionError(
              "SESSION_CANCELLING",
              "Session is awaiting cancellation acknowledgement; wait or call resetSession",
              {
                protocol: drv.version,
                phase: "prompt",
                accepted: false,
                completionUnknown: false,
              },
            );
          }
          if (meta.activeTurnId !== null || activeTurnsByKey.has(sessionKey)) {
            throw new SessionError(
              "SESSION_BUSY",
              "Session already has an active turn",
              {
                protocol: drv.version,
                phase: "prompt",
                accepted: false,
                completionUnknown: false,
              },
            );
          }

          const lockedDraft = explicitBlocks
            ? null
            : store.composer.beginSend(sessionKey);

          let blocks: AcpContentBlock[];
          let userText = "";
          try {
            if (explicitBlocks) {
              blocks = [...explicitBlocks];
              userText = blocks
                .filter(
                  (b): b is Extract<AcpContentBlock, { type: "text" }> =>
                    b.type === "text",
                )
                .map((b) => b.text)
                .join("\n\n");
            } else {
              blocks = [];
              if (lockedDraft!.text.trim().length > 0) {
                userText = lockedDraft!.text;
                blocks.push({ type: "text", text: lockedDraft!.text });
              }
              for (const att of lockedDraft!.attachments) {
                blocks.push(mapComposerAttachmentToPromptBlock(att, drv));
              }
            }

            if (blocks.length === 0) {
              throw new SessionError(
                "INVALID_CONFIGURATION",
                "Cannot send an empty prompt",
                {
                  protocol: drv.version,
                  phase: "prompt",
                  accepted: false,
                  completionUnknown: false,
                },
              );
            }

            for (const b of blocks) {
              if (b.type === "image") {
                if (!drv.promptCapabilities.image) {
                  throw new SessionError(
                    "CAPABILITY_REQUIRED",
                    "Agent does not support image prompt blocks",
                    {
                      protocol: drv.version,
                      phase: "prompt",
                      accepted: false,
                      completionUnknown: false,
                    },
                  );
                }
                if (typeof b.data !== "string" || b.data.length === 0) {
                  throw new SessionError(
                    "INVALID_CONFIGURATION",
                    "Image prompt block has no inline content",
                    {
                      protocol: drv.version,
                      phase: "prompt",
                      accepted: false,
                      completionUnknown: false,
                    },
                  );
                }
              } else if (
                b.type === "resource" &&
                !drv.promptCapabilities.embeddedContext
              ) {
                throw new SessionError(
                  "CAPABILITY_REQUIRED",
                  "Agent does not support file attachments (embeddedContext)",
                  {
                    protocol: drv.version,
                    phase: "prompt",
                    accepted: false,
                    completionUnknown: false,
                  },
                );
              }
            }
          } catch (preflightErr) {
            if (lockedDraft) {
              store.composer.abortSend(sessionKey);
            }
            if (preflightErr instanceof SessionError) {
              store.emitError(preflightErr, sessionKey);
            }
            failDispatched(preflightErr);
            throw preflightErr;
          }

          const turnGen = connectionGeneration;
          let resolveTurnSettled!: (stopReason: string) => void;
          let rejectTurnSettled!: (err: unknown) => void;
          const turnSettledPromise = new Promise<string>((res, rej) => {
            resolveTurnSettled = res;
            rejectTurnSettled = rej;
          });
          void turnSettledPromise.catch(() => undefined);

          const started = store.beginTurn({
            sessionKey,
            turnId: submissionTurnId,
            userText,
            startedAt: Date.now(),
            ...(lockedDraft
              ? {
                  attachments: lockedDraft.attachments.map((a) => ({
                    id: a.id,
                    ...(a.kind !== undefined ? { kind: a.kind } : {}),
                    name: a.name,
                    mimeType: a.mimeType,
                    byteLength: a.byteLength,
                    ...(a.previewUrl !== undefined
                      ? { previewUrl: a.previewUrl }
                      : {}),
                  })),
                }
              : {}),
          });

          const ctx: ActiveTurnContext = {
            sessionKey,
            remoteSessionId: meta.remoteSessionId,
            turnId: submissionTurnId,
            userMessageId: started.userMessageId,
            hasLockedDraft: lockedDraft !== null,
            generation: turnGen,
            dispatched: false,
            promptRpcResolved: false,
            sawTurnProgress: false,
            earlyIdleStopReason: null,
            remoteTurnId: undefined,
            writeError: undefined,
            rejectDispatched: failDispatched,
            resolveSettled: resolveTurnSettled,
            rejectSettled: rejectTurnSettled,
          };
          activeTurnsByKey.set(sessionKey, ctx);

          try {
            const promptRes = await drv.sendPrompt(
              meta.remoteSessionId,
              blocks,
              () => {
                ctx.dispatched = true;
                if (lockedDraft) {
                  store.composer.commitSend(
                    sessionKey,
                    started.userMessageId ?? submissionTurnId,
                  );
                }
                markDispatched();
              },
              (writeErr) => {
                ctx.writeError = writeErr;
              },
              (rpcResponse) => {
                ctx.promptRpcResolved = true;
                if (activeTurnsByKey.get(sessionKey) === ctx) {
                  postCancelReplacementGuard.delete(sessionKey);
                }
                if (isRecord(rpcResponse)) {
                  const rTurnId = asString(rpcResponse["turnId"]);
                  if (rTurnId) ctx.remoteTurnId = rTurnId;
                }
              },
            );

            let stopReason: string;
            if (drv.version === 1) {
              stopReason =
                (isRecord(promptRes)
                  ? asString(promptRes["stopReason"])
                  : undefined) ?? "end_turn";
              activeTurnsByKey.delete(sessionKey);
            } else if (
              isRecord(promptRes) &&
              typeof promptRes["stopReason"] === "string"
            ) {
              stopReason = promptRes["stopReason"];
              activeTurnsByKey.delete(sessionKey);
            } else if (ctx.earlyIdleStopReason !== null) {
              stopReason = ctx.earlyIdleStopReason;
              activeTurnsByKey.delete(sessionKey);
            } else {
              stopReason = await turnSettledPromise;
            }

            const status =
              stopReason === "cancelled" ? "cancelled" : "completed";
            const turnUsage = isRecord(promptRes)
              ? parseWireTokenUsage(promptRes["usage"], "turn")
              : undefined;
            // If already locally settled by v2 interrupt(), don't overwrite `cancelling` phase!
            const curMeta = store.getSessionMeta(sessionKey);
            if (curMeta && curMeta.activeTurnId === submissionTurnId) {
              store.settleTurn({
                sessionKey,
                turnId: submissionTurnId,
                status,
                stopReason,
                completedAt: Date.now(),
                ...(turnUsage !== undefined ? { usage: turnUsage } : {}),
              });
            }
            return { status, stopReason };
          } catch (rpcErr) {
            const wasTracked = activeTurnsByKey.get(sessionKey) === ctx;
            if (wasTracked) {
              activeTurnsByKey.delete(sessionKey);
            }
            const mapped = mapPromptFailure(
              rpcErr,
              drv.version,
              ctx.dispatched,
            );
            if (!ctx.dispatched) {
              if (wasTracked) {
                store.abortTurn({
                  sessionKey,
                  turnId: submissionTurnId,
                  userMessageId: started.userMessageId,
                });
                if (lockedDraft) {
                  store.composer.abortSend(sessionKey, {
                    definitelyNotDelivered: true,
                    moveToRecoverable: true,
                    errorCode: mapped.code,
                    errorMessage: mapped.message,
                  });
                }
              }
              failDispatched(mapped);
            } else {
              const curMeta = store.getSessionMeta(sessionKey);
              if (curMeta && curMeta.activeTurnId === submissionTurnId) {
                store.settleTurn({
                  sessionKey,
                  turnId: submissionTurnId,
                  status: "failed",
                  diagnostic: mapped.message,
                  completedAt: Date.now(),
                  ...(mapped.completionUnknown
                    ? { deliveryUncertain: true }
                    : {}),
                  nextSessionPhase: "error",
                });
              }
            }
            store.emitError(mapped, sessionKey);
            throw mapped;
          }
        } catch (outerErr) {
          failDispatched(outerErr);
          throw outerErr;
        }
      })();

      // Observe settled internally so unhandled rejections never leak if caller only awaits `dispatched`.
      void settled.catch(() => undefined);

      return {
        sessionKey,
        turnId: submissionTurnId,
        dispatched,
        settled,
      };
    },

    async interrupt(sessionKey, expectedTurnId) {
      const drv = requireConnectedDriver();
      const meta = store.getSessionMeta(sessionKey);
      if (!meta) {
        throw new SessionError(
          "SESSION_NOT_FOUND",
          `Unknown SessionKey: ${sessionKey}`,
        );
      }
      const active = activeTurnsByKey.get(sessionKey);
      if (
        expectedTurnId !== undefined &&
        active &&
        active.turnId !== expectedTurnId
      ) {
        return;
      }

      // Cancel any pending interactions for this session immediately
      store.revokeSessionInteractions(sessionKey);

      if (drv.version === 2 && active) {
        activeTurnsByKey.delete(sessionKey);
        postCancelReplacementGuard.add(sessionKey);
        store.setCancellingFence(sessionKey, 1);
        store.settleTurn({
          sessionKey,
          turnId: active.turnId,
          status: "cancelled",
          stopReason: "cancelled",
          completedAt: Date.now(),
          nextSessionPhase: "cancelling",
        });

        clearCancelTimer(sessionKey);
        const timer = setTimeout(() => {
          cancelTimersByKey.delete(sessionKey);
          const currentMeta = store.getSessionMeta(sessionKey);
          if (
            currentMeta &&
            currentMeta.cancellingFenceCount > 0 &&
            currentMeta.phase === "cancelling"
          ) {
            store.emitDiagnostic({
              code: "CANCEL_ACK_TIMEOUT",
              sessionKey,
              sessionId: currentMeta.remoteSessionId,
              detail: `Agent did not acknowledge cancellation within ${cancelAckTimeoutMs}ms; call resetSession(sessionKey) to recover without reconnect`,
            });
          }
        }, cancelAckTimeoutMs);
        cancelTimersByKey.set(sessionKey, timer);

        try {
          await drv.cancel(meta.remoteSessionId);
          active.resolveSettled("cancelled");
        } catch (err) {
          clearCancelTimer(sessionKey);
          store.setCancellingFence(sessionKey, 0);
          store.setSessionPhase(sessionKey, "error");
          active.rejectSettled(err);
          throw err;
        }
        return;
      }

      await drv.cancel(meta.remoteSessionId);
    },

    async setConfigOption(sessionKey, configId, value) {
      const drv = requireConnectedDriver();
      const reqGen = connectionGeneration;
      const meta = store.getSessionMeta(sessionKey);
      if (!meta) {
        throw new SessionError(
          "SESSION_NOT_FOUND",
          `Unknown SessionKey: ${sessionKey}`,
        );
      }
      if (isSessionRestoring(sessionKey)) {
        throw new SessionError(
          "SESSION_BUSY",
          "Session is still restoring history",
          {
            protocol: drv.version,
            phase: "session/set_config_option",
            retryable: true,
          },
        );
      }
      const composerSeq = store.composer.beginConfigOptionRequest(
        sessionKey,
        configId,
        value,
      );
      const state = ensureConfigOrderState(sessionKey);
      const reqSeq = ++state.nextSeq;
      const targetField = ensureConfigFieldOrder(state, configId);
      targetField.latestClientReqSeq = reqSeq;
      targetField.pendingClientReqSeq = reqSeq;

      try {
        const updated = await drv.setConfigOption(
          meta.remoteSessionId,
          configId,
          value,
        );
        store.composer.settleConfigOptionRequest(
          sessionKey,
          configId,
          composerSeq,
        );
        if (destroyed || connectionGeneration !== reqGen) return;
        const latestMeta = store.getSessionMeta(sessionKey);
        if (!latestMeta) return;

        const curState = ensureConfigOrderState(sessionKey);
        const curTarget = ensureConfigFieldOrder(curState, configId);
        if (curTarget.pendingClientReqSeq === reqSeq) {
          curTarget.pendingClientReqSeq = null;
        }
        const ownsTarget =
          curTarget.latestClientReqSeq === reqSeq &&
          curTarget.appliedSeq <= reqSeq;

        if (updated.length === 0) {
          if (!ownsTarget) return;
          curTarget.appliedSeq = reqSeq;
          store.setConfigOptions(
            sessionKey,
            latestMeta.configOptions.map((o) =>
              o.id === configId ? { ...o, currentValue: value } : o,
            ),
          );
          return;
        }

        const currentById = new Map(
          latestMeta.configOptions.map((o) => [o.id, o] as const),
        );
        const incomingById = new Map(updated.map((o) => [o.id, o] as const));

        const orderedIds: string[] = [];
        const seenIds = new Set<string>();
        if (reqSeq >= curState.latestStructureSeq) {
          curState.latestStructureSeq = reqSeq;
          for (const inc of updated) {
            seenIds.add(inc.id);
            orderedIds.push(inc.id);
          }
          for (const cur of latestMeta.configOptions) {
            if (seenIds.has(cur.id)) continue;
            const f = ensureConfigFieldOrder(curState, cur.id);
            if (f.latestClientReqSeq > reqSeq || f.appliedSeq > reqSeq) {
              seenIds.add(cur.id);
              orderedIds.push(cur.id);
            }
          }
        } else {
          for (const cur of latestMeta.configOptions) {
            seenIds.add(cur.id);
            orderedIds.push(cur.id);
          }
        }

        const merged: SessionConfigOption[] = [];
        for (const id of orderedIds) {
          const cur = currentById.get(id);
          const inc = incomingById.get(id);
          const f = ensureConfigFieldOrder(curState, id);

          if (id === configId) {
            if (ownsTarget) {
              f.appliedSeq = reqSeq;
              if (inc) {
                merged.push(inc);
              } else if (cur) {
                merged.push({ ...cur, currentValue: value });
              }
            } else if (cur) {
              merged.push(cur);
            } else if (inc) {
              merged.push(inc);
            }
            continue;
          }

          if (f.latestClientReqSeq > reqSeq || f.appliedSeq > reqSeq) {
            if (cur) merged.push(cur);
            else if (inc) merged.push(inc);
            continue;
          }

          if (
            f.pendingClientReqSeq !== null &&
            f.pendingClientReqSeq < reqSeq
          ) {
            if (inc) merged.push(inc);
            else if (cur) merged.push(cur);
            continue;
          }

          if (inc) {
            if (!cur || !areConfigOptionsEqual(cur, inc)) {
              f.appliedSeq = reqSeq;
            }
            merged.push(inc);
          } else if (cur) {
            merged.push(cur);
          }
        }

        store.setConfigOptions(sessionKey, merged);
      } catch (err) {
        store.composer.settleConfigOptionRequest(
          sessionKey,
          configId,
          composerSeq,
        );
        if (!destroyed && connectionGeneration === reqGen) {
          const curState = configOrderByKey.get(sessionKey);
          const curTarget = curState?.fields.get(configId);
          if (curTarget) {
            if (curTarget.pendingClientReqSeq === reqSeq) {
              curTarget.pendingClientReqSeq = null;
            }
            if (curTarget.latestClientReqSeq === reqSeq) {
              curTarget.latestClientReqSeq = curTarget.appliedSeq;
            }
          }
        }
        throw err;
      }
    },

    async authenticate(methodId) {
      const drv = requireConnectedDriver();
      const method = drv.authMethods.find((m) => m.id === methodId);
      if (!method) {
        throw new SessionError(
          "INVALID_CONFIGURATION",
          `Unknown authentication method: ${methodId}`,
          { protocol: drv.version, phase: "auth" },
        );
      }
      await drv.authenticate(method);
    },

    async logout() {
      const drv = requireConnectedDriver();
      await drv.logout();
    },

    async destroy() {
      if (destroyed) return;
      destroyed = true;
      connectionGeneration += 1;
      connectAbort?.abort();
      for (const sk of cancelTimersByKey.keys()) {
        clearCancelTimer(sk);
      }
      for (const [, active] of [...activeTurnsByKey.entries()]) {
        const err = new SessionError(
          "CONTROLLER_DESTROYED",
          "ACP controller was destroyed",
        );
        if (!active.dispatched) {
          active.rejectDispatched(err);
        }
        active.rejectSettled(err);
      }
      activeTurnsByKey.clear();
      inFlightOpensByRemoteId.clear();
      postCancelReplacementGuard.clear();
      preservingHistory.clear();
      restoringSessions.clear();
      replayByKey.clear();
      configOrderByKey.clear();
      terminalDecoders.clear();
      sessionOptionsByKey.clear();
      retiredTombstones.clear();

      const oldDriver = driver;
      const oldRestoring = restoringDriver;
      driver = null;
      restoringDriver = null;
      store.destroy();
      if (oldDriver) {
        await oldDriver.close();
      }
      if (oldRestoring && oldRestoring !== oldDriver) {
        await oldRestoring.close();
      }
    },
  };
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function asString(val: unknown, maxLen = 16_384): string | undefined {
  if (typeof val !== "string") return undefined;
  return val.length <= maxLen ? val : val.slice(0, maxLen);
}

function asHttpUrl(val: unknown): string | undefined {
  const s = asString(val);
  if (!s) return undefined;
  try {
    const p = new URL(s).protocol;
    return p === "http:" || p === "https:" ? s : undefined;
  } catch {
    return undefined;
  }
}

function isAbsolutePath(p: string): boolean {
  return p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\");
}

function validateSessionOpts(
  opts: AcpSessionOptions,
  drv: InternalProtocolDriver,
  phase: "session/new" | "session/open",
): void {
  if (!isAbsolutePath(opts.cwd)) {
    throw new SessionError(
      "INVALID_CONFIGURATION",
      `ACP cwd must be an absolute path: ${opts.cwd}`,
      { protocol: drv.version, phase },
    );
  }
  if (opts.additionalDirectories?.some((d) => !isAbsolutePath(d))) {
    throw new SessionError(
      "INVALID_CONFIGURATION",
      "ACP additionalDirectories must contain only absolute paths",
      { protocol: drv.version, phase },
    );
  }
  if (opts.additionalDirectories?.length && !drv.additionalDirectories) {
    throw new SessionError(
      "INVALID_CONFIGURATION",
      "Agent does not support additionalDirectories",
      { protocol: drv.version, phase },
    );
  }
  for (const s of opts.mcpServers ?? []) {
    if (s.type === "sse" && drv.version !== 1) {
      throw new SessionError(
        "INVALID_CONFIGURATION",
        "SSE MCP servers are supported only in ACP v1",
        { protocol: drv.version, phase },
      );
    }
    if (!drv.mcp[s.type]) {
      throw new SessionError(
        "INVALID_CONFIGURATION",
        `Agent does not support ${s.type} MCP servers`,
        { protocol: drv.version, phase },
      );
    }
  }
}

async function wrapSessionRpc<T>(
  fn: () => Promise<T>,
  protocol: AcpProtocolVersion,
  phase: "session/new" | "session/open",
  allowAuth: boolean,
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof RequestError) {
      if (err.code === -32000) {
        throw new SessionError(
          "AUTH_REQUIRED",
          allowAuth
            ? "Agent requires authentication for this session operation"
            : "Agent requires authentication (disallowed by allowAuthentication: false)",
          { cause: err, protocol, phase },
        );
      }
      throw new SessionError(
        "SESSION_REJECTED",
        `Agent rejected ${phase}: ${err.message}`,
        {
          cause: err,
          protocol,
          phase,
          retryable: phase === "session/open",
        },
      );
    }
    throw err;
  }
}

function mapPromptFailure(
  err: unknown,
  protocol: AcpProtocolVersion,
  dispatched: boolean,
): SessionError {
  if (err instanceof SessionError) {
    if (
      dispatched &&
      err.code !== "CONTROLLER_DESTROYED" &&
      !err.completionUnknown
    ) {
      return new SessionError(err.code, err.message, {
        cause: err.cause ?? err,
        protocol: err.protocol ?? protocol,
        phase: err.phase ?? "prompt",
        retryable: false,
        accepted: true,
        completionUnknown: true,
      });
    }
    return err;
  }
  const definitelyNotDelivered =
    !dispatched ||
    (err instanceof RequestError &&
      (err.code === -32600 || err.code === -32601 || err.code === -32602));
  const accepted = !definitelyNotDelivered;
  return new SessionError(
    "TURN_INTERRUPTED",
    err instanceof Error ? err.message : String(err),
    {
      cause: err,
      protocol,
      phase: "prompt",
      retryable: !accepted,
      accepted,
      completionUnknown: accepted && !(err instanceof RequestError),
    },
  );
}

const TEXTUAL_APPLICATION_MIMES = new Set([
  "application/json",
  "application/jsonl",
  "application/ndjson",
  "application/ld+json",
  "application/xml",
  "application/xhtml+xml",
  "application/javascript",
  "application/x-javascript",
  "application/ecmascript",
  "application/typescript",
  "application/x-typescript",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/x-toml",
  "application/x-sh",
  "application/x-shellscript",
  "application/sql",
  "application/graphql",
]);

function isTextualMimeType(mimeType: string): boolean {
  const base = mimeType.split(";", 1)[0]!.trim().toLowerCase();
  if (!base) return false;
  if (base.startsWith("text/")) return true;
  if (
    base.endsWith("+json") ||
    base.endsWith("+xml") ||
    base.endsWith("+yaml")
  ) {
    return true;
  }
  return TEXTUAL_APPLICATION_MIMES.has(base);
}

function isWireUrl(candidate: string | undefined): candidate is string {
  if (
    !candidate ||
    candidate.startsWith("blob:") ||
    candidate.startsWith("data:")
  ) {
    return false;
  }
  try {
    return new URL(candidate).protocol.length > 1;
  } catch {
    return false;
  }
}

function resolveFileResourceUri(att: {
  readonly name: string;
  readonly previewUrl?: string;
}): string {
  if (isWireUrl(att.previewUrl)) {
    return att.previewUrl;
  }
  const segments = att.name
    .replace(/\\/g, "/")
    .split("/")
    .filter((seg) => seg.length > 0)
    .map((seg) => encodeURIComponent(seg));
  return `file:///${segments.length > 0 ? segments.join("/") : "attachment"}`;
}

function tryDecodeStrictBase64Utf8(b64: string): string | null {
  try {
    const bin = globalThis.atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function mapComposerAttachmentToPromptBlock(
  att: ComposerAttachment,
  drv: InternalProtocolDriver,
): AcpContentBlock {
  const kind = att.kind ?? "image";
  if (kind === "file") {
    if (!drv.promptCapabilities.embeddedContext) {
      throw new SessionError(
        "CAPABILITY_REQUIRED",
        "Agent does not support file attachments (embeddedContext)",
        {
          protocol: drv.version,
          phase: "prompt",
          accepted: false,
          completionUnknown: false,
        },
      );
    }
    const isEmptyZeroByte = att.dataBase64 === "" && att.byteLength === 0;
    if (
      typeof att.dataBase64 !== "string" ||
      (att.dataBase64.length === 0 && !isEmptyZeroByte)
    ) {
      throw new SessionError(
        "INVALID_CONFIGURATION",
        `Attachment "${att.name}" has no inline content`,
        {
          protocol: drv.version,
          phase: "prompt",
          accepted: false,
          completionUnknown: false,
        },
      );
    }
    const uri = resolveFileResourceUri(att);
    const mimeType = att.mimeType.trim() || "application/octet-stream";
    if (isTextualMimeType(mimeType)) {
      if (att.dataBase64.length === 0) {
        return {
          type: "resource",
          resource: { uri, mimeType, text: "" },
        };
      }
      const decoded = tryDecodeStrictBase64Utf8(att.dataBase64);
      if (decoded !== null) {
        return {
          type: "resource",
          resource: { uri, mimeType, text: decoded },
        };
      }
    }
    return {
      type: "resource",
      resource: { uri, mimeType, blob: att.dataBase64 },
    };
  }

  if (!drv.promptCapabilities.image) {
    throw new SessionError(
      "CAPABILITY_REQUIRED",
      "Agent does not support image prompt blocks",
      {
        protocol: drv.version,
        phase: "prompt",
        accepted: false,
        completionUnknown: false,
      },
    );
  }
  if (typeof att.dataBase64 !== "string" || att.dataBase64.length === 0) {
    throw new SessionError(
      "INVALID_CONFIGURATION",
      `Attachment "${att.name}" has no inline content`,
      {
        protocol: drv.version,
        phase: "prompt",
        accepted: false,
        completionUnknown: false,
      },
    );
  }
  return {
    type: "image",
    mimeType: att.mimeType,
    data: att.dataBase64,
    ...(isWireUrl(att.previewUrl) ? { uri: att.previewUrl } : {}),
  };
}

function toV2SessionReq(opts: AcpSessionOptions): acpV2.NewSessionRequest {
  return {
    cwd: opts.cwd as acpV2.AbsolutePath,
    ...(opts.additionalDirectories?.length
      ? {
          additionalDirectories: [
            ...opts.additionalDirectories,
          ] as acpV2.AbsolutePath[],
        }
      : {}),
    ...(opts.mcpServers?.length
      ? {
          mcpServers: opts.mcpServers.map((s): acpV2.McpServer => {
            if (s.type === "stdio") {
              return {
                type: "stdio",
                name: s.name,
                command: s.command as acpV2.AbsolutePath,
                ...(s.args?.length ? { args: [...s.args] } : {}),
                ...(s.env?.length ? { env: [...s.env] } : {}),
              };
            }
            return {
              type: "http",
              name: s.name,
              url: s.url,
              ...(s.headers?.length ? { headers: [...s.headers] } : {}),
            };
          }),
        }
      : {}),
  };
}

function toV1SessionReq(opts: AcpSessionOptions): acpV1.NewSessionRequest {
  return {
    cwd: opts.cwd,
    mcpServers: (opts.mcpServers ?? []).map((s): acpV1.McpServer => {
      if (s.type === "stdio") {
        return {
          name: s.name,
          command: s.command,
          args: [...(s.args ?? [])],
          env: [...(s.env ?? [])],
        };
      }
      return {
        type: s.type,
        name: s.name,
        url: s.url,
        headers: [...(s.headers ?? [])],
      };
    }),
    ...(opts.additionalDirectories?.length
      ? { additionalDirectories: [...opts.additionalDirectories] }
      : {}),
  };
}

function normalizeAuthMethods(raw: unknown): AcpAuthMethod[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 64).flatMap((item, idx) => {
    if (!isRecord(item)) return [];
    const id =
      asString(item["methodId"]) ?? asString(item["id"]) ?? `auth-${idx}`;
    const name =
      asString(item["name"]) ?? asString(item["title"]) ?? `Auth ${idx + 1}`;
    const description = asString(item["description"]);
    const type = asString(item["type"]) ?? "agent";
    return [
      {
        id,
        name,
        ...(description !== undefined ? { description } : {}),
        type,
      },
    ];
  });
}

function normalizePermissionOptions(raw: unknown): PermissionOptionItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 32).flatMap((item, idx) => {
    if (!isRecord(item)) return [];
    const description = asString(item["description"]);
    const durationLabel =
      asString(item["durationLabel"]) ?? asString(item["duration"]);
    return [
      {
        id:
          asString(item["optionId"]) ?? asString(item["id"]) ?? `option-${idx}`,
        name:
          asString(item["name"]) ??
          asString(item["label"]) ??
          `Option ${idx + 1}`,
        kind: asString(item["kind"]) ?? "unknown",
        ...(description !== undefined ? { description } : {}),
        ...(durationLabel !== undefined ? { durationLabel } : {}),
      },
    ];
  });
}

function asFiniteTimestamp(val: unknown): number | undefined {
  return typeof val === "number" && Number.isFinite(val) && val > 0
    ? val
    : undefined;
}

function asNonNegativeInt(val: unknown): number | undefined {
  return typeof val === "number" && Number.isFinite(val) && val >= 0
    ? Math.trunc(val)
    : undefined;
}

function asPositiveInt(val: unknown): number | undefined {
  return typeof val === "number" && Number.isFinite(val) && val >= 1
    ? Math.trunc(val)
    : undefined;
}

function parseWireTokenUsage(
  raw: unknown,
  defaultScope: "turn" | "session",
): SessionTokenUsage | undefined {
  if (!isRecord(raw)) return undefined;
  const scope =
    raw["scope"] === "turn" || raw["scope"] === "session"
      ? raw["scope"]
      : defaultScope;
  const inputTokens =
    asNonNegativeInt(raw["inputTokens"]) ??
    asNonNegativeInt(raw["promptTokens"]);
  const outputTokens =
    asNonNegativeInt(raw["outputTokens"]) ??
    asNonNegativeInt(raw["completionTokens"]);
  const cachedReadTokens = asNonNegativeInt(raw["cachedReadTokens"]);
  const cachedWriteTokens = asNonNegativeInt(raw["cachedWriteTokens"]);
  const reasoningTokens =
    asNonNegativeInt(raw["reasoningTokens"]) ??
    asNonNegativeInt(raw["thoughtTokens"]);
  const totalTokens = asNonNegativeInt(raw["totalTokens"]);
  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    cachedReadTokens === undefined &&
    cachedWriteTokens === undefined &&
    reasoningTokens === undefined &&
    totalTokens === undefined
  ) {
    return undefined;
  }
  return {
    scope,
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cachedReadTokens !== undefined ? { cachedReadTokens } : {}),
    ...(cachedWriteTokens !== undefined ? { cachedWriteTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
  };
}

function parseWireContextOccupancy(
  raw: unknown,
): SessionContextOccupancy | undefined {
  if (!isRecord(raw)) return undefined;
  const usedTokens =
    asNonNegativeInt(raw["usedTokens"]) ?? asNonNegativeInt(raw["used"]);
  const contextWindow =
    asNonNegativeInt(raw["contextWindow"]) ?? asNonNegativeInt(raw["size"]);
  if (
    usedTokens === undefined ||
    contextWindow === undefined ||
    contextWindow <= 0
  ) {
    return undefined;
  }
  const bd = isRecord(raw["breakdown"]) ? raw["breakdown"] : undefined;
  const systemTokens = asNonNegativeInt(bd?.["systemTokens"]);
  const toolsTokens = asNonNegativeInt(bd?.["toolsTokens"]);
  const messagesTokens = asNonNegativeInt(bd?.["messagesTokens"]);
  const hasBreakdown =
    systemTokens !== undefined ||
    toolsTokens !== undefined ||
    messagesTokens !== undefined;
  return {
    usedTokens,
    contextWindow,
    ...(hasBreakdown
      ? {
          breakdown: {
            ...(systemTokens !== undefined ? { systemTokens } : {}),
            ...(toolsTokens !== undefined ? { toolsTokens } : {}),
            ...(messagesTokens !== undefined ? { messagesTokens } : {}),
          },
        }
      : {}),
  };
}

function areConfigOptionsEqual(
  a: SessionConfigOption,
  b: SessionConfigOption,
): boolean {
  if (
    a.id !== b.id ||
    a.name !== b.name ||
    a.description !== b.description ||
    a.category !== b.category ||
    a.type !== b.type ||
    a.currentValue !== b.currentValue ||
    Boolean(a.readOnly) !== Boolean(b.readOnly)
  ) {
    return false;
  }
  const aOpts = a.options ?? [];
  const bOpts = b.options ?? [];
  if (aOpts.length !== bOpts.length) return false;
  for (let i = 0; i < aOpts.length; i += 1) {
    const ao = aOpts[i]!;
    const bo = bOpts[i]!;
    if (
      ao.id !== bo.id ||
      ao.name !== bo.name ||
      ao.group !== bo.group ||
      ao.description !== bo.description
    ) {
      return false;
    }
  }
  return true;
}

function normalizeConfigOptions(raw: unknown): SessionConfigOption[] {
  if (!Array.isArray(raw)) return [];
  const out: SessionConfigOption[] = [];
  for (const item of raw.slice(0, 256)) {
    if (!isRecord(item)) continue;
    const id = asString(item["configId"]) ?? asString(item["id"]);
    if (!id) continue;
    const isBool =
      item["type"] === "boolean" || typeof item["currentValue"] === "boolean";
    const currentValue =
      typeof item["currentValue"] === "boolean"
        ? item["currentValue"]
        : (asString(item["currentValue"]) ?? "");
    const choices: {
      id: string;
      name: string;
      group?: string;
      description?: string;
    }[] = [];
    if (Array.isArray(item["options"])) {
      for (const opt of item["options"].slice(0, 256)) {
        if (!isRecord(opt)) continue;
        if (Array.isArray(opt["options"])) {
          const groupName = asString(opt["name"]) ?? asString(opt["group"]);
          for (const sub of opt["options"].slice(0, 256)) {
            if (!isRecord(sub)) continue;
            const val = asString(sub["value"]) ?? asString(sub["id"]);
            if (!val) continue;
            const desc = asString(sub["description"]);
            choices.push({
              id: val,
              name: asString(sub["name"]) ?? val,
              ...(groupName ? { group: groupName } : {}),
              ...(desc !== undefined ? { description: desc } : {}),
            });
          }
        } else {
          const val = asString(opt["value"]) ?? asString(opt["id"]);
          if (!val) continue;
          const desc = asString(opt["description"]);
          choices.push({
            id: val,
            name: asString(opt["name"]) ?? val,
            ...(desc !== undefined ? { description: desc } : {}),
          });
        }
      }
    }
    const desc = asString(item["description"]);
    const cat = asString(item["category"]);
    out.push({
      id,
      name: asString(item["name"]) ?? id,
      type: isBool ? "boolean" : "select",
      currentValue,
      ...(desc !== undefined ? { description: desc } : {}),
      ...(cat !== undefined ? { category: cat } : {}),
      ...(choices.length > 0 ? { options: choices } : {}),
    });
  }
  return out;
}

function normalizeModes(raw: unknown): SessionConfigOption[] {
  if (!isRecord(raw) || !Array.isArray(raw["availableModes"])) return [];
  const choices: { id: string; name: string; description?: string }[] = [];
  for (const m of raw["availableModes"].slice(0, 256)) {
    if (!isRecord(m)) continue;
    const id = asString(m["id"]);
    if (!id) continue;
    const desc = asString(m["description"]);
    choices.push({
      id,
      name: asString(m["name"]) ?? id,
      ...(desc !== undefined ? { description: desc } : {}),
    });
  }
  if (choices.length === 0) return [];
  return [
    {
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: asString(raw["currentModeId"]) ?? "",
      options: choices,
    },
  ];
}

function normalizeCommands(raw: unknown): SessionCommandDescriptor[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 256).flatMap((item) => {
    if (!isRecord(item)) return [];
    const name = asString(item["name"]);
    if (!name) return [];
    const desc = asString(item["description"]);
    const input = isRecord(item["input"]) ? item["input"] : undefined;
    const hint = input ? asString(input["hint"]) : undefined;
    return [
      {
        name,
        ...(desc !== undefined ? { description: desc } : {}),
        ...(hint !== undefined ? { inputHint: hint } : {}),
      },
    ];
  });
}

function normalizeSessionList(raw: unknown): AcpSessionListPage {
  if (!isRecord(raw) || !Array.isArray(raw["sessions"])) {
    return { sessions: [] };
  }
  const sessions: AcpSessionSummary[] = [];
  for (const item of raw["sessions"].slice(0, 256)) {
    if (!isRecord(item)) continue;
    const sessionId = asString(item["sessionId"]);
    if (!sessionId) continue;
    const title = asString(item["title"]);
    const updatedAt = asString(item["updatedAt"]);
    const cwd = asString(item["cwd"]);
    sessions.push({
      sessionId,
      ...(title !== undefined ? { title } : {}),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
      ...(cwd !== undefined ? { cwd } : {}),
    });
  }
  const nextCursor = asString(raw["nextCursor"]);
  return {
    sessions,
    ...(nextCursor !== undefined ? { nextCursor } : {}),
  };
}

function extractChunkText(rawContent: unknown): string {
  if (typeof rawContent === "string") return rawContent;
  if (isRecord(rawContent)) {
    if (typeof rawContent["text"] === "string") return rawContent["text"];
    if (
      isRecord(rawContent["resource"]) &&
      typeof rawContent["resource"]["text"] === "string"
    ) {
      return rawContent["resource"]["text"];
    }
    return "";
  }
  if (Array.isArray(rawContent)) {
    return rawContent.map(extractChunkText).join("");
  }
  return "";
}

function asWirePayloadString(val: unknown, maxLen: number): string | undefined {
  if (typeof val !== "string") return undefined;
  return val.length <= maxLen ? val : val.slice(0, maxLen);
}

function decodeBase64Bytes(
  b64: string,
  decoder: TextDecoder,
  stream: boolean,
): string {
  try {
    const bin = globalThis.atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return decoder.decode(bytes, { stream });
  } catch {
    return "";
  }
}

function matchNumberedLinePrefixLen(
  text: string,
  start: number,
  end: number,
): number {
  if (start === end) return 0;
  let i = start;
  while (i < end) {
    const c = text.charCodeAt(i);
    if (c < 48 || c > 57) break;
    i += 1;
  }
  if (
    i > start &&
    i + 1 < end &&
    text.charCodeAt(i) === 58 &&
    text.charCodeAt(i + 1) === 32
  ) {
    return i + 2 - start;
  }
  return -1;
}

function stripNumberedFileDisplayText(rawText: string): string {
  if (rawText.length === 0) return rawText;
  let hasNumberedLine = false;
  const parts: string[] = [];
  let cursor = 0;
  while (cursor <= rawText.length) {
    const nl = rawText.indexOf("\n", cursor);
    const lineEnd = nl === -1 ? rawText.length : nl;
    const prefixLen = matchNumberedLinePrefixLen(rawText, cursor, lineEnd);
    if (prefixLen < 0) {
      return rawText;
    }
    if (prefixLen > 0) {
      hasNumberedLine = true;
    }
    const strippedLine = rawText.slice(cursor + prefixLen, lineEnd);
    if (nl === -1) {
      parts.push(strippedLine);
      break;
    }
    parts.push(`${strippedLine}\n`);
    cursor = nl + 1;
  }
  return hasNumberedLine ? parts.join("") : rawText;
}

function projectAcpToolUpdate(
  toolCallId: string,
  raw: Record<string, unknown>,
  updateKind: "tool_call" | "tool_call_update" | "tool_call_content_chunk",
  isLive = true,
) {
  const rawStatusStr = asString(raw["status"]);
  let status: ToolStatus | undefined;
  let rawStatus: string | undefined;
  if (rawStatusStr !== undefined) {
    const norm = normalizeToolStatus(rawStatusStr);
    status = norm.status;
    rawStatus = norm.rawStatus;
  }

  const meta = isRecord(raw["_meta"]) ? raw["_meta"] : undefined;
  if (meta?.["verdict"] === "auto_denied") {
    status = "auto_denied";
    rawStatus = undefined;
  }
  const timing = meta && isRecord(meta["timing"]) ? meta["timing"] : undefined;
  const parentCallId =
    asString(raw["parentToolCallId"]) ??
    asString(raw["parentCallId"]) ??
    asString(meta?.["parentToolCallId"]) ??
    asString(meta?.["parentCallId"]);

  const explicitStartedAt = asFiniteTimestamp(timing?.["startedAt"]);
  const explicitCompletedAt = asFiniteTimestamp(timing?.["completedAt"]);
  const nowMs = isLive ? Date.now() : undefined;
  const startedAt =
    explicitStartedAt ??
    (updateKind === "tool_call" && nowMs !== undefined ? nowMs : undefined);
  const completedAt =
    explicitCompletedAt ??
    (status !== undefined && !isToolStatusActive(status) && nowMs !== undefined
      ? nowMs
      : undefined);

  const locations: string[] | undefined = Array.isArray(raw["locations"])
    ? raw["locations"]
        .slice(0, 32)
        .flatMap((loc) =>
          typeof loc === "string"
            ? [loc]
            : isRecord(loc) && typeof loc["path"] === "string"
              ? [loc["path"]]
              : [],
        )
    : undefined;

  let presentation: ToolPresentation | undefined;
  let outputText: string | undefined;
  const supplementary: SupplementaryBlock[] = [];

  const contentItems = Array.isArray(raw["content"])
    ? raw["content"].slice(0, 64)
    : isRecord(raw["content"])
      ? [raw["content"]]
      : [];

  const textChunks: string[] = [];
  for (const item of contentItems) {
    if (!isRecord(item)) continue;
    const itemType = asString(item["type"]);
    if (itemType === "diff" && typeof item["path"] === "string") {
      const oldText =
        typeof item["oldText"] === "string" ? item["oldText"] : undefined;
      presentation = {
        kind: "diff",
        path: item["path"],
        ...(oldText !== undefined ? { oldText } : {}),
        newText: typeof item["newText"] === "string" ? item["newText"] : "",
      };
    } else if (itemType === "terminal") {
      const cmd = asString(item["command"]);
      const cwd = asString(item["cwd"]);
      const exitCode =
        typeof item["exitCode"] === "number" ? item["exitCode"] : undefined;
      presentation = {
        kind: "terminal",
        ...(cmd !== undefined ? { command: cmd } : {}),
        ...(cwd !== undefined ? { cwd } : {}),
        ...(exitCode !== undefined ? { exitCode } : {}),
      };
    } else if (itemType === "content" && isRecord(item["content"])) {
      const inner = item["content"];
      if (typeof inner["text"] === "string") {
        textChunks.push(inner["text"]);
      } else if (
        inner["type"] === "resource_link" &&
        typeof inner["uri"] === "string"
      ) {
        supplementary.push({
          kind: "link",
          title: asString(inner["name"]) ?? inner["uri"],
          uri: inner["uri"],
        });
      }
    } else if (typeof item["text"] === "string") {
      textChunks.push(item["text"]);
    }
  }

  if (textChunks.length > 0) {
    outputText = textChunks.join("\n");
  } else if (typeof raw["rawOutput"] === "string") {
    outputText = raw["rawOutput"];
  }

  const title = asString(raw["title"]);
  const toolKind = asString(raw["kind"]);
  const input = raw["rawInput"];
  let inputText = typeof input === "string" ? input : undefined;
  if (isRecord(input)) {
    const filePath =
      asString(input["filePath"]) ??
      asString(input["file_path"]) ??
      asString(input["path"]) ??
      asString(input["Path"]);
    const queryStr = asString(input["query"]) ?? asString(input["pattern"]);
    const urlStr = asString(input["url"]) ?? asString(input["uri"]);

    if (
      !presentation &&
      (toolKind === "execute" || toolKind === "terminal") &&
      typeof input["command"] === "string"
    ) {
      const cwd = asString(input["cwd"]);
      presentation = {
        kind: "terminal",
        command: input["command"],
        ...(cwd !== undefined ? { cwd } : {}),
        ...(input["background"] === true ? { background: true } : {}),
      };
    } else if (
      !presentation &&
      filePath !== undefined &&
      (toolKind === "read" || (toolKind === undefined && !queryStr && !urlStr))
    ) {
      const explicitStart = asPositiveInt(
        input["startLine"] ?? input["StartLine"],
      );
      const explicitEnd = asPositiveInt(input["endLine"] ?? input["EndLine"]);
      const offsetLine = asPositiveInt(input["offset"]);
      const rawLimit = input["limit"];
      const limitCount =
        typeof rawLimit === "number" && Number.isFinite(rawLimit)
          ? Math.trunc(rawLimit)
          : undefined;

      const startLine = explicitStart ?? offsetLine;
      const endLine =
        explicitEnd !== undefined
          ? startLine === undefined || explicitEnd >= startLine
            ? explicitEnd
            : undefined
          : startLine !== undefined &&
              limitCount !== undefined &&
              limitCount > 0
            ? startLine + limitCount - 1
            : undefined;
      presentation = {
        kind: "read",
        path: filePath,
        ...(startLine !== undefined ? { startLine } : {}),
        ...(endLine !== undefined ? { endLine } : {}),
      };
    } else if (
      !presentation &&
      (toolKind === "search" || queryStr !== undefined)
    ) {
      if (urlStr || toolKind === "web" || toolKind === "fetch") {
        presentation = {
          kind: "web",
          mode: urlStr ? "fetch" : "search",
          queryOrUrl: urlStr ?? queryStr ?? "",
        };
      } else if (queryStr) {
        const glob = asString(input["glob"]) ?? asString(input["include"]);
        presentation = {
          kind: "search",
          query: queryStr,
          ...(glob !== undefined ? { glob } : {}),
        };
      }
    } else if (!presentation && urlStr !== undefined) {
      presentation = {
        kind: "web",
        mode: "fetch",
        queryOrUrl: urlStr,
      };
    }
    if (!presentation && updateKind !== "tool_call_content_chunk") {
      inputText = JSON.stringify(input);
    }
  }
  const output = raw["rawOutput"];
  if (
    outputText === undefined &&
    updateKind !== "tool_call_content_chunk" &&
    isRecord(output) &&
    isRecord(output["metadata"])
  ) {
    const display = output["metadata"]["display"];
    if (
      isRecord(display) &&
      display["type"] === "file" &&
      typeof display["text"] === "string"
    ) {
      outputText = stripNumberedFileDisplayText(display["text"]);
    }
  }

  return {
    toolCallId,
    ...(parentCallId !== undefined ? { parentCallId } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(toolKind !== undefined ? { toolKind } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(rawStatus !== undefined ? { rawStatus } : {}),
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(completedAt !== undefined ? { completedAt } : {}),
    ...(locations !== undefined ? { locations } : {}),
    ...(inputText !== undefined ? { inputText } : {}),
    ...(outputText !== undefined
      ? {
          outputMode:
            updateKind === "tool_call_content_chunk"
              ? ("append" as const)
              : ("replace" as const),
          outputText,
        }
      : {}),
    ...(presentation !== undefined ? { presentation } : {}),
    ...(supplementary.length > 0 ? { supplementary } : {}),
  };
}

function trackPromptWireDispatch(source: AcpWireStream): {
  readonly stream: AcpWireStream;
  onNextPromptWrite(
    sessionId: string,
    onDispatched: () => void,
    onRejected: (err: unknown) => void,
  ): void;
} {
  const waiters = new Map<
    string,
    { onDispatched: () => void; onRejected: (err: unknown) => void }[]
  >();

  const popWaiter = (sessionId: string) => {
    const queue = waiters.get(sessionId);
    const waiter = queue?.shift();
    if (queue && queue.length === 0) waiters.delete(sessionId);
    return waiter;
  };

  const wrappedWritable = new WritableStream<unknown>({
    async write(msg) {
      const promptSessionId =
        isRecord(msg) &&
        msg["method"] === "session/prompt" &&
        "id" in msg &&
        isRecord(msg["params"]) &&
        typeof msg["params"]["sessionId"] === "string"
          ? msg["params"]["sessionId"]
          : undefined;

      const writer = source.writable.getWriter();
      try {
        await writer.write(msg);
      } catch (err) {
        if (promptSessionId !== undefined) {
          popWaiter(promptSessionId)?.onRejected(err);
        }
        throw err;
      } finally {
        writer.releaseLock();
      }
      if (promptSessionId !== undefined) {
        popWaiter(promptSessionId)?.onDispatched();
      }
    },
    async close() {
      const writer = source.writable.getWriter();
      try {
        await writer.close();
      } finally {
        writer.releaseLock();
      }
    },
    async abort(reason) {
      const writer = source.writable.getWriter();
      try {
        await writer.abort(reason);
      } finally {
        writer.releaseLock();
      }
    },
  });

  return {
    stream: { readable: source.readable, writable: wrappedWritable },
    onNextPromptWrite(sessionId, onDispatched, onRejected) {
      const queue = waiters.get(sessionId) ?? [];
      queue.push({ onDispatched, onRejected });
      waiters.set(sessionId, queue);
    },
  };
}

function observeInitializeVersion(source: AcpWireStream): {
  readonly stream: AcpWireStream;
  getNegotiatedVersion(): number | undefined;
} {
  let initId: unknown;
  let negotiated: number | undefined;

  const wrappedWritable = new WritableStream<unknown>({
    async write(msg) {
      const candidates = Array.isArray(msg) ? msg : [msg];
      for (const c of candidates) {
        if (isRecord(c) && c["method"] === "initialize" && "id" in c) {
          initId = c["id"];
        }
      }
      const writer = source.writable.getWriter();
      try {
        await writer.write(msg);
      } finally {
        writer.releaseLock();
      }
    },
    async close() {
      const writer = source.writable.getWriter();
      try {
        await writer.close();
      } finally {
        writer.releaseLock();
      }
    },
    async abort(reason) {
      const writer = source.writable.getWriter();
      try {
        await writer.abort(reason);
      } finally {
        writer.releaseLock();
      }
    },
  });

  const wrappedReadable = source.readable.pipeThrough(
    new TransformStream<unknown, unknown>({
      transform(msg, ctrl) {
        const candidates = Array.isArray(msg) ? msg : [msg];
        for (const c of candidates) {
          if (
            isRecord(c) &&
            c["id"] === initId &&
            isRecord(c["result"]) &&
            typeof c["result"]["protocolVersion"] === "number"
          ) {
            negotiated = c["result"]["protocolVersion"];
          }
        }
        ctrl.enqueue(msg);
      },
    }),
  );

  return {
    stream: { readable: wrappedReadable, writable: wrappedWritable },
    getNegotiatedVersion: () => negotiated,
  };
}

async function closeWireStreamQuietly(stream: AcpWireStream): Promise<void> {
  try {
    const writer = stream.writable.getWriter();
    try {
      await writer.close();
    } finally {
      writer.releaseLock();
    }
  } catch {
    // Ignore errors when closing an abandoned negotiation probe.
  }
}
