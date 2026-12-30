import {
  createDisposeBag,
  isComposingKeyEvent,
  observeElementHeight,
  reconcileChildren,
  trackInputModality,
  type Destroyable,
  type DisposeBag,
} from "@pretty-aui/core/dom";
import {
  filterSearchPanelItems,
  stepSearchPanelIndex,
  type SearchPanelHighlightRange,
  type SearchPanelItem,
  type SearchPanelMatch,
} from "@pretty-aui/core/search-panel";
import { createIcon, type IconName } from "./icons.js";

export interface SearchPanelHeaderAction {
  readonly id: string;
  readonly label: string;
  readonly icon: IconName;
  readonly onClick: () => void;
}

export interface SearchPanelShortcutHint {
  readonly keys: string;
  readonly label: string;
}

export interface SearchPanelLabels {
  readonly inputLabel?: string;
  readonly placeholder?: string;
  readonly clearLabel?: string;
  readonly dismissLabel?: string;
  readonly listLabel?: string;
  readonly createHint?: string;
  readonly emptyText?: string;
}

export interface SearchPanelNotice {
  readonly text: string;
  readonly tone?: "info" | "error";
  readonly actionLabel?: string;
  readonly onAction?: () => void;
  readonly focusAction?: boolean;
}

export interface SearchPanelSlots {
  readonly beforeInput?: (host: HTMLElement) => void;
  readonly afterInput?: (host: HTMLElement) => void;
  readonly belowHeader?: (host: HTMLElement) => void;
  readonly footerLeading?: (host: HTMLElement) => void;
}

export interface MountSearchPanelOptions {
  readonly container: HTMLElement;
  readonly items?: readonly SearchPanelItem[];
  readonly initialQuery?: string;
  readonly limit?: number;
  readonly maxQueryLength?: number;
  readonly allowCreate?: boolean;
  readonly enableShiftEnterCreate?: boolean;
  readonly clearButtonDismisses?: boolean;
  readonly slots?: SearchPanelSlots;
  readonly headerActions?: readonly SearchPanelHeaderAction[];
  readonly shortcuts?: readonly SearchPanelShortcutHint[];
  readonly labels?: SearchPanelLabels;
  readonly theme?: "light" | "dark" | "system" | "host";
  readonly onSelect?: (
    item: SearchPanelItem,
    event: KeyboardEvent | MouseEvent,
  ) => void;
  readonly onCreate?: (
    query: string,
    event: KeyboardEvent | MouseEvent,
  ) => void;
  readonly onSecondaryAction?: (
    query: string,
    selectedItem: SearchPanelItem | null,
    event: KeyboardEvent,
  ) => void;
  readonly onQueryChange?: (query: string) => void;
  readonly onKeyDown?: (
    event: KeyboardEvent,
    context: {
      readonly query: string;
      readonly selectedItem: SearchPanelItem | null;
      readonly showingCreateOption: boolean;
    },
  ) => boolean;
  readonly onDismiss?: () => void;
  readonly onHeightChange?: (height: number) => void;
  readonly onDragStart?: (event: PointerEvent) => void;
}

export interface SetSearchQueryOptions {
  readonly emit?: boolean;
}

export interface MountedSearchPanel extends Destroyable {
  readonly element: HTMLElement;
  readonly input: HTMLInputElement;
  setItems(items: readonly SearchPanelItem[]): void;
  setQuery(query: string, options?: SetSearchQueryOptions): void;
  getQuery(): string;
  focusInput(selectAll?: boolean): void;
  setShortcuts(shortcuts: readonly SearchPanelShortcutHint[]): void;
  setNotice(notice: SearchPanelNotice | null): void;
  measureHeight(): void;
}

const activeMounts = /* @__PURE__ */ new WeakMap<HTMLElement, DisposeBag>();
const docCounters = /* @__PURE__ */ new WeakMap<Document, number>();

function nextInstanceId(doc: Document): number {
  const next = (docCounters.get(doc) ?? 0) + 1;
  docCounters.set(doc, next);
  return next;
}

