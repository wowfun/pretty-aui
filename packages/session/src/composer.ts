import { SessionError, type SessionErrorCode } from "./errors.js";
export {
  SessionError,
  type SessionErrorCode,
  type SessionErrorOptions,
} from "./errors.js";
export type SessionKey = string;

export const DEFAULT_MAX_DRAFT_CHARS = 262_144;
export const DEFAULT_MAX_SINGLE_IMAGE_BYTES = 8_388_608;
export const DEFAULT_MAX_SINGLE_FILE_BYTES = 33_554_432;
export const DEFAULT_MAX_ATTACHMENTS_PER_DRAFT = 8;
export const DEFAULT_MAX_SENT_IMAGE_PREVIEWS = 32;
export const MAX_QUEUED_PROMPTS = 5;
export const MAX_PROMPT_HISTORY = 50;
export const MAX_IMAGE_DIMENSION_PX = 8_000;
export const MAX_IMAGE_PIXELS = 16_000_000;

export type ComposerAttachmentKind = "image" | "file";

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

export function isAllowedImageMimeType(mimeType: string): boolean {
  return ALLOWED_IMAGE_MIME_TYPES.has(mimeType.trim().toLowerCase());
}

export function inferImageMimeFromFilename(fileName: string): string | null {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  return null;
}

export interface ParsedImageHeader {
  readonly mimeType: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
  readonly width: number;
  readonly height: number;
}

const parsedImageHeaderCache = new WeakMap<
  Uint8Array,
  ParsedImageHeader | null
>();

export function parseImageHeaderDimensions(
  bytes: Uint8Array,
): ParsedImageHeader | null {
  const cached = parsedImageHeaderCache.get(bytes);
  if (cached !== undefined) return cached;
  const computed = parseImageHeaderDimensionsUncached(bytes);
  parsedImageHeaderCache.set(bytes, computed);
  return computed;
}

function parseImageHeaderDimensionsUncached(
  bytes: Uint8Array,
): ParsedImageHeader | null {
  if (bytes.length < 10) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR length(4) + "IHDR"(4) + width(4) + height(4)
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a &&
    bytes[12] === 0x49 &&
    bytes[13] === 0x48 &&
    bytes[14] === 0x44 &&
    bytes[15] === 0x52
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    if (width <= 0 || height <= 0) return null;
    return { mimeType: "image/png", width, height };
  }

  // GIF87a / GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    const width = bytes[6]! | (bytes[7]! << 8);
    const height = bytes[8]! | (bytes[9]! << 8);
    if (width <= 0 || height <= 0) return null;
    return { mimeType: "image/gif", width, height };
  }

  // WEBP: "RIFF" .... "WEBP"
  if (
    bytes.length >= 21 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const c0 = bytes[12];
    const c1 = bytes[13];
    const c2 = bytes[14];
    const c3 = bytes[15];
    // VP8 (lossy)
    if (
      c0 === 0x56 &&
      c1 === 0x50 &&
      c2 === 0x38 &&
      c3 === 0x20 &&
      bytes.length >= 30 &&
      bytes[23] === 0x9d &&
      bytes[24] === 0x01 &&
      bytes[25] === 0x2a
    ) {
      const width = (bytes[26]! | (bytes[27]! << 8)) & 0x3fff;
      const height = (bytes[28]! | (bytes[29]! << 8)) & 0x3fff;
      if (width <= 0 || height <= 0) return null;
      return { mimeType: "image/webp", width, height };
    }
    // VP8L (lossless)
    if (
      c0 === 0x56 &&
      c1 === 0x50 &&
      c2 === 0x38 &&
      c3 === 0x4c &&
      bytes.length >= 25 &&
      bytes[20] === 0x2f
    ) {
      const b0 = bytes[21]!;
      const b1 = bytes[22]!;
      const b2 = bytes[23]!;
      const b3 = bytes[24]!;
      const width = 1 + (b0 | ((b1 & 0x3f) << 8));
      const height = 1 + ((b1 >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10));
      return { mimeType: "image/webp", width, height };
    }
    // VP8X (extended)
    if (
      c0 === 0x56 &&
      c1 === 0x50 &&
      c2 === 0x38 &&
      c3 === 0x58 &&
      bytes.length >= 30
    ) {
      const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
      const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
      return { mimeType: "image/webp", width, height };
    }
    return null;
  }

  // JPEG: FF D8 ... SOFn markers (bounded to first 256 KiB of header bytes)
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    const scanLimit = Math.min(bytes.length, 262_144);
    let offset = 2;
    while (offset + 8 < scanLimit) {
      if (bytes[offset] !== 0xff) {
        const nextFf = bytes.indexOf(0xff, offset);
        if (nextFf === -1 || nextFf + 8 >= scanLimit) break;
        offset = nextFf;
      }
      while (offset < scanLimit && bytes[offset] === 0xff) {
        offset += 1;
      }
      if (offset >= scanLimit) break;
      const marker = bytes[offset]!;
      offset += 1;
      if (
        marker === 0xd8 ||
        marker === 0x01 ||
        (marker >= 0xd0 && marker <= 0xd7)
      ) {
        continue;
      }
      if (marker === 0xd9 || marker === 0xda) break;
      if (offset + 1 >= scanLimit) break;
      const segLen = (bytes[offset]! << 8) | bytes[offset + 1]!;
      if (segLen < 2) return null;
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      ) {
        if (offset + 6 >= scanLimit) return null;
        const height = (bytes[offset + 3]! << 8) | bytes[offset + 4]!;
        const width = (bytes[offset + 5]! << 8) | bytes[offset + 6]!;
        if (width <= 0 || height <= 0) return null;
        return { mimeType: "image/jpeg", width, height };
      }
      offset += segLen;
    }
    return null;
  }

  return null;
}

export interface ValidateImageAttachmentParams {
  readonly mimeType: string;
  readonly byteLength: number;
  readonly headerBytes?: Uint8Array;
  readonly base64Length?: number;
  readonly existingDraftBase64Chars?: number;
  readonly draftTextChars?: number;
  readonly maxSingleImageBytes?: number;
  readonly maxTransportFrameChars?: number;
}

export type ImageValidationResult =
  | {
      readonly ok: true;
      readonly normalizedMimeType: string;
      readonly width?: number;
      readonly height?: number;
    }
  | {
      readonly ok: false;
      readonly code: SessionErrorCode;
      readonly message: string;
    };

