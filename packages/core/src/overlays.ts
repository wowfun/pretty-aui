import {
  createDisposeBag,
  getOwnerDocument,
  isComposingKeyEvent,
  isHtmlElement,
  type Destroyable,
  type DisposeBag,
} from "./dom.js";
import {
  createFocusController,
  createRovingFocus,
  type FocusController,
  type FocusTabMode,
} from "./focus.js";
import {
  registerLayer,
  type LayerDismissReason,
  type LayerHandle,
} from "./layers.js";
import {
  trackPosition,
  type LogicalSide,
  type PlacementAlign,
  type PositionTracker,
} from "./position.js";
import { lockScrollContainer } from "./scrollbar.js";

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

export type OverlayCloseReason =
  | LayerDismissReason
  | "close-button"
  | "trigger-toggle"
  | "selection"
  | "tab-exit";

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

export interface DialogBehaviorHandle extends Destroyable {
  readonly isOpen: boolean;
  open(opener?: HTMLElement | null): void;
  close(reason?: OverlayCloseReason): void;
  restoreMovableContent(): void;
}

export interface NativeDialogBehaviorOptions {
  dialog: HTMLDialogElement;
  contentHost?: HTMLElement | null;
  template?: HTMLTemplateElement | null;
  movableContent?: HTMLElement | null;
  triggers?: readonly HTMLElement[];
  closeButtons?: readonly HTMLElement[];
  modal?: boolean;
  closeOnEscape?: boolean;
  closeOnBackdrop?: boolean;
  onOpenChange?: (open: boolean, reason?: OverlayCloseReason) => void;
}

const nativeDialogStacks = /* @__PURE__ */ new WeakMap<
  Document,
  HTMLDialogElement[]
>();

function pushNativeDialog(
  doc: Document,
  dialog: HTMLDialogElement,
): () => void {
  let stack = nativeDialogStacks.get(doc);
  if (!stack) {
    stack = [];
    nativeDialogStacks.set(doc, stack);
  }
  const existingIdx = stack.indexOf(dialog);
  if (existingIdx !== -1) {
    stack.splice(existingIdx, 1);
  }
  stack.push(dialog);
  return () => {
    const current = nativeDialogStacks.get(doc);
    if (!current) return;
    const idx = current.indexOf(dialog);
    if (idx !== -1) current.splice(idx, 1);
  };
}

function isTopNativeDialog(doc: Document, dialog: HTMLDialogElement): boolean {
  const stack = nativeDialogStacks.get(doc);
  return Boolean(stack && stack[stack.length - 1] === dialog);
}

/**
 * Lightweight native `<dialog>` binder leveraging browser top-layer modal focus trapping
 * while coordinating nested layer Escape, press+release backdrop dismissal, and movable content restoration.
 */
