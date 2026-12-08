import {
  createDisposeBag,
  getOwnerDocument,
  getOwnerWindow,
  prefersReducedMotion,
  type Destroyable,
} from "./dom.js";

export interface StreamScrollerOptions {
  viewport: HTMLElement;
  content?: HTMLElement | null;
  thresholdPx?: number;
  initialPinned?: boolean;
  onPinChange?: (pinned: boolean) => void;
}

export interface StreamScrollerHandle extends Destroyable {
  isPinned(): boolean;
  pinToBottom(behavior?: ScrollBehavior): void;
  notifyContentGrew(): void;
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
  } = options;
  const threshold = Math.max(1, thresholdPx);
  const doc = getOwnerDocument(viewport);
  const win = getOwnerWindow(viewport);
  const bag = createDisposeBag();

  let pinned = initialPinned;
  let progTop: number | null = null;
  let rafId: number | null = null;

  const setPinned = (next: boolean): void => {
    if (pinned === next) return;
    pinned = next;
    viewport.dataset["pinned"] = String(next);
    onPinChange?.(next);
  };
  viewport.dataset["pinned"] = String(pinned);

  const scrollBottom = (behavior: ScrollBehavior = "auto"): void => {
    const b =
      behavior === "smooth" && prefersReducedMotion(doc) ? "auto" : behavior;
    const top = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    progTop = top;
    if (b === "smooth" && typeof viewport.scrollTo === "function") {
      viewport.scrollTo({ top, behavior: "smooth" });
    } else {
      viewport.scrollTop = top;
    }
  };

  const cancelRaf = (): void => {
    if (rafId !== null) {
      win.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const scheduleFollow = (): void => {
    if (!pinned || bag.isDestroyed) return;
    if (typeof win.requestAnimationFrame !== "function") {
      scrollBottom();
      return;
    }
    if (rafId === null) {
      rafId = win.requestAnimationFrame(() => {
        rafId = null;
        if (pinned && !bag.isDestroyed) scrollBottom();
      });
    }
  };

  bag.listen(
    viewport,
    "scroll",
    () => {
      if (progTop !== null && Math.abs(viewport.scrollTop - progTop) <= 1) {
        progTop = null;
        return;
      }
      progTop = null;
      setPinned(
        viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <=
          threshold,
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
    pinToBottom(behavior = "auto") {
      setPinned(true);
      cancelRaf();
      scrollBottom(behavior);
    },
    notifyContentGrew: scheduleFollow,
    destroy: () => bag.destroy(),
  };
}

export interface AutoHideScrollbarOptions {
  container: HTMLElement;
  idleMs?: number;
}

export function trackAutoHideScrollbars(
  options: AutoHideScrollbarOptions,
): Destroyable {
  const { container, idleMs = 900 } = options;
  const ms = Math.max(100, idleMs);
  const bag = createDisposeBag();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clr = () => {
    clearTimeout(timer);
    delete container.dataset["scrolling"];
  };
  bag.listen(
    container,
    "scroll",
    () => {
      container.dataset["scrolling"] = "true";
      clearTimeout(timer);
      timer = setTimeout(clr, ms);
    },
    { passive: true },
  );
  bag.add(clr);
  return bag;
}
