# `@pretty-aui/session` Subtree Rules

- Depends solely on `@pretty-aui/core`; zero external runtime dependencies (`@agentclientprotocol/sdk` and `zod` are forbidden here so Codex/MCP App builds stay lightweight).
- Zero DOM element construction, zero `innerHTML`, zero CSS, and zero user-facing copy; recipes in `packages/cli/registry/src/` render `SessionStore` snapshots/patches and `StreamingMarkdownBuffer` tokens.
- Bound memory through `O(1)` UTF-16 `.length` character windows (`TailBuffer`) and structural item counts — never introduce per-character UTF-8 byte scans, metadata byte ledgers, or recursive deep-cloning on hot streaming paths.
- Add unit tests in `tests/session/` covering `TailBuffer` surrogate-safe sliding retention, `32 KiB` streaming table/delimiter split invariance, `draftEpoch` action races, and Harness cursor/epoch/offset-0 cases whenever these modules change.
