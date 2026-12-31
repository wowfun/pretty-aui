import {
  createDisposeBag,
  getActiveElementInScope,
  isComposingKeyEvent,
  isHtmlElement,
  observeElementHeight,
  reconcileChildren,
  trackInputModality,
  type Destroyable,
  type DisposeBag,
} from "@pretty-aui/core/dom";
import {
  captureShortcutFromKeyboardEvent,
  countModifiedShortcuts,
  detectShortcutPlatform,
  filterShortcutCommands,
  findShortcutConflicts,
  formatShortcutTokens,
  normalizeShortcutBinding,
  type ShortcutCommandSpec,
  type ShortcutPlatform,
} from "@pretty-aui/core/shortcuts";
import { createIcon } from "./icons.js";

export interface ShortcutSettingsLabels {
  readonly title?: string;
  readonly closeLabel?: string;
  readonly searchPlaceholder?: string;
  readonly searchLabel?: string;
  readonly clearSearchLabel?: string;
  readonly resetAll?: string;
  readonly reset?: string;
  readonly clear?: string;
  readonly record?: string;
  readonly recordLabel?: string;
  readonly unbound?: string;
  readonly empty?: string;
  readonly saved?: string;
  readonly resetSaved?: string;
  readonly saveFailed?: string;
  readonly defaultGroup?: string;
  readonly modifierRequired?: string;
  readonly unsupportedKey?: string;
  readonly reservedKey?: string;
  readonly editCommand?: (commandLabel: string) => string;
  readonly conflictMessage?: (commandLabels: string) => string;
  readonly modifiedCount?: (count: number) => string;
}

export type ShortcutSettingsChange =
  | {
      readonly type: "set";
      readonly id: string;
      readonly binding: string | null;
    }
  | { readonly type: "reset"; readonly id: string }
  | { readonly type: "reset-all" };

export interface ShortcutSettingsSaveResult {
  readonly ok: boolean;
  readonly message?: string;
  readonly commands?: readonly ShortcutCommandSpec[];
}

export interface ShortcutSettingsSlots {
  readonly beforeShortcuts?: (host: HTMLElement) => void;
  readonly afterShortcuts?: (host: HTMLElement) => void;
}

export interface MountShortcutSettingsOptions {
  readonly container: HTMLElement;
  readonly commands: readonly ShortcutCommandSpec[];
  readonly platform?: ShortcutPlatform;
  readonly hostEnvironment?: "web" | "desktop";
  readonly theme?: "light" | "dark" | "system" | "host";
  readonly showSearch?: boolean;
  readonly groupLabels?: Readonly<Record<string, string>>;
  readonly labels?: ShortcutSettingsLabels;
  readonly slots?: ShortcutSettingsSlots;
  readonly onChange?: (
    change: ShortcutSettingsChange,
  ) =>
    | ShortcutSettingsSaveResult
    | void
    | Promise<ShortcutSettingsSaveResult | void>;
  readonly onClose?: () => void;
  readonly onHeightChange?: (height: number) => void;
  readonly onDragStart?: (event: PointerEvent) => void;
}

export interface MountedShortcutSettings extends Destroyable {
  readonly element: HTMLElement;
  readonly searchInput: HTMLInputElement | null;
  setCommands(commands: readonly ShortcutCommandSpec[]): void;
  setQuery(query: string): void;
  focusSearch(): void;
  closeEditor(): void;
  setMessage(message: string | null, tone?: "info" | "success" | "error"): void;
  measureHeight(): void;
}

export interface ShortcutSettingRowOptions {
  readonly doc?: Document;
  readonly title: string;
  readonly description?: string;
  readonly control: HTMLElement;
}

/**
 * Builds a canonical settings row for `slots.beforeShortcuts` / `slots.afterShortcuts`
 * matching the shortcut settings typography and spacing rhythm.
 */
export function createShortcutSettingRow(
  options: ShortcutSettingRowOptions,
): HTMLDivElement {
  const doc = options.doc ?? options.control.ownerDocument;
  const row = doc.createElement("div");
  row.className = "aui-shortcut-settings__setting";

  const textWrap = doc.createElement("div");
  textWrap.className = "aui-shortcut-settings__setting-text";

  const titleEl = doc.createElement("div");
  titleEl.className = "aui-shortcut-settings__setting-title";
  titleEl.textContent = options.title;
  textWrap.append(titleEl);

  if (options.description) {
    const descEl = doc.createElement("p");
    descEl.className = "aui-shortcut-settings__setting-description";
    descEl.textContent = options.description;
    textWrap.append(descEl);
  }

  const controlWrap = doc.createElement("div");
  controlWrap.className = "aui-shortcut-settings__setting-control";
  controlWrap.append(options.control);

  row.append(textWrap, controlWrap);
  return row;
}

