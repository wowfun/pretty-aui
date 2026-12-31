# `@pretty-aui/cli` & Multi-Target UI Registry

Zero-runtime-dependency CLI, multi-target UI recipe registry (`targets/web-dom`), and bundler-free browser ESM vendor exporter for `@pretty-aui/*`.

## Multi-Target Registry & `web-dom` Build Artifacts

Registered targets live under `packages/cli/registry/targets/<target>/` and emit `dist/registry/targets.json` (`RegisteredTargetDescriptor`, `schemaVersion: 1`, declaring `id`, `tokenContractVersion`, `languages`, `importModes`, `assetKinds`, `supportedCommands`, and `manifestPath`).

For the shipped `"web-dom"` target (`packages/cli/registry/targets/web-dom/`), `packages/cli` is the sole canonical owner of visible DOM construction, `@layer aui.tokens, aui.base, aui.components` stylesheets, and default English `Labels`. During `pnpm build`, `packages/cli` precompiles:

- `dist/registry/targets/web-dom/ts/` — canonical TypeScript recipes (`importMode: "package"`).
- `dist/registry/targets/web-dom/js/` — TypeScript AST-transformed JavaScript recipes with `// @ts-check` and complete JSDoc annotations (`importMode: "vendor"` or `"package"`).
- `dist/registry/targets/web-dom/styles/` — `@layer aui.tokens, aui.base, aui.components` stylesheets (`tokens.css` compiled deterministically from [`DESIGN.md`](../../DESIGN.md) via [`@pretty-aui/design`](../design/README.md)), zero inline `style=` attributes, plus classic blocking `color-scheme-bootstrap.js` for standalone hosts without an existing scheme bootstrap.
- `dist/vendor/` — bundler-free browser ESM graph (`pretty-aui.js` root entry, bidirectionally verified package subpath modules, shared `chunks/*.js`, `.d.ts` declarations, `.map` source maps, `LICENSE`, and `THIRD_PARTY_LICENSES.txt`). Every entry reaching `@pretty-aui/acp` / `zod` prepends `globalThis.__zod_globalConfig ??= {}; globalThis.__zod_globalConfig.jitless = true;` at byte 0.

## Canonical Host Extension Slots (`session-panel` & `composer`)

See the [composer focus rules](../session/docs/design/composer-takeovers-and-ledger.md) for text entry and keyboard navigation.
Only enabled attachment kinds mount file inputs. Images are enabled by
default and generic files require `allowFiles: true`.

Closed tool cards defer body rendering until opened. Expanded file, diff
and search previews bound the number of displayed lines. Copy actions
retain the underlying tool output. Single-choice questions use native
buttons with a pressed state.

Use `pretty-aui add chat-panel` and `mountChatPanel` for a conversation with
standard work details and the composer. The `session-panel` recipe extends
this panel with the trajectory view, view switch and work-detail modes.
Both panels queue up to five prompts per session by default. Automatic dispatch
takes the oldest item when the panel observes a connected, active conversation
finish its turn and become idle, with no pending draft, recovery or configuration
change. A turn that starts and finishes between two render frames still counts.
Cancellation, reopening an idle conversation and reconnecting leave
queued messages available for manual editing and sending. Set `enablePromptQueue: false`
to disable queuing and automatic dispatch.

Hosts customize chrome, localization, and menus through documented extension seams without forking recipe files:

- **`MountedSessionPanel`**:
  - `root`: Outer `.aui-root.aui-session` element.
  - `slots`: `{ headerLeading, sessionIdentity, beforeNewSession, headerTrailing, composerHeader, composerLeading, composerTrailing }` stable DOM mount containers.
  - `topbar` (`slots.headerLeading` parent header bar) and `actionsHost` (`slots.composerLeading`) named mount aliases.
  - `flushNow()`, `focusComposer()`, `setViewMode("chat" | "trajectory")`, `destroy()`.
