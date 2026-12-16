import { sliceSurrogatePrefix } from "./buffer.js";
import type { PendingInteraction } from "./interaction.js";
import type {
  SessionGapItem,
  SessionMessageItem,
  SessionNoticeItem,
  SessionPhase,
  SessionPlanItem,
  TranscriptItem,
  TurnRecordSnapshot,
} from "./store.js";
import { isToolStatusActive, type SessionToolItem } from "./tools.js";

export type ToolCategory =
  | "read"
  | "edit"
  | "write"
  | "search"
  | "terminal"
  | "web_search"
  | "web_fetch"
  | "agent"
  | "question"
  | "plan"
  | "mcp"
  | "notebook"
  | "diagnostics"
  | "other";

export interface ProcessCategoryCount {
  readonly category: ToolCategory;
  readonly count: number;
}

export interface ProcessActivitySummary {
  readonly kind: "thinking" | "tool";
  readonly category?: ToolCategory;
  readonly preparing?: boolean;
  readonly toolTitle?: string;
  readonly subject?: string;
}

export interface ProcessGroup {
  readonly kind: "process-group";
  readonly key: string;
  readonly turnId: string;
  readonly firstItemId: string;
  readonly items: readonly (
    SessionMessageItem | SessionToolItem | SessionPlanItem
  )[];
  readonly isStreaming: boolean;
  readonly hasFailure: boolean;
  readonly thoughtCount: number;
  readonly toolCount: number;
  readonly categoryCounts: readonly ProcessCategoryCount[];
  readonly activeActivity: ProcessActivitySummary | null;
  readonly startedAt?: number;
  readonly completedAt?: number;
  readonly durationMs?: number;
}

export type TurnEntry =
  | { readonly kind: "user"; readonly item: SessionMessageItem }
  | { readonly kind: "assistant"; readonly item: SessionMessageItem }
  | ProcessGroup
  | { readonly kind: "plan"; readonly item: SessionPlanItem }
  | { readonly kind: "notice"; readonly item: SessionNoticeItem }
  | { readonly kind: "gap"; readonly item: SessionGapItem };

export function isNormalTurnStopReason(
  stopReason: string | undefined,
): boolean {
  return (
    stopReason === undefined ||
    stopReason === "completed" ||
    stopReason === "end_turn" ||
    stopReason === "stop"
  );
}

export interface ProjectedTurn {
  readonly turnId: string;
  readonly turnIndex: number;
  readonly entries: readonly TurnEntry[];
  readonly userMessages: readonly SessionMessageItem[];
  readonly assistantMessages: readonly SessionMessageItem[];
  readonly closingAssistantItem?: SessionMessageItem;
  readonly processGroups: readonly ProcessGroup[];
  readonly isStreaming: boolean;
  readonly isNormalCompletion: boolean;
  readonly hasPendingInteraction: boolean;
  readonly deliveryUncertain?: boolean;
  readonly status?: TurnRecordSnapshot["status"];
  readonly stopReason?: string;
  readonly diagnostic?: string;
  readonly startedAt?: number;
  readonly firstTokenAt?: number;
  readonly completedAt?: number;
  readonly durationMs?: number;
}

export interface TurnRailItem {
  readonly turnId: string;
  readonly turnIndex: number;
  readonly label: string;
  readonly preview: string;
  readonly isStreaming: boolean;
  readonly hasFailure: boolean;
  readonly hasPendingInteraction: boolean;
  readonly toolCount: number;
}

export interface SessionViewSource {
  readonly sessionKey: string;
  readonly phase: SessionPhase;
  readonly activeTurnId?: string | null;
  readonly items: readonly TranscriptItem[];
  readonly notices: readonly SessionNoticeItem[];
  readonly pendingInteractions: readonly PendingInteraction[];
  readonly turns?: readonly TurnRecordSnapshot[];
}

export interface SessionTurnProjection {
  readonly sessionKey: string;
  readonly turns: readonly ProjectedTurn[];
  readonly leadingEntries: readonly TurnEntry[];
  readonly railItems: readonly TurnRailItem[];
}

export interface ProcessProjectionCacheEntry {
  readonly turnIndex: number;
  readonly isActiveRunning: boolean;
  readonly hasPendingInteraction: boolean;
  readonly turnMeta: TurnRecordSnapshot | undefined;
  readonly items: readonly TranscriptItem[];
  readonly notices: readonly SessionNoticeItem[];
  readonly projected: ProjectedTurn;
  readonly railItem: TurnRailItem;
}

