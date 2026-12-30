import { describe, expect, it, vi } from "vitest";
import { bindNativeDialog as bindNativeDialogDirect } from "@pretty-aui/core/native-dialog";
import {
  bindDialogBehavior,
  bindDisclosureBehavior,
  bindMenuBehavior,
  bindNativeDialog,
  bindPopoverBehavior,
  bindTabsBehavior,
  computePlacement,
  createChoiceModel,
  createFocusController,
  createNoticeTimer,
  createPointerCorridor,
  createStreamScroller,
  focusWithoutRing,
  getActiveElementInScope,
  getActiveLayerCount,
  getDialogRoot,
  getEffectiveDirection,
  getOverlayRoot,
  getTabbableElements,
  hasBlockingModal,
  isElementVisible,
  lockScrollContainer,
  measureScrollbarCompensation,
  reconcileChildren,
  registerLayer,
  resolveEffectiveTheme,
  syncColorScheme,
  syncPortalTheme,
  trackAutoHideScrollbars,
  trackInputModality,
  trackPosition,
} from "@pretty-aui/core";

function pointerEvent(
  type: string,
  init: PointerEventInit & { pointerType?: string } = {},
): PointerEvent {
  const ev = new MouseEvent(type, {
    composed: init.composed ?? false,
    bubbles: true,
    cancelable: true,
    button: init.button ?? 0,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
  });
  Object.defineProperties(ev, {
    pointerId: { value: init.pointerId ?? 1 },
    pointerType: { value: init.pointerType ?? "mouse" },
    isPrimary: { value: init.isPrimary ?? true },
  });
  return ev as unknown as PointerEvent;
}

