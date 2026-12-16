export const MAX_ANSI_COLUMNS = 4_096;

export type AnsiSemanticSlot =
  | "muted"
  | "danger"
  | "success"
  | "warn"
  | "info"
  | "done"
  | "teal"
  | "primary";

export interface AnsiSpan {
  readonly text: string;
  readonly inverse?: boolean;
  readonly fgSlot?: AnsiSemanticSlot;
  readonly fgColor?: string;
  readonly bgColor?: string;
  readonly bold?: boolean;
  readonly dim?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
  readonly strikethrough?: boolean;
}

export interface AnsiLine {
  readonly id: number;
  readonly spans: readonly AnsiSpan[];
}

export interface AnsiTerminalSnapshot {
  readonly lines: readonly AnsiLine[];
  readonly droppedLines: number;
  readonly revision: number;
}

export interface AnsiTerminalBufferOptions {
  readonly maxLines?: number;
}

export interface AnsiTerminalBuffer {
  readonly maxLines: number;
  readonly lineCount: number;
  readonly droppedLines: number;
  readonly revision: number;
  readonly committedLineCount: number;
  readLines(startIndex: number): readonly AnsiLine[];
  append(delta: string): void;
  replace(text: string): void;
  clear(): void;
  snapshot(): AnsiTerminalSnapshot;
}

type ColorSpec = readonly [slot: AnsiSemanticSlot | "", rgb: string];

interface SgrState {
  fg: ColorSpec | null;
  bg: ColorSpec | null;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  inverse: boolean;
}

type StyleEntry = readonly [key: string, span: Omit<AnsiSpan, "text">];
type Cell = [glyph: string, style: StyleEntry, cont?: 1];

const SLOTS: readonly AnsiSemanticSlot[] = [
  "muted",
  "danger",
  "success",
  "warn",
  "info",
  "done",
  "teal",
  "primary",
];

const BASIC_16: readonly ColorSpec[] = /* @__PURE__ */ (() =>
  "30,41,59|220,38,38|22,163,74|217,119,6|37,99,235|124,58,237|13,148,136|226,232,240|100,116,139|248,113,113|74,222,128|251,191,36|96,165,250|167,139,250|45,212,191|248,250,252"
    .split("|")
    .map((c, idx): ColorSpec => [
      SLOTS[idx & 7]!,
      `rgb(${c.replaceAll(",", ", ")})`,
    ]))();

const CUBE = [0, 95, 135, 175, 215, 255];
const ZERO_WIDTH = /\p{Mark}|\u200d|\ufe0e|\ufe0f/u;
const DOUBLE_WIDTH =
  /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}|\p{Emoji_Presentation}|[\uff01-\uff60\u3000-\u303e]/u;
const PLAIN: StyleEntry = ["", {}];

const createSgrState = (): SgrState => ({
  fg: null,
  bg: null,
  bold: false,
  dim: false,
  italic: false,
  underline: false,
  strikethrough: false,
  inverse: false,
});

function resetSgrState(s: SgrState): void {
  s.fg = s.bg = null;
  s.bold = s.dim = s.italic = s.underline = s.strikethrough = s.inverse = false;
}

function xterm256(n: number): ColorSpec | null {
  if (!Number.isInteger(n) || n < 0 || n > 255) return null;
  if (n < 16) return BASIC_16[n]!;
  if (n >= 232) {
    const v = 8 + (n - 232) * 10;
    return ["", `rgb(${v}, ${v}, ${v})`];
  }
  const c = n - 16;
  return [
    "",
    `rgb(${CUBE[Math.floor(c / 36) % 6]}, ${CUBE[Math.floor(c / 6) % 6]}, ${CUBE[c % 6]})`,
  ];
}

const clampByte = (n: number) =>
  Math.max(0, Math.min(255, Number.isFinite(n) ? Math.trunc(n) : 0));

