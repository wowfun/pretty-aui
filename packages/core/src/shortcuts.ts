import { isComposingKeyEvent, isModifierOnlyKey } from "./dom-base.js";
import { matchPreparedFuzzy, prepareFuzzyQuery } from "./fuzzy.js";

export type ShortcutModifier = "ctrl" | "alt" | "shift" | "meta";

export type ShortcutPlatform = "macos" | "windows" | "linux";

export interface ParsedShortcutBinding {
  readonly modifiers: readonly ShortcutModifier[];
  readonly key: string;
  readonly canonical: string;
}

export interface ShortcutCommandSpec {
  readonly id: string;
  readonly label: string;
  readonly group?: string;
  readonly description?: string;
  readonly aliases?: readonly string[];
  readonly binding: string | null;
  readonly defaultBinding: string | null;
  readonly editable?: boolean;
  readonly allowClear?: boolean;
  readonly requireModifier?: boolean;
}

export interface ShortcutCaptureOptions {
  readonly requireModifier?: boolean;
  readonly allowBareFunctionKeys?: boolean;
  /**
   * Controls browser-reserved shortcut blocking (`"web"` blocks tab/window/reload/devtools keys
   * like `Ctrl+W`, `Ctrl+T`, `Ctrl+N`, `Ctrl+R`, `F5`, `F11`, `F12`; `"desktop"` allows host
   * desktop shells to reclaim them). Defaults to `"web"`.
   */
  readonly hostEnvironment?: "web" | "desktop";
  /** Additional canonical or raw bindings to reject as `"reserved-key"`. */
  readonly reservedBindings?: readonly string[];
  /** Target platform used when resolving `Mod`/`CmdOrCtrl` in `reservedBindings`. */
  readonly platform?: ShortcutPlatform;
}

export type ShortcutCaptureResult =
  | {
      readonly status: "captured";
      readonly binding: string;
      readonly parsed: ParsedShortcutBinding;
    }
  | {
      readonly status: "ignore";
      readonly reason:
        "composing" | "modifier-only" | "alt-graph" | "dead-key" | "repeat";
    }
  | {
      readonly status: "invalid";
      readonly reason: "unsupported-key" | "modifier-required" | "reserved-key";
    };

const MODIFIER_ORDER: readonly ShortcutModifier[] = [
  "ctrl",
  "alt",
  "shift",
  "meta",
];

const CANONICAL_MODIFIER_LABEL: Record<ShortcutModifier, string> = {
  ctrl: "Ctrl",
  alt: "Alt",
  shift: "Shift",
  meta: "Meta",
};

const ARIA_MODIFIER_LABEL: Record<ShortcutModifier, string> = {
  ctrl: "Control",
  alt: "Alt",
  shift: "Shift",
  meta: "Meta",
};

const MODIFIER_ALIASES: Record<string, ShortcutModifier> = {
  ctrl: "ctrl",
  control: "ctrl",
  ctl: "ctrl",
  alt: "alt",
  option: "alt",
  opt: "alt",
  shift: "shift",
  meta: "meta",
  cmd: "meta",
  command: "meta",
  super: "meta",
  win: "meta",
  os: "meta",
};

const CODE_TO_CANONICAL_KEY: Record<string, string> = {
  Space: "Space",
  Enter: "Enter",
  NumpadEnter: "Enter",
  Tab: "Tab",
  Escape: "Escape",
  Backspace: "Backspace",
  Delete: "Delete",
  Insert: "Insert",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  Comma: ",",
  Period: ".",
  NumpadDecimal: ".",
  Slash: "/",
  NumpadDivide: "/",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Minus: "-",
  NumpadSubtract: "-",
  Equal: "=",
  NumpadAdd: "=",
  NumpadMultiply: "*",
  Backquote: "`",
};

