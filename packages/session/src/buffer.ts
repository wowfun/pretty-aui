export const DEFAULT_MAX_ITEM_CHARS = 262_144;
export const DEFAULT_MAX_TOOL_OUTPUT_CHARS = 262_144;
export const DEFAULT_MAX_TOOL_LIFETIME_CHARS = 1_048_576;

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

export function sliceSurrogatePrefix(text: string, maxChars: number): string {
  if (maxChars <= 0 || !text) return "";
  if (text.length <= maxChars) return text;
  let end = maxChars;
  if (isHigh(text.charCodeAt(end - 1)) && isLow(text.charCodeAt(end))) end -= 1;
  return end <= 0 ? "" : text.slice(0, end);
}

export function sliceSurrogateTail(
  text: string,
  maxChars: number,
): { text: string; truncated: boolean } {
  if (maxChars <= 0) return { text: "", truncated: text.length > 0 };
  if (text.length <= maxChars) return { text, truncated: false };
  let start = text.length - maxChars;
  if (
    start > 0 &&
    isLow(text.charCodeAt(start)) &&
    isHigh(text.charCodeAt(start - 1))
  ) {
    start += 1;
  }
  return { text: text.slice(start), truncated: true };
}

export interface TailBufferOptions {
  maxRetainedChars?: number;
  maxLifetimeChars?: number;
}

export interface TailBuffer {
  readonly maxRetainedChars: number;
  readonly maxLifetimeChars: number | null;
  readonly length: number;
  readonly lifetimeChars: number;
  readonly droppedChars: number;
  readonly epoch: number;
  readonly streamOffset: number;
  readonly truncated: boolean;
  readonly lifetimeCapped: boolean;
  append(delta: string): number;
  replace(nextText: string): void;
  trimToChars(targetMaxChars: number): number;
  clear(): void;
  toString(): string;
}

