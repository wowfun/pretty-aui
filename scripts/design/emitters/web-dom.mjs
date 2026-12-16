const SPEC_ONLY_ROLES = new Set([
  "primary",
  "secondary",
  "tertiary",
  "neutral",
]);

function formatCssColor(c) {
  if (c.a <= 0) return "transparent";
  if (c.a >= 1) return c.hex;
  return `${c.hex}${Math.round(c.a * 255)
    .toString(16)
    .padStart(2, "0")}`;
}

/**
 * TargetTokenEmitter for `web-dom`: maps `NormalizedDesignSystem` -> `@layer aui.tokens` CSS.
 * Resolves compile-time Tier-1 palette aliases directly into Tier-2 `light-dark()` declarations
 * and re-scopes them on theme-attribute boundaries so nested `[data-aui-theme="light"]` panels
 * inside dark hosts evaluate locally without runtime `var()` double-hops.
 */
export function emitWebDomTokensCss(model) {
  const lines = [
    "/* AUTO-GENERATED FROM DESIGN.md BY scripts/compile-design.mjs — DO NOT EDIT MANUALLY. */",
    "@layer aui.tokens, aui.base, aui.components;",
    "",
    "@layer aui.tokens {",
    "  :root {",
    "    color-scheme: light dark;",
    "  }",
    "",
    "  :root,",
    "  .aui-root {",
    `    --aui-token-contract-version: "${model.tokenContractVersion}";`,
  ];

  for (const [level, dim] of Object.entries(model.rounded)) {
    const safeName = level.replace(/[._]/g, "-");
    lines.push(`    --aui-radius-${safeName}: ${dim.css};`);
  }

  for (const [level, dim] of Object.entries(model.spacing)) {
    const safeName = level.replace(/[._]/g, "-");
    lines.push(`    --aui-space-${safeName}: ${dim.css};`);
  }

  const uiMd = model.typography["ui-md"];
  const codeMd = model.typography["code-md"];
  const firstTypo = Object.values(model.typography)[0];
  if (uiMd || firstTypo) {
    lines.push(`    --aui-font-sans: ${(uiMd ?? firstTypo).fontFamily};`);
  }
  if (codeMd) lines.push(`    --aui-font-mono: ${codeMd.fontFamily};`);
  lines.push(
    `    --aui-content-font-size: ${uiMd?.fontSize.css ?? firstTypo?.fontSize.css ?? "14px"};`,
  );
  lines.push(`    --aui-code-font-size: ${codeMd?.fontSize.css ?? "12px"};`);
  for (const [role, typo] of Object.entries(model.typography)) {
    const familyVar =
      role.startsWith("code-") && codeMd
        ? "--aui-font-mono"
        : "--aui-font-sans";
    lines.push(
      `    --aui-font-${role}: ${typo.fontWeight} ${typo.fontSize.css}/${typo.lineHeight} var(${familyVar});`,
    );
    lines.push(`    --aui-font-${role}-size: ${typo.fontSize.css};`);
    if (typo.letterSpacing.value !== 0) {
      lines.push(`    --aui-font-${role}-tracking: ${typo.letterSpacing.css};`);
    }
  }

  for (const [role, m] of Object.entries(model.motion)) {
    lines.push(`    --aui-duration-${role}: ${m.duration.css};`);
    lines.push(`    --aui-ease-${role}: ${m.cssTimingFunction};`);
  }

  lines.push(
    "    --aui-border-hairline: 0.5px;",
    "    --aui-backdrop-menu: blur(32px) saturate(150%);",
    "    --aui-scrollbar-size: 5px;",
    "    --aui-chat-content-width: clamp(var(--aui-space-chat-min), 64%, var(--aui-space-chat-max));",
    "  }",
    "",
    "  .light,",
    "  .theme-light {",
    "    color-scheme: light;",
    "  }",
    "",
    "  .dark,",
    "  .theme-dark {",
    "    color-scheme: dark;",
    "  }",
    "",
    '  [data-color-scheme="system"],',
    '  [data-color-scheme="auto"] {',
    "    color-scheme: light dark;",
    "  }",
    "",
    '  [data-color-scheme="light"] {',
    "    color-scheme: light;",
    "  }",
    "",
    '  [data-color-scheme="dark"] {',
    "    color-scheme: dark;",
    "  }",
    "",
    '  [data-theme="system"],',
    '  [data-theme="auto"] {',
    "    color-scheme: light dark;",
    "  }",
    "",
    '  [data-theme="light"] {',
    "    color-scheme: light;",
    "  }",
    "",
    '  [data-theme="dark"] {',
    "    color-scheme: dark;",
    "  }",
    "",
    '  [data-aui-theme="system"],',
    '  [data-aui-theme="auto"] {',
    "    color-scheme: light dark;",
    "  }",
    "",
    '  [data-aui-theme="light"] {',
    "    color-scheme: light;",
    "  }",
    "",
    '  [data-aui-theme="dark"] {',
    "    color-scheme: dark;",
    "  }",
    "",
    '  [data-aui-resolved-theme="system"],',
    '  [data-aui-resolved-theme="auto"] {',
    "    color-scheme: light dark;",
    "  }",
    "",
    '  [data-aui-resolved-theme="light"] {',
    "    color-scheme: light;",
    "  }",
    "",
    '  [data-aui-resolved-theme="dark"] {',
    "    color-scheme: dark;",
    "  }",
    "",
    "  :root,",
    "  .aui-root,",
    "  .light,",
    "  .theme-light,",
    "  .dark,",
    "  .theme-dark,",
    "  [data-color-scheme],",
    "  [data-theme],",
    "  [data-aui-theme],",
    "  [data-aui-resolved-theme] {",
  );

  for (const role of Object.keys(model.modes.light)) {
    if (SPEC_ONLY_ROLES.has(role)) continue;
    const lightCss = formatCssColor(model.modes.light[role]);
    const darkCss = formatCssColor(model.modes.dark[role]);
    const expr =
      lightCss === darkCss ? lightCss : `light-dark(${lightCss}, ${darkCss})`;
    lines.push(`    --aui-${role}: ${expr};`);
  }

  lines.push(
    "    --aui-elevation-stroke-color: var(--aui-border-l2);",
    "    --aui-elevation-soft: 0 0 0 0.5px var(--aui-elevation-stroke-color), 0 4px 16px -2px var(--aui-shadow-ambient);",
    "    --aui-elevation-prominent: 0 0 0 0.5px var(--aui-elevation-stroke-color), 0 12px 28px -4px var(--aui-shadow-key);",
    "    --aui-elevation-panel: 0 0 0 0.5px var(--aui-elevation-stroke-color), 0 24px 48px -8px var(--aui-shadow-key);",
    "    color: var(--aui-ink-primary);",
    "    accent-color: var(--aui-accent-brand);",
    "  }",
    "",
    "  @media (forced-colors: active) {",
    "    :root,",
    "    .aui-root,",
    "    .light,",
    "    .theme-light,",
    "    .dark,",
    "    .theme-dark,",
    "    [data-color-scheme],",
    "    [data-theme],",
    "    [data-aui-theme],",
    "    [data-aui-resolved-theme] {",
    "      --aui-border-hairline: 1px;",
    "      --aui-surface-base: Canvas;",
    "      --aui-surface-layer-1: Canvas;",
    "      --aui-surface-layer-2: Canvas;",
    "      --aui-surface-layer-3: Canvas;",
    "      --aui-surface-module: Canvas;",
    "      --aui-surface-input: Field;",
    "      --aui-surface-bubble: Canvas;",
    "      --aui-surface-code: Canvas;",
    "      --aui-surface-code-banner: Canvas;",
    "      --aui-surface-menu: Canvas;",
    "      --aui-ink-primary: CanvasText;",
    "      --aui-ink-secondary: CanvasText;",
    "      --aui-ink-tertiary: CanvasText;",
    "      --aui-ink-muted: GrayText;",
    "      --aui-ink-link: LinkText;",
    "      --aui-ink-on-accent: HighlightText;",
    "      --aui-accent-solid: Highlight;",
    "      --aui-accent-brand: Highlight;",
    "      --aui-focus-ring: Highlight;",
    "      --aui-border-l1: ButtonBorder;",
    "      --aui-border-l2: ButtonBorder;",
    "      --aui-border-l3: ButtonBorder;",
    "      --aui-border-l4: CanvasText;",
    "      --aui-elevation-soft: none;",
    "      --aui-elevation-prominent: none;",
    "      --aui-elevation-panel: none;",
    "    }",
    "  }",
    "}",
    "",
  );

  return lines.join("\n");
}
