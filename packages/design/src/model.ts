import { parseDesignColor, type RgbaColor } from "./color.js";
import {
  parseDesignMarkdown,
  type DesignFinding,
  type YamlMap,
  type YamlValue,
} from "./parser.js";

export const TOKEN_CONTRACT_VERSION = "1.0.0" as const;

export interface DimensionValue {
  readonly value: number;
  readonly unit: "px" | "rem";
  readonly css: string;
}

export interface DurationValue {
  readonly value: number;
  readonly unit: "ms";
  readonly css: string;
}

export type CubicBezierTuple = readonly [number, number, number, number];

export interface TypographyToken {
  readonly fontFamily: string;
  readonly fontSize: DimensionValue;
  readonly fontWeight: number;
  readonly lineHeight: number;
  readonly letterSpacing: DimensionValue;
}

export interface MotionToken {
  readonly duration: DurationValue;
  readonly delay: DurationValue;
  readonly timingFunction: CubicBezierTuple;
  readonly cssTimingFunction: string;
}

export interface ComponentSlotTokens {
  readonly [prop: string]: string;
}

export interface NormalizedDesignSystem {
  readonly tokenContractVersion: typeof TOKEN_CONTRACT_VERSION;
  readonly specVersion: "alpha";
  readonly name: string;
  readonly description: string;
  readonly palette: Readonly<Record<string, RgbaColor>>;
  readonly modes: {
    readonly light: Readonly<Record<string, RgbaColor>>;
    readonly dark: Readonly<Record<string, RgbaColor>>;
  };
  readonly typography: Readonly<Record<string, TypographyToken>>;
  readonly rounded: Readonly<Record<string, DimensionValue>>;
  readonly spacing: Readonly<Record<string, DimensionValue>>;
  readonly motion: Readonly<Record<string, MotionToken>>;
  readonly components: Readonly<Record<string, ComponentSlotTokens>>;
}

export interface CompileDesignOptions {
  readonly enforceContractRoles?: boolean;
}

export interface CompileDesignResult {
  readonly ok: boolean;
  readonly model: NormalizedDesignSystem | null;
  readonly findings: readonly DesignFinding[];
}

export const REQUIRED_CONTRACT_ROLES = {
  colors: [
    "surface-base",
    "surface-layer-1",
    "surface-layer-2",
    "surface-layer-3",
    "surface-module",
    "surface-input",
    "surface-bubble",
    "surface-code",
    "surface-code-banner",
    "surface-menu",
    "scrim-modal",
    "ink-primary",
    "ink-secondary",
    "ink-tertiary",
    "ink-muted",
    "ink-on-accent",
    "ink-link",
    "ink-shimmer",
    "accent-solid",
    "accent-solid-hover",
    "accent-brand",
    "focus-ring",
    "border-l1",
    "border-l2",
    "border-l3",
    "border-l4",
    "interactive-hover",
    "interactive-active",
    "interactive-selected",
    "state-info-fg",
    "state-info-bg",
    "state-info-border",
    "state-info-solid",
    "state-success-fg",
    "state-success-bg",
    "state-success-border",
    "state-success-solid",
    "state-warn-fg",
    "state-warn-bg",
    "state-warn-border",
    "state-warn-solid",
    "state-danger-fg",
    "state-danger-bg",
    "state-danger-border",
    "state-danger-solid",
    "state-done-fg",
    "state-done-bg",
    "state-done-border",
    "state-done-solid",
    "state-idle",
    "diff-add-fg",
    "diff-add-bg",
    "diff-add-bar",
    "diff-del-fg",
    "diff-del-bg",
    "diff-del-bar",
    "chart-system",
    "chart-tools",
    "chart-messages",
    "graph-node",
    "graph-accent",
    "graph-embed",
    "graph-edge",
    "scrollbar-thumb",
    "scrollbar-thumb-hover",
    "shadow-ambient",
    "shadow-key",
  ],
  typography: [
    "ui-xl",
    "ui-lg",
    "ui-md",
    "ui-md-medium",
    "ui-sm",
    "ui-sm-medium",
    "ui-xs",
    "ui-xxs",
    "code-md",
    "code-xs",
  ],
  spacing: [
    "0",
    "0_5",
    "1",
    "1_5",
    "2",
    "2_5",
    "3",
    "4",
    "5",
    "6",
    "8",
    "10",
    "12",
    "chat-min",
    "chat-max",
    "rail-width",
    "row-compact",
    "control-sm",
    "control-md",
    "control-lg",
    "touch-min",
  ],
  rounded: ["none", "xs", "sm", "md", "lg", "xl", "panel", "full"],
  motion: ["state-change", "surface-enter", "surface-exit", "layout-shift"],
} as const;

