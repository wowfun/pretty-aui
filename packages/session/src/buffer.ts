export const DEFAULT_MAX_ITEM_CHARS = 262_144;
export const DEFAULT_MAX_TOOL_OUTPUT_CHARS = 262_144;
export const DEFAULT_MAX_TOOL_LIFETIME_CHARS = 1_048_576;

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

export function sliceSurrogatePrefix(text: string, maxChars: number): string {
  if (maxChars <= 0 || text.length === 0) return "";
  if (text.length <= maxChars) return text;
  let end = maxChars;
  if (
    isHighSurrogate(text.charCodeAt(end - 1)) &&
    isLowSurrogate(text.charCodeAt(end))
  ) {
    end -= 1;
  }
  return end <= 0 ? "" : text.slice(0, end);
}

export function sliceSurrogateTail(
  text: string,
  maxChars: number,
): { text: string; truncated: boolean } {
  if (maxChars <= 0) {
    return { text: "", truncated: text.length > 0 };
  }
  if (text.length <= maxChars) {
    return { text, truncated: false };
  }
  let start = text.length - maxChars;
  if (
    start > 0 &&
    isLowSurrogate(text.charCodeAt(start)) &&
    isHighSurrogate(text.charCodeAt(start - 1))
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
  const chunkTargetChars = Math.min(
    4_096,
    Math.max(16, maxRetainedChars >>> 4),
  );

  let chunks: string[] = [];
  let headIndex = 0;
  let tailParts: string[] = [];
  let tailLength = 0;
  let retainedLength = 0;
  let lifetimeLength = 0;
  let droppedLength = 0;
  let lifetimeCapped = false;
  let cachedText: string | null = "";
  let trailingHighSurrogate = false;

  const sealTailChunk = () => {
    if (tailParts.length === 0) return;
    const joined = tailParts.length === 1 ? tailParts[0]! : tailParts.join("");
    chunks.push(joined);
    tailParts = [];
    tailLength = 0;
  };

  const splitIntoChunks = (text: string) => {
    let cursor = 0;
    while (cursor < text.length) {
      let end = Math.min(text.length, cursor + chunkTargetChars);
      if (end < text.length && isHighSurrogate(text.charCodeAt(end - 1))) {
        end += 1;
      }
      const slice =
        cursor === 0 && end === text.length ? text : text.slice(cursor, end);
      chunks.push(slice);
      retainedLength += slice.length;
      cursor = end;
    }
  };

  const loadBoundedTail = (text: string) => {
    if (text.length > maxRetainedChars) {
      const clamped = sliceSurrogateTail(text, maxRetainedChars);
      droppedLength += text.length - clamped.text.length;
      splitIntoChunks(clamped.text);
    } else {
      splitIntoChunks(text);
    }
  };

  const trimToChars = (targetMaxChars: number): number => {
    const cap = Math.max(0, Math.min(targetMaxChars, maxRetainedChars));
    if (retainedLength <= cap) return 0;
    if (tailLength > 0) sealTailChunk();
    const before = retainedLength;

    if (cap === 0) {
      droppedLength += retainedLength;
      chunks = [];
      headIndex = 0;
      retainedLength = 0;
      cachedText = "";
      trailingHighSurrogate = false;
      return before;
    }

    const floor = Math.max(0, cap - chunkTargetChars);
    while (headIndex < chunks.length && retainedLength > cap) {
      const headChunkLen = chunks[headIndex]!.length;
      if (
        (retainedLength - headChunkLen >= floor &&
          chunks.length - headIndex > 1) ||
        headChunkLen <= retainedLength - cap
      ) {
        retainedLength -= headChunkLen;
        droppedLength += headChunkLen;
        chunks[headIndex] = "";
        headIndex += 1;
      } else {
        break;
      }
    }

    if (retainedLength > cap && headIndex < chunks.length) {
      const headChunk = chunks[headIndex]!;
      const keepChars = Math.max(0, headChunk.length - (retainedLength - cap));
      const trimmed = sliceSurrogateTail(headChunk, keepChars).text;
      const removed = headChunk.length - trimmed.length;
      droppedLength += removed;
      retainedLength -= removed;
      if (trimmed.length === 0) {
        chunks[headIndex] = "";
        headIndex += 1;
      } else {
        chunks[headIndex] = trimmed;
      }
    }

    if (headIndex >= 64 && headIndex * 2 >= chunks.length) {
      chunks = chunks.slice(headIndex);
      headIndex = 0;
    }

    cachedText = null;
    return before - retainedLength;
  };

  return {
    maxRetainedChars,
    maxLifetimeChars,
    get length() {
      return retainedLength;
    },
    get lifetimeChars() {
      return lifetimeLength;
    },
    get droppedChars() {
      return droppedLength;
    },
    get truncated() {
      return droppedLength > 0 || lifetimeCapped;
    },
    get lifetimeCapped() {
      return lifetimeCapped;
    },
    append(delta: string): number {
      if (delta.length === 0 || lifetimeCapped) return 0;
      let admitted = delta;

      if (maxLifetimeChars !== null) {
        const remaining = maxLifetimeChars - lifetimeLength;
        if (remaining <= 0) {
          lifetimeCapped = true;
          return 0;
        }
        if (admitted.length > remaining) {
          const stitchLow =
            trailingHighSurrogate && isLowSurrogate(admitted.charCodeAt(0));
          admitted = stitchLow
            ? admitted[0]! +
              sliceSurrogatePrefix(admitted.slice(1), remaining - 1)
            : sliceSurrogatePrefix(admitted, remaining);
          lifetimeCapped = true;
          if (admitted.length === 0) return 0;
        }
      }

      lifetimeLength += admitted.length;
      cachedText = null;
      trailingHighSurrogate = isHighSurrogate(
        admitted.charCodeAt(admitted.length - 1),
      );

      if (
        !trailingHighSurrogate &&
        admitted.length >= chunkTargetChars &&
        tailLength === 0
      ) {
        loadBoundedTail(admitted);
      } else {
        tailParts.push(admitted);
        tailLength += admitted.length;
        retainedLength += admitted.length;
        if (tailLength >= chunkTargetChars && !trailingHighSurrogate) {
          sealTailChunk();
        }
      }

      if (retainedLength > maxRetainedChars) {
        trimToChars(maxRetainedChars);
      }
      return admitted.length;
    },
    replace(nextText: string) {
      const previousLifetime = lifetimeLength;
      chunks = [];
      headIndex = 0;
      tailParts = [];
      tailLength = 0;
      retainedLength = 0;
      droppedLength = 0;
      trailingHighSurrogate = false;
      cachedText = nextText.length > 0 ? null : "";
      if (nextText.length === 0) return;

      if (
        maxLifetimeChars !== null &&
        previousLifetime + nextText.length > maxLifetimeChars
      ) {
        const prefix = sliceSurrogatePrefix(
          nextText,
          Math.max(0, maxLifetimeChars - previousLifetime),
        );
        lifetimeLength = previousLifetime + prefix.length;
        lifetimeCapped = true;
        loadBoundedTail(prefix);
      } else {
        lifetimeLength = previousLifetime + nextText.length;
        loadBoundedTail(nextText);
      }
    },
    trimToChars,
    clear() {
      chunks = [];
      headIndex = 0;
      tailParts = [];
      tailLength = 0;
      retainedLength = 0;
      lifetimeLength = 0;
      droppedLength = 0;
      lifetimeCapped = false;
      trailingHighSurrogate = false;
      cachedText = "";
    },
    toString(): string {
      if (cachedText !== null) return cachedText;
      const activeChunks = headIndex === 0 ? chunks : chunks.slice(headIndex);
      if (tailParts.length === 0) {
        cachedText =
          activeChunks.length === 0
            ? ""
            : activeChunks.length === 1
              ? activeChunks[0]!
              : activeChunks.join("");
        return cachedText;
      }
      const tailString =
        tailParts.length === 1 ? tailParts[0]! : tailParts.join("");
      cachedText =
        activeChunks.length === 0
          ? tailString
          : [...activeChunks, tailString].join("");
      return cachedText;
    },
  };
}

export const TailBuffer = function (
  this: unknown,
  options?: TailBufferOptions,
): TailBuffer {
  return createTailBuffer(options);
} as unknown as { new (options?: TailBufferOptions): TailBuffer };