export function createTailBuffer(options: TailBufferOptions = {}): TailBuffer {
  const maxRetainedChars = Math.max(
    16,
    options.maxRetainedChars ?? DEFAULT_MAX_ITEM_CHARS,
  );
  const maxLifetimeChars =
    options.maxLifetimeChars !== undefined
      ? Math.max(maxRetainedChars, options.maxLifetimeChars)
      : null;
  const chunkSize = Math.min(4_096, Math.max(16, maxRetainedChars >>> 4));

  let chunks: string[] = [];
  let head = 0;
  let tail = "";
  let retained = 0;
  let lifetime = 0;
  let dropped = 0;
  let epoch = 1;
  let streamOffset = 0;
  let capped = false;
  let cached: string | null = "";
  let trailingHigh = false;

  const seal = () => {
    if (!tail) return;
    chunks.push(tail);
    tail = "";
  };

  const pushSplit = (text: string) => {
    const clamped =
      text.length > maxRetainedChars
        ? sliceSurrogateTail(text, maxRetainedChars)
        : { text, truncated: false };
    if (clamped.truncated) dropped += text.length - clamped.text.length;
    const s = clamped.text;
    for (let cur = 0; cur < s.length;) {
      let end = Math.min(s.length, cur + chunkSize);
      if (end < s.length && isHigh(s.charCodeAt(end - 1))) end += 1;
      const part = cur === 0 && end === s.length ? s : s.slice(cur, end);
      chunks.push(part);
      retained += part.length;
      cur = end;
    }
  };

  const trimToChars = (targetMaxChars: number): number => {
    const cap = Math.max(0, Math.min(targetMaxChars, maxRetainedChars));
    if (retained <= cap) return 0;
    seal();
    const before = retained;
    if (cap === 0) {
      dropped += retained;
      chunks = [];
      head = retained = 0;
      cached = "";
      trailingHigh = false;
      return before;
    }
    const floor = Math.max(0, cap - chunkSize);
    while (head < chunks.length && retained > cap) {
      const len = chunks[head]!.length;
      if (
        (retained - len >= floor && chunks.length - head > 1) ||
        len <= retained - cap
      ) {
        retained -= len;
        dropped += len;
        chunks[head++] = "";
      } else break;
    }
    if (retained > cap && head < chunks.length) {
      const cur = chunks[head]!;
      const trimmed = sliceSurrogateTail(
        cur,
        Math.max(0, cur.length - (retained - cap)),
      ).text;
      const rem = cur.length - trimmed.length;
      dropped += rem;
      retained -= rem;
      if (!trimmed) chunks[head++] = "";
      else chunks[head] = trimmed;
    }
    while (head < chunks.length && chunks[head]!.length === 0) {
      head += 1;
    }
    if (head < chunks.length && isLow(chunks[head]!.charCodeAt(0))) {
      const cur = chunks[head]!;
      dropped += 1;
      retained -= 1;
      if (cur.length === 1) {
        chunks[head++] = "";
      } else {
        chunks[head] = cur.slice(1);
      }
    }
    if (head >= 64 && head * 2 >= chunks.length) {
      chunks = chunks.slice(head);
      head = 0;
    }
    cached = null;
    return before - retained;
  };

  return {
    maxRetainedChars,
    maxLifetimeChars,
    get length() {
      return retained;
    },
    get lifetimeChars() {
      return lifetime;
    },
    get droppedChars() {
      return dropped;
    },
    get epoch() {
      return epoch;
    },
    get streamOffset() {
      return streamOffset;
    },
    get truncated() {
      return dropped > 0 || capped;
    },
    get lifetimeCapped() {
      return capped;
    },
    append(delta) {
      if (!delta || capped) return 0;
      let admitted = delta;
      if (maxLifetimeChars !== null) {
        const rem = maxLifetimeChars - lifetime;
        if (rem <= 0) {
          capped = true;
          return 0;
        }
        if (admitted.length > rem) {
          admitted =
            trailingHigh && isLow(admitted.charCodeAt(0))
              ? admitted[0]! + sliceSurrogatePrefix(admitted.slice(1), rem - 1)
              : sliceSurrogatePrefix(admitted, rem);
          capped = true;
          if (!admitted) return 0;
        }
      }
      const prevDropped = dropped;
      lifetime += admitted.length;
      streamOffset += admitted.length;
      trailingHigh = isHigh(admitted.charCodeAt(admitted.length - 1));
      if (!trailingHigh && admitted.length >= chunkSize && !tail) {
        pushSplit(admitted);
      } else {
        tail += admitted;
        retained += admitted.length;
        if (tail.length >= chunkSize && !trailingHigh) seal();
      }
      if (retained > maxRetainedChars) {
        trimToChars(maxRetainedChars);
      } else if (dropped === prevDropped && cached !== null) {
        cached += admitted;
      } else {
        cached = null;
      }
      return admitted.length;
    },
    replace(nextText) {
      epoch += 1;
      chunks = [];
      head = retained = dropped = 0;
      tail = "";
      trailingHigh = false;
      cached = null;
      if (!nextText) {
        lifetime = 0;
        capped = false;
        streamOffset = 0;
        cached = "";
        return;
      }
      if (maxLifetimeChars !== null && nextText.length > maxLifetimeChars) {
        const prefix = sliceSurrogatePrefix(nextText, maxLifetimeChars);
        lifetime = prefix.length;
        capped = true;
        trailingHigh =
          prefix.length > 0 && isHigh(prefix.charCodeAt(prefix.length - 1));
        pushSplit(prefix);
        if (retained <= maxRetainedChars && dropped === 0) {
          cached = prefix;
        }
      } else {
        lifetime = nextText.length;
        capped = false;
        trailingHigh = isHigh(nextText.charCodeAt(nextText.length - 1));
        pushSplit(nextText);
        if (retained <= maxRetainedChars && dropped === 0) {
          cached = nextText;
        }
      }
      streamOffset = retained;
    },
    trimToChars,
    clear() {
      epoch += 1;
      chunks = [];
      head = retained = lifetime = dropped = streamOffset = 0;
      tail = "";
      capped = trailingHigh = false;
      cached = "";
    },
    toString() {
      if (cached !== null) return cached;
      const active = head === 0 ? chunks : chunks.slice(head);
      cached = !tail
        ? active.length === 1
          ? active[0]!
          : active.join("")
        : active.length === 0
          ? tail
          : active.join("") + tail;
      return cached;
    },
  };
}

export const TailBuffer = function (
  this: unknown,
  options?: TailBufferOptions,
): TailBuffer {
  return createTailBuffer(options);
} as unknown as { new (options?: TailBufferOptions): TailBuffer };
