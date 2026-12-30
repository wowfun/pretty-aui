import {
  createDisposeBag,
  getOwnerDocument,
  getOwnerWindow,
  isCoarsePointer,
  isComposingKeyEvent,
  setInlineStyle,
  type Destroyable,
  type DisposeBag,
} from "./dom-base.js";
import { syncPortalTheme } from "./portal-theme.js";
import {
  createFocusController,
  createRovingFocus,
  type FocusController,
  type FocusTabMode,
} from "./focus.js";
import { registerLayer, type LayerHandle } from "./layers.js";
import {
  bindNativeDialog,
  createDialogContentSlot,
  type DialogBehaviorHandle,
  type NativeDialogBehaviorOptions,
  type OverlayCloseReason,
} from "./native-dialog.js";
import {
  createPointerCorridor,
  trackPosition,
  type LogicalSide,
  type PlacementAlign,
  type PointerCorridorHandle,
  type PointerCorridorOptions,
  type PositionTracker,
} from "./position.js";
import { lockScrollContainer } from "./scrollbar.js";

export {
  bindNativeDialog,
  createPointerCorridor,
  type DialogBehaviorHandle,
  type NativeDialogBehaviorOptions,
  type OverlayCloseReason,
  type PointerCorridorHandle,
  type PointerCorridorOptions,
};

const modalStacks = /* @__PURE__ */ new WeakMap<Document, FocusController[]>();

function pushModalFocus(doc: Document, focus: FocusController): () => void {
  let stack = modalStacks.get(doc);
  if (!stack) {
    stack = [];
    modalStacks.set(doc, stack);
  }
  stack[stack.length - 1]?.suspend();
  stack.push(focus);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const s = modalStacks.get(doc);
    if (!s) return;
    const idx = s.indexOf(focus);
    if (idx !== -1) s.splice(idx, 1);
    s[s.length - 1]?.resume();
  };
}

export interface DialogBehaviorOptions {
  dialog: HTMLElement;
  backdrop?: HTMLElement | null;
  contentHost?: HTMLElement | null;
  template?: HTMLTemplateElement | null;
  movableContent?: HTMLElement | null;
  triggers?: readonly HTMLElement[];
  closeButtons?: readonly HTMLElement[];
  modal?: boolean;
  closeOnEscape?: boolean;
  closeOnBackdrop?: boolean;
  scrollContainer?: HTMLElement | null;
  initialFocus?: HTMLElement | (() => HTMLElement | null) | "none" | null;
  finalFocus?: HTMLElement | (() => HTMLElement | null) | null;
  onOpenChange?: (open: boolean, reason?: OverlayCloseReason) => void;
}

