export const MAX_INLINE_OPEN_UNITS = 2_048;

export type MarkdownTableAlign = "left" | "center" | "right" | null;

export type MarkdownInlineToken =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "code"; readonly text: string }
  | {
      readonly type: "strong";
      readonly children: readonly MarkdownInlineToken[];
    }
  | {
      readonly type: "em";
      readonly children: readonly MarkdownInlineToken[];
    }
  | {
      readonly type: "del";
      readonly children: readonly MarkdownInlineToken[];
    }
  | {
      readonly type: "link";
      readonly label: string;
      readonly href: string;
    }
  | {
      readonly type: "wikilink";
      readonly target: string;
      readonly display: string | null;
    }
  | { readonly type: "br" };

export type MarkdownBlock =
  | {
      readonly id: string;
      readonly type: "heading";
      readonly level: 1 | 2 | 3 | 4 | 5 | 6;
      readonly inlines: readonly MarkdownInlineToken[];
    }
  | {
      readonly id: string;
      readonly type: "paragraph";
      readonly inlines: readonly MarkdownInlineToken[];
    }
  | {
      readonly id: string;
      readonly type: "code";
      readonly language: string;
      readonly code: string;
      readonly closed: boolean;
    }
  | {
      readonly id: string;
      readonly type: "blockquote";
      readonly inlines: readonly MarkdownInlineToken[];
    }
  | {
      readonly id: string;
      readonly type: "list";
      readonly ordered: boolean;
      readonly start: number;
      readonly items: readonly {
        readonly inlines: readonly MarkdownInlineToken[];
      }[];
    }
  | {
      readonly id: string;
      readonly type: "table";
      readonly alignments: readonly MarkdownTableAlign[];
      readonly headers: readonly (readonly MarkdownInlineToken[])[];
      readonly rows: readonly (readonly (readonly MarkdownInlineToken[])[])[];
      readonly pendingRow?: readonly (readonly MarkdownInlineToken[])[];
    }
  | {
      readonly id: string;
      readonly type: "hr";
    };

export type MarkdownPatch =
  | { readonly op: "upsert-block"; readonly block: MarkdownBlock }
  | {
      readonly op: "append-code";
      readonly blockId: string;
      readonly textDelta: string;
    }
  | {
      readonly op: "append-table-row";
      readonly blockId: string;
      readonly cells: readonly (readonly MarkdownInlineToken[])[];
    }
  | {
      readonly op: "set-table-pending-row";
      readonly blockId: string;
      readonly cells: readonly (readonly MarkdownInlineToken[])[] | null;
    }
  | {
      readonly op: "commit-block";
      readonly blockId: string;
      readonly block: MarkdownBlock;
    };

export interface StreamingMarkdownOptions {
  enableWikilinks?: boolean;
  idPrefix?: string;
}

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/;

