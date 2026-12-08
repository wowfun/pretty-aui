import "./zod-csp-init.js";
import * as acpV1 from "@agentclientprotocol/sdk";
import { RequestError } from "@agentclientprotocol/sdk";
import * as acpV2 from "@agentclientprotocol/sdk/experimental/v2";
import {
  SessionError,
  createConversationStore,
  findMatchingApprovalOption,
  type ContentBlock,
  type ConversationStore,
  type ConversationStoreOptions,
  type ElicitationFieldValue,
  type ElicitationResolution,
  type PermissionOptionItem,
  type PermissionResolution,
  type PlanEntryItem,
  type SessionCommandDescriptor,
  type SessionConfigOption,
  type SessionKey,
  type SupplementaryBlock,
  type ToolPresentation,
  type ToolStatus,
  type TurnSubmission,
} from "@pretty-aui/session";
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

export interface AcpController {
  readonly store: ConversationStore;
  readonly protocolVersion: AcpProtocolVersion | null;
  readonly authMethods: readonly AcpAuthMethod[];
  readonly capabilities: AcpCapabilities;
  readonly promptCapabilities: AcpPromptCapabilities;

  connect(): Promise<void>;
  reconnect(): Promise<void>;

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
    explicitBlocks?: readonly ContentBlock[],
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
    blocks: readonly ContentBlock[],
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

export function createAcpController(
  options: AcpControllerOptions,
): AcpController {
  const store = options.store ?? createConversationStore(options.limits);
  const protocolPolicy: AcpProtocolPolicy = options.protocol ?? "auto";
  const allowAuthentication = options.allowAuthentication ?? true;
  const cancelAckTimeoutMs = Math.max(
    50,
    options.cancelAckTimeoutMs ?? DEFAULT_CANCEL_ACK_TIMEOUT_MS,
  );
  const clientInfo: AcpClientInfo = options.clientInfo ?? {
    name: "pretty-aui",
    version: "0.2.0-rc.1",
  };

  let driver: InternalProtocolDriver | null = null;
  let connectAbort: AbortController | null = null;
  let connectionGeneration = 0;
  let nextControllerTurnSeq = 1;
  let destroyed = false;

  const sessionOptionsByKey = new Map<SessionKey, AcpSessionOptions>();
  const activeTurnsByKey = new Map<SessionKey, ActiveTurnContext>();
  const postCancelReplacementGuard = new Set<SessionKey>();
  const inFlightOpensByRemoteId = new Map<string, Promise<SessionKey>>();
  const replayByKey = new Map<
    SessionKey,
    {
      currentTurnId: string | null;
      lastRole: "user" | "assistant" | "thought" | null;
      turnSeq: number;
    }
  >();
  const terminalDecoders = new Map<string, TextDecoder>();
  const cancelTimersByKey = new Map<
    SessionKey,
    ReturnType<typeof setTimeout>
  >();
  const retiredTombstones = new Map<string, TombstoneEntry>();

  const clearTerminalDecodersForSession = (sessionKey: SessionKey): void => {
    const prefix = `${sessionKey}\u0000`;
    for (const k of [...terminalDecoders.keys()]) {
      if (k.startsWith(prefix)) terminalDecoders.delete(k);
    }
  };

  const runWithReplayLoad = async <T>(
    sessionKey: SessionKey,
    fn: () => Promise<T>,
  ): Promise<T> => {
    replayByKey.set(sessionKey, {
      currentTurnId: null,
      lastRole: null,
      turnSeq: 0,
    });
    try {
      return await fn();
    } finally {
      const rep = replayByKey.get(sessionKey);
      replayByKey.delete(sessionKey);
      const snap = store.getSessionSnapshot(sessionKey);
      if (snap) {
        const turnToSettle = rep?.currentTurnId ?? snap.activeTurnId;
        if (turnToSettle) {
          store.settleTurn({
            sessionKey,
            turnId: turnToSettle,
            status: "completed",
          });
        } else if (
          snap.items.some((it) => it.kind === "message" && it.streaming)
        ) {
          store.settleTurn({
            sessionKey,
            turnId: "replay_init",
            status: "completed",
          });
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
  ): Promise<{
    outcome:
      { outcome: "selected"; optionId: string } | { outcome: "cancelled" };
  }> => {
    if (destroyed || isRetiredRemoteSession(remoteSessionId)) {
      if (isRetiredRemoteSession(remoteSessionId)) {
        store.emitDiagnostic({
          code: "STALE_SESSION_STATE",
          sessionId: remoteSessionId,
        });
      }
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
  ): Promise<
    | { action: "accept"; content?: Record<string, ElicitationFieldValue> }
    | { action: "decline" | "cancel" }
  > => {
    if (destroyed) return { action: "cancel" };
    if (remoteSessionId && isRetiredRemoteSession(remoteSessionId)) {
      store.emitDiagnostic({
        code: "STALE_SESSION_STATE",
        sessionId: remoteSessionId,
      });
      return { action: "cancel" };
    }

    const sessionKey = remoteSessionId
      ? resolveLiveSessionKey(remoteSessionId)
      : store.getSnapshot().activeSessionKey;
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
          store.getSessionSnapshot(sessionKey)?.remoteSessionId ??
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
  ): void => {
    if (destroyed || !isRecord(rawUpdate)) return;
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
        const snap = store.getSessionSnapshot(sessionKey);
        if (!snap) return;

        // 1. If session is in `cancelling` fence, consume fence acknowledgement!
        if (snap.cancellingFenceCount > 0) {
          const nextFence = snap.cancellingFenceCount - 1;
          store.setCancellingFence(sessionKey, nextFence);
          if (nextFence === 0) {
            clearCancelTimer(sessionKey);
            if (snap.phase === "cancelling") {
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

    const ensureReplayTurn = (
      role: "user" | "assistant" | "thought",
    ): string | undefined => {
      const rep = replayByKey.get(sessionKey);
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
      if (
        role === "user" &&
        !replayByKey.has(sessionKey) &&
        activeTurnsByKey.has(sessionKey)
      ) {
        return;
      }
      const replayTurnId = ensureReplayTurn(role);
      store.appendMessageDelta({
        sessionKey,
        role,
        delta: text,
        ...(replayTurnId !== undefined ? { turnId: replayTurnId } : {}),
        ...(msgId !== undefined ? { messageId: msgId } : {}),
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
      } else if (
        !replayByKey.has(sessionKey) &&
        activeTurnsByKey.has(sessionKey)
      ) {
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
      const projected = projectAcpToolUpdate(toolCallId, rawUpdate, kind);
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
      store.upsertToolCall(sessionKey, {
        toolCallId: `terminal:${terminalId}`,
        ...(replayTurnId !== undefined ? { turnId: replayTurnId } : {}),
        ...(cmd !== undefined ? { title: cmd } : {}),
        toolKind: "terminal",
        status: exited ? "completed" : "in_progress",
        presentation: {
          kind: "terminal",
          ...(cmd !== undefined ? { command: cmd } : {}),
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
        store.setConfigOptions(sessionKey, opts);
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
        const snap = store.getSessionSnapshot(sessionKey);
        if (snap) {
          const updated = snap.configOptions.map((opt) =>
            opt.id === "mode" ? { ...opt, currentValue: modeId } : opt,
          );
          store.setConfigOptions(sessionKey, updated);
        }
      }
    }
  };

  const handleUnexpectedDisconnect = (): void => {
    if (destroyed) return;
    driver = null;
    inFlightOpensByRemoteId.clear();
    terminalDecoders.clear();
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
          nextSessionPhase: "error",
        });
      }
      active.rejectSettled(err);
    }
    for (const sk of cancelTimersByKey.keys()) {
      clearCancelTimer(sk);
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
      return connectV1Driver(stream);
    }
    if (protocolPolicy === 2) {
      const stream = await openAttempt(2, 1);
      return connectV2Driver(stream);
    }

    // `"auto"`: probe v2 on attempt 1; if agent negotiates version 1, close probe cleanly
    // without emitting disconnect errors and open a fresh v1 transport on attempt 2!
    const probeStream = await openAttempt(2, 1);
    const observed = observeInitializeVersion(probeStream);
    try {
      return await connectV2Driver(observed.stream);
    } catch (err) {
      if (observed.getNegotiatedVersion() !== 1) {
        throw err;
      }
      await closeWireStreamQuietly(probeStream);
      const v1Stream = await openAttempt(1, 2);
      return connectV1Driver(v1Stream);
    }
  };

  const connectV2Driver = async (
    rawStream: AcpWireStream,
  ): Promise<InternalProtocolDriver> => {
    const dispatchTracked = trackPromptWireDispatch(rawStream);
    const stream = dispatchTracked.stream;
    let reportDisconnect = false;
    const app = acpV2
      .client({ name: clientInfo.name })
      .onRequest(
        acpV2.methods.client.session.requestPermission,
        async ({ params }) =>
          handlePermissionRequest(params.sessionId, 2, params as unknown),
      )
      .onRequest(acpV2.methods.client.elicitation.create, async ({ params }) =>
        handleElicitationRequest(
          "sessionId" in params && typeof params.sessionId === "string"
            ? params.sessionId
            : undefined,
          params as unknown,
        ),
      )
      .onNotification(acpV2.methods.client.session.update, ({ params }) => {
        handleSessionUpdate(params.sessionId, params.update, 2);
      })
      .onNotification(
        acpV2.methods.client.elicitation.complete,
        ({ params }) => {
          store.completeElicitationById(params.elicitationId);
        },
      );

    const connection = app.connect(stream as acpV2.Stream);
    void connection.closed.then(() => {
      if (reportDisconnect) handleUnexpectedDisconnect();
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
          handlePermissionRequest(params.sessionId, 1, params as unknown),
      )
      .onRequest(acpV1.methods.client.elicitation.create, async ({ params }) =>
        handleElicitationRequest(
          "sessionId" in params && typeof params.sessionId === "string"
            ? params.sessionId
            : undefined,
          params as unknown,
        ),
      )
      .onNotification(acpV1.methods.client.session.update, ({ params }) => {
        handleSessionUpdate(params.sessionId, params.update, 1);
      })
      .onNotification(
        acpV1.methods.client.elicitation.complete,
        ({ params }) => {
          store.completeElicitationById(params.elicitationId);
        },
      );

    const connection = app.connect(stream as acpV1.Stream);
    void connection.closed.then(() => {
      if (reportDisconnect) handleUnexpectedDisconnect();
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
        if (next.length > 0) latest = next;
        else {
          latest = latest.map((o) =>
            o.id === modeOpt.id
              ? { ...o, currentValue: options.newSessionMode! }
              : o,
          );
        }
        store.setConfigOptions(sessionKey, latest);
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
        if (next.length > 0) latest = next;
        else {
          latest = latest.map((o) =>
            o.id === modelOpt.id
              ? { ...o, currentValue: options.modelPreference! }
              : o,
          );
        }
        store.setConfigOptions(sessionKey, latest);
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
        "ACP controller is not connected",
        { phase: "connection", retryable: true },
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
      connectionGeneration += 1;
      retiredTombstones.clear();
      inFlightOpensByRemoteId.clear();
      postCancelReplacementGuard.clear();
      terminalDecoders.clear();
      store.setConnectionState({ phase: "connecting" });

      try {
        const drv = await openNegotiatedDriver(abort.signal);
        if (destroyed || connectAbort !== abort) {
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

    async reconnect() {
      if (destroyed) {
        throw new SessionError(
          "CONTROLLER_DESTROYED",
          "ACP controller has been destroyed",
        );
      }
      const snap = store.getSnapshot();
      for (const s of snap.sessions) {
        if (s.activeTurnId !== null || s.pendingInteractions.length > 0) {
          throw new SessionError(
            "RECONNECT_BLOCKED",
            "Cannot reconnect while a session has an active turn or pending interaction",
            { phase: "reconnect" },
          );
        }
      }

      store.setConnectionState({ phase: "reconnecting" });
      for (const sk of cancelTimersByKey.keys()) {
        clearCancelTimer(sk);
      }
      if (driver) {
        const old = driver;
        driver = null;
        await old.close();
      }

      connectAbort?.abort();
      const abort = new AbortController();
      connectAbort = abort;
      connectionGeneration += 1;
      retiredTombstones.clear();
      inFlightOpensByRemoteId.clear();
      postCancelReplacementGuard.clear();
      terminalDecoders.clear();

      let drv: InternalProtocolDriver;
      try {
        drv = await openNegotiatedDriver(abort.signal);
      } catch (err) {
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
      driver = drv;
      store.setConnectionState({
        phase: "connected",
        protocolVersion: drv.version,
        ...(drv.agentName !== undefined ? { agentName: drv.agentName } : {}),
      });

      // Restore activeSessionKey first, then background sessions serially!
      const orderedSessions = [...snap.sessions].sort((a, b) => {
        const aIsActive = a.sessionKey === snap.activeSessionKey ? 0 : 1;
        const bIsActive = b.sessionKey === snap.activeSessionKey ? 0 : 1;
        return aIsActive - bIsActive;
      });

      for (const s of orderedSessions) {
        const wasActive = s.sessionKey === snap.activeSessionKey;
        store.setCancellingFence(s.sessionKey, 0);
        const sessOpts =
          sessionOptionsByKey.get(s.sessionKey) ??
          (s.cwd ? { cwd: s.cwd } : options.defaultSession);
        if (!sessOpts) {
          clearTerminalDecodersForSession(s.sessionKey);
          store.removeSession(s.sessionKey);
          continue;
        }
        try {
          if (drv.capabilities.resumeSession) {
            const reopened = await drv.openSession(
              s.remoteSessionId,
              sessOpts,
              "none",
            );
            store.setConfigOptions(s.sessionKey, reopened.configOptions);
            store.setSessionPhase(s.sessionKey, "idle");
          } else if (drv.capabilities.loadSession) {
            store.clearSessionTranscript(s.sessionKey);
            const reopened = await runWithReplayLoad(s.sessionKey, () =>
              drv.openSession(s.remoteSessionId, sessOpts, "all"),
            );
            store.setConfigOptions(s.sessionKey, reopened.configOptions);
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
        } catch {
          // Fallback: allocate a fresh local SessionKey incarnation so old transcript history
          // is never displayed against a newly created remote conversation!
          try {
            const fresh = await drv.newSession(sessOpts);
            clearTerminalDecodersForSession(s.sessionKey);
            sessionOptionsByKey.delete(s.sessionKey);
            postCancelReplacementGuard.delete(s.sessionKey);
            store.removeSession(s.sessionKey);
            const freshKey = store.createSession({
              remoteSessionId: fresh.sessionId,
              cwd: sessOpts.cwd,
              configOptions: fresh.configOptions,
              select: wasActive,
            });
            sessionOptionsByKey.set(freshKey, sessOpts);
            await applyFreshSessionPreferences(
              drv,
              freshKey,
              fresh.sessionId,
              fresh.configOptions,
            );
          } catch {
            clearTerminalDecodersForSession(s.sessionKey);
            sessionOptionsByKey.delete(s.sessionKey);
            postCancelReplacementGuard.delete(s.sessionKey);
            store.removeSession(s.sessionKey);
          }
        }
      }
    },

    async newSession(rawOpts, select = true) {
      const drv = requireConnectedDriver();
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
        const sk = store.createSession({
          remoteSessionId: res.sessionId,
          cwd: sessOpts.cwd,
          configOptions: res.configOptions,
          select,
        });
        sessionOptionsByKey.set(sk, sessOpts);
        await applyFreshSessionPreferences(
          drv,
          sk,
          res.sessionId,
          res.configOptions,
        );
        return sk;
      } finally {
        releaseSlot();
      }
    },

    async openSession(remoteSessionId, rawOpts) {
      const drv = requireConnectedDriver();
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
        if (select && store.getSessionSnapshot(key)) {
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
          const sk = store.createSession({
            remoteSessionId,
            cwd: sessOpts.cwd,
            select,
          });
          sessionOptionsByKey.set(sk, sessOpts);
          try {
            const res =
              history === "all"
                ? await runWithReplayLoad(sk, () =>
                    drv.openSession(remoteSessionId, sessOpts, history),
                  )
                : await drv.openSession(remoteSessionId, sessOpts, history);
            store.setConfigOptions(sk, res.configOptions);
            if (res.historyGap) {
              store.recordGap(sk, 1);
            }
            // Intentionally DO NOT apply `newSessionMode` or `modelPreference` on openSession!
            return sk;
          } catch (err) {
            clearTerminalDecodersForSession(sk);
            sessionOptionsByKey.delete(sk);
            store.removeSession(sk);
            throw err;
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
      const snap = store.getSessionSnapshot(sessionKey);
      if (!snap) return;

      const wasCancelling =
        snap.phase === "cancelling" || snap.cancellingFenceCount > 0;
      const remoteId = snap.remoteSessionId;
      clearCancelTimer(sessionKey);
      clearTerminalDecodersForSession(sessionKey);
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
      const snap = store.getSessionSnapshot(sessionKey);
      if (!snap) {
        throw new SessionError(
          "SESSION_NOT_FOUND",
          `Unknown SessionKey: ${sessionKey}`,
        );
      }

      const wasActive = store.getSnapshot().activeSessionKey === sessionKey;
      const savedOpts =
        overrideOptions ??
        sessionOptionsByKey.get(sessionKey) ??
        (snap.cwd ? { cwd: snap.cwd } : options.defaultSession);

      if (!savedOpts) {
        throw new SessionError(
          "INVALID_CONFIGURATION",
          "Cannot reset session without a known cwd",
          { protocol: drv.version, phase: "session/reset" },
        );
      }

      const oldRemoteId = snap.remoteSessionId;
      const tomb: TombstoneEntry = {
        generation: connectionGeneration,
        closeConfirmed: false,
      };
      retiredTombstones.set(oldRemoteId, tomb);

      clearCancelTimer(sessionKey);
      clearTerminalDecodersForSession(sessionKey);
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
          const snap = store.getSessionSnapshot(sessionKey);
          if (!snap) {
            throw new SessionError(
              "SESSION_NOT_FOUND",
              `Unknown SessionKey: ${sessionKey}`,
            );
          }
          if (snap.phase === "cancelling" || snap.cancellingFenceCount > 0) {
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
          if (snap.activeTurnId !== null || activeTurnsByKey.has(sessionKey)) {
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

          let blocks: ContentBlock[];
          let userText = "";
          try {
            if (explicitBlocks) {
              blocks = [...explicitBlocks];
              userText = blocks
                .filter(
                  (b): b is Extract<ContentBlock, { type: "text" }> =>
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
                blocks.push({
                  type: "image",
                  mimeType: att.mimeType,
                  data: att.dataBase64 ?? "",
                  ...(att.previewUrl !== undefined &&
                  !att.previewUrl.startsWith("blob:")
                    ? { uri: att.previewUrl }
                    : {}),
                });
              }
            }

            if (blocks.length === 0) {
              throw new SessionError(
                "INVALID_CONFIGURATION",
                "Cannot send an empty prompt",
                { protocol: drv.version, phase: "prompt" },
              );
            }

            for (const b of blocks) {
              if (b.type === "image" && !drv.promptCapabilities.image) {
                throw new SessionError(
                  "CAPABILITY_REQUIRED",
                  "Agent does not support image prompt blocks",
                  { protocol: drv.version, phase: "prompt" },
                );
              }
            }
          } catch (preflightErr) {
            if (lockedDraft) {
              store.composer.abortSend(sessionKey);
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
            ...(lockedDraft
              ? {
                  attachments: lockedDraft.attachments.map((a) => ({
                    id: a.id,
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
            remoteSessionId: snap.remoteSessionId,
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
              snap.remoteSessionId,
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
            // If already locally settled by v2 interrupt(), don't overwrite `cancelling` phase!
            const curSnap = store.getSessionSnapshot(sessionKey);
            if (curSnap && curSnap.activeTurnId === submissionTurnId) {
              store.settleTurn({
                sessionKey,
                turnId: submissionTurnId,
                status,
                stopReason,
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
              const curSnap = store.getSessionSnapshot(sessionKey);
              if (curSnap && curSnap.activeTurnId === submissionTurnId) {
                store.settleTurn({
                  sessionKey,
                  turnId: submissionTurnId,
                  status: "failed",
                  diagnostic: mapped.message,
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
      const snap = store.getSessionSnapshot(sessionKey);
      if (!snap) {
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
      for (const int of snap.pendingInteractions) {
        store.revokeInteraction(int.id, undefined, sessionKey);
      }

      if (drv.version === 2 && active) {
        activeTurnsByKey.delete(sessionKey);
        postCancelReplacementGuard.add(sessionKey);
        store.setCancellingFence(sessionKey, 1);
        store.settleTurn({
          sessionKey,
          turnId: active.turnId,
          status: "cancelled",
          stopReason: "cancelled",
          nextSessionPhase: "cancelling",
        });

        clearCancelTimer(sessionKey);
        const timer = setTimeout(() => {
          cancelTimersByKey.delete(sessionKey);
          const currentSnap = store.getSessionSnapshot(sessionKey);
          if (
            currentSnap &&
            currentSnap.cancellingFenceCount > 0 &&
            currentSnap.phase === "cancelling"
          ) {
            store.emitDiagnostic({
              code: "CANCEL_ACK_TIMEOUT",
              sessionKey,
              sessionId: currentSnap.remoteSessionId,
              detail: `Agent did not acknowledge cancellation within ${cancelAckTimeoutMs}ms; call resetSession(sessionKey) to recover without reconnect`,
            });
          }
        }, cancelAckTimeoutMs);
        cancelTimersByKey.set(sessionKey, timer);

        try {
          await drv.cancel(snap.remoteSessionId);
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

      await drv.cancel(snap.remoteSessionId);
    },

    async setConfigOption(sessionKey, configId, value) {
      const drv = requireConnectedDriver();
      const snap = store.getSessionSnapshot(sessionKey);
      if (!snap) {
        throw new SessionError(
          "SESSION_NOT_FOUND",
          `Unknown SessionKey: ${sessionKey}`,
        );
      }
      const updated = await drv.setConfigOption(
        snap.remoteSessionId,
        configId,
        value,
      );
      if (updated.length > 0) {
        store.setConfigOptions(sessionKey, updated);
      } else {
        store.setConfigOptions(
          sessionKey,
          snap.configOptions.map((o) =>
            o.id === configId ? { ...o, currentValue: value } : o,
          ),
        );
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
      replayByKey.clear();
      terminalDecoders.clear();
      sessionOptionsByKey.clear();
      retiredTombstones.clear();

      const old = driver;
      driver = null;
      store.destroy();
      if (old) {
        await old.close();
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
  if (err instanceof SessionError) return err;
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
    return [
      {
        id: asString(item["optionId"]) ?? `option-${idx}`,
        name: asString(item["name"]) ?? `Option ${idx + 1}`,
        kind: asString(item["kind"]) ?? "unknown",
      },
    ];
  });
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
    const choices: { id: string; name: string; description?: string }[] = [];
    if (Array.isArray(item["options"])) {
      for (const opt of item["options"].slice(0, 256)) {
        if (!isRecord(opt)) continue;
        if (Array.isArray(opt["options"])) {
          for (const sub of opt["options"].slice(0, 256)) {
            if (!isRecord(sub)) continue;
            const val = asString(sub["value"]) ?? asString(sub["id"]);
            if (!val) continue;
            const desc = asString(sub["description"]);
            choices.push({
              id: val,
              name: asString(sub["name"]) ?? val,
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

function projectAcpToolUpdate(
  toolCallId: string,
  raw: Record<string, unknown>,
  updateKind: "tool_call" | "tool_call_update" | "tool_call_content_chunk",
) {
  const rawStatus = asString(raw["status"]);
  const status: ToolStatus | undefined =
    rawStatus === "pending" ||
    rawStatus === "in_progress" ||
    rawStatus === "completed" ||
    rawStatus === "failed"
      ? rawStatus
      : undefined;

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
      presentation = {
        kind: "terminal",
        ...(cmd !== undefined ? { command: cmd } : {}),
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

  const inputText =
    typeof raw["rawInput"] === "string"
      ? raw["rawInput"]
      : isRecord(raw["rawInput"])
        ? JSON.stringify(raw["rawInput"])
        : undefined;

  const title = asString(raw["title"]);
  const toolKind = asString(raw["kind"]);

  return {
    toolCallId,
    ...(title !== undefined ? { title } : {}),
    ...(toolKind !== undefined ? { toolKind } : {}),
    ...(status !== undefined ? { status } : {}),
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