export function bindDialogBehavior(
  options: DialogBehaviorOptions,
): DialogBehaviorHandle {
  const { dialog } = options;
  const modal = options.modal ?? true;
  const doc = getOwnerDocument(dialog);
  const bag = createDisposeBag();
  const isNative = dialog.tagName === "DIALOG";

  if (!isNative) {
    if (!dialog.hasAttribute("role")) dialog.setAttribute("role", "dialog");
    if (modal) dialog.setAttribute("aria-modal", "true");
  }

  let session: DisposeBag | null = null;
  let isOpen = isNative
    ? (dialog as HTMLDialogElement).open
    : !dialog.hidden && dialog.dataset["open"] === "true";
  const contentSlot = createDialogContentSlot(
    doc,
    options.contentHost ?? dialog,
    options.template,
    options.movableContent,
  );

  const syncTriggers = (exp: boolean) => {
    for (const t of options.triggers ?? []) {
      t.setAttribute("aria-expanded", String(exp));
    }
  };

  const restoreMovableContent = () => contentSlot.restore();

  const closeImpl = (reason: OverlayCloseReason, emit: boolean) => {
    if (!isOpen) return;
    isOpen = false;
    if (isNative) {
      const nd = dialog as HTMLDialogElement;
      if (nd.open) {
        nd.close?.();
        if (nd.open) nd.removeAttribute("open");
      }
      nd.returnValue = "";
    } else {
      dialog.hidden = true;
    }
    restoreMovableContent();
    const cur = session;
    session = null;
    cur?.destroy();
    dialog.dataset["open"] = "false";
    if (options.backdrop && options.backdrop !== dialog) {
      options.backdrop.hidden = true;
      options.backdrop.dataset["open"] = "false";
    }
    syncTriggers(false);
    if (emit) options.onOpenChange?.(false, reason);
  };

  const open = (opener?: HTMLElement | null) => {
    if (isOpen || bag.isDestroyed) return;
    isOpen = true;
    const s = createDisposeBag();
    session = s;
    const themeSource = opener ?? options.triggers?.[0] ?? null;
    if (themeSource?.isConnected) {
      s.add(
        syncPortalTheme(
          themeSource,
          dialog,
          options.backdrop !== dialog ? options.backdrop : undefined,
        ),
      );
    }

    contentSlot.mount();

    if (options.backdrop && options.backdrop !== dialog) {
      options.backdrop.hidden = false;
      options.backdrop.dataset["open"] = "true";
    }
    dialog.hidden = false;
    dialog.dataset["open"] = "true";

    if (isNative) {
      const nd = dialog as HTMLDialogElement;
      if (!nd.open) {
        if (modal && typeof nd.showModal === "function") nd.showModal();
        else if (typeof nd.show === "function") nd.show();
        else nd.setAttribute("open", "");
      }
    }
    if (modal && options.scrollContainer) {
      s.add(lockScrollContainer({ scrollContainer: options.scrollContainer }));
    }
    s.add(
      registerLayer({
        surface: dialog,
        backdrop: options.backdrop ?? (isNative ? dialog : null),
        anchors: opener ? [opener] : [],
        modal,
        closeOnEscape: options.closeOnEscape ?? true,
        closeOnOutsidePress: options.closeOnBackdrop ?? true,
        onDismiss: (r) => closeImpl(r, true),
      }),
    );
    const focus = createFocusController({
      container: dialog,
      mode: modal ? "trap" : "native",
      opener: opener ?? null,
      initialFocus: options.initialFocus ?? null,
      finalFocus: options.finalFocus ?? null,
      restoreFocusOnDestroy: true,
    });
    if (modal) s.add(pushModalFocus(doc, focus));
    s.add(focus);
    syncTriggers(true);
    focus.focusInitial();
    options.onOpenChange?.(true);
  };

  if (isNative) {
    bag.listen(dialog, "cancel", (e: Event) => e.preventDefault());
    bag.listen(dialog, "close", () => {
      (dialog as HTMLDialogElement).returnValue = "";
      if (isOpen) closeImpl("programmatic", true);
    });
  }
  for (const t of options.triggers ?? []) {
    bag.listen(t, "click", () =>
      isOpen ? closeImpl("trigger-toggle", true) : open(t),
    );
  }
  for (const b of options.closeButtons ?? []) {
    bag.listen(b, "click", () => closeImpl("close-button", true));
  }
  syncTriggers(isOpen);

  return {
    get isOpen() {
      return isOpen;
    },
    open,
    close: (r = "programmatic") => closeImpl(r, true),
    restoreMovableContent,
    destroy() {
      closeImpl("programmatic", false);
      bag.destroy();
    },
  };
}

function mountOverlaySurface(
  resolveMountHost: (() => ParentNode) | undefined,
  surface: HTMLElement,
  backdrop?: HTMLElement | null,
): void {
  if (!resolveMountHost) return;
  const host = resolveMountHost();
  if (surface.parentNode !== host) host.appendChild(surface);
  if (backdrop && backdrop.parentNode !== host) surface.before(backdrop);
}

