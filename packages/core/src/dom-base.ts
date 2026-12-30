export interface Destroyable {
  destroy(): void;
}

export type Cleanup = (() => void) | Destroyable;

export interface DisposeBag extends Destroyable {
  readonly isDestroyed: boolean;
  add(cleanup: Cleanup | null | undefined): void;
  listen<K extends keyof (GlobalEventHandlersEventMap & WindowEventMap)>(
    target: EventTarget,
    type: K,
    listener: (
      event: (GlobalEventHandlersEventMap & WindowEventMap)[K],
    ) => void,
    options?: boolean | AddEventListenerOptions,
  ): () => void;
  listen(
    target: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): () => void;
}

export function createDisposeBag(): DisposeBag {
  let cleanups: (() => void)[] = [];
  let destroyed = false;

  return {
    get isDestroyed() {
      return destroyed;
    },
    add(cleanup) {
      if (!cleanup) return;
      const fn =
        typeof cleanup === "function" ? cleanup : () => cleanup.destroy();
      if (destroyed) fn();
      else cleanups.push(fn);
    },
    listen: ((
      target: EventTarget,
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) => {
      if (destroyed) return () => {};
      target.addEventListener(type, listener, options);
      let active = true;
      const remove = () => {
        if (active) {
          active = false;
          target.removeEventListener(type, listener, options);
        }
      };
      cleanups.push(remove);
      return remove;
    }) as DisposeBag["listen"],
    destroy() {
      if (!destroyed) {
        destroyed = true;
        for (const fn of cleanups.reverse()) fn();
        cleanups = [];
      }
    },
  };
}

// Class alias for ergonomic construction (`new DisposeBag()`).
export const DisposeBag = function (this: unknown): DisposeBag {
  return createDisposeBag();
} as unknown as { new (): DisposeBag };

export function getOwnerDocument(node: Node | null | undefined): Document {
  return node?.nodeType === 9
    ? (node as Document)
    : (node?.ownerDocument ?? document);
}

export function getOwnerWindow(
  node: Node | null | undefined,
): Window & typeof globalThis {
  return (getOwnerDocument(node).defaultView ?? window) as Window &
    typeof globalThis;
}

export function isShadowRoot(
  node: Node | null | undefined,
): node is ShadowRoot {
  return Boolean(node && node.nodeType === 11 && "host" in node);
}

export function* shadowRootsOf(
  node: Node | null | undefined,
): Generator<ShadowRoot, void, undefined> {
  for (
    let root = node?.getRootNode();
    isShadowRoot(root);
    root = root.host.getRootNode()
  ) {
    yield root;
  }
}

export function getParentOrShadowHost(
  node: Node | null | undefined,
): Element | null {
  if (!node) return null;
  if (node.parentElement) return node.parentElement;
  const root = node.getRootNode();
  return isShadowRoot(root) ? (root.host ?? null) : null;
}

export function composedContains(
  ancestor: Node,
  descendant: Node | null | undefined,
): boolean {
  if (!descendant) return false;
  if (ancestor.contains(descendant)) return true;
  for (const shadow of shadowRootsOf(descendant)) {
    if (ancestor === shadow || ancestor.contains(shadow.host)) return true;
  }
  return false;
}

/**
 * Active element within `node`'s own root tree (`ShadowRoot` or `Document`),
 * falling back to `ownerDocument.activeElement` without descending into nested shadow roots.
 */
export function getActiveElementInScope(node: Node): Element | null {
  const root = node.getRootNode();
  if (isShadowRoot(root) && root.activeElement) {
    return root.activeElement;
  }
  return getOwnerDocument(node).activeElement;
}

/** Keep non-top-layer portals in the trigger's dialog or shadow tree unless the host overrides it. */
export function getOverlayRoot(
  node: Node,
  overlayParent?: ParentNode | null,
): ParentNode {
  if (overlayParent) return overlayParent;
  if (node.nodeType === 1) {
    const dialog = (node as Element).closest("dialog");
    if (dialog) return dialog;
  }
  return getDialogRoot(node);
}

/** Keep top-layer native `<dialog>` elements in the opener's shadow root or document body without nesting inside another `<dialog>`. */
export function getDialogRoot(
  node: Node,
  overlayParent?: ParentNode | null,
): ParentNode {
  if (overlayParent) return overlayParent;
  const root = node.getRootNode();
  if (isShadowRoot(root)) {
    return root;
  }
  const doc = getOwnerDocument(node);
  return doc.body ?? doc.documentElement;
}