function applySgr(s: SgrState, raw: string): void {
  if (!raw) return resetSgrState(s);
  const p = raw.split(/[;:]/);
  for (let i = 0; i < p.length; i += 1) {
    const c = p[i] === "" ? 0 : Number(p[i]);
    if (!Number.isFinite(c)) continue;
    if (c === 0) resetSgrState(s);
    else if (c === 1) s.bold = true;
    else if (c === 2) s.dim = true;
    else if (c === 3) s.italic = true;
    else if (c === 4) s.underline = true;
    else if (c === 7) s.inverse = true;
    else if (c === 9) s.strikethrough = true;
    else if (c === 21 || c === 22) s.bold = s.dim = false;
    else if (c === 23) s.italic = false;
    else if (c === 24) s.underline = false;
    else if (c === 27) s.inverse = false;
    else if (c === 29) s.strikethrough = false;
    else if (c >= 30 && c <= 37) s.fg = BASIC_16[c - 30]!;
    else if (c === 39) s.fg = null;
    else if (c >= 40 && c <= 47) s.bg = BASIC_16[c - 40]!;
    else if (c === 49) s.bg = null;
    else if (c >= 90 && c <= 97) s.fg = BASIC_16[c - 82]!;
    else if (c >= 100 && c <= 107) s.bg = BASIC_16[c - 92]!;
    else if (c === 38 || c === 48) {
      const m = Number(p[i + 1]);
      let sp: ColorSpec | null = null;
      if (m === 5 && i + 2 < p.length) {
        sp = xterm256(Number(p[i + 2]));
        i += 2;
      } else if (m === 2 && i + 4 < p.length) {
        sp = [
          "",
          `rgb(${clampByte(Number(p[i + 2]))}, ${clampByte(Number(p[i + 3]))}, ${clampByte(Number(p[i + 4]))})`,
        ];
        i += 4;
      }
      if (sp) {
        if (c === 38) s.fg = sp;
        else s.bg = sp;
      }
    }
  }
}

const STYLE_CACHE = new Map<string, StyleEntry>();
const MAX_STYLE_CACHE = 128;

function resolveStyle(s: SgrState): StyleEntry {
  const fg = s.inverse ? s.bg : s.fg;
  const bg = s.inverse ? s.fg : s.bg;
  if (
    !s.inverse &&
    !fg &&
    !bg &&
    !s.bold &&
    !s.dim &&
    !s.italic &&
    !s.underline &&
    !s.strikethrough
  )
    return PLAIN;
  const useSlot = Boolean(fg?.[0] && !bg && !s.inverse);
  const fgSlot = useSlot ? (fg![0] as AnsiSemanticSlot) : undefined;
  const fgColor = !useSlot ? fg?.[1] : undefined;
  const bgColor = bg?.[1];
  const key = `${fgSlot ?? ""}|${fgColor ?? ""}|${bgColor ?? ""}|${+s.inverse}${+s.bold}${+s.dim}${+s.italic}${+s.underline}${+s.strikethrough}`;
  const hit = STYLE_CACHE.get(key);
  if (hit) return hit;
  const entry: StyleEntry = [
    key,
    {
      ...(s.inverse ? { inverse: true } : {}),
      ...(fgSlot ? { fgSlot } : {}),
      ...(fgColor ? { fgColor } : {}),
      ...(bgColor ? { bgColor } : {}),
      ...(s.bold ? { bold: true } : {}),
      ...(s.dim ? { dim: true } : {}),
      ...(s.italic ? { italic: true } : {}),
      ...(s.underline ? { underline: true } : {}),
      ...(s.strikethrough ? { strikethrough: true } : {}),
    },
  ];
  if (STYLE_CACHE.size >= MAX_STYLE_CACHE) {
    const oldest = STYLE_CACHE.keys().next().value;
    if (oldest !== undefined) STYLE_CACHE.delete(oldest);
  }
  STYLE_CACHE.set(key, entry);
  return entry;
}

