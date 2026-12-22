---
version: alpha
name: pretty-aui-wikilink
description: Module-level knowledge navigation, nested hover-preview, force-graph, and SSR progressive-enhancement UX for @pretty-aui/wikilink.
omitted:
  - colors
  - typography
  - rounded
  - Voice & Content Strategy
---

# `@pretty-aui/wikilink` Knowledge Navigation Design

## Overview

`@pretty-aui/wikilink` powers calm, progressive-enhancement knowledge reading: catalog-verified `[[wikilink]]` hovercards, interactive local/global relationship graphs, scroll-spy outlines, and grouped backlinks. Global semantic tokens and contrast rails live in [root DESIGN.md](../../DESIGN.md); XSS sanitization and fetch caps live in [README.md](./README.md) and [AGENTS.md](./AGENTS.md).

## Layout

- **Nested Hover-Preview Stack (`createHoverPreviewController`)**: Anchors open after a `300ms` pointer dwell (`100ms` close grace, touch excluded) or `Alt+ArrowDown` keyboard trigger, stacking up to `maxStackDepth = 4` levels deep with `bindWheelBoundaryContainment` so scrolling a preview body never scrolls the underlying article.
- **Server-Rendered Document Preservation**: On static/SSR hosts (such as `jekyll-obsidian`), server templates remain the single owner of initial semantic HTML:
  - `outline` enhances existing `[data-outline-link]` anchors in place with scroll-spy `aria-current="location"` without replacing SSR list markup.
  - `backlinks` groups and filters incoming/outgoing relations while preserving navigable `<a>` fallbacks when JavaScript is disabled.

## Elevation & Depth

- **Hovercard Surface & Theme Inheritance**: Preview surfaces mount on `rounded.lg` (`16px`) `--aui-elevation-prominent` cards and invoke `syncPortalTheme(anchor, card.surface)` automatically so nested light/dark subtrees and host brand themes (`docs`, `minimal`) carry into `document.body` portals.
- **Accessible Graph Overlay**: `relationship-graph` pairs `<canvas aria-hidden="true">` (resolving `--aui-graph-{node,accent,embed,edge,surface}`, `--aui-ink-{primary,tertiary}`, and `--aui-surface-*` via computed CSS colors) with keyboard-focusable native `<a>` hit targets, optional IME-safe concept filter/focus search (`searchable` / `[data-graph-search]`), non-blocking partial-subgraph status summaries (`status: "partial"`), and `<details data-graph-fallback>` lists (`status: "stats_only"` when nodes are omitted). One tab stop and arrow keys cover all nodes, including the non-navigating current note in local views. Unmounting removes the interactive stage and restores the host status and fallback. Disc area increases with the number of distinct neighboring notes in the complete graph. Repeated links to the same note count once. Isolated notes remain visible and hub radii approach a size limit for each view. Nodes use the theme’s graph-node color until hovered, focused, or matched by active graph search. Both normal and highlighted discs must contrast at least 3:1 against the graph surface. Titles are centered below their discs and never abbreviated. The layout reserves room at the canvas edges and separates measured titles from one another and from nearby discs. The current note and dragged anchors stay fixed during separation. When projected titles still overlap, reserve space first for the hovered, focused, or primary search-matched note, then the current note and higher-degree notes. Suppress only conflicting text. Keep every disc, native link and accessible name available. Reevaluate visibility as the view changes. The hovered or keyboard-focused title is larger and paints last. In forced-colors mode the canvas uses the system palette.
- Preview cards mark bodies cut at the sanitized-node limit and keep the full note accessible from the title. Cards opened inside a modal stay in that modal.

## Motion & Micro-interaction

- **Keyboard `flow` Tab Exit**: Pressing `Tab` past the last link inside a hovercard closes that preview level cleanly and advances focus to the next document control after the originating wikilink anchor; `Shift+Tab` returns focus to the anchor.
- Hover or keyboard focus colors the note and its incident edges with the graph accent. First-degree neighbors retain their normal contrast. Unrelated nodes and edges fade over 140 ms. Double-clicking empty space zooms around the pointer (Shift reverses direction). With a note focused, + and − zoom around it. Reduced motion applies the final zoom and emphasis immediately.
- On first becoming visible, the discs grow to their degree-based radii and the drawing fades in over 400 ms while the layout settles. Offscreen time does not consume the entrance. By default the graph follows the system motion preference. Reduced motion shows the final sizes and opacity on the first paint. A reader can explicitly choose motion for a graph through its host. The same choice governs both drawing and simulation.
- The current note starts in the center. Dragging it with a mouse or finger moves its anchor to the drop position. The surrounding layout can settle around it. All other nodes release on drop or cancellation, including under reduced motion. A touch drag elsewhere on a compact graph scrolls the page.
- **Bounded Graph Settling**: Force-graph ticks decay velocity smoothly and halt simulation when idle or under `prefers-reduced-motion: reduce`, resuming only on pointer drag, zoom, or resize.

## Components

`@pretty-aui/wikilink` exposes headless OFM syntax scanning, `<template>`-sanitized nested hover-preview lifecycle, bounded force-graph layout math, scroll-spy outline tracking, and relation grouping; visible DOM markup and `<canvas>` overlays live in [`packages/cli/DESIGN.md`](../cli/DESIGN.md).

## Do's and Don'ts

- **Do** preserve server-rendered outline, relation, and `<details data-graph-fallback>` markup so documents remain 100% readable and navigable without JavaScript.
- **Don't** trigger hover previews on coarse/touch pointers where hover dwell intercepts link navigation.
- **Do** resolve semantic `--aui-graph-*`, `--aui-ink-*`, and `--aui-surface-*` tokens through computed CSS color evaluation at paint time so `light-dark()` tokens render accurately on `<canvas>` across live theme switches.
- **Don't** allow untrusted preview HTML outside the allowlisted inert `<template>` sanitizer in `@src/preview.ts`.
