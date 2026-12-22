---
version: alpha
name: pretty-aui-cli-registry
description: Module-level multi-target UI recipe catalog, web-dom @layer cascade, and zero-drift host extension slot design for pretty-aui.
omitted:
  - colors
  - typography
  - rounded
  - Motion & Micro-interaction
  - Voice & Content Strategy
---

# `pretty-aui` Multi-Target Registry & `web-dom` Recipe Design

## Overview

`packages/cli` owns target-native view recipes, stylesheets, default `Labels`, and host extension slots under `registry/targets/<target>/`, delivering them as host-owned source files (`importMode: "package" | "vendor"`). Global semantic tokens live in [root DESIGN.md](../../DESIGN.md); CLI command, manifest, and vendor-closure contracts live in [README.md](./README.md) and [AGENTS.md](./AGENTS.md).

## Layout

### Host Extension Slots & Zero-Drift Customization

Hosts customize `mountSessionPanel` and `mountComposer` exclusively through documented composition seams so `pretty-aui diff --check` maintains **`0` modified managed files**:

- **Chrome Slots**: The session title bar shares the panel background. `slots.{headerLeading, sessionIdentity, beforeNewSession, headerTrailing, composerWorkspace, composerHeader, composerAccessory, composerLeading, composerTrailing}` (plus `topbar` and `actionsHost` convenience mounts) for host session pickers, workspace pickers, breadcrumbs, status badges, seeded context chips, or organizer triggers. Inside `.aui-composer__header-actions`, child order is strictly `[composerWorkspace, ...agentSelectors, composerHeader]` so workspace selection sits immediately to the left of the agent selector without losing focus across config reconciliations.
- **Configuration menus**: The chat panel mounts its configuration menus inside its own root so mode, agent, and other choices stay above the conversation when embedded in a drawer or dialog. Checkable `.aui-menu` rows (`menuitemradio` / `menuitemcheckbox`) pair start-aligned labels with a trailing right-side `14px` `check` SVG icon matching `model-picker`.
- **Responsive Workbench Shell (`workbench-shell.ts` / `workbench.css`)**:
  - Wide (`>= 768px`): `[Left Sidebar (264px–420px, default 280px; auto-collapsed below 1024px unless explicitly toggled) | Primary Pane (min 380px) | Optional Companion Split Pane (default 44% of content stage, min 320px)]` separated by keyboard-accessible `role="separator"` drag handles (`ArrowLeft` / `ArrowRight` `16px` step, `Home` / `End`).
  - Narrow (`< 768px`): Resizing down from wide parks `sidebarEl` and `companionHost` via `hidden` without unmounting or detaching slot DOM nodes, keeping `primaryHost` visible and preserving drafts, staged attachments, pending interaction cards, and scroll offsets across breakpoint transitions (moving keyboard focus to the newly visible surface whenever a focused pane is hidden). Explicitly calling `setCompanionOpen(true)` while narrow enters **`companionMode: "takeover"`** (`data-companion-mode="takeover"`, parking `primaryHost` via `hidden` and displaying `companionHost` full-width until closed or widened back into `"split"` or `"fullscreen"` when fullscreen was explicitly requested; `toggleCompanionFullscreen()` is a no-op returning `false` while narrow).
