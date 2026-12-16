import { sliceSurrogatePrefix } from "./buffer.js";
import type { SettledInteractionItem } from "./interaction.js";
import {
  classifyToolCategory,
  extractToolActivitySubject,
  projectSessionTurns,
  type ProcessProjectionCache,
  type ProjectedTurn,
  type SessionTurnProjection,
  type SessionViewSource,
  type ToolCategory,
} from "./process-groups.js";
import type {
  SessionMessageItem,
  SessionNoticeItem,
  SessionPlanItem,
  TranscriptItem,
} from "./store.js";
import type { SessionToolItem } from "./tools.js";

export type TrajectoryFoldDepth = "turns" | "calls" | "subcalls";

export type TrajectoryRecordKind =
  | "turn"
  | "user"
  | "assistant"
  | "thought"
  | "tool"
  | "subcall"
  | "plan"
  | "interaction"
  | "notice";

export interface TrajectoryRecord {
  readonly id: string;
  readonly parentId: string | null;
  readonly turnId: string;
  readonly turnIndex: number;
  readonly depth: number;
  readonly kind: TrajectoryRecordKind;
  readonly title: string;
  readonly subtitle?: string;
  readonly status?: string;
  readonly category?: ToolCategory;
  readonly startedAt?: number;
  readonly firstTokenAt?: number;
  readonly completedAt?: number;
  readonly projectedEndMs?: number;
  readonly durationMs?: number;
  readonly hasChildren: boolean;
  readonly itemRef?:
    TranscriptItem | SessionNoticeItem | SettledInteractionItem | ProjectedTurn;
}

export interface TrajectoryTimelineSpan {
  readonly recordId: string;
  readonly turnId: string;
  readonly turnIndex: number;
  readonly kind: "turn" | "tool" | "subcall";
  readonly label: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly depth: number;
  readonly status?: string;
}

export interface TrajectoryBrushRange {
  readonly startRatio: number;
  readonly endRatio: number;
}

export interface TrajectoryProjection {
  readonly sessionKey: string;
  readonly records: readonly TrajectoryRecord[];
  readonly hasTimeline: boolean;
  readonly domainStartMs?: number;
  readonly domainEndMs?: number;
  readonly totalSpanMs?: number;
  readonly spans: readonly TrajectoryTimelineSpan[];
}

export interface TrajectoryLabels {
  readonly turnLabel?: (index: number) => string;
  readonly messageLabel?: (role: SessionMessageItem["role"]) => string;
  readonly planLabel?: (steps: number) => string;
  readonly noticeLabel?: string;
  readonly outcomeLabel?: (record: SettledInteractionItem) => string;
}

export interface ProjectTrajectoryOptions extends TrajectoryLabels {
  readonly cache?: ProcessProjectionCache;
  readonly turnProjection?: SessionTurnProjection;
  readonly settledInteractions?: readonly SettledInteractionItem[];
  readonly nowMs?: number;
}

const MIN_BRUSH_SPAN = 0.01;

export function clampTrajectoryBrush(
  brush: TrajectoryBrushRange,
): TrajectoryBrushRange {
  let start = Number.isFinite(brush.startRatio) ? brush.startRatio : 0;
  let end = Number.isFinite(brush.endRatio) ? brush.endRatio : 1;
  if (start > end) {
    const tmp = start;
    start = end;
    end = tmp;
  }
  start = Math.max(0, Math.min(1 - MIN_BRUSH_SPAN, start));
  end = Math.max(start + MIN_BRUSH_SPAN, Math.min(1, end));
  return { startRatio: start, endRatio: end };
}

export function zoomTrajectoryBrush(
  brush: TrajectoryBrushRange,
  factor: number,
  anchorRatio = 0.5,
): TrajectoryBrushRange {
  const clean = clampTrajectoryBrush(brush);
  const safeFactor = Number.isFinite(factor) && factor > 0 ? factor : 1;
  const span = clean.endRatio - clean.startRatio;
  const nextSpan = Math.max(MIN_BRUSH_SPAN, Math.min(1, span * safeFactor));
  const clampedAnchor = Math.max(
    clean.startRatio,
    Math.min(clean.endRatio, anchorRatio),
  );
  const fraction = (clampedAnchor - clean.startRatio) / span;
  const startRatio = Math.max(
    0,
    Math.min(1 - nextSpan, clampedAnchor - fraction * nextSpan),
  );
  return { startRatio, endRatio: startRatio + nextSpan };
}

