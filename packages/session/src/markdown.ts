import { sliceSurrogatePrefix } from "./buffer.js";

export const MAX_INLINE_OPEN_UNITS = 2_048;

export type MarkdownTableAlign = "left" | "center" | "right" | null;

export type MarkdownInlineToken =
  | { readonly type: "file-link"; readonly label: string; readonly uri: string }
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "code"; readonly text: string }
  | {
      readonly type: "math-inline";
      readonly tex: string;
      readonly display?: boolean;
    }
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
      readonly type: "math-block";
      readonly tex: string;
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
  enableFileLinks?: boolean;
  enableMath?: boolean;
  isWorkspacePath?: (candidate: string) => boolean;
  idPrefix?: string;
}

export interface InlineMarkdownOptions {
  readonly enableWikilinks?: boolean;
  readonly enableFileLinks?: boolean;
  readonly enableMath?: boolean;
  readonly isWorkspacePath?: (candidate: string) => boolean;
}

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/;
const ESC_D = "\uE000";
const URL_RE =
  /https?:\/\/[^\s<>"'`\u3000-\u303f\uff00-\uffef\u4e00-\u9fff\u3400-\u4dbf]+/g;

const unesc = (t: string) => (t.includes(ESC_D) ? t.replaceAll(ESC_D, "$") : t);

function addTxt(list: MarkdownInlineToken[], text: string): void {
  if (!text) return;
  const n = list.length - 1;
  const last = list[n];
  if (last?.type === "text") list[n] = { type: "text", text: last.text + text };
  else list.push({ type: "text", text });
}

function splitUrls(s: string, out: MarkdownInlineToken[]): void {
  if (!s) return;
  if (!s.includes("http://") && !s.includes("https://")) return addTxt(out, s);
  URL_RE.lastIndex = 0;
  let last = 0;
  for (let m: RegExpExecArray | null; (m = URL_RE.exec(s));) {
    if (m.index > last) addTxt(out, s.slice(last, m.index));
    const raw = m[0];
    let balance = 0;
    for (let i = 0; i < raw.length; i += 1) {
      const code = raw.charCodeAt(i);
      if (code === 40) balance += 1;
      else if (code === 41) balance -= 1;
    }
    let end = raw.length;
    while (end > 0) {
      const ch = raw[end - 1]!;
      if (/[.,;:!?\]}]/.test(ch)) {
        end -= 1;
        continue;
      }
      if (ch === ")" && balance < 0) {
        end -= 1;
        balance += 1;
        continue;
      }
      break;
    }
    const url = end === raw.length ? raw : raw.slice(0, end);
    if (url.length > 8) {
      out.push({ type: "link", label: url, href: url });
      if (end < raw.length) addTxt(out, raw.slice(end));
    } else addTxt(out, raw);
    last = m.index + raw.length;
  }
  if (last < s.length) addTxt(out, s.slice(last));
}

type TextEnricher = (raw: string, out: MarkdownInlineToken[]) => void;

const basicEnrich: TextEnricher = (raw, out) => {
  if (raw) splitUrls(unesc(raw), out);
};

const mathEnrich: TextEnricher = (raw, out) => {
  if (!raw) return;
  const len = raw.length;
  for (let cur = 0; cur < len;) {
    const c0 = raw[cur]!;
    const c1 = raw[cur + 1];
    if (
      (c0 === "\\" && (c1 === "(" || c1 === "[")) ||
      (c0 === "$" && c1 === "$")
    ) {
      const disp = c1 === "[" || c0 === "$";
      const close = c0 === "$" ? "$$" : disp ? "\\]" : "\\)";
      const end = raw.indexOf(close, cur + 2);
      const tex = end !== -1 ? unesc(raw.slice(cur + 2, end)).trim() : "";
      if (tex) {
        out.push({
          type: "math-inline",
          tex,
          ...(disp ? { display: true } : {}),
        });
        cur = end + 2;
        continue;
      }
    } else if (
      c0 === "$" &&
      !/[0-9A-Za-z$]/.test(cur > 0 ? raw[cur - 1]! : "") &&
      c1 &&
      !/[ \t\n]/.test(c1)
    ) {
      const end = raw.indexOf("$", cur + 1);
      if (
        end !== -1 &&
        raw[end + 1] !== "$" &&
        !raw.slice(cur + 1, end).includes("\n") &&
        !/[ \t]/.test(raw[end - 1]!) &&
        !/[0-9A-Za-z_$]/.test(raw[end + 1] ?? "")
      ) {
        const tex = unesc(raw.slice(cur + 1, end));
        if (tex && !/^[0-9][0-9,.]*$/.test(tex)) {
          out.push({ type: "math-inline", tex });
          cur = end + 1;
          continue;
        }
      }
    }
    let nx = len;
    const nd = raw.indexOf("$", cur + 1);
    if (nd !== -1 && nd < nx) nx = nd;
    for (
      let ns = raw.indexOf("\\", cur + 1);
      ns !== -1 && ns < nx;
      ns = raw.indexOf("\\", ns + 1)
    ) {
      if (raw[ns + 1] === "(" || raw[ns + 1] === "[") {
        nx = ns;
        break;
      }
    }
    splitUrls(unesc(raw.slice(cur, nx)), out);
    cur = nx;
  }
};