const modalSurfaceStacks = /* @__PURE__ */ new WeakMap<
  Document,
  HTMLElement[]
>();

/** @internal Registers an active modal surface (native `<dialog>` or modal layer) in document stack order. */
export function trackModalSurface(surface: HTMLElement): () => void {
  const doc = getOwnerDocument(surface);
  let stack = modalSurfaceStacks.get(doc);
  if (!stack) {
    stack = [];
    modalSurfaceStacks.set(doc, stack);
  }
  const existing = stack.indexOf(surface);
  if (existing !== -1) stack.splice(existing, 1);
  stack.push(surface);
  return () => {
    const current = modalSurfaceStacks.get(doc);
    if (!current) return;
    const idx = current.indexOf(surface);
    if (idx !== -1) current.splice(idx, 1);
  };
}

/**
 * Returns true when an active modal surface in `node`'s document blocks `node`
 * (i.e. a modal is open and `node` is not inside the topmost connected modal).
 */
export function hasBlockingModal(node: Node): boolean {
  const stack = modalSurfaceStacks.get(getOwnerDocument(node));
  if (!stack || stack.length === 0) return false;
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const modal = stack[i]!;
    if (!modal.isConnected) continue;
    return !composedContains(modal, node);
  }
  return false;
}

export function setCssVar(
  element: HTMLElement,
  property: string,
  value: string | null | undefined,
): void {
  if (value == null || value === "") element.style.removeProperty(property);
  else element.style.setProperty(property, value);
}

export const setInlineStyle = setCssVar;

export function isComposingKeyEvent(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

export function prefersReducedMotion(doc: Document): boolean {
  return (
    doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)")
      ?.matches ?? false
  );
}

export function isHtmlElement(node: unknown): node is HTMLElement {
  return Boolean(
    node &&
    typeof node === "object" &&
    (node as Node).nodeType === 1 &&
    typeof (node as HTMLElement).focus === "function",
  );
}

export function isElementVisible(element: HTMLElement): boolean {
  if (!element.isConnected || element.hidden) {
    return false;
  }
  const nativeCheck = (
    element as HTMLElement & {
      checkVisibility?: (options?: { visibilityProperty?: boolean }) => boolean;
    }
  ).checkVisibility;
  const hasNativeCheck = typeof nativeCheck === "function";
  if (
    hasNativeCheck &&
    !nativeCheck.call(element, { visibilityProperty: true })
  ) {
    return false;
  }
  const win = hasNativeCheck ? null : getOwnerWindow(element);
  if (win && win.getComputedStyle(element).visibility === "hidden") {
    return false;
  }
  let prev: Element = element;
  for (
    let cur: Element | null = element;
    cur;
    prev = cur, cur = getParentOrShadowHost(cur)
  ) {
    if (cur.hasAttribute("hidden") || cur.hasAttribute("inert")) {
      return false;
    }
    if (
      !hasNativeCheck &&
      cur !== element &&
      cur.tagName === "DETAILS" &&
      !cur.hasAttribute("open") &&
      cur.querySelector(":scope > summary") !== prev
    ) {
      return false;
    }
    if (win && win.getComputedStyle(cur).display === "none") {
      return false;
    }
  }
  return true;
}

export function getEffectiveDirection(element: HTMLElement): "ltr" | "rtl" {
  for (
    let cur: Element | null = element;
    cur;
    cur = getParentOrShadowHost(cur)
  ) {
    const dir = cur.getAttribute("dir");
    if (dir === "rtl" || dir === "ltr") return dir;
  }
  return getOwnerWindow(element).getComputedStyle(element).direction === "rtl"
    ? "rtl"
    : "ltr";
}

export type InputModality = "keyboard" | "pointer";

interface SharedModalityRecord {
  modality: InputModality;
  refs: number;
  bag: DisposeBag;
  shadowHosts: Map<HTMLElement, number>;
}

const modalityTrackers = /* @__PURE__ */ new WeakMap<
  Document,
  SharedModalityRecord
>();

const MODIFIER_ONLY_KEYS = /* @__PURE__ */ new Set([
  "Alt",
  "AltGraph",
  "CapsLock",
  "Control",
  "Fn",
  "FnLock",
  "Meta",
  "NumLock",
  "ScrollLock",
  "Shift",
  "Symbol",
  "SymbolLock",
]);