- **Unified Session Tree & History Organizer (`session-organizer.ts`, `state-dot.ts`)**: `layout: "dialog" | "tree"` shares one keyed incremental DOM reconciliation model (preserving mounted row buttons and animated `.aui-state-dot` nodes in place across streaming updates and deferring dialog DOM rendering while the modal is closed), inline rename, `Copy session ID` (`copy-id`, copying `row.copyId ?? row.id` via `copyTextWithFallback` in `button.ts` — pairing `@pretty-aui/core` zero-DOM `writeClipboard` with a recipe-layer offscreen `<textarea>` + `execCommand("copy")` fallback for sandboxed iframes — and matching `id` / `copyId` in organizer search), per-row capability-gated `pinnable`/`archivable`/`renamable`/`closable`/`deletable` menu and quick actions (with an in-document modal `<dialog>` confirmation when `confirmDelete` is omitted so sandboxed embeds without `allow-modals` never depend on `window.confirm`), and native ACP import disclosure across narrow modal history (exposing `filterToggle` alongside `Archived` in dialog header controls) and wide workspace-grouped left-rail trees (`Workspaces` section header with expandable inline borderless search, `View options` menu housing `Subagents` / filter toggle with `defaultActive` awareness and `Archived` checkable items, and `Add workspace` trigger; single-slot `16px` `folder-open` / `folder` ⇄ hover/focus-visible `triangle-right-fill` workspace headers tinted `--aui-accent-brand` when holding the active session or `activeGroupKey` and `--aui-ink-tertiary` otherwise, omitting running dots on workspace headers while pinning `requires_action` rows above the `5`-row pagination watermark when expanded and surfacing a `requires_action` indicator only when a collapsed group holds pending approvals; flush single-line `32px` session rows with static ellipsis titles and `:focus-within`-accessible row actions whose `16px` leading slot renders a `14px` `--aui-ink-tertiary` rotating + breathing ring spinner for ongoing states (slowing to a `3s` fixed-arc rotation under `prefers-reduced-motion: reduce`), a semantic dot for `requires_action` / `error`, and remains blank for resting `idle` and `closed` states; `Show more` keyset pagination; workspace `+` / `Hide from list`; and optional `Open in split` row action).
  - On devices without hover, More occupies its own column beside the activity time or pending status. Tapping More and long-pressing a title open the same menu. On hover-capable devices, row actions replace the metadata on hover or keyboard focus.
- **Workspace, Directory & Scoped Settings Surfaces (`workspace-picker.ts`, `directory-picker.ts`, `settings-dialog.ts`)**:
  - `workspace-picker`: Compact adaptive `[folder + distinguishingPathSuffix + chevron]` trigger placed in `slots.composerWorkspace`; `.aui-menu` popover reveals borderless search (`data-aui-focus-suppress="true"`) when `>= 2` workspaces exist, scrolls after `6` visible rows, and keeps `+ Add workspace…` pinned at the bottom.
  - `directory-picker`: In-app `680×500` modal `<dialog>` with breadcrumb bar, click-to-edit path input, folder list, client/host `Show hidden` toggle, inline `New folder` creation, and `Open` confirmation.
  - `settings-dialog`: DSH-style 2-column modal `<dialog>` (`General` top tab + `Agent` second tab navigation rail, `aria-labelledby` bound to the dialog heading) reusing `.aui-menu`, `model-picker`, and `choice-grid` (`0` native `<select>` elements across light, dark, and `#000000` pure-black themes). `General` exposes the global config file path and open action; `Agent` exposes `Subagent` override defaults (`Default extra agent` inheriting `Global (<agent>)` when unset, `Default model`, `Default permissions`, per-field `Reset` to inherited, read-only workspace-narrowed badges, and on-demand `onInspectAgentCatalog` probing when opening an unpopulated model picker) above runtime and transcript-retention controls, without duplicating the direct-chat (`Global`) controls already live in the chat composer.
- **Behavioral & Content Seams**: `mountChatPanel` and `mountSessionPanel` share one default `"detailed"` Work-Details policy (overridable via `defaultWorkDetailsMode` / `setWorkDetailsMode`), `labels` (i18n/terminology overrides), `ComposerPopupItem` (`kind: "insert" | "drilldown" | "action"`, `section`, `icon`, `onSelect`, optional `truncated` notice) across `slashCommands` & `references` providers, Promise-awaited `onSetConfigOption` (for host persistence such as `saveModel`), on-demand `onRequestModelCatalog` (invoked when the user opens the model picker so hosts with unpopulated model catalogs fetch models lazily and reconcile the open popover in place), and `markdownDelegates` (`highlightCode`, `renderMath`, `onOpenFile`, `isWorkspacePath`).
- **Quick Switcher (`search-panel.ts`, `search-panel.css`) & SSR Search Dialog (`search-dialog.ts`, `search-dialog.css`, derived from `jekyll-obsidian`)**: Kept as two focused recipes so static SSR hosts never bundle combobox/icon code:
  - `mountSearchPanel`: Obsidian-style adaptive floating quick switcher with borderless combobox input (`:focus-within` keyboard header highlight), circular clear/dismiss button, delegated `<ul role="listbox">` live fuzzy candidates with emphasized `<mark>` spans (capped at weight `500`), alias cues, zero-match `"Press Enter to create"` fallback row, IME-safe keyboard workflow, customizable shortcut hook & live footer hint updates, transient `role="status"`/`role="alert"` feedback strip, draggable header/footer affordances, and rAF-coalesced `observeElementHeight` auto-sizing.
  - `enhanceSearchPanel`: Lightweight progressive-enhancement binding for SSR `<dialog>` search panels preserving `[data-search-input]`, `[data-search-navigation]`, `[data-search-status]`, `[data-search-results]`, single-in-flight debounced query scheduling without per-keystroke blank flicker, protocol-validated DOM result rendering, localized status interpolation, and unmodified arrow-key traversal.
