# `@pretty-aui/acp`

Official Agent Client Protocol (ACP) WebSocket, duplex stream, and Streamable HTTP drivers for `@pretty-aui/session`.

## Wire & Protocol Contracts

- **Strict CSP & `zod` `jitless` Initialization**: Every `@pretty-aui/acp` entrypoint imports `./zod-csp-init.js` (marked in `"sideEffects"`) prior to `@agentclientprotocol/sdk` or `zod` evaluation, setting `globalThis.__zod_globalConfig ??= {}; globalThis.__zod_globalConfig.jitless = true;` so `new Function` probing never triggers under `script-src 'self'`.
- **`O(1)` WebSocket Frame Admission (`maxMessageBytes`, default `2 MiB`)**:
  - Raw WebSocket text frames check `data.length <= maxMessageBytes` in `O(1)` _before_ `JSON.parse`, and reject binary frames on text JSON-RPC connections.
  - Outbound WebSocket messages run `JSON.stringify` **once**, check `json.length <= maxMessageBytes` in `O(1)`, and transmit directly over `ws.send` with zero post-parse object-tree walks or decoded-stream re-serialization. Definite pre-delivery failures move the composer draft and attachments to `recoverableSubmission` without losing user input.
- **Version Negotiation, Session Identity & Reconnect**:
  - `protocol: "auto" | 1 | 2`. In `"auto"`, when a v2 `initialize` probe negotiates version `1`, the abandoned probe closes as client-initiated (emitting zero disconnect errors) and opens a fresh v1 transport (`attempt: 2`).
  - Enforces a 1:1 mapping per connection between `remoteSessionId` and local `SessionKey` (including in-flight `openSession` calls). V1 `session/load` coalesces replayed chunks per exchange and closes streaming state at the load boundary; v2 authoritative message/thought snapshots replace or clear by `messageId`.
  - `reconnect()` is rejected while any loaded session has an active turn or pending interaction; restores `activeSessionKey` first and background sessions serially via `resume` -> `load` -> fresh-session fallback (allocating a new `SessionKey` incarnation whenever a fresh remote session is created so prior local transcripts never mix with a new remote conversation).
  - JSON-RPC rejections of `session/new` or `session/open` surface structured `SESSION_REJECTED` with `phase`.
  - `newSessionMode` and `modelPreference` apply exclusively to genuinely new sessions (`session/new` or fresh fallback), never overwriting Agent-owned configuration on `session/open` or `resume`. `allowAuthentication: false` fails auth-requiring Agents explicitly without UI prompts or auth RPCs.
- **Submission Lifecycle, ACP v2 Cancellation Fence & Permission Duration**:
  - `send()` allocates an immutable `turnId` upfront and settles/rejects both `dispatched` and `settled` on every terminal or early-error path.
  - Generic `approved` permission resolutions match requested duration strictly (`rememberForSession: true` -> `allow_always`; `false`/`undefined` -> `allow_once`) and cancel rather than widening permissions when no matching option exists.
  - Local `interrupt(sessionKey, turnId)` settles the turn as `cancelled`, sets `sessionPhase: "cancelling"` (`cancellingFenceCount = 1`), rejects new `send()` calls on that `sessionKey`, and arms `cancelAckTimeoutMs` (default `15,000 ms`, emitting `CANCEL_ACK_TIMEOUT` if unacknowledged).
  - `controller.resetSession(sessionKey)` recovers a wedged `cancelling` or errored session without `reconnect()` and without disturbing concurrent background sessions: quarantines `(remoteSessionId, generation)` in a retired tombstone set, best-effort invokes `session/close`, discards the wedged `sessionKey`, and creates a fresh `SessionKey` incarnation (`openSession` on that same `remoteSessionId` requires a confirmed `session/close` response first).
  - After a cancelled turn, a replacement turn ignores queued duplicate `idle` notifications arriving before its own `session/prompt` RPC acknowledgement (`UNCORRELATED_IDLE_IGNORED`), while an uncancelled turn that emits `running` then `idle` before its empty `session/prompt` acknowledgement settles cleanly as soon as the acknowledgement resolves.
- **`INTERACTION_LIMIT` & URL Elicitation**:
  - At `16` simultaneous pending interactions, a 17th incoming Agent request leaves active user prompts intact, resolves immediately on the wire with `{ outcome: "cancelled" }` (permission) or `{ action: "cancel" }` (elicitation), and emits `INTERACTION_LIMIT`.
  - `mode: "url"` elicitations correlate Agent-sent completion notifications by `elicitationId`.
- **Streamable HTTP (`./http`)**: `createStreamableHttpConnector` lives in its own subpath and enforces same-origin manual redirect checks (`<= 5` redirects, rejecting browser `opaqueredirect` and cross-origin `Location` headers).
