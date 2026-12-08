export interface SourcePositionSpan {
  readonly startLine: number;
  readonly startColumn: number;
  readonly endLine: number;
  readonly endColumn: number;
  readonly startOffset: number;
  readonly endOffset: number;
}

export type WikilinkSubpathKind = "none" | "heading" | "block";

export interface ParsedWikilinkTarget {
  readonly raw: string;
  readonly path: string;
  readonly subpathKind: WikilinkSubpathKind;
  readonly subpath: string | null;
}

export interface ScannedWikilink {
  readonly target: string;
  readonly display: string | null;
  readonly parsed: ParsedWikilinkTarget;
  readonly span: SourcePositionSpan;
}

export interface ScannedEmbed {
  readonly target: string;
  readonly path: string;
  readonly parameter: string | null;
  readonly parsed: ParsedWikilinkTarget;
  readonly span: SourcePositionSpan;
}

export interface ScannedBlockId {
  readonly id: string;
  readonly line: number;
  readonly span: SourcePositionSpan;
}

export interface OfmScanResult {
  readonly wikilinks: readonly ScannedWikilink[];
  readonly embeds: readonly ScannedEmbed[];
  readonly tags: readonly string[];
  readonly blockIds: readonly ScannedBlockId[];
}

const VOID_HTML_TAGS = new Set([
  "area",
  "base",
  "basefont",
  "bgsound",
  "br",
  "col",
  "command",
  "embed",
  "frame",
  "hr",
  "img",
  "input",
  "keygen",
  "link",
  "menuitem",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const TAG_MATCH_RE = /^#([\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*)/u;
const TAG_PREV_CHAR_RE = /[\p{L}\p{N}_/-]/u;
const DIGITS_ONLY_RE = /^\d+$/;
const BLOCK_ID_LINE_END_RE = /^\^([\p{L}\p{N}_-]+)[ \t]*(\r?\n)?$/u;
const HTML_TAG_START_RE = /^<\s*(\/)?\s*([A-Za-z][A-Za-z0-9-]*)(?=[\s/>])/;
const IFRAME_CLOSE_RE = /<\/\s*iframe\s*>/iy;
const FENCE_OPENER_RE = /^ {0,3}(`{3,}|~{3,})/;
const INDENTED_CODE_RE = /^(?: {4}|\t)/;
const LIST_ITEM_RE = /^( {0,3})([-+*]|\d{1,9}[.)])([ \t]{1,4})([\s\S]*)$/;

export function parseWikilinkTarget(rawTarget: string): ParsedWikilinkTarget {
  const hashIndex = rawTarget.indexOf("#");
  if (hashIndex === -1) {
    return {
      raw: rawTarget,
      path: rawTarget.trim(),
      subpathKind: "none",
      subpath: null,
    };
  }
  const path = rawTarget.slice(0, hashIndex).trim();
  const fragment = rawTarget.slice(hashIndex + 1);
  if (fragment.startsWith("^")) {
    const block = fragment.slice(1).trim().normalize("NFC");
    return {
      raw: rawTarget,
      path,
      subpathKind: "block",
      subpath: block || null,
    };
  }
  const heading = fragment.trim();
  return {
    raw: rawTarget,
    path,
    subpathKind: "heading",
    subpath: heading || null,
  };
}

interface FenceState {
  character: string;
  length: number;
  quoteDepth: number;
  listIndent: number;
}

interface OpenHtmlTagState {
  name: string;
  closing: boolean;
  quote: string | null;
  lastNonspace: string | null;
  captureIframe: boolean;
}

export function scanWikilinks(markdown: string): OfmScanResult {
  const wikilinks: ScannedWikilink[] = [];
  const embeds: ScannedEmbed[] = [];
  const blockIds: ScannedBlockId[] = [];
  const tagSet = new Set<string>();

  let ofmComment = false;
  let htmlComment = false;
  let fence: FenceState | null = null;
  let inlineCodeDelimiter: string | null = null;
  const rawHtmlStack: string[] = [];
  let htmlTag: OpenHtmlTagState | null = null;
  let iframeBody = false;
  let listQuoteDepth: number | null = null;
  let listIndents: number[] = [];

  const lines = splitPreservingLineEndings(markdown);
  let lineOffset = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const lineNumber = i + 1;
    processLine(line, lineNumber, lineOffset);
    lineOffset += line.length;
  }

  return {
    wikilinks,
    embeds,
    tags: Array.from(tagSet),
    blockIds,
  };

  function isPlainMarkdownState(): boolean {
    return (
      !ofmComment &&
      !htmlComment &&
      inlineCodeDelimiter === null &&
      rawHtmlStack.length === 0 &&
      htmlTag === null &&
      !iframeBody
    );
  }

  function processLine(
    line: string,
    lineNumber: number,
    baseOffset: number,
  ): void {
    if (fence) {
      const content = fencedContainerContent(line, fence);
      if (content === null) {
        fence = null;
        processLine(line, lineNumber, baseOffset);
        return;
      }
      if (isFenceCloser(content, fence)) {
        fence = null;
      }
      return;
    }

    if (isPlainMarkdownState()) {
      const ctx = markdownContext(line);
      const opener = fenceOpener(ctx.content);
      if (opener) {
        fence = {
          character: opener.character,
          length: opener.length,
          quoteDepth: ctx.quoteDepth,
          listIndent: ctx.listIndent,
        };
        return;
      }
      if (isIndentedCodeLine(ctx.content)) {
        return;
      }
    }

    scanLine(line, lineNumber, baseOffset);
  }

  function scanLine(
    line: string,
    lineNumber: number,
    baseOffset: number,
  ): void {
    let cursor = 0;
    let noWikilinkCloser = false;
    while (cursor < line.length) {
      if (iframeBody) {
        cursor = continueIframeBody(line, cursor);
      } else if (htmlTag) {
        cursor = continueHtmlTag(line, cursor);
      } else if (htmlComment) {
        const end = line.indexOf("-->", cursor);
        if (end === -1) return;
        htmlComment = false;
        cursor = end + 3;
      } else if (ofmComment) {
        const end = line.indexOf("%%", cursor);
        if (end === -1) return;
        ofmComment = false;
        cursor = end + 2;
      } else if (inlineCodeDelimiter !== null) {
        if (line[cursor] === "`") {
          const run = backtickRun(line, cursor);
          if (run.length === inlineCodeDelimiter.length) {
            inlineCodeDelimiter = null;
          }
          cursor += run.length;
          continue;
        }
        cursor += 1;
      } else if (line.startsWith("<!--", cursor)) {
        htmlComment = true;
        cursor += 4;
      } else if (line.startsWith("%%", cursor)) {
        ofmComment = true;
        cursor += 2;
      } else if (line[cursor] === "`" && rawHtmlStack.length === 0) {
        const run = backtickRun(line, cursor);
        inlineCodeDelimiter = run;
        cursor += run.length;
      } else if (
        line[cursor] === "\\" &&
        rawHtmlStack.length === 0 &&
        cursor + 1 < line.length
      ) {
        if (line[cursor + 1] === "!" && line.startsWith("[[", cursor + 2)) {
          // Escaped \! before [[ keeps the entire sequence literal in OFM.
          cursor += 3;
        } else {
          cursor += 2;
        }
      } else if (line[cursor] === "<") {
        const tagMatch = HTML_TAG_START_RE.exec(line.slice(cursor));
        if (tagMatch) {
          const closing = Boolean(tagMatch[1]);
          const name = tagMatch[2]!.toLowerCase();
          htmlTag = {
            name,
            closing,
            quote: null,
            lastNonspace: null,
            captureIframe: name === "iframe" && !closing,
          };
          cursor = continueHtmlTag(line, cursor);
        } else {
          cursor += 1;
        }
      } else if (rawHtmlStack.length > 0) {
        cursor += 1;
      } else if (line.startsWith("![[", cursor)) {
        if (noWikilinkCloser) {
          cursor += 3;
          continue;
        }
        const end = line.indexOf("]]", cursor + 3);
        if (end === -1) {
          noWikilinkCloser = true;
          cursor += 3;
          continue;
        }
        const rawInner = line.slice(cursor + 3, end);
        const pipeIdx = rawInner.indexOf("|");
        const targetPart =
          pipeIdx === -1 ? rawInner : rawInner.slice(0, pipeIdx);
        const parameter = pipeIdx === -1 ? null : rawInner.slice(pipeIdx + 1);
        const parsed = parseWikilinkTarget(targetPart);
        embeds.push({
          target: rawInner,
          path: parsed.path,
          parameter,
          parsed,
          span: {
            startLine: lineNumber,
            startColumn: cursor + 1,
            endLine: lineNumber,
            endColumn: end + 2,
            startOffset: baseOffset + cursor,
            endOffset: baseOffset + end + 2,
          },
        });
        cursor = end + 2;
      } else if (line.startsWith("[[", cursor)) {
        if (noWikilinkCloser) {
          cursor += 2;
          continue;
        }
        const end = line.indexOf("]]", cursor + 2);
        if (end === -1) {
          noWikilinkCloser = true;
          cursor += 2;
          continue;
        }
        const inner = line.slice(cursor + 2, end);
        const pipeIdx = inner.indexOf("|");
        const target = pipeIdx === -1 ? inner : inner.slice(0, pipeIdx);
        const display = pipeIdx === -1 ? null : inner.slice(pipeIdx + 1);
        wikilinks.push({
          target,
          display,
          parsed: parseWikilinkTarget(target),
          span: {
            startLine: lineNumber,
            startColumn: cursor + 1,
            endLine: lineNumber,
            endColumn: end + 2,
            startOffset: baseOffset + cursor,
            endOffset: baseOffset + end + 2,
          },
        });
        cursor = end + 2;
      } else if (line[cursor] === "#") {
        if (isTagBoundary(line, cursor)) {
          const match = TAG_MATCH_RE.exec(line.slice(cursor));
          if (match && match[1] && !DIGITS_ONLY_RE.test(match[1])) {
            tagSet.add(match[1].normalize("NFC"));
            cursor += match[0].length;
            continue;
          }
        }
        cursor += 1;
      } else if (line[cursor] === "^" && isBlockIdBoundary(line, cursor)) {
        const match = BLOCK_ID_LINE_END_RE.exec(line.slice(cursor));
        if (match && match[1]) {
          const id = match[1].normalize("NFC");
          const trailingLen = match[2]?.length ?? 0;
          const endCursor = line.length - trailingLen;
          blockIds.push({
            id,
            line: lineNumber,
            span: {
              startLine: lineNumber,
              startColumn: cursor + 1,
              endLine: lineNumber,
              endColumn: endCursor,
              startOffset: baseOffset + cursor,
              endOffset: baseOffset + endCursor,
            },
          });
          cursor = line.length;
        } else {
          cursor += 1;
        }
      } else {
        cursor += 1;
      }
    }
  }

  function continueHtmlTag(line: string, startCursor: number): number {
    let cursor = startCursor;
    while (cursor < line.length && htmlTag) {
      const ch = line[cursor]!;
      if (htmlTag.quote !== null) {
        if (ch === htmlTag.quote) {
          htmlTag.quote = null;
        }
      } else if (ch === '"' || ch === "'") {
        htmlTag.quote = ch;
      } else if (ch === ">") {
        const tag = htmlTag;
        const selfClosing = tag.lastNonspace === "/";
        htmlTag = null;
        if (tag.closing) {
          const matchIdx = rawHtmlStack.lastIndexOf(tag.name);
          if (matchIdx !== -1) {
            rawHtmlStack.splice(matchIdx);
          }
        } else if (tag.captureIframe) {
          if (!selfClosing) {
            iframeBody = true;
          }
        } else if (!selfClosing && !VOID_HTML_TAGS.has(tag.name)) {
          rawHtmlStack.push(tag.name);
        }
        return cursor + 1;
      } else if (!/\s/.test(ch)) {
        htmlTag.lastNonspace = ch;
      }
      cursor += 1;
    }
    return cursor;
  }

  function continueIframeBody(line: string, cursor: number): number {
    const rest = line.slice(cursor);
    const closeMatch = /<\/\s*iframe\s*>/i.exec(rest);
    if (!closeMatch || closeMatch.index === undefined) {
      return line.length;
    }
    IFRAME_CLOSE_RE.lastIndex = 0;
    iframeBody = false;
    return cursor + closeMatch.index + closeMatch[0].length;
  }

  function markdownContext(line: string): {
    content: string;
    quoteDepth: number;
    listIndent: number;
  } {
    const [content, quoteDepth] = stripBlockquotePrefixes(line);
    if (listQuoteDepth !== quoteDepth) {
      listQuoteDepth = quoteDepth;
      listIndents = [];
    }
    if (content.trim().length > 0) {
      const leadingCols = indentationColumns(content);
      while (
        listIndents.length > 0 &&
        (listIndents[listIndents.length - 1] ?? 0) > leadingCols
      ) {
        listIndents.pop();
      }
    }
    let baseline = listIndents[listIndents.length - 1] ?? 0;
    let [effective] = removeIndentation(content, baseline);
    const item = listItemContext(effective);
    if (item) {
      const itemIndent = baseline + item.contentIndent;
      listIndents.push(itemIndent);
      effective = item.content;
      baseline = itemIndent;
    }
    return { content: effective, quoteDepth, listIndent: baseline };
  }
}

