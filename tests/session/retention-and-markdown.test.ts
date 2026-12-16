import { describe, expect, it } from "vitest";
import {
  MAX_ANSI_COLUMNS,
  StreamingMarkdownBuffer,
  TailBuffer,
  createAnsiTerminalBuffer,
  createConversationStore,
  createHarnessTranscriptAdapter,
  parseAnsiText,
  stripAnsi,
  tokenizeInlineMarkdown,
} from "@pretty-aui/session";

describe("@pretty-aui/session TailBuffer O(1) character retention & structural eviction caps", () => {
  it("streams 10M characters of 1-character deltas within a 256K-char retained window in linear time with valid UTF-16 surrogates", () => {
    const WINDOW_CHARS = 262_144;
    const TOTAL_CHARS = 10 * WINDOW_CHARS;
    const buf = new TailBuffer({
      maxRetainedChars: WINDOW_CHARS,
    });

    const t0 = performance.now();
    for (let i = 0; i < TOTAL_CHARS; i += 1) {
      // Periodically inject 2-code-unit astral emoji across 4K boundaries
      if (i % 4095 === 0 && i + 2 <= TOTAL_CHARS) {
        buf.append("😀");
        i += 1;
      } else {
        buf.append("a");
      }
    }

    expect(performance.now() - t0).toBeLessThan(1_000);
    expect(buf.length).toBeLessThanOrEqual(WINDOW_CHARS);
    expect(buf.length).toBeGreaterThanOrEqual(WINDOW_CHARS - 4_096);
    expect(buf.truncated).toBe(true);
    expect(buf.epoch).toBe(1);
    expect(buf.streamOffset).toBe(TOTAL_CHARS);

    const rendered = buf.toString();
    expect(rendered.length).toBe(buf.length);
    // Ensure zero lone UTF-16 surrogates anywhere in retained output
    let invalidSurrogateAt = -1;
    for (let idx = 0; idx < rendered.length; idx += 1) {
      const code = rendered.charCodeAt(idx);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = rendered.charCodeAt(idx + 1);
        if (!(next >= 0xdc00 && next <= 0xdfff)) {
          invalidSurrogateAt = idx;
          break;
        }
        idx += 1;
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        invalidSurrogateAt = idx;
        break;
      }
    }
    expect(invalidSurrogateAt).toBe(-1);
  });

  it("enforces tool output character window + lifetime intake cap and avoids duplicating copyText", () => {
    const store = createConversationStore({
      maxToolOutputChars: 1_024,
      maxToolLifetimeChars: 2_048,
    });
    const sk = store.createSession({ remoteSessionId: "s1" });
    const chunk = "x".repeat(600);
    for (let i = 0; i < 6; i += 1) {
      store.upsertToolCall(sk, {
        toolCallId: "tc-1",
        title: "Build",
        outputMode: "append",
        outputText: chunk,
      });
    }
    const snap = store.getSessionSnapshot(sk)!;
    const tool = snap.items.find((it) => it.kind === "tool")!;
    expect(tool.kind).toBe("tool");
    if (tool.kind === "tool") {
      expect(tool.outputText.length).toBeLessThanOrEqual(1_024);
      expect(tool.outputTruncated).toBe(true);
      expect(tool.outputLifetimeCapped).toBe(true);
      expect(tool.copyText).toBe(tool.outputText);
    }
    store.destroy();
  });

  it("enforces maxSessions, FIFO maxItemsPerSession with gap tool summaries, active-turn protection, and FIFO maxSentImagePreviews blob revocation", () => {
    const store = createConversationStore({
      maxSessions: 3,
      maxItemsPerSession: 4,
      maxItemChars: 128,
      maxSentImagePreviews: 2,
    });

    const bgIdleOld = store.createSession({
      remoteSessionId: "bg-old",
      select: false,
    });
    const bgBusy = store.createSession({
      remoteSessionId: "bg-busy",
      select: false,
    });
    const activeSk = store.createSession({
      remoteSessionId: "active",
      select: true,
    });

    // 4th session slot reservation must reject immediately before remote RPC!
    expect(() => store.reserveSessionSlot()).toThrow(
      /Maximum 3 loaded sessions/,
    );
    // Direct createSession also honors in-flight reservations
    const halfStore = createConversationStore({ maxSessions: 2 });
    halfStore.createSession({ remoteSessionId: "s-one" });
    const releaseReserved = halfStore.reserveSessionSlot();
    expect(() =>
      halfStore.createSession({ remoteSessionId: "s-bypass" }),
    ).toThrow(/Maximum 2 loaded sessions/);
    releaseReserved();
    expect(
      halfStore.createSession({ remoteSessionId: "s-admitted" }),
    ).toBeTruthy();
    halfStore.destroy();

    // Populate bgIdleOld beyond maxItemsPerSession=4 -> folds settled tool summary into leading gap!
    const tOld = store.beginTurn({
      sessionKey: bgIdleOld,
      userText: "Inspect config",
    });
    store.upsertToolCall(bgIdleOld, {
      toolCallId: "old-tool",
      turnId: tOld.turnId,
      title: "Read config.json",
      toolKind: "read",
      locations: ["/repo/config.json"],
      outputText: "ok",
    });
    store.settleTurn({
      sessionKey: bgIdleOld,
      turnId: tOld.turnId,
      status: "completed",
    });
    for (let k = 0; k < 4; k += 1) {
      const tk = store.beginTurn({
        sessionKey: bgIdleOld,
        userText: `later-${k}`,
      });
      store.settleTurn({
        sessionKey: bgIdleOld,
        turnId: tk.turnId,
        status: "completed",
      });
    }

    const bgOldSnap = store.getSessionSnapshot(bgIdleOld)!;
    expect(bgOldSnap.historyGap).toBe(true);
    const gap = bgOldSnap.items[0]!;
    expect(gap.kind).toBe("gap");
    if (gap.kind === "gap") {
      expect(gap.omittedItems).toBeGreaterThan(0);
      expect(gap.evictedTools[0]?.title).toBe("Read config.json");
    }

    // Active turn + pending interaction on bgBusy are protected from eviction
    const tBusy = store.beginTurn({
      sessionKey: bgBusy,
      userText: "busy-prompt",
    });
    store.registerInteraction({
      sessionKey: bgBusy,
      interaction: {
        type: "permission",
        sessionId: "bg-busy",
        turnId: tBusy.turnId,
        title: "Approve write",
        options: [{ id: "allow", name: "Allow", kind: "allow_once" }],
      },
    });
    expect(store.getSessionSnapshot(bgBusy)!.pendingInteractions).toHaveLength(
      1,
    );

    // Sent image previews > maxSentImagePreviews (2) revoke oldest blob: URL FIFO while keeping message text
    const revoked: string[] = [];
    for (let idx = 1; idx <= 3; idx += 1) {
      store.composer.setText(activeSk, `Image msg ${idx}`);
      store.composer.addAttachment(activeSk, {
        id: `img-${idx}`,
        name: `p${idx}.png`,
        mimeType: "image/png",
        byteLength: 900,
        previewUrl: `blob:https://example.test/${idx}`,
        revokePreview: () => revoked.push(`img-${idx}`),
      });
      store.composer.beginSend(activeSk);
      const started = store.beginTurn({
        sessionKey: activeSk,
        userText: `Image msg ${idx}`,
        attachments: store.composer.getSnapshot(activeSk).attachments,
      });
      store.composer.commitSend(activeSk, started.userMessageId!);
      store.settleTurn({
        sessionKey: activeSk,
        turnId: started.turnId,
        status: "completed",
      });
    }
    expect(revoked).toEqual(["img-1"]);

    store.destroy();
    // Remaining tracked previews are revoked on destroy()
    expect(new Set(revoked)).toEqual(new Set(["img-1", "img-2", "img-3"]));
  });

  it("stitches split UTF-16 surrogate pairs, bumps contentRevision on sliding truncation, pre-slices large collections, and flushes hidden-tab updates within the retention window", () => {
    // 1. Split surrogate pair across two appends stitches into 2 UTF-16 code units cleanly
    const splitBuf = new TailBuffer({
      maxRetainedChars: 16,
      maxLifetimeChars: 16,
    });
    const rocket = "🚀";
    splitBuf.append(rocket.slice(0, 1));
    splitBuf.append(rocket.slice(1));
    expect(splitBuf.toString()).toBe("🚀");
    expect(splitBuf.length).toBe(2);
    expect(splitBuf.lifetimeChars).toBe(2);
    expect(splitBuf.lifetimeCapped).toBe(false);

    // 2. Sliding-window truncation bumps contentRevision monotonically even when retained length stays constant
    const cappedStore = createConversationStore({
      maxItemsPerSession: 16,
      maxItemChars: 64,
    });
    const sA = cappedStore.createSession({ remoteSessionId: "act-a" });
    cappedStore.beginTurn({ sessionKey: sA, userText: "hi" });
    const msgId = cappedStore.appendMessageDelta({
      sessionKey: sA,
      role: "assistant",
      delta: "a".repeat(64),
    });
    const rev1 = (
      cappedStore.getSessionSnapshot(sA)!.items.find((i) => i.id === msgId) as {
        contentRevision: number;
      }
    ).contentRevision;
    cappedStore.appendMessageDelta({
      sessionKey: sA,
      role: "assistant",
      delta: "b".repeat(16),
    });
    const shift1 = cappedStore
      .getSessionSnapshot(sA)!
      .items.find((i) => i.id === msgId)!;
    const revShift1 = shift1.kind === "message" ? shift1.contentRevision : 0;
    const lenShift1 = shift1.kind === "message" ? shift1.text.length : 0;
    expect(lenShift1).toBeLessThanOrEqual(64);
    expect(revShift1).toBeGreaterThan(rev1);

    cappedStore.appendMessageDelta({
      sessionKey: sA,
      role: "assistant",
      delta: "c".repeat(16),
    });
    const shift2 = cappedStore
      .getSessionSnapshot(sA)!
      .items.find((i) => i.id === msgId)!;
    expect(shift2.kind === "message" ? shift2.text.length : -1).toBe(lenShift1);
    expect(shift2.kind === "message" ? shift2.text.endsWith("c") : false).toBe(
      true,
    );
    expect(
      shift2.kind === "message" ? shift2.contentRevision : 0,
    ).toBeGreaterThan(revShift1);

    // 3. Hard item ceiling holds under 60-tool burst within a single active turn
    for (let i = 0; i < 60; i += 1) {
      cappedStore.upsertToolCall(sA, {
        toolCallId: `tc-burst-${i}`,
        title: `Header ${i}`,
        locations: [`/src/file_${i}.ts`],
      });
    }
    const nonGapItems = cappedStore
      .getSessionSnapshot(sA)!
      .items.filter((it) => it.kind !== "gap");
    expect(nonGapItems.length).toBeLessThanOrEqual(16);

    // 4. Large collections are sliced to 256 items without touching discarded tail elements
    const giantConfigs = Array.from({ length: 300 }, (_, i) => {
      if (i >= 260) {
        return new Proxy(
          {},
          {
            get() {
              throw new Error("Should not read discarded collection tail");
            },
          },
        ) as never;
      }
      return {
        id: `cfg-${i}`,
        name: `Cfg ${i}`,
        type: "boolean" as const,
        currentValue: false,
      };
    });
    cappedStore.setConfigOptions(sA, giantConfigs);
    expect(cappedStore.getSessionSnapshot(sA)!.configOptions).toHaveLength(256);

    // 5. Hidden-tab view delivers all retained dirty items in a single flush
    const unlimitedStore = createConversationStore({
      maxItemsPerSession: 500,
    });
    const sHidden = unlimitedStore.createSession({ remoteSessionId: "hid" });
    let pendingCb = null as (() => void) | null;
    let hydrateCalls = 0;
    let dirtyCount = 0;
    unlimitedStore.attachView({
      scope: { kind: "session", sessionKey: sHidden },
      scheduler: {
        schedule(cb) {
          pendingCb = cb;
          return () => {
            pendingCb = null;
          };
        },
      },
      sink: {
        onHydrate() {
          hydrateCalls += 1;
        },
        onFlush(batch) {
          dirtyCount = batch.dirtyItems.size;
        },
      },
    });
    expect(hydrateCalls).toBe(1);
    for (let i = 0; i < 270; i += 1) {
      unlimitedStore.upsertToolCall(sHidden, {
        toolCallId: `hid-tc-${i}`,
        title: `Tool ${i}`,
      });
    }
    pendingCb?.();
    expect(hydrateCalls).toBe(1);
    expect(dirtyCount).toBe(270);
    for (let i = 270; i < 900; i++) {
      unlimitedStore.upsertToolCall(sHidden, { toolCallId: `hid-tc-${i}` });
    }
    pendingCb?.();
    expect(hydrateCalls).toBe(1);
    expect(dirtyCount).toBe(
      unlimitedStore.getSessionSnapshot(sHidden)?.items.length,
    );

    cappedStore.destroy();
    unlimitedStore.destroy();
  });
});

