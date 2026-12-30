import {
  createDisposeBag,
  getActiveElementInScope,
  getEffectiveDirection,
  getOwnerDocument,
  isElementVisible,
  isHtmlElement,
  type Destroyable,
} from "./dom-base.js";

const CANDIDATE_SELECTOR =
  "a[href],area[href],button:not([disabled]),input:not([disabled]):not([type='hidden']),select:not([disabled]),textarea:not([disabled]),summary,[contenteditable]:not([contenteditable='false']),[tabindex]";

export function getTabbableElements(
  root: ParentNode,
  excludeSubtree?: HTMLElement | null,
): HTMLElement[] {
  const all = root.querySelectorAll<HTMLElement>(CANDIDATE_SELECTOR);
  const pos: { i: number; o: number; el: HTMLElement }[] = [];
  const reg: HTMLElement[] = [];

  for (let o = 0; o < all.length; o += 1) {
    const el = all[o]!;
    if (
      excludeSubtree?.contains(el) ||
      el.tabIndex < 0 ||
      !isElementVisible(el)
    ) {
      continue;
    }
    if (
      el.tagName === "SUMMARY" &&
      (el.parentElement?.tagName !== "DETAILS" ||
        el.parentElement.querySelector(":scope > summary") !== el)
    ) {
      continue;
    }
    if (
      el.tagName === "INPUT" &&
      (el as HTMLInputElement).type === "radio" &&
      (el as HTMLInputElement).name &&
      !(el as HTMLInputElement).checked
    ) {
      const radio = el as HTMLInputElement;
      const scope =
        (radio.form as ParentNode | null) ??
        (root.nodeType === 9 ? root : getOwnerDocument(el));
      const esc = radio.name.replace(/["\\]/g, "\\$&");
      const peer = scope.querySelector<HTMLInputElement>(
        `input[type="radio"][name="${esc}"]:checked`,
      );
      if (peer && peer !== el) continue;
    }
    if (el.tabIndex > 0) pos.push({ i: el.tabIndex, o, el });
    else reg.push(el);
  }

  if (pos.length === 0) return reg;
  pos.sort((a, b) => a.i - b.i || a.o - b.o);
  return [...pos.map((p) => p.el), ...reg];
}

export type FocusTabMode = "trap" | "flow" | "native";

export interface FocusControllerOptions {
  container: HTMLElement;
  mode?: FocusTabMode;
  anchor?: HTMLElement | null;
  opener?: HTMLElement | null;
  initialFocus?: HTMLElement | (() => HTMLElement | null) | "none" | null;
  finalFocus?: HTMLElement | (() => HTMLElement | null) | null;
  restoreFocusOnDestroy?: boolean;
  enforceFocus?: boolean;
  onFlowExit?: () => void;
  onExitOutside?: () => void;
}

export interface FocusController extends Destroyable {
  focusInitial(): void;
  suspend(): void;
  resume(): void;
  deactivate(options?: { restoreFocus?: boolean }): void;
}

const SIMPLE_FOCUSABLE =
  "a[href],button:not([disabled]),input:not([disabled]):not([type='hidden']),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])";

/**
 * Lightweight non-modal hover/preview flow-Tab binder that avoids bundling modal trap or roving-focus machinery.
 */
export function bindFlowFocus(options: {
  readonly container: HTMLElement;
  readonly anchor: HTMLElement;
  readonly onFlowExit: () => void;
}): Destroyable {
  const { container, anchor, onFlowExit } = options;
  const doc = getOwnerDocument(container);
  const bag = createDisposeBag();

  bag.listen(
    doc,
    "keydown",
    (ev: KeyboardEvent) => {
      if (ev.key !== "Tab" || ev.altKey || ev.ctrlKey || ev.metaKey) return;
      const active = getActiveElementInScope(container);
      if (active === anchor && !ev.shiftKey) {
        onFlowExit();
        return;
      }
      if (!active || !container.contains(active)) return;
      const items = Array.from(
        container.querySelectorAll<HTMLElement>(SIMPLE_FOCUSABLE),
      ).filter(isElementVisible);
      const first = items[0];
      const last = items[items.length - 1];
      if (ev.shiftKey) {
        if (!first || active === first || active === container) {
          if (anchor.isConnected && isElementVisible(anchor)) {
            ev.preventDefault();
            anchor.focus();
          } else {
            onFlowExit();
          }
        }
      } else if (!last || active === last) {
        const all = Array.from(
          (anchor.getRootNode() as ParentNode).querySelectorAll<HTMLElement>(
            SIMPLE_FOCUSABLE,
          ),
        ).filter((el) => !container.contains(el) && isElementVisible(el));
        const idx = all.indexOf(anchor);
        const next =
          idx !== -1
            ? all[idx + 1]
            : all.find((el) =>
                Boolean(
                  anchor.compareDocumentPosition(el) &
                  Node.DOCUMENT_POSITION_FOLLOWING,
                ),
              );
        ev.preventDefault();
        onFlowExit();
        next?.focus();
      }
    },
    true,
  );
  return bag;
}

export function createFocusTrap(
  options: FocusControllerOptions,
): FocusController {
  return createFocusController({ ...options, mode: options.mode ?? "trap" });
}

export function createFocusController(
  options: FocusControllerOptions,
): FocusController {
  const { container } = options;
  const mode: FocusTabMode = options.mode ?? "trap";
  const doc = getOwnerDocument(container);
  const bag = createDisposeBag();
  const previous = getActiveElementInScope(container);
  const preOpen = isHtmlElement(previous) ? previous : null;

  let suspended = false;
  let deactivated = false;
  let addedTabIndex = false;

  const resolveFallbackTarget = (): HTMLElement => {
    if (options.initialFocus !== "none") {
      const exp =
        typeof options.initialFocus === "function"
          ? options.initialFocus()
          : options.initialFocus;
      if (exp?.isConnected && isElementVisible(exp)) return exp;
    }
    const auto = container.querySelector<HTMLElement>("[autofocus]");
    if (auto && isElementVisible(auto)) return auto;
    const tabs = getTabbableElements(container);
    if (tabs[0]) return tabs[0];
    if (!container.hasAttribute("tabindex") && container.tabIndex < 0) {
      container.setAttribute("tabindex", "-1");
      addedTabIndex = true;
    }
    return container;
  };

  const resolveInitial = (): HTMLElement | null => {
    if (options.initialFocus === "none") return null;
    return resolveFallbackTarget();
  };

  bag.listen(
    doc,
    "keydown",
    (ev: KeyboardEvent) => {
      if (
        deactivated ||
        suspended ||
        ev.key !== "Tab" ||
        ev.altKey ||
        ev.ctrlKey ||
        ev.metaKey
      ) {
        return;
      }
      const active = getActiveElementInScope(container);

      if (mode === "trap") {
        const tabs = getTabbableElements(container);
        if (tabs.length === 0) {
          ev.preventDefault();
          container.focus({ preventScroll: true });
          return;
        }
        const first = tabs[0]!;
        const last = tabs[tabs.length - 1]!;
        if (ev.shiftKey) {
          if (
            !active ||
            active === first ||
            active === container ||
            !container.contains(active)
          ) {
            ev.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !container.contains(active)) {
          ev.preventDefault();
          first.focus();
        }
        return;
      }

      if (mode === "flow") {
        const anchor = options.anchor ?? options.opener ?? null;
        if (anchor && active === anchor && !ev.shiftKey) {
          options.onFlowExit?.();
          return;
        }
        if (!active || !container.contains(active)) return;
        const tabs = getTabbableElements(container);
        const first = tabs[0];
        const last = tabs[tabs.length - 1];
        if (ev.shiftKey) {
          if (!first || active === first || active === container) {
            if (anchor?.isConnected && isElementVisible(anchor)) {
              ev.preventDefault();
              anchor.focus();
            } else {
              options.onFlowExit?.();
            }
          }
        } else if (!last || active === last) {
          let next: HTMLElement | undefined;
          if (anchor) {
            const docTabs = getTabbableElements(
              anchor.getRootNode() as ParentNode,
              container,
            );
            const idx = docTabs.indexOf(anchor);
            next =
              idx !== -1
                ? docTabs[idx + 1]
                : docTabs.find((el) =>
                    Boolean(
                      anchor.compareDocumentPosition(el) &
                      Node.DOCUMENT_POSITION_FOLLOWING,
                    ),
                  );
          }
          ev.preventDefault();
          options.onFlowExit?.();
          next?.focus();
        }
      }
    },
    true,
  );

  bag.listen(
    doc,
    "focusin",
    (ev: FocusEvent) => {
      if (deactivated || suspended) return;
      const path = ev.composedPath();
      if (path.includes(container)) return;
      if (mode === "trap" && options.enforceFocus !== false) {
        resolveFallbackTarget().focus({ preventScroll: true });
      } else if (mode === "native") {
        const anchor = options.anchor ?? options.opener ?? null;
        if (!anchor || !path.includes(anchor)) {
          options.onExitOutside?.();
        }
      }
    },
    true,
  );

  const deactivate = (opts?: { restoreFocus?: boolean }): void => {
    if (deactivated) return;
    deactivated = true;
    bag.destroy();
    if (addedTabIndex && container.getAttribute("tabindex") === "-1") {
      container.removeAttribute("tabindex");
    }
    if (opts?.restoreFocus ?? options.restoreFocusOnDestroy ?? false) {
      const fin =
        typeof options.finalFocus === "function"
          ? options.finalFocus()
          : options.finalFocus;
      for (const c of [fin, options.opener, options.anchor, preOpen]) {
        if (c?.isConnected && isElementVisible(c)) {
          c.focus({ preventScroll: true });
          return;
        }
      }
    }
  };

  return {
    focusInitial() {
      if (!deactivated && !suspended) {
        resolveInitial()?.focus({ preventScroll: true });
      }
    },
    suspend() {
      suspended = true;
    },
    resume() {
      suspended = false;
    },
    deactivate,
    destroy: () => deactivate(),
  };
}

export interface RovingFocusOptions {
  container: HTMLElement;
  itemSelector?: string;
  getItems?: () => readonly HTMLElement[];
  orientation?: "horizontal" | "vertical" | "both";
  loop?: boolean;
  onActiveItemChange?: (item: HTMLElement, index: number) => void;
}

export interface RovingFocusHandle extends Destroyable {
  syncTabStops(preferredActive?: HTMLElement | null): HTMLElement | null;
  focusItem(index: number): HTMLElement | null;
}

export function createRovingFocus(
  options: RovingFocusOptions,
): RovingFocusHandle {
  const { container } = options;
  const orientation = options.orientation ?? "both";
  const loop = options.loop ?? true;
  const bag = createDisposeBag();

  const itemsOf = (): HTMLElement[] =>
    (options.getItems
      ? Array.from(options.getItems())
      : Array.from(
          container.querySelectorAll<HTMLElement>(
            options.itemSelector ?? "[data-roving-item]",
          ),
        )
    ).filter(
      (el) =>
        !el.hasAttribute("disabled") &&
        el.getAttribute("aria-disabled") !== "true" &&
        isElementVisible(el),
    );

  const syncTabStops = (pref?: HTMLElement | null): HTMLElement | null => {
    const items = itemsOf();
    if (!items.length) return null;
    const stop =
      (pref && items.includes(pref) ? pref : null) ??
      items.find((e) => e.tabIndex === 0) ??
      items[0]!;
    for (const it of items) it.tabIndex = it === stop ? 0 : -1;
    return stop;
  };

  const focusItem = (idx: number): HTMLElement | null => {
    const items = itemsOf();
    const target = items[idx];
    if (!target) return null;
    for (const it of items) it.tabIndex = it === target ? 0 : -1;
    target.focus();
    options.onActiveItemChange?.(target, idx);
    return target;
  };

  syncTabStops();

  bag.listen(container, "focusin", (ev: FocusEvent) => {
    const t = isHtmlElement(ev.target) ? ev.target : null;
    const match = t ? itemsOf().find((i) => i === t || i.contains(t)) : null;
    if (match) syncTabStops(match);
  });

  bag.listen(container, "keydown", (ev: KeyboardEvent) => {
    if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const items = itemsOf();
    if (!items.length) return;
    const active = getActiveElementInScope(container);
    const cur = Math.max(
      0,
      items.findIndex((i) => active && (i === active || i.contains(active))),
    );
    const rtl = getEffectiveDirection(container) === "rtl";
    const fwdH = rtl ? "ArrowLeft" : "ArrowRight";
    const bwdH = rtl ? "ArrowRight" : "ArrowLeft";

    let delta = 0;
    if (orientation !== "vertical" && ev.key === fwdH) delta = 1;
    else if (orientation !== "vertical" && ev.key === bwdH) delta = -1;
    else if (orientation !== "horizontal" && ev.key === "ArrowDown") delta = 1;
    else if (orientation !== "horizontal" && ev.key === "ArrowUp") delta = -1;
    else if (ev.key === "Home") {
      ev.preventDefault();
      focusItem(0);
      return;
    } else if (ev.key === "End") {
      ev.preventDefault();
      focusItem(items.length - 1);
      return;
    }
    if (!delta) return;
    ev.preventDefault();
    const next = loop
      ? (cur + delta + items.length) % items.length
      : Math.min(Math.max(0, cur + delta), items.length - 1);
    focusItem(next);
  });

  return { syncTabStops, focusItem, destroy: () => bag.destroy() };
}