function postProcess(
  tokens: readonly MarkdownInlineToken[],
  allowMath: boolean,
  enrichText: TextEnricher,
): readonly MarkdownInlineToken[] {
  let out: MarkdownInlineToken[] | null = null;
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i]!;
    if (t.type === "text") {
      if (
        t.text.includes(ESC_D) ||
        t.text.includes("http://") ||
        t.text.includes("https://") ||
        (allowMath &&
          (t.text.includes("$") ||
            t.text.includes("\\(") ||
            t.text.includes("\\[")))
      ) {
        out ??= tokens.slice(0, i);
        enrichText(t.text, out);
        continue;
      }
    } else if (t.type === "strong" || t.type === "em" || t.type === "del") {
      const ch = postProcess(t.children, allowMath, enrichText);
      if (ch !== t.children) {
        out ??= tokens.slice(0, i);
        out.push({ type: t.type, children: ch });
        continue;
      }
    }
    if (out) out.push(t);
  }
  return out ?? tokens;
}

function plainOf(tokens: readonly MarkdownInlineToken[]): string {
  let s = "";
  for (const t of tokens) {
    s +=
      t.type === "text" || t.type === "code"
        ? unesc(t.text)
        : t.type === "math-inline"
          ? t.tex
          : t.type === "link" || t.type === "file-link"
            ? t.label
            : t.type === "wikilink"
              ? (t.display ?? t.target)
              : t.type === "br"
                ? "\n"
                : plainOf(t.children);
  }
  return s;
}

type FrameKind = "strong" | "em" | "del" | "link" | "wiki";
interface Frame {
  k: FrameKind;
  m: string;
  at: number;
  t: MarkdownInlineToken[];
}

interface InlineScanner {
  feed(chunk: string, fin: boolean): void;
  snap(): readonly MarkdownInlineToken[];
  snapLazy(): () => readonly MarkdownInlineToken[];
}