export interface PopoverBehaviorOptions {
  /** When supplied, move the surface to this parent just before opening. */
  resolveMountHost?: () => ParentNode;
  trigger: HTMLElement;
  surface: HTMLElement;
  closeButtons?: readonly HTMLElement[];
  side?: LogicalSide;
  align?: PlacementAlign;
  sideOffset?: number;
  collisionPadding?: number;
  observeMutations?: boolean;
  focusMode?: FocusTabMode;
  initialFocus?: HTMLElement | (() => HTMLElement | null) | "none" | null;
  closeOnEscape?: boolean;
  closeOnOutsidePress?: boolean;
  parentLayer?: LayerHandle | null;
  onOpenChange?: (open: boolean, reason?: OverlayCloseReason) => void;
}

export interface PopoverBehaviorHandle extends Destroyable {
  readonly isOpen: boolean;
  readonly layer: LayerHandle | null;
  open(): void;
  close(reason?: OverlayCloseReason): void;
  toggle(): void;
  updatePosition(): void;
}

export function bindPopoverBehavior(
  options: PopoverBehaviorOptions,
): PopoverBehaviorHandle {
  const { trigger, surface } = options;
  const bag = createDisposeBag();
  const focusMode = options.focusMode ?? "native";

  let session: DisposeBag | null = null;
  let layer: LayerHandle | null = null;
  let tracker: PositionTracker | null = null;
  let isOpen = !surface.hidden && surface.dataset["open"] === "true";

  if (!trigger.hasAttribute("aria-expanded")) {
    trigger.setAttribute("aria-expanded", String(isOpen));
  }

  const close = (
    reason: OverlayCloseReason = "programmatic",
    restore = reason === "escape" || reason === "close-button",
  ) => {
    if (!isOpen) return;
    isOpen = false;
    layer = null;
    tracker = null;
    const cur = session;
    session = null;
    cur?.destroy();
    surface.hidden = true;
    surface.dataset["open"] = "false";
    trigger.setAttribute("aria-expanded", "false");
    if (restore && trigger.isConnected) trigger.focus({ preventScroll: true });
    options.onOpenChange?.(false, reason);
  };

  const open = () => {
    if (isOpen || bag.isDestroyed) return;
    mountOverlaySurface(options.resolveMountHost, surface);
    isOpen = true;
    const s = createDisposeBag();
    session = s;
    s.add(syncPortalTheme(trigger, surface));
    surface.hidden = false;
    surface.dataset["open"] = "true";
    trigger.setAttribute("aria-expanded", "true");

    tracker = trackPosition({
      anchor: trigger,
      floating: surface,
      ...(options.observeMutations !== undefined
        ? { observeMutations: options.observeMutations }
        : {}),
      ...(options.side !== undefined ? { side: options.side } : {}),
      ...(options.align !== undefined ? { align: options.align } : {}),
      ...(options.sideOffset !== undefined
        ? { sideOffset: options.sideOffset }
        : {}),
      ...(options.collisionPadding !== undefined
        ? { collisionPadding: options.collisionPadding }
        : {}),
    });
    s.add(tracker);

    layer = registerLayer({
      surface,
      anchors: [trigger],
      modal: false,
      parent: options.parentLayer ?? null,
      closeOnEscape: options.closeOnEscape ?? true,
      closeOnOutsidePress: options.closeOnOutsidePress ?? true,
      onDismiss: (r) => close(r, r === "escape"),
    });
    s.add(layer);

    const focus = createFocusController({
      container: surface,
      mode: focusMode,
      anchor: trigger,
      opener: trigger,
      initialFocus: options.initialFocus ?? null,
      onFlowExit: () => close("tab-exit", false),
      onExitOutside: () => close("tab-exit", false),
    });
    s.add(focus);
    focus.focusInitial();
    options.onOpenChange?.(true);
  };

  const toggle = () => (isOpen ? close("trigger-toggle", false) : open());
  bag.listen(trigger, "click", toggle);
  for (const b of options.closeButtons ?? []) {
    bag.listen(b, "click", () => close("close-button", true));
  }

  return {
    get isOpen() {
      return isOpen;
    },
    get layer() {
      return layer;
    },
    open,
    close: (r = "programmatic") => close(r),
    toggle,
    updatePosition: () => {
      tracker?.updateNow();
    },
    destroy() {
      if (isOpen) close("programmatic", false);
      bag.destroy();
    },
  };
}