const KEY_ALIASES: Record<string, string> = {
  " ": "Space",
  space: "Space",
  spacebar: "Space",
  enter: "Enter",
  return: "Enter",
  esc: "Escape",
  escape: "Escape",
  tab: "Tab",
  backspace: "Backspace",
  del: "Delete",
  delete: "Delete",
  ins: "Insert",
  insert: "Insert",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pgup: "PageUp",
  pagedown: "PageDown",
  pgdn: "PageDown",
  up: "ArrowUp",
  arrowup: "ArrowUp",
  down: "ArrowDown",
  arrowdown: "ArrowDown",
  left: "ArrowLeft",
  arrowleft: "ArrowLeft",
  right: "ArrowRight",
  arrowright: "ArrowRight",
  comma: ",",
  ",": ",",
  period: ".",
  ".": ".",
  slash: "/",
  "/": "/",
  semicolon: ";",
  ";": ";",
  quote: "'",
  "'": "'",
  bracketleft: "[",
  "[": "[",
  bracketright: "]",
  "]": "]",
  backslash: "\\",
  "\\": "\\",
  minus: "-",
  "-": "-",
  equal: "=",
  equals: "=",
  "=": "=",
  plus: "=",
  "+": "=",
  "*": "*",
  multiply: "*",
  backquote: "`",
  "`": "`",
};

const WEB_RESERVED_BINDINGS = /* @__PURE__ */ new Set([
  "Ctrl+W",
  "Meta+W",
  "Ctrl+Shift+W",
  "Meta+Shift+W",
  "Ctrl+T",
  "Meta+T",
  "Ctrl+N",
  "Meta+N",
  "Ctrl+Shift+N",
  "Meta+Shift+N",
  "Ctrl+Shift+T",
  "Meta+Shift+T",
  "Ctrl+R",
  "Meta+R",
  "Ctrl+Shift+R",
  "Meta+Shift+R",
  "Ctrl+L",
  "Meta+L",
  "Ctrl+Q",
  "Meta+Q",
  "Ctrl+Shift+I",
  "Meta+Alt+I",
  "Alt+F4",
  "Ctrl+Tab",
  "Ctrl+Shift+Tab",
  "F5",
  "F11",
  "F12",
]);

const LOWERCASE_MODIFIER_KEYS = /* @__PURE__ */ new Set([
  "control",
  "shift",
  "alt",
  "meta",
  "os",
  "altgraph",
  "capslock",
  "numlock",
  "scrolllock",
  "fn",
  "fnlock",
  "symbol",
  "symbollock",
]);

const KEY_DISPLAY_DEFAULT: Record<string, string> = {
  Enter: "↵",
  Escape: "Esc",
  Backspace: "Backspace",
  Delete: "Del",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Space: "Space",
  Tab: "Tab",
};

const KEY_DISPLAY_MACOS: Record<string, string> = {
  ...KEY_DISPLAY_DEFAULT,
  Backspace: "⌫",
  Delete: "⌦",
};

function getOwnValue<T>(
  table: Readonly<Record<string, T>>,
  key: string,
): T | undefined {
  return Object.prototype.hasOwnProperty.call(table, key)
    ? table[key]
    : undefined;
}

function isFunctionKey(canonicalKey: string): boolean {
  return /^F([1-9]|1[0-9]|2[0-4])$/.test(canonicalKey);
}

function mapCodeToKey(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) {
    return code.slice(3);
  }
  if (/^Digit[0-9]$/.test(code)) {
    return code.slice(5);
  }
  if (/^Numpad[0-9]$/.test(code)) {
    return code.slice(6);
  }
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) {
    return code;
  }
  return getOwnValue(CODE_TO_CANONICAL_KEY, code) ?? null;
}

/**
 * Detects the active desktop platform for shortcut keycap display without touching globals at import time.
 */
export function detectShortcutPlatform(
  nav?: { readonly platform?: string; readonly userAgent?: string } | null,
): ShortcutPlatform {
  const source = nav ?? (typeof navigator !== "undefined" ? navigator : null);
  const hint =
    `${source?.platform ?? ""} ${source?.userAgent ?? ""}`.toLowerCase();
  if (hint.includes("mac")) return "macos";
  if (hint.includes("win")) return "windows";
  return "linux";
}

/**
 * Normalizes a DOM KeyboardEvent key/code pair or stored key token into a canonical key name.
 * Prefers `rawKey` for unambiguous ASCII letters, digits, punctuation, and named keys so non-US
 * Latin layouts (AZERTY/QWERTZ/Dvorak/Colemak) preserve their logical keys, falling back to
 * physical `code` for shifted symbols, macOS Option-composed glyphs, or non-Latin keyboard layouts.
 */
