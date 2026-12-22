---
version: alpha
name: pretty-aui
description: Language- and platform-agnostic semantic design system for precision developer, knowledge, and agentic interfaces.
---

# pretty-aui Design System

## Overview

`pretty-aui` defines an austere, high-density instrument aesthetic built for long-running engineering sessions, linked knowledge reading, and human-in-the-loop agent control. Content, code, and live telemetry carry maximum contrast; chrome recedes into `0.5px` geometry, single-line disclosures, and calm monochrome surfaces.

This root document is the **sole normative source** of the semantic token tree and owns overall and cross-module design rules. Deep cross-module and module-level specifications load progressively on demand:

- Cross-module token compilation, DTCG interchange, luminance contrast rails, and theme authority: `@docs/design/tokens-and-theming.md#token-taxonomy`
- Cross-module surface depth, `0.5px` hairlines vs stroke-in-shadow elevations, curvature, and pointer/touch ergonomics: `@docs/design/surfaces-and-geometry.md#depth-and-borders`
- Headless focus modality, overlay handoff corridors, modal sheet transitions, and stream scroll cues: `@packages/core/DESIGN.md#overview`
- Knowledge hover-preview stacks, force-graph visual contract, and SSR progressive-enhancement UX: `@packages/wikilink/DESIGN.md#overview`
- Agentic conversation turns, process folding, tool blocks, floating composer, takeovers, and transcript ledger UX: `@packages/session/DESIGN.md#overview`
- Multi-target recipe catalog, `web-dom` `@layer` cascade, and zero-drift host extension slots: `@packages/cli/DESIGN.md#overview`

## Colors

`colors.palette` defines static primitives. `colors.light` and `colors.dark` define the closed set of semantic roles with identical keys across both modes. Consuming stylesheets and declarative view recipes bind exclusively to semantic roles—never to palette primitives or literal color strings (imperative `<canvas>` renderers read computed `--aui-*` variables at paint time and use static fallbacks only when computed styles are unavailable in headless environments). Host brand rebinding and contrast rails are specified in `@docs/design/tokens-and-theming.md#contrast-rails`.

