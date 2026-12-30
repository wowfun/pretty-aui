import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_MAX_DRAFT_CHARS,
  createCardStore,
  createConversationStore,
  createMutableToolRecord,
  type InteractionResolution,
  type SessionToolItem,
} from "@pretty-aui/session";
import { mountChoiceGrid } from "../../packages/cli/registry/targets/web-dom/ui/choice-grid.js";
import { createMarkdownDomView } from "../../packages/cli/registry/targets/web-dom/ui/code-block.js";
import { mountComposer } from "../../packages/cli/registry/targets/web-dom/ui/composer.js";
import {
  createDialog,
  createConfirmDialog,
} from "../../packages/cli/registry/targets/web-dom/ui/dialog.js";
import { createDrawer } from "../../packages/cli/registry/targets/web-dom/ui/drawer.js";
import { createInteractionCard } from "../../packages/cli/registry/targets/web-dom/ui/interaction-card.js";
import { formatSettledOutcome } from "../../packages/cli/registry/targets/web-dom/ui/interaction-outcome.js";
import { createMenu } from "../../packages/cli/registry/targets/web-dom/ui/menu.js";
import { createPopover } from "../../packages/cli/registry/targets/web-dom/ui/popover.js";
import { mountRelationshipGraph } from "../../packages/cli/registry/targets/web-dom/ui/relationship-graph.js";
import { mountChatPanel } from "../../packages/cli/registry/targets/web-dom/ui/chat-panel.js";
import { mountSessionCard } from "../../packages/cli/registry/targets/web-dom/ui/session-card.js";
import { mountSessionOrganizer } from "../../packages/cli/registry/targets/web-dom/ui/session-organizer.js";
import { mountSessionPanel } from "../../packages/cli/registry/targets/web-dom/ui/session-panel.js";
import { createToolCard } from "../../packages/cli/registry/targets/web-dom/ui/tool-card.js";
import { mountTrajectoryView } from "../../packages/cli/registry/targets/web-dom/ui/trajectory-view.js";
import { mountTurnNavigator } from "../../packages/cli/registry/targets/web-dom/ui/turn-navigator.js";

