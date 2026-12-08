# `@pretty-aui/session`

Zero-DOM conversation controller, surrogate-safe character-window buffers, Harness cursor/epoch reconciliation, protocol-neutral tool projection, `O(N)` incremental streaming Markdown tokenizer, and `draftEpoch`-fenced composer/interaction models. Depends only on `@pretty-aui/core`.

## Ownership & Lifecycle Contracts

- **`SessionKey` & `TurnSubmission`**: `ConversationStore` owns connection and session state; every loaded session receives an opaque incarnation `SessionKey` that changes whenever a fresh local record is created, even if a remote `sessionId` is reused. All session mutations (`send`, `interrupt`, `respondInteraction`, `setConfigOptions`, draft edits) require an explicit `sessionKey`. `selectSession(sessionKey)` switches only the active view selection. `send()` returns `{ sessionKey, turnId, dispatched, settled }`. Pending interactions are keyed per `(sessionKey, interactionId)`; `respondInteraction` checks `{ sessionKey, interactionId, expectedTurnId? }` and rejects stale/mismatched targets with `STALE_INTERACTION`, while revocation and teardown settle unresolved interaction promises with neutral cancelled outcomes. `destroy()` is terminal.
- **Decoupled Lifecycle vs Frame-Scheduled View Channel**:
  - Lifecycle transitions (`phase_changed`, `session_selected`, `turn_started`, `turn_settled`, `interaction_added`, `interaction_resolved`, `gap_updated`, `error`, `diagnostic`) emit synchronously on commit so background tabs and hidden iframes never stall host side effects.
  - `store.attachView({ scope, sink, scheduler }): AttachedViewHandle` accepts `ViewScope` (`active-session` | `session` | `pinned-turn`), synchronously hydrates `sink` at the current `mutationSeq`, coalesces content updates in a bounded `Map<ItemId, DirtyMask>`, and supports `setScope(nextScope)`, `flushNow()`, and non-cancelling `detach()`.

## Sliding Character Retention & Structural Caps

- **`TailBuffer` (`./buffer`)**: Accumulates streamed text/thought (`maxItemChars = 262_144` UTF-16 code units) and tool outputs (`maxToolOutputChars = 262_144` retained, `maxToolLifetimeChars = 1_048_576` total intake) in `4,096`-unit string chunks using `O(1)` `.length` checks (zero UTF-8 encoding scans). Appending costs `O(|delta|)` without copying older chunks; crossing `maxRetainedChars` drops whole leading chunks in `O(1)` and slices a boundary chunk on a valid UTF-16 surrogate boundary.
- **Structural Count Caps**:
  - `16` loaded sessions (reservations counted before remote RPC), `1,000` items + `64` transient host notices per session, `256` items per config/command/plan collection, `16` pending interactions (`17th` resolved with wire cancel + `INTERACTION_LIMIT` diagnostic).
  - Overflow evicts oldest settled non-interaction items first (folding omitted item counts and up to 16 evicted tool summaries into the session's leading `gap` item), keeping active turns and pending interactions intact.
  - Message items carry monotonic `contentRevision` (incremented on replacement or sliding head truncation) so equal-length replacements and sliding windows reset incremental Markdown views deterministically.

## Harness Polling, Tools, Streaming Markdown & Composer

- **Harness Snapshot Reconciliation (`./polling`)**: Tracks `{ sessionId, viewToken?, scope, cursor, knownTurnsVersion }`. Decodes producer history identity (`<count>:<epoch>` with optional `live:` / `live-card:` / `retained:` / `retained-card:` prefixes) separately from cache tokens; clears and rehydrates the attached store session on `sessionId`/epoch reset or cursor rewind; hydrates historical messages from `turns` when `events` are empty while reconciling overlapping events by `turnId`; preserves stored `turns` when `turnsOmitted === true`; applies `appendTurnOutputSlice` in amortized `O(|slice|)` via surrogate-safe tail clamping; isolates `pinned-turn` cards from newer-turn approvals; halts on `status: "expired"`.
- **Protocol-Neutral Tools (`./tools`)**: `SessionToolItem` models `diff`, `terminal`, `read`, and `generic` (`inputText`/`outputText`) presentations with `append` vs `replace` output modes and preserved `supplementary` blocks.
- **`O(N)` Streaming Markdown Tokenizer (`./markdown`)**: `StreamingMarkdownBuffer` emits structured block/inline token patches (`upsert-block`, `append-code`, `append-table-row`, `set-table-pending-row`, `commit-block`) with raw HTML strictly literal:
  - Closed blocks freeze permanently; open code fences emit `O(|delta|)` `append-code`.
  - GFM pipe tables promote Line 1 on Line 2's delimiter row, stream trailing incomplete rows incrementally, and commit each newline-terminated row via `append-table-row` in `O(|row|)`.
  - Open inline spans commit tokens preceding the earliest open delimiter and promote any delimiter unclosed past `MAX_INLINE_OPEN_UNITS = 2_048` UTF-16 units to literal text, bounding per-chunk work to `O(|delta|)`.
- **Composer `draftEpoch`, Attachments & Recovery Fence (`./composer`)**: Enforces image MIME allowlisting, `maxSingleImageBytes` (`8 MiB`), `maxAttachmentsPerDraft` (`8`), and FIFO `blob:` preview revocation (`maxSentImagePreviews = 32`). Separates `draftEpoch` (incremented only on dispatch consumption or reset) from `editRevision` and `locked`. `send()` aborts in-flight `composerActions` for `(sessionKey, draftEpoch)`, and late completions resolving into a locked or mismatched `draftEpoch` discard without mutating the next draft (`COMPOSER_ACTION_STALE`). Only definitely undelivered pre-dispatch failures retain `recoverableSubmission`.
