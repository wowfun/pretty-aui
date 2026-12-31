# Architecture

```mermaid
flowchart TD
  subgraph Spec["Two-Tier Progressive Semantic Design System"]
    DMD["./DESIGN.md + ./docs/design/*.md (Overall & Cross-Module)"]
    SDMD["<subtree>/DESIGN.md + <subtree>/docs/design/*.md (Module-Level)"]
  end

  subgraph Hosts["Downstream Hosts (Own Copied Target View Recipes)"]
    JO["jekyll-obsidian (.ts + esbuild)"]
    HP["harness-plugins (.ts -> inline HTML)"]
    PE["psycheval (wheel .js + static .css)"]
  end

  subgraph Tooling["CLI & Multi-Target UI Registry"]
    CLI["@pretty-aui/cli (packages/cli -> targets/web-dom)"]
  end

  subgraph Runtime["Portable Design & Behavioral Packages"]
    DSN["@pretty-aui/design (0 external deps: DTCG 2025.10 + Normalized v1.0.0 + Contrast Rails)"]
    CORE["@pretty-aui/core (0 external deps)"]
    WL["@pretty-aui/wikilink (core only)"]
    SES["@pretty-aui/session (core only)"]
    ACP["@pretty-aui/acp (session + @agentclientprotocol/sdk + zod)"]
  end

  DMD --> SDMD
  DMD --> DSN
  SDMD -. "governs module UI/UX" .-> CLI
  DSN -. "compiles target tokens" .-> CLI
  ACP --> SES
  SES --> CORE
  WL --> CORE

  CLI -. "prebuilds vendor ESM from" .-> CORE
  CLI -. "prebuilds vendor ESM from" .-> WL
  CLI -. "prebuilds vendor ESM from" .-> SES
  CLI -. "prebuilds vendor ESM from" .-> ACP

  CLI == "copies target recipes & styles" ==> Hosts
```

## Single Canonical Owner Rule

Every contract and UI surface has exactly one authoritative home:

1. **Root [DESIGN.md](../DESIGN.md) + [`docs/design/`](./design/tokens-and-theming.md) own overall and cross-module semantic design, while `<subtree>/DESIGN.md` (+ optional `<subtree>/docs/design/`) owns module-level UI/UX.** Root `DESIGN.md` is the sole normative source of the YAML token graph; [`@pretty-aui/design`](../packages/design/README.md) parses `DESIGN.md`, validates contrast rails (`tokenContractVersion: "1.0.0"`), and ships standalone W3C DTCG `2025.10` mode/resolver JSON plus the normalized token model consumed by target token emitters (`web-dom` CSS emitter). Cross-module theming and surface physics live under [`docs/design/`](./design/tokens-and-theming.md); module-specific interaction and presentation contracts live with their owning subtrees ([`packages/core/DESIGN.md`](../packages/core/DESIGN.md), [`packages/wikilink/DESIGN.md`](../packages/wikilink/DESIGN.md), [`packages/session/DESIGN.md`](../packages/session/DESIGN.md), [`packages/cli/DESIGN.md`](../packages/cli/DESIGN.md)).
2. **Runtime packages (`@pretty-aui/core`, `@pretty-aui/wikilink`, `@pretty-aui/session`, `@pretty-aui/acp`) are headless behavioral and projection engines.** `@pretty-aui/core`, `@pretty-aui/session`, and `@pretty-aui/acp` construct zero DOM nodes, zero CSS, zero HTML templates, and zero user-facing copy. `@pretty-aui/wikilink` constructs only inert `<template>` trees, catalog-verified anchors, and allowlisted sanitized preview fragments inside its documented XSS boundary (`src/preview.ts`), with zero visible UI chrome factories.
3. **`packages/cli/registry/targets/<target>/` owns target-native view recipes, stylesheets, and default `Labels`.** Each registered target declares its supported languages, import modes, asset kinds, and CLI commands in `targets.json`. For the shipped `web-dom` target (`packages/cli/registry/targets/web-dom/`), `packages/cli` compiles canonical `.ts` recipes into both `.ts` (`importMode: "package"`) and `// @ts-check` JSDoc `.js` (`importMode: "vendor"`), pairs them with `@layer aui.tokens, aui.base, aui.components` stylesheets, and prebuilds browser ESM vendor bundles.