describe("@pretty-aui/session O(N) StreamingMarkdownBuffer incremental patches & split-invariance", () => {
  it("keeps file links inert by default and recognizes trimmed file destinations only when enabled", () => {
    const link = "[Note](file:///tmp/review.md)";
    expect(tokenizeInlineMarkdown(link)).toEqual([
      { type: "text", text: link },
    ]);
    expect(tokenizeInlineMarkdown(link, { enableFileLinks: true })).toEqual([
      { type: "file-link", label: "Note", uri: "file:///tmp/review.md" },
    ]);
    expect(
      tokenizeInlineMarkdown("[Note]( file:///tmp/review.md)", {
        enableFileLinks: true,
      }),
    ).toEqual([
      { type: "file-link", label: "Note", uri: "file:///tmp/review.md" },
    ]);
    expect(
      tokenizeInlineMarkdown("`" + link + "`", { enableFileLinks: true }),
    ).toEqual([{ type: "code", text: link }]);
    expect(
      tokenizeInlineMarkdown("[blocked](javascript:bad)", {
        enableFileLinks: true,
      }),
    ).toEqual([{ type: "text", text: "[blocked](javascript:bad)" }]);
  });
  it("streams a 32 KiB pipe table row-by-row and 1-char-at-a-time emitting append-table-row & set-table-pending-row patches", () => {
    const rows: string[] = [
      "| Metric | Baseline | Candidate |",
      "| :--- | :---: | ---: |",
    ];
    while (rows.join("\n").length < 33_000) {
      const idx = rows.length - 1;
      rows.push(`| row_${idx} | **${idx * 10}** | \`${idx}ms\` |`);
    }

    const md = new StreamingMarkdownBuffer();
    const t0 = performance.now();
    let rowPatches = 0;
    for (const row of rows) {
      for (const p of md.append(row + "\n")) {
        if (p.op === "append-table-row") rowPatches += 1;
      }
    }
    md.finish();
    expect(performance.now() - t0).toBeLessThan(250);

    expect(rowPatches).toBe(rows.length - 2);
    const table = md.committedBlocks[0]!;
    expect(table.type).toBe("table");
    if (table.type === "table") {
      expect(table.rows.length).toBe(rows.length - 2);
      expect(table.alignments).toEqual(["left", "center", "right"]);
    }

    // Stream a single 1,024-character GFM table row 1 character at a time
    const charTable = new StreamingMarkdownBuffer();
    charTable.append("| Col1 | Col2 |\n| --- | --- |\n");
    const longRow = `| ${"a".repeat(500)} | ${"b".repeat(518)} |\n`;
    let pendingRowPatches = 0;
    for (let i = 0; i < longRow.length; i += 1) {
      for (const p of charTable.append(longRow[i]!)) {
        if (p.op === "set-table-pending-row") pendingRowPatches += 1;
      }
    }
    charTable.finish();
    expect(pendingRowPatches).toBeGreaterThan(100);
  });

  it("streams 32 KiB of emphasis pairs, adversarial unclosed delimiters, and 200 code fences in bounded linear time", () => {
    const t0 = performance.now();

    const emphasisDoc = "*a* ".repeat(8_200) + "\n";
    const mdEm = new StreamingMarkdownBuffer();
    for (let i = 0; i < emphasisDoc.length; i += 17) {
      mdEm.append(emphasisDoc.slice(i, i + 17));
    }
    mdEm.finish();
    expect(mdEm.committedBlocks).toHaveLength(1);

    const adversarial = "[a *b ~c ".repeat(3_800) + "\n";
    const mdAdv = new StreamingMarkdownBuffer();
    for (let i = 0; i < adversarial.length; i += 7) {
      mdAdv.append(adversarial.slice(i, i + 7));
    }
    mdAdv.finish();
    expect(mdAdv.committedBlocks).toHaveLength(1);

    const fences = Array.from(
      { length: 200 },
      (_, i) => `\`\`\`ts\nconst x${i} = ${i};\n\`\`\``,
    ).join("\n\n");
    const mdCode = new StreamingMarkdownBuffer();
    let appendCodeCount = 0;
    for (let i = 0; i < fences.length; i += 13) {
      for (const p of mdCode.append(fences.slice(i, i + 13))) {
        if (p.op === "append-code") appendCodeCount += 1;
      }
    }
    mdCode.finish();
    expect(appendCodeCount).toBeGreaterThan(150);
    expect(mdCode.committedBlocks).toHaveLength(200);
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it("produces identical committed AST across 1-chunk, every split index, and 1-UTF-16-unit chunks with raw HTML kept literal", () => {
    const sample = [
      "# Heading *One*",
      "",
      "Paragraph with **bold**, *em*, ~~strike~~, ``code ` span``, [Link](https://example.com), [[Note#Sec|Alias]], and <script>alert(1)</script>.",
      "",
      "| Col A | Col B |",
      "| :--- | ---: |",
      "| **1** | `two` |",
      "",
      "```js",
      "const fn = () => `hello`;",
      "```",
      "",
      "- first *item*",
      "- second **item**",
      "",
      "> quoted [[Target]]",
    ].join("\n");

    const single = new StreamingMarkdownBuffer({ enableWikilinks: true });
    single.append(sample);
    single.finish();
    const expectedAst = single.committedBlocks;

    const para = expectedAst[1]!;
    expect(para.type).toBe("paragraph");
    if (para.type === "paragraph") {
      const flatText = JSON.stringify(para.inlines);
      expect(flatText).toContain("<script>alert(1)</script>");
    }

    for (let split = 1; split < sample.length; split += 1) {
      const twoChunk = new StreamingMarkdownBuffer({ enableWikilinks: true });
      twoChunk.append(sample.slice(0, split));
      twoChunk.append(sample.slice(split));
      twoChunk.finish();
      expect(twoChunk.committedBlocks).toEqual(expectedAst);
    }

    const charByChar = new StreamingMarkdownBuffer({ enableWikilinks: true });
    for (let i = 0; i < sample.length; i += 1) {
      charByChar.append(sample[i]!);
    }
    charByChar.finish();
    expect(charByChar.committedBlocks).toEqual(expectedAst);
  });

  it("clamps adversarial CSI G cursor jumps to MAX_ANSI_COLUMNS and tracks TailBuffer epoch across replace/clear", () => {
    const lines = parseAnsiText("\u001b[999999999GX");
    expect(lines).toHaveLength(1);
    const lineText = lines[0]!.spans.map((s) => s.text).join("");
    expect(lineText.length).toBeLessThanOrEqual(MAX_ANSI_COLUMNS + 1);

    const term = createAnsiTerminalBuffer({ maxLines: 10 });
    term.append("hello\u001b[999999999G!\n");
    const snap = term.snapshot();
    expect(snap.lines).toHaveLength(1);
    expect(
      snap.lines[0]!.spans.reduce((n, s) => n + s.text.length, 0),
    ).toBeLessThanOrEqual(MAX_ANSI_COLUMNS);

    const buf = new TailBuffer({ maxRetainedChars: 32 });
    buf.append("0123456789".repeat(5));
    expect(buf.epoch).toBe(1);
    expect(buf.streamOffset).toBe(50);
    buf.replace("fresh");
    expect(buf.epoch).toBe(2);
    expect(buf.streamOffset).toBe(5);
    buf.clear();
    expect(buf.epoch).toBe(3);
    expect(buf.streamOffset).toBe(0);

    // Repeated authoritative replace() snapshots start a fresh lifetime epoch and never cumulatively starve output
    const snapBuf = new TailBuffer({
      maxRetainedChars: 262_144,
      maxLifetimeChars: 1_048_576,
    });
    const chunk200k = "x".repeat(200_000);
    for (let round = 0; round < 7; round += 1) {
      snapBuf.replace(chunk200k);
      expect(snapBuf.toString().length).toBe(200_000);
      expect(snapBuf.lifetimeCapped).toBe(false);
    }
    snapBuf.replace("");
    expect(snapBuf.lifetimeChars).toBe(0);
    expect(snapBuf.lifetimeCapped).toBe(false);
  });

  it("enforces aggregate maxCharsPerSession across items and preserves snapshot items reference across draft edits", () => {
    const store = createConversationStore({
      maxItemsPerSession: 100,
      maxCharsPerSession: 1_000,
      maxItemChars: 600,
    });
    const sk = store.createSession({ remoteSessionId: "s-char-budget" });

    store.beginTurn({
      sessionKey: sk,
      turnId: "t1",
      userText: "u".repeat(450),
    });
    store.settleTurn({ sessionKey: sk, turnId: "t1", status: "completed" });
    store.beginTurn({
      sessionKey: sk,
      turnId: "t2",
      userText: "v".repeat(450),
    });
    store.settleTurn({ sessionKey: sk, turnId: "t2", status: "completed" });
    store.beginTurn({
      sessionKey: sk,
      turnId: "t3",
      userText: "w".repeat(450),
    });
    store.settleTurn({ sessionKey: sk, turnId: "t3", status: "completed" });

    const snapBeforeDraft = store.getSessionSnapshot(sk)!;
    // Aggregate 1,350 chars > 1,000 maxCharsPerSession -> oldest turn t1 evicted with historyGap!
    expect(snapBeforeDraft.historyGap).toBe(true);
    const retainedTextLen = snapBeforeDraft.items.reduce(
      (sum, it) => sum + (it.kind === "message" ? it.text.length : 0),
      0,
    );
    expect(retainedTextLen).toBeLessThanOrEqual(1_000);

    // Repeated getSessionSnapshot returns identical cached SessionSnapshot reference
    expect(store.getSessionSnapshot(sk)).toBe(snapBeforeDraft);

    // Draft-only mutation rebuilds composer snapshot while preserving items/notices/turns references for O(1) ProcessProjectionCache hits
    store.composer.setText(
      sk,
      "typing draft without touching transcript items",
    );
    const snapAfterDraft = store.getSessionSnapshot(sk)!;
    expect(snapAfterDraft).not.toBe(snapBeforeDraft);
    expect(snapAfterDraft.composer.text).toBe(
      "typing draft without touching transcript items",
    );
    expect(snapAfterDraft.items).toBe(snapBeforeDraft.items);
    expect(snapAfterDraft.notices).toBe(snapBeforeDraft.notices);
    expect(snapAfterDraft.turns).toBe(snapBeforeDraft.turns);
    store.destroy();
  });

  it("strips sent attachment dataBase64 from retained transcript items, memoizes pinned-turn snapshots, guards no-op replaceMessageText, and freezes committedBlocks", () => {
    // 1. Incremental TailBuffer string cache stays coherent across appends and sliding drops (min window = 16)
    const incBuf = new TailBuffer({ maxRetainedChars: 16 });
    incBuf.append("abcd");
    expect(incBuf.toString()).toBe("abcd");
    incBuf.append("efgh");
    expect(incBuf.toString()).toBe("abcdefgh");
    incBuf.append("ijklmnopqrst");
    expect(incBuf.toString()).toBe("efghijklmnopqrst");

    // 2. Sent attachment dataBase64 is stripped from retained transcript items while previewUrl survives
    const store = createConversationStore({
      maxItemsPerSession: 50,
      maxCharsPerSession: 5_000,
    });
    const sk = store.createSession({ remoteSessionId: "s-review-invariants" });
    store.beginTurn({
      sessionKey: sk,
      turnId: "t-pin",
      userText: "Inspect diagram",
      attachments: [
        {
          id: "att-1",
          kind: "image",
          name: "arch.png",
          mimeType: "image/png",
          byteLength: 4096,
          dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAUA",
          previewUrl: "blob:http://localhost/arch-preview",
          width: 320,
          height: 200,
        },
      ],
    });
    const pinned1 = store.getSessionSnapshot(sk, "t-pin")!;
    const pinned2 = store.getSessionSnapshot(sk, "t-pin")!;
    expect(pinned2).toBe(pinned1);
    const userMsg = pinned1.items.find(
      (it) => it.kind === "message" && it.role === "user",
    );
    expect(userMsg?.kind).toBe("message");
    if (userMsg?.kind === "message") {
      expect(userMsg.attachments?.[0]?.previewUrl).toBe(
        "blob:http://localhost/arch-preview",
      );
      expect(userMsg.attachments?.[0]?.dataBase64).toBeUndefined();
    }

    // 3. replaceMessageText short-circuits without bumping mutationSeq or contentRevision on identical resend
    const msgId = store.replaceMessageText({
      sessionKey: sk,
      role: "assistant",
      turnId: "t-pin",
      text: "Stable response",
      streaming: false,
    })!;
    const seqAfterFirst = store.mutationSeq;
    const snapAfterFirst = store.getSessionSnapshot(sk, "t-pin")!;
    expect(snapAfterFirst).not.toBe(pinned1);
    const revAfterFirst = (
      snapAfterFirst.items.find((it) => it.id === msgId) as
        { contentRevision: number } | undefined
    )?.contentRevision;

    store.replaceMessageText({
      sessionKey: sk,
      role: "assistant",
      turnId: "t-pin",
      text: "Stable response",
      streaming: false,
    });
    expect(store.mutationSeq).toBe(seqAfterFirst);
    expect(store.getSessionSnapshot(sk, "t-pin")).toBe(snapAfterFirst);
    expect(
      (
        store
          .getSessionSnapshot(sk, "t-pin")!
          .items.find((it) => it.id === msgId) as
          { contentRevision: number } | undefined
      )?.contentRevision,
    ).toBe(revAfterFirst);
    store.destroy();

    // 4. StreamingMarkdownBuffer.committedBlocks is frozen against external mutation
    const md = new StreamingMarkdownBuffer();
    md.append("Hello **world**\n\n");
    expect(Object.isFrozen(md.committedBlocks)).toBe(true);
    expect(() => {
      (md.committedBlocks as unknown as unknown[]).push(null);
    }).toThrow();

    // 5. Fast SGR stripAnsi and cell-replay stripAnsi agree
    expect(stripAnsi("\u001b[32mPASS\u001b[0m\r\nDone")).toBe("PASS\nDone");
    expect(stripAnsi("10%\r100%")).toBe("100%");
  });

  it("enforces tool presentation retention budgets, question clamping/redaction, supplementary dedup, submitting interaction timer guard, surrogate replace trimming, abortSend epoch, and monotonic stateRevision", async () => {
    // 1. TailBuffer.replace trailing high surrogate + whole-chunk drop never exposes a leading lone low surrogate
    const surrBuf = new TailBuffer({ maxRetainedChars: 16 });
    surrBuf.replace("abc\ud83d");
    surrBuf.append("\ude00defghijklmnop");
    const surrStr = surrBuf.toString();
    expect(surrStr.length).toBeLessThanOrEqual(16);
    expect(
      surrStr.charCodeAt(0) < 0xdc00 || surrStr.charCodeAt(0) > 0xdfff,
    ).toBe(true);

    // 2. Existing-tool presentation updates enforce maxToolOutputChars & maxCharsPerSession, dedup supplementary, clear stale rawStatus, and clamp/redact questions
    const store = createConversationStore({
      maxItemsPerSession: 64,
      maxCharsPerSession: 1_200,
      maxToolOutputChars: 512,
    });
    const sk = store.createSession({ remoteSessionId: "s-tool-budget" });

    store.beginTurn({
      sessionKey: sk,
      turnId: "t-old",
      userText: "x".repeat(500),
    });
    store.settleTurn({ sessionKey: sk, turnId: "t-old", status: "completed" });

    store.beginTurn({ sessionKey: sk, turnId: "t-cur", userText: "edit" });
    store.upsertToolCall(sk, {
      toolCallId: "tc-diff",
      turnId: "t-cur",
      title: "Edit file",
      status: "in_progress",
      rawStatus: "awaiting_sandbox",
      supplementary: [{ kind: "location", path: "/a.ts", line: 10 }],
    });
    const callerQuestions = [
      {
        id: "q1",
        header: "H".repeat(200),
        question: "Q".repeat(6_000),
        answerSummary: "secret-token",
        redacted: true,
      },
    ];
    store.upsertToolCall(sk, {
      toolCallId: "tc-diff",
      turnId: "t-cur",
      status: "completed",
      presentation: {
        kind: "diff",
        path: "/a.ts",
        oldText: "o".repeat(2_000),
        newText: "n".repeat(2_000),
      },
      supplementary: [{ kind: "location", path: "/a.ts", line: 10 }],
    });

    const snapAfterDiff = store.getSessionSnapshot(sk)!;
    // Aggregate retainedChars exceeded 1,200 on existing-tool update -> evicted t-old!
    expect(snapAfterDiff.historyGap).toBe(true);
    const diffTool = snapAfterDiff.items.find(
      (it) => it.kind === "tool" && it.toolCallId === "tc-diff",
    );
    expect(diffTool?.kind).toBe("tool");
    if (diffTool?.kind === "tool") {
      expect(diffTool.rawStatus).toBeUndefined();
      expect(diffTool.supplementary).toHaveLength(1);
      expect(diffTool.presentation.kind).toBe("diff");
      if (diffTool.presentation.kind === "diff") {
        expect(diffTool.presentation.oldText?.length).toBe(512);
        expect(diffTool.presentation.newText.length).toBe(512);
      }
    }

    store.upsertToolCall(sk, {
      toolCallId: "tc-q",
      turnId: "t-cur",
      status: "completed",
      presentation: {
        kind: "question",
        questions: callerQuestions,
      },
    });
    callerQuestions[0]!.question = "MUTATED_BY_CALLER";
    const qTool = store
      .getSessionSnapshot(sk)!
      .items.find((it) => it.kind === "tool" && it.toolCallId === "tc-q");
    if (qTool?.kind === "tool" && qTool.presentation.kind === "question") {
      expect(qTool.presentation.questions[0]?.question.length).toBe(2_048);
      expect(qTool.presentation.questions[0]?.answerSummary).toBeUndefined();
    }

    // 3. Plain abortSend bumps draftEpoch; addAttachment enforces image dimension caps
    const epochBefore = store.composer.getSnapshot(sk).draftEpoch;
    store.composer.setText(sk, "hello");
    store.composer.beginSend(sk);
    store.composer.abortSend(sk);
    expect(store.composer.getSnapshot(sk).draftEpoch).toBeGreaterThan(
      epochBefore,
    );
    expect(() =>
      store.composer.addAttachment(sk, {
        kind: "image",
        name: "huge.png",
        mimeType: "image/png",
        byteLength: 128,
        width: 99_999,
        height: 99_999,
      }),
    ).toThrow(/dimensions|pixels|budget/i);

    // 4. resumeInteractionTimer refuses to arm expiry while async onRespondInteraction is submitting
    let resolveSubmit!: () => void;
    const asyncStore = createConversationStore({
      onRespondInteraction: () =>
        new Promise<void>((r) => {
          resolveSubmit = r;
        }),
    });
    const ask = asyncStore.createSession({ remoteSessionId: "s-sub-guard" });
    asyncStore.registerInteraction({
      sessionKey: ask,
      interaction: {
        id: "int-sub",
        sessionId: "s-sub-guard",
        turnId: "t1",
        type: "permission",
        title: "Approve",
        deadlineAtMs: Date.now() + 500,
        options: [{ id: "ok", name: "OK", kind: "allow_once" }],
      },
    });
    asyncStore.respondInteraction({
      sessionKey: ask,
      interactionId: "int-sub",
      resolution: {
        type: "permission",
        decision: { outcome: "selected", optionId: "ok" },
      },
    });
    expect(asyncStore.pauseInteractionTimer(ask, "int-sub")).toBe(false);
    expect(asyncStore.resumeInteractionTimer(ask, "int-sub")).toBe(false);
    resolveSubmit();
    await Promise.resolve();
    asyncStore.destroy();

    // 5. HarnessTranscriptAdapter rejects same-epoch stateRevision regression even when cursor advances
    const adapter = createHarnessTranscriptAdapter({
      sessionId: "s-rev-guard",
      store,
      sessionKey: sk,
    });
    expect(
      adapter.applyTranscriptPage({
        status: "live",
        epochId: "ep-1",
        stateRevision: 10,
        session: {
          sessionId: "s-rev-guard",
          state: "running",
        },
        cursor: 5,
        events: [],
        turns: [],
        pendingRequests: [],
      }).stale,
    ).toBeUndefined();
    expect(
      adapter.applyTranscriptPage({
        status: "live",
        epochId: "ep-1",
        stateRevision: 3,
        session: {
          sessionId: "s-rev-guard",
          state: "idle",
        },
        cursor: 6,
        events: [],
        turns: [],
        pendingRequests: [],
      }).stale,
    ).toBe(true);
    expect(adapter.getSnapshot().cursor).toBe(5);

    store.destroy();
  });
});

describe("@pretty-aui/session review regressions (#11, #15)", () => {
  const sumSnapshotChars = (
    items: ReturnType<
      ReturnType<typeof createConversationStore>["getSessionSnapshot"]
    > extends infer S
      ? S extends { items: infer I }
        ? I
        : never
      : never,
  ): number => {
    let total = 0;
    const walkTool = (t: Extract<(typeof items)[number], { kind: "tool" }>) => {
      total +=
        t.outputText.length + t.title.length + (t.inputText?.length ?? 0);
      for (const loc of t.locations) total += loc.length;
      for (const child of t.subCalls) walkTool(child);
    };
    for (const item of items) {
      if (item.kind === "message") total += item.text.length;
      else if (item.kind === "plan") {
        for (const e of item.entries) total += e.content.length;
      } else if (item.kind === "tool") {
        walkTool(item);
      }
    }
    return total;
  };

  it("#11 enforces maxCharsPerSession across recursive tool subcall trees, wide single roots, and protected pending-interaction roots", () => {
    // 1. Exact reproduction: maxCharsPerSession: 256, parent 220 output chars + nested child 220 output chars
    const store = createConversationStore({
      maxCharsPerSession: 256,
      maxToolOutputChars: 256,
    });
    const sk = store.createSession({ remoteSessionId: "s-rec-budget" });
    store.beginTurn({ sessionKey: sk, turnId: "t1" });
    store.upsertToolCall(sk, {
      toolCallId: "p",
      turnId: "t1",
      title: "p",
      status: "completed",
      outputText: "A".repeat(220),
    });
    store.upsertToolCall(sk, {
      toolCallId: "c",
      parentCallId: "p",
      turnId: "t1",
      title: "c",
      status: "completed",
      outputText: "B".repeat(220),
    });

    const snap1 = store.getSessionSnapshot(sk)!;
    expect(snap1.historyGap).toBe(true);
    expect(snap1.items[0]?.kind).toBe("gap");
    expect(sumSnapshotChars(snap1.items)).toBeLessThanOrEqual(256);

    // 2. Active in-progress parent (220) + active child (220) trims older tail without losing root or exceeding 256
    const activeSk = store.createSession({ remoteSessionId: "s-active-root" });
    store.beginTurn({ sessionKey: activeSk, turnId: "ta" });
    store.upsertToolCall(activeSk, {
      toolCallId: "ap",
      turnId: "ta",
      title: "ap",
      status: "in_progress",
      outputText: "P".repeat(220),
    });
    store.upsertToolCall(activeSk, {
      toolCallId: "ac",
      parentCallId: "ap",
      turnId: "ta",
      title: "ac",
      status: "in_progress",
      outputText: "C".repeat(220),
    });
    const activeSnap = store.getSessionSnapshot(activeSk)!;
    expect(activeSnap.historyGap).toBe(true);
    expect(sumSnapshotChars(activeSnap.items)).toBeLessThanOrEqual(256);

    // 3. Wide single root + protected pending-interaction root survives while older descendants compact
    const wideStore = createConversationStore({
      maxCharsPerSession: 600,
      maxToolOutputChars: 256,
    });
    const wsk = wideStore.createSession({ remoteSessionId: "s-wide" });
    wideStore.beginTurn({ sessionKey: wsk, turnId: "tw", userText: "old" });
    wideStore.settleTurn({
      sessionKey: wsk,
      turnId: "tw",
      status: "completed",
    });

    wideStore.beginTurn({ sessionKey: wsk, turnId: "t-prot" });
    wideStore.registerInteraction({
      sessionKey: wsk,
      interaction: {
        id: "int-prot",
        sessionId: "s-wide",
        turnId: "t-prot",
        type: "permission",
        title: "Keep protected turn",
        options: [{ id: "ok", name: "OK", kind: "allow_once" }],
      },
    });
    wideStore.upsertToolCall(wsk, {
      toolCallId: "root",
      turnId: "t-prot",
      title: "agent",
      status: "in_progress",
    });
    for (let i = 0; i < 12; i += 1) {
      wideStore.upsertToolCall(wsk, {
        toolCallId: `sub_${i}`,
        parentCallId: "root",
        turnId: "t-prot",
        title: `s${i}`,
        status: i < 10 ? "completed" : "in_progress",
        outputText: "X".repeat(120),
      });
    }
    const wideSnap = wideStore.getSessionSnapshot(wsk)!;
    expect(wideSnap.historyGap).toBe(true);
    expect(wideSnap.pendingInteractions).toHaveLength(1);
    expect(
      wideSnap.items.some((i) => i.kind === "tool" && i.toolCallId === "root"),
    ).toBe(true);
    expect(sumSnapshotChars(wideSnap.items)).toBeLessThanOrEqual(600);

    wideStore.destroy();
    store.destroy();
  });

  it("#15 balances trailing URL parentheses in O(n) single pass and commits definitive fence language across every split of ~~~python / ```python", () => {
    // 1. Balanced nested URLs + punctuation + linear O(n) scaling on 16,000 unmatched ')'
    expect(
      tokenizeInlineMarkdown(
        "See (https://example.com/a(b)c(d)). Also https://a.com/x(1)))!",
      ),
    ).toEqual([
      { type: "text", text: "See (" },
      {
        type: "link",
        label: "https://example.com/a(b)c(d)",
        href: "https://example.com/a(b)c(d)",
      },
      { type: "text", text: "). Also " },
      {
        type: "link",
        label: "https://a.com/x(1)",
        href: "https://a.com/x(1)",
      },
      { type: "text", text: "))!" },
    ]);

    const t0 = performance.now();
    const hugeParenTokens = tokenizeInlineMarkdown(
      `https://a.com/${")".repeat(16_000)}`,
    );
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(100);
    expect(hugeParenTokens).toEqual([
      { type: "link", label: "https://a.com/", href: "https://a.com/" },
      { type: "text", text: ")".repeat(16_000) },
    ]);

    // 2. Split opening fence: "~~~p" -> "ython\nprint(1)\n~~~" never emits premature code language "p" and commits "python"
    const splitFence = new StreamingMarkdownBuffer();
    const p1 = splitFence.append("~~~p");
    expect(
      p1.some((p) => p.op === "upsert-block" && p.block.type === "code"),
    ).toBe(false);
    const p2 = splitFence.append("ython\nprint(1)\n~~~");
    const firstCodePatch = p2.find(
      (p) => p.op === "upsert-block" && p.block.type === "code",
    );
    expect(
      firstCodePatch?.op === "upsert-block" &&
        firstCodePatch.block.type === "code"
        ? firstCodePatch.block.language
        : "",
    ).toBe("python");
    const liveSnap = splitFence.getBlocksSnapshot();
    expect(liveSnap[0]).toMatchObject({
      type: "code",
      language: "python",
      code: "print(1)\n",
    });
    splitFence.finish();
    expect(splitFence.committedBlocks[0]).toMatchObject({
      type: "code",
      language: "python",
      code: "print(1)\n",
      closed: true,
    });

    // Every split position across tilde and backtick fences + unclosed EOF fence
    for (const doc of [
      "~~~python\nx = 1\n~~~",
      '```python title="demo"\nx = 1\n```',
      "~~~python",
    ]) {
      const ref = new StreamingMarkdownBuffer();
      ref.append(doc);
      ref.finish();
      for (let k = 1; k < doc.length; k += 1) {
        const cur = new StreamingMarkdownBuffer();
        cur.append(doc.slice(0, k));
        cur.append(doc.slice(k));
        cur.finish();
        expect(cur.committedBlocks).toEqual(ref.committedBlocks);
      }
    }
  });
});