export interface MenuBehaviorOptions {
  /** When supplied, move the menu and its backdrop together before opening. */
  resolveMountHost?: () => ParentNode;
  trigger: HTMLElement;
  menu: HTMLElement;
  backdrop?: HTMLElement | null;
  itemSelector?: string;
  side?: LogicalSide;
  align?: PlacementAlign;
  sideOffset?: number;
  observeMutations?: boolean;
  closeOnSelect?: boolean;
  bindTriggerEvents?: boolean;
  sheetOnCoarsePointer?: boolean;
  scrollContainer?: HTMLElement | null;
  onSelect?: (item: HTMLElement) => void;
  onOpenChange?: (open: boolean, reason?: OverlayCloseReason) => void;
}

export interface MenuBehaviorHandle extends Destroyable {
  readonly isOpen: boolean;
  open(focusTarget?: "first" | "last"): void;
  close(reason?: OverlayCloseReason): void;
  toggle(): void;
}

export function bindMenuBehavior(
  options: MenuBehaviorOptions,
): MenuBehaviorHandle {
  const { trigger, menu } = options;
  const sel =
    options.itemSelector ??
    "[role='menuitem'],[role='menuitemcheckbox'],[role='menuitemradio']";
  const closeOnSelect = options.closeOnSelect ?? true;
  const bindTriggerEvents = options.bindTriggerEvents ?? true;
  const bag = createDisposeBag();

  if (bindTriggerEvents) {
    if (!trigger.hasAttribute("aria-haspopup")) {
      trigger.setAttribute("aria-haspopup", "menu");
    }
    trigger.setAttribute("aria-expanded", "false");
  }
  if (!menu.hasAttribute("role")) menu.setAttribute("role", "menu");

  let session: DisposeBag | null = null;
  let isOpen = false;
  let buf = "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  const clearBuf = () => {
    buf = "";
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const itemsOf = () =>
    Array.from(menu.querySelectorAll<HTMLElement>(sel)).filter(
      (el) =>
        !el.hasAttribute("disabled") &&
        el.getAttribute("aria-disabled") !== "true" &&
        !el.hidden,
    );

  const close = (
    reason: OverlayCloseReason = "programmatic",
    restore = true,
  ) => {
    if (!isOpen) return;
    isOpen = false;
    clearBuf();
    const cur = session;
    session = null;
    cur?.destroy();
    menu.hidden = true;
    menu.dataset["open"] = "false";
    delete menu.dataset["presentation"];
    if (options.backdrop) {
      options.backdrop.hidden = true;
      options.backdrop.dataset["open"] = "false";
    }
    if (bindTriggerEvents) {
      trigger.setAttribute("aria-expanded", "false");
    }
    if (restore && trigger.isConnected) trigger.focus({ preventScroll: true });
    options.onOpenChange?.(false, reason);
  };

  const open = (where: "first" | "last" = "first") => {
    if (isOpen || bag.isDestroyed) return;
    mountOverlaySurface(options.resolveMountHost, menu, options.backdrop);
    isOpen = true;
    const doc = getOwnerDocument(menu);
    const s = createDisposeBag();
    session = s;
    s.add(syncPortalTheme(trigger, menu, options.backdrop));

    const useSheet =
      (options.sheetOnCoarsePointer ?? true) && isCoarsePointer(trigger);
    menu.dataset["presentation"] = useSheet ? "sheet" : "popover";
    if (useSheet) {
      setInlineStyle(menu, "position", null);
      setInlineStyle(menu, "left", null);
      setInlineStyle(menu, "top", null);
      if (options.backdrop) {
        options.backdrop.hidden = false;
        options.backdrop.dataset["open"] = "true";
      }
      if (options.scrollContainer) {
        s.add(
          lockScrollContainer({ scrollContainer: options.scrollContainer }),
        );
      }
    }

    menu.hidden = false;
    menu.dataset["open"] = "true";
    if (bindTriggerEvents) {
      trigger.setAttribute("aria-expanded", "true");
    }

    if (!useSheet) {
      s.add(
        trackPosition({
          anchor: trigger,
          floating: menu,
          ...(options.observeMutations !== undefined
            ? { observeMutations: options.observeMutations }
            : {}),
          ...(options.side !== undefined ? { side: options.side } : {}),
          ...(options.align !== undefined ? { align: options.align } : {}),
          ...(options.sideOffset !== undefined
            ? { sideOffset: options.sideOffset }
            : {}),
        }),
      );
    }
    s.add(
      registerLayer({
        surface: menu,
        backdrop: useSheet ? (options.backdrop ?? null) : null,
        anchors: [trigger],
        modal: useSheet,
        closeOnEscape: true,
        closeOnOutsidePress: true,
        onDismiss: (r) => close(r, useSheet || r === "escape"),
      }),
    );
    if (useSheet) {
      const trap = createFocusController({
        container: menu,
        mode: "trap",
        opener: trigger,
        initialFocus: "none",
        restoreFocusOnDestroy: false,
      });
      s.add(pushModalFocus(doc, trap));
      s.add(trap);
    }
    const roving = createRovingFocus({
      container: menu,
      getItems: itemsOf,
      orientation: "vertical",
    });
    s.add(roving);

    const items = itemsOf();
    if (items.length) {
      roving.focusItem(where === "last" ? items.length - 1 : 0);
    } else {
      if (!menu.hasAttribute("tabindex")) menu.setAttribute("tabindex", "-1");
      menu.focus({ preventScroll: true });
    }

    s.listen(menu, "keydown", (ev: KeyboardEvent) => {
      if (isComposingKeyEvent(ev)) return;
      if (ev.key === "Tab") {
        if (!useSheet) {
          close("tab-exit", false);
        }
        return;
      }
      if (ev.key === "Enter" || ev.key === " ") {
        const t =
          ev.target instanceof HTMLElement
            ? ev.target.closest<HTMLElement>(sel)
            : null;
        if (t && itemsOf().includes(t)) {
          ev.preventDefault();
          t.click();
        }
        return;
      }
      if (ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        buf += ev.key.toLowerCase();
        if (timer !== null) clearTimeout(timer);
        timer = setTimeout(clearBuf, 500);
        const idx = itemsOf().findIndex((it) =>
          (it.textContent ?? "").trim().toLowerCase().startsWith(buf),
        );
        if (idx !== -1) roving.focusItem(idx);
      }
    });

    s.listen(menu, "click", (ev: MouseEvent) => {
      const t =
        ev.target instanceof HTMLElement
          ? ev.target.closest<HTMLElement>(sel)
          : null;
      if (!t || !itemsOf().includes(t)) return;
      options.onSelect?.(t);
      if (closeOnSelect) close("selection", true);
    });
    options.onOpenChange?.(true);
  };

  if (bindTriggerEvents) {
    bag.listen(trigger, "click", () =>
      isOpen ? close("trigger-toggle", true) : open("first"),
    );
    bag.listen(trigger, "keydown", (ev: KeyboardEvent) => {
      if (isComposingKeyEvent(ev)) return;
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ev.preventDefault();
        open(ev.key === "ArrowUp" ? "last" : "first");
      }
    });
  }
  bag.add(clearBuf);

  return {
    get isOpen() {
      return isOpen;
    },
    open,
    close: (r = "programmatic") => close(r, true),
    toggle: () => (isOpen ? close("trigger-toggle", true) : open("first")),
    destroy() {
      if (isOpen) close("programmatic", false);
      bag.destroy();
    },
  };
}

