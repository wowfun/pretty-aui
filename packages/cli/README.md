# `pretty-aui` CLI & Canonical UI Registry

Zero-runtime-dependency CLI, canonical Vanilla DOM + `@layer` CSS UI recipe registry, and bundler-free browser ESM vendor exporter for `@pretty-aui/*`.

## Canonical Recipe Registry & Build-Time Artifacts

`packages/cli/registry/src/` is the sole canonical owner of DOM construction, `@layer aui.tokens, aui.base, aui.components` stylesheets (scoped to `.aui-root[data-aui-theme="light"|"dark"|"system"|"host"]`), and default English `Labels`.

During `pnpm build`, `packages/cli` precompiles:

- `dist/registry/ts/` — canonical TypeScript recipes (`importMode: "package"`).
- `dist/registry/js/` — TypeScript AST-transformed JavaScript recipes with `// @ts-check` and complete JSDoc `@typedef` / `@param` / `@returns` annotations (`importMode: "vendor"` or `"package"`).
- `dist/registry/styles/` — `@layer` token, base, and per-recipe stylesheets (zero inline `style=` attributes; runtime updates use CSSOM `style.setProperty` exclusively) plus classic blocking `color-scheme-bootstrap.js` for hosts persisting light/dark preferences under `script-src 'self'` without inline script nonces.
- `dist/vendor/` — bundler-free browser ESM graph (`pretty-aui.js` root entry, package subpath modules, shared `chunks/*.js`, `.d.ts` declarations, `.map` source maps, `LICENSE`, and `THIRD_PARTY_LICENSES.txt`). Every entry and subpath reaching `@pretty-aui/acp` / `zod` prepends `globalThis.__zod_globalConfig ??= {}; globalThis.__zod_globalConfig.jitless = true;` at byte 0.

## Configuration (`pretty-aui.json`), `add`, and Git-Native `diff`

`pretty-aui init` creates `pretty-aui.json` (defaulting to `<cwd>/pretty-aui.json`, overridable via `--config <path>`):

```json
{
  "schemaVersion": 1,
  "lang": "ts",
  "importMode": "package",
  "uiDir": "src/ui",
  "cssDir": "src/ui/styles"
}
```

When `"importMode": "vendor"`, `"vendorDir"` is required and `@pretty-aui/*` imports inside copied recipes are rewritten to POSIX relative paths into `vendorDir`. No auxiliary lockfiles or hidden hash manifests are written into the host repository; Git owns version history.

`pretty-aui add <recipes...> [--overwrite]` resolves transitive recipe and stylesheet dependencies:

- Writes missing files (`installed`).
- Skips byte-identical files (`unchanged`).
- Preserves existing modified files by default (`preserved`), replacing them only when `--overwrite` is passed.

`pretty-aui diff [recipes...] [--check]` compares installed files in `uiDir` and `cssDir` (or the requested recipe closure) directly against the current registry output:

- `clean`: disk contents match expected registry output.
- `modified`: disk contents differ from expected registry output (prints unified textual diff).
- `missing`: an explicitly requested recipe or one of its required dependencies is absent on disk.

Boolean flags (`--overwrite`, `--check`, `--help`) accept explicit `=true` / `=false` assignments and reject invalid values with exit `2`. `--check` exits `0` when all inspected files are `clean`, `1` on drift (`modified` or `missing`), and `2` on invalid CLI arguments.

## Vendoring Browser ESM (`pretty-aui vendor`)

`pretty-aui vendor <directory> [--packages core,wikilink,session,acp] [--overwrite] [--check]` exports a self-contained browser ESM closure (`pretty-aui.js` when all packages are selected, package subpaths, `chunks/*.js`, closure-complete `.d.ts` declarations, aligned `.map` source maps, `LICENSE`, and `THIRD_PARTY_LICENSES.txt` including `jekyll-obsidian` donor attribution) with zero dotfiles inside `<directory>`.

Existing files in `<directory>` are checked against recognized `pretty-aui` vendor filenames and `chunks/chunk-*.js(.map)` artifacts; if any unrecognized foreign file is present, `vendor` refuses to modify `<directory>` unless `--overwrite` is passed. Obsolete recognized vendor files outside the selected `--packages` closure are pruned after writing the new closure.

## Atomic File Replacement Safety

Both `vendor` and `add` enforce cross-platform (POSIX & Windows) file safety without directory lockfiles or per-file `fsync` stalls:

- Rejects symlinks, filesystem roots, and target directories overlapping CLI package sources.
- Leaves byte-identical target files untouched (`0` redundant writes).
- Writes changed files via sibling `.pretty-aui-<pid>-<uuid>.tmp` (`wx`, closed before `rename`, with bounded retry on Windows `EPERM`/`EBUSY` and `.tmp` cleanup on failure), writing leaf chunks/stylesheets before public entrypoints/recipes and pruning obsolete vendor chunks last.

## Release Verification

`pnpm check:package` packs all five co-versioned tarballs (`@pretty-aui/core`, `@pretty-aui/wikilink`, `@pretty-aui/session`, `@pretty-aui/acp`, `pretty-aui`) into `.local/package/`, verifies identical versions and zero `workspace:*` specifiers, and runs `publint`, `attw`, and `scripts/check-dist.mjs`. CI installs and exercises the packed tarballs via `scripts/test-installed-package.sh` with both `npm` and `pnpm` on Ubuntu and Windows.
