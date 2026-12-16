---
version: alpha
name: pretty-aui-session
description: Module-level conversation turns, process folding, specialized tool blocks, Markdown/ANSI fidelity, composer, takeovers, and transcript ledger UX.
omitted:
  - colors
  - typography
  - rounded
---

# `@pretty-aui/session` Conversation & Agentic UX Design

## Overview

`@pretty-aui/session` models high-density agentic engineering sessions as a calm vertical narrative: user prompts and final Markdown answers carry primary visual weight, while intermediate reasoning, recursive subagent/tool trees, approvals, structured questions, and timing ledgers fold into quiet single-line instruments. Normative tokens live in [root DESIGN.md](../../DESIGN.md); zero-DOM projection contracts and data provenance live in [README.md](./README.md) and [AGENTS.md](./AGENTS.md).

Detailed module UX specifications load progressively:

- Turn narrative, `ProcessGroup` folding, 4 Work-Details presentation modes, specialized tool blocks (`TerminalBlock`, `ReadBlock`, `DiffBlock`, `SearchBlock`, `WebBlock`, `IoCard`), and Markdown/math delegates: `@docs/design/conversation-and-tools.md#turn-and-process-folding`
- Floating `R28` composer, image preflight, `/` & `@` popups, model selector, `TodoPanel`, `QueueDock`, takeover panels (`ApprovalPanel`, `QuestionComposer`, `PlanReviewPanel`), `TurnNavigator` rail, and `TrajectoryView` ledger: `@docs/design/composer-takeovers-and-ledger.md#floating-composer-and-docks`

## Layout

- **Centered Conversation Column & Cradle Composer**: Full-page panels clamp transcript reading width to `clamp(680px, 64%, 880px)` (`--aui-chat-content-width`), expanding smoothly to `min(100% - 24px, 880px)` inside embedded drawers and split panes. The floating composer seat extends `16px` wider per side (`calc(var(--aui-chat-content-width) + 32px)`) over a `36px` canvas gradient mask.
- **Container-Responsive Turn Rail**: Follow the [turn navigator contract](docs/design/composer-takeovers-and-ledger.md) when the session has room beside the conversation.
- **Single-Line `24px` Process Density**: Collapsed `ProcessGroup`, `ReasoningRow`, and `ToolRow` disclosures share a `24px` compact row rhythm (`row-compact`) without outer card borders.

## Elevation & Depth

- **Borderless Prose, Hairline Code Cards, Elevated Seats**: Assistant replies sit directly on `surface-base`; user prompts sit on borderless `surface-bubble` (`rounded.xl`); expanded code/tool output blocks use `surface-code` with `0.5px` `border-l2`; floating `Composer` (`--aui-elevation-soft`) and composer-seat takeovers (`--aui-elevation-panel`) use `border: 0` stroke-in-shadow depth.

## Motion & Micro-interaction

- **Anti-Jitter Running Slot & Shimmer**: Active turns reserve a steady `24px` status line and sweep a `15deg` text shimmer across the active `ProcessGroup` summary without vertical bounce across tool-to-model transitions. `prefers-reduced-motion: reduce` disables shimmer and auto-scroll smoothing.

## Voice & Content Strategy

### Voice and Telemetry Honesty

- **Truthful Provenance Degradation**: Never display `0ms`, `0.0s`, or `0 tokens` when producer timestamps or occupancy metrics are `undefined` (such as timeless `ACP session/load` replay); omit latency pills, breakdown popovers, or timeline waterfall bars cleanly (`@docs/design/composer-takeovers-and-ledger.md#telemetry-degradation`).
- **End-to-End `isSecret` Redaction**: Answers to `isSecret: true` questions render masked inputs during entry and omit raw secret values across settled Q&A bubbles, tool summaries, clipboard copy, replay snapshots, and trajectory inspectors.
- **Draft-Only `(Recommended)`**: `(Recommended)` / `（推荐）` markers pre-populate user-question draft state and strip the marker suffix on submit, never auto-submitting without explicit user confirmation (unless producer timeout policy explicitly specifies it).

## Components

`@pretty-aui/session` provides headless multi-session and pinned-turn stores, sliding character buffers, harness polling adapters, structural turn/process-group and timing-ledger projections, single-pass bounded ANSI line replay, incremental CommonMark/GFM + math tokenization, and single-owner interaction/composer models (rendered by `web-dom` recipes in [`packages/cli/DESIGN.md`](../cli/DESIGN.md)).

## Do's and Don'ts

- **Do** keep UI collapse and Work-Details presentation policy in target view recipes while `@pretty-aui/session` exposes purely factual structural projections.
- **Don't** intercept `/docs/example` web paths as local workspace file links unless `file://` is explicit or the host opts into `enableFileLinks` with `isWorkspacePath`.
- **Do** reject oversized base64 image frames and malformed image headers at composer attachment intake before locking or clearing the user's draft.
- **Don't** auto-resend post-write ambiguous drops on transport disconnect; surface recoverable state only for pre-dispatch failures.