export function validateImageAttachment(
  params: ValidateImageAttachmentParams,
): ImageValidationResult {
  const maxSingle =
    params.maxSingleImageBytes ?? DEFAULT_MAX_SINGLE_IMAGE_BYTES;
  const declaredMime = params.mimeType.trim().toLowerCase();
  if (declaredMime && !ALLOWED_IMAGE_MIME_TYPES.has(declaredMime)) {
    return {
      ok: false,
      code: "INVALID_ATTACHMENT",
      message: `Unsupported MIME: ${declaredMime}`,
    };
  }
  if (!declaredMime && !params.headerBytes) {
    return {
      ok: false,
      code: "INVALID_ATTACHMENT",
      message: "Unsupported image type (missing MIME type)",
    };
  }
  if (
    !Number.isFinite(params.byteLength) ||
    params.byteLength <= 0 ||
    params.byteLength > maxSingle
  ) {
    return {
      ok: false,
      code: "IMAGE_BUDGET_EXCEEDED",
      message: "Single image limit exceeded",
    };
  }

  let normalizedMimeType = declaredMime;
  let width: number | undefined;
  let height: number | undefined;

  if (params.headerBytes) {
    const parsed = parseImageHeaderDimensions(params.headerBytes);
    if (!parsed) {
      return {
        ok: false,
        code: "INVALID_ATTACHMENT",
        message: "Malformed or unrecognized image header",
      };
    }
    if (declaredMime && declaredMime !== parsed.mimeType) {
      return {
        ok: false,
        code: "INVALID_ATTACHMENT",
        message: `Image header (${parsed.mimeType}) does not match declared MIME (${declaredMime})`,
      };
    }
    normalizedMimeType = parsed.mimeType;
    width = parsed.width;
    height = parsed.height;
    if (
      width > MAX_IMAGE_DIMENSION_PX ||
      height > MAX_IMAGE_DIMENSION_PX ||
      width * height > MAX_IMAGE_PIXELS
    ) {
      return {
        ok: false,
        code: "IMAGE_BUDGET_EXCEEDED",
        message: `Image dimensions (${width}x${height}) exceed ${MAX_IMAGE_DIMENSION_PX}px / 16MP safety cap`,
      };
    }
  }

  if (
    params.maxTransportFrameChars !== undefined &&
    params.maxTransportFrameChars > 0
  ) {
    const estimatedB64 =
      params.base64Length ?? Math.ceil(params.byteLength / 3) * 4;
    const totalFrameChars =
      (params.existingDraftBase64Chars ?? 0) +
      (params.draftTextChars ?? 0) +
      estimatedB64;
    if (totalFrameChars > params.maxTransportFrameChars) {
      return {
        ok: false,
        code: "IMAGE_BUDGET_EXCEEDED",
        message:
          "Attachment exceeds transport frame budget after base64 encoding",
      };
    }
  }

  return {
    ok: true,
    normalizedMimeType,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  };
}

export interface ComposerTriggerMatch {
  readonly kind: "slash" | "skill" | "reference";
  readonly query: string;
  readonly replaceStart: number;
  readonly replaceEnd: number;
  readonly quoted?: boolean;
}

const TRIGGER_WORD_CHAR = /[\p{L}\p{N}_]/u;
const TRIGGER_WHITESPACE = /\s/u;
const CURRENCY_AMOUNT_PART = "[0-9][0-9,._]*(?:[kK]|[mMbBtT]n?|[eE][0-9]+)?";
const CURRENCY_AMOUNT_QUERY_RE = new RegExp(
  `^\\.?${CURRENCY_AMOUNT_PART}(?:[-–]\\$?(?:${CURRENCY_AMOUNT_PART})?)?(?:\\+[A-Za-z]*|%)?(?:\\/(?:[0-9]+(?:\\.[0-9]+)?)?[A-Za-z]*)*[.,;:!?)*~"'\\]]*$`,
);

function isCurrencyAmountQuery(query: string): boolean {
  return query.length > 0 && CURRENCY_AMOUNT_QUERY_RE.test(query);
}

function isTriggerBoundary(
  text: string,
  index: number,
  triggerChar: "/" | "@" | "$",
): boolean {
  if (index <= 0) return true;
  const prev = text[index - 1]!;
  if (TRIGGER_WHITESPACE.test(prev)) return true;
  if (TRIGGER_WORD_CHAR.test(prev)) return false;
  if (triggerChar === "@") {
    return prev !== "@";
  }
  if (triggerChar === "$") {
    return prev !== "$" && prev !== "\\" && prev !== "/";
  }
  if (prev === "/" || prev === "." || prev === "@") return false;
  if (
    prev === ":" &&
    index >= 2 &&
    !TRIGGER_WHITESPACE.test(text[index - 2]!)
  ) {
    return false;
  }
  return true;
}

function hasPathSeparatorInWord(
  text: string,
  triggerIndex: number,
  caretOffset: number,
): boolean {
  const scanCeiling = Math.min(text.length, caretOffset + 512);
  for (let i = triggerIndex + 1; i < scanCeiling; i += 1) {
    const ch = text[i]!;
    if (ch === "/" || ch === "\\") return true;
    const code = ch.charCodeAt(0);
    if (
      code === 32 ||
      code === 9 ||
      code === 10 ||
      code === 13 ||
      (code > 127 && TRIGGER_WHITESPACE.test(ch))
    ) {
      break;
    }
  }
  return false;
}

export function scanComposerTrigger(
  text: string,
  caretOffset: number,
): ComposerTriggerMatch | null {
  const clampedCaret = Math.max(0, Math.min(text.length, caretOffset));
  const lineStart =
    clampedCaret === 0 ? 0 : text.lastIndexOf("\n", clampedCaret - 1) + 1;
  const searchFloor = Math.max(lineStart, clampedCaret - 512);

  // 1. Open quoted `@"path with spaces` reference on the current line
  for (let i = clampedCaret - 1; i >= searchFloor + 1; i -= 1) {
    const ch = text[i]!;
    if (ch === '"') {
      if (text[i - 1] === "@" && isTriggerBoundary(text, i - 1, "@")) {
        const replaceEnd =
          clampedCaret < text.length && text[clampedCaret] === '"'
            ? clampedCaret + 1
            : clampedCaret;
        return {
          kind: "reference",
          query: text.slice(i + 1, clampedCaret),
          replaceStart: i - 1,
          replaceEnd,
          quoted: true,
        };
      }
      break;
    }
  }

  // 2. Unquoted `@path/to/file` or `/command` token ending at caret
  for (let i = clampedCaret - 1; i >= searchFloor; i -= 1) {
    const ch = text[i]!;
    if (TRIGGER_WHITESPACE.test(ch) || ch === '"') break;
    if (ch === "@" && isTriggerBoundary(text, i, "@")) {
      return {
        kind: "reference",
        query: text.slice(i + 1, clampedCaret),
        replaceStart: i,
        replaceEnd: clampedCaret,
      };
    }
    if (ch === "/" && isTriggerBoundary(text, i, "/")) {
      const query = text.slice(i + 1, clampedCaret);
      if (
        query.length <= 128 &&
        !query.includes("/") &&
        !query.includes("@") &&
        !hasPathSeparatorInWord(text, i, clampedCaret)
      ) {
        return {
          kind: "slash",
          query,
          replaceStart: i,
          replaceEnd: clampedCaret,
        };
      }
    }
    if (ch === "$" && isTriggerBoundary(text, i, "$")) {
      const query = text.slice(i + 1, clampedCaret);
      if (
        query.length <= 128 &&
        !query.includes("/") &&
        !query.includes("\\") &&
        !query.includes("@") &&
        !query.includes("$") &&
        !isCurrencyAmountQuery(query)
      ) {
        return {
          kind: "skill",
          query,
          replaceStart: i,
          replaceEnd: clampedCaret,
        };
      }
    }
  }

  return null;
}

