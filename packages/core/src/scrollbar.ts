import {
  createDisposeBag,
  getOwnerDocument,
  getOwnerWindow,
  setCssVar,
  setInlineStyle,
  type Destroyable,
} from "./dom-base.js";

export interface ScrollbarCompensationOptions {
  scrollContainer: HTMLElement;
  target?: HTMLElement;
  property?: string;
}

export interface ScrollbarCompensationHandle extends Destroyable {
  measure(): number;
}

export function computeScrollbarWidth(el: HTMLElement): number {
  const doc = getOwnerDocument(el);
  const win = getOwnerWindow(el);
  if (el === doc.documentElement || el === doc.body) {
    return Math.max(
      0,
      (win.innerWidth || doc.documentElement.clientWidth) -
        doc.documentElement.clientWidth,
    );
  }
  const s = win.getComputedStyle(el);
  const borders =
    (Number.parseFloat(s.borderLeftWidth) || 0) +
    (Number.parseFloat(s.borderRightWidth) || 0);
  return Math.max(0, Math.round(el.offsetWidth - el.clientWidth - borders));
}

export function measureScrollbarCompensation(
  options: ScrollbarCompensationOptions,
): ScrollbarCompensationHandle {
  const { scrollContainer } = options;
  const target = options.target ?? scrollContainer;
  const prop = options.property ?? "--aui-scrollbar-width";
  const bag = createDisposeBag();
  const measure = (): number => {
    const w = computeScrollbarWidth(scrollContainer);
    setCssVar(target, prop, `${w}px`);
    return w;
  };
  measure();
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(measure);
    ro.observe(scrollContainer);
    bag.add(() => ro.disconnect());
  }
  bag.listen(getOwnerWindow(scrollContainer), "resize", measure, {
    passive: true,
  });
  bag.add(() => setCssVar(target, prop, null));
  return { measure, destroy: () => bag.destroy() };
}

export interface ScrollLockOptions {
  scrollContainer: HTMLElement;
  target?: HTMLElement;
  property?: string;
}

interface SharedLockState {
  count: number;
  width: number;
  prevOv: string;
  prevPad: string;
  props: Map<HTMLElement, Map<string, { count: number; prev: string }>>;
}

const activeLocks = /* @__PURE__ */ new WeakMap<HTMLElement, SharedLockState>();

export function lockScrollContainer(options: ScrollLockOptions): Destroyable {
  const { scrollContainer: el } = options;
  const target = options.target ?? el;
  const prop = options.property ?? "--aui-scrollbar-width";

  let state = activeLocks.get(el);
  if (!state) {
    const w = computeScrollbarWidth(el);
    const prevOv = el.style.getPropertyValue("overflow");
    const prevPad = el.style.getPropertyValue("padding-inline-end");
    const cs = getOwnerWindow(el).getComputedStyle(el);
    const curPad =
      Number.parseFloat(cs.paddingInlineEnd) ||
      Number.parseFloat(cs.paddingRight) ||
      0;
    state = {
      count: 0,
      width: w,
      prevOv,
      prevPad,
      props: new Map(),
    };
    activeLocks.set(el, state);
    setInlineStyle(el, "overflow", "hidden");
    if (w > 0) setInlineStyle(el, "padding-inline-end", `${curPad + w}px`);
  }

  state.count += 1;
  let targetMap = state.props.get(target);
  if (!targetMap) {
    targetMap = new Map();
    state.props.set(target, targetMap);
  }
  const existingProp = targetMap.get(prop);
  if (existingProp) {
    existingProp.count += 1;
  } else {
    targetMap.set(prop, {
      count: 1,
      prev: target.style.getPropertyValue(prop),
    });
    setCssVar(target, prop, `${state.width}px`);
  }

  let done = false;
  return {
    destroy() {
      if (done) return;
      done = true;
      const cur = activeLocks.get(el);
      if (!cur) return;

      const tMap = cur.props.get(target);
      const pEntry = tMap?.get(prop);
      if (pEntry) {
        pEntry.count -= 1;
        if (pEntry.count <= 0) {
          tMap!.delete(prop);
          setCssVar(target, prop, pEntry.prev || null);
        }
      }

      cur.count -= 1;
      if (cur.count <= 0) {
        activeLocks.delete(el);
        setInlineStyle(el, "overflow", cur.prevOv || null);
        setInlineStyle(el, "padding-inline-end", cur.prevPad || null);
      }
    },
  };
}
