import { afterEach, describe, expect, it, vi } from "vitest";
import { observeElementHeight } from "../../packages/core/src/dom-base.js";
import {
  matchPreparedFuzzy,
  prepareFuzzyQuery,
} from "../../packages/core/src/fuzzy.js";
import {
  bindSearchResultListNavigation,
  createSearchQueryScheduler,
  filterSearchPanelItems,
  formatSearchMessage,
  fuzzyMatchText,
  stepSearchPanelIndex,
} from "../../packages/core/src/search-panel.js";
import {
  captureShortcutFromKeyboardEvent,
  countModifiedShortcuts,
  filterShortcutCommands,
  findShortcutConflicts,
  formatAriaKeyShortcuts,
  formatShortcutHint,
  formatShortcutTokens,
  matchesShortcutEvent,
  normalizeShortcutBinding,
  normalizeShortcutKey,
  parseShortcutBinding,
  type ShortcutCommandSpec,
} from "../../packages/core/src/shortcuts.js";

describe("@pretty-aui/core/search-panel", () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it("handles astral-plane emoji prefixes, NFD/NFC asymmetry, greedy word-boundary traps, suffix matches beyond 12 starts, and boundary substrings without crashing", () => {
    // Astral-plane / emoji prefix must never crash or corrupt UTF-16 slice offsets
    const emojiText = "🔥 abc";
    const m1 = fuzzyMatchText("abc", emojiText);
    expect(m1).not.toBeNull();
    expect(m1!.ranges).toEqual([{ start: 3, end: 6 }]);
    expect(emojiText.slice(m1!.ranges[0]!.start, m1!.ranges[0]!.end)).toBe(
      "abc",
    );

    const m2 = fuzzyMatchText("ab", emojiText);
    expect(m2).not.toBeNull();
    expect(m2!.ranges).toEqual([{ start: 3, end: 5 }]);
    expect(emojiText.slice(m2!.ranges[0]!.start, m2!.ranges[0]!.end)).toBe(
      "ab",
    );

    // Greedy word-boundary jump must not produce false negatives
    const greedyTrap = fuzzyMatchText("abc", "axbc_b");
    expect(greedyTrap).not.toBeNull();
    const matchedChars = greedyTrap!.ranges
      .map((r) => "axbc_b".slice(r.start, r.end))
      .join("");
    expect(matchedChars).toBe("abc");

    // Symmetric NFD vs NFC matching with exact source UTF-16 spans
    const nfdText = "e\u0301clair";
    const nfdMatch = fuzzyMatchText("é", nfdText);
    expect(nfdMatch).not.toBeNull();
    expect(nfdMatch!.ranges).toEqual([{ start: 0, end: 2 }]);
    expect(nfdText.slice(0, 2)).toBe("e\u0301");

    // Word-boundary substring preference ("pause_auto" matches "_auto", not "p[au]se")
    const boundaryText = "pause_auto";
    const boundaryMatch = fuzzyMatchText("au", boundaryText);
    expect(boundaryMatch).not.toBeNull();
    expect(boundaryMatch!.ranges).toEqual([{ start: 6, end: 8 }]);

    // Tight suffix subsequence after more than 12 earlier occurrences of the first letter
    const manyStarts = `${"a".repeat(20)}xxxxxxxxxxxxxxx_a_b_c_d`;
    const suffixMatch = fuzzyMatchText("abcd", manyStarts);
    expect(suffixMatch).not.toBeNull();
  });

  it("ranks direct flat labels above identical aliases and supports camelCase message placeholders", () => {
    // Direct flat label must outrank an identical alias on ties
    const ranked = filterSearchPanelItems(
      [
        { id: "alias-note", label: "Other Note", aliases: ["Focus"] },
        { id: "direct-note", label: "Focus" },
      ],
      "Focus",
    );
    expect(ranked.map((r) => r.item.id)).toEqual(["direct-note", "alias-note"]);

    expect(
      formatSearchMessage("Showing {shownNodes} of {totalNodes}", {
        shownNodes: 2,
        totalNodes: 10,
      }),
    ).toBe("Showing 2 of 10");
    expect(stepSearchPanelIndex(-1, 3, -1)).toBe(2);
    expect(stepSearchPanelIndex(0, 0, 1)).toBe(-1);
  });

  it("recovers from synchronous execute throws and ignores stale complete() calls after reset()", () => {
    vi.useFakeTimers();
    let shouldThrow = true;
    const calls: string[] = [];
    const scheduler = createSearchQueryScheduler({
      debounceMs: 0,
      execute(query, id) {
        calls.push(`${id}:${query}`);
        if (shouldThrow) {
          shouldThrow = false;
          throw new Error("worker postMessage failed");
        }
      },
    });

    // Synchronous execute throw must not permanently deadlock the in-flight flag
    expect(() => scheduler.schedule("q1", false)).toThrow(/postMessage/);
    const q2Id = scheduler.schedule("q2", false);
    expect(calls).toEqual(["1:q1", "2:q2"]);

    // reset() invalidates in-flight queries even when nothing new is scheduled afterward
    scheduler.reset();
    expect(scheduler.complete(q2Id)).toBe(false);
    expect(scheduler.fail(q2Id)).toBe(false);

    // Stale complete() after reset and new schedules must not violate single-in-flight exclusivity
    const q3Id = scheduler.schedule("q3", false);
    const q4Id = scheduler.schedule("q4", false);
    expect(calls).toEqual(["1:q1", "2:q2", `${q3Id}:q3`]);
    expect(scheduler.complete(q2Id)).toBe(false);
    // q4 must still wait until q3 completes
    expect(calls).toEqual(["1:q1", "2:q2", `${q3Id}:q3`]);
    expect(scheduler.complete(q3Id)).toBe(false);
    expect(calls).toEqual(["1:q1", "2:q2", `${q3Id}:q3`, `${q4Id}:q4`]);
    expect(scheduler.complete(q4Id)).toBe(true);
    scheduler.destroy();
  });

  it("releases in-flight lock via fail() and avoids splitting UTF-16 surrogate pairs on maxQueryLength", () => {
    const calls: Array<{ id: number; query: string }> = [];
    const scheduler = createSearchQueryScheduler({
      debounceMs: 0,
      maxQueryLength: 3,
      execute(query, id) {
        calls.push({ id, query });
      },
    });

    const id1 = scheduler.schedule("ab🔥", false);
    // High surrogate at index 2 must not be orphaned; slice safely stops at "ab"
    expect(calls).toEqual([{ id: id1, query: "ab" }]);

    const id2 = scheduler.schedule("xy", false);
    expect(calls).toHaveLength(1);

    // Failing id1 releases in-flight lock and drains pending id2
    expect(scheduler.fail(id1)).toBe(false);
    expect(calls).toEqual([
      { id: id1, query: "ab" },
      { id: id2, query: "xy" },
    ]);
    expect(scheduler.fail(id2)).toBe(true);
    scheduler.destroy();
  });

  it("ignores modified arrows and preserves ArrowUp inside text inputs in bindSearchResultListNavigation", () => {
    const container = document.createElement("div");
    const input = document.createElement("input");
    const a1 = document.createElement("a");
    a1.href = "/a";
    a1.textContent = "A";
    const a2 = document.createElement("a");
    a2.href = "/b";
    a2.textContent = "B";
    container.append(input, a1, a2);
    document.body.append(container);

    const handle = bindSearchResultListNavigation(container, { selector: "a" });
    input.focus();

    // Alt+ArrowDown must not steal focus
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        altKey: true,
        bubbles: true,
      }),
    );
    expect(document.activeElement).toBe(input);

    // ArrowUp inside input must preserve caret movement
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
    );
    expect(document.activeElement).toBe(input);

    // Plain ArrowDown moves focus into result links
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(document.activeElement).toBe(a1);
    handle.destroy();
  });

  it("deduplicates and rAF-coalesces observeElementHeight updates", () => {
    const el = document.createElement("div");
    document.body.append(el);
    let mockHeight = 120;
    vi.spyOn(el, "getBoundingClientRect").mockImplementation(
      () => ({ height: mockHeight }) as DOMRect,
    );

    const rafCallbacks: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    const origCancel = window.cancelAnimationFrame;
    window.requestAnimationFrame = (cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    };
    window.cancelAnimationFrame = () => {};

    try {
      const seen: number[] = [];
      const observer = observeElementHeight(el, (h) => seen.push(h));
      // Multiple scheduleMeasure calls coalesce into a single rAF callback
      observer.scheduleMeasure();
      observer.scheduleMeasure();
      expect(rafCallbacks.length).toBe(1);
      rafCallbacks.shift()!(0);
      expect(seen).toEqual([120]);

      // Unchanged height is deduplicated
      observer.measureNow();
      expect(seen).toEqual([120]);

      mockHeight = 240.2;
      observer.measureNow();
      expect(seen).toEqual([120, 241]);
      observer.destroy();
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancel;
    }
  });

  it("lets ResizeObserver drive observeElementHeight passively without forced layout reads on scheduleMeasure", () => {
    const el = document.createElement("div");
    document.body.append(el);
    const rectSpy = vi
      .spyOn(el, "getBoundingClientRect")
      .mockReturnValue({ height: 999 } as DOMRect);

    const rafCallbacks: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    const origCancel = window.cancelAnimationFrame;
    let roCallback: ResizeObserverCallback | null = null;
    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        roCallback = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    window.requestAnimationFrame = (cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    };
    window.cancelAnimationFrame = () => {};
    vi.stubGlobal("ResizeObserver", MockResizeObserver);

    try {
      const seen: number[] = [];
      const observer = observeElementHeight(el, (h) => seen.push(h));
      expect(rectSpy).not.toHaveBeenCalled();

      roCallback!(
        [
          {
            borderBoxSize: [{ blockSize: 184.4, inlineSize: 320 }],
            contentRect: { height: 180 },
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver,
      );
      // Subsequent scheduleMeasure() after observer delivery must neither clear pending height nor force layout
      observer.scheduleMeasure();
      expect(rafCallbacks.length).toBe(1);
      rafCallbacks.shift()!(0);
      expect(seen).toEqual([185]);
      expect(rectSpy).not.toHaveBeenCalled();

      observer.scheduleMeasure();
      expect(rafCallbacks.length).toBe(0);
      expect(rectSpy).not.toHaveBeenCalled();

      observer.destroy();
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancel;
      vi.unstubAllGlobals();
    }
  });
});

