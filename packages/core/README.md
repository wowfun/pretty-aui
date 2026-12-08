# `@pretty-aui/core`

Zero-dependency behavioral controllers, geometry, layer dismissal, focus management, and scroll primitives for caller-owned DOM elements.

## Ownership & Zero-DOM Contract

- `@pretty-aui/core` never constructs UI elements, templates, CSS rules, or localized strings. Callers (typically `pretty-aui` copied recipes) own element creation and pass elements into `@pretty-aui/core` binders.
- All dynamic inline styling uses CSSOM (`element.style.setProperty` / `removeProperty`), never `setAttribute("style", ...)`.
- Every behavior handle exposes deterministic `destroy()` teardown; top-level module evaluation never touches `window` or `document`.

## Behavioral Contracts

- **Document Layer Registry (`./layers`)**: Keyed per `element.ownerDocument`. Supports nested parent-child layers, IME-safe `Escape` (dismissing deepest active layer only), and distinct pointer dismissal rules:
  - Modal backdrop dismissal requires a **matching primary `pointerdown` and `pointerup` release on the backdrop itself** (resolving touch/pen implicit pointer capture via `ownerDocument.elementFromPoint` and resetting on `pointercancel`) so text-selection drags across modal boundaries never close the dialog.
  - Non-modal popovers dismiss on outside `pointerdown` ignoring classic scrollbar gutter drags.
- **Collision Positioning (`./position`)**: Pure `computePlacement` resolves flip, shift, and RTL logical sides (`start`/`end`). `trackPosition` places synchronously on bind, writes `data-side`, `data-align`, `--aui-available-width`, and `--aui-available-height`, tracks via `requestAnimationFrame` while geometry moves, sleeps after still frames, and wakes on scroll, resize, or DOM mutation.
- **Focus & Tab Modes (`./focus`)**:
  - `trap`: Cycles `Tab` / `Shift+Tab` inside modal controls and restores focus along an ordered fallback chain on close (`finalFocus` -> opener -> pre-open active element).
  - `flow`: Non-modal hover/preview mode where `Shift+Tab` from the first control returns to the anchor, forward `Tab` from the last control closes the surface and focuses the next tabbable document element after the anchor, and `Tab` directly off the anchor closes the surface.
  - `native`: Preserves native browser form Tab/Space/Enter semantics (for filter popovers containing checkboxes and buttons) while closing on `Escape` back to trigger.
  - `createRovingFocus`: Arrow/Home/End navigation across live DOM items without index bookkeeping.
- **Scrollbar Compensation (`./scrollbar`)**: `measureScrollbarCompensation({ scrollContainer, target, property })` measures `offsetWidth - clientWidth` on the caller-specified scroll owner (such as a bounded workspace pane after document scroll lock) on bind and `ResizeObserver`, writing zero for overlay scrollbars and cleaning up the CSS custom property on teardown.
- **Overlays, Controls & Scroll (`./overlays`, `./controls`, `./scroll`)**:
  - `bindDialogBehavior`: Coordinates native `<dialog>` (or `role="dialog"` container), optional `<template>` hydration and comment-placeholder movable content restoration before close/page-swap, and parent modal suspension/restoration when a child modal opens.
  - `bindPopoverBehavior`, `bindMenuBehavior`, `bindDrawerBehavior`, `bindTabsBehavior`, `bindDisclosureBehavior`.
  - `createChoiceModel` (single, multi, and rank-ceiling-clamped selection), `createNoticeTimer` (auto-dismiss with hover/focus pause), `writeClipboard`, `syncColorScheme` (`light | dark | system | host` scoped to a target root without mutating `:root` when embedded).
  - `createStreamScroller` (`isPinned`, `pinToBottom`, `notifyContentGrew`, `destroy`) using `ResizeObserver` and scroll distance thresholds without synchronous layout loops during token append, plus `trackAutoHideScrollbars`.
