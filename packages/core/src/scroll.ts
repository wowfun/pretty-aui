import {
  createDisposeBag,
  getOwnerDocument,
  getOwnerWindow,
  prefersReducedMotion,
  type Destroyable,
} from "./dom-base.js";

export interface PrependScrollAnchor {
  readonly element: HTMLElement | null;
  readonly offsetFromViewportTop: number;
  readonly scrollHeight: number;
  readonly scrollTop: number;
}

export interface StreamScrollerEdges {
  readonly canScrollUp: boolean;
  readonly canScrollDown: boolean;
}

export interface StreamScrollerOptions {
  viewport: HTMLElement;
  content?: HTMLElement | null;
  thresholdPx?: number;
  initialPinned?: boolean;
  onPinChange?: (pinned: boolean) => void;
  onEdgeChange?: (edges: StreamScrollerEdges) => void;
}

export interface StreamScrollerHandle extends Destroyable {
  isPinned(): boolean;
  canScrollUp(): boolean;
  canScrollDown(): boolean;
  pinToBottom(behavior?: ScrollBehavior): void;
  notifyContentGrew(): void;
  capturePrependAnchor(): PrependScrollAnchor | null;
  restorePrependAnchor(anchor: PrependScrollAnchor | null): void;
}

export function createStreamScroller(
  options: StreamScrollerOptions,
): StreamScrollerHandle {
  const {
    viewport,
    content,
    thresholdPx = 32,
    initialPinned = true,
    onPinChange,
    onEdgeChange,
  } = options;
  const threshold = Math.max(1, thresholdPx);
  const doc = getOwnerDocument(viewport);
  const win = getOwnerWindow(viewport);
  const bag = createDisposeBag();

  let pinned = initialPinned;
  let canUp = false;
  let canDown = false;
  let progTop: number | null = null;
  let lastTop = viewport.scrollTop;
  let rafId: number | null = null;

  const setPinned = (next: boolean): void => {
    if (pinned === next) return;
    pinned = next;
    viewport.dataset["pinned"] = String(next);
    onPinChange?.(next);
  };
  viewport.dataset["pinned"] = String(pinned);

  let anchorRestoreTop: number | null = null;
  let anchorRestorePinned = false;

  const syncEdges = (notify = true): void => {
    const nextUp = viewport.scrollTop > 1;
    const nextDown =
      viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight >
      threshold;
    if (nextUp === canUp && nextDown === canDown) return;
    canUp = nextUp;
    canDown = nextDown;
    viewport.dataset["canScrollUp"] = String(canUp);
    viewport.dataset["canScrollDown"] = String(canDown);
    if (notify) {
      onEdgeChange?.({ canScrollUp: canUp, canScrollDown: canDown });
    }
  };
  viewport.dataset["canScrollUp"] = "false";
  viewport.dataset["canScrollDown"] = "false";
  syncEdges(false);

  const scrollBottom = (behavior: ScrollBehavior = "auto"): void => {
    if (viewport.clientHeight === 0 && viewport.scrollHeight === 0) return;
    const b =
      behavior === "smooth" && prefersReducedMotion(doc) ? "auto" : behavior;
    const top = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    lastTop = viewport.scrollTop;
    progTop = top;
    if (
      b === "smooth" &&
      typeof viewport.scrollTo === "function" &&
      Math.abs(top - lastTop) > 1
    ) {
      viewport.scrollTo({ top, behavior: "smooth" });
    } else {
      viewport.scrollTop = top;
      lastTop = viewport.scrollTop;
    }
    syncEdges();
  };

  const cancelRaf = (): void => {
    if (rafId !== null) {
      win.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const scheduleFollow = (): void => {
    if (bag.isDestroyed) return;
    if (typeof win.requestAnimationFrame !== "function") {
      if (pinned) scrollBottom();
      else syncEdges();
      return;
    }
    if (rafId === null) {
      rafId = win.requestAnimationFrame(() => {
        rafId = null;
        if (bag.isDestroyed) return;
        if (pinned) scrollBottom();
        else syncEdges();
      });
    }
  };

  const clearProgTop = (): void => {
    progTop = null;
    anchorRestoreTop = null;
  };
  bag.listen(viewport, "wheel", clearProgTop, { passive: true });
  bag.listen(viewport, "touchstart", clearProgTop, { passive: true });
  bag.listen(viewport, "pointerdown", clearProgTop, { passive: true });

  bag.listen(
    viewport,
    "scroll",
    () => {
      if (viewport.clientHeight === 0 && viewport.scrollHeight === 0) return;
      const curTop = viewport.scrollTop;
      syncEdges();
      if (anchorRestoreTop !== null) {
        const targetTop = anchorRestoreTop;
        const restorePinned = anchorRestorePinned;
        anchorRestoreTop = null;
        if (Math.abs(curTop - targetTop) <= 1) {
          lastTop = curTop;
          setPinned(
            restorePinned ||
              viewport.scrollHeight - curTop - viewport.clientHeight <=
                threshold,
          );
          return;
        }
      }
      if (progTop !== null) {
        if (
          Math.abs(curTop - progTop) <= 1 ||
          viewport.scrollHeight - curTop - viewport.clientHeight <= threshold
        ) {
          progTop = null;
          lastTop = curTop;
          setPinned(true);
          return;
        }
        if (curTop >= lastTop - 1) {
          lastTop = curTop;
          return;
        }
        progTop = null;
      }
      lastTop = curTop;
      setPinned(
        viewport.scrollHeight - curTop - viewport.clientHeight <= threshold,
      );
    },
    { passive: true },
  );

  if (win.ResizeObserver) {
    const ro = new win.ResizeObserver(scheduleFollow);
    ro.observe(viewport);
    if (content && content !== viewport) ro.observe(content);
    bag.add(() => ro.disconnect());
  }
  bag.add(cancelRaf);

  return {
    isPinned: () => pinned,
    canScrollUp: () => canUp,
    canScrollDown: () => canDown,
    pinToBottom(behavior = "auto") {
      setPinned(true);
      cancelRaf();
      scrollBottom(behavior);
    },
    notifyContentGrew: scheduleFollow,
    capturePrependAnchor(): PrependScrollAnchor | null {
      const host = content ?? viewport;
      const vpRect = viewport.getBoundingClientRect();
      let candidate: HTMLElement | null = null;
      let offset = 0;
      for (let el = host.firstElementChild; el; el = el.nextElementSibling) {
        if (!(el instanceof win.HTMLElement) || el.hidden) continue;
        const rect = el.getBoundingClientRect();
        if (rect.bottom > vpRect.top) {
          candidate = el;
          offset = rect.top - vpRect.top;
          break;
        }
      }
      return {
        element: candidate,
        offsetFromViewportTop: offset,
        scrollHeight: viewport.scrollHeight,
        scrollTop: viewport.scrollTop,
      };
    },
    restorePrependAnchor(anchor: PrependScrollAnchor | null): void {
      if (!anchor) return;
      let nextTop: number;
      if (anchor.element && anchor.element.isConnected) {
        const vpRect = viewport.getBoundingClientRect();
        const elRect = anchor.element.getBoundingClientRect();
        const delta = elRect.top - vpRect.top - anchor.offsetFromViewportTop;
        nextTop = Math.max(0, viewport.scrollTop + delta);
      } else {
        const heightDelta = viewport.scrollHeight - anchor.scrollHeight;
        nextTop = Math.max(0, anchor.scrollTop + heightDelta);
      }
      anchorRestorePinned = pinned;
      anchorRestoreTop = nextTop;
      progTop = null;
      lastTop = nextTop;
      viewport.scrollTop = nextTop;
      syncEdges();
    },
    destroy: () => bag.destroy(),
  };
}

export interface AutoHideScrollbarOptions {
  container: HTMLElement;
  idleMs?: number;
}

export function trackAutoHideScrollbars(
  options: AutoHideScrollbarOptions,
): Destroyable & { reveal(): void } {
  const { container, idleMs = 900 } = options;
  const ms = Math.max(100, idleMs);
  const doc = getOwnerDocument(container);
  const win = getOwnerWindow(container);
  const bag = createDisposeBag();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let hideAt = 0;
  const expire = () => {
    const remaining = hideAt - performance.now();
    if (remaining > 0) {
      timer = setTimeout(expire, Math.ceil(remaining));
    } else {
      timer = undefined;
      delete container.dataset["scrolling"];
    }
  };
  const reveal = () => {
    if (bag.isDestroyed) return;
    hideAt = performance.now() + ms;
    if (timer !== undefined) return;
    container.dataset["scrolling"] = "true";
    timer = setTimeout(expire, ms);
  };
  const scrollTarget: EventTarget =
    container === doc.documentElement ? win : container;
  bag.listen(scrollTarget, "scroll", reveal, { passive: true });
  bag.add(() => {
    clearTimeout(timer);
    delete container.dataset["scrolling"];
  });
  return { reveal, destroy: () => bag.destroy() };
}
