import { describe, expect, it } from "vitest";
import {
  StreamingMarkdownBuffer,
  TailBuffer,
  createConversationStore,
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

  it("stitches split UTF-16 surrogate pairs, bumps contentRevision on sliding truncation, pre-slices large collections, and collapses > 256 hidden-tab dirty items into onHydrate", () => {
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

    // 5. Hidden-tab view exceeding 256 dirty item keys collapses cleanly into a single onHydrate
    const unlimitedStore = createConversationStore({
      maxItemsPerSession: 500,
    });
    const sHidden = unlimitedStore.createSession({ remoteSessionId: "hid" });
    let pendingCb = null as (() => void) | null;
    let hydrateCalls = 0;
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
        onFlush() {},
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
    expect(hydrateCalls).toBe(2);

    cappedStore.destroy();
    unlimitedStore.destroy();
  });
});

describe("@pretty-aui/session O(N) StreamingMarkdownBuffer incremental patches & split-invariance", () => {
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
});
