# pretty-aui

[简体中文](./README.zh-CN.md) | [Architecture](./docs/architecture.md) | [Third-Party Notices](./THIRD_PARTY_NOTICES.md)

Zero-framework, native-DOM behavioral runtimes and a source-copy UI registry built for strict Content Security Policies, `O(1)` streaming updates, and bounded memory retention.

## Packages

| Package                                                 | Role                                                                                                                                                                                                       | External Dependencies                                    |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| [`@pretty-aui/core`](./packages/core/README.md)         | Headless DOM lifecycle, dismissal layer stack, viewport geometry, focus roving/traps, scrollbar compensation, native `<dialog>`/`popover`/drawer/tabs/menu state, and bottom-pinned stream scrolling       | `0`                                                      |
| [`@pretty-aui/wikilink`](./packages/wikilink/README.md) | Obsidian-Flavored Markdown syntax parsing, bounded allowlist hover previews, spatial-grid `<canvas>` relationship graph engine, heading outline tracking, and backlinks                                    | `@pretty-aui/core`                                       |
| [`@pretty-aui/session`](./packages/session/README.md)   | Protocol-neutral streaming session store, surrogate-safe character-window buffers, incremental CommonMark/GFM parser, tool call & interaction models, composer attachments, and polling transcript adapter | `@pretty-aui/core`                                       |
| [`@pretty-aui/acp`](./packages/acp/README.md)           | Agent Client Protocol (ACP v1 & v2) controller, WebSocket & Streamable HTTP connectors, and CSP-safe `jitless` Zod initialization                                                                          | `@pretty-aui/session`, `@agentclientprotocol/sdk`, `zod` |
| [`pretty-aui`](./packages/cli/README.md)                | Zero-dependency source-copy CLI (`init`, `add`, `diff`, `vendor`) owning canonical DOM recipes, `@layer aui.*` stylesheets, `// @ts-check` JSDoc `.js` output, and bundler-free browser ESM artifacts      | `0`                                                      |

## Quick Start

### Bundled TypeScript Projects

```bash
pnpm add @pretty-aui/core @pretty-aui/session @pretty-aui/acp
pnpm add -D pretty-aui

pnpm exec pretty-aui init --lang ts --import-mode package
pnpm exec pretty-aui add dialog drawer session-panel
```

### Bundler-Free / Static / Strict-CSP Hosts

```bash
npx pretty-aui vendor public/assets/vendor --packages core,wikilink
npx pretty-aui init --lang js --import-mode vendor \
  --vendor-dir public/assets/vendor \
  --ui-dir public/assets/ui \
  --css-dir public/assets/styles
npx pretty-aui add color-scheme-bootstrap hover-preview relationship-graph
```

Track local edits safely across upgrades:

```bash
npx pretty-aui diff --check
```

## Workbenches & Verification

See [Host Workbenches](./examples/workbench/README.md) for the four browser surfaces (`/subpath/notes.html`, `/card.html`, `/panel.html`, `/workspace.html`).

```bash
pnpm dev          # Start local HTTP + WebSocket workbench server
pnpm check        # Format, types, unit/complexity tests, docs, and tarball checks
pnpm test:e2e     # Chromium end-to-end & strict-CSP verification
```

## License

[MIT](./LICENSE)
