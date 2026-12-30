import {
  createDisposeBag,
  getActiveElementInScope,
  getOwnerDocument,
  isComposingKeyEvent,
  isElementVisible,
  isHtmlElement,
  trackModalSurface,
  type Destroyable,
  type DisposeBag,
} from "./dom-base.js";
import type { LayerDismissReason } from "./layers.js";
import { syncPortalTheme } from "./portal-theme.js";

const FOCUSABLE_SELECTOR =
  "button:not(:disabled),input:not(:disabled):not([type='hidden']),select:not(:disabled),textarea:not(:disabled),a[href],[tabindex]:not([tabindex='-1']),[contenteditable]:not([contenteditable='false'])";

/** @internal Shared template hydration + movable-content placeholder manager for dialog binders. */
export function createDialogContentSlot(
  doc: Document,
  host: HTMLElement,
  template?: HTMLTemplateElement | null,
  movableContent?: HTMLElement | null,
) {
  let hydrated = false;
  let placeholder: Comment | null = null;
  return {
    mount() {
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
    },
    restore() {
      if (movableContent && placeholder?.parentNode) {
        placeholder.parentNode.insertBefore(movableContent, placeholder);
        placeholder.remove();
      }
      placeholder = null;
    },
  };
}

export type OverlayCloseReason =
  | LayerDismissReason
  | "close-button"
  | "trigger-toggle"
  | "selection"
  | "tab-exit";

export interface DialogBehaviorHandle extends Destroyable {
  readonly isOpen: boolean;
  open(opener?: HTMLElement | null): void;
  close(reason?: OverlayCloseReason): void;
  restoreMovableContent(): void;
}

export interface NativeDialogBehaviorOptions {
  /** When supplied, move the dialog to this parent just before opening. */
  resolveMountHost?: (opener?: HTMLElement | null) => ParentNode;
  dialog: HTMLDialogElement;
  contentHost?: HTMLElement | null;
  template?: HTMLTemplateElement | null;
  movableContent?: HTMLElement | null;
  triggers?: readonly HTMLElement[];
  closeButtons?: readonly HTMLElement[];
  modal?: boolean;
  closeOnEscape?: boolean;
  closeOnBackdrop?: boolean;
  initialFocus?: HTMLElement | (() => HTMLElement | null) | "none" | null;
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
 * while coordinating nested layer Escape, press+release backdrop dismissal, portal theme mirroring, and movable content restoration.
 * Imports only `./dom-base.js` and `./portal-theme.js` so native-dialog hosts do not pull in positioning, focus-trap, layer, or scroll-lock code.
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
    initialFocus,
    onOpenChange,
  } = options;
  const doc = getOwnerDocument(dialog);
  const bag = createDisposeBag();
  const preventScrollFocus = { preventScroll: true };

  let session: DisposeBag | null = null;
  let isOpen = dialog.open;
  const contentSlot = createDialogContentSlot(
    doc,
    contentHost ?? dialog,
    template,
    movableContent,
  );

  const syncExpandedState = (expanded: boolean, updateDataset = true) => {
    const value = String(expanded);
    if (updateDataset) dialog.dataset["open"] = value;
    for (const trigger of triggers) {
      trigger.setAttribute("aria-expanded", value);
    }
  };

  const restoreMovableContent = () => contentSlot.restore();

  const closeImpl = (reason: OverlayCloseReason, emit = true) => {
    if (!isOpen) return;
    isOpen = false;
    if (dialog.open) {
      dialog.close?.();
      if (dialog.open) dialog.removeAttribute("open");
    }
    restoreMovableContent();
    session?.destroy();
    session = null;
    dialog.returnValue = "";
    syncExpandedState(false);
    if (emit) onOpenChange?.(false, reason);
  };

  const isEligibleFocusTarget = (el: HTMLElement | null): el is HTMLElement =>
    Boolean(
      el &&
      el.isConnected &&
      dialog.contains(el) &&
      !el.hasAttribute("disabled") &&
      el.getAttribute("aria-disabled") !== "true" &&
      isElementVisible(el),
    );

  const open = (opener?: HTMLElement | null) => {
    if (isOpen || bag.isDestroyed) return;
    if (options.resolveMountHost) {
      const host = options.resolveMountHost(opener);
      if (dialog.parentNode !== host) host.appendChild(dialog);
    }
    isOpen = true;
    const active = getActiveElementInScope(dialog);
    const previousActiveElement = isHtmlElement(active) ? active : null;
    const openSession = (session = createDisposeBag());
    openSession.add(pushNativeDialog(doc, dialog));
    if (modal) openSession.add(trackModalSurface(dialog));
    const themeSource = opener ?? triggers[0] ?? null;
    if (themeSource?.isConnected) {
      openSession.add(syncPortalTheme(themeSource, dialog));
    }

    contentSlot.mount();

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
            !dialog.querySelector("[data-open='true']:not([data-disclosure])")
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
    if (initialFocus !== "none") {
      const requested =
        typeof initialFocus === "function" ? initialFocus() : initialFocus;
      let target: HTMLElement | null = isEligibleFocusTarget(requested ?? null)
        ? requested!
        : null;
      if (!target) {
        for (const candidate of dialog.querySelectorAll<HTMLElement>(
          "[autofocus]",
        )) {
          if (isEligibleFocusTarget(candidate)) {
            target = candidate;
            break;
          }
        }
      }
      if (!target) {
        for (const candidate of dialog.querySelectorAll<HTMLElement>(
          FOCUSABLE_SELECTOR,
        )) {
          if (isEligibleFocusTarget(candidate)) {
            target = candidate;
            break;
          }
        }
      }
      target?.focus(preventScrollFocus);
    }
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