describe("@pretty-aui/core layers, modal backdrop gestures & multi-document isolation", () => {
  it("resolves overlay parents in the owner's realm, including dialogs being built in a shadow root", () => {
    const frame = document.body.appendChild(document.createElement("iframe"));
    try {
      const doc = frame.contentDocument!;
      const host = doc.body.appendChild(doc.createElement("div"));
      const shadow = host.attachShadow({ mode: "open" });
      const dialog = shadow.appendChild(doc.createElement("dialog"));
      const trigger = dialog.appendChild(doc.createElement("button"));
      expect(getOverlayRoot(trigger)).toBe(dialog);
      expect(getOverlayRoot(trigger, host)).toBe(host);
      expect(getOverlayRoot(dialog)).toBe(dialog);
      expect(getDialogRoot(trigger)).toBe(shadow);
      expect(getDialogRoot(trigger, host)).toBe(host);
      shadow.append(trigger);
      expect(getOverlayRoot(trigger)).toBe(shadow);
      expect(getOverlayRoot(host)).toBe(doc.body);
      expect(getDialogRoot(host)).toBe(doc.body);
    } finally {
      frame.remove();
    }
  });

  it("follows non-composed scrolls in nested anchor roots until teardown", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const outer = host
      .attachShadow({ mode: "open" })
      .appendChild(document.createElement("div"));
    const inner = outer
      .attachShadow({ mode: "open" })
      .appendChild(document.createElement("div"));
    const anchor = inner.appendChild(document.createElement("button"));
    const floating = inner.appendChild(document.createElement("div"));
    const reads = vi.spyOn(anchor, "getBoundingClientRect");
    const tracker = trackPosition({
      anchor,
      floating,
      observeMutations: false,
    });
    try {
      reads.mockClear();
      floating.dispatchEvent(new Event("scroll"));
      expect(reads).not.toHaveBeenCalled();
      inner.dispatchEvent(new Event("scroll"));
      outer.dispatchEvent(new Event("scroll"));
      expect(reads).toHaveBeenCalledTimes(2);
      tracker.destroy();
      inner.dispatchEvent(new Event("scroll"));
      expect(reads).toHaveBeenCalledTimes(2);
    } finally {
      tracker.destroy();
      host.remove();
    }
  });

  it("tracks opted-in shadow hosts without mutating unrelated web components", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const shadow = host.attachShadow({ mode: "open" });
    const shadowBtn = shadow.appendChild(document.createElement("button"));
    const unrelatedHost = document.body.appendChild(
      document.createElement("div"),
    );
    const unrelatedShadow = unrelatedHost.attachShadow({ mode: "open" });
    const unrelatedBtn = unrelatedShadow.appendChild(
      document.createElement("button"),
    );

    // Without an active tracker, focusWithoutRing must not leave a stuck modality attribute on shadow hosts.
    focusWithoutRing(unrelatedBtn);
    expect(unrelatedHost.dataset["auiModality"]).toBeUndefined();

    const docTracker = trackInputModality(document);
    const shadowTracker = trackInputModality(shadowBtn);
    try {
      expect(host.dataset["auiModality"]).toBe("pointer");
      unrelatedBtn.dispatchEvent(
        pointerEvent("pointerdown", { composed: true }),
      );
      unrelatedBtn.focus();
      expect(unrelatedHost.dataset["auiModality"]).toBeUndefined();

      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Tab" }),
      );
      expect(host.dataset["auiModality"]).toBe("keyboard");
      expect(unrelatedHost.dataset["auiModality"]).toBeUndefined();

      shadowTracker.destroy();
      document.body.dispatchEvent(pointerEvent("pointerdown"));
      expect(host.dataset["auiModality"]).toBe("keyboard");
    } finally {
      shadowTracker.destroy();
      docTracker.destroy();
      host.remove();
      unrelatedHost.remove();
    }
  });

  it("keeps shadow focus, Tab and internal pointer presses inside the active overlay", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const shadow = host.attachShadow({ mode: "open" });
    const opener = shadow.appendChild(document.createElement("button"));
    const surface = shadow.appendChild(document.createElement("div"));
    const first = surface.appendChild(document.createElement("button"));
    const last = surface.appendChild(document.createElement("button"));
    const onDismiss = vi.fn();
    const layer = registerLayer({ surface, anchors: [opener], onDismiss });
    opener.focus();
    const focus = createFocusController({ container: surface, mode: "trap" });
    try {
      last.focus();
      expect(getActiveElementInScope(surface)).toBe(last);
      last.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          bubbles: true,
          composed: true,
        }),
      );
      expect(shadow.activeElement).toBe(first);
      first.dispatchEvent(pointerEvent("pointerdown", { composed: true }));
      opener.dispatchEvent(pointerEvent("pointerdown", { composed: true }));
      expect(onDismiss).not.toHaveBeenCalled();
      document.body.dispatchEvent(pointerEvent("pointerdown"));
      expect(onDismiss).toHaveBeenCalledWith("outside-press");
      focus.deactivate({ restoreFocus: true });
      expect(shadow.activeElement).toBe(opener);
    } finally {
      focus.destroy();
      layer.destroy();
      host.remove();
    }
  });

  it("mirrors host class and data-theme changes from an initially unthemed ancestor", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const trigger = host.appendChild(document.createElement("button"));
    const portal = document.body.appendChild(document.createElement("aside"));
    const handle = syncPortalTheme(trigger, portal);
    try {
      host.className = "theme-dark";
      await Promise.resolve();
      expect(portal.dataset["auiResolvedTheme"]).toBe("dark");
      host.dataset["theme"] = "light";
      await Promise.resolve();
      expect(portal.dataset["auiResolvedTheme"]).toBe("light");
    } finally {
      handle.destroy();
      host.remove();
      portal.remove();
    }
  });

  it("tracks host theme mutations directly on documentElement without self-triggering, mirrors class-based brand roles to nested portals, ignores unrelated custom properties, and restores only owned inline declarations", async () => {
    const docEl = document.documentElement;
    const changes: string[] = [];
    const rootScheme = syncColorScheme({
      root: docEl,
      theme: "host",
      onChange: (next) => changes.push(next),
    });

    const styleEl = document.head.appendChild(document.createElement("style"));
    styleEl.textContent = `
      .brand-ocean {
        --aui-accent-brand: rgb(1, 2, 3);
        --aui-surface-module: #f7f9fc;
        --aui-other: 20px;
      }
      .brand-coral {
        --aui-accent-brand: rgb(220, 40, 60);
      }
    `;

    const container = document.body.appendChild(document.createElement("div"));
    container.className = "brand-ocean";
    container.style.setProperty("--aui-available-width", "320px");
    container.style.setProperty("--aui-other", "20px");
    const trigger1 = container.appendChild(document.createElement("button"));

    const portal1 = document.body.appendChild(document.createElement("aside"));
    portal1.style.setProperty("--aui-other", "15px");
    portal1.style.setProperty("--aui-accent-brand", "#112233", "important");
    portal1.style.setProperty("--aui-focus-ring", "#445566");

    const trigger2 = portal1.appendChild(document.createElement("button"));
    const portal2 = document.body.appendChild(document.createElement("aside"));

    let sync1: ReturnType<typeof syncPortalTheme> | null = null;
    let sync2: ReturnType<typeof syncPortalTheme> | null = null;

    try {
      expect(rootScheme.resolved).toBe("light");
      expect(resolveEffectiveTheme(docEl)).toBe("light");

      // External host mutations on documentElement itself update syncColorScheme
      docEl.dataset["theme"] = "dark";
      await Promise.resolve();
      expect(rootScheme.resolved).toBe("dark");
      expect(docEl.dataset["auiResolvedTheme"]).toBe("dark");
      expect(resolveEffectiveTheme(docEl)).toBe("dark");
      expect(changes).toEqual(["dark"]);

      delete docEl.dataset["theme"];
      await Promise.resolve();
      expect(rootScheme.resolved).toBe("light");
      expect(docEl.dataset["auiResolvedTheme"]).toBe("light");
      expect(changes).toEqual(["dark", "light"]);

      docEl.classList.add("dark");
      await Promise.resolve();
      expect(rootScheme.resolved).toBe("dark");
      docEl.classList.remove("dark");
      await Promise.resolve();
      expect(rootScheme.resolved).toBe("light");

      // Conflicting attributes on one element follow documented precedence
      container.dataset["colorScheme"] = "dark";
      container.dataset["theme"] = "light";
      expect(resolveEffectiveTheme(trigger1)).toBe("light");
      container.dataset["auiTheme"] = "dark";
      expect(resolveEffectiveTheme(trigger1)).toBe("dark");

      // Class-based brand roles mirror to body portal & nested portal, excluding unrelated geometry
      container.style.setProperty("--aui-focus-ring", "#778899");
      sync1 = syncPortalTheme(trigger1, portal1);
      expect(portal1.dataset["auiResolvedTheme"]).toBe("dark");
      expect(portal1.style.getPropertyValue("--aui-accent-brand")).toBe(
        "rgb(1, 2, 3)",
      );
      expect(portal1.style.getPropertyPriority("--aui-accent-brand")).toBe("");
      expect(portal1.style.getPropertyValue("--aui-surface-module")).toBe(
        "#f7f9fc",
      );
      expect(portal1.style.getPropertyValue("--aui-focus-ring")).toBe(
        "#778899",
      );
      expect(portal1.style.getPropertyValue("--aui-other")).toBe("15px");
      expect(portal1.style.getPropertyValue("--aui-available-width")).toBe("");

      sync2 = syncPortalTheme(trigger2, portal2);
      expect(portal2.dataset["auiResolvedTheme"]).toBe("dark");
      expect(portal2.style.getPropertyValue("--aui-accent-brand")).toBe(
        "rgb(1, 2, 3)",
      );

      // Dynamic class update on ancestor updates open portal live
      container.className = "brand-coral";
      await Promise.resolve();
      expect(portal1.style.getPropertyValue("--aui-accent-brand")).toBe(
        "rgb(220, 40, 60)",
      );
      expect(portal1.style.getPropertyValue("--aui-surface-module")).toBe("");

      // External caller taking ownership of --aui-focus-ring on portal1 is preserved on destroy()
      portal1.style.setProperty("--aui-focus-ring", "#abcdef");

      sync2.destroy();
      sync2 = null;
      expect(portal2.style.getPropertyValue("--aui-accent-brand")).toBe("");

      sync1.destroy();
      sync1 = null;
      // Pre-existing --aui-other and !important --aui-accent-brand are restored; external --aui-focus-ring is kept
      expect(portal1.style.getPropertyValue("--aui-other")).toBe("15px");
      expect(portal1.style.getPropertyValue("--aui-accent-brand")).toBe(
        "#112233",
      );
      expect(portal1.style.getPropertyPriority("--aui-accent-brand")).toBe(
        "important",
      );
      expect(portal1.style.getPropertyValue("--aui-focus-ring")).toBe(
        "#abcdef",
      );
    } finally {
      sync2?.destroy();
      sync1?.destroy();
      rootScheme.destroy();
      delete docEl.dataset["auiTheme"];
      delete docEl.dataset["auiResolvedTheme"];
      delete docEl.dataset["theme"];
      docEl.classList.remove("dark");
      styleEl.remove();
      container.remove();
      portal1.remove();
      portal2.remove();
    }
  });

  it("keeps moved content in the native dialog through beforetoggle and restores it synchronously", () => {
    const dialog = document.createElement("dialog");
    const content = document.createElement("nav");
    const opener = document.createElement("button");
    document.body.append(opener, content, dialog);
    dialog.showModal = () => {
      dialog.open = true;
    };
    dialog.close = () => {
      dialog.dispatchEvent(new Event("beforetoggle"));
      dialog.open = false;
    };
    const visibleAtClose = vi.fn(() => dialog.contains(content));
    dialog.addEventListener("beforetoggle", visibleAtClose);
    const handle = bindNativeDialog({ dialog, movableContent: content });
    try {
      handle.open(opener);
      handle.close();
      expect(visibleAtClose).toHaveReturnedWith(true);
      expect(opener.nextElementSibling).toBe(content);
      expect(document.activeElement).toBe(opener);
    } finally {
      handle.destroy();
      opener.remove();
      content.remove();
      dialog.remove();
    }
  });
  it("renews the timeout for a repeated notice without losing pointer pause", () => {
    vi.useFakeTimers();
    const surface = document.createElement("div");
    const dismiss = vi.fn();
    const timer = createNoticeTimer({
      surface,
      durationMs: 3000,
      onDismiss: dismiss,
    });
    try {
      vi.advanceTimersByTime(2500);
      surface.dispatchEvent(new Event("pointerenter"));
      timer.reset();
      vi.advanceTimersByTime(5000);
      expect(dismiss).not.toHaveBeenCalled();
      surface.dispatchEvent(new Event("pointerleave"));
      vi.advanceTimersByTime(2999);
      expect(dismiss).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(dismiss).toHaveBeenCalledOnce();
    } finally {
      timer.destroy();
      vi.useRealTimers();
    }
  });
  it("keeps a scrollbar visible until the last activity without scheduling a timer per event", () => {
    vi.useFakeTimers();
    const schedule = vi.spyOn(globalThis, "setTimeout");
    const container = document.createElement("div");
    const handle = trackAutoHideScrollbars({ container, idleMs: 100 });
    try {
      for (let i = 0; i < 50; i++) handle.reveal();
      expect(schedule).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(60);
      container.dispatchEvent(new Event("scroll"));
      vi.advanceTimersByTime(50);
      expect(container.dataset.scrolling).toBe("true");
      vi.advanceTimersByTime(50);
      expect(container.dataset.scrolling).toBeUndefined();
      handle.destroy();
      handle.reveal();
      expect(container.dataset.scrolling).toBeUndefined();
    } finally {
      handle.destroy();
      schedule.mockRestore();
      vi.useRealTimers();
    }
  });
  it("isolates layer stacks per ownerDocument and detaches listeners when empty", () => {
    const docA = document;
    const docB = document.implementation.createHTMLDocument("iframe-doc");

    const surfaceA = docA.createElement("div");
    docA.body.appendChild(surfaceA);
    const surfaceB = docB.createElement("div");
    docB.body.appendChild(surfaceB);

    const dismissedA: string[] = [];
    const dismissedB: string[] = [];

    const layerA = registerLayer({
      surface: surfaceA,
      modal: true,
      onDismiss: (r) => dismissedA.push(r),
    });
    const layerB = registerLayer({
      surface: surfaceB,
      modal: true,
      onDismiss: (r) => dismissedB.push(r),
    });

    expect(getActiveLayerCount(docA)).toBe(1);
    expect(getActiveLayerCount(docB)).toBe(1);

    docB.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dismissedB).toEqual(["escape"]);
    expect(dismissedA).toEqual([]);

    layerA.destroy();
    layerB.destroy();
    expect(getActiveLayerCount(docA)).toBe(0);
    expect(getActiveLayerCount(docB)).toBe(0);
    surfaceA.remove();
  });

  it("requires matching press and release on backdrop and ignores drag-in, drag-out, pointercancel, and IME Escape", () => {
    const backdrop = document.createElement("div");
    const modal = document.createElement("div");
    const innerInput = document.createElement("input");
    modal.appendChild(innerInput);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    const reasons: string[] = [];
    const layer = registerLayer({
      surface: modal,
      backdrop,
      modal: true,
      onDismiss: (r) => reasons.push(r),
    });

    // 1. IME composition Escape must NOT dismiss
    const imeEsc = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    document.dispatchEvent(imeEsc);
    expect(reasons).toEqual([]);

    // 2. Press inside modal -> drag out onto backdrop -> release on backdrop
    innerInput.dispatchEvent(
      pointerEvent("pointerdown", { pointerId: 10, clientX: 50, clientY: 50 }),
    );
    backdrop.dispatchEvent(
      pointerEvent("pointerup", { pointerId: 10, clientX: 5, clientY: 5 }),
    );
    expect(reasons).toEqual([]);

    // 3. Press on backdrop -> drag into modal -> release inside modal
    backdrop.dispatchEvent(
      pointerEvent("pointerdown", { pointerId: 11, clientX: 5, clientY: 5 }),
    );
    innerInput.dispatchEvent(
      pointerEvent("pointerup", { pointerId: 11, clientX: 50, clientY: 50 }),
    );
    expect(reasons).toEqual([]);

    // 4. Touch implicit capture: pointerup event.target stays backdrop, but elementFromPoint hits innerInput
    const origElementFromPoint = document.elementFromPoint;
    document.elementFromPoint = vi.fn(() => innerInput);
    try {
      backdrop.dispatchEvent(
        pointerEvent("pointerdown", {
          pointerId: 12,
          pointerType: "touch",
          clientX: 5,
          clientY: 5,
        }),
      );
      backdrop.dispatchEvent(
        pointerEvent("pointerup", {
          pointerId: 12,
          pointerType: "touch",
          clientX: 50,
          clientY: 50,
        }),
      );
      expect(reasons).toEqual([]);
    } finally {
      document.elementFromPoint = origElementFromPoint;
    }

    // 5. Press on backdrop -> pointercancel -> pointerup on backdrop
    backdrop.dispatchEvent(
      pointerEvent("pointerdown", { pointerId: 13, clientX: 5, clientY: 5 }),
    );
    backdrop.dispatchEvent(
      pointerEvent("pointercancel", { pointerId: 13, clientX: 5, clientY: 5 }),
    );
    backdrop.dispatchEvent(
      pointerEvent("pointerup", { pointerId: 13, clientX: 5, clientY: 5 }),
    );
    expect(reasons).toEqual([]);

    // 6. Clean press + release on backdrop dismisses
    backdrop.dispatchEvent(
      pointerEvent("pointerdown", { pointerId: 14, clientX: 5, clientY: 5 }),
    );
    backdrop.dispatchEvent(
      pointerEvent("pointerup", { pointerId: 14, clientX: 5, clientY: 5 }),
    );
    expect(reasons).toEqual(["backdrop"]);

    layer.destroy();
    backdrop.remove();
  });

  it("dismisses only the deepest nested layer on Escape and keeps parent modal intact", () => {
    const parentEl = document.createElement("div");
    const childAnchor = document.createElement("button");
    parentEl.appendChild(childAnchor);
    const childEl = document.createElement("div");
    document.body.append(parentEl, childEl);

    const events: string[] = [];
    const parentLayer = registerLayer({
      surface: parentEl,
      modal: true,
      onDismiss: (r) => {
        events.push(`parent:${r}`);
        parentLayer.destroy();
      },
    });
    const childLayer = registerLayer({
      surface: childEl,
      anchors: [childAnchor],
      modal: false,
      onDismiss: (r) => {
        events.push(`child:${r}`);
        childLayer.destroy();
      },
    });

    expect(childLayer.parent).toBe(parentLayer);

    // Pressing inside childEl does NOT count as outside parentEl
    childEl.dispatchEvent(pointerEvent("pointerdown", { pointerId: 1 }));
    expect(events).toEqual([]);

    // First Escape closes only child
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(events).toEqual(["child:escape"]);

    // Second Escape closes parent
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(events).toEqual(["child:escape", "parent:escape"]);

    parentEl.remove();
    childEl.remove();
  });
});