- **Host Option Seams**:
  - `labels?: Partial<SessionPanelLabels>` — full localization override table.
  - `slashCommands?: SlashCommandProvider` & `references?: ReferenceProvider` — `/` command and `@` context popup providers.
  - `onSetConfigOption?: (sessionKey, optionId, value) => void | Promise<void>` — Promise-aware pending lock and reconciliation hook (`readOnly: true` options render as locked badges/triggers).
  - `onSteer?: (sessionKey, submission, expectedTurnId?) => void | Promise<void>`, `onInterrupt?: (sessionKey, expectedTurnId?) => void | Promise<void>`, & `onLoadMoreTurnOutput?: (sessionKey, turnId, afterByteOffset) => void | Promise<void>` — mid-turn steering, turn-fenced interruption, and paged historical output loading. See [truncated output behavior with and without paging](DESIGN.md#truncated-output).
  - `mountSessionOrganizer` (`session-organizer` recipe) — pairs `slots.sessionIdentity` inline title editing (`dblclick` / `F2`, static when `readOnly`) with `slots.beforeNewSession` modal session history, archive/pin/rename/close/delete, and native session import.
  - `markdownDelegates?: MarkdownRenderDelegates` — zero-dependency hooks (`highlightCode`, `renderMath`, `onOpenFile`, `isWorkspacePath`).

## Configuration (`pretty-aui.json`), `init`, `add`, `diff`, `sync`, and `check`

`pretty-aui --version` (or `-v`) prints the installed `@pretty-aui/cli` version and exits `0`.

`pretty-aui init [--target web-dom]` creates `pretty-aui.json`:

```json
{
  "schemaVersion": 1,
  "target": "web-dom",
  "lang": "ts",
  "importMode": "package",
  "uiDir": "src/ui",
  "cssDir": "src/ui/styles"
}
```

### Declarative `pretty-aui.json` Schema & Single Planner Contract

`add`, `diff`, `sync`, and `check` share one managed-file planner (`planFromConfig`) and one drift classifier (`classifyPlannedFile`):

- **Core fields**:
  - `schemaVersion`: `1` (required).
  - `target`: Registered target id (optional on read, defaults to `"web-dom"`, validated against `dist/registry/targets.json` before any write).
  - `lang`: `"ts" | "js"`.
  - `importMode`: `"package" | "vendor"` (`"vendor"` requires `vendorDir`).
  - `uiDir`, `cssDir`, `vendorDir`: **Dedicated** managed directories relative to `pretty-aui.json`. None of these may point to the directory containing `pretty-aui.json` itself or to a filesystem/CLI root.
- **Declarative ownership fields**:
  - `version` (optional string): CLI version pin. `pretty-aui check` exits `1` (`version-mismatch\tpretty-aui.json`) when `version` differs from the running CLI. `pretty-aui sync` updates managed files to the running CLI and writes the new `version` back to `pretty-aui.json`.
  - `components` (optional non-empty `string[]`, required for `sync` and `check`): Root recipes owned by the host. Running `pretty-aui add <recipes...>` installs their transitive closure (honoring `excludeStyles`) and upserts `<recipes...>` into `components` in `pretty-aui.json` so `init` → `add` → `check` / `sync` works without hand-editing JSON.
  - `extraStyles` (optional `string[]`): Additional registry stylesheets installed alongside `components`' transitive `styleDeps`.
  - `excludeStyles` (optional `string[]`): Registry stylesheets omitted across `add`, `diff`, `sync`, and `check` (when an excluded stylesheet belongs to a declared recipe's `styleDeps`, `sync` logs a warning on `stderr` so the host knows it must supply an equivalent layer or layout).
  - `allowExtraFiles` (optional `string[]`): Host-owned file paths (relative to `pretty-aui.json`) permitted inside `uiDir` or `cssDir` without being reported `obsolete` by `check` or pruned by `sync --overwrite`.
- **Vendor closure fields (`importMode: "vendor"`)**:
  - Choose **either** `vendorPackages` (`("core" | "wikilink" | "session" | "acp")[]`) **or** fine-grained entry discovery via the union of planned recipe imports, `vendorEntries` (`string[]` of `@pretty-aui/*` public specifiers), and `hostScanDirs` (`string[]` of existing host source directories scanned for relative imports into `vendorDir`). Combining `vendorPackages` with `vendorEntries` or `hostScanDirs`, or declaring a non-existent directory in `hostScanDirs`, exits `2`.
  - `hostScanDirs` scans `.js`, `.mjs`, `.cjs`, `.jsx`, `.ts`, `.mts`, `.cts`, and `.tsx` files (ignoring non-JSDoc comments, `uiDir`, `cssDir`, `vendorDir`, standard build/cache directories such as `node_modules`, `.git`, `.local`, `dist`, `build`, `out`, `coverage`, `.next`, `.turbo`, `.cache`, `target`, `.venv`, and any extra directory names listed in optional `hostScanIgnoreDirs`).

### Command Semantics, Output Format, and Exit Codes

- `pretty-aui add <recipes...> [--overwrite] [--config <path>]`: Resolves transitive recipes and stylesheets (minus `excludeStyles`), rewrites `@pretty-aui/*` imports to POSIX relative paths in `"vendor"` mode, writes `<uiDir>/THIRD_PARTY_NOTICES.md` in `"package"` mode when donor-attributed (`derivedFrom`) recipes are active, preserves modified files unless `--overwrite` is passed, and records `<recipes...>` in `components`.
- `pretty-aui sync [--overwrite] [--config <path>]`: Synchronizes `uiDir`, `cssDir`, and (in `"vendor"` mode) `vendorDir` to the exact declarative closure in `pretty-aui.json`. Without `--overwrite`, preflights all managed directories first and aborts before mutating disk if any managed file was locally modified or if unlisted files exist in `uiDir`, `cssDir`, or `vendorDir`. With `--overwrite`, replaces modified recipes/stylesheets, prunes unlisted files in `uiDir` and `cssDir` (except `allowExtraFiles`) plus emptied subdirectories, synchronizes `vendorDir`, and updates `version` in `pretty-aui.json` when declared.
- **Third-Party Attribution Preservation**: Both `check` / `diff` and `sync` (including `sync --overwrite`) classify `<uiDir>/THIRD_PARTY_NOTICES.md` via `classifyPlannedFile`: whenever all required active donor sections and the MIT license body are present, the file is treated as `clean` / `unchanged` and **never overwritten**, preserving host-appended attribution sections.
- `pretty-aui check [--config <path>]`: Verifies `version` (if pinned), all planned `uiDir` / `cssDir` files, zero unlisted files in `uiDir` / `cssDir`, and (in `"vendor"` mode) exact `vendorDir` closure parity.
- `pretty-aui diff [recipes...] [--check] [--config <path>]`: Compares explicit `[recipes...]` (or the `components` closure when declared, falling back to discovered registry files on disk) against expected registry output and prints unified diffs for modified files.
- **Stdout lines & exit codes**: Status lines use `<state>\t<posixRelPath>` (`clean`, `modified`, `missing`, `obsolete`, `unchanged`, `preserved`, `installed`, `pruned`, `version-mismatch`). Exit codes: `0` (clean / completed), `1` (drift under `check` / `diff --check`, or conflict refused without `--overwrite`), `2` (CLI flag, config schema, unknown recipe/entry, or missing `hostScanDirs` error, always written to `stderr`).

## Vendoring Browser ESM (`pretty-aui vendor`)

`pretty-aui vendor <directory> [--target web-dom] [--packages core,wikilink,session,acp] [--overwrite] [--check]` synchronizes `<directory>` to the exact selected browser ESM closure (`LICENSE` and `THIRD_PARTY_LICENSES.txt` included) with zero dotfiles inside `<directory>`.

To select individual public imports, use `--entries @pretty-aui/acp/driver,@pretty-aui/core/dom`
in place of `--packages`. Each entry includes its transitive runtime chunks,
source maps, declarations and license files. Unmodified canonical vendor files from broader prior exports are pruned when narrowing `--packages` or `--entries`, whereas modified vendor files, unrecognized host files, or unverified obsolete chunks abort before any write or deletion unless `--overwrite` is passed. Use the same selection for `--check` (which reports `modified`, `missing`, and `obsolete` paths).

## Atomic File Replacement & Release Verification

`add` validates target roots and planned output paths without traversing unrelated host subdirectories; `vendor` combines directory validation and discovery in a single pass. Both commands skip byte-identical writes after a single read and replace changed files via sibling `.pretty-aui-<pid>-<uuid>.tmp` -> `rename` without lockfiles or hidden hash dotfiles. `pnpm check` verifies all six co-versioned tarballs (`@pretty-aui/design`, `@pretty-aui/core`, `@pretty-aui/wikilink`, `@pretty-aui/session`, `@pretty-aui/acp`, `@pretty-aui/cli`) with `publint`, `attw`, and `scripts/check-dist.mjs`.