export function bindNativeDialog(
  options: NativeDialogBehaviorOptions,
): DialogBehaviorHandle {
  const {
    dialog,
    triggers = [],
    closeButtons = [],
    movableContent,
    contentHost,
    template,
    modal = true,
    closeOnBackdrop = true,
    closeOnEscape = true,
    onOpenChange,
  } = options;
  const doc = getOwnerDocument(dialog);
  const bag = createDisposeBag();
  const preventScrollFocus = { preventScroll: true };

  let session: DisposeBag | null = null;
  let isOpen = dialog.open;
  let hydrated = false;
  let placeholder: Comment | null = null;

  const syncExpandedState = (expanded: boolean, updateDataset = true) => {
    const value = String(expanded);
    if (updateDataset) dialog.dataset["open"] = value;
    for (const trigger of triggers) {
      trigger.setAttribute("aria-expanded", value);
    }
  };

  const restoreMovableContent = () => {
    if (movableContent && placeholder?.parentNode) {
      placeholder.parentNode.insertBefore(movableContent, placeholder);
      placeholder.remove();
    }
    placeholder = null;
  };

  const closeImpl = (reason: OverlayCloseReason, emit = true) => {
    if (!isOpen) return;
    isOpen = false;
    restoreMovableContent();
    session?.destroy();
    session = null;
    if (dialog.open) dialog.close();
    dialog.returnValue = "";
    syncExpandedState(false);
    if (emit) onOpenChange?.(false, reason);
  };

  const open = (opener?: HTMLElement | null) => {
    if (isOpen || bag.isDestroyed) return;
    isOpen = true;
    const previousActiveElement = isHtmlElement(doc.activeElement)
      ? doc.activeElement
      : null;
    const openSession = (session = createDisposeBag());
    openSession.add(pushNativeDialog(doc, dialog));

    const host = contentHost ?? dialog;
    if (template && !hydrated) {
      hydrated = true;
      host.append(template.content.cloneNode(true));
    }
    if (
      movableContent &&
      !placeholder &&
      movableContent.parentNode &&
      !host.contains(movableContent)
    ) {
      placeholder = doc.createComment("aui-dialog-placeholder");
      movableContent.parentNode.insertBefore(placeholder, movableContent);
      host.append(movableContent);
    }

    dialog.hidden = false;
    syncExpandedState(true);
    if (!dialog.open) {
      if (modal) dialog.showModal?.();
      else dialog.show?.();
      if (!dialog.open) dialog.setAttribute("open", "");
    }

    let armedPointerId: number | null = null;
    const isOutsideDialog = (event: PointerEvent): boolean => {
      const rect = dialog.getBoundingClientRect();
      return (
        (rect.width > 0 || rect.height > 0) &&
        (event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom)
      );
    };
    if (closeOnBackdrop) {
      openSession.listen(dialog, "pointerdown", (event: PointerEvent) => {
        armedPointerId =
          isTopNativeDialog(doc, dialog) &&
          event.button === 0 &&
          event.isPrimary !== false &&
          event.target === dialog &&
          isOutsideDialog(event)
            ? event.pointerId
            : null;
      });
      openSession.listen(dialog, "pointerup", (event: PointerEvent) => {
        if (armedPointerId === event.pointerId && isOutsideDialog(event)) {
          closeImpl("backdrop");
        }
        armedPointerId = null;
      });
      openSession.listen(dialog, "pointercancel", () => {
        armedPointerId = null;
      });
    }
    if (closeOnEscape) {
      openSession.listen(
        doc,
        "keydown",
        (event: KeyboardEvent) => {
          if (
            event.key === "Escape" &&
            !event.defaultPrevented &&
            !isComposingKeyEvent(event) &&
            isTopNativeDialog(doc, dialog) &&
            !dialog.querySelector("[data-open='true']")
          ) {
            event.preventDefault();
            event.stopPropagation();
            closeImpl("escape");
          }
        },
        true,
      );
    }
    openSession.add(() => {
      const target = opener ?? previousActiveElement;
      if (target?.isConnected) target.focus(preventScrollFocus);
    });
    dialog
      .querySelector<HTMLElement>(
        "[autofocus],button:not(:disabled),input:not(:disabled),a[href]",
      )
      ?.focus(preventScrollFocus);
    onOpenChange?.(true);
  };

  bag.listen(dialog, "cancel", (event: Event) => event.preventDefault());
  bag.listen(dialog, "close", () => {
    dialog.returnValue = "";
    if (!dialog.open) closeImpl("programmatic");
  });
  for (const trigger of triggers) {
    bag.listen(trigger, "click", () =>
      isOpen ? closeImpl("trigger-toggle") : open(trigger),
    );
  }
  for (const button of closeButtons) {
    bag.listen(button, "click", () => closeImpl("close-button"));
  }
  syncExpandedState(isOpen, false);

  return {
    get isOpen() {
      return isOpen;
    },
    open,
    close: (reason = "programmatic") => closeImpl(reason),
    restoreMovableContent,
    destroy() {
      closeImpl("programmatic", false);
      bag.destroy();
    },
  };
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
  let hydrated = false;
  let placeholder: Comment | null = null;

  const syncTriggers = (exp: boolean) => {
    for (const t of options.triggers ?? []) {
      t.setAttribute("aria-expanded", String(exp));
    }
  };

  const restoreMovableContent = () => {
    const mov = options.movableContent;
    if (mov && placeholder?.parentNode) {
      placeholder.parentNode.insertBefore(mov, placeholder);
      placeholder.remove();
    }
    placeholder = null;
  };

  const closeImpl = (reason: OverlayCloseReason, emit: boolean) => {
    if (!isOpen) return;
    isOpen = false;
    restoreMovableContent();
    const cur = session;
    session = null;
    cur?.destroy();
    if (isNative) {
      const nd = dialog as HTMLDialogElement;
      if (nd.open) nd.close();
      nd.returnValue = "";
    } else {
      dialog.hidden = true;
    }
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

    const host = options.contentHost ?? dialog;
    if (options.template && !hydrated) {
      hydrated = true;
      host.appendChild(options.template.content.cloneNode(true));
    }
    const mov = options.movableContent;
    if (mov && !placeholder && mov.parentNode && !host.contains(mov)) {
      placeholder = doc.createComment("aui-dialog-placeholder");
      mov.parentNode.insertBefore(placeholder, mov);
      host.appendChild(mov);
    }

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

export interface PopoverBehaviorOptions {
  trigger: HTMLElement;
  surface: HTMLElement;
  closeButtons?: readonly HTMLElement[];
  side?: LogicalSide;
  align?: PlacementAlign;
  sideOffset?: number;
  collisionPadding?: number;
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
    isOpen = true;
    const s = createDisposeBag();
    session = s;
    surface.hidden = false;
    surface.dataset["open"] = "true";
    trigger.setAttribute("aria-expanded", "true");

    tracker = trackPosition({
      anchor: trigger,
      floating: surface,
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
  trigger: HTMLElement;
  menu: HTMLElement;
  itemSelector?: string;
  side?: LogicalSide;
  align?: PlacementAlign;
  sideOffset?: number;
  closeOnSelect?: boolean;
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
  const bag = createDisposeBag();

  if (!trigger.hasAttribute("aria-haspopup")) {
    trigger.setAttribute("aria-haspopup", "menu");
  }
  trigger.setAttribute("aria-expanded", "false");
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
    trigger.setAttribute("aria-expanded", "false");
    if (restore && trigger.isConnected) trigger.focus({ preventScroll: true });
    options.onOpenChange?.(false, reason);
  };

  const open = (where: "first" | "last" = "first") => {
    if (isOpen || bag.isDestroyed) return;
    isOpen = true;
    const s = createDisposeBag();
    session = s;
    menu.hidden = false;
    menu.dataset["open"] = "true";
    trigger.setAttribute("aria-expanded", "true");

    s.add(
      trackPosition({
        anchor: trigger,
        floating: menu,
        ...(options.side !== undefined ? { side: options.side } : {}),
        ...(options.align !== undefined ? { align: options.align } : {}),
        ...(options.sideOffset !== undefined
          ? { sideOffset: options.sideOffset }
          : {}),
      }),
    );
    s.add(
      registerLayer({
        surface: menu,
        anchors: [trigger],
        modal: false,
        onDismiss: (r) => close(r, r === "escape"),
      }),
    );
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
        close("tab-exit", false);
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
  onValueChange?: (value: string) => void;
}

export interface TabsBehaviorHandle extends Destroyable {
  readonly value: string;
  select(value: string): void;
}

export function bindTabsBehavior(
  options: TabsBehaviorOptions,
): TabsBehaviorHandle {
  const { tablist, tabs, panels } = options;
  const orientation = options.orientation ?? "horizontal";
  const activation = options.activationMode ?? "automatic";
  const bag = createDisposeBag();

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
      t.tabIndex = sel ? 0 : -1;
      const p = panelOf(v, i);
      if (p) {
        p.setAttribute("role", "tabpanel");
        if (sel) p.removeAttribute("hidden");
        else p.setAttribute("hidden", "until-found");
      }
    });
    if (emit && prev !== next) options.onValueChange?.(next);
  };
  apply(active, false);

  tabs.forEach((t, i) => {
    const p = panelOf(valOf(t, i), i);
    if (p) {
      bag.listen(p, "beforematch", () => {
        apply(valOf(t, i), true);
        roving.syncTabStops(t);
      });
    }
  });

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

  tabs.forEach((t, i) => {
    bag.listen(t, "click", () => {
      if (
        !t.hasAttribute("disabled") &&
        t.getAttribute("aria-disabled") !== "true"
      ) {
        apply(valOf(t, i), true);
        roving.syncTabStops(t);
      }
    });
    if (activation === "manual") {
      bag.listen(t, "keydown", (e: KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          t.click();
        }
      });
    }
  });

  return {
    get value() {
      return active;
    },
    select(v) {
      apply(v, true);
      const idx = tabs.findIndex((t, i) => valOf(t, i) === v);
      if (idx !== -1 && tabs[idx]) roving.syncTabStops(tabs[idx]);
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
    trigger.dataset["open"] = String(next);
    if (panel) {
      panel.hidden = !next;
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
