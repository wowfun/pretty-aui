import {
  createDisposeBag,
  getEffectiveDirection,
  getOwnerDocument,
  getOwnerWindow,
  setCssVar,
  setInlineStyle,
  type Destroyable,
} from "./dom.js";

export type LogicalSide =
  "top" | "bottom" | "left" | "right" | "inline-start" | "inline-end";

export type PhysicalSide = "top" | "bottom" | "left" | "right";
export type PlacementAlign = "start" | "center" | "end";

export interface RectLike {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SizeLike {
  readonly width: number;
  readonly height: number;
}

export interface PlacementInput {
  anchor: RectLike;
  floating: SizeLike;
  boundary: RectLike;
  side?: LogicalSide;
  align?: PlacementAlign;
  dir?: "ltr" | "rtl";
  sideOffset?: number;
  alignOffset?: number;
  collisionPadding?: number;
  avoidCollisions?: boolean;
}

export interface PlacementResult {
  x: number;
  y: number;
  side: PhysicalSide;
  align: PlacementAlign;
  availableWidth: number;
  availableHeight: number;
}

export function resolvePhysicalSide(
  side: LogicalSide,
  dir: "ltr" | "rtl",
): PhysicalSide {
  if (side === "inline-start") return dir === "rtl" ? "right" : "left";
  if (side === "inline-end") return dir === "rtl" ? "left" : "right";
  return side;
}

export function computePlacement(input: PlacementInput): PlacementResult {
  const dir = input.dir ?? "ltr";
  let side = resolvePhysicalSide(input.side ?? "bottom", dir);
  const align = input.align ?? "start";
  const gap = input.sideOffset ?? 6;
  const alignOff = input.alignOffset ?? 0;
  const pad = input.collisionPadding ?? 8;
  const avoid = input.avoidCollisions ?? true;

  const { anchor: a, floating: f, boundary: b } = input;
  const minX = b.x + pad;
  const maxX = Math.max(minX, b.x + b.width - pad);
  const minY = b.y + pad;
  const maxY = Math.max(minY, b.y + b.height - pad);

  const spT = Math.max(0, a.y - gap - minY);
  const spB = Math.max(0, maxY - (a.y + a.height + gap));
  const spL = Math.max(0, a.x - gap - minX);
  const spR = Math.max(0, maxX - (a.x + a.width + gap));

  if (avoid) {
    if (side === "bottom" && f.height > spB && spT > spB) side = "top";
    else if (side === "top" && f.height > spT && spB > spT) side = "bottom";
    else if (side === "right" && f.width > spR && spL > spR) side = "left";
    else if (side === "left" && f.width > spL && spR > spL) side = "right";
  }

  let x = 0;
  let y = 0;
  if (side === "top" || side === "bottom") {
    y = side === "bottom" ? a.y + a.height + gap : a.y - gap - f.height;
    const ea =
      dir === "rtl" && align !== "center"
        ? align === "start"
          ? "end"
          : "start"
        : align;
    x =
      ea === "start"
        ? a.x + alignOff
        : ea === "end"
          ? a.x + a.width - f.width - alignOff
          : a.x + (a.width - f.width) / 2 + alignOff;
  } else {
    x = side === "right" ? a.x + a.width + gap : a.x - gap - f.width;
    y =
      align === "start"
        ? a.y + alignOff
        : align === "end"
          ? a.y + a.height - f.height - alignOff
          : a.y + (a.height - f.height) / 2 + alignOff;
  }

  if (avoid) {
    x = Math.min(Math.max(x, minX), Math.max(minX, maxX - f.width));
    y = Math.min(Math.max(y, minY), Math.max(minY, maxY - f.height));
  }

  return {
    x: Math.round(x * 100) / 100,
    y: Math.round(y * 100) / 100,
    side,
    align,
    availableWidth: Math.floor(
      side === "left" ? spL : side === "right" ? spR : Math.max(0, maxX - minX),
    ),
    availableHeight: Math.floor(
      side === "top" ? spT : side === "bottom" ? spB : Math.max(0, maxY - minY),
    ),
  };
}

export interface TrackPositionOptions {
  anchor: HTMLElement | (() => RectLike);
  floating: HTMLElement;
  side?: LogicalSide;
  align?: PlacementAlign;
  sideOffset?: number;
  alignOffset?: number;
  collisionPadding?: number;
  avoidCollisions?: boolean;
  onUpdate?: (result: PlacementResult) => void;
}

export interface PositionTracker extends Destroyable {
  updateNow(): PlacementResult;
  wake(): void;
}

export function trackPosition(options: TrackPositionOptions): PositionTracker {
  const { floating } = options;
  const doc = getOwnerDocument(floating);
  const win = getOwnerWindow(floating);
  const bag = createDisposeBag();
  let rafId: number | null = null;
  let still = 0;
  let lastSig = "";

  const apply = (): { res: PlacementResult; moved: boolean } => {
    const aRect =
      typeof options.anchor === "function"
        ? options.anchor()
        : (() => {
            const r = options.anchor.getBoundingClientRect();
            return { x: r.left, y: r.top, width: r.width, height: r.height };
          })();
    const fr = floating.getBoundingClientRect();
    const vv = win.visualViewport;
    const de = doc.documentElement;
    const boundary: RectLike =
      vv && vv.width > 0 && vv.height > 0
        ? {
            x: vv.offsetLeft,
            y: vv.offsetTop,
            width: vv.width,
            height: vv.height,
          }
        : {
            x: 0,
            y: 0,
            width: de?.clientWidth || win.innerWidth || 1024,
            height: de?.clientHeight || win.innerHeight || 768,
          };
    const dir = getEffectiveDirection(
      typeof options.anchor === "function" ? floating : options.anchor,
    );
    const res = computePlacement({
      ...options,
      anchor: aRect,
      floating: {
        width: fr.width || floating.offsetWidth,
        height: fr.height || floating.offsetHeight,
      },
      boundary,
      dir,
    });
    const sig = `${aRect.x},${aRect.y}|${res.x},${res.y},${res.side},${res.availableWidth},${res.availableHeight}`;
    const moved = sig !== lastSig;
    if (moved) {
      lastSig = sig;
      setInlineStyle(floating, "position", "fixed");
      setInlineStyle(floating, "left", `${res.x}px`);
      setInlineStyle(floating, "top", `${res.y}px`);
      setCssVar(floating, "--aui-available-width", `${res.availableWidth}px`);
      setCssVar(floating, "--aui-available-height", `${res.availableHeight}px`);
      floating.dataset["side"] = res.side;
      floating.dataset["align"] = res.align;
      options.onUpdate?.(res);
    }
    return { res, moved };
  };

  const tick = (): void => {
    rafId = null;
    if (bag.isDestroyed) return;
    still = apply().moved ? 0 : still + 1;
    if (still < 3) rafId = win.requestAnimationFrame(tick);
  };

  const wake = (): void => {
    if (bag.isDestroyed) return;
    still = 0;
    apply();
    if (rafId === null && typeof win.requestAnimationFrame === "function") {
      rafId = win.requestAnimationFrame(tick);
    }
  };

  apply();
  bag.listen(doc, "scroll", wake, { capture: true, passive: true });
  bag.listen(win, "resize", wake, { passive: true });
  if (win.visualViewport) {
    bag.listen(win.visualViewport, "resize", wake, { passive: true });
    bag.listen(win.visualViewport, "scroll", wake, { passive: true });
  }
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(wake);
    ro.observe(floating);
    if (typeof options.anchor !== "function") ro.observe(options.anchor);
    bag.add(() => ro.disconnect());
  }
  if (
    typeof MutationObserver !== "undefined" &&
    typeof options.anchor !== "function"
  ) {
    const rootNode = options.anchor.getRootNode();
    const observeRoot =
      rootNode && rootNode !== doc && "nodeType" in rootNode
        ? rootNode
        : (doc.body ?? doc.documentElement);
    if (observeRoot) {
      const mo = new MutationObserver((records) => {
        if (records.every((r) => floating.contains(r.target))) return;
        wake();
      });
      mo.observe(observeRoot, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class", "style", "hidden", "open"],
      });
      bag.add(() => mo.disconnect());
    }
  }
  bag.add(() => {
    if (rafId !== null) win.cancelAnimationFrame(rafId);
  });

  return {
    updateNow: () => apply().res,
    wake,
    destroy: () => bag.destroy(),
  };
}
