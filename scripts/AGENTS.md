# Scripts & Local Dev Bridge Governance

## Package & Release Verification Scripts

- `scripts/pack-packages.mjs`, `scripts/check-package.mjs`, `scripts/check-dist.mjs`, and `scripts/test-installed-package.sh` validate the five publishable tarballs (`@pretty-aui/core`, `@pretty-aui/wikilink`, `@pretty-aui/session`, `@pretty-aui/acp`, `pretty-aui`).
- All five packages must share an identical `version`, emit zero `workspace:*` specifiers in packed `package.json` manifests, pass `publint` and `@arethetypeswrong/cli`, and keep `@agentclientprotocol/sdk` and `zod` unreachable from `core`, `wikilink`, and `session`.
- Default checks (`pnpm check`, `pnpm test:e2e`) must remain deterministic and never depend on `.references/*`, live network services, or user credentials.

## Opt-In OpenCode Loopback Bridge (`opencode-ws-bridge.mjs`, `dev-opencode.mjs`, `live-opencode.mjs`)

- Excluded from published tarballs and default CI; exercised manually via `pnpm dev:opencode` and `pnpm test:opencode`.
- Generates a random short-lived per-process token carried only as a WebSocket subprotocol (never in URLs, query parameters, browser history, or logs) and stripped from spawned OpenCode child environments.
- Binds strictly to loopback TCP interfaces, requires both a loopback TCP peer and a loopback or explicitly allowlisted browser `Origin`, and bounds concurrent connections, frame sizes, subprocess pipes, and WebSocket output buffers.
- Treats parent IPC channel closure and POSIX signals / `Ctrl+C` as graceful shutdown, terminating workbench server, bridge sockets, and spawned Agent children before exiting.