```yaml
colors:
  palette:
    neutral-0: "#ffffff"
    neutral-50: "#f8fafc"
    neutral-100: "#f1f5f9"
    neutral-200: "#e2e8f0"
    neutral-300: "#cbd5e1"
    gray-200: "#e4e8e8"
    slate-400: "#94a3b8"
    slate-450: "#7c8ba1"
    slate-500: "#64748b"
    slate-550: "#526277"
    slate-600: "#475569"
    slate-700: "#334155"
    slate-800: "#1e293b"
    slate-825: "#1b2230"
    slate-850: "#171d29"
    slate-875: "#141a24"
    slate-900: "#11161f"
    slate-925: "#0e121a"
    slate-950: "#0b0e14"
    blue-300: "#93c5fd"
    blue-400: "#60a5fa"
    blue-500: "#3b82f6"
    blue-600: "#2563eb"
    blue-700: "#1d4ed8"
    green-300: "#86efac"
    green-500: "#22c55e"
    green-600: "#16a34a"
    green-700: "#15803d"
    green-800: "#166534"
    amber-300: "#fcd34d"
    amber-500: "#f59e0b"
    amber-600: "#d97706"
    amber-700: "#b45309"
    amber-800: "#92400e"
    red-300: "#fca5a5"
    red-500: "#ef4444"
    red-600: "#dc2626"
    red-700: "#b91c1c"
    violet-300: "#c4b5fd"
    violet-500: "#8b5cf6"
    violet-600: "#7c3aed"
    violet-700: "#6d28d9"
    teal-400: "#2dd4bf"
    teal-600: "#0d9488"
  light:
    primary: "{colors.palette.slate-950}"
    secondary: "{colors.palette.slate-700}"
    tertiary: "{colors.palette.blue-700}"
    neutral: "{colors.palette.neutral-50}"
    surface-base: "{colors.palette.neutral-0}"
    surface-layer-1: "{colors.palette.neutral-50}"
    surface-layer-2: "{colors.palette.neutral-100}"
    surface-layer-3: "{colors.palette.neutral-200}"
    surface-module: "{colors.palette.neutral-0}"
    surface-input: "{colors.palette.neutral-0}"
    surface-bubble: "{colors.palette.neutral-100}"
    surface-code: "{colors.palette.neutral-50}"
    surface-code-banner: "{colors.palette.neutral-100}"
    surface-menu: "rgba(255, 255, 255, 0.88)"
    scrim-modal: "rgba(15, 23, 42, 0.36)"
    ink-primary: "{colors.palette.slate-950}"
    ink-secondary: "{colors.palette.slate-700}"
    ink-tertiary: "{colors.palette.slate-600}"
    ink-muted: "{colors.palette.slate-550}"
    ink-on-accent: "{colors.palette.neutral-0}"
    ink-link: "{colors.palette.blue-700}"
    ink-shimmer: "rgba(0, 0, 0, 0.30)"
    accent-solid: "{colors.palette.slate-950}"
    accent-solid-hover: "{colors.palette.slate-800}"
    accent-brand: "{colors.palette.blue-600}"
    focus-ring: "{colors.palette.blue-600}"
    border-l1: "rgba(15, 23, 42, 0.07)"
    border-l2: "rgba(15, 23, 42, 0.13)"
    border-l3: "rgba(15, 23, 42, 0.22)"
    border-l4: "rgba(15, 23, 42, 0.50)"
    interactive-hover: "rgba(15, 23, 42, 0.05)"
    interactive-active: "rgba(15, 23, 42, 0.09)"
    interactive-selected: "rgba(37, 99, 235, 0.10)"
    state-info-fg: "{colors.palette.blue-700}"
    state-info-bg: "rgba(37, 99, 235, 0.08)"
    state-info-border: "rgba(37, 99, 235, 0.36)"
    state-info-solid: "{colors.palette.blue-600}"
    state-success-fg: "{colors.palette.green-800}"
    state-success-bg: "rgba(22, 163, 74, 0.09)"
    state-success-border: "rgba(22, 163, 74, 0.36)"
    state-success-solid: "{colors.palette.green-600}"
    state-warn-fg: "{colors.palette.amber-800}"
    state-warn-bg: "rgba(217, 119, 6, 0.10)"
    state-warn-border: "rgba(217, 119, 6, 0.40)"
    state-warn-solid: "{colors.palette.amber-600}"
    state-danger-fg: "{colors.palette.red-700}"
    state-danger-bg: "rgba(220, 38, 38, 0.08)"
    state-danger-border: "rgba(220, 38, 38, 0.38)"
    state-danger-solid: "{colors.palette.red-600}"
    state-done-fg: "{colors.palette.violet-700}"
    state-done-bg: "rgba(124, 58, 237, 0.09)"
    state-done-border: "rgba(124, 58, 237, 0.36)"
    state-done-solid: "{colors.palette.violet-600}"
    state-idle: "{colors.palette.slate-500}"
    diff-add-fg: "{colors.palette.green-800}"
    diff-add-bg: "rgba(22, 163, 74, 0.10)"
    diff-add-bar: "{colors.palette.green-600}"
    diff-del-fg: "{colors.palette.red-700}"
    diff-del-bg: "rgba(220, 38, 38, 0.10)"
    diff-del-bar: "{colors.palette.red-600}"
    chart-system: "{colors.palette.violet-600}"
    chart-tools: "{colors.palette.amber-600}"
    chart-messages: "{colors.palette.blue-600}"
    graph-node: "{colors.palette.slate-600}"
    graph-accent: "{colors.palette.violet-600}"
    graph-embed: "{colors.palette.teal-600}"
    graph-edge: "rgba(71, 85, 105, 0.42)"
    scrollbar-thumb: "rgba(15, 23, 42, 0.18)"
    scrollbar-thumb-hover: "rgba(15, 23, 42, 0.32)"
    shadow-ambient: "rgba(15, 23, 42, 0.08)"
    shadow-key: "rgba(15, 23, 42, 0.14)"
  dark:
    primary: "{colors.palette.neutral-100}"
    secondary: "{colors.palette.neutral-300}"
    tertiary: "{colors.palette.blue-400}"
    neutral: "{colors.palette.slate-900}"
    surface-base: "{colors.palette.slate-950}"
    surface-layer-1: "{colors.palette.slate-900}"
    surface-layer-2: "{colors.palette.slate-850}"
    surface-layer-3: "{colors.palette.slate-800}"
    surface-module: "{colors.palette.slate-900}"
    surface-input: "{colors.palette.slate-875}"
    surface-bubble: "{colors.palette.slate-825}"
    surface-code: "{colors.palette.slate-925}"
    surface-code-banner: "{colors.palette.slate-875}"
    surface-menu: "rgba(20, 26, 36, 0.88)"
    scrim-modal: "rgba(0, 0, 0, 0.60)"
    ink-primary: "{colors.palette.neutral-100}"
    ink-secondary: "{colors.palette.neutral-300}"
    ink-tertiary: "{colors.palette.slate-400}"
    ink-muted: "{colors.palette.slate-450}"
    ink-on-accent: "{colors.palette.slate-950}"
    ink-link: "{colors.palette.blue-400}"
    ink-shimmer: "rgba(255, 255, 255, 0.45)"
    accent-solid: "{colors.palette.neutral-100}"
    accent-solid-hover: "{colors.palette.neutral-0}"
    accent-brand: "{colors.palette.blue-400}"
    focus-ring: "{colors.palette.blue-400}"
    border-l1: "rgba(255, 255, 255, 0.07)"
    border-l2: "rgba(255, 255, 255, 0.13)"
    border-l3: "rgba(255, 255, 255, 0.22)"
    border-l4: "rgba(255, 255, 255, 0.48)"
    interactive-hover: "rgba(255, 255, 255, 0.06)"
    interactive-active: "rgba(255, 255, 255, 0.11)"
    interactive-selected: "rgba(96, 165, 250, 0.16)"
    state-info-fg: "{colors.palette.blue-300}"
    state-info-bg: "rgba(59, 130, 246, 0.15)"
    state-info-border: "rgba(96, 165, 250, 0.42)"
    state-info-solid: "{colors.palette.blue-500}"
    state-success-fg: "{colors.palette.green-300}"
    state-success-bg: "rgba(34, 197, 94, 0.15)"
    state-success-border: "rgba(74, 222, 128, 0.40)"
    state-success-solid: "{colors.palette.green-500}"
    state-warn-fg: "{colors.palette.amber-300}"
    state-warn-bg: "rgba(245, 158, 11, 0.15)"
    state-warn-border: "rgba(251, 191, 36, 0.42)"
    state-warn-solid: "{colors.palette.amber-500}"
    state-danger-fg: "{colors.palette.red-300}"
    state-danger-bg: "rgba(239, 68, 68, 0.16)"
    state-danger-border: "rgba(248, 113, 113, 0.42)"
    state-danger-solid: "{colors.palette.red-500}"
    state-done-fg: "{colors.palette.violet-300}"
    state-done-bg: "rgba(139, 92, 246, 0.16)"
    state-done-border: "rgba(167, 139, 250, 0.42)"
    state-done-solid: "{colors.palette.violet-500}"
    state-idle: "{colors.palette.slate-400}"
    diff-add-fg: "{colors.palette.green-300}"
    diff-add-bg: "rgba(34, 197, 94, 0.14)"
    diff-add-bar: "{colors.palette.green-500}"
    diff-del-fg: "{colors.palette.red-300}"
    diff-del-bg: "rgba(239, 68, 68, 0.14)"
    diff-del-bar: "{colors.palette.red-500}"
    chart-system: "{colors.palette.violet-500}"
    chart-tools: "{colors.palette.amber-500}"
    chart-messages: "{colors.palette.blue-500}"
    graph-node: "{colors.palette.gray-200}"
    graph-accent: "{colors.palette.violet-300}"
    graph-embed: "{colors.palette.teal-400}"
    graph-edge: "rgba(148, 163, 184, 0.38)"
    scrollbar-thumb: "rgba(255, 255, 255, 0.18)"
    scrollbar-thumb-hover: "rgba(255, 255, 255, 0.32)"
    shadow-ambient: "rgba(0, 0, 0, 0.36)"
    shadow-key: "rgba(0, 0, 0, 0.56)"
```

