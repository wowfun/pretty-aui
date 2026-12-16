# Scripts & Local Dev Bridge Governance

## Design, Package & Release Verification Scripts

- `scripts/check-design.mjs` runs **read-only before `pnpm build`** inside `pnpm check`, validating `DESIGN.md` via `@pretty-aui/design`, verifying byte-exact Prettier-formatted freshness of tracked `packages/cli/registry/targets/web-dom/styles/tokens.css`, checking alpha-composited contrast rails, and enforcing component CSS hygiene across `targets/web-dom/styles/*.css`. Only explicit `scripts/compile-design.mjs` writes `tokens.css`.
- `scripts/pack-packages.mjs`, `scripts/check-package.mjs`, `scripts/check-dist.mjs`, and `scripts/test-installed-package.sh` validate and stage the six publishable tarballs (`@pretty-aui/design`, `@pretty-aui/core`, `@pretty-aui/wikilink`, `@pretty-aui/session`, `@pretty-aui/acp`, `pretty-aui`) plus `SHA256SUMS.txt`.
- All six packages must share an identical `version`, forbid `publishConfig.tag === "latest"` on SemVer prereleases, emit zero `workspace:*` specifiers in packed `package.json` manifests, pass `publint` and `@arethetypeswrong/cli`, and keep `@agentclientprotocol/sdk` and `zod` unreachable from `design`, `core`, `wikilink`, and `session`.
- Default checks (`pnpm check`) must remain deterministic and never depend on `.references/*`, live network services, or user credentials. Browser E2E (`pnpm test:e2e`) runs in CI and opt-in locally.

## Opt-In OpenCode Loopback Bridge (`opencode-ws-bridge.mjs`, `dev-opencode.mjs`, `live-opencode.mjs`)

- Excluded from published tarballs and default CI; exercised manually via `pnpm dev:opencode` and `pnpm test:opencode`.
- Launch `opencode acp` in the selected working directory. The ACP session request supplies its `cwd`.
- Generates a random short-lived per-process token carried only as a WebSocket subprotocol (never in URLs, query parameters, browser history, or logs) and stripped from spawned OpenCode child environments.
- Binds strictly to loopback TCP interfaces, requires both a loopback TCP peer and a loopback or explicitly allowlisted browser `Origin`, and bounds concurrent connections, frame sizes, subprocess pipes, and WebSocket output buffers.
- Treats parent IPC channel closure and POSIX signals / `Ctrl+C` as graceful shutdown, terminating workbench server, bridge sockets, and spawned Agent children before exiting.
