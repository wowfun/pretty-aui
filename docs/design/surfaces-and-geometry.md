# Surfaces, Elevation & Geometry

This specification defines spatial depth, border physics, curvature, adaptive layout, and input-modality adaptations for all targets implementing [DESIGN.md](../../DESIGN.md).

## Depth and Borders

Interfaces use four functional depth tiers without stacked box-in-box borders:

1. **Base Canvas (`surface-base`)**: Primary reading and transcript plane. Zero border, zero shadow.
2. **Flat Structural Modules (`surface-layer-1..3`, `surface-code`, `surface-bubble`)**:
   - Separated only where structural grouping requires it using a `0.5px` neutral hairline (`border-l1` for dividers, `border-l2` for code/tool cards, `border-l3` for inactive form inputs).
   - User bubbles (`surface-bubble`) rely on fill contrast and `rounded.xl` (`20px`) without an outer border.
3. **Elevated Floating Surfaces (`composer-panel`, `menu-surface`, `popover`, `hover-preview`, `takeover-card`, `dialog`)**:
   - Always set `border: 0` in standard color modes and render their `0.5px` perimeter ring as the first layer of `box-shadow`:
     - `--aui-elevation-soft`: `0 0 0 0.5px var(--aui-border-l2), 0 4px 16px -2px var(--aui-shadow-ambient)` (floating composer, subtle docks).
     - `--aui-elevation-prominent`: `0 0 0 0.5px var(--aui-border-l2), 0 12px 28px -4px var(--aui-shadow-key)` (menus, popovers, hovercards, turn-rail previews).
     - `--aui-elevation-panel`: `0 0 0 0.5px var(--aui-border-l2), 0 24px 48px -8px var(--aui-shadow-key)` (modal dialogs, composer-seat takeover cards).
   - **Translucent Menu Material**: `menu-surface` pairs `surface-menu` with `backdrop-filter: blur(32px) saturate(150%)`. Modal dialog backdrops (`scrim-modal`) use dim tint only without full-viewport blur cost.
4. **Forced-Colors Restoration**: Because user agents strip `box-shadow` under `@media (forced-colors: active)`, elevated surfaces and selected pills explicitly restore `border: 1px solid CanvasText` (or `Highlight` when selected) inside `@media (forced-colors: active)`.

## Curvature

Corner radius reflects container scale and nesting (`outer radius >= inner radius + padding` where nested):

- `xs` (`4px`): Inline code spans, `<kbd>` keycaps, micro status tags (`< 20px` tall).
- `sm` (`8px`): Compact `24px`–`32px` buttons, disclosure row hover highlights, stats pills, menu items.
- `md` (`12px`): `36px`–`40px` form inputs, segmented controls, question option rows, floating menus, and popovers.
- `lg` (`16px`): Code blocks, terminal/read/diff/search/web cards, and hover previews.
- `xl` (`20px`): User message bubbles, takeover panels (`ApprovalPanel`, `QuestionComposer`, `PlanReviewPanel`), compact session cards.
- `panel` (`28px`): Floating `Composer`, modal dialogs, and mobile bottom sheets.
- `full` (`9999px`): Circular icon buttons (`Send`, `Stop`, `toBottom`), status dots, and pill counters.

Under `@supports (corner-shape: superellipse(1.5))`, `base.css` applies `corner-shape: superellipse(1.5)` strictly to explicit rectangular rounded surface classes—never via universal `*` selectors and never on `--aui-radius-full` or `50%` circles.

## Adaptive Layout

- **Responsive Reading & Control Columns**: Primary reading and workspace panes clamp prose line measure for legibility while expanding fluidly inside narrow split panes and drawers without horizontal overflow.
- **Container-Driven Auxiliaries**: Secondary rails, side inspectors, and dense metadata tags adapt via container queries (`@container`) rather than viewport-only assumptions so components embed cleanly inside full pages, split panes, or compact host cards.
- **Scrollbars**: Mutual-exclusion dual-engine skinning uses `scrollbar-width: thin` where `::-webkit-scrollbar` is unsupported, and a `5px` pill thumb (`scrollbar-thumb` → `scrollbar-thumb-hover`) in Chromium/WebKit.

## Input Modality & Touch Ergonomics

- **Keyboard-Only Control Focus Rings**: Modality tracking toggles `data-aui-modality="keyboard" | "pointer"`. Pointer clicks and programmatic focus restoration suppress click-induced outlines on buttons and disclosure headers. Editable fields and keyboard navigation use a `2px solid var(--aui-focus-ring)` outline by default. The [composer model picker](../../packages/session/docs/design/composer-takeovers-and-ledger.md) defines focus feedback for its borderless search and option rows.
- **Pointer Hover Gate**: Interactive hover fills wrap inside `@media (hover: hover)` so touch taps never leave sticky hover highlights.
- **Coarse-Pointer Adaptation**: Under `@media (pointer: coarse)`:
  - Text inputs enforce a `16px` minimum font-size floor to prevent mobile viewport zoom-on-focus.
  - Interactive rows and buttons expand hit targets to `>= 44px` (`touch-min`).
  - Anchored selection menus promote to bottom-anchored modal sheets with focus containment and backdrop dismissal rather than cramped floating popovers (see [`packages/core/DESIGN.md`](../../packages/core/DESIGN.md)).