describe("@pretty-aui/core/shortcuts", () => {
  it("parses Ctrl++, spaces, non-US layouts (AZERTY/QWERTZ), macOS Option glyphs, and Numpad keys", () => {
    // "+" key parsing works end-to-end
    expect(parseShortcutBinding("Ctrl++")?.canonical).toBe("Ctrl+=");
    expect(parseShortcutBinding("Ctrl + +")?.canonical).toBe("Ctrl+=");
    expect(parseShortcutBinding("Ctrl+Shift++")?.canonical).toBe(
      "Ctrl+Shift+=",
    );
    expect(parseShortcutBinding("+")?.canonical).toBe("=");
    expect(normalizeShortcutBinding("Ctrl+Plus")).toBe("Ctrl+=");

    // Prototype property names must never resolve as modifiers or keys
    expect(normalizeShortcutKey("constructor")).toBeNull();
    expect(normalizeShortcutKey("toString")).toBeNull();
    expect(parseShortcutBinding("constructor+K")).toBeNull();
    expect(parseShortcutBinding("Ctrl+constructor")).toBeNull();
    expect(parseShortcutBinding("__proto__+K")).toBeNull();

    // AZERTY Ctrl+Z (key: "z", code: "KeyW") preserves logical Z, not physical W
    const azertyZ = new KeyboardEvent("keydown", {
      key: "z",
      code: "KeyW",
      ctrlKey: true,
    });
    expect(captureShortcutFromKeyboardEvent(azertyZ)).toMatchObject({
      status: "captured",
      binding: "Ctrl+Z",
    });

    // QWERTZ Ctrl+Y (key: "y", code: "KeyZ") preserves logical Y
    const qwertzY = new KeyboardEvent("keydown", {
      key: "y",
      code: "KeyZ",
      ctrlKey: true,
    });
    expect(captureShortcutFromKeyboardEvent(qwertzY)).toMatchObject({
      status: "captured",
      binding: "Ctrl+Y",
    });

    // P1: Non-ASCII queries fast-reject pure-ASCII candidates while still matching Unicode/CJK cleanly
    const cjkQuery = prepareFuzzyQuery("中文")!;
    expect(cjkQuery.isAscii).toBe(false);
    expect(
      matchPreparedFuzzy(cjkQuery, "packages/core/src/fuzzy.ts"),
    ).toBeNull();
    const cjkHit = matchPreparedFuzzy(cjkQuery, "docs/中文指南.md");
    expect(cjkHit).not.toBeNull();
    expect(cjkHit!.ranges).toEqual([{ start: 5, end: 7 }]);

    // macOS Option+K produces non-ASCII glyph "˚" -> falls back to physical KeyK
    const macOptK = new KeyboardEvent("keydown", {
      key: "˚",
      code: "KeyK",
      altKey: true,
    });
    expect(captureShortcutFromKeyboardEvent(macOptK)).toMatchObject({
      status: "captured",
      binding: "Alt+K",
    });

    // Numpad + and * map cleanly
    const numAdd = new KeyboardEvent("keydown", {
      key: "+",
      code: "NumpadAdd",
      ctrlKey: true,
    });
    expect(captureShortcutFromKeyboardEvent(numAdd)).toMatchObject({
      status: "captured",
      binding: "Ctrl+=",
    });
    const numMul = new KeyboardEvent("keydown", {
      key: "*",
      code: "NumpadMultiply",
      ctrlKey: true,
    });
    expect(captureShortcutFromKeyboardEvent(numMul)).toMatchObject({
      status: "captured",
      binding: "Ctrl+*",
    });

    // Matches pre-parsed ParsedShortcutBinding without re-parsing
    const preParsed = parseShortcutBinding("Ctrl+Z")!;
    expect(matchesShortcutEvent(preParsed, azertyZ)).toBe(true);

    // Ctrl++ (canonical Ctrl+=) matches both unmodified Ctrl+= and shifted Ctrl+Shift++
    const shiftPlus = new KeyboardEvent("keydown", {
      key: "+",
      code: "Equal",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(matchesShortcutEvent("Ctrl++", shiftPlus)).toBe(true);
    expect(matchesShortcutEvent("Ctrl+=", shiftPlus)).toBe(true);
    expect(matchesShortcutEvent("Ctrl++", numAdd)).toBe(true);

    expect(formatAriaKeyShortcuts("CmdOrCtrl+K", "macos")).toBe("Meta+K");
    expect(formatAriaKeyShortcuts("CmdOrCtrl+K", "windows")).toBe("Control+K");
    expect(formatShortcutTokens("Ctrl+Shift+Enter", "windows")).toEqual([
      "Ctrl",
      "Shift",
      "↵",
    ]);
    expect(formatShortcutHint("Meta+,", "macos")).toBe("⌘,");
  });

  it("guards Shift+Tab, Escape, lock keys, Dead, composing, repeat, AltGraph, and bare F-keys", () => {
    // Shift+Tab is reserved for backward focus traversal
    expect(
      captureShortcutFromKeyboardEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          code: "Tab",
          shiftKey: true,
        }),
      ),
    ).toEqual({ status: "invalid", reason: "reserved-key" });

    expect(
      captureShortcutFromKeyboardEvent(
        new KeyboardEvent("keydown", { key: "Tab", code: "Tab" }),
      ),
    ).toEqual({ status: "invalid", reason: "reserved-key" });

    expect(
      captureShortcutFromKeyboardEvent(
        new KeyboardEvent("keydown", { key: "Escape", code: "Escape" }),
      ),
    ).toEqual({ status: "invalid", reason: "reserved-key" });

    // Lock keys ignored cleanly
    expect(
      captureShortcutFromKeyboardEvent(
        new KeyboardEvent("keydown", { key: "CapsLock", code: "CapsLock" }),
      ),
    ).toEqual({ status: "ignore", reason: "modifier-only" });

    expect(
      captureShortcutFromKeyboardEvent(
        new KeyboardEvent("keydown", { key: "Dead", code: "Quote" }),
      ),
    ).toEqual({ status: "ignore", reason: "dead-key" });

    expect(
      captureShortcutFromKeyboardEvent(
        new KeyboardEvent("keydown", {
          key: "a",
          code: "KeyA",
          ctrlKey: true,
          isComposing: true,
        }),
      ),
    ).toEqual({ status: "ignore", reason: "composing" });

    expect(
      captureShortcutFromKeyboardEvent(
        new KeyboardEvent("keydown", {
          key: "a",
          code: "KeyA",
          ctrlKey: true,
          repeat: true,
        }),
      ),
    ).toEqual({ status: "ignore", reason: "repeat" });

    expect(
      captureShortcutFromKeyboardEvent(
        new KeyboardEvent("keydown", { key: "AltGraph", code: "AltRight" }),
      ),
    ).toEqual({ status: "ignore", reason: "alt-graph" });

    // Bare F2 allowed when requireModifier: true and allowBareFunctionKeys !== false
    expect(
      captureShortcutFromKeyboardEvent(
        new KeyboardEvent("keydown", { key: "F2", code: "F2" }),
        { requireModifier: true },
      ),
    ).toMatchObject({ status: "captured", binding: "F2" });

    // Web-reserved browser chords rejected in default web host, allowed in desktop host
    for (const ev of [
      new KeyboardEvent("keydown", { key: "w", code: "KeyW", ctrlKey: true }),
      new KeyboardEvent("keydown", {
        key: "w",
        code: "KeyW",
        ctrlKey: true,
        shiftKey: true,
      }),
      new KeyboardEvent("keydown", { key: "t", code: "KeyT", ctrlKey: true }),
      new KeyboardEvent("keydown", {
        key: "i",
        code: "KeyI",
        ctrlKey: true,
        shiftKey: true,
      }),
      new KeyboardEvent("keydown", { key: "F4", code: "F4", altKey: true }),
      new KeyboardEvent("keydown", { key: "F5", code: "F5" }),
      new KeyboardEvent("keydown", { key: "F12", code: "F12" }),
    ]) {
      expect(captureShortcutFromKeyboardEvent(ev)).toEqual({
        status: "invalid",
        reason: "reserved-key",
      });
      expect(
        captureShortcutFromKeyboardEvent(ev, { hostEnvironment: "desktop" })
          .status,
      ).toBe("captured");
    }
  });

  it("retains valid negative-score fuzzy matches and applies category penalties so label matches outrank shorter binding or id matches", () => {
    // Long description pushes fuzzy score negative; must NOT be dropped
    const commands: ShortcutCommandSpec[] = [
      {
        id: "deep-desc",
        label: "Command",
        description: `${"x".repeat(320)} needle`,
        binding: "Alt+K",
        defaultBinding: "Alt+K",
      },
    ];
    expect(filterShortcutCommands(commands, "ndl").map((c) => c.id)).toEqual([
      "deep-desc",
    ]);
    expect(findShortcutConflicts(commands, "other", "alt+k")).toHaveLength(1);
    expect(countModifiedShortcuts(commands)).toBe(0);

    // Label "Calendar view" (prefix score 7987, penalty 0) must outrank shorter binding "Ctrl+K" (raw 7994, penalty 40 -> 7954)
    // and shorter id "c_id" (raw 7996, penalty 40 -> 7956) even when the label's own id does not match "c".
    const ranked = filterShortcutCommands(
      [
        {
          id: "zoom_in",
          label: "Zoom in",
          binding: "Ctrl+K",
          defaultBinding: "Ctrl+K",
        },
        {
          id: "c_id",
          label: "Toggle panel",
          binding: "Alt+2",
          defaultBinding: "Alt+2",
        },
        {
          id: "view_agenda",
          label: "Calendar view",
          binding: "Alt+1",
          defaultBinding: "Alt+1",
        },
      ],
      "c",
    );
    expect(ranked[0]?.id).toBe("view_agenda");
  });
});
