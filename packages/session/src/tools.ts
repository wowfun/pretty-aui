import {
  DEFAULT_MAX_TOOL_LIFETIME_CHARS,
  DEFAULT_MAX_TOOL_OUTPUT_CHARS,
  createTailBuffer,
  sliceSurrogatePrefix,
  type TailBuffer,
} from "./buffer.js";

export const MAX_TOOL_DEPTH = 8;

export type ToolStatus =
  | "preparing"
  | "pending"
  | "in_progress"
  | "completed"
  | "failed"
  | "stopped"
  | "auto_denied";

export function normalizeToolStatus(raw: string | undefined): {
  readonly status: ToolStatus;
  readonly rawStatus?: string;
} {
  if (!raw) return { status: "in_progress" };
  const norm = raw.trim().toLowerCase();
  switch (norm) {
    case "preparing":
      return { status: "preparing" };
    case "pending":
    case "queued":
    case "waiting":
      return { status: "pending" };
    case "in_progress":
    case "running":
    case "executing":
    case "active":
      return { status: "in_progress" };
    case "completed":
    case "complete":
    case "succeeded":
    case "success":
    case "done":
    case "ok":
      return { status: "completed" };
    case "failed":
    case "error":
    case "errored":
      return { status: "failed" };
    case "stopped":
    case "cancelled":
    case "canceled":
    case "aborted":
    case "interrupted":
      return { status: "stopped" };
    case "auto_denied":
    case "denied":
    case "rejected":
    case "blocked":
      return { status: "auto_denied" };
    default:
      return { status: "in_progress", rawStatus: raw };
  }
}

export function isToolStatusActive(status: ToolStatus): boolean {
  return (
    status === "preparing" || status === "pending" || status === "in_progress"
  );
}

export interface ToolSearchMatch {
  readonly line?: number;
  readonly column?: number;
  readonly preview: string;
}

export interface ToolSearchFileGroup {
  readonly path: string;
  readonly matches: readonly ToolSearchMatch[];
}

export interface ToolWebCitation {
  readonly title: string;
  readonly url: string;
  readonly snippet?: string;
}

export interface ToolQuestionSummaryItem {
  readonly id?: string;
  readonly header?: string;
  readonly question: string;
  readonly answerSummary?: string;
  readonly redacted?: boolean;
}

export type ToolPresentation =
  | {
      readonly kind: "diff";
      readonly path: string;
      readonly oldText?: string;
      readonly newText: string;
      readonly addedLines?: number;
      readonly removedLines?: number;
    }
  | {
      readonly kind: "terminal";
      readonly command?: string;
      readonly cwd?: string;
      readonly exitCode?: number | null;
      readonly signal?: string;
      readonly background?: boolean;
    }
  | {
      readonly kind: "read";
      readonly path: string;
      readonly startLine?: number;
      readonly endLine?: number;
      readonly totalLines?: number;
    }
  | {
      readonly kind: "search";
      readonly query: string;
      readonly glob?: string;
      readonly totalMatches?: number;
      readonly fileGroups?: readonly ToolSearchFileGroup[];
    }
  | {
      readonly kind: "web";
      readonly mode: "search" | "fetch";
      readonly queryOrUrl: string;
      readonly citations?: readonly ToolWebCitation[];
    }
  | {
      readonly kind: "code";
      readonly language?: string;
      readonly code: string;
    }
  | {
      readonly kind: "question";
      readonly questions: readonly ToolQuestionSummaryItem[];
    }
  | {
      readonly kind: "io";
      readonly inputJson?: string;
      readonly outputJson?: string;
    }
  | { readonly kind: "generic" };

export type SupplementaryBlock =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "link"; readonly title: string; readonly uri: string }
  | {
      readonly kind: "location";
      readonly path: string;
      readonly line?: number;
    };

export interface SessionToolUpdateInput {
  readonly toolCallId: string;
  readonly parentCallId?: string;
  readonly turnId?: string;
  readonly title?: string;
  readonly toolKind?: string;
  readonly status?: ToolStatus;
  readonly rawStatus?: string;
  readonly startedAt?: number;
  readonly completedAt?: number;
  readonly locations?: readonly string[];
  readonly inputText?: string;
  readonly outputMode?: "append" | "replace";
  readonly outputText?: string;
  readonly presentation?: ToolPresentation;
  readonly supplementary?: readonly SupplementaryBlock[];
}

