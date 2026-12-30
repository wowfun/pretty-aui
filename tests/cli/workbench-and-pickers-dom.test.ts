import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { writeClipboard } from "@pretty-aui/core/controls";
import { createConversationStore } from "@pretty-aui/session";
import { loadRegistryManifest } from "../../packages/cli/src/index.js";
import { copyTextWithFallback } from "../../packages/cli/registry/targets/web-dom/ui/button.js";
import { mountDirectoryPicker } from "../../packages/cli/registry/targets/web-dom/ui/directory-picker.js";
import { mountSessionOrganizer } from "../../packages/cli/registry/targets/web-dom/ui/session-organizer.js";
import { mountSessionPanel } from "../../packages/cli/registry/targets/web-dom/ui/session-panel.js";
import { mountSettingsDialog } from "../../packages/cli/registry/targets/web-dom/ui/settings-dialog.js";
import { createToolCard } from "../../packages/cli/registry/targets/web-dom/ui/tool-card.js";
import {
  WORKBENCH_SIDEBAR_DEFAULT_PX,
  WORKBENCH_SIDEBAR_MIN_PX,
  mountWorkbenchShell,
} from "../../packages/cli/registry/targets/web-dom/ui/workbench-shell.js";
import {
  distinguishingPathSuffixes,
  mountWorkspacePicker,
} from "../../packages/cli/registry/targets/web-dom/ui/workspace-picker.js";
import { mountModelPicker } from "../../packages/cli/registry/targets/web-dom/ui/model-picker.js";
import { createStateDot } from "../../packages/cli/registry/targets/web-dom/ui/state-dot.js";

