import { describe, expect, it, vi } from "vitest";
import {
  REDACTED_SECRET_PLACEHOLDER,
  createConversationStore,
  formatComposerReferenceToken,
} from "@pretty-aui/session";
import { mountChatPanel } from "../../packages/cli/registry/targets/web-dom/ui/chat-panel.js";
import type { ComposerPopupItem } from "../../packages/cli/registry/targets/web-dom/ui/composer.js";
import { createMarkdownDomView } from "../../packages/cli/registry/targets/web-dom/ui/code-block.js";
import {
  createInteractionCard,
  createSettledInteractionCard,
} from "../../packages/cli/registry/targets/web-dom/ui/interaction-card.js";
import { mountSessionPanel } from "../../packages/cli/registry/targets/web-dom/ui/session-panel.js";
import { createToolCard } from "../../packages/cli/registry/targets/web-dom/ui/tool-card.js";

describe("web-dom host extension slots, ProcessGroups, TrajectoryView & rich tool/takeover panels", () => {
  it("keeps a shadow-hosted composer popup open on internal pointer and focus changes", async () => {
    const store = createConversationStore();
    store.createSession({ remoteSessionId: "popup" });
    const host = document.body.appendChild(document.createElement("div"));
    const shadow = host.attachShadow({ mode: "open" });
    const container = shadow.appendChild(document.createElement("div"));
    const panel = mountSessionPanel({
      container,
      store,
      onSend() {},
      references: () => [{ id: "a", label: "@abc", insertText: "@abc " }],
    });
    try {
      panel.flushNow();
      const input = container.querySelector("textarea")!;
      input.focus();
      input.value = "@a";
      input.dispatchEvent(new Event("input"));
      const popup = container.querySelector<HTMLElement>(
        ".aui-composer__popup",
      )!;
      await vi.waitFor(() => expect(popup.hidden).toBe(false));
      const option = popup.querySelector("button")!;
      option.dispatchEvent(
        new MouseEvent("pointerdown", { composed: true, bubbles: true }),
      );
      option.focus();
      await Promise.resolve();
      expect(shadow.activeElement).toBe(option);
      expect(popup.hidden).toBe(false);
      document.body.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true }),
      );
      expect(popup.hidden).toBe(true);
    } finally {
      panel.destroy();
      store.destroy();
      host.remove();
    }
  });

  it("mounts host extension slots, groups model choices by provider, awaits async onSetConfigOption, and completes / slash & @ reference triggers", async () => {
    const store = createConversationStore();
    const sk = store.createSession({
      remoteSessionId: "s-slots",
      commands: [{ name: "review", description: "Review staged diff" }],
      configOptions: [
        {
          id: "model",
          name: "Model",
          type: "select",
          currentValue: "anthropic/claude-sonnet",
          options: [
            { id: "anthropic/claude-sonnet", name: "anthropic/claude-sonnet" },
            { id: "openai/gpt-5", name: "openai/gpt-5" },
          ],
        },
      ],
    });

    const headerLeading = document.createElement("span");
    headerLeading.dataset["slot"] = "header-leading";
    const headerTrailing = document.createElement("button");
    headerTrailing.type = "button";
    headerTrailing.dataset["slot"] = "header-trailing";
    const composerLeading = document.createElement("span");
    composerLeading.dataset["slot"] = "composer-leading";
    const composerTrailing = document.createElement("span");
    composerTrailing.dataset["slot"] = "composer-trailing";

    const persistedModels: string[] = [];
    const host = document.createElement("div");
    document.body.appendChild(host);

    const panel = mountSessionPanel({
      container: host,
      store,
      slots: {
        headerLeading,
        headerTrailing,
        composerLeading,
        composerTrailing,
      },
      slashCommands: async (q) =>
        "compact".includes(q.toLowerCase())
          ? [{ id: "sc-1", label: "/compact", insertText: "/compact " }]
          : [],
      references: (q) =>
        "design".includes(q.toLowerCase())
          ? [
              {
                id: "ref-1",
                label: "@DESIGN.md",
                insertText: "@DESIGN.md ",
                description: "Root design spec",
              },
            ]
          : [],
      onSend: () => {},
      onSetConfigOption: async (_sk, _id, val) => {
        await Promise.resolve();
        persistedModels.push(String(val));
      },
    });
    panel.flushNow();

    expect(host.querySelector('[data-slot="header-leading"]')).toBe(
      headerLeading,
    );
    expect(host.querySelector('[data-slot="header-trailing"]')).toBe(
      headerTrailing,
    );
    expect(host.querySelector('[data-slot="composer-leading"]')).toBe(
      composerLeading,
    );
    expect(host.querySelector('[data-slot="composer-trailing"]')).toBe(
      composerTrailing,
    );

    host
      .querySelector<HTMLButtonElement>(".aui-composer__model > button")!
      .click();
    host
      .querySelector<HTMLButtonElement>('button[data-field="model"]')!
      .click();
    expect(
      host.querySelectorAll('.aui-picker-choices [role="group"]'),
    ).toHaveLength(2);
    host
      .querySelector<HTMLButtonElement>('button[data-value="openai/gpt-5"]')!
      .click();
    await vi.waitFor(() => expect(persistedModels).toEqual(["openai/gpt-5"]));

    // @ reference autocomplete popup & Enter completion
    const textarea = host.querySelector<HTMLTextAreaElement>(
      ".aui-composer__textarea",
    )!;
    textarea.value = "Check @des";
    textarea.setSelectionRange(10, 10);
    textarea.dispatchEvent(new Event("input"));
    await vi.waitFor(() =>
      expect(
        host.querySelector<HTMLElement>(".aui-composer__popup")?.hidden,
      ).toBe(false),
    );
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(textarea.value).toBe("Check @DESIGN.md ");

    panel.destroy();
    host.remove();
    store.destroy();
  });

  it("settles interleaved steps independently and renders a single turn disclosure and closing reply action", () => {
    const store = createConversationStore();
    const sessionKey = store.createSession({ remoteSessionId: "steps" });
    const host = document.createElement("div");
    const panel = mountSessionPanel({ container: host, store, onSend() {} });
    const turnId = "t";
    const message = (
      role: "assistant" | "thought",
      delta: string,
      messageId: string,
    ) =>
      store.appendMessageDelta({ sessionKey, turnId, role, delta, messageId });
    store.beginTurn({
      sessionKey,
      turnId,
      userText: "Review",
      startedAt: 1000,
    });
    message("thought", "Check the project", "thought");
    message("assistant", "First I will inspect the files.", "first");
    store.upsertToolCall(sessionKey, {
      turnId,
      toolCallId: "tool",
      title: "very long command ".repeat(30),
      toolKind: "execute",
      status: "in_progress",
    });
    panel.flushNow();
    const groups = host.querySelectorAll<HTMLDetailsElement>(
      "details.aui-process-group",
    );
    expect(groups).toHaveLength(2);
    expect(
      groups[0]!.querySelector(".aui-shimmer")?.getAttribute("data-active"),
    ).toBe("false");
    expect(
      groups[1]!.querySelector(".aui-shimmer")?.getAttribute("data-active"),
    ).toBe("true");
    expect(groups[1]!.querySelector("summary")?.textContent).toContain(
      "Running",
    );
    expect(host.querySelector(".aui-turn__tail")).toBeNull();
    message("assistant", "The files are ready.", "last");
    store.settleTurn({
      sessionKey,
      turnId,
      status: "completed",
      completedAt: 62000,
    });
    panel.flushNow();
    const toggle = host.querySelector<HTMLButtonElement>(".aui-turn__process")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("1min 1s");
    expect([...groups].every((group) => group.hidden)).toBe(true);
    expect(host.querySelectorAll(".aui-turn__tail button")).toHaveLength(1);
    expect(host.querySelectorAll(".aui-msg--assistant footer")).toHaveLength(0);
    expect(
      Array.from(
        host.querySelectorAll<HTMLElement>(".aui-msg--assistant"),
        (el) => el.hidden,
      ),
    ).toEqual([false, false]);
    toggle.click();
    expect([...groups].every((group) => !group.hidden)).toBe(true);
    expect(groups[1]!.querySelector("summary")?.textContent).toBe(
      "Ran commands",
    );
    panel.setWorkDetailsMode("compact");
    expect(host.querySelector<HTMLElement>(".aui-msg--assistant")!.hidden).toBe(
      true,
    );
    panel.destroy();
    store.destroy();
  });

  it("folds settled work in standard mode, updates TurnNavigator, and toggles TrajectoryView with search & folding", () => {
    const store = createConversationStore();
    const sk = store.createSession({ remoteSessionId: "s-flow" });
    const host = document.createElement("div");
    document.body.appendChild(host);

    const panel = mountSessionPanel({
      container: host,
      store,
      defaultWorkDetailsMode: "standard",
      onSend: () => {},
    });

    // EmptyHero visible before turns
    panel.flushNow();
    expect(host.querySelector<HTMLElement>(".aui-empty-hero")?.hidden).toBe(
      false,
    );

    // Standard mode exposes the current activity through its disclosure.
    store.beginTurn({
      sessionKey: sk,
      turnId: "t1",
      userText: "Run architecture check",
      startedAt: 1000,
    });
    store.upsertToolCall(sk, {
      toolCallId: "c1",
      turnId: "t1",
      title: "Check design tokens",
      toolKind: "terminal",
      status: "in_progress",
      startedAt: 1050,
      presentation: { kind: "terminal", command: "pnpm check:design" },
    });
    panel.flushNow();

    const groupEl = host.querySelector<HTMLDetailsElement>(
      "details.aui-process-group",
    )!;
    expect(groupEl).not.toBeNull();
    expect(groupEl.open).toBe(false);
    expect(groupEl.hidden).toBe(false);

    // Settle tool + emit final assistant reply -> ProcessGroup auto-collapses (`on-next-message`)!
    store.upsertToolCall(sk, {
      toolCallId: "c1",
      turnId: "t1",
      status: "completed",
      completedAt: 2250,
      outputText: "\u001b[32m✓ All rails passed\u001b[0m",
    });
    store.appendMessageDelta({
      sessionKey: sk,
      turnId: "t1",
      role: "assistant",
      delta: "Design tokens verified.",
      timestampMs: 2300,
    });
    store.settleTurn({
      sessionKey: sk,
      turnId: "t1",
      status: "completed",
      completedAt: 2400,
    });
    panel.flushNow();
    expect(groupEl.open).toBe(false);
    expect(groupEl.hidden).toBe(true);
    expect(host.querySelector(".aui-turn__process")?.textContent).toBe(
      "Completed in 1s",
    );

    // Add Turn 2 -> TurnNavigator rail displays 2 turn ticks
    store.beginTurn({
      sessionKey: sk,
      turnId: "t2",
      userText: "Inspect subcalls",
      startedAt: 3000,
    });
    store.upsertToolCall(sk, {
      toolCallId: "c2",
      turnId: "t2",
      title: "Spawn researcher",
      toolKind: "agent",
      status: "completed",
      startedAt: 3100,
      completedAt: 3500,
    });
    store.upsertToolCall(sk, {
      toolCallId: "c2-sub",
      parentCallId: "c2",
      turnId: "t2",
      title: "Read DESIGN.md",
      toolKind: "read",
      status: "completed",
      startedAt: 3150,
      completedAt: 3300,
    });
    store.settleTurn({
      sessionKey: sk,
      turnId: "t2",
      status: "completed",
      completedAt: 3600,
    });
    panel.flushNow();

    expect(host.querySelectorAll(".aui-turn-rail__tick").length).toBe(2);

    expect(
      host.querySelector(".aui-turn-rail__tick")?.getAttribute("aria-label"),
    ).toMatch(/^Turn 1:/);

    // Switch to Verbose WorkDetailsMode -> expands groups
    panel.setWorkDetailsMode("verbose");
    expect(groupEl.open).toBe(true);

    // Switch to TrajectoryView -> renders timeline minimap + search + 3-level folding
    panel.setViewMode("trajectory");
    const traj = host.querySelector<HTMLElement>(".aui-trajectory")!;
    expect(traj.hidden).toBe(false);
    expect(
      traj.querySelector<HTMLElement>(".aui-trajectory__timeline")?.hidden,
    ).toBe(false);
    expect(traj.textContent).toContain("2 turns");
    expect(traj.textContent).toContain("1 subcalls");

    const disclosure = traj.querySelector<HTMLButtonElement>(
      'button[data-record-kind="turn"]',
    )!;
    expect(disclosure.ariaExpanded).toBe("true");
    disclosure.focus();
    disclosure.click();
    expect(disclosure.ariaExpanded).toBe("false");
    store.composer.setText(sk, "draft");
    panel.flushNow();
    expect(document.activeElement).toBe(disclosure);

    const searchInp = traj.querySelector<HTMLInputElement>(
      'input[type="search"]',
    )!;
    searchInp.value = "DESIGN.md";
    searchInp.dispatchEvent(new Event("input"));
    expect(traj.textContent).toContain("Read DESIGN.md");

    panel.destroy();
    host.remove();
    store.destroy();
  });

  it("renders complete ANSI output, recursive subCalls, PlanReview, paged QuestionComposer, and AbortSignal Markdown delegates", async () => {
    const twentyFiveLines = Array.from({ length: 25 }, (_, i) =>
      i === 0
        ? "\u001b[32mPASS\u001b[0m \u001b[38;2;255;120;0;44mTAG\u001b[0m"
        : `line ${i + 1}`,
    ).join("\n");

    const tc = createToolCard({
      defaultOpen: true,
      item: {
        kind: "tool",
        id: "tool-ansi",
        toolCallId: "call-ansi",
        title: "Run test suite",
        status: "completed",
        locations: [],
        outputMode: "replace",
        outputText: twentyFiveLines,
        copyText: twentyFiveLines,
        outputTruncated: false,
        outputLifetimeCapped: false,
        presentation: {
          kind: "terminal",
          command: "pnpm test",
          exitCode: 0,
        },
        supplementary: [],
        subCalls: [
          {
            kind: "tool",
            id: "tool-sub",
            toolCallId: "call-sub",
            parentCallId: "call-ansi",
            title: "Patch file",
            status: "completed",
            locations: ["src/a.ts"],
            outputMode: "replace",
            outputText: "",
            copyText: "const next = 2;",
            outputTruncated: false,
            outputLifetimeCapped: false,
            presentation: {
              kind: "diff",
              path: "src/a.ts",
              oldText: "const prev = 1;",
              newText: "const next = 2;",
              addedLines: 1,
              removedLines: 1,
            },
            supplementary: [],
            subCalls: [],
          },
        ],
      },
    });

    expect(
      tc.element.querySelector('[data-fg-slot="success"]')?.textContent,
    ).toBe("PASS");
    const rgbSpan = tc.element.querySelector<HTMLElement>(
      '[data-custom-rgb="true"]',
    )!;
    expect(rgbSpan.style.getPropertyValue("--aui-ansi-fg")).toBe(
      "rgb(255, 120, 0)",
    );
    const output = tc.element.querySelector('[aria-label="Command output"]')!;
    expect(output.textContent?.split("\n")).toEqual([
      "PASS TAG",
      ...Array.from({ length: 24 }, (_, index) => `line ${index + 2}`),
    ]);
    expect(
      tc.element.querySelector<HTMLButtonElement>(".aui-tool-block__more")!
        .hidden,
    ).toBe(true);
    expect(
      tc.element.querySelector(".aui-tool__subcalls")?.textContent,
    ).toContain("+1");

    // 2. PlanReviewPanel + paged QuestionComposer with (Recommended) & masked isSecret + settled Q&A redaction
    const planResolutions: unknown[] = [];
    const { element: planCard } = createInteractionCard({
      interaction: {
        id: "plan-1",
        sessionId: "s-1",
        type: "plan_review",
        title: "Review migration plan",
        planMarkdown: "## Step 1\n- Compile `DESIGN.md`",
      },
      onResolve: (r) => planResolutions.push(r),
    });
    expect(planCard.querySelector("h2")?.textContent).toBe("Step 1");
    planCard
      .querySelector<HTMLButtonElement>("button.aui-btn--primary")!
      .click();
    expect(planResolutions).toEqual([
      { type: "plan_review", decision: { action: "approve" } },
    ]);

    let pausedCount = 0;
    let heldCount = 0;
    const qResolutions: unknown[] = [];
    const { element: qCard, destroy: destroyQCard } = createInteractionCard({
      interaction: {
        id: "q-paged",
        sessionId: "s-1",
        type: "user_input",
        title: "Setup credentials",
        deadlineAtMs: Date.now() + 30_000,
        questions: [
          {
            id: "target",
            question: "Target runtime",
            options: [
              { label: "Web DOM (Recommended)", description: "Zero-dep DOM" },
              { label: "Native Rust" },
            ],
          },
          {
            id: "apiKey",
            question: "API Token",
            isSecret: true,
          },
        ],
      },
      onPauseTimer: () => {
        pausedCount += 1;
      },
      onHoldTimer: () => {
        heldCount += 1;
      },
      onResolve: (r) => qResolutions.push(r),
    });
    document.body.appendChild(qCard);

    // Recommended badge rendered cleanly without "(Recommended)" clutter in display label
    expect(qCard.textContent).toContain("Recommended");
    const secretInput = qCard.querySelector<HTMLInputElement>(
      'input[type="password"]',
    )!;
    expect(secretInput).not.toBeNull();

    // Navigate to page 2, focus secret input -> pauses timer, click Take time -> holds timer
    const nextBtn = Array.from(qCard.querySelectorAll("button")).find(
      (b) => b.textContent === "Next",
    )!;
    nextBtn.click();
    secretInput.focus();
    expect(pausedCount).toBeGreaterThan(0);
    const holdBtn = Array.from(qCard.querySelectorAll("button")).find(
      (b) => b.textContent === "Take time",
    )!;
    holdBtn.click();
    expect(heldCount).toBe(1);
    destroyQCard();

    const settledEl = createSettledInteractionCard({
      record: {
        id: "set-1",
        interactionId: "q-paged",
        interactionType: "user_input",
        title: "Setup credentials",
        outcome: "submitted",
        cancelled: false,
        questionAnswers: [
          {
            questionId: "apiKey",
            question: "API Token",
            redacted: true,
          },
        ],
      },
    });
    expect(settledEl.textContent).toContain(REDACTED_SECRET_PLACEHOLDER);

    // 3. MarkdownRenderDelegates with AbortSignal cancellation on reset()
    const mdHost = document.createElement("div");
    let capturedSignal: AbortSignal | null = null;
    const mdView = createMarkdownDomView({
      container: mdHost,
      delegates: {
        renderMath: (tex, _display, { doc, signal }) => {
          capturedSignal = signal;
          const el = doc.createElement("em");
          el.textContent = `rendered:${tex}`;
          return el;
        },
      },
    });
    mdView.updateText("Formula $x^2 + 1$!", true, 1);
    expect(mdHost.querySelector("[data-tex='x^2 + 1']")?.textContent).toBe(
      "rendered:x^2 + 1",
    );
    expect((capturedSignal as AbortSignal | null)?.aborted).toBe(false);
    mdView.reset();
    expect((capturedSignal as AbortSignal | null)?.aborted).toBe(true);
    mdView.destroy();
  });

  it("shares default detailed policy across mountChatPanel and mountSessionPanel, auto-opens streaming thoughts, and enforces trustworthy turn folding & Copy", async () => {
    const store = createConversationStore();
    const sk = store.createSession({ remoteSessionId: "s-shared-folding" });
    const host = document.body.appendChild(document.createElement("div"));
    const prevLang = document.documentElement.lang;
    document.documentElement.lang = "zh-CN";
    const copiedTexts: string[] = [];
    const origClipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copiedTexts.push(text);
        },
      },
    });

    try {
      // Mount directly via mountChatPanel (psycheval path) with no workDetails override
      const chat = mountChatPanel({
        container: host,
        store,
        onSend: () => {},
      });

      // Turn 1: streaming thought stays collapsed by default (DSH ReasoningRow contract) with active shimmer
      // and latestCompletedParagraphFirstLine preview; clicking opens and flushes deferred Markdown body;
      // pre-tool transitional reply -> failed tool -> max_tokens stopReason MUST stay open with visible outcome & zero TurnTail Copy!
      store.beginTurn({
        sessionKey: sk,
        turnId: "t-limit",
        userText: "检查配置",
        startedAt: 1000,
      });
      store.upsertMessageSegment({
        sessionKey: sk,
        turnId: "t-limit",
        segmentId: "th-1",
        role: "thought",
        mode: "append",
        text: "**先定位配置文件**",
        streaming: true,
      });
      chat.refreshPresentation(true);
      const streamingThought = host.querySelector<HTMLDetailsElement>(
        "details.aui-msg--thought",
      )!;
      expect(streamingThought.open).toBe(false);
      expect(streamingThought.dataset["running"]).toBe("true");
      expect(streamingThought.dataset["preview"]).toBe("false");
      expect(
        streamingThought
          .querySelector(".aui-shimmer")
          ?.getAttribute("data-active"),
      ).toBe("true");
      // Deferred Markdown body is not parsed while collapsed
      expect(
        streamingThought.querySelector(".aui-md--compact")?.textContent,
      ).toBe("");

      // Once paragraph's first line finishes with \n, preview updates & strips **
      store.upsertMessageSegment({
        sessionKey: sk,
        turnId: "t-limit",
        segmentId: "th-1",
        role: "thought",
        mode: "append",
        text: "\n读取目录",
        streaming: true,
      });
      chat.refreshPresentation(true);
      expect(streamingThought.open).toBe(false);
      expect(streamingThought.dataset["preview"]).toBe("true");
      expect(
        streamingThought.querySelector(".aui-reasoning__preview")?.textContent,
      ).toBe("先定位配置文件");
      expect(
        streamingThought.querySelector(
          ".aui-reasoning__sep[data-shimmer-decoration]",
        ),
      ).not.toBeNull();

      // Finish thought segment -> remains collapsed by default without shimmer, with settled first-line preview
      store.upsertMessageSegment({
        sessionKey: sk,
        turnId: "t-limit",
        segmentId: "th-1",
        role: "thought",
        mode: "replace",
        text: "**先定位配置文件**\n读取目录",
        streaming: false,
      });
      store.upsertMessageSegment({
        sessionKey: sk,
        turnId: "t-limit",
        segmentId: "pre-1",
        role: "assistant",
        mode: "replace",
        text: "我去检查配置文件。",
        streaming: false,
      });
      store.upsertToolCall(sk, {
        turnId: "t-limit",
        toolCallId: "tc-fail",
        title: "Read missing.json",
        toolKind: "read",
        status: "failed",
        outputText: "ENOENT",
      });
      chat.refreshPresentation(true);
      expect(streamingThought.open).toBe(false);
      expect(
        streamingThought
          .querySelector(".aui-shimmer")
          ?.getAttribute("data-active"),
      ).toBe("false");
      // Explicit reader expansion flushes the deferred Markdown body
      streamingThought.open = true;
      streamingThought.dispatchEvent(new Event("toggle"));
      expect(
        streamingThought.querySelector(".aui-md--compact")?.textContent,
      ).toContain("读取目录");
      streamingThought.open = false;
      streamingThought.dispatchEvent(new Event("toggle"));

      store.settleTurn({
        sessionKey: sk,
        turnId: "t-limit",
        status: "completed",
        stopReason: "max_tokens",
        completedAt: 5000,
      });
      chat.refreshPresentation(true);

      const turn1El = host.querySelector<HTMLElement>(
        '[data-turn-id="t-limit"]',
      )!;
      expect(turn1El.querySelector(".aui-turn__process")).toBeNull();
      expect(
        turn1El.querySelector<HTMLElement>(".aui-turn__outcome")?.hidden,
      ).toBe(false);
      expect(
        turn1El.querySelector(".aui-turn__outcome")?.textContent,
      ).toContain("max_tokens");
      expect(turn1El.querySelectorAll(".aui-turn__tail button")).toHaveLength(
        0,
      );

      // Turn 2: transitional reply -> failed tool -> retry tool succeeds -> final closing reply -> normal completion
      // Whole turn folds right below user message (even with intermediate tool error!) and Copy copies ONLY final reply!
      store.beginTurn({
        sessionKey: sk,
        turnId: "t-ok",
        userText: "重试并总结",
        startedAt: 10_000,
      });
      store.upsertMessageSegment({
        sessionKey: sk,
        turnId: "t-ok",
        segmentId: "pre-2",
        role: "assistant",
        mode: "replace",
        text: "我去检查重试。",
        streaming: false,
      });
      store.upsertToolCall(sk, {
        turnId: "t-ok",
        toolCallId: "tc-err",
        title: "Try path A",
        toolKind: "read",
        status: "failed",
      });
      store.upsertToolCall(sk, {
        turnId: "t-ok",
        toolCallId: "tc-ok",
        title: "Try path B",
        toolKind: "read",
        status: "completed",
      });
      store.upsertMessageSegment({
        sessionKey: sk,
        turnId: "t-ok",
        segmentId: "final-2",
        role: "assistant",
        mode: "replace",
        text: "全部检查通过。",
        streaming: false,
        isClosing: true,
      });
      store.settleTurn({
        sessionKey: sk,
        turnId: "t-ok",
        status: "completed",
        stopReason: "completed",
        completedAt: 52_000,
        closingSegmentId: "final-2",
      });
      chat.refreshPresentation(true);

      const turn2El = host.querySelector<HTMLElement>('[data-turn-id="t-ok"]')!;
      const processBtn =
        turn2El.querySelector<HTMLButtonElement>(".aui-turn__process")!;
      expect(processBtn).not.toBeNull();
      expect(processBtn.hidden).toBe(false);
      expect(processBtn.getAttribute("aria-expanded")).toBe("false");
      expect(processBtn.textContent).toBe("已完成，用时 42 秒");
      // Placed immediately after the user message bubble
      expect(
        processBtn.previousElementSibling?.classList.contains("aui-msg--user"),
      ).toBe(true);
      expect(
        Array.from(
          turn2El.querySelectorAll<HTMLElement>("details.aui-process-group"),
        ).every((g) => g.hidden),
      ).toBe(true);

      const copyBtn = turn2El.querySelector<HTMLButtonElement>(
        ".aui-turn__tail button",
      )!;
      copyBtn.click();
      await vi.waitFor(() => expect(copiedTexts).toEqual(["全部检查通过。"]));

      // Turn 3: unmeasured imported turn (no startedAt/completedAt) -> folds honestly without fake 1ms duration
      store.beginTurn({
        sessionKey: sk,
        turnId: "t-imported",
        userText: "导入历史",
      });
      store.upsertToolCall(sk, {
        turnId: "t-imported",
        toolCallId: "tc-imp",
        title: "Imported tool",
        toolKind: "read",
        status: "completed",
      });
      store.upsertMessageSegment({
        sessionKey: sk,
        turnId: "t-imported",
        segmentId: "imp-ans",
        role: "assistant",
        mode: "replace",
        text: "导入回复",
        streaming: false,
      });
      store.settleTurn({
        sessionKey: sk,
        turnId: "t-imported",
        status: "completed",
      });
      chat.refreshPresentation(true);
      const impProcessBtn = host.querySelector<HTMLButtonElement>(
        '[data-turn-id="t-imported"] .aui-turn__process',
      )!;
      expect(impProcessBtn.textContent).toBe("执行过程");

      chat.destroy();
    } finally {
      document.documentElement.lang = prevLang;
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: origClipboard,
      });
      host.remove();
      store.destroy();
    }
  });

  it("fences async / and @ composer popups to TriggerQueryContext, separates Tab vs Enter on actions, deduplicates slash priority, drills down @dir/, and guards IME", async () => {
    const store = createConversationStore();
    const sessionA = store.createSession({
      remoteSessionId: "s-a",
      commands: [{ name: "review", description: "Native review command" }],
    });
    const sessionB = store.createSession({ remoteSessionId: "s-b" });
    store.composer.setText(sessionB, "keep");
    store.beginTurn({
      sessionKey: sessionA,
      turnId: "turn-live-1",
      userText: "Working",
      startedAt: 1000,
    });

    let deferredRefResolve:
      | ((
          items: Array<{ id: string; label: string; insertText: string }>,
        ) => void)
      | undefined;
    const interruptedTurns: string[] = [];
    const refQueries: string[] = [];

    store.selectSession(sessionA);
    const host = document.body.appendChild(document.createElement("div"));
    const panel = mountSessionPanel({
      container: host,
      store,
      slashCommands: async (
        _q,
        meta,
      ): Promise<readonly ComposerPopupItem[]> => [
        // Attempted skill shadowing of reserved /interrupt action + duplicate /review skill
        {
          id: "act:interrupt",
          label: "/interrupt",
          insertText: "/interrupt",
          kind: "action",
          section: "Actions",
          icon: "command",
          description: "Stop current turn",
          onSelect: () => {
            if (meta.activeTurnId) interruptedTurns.push(meta.activeTurnId);
          },
        },
        {
          id: "skill:interrupt",
          label: "/interrupt",
          insertText: "/interrupt",
          kind: "insert",
          section: "Skills",
          icon: "skill",
          description: "Skill named interrupt",
        },
        {
          id: "skill:review",
          label: "/review",
          insertText: "/review",
          kind: "insert",
          section: "Skills",
          icon: "skill",
          description: "Workspace review skill",
        },
      ],
      references: (q) => {
        refQueries.push(q);
        if (q === "a") {
          return new Promise((resolve) => {
            deferredRefResolve = resolve;
          });
        }
        if (q === "my") {
          return [
            {
              id: "dir:my dir",
              label: "@my dir/",
              insertText: formatComposerReferenceToken("my dir", {
                drilldown: true,
              }),
              kind: "drilldown",
              icon: "folder",
            },
          ];
        }
        if (q === "my dir/") {
          return [
            {
              id: "file:my dir/notes.md",
              label: "@my dir/notes.md",
              insertText: formatComposerReferenceToken("my dir/notes.md"),
              kind: "insert",
              icon: "file",
              truncatedHint: "Showing first 20,000 files",
            },
          ];
        }
        return [];
      },
      onSend: () => {},
    });
    panel.flushNow();

    const textarea = host.querySelector<HTMLTextAreaElement>(
      ".aui-composer__textarea",
    )!;
    const popup = host.querySelector<HTMLElement>(".aui-composer__popup")!;

    // 1. Cross-session async race fence: trigger @a in Session A, switch to Session B ("keep"), then resolve @a
    textarea.value = "@a";
    textarea.setSelectionRange(2, 2);
    textarea.dispatchEvent(new Event("input"));
    store.selectSession(sessionB);
    panel.flushNow();
    expect(textarea.value).toBe("keep");
    if (deferredRefResolve) {
      deferredRefResolve([
        { id: "late", label: "@alpha.ts", insertText: "@alpha.ts" },
      ]);
    }
    await Promise.resolve();
    await Promise.resolve();
    expect(popup.hidden).toBe(true);
    expect(textarea.value).toBe("keep");

    // Switch back to Session A
    store.selectSession(sessionA);
    panel.flushNow();

    // 2. IME composition guard: typing @my during IME does not open popup until compositionend
    textarea.dispatchEvent(new Event("compositionstart"));
    textarea.value = "@my";
    textarea.setSelectionRange(3, 3);
    textarea.dispatchEvent(new Event("input"));
    await Promise.resolve();
    expect(popup.hidden).toBe(true);
    textarea.dispatchEvent(new Event("compositionend"));
    await vi.waitFor(() => expect(popup.hidden).toBe(false));

    // 3. @ directory drilldown without trailing space -> immediately queries "my dir/" and shows truncation hint
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
    );
    expect(textarea.value).toBe('@"my dir/');
    await vi.waitFor(() => expect(refQueries).toContain("my dir/"));
    await vi.waitFor(() => expect(popup.hidden).toBe(false));
    expect(popup.querySelector(".aui-composer__popup-hint")?.textContent).toBe(
      "Showing first 20,000 files",
    );
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(textarea.value).toBe('@"my dir/notes.md" ');

    // 4. Slash priority merge + Tab vs Enter on action:
    // Type "draft /" -> order is [Action /interrupt, Native /review, Skill /interrupt, Skill /review]
    textarea.value = "draft /";
    textarea.setSelectionRange(7, 7);
    textarea.dispatchEvent(new Event("input"));
    await vi.waitFor(() => expect(popup.hidden).toBe(false));
    const itemLabels = Array.from(
      popup.querySelectorAll(
        ".aui-composer__popup-item .aui-composer__popup-label",
      ),
      (el) => el.textContent,
    );
    expect(itemLabels).toEqual([
      "/interrupt",
      "/review",
      "/interrupt",
      "/review",
    ]);

    // Tab on /interrupt (kind: "action") ONLY completes text, does NOT execute side effect!
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
    );
    expect(interruptedTurns).toEqual([]);
    expect(textarea.value).toBe("draft /interrupt ");

    // Re-trigger /int and press Enter -> executes action with query-time activeTurnId and strips only "/int", keeping "draft "!
    textarea.value = "draft /int";
    textarea.setSelectionRange(10, 10);
    textarea.dispatchEvent(new Event("input"));
    await vi.waitFor(() => expect(popup.hidden).toBe(false));
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await vi.waitFor(() => expect(interruptedTurns).toEqual(["turn-live-1"]));
    expect(textarea.value).toBe("draft ");

    panel.destroy();
    host.remove();
    store.destroy();
  });

  it("does not steal focus from a sibling pane composer when an interaction arrives", () => {
    const primaryHost = document.createElement("div");
    const companionHost = document.createElement("div");
    document.body.append(primaryHost, companionHost);

    const primaryStore = createConversationStore();
    const companionStore = createConversationStore();
    primaryStore.createSession({ remoteSessionId: "primary" });
    const companionKey = companionStore.createSession({
      remoteSessionId: "companion",
    });

    const primaryPanel = mountSessionPanel({
      container: primaryHost,
      store: primaryStore,
      onSend: () => {},
    });
    const companionPanel = mountSessionPanel({
      container: companionHost,
      store: companionStore,
      onSend: () => {},
    });
    primaryPanel.flushNow();
    companionPanel.flushNow();

    const primaryTextarea =
      primaryHost.querySelector<HTMLTextAreaElement>("textarea")!;
    primaryTextarea.focus();
    expect(document.activeElement).toBe(primaryTextarea);

    companionStore.beginTurn({
      sessionKey: companionKey,
      turnId: "t-comp",
      userText: "Check file",
    });
    companionStore.registerInteraction({
      sessionKey: companionKey,
      interaction: {
        id: "perm-1",
        sessionId: "companion",
        turnId: "t-comp",
        type: "permission",
        title: "Allow write",
        options: [{ id: "allow", name: "Allow", kind: "allow_once" }],
      },
    });
    companionPanel.flushNow();

    // Primary composer retains focus while user is typing in primary pane!
    expect(document.activeElement).toBe(primaryTextarea);

    primaryPanel.destroy();
    companionPanel.destroy();
    primaryHost.remove();
    companionHost.remove();
    primaryStore.destroy();
    companionStore.destroy();
  });
});