export interface ProcessProjectionCache {
  /** @internal */
  readonly _byTurn: Map<string, ProcessProjectionCacheEntry>;
  /** @internal */
  _lastInput?: {
    readonly sessionKey: string;
    readonly phase: string;
    readonly activeTurnId: string | null | undefined;
    readonly items: readonly TranscriptItem[];
    readonly notices: readonly SessionNoticeItem[];
    readonly pendingInteractions: readonly PendingInteraction[];
    readonly turns: readonly TurnRecordSnapshot[] | undefined;
    readonly result: SessionTurnProjection;
  };
}

function sameRefs<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function createProcessProjectionCache(): ProcessProjectionCache {
  return { _byTurn: new Map() };
}

const ACTIVITY_FIELD_KEYS = [
  "command",
  "cmd",
  "path",
  "filePath",
  "file_path",
  "file",
  "target_file",
  "url",
  "uri",
  "query",
  "q",
  "pattern",
  "regex",
  "glob",
  "prompt",
  "description",
  "task",
  "question",
  "symbol",
  "name",
  "module",
  "cwd",
] as const;

const ACTIVITY_KEY_PATTERN = new RegExp(
  `"(${ACTIVITY_FIELD_KEYS.join("|")})"\\s*:\\s*"((?:\\\\.|[^"\\\\]){1,180})`,
);

function unescapeJsonPreview(raw: string): string {
  return raw
    .replace(/\\n|\\r|\\t/g, " ")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, "\\")
    .replace(/\s+/g, " ")
    .trim();
}

const toolCategoryCache = new WeakMap<SessionToolItem, ToolCategory>();
const toolCategoryByKey = new Map<string, ToolCategory>();

export function classifyToolCategory(tool: SessionToolItem): ToolCategory {
  const cached = toolCategoryCache.get(tool);
  if (cached !== undefined) return cached;
  const pKind = tool.presentation.kind;
  const key = `${pKind}\u0000${pKind === "web" ? tool.presentation.mode : ""}\u0000${tool.toolKind ?? ""}\u0000${tool.title}`;
  let computed = toolCategoryByKey.get(key);
  if (computed === undefined) {
    computed = classifyToolCategoryUncached(tool);
    if (toolCategoryByKey.size >= 256) {
      const oldest = toolCategoryByKey.keys().next().value;
      if (oldest !== undefined) toolCategoryByKey.delete(oldest);
    }
    toolCategoryByKey.set(key, computed);
  }
  toolCategoryCache.set(tool, computed);
  return computed;
}

function classifyToolCategoryUncached(tool: SessionToolItem): ToolCategory {
  if (tool.toolKind === "agent") return "agent";
  const pKind = tool.presentation.kind;
  if (pKind === "diff") return "edit";
  if (pKind === "terminal") return "terminal";
  if (pKind === "read") return "read";
  if (pKind === "search") return "search";
  if (pKind === "web") {
    return tool.presentation.mode === "search" ? "web_search" : "web_fetch";
  }
  if (pKind === "question") return "question";

  const hint = `${tool.toolKind ?? ""} ${tool.title}`.toLowerCase();
  if (/\b(ask_question|user_input|question|elicit)\b/.test(hint)) {
    return "question";
  }
  if (
    /\b(subagent|invoke_subagent|delegate|spawn_agent|task_agent|swarm)\b/.test(
      hint,
    )
  ) {
    return "agent";
  }
  if (/\b(web_search|search_web|google_search|bing)\b/.test(hint)) {
    return "web_search";
  }
  if (/\b(web_fetch|fetch_url|read_url|http_get|curl|browse)\b/.test(hint)) {
    return "web_fetch";
  }
  if (/\b(edit|patch|replace|multi_replace|apply_diff)\b/.test(hint)) {
    return "edit";
  }
  if (/\b(write|create_file|save_file|mkdir)\b/.test(hint)) {
    return "write";
  }
  if (/\b(bash|shell|terminal|exec|execute|run_command|command)\b/.test(hint)) {
    return "terminal";
  }
  if (/\b(grep|ripgrep|rg|find|glob|search|locate)\b/.test(hint)) {
    return "search";
  }
  if (/\b(read|cat|view_file|open_file|list_dir|ls)\b/.test(hint)) {
    return "read";
  }
  if (/\b(todo|plan|update_steps|checklist)\b/.test(hint)) {
    return "plan";
  }
  if (/\b(lint|diagnostic|typecheck|tsc|check)\b/.test(hint)) {
    return "diagnostics";
  }
  if (/\b(notebook|ipynb|cell)\b/.test(hint)) {
    return "notebook";
  }
  if (/\bmcp\b|__/.test(hint)) {
    return "mcp";
  }
  return "other";
}