export interface SessionToolItem {
  readonly kind: "tool";
  readonly id: string;
  readonly toolCallId: string;
  readonly parentCallId?: string;
  readonly turnId?: string;
  readonly title: string;
  readonly toolKind?: string;
  readonly status: ToolStatus;
  readonly rawStatus?: string;
  readonly startedAt?: number;
  readonly completedAt?: number;
  readonly locations: readonly string[];
  readonly inputText?: string;
  readonly outputMode: "append" | "replace";
  readonly outputText: string;
  readonly outputEpoch?: number;
  readonly outputStartOffset?: number;
  readonly outputOffset?: number;
  readonly copyText: string;
  readonly outputTruncated: boolean;
  readonly outputLifetimeCapped: boolean;
  readonly presentation: ToolPresentation;
  readonly supplementary: readonly SupplementaryBlock[];
  readonly subCalls: readonly SessionToolItem[];
}

export type ToolUpdateInput = SessionToolUpdateInput;
export type ToolCallSnapshot = SessionToolItem;

export interface MutableToolRecord {
  readonly id: string;
  readonly toolCallId: string;
  readonly parentCallId: string | undefined;
  readonly turnId: string | undefined;
  readonly title: string;
  readonly toolKind: string | undefined;
  readonly status: ToolStatus;
  readonly rawStatus: string | undefined;
  readonly startedAt: number | undefined;
  readonly completedAt: number | undefined;
  readonly locations: readonly string[];
  readonly outputBuffer: TailBuffer;
  readonly ownRetainedChars: number;
  readonly subCalls: readonly MutableToolRecord[];
  parentRecord: MutableToolRecord | null;
  applyUpdate(patch: SessionToolUpdateInput): void;
  attachSubCall(child: MutableToolRecord): boolean;
  detachSubCall(childCallId: string): boolean;
  invalidateSnapshot(): void;
  snapshot(): SessionToolItem;
}

function clampSupplementaryBlock(
  block: SupplementaryBlock,
): SupplementaryBlock {
  if (block.kind === "text") {
    const text = sliceSurrogatePrefix(block.text, 32_768);
    return text === block.text ? block : { kind: "text", text };
  }
  if (block.kind === "link") {
    const title = sliceSurrogatePrefix(block.title, 512);
    const uri = sliceSurrogatePrefix(block.uri, 4_096);
    return title === block.title && uri === block.uri
      ? block
      : { kind: "link", title, uri };
  }
  const path = sliceSurrogatePrefix(block.path, 1_024);
  return path === block.path ? block : { ...block, path };
}

function supplementaryBlockChars(block: SupplementaryBlock): number {
  if (block.kind === "text") return block.text.length;
  if (block.kind === "link") return block.title.length + block.uri.length;
  return block.path.length;
}

function countLines(text: string): number {
  if (!text) return 0;
  let lines = 1;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) lines += 1;
  }
  if (text.charCodeAt(text.length - 1) === 10) lines -= 1;
  return lines;
}

function computeLineDeltaCounts(
  oldText: string | undefined,
  newText: string,
): { readonly addedLines: number; readonly removedLines: number } {
  if (!oldText) {
    return { addedLines: countLines(newText), removedLines: 0 };
  }
  if (!newText) {
    return { addedLines: 0, removedLines: countLines(oldText) };
  }
  if (oldText === newText) {
    return { addedLines: 0, removedLines: 0 };
  }
  const oldLines = oldText.split("\n");
  const newLines = newText.split("\n");
  if (oldLines[oldLines.length - 1] === "") oldLines.pop();
  if (newLines[newLines.length - 1] === "") newLines.pop();

  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }
  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (
    oldEnd >= prefix &&
    newEnd >= prefix &&
    oldLines[oldEnd] === newLines[newEnd]
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  return {
    addedLines: Math.max(0, newEnd - prefix + 1),
    removedLines: Math.max(0, oldEnd - prefix + 1),
  };
}

