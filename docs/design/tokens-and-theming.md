# Tokens, Interchange & Theming

Normative design token primitives and semantic roles live in [DESIGN.md](../../DESIGN.md); target emitters derive platform-specific composites (such as CSS shadow stroke rings and `@media (forced-colors: active)` system keyword mappings). This document specifies the authoring taxonomy, W3C DTCG `2025.10` compilation contract, contrast rails for host brand rebinding, and theme authority precedence.

## Token Taxonomy

`DESIGN.md` defines a three-tier token DAG compiled by [`@pretty-aui/design`](../../packages/design/README.md) (`tokenContractVersion: "1.0.0"`):

1. **Tier 1 — Static Palette (`colors.palette.*`)**: Literal sRGB/hex primitives. Never referenced directly by UI components or stylesheets.
2. **Tier 2 — Semantic Roles (`colors.light.*`, `colors.dark.*`, `typography.*`, `rounded.*`, `spacing.*`, `motion.*`)**:
   - `colors.light` and `colors.dark` must expose an identical semantic key set (`symDiff === ∅`).
   - Dimensions (`rounded`, `spacing`, `typography.*.fontSize`, `typography.*.letterSpacing`) accept only `px` or `rem` (`rounded`, `spacing`, and `fontSize` must be non-negative; `letterSpacing` may be negative).
   - `typography.*.lineHeight` accepts only positive unitless multipliers.
   - `motion.*` maps `duration` and `delay` (`ms`) plus `timingFunction` (4-point cubic-bezier) to DTCG `$type: "transition"`.
3. **Tier 3 — Component Slots (`components.*`)**: Reference Tier-2 semantic roles (`{colors.light.<role>}` / `{typography.<role>}` / `{rounded.<level>}`) and export into the W3C DTCG `components` group across both modes.

### Portable Interchange & Native Target Emitters

`@pretty-aui/design` publishes standalone W3C DTCG `2025.10` mode files (carrying standard `$type`/`$value` records plus `$extensions["pretty-aui"]` contract metadata):

- `"@pretty-aui/design/tokens.light.dtcg.json"` — Standard W3C DTCG `2025.10` Light token graph.
- `"@pretty-aui/design/tokens.dark.dtcg.json"` — Standard W3C DTCG `2025.10` Dark token graph.
- `"@pretty-aui/design/tokens.resolver.json"` — W3C DTCG Resolver document declaring `theme: "light" | "dark"`.
- `"@pretty-aui/design/normalized-tokens.json"` — Resolved platform-neutral `NormalizedDesignSystem` consumed by target emitters (`web-dom` emitting Prettier-formatted `tokens.css`, `rust-tokens` emitting static Rust `ThemeTokens`).

## Contrast Rails

Both shipped palettes and host brand rebindings (validated via `validateSemanticContrast` in `@pretty-aui/design`) must satisfy alpha-composited WCAG 2.2 ratios across `surface-base`, `surface-module`, `surface-bubble`, `surface-code`, and composited `surface-menu`:

| Foreground / Stroke Role                    | Background Role(s)                                                                 | Minimum Ratio              |
| :------------------------------------------ | :--------------------------------------------------------------------------------- | :------------------------- |
| `ink-primary`                               | `surface-base`, `surface-module`, `surface-bubble`, `surface-code`, `surface-menu` | `7.0 : 1` (AAA body)       |
| `ink-secondary`, `ink-tertiary`, `ink-link` | `surface-base`, `surface-module`, `surface-bubble`, `surface-code`, `surface-menu` | `4.5 : 1` (AA text)        |
| `ink-muted`                                 | `surface-base`, `surface-module`, `surface-code`                                   | `4.5 : 1` (AA text)        |
| `ink-on-accent`                             | `accent-solid`                                                                     | `7.0 : 1`                  |
| `state-{info,success,warn,danger,done}-fg`  | Corresponding `state-*-bg` composited over `surface-base` and `surface-module`     | `4.5 : 1`                  |
| `border-l4`, `focus-ring`                   | `surface-base`, `surface-input`, `surface-module`                                  | `3.0 : 1` (AA non-text UI) |