describe("Upstream workbench-shell, workspace/directory pickers, settings-dialog & tree organizer", () => {
  it("computes distinguishingPathSuffixes across POSIX, Windows drive roots, UNC shares, trailing slashes, and case-insensitive collisions", () => {
    const posix = distinguishingPathSuffixes([
      { id: "1", path: "/home/dev/alpha/pretty-aui/" },
      { id: "2", path: "/home/dev/beta/pretty-aui" },
      { id: "3", path: "/home/dev/unique-repo" },
    ]);
    expect(posix).toEqual([
      {
        id: "1",
        path: "/home/dev/alpha/pretty-aui/",
        name: "pretty-aui",
        distinguishingSuffix: "alpha/pretty-aui",
      },
      {
        id: "2",
        path: "/home/dev/beta/pretty-aui",
        name: "pretty-aui",
        distinguishingSuffix: "beta/pretty-aui",
      },
      {
        id: "3",
        path: "/home/dev/unique-repo",
        name: "unique-repo",
      },
    ]);

    const windowsAndUnc = distinguishingPathSuffixes([
      { id: "w1", path: "C:\\Work\\Client\\" },
      { id: "w2", path: "D:\\work\\client" },
      { id: "w3", path: "\\\\nas01\\team\\client" },
      { id: "w4", path: "C:\\" },
    ]);
    expect(windowsAndUnc[0]?.distinguishingSuffix).toBe("C:\\Work/Client");
    expect(windowsAndUnc[1]?.distinguishingSuffix).toBe("D:\\work/client");
    expect(windowsAndUnc[2]?.distinguishingSuffix).toBe(
      "\\\\nas01\\team/client",
    );
    expect(windowsAndUnc[3]?.name).toBe("C:\\");
    expect(windowsAndUnc[3]?.distinguishingSuffix).toBeUndefined();
  });

  it("places slots.composerWorkspace immediately to the left of the Agent selector and preserves focus across config updates", () => {
    const store = createConversationStore();
    const sk = store.createSession({
      remoteSessionId: "s-ws-slot",
      configOptions: [
        {
          id: "agent",
          name: "Agent",
          type: "select",
          currentValue: "dsh",
          options: [
            { id: "dsh", name: "DeepSeek Harness" },
            { id: "codex", name: "Codex" },
          ],
        },
      ],
    });

    const host = document.body.appendChild(document.createElement("div"));
    const selectedPaths: string[] = [];
    const wsPicker = mountWorkspacePicker({
      items: [
        { id: "/work/a/app", path: "/work/a/app" },
        { id: "/work/b/app", path: "/work/b/app" },
      ],
      selectedPath: "/work/a/app",
      onSelect: (item) => {
        selectedPaths.push(item.path);
      },
    });
    const trailingChip = document.createElement("span");
    trailingChip.dataset["slot"] = "context-chip";

    const panel = mountSessionPanel({
      container: host,
      store,
      slots: {
        composerWorkspace: wsPicker.element,
        composerHeader: trailingChip,
      },
      onSetConfigOption() {},
      onSend() {},
    });
    panel.flushNow();

    const headerActions = host.querySelector<HTMLElement>(
      ".aui-composer__header-actions",
    )!;
    const children = Array.from(headerActions.children);
    expect(children[0]).toBe(wsPicker.element);
    expect(children[1]?.classList.contains("aui-composer__select")).toBe(true);
    expect(children[2]).toBe(trailingChip);
    expect(wsPicker.trigger.textContent).toContain("a/app");

    // Focus workspace trigger and reconcile configOptions -> focus & child order stay intact!
    wsPicker.trigger.focus();
    expect(document.activeElement).toBe(wsPicker.trigger);
    store.setConfigOptions(sk, [
      {
        id: "agent",
        name: "Agent",
        type: "select",
        currentValue: "codex",
        options: [
          { id: "dsh", name: "DeepSeek Harness" },
          { id: "codex", name: "Codex" },
        ],
      },
    ]);
    panel.flushNow();
    expect(document.activeElement).toBe(wsPicker.trigger);
    expect(Array.from(headerActions.children)[0]).toBe(wsPicker.element);

    // Open workspace popover, verify search input & selection
    wsPicker.trigger.click();
    const search = document.body.querySelector<HTMLInputElement>(
      ".aui-workspace-picker__popover input.aui-picker-search",
    )!;
    expect(search).not.toBeNull();
    expect(search.dataset["auiFocusSuppress"]).toBe("true");
    search.value = "b/app";
    search.dispatchEvent(new Event("input"));
    const matchingOpt = document.body.querySelector<HTMLButtonElement>(
      '.aui-workspace-picker__list button[role="option"]',
    )!;
    matchingOpt.click();
    expect(selectedPaths).toEqual(["/work/b/app"]);

    wsPicker.destroy();
    panel.destroy();
    host.remove();
    store.destroy();
  });

  it("parks sidebar and companion split losslessly across 1280 -> 900 -> 440 -> 1280 resizes without disconnecting pane DOM or losing drafts", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const layouts: Array<{
      widthPx: number;
      isNarrow: boolean;
      sidebarOpen: boolean;
      companionOpen: boolean;
    }> = [];

    const shell = mountWorkbenchShell({
      container: host,
      initialWidthPx: 1280,
      initialCompanionOpen: true,
      onLayoutChange(snap) {
        layouts.push({
          widthPx: snap.widthPx,
          isNarrow: snap.isNarrow,
          sidebarOpen: snap.sidebarOpen,
          companionOpen: snap.companionOpen,
        });
      },
    });

    const primaryInput = document.createElement("textarea");
    primaryInput.value = "unsent primary draft";
    shell.primaryHost.appendChild(primaryInput);

    const companionInput = document.createElement("textarea");
    companionInput.value = "unsent side chat draft";
    shell.companionHost.appendChild(companionInput);

    // At 1280px: wide, sidebar open (280px), companion open
    expect(shell.getLayout().isNarrow).toBe(false);
    expect(shell.getLayout().sidebarOpen).toBe(true);
    expect(shell.getLayout().companionOpen).toBe(true);
    expect(shell.getLayout().sidebarWidthPx).toBe(WORKBENCH_SIDEBAR_DEFAULT_PX);

    // Keyboard resize on sidebar separator
    shell.sidebarResizer.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
    );
    expect(shell.getLayout().sidebarWidthPx).toBe(WORKBENCH_SIDEBAR_MIN_PX);
    expect(shell.sidebarResizer.getAttribute("aria-valuenow")).toBe(
      String(WORKBENCH_SIDEBAR_MIN_PX),
    );

    // Resize to 900px (< 1024px): sidebar auto-collapses, companion stays open
    shell.measureLayout(900);
    expect(shell.getLayout().isNarrow).toBe(false);
    expect(shell.getLayout().sidebarOpen).toBe(false);
    expect(shell.getLayout().companionOpen).toBe(true);
    expect(shell.sidebarEl.hidden).toBe(true);
    expect(shell.companionHost.hidden).toBe(false);

    // Resize to 440px (< 768px): narrow parking; BOTH inputs remain connected in DOM with intact text!
    shell.measureLayout(440);
    expect(shell.getLayout().isNarrow).toBe(true);
    expect(shell.getLayout().sidebarOpen).toBe(false);
    expect(shell.getLayout().companionOpen).toBe(false);
    expect(shell.companionHost.hidden).toBe(true);
    expect(primaryInput.isConnected).toBe(true);
    expect(companionInput.isConnected).toBe(true);
    expect(primaryInput.value).toBe("unsent primary draft");
    expect(companionInput.value).toBe("unsent side chat draft");

    // Widen back to 1280px: sidebar & companion split restore automatically with drafts preserved!
    shell.measureLayout(1280);
    expect(shell.getLayout().isNarrow).toBe(false);
    expect(shell.getLayout().sidebarOpen).toBe(true);
    expect(shell.getLayout().companionOpen).toBe(true);
    expect(companionInput.value).toBe("unsent side chat draft");
    expect(layouts.length).toBeGreaterThanOrEqual(4);

    shell.destroy();
    host.remove();
  });

  it("renders workspace-grouped tree in session-organizer with 5-row watermark, Show more, Subagents filter, inline rename, and split open", async () => {
    const identityHost = document.body.appendChild(
      document.createElement("div"),
    );
    const treeHost = document.body.appendChild(document.createElement("div"));
    const splitOpened: string[] = [];
    const loadedMoreGroups: string[] = [];
    const toggledFilters: boolean[] = [];
    const renamed: Array<[string, string]> = [];

    const sevenRows = Array.from({ length: 7 }, (_, i) => ({
      id: `s-${i + 1}`,
      title: `Session ${i + 1}`,
      updatedAt: 10_000 - i * 100,
      canOpenInSplit: true,
    }));

    const organizer = mountSessionOrganizer({
      layout: "tree",
      treeHost,
      identityHost,
      hideTrigger: true,
      initialData: {
        activeId: "s-1",
        rows: [],
        filterToggle: { label: "Subagents", active: false, count: 2 },
        groups: [
          {
            key: "/work/pretty-aui",
            label: "pretty-aui",
            fullPath: "/work/pretty-aui",
            hasMore: true,
            rows: sevenRows,
          },
        ],
      },
      onSelect() {},
      onOpenInSplit: (id) => {
        splitOpened.push(id);
      },
      onLoadMoreGroup: (groupKey) => {
        loadedMoreGroups.push(groupKey);
      },
      onToggleFilter: (next) => {
        toggledFilters.push(next);
      },
      onRename: (id, nextTitle) => {
        renamed.push([id, nextTitle]);
      },
    });

    // Initial 5-row watermark enforced
    expect(
      treeHost.querySelectorAll(
        ".aui-organizer__group-rows .aui-organizer__row",
      ),
    ).toHaveLength(5);

    // Click Show more -> expands watermark to show all 7 local rows AND triggers onLoadMoreGroup because 7 <= 15 && hasMore
    const showMoreBtn = treeHost.querySelector<HTMLButtonElement>(
      ".aui-organizer-tree__more",
    )!;
    expect(showMoreBtn).not.toBeNull();
    showMoreBtn.click();
    await Promise.resolve();
    expect(
      treeHost.querySelectorAll(
        ".aui-organizer__group-rows .aui-organizer__row",
      ),
    ).toHaveLength(7);
    expect(loadedMoreGroups).toEqual(["/work/pretty-aui"]);

    // Workspace tree rows omit the inline quick split button; Open in Extra Side Chat lives in the row overflow menu
    expect(
      treeHost.querySelector('[data-session-id="s-2"] .aui-organizer__quick'),
    ).toBeNull();
    const s2MoreBtn = treeHost.querySelector<HTMLButtonElement>(
      '[data-session-id="s-2"] [data-row-action="more"]',
    )!;
    s2MoreBtn.click();
    const splitMenuItem = document.querySelector<HTMLButtonElement>(
      '.aui-menu__item[data-menu-id="open-split"]',
    )!;
    expect(splitMenuItem).not.toBeNull();
    splitMenuItem.click();
    await Promise.resolve();
    expect(splitOpened).toEqual(["s-2"]);

    // Verify DSH Workspaces section header + View options menu (Subagents & Archived checkable items)
    expect(
      treeHost.querySelector(".aui-organizer-tree__heading")?.textContent,
    ).toBe("Workspaces");
    const viewOptionsBtn = treeHost.querySelector<HTMLButtonElement>(
      '[data-tree-action="view-options"]',
    )!;
    expect(viewOptionsBtn.dataset["filtered"]).toBe("false");
    viewOptionsBtn.click();
    const filterMenuItem = document.querySelector<HTMLButtonElement>(
      '.aui-menu__item[data-menu-id="filter-toggle"]',
    )!;
    const archivedMenuItem = document.querySelector<HTMLButtonElement>(
      '.aui-menu__item[data-menu-id="archived"]',
    )!;
    expect(filterMenuItem.textContent).toBe("Subagents (2)");
    expect(filterMenuItem.getAttribute("role")).toBe("menuitemcheckbox");
    expect(filterMenuItem.getAttribute("aria-checked")).toBe("false");
    expect(
      filterMenuItem.firstElementChild?.classList.contains("aui-menu__label"),
    ).toBe(true);
    expect(filterMenuItem.lastElementChild?.tagName.toLowerCase()).toBe("svg");
    expect(archivedMenuItem.getAttribute("role")).toBe("menuitemcheckbox");
    expect(archivedMenuItem.getAttribute("aria-checked")).toBe("false");
    expect(archivedMenuItem.lastElementChild?.tagName.toLowerCase()).toBe(
      "svg",
    );
    filterMenuItem.click();
    await Promise.resolve();
    expect(toggledFilters).toEqual([true]);

    // Click inline search trigger -> expands header search box and preserves focus across background update()
    const searchToggleBtn = treeHost.querySelector<HTMLButtonElement>(
      '[data-tree-action="search"]',
    )!;
    searchToggleBtn.click();
    expect(
      treeHost.querySelector<HTMLElement>(".aui-organizer-tree__header")
        ?.dataset["searchOpen"],
    ).toBe("true");
    const searchInput = treeHost.querySelector<HTMLInputElement>(
      ".aui-organizer-tree__search",
    )!;
    expect(document.activeElement).toBe(searchInput);
    searchInput.value = "Session 3";
    searchInput.dispatchEvent(new Event("input"));
    expect(
      treeHost.querySelectorAll(
        ".aui-organizer__group-rows .aui-organizer__row",
      ),
    ).toHaveLength(1);

    organizer.update({
      activeId: "s-1",
      rows: [],
      filterToggle: { label: "Subagents", active: true, count: 2 },
      groups: [
        {
          key: "/work/pretty-aui",
          label: "pretty-aui",
          rows: sevenRows,
        },
      ],
    });
    expect(document.activeElement).toBe(searchInput);
    expect(searchInput.value).toBe("Session 3");
    expect(viewOptionsBtn.dataset["filtered"]).toBe("true");

    // Pressing Escape clears query and collapses search header back to Workspaces + actions
    searchInput.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(
      treeHost.querySelector<HTMLElement>(".aui-organizer-tree__header")
        ?.dataset["searchOpen"],
    ).toBe("false");
    expect(searchInput.value).toBe("");

    organizer.destroy();
    identityHost.remove();
    treeHost.remove();
    expect(renamed).toEqual([]);
  });

  it("mounts SettingsDialog with zero native <select> elements and DirectoryPicker with folder creation & navigation", async () => {
    const scopeChanges: unknown[] = [];
    const generalChanges: unknown[] = [];

    const settings = mountSettingsDialog({
      initialData: {
        agents: [
          { id: "dsh", label: "DeepSeek Harness" },
          { id: "codex", label: "Codex" },
        ],
        permissionChoices: [
          { id: "read-only", label: "Read-only" },
          { id: "workspace-write", label: "Workspace Write" },
          { id: "full-access", label: "Full Access" },
        ],
        globalAgentId: "dsh",
        subagent: {
          agentId: "dsh",
          agentOverridden: false,
          models: [],
          permissionTier: "full-access",
          permissionTierOverridden: false,
          workspaceNarrowedTo: "workspace-write",
        },
        general: {
          retainTranscripts: true,
          codexRuntime: "auto",
          acpRuntime: "auto",
          runtimeChoices: [
            { id: "auto", label: "Auto" },
            { id: "wsl", label: "WSL" },
          ],
          configPath: "/home/dev/.config/hagency/harness-plugins.json",
        },
      },
      onChangeScope(change) {
        scopeChanges.push(change);
      },
      onChangeGeneral(change) {
        generalChanges.push(change);
      },
    });

    // Default open starts on General tab (first tab), with Agent tab below General
    settings.open();
    expect(settings.dialog.getAttribute("aria-labelledby")).toBe(
      "aui-settings-title",
    );
    expect(settings.activeSection).toBe("general");
    const tabLabels = Array.from(
      settings.dialog.querySelectorAll<HTMLButtonElement>(".aui-settings__tab"),
    ).map((el) => el.textContent);
    expect(tabLabels).toEqual(["General", "Agent"]);
    expect(settings.dialog.querySelectorAll("select")).toHaveLength(0);

    // ArrowDown in vertical tablist switches from General -> Agent
    const nav =
      settings.dialog.querySelector<HTMLElement>(".aui-settings__nav")!;
    nav.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(settings.activeSection).toBe("agent");
    const agentPane = settings.dialog.querySelector<HTMLElement>(
      '[data-section-pane="agent"]',
    )!;
    expect(agentPane.hidden).toBe(false);
    expect(agentPane.querySelector('[data-scope-pane="global"]')).toBeNull();
    expect(
      agentPane.querySelector('[data-scope-pane="subagent"]'),
    ).not.toBeNull();
    expect(agentPane.textContent).toContain("Subagent");
    expect(agentPane.textContent).toContain(
      "Workspace default: workspace-write",
    );
    expect(agentPane.textContent).toContain("Global (DeepSeek Harness)");
    expect(agentPane.textContent).toContain("Codex runtime");
    expect(agentPane.textContent).toContain("ACP runtime");
    expect(agentPane.textContent).toContain(
      "Retain session transcripts on disk",
    );
    settings.close();
    settings.destroy();

    // DirectoryPicker navigation & New folder
    const picked: string[] = [];
    const createdFolders: Array<{ parentPath: string; name: string }> = [];
    const dirPicker = mountDirectoryPicker({
      listDirectory: async ({ path }) => ({
        currentPath: path ?? "/work",
        ...(path === "/" ? {} : { parentPath: "/" }),
        breadcrumbs: [
          { label: "/", path: "/" },
          { label: "work", path: path ?? "/work" },
        ],
        entries: [
          { name: "repo-a", path: "/work/repo-a" },
          { name: ".secret", path: "/work/.secret", isHidden: true },
        ],
      }),
      createDirectory: async (params) => {
        createdFolders.push(params);
        return {
          path: `${params.parentPath}/${params.name}`,
          name: params.name,
        };
      },
      onPick: (p) => {
        picked.push(p);
      },
    });

    dirPicker.open("/work");
    await vi.waitFor(() =>
      expect(
        dirPicker.dialog.querySelectorAll(
          ".aui-directory-picker__list button[data-dir-path]",
        ).length,
      ).toBe(2),
    );
    // Hidden folder `.secret` is filtered out until `Show hidden` is checked
    const hiddenToggle = dirPicker.dialog.querySelector<HTMLInputElement>(
      '.aui-directory-picker__hidden-toggle input[type="checkbox"]',
    )!;
    hiddenToggle.checked = true;
    hiddenToggle.dispatchEvent(new Event("change"));
    expect(
      dirPicker.dialog.querySelectorAll(
        ".aui-directory-picker__list button[data-dir-path]",
      ),
    ).toHaveLength(3);
    const dirOpts = Array.from(
      dirPicker.dialog.querySelectorAll<HTMLButtonElement>(
        ".aui-directory-picker__list button[data-dir-path]",
      ),
    );
    expect(dirOpts[0]?.querySelector(".aui-picker-name")?.textContent).toBe(
      "..",
    );
    expect(dirOpts[0]?.getAttribute("aria-label")).toBe("Parent folder");
    expect(dirOpts.map((o) => o.tabIndex)).toEqual([-1, 0, -1]);
    dirOpts[1]!.focus();
    dirOpts[1]!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(document.activeElement).toBe(dirOpts[2]);
    expect(dirOpts.map((o) => o.tabIndex)).toEqual([-1, -1, 0]);

    const openBtn = dirPicker.dialog.querySelector<HTMLButtonElement>(
      ".aui-directory-picker__footer .aui-btn--primary",
    )!;
    dirOpts[1]!.focus();
    dirOpts[1]!.querySelector<HTMLElement>(".aui-picker-name")!.click();
    expect(openBtn.disabled).toBe(true);
    await vi.waitFor(() =>
      expect(
        dirPicker.dialog
          .querySelector('[aria-current="location"]')
          ?.getAttribute("title"),
      ).toBe("/work/repo-a"),
    );
    expect(dirPicker.isOpen).toBe(true);
    expect(picked).toEqual([]);
    expect(document.activeElement?.getAttribute("data-dir-path")).toBe(
      "/work/repo-a",
    );
    openBtn.click();
    await vi.waitFor(() => expect(picked).toEqual(["/work/repo-a"]));
    dirPicker.destroy();
    expect(scopeChanges).toEqual([]);
    expect(generalChanges).toEqual([]);
    expect(createdFolders).toEqual([]);
  });

  it("keeps session-card manifest dependency closure strictly isolated from workbench, pickers, organizer, dialog, and drawer", async () => {
    const manifest = await loadRegistryManifest();
    const visitedRecipes = new Set<string>();
    const visitedStyles = new Set<string>();

    const walk = (recipeName: string) => {
      if (visitedRecipes.has(recipeName)) return;
      visitedRecipes.add(recipeName);
      const rec = manifest.recipes[recipeName];
      expect(rec, `Missing recipe "${recipeName}" in manifest`).toBeDefined();
      for (const s of rec!.styleDeps) visitedStyles.add(s);
      for (const dep of rec!.recipeDeps) walk(dep);
    };

    walk("session-card");

    const forbiddenRecipes = [
      "workbench-shell",
      "workspace-picker",
      "directory-picker",
      "settings-dialog",
      "session-organizer",
      "dialog",
      "drawer",
      "chat-panel",
      "session-panel",
      "trajectory-view",
      "turn-navigator",
    ];
    for (const forbidden of forbiddenRecipes) {
      expect(visitedRecipes.has(forbidden)).toBe(false);
    }
    expect(visitedStyles.has("workbench.css")).toBe(false);
    expect(visitedStyles.has("dialog.css")).toBe(false);
    expect(visitedStyles.has("drawer.css")).toBe(false);
  });

  it("preserves keyboard focus on session row and group controls across session-organizer update() re-renders", () => {
    const identityHost = document.body.appendChild(
      document.createElement("div"),
    );
    const treeHost = document.body.appendChild(document.createElement("div"));
    const organizer = mountSessionOrganizer({
      layout: "tree",
      treeHost,
      identityHost,
      hideTrigger: true,
      initialData: {
        activeId: "s-1",
        rows: [],
        groups: [
          {
            key: "/work/repo",
            label: "repo",
            fullPath: "/work/repo",
            rows: [
              { id: "s-1", title: "Alpha", updatedAt: 200 },
              { id: "s-2", title: "Beta", updatedAt: 100 },
            ],
          },
        ],
      },
      onSelect() {},
      onNewInGroup() {},
      onRename() {},
    });

    const row2Btn = treeHost.querySelector<HTMLButtonElement>(
      '[data-session-id="s-2"] .aui-organizer__row-select',
    )!;
    row2Btn.focus();
    expect(document.activeElement).toBe(row2Btn);

    organizer.update({
      activeId: "s-1",
      rows: [],
      groups: [
        {
          key: "/work/repo",
          label: "repo",
          fullPath: "/work/repo",
          rows: [
            { id: "s-1", title: "Alpha", updatedAt: 300 },
            { id: "s-2", title: "Beta updated", updatedAt: 250 },
          ],
        },
      ],
    });

    const rebuiltRow2Btn = treeHost.querySelector<HTMLButtonElement>(
      '[data-session-id="s-2"] .aui-organizer__row-select',
    )!;
    expect(rebuiltRow2Btn).toBe(row2Btn);
    expect(document.activeElement).toBe(rebuiltRow2Btn);

    const newInGroupBtn = treeHost.querySelector<HTMLButtonElement>(
      '[data-group-action="new"]',
    )!;
    newInGroupBtn.focus();
    organizer.update({
      activeId: "s-1",
      rows: [],
      groups: [
        {
          key: "/work/repo",
          label: "repo",
          fullPath: "/work/repo",
          rows: [{ id: "s-1", title: "Alpha", updatedAt: 400 }],
        },
      ],
    });
    expect(document.activeElement).toBe(
      treeHost.querySelector<HTMLButtonElement>('[data-group-action="new"]'),
    );

    organizer.destroy();
    treeHost.remove();
    identityHost.remove();
  });

  it("confirms session deletion via an in-document modal <dialog> without calling window.confirm (sandbox-safe)", async () => {
    const originalConfirm = window.confirm;
    let windowConfirmCalls = 0;
    window.confirm = () => {
      windowConfirmCalls += 1;
      return false; // Simulates sandboxed MCP App iframe without allow-modals
    };

    const host = document.body.appendChild(document.createElement("div"));
    const identityHost = host.appendChild(document.createElement("div"));
    const treeHost = host.appendChild(document.createElement("div"));
    const deleted: Array<[string, string]> = [];

    const organizer = mountSessionOrganizer({
      layout: "tree",
      treeHost,
      overlayParent: host,
      identityHost,
      initialData: {
        activeId: "s-1",
        rows: [
          { id: "s-1", title: "Alpha", updatedAt: 200 },
          { id: "s-2", title: "Beta", updatedAt: 100 },
        ],
        groups: [
          {
            key: "/work/repo",
            label: "repo",
            fullPath: "/work/repo",
            rows: [
              { id: "s-1", title: "Alpha", updatedAt: 200 },
              { id: "s-2", title: "Beta", updatedAt: 100 },
            ],
          },
        ],
      },
      onSelect() {},
      onDelete: (id, title) => {
        deleted.push([id, title]);
      },
    });

    try {
      // 1. Tree row delete -> Cancel dismisses without deleting
      treeHost
        .querySelector<HTMLButtonElement>(
          '[data-session-id="s-1"] [data-row-action="more"]',
        )!
        .click();
      document
        .querySelector<HTMLButtonElement>(
          '.aui-menu__item[data-menu-id="delete"]',
        )!
        .click();
      await Promise.resolve();

      expect(windowConfirmCalls).toBe(0);
      const confirmDialog = host.querySelector<HTMLDialogElement>(
        "dialog.aui-organizer-confirm",
      );
      expect(confirmDialog).not.toBeNull();
      expect(confirmDialog?.open).toBe(true);
      expect(confirmDialog?.textContent).toContain('Delete "Alpha"?');

      const cancelBtn = confirmDialog!.querySelector<HTMLButtonElement>(
        '[data-confirm-action="cancel"]',
      )!;
      expect(document.activeElement).toBe(cancelBtn);
      cancelBtn.click();
      await Promise.resolve();
      expect(confirmDialog?.open).toBe(false);
      expect(deleted).toEqual([]);

      // 2. History modal dialog delete -> Escape closes only confirmation dialog, not History dialog
      organizer.open();
      expect(organizer.getState().dialogOpen).toBe(true);
      organizer.dialog
        .querySelector<HTMLButtonElement>(
          '[data-session-id="s-2"] [data-row-action="more"]',
        )!
        .click();
      organizer.dialog
        .querySelector<HTMLButtonElement>(
          '.aui-menu__item[data-menu-id="delete"]',
        )!
        .click();
      await Promise.resolve();

      expect(confirmDialog?.open).toBe(true);
      expect(confirmDialog?.textContent).toContain('Delete "Beta"?');
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      await Promise.resolve();
      expect(confirmDialog?.open).toBe(false);
      expect(organizer.getState().dialogOpen).toBe(true);
      expect(deleted).toEqual([]);

      // 3. Tree row delete -> Confirm Delete invokes onDelete even when window.confirm returns false
      organizer.close();
      treeHost
        .querySelector<HTMLButtonElement>(
          '[data-session-id="s-1"] [data-row-action="more"]',
        )!
        .click();
      document
        .querySelector<HTMLButtonElement>(
          '.aui-menu__item[data-menu-id="delete"]',
        )!
        .click();
      await Promise.resolve();

      expect(confirmDialog?.open).toBe(true);
      confirmDialog!
        .querySelector<HTMLButtonElement>('[data-confirm-action="delete"]')!
        .click();
      await Promise.resolve();
      await Promise.resolve();

      expect(windowConfirmCalls).toBe(0);
      expect(deleted).toEqual([["s-1", "Alpha"]]);
    } finally {
      window.confirm = originalConfirm;
      organizer.destroy();
      host.remove();
    }
  });

  it("reconciles tree rows and OngoingLoader state dots in place without DOM replacement, omits running dots on workspace headers, and pins requires_action approvals", () => {
    const identityHost = document.body.appendChild(
      document.createElement("div"),
    );
    const treeHost = document.body.appendChild(document.createElement("div"));

    const buildRows = (runningTick: number) => [
      {
        id: "s-run",
        title: "Streaming task",
        phase: "running" as const,
        updatedAt: 9000 + runningTick,
      },
      {
        id: "s-idle-1",
        title: "Idle 1",
        phase: "idle" as const,
        updatedAt: 8000,
      },
      {
        id: "s-idle-2",
        title: "Idle 2",
        phase: "idle" as const,
        updatedAt: 7000,
      },
      {
        id: "s-idle-3",
        title: "Idle 3",
        phase: "idle" as const,
        updatedAt: 6000,
      },
      {
        id: "s-closed",
        title: "Closed",
        phase: "closed" as const,
        updatedAt: 5000,
      },
      {
        id: "s-approval",
        title: "Old blocked session",
        phase: "requires_action" as const,
        pendingInteractionCount: 1,
        updatedAt: 1000,
      },
    ];

    const organizer = mountSessionOrganizer({
      layout: "tree",
      treeHost,
      identityHost,
      hideTrigger: true,
      initialData: {
        activeId: "s-run",
        activeGroupKey: "/work/pretty-aui",
        rows: [],
        groups: [
          {
            key: "/work/pretty-aui",
            label: "pretty-aui",
            fullPath: "/work/pretty-aui",
            rows: buildRows(0),
          },
          {
            key: "/work/other",
            label: "other",
            fullPath: "/work/other",
            rows: [],
          },
        ],
      },
      onSelect() {},
    });

    const activeGroupHeader = treeHost.querySelector<HTMLElement>(
      '[data-group-key="/work/pretty-aui"]',
    )!;
    const otherGroupHeader = treeHost.querySelector<HTMLElement>(
      '[data-group-key="/work/other"]',
    )!;
    // Active folder tinted via data-active="true", folder-open visible when expanded
    const activeIconSlot = activeGroupHeader.querySelector<HTMLElement>(
      ".aui-organizer__group-icon",
    )!;
    expect(activeIconSlot.dataset["active"]).toBe("true");
    expect(
      otherGroupHeader.querySelector<HTMLElement>(".aui-organizer__group-icon")
        ?.dataset["active"],
    ).toBe("false");
    const folderSvgs = activeIconSlot.querySelectorAll(
      "svg.aui-organizer__group-folder",
    );
    expect(folderSvgs[0]?.hasAttribute("hidden")).toBe(false);
    expect(folderSvgs[1]?.hasAttribute("hidden")).toBe(true);

    // Zero running blue dots on expanded workspace header!
    const headerDot =
      activeGroupHeader.querySelector<HTMLElement>(".aui-state-dot")!;
    expect(headerDot.hidden).toBe(true);

    // Expanded 5-row watermark pins requires_action ("s-approval") into visible slice despite oldest updatedAt!
    const visibleIds = Array.from(
      treeHost.querySelectorAll<HTMLElement>(
        '[data-group-key="/work/pretty-aui"] .aui-organizer__row',
      ),
      (el) => el.dataset["sessionId"],
    );
    expect(visibleIds).toHaveLength(5);
    expect(visibleIds).toContain("s-approval");

    // OngoingLoader ring visible on running row, blank leading slot (hidden dot) on idle row
    const runningRow = treeHost.querySelector<HTMLElement>(
      '[data-session-id="s-run"]',
    )!;
    const runningDot = runningRow.querySelector<HTMLElement>(".aui-state-dot")!;
    expect(runningDot.hidden).toBe(false);
    expect(runningDot.dataset["ongoing"]).toBe("true");
    expect(runningDot.querySelectorAll(".aui-state-dot__clip")).toHaveLength(2);

    const idleDot = treeHost.querySelector<HTMLElement>(
      '[data-session-id="s-idle-1"] .aui-state-dot',
    )!;
    expect(idleDot.hidden).toBe(true);

    // Repeated streaming updates must cause ZERO DOM node replacements so CSS ring animation never resets
    let childListMutations = 0;
    const observer = new MutationObserver((records) => {
      for (const rec of records) {
        if (
          rec.type === "childList" &&
          (rec.addedNodes.length > 0 || rec.removedNodes.length > 0)
        ) {
          childListMutations += 1;
        }
      }
    });
    const groupRowsContainer = activeGroupHeader.querySelector<HTMLElement>(
      ".aui-organizer__group-rows",
    )!;
    observer.observe(groupRowsContainer, { childList: true });

    for (let tick = 1; tick <= 5; tick += 1) {
      organizer.update({
        activeId: "s-run",
        activeGroupKey: "/work/pretty-aui",
        rows: [],
        groups: [
          {
            key: "/work/pretty-aui",
            label: "pretty-aui",
            fullPath: "/work/pretty-aui",
            rows: buildRows(tick),
          },
          {
            key: "/work/other",
            label: "other",
            fullPath: "/work/other",
            rows: [],
          },
        ],
      });
    }
    observer.disconnect();
    expect(childListMutations).toBe(0);
    expect(
      treeHost.querySelector('[data-session-id="s-run"] .aui-state-dot'),
    ).toBe(runningDot);

    // Collapsing the workspace switches folder-open -> folder (closed) AND reveals the collapsed pending-approval dot!
    activeGroupHeader
      .querySelector<HTMLButtonElement>(".aui-organizer__group-toggle")!
      .click();
    expect(folderSvgs[0]?.hasAttribute("hidden")).toBe(true);
    expect(folderSvgs[1]?.hasAttribute("hidden")).toBe(false);
    expect(headerDot.hidden).toBe(false);
    expect(headerDot.dataset["state"]).toBe("requires_action");

    organizer.destroy();
    treeHost.remove();
    identityHost.remove();
  });

  it("supports Copy session ID in session-organizer row menu with sandboxed iframe clipboard fallback and copyId search", async () => {
    const origClipboard = navigator.clipboard;
    const origExecCommand = document.execCommand;
    let execCopiedText = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: vi
          .fn()
          .mockRejectedValue(
            new DOMException(
              "Clipboard write blocked in sandboxed iframe",
              "NotAllowedError",
            ),
          ),
      },
    });
    document.execCommand = vi.fn((cmd: string) => {
      if (cmd === "copy") {
        const active = document.activeElement as HTMLTextAreaElement | null;
        execCopiedText = active?.value ?? "";
        return true;
      }
      return false;
    });

    const host = document.body.appendChild(document.createElement("div"));
    const focusAnchor = host.appendChild(document.createElement("button"));
    focusAnchor.textContent = "Anchor";
    focusAnchor.focus();

    const identityHost = host.appendChild(document.createElement("div"));
    const treeHost = host.appendChild(document.createElement("div"));
    const copiedEvents: Array<[string, string, boolean]> = [];

    try {
      // Zero-DOM core writeClipboard returns false without navigator.clipboard; recipe copyTextWithFallback succeeds + restores focus
      expect(await writeClipboard("ses_core_zero_dom", document)).toBe(false);
      const directOk = await copyTextWithFallback("ses_direct_check", document);
      expect(directOk).toBe(true);
      expect(execCopiedText).toBe("ses_direct_check");
      expect(document.activeElement).toBe(focusAnchor);

      const organizer = mountSessionOrganizer({
        layout: "tree",
        treeHost,
        identityHost,
        hideTrigger: true,
        initialData: {
          activeId: "fc4d5e71-413f-4ddc-97e1-e4bcca7b9e22",
          rows: [],
          groups: [
            {
              key: "/work/hagency-kit",
              label: "hagency-kit",
              fullPath: "/work/hagency-kit",
              rows: [
                {
                  id: "fc4d5e71-413f-4ddc-97e1-e4bcca7b9e22",
                  copyId: "ses_d8b67cf98ffekuuB3c4K0r6o0Y",
                  title: "Conduct a comprehensive review",
                  updatedAt: 200,
                },
                {
                  id: "logical-only-uuid",
                  title: "Unbound draft session",
                  updatedAt: 100,
                },
              ],
            },
          ],
        },
        onSelect() {},
        onCopySessionId: (id, value, copied) => {
          copiedEvents.push([id, value, copied]);
        },
      });

      const moreBtn = treeHost.querySelector<HTMLButtonElement>(
        '[data-session-id="fc4d5e71-413f-4ddc-97e1-e4bcca7b9e22"] [data-row-action="more"]',
      )!;
      expect(moreBtn).not.toBeNull();
      moreBtn.click();

      const copyMenuItem = document.querySelector<HTMLButtonElement>(
        '.aui-menu__item[data-menu-id="copy-id"]',
      )!;
      expect(copyMenuItem).not.toBeNull();
      expect(copyMenuItem.textContent).toBe("Copy session ID");
      copyMenuItem.click();
      await new Promise((r) => setTimeout(r, 0));

      expect(execCopiedText).toBe("ses_d8b67cf98ffekuuB3c4K0r6o0Y");
      expect(copiedEvents).toEqual([
        [
          "fc4d5e71-413f-4ddc-97e1-e4bcca7b9e22",
          "ses_d8b67cf98ffekuuB3c4K0r6o0Y",
          true,
        ],
      ]);

      // Search input matches copyId ("ses_d8b67cf98") as well as title
      treeHost
        .querySelector<HTMLButtonElement>('[data-tree-action="search"]')!
        .click();
      const searchInput = treeHost.querySelector<HTMLInputElement>(
        ".aui-organizer-tree__search",
      )!;
      searchInput.value = "ses_d8b67cf98";
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
      const filteredRows = treeHost.querySelectorAll(".aui-organizer__row");
      expect(filteredRows).toHaveLength(1);
      expect((filteredRows[0] as HTMLElement).dataset["sessionId"]).toBe(
        "fc4d5e71-413f-4ddc-97e1-e4bcca7b9e22",
      );

      organizer.destroy();
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: origClipboard,
      });
      document.execCommand = origExecCommand;
      host.remove();
    }
  });

  it("renders real-time subagent tool-card with agent icon, live active subcall preview, and subcall count badge", () => {
    const store = createConversationStore();
    const sk = store.createSession({ remoteSessionId: "s-subcard" });
    store.beginTurn({ sessionKey: sk, turnId: "t1", userText: "Audit" });
    store.upsertToolCall(sk, {
      toolCallId: "sub_1",
      turnId: "t1",
      title: "explore · Review core daemon pool",
      toolKind: "agent",
      status: "in_progress",
    });
    store.upsertToolCall(sk, {
      toolCallId: "child_1",
      parentCallId: "sub_1",
      turnId: "t1",
      title: "read",
      toolKind: "read",
      status: "completed",
      presentation: { kind: "read", path: "/repo/a.ts" },
    });
    store.upsertToolCall(sk, {
      toolCallId: "child_2",
      parentCallId: "sub_1",
      turnId: "t1",
      title: "Bash",
      toolKind: "execute",
      status: "in_progress",
      presentation: { kind: "terminal", command: "git diff --stat" },
    });

    const item = store
      .getSessionSnapshot(sk)!
      .items.find(
        (i): i is Extract<typeof i, { kind: "tool" }> => i.kind === "tool",
      )!;
    const card = createToolCard({ item });
    document.body.appendChild(card.element);
    try {
      expect(card.element.dataset["toolKind"]).toBe("agent");
      expect(card.element.querySelector(".aui-tool__title")?.textContent).toBe(
        "explore · Review core daemon pool",
      );
      expect(
        card.element.querySelector(".aui-tool__subject")?.textContent,
      ).toContain("git diff --stat");
      expect(card.element.querySelector(".aui-badge")?.textContent).toContain(
        "2",
      );

      // Expanding renders nested live subCalls
      card.element.open = true;
      card.element.dispatchEvent(new Event("toggle"));
      expect(
        card.element.querySelectorAll(".aui-tool__subcalls > details.aui-tool"),
      ).toHaveLength(2);
    } finally {
      card.destroy();
      card.element.remove();
      store.destroy();
    }
  });

  it("gates pin and archive controls per row for read-only subagent rows and exposes defaultActive filterToggle in both tree and dialog surfaces", () => {
    const identityHost = document.body.appendChild(
      document.createElement("div"),
    );
    const triggerHost = document.body.appendChild(
      document.createElement("div"),
    );
    const treeHost = document.body.appendChild(document.createElement("div"));
    const toggledFilters: boolean[] = [];
    const selectedIds: string[] = [];

    const organizer = mountSessionOrganizer({
      layout: "tree",
      treeHost,
      triggerHost,
      identityHost,
      initialData: {
        activeId: "side-1",
        rows: [],
        filterToggle: {
          label: "Subagents",
          active: true,
          defaultActive: true,
        },
        groups: [
          {
            key: "/work/repo",
            label: "repo",
            fullPath: "/work/repo",
            rows: [
              { id: "side-1", title: "Side Chat 1", updatedAt: 300 },
              {
                id: "sub-1",
                title: "Review workspace changes",
                badges: ["Subagent"],
                updatedAt: 200,
                renamable: false,
                deletable: false,
                pinnable: false,
                archivable: false,
                closable: false,
              },
            ],
          },
        ],
      },
      onSelect: (id) => {
        selectedIds.push(id);
      },
      onToggleFilter: (next) => {
        toggledFilters.push(next);
      },
      onTogglePin: () => {},
      onToggleArchive: () => {},
      onRename: () => {},
      onDelete: () => {},
    });

    try {
      const viewOptsBtn = treeHost.querySelector<HTMLButtonElement>(
        'button[data-tree-action="view-options"]',
      )!;
      // Default-active filterToggle does not mark view-options as non-default filtered
      expect(viewOptsBtn.dataset["filtered"]).toBe("false");

      organizer.open();
      const dialog = document.body.querySelector<HTMLDialogElement>(
        "dialog.aui-organizer[open]",
      )!;
      expect(dialog).not.toBeNull();
      const dlgFilterBtn = dialog.querySelector<HTMLButtonElement>(
        'button[data-dialog-action="filter-toggle"]',
      )!;
      expect(dlgFilterBtn.hidden).toBe(false);
      expect(dlgFilterBtn.getAttribute("aria-pressed")).toBe("true");
      dlgFilterBtn.click();
      expect(toggledFilters).toEqual([false]);

      // Side-chat row has quick pin & archive controls in dialog; subagent row omits them cleanly while remaining selectable
      const sideDlgRow = dialog.querySelector<HTMLElement>(
        '[data-session-id="side-1"]',
      )!;
      const subDlgRow = dialog.querySelector<HTMLElement>(
        '[data-session-id="sub-1"]',
      )!;
      expect(
        sideDlgRow.querySelector('[data-row-action="pin"]'),
      ).not.toBeNull();
      expect(
        sideDlgRow.querySelector('[data-row-action="archive"]'),
      ).not.toBeNull();
      expect(subDlgRow.querySelector('[data-row-action="pin"]')).toBeNull();
      expect(subDlgRow.querySelector('[data-row-action="archive"]')).toBeNull();

      subDlgRow
        .querySelector<HTMLButtonElement>(".aui-organizer__row-select")!
        .click();
      expect(selectedIds).toEqual(["sub-1"]);
    } finally {
      organizer.destroy();
      identityHost.remove();
      triggerHost.remove();
      treeHost.remove();
    }
  });

  it("keeps a workspace unselected when history is available", () => {
    const items = [{ id: "recent", path: "/work/recent" }];
    const picker = mountWorkspacePicker({ items, onSelect: () => {} });
    expect(picker.trigger.textContent).toContain("Choose workspace");
    picker.update({ items, selectedPath: "/work/recent" });
    expect(picker.trigger.title).toBe("/work/recent");
    picker.update({ items, selectedPath: null });
    expect(picker.trigger.textContent).toContain("Choose workspace");
    expect(picker.trigger.title).toBe("Choose workspace");
    picker.destroy();
  });

  it("preserves open search input identity and focus across live update() calls in mountWorkspacePicker and mountModelPicker", () => {
    const wsHost = document.body.appendChild(document.createElement("div"));
    const wsPicker = mountWorkspacePicker({
      container: wsHost,
      items: [
        { id: "w1", path: "/work/alpha" },
        { id: "w2", path: "/work/beta" },
      ],
      selectedPath: "/work/alpha",
      onSelect: () => {},
    });
    wsPicker.trigger.click();
    const wsSearchBefore = document.body.querySelector<HTMLInputElement>(
      ".aui-workspace-picker__popover .aui-picker-search",
    )!;
    expect(wsSearchBefore).not.toBeNull();
    wsSearchBefore.focus();
    wsSearchBefore.value = "bet";
    wsSearchBefore.dispatchEvent(new Event("input"));

    wsPicker.update({
      items: [
        { id: "w1", path: "/work/alpha" },
        { id: "w2", path: "/work/beta" },
        { id: "w3", path: "/work/beta-2" },
      ],
      selectedPath: "/work/alpha",
    });
    const wsSearchAfter = document.body.querySelector<HTMLInputElement>(
      ".aui-workspace-picker__popover .aui-picker-search",
    )!;
    expect(wsSearchAfter).toBe(wsSearchBefore);
    expect(document.activeElement).toBe(wsSearchBefore);
    wsPicker.destroy();
    wsHost.remove();

    // ModelPicker catalog update while search input is focused reuses search input & keeps focus
    const makeModelOptions = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        id: `openai/gpt-${i}`,
        name: `GPT ${i}`,
      }));
    const modelHost = document.body.appendChild(document.createElement("div"));
    const mp = mountModelPicker(document, undefined, async () => true);
    modelHost.appendChild(mp.element);
    mp.update(
      [
        {
          label: "Model",
          value: "openai/gpt-0",
          isModel: true,
          config: {
            id: "model",
            name: "Model",
            type: "select",
            currentValue: "openai/gpt-0",
            options: makeModelOptions(12),
          },
        },
      ],
      false,
    );
    mp.element.querySelector("button")!.click();
    mp.element
      .querySelector<HTMLButtonElement>('button[data-field="model"]')!
      .click();
    const mpSearchBefore =
      mp.element.querySelector<HTMLInputElement>(".aui-picker-search")!;
    expect(mpSearchBefore).not.toBeNull();
    mpSearchBefore.focus();
    mpSearchBefore.value = "gpt-1";
    mpSearchBefore.dispatchEvent(new Event("input"));

    mp.update(
      [
        {
          label: "Model",
          value: "openai/gpt-0",
          isModel: true,
          config: {
            id: "model",
            name: "Model",
            type: "select",
            currentValue: "openai/gpt-0",
            options: makeModelOptions(14),
          },
        },
      ],
      false,
    );
    const mpSearchAfter =
      mp.element.querySelector<HTMLInputElement>(".aui-picker-search")!;
    expect(mpSearchAfter).toBe(mpSearchBefore);
    expect(document.activeElement).toBe(mpSearchBefore);
    mp.destroy();
    modelHost.remove();
  });

  it("keeps the shadow-hosted model search and its selection on catalog refresh", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const shadow = host.attachShadow({ mode: "open" });
    const picker = mountModelPicker(document, undefined, async () => true);
    shadow.append(picker.element);
    const refresh = (count: number) =>
      picker.update(
        [
          {
            label: "Model",
            value: "m0",
            isModel: true,
            config: {
              id: "model",
              type: "select",
              name: "Model",
              currentValue: "m0",
              options: Array.from({ length: count }, (_, i) => ({
                id: "m" + i,
                name: "Model " + i,
              })),
            },
          },
        ],
        false,
      );
    try {
      refresh(12);
      picker.element.querySelector("button")!.click();
      picker.element
        .querySelector<HTMLButtonElement>('[data-field="model"]')!
        .click();
      const search =
        picker.element.querySelector<HTMLInputElement>(".aui-picker-search")!;
      search.focus();
      search.value = "model";
      search.dispatchEvent(new Event("input"));
      search.setSelectionRange(1, 4);
      refresh(14);
      expect(shadow.activeElement).toBe(search);
      expect([search.selectionStart, search.selectionEnd]).toEqual([1, 4]);
    } finally {
      picker.destroy();
      host.remove();
    }
  });

  it("lazily requests models on open when unpopulated and reconciles fetched models into the open picker in place", async () => {
    const modelHost = document.body.appendChild(document.createElement("div"));
    let resolveLoad!: () => void;
    let loadCalls = 0;
    const mp = mountModelPicker(document, undefined, async () => true, {
      onOpen: () => {
        loadCalls += 1;
        return new Promise<void>((r) => {
          resolveLoad = r;
        });
      },
    });
    modelHost.appendChild(mp.element);
    mp.update(
      [
        {
          label: "Model",
          value: "",
          isModel: true,
          config: {
            id: "model",
            name: "Model",
            type: "select",
            currentValue: "",
            options: [{ id: "", name: "Default model" }],
          },
        },
      ],
      false,
    );

    mp.element.querySelector("button")!.click();
    expect(loadCalls).toBe(1);
    expect(
      mp.element.querySelector('[data-loading-models="true"]')?.textContent,
    ).toBe("Loading models…");

    // Enter < Model sub-pane while probe is still in-flight -> single in-flight request is reused
    mp.element
      .querySelector<HTMLButtonElement>('button[data-field="model"]')!
      .click();
    expect(loadCalls).toBe(1);
    expect(
      mp.element.querySelector('[data-loading-models="true"]')?.textContent,
    ).toBe("Loading models…");

    // Deliver probed models while < Model sub-pane is open
    mp.update(
      [
        {
          label: "Model",
          value: "gpt-5.4",
          isModel: true,
          config: {
            id: "model",
            name: "Model",
            type: "select",
            currentValue: "gpt-5.4",
            options: [
              { id: "gpt-5.4", name: "GPT-5.4" },
              { id: "o3", name: "o3" },
            ],
          },
        },
      ],
      false,
    );
    resolveLoad();
    await Promise.resolve();

    expect(mp.element.querySelector('[data-loading-models="true"]')).toBeNull();
    const opts = Array.from(
      mp.element.querySelectorAll<HTMLButtonElement>('[role="option"]'),
    ).map((el) => el.dataset["value"]);
    expect(opts).toEqual(["gpt-5.4", "o3"]);
    mp.destroy();
    modelHost.remove();
  });

  it("shortens custom model IDs while waiting for catalog options", () => {
    const mp = mountModelPicker(document, undefined, async () => true);
    for (const value of ['["provider","custom"]', "provider/custom"]) {
      mp.update(
        [
          {
            label: "Model",
            value,
            isModel: true,
            config: {
              id: "model",
              name: "Model",
              type: "select",
              currentValue: value,
              options: [],
            },
          },
        ],
        false,
      );
      expect(mp.element.querySelector("button span")?.textContent).toBe(
        "custom",
      );
    }
    mp.destroy();
  });

  it("omits provider prefixes from model labels across trigger, root row, and options while keeping provider group headings and search", () => {
    const modelHost = document.body.appendChild(document.createElement("div"));
    const mp = mountModelPicker(document, undefined, async () => true);
    modelHost.appendChild(mp.element);
    mp.update(
      [
        {
          label: "Model",
          value: "opencode/muse-ember-1.1-free",
          isModel: true,
          config: {
            id: "model",
            name: "Model",
            category: "model",
            type: "select",
            currentValue: "opencode/muse-ember-1.1-free",
            options: [
              { id: "together/x", name: "Together AI / Llama 3" },
              { id: "proxy/x", name: "Unrelated API / Free" },
              { id: "source/x", name: "Source API / Free", group: "source" },
              { id: "hub/x", name: "Hub API / Model" },
              { id: "hub/y", name: "Other / Model" },
              {
                id: "opencode/muse-ember-1.1-free",
                name: "OpenCode API / Muse Ember 1.1 Free",
              },
              {
                id: "opencode/big-pickle",
                name: "OpenCode API / Big Pickle",
              },
              {
                id: '["opencode-go","longcat-2.5"]',
                name: "LongCat-2.5",
                group: "opencode-go",
              },
              {
                id: "openai/gpt-5.4",
                name: "OpenAI / GPT-5.4",
              },
              {
                id: "anthropic/claude-sonnet-4.5",
                name: "Anthropic / Claude Sonnet 4.5",
              },
            ],
          },
        },
        {
          label: "Effort",
          value: "xhigh",
          isModel: false,
          config: {
            id: "effort",
            name: "Effort",
            category: "thought_level",
            type: "select",
            currentValue: "xhigh",
            options: [{ id: "xhigh", name: "Xhigh" }],
          },
        },
      ],
      false,
    );

    const trigger = mp.element.querySelector<HTMLButtonElement>("button")!;
    expect(trigger.querySelector("span")?.textContent).toBe(
      "Muse Ember 1.1 Free",
    );
    expect(trigger.querySelector("small")?.textContent).toBe("Xhigh");
    expect(trigger.textContent).not.toContain("OpenCode API");

    // Root menu row shows only model name
    trigger.click();
    const modelFieldBtn = mp.element.querySelector<HTMLButtonElement>(
      'button[data-field="model"]',
    )!;
    expect(modelFieldBtn.querySelector(".aui-picker-value")?.textContent).toBe(
      "Muse Ember 1.1 Free",
    );

    // Model list displays providers solely as group headings, and option rows without provider prefix
    modelFieldBtn.click();
    const headings = Array.from(
      mp.element.querySelectorAll<HTMLElement>(
        '.aui-picker-choices [role="group"] > .aui-picker-provider',
      ),
    ).map((el) => el.textContent);
    expect(headings).toEqual([
      "Together AI",
      "proxy",
      "source",
      "hub",
      "OpenCode API",
      "opencode-go",
      "OpenAI",
      "Anthropic",
    ]);

    const optionNames = Array.from(
      mp.element.querySelectorAll<HTMLElement>(
        '.aui-picker-choices [role="option"] .aui-picker-name',
      ),
    ).map((el) => el.textContent);
    expect(optionNames).toEqual([
      "Llama 3",
      "Unrelated API / Free",
      "Source API / Free",
      "Hub API / Model",
      "Other / Model",
      "Muse Ember 1.1 Free",
      "Big Pickle",
      "LongCat-2.5",
      "GPT-5.4",
      "Claude Sonnet 4.5",
    ]);

    // Searching by provider name still matches its models
    const search =
      mp.element.querySelector<HTMLInputElement>(".aui-picker-search")!;
    search.value = "OpenCode API";
    search.dispatchEvent(new Event("input"));
    const filteredNames = Array.from(
      mp.element.querySelectorAll<HTMLElement>(
        '.aui-picker-choices [role="option"] .aui-picker-name',
      ),
    ).map((el) => el.textContent);
    expect(filteredNames).toEqual(["Muse Ember 1.1 Free", "Big Pickle"]);

    mp.destroy();
    modelHost.remove();
  });

  it("keeps indeterminate StateDot and icon spinners rotating across prefers-reduced-motion while slowing rotation and dropping dual-arc breathing", () => {
    const toolBlocksCss = readFileSync(
      resolve(
        import.meta.dirname,
        "../../packages/cli/registry/targets/web-dom/styles/tool-blocks.css",
      ),
      "utf8",
    );
    const controlsCss = readFileSync(
      resolve(
        import.meta.dirname,
        "../../packages/cli/registry/targets/web-dom/styles/controls.css",
      ),
      "utf8",
    );

    // Base rotor rotation must NOT be gated inside prefers-reduced-motion: no-preference
    const noPrefIndex = toolBlocksCss.indexOf(
      "@media (prefers-reduced-motion: no-preference)",
    );
    const rotorAnimIndex = toolBlocksCss.indexOf("aui-state-dot-rotate");
    expect(noPrefIndex).toBeGreaterThan(-1);
    expect(rotorAnimIndex).toBeGreaterThan(-1);
    expect(rotorAnimIndex).toBeLessThan(noPrefIndex);
    expect(toolBlocksCss).toMatch(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?--aui-state-dot-duration:\s*3s;/,
    );
    expect(toolBlocksCss.slice(noPrefIndex)).toContain(
      "aui-state-dot-breathe-left",
    );
    expect(toolBlocksCss.slice(noPrefIndex)).toContain(
      "aui-state-dot-breathe-right",
    );

    // Inline icon spinner slows to 2400ms under prefers-reduced-motion: reduce instead of freezing
    expect(controlsCss).toMatch(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.aui-icon--spinner\s*\{[\s\S]*?animation-duration:\s*2400ms;/,
    );
    expect(controlsCss).not.toMatch(
      /\.aui-icon--spinner\s*\{[\s\S]*?animation:\s*none;/,
    );

    // Phase alignment spans the 3000ms LCM period (shared by 1.5s and 3s cycles) and stays stable across ongoing ticks
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(2_250);
    try {
      const dot = createStateDot({ state: "running" });
      expect(dot.element.style.getPropertyValue("--aui-state-dot-phase")).toBe(
        "-2250ms",
      );
      nowSpy.mockReturnValue(2_800);
      dot.update("starting");
      expect(dot.element.style.getPropertyValue("--aui-state-dot-phase")).toBe(
        "-2250ms",
      );
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("allocates zero spinner child elements for static StateDots, mounts the 6-element spinner lazily on ongoing states, and skips redundant attribute writes (#33)", () => {
    const dots = Array.from({ length: 400 }, () =>
      createStateDot({ state: "completed" }),
    );
    const totalStaticChildren = dots.reduce(
      (sum, d) => sum + d.element.querySelectorAll("*").length,
      0,
    );
    expect(totalStaticChildren).toBe(0);

    const sample = dots[0]!;
    let attrMutations = 0;
    const obs = new MutationObserver((records) => {
      attrMutations += records.length;
    });
    obs.observe(sample.element, { attributes: true });
    sample.update("completed");
    sample.update("completed", false);
    obs.disconnect();
    expect(attrMutations).toBe(0);

    // Lazily allocates 6-element spinner subtree on first ongoing state
    sample.update("running");
    expect(sample.element.dataset["ongoing"]).toBe("true");
    expect(sample.element.querySelectorAll("*")).toHaveLength(6);

    // Transitioning back to static state removes data-ongoing without redundant re-mounts
    sample.update("completed");
    expect(sample.element.dataset["ongoing"]).toBeUndefined();
    expect(sample.element.dataset["state"]).toBe("completed");
  });

  it("revalidates async delete confirmations, isolates concurrent native CLI imports, prevents native key collisions with DOM reuse, and filters workspaces in O(n) without Array#find (#08, #28)", async () => {
    // 1. #08 & #28: SessionOrganizer async delete guard, open row menu invalidation, concurrent import op tokens, and collision-free native row reconciliation
    const host = document.body.appendChild(document.createElement("div"));
    const identityHost = host.appendChild(document.createElement("div"));
    const treeHost = host.appendChild(document.createElement("div"));

    let resolveDeleteConfirm!: (ok: boolean) => void;
    const deletedIds: string[] = [];
    const importResolvers: Array<() => void> = [];
    const importedPairs: Array<[string, string]> = [];

    const baseNativeRows = [
      {
        agentId: "a:b",
        agentLabel: "Agent A:B",
        nativeSessionId: "c",
        title: "First native",
      },
      {
        agentId: "a",
        agentLabel: "Agent A",
        nativeSessionId: "b:c",
        title: "Collision candidate",
      },
      {
        agentId: "a",
        agentLabel: "Agent A",
        nativeSessionId: "d",
        title: "Third native",
      },
    ];

    const organizer = mountSessionOrganizer({
      layout: "tree",
      treeHost,
      overlayParent: host,
      identityHost,
      initialData: {
        activeId: "s-del",
        filterKey: "f1",
        rows: [{ id: "s-del", title: "Deletable chat", updatedAt: 200 }],
        groups: [
          {
            key: "/work/repo",
            label: "repo",
            fullPath: "/work/repo",
            rows: [{ id: "s-del", title: "Deletable chat", updatedAt: 200 }],
          },
        ],
        nativeRows: baseNativeRows,
      },
      confirmDelete: () =>
        new Promise<boolean>((r) => {
          resolveDeleteConfirm = r;
        }),
      onSelect() {},
      onDelete: (id) => {
        deletedIds.push(id);
      },
      onImportNative: async (row) => {
        importedPairs.push([row.agentId, row.nativeSessionId]);
        await new Promise<void>((r) => {
          importResolvers.push(r);
        });
      },
    });

    try {
      // Open row More menu, then revoke deletable capability -> stale open menu closes immediately
      treeHost
        .querySelector<HTMLButtonElement>(
          '[data-session-id="s-del"] [data-row-action="more"]',
        )!
        .click();
      expect(
        document.querySelector('.aui-menu__item[data-menu-id="delete"]'),
      ).not.toBeNull();
      organizer.update({
        activeId: "s-del",
        filterKey: "f1",
        rows: [
          {
            id: "s-del",
            title: "Locked chat",
            updatedAt: 210,
            deletable: false,
          },
        ],
        groups: [
          {
            key: "/work/repo",
            label: "repo",
            fullPath: "/work/repo",
            rows: [
              {
                id: "s-del",
                title: "Locked chat",
                updatedAt: 210,
                deletable: false,
              },
            ],
          },
        ],
        nativeRows: baseNativeRows,
      });
      expect(
        document.querySelector('.aui-menu__item[data-menu-id="delete"]'),
      ).toBeNull();

      // Restore deletable: true, trigger delete, then update row to deletable: false while awaiting confirmation -> onDelete MUST NOT fire
      organizer.update({
        activeId: "s-del",
        filterKey: "f1",
        rows: [{ id: "s-del", title: "Deletable chat", updatedAt: 220 }],
        groups: [
          {
            key: "/work/repo",
            label: "repo",
            fullPath: "/work/repo",
            rows: [{ id: "s-del", title: "Deletable chat", updatedAt: 220 }],
          },
        ],
        nativeRows: baseNativeRows,
      });
      treeHost
        .querySelector<HTMLButtonElement>(
          '[data-session-id="s-del"] [data-row-action="more"]',
        )!
        .click();
      document
        .querySelector<HTMLButtonElement>(
          '.aui-menu__item[data-menu-id="delete"]',
        )!
        .click();
      await Promise.resolve();
      organizer.update({
        activeId: "s-del",
        filterKey: "f1",
        rows: [
          {
            id: "s-del",
            title: "Now locked",
            updatedAt: 230,
            deletable: false,
          },
        ],
        groups: [
          {
            key: "/work/repo",
            label: "repo",
            fullPath: "/work/repo",
            rows: [
              {
                id: "s-del",
                title: "Now locked",
                updatedAt: 230,
                deletable: false,
              },
            ],
          },
        ],
        nativeRows: baseNativeRows,
      });
      resolveDeleteConfirm(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(deletedIds).toEqual([]);

      // Open History dialog and inspect native CLI sessions (#28 collision safety & DOM reconciliation + #08 concurrent import isolation)
      organizer.open();
      const nativeDetails = organizer.dialog
        .querySelector(".aui-organizer__import-list")!
        .closest("details")!;
      nativeDetails.open = true;
      nativeDetails.dispatchEvent(new Event("toggle"));

      const nativeRowElsBefore = Array.from(
        organizer.dialog.querySelectorAll<HTMLElement>(
          ".aui-organizer__row--native",
        ),
      );
      // Both ("a:b", "c") and ("a", "b:c") plus ("a", "d") render distinctly with length-prefixed keys
      expect(nativeRowElsBefore).toHaveLength(3);
      expect(nativeRowElsBefore[0]?.dataset["nativeKey"]).not.toBe(
        nativeRowElsBefore[1]?.dataset["nativeKey"],
      );

      // Updating 3rd native row title reuses unchanged 1st and 2nd native row DOM elements in place
      organizer.update({
        activeId: "s-del",
        filterKey: "f1",
        rows: [
          {
            id: "s-del",
            title: "Now locked",
            updatedAt: 230,
            deletable: false,
          },
        ],
        nativeRows: [
          baseNativeRows[0]!,
          baseNativeRows[1]!,
          {
            ...baseNativeRows[2]!,
            title: "Third native updated",
          },
        ],
      });
      const nativeRowElsAfter = Array.from(
        organizer.dialog.querySelectorAll<HTMLElement>(
          ".aui-organizer__row--native",
        ),
      );
      expect(nativeRowElsAfter[0]).toBe(nativeRowElsBefore[0]);
      expect(nativeRowElsAfter[1]).toBe(nativeRowElsBefore[1]);

      // Start import 1 on row 0, change filterKey (f1 -> f2), and start import 2 on row 1 before import 1 settles:
      // resolving stale import 1 must NOT close the dialog or clear import 2's busy state!
      nativeRowElsAfter[0]!.querySelector("button")!.click();
      expect(importedPairs).toEqual([["a:b", "c"]]);
      organizer.update({
        activeId: "s-del",
        filterKey: "f2",
        rows: [
          {
            id: "s-del",
            title: "Now locked",
            updatedAt: 230,
            deletable: false,
          },
        ],
        nativeRows: [
          baseNativeRows[0]!,
          baseNativeRows[1]!,
          {
            ...baseNativeRows[2]!,
            title: "Third native updated",
          },
        ],
      });
      const row1AfterFilter = organizer.dialog.querySelectorAll<HTMLElement>(
        ".aui-organizer__row--native",
      )[1]!;
      row1AfterFilter.querySelector("button")!.click();
      expect(importedPairs).toEqual([
        ["a:b", "c"],
        ["a", "b:c"],
      ]);
      importResolvers[0]!();
      await Promise.resolve();
      await Promise.resolve();
      expect(organizer.getState().dialogOpen).toBe(true);
      expect(row1AfterFilter.querySelector("button")!.disabled).toBe(true);

      // Resolving active import 2 closes the dialog cleanly
      importResolvers[1]!();
      await Promise.resolve();
      await Promise.resolve();
      expect(organizer.getState().dialogOpen).toBe(false);
    } finally {
      organizer.destroy();
      host.remove();
    }

    // 2. #28: WorkspacePicker filters items in O(n) with zero wsItems.find scans
    const wsHost = document.body.appendChild(document.createElement("div"));
    const wsItems = Array.from({ length: 30 }, (_, i) => ({
      id: `ws-${i}`,
      path: `/work/org-${i % 3}/repo-${i}`,
    }));
    const findSpy = vi.spyOn(wsItems, "find");
    const wsPicker = mountWorkspacePicker({
      container: wsHost,
      items: wsItems,
      selectedPath: wsItems[0]!.path,
      onSelect() {},
    });
    try {
      wsPicker.trigger.click();
      const searchInput = document.body.querySelector<HTMLInputElement>(
        ".aui-workspace-picker__popover .aui-picker-search",
      )!;
      findSpy.mockClear();
      searchInput.value = "repo-2";
      searchInput.dispatchEvent(new Event("input"));
      expect(findSpy).not.toHaveBeenCalled();
      expect(
        document.body.querySelectorAll(
          ".aui-workspace-picker__popover .aui-workspace-picker__option",
        ).length,
      ).toBeGreaterThan(0);
    } finally {
      findSpy.mockRestore();
      wsPicker.destroy();
      wsHost.remove();
    }
  });

  it("edits the full path from the current segment, separators, empty space and the icon", async () => {
    const calls: string[] = [];
    const picker = mountDirectoryPicker({
      labels: { editPathHint: "修改路径" },
      listDirectory: async ({ path = "/home/dev" }) => {
        calls.push(path);
        return {
          currentPath: path,
          breadcrumbs: [
            { label: "/", path: "/" },
            { label: "home", path: "/home" },
            { label: path.slice(6), path },
          ],
          entries: [],
        };
      },
      onPick() {},
    });
    const part = (name: string) =>
      picker.dialog.querySelector<HTMLElement>(
        ".aui-directory-picker__" + name,
      )!;
    try {
      picker.open();
      await Promise.resolve();
      const current = part('crumb[aria-current="location"]');
      const icon = part("path-edit");
      expect(icon.textContent).toBe("");
      expect(icon.getAttribute("aria-label")).toBe("修改路径");
      expect(icon.title).toBe("修改路径");
      expect(icon.querySelector("svg")).not.toBeNull();
      expect(part("crumb-sep").textContent).toBe(">");
      const input = part("path-form").querySelector("input")!;
      for (const target of [
        current,
        part("crumb-sep"),
        part("breadcrumbs"),
        part("pathbar"),
        icon,
      ]) {
        target.click();
        expect(document.activeElement).toBe(input);
        expect(input.value).toBe("/home/dev");
        expect([input.selectionStart, input.selectionEnd]).toEqual([0, 9]);
        input.value = "/home/next";
        input.click();
        expect(input.value).toBe("/home/next");
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
        expect(document.activeElement).toBe(
          target === current ? current : icon,
        );
        expect(picker.isOpen).toBe(true);
      }
      expect(calls).toEqual(["/home/dev"]);
      current.click();
      input.value = "/home/next";
      input.form!.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
      expect(calls).toEqual(["/home/dev", "/home/next"]);
      expect(part('crumb[aria-current="location"]').textContent).toBe("next");
      expect(part("path-form").hidden).toBe(true);
    } finally {
      picker.destroy();
    }
  });

  it("navigates once for double-clicks and restores focus on child, parent and breadcrumb navigation", async () => {
    const calls: string[] = [];
    let resume!: () => void;
    const picker = mountDirectoryPicker({
      listDirectory: async ({ path = "/work" }) => {
        calls.push(path);
        if (calls.length === 2)
          await new Promise<void>((resolve) => {
            resume = resolve;
          });
        return {
          currentPath: path,
          breadcrumbs: [
            { label: "work", path: "/work" },
            ...(path === "/work" ? [] : [{ label: "b", path }]),
          ],
          parentPath: path === "/work" ? "/" : "/work",
          entries: ["a", "b"].map((name) => ({
            name,
            path: path + "/" + name,
          })),
        };
      },
      onPick() {},
    });
    const find = (path: string) =>
      picker.dialog.querySelector<HTMLButtonElement>(
        '[data-dir-path="' + path + '"]',
      )!;
    const pointer = (detail = 1) =>
      new MouseEvent("click", {
        detail,
        clientX: 180,
        clientY: 100,
        bubbles: true,
      });
    try {
      picker.open("/work");
      await Promise.resolve();
      find("/work/b").dispatchEvent(pointer());
      expect(
        picker.dialog
          .querySelector(".aui-directory-picker__list")
          ?.getAttribute("aria-busy"),
      ).toBe("true");
      expect(find("/work/a").hasAttribute("aria-disabled")).toBe(false);
      picker.dialog
        .querySelector<HTMLElement>(".aui-directory-picker__pathbar")!
        .click();
      expect(
        picker.dialog.querySelector<HTMLFormElement>(
          ".aui-directory-picker__path-form",
        )!.hidden,
      ).toBe(true);
      find("/work/a").click();
      find("/work/b").click();
      expect(calls).toEqual(["/work", "/work/b"]);
      resume();
      await Promise.resolve();
      await Promise.resolve();
      expect(document.activeElement).toBe(find("/work/b/a"));
      find("/work/b/b").dispatchEvent(pointer(2));
      find("/work/b/a").dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowRight",
          repeat: true,
          bubbles: true,
        }),
      );
      expect(calls).toHaveLength(2);
      find("/work/b/a").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }),
      );
      await Promise.resolve();
      expect(document.activeElement).toBe(find("/work/b"));
      find("/work/b").dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
      await Promise.resolve();
      const crumb = picker.dialog.querySelector<HTMLButtonElement>(
        ".aui-directory-picker__crumb",
      )!;
      crumb.focus();
      crumb.click();
      await Promise.resolve();
      expect(document.activeElement).toBe(find("/work/b"));
      expect(calls).toEqual(["/work", "/work/b", "/work", "/work/b", "/work"]);
      find("/work/b").dispatchEvent(pointer());
      await Promise.resolve();
      find("/work/b/b").dispatchEvent(pointer());
      expect(calls.slice(-2)).toEqual(["/work/b", "/work/b/b"]);
    } finally {
      picker.destroy();
    }
  });

  it("fences stale directory-picker requests across reopen/navigation and immediately enables Open after creating a folder (#09)", async () => {
    const pendingLists = new Map<
      string,
      (res: {
        currentPath: string;
        parentPath?: string;
        breadcrumbs: Array<{ label: string; path: string }>;
        entries: Array<{ name: string; path: string }>;
      }) => void
    >();
    const pickedPaths: string[] = [];

    const picker = mountDirectoryPicker({
      listDirectory: ({ path: reqPath }) =>
        new Promise((resolve) => {
          const key = reqPath ?? "/work/initial";
          pendingLists.set(key, resolve);
        }),
      createDirectory: async ({ parentPath, name }) => ({
        path: `${parentPath}/${name}`,
        name,
      }),
      onPick: (picked) => {
        pickedPaths.push(picked);
      },
    });

    try {
      picker.open("/work/first");
      const openBtn = picker.dialog.querySelector<HTMLButtonElement>(
        ".aui-directory-picker__footer .aui-btn--primary",
      )!;
      // Open is disabled while initial listing is in-flight
      expect(openBtn.disabled).toBe(true);

      pendingLists.get("/work/first")!({
        currentPath: "/work/first",
        parentPath: "/work",
        breadcrumbs: [
          { label: "work", path: "/work" },
          { label: "first", path: "/work/first" },
        ],
        entries: [{ name: "sub-a", path: "/work/first/sub-a" }],
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(openBtn.disabled).toBe(false);
      expect(
        picker.dialog.querySelectorAll(
          '.aui-directory-picker__entry:not([data-is-parent="true"])',
        ),
      ).toHaveLength(1);

      // Close and reopen on /work/second -> stale /work/first rows clear immediately and Open disables until /work/second resolves
      picker.close();
      picker.open("/work/second");
      expect(openBtn.disabled).toBe(true);
      expect(
        picker.dialog.querySelectorAll(
          '.aui-directory-picker__entry:not([data-is-parent="true"])',
        ),
      ).toHaveLength(0);

      // Navigate via breadcrumb / path form to /work/third before /work/second resolves -> late /work/second resolution is ignored
      const pathForm = picker.dialog.querySelector<HTMLFormElement>(
        ".aui-directory-picker__path-form",
      )!;
      const pathInput = pathForm.querySelector<HTMLInputElement>("input")!;
      pathInput.value = "/work/third";
      pathForm.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );

      pendingLists.get("/work/second")!({
        currentPath: "/work/second",
        parentPath: "/work",
        breadcrumbs: [{ label: "second", path: "/work/second" }],
        entries: [{ name: "stale-dir", path: "/work/second/stale-dir" }],
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(
        picker.dialog.querySelector(
          '.aui-directory-picker__entry:not([data-is-parent="true"])',
        ),
      ).toBeNull();
      expect(openBtn.disabled).toBe(true);

      // Resolve /work/third -> entries appear and Open enables
      pendingLists.get("/work/third")!({
        currentPath: "/work/third",
        parentPath: "/work",
        breadcrumbs: [{ label: "third", path: "/work/third" }],
        entries: [{ name: "fresh-dir", path: "/work/third/fresh-dir" }],
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(openBtn.disabled).toBe(false);
      expect(
        picker.dialog.querySelector(
          '.aui-directory-picker__entry:not([data-is-parent="true"])',
        )?.textContent,
      ).toContain("fresh-dir");

      expect(document.activeElement?.getAttribute("data-dir-path")).toBe(
        "/work/third/fresh-dir",
      );
      // Create folder via inline New folder -> even a hidden folder becomes the displayed directory
      const newFolderBtn = Array.from(
        picker.dialog.querySelectorAll<HTMLButtonElement>(
          ".aui-directory-picker__footer button",
        ),
      ).find((b) => b.textContent?.includes("New folder"))!;
      newFolderBtn.click();
      const newFolderForm = picker.dialog.querySelector<HTMLFormElement>(
        ".aui-directory-picker__new-form",
      )!;
      const createInput =
        newFolderForm.querySelector<HTMLInputElement>("input")!;
      createInput.value = ".config";
      pendingLists.delete("/work/third");
      newFolderForm.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
      await Promise.resolve();
      pendingLists.get("/work/third/.config")!({
        currentPath: "/work/third/.config",
        parentPath: "/work/third",
        breadcrumbs: [{ label: ".config", path: "/work/third/.config" }],
        entries: [],
      });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(document.activeElement?.getAttribute("data-is-parent")).toBe(
        "true",
      );
      expect(
        picker.dialog.querySelector('[aria-current="location"]')?.textContent,
      ).toBe(".config");
      expect(openBtn.disabled).toBe(false);
      openBtn.click();
      await Promise.resolve();
      expect(pickedPaths).toEqual(["/work/third/.config"]);
    } finally {
      picker.destroy();
    }
  });

  it("supports shadow-hosted session-organizer keyboard and search interactions", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const shadow = host.attachShadow({ mode: "open" });
    const treeHost = shadow.appendChild(document.createElement("div"));
    const identityHost = shadow.appendChild(document.createElement("div"));
    const organizer = mountSessionOrganizer({
      layout: "tree",
      treeHost,
      identityHost,
      hideTrigger: true,
      onSelect() {},
      onSearchChange() {},
      initialData: {
        activeId: "s-1",
        rows: [],
        groups: [
          {
            key: "/work/a",
            label: "a",
            fullPath: "/work/a",
            rows: [
              { id: "s-1", title: "First" },
              { id: "s-2", title: "Second" },
            ],
          },
        ],
      },
    });

    try {
      // Organizer dialog stayed inside shadow root even without explicit overlayParent
      expect(shadow.querySelector("dialog.aui-organizer")).not.toBeNull();

      // Tree search stays expanded when clicking inside treeHeader inside shadow root, and update() preserves focused input
      const searchToggle = treeHost.querySelector<HTMLButtonElement>(
        '[data-tree-action="search"]',
      )!;
      searchToggle.click();
      const searchInput = treeHost.querySelector<HTMLInputElement>(
        ".aui-organizer-tree__search",
      )!;
      searchInput.focus();
      searchInput.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, composed: true }),
      );
      expect(
        treeHost
          .querySelector(".aui-organizer-tree__header")
          ?.getAttribute("data-search-open"),
      ).toBe("true");
      searchInput.value = "draft";
      organizer.update({
        activeId: "s-1",
        rows: [],
        searchQuery: "",
        groups: [
          {
            key: "/work/a",
            label: "a",
            fullPath: "/work/a",
            rows: [
              { id: "s-1", title: "First" },
              { id: "s-2", title: "Second" },
            ],
          },
        ],
      });
      expect(searchInput.value).toBe("draft");

      // ArrowDown / ArrowLeft traverse and collapse groups inside shadow root
      const groupToggle = treeHost.querySelector<HTMLButtonElement>(
        ".aui-organizer__group-toggle",
      )!;
      groupToggle.focus();
      expect(shadow.activeElement).toBe(groupToggle);
      groupToggle.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          bubbles: true,
          composed: true,
        }),
      );
      expect(
        (shadow.activeElement as HTMLElement | null)?.classList.contains(
          "aui-organizer__row-select",
        ),
      ).toBe(true);

      groupToggle.focus();
      groupToggle.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowLeft",
          bubbles: true,
          composed: true,
        }),
      );
      expect(groupToggle.getAttribute("aria-expanded")).toBe("false");
    } finally {
      organizer.destroy();
      host.remove();
    }
  });

  it("recovers focus to the primary pane when collapsing a focused sidebar inside a shadow root", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const shadow = host.attachShadow({ mode: "open" });
    const shellHost = shadow.appendChild(document.createElement("div"));
    const shell = mountWorkbenchShell({
      container: shellHost,
      initialWidthPx: 1280,
    });
    const sideBtn = shell.sidebarBodyHost.appendChild(
      document.createElement("button"),
    );
    const primaryBtn = shell.primaryHost.appendChild(
      document.createElement("button"),
    );
    try {
      sideBtn.focus();
      expect(shadow.activeElement).toBe(sideBtn);
      shell.setSidebarOpen(false);
      expect(shadow.activeElement).toBe(primaryBtn);
    } finally {
      shell.destroy();
      host.remove();
    }
  });

  it("re-parents delayed workspace-picker, directory-picker, and settings-dialog overlays into a shadow root on open", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const shadow = host.attachShadow({ mode: "open" });
    const shadowSlot = shadow.appendChild(document.createElement("div"));
    const opener = shadowSlot.appendChild(document.createElement("button"));

    const detachedPicker = mountWorkspacePicker({
      items: [
        { id: "1", path: "/work/a" },
        { id: "2", path: "/work/b" },
      ],
      selectedPath: "/work/a",
      onSelect() {},
    });
    const dirPicker = mountDirectoryPicker({
      listDirectory: async () => ({
        currentPath: "/work",
        breadcrumbs: [{ label: "work", path: "/work" }],
        entries: [],
      }),
      onPick() {},
    });
    const settings = mountSettingsDialog({
      onChangeScope() {},
      onChangeGeneral() {},
    });

    try {
      expect(
        document.body.querySelector(".aui-workspace-picker__popover"),
      ).not.toBeNull();
      shadowSlot.appendChild(detachedPicker.element);
      detachedPicker.trigger.click();
      expect(
        shadow.querySelector(".aui-workspace-picker__popover"),
      ).not.toBeNull();
      expect(
        document.body.querySelector(".aui-workspace-picker__popover"),
      ).toBeNull();
      detachedPicker.close();

      dirPicker.open("/work", opener);
      expect(shadow.contains(dirPicker.dialog)).toBe(true);
      dirPicker.close();

      settings.open("general", opener);
      expect(shadow.contains(settings.dialog)).toBe(true);
      settings.close();
    } finally {
      detachedPicker.destroy();
      dirPicker.destroy();
      settings.destroy();
      host.remove();
    }
  });
});
