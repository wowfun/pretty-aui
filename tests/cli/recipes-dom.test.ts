import { describe, expect, it, vi } from "vitest";
import {
  createConversationStore,
  type InteractionResolution,
} from "@pretty-aui/session";
import { mountChoiceGrid } from "../../packages/cli/registry/src/ui/choice-grid.js";
import { createMarkdownDomView } from "../../packages/cli/registry/src/ui/code-block.js";
import { mountComposer } from "../../packages/cli/registry/src/ui/composer.js";
import { createDialog } from "../../packages/cli/registry/src/ui/dialog.js";
import { createInteractionCard } from "../../packages/cli/registry/src/ui/interaction-card.js";
import { createMenu } from "../../packages/cli/registry/src/ui/menu.js";
import { createPopover } from "../../packages/cli/registry/src/ui/popover.js";
import { mountSessionCard } from "../../packages/cli/registry/src/ui/session-card.js";
import { mountSessionPanel } from "../../packages/cli/registry/src/ui/session-panel.js";
import { createToolCard } from "../../packages/cli/registry/src/ui/tool-card.js";

describe("Canonical UI recipes DOM behavior, accessibility & teardown invariants", () => {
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
      onSetConfigOption: (sk, id, val) => configChanges.push([sk, id, val]),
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
    const card = createInteractionCard({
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
    card.remove();

    // 2. Composer rejects oversized 9 MiB image before calling file.arrayBuffer()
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

    let arrayBufferCalled = false;
    const hugeFile = {
      name: "huge.png",
      type: "image/png",
      size: 9_000_000,
      arrayBuffer: async () => {
        arrayBufferCalled = true;
        return new ArrayBuffer(0);
      },
    } as unknown as File;
    const fileInp =
      compHost.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(fileInp, "files", {
      value: [hugeFile],
      configurable: true,
    });
    fileInp.dispatchEvent(new Event("change"));
    expect(arrayBufferCalled).toBe(false);
    const errBanner = compHost.querySelector<HTMLElement>(
      '.aui-banner[data-tone="error"]',
    )!;
    expect(errBanner.hidden).toBe(false);
    comp.destroy();
    store.destroy();

    // 3. ToolCard blocks javascript: links, renders deletion-only diffs, and renders location blocks
    const tc = createToolCard({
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
  });
});
