export interface RgbaColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
  readonly hex: string;
  readonly css: string;
}

const HEX_RE =
  /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const RGB_COMMA_RE =
  /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([0-9]*\.?[0-9]+%?))?\s*\)$/i;
const RGB_SPACE_RE =
  /^rgba?\(\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})(?:\s*\/\s*([0-9]*\.?[0-9]+%?))?\s*\)$/i;

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function clampUnit(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function toHexByte(n: number): string {
  return clampByte(n).toString(16).padStart(2, "0");
}

function formatHex(r: number, g: number, b: number): string {
  return `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`;
}

function parseAlpha(raw: string | undefined): number | null {
  if (raw === undefined) return 1;
  if (raw.endsWith("%")) {
    const pct = Number(raw.slice(0, -1));
    return Number.isFinite(pct) && pct >= 0 && pct <= 100 ? pct / 100 : null;
  }
  const val = Number(raw);
  return Number.isFinite(val) && val >= 0 && val <= 1 ? val : null;
}

export function parseDesignColor(raw: string): RgbaColor | null {
  const trimmed = raw.trim();
  if (trimmed.toLowerCase() === "transparent") {
    return { r: 0, g: 0, b: 0, a: 0, hex: "#000000", css: "transparent" };
  }

  const hexMatch = HEX_RE.exec(trimmed);
  if (hexMatch) {
    const h = hexMatch[1]!;
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 1;
    if (h.length === 3 || h.length === 4) {
      r = parseInt(h[0]! + h[0]!, 16);
      g = parseInt(h[1]! + h[1]!, 16);
      b = parseInt(h[2]! + h[2]!, 16);
      if (h.length === 4) a = parseInt(h[3]! + h[3]!, 16) / 255;
    } else {
      r = parseInt(h.slice(0, 2), 16);
      g = parseInt(h.slice(2, 4), 16);
      b = parseInt(h.slice(4, 6), 16);
      if (h.length === 8) a = parseInt(h.slice(6, 8), 16) / 255;
    }
    const hex = formatHex(r, g, b);
    const alpha = Math.round(a * 10000) / 10000;
    return {
      r,
      g,
      b,
      a: alpha,
      hex,
      css: alpha < 1 ? `rgba(${r}, ${g}, ${b}, ${alpha})` : hex,
    };
  }

  const rgbMatch = RGB_COMMA_RE.exec(trimmed) ?? RGB_SPACE_RE.exec(trimmed);
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    if (r > 255 || g > 255 || b > 255) return null;
    const a = parseAlpha(rgbMatch[4]);
    if (a === null) return null;
    const hex = formatHex(r, g, b);
    const alpha = Math.round(a * 10000) / 10000;
    return {
      r,
      g,
      b,
      a: alpha,
      hex,
      css: alpha < 1 ? `rgba(${r}, ${g}, ${b}, ${alpha})` : hex,
    };
  }

  return null;
}

export function compositeOver(fg: RgbaColor, bg: RgbaColor): RgbaColor {
  if (fg.a >= 1) return fg;
  const outA = fg.a + bg.a * (1 - fg.a);
  if (outA <= 0) {
    return { r: 0, g: 0, b: 0, a: 0, hex: "#000000", css: "transparent" };
  }
  const r = clampByte((fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / outA);
  const g = clampByte((fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / outA);
  const b = clampByte((fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / outA);
  const a = clampUnit(Math.round(outA * 10000) / 10000);
  const hex = formatHex(r, g, b);
  return {
    r,
    g,
    b,
    a,
    hex,
    css: a < 1 ? `rgba(${r}, ${g}, ${b}, ${a})` : hex,
  };
}

function linearizeChannel(byte: number): number {
  const s = byte / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(color: RgbaColor): number {
  return (
    0.2126 * linearizeChannel(color.r) +
    0.7152 * linearizeChannel(color.g) +
    0.0722 * linearizeChannel(color.b)
  );
}

export function contrastRatio(fg: RgbaColor, bg: RgbaColor): number {
  const resolvedFg = fg.a < 1 ? compositeOver(fg, bg) : fg;
  const l1 = relativeLuminance(resolvedFg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}
