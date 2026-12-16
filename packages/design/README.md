# `@pretty-aui/design`

Zero-dependency portable semantic design token contract (`tokenContractVersion: "1.0.0"`), strict [`DESIGN.md`](../../DESIGN.md) parser & normalizer, W3C Design Tokens Format (`2025.10`) exporter, and alpha-composited WCAG 2.2 contrast-rail validator.

## Exported Artifacts & Retrieval Paths

Non-JavaScript and multi-platform build pipelines (Rust `build.rs`, Python wheels, Ruby static compilers, Android Gradle tasks) retrieve precompiled JSON directly from the packed tarball or package exports without installing `pretty-aui` (CLI):

- `@pretty-aui/design/tokens.light.dtcg.json` — Pure W3C DTCG `2025.10` Light token file (`$schema: "https://www.designtokens.org/schemas/2025.10/format.json"`).
- `@pretty-aui/design/tokens.dark.dtcg.json` — Pure W3C DTCG `2025.10` Dark token file.
- `@pretty-aui/design/tokens.resolver.json` — W3C DTCG `2025.10` Resolver document declaring the `theme` (`"light" | "dark"`) context over `./tokens.light.dtcg.json` and `./tokens.dark.dtcg.json`.
- `@pretty-aui/design/normalized-tokens.json` — Resolved platform-neutral `NormalizedDesignSystem` (`tokenContractVersion: "1.0.0"`) consumed by target code generators (`web-dom` CSS emitter).
- `@pretty-aui/design` (`.`) — Programmatic TypeScript/ESM API: `TOKEN_CONTRACT_VERSION`, `DTCG_FORMAT_SCHEMA`, `parseDesignMarkdown`, `compileDesignSystem`, `emitDtcgArtifacts`, `validateSemanticContrast`, `DEFAULT_CONTRAST_RAILS`, and `validateExternalReferenceGraph`.

## Strict Authoring & Validation Invariants

- **Single Normative Token Tree**: Only root `DESIGN.md` may declare YAML token blocks (`version: alpha`, `name`, `description`, `colors`, `typography`, `rounded`, `spacing`, `motion`, `components`). Duplicate top-level keys across fenced blocks, flattened hyphen-vs-group collisions, alias cycles, and reference chains deeper than `10` hops fail compilation.
- **Mode Symmetry**: `colors.light` and `colors.dark` must declare identical semantic role keys; `colors.palette` holds literal sRGB/hex primitives only.
- **Typed Units**: Dimensions (`rounded`, `spacing`, `typography.*.fontSize`, `typography.*.letterSpacing`) accept `px` or `rem` only (rejecting `em`, `%`, `vw`, and negative values on `rounded`, `spacing`, and `fontSize`). `typography.*.lineHeight` requires a positive unitless multiplier. `motion.*` requires `ms` durations/delays and valid CSS easing functions mapped to 4-point `[x1, y1, x2, y2]` cubic-bezier tuples.
- **Bounded `@`-Reference Traversal**: External `@<path>[#<fragment>]` inline code references resolve from `realpath(baseDir)`, reject leading `/`, `..` escapes, `.references/`, `.local/`, and `node_modules/`, track a `visited` set (max depth `5`), and verify Markdown `#heading-slug` anchors.
- **Alpha-Composited Contrast Rails**: `validateSemanticContrast` composites translucent inks, state fills, and borders over `surface-base`, `surface-module`, `surface-bubble`, `surface-code`, and composited `surface-menu` across both shipped modes and host-rebound palettes (`psycheval`, `jekyll-obsidian`, `harness-plugins`).