export interface DrawerBehaviorOptions {
  drawer: HTMLElement;
  backdrop?: HTMLElement | null;
  triggers?: readonly HTMLElement[];
  closeButtons?: readonly HTMLElement[];
  side?: "inline-start" | "inline-end" | "bottom";
  modal?: boolean;
  closeOnEscape?: boolean;
  closeOnOutsidePress?: boolean;
  scrollContainer?: HTMLElement | null;
  initialFocus?: HTMLElement | (() => HTMLElement | null) | "none" | null;
  onOpenChange?: (open: boolean, reason?: OverlayCloseReason) => void;
}

export interface DrawerBehaviorHandle extends Destroyable {
  readonly isOpen: boolean;
  open(opener?: HTMLElement | null): void;
  close(reason?: OverlayCloseReason): void;
  toggle(opener?: HTMLElement | null): void;
}

export function bindDrawerBehavior(
  options: DrawerBehaviorOptions,
): DrawerBehaviorHandle {
  const { drawer } = options;
  const modal = options.modal ?? true;
  const doc = getOwnerDocument(drawer);
  const bag = createDisposeBag();

  drawer.dataset["side"] = options.side ?? "inline-end";
  if (!drawer.hasAttribute("role")) {
    drawer.setAttribute("role", modal ? "dialog" : "complementary");
  }
  if (modal) drawer.setAttribute("aria-modal", "true");

  let session: DisposeBag | null = null;
  let isOpen = !drawer.hidden && drawer.dataset["open"] === "true";
  const syncTriggers = (exp: boolean) => {
    for (const t of options.triggers ?? []) {
      t.setAttribute("aria-expanded", String(exp));
    }
  };

  const close = (reason: OverlayCloseReason = "programmatic") => {
    if (!isOpen) return;
    isOpen = false;
    const cur = session;
    session = null;
    cur?.destroy();
    drawer.dataset["open"] = "false";
    drawer.hidden = true;
    if (options.backdrop) {
      options.backdrop.dataset["open"] = "false";
      options.backdrop.hidden = true;
    }
    syncTriggers(false);
    options.onOpenChange?.(false, reason);
  };

  const open = (opener?: HTMLElement | null) => {
    if (isOpen || bag.isDestroyed) return;
    isOpen = true;
    const s = createDisposeBag();
    session = s;
    const themeSource = opener ?? options.triggers?.[0] ?? null;
    if (themeSource?.isConnected) {
      s.add(syncPortalTheme(themeSource, drawer, options.backdrop));
    }
    if (options.backdrop) {
      options.backdrop.hidden = false;
      options.backdrop.dataset["open"] = "true";
    }
    drawer.hidden = false;
    drawer.dataset["open"] = "true";
    syncTriggers(true);

    if (modal && options.scrollContainer) {
      s.add(lockScrollContainer({ scrollContainer: options.scrollContainer }));
    }
    s.add(
      registerLayer({
        surface: drawer,
        backdrop: options.backdrop ?? null,
        anchors: opener ? [opener] : (options.triggers ?? []),
        modal,
        closeOnEscape: options.closeOnEscape ?? true,
        closeOnOutsidePress: options.closeOnOutsidePress ?? modal,
        onDismiss: close,
      }),
    );
    const focus = createFocusController({
      container: drawer,
      mode: modal ? "trap" : "native",
      opener: opener ?? options.triggers?.[0] ?? null,
      initialFocus: options.initialFocus ?? null,
      restoreFocusOnDestroy: true,
    });
    if (modal) s.add(pushModalFocus(doc, focus));
    s.add(focus);
    focus.focusInitial();
    options.onOpenChange?.(true);
  };

  for (const t of options.triggers ?? []) {
    bag.listen(t, "click", () => (isOpen ? close("trigger-toggle") : open(t)));
  }
  for (const b of options.closeButtons ?? []) {
    bag.listen(b, "click", () => close("close-button"));
  }
  syncTriggers(isOpen);

  return {
    get isOpen() {
      return isOpen;
    },
    open,
    close,
    toggle: (o) => (isOpen ? close("trigger-toggle") : open(o)),
    destroy() {
      if (isOpen) close("programmatic");
      bag.destroy();
    },
  };
}

