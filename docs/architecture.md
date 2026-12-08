# Architecture

```mermaid
flowchart TD
  subgraph Hosts["Downstream Hosts (Own Copied UI Recipes)"]
    JO["jekyll-obsidian (.ts + esbuild)"]
    HP["harness-plugins (.ts -> inline HTML)"]
    PE["psycheval (wheel .js + static .css)"]
  end

  subgraph Tooling["CLI & Canonical UI Registry"]
    CLI["pretty-aui (packages/cli)"]
  end

  subgraph Runtime["Zero-DOM Behavioral Packages"]
    CORE["@pretty-aui/core (0 external deps)"]
    WL["@pretty-aui/wikilink (core only)"]
    SES["@pretty-aui/session (core only)"]
    ACP["@pretty-aui/acp (session + @agentclientprotocol/sdk + zod)"]
  end

  ACP --> SES
  SES --> CORE
  WL --> CORE

  CLI -. "prebuilds vendor ESM from" .-> CORE
  CLI -. "prebuilds vendor ESM from" .-> WL
  CLI -. "prebuilds vendor ESM from" .-> SES
  CLI -. "prebuilds vendor ESM from" .-> ACP

  CLI == "copies .ts or JSDoc .js + .css" ==> Hosts
```

## Single Canonical Owner Rule

Every UI surface has exactly one authoritative home:

1. **Runtime packages (`@pretty-aui/core`, `@pretty-aui/wikilink`, `@pretty-aui/session`, `@pretty-aui/acp`) are zero-DOM behavioral engines.** They own state machines, geometry math, layer/focus/scroll attachments over caller-supplied DOM elements, force-graph numeric solvers, streaming Markdown tokenizers, and protocol drivers. They contain zero CSS, zero HTML templates, zero UI element factories, and zero user-facing copy.
2. **`packages/cli/registry/src/` is the sole canonical owner of DOM construction, `@layer` CSS, and default `Labels`.** At build time, `packages/cli` compiles its canonical `.ts` recipes into both `.ts` (`importMode: "package"`) and `// @ts-check` JSDoc `.js` (`importMode: "vendor"`), and prebuilds browser ESM vendor bundles. Downstream hosts customize presentation by editing their copied files in `uiDir` / `cssDir` while receiving behavioral updates through `@pretty-aui/*` packages or `pretty-aui vendor`.

## Dependency Direction & Release Governance

- Imports point strictly downward: `@pretty-aui/acp -> @pretty-aui/session -> @pretty-aui/core` and `@pretty-aui/wikilink -> @pretty-aui/core`. Neither `@pretty-aui/session` nor `@pretty-aui/wikilink` imports the other; hosts compose inline wikilink tokenization into Markdown rendering at their integration seam.
- `@pretty-aui/core`, `@pretty-aui/wikilink`, `@pretty-aui/session`, and `pretty-aui` (CLI) carry **zero external runtime dependencies**. `@agentclientprotocol/sdk` and `zod` live exclusively in `@pretty-aui/acp`.
- Runtime packages and recipes update inline styles exclusively through CSSOM (`element.style.setProperty`), never via `setAttribute("style", ...)` or serialized `style=` HTML attributes.
- The root `package.json` (`pretty-aui-workspace`) is private and never packed. All five publishable packages share one synchronized version string enforced at pack time (`scripts/pack-packages.mjs`).

## Authoritative Subtree Contracts

Behavioral invariants, trust rules, retention limits, and verification contracts live with their owning subtrees:

- [`@pretty-aui/core`](../packages/core/README.md) ([governance](../packages/core/AGENTS.md)) — document layers, collision positioning, focus traps/roving/Tab modes, scrollbar compensation, and headless control/scroll behaviors.
- [`@pretty-aui/wikilink`](../packages/wikilink/README.md) ([governance](../packages/wikilink/AGENTS.md)) — compiler-HTML enhancement boundary, OFM raw-text scanner, catalog-verified nested hover preview engine, bounded-work force-graph solver, outline observer, and relation grouping.
- [`@pretty-aui/session`](../packages/session/README.md) ([governance](../packages/session/AGENTS.md)) — `SessionKey` & `TurnSubmission` ownership, `TailBuffer` sliding character-window retention and structural count caps, decoupled lifecycle vs frame-scheduled view dirty maps, Harness cursor/epoch reconciliation, protocol-neutral `SessionToolItem`, `O(N)` streaming Markdown tokenizer, and `draftEpoch` composer/interaction models.
- [`@pretty-aui/acp`](../packages/acp/README.md) ([governance](../packages/acp/AGENTS.md)) — `O(1)` WebSocket frame-size admission, v1/v2 negotiation fallback, v2 cancellation fence & `resetSession` recovery, `INTERACTION_LIMIT` wire cancellation, `zod` `jitless` CSP initialization, and `@pretty-aui/acp/http` same-origin redirect guard.
- [`pretty-aui` CLI & Registry](../packages/cli/README.md) ([governance](../packages/cli/AGENTS.md)) — `pretty-aui.json` schema, direct disk-vs-registry `diff`, build-time AST-to-JSDoc compilation, atomic `.tmp`-to-`rename` file updates, vendor `pretty-aui.js` layout, and tarball release verification.
- [Scripts & Local Dev Bridge](../scripts/AGENTS.md) — opt-in OpenCode loopback WebSocket bridge security and package verification gates.