export function reasoningDisplayText(raw: string): string {
  if (!raw.startsWith("<")) return raw;
  if ("<signature>".startsWith(raw)) return "";
  if (!raw.startsWith("<signature>")) return raw;
  const end = raw.indexOf("</signature>");
  return end < 0
    ? ""
    : raw.slice(end + "</signature>".length).replace(/^[\r\n]+/, "");
}

function activityDetail(value: string): string {
  const sliced = value.length > 512 ? sliceSurrogatePrefix(value, 512) : value;
  const text = sliced.replace(/\s+/g, " ").trim();
  if (text.length <= 160) return text;
  return `${sliceSurrogatePrefix(text, 159).trimEnd()}…`;
}

function extractLastParagraphPrefix(raw: string, maxChars = 512): string {
  const windowStart = Math.max(0, raw.length - Math.max(4_096, maxChars * 2));
  const view = windowStart > 0 ? raw.slice(windowStart) : raw;
  let end = view.length;
  while (end > 0 && /\s/.test(view[end - 1]!)) {
    end -= 1;
  }
  if (end === 0) return "";
  let lineEnd = end;
  while (lineEnd > 0) {
    const nl = view.lastIndexOf("\n", lineEnd - 1);
    if (nl === -1) {
      return sliceSurrogatePrefix(
        view.slice(0, Math.min(end, maxChars)),
        maxChars,
      );
    }
    const prevEnd = nl > 0 && view.charCodeAt(nl - 1) === 13 ? nl - 1 : nl;
    let k = prevEnd - 1;
    while (k >= 0 && (view.charCodeAt(k) === 32 || view.charCodeAt(k) === 9)) {
      k -= 1;
    }
    if (k < 0 || view.charCodeAt(k) === 10) {
      const start = nl + 1;
      return sliceSurrogatePrefix(
        view.slice(start, Math.min(end, start + maxChars)),
        maxChars,
      );
    }
    lineEnd = nl;
  }
  return "";
}

export function extractToolActivitySubject(
  tool: SessionToolItem,
): string | undefined {
  const p = tool.presentation;
  if (p.kind === "terminal" && p.command) {
    return activityDetail(p.command);
  }
  if ((p.kind === "read" || p.kind === "diff") && p.path) {
    return activityDetail(p.path);
  }
  if (p.kind === "search" && p.query) {
    return activityDetail(p.query);
  }
  if (p.kind === "web" && p.queryOrUrl) {
    return activityDetail(p.queryOrUrl);
  }
  if (p.kind === "question" && p.questions[0]?.question) {
    return activityDetail(p.questions[0].question);
  }
  if (tool.locations.length > 0 && tool.locations[0]) {
    return activityDetail(tool.locations[0]);
  }
  if (tool.inputText) {
    const prefix = sliceSurrogatePrefix(tool.inputText, 512);
    const match = ACTIVITY_KEY_PATTERN.exec(prefix);
    if (match?.[2]) {
      const cleaned = unescapeJsonPreview(match[2]);
      if (cleaned) return activityDetail(cleaned);
    }
    const trimmed = prefix.replace(/\s+/g, " ").trim();
    if (trimmed && !trimmed.startsWith("{") && !trimmed.startsWith("[")) {
      return activityDetail(trimmed);
    }
  }
  return undefined;
}

function walkToolTree(
  tool: SessionToolItem,
  seenCallIds: Set<string>,
  counts: Map<ToolCategory, number>,
  state: {
    hasFailure: boolean;
    latestActiveTool: SessionToolItem | null;
    earliestStart: number | undefined;
    latestEnd: number | undefined;
  },
): void {
  if (!seenCallIds.has(tool.toolCallId)) {
    seenCallIds.add(tool.toolCallId);
    const cat = classifyToolCategory(tool);
    counts.set(cat, (counts.get(cat) ?? 0) + 1);
  }
  if (isToolStatusActive(tool.status)) {
    state.latestActiveTool = tool;
  }
  if (tool.status === "failed" || tool.status === "auto_denied") {
    state.hasFailure = true;
  }
  if (
    tool.startedAt !== undefined &&
    (state.earliestStart === undefined || tool.startedAt < state.earliestStart)
  ) {
    state.earliestStart = tool.startedAt;
  }
  if (
    tool.completedAt !== undefined &&
    (state.latestEnd === undefined || tool.completedAt > state.latestEnd)
  ) {
    state.latestEnd = tool.completedAt;
  }
  for (const child of tool.subCalls) {
    walkToolTree(child, seenCallIds, counts, state);
  }
}