const activeMounts = /* @__PURE__ */ new WeakMap<HTMLElement, DisposeBag>();
const docCounters = /* @__PURE__ */ new WeakMap<Document, number>();

function nextInstanceId(doc: Document): number {
  const next = (docCounters.get(doc) ?? 0) + 1;
  docCounters.set(doc, next);
  return next;
}

function renderKeyBadgeContent(
  doc: Document,
  target: HTMLElement,
  tokens: readonly string[],
  platform: ShortcutPlatform,
): void {
  target.replaceChildren();
  for (let i = 0; i < tokens.length; i += 1) {
    if (i > 0 && platform !== "macos") {
      const sep = doc.createElement("span");
      sep.className = "aui-shortcut-settings__key-sep";
      sep.setAttribute("aria-hidden", "true");
      sep.textContent = "+";
      target.append(sep);
    }
    const cap = doc.createElement("kbd");
    cap.className = "aui-shortcut-settings__key-cap";
    cap.textContent = tokens[i]!;
    target.append(cap);
  }
}

/**
 * Mounts a DeepSeek-style searchable shortcut settings panel with grouped command rows,
 * hover/focus-revealed edit icons, inline keybinding recorder with conflict checks,
 * optional host setting slots, and rAF-coalesced automatic height reporting.
 */
