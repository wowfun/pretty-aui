---
version: alpha
name: pretty-aui-core
description: Module-level interaction, focus modality, overlay handoff, portal theme mirroring, and stream-scroll UX for @pretty-aui/core.
omitted:
  - colors
  - typography
  - rounded
  - Voice & Content Strategy
---

# `@pretty-aui/core` Interaction & Overlay Design

## Overview

`@pretty-aui/core` owns headless interaction choreography across pointer, keyboard, and touch modalities without constructing DOM nodes or owning CSS. Normative visual tokens and cross-module surface rules live in [root DESIGN.md](../../DESIGN.md) and [`docs/design/`](../../docs/design/surfaces-and-geometry.md); runtime invariants live in [README.md](./README.md) and [AGENTS.md](./AGENTS.md).

## Layout

- **Collision-Aware Anchored Placement (`computePlacement`, `trackPosition`)**: Floating popovers, menus, and hovercards publish `--aui-available-width` and `--aui-available-height` via CSSOM (`element.style.setProperty`) and flip across logical/physical axes before clipping against `visualViewport`.
- **Coarse-Pointer Sheet Promotion (`bindMenuBehavior`)**: When `isCoarsePointer` matches (`(pointer: coarse)`), anchored menus set `data-presentation="sheet"`, clear fixed anchor coordinates, lock background scroll when configured, trap focus modally, and dismiss on backdrop press or `Escape`.
- **Stream Scroll Anchoring (`createStreamScroller`)**: Maintains bottom-pinning within `thresholdPx` (`32px`), exposes `data-can-scroll-up` / `data-can-scroll-down` for declarative scroll-fade cues, and preserves viewport reading position across older-history prepends via `capturePrependAnchor` / `restorePrependAnchor`.
- **Adaptive Height Observation (`./dom`)**: Passive `ResizeObserver`-driven `observeElementHeight` with deduplicated integer pixel reporting (falling back to rAF-coalesced layout reads only when `ResizeObserver` is unavailable).
- **Search Panel Filtering (`./search-panel`)**: Pure ranked fuzzy-subsequence matching across labels, path basenames, aliases, and keywords with exact UTF-16 highlight indices, debounced single-in-flight query scheduling, and wrap-around keyboard index stepping.
- **Shortcut Normalization, Recording & Conflict Detection (`./shortcuts`)**: Pure cross-platform accelerator parsing/normalization, IME/dead-key/AltGraph-safe key capture, runtime event matching, platform keycap formatting, and duplicate-binding conflict detection.

## Elevation & Depth

### Overlay and focus scope

`getOverlayRoot` prefers an explicit parent, then the trigger's nearest dialog (including one being assembled before opening), its shadow root, and finally the owner document body. Top-layer native `<dialog>` surfaces use `getDialogRoot`, which prefers an explicit parent, then the opener's shadow root, and finally the owner document body without nesting inside an ancestor `<dialog>`. An unanchored overlay uses the supplied parent or the document body. `getActiveElementInScope` reads focus in the component's tree and falls back to the owner document when focus is elsewhere. Document listeners use composed event paths to recognize interactions inside open shadow roots. Fixed overlays use viewport coordinates. Transforms, filters, perspective, containment and some `will-change` values on ancestors can establish a different containing block. Shadow hosts can also clip content or limit stacking. Choose an explicit parent outside those ancestors (such as `document.body` with the component styles installed there) or a suitable parent inside the active modal dialog. A modal dialog in the top layer makes outside controls inert. Anchored menus, popovers and native `<dialog>` binders can supply `resolveMountHost` to choose their parent on each open. Position tracking listens for non-composed scroll events in each enclosing shadow tree of an element anchor. For virtual anchors, call `updateNow()` when their internal scroll containers move.

Theme resolution, ancestor visibility, text direction and modality tracking cross open shadow hosts up to the document root.

- **Portal Theme Mirroring (`syncPortalTheme`)**. Every overlay mounted outside its initiating subtree resolves explicit theme attributes, host theme classes and color scheme from the trigger ancestry, then mirrors `resolveEffectiveTheme(sourceEl)` onto `data-aui-resolved-theme` and forwards subtree `--aui-*` brand overrides live while open, cleaning up on close.
- **Backdrop Dismissal Discipline**: Modal `<dialog>` and custom dialog/drawer backdrops dismiss only when both `pointerdown` and `pointerup` occur outside the surface, preventing text-selection drags from accidentally closing modals.

## Motion & Micro-interaction

- **Modality-Gated Focus Rings (`trackInputModality`, `focusWithoutRing`)**: Pointer clicks and programmatic focus restoration set `data-aui-modality="pointer"` on `documentElement` and on open shadow hosts opted in via `trackInputModality(scope)` (plus transient `data-aui-programmatic-focus="true"`), suppressing noisy control rings until the first non-modifier `keydown` (`Tab` / arrow keys) immediately reveals the `2px` focus ring.
- **Diagonal Pointer Corridors (`createPointerCorridor`)**: Hosts can use this helper for non-modal hover handoffs. It attaches a transient safe-triangle `pointermove` listener only while crossing from anchor to floating card, detaching immediately upon entry or corridor exit.

## Components

`@pretty-aui/core` provides headless DOM lifecycle, document-shared portal theme synchronization, focus-trap/roving behaviors, collision-aware placement, nested Escape/layer routing, native `<dialog>` and custom overlay bindings, and rAF-coalesced stream-scroll pinning under `src/`.

## Do's and Don'ts

- **Do** call `syncPortalTheme` whenever an overlay surface may live outside its trigger's DOM subtree.
- **Don't** keep permanent document `pointermove` listeners active when no hover corridor handoff is in flight.
- **Do** restore focus deterministically to the opener on `Escape` or modal sheet selection without triggering an unwanted pointer-mode focus ring.
- **Don't** mutate `style` via `setAttribute("style", ...)`; always use `setCssVar` / `setInlineStyle` (`style.setProperty`).
