# `@pretty-aui/design` Subtree Rules

- Zero external runtime dependencies and zero imports from `@pretty-aui/core`, `@pretty-aui/wikilink`, `@pretty-aui/session`, `@pretty-aui/acp`, or `pretty-aui`.
- Keep the core parser, normalizer, DTCG `2025.10` serializer, and WCAG 2.2 contrast-rail evaluator runtime-neutral (pure ECMAScript strings/numbers/objects without `window` or `document`); confine filesystem `realpath` traversal for `@`-reference checking to an explicit Node subpath or injected reader callback.
- Increment `TOKEN_CONTRACT_VERSION` whenever `NormalizedDesignSystem` fields or required semantic role keys change, independent of the workspace package SemVer.
- Cover mode-divergent aliases, unit rejections (`em`, `%`, dimension `lineHeight`), `@`-reference cycles/escapes, alpha-composited contrast rails, and `web-dom` token emitter output in `tests/design/`.