function scanEscape(
  s: string,
  at: number,
  partial: boolean,
): readonly [ok: boolean, next: number, fin: string, params: string, csi?: 1] {
  const len = s.length;
  if (at + 1 >= len) return [!partial, len, "", ""];
  const ch = s[at + 1]!;
  if (ch === "[") {
    for (let i = at + 2; i < len; i += 1) {
      const c = s.charCodeAt(i);
      if (c >= 0x40 && c <= 0x7e)
        return [true, i + 1, s[i]!, s.slice(at + 2, i), 1];
      if (c < 0x20 || c > 0x3f) return [true, i, "", ""];
    }
    return [!partial, len, "", ""];
  }
  if (ch === "]") {
    for (let i = at + 2; i < len; i += 1) {
      const c = s.charCodeAt(i);
      if (c === 7) return [true, i + 1, "", ""];
      if (c === 0x1b) {
        if (i + 1 >= len) return [!partial, len, "", ""];
        if (s[i + 1] === "\\") return [true, i + 2, "", ""];
      }
    }
    return [!partial, len, "", ""];
  }
  return [true, Math.min(len, at + 2), ch, ""];
}

function createLineBuffer() {
  let cells: (Cell | undefined)[] = [];
  let cursor = 0;
  let last = -1;

  const clearCell = (col: number) => {
    const ex = cells[col];
    if (!ex) return;
    if (ex[2] && col > 0 && cells[col - 1]) cells[col - 1] = [" ", PLAIN];
    else if (!ex[2] && cells[col + 1]?.[2]) cells[col + 1] = [" ", PLAIN];
  };

  const put = (g: string, w: 1 | 2, st: StyleEntry) => {
    if (cursor >= MAX_ANSI_COLUMNS) return;
    for (let c = cells.length; c < cursor; c += 1) cells[c] = [" ", PLAIN];
    clearCell(cursor);
    cells[cursor] = [g, st];
    last = cursor;
    if (w === 2 && cursor + 1 <= MAX_ANSI_COLUMNS) {
      clearCell(cursor + 1);
      cells[cursor + 1] = ["", st, 1];
    }
    cursor = Math.min(MAX_ANSI_COLUMNS, cursor + w);
  };

  let cachedSpans: readonly AnsiSpan[] | null = null;

  return {
    reset() {
      cells = [];
      cursor = 0;
      last = -1;
      cachedSpans = null;
    },
    feed(seg: string, sgr: SgrState) {
      cachedSpans = null;
      let st = resolveStyle(sgr);
      for (let i = 0; i < seg.length;) {
        const code = seg.charCodeAt(i);
        if (code === 0x1b) {
          const [ok, next, fin, params, csi] = scanEscape(seg, i, false);
          if (!ok) break;
          if (csi) {
            if (fin === "m") {
              applySgr(sgr, params);
              st = resolveStyle(sgr);
            } else if (fin === "K") {
              const m = params === "" ? 0 : Number(params);
              if (m === 0 && cursor < cells.length) {
                clearCell(cursor);
                cells.length = cursor;
              } else if (m === 1) {
                for (
                  let c = 0, e = Math.min(cursor, cells.length - 1);
                  c <= e;
                  c += 1
                ) {
                  clearCell(c);
                  cells[c] = [" ", PLAIN];
                }
              } else if (m === 2) {
                cells.length = 0;
                last = -1;
              }
            } else if (fin === "G") {
              const col1 = params === "" ? 1 : Number(params);
              if (Number.isFinite(col1)) {
                cursor = Math.min(
                  MAX_ANSI_COLUMNS,
                  Math.max(0, Math.trunc(col1) - 1),
                );
              }
            }
          }
          i = next;
        } else if (code === 0x0d) {
          cursor = 0;
          i += 1;
        } else if (code === 0x08) {
          if (cursor > 0) {
            cursor -= 1;
            if (cells[cursor]?.[2] && cursor > 0) cursor -= 1;
          }
          i += 1;
        } else if (code === 0x09) {
          for (let k = 8 - (cursor & 7); k > 0; k -= 1) put(" ", 1, st);
          i += 1;
        } else if (code >= 0x20 && code <= 0x7e) {
          put(seg[i]!, 1, st);
          i += 1;
        } else {
          const cp = seg.codePointAt(i)!;
          const ch = cp > 0xffff ? seg.slice(i, i + 2) : seg[i]!;
          i += ch.length;
          if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || ZERO_WIDTH.test(ch)) {
            if (cp >= 0x20 && last >= 0 && cells[last]) cells[last]![0] += ch;
          } else {
            put(ch, DOUBLE_WIDTH.test(ch) ? 2 : 1, st);
          }
        }
      }
    },
    toSpans(): readonly AnsiSpan[] {
      if (cachedSpans !== null) return cachedSpans;
      const out: AnsiSpan[] = [];
      let runKey: string | null = null;
      let runStyle: StyleEntry = PLAIN;
      let runText = "";
      for (let i = 0; i < cells.length; i += 1) {
        const cell = cells[i];
        if (cell?.[2]) continue;
        const g = cell ? cell[0] : " ";
        const st = cell ? cell[1] : PLAIN;
        if (!g) continue;
        if (runKey !== null && runKey === st[0]) {
          runText += g;
        } else {
          if (runKey !== null) {
            out.push(
              runKey ? { text: runText, ...runStyle[1] } : { text: runText },
            );
          }
          runKey = st[0];
          runStyle = st;
          runText = g;
        }
      }
      if (runKey !== null) {
        out.push(
          runKey ? { text: runText, ...runStyle[1] } : { text: runText },
        );
      }
      cachedSpans = out;
      return out;
    },
  };
}

