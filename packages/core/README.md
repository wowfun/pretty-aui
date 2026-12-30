# `@pretty-aui/core`

Zero-dependency behavioral controllers, geometry, layer dismissal, input-modality & portal-theme inheritance, focus management, and scroll primitives for caller-owned DOM elements.

## Ownership & Zero-DOM Contract

- `@pretty-aui/core` never constructs UI elements, templates, CSS rules, or localized strings. Callers (typically `pretty-aui` copied recipes) own element creation and pass elements into `@pretty-aui/core` binders.
- All dynamic inline styling uses CSSOM (`element.style.setProperty` / `removeProperty`), never `setAttribute("style", ...)`.
- Every behavior handle exposes deterministic `destroy()` teardown; top-level module evaluation never touches `window` or `document`.

## Behavioral Contracts

- `reconcileChildren(parent, children)` removes obsolete nodes before ordering the retained and new elements. Inserting or dropping siblings preserves focus on retained controls.
- **Modality, Coarse Pointer & Portal Theme Inheritance (`./dom`, `./focus`)**:
  - `trackInputModality(scope)` maintains per-document reference-counted capture listeners writing `data-aui-modality="keyboard" | "pointer"` on `documentElement` and on any enclosing open shadow hosts of `scope`; `focusWithoutRing(el)` moves focus programmatically while suppressing pointer-click focus outlines on non-editable controls.
  - `isCoarsePointer(win)` detects `(pointer: coarse)` / `(any-hover: none)` so overlays skip unsolicited mobile virtual-keyboard auto-focus and `menu` recipes promote to bottom sheets.
  - [Overlay and focus scope](DESIGN.md#overlay-and-focus-scope) defines how `getOverlayRoot`, `getDialogRoot`, `getActiveElementInScope`, and `hasBlockingModal` work across documents, dialogs and shadow roots.
  - `resolveEffectiveTheme(el)` walks nearest ancestors (`[data-aui-resolved-theme]` / `[data-aui-theme]` > `[data-theme]` / `[data-color-scheme]` > `.dark`/`.light` classes > computed `color-scheme` > system `prefers-color-scheme`, stopping at explicit `"system"`/`"auto"` boundaries). `syncPortalTheme(sourceEl, portalEl)` mirrors the resolved theme attribute and inline/subtree `--aui-*` custom properties onto portals through a document-shared observer.
- **Document Layer Registry (`./layers`)**: Keyed per `element.ownerDocument`. Supports nested parent-child layers, IME-safe `Escape` (dismissing deepest active layer only), and distinct pointer dismissal rules:
  - Modal backdrop dismissal requires a **matching primary `pointerdown` and `pointerup` release on the backdrop itself** (resolving touch/pen implicit pointer capture via `ownerDocument.elementFromPoint` and resetting on `pointercancel`) so text-selection drags across modal boundaries never close the dialog.
  - Non-modal popovers dismiss on outside `pointerdown` ignoring classic scrollbar gutter drags.
- **Collision Positioning (`./position`)**: Pure `computePlacement` resolves flip, shift, available bounds, and RTL logical sides (`start`/`end`, re-evaluating effective `dir` dynamically). `trackPosition` publishes `--aui-available-width` and `--aui-available-height` via CSSOM, places synchronously on bind and scroll (including `visualViewport` scroll and ignoring scroll events originating inside the floating surface), coalesces resize and observer bursts to animation frames, follows moving geometry across frames until settled, and allows callers to disable document-wide mutation observation (`observeMutations: false`).
- **Focus & Tab Modes (`./focus`)**:
  - `trap`: Cycles `Tab` / `Shift+Tab` inside modal controls and restores focus along an ordered fallback chain on close (`finalFocus` -> opener -> pre-open active element).
  - `flow`: Non-modal hover/preview mode where `Shift+Tab` from the first control returns to the anchor, forward `Tab` from the last control closes the surface and focuses the next tabbable document element after the anchor, and `Tab` directly off the anchor closes the surface.
  - `native`: Preserves native browser form Tab/Space/Enter semantics while closing on `Escape` back to trigger.
  - `createRovingFocus`: Arrow/Home/End navigation across live DOM items without index bookkeeping.
- **Scrollbar Compensation (`./scrollbar`)**: `measureScrollbarCompensation({ scrollContainer, target, property })` measures `offsetWidth - clientWidth` on the caller-specified scroll owner on bind and `ResizeObserver`, writing zero for overlay scrollbars and cleaning up the CSS custom property on teardown.
- **Native Dialog (`./native-dialog`)**:
  - `bindNativeDialog`: Standalone lightweight binder (imports only internal `./dom-base` and `./portal-theme`, never `focus`/`layers`/`position`/`scrollbar`) so native `<dialog>` hosts stay isolated from overlay/positioning bundles. Honors `[autofocus]` before other focusable controls (or an explicit `initialFocus`), restores movable content to its placeholder before returning, and restores focus to `opener ?? previousActiveElement`.
- **Overlays, Pointer Corridors, Controls, Search Panel, Shortcuts & Scroll (`./overlays`, `./controls`, `./search-panel`, `./shortcuts`, `./scroll`)**:
  - `bindDialogBehavior`, `bindPopoverBehavior`, `bindMenuBehavior`, `bindDrawerBehavior`, `bindTabsBehavior`, `bindDisclosureBehavior` (automatically invoking `syncPortalTheme` when floating surfaces live outside the anchor's theme subtree).
  - `createPointerCorridor`: Optional dwell/grace bridge between a trigger and a portaled hovercard without duplicating `@pretty-aui/wikilink/preview`'s nested preview stack.
  - `createChoiceModel`, `createNoticeTimer`, `writeClipboard`, `syncColorScheme`.
  - `./search-panel` & `./dom` (`observeElementHeight`): Zero-DOM fuzzy subsequence matching with UTF-16 highlight ranges, debounced single-in-flight async query scheduling, localized template formatting, list keyboard navigation, and passive `ResizeObserver` height tracking.
  - `./shortcuts`: Zero-DOM cross-platform shortcut normalization, IME-safe key-event recording, runtime event matching, platform keycap formatting, conflict detection, and weighted fuzzy command filtering.
  - `createStreamScroller` (`isPinned`, `canScrollUp`, `canScrollDown`, `pinToBottom`, `notifyContentGrew`, `capturePrependAnchor`, `restorePrependAnchor`, `destroy`) publishing `data-pinned`, `data-can-scroll-up`, and `data-can-scroll-down` with rAF-coalesced edge/follow updates and zero synchronous layout reads during token append. `trackAutoHideScrollbars` marks its container `data-scrolling` during scroll activity.