export interface TabsBehaviorOptions {
  tablist: HTMLElement;
  tabs: readonly HTMLElement[];
  panels: readonly HTMLElement[];
  defaultValue?: string;
  orientation?: "horizontal" | "vertical";
  activationMode?: "automatic" | "manual";
  panelHideMode?: "until-found" | "hidden";
  onValueChange?: (value: string) => void;
}

export interface TabsBehaviorHandle extends Destroyable {
  readonly value: string;
  select(value: string): void;
  sync(
    tabs: readonly HTMLElement[],
    panels: readonly HTMLElement[],
    nextActive?: string,
  ): void;
}

export function bindTabsBehavior(
  options: TabsBehaviorOptions,
): TabsBehaviorHandle {
  const { tablist } = options;
  let tabs: readonly HTMLElement[] = options.tabs;
  let panels: readonly HTMLElement[] = options.panels;
  const orientation = options.orientation ?? "horizontal";
  const activation = options.activationMode ?? "automatic";
  const panelHideMode = options.panelHideMode ?? "until-found";
  const bag = createDisposeBag();
  let itemBag = createDisposeBag();
  bag.add(() => itemBag.destroy());

  tablist.setAttribute("role", "tablist");
  tablist.setAttribute("aria-orientation", orientation);

  const valOf = (t: HTMLElement, i: number) =>
    t.dataset["value"] ?? t.getAttribute("aria-controls") ?? String(i);
  const panelOf = (v: string, i: number) =>
    panels.find((p) => p.dataset["value"] === v || p.id === v) ?? panels[i];

  const preIdx = tabs.findIndex(
    (t) => t.getAttribute("aria-selected") === "true",
  );
  const initIdx = preIdx !== -1 ? preIdx : 0;
  let active =
    options.defaultValue ??
    (tabs[initIdx] ? valOf(tabs[initIdx]!, initIdx) : "");

  const apply = (next: string, emit: boolean) => {
    const prev = active;
    active = next;
    tabs.forEach((t, i) => {
      const v = valOf(t, i);
      const sel = v === next;
      t.setAttribute("role", "tab");
      t.setAttribute("aria-selected", String(sel));
      t.dataset["selected"] = String(sel);
      t.toggleAttribute("focusgroupstart", sel);
      t.tabIndex = sel ? 0 : -1;
      const p = panelOf(v, i);
      if (p) {
        p.setAttribute("role", "tabpanel");
        if (sel) p.removeAttribute("hidden");
        else if (panelHideMode === "hidden") p.hidden = true;
        else p.setAttribute("hidden", "until-found");
      }
    });
    if (emit && prev !== next) options.onValueChange?.(next);
  };

  const roving = createRovingFocus({
    container: tablist,
    getItems: () => tabs,
    orientation,
    onActiveItemChange: (item) => {
      if (activation === "automatic") {
        const idx = tabs.indexOf(item);
        if (idx !== -1) apply(valOf(item, idx), true);
      }
    },
  });
  bag.add(roving);

  const findTabIndex = (target: EventTarget | null): number => {
    if (!(target instanceof Element)) return -1;
    for (let i = 0; i < tabs.length; i += 1) {
      if (tabs[i]!.contains(target)) return i;
    }
    return -1;
  };

  bag.listen(tablist, "click", (e: MouseEvent) => {
    const idx = findTabIndex(e.target);
    if (idx === -1) return;
    const t = tabs[idx]!;
    if (
      !t.hasAttribute("disabled") &&
      t.getAttribute("aria-disabled") !== "true"
    ) {
      apply(valOf(t, idx), true);
      roving.syncTabStops(t);
    }
  });

  if (activation === "manual") {
    bag.listen(tablist, "keydown", (e: KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const idx = findTabIndex(e.target);
      if (idx === -1) return;
      e.preventDefault();
      tabs[idx]!.click();
    });
  }

  const bindBeforeMatchListeners = () => {
    itemBag.destroy();
    itemBag = createDisposeBag();
    if (panelHideMode !== "until-found") return;
    tabs.forEach((t, i) => {
      const p = panelOf(valOf(t, i), i);
      if (p) {
        itemBag.listen(p, "beforematch", () => {
          apply(valOf(t, i), true);
          roving.syncTabStops(t);
        });
      }
    });
  };

  bindBeforeMatchListeners();
  apply(active, false);

  return {
    get value() {
      return active;
    },
    select(v) {
      apply(v, true);
      const idx = tabs.findIndex((t, i) => valOf(t, i) === v);
      if (idx !== -1 && tabs[idx]) roving.syncTabStops(tabs[idx]);
    },
    sync(nextTabs, nextPanels, nextActive) {
      tabs = nextTabs;
      panels = nextPanels;
      bindBeforeMatchListeners();
      let resolved = nextActive ?? active;
      let resolvedIdx = resolved
        ? tabs.findIndex((t, i) => valOf(t, i) === resolved)
        : -1;
      if (resolvedIdx === -1) {
        resolvedIdx = tabs.length > 0 ? 0 : -1;
        resolved = resolvedIdx !== -1 ? valOf(tabs[0]!, 0) : "";
      }
      apply(resolved, false);
      if (resolvedIdx !== -1 && tabs[resolvedIdx]) {
        roving.syncTabStops(tabs[resolvedIdx]);
      }
    },
    destroy: () => bag.destroy(),
  };
}

