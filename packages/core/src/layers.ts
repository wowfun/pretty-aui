import {
  createDisposeBag,
  getOwnerDocument,
  isComposingKeyEvent,
  isShadowRoot,
  trackModalSurface,
  type Destroyable,
  type DisposeBag,
} from "./dom-base.js";

export type LayerDismissReason =
  "escape" | "backdrop" | "outside-press" | "programmatic";

export interface LayerOptions {
  surface: HTMLElement;
  backdrop?: HTMLElement | null;
  anchors?: readonly (HTMLElement | null | undefined)[];
  modal?: boolean;
  parent?: LayerHandle | null;
  closeOnEscape?: boolean;
  closeOnOutsidePress?: boolean;
  onDismiss: (reason: LayerDismissReason) => void;
}

export interface LayerHandle extends Destroyable {
  readonly id: symbol;
  readonly surface: HTMLElement;
  readonly modal: boolean;
  readonly parent: LayerHandle | null;
  isTopmost(): boolean;
  containsTarget(target: Node | null): boolean;
  dismiss(reason?: LayerDismissReason): void;
}

interface InternalLayer extends LayerHandle {
  readonly options: LayerOptions;
  active: boolean;
}

interface DocStack {
  readonly layers: InternalLayer[];
  register(options: LayerOptions): LayerHandle;
}

const stacks = /* @__PURE__ */ new WeakMap<Document, DocStack>();

function isPrimaryPointer(ev: PointerEvent): boolean {
  return ev.pointerType === "mouse" ? ev.button === 0 : ev.isPrimary !== false;
}

function isDescendant(child: LayerHandle, ancestor: LayerHandle): boolean {
  for (let c = child.parent; c; c = c.parent) {
    if (c.id === ancestor.id) return true;
  }
  return false;
}

function pathFromNode(target: Node | null): EventTarget[] {
  const path: EventTarget[] = [];
  for (let cur: Node | null = target; cur;) {
    path.push(cur);
    if (cur.parentNode) {
      cur = cur.parentNode;
    } else if (isShadowRoot(cur)) {
      cur = cur.host;
    } else {
      break;
    }
  }
  return path;
}