function presentationRetainedChars(p: ToolPresentation): number {
  switch (p.kind) {
    case "generic":
      return 0;
    case "diff":
      return p.path.length + (p.oldText?.length ?? 0) + p.newText.length;
    case "code":
      return (p.language?.length ?? 0) + p.code.length;
    case "io":
      return (p.inputJson?.length ?? 0) + (p.outputJson?.length ?? 0);
    case "terminal":
      return (
        (p.command?.length ?? 0) +
        (p.cwd?.length ?? 0) +
        (p.signal?.length ?? 0)
      );
    case "read":
      return p.path.length;
    case "search": {
      let total = p.query.length + (p.glob?.length ?? 0);
      for (const g of p.fileGroups ?? []) {
        total += g.path.length;
        for (const m of g.matches) total += m.preview.length;
      }
      return total;
    }
    case "web": {
      let total = p.queryOrUrl.length;
      for (const c of p.citations ?? []) {
        total += c.title.length + c.url.length + (c.snippet?.length ?? 0);
      }
      return total;
    }
    case "question": {
      let total = 0;
      for (const q of p.questions) {
        total +=
          (q.id?.length ?? 0) +
          (q.header?.length ?? 0) +
          q.question.length +
          (q.answerSummary?.length ?? 0);
      }
      return total;
    }
  }
}

function sameSupplementaryBlock(
  a: SupplementaryBlock,
  b: SupplementaryBlock,
): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "text" && b.kind === "text") return a.text === b.text;
  if (a.kind === "link" && b.kind === "link") {
    return a.title === b.title && a.uri === b.uri;
  }
  if (a.kind === "location" && b.kind === "location") {
    return a.path === b.path && a.line === b.line;
  }
  return false;
}

const GENERIC_PRESENTATION: ToolPresentation = Object.freeze({
  kind: "generic",
});
const EMPTY_LOCATIONS: readonly string[] = Object.freeze([]);
const EMPTY_SUPPLEMENTARY: readonly SupplementaryBlock[] = Object.freeze([]);
const EMPTY_SUBCALLS: readonly SessionToolItem[] = Object.freeze([]);