export interface DisclosureBehaviorOptions {
  trigger: HTMLElement;
  panel?: HTMLElement | null;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export interface DisclosureBehaviorHandle extends Destroyable {
  readonly isOpen: boolean;
  setOpen(open: boolean): void;
  toggle(): void;
}

export function bindDisclosureBehavior(
  options: DisclosureBehaviorOptions,
): DisclosureBehaviorHandle {
  const { trigger, panel } = options;
  const bag = createDisposeBag();
  if (trigger instanceof HTMLDetailsElement) {
    if (options.defaultOpen !== undefined) trigger.open = options.defaultOpen;
    bag.listen(trigger, "toggle", () => options.onOpenChange?.(trigger.open));
    return {
      get isOpen() {
        return trigger.open;
      },
      setOpen: (n) => {
        trigger.open = n;
      },
      toggle: () => {
        trigger.open = !trigger.open;
      },
      destroy: () => bag.destroy(),
    };
  }
  let open =
    options.defaultOpen ??
    (trigger.getAttribute("aria-expanded") === "true" ||
      (panel ? !panel.hidden : false));
  const apply = (next: boolean, emit: boolean) => {
    const ch = open !== next;
    open = next;
    trigger.setAttribute("aria-expanded", String(next));
    trigger.dataset["disclosure"] = "true";
    trigger.dataset["open"] = String(next);
    if (panel) {
      panel.hidden = !next;
      panel.dataset["disclosure"] = "true";
      panel.dataset["open"] = String(next);
    }
    if (emit && ch) options.onOpenChange?.(next);
  };
  apply(open, false);
  bag.listen(trigger, "click", () => apply(!open, true));
  return {
    get isOpen() {
      return open;
    },
    setOpen: (n) => apply(n, true),
    toggle: () => apply(!open, true),
    destroy: () => bag.destroy(),
  };
}