## Typography

UI chrome caps font weight at `500` (reserving `600` for user-authored Markdown headings and `**strong**` runs). Fixed-size UI roles author `letterSpacing` in exact pre-multiplied `px` and `lineHeight` as unitless multipliers so tokens map 1:1 to W3C DTCG `2025.10`, CSS, Rust, and Android without `em` scaling drift. Dynamic content/code scaling rules live in `@docs/design/tokens-and-theming.md#typography-fidelity`.

```yaml
typography:
  ui-xl:
    fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"
    fontSize: 24px
    fontWeight: 500
    lineHeight: 1.3
    letterSpacing: -0.36px
  ui-lg:
    fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"
    fontSize: 18px
    fontWeight: 500
    lineHeight: 1.35
    letterSpacing: -0.18px
  ui-md:
    fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: 0px
  ui-md-medium:
    fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"
    fontSize: 14px
    fontWeight: 500
    lineHeight: 1.5
    letterSpacing: 0px
  ui-sm:
    fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: 0px
  ui-sm-medium:
    fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"
    fontSize: 13px
    fontWeight: 500
    lineHeight: 1.45
    letterSpacing: 0px
  ui-xs:
    fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.4
    letterSpacing: 0px
  ui-xxs:
    fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"
    fontSize: 11px
    fontWeight: 500
    lineHeight: 1.35
    letterSpacing: 0px
  code-md:
    fontFamily: "'JetBrains Mono', 'SFMono-Regular', Consolas, 'Liberation Mono', 'PingFang SC', 'Microsoft YaHei', monospace"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.55
    letterSpacing: 0px
  code-xs:
    fontFamily: "'JetBrains Mono', 'SFMono-Regular', Consolas, 'Liberation Mono', 'PingFang SC', 'Microsoft YaHei', monospace"
    fontSize: 11px
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: 0px
```

