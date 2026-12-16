import {
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
  mkdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DTCG_FORMAT_SCHEMA,
  TOKEN_CONTRACT_VERSION,
  compileDesignSystem,
  emitDtcgArtifacts,
  validateExternalReferenceGraph,
  validateSemanticContrast,
  type ContrastRail,
} from "@pretty-aui/design";
import {
  compositeOver,
  contrastRatio,
  parseDesignColor,
} from "../../packages/design/src/color.js";
import { runDesignCheck } from "../../scripts/check-design.mjs";
import { renderExpectedTokensCss } from "../../scripts/compile-design.mjs";
import { lintConsumingStylesheet } from "../../scripts/design/check-css.mjs";
import { emitWebDomTokensCss } from "../../scripts/design/emitters/web-dom.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pretty-aui-design-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const MINIMAL_DESIGN_FIXTURE = `---
version: alpha
name: fixture-system
description: Minimal multi-mode token fixture.
---

## Overview
Minimal spec.

## Colors
\`\`\`yaml
colors:
  palette:
    paper: "#ffffff"
    obsidian: "#0b0e14"
    ink-dark: "#0f172a"
    ink-light: "#f1f5f9"
    cobalt-700: "#1d4ed8"
    cobalt-400: "#60a5fa"
  light:
    surface-base: "{colors.palette.paper}"
    ink-primary: "{colors.palette.ink-dark}"
    accent-brand: "{colors.palette.cobalt-700}"
  dark:
    surface-base: "{colors.palette.obsidian}"
    ink-primary: "{colors.palette.ink-light}"
    accent-brand: "{colors.palette.cobalt-400}"
\`\`\`

## Typography
\`\`\`yaml
typography:
  heading-md:
    fontFamily: "Inter, 'PingFang SC', sans-serif"
    fontSize: 18px
    fontWeight: 500
    lineHeight: 1.35
    letterSpacing: -0.18px
\`\`\`

## Layout
\`\`\`yaml
spacing:
  2: 8px
  4: 16px
\`\`\`

## Elevation & Depth
Hairline shadows.

## Shapes
\`\`\`yaml
rounded:
  sm: 8px
  panel: 28px
\`\`\`

## Motion & Micro-interaction
\`\`\`yaml
motion:
  surface-enter:
    duration: 180ms
    delay: 0ms
    timingFunction: "cubic-bezier(0.16, 1, 0.3, 1)"
\`\`\`

## Voice & Content Strategy
Sentence case.

## Components
\`\`\`yaml
components:
  card:
    backgroundColor: "{colors.light.surface-base}"
    textColor: "{colors.light.ink-primary}"
    typography: "{typography.heading-md}"
    rounded: "{rounded.panel}"
    padding: "{spacing.4}"
\`\`\`

## Do's and Don'ts
- Do use semantic roles.
`;