export interface ComposerTriggerReplacementOptions {
  readonly appendSpace?: boolean;
}

export function applyComposerTriggerReplacement(
  text: string,
  trigger: Pick<ComposerTriggerMatch, "replaceStart" | "replaceEnd">,
  replacement: string,
  options?: ComposerTriggerReplacementOptions,
): { readonly text: string; readonly caretOffset: number } {
  const before = text.slice(0, trigger.replaceStart);
  const after = text.slice(trigger.replaceEnd);
  const appendSpace = options?.appendSpace !== false;
  const needsTrailingSpace =
    appendSpace &&
    replacement.length > 0 &&
    !replacement.endsWith(" ") &&
    !after.startsWith(" ");
  const inserted = needsTrailingSpace ? `${replacement} ` : replacement;
  return {
    text: `${before}${inserted}${after}`,
    caretOffset: before.length + inserted.length,
  };
}

export function formatComposerReferenceToken(
  relativePath: string,
  options?: { readonly drilldown?: boolean },
): string {
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
  const drilldown = Boolean(options?.drilldown);
  const withSlash =
    drilldown && normalized.length > 0 && !normalized.endsWith("/")
      ? `${normalized}/`
      : normalized;
  const needsQuotes = /[\s"]/u.test(withSlash);
  if (!needsQuotes) {
    return `@${withSlash}`;
  }
  const escaped = withSlash.replace(/"/g, "");
  return drilldown ? `@"${escaped}` : `@"${escaped}"`;
}

export interface GroupedConfigModelChoice {
  readonly id: string;
  readonly name: string;
  readonly shortName: string;
  readonly description?: string;
}

export interface ConfigModelProviderGroup {
  readonly provider: string;
  readonly items: readonly GroupedConfigModelChoice[];
}

export function isSearchableModelCatalog(count: number): boolean {
  return count > 4;
}

function parseModelTupleId(rawId: string): readonly [string, string] | null {
  if (!rawId.startsWith("[")) return null;
  try {
    const parsed: unknown = JSON.parse(rawId);
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === "string" &&
      typeof parsed[1] === "string"
    ) {
      const provider = parsed[0].trim();
      const model = parsed[1].trim();
      if (provider && model) return [provider, model];
    }
  } catch {
    // Non-JSON bracket-prefixed model id; fall back to standard parsing.
  }
  return null;
}

function normalizeProviderKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

export function groupSessionConfigModels(
  choices: readonly {
    readonly id: string;
    readonly name: string;
    readonly group?: string;
    readonly description?: string;
  }[],
): {
  readonly searchable: boolean;
  readonly groups: readonly ConfigModelProviderGroup[];
} {
  interface Bucket {
    key: string;
    explicit: boolean;
    labels: Map<string, string>;
    items: {
      choice: (typeof choices)[number];
      display: string;
      prefix?: string;
      suffix?: string;
    }[];
  }
  const buckets = new Map<string, Bucket>();
  for (const choice of choices) {
    const tuple = parseModelTupleId(choice.id);
    const idProvider =
      tuple?.[0] ?? /^([^/:]+)[/:]/.exec(choice.id)?.[1]?.trim();
    const explicit = choice.group?.trim();
    const name = choice.name.trim() || choice.id;
    const bareTuple = tuple && name === choice.id;
    const display = bareTuple ? tuple[1] : name;
    const prefix = bareTuple ? null : /^([^/:]+?)\s*[/:]\s*(.+)$/.exec(display);
    const spaced =
      prefix && /^[^/:]+\s+\/\s+/.test(display) ? prefix[1]!.trim() : "";
    const key = explicit || idProvider || spaced || "";
    const mapKey = key.toLowerCase();
    let bucket = buckets.get(mapKey);
    if (!bucket) {
      bucket = {
        key,
        explicit: Boolean(explicit),
        labels: new Map(),
        items: [],
      };
      buckets.set(mapKey, bucket);
    } else if (explicit && !bucket.explicit) {
      bucket.key = explicit;
      bucket.explicit = true;
    }
    if (spaced) bucket.labels.set(spaced.toLowerCase(), spaced);
    bucket.items.push({
      choice,
      display,
      ...(prefix
        ? { prefix: prefix[1]!.trim(), suffix: prefix[2]!.trim() }
        : {}),
    });
  }
  const groups: ConfigModelProviderGroup[] = [];
  for (const bucket of buckets.values()) {
    // Choose the heading first. An aggregator may list multiple vendors, and
    // an isolated "Text / Vision" is not evidence of a provider alias.
    const label =
      bucket.labels.size === 1 ? [...bucket.labels.values()][0] : undefined;
    const provider =
      !bucket.explicit &&
      label &&
      (normalizeProviderKey(label) === normalizeProviderKey(bucket.key) ||
        (bucket.items.length === 1 &&
          /^([^\s/:]+)\s+[A-Z]{2,}$/.exec(label)?.[1]?.toLowerCase() ===
            bucket.key.toLowerCase()) ||
        (bucket.items.length > 1 &&
          bucket.items.every(
            (item) => item.prefix?.toLowerCase() === label.toLowerCase(),
          )))
        ? label
        : bucket.key;
    const providerKey = normalizeProviderKey(provider);
    const items = bucket.items.map(({ choice, display, prefix, suffix }) => ({
      id: choice.id,
      name: choice.name,
      shortName:
        prefix &&
        suffix &&
        providerKey &&
        normalizeProviderKey(prefix) === providerKey
          ? suffix
          : display,
      ...(choice.description !== undefined
        ? { description: choice.description }
        : {}),
    }));
    groups.push({ provider, items });
  }
  return { searchable: isSearchableModelCatalog(choices.length), groups };
}

export interface ComposerAttachmentInput {
  readonly id?: string;
  readonly kind?: ComposerAttachmentKind;
  readonly name: string;
  readonly mimeType: string;
  readonly byteLength: number;
  readonly headerBytes?: Uint8Array;
  readonly dataBase64?: string;
  readonly previewUrl?: string;
  readonly width?: number;
  readonly height?: number;
  readonly revokePreview?: () => void;
}

export interface ComposerAttachment {
  readonly id: string;
  readonly kind?: ComposerAttachmentKind;
  readonly name: string;
  readonly mimeType: string;
  readonly byteLength: number;
  readonly dataBase64?: string;
  readonly previewUrl?: string;
  readonly width?: number;
  readonly height?: number;
}

export interface QueuedPromptItem {
  readonly id: string;
  readonly text: string;
  readonly attachments: readonly ComposerAttachment[];
  readonly mode: "queue" | "steer";
  readonly createdAt: number;
}

export interface RecoverableSubmission {
  readonly text: string;
  readonly attachments: readonly ComposerAttachment[];
  readonly errorCode: SessionErrorCode;
  readonly errorMessage: string;
}

export interface ComposerDraftSnapshot {
  readonly sessionKey: SessionKey;
  readonly text: string;
  readonly maxDraftChars: number;
  readonly attachments: readonly ComposerAttachment[];
  readonly queuedPrompts: readonly QueuedPromptItem[];
  readonly pendingConfigIds: readonly string[];
  readonly optimisticConfigValues: Readonly<Record<string, string | boolean>>;
  readonly draftEpoch: number;
  readonly locked: boolean;
  readonly recoverableSubmission: RecoverableSubmission | null;
}

export type ComposerSnapshot = ComposerDraftSnapshot;

export type ComposerActionFn = (context: {
  readonly sessionKey: SessionKey;
  readonly signal: AbortSignal;
}) => Promise<string | null | undefined>;

interface InternalAttachment extends ComposerAttachment {
  readonly revokePreview: (() => void) | undefined;
}

interface InternalQueuedPrompt {
  readonly id: string;
  readonly text: string;
  readonly attachments: InternalAttachment[];
  readonly mode: "queue" | "steer";
  readonly createdAt: number;
}

interface TrackedSentImage {
  readonly id: string;
  readonly sessionKey: SessionKey;
  readonly itemId: string;
  readonly revokePreview: (() => void) | undefined;
}

function estimateBase64Chars(byteLength: number): number {
  return Math.ceil(byteLength / 3) * 4;
}

function computeDecodedBase64ByteLength(rawBase64: string): number {
  let len = rawBase64.length;
  while (len > 0 && rawBase64.charCodeAt(len - 1) <= 32) {
    len -= 1;
  }
  if (len === 0) return 0;
  let padding = 0;
  if (rawBase64.charCodeAt(len - 1) === 61) {
    padding += 1;
    if (len >= 2 && rawBase64.charCodeAt(len - 2) === 61) {
      padding += 1;
    }
  }
  return Math.max(0, Math.floor((len * 3) / 4) - padding);
}

function onceDisposer(fn: (() => void) | undefined): (() => void) | undefined {
  if (!fn) return undefined;
  let called = false;
  return () => {
    if (called) return;
    called = true;
    fn();
  };
}

interface InternalDraft {
  text: string;
  attachments: InternalAttachment[];
  queue: InternalQueuedPrompt[];
  dequeuedPreviews: (() => void)[];
  history: string[];
  historyCursor: number | null;
  savedLiveDraft: string | null;
  configLocks: Map<string, { seq: number; optimisticValue: string | boolean }>;
  draftEpoch: number;
  locked: boolean;
  hideWhileLocked: boolean;
  recoverable: {
    text: string;
    attachments: InternalAttachment[];
    errorCode: SessionErrorCode;
    errorMessage: string;
  } | null;
  inFlightActions: Map<number, Set<AbortController>>;
  cachedSnapshot: ComposerDraftSnapshot | null;
}

export interface ComposerManagerOptions {
  maxDraftChars?: number;
  maxSingleImageBytes?: number;
  maxSingleFileBytes?: number;
  allowFiles?: boolean;
  maxAttachmentsPerDraft?: number;
  maxSentImagePreviews?: number;
  maxTransportFrameChars?: number;
  isSessionAlive?: (sessionKey: SessionKey) => boolean;
  onDraftChanged?: (sessionKey: SessionKey) => void;
  onSentImageEvicted?: (
    sessionKey: SessionKey,
    itemId: string,
    attachmentId: string,
  ) => void;
  onDiagnostic?: (diag: {
    readonly code: "COMPOSER_ACTION_STALE";
    readonly sessionKey: SessionKey;
  }) => void;
}

export type CreateComposerManagerOptions = ComposerManagerOptions;

export interface ComposerManager {
  readonly maxDraftChars: number;
  readonly maxSingleImageBytes: number;
  readonly maxSingleFileBytes: number;
  readonly allowFiles: boolean;
  readonly maxAttachmentsPerDraft: number;
  readonly maxSentImagePreviews: number;
  readonly maxTransportFrameChars: number | undefined;
  setMaxTransportFrameChars(chars: number | undefined): void;
  ensureSession(sessionKey: SessionKey): void;
  getSnapshot(sessionKey: SessionKey): ComposerDraftSnapshot;
  setText(sessionKey: SessionKey, nextText: string): void;
  recallHistory(
    sessionKey: SessionKey,
    direction: "previous" | "next",
  ): string | null;
  canAcceptAttachment(
    sessionKey: SessionKey,
    meta: {
      readonly kind?: ComposerAttachmentKind;
      readonly mimeType: string;
      readonly byteLength: number;
      readonly headerBytes?: Uint8Array;
      readonly base64Length?: number;
    },
  ):
    | { readonly ok: true }
    | {
        readonly ok: false;
        readonly code: SessionErrorCode;
        readonly message: string;
      };
  addAttachment(
    sessionKey: SessionKey,
    input: ComposerAttachmentInput,
  ): ComposerAttachment;
  removeAttachment(sessionKey: SessionKey, attachmentId: string): boolean;
  enqueueDraft(
    sessionKey: SessionKey,
    mode?: "queue" | "steer",
  ): QueuedPromptItem;
  restoreQueuedPrompt(sessionKey: SessionKey, queueId: string): boolean;
  dequeueNextPrompt(sessionKey: SessionKey): QueuedPromptItem | null;
  removeQueuedPrompt(sessionKey: SessionKey, queueId: string): boolean;
  beginConfigOptionRequest(
    sessionKey: SessionKey,
    optionId: string,
    optimisticValue: string | boolean,
  ): number;
  settleConfigOptionRequest(
    sessionKey: SessionKey,
    optionId: string,
    requestSeq: number,
  ): boolean;
  restoreRecoverable(sessionKey: SessionKey): boolean;
  discardRecoverable(sessionKey: SessionKey): void;
  runAction(sessionKey: SessionKey, action: ComposerActionFn): Promise<boolean>;
  beginSend(
    sessionKey: SessionKey,
    options?: { readonly hideWhileLocked?: boolean },
  ): {
    text: string;
    attachments: ComposerAttachment[];
    draftEpoch: number;
  };
  abortSend(
    sessionKey: SessionKey,
    failure?: {
      definitelyNotDelivered: boolean;
      moveToRecoverable?: boolean;
      errorCode: SessionErrorCode;
      errorMessage: string;
    },
  ): void;
  commitSend(
    sessionKey: SessionKey,
    sentMessageItemId: string,
  ): ComposerAttachment[];
  resetDraft(sessionKey: SessionKey): void;
  deleteSession(sessionKey: SessionKey): void;
  releaseSentImagesForItem(sessionKey: SessionKey, itemId: string): void;
  destroy(): void;
}

function toPublicAttachment(
  attachment: InternalAttachment,
): ComposerAttachment {
  return {
    id: attachment.id,
    ...(attachment.kind !== undefined ? { kind: attachment.kind } : {}),
    name: attachment.name,
    mimeType: attachment.mimeType,
    byteLength: attachment.byteLength,
    ...(attachment.dataBase64 !== undefined
      ? { dataBase64: attachment.dataBase64 }
      : {}),
    ...(attachment.previewUrl !== undefined
      ? { previewUrl: attachment.previewUrl }
      : {}),
    ...(attachment.width !== undefined ? { width: attachment.width } : {}),
    ...(attachment.height !== undefined ? { height: attachment.height } : {}),
  };
}

function toPublicQueuedPrompt(item: InternalQueuedPrompt): QueuedPromptItem {
  return {
    id: item.id,
    text: item.text,
    attachments: item.attachments.map(toPublicAttachment),
    mode: item.mode,
    createdAt: item.createdAt,
  };
}

export function createComposerManager(
  options: ComposerManagerOptions = {},
): ComposerManager {
  const maxDraftChars = Math.max(
    1,
    options.maxDraftChars ?? DEFAULT_MAX_DRAFT_CHARS,
  );
  const maxSingleImageBytes =
    options.maxSingleImageBytes ?? DEFAULT_MAX_SINGLE_IMAGE_BYTES;
  const maxSingleFileBytes =
    options.maxSingleFileBytes ?? DEFAULT_MAX_SINGLE_FILE_BYTES;
  const allowFiles = options.allowFiles !== false;
  const maxAttachmentsPerDraft =
    options.maxAttachmentsPerDraft ?? DEFAULT_MAX_ATTACHMENTS_PER_DRAFT;
  const maxSentImagePreviews = Math.max(
    1,
    options.maxSentImagePreviews ?? DEFAULT_MAX_SENT_IMAGE_PREVIEWS,
  );
  let maxTransportFrameChars = options.maxTransportFrameChars;

  const drafts = new Map<SessionKey, InternalDraft>();
  const sentImagePreviews: TrackedSentImage[] = [];
  let nextAttachmentSeq = 1;
  let nextQueueSeq = 1;
  let nextConfigReqSeq = 1;
  let destroyed = false;

  const ensureSession = (sessionKey: SessionKey): InternalDraft => {
    let draft = drafts.get(sessionKey);
    if (!draft) {
      draft = {
        text: "",
        attachments: [],
        queue: [],
        dequeuedPreviews: [],
        history: [],
        historyCursor: null,
        savedLiveDraft: null,
        configLocks: new Map(),
        draftEpoch: 1,
        locked: false,
        hideWhileLocked: false,
        recoverable: null,
        inFlightActions: new Map(),
        cachedSnapshot: null,
      };
      drafts.set(sessionKey, draft);
    }
    return draft;
  };

  const emitDraftChanged = (
    sessionKey: SessionKey,
    draft: InternalDraft,
  ): void => {
    draft.cachedSnapshot = null;
    options.onDraftChanged?.(sessionKey);
  };

  const abortInFlightActionsForEpoch = (
    draft: InternalDraft,
    epoch: number,
  ): void => {
    const controllers = draft.inFlightActions.get(epoch);
    if (!controllers) return;
    draft.inFlightActions.delete(epoch);
    for (const controller of controllers) {
      controller.abort();
    }
  };

  const requireUnlockedDraft = (sessionKey: SessionKey): InternalDraft => {
    if (destroyed) {
      throw new SessionError("CONTROLLER_DESTROYED", "Controller destroyed");
    }
    const draft = ensureSession(sessionKey);
    if (draft.locked) {
      throw new SessionError("COMPOSER_LOCKED", "Draft locked during send");
    }
    return draft;
  };

  const discardRecoverable = (sessionKey: SessionKey): void => {
    const draft = ensureSession(sessionKey);
    if (!draft.recoverable) return;
    for (const attachment of draft.recoverable.attachments) {
      attachment.revokePreview?.();
    }
    draft.recoverable = null;
    emitDraftChanged(sessionKey, draft);
  };

  const trackSentImagePreview = (entry: TrackedSentImage): void => {
    while (sentImagePreviews.length >= maxSentImagePreviews) {
      const evicted = sentImagePreviews.shift()!;
      evicted.revokePreview?.();
      options.onSentImageEvicted?.(
        evicted.sessionKey,
        evicted.itemId,
        evicted.id,
      );
    }
    sentImagePreviews.push(entry);
  };

  const recordHistoryEntry = (draft: InternalDraft, rawText: string): void => {
    const trimmed = rawText.trim();
    if (!trimmed) return;
    if (draft.history[draft.history.length - 1] !== trimmed) {
      draft.history.push(trimmed);
      if (draft.history.length > MAX_PROMPT_HISTORY) {
        draft.history.shift();
      }
    }
    draft.historyCursor = null;
    draft.savedLiveDraft = null;
  };

  const resetDraft = (sessionKey: SessionKey): void => {
    const draft = drafts.get(sessionKey);
    if (!draft) return;
    for (const epoch of [...draft.inFlightActions.keys()]) {
      abortInFlightActionsForEpoch(draft, epoch);
    }
    for (const attachment of draft.attachments) {
      attachment.revokePreview?.();
    }
    for (const queued of draft.queue) {
      for (const attachment of queued.attachments) {
        attachment.revokePreview?.();
      }
    }
    draft.attachments = [];
    draft.queue = [];
    draft.configLocks.clear();
    draft.historyCursor = null;
    draft.savedLiveDraft = null;
    discardRecoverable(sessionKey);
    draft.text = "";
    draft.locked = false;
    draft.hideWhileLocked = false;
    draft.draftEpoch += 1;
    emitDraftChanged(sessionKey, draft);
  };

  const releaseSentImagesWhere = (
    predicate: (image: TrackedSentImage) => boolean,
  ): void => {
    for (let i = sentImagePreviews.length - 1; i >= 0; i -= 1) {
      const image = sentImagePreviews[i]!;
      if (predicate(image)) {
        image.revokePreview?.();
        sentImagePreviews.splice(i, 1);
      }
    }
  };

  const deleteSession = (sessionKey: SessionKey): void => {
    const existing = drafts.get(sessionKey);
    if (existing) {
      for (const revoke of existing.dequeuedPreviews.splice(0)) {
        revoke();
      }
    }
    resetDraft(sessionKey);
    drafts.delete(sessionKey);
    releaseSentImagesWhere((image) => image.sessionKey === sessionKey);
  };

  const existingDraftBase64Chars = (draft: InternalDraft): number => {
    let sum = 0;
    for (const att of draft.attachments) {
      sum += att.dataBase64
        ? att.dataBase64.length
        : estimateBase64Chars(att.byteLength);
    }
    return sum;
  };

  const checkAttachmentAdmission = (
    sessionKey: SessionKey,
    meta: {
      readonly kind?: ComposerAttachmentKind;
      readonly mimeType: string;
      readonly byteLength: number;
      readonly headerBytes?: Uint8Array;
      readonly base64Length?: number;
    },
    lockedCode: "SESSION_BUSY" | "COMPOSER_LOCKED",
  ):
    | {
        readonly ok: true;
        readonly draft: InternalDraft;
        readonly kind: ComposerAttachmentKind;
        readonly normalizedMimeType: string;
        readonly width?: number;
        readonly height?: number;
      }
    | {
        readonly ok: false;
        readonly code: SessionErrorCode;
        readonly message: string;
      } => {
    if (destroyed) {
      return {
        ok: false,
        code: "CONTROLLER_DESTROYED",
        message: "Controller destroyed",
      };
    }
    const draft = ensureSession(sessionKey);
    if (draft.locked) {
      return {
        ok: false,
        code: lockedCode,
        message: "Draft locked during send",
      };
    }
    if (meta.kind === "file") {
      if (!allowFiles) {
        return {
          ok: false,
          code: "INVALID_ATTACHMENT",
          message: "File attachments are disabled",
        };
      }
      if (
        !Number.isFinite(meta.byteLength) ||
        meta.byteLength < 0 ||
        meta.byteLength > maxSingleFileBytes
      ) {
        return {
          ok: false,
          code: "IMAGE_BUDGET_EXCEEDED",
          message: "Single file limit exceeded",
        };
      }
      if (maxTransportFrameChars !== undefined && maxTransportFrameChars > 0) {
        const estimatedB64 =
          meta.base64Length ?? estimateBase64Chars(meta.byteLength);
        const totalFrameChars =
          existingDraftBase64Chars(draft) + draft.text.length + estimatedB64;
        if (totalFrameChars > maxTransportFrameChars) {
          return {
            ok: false,
            code: "IMAGE_BUDGET_EXCEEDED",
            message:
              "Attachment exceeds transport frame budget after base64 encoding",
          };
        }
      }
      if (draft.attachments.length >= maxAttachmentsPerDraft) {
        return {
          ok: false,
          code: "INVALID_ATTACHMENT",
          message: "Attachment count limit exceeded",
        };
      }
      return {
        ok: true,
        draft,
        kind: "file",
        normalizedMimeType:
          meta.mimeType.trim().toLowerCase() || "application/octet-stream",
      };
    }
    const hasFrameBudget =
      maxTransportFrameChars !== undefined && maxTransportFrameChars > 0;
    const validation = validateImageAttachment({
      mimeType: meta.mimeType,
      byteLength: meta.byteLength,
      ...(meta.headerBytes !== undefined
        ? { headerBytes: meta.headerBytes }
        : {}),
      ...(meta.base64Length !== undefined
        ? { base64Length: meta.base64Length }
        : {}),
      ...(hasFrameBudget
        ? {
            existingDraftBase64Chars: existingDraftBase64Chars(draft),
            draftTextChars: draft.text.length,
            maxTransportFrameChars,
          }
        : {}),
      maxSingleImageBytes,
    });
    if (!validation.ok) {
      return validation;
    }
    if (draft.attachments.length >= maxAttachmentsPerDraft) {
      return {
        ok: false,
        code: "INVALID_ATTACHMENT",
        message: "Attachment count limit exceeded",
      };
    }
    return {
      ok: true,
      draft,
      kind: "image",
      normalizedMimeType: validation.normalizedMimeType,
      ...(validation.width !== undefined ? { width: validation.width } : {}),
      ...(validation.height !== undefined ? { height: validation.height } : {}),
    };
  };

  return {
    maxDraftChars,
    maxSingleImageBytes,
    maxSingleFileBytes,
    allowFiles,
    maxAttachmentsPerDraft,
    maxSentImagePreviews,
    get maxTransportFrameChars() {
      return maxTransportFrameChars;
    },
    setMaxTransportFrameChars(chars) {
      maxTransportFrameChars = chars;
    },
    ensureSession(sessionKey) {
      ensureSession(sessionKey);
    },
    getSnapshot(sessionKey) {
      const draft = ensureSession(sessionKey);
      if (draft.cachedSnapshot !== null) {
        return draft.cachedSnapshot;
      }
      const pendingConfigIds: string[] = [];
      const optimisticConfigValues: Record<string, string | boolean> = {};
      for (const [optId, entry] of draft.configLocks) {
        pendingConfigIds.push(optId);
        optimisticConfigValues[optId] = entry.optimisticValue;
      }
      const hiddenLocked = draft.locked && draft.hideWhileLocked;
      const snap: ComposerDraftSnapshot = {
        sessionKey,
        text: hiddenLocked ? "" : draft.text,
        maxDraftChars,
        attachments: hiddenLocked
          ? []
          : draft.attachments.map(toPublicAttachment),
        queuedPrompts: draft.queue.map(toPublicQueuedPrompt),
        pendingConfigIds,
        optimisticConfigValues,
        draftEpoch: draft.draftEpoch,
        locked: draft.locked,
        recoverableSubmission: draft.recoverable
          ? {
              text: draft.recoverable.text,
              attachments:
                draft.recoverable.attachments.map(toPublicAttachment),
              errorCode: draft.recoverable.errorCode,
              errorMessage: draft.recoverable.errorMessage,
            }
          : null,
      };
      draft.cachedSnapshot = snap;
      return snap;
    },
    setText(sessionKey, nextText) {
      const draft = requireUnlockedDraft(sessionKey);
      if (draft.text === nextText) return;
      draft.text = nextText;
      draft.historyCursor = null;
      draft.savedLiveDraft = null;
      emitDraftChanged(sessionKey, draft);
    },
    recallHistory(sessionKey, direction) {
      const draft = requireUnlockedDraft(sessionKey);
      if (draft.history.length === 0) return null;
      if (direction === "previous") {
        if (draft.historyCursor === null) {
          draft.savedLiveDraft = draft.text;
          draft.historyCursor = draft.history.length - 1;
        } else if (draft.historyCursor > 0) {
          draft.historyCursor -= 1;
        } else {
          return draft.text;
        }
        draft.text = draft.history[draft.historyCursor]!;
        emitDraftChanged(sessionKey, draft);
        return draft.text;
      }
      if (draft.historyCursor === null) return null;
      if (draft.historyCursor < draft.history.length - 1) {
        draft.historyCursor += 1;
        draft.text = draft.history[draft.historyCursor]!;
      } else {
        draft.text = draft.savedLiveDraft ?? "";
        draft.historyCursor = null;
        draft.savedLiveDraft = null;
      }
      emitDraftChanged(sessionKey, draft);
      return draft.text;
    },
    canAcceptAttachment(sessionKey, meta) {
      const check = checkAttachmentAdmission(sessionKey, meta, "SESSION_BUSY");
      return check.ok ? { ok: true } : check;
    },
    addAttachment(sessionKey, input) {
      const revokePreview = onceDisposer(input.revokePreview);
      const decodedBase64Bytes = input.dataBase64
        ? computeDecodedBase64ByteLength(input.dataBase64)
        : 0;
      const effectiveBytes = Math.max(input.byteLength, decodedBase64Bytes);
      const check = checkAttachmentAdmission(
        sessionKey,
        {
          ...(input.kind !== undefined ? { kind: input.kind } : {}),
          mimeType: input.mimeType,
          byteLength: effectiveBytes,
          ...(input.headerBytes !== undefined
            ? { headerBytes: input.headerBytes }
            : {}),
          ...(input.dataBase64 !== undefined
            ? { base64Length: input.dataBase64.length }
            : {}),
        },
        "COMPOSER_LOCKED",
      );
      if (!check.ok) {
        revokePreview?.();
        throw new SessionError(check.code, check.message);
      }
      const width = check.width ?? input.width;
      const height = check.height ?? input.height;
      if (
        check.kind === "image" &&
        (width !== undefined || height !== undefined)
      ) {
        const badW =
          width !== undefined &&
          (!Number.isFinite(width) ||
            width <= 0 ||
            width > MAX_IMAGE_DIMENSION_PX);
        const badH =
          height !== undefined &&
          (!Number.isFinite(height) ||
            height <= 0 ||
            height > MAX_IMAGE_DIMENSION_PX);
        const badPixels =
          width !== undefined &&
          height !== undefined &&
          width * height > MAX_IMAGE_PIXELS;
        if (badW || badH || badPixels) {
          revokePreview?.();
          throw new SessionError(
            "IMAGE_BUDGET_EXCEEDED",
            `Image dimensions (${width ?? "?"}x${height ?? "?"}) exceed ${MAX_IMAGE_DIMENSION_PX}px / 16MP safety cap`,
          );
        }
      }
      const internal: InternalAttachment = {
        id: input.id ?? `att_${nextAttachmentSeq++}`,
        kind: check.kind,
        name: input.name,
        mimeType: check.normalizedMimeType,
        byteLength: effectiveBytes,
        ...(input.dataBase64 !== undefined
          ? { dataBase64: input.dataBase64 }
          : {}),
        ...(input.previewUrl !== undefined
          ? { previewUrl: input.previewUrl }
          : {}),
        ...(width !== undefined ? { width: width } : {}),
        ...(height !== undefined ? { height: height } : {}),
        revokePreview,
      };
      check.draft.attachments.push(internal);
      emitDraftChanged(sessionKey, check.draft);
      return toPublicAttachment(internal);
    },
    removeAttachment(sessionKey, attachmentId) {
      const draft = requireUnlockedDraft(sessionKey);
      const index = draft.attachments.findIndex(
        (attachment) => attachment.id === attachmentId,
      );
      if (index === -1) return false;
      const [removed] = draft.attachments.splice(index, 1);
      removed?.revokePreview?.();
      emitDraftChanged(sessionKey, draft);
      return true;
    },
    enqueueDraft(sessionKey, mode = "queue") {
      const draft = requireUnlockedDraft(sessionKey);
      if (!draft.text.trim() && draft.attachments.length === 0) {
        throw new SessionError(
          "INVALID_CONFIGURATION",
          "Cannot queue an empty prompt",
        );
      }
      if (draft.text.length > maxDraftChars) {
        throw new SessionError(
          "INVALID_CONFIGURATION",
          `Draft exceeds maximum length of ${maxDraftChars} characters`,
        );
      }
      if (draft.queue.length >= MAX_QUEUED_PROMPTS) {
        throw new SessionError(
          "QUEUE_LIMIT_REACHED",
          `Maximum ${MAX_QUEUED_PROMPTS} queued prompts reached`,
        );
      }
      abortInFlightActionsForEpoch(draft, draft.draftEpoch);
      const item: InternalQueuedPrompt = {
        id: `q_${nextQueueSeq++}`,
        text: draft.text,
        attachments: draft.attachments,
        mode,
        createdAt: Date.now(),
      };
      draft.queue.push(item);
      draft.text = "";
      draft.attachments = [];
      draft.draftEpoch += 1;
      emitDraftChanged(sessionKey, draft);
      return toPublicQueuedPrompt(item);
    },
    restoreQueuedPrompt(sessionKey, queueId) {
      const draft = requireUnlockedDraft(sessionKey);
      const index = draft.queue.findIndex((entry) => entry.id === queueId);
      if (index < 0 || draft.text || draft.attachments.length) return false;
      const [queued] = draft.queue.splice(index, 1);
      if (!queued) return false;
      abortInFlightActionsForEpoch(draft, draft.draftEpoch);
      draft.text = queued.text;
      draft.attachments = queued.attachments;
      draft.draftEpoch++;
      emitDraftChanged(sessionKey, draft);
      return true;
    },
    dequeueNextPrompt(sessionKey) {
      const draft = ensureSession(sessionKey);
      const next = draft.queue.shift();
      if (!next) return null;
      for (const att of next.attachments) {
        if (att.revokePreview) {
          draft.dequeuedPreviews.push(att.revokePreview);
          while (draft.dequeuedPreviews.length > maxSentImagePreviews) {
            const evicted = draft.dequeuedPreviews.shift();
            evicted?.();
          }
        }
      }
      emitDraftChanged(sessionKey, draft);
      return toPublicQueuedPrompt(next);
    },
    removeQueuedPrompt(sessionKey, queueId) {
      const draft = ensureSession(sessionKey);
      const idx = draft.queue.findIndex((q) => q.id === queueId);
      if (idx === -1) return false;
      const [removed] = draft.queue.splice(idx, 1);
      if (removed) {
        for (const att of removed.attachments) {
          att.revokePreview?.();
        }
      }
      emitDraftChanged(sessionKey, draft);
      return true;
    },
    beginConfigOptionRequest(sessionKey, optionId, optimisticValue) {
      const draft = ensureSession(sessionKey);
      const seq = nextConfigReqSeq++;
      draft.configLocks.set(optionId, { seq, optimisticValue });
      emitDraftChanged(sessionKey, draft);
      return seq;
    },
    settleConfigOptionRequest(sessionKey, optionId, requestSeq) {
      const draft = drafts.get(sessionKey);
      if (!draft) return false;
      if (draft.configLocks.get(optionId)?.seq !== requestSeq) {
        return false;
      }
      draft.configLocks.delete(optionId);
      emitDraftChanged(sessionKey, draft);
      return true;
    },
    restoreRecoverable(sessionKey) {
      const draft = requireUnlockedDraft(sessionKey);
      if (!draft.recoverable) return false;
      if (!draft.text.trim()) {
        draft.text = draft.recoverable.text;
      } else if (draft.recoverable.text.trim()) {
        draft.text = `${draft.recoverable.text}\n\n${draft.text}`;
      }
      for (const attachment of draft.recoverable.attachments) {
        if (draft.attachments.length < maxAttachmentsPerDraft) {
          draft.attachments.push(attachment);
        } else {
          attachment.revokePreview?.();
        }
      }
      draft.recoverable = null;
      emitDraftChanged(sessionKey, draft);
      return true;
    },
    discardRecoverable,
    async runAction(sessionKey, action) {
      const draft = requireUnlockedDraft(sessionKey);
      const capturedEpoch = draft.draftEpoch;
      const controller = new AbortController();
      let epochControllers = draft.inFlightActions.get(capturedEpoch);
      if (!epochControllers) {
        epochControllers = new Set();
        draft.inFlightActions.set(capturedEpoch, epochControllers);
      }
      epochControllers.add(controller);
      try {
        const result = await action({
          sessionKey,
          signal: controller.signal,
        });
        const currentDraft = drafts.get(sessionKey);
        const alive =
          !destroyed &&
          currentDraft !== undefined &&
          (options.isSessionAlive ? options.isSessionAlive(sessionKey) : true);
        if (!result) return false;
        if (
          !alive ||
          !currentDraft ||
          currentDraft.locked ||
          currentDraft.draftEpoch !== capturedEpoch
        ) {
          options.onDiagnostic?.({
            code: "COMPOSER_ACTION_STALE",
            sessionKey,
          });
          return false;
        }
        const trimmed = result.trim();
        if (!trimmed) return false;
        currentDraft.text = currentDraft.text.trim()
          ? `${currentDraft.text.replace(/\s+$/, "")}\n\n${trimmed}`
          : trimmed;
        emitDraftChanged(sessionKey, currentDraft);
        return true;
      } finally {
        const currentDraft = drafts.get(sessionKey);
        const activeControllers =
          currentDraft?.inFlightActions.get(capturedEpoch);
        if (activeControllers) {
          activeControllers.delete(controller);
          if (activeControllers.size === 0) {
            currentDraft?.inFlightActions.delete(capturedEpoch);
          }
        }
      }
    },
    beginSend(sessionKey, sendOptions) {
      const draft = requireUnlockedDraft(sessionKey);
      if (draft.text.length > maxDraftChars) {
        throw new SessionError(
          "INVALID_CONFIGURATION",
          `Draft exceeds maximum length of ${maxDraftChars} characters`,
        );
      }
      draft.locked = true;
      draft.hideWhileLocked = Boolean(sendOptions?.hideWhileLocked);
      abortInFlightActionsForEpoch(draft, draft.draftEpoch);
      emitDraftChanged(sessionKey, draft);
      return {
        text: draft.text,
        attachments: draft.attachments.map(toPublicAttachment),
        draftEpoch: draft.draftEpoch,
      };
    },
    abortSend(sessionKey, failure) {
      const draft = drafts.get(sessionKey);
      if (!draft) return;
      draft.locked = false;
      draft.hideWhileLocked = false;
      draft.draftEpoch += 1;
      if (failure?.definitelyNotDelivered && failure.moveToRecoverable) {
        discardRecoverable(sessionKey);
        draft.recoverable = {
          text: draft.text,
          attachments: draft.attachments,
          errorCode: failure.errorCode,
          errorMessage: failure.errorMessage,
        };
        draft.text = "";
        draft.attachments = [];
      }
      emitDraftChanged(sessionKey, draft);
    },
    commitSend(sessionKey, sentMessageItemId) {
      const draft = drafts.get(sessionKey);
      if (!draft) return [];
      discardRecoverable(sessionKey);
      recordHistoryEntry(draft, draft.text);
      const committed = draft.attachments.map(toPublicAttachment);
      for (const attachment of draft.attachments) {
        if (attachment.previewUrl || attachment.revokePreview) {
          trackSentImagePreview({
            id: attachment.id,
            sessionKey,
            itemId: sentMessageItemId,
            revokePreview: attachment.revokePreview,
          });
        }
      }
      draft.text = "";
      draft.attachments = [];
      draft.locked = false;
      draft.hideWhileLocked = false;
      draft.draftEpoch += 1;
      emitDraftChanged(sessionKey, draft);
      return committed;
    },
    resetDraft,
    deleteSession,
    releaseSentImagesForItem(sessionKey, itemId) {
      releaseSentImagesWhere(
        (image) => image.sessionKey === sessionKey && image.itemId === itemId,
      );
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const sessionKey of [...drafts.keys()]) {
        deleteSession(sessionKey);
      }
      for (const image of sentImagePreviews.splice(0)) {
        image.revokePreview?.();
      }
    },
  };
}

export const ComposerManager = function (
  this: unknown,
  options?: ComposerManagerOptions,
): ComposerManager {
  return createComposerManager(options);
} as unknown as {
  new (options?: ComposerManagerOptions): ComposerManager;
};