function splitPreservingLineEndings(text: string): string[] {
  if (text.length === 0) return [];
  const lines: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") {
      lines.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) {
    lines.push(text.slice(start));
  }
  return lines;
}

function fenceOpener(
  content: string,
): { character: string; length: number } | null {
  const match = FENCE_OPENER_RE.exec(content);
  if (!match || !match[1]) return null;
  return { character: match[1][0]!, length: match[1].length };
}

function isFenceCloser(content: string, fence: FenceState): boolean {
  const escaped = fence.character === "`" ? "`" : "~";
  const re = new RegExp(`^ {0,3}(${escaped}+)[ \\t]*(?:\\r?\\n)?$`);
  const match = re.exec(content);
  return Boolean(match && match[1] && match[1].length >= fence.length);
}

function isIndentedCodeLine(content: string): boolean {
  return INDENTED_CODE_RE.test(content) && content.trim().length > 0;
}

function fencedContainerContent(
  line: string,
  fence: FenceState,
): string | null {
  const [content, quoteDepth] = stripBlockquotePrefixes(line);
  if (content.trim().length === 0) return content;
  if (quoteDepth !== fence.quoteDepth) return null;
  const [normalized, satisfied] = removeIndentation(content, fence.listIndent);
  return satisfied ? normalized : null;
}