Reading-surface text rails also apply to `surface-input`, `surface-code-banner`, `surface-layer-1` and `surface-layer-2`. `surface-layer-3` serves as a non-text meter track.

Luminance envelopes for host brand rebinding: Light primary reading surfaces maintain relative luminance `L >= 0.72`; Dark primary reading surfaces maintain `L <= 0.08`. Translucent surfaces resolve against their parent backdrop once (`surface-base` over `#ffffff` light / `#0b0e14` dark mode canvas, and layered/module/menu surfaces over that resolved `surface-base` or explicit parent surface) for both luminance envelopes and contrast ratios.

## Typography Fidelity

Fixed-size UI chrome roles (`ui-xl`..`ui-xxs`, `code-md`, `code-xs`) specify pre-multiplied `px` `letterSpacing` (`fontSizePx * trackingRatio`) so CSS, DTCG `2025.10`, Rust `Px`, and Android `sp` agree without `em` context drift.

In `web-dom`, prose and code bodies additionally expose user-scalable custom properties (`--aui-content-font-size: 14px`, `--aui-code-font-size: 12px`). Markdown headings derive via additive deltas (`calc(var(--aui-content-font-size) + ...)`) with `0px` tracking so zooming content never distorts glyph spacing. CJK fallback stacks list `PingFang SC`, `Hiragino Sans GB`, and `Microsoft YaHei` ahead of generic `monospace` to avoid bitmap `SimSun` fallback on Windows.

## Single Theme Authority & Portal Inheritance

1. **One Preference Writer per Host**: Standalone hosts without an existing scheme manager may load `color-scheme-bootstrap.js`. Hosts that already manage document color scheme (such as `jekyll-obsidian` writing `html[data-color-scheme]`) keep their single writer and do not install `color-scheme-bootstrap`.
2. **Nearest-Ancestor Precedence & `:root` Scope**: In `web-dom`, `tokens.css` sets default `color-scheme: light dark` on `:root`, binds base scale variables to `:root, .aui-root`, and re-scopes `light-dark()` color tokens on `:root, .aui-root, .light, .theme-light, .dark, .theme-dark, [data-color-scheme], [data-theme], [data-aui-theme], [data-aui-resolved-theme]` without resetting inherited `color-scheme` on nested `.aui-root` containers. Both CSS (`tokens.css`) and JS (`resolveEffectiveTheme` / `syncColorScheme` in [`@pretty-aui/core`](../../packages/core/README.md)) resolve theme from the nearest ancestor (including `root` itself under `theme: "host"`, ignoring its own library-written attributes) in descending priority:
   - `[data-aui-resolved-theme="light"|"dark"]`
   - `[data-aui-theme="light"|"dark"]`
   - `[data-theme="light"|"dark"]`
   - `[data-color-scheme="light"|"dark"]`
   - `.dark` / `.theme-dark` and `.light` / `.theme-light` classes
   - An explicit `"system"` or `"auto"` theme attribute at its respective attribute tier resets `color-scheme: light dark` at that subtree boundary (unless superseded by a higher-priority attribute on the same element) and resolves against OS `prefers-color-scheme`.
   - Computed `color-scheme` (`light` or `dark`), falling back to OS `prefers-color-scheme`.
3. **Body Portals (`syncPortalTheme`)**: Every overlay portaled to `document.body` (including `@pretty-aui/wikilink/preview` hovercards and `web-dom` menus/popovers/dialogs/rail previews) calls `syncPortalTheme(anchorEl, portalEl)` to mirror the initiating subtree's resolved theme and supported `--aui-*` brand/semantic token overrides (from both class/attribute rules and inline declarations, excluding layout/geometry properties), restoring prior portal inline values and priorities on teardown when still owned by the binding.