function createInlineScanner(
  wikilinks: boolean,
  fileLinks: boolean,
  math: boolean,
  enrichText: TextEnricher,
  isWorkspacePath?: (c: string) => boolean,
): InlineScanner {
  let committed: MarkdownInlineToken[] = [];
  let trail = "";
  const frames: Frame[] = [];
  let ticks = 0;
  let codeAt = 0;
  let codeText = "";
  let pendingLink: { label: string; at: number; url: string } | null = null;
  let boundaryChunk = "";
  let off = 0;

  const flush = () => {
    if (trail) {
      addTxt(committed, trail);
      trail = "";
    }
  };
  const appendText = (s: string) => {
    if (!s) return;
    if (frames.length) addTxt(frames[frames.length - 1]!.t, s);
    else trail += s;
  };
  const appendToken = (tok: MarkdownInlineToken) => {
    if (tok.type === "text") return appendText(tok.text);
    if (frames.length) frames[frames.length - 1]!.t.push(tok);
    else {
      flush();
      committed.push(tok);
    }
  };
  const merge = (
    dst: MarkdownInlineToken[],
    src: readonly MarkdownInlineToken[],
  ) => {
    for (const x of src) x.type === "text" ? addTxt(dst, x.text) : dst.push(x);
  };
  const findFrame = (k: FrameKind) => {
    for (let i = frames.length - 1; i >= 0; i -= 1)
      if (frames[i]!.k === k) return i;
    return -1;
  };
  const popTo = (idx: number): Frame => {
    while (frames.length - 1 > idx) {
      const f = frames.pop()!;
      appendText(f.m);
      for (const x of f.t) appendToken(x);
    }
    return frames.pop()!;
  };
  const flatAt = (idx: number) => {
    const f = frames.splice(idx, 1)[0];
    if (!f) return;
    if (idx > 0) {
      const p = frames[idx - 1]!.t;
      addTxt(p, f.m);
      merge(p, f.t);
    } else {
      trail += f.m;
      for (const x of f.t) {
        if (x.type === "text") trail += x.text;
        else {
          flush();
          committed.push(x);
        }
      }
    }
  };
  const dropCode = () => {
    const s = "`".repeat(ticks) + codeText;
    ticks = 0;
    codeText = "";
    appendText(s);
  };

  return {
    feed(chunk, fin) {
      if (!chunk && !fin) return;
      const s = boundaryChunk + chunk;
      boundaryChunk = "";
      const len = s.length;
      let i = 0;
      const adv = (n: number, win = true) => {
        off += n;
        i += n;
        if (win) {
          if (ticks > 0 && off - codeAt > MAX_INLINE_OPEN_UNITS) dropCode();
          while (frames.length && off - frames[0]!.at > MAX_INLINE_OPEN_UNITS)
            flatAt(0);
        }
      };
      const runOf = (ch: string) => {
        let e = i;
        while (e < len && s[e] === ch) e += 1;
        if (e === len && !fin) {
          boundaryChunk = s.slice(i);
          return 0;
        }
        return e - i;
      };

      while (i < len) {
        const ch = s[i]!;
        if (pendingLink) {
          if (ch === ")") {
            const { label, url } = pendingLink;
            pendingLink = null;
            adv(1, false);
            const u = unesc(url).trim();
            const sm = /^([a-z][a-z0-9+.-]*):/i.exec(u);
            if (!u) appendText(`[${label}](${url})`);
            else if (fileLinks && /^file:/i.test(u))
              appendToken({ type: "file-link", label: label, uri: u });
            else if (sm)
              /^(?:https?|mailto)$/i.test(sm[1]!)
                ? appendToken({ type: "link", label: label, href: u })
                : appendText(`[${label}](${url})`);
            else if (!u.startsWith("#") && fileLinks && isWorkspacePath?.(u))
              appendToken({ type: "file-link", label: label, uri: u });
            else appendToken({ type: "link", label: label, href: u });
            continue;
          }
          if (
            (ch === " " || ch === "\t") &&
            !pendingLink.url.trim() &&
            off - pendingLink.at < MAX_INLINE_OPEN_UNITS
          ) {
            pendingLink.url += ch;
            adv(1, false);
            continue;
          }
          if (
            ch === "\n" ||
            ch === " " ||
            ch === "\t" ||
            off - pendingLink.at >= MAX_INLINE_OPEN_UNITS
          ) {
            appendText(`[${pendingLink.label}](${pendingLink.url}`);
            pendingLink = null;
            continue;
          }
          pendingLink.url += ch;
          adv(1, false);
          continue;
        }

        if (ticks > 0) {
          if (ch === "`") {
            const r = runOf("`");
            if (!r) break;
            if (r === ticks) {
              const norm =
                codeText.length >= 2 &&
                codeText.startsWith(" ") &&
                codeText.endsWith(" ") &&
                codeText.trim()
                  ? codeText.slice(1, -1)
                  : codeText;
              ticks = 0;
              codeText = "";
              adv(r, false);
              appendToken({ type: "code", text: norm });
            } else {
              codeText += s.slice(i, i + r);
              adv(r);
            }
          } else {
            codeText += ch;
            adv(1);
          }
          continue;
        }

        const top = frames[frames.length - 1];
        if (top?.k === "wiki") {
          if (ch === "]") {
            if (i + 1 >= len && !fin) {
              boundaryChunk = "]";
              break;
            }
            if (s[i + 1] === "]") {
              frames.pop();
              const inner = plainOf(top.t);
              const p = inner.indexOf("|");
              const target = p === -1 ? inner : inner.slice(0, p);
              adv(2, false);
              target.trim()
                ? appendToken({
                    type: "wikilink",
                    target,
                    display: p === -1 ? null : inner.slice(p + 1),
                  })
                : appendText(`[[${inner}]]`);
              continue;
            }
          }
          if (ch === "\n") {
            flatAt(frames.length - 1);
            continue;
          }
          addTxt(top.t, ch);
          adv(1);
          continue;
        }

        if (ch === "\\") {
          if (i + 1 >= len && !fin) {
            boundaryChunk = "\\";
            break;
          }
          if (i + 1 < len) {
            const nx = s[i + 1]!;
            appendText(
              nx === "$"
                ? ESC_D
                : math && "()[]".includes(nx)
                  ? `\\${nx}`
                  : /^[\\`*_{}[\]()#+\-.!|~<>]$/.test(nx)
                    ? nx
                    : `\\${nx}`,
            );
            adv(2);
          } else {
            appendText("\\");
            adv(1, false);
          }
          continue;
        }

        if (ch === "`") {
          const r = runOf("`");
          if (!r) break;
          ticks = r;
          codeAt = off;
          codeText = "";
          adv(r, false);
          continue;
        }

        if (ch === "*" || ch === "~") {
          const r = runOf(ch);
          if (!r) break;
          const k: FrameKind | null =
            ch === "*"
              ? r === 2
                ? "strong"
                : r === 1
                  ? "em"
                  : null
              : r === 2
                ? "del"
                : null;
          if (k) {
            const idx = findFrame(k);
            if (idx !== -1) {
              const f = popTo(idx);
              !f.t.length
                ? appendText(f.m + f.m)
                : appendToken({ type: k, children: f.t });
            } else frames.push({ k, m: ch.repeat(r), at: off, t: [] });
          } else appendText(s.slice(i, i + r));
          adv(r);
          continue;
        }

        if (ch === "[") {
          if (i + 1 >= len && !fin) {
            boundaryChunk = "[";
            break;
          }
          const ex = frames.findIndex((f) => f.k === "link");
          if (ex !== -1) flatAt(ex);
          if (wikilinks && s[i + 1] === "[") {
            frames.push({ k: "wiki", m: "[[", at: off, t: [] });
            adv(2);
          } else {
            frames.push({ k: "link", m: "[", at: off, t: [] });
            adv(1);
          }
          continue;
        }

        if (ch === "]") {
          const idx = findFrame("link");
          if (idx !== -1) {
            if (i + 1 >= len && !fin) {
              boundaryChunk = "]";
              break;
            }
            const f = popTo(idx);
            if (s[i + 1] === "(") {
              pendingLink = { label: plainOf(f.t), at: f.at, url: "" };
              adv(2, false);
            } else {
              appendText("[");
              for (const x of f.t) appendToken(x);
              appendText("]");
              adv(1, false);
            }
            continue;
          }
        }

        ch === "\n" ? appendToken({ type: "br" }) : appendText(ch);
        adv(1);
      }

      if (fin) {
        if (ticks > 0) dropCode();
        if (pendingLink) {
          appendText(`[${pendingLink.label}](${pendingLink.url}`);
          pendingLink = null;
        }
        if (boundaryChunk) {
          appendText(boundaryChunk);
          boundaryChunk = "";
        }
        while (frames.length) flatAt(0);
        flush();
        committed = [...postProcess(committed, math, enrichText)];
      } else if (trail && !trail.includes(ESC_D)) {
        flush();
      }
    },
    snap() {
      if (!trail && !frames.length && !ticks && !pendingLink && !boundaryChunk)
        return committed;
      const tail = buildTail();
      return committed.length ? [...committed, ...tail] : tail;
    },
    snapLazy() {
      const baseRef = committed;
      const prefixLen = baseRef.length;
      const lastTok = prefixLen > 0 ? baseRef[prefixLen - 1]! : undefined;
      const hasTail = Boolean(
        trail || frames.length || ticks || pendingLink || boundaryChunk,
      );
      const tail = hasTail ? buildTail() : null;
      let cached: readonly MarkdownInlineToken[] | null = null;
      return () => {
        if (cached !== null) return cached;
        if (!tail || tail.length === 0) {
          if (prefixLen === 0) {
            cached = [];
          } else {
            const out = baseRef.slice(0, prefixLen - 1);
            out.push(lastTok!);
            cached = out;
          }
          return cached;
        }
        if (prefixLen === 0) {
          cached = tail;
          return cached;
        }
        const out = baseRef.slice(0, prefixLen - 1);
        out.push(lastTok!, ...tail);
        cached = out;
        return cached;
      };
    },
  };

  function buildTail(): MarkdownInlineToken[] {
    const tail: MarkdownInlineToken[] = [];
    if (trail) addTxt(tail, trail);
    for (const f of frames) {
      addTxt(tail, f.m);
      merge(tail, f.t);
    }
    if (ticks > 0) addTxt(tail, "`".repeat(ticks) + codeText);
    if (pendingLink) addTxt(tail, `[${pendingLink.label}](${pendingLink.url}`);
    if (boundaryChunk) addTxt(tail, boundaryChunk);
    for (let k = 0; k < tail.length; k += 1) {
      const t = tail[k]!;
      if (t.type === "text" && t.text.includes(ESC_D))
        tail[k] = { type: "text", text: unesc(t.text) };
    }
    return tail;
  }
}

export function tokenizeInlineMarkdown(
  text: string,
  options: InlineMarkdownOptions = {},
): readonly MarkdownInlineToken[] {
  const math = options.enableMath ?? true;
  const s = createInlineScanner(
    options.enableWikilinks ?? false,
    options.enableFileLinks ?? false,
    math,
    math ? mathEnrich : basicEnrich,
    options.isWorkspacePath,
  );
  s.feed(text, true);
  return s.snap();
}

function trimTokens(
  toks: readonly MarkdownInlineToken[],
): readonly MarkdownInlineToken[] {
  if (!toks.length) return toks;
  const c = [...toks];
  if (c[0]?.type === "text") {
    const s = c[0].text.replace(/^[ \t]+/, "");
    s ? (c[0] = { type: "text", text: s }) : c.shift();
  }
  const n = c.length - 1;
  if (n >= 0 && c[n]!.type === "text") {
    const s = c[n]!.text.replace(/[ \t]+$/, "");
    s ? (c[n] = { type: "text", text: s }) : c.pop();
  }
  return c;
}

function splitPipes(line: string): string[] {
  let t = line.trim();
  if (t.startsWith("|")) t = t.slice(1);
  if (t.endsWith("|") && !t.endsWith("\\|")) t = t.slice(0, -1);
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < t.length; i += 1) {
    if (t[i] === "\\" && t[i + 1] === "|") {
      cur += "|";
      i += 1;
    } else if (t[i] === "|") {
      out.push(cur);
      cur = "";
    } else cur += t[i]!;
  }
  out.push(cur);
  return out;
}

interface PendingRow {
  st: boolean;
  pipe: boolean;
  esc: boolean;
  has: boolean;
  cells: (readonly MarkdownInlineToken[])[];
  scanner: InlineScanner;
}

type ActiveBlock =
  | {
      k: "paragraph";
      id: string;
      n: number;
      first: string | null;
      scanner: InlineScanner;
    }
  | {
      k: "code";
      id: string;
      ch: "`" | "~";
      len: number;
      lang: string;
      code: string;
      part: string;
      possibleClosingFence: boolean;
    }
  | {
      k: "math-block";
      id: string;
      close: "$$" | "\\]";
      tex: string;
      hasLine: boolean;
    }
  | { k: "blockquote"; id: string; scanner: InlineScanner; has: boolean }
  | {
      k: "list";
      id: string;
      ordered: boolean;
      start: number;
      items: { readonly inlines: readonly MarkdownInlineToken[] }[];
      scanner: InlineScanner;
    }
  | {
      k: "table";
      id: string;
      aligns: readonly MarkdownTableAlign[];
      headers: readonly (readonly MarkdownInlineToken[])[];
      rows: (readonly MarkdownInlineToken[])[][];
      pendingRow: PendingRow | null;
    };

export interface StreamingMarkdownBuffer {
  readonly committedBlocks: readonly MarkdownBlock[];
  append(delta: string): MarkdownPatch[];
  finish(): MarkdownPatch[];
  getBlocksSnapshot(): readonly MarkdownBlock[];
  reset(): void;
}

type MathLineMatch =
  | { readonly kind: "closed"; readonly tex: string }
  | { readonly kind: "open"; readonly close: "$$" | "\\]" };

function matchMathBlockLine(line: string): MathLineMatch | null {
  const sm = /^ {0,3}(?:\$\$(.+?)\$\$|\\\[(.+?)\\\])[ \t]*$/.exec(line);
  const tex = (sm?.[1] ?? sm?.[2])?.trim();
  if (tex) return { kind: "closed", tex };
  const om = /^ {0,3}(\$\$|\\\[)[ \t]*$/.exec(line);
  return om ? { kind: "open", close: om[1] === "$$" ? "$$" : "\\]" } : null;
}

function buildStreamingMarkdownBuffer(
  options: StreamingMarkdownOptions,
  math: boolean,
  enrichText: TextEnricher,
  matchMath?: (line: string) => MathLineMatch | null,
): StreamingMarkdownBuffer {
  const wikilinks = options.enableWikilinks ?? false;
  const fileLinks = options.enableFileLinks ?? false;
  const isWorkspacePath = options.isWorkspacePath;
  const pref = options.idPrefix ?? "md";

  let seq = 1;
  let committed: MarkdownBlock[] = [];
  let cachedCommitted: readonly MarkdownBlock[] | null = null;
  let active: ActiveBlock | null = null;
  let lineBuf = "";
  let trailingScanner: InlineScanner | null = null;
  let trailingConsumed = 0;
  let trailingHeadingLevel: 0 | 1 | 2 | 3 | 4 | 5 | 6 = 0;
  let pendingCarriageReturn = false;

  const nextId = () => `${pref}-${seq++}`;
  const makeInlineScanner = () =>
    createInlineScanner(
      wikilinks,
      fileLinks,
      math,
      enrichText,
      isWorkspacePath,
    );
  const tokenizeInlines = (text: string) => {
    const scanner = makeInlineScanner();
    scanner.feed(text, true);
    return scanner.snap();
  };
  const dropTr = () => {
    trailingScanner = null;
    trailingConsumed = trailingHeadingLevel = 0;
  };

  const feedRow = (tb: Extract<ActiveBlock, { k: "table" }>, chunk: string) => {
    const p = (tb.pendingRow ??= {
      st: false,
      pipe: false,
      esc: false,
      has: false,
      cells: [],
      scanner: makeInlineScanner(),
    });
    let b = "";
    for (let i = 0; i < chunk.length; i += 1) {
      const c = chunk[i]!;
      if (!p.st) {
        if (c === " " || c === "\t") continue;
        p.st = true;
        if (c === "|") {
          p.pipe = true;
          continue;
        }
      }
      if (p.esc) {
        p.esc = false;
        p.has = true;
        b += c === "|" ? "|" : `\\${c}`;
      } else if (c === "\\") p.esc = true;
      else if (c === "|") {
        if (b) {
          p.scanner.feed(b, false);
          b = "";
        }
        p.pipe = true;
        p.scanner.feed("", true);
        if (p.cells.length < tb.headers.length)
          p.cells.push(trimTokens(p.scanner.snap()));
        p.scanner = makeInlineScanner();
        p.has = false;
      } else {
        if (c !== " " && c !== "\t") p.has = true;
        if (p.has) b += c;
      }
    }
    if (b) p.scanner.feed(b, false);
  };

  const snapRow = (
    tb: Extract<ActiveBlock, { k: "table" }>,
    fin: boolean,
  ): readonly (readonly MarkdownInlineToken[])[] | null => {
    const p = tb.pendingRow;
    if (fin) tb.pendingRow = null;
    if (!p?.pipe) return null;
    if (fin) {
      if (p.esc) p.scanner.feed("\\", false);
      p.scanner.feed("", true);
    }
    const cur = trimTokens(p.scanner.snap());
    const cells = [...p.cells];
    if (
      cells.length < tb.headers.length &&
      (cur.length > 0 || p.has || (!fin && !cells.length))
    )
      cells.push(cur);
    while (cells.length < tb.headers.length) cells.push([]);
    return fin ? cells.slice(0, tb.headers.length) : cells;
  };

  const makeLazyInlineBlock = (
    id: string,
    type: "paragraph" | "blockquote",
    getInlines: () => readonly MarkdownInlineToken[],
  ): MarkdownBlock => ({
    id,
    type,
    get inlines() {
      return getInlines();
    },
  });

  const makeLazyHeadingBlock = (
    id: string,
    level: 1 | 2 | 3 | 4 | 5 | 6,
    getInlines: () => readonly MarkdownInlineToken[],
  ): MarkdownBlock => ({
    id,
    type: "heading",
    level,
    get inlines() {
      return getInlines();
    },
  });

  const currentBlock = (closed: boolean): MarkdownBlock | null => {
    if (!active) return null;
    if (active.k === "paragraph" || active.k === "blockquote") {
      return closed
        ? { id: active.id, type: active.k, inlines: active.scanner.snap() }
        : makeLazyInlineBlock(active.id, active.k, active.scanner.snapLazy());
    }
    if (active.k === "list") {
      if (closed) {
        return {
          id: active.id,
          type: "list",
          ordered: active.ordered,
          start: active.start,
          items: [...active.items, { inlines: active.scanner.snap() }],
        };
      }
      const itemsRef = active.items;
      const itemsLen = itemsRef.length;
      const getTailInlines = active.scanner.snapLazy();
      let cachedItems:
        readonly { readonly inlines: readonly MarkdownInlineToken[] }[] | null =
        null;
      return {
        id: active.id,
        type: "list",
        ordered: active.ordered,
        start: active.start,
        get items() {
          if (cachedItems === null) {
            const copy = itemsRef.slice(0, itemsLen);
            copy.push({
              get inlines() {
                return getTailInlines();
              },
            });
            cachedItems = copy;
          }
          return cachedItems;
        },
      };
    }
    return active.k === "table"
      ? {
          id: active.id,
          type: "table",
          alignments: active.aligns,
          headers: active.headers,
          rows: [...active.rows],
        }
      : active.k === "math-block"
        ? {
            id: active.id,
            type: "math-block",
            tex: active.tex,
            closed,
          }
        : {
            id: active.id,
            type: "code",
            language: active.lang,
            code: active.code,
            closed,
          };
  };

  const commit = (patches: MarkdownPatch[], block: MarkdownBlock) => {
    active = null;
    committed.push(block);
    if (committed.length > 4_096) {
      committed.splice(0, committed.length - 4_096);
    }
    cachedCommitted = null;
    patches.push({ op: "commit-block", blockId: block.id, block });
  };

  const commitAct = (patches: MarkdownPatch[]) => {
    if (!active) return;
    if (
      active.k === "paragraph" ||
      active.k === "blockquote" ||
      active.k === "list"
    )
      active.scanner.feed("", true);
    else if (active.k === "table") active.pendingRow = null;
    commit(patches, currentBlock(true)!);
  };

  const closeCurrentBlock = (patches: MarkdownPatch[]) => {
    dropTr();
    commitAct(patches);
  };

  const feedTr = (line: string, off: number, h: 0 | 1 | 2 | 3 | 4 | 5 | 6) => {
    if (
      !trailingScanner ||
      trailingHeadingLevel !== h ||
      trailingConsumed < off
    ) {
      dropTr();
      trailingScanner = makeInlineScanner();
      trailingHeadingLevel = h;
      trailingConsumed = off;
    }
    if (line.length > trailingConsumed) {
      trailingScanner.feed(line.slice(trailingConsumed), false);
      trailingConsumed = line.length;
    }
    return trailingScanner;
  };

  const preview = (): MarkdownBlock | null => {
    if (!active) {
      if (!lineBuf.trim()) return null;
      const id = `${pref}-${seq}`;
      const headingMatch = /^ {0,3}(#{1,6})[ \t]+/.exec(lineBuf);
      if (headingMatch?.[1]) {
        const level = headingMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6;
        return makeLazyHeadingBlock(
          id,
          level,
          feedTr(lineBuf, headingMatch[0].length, level).snapLazy(),
        );
      }
      const fenceMatch = FENCE_RE.exec(lineBuf);
      if (
        fenceMatch?.[1] &&
        !(fenceMatch[1][0] === "`" && (fenceMatch[2] ?? "").includes("`"))
      ) {
        return {
          id,
          type: "paragraph",
          inlines: [{ type: "text", text: lineBuf }],
        };
      }
      return lineBuf.length < 12 &&
        /^ {0,3}(?:#{1,6}|[`~]{1,2}|[-+*_]|\d{1,9}[.)]?|>)$/.test(lineBuf)
        ? { id, type: "paragraph", inlines: [{ type: "text", text: lineBuf }] }
        : makeLazyInlineBlock(
            id,
            "paragraph",
            feedTr(lineBuf, 0, 0).snapLazy(),
          );
    }
    if (active.k === "table") {
      const pendingRow = snapRow(active, false);
      const base = currentBlock(false) as Extract<
        MarkdownBlock,
        { type: "table" }
      >;
      return pendingRow ? { ...base, pendingRow } : base;
    }
    if (active.k === "paragraph" && lineBuf) {
      const getHead = active.scanner.snapLazy();
      const getTail = feedTr(lineBuf, 0, 0).snapLazy();
      let combined: readonly MarkdownInlineToken[] | null = null;
      return makeLazyInlineBlock(
        active.id,
        "paragraph",
        () => (combined ??= [...getHead(), { type: "br" }, ...getTail()]),
      );
    }
    return currentBlock(false);
  };

  const fenceCloses = (line: string, ch: "`" | "~", min: number) => {
    const m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
    return Boolean(m && m[1]![0] === ch && m[1]!.length >= min);
  };

  const onLine = (
    line: string,
    patches: MarkdownPatch[],
    eof = false,
    suf?: string,
  ) => {
    const tr = line.trim();
    if (active?.k === "math-block") {
      dropTr();
      if (
        (active.close === "$$" && /^ {0,3}\$\$[ \t]*$/.test(line)) ||
        (active.close === "\\]" && /^ {0,3}\\\][ \t]*$/.test(line))
      )
        return commit(patches, currentBlock(true)!);
      active.tex = active.hasLine ? `${active.tex}\n${line}` : line;
      active.hasLine = true;
      patches.push({ op: "upsert-block", block: currentBlock(false)! });
      return;
    }

    if (active?.k === "table") {
      dropTr();
      if (tr && line.includes("|")) {
        let cells: readonly (readonly MarkdownInlineToken[])[];
        if (active.pendingRow) {
          feedRow(active, suf ?? "");
          cells =
            snapRow(active, true) ??
            Array.from({ length: active.headers.length }, () => []);
        } else {
          const raw = splitPipes(line)
            .slice(0, active.headers.length)
            .map((c) => tokenizeInlines(c.trim()));
          while (raw.length < active.headers.length) raw.push([]);
          cells = raw;
        }
        active.rows.push([...cells]);
        patches.push({ op: "append-table-row", blockId: active.id, cells });
        return;
      }
      if (active.pendingRow?.pipe)
        patches.push({
          op: "set-table-pending-row",
          blockId: active.id,
          cells: null,
        });
      commitAct(patches);
    }

    if (
      active?.k === "paragraph" &&
      active.n === 1 &&
      active.first?.includes("|") &&
      line.includes("|")
    ) {
      const dc = splitPipes(line);
      if (dc.length && dc.every((r) => /^:?-{3,}:?$/.test(r.trim()))) {
        const aligns = dc.map((r): MarkdownTableAlign => {
          const c = r.trim();
          return c.startsWith(":") && c.endsWith(":")
            ? "center"
            : c.startsWith(":")
              ? "left"
              : c.endsWith(":")
                ? "right"
                : null;
        });
        const hc = splitPipes(active.first);
        if (hc.length === aligns.length) {
          dropTr();
          active = {
            k: "table",
            id: active.id,
            aligns,
            headers: hc.map((c) => tokenizeInlines(c.trim())),
            rows: [],
            pendingRow: null,
          };
          patches.push({ op: "upsert-block", block: currentBlock(false)! });
          return;
        }
      }
    }

    if (!tr) return closeCurrentBlock(patches);

    const mb = matchMath?.(line);
    if (mb) {
      closeCurrentBlock(patches);
      if (mb.kind === "closed")
        return commit(patches, {
          id: nextId(),
          type: "math-block",
          tex: mb.tex,
          closed: true,
        });
      active = {
        k: "math-block",
        id: nextId(),
        close: mb.close,
        tex: "",
        hasLine: false,
      };
      patches.push({ op: "upsert-block", block: currentBlock(false)! });
      return;
    }

    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch?.[1]) {
      const ch = fenceMatch[1][0] as "`" | "~";
      const info = (fenceMatch[2] ?? "").trim();
      if (!(ch === "`" && info.includes("`"))) {
        closeCurrentBlock(patches);
        active = {
          k: "code",
          id: nextId(),
          ch,
          len: fenceMatch[1].length,
          lang: info.split(/\s+/)[0] ?? "",
          code: "",
          part: "",
          possibleClosingFence: true,
        };
        patches.push({ op: "upsert-block", block: currentBlock(false)! });
        return;
      }
    }

    const headingMatch = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*#*[ \t]*$/.exec(
      line,
    );
    if (
      headingMatch?.[1] &&
      (line.length === headingMatch[1].trim().length ||
        /^ {0,3}#{1,6}[ \t]/.test(line))
    ) {
      closeCurrentBlock(patches);
      return commit(patches, {
        id: nextId(),
        type: "heading",
        level: headingMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6,
        inlines: tokenizeInlines(headingMatch[2] ?? ""),
      });
    }

    if (
      /^ {0,3}(?:-\s*-\s*-[-\s]*|\*\s*\*\s*\*[\*\s]*|_\s*_\s*_[_\s]*)$/.test(
        line,
      )
    ) {
      closeCurrentBlock(patches);
      return commit(patches, { id: nextId(), type: "hr" });
    }

    const quoteMatch = /^ {0,3}>[ \t]?(.*)$/.exec(line);
    if (quoteMatch) {
      dropTr();
      if (active?.k !== "blockquote") {
        commitAct(patches);
        active = {
          k: "blockquote",
          id: nextId(),
          scanner: makeInlineScanner(),
          has: false,
        };
      }
      if (active.has) active.scanner.feed("\n", false);
      active.scanner.feed(quoteMatch[1] ?? "", eof);
      active.has = true;
      patches.push({ op: "upsert-block", block: currentBlock(false)! });
      return;
    }

    const listMatch = /^ {0,3}([-+*]|(\d{1,9})[.)])[ \t]+(.*)$/.exec(line);
    if (listMatch) {
      dropTr();
      const ordered = Boolean(listMatch[2]);
      const start = listMatch[2] ? Number(listMatch[2]) : 1;
      if (active?.k === "list" && active.ordered === ordered) {
        active.scanner.feed("", true);
        active.items.push({ inlines: active.scanner.snap() });
        active.scanner = makeInlineScanner();
      } else {
        commitAct(patches);
        active = {
          k: "list",
          id: nextId(),
          ordered,
          start,
          items: [],
          scanner: makeInlineScanner(),
        };
      }
      active.scanner.feed(listMatch[3] ?? "", eof);
      patches.push({ op: "upsert-block", block: currentBlock(false)! });
      return;
    }

    if (active?.k !== "paragraph") {
      const adopt = trailingScanner !== null && trailingHeadingLevel === 0;
      const scanner = adopt ? trailingScanner! : makeInlineScanner();
      const fed = adopt ? trailingConsumed : 0;
      dropTr();
      commitAct(patches);
      scanner.feed(line.slice(fed), eof);
      active = { k: "paragraph", id: nextId(), n: 1, first: line, scanner };
    } else {
      dropTr();
      active.scanner.feed("\n", false);
      active.scanner.feed(line, eof);
      active.n += 1;
      active.first = null;
    }
    patches.push({ op: "upsert-block", block: currentBlock(false)! });
  };

  const MAX_COMMITTED_BLOCKS = 4_096;
  const MAX_CODE_BLOCK_CHARS = 1_048_576;

  const append = (delta: string): MarkdownPatch[] => {
    if (!delta) return [];
    const patches: MarkdownPatch[] = [];
    let norm = "";
    if (!pendingCarriageReturn && !delta.includes("\r")) {
      norm = delta;
    } else {
      for (let i = 0; i < delta.length; i += 1) {
        const c = delta[i]!;
        if (pendingCarriageReturn) {
          pendingCarriageReturn = false;
          norm += "\n";
          if (c === "\n") continue;
        }
        if (c === "\r") pendingCarriageReturn = true;
        else norm += c;
      }
    }
    if (!norm) return patches;
    if (committed.length > MAX_COMMITTED_BLOCKS) {
      committed.splice(0, committed.length - MAX_COMMITTED_BLOCKS);
      cachedCommitted = null;
    }

    for (let cur = 0; cur < norm.length;) {
      if (active?.k === "code") {
        const nl = norm.indexOf("\n", cur);
        if (nl === -1) {
          active.part += norm.slice(cur);
          if (!(
            active.possibleClosingFence &&
            (active.ch === "`"
              ? /^ {0,3}`*[ \t]*$/.test(active.part)
              : /^ {0,3}~*[ \t]*$/.test(active.part))
          )) {
            active.possibleClosingFence = false;
            const rem = Math.max(0, MAX_CODE_BLOCK_CHARS - active.code.length);
            const d =
              active.part.length <= rem
                ? active.part
                : sliceSurrogatePrefix(active.part, rem);
            active.code += d;
            active.part = "";
            if (d) {
              patches.push({
                op: "append-code",
                blockId: active.id,
                textDelta: d,
              });
            }
          }
          return patches;
        }
        const cand = active.part + norm.slice(cur, nl);
        active.part = "";
        cur = nl + 1;
        if (
          active.possibleClosingFence &&
          fenceCloses(cand, active.ch, active.len)
        ) {
          commit(patches, currentBlock(true)!);
        } else {
          const rawLine = `${cand}\n`;
          const rem = Math.max(0, MAX_CODE_BLOCK_CHARS - active.code.length);
          const d =
            rawLine.length <= rem
              ? rawLine
              : sliceSurrogatePrefix(rawLine, rem);
          active.code += d;
          active.possibleClosingFence = true;
          if (d) {
            patches.push({
              op: "append-code",
              blockId: active.id,
              textDelta: d,
            });
          }
        }
        continue;
      }

      const nl = norm.indexOf("\n", cur);
      if (nl === -1) {
        const tail = norm.slice(cur);
        lineBuf += tail;
        if (active?.k === "table") {
          feedRow(active, tail);
          const cells = snapRow(active, false);
          if (cells)
            patches.push({
              op: "set-table-pending-row",
              blockId: active.id,
              cells,
            });
        } else {
          const p = preview();
          if (p) patches.push({ op: "upsert-block", block: p });
        }
        break;
      }
      const sl = norm.slice(cur, nl);
      const line = lineBuf + sl;
      lineBuf = "";
      cur = nl + 1;
      onLine(line, patches, false, sl);
    }
    return patches;
  };

  return {
    get committedBlocks() {
      if (cachedCommitted === null) {
        cachedCommitted = Object.freeze([...committed]);
      }
      return cachedCommitted;
    },
    append,
    finish() {
      const patches = pendingCarriageReturn ? append("\n") : [];
      if (active?.k === "code") {
        if (active.part) {
          if (fenceCloses(active.part, active.ch, active.len)) {
            active.part = "";
            commit(patches, currentBlock(true)!);
            return patches;
          }
          active.code += active.part;
          patches.push({
            op: "append-code",
            blockId: active.id,
            textDelta: active.part,
          });
          active.part = "";
        }
        commit(patches, currentBlock(false)!);
        return patches;
      }
      if (lineBuf) {
        const tail = lineBuf;
        lineBuf = "";
        onLine(tail, patches, true);
      }
      const remaining = active as ActiveBlock | null;
      if (remaining?.k === "math-block" || remaining?.k === "code") {
        commit(patches, currentBlock(false)!);
        return patches;
      }
      commitAct(patches);
      return patches;
    },
    getBlocksSnapshot() {
      const p = preview();
      if (!p) {
        if (cachedCommitted === null) {
          cachedCommitted = Object.freeze([...committed]);
        }
        return cachedCommitted;
      }
      return [...committed, p];
    },
    reset() {
      seq = 1;
      committed = [];
      cachedCommitted = null;
      active = null;
      lineBuf = "";
      dropTr();
      pendingCarriageReturn = false;
    },
  };
}

export function createStreamingMarkdownBuffer(
  options: StreamingMarkdownOptions = {},
): StreamingMarkdownBuffer {
  const math = options.enableMath ?? true;
  return buildStreamingMarkdownBuffer(
    options,
    math,
    math ? mathEnrich : basicEnrich,
    math ? matchMathBlockLine : undefined,
  );
}

export const StreamingMarkdownBuffer = function (
  this: unknown,
  options?: StreamingMarkdownOptions,
): StreamingMarkdownBuffer {
  return createStreamingMarkdownBuffer(options);
} as unknown as {
  new (options?: StreamingMarkdownOptions): StreamingMarkdownBuffer;
};
