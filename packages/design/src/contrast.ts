import {
  compositeOver,
  contrastRatio,
  parseDesignColor,
  relativeLuminance,
  type RgbaColor,
} from "./color.js";

export interface ContrastRail {
  readonly foreground: string;
  readonly background: string;
  readonly compositeBackgroundOver?: string;
  readonly minRatio: number;
  readonly category: "text-aaa" | "text-aa" | "ui-boundary";
}

export interface ContrastViolation {
  readonly mode: "light" | "dark";
  readonly rule: string;
  readonly actual: number;
  readonly expected: string;
}

const LAYERED_READING_SURFACES = [
  "surface-input",
  "surface-code-banner",
  "surface-layer-1",
  "surface-layer-2",
] as const;

const READING_SURFACES = [
  ...LAYERED_READING_SURFACES,
  "surface-base",
  "surface-module",
  "surface-bubble",
  "surface-code",
  "surface-menu",
] as const;

const STATE_FAMILIES = ["info", "success", "warn", "danger", "done"] as const;

export const DEFAULT_CONTRAST_RAILS: readonly ContrastRail[] = [
  ...READING_SURFACES.map((bg): ContrastRail => ({
    foreground: "ink-primary",
    background: bg,
    ...(bg === "surface-menu"
      ? { compositeBackgroundOver: "surface-base" }
      : {}),
    minRatio: 7.0,
    category: "text-aaa",
  })),
  ...(["ink-secondary", "ink-tertiary", "ink-link"] as const).flatMap((fg) =>
    READING_SURFACES.map((bg): ContrastRail => ({
      foreground: fg,
      background: bg,
      ...(bg === "surface-menu"
        ? { compositeBackgroundOver: "surface-base" }
        : {}),
      minRatio: 4.5,
      category: "text-aa",
    })),
  ),
  ...(
    [
      ...LAYERED_READING_SURFACES,
      "surface-base",
      "surface-module",
      "surface-code",
    ] as const
  ).map((bg): ContrastRail => ({
    foreground: "ink-muted",
    background: bg,
    minRatio: 4.5,
    category: "text-aa",
  })),
  {
    foreground: "ink-on-accent",
    background: "accent-solid",
    minRatio: 7.0,
    category: "text-aaa",
  },
  ...STATE_FAMILIES.flatMap((family) =>
    (["surface-base", "surface-module"] as const).map(
      (backdrop): ContrastRail => ({
        foreground: `state-${family}-fg`,
        background: `state-${family}-bg`,
        compositeBackgroundOver: backdrop,
        minRatio: 4.5,
        category: "text-aa",
      }),
    ),
  ),
  ...(["border-l4", "focus-ring"] as const).flatMap((stroke) =>
    (["surface-base", "surface-input", "surface-module"] as const).map(
      (bg): ContrastRail => ({
        foreground: stroke,
        background: bg,
        minRatio: 3.0,
        category: "ui-boundary",
      }),
    ),
  ),
];

export function validateSemanticContrast(
  baseModeColors: Readonly<Record<string, RgbaColor>>,
  mode: "light" | "dark",
  overrides: Readonly<Record<string, string>> = {},
  rails: readonly ContrastRail[] = DEFAULT_CONTRAST_RAILS,
): ContrastViolation[] {
  const violations: ContrastViolation[] = [];
  const resolved: Record<string, RgbaColor> = { ...baseModeColors };

  for (const [role, rawColor] of Object.entries(overrides)) {
    if (!Object.prototype.hasOwnProperty.call(baseModeColors, role)) {
      violations.push({
        mode,
        rule: `override:${role}`,
        actual: 0,
        expected: "known semantic color role",
      });
      continue;
    }
    const parsed = parseDesignColor(rawColor);
    if (!parsed) {
      violations.push({
        mode,
        rule: `override:${role}`,
        actual: 0,
        expected: `valid CSS color (got "${rawColor}")`,
      });
      continue;
    }
    resolved[role] = parsed;
  }

  const modeCanvas =
    mode === "light"
      ? parseDesignColor("#ffffff")!
      : parseDesignColor("#0b0e14")!;

  const rawBaseBackdrop = resolved["surface-base"] ?? modeCanvas;
  const baseBackdrop =
    rawBaseBackdrop.a < 1
      ? compositeOver(rawBaseBackdrop, modeCanvas)
      : rawBaseBackdrop;

  const resolveSurfaceBackdrop = (roleName: string): RgbaColor => {
    if (roleName === "surface-base") return baseBackdrop;
    const raw = resolved[roleName];
    if (!raw) return baseBackdrop;
    return raw.a < 1 ? compositeOver(raw, baseBackdrop) : raw;
  };

  for (const surfaceKey of ["surface-base", "surface-module"] as const) {
    if (!resolved[surfaceKey]) continue;
    const surface = resolveSurfaceBackdrop(surfaceKey);
    const lum = relativeLuminance(surface);
    if (mode === "light" && lum < 0.72) {
      violations.push({
        mode,
        rule: `luminance:${surfaceKey}`,
        actual: Math.round(lum * 1000) / 1000,
        expected: ">= 0.72 for light reading surface",
      });
    } else if (mode === "dark" && lum > 0.08) {
      violations.push({
        mode,
        rule: `luminance:${surfaceKey}`,
        actual: Math.round(lum * 1000) / 1000,
        expected: "<= 0.08 for dark reading surface",
      });
    }
  }

  for (const rail of rails) {
    const fg = resolved[rail.foreground];
    const rawBg = resolved[rail.background];
    if (!fg || !rawBg) {
      violations.push({
        mode,
        rule: `${rail.foreground} on ${rail.background}`,
        actual: 0,
        expected: "both semantic roles defined",
      });
      continue;
    }
    const effectiveBg = rail.compositeBackgroundOver
      ? rawBg.a < 1
        ? compositeOver(
            rawBg,
            resolveSurfaceBackdrop(rail.compositeBackgroundOver),
          )
        : rawBg
      : resolveSurfaceBackdrop(rail.background);
    const effectiveFg = fg.a < 1 ? compositeOver(fg, effectiveBg) : fg;
    const rawRatio = contrastRatio(effectiveFg, effectiveBg);
    if (rawRatio < rail.minRatio) {
      violations.push({
        mode,
        rule: `${rail.foreground} on ${rail.background}${rail.compositeBackgroundOver ? ` (over ${rail.compositeBackgroundOver})` : ""}`,
        actual: Math.round(rawRatio * 100) / 100,
        expected: `>= ${rail.minRatio}:1 (${rail.category})`,
      });
    }
  }

  return violations;
}