describe("@pretty-aui/core focus Tab modes, dialog restoration & positioning", () => {
  it("supports flow Tab exit to the next document control after anchor and Shift+Tab back to anchor", () => {
    const before = document.createElement("button");
    const anchor = document.createElement("a");
    anchor.href = "#note";
    const after = document.createElement("button");

    const preview = document.createElement("aside");
    const previewLink1 = document.createElement("a");
    previewLink1.href = "#one";
    const previewLink2 = document.createElement("a");
    previewLink2.href = "#two";
    preview.append(previewLink1, previewLink2);

    document.body.append(before, anchor, after, preview);

    let flowExited = 0;
    const focus = createFocusController({
      container: preview,
      mode: "flow",
      anchor,
      initialFocus: "none",
      onFlowExit: () => {
        flowExited += 1;
        preview.hidden = true;
      },
    });

    // Shift+Tab from first preview control returns to anchor without closing
    previewLink1.focus();
    previewLink1.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Tab",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(document.activeElement).toBe(anchor);
    expect(flowExited).toBe(0);

    // Forward Tab from last preview control closes preview and moves focus to `after`
    previewLink2.focus();
    previewLink2.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Tab",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(flowExited).toBe(1);
    expect(document.activeElement).toBe(after);

    focus.destroy();
    before.remove();
    anchor.remove();
    after.remove();
    preview.remove();
  });

  it("preserves native checkbox and Tab behavior in native focus mode popovers", () => {
    const trigger = document.createElement("button");
    const popover = document.createElement("div");
    popover.hidden = true;
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    const applyBtn = document.createElement("button");
    popover.append(checkbox, applyBtn);
    const outsideBtn = document.createElement("button");
    document.body.append(trigger, popover, outsideBtn);

    const handle = bindPopoverBehavior({
      trigger,
      surface: popover,
      focusMode: "native",
    });

    trigger.click();
    expect(handle.isOpen).toBe(true);
    expect(document.activeElement).toBe(checkbox);
    // Verify CSSOM used instead of setAttribute("style") logic violation (styles applied cleanly)
    expect(popover.dataset["side"]).toBeDefined();

    // Moving focus outside closes native popover cleanly
    outsideBtn.focus();
    expect(handle.isOpen).toBe(false);

    handle.destroy();
    trigger.remove();
    popover.remove();
    outsideBtn.remove();
  });

  it("restores movable dialog content to its original placeholder before close and suspends parent modal trap", () => {
    const hostSection = document.createElement("section");
    const movable = document.createElement("div");
    movable.id = "movable-graph";
    const movableBtn = document.createElement("button");
    movable.appendChild(movableBtn);
    const siblingAfter = document.createElement("p");
    hostSection.append(movable, siblingAfter);

    const opener = document.createElement("button");
    const parentModal = document.createElement("div");
    parentModal.hidden = true;
    parentModal.appendChild(opener);

    const childModal = document.createElement("div");
    childModal.hidden = true;

    document.body.append(hostSection, parentModal, childModal);

    const parentHandle = bindDialogBehavior({
      dialog: parentModal,
      modal: true,
    });
    const childHandle = bindDialogBehavior({
      dialog: childModal,
      movableContent: movable,
      triggers: [opener],
      modal: true,
    });

    parentHandle.open();
    expect(document.activeElement).toBe(opener);

    opener.click();
    expect(childHandle.isOpen).toBe(true);
    expect(childModal.contains(movable)).toBe(true);
    expect(document.activeElement).toBe(movableBtn);

    childHandle.close();
    expect(childHandle.isOpen).toBe(false);
    expect(hostSection.firstChild).toBe(movable);
    expect(movable.nextSibling).toBe(siblingAfter);
    expect(document.activeElement).toBe(opener);

    childHandle.destroy();
    parentHandle.destroy();
    hostSection.remove();
    parentModal.remove();
    childModal.remove();
  });

  it("flips, shifts, and resolves RTL logical sides in computePlacement", () => {
    const flipped = computePlacement({
      anchor: { x: 300, y: 580, width: 80, height: 24 },
      floating: { width: 220, height: 180 },
      boundary: { x: 0, y: 0, width: 400, height: 620 },
      side: "bottom",
      align: "start",
      sideOffset: 8,
      collisionPadding: 12,
    });
    expect(flipped.side).toBe("top");
    expect(flipped.x).toBe(168); // 400 - 12 - 220

    const rtlSide = computePlacement({
      anchor: { x: 200, y: 100, width: 40, height: 30 },
      floating: { width: 100, height: 60 },
      boundary: { x: 0, y: 0, width: 500, height: 400 },
      side: "inline-end",
      dir: "rtl",
      sideOffset: 10,
    });
    expect(rtlSide.side).toBe("left");
    expect(rtlSide.x).toBe(90);
  });

  it("measures scrollbar width on a custom scroll owner and cleans up CSS custom property", () => {
    const workspace = document.createElement("div");
    Object.defineProperties(workspace, {
      offsetWidth: { value: 815, configurable: true },
      clientWidth: { value: 800, configurable: true },
    });
    document.body.appendChild(workspace);

    const comp = measureScrollbarCompensation({
      scrollContainer: workspace,
      property: "--aui-scrollbar-width",
    });
    expect(workspace.style.getPropertyValue("--aui-scrollbar-width")).toBe(
      "15px",
    );

    comp.destroy();
    expect(workspace.style.getPropertyValue("--aui-scrollbar-width")).toBe("");
    workspace.remove();
  });

  it("supports ranked choice ceiling clamping, scoped color scheme, menu typeahead, tabs, notice pause, and stream pinning", () => {
    // Ranked choice model
    const choice = createChoiceModel({
      mode: "ranked",
      optionIds: ["a", "b", "c"],
      maxSelections: 5,
    });
    expect(choice.getSnapshot().rankCeiling).toBe(3);
    choice.toggle("b");
    choice.toggle("a");
    expect(choice.getRank("b")).toBe(1);
    expect(choice.getRank("a")).toBe(2);
    choice.setOptions(["a", "c"]);
    expect(choice.getSnapshot().selected).toEqual(["a"]);
    expect(choice.getRank("a")).toBe(1);
    choice.destroy();

    // Scoped color scheme does not mutate documentElement
    const embeddedRoot = document.createElement("div");
    document.documentElement.dataset["theme"] = "dark";
    document.body.appendChild(embeddedRoot);
    const scheme = syncColorScheme({ root: embeddedRoot, theme: "light" });
    expect(embeddedRoot.dataset["auiResolvedTheme"]).toBe("light");
    expect(document.documentElement.dataset["auiTheme"]).toBeUndefined();
    scheme.setTheme("host");
    expect(embeddedRoot.dataset["auiResolvedTheme"]).toBe("dark");
    scheme.destroy();
    delete document.documentElement.dataset["theme"];
    embeddedRoot.remove();

    // Tabs + Menu
    const tablist = document.createElement("div");
    const t1 = document.createElement("button");
    t1.dataset["value"] = "one";
    const t2 = document.createElement("button");
    t2.dataset["value"] = "two";
    tablist.append(t1, t2);
    const p1 = document.createElement("div");
    p1.dataset["value"] = "one";
    const p2 = document.createElement("div");
    p2.dataset["value"] = "two";
    document.body.append(tablist, p1, p2);
    const tabs = bindTabsBehavior({
      tablist,
      tabs: [t1, t2],
      panels: [p1, p2],
    });
    expect(p1.hidden).toBe(false);
    expect(p2.hidden).toBe(true);
    t2.click();
    expect(tabs.value).toBe("two");
    expect(p1.hidden).toBe(true);
    expect(p2.hidden).toBe(false);
    tabs.destroy();
    tablist.remove();
    p1.remove();
    p2.remove();

    const menuBtn = document.createElement("button");
    const menu = document.createElement("div");
    menu.hidden = true;
    const itemA = document.createElement("button");
    itemA.setAttribute("role", "menuitem");
    itemA.textContent = "Alpha";
    const itemB = document.createElement("button");
    itemB.setAttribute("role", "menuitem");
    itemB.textContent = "Beta";
    menu.append(itemA, itemB);
    document.body.append(menuBtn, menu);
    const selectedItems: string[] = [];
    const menuHandle = bindMenuBehavior({
      trigger: menuBtn,
      menu,
      onSelect: (el) => selectedItems.push(el.textContent ?? ""),
    });
    menuBtn.click();
    expect(menuHandle.isOpen).toBe(true);
    menu.dispatchEvent(
      new KeyboardEvent("keydown", { key: "b", bubbles: true }),
    );
    expect(document.activeElement).toBe(itemB);
    itemB.click();
    expect(selectedItems).toEqual(["Beta"]);
    expect(menuHandle.isOpen).toBe(false);
    menuHandle.destroy();
    menuBtn.remove();
    menu.remove();

    // Notice timer pause on hover
    vi.useFakeTimers();
    try {
      const toast = document.createElement("div");
      let dismissed = false;
      const timer = createNoticeTimer({
        durationMs: 200,
        surface: toast,
        onDismiss: () => {
          dismissed = true;
        },
      });
      vi.advanceTimersByTime(120);
      toast.dispatchEvent(new Event("pointerenter"));
      vi.advanceTimersByTime(500);
      expect(dismissed).toBe(false);
      toast.dispatchEvent(new Event("pointerleave"));
      vi.advanceTimersByTime(100);
      expect(dismissed).toBe(true);
      timer.destroy();
    } finally {
      vi.useRealTimers();
    }

    // StreamScroller pinning
    const viewport = document.createElement("div");
    let scrollTopVal = 0;
    let scrollHeightVal = 500;
    Object.defineProperties(viewport, {
      clientHeight: { value: 200, configurable: true },
      scrollHeight: { get: () => scrollHeightVal, configurable: true },
      scrollTop: {
        get: () => scrollTopVal,
        set: (v: number) => {
          scrollTopVal = v;
        },
        configurable: true,
      },
    });
    const scroller = createStreamScroller({ viewport, thresholdPx: 24 });
    scroller.pinToBottom();
    expect(scrollTopVal).toBe(300);
    expect(scroller.isPinned()).toBe(true);

    // User scrolls up away from bottom -> unpins
    scrollTopVal = 100;
    viewport.dispatchEvent(new Event("scroll"));
    expect(scroller.isPinned()).toBe(false);

    // Growth while unpinned does not yank scroll position
    scrollHeightVal = 800;
    scroller.notifyContentGrew();
    expect(scrollTopVal).toBe(100);

    scroller.destroy();
  });

  it("handles 12-layer containment linearly, reference-counts overlapping scroll locks, filters display:none ancestors & cross-realm elements, stacks native <dialog> Escape, and observes nested host themes", async () => {
    // 1. 12-layer deep nested stack runs in O(L) surface checks (<= 24 contains calls, never 2^11 = 2048)
    let containsCalls = 0;
    const layers = [];
    const surfaces: HTMLElement[] = [];
    const anchors: HTMLElement[] = [];
    for (let i = 0; i < 12; i += 1) {
      const surface = document.createElement("div");
      const anchor = document.createElement("button");
      surface.appendChild(anchor);
      const origContains = surface.contains.bind(surface);
      surface.contains = ((node: Node | null) => {
        containsCalls += 1;
        return origContains(node);
      }) as typeof surface.contains;
      document.body.appendChild(surface);
      surfaces.push(surface);
      anchors.push(anchor);
      layers.push(
        registerLayer({
          surface,
          ...(i > 0 ? { anchors: [anchors[i - 1]!] } : {}),
          modal: false,
          onDismiss: () => undefined,
        }),
      );
    }
    containsCalls = 0;
    const outsideTarget = document.createElement("span");
    document.body.appendChild(outsideTarget);
    expect(layers[0]!.containsTarget(outsideTarget)).toBe(false);
    expect(containsCalls).toBeLessThanOrEqual(24);
    for (const l of layers.reverse()) l.destroy();
    for (const s of surfaces) s.remove();
    outsideTarget.remove();

    // 2. Overlapping scroll locks on the same element restore original overflow only on final release
    const scrollBox = document.createElement("div");
    scrollBox.style.overflow = "auto";
    Object.defineProperties(scrollBox, {
      offsetWidth: { value: 412, configurable: true },
      clientWidth: { value: 400, configurable: true },
    });
    document.body.appendChild(scrollBox);

    const lock1 = lockScrollContainer({ scrollContainer: scrollBox });
    const lock2 = lockScrollContainer({ scrollContainer: scrollBox });
    expect(scrollBox.style.overflow).toBe("hidden");
    expect(scrollBox.style.getPropertyValue("--aui-scrollbar-width")).toBe(
      "12px",
    );

    // Releasing lock1 while lock2 is active MUST keep scroll locked
    lock1.destroy();
    expect(scrollBox.style.overflow).toBe("hidden");

    // Releasing lock2 restores original `auto` overflow and removes compensation variable
    lock2.destroy();
    expect(scrollBox.style.overflow).toBe("auto");
    expect(scrollBox.style.getPropertyValue("--aui-scrollbar-width")).toBe("");
    scrollBox.remove();

    // 3. Tabbable filtering skips elements inside `display: none` ancestors and works in foreign Document realms
    const foreignDoc = document.implementation.createHTMLDocument("foreign");
    const trapRoot = foreignDoc.createElement("div");
    const visibleBtn1 = foreignDoc.createElement("button");
    const hiddenSection = foreignDoc.createElement("div");
    hiddenSection.style.display = "none";
    const unreachableBtn = foreignDoc.createElement("button");
    hiddenSection.appendChild(unreachableBtn);
    const visibleBtn2 = foreignDoc.createElement("button");
    trapRoot.append(visibleBtn1, hiddenSection, visibleBtn2);
    foreignDoc.body.appendChild(trapRoot);

    expect(getTabbableElements(trapRoot)).toEqual([visibleBtn1, visibleBtn2]);

    // 4. Nested native <dialog> Escape dismisses only topmost dialog (and yields to open child menu), ignoring stale close events
    const installDialogMocks = (dlg: HTMLDialogElement) => {
      dlg.showModal = () => {
        dlg.setAttribute("open", "");
      };
      dlg.close = () => {
        dlg.removeAttribute("open");
      };
    };
    const parentDlg = document.createElement("dialog");
    const childDlg = document.createElement("dialog");
    installDialogMocks(parentDlg);
    installDialogMocks(childDlg);
    const innerMenu = document.createElement("div");
    innerMenu.dataset["open"] = "true";
    childDlg.appendChild(innerMenu);
    document.body.append(parentDlg, childDlg);

    const parentNat = bindNativeDialog({ dialog: parentDlg });
    const childNat = bindNativeDialog({ dialog: childDlg });
    parentNat.open();
    childNat.open();

    // Stale queued `close` event firing while parentDlg is still open MUST be ignored
    parentDlg.dispatchEvent(new Event("close"));
    expect(parentNat.isOpen).toBe(true);

    // Escape while innerMenu has data-open="true" yields to the menu without closing childDlg
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(childNat.isOpen).toBe(true);
    expect(parentNat.isOpen).toBe(true);

    // Once innerMenu closes, first Escape closes ONLY childDlg; second Escape closes parentDlg
    innerMenu.dataset["open"] = "false";
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(childNat.isOpen).toBe(false);
    expect(parentNat.isOpen).toBe(true);

    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(parentNat.isOpen).toBe(false);
    childNat.destroy();
    parentNat.destroy();
    parentDlg.remove();
    childDlg.remove();

    // Native <dialog> stacks stay isolated per ownerDocument
    const otherDoc = document.implementation.createHTMLDocument("other-dialog");
    const mainDlg = document.createElement("dialog");
    const otherDlg = otherDoc.createElement("dialog");
    installDialogMocks(mainDlg);
    installDialogMocks(otherDlg);
    document.body.appendChild(mainDlg);
    otherDoc.body.appendChild(otherDlg);
    const mainNat = bindNativeDialog({ dialog: mainDlg });
    const otherNat = bindNativeDialog({ dialog: otherDlg });
    mainNat.open();
    otherNat.open();
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(mainNat.isOpen).toBe(false);
    expect(otherNat.isOpen).toBe(true);
    otherNat.destroy();
    mainNat.destroy();
    mainDlg.remove();

    // 5. Host theme MutationObserver filters to theme attributes and ignores unrelated DOM attributes
    const wrapper = document.createElement("div");
    wrapper.dataset["theme"] = "light";
    const themedChild = document.createElement("div");
    wrapper.appendChild(themedChild);
    document.body.appendChild(wrapper);

    const observeSpy = vi.spyOn(window.MutationObserver.prototype, "observe");
    const hostScheme = syncColorScheme({ root: themedChild, theme: "host" });
    expect(observeSpy).toHaveBeenCalledWith(
      document.documentElement,
      expect.objectContaining({
        attributeFilter: [
          "class",
          "style",
          "data-aui-theme",
          "data-theme",
          "data-aui-resolved-theme",
          "data-color-scheme",
        ],
      }),
    );
    observeSpy.mockRestore();
    expect(themedChild.dataset["auiResolvedTheme"]).toBe("light");
    wrapper.dataset["theme"] = "dark";
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(themedChild.dataset["auiResolvedTheme"]).toBe("dark");
    hostScheme.destroy();
    wrapper.remove();

    // 6. trackPosition wakes on layout-shift DOM mutations outside floating surface
    const sibling = document.createElement("div");
    const anchorEl = document.createElement("button");
    const floatEl = document.createElement("div");
    document.body.append(sibling, anchorEl, floatEl);
    let anchorY = 40;
    anchorEl.getBoundingClientRect = () =>
      ({
        x: 20,
        y: anchorY,
        left: 20,
        top: anchorY,
        right: 100,
        bottom: anchorY + 30,
        width: 80,
        height: 30,
        toJSON: () => ({}),
      }) as DOMRect;
    floatEl.getBoundingClientRect = () =>
      ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 120,
        bottom: 60,
        width: 120,
        height: 60,
        toJSON: () => ({}),
      }) as DOMRect;
    const posUpdates: number[] = [];
    const posHandle = trackPosition({
      anchor: anchorEl,
      floating: floatEl,
      onUpdate: (r) => posUpdates.push(r.y),
    });
    expect(posUpdates.at(-1)).toBe(76);
    anchorY = 140;
    sibling.classList.add("expanded");
    await new Promise((r) => setTimeout(r, 30));
    expect(posUpdates.at(-1)).toBe(176);
    posHandle.destroy();
    sibling.remove();
    anchorEl.remove();
    floatEl.remove();
  });

  it("focuses visible enabled [autofocus] via @pretty-aui/core/native-dialog, falls back when initialFocus returns null, and closes on Escape even with an open disclosure", () => {
    const dlg = document.createElement("dialog");
    const closeBtn = document.createElement("button");
    closeBtn.textContent = "Close";
    const disabledAuto = document.createElement("input");
    disabledAuto.setAttribute("autofocus", "");
    disabledAuto.disabled = true;
    const searchInput = document.createElement("input");
    searchInput.setAttribute("autofocus", "");
    const discTrigger = document.createElement("button");
    const discPanel = document.createElement("div");
    const opener = document.createElement("button");
    dlg.append(closeBtn, disabledAuto, searchInput, discTrigger, discPanel);
    document.body.append(opener, dlg);
    dlg.showModal = () => {
      dlg.open = true;
    };
    dlg.close = () => {
      dlg.open = false;
    };
    const disc = bindDisclosureBehavior({
      trigger: discTrigger,
      panel: discPanel,
      defaultOpen: true,
    });
    const dlgHandle = bindNativeDialogDirect({
      dialog: dlg,
      initialFocus: () => null,
    });
    try {
      dlgHandle.open(opener);
      expect(document.activeElement).toBe(searchInput);
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(dlgHandle.isOpen).toBe(false);
      expect(document.activeElement).toBe(opener);
    } finally {
      disc.destroy();
      dlgHandle.destroy();
      opener.remove();
      dlg.remove();
    }
  });

  it("listens on window for documentElement auto-hide scrollbars", () => {
    vi.useFakeTimers();
    const rootScroll = trackAutoHideScrollbars({
      container: document.documentElement,
      idleMs: 200,
    });
    try {
      window.dispatchEvent(new Event("scroll"));
      expect(document.documentElement.dataset["scrolling"]).toBe("true");
      vi.advanceTimersByTime(250);
      expect(document.documentElement.dataset["scrolling"]).toBeUndefined();
    } finally {
      rootScroll.destroy();
      vi.useRealTimers();
    }
  });

  it("applies synchronously on document scroll, ignores scroll inside floating, respects observeMutations: false, and tracks multi-frame movement until settled", () => {
    const sibling = document.createElement("div");
    const anchor = document.createElement("button");
    const floating = document.createElement("div");
    const innerScroll = document.createElement("div");
    floating.appendChild(innerScroll);
    document.body.append(sibling, anchor, floating);

    let anchorY = 40;
    let anchorReads = 0;
    anchor.getBoundingClientRect = () => {
      anchorReads += 1;
      return {
        x: 20,
        y: anchorY,
        left: 20,
        top: anchorY,
        right: 100,
        bottom: anchorY + 30,
        width: 80,
        height: 30,
        toJSON: () => ({}),
      } as DOMRect;
    };
    floating.getBoundingClientRect = () =>
      ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 120,
        bottom: 60,
        width: 120,
        height: 60,
        toJSON: () => ({}),
      }) as DOMRect;

    const rafQueue: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    const origCaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    window.cancelAnimationFrame = () => {};

    const updates: number[] = [];
    const tracker = trackPosition({
      anchor,
      floating,
      observeMutations: false,
      onUpdate: (r) => updates.push(r.y),
    });
    try {
      expect(updates).toEqual([76]);
      const readsAfterMount = anchorReads;

      // Scroll inside floating is ignored (no read, no update)
      innerScroll.dispatchEvent(new Event("scroll", { bubbles: false }));
      expect(anchorReads).toBe(readsAfterMount);

      // Document scroll updates synchronously (zero stale frame!)
      anchorY = 120;
      document.dispatchEvent(new Event("scroll"));
      expect(updates.at(-1)).toBe(156);

      // Follow loop keeps tracking multi-frame geometry movement (e.g. CSS transition) until settled
      anchorY = 180;
      rafQueue.shift()?.(16);
      expect(updates.at(-1)).toBe(216);
      anchorY = 220;
      rafQueue.shift()?.(32);
      expect(updates.at(-1)).toBe(256);
      // Two still frames stop scheduling further rAF callbacks
      rafQueue.shift()?.(48);
      rafQueue.shift()?.(64);
      expect(rafQueue).toHaveLength(0);
    } finally {
      tracker.destroy();
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCaf;
      sibling.remove();
      anchor.remove();
      floating.remove();
    }
  });

  it("tracks input modality, suppresses programmatic focus rings, mirrors nested light-in-dark portal themes, promotes coarse-pointer menus to sheets, and preserves prepend scroll anchors", () => {
    document.documentElement.dataset["colorScheme"] = "dark";
    const lightPanel = document.createElement("div");
    lightPanel.dataset["auiTheme"] = "light";
    lightPanel.style.setProperty("--aui-accent-brand", "#234b73");
    const trigger = document.createElement("button");
    lightPanel.appendChild(trigger);
    const portal = document.createElement("div");
    document.body.append(lightPanel, portal);

    expect(resolveEffectiveTheme(document.body)).toBe("dark");
    expect(resolveEffectiveTheme(trigger)).toBe("light");

    const portalSync = syncPortalTheme(trigger, portal);
    expect(portal.dataset["auiResolvedTheme"]).toBe("light");
    expect(portal.style.getPropertyValue("--aui-accent-brand")).toBe("#234b73");
    portalSync.destroy();
    expect(portal.hasAttribute("data-aui-resolved-theme")).toBe(false);
    expect(portal.style.getPropertyValue("--aui-accent-brand")).toBe("");

    // Input modality & focusWithoutRing
    const mod = trackInputModality(document);
    focusWithoutRing(trigger);
    expect(trigger.dataset["auiProgrammaticFocus"]).toBe("true");
    expect(mod.modality).toBe("pointer");
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
    );
    expect(trigger.dataset["auiProgrammaticFocus"]).toBeUndefined();
    expect(mod.modality).toBe("keyboard");
    mod.destroy();

    // Coarse-pointer menu promotes to modal bottom sheet
    const origMatchMedia = window.matchMedia;
    window.matchMedia = ((q: string) => ({
      matches: q.includes("pointer: coarse"),
      media: q,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
    const menu = document.createElement("div");
    menu.hidden = true;
    const item1 = document.createElement("button");
    item1.setAttribute("role", "menuitem");
    item1.textContent = "Edit";
    const item2 = document.createElement("button");
    item2.setAttribute("role", "menuitem");
    item2.textContent = "Duplicate";
    menu.append(item1, item2);
    document.body.appendChild(menu);

    const outsideButton = document.createElement("button");
    document.body.appendChild(outsideButton);

    const menuHandle = bindMenuBehavior({ trigger, menu });
    menuHandle.open();
    expect(menu.dataset["presentation"]).toBe("sheet");
    expect(menu.dataset["auiResolvedTheme"]).toBe("light");
    // Sheet Tab must cycle inside modal trap rather than closing, and outside focusin must snap back inside the sheet!
    item2.focus();
    menu.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
    );
    expect(menuHandle.isOpen).toBe(true);
    expect(document.activeElement).toBe(item2);
    outsideButton.focus();
    expect(menu.contains(document.activeElement)).toBe(true);
    menuHandle.close();
    menuHandle.destroy();
    outsideButton.remove();
    window.matchMedia = origMatchMedia;

    // Explicit theme boundary (`data-theme` / `.dark` class) on portal or sibling source is honored and restored on destroy
    const darkTrigger = document.createElement("button");
    darkTrigger.dataset["theme"] = "dark";
    const siblingPortal = document.createElement("div");
    document.body.append(darkTrigger, siblingPortal);
    const siblingSync = syncPortalTheme(darkTrigger, siblingPortal);
    expect(siblingPortal.dataset["auiResolvedTheme"]).toBe("dark");
    siblingSync.destroy();
    expect(siblingPortal.hasAttribute("data-aui-resolved-theme")).toBe(false);
    siblingPortal.remove();

    const explicitLightDrawer = document.createElement("aside");
    explicitLightDrawer.dataset["theme"] = "light";
    document.body.appendChild(explicitLightDrawer);
    const explicitSync = syncPortalTheme(darkTrigger, explicitLightDrawer);
    expect(explicitLightDrawer.dataset["auiResolvedTheme"]).toBe("light");
    explicitSync.destroy();
    expect(explicitLightDrawer.hasAttribute("data-aui-resolved-theme")).toBe(
      false,
    );
    darkTrigger.remove();
    explicitLightDrawer.remove();

    // StreamScroller edge flags (no TDZ onEdgeChange during construction) & prepend scroll anchor restoration preserving unpinned state
    const viewport = document.createElement("div");
    const content = document.createElement("div");
    const msg1 = document.createElement("div");
    viewport.appendChild(content);
    content.appendChild(msg1);
    document.body.appendChild(viewport);
    let scrollHeight = 500;
    Object.defineProperty(viewport, "clientHeight", {
      configurable: true,
      get: () => 200,
    });
    Object.defineProperty(viewport, "scrollHeight", {
      configurable: true,
      get: () => scrollHeight,
    });
    viewport.scrollTop = 100;
    const scroller = createStreamScroller({
      viewport,
      content,
      initialPinned: false,
      onEdgeChange() {
        // Must never execute synchronously before scroller binding initializes
        expect(scroller).toBeDefined();
      },
    });
    viewport.dispatchEvent(new Event("scroll"));
    expect(scroller.canScrollUp()).toBe(true);
    expect(scroller.canScrollDown()).toBe(true);
    expect(scroller.isPinned()).toBe(false);

    // Prepend 180px above when element fallback uses scrollHeight delta; post-restore scroll event MUST keep unpinned state!
    msg1.remove();
    const anchorSnap = scroller.capturePrependAnchor();
    scrollHeight = 680;
    scroller.restorePrependAnchor(anchorSnap);
    expect(viewport.scrollTop).toBe(280);
    viewport.dispatchEvent(new Event("scroll"));
    expect(scroller.isPinned()).toBe(false);

    // Smooth pinToBottom keeps pinned=true across intermediate smooth-scroll frames and unpins on user wheel + upward scroll
    viewport.scrollTo = (() => {
      // Simulated async smooth animation: first frame only moves from 280 -> 340 (still far from 480)
      viewport.scrollTop = 340;
      viewport.dispatchEvent(new Event("scroll"));
    }) as typeof viewport.scrollTo;
    scroller.pinToBottom("smooth");
    expect(scroller.isPinned()).toBe(true);
    viewport.scrollTop = 400;
    viewport.dispatchEvent(new Event("scroll"));
    expect(scroller.isPinned()).toBe(true);
    // User wheel interrupts smooth pin
    viewport.dispatchEvent(new Event("wheel"));
    viewport.scrollTop = 300;
    viewport.dispatchEvent(new Event("scroll"));
    expect(scroller.isPinned()).toBe(false);

    // Unpinned notifyContentGrew() coalesces layout reads to requestAnimationFrame instead of synchronous reflow
    let scrollHeightReads = 0;
    Object.defineProperty(viewport, "scrollHeight", {
      configurable: true,
      get: () => {
        scrollHeightReads += 1;
        return scrollHeight;
      },
    });
    const origRaf = window.requestAnimationFrame;
    const queuedFrames: FrameRequestCallback[] = [];
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      queuedFrames.push(cb);
      return queuedFrames.length;
    }) as typeof window.requestAnimationFrame;
    try {
      scrollHeightReads = 0;
      scroller.notifyContentGrew();
      scroller.notifyContentGrew();
      expect(scrollHeightReads).toBe(0);
      expect(queuedFrames).toHaveLength(1);
      queuedFrames[0]!(16);
      expect(scrollHeightReads).toBeGreaterThan(0);
    } finally {
      window.requestAnimationFrame = origRaf;
    }
    scroller.destroy();

    // Diagonal pointer corridor
    let exited = 0;
    const corridor = createPointerCorridor({
      anchor: trigger,
      floating: portal,
      graceMs: 60,
      onExit: () => {
        exited += 1;
      },
    });
    expect(exited).toBe(0);
    corridor.destroy();

    delete document.documentElement.dataset["colorScheme"];
    lightPanel.remove();
    portal.remove();
    menu.remove();
    viewport.remove();
  });

  it("repositions popovers on sibling layout mutations even when ResizeObserver exists, reacts to live dir flips, and stops writing styles after destroy()", async () => {
    const origRODesc = Object.getOwnPropertyDescriptor(
      window,
      "ResizeObserver",
    );
    const origRaf = window.requestAnimationFrame;
    class StubResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    Object.defineProperty(window, "ResizeObserver", {
      configurable: true,
      writable: true,
      value: StubResizeObserver,
    });
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(16);
      return 1;
    }) as typeof window.requestAnimationFrame;

    const host = document.createElement("div");
    const sibling = document.createElement("div");
    const anchor = document.createElement("button");
    const surface = document.createElement("div");
    surface.hidden = true;
    host.append(sibling, anchor);
    document.body.append(host, surface);

    let anchorY = 40;
    anchor.getBoundingClientRect = () =>
      ({
        left: 100,
        top: anchorY,
        right: 180,
        bottom: anchorY + 30,
        width: 80,
        height: 30,
        x: 100,
        y: anchorY,
        toJSON: () => ({}),
      }) as DOMRect;
    surface.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        right: 60,
        bottom: 40,
        width: 60,
        height: 40,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;

    try {
      const pop = bindPopoverBehavior({
        trigger: anchor,
        surface,
        side: "inline-end",
      });
      pop.open();
      expect(surface.style.top).toBe("40px");
      expect(surface.style.left).toBe("186px");

      // Sibling expands without anchor resizing -> MutationObserver must still wake popover when ResizeObserver exists
      anchorY = 160;
      sibling.classList.add("expanded");
      await Promise.resolve();
      expect(surface.style.top).toBe("160px");

      // Live dir="rtl" attribute flip re-evaluates logical inline-end to the left of anchor
      host.setAttribute("dir", "rtl");
      await Promise.resolve();
      expect(surface.style.left).toBe("34px");
      pop.destroy();

      // Destroyed PositionTracker.updateNow() must not mutate floating DOM styles
      const direct = trackPosition({
        anchor,
        floating: surface,
        side: "bottom",
      });
      direct.destroy();
      surface.style.top = "999px";
      anchorY = 220;
      direct.updateNow();
      expect(surface.style.top).toBe("999px");
    } finally {
      if (origRODesc) {
        Object.defineProperty(window, "ResizeObserver", origRODesc);
      } else {
        Reflect.deleteProperty(window, "ResizeObserver");
      }
      window.requestAnimationFrame = origRaf;
      host.remove();
      surface.remove();
    }
  });
});