export function validateRequiredContractRoles(args: {
  readonly lightColors: Readonly<Record<string, RgbaColor>>;
  readonly darkColors: Readonly<Record<string, RgbaColor>>;
  readonly typography: Readonly<Record<string, TypographyToken>>;
  readonly spacing: Readonly<Record<string, DimensionValue>>;
  readonly rounded: Readonly<Record<string, DimensionValue>>;
  readonly motion: Readonly<Record<string, MotionToken>>;
}): DesignFinding[] {
  const out: DesignFinding[] = [];
  for (const role of REQUIRED_CONTRACT_ROLES.colors) {
    if (!Object.prototype.hasOwnProperty.call(args.lightColors, role)) {
      out.push({
        severity: "error",
        code: "MISSING_REQUIRED_ROLE",
        message: `Required semantic color role "colors.light.${role}" is missing from DESIGN.md`,
        path: `colors.light.${role}`,
      });
    }
    if (!Object.prototype.hasOwnProperty.call(args.darkColors, role)) {
      out.push({
        severity: "error",
        code: "MISSING_REQUIRED_ROLE",
        message: `Required semantic color role "colors.dark.${role}" is missing from DESIGN.md`,
        path: `colors.dark.${role}`,
      });
    }
  }
  for (const [groupName, requiredKeys, targetMap] of [
    ["typography", REQUIRED_CONTRACT_ROLES.typography, args.typography],
    ["spacing", REQUIRED_CONTRACT_ROLES.spacing, args.spacing],
    ["rounded", REQUIRED_CONTRACT_ROLES.rounded, args.rounded],
    ["motion", REQUIRED_CONTRACT_ROLES.motion, args.motion],
  ] as const) {
    for (const key of requiredKeys) {
      if (!Object.prototype.hasOwnProperty.call(targetMap, key)) {
        out.push({
          severity: "error",
          code: "MISSING_REQUIRED_ROLE",
          message: `Required semantic token "${groupName}.${key}" is missing from DESIGN.md`,
          path: `${groupName}.${key}`,
        });
      }
    }
  }
  return out;
}

const KNOWN_TOP_LEVEL_KEYS = new Set([
  "version",
  "name",
  "description",
  "omitted",
  "colors",
  "typography",
  "rounded",
  "spacing",
  "motion",
  "components",
]);

const TOKEN_REF_RE = /^\{([a-zA-Z0-9._-]+)\}$/;
const DIMENSION_RE = /^(-?(?:\d+\.?\d*|\.\d+))([a-zA-Z%]+)$/;
const DURATION_RE = /^(\d+\.?\d*|\.\d+)ms$/;
const CUBIC_BEZIER_RE =
  /^cubic-bezier\(\s*(-?(?:\d+\.?\d*|\.\d+))\s*,\s*(-?(?:\d+\.?\d*|\.\d+))\s*,\s*(-?(?:\d+\.?\d*|\.\d+))\s*,\s*(-?(?:\d+\.?\d*|\.\d+))\s*\)$/i;

const KEYWORD_BEZIERS = new Map<string, CubicBezierTuple>([
  ["linear", [0, 0, 1, 1]],
  ["ease", [0.25, 0.1, 0.25, 1]],
  ["ease-in", [0.42, 0, 1, 1]],
  ["ease-out", [0, 0, 0.58, 1]],
  ["ease-in-out", [0.42, 0, 0.58, 1]],
]);

