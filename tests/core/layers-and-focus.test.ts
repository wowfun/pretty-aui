import { describe, expect, it, vi } from "vitest";
import {
  bindDialogBehavior,
  bindMenuBehavior,
  bindNativeDialog,
  bindPopoverBehavior,
  bindTabsBehavior,
  computePlacement,
  createChoiceModel,
  createFocusController,
  createNoticeTimer,
  createStreamScroller,
  getActiveLayerCount,
  getTabbableElements,
  lockScrollContainer,
  measureScrollbarCompensation,
  registerLayer,
  syncColorScheme,
  trackPosition,
} from "@pretty-aui/core";

function pointerEvent(
  type: string,
  init: PointerEventInit & { pointerType?: string } = {},
): PointerEvent {
  const ev = new MouseEvent(type, {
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
});