function clampToolPresentation(
  presentation: ToolPresentation,
  previous?: ToolPresentation,
  windowChars = DEFAULT_MAX_TOOL_OUTPUT_CHARS,
): ToolPresentation {
  if (presentation.kind === "generic") {
    return previous?.kind === "generic" ? previous : GENERIC_PRESENTATION;
  }
  if (previous === presentation && presentation.kind !== "question") {
    return previous;
  }
  if (presentation.kind === "diff") {
    const path = sliceSurrogatePrefix(presentation.path, 1_024);
    const oldText =
      presentation.oldText !== undefined
        ? sliceSurrogatePrefix(presentation.oldText, windowChars)
        : undefined;
    const newText = sliceSurrogatePrefix(presentation.newText, windowChars);
    const reusedCounts =
      previous?.kind === "diff" &&
      previous.oldText === oldText &&
      previous.newText === newText &&
      previous.addedLines !== undefined &&
      previous.removedLines !== undefined
        ? {
            addedLines: previous.addedLines,
            removedLines: previous.removedLines,
          }
        : undefined;
    const counts =
      presentation.addedLines !== undefined &&
      presentation.removedLines !== undefined
        ? {
            addedLines: presentation.addedLines,
            removedLines: presentation.removedLines,
          }
        : (reusedCounts ?? computeLineDeltaCounts(oldText, newText));
    if (
      previous?.kind === "diff" &&
      previous.path === path &&
      previous.oldText === oldText &&
      previous.newText === newText &&
      previous.addedLines === counts.addedLines &&
      previous.removedLines === counts.removedLines
    ) {
      return previous;
    }
    return {
      kind: "diff",
      path,
      ...(oldText !== undefined ? { oldText } : {}),
      newText,
      addedLines: counts.addedLines,
      removedLines: counts.removedLines,
    };
  }
  if (presentation.kind === "code") {
    const language =
      presentation.language !== undefined
        ? sliceSurrogatePrefix(presentation.language, 128)
        : undefined;
    const code = sliceSurrogatePrefix(presentation.code, windowChars);
    if (
      previous?.kind === "code" &&
      previous.language === language &&
      previous.code === code
    ) {
      return previous;
    }
    return {
      kind: "code",
      ...(language !== undefined ? { language } : {}),
      code,
    };
  }
  if (presentation.kind === "io") {
    const inputJson =
      presentation.inputJson !== undefined
        ? sliceSurrogatePrefix(presentation.inputJson, 65_536)
        : undefined;
    const outputJson =
      presentation.outputJson !== undefined
        ? sliceSurrogatePrefix(presentation.outputJson, 65_536)
        : undefined;
    if (
      previous?.kind === "io" &&
      previous.inputJson === inputJson &&
      previous.outputJson === outputJson
    ) {
      return previous;
    }
    return {
      kind: "io",
      ...(inputJson !== undefined ? { inputJson } : {}),
      ...(outputJson !== undefined ? { outputJson } : {}),
    };
  }
  if (presentation.kind === "terminal") {
    const prevTerm = previous?.kind === "terminal" ? previous : undefined;
    const rawCmd = presentation.command ?? prevTerm?.command;
    const rawCwd = presentation.cwd ?? prevTerm?.cwd;
    const command =
      rawCmd !== undefined ? sliceSurrogatePrefix(rawCmd, 32_768) : undefined;
    const cwd =
      rawCwd !== undefined ? sliceSurrogatePrefix(rawCwd, 1_024) : undefined;
    const mergedExit =
      presentation.exitCode !== undefined
        ? presentation.exitCode
        : prevTerm?.exitCode;
    const mergedSignal = presentation.signal ?? prevTerm?.signal;
    const mergedBg = presentation.background ?? prevTerm?.background;
    if (
      prevTerm &&
      prevTerm.command === command &&
      prevTerm.cwd === cwd &&
      prevTerm.exitCode === mergedExit &&
      prevTerm.signal === mergedSignal &&
      prevTerm.background === mergedBg
    ) {
      return prevTerm;
    }
    return {
      kind: "terminal",
      ...(command !== undefined ? { command } : {}),
      ...(cwd !== undefined ? { cwd } : {}),
      ...(mergedExit !== undefined ? { exitCode: mergedExit } : {}),
      ...(mergedSignal !== undefined ? { signal: mergedSignal } : {}),
      ...(mergedBg !== undefined ? { background: mergedBg } : {}),
    };
  }
  if (presentation.kind === "read") {
    const path = sliceSurrogatePrefix(presentation.path, 1_024);
    if (
      previous?.kind === "read" &&
      previous.path === path &&
      previous.startLine === presentation.startLine &&
      previous.endLine === presentation.endLine &&
      previous.totalLines === presentation.totalLines
    ) {
      return previous;
    }
    return {
      kind: "read",
      path,
      ...(presentation.startLine !== undefined
        ? { startLine: presentation.startLine }
        : {}),
      ...(presentation.endLine !== undefined
        ? { endLine: presentation.endLine }
        : {}),
      ...(presentation.totalLines !== undefined
        ? { totalLines: presentation.totalLines }
        : {}),
    };
  }
  if (presentation.kind === "search") {
    const query = sliceSurrogatePrefix(presentation.query, 4_096);
    const glob =
      presentation.glob !== undefined
        ? sliceSurrogatePrefix(presentation.glob, 512)
        : undefined;
    if (
      !presentation.fileGroups &&
      previous?.kind === "search" &&
      !previous.fileGroups &&
      previous.query === query &&
      previous.glob === glob &&
      previous.totalMatches === presentation.totalMatches
    ) {
      return previous;
    }
    return {
      kind: "search",
      query,
      ...(glob !== undefined ? { glob } : {}),
      ...(presentation.totalMatches !== undefined
        ? { totalMatches: presentation.totalMatches }
        : {}),
      ...(presentation.fileGroups
        ? {
            fileGroups: presentation.fileGroups.slice(0, 64).map((g) => ({
              path: sliceSurrogatePrefix(g.path, 1_024),
              matches: g.matches.slice(0, 32).map((m) => ({
                ...(m.line !== undefined ? { line: m.line } : {}),
                ...(m.column !== undefined ? { column: m.column } : {}),
                preview: sliceSurrogatePrefix(m.preview, 512),
              })),
            })),
          }
        : {}),
    };
  }
  if (presentation.kind === "web") {
    const queryOrUrl = sliceSurrogatePrefix(presentation.queryOrUrl, 4_096);
    if (
      !presentation.citations &&
      previous?.kind === "web" &&
      !previous.citations &&
      previous.mode === presentation.mode &&
      previous.queryOrUrl === queryOrUrl
    ) {
      return previous;
    }
    return {
      kind: "web",
      mode: presentation.mode,
      queryOrUrl,
      ...(presentation.citations
        ? {
            citations: presentation.citations.slice(0, 32).map((c) => ({
              title: sliceSurrogatePrefix(c.title, 256),
              url: sliceSurrogatePrefix(c.url, 2_048),
              ...(c.snippet !== undefined
                ? { snippet: sliceSurrogatePrefix(c.snippet, 512) }
                : {}),
            })),
          }
        : {}),
    };
  }
  if (presentation.kind === "question") {
    const questions = presentation.questions.slice(0, 64).map((q) => {
      const redacted = Boolean(q.redacted);
      const id =
        q.id !== undefined ? sliceSurrogatePrefix(q.id, 128) : undefined;
      const header =
        q.header !== undefined
          ? sliceSurrogatePrefix(q.header, 256)
          : undefined;
      const question = sliceSurrogatePrefix(q.question, 2_048);
      const answerSummary =
        !redacted && q.answerSummary !== undefined
          ? sliceSurrogatePrefix(q.answerSummary, 4_096)
          : undefined;
      return {
        ...(id !== undefined ? { id } : {}),
        ...(header !== undefined ? { header } : {}),
        question,
        ...(answerSummary !== undefined ? { answerSummary } : {}),
        ...(redacted ? { redacted: true } : {}),
      };
    });
    if (
      previous?.kind === "question" &&
      previous.questions.length === questions.length &&
      previous.questions.every((pq, idx) => {
        const nq = questions[idx]!;
        return (
          pq.id === nq.id &&
          pq.header === nq.header &&
          pq.question === nq.question &&
          pq.answerSummary === nq.answerSummary &&
          Boolean(pq.redacted) === Boolean(nq.redacted)
        );
      })
    ) {
      return previous;
    }
    return { kind: "question", questions };
  }
  return presentation;
}