function stripBlockquotePrefixes(line: string): [string, number] {
  let cursor = 0;
  let depth = 0;
  while (cursor < line.length) {
    const start = cursor;
    let spaces = 0;
    while (spaces < 3 && line[cursor] === " ") {
      spaces += 1;
      cursor += 1;
    }
    if (line[cursor] !== ">") {
      cursor = start;
      break;
    }
    depth += 1;
    cursor += 1;
    if (line[cursor] === " " || line[cursor] === "\t") {
      cursor += 1;
    }
  }
  return [line.slice(cursor), depth];
}

function listItemContext(
  content: string,
): { content: string; contentIndent: number } | null {
  const ending = lineEnding(content);
  const body =
    ending.length === 0
      ? content
      : content.slice(0, content.length - ending.length);
  const match = LIST_ITEM_RE.exec(body);
  if (!match) return null;
  let contentIndent = indentationColumns(match[1]!) + match[2]!.length;
  for (const ch of match[3]!) {
    contentIndent += ch === "\t" ? 4 - (contentIndent % 4) : 1;
  }
  return {
    content: `${match[4]!}${ending}`,
    contentIndent,
  };
}

function indentationColumns(content: string): number {
  let cols = 0;
  for (const ch of content) {
    if (ch === " ") cols += 1;
    else if (ch === "\t") cols += 4 - (cols % 4);
    else break;
  }
  return cols;
}

