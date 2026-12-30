import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSearchQueryScheduler,
  filterSearchPanelItems,
  fuzzyMatchText,
  stepSearchPanelIndex,
} from "../../packages/core/src/search-panel.js";
import { mountSearchPanel } from "../../packages/cli/registry/targets/web-dom/ui/search-panel.js";
import { enhanceSearchPanel } from "../../packages/cli/registry/targets/web-dom/ui/search-dialog.js";

describe("web-dom search-panel & search-dialog recipes", () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it("ranks exact, prefix, basename, alias, and fuzzy subsequence matches while rejecting scattered path noise", () => {
    const fuzzy = fuzzyMatchText("atlk", "docs/Auto Link");
    expect(fuzzy).not.toBeNull();
    const highlighted = fuzzy!.ranges
      .map((r) => "docs/Auto Link".slice(r.start, r.end))
      .join("");
    expect(highlighted.toLowerCase()).toBe("atlk");

    // Scattered low-density noise across long unrelated paths must not masquerade as a match
    expect(
      fuzzyMatchText("googl", ".agents/config/cognexus/config.toml"),
    ).toBeNull();

    const items = [
      {
        id: "docs/Architecture.md",
        label: "docs/Architecture",
        aliases: ["Boundary Contracts"],
      },
      {
        id: "docs/Auto Link.md",
        label: "docs/Auto Link",
        aliases: ["Virtual Link", "自动补链"],
      },
      {
        id: ".agents/config/cognexus/config.toml",
        label: ".agents/config/cognexus/config.toml",
      },
    ];

    const byBasename = filterSearchPanelItems(items, "auto");
    expect(byBasename[0]?.item.id).toBe("docs/Auto Link.md");

    const byAlias = filterSearchPanelItems(items, "自动补链");
    expect(byAlias[0]?.item.id).toBe("docs/Auto Link.md");
    expect(byAlias[0]?.matchedAlias).toBe("自动补链");

    expect(stepSearchPanelIndex(0, 3, -1)).toBe(2);
    expect(stepSearchPanelIndex(2, 3, 1)).toBe(0);
    expect(stepSearchPanelIndex(-1, 0, 1)).toBe(-1);
  });

  it("debounces and enforces single in-flight execution in createSearchQueryScheduler", async () => {
    vi.useFakeTimers();
    const dispatched: Array<{ query: string; id: number }> = [];
    const onClear = vi.fn();
    const scheduler = createSearchQueryScheduler({
      debounceMs: 120,
      execute(query, id) {
        dispatched.push({ query, id });
      },
      onClear,
    });

    scheduler.schedule("a", true);
    scheduler.schedule("ab", true);
    scheduler.schedule("abc", true);
    expect(dispatched).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(120);
    expect(dispatched).toEqual([{ query: "abc", id: 3 }]);

    scheduler.schedule("latest", true);
    await vi.advanceTimersByTimeAsync(120);
    expect(dispatched).toHaveLength(1);

    expect(scheduler.complete(3)).toBe(false);
    expect(dispatched).toEqual([
      { query: "abc", id: 3 },
      { query: "latest", id: 4 },
    ]);
    expect(scheduler.complete(4)).toBe(true);

    scheduler.schedule("   ", false);
    expect(onClear).toHaveBeenCalledTimes(1);
    scheduler.destroy();
  });

  it("places optional host inputs below the header and outside search navigation", () => {
    const host = document.createElement("div");
    const field = document.createElement("input");
    const onCreate = vi.fn();
    const panel = mountSearchPanel({
      container: host,
      initialQuery: "Draft",
      slots: { belowHeader: (slot) => slot.append(field) },
      onCreate,
    });
    expect(panel.input.parentElement?.nextElementSibling).toBe(
      field.parentElement,
    );
    field.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(onCreate).not.toHaveBeenCalled();
    panel.destroy();
    expect(host.contains(field)).toBe(false);
  });

  it("keeps a leading scope control outside the draggable header area", () => {
    const host = document.createElement("div");
    const scope = document.createElement("select");
    const onDragStart = vi.fn();
    const onDismiss = vi.fn();
    const panel = mountSearchPanel({
      container: host,
      slots: { beforeInput: (slot) => slot.append(scope) },
      onDragStart,
      onDismiss,
    });
    expect(scope.parentElement).toBe(
      panel.input.parentElement?.firstElementChild,
    );
    scope.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(onDragStart).not.toHaveBeenCalled();
    panel.input.parentElement!.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true }),
    );
    expect(onDragStart).toHaveBeenCalledOnce();
    scope.addEventListener("keydown", (event) => event.preventDefault());
    scope.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(onDismiss).not.toHaveBeenCalled();
    panel.destroy();
    expect(host.contains(scope)).toBe(false);
  });

  it("mounts afterInput and footerLeading slots while protecting slot controls from drag gestures", async () => {
    const host = document.createElement("div");
    const trailingControl = document.createElement("button");
    trailingControl.type = "button";
    const footerSettingsBtn = document.createElement("button");
    footerSettingsBtn.type = "button";
    const onDragStart = vi.fn();

    const panel = mountSearchPanel({
      container: host,
      slots: {
        afterInput: (slot) => slot.append(trailingControl),
        footerLeading: (slot) => slot.append(footerSettingsBtn),
      },
      headerActions: [
        { id: "hide", label: "Hide", icon: "close", onClick: () => {} },
      ],
      onDragStart,
    });

    const afterSlot = host.querySelector<HTMLElement>(
      '[data-search-panel-slot="after-input"]',
    )!;
    const actionsWrap = host.querySelector<HTMLElement>(
      "[data-search-panel-actions]",
    )!;
    expect(afterSlot.nextElementSibling).toBe(actionsWrap);

    const footer = host.querySelector<HTMLElement>(
      "[data-search-panel-footer]",
    )!;
    expect(footer.hidden).toBe(false);
    expect(footer.dataset["hasLeading"]).toBe("true");

    trailingControl.dispatchEvent(
      new PointerEvent("pointerdown", { button: 0, bubbles: true }),
    );
    footerSettingsBtn.dispatchEvent(
      new PointerEvent("pointerdown", { button: 0, bubbles: true }),
    );
    expect(onDragStart).not.toHaveBeenCalled();

    footer.dispatchEvent(
      new PointerEvent("pointerdown", { button: 0, bubbles: true }),
    );
    expect(onDragStart).toHaveBeenCalledTimes(1);

    panel.setShortcuts([{ keys: "↵", label: "to open" }]);
    expect(
      footer.querySelector<HTMLElement>("[data-search-panel-shortcuts]")
        ?.hidden,
    ).toBe(false);
    panel.destroy();

    // Deferred/asynchronous footerLeading population keeps dataset.hasLeading and visibility synchronized
    const asyncHost = document.createElement("div");
    let capturedLeadingSlot!: HTMLElement;
    const asyncPanel = mountSearchPanel({
      container: asyncHost,
      slots: {
        footerLeading: (slot) => {
          capturedLeadingSlot = slot;
        },
      },
    });
    const asyncFooter = asyncHost.querySelector<HTMLElement>(
      "[data-search-panel-footer]",
    )!;
    expect(asyncFooter.hidden).toBe(true);
    expect(asyncFooter.dataset["hasLeading"]).toBeUndefined();
    capturedLeadingSlot.append(document.createElement("button"));
    await Promise.resolve();
    expect(asyncFooter.hidden).toBe(false);
    expect(asyncFooter.dataset["hasLeading"]).toBe("true");
    asyncPanel.destroy();
  });

  it("mounts adaptive Obsidian-style quick switcher with delegated pointer handling, height reporting, drag, Escape off-input, and safe remount", () => {
    const host = document.createElement("div");
    document.body.append(host);

    const onSelect = vi.fn();
    const onCreate = vi.fn();
    const onSecondaryAction = vi.fn();
    const onDismiss = vi.fn();
    const onHeightChange = vi.fn();
    const onDragStart = vi.fn();

    const panel = mountSearchPanel({
      container: host,
      items: [
        { id: "docs/Auto Link.md", label: "docs/Auto Link" },
        { id: "docs/Architecture.md", label: "docs/Architecture" },
        {
          id: ".agents/config/cognexus/config.toml",
          label: ".agents/config/cognexus/config.toml",
        },
      ],
      shortcuts: [
        { keys: "ctrl ↵", label: "capture" },
        { keys: "shift ↵", label: "create" },
      ],
      onSelect,
      onCreate,
      onSecondaryAction,
      onDismiss,
      onHeightChange,
      onDragStart,
    });

    // Mock bounding rect height to verify height reporting
    vi.spyOn(panel.element, "getBoundingClientRect").mockReturnValue({
      height: 180,
    } as DOMRect);
    panel.measureHeight();
    expect(onHeightChange).toHaveBeenCalledWith(180);

    // Drag start fires on footer pointerdown
    const footer = host.querySelector<HTMLElement>(
      "[data-search-panel-footer]",
    )!;
    expect(footer.dataset["draggable"]).toBe("true");
    footer.dispatchEvent(
      new PointerEvent("pointerdown", { button: 0, bubbles: true }),
    );
    expect(onDragStart).toHaveBeenCalledTimes(1);

    const options = host.querySelectorAll('[role="option"]');
    expect(options).toHaveLength(3);
    expect(options[0]?.getAttribute("aria-selected")).toBe("true");

    // Pointerdown on option prevents combobox input blur
    const downEv = new PointerEvent("pointerdown", {
      button: 0,
      bubbles: true,
      cancelable: true,
    });
    options[1]!.dispatchEvent(downEv);
    expect(downEv.defaultPrevented).toBe(true);

    // Typing "atlk" filters and highlights exact fuzzy characters
    panel.input.value = "atlk";
    panel.input.dispatchEvent(new Event("input", { bubbles: true }));
    const filtered = host.querySelectorAll('[role="option"]');
    expect(filtered).toHaveLength(1);
    const marks = Array.from(filtered[0]!.querySelectorAll("mark"))
      .map((m) => m.textContent)
      .join("");
    expect(marks.toLowerCase()).toBe("atlk");

    // Enter selects the active match
    panel.input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0]?.[0]?.id).toBe("docs/Auto Link.md");

    // Zero matches displays "Press Enter to create" row (including scattered noise like "googl")
    panel.input.value = "google";
    panel.input.dispatchEvent(new Event("input", { bubbles: true }));
    const createOpt = host.querySelector("[data-search-panel-create]");
    expect(createOpt).not.toBeNull();
    expect(createOpt?.textContent).toContain("Press Enter to create");

    panel.input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(onCreate).toHaveBeenCalledWith("google", expect.any(KeyboardEvent));

    // Ctrl+Enter invokes secondary action
    panel.input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
      }),
    );
    expect(onSecondaryAction).toHaveBeenCalledTimes(1);

    // Escape works even when focus is on clear button (panel-level listener)
    const clearBtn = host.querySelector<HTMLButtonElement>(
      "[data-search-panel-clear]",
    )!;
    clearBtn.focus();
    clearBtn.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(onDismiss).toHaveBeenCalledTimes(1);

    // Remounting with headerActions, clearButtonDismisses: false, enableShiftEnterCreate: false,
    // selection preservation across setItems, empty-listbox hiding, and notice focusAction
    const onSettingsClick = vi.fn();
    const onCreateDisabledShift = vi.fn();
    const onDismissGuarded = vi.fn();
    // Shift+Enter does NOT create or select when enableShiftEnterCreate is false
    const onSelectDisabledShift = vi.fn();
    const second = mountSearchPanel({
      container: host,
      items: [
        { id: "a", label: "Alpha" },
        { id: "b", label: "Beta" },
      ],
      allowCreate: true,
      enableShiftEnterCreate: false,
      clearButtonDismisses: false,
      headerActions: [
        {
          id: "settings",
          label: "Open settings",
          icon: "sliders",
          onClick: onSettingsClick,
        },
      ],
      onSelect: onSelectDisabledShift,
      onCreate: onCreateDisabledShift,
      onDismiss: onDismissGuarded,
    });
    const settingsBtn = host.querySelector<HTMLButtonElement>(
      '[data-search-panel-action="settings"]',
    )!;
    expect(settingsBtn).not.toBeNull();
    expect(settingsBtn.getAttribute("data-tauri-drag-region")).toBe("false");
    settingsBtn.click();
    expect(onSettingsClick).toHaveBeenCalledTimes(1);

    // Clear button stays hidden when query is empty when clearButtonDismisses is false
    expect(
      host.querySelector<HTMLButtonElement>("[data-search-panel-clear]")
        ?.hidden,
    ).toBe(true);

    // Move selection to "Beta" and update items -> "Beta" stays selected
    second.input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    second.setItems([
      { id: "z", label: "Zeta" },
      { id: "a", label: "Alpha" },
      { id: "b", label: "Beta" },
    ]);
    const selectedOpt = host.querySelector(
      '[role="option"][aria-selected="true"]',
    );
    expect(selectedOpt?.getAttribute("data-item-id")).toBe("b");

    // Shift+Enter does NOT create or select when enableShiftEnterCreate is false
    second.setQuery("Alpha");
    second.input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        shiftKey: true,
        bubbles: true,
      }),
    );
    expect(onCreateDisabledShift).not.toHaveBeenCalled();
    expect(onSelectDisabledShift).not.toHaveBeenCalled();

    // Notice with focusAction focuses action button
    const onNoticeAction = vi.fn();
    second.setNotice({
      text: "Confirm write",
      tone: "error",
      actionLabel: "Confirm",
      onAction: onNoticeAction,
      focusAction: true,
    });
    const actionBtn = host.querySelector<HTMLButtonElement>(
      ".aui-search-panel__notice-action",
    )!;
    expect(document.activeElement).toBe(actionBtn);

    // Empty item list hides listbox from accessibility tree
    const third = mountSearchPanel({
      container: host,
      items: [],
      allowCreate: true,
    });
    expect(
      host.querySelector<HTMLButtonElement>("[data-search-panel-clear]")
        ?.hidden,
    ).toBe(true);
    expect(host.querySelector<HTMLElement>('[role="listbox"]')?.hidden).toBe(
      true,
    );
    // allowCreate without onCreate must NOT show dead create row
    third.setQuery("unmatched");
    expect(host.querySelector("[data-search-panel-create]")).toBeNull();

    third.destroy();
    expect(host.children).toHaveLength(0);
  });

  it("progressively enhances an SSR search dialog without flicker, sanitizing dangerous URLs and restoring nav on destroy", async () => {
    vi.useFakeTimers();
    const dialog = document.createElement("dialog");
    dialog.dataset["searchPrompt"] = "Enter a term.";
    dialog.dataset["searchNoResults"] = "Nothing found for “{query}”.";
    dialog.innerHTML = `
      <input data-search-input />
      <p data-search-status></p>
      <ul data-search-navigation>
        <li data-navigation-id="home"><a href="/">Home</a></li>
        <li data-navigation-id="docs"><a href="/docs/">Docs</a></li>
      </ul>
      <ol data-search-results></ol>
    `;
    document.body.append(dialog);

    const onQuery = vi.fn();
    const handle = enhanceSearchPanel({
      container: dialog,
      debounceMs: 120,
      onQuery,
    });

    handle.triggerQuery(false);
    expect(dialog.querySelector("[data-search-status]")?.textContent).toBe(
      "Enter a term.",
    );

    const input = dialog.querySelector<HTMLInputElement>(
      "[data-search-input]",
    )!;
    input.value = "docs";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(
      dialog.querySelector<HTMLElement>('[data-navigation-id="home"]')?.hidden,
    ).toBe(true);
    expect(
      dialog.querySelector<HTMLElement>('[data-navigation-id="docs"]')?.hidden,
    ).toBe(false);

    await vi.advanceTimersByTimeAsync(120);
    expect(onQuery).toHaveBeenCalledWith("docs", handle.latestQueryId);

    // Dangerous javascript:, protocol-relative //, and newline-obfuscated URLs render non-link items (no <a>)
    expect(
      handle.applyResults({
        id: handle.latestQueryId,
        total: 5,
        results: [
          {
            title: "Docs Guide",
            url: "javascript:alert(1)",
            tags: ["guide"],
            excerpt: "<script>safe</script>",
          },
          {
            title: "Protocol Relative",
            url: "//evil.example/a",
          },
          {
            title: "Newline Obfuscated",
            url: "/\n/evil.example/b",
          },
          {
            title: "Path normalized to a protocol-relative reference",
            url: "/docs/..//example.invalid/guide",
          },
          {
            title: "Safe Same Origin",
            url: "/docs/guide",
          },
        ],
      }),
    ).toBe(true);
    const links = Array.from(
      dialog.querySelectorAll<HTMLAnchorElement>("[data-search-results] a"),
    );
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute("href")).toMatch(/\/docs\/guide$/);
    expect(dialog.querySelectorAll("[data-search-results] li")).toHaveLength(5);
    expect(dialog.querySelector("script")).toBeNull();

    // Typing a new query does NOT blank previous results before debounce fires
    input.value = "missing";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(dialog.querySelectorAll("[data-search-results] li")).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(120);
    const missingId = handle.latestQueryId;

    // failQuery unblocks subsequent queries instead of wedging the scheduler
    expect(handle.failQuery(missingId, "Search backend failed.")).toBe(true);
    expect(dialog.querySelector("[data-search-status]")?.textContent).toBe(
      "Search backend failed.",
    );

    input.value = "retry-empty";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(120);
    const retryId = handle.latestQueryId;
    expect(onQuery).toHaveBeenLastCalledWith("retry-empty", retryId);
    expect(
      handle.applyResults({
        id: retryId,
        total: 0,
        results: [],
      }),
    ).toBe(true);
    expect(dialog.querySelector("[data-search-status]")?.textContent).toBe(
      "Nothing found for “retry-empty”.",
    );

    // destroy() restores hidden SSR navigation items
    handle.destroy();
    expect(
      dialog.querySelector<HTMLElement>('[data-navigation-id="home"]')?.hidden,
    ).toBe(false);
  });

  it("preserves host-hidden navigation items, rejects late results after reset, and reuses SearchPanel option nodes", async () => {
    vi.useFakeTimers();
    const dialog = document.createElement("dialog");
    dialog.innerHTML = `
      <input data-search-input />
      <p data-search-status></p>
      <ul data-search-navigation>
        <li data-navigation-id="visible"><a href="/docs/">Docs</a></li>
        <li data-navigation-id="secret" hidden><a href="/secret/">Docs Secret</a></li>
      </ul>
      <ol data-search-results></ol>
    `;
    document.body.append(dialog);

    const onQuery = vi.fn();
    const handle = enhanceSearchPanel({
      container: dialog,
      debounceMs: 50,
      onQuery,
    });
    const input = dialog.querySelector<HTMLInputElement>(
      "[data-search-input]",
    )!;

    // Searching must never unhide an item the host marked hidden
    input.value = "docs";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(
      dialog.querySelector<HTMLElement>('[data-navigation-id="visible"]')
        ?.hidden,
    ).toBe(false);
    expect(
      dialog.querySelector<HTMLElement>('[data-navigation-id="secret"]')
        ?.hidden,
    ).toBe(true);

    // Clearing query restores original hidden states rather than unhiding everything
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(
      dialog.querySelector<HTMLElement>('[data-navigation-id="secret"]')
        ?.hidden,
    ).toBe(true);

    // reset() invalidates in-flight queries so late applyResults() is rejected
    input.value = "docs";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(50);
    const inFlightId = handle.latestQueryId;
    handle.reset();
    expect(
      handle.applyResults({
        id: inFlightId,
        total: 1,
        results: [{ title: "Stale", url: "/stale" }],
      }),
    ).toBe(false);
    expect(dialog.querySelectorAll("[data-search-results] li")).toHaveLength(0);

    handle.destroy();
    expect(
      dialog.querySelector<HTMLElement>('[data-navigation-id="secret"]')
        ?.hidden,
    ).toBe(true);

    // mountSearchPanel reuses keyed option DOM nodes across setItems()
    const host = document.createElement("div");
    document.body.append(host);
    const panel = mountSearchPanel({
      container: host,
      items: [
        { id: "a", label: "Alpha" },
        { id: "b", label: "Beta" },
      ],
    });
    const alphaBefore = host.querySelector<HTMLElement>('[data-item-id="a"]')!;
    panel.setItems([
      { id: "b", label: "Beta" },
      { id: "a", label: "Alpha Updated" },
    ]);
    const alphaAfter = host.querySelector<HTMLElement>('[data-item-id="a"]')!;
    expect(alphaAfter).toBe(alphaBefore);
    expect(alphaAfter.textContent).toContain("Alpha Updated");
    panel.destroy();
  });
});