function appendHighlightedText(
  doc: Document,
  target: HTMLElement,
  text: string,
  ranges: readonly SearchPanelHighlightRange[],
): void {
  if (ranges.length === 0) {
    target.textContent = text;
    return;
  }
  let cursor = 0;
  for (const range of ranges) {
    const start = Math.max(cursor, Math.min(range.start, text.length));
    const end = Math.max(start, Math.min(range.end, text.length));
    if (start > cursor) {
      target.append(doc.createTextNode(text.slice(cursor, start)));
    }
    if (end > start) {
      const mark = doc.createElement("mark");
      mark.className = "aui-search-panel__match";
      mark.textContent = text.slice(start, end);
      target.append(mark);
    }
    cursor = end;
  }
  if (cursor < text.length) {
    target.append(doc.createTextNode(text.slice(cursor)));
  }
}

/**
 * Mounts an Obsidian Quick Switcher-style adaptive search panel with real-time fuzzy matching,
 * emphasized matched-character spans, zero-match create fallback, keyboard navigation, and
 * rAF-coalesced automatic height reporting.
 */
export function mountSearchPanel(
  options: MountSearchPanelOptions,
): MountedSearchPanel {
  const { container } = options;
  activeMounts.get(container)?.destroy();
  const bag = createDisposeBag();
  activeMounts.set(container, bag);

  const doc = container.ownerDocument;
  const instanceId = nextInstanceId(doc);
  const inputId = `aui-search-panel-input-${instanceId}`;
  const listboxId = `aui-search-panel-list-${instanceId}`;
  const optionPrefix = `aui-search-panel-opt-${instanceId}-`;
  const limit = options.limit ?? 50;
  const maxQueryLength = Math.max(1, options.maxQueryLength ?? 256);
  const allowCreate =
    Boolean(options.onCreate) && (options.allowCreate ?? true);
  const enableShiftEnterCreate = options.enableShiftEnterCreate ?? true;
  const clearButtonDismisses = options.clearButtonDismisses ?? true;
  const labels = options.labels ?? {};

  bag.add(trackInputModality(container));

  let allItems: readonly SearchPanelItem[] = options.items ?? [];
  let matches: SearchPanelMatch[] = [];
  let showingCreateOption = false;
  let activeIndex = -1;
  let lastPointerX = -1;
  let lastPointerY = -1;

  const panel = doc.createElement("section");
  panel.className = "aui-root aui-search-panel";
  panel.dataset["searchPanel"] = "true";
  if (options.theme) {
    panel.dataset["auiTheme"] = options.theme;
  }

  const header = doc.createElement("div");
  header.className = "aui-search-panel__header";
  if (options.onDragStart) {
    header.dataset["draggable"] = "true";
  }

  if (options.slots?.beforeInput) {
    const slot = doc.createElement("div");
    slot.dataset["searchPanelSlot"] = "before-input";
    options.slots.beforeInput(slot);
    header.append(slot);
  }

  const srLabel = doc.createElement("label");
  srLabel.className = "aui-sr-only";
  srLabel.htmlFor = inputId;
  srLabel.textContent = labels.inputLabel ?? "Search or create";

  const input = doc.createElement("input");
  input.id = inputId;
  input.type = "search";
  input.className = "aui-search-panel__input";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.maxLength = maxQueryLength;
  input.placeholder = labels.placeholder ?? "Type to jump or create…";
  input.dataset["auiFocusSuppress"] = "true";
  input.dataset["searchPanelInput"] = "true";
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-controls", listboxId);
  input.setAttribute("aria-expanded", "false");
  if (options.initialQuery) {
    input.value = options.initialQuery.slice(0, maxQueryLength);
  }

  const clearBtn = doc.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "aui-search-panel__clear";
  clearBtn.dataset["searchPanelClear"] = "true";
  clearBtn.setAttribute("data-tauri-drag-region", "false");
  clearBtn.append(createIcon({ doc, name: "close", size: 12 }));

  header.append(srLabel, input, clearBtn);

  if (options.slots?.afterInput) {
    const slot = doc.createElement("div");
    slot.dataset["searchPanelSlot"] = "after-input";
    options.slots.afterInput(slot);
    header.append(slot);
  }

  if (options.headerActions && options.headerActions.length > 0) {
    const actionsWrap = doc.createElement("div");
    actionsWrap.className = "aui-search-panel__actions";
    actionsWrap.dataset["searchPanelActions"] = "true";
    for (const action of options.headerActions) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "aui-search-panel__action";
      btn.dataset["searchPanelAction"] = action.id;
      btn.setAttribute("data-tauri-drag-region", "false");
      btn.setAttribute("aria-label", action.label);
      btn.title = action.label;
      btn.append(createIcon({ doc, name: action.icon, size: 14 }));
      const handler = action.onClick;
      bag.listen(btn, "click", () => handler());
      actionsWrap.append(btn);
    }
    header.append(actionsWrap);
  }

  // Transient inline notice (status / error) — role stays stable; assertive errors announce via dedicated live region
  const noticeEl = doc.createElement("div");
  noticeEl.className = "aui-search-panel__notice";
  noticeEl.hidden = true;
  noticeEl.setAttribute("role", "status");
  noticeEl.setAttribute("aria-live", "polite");
  noticeEl.setAttribute("aria-atomic", "true");
  noticeEl.dataset["searchPanelNotice"] = "true";

  const alertLiveEl = doc.createElement("span");
  alertLiveEl.className = "aui-sr-only";
  alertLiveEl.setAttribute("role", "alert");
  alertLiveEl.setAttribute("aria-live", "assertive");
  alertLiveEl.setAttribute("aria-atomic", "true");

  // Live candidate listbox container
  const resultsWrap = doc.createElement("div");
  resultsWrap.className = "aui-search-panel__results";
  resultsWrap.dataset["searchPanelResults"] = "true";

  const listbox = doc.createElement("ul");
  listbox.id = listboxId;
  listbox.className = "aui-search-panel__list";
  listbox.setAttribute("role", "listbox");
  listbox.setAttribute("aria-label", labels.listLabel ?? "Matching results");

  const emptyEl = doc.createElement("p");
  emptyEl.className = "aui-search-panel__empty";
  emptyEl.hidden = true;
  emptyEl.textContent = labels.emptyText ?? "No matching items.";

  resultsWrap.append(listbox, emptyEl);
  panel.append(header);
  if (options.slots?.belowHeader) {
    const slot = doc.createElement("div");
    slot.dataset["searchPanelSlot"] = "below-header";
    options.slots.belowHeader(slot);
    panel.append(slot);
  }
  panel.append(noticeEl, resultsWrap, alertLiveEl);

  // Optional compact footer shortcut hints and leading host controls (also acts as frameless drag handle)
  const footerEl = doc.createElement("footer");
  footerEl.className = "aui-search-panel__footer";
  footerEl.dataset["searchPanelFooter"] = "true";
  if (options.onDragStart) {
    footerEl.dataset["draggable"] = "true";
  }

  let footerLeadingSlot: HTMLDivElement | null = null;
  if (options.slots?.footerLeading) {
    footerLeadingSlot = doc.createElement("div");
    footerLeadingSlot.dataset["searchPanelSlot"] = "footer-leading";
    options.slots.footerLeading(footerLeadingSlot);
    footerEl.append(footerLeadingSlot);
  }

  const shortcutsWrap = doc.createElement("div");
  shortcutsWrap.className = "aui-search-panel__shortcuts";
  shortcutsWrap.dataset["searchPanelShortcuts"] = "true";
  footerEl.append(shortcutsWrap);
  footerEl.hidden = true;
  panel.append(footerEl);

  let hasShortcutHints = false;
  const syncFooterVisibility = (): void => {
    const hasLeading = Boolean(
      footerLeadingSlot && footerLeadingSlot.childNodes.length > 0,
    );
    if (hasLeading) {
      footerEl.dataset["hasLeading"] = "true";
    } else {
      delete footerEl.dataset["hasLeading"];
    }
    shortcutsWrap.hidden = !hasShortcutHints;
    footerEl.hidden = !hasLeading && !hasShortcutHints;
  };

  const renderShortcuts = (
    hints: readonly SearchPanelShortcutHint[] | undefined,
  ): void => {
    shortcutsWrap.replaceChildren();
    hasShortcutHints = Boolean(hints && hints.length > 0);
    if (hints && hints.length > 0) {
      for (const hint of hints) {
        const span = doc.createElement("span");
        span.className = "aui-search-panel__shortcut";
        const kbd = doc.createElement("kbd");
        kbd.className = "aui-search-panel__kbd";
        kbd.textContent = hint.keys;
        span.append(kbd, doc.createTextNode(hint.label));
        shortcutsWrap.append(span);
      }
    }
    syncFooterVisibility();
  };
  renderShortcuts(options.shortcuts);

  container.replaceChildren(panel);
  bag.add(() => {
    if (activeMounts.get(container) === bag) {
      activeMounts.delete(container);
    }
    panel.remove();
  });

  const heightObserver = options.onHeightChange
    ? observeElementHeight(panel, options.onHeightChange)
    : null;
  if (heightObserver) {
    bag.add(heightObserver);
  }

  if (
    footerLeadingSlot &&
    typeof doc.defaultView?.MutationObserver === "function"
  ) {
    const slotObserver = new doc.defaultView.MutationObserver(() => {
      syncFooterVisibility();
      heightObserver?.scheduleMeasure();
    });
    slotObserver.observe(footerLeadingSlot, { childList: true });
    bag.add(() => slotObserver.disconnect());
  }

  const syncClearButton = (): void => {
    const hasQuery = input.value.length > 0;
    clearBtn.hidden =
      !hasQuery && (!clearButtonDismisses || !options.onDismiss);
    clearBtn.setAttribute(
      "aria-label",
      hasQuery || !clearButtonDismisses
        ? (labels.clearLabel ?? "Clear search")
        : (labels.dismissLabel ?? "Close search"),
    );
  };

  const optionCount = (): number => (showingCreateOption ? 1 : matches.length);

  const syncActiveOptionDom = (scrollIntoView: boolean): void => {
    const rows = listbox.children;
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i] as HTMLElement;
      const selected = i === activeIndex;
      row.setAttribute("aria-selected", selected ? "true" : "false");
      if (selected && scrollIntoView) {
        row.scrollIntoView?.({ block: "nearest" });
      }
    }
    if (activeIndex >= 0 && activeIndex < rows.length) {
      input.setAttribute(
        "aria-activedescendant",
        `${optionPrefix}${activeIndex}`,
      );
    } else {
      input.removeAttribute("aria-activedescendant");
    }
  };

  interface CachedOptionRow {
    readonly li: HTMLLIElement;
    sig: string;
  }
  const optionCache = new Map<string, CachedOptionRow>();
  let createOptionEl: HTMLLIElement | null = null;
  let createOptionLabelEl: HTMLSpanElement | null = null;

  const formatRangesSig = (
    ranges: readonly SearchPanelHighlightRange[] | undefined,
  ): string =>
    ranges && ranges.length > 0
      ? ranges.map((r) => `${r.start}:${r.end}`).join(",")
      : "";

  const populateOptionRow = (li: HTMLLIElement, entry: SearchPanelMatch) => {
    const main = doc.createElement("span");
    main.className = "aui-search-panel__option-main";
    const labelEl = doc.createElement("span");
    labelEl.className = "aui-search-panel__option-label";
    appendHighlightedText(doc, labelEl, entry.item.label, entry.labelRanges);
    main.append(labelEl);

    if (entry.item.detail) {
      const detailEl = doc.createElement("span");
      detailEl.className = "aui-search-panel__option-detail";
      detailEl.textContent = entry.item.detail;
      main.append(detailEl);
    }

    if (entry.matchedAlias || entry.item.badge) {
      const trailing = doc.createElement("span");
      trailing.className = "aui-search-panel__option-trailing";
      if (entry.matchedAlias) {
        const aliasEl = doc.createElement("span");
        aliasEl.className = "aui-search-panel__alias";
        appendHighlightedText(
          doc,
          aliasEl,
          entry.matchedAlias,
          entry.aliasRanges ?? [],
        );
        trailing.append(aliasEl);
      } else if (entry.item.badge) {
        const badgeEl = doc.createElement("span");
        badgeEl.className = "aui-search-panel__alias";
        badgeEl.textContent = entry.item.badge;
        trailing.append(badgeEl);
      }
      li.replaceChildren(main, trailing);
    } else {
      li.replaceChildren(main);
    }
  };

  const renderCandidates = (preserveSelection = false): void => {
    const previousSelectedId =
      preserveSelection &&
      !showingCreateOption &&
      activeIndex >= 0 &&
      activeIndex < matches.length
        ? matches[activeIndex]!.item.id
        : null;

    syncClearButton();
    const trimmed = input.value.trim();
    matches = filterSearchPanelItems(allItems, input.value, { limit });
    showingCreateOption =
      trimmed.length > 0 && matches.length === 0 && allowCreate;

    const totalOptions = optionCount();
    if (totalOptions === 0) {
      activeIndex = -1;
    } else if (previousSelectedId !== null && !showingCreateOption) {
      const keptIdx = matches.findIndex(
        (m) => m.item.id === previousSelectedId,
      );
      activeIndex = keptIdx >= 0 ? keptIdx : 0;
    } else {
      activeIndex = 0;
    }

    if (showingCreateOption) {
      optionCache.clear();
      emptyEl.hidden = true;
      listbox.hidden = false;
      resultsWrap.hidden = false;
      input.setAttribute("aria-expanded", "true");

      if (!createOptionEl || !createOptionLabelEl) {
        createOptionEl = doc.createElement("li");
        createOptionEl.id = `${optionPrefix}0`;
        createOptionEl.className = "aui-search-panel__option";
        createOptionEl.setAttribute("role", "option");
        createOptionEl.setAttribute("aria-selected", "true");
        createOptionEl.dataset["searchPanelCreate"] = "true";

        const main = doc.createElement("span");
        main.className = "aui-search-panel__option-main";
        createOptionLabelEl = doc.createElement("span");
        createOptionLabelEl.className = "aui-search-panel__option-label";
        main.append(createOptionLabelEl);

        const hintEl = doc.createElement("span");
        hintEl.className = "aui-search-panel__create-hint";
        hintEl.textContent = labels.createHint ?? "Press Enter to create";

        createOptionEl.append(main, hintEl);
      }
      if (createOptionLabelEl.textContent !== trimmed) {
        createOptionLabelEl.textContent = trimmed;
      }
      reconcileChildren(listbox, [createOptionEl]);
    } else if (matches.length > 0) {
      emptyEl.hidden = true;
      listbox.hidden = false;
      resultsWrap.hidden = false;
      input.setAttribute("aria-expanded", "true");

      const keepIds = new Set<string>();
      const desiredRows: HTMLLIElement[] = [];
      for (let i = 0; i < matches.length; i += 1) {
        const entry = matches[i]!;
        const id = entry.item.id;
        keepIds.add(id);
        const sig = `${entry.item.label}\0${entry.item.detail ?? ""}\0${entry.matchedAlias ?? ""}\0${entry.item.badge ?? ""}\0${formatRangesSig(entry.labelRanges)}\0${formatRangesSig(entry.aliasRanges)}`;
        let cached = optionCache.get(id);
        if (!cached) {
          const li = doc.createElement("li");
          li.className = "aui-search-panel__option";
          li.setAttribute("role", "option");
          li.dataset["itemId"] = id;
          populateOptionRow(li, entry);
          cached = { li, sig };
          optionCache.set(id, cached);
        } else if (cached.sig !== sig) {
          cached.sig = sig;
          populateOptionRow(cached.li, entry);
        }
        const optId = `${optionPrefix}${i}`;
        if (cached.li.id !== optId) cached.li.id = optId;
        const idxStr = String(i);
        if (cached.li.dataset["optionIndex"] !== idxStr) {
          cached.li.dataset["optionIndex"] = idxStr;
        }
        cached.li.setAttribute(
          "aria-selected",
          i === activeIndex ? "true" : "false",
        );
        desiredRows.push(cached.li);
      }
      for (const id of Array.from(optionCache.keys())) {
        if (!keepIds.has(id)) {
          optionCache.delete(id);
        }
      }
      reconcileChildren(listbox, desiredRows);
    } else {
      optionCache.clear();
      reconcileChildren(listbox, []);
      listbox.hidden = true;
      input.setAttribute("aria-expanded", "false");
      if (labels.emptyText === "") {
        emptyEl.hidden = true;
        resultsWrap.hidden = true;
      } else {
        emptyEl.hidden = false;
        resultsWrap.hidden = false;
      }
    }

    syncActiveOptionDom(false);
    heightObserver?.scheduleMeasure();
  };

  // Delegated listbox pointer handling: zero per-row listener churn and no keyboard-scroll fights.
  bag.listen(listbox, "pointerdown", (ev: PointerEvent) => {
    if (ev.button !== 0) return;
    const opt =
      ev.target instanceof Element
        ? ev.target.closest<HTMLElement>('[role="option"]')
        : null;
    if (opt) {
      // Keep focus in the combobox input so hosts that dismiss on blur stay open through click.
      ev.preventDefault();
    }
  });

  bag.listen(listbox, "pointermove", (ev: PointerEvent) => {
    if (ev.clientX === lastPointerX && ev.clientY === lastPointerY) return;
    lastPointerX = ev.clientX;
    lastPointerY = ev.clientY;
    const opt =
      ev.target instanceof Element
        ? ev.target.closest<HTMLElement>("[data-option-index]")
        : null;
    if (!opt) return;
    const idx = Number(opt.dataset["optionIndex"]);
    if (
      Number.isInteger(idx) &&
      idx >= 0 &&
      idx < matches.length &&
      idx !== activeIndex
    ) {
      activeIndex = idx;
      syncActiveOptionDom(false);
    }
  });

  bag.listen(listbox, "click", (ev: MouseEvent) => {
    const opt =
      ev.target instanceof Element
        ? ev.target.closest<HTMLElement>('[role="option"]')
        : null;
    if (!opt) return;
    if (opt.dataset["searchPanelCreate"] === "true") {
      const trimmed = input.value.trim();
      if (trimmed.length > 0) {
        options.onCreate?.(trimmed, ev);
      }
      return;
    }
    const idx = Number(opt.dataset["optionIndex"]);
    if (Number.isInteger(idx) && idx >= 0 && idx < matches.length) {
      activeIndex = idx;
      syncActiveOptionDom(false);
      options.onSelect?.(matches[idx]!.item, ev);
    }
  });

  bag.listen(input, "input", () => {
    renderCandidates();
    options.onQueryChange?.(input.value);
  });

  bag.listen(input, "keydown", (ev: KeyboardEvent) => {
    if (isComposingKeyEvent(ev)) return;

    if (options.onKeyDown) {
      const selectedItem =
        !showingCreateOption && activeIndex >= 0 && activeIndex < matches.length
          ? matches[activeIndex]!.item
          : null;
      if (
        options.onKeyDown(ev, {
          query: input.value,
          selectedItem,
          showingCreateOption,
        })
      ) {
        return;
      }
    }

    const unmodifiedArrowDown =
      ev.key === "ArrowDown" &&
      !ev.ctrlKey &&
      !ev.metaKey &&
      !ev.altKey &&
      !ev.shiftKey;
    const ctrlN =
      ev.ctrlKey &&
      !ev.metaKey &&
      !ev.altKey &&
      !ev.shiftKey &&
      ev.key.toLowerCase() === "n";

    if (unmodifiedArrowDown || ctrlN) {
      const count = optionCount();
      if (count > 0) {
        ev.preventDefault();
        activeIndex = stepSearchPanelIndex(activeIndex, count, 1);
        syncActiveOptionDom(true);
      }
      return;
    }

    const unmodifiedArrowUp =
      ev.key === "ArrowUp" &&
      !ev.ctrlKey &&
      !ev.metaKey &&
      !ev.altKey &&
      !ev.shiftKey;
    const ctrlP =
      ev.ctrlKey &&
      !ev.metaKey &&
      !ev.altKey &&
      !ev.shiftKey &&
      ev.key.toLowerCase() === "p";

    if (unmodifiedArrowUp || ctrlP) {
      const count = optionCount();
      if (count > 0) {
        ev.preventDefault();
        activeIndex = stepSearchPanelIndex(activeIndex, count, -1);
        syncActiveOptionDom(true);
      }
      return;
    }

    if (ev.key === "Enter") {
      const trimmed = input.value.trim();
      if ((ev.ctrlKey || ev.metaKey) && options.onSecondaryAction) {
        ev.preventDefault();
        const selected =
          !showingCreateOption &&
          activeIndex >= 0 &&
          activeIndex < matches.length
            ? matches[activeIndex]!.item
            : null;
        options.onSecondaryAction(input.value, selected, ev);
        return;
      }
      if (
        enableShiftEnterCreate &&
        ev.shiftKey &&
        !ev.ctrlKey &&
        !ev.metaKey &&
        !ev.altKey &&
        allowCreate &&
        trimmed.length > 0 &&
        options.onCreate
      ) {
        ev.preventDefault();
        options.onCreate(trimmed, ev);
        return;
      }
      if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) {
        return;
      }
      if (showingCreateOption && trimmed.length > 0 && options.onCreate) {
        ev.preventDefault();
        options.onCreate(trimmed, ev);
        return;
      }
      if (
        !showingCreateOption &&
        activeIndex >= 0 &&
        activeIndex < matches.length
      ) {
        ev.preventDefault();
        options.onSelect?.(matches[activeIndex]!.item, ev);
      }
    }
  });

  // Panel-level Escape works regardless of whether focus is on input, clearBtn, or notice action.
  bag.listen(panel, "keydown", (ev: KeyboardEvent) => {
    if (ev.defaultPrevented || isComposingKeyEvent(ev)) return;
    if (
      ev.key === "Escape" &&
      !ev.ctrlKey &&
      !ev.altKey &&
      !ev.metaKey &&
      !ev.shiftKey
    ) {
      ev.preventDefault();
      options.onDismiss?.();
    }
  });

  bag.listen(clearBtn, "click", () => {
    if (input.value.length > 0) {
      input.value = "";
      renderCandidates(false);
      options.onQueryChange?.("");
      input.focus();
    } else if (clearButtonDismisses) {
      options.onDismiss?.();
    }
  });

  if (options.onDragStart) {
    const startDrag = options.onDragStart;
    const isInteractiveTarget = (target: EventTarget | null): boolean =>
      target instanceof Element &&
      target.closest(
        "input, button, select, textarea, a, [data-search-panel-slot]",
      ) !== null;
    bag.listen(footerEl, "pointerdown", (ev: PointerEvent) => {
      if (ev.button !== 0 || isInteractiveTarget(ev.target)) return;
      startDrag(ev);
    });
    bag.listen(header, "pointerdown", (ev: PointerEvent) => {
      if (ev.button !== 0 || isInteractiveTarget(ev.target)) return;
      startDrag(ev);
    });
  }

  renderCandidates();

  return {
    element: panel,
    input,
    setItems(nextItems) {
      if (bag.isDestroyed) return;
      allItems = nextItems;
      renderCandidates(true);
    },
    setQuery(nextQuery, queryOptions) {
      if (bag.isDestroyed) return;
      input.value = nextQuery.slice(0, maxQueryLength);
      renderCandidates();
      if (queryOptions?.emit) {
        options.onQueryChange?.(input.value);
      }
    },
    getQuery() {
      return input.value;
    },
    focusInput(selectAll = false) {
      if (bag.isDestroyed) return;
      input.focus();
      if (selectAll && input.value.length > 0) {
        input.select();
      }
    },
    setShortcuts(nextShortcuts) {
      if (bag.isDestroyed) return;
      renderShortcuts(nextShortcuts);
      heightObserver?.scheduleMeasure();
    },
    setNotice(notice) {
      if (bag.isDestroyed) return;
      noticeEl.replaceChildren();
      alertLiveEl.textContent = "";
      if (!notice || !notice.text) {
        noticeEl.hidden = true;
        delete noticeEl.dataset["tone"];
      } else {
        const tone = notice.tone ?? "info";
        noticeEl.dataset["tone"] = tone;
        const textSpan = doc.createElement("span");
        textSpan.className = "aui-search-panel__notice-text";
        textSpan.textContent = notice.text;
        noticeEl.append(textSpan);
        let actionBtn: HTMLButtonElement | null = null;
        if (notice.actionLabel && notice.onAction) {
          actionBtn = doc.createElement("button");
          actionBtn.type = "button";
          actionBtn.className = "aui-search-panel__notice-action";
          actionBtn.textContent = notice.actionLabel;
          const handler = notice.onAction;
          actionBtn.addEventListener("click", () => handler());
          noticeEl.append(actionBtn);
        }
        noticeEl.hidden = false;
        if (tone === "error") {
          const errText = notice.text;
          queueMicrotask(() => {
            if (!bag.isDestroyed) alertLiveEl.textContent = errText;
          });
        }
        if (notice.focusAction && actionBtn) {
          actionBtn.focus({ preventScroll: true });
        }
      }
      heightObserver?.scheduleMeasure();
    },
    measureHeight() {
      heightObserver?.measureNow();
    },
    destroy() {
      bag.destroy();
    },
  };
}