## Dependency Direction & Release Governance

- Imports point strictly downward: `@pretty-aui/acp -> @pretty-aui/session -> @pretty-aui/core` and `@pretty-aui/wikilink -> @pretty-aui/core`. `@pretty-aui/design` has zero runtime dependencies and is independent of all DOM/session packages. Neither `@pretty-aui/session` nor `@pretty-aui/wikilink` imports the other; hosts compose inline wikilink tokenization into Markdown rendering at their integration seam.
- `@pretty-aui/design`, `@pretty-aui/core`, `@pretty-aui/wikilink`, `@pretty-aui/session`, and `@pretty-aui/cli` carry **zero external runtime dependencies**. `@agentclientprotocol/sdk` and `zod` live exclusively in `@pretty-aui/acp`.
- Runtime packages and `web-dom` recipes update inline styles exclusively through CSSOM (`element.style.setProperty`), never via `setAttribute("style", ...)` or serialized `style=` HTML attributes.
- The root `package.json` (`pretty-aui-workspace`) is private and never packed. All six publishable packages share one synchronized version string enforced at pack time (`scripts/pack-packages.mjs`). Packed prerelease manifests set `publishConfig.tag: "next"` (`scripts/check-package.mjs`) so Stage 1 uploads never mutate `latest` directly; Stage 2 (`scripts/publish-packages.mjs`) promotes `latest` monotonically during pre-stable `0.0.x` RCs and permanently restricts prereleases to `next` once any stable version exists in registry history (see [`scripts/AGENTS.md`](../scripts/AGENTS.md)).

## Authoritative Subtree Contracts

Behavioral invariants, trust rules, retention limits, and verification contracts live with their owning subtrees:

- [`@pretty-aui/design`](../packages/design/README.md) ([governance](../packages/design/AGENTS.md)) — `DESIGN.md` strict authoring parser, `realpath`-bounded `@`-reference validation, `NormalizedDesignSystem` (`tokenContractVersion: "1.0.0"`), W3C DTCG `2025.10` light/dark/resolver exports, and alpha-composited WCAG 2.2 contrast rails.
- [`@pretty-aui/core`](../packages/core/README.md) ([governance](../packages/core/AGENTS.md)) — document layers, collision positioning, input-modality tracking, nearest-ancestor theme resolution & `syncPortalTheme`, focus traps/roving/Tab modes, scrollbar compensation, and headless control/scroll behaviors.
- [`@pretty-aui/wikilink`](../packages/wikilink/README.md) ([governance](../packages/wikilink/AGENTS.md)) — compiler-HTML enhancement boundary, OFM raw-text scanner, catalog-verified nested hover preview engine, bounded-work force-graph solver, outline observer, and relation grouping.
- [`@pretty-aui/session`](../packages/session/README.md) ([governance](../packages/session/AGENTS.md)) — `SessionKey` & `TurnSubmission` ownership, `O(1)` memoized item snapshots, `TailBuffer` sliding character-window retention and unified tree count caps, structural turn/process-group & transcript-ledger projections, single-Pass ANSI line replay, `O(N)` streaming Markdown tokenizer, single-owner interaction settlement & `isSecret` redaction, and delivery-safe composer/queue/config models.
- [`@pretty-aui/acp`](../packages/acp/README.md) ([governance](../packages/acp/AGENTS.md)) — `O(1)` WebSocket frame-size admission, v1/v2 negotiation fallback, live-vs-replay telemetry provenance, v2 cancellation fence & `resetSession` recovery, `INTERACTION_LIMIT` wire cancellation, `zod` `jitless` CSP initialization, and `@pretty-aui/acp/http` same-origin redirect guard.
- [`@pretty-aui/cli` & Multi-Target Registry](../packages/cli/README.md) ([governance](../packages/cli/AGENTS.md)) — `pretty-aui.json` & `RegisteredTargetDescriptor` schemas, canonical host extension slots, donor MIT notice emission, direct disk-vs-registry `diff`/`check`/`sync`, build-time AST-to-JSDoc compilation, bidirectional vendor ESM closure checks, and tarball release verification.
- [Scripts & Local Dev Bridge](../scripts/AGENTS.md) — pre-build read-only design gate, six-tarball verification, candidate staging, and opt-in OpenCode loopback WebSocket bridge security.