describe("@pretty-aui/design compiler, DTCG 2025.10 exporter, native emitters & hygiene gates", () => {
  it("resolves mode-divergent aliases, composite typography, and motion against independent expected CSS and DTCG 2025.10 values", async () => {
    const res = compileDesignSystem(MINIMAL_DESIGN_FIXTURE);
    expect(res.ok).toBe(true);
    const model = res.model!;
    expect(model.tokenContractVersion).toBe(TOKEN_CONTRACT_VERSION);

    // Independent expected values for mode-divergent color alias
    expect(model.modes.light["accent-brand"]?.hex).toBe("#1d4ed8");
    expect(model.modes.dark["accent-brand"]?.hex).toBe("#60a5fa");

    const dtcg = emitDtcgArtifacts(model);
    expect(dtcg.light.$schema).toBe(DTCG_FORMAT_SCHEMA);
    expect(dtcg.dark.$schema).toBe(DTCG_FORMAT_SCHEMA);
    expect(
      (dtcg.light.color as Record<string, { $value: { hex: string } }>)[
        "accent-brand"
      ]?.$value.hex,
    ).toBe("#1d4ed8");
    expect(
      (dtcg.dark.color as Record<string, { $value: { hex: string } }>)[
        "accent-brand"
      ]?.$value.hex,
    ).toBe("#60a5fa");

    // Independent expected values for composite typography, motion transition & Tier-3 components
    expect(
      (
        dtcg.light.components as Record<
          string,
          Record<string, { $value: string }>
        >
      )?.card?.backgroundColor?.$value,
    ).toBe("{color.surface-base}");
    const typoVal = (
      dtcg.light.typography as Record<string, { $value: unknown }>
    )["heading-md"]?.$value;
    expect(typoVal).toEqual({
      fontFamily: ["Inter", "PingFang SC", "sans-serif"],
      fontSize: { value: 18, unit: "px" },
      fontWeight: 500,
      lineHeight: 1.35,
      letterSpacing: { value: -0.18, unit: "px" },
    });

    const motionVal = (
      dtcg.light.motion as Record<string, { $value: unknown }>
    )["surface-enter"]?.$value;
    expect(motionVal).toEqual({
      duration: { value: 180, unit: "ms" },
      delay: { value: 0, unit: "ms" },
      timingFunction: [0.16, 1, 0.3, 1],
    });

    // Independent expected CSS light-dark() & re-scoped theme boundary output (Tier-1 palette resolved at compile time)
    const css = emitWebDomTokensCss(model);
    expect(css).toContain("--aui-accent-brand: light-dark(#1d4ed8, #60a5fa);");
    expect(css).not.toContain("--aui-palette-");
    expect(css).toContain('[data-color-scheme="dark"]');

    // Equal-specificity CSS theme selectors must appear in strictly ascending authority order so library attributes win
    const orderedSelectors = [
      ".light,",
      ".dark,",
      '[data-color-scheme="system"]',
      '[data-color-scheme="light"]',
      '[data-color-scheme="dark"]',
      '[data-theme="system"]',
      '[data-theme="light"]',
      '[data-theme="dark"]',
      '[data-aui-theme="system"]',
      '[data-aui-theme="light"]',
      '[data-aui-theme="dark"]',
      '[data-aui-resolved-theme="system"]',
      '[data-aui-resolved-theme="light"]',
      '[data-aui-resolved-theme="dark"]',
    ];
    let prevIdx = -1;
    for (const sel of orderedSelectors) {
      const idx = css.indexOf(sel);
      expect(idx).toBeGreaterThan(prevIdx);
      prevIdx = idx;
    }
  });

  it("rejects unsupported units (-0.02em, %), dimension lineHeight (24px), duplicate top-level YAML keys, hyphen collisions, and mode asymmetry", () => {
    const badEm = MINIMAL_DESIGN_FIXTURE.replace(
      "letterSpacing: -0.18px",
      "letterSpacing: -0.02em",
    );
    expect(compileDesignSystem(badEm).findings.map((f) => f.code)).toContain(
      "UNSUPPORTED_DIMENSION_UNIT",
    );

    const badLh = MINIMAL_DESIGN_FIXTURE.replace(
      "lineHeight: 1.35",
      "lineHeight: 24px",
    );
    expect(compileDesignSystem(badLh).findings.map((f) => f.code)).toContain(
      "INVALID_LINE_HEIGHT",
    );

    const asymMode = MINIMAL_DESIGN_FIXTURE.replace(
      '    accent-brand: "{colors.palette.cobalt-400}"',
      "",
    );
    expect(compileDesignSystem(asymMode).findings.map((f) => f.code)).toContain(
      "MODE_KEY_ASYMMETRY",
    );

    const dupTop = `${MINIMAL_DESIGN_FIXTURE}\n\`\`\`yaml\nrounded:\n  lg: 16px\n\`\`\`\n`;
    expect(compileDesignSystem(dupTop).findings.map((f) => f.code)).toContain(
      "DUPLICATE_TOP_LEVEL_KEY",
    );

    const hyphenCollision = MINIMAL_DESIGN_FIXTURE.replace(
      "  2: 8px",
      "  card-gap: 8px\n  card:\n    gap: 12px",
    );
    expect(
      compileDesignSystem(hyphenCollision).findings.map((f) => f.code),
    ).toContain("TOKEN_NAME_COLLISION");

    // Prototype keys on timingFunction must produce a finding instead of crashing emitters
    const protoTiming = MINIMAL_DESIGN_FIXTURE.replace(
      '"cubic-bezier(0.16, 1, 0.3, 1)"',
      "constructor",
    );
    expect(
      compileDesignSystem(protoTiming).findings.map((f) => f.code),
    ).toContain("INVALID_TIMING_FUNCTION");

    // Negative radius/spacing must be rejected while negative letterSpacing stays valid
    const negativeRadius = MINIMAL_DESIGN_FIXTURE.replace(
      "  sm: 8px",
      "  sm: -8px",
    );
    expect(
      compileDesignSystem(negativeRadius).findings.map((f) => f.code),
    ).toContain("NEGATIVE_DIMENSION");

    // Nested spacing group without collision emits valid hyphenated CSS custom property names
    const nestedSpacing = MINIMAL_DESIGN_FIXTURE.replace(
      "  2: 8px",
      "  card:\n    gap: 12px",
    );
    const compiledNested = compileDesignSystem(nestedSpacing);
    expect(compiledNested.ok).toBe(true);
    expect(emitWebDomTokensCss(compiledNested.model!)).toContain(
      "--aui-space-card-gap: 12px;",
    );
  });

  it("bounds external @-reference traversal via realpath, blocks symlink escapes & .references/, and forbids secondary YAML tokens", async () => {
    const rootDir = await makeTempDir();
    const outsideDir = await makeTempDir();
    await mkdir(join(rootDir, "docs", "design"), { recursive: true });
    await writeFile(join(outsideDir, "secret.md"), "# Outside\n", "utf8");
    await symlink(
      join(outsideDir, "secret.md"),
      join(rootDir, "docs", "design", "escaped.md"),
    );
    await writeFile(
      join(rootDir, "docs", "design", "secondary-tokens.md"),
      '# Secondary\n\n```yaml\ncolors:\n  primary: "#000000"\n```\n',
      "utf8",
    );
    await writeFile(
      join(rootDir, "docs", "design", "cycle-a.md"),
      "# Cycle A\nSee `@docs/design/cycle-b.md#cycle-b`.\n",
      "utf8",
    );
    await writeFile(
      join(rootDir, "docs", "design", "cycle-b.md"),
      "# Cycle B\nSee `@docs/design/cycle-a.md#cycle-a`.\n",
      "utf8",
    );
    await mkdir(join(rootDir, "packages", "session", "docs", "design"), {
      recursive: true,
    });
    await writeFile(
      join(rootDir, "packages", "session", "docs", "design", "flow.md"),
      "# Flow\n## Turn Folding\nModule UX.\n",
      "utf8",
    );
    await writeFile(
      join(rootDir, "packages", "session", "DESIGN.md"),
      "---\nversion: alpha\nname: session-design\nomitted:\n  - colors\n  - typography\n---\n\n## Overview\nSee `@docs/design/flow.md#turn-folding`.\n",
      "utf8",
    );
    await mkdir(join(rootDir, "packages", "bad-mod"), { recursive: true });
    await writeFile(
      join(rootDir, "packages", "bad-mod", "DESIGN.md"),
      '---\nversion: alpha\nname: bad-mod\n---\n\n## Colors\n```yaml\ncolors:\n  primary: "#111111"\n```\n',
      "utf8",
    );

    const fsReal = await import("node:fs");
    const adapter = {
      resolveFromRoot: (rel: string) => resolve(rootDir, rel),
      realpath: (abs: string) => fsReal.realpathSync(abs),
      isWithinRoot: (target: string, root: string) =>
        target.startsWith(`${root}/`) || target.startsWith(`${root}\\`),
      existsFile: (target: string) => fsReal.statSync(target).isFile(),
      readText: (target: string) => fsReal.readFileSync(target, "utf8"),
    };

    // Valid two-tier progressive reference (`root -> @packages/session/DESIGN.md -> @docs/design/flow.md#turn-folding`)
    expect(
      validateExternalReferenceGraph(
        "Subtree ref: `@packages/session/DESIGN.md#overview`.",
        rootDir,
        adapter,
      ),
    ).toEqual([]);

    const findings = validateExternalReferenceGraph(
      "Refs: `@docs/design/escaped.md`, `@.references/foo.md`, `@docs/design/secondary-tokens.md`, `@docs/design/cycle-a.md#cycle-a`, `@docs/design/cycle-a.md#missing-anchor`, `@packages/bad-mod/DESIGN.md`.",
      rootDir,
      adapter,
    );
    const codes = findings.map((f) => f.code);
    expect(codes).toContain("ESCAPED_EXTERNAL_REF");
    expect(codes).toContain("FORBIDDEN_EXTERNAL_REF");
    expect(codes).toContain("SECONDARY_NORMATIVE_TOKENS");
    expect(codes).toContain("MISSING_EXTERNAL_ANCHOR");
  });

  it("validates contrast rails across shipped palettes and host brand rebindings (psycheval, jekyll-obsidian, harness-plugins)", async () => {
    const designMd = await readFile(resolve(REPO_ROOT, "DESIGN.md"), "utf8");
    const compiled = compileDesignSystem(designMd);
    expect(compiled.ok).toBe(true);
    const model = compiled.model!;

    expect(validateSemanticContrast(model.modes.light, "light")).toEqual([]);
    expect(validateSemanticContrast(model.modes.dark, "dark")).toEqual([]);

    // Psycheval warm editorial paper rebinding
    expect(
      validateSemanticContrast(model.modes.light, "light", {
        "surface-base": "#f5f3ee",
        "surface-module": "#fbfaf7",
        "surface-bubble": "#ebe7de",
        "surface-code": "#f0ede6",
        "ink-primary": "#1c1b18",
        "ink-secondary": "#3f3d37",
        "ink-tertiary": "#57534a",
        "ink-muted": "#5c584f",
        "ink-link": "#234b73",
        "focus-ring": "#315f8f",
      }),
    ).toEqual([]);

    expect(
      validateSemanticContrast(model.modes.light, "light", {
        "surface-layer-2": "#000000",
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rule: expect.stringContaining("surface-layer-2"),
        }),
      ]),
    );

    // Jekyll-Obsidian docs theme (light & dark) rebinding
    expect(
      validateSemanticContrast(model.modes.light, "light", {
        "surface-base": "#f8f9fc",
        "surface-module": "#ffffff",
        "ink-primary": "#161924",
        "ink-link": "#4f3cc9",
        "focus-ring": "#5b46e5",
      }),
    ).toEqual([]);
    expect(
      validateSemanticContrast(model.modes.dark, "dark", {
        "surface-base": "#0f1117",
        "surface-module": "#161922",
        "ink-primary": "#eef0f6",
        "ink-link": "#a594ff",
        "focus-ring": "#8f7aff",
      }),
    ).toEqual([]);

    // Intentional low-contrast rebinding must be caught
    const broken = validateSemanticContrast(model.modes.light, "light", {
      "ink-primary": "#94a3b8",
    });
    expect(broken.length).toBeGreaterThan(0);

    // Unknown/typo override role must be flagged explicitly instead of silently passing
    const unknownOverride = validateSemanticContrast(
      model.modes.light,
      "light",
      {
        "ink-primray-typo": "#000000",
      },
    );
    expect(unknownOverride).toContainEqual(
      expect.objectContaining({
        rule: "override:ink-primray-typo",
      }),
    );

    // Contract role enforcement rejects omitting required semantic roles
    const missingContractRole = compileDesignSystem(
      designMd.replaceAll("shadow-ambient:", "shadow-ambient-renamed:"),
      { enforceContractRoles: true },
    );
    expect(missingContractRole.ok).toBe(false);
    expect(missingContractRole.findings.map((f) => f.code)).toContain(
      "MISSING_REQUIRED_ROLE",
    );

    // Translucent surface-base, surface-module over base, surface-menu over base, and translucent ink over menu
    // resolve against their parent backdrop ONCE in both light and dark modes
    const focusedRails: readonly ContrastRail[] = [
      {
        foreground: "ink-secondary",
        background: "surface-base",
        minRatio: 4.5,
        category: "text-aa",
      },
      {
        foreground: "ink-secondary",
        background: "surface-module",
        minRatio: 4.5,
        category: "text-aa",
      },
      {
        foreground: "ink-secondary",
        background: "surface-menu",
        compositeBackgroundOver: "surface-base",
        minRatio: 4.5,
        category: "text-aa",
      },
    ];

    // Light mode numeric verification: #00000020 over #ffffff -> #dfdfdf; #606060 on #dfdfdf -> 4.72:1 (>= 4.5)
    const lightCanvas = parseDesignColor("#ffffff")!;
    const lightBase = compositeOver(
      parseDesignColor("#00000020")!,
      lightCanvas,
    );
    expect(lightBase.hex).toBe("#dfdfdf");
    const lightBaseRatio =
      Math.round(contrastRatio(parseDesignColor("#606060")!, lightBase) * 100) /
      100;
    expect(lightBaseRatio).toBe(4.72);
    const lightModule = compositeOver(
      parseDesignColor("rgba(255, 255, 255, 0.5)")!,
      lightBase,
    );
    const lightMenu = compositeOver(
      parseDesignColor("rgba(255, 255, 255, 0.75)")!,
      lightBase,
    );
    const lightTranslucentInk = parseDesignColor("rgba(0, 0, 0, 0.68)")!;
    const expectedLightMenuRatio =
      Math.round(
        contrastRatio(
          compositeOver(lightTranslucentInk, lightMenu),
          lightMenu,
        ) * 100,
      ) / 100;
    expect(expectedLightMenuRatio).toBeGreaterThanOrEqual(4.5);

    expect(
      validateSemanticContrast(
        model.modes.light,
        "light",
        {
          "surface-base": "#00000020",
          "surface-module": "rgba(255, 255, 255, 0.5)",
          "surface-menu": "rgba(255, 255, 255, 0.75)",
          "ink-secondary": "#606060",
        },
        focusedRails,
      ),
    ).toEqual([]);

    // Probe exact computed ratios via high-threshold rail so single-pass math is verified numerically
    const lightNumericProbe = validateSemanticContrast(
      model.modes.light,
      "light",
      {
        "surface-base": "#00000020",
        "surface-module": "rgba(255, 255, 255, 0.5)",
        "surface-menu": "rgba(255, 255, 255, 0.75)",
        "ink-secondary": "rgba(0, 0, 0, 0.68)",
      },
      focusedRails.map((r) => ({ ...r, minRatio: 99 })),
    );
    expect(lightNumericProbe.map((v) => v.actual)).toEqual([
      Math.round(
        contrastRatio(
          compositeOver(lightTranslucentInk, lightBase),
          lightBase,
        ) * 100,
      ) / 100,
      Math.round(
        contrastRatio(
          compositeOver(lightTranslucentInk, lightModule),
          lightModule,
        ) * 100,
      ) / 100,
      expectedLightMenuRatio,
    ]);

    // Dark mode numeric verification: rgba(255, 255, 255, 0.08) over #0b0e14 -> single composite
    const darkCanvas = parseDesignColor("#0b0e14")!;
    const darkBase = compositeOver(
      parseDesignColor("rgba(255, 255, 255, 0.08)")!,
      darkCanvas,
    );
    const darkModule = compositeOver(
      parseDesignColor("rgba(255, 255, 255, 0.05)")!,
      darkBase,
    );
    const darkMenu = compositeOver(
      parseDesignColor("rgba(20, 26, 36, 0.85)")!,
      darkBase,
    );
    const darkTranslucentInk = parseDesignColor("rgba(255, 255, 255, 0.72)")!;
    expect(
      validateSemanticContrast(
        model.modes.dark,
        "dark",
        {
          "surface-base": "rgba(255, 255, 255, 0.08)",
          "surface-module": "rgba(255, 255, 255, 0.05)",
          "surface-menu": "rgba(20, 26, 36, 0.85)",
          "ink-secondary": "rgba(255, 255, 255, 0.72)",
        },
        focusedRails,
      ),
    ).toEqual([]);

    const darkNumericProbe = validateSemanticContrast(
      model.modes.dark,
      "dark",
      {
        "surface-base": "rgba(255, 255, 255, 0.08)",
        "surface-module": "rgba(255, 255, 255, 0.05)",
        "surface-menu": "rgba(20, 26, 36, 0.85)",
        "ink-secondary": "rgba(255, 255, 255, 0.72)",
      },
      focusedRails.map((r) => ({ ...r, minRatio: 99 })),
    );
    expect(darkNumericProbe.map((v) => v.actual)).toEqual([
      Math.round(
        contrastRatio(compositeOver(darkTranslucentInk, darkBase), darkBase) *
          100,
      ) / 100,
      Math.round(
        contrastRatio(
          compositeOver(darkTranslucentInk, darkModule),
          darkModule,
        ) * 100,
      ) / 100,
      Math.round(
        contrastRatio(compositeOver(darkTranslucentInk, darkMenu), darkMenu) *
          100,
      ) / 100,
    ]);
  });

  it("produces Prettier-idempotent tokens.css and fails read-only check-design on a 1-byte tamper without repairing disk", async () => {
    const first = await renderExpectedTokensCss(REPO_ROOT);
    const diskTokensCss = await readFile(first.targetCssPath, "utf8");
    expect(first.formattedCss).toBe(diskTokensCss);

    const dir = await makeTempDir();
    const tamperedPath = join(dir, "tokens.css");
    const tamperedContent = `${first.formattedCss}/* drift */\n`;
    await writeFile(tamperedPath, tamperedContent, "utf8");

    const check = await runDesignCheck({
      repoRoot: REPO_ROOT,
      skipExternalRefs: true,
      tokensCssPath: tamperedPath,
      stylesDir: dir,
    });
    expect(check.ok).toBe(false);
    expect(check.errors.join("\n")).toContain("STALE_TOKENS_CSS");
    // Must not auto-repair the tampered file
    expect(await readFile(tamperedPath, "utf8")).toBe(tamperedContent);
  });

  it("enforces component CSS hygiene while permitting @media (forced-colors: active) system borders", () => {
    const badCss = `
      .card { background: #ffffff; border-radius: 7px; border: 1px solid var(--aui-border-l2); box-shadow: var(--aui-elevation-soft); }
      .btn:hover { background: var(--aui-interactive-hover); }
      .pill { border-radius: var(--aui-radius-full); corner-shape: superellipse(1.5); }
    `;
    const codes = lintConsumingStylesheet("bad.css", badCss).map((f) => f.code);
    expect(codes).toContain("LITERAL_COLOR");
    expect(codes).toContain("OFF_SCALE_RADIUS");
    expect(codes).toContain("BORDER_WITH_ELEVATION");
    expect(codes).toContain("UNSCOPED_HOVER");
    expect(codes).toContain("SUPERELLIPSE_ON_CIRCLE");

    const cleanCss = `
      .card { background: var(--aui-surface-module); border-radius: var(--aui-radius-lg); border: 0; box-shadow: var(--aui-elevation-soft); }
      @media (hover: hover) {
        .btn:hover { background: var(--aui-interactive-hover); }
      }
      @media (hover) and (pointer: fine) {
        .link:hover { background: var(--aui-interactive-hover); }
      }
      @media (forced-colors: active) {
        .card { border: 1px solid CanvasText; background: Canvas; }
      }
    `;
    expect(lintConsumingStylesheet("clean.css", cleanCss)).toEqual([]);

    // Mixed parent declarations + nested CSS rules, extended named colors, color(), and side borders
    const nestedBadCss = `
      .card {
        background: #ffffff;
        color: color(display-p3 1 0 0);
        border-top: 1px solid var(--aui-border-l2);
        box-shadow: var(--aui-elevation-soft);
        &:hover {
          color: rebeccapurple;
        }
      }
    `;
    const nestedFindings = lintConsumingStylesheet("nested.css", nestedBadCss);
    expect(
      nestedFindings.filter((f) => f.code === "LITERAL_COLOR"),
    ).toHaveLength(2);
    expect(nestedFindings.map((f) => f.code)).toContain("NAMED_COLOR");
    expect(nestedFindings.map((f) => f.code)).toContain(
      "BORDER_WITH_ELEVATION",
    );
  });

  it("rejects deeply nested YAML token blocks exceeding MAX_YAML_MAPPING_DEPTH (20)", () => {
    const deepYamlLines = Array.from(
      { length: 24 },
      (_, idx) => `${"  ".repeat(idx)}level_${idx}:`,
    );
    deepYamlLines.push(`${"  ".repeat(24)}leaf: "#112233"`);
    const deepDoc = `${MINIMAL_DESIGN_FIXTURE}\n\n\`\`\`yaml\n${deepYamlLines.join("\n")}\n\`\`\`\n`;
    const res = compileDesignSystem(deepDoc);
    expect(res.ok).toBe(false);
    expect(res.findings.some((f) => f.code === "YAML_MAX_DEPTH")).toBe(true);
  });

  it("blocks @./.references and symlinked .references/.local paths, rejects non-scalar component definitions & multi-token unresolved refs, emits dot-free DTCG nested keys and strict resolver JSON", async () => {
    // 1. underscore/dot CSS variable collision + non-scalar component + multi-ref validation
    const underscoreCollision = MINIMAL_DESIGN_FIXTURE.replace(
      "  2: 8px",
      "  chat_min: 8px\n  chat:\n    min: 12px",
    );
    expect(
      compileDesignSystem(underscoreCollision).findings.map((f) => f.code),
    ).toContain("TOKEN_NAME_COLLISION");

    const badComponentScalar = MINIMAL_DESIGN_FIXTURE.replace(
      "  card:\n    backgroundColor:",
      '  bad_scalar: 42\n  card:\n    border: "1px solid {colors.light.missing-border}"\n    backgroundColor:',
    );
    const badCompCodes = compileDesignSystem(badComponentScalar).findings.map(
      (f) => f.code,
    );
    expect(badCompCodes).toContain("INVALID_COMPONENT");
    expect(badCompCodes).toContain("UNRESOLVED_COMPONENT_REFERENCE");

    // 2. Nested spacing key emits hierarchical DTCG objects (no forbidden '.' in token keys) and strict resolver without $extensions
    const nestedFixture = MINIMAL_DESIGN_FIXTURE.replace(
      "  2: 8px",
      "  chat:\n    min: 320px",
    );
    const compiled = compileDesignSystem(nestedFixture);
    expect(compiled.ok).toBe(true);
    const dtcg = emitDtcgArtifacts(compiled.model!);
    expect("$extensions" in dtcg.resolver).toBe(false);
    const spacingObj = dtcg.light.spacing as Record<string, unknown>;
    expect("chat.min" in spacingObj).toBe(false);
    expect(
      (spacingObj.chat as Record<string, { $value: unknown }>)?.min?.$value,
    ).toEqual({ value: 320, unit: "px" });

    // 3. Lexical `@./.references/...`, symlink into `.references/`, and secondary frontmatter normative tokens are rejected
    const rootDir = await makeTempDir();
    await mkdir(join(rootDir, ".references"), { recursive: true });
    await mkdir(join(rootDir, "docs", "design"), { recursive: true });
    await writeFile(join(rootDir, ".references", "vendor.md"), "# Vendor\n");
    await symlink(
      join(rootDir, ".references", "vendor.md"),
      join(rootDir, "docs", "design", "sym-ref.md"),
    );
    await writeFile(
      join(rootDir, "docs", "design", "frontmatter-smuggle.md"),
      '---\ncolors:\n  smuggled: "#000000"\n---\n# Smuggled\n',
    );
    const fsReal = await import("node:fs");
    const adapter = {
      resolveFromRoot: (rel: string) => resolve(rootDir, rel),
      realpath: (abs: string) => fsReal.realpathSync(abs),
      isWithinRoot: (target: string, root: string) =>
        target.startsWith(`${root}/`) || target.startsWith(`${root}\\`),
      existsFile: (target: string) => fsReal.statSync(target).isFile(),
      readText: (target: string) => fsReal.readFileSync(target, "utf8"),
    };
    const f1 = validateExternalReferenceGraph(
      "See `@./.references/vendor.md`.",
      rootDir,
      adapter,
    );
    expect(f1.map((f) => f.code)).toContain("FORBIDDEN_EXTERNAL_REF");
    const f2 = validateExternalReferenceGraph(
      "See `@docs/design/sym-ref.md`.",
      rootDir,
      adapter,
    );
    expect(f2.map((f) => f.code)).toContain("FORBIDDEN_EXTERNAL_REF");
    const f3 = validateExternalReferenceGraph(
      "See `@docs/design/frontmatter-smuggle.md`.",
      rootDir,
      adapter,
    );
    expect(f3.map((f) => f.code)).toContain("SECONDARY_NORMATIVE_TOKENS");
  });
});
