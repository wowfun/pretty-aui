# Host Workbenches

`examples/workbench/server.mjs` serves four framework-free host fixtures and a cross-mode parity fixture from a single Node HTTP + WebSocket server (`pnpm dev`):

- `/subpath/notes.html`: Jekyll / Obsidian-Flavored Markdown static note page with blocking `color-scheme-bootstrap.js`, `style-src-attr 'none'`, no-JS readable fallbacks, nested `hover-preview` popover stack, `<canvas>` `relationship-graph`, `outline`, `backlinks`, `dialog` movable content restoration, and client-side page-swap lifecycle cleanup.
- `/card.html` & `/panel.html`: SEP-1865 MCP App inline card and sidecar panel simulators driving ACP and Codex transcript pages (`turnsOmitted: true`, `<count>:<epoch>` cursor reset, UTF-16 `appendTurnOutputSlice`, and pinned-turn interaction isolation).
- `/workspace.html`: Psycheval clinical workbench served under the 12-directive CSP (`default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self' ws: wss:; ...`) from `/assets/peval/*`, exercising `.workspace` scrollbar compensation, a Chinese light Copilot drawer inside a dark OS host, real `ws://` ACP streaming/approval/cancel, `composerActions`, and `blob:` image attachment previews.
- `/parity.html`: Side-by-side `package` (`.ts` + `@pretty-aui/*`) vs `vendor` (`// @ts-check` JSDoc `.js` + vendored browser ESM) parity harness.
