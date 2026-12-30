import { getOverlayRoot, getOwnerDocument } from "@pretty-aui/core/dom";
import {
  syncColorScheme,
  type ColorSchemeHandle,
  type ThemePreference,
} from "@pretty-aui/core/controls";
import {
  bindDrawerBehavior,
  type DrawerBehaviorHandle,
  type DrawerBehaviorOptions,
} from "@pretty-aui/core/overlays";

export interface DrawerLabels {
  readonly close?: string;
}

export interface CreateDrawerOptions extends Omit<
  DrawerBehaviorOptions,
  "drawer" | "backdrop"
> {
  readonly doc?: Document;
  readonly overlayParent?: ParentNode | null;
  readonly title?: string;
  readonly ariaLabel?: string;
  readonly theme?: ThemePreference;
  readonly labels?: DrawerLabels;
}

export interface MountedDrawer {
  readonly element: HTMLElement;
  readonly backdrop: HTMLElement | null;
  readonly body: HTMLElement;
  readonly behavior: DrawerBehaviorHandle;
  readonly colorScheme: ColorSchemeHandle | null;
  destroy(): void;
}

export function mountDrawer(
  options: DrawerBehaviorOptions,
): DrawerBehaviorHandle {
  options.drawer.classList.add("aui-root", "aui-drawer");
  return bindDrawerBehavior(options);
}

export function createDrawer(options: CreateDrawerOptions = {}): MountedDrawer {
  const anchor = options.triggers?.[0];
  const doc = options.doc ?? getOwnerDocument(options.overlayParent ?? anchor);
  const parent = getOverlayRoot(anchor ?? doc, options.overlayParent);
  const modal = options.modal ?? true;

  let backdrop: HTMLElement | null = null;
  if (modal) {
    backdrop = doc.createElement("div");
    backdrop.className = "aui-root aui-drawer-backdrop";
    backdrop.hidden = true;
    parent.appendChild(backdrop);
  }

  const drawer = doc.createElement("aside");
  drawer.className = "aui-root aui-drawer";
  drawer.hidden = true;
  if (options.ariaLabel) {
    drawer.setAttribute("aria-label", options.ariaLabel);
  }

  const closeButtons: HTMLElement[] = [...(options.closeButtons ?? [])];
  if (options.title) {
    const header = doc.createElement("header");
    header.className = "aui-drawer__header";
    const h2 = doc.createElement("h2");
    h2.className = "aui-drawer__title";
    const titleId = `aui-drawer-title-${Math.random().toString(36).slice(2, 8)}`;
    h2.id = titleId;
    h2.textContent = options.title;
    if (!options.ariaLabel) drawer.setAttribute("aria-labelledby", titleId);

    const closeBtn = doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "aui-btn";
    closeBtn.textContent = options.labels?.close ?? "Close";
    closeButtons.push(closeBtn);
    header.append(h2, closeBtn);
    drawer.appendChild(header);
  }

  const body = doc.createElement("div");
  body.className = "aui-drawer__body";
  drawer.appendChild(body);
  parent.appendChild(drawer);

  const colorScheme = options.theme
    ? syncColorScheme({ root: drawer, theme: options.theme })
    : null;

  const behavior = bindDrawerBehavior({
    ...options,
    drawer,
    backdrop,
    closeButtons,
  });

  return {
    element: drawer,
    backdrop,
    body,
    behavior,
    colorScheme,
    destroy() {
      behavior.destroy();
      colorScheme?.destroy();
      drawer.remove();
      backdrop?.remove();
    },
  };
}