export function mountShortcutSettings(
  options: MountShortcutSettingsOptions,
): MountedShortcutSettings {
  const { container } = options;
  activeMounts.get(container)?.destroy();
  const bag = createDisposeBag();
  activeMounts.set(container, bag);

  const doc = container.ownerDocument;
  const instanceId = nextInstanceId(doc);
  const headingId = `aui-shortcut-settings-title-${instanceId}`;
  const feedbackId = `aui-shortcut-settings-feedback-${instanceId}`;
  const platform = options.platform ?? detectShortcutPlatform();
  const showSearch = options.showSearch ?? true;
  const labels = options.labels ?? {};
  const groupLabels = options.groupLabels ?? {};

  bag.add(trackInputModality(container));

  let commands: readonly ShortcutCommandSpec[] = [...options.commands];
  let commandsVersion = 0;
  let query = "";
  let editingId: string | null = null;
  let editorInvalid = false;
  let busy = false;
  let activeRecorderBtn: HTMLButtonElement | null = null;
  let outsideClickCleanup: (() => void) | null = null;

  const panel = doc.createElement("section");
  panel.className = "aui-root aui-shortcut-settings";
  panel.setAttribute("aria-labelledby", headingId);
  panel.dataset["shortcutSettings"] = "true";
  if (options.theme) {
    panel.dataset["auiTheme"] = options.theme;
  }

  // Header
  const header = doc.createElement("header");
  header.className = "aui-shortcut-settings__header";
  header.dataset["shortcutSettingsHeader"] = "true";
  if (options.onDragStart) {
    header.dataset["draggable"] = "true";
  }

  const titleEl = doc.createElement("h2");
  titleEl.id = headingId;
  titleEl.className = "aui-shortcut-settings__title";
  titleEl.textContent = labels.title ?? "Keyboard shortcuts";

  const closeBtn = doc.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "aui-shortcut-settings__close";
  closeBtn.dataset["shortcutSettingsClose"] = "true";
  closeBtn.setAttribute("data-tauri-drag-region", "false");
  closeBtn.setAttribute("aria-label", labels.closeLabel ?? "Close settings");
  closeBtn.append(createIcon({ doc, name: "close", size: 14 }));

  header.append(titleEl, closeBtn);
  panel.append(header);

  // Optional Search bar
  let searchInput: HTMLInputElement | null = null;
  let clearSearchBtn: HTMLButtonElement | null = null;
  if (showSearch) {
    const searchRow = doc.createElement("div");
    searchRow.className = "aui-shortcut-settings__search-row";

    const searchField = doc.createElement("div");
    searchField.className = "aui-shortcut-settings__search-field";
    searchField.setAttribute("role", "search");
    searchField.setAttribute(
      "aria-label",
      labels.searchLabel ?? "Search shortcuts",
    );

    const searchIcon = createIcon({
      doc,
      name: "search",
      size: 14,
      className: "aui-shortcut-settings__search-icon",
    });

    searchInput = doc.createElement("input");
    searchInput.type = "search";
    searchInput.className = "aui-shortcut-settings__search";
    searchInput.dataset["shortcutSettingsSearch"] = "true";
    searchInput.dataset["auiFocusSuppress"] = "true";
    searchInput.placeholder = labels.searchPlaceholder ?? "Search shortcuts…";
    searchInput.setAttribute(
      "aria-label",
      labels.searchLabel ?? "Search shortcuts",
    );

    clearSearchBtn = doc.createElement("button");
    clearSearchBtn.type = "button";
    clearSearchBtn.className = "aui-shortcut-settings__clear-search";
    clearSearchBtn.dataset["shortcutSettingsClearSearch"] = "true";
    clearSearchBtn.setAttribute(
      "aria-label",
      labels.clearSearchLabel ?? "Clear search",
    );
    clearSearchBtn.hidden = true;
    clearSearchBtn.append(createIcon({ doc, name: "close", size: 10 }));

    searchField.append(searchIcon, searchInput, clearSearchBtn);
    searchRow.append(searchField);
    panel.append(searchRow);
  }

  // Single transient status / error feedback strip (referenced by recorder via aria-describedby)
  // Keep role/aria-live stable; announce errors via a dedicated persistent assertive live region.
  const feedbackEl = doc.createElement("div");
  feedbackEl.id = feedbackId;
  feedbackEl.className = "aui-shortcut-settings__feedback";
  feedbackEl.dataset["shortcutSettingsFeedback"] = "true";
  feedbackEl.hidden = true;
  feedbackEl.setAttribute("role", "status");
  feedbackEl.setAttribute("aria-live", "polite");
  feedbackEl.setAttribute("aria-atomic", "true");

  const alertLiveEl = doc.createElement("span");
  alertLiveEl.className = "aui-sr-only";
  alertLiveEl.setAttribute("role", "alert");
  alertLiveEl.setAttribute("aria-live", "assertive");
  alertLiveEl.setAttribute("aria-atomic", "true");
  panel.append(feedbackEl, alertLiveEl);

  // Scrollable content body
  const listWrap = doc.createElement("div");
  listWrap.className = "aui-shortcut-settings__list";
  listWrap.dataset["shortcutSettingsList"] = "true";

  const beforeSlot = doc.createElement("div");
  beforeSlot.className = "aui-shortcut-settings__slot";
  beforeSlot.dataset["shortcutSettingsSlot"] = "before";

  const groupsHost = doc.createElement("div");
  groupsHost.dataset["shortcutSettingsGroups"] = "true";

  const afterSlot = doc.createElement("div");
  afterSlot.className = "aui-shortcut-settings__slot";
  afterSlot.dataset["shortcutSettingsSlot"] = "after";

  listWrap.append(beforeSlot, groupsHost, afterSlot);
  panel.append(listWrap);

  // Footer: Reset all + modified count
  const footer = doc.createElement("footer");
  footer.className = "aui-shortcut-settings__footer";
  footer.dataset["shortcutSettingsFooter"] = "true";

  const resetAllBtn = doc.createElement("button");
  resetAllBtn.type = "button";
  resetAllBtn.className = "aui-shortcut-settings__reset-all";
  resetAllBtn.dataset["shortcutSettingsResetAll"] = "true";
  resetAllBtn.append(
    createIcon({ doc, name: "retry", size: 12 }),
    doc.createTextNode(labels.resetAll ?? "Reset all"),
  );

  const modifiedEl = doc.createElement("span");
  modifiedEl.className = "aui-shortcut-settings__modified-count";
  modifiedEl.dataset["shortcutSettingsModified"] = "true";
  modifiedEl.hidden = true;

  footer.append(resetAllBtn, modifiedEl);
  panel.append(footer);

  container.replaceChildren(panel);
  options.slots?.beforeShortcuts?.(beforeSlot);
  options.slots?.afterShortcuts?.(afterSlot);

  const detachOutsideClick = (): void => {
    if (outsideClickCleanup) {
      outsideClickCleanup();
      outsideClickCleanup = null;
    }
  };

  bag.add(() => {
    detachOutsideClick();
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

  const syncOutsideClickListener = (): void => {
    if (editingId === null) {
      detachOutsideClick();
      return;
    }
    if (outsideClickCleanup) return;
    const onDocPointerDown = (ev: PointerEvent): void => {
      if (editingId === null || busy) return;
      const path = ev.composedPath();
      const boundary = path.indexOf(panel);
      for (let i = 0; i < boundary; i++) {
        const node = path[i];
        if (
          isHtmlElement(node) &&
          node.matches(
            'button, input, select, textarea, label, a, [contenteditable="true"], [data-shortcut-editor]',
          )
        )
          return;
      }
      handleCloseEditor(false);
    };
    doc.addEventListener("pointerdown", onDocPointerDown, true);
    outsideClickCleanup = () => {
      doc.removeEventListener("pointerdown", onDocPointerDown, true);
    };
  };

  const setBannerMessage = (
    message: string | null,
    tone: "info" | "success" | "error" = "info",
    scheduleResize = true,
  ): void => {
    alertLiveEl.textContent = "";
    if (!message) {
      feedbackEl.hidden = true;
      feedbackEl.textContent = "";
      delete feedbackEl.dataset["tone"];
    } else {
      feedbackEl.hidden = false;
      feedbackEl.textContent = message;
      feedbackEl.dataset["tone"] = tone;
      if (tone === "error") {
        queueMicrotask(() => {
          if (!bag.isDestroyed) alertLiveEl.textContent = message;
        });
      }
    }
    if (scheduleResize) {
      heightObserver?.scheduleMeasure();
    }
  };

  const focusRowTrigger = (id: string | null): void => {
    if (!id) return;
    const trigger = Array.from(
      groupsHost.querySelectorAll<HTMLButtonElement>(
        "[data-shortcut-row-trigger]",
      ),
    ).find((el) => el.dataset["shortcutRowTrigger"] === id);
    if (trigger) {
      trigger.focus({ preventScroll: true });
    } else if (searchInput) {
      searchInput.focus({ preventScroll: true });
    } else {
      closeBtn.focus({ preventScroll: true });
    }
  };

  const applyLocalChange = (change: ShortcutSettingsChange): void => {
    if (change.type === "set") {
      commands = commands.map((cmd) =>
        cmd.id === change.id ? { ...cmd, binding: change.binding } : cmd,
      );
    } else if (change.type === "reset") {
      commands = commands.map((cmd) =>
        cmd.id === change.id ? { ...cmd, binding: cmd.defaultBinding } : cmd,
      );
    } else {
      commands = commands.map((cmd) =>
        cmd.editable === false ? cmd : { ...cmd, binding: cmd.defaultBinding },
      );
    }
  };

  const markControlsBusyInPlace = (): void => {
    const active = getActiveElementInScope(groupsHost);
    for (const btn of groupsHost.querySelectorAll<HTMLButtonElement>(
      "button",
    )) {
      if (active === btn) {
        btn.setAttribute("aria-disabled", "true");
        btn.setAttribute("aria-busy", "true");
      } else {
        btn.disabled = true;
      }
    }
    syncFooter();
  };

  const clearControlsBusyInPlace = (): void => {
    for (const btn of groupsHost.querySelectorAll<HTMLButtonElement>(
      "button",
    )) {
      btn.removeAttribute("aria-disabled");
      btn.removeAttribute("aria-busy");
      if (btn.dataset["shortcutAction"] !== "reset") {
        btn.disabled = false;
      }
    }
  };

  const commitChange = async (
    change: ShortcutSettingsChange,
  ): Promise<void> => {
    if (busy || bag.isDestroyed) return;
    const targetId = change.type === "reset-all" ? null : change.id;
    const startVersion = commandsVersion;
    busy = true;
    editorInvalid = false;
    // Disable controls in place during the save instead of tearing down DOM & dropping focus.
    markControlsBusyInPlace();
    try {
      const result = options.onChange
        ? await options.onChange(change)
        : undefined;
      if (bag.isDestroyed) return;
      if (result && !result.ok) {
        const errMsg =
          result.message ?? labels.saveFailed ?? "Unable to save shortcut.";
        editorInvalid = true;
        setBannerMessage(errMsg, "error", false);
        return;
      }
      if (result && result.commands) {
        commands = [...result.commands];
      } else if (commandsVersion === startVersion) {
        // Apply locally only if the host did not already push authoritative state via setCommands().
        applyLocalChange(change);
      }
      editingId = null;
      editorInvalid = false;
      const successMessage = result ? result.message : undefined;
      const successText =
        successMessage ??
        (change.type === "reset-all"
          ? (labels.resetSaved ?? "Shortcuts reset to defaults.")
          : (labels.saved ?? "Shortcut updated."));
      setBannerMessage(successText, "success", false);
    } catch (err) {
      if (bag.isDestroyed) return;
      const errMsg =
        err instanceof Error
          ? err.message
          : (labels.saveFailed ?? "Unable to save shortcut.");
      editorInvalid = true;
      setBannerMessage(errMsg, "error", false);
    } finally {
      if (!bag.isDestroyed) {
        busy = false;
        clearControlsBusyInPlace();
        renderRows();
        if (editingId !== null && activeRecorderBtn) {
          activeRecorderBtn.focus({ preventScroll: true });
        } else if (targetId) {
          focusRowTrigger(targetId);
        } else if (change.type === "reset-all") {
          if (!resetAllBtn.disabled) {
            resetAllBtn.focus({ preventScroll: true });
          } else if (searchInput) {
            searchInput.focus({ preventScroll: true });
          } else {
            closeBtn.focus({ preventScroll: true });
          }
        }
      }
    }
  };

  const handleCloseEditor = (restoreFocus = true): void => {
    if (editingId === null) return;
    const closedId = editingId;
    editingId = null;
    editorInvalid = false;
    activeRecorderBtn = null;
    renderRows();
    if (restoreFocus) {
      focusRowTrigger(closedId);
    }
  };

  const handleClosePanel = (): void => {
    if (editingId !== null && !busy) {
      handleCloseEditor(true);
      return;
    }
    options.onClose?.();
  };

  const syncFooter = (): void => {
    const modified = countModifiedShortcuts(commands, platform);
    resetAllBtn.disabled = busy || modified === 0;
    if (modified > 0) {
      modifiedEl.hidden = false;
      modifiedEl.textContent = labels.modifiedCount
        ? labels.modifiedCount(modified)
        : `${modified} modified`;
    } else {
      modifiedEl.hidden = true;
      modifiedEl.textContent = "";
    }
  };

  interface CachedShortcutRow {
    readonly li: HTMLLIElement;
    sig: string;
    recorderBtn: HTMLButtonElement | null;
  }
  interface CachedShortcutGroup {
    readonly section: HTMLElement;
    readonly heading: HTMLHeadingElement;
    readonly ul: HTMLUListElement;
  }
  const rowCache = new Map<string, CachedShortcutRow>();
  const groupCache = new Map<string, CachedShortcutGroup>();
  let emptyEl: HTMLParagraphElement | null = null;

  const createBindingBadgeElement = (
    tokens: readonly string[],
    fixed: boolean,
  ): HTMLSpanElement => {
    if (tokens.length === 0) {
      const unbound = doc.createElement("span");
      unbound.className = "aui-shortcut-settings__unbound";
      unbound.textContent = labels.unbound ?? "Unbound";
      return unbound;
    }
    const badge = doc.createElement("span");
    badge.className = "aui-shortcut-settings__key-badge";
    if (fixed) badge.dataset["fixed"] = "true";
    renderKeyBadgeContent(doc, badge, tokens, platform);
    return badge;
  };

  const buildCommandWrap = (cmd: ShortcutCommandSpec): HTMLSpanElement => {
    const commandWrap = doc.createElement("span");
    commandWrap.className = "aui-shortcut-settings__command";
    const labelSpan = doc.createElement("span");
    labelSpan.className = "aui-shortcut-settings__command-label";
    labelSpan.textContent = cmd.label;
    commandWrap.append(labelSpan);

    if (cmd.description) {
      const metaSpan = doc.createElement("span");
      metaSpan.className = "aui-shortcut-settings__command-meta";
      metaSpan.textContent = cmd.description;
      commandWrap.append(metaSpan);
    }
    return commandWrap;
  };

  const populateCommandRow = (
    li: HTMLLIElement,
    cmd: ShortcutCommandSpec,
    isEditable: boolean,
    isEditing: boolean,
  ): HTMLButtonElement | null => {
    li.replaceChildren();
    let recorderBtn: HTMLButtonElement | null = null;

    if (isEditable && !isEditing) {
      // Single semantic button per row avoids duplicate screen-reader announcements.
      const rowBtn = doc.createElement("button");
      rowBtn.type = "button";
      rowBtn.className = "aui-shortcut-settings__row-trigger";
      rowBtn.dataset["shortcutRowTrigger"] = cmd.id;
      rowBtn.disabled = busy;

      const tokens = formatShortcutTokens(cmd.binding, platform);
      const bindingSummary =
        tokens.length === 0 ? (labels.unbound ?? "Unbound") : tokens.join(" ");
      const baseEditLabel = labels.editCommand
        ? labels.editCommand(cmd.label)
        : `Edit shortcut for ${cmd.label}`;
      rowBtn.setAttribute("aria-label", `${baseEditLabel} (${bindingSummary})`);

      const bindingWrap = doc.createElement("span");
      bindingWrap.className = "aui-shortcut-settings__binding";
      bindingWrap.setAttribute("aria-hidden", "true");

      const actionsSpan = doc.createElement("span");
      actionsSpan.className = "aui-shortcut-settings__row-actions";
      actionsSpan.append(createIcon({ doc, name: "edit", size: 12 }));
      bindingWrap.append(actionsSpan, createBindingBadgeElement(tokens, false));

      rowBtn.append(buildCommandWrap(cmd), bindingWrap);
      rowBtn.addEventListener("click", () => {
        editingId = cmd.id;
        editorInvalid = false;
        setBannerMessage(null, "info", false);
        renderRows();
        activeRecorderBtn?.focus({ preventScroll: true });
      });
      li.append(rowBtn);
    } else {
      const rowBody = doc.createElement("div");
      rowBody.className = "aui-shortcut-settings__row-body";
      rowBody.append(buildCommandWrap(cmd));

      const bindingWrap = doc.createElement("div");
      bindingWrap.className = "aui-shortcut-settings__binding";

      if (isEditing) {
        bindingWrap.dataset["editing"] = "true";
        const editor = doc.createElement("div");
        editor.className = "aui-shortcut-settings__editor";
        editor.setAttribute("role", "group");
        editor.setAttribute("aria-label", cmd.label);
        editor.dataset["shortcutEditor"] = cmd.id;

        const controls = doc.createElement("div");
        controls.className = "aui-shortcut-settings__editor-controls";

        const normalizedCurrent = normalizeShortcutBinding(
          cmd.binding,
          platform,
        );
        const normalizedDefault = normalizeShortcutBinding(
          cmd.defaultBinding,
          platform,
        );

        const resetBtn = doc.createElement("button");
        resetBtn.type = "button";
        resetBtn.className = "aui-shortcut-settings__inline-action";
        resetBtn.dataset["shortcutAction"] = "reset";
        resetBtn.textContent = labels.reset ?? "Reset";
        resetBtn.disabled = busy || normalizedCurrent === normalizedDefault;
        resetBtn.addEventListener("click", () => {
          void commitChange({ type: "reset", id: cmd.id });
        });
        controls.append(resetBtn);

        if (cmd.binding !== null && cmd.allowClear !== false) {
          const clearBtn = doc.createElement("button");
          clearBtn.type = "button";
          clearBtn.className = "aui-shortcut-settings__inline-action";
          clearBtn.dataset["shortcutAction"] = "clear";
          clearBtn.textContent = labels.clear ?? "Clear";
          clearBtn.disabled = busy;
          clearBtn.addEventListener("click", () => {
            void commitChange({ type: "set", id: cmd.id, binding: null });
          });
          controls.append(clearBtn);
        }

        recorderBtn = doc.createElement("button");
        recorderBtn.type = "button";
        recorderBtn.className = "aui-shortcut-settings__recorder";
        recorderBtn.dataset["shortcutRecorder"] = cmd.id;
        recorderBtn.disabled = busy;
        recorderBtn.setAttribute(
          "aria-label",
          labels.recordLabel ?? `Record shortcut for ${cmd.label}`,
        );
        if (editorInvalid) {
          recorderBtn.dataset["invalid"] = "true";
          recorderBtn.setAttribute("aria-invalid", "true");
          recorderBtn.setAttribute("aria-describedby", feedbackId);
        }
        recorderBtn.textContent = labels.record ?? "Press keys…";
        const boundRecorder = recorderBtn;
        boundRecorder.addEventListener("click", () => {
          if (busy) return;
          editorInvalid = false;
          setBannerMessage(null);
          delete boundRecorder.dataset["invalid"];
          boundRecorder.removeAttribute("aria-invalid");
          boundRecorder.removeAttribute("aria-describedby");
        });
        boundRecorder.addEventListener("keydown", (ev: KeyboardEvent) => {
          if (isComposingKeyEvent(ev)) return;
          if (
            ev.key === "Escape" &&
            !ev.ctrlKey &&
            !ev.altKey &&
            !ev.metaKey &&
            !ev.shiftKey
          ) {
            ev.preventDefault();
            ev.stopPropagation();
            handleCloseEditor(true);
            return;
          }
          // Allow both Tab and Shift+Tab for WCAG forward/backward focus traversal.
          if (ev.key === "Tab" && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
            return;
          }

          if (busy) return;
          ev.preventDefault();
          ev.stopPropagation();

          const captured = captureShortcutFromKeyboardEvent(ev, {
            requireModifier: cmd.requireModifier ?? false,
            platform,
            ...(options.hostEnvironment !== undefined
              ? { hostEnvironment: options.hostEnvironment }
              : {}),
          });
          if (captured.status === "ignore") return;
          if (captured.status === "invalid") {
            const reasonText =
              captured.reason === "modifier-required"
                ? (labels.modifierRequired ??
                  "Include a modifier key (Ctrl, Alt, Shift, or Meta).")
                : captured.reason === "reserved-key"
                  ? (labels.reservedKey ?? "This key is reserved.")
                  : (labels.unsupportedKey ?? "Unsupported key.");
            editorInvalid = true;
            setBannerMessage(reasonText, "error", false);
            renderRows();
            activeRecorderBtn?.focus({ preventScroll: true });
            return;
          }

          const conflicts = findShortcutConflicts(
            commands,
            cmd.id,
            captured.binding,
            platform,
          );
          if (conflicts.length > 0) {
            const conflictNames = conflicts.map((c) => c.label).join(", ");
            const conflictText = labels.conflictMessage
              ? labels.conflictMessage(conflictNames)
              : `Already assigned to ${conflictNames}.`;
            editorInvalid = true;
            setBannerMessage(conflictText, "error", false);
            renderRows();
            activeRecorderBtn?.focus({ preventScroll: true });
            return;
          }

          void commitChange({
            type: "set",
            id: cmd.id,
            binding: captured.binding,
          });
        });
        controls.append(recorderBtn);
        editor.append(controls);
        bindingWrap.append(editor);
      } else {
        const tokens = formatShortcutTokens(cmd.binding, platform);
        bindingWrap.append(createBindingBadgeElement(tokens, true));
      }

      rowBody.append(bindingWrap);
      li.append(rowBody);
    }

    return recorderBtn;
  };

  const renderRows = (): void => {
    if (bag.isDestroyed) return;
    activeRecorderBtn = null;
    if (clearSearchBtn) {
      clearSearchBtn.hidden = query.length === 0;
    }

    const filtered = filterShortcutCommands(commands, query, platform);
    // Clear stale editingId if the command was removed, made read-only, or filtered out.
    if (
      editingId !== null &&
      !filtered.some((cmd) => cmd.id === editingId && cmd.editable !== false)
    ) {
      editingId = null;
      editorInvalid = false;
    }
    syncOutsideClickListener();

    if (filtered.length === 0) {
      rowCache.clear();
      groupCache.clear();
      if (!emptyEl) {
        emptyEl = doc.createElement("p");
        emptyEl.className = "aui-shortcut-settings__empty";
        emptyEl.setAttribute("role", "status");
        emptyEl.textContent = labels.empty ?? "No matching shortcuts.";
      }
      reconcileChildren(groupsHost, [emptyEl]);
      syncFooter();
      heightObserver?.scheduleMeasure();
      return;
    }

    const groupOrder: string[] = [];
    for (const cmd of commands) {
      const gk = cmd.group ?? "default";
      if (!groupOrder.includes(gk)) groupOrder.push(gk);
    }

    const grouped = new Map<string, ShortcutCommandSpec[]>();
    for (const gk of groupOrder) {
      grouped.set(gk, []);
    }
    for (const cmd of filtered) {
      const groupKey = cmd.group ?? "default";
      let bucket = grouped.get(groupKey);
      if (!bucket) {
        bucket = [];
        grouped.set(groupKey, bucket);
      }
      bucket.push(cmd);
    }
    for (const [groupKey, bucket] of grouped) {
      if (bucket.length === 0) grouped.delete(groupKey);
    }

    const showGroupHeadings =
      grouped.size > 1 || (grouped.size === 1 && !grouped.has("default"));

    const keepGroupKeys = new Set<string>();
    const keepRowIds = new Set<string>();
    const desiredSections: HTMLElement[] = [];

    for (const [groupKey, groupRows] of grouped.entries()) {
      keepGroupKeys.add(groupKey);
      const groupTitle = Object.prototype.hasOwnProperty.call(
        groupLabels,
        groupKey,
      )
        ? groupLabels[groupKey]!
        : groupKey === "default"
          ? (labels.defaultGroup ?? "General")
          : groupKey;

      let groupDom = groupCache.get(groupKey);
      if (!groupDom) {
        const section = doc.createElement("section");
        section.className = "aui-shortcut-settings__group";
        const heading = doc.createElement("h3");
        heading.className = "aui-shortcut-settings__group-title";
        const ul = doc.createElement("ul");
        ul.className = "aui-shortcut-settings__rows";
        section.append(heading, ul);
        groupDom = { section, heading, ul };
        groupCache.set(groupKey, groupDom);
      }

      if (showGroupHeadings) {
        groupDom.section.setAttribute("aria-label", groupTitle);
        groupDom.heading.hidden = false;
        if (groupDom.heading.textContent !== groupTitle) {
          groupDom.heading.textContent = groupTitle;
        }
      } else {
        groupDom.section.removeAttribute("aria-label");
        groupDom.heading.hidden = true;
      }

      const desiredRows: HTMLLIElement[] = [];
      for (const cmd of groupRows) {
        keepRowIds.add(cmd.id);
        const isEditable = cmd.editable !== false;
        const isEditing = isEditable && editingId === cmd.id;
        const sig = `${cmd.label}\0${cmd.description ?? ""}\0${cmd.binding ?? ""}\0${cmd.defaultBinding ?? ""}\0${isEditable}\0${cmd.allowClear !== false}\0${Boolean(cmd.requireModifier)}\0${isEditing}\0${busy}\0${isEditing ? editorInvalid : false}`;
        let cached = rowCache.get(cmd.id);
        if (!cached) {
          const li = doc.createElement("li");
          li.className = "aui-shortcut-settings__row";
          li.dataset["shortcutId"] = cmd.id;
          const recorderBtn = populateCommandRow(
            li,
            cmd,
            isEditable,
            isEditing,
          );
          cached = { li, sig, recorderBtn };
          rowCache.set(cmd.id, cached);
        } else if (cached.sig !== sig) {
          cached.sig = sig;
          cached.recorderBtn = populateCommandRow(
            cached.li,
            cmd,
            isEditable,
            isEditing,
          );
        }
        if (isEditing && cached.recorderBtn) {
          activeRecorderBtn = cached.recorderBtn;
        }
        desiredRows.push(cached.li);
      }

      reconcileChildren(groupDom.ul, desiredRows);
      desiredSections.push(groupDom.section);
    }

    for (const id of Array.from(rowCache.keys())) {
      if (!keepRowIds.has(id)) rowCache.delete(id);
    }
    for (const key of Array.from(groupCache.keys())) {
      if (!keepGroupKeys.has(key)) groupCache.delete(key);
    }

    reconcileChildren(groupsHost, desiredSections);
    syncFooter();
    heightObserver?.scheduleMeasure();
  };

  bag.listen(closeBtn, "click", handleClosePanel);
  bag.listen(resetAllBtn, "click", () => {
    editingId = null;
    editorInvalid = false;
    void commitChange({ type: "reset-all" });
  });
  bag.listen(panel, "keydown", (ev: KeyboardEvent) => {
    if (isComposingKeyEvent(ev)) return;
    if (
      ev.key === "Escape" &&
      !ev.ctrlKey &&
      !ev.altKey &&
      !ev.metaKey &&
      !ev.shiftKey
    ) {
      ev.preventDefault();
      ev.stopPropagation();
      handleClosePanel();
    }
  });
  if (options.onDragStart) {
    const startDrag = options.onDragStart;
    bag.listen(header, "pointerdown", (ev: PointerEvent) => {
      if (ev.button !== 0) return;
      if (
        ev.target instanceof Element &&
        ev.target.closest("button") !== null
      ) {
        return;
      }
      startDrag(ev);
    });
  }
  if (searchInput) {
    const inp = searchInput;
    bag.listen(inp, "input", () => {
      query = inp.value;
      renderRows();
    });
  }
  if (clearSearchBtn && searchInput) {
    const inp = searchInput;
    bag.listen(clearSearchBtn, "click", () => {
      query = "";
      inp.value = "";
      renderRows();
      inp.focus();
    });
  }

  renderRows();

  return {
    element: panel,
    searchInput,
    setCommands(nextCommands) {
      if (bag.isDestroyed) return;
      commandsVersion += 1;
      commands = [...nextCommands];
      renderRows();
    },
    setQuery(nextQuery) {
      if (bag.isDestroyed) return;
      query = nextQuery;
      if (searchInput) {
        searchInput.value = nextQuery;
      }
      renderRows();
    },
    focusSearch() {
      if (bag.isDestroyed) return;
      if (searchInput) {
        searchInput.focus({ preventScroll: true });
      } else {
        closeBtn.focus({ preventScroll: true });
      }
    },
    closeEditor() {
      if (bag.isDestroyed) return;
      handleCloseEditor(true);
    },
    setMessage(message, tone = "info") {
      if (bag.isDestroyed) return;
      setBannerMessage(message, tone);
    },
    measureHeight() {
      heightObserver?.measureNow();
    },
    destroy() {
      bag.destroy();
    },
  };
}
