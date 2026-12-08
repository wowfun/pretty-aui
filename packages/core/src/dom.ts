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
  if (
    !element.isConnected ||
    element.hidden ||
    element.closest("[hidden],[inert]")
  ) {
    return false;
  }
  const closedDetails = element.closest("details:not([open])");
  if (closedDetails) {
    const summary = closedDetails.querySelector(":scope > summary");
    if (!summary || !summary.contains(element)) return false;
  }
  const win = getOwnerWindow(element);
  if (win.getComputedStyle(element).visibility === "hidden") return false;
  for (let cur: HTMLElement | null = element; cur; cur = cur.parentElement) {
    if (win.getComputedStyle(cur).display === "none") return false;
  }
  return true;
}

export function getEffectiveDirection(element: HTMLElement): "ltr" | "rtl" {
  const dir = element.closest("[dir]")?.getAttribute("dir");
  if (dir === "rtl" || dir === "ltr") return dir;
  return getOwnerWindow(element).getComputedStyle(element).direction === "rtl"
    ? "rtl"
    : "ltr";
}
