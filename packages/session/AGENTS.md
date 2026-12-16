# `@pretty-aui/session` Subtree Rules

- Depends solely on `@pretty-aui/core`; zero external runtime dependencies (`@agentclientprotocol/sdk` and `zod` are forbidden here so Codex/MCP App builds stay lightweight).
- Zero DOM element construction, zero `innerHTML`, zero CSS, zero UI presentation-mode policy, and zero user-facing copy; recipes in `packages/cli/registry/targets/web-dom/` render `SessionStore` / `CardStore` snapshots and `StreamingMarkdownBuffer` tokens.
- Bound memory through `O(1)` UTF-16 `.length` character windows (`TailBuffer`), `O(1)` memoized immutable item snapshots, and unified structural item counts (including recursive `subCalls`) — never introduce per-character UTF-8 byte scans, whole-session snapshot cloning on streaming ticks, or duplicate raw-text buffers in derived projections.
- Add unit tests in `tests/session/` covering `TailBuffer` surrogate-safe sliding retention, `O(|delta|)` streaming operation counts, split-CSI ANSI chunks, `isSecret` redaction, single-owner interaction races, image header/frame-budget preflight, and Harness cursor/epoch cases whenever these modules change.