function buildProcessGroup(
  sessionKey: string,
  turnId: string,
  items: readonly (SessionMessageItem | SessionToolItem | SessionPlanItem)[],
  isTrailingInRunningTurn: boolean,
  isActiveRunningTurn = isTrailingInRunningTurn,
): ProcessGroup {
  const firstItemId = items[0]!.id;
  const seenCallIds = new Set<string>();
  const counts = new Map<ToolCategory, number>();
  let thoughtCount = 0;
  let lastThoughtText = "";

  const treeState = {
    hasFailure: false,
    latestActiveTool: null as SessionToolItem | null,
    earliestStart: undefined as number | undefined,
    latestEnd: undefined as number | undefined,
  };

  for (const item of items) {
    if (item.kind === "message") {
      thoughtCount += 1;
      if (item.streaming && item.text) lastThoughtText = item.text;
    } else if (item.kind === "plan") {
      counts.set("plan", (counts.get("plan") ?? 0) + 1);
    } else {
      walkToolTree(item, seenCallIds, counts, treeState);
    }
  }

  const categoryCounts: ProcessCategoryCount[] = Array.from(
    counts,
    ([category, count]) => ({ category, count }),
  ).sort((a, b) => b.count - a.count);
  const isStreaming =
    isTrailingInRunningTurn ||
    (isActiveRunningTurn && treeState.latestActiveTool !== null);

  let activeActivity: ProcessActivitySummary | null = null;
  if (isStreaming) {
    if (treeState.latestActiveTool) {
      const subject =
        extractToolActivitySubject(treeState.latestActiveTool) ||
        activityDetail(treeState.latestActiveTool.title);
      activeActivity = {
        kind: "tool",
        category: classifyToolCategory(treeState.latestActiveTool),
        ...(treeState.latestActiveTool.status === "preparing"
          ? { preparing: true }
          : {}),
        toolTitle: treeState.latestActiveTool.title,
        ...(subject !== undefined ? { subject } : {}),
      };
    } else if (thoughtCount > 0) {
      const tailParagraph = extractLastParagraphPrefix(
        reasoningDisplayText(lastThoughtText),
      );
      const tailPrefix = activityDetail(tailParagraph.replaceAll("**", ""));
      activeActivity = {
        kind: "thinking",
        ...(tailPrefix ? { subject: tailPrefix } : {}),
      };
    }
  }

  const durationMs =
    !isStreaming &&
    treeState.earliestStart !== undefined &&
    treeState.latestEnd !== undefined &&
    treeState.latestEnd >= treeState.earliestStart
      ? treeState.latestEnd - treeState.earliestStart
      : undefined;

  return {
    kind: "process-group",
    key: `${sessionKey}:${turnId}:group:${firstItemId}`,
    turnId,
    firstItemId,
    items,
    isStreaming,
    hasFailure: treeState.hasFailure,
    thoughtCount,
    toolCount: seenCallIds.size,
    categoryCounts,
    activeActivity,
    ...(treeState.earliestStart !== undefined
      ? { startedAt: treeState.earliestStart }
      : {}),
    ...(!isStreaming && treeState.latestEnd !== undefined
      ? { completedAt: treeState.latestEnd }
      : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
}

function summarizeBoundedText(
  messages: readonly SessionMessageItem[],
  maxChars: number,
): string {
  const inspectCap = maxChars * 2;
  let collected = "";
  for (const msg of messages) {
    if (!msg.text) continue;
    const remain = inspectCap - collected.length;
    if (remain <= 0) break;
    const chunk = sliceSurrogatePrefix(msg.text, remain)
      .replace(/\s+/g, " ")
      .trim();
    if (chunk) {
      collected = collected ? `${collected} ${chunk}` : chunk;
    }
  }
  if (!collected) return "";
  if (collected.length <= maxChars) return collected;
  return `${sliceSurrogatePrefix(collected, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function buildSingleTurnRailItem(turn: ProjectedTurn): TurnRailItem {
  const preview =
    summarizeBoundedText(turn.userMessages, 120) ||
    summarizeBoundedText(turn.assistantMessages, 120) ||
    (turn.diagnostic ? activityDetail(turn.diagnostic) : "");
  const label =
    preview.length <= 50
      ? preview
      : `${sliceSurrogatePrefix(preview, 49).trimEnd()}…`;
  let toolCount = 0;
  let hasFailure = turn.status === "failed" || Boolean(turn.deliveryUncertain);
  for (const group of turn.processGroups) {
    toolCount += group.toolCount;
    if (group.hasFailure) hasFailure = true;
  }
  return {
    turnId: turn.turnId,
    turnIndex: turn.turnIndex,
    label,
    preview,
    isStreaming: turn.isStreaming,
    hasFailure,
    hasPendingInteraction: turn.hasPendingInteraction,
    toolCount,
  };
}

export function projectSessionTurns(
  source: SessionViewSource,
  cache?: ProcessProjectionCache,
): SessionTurnProjection {
  if (cache?._lastInput) {
    const prev = cache._lastInput;
    if (
      prev.sessionKey === source.sessionKey &&
      prev.phase === source.phase &&
      prev.activeTurnId === source.activeTurnId &&
      prev.items === source.items &&
      prev.notices === source.notices &&
      prev.pendingInteractions === source.pendingInteractions &&
      prev.turns === source.turns
    ) {
      return prev.result;
    }
  }
  const leadingEntries: TurnEntry[] = [];
  let turnOrder: string[] = [];
  const itemsByTurn = new Map<string, TranscriptItem[]>();
  const noticesByTurn = new Map<string, SessionNoticeItem[]>();
  const turnMetaById = new Map<string, TurnRecordSnapshot>();

  if (source.turns) {
    for (const t of source.turns) {
      turnMetaById.set(t.turnId, t);
    }
  }

  let currentImplicitTurnId: string | null = null;
  let syntheticSeq = 1;

  const ensureBucket = (turnId: string): TranscriptItem[] => {
    let bucket = itemsByTurn.get(turnId);
    if (!bucket) {
      bucket = [];
      itemsByTurn.set(turnId, bucket);
      turnOrder.push(turnId);
    }
    return bucket;
  };

  for (const item of source.items) {
    if (item.kind === "gap") {
      leadingEntries.push({ kind: "gap", item });
      continue;
    }
    let resolvedTurnId = item.turnId;
    if (!resolvedTurnId) {
      if (item.kind === "message" && item.role === "user") {
        currentImplicitTurnId = `implicit_turn_${syntheticSeq++}`;
      } else if (!currentImplicitTurnId) {
        currentImplicitTurnId = `implicit_turn_${syntheticSeq++}`;
      }
      resolvedTurnId = currentImplicitTurnId;
    } else {
      currentImplicitTurnId = resolvedTurnId;
    }
    ensureBucket(resolvedTurnId).push(item);
  }

  for (const notice of source.notices) {
    if (
      notice.turnId &&
      (itemsByTurn.has(notice.turnId) || turnMetaById.has(notice.turnId))
    ) {
      let list = noticesByTurn.get(notice.turnId);
      if (!list) {
        list = [];
        noticesByTurn.set(notice.turnId, list);
      }
      list.push(notice);
    } else {
      leadingEntries.push({ kind: "notice", item: notice });
    }
  }

  // Preserve implicit transcript turns. Insert metadata-only outcomes and
  // notices just before their next populated turn in a single merge.
  let pending: string[] = [];
  const before = new Map<string, string[]>();
  for (const turn of turnMetaById.values()) {
    if (itemsByTurn.has(turn.turnId)) {
      if (pending.length) {
        before.set(turn.turnId, pending);
        pending = [];
      }
    } else if (
      noticesByTurn.has(turn.turnId) ||
      turn.status === "failed" ||
      turn.status === "cancelled" ||
      turn.deliveryUncertain ||
      (turn.status === "completed" && !isNormalTurnStopReason(turn.stopReason))
    ) {
      itemsByTurn.set(turn.turnId, []);
      pending.push(turn.turnId);
    }
  }
  if (before.size) {
    turnOrder = turnOrder.flatMap((id) => {
      const earlier = before.get(id);
      return earlier ? [...earlier, id] : id;
    });
  }
  for (const id of pending) turnOrder.push(id);

  const pendingTurnIds = new Set<string>();
  let hasUnscopedInteraction = false;
  for (const pending of source.pendingInteractions) {
    if (pending.turnId) pendingTurnIds.add(pending.turnId);
    else hasUnscopedInteraction = true;
  }

  const activeTurnId =
    source.activeTurnId !== undefined
      ? source.activeTurnId
      : source.phase === "running" || source.phase === "requires_action"
        ? (turnOrder[turnOrder.length - 1] ?? null)
        : null;

  const projectedTurns: ProjectedTurn[] = [];
  const railItems: TurnRailItem[] = [];
  const nextCacheKeys = new Set<string>();

  for (let idx = 0; idx < turnOrder.length; idx += 1) {
    const turnId = turnOrder[idx]!;
    const turnIndex = idx + 1;
    const bucket = itemsByTurn.get(turnId)!;
    const turnNotices = noticesByTurn.get(turnId) ?? [];
    const turnMeta = turnMetaById.get(turnId);
    const isLastTurn = idx === turnOrder.length - 1;
    const isActiveRunning =
      turnId === activeTurnId &&
      (source.phase === "running" ||
        source.phase === "requires_action" ||
        source.phase === "cancelling");
    const hasPendingInteraction =
      pendingTurnIds.has(turnId) || (isLastTurn && hasUnscopedInteraction);

    const cacheKey = `${source.sessionKey}:${turnId}`;
    nextCacheKeys.add(cacheKey);
    if (cache) {
      const hit = cache._byTurn.get(cacheKey);
      if (
        hit &&
        hit.turnIndex === turnIndex &&
        hit.isActiveRunning === isActiveRunning &&
        hit.hasPendingInteraction === hasPendingInteraction &&
        hit.turnMeta === turnMeta &&
        sameRefs(hit.items, bucket) &&
        sameRefs(hit.notices, turnNotices)
      ) {
        projectedTurns.push(hit.projected);
        railItems.push(hit.railItem);
        continue;
      }
    }

    const entries: TurnEntry[] = [];
    const userMessages: SessionMessageItem[] = [];
    const assistantMessages: SessionMessageItem[] = [];
    const processGroups: ProcessGroup[] = [];
    let pendingProcessBuffer: (
      SessionMessageItem | SessionToolItem | SessionPlanItem
    )[] = [];
    let hasStreamingItem = false;

    const flushProcessBuffer = (isTrailing: boolean) => {
      if (pendingProcessBuffer.length === 0) return;
      const group = buildProcessGroup(
        source.sessionKey,
        turnId,
        pendingProcessBuffer,
        isTrailing && isActiveRunning,
        isActiveRunning,
      );
      pendingProcessBuffer = [];
      processGroups.push(group);
      entries.push(group);
      if (group.isStreaming) hasStreamingItem = true;
    };

    let leadingTurnNotices: SessionNoticeItem[] | undefined;
    let noticesAfterItem: Map<string, SessionNoticeItem[]> | undefined;
    let trailingTurnNotices: SessionNoticeItem[] | undefined;
    if (turnNotices.length > 0) {
      const bucketItemIds = new Set<string>();
      for (let i = 0; i < bucket.length; i += 1) {
        bucketItemIds.add(bucket[i]!.id);
      }
      for (const notice of turnNotices) {
        if (notice.afterItemId === undefined) {
          (trailingTurnNotices ??= []).push(notice);
        } else if (
          notice.afterItemId === null ||
          !bucketItemIds.has(notice.afterItemId)
        ) {
          (leadingTurnNotices ??= []).push(notice);
        } else {
          noticesAfterItem ??= new Map();
          let list = noticesAfterItem.get(notice.afterItemId);
          if (!list) {
            list = [];
            noticesAfterItem.set(notice.afterItemId, list);
          }
          list.push(notice);
        }
      }
    }

    if (leadingTurnNotices) {
      for (const notice of leadingTurnNotices) {
        entries.push({ kind: "notice", item: notice });
      }
    }

    for (let i = 0; i < bucket.length; i += 1) {
      const item = bucket[i]!;
      if (
        (item.kind === "message" && item.role === "thought") ||
        item.kind === "tool" ||
        item.kind === "plan"
      ) {
        pendingProcessBuffer.push(item);
      } else {
        flushProcessBuffer(false);
        if (item.kind === "message") {
          if (item.streaming) hasStreamingItem = true;
          if (item.role === "user") {
            userMessages.push(item);
            entries.push({ kind: "user", item });
          } else {
            assistantMessages.push(item);
            entries.push({ kind: "assistant", item });
          }
        }
      }
      const anchored = noticesAfterItem?.get(item.id);
      if (anchored) {
        flushProcessBuffer(false);
        for (const notice of anchored) {
          entries.push({ kind: "notice", item: notice });
        }
      }
    }
    flushProcessBuffer(!trailingTurnNotices?.length);

    if (trailingTurnNotices) {
      for (const notice of trailingTurnNotices) {
        entries.push({ kind: "notice", item: notice });
      }
    }

    let lastNonAssistantBarrierIdx = -1;
    for (let eIdx = 0; eIdx < entries.length; eIdx += 1) {
      const ent = entries[eIdx]!;
      if (
        ent.kind === "process-group" ||
        ent.kind === "user" ||
        ent.kind === "plan"
      ) {
        lastNonAssistantBarrierIdx = eIdx;
      }
    }

    let closingAssistantItem: SessionMessageItem | undefined;
    const preferredClosingId = turnMeta?.closingSegmentId;
    for (
      let eIdx = entries.length - 1;
      eIdx > lastNonAssistantBarrierIdx;
      eIdx -= 1
    ) {
      const ent = entries[eIdx]!;
      if (ent.kind !== "assistant" || !ent.item.text.trim()) continue;
      if (
        preferredClosingId &&
        (ent.item.segmentId === preferredClosingId ||
          ent.item.id === preferredClosingId)
      ) {
        closingAssistantItem = ent.item;
        break;
      }
      closingAssistantItem ??= ent.item;
    }

    const isStreaming = isActiveRunning || hasStreamingItem;
    const deliveryUncertain = turnMeta?.deliveryUncertain;
    const isNormalCompletion =
      !isStreaming &&
      turnMeta?.status === "completed" &&
      isNormalTurnStopReason(turnMeta.stopReason) &&
      !deliveryUncertain;
    const startedAt = turnMeta?.startedAt;
    const firstTokenAt = turnMeta?.firstTokenAt;
    const completedAt = turnMeta?.completedAt;
    const durationMs =
      startedAt !== undefined &&
      completedAt !== undefined &&
      completedAt >= startedAt
        ? completedAt - startedAt
        : undefined;

    const projected: ProjectedTurn = {
      turnId,
      turnIndex,
      entries,
      userMessages,
      assistantMessages,
      ...(closingAssistantItem ? { closingAssistantItem } : {}),
      processGroups,
      isStreaming,
      isNormalCompletion,
      hasPendingInteraction,
      ...(deliveryUncertain !== undefined ? { deliveryUncertain } : {}),
      ...(turnMeta?.status !== undefined ? { status: turnMeta.status } : {}),
      ...(turnMeta?.stopReason !== undefined
        ? { stopReason: turnMeta.stopReason }
        : {}),
      ...(turnMeta?.diagnostic !== undefined
        ? { diagnostic: turnMeta.diagnostic }
        : {}),
      ...(startedAt !== undefined ? { startedAt } : {}),
      ...(firstTokenAt !== undefined ? { firstTokenAt } : {}),
      ...(completedAt !== undefined ? { completedAt } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
    };
    const railItem = buildSingleTurnRailItem(projected);
    if (cache) {
      cache._byTurn.set(cacheKey, {
        turnIndex,
        isActiveRunning,
        hasPendingInteraction,
        turnMeta,
        items: bucket,
        notices: turnNotices,
        projected,
        railItem,
      });
    }
    projectedTurns.push(projected);
    railItems.push(railItem);
  }

  if (cache && cache._byTurn.size > nextCacheKeys.size) {
    for (const key of cache._byTurn.keys()) {
      if (!nextCacheKeys.has(key)) cache._byTurn.delete(key);
    }
  }

  const result: SessionTurnProjection = {
    sessionKey: source.sessionKey,
    turns: projectedTurns,
    leadingEntries,
    railItems,
  };
  if (cache) {
    cache._lastInput = {
      sessionKey: source.sessionKey,
      phase: source.phase,
      activeTurnId: source.activeTurnId,
      items: source.items,
      notices: source.notices,
      pendingInteractions: source.pendingInteractions,
      turns: source.turns,
      result,
    };
  }
  return result;
}