export function isModifierOnlyKey(key: string): boolean {
  return MODIFIER_ONLY_KEYS.has(key);
}

export interface ElementHeightObserver extends Destroyable {
  scheduleMeasure(): void;
  measureNow(): void;
}

/**
 * Observes `element`'s rendered CSS height and reports deduplicated integer pixel height updates
 * for adaptive floating windows. Coalesces bursts via `requestAnimationFrame` and only falls back
 * to `scrollHeight`/`offsetHeight` when `getBoundingClientRect().height` is unavailable (`0`).
 */
export function observeElementHeight(
  element: HTMLElement,
  onHeightChange: (height: number) => void,
): ElementHeightObserver {
  const win = element.ownerDocument.defaultView;
  let destroyed = false;
  let lastReported = -1;
  let rafId: number | null = null;
  let pendingObserverHeight: number | null = null;

  const reportHeight = (rawHeight: number): void => {
    const nextHeight = Math.ceil(rawHeight);
    if (nextHeight > 0 && nextHeight !== lastReported) {
      lastReported = nextHeight;
      onHeightChange(nextHeight);
    }
  };

  const measure = (): void => {
    if (destroyed) return;
    if (pendingObserverHeight !== null) {
      const observed = pendingObserverHeight;
      pendingObserverHeight = null;
      if (observed > 0) {
        reportHeight(observed);
        return;
      }
    }
    const rectHeight = element.getBoundingClientRect().height;
    const rawHeight =
      rectHeight > 0
        ? rectHeight
        : Math.max(element.scrollHeight, element.offsetHeight);
    reportHeight(rawHeight);
  };

  const scheduleMeasure = (): void => {
    if (destroyed) return;
    if (win && typeof win.requestAnimationFrame === "function") {
      if (rafId !== null) return;
      rafId = win.requestAnimationFrame(() => {
        rafId = null;
        measure();
      });
      return;
    }
    measure();
  };

  let observer: ResizeObserver | null = null;
  let observerDriven = false;
  if (win && typeof win.ResizeObserver === "function") {
    observer = new win.ResizeObserver((entries) => {
      observerDriven = true;
      const entry = entries[entries.length - 1];
      const boxHeight = entry?.borderBoxSize?.[0]?.blockSize;
      const contentHeight = entry?.contentRect?.height;
      const candidate =
        typeof boxHeight === "number" && boxHeight > 0
          ? boxHeight
          : typeof contentHeight === "number" && contentHeight > 0
            ? contentHeight
            : null;
      pendingObserverHeight = candidate;
      scheduleMeasure();
    });
    observer.observe(element);
  }

  if (!observer) {
    scheduleMeasure();
  }

  return {
    scheduleMeasure() {
      // When ResizeObserver is active and has delivered observations, let it drive height updates
      // passively instead of discarding observed sizes and forcing a synchronous layout read.
      if (observer && observerDriven) return;
      scheduleMeasure();
    },
    measureNow() {
      pendingObserverHeight = null;
      measure();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      pendingObserverHeight = null;
      if (
        rafId !== null &&
        win &&
        typeof win.cancelAnimationFrame === "function"
      ) {
        win.cancelAnimationFrame(rafId);
        rafId = null;
      }
      observer?.disconnect();
      observer = null;
    },
  };
}

function paintModalityHosts(
  doc: Document,
  tracker: SharedModalityRecord,
): void {
  for (const host of tracker.shadowHosts.keys()) {
    if (
      host.isConnected &&
      host.ownerDocument === doc &&
      host.dataset["auiModality"] !== tracker.modality
    ) {
      host.dataset["auiModality"] = tracker.modality;
    }
  }
}