export function normalizeShortcutKey(
  rawKey: string,
  code?: string,
): string | null {
  if (isModifierOnlyKey(rawKey)) return null;

  const trimmed = rawKey === " " ? " " : rawKey.trim();
  if (trimmed) {
    const lower = trimmed.toLowerCase();
    if (LOWERCASE_MODIFIER_KEYS.has(lower)) return null;

    const mappedAlias = getOwnValue(KEY_ALIASES, lower);
    if (mappedAlias) return mappedAlias;

    if (/^[a-zA-Z]$/.test(trimmed)) {
      return trimmed.toUpperCase();
    }
    if (/^[0-9]$/.test(trimmed)) {
      return trimmed;
    }
    if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(trimmed)) {
      return trimmed.toUpperCase();
    }
  }

  if (code) {
    return mapCodeToKey(code);
  }

  return null;
}

function buildCanonicalBinding(
  modifiers: readonly ShortcutModifier[],
  key: string,
): ParsedShortcutBinding {
  const ordered = MODIFIER_ORDER.filter((m) => modifiers.includes(m));
  const parts = ordered.map((m) => CANONICAL_MODIFIER_LABEL[m]);
  parts.push(key);
  return {
    modifiers: ordered,
    key,
    canonical: parts.join("+"),
  };
}

/**
 * Parses an accelerator string (for example `"Alt+Space"`, `"Ctrl+Shift+K"`, `"Ctrl+,"`,
 * `"Ctrl++"`) into canonical ordered modifiers and key name.
 */
export function parseShortcutBinding(
  binding: string | null | undefined,
  platform?: ShortcutPlatform,
): ParsedShortcutBinding | null {
  if (!binding) return null;
  const trimmed = binding.trim();
  if (!trimmed) return null;

  // Normalize standalone "+" or trailing "+ +" / "++" into the canonical "Plus" token before split.
  const normalizedInput =
    trimmed === "+" ? "Plus" : trimmed.replace(/\+\s*\+$/, "+Plus");
  const rawTokens = normalizedInput.split("+").map((t) => t.trim());
  if (rawTokens.some((t) => t.length === 0)) {
    return null;
  }

  const modifiers: ShortcutModifier[] = [];
  let keyToken: string | null = null;
  const resolvedPlatform = platform ?? "windows";

  for (const rawToken of rawTokens) {
    const lower = rawToken.toLowerCase();
    if (
      lower === "cmdorctrl" ||
      lower === "commandorcontrol" ||
      lower === "mod"
    ) {
      const mod: ShortcutModifier =
        resolvedPlatform === "macos" ? "meta" : "ctrl";
      if (!modifiers.includes(mod)) modifiers.push(mod);
      continue;
    }
    const mod = getOwnValue(MODIFIER_ALIASES, lower);
    if (mod) {
      if (!modifiers.includes(mod)) modifiers.push(mod);
      continue;
    }
    if (keyToken !== null) {
      return null;
    }
    keyToken = rawToken;
  }

  if (!keyToken) return null;
  const normalizedKey = normalizeShortcutKey(keyToken);
  if (!normalizedKey) return null;

  return buildCanonicalBinding(modifiers, normalizedKey);
}

/**
 * Normalizes a shortcut binding string to canonical form, or returns `null` if invalid/empty.
 */
export function normalizeShortcutBinding(
  binding: string | null | undefined,
  platform?: ShortcutPlatform,
): string | null {
  return parseShortcutBinding(binding, platform)?.canonical ?? null;
}

/**
 * Formats a shortcut binding into display keycap tokens for the target platform.
 */
export function formatShortcutTokens(
  binding: string | null | undefined,
  platform: ShortcutPlatform = "windows",
): string[] {
  const parsed = parseShortcutBinding(binding, platform);
  if (!parsed) return [];

  const tokens: string[] = [];
  for (const mod of parsed.modifiers) {
    if (platform === "macos") {
      if (mod === "ctrl") tokens.push("⌃");
      else if (mod === "alt") tokens.push("⌥");
      else if (mod === "shift") tokens.push("⇧");
      else tokens.push("⌘");
    } else {
      if (mod === "ctrl") tokens.push("Ctrl");
      else if (mod === "alt") tokens.push("Alt");
      else if (mod === "shift") tokens.push("Shift");
      else tokens.push(platform === "windows" ? "Win" : "Super");
    }
  }

  const keyDisplayMap =
    platform === "macos" ? KEY_DISPLAY_MACOS : KEY_DISPLAY_DEFAULT;
  tokens.push(getOwnValue(keyDisplayMap, parsed.key) ?? parsed.key);
  return tokens;
}