function resolveSafeHref(rawHref: string): string | null {
  const trimmed = rawHref.trim();
  if (!trimmed) return null;
  if (/^(?:\/|#|\.\.?\/)/.test(trimmed)) return trimmed;
  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed);
  return !schemeMatch || /^(?:https?|mailto)$/i.test(schemeMatch[1]!)
    ? trimmed
    : null;
}

function appendTextToken(list: MarkdownInlineToken[], text: string): void {
  if (!text) return;
  const last = list[list.length - 1];
  if (last && last.type === "text") {
    list[list.length - 1] = { type: "text", text: last.text + text };
  } else {
    list.push({ type: "text", text });
  }
}

function extractPlainText(tokens: readonly MarkdownInlineToken[]): string {
  let result = "";
  for (const token of tokens) {
    if (token.type === "text" || token.type === "code") result += token.text;
    else if (token.type === "link") result += token.label;
    else if (token.type === "wikilink") result += token.display ?? token.target;
    else if (token.type === "br") result += "\n";
    else result += extractPlainText(token.children);
  }
  return result;
}

interface OpenInlineFrame {
  kind: "strong" | "em" | "del" | "link-label" | "wikilink";
  marker: string;
  openOffset: number;
  tokens: MarkdownInlineToken[];
}

interface PendingLinkDestination {
  label: string;
  rawPrefix: string;
  openOffset: number;
  url: string;
}

interface InlineScanner {
  reset(): void;
  feed(chunk: string, finalFlush: boolean): void;
  snapshot(): readonly MarkdownInlineToken[];
}

function createInlineScanner(enableWikilinks: boolean): InlineScanner {
  let committed: MarkdownInlineToken[] = [];
  let trailingText = "";
  let frames: OpenInlineFrame[] = [];
  let codeTicks = 0;
  let codeStartOffset = 0;
  let codeText = "";
  let pendingLink: PendingLinkDestination | null = null;
  let boundary = "";
  let streamOffset = 0;

  const flushTrailingText = () => {
    if (trailingText) {
      committed.push({ type: "text", text: trailingText });
      trailingText = "";
    }
  };

  const pushText = (text: string) => {
    if (!text) return;
    if (frames.length > 0) {
      appendTextToken(frames[frames.length - 1]!.tokens, text);
    } else {
      trailingText += text;
    }
  };

  const pushToken = (token: MarkdownInlineToken) => {
    if (token.type === "text") {
      pushText(token.text);
      return;
    }
    if (frames.length > 0) {
      frames[frames.length - 1]!.tokens.push(token);
    } else {
      flushTrailingText();
      committed.push(token);
    }
  };

  const findLastFrame = (kind: OpenInlineFrame["kind"]): number => {
    for (let index = frames.length - 1; index >= 0; index -= 1) {
      if (frames[index]!.kind === kind) return index;
    }
    return -1;
  };

  const popFrameAndUnwindInner = (targetIndex: number): OpenInlineFrame => {
    while (frames.length - 1 > targetIndex) {
      const inner = frames.pop()!;
      pushText(inner.marker);
      for (const token of inner.tokens) pushToken(token);
    }
    return frames.pop()!;
  };

  const tryCloseFormatting = (kind: "strong" | "em" | "del"): boolean => {
    const frameIndex = findLastFrame(kind);
    if (frameIndex === -1) return false;
    const frame = popFrameAndUnwindInner(frameIndex);
    if (frame.tokens.length === 0) {
      pushText(frame.marker + frame.marker);
    } else {
      pushToken({ type: kind, children: frame.tokens });
    }
    return true;
  };

  const appendTokens = (
    destination: MarkdownInlineToken[],
    source: readonly MarkdownInlineToken[],
  ) => {
    for (const token of source) {
      if (token.type === "text") appendTextToken(destination, token.text);
      else destination.push(token);
    }
  };

  const flattenOpenFrameAt = (frameIndex: number) => {
    const removed = frames.splice(frameIndex, 1)[0];
    if (!removed) return;
    if (frameIndex > 0) {
      const parentTokens = frames[frameIndex - 1]!.tokens;
      appendTextToken(parentTokens, removed.marker);
      appendTokens(parentTokens, removed.tokens);
    } else {
      trailingText += removed.marker;
      for (const token of removed.tokens) {
        if (token.type === "text") {
          trailingText += token.text;
        } else {
          flushTrailingText();
          committed.push(token);
        }
      }
    }
  };

  const dropUnclosedCodeSpan = () => {
    const literal = "`".repeat(codeTicks) + codeText;
    codeTicks = 0;
    codeText = "";
    pushText(literal);
  };

  const enforceLookbackWindow = () => {
    if (
      codeTicks > 0 &&
      streamOffset - codeStartOffset > MAX_INLINE_OPEN_UNITS
    ) {
      dropUnclosedCodeSpan();
    }
    while (
      frames.length > 0 &&
      streamOffset - frames[0]!.openOffset > MAX_INLINE_OPEN_UNITS
    ) {
      flattenOpenFrameAt(0);
    }
  };

  const flushRemaining = () => {
    if (codeTicks > 0) dropUnclosedCodeSpan();
    if (pendingLink) {
      const linkState = pendingLink;
      pendingLink = null;
      pushText(`${linkState.rawPrefix}(${linkState.url}`);
    }
    if (boundary) {
      const pendingBoundary = boundary;
      boundary = "";
      pushText(pendingBoundary);
    }
    while (frames.length > 0) flattenOpenFrameAt(0);
    flushTrailingText();
  };

  return {
    reset() {
      committed = [];
      trailingText = "";
      frames = [];
      codeTicks = 0;
      codeStartOffset = 0;
      codeText = "";
      pendingLink = null;
      boundary = "";
      streamOffset = 0;
    },
    feed(chunk, finalFlush) {
      if (!chunk && !finalFlush) return;
      const input = boundary + chunk;
      boundary = "";
      let index = 0;
      const length = input.length;

      const advance = (count: number, checkWindow = true) => {
        streamOffset += count;
        index += count;
        if (checkWindow) enforceLookbackWindow();
      };

      const readDelimiterRun = (delimiterChar: string): number => {
        let end = index;
        while (end < length && input[end] === delimiterChar) end += 1;
        if (end === length && !finalFlush) {
          boundary = input.slice(index);
          return 0;
        }
        return end - index;
      };

      while (index < length) {
        const ch = input[index]!;

        if (pendingLink) {
          const linkState = pendingLink;
          if (ch === ")") {
            pendingLink = null;
            advance(1, false);
            const href = resolveSafeHref(linkState.url);
            if (href !== null) {
              pushToken({ type: "link", label: linkState.label, href });
            } else {
              pushText(`${linkState.rawPrefix}(${linkState.url})`);
            }
            continue;
          }
          if (
            ch === "\n" ||
            ch === " " ||
            ch === "\t" ||
            streamOffset - linkState.openOffset >= MAX_INLINE_OPEN_UNITS
          ) {
            pendingLink = null;
            pushText(`${linkState.rawPrefix}(${linkState.url}`);
            continue;
          }
          linkState.url += ch;
          advance(1, false);
          continue;
        }

        if (codeTicks > 0) {
          if (ch === "`") {
            const runLength = readDelimiterRun("`");
            if (!runLength) break;
            if (runLength === codeTicks) {
              const rawCode = codeText;
              const normalizedCode =
                rawCode.length >= 2 &&
                rawCode.startsWith(" ") &&
                rawCode.endsWith(" ") &&
                rawCode.trim().length > 0
                  ? rawCode.slice(1, -1)
                  : rawCode;
              codeTicks = 0;
              codeText = "";
              advance(runLength, false);
              pushToken({ type: "code", text: normalizedCode });
              continue;
            }
            codeText += input.slice(index, index + runLength);
            advance(runLength);
            continue;
          }
          codeText += ch;
          advance(1);
          continue;
        }

        const topFrame = frames.length > 0 ? frames[frames.length - 1]! : null;
        if (topFrame && topFrame.kind === "wikilink") {
          if (ch === "]") {
            if (index + 1 >= length && !finalFlush) {
              boundary = "]";
              break;
            }
            if (index + 1 < length && input[index + 1] === "]") {
              frames.pop();
              const inner = extractPlainText(topFrame.tokens);
              const pipeIndex = inner.indexOf("|");
              const target =
                pipeIndex === -1 ? inner : inner.slice(0, pipeIndex);
              const display =
                pipeIndex === -1 ? null : inner.slice(pipeIndex + 1);
              advance(2, false);
              if (target.trim()) {
                pushToken({ type: "wikilink", target, display });
              } else {
                pushText(`[[${inner}]]`);
              }
              continue;
            }
          }
          if (ch === "\n") {
            flattenOpenFrameAt(frames.length - 1);
            continue;
          }
          appendTextToken(topFrame.tokens, ch);
          advance(1);
          continue;
        }

        if (ch === "\\") {
          if (index + 1 >= length && !finalFlush) {
            boundary = "\\";
            break;
          }
          if (index + 1 < length) {
            const nextChar = input[index + 1]!;
            pushText(
              /^[\\`*_{}[\]()#+\-.!|~<>]$/.test(nextChar)
                ? nextChar
                : `\\${nextChar}`,
            );
            advance(2);
            continue;
          }
          pushText("\\");
          advance(1, false);
          continue;
        }

        if (ch === "`") {
          const runLength = readDelimiterRun("`");
          if (!runLength) break;
          codeTicks = runLength;
          codeStartOffset = streamOffset;
          codeText = "";
          advance(runLength, false);
          continue;
        }

        if (ch === "*" || ch === "~") {
          const runLength = readDelimiterRun(ch);
          if (!runLength) break;
          const formattingKind =
            ch === "*"
              ? runLength === 2
                ? "strong"
                : runLength === 1
                  ? "em"
                  : null
              : runLength === 2
                ? "del"
                : null;
          if (formattingKind) {
            if (!tryCloseFormatting(formattingKind)) {
              frames.push({
                kind: formattingKind,
                marker: ch.repeat(runLength),
                openOffset: streamOffset,
                tokens: [],
              });
            }
          } else {
            pushText(input.slice(index, index + runLength));
          }
          advance(runLength);
          continue;
        }

        if (ch === "[") {
          if (index + 1 >= length && !finalFlush) {
            boundary = "[";
            break;
          }
          const existingLinkLabel = frames.findIndex(
            (frame) => frame.kind === "link-label",
          );
          if (existingLinkLabel !== -1) {
            flattenOpenFrameAt(existingLinkLabel);
          }
          if (
            enableWikilinks &&
            index + 1 < length &&
            input[index + 1] === "["
          ) {
            frames.push({
              kind: "wikilink",
              marker: "[[",
              openOffset: streamOffset,
              tokens: [],
            });
            advance(2);
            continue;
          }
          frames.push({
            kind: "link-label",
            marker: "[",
            openOffset: streamOffset,
            tokens: [],
          });
          advance(1);
          continue;
        }

        if (ch === "]") {
          const labelIndex = findLastFrame("link-label");
          if (labelIndex !== -1) {
            if (index + 1 >= length && !finalFlush) {
              boundary = "]";
              break;
            }
            if (index + 1 < length && input[index + 1] === "(") {
              const frame = popFrameAndUnwindInner(labelIndex);
              const label = extractPlainText(frame.tokens);
              pendingLink = {
                label,
                rawPrefix: `[${label}]`,
                openOffset: frame.openOffset,
                url: "",
              };
              advance(2, false);
              continue;
            }
            const frame = popFrameAndUnwindInner(labelIndex);
            pushText("[");
            for (const token of frame.tokens) pushToken(token);
            pushText("]");
            advance(1, false);
            continue;
          }
        }

        if (ch === "\n") {
          pushToken({ type: "br" });
          advance(1);
          continue;
        }

        pushText(ch);
        advance(1);
      }

      if (finalFlush) flushRemaining();
    },
    snapshot() {
      if (
        !trailingText &&
        frames.length === 0 &&
        codeTicks === 0 &&
        !pendingLink &&
        !boundary
      ) {
        return committed;
      }
      const tail: MarkdownInlineToken[] = [];
      if (trailingText) tail.push({ type: "text", text: trailingText });
      for (const frame of frames) {
        appendTextToken(tail, frame.marker);
        appendTokens(tail, frame.tokens);
      }
      if (codeTicks > 0) {
        appendTextToken(tail, "`".repeat(codeTicks) + codeText);
      }
      if (pendingLink) {
        appendTextToken(tail, `${pendingLink.rawPrefix}(${pendingLink.url}`);
      }
      if (boundary) {
        appendTextToken(tail, boundary);
      }
      return committed.length > 0 ? [...committed, ...tail] : tail;
    },
  };
}

export function tokenizeInlineMarkdown(
  text: string,
  enableWikilinks = false,
): readonly MarkdownInlineToken[] {
  const scanner = createInlineScanner(enableWikilinks);
  scanner.feed(text, true);
  return scanner.snapshot();
}

interface PendingTableRow {
  started: boolean;
  sawPipe: boolean;
  escaped: boolean;
  hasContent: boolean;
  trailingWhitespace: string;
  cells: (readonly MarkdownInlineToken[])[];
  cellScanner: InlineScanner;
}

function trimEdgeTextTokens(
  tokens: readonly MarkdownInlineToken[],
): readonly MarkdownInlineToken[] {
  if (tokens.length === 0) return tokens;
  const copy = [...tokens];
  if (copy[0]?.type === "text") {
    const trimmedStart = copy[0].text.replace(/^[ \t]+/, "");
    if (!trimmedStart) copy.shift();
    else copy[0] = { type: "text", text: trimmedStart };
  }
  const lastIndex = copy.length - 1;
  if (lastIndex >= 0 && copy[lastIndex]!.type === "text") {
    const trimmedEnd = copy[lastIndex]!.text.replace(/[ \t]+$/, "");
    if (!trimmedEnd) copy.pop();
    else copy[lastIndex] = { type: "text", text: trimmedEnd };
  }
  return copy;
}

type ActiveBlock =
  | {
      kind: "paragraph";
      id: string;
      lineCount: number;
      firstLine: string | null;
      scanner: InlineScanner;
    }
  | {
      kind: "code";
      id: string;
      fenceChar: "`" | "~";
      fenceLength: number;
      language: string;
      committedCode: string;
      partialLine: string;
      mayCloseFence: boolean;
    }
  | {
      kind: "blockquote";
      id: string;
      scanner: InlineScanner;
      hasLines: boolean;
    }
  | {
      kind: "list";
      id: string;
      ordered: boolean;
      start: number;
      committedItems: { readonly inlines: readonly MarkdownInlineToken[] }[];
      scanner: InlineScanner;
    }
  | {
      kind: "table";
      id: string;
      alignments: readonly MarkdownTableAlign[];
      headers: readonly (readonly MarkdownInlineToken[])[];
      rows: (readonly MarkdownInlineToken[])[][];
      pendingRow: PendingTableRow | null;
    };

function maybeFenceCloser(partial: string, fenceChar: "`" | "~"): boolean {
  return fenceChar === "`"
    ? /^ {0,3}`*[ \t]*$/.test(partial)
    : /^ {0,3}~*[ \t]*$/.test(partial);
}

function isFenceCloser(
  line: string,
  fenceChar: "`" | "~",
  minFenceLength: number,
): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  return Boolean(
    match && match[1]![0] === fenceChar && match[1]!.length >= minFenceLength,
  );
}

function splitTablePipes(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) {
    trimmed = trimmed.slice(0, -1);
  }
  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (ch === "\\" && i + 1 < trimmed.length && trimmed[i + 1] === "|") {
      current += "|";
      i += 1;
    } else if (ch === "|") {
      cells.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current);
  return cells;
}

function parseTableDelimiterRow(line: string): MarkdownTableAlign[] | null {
  const cells = splitTablePipes(line);
  if (cells.length === 0) return null;
  const alignments: MarkdownTableAlign[] = [];
  for (const rawCell of cells) {
    const cell = rawCell.trim();
    if (!/^:?-{3,}:?$/.test(cell)) return null;
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    alignments.push(
      left && right ? "center" : left ? "left" : right ? "right" : null,
    );
  }
  return alignments;
}

export interface StreamingMarkdownBuffer {
  readonly committedBlocks: readonly MarkdownBlock[];
  append(delta: string): MarkdownPatch[];
  finish(): MarkdownPatch[];
  getBlocksSnapshot(): readonly MarkdownBlock[];
  reset(): void;
}

export function createStreamingMarkdownBuffer(
  options: StreamingMarkdownOptions = {},
): StreamingMarkdownBuffer {
  const enableWikilinks = options.enableWikilinks ?? false;
  const idPrefix = options.idPrefix ?? "md";
  let nextBlockSeq = 1;
  let committedBlocks: MarkdownBlock[] = [];
  let activeBlock: ActiveBlock | null = null;
  let lineBuffer = "";
  let trailingLineScanner: InlineScanner | null = null;
  let trailingFedLength = 0;
  let trailingHeadingLevel: 0 | 1 | 2 | 3 | 4 | 5 | 6 = 0;
  let pendingCarriageReturn = false;

  const allocateBlockId = () => `${idPrefix}-${nextBlockSeq++}`;
  const createScanner = () => createInlineScanner(enableWikilinks);

  const createPendingTableRow = (): PendingTableRow => ({
    started: false,
    sawPipe: false,
    escaped: false,
    hasContent: false,
    trailingWhitespace: "",
    cells: [],
    cellScanner: createScanner(),
  });

  const feedPendingTableRow = (
    tableState: Extract<ActiveBlock, { kind: "table" }>,
    chunk: string,
  ): void => {
    const pending = (tableState.pendingRow ??= createPendingTableRow());
    let cellBuffer = "";
    const flushCellBuffer = () => {
      if (cellBuffer) {
        pending.cellScanner.feed(cellBuffer, false);
        cellBuffer = "";
      }
    };
    for (let i = 0; i < chunk.length; i += 1) {
      const ch = chunk[i]!;
      if (!pending.started) {
        if (ch === " " || ch === "\t") continue;
        pending.started = true;
        if (ch === "|") {
          pending.sawPipe = true;
          continue;
        }
      }
      if (pending.escaped) {
        pending.escaped = false;
        if (!pending.hasContent) pending.hasContent = true;
        else if (pending.trailingWhitespace) {
          cellBuffer += pending.trailingWhitespace;
          pending.trailingWhitespace = "";
        }
        cellBuffer += ch === "|" ? "|" : `\\${ch}`;
        continue;
      }
      if (ch === "\\") {
        pending.escaped = true;
        continue;
      }
      if (ch === "|") {
        flushCellBuffer();
        pending.sawPipe = true;
        pending.trailingWhitespace = "";
        pending.cellScanner.feed("", true);
        if (pending.cells.length < tableState.headers.length) {
          pending.cells.push(
            trimEdgeTextTokens(pending.cellScanner.snapshot()),
          );
        }
        pending.cellScanner = createScanner();
        pending.hasContent = false;
        continue;
      }
      if (ch === " " || ch === "\t") {
        if (pending.hasContent) pending.trailingWhitespace += ch;
        continue;
      }
      if (!pending.hasContent) pending.hasContent = true;
      else if (pending.trailingWhitespace) {
        cellBuffer += pending.trailingWhitespace;
        pending.trailingWhitespace = "";
      }
      cellBuffer += ch;
    }
    flushCellBuffer();
  };

  const collectPendingTableCells = (
    tableState: Extract<ActiveBlock, { kind: "table" }>,
    finalize: boolean,
  ): readonly (readonly MarkdownInlineToken[])[] | null => {
    const pending = tableState.pendingRow;
    if (finalize) tableState.pendingRow = null;
    if (!pending || !pending.sawPipe) {
      return null;
    }
    if (finalize) {
      if (pending.escaped) {
        pending.cellScanner.feed("\\", false);
        pending.escaped = false;
      }
      pending.cellScanner.feed("", true);
    }
    const currentCell = trimEdgeTextTokens(pending.cellScanner.snapshot());
    const cells = [...pending.cells];
    if (
      cells.length < tableState.headers.length &&
      (currentCell.length > 0 ||
        pending.hasContent ||
        (!finalize && cells.length === 0))
    ) {
      cells.push(currentCell);
    }
    while (cells.length < tableState.headers.length) {
      cells.push([]);
    }
    return finalize ? cells.slice(0, tableState.headers.length) : cells;
  };

  const discardTrailingScanner = () => {
    trailingLineScanner = null;
    trailingFedLength = 0;
    trailingHeadingLevel = 0;
  };

  const materializeActiveBlock = (closed: boolean): MarkdownBlock | null => {
    if (!activeBlock) return null;
    if (activeBlock.kind === "paragraph" || activeBlock.kind === "blockquote") {
      return {
        id: activeBlock.id,
        type: activeBlock.kind,
        inlines: activeBlock.scanner.snapshot(),
      };
    }
    if (activeBlock.kind === "list") {
      return {
        id: activeBlock.id,
        type: "list",
        ordered: activeBlock.ordered,
        start: activeBlock.start,
        items: [
          ...activeBlock.committedItems,
          { inlines: activeBlock.scanner.snapshot() },
        ],
      };
    }
    if (activeBlock.kind === "table") {
      return {
        id: activeBlock.id,
        type: "table",
        alignments: activeBlock.alignments,
        headers: activeBlock.headers,
        rows: [...activeBlock.rows],
      };
    }
    return {
      id: activeBlock.id,
      type: "code",
      language: activeBlock.language,
      code: activeBlock.committedCode,
      closed,
    };
  };

  const emitCommittedBlock = (
    patches: MarkdownPatch[],
    block: MarkdownBlock,
  ) => {
    activeBlock = null;
    committedBlocks.push(block);
    patches.push({ op: "commit-block", blockId: block.id, block });
  };

  const commitActiveBlock = (patches: MarkdownPatch[]) => {
    if (!activeBlock) return;
    if (
      activeBlock.kind === "paragraph" ||
      activeBlock.kind === "blockquote" ||
      activeBlock.kind === "list"
    ) {
      activeBlock.scanner.feed("", true);
    } else if (activeBlock.kind === "table") {
      activeBlock.pendingRow = null;
    }
    emitCommittedBlock(patches, materializeActiveBlock(true)!);
  };

  const closeCurrentBlock = (patches: MarkdownPatch[]) => {
    discardTrailingScanner();
    commitActiveBlock(patches);
  };

  const emitUpsertActiveBlock = (patches: MarkdownPatch[]) => {
    patches.push({ op: "upsert-block", block: materializeActiveBlock(false)! });
  };

  const feedTrailingScanner = (
    partialLine: string,
    offset: number,
    headingLevel: 0 | 1 | 2 | 3 | 4 | 5 | 6,
  ): InlineScanner => {
    if (
      !trailingLineScanner ||
      trailingHeadingLevel !== headingLevel ||
      trailingFedLength < offset
    ) {
      discardTrailingScanner();
      trailingLineScanner = createScanner();
      trailingHeadingLevel = headingLevel;
      trailingFedLength = offset;
    }
    if (partialLine.length > trailingFedLength) {
      trailingLineScanner.feed(partialLine.slice(trailingFedLength), false);
      trailingFedLength = partialLine.length;
    }
    return trailingLineScanner;
  };

  const buildPreviewBlock = (): MarkdownBlock | null => {
    const partialLine = lineBuffer;
    if (!activeBlock) {
      if (!partialLine.trim()) return null;
      const previewId = `${idPrefix}-${nextBlockSeq}`;
      const headingMatch = /^ {0,3}(#{1,6})[ \t]+/.exec(partialLine);
      if (headingMatch && headingMatch[1]) {
        const level = headingMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6;
        return {
          id: previewId,
          type: "heading",
          level,
          inlines: feedTrailingScanner(
            partialLine,
            headingMatch[0].length,
            level,
          ).snapshot(),
        };
      }
      const fenceMatch = FENCE_RE.exec(partialLine);
      if (fenceMatch && fenceMatch[1]) {
        return {
          id: previewId,
          type: "code",
          language: (fenceMatch[2] ?? "").trim().split(/\s+/)[0] ?? "",
          code: "",
          closed: false,
        };
      }
      if (
        partialLine.length < 12 &&
        /^ {0,3}(?:#{1,6}|[`~]{1,2}|[-+*_]|\d{1,9}[.)]?|>)$/.test(partialLine)
      ) {
        return {
          id: previewId,
          type: "paragraph",
          inlines: [{ type: "text", text: partialLine }],
        };
      }
      return {
        id: previewId,
        type: "paragraph",
        inlines: feedTrailingScanner(partialLine, 0, 0).snapshot(),
      };
    }

    if (activeBlock.kind === "table") {
      const pendingRow = collectPendingTableCells(activeBlock, false);
      const baseTable = materializeActiveBlock(false) as Extract<
        MarkdownBlock,
        { type: "table" }
      >;
      return pendingRow ? { ...baseTable, pendingRow } : baseTable;
    }

    if (activeBlock.kind === "paragraph" && partialLine.length > 0) {
      return {
        id: activeBlock.id,
        type: "paragraph",
        inlines: [
          ...activeBlock.scanner.snapshot(),
          { type: "br" },
          ...feedTrailingScanner(partialLine, 0, 0).snapshot(),
        ],
      };
    }

    return materializeActiveBlock(false);
  };

  const feedCodePartial = (
    codeState: Extract<ActiveBlock, { kind: "code" }>,
    chunk: string,
    patches: MarkdownPatch[],
  ) => {
    codeState.partialLine += chunk;
    if (
      codeState.mayCloseFence &&
      maybeFenceCloser(codeState.partialLine, codeState.fenceChar)
    ) {
      return;
    }
    codeState.mayCloseFence = false;
    const textDelta = codeState.partialLine;
    codeState.committedCode += textDelta;
    codeState.partialLine = "";
    patches.push({ op: "append-code", blockId: codeState.id, textDelta });
  };

  const completeCodeLine = (
    codeState: Extract<ActiveBlock, { kind: "code" }>,
    segment: string,
    patches: MarkdownPatch[],
  ) => {
    const candidateLine = codeState.partialLine + segment;
    codeState.partialLine = "";
    if (
      codeState.mayCloseFence &&
      isFenceCloser(candidateLine, codeState.fenceChar, codeState.fenceLength)
    ) {
      emitCommittedBlock(patches, materializeActiveBlock(true)!);
      return;
    }
    const textDelta = `${candidateLine}\n`;
    codeState.committedCode += textDelta;
    codeState.mayCloseFence = true;
    patches.push({ op: "append-code", blockId: codeState.id, textDelta });
  };

  const processCompleteLine = (
    line: string,
    patches: MarkdownPatch[],
    isEof = false,
    unfedTableSuffix?: string,
  ) => {
    const trimmed = line.trim();

    if (activeBlock?.kind === "table") {
      discardTrailingScanner();
      if (trimmed && line.includes("|")) {
        feedPendingTableRow(
          activeBlock,
          activeBlock.pendingRow ? (unfedTableSuffix ?? "") : line,
        );
        const cells =
          collectPendingTableCells(activeBlock, true) ??
          Array.from({ length: activeBlock.headers.length }, () => []);
        activeBlock.rows.push([...cells]);
        patches.push({
          op: "append-table-row",
          blockId: activeBlock.id,
          cells,
        });
        return;
      }
      if (activeBlock.pendingRow?.sawPipe) {
        patches.push({
          op: "set-table-pending-row",
          blockId: activeBlock.id,
          cells: null,
        });
      }
      commitActiveBlock(patches);
    }

    if (
      activeBlock?.kind === "paragraph" &&
      activeBlock.lineCount === 1 &&
      activeBlock.firstLine !== null &&
      activeBlock.firstLine.includes("|") &&
      line.includes("|")
    ) {
      const alignments = parseTableDelimiterRow(line);
      if (alignments) {
        discardTrailingScanner();
        const headerCells = splitTablePipes(activeBlock.firstLine);
        if (
          headerCells.length === alignments.length &&
          headerCells.length > 0
        ) {
          const headers = headerCells.map((cell) =>
            tokenizeInlineMarkdown(cell.trim(), enableWikilinks),
          );
          activeBlock = {
            kind: "table",
            id: activeBlock.id,
            alignments,
            headers,
            rows: [],
            pendingRow: null,
          };
          emitUpsertActiveBlock(patches);
          return;
        }
      }
    }

    if (!trimmed) {
      closeCurrentBlock(patches);
      return;
    }

    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch && fenceMatch[1]) {
      const marker = fenceMatch[1];
      const fenceChar = marker[0] as "`" | "~";
      const infoString = (fenceMatch[2] ?? "").trim();
      if (!(fenceChar === "`" && infoString.includes("`"))) {
        closeCurrentBlock(patches);
        activeBlock = {
          kind: "code",
          id: allocateBlockId(),
          fenceChar,
          fenceLength: marker.length,
          language: infoString.split(/\s+/)[0] ?? "",
          committedCode: "",
          partialLine: "",
          mayCloseFence: true,
        };
        emitUpsertActiveBlock(patches);
        return;
      }
    }

    const headingMatch = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*#*[ \t]*$/.exec(
      line,
    );
    if (
      headingMatch &&
      headingMatch[1] &&
      (line.length === headingMatch[1].trim().length ||
        /^ {0,3}#{1,6}[ \t]/.test(line))
    ) {
      closeCurrentBlock(patches);
      emitCommittedBlock(patches, {
        id: allocateBlockId(),
        type: "heading",
        level: headingMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6,
        inlines: tokenizeInlineMarkdown(headingMatch[2] ?? "", enableWikilinks),
      });
      return;
    }

    if (
      /^ {0,3}(?:-\s*-\s*-[-\s]*|\*\s*\*\s*\*[\*\s]*|_\s*_\s*_[_\s]*)$/.test(
        line,
      )
    ) {
      closeCurrentBlock(patches);
      emitCommittedBlock(patches, { id: allocateBlockId(), type: "hr" });
      return;
    }

    const quoteMatch = /^ {0,3}>[ \t]?(.*)$/.exec(line);
    if (quoteMatch) {
      discardTrailingScanner();
      if (activeBlock?.kind !== "blockquote") {
        commitActiveBlock(patches);
        activeBlock = {
          kind: "blockquote",
          id: allocateBlockId(),
          scanner: createScanner(),
          hasLines: false,
        };
      }
      if (activeBlock.hasLines) activeBlock.scanner.feed("\n", false);
      activeBlock.scanner.feed(quoteMatch[1] ?? "", isEof);
      activeBlock.hasLines = true;
      emitUpsertActiveBlock(patches);
      return;
    }

    const listMatch = /^ {0,3}([-+*]|(\d{1,9})[.)])[ \t]+(.*)$/.exec(line);
    if (listMatch) {
      discardTrailingScanner();
      const ordered = Boolean(listMatch[2]);
      const start = listMatch[2] ? Number(listMatch[2]) : 1;
      if (activeBlock?.kind === "list" && activeBlock.ordered === ordered) {
        activeBlock.scanner.feed("", true);
        activeBlock.committedItems.push({
          inlines: activeBlock.scanner.snapshot(),
        });
        activeBlock.scanner = createScanner();
      } else {
        commitActiveBlock(patches);
        activeBlock = {
          kind: "list",
          id: allocateBlockId(),
          ordered,
          start,
          committedItems: [],
          scanner: createScanner(),
        };
      }
      activeBlock.scanner.feed(listMatch[3] ?? "", isEof);
      emitUpsertActiveBlock(patches);
      return;
    }

    if (activeBlock?.kind !== "paragraph") {
      const canAdoptTrailing =
        trailingLineScanner !== null && trailingHeadingLevel === 0;
      const scanner = canAdoptTrailing ? trailingLineScanner! : createScanner();
      const alreadyFed = canAdoptTrailing ? trailingFedLength : 0;
      if (canAdoptTrailing) {
        trailingLineScanner = null;
        trailingFedLength = 0;
      } else {
        discardTrailingScanner();
      }
      commitActiveBlock(patches);
      scanner.feed(line.slice(alreadyFed), isEof);
      activeBlock = {
        kind: "paragraph",
        id: allocateBlockId(),
        lineCount: 1,
        firstLine: line,
        scanner,
      };
    } else {
      discardTrailingScanner();
      activeBlock.scanner.feed("\n", false);
      activeBlock.scanner.feed(line, isEof);
      activeBlock.lineCount += 1;
      activeBlock.firstLine = null;
    }

    emitUpsertActiveBlock(patches);
  };

  const append = (delta: string): MarkdownPatch[] => {
    if (!delta) return [];
    const patches: MarkdownPatch[] = [];
    let normalized = "";
    for (let i = 0; i < delta.length; i += 1) {
      const ch = delta[i]!;
      if (pendingCarriageReturn) {
        pendingCarriageReturn = false;
        normalized += "\n";
        if (ch === "\n") continue;
      }
      if (ch === "\r") pendingCarriageReturn = true;
      else normalized += ch;
    }
    if (!normalized) return patches;

    let cursor = 0;
    while (cursor < normalized.length) {
      if (activeBlock?.kind === "code") {
        const newlineIndex = normalized.indexOf("\n", cursor);
        if (newlineIndex === -1) {
          feedCodePartial(activeBlock, normalized.slice(cursor), patches);
          return patches;
        }
        const segment = normalized.slice(cursor, newlineIndex);
        cursor = newlineIndex + 1;
        completeCodeLine(activeBlock, segment, patches);
        continue;
      }

      const newlineIndex = normalized.indexOf("\n", cursor);
      if (newlineIndex === -1) {
        const tail = normalized.slice(cursor);
        lineBuffer += tail;
        if (activeBlock?.kind === "table") {
          feedPendingTableRow(activeBlock, tail);
          const cells = collectPendingTableCells(activeBlock, false);
          if (cells) {
            patches.push({
              op: "set-table-pending-row",
              blockId: activeBlock.id,
              cells,
            });
          }
        } else {
          const preview = buildPreviewBlock();
          if (preview) patches.push({ op: "upsert-block", block: preview });
        }
        break;
      }

      const slice = normalized.slice(cursor, newlineIndex);
      const completeLine = lineBuffer + slice;
      lineBuffer = "";
      cursor = newlineIndex + 1;
      processCompleteLine(completeLine, patches, false, slice);
    }
    return patches;
  };

  return {
    get committedBlocks() {
      return committedBlocks;
    },
    append,
    finish() {
      const patches = pendingCarriageReturn ? append("\n") : [];

      if (activeBlock?.kind === "code") {
        const codeState = activeBlock;
        if (codeState.partialLine) {
          if (
            isFenceCloser(
              codeState.partialLine,
              codeState.fenceChar,
              codeState.fenceLength,
            )
          ) {
            codeState.partialLine = "";
            emitCommittedBlock(patches, materializeActiveBlock(true)!);
            return patches;
          }
          codeState.committedCode += codeState.partialLine;
          patches.push({
            op: "append-code",
            blockId: codeState.id,
            textDelta: codeState.partialLine,
          });
          codeState.partialLine = "";
        }
        emitCommittedBlock(patches, materializeActiveBlock(false)!);
        return patches;
      }

      if (lineBuffer) {
        const trailingLine = lineBuffer;
        lineBuffer = "";
        processCompleteLine(trailingLine, patches, true);
      }
      commitActiveBlock(patches);
      return patches;
    },
    getBlocksSnapshot() {
      const preview = buildPreviewBlock();
      return preview ? [...committedBlocks, preview] : [...committedBlocks];
    },
    reset() {
      nextBlockSeq = 1;
      committedBlocks = [];
      activeBlock = null;
      lineBuffer = "";
      trailingLineScanner = null;
      trailingFedLength = 0;
      trailingHeadingLevel = 0;
      pendingCarriageReturn = false;
    },
  };
}

export const StreamingMarkdownBuffer = function (
  this: unknown,
  options?: StreamingMarkdownOptions,
): StreamingMarkdownBuffer {
  return createStreamingMarkdownBuffer(options);
} as unknown as {
  new (options?: StreamingMarkdownOptions): StreamingMarkdownBuffer;
};