export function panTrajectoryBrush(
  brush: TrajectoryBrushRange,
  deltaRatio: number,
): TrajectoryBrushRange {
  const clean = clampTrajectoryBrush(brush);
  const span = clean.endRatio - clean.startRatio;
  const safeDelta = Number.isFinite(deltaRatio) ? deltaRatio : 0;
  const nextStart = Math.max(
    0,
    Math.min(1 - span, clean.startRatio + safeDelta),
  );
  return {
    startRatio: nextStart,
    endRatio: Math.min(1, nextStart + span),
  };
}

function previewFirstLine(text: string, maxChars = 72): string {
  if (!text) return "";
  const prefix = sliceSurrogatePrefix(text, maxChars * 2)
    .replace(/\s+/g, " ")
    .trim();
  if (prefix.length <= maxChars) return prefix;
  return `${sliceSurrogatePrefix(prefix, maxChars - 1).trimEnd()}…`;
}

export function projectSessionTrajectory(
  source: SessionViewSource,
  options: ProjectTrajectoryOptions = {},
): TrajectoryProjection {
  const nowMs = options.nowMs ?? Date.now();
  const turnProj =
    options.turnProjection ?? projectSessionTurns(source, options.cache);
  const records: TrajectoryRecord[] = [];
  const spans: TrajectoryTimelineSpan[] = [];

  const projectedTurnIds = new Set(turnProj.turns.map((t) => t.turnId));
  const settledByTurn = new Map<string, SettledInteractionItem[]>();
  const sessionLevelSettled: SettledInteractionItem[] = [];
  for (const settled of options.settledInteractions ?? []) {
    if (settled.turnId !== undefined && projectedTurnIds.has(settled.turnId)) {
      let bucket = settledByTurn.get(settled.turnId);
      if (!bucket) {
        bucket = [];
        settledByTurn.set(settled.turnId, bucket);
      }
      bucket.push(settled);
    } else {
      sessionLevelSettled.push(settled);
    }
  }

  let domainStartMs: number | undefined;
  let domainEndMs: number | undefined;

  const noteTimestamp = (ts: number | undefined) => {
    if (ts === undefined || !Number.isFinite(ts)) return;
    if (domainStartMs === undefined || ts < domainStartMs) domainStartMs = ts;
    if (domainEndMs === undefined || ts > domainEndMs) domainEndMs = ts;
  };

  const emitToolRecord = (
    tool: SessionToolItem,
    parentId: string,
    turnId: string,
    turnIndex: number,
    depth: number,
  ) => {
    const recId = `traj:${source.sessionKey}:tool:${tool.id}`;
    const subject = extractToolActivitySubject(tool);
    const category = classifyToolCategory(tool);
    const endMs =
      tool.completedAt ??
      (tool.startedAt !== undefined &&
      (tool.status === "preparing" ||
        tool.status === "pending" ||
        tool.status === "in_progress")
        ? Math.max(tool.startedAt, nowMs)
        : undefined);
    const durationMs =
      tool.startedAt !== undefined &&
      endMs !== undefined &&
      endMs >= tool.startedAt
        ? endMs - tool.startedAt
        : undefined;

    noteTimestamp(tool.startedAt);
    noteTimestamp(endMs);

    records.push({
      id: recId,
      parentId,
      turnId,
      turnIndex,
      depth,
      kind: depth > 1 ? "subcall" : "tool",
      title: tool.title,
      ...(subject !== undefined ? { subtitle: subject } : {}),
      status: tool.rawStatus ?? tool.status,
      category,
      ...(tool.startedAt !== undefined ? { startedAt: tool.startedAt } : {}),
      ...(tool.completedAt !== undefined
        ? { completedAt: tool.completedAt }
        : {}),
      ...(endMs !== undefined ? { projectedEndMs: endMs } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      hasChildren: tool.subCalls.length > 0,
      itemRef: tool,
    });

    if (tool.startedAt !== undefined && endMs !== undefined) {
      spans.push({
        recordId: recId,
        turnId,
        turnIndex,
        kind: depth > 1 ? "subcall" : "tool",
        label: tool.title,
        startMs: tool.startedAt,
        endMs,
        durationMs: Math.max(0, endMs - tool.startedAt),
        depth,
        status: tool.status,
      });
    }

    for (const child of tool.subCalls) {
      emitToolRecord(child, recId, turnId, turnIndex, depth + 1);
    }
  };

  for (const settled of sessionLevelSettled) {
    records.push({
      id: `traj:${source.sessionKey}:int:${settled.id}`,
      parentId: null,
      turnId: settled.turnId ?? "",
      turnIndex: 0,
      depth: 0,
      kind: "interaction",
      title: settled.title,
      subtitle:
        options.outcomeLabel?.(settled) ??
        settled.selectedOption?.name ??
        settled.outcome,
      status: settled.cancelled ? "stopped" : "completed",
      ...(settled.settledAt !== undefined
        ? { completedAt: settled.settledAt }
        : {}),
      hasChildren: false,
      itemRef: settled,
    });
  }

  for (const turn of turnProj.turns) {
    const turnRecId = `traj:${source.sessionKey}:turn:${turn.turnId}`;
    const turnTitle = previewFirstLine(turn.userMessages[0]?.text ?? "", 64);
    const turnLabel =
      options.turnLabel?.(turn.turnIndex) ?? String(turn.turnIndex);
    const turnEndMs =
      turn.completedAt ??
      (turn.startedAt !== undefined && turn.isStreaming
        ? Math.max(turn.startedAt, nowMs)
        : undefined);
    const turnDurationMs =
      turn.startedAt !== undefined &&
      turnEndMs !== undefined &&
      turnEndMs >= turn.startedAt
        ? turnEndMs - turn.startedAt
        : turn.durationMs;

    noteTimestamp(turn.startedAt);
    noteTimestamp(turn.firstTokenAt);
    noteTimestamp(turnEndMs);

    const turnSettled = settledByTurn.get(turn.turnId) ?? [];
    const hasChildren = turn.entries.length > 0 || turnSettled.length > 0;

    records.push({
      id: turnRecId,
      parentId: null,
      turnId: turn.turnId,
      turnIndex: turn.turnIndex,
      depth: 0,
      kind: "turn",
      title: turnLabel,
      subtitle: turnTitle,
      status: turn.isStreaming ? "running" : (turn.status ?? "completed"),
      ...(turn.startedAt !== undefined ? { startedAt: turn.startedAt } : {}),
      ...(turn.firstTokenAt !== undefined
        ? { firstTokenAt: turn.firstTokenAt }
        : {}),
      ...(turn.completedAt !== undefined
        ? { completedAt: turn.completedAt }
        : {}),
      ...(turnEndMs !== undefined ? { projectedEndMs: turnEndMs } : {}),
      ...(turnDurationMs !== undefined ? { durationMs: turnDurationMs } : {}),
      hasChildren,
      itemRef: turn,
    });

    if (turn.startedAt !== undefined && turnEndMs !== undefined) {
      spans.push({
        recordId: turnRecId,
        turnId: turn.turnId,
        turnIndex: turn.turnIndex,
        kind: "turn",
        label: turnLabel,
        startMs: turn.startedAt,
        endMs: turnEndMs,
        durationMs: Math.max(0, turnEndMs - turn.startedAt),
        depth: 0,
        ...(turn.status !== undefined ? { status: turn.status } : {}),
      });
    }

    const emitMessage = (msg: SessionMessageItem) => {
      records.push({
        id: `traj:${source.sessionKey}:msg:${msg.id}`,
        parentId: turnRecId,
        turnId: turn.turnId,
        turnIndex: turn.turnIndex,
        depth: 1,
        kind: msg.role,
        title: options.messageLabel?.(msg.role) ?? msg.role,
        subtitle: previewFirstLine(msg.text, 76),
        status: msg.streaming ? "in_progress" : "completed",
        hasChildren: false,
        itemRef: msg,
      });
    };

    const emitPlan = (plan: SessionPlanItem): void => {
      records.push({
        id: `traj:${source.sessionKey}:plan:${plan.id}`,
        parentId: turnRecId,
        turnId: turn.turnId,
        turnIndex: turn.turnIndex,
        depth: 1,
        kind: "plan",
        title:
          options.planLabel?.(plan.entries.length) ??
          String(plan.entries.length),
        subtitle: previewFirstLine(plan.entries[0]?.content ?? "", 72),
        hasChildren: false,
        itemRef: plan,
      });
    };

    for (const entry of turn.entries) {
      if (entry.kind === "user" || entry.kind === "assistant") {
        emitMessage(entry.item);
      } else if (entry.kind === "process-group") {
        for (const sub of entry.items) {
          if (sub.kind === "message") emitMessage(sub);
          else if (sub.kind === "plan") emitPlan(sub);
          else emitToolRecord(sub, turnRecId, turn.turnId, turn.turnIndex, 1);
        }
      } else if (entry.kind === "plan") {
        emitPlan(entry.item);
      } else if (entry.kind === "notice") {
        records.push({
          id: `traj:${source.sessionKey}:notice:${entry.item.id}`,
          parentId: turnRecId,
          turnId: turn.turnId,
          turnIndex: turn.turnIndex,
          depth: 1,
          kind: "notice",
          title: entry.item.kind ?? options.noticeLabel ?? "",
          subtitle: previewFirstLine(entry.item.text, 76),
          status: entry.item.tone,
          hasChildren: false,
          itemRef: entry.item,
        });
      }
    }

    for (const settled of turnSettled) {
      records.push({
        id: `traj:${source.sessionKey}:int:${settled.id}`,
        parentId: turnRecId,
        turnId: turn.turnId,
        turnIndex: turn.turnIndex,
        depth: 1,
        kind: "interaction",
        title: settled.title,
        subtitle:
          options.outcomeLabel?.(settled) ??
          settled.selectedOption?.name ??
          settled.outcome,
        status: settled.cancelled ? "stopped" : "completed",
        ...(settled.settledAt !== undefined
          ? { completedAt: settled.settledAt }
          : {}),
        hasChildren: false,
        itemRef: settled,
      });
    }
  }

  const hasTimeline =
    spans.length > 0 &&
    domainStartMs !== undefined &&
    domainEndMs !== undefined &&
    domainEndMs >= domainStartMs;

  return {
    sessionKey: source.sessionKey,
    records,
    hasTimeline,
    ...(hasTimeline && domainStartMs !== undefined ? { domainStartMs } : {}),
    ...(hasTimeline && domainEndMs !== undefined ? { domainEndMs } : {}),
    ...(hasTimeline && domainStartMs !== undefined && domainEndMs !== undefined
      ? { totalSpanMs: Math.max(1, domainEndMs - domainStartMs) }
      : {}),
    spans: hasTimeline ? spans : [],
  };
}

export function isTrajectoryRecordExpanded(
  depth: number,
  fold: TrajectoryFoldDepth,
  toggled: boolean,
): boolean {
  const expanded = fold === "subcalls" || (fold === "calls" && depth === 0);
  return toggled !== expanded;
}

export function filterTrajectoryRecords(
  projection: TrajectoryProjection,
  options: {
    readonly foldDepth: TrajectoryFoldDepth;
    readonly toggledIds?: ReadonlySet<string>;
    readonly brush?: TrajectoryBrushRange;
  },
): readonly TrajectoryRecord[] {
  const toggled = options.toggledIds;

  let windowStart: number | undefined;
  let windowEnd: number | undefined;
  if (
    options.brush &&
    projection.hasTimeline &&
    projection.domainStartMs !== undefined &&
    projection.totalSpanMs !== undefined &&
    (options.brush.startRatio > 0.0001 || options.brush.endRatio < 0.9999)
  ) {
    const clean = clampTrajectoryBrush(options.brush);
    windowStart =
      projection.domainStartMs + clean.startRatio * projection.totalSpanMs;
    windowEnd =
      projection.domainStartMs + clean.endRatio * projection.totalSpanMs;
  }

  const collapsedParents = new Set<string>();
  const visible: TrajectoryRecord[] = [];

  for (const rec of projection.records) {
    if (rec.parentId && collapsedParents.has(rec.parentId)) {
      if (rec.hasChildren) collapsedParents.add(rec.id);
      continue;
    }

    if (windowStart !== undefined && windowEnd !== undefined) {
      const skipInteractionClockMismatch =
        rec.kind === "interaction" &&
        rec.completedAt !== undefined &&
        projection.domainStartMs !== undefined &&
        projection.domainEndMs !== undefined &&
        (rec.completedAt < projection.domainStartMs ||
          rec.completedAt > projection.domainEndMs);
      if (!skipInteractionClockMismatch) {
        const isRunningRecord =
          rec.completedAt === undefined &&
          rec.startedAt !== undefined &&
          (rec.status === "running" ||
            rec.status === "preparing" ||
            rec.status === "pending" ||
            rec.status === "in_progress");
        const recStart = rec.startedAt ?? rec.completedAt;
        const recEnd =
          rec.projectedEndMs ??
          rec.completedAt ??
          (isRunningRecord
            ? Math.max(rec.startedAt!, projection.domainEndMs ?? rec.startedAt!)
            : rec.startedAt);
        if (
          recStart !== undefined &&
          recEnd !== undefined &&
          (recEnd < windowStart || recStart > windowEnd)
        ) {
          if (rec.hasChildren) collapsedParents.add(rec.id);
          continue;
        }
      }
    }

    visible.push(rec);

    if (rec.hasChildren) {
      const expanded = isTrajectoryRecordExpanded(
        rec.depth,
        options.foldDepth,
        toggled?.has(rec.id) ?? false,
      );
      if (!expanded) {
        collapsedParents.add(rec.id);
      }
    }
  }

  return visible;
}

export interface TrajectorySearchHit {
  readonly record: TrajectoryRecord;
  readonly score: number;
}

function isOrderedSubsequence(needle: string, haystack: string): boolean {
  let ni = 0;
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi += 1) {
    if (haystack.charCodeAt(hi) === needle.charCodeAt(ni)) ni += 1;
  }
  return ni === needle.length;
}