/**
 * Formats a shortcut binding as a compact hint string (for example `"Shift ↵"` or `"Ctrl ,"`).
 */
export function formatShortcutHint(
  binding: string | null | undefined,
  platform: ShortcutPlatform = "windows",
): string {
  const tokens = formatShortcutTokens(binding, platform);
  if (tokens.length === 0) return "";
  return platform === "macos" ? tokens.join("") : tokens.join(" ");
}

/**
 * Formats a shortcut binding for the HTML `aria-keyshortcuts` attribute.
 */
export function formatAriaKeyShortcuts(
  binding: string | null | undefined,
  platform?: ShortcutPlatform,
): string | undefined {
  const parsed = parseShortcutBinding(binding, platform);
  if (!parsed) return undefined;
  const parts = parsed.modifiers.map((m) => ARIA_MODIFIER_LABEL[m]);
  parts.push(parsed.key);
  return parts.join("+");
}

/**
 * Captures and validates a shortcut binding from a DOM `KeyboardEvent`.
 */
export function captureShortcutFromKeyboardEvent(
  event: KeyboardEvent,
  options?: ShortcutCaptureOptions,
): ShortcutCaptureResult {
  if (isComposingKeyEvent(event)) {
    return { status: "ignore", reason: "composing" };
  }
  if (event.repeat) {
    return { status: "ignore", reason: "repeat" };
  }
  // Ignore real AltGr (Linux sets AltGraph with !altKey; Windows synthesizes Ctrl+Alt with AltGraph).
  // Guards against happy-dom's quirk where getModifierState("AltGraph") returns true for plain Alt.
  const isAltGraph =
    event.key === "AltGraph" ||
    (typeof event.getModifierState === "function" &&
      event.getModifierState("AltGraph") &&
      (!event.altKey || event.ctrlKey));
  if (isAltGraph) {
    return { status: "ignore", reason: "alt-graph" };
  }
  if (event.key === "Dead") {
    return { status: "ignore", reason: "dead-key" };
  }

  if (
    /^(Control|Alt|Shift|Meta)(Left|Right)$/.test(event.code) ||
    isModifierOnlyKey(event.key) ||
    LOWERCASE_MODIFIER_KEYS.has(event.key.toLowerCase())
  ) {
    return { status: "ignore", reason: "modifier-only" };
  }

  const modifiers: ShortcutModifier[] = [];
  if (event.ctrlKey) modifiers.push("ctrl");
  if (event.altKey) modifiers.push("alt");
  if (event.shiftKey) modifiers.push("shift");
  if (event.metaKey) modifiers.push("meta");

  const key = normalizeShortcutKey(event.key, event.code);
  if (!key) {
    return { status: "invalid", reason: "unsupported-key" };
  }

  const isBareEscape = modifiers.length === 0 && key === "Escape";
  const isNavTab =
    key === "Tab" &&
    (modifiers.length === 0 ||
      (modifiers.length === 1 && modifiers[0] === "shift"));
  if (isBareEscape || isNavTab) {
    return { status: "invalid", reason: "reserved-key" };
  }

  const requireModifier = options?.requireModifier ?? false;
  const allowBareFunctionKeys = options?.allowBareFunctionKeys ?? true;
  if (
    requireModifier &&
    modifiers.length === 0 &&
    !(allowBareFunctionKeys && isFunctionKey(key))
  ) {
    return { status: "invalid", reason: "modifier-required" };
  }

  const parsed = buildCanonicalBinding(modifiers, key);
  const hostEnvironment = options?.hostEnvironment ?? "web";
  if (
    hostEnvironment !== "desktop" &&
    WEB_RESERVED_BINDINGS.has(parsed.canonical)
  ) {
    return { status: "invalid", reason: "reserved-key" };
  }
  if (options?.reservedBindings) {
    for (const rawReserved of options.reservedBindings) {
      if (
        normalizeShortcutBinding(rawReserved, options.platform) ===
        parsed.canonical
      ) {
        return { status: "invalid", reason: "reserved-key" };
      }
    }
  }
  return {
    status: "captured",
    binding: parsed.canonical,
    parsed,
  };
}