function deferredLoad() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe("Canonical UI recipes DOM behavior, accessibility & teardown invariants", () => {
  it("keeps native dialogs out of outer <dialog> subtrees and re-parents them across shadow roots on open", async () => {
    const outerDialog = document.body.appendChild(
      document.createElement("dialog"),
    );
    const opener = outerDialog.appendChild(document.createElement("button"));
    const childDialog = createDialog({
      title: "Detail",
      triggers: [opener],
    });
    const confirm = createConfirmDialog({
      title: "Remove",
      cancelValue: "cancel",
      actions: [{ id: "cancel", label: "Cancel", isCancel: true }],
    });
    const shadowHost = document.body.appendChild(document.createElement("div"));
    const shadow = shadowHost.attachShadow({ mode: "open" });
    try {
      childDialog.behavior.open(opener);
      expect(childDialog.element.parentNode).toBe(document.body);
      childDialog.behavior.close();

      const response = confirm.prompt({ opener, message: "First" });
      expect(confirm.element.parentNode).toBe(document.body);
      outerDialog.remove();
      expect(confirm.element.isConnected).toBe(true);
      confirm.close();
      expect(await response).toBe("cancel");

      shadow.append(opener);
      childDialog.behavior.open(opener);
      expect(childDialog.element.parentNode).toBe(shadow);
      childDialog.behavior.close();

      const again = confirm.prompt({ opener, message: "Next" });
      expect(confirm.element.parentNode).toBe(shadow);
      expect(confirm.element.isConnected).toBe(true);
      confirm.close();
      expect(await again).toBe("cancel");
    } finally {
      childDialog.destroy();
      confirm.destroy();
      outerDialog.remove();
      shadowHost.remove();
    }
  });

  it("resolves menu, sheet backdrop and popover parents at open time", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const shadow = host.attachShadow({ mode: "open" });
    const trigger = document.createElement("button");
    const menu = createMenu({ trigger, items: [{ id: "x", label: "X" }] });
    const other = document.createElement("button");
    const pop = createPopover({ trigger: other, content: "Options" });
    try {
      shadow.append(trigger, other);
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
      expect(menu.menu.parentNode).toBe(shadow);
      expect(
        menu.menu.previousElementSibling?.classList.contains(
          "aui-sheet-backdrop",
        ),
      ).toBe(true);
      menu.behavior.close();
      pop.behavior.open();
      expect(pop.surface.parentNode).toBe(shadow);
      pop.behavior.close();
      host.append(other);
      other.click();
      expect(pop.surface.parentNode).toBe(document.body);
    } finally {
      pop.destroy();
      menu.destroy();
      host.remove();
    }
  });

  it("replaces graph mounts and restores host content after errors or truncation", () => {
    const container = document.createElement("div");
    container.innerHTML =
      "<p data-graph-status>Loading</p><details data-graph-fallback></details>";
    document.body.append(container);
    const status = container.querySelector("p")!;
    const fallback = container.querySelector("details")!;
    const context = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(null);
    try {
      const first = mountRelationshipGraph({
        container,
        payload: {
          currentId: "a",
          nodes: [{ id: "a", title: "A", url: "/a" }],
          edges: [],
        },
      });
      expect(container.querySelector("canvas")).not.toBeNull();
      const broken = mountRelationshipGraph({
        container,
        labels: { unavailable: "Unavailable" },
      });
      expect(first.disposed).toBe(true);
      expect(container.querySelector("[data-graph-stage]")).toBeNull();
      expect(container.hasAttribute("data-graph-ready")).toBe(false);
      expect(status.textContent).toBe("Unavailable");
      const bounded = mountRelationshipGraph({
        container,
        outcome: { status: "stats_only", totalNodes: 999, totalEdges: 1 },
      });
      expect(broken.disposed).toBe(true);
      first.destroy();
      expect(container.hasAttribute("data-graph-error")).toBe(false);
      expect(container.dataset["graphReady"]).toBe("fallback");
      bounded.destroy();
      expect(container.hasAttribute("data-graph-bounded-fallback")).toBe(false);
      expect(container.hasAttribute("data-graph-ready")).toBe(false);
      expect(status.textContent).toBe("Loading");
      expect(container.querySelector("details")).toBe(fallback);
    } finally {
      context.mockRestore();
      container.remove();
    }
  });

  it("resolves the stored host preference from the document class before mounting controls", async () => {
    const root = document.documentElement;
    const attributes = [
      "class",
      "data-aui-theme",
      "data-aui-resolved-theme",
    ] as const;
    const prior = attributes.map((name) => root.getAttribute(name));
    const readPreference = vi.fn().mockReturnValue("host");
    vi.stubGlobal("localStorage", { getItem: readPreference });
    try {
      root.classList.add("theme-dark");
      await import("../../packages/cli/registry/targets/web-dom/ui/color-scheme-bootstrap.js");
      expect(readPreference).toHaveBeenCalledWith("aui-color-scheme");
      expect(root.dataset["auiResolvedTheme"]).toBe("dark");
    } finally {
      vi.unstubAllGlobals();
      attributes.forEach((name, index) => {
        const value = prior[index];
        if (value == null) root.removeAttribute(name);
        else root.setAttribute(name, value);
      });
    }
  });

  it("accepts Enter immediately after input without waiting for a panel frame", () => {
    const store = createConversationStore();
    const key = store.createSession({ remoteSessionId: "instant" });
    const onSend = vi.fn();
    const composer = mountComposer({
      container: document.createElement("div"),
      store,
      getSessionKey: () => key,
      onSend,
    });
    try {
      composer.sync(store.composer.getSnapshot(key), "idle");
      composer.textarea.value = "send now";
      composer.textarea.dispatchEvent(new Event("input"));
      composer.textarea.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter" }),
      );
      expect(onSend).toHaveBeenCalledWith(key);
    } finally {
      composer.destroy();
      store.destroy();
    }
  });

  it("clears the question interval when the session panel prunes a revoked interaction", () => {
    vi.useFakeTimers();
    const store = createConversationStore();
    const sessionKey = store.createSession({ remoteSessionId: "timer" });
    const panel = mountSessionPanel({
      container: document.createElement("div"),
      store,
      onSend() {},
    });
    try {
      store.registerInteraction({
        sessionKey,
        interaction: {
          id: "revoke",
          sessionId: "timer",
          type: "user_input",
          title: "Question",
          questions: [],
          deadlineAtMs: Date.now() + 30_000,
        },
      });
      panel.flushNow();
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      store.revokeInteraction("revoke", undefined, sessionKey);
      panel.flushNow();
      panel.destroy();
      store.destroy();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("displays the current countdown immediately and releases its interval when removed", () => {
    vi.useFakeTimers();
    const interaction = {
      type: "user_input" as const,
      id: "clock",
      sessionId: "s",
      title: "Question",
      questions: [],
      deadlineAtMs: Date.now() + 10_000,
    };
    const card = createInteractionCard({ interaction, onResolve() {} });
    try {
      const badge = card.element.querySelector(".aui-badge");
      expect(badge?.textContent).toBe("10s");
      document.body.append(card.element);
      card.update({ ...interaction, pausedRemainingMs: 8500 });
      vi.advanceTimersByTime(2000);
      expect(badge?.textContent).toBe("9s (paused)");
      card.update({ ...interaction, holdIndefinitely: true });
      vi.advanceTimersByTime(2000);
      expect(badge?.textContent).toBe("Paused");
      card.destroy();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      card.destroy();
      vi.useRealTimers();
    }
  });

  it("retains completed terminal lines while appending and clears them on output replacement", () => {
    const item: SessionToolItem = {
      kind: "tool",
      id: "tool",
      title: "Build",
      toolCallId: "call",
      status: "in_progress",
      locations: [],
      outputMode: "append",
      outputText: "\u001b[32mfirst\u001b[0m\nsecond",
      copyText: "",
      outputTruncated: false,
      outputLifetimeCapped: false,
      presentation: { kind: "terminal", command: "build" },
      supplementary: [],
      subCalls: [],
    };
    const card = createToolCard({ item });
    expect(card.element.querySelector(".aui-tool-block")).toBeNull();
    card.element.open = true;
    card.element.dispatchEvent(new Event("toggle"));
    const viewport = card.element.querySelector(".aui-tool-block__viewport")!;
    expect(
      card.element.querySelector<HTMLElement>(".aui-tool-block__header")!
        .tabIndex,
    ).toBe(0);
    expect(viewport.getAttribute("tabindex")).toBe("0");
    const first = viewport.querySelector("[data-fg-slot]");
    expect(first?.textContent).toBe("first");
    card.update({ ...item, outputText: item.outputText + " line\n" });
    expect(viewport.querySelector("[data-fg-slot]")).toBe(first);
    expect(viewport.textContent).toBe("first\nsecond line\n");
    card.update({ ...item, outputText: "replacement" });
    expect(viewport.textContent).toBe("replacement");
    expect(viewport.contains(first)).toBe(false);
  });

  it("defers updates in closed cards and bounds expanded tool previews", () => {
    const outputText = Array.from({ length: 1200 }, (_, i) => "line " + i).join(
      "\n",
    );
    const item: SessionToolItem = {
      kind: "tool",
      id: "tool",
      title: "Read",
      toolCallId: "call",
      status: "in_progress",
      locations: [],
      outputMode: "append",
      outputText: "old",
      copyText: outputText,
      outputTruncated: false,
      outputLifetimeCapped: false,
      presentation: { kind: "read", path: "example.ts" },
      supplementary: [],
      subCalls: [],
    };
    const card = createToolCard({ item });
    const root = card.element;
    card.update({ ...item, outputText });
    expect(root.querySelector(".aui-tool-block")).toBeNull();
    root.open = true;
    root.dispatchEvent(new Event("toggle"));
    const more = root.querySelector<HTMLButtonElement>(
      ".aui-tool-block__more",
    )!;
    more.click();
    expect(root.querySelectorAll(".aui-read__line")).toHaveLength(500);
    expect(root.textContent).toContain("line 1199");
    more.click();
    card.update({
      ...item,
      presentation: { kind: "diff", path: "foo", newText: outputText },
    });
    more.click();
    expect(root.querySelectorAll(".aui-diff__line")).toHaveLength(500);
    expect(root.textContent).toContain("line 1199");
    card.update({
      ...item,
      presentation: {
        kind: "search",
        query: "q",
        fileGroups: [
          {
            path: "a",
            matches: Array.from({ length: 1200 }, () => ({ preview: "q" })),
          },
        ],
      },
    });
    more.click();
    more.click();
    more.click();
    expect(root.querySelectorAll("li")).toHaveLength(500);
    more.click();
    expect(root.querySelectorAll("li")).toHaveLength(20);
    root.open = false;
    card.update(item);
    card.destroy();
    root.open = true;
    root.dispatchEvent(new Event("toggle"));
    expect(root.querySelector(".aui-read__line")).toBeNull();
  });

  it("keeps a localized copy icon and copies raw fence text through streaming and highlighting", async () => {
    const host = document.createElement("div");
    const writeText = vi.fn().mockResolvedValue(undefined);
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    vi.useFakeTimers();
    const view = createMarkdownDomView({
      container: host,
      labels: { copy: "复制", copied: "已复制" },
      delegates: {
        highlightCode: () => document.createTextNode("highlighted"),
      },
    });
    try {
      view.updateText("~~~\nhello", false);
      const button = host.querySelector<HTMLButtonElement>(
        ".aui-code-block button",
      )!;
      expect(button.dataset["icon"]).toBe("copy");
      expect(button.getAttribute("aria-label")).toBe("复制");
      expect(button.textContent).toBe("");
      button.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(writeText).toHaveBeenLastCalledWith("hello");
      expect(button.dataset["icon"]).toBe("check");
      expect(button.getAttribute("aria-label")).toBe("已复制");

      view.updateText("~~~\nhello world\n~~~\n", true);
      expect(host.querySelector(".aui-code-block button")).toBe(button);
      expect(host.querySelector("code")?.textContent).toBe("highlighted");
      await vi.advanceTimersByTimeAsync(1400);
      expect(button.dataset["icon"]).toBe("copy");
      expect(button.title).toBe("复制");
      button.click();
      expect(writeText).toHaveBeenLastCalledWith("hello world\n");
      view.reset();
      await vi.advanceTimersByTimeAsync(0);
      expect(button.dataset["icon"]).toBe("copy");
    } finally {
      view.destroy();
      vi.useRealTimers();
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("keeps committed inline elements while a formatted paragraph grows", () => {
    const host = document.createElement("div");
    const view = createMarkdownDomView({ container: host });
    view.updateText("**stable** and text ", false);
    const strong = host.querySelector("strong");
    expect(strong?.textContent).toBe("stable");
    view.updateText("**stable** and text with more", false);
    expect(host.querySelector("strong")).toBe(strong);
    expect(host.textContent).toBe("stable and text with more");
    view.destroy();
  });

  it("dispatches only the active connected session's oldest queued prompt when an active turn settles to idle", () => {
    const container = document.createElement("div");
    const store = createConversationStore();
    const key = store.createSession({ remoteSessionId: "s" });
    for (const prompt of ["first", "second"]) {
      store.composer.setText(key, prompt);
      store.composer.enqueueDraft(key);
    }
    const sent: string[] = [];
    const panel = mountChatPanel({
      container,
      store,
      onSend(session) {
        sent.push(store.composer.getSnapshot(session).text);
      },
    });
    try {
      expect(
        container.querySelector(".aui-segmented, .aui-trajectory"),
      ).toBeNull();
      // Never auto-drain on initial mount, reconnect, or clearing draft while already idle (#21)
      expect(sent).toEqual([]);
      store.composer.setText(key, "still editing");
      store.setConnectionState({ phase: "connected" });
      panel.flushNow();
      expect(sent).toEqual([]);
      store.setConnectionState({ phase: "reconnecting" });
      store.composer.setText(key, "");
      panel.flushNow();
      expect(sent).toEqual([]);
      store.setConnectionState({ phase: "connected" });
      panel.flushNow();
      panel.flushNow();
      expect(sent).toEqual([]);

      // Does not overwrite a non-empty draft when an active turn settles
      store.beginTurn({ sessionKey: key, turnId: "t-busy-draft" });
      store.composer.setText(key, "unsent draft");
      panel.flushNow();
      store.settleTurn({
        sessionKey: key,
        turnId: "t-busy-draft",
        status: "completed",
      });
      panel.flushNow();
      expect(sent).toEqual([]);

      // Auto-drains oldest queued prompt when an active turn transitions to idle with an empty draft
      store.composer.setText(key, "");
      store.beginTurn({ sessionKey: key, turnId: "t-busy-drain" });
      panel.flushNow();
      store.settleTurn({
        sessionKey: key,
        turnId: "t-busy-drain",
        status: "completed",
      });
      panel.flushNow();
      panel.flushNow();
      expect(sent).toEqual(["first"]);
      expect(
        store.composer.getSnapshot(key).queuedPrompts.map((item) => item.text),
      ).toEqual(["second"]);

      // Cancelled turns do not auto-drain remaining queued prompts
      store.composer.setText(key, "");
      store.beginTurn({ sessionKey: key, turnId: "t-cancelled" });
      panel.flushNow();
      store.settleTurn({
        sessionKey: key,
        turnId: "t-cancelled",
        status: "cancelled",
      });
      panel.flushNow();
      expect(sent).toEqual(["first"]);
      expect(
        store.composer.getSnapshot(key).queuedPrompts.map((item) => item.text),
      ).toEqual(["second"]);
    } finally {
      panel.destroy();
      store.destroy();
    }
  });

  it("orders empty abnormal turns with later pending actions in both the stream and the localized rail", () => {
    const store = createConversationStore();
    const sessionKey = store.createSession({ remoteSessionId: "s" });
    store.beginTurn({ sessionKey, turnId: "cut" });
    store.settleTurn({
      sessionKey,
      turnId: "cut",
      status: "completed",
      stopReason: "max_tokens",
    });
    store.beginTurn({ sessionKey, turnId: "next", userText: "Continue" });
    store.registerInteraction({
      sessionKey,
      interaction: {
        sessionId: "s",
        turnId: "next",
        id: "ask",
        type: "permission",
        title: "Confirm",
        options: [],
      },
    });
    const container = document.createElement("div");
    const panel = mountChatPanel({
      container,
      store,
      labels: { pendingActionLabel: "需要处理" },
      onSend() {},
    });
    try {
      panel.flushNow();
      for (const selector of [".aui-turn", ".aui-turn-rail__tick"]) {
        expect(
          Array.from(
            container.querySelectorAll<HTMLElement>(selector),
            (el) => el.dataset["turnId"],
          ),
        ).toEqual(["cut", "next"]);
      }
      expect(
        container.querySelector<HTMLElement>(
          '.aui-turn-rail__tick[data-turn-id="next"]',
        )?.ariaLabel,
      ).toContain("需要处理");
    } finally {
      panel.destroy();
      store.destroy();
    }
  });

  it("drains a fast turn once even if it starts and ends in one frame, without crossing reconnect or selection", () => {
    const store = createConversationStore();
    store.setConnectionState({ phase: "connected" });
    const sessionKey = store.createSession({ remoteSessionId: "fast" });
    const other = store.createSession({
      remoteSessionId: "other",
      select: false,
    });
    const sent: string[] = [];
    const panel = mountChatPanel({
      store,
      container: document.createElement("div"),
      onSend(key) {
        sent.push(store.composer.getSnapshot(key).text);
        store.composer.setText(key, "");
      },
    });
    try {
      for (const text of ["first", "second", "third"]) {
        store.composer.setText(sessionKey, text);
        store.composer.enqueueDraft(sessionKey);
      }
      store.beginTurn({ sessionKey, turnId: "slow" });
      panel.flushNow();
      store.settleTurn({ sessionKey, turnId: "slow", status: "completed" });
      panel.flushNow();
      expect(sent).toEqual(["first"]);
      store.beginTurn({ sessionKey, turnId: "fast" });
      store.settleTurn({ sessionKey, turnId: "fast", status: "completed" });
      panel.flushNow();
      panel.refreshPresentation();
      expect(sent).toEqual(["first", "second"]);

      store.beginTurn({ sessionKey, turnId: "offline" });
      panel.flushNow();
      store.setConnectionState({ phase: "reconnecting" });
      store.settleTurn({ sessionKey, turnId: "offline", status: "completed" });
      store.setConnectionState({ phase: "connected" });
      panel.flushNow();
      store.beginTurn({ sessionKey, turnId: "hidden" });
      panel.flushNow();
      store.selectSession(other);
      store.settleTurn({ sessionKey, turnId: "hidden", status: "completed" });
      store.selectSession(sessionKey);
      panel.flushNow();
      expect(sent).toEqual(["first", "second"]);
      expect(
        store.composer.getSnapshot(sessionKey).queuedPrompts[0]?.text,
      ).toBe("third");
    } finally {
      panel.destroy();
      store.destroy();
    }
  });

  it("keeps queued prompts for manual action when a turn finishes off screen", () => {
    const store = createConversationStore();
    store.setConnectionState({ phase: "connected" });
    const key = store.createSession({ remoteSessionId: "original" });
    store.beginTurn({ sessionKey: key, turnId: "queued" });
    store.composer.setText(key, "later");
    store.composer.enqueueDraft(key);
    const container = document.createElement("div");
    const onSend = vi.fn();
    const panel = mountChatPanel({ container, store, onSend });
    const other = store.createSession({ remoteSessionId: "other" });
    store.selectSession(other);
    panel.flushNow();
    store.settleTurn({
      sessionKey: key,
      turnId: "queued",
      status: "completed",
    });
    store.selectSession(key);
    panel.flushNow();
    expect(onSend).not.toHaveBeenCalled();
    expect(store.composer.getSnapshot(key).queuedPrompts[0]?.text).toBe(
      "later",
    );
    expect(
      container.querySelector(".aui-composer__dock-row")?.textContent,
    ).toContain("later");
    panel.destroy();
    store.destroy();
  });

  it("offers a queue action while busy and caps it at the store limit", () => {
    const container = document.createElement("div");
    const store = createConversationStore();
    const key = store.createSession({ remoteSessionId: "s" });
    store.setConnectionState({ phase: "connected" });
    store.beginTurn({ sessionKey: key, turnId: "busy" });
    const send = vi.fn();
    const panel = mountChatPanel({ container, store, onSend: send });
    try {
      const queue = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Queue"]',
      )!;
      expect(queue.dataset["icon"]).toBe("clock");
      for (let n = 0; n < 5; n++) {
        store.composer.setText(key, String(n));
        panel.flushNow();
        queue.click();
      }
      store.composer.setText(key, "keep this");
      panel.flushNow();
      expect(queue.disabled).toBe(true);
      expect(store.composer.getSnapshot(key).text).toBe("keep this");
      expect(store.composer.getSnapshot(key).queuedPrompts).toHaveLength(5);
      expect(send).not.toHaveBeenCalled();
    } finally {
      panel.destroy();
      store.destroy();
    }
  });

  it("preserves focus on a queued prompt action across streaming updates", () => {
    const container = document.body.appendChild(document.createElement("div"));
    const store = createConversationStore();
    const key = store.createSession({ remoteSessionId: "s" });
    store.beginTurn({ sessionKey: key, turnId: "t" });
    store.composer.setText(key, "queued");
    store.composer.enqueueDraft(key);
    const panel = mountSessionPanel({ container, store, onSend() {} });
    try {
      const remove = container.querySelector<HTMLButtonElement>(
        '[aria-label="Remove queued prompt"]',
      )!;
      remove.focus();
      store.appendMessageDelta({
        sessionKey: key,
        role: "assistant",
        delta: "stream",
      });
      panel.flushNow();
      expect(document.activeElement).toBe(remove);
    } finally {
      panel.destroy();
      store.destroy();
      container.remove();
    }
  });

  it("keeps the original image bytes and rejects a file without a declared image type", async () => {
    const store = createConversationStore();
    const sk = store.createSession({ remoteSessionId: "images" });
    const container = document.createElement("div");
    const composer = mountComposer({
      container,
      store,
      getSessionKey: () => sk,
      onSend: () => {},
      labels: {
        imageErrorType: "ERR_TYPE",
        imageErrorDecode: "ERR_DECODE",
      },
    });
    expect(container.querySelectorAll('input[type="file"]')).toHaveLength(1);
    const input =
      container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const selectBytes = (bytes: Uint8Array, name: string, type: string) => {
      const file = new File([bytes as BlobPart], name, { type });
      Object.defineProperty(input, "files", {
        configurable: true,
        value: [file],
      });
      input.dispatchEvent(new Event("change"));
    };
    const select = (type: string) =>
      selectBytes(new Uint8Array([0, 128, 255]), "fixture", type);
    try {
      select("");
      const errEl = container.querySelector<HTMLElement>('[data-tone="error"]');
      expect(errEl?.hidden).toBe(false);
      expect(errEl?.textContent).toContain("ERR_TYPE");

      const png1x1 = Uint8Array.from(
        atob(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
        ),
        (c) => c.charCodeAt(0),
      );
      selectBytes(png1x1, "mismatch.jpg", "image/jpeg");
      await vi.waitFor(() =>
        expect(errEl?.textContent).toBe("mismatch.jpg: ERR_TYPE"),
      );

      selectBytes(new Uint8Array(16).fill(0x42), "corrupt.png", "image/png");
      await vi.waitFor(() =>
        expect(errEl?.textContent).toBe("corrupt.png: ERR_DECODE"),
      );

      select("image/png");
      await vi.waitFor(() =>
        expect(store.composer.getSnapshot(sk).attachments).toMatchObject([
          { mimeType: "image/png", byteLength: 3, dataBase64: "AID/" },
        ]),
      );
    } finally {
      composer.destroy();
      store.destroy();
    }
  });
  it("resets MarkdownDomView on equal-length replacements and renders set-table-pending-row", () => {
    const host = document.createElement("div");
    const view = createMarkdownDomView({ container: host });

    view.updateText("hello", false);
    expect(host.textContent).toBe("hello");

    // Equal-length replacement without contentRevision resets cleanly
    view.updateText("world", true);
    expect(host.textContent).toBe("world");

    // Equal-length replacement driven by store contentRevision resets cleanly
    view.updateText("alpha", false, 1);
    expect(host.textContent).toBe("alpha");
    view.updateText("bravo", true, 2);
    expect(host.textContent).toBe("bravo");

    // Incremental GFM table partial row
    view.reset();
    view.updateText("| Name | Score |\n| --- | --- |\n| Alice | 9", false);
    expect(host.querySelector("table tbody tr")?.textContent).toContain(
      "Alice",
    );
    view.updateText("| Name | Score |\n| --- | --- |\n| Alice | 95 |\n", true);
    expect(host.querySelector("table tbody tr")?.textContent).toContain("95");
  });

  it("preserves typed interaction answers and focus across flushes, supports boolean config toggles, syncs session dropdown, updates card scope targets, and removes interactive DOM on destroy()", () => {
    const store = createConversationStore();
    const skA = store.createSession({
      remoteSessionId: "s-a",
      title: "Session A",
      configOptions: [
        {
          id: "autoRun",
          name: "Auto Run",
          type: "boolean",
          currentValue: false,
        },
      ],
    });
    const skB = store.createSession({
      remoteSessionId: "s-b",
      title: "Session B",
      select: false,
    });

    store.beginTurn({ sessionKey: skA, turnId: "t-a", userText: "Hello A" });
    store.registerInteraction({
      sessionKey: skA,
      interaction: {
        id: "int-q1",
        sessionId: "s-a",
        turnId: "t-a",
        type: "user_input",
        title: "Provide participant name",
        questions: [{ id: "name", question: "Participant" }],
      },
    });

    const configChanges: [string, string, string | boolean][] = [];
    const panelHost = document.createElement("div");
    document.body.appendChild(panelHost);

    const panel = mountSessionPanel({
      container: panelHost,
      store,
      onSend: () => {},
      onSetConfigOption: (sk, id, val) => {
        configChanges.push([sk, id, val]);
      },
    });
    panel.flushNow();

    // 1. Boolean config option renders checkbox and forwards changes
    const boolToggle = panelHost.querySelector<HTMLInputElement>(
      'input[type="checkbox"][aria-label="Auto Run"]',
    )!;
    expect(boolToggle).not.toBeNull();
    boolToggle.checked = true;
    boolToggle.dispatchEvent(new Event("change"));
    expect(configChanges).toEqual([[skA, "autoRun", true]]);

    // 2. Typing into pending interaction input & focusing it survives unrelated store flushes!
    const answerInput = panelHost.querySelector<HTMLInputElement>(
      ".aui-interaction input.aui-input",
    )!;
    answerInput.focus();
    answerInput.value = "Alice";
    answerInput.dispatchEvent(new Event("input"));

    store.addNotice(skA, { tone: "info", text: "Background telemetry" });
    store.addNotice(skA, { tone: "warn", text: "Rate limit warning" });
    panel.flushNow();
    expect(
      Array.from(panelHost.querySelectorAll(".aui-banner")).filter(
        (b) => b.textContent === "Background telemetry",
      ),
    ).toHaveLength(0);
    expect(
      Array.from(panelHost.querySelectorAll(".aui-banner")).filter(
        (b) => b.textContent === "Rate limit warning",
      ),
    ).toHaveLength(1);

    store.appendMessageDelta({
      sessionKey: skA,
      role: "assistant",
      delta: "Streaming...",
    });
    panel.flushNow();

    expect(
      panelHost.querySelector<HTMLInputElement>(
        ".aui-interaction input.aui-input",
      )?.value,
    ).toBe("Alice");
    expect(document.activeElement).toBe(answerInput);

    // 3. Inactive session skB pending interaction count updates active panel's dropdown!
    store.registerInteraction({
      sessionKey: skB,
      interaction: {
        id: "int-b1",
        sessionId: "s-b",
        type: "permission",
        title: "Approve B",
        options: [{ id: "ok", name: "Allow", kind: "allow_once" }],
      },
    });
    panel.flushNow();
    const selectTexts = Array.from(
      panelHost.querySelectorAll("select[aria-label='Session'] option"),
      (o) => o.textContent,
    );
    expect(selectTexts).toContain("Session B (1)");

    // 4. Turn-free sessions render transient info notices once (not duplicated), suppress them once a turn begins, and fold plan updates into details.aui-process-group
    store.addNotice(skB, { tone: "info", text: "Agent connected" });
    store.selectSession(skB);
    panel.flushNow();
    expect(
      Array.from(panelHost.querySelectorAll(".aui-banner")).filter(
        (b) => b.textContent === "Agent connected",
      ),
    ).toHaveLength(1);
    store.beginTurn({ sessionKey: skB, turnId: "t-plan", userText: "Plan it" });
    store.updatePlan(
      skB,
      [{ content: "Explain the failure cluster", status: "in_progress" }],
      "t-plan",
    );
    store.appendMessageDelta({
      sessionKey: skB,
      role: "assistant",
      delta: "Final synthesis.",
      turnId: "t-plan",
    });
    store.settleTurn({
      sessionKey: skB,
      turnId: "t-plan",
      status: "completed",
    });
    panel.flushNow();
    expect(
      Array.from(panelHost.querySelectorAll(".aui-banner")).filter(
        (b) => b.textContent === "Agent connected",
      ),
    ).toHaveLength(0);
    const planGroup = panelHost.querySelector<HTMLDetailsElement>(
      '.aui-turn[data-turn-id="t-plan"] details.aui-process-group',
    );
    expect(planGroup).not.toBeNull();
    expect(planGroup?.open).toBe(false);
    expect(planGroup?.textContent).toContain("Explain the failure cluster");
    store.selectSession(skA);
    panel.flushNow();

    // 4. Clearing selection `selectSession(null)` and reselecting `skA` restores full transcript!
    store.selectSession(null);
    panel.flushNow();
    expect(panelHost.querySelectorAll(".aui-msg").length).toBe(0);
    store.selectSession(skA);
    panel.flushNow();
    expect(
      panelHost.querySelectorAll(".aui-msg").length,
    ).toBeGreaterThanOrEqual(2);

    // 5. Destroyed panel empties owned DOM so stale buttons cannot resolve live requests
    const savedInteractionBtn = panelHost.querySelector<HTMLButtonElement>(
      ".aui-interaction button",
    )!;
    panel.destroy();
    expect(panelHost.childElementCount).toBe(0);
    savedInteractionBtn.click();
    expect(store.getSessionSnapshot(skA)!.pendingInteractions).toHaveLength(1);
    panelHost.remove();

    // 6. SessionCard updates Stop, Open panel, and interaction targets on setScope()
    store.beginTurn({ sessionKey: skB, turnId: "t-b", userText: "Run B" });
    const stoppedCalls: [string, string | undefined][] = [];
    const openedCalls: string[] = [];
    const cardHost = document.createElement("div");
    document.body.appendChild(cardHost);

    const card = mountSessionCard({
      container: cardHost,
      store,
      sessionKey: skA,
      pinnedTurnId: "t-a",
      onInterrupt: (sk, tid) => stoppedCalls.push([sk, tid]),
      onOpenPanel: (sk) => openedCalls.push(sk),
    });
    card.setScope({
      kind: "pinned-turn",
      sessionKey: skB,
      turnId: "t-b",
    });
    card.flushNow();

    const buttons = Array.from(
      cardHost.querySelectorAll<HTMLButtonElement>("header button"),
    );
    buttons[0]!.click(); // Stop
    buttons[1]!.click(); // Open panel
    expect(stoppedCalls).toEqual([[skB, "t-b"]]);
    expect(openedCalls).toEqual([skB]);

    card.destroy();
    expect(cardHost.childElementCount).toBe(0);
    cardHost.remove();
    store.destroy();
  });

  it("validates string_array & scalar enum defaults in createInteractionCard, preflights oversized composer images before reading, sanitizes tool resource URIs, mounts menus inside modal <dialog>, and syncs single-choice radio tab stops", () => {
    // 1. Elicitation form with scalar enum default ("staging") + required string_array
    const resolutions: InteractionResolution[] = [];
    const { element: card, destroy: destroyCard } = createInteractionCard({
      interaction: {
        id: "elic-1",
        sessionId: "s-1",
        type: "elicitation",
        mode: "form",
        message: "Configure deployment",
        requestedSchema: {
          type: "object",
          required: ["env", "targets"],
          properties: {
            env: {
              type: "string",
              title: "Environment",
              enum: ["dev", "staging", "prod"],
              default: "staging",
            },
            targets: {
              type: "array",
              title: "Targets",
              items: { type: "string" },
            },
          },
        },
      },
      onResolve: (r) => resolutions.push(r),
    });
    document.body.appendChild(card);

    const envSelect = card.querySelector<HTMLSelectElement>("select")!;
    expect(envSelect.value).toBe("staging");

    const submitBtn = Array.from(card.querySelectorAll("button")).find(
      (b) => b.textContent === "Submit",
    )!;
    // Submitting with empty required string_array marks aria-invalid="true" without resolving
    submitBtn.click();
    expect(resolutions).toHaveLength(0);
    const arrayInput = card.querySelector<HTMLInputElement>(
      'input[data-field-type="string_array"]',
    )!;
    expect(arrayInput.getAttribute("aria-invalid")).toBe("true");

    arrayInput.value = "web, worker";
    arrayInput.dispatchEvent(new Event("input"));
    expect(arrayInput.hasAttribute("aria-invalid")).toBe(false);
    submitBtn.click();
    expect(resolutions).toEqual([
      {
        type: "elicitation",
        decision: {
          action: "accept",
          content: { env: "staging", targets: ["web", "worker"] },
        },
      },
    ]);
    destroyCard();

    // 2. Oversized images never reach the browser's file reader.
    const store = createConversationStore();
    const sk = store.createSession({ remoteSessionId: "s-comp" });
    const compHost = document.createElement("div");
    const comp = mountComposer({
      container: compHost,
      store,
      getSessionKey: () => sk,
      onSend: () => {},
    });
    comp.sync(store.composer.getSnapshot(sk), "idle");

    const read = vi.spyOn(FileReader.prototype, "readAsDataURL");
    const hugeFile = new File([], "huge.png", { type: "image/png" });
    Object.defineProperty(hugeFile, "size", { value: 9_000_000 });
    const fileInp =
      compHost.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(fileInp, "files", {
      value: [hugeFile],
      configurable: true,
    });
    fileInp.dispatchEvent(new Event("change"));
    expect(read).not.toHaveBeenCalled();
    read.mockRestore();
    const errBanner = compHost.querySelector<HTMLElement>(
      '.aui-banner[data-tone="error"]',
    )!;
    expect(errBanner.hidden).toBe(false);
    comp.destroy();
    store.destroy();

    // 3. ToolCard blocks javascript: links, renders deletion-only diffs, and renders location blocks
    const tc = createToolCard({
      defaultOpen: true,
      item: {
        kind: "tool",
        id: "t-1",
        toolCallId: "tc-1",
        title: "Delete dead code",
        status: "completed",
        locations: ["src/old.ts"],
        outputMode: "replace",
        outputText: "",
        copyText: "const legacy = 1;",
        outputTruncated: false,
        outputLifetimeCapped: false,
        presentation: {
          kind: "diff",
          path: "src/old.ts",
          oldText: "const legacy = 1;",
          newText: "",
        },
        subCalls: [],
        supplementary: [
          {
            kind: "link",
            title: "Unsafe Link",
            uri: "javascript:alert(1)",
          },
          {
            kind: "link",
            title: "Docs",
            uri: "https://example.com/docs",
          },
          {
            kind: "location",
            path: "src/old.ts",
            line: 12,
          },
        ],
      },
    });
    expect(tc.element.textContent).toContain("- const legacy = 1;");
    expect(tc.element.textContent).toContain("src/old.ts:12");
    const links = tc.element.querySelectorAll("a");
    expect(links).toHaveLength(1);
    expect(links[0]!.href).toBe("https://example.com/docs");

    // 4. Dialog sets aria-labelledby, and Menu/Popover inside <dialog> mount inside <dialog>
    const dlg = createDialog({ title: "Modal Settings" });
    expect(dlg.element.getAttribute("aria-labelledby")).toBeTruthy();
    const innerTrigger = document.createElement("button");
    dlg.body.appendChild(innerTrigger);
    const innerMenu = createMenu({
      trigger: innerTrigger,
      items: [{ id: "save", label: "Save" }],
    });
    const innerPop = createPopover({
      trigger: innerTrigger,
      content: "Help tip",
    });
    expect(dlg.element.contains(innerMenu.menu)).toBe(true);
    expect(dlg.element.contains(innerPop.surface)).toBe(true);
    innerMenu.destroy();
    innerPop.destroy();
    dlg.destroy();

    // 4b. Overlays stay inside a host shadow root instead of escaping to document.body.
    const shadowHost = document.createElement("div");
    document.body.appendChild(shadowHost);
    const shadow = shadowHost.attachShadow({ mode: "open" });
    const shadowTrigger = document.createElement("button");
    shadow.appendChild(shadowTrigger);
    const shadowMenu = createMenu({
      trigger: shadowTrigger,
      items: [{ id: "rename", label: "Rename" }],
    });
    const shadowPopover = createPopover({
      trigger: shadowTrigger,
      content: "Shadow help",
    });
    const shadowDialog = createDialog({
      title: "Embedded settings",
      overlayParent: shadow,
    });
    expect(shadowMenu.menu.getRootNode()).toBe(shadow);
    expect(shadowPopover.surface.getRootNode()).toBe(shadow);
    expect(shadowDialog.element.getRootNode()).toBe(shadow);
    const drawer = createDrawer({ triggers: [shadowTrigger] });
    expect(drawer.element.getRootNode()).toBe(shadow);
    expect(drawer.backdrop?.getRootNode()).toBe(shadow);
    drawer.destroy();
    expect(shadow.querySelector('[role="menuitem"]')).toBeTruthy();
    shadowMenu.destroy();
    shadowPopover.destroy();
    shadowDialog.destroy();
    shadowHost.remove();

    // 4c. An explicit overlayParent wins over the trigger's shadow root.
    const overlayParent = document.createElement("div");
    document.body.appendChild(overlayParent);
    const explicitPopover = createPopover({
      trigger: shadowTrigger,
      content: "Hosted help",
      overlayParent,
    });
    expect(explicitPopover.surface.parentElement).toBe(overlayParent);
    explicitPopover.destroy();
    overlayParent.remove();

    // 5. Single-choice grid puts tabIndex=0 on initial selected radio and updates selection on ArrowRight
    const gridHost = document.createElement("div");
    document.body.appendChild(gridHost);
    const grid = mountChoiceGrid({
      container: gridHost,
      ariaLabel: "Severity",
      mode: "single",
      options: [
        { id: "low", label: "Low" },
        { id: "mid", label: "Medium" },
        { id: "high", label: "High" },
      ],
      initialSelected: ["mid"],
    });
    const radios =
      gridHost.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    expect(radios[0]!.tabIndex).toBe(-1);
    expect(radios[1]!.tabIndex).toBe(0);
    radios[1]!.focus();
    radios[1]!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
    expect(grid.model.getSnapshot().selected).toEqual(["high"]);
    grid.destroy();
    gridHost.remove();

    // 6. Manual activationMode in mountChoiceGrid moves roving focus without firing onSelect until activated
    const manualHost = document.createElement("div");
    document.body.appendChild(manualHost);
    const manualSelects: string[] = [];
    const manualGrid = mountChoiceGrid({
      container: manualHost,
      ariaLabel: "Permission tier",
      activationMode: "manual",
      selected: "read",
      options: [
        { id: "read", label: "Read-only" },
        { id: "write", label: "Workspace write" },
      ],
      onSelect: (id) => manualSelects.push(id),
    });
    const manualRadios =
      manualHost.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    manualRadios[0]!.focus();
    manualRadios[0]!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
    expect(document.activeElement).toBe(manualRadios[1]);
    expect(manualSelects).toEqual([]);
    manualRadios[1]!.click();
    expect(manualSelects).toEqual(["write"]);
    manualGrid.destroy();
    manualHost.remove();
  });

  it("preserves transcript controls on timed prompts and announces turn outcomes", () => {
    const store = createConversationStore();
    const sessionKey = store.createSession({ remoteSessionId: "s" });
    const container = document.createElement("div");
    document.body.append(container);
    const panel = mountSessionPanel({ container, store, onSend() {} });
    panel.flushNow();
    store.beginTurn({ sessionKey, turnId: "t", userText: "Hello" });
    panel.flushNow();
    expect(container.textContent).toContain("Turn started");
    const copy = container.querySelector<HTMLButtonElement>(
      ".aui-msg--user button",
    )!;
    copy.focus();
    store.registerInteraction({
      sessionKey,
      interaction: {
        id: "q",
        sessionId: "s",
        turnId: "t",
        type: "user_input",
        title: "Answer",
        questions: [{ id: "name", question: "Name" }],
        deadlineAtMs: Date.now() + 30_000,
      },
    });
    panel.flushNow();
    expect(container.querySelector(".aui-msg--user button")).toBe(copy);
    expect(document.activeElement).toBe(copy);
    expect(
      store.getSessionSnapshot(sessionKey)?.pendingInteractions[0]
        ?.pausedRemainingMs,
    ).toBeUndefined();
    store.settleTurn({
      sessionKey,
      turnId: "t",
      status: "failed",
      diagnostic: "Disconnected",
    });
    panel.flushNow();
    expect(container.querySelector(".aui-turn__outcome")?.textContent).toBe(
      "Turn failed · Disconnected",
    );
    expect(container.querySelectorAll('[role="status"]')).toSatisfy(
      (nodes: NodeListOf<HTMLElement>) =>
        Array.from(nodes).some((node) => node.textContent === "Turn failed"),
    );
    panel.destroy();
    container.remove();
  });

  it("names interaction landmarks by their title, gives permission choices equal weight, and validates blank required enums", () => {
    const resolutions: InteractionResolution[] = [];
    const { element: permCard } = createInteractionCard({
      interaction: {
        id: "perm-variants",
        sessionId: "s-1",
        type: "permission",
        title: "Approve write",
        options: [
          { id: "once", name: "Allow once", kind: "allow_once" },
          { id: "always", name: "Allow always", kind: "allow_always" },
          { id: "reject", name: "Reject", kind: "reject_once" },
        ],
      },
      onResolve: (r) => resolutions.push(r),
    });
    const { element: fallback } = createInteractionCard({
      interaction: {
        id: "fallback",
        sessionId: "s-1",
        type: "permission",
        title: "Approve",
        options: [],
      },
      onRemember: () => {},
      onResolve: (r) => resolutions.push(r),
    });
    expect(
      Array.from(fallback.querySelectorAll("button"), (button) => [
        button.textContent,
        button.className,
      ]),
    ).toEqual([
      ["Allow", "aui-btn"],
      ["Remember for session", "aui-btn"],
      ["Deny", "aui-btn"],
      ["Cancel", "aui-btn"],
    ]);
    const permLabelId = permCard.getAttribute("aria-labelledby")!;
    expect(permLabelId).toBeTruthy();
    expect(permCard.querySelector(`#${permLabelId}`)?.textContent).toBe(
      "Approve write",
    );
    const permButtons = Array.from(permCard.querySelectorAll("button"));
    for (const btn of permButtons) expect(btn.className).toBe("aui-btn");

    const { element: card, destroy: destroyCard } = createInteractionCard({
      interaction: {
        id: "elic-enum",
        sessionId: "s-1",
        type: "elicitation",
        mode: "form",
        message: "Choose action",
        requestedSchema: {
          type: "object",
          required: ["action"],
          properties: {
            action: {
              type: "string",
              title: "Action",
              enum: ["delete", "keep"],
            },
          },
        },
      },
      onResolve: (r) => resolutions.push(r),
    });
    document.body.appendChild(card);
    const elicLabelId = card.getAttribute("aria-labelledby")!;
    expect(elicLabelId).toBeTruthy();
    expect(card.querySelector(`#${elicLabelId}`)?.textContent).toBe(
      "Choose action",
    );

    const select = card.querySelector<HTMLSelectElement>("select")!;
    expect(select.value).toBe("");

    const submit = Array.from(card.querySelectorAll("button")).find(
      (b) => b.textContent === "Submit",
    )!;
    submit.click();
    expect(resolutions).toHaveLength(0);
    expect(select.getAttribute("aria-invalid")).toBe("true");
    expect(select.getAttribute("aria-describedby")).toBeTruthy();

    select.value = "keep";
    select.dispatchEvent(new Event("change"));
    expect(select.hasAttribute("aria-invalid")).toBe(false);
    expect(select.hasAttribute("aria-describedby")).toBe(false);
    submit.click();
    expect(resolutions).toEqual([
      {
        type: "elicitation",
        decision: { action: "accept", content: { action: "keep" } },
      },
    ]);
    destroyCard();
  });

  it("coalesces batch Markdown list upserts and renders inline file-link buttons", () => {
    const mdHost = document.createElement("div");
    const openedFiles: string[] = [];
    const origCreate = document.createElement.bind(document);
    let liCount = 0;
    const spy = vi.spyOn(document, "createElement").mockImplementation(((
      tag: string,
    ) => {
      if (tag === "li") liCount += 1;
      return origCreate(tag);
    }) as typeof document.createElement);
    try {
      const view = createMarkdownDomView({
        container: mdHost,
        onOpenFile: (uri) => openedFiles.push(uri),
      });
      const lines = Array.from({ length: 40 }, (_, i) => `- item ${i}`).join(
        "\n",
      );
      view.updateText(
        `${lines}\n\nInspect [report](file:///tmp/report.md) now.`,
        true,
        1,
      );
      expect(mdHost.querySelectorAll("li")).toHaveLength(40);
      expect(liCount).toBe(40);
      const fileBtn = mdHost.querySelector<HTMLButtonElement>(
        "button.aui-md__file-link",
      )!;
      expect(fileBtn).not.toBeNull();
      expect(fileBtn.getAttribute("aria-label")).toBe("Open report");
      fileBtn.click();
      expect(openedFiles).toEqual(["file:///tmp/report.md"]);
    } finally {
      spy.mockRestore();
    }
  });

  it("routes external host links and auxiliary file panes in createMarkdownDomView and settles permissions in createInteractionCard", () => {
    const basicHost = document.createElement("div");
    const extUrls: string[] = [];
    const auxFiles: string[] = [];
    const basicView = createMarkdownDomView({
      container: basicHost,
      enableMath: false,
      host: {
        openExternalUrl: (u) => extUrls.push(u),
        openAuxFilePane: (u) => auxFiles.push(u),
      },
    });
    basicView.updateText(
      "### Summary\n\nCheck [docs](https://example.com) and [spec](file:///tmp/spec.md).",
      true,
      1,
    );
    expect(basicHost.querySelector("h3")?.textContent).toBe("Summary");
    basicHost.querySelector("a")!.click();
    basicHost
      .querySelector<HTMLButtonElement>("button.aui-md__file-link")!
      .click();
    expect(extUrls).toEqual(["https://example.com"]);
    expect(auxFiles).toEqual(["file:///tmp/spec.md"]);
    basicView.destroy();

    const settled: InteractionResolution[] = [];
    const { element: actionCard } = createInteractionCard({
      interaction: {
        id: "act-1",
        sessionId: "s-1",
        type: "permission",
        title: "Run command",
        options: [{ id: "allow", name: "Allow once", kind: "allow_once" }],
      },
      onResolve: (r) => settled.push(r),
    });
    actionCard.querySelector("button")!.click();
    expect(settled).toEqual([
      {
        type: "permission",
        decision: { outcome: "selected", optionId: "allow" },
      },
    ]);
  });

  it("renders leading agent and mode controls, locks readOnly config options and model picker, and hides empty attachment button", () => {
    const store = createConversationStore();
    const sessionKey = store.createSession({ remoteSessionId: "s-ro" });
    store.setConfigOptions(sessionKey, [
      {
        id: "agent",
        name: "Agent",
        type: "select",
        category: "agent",
        currentValue: "codex",
        readOnly: true,
        options: [{ id: "codex", name: "Codex" }],
      },
      {
        id: "mode",
        name: "Mode",
        type: "select",
        category: "mode",
        currentValue: "read-only",
        readOnly: true,
        options: [{ id: "read-only", name: "Read-only" }],
      },
      {
        id: "model",
        name: "Model",
        type: "select",
        category: "model",
        currentValue: "gpt-5",
        readOnly: true,
        options: [{ id: "gpt-5", name: "GPT-5" }],
      },
      {
        id: "effort",
        name: "Effort",
        type: "select",
        category: "thought_level",
        currentValue: "high",
        readOnly: true,
        options: [{ id: "high", name: "High" }],
      },
    ]);

    const container = document.createElement("div");
    document.body.appendChild(container);
    const panel = mountSessionPanel({
      container,
      store,
      allowImages: false,
      onSend() {},
    });
    panel.flushNow();

    expect(container.querySelector('input[type="file"]')).toBeNull();
    const pills = Array.from(
      container.querySelectorAll(".aui-composer__readonly-pill"),
      (el) => el.textContent,
    );
    expect(pills).toEqual(["Codex", "Read-only"]);
    expect(
      container.querySelector(
        '.aui-composer__header-actions > .aui-composer__readonly-pill[data-config-id="agent"]',
      )?.textContent,
    ).toBe("Codex");

    const modelTrigger = container.querySelector<HTMLButtonElement>(
      ".aui-composer__model > button",
    )!;
    expect(modelTrigger.disabled).toBe(true);
    expect(modelTrigger.dataset["readonly"]).toBe("true");

    const addBtn = container.querySelector<HTMLButtonElement>(
      ".aui-composer__tools > .aui-btn",
    );
    expect(addBtn?.hidden).toBe(true);

    panel.destroy();
    container.remove();
    store.destroy();
  });

  it("places interactive agent selector outside composer shell, opens custom menu popovers, mounts composerAccessory, and attaches generic files when allowFiles is true", async () => {
    const store = createConversationStore();
    const sessionKey = store.createSession({ remoteSessionId: "s-ext-ui" });
    store.setConfigOptions(sessionKey, [
      {
        id: "agent",
        name: "Agent",
        type: "select",
        category: "agent",
        currentValue: "opencode",
        options: [
          { id: "opencode", name: "OpenCode (ACP)" },
          { id: "codex", name: "OpenAI Codex" },
        ],
      },
      {
        id: "mode",
        name: "Permissions",
        type: "select",
        category: "mode",
        currentValue: "full-access",
        options: [
          { id: "read-only", name: "Read-only" },
          { id: "full-access", name: "Full Access" },
        ],
      },
    ]);

    const configUpdates: Array<[string, string | boolean]> = [];
    const accessory = document.createElement("div");
    accessory.dataset["testid"] = "seeded-ctx-pill";
    accessory.textContent = "Main chat context";

    const container = document.createElement("div");
    document.body.appendChild(container);
    const panel = mountSessionPanel({
      container,
      store,
      allowImages: true,
      allowFiles: true,
      slots: { composerAccessory: accessory },
      onSend(sk) {
        const begun = store.composer.beginSend(sk);
        const committed = store.composer.commitSend(sk, "u-msg-1");
        store.beginTurn({
          sessionKey: sk,
          turnId: "t-file-1",
          userText: begun.text,
          attachments: committed,
        });
      },
      onSetConfigOption(_sk, id, val) {
        configUpdates.push([id, val]);
        store.setConfigOptions(
          sessionKey,
          store
            .getSessionSnapshot(sessionKey)!
            .configOptions.map((c) =>
              c.id === id ? { ...c, currentValue: String(val) } : c,
            ),
        );
      },
    });
    panel.flushNow();

    const shell = container.querySelector(".aui-composer__shell")!;
    const agentWrap = container.querySelector<HTMLElement>(
      '.aui-composer__header-actions > .aui-composer__select[data-config-id="agent"]',
    )!;
    expect(agentWrap).not.toBeNull();
    expect(shell.contains(agentWrap)).toBe(false);
    expect(shell.contains(accessory)).toBe(true);

    const modeWrap = shell.querySelector<HTMLElement>(
      '.aui-composer__mode > .aui-composer__select[data-config-id="mode"]',
    )!;
    expect(modeWrap).not.toBeNull();

    // Open agent menu and pick Codex
    agentWrap.querySelector("button")!.click();
    const agentMenu = container.querySelector<HTMLElement>(
      '.aui-menu[data-config-menu="agent"]',
    )!;
    expect(agentMenu).not.toBeNull();
    expect(agentMenu.hidden).toBe(false);
    agentMenu
      .querySelector<HTMLButtonElement>('button[data-value="codex"]')!
      .click();
    await vi.waitFor(() => expect(configUpdates).toEqual([["agent", "codex"]]));
    panel.flushNow();
    expect(agentWrap.textContent).toBe("OpenAI Codex");

    // + menu exposes both Attach file and Attach image
    const attachModes = Array.from(
      shell.querySelectorAll<HTMLElement>(".aui-menu [data-attach-mode]"),
      (el) => el.dataset["attachMode"],
    );
    expect(attachModes).toEqual(["file", "image"]);

    // Admit a generic non-image file (e.g. TypeScript source)
    store.composer.addAttachment(sessionKey, {
      kind: "file",
      name: "schema.ts",
      mimeType: "text/typescript",
      byteLength: 2048,
      dataBase64: btoa("export const x = 1;"),
    });
    panel.flushNow();
    expect(shell.querySelector(".aui-composer__file-name")?.textContent).toBe(
      "schema.ts",
    );
    expect(shell.querySelector(".aui-composer__file-size")?.textContent).toBe(
      "2 KB",
    );

    // Sending file without extra text renders file chip in user message
    shell.querySelector<HTMLButtonElement>(".aui-composer__send")!.click();
    panel.flushNow();
    expect(container.querySelector(".aui-msg__file-name")?.textContent).toBe(
      "schema.ts",
    );

    panel.destroy();
    container.remove();
    store.destroy();
  });

  it("keeps truncated card output visible without a paging capability", () => {
    const sessionKey = "limited";
    const store = createCardStore({ sessionKey });
    store.beginTurn({ sessionKey, turnId: "t", userText: "Review" });
    store.settleTurn({ sessionKey, turnId: "t", status: "completed" });
    store.setTruncatedTurnOutput!(sessionKey, "t", {
      turnId: "t",
      loadedChars: 1,
      nextByteOffset: 1,
      totalBytes: 8,
    });
    const container = document.createElement("div");
    const onOpenPanel = vi.fn();
    const card = mountSessionCard({
      container,
      store,
      sessionKey,
      onOpenPanel,
    });
    card.flushNow();
    expect(container.textContent).toContain("Output truncated.");
    expect(container.querySelector(".aui-banner")).toBeNull();
    expect(container.querySelector(".aui-turn__load-more")).toBeNull();
    expect(container.querySelector(".aui-turn__outcome")?.textContent).toBe(
      "Output truncated.",
    );
    Array.from(container.querySelectorAll("button"))
      .find((b) => b.textContent === "Open panel")!
      .click();
    expect(onOpenPanel).toHaveBeenCalledWith(sessionKey);
    store.setTruncatedTurnOutput!(sessionKey, "t", null);
    card.flushNow();
    expect(container.textContent).not.toContain("Output truncated.");
    card.destroy();
    store.destroy();
  });

  it("shows a non-paged truncation caption in the chat panel until truncation clears", () => {
    const store = createConversationStore();
    const sessionKey = store.createSession({ remoteSessionId: "limited" });
    const container = document.createElement("div");
    const panel = mountChatPanel({
      container,
      store,
      onSend() {},
      labels: { outputTruncated: "Partial output" },
    });
    try {
      store.beginTurn({ sessionKey, turnId: "t", userText: "Read" });
      store.settleTurn({ sessionKey, turnId: "t", status: "completed" });
      store.setTruncatedTurnOutput(sessionKey, "t", {
        turnId: "t",
        loadedChars: 1,
        nextByteOffset: 1,
        totalBytes: 8,
      });
      panel.flushNow();
      expect(container.querySelector(".aui-turn .aui-banner")).toBeNull();
      expect(
        container.querySelector(".aui-turn .aui-turn__outcome")?.textContent,
      ).toBe("Partial output");
      expect(container.querySelector(".aui-turn__load-more")).toBeNull();
      store.setTruncatedTurnOutput(sessionKey, "t", null);
      panel.flushNow();
      expect(container.textContent).not.toContain("Partial output");
    } finally {
      panel.destroy();
      store.destroy();
    }
  });

  it("suppresses chat-panel interaction auto-focus while a modal dialog is open in a sibling shadow root", () => {
    const panelHostEl = document.body.appendChild(
      document.createElement("div"),
    );
    const panelShadow = panelHostEl.attachShadow({ mode: "open" });
    const container = panelShadow.appendChild(document.createElement("div"));

    const modalHostEl = document.body.appendChild(
      document.createElement("div"),
    );
    const modalShadow = modalHostEl.attachShadow({ mode: "open" });
    const modalDialog = createDialog({
      title: "Sibling Modal",
      overlayParent: modalShadow,
    });

    const store = createConversationStore();
    const sessionKey = store.createSession({
      remoteSessionId: "s-modal",
      select: true,
    });
    const panel = mountChatPanel({
      container,
      store,
      onSend() {},
    });
    try {
      modalDialog.behavior.open();
      const closeBtn = modalDialog.element.querySelector("button")!;
      expect(modalShadow.activeElement).toBe(closeBtn);

      store.beginTurn({ sessionKey, turnId: "t-1", userText: "Ask" });
      store.registerInteraction({
        sessionKey,
        interaction: {
          id: "perm-1",
          sessionId: "s-modal",
          turnId: "t-1",
          type: "permission",
          title: "Run command",
          options: [],
        },
      });
      panel.flushNow();
      expect(modalShadow.activeElement).toBe(closeBtn);
      expect(panelShadow.activeElement).toBeNull();
    } finally {
      modalDialog.destroy();
      panel.destroy();
      store.destroy();
      panelHostEl.remove();
      modalHostEl.remove();
    }
  });

  it("ignores an earlier Load more request after switching away and back", async () => {
    const store = createConversationStore();
    const sessionKey = store.createSession({ remoteSessionId: "first" });
    store.beginTurn({ sessionKey, turnId: "turn", userText: "Read more" });
    store.settleTurn({ sessionKey, turnId: "turn", status: "completed" });
    store.setTruncatedTurnOutput(sessionKey, "turn", {
      turnId: "turn",
      loadedChars: 1,
      nextByteOffset: 1,
      totalBytes: 8,
    });
    const container = document.createElement("div");
    const first = deferredLoad();
    const second = deferredLoad();
    const panel = mountChatPanel({
      container,
      store,
      onSend() {},
      onLoadMoreTurnOutput: vi
        .fn()
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise),
    });
    const button = () =>
      container.querySelector<HTMLButtonElement>(".aui-turn__load-more")!;
    try {
      panel.flushNow();
      button().click();
      const other = store.createSession({ remoteSessionId: "other" });
      store.selectSession(other);
      panel.flushNow();
      store.selectSession(sessionKey);
      panel.flushNow();
      button().click();
      first.reject(new Error("Stale load"));
      await Promise.resolve();
      panel.refreshPresentation();
      expect(container.textContent).not.toContain("Stale load");
      expect(button().disabled).toBe(true);
      second.resolve();
      await Promise.resolve();
      expect(button().disabled).toBe(false);
    } finally {
      panel.destroy();
      store.destroy();
    }
  });

  it("dispatches mid-turn onSteer and turn-fenced onInterrupt with activeTurnId and renders Load more for truncated outputs", () => {
    const store = createConversationStore();
    const sessionKey = store.createSession({ remoteSessionId: "s-steer" });
    store.setSessionCanSteer(sessionKey, true);
    store.beginTurn({
      sessionKey,
      turnId: "turn-7",
      userText: "Investigate module",
    });

    const steered: Array<[string, string | undefined]> = [];
    const interrupted: Array<[string, string | undefined]> = [];
    const loadedMore: Array<[string, string, number]> = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const panel = mountSessionPanel({
      container,
      store,
      onSend() {},
      onSteer: (sk, expectedTurnId) => steered.push([sk, expectedTurnId]),
      onInterrupt: (sk, expectedTurnId) =>
        interrupted.push([sk, expectedTurnId]),
      onLoadMoreTurnOutput: (sk, turnId, nextByteOffset) => {
        loadedMore.push([sk, turnId, nextByteOffset]);
      },
    });
    panel.flushNow();

    const textarea = container.querySelector("textarea")!;
    expect(container.querySelector(".aui-composer__stop")).toBeNull();
    const actionBtn = container.querySelector<HTMLButtonElement>(
      ".aui-composer__send",
    )!;
    expect(actionBtn.dataset["mode"]).toBe("stop");
    expect(actionBtn.getAttribute("aria-label")).toBe("Stop");
    expect(actionBtn.disabled).toBe(false);

    // Pressing Enter inside an empty textarea while in Stop mode must NOT interrupt
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(interrupted).toEqual([]);

    // Typing an actionable draft transitions the SAME button to Steer
    textarea.value = "Focus on auth boundary";
    textarea.dispatchEvent(new Event("input"));
    expect(
      container.querySelector<HTMLButtonElement>(
        '.aui-composer__send[data-mode="steer"]',
      ),
    ).toBe(actionBtn);
    expect(actionBtn.getAttribute("aria-label")).toBe("Steer");
    expect(actionBtn.disabled).toBe(false);
    actionBtn.click();
    expect(steered).toEqual([[sessionKey, "turn-7"]]);

    // Clearing the draft returns the SAME button back to Stop
    textarea.value = "";
    textarea.dispatchEvent(new Event("input"));
    expect(actionBtn.dataset["mode"]).toBe("stop");
    expect(actionBtn.getAttribute("aria-label")).toBe("Stop");
    expect(actionBtn.disabled).toBe(false);
    actionBtn.click();
    expect(interrupted).toEqual([[sessionKey, "turn-7"]]);

    store.appendMessageDelta({
      sessionKey,
      role: "assistant",
      delta: "Partial answer",
      turnId: "turn-7",
    });
    store.settleTurn({ sessionKey, turnId: "turn-7", status: "completed" });
    store.setTruncatedTurnOutput(sessionKey, "turn-7", {
      turnId: "turn-7",
      loadedChars: 14,
      nextByteOffset: 32_768,
      totalBytes: 48_000,
    });
    panel.flushNow();
    expect(actionBtn.dataset["mode"]).toBeUndefined();
    expect(actionBtn.getAttribute("aria-label")).toBe("Send");
    expect(actionBtn.disabled).toBe(true);

    const loadMoreBtn = container.querySelector<HTMLButtonElement>(
      ".aui-turn__load-more",
    )!;
    expect(loadMoreBtn.textContent).toBe("Load more");
    loadMoreBtn.click();
    expect(loadedMore).toEqual([[sessionKey, "turn-7", 32_768]]);

    // Queue-capable running turn also shares the single button: Stop when empty -> Queue when typed -> Stop once queued
    store.setSessionCanSteer(sessionKey, false);
    store.beginTurn({
      sessionKey,
      turnId: "turn-8",
      userText: "Second turn",
    });
    panel.flushNow();
    expect(actionBtn.dataset["mode"]).toBe("stop");
    textarea.value = "Queued follow-up";
    textarea.dispatchEvent(new Event("input"));
    expect(actionBtn.dataset["mode"]).toBe("queue");
    expect(actionBtn.getAttribute("aria-label")).toBe("Queue");
    expect(actionBtn.disabled).toBe(false);
    actionBtn.click();
    expect(actionBtn.dataset["mode"]).toBe("stop");
    expect(actionBtn.getAttribute("aria-label")).toBe("Stop");
    expect(actionBtn.disabled).toBe(false);
    store.settleTurn({ sessionKey, turnId: "turn-8", status: "completed" });
    panel.flushNow();

    // Verify DSH composer auto-grow, hero -> docked variant floor, 14-line 336px cap, mid-draft scrollTop preservation, and edge wheel chaining
    const heroSessionKey = store.createSession({
      remoteSessionId: "s-hero-grow",
      select: true,
    });
    panel.flushNow();
    const composerRoot = container.querySelector<HTMLElement>(".aui-composer")!;
    expect(container.dataset["empty"]).toBe("true");
    expect(composerRoot.dataset["variant"]).toBe("hero");
    expect(textarea.rows).toBe(1);

    let mockedScrollHeight = 52;
    Object.defineProperty(textarea, "scrollHeight", {
      configurable: true,
      get: () => mockedScrollHeight,
    });

    // Multi-line typing grows block-size with overflow-y: hidden below 336px cap
    mockedScrollHeight = 100;
    textarea.value = "Line 1\nLine 2\nLine 3\nLine 4";
    textarea.dispatchEvent(new Event("input"));
    expect(textarea.style.getPropertyValue("block-size")).toBe("100px");
    expect(textarea.style.getPropertyValue("overflow-y")).toBe("hidden");

    // Exceeding 14-line 336px cap clamps block-size to 336px, enables overflow-y: auto, and preserves mid-draft scrollTop
    mockedScrollHeight = 480;
    textarea.value = Array.from({ length: 20 }, (_, i) => `Line ${i + 1}`).join(
      "\n",
    );
    textarea.setSelectionRange(6, 6);
    textarea.scrollTop = 96;
    textarea.dispatchEvent(new Event("input"));
    expect(textarea.style.getPropertyValue("block-size")).toBe("336px");
    expect(textarea.style.getPropertyValue("overflow-y")).toBe("auto");
    expect(textarea.scrollTop).toBe(96);

    // Edge wheel chaining forwards deltaY to .aui-stream only when draft is at its scroll edge
    const streamEl = container.querySelector<HTMLElement>(".aui-stream")!;
    Object.defineProperty(textarea, "clientHeight", {
      configurable: true,
      get: () => 336,
    });
    Object.defineProperty(streamEl, "scrollHeight", {
      configurable: true,
      get: () => 1200,
    });
    Object.defineProperty(streamEl, "clientHeight", {
      configurable: true,
      get: () => 400,
    });
    streamEl.scrollTop = 200;
    // Mid-draft (scrollTop = 96, not at top): upward wheel stays inside textarea
    textarea.dispatchEvent(
      new WheelEvent("wheel", { deltaY: -40, bubbles: true, cancelable: true }),
    );
    expect(streamEl.scrollTop).toBe(200);
    // At top edge (scrollTop = 0): upward wheel chains into .aui-stream
    textarea.scrollTop = 0;
    textarea.dispatchEvent(
      new WheelEvent("wheel", { deltaY: -40, bubbles: true, cancelable: true }),
    );
    expect(streamEl.scrollTop).toBe(160);

    // Sending transitions hero -> docked composer and collapses draft back to 36px 1-line docked floor
    mockedScrollHeight = 36;
    store.composer.setText(heroSessionKey, "");
    store.beginTurn({
      sessionKey: heroSessionKey,
      turnId: "turn-hero-1",
      userText: "Sent prompt",
    });
    panel.flushNow();
    expect(container.dataset["empty"]).toBe("false");
    expect(composerRoot.dataset["variant"]).toBe("composer");
    expect(textarea.style.getPropertyValue("block-size")).toBe("36px");
    expect(textarea.style.getPropertyValue("overflow-y")).toBe("hidden");

    // Also verify CardStore turn-fenced interrupt
    const cardStore = createCardStore({
      sessionKey: "card_fence",
    });
    cardStore.beginTurn({
      sessionKey: cardStore.sessionKey,
      turnId: "turn-9",
      userText: "Card task",
    });
    const cardHost = document.createElement("div");
    document.body.appendChild(cardHost);
    const cardInterrupts: Array<[string, string | undefined]> = [];
    const card = mountSessionCard({
      container: cardHost,
      store: cardStore,
      sessionKey: cardStore.sessionKey,
      pinnedTurnId: "turn-9",
      onInterrupt: (sk, expectedTurnId) =>
        cardInterrupts.push([sk, expectedTurnId]),
    });
    card.flushNow();
    cardHost
      .querySelector<HTMLButtonElement>(
        ".aui-session__topbar .aui-btn--danger",
      )!
      .click();
    expect(cardInterrupts).toEqual([[cardStore.sessionKey, "turn-9"]]);

    card.destroy();
    cardHost.remove();
    cardStore.destroy();
    panel.destroy();
    container.remove();
    store.destroy();
  });

  it("disables controls while submitting and preserves user form answers across submitError in mountSessionPanel", () => {
    const store = createConversationStore({
      onRespondInteraction: () => Promise.reject(new Error("Daemon timeout")),
    });
    const sessionKey = store.createSession({ remoteSessionId: "s-int-err" });
    store.beginTurn({ sessionKey, turnId: "t1", userText: "Configure DB" });
    store.registerInteraction({
      sessionKey,
      interaction: {
        id: "ask-db",
        sessionId: "s-int-err",
        turnId: "t1",
        type: "user_input",
        title: "Database choice",
        questions: [{ id: "engine", question: "Which engine?" }],
      },
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    const panel = mountSessionPanel({
      container,
      store,
      onSend() {},
    });
    panel.flushNow();

    const input = container.querySelector<HTMLInputElement>(
      ".aui-interaction input.aui-input",
    )!;
    input.value = "PostgreSQL";
    input.dispatchEvent(new Event("input"));

    const submitBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".aui-interaction button"),
    ).find((b) => b.textContent === "Submit")!;
    submitBtn.click();

    return Promise.resolve()
      .then(() => Promise.resolve())
      .then(() => {
        panel.flushNow();
        const alertEl = container.querySelector(
          ".aui-interaction__submit-error",
        );
        expect(alertEl?.textContent).toContain("Daemon timeout");
        const preservedInput = container.querySelector<HTMLInputElement>(
          ".aui-interaction input.aui-input",
        )!;
        expect(preservedInput.value).toBe("PostgreSQL");
        panel.destroy();
        container.remove();
        store.destroy();
      });
  });

  it("manages inline identity rename, pendingRowIds, open-menu preservation, and filterKey reset in mountSessionOrganizer", async () => {
    const identityHost = document.createElement("div");
    const triggerHost = document.createElement("div");
    document.body.append(identityHost, triggerHost);

    const renamed: Array<[string, string]> = [];
    let resolvePin!: () => void;
    const organizer = mountSessionOrganizer({
      identityHost,
      triggerHost,
      initialData: {
        activeId: "s1",
        activeTitle: "Initial Chat",
        filterKey: "codex",
        rows: [
          {
            id: "s1",
            title: "Initial Chat",
            phase: "idle",
            updatedAt: Date.now() - 120_000,
            active: true,
          },
          {
            id: "s2",
            title: "Second Chat",
            phase: "running",
            updatedAt: Date.now() - 60_000,
          },
        ],
      },
      onSelect() {},
      onRename: (id, nextTitle) => {
        renamed.push([id, nextTitle]);
      },
      onTogglePin: () =>
        new Promise<void>((resolve) => {
          resolvePin = resolve;
        }),
    });

    // F2 starts inline identity rename
    const titleBtn = identityHost.querySelector<HTMLButtonElement>(
      ".aui-organizer-identity__title",
    )!;
    titleBtn.dispatchEvent(
      new KeyboardEvent("keydown", { key: "F2", bubbles: true }),
    );
    expect(organizer.getState().inlineIdentityEditing).toBe(true);
    const identityInput = identityHost.querySelector("input")!;
    identityInput.value = "Renamed Header";
    identityHost
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { cancelable: true }));
    await Promise.resolve();
    expect(renamed).toEqual([["s1", "Renamed Header"]]);
    expect(organizer.getState().inlineIdentityEditing).toBe(false);

    // Open modal dialog and test open-menu preservation across background update()
    organizer.open();
    expect(organizer.getState().dialogOpen).toBe(true);

    const s1MenuTrigger = organizer.dialog.querySelector<HTMLButtonElement>(
      '[data-session-id="s1"] [aria-haspopup="menu"]',
    )!;
    s1MenuTrigger.click();
    expect(organizer.getState().openMenuRowId).toBe("s1");

    // Background update while menu is open preserves open menu!
    organizer.update({
      activeId: "s1",
      filterKey: "codex",
      rows: [
        { id: "s1", title: "Renamed Header", active: true },
        { id: "s2", title: "Second Chat Updated", phase: "idle" },
      ],
    });
    expect(organizer.getState().openMenuRowId).toBe("s1");

    // Changing filterKey closes stale menu and resets transient cursors
    organizer.update({
      activeId: "s1",
      filterKey: "claude",
      readOnly: true,
      rows: [{ id: "s1", title: "Claude Chat", active: true }],
    });
    expect(organizer.getState().openMenuRowId).toBeNull();
    expect(
      identityHost.querySelector(".aui-organizer-identity__static")
        ?.textContent,
    ).toBe("Claude Chat");

    // Pin row mutation tracks pendingRowIds
    const quickPin = organizer.dialog.querySelector<HTMLButtonElement>(
      '[data-session-id="s1"] .aui-organizer__quick',
    )!;
    quickPin.click();
    expect(organizer.getState().pendingRowIds.has("s1")).toBe(true);
    resolvePin();
    await Promise.resolve();
    await Promise.resolve();
    expect(organizer.getState().pendingRowIds.has("s1")).toBe(false);

    organizer.destroy();
    identityHost.remove();
    triggerHost.remove();
  });

  it("keeps terminal lines incremental across TailBuffer window slides, reconciles ChoiceGrid options, preserves open ModelPicker search during streaming, and pans TrajectoryView via keyboard", async () => {
    // 1. Terminal incremental append across TailBuffer sliding-window truncation (R1)
    const toolRecord = createMutableToolRecord(
      "t-slide",
      {
        toolCallId: "call-slide",
        title: "Stream logs",
        presentation: { kind: "terminal", command: "tail -f app.log" },
        outputMode: "append",
        outputText: "\u001b[32mline-1\u001b[0m\n\u001b[33mline-2\u001b[0m\n",
      },
      40,
      10_000,
    );
    const termCard = createToolCard({
      defaultOpen: true,
      item: toolRecord.snapshot(),
    });
    const viewport = termCard.element.querySelector(
      ".aui-tool-block__viewport",
    )!;
    const line2Span = viewport.querySelector('[data-fg-slot="warn"]')!;
    expect(line2Span.textContent).toBe("line-2");

    // Append enough text to drop head chunk ("line-1") from TailBuffer and rebase cleanly (#16)!
    toolRecord.applyUpdate({
      toolCallId: "call-slide",
      outputMode: "append",
      outputText: "line-3-padding-text\n",
    });
    const slidSnap = toolRecord.snapshot();
    expect(slidSnap.outputTruncated).toBe(true);
    termCard.update(slidSnap);
    expect(viewport.textContent).not.toContain("line-1");
    expect(viewport.querySelector('[data-fg-slot="warn"]')?.textContent).toBe(
      "line-2",
    );
    expect(viewport.textContent).toContain("[…truncated head…]");
    expect(viewport.textContent).toContain("line-3-padding-text");
    const freshTermCard = createToolCard({
      defaultOpen: true,
      item: slidSnap,
    });
    expect(viewport.textContent).toBe(
      freshTermCard.element.querySelector(".aui-tool-block__viewport")
        ?.textContent,
    );
    freshTermCard.destroy();

    // 2. ChoiceGrid reconciles added and removed options dynamically (U3)
    const gridHost = document.createElement("div");
    document.body.appendChild(gridHost);
    const grid = mountChoiceGrid({
      container: gridHost,
      ariaLabel: "Tier",
      options: [
        { id: "a", label: "Alpha" },
        { id: "b", label: "Beta" },
      ],
      selected: "a",
    });
    grid.update(
      [
        { id: "b", label: "Beta Updated" },
        { id: "c", label: "Gamma" },
      ],
      "c",
    );
    const choiceIds = Array.from(
      gridHost.querySelectorAll<HTMLButtonElement>(".aui-choice-grid__item"),
      (btn) => btn.dataset["choiceId"],
    );
    expect(choiceIds).toEqual(["b", "c"]);
    expect(grid.model.getSnapshot().selected).toEqual(["c"]);
    grid.destroy();
    gridHost.remove();

    // 3. ModelPicker listbox/option ARIA, search input stability across streaming, and non-submitting Enter (U1)
    const store = createConversationStore();
    const chosen: string[] = [];
    const sk = store.createSession({
      remoteSessionId: "s-picker",
      configOptions: [
        {
          id: "model",
          name: "Model",
          category: "model",
          type: "select",
          currentValue: "openai/gpt-5",
          options: [
            { id: "openai/gpt-5", name: "GPT-5" },
            { id: "openai/gpt-5-mini", name: "GPT-5 Mini" },
            { id: "anthropic/claude-4", name: "Claude 4" },
            { id: "google/gemini-2.5-pro", name: "Gemini 2.5 Pro" },
            { id: "deepseek/deepseek-chat", name: "DeepSeek Chat" },
          ],
        },
      ],
    });
    const panelHost = document.createElement("div");
    document.body.appendChild(panelHost);
    const panel = mountSessionPanel({
      container: panelHost,
      store,
      onSend() {},
      onSetConfigOption: async (_sk, _id, val) => {
        chosen.push(String(val));
      },
    });
    panel.flushNow();

    panelHost
      .querySelector<HTMLButtonElement>(".aui-composer__model > button")!
      .click();
    panelHost
      .querySelector<HTMLButtonElement>('button[data-field="model"]')!
      .click();
    const listbox = panelHost.querySelector<HTMLElement>(
      '.aui-picker-choices[role="listbox"]',
    )!;
    expect(listbox).toBeTruthy();
    expect(listbox.querySelector('[role="status"]')).toBeNull();
    expect(
      listbox.querySelectorAll('[role="option"][aria-selected="true"]'),
    ).toHaveLength(1);
    expect(listbox.querySelector('[aria-disabled="false"]')).toBeNull();

    const searchInput = panelHost.querySelector<HTMLInputElement>(
      "input.aui-picker-search",
    )!;
    searchInput.value = "deep";
    searchInput.dispatchEvent(new Event("input"));

    // Stream tokens and tool calls while picker search is open -> searchInput node MUST survive intact!
    store.beginTurn({
      sessionKey: sk,
      turnId: "t-stream",
      userText: "Hi",
      startedAt: 1_000,
    });
    store.appendMessageDelta({
      sessionKey: sk,
      turnId: "t-stream",
      role: "assistant",
      delta: "Streaming...",
    });
    panel.flushNow();
    expect(panelHost.querySelector("input.aui-picker-search")).toBe(
      searchInput,
    );
    expect(searchInput.value).toBe("deep");

    // Pressing Enter in search input moves focus to first matching option without choosing or closing
    searchInput.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(chosen).toEqual([]);
    expect(
      (document.activeElement as HTMLElement | null)?.dataset["value"],
    ).toBe("deepseek/deepseek-chat");

    // 4. TrajectoryView keyboard timeline panning (U2)
    store.upsertToolCall(sk, {
      toolCallId: "tc-timed",
      turnId: "t-stream",
      title: "Timed call",
      status: "completed",
      startedAt: 2_000,
      completedAt: 2_500,
    });
    store.settleTurn({
      sessionKey: sk,
      turnId: "t-stream",
      status: "completed",
      completedAt: 3_500,
    });
    const trajHost = document.createElement("div");
    document.body.appendChild(trajHost);
    const traj = mountTrajectoryView({ container: trajHost });
    traj.update(store.getSessionSnapshot(sk));
    trajHost
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Zoom in timeline"]',
      )!
      .click();
    const track = trajHost.querySelector<HTMLElement>(
      ".aui-trajectory__timeline-track",
    )!;
    expect(track.tabIndex).toBe(0);
    const spans = track.querySelectorAll<HTMLElement>(".aui-trajectory__span");
    const toolSpan = spans[1]!;
    const leftBefore = toolSpan.style.getPropertyValue("--aui-span-left");
    track.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
    const leftAfter = toolSpan.style.getPropertyValue("--aui-span-left");
    expect(leftAfter).not.toBe(leftBefore);

    // 5. RelationshipGraph resolves light-dark() custom properties without leaving raw light-dark(...) strings (D1)
    const graphHost = document.createElement("div");
    graphHost.dataset["theme"] = "dark";
    graphHost.style.setProperty(
      "--aui-ink-primary",
      "light-dark(#0b0e14, #f1f5f9)",
    );
    graphHost.style.setProperty(
      "--aui-ink-tertiary",
      "light-dark(#526072, #94a3b8)",
    );
    document.body.appendChild(graphHost);
    const fillStyles: string[] = [];
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = vi.fn(() => {
      let currentFill = "#000000";
      return {
        setTransform() {},
        clearRect() {},
        save() {},
        restore() {},
        setLineDash() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        arc() {},
        fill() {},
        fillText() {},
        strokeText() {},
        get fillStyle() {
          return currentFill;
        },
        set fillStyle(val: string) {
          currentFill = val;
          fillStyles.push(val);
        },
        strokeStyle: "",
        globalAlpha: 1,
        lineWidth: 1,
        lineJoin: "round",
        textBaseline: "top",
        textAlign: "center",
        font: "",
      } as unknown as CanvasRenderingContext2D;
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    try {
      const graph = mountRelationshipGraph({
        container: graphHost,
        reducedMotion: true,
        payload: {
          currentId: "a",
          nodes: [
            { id: "a", title: "Note A", url: "/a" },
            { id: "b", title: "Note B", url: "/b" },
          ],
          edges: [{ source: "a", target: "b", kind: "link" }],
        },
      });
      expect(graph.status).toBe("complete");
      expect(fillStyles.every((val) => !val.includes("light-dark("))).toBe(
        true,
      );
      expect(fillStyles).toContain("#94a3b8");
      graph.destroy();
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      graphHost.remove();
    }

    traj.destroy();
    trajHost.remove();
    panel.destroy();
    panelHost.remove();
    store.destroy();
  });

  it("renders readOnly sending spinner with hideWhileLocked optimistic echo and 3-dot turn thinking pulse", () => {
    const store = createConversationStore();
    const sk = store.createSession({ remoteSessionId: "s-send-ux" });
    const host = document.createElement("div");
    document.body.appendChild(host);

    let activeOpt: { turnId: string; userMessageId: string | null } | null =
      null;
    const panel = mountSessionPanel({
      container: host,
      store,
      onSend(key) {
        const draft = store.composer.beginSend(key, { hideWhileLocked: true });
        activeOpt = store.beginTurn({
          sessionKey: key,
          turnId: "__opt_1__",
          userText: draft.text,
          attachments: draft.attachments,
        });
      },
      onInterrupt() {},
    });
    panel.flushNow();

    const textarea = host.querySelector<HTMLTextAreaElement>(
      ".aui-composer__textarea",
    )!;
    const sendBtn = host.querySelector<HTMLButtonElement>(
      ".aui-composer__send",
    )!;

    textarea.focus();
    textarea.value = "Diagnose send latency\nwith multi-line draft";
    Object.defineProperty(textarea, "scrollHeight", {
      configurable: true,
      get: () => (textarea.value ? 76 : 36),
    });
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    panel.flushNow();
    expect(textarea.style.blockSize).toBe("76px");

    // Submit: immediately clears & collapses readOnly textarea, preserves focus, renders sending arc + user bubble + 3-dot pulse
    sendBtn.click();
    panel.flushNow();

    expect(textarea.readOnly).toBe(true);
    expect(textarea.disabled).toBe(false);
    expect(document.activeElement).toBe(textarea);
    expect(textarea.value).toBe("");
    expect(textarea.style.blockSize).toBe("36px");
    expect(sendBtn.dataset["mode"]).toBe("sending");
    expect(sendBtn.dataset["sending"]).toBe("true");
    expect(sendBtn.getAttribute("aria-busy")).toBe("true");
    expect(sendBtn.querySelector(".aui-icon--spinner")).not.toBeNull();

    expect(host.querySelector(".aui-msg--user")?.textContent).toContain(
      "Diagnose send latency",
    );
    expect(
      host.querySelectorAll(".aui-turn__thinking > .aui-turn__thinking-dot"),
    ).toHaveLength(3);

    // Pre-dispatch refusal rolls back optimistic turn and restores multi-line draft intact
    store.abortTurn({
      sessionKey: sk,
      turnId: activeOpt!.turnId,
      userMessageId: activeOpt!.userMessageId,
    });
    store.composer.abortSend(sk);
    panel.flushNow();

    expect(textarea.readOnly).toBe(false);
    expect(textarea.value).toContain("Diagnose send latency");
    expect(textarea.style.blockSize).toBe("76px");
    expect(sendBtn.dataset["sending"]).toBeUndefined();
    expect(host.querySelector(".aui-msg--user")).toBeNull();
    expect(host.querySelector(".aui-turn__thinking")).toBeNull();

    // Resend and confirm host acceptance: transitions sending arc -> Stop, then clears thinking pulse on first token
    sendBtn.click();
    panel.flushNow();
    expect(sendBtn.dataset["mode"]).toBe("sending");

    store.composer.commitSend(
      sk,
      activeOpt!.userMessageId ?? activeOpt!.turnId,
    );
    panel.flushNow();
    expect(textarea.readOnly).toBe(false);
    expect(sendBtn.dataset["mode"]).toBe("stop");
    expect(sendBtn.dataset["sending"]).toBeUndefined();
    expect(host.querySelector(".aui-turn__thinking")).not.toBeNull();

    store.appendMessageDelta({
      sessionKey: sk,
      turnId: activeOpt!.turnId,
      role: "assistant",
      delta: "First token",
    });
    panel.flushNow();
    expect(host.querySelector(".aui-turn__thinking")).toBeNull();

    panel.destroy();
    host.remove();
    store.destroy();
  });

  it("renders DSH-aligned TerminalBlock and dual-pane IoCard with independent scrollable command/input and output sections", () => {
    const longCommand = Array.from(
      { length: 24 },
      (_, idx) => `echo "step-${idx + 1}" && test -f package.json`,
    ).join("\n");
    const longOutput = Array.from(
      { length: 60 },
      (_, idx) => `result line ${idx + 1}: ok`,
    ).join("\n");

    const termCard = createToolCard({
      defaultOpen: true,
      item: {
        kind: "tool",
        id: "t-term",
        toolCallId: "call-term",
        title: longCommand,
        toolKind: "execute",
        status: "completed",
        locations: [],
        outputMode: "replace",
        outputText: longOutput,
        copyText: longOutput,
        outputTruncated: false,
        outputLifetimeCapped: false,
        presentation: {
          kind: "terminal",
          command: longCommand,
          cwd: "/mnt/d/Projects/pretty-aui",
          exitCode: 0,
        },
        supplementary: [],
        subCalls: [],
      },
    });

    // Collapsed header summarizes raw-command titles as "Bash · <first line>" and omits redundant badge on clean exit 0
    expect(
      termCard.element.querySelector(".aui-tool__title")?.textContent,
    ).toBe("Bash");
    expect(
      termCard.element.querySelector(".aui-tool__subject")?.textContent,
    ).toContain('echo "step-1"');
    expect(
      termCard.element.querySelector<HTMLElement>(
        ".aui-tool__summary .aui-badge",
      )?.hidden,
    ).toBe(true);

    // Command banner preserves all 24 authored lines (no truncation!) and cwd basename on line 1
    const cmdBanner = termCard.element.querySelector<HTMLElement>(
      '[aria-label="Command"]',
    )!;
    const promptLines = cmdBanner.querySelectorAll(
      ".aui-terminal__prompt-line",
    );
    expect(promptLines).toHaveLength(24);
    expect(
      promptLines[0]?.querySelector(".aui-terminal__cwd")?.textContent,
    ).toBe("pretty-aui $");
    expect(
      promptLines[1]?.querySelector(".aui-terminal__cwd")?.textContent,
    ).toBe("$");
    expect(cmdBanner.textContent).toContain('echo "step-24"');

    // Output viewport preserves all 60 lines in its separate scroller
    const outViewport = termCard.element.querySelector<HTMLElement>(
      '[aria-label="Command output"]',
    )!;
    expect(outViewport.textContent).toContain("result line 1: ok");
    expect(outViewport.textContent).toContain("result line 60: ok");

    // Non-zero exit renders exit pill in both summary and terminal banner; zero-output settled renders (no output)
    termCard.update({
      kind: "tool",
      id: "t-term",
      toolCallId: "call-term",
      title: "false",
      toolKind: "execute",
      status: "failed",
      locations: [],
      outputMode: "replace",
      outputText: "",
      copyText: "false",
      outputTruncated: false,
      outputLifetimeCapped: false,
      presentation: {
        kind: "terminal",
        command: "false",
        exitCode: 2,
      },
      supplementary: [],
      subCalls: [],
    });
    expect(
      termCard.element.querySelector<HTMLElement>(
        ".aui-tool__summary .aui-badge",
      )?.textContent,
    ).toBe("exit 2");
    expect(
      termCard.element.querySelector<HTMLElement>(".aui-terminal__status")
        ?.textContent,
    ).toBe("exit 2");
    expect(
      termCard.element.querySelector<HTMLElement>(".aui-terminal__empty")
        ?.hidden,
    ).toBe(false);
    termCard.destroy();

    // Generic / MCP tool call renders dual-pane IN / OUT card without 20-line truncation
    const bigArgs = JSON.stringify(
      Object.fromEntries(
        Array.from({ length: 35 }, (_, i) => [
          `arg_${i + 1}`,
          `value_${i + 1}`,
        ]),
      ),
    );
    const bigOut = Array.from(
      { length: 45 },
      (_, i) => `mcp output row ${i + 1}`,
    ).join("\n");
    const ioCard = createToolCard({
      defaultOpen: true,
      item: {
        kind: "tool",
        id: "t-io",
        toolCallId: "call-io",
        title: "mcp/query_records",
        toolKind: "mcp",
        status: "completed",
        locations: [],
        inputText: bigArgs,
        outputMode: "replace",
        outputText: bigOut,
        copyText: bigOut,
        outputTruncated: false,
        outputLifetimeCapped: false,
        presentation: { kind: "generic" },
        supplementary: [],
        subCalls: [],
      },
    });
    const inSec = ioCard.element.querySelector<HTMLElement>(
      '.aui-io-card__section[data-section="in"]',
    )!;
    const outSec = ioCard.element.querySelector<HTMLElement>(
      '.aui-io-card__section[data-section="out"]',
    )!;
    const divider = ioCard.element.querySelector<HTMLElement>(
      ".aui-io-card__divider",
    )!;
    expect(inSec.hidden).toBe(false);
    expect(outSec.hidden).toBe(false);
    expect(divider.hidden).toBe(false);
    expect(inSec.textContent).toContain('"arg_35": "value_35"');
    expect(outSec.textContent).toContain("mcp output row 1");
    expect(outSec.textContent).toContain("mcp output row 45");
    expect(
      ioCard.element.querySelector<HTMLElement>(".aui-tool-block__more")
        ?.hidden,
    ).toBe(true);
    ioCard.destroy();
  });

  it("renders turn notices at their chronological trigger position while running and folds pre-answer notices into Work details on normal completion", () => {
    const store = createConversationStore();
    const sk = store.createSession({ remoteSessionId: "s-retry-fold" });
    store.selectSession(sk);

    const container = document.createElement("div");
    document.body.appendChild(container);
    const panel = mountChatPanel({ container, store, onSend: () => {} });

    store.beginTurn({
      sessionKey: sk,
      turnId: "t-retry",
      userText: "Check status without running tests",
      startedAt: 10_000,
    });
    store.addNotice(sk, {
      tone: "warn",
      kind: "status_note",
      turnId: "t-retry",
      text: "Retrying upstream request (attempt #1): ECONNRESET",
    });
    panel.flushNow();

    const turnEl = container.querySelector<HTMLElement>(
      '.aui-turn[data-turn-id="t-retry"]',
    )!;
    // Before first process group or assistant reply arrives, thinking pulse stays visible beneath the early retry notice
    expect(turnEl.querySelector(".aui-turn__thinking")).not.toBeNull();

    store.upsertToolCall(sk, {
      toolCallId: "tc-1",
      turnId: "t-retry",
      title: "read src/index.ts",
      toolKind: "read",
      status: "completed",
    });
    store.addNotice(sk, {
      tone: "warn",
      kind: "status_note",
      turnId: "t-retry",
      text: "Retrying upstream request (attempt #2): ECONNRESET",
    });
    store.upsertMessageSegment({
      sessionKey: sk,
      turnId: "t-retry",
      segmentId: "seg-final",
      role: "assistant",
      mode: "append",
      text: "No tests were run, as requested.",
      streaming: true,
      isClosing: true,
    });
    panel.flushNow();

    // While running, both retry notices sit chronologically ABOVE the streaming assistant reply (never at the bottom)
    const liveChildren = Array.from(turnEl.children) as HTMLElement[];
    const assistantLiveIdx = liveChildren.findIndex((el) =>
      el.classList.contains("aui-msg--assistant"),
    );
    const retry2LiveIdx = liveChildren.findIndex((el) =>
      el.textContent?.includes("attempt #2"),
    );
    expect(retry2LiveIdx).toBeGreaterThan(0);
    expect(retry2LiveIdx).toBeLessThan(assistantLiveIdx);
    expect(liveChildren[retry2LiveIdx]?.hidden).toBe(false);

    // Normal turn completion folds pre-answer retry notices together with intermediate process groups
    store.upsertMessageSegment({
      sessionKey: sk,
      turnId: "t-retry",
      segmentId: "seg-final",
      role: "assistant",
      mode: "replace",
      text: "No tests were run, as requested.",
      streaming: false,
      isClosing: true,
    });
    store.settleTurn({
      sessionKey: sk,
      turnId: "t-retry",
      status: "completed",
      stopReason: "completed",
      startedAt: 10_000,
      completedAt: 63_000,
      closingSegmentId: "seg-final",
    });
    panel.flushNow();

    const processBtn =
      turnEl.querySelector<HTMLButtonElement>(".aui-turn__process")!;
    expect(processBtn).not.toBeNull();
    expect(processBtn.getAttribute("aria-expanded")).toBe("false");
    const retryBanners = Array.from(
      turnEl.querySelectorAll<HTMLElement>(".aui-banner"),
    );
    expect(retryBanners).toHaveLength(2);
    expect(retryBanners.every((b) => b.hidden)).toBe(true);

    // Expanding Work details reveals [retry #1, process-group(tc-1), retry #2] in exact chronological order ABOVE the final reply
    processBtn.click();
    expect(processBtn.getAttribute("aria-expanded")).toBe("true");
    expect(retryBanners.every((b) => !b.hidden)).toBe(true);
    const settledChildren = Array.from(turnEl.children) as HTMLElement[];
    const idxProcessBtn = settledChildren.indexOf(processBtn);
    const idxRetry1 = settledChildren.findIndex((el) =>
      el.textContent?.includes("attempt #1"),
    );
    const idxGroup = settledChildren.findIndex((el) =>
      el.classList.contains("aui-process-group"),
    );
    const idxRetry2 = settledChildren.findIndex((el) =>
      el.textContent?.includes("attempt #2"),
    );
    const idxFinalReply = settledChildren.findIndex((el) =>
      el.classList.contains("aui-msg--assistant"),
    );
    const idxTail = settledChildren.findIndex((el) =>
      el.classList.contains("aui-turn__tail"),
    );
    expect(idxProcessBtn).toBeLessThan(idxRetry1);
    expect(idxRetry1).toBeLessThan(idxGroup);
    expect(idxGroup).toBeLessThan(idxRetry2);
    expect(idxRetry2).toBeLessThan(idxFinalReply);
    expect(idxFinalReply).toBeLessThan(idxTail);

    panel.destroy();
    store.destroy();
    container.remove();
  });

  it("resyncs selected choice when 'Other' input is cleared in createInteractionCard and preserves keyboard focus across streaming items in mountSessionCard", () => {
    // 1. Clearing 'Other' free-text input falls back to selected choice instead of stale typed text
    let submitted: InteractionResolution | undefined;
    const card = createInteractionCard({
      interaction: {
        id: "int-other",
        sessionId: "s-1",
        turnId: "t-1",
        type: "user_input",
        title: "Choose framework",
        questions: [
          {
            id: "fw",
            question: "Which framework?",
            isOther: true,
            options: [{ label: "Solid (Recommended)" }, { label: "Preact" }],
          },
        ],
      },
      onResolve: (res) => {
        submitted = res;
      },
    });
    document.body.appendChild(card.element);
    const otherInput = card.element.querySelector<HTMLInputElement>(
      'input[aria-label="Which framework? (other)"]',
    )!;
    otherInput.value = "CustomFW";
    otherInput.dispatchEvent(new Event("input"));
    // Now user clears the 'Other' input back to empty -> must restore selected radio choice
    otherInput.value = "";
    otherInput.dispatchEvent(new Event("input"));
    const submitBtn = Array.from(
      card.element.querySelectorAll<HTMLButtonElement>("button"),
    ).find((b) => b.textContent === "Submit")!;
    submitBtn.click();
    expect(submitted).toEqual({
      type: "user_input",
      answers: { fw: "Solid" },
    });
    card.destroy();
    card.element.remove();

    // 2. mountSessionCard reconciles streamColumn children in place so keyboard focus inside an existing tool card survives later items
    const cardStore = createCardStore({ sessionKey: "card_focus" });
    cardStore.beginTurn({
      sessionKey: "card_focus",
      turnId: "tf-1",
      userText: "Run check",
    });
    cardStore.upsertToolCall("card_focus", {
      toolCallId: "tc-focus-1",
      turnId: "tf-1",
      title: "pnpm test",
      status: "completed",
      presentation: { kind: "terminal", command: "pnpm test" },
      outputText: "PASS",
    });

    const host = document.body.appendChild(document.createElement("div"));
    const mounted = mountSessionCard({
      container: host,
      store: cardStore,
      sessionKey: "card_focus",
    });
    mounted.flushNow();

    const summaryEl = host.querySelector<HTMLElement>(
      ".aui-tool-block__header, summary",
    )!;
    summaryEl.tabIndex = 0;
    summaryEl.focus();
    expect(document.activeElement).toBe(summaryEl);

    // Stream a new assistant reply -> existing tool card DOM node must not be detached/re-inserted via replaceChildren
    cardStore.appendMessageDelta({
      sessionKey: "card_focus",
      turnId: "tf-1",
      role: "assistant",
      delta: "All tests passed.",
    });
    mounted.flushNow();
    expect(document.activeElement).toBe(summaryEl);

    mounted.destroy();
    cardStore.destroy();
    host.remove();
  });

  it("fences interaction registrations across ID reuse, wires compact card timers, formats expired outcomes, and enforces safe user_input wizard answers (#01, #02, #22)", () => {
    expect(
      formatSettledOutcome({
        id: "exp-1",
        interactionId: "int-exp-1",
        turnId: "t1",
        interactionType: "permission",
        title: "Run deploy",
        outcome: "expired",
        cancelled: true,
        settledAt: 1,
      }),
    ).toBe("Expired");

    // 1. Reusing an interaction ID across registrations destroys & wipes old secret input and fences respond/timer calls in both ChatPanel and SessionCard
    for (const surface of ["chat", "card"] as const) {
      const store =
        surface === "chat"
          ? createConversationStore()
          : createCardStore({ sessionKey: "sk-int" });
      const sk =
        surface === "chat"
          ? (store as ReturnType<typeof createConversationStore>).createSession(
              {
                remoteSessionId: "s-int",
              },
            )
          : "sk-int";
      store.beginTurn({ sessionKey: sk, turnId: "t-reg-1", userText: "Auth" });
      const { registrationId: reg1 } = store.registerInteraction({
        sessionKey: sk,
        interaction: {
          id: "shared-req",
          sessionId: "s-int",
          turnId: "t-reg-1",
          type: "user_input",
          title: "Provide API token",
          deadlineAtMs: Date.now() + 30_000,
          questions: [
            {
              id: "secret_token",
              question: "Enter secret token",
              isSecret: true,
            },
          ],
        },
      });

      const respondSpy = vi.spyOn(store, "respondInteraction");
      const holdSpy = vi.spyOn(store, "holdInteractionTimer");
      const pauseSpy = vi.spyOn(store, "pauseInteractionTimer");
      const resumeSpy = vi.spyOn(store, "resumeInteractionTimer");

      const host = document.body.appendChild(document.createElement("div"));
      const view =
        surface === "chat"
          ? mountChatPanel({
              container: host,
              store: store as ReturnType<typeof createConversationStore>,
              onSend() {},
            })
          : mountSessionCard({
              container: host,
              store,
              sessionKey: sk,
            });
      view.flushNow();

      const firstCardEl = host.querySelector<HTMLElement>(".aui-interaction")!;
      const firstInput = firstCardEl.querySelector<HTMLInputElement>(
        'input[type="password"]',
      )!;
      const firstSubmit = Array.from(
        firstCardEl.querySelectorAll<HTMLButtonElement>("button"),
      ).find((b) => b.textContent === "Submit")!;
      firstInput.focus();
      expect(pauseSpy).toHaveBeenCalledWith(sk, "shared-req", undefined, reg1);
      firstInput.blur();
      expect(resumeSpy).toHaveBeenCalledWith(sk, "shared-req", undefined, reg1);
      firstInput.value = "sk-live-secret-123";
      firstInput.dispatchEvent(new Event("input"));

      const takeTimeBtn = Array.from(
        firstCardEl.querySelectorAll<HTMLButtonElement>("button"),
      ).find((b) => b.textContent === "Take time")!;
      takeTimeBtn.click();
      expect(holdSpy).toHaveBeenCalledWith(sk, "shared-req", reg1);

      // Revoke/settle turn 1's interaction and immediately reuse id "shared-req" in turn 2 with a new registrationId & question
      store.revokeInteraction("shared-req", undefined, sk);
      store.settleTurn({
        sessionKey: sk,
        turnId: "t-reg-1",
        status: "cancelled",
      });
      store.beginTurn({ sessionKey: sk, turnId: "t-reg-2", userText: "Next" });
      const { registrationId: reg2 } = store.registerInteraction({
        sessionKey: sk,
        interaction: {
          id: "shared-req",
          sessionId: "s-int",
          turnId: "t-reg-2",
          type: "user_input",
          title: "Public note",
          questions: [
            {
              id: "public_note",
              question: "Enter public note",
            },
          ],
        },
      });
      expect(reg2).not.toBe(reg1);
      view.flushNow();

      // Old card was destroyed and its secret input wiped; clicking retained old Submit is a strict no-op
      expect(firstCardEl.isConnected).toBe(false);
      expect(firstInput.value).toBe("");
      firstSubmit.click();
      expect(respondSpy).not.toHaveBeenCalled();

      const secondCardEl = host.querySelector<HTMLElement>(".aui-interaction")!;
      expect(secondCardEl).not.toBe(firstCardEl);
      const secondInput =
        secondCardEl.querySelector<HTMLInputElement>('input[type="text"]')!;
      expect(secondInput.value).toBe("");
      secondInput.value = "hello-reg-2";
      secondInput.dispatchEvent(new Event("input"));
      Array.from(secondCardEl.querySelectorAll<HTMLButtonElement>("button"))
        .find((b) => b.textContent === "Submit")!
        .click();

      expect(respondSpy).toHaveBeenCalledTimes(1);
      expect(respondSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionKey: sk,
          interactionId: "shared-req",
          expectedTurnId: "t-reg-2",
          expectedRegistrationId: reg2,
          resolution: {
            type: "user_input",
            answers: { public_note: "hello-reg-2" },
          },
        }),
      );

      view.destroy();
      store.destroy();
      host.remove();
    }

    // 2. Multi-page user_input wizard without recommendations never preselects unseen pages, keeps Other/multiSelect consistent, and Escape cancels permission cards
    let wizardResolved: InteractionResolution | null = null;
    const wizard = createInteractionCard({
      interaction: {
        id: "wiz-22",
        sessionId: "s",
        type: "user_input",
        title: "Configure",
        questions: [
          {
            id: "env",
            question: "Target environment?",
            isOther: true,
            options: [{ label: "Staging" }, { label: "Production" }],
          },
          {
            id: "features",
            question: "Enabled flags?",
            multiSelect: true,
            isOther: true,
            options: [{ label: "Metrics" }, { label: "Tracing" }],
          },
        ],
      },
      onResolve: (res) => {
        wizardResolved = res;
      },
    });
    document.body.appendChild(wizard.element);

    // No option is preselected when none is marked (Recommended)
    expect(
      wizard.element.querySelectorAll(
        '.aui-interaction__option[data-selected="true"]',
      ),
    ).toHaveLength(0);

    // Select preset on page 1, then type in Other (deselects preset), then click preset again (clears Other)
    const page1Choices = wizard.element.querySelectorAll<HTMLButtonElement>(
      '[data-question-id="env"] .aui-interaction__option',
    );
    const page1Other = wizard.element.querySelector<HTMLInputElement>(
      'input[aria-label="Target environment? (other)"]',
    )!;
    page1Choices[1]!.click();
    expect(page1Choices[1]!.dataset["selected"]).toBe("true");
    page1Other.value = "Canary";
    page1Other.dispatchEvent(new Event("input"));
    expect(page1Choices[1]!.dataset["selected"]).toBe("false");
    page1Choices[0]!.click();
    expect(page1Other.value).toBe("");
    expect(page1Choices[0]!.dataset["selected"]).toBe("true");

    // Advance to page 2 without answering page 2, then click Submit while empty -> blocks submission with inline alert
    Array.from(wizard.element.querySelectorAll<HTMLButtonElement>("button"))
      .find((b) => b.textContent === "Next")!
      .click();
    Array.from(wizard.element.querySelectorAll<HTMLButtonElement>("button"))
      .find((b) => b.textContent === "Submit")!
      .click();
    expect(wizardResolved).toBeNull();
    expect(
      wizard.element.querySelector(
        '[data-question-id="features"] [role="alert"]:not([hidden])',
      )?.textContent,
    ).toBeTruthy();

    // Multi-select + Other merges preset choices and Other value into a string[]
    const page2Choices = wizard.element.querySelectorAll<HTMLButtonElement>(
      '[data-question-id="features"] .aui-interaction__option',
    );
    const page2Other = wizard.element.querySelector<HTMLInputElement>(
      'input[aria-label="Enabled flags? (other)"]',
    )!;
    page2Choices[0]!.click();
    page2Other.value = "AuditLog";
    page2Other.dispatchEvent(new Event("input"));
    Array.from(wizard.element.querySelectorAll<HTMLButtonElement>("button"))
      .find((b) => b.textContent === "Submit")!
      .click();
    expect(wizardResolved).toEqual({
      type: "user_input",
      answers: {
        env: "Staging",
        features: ["Metrics", "AuditLog"],
      },
    });
    wizard.destroy();
    wizard.element.remove();

    // Permission card Escape cancellation
    let permResolved: InteractionResolution | null = null;
    const permCard = createInteractionCard({
      interaction: {
        id: "perm-esc",
        sessionId: "s",
        type: "permission",
        title: "Allow shell command?",
        options: [
          { id: "allow", name: "Allow", kind: "allow_once" },
          { id: "deny", name: "Deny", kind: "reject_once" },
        ],
      },
      onResolve: (res) => {
        permResolved = res;
      },
    });
    document.body.appendChild(permCard.element);
    const nestedMenu = permCard.element.appendChild(
      document.createElement("div"),
    );
    nestedMenu.setAttribute("role", "menu");
    nestedMenu.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(permResolved).toBeNull();
    // A separate widget on the same page must not intercept this card's Escape.
    document.body.appendChild(nestedMenu);
    permCard.element.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(permResolved).toEqual({
      type: "permission",
      decision: { outcome: "cancelled" },
    });
    nestedMenu.remove();
    permCard.destroy();
    permCard.element.remove();
  });

  it("paginates nested tool subCalls, updates streamed code-block languages, caps rebased terminal windows, and caches lazy IO formatting (#14, #15, #16, #18)", () => {
    // 1. #14: Progressively paginate > 24 nested subCalls while keeping active tail children visible
    const makeChild = (idx: number, active = false): SessionToolItem => ({
      id: `sub-item-${idx}`,
      kind: "tool",
      turnId: "t1",
      toolCallId: `sub-${idx}`,
      title: `read-${idx}`,
      toolKind: "read",
      status: active ? "in_progress" : "completed",
      presentation: {
        kind: "read",
        path: `/repo/file-${idx}.ts`,
        ...(idx === 0 ? { startLine: 100, endLine: 10 } : {}),
      },
      outputMode: "replace",
      outputText: "",
      copyText: "",
      outputTruncated: false,
      outputLifetimeCapped: false,
      locations: [],
      supplementary: [],
      subCalls: [],
    });
    const parentItem: SessionToolItem = {
      id: "parent-agent",
      kind: "tool",
      turnId: "t1",
      toolCallId: "agent-1",
      title: "explore · Audit 60 files",
      toolKind: "agent",
      status: "in_progress",
      presentation: { kind: "generic" },
      outputMode: "replace",
      outputText: "",
      copyText: "",
      outputTruncated: false,
      outputLifetimeCapped: false,
      locations: [],
      supplementary: [],
      subCalls: Array.from({ length: 60 }, (_, i) => makeChild(i, i === 59)),
    };
    const agentCard = createToolCard({ defaultOpen: true, item: parentItem });
    const initialSubCards =
      agentCard.element.querySelectorAll<HTMLDetailsElement>(
        ".aui-tool__subcalls > details.aui-tool",
      );
    // 24 first-page children + 1 pinned active tail child = 25 mounted initially instead of 60
    expect(initialSubCards).toHaveLength(25);
    // #18: Backward read range (100..10) renders ":100" instead of ":100-10" when expanded
    initialSubCards[0]!.open = true;
    initialSubCards[0]!.dispatchEvent(new Event("toggle"));
    expect(initialSubCards[0]?.textContent).toContain("file-0.ts:100");
    expect(initialSubCards[0]?.textContent).not.toContain("100-10");
    const moreBtn = agentCard.element.querySelector<HTMLButtonElement>(
      'button[data-subcall-more="true"]',
    )!;
    expect(moreBtn).not.toBeNull();
    moreBtn.click();
    expect(
      agentCard.element.querySelectorAll(
        ".aui-tool__subcalls > details.aui-tool",
      ),
    ).toHaveLength(49);
    agentCard.element
      .querySelector<HTMLButtonElement>('button[data-subcall-more="true"]')!
      .click();
    expect(
      agentCard.element.querySelectorAll(
        ".aui-tool__subcalls > details.aui-tool",
      ),
    ).toHaveLength(60);
    agentCard.destroy();

    // 2. #15: Streaming Markdown fence header completion ("~~~p" -> "~~~python") updates label, dataset, class, and highlight delegate
    const mdHost = document.createElement("div");
    const highlightedLangs: Array<string | undefined> = [];
    const mdView = createMarkdownDomView({
      container: mdHost,
      delegates: {
        highlightCode: (_code, language) => {
          highlightedLangs.push(language);
          return null;
        },
      },
    });
    mdView.updateText("~~~p\nx = 1", false);
    expect(mdHost.querySelector(".aui-code-block__lang")?.textContent).toBe(
      "p",
    );
    mdView.updateText("~~~python\nx = 1\n~~~\n", true);
    const codeBlockEl = mdHost.querySelector<HTMLElement>(".aui-code-block")!;
    expect(codeBlockEl.dataset["language"]).toBe("python");
    expect(mdHost.querySelector(".aui-code-block__lang")?.textContent).toBe(
      "python",
    );
    expect(mdHost.querySelector("code")?.className).toBe("language-python");
    expect(highlightedLangs.at(-1)).toBe("python");
    mdView.destroy();

    // 3. #16: Bulk terminal update exceeding 4,000 lines / 8,000-char tail window evicts head ("OLD") and caps live DOM lines identically to fresh mount
    const bigTerm = createMutableToolRecord(
      "t-cap",
      {
        toolCallId: "call-cap",
        title: "Flood output",
        presentation: { kind: "terminal", command: "yes x" },
        outputMode: "append",
        outputText: "OLD\n",
      },
      8_000,
      10_000,
    );
    const liveCapCard = createToolCard({
      defaultOpen: true,
      item: bigTerm.snapshot(),
    });
    bigTerm.applyUpdate({
      toolCallId: "call-cap",
      outputMode: "append",
      outputText: "x\n".repeat(4_002),
    });
    const cappedSnap = bigTerm.snapshot();
    liveCapCard.update(cappedSnap);
    const liveViewport = liveCapCard.element.querySelector(
      ".aui-tool-block__viewport",
    )!;
    expect(liveViewport.textContent).not.toContain("OLD");
    expect(
      liveViewport.querySelectorAll(".aui-terminal__line").length,
    ).toBeLessThanOrEqual(4_000);
    const freshCapCard = createToolCard({
      defaultOpen: true,
      item: cappedSnap,
    });
    expect(liveViewport.textContent).toBe(
      freshCapCard.element.querySelector(".aui-tool-block__viewport")
        ?.textContent,
    );
    liveCapCard.destroy();
    freshCapCard.destroy();

    // 4. #18: Lazy JSON input formatting & caching across output-only deltas
    const rawJson = JSON.stringify({ query: "pretty-aui", limit: 25 });
    const parseSpy = vi.spyOn(JSON, "parse");
    try {
      const makeIoSnap = (out: string): SessionToolItem => ({
        id: "io-lazy",
        kind: "tool",
        turnId: "t1",
        toolCallId: "call-io-lazy",
        title: "mcp.search",
        toolKind: "other",
        status: "in_progress",
        presentation: { kind: "generic" },
        inputText: rawJson,
        outputMode: "append",
        outputText: out,
        outputOffset: out.length,
        copyText: out,
        outputTruncated: false,
        outputLifetimeCapped: false,
        locations: [],
        supplementary: [],
        subCalls: [],
      });
      parseSpy.mockClear();
      const ioCard = createToolCard({
        defaultOpen: false,
        item: makeIoSnap("chunk-0"),
      });
      // Collapsed updates perform 0 JSON.parse work
      ioCard.update(makeIoSnap("chunk-0\nchunk-1"));
      expect(parseSpy).toHaveBeenCalledTimes(0);

      // Opening formats rawInput once; 10 subsequent output-only deltas perform 0 extra JSON.parse calls
      ioCard.element.open = true;
      ioCard.element.dispatchEvent(new Event("toggle"));
      const callsAfterOpen = parseSpy.mock.calls.length;
      expect(callsAfterOpen).toBe(1);
      let acc = "chunk-0\nchunk-1";
      for (let i = 2; i <= 11; i += 1) {
        acc += `\nchunk-${i}`;
        ioCard.update(makeIoSnap(acc));
      }
      expect(parseSpy).toHaveBeenCalledTimes(callsAfterOpen);
      expect(
        ioCard.element.querySelector('[data-section="out"] .aui-io-card__text')
          ?.textContent,
      ).toBe(acc);
      ioCard.destroy();
    } finally {
      parseSpy.mockRestore();
    }
  });

  it("skips transcript/rail DOM work on composer edits, reconciles open config menus & turn ticks in place, clips left-overflowing trajectory spans, and clears trajectory on session switch (#17, #25, #26)", () => {
    // 1. #17: Zero transcript or turn-rail DOM mutations when typing in the composer
    const store = createConversationStore();
    const sk1 = store.createSession({
      remoteSessionId: "s-perf-1",
      configOptions: [
        {
          id: "mode",
          name: "Mode",
          type: "select",
          currentValue: "code",
          options: [
            { id: "code", name: "Code" },
            { id: "plan", name: "Plan" },
          ],
        },
      ],
    });
    for (let i = 1; i <= 3; i += 1) {
      store.beginTurn({ sessionKey: sk1, turnId: `t-${i}`, userText: `Q${i}` });
      store.appendMessageDelta({
        sessionKey: sk1,
        turnId: `t-${i}`,
        role: "assistant",
        delta: `Answer ${i}`,
      });
      store.settleTurn({
        sessionKey: sk1,
        turnId: `t-${i}`,
        status: "completed",
      });
    }

    const host = document.body.appendChild(document.createElement("div"));
    const chat = mountChatPanel({
      container: host,
      store,
      onSend() {},
      onSetConfigOption: () => {},
    });
    chat.flushNow();

    const streamEl = host.querySelector<HTMLElement>(".aui-stream")!;
    const railEl = host.querySelector<HTMLElement>(".aui-turn-rail")!;
    let transcriptAndRailMutations = 0;
    const obs = new MutationObserver((records) => {
      transcriptAndRailMutations += records.length;
    });
    obs.observe(streamEl, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    obs.observe(railEl, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });

    store.composer.setText(sk1, "draft keystroke 1");
    chat.flushNow();
    store.composer.setText(sk1, "draft keystroke 12");
    chat.flushNow();
    obs.disconnect();
    expect(transcriptAndRailMutations).toBe(0);

    // Config menu items reconcile in place without detaching buttons mid-click
    try {
      const modeTrigger = Array.from(
        host.querySelectorAll<HTMLButtonElement>("button.aui-btn"),
      ).find((b) => b.textContent?.includes("Code"))!;
      modeTrigger.click();
      const menuItemBefore = host.querySelector<HTMLButtonElement>(
        '.aui-menu__item[data-value="plan"]',
      )!;
      expect(menuItemBefore).not.toBeNull();
      store.setConfigOptions(sk1, [
        {
          id: "agent",
          name: "Agent",
          type: "select",
          currentValue: "codex",
          options: [
            { id: "codex", name: "Codex" },
            { id: "opencode", name: "OpenCode" },
          ],
        },
        {
          id: "mode",
          name: "Mode",
          type: "select",
          currentValue: "code",
          options: [
            { id: "code", name: "Code Mode" },
            { id: "plan", name: "Plan Mode" },
          ],
        },
      ]);
      chat.flushNow();
      const menuItemAfter = host.querySelector<HTMLButtonElement>(
        '.aui-menu__item[data-value="plan"]',
      )!;
      expect(menuItemAfter).toBe(menuItemBefore);
      expect(menuItemAfter.textContent).toContain("Plan Mode");
      const checked = host.querySelector(
        '[data-config-menu="mode"] [aria-checked="true"]',
      )!;
      expect(checked.textContent).toBe("Code Mode");
      expect(
        checked.firstElementChild?.classList.contains("aui-menu__label"),
      ).toBe(true);
      expect(checked.lastElementChild?.tagName.toLowerCase()).toBe("svg");
      expect(checked.lastElementChild?.getAttribute("aria-hidden")).toBe(
        "true",
      );
      expect(checked.querySelectorAll("svg")).toHaveLength(1);
      const checkedAgent = host.querySelector(
        '[data-config-menu="agent"] [aria-checked="true"]',
      )!;
      expect(checkedAgent.textContent).toBe("Codex");
      expect(
        checkedAgent.firstElementChild?.classList.contains("aui-menu__label"),
      ).toBe(true);
      expect(checkedAgent.lastElementChild?.tagName.toLowerCase()).toBe("svg");
    } finally {
      chat.destroy();
      host.remove();
    }

    // 2. #25 & #17: TurnNavigator out-of-order reconciliation, pending-action aria-label, and incremental active-tick updates
    const navHost = document.createElement("div");
    const navViewport = document.createElement("div");
    const nav = mountTurnNavigator({
      container: navHost,
      viewport: navViewport,
    });
    const mkRail = (
      turnId: string,
      turnIndex: number,
      label: string,
      hasPendingInteraction = false,
    ) => ({
      turnId,
      turnIndex,
      label,
      preview: "",
      isStreaming: hasPendingInteraction,
      hasFailure: false,
      hasPendingInteraction,
      toolCount: 0,
    });
    nav.update(
      [mkRail("t-1", 1, "First"), mkRail("t-3", 2, "Third", true)],
      "t-1",
    );
    // Insert "t-2" between "t-1" and "t-3" -> DOM tick order must match [t-1, t-2, t-3]
    nav.update(
      [
        mkRail("t-1", 1, "First"),
        mkRail("t-2", 2, "Second"),
        mkRail("t-3", 3, "Third", true),
      ],
      "t-1",
    );
    const tickButtons = Array.from(
      navHost.querySelectorAll<HTMLButtonElement>(".aui-turn-rail__tick"),
    );
    expect(tickButtons.map((b) => b.dataset["turnId"])).toEqual([
      "t-1",
      "t-2",
      "t-3",
    ]);
    expect(tickButtons[2]?.getAttribute("aria-label")).toContain(
      "Action required",
    );
    expect(tickButtons[2]?.dataset["status"]).toBe("requires_action");

    let tickAttrMutations = 0;
    const navObs = new MutationObserver((records) => {
      tickAttrMutations += records.length;
    });
    const trackEl = navHost.querySelector(".aui-turn-rail__track")!;
    navObs.observe(trackEl, { subtree: true, attributes: true });
    // Switching activeId from t-1 -> t-2 must not rewrite unrelated tick t-3
    nav.update(
      [
        mkRail("t-1", 1, "First"),
        mkRail("t-2", 2, "Second"),
        mkRail("t-3", 3, "Third", true),
      ],
      "t-2",
    );
    navObs.disconnect();
    // Only t-1 and t-2 changed (data-active + tabindex on each = at most 4 attribute records)
    expect(tickAttrMutations).toBeLessThanOrEqual(4);
    nav.destroy();

    // 3. #26: TrajectoryView clips left-overflowing span widths and SessionPanel clears trajectory on session switch while in "chat" tab
    const skTraj = store.createSession({ remoteSessionId: "s-traj-clip" });
    store.beginTurn({
      sessionKey: skTraj,
      turnId: "tg-1",
      userText: "Clipped span check",
      startedAt: 0,
    });
    store.upsertToolCall(skTraj, {
      toolCallId: "sp-left",
      turnId: "tg-1",
      title: "Left clipped",
      status: "completed",
      startedAt: 0,
      completedAt: 55,
    });
    store.upsertToolCall(skTraj, {
      toolCallId: "sp-concurrent",
      turnId: "tg-1",
      title: "Concurrent",
      status: "completed",
      startedAt: 45,
      completedAt: 100,
    });
    store.settleTurn({
      sessionKey: skTraj,
      turnId: "tg-1",
      status: "completed",
      startedAt: 0,
      completedAt: 100,
    });

    const trajHost = document.createElement("div");
    const traj = mountTrajectoryView({ container: trajHost });
    traj.update(store.getSessionSnapshot(skTraj));
    // Zoom in once (0.6x -> width 60ms) and pan to End -> window [40, 100] (duration 60ms)
    const timelineTrack = trajHost.querySelector<HTMLElement>(
      ".aui-trajectory__timeline-track",
    )!;
    timelineTrack.dispatchEvent(
      new KeyboardEvent("keydown", { key: "+", bubbles: true }),
    );
    timelineTrack.dispatchEvent(
      new KeyboardEvent("keydown", { key: "End", bubbles: true }),
    );
    const renderedSpans = trajHost.querySelectorAll<HTMLElement>(
      ".aui-trajectory__span",
    );
    // sp-left [0, 55] clipped to [40, 100] -> [40, 55] = left 0.00%, width 25.00% (not 91.67%)
    expect(renderedSpans.length).toBeGreaterThanOrEqual(2);
    const leftClippedBar = Array.from(renderedSpans).find(
      (b) => b.style.getPropertyValue("--aui-span-width") === "25.00%",
    );
    expect(leftClippedBar).toBeDefined();
    expect(leftClippedBar?.style.getPropertyValue("--aui-span-left")).toBe(
      "0.00%",
    );
    const laneSet = new Set(
      Array.from(renderedSpans, (b) =>
        b.style.getPropertyValue("--aui-span-lane"),
      ),
    );
    expect(laneSet.size).toBeGreaterThan(1);
    traj.destroy();

    const sk2 = store.createSession({ remoteSessionId: "s-perf-2" });
    store.selectSession(sk1);
    const panelHost = document.body.appendChild(document.createElement("div"));
    const sessionPanel = mountSessionPanel({
      container: panelHost,
      store,
      onSend() {},
    });
    sessionPanel.setViewMode("trajectory");
    sessionPanel.flushNow();
    const trajSearchInput = panelHost.querySelector<HTMLInputElement>(
      ".aui-trajectory__search input",
    )!;
    trajSearchInput.value = "Q1";
    trajSearchInput.dispatchEvent(new Event("input"));
    expect(
      panelHost.querySelectorAll(".aui-trajectory__node").length,
    ).toBeGreaterThan(0);

    // Switch to chat tab, switch active session to empty sk2, then return to trajectory -> zero stale rows or search query from sk1
    sessionPanel.setViewMode("chat");
    store.selectSession(sk2);
    sessionPanel.flushNow();
    expect(panelHost.querySelectorAll(".aui-trajectory__node")).toHaveLength(0);
    expect(trajSearchInput.value).toBe("");

    sessionPanel.destroy();
    panelHost.remove();
    store.destroy();
  });

  it("preserves over-limit drafts without truncation, keeps Stop accessible mid-turn, preflights batch attachments, renders empty terminal turns, and guards Load More errors/scroll (#20, #21, #23, #24, #27)", async () => {
    // 1. #20: Over-limit paste preserves full suffix, shows limit feedback, and recovers if onSend throws
    const store = createConversationStore();
    const sk = store.createSession({
      remoteSessionId: "s-comp",
    });
    store.setSessionCanSteer(sk, true);
    store.setConnectionState({ phase: "connected" });
    const compHost = document.body.appendChild(document.createElement("div"));
    const interrupted: string[] = [];
    const composer = mountComposer({
      container: compHost,
      store,
      getSessionKey: () => sk,
      onSend: () => {
        throw new Error("Draft exceeds limit");
      },
      onSteer: () => {},
      onInterrupt: (k) => {
        interrupted.push(k);
      },
    });
    composer.sync(store.composer.getSnapshot(sk), "idle");

    const hugeDraft = `${"a".repeat(DEFAULT_MAX_DRAFT_CHARS + 5)}END_TAIL`;
    composer.textarea.value = hugeDraft;
    composer.textarea.dispatchEvent(new Event("input"));
    expect(composer.textarea.value.length).toBe(hugeDraft.length);
    expect(composer.textarea.value.endsWith("END_TAIL")).toBe(true);
    expect(
      compHost.querySelector('.aui-banner[data-tone="error"]')?.textContent,
    ).toContain("exceeds the");

    // A programmatic edit to exactly the limit is a legitimate replacement.
    const trimmed = hugeDraft.slice(0, DEFAULT_MAX_DRAFT_CHARS);
    store.composer.setText(sk, trimmed);
    composer.sync(store.composer.getSnapshot(sk), "idle");
    expect(composer.textarea.value.length).toBe(trimmed.length);

    // Shortening back under limit clears the over-limit error banner
    composer.textarea.value = "short ok";
    composer.textarea.dispatchEvent(new Event("input"));
    expect(
      compHost.querySelector<HTMLElement>('.aui-banner[data-tone="error"]')
        ?.hidden,
    ).toBe(true);

    // Synchronous throw from onSend surfaces banner without losing the draft
    compHost
      .querySelector<HTMLButtonElement>("button.aui-composer__send")!
      .click();
    expect(composer.textarea.value).toBe("short ok");
    expect(
      compHost.querySelector('.aui-banner[data-tone="error"]')?.textContent,
    ).toContain("Draft exceeds limit");

    // 2. #21: Mid-turn attachment-only empty text in steer-capable session keeps Stop enabled instead of stranding behind disabled Steer
    composer.textarea.value = "";
    composer.textarea.dispatchEvent(new Event("input"));
    // Minimal 1x1 PNG header + data
    const png1x1 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    store.composer.addAttachment(sk, {
      kind: "image",
      name: "dot.png",
      mimeType: "image/png",
      byteLength: 68,
      dataBase64: png1x1,
      width: 1,
      height: 1,
    });
    store.beginTurn({ sessionKey: sk, turnId: "t-steer-stop" });
    composer.sync(store.composer.getSnapshot(sk), "running", {
      canSteer: true,
    });
    const primaryBtn = compHost.querySelector<HTMLButtonElement>(
      "button.aui-composer__send",
    )!;
    expect(primaryBtn.dataset["mode"]).toBe("stop");
    expect(primaryBtn.disabled).toBe(false);
    primaryBtn.click();
    expect(interrupted).toEqual([sk]);

    // Also when canSteer is false and all 5 queue slots are full, Stop stays active and queue-full notice is shown
    store.composer.resetDraft(sk);
    for (let i = 0; i < 5; i += 1) {
      store.composer.setText(sk, `q-${i}`);
      store.composer.enqueueDraft(sk);
    }
    store.composer.setText(sk, "sixth draft");
    composer.sync(store.composer.getSnapshot(sk), "running", {
      canSteer: false,
    });
    expect(primaryBtn.dataset["mode"]).toBe("stop");
    expect(primaryBtn.disabled).toBe(false);
    expect(compHost.querySelector('[data-queue-full="true"]')).not.toBeNull();

    // 3. #27: Aggregate batch byte size preflight rejects oversized multi-file drop before FileReader reads overflowing file
    const batchStore = createConversationStore();
    batchStore.composer.setMaxTransportFrameChars(900);
    const skBatch = batchStore.createSession({ remoteSessionId: "s-batch" });
    const batchHost = document.body.appendChild(document.createElement("div"));
    const batchComposer = mountComposer({
      container: batchHost,
      store: batchStore,
      getSessionKey: () => skBatch,
      allowFiles: true,
      onSend() {},
    });
    batchComposer.sync(batchStore.composer.getSnapshot(skBatch), "idle");
    const readSpy = vi.spyOn(FileReader.prototype, "readAsDataURL");
    try {
      const f1 = new File([new Uint8Array(400)], "a.txt", {
        type: "text/plain",
      });
      const f2 = new File([new Uint8Array(400)], "b.txt", {
        type: "text/plain",
      });
      const fileInput =
        batchHost.querySelector<HTMLInputElement>('input[type="file"]')!;
      Object.defineProperty(fileInput, "files", {
        configurable: true,
        value: [f1, f2],
      });
      fileInput.dispatchEvent(new Event("change"));
      await new Promise((r) => setTimeout(r, 20));
      // Aggregate ~1,068 base64 chars > 900 frame budget: second file rejected before FileReader.readAsDataURL
      expect(readSpy.mock.calls.length).toBeLessThanOrEqual(1);
      expect(
        batchHost.querySelector('.aui-banner[data-tone="error"]')?.textContent,
      ).toBeTruthy();
    } finally {
      readSpy.mockRestore();
      batchComposer.destroy();
      batchStore.destroy();
      batchHost.remove();
    }

    composer.destroy();
    compHost.remove();

    // 4. #23 & #24: Empty failed/deliveryUncertain turns render with "Delivery uncertain" precedence in both ChatPanel and SessionCard, and Load More handles sync/async errors & user scroll
    const skTurn = store.createSession({ remoteSessionId: "s-empty-turn" });
    store.beginTurn({ sessionKey: skTurn, turnId: "t-uncertain" });
    store.settleTurn({
      sessionKey: skTurn,
      turnId: "t-uncertain",
      status: "failed",
      deliveryUncertain: true,
      diagnostic: "Socket closed after write",
    });
    store.selectSession(skTurn);

    let loadAttempt = 0;
    let resolveAsyncLoad!: () => void;
    const chatHost = document.body.appendChild(document.createElement("div"));
    const chatPanel = mountChatPanel({
      container: chatHost,
      store,
      onSend() {},
      onLoadMoreTurnOutput: () => {
        loadAttempt += 1;
        if (loadAttempt === 1) {
          throw new Error("Sync slice failure");
        }
        return new Promise<void>((r) => {
          resolveAsyncLoad = r;
        });
      },
    });
    chatPanel.flushNow();
    expect(chatHost.querySelector(".aui-turn__outcome")?.textContent).toContain(
      "Delivery uncertain",
    );
    expect(chatHost.querySelector(".aui-turn__outcome")?.textContent).toContain(
      "Socket closed after write",
    );

    // CardStore empty deliveryUncertain turn also renders "Delivery uncertain"
    const cStore = createCardStore({ sessionKey: "card-uncertain" });
    cStore.beginTurn({ sessionKey: "card-uncertain", turnId: "ct-1" });
    cStore.settleTurn({
      sessionKey: "card-uncertain",
      turnId: "ct-1",
      status: "failed",
      deliveryUncertain: true,
      diagnostic: "Transport dropped",
    });
    const cHost = document.body.appendChild(document.createElement("div"));
    const cView = mountSessionCard({
      container: cHost,
      store: cStore,
      sessionKey: "card-uncertain",
    });
    cView.flushNow();
    expect(cHost.querySelector(".aui-turn__outcome")?.textContent).toContain(
      "Delivery uncertain",
    );
    cView.destroy();
    cStore.setTruncatedTurnOutput!("card-uncertain", "ct-1", {
      turnId: "ct-1",
      loadedChars: 1,
      nextByteOffset: 1,
      totalBytes: 8,
    });
    const retry = deferredLoad();
    const retryView = mountSessionCard({
      container: cHost,
      store: cStore,
      sessionKey: "card-uncertain",
      onLoadMoreTurnOutput: vi
        .fn()
        .mockRejectedValueOnce(new Error("Retry load"))
        .mockReturnValueOnce(retry.promise),
    });
    retryView.flushNow();
    const retryButton = cHost.querySelector<HTMLButtonElement>(
      ".aui-turn__load-more",
    )!;
    retryButton.click();
    await Promise.resolve();
    expect(cHost.textContent).toContain("Retry load");
    retryButton.click();
    expect(cHost.textContent).not.toContain("Retry load");
    expect(retryButton.disabled).toBe(true);
    retry.resolve();
    await Promise.resolve();
    expect(retryButton.disabled).toBe(false);
    retryView.destroy();
    cStore.destroy();
    cHost.remove();

    // #24: Truncated turn Load More recovers from sync throw and skips scroll anchor restoration if user scrolled away
    store.beginTurn({
      sessionKey: skTurn,
      turnId: "t-trunc",
      userText: "Dump",
    });
    store.setTruncatedTurnOutput(skTurn, "t-trunc", {
      turnId: "t-trunc",
      loadedChars: 128,
      nextByteOffset: 128,
      totalBytes: 4096,
    });
    store.settleTurn({
      sessionKey: skTurn,
      turnId: "t-trunc",
      status: "completed",
    });
    chatPanel.flushNow();

    const loadMoreBtn = chatHost.querySelector<HTMLButtonElement>(
      "button.aui-turn__load-more",
    )!;
    loadMoreBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    const reopenedLoadBtn = chatHost.querySelector<HTMLButtonElement>(
      "button.aui-turn__load-more",
    )!;
    expect(reopenedLoadBtn.disabled).toBe(false);
    expect(
      chatHost.querySelector('.aui-turn .aui-banner[role="alert"]')
        ?.textContent,
    ).toContain("Sync slice failure");

    // Second click starts async load; user scrolls manually to scrollTop = 240 while pending -> completion must not snap scrollTop back
    const streamEl = chatHost.querySelector<HTMLElement>(".aui-stream")!;
    streamEl.scrollTop = 10;
    reopenedLoadBtn.click();
    expect(reopenedLoadBtn.disabled).toBe(true);
    expect(
      chatHost.querySelector('.aui-turn .aui-banner[role="alert"]'),
    ).toBeNull();
    streamEl.scrollTop = 240;
    streamEl.dispatchEvent(new Event("scroll"));
    resolveAsyncLoad();
    await Promise.resolve();
    await Promise.resolve();
    expect(streamEl.scrollTop).toBe(240);

    chatPanel.destroy();
    chatHost.remove();
    store.destroy();
  });

  it("auto-focuses a new chat interaction while focus is inside a host shadow root", () => {
    const store = createConversationStore();
    const key = store.createSession({ remoteSessionId: "s-shadow" });
    store.setConnectionState({ phase: "connected" });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: "open" });
    const container = document.createElement("div");
    shadow.appendChild(container);
    const panel = mountChatPanel({ container, store, onSend() {} });
    try {
      panel.flushNow();
      const composer = container.querySelector<HTMLTextAreaElement>(
        ".aui-composer__textarea",
      );
      expect(composer).not.toBeNull();
      composer!.focus();
      expect(shadow.activeElement).toBe(composer);

      store.beginTurn({ sessionKey: key, turnId: "t-shadow" });
      store.registerInteraction({
        sessionKey: key,
        interaction: {
          id: "int-shadow",
          sessionId: "s-shadow",
          turnId: "t-shadow",
          type: "user_input",
          title: "Choose a branch",
          questions: [{ id: "branch", question: "Branch" }],
        },
      });
      panel.flushNow();
      const interaction =
        container.querySelector<HTMLElement>(".aui-interaction");
      expect(interaction).not.toBeNull();
      expect(interaction!.contains(shadow.activeElement)).toBe(true);
    } finally {
      panel.destroy();
      host.remove();
      store.destroy();
    }
  });
});