## Layout

Spacing follows a `4px` base grid with `2px` and `6px` micro-steps for compact `24px` disclosure rows. Conversation surfaces center an adaptive reading column (`680px`–`880px`) flanked by an optional `28px` turn rail and a `+32px` floating composer seat; coarse-pointer viewports expand interactive hit targets to `44px` minimum height. Responsive rules live in `@docs/design/surfaces-and-geometry.md#adaptive-layout`.

```yaml
spacing:
  0: 0px
  0_5: 2px
  1: 4px
  1_5: 6px
  2: 8px
  2_5: 10px
  3: 12px
  4: 16px
  5: 20px
  6: 24px
  8: 32px
  10: 40px
  12: 48px
  chat-min: 680px
  chat-max: 880px
  rail-width: 28px
  row-compact: 24px
  control-sm: 28px
  control-md: 32px
  control-lg: 40px
  touch-min: 44px
```

## Elevation & Depth

Flat structural containers separate with `0.5px` hairlines (`border-l1`..`border-l3`). Floating surfaces (`composer`, `menu`, `popover`, `hover-preview`, `dialog`, takeover cards) set `border: 0` and carry their `0.5px` perimeter ring inside the first layer of `box-shadow` (`elevation-soft`, `elevation-prominent`, `elevation-panel`), eliminating border-over-shadow haloing. Under `@media (forced-colors: active)`, floating surfaces restore `1px solid CanvasText` system borders. Full depth physics live in `@docs/design/surfaces-and-geometry.md#depth-and-borders`.

## Shapes

Radii map strictly by component scale and hierarchy (`xs` inline code/badges → `panel` floating composer & modal dialogs). Rectangular rounded containers progressively enhance with `corner-shape: superellipse(1.5)`, while `full` pills and circular icon buttons keep circular geometry (`@docs/design/surfaces-and-geometry.md#curvature`).

```yaml
rounded:
  none: 0px
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 20px
  panel: 28px
  full: 9999px
```

## Motion & Micro-interaction

Transitions animate only `opacity`, `transform`, and paint-only color properties (`color`, `background-color`, `border-color`) over `120ms`–`240ms` — never layout geometry. Running rows sweep a subtle `15deg` text shimmer; ongoing `StateDot` spinners share phase alignment. `@media (prefers-reduced-motion: reduce)` collapses transitions, shimmers, and dual-arc breathing, while slowing indeterminate spinner rotation (`3s` for ongoing `StateDot`, `2400ms` for `.aui-icon--spinner`) so active progress remains distinguishable.

```yaml
motion:
  state-change:
    duration: 120ms
    delay: 0ms
    timingFunction: "cubic-bezier(0.2, 0, 0, 1)"
  surface-enter:
    duration: 180ms
    delay: 0ms
    timingFunction: "cubic-bezier(0.16, 1, 0.3, 1)"
  surface-exit:
    duration: 130ms
    delay: 0ms
    timingFunction: "cubic-bezier(0.4, 0, 1, 1)"
  layout-shift:
    duration: 220ms
    delay: 0ms
    timingFunction: "cubic-bezier(0.2, 0, 0, 1)"
```