function isYamlMap(value: YamlValue | undefined): value is YamlMap {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseStrictDimension(
  raw: YamlValue | undefined,
  path: string,
  findings: DesignFinding[],
  allowNegative = false,
): DimensionValue | null {
  if (typeof raw !== "string") {
    findings.push({
      severity: "error",
      code: "INVALID_DIMENSION",
      message: `Expected dimension string with "px" or "rem" unit at "${path}"`,
      path,
    });
    return null;
  }
  const match = DIMENSION_RE.exec(raw.trim());
  if (!match) {
    findings.push({
      severity: "error",
      code: "INVALID_DIMENSION",
      message: `Invalid dimension "${raw}" at "${path}" (expected "<number>px" or "<number>rem")`,
      path,
    });
    return null;
  }
  const value = Number(match[1]);
  const unit = match[2]!;
  if (!Number.isFinite(value)) {
    findings.push({
      severity: "error",
      code: "INVALID_DIMENSION",
      message: `Non-finite dimension "${raw}" at "${path}"`,
      path,
    });
    return null;
  }
  if (unit !== "px" && unit !== "rem") {
    findings.push({
      severity: "error",
      code: "UNSUPPORTED_DIMENSION_UNIT",
      message: `Unsupported dimension unit "${unit}" in "${raw}" at "${path}"; W3C DTCG 2025.10 profile permits only "px" or "rem"`,
      path,
    });
    return null;
  }
  if (!allowNegative && value < 0) {
    findings.push({
      severity: "error",
      code: "NEGATIVE_DIMENSION",
      message: `Negative dimension "${raw}" is not permitted at "${path}"`,
      path,
    });
    return null;
  }
  return { value, unit, css: `${value}${unit}` };
}

function parseDuration(
  raw: YamlValue | undefined,
  path: string,
  findings: DesignFinding[],
): DurationValue | null {
  if (typeof raw !== "string") {
    findings.push({
      severity: "error",
      code: "INVALID_DURATION",
      message: `Expected "<number>ms" duration at "${path}"`,
      path,
    });
    return null;
  }
  const match = DURATION_RE.exec(raw.trim());
  if (!match) {
    findings.push({
      severity: "error",
      code: "INVALID_DURATION",
      message: `Invalid duration "${raw}" at "${path}" (expected "ms" unit)`,
      path,
    });
    return null;
  }
  const value = Number(match[1]);
  return { value, unit: "ms", css: `${value}ms` };
}

function parseTimingFunction(
  raw: YamlValue | undefined,
  path: string,
  findings: DesignFinding[],
): { tuple: CubicBezierTuple; css: string } | null {
  if (typeof raw !== "string") {
    findings.push({
      severity: "error",
      code: "INVALID_TIMING_FUNCTION",
      message: `Expected timingFunction string at "${path}"`,
      path,
    });
    return null;
  }
  const trimmed = raw.trim();
  const keyword = KEYWORD_BEZIERS.get(trimmed.toLowerCase());
  if (keyword) return { tuple: keyword, css: trimmed.toLowerCase() };

  const match = CUBIC_BEZIER_RE.exec(trimmed);
  if (!match) {
    findings.push({
      severity: "error",
      code: "INVALID_TIMING_FUNCTION",
      message: `Unsupported timingFunction "${raw}" at "${path}" (use cubic-bezier(x1, y1, x2, y2) or standard CSS keyword)`,
      path,
    });
    return null;
  }
  const x1 = Number(match[1]);
  const y1 = Number(match[2]);
  const x2 = Number(match[3]);
  const y2 = Number(match[4]);
  if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1) {
    findings.push({
      severity: "error",
      code: "INVALID_TIMING_FUNCTION",
      message: `cubic-bezier X coordinates must lie within [0, 1] at "${path}"`,
      path,
    });
    return null;
  }
  return {
    tuple: [x1, y1, x2, y2],
    css: `cubic-bezier(${x1}, ${y1}, ${x2}, ${y2})`,
  };
}