interface NormalizedInitialToolState {
  readonly toolCallId: string;
  readonly parentCallId: string | undefined;
  readonly turnId: string | undefined;
  readonly title: string;
  readonly toolKind: string | undefined;
  readonly status: ToolStatus;
  readonly rawStatus: string | undefined;
  readonly startedAt: number | undefined;
  readonly completedAt: number | undefined;
  readonly locations: readonly string[];
  readonly locationsChars: number;
  readonly inputText: string | undefined;
  readonly outputMode: "append" | "replace";
  readonly outputBuffer: TailBuffer;
  readonly presentation: ToolPresentation;
  readonly presentationChars: number;
  readonly supplementary: SupplementaryBlock[];
  readonly supplementaryChars: number;
}

function normalizeInitialToolState(
  input: SessionToolUpdateInput,
  windowChars: number,
  lifetimeChars: number,
): NormalizedInitialToolState {
  const toolCallId = input.toolCallId;
  const locations = input.locations?.length
    ? Object.freeze(
        input.locations
          .slice(0, 32)
          .map((loc) => sliceSurrogatePrefix(loc, 1_024)),
      )
    : EMPTY_LOCATIONS;
  let locationsChars = 0;
  for (const loc of locations) locationsChars += loc.length;
  const outputMode: "append" | "replace" = input.outputMode ?? "append";
  const outputBuffer = createTailBuffer({
    maxRetainedChars: windowChars,
    maxLifetimeChars: lifetimeChars,
  });
  if (input.outputText !== undefined) {
    if (outputMode === "replace") {
      if (input.outputText.length > 0) outputBuffer.replace(input.outputText);
    } else if (input.outputText.length > 0) {
      outputBuffer.append(input.outputText);
    }
  }
  const presentation = clampToolPresentation(
    input.presentation ?? GENERIC_PRESENTATION,
    undefined,
    windowChars,
  );
  const supplementary: SupplementaryBlock[] = [];
  let supplementaryChars = 0;
  if (input.supplementary) {
    for (const rawBlock of input.supplementary) {
      if (supplementary.length >= 32) break;
      const block = clampSupplementaryBlock(rawBlock);
      if (
        supplementary.some((existing) =>
          sameSupplementaryBlock(existing, block),
        )
      ) {
        continue;
      }
      supplementary.push(block);
      supplementaryChars += supplementaryBlockChars(block);
    }
  }
  return {
    toolCallId,
    parentCallId: input.parentCallId,
    turnId: input.turnId,
    title: sliceSurrogatePrefix(input.title ?? toolCallId, 8_192),
    toolKind: input.toolKind,
    status: input.status ?? "in_progress",
    rawStatus: input.rawStatus,
    startedAt: input.startedAt,
    completedAt: input.completedAt,
    locations,
    locationsChars,
    inputText:
      input.inputText !== undefined
        ? sliceSurrogatePrefix(input.inputText, 32_768)
        : undefined,
    outputMode,
    outputBuffer,
    presentation,
    presentationChars: presentationRetainedChars(presentation),
    supplementary,
    supplementaryChars,
  };
}

