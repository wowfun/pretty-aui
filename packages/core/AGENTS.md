# `@pretty-aui/core` Subtree Rules

- Zero external dependencies (`dependencies` and `peerDependencies` must remain empty).
- Never create visible UI elements (`document.createElement` is forbidden except for inert measurement if ever needed, which should prefer `getBoundingClientRect` / `offsetWidth` on caller elements), never embed CSS strings, and never call `setAttribute("style", ...)`.
- Key all document-level registries by `element.ownerDocument` via `WeakMap<Document, ...>` so multi-iframe hosts and parallel JSDOM/Playwright tests never leak state.
- Add unit tests in `tests/core/` for every geometry, focus, layer gesture, and scroll-pinning invariant changed.
