# pretty-aui

[简体中文](./README.zh-CN.md) | [Design System](./DESIGN.md) | [Architecture](./docs/architecture.md) | [Third-Party Notices](./THIRD_PARTY_NOTICES.md)

Language- and platform-agnostic semantic design system, zero-dependency headless behavioral/projection engines, and an on-demand native UI recipe registry built for strict Content Security Policies, incremental streaming updates, and bounded memory retention.

## Packages

| Package                                                 | Role                                                                                                                                                                                                                                                                                  | External Dependencies                                    |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| [`@pretty-aui/design`](./packages/design/README.md)     | Portable W3C DTCG `2025.10` (`light` / `dark` / `resolver`) & normalized semantic design tokens (`tokenContractVersion: "1.0.0"`), strict `DESIGN.md` compiler, and WCAG 2.2 contrast-rail validator                                                                                  | `0`                                                      |
| [`@pretty-aui/core`](./packages/core/README.md)         | Headless DOM lifecycle, dismissal layer stack, viewport geometry, input-modality & portal-theme inheritance (`syncPortalTheme`), focus roving/traps, native `<dialog>`/overlay state, and anchor-preserving stream scrolling                                                          | `0`                                                      |
| [`@pretty-aui/wikilink`](./packages/wikilink/README.md) | Obsidian-Flavored Markdown syntax parsing, bounded allowlist hover previews, spatial-grid `<canvas>` relationship graph engine, heading outline tracking, and backlinks                                                                                                               | `@pretty-aui/core`                                       |
| [`@pretty-aui/session`](./packages/session/README.md)   | Protocol-neutral streaming session store, unified tree retention, structural turn & process-group projections, single-pass ANSI terminal replay, incremental CommonMark/GFM/math tokenizer, single-owner interaction settlement, composer preflight, and transcript trajectory ledger | `@pretty-aui/core`                                       |
| [`@pretty-aui/acp`](./packages/acp/README.md)           | Agent Client Protocol (ACP v1 & v2) controller, live-vs-replay telemetry provenance, WebSocket & Streamable HTTP connectors, and CSP-safe `jitless` Zod initialization                                                                                                                | `@pretty-aui/session`, `@agentclientprotocol/sdk`, `zod` |
| [`@pretty-aui/cli`](./packages/cli/README.md)           | Zero-dependency multi-target source-copy CLI (`init`, `add`, `diff`, `sync`, `check`, `vendor`) owning canonical `web-dom` recipes, `@layer aui.*` stylesheets, `// @ts-check` JSDoc `.js` output, and bundler-free browser ESM artifacts                                             | `0`                                                      |

## Quick Start

> Prerelease builds publish under the `@pretty-aui/*` scope on the `next` dist-tag (`@pretty-aui/core@next`, `@pretty-aui/cli@next`).

### Bundled TypeScript Projects (`target: "web-dom"`)

```bash
pnpm add @pretty-aui/core@next @pretty-aui/session@next @pretty-aui/acp@next
pnpm add -D @pretty-aui/cli@next

pnpm exec pretty-aui init --target web-dom --lang ts --import-mode package
pnpm exec pretty-aui add dialog drawer session-panel
```

### Portable Design Tokens (Any Language or Platform)

```bash
pnpm add @pretty-aui/design@next
# Consume @pretty-aui/design/tokens.light.dtcg.json, tokens.dark.dtcg.json,
# tokens.resolver.json, or normalized-tokens.json directly in Rust, Python, Ruby, or Android builds.
```

### Bundler-Free / Static / Strict-CSP Hosts

```bash
npx @pretty-aui/cli@next vendor public/assets/vendor --packages core,wikilink
npx @pretty-aui/cli@next init --target web-dom --lang js --import-mode vendor \
  --vendor-dir public/assets/vendor \
  --ui-dir public/assets/ui \
  --css-dir public/assets/styles
npx @pretty-aui/cli@next add color-scheme-bootstrap hover-preview relationship-graph
```

Verify managed UI recipes, stylesheets, and vendor closures against `pretty-aui.json`:

```bash
npx @pretty-aui/cli@next check
```

## Workbenches & Verification

See [Host Workbenches](./examples/workbench/README.md) for the browser surfaces (`/subpath/notes.html`, `/card.html`, `/panel.html`, `/workspace.html`, `/parity.html`).

```bash
pnpm dev            # Start local HTTP + WebSocket workbench server
pnpm check:design   # Read-only DESIGN.md, contrast-rail, freshness & CSS hygiene check
pnpm check          # Format, design, docs, build, types, unit tests, and 6-tarball verification
pnpm test:e2e       # Opt-in local Chromium end-to-end, modality, forced-colors & strict-CSP checks
```

## License

[MIT](./LICENSE)
