# `@pretty-aui/wikilink`

Zero-DOM knowledge navigation engines: OFM syntax scanner, hover-preview lifecycle & HTML fragment allowlist sanitizer, typed-array force-graph solver, heading outline observer, and relation grouper. Depends only on `@pretty-aui/core`.

## Compiler-HTML Seam vs Raw-Text Scanner

- **Compiler-Produced DOM Seam (`./preview`, `./graph`, `./outline`, `./backlinks`)**: Binds exclusively to server/compiler-produced HTML anchors (defaulting to `[data-wikilink], .website-link[data-note-id]`) whose `href` is already basepath-resolved, plus precomputed public relation payloads (`PreviewCatalog`, `<template data-local-graph-data>`, `graph.v1.json`). Browser modules never recalculate publication visibility, duplicate-title disambiguation, or deployment base paths.
- **Raw-Text Scanner (`./syntax`)**: `scanWikilinks` and `parseWikilinkTarget` serve hosts that hold raw Markdown text in JavaScript. Conforms to `jekyll-obsidian` `OfmScanner` syntax rules: `[[target#heading|^block|alias]]`, `![[embed#fragment|size]]`, fenced code blocks inside blockquotes and lists, indented code blocks, inline backtick runs, raw HTML tags, `<!-- -->` and `%%` comments, `\!` / `\[` escapes, and NFC-normalized `^block-id` definitions.

## Hover Preview Engine & Sanitizer Allowlist (`./preview`)

- `createHoverPreviewController` manages pointer hover (`300ms` open delay, `100ms` close grace, touch excluded), `Alt+ArrowDown` keyboard expansion (`aria-keyshortcuts="Alt+ArrowDown"`), `flow` Tab exit to the next article focusable control, wheel boundary scroll containment, and nested hover stacks up to `maxStackDepth = 4`.
- Fetches note HTML with `credentials: "same-origin"`, verifies same-origin `response.url` (rejecting cross-origin redirects), and streams up to `maxResponseBytes = 1_048_576` (`1 MiB`), falling back to the catalog summary on network/size errors.
- `sanitizePreviewFragment` walks an inert `<template>` in one pass (`maxPreviewNodes = 2_000`), counting created nodes without post-hoc tree re-walks:
  - **Allowed elements**: `ABBR, B, BLOCKQUOTE, BR, CODE, DD, DEL, DL, DT, EM, H1..H6, HR, I, KBD, LI, MARK, OL, P, PRE, S, SMALL, STRONG, SUB, SUP, TABLE, TBODY, TD, TFOOT, TH, THEAD, TR, UL`.
  - **Catalog-reconstructed nested links**: `A` elements unwrap to text unless `data-note-id` exists in `PreviewCatalog` and its normalized pathname matches the catalog entry's canonical URL, in which case a fresh `<a class="website-link" data-note-id="..." href="...">` is constructed with zero raw fetched attributes copied.
  - **Blocked subtrees**: `AUDIO, BUTTON, CANVAS, EMBED, FORM, IFRAME, IMG, INPUT, MATH, NOSCRIPT, OBJECT, OPTION, PICTURE, SCRIPT, SELECT, SOURCE, STYLE, SVG, TEMPLATE, TEXTAREA, TRACK, VIDEO`.
  - **Allowed attributes**: `CODE[class]` matching `/^language-[a-z0-9_+-]+$/i`; `TH[scope]` in `{"row","col","rowgroup","colgroup"}`; `TH/TD[colspan|rowspan]` integer `1..100`.
- Weighted LRU cache (`maxEntries = 20`, `maxTotalNodes = 12_000`) stores template fragments and clones on mount so cache eviction never detaches live open parent cards.

## Force Graph Solver (`./graph`)

- `createForceGraphEngine` enforces producer admission bounds (`32` nodes / `64` edges local; `250` nodes / `1,000` edges global) and surfaces `{ truncated: true, totalNodes, totalEdges }` summaries cleanly when node arrays are empty.
- Allocates flat typed arrays (`Float32Array` `x, y, vx, vy, fx, fy, radius`; `Uint32Array` `edgeSrc, edgeDst`; `Int32Array` spatial grid `head, next`) once per mount with zero steady-state heap allocation.
- Caps spatial-cell pairwise comparisons (`MAX_CELL_COMPARISONS = 24` per node) and total solver steps (`MAX_SIMULATION_TICKS = 180`), runs a synchronous static layout under `prefers-reduced-motion: reduce`, sleeps via `IntersectionObserver` / `visibilitychange`, and leaves unmodified wheel/touch events to native page scrolling in `compact` mode unless `Ctrl`/`Meta` is pressed.
- Recipes pair `<canvas aria-hidden="true">` with a synchronized roving-focus semantic link overlay and preserve server-rendered `<details data-graph-fallback>` lists.