- **Shortcut Settings Panel (`shortcut-settings.ts`, `shortcut-settings.css`, derived from `deepseek-harness`)**: Searchable keyboard shortcut reference and inline keybinding recorder (`mountShortcutSettings`) featuring a draggable header with close/back action, compact rounded search field with `:focus-within` ring and `24px`/`44px` clear button, canonical host setting row helper (`createShortcutSettingRow` for `slots.beforeShortcuts` / `slots.afterShortcuts`), single-button grouped command rows with hover/focus-revealed edit affordances, rounded keycap pills or `"Unbound"` badges, inline `Reset` / `Clear` / `"Press keys…"` recorder preserving `Shift+Tab` traversal with conflict validation and `aria-describedby` alert banner, a footer with `"Reset all"` and modified count, and rAF-coalesced `observeElementHeight` reporting.
- **Brand Rebinding**: Hosts rebind Tier-2 `--aui-*` semantic variables on their root or panel container within the contrast rails defined in [`docs/design/tokens-and-theming.md`](../../docs/design/tokens-and-theming.md#contrast-rails) instead of forking managed `.css` files.

## Elevation & Depth

### `web-dom` `@layer` Cascade

All `web-dom` stylesheets declare `@layer aui.tokens, aui.base, aui.components;` and load in deterministic cascade order:

1. `aui.tokens` (`@registry/targets/web-dom/styles/tokens.css`, compiled exclusively from root `DESIGN.md` via `pnpm compile:design`).
2. `aui.base` (`@registry/targets/web-dom/styles/base.css`: resets, modality focus-ring gating, explicit rectangular `superellipse(1.5)` enhancement, dual-engine `5px` scrollbars).
3. `aui.components` (`controls.css`, `overlays.css`, `navigation.css`, `dialog.css`, `drawer.css`, `hover-preview.css`, `relationship-graph.css`, `markdown.css`, `tool-blocks.css`, `composer.css`, `interactions.css`, `session.css`, `segmented-control.css`, `trajectory.css`, `workbench.css`).

Unlayered host brand stylesheets naturally override layered recipe defaults without `!important` specificity wars.

## Components

Canonical `web-dom` recipes under `registry/targets/web-dom/ui/` pair headless `@pretty-aui/{core,wikilink,session}` controllers with `@layer aui.components` stylesheets across controls/disclosures, overlays/dialogs, knowledge navigation surfaces, Markdown/ANSI/tool blocks, searchable model/config pickers, composer takeovers, and conversation/card/organizer/trajectory views.

## Do's and Don'ts

- **Do** keep lightweight inline card entries (`session-card.ts`) decoupled from `ConversationStore`, `trajectory-view`, `turn-navigator`, `workbench-shell`, `workspace-picker`, `directory-picker`, `settings-dialog`, `session-organizer`, `dialog`, and `drawer` so single-session card embeds avoid pulling multi-session chrome or overlay dependencies.
- **Don't** place raw color literals, off-scale `border-radius` pixels, unscoped `:hover` fills, or `border` + `--aui-elevation-*` combinations in consuming stylesheets.
- **Do** extend host chrome via `slots.*` and semantic `--aui-*` overrides rather than patching copied registry recipes.
- **Don't** hand-edit `tokens.css`; update root `DESIGN.md` and run `pnpm compile:design`.