it("preserves focus when removing and inserting siblings around a retained control", () => {
  const parent = document.body.appendChild(document.createElement("div"));
  const remove = document.createElement("button");
  const keep = document.createElement("button");
  const added = document.createElement("button");
  parent.append(remove, keep);
  keep.focus();
  reconcileChildren(parent, [keep, added]);
  expect(document.activeElement).toBe(keep);
  reconcileChildren(parent, [remove, keep]);
  expect([...parent.children]).toEqual([remove, keep]);
  expect(document.activeElement).toBe(keep);
  parent.remove();
});

it("supports dynamic bindTabsBehavior.sync(), delegated activation, panelHideMode, and focusgroupstart", () => {
  const tablist = document.createElement("div");
  const makePair = (val: string) => {
    const tab = document.createElement("button");
    tab.dataset["value"] = val;
    const panel = document.createElement("div");
    panel.dataset["value"] = val;
    return { tab, panel };
  };
  const a = makePair("a");
  const b = makePair("b");
  const c = makePair("c");
  tablist.append(a.tab, b.tab);
  document.body.append(tablist, a.panel, b.panel);

  const changed: string[] = [];
  const tabs = bindTabsBehavior({
    tablist,
    tabs: [a.tab, b.tab],
    panels: [a.panel, b.panel],
    panelHideMode: "hidden",
    activationMode: "manual",
    onValueChange(v) {
      changed.push(v);
    },
  });

  expect(tabs.value).toBe("a");
  expect(a.tab.hasAttribute("focusgroupstart")).toBe(true);
  expect(b.tab.hasAttribute("focusgroupstart")).toBe(false);
  expect(b.panel.getAttribute("hidden")).toBe("");

  // Add tab c dynamically via sync() and verify delegated click + Enter work without rebinding per-tab listeners
  tablist.append(c.tab);
  document.body.append(c.panel);
  tabs.sync([a.tab, b.tab, c.tab], [a.panel, b.panel, c.panel]);
  expect(c.tab.getAttribute("role")).toBe("tab");
  expect(c.panel.hidden).toBe(true);

  c.tab.focus();
  c.tab.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
  expect(tabs.value).toBe("c");
  expect(c.tab.hasAttribute("focusgroupstart")).toBe(true);
  expect(a.tab.hasAttribute("focusgroupstart")).toBe(false);
  expect(c.panel.hidden).toBe(false);
  expect(a.panel.hidden).toBe(true);

  // Syncing to empty clears active value cleanly
  tabs.sync([], [], "");
  expect(tabs.value).toBe("");
  expect(changed).toEqual(["c"]);

  tabs.destroy();
  tablist.remove();
  a.panel.remove();
  b.panel.remove();
  c.panel.remove();
});