export function trackInputModality(
  scope: Node = document,
): Destroyable & { readonly modality: InputModality } {
  const doc = getOwnerDocument(scope);
  let rec = modalityTrackers.get(doc);
  if (!rec) {
    const bag = createDisposeBag();
    const initial =
      doc.documentElement?.dataset["auiModality"] === "keyboard"
        ? "keyboard"
        : "pointer";
    const created: SharedModalityRecord = {
      modality: initial,
      refs: 0,
      bag,
      shadowHosts: new Map(),
    };
    if (doc.documentElement && !doc.documentElement.dataset["auiModality"]) {
      doc.documentElement.dataset["auiModality"] = initial;
    }
    const setModality = (next: InputModality) => {
      if (next === created.modality) return;
      created.modality = next;
      if (doc.documentElement) {
        doc.documentElement.dataset["auiModality"] = next;
      }
      paintModalityHosts(doc, created);
    };
    bag.listen(
      doc,
      "keydown",
      (ev: KeyboardEvent) => {
        if (!isComposingKeyEvent(ev) && !MODIFIER_ONLY_KEYS.has(ev.key)) {
          setModality("keyboard");
        }
      },
      true,
    );
    bag.listen(
      doc,
      doc.defaultView?.PointerEvent ? "pointerdown" : "mousedown",
      () => setModality("pointer"),
      true,
    );
    rec = created;
    modalityTrackers.set(doc, rec);
  }
  rec.refs += 1;
  const ownedHosts: HTMLElement[] = [];
  for (const shadow of shadowRootsOf(scope)) {
    if (isHtmlElement(shadow.host)) {
      ownedHosts.push(shadow.host);
      rec.shadowHosts.set(
        shadow.host,
        (rec.shadowHosts.get(shadow.host) ?? 0) + 1,
      );
      if (shadow.host.dataset["auiModality"] !== rec.modality) {
        shadow.host.dataset["auiModality"] = rec.modality;
      }
    }
  }
  let released = false;
  const activeRec = rec;
  return {
    get modality() {
      return activeRec.modality;
    },
    destroy() {
      if (released) return;
      released = true;
      for (const host of ownedHosts) {
        const nextCount = (activeRec.shadowHosts.get(host) ?? 1) - 1;
        if (nextCount <= 0) {
          activeRec.shadowHosts.delete(host);
        } else {
          activeRec.shadowHosts.set(host, nextCount);
        }
      }
      activeRec.refs -= 1;
      if (activeRec.refs <= 0) {
        activeRec.bag.destroy();
        modalityTrackers.delete(doc);
      }
    },
  };
}

const activeRingClearers = new WeakMap<HTMLElement, () => void>();

export function focusWithoutRing(
  element: HTMLElement | null | undefined,
  options: FocusOptions = { preventScroll: true },
): void {
  if (!element || !element.isConnected) return;
  const doc = getOwnerDocument(element);
  if (doc.documentElement) {
    doc.documentElement.dataset["auiModality"] = "pointer";
  }
  const tracker = modalityTrackers.get(doc);
  if (tracker) {
    tracker.modality = "pointer";
    paintModalityHosts(doc, tracker);
  }

  activeRingClearers.get(element)?.();
  element.dataset["auiProgrammaticFocus"] = "true";
  const clear = () => {
    if (activeRingClearers.get(element) === clear) {
      activeRingClearers.delete(element);
    }
    delete element.dataset["auiProgrammaticFocus"];
    element.removeEventListener("blur", clear);
    doc.removeEventListener("keydown", onKey, true);
  };
  const onKey = (ev: KeyboardEvent) => {
    if (!MODIFIER_ONLY_KEYS.has(ev.key)) clear();
  };
  activeRingClearers.set(element, clear);
  element.addEventListener("blur", clear, { once: true });
  doc.addEventListener("keydown", onKey, true);
  element.focus(options);
}

export function isCoarsePointer(
  target?: (Window & typeof globalThis) | Node | null,
): boolean {
  const win =
    target && typeof (target as Window).matchMedia === "function"
      ? (target as Window & typeof globalThis)
      : getOwnerWindow(target as Node | null | undefined);
  return (
    Boolean(win.matchMedia?.("(pointer: coarse)")?.matches) ||
    Boolean(win.matchMedia?.("(any-hover: none)")?.matches)
  );
}

/** Drop obsolete siblings first so stable controls keep focus. */
export function reconcileChildren(
  container: HTMLElement,
  desired: readonly HTMLElement[],
): void {
  let cursor: ChildNode | null = container.firstChild;
  let start = 0;
  while (cursor && cursor === desired[start]) {
    cursor = cursor.nextSibling;
    start++;
  }
  if (!cursor && start === desired.length) return;

  const previous = start > 0 ? desired[start - 1] : null;
  const desiredSet = new Set<Node>(desired);
  while (cursor) {
    const next = cursor.nextSibling;
    if (!desiredSet.has(cursor)) {
      container.removeChild(cursor);
    }
    cursor = next;
  }
  cursor = previous ? previous.nextSibling : container.firstChild;
  for (let i = start; i < desired.length; i++) {
    const target = desired[i]!;
    if (cursor === target) {
      cursor = cursor.nextSibling;
      continue;
    }
    container.insertBefore(target, cursor);
  }
}