function buildMutableToolRecord(
  id: string,
  init: NormalizedInitialToolState,
  windowChars: number,
): MutableToolRecord {
  const toolCallId = init.toolCallId;
  let parentCallId = init.parentCallId;
  let turnId = init.turnId;
  let title = init.title;
  let toolKind = init.toolKind;
  let status: ToolStatus = init.status;
  let rawStatus = init.rawStatus;
  let startedAt = init.startedAt;
  let completedAt = init.completedAt;
  let locations: readonly string[] = init.locations;
  let locationsChars = init.locationsChars;
  let inputText = init.inputText;
  let outputMode: "append" | "replace" = init.outputMode;
  const outputBuffer = init.outputBuffer;
  let presentation = init.presentation;
  let presentationChars = init.presentationChars;
  const supplementary = init.supplementary;
  let supplementarySnapshot: readonly SupplementaryBlock[] =
    supplementary.length > 0
      ? Object.freeze([...supplementary])
      : EMPTY_SUPPLEMENTARY;
  let supplementaryChars = init.supplementaryChars;
  const subCalls: MutableToolRecord[] = [];
  let cachedSubCallsSnapshot: readonly SessionToolItem[] = EMPTY_SUBCALLS;
  let parentRecord: MutableToolRecord | null = null;
  let cachedSnapshot: SessionToolItem | null = null;

  const getDepthFromRoot = (node: MutableToolRecord): number => {
    let depth = 0;
    let cur = node.parentRecord;
    while (cur && depth <= MAX_TOOL_DEPTH + 1) {
      depth += 1;
      cur = cur.parentRecord;
    }
    return depth;
  };

  const getMaxSubtreeHeight = (
    node: MutableToolRecord,
    budget = MAX_TOOL_DEPTH + 1,
  ): number => {
    if (budget <= 0 || node.subCalls.length === 0) return 0;
    let maxChild = 0;
    for (const child of node.subCalls) {
      const h = 1 + getMaxSubtreeHeight(child, budget - 1);
      if (h > maxChild) maxChild = h;
    }
    return maxChild;
  };

  const record: MutableToolRecord = {
    id,
    toolCallId,
    get parentCallId() {
      return parentCallId;
    },
    get turnId() {
      return turnId;
    },
    get title() {
      return title;
    },
    get toolKind() {
      return toolKind;
    },
    get status() {
      return status;
    },
    get rawStatus() {
      return rawStatus;
    },
    get startedAt() {
      return startedAt;
    },
    get completedAt() {
      return completedAt;
    },
    get locations() {
      return locations;
    },
    outputBuffer,
    get ownRetainedChars() {
      return (
        outputBuffer.length +
        supplementaryChars +
        presentationChars +
        (inputText?.length ?? 0) +
        title.length +
        locationsChars
      );
    },
    get subCalls() {
      return subCalls;
    },
    get parentRecord() {
      return parentRecord;
    },
    set parentRecord(next: MutableToolRecord | null) {
      parentRecord = next;
    },
    invalidateSnapshot() {
      cachedSnapshot = null;
      const parent = parentRecord;
      if (!parent) return;
      let anc: MutableToolRecord | null = parent;
      let guard = 0;
      while (anc && guard <= MAX_TOOL_DEPTH + 2) {
        if (anc === record) return;
        anc = anc.parentRecord;
        guard += 1;
      }
      if (guard <= MAX_TOOL_DEPTH + 2) {
        parent.invalidateSnapshot();
      }
    },
    applyUpdate(patch) {
      let changed = false;
      if (patch.parentCallId !== undefined && parentCallId === undefined) {
        parentCallId = patch.parentCallId;
        changed = true;
      }
      if (patch.turnId !== undefined && patch.turnId !== turnId) {
        turnId = patch.turnId;
        changed = true;
      }
      if (patch.title) {
        const clampedTitle = sliceSurrogatePrefix(patch.title, 8_192);
        if (
          clampedTitle !== title &&
          !(
            (clampedTitle === "tool" || clampedTitle === "commandExecution") &&
            title !== "tool" &&
            title !== "commandExecution" &&
            title !== toolCallId
          )
        ) {
          title = clampedTitle;
          changed = true;
        }
      }
      if (patch.toolKind !== undefined && patch.toolKind !== toolKind) {
        toolKind = patch.toolKind;
        changed = true;
      }
      if (patch.status !== undefined && patch.status !== status) {
        status = patch.status;
        changed = true;
      }
      if (patch.rawStatus !== undefined) {
        if (patch.rawStatus !== rawStatus) {
          rawStatus = patch.rawStatus;
          changed = true;
        }
      } else if (patch.status !== undefined && rawStatus !== undefined) {
        rawStatus = undefined;
        changed = true;
      }
      if (patch.startedAt !== undefined && startedAt === undefined) {
        startedAt = patch.startedAt;
        changed = true;
      }
      if (
        patch.completedAt !== undefined &&
        patch.completedAt !== completedAt
      ) {
        completedAt = patch.completedAt;
        changed = true;
      }
      if (patch.locations !== undefined) {
        const nextLocs = patch.locations
          .slice(0, 32)
          .map((loc) => sliceSurrogatePrefix(loc, 1_024));
        if (
          nextLocs.length !== locations.length ||
          nextLocs.some((loc, idx) => loc !== locations[idx])
        ) {
          locations =
            nextLocs.length > 0 ? Object.freeze(nextLocs) : EMPTY_LOCATIONS;
          locationsChars = 0;
          for (const loc of locations) locationsChars += loc.length;
          changed = true;
        }
      }
      if (patch.inputText !== undefined) {
        const clampedInput = sliceSurrogatePrefix(patch.inputText, 32_768);
        if (clampedInput !== inputText) {
          inputText = clampedInput;
          changed = true;
        }
      }
      if (patch.outputMode !== undefined && patch.outputMode !== outputMode) {
        outputMode = patch.outputMode;
        changed = true;
      }
      if (patch.outputText !== undefined) {
        if ((patch.outputMode ?? outputMode) === "replace") {
          outputBuffer.replace(patch.outputText);
          changed = true;
        } else if (patch.outputText.length > 0) {
          outputBuffer.append(patch.outputText);
          changed = true;
        }
      }
      if (patch.presentation !== undefined) {
        const nextPres = clampToolPresentation(
          patch.presentation,
          presentation,
          windowChars,
        );
        if (nextPres !== presentation) {
          presentation = nextPres;
          presentationChars = presentationRetainedChars(presentation);
          changed = true;
        }
      }
      if (patch.supplementary && patch.supplementary.length > 0) {
        let addedSupplementary = false;
        for (const rawBlock of patch.supplementary) {
          if (supplementary.length >= 32) break;
          const block = clampSupplementaryBlock(rawBlock);
          if (
            supplementary.some((existing) =>
              sameSupplementaryBlock(existing, block),
            )
          ) {
            continue;
          }
          supplementary.push(block);
          supplementaryChars += supplementaryBlockChars(block);
          addedSupplementary = true;
          changed = true;
        }
        if (addedSupplementary) {
          supplementarySnapshot = Object.freeze([...supplementary]);
        }
      }
      if (changed) {
        record.invalidateSnapshot();
      }
    },
    attachSubCall(child) {
      if (child === record || child.toolCallId === record.toolCallId) {
        return false;
      }
      if (
        turnId !== undefined &&
        child.turnId !== undefined &&
        turnId !== child.turnId
      ) {
        return false;
      }
      // Reject cycles (if `record` is already inside `child`'s ancestors or descendants)
      let anc: MutableToolRecord | null = record;
      let steps = 0;
      while (anc && steps <= MAX_TOOL_DEPTH + 2) {
        if (anc === child || anc.toolCallId === child.toolCallId) return false;
        anc = anc.parentRecord;
        steps += 1;
      }
      const nextDepth =
        getDepthFromRoot(record) + 1 + getMaxSubtreeHeight(child);
      if (nextDepth > MAX_TOOL_DEPTH) {
        return false;
      }
      if (subCalls.some((c) => c.toolCallId === child.toolCallId)) {
        return true;
      }
      if (child.parentRecord && child.parentRecord !== record) {
        child.parentRecord.detachSubCall(child.toolCallId);
      }
      child.parentRecord = record;
      subCalls.push(child);
      record.invalidateSnapshot();
      return true;
    },
    detachSubCall(childCallId) {
      const idx = subCalls.findIndex((c) => c.toolCallId === childCallId);
      if (idx === -1) return false;
      const [removed] = subCalls.splice(idx, 1);
      if (removed && removed.parentRecord === record) {
        removed.parentRecord = null;
      }
      record.invalidateSnapshot();
      return true;
    },
    snapshot(): SessionToolItem {
      if (cachedSnapshot !== null) return cachedSnapshot;
      const outputText = outputBuffer.toString();
      const copyFallback =
        presentation.kind === "diff"
          ? presentation.newText || presentation.oldText || ""
          : presentation.kind === "terminal"
            ? (presentation.command ?? inputText ?? "")
            : presentation.kind === "code"
              ? presentation.code
              : presentation.kind === "io"
                ? presentation.outputJson || presentation.inputJson || ""
                : presentation.kind === "generic"
                  ? (inputText ?? "")
                  : "";
      let nextSubCalls: readonly SessionToolItem[];
      if (subCalls.length === 0) {
        nextSubCalls = EMPTY_SUBCALLS;
      } else {
        let sameChildren = cachedSubCallsSnapshot.length === subCalls.length;
        const mapped: SessionToolItem[] = new Array(subCalls.length);
        for (let i = 0; i < subCalls.length; i += 1) {
          const snap = subCalls[i]!.snapshot();
          mapped[i] = snap;
          if (sameChildren && snap !== cachedSubCallsSnapshot[i]) {
            sameChildren = false;
          }
        }
        nextSubCalls = sameChildren
          ? cachedSubCallsSnapshot
          : Object.freeze(mapped);
      }
      cachedSubCallsSnapshot = nextSubCalls;

      cachedSnapshot = {
        kind: "tool",
        id,
        toolCallId,
        ...(parentCallId !== undefined ? { parentCallId } : {}),
        ...(turnId !== undefined ? { turnId } : {}),
        title,
        ...(toolKind !== undefined ? { toolKind } : {}),
        status,
        ...(rawStatus !== undefined ? { rawStatus } : {}),
        ...(startedAt !== undefined ? { startedAt } : {}),
        ...(completedAt !== undefined ? { completedAt } : {}),
        locations,
        ...(inputText !== undefined ? { inputText } : {}),
        outputMode,
        outputText,
        outputEpoch: outputBuffer.epoch,
        outputStartOffset: outputBuffer.streamOffset - outputText.length,
        outputOffset: outputBuffer.streamOffset,
        copyText: outputText.length > 0 ? outputText : copyFallback,
        outputTruncated: outputBuffer.truncated,
        outputLifetimeCapped: outputBuffer.lifetimeCapped,
        presentation,
        supplementary: supplementarySnapshot,
        subCalls: nextSubCalls,
      };
      return cachedSnapshot;
    },
  };

  return record;
}

export function createMutableToolRecord(
  id: string,
  input: SessionToolUpdateInput,
  windowChars = DEFAULT_MAX_TOOL_OUTPUT_CHARS,
  lifetimeChars = DEFAULT_MAX_TOOL_LIFETIME_CHARS,
): MutableToolRecord {
  return buildMutableToolRecord(
    id,
    normalizeInitialToolState(input, windowChars, lifetimeChars),
    windowChars,
  );
}

export const MutableToolRecord = function (
  this: unknown,
  id: string,
  input: SessionToolUpdateInput,
  windowChars?: number,
  lifetimeChars?: number,
): MutableToolRecord {
  return createMutableToolRecord(id, input, windowChars, lifetimeChars);
} as unknown as {
  new (
    id: string,
    input: SessionToolUpdateInput,
    windowChars?: number,
    lifetimeChars?: number,
  ): MutableToolRecord;
};