function createDocStack(doc: Document): DocStack {
  const layers: InternalLayer[] = [];
  let listeners: DisposeBag | null = null;
  let armed: { id: symbol; pointerId: number } | null = null;

  const containsOwn = (
    layer: InternalLayer,
    path: readonly EventTarget[],
  ): boolean => {
    if (path.includes(layer.surface)) return true;
    for (const a of layer.options.anchors ?? []) {
      if (a && path.includes(a)) return true;
    }
    return false;
  };

  const containsInTree = (
    layer: InternalLayer,
    path: readonly EventTarget[],
  ): boolean => {
    if (path.length === 0) return false;
    if (containsOwn(layer, path)) return true;
    for (const c of layers) {
      if (c !== layer && isDescendant(c, layer) && containsOwn(c, path)) {
        return true;
      }
    }
    return false;
  };

  const isBackdropPoint = (
    layer: InternalLayer,
    ev: PointerEvent,
    path: readonly EventTarget[],
  ): boolean => {
    const target = (path[0] as Node | undefined) ?? null;
    for (const a of layer.options.anchors ?? []) {
      if (a && path.includes(a)) return false;
    }
    if (path.length > 0) {
      for (const c of layers) {
        if (c !== layer && isDescendant(c, layer) && containsOwn(c, path)) {
          return false;
        }
      }
    }
    const { backdrop, surface } = layer.options;
    if (backdrop && backdrop !== surface) {
      return path.includes(backdrop) && !path.includes(surface);
    }
    const r = surface.getBoundingClientRect();
    if (r.width > 0 || r.height > 0) {
      if (
        ev.clientX >= r.left &&
        ev.clientX <= r.right &&
        ev.clientY >= r.top &&
        ev.clientY <= r.bottom
      ) {
        return false;
      }
      return (
        target === surface ||
        backdrop === surface ||
        target === doc.documentElement ||
        target === doc.body
      );
    }
    return (
      (surface.tagName === "DIALOG" || backdrop === surface) &&
      target === surface
    );
  };

  const detach = (): void => {
    armed = null;
    listeners?.destroy();
    listeners = null;
  };

  const ensure = (): void => {
    if (listeners) return;
    const bag = createDisposeBag();
    bag.listen(
      doc,
      "keydown",
      (ev: KeyboardEvent) => {
        if (
          ev.key !== "Escape" ||
          ev.defaultPrevented ||
          isComposingKeyEvent(ev)
        ) {
          return;
        }
        const top = layers[layers.length - 1];
        if (!top || top.options.closeOnEscape === false) return;
        ev.preventDefault();
        ev.stopPropagation();
        top.options.onDismiss("escape");
      },
      true,
    );
    bag.listen(
      doc,
      "pointerdown",
      (ev: PointerEvent) => {
        armed = null;
        if (!isPrimaryPointer(ev)) return;
        const top = layers[layers.length - 1];
        if (!top) return;
        const path = ev.composedPath();
        if (top.modal) {
          if (
            top.options.closeOnOutsidePress !== false &&
            isBackdropPoint(top, ev, path)
          ) {
            armed = { id: top.id, pointerId: ev.pointerId };
          }
          return;
        }
        const de = doc.documentElement;
        if (
          de &&
          de.clientWidth > 0 &&
          de.clientHeight > 0 &&
          (ev.clientX >= de.clientWidth || ev.clientY >= de.clientHeight)
        ) {
          return;
        }
        for (let i = layers.length - 1; i >= 0; i -= 1) {
          const l = layers[i]!;
          if (l.modal || containsInTree(l, path)) break;
          if (l.options.closeOnOutsidePress !== false) {
            l.options.onDismiss("outside-press");
          }
        }
      },
      true,
    );
    bag.listen(
      doc,
      "pointerup",
      (ev: PointerEvent) => {
        const cur = armed;
        armed = null;
        if (!cur || cur.pointerId !== ev.pointerId) return;
        const top = layers[layers.length - 1];
        if (
          !top ||
          top.id !== cur.id ||
          !top.modal ||
          top.options.closeOnOutsidePress === false
        ) {
          return;
        }
        const composed = ev.composedPath();
        const root = top.surface.getRootNode() as Document | ShadowRoot;
        const hit =
          typeof root.elementFromPoint === "function" &&
          Number.isFinite(ev.clientX) &&
          Number.isFinite(ev.clientY)
            ? root.elementFromPoint(ev.clientX, ev.clientY)
            : null;
        const hitPath =
          hit && hit !== composed[0] ? pathFromNode(hit) : composed;
        if (isBackdropPoint(top, ev, hitPath)) {
          top.options.onDismiss("backdrop");
        }
      },
      true,
    );
    bag.listen(
      doc,
      "pointercancel",
      (ev: PointerEvent) => {
        if (armed?.pointerId === ev.pointerId) armed = null;
      },
      true,
    );
    listeners = bag;
  };

  return {
    layers,
    register(options: LayerOptions): LayerHandle {
      const id = Symbol();
      let parent = options.parent ?? null;
      if (!parent && options.anchors) {
        outer: for (let i = layers.length - 1; i >= 0; i -= 1) {
          for (const a of options.anchors) {
            if (a && layers[i]!.surface.contains(a)) {
              parent = layers[i]!;
              break outer;
            }
          }
        }
      }
      const modal = Boolean(options.modal);
      const untrackModal = modal ? trackModalSurface(options.surface) : null;
      const layer: InternalLayer = {
        id,
        surface: options.surface,
        modal,
        parent,
        options,
        active: true,
        isTopmost: () => layers[layers.length - 1]?.id === id,
        containsTarget: (t) => containsInTree(layer, pathFromNode(t)),
        dismiss: (r = "programmatic") => {
          if (layer.active) options.onDismiss(r);
        },
        destroy: () => {
          if (!layer.active) return;
          layer.active = false;
          untrackModal?.();
          if (armed?.id === id) armed = null;
          const idx = layers.indexOf(layer);
          if (idx !== -1) layers.splice(idx, 1);
          if (layers.length === 0) detach();
        },
      };
      layers.push(layer);
      ensure();
      return layer;
    },
  };
}

export function registerLayer(options: LayerOptions): LayerHandle {
  const doc = getOwnerDocument(options.surface);
  let stack = stacks.get(doc);
  if (!stack) {
    stack = createDocStack(doc);
    stacks.set(doc, stack);
  }
  return stack.register(options);
}

export function getActiveLayerCount(doc: Document = document): number {
  return stacks.get(doc)?.layers.length ?? 0;
}
