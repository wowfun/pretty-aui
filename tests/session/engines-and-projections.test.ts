import { describe, expect, it, vi } from "vitest";
import {
  MAX_QUEUED_PROMPTS,
  MAX_TOOL_DEPTH,
  SessionError,
  applyComposerTriggerReplacement,
  classifyToolCategory,
  clampTrajectoryBrush,
  createAnsiTerminalBuffer,
  createCardStore,
  createConversationStore,
  createMutableToolRecord,
  createProcessProjectionCache,
  createStreamingMarkdownBuffer,
  filterTrajectoryRecords,
  formatComposerReferenceToken,
  groupSessionConfigModels,
  normalizeToolStatus,
  panTrajectoryBrush,
  parseAnsiText,
  parseImageHeaderDimensions,
  parseRecommendedLabel,
  projectSessionTrajectory,
  projectSessionTurns,
  scanComposerTrigger,
  searchTrajectoryRecords,
  stripAnsi,
  tokenizeInlineMarkdown,
  validateImageAttachment,
  zoomTrajectoryBrush,
} from "@pretty-aui/session";

function makePngHeader(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(24);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  buf.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
  const view = new DataView(buf.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return buf;
}

it("groups model catalogs by explicit group or matching provider prefix without aliasing multi-vendor aggregators", () => {
  const grouped = groupSessionConfigModels(
    Array.from({ length: 13 }, (_, i) => ({
      id: `${i % 2 === 0 ? "anthropic" : "openai"}/model-${i}`,
      name: `anthropic/model-${i}`,
    })),
  );
  expect(grouped.searchable).toBe(true);
  expect(grouped.groups.map((g) => g.provider)).toEqual([
    "anthropic",
    "openai",
  ]);

  const qualified = groupSessionConfigModels([
    { id: "opencode/hy4", name: "OpenCode / Hy4 flash Free" },
    { id: "opencode/vendor/model", name: "OpenCode / Vendor/Model" },
    { id: "opencode/custom", name: "Other/Model" },
  ]).groups[0]!;
  expect(qualified.items.map((choice) => choice.shortName)).toEqual([
    "Hy4 flash Free",
    "Vendor/Model",
    "Other/Model",
  ]);
  expect(qualified.items[0]?.id).toBe("opencode/hy4");

  // Provider display names that differ from slug IDs, explicit groups, JSON tuple IDs, and flat provider-prefixed names
  const providerStripped = groupSessionConfigModels([
    {
      id: "opencode/muse-ember-1.1-free",
      name: "OpenCode API / Muse Ember 1.1 Free",
    },
    { id: "opencode/big-pickle", name: "OpenCode API / Big Pickle" },
    { id: "github-copilot/gpt-4o", name: "GitHub Copilot: GPT-4o" },
    {
      id: '["opencode-go","longcat-2.5"]',
      name: "LongCat-2.5",
      group: "opencode-go",
    },
    {
      id: '["opencode-go","mimo-v2.6"]',
      name: '["opencode-go","mimo-v2.6"]',
    },
    { id: "deepseek-reasoner", name: "DeepSeek / DeepSeek Reasoner" },
    { id: "openrouter/a", name: "OpenAI / Model A" },
    { id: "openrouter/b", name: "Anthropic / Model B" },
  ]);
  expect(providerStripped.groups.map((g) => g.provider)).toEqual([
    "OpenCode API",
    "github-copilot",
    "opencode-go",
    "DeepSeek",
    "openrouter",
  ]);
  expect(
    providerStripped.groups.map((g) => g.items.map((item) => item.shortName)),
  ).toEqual([
    ["Muse Ember 1.1 Free", "Big Pickle"],
    ["GPT-4o"],
    ["LongCat-2.5", "mimo-v2.6"],
    ["DeepSeek Reasoner"],
    ["OpenAI / Model A", "Anthropic / Model B"],
  ]);
  const single = groupSessionConfigModels([
    { id: "opencode/free", name: "OpenCode API / Free" },
    { id: "local/free", name: "Local AI / Free", group: "Local" },
    { id: "proxy/free", name: "Unrelated API / Free" },
    { id: "provider/a", name: "Provider API / A" },
    { id: "provider/b", name: "Other/Model" },
    { id: "vendor/free", name: "Vendor API / Free", group: "Vendor API" },
  ]);
  expect(
    single.groups.map(({ provider, items }) => [provider, items[0]?.shortName]),
  ).toEqual([
    ["OpenCode API", "Free"],
    ["Local", "Local AI / Free"],
    ["proxy", "Unrelated API / Free"],
    ["provider", "Provider API / A"],
    ["Vendor API", "Free"],
  ]);

  const labeled = groupSessionConfigModels([
    { id: "vendor/x", name: "Text / Vision" },
    { id: "proxy/a", name: "OpenAI / GPT", group: "Hosted" },
    { id: "proxy/b", name: "Hosted / Model B", group: "Hosted" },
  ]);
  expect(
    labeled.groups.map((group) => [
      group.provider,
      ...group.items.map((item) => item.shortName),
    ]),
  ).toEqual([
    ["vendor", "Text / Vision"],
    ["Hosted", "OpenAI / GPT", "Model B"],
  ]);
});

describe("@pretty-aui/session ANSI terminal line replay & incremental stream buffer", () => {
  it("consumes long OSC hyperlinks split inside the URL or the string terminator", () => {
    const buffer = createAnsiTerminalBuffer();
    buffer.append("see \u001b]8;;https://example.test/" + "x".repeat(250));
    buffer.append("end\u001b");
    buffer.append("\\link\u001b]8;;\u0007 done");
    expect(buffer.snapshot().lines[0]?.spans).toEqual([
      { text: "see link done" },
    ]);
  });

  it("replays \\r, \\b, EL (0K/1K/2K), 8-col tabs, wide CJK/emoji vs 1-col ✓, split CSI chunks, and semantic 16-color slots", () => {
    const buf = createAnsiTerminalBuffer({ maxLines: 4 });

    // Split CSI across chunk boundaries + basic 16 foreground slot vs explicit background RGB
    buf.append("\u001b[32m✓ 测");
    buf.append("试\u001b[0m\tOK\n");

    // Carriage return progress bar overwrite + EL 0K
    buf.append("Downloading 10%...");
    buf.append("\rDownloading 100%\u001b[0K\n");

    // Backspace over 2-col CJK glyph + background color pair (must use literal RGB, not semantic slot)
    buf.append("AB中\u0008!\n");
    buf.append("\u001b[38;2;255;128;0;44mTAG\u001b[0m");

    const snap = buf.snapshot();
    expect(snap.lines).toHaveLength(4);

    // Line 1: semantic slot "success" on foreground-only green, single-col ✓ + wide CJK + tab expansion
    expect(snap.lines[0]?.spans[0]).toEqual({
      text: "✓ 测试",
      fgSlot: "success",
    });
    expect(snap.lines[0]?.spans[1]?.text).toBe("  OK");

    // Line 2: \r + \x1b[0K cleanly erased trailing "..."
    expect(snap.lines[1]?.spans.map((s) => s.text).join("")).toBe(
      "Downloading 100%",
    );

    // Line 3: backspace over 2-column '中' overwrites from column 2
    expect(snap.lines[2]?.spans.map((s) => s.text).join("")).toBe("AB! ");

    // Line 4: custom background preserves literal RGB pairs
    expect(snap.lines[3]?.spans[0]).toEqual({
      text: "TAG",
      fgColor: "rgb(255, 128, 0)",
      bgColor: "rgb(37, 99, 235)",
    });

    // Bounded line ring drops oldest committed line on overflow
    buf.append("\nOverflow line\n");
    const afterDrop = buf.snapshot();
    expect(afterDrop.lines.length).toBeLessThanOrEqual(4);
    expect(afterDrop.droppedLines).toBeGreaterThan(0);

    expect(stripAnsi("\u001b[31mError\u001b[0m\rFixed\u001b[K")).toBe("Fixed");
    expect(parseAnsiText("A\u001b[1K\rB")[0]?.spans[0]?.text).toBe("B");
  });
});

describe("@pretty-aui/session structural process grouping, memoized snapshots & unified call trees", () => {
  it("applies the shared tool tree and interaction contract to a keyed polling card", () => {
    const card = createCardStore({ sessionKey: "card", maxItems: 4 });
    card.beginTurn({ sessionKey: "card", turnId: "one", userText: "start" });
    card.upsertToolCall("card", {
      toolCallId: "child",
      parentCallId: "parent",
      title: "Child",
    });
    card.upsertToolCall("card", { toolCallId: "parent", title: "Parent" });
    expect(card.getSessionSnapshot("one").items).toMatchObject([
      { kind: "message" },
      { kind: "tool", subCalls: [{ toolCallId: "child" }] },
    ]);
    expect(() =>
      card.respondInteraction({
        sessionKey: "card",
        interactionId: "missing",
        resolution: { type: "user_input", answers: {} },
      }),
    ).toThrow(expect.objectContaining({ code: "STALE_INTERACTION" }));
    card.destroy();
  });

  it("keeps anonymous replies on either side of a thought in chronological order", () => {
    const store = createConversationStore();
    const sessionKey = store.createSession({ remoteSessionId: "interleaved" });
    store.beginTurn({ sessionKey, turnId: "one" });
    store.appendMessageDelta({
      sessionKey,
      role: "assistant",
      delta: "Checking.",
    });
    store.appendMessageDelta({
      sessionKey,
      role: "thought",
      delta: "Reviewing",
    });
    store.appendMessageDelta({
      sessionKey,
      role: "thought",
      delta: " results.",
    });
    store.appendMessageDelta({ sessionKey, role: "assistant", delta: "Ready" });
    store.appendMessageDelta({ sessionKey, role: "assistant", delta: "." });
    expect(store.getSessionSnapshot(sessionKey)?.items).toMatchObject([
      { role: "assistant", text: "Checking." },
      { role: "thought", text: "Reviewing results." },
      { role: "assistant", text: "Ready." },
    ]);
  });

  it("memoizes untouched TranscriptItem snapshots in O(1), parents child-before-parent subcalls, clamps cycles/depth, and evicts turns atomically", () => {
    const store = createConversationStore({ maxItemsPerSession: 6 });
    const sk = store.createSession({ remoteSessionId: "s_1" });

    // Turn 1: 3 items (1 user + 1 root tool + 1 subcall = 3 retained items)
    const t1 = store.beginTurn({
      sessionKey: sk,
      turnId: "t1",
      userText: "First turn",
      startedAt: 1_000,
    });
    expect(t1.turnId).toBe("t1");

    // Child arrives BEFORE parent!
    store.upsertToolCall(sk, {
      toolCallId: "child_1",
      parentCallId: "parent_1",
      turnId: "t1",
      title: "Read a.ts",
      toolKind: "read",
      status: "completed",
      startedAt: 1_050,
      completedAt: 1_100,
      presentation: { kind: "read", path: "src/a.ts" },
    });
    // Now parent arrives and adopts provisional child
    store.upsertToolCall(sk, {
      toolCallId: "parent_1",
      turnId: "t1",
      title: "Research subagent",
      toolKind: "subagent",
      status: "completed",
      startedAt: 1_020,
      completedAt: 1_150,
    });
    store.settleTurn({
      sessionKey: sk,
      turnId: "t1",
      status: "completed",
      completedAt: 1_200,
    });

    const snap1 = store.getSessionSnapshot(sk)!;
    // child_1 was adopted under parent_1, not duplicated at top level!
    expect(snap1.items).toHaveLength(2);
    const parentTool = snap1.items[1];
    expect(parentTool?.kind).toBe("tool");
    if (parentTool?.kind === "tool") {
      expect(parentTool.subCalls).toHaveLength(1);
      expect(parentTool.subCalls[0]?.toolCallId).toBe("child_1");
    }

    // Streaming delta in Turn 2 reuses exact object reference for untouched Turn 1 items!
    store.beginTurn({ sessionKey: sk, turnId: "t2", userText: "Second turn" });
    const midSnapA = store.getSessionSnapshot(sk)!;
    store.appendMessageDelta({
      sessionKey: sk,
      role: "assistant",
      delta: "Hello ",
      turnId: "t2",
    });
    const midSnapB = store.getSessionSnapshot(sk)!;
    expect(midSnapB.items[0]).toBe(midSnapA.items[0]);
    expect(midSnapB.items[1]).toBe(midSnapA.items[1]);

    // Pushing Turn 2 over `maxItemsPerSession = 6` evicts Turn 1 atomically (all 3 items of t1 at once!)
    store.upsertToolCall(sk, {
      toolCallId: "t2_c1",
      turnId: "t2",
      title: "Edit 1",
    });
    store.upsertToolCall(sk, {
      toolCallId: "t2_c2",
      parentCallId: "t2_c1",
      turnId: "t2",
      title: "Sub edit",
    });
    const afterEvict = store.getSessionSnapshot(sk)!;
    expect(afterEvict.items[0]?.kind).toBe("gap");
    if (afterEvict.items[0]?.kind === "gap") {
      expect(afterEvict.items[0].omittedItems).toBe(3);
    }
    expect(
      afterEvict.items.some((it) => it.kind !== "gap" && it.turnId === "t1"),
    ).toBe(false);

    // Depth clamp beyond MAX_TOOL_DEPTH (8) falls back safely to root without throwing or looping
    const deepStore = createConversationStore();
    const dsk = deepStore.createSession({ remoteSessionId: "deep" });
    deepStore.beginTurn({ sessionKey: dsk, turnId: "td" });
    for (let d = 0; d <= MAX_TOOL_DEPTH + 2; d += 1) {
      deepStore.upsertToolCall(dsk, {
        toolCallId: `d_${d}`,
        ...(d > 0 ? { parentCallId: `d_${d - 1}` } : {}),
        title: `Level ${d}`,
      });
    }
    const deepSnap = deepStore.getSessionSnapshot(dsk)!;
    // Root d_0 holds depths 1..8, and d_9 clamps safely to top level (with d_10 attached under d_9)
    expect(deepSnap.items.length).toBe(2);
    if (deepSnap.items[1]?.kind === "tool") {
      expect(deepSnap.items[1].toolCallId).toBe("d_9");
      expect(deepSnap.items[1].subCalls[0]?.toolCallId).toBe("d_10");
    }
  });

  it("projects ProcessGroups, 14-category deduped counts, live activity subjects, and TurnRailItems over both ConversationStore and CardStore", () => {
    const cache = createProcessProjectionCache();
    const card = createCardStore({ sessionKey: "card_1" });
    card.beginTurn({
      sessionKey: card.sessionKey,
      turnId: "ct1",
      userText: "Inspect workspace and run tests",
    });
    card.appendMessageDelta({
      sessionKey: card.sessionKey,
      role: "thought",
      delta: "Checking files first",
      turnId: "ct1",
    });
    card.upsertToolCall("card_1", {
      toolCallId: "call_cmd",
      turnId: "ct1",
      title: "Run vitest",
      toolKind: "terminal",
      status: "in_progress",
      inputText: '{"command":"pnpm test --filter session"}',
    });

    const p1 = projectSessionTurns(card.getSessionSnapshot(), cache);
    expect(p1.turns).toHaveLength(1);
    const group = p1.turns[0]?.processGroups[0];
    expect(group?.key).toBe("card_1:ct1:group:msg_2");
    expect(group?.isStreaming).toBe(true);
    expect(group?.thoughtCount).toBe(1);
    expect(group?.toolCount).toBe(1);
    expect(group?.categoryCounts).toEqual([{ category: "terminal", count: 1 }]);
    expect(group?.activeActivity).toEqual({
      kind: "tool",
      category: "terminal",
      toolTitle: "Run vitest",
      subject: "pnpm test --filter session",
    });
    expect(p1.railItems[0]?.label).toBe("Inspect workspace and run tests");

    // Re-projecting identical state hits per-turn cache
    const p2 = projectSessionTurns(card.getSessionSnapshot(), cache);
    expect(p2.turns[0]).toBe(p1.turns[0]);
  });
});

describe("@pretty-aui/session Markdown CJK, URL-first link precedence & committed TeX math", () => {
  it("tokenizes CJK **strong**, CJK-terminated bare URLs, URL-first /docs/example vs file://, and committed math while keeping $100 and $HOME literal", () => {
    const tokens = tokenizeInlineMarkdown(
      "请查看**核心模块**文档 https://example.com/api(v2)。价格 $100 到 $200，路径 $HOME/$USER，转义 \\$x\\$，公式 $E = mc^2$ 与 \\(a + b\\)！",
    );
    expect(tokens.some((t) => t.type === "strong")).toBe(true);
    const autoLink = tokens.find((t) => t.type === "link");
    expect(autoLink).toEqual({
      type: "link",
      label: "https://example.com/api(v2)",
      href: "https://example.com/api(v2)",
    });
    const mathTokens = tokens.filter((t) => t.type === "math-inline");
    expect(mathTokens).toEqual([
      { type: "math-inline", tex: "E = mc^2" },
      { type: "math-inline", tex: "a + b" },
    ]);
    const joinedText = tokens
      .filter((t) => t.type === "text")
      .map((t) => t.text)
      .join("");
    expect(joinedText).toContain("$100 到 $200");
    expect(joinedText).toContain("$HOME/$USER");
    expect(joinedText).toContain("$x$");

    // URL-first precedence: `/docs/example` stays `link` even when `enableFileLinks: true`, unless `isWorkspacePath` claims it
    const defaultLinks = tokenizeInlineMarkdown(
      "[Docs](/docs/example) and [Local](file:///workspace/a.ts) and [Src](/workspace/a.ts)",
      {
        enableFileLinks: true,
        isWorkspacePath: (p) => p.startsWith("/workspace/"),
      },
    );
    expect(defaultLinks.filter((t) => t.type !== "text")).toEqual([
      { type: "link", label: "Docs", href: "/docs/example" },
      { type: "file-link", label: "Local", uri: "file:///workspace/a.ts" },
      { type: "file-link", label: "Src", uri: "/workspace/a.ts" },
    ]);

    // Display math blocks (`$$...$$` and `\[...\]`)
    const md = createStreamingMarkdownBuffer();
    md.append("$$\n\\int_0^1 x^2 dx\n$$\n\n\\[x + y = z\\]\n");
    md.finish();
    expect(md.committedBlocks.map((b) => [b.type, b])).toEqual([
      [
        "math-block",
        {
          id: "md-1",
          type: "math-block",
          tex: "\\int_0^1 x^2 dx",
          closed: true,
        },
      ],
      [
        "math-block",
        { id: "md-2", type: "math-block", tex: "x + y = z", closed: true },
      ],
    ]);
  });
});

describe("@pretty-aui/session single-owner interaction settlement, shared timers & isSecret redaction", () => {
  it("isolates incarnations sharing a remote sessionId, pauses/holds shared countdowns, strips (Recommended), and redacts isSecret end-to-end", async () => {
    vi.useFakeTimers();
    try {
      const store = createConversationStore();
      const sk1 = store.createSession({ remoteSessionId: "shared_remote" });
      const sk2 = store.createSession({ remoteSessionId: "shared_remote" });

      const reg1 = store.registerInteraction({
        sessionKey: sk1,
        interaction: {
          id: "q_1",
          sessionId: "shared_remote",
          type: "user_input",
          title: "Configure credentials",
          deadlineAtMs: Date.now() + 5_000,
          questions: [
            {
              id: "env",
              header: "Env",
              question: "Target environment?",
              options: [
                { label: "(Recommended) Staging" },
                { label: "Production" },
              ],
            },
            {
              id: "apiKey",
              header: "Key",
              question: "Enter secret API key",
              isSecret: true,
            },
          ],
        },
      });

      // Responding against sk2 (even with identical remoteSessionId and interactionId!) must fail with STALE_INTERACTION
      expect(() =>
        store.respondInteraction({
          sessionKey: sk2,
          interactionId: "q_1",
          resolution: { type: "user_input", answers: { env: "Production" } },
        }),
      ).toThrowError(SessionError);

      // Pause & Take-time hold stop the store-owned deadline timer from auto-expiring
      expect(store.pauseInteractionTimer(sk1, "q_1")).toBe(true);
      vi.advanceTimersByTime(10_000);
      expect(store.getSessionSnapshot(sk1)?.pendingInteractions).toHaveLength(
        1,
      );
      expect(store.holdInteractionTimer(sk1, "q_1")).toBe(true);
      expect(
        store.getSessionSnapshot(sk1)?.pendingInteractions[0]?.holdIndefinitely,
      ).toBe(true);

      // Parse recommended label helper
      expect(parseRecommendedLabel("(Recommended) Staging")).toEqual({
        displayLabel: "Staging",
        submitValue: "Staging",
        isRecommended: true,
      });

      // Settle with `(Recommended) Staging` + raw secret `sk-live-SUPER-SECRET-999`
      store.respondInteraction({
        sessionKey: sk1,
        interactionId: "q_1",
        resolution: {
          type: "user_input",
          answers: {
            env: "(Recommended) Staging",
            apiKey: "sk-live-SUPER-SECRET-999",
          },
        },
      });

      // Wire RPC receives stripped `(Recommended)` AND the one-shot secret
      const wireResolved = await reg1.resolution;
      expect(wireResolved).toEqual({
        type: "user_input",
        answers: {
          env: "Staging",
          apiKey: "sk-live-SUPER-SECRET-999",
        },
      });

      // Store snapshot, settled summaries, and trajectory NEVER contain the secret value!
      const snap = store.getSessionSnapshot(sk1)!;
      const serializedSnap = JSON.stringify(snap);
      expect(serializedSnap).not.toContain("sk-live-SUPER-SECRET-999");
      expect(snap.settledInteractions[0]?.questionAnswers).toEqual([
        {
          questionId: "env",
          header: "Env",
          question: "Target environment?",
          redacted: false,
          displayValue: "Staging",
        },
        {
          questionId: "apiKey",
          header: "Key",
          question: "Enter secret API key",
          redacted: true,
        },
      ]);

      const traj = projectSessionTrajectory(snap, {
        settledInteractions: snap.settledInteractions,
      });
      expect(JSON.stringify(traj)).not.toContain("sk-live-SUPER-SECRET-999");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("@pretty-aui/session composer history, triggers, queue, requestSeq config locks & dual image preflight", () => {
  it("admits images against the configured payload limit and defers envelope costs to transport", () => {
    const payload = {
      mimeType: "image/png",
      byteLength: 3,
      draftTextChars: 124,
      maxTransportFrameChars: 128,
    };
    expect(validateImageAttachment(payload).ok).toBe(true);
    expect(
      validateImageAttachment({ ...payload, draftTextChars: 125 }).ok,
    ).toBe(false);
    expect(
      validateImageAttachment({
        mimeType: "image/png",
        byteLength: 7 * 1024 * 1024,
        maxTransportFrameChars: 12 * 1024 * 1024,
      }).ok,
    ).toBe(true);
  });

  it("keeps queued image ownership through recall and protects an existing draft", () => {
    const store = createConversationStore();
    const key = store.createSession({ remoteSessionId: "queue" });
    const revokePreview = vi.fn();
    store.composer.addAttachment(key, {
      name: "one.png",
      mimeType: "image/png",
      byteLength: 3,
      dataBase64: "AAAA",
      revokePreview,
    });
    const entry = store.composer.enqueueDraft(key);
    store.composer.setText(key, "editing");
    expect(store.composer.restoreQueuedPrompt(key, entry.id)).toBe(false);
    store.composer.setText(key, "");
    expect(store.composer.restoreQueuedPrompt(key, entry.id)).toBe(true);
    expect(store.composer.getSnapshot(key).attachments[0]?.dataBase64).toBe(
      "AAAA",
    );
    expect(revokePreview).not.toHaveBeenCalled();
    store.destroy();
    expect(revokePreview).toHaveBeenCalledTimes(1);
  });

  it("recalls history preserving live draft, scans / and @ triggers, caps queue at 5, fences out-of-order config acks, and validates image headers + base64 frame budgets", () => {
    // 2 MiB WebSocket frame budget (`2_097_152` chars)
    const store = createConversationStore({
      maxTransportFrameChars: 2_097_152,
    });
    const sk = store.createSession({ remoteSessionId: "c_1" });

    // Send 2 prompts to populate history ring
    store.composer.setText(sk, "first prompt");
    store.composer.beginSend(sk);
    store.composer.commitSend(sk, "m1");
    store.composer.setText(sk, "second prompt");
    store.composer.beginSend(sk);
    store.composer.commitSend(sk, "m2");

    // Live draft preserved across ArrowUp -> ArrowUp -> ArrowDown -> ArrowDown
    store.composer.setText(sk, "work in progress");
    expect(store.composer.recallHistory(sk, "previous")).toBe("second prompt");
    expect(store.composer.recallHistory(sk, "previous")).toBe("first prompt");
    expect(store.composer.recallHistory(sk, "next")).toBe("second prompt");
    expect(store.composer.recallHistory(sk, "next")).toBe("work in progress");

    // `/` and `@` trigger scanner + replacement
    const slash = scanComposerTrigger("/rev", 4);
    expect(slash).toEqual({
      kind: "slash",
      query: "rev",
      replaceStart: 0,
      replaceEnd: 4,
    });
    expect(applyComposerTriggerReplacement("/rev", slash!, "/review")).toEqual({
      text: "/review ",
      caretOffset: 8,
    });
    const ref = scanComposerTrigger("Check @src/st", 13);
    expect(ref).toEqual({
      kind: "reference",
      query: "src/st",
      replaceStart: 6,
      replaceEnd: 13,
    });

    // Queue up to MAX_QUEUED_PROMPTS (5)
    for (let i = 1; i <= MAX_QUEUED_PROMPTS; i += 1) {
      store.composer.setText(sk, `queued ${i}`);
      store.composer.enqueueDraft(sk);
    }
    store.composer.setText(sk, "overflow queue");
    expect(() => store.composer.enqueueDraft(sk)).toThrowError(SessionError);
    // Live draft preserved on queue overflow!
    expect(store.composer.getSnapshot(sk).text).toBe("overflow queue");
    expect(store.composer.dequeueNextPrompt(sk)?.text).toBe("queued 1");

    // Out-of-order config option requestSeq lock: seq1 settles AFTER seq2 -> seq1 ignored!
    const seq1 = store.composer.beginConfigOptionRequest(
      sk,
      "model",
      "openai/gpt-4.1",
    );
    const seq2 = store.composer.beginConfigOptionRequest(
      sk,
      "model",
      "anthropic/claude-sonnet-4",
    );
    expect(store.composer.settleConfigOptionRequest(sk, "model", seq1)).toBe(
      false,
    );
    expect(store.composer.getSnapshot(sk).optimisticConfigValues["model"]).toBe(
      "anthropic/claude-sonnet-4",
    );
    expect(store.composer.settleConfigOptionRequest(sk, "model", seq2)).toBe(
      true,
    );
    expect(store.composer.getSnapshot(sk).pendingConfigIds).toEqual([]);

    // Image header validation: valid 640x480 PNG vs 9000x1000 oversized dimension vs malformed header vs 1.7 MiB raw (> 2 MiB base64 frame cap!)
    const validPng = makePngHeader(640, 480);
    expect(parseImageHeaderDimensions(validPng)).toEqual({
      mimeType: "image/png",
      width: 640,
      height: 480,
    });
    expect(
      validateImageAttachment({
        mimeType: "image/png",
        byteLength: 10_000,
        headerBytes: makePngHeader(9_000, 1_000),
      }).ok,
    ).toBe(false);
    expect(
      validateImageAttachment({
        mimeType: "image/png",
        byteLength: 1_024,
        headerBytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
      }),
    ).toMatchObject({ ok: false, code: "INVALID_ATTACHMENT" });

    // 1.7 MiB raw PNG (`1_782_579` B < 8 MiB single-image cap, valid 640x480 header, BUT ~2.38 MiB base64 > 2 MiB WebSocket frame cap!)
    store.composer.setText(sk, "Keep this draft safe");
    expect(() =>
      store.composer.addAttachment(sk, {
        name: "huge-frame.png",
        mimeType: "image/png",
        byteLength: 1_782_579,
        headerBytes: validPng,
      }),
    ).toThrowError(SessionError);
    // Draft text MUST remain intact after attachment rejection!
    expect(store.composer.getSnapshot(sk).text).toBe("Keep this draft safe");
  });
});

describe("@pretty-aui/session trajectory ledger, 3-level folding, search & timeless replay degradation", () => {
  it("projects timestamped spans + brush/zoom/pan when live timestamps exist, and sets hasTimeline=false on timeless replay", () => {
    expect(normalizeToolStatus("custom_vendor_state")).toEqual({
      status: "in_progress",
      rawStatus: "custom_vendor_state",
    });

    const store = createConversationStore();
    const liveKey = store.createSession({ remoteSessionId: "live_1" });
    store.beginTurn({
      sessionKey: liveKey,
      turnId: "t1",
      userText: "Fix parser bug",
      startedAt: 10_000,
    });
    store.upsertToolCall(liveKey, {
      toolCallId: "root_call",
      turnId: "t1",
      title: "Run parser suite",
      startedAt: 10_100,
      completedAt: 10_500,
      status: "completed",
    });
    store.upsertToolCall(liveKey, {
      toolCallId: "sub_call",
      parentCallId: "root_call",
      turnId: "t1",
      title: "Inspect fixture.json",
      startedAt: 10_200,
      completedAt: 10_350,
      status: "completed",
    });
    store.settleTurn({
      sessionKey: liveKey,
      turnId: "t1",
      status: "completed",
      completedAt: 10_800,
    });

    const liveProj = projectSessionTrajectory(
      store.getSessionSnapshot(liveKey)!,
    );
    expect(liveProj.hasTimeline).toBe(true);
    expect(liveProj.totalSpanMs).toBe(800);
    expect(liveProj.spans).toHaveLength(3);

    // 3-level folding: "turns" -> 1 row; "calls" -> turn + user + root_call (3 rows); "subcalls" -> + sub_call (4 rows)
    expect(
      filterTrajectoryRecords(liveProj, { foldDepth: "turns" }),
    ).toHaveLength(1);
    expect(
      filterTrajectoryRecords(liveProj, { foldDepth: "calls" }),
    ).toHaveLength(3);
    expect(
      filterTrajectoryRecords(liveProj, { foldDepth: "subcalls" }),
    ).toHaveLength(4);

    // Ranked search & brush zoom/pan math
    const hits = searchTrajectoryRecords(liveProj.records, "fixture");
    expect(hits[0]?.record.kind).toBe("subcall");
    const zoomed = zoomTrajectoryBrush(
      { startRatio: 0, endRatio: 1 },
      0.5,
      0.5,
    );
    expect(zoomed).toEqual({ startRatio: 0.25, endRatio: 0.75 });
    expect(panTrajectoryBrush(zoomed, 0.5)).toEqual({
      startRatio: 0.5,
      endRatio: 1,
    });
    expect(clampTrajectoryBrush({ startRatio: 0.9, endRatio: 0.2 })).toEqual({
      startRatio: 0.2,
      endRatio: 0.9,
    });

    // Timeless replay session (`startedAt`/`completedAt` omitted): `hasTimeline` MUST be false (never 0ms!)
    const replayKey = store.createSession({ remoteSessionId: "replay_1" });
    store.beginTurn({
      sessionKey: replayKey,
      turnId: "rt1",
      userText: "Historical turn",
    });
    store.appendMessageDelta({
      sessionKey: replayKey,
      role: "assistant",
      delta: "Historical answer",
      turnId: "rt1",
    });
    store.settleTurn({
      sessionKey: replayKey,
      turnId: "rt1",
      status: "completed",
    });
    const replayProj = projectSessionTrajectory(
      store.getSessionSnapshot(replayKey)!,
    );
    expect(replayProj.hasTimeline).toBe(false);
    expect(replayProj.spans).toEqual([]);
    expect(replayProj.records[0]?.durationMs).toBeUndefined();
  });

  it("scans Unicode slash, inline slash, quoted @ references, URL/path dead zones, and drilldown no-space replacements", () => {
    expect(scanComposerTrigger("/代码审查", 5)).toEqual({
      kind: "slash",
      query: "代码审查",
      replaceStart: 0,
      replaceEnd: 5,
    });
    expect(scanComposerTrigger("请执行 /review-pr", 14)).toEqual({
      kind: "slash",
      query: "review-pr",
      replaceStart: 4,
      replaceEnd: 14,
    });
    expect(scanComposerTrigger("https://example.com", 19)).toBeNull();
    expect(scanComposerTrigger("/etc/hosts", 10)).toBeNull();
    expect(scanComposerTrigger("/etc/hosts", 4)).toBeNull();
    expect(scanComposerTrigger("./scripts/build", 15)).toBeNull();
    expect(scanComposerTrigger("user@example.com", 16)).toBeNull();

    // $skill trigger + currency amount dead zones
    expect(scanComposerTrigger("$tdd", 4)).toEqual({
      kind: "skill",
      query: "tdd",
      replaceStart: 0,
      replaceEnd: 4,
    });
    expect(scanComposerTrigger("请用 $write", 9)).toEqual({
      kind: "skill",
      query: "write",
      replaceStart: 3,
      replaceEnd: 9,
    });
    expect(scanComposerTrigger("costs $5", 8)).toBeNull();
    expect(scanComposerTrigger("budget $10k", 11)).toBeNull();
    expect(scanComposerTrigger("price $9.99", 11)).toBeNull();
    expect(scanComposerTrigger("range $5-10", 11)).toBeNull();

    const dirMatch = scanComposerTrigger("See @pack", 9)!;
    const drilled = applyComposerTriggerReplacement(
      "See @pack",
      dirMatch,
      formatComposerReferenceToken("packages/cli", { drilldown: true }),
      { appendSpace: false },
    );
    expect(drilled).toEqual({
      text: "See @packages/cli/",
      caretOffset: 18,
    });
    expect(scanComposerTrigger(drilled.text, drilled.caretOffset)).toEqual({
      kind: "reference",
      query: "packages/cli/",
      replaceStart: 4,
      replaceEnd: 18,
    });

    const spaceDrillToken = formatComposerReferenceToken("my docs/specs", {
      drilldown: true,
    });
    expect(spaceDrillToken).toBe('@"my docs/specs/');
    const spaceDrilled = applyComposerTriggerReplacement(
      "Open @my",
      scanComposerTrigger("Open @my", 8)!,
      spaceDrillToken,
      { appendSpace: false },
    );
    expect(spaceDrilled).toEqual({
      text: 'Open @"my docs/specs/',
      caretOffset: 21,
    });
    const quotedMatch = scanComposerTrigger(
      spaceDrilled.text,
      spaceDrilled.caretOffset,
    );
    expect(quotedMatch).toEqual({
      kind: "reference",
      query: "my docs/specs/",
      replaceStart: 5,
      replaceEnd: 21,
      quoted: true,
    });
    const finalFile = applyComposerTriggerReplacement(
      spaceDrilled.text,
      quotedMatch!,
      formatComposerReferenceToken("my docs/specs/api v2.md"),
    );
    expect(finalFile).toEqual({
      text: 'Open @"my docs/specs/api v2.md" ',
      caretOffset: 32,
    });
  });

  it("classifies toolKind='agent' directly as 'agent' and keeps mid-turn process groups streaming while background subagents remain active", () => {
    const store = createConversationStore();
    const sk = store.createSession({ remoteSessionId: "s-acp-subagents" });
    store.setSessionPhase(sk, "running");
    store.beginTurn({
      sessionKey: sk,
      turnId: "turn-1",
      userText: "Review all uncommitted changes with parallel subagents",
      startedAt: 1000,
    });
    store.upsertToolCall(sk, {
      toolCallId: "call_sub_1",
      turnId: "turn-1",
      title: "explore · Review core daemon pool",
      toolKind: "agent",
      status: "in_progress",
      startedAt: 1050,
    });
    store.upsertToolCall(sk, {
      toolCallId: "ses_child_1:call_read_1",
      parentCallId: "call_sub_1",
      turnId: "turn-1",
      title: "read",
      toolKind: "read",
      status: "in_progress",
      locations: ["/repo/packages/core/src/pool/session-pool.ts"],
      presentation: {
        kind: "read",
        path: "/repo/packages/core/src/pool/session-pool.ts",
      },
      startedAt: 1100,
    });
    // Parent emits an intermediate commentary segment while subagent 1 is still running!
    store.upsertMessageSegment?.({
      sessionKey: sk,
      turnId: "turn-1",
      segmentId: "msg_commentary_1",
      role: "assistant",
      mode: "replace",
      text: "Awaiting sub-reviewer reports before synthesis.",
      streaming: false,
    });

    const snap = store.getSessionSnapshot(sk)!;
    const topAgentTool = snap.items.find(
      (i): i is Extract<typeof i, { kind: "tool" }> => i.kind === "tool",
    )!;
    expect(classifyToolCategory(topAgentTool)).toBe("agent");
    expect(topAgentTool.subCalls).toHaveLength(1);

    const projected = projectSessionTurns(snap);
    expect(projected.turns).toHaveLength(1);
    const group0 = projected.turns[0]!.processGroups[0]!;
    expect(group0.isStreaming).toBe(true);
    expect(group0.activeActivity).toMatchObject({
      kind: "tool",
      category: "read",
    });

    store.destroy();
  });
});

describe("@pretty-aui/session review regressions (#10, #12, #14, #16, #23, #26)", () => {
  it("#10 isolates delimiter-containing (turnId, segmentId) pairs and centralizes cross-turn-safe tool adoption across all arrival orders", () => {
    const store = createConversationStore({ maxItemsPerSession: 8 });
    const sk = store.createSession({ remoteSessionId: "s-seg-tool" });

    // 1. ("a:b", "c") vs ("a", "b:c") + closingSegmentId starting with "seg:"
    store.beginTurn({ sessionKey: sk, turnId: "a:b", userText: "Turn a:b" });
    store.upsertMessageSegment({
      sessionKey: sk,
      turnId: "a:b",
      segmentId: "c",
      role: "assistant",
      mode: "replace",
      text: "one",
      streaming: false,
    });
    store.upsertMessageSegment({
      sessionKey: sk,
      turnId: "a:b",
      segmentId: "seg:final:1",
      role: "assistant",
      mode: "replace",
      text: "closing one",
      streaming: false,
    });
    store.settleTurn({
      sessionKey: sk,
      turnId: "a:b",
      status: "completed",
      closingSegmentId: "seg:final:1",
    });

    store.beginTurn({ sessionKey: sk, turnId: "a", userText: "Turn a" });
    store.upsertMessageSegment({
      sessionKey: sk,
      turnId: "a",
      segmentId: "b:c",
      role: "assistant",
      mode: "replace",
      text: "two",
      streaming: false,
    });
    store.settleTurn({ sessionKey: sk, turnId: "a", status: "completed" });

    const proj = projectSessionTurns(store.getSessionSnapshot(sk)!);
    expect(proj.turns).toHaveLength(2);
    expect(proj.turns[0]?.assistantMessages.map((m) => m.text)).toEqual([
      "one",
      "closing one",
    ]);
    expect(proj.turns[0]?.closingAssistantItem?.text).toBe("closing one");
    expect(proj.turns[1]?.assistantMessages.map((m) => m.text)).toEqual([
      "two",
    ]);

    // 2. Cross-turn rejection + orphan -> patched parentCallId -> late parent creation + late turn conflict detachment
    const tStore = createConversationStore();
    const tsk = tStore.createSession({ remoteSessionId: "s-adopt" });
    tStore.beginTurn({ sessionKey: tsk, turnId: "t1", userText: "T1" });
    tStore.upsertToolCall(tsk, {
      toolCallId: "p1",
      turnId: "t1",
      title: "Parent T1",
    });
    tStore.settleTurn({ sessionKey: tsk, turnId: "t1", status: "completed" });

    tStore.beginTurn({ sessionKey: tsk, turnId: "t2", userText: "T2" });
    // Attempt to attach Turn 2 child onto Turn 1 parent -> rejected, stays top-level in Turn 2!
    tStore.upsertToolCall(tsk, {
      toolCallId: "c-cross",
      parentCallId: "p1",
      turnId: "t2",
      title: "Child T2",
    });
    // Late status update on p1 without explicit turnId while t2 is active MUST keep p1 in t1!
    tStore.upsertToolCall(tsk, {
      toolCallId: "p1",
      status: "completed",
    });
    const pinnedT1 = tStore.getSessionSnapshot(tsk, "t1")!;
    const p1Snap = pinnedT1.items.find(
      (i): i is Extract<typeof i, { kind: "tool" }> =>
        i.kind === "tool" && i.toolCallId === "p1",
    );
    expect(p1Snap?.subCalls).toHaveLength(0);
    expect(
      pinnedT1.items.some(
        (i) => i.kind === "tool" && i.toolCallId === "c-cross",
      ),
    ).toBe(false);

    // Orphan -> patched missing parentCallId -> late parent creation nests properly
    tStore.upsertToolCall(tsk, {
      toolCallId: "orphan-child",
      turnId: "t2",
      title: "Orphan first",
    });
    tStore.upsertToolCall(tsk, {
      toolCallId: "orphan-child",
      parentCallId: "late-parent",
      turnId: "t2",
    });
    tStore.upsertToolCall(tsk, {
      toolCallId: "late-parent",
      turnId: "t2",
      title: "Late parent",
    });
    const pinnedT2 = tStore.getSessionSnapshot(tsk, "t2")!;
    const lateParentSnap = pinnedT2.items.find(
      (i): i is Extract<typeof i, { kind: "tool" }> =>
        i.kind === "tool" && i.toolCallId === "late-parent",
    );
    expect(lateParentSnap?.subCalls.map((c) => c.toolCallId)).toEqual([
      "orphan-child",
    ]);
    expect(
      pinnedT2.items.filter(
        (i) => i.kind === "tool" && i.toolCallId === "orphan-child",
      ),
    ).toHaveLength(0);

    // Late conflicting turn assignment detaches and promotes child out of pinned turn
    tStore.settleTurn({ sessionKey: tsk, turnId: "t2", status: "completed" });
    tStore.upsertToolCall(tsk, {
      toolCallId: "unscoped-p",
      title: "Unscoped parent",
    });
    tStore.upsertToolCall(tsk, {
      toolCallId: "unscoped-c",
      parentCallId: "unscoped-p",
      title: "Unscoped child",
    });
    tStore.upsertToolCall(tsk, { toolCallId: "unscoped-p", turnId: "t1" });
    tStore.upsertToolCall(tsk, { toolCallId: "unscoped-c", turnId: "t2" });
    const afterSplitT1 = tStore.getSessionSnapshot(tsk, "t1")!;
    const splitParent = afterSplitT1.items.find(
      (i): i is Extract<typeof i, { kind: "tool" }> =>
        i.kind === "tool" && i.toolCallId === "unscoped-p",
    );
    expect(splitParent?.subCalls).toHaveLength(0);

    tStore.destroy();
    store.destroy();
  });

  it("#12, #14 & #16 visit each ancestor once on leaf tool delta, preserve array references, track outputStartOffset, and honor empty replace", () => {
    // 1. Chain of 8 edges (9 nodes): 1 visit per ancestor (8 total, not 255!)
    const nodes = Array.from({ length: 9 }, (_, i) =>
      createMutableToolRecord(
        `id_${i}`,
        {
          toolCallId: `call_${i}`,
          ...(i > 0 ? { parentCallId: `call_${i - 1}` } : {}),
          title: `Node ${i}`,
          locations: [`/src/n${i}.ts`],
          supplementary: [{ kind: "text", text: `note-${i}` }],
        },
        64,
      ),
    );
    const sibling = createMutableToolRecord("id_sib", {
      toolCallId: "call_sib",
      parentCallId: "call_0",
      title: "Sibling",
    });
    expect(nodes[0]!.attachSubCall(sibling)).toBe(true);
    for (let i = 0; i < 8; i += 1) {
      expect(nodes[i]!.attachSubCall(nodes[i + 1]!)).toBe(true);
    }

    const initialRootSnap = nodes[0]!.snapshot();
    const initialSiblingSnap = initialRootSnap.subCalls[0]!;
    const initialLocsRef = initialRootSnap.locations;
    const initialSuppRef = initialRootSnap.supplementary;

    const visitCounts = new Array<number>(8).fill(0);
    for (let i = 0; i < 8; i += 1) {
      const target = nodes[i]!;
      const orig = target.invalidateSnapshot.bind(target);
      target.invalidateSnapshot = () => {
        visitCounts[i]! += 1;
        orig();
      };
    }

    nodes[8]!.applyUpdate({
      toolCallId: "call_8",
      outputMode: "append",
      outputText: "x",
    });
    expect(visitCounts).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);

    const nextRootSnap = nodes[0]!.snapshot();
    // Sibling snapshot and unaffected arrays preserve exact === reference identity
    expect(nextRootSnap.subCalls[0]).toBe(initialSiblingSnap);
    expect(nextRootSnap.locations).toBe(initialLocsRef);
    expect(nextRootSnap.supplementary).toBe(initialSuppRef);

    // Parent-only status update preserves subCalls array reference
    const prevSubCallsRef = nextRootSnap.subCalls;
    nodes[0]!.applyUpdate({ toolCallId: "call_0", status: "completed" });
    expect(nodes[0]!.snapshot().subCalls).toBe(prevSubCallsRef);

    // 2. #16: outputStartOffset tracks sliding head drops and explicit "" replacement clears buffer
    const termRec = createMutableToolRecord(
      "id_term",
      {
        toolCallId: "call_term",
        outputMode: "append",
        outputText: `OLD\n${"x".repeat(60)}`,
        presentation: {
          kind: "read",
          path: "/a.ts",
          extraUntrackedPayload: "x".repeat(10_000),
        } as unknown as NonNullable<
          Parameters<typeof createMutableToolRecord>[1]["presentation"]
        >,
      },
      64,
    );
    const snapBeforeOverflow = termRec.snapshot();
    expect(snapBeforeOverflow.outputStartOffset).toBe(0);
    expect(snapBeforeOverflow.outputOffset).toBe(64);
    // #12: Normalized presentation strips unknown extra properties from caller payload
    expect("extraUntrackedPayload" in snapBeforeOverflow.presentation).toBe(
      false,
    );

    termRec.applyUpdate({
      toolCallId: "call_term",
      outputMode: "append",
      outputText: "\nNEW\n",
    });
    const snapAfterOverflow = termRec.snapshot();
    expect(snapAfterOverflow.outputTruncated).toBe(true);
    expect(snapAfterOverflow.outputStartOffset).toBeGreaterThan(0);
    expect(
      snapAfterOverflow.outputOffset! - snapAfterOverflow.outputStartOffset!,
    ).toBe(snapAfterOverflow.outputText.length);
    expect(snapAfterOverflow.outputText).not.toContain("OLD");

    // Explicit empty string replacement clears output completely
    termRec.applyUpdate({
      toolCallId: "call_term",
      outputMode: "replace",
      outputText: "",
    });
    const clearedSnap = termRec.snapshot();
    expect(clearedSnap.outputText).toBe("");
    expect(clearedSnap.outputStartOffset).toBe(0);
    expect(clearedSnap.outputOffset).toBe(0);
    expect(clearedSnap.outputTruncated).toBe(false);
  });

  it("keeps an empty abnormal stop before later messages in the transcript and turn rail", () => {
    const store = createConversationStore();
    const sessionKey = store.createSession({ remoteSessionId: "stop-order" });
    store.beginTurn({ sessionKey, turnId: "normal" });
    store.settleTurn({
      sessionKey,
      turnId: "normal",
      status: "completed",
      stopReason: "end_turn",
    });
    store.beginTurn({ sessionKey, turnId: "cut" });
    store.settleTurn({
      sessionKey,
      turnId: "cut",
      status: "completed",
      stopReason: "max_tokens",
    });
    store.beginTurn({ sessionKey, turnId: "next", userText: "continue" });
    const { turns, railItems } = projectSessionTurns(
      store.getSessionSnapshot(sessionKey)!,
    );
    expect(turns.map((turn) => [turn.turnId, turn.turnIndex])).toEqual([
      ["cut", 1],
      ["next", 2],
    ]);
    expect(turns[0]).toMatchObject({
      isNormalCompletion: false,
      stopReason: "max_tokens",
    });
    expect(railItems.map((turn) => turn.turnId)).toEqual(["cut", "next"]);
    store.destroy();
  });

  it("#23 projects empty-entry failed, cancelled, and deliveryUncertain terminal turns in chronological order", () => {
    const store = createConversationStore();
    const sk = store.createSession({ remoteSessionId: "s-empty-fail" });

    // Turn 1: failed immediately before any user message, assistant token, or notice
    store.beginTurn({ sessionKey: sk, turnId: "t-fail" });
    store.settleTurn({
      sessionKey: sk,
      turnId: "t-fail",
      status: "failed",
      diagnostic: "Transport dropped after write",
      deliveryUncertain: true,
    });

    // Turn 2: normal turn
    store.beginTurn({ sessionKey: sk, turnId: "t-ok", userText: "Hello" });
    store.appendMessageDelta({
      sessionKey: sk,
      role: "assistant",
      delta: "World",
      turnId: "t-ok",
    });
    store.settleTurn({ sessionKey: sk, turnId: "t-ok", status: "completed" });

    // Turn 3: cancelled empty turn
    store.beginTurn({ sessionKey: sk, turnId: "t-cancel" });
    store.settleTurn({
      sessionKey: sk,
      turnId: "t-cancel",
      status: "cancelled",
      stopReason: "cancelled",
    });

    const projected = projectSessionTurns(store.getSessionSnapshot(sk)!);
    expect(projected.turns.map((t) => t.turnId)).toEqual([
      "t-fail",
      "t-ok",
      "t-cancel",
    ]);
    expect(projected.turns[0]).toMatchObject({
      turnId: "t-fail",
      status: "failed",
      diagnostic: "Transport dropped after write",
      deliveryUncertain: true,
      isNormalCompletion: false,
      entries: [],
    });
    expect(projected.railItems[0]).toMatchObject({
      turnId: "t-fail",
      hasFailure: true,
      preview: "Transport dropped after write",
    });
    expect(projected.turns[2]).toMatchObject({
      turnId: "t-cancel",
      status: "cancelled",
      isNormalCompletion: false,
    });

    store.destroy();
  });

  it("#26 filters active running spans using their projected timeline interval and keeps earlier unscoped decisions stable across new turns", () => {
    const store = createConversationStore();
    const sk = store.createSession({ remoteSessionId: "s-traj-26" });

    // Turn 0 completes, then an unscoped interaction settles before Turn 1 starts
    store.beginTurn({
      sessionKey: sk,
      turnId: "t0",
      userText: "Setup",
      startedAt: 10,
    });
    store.settleTurn({
      sessionKey: sk,
      turnId: "t0",
      status: "completed",
      completedAt: 50,
    });
    store.registerInteraction({
      sessionKey: sk,
      interaction: {
        id: "int-unscoped",
        sessionId: "s-traj-26",
        type: "permission",
        title: "Workspace trust",
        options: [{ id: "ok", name: "Trust", kind: "allow_once" }],
      },
    });
    store.respondInteraction({
      sessionKey: sk,
      interactionId: "int-unscoped",
      resolution: {
        type: "permission",
        decision: { outcome: "selected", optionId: "ok" },
      },
    });

    const snapBeforeT1 = store.getSessionSnapshot(sk)!;
    const trajBeforeT1 = projectSessionTrajectory(snapBeforeT1, {
      settledInteractions: [
        ...snapBeforeT1.settledInteractions,
        {
          id: "raw_session_int",
          interactionId: "raw-1",
          interactionType: "permission",
          title: "Global session policy",
          outcome: "allowed",
          cancelled: false,
        },
      ],
      nowMs: 80,
    });
    const lockedDecisionBefore = trajBeforeT1.records.find(
      (r) => r.title === "Workspace trust",
    );
    const rawSessionDecisionBefore = trajBeforeT1.records.find(
      (r) => r.title === "Global session policy",
    );
    expect(lockedDecisionBefore?.turnId).toBe("t0");
    expect(rawSessionDecisionBefore?.turnId).toBe("");
    expect(rawSessionDecisionBefore?.turnIndex).toBe(0);

    // Start running Turn 1 at 100ms, completed neighbor tool 120..200ms, running parent tool at 150ms, running subcall at 300ms
    store.beginTurn({
      sessionKey: sk,
      turnId: "t1",
      userText: "Long build",
      startedAt: 100,
    });
    store.upsertToolCall(sk, {
      toolCallId: "done-neighbor",
      turnId: "t1",
      title: "Quick check",
      status: "completed",
      startedAt: 120,
      completedAt: 200,
    });
    store.upsertToolCall(sk, {
      toolCallId: "running-parent",
      turnId: "t1",
      title: "Active agent",
      status: "in_progress",
      startedAt: 150,
    });
    store.upsertToolCall(sk, {
      toolCallId: "running-child",
      parentCallId: "running-parent",
      turnId: "t1",
      title: "Active subcall",
      status: "in_progress",
      startedAt: 300,
    });

    const snapDuringT1 = store.getSessionSnapshot(sk)!;
    const trajDuringT1 = projectSessionTrajectory(snapDuringT1, {
      settledInteractions: [
        ...snapDuringT1.settledInteractions,
        {
          id: "raw_session_int",
          interactionId: "raw-1",
          interactionType: "permission",
          title: "Global session policy",
          outcome: "allowed",
          cancelled: false,
        },
      ],
      nowMs: 1_000,
    });

    // Neither settled decision moved to t1!
    expect(
      trajDuringT1.records.find((r) => r.title === "Workspace trust")?.turnId,
    ).toBe("t0");
    expect(
      trajDuringT1.records.find((r) => r.title === "Global session policy")
        ?.turnId,
    ).toBe("");

    // Select second half of timeline [0.6, 1.0] (~604..1000ms): running turn + running parent + running child remain visible, completed neighbor (120..200ms) is excluded!
    const filtered = filterTrajectoryRecords(trajDuringT1, {
      foldDepth: "subcalls",
      brush: { startRatio: 0.6, endRatio: 1 },
    });
    const titles = filtered.map((r) => r.title);
    expect(titles).toContain("Active agent");
    expect(titles).toContain("Active subcall");
    expect(titles).not.toContain("Quick check");

    store.destroy();
  });
});
