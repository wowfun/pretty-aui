# `@pretty-aui/wikilink` Subtree Rules

- Depends solely on `@pretty-aui/core`; zero third-party runtime dependencies.
- Keep card header markup, `<canvas>` + accessible link overlay DOM construction, CSS, and localized label defaults inside `packages/cli/registry/src/ui/{hover-preview,relationship-graph,outline,backlinks}`; this package owns only syntax scanning, sanitized body fragment extraction, preview/cache lifecycle, force-layout math, and scroll-spy observation.
- Retain `jekyll-obsidian` MIT attribution in `LICENSE` and `THIRD_PARTY_NOTICES.md`.
- Maintain shared OFM conformance test cases in `tests/wikilink/` whenever `src/syntax.ts` changes.