it("crosses open shadow hosts for theme resolution, ancestor visibility, closed details, modal blocking, RTL direction, and modality tracking", async () => {
  const docEl = document.documentElement;
  const details = document.body.appendChild(document.createElement("details"));
  const summary = details.appendChild(document.createElement("summary"));
  const summaryHost = summary.appendChild(document.createElement("div"));
  const summaryBtn = summaryHost
    .attachShadow({ mode: "open" })
    .appendChild(document.createElement("button"));
  const host = details.appendChild(document.createElement("div"));
  details.open = true;
  const shadow = host.attachShadow({ mode: "open" });
  const trigger = shadow.appendChild(document.createElement("button"));
  const portal = shadow.appendChild(document.createElement("div"));
  portal.className = "aui-root aui-popover";

  const modality = trackInputModality(shadow);
  let themeSync: ReturnType<typeof syncPortalTheme> | null = null;
  try {
    docEl.dataset["theme"] = "dark";
    docEl.setAttribute("dir", "rtl");
    expect(resolveEffectiveTheme(trigger)).toBe("dark");
    expect(getEffectiveDirection(trigger)).toBe("rtl");

    themeSync = syncPortalTheme(trigger, portal);
    expect(portal.dataset["auiResolvedTheme"]).toBe("dark");

    docEl.dataset["theme"] = "light";
    await Promise.resolve();
    expect(portal.dataset["auiResolvedTheme"]).toBe("light");

    details.open = false;
    expect(isElementVisible(trigger)).toBe(false);
    expect(isElementVisible(summaryBtn)).toBe(true);
    details.open = true;
    expect(isElementVisible(trigger)).toBe(true);

    host.hidden = true;
    expect(isElementVisible(trigger)).toBe(false);
    host.hidden = false;
    host.setAttribute("inert", "");
    expect(isElementVisible(trigger)).toBe(false);
    host.removeAttribute("inert");
    expect(isElementVisible(trigger)).toBe(true);

    const siblingHost = document.body.appendChild(
      document.createElement("div"),
    );
    const siblingDialog = siblingHost
      .attachShadow({ mode: "open" })
      .appendChild(document.createElement("dialog"));
    const dialogBehavior = bindNativeDialog({ dialog: siblingDialog });
    expect(hasBlockingModal(trigger)).toBe(false);
    dialogBehavior.open();
    expect(hasBlockingModal(trigger)).toBe(true);
    expect(hasBlockingModal(siblingDialog)).toBe(false);
    dialogBehavior.destroy();
    siblingHost.remove();

    trigger.dispatchEvent(pointerEvent("pointerdown", { composed: true }));
    expect(host.dataset["auiModality"]).toBe("pointer");
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
    );
    expect(host.dataset["auiModality"]).toBe("keyboard");
    focusWithoutRing(trigger);
    expect(host.dataset["auiModality"]).toBe("pointer");
  } finally {
    themeSync?.destroy();
    modality.destroy();
    delete docEl.dataset["theme"];
    docEl.removeAttribute("dir");
    details.remove();
  }
});