function removeIndentation(
  content: string,
  columns: number,
): [string, boolean] {
  if (columns === 0) return [content, true];
  let consumed = 0;
  let cursor = 0;
  while (cursor < content.length && consumed < columns) {
    const ch = content[cursor]!;
    if (ch === " ") {
      consumed += 1;
    } else if (ch === "\t") {
      consumed += 4 - (consumed % 4);
    } else {
      return [content, false];
    }
    cursor += 1;
  }
  if (consumed < columns) return [content, false];
  return [`${" ".repeat(consumed - columns)}${content.slice(cursor)}`, true];
}

function backtickRun(line: string, cursor: number): string {
  let end = cursor;
  while (end < line.length && line[end] === "`") {
    end += 1;
  }
  return line.slice(cursor, end);
}

function isTagBoundary(line: string, cursor: number): boolean {
  if (cursor === 0) return true;
  return !TAG_PREV_CHAR_RE.test(line[cursor - 1]!);
}

function isBlockIdBoundary(line: string, cursor: number): boolean {
  if (cursor === 0) return true;
  return /\s/.test(line[cursor - 1]!);
}

function lineEnding(line: string): string {
  if (line.endsWith("\r\n")) return "\r\n";
  if (line.endsWith("\n")) return "\n";
  return "";
}