## Voice & Content Strategy

- **Tone**: Calm, direct, and factual. Omit marketing superlatives, conversational filler, and decorative subtitles.
- **Capitalization**: Sentence case across all headings, buttons, tabs, menus, and empty states. Never use tracked-out ALL-CAPS eyebrows in standard chrome.
- **Action labels**: Concrete verb or noun outcomes (`Approve`, `Always allow`, `Skip`, `Load older`, `Copy`), never vague `OK` or `Submit form`.
- **Telemetry**: Never fabricate `0ms` or `0 tokens` when producer timing or occupancy is unavailable; omit the indicator cleanly (`@packages/session/DESIGN.md#voice-and-telemetry-honesty`).

## Components

Foundational component slot tokens anchor cross-module visual proportions; target-specific recipes and extension slots are specified in `@packages/cli/DESIGN.md#components`.

```yaml
components:
  button-primary:
    backgroundColor: "{colors.light.accent-solid}"
    textColor: "{colors.light.ink-on-accent}"
    typography: "{typography.ui-sm-medium}"
    rounded: "{rounded.sm}"
    height: "{spacing.control-sm}"
    padding: "{spacing.2_5}"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.light.ink-secondary}"
    typography: "{typography.ui-sm-medium}"
    rounded: "{rounded.sm}"
    height: "{spacing.control-sm}"
    padding: "{spacing.2}"
  disclosure-row:
    backgroundColor: "transparent"
    textColor: "{colors.light.ink-secondary}"
    typography: "{typography.ui-sm}"
    rounded: "{rounded.sm}"
    height: "{spacing.row-compact}"
    padding: "{spacing.1_5}"
  user-bubble:
    backgroundColor: "{colors.light.surface-bubble}"
    textColor: "{colors.light.ink-primary}"
    typography: "{typography.ui-md}"
    rounded: "{rounded.xl}"
    padding: "{spacing.3}"
  code-card:
    backgroundColor: "{colors.light.surface-code}"
    textColor: "{colors.light.ink-primary}"
    typography: "{typography.code-md}"
    rounded: "{rounded.lg}"
    padding: "{spacing.3}"
  composer-panel:
    backgroundColor: "{colors.light.surface-input}"
    textColor: "{colors.light.ink-primary}"
    typography: "{typography.ui-md}"
    rounded: "{rounded.panel}"
    padding: "{spacing.3}"
  takeover-card:
    backgroundColor: "{colors.light.surface-module}"
    textColor: "{colors.light.ink-primary}"
    typography: "{typography.ui-md}"
    rounded: "{rounded.xl}"
    padding: "{spacing.4}"
  menu-surface:
    backgroundColor: "{colors.light.surface-menu}"
    textColor: "{colors.light.ink-primary}"
    typography: "{typography.ui-sm}"
    rounded: "{rounded.md}"
    padding: "{spacing.1}"
```

## Do's and Don'ts

- **Do** bind component rules exclusively to Tier-2 semantic tokens (`--aui-surface-*`, `--aui-ink-*`, `--aui-border-l*`, `--aui-state-*`, `--aui-radius-*`).
- **Don't** place raw hex/rgb/hsl/oklch/named color literals or off-scale `border-radius` pixels in consuming stylesheets.
- **Do** use `border: 0` with `--aui-elevation-{soft,prominent,panel}` on floating surfaces, restoring `1px solid` system borders only inside `@media (forced-colors: active)`.
- **Don't** stack `1px solid` boxes inside `1px solid` boxes or pair a neutral border with an elevation shadow.
- **Do** gate pointer hover background fills behind `@media (hover: hover)` and suppress click-induced focus rings via `:focus-visible:not([data-aui-focus-suppress])` under `[data-aui-modality="pointer"]`.
- **Don't** apply `corner-shape: superellipse(...)` to `--aui-radius-full` pills or `50%` circles.
- **Do** mirror the initiating subtree's resolved theme and custom `--aui-*` overrides onto `document.body` portals via `syncPortalTheme`.
- **Don't** render helper descriptions, duplicate headers, or `0ms` placeholder metrics that add visual noise without actionable signal.