function flattenLeafMap(
  groupName: string,
  map: YamlMap,
  findings: DesignFinding[],
  maxDepth = 20,
): Map<string, YamlValue> {
  const flat = new Map<string, YamlValue>();
  const cssFlatNames = new Map<string, string>();

  const walk = (node: YamlMap, prefix: string, depth: number) => {
    if (depth > maxDepth) {
      findings.push({
        severity: "error",
        code: "MAX_NESTING_DEPTH",
        message: `Token nesting exceeded ${maxDepth} levels at "${groupName}.${prefix}"`,
        path: `${groupName}.${prefix}`,
      });
      return;
    }
    for (const [key, val] of Object.entries(node)) {
      const dotPath = prefix ? `${prefix}.${key}` : key;
      if (isYamlMap(val)) {
        walk(val, dotPath, depth + 1);
      } else {
        const cssName = dotPath.replace(/[._]/g, "-");
        const existing = cssFlatNames.get(cssName);
        if (existing && existing !== dotPath) {
          findings.push({
            severity: "error",
            code: "TOKEN_NAME_COLLISION",
            message: `Flattened CSS name collision in "${groupName}": "${existing}" and "${dotPath}" both map to "${cssName}"`,
            path: `${groupName}.${dotPath}`,
          });
          continue;
        }
        cssFlatNames.set(cssName, dotPath);
        flat.set(dotPath, val);
      }
    }
  };

  walk(map, "", 1);
  return flat;
}