export function parseAnsiText(text: string): readonly AnsiLine[] {
  if (!text) return [];
  const sgr = createSgrState();
  const line = createLineBuffer();
  const lines: AnsiLine[] = [];
  let id = 1;
  for (let cursor = 0; cursor < text.length;) {
    const nl = text.indexOf("\n", cursor);
    let s = nl === -1 ? text.slice(cursor) : text.slice(cursor, nl);
    if (s.endsWith("\r")) s = s.slice(0, -1);
    if (nl === -1) {
      if (s) {
        line.feed(s, sgr);
        lines.push({ id: id++, spans: line.toSpans() });
      }
      break;
    }
    if (s) line.feed(s, sgr);
    lines.push({ id: id++, spans: line.toSpans() });
    line.reset();
    cursor = nl + 1;
  }
  return lines;
}

const SIMPLE_ANSI_ESCAPE_RE =
  /\u001b(?:\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;
const REQUIRES_CELL_REPLAY_RE = /\r(?!\n)|\u0008|\t|\u001b\[[0-9;?]*[GJK]/;

export function stripAnsi(text: string): string {
  if (!/[\u001b\r\u0008]/.test(text)) return text;
  if (!REQUIRES_CELL_REPLAY_RE.test(text)) {
    return text.replace(SIMPLE_ANSI_ESCAPE_RE, "").replace(/\r\n/g, "\n");
  }
  return parseAnsiText(text)
    .map((l) => l.spans.map((s) => s.text).join(""))
    .join("\n");
}

export function createAnsiTerminalBuffer(
  options: AnsiTerminalBufferOptions = {},
): AnsiTerminalBuffer {
  const maxLines = Math.max(1, options.maxLines ?? 2_000);
  const sgr = createSgrState();
  const active = createLineBuffer();
  let committed: AnsiLine[] = [];
  let head = 0;
  let droppedLines = 0;
  let nextId = 1;
  let revision = 0;
  let pendingEscape = "";
  let skippingOsc = false;
  let oscEndsWithEscape = false;
  let pendingCarriageReturn = false;
  let activeId = nextId++;
  let hasData = false;
  let cached: AnsiTerminalSnapshot | null = null;

  const trim = () => {
    const ex = hasData ? 1 : 0;
    while (committed.length - head + ex > maxLines) {
      committed[head++] = undefined as unknown as AnsiLine;
      droppedLines += 1;
    }
    if (head >= 256 && head * 2 >= committed.length) {
      committed = committed.slice(head);
      head = 0;
    }
  };

  const commit = () => {
    committed.push({ id: activeId, spans: active.toSpans() });
    activeId = nextId++;
    hasData = false;
    active.reset();
    trim();
  };

  const feed = (seg: string) => {
    if (!seg) return;
    hasData = true;
    active.feed(seg, sgr);
    trim();
  };

  const append = (delta: string) => {
    if (!delta) return;
    if (skippingOsc) {
      // OSC payloads (e.g. hyperlink URLs) never occupy terminal cells.
      const continuation = oscEndsWithEscape ? "\u001b" + delta : delta;
      const end = /\u0007|\u001b\\/.exec(continuation);
      if (!end) {
        oscEndsWithEscape = continuation.endsWith("\u001b");
        return;
      }
      delta = continuation.slice(end.index + end[0].length);
      skippingOsc = false;
    }
    let s = pendingEscape ? pendingEscape + delta : delta;
    pendingEscape = "";
    if (pendingCarriageReturn) {
      pendingCarriageReturn = false;
      if (s.startsWith("\n")) {
        commit();
        s = s.slice(1);
      } else feed("\r");
    }
    if (!s) {
      revision += 1;
      cached = null;
      return;
    }
    if (s.includes("\u001b")) {
      let i = s.indexOf("\u001b");
      while (i !== -1 && i < s.length) {
        const [ok, next] = scanEscape(s, i, true);
        if (!ok) {
          if (s[i + 1] === "]") {
            skippingOsc = true;
            oscEndsWithEscape = s.endsWith("\u001b");
          } else {
            pendingEscape = s.slice(i);
          }
          s = s.slice(0, i);
          break;
        }
        i = s.indexOf("\u001b", next);
      }
    }
    if (!s) return;
    for (let cursor = 0; cursor < s.length;) {
      const nl = s.indexOf("\n", cursor);
      if (nl === -1) {
        let tail = s.slice(cursor);
        if (tail.endsWith("\r")) {
          pendingCarriageReturn = true;
          tail = tail.slice(0, -1);
        }
        feed(tail);
        break;
      }
      let sl = s.slice(cursor, nl);
      if (sl.endsWith("\r")) sl = sl.slice(0, -1);
      feed(sl);
      commit();
      cursor = nl + 1;
    }
    revision += 1;
    cached = null;
  };

  const clear = () => {
    resetSgrState(sgr);
    committed = [];
    head = droppedLines = 0;
    pendingEscape = "";
    skippingOsc = oscEndsWithEscape = false;
    pendingCarriageReturn = hasData = false;
    activeId = nextId++;
    active.reset();
    revision += 1;
    cached = null;
  };

  const readLines = (startIndex: number): AnsiLine[] => {
    const lines = committed.slice(head + Math.max(0, startIndex));
    if (hasData && startIndex <= committed.length - head)
      lines.push({ id: activeId, spans: active.toSpans() });
    return lines;
  };

  return {
    maxLines,
    readLines,
    get committedLineCount() {
      return committed.length - head;
    },
    get lineCount() {
      return committed.length - head + (hasData ? 1 : 0);
    },
    get droppedLines() {
      return droppedLines;
    },
    get revision() {
      return revision;
    },
    append,
    replace(text) {
      clear();
      if (text) append(text);
    },
    clear,
    snapshot() {
      if (cached) return cached;
      const lines = readLines(0);
      return (cached = { lines, droppedLines, revision });
    },
  };
}