function extractBoundedInspectorText(record: TrajectoryRecord): string {
  const ref = record.itemRef;
  if (!ref || !("kind" in ref)) return "";
  if (ref.kind === "message") {
    return sliceSurrogatePrefix(ref.text, 4_096).toLowerCase();
  }
  if (ref.kind === "tool") {
    const inp = ref.inputText ? sliceSurrogatePrefix(ref.inputText, 2_048) : "";
    const out = ref.outputText
      ? sliceSurrogatePrefix(ref.outputText, 2_048)
      : "";
    return `${inp} ${out}`.toLowerCase();
  }
  if (ref.kind === "plan") {
    return ref.entries
      .slice(0, 16)
      .map((e) => e.content)
      .join(" ")
      .toLowerCase();
  }
  return "";
}

interface CachedSearchFields {
  readonly rawTitle: string;
  readonly rawSubtitle: string;
  readonly title: string;
  readonly subtitle: string;
  body: string | null;
}

const searchFieldCache = new WeakMap<object, CachedSearchFields>();

function getSearchFields(record: TrajectoryRecord): CachedSearchFields {
  const stableKey: object = record.itemRef ?? record;
  const rawSubtitle = record.subtitle ?? "";
  let entry = searchFieldCache.get(stableKey);
  if (
    !entry ||
    entry.rawTitle !== record.title ||
    entry.rawSubtitle !== rawSubtitle
  ) {
    entry = {
      rawTitle: record.title,
      rawSubtitle,
      title: record.title.toLowerCase(),
      subtitle: rawSubtitle.toLowerCase(),
      body: null,
    };
    searchFieldCache.set(stableKey, entry);
  }
  return entry;
}

export function searchTrajectoryRecords(
  records: readonly TrajectoryRecord[],
  rawQuery: string,
): readonly TrajectorySearchHit[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return records.map((record) => ({ record, score: 0 }));

  const hits: TrajectorySearchHit[] = [];
  for (const record of records) {
    const fields = getSearchFields(record);
    const { title, subtitle } = fields;
    let score = 0;
    if (title === q) {
      score = 100;
    } else if (title.startsWith(q)) {
      score = 80;
    } else if (title.includes(q) || subtitle.includes(q)) {
      score = 60;
    } else {
      const body = (fields.body ??= extractBoundedInspectorText(record));
      if (body.includes(q)) {
        score = 40;
      } else if (
        q.length >= 2 &&
        isOrderedSubsequence(q, `${title} ${subtitle}`)
      ) {
        score = 20;
      }
    }
    if (score > 0) {
      hits.push({ record, score });
    }
  }
  hits.sort((a, b) => b.score - a.score);
  return hits;
}
