import type { RgbaColor } from "./color.js";
import type {
  DimensionValue,
  MotionToken,
  NormalizedDesignSystem,
  TypographyToken,
} from "./model.js";

export const DTCG_FORMAT_SCHEMA =
  "https://www.designtokens.org/schemas/2025.10/format.json" as const;

export interface DtcgColorValue {
  readonly colorSpace: "srgb";
  readonly components: readonly [number, number, number];
  readonly hex: string;
  readonly alpha?: number;
}

export interface DtcgDimensionValue {
  readonly value: number;
  readonly unit: "px" | "rem";
}

export interface DtcgDurationValue {
  readonly value: number;
  readonly unit: "ms";
}

export interface DtcgArtifacts {
  readonly light: Record<string, unknown>;
  readonly dark: Record<string, unknown>;
  readonly resolver: Record<string, unknown>;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function toDtcgColor(color: RgbaColor): DtcgColorValue {
  return {
    colorSpace: "srgb",
    components: [
      round4(color.r / 255),
      round4(color.g / 255),
      round4(color.b / 255),
    ],
    hex: color.hex,
    ...(color.a < 1 ? { alpha: round4(color.a) } : {}),
  };
}

function toDtcgDimension(dim: DimensionValue): DtcgDimensionValue {
  return { value: dim.value, unit: dim.unit };
}

function toDtcgTypography(typo: TypographyToken): Record<string, unknown> {
  return {
    fontFamily: typo.fontFamily
      .split(",")
      .map((part) => part.trim().replace(/^['"]|['"]$/g, ""))
      .filter(Boolean),
    fontSize: toDtcgDimension(typo.fontSize),
    fontWeight: typo.fontWeight,
    lineHeight: typo.lineHeight,
    letterSpacing: toDtcgDimension(typo.letterSpacing),
  };
}

function toDtcgTransition(motion: MotionToken): Record<string, unknown> {
  return {
    duration: {
      value: motion.duration.value,
      unit: "ms",
    } satisfies DtcgDurationValue,
    delay: {
      value: motion.delay.value,
      unit: "ms",
    } satisfies DtcgDurationValue,
    timingFunction: [...motion.timingFunction],
  };
}

function setNestedDtcgToken(
  group: Record<string, unknown>,
  dotPath: string,
  tokenObj: Record<string, unknown>,
): void {
  if (!dotPath.includes(".")) {
    group[dotPath] = tokenObj;
    return;
  }
  const parts = dotPath.split(".");
  let cursor = group;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const seg = parts[i]!;
    const existing = cursor[seg];
    if (
      typeof existing === "object" &&
      existing !== null &&
      !Array.isArray(existing) &&
      !("$value" in existing)
    ) {
      cursor = existing as Record<string, unknown>;
    } else {
      const next: Record<string, unknown> = {};
      cursor[seg] = next;
      cursor = next;
    }
  }
  cursor[parts[parts.length - 1]!] = tokenObj;
}

function buildModeDocument(
  model: NormalizedDesignSystem,
  mode: "light" | "dark",
): Record<string, unknown> {
  const modeColors = model.modes[mode];
  const colorGroup: Record<string, unknown> = { $type: "color" };
  for (const [role, rgba] of Object.entries(modeColors)) {
    setNestedDtcgToken(colorGroup, role, { $value: toDtcgColor(rgba) });
  }

  const paletteGroup: Record<string, unknown> = { $type: "color" };
  for (const [name, rgba] of Object.entries(model.palette)) {
    setNestedDtcgToken(paletteGroup, name, { $value: toDtcgColor(rgba) });
  }

  const roundedGroup: Record<string, unknown> = { $type: "dimension" };
  for (const [level, dim] of Object.entries(model.rounded)) {
    setNestedDtcgToken(roundedGroup, level, { $value: toDtcgDimension(dim) });
  }

  const spacingGroup: Record<string, unknown> = { $type: "dimension" };
  for (const [level, dim] of Object.entries(model.spacing)) {
    setNestedDtcgToken(spacingGroup, level, { $value: toDtcgDimension(dim) });
  }

  const typographyGroup: Record<string, unknown> = { $type: "typography" };
  for (const [role, typo] of Object.entries(model.typography)) {
    setNestedDtcgToken(typographyGroup, role, {
      $value: toDtcgTypography(typo),
    });
  }

  const motionGroup: Record<string, unknown> = { $type: "transition" };
  for (const [role, m] of Object.entries(model.motion)) {
    setNestedDtcgToken(motionGroup, role, { $value: toDtcgTransition(m) });
  }

  const componentsGroup: Record<string, unknown> = {};
  for (const [slotName, props] of Object.entries(model.components)) {
    const slotRecord: Record<string, unknown> = {};
    for (const [propName, rawVal] of Object.entries(props)) {
      const normalizedRef = rawVal
        .replace(/\{colors\.(?:light|dark)\.([^}]+)\}/g, "{color.$1}")
        .replace(/\{colors\.palette\.([^}]+)\}/g, "{palette.$1}");
      slotRecord[propName] = { $value: normalizedRef };
    }
    componentsGroup[slotName] = slotRecord;
  }

  return {
    $schema: DTCG_FORMAT_SCHEMA,
    $description: `${model.name} (${mode} mode) — ${model.description}`,
    $extensions: {
      "pretty-aui": {
        tokenContractVersion: model.tokenContractVersion,
        mode,
      },
    },
    palette: paletteGroup,
    color: colorGroup,
    rounded: roundedGroup,
    spacing: spacingGroup,
    typography: typographyGroup,
    motion: motionGroup,
    ...(Object.keys(componentsGroup).length > 0
      ? { components: componentsGroup }
      : {}),
  };
}

export function emitDtcgArtifacts(
  model: NormalizedDesignSystem,
): DtcgArtifacts {
  return {
    light: buildModeDocument(model, "light"),
    dark: buildModeDocument(model, "dark"),
    resolver: {
      version: "2025.10",
      name: model.name,
      description: model.description,
      sets: {
        light: {
          sources: [{ $ref: "./tokens.light.dtcg.json" }],
        },
        dark: {
          sources: [{ $ref: "./tokens.dark.dtcg.json" }],
        },
      },
      resolutionOrder: [
        {
          type: "modifier",
          name: "theme",
          default: "light",
          contexts: {
            light: [{ $ref: "#/sets/light" }],
            dark: [{ $ref: "#/sets/dark" }],
          },
        },
      ],
    },
  };
}