/**
 * Returns `true` when a DOM `KeyboardEvent` matches a stored or pre-parsed shortcut binding.
 */
export function matchesShortcutEvent(
  binding: string | ParsedShortcutBinding | null | undefined,
  event: KeyboardEvent,
  platform?: ShortcutPlatform,
): boolean {
  if (!binding || isComposingKeyEvent(event)) return false;
  const parsed =
    typeof binding === "string"
      ? parseShortcutBinding(binding, platform)
      : binding;
  if (!parsed) return false;

  const wantCtrl = parsed.modifiers.includes("ctrl");
  const wantAlt = parsed.modifiers.includes("alt");
  const wantShift = parsed.modifiers.includes("shift");
  const wantMeta = parsed.modifiers.includes("meta");

  if (
    event.ctrlKey !== wantCtrl ||
    event.altKey !== wantAlt ||
    event.metaKey !== wantMeta
  ) {
    return false;
  }

  // On US/ISO layouts, producing "+" (canonicalized as "=" for Ctrl++ zoom accelerators) requires Shift.
  const isShiftedPlusAlias =
    parsed.key === "=" && !wantShift && event.shiftKey && event.key === "+";
  if (event.shiftKey !== wantShift && !isShiftedPlusAlias) {
    return false;
  }

  const actualKey = normalizeShortcutKey(event.key, event.code);
  return actualKey === parsed.key;
}

/**
 * Finds other shortcut commands that already claim `candidateBinding`.
 */
export function findShortcutConflicts(
  commands: readonly ShortcutCommandSpec[],
  targetId: string,
  candidateBinding: string | null,
  platform?: ShortcutPlatform,
): ShortcutCommandSpec[] {
  const normalizedCandidate = normalizeShortcutBinding(
    candidateBinding,
    platform,
  );
  if (!normalizedCandidate) return [];
  return commands.filter(
    (cmd) =>
      cmd.id !== targetId &&
      normalizeShortcutBinding(cmd.binding, platform) === normalizedCandidate,
  );
}

/**
 * Counts editable shortcut commands whose effective binding differs from their default binding.
 */
export function countModifiedShortcuts(
  commands: readonly ShortcutCommandSpec[],
  platform?: ShortcutPlatform,
): number {
  let count = 0;
  for (const cmd of commands) {
    if (cmd.editable === false) continue;
    const current = normalizeShortcutBinding(cmd.binding, platform);
    const fallback = normalizeShortcutBinding(cmd.defaultBinding, platform);
    if (current !== fallback) {
      count += 1;
    }
  }
  return count;
}

/**
 * Filters shortcut commands against a free-text query matching command labels, descriptions,
 * groups, aliases, raw bindings, and formatted platform keycaps.
 */
export function filterShortcutCommands(
  commands: readonly ShortcutCommandSpec[],
  query: string,
  platform: ShortcutPlatform = "windows",
): ShortcutCommandSpec[] {
  const prepared = prepareFuzzyQuery(query);
  if (!prepared) return [...commands];

  const scored: {
    readonly command: ShortcutCommandSpec;
    readonly score: number;
    readonly index: number;
  }[] = [];

  for (let i = 0; i < commands.length; i += 1) {
    const command = commands[i]!;
    const tokens = formatShortcutTokens(command.binding, platform);
    const weightedCandidates: ReadonlyArray<readonly [string, number]> = [
      [command.label, 0],
      ...(command.aliases ?? []).map((a) => [a, 15] as const),
      ...(command.description ? [[command.description, 15] as const] : []),
      ...(command.group ? [[command.group, 25] as const] : []),
      [command.id, 40],
      ...(command.binding ? [[command.binding, 40] as const] : []),
      ...(tokens.length > 0
        ? [[tokens.join("+"), 40] as const, [tokens.join(" "), 40] as const]
        : [["unbound", 40] as const]),
    ];

    let bestScore = Number.NEGATIVE_INFINITY;
    for (const [candidate, penalty] of weightedCandidates) {
      const m = matchPreparedFuzzy(prepared, candidate, true, 0);
      if (m) {
        const adjusted = m.score - penalty;
        if (adjusted > bestScore) {
          bestScore = adjusted;
        }
      }
    }
    if (bestScore > Number.NEGATIVE_INFINITY) {
      scored.push({ command, score: bestScore, index: i });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((entry) => entry.command);
}