export function compileDesignSystem(
  markdown: string,
  options?: CompileDesignOptions,
): CompileDesignResult {
  const parsed = parseDesignMarkdown(markdown);
  const findings: DesignFinding[] = [...parsed.findings];
  const root = parsed.mergedYaml;

  for (const key of Object.keys(root)) {
    if (!KNOWN_TOP_LEVEL_KEYS.has(key)) {
      findings.push({
        severity: "error",
        code: "UNKNOWN_TOP_LEVEL_KEY",
        message: `Unknown top-level YAML key "${key}" in DESIGN.md`,
        path: key,
      });
    }
  }

  const version = root["version"];
  if (version !== undefined && version !== "alpha") {
    const versionDisplay =
      typeof version === "string" ||
      typeof version === "number" ||
      typeof version === "boolean"
        ? String(version)
        : typeof version;
    findings.push({
      severity: "error",
      code: "UNSUPPORTED_SPEC_VERSION",
      message: `Unsupported DESIGN.md version "${versionDisplay}" (expected "alpha")`,
      path: "version",
    });
  }

  const name =
    typeof root["name"] === "string" && root["name"].trim()
      ? root["name"].trim()
      : "pretty-aui";
  const description =
    typeof root["description"] === "string" ? root["description"].trim() : "";

  const symbolTable = new Map<string, YamlValue>();

  const colorsRaw = isYamlMap(root["colors"]) ? root["colors"] : null;
  if (!colorsRaw) {
    findings.push({
      severity: "error",
      code: "MISSING_COLORS",
      message: `DESIGN.md must define a "colors" YAML block`,
      path: "colors",
    });
  } else {
    const flatColors = flattenLeafMap("colors", colorsRaw, findings);
    for (const [dotPath, val] of flatColors) {
      symbolTable.set(`colors.${dotPath}`, val);
    }
  }

  const roundedRaw = isYamlMap(root["rounded"]) ? root["rounded"] : {};
  const flatRounded = flattenLeafMap("rounded", roundedRaw, findings);
  for (const [dotPath, val] of flatRounded) {
    symbolTable.set(`rounded.${dotPath}`, val);
  }

  const spacingRaw = isYamlMap(root["spacing"]) ? root["spacing"] : {};
  const flatSpacing = flattenLeafMap("spacing", spacingRaw, findings);
  for (const [dotPath, val] of flatSpacing) {
    symbolTable.set(`spacing.${dotPath}`, val);
  }

  const resolvePrimitive = (
    raw: YamlValue,
    originPath: string,
  ): YamlValue | null => {
    let current: YamlValue = raw;
    const seen = new Set<string>([originPath]);
    let hops = 0;
    while (typeof current === "string") {
      const refMatch = TOKEN_REF_RE.exec(current.trim());
      if (!refMatch) break;
      const targetPath = refMatch[1]!;
      if (seen.has(targetPath)) {
        findings.push({
          severity: "error",
          code: "CIRCULAR_REFERENCE",
          message: `Circular token reference "${originPath}" -> "${targetPath}"`,
          path: originPath,
        });
        return null;
      }
      hops += 1;
      if (hops > 10) {
        findings.push({
          severity: "error",
          code: "MAX_REFERENCE_DEPTH",
          message: `Token reference chain from "${originPath}" exceeded max depth 10`,
          path: originPath,
        });
        return null;
      }
      seen.add(targetPath);
      const next = symbolTable.get(targetPath);
      if (next === undefined) {
        findings.push({
          severity: "error",
          code: "UNRESOLVED_REFERENCE",
          message: `Unresolved token reference "{${targetPath}}" at "${originPath}"`,
          path: originPath,
        });
        return null;
      }
      current = next;
    }
    return current;
  };

  const palette: Record<string, RgbaColor> = {};
  const lightMode: Record<string, RgbaColor> = {};
  const darkMode: Record<string, RgbaColor> = {};

  if (colorsRaw) {
    const paletteMap = isYamlMap(colorsRaw["palette"])
      ? colorsRaw["palette"]
      : {};
    const lightMap = isYamlMap(colorsRaw["light"]) ? colorsRaw["light"] : null;
    const darkMap = isYamlMap(colorsRaw["dark"]) ? colorsRaw["dark"] : null;

    if (!lightMap || !darkMap) {
      findings.push({
        severity: "error",
        code: "MISSING_COLOR_MODES",
        message: `"colors" must define both "colors.light" and "colors.dark" semantic role maps`,
        path: "colors",
      });
    } else {
      for (const [key, rawVal] of Object.entries(paletteMap)) {
        const path = `colors.palette.${key}`;
        if (typeof rawVal !== "string" || TOKEN_REF_RE.test(rawVal.trim())) {
          findings.push({
            severity: "error",
            code: "PALETTE_MUST_BE_LITERAL",
            message: `Tier-1 palette token "${path}" must be a literal color string`,
            path,
          });
          continue;
        }
        const parsedColor = parseDesignColor(rawVal);
        if (!parsedColor) {
          findings.push({
            severity: "error",
            code: "INVALID_COLOR",
            message: `Invalid color value "${rawVal}" at "${path}"`,
            path,
          });
          continue;
        }
        palette[key] = parsedColor;
      }

      const lightKeys = Object.keys(lightMap);
      const darkKeys = new Set(Object.keys(darkMap));
      for (const k of lightKeys) {
        if (!darkKeys.has(k)) {
          findings.push({
            severity: "error",
            code: "MODE_KEY_ASYMMETRY",
            message: `Semantic color role "${k}" exists in colors.light but is missing from colors.dark`,
            path: `colors.light.${k}`,
          });
        }
      }
      for (const k of darkKeys) {
        if (!Object.prototype.hasOwnProperty.call(lightMap, k)) {
          findings.push({
            severity: "error",
            code: "MODE_KEY_ASYMMETRY",
            message: `Semantic color role "${k}" exists in colors.dark but is missing from colors.light`,
            path: `colors.dark.${k}`,
          });
        }
      }

      for (const [modeName, sourceMap, targetOut] of [
        ["light", lightMap, lightMode],
        ["dark", darkMap, darkMode],
      ] as const) {
        for (const [role, rawVal] of Object.entries(sourceMap)) {
          const path = `colors.${modeName}.${role}`;
          if (isYamlMap(rawVal)) {
            findings.push({
              severity: "error",
              code: "NESTED_SEMANTIC_ROLE",
              message: `Semantic color role "${path}" must be a flat leaf value`,
              path,
            });
            continue;
          }
          const resolved = resolvePrimitive(rawVal, path);
          if (resolved === null) continue;
          const color =
            typeof resolved === "string" ? parseDesignColor(resolved) : null;
          if (!color) {
            findings.push({
              severity: "error",
              code: "INVALID_COLOR",
              message: `Invalid resolved color "${String(resolved)}" at "${path}"`,
              path,
            });
            continue;
          }
          targetOut[role] = color;
        }
      }
    }
  }

  const rounded: Record<string, DimensionValue> = {};
  for (const [key, rawVal] of flatRounded) {
    const path = `rounded.${key}`;
    const resolved = resolvePrimitive(rawVal, path);
    if (resolved === null) continue;
    const dim = parseStrictDimension(resolved, path, findings);
    if (dim) rounded[key] = dim;
  }

  const spacing: Record<string, DimensionValue> = {};
  for (const [key, rawVal] of flatSpacing) {
    const path = `spacing.${key}`;
    const resolved = resolvePrimitive(rawVal, path);
    if (resolved === null) continue;
    const dim = parseStrictDimension(resolved, path, findings);
    if (dim) spacing[key] = dim;
  }

  const typography: Record<string, TypographyToken> = {};
  const typographyRaw = isYamlMap(root["typography"]) ? root["typography"] : {};
  for (const [role, def] of Object.entries(typographyRaw)) {
    const path = `typography.${role}`;
    if (!isYamlMap(def)) {
      findings.push({
        severity: "error",
        code: "INVALID_TYPOGRAPHY",
        message: `Typography token "${path}" must be a mapping`,
        path,
      });
      continue;
    }
    const fontFamily =
      typeof def["fontFamily"] === "string" ? def["fontFamily"].trim() : "";
    if (!fontFamily) {
      findings.push({
        severity: "error",
        code: "INVALID_TYPOGRAPHY",
        message: `Typography token "${path}" requires a non-empty "fontFamily"`,
        path: `${path}.fontFamily`,
      });
    }
    const fontSize = parseStrictDimension(
      def["fontSize"] !== undefined
        ? (resolvePrimitive(def["fontSize"], `${path}.fontSize`) ?? undefined)
        : undefined,
      `${path}.fontSize`,
      findings,
    );
    const rawWeight =
      typeof def["fontWeight"] === "string"
        ? Number(def["fontWeight"])
        : def["fontWeight"];
    const validWeight =
      typeof rawWeight === "number" &&
      Number.isFinite(rawWeight) &&
      rawWeight >= 100 &&
      rawWeight <= 900;
    if (!validWeight) {
      findings.push({
        severity: "error",
        code: "INVALID_FONT_WEIGHT",
        message: `Typography token "${path}.fontWeight" must be a numeric weight between 100 and 900`,
        path: `${path}.fontWeight`,
      });
    }
    const rawLh = def["lineHeight"];
    const validLh =
      typeof rawLh === "number" && Number.isFinite(rawLh) && rawLh > 0;
    if (!validLh) {
      const lhDisplay =
        typeof rawLh === "string" ||
        typeof rawLh === "number" ||
        typeof rawLh === "boolean"
          ? String(rawLh)
          : typeof rawLh;
      findings.push({
        severity: "error",
        code: "INVALID_LINE_HEIGHT",
        message: `Typography token "${path}.lineHeight" must be a positive unitless number multiplier for DTCG 2025.10 conformance (got "${lhDisplay}")`,
        path: `${path}.lineHeight`,
      });
    }
    const letterSpacing =
      def["letterSpacing"] !== undefined
        ? parseStrictDimension(
            resolvePrimitive(def["letterSpacing"], `${path}.letterSpacing`) ??
              undefined,
            `${path}.letterSpacing`,
            findings,
            true,
          )
        : ({ value: 0, unit: "px", css: "0px" } as const);

    if (fontFamily && fontSize && validWeight && validLh && letterSpacing) {
      typography[role] = {
        fontFamily,
        fontSize,
        fontWeight: rawWeight,
        lineHeight: rawLh,
        letterSpacing,
      };
    }
  }

  const motion: Record<string, MotionToken> = {};
  const motionRaw = isYamlMap(root["motion"]) ? root["motion"] : {};
  for (const [role, def] of Object.entries(motionRaw)) {
    const path = `motion.${role}`;
    if (!isYamlMap(def)) {
      findings.push({
        severity: "error",
        code: "INVALID_MOTION",
        message: `Motion token "${path}" must be a mapping`,
        path,
      });
      continue;
    }
    const duration = parseDuration(
      def["duration"],
      `${path}.duration`,
      findings,
    );
    const delay =
      def["delay"] !== undefined
        ? parseDuration(def["delay"], `${path}.delay`, findings)
        : ({ value: 0, unit: "ms", css: "0ms" } as const);
    const timing = parseTimingFunction(
      def["timingFunction"],
      `${path}.timingFunction`,
      findings,
    );
    if (duration && delay && timing) {
      motion[role] = {
        duration,
        delay,
        timingFunction: timing.tuple,
        cssTimingFunction: timing.css,
      };
    }
  }

  const components: Record<string, ComponentSlotTokens> = {};
  const componentsRaw = isYamlMap(root["components"]) ? root["components"] : {};
  for (const [compName, def] of Object.entries(componentsRaw)) {
    const path = `components.${compName}`;
    if (!isYamlMap(def)) {
      findings.push({
        severity: "error",
        code: "INVALID_COMPONENT",
        message: `Component token group "${path}" must be a mapping`,
        path,
      });
      continue;
    }
    const props: Record<string, string> = {};
    for (const [propName, rawVal] of Object.entries(def)) {
      const propPath = `${path}.${propName}`;
      if (
        typeof rawVal !== "string" &&
        typeof rawVal !== "number" &&
        typeof rawVal !== "boolean"
      ) {
        findings.push({
          severity: "error",
          code: "INVALID_COMPONENT",
          message: `Component property "${propPath}" must be a scalar token value or expression`,
          path: propPath,
        });
        continue;
      }
      if (typeof rawVal !== "string") {
        props[propName] = String(rawVal);
        continue;
      }
      const trimmedVal = rawVal.trim();
      let unresolvedRef = false;
      for (const match of trimmedVal.matchAll(/\{([^}]+)\}/g)) {
        const refTarget = match[1]!;
        const compositeOk =
          (refTarget.startsWith("typography.") &&
            Object.prototype.hasOwnProperty.call(
              typography,
              refTarget.slice("typography.".length),
            )) ||
          (refTarget.startsWith("motion.") &&
            Object.prototype.hasOwnProperty.call(
              motion,
              refTarget.slice("motion.".length),
            ));
        if (!compositeOk && !symbolTable.has(refTarget)) {
          findings.push({
            severity: "error",
            code: "UNRESOLVED_COMPONENT_REFERENCE",
            message: `Component property "${propPath}" references unknown token "{${refTarget}}"`,
            path: propPath,
          });
          unresolvedRef = true;
        }
      }
      if (!unresolvedRef) {
        props[propName] = trimmedVal;
      }
    }
    components[compName] = props;
  }

  if (options?.enforceContractRoles) {
    findings.push(
      ...validateRequiredContractRoles({
        lightColors: lightMode,
        darkColors: darkMode,
        typography,
        spacing,
        rounded,
        motion,
      }),
    );
  }

  const hasError = findings.some((f) => f.severity === "error");
  if (hasError) {
    return { ok: false, model: null, findings };
  }

  return {
    ok: true,
    model: {
      tokenContractVersion: TOKEN_CONTRACT_VERSION,
      specVersion: "alpha",
      name,
      description,
      palette,
      modes: {
        light: lightMode,
        dark: darkMode,
      },
      typography,
      rounded,
      spacing,
      motion,
      components,
    },
    findings,
  };
}
