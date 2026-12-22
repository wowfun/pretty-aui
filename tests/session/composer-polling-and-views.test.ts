import { describe, expect, it, vi } from "vitest";
import {
  createCardStore,
  createConversationStore,
  createElicitationFormModel,
  createHarnessTranscriptAdapter,
  createProcessProjectionCache,
  createStreamingMarkdownBuffer,
  projectSessionTrajectory,
  projectSessionTurns,
  type FrameScheduler,
  type LifecycleEvent,
  type StoreHeaderSnapshot,
  type ViewFlushBatch,
} from "@pretty-aui/session";

describe("@pretty-aui/session composer draftEpoch race fences", () => {
  it("aborts in-flight composerActions on Send and rejects late resolutions without mutating the next draft", async () => {
    const store = createConversationStore();
    const events: LifecycleEvent[] = [];
    store.onLifecycle((e) => events.push(e));
    const sk = store.createSession({ remoteSessionId: "s-race" });

    store.composer.setText(sk, "Explain this chart");

    let capturedSignal: AbortSignal | undefined;
    let resolvePicker!: (val: string) => void;
    const actionPromise = store.runComposerAction(sk, ({ signal }) => {
      capturedSignal = signal;
      return new Promise<string>((res) => {
        resolvePicker = res;
      });
    });

    // User clicks Send while picker action is still open!
    store.composer.beginSend(sk);
    expect(capturedSignal?.aborted).toBe(true);

    // Starting a new composerAction while locked is rejected immediately
    await expect(
      store.runComposerAction(sk, async () => "blocked"),
    ).rejects.toMatchObject({ code: "COMPOSER_LOCKED" });

    // Dispatch completes and consumes draft -> draftEpoch increments 1 -> 2
    const started = store.beginTurn({
      sessionKey: sk,
      userText: "Explain this chart",
    });
    store.composer.commitSend(sk, started.userMessageId!);
    expect(store.composer.getSnapshot(sk).draftEpoch).toBe(2);

    // User begins typing their NEXT turn's draft
    store.composer.setText(sk, "Fresh follow-up question");

    // Late resolution from the old picker arrives ignoring signal.aborted!
    resolvePicker("Reference: Run #42");
    const applied = await actionPromise;
    expect(applied).toBe(false);

    // Next draft MUST remain completely untouched and COMPOSER_ACTION_STALE diagnostic MUST fire!
    expect(store.composer.getSnapshot(sk).text).toBe(
      "Fresh follow-up question",
    );
    expect(events).toContainEqual({
      type: "diagnostic",
      code: "COMPOSER_ACTION_STALE",
      sessionKey: sk,
    });

    store.destroy();
  });

  it("allows keystroke edits, session switching, and session deletion during pending composerActions cleanly", async () => {
    const store = createConversationStore();
    const sk1 = store.createSession({ remoteSessionId: "s1" });
    const sk2 = store.createSession({ remoteSessionId: "s2" });

    store.composer.setText(sk1, "Initial");
    let resolve1!: (v: string) => void;
    const p1 = store.runComposerAction(
      sk1,
      () => new Promise<string>((r) => (resolve1 = r)),
    );

    // User keeps typing in sk1 (draftEpoch stays 1) and switches to sk2
    store.composer.setText(sk1, "Initial edited");
    store.selectSession(sk2);

    resolve1("Ref: metric_a");
    expect(await p1).toBe(true);
    expect(store.composer.getSnapshot(sk1).text).toBe(
      "Initial edited\n\nRef: metric_a",
    );

    // Action pending when session is deleted
    let resolve2!: (v: string) => void;
    const p2 = store.runComposerAction(
      sk2,
      () => new Promise<string>((r) => (resolve2 = r)),
    );
    store.removeSession(sk2);
    resolve2("Late text for deleted session");
    expect(await p2).toBe(false);

    store.destroy();
  });
});

describe("@pretty-aui/session Harness polling reconciliation, UTF-16 slices & view attachment", () => {
  it("handles offset === 0 replacement, astral UTF-16 slices, seq dedup, epoch/rewind resets, turnsOmitted, and pinned-card approval isolation", () => {
    const store = createConversationStore();
    const sk = store.createSession({ remoteSessionId: "h-1" });
    const adapter = createHarnessTranscriptAdapter({
      sessionId: "h-1",
      scope: { kind: "card", pinnedTurnId: "t-1" },
      store,
      sessionKey: sk,
    });

    // 1. Initial page with turn-1 + approval for turn-1 AND approval for newer turn-2
    const res1 = adapter.applyTranscriptPage({
      status: "live",
      session: { sessionId: "h-1", state: "requires_action" },
      cursor: 10,
      turnsVersion: "1:epochA",
      events: [
        {
          seq: 1,
          timestamp: 100,
          turnId: "t-1",
          payload: {
            type: "turn_started",
            turnId: "t-1",
            promptPreview: "Review PR",
          },
        },
        {
          seq: 2,
          timestamp: 101,
          turnId: "t-1",
          payload: { type: "text_delta", text: "Checking " },
        },
      ],
      turns: [
        {
          turnId: "t-1",
          turnNumber: 1,
          origin: "parent",
          promptText: "Review PR",
          startedAt: 100,
        },
      ],
      pendingRequests: [
        {
          requestId: "req-t1",
          sessionId: "h-1",
          turnId: "t-1",
          kind: "permission",
          title: "Read diff",
          options: [{ optionId: "ok", label: "Allow", kind: "allow_once" }],
        },
        {
          requestId: "req-t2",
          sessionId: "h-1",
          turnId: "t-2",
          kind: "permission",
          title: "Delete prod DB",
          options: [{ optionId: "ok", label: "Allow", kind: "allow_once" }],
        },
      ],
    });

    expect(res1.appliedEventsCount).toBe(2);
    // Pinned card for `t-1` MUST isolate out `req-t2`!
    expect(
      adapter.getSnapshot().pendingRequests.map((r) => r.requestId),
    ).toEqual(["req-t1"]);
    expect(
      store.getSessionSnapshot(sk)!.pendingInteractions.map((i) => i.id),
    ).toEqual(["req-t1"]);

    // 2. UTF-16 output slices with astral emoji ("😀" = length 2 in UTF-16!)
    const s0 = adapter.appendTurnOutputSlice({
      turnId: "t-1",
      offset: 0,
      slice: "Hi 😀", // length = 3 + 2 = 5 UTF-16 code units
    });
    expect(s0).toEqual({ applied: true, currentLength: 5, nextOffset: 5 });

    // Wrong offset rejected
    expect(
      adapter.appendTurnOutputSlice({
        turnId: "t-1",
        offset: 6, // UTF-8 byte length would have been 7; mismatch rejected!
        slice: "!",
      }).applied,
    ).toBe(false);

    // Exact UTF-16 length (5) appends cleanly
    expect(
      adapter.appendTurnOutputSlice({
        turnId: "t-1",
        offset: 5,
        slice: " done",
      }),
    ).toEqual({ applied: true, currentLength: 10, nextOffset: 10 });

    // offset === 0 replaces cleanly!
    expect(
      adapter.appendTurnOutputSlice({
        turnId: "t-1",
        offset: 0,
        slice: "Replaced output",
      }),
    ).toEqual({ applied: true, currentLength: 15, nextOffset: 15 });

    // 3. Incremental page with overlapping `seq <= 10` + `turnsOmitted: true` preserves turns & outputText
    const res2 = adapter.applyTranscriptPage(
      {
        status: "live",
        cursor: 12,
        turnsVersion: "1:epochA",
        turnsOmitted: true,
        events: [
          {
            seq: 2,
            timestamp: 101,
            turnId: "t-1",
            payload: { type: "text_delta", text: "DUPLICATE" },
          },
          {
            seq: 12,
            timestamp: 105,
            turnId: "t-1",
            payload: { type: "status_note", text: "Finished lint" },
          },
        ],
        turns: [],
        pendingRequests: [],
      },
      10,
    );
    expect(res2.appliedEventsCount).toBe(1);
    expect(adapter.getSnapshot().turns[0]?.outputText).toBe("Replaced output");

    // 4. Epoch change (`1:epochB`) at fixed cursor triggers reset & requests reload from afterSeq: 0
    const resEpochReset = adapter.applyTranscriptPage(
      {
        status: "live",
        cursor: 12,
        turnsVersion: "1:epochB",
        turnsOmitted: true,
        events: [],
        turns: [],
        pendingRequests: [],
      },
      12,
    );
    expect(resEpochReset.resetTriggered).toBe(true);
    expect(resEpochReset.needsReloadFromZero).toBe(true);
    expect(resEpochReset.nextAfterSeq).toBe(0);

    // 5. Expired session halts polling
    const resExpired = adapter.applyTranscriptPage(
      {
        status: "expired",
        cursor: 0,
        events: [],
        turns: [],
        pendingRequests: [],
      },
      0,
    );
    expect(resExpired.shouldContinuePolling).toBe(false);
    expect(store.getSessionSnapshot(sk)?.phase).toBe("expired");

    store.destroy();
  });

  it("coalesces 500 rapid mutations under a frozen FrameScheduler into a single flush and supports setScope/detach", () => {
    const store = createConversationStore();
    const sk1 = store.createSession({ remoteSessionId: "v-1" });
    const sk2 = store.createSession({ remoteSessionId: "v-2", select: false });

    let pendingFrame: (() => void) | null = null;
    let scheduleCalls = 0;
    const frozenScheduler: FrameScheduler = {
      schedule(cb) {
        scheduleCalls += 1;
        pendingFrame = cb;
        return () => {
          if (pendingFrame === cb) pendingFrame = null;
        };
      },
    };

    const hydrates: (string | null)[] = [];
    const flushes: ViewFlushBatch[] = [];

    const handle = store.attachView({
      scope: { kind: "active-session" },
      scheduler: frozenScheduler,
      sink: {
        onHydrate(session) {
          hydrates.push(session?.sessionKey ?? null);
        },
        onFlush(batch) {
          flushes.push(batch);
        },
      },
    });

    expect(hydrates).toEqual([sk1]);

    store.beginTurn({ sessionKey: sk1, turnId: "t1", userText: "Go" });
    let msgId = "";
    for (let i = 0; i < 500; i += 1) {
      msgId = store.appendMessageDelta({
        sessionKey: sk1,
        role: "assistant",
        delta: "w",
      });
    }

    // Only ONE frame callback was scheduled across all 500 token appends!
    expect(scheduleCalls).toBe(1);
    expect(flushes).toHaveLength(0);

    // Wake frozen scheduler once -> converges to full 500-char string in 1 flush!
    pendingFrame!();
    expect(flushes).toHaveLength(1);
    expect(flushes[0]!.dirtyItems.has(msgId)).toBe(true);
    expect(flushes[0]!.sessionChromeDirty).toBe(true);
    const msg = flushes[0]!.session?.items.find((it) => it.id === msgId);
    expect(msg?.kind === "message" ? msg.text.length : 0).toBe(500);

    // Switch view scope to sk2 and detach without interrupting sk1's active turn
    handle.setScope({ kind: "session", sessionKey: sk2 });
    expect(hydrates).toEqual([sk1, sk2]);
    handle.detach();
    expect(store.getSessionSnapshot(sk1)?.activeTurnId).toBe("t1");

    // Elicitation schema validation model
    const form = createElicitationFormModel({
      type: "object",
      required: ["repo", "count"],
      properties: {
        repo: { type: "string", title: "Repository" },
        count: { type: "integer", default: 3 },
        tags: { type: "array", items: { enum: ["ui", "perf"] } },
      },
    });
    expect(form.validate().valid).toBe(false);
    expect(form.validate().missingFields).toEqual(["repo"]);
    form.setValue("repo", "pretty-aui");
    form.setValue("tags", ["perf"]);
    const validRes = form.validate();
    expect(validRes.valid).toBe(true);
    expect(validRes.content).toEqual({
      repo: "pretty-aui",
      count: 3,
      tags: ["perf"],
    });

    store.destroy();
  });

  it("isolates duplicate request IDs across sessions, settles CardStore revocations, decodes hagency-kit turnsVersion prefixes, clears store on adapter reset, and hydrates retained event-free turns", async () => {
    // 1. Registering request ID "1" in two sessions keeps both pending and resolves independently
    const store = createConversationStore();
    const skA = store.createSession({ remoteSessionId: "sess-a" });
    const skB = store.createSession({
      remoteSessionId: "sess-b",
      select: false,
    });

    const regA = store.registerInteraction({
      sessionKey: skA,
      interaction: {
        id: "1",
        sessionId: "sess-a",
        type: "permission",
        title: "Perm A",
        options: [{ id: "ok", name: "OK", kind: "allow_once" }],
      },
    });
    const regB = store.registerInteraction({
      sessionKey: skB,
      interaction: {
        id: "1",
        sessionId: "sess-b",
        type: "permission",
        title: "Perm B",
        options: [{ id: "ok", name: "OK", kind: "allow_once" }],
      },
    });
    // Repeat registration in same session returns existing promise idempotently
    const regARepeat = store.registerInteraction({
      sessionKey: skA,
      interaction: {
        id: "1",
        sessionId: "sess-a",
        type: "permission",
        title: "Perm A",
        options: [{ id: "ok", name: "OK", kind: "allow_once" }],
      },
    });
    expect(regARepeat.resolution).toBe(regA.resolution);
    expect(store.getSessionSnapshot(skA)!.pendingInteractions).toHaveLength(1);
    expect(store.getSessionSnapshot(skB)!.pendingInteractions).toHaveLength(1);

    store.revokeInteraction("1", undefined, skA);
    expect((await regA.resolution).type).toBe("permission");
    expect(store.getSessionSnapshot(skA)!.pendingInteractions).toHaveLength(0);
    expect(store.getSessionSnapshot(skB)!.pendingInteractions).toHaveLength(1);
    store.destroy();
    expect(await regB.resolution).toEqual({
      type: "permission",
      decision: { outcome: "cancelled" },
    });

    // 2. CardStore settles unresolved interaction promises on revokeInteraction & destroy, and hydrates retained turns
    const cardStore = createCardStore({ sessionKey: "card_sk" });
    const cardReg1 = cardStore.registerInteraction({
      sessionKey: "card_sk",
      interaction: {
        id: "c-int-1",
        sessionId: "h-ret",
        type: "permission",
        title: "Approve card",
        options: [{ id: "ok", name: "Allow", kind: "allow_once" }],
      },
    });
    expect(cardStore.revokeInteraction("c-int-1")).toBe(true);
    expect(await cardReg1.resolution).toEqual({
      type: "permission",
      decision: { outcome: "cancelled" },
    });

    // Hydrate an event-free retained page into CardStore
    const retAdapter = createHarnessTranscriptAdapter({
      sessionId: "h-ret",
      store: cardStore,
      sessionKey: "card_sk",
    });
    const retRes = retAdapter.applyTranscriptPage({
      status: "retained",
      cursor: 5,
      turnsVersion: "retained:1:1700000100:1:ep1:50:",
      events: [],
      turns: [
        {
          turnId: "t-ret-1",
          turnNumber: 1,
          origin: "parent",
          promptText: "What was decided?",
          outputText: "Ship clean foundation.",
          startedAt: 100,
          completedAt: 200,
          stopReason: "end_turn",
        },
      ],
      pendingRequests: [],
    });
    expect(retRes.shouldContinuePolling).toBe(false);
    const cardItems = cardStore.getSessionSnapshot().items;
    expect(
      cardItems.map((it) => (it.kind === "message" ? [it.role, it.text] : [])),
    ).toEqual([
      ["user", "What was decided?"],
      ["assistant", "Ship clean foundation."],
    ]);

    // 3. hagency-kit `live:` turnsVersion timestamp/settled change does NOT trigger reload, while epoch reset clears previous transcript!
    const liveStore = createConversationStore();
    const skLive = liveStore.createSession({ remoteSessionId: "h-live" });
    const liveAdapter = createHarnessTranscriptAdapter({
      sessionId: "h-live",
      store: liveStore,
      sessionKey: skLive,
    });
    liveAdapter.applyTranscriptPage({
      status: "live",
      cursor: 2,
      turnsVersion: "live:1:0:0:epoch1:50:",
      events: [
        {
          seq: 1,
          timestamp: 10,
          turnId: "t1",
          payload: {
            type: "turn_started",
            turnId: "t1",
            promptPreview: "Question 1",
          },
        },
        {
          seq: 2,
          timestamp: 11,
          turnId: "t1",
          payload: { type: "text_delta", text: "Answer A" },
        },
      ],
      turns: [
        {
          turnId: "t1",
          turnNumber: 1,
          origin: "parent",
          promptText: "Question 1",
          startedAt: 10,
        },
      ],
      pendingRequests: [],
    });

    // Completion timestamp changes with same epoch1 -> NO reset!
    const sameEpoch = liveAdapter.applyTranscriptPage(
      {
        status: "live",
        cursor: 3,
        turnsVersion: "live:1:1700000999:1:epoch1:50:",
        events: [
          {
            seq: 3,
            timestamp: 12,
            turnId: "t1",
            payload: {
              type: "turn_completed",
              turnId: "t1",
              stopReason: "end_turn",
              finalText: "Answer A",
            },
          },
        ],
        turns: [
          {
            turnId: "t1",
            turnNumber: 1,
            origin: "parent",
            promptText: "Question 1",
            outputText: "Answer A",
            startedAt: 10,
            completedAt: 12,
            stopReason: "end_turn",
          },
        ],
        pendingRequests: [],
      },
      2,
    );
    expect(sameEpoch.resetTriggered).toBe(false);
    expect(sameEpoch.needsReloadFromZero).toBe(false);

    // Reload from 0 on epoch2 MUST clear Answer A and render ONLY Question 1 + Answer B!
    const epoch2 = liveAdapter.applyTranscriptPage(
      {
        status: "live",
        cursor: 2,
        turnsVersion: "live:1:1700001000:1:epoch2:50:",
        events: [],
        turns: [
          {
            turnId: "t1",
            turnNumber: 1,
            origin: "parent",
            promptText: "Question 1",
            outputText: "Answer B",
            startedAt: 20,
            completedAt: 25,
            stopReason: "end_turn",
          },
        ],
        pendingRequests: [],
      },
      0,
    );
    expect(epoch2.resetTriggered).toBe(true);
    expect(epoch2.needsReloadFromZero).toBe(false);
    expect(
      liveStore
        .getSessionSnapshot(skLive)!
        .items.filter((i) => i.kind === "message")
        .map((i) => (i.kind === "message" ? i.text : "")),
    ).toEqual(["Question 1", "Answer B"]);

    const cardReg2 = cardStore.registerInteraction({
      sessionKey: "card_sk",
      interaction: {
        id: "c-int-2",
        sessionId: "h-ret",
        type: "elicitation",
        mode: "form",
        message: "Fill form",
      },
    });
    cardStore.destroy();
    expect(await cardReg2.resolution).toEqual({
      type: "elicitation",
      decision: { action: "cancel" },
    });
    liveStore.destroy();
  });

  it("hydrates preview-only turns by default, skips them when hydrateOutputPreview is false, and enforces bounded structured notices in CardStore and ConversationStore", () => {
    const defaultStore = createCardStore({ sessionKey: "card_def" });
    const defaultAdapter = createHarnessTranscriptAdapter({
      sessionId: "h-preview",
      store: defaultStore,
      sessionKey: "card_def",
    });
    defaultAdapter.applyTranscriptPage({
      status: "live",
      session: { sessionId: "h-preview", state: "idle" },
      cursor: 0,
      turnsVersion: "live:1:100:1:ep1:50:",
      events: [],
      turns: [
        {
          turnId: "t1",
          turnNumber: 1,
          origin: "parent",
          promptText: "First",
          outputPreview: "Preview text",
          outputTotalChars: 5000,
          startedAt: 10,
          completedAt: 20,
          stopReason: "completed",
        },
      ],
      pendingRequests: [],
    });
    expect(
      defaultStore
        .getSessionSnapshot()
        .items.some(
          (i) =>
            i.kind === "message" &&
            i.role === "assistant" &&
            i.text === "Preview text",
        ),
    ).toBe(true);
    defaultStore.destroy();

    const store = createCardStore({ sessionKey: "card_n", maxNotices: 64 });
    const adapter = createHarnessTranscriptAdapter({
      sessionId: "h-preview",
      store,
      sessionKey: "card_n",
      hydrateOutputPreview: false,
    });

    adapter.applyTranscriptPage({
      status: "live",
      session: { sessionId: "h-preview", state: "idle" },
      cursor: 4,
      turnsVersion: "live:2:100:1:ep1:50:",
      events: [
        {
          seq: 1,
          timestamp: 10,
          turnId: "t1",
          payload: {
            type: "status_note",
            tone: "warn",
            text: "Compacted context",
          },
        },
        {
          seq: 2,
          timestamp: 11,
          turnId: "t1",
          payload: {
            type: "steer_injected",
            turnId: "t1",
            origin: "ui",
            messagePreview: "Check edge cases",
          },
        },
        {
          seq: 3,
          timestamp: 12,
          turnId: "t1",
          payload: {
            type: "action_revoked",
            requestId: "req-123456789",
            reason: "handled elsewhere",
          },
        },
      ],
      turns: [
        {
          turnId: "t1",
          turnNumber: 1,
          origin: "parent",
          promptText: "First",
          outputPreview: "# Heading preview",
          outputTotalChars: 5000,
          startedAt: 10,
          completedAt: 20,
          stopReason: "completed",
        },
        {
          turnId: "t2",
          turnNumber: 2,
          origin: "user_resume",
          promptText: "Second",
          outputText: "Full second answer",
          outputTotalChars: 18,
          startedAt: 30,
          completedAt: 40,
          stopReason: "completed",
        },
      ],
      pendingRequests: [],
    });

    const snap = store.getSessionSnapshot();
    const t1Assistants = snap.items.filter(
      (i) =>
        i.kind === "message" && i.role === "assistant" && i.turnId === "t1",
    );
    expect(t1Assistants).toHaveLength(0);
    expect(adapter.getSnapshot().turns[0]?.outputPreview).toBe(
      "# Heading preview",
    );
    expect(adapter.getSnapshot().turns[0]?.outputTotalChars).toBe(5000);

    expect(snap.notices).toMatchObject([
      {
        kind: "status_note",
        tone: "warn",
        text: "Compacted context",
        turnId: "t1",
      },
      {
        kind: "steer_injected",
        origin: "ui",
        text: "Check edge cases",
        turnId: "t1",
      },
      {
        kind: "action_revoked",
        requestId: "req-123456789",
        text: "handled elsewhere",
        turnId: "t1",
      },
    ]);

    // Explicit load from offset 0 hydrates full t1 answer
    const loaded = adapter.appendTurnOutputSlice({
      turnId: "t1",
      offset: 0,
      slice: "Full first answer",
      totalChars: 17,
      truncated: false,
    });
    expect(loaded).toEqual({
      applied: true,
      currentLength: 17,
      nextOffset: 17,
    });
    const afterLoad = store
      .getSessionSnapshot()
      .items.find(
        (i) =>
          i.kind === "message" && i.role === "assistant" && i.turnId === "t1",
      );
    expect(afterLoad?.kind === "message" ? afterLoad.text : "").toBe(
      "Full first answer",
    );

    // Default 64-notice cap in CardStore keeps the latest 64 notices
    for (let i = 0; i < 70; i += 1) {
      store.addNotice("card_n", { tone: "info", text: `note-${i}` });
    }
    const capped = store.getSessionSnapshot().notices;
    expect(capped).toHaveLength(64);
    expect(capped[0]?.text).toBe("note-6");
    expect(capped.at(-1)?.text).toBe("note-69");

    // Configurable maxNotices in CardStore
    const tinyCard = createCardStore({
      sessionKey: "card_tiny",
      maxNotices: 2,
    });
    tinyCard.addNotice("card_tiny", { tone: "info", text: "a" });
    tinyCard.addNotice("card_tiny", { tone: "info", text: "b" });
    tinyCard.addNotice("card_tiny", { tone: "info", text: "c" });
    expect(tinyCard.getSessionSnapshot().notices.map((n) => n.text)).toEqual([
      "b",
      "c",
    ]);
    tinyCard.destroy();

    // ConversationStore.addNotice preserves structured notice fields and caps cleanly
    const conv = createConversationStore({ maxNoticesPerSession: 2 });
    const csk = conv.createSession({ remoteSessionId: "s-notice" });
    conv.addNotice(csk, {
      tone: "info",
      text: "steer 1",
      kind: "steer_injected",
      origin: "ui",
      turnId: "t1",
    });
    conv.addNotice(csk, {
      tone: "warn",
      text: "revoked",
      kind: "action_revoked",
      requestId: "req-1",
      turnId: "t1",
    });
    conv.addNotice(csk, {
      tone: "error",
      text: "status",
      kind: "status_note",
      turnId: "t2",
    });
    expect(conv.getSessionSnapshot(csk)?.notices).toMatchObject([
      { kind: "action_revoked", requestId: "req-1", turnId: "t1" },
      { kind: "status_note", tone: "error", text: "status", turnId: "t2" },
    ]);
    conv.destroy();

    store.destroy();
  });

  it("supports createCardStore, math-disabled createStreamingMarkdownBuffer, memoized StoreHeaderSnapshot summaries, and O(1) reference-identity ProcessProjectionCache", () => {
    const fullStore = createCardStore({ maxItems: 8, maxItemChars: 512 });
    fullStore.beginTurn({
      sessionKey: fullStore.sessionKey,
      turnId: "t1",
      userText: "Inspect",
    });
    fullStore.upsertToolCall(fullStore.sessionKey, {
      toolCallId: "tc-1",
      title: "read",
      status: "completed",
      outputText: "ok",
    });
    fullStore.appendMessageDelta({
      sessionKey: fullStore.sessionKey,
      role: "assistant",
      delta: "Done",
      turnId: "t1",
    });
    expect(fullStore.getSessionSnapshot().items.map((i) => i.kind)).toEqual([
      "message",
      "tool",
      "message",
    ]);
    fullStore.destroy();

    const basicMd = createStreamingMarkdownBuffer({ enableMath: false });
    basicMd.append("# Title\n\nPrice is $x + y$ and https://example.com.");
    basicMd.finish();
    expect(basicMd.committedBlocks).toHaveLength(2);
    const para = basicMd.committedBlocks[1];
    expect(para?.type).toBe("paragraph");
    if (para?.type === "paragraph") {
      expect(para.inlines.some((t) => t.type === "math-inline")).toBe(false);
      expect(para.inlines.some((t) => t.type === "link")).toBe(true);
    }

    // StoreHeaderSnapshot & memoized getSessionSummaries() across streaming deltas + nested subcall projection cache invalidation
    const conv = createConversationStore();
    const sk1 = conv.createSession({ remoteSessionId: "s-1", title: "Alpha" });
    const sk2 = conv.createSession({
      remoteSessionId: "s-2",
      title: "Beta",
      select: false,
    });
    let hydratedHeader: StoreHeaderSnapshot | undefined;
    const view = conv.attachView({
      scope: { kind: "session", sessionKey: sk1 },
      sink: {
        onHydrate(_session, header) {
          hydratedHeader = header;
        },
        onFlush() {},
      },
    });
    expect(hydratedHeader?.activeSessionKey).toBe(sk1);
    expect(hydratedHeader?.sessionSummaries).toHaveLength(2);
    expect("sessions" in (hydratedHeader as object)).toBe(false);

    conv.beginTurn({ sessionKey: sk1, turnId: "t-sub", userText: "Run agent" });
    const summariesBeforeDelta = conv.getSessionSummaries();
    conv.appendMessageDelta({
      sessionKey: sk1,
      role: "assistant",
      delta: "token-1 ",
      turnId: "t-sub",
    });
    conv.appendMessageDelta({
      sessionKey: sk1,
      role: "assistant",
      delta: "token-2",
      turnId: "t-sub",
    });
    expect(conv.getSessionSummaries()).toBe(summariesBeforeDelta);
    conv.setSessionTitle(sk2, "Beta Renamed");
    expect(conv.getSessionSummaries()).not.toBe(summariesBeforeDelta);
    expect(conv.getSessionMeta(sk2)?.title).toBe("Beta Renamed");

    // Nested subcall mutation invalidates ProcessProjectionCache even when subCalls.length is unchanged
    conv.upsertToolCall(sk1, {
      toolCallId: "parent-1",
      turnId: "t-sub",
      title: "Subagent",
      status: "in_progress",
    });
    conv.upsertToolCall(sk1, {
      toolCallId: "child-1",
      parentCallId: "parent-1",
      turnId: "t-sub",
      title: "Read a.ts",
      status: "in_progress",
    });
    const cache = createProcessProjectionCache();
    const snap1 = conv.getSessionSnapshot(sk1)!;
    const proj1 = projectSessionTurns(snap1, cache);
    // Identical snapshot reuses cached TurnSection and railItem references
    const proj1Hit = projectSessionTurns(snap1, cache);
    expect(proj1Hit.turns[0]).toBe(proj1.turns[0]);
    expect(proj1Hit.railItems[0]).toBe(proj1.railItems[0]);

    // projectSessionTrajectory reuses precomputed turnProjection
    const traj = projectSessionTrajectory(snap1, { turnProjection: proj1 });
    expect(traj.records[0]?.itemRef).toBe(proj1.turns[0]);

    // Stale turns are pruned immediately from ProcessProjectionCache
    const trimmedSnap = { ...snap1, items: [] };
    projectSessionTurns(trimmedSnap, cache);
    expect(cache._byTurn.size).toBe(0);

    // No-op setter calls do not advance mutationSeq
    const seqBeforeNoop = conv.mutationSeq;
    conv.setCancellingFence(sk1, 0);
    conv.setConfigOptions(sk1, []);
    conv.setCommands(sk1, []);
    conv.setSessionTelemetry(sk1, {});
    expect(conv.mutationSeq).toBe(seqBeforeNoop);

    // Mutate nested child status/title without changing subCalls.length
    conv.upsertToolCall(sk1, {
      toolCallId: "child-1",
      parentCallId: "parent-1",
      turnId: "t-sub",
      title: "Read b.ts",
      status: "failed",
    });
    const snap2 = conv.getSessionSnapshot(sk1)!;
    const proj2 = projectSessionTurns(snap2, cache);
    expect(proj2.turns[0]).not.toBe(proj1.turns[0]);
    const group2 = proj2.turns[0]?.entries.find(
      (e) => e.kind === "process-group",
    );
    expect(group2?.kind === "process-group" && group2.hasFailure).toBe(true);

    view.detach();
    conv.destroy();
  });
});

describe("@pretty-aui/session preview reconciliation, async interaction settlement, and pinned-turn phase", () => {
  it("preserves full 1000-char promptText and 4096-char outputText against 200-char preview events", () => {
    const fullPrompt = "P".repeat(1_000);
    const fullAnswer = "A".repeat(4_096);
    const shortPromptPreview = `${"P".repeat(200)}…`;
    const shortOutputPreview = `${"A".repeat(200)}…`;

    for (const mode of ["conversation", "card"] as const) {
      const store =
        mode === "conversation"
          ? createConversationStore()
          : createCardStore({ sessionKey: "card_full" });
      const sessionKey =
        mode === "conversation"
          ? (store as ReturnType<typeof createConversationStore>).createSession(
              {
                remoteSessionId: "s-full",
              },
            )
          : (store as ReturnType<typeof createCardStore>).sessionKey;
      const adapter = createHarnessTranscriptAdapter({
        sessionId: "s-full",
        store,
        sessionKey,
      });

      adapter.applyTranscriptPage({
        status: "live",
        cursor: 2,
        turnsVersion: "live:1:100:1:ep1:50:",
        events: [
          {
            seq: 1,
            timestamp: 10,
            turnId: "turn-1",
            payload: {
              type: "turn_started",
              turnId: "turn-1",
              promptPreview: shortPromptPreview,
            },
          },
          {
            seq: 2,
            timestamp: 20,
            turnId: "turn-1",
            payload: {
              type: "turn_completed",
              turnId: "turn-1",
              stopReason: "completed",
              outputPreview: shortOutputPreview,
            },
          },
        ],
        turns: [
          {
            turnId: "turn-1",
            turnNumber: 1,
            origin: "user_side",
            promptText: fullPrompt,
            outputText: fullAnswer,
            outputTotalChars: fullAnswer.length,
            startedAt: 10,
            completedAt: 20,
            stopReason: "completed",
          },
        ],
        pendingRequests: [],
      });

      const snapshot =
        mode === "conversation"
          ? (
              store as ReturnType<typeof createConversationStore>
            ).getSessionSnapshot(sessionKey)!
          : (store as ReturnType<typeof createCardStore>).getSessionSnapshot();
      const messages = snapshot.items.filter((item) => item.kind === "message");
      expect(messages).toHaveLength(2);
      expect(messages[0]?.kind === "message" ? messages[0].text : "").toBe(
        fullPrompt,
      );
      expect(messages[1]?.kind === "message" ? messages[1].text : "").toBe(
        fullAnswer,
      );
      store.destroy();
    }
  });

  it("exposes truncatedTurnOutputs for > 32 KiB inline output and clears truncation after appendTurnOutputSlice", () => {
    const store = createConversationStore();
    const sessionKey = store.createSession({ remoteSessionId: "s-trunc" });
    const adapter = createHarnessTranscriptAdapter({
      sessionId: "s-trunc",
      store,
      sessionKey,
    });

    const firstChunk = "X".repeat(32_768);
    const secondChunk = "Y".repeat(7_232);
    adapter.applyTranscriptPage({
      status: "live",
      cursor: 1,
      turnsVersion: "live:1:200:1:ep1:50:",
      events: [],
      turns: [
        {
          turnId: "turn-big",
          turnNumber: 1,
          origin: "parent",
          promptText: "Generate report",
          outputText: firstChunk,
          outputTotalChars: 40_000,
          outputByteLength: 40_000,
          outputTruncated: true,
          outputNextByteOffset: 32_768,
          startedAt: 10,
          completedAt: 30,
          stopReason: "completed",
        },
      ],
      pendingRequests: [],
    });

    expect(
      store.getSessionSnapshot(sessionKey)?.truncatedTurnOutputs?.["turn-big"],
    ).toEqual({
      turnId: "turn-big",
      loadedChars: 32_768,
      nextByteOffset: 32_768,
      totalBytes: 40_000,
      totalChars: 40_000,
    });

    adapter.appendTurnOutputSlice({
      turnId: "turn-big",
      offset: 32_768,
      slice: secondChunk,
      totalChars: 40_000,
      totalBytes: 40_000,
      truncated: false,
    });

    const snapshot = store.getSessionSnapshot(sessionKey)!;
    expect(snapshot.truncatedTurnOutputs?.["turn-big"]).toBeUndefined();
    const assistant = snapshot.items.find(
      (item) => item.kind === "message" && item.role === "assistant",
    );
    expect(assistant?.kind === "message" ? assistant.text.length : 0).toBe(
      40_000,
    );
    store.destroy();
  });

  it("settles async onRespondInteraction immediately upon Promise resolution", async () => {
    let resolveRpc!: (override?: {
      type: "permission";
      decision: { outcome: "selected"; optionId: string };
    }) => void;
    const store = createConversationStore({
      onRespondInteraction: () =>
        new Promise((resolve) => {
          resolveRpc = resolve;
        }),
    });
    const sessionKey = store.createSession({ remoteSessionId: "s-async" });
    const reg = store.registerInteraction({
      sessionKey,
      interaction: {
        id: "req-1",
        sessionId: "s-async",
        turnId: "turn-1",
        type: "permission",
        title: "Write file",
        options: [{ id: "allow", name: "Allow", kind: "allow_once" }],
      },
    });

    store.respondInteraction({
      sessionKey,
      interactionId: "req-1",
      resolution: {
        type: "permission",
        decision: { outcome: "selected", optionId: "allow" },
      },
    });
    expect(
      store.getSessionSnapshot(sessionKey)?.pendingInteractions[0]?.submitting,
    ).toBe(true);

    resolveRpc({
      type: "permission",
      decision: { outcome: "selected", optionId: "allow" },
    });
    expect(await reg.resolution).toEqual({
      type: "permission",
      decision: { outcome: "selected", optionId: "allow" },
    });

    const after = store.getSessionSnapshot(sessionKey)!;
    expect(after.pendingInteractions).toHaveLength(0);
    expect(after.settledInteractions[0]?.outcome).toBe("selected");
    expect(after.settledInteractions[0]?.selectedOption?.id).toBe("allow");
    store.destroy();
  });

  it("surfaces retryable submitError on async onRespondInteraction timeout while preserving pending interaction", async () => {
    vi.useFakeTimers();
    try {
      let attempt = 0;
      const store = createConversationStore({
        interactionSubmitTimeoutMs: 5_000,
        onRespondInteraction: () => {
          attempt += 1;
          if (attempt === 1) {
            return new Promise(() => {});
          }
          return Promise.resolve();
        },
      });
      const sessionKey = store.createSession({ remoteSessionId: "s-timeout" });
      const reg = store.registerInteraction({
        sessionKey,
        interaction: {
          id: "req-timeout",
          sessionId: "s-timeout",
          turnId: "turn-1",
          type: "permission",
          title: "Run shell",
          options: [{ id: "allow", name: "Allow", kind: "allow_once" }],
        },
      });

      store.respondInteraction({
        sessionKey,
        interactionId: "req-timeout",
        resolution: {
          type: "permission",
          decision: { outcome: "selected", optionId: "allow" },
        },
      });
      await vi.advanceTimersByTimeAsync(5_000);

      const failedPending =
        store.getSessionSnapshot(sessionKey)?.pendingInteractions[0];
      expect(failedPending?.submitting).toBe(false);
      expect(failedPending?.submitError).toContain("timed out");

      store.respondInteraction({
        sessionKey,
        interactionId: "req-timeout",
        resolution: {
          type: "permission",
          decision: { outcome: "selected", optionId: "allow" },
        },
      });
      await reg.resolution;
      expect(
        store.getSessionSnapshot(sessionKey)?.pendingInteractions,
      ).toHaveLength(0);
      store.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reconciles external race settlement via page.resolvedInteractions", () => {
    const store = createConversationStore();
    const sessionKey = store.createSession({ remoteSessionId: "s-ext" });
    const adapter = createHarnessTranscriptAdapter({
      sessionId: "s-ext",
      store,
      sessionKey,
    });

    adapter.applyTranscriptPage({
      status: "live",
      cursor: 1,
      turnsVersion: "live:1:0:0:ep1:50:",
      events: [],
      turns: [
        {
          turnId: "turn-1",
          turnNumber: 1,
          origin: "parent",
          promptText: "Edit file",
          startedAt: 10,
        },
      ],
      pendingRequests: [
        {
          requestId: "req-ext",
          sessionId: "s-ext",
          turnId: "turn-1",
          kind: "permission",
          title: "Approve edit",
        },
      ],
    });
    expect(
      store.getSessionSnapshot(sessionKey)?.pendingInteractions,
    ).toHaveLength(1);

    adapter.applyTranscriptPage(
      {
        status: "live",
        cursor: 2,
        turnsVersion: "live:1:0:0:ep1:50:",
        events: [],
        turns: [
          {
            turnId: "turn-1",
            turnNumber: 1,
            origin: "parent",
            promptText: "Edit file",
            startedAt: 10,
          },
        ],
        pendingRequests: [],
        resolvedInteractions: [
          {
            requestId: "req-ext",
            turnId: "turn-1",
            outcome: "denied",
          },
        ],
      },
      1,
    );

    const after = store.getSessionSnapshot(sessionKey)!;
    expect(after.pendingInteractions).toHaveLength(0);
    expect(after.settledInteractions[0]?.outcome).toBe("denied");
    store.destroy();
  });

  it("reports settled phase for a pinned CardStore turn even while a later turn is running", () => {
    const cardStore = createCardStore({
      sessionKey: "card_pin",
    });
    cardStore.beginTurn({
      sessionKey: cardStore.sessionKey,
      turnId: "turn-1",
      userText: "First task",
    });
    cardStore.appendMessageDelta({
      sessionKey: cardStore.sessionKey,
      role: "assistant",
      delta: "First done",
      turnId: "turn-1",
    });
    cardStore.settleTurn({
      sessionKey: cardStore.sessionKey,
      turnId: "turn-1",
      status: "completed",
    });

    cardStore.beginTurn({
      sessionKey: cardStore.sessionKey,
      turnId: "turn-2",
      userText: "Second running task",
    });
    cardStore.registerInteraction({
      sessionKey: cardStore.sessionKey,
      interaction: {
        id: "req-t2",
        sessionId: "s-pin",
        turnId: "turn-2",
        type: "permission",
        title: "Second turn permission",
        options: [{ id: "ok", name: "OK", kind: "allow_once" }],
      },
    });

    const pinnedSnapshot = cardStore.getSessionSnapshot("turn-1");
    expect(pinnedSnapshot.phase).toBe("idle");
    expect(pinnedSnapshot.pendingInteractions).toHaveLength(0);
    cardStore.destroy();
  });

  it("supports hideWhileLocked optimistic send snapshots with intact rollback and history commit", () => {
    const store = createConversationStore();
    const sk = store.createSession({ remoteSessionId: "s-opt" });
    let previewRevoked = 0;

    store.composer.setText(sk, "Optimistic prompt");
    store.composer.addAttachment(sk, {
      kind: "file",
      name: "spec.md",
      mimeType: "text/markdown",
      byteLength: 12,
      dataBase64: "IyBTcGVjCg==",
      previewUrl: "blob:opt-spec",
      revokePreview: () => {
        previewRevoked += 1;
      },
    });

    const begun = store.composer.beginSend(sk, { hideWhileLocked: true });
    expect(begun.text).toBe("Optimistic prompt");
    expect(begun.attachments).toHaveLength(1);

    const lockedSnap = store.composer.getSnapshot(sk);
    expect(lockedSnap.locked).toBe(true);
    expect(lockedSnap.text).toBe("");
    expect(lockedSnap.attachments).toHaveLength(0);

    // Pre-dispatch refusal restores full draft and attachments without revoking preview URL
    store.composer.abortSend(sk);
    expect(previewRevoked).toBe(0);
    const restored = store.composer.getSnapshot(sk);
    expect(restored.locked).toBe(false);
    expect(restored.text).toBe("Optimistic prompt");
    expect(restored.attachments).toHaveLength(1);
    expect(restored.attachments[0]?.previewUrl).toBe("blob:opt-spec");

    // Retry and commit transfers attachment tracking and records prompt history
    store.composer.beginSend(sk, { hideWhileLocked: true });
    const committed = store.composer.commitSend(sk, "msg-opt-1");
    expect(committed).toHaveLength(1);
    expect(previewRevoked).toBe(0);
    expect(store.composer.recallHistory(sk, "previous")).toBe(
      "Optimistic prompt",
    );

    store.destroy();
  });

  it("forwards structured tool presentation and inputText through HarnessTranscriptAdapter and preserves terminal command across streaming deltas", () => {
    const store = createConversationStore();
    const sk = store.createSession({ remoteSessionId: "s-tools" });
    const adapter = createHarnessTranscriptAdapter({
      sessionId: "s-tools",
      store,
      sessionKey: sk,
    });

    adapter.applyTranscriptPage({
      status: "live",
      cursor: 3,
      pendingRequests: [],
      turns: [
        {
          turnId: "turn-1",
          turnNumber: 1,
          origin: "user_side",
          promptText: "Run build and inspect MCP tool",
          startedAt: 1000,
        },
      ],
      events: [
        {
          seq: 1,
          timestamp: 1001,
          turnId: "turn-1",
          payload: {
            type: "tool_call",
            toolCallId: "cmd-1",
            title: "pnpm test\npnpm check:types",
            kind: "execute",
            status: "in_progress",
            presentation: {
              kind: "terminal",
              command: "pnpm test\npnpm check:types",
              cwd: "/mnt/d/Projects/pretty-aui",
            },
          },
        },
        {
          seq: 2,
          timestamp: 1002,
          turnId: "turn-1",
          payload: {
            type: "tool_call",
            toolCallId: "cmd-1",
            title: "commandExecution",
            kind: "execute",
            status: "in_progress",
            outputDelta: "PASS suite 1\n",
          },
        },
        {
          seq: 3,
          timestamp: 1003,
          turnId: "turn-1",
          payload: {
            type: "tool_call",
            toolCallId: "mcp-1",
            title: "github/search_code",
            kind: "mcp",
            status: "completed",
            inputText: '{"query":"TerminalBlock","limit":50}',
            outputSnapshot: "Found 3 matches in ui-primitives",
          },
        },
      ],
    });

    const snap = store.getSessionSnapshot(sk)!;
    const tools = snap.items.filter((i) => i.kind === "tool");
    expect(tools).toHaveLength(2);
    expect(tools[0]?.title).toBe("pnpm test\npnpm check:types");
    expect(tools[0]?.presentation).toEqual({
      kind: "terminal",
      command: "pnpm test\npnpm check:types",
      cwd: "/mnt/d/Projects/pretty-aui",
    });
    expect(tools[0]?.outputText).toBe("PASS suite 1\n");
    expect(tools[1]?.inputText).toBe('{"query":"TerminalBlock","limit":50}');
    expect(tools[1]?.outputText).toBe("Found 3 matches in ui-primitives");

    store.destroy();
  });

  it("preserves multi-step segment identity (A -> tool -> B), commentary role transition, gap snapshotSeq recovery, 32 KiB CJK/emoji paging, out-of-order approval watermarks, closingAssistantItem, and timing provenance", () => {
    const store = createConversationStore();
    const sk = store.createSession({ remoteSessionId: "s-v2" });
    const adapter = createHarnessTranscriptAdapter({
      sessionId: "s-v2",
      scope: { kind: "full" },
      store,
      sessionKey: sk,
    });

    // 1. P1-1: Tentative assistant progress transitions to thought commentary, followed by shorter final_answer "OK"
    adapter.applyTranscriptPage({
      status: "live",
      epochId: "ep-1",
      stateRevision: 1,
      session: { sessionId: "s-v2", state: "running", activeTurnId: "t-role" },
      cursor: 2,
      baseline: { epochId: "ep-1", scopeKey: "full:50", turnsRevision: 1 },
      turns: [
        {
          turnId: "t-role",
          turnNumber: 1,
          origin: "user_side",
          promptText: "Quick check",
          startedAt: 1_000,
          timingProvenance: "measured",
        },
      ],
      events: [
        {
          seq: 1,
          timestamp: 1_000,
          turnId: "t-role",
          payload: {
            type: "turn_started",
            turnId: "t-role",
            startedAt: 1_000,
          },
        },
        {
          seq: 2,
          timestamp: 1_050,
          turnId: "t-role",
          payload: {
            type: "message_segment",
            segmentId: "item-1",
            role: "assistant",
            mode: "append",
            text: "progress checking files...",
          },
        },
      ],
      pendingRequests: [],
    });

    adapter.applyTranscriptPage({
      status: "live",
      epochId: "ep-1",
      stateRevision: 2,
      session: { sessionId: "s-v2", state: "idle" },
      cursor: 5,
      baseline: { epochId: "ep-1", scopeKey: "full:50", turnsRevision: 2 },
      turnsSnapshotSeq: 5,
      turns: [
        {
          turnId: "t-role",
          turnNumber: 1,
          origin: "user_side",
          promptText: "Quick check",
          startedAt: 1_000,
          completedAt: 43_000,
          timingProvenance: "measured",
          stopReason: "completed",
          closingSegmentId: "item-2",
          outputText: "OK",
          segments: [
            {
              segmentId: "item-2",
              firstSeq: 4,
              charOffset: 0,
              charLength: 2,
              byteOffset: 0,
              byteLength: 2,
              isClosing: true,
            },
          ],
        },
      ],
      events: [
        {
          seq: 3,
          timestamp: 1_100,
          turnId: "t-role",
          payload: {
            type: "message_segment",
            segmentId: "item-1",
            role: "thought",
            mode: "replace",
            text: "progress checking files...",
            phase: "commentary",
            final: true,
          },
        },
        {
          seq: 4,
          timestamp: 1_200,
          turnId: "t-role",
          payload: {
            type: "message_segment",
            segmentId: "item-2",
            role: "assistant",
            mode: "replace",
            text: "OK",
            phase: "final_answer",
            final: true,
          },
        },
        {
          seq: 5,
          timestamp: 43_000,
          turnId: "t-role",
          payload: {
            type: "turn_completed",
            turnId: "t-role",
            stopReason: "completed",
            closingSegmentId: "item-2",
            startedAt: 1_000,
            completedAt: 43_000,
          },
        },
      ],
      pendingRequests: [],
    });

    const proj1 = projectSessionTurns(store.getSessionSnapshot(sk)!);
    expect(proj1.turns[0]?.assistantMessages.map((m) => m.text)).toEqual([
      "OK",
    ]);
    expect(proj1.turns[0]?.processGroups[0]?.thoughtCount).toBe(1);
    expect(proj1.turns[0]?.closingAssistantItem?.text).toBe("OK");
    expect(proj1.turns[0]?.isNormalCompletion).toBe(true);
    expect(proj1.turns[0]?.durationMs).toBe(42_000);

    // 2. P1-3: Out-of-order response gate (cursor=8 with approval q lands BEFORE stale cursor=7 running page)
    const approvalPage = adapter.applyTranscriptPage(
      {
        status: "live",
        epochId: "ep-1",
        stateRevision: 5,
        session: {
          sessionId: "s-v2",
          state: "requires_action",
          activeTurnId: "t-step",
        },
        cursor: 8,
        baseline: { epochId: "ep-1", scopeKey: "full:50", turnsRevision: 3 },
        turnsSnapshotSeq: 8,
        turns: [
          ...adapter.getSnapshot().turns,
          {
            turnId: "t-step",
            turnNumber: 2,
            origin: "user_side",
            promptText: "Inspect & fix",
            startedAt: 50_000,
            timingProvenance: "measured",
            outputText: "A",
            segments: [
              {
                segmentId: "seg-1",
                firstSeq: 7,
                charOffset: 0,
                charLength: 1,
                byteOffset: 0,
                byteLength: 1,
              },
            ],
          },
        ],
        events: [
          {
            seq: 6,
            timestamp: 50_000,
            turnId: "t-step",
            payload: { type: "turn_started", turnId: "t-step" },
          },
          {
            seq: 7,
            timestamp: 50_010,
            turnId: "t-step",
            payload: {
              type: "message_segment",
              segmentId: "seg-1",
              role: "assistant",
              mode: "append",
              text: "A",
            },
          },
          {
            seq: 8,
            timestamp: 50_020,
            turnId: "t-step",
            payload: {
              type: "tool_call",
              toolCallId: "tc-1",
              title: "rm -rf build",
              kind: "execute",
              status: "pending",
            },
          },
        ],
        pendingRequests: [
          {
            requestId: "req-q",
            sessionId: "s-v2",
            turnId: "t-step",
            kind: "permission",
            title: "Approve rm -rf build",
            options: [
              { optionId: "allow", label: "Allow", kind: "allow_once" },
            ],
          },
        ],
      },
      5,
    );
    expect(approvalPage.stale).toBeUndefined();
    expect(store.getSessionSnapshot(sk)?.phase).toBe("requires_action");
    expect(store.getSessionSnapshot(sk)?.pendingInteractions).toHaveLength(1);

    // Late stale response (cursor=7, stateRevision=4, pendingRequests=[]) arrives out of order!
    const stalePage = adapter.applyTranscriptPage(
      {
        status: "live",
        epochId: "ep-1",
        stateRevision: 4,
        session: {
          sessionId: "s-v2",
          state: "running",
          activeTurnId: "t-step",
        },
        cursor: 7,
        baseline: { epochId: "ep-1", scopeKey: "full:50", turnsRevision: 3 },
        turnsOmitted: true,
        turns: [],
        events: [],
        pendingRequests: [],
      },
      5,
    );
    expect(stalePage.stale).toBe(true);
    // Approval `req-q` and `requires_action` phase MUST remain untouched!
    expect(store.getSessionSnapshot(sk)?.phase).toBe("requires_action");
    expect(
      store.getSessionSnapshot(sk)?.pendingInteractions.map((i) => i.id),
    ).toEqual(["req-q"]);

    // 3. P1-1 & P1-2: Ring-buffer gap recovery (`gapBeforeSeq = 256` over 1,100 chars) + multi-step `A -> tool -> B` + 32 KiB CJK/emoji paging
    const bPrefix = "中文😀".repeat(4); // 4 * 4 = 16 UTF-16 units
    const bSuffix = "尾页🎯完成"; // 6 UTF-16 units
    const fullB = bPrefix + bSuffix; // 22 UTF-16 units
    const truncatedOut = `A\n\n${bPrefix}`; // length = 3 + 16 = 19 UTF-16 units
    adapter.applyTranscriptPage(
      {
        status: "live",
        epochId: "ep-1",
        stateRevision: 6,
        session: { sessionId: "s-v2", state: "idle" },
        cursor: 1100,
        gapBeforeSeq: 256,
        baseline: { epochId: "ep-1", scopeKey: "full:50", turnsRevision: 4 },
        turnsSnapshotSeq: 1099,
        turns: [
          adapter.getSnapshot().turns[0]!,
          {
            turnId: "t-step",
            turnNumber: 2,
            origin: "user_side",
            promptText: "Inspect & fix",
            startedAt: 50_000,
            completedAt: 60_000,
            timingProvenance: "measured",
            stopReason: "completed",
            closingSegmentId: "seg-2",
            outputText: truncatedOut,
            outputTotalChars: 3 + fullB.length,
            outputTruncated: true,
            outputNextByteOffset: 100,
            segments: [
              {
                segmentId: "seg-1",
                firstSeq: 7,
                charOffset: 0,
                charLength: 1,
                byteOffset: 0,
                byteLength: 1,
              },
              {
                segmentId: "seg-2",
                firstSeq: 300,
                charOffset: 3,
                charLength: fullB.length,
                byteOffset: 3,
                byteLength: 100,
                afterTool: true,
                isClosing: true,
              },
            ],
          },
        ],
        events: [
          {
            seq: 260,
            timestamp: 51_000,
            turnId: "t-step",
            payload: {
              type: "tool_call",
              toolCallId: "tc-1",
              title: "rm -rf build",
              kind: "execute",
              status: "completed",
            },
          },
          // Already covered by turnsSnapshotSeq=1099 -> MUST NOT double-append!
          {
            seq: 500,
            timestamp: 52_000,
            turnId: "t-step",
            payload: {
              type: "message_segment",
              segmentId: "seg-2",
              role: "assistant",
              mode: "append",
              text: "DUPLICATE_CHUNK",
            },
          },
          {
            seq: 1100,
            timestamp: 60_000,
            turnId: "t-step",
            payload: {
              type: "turn_completed",
              turnId: "t-step",
              stopReason: "completed",
              closingSegmentId: "seg-2",
              startedAt: 50_000,
              completedAt: 60_000,
            },
          },
        ],
        pendingRequests: [],
        resolvedInteractions: [
          { requestId: "req-q", turnId: "t-step", outcome: "approved" },
        ],
      },
      8,
    );

    // Append remaining CJK/emoji page slice to seg-2 (not smashing seg-1!)
    const sliceRes = adapter.appendTurnOutputSlice({
      turnId: "t-step",
      offset: truncatedOut.length,
      slice: bSuffix,
      totalChars: 3 + fullB.length,
      truncated: false,
    });
    expect(sliceRes.applied).toBe(true);

    const proj2 = projectSessionTurns(store.getSessionSnapshot(sk)!);
    const stepTurn = proj2.turns[1]!;
    expect(stepTurn.entries.map((e) => e.kind)).toEqual([
      "user",
      "assistant",
      "process-group",
      "assistant",
    ]);
    expect(stepTurn.assistantMessages.map((m) => m.text)).toEqual(["A", fullB]);
    expect(stepTurn.closingAssistantItem?.text).toBe(fullB);

    // 4. P1-7 & P2-8: Pre-tool reply followed by failed tool + max_tokens + unmeasured timing
    adapter.applyTranscriptPage(
      {
        status: "live",
        epochId: "ep-1",
        stateRevision: 7,
        session: { sessionId: "s-v2", state: "idle" },
        cursor: 1104,
        baseline: { epochId: "ep-1", scopeKey: "full:50", turnsRevision: 5 },
        turnsSnapshotSeq: 1104,
        turns: [
          ...adapter.getSnapshot().turns,
          {
            turnId: "t-incomplete",
            turnNumber: 3,
            origin: "user_side",
            promptText: "Check logs",
            startedAt: 1000,
            completedAt: 1001, // Fake +1ms placeholder marked unmeasured!
            timingProvenance: "unmeasured",
            stopReason: "max_tokens",
            outputText: "我去检查",
            segments: [
              {
                segmentId: "seg-pre",
                firstSeq: 1102,
                charOffset: 0,
                charLength: 4,
                byteOffset: 0,
                byteLength: 12,
              },
            ],
          },
        ],
        events: [
          {
            seq: 1101,
            timestamp: 70_000,
            turnId: "t-incomplete",
            payload: { type: "turn_started", turnId: "t-incomplete" },
          },
          {
            seq: 1103,
            timestamp: 70_100,
            turnId: "t-incomplete",
            payload: {
              type: "tool_call",
              toolCallId: "tc-fail",
              title: "cat /missing",
              kind: "read",
              status: "failed",
            },
          },
          {
            seq: 1104,
            timestamp: 70_200,
            turnId: "t-incomplete",
            payload: {
              type: "turn_completed",
              turnId: "t-incomplete",
              stopReason: "max_tokens",
            },
          },
        ],
        pendingRequests: [],
      },
      1100,
    );

    const proj3 = projectSessionTurns(store.getSessionSnapshot(sk)!);
    const incTurn = proj3.turns[2]!;
    // Pre-tool "我去检查" MUST NOT become closingAssistantItem, max_tokens MUST NOT be normal completion, and unmeasured +1ms MUST yield undefined durationMs!
    expect(incTurn.closingAssistantItem).toBeUndefined();
    expect(incTurn.isNormalCompletion).toBe(false);
    expect(incTurn.durationMs).toBeUndefined();

    store.destroy();
  });

  it("anchors turn-scoped notices at their chronological trigger position across live streaming, snapshot hydration, and FIFO item eviction", () => {
    const store = createConversationStore({ maxItemsPerSession: 4 });
    const sk = store.createSession({ remoteSessionId: "s-notice-order" });
    const adapter = createHarnessTranscriptAdapter({
      sessionId: "s-notice-order",
      store,
      sessionKey: sk,
    });

    adapter.applyTranscriptPage(
      {
        status: "live",
        epochId: "ep-1",
        cursor: 6,
        stateRevision: 1,
        baseline: { epochId: "ep-1", scopeKey: "full", turnsRevision: 1 },
        turnsSnapshotSeq: 6,
        turns: [
          {
            turnId: "t1",
            turnNumber: 1,
            origin: "user_resume",
            promptText: "Inspect workspace",
            outputText: "No tests were run, as requested.",
            outputTotalChars: 32,
            startedAt: 1_000,
            completedAt: 4_000,
            stopReason: "completed",
            closingSegmentId: "acp-msg-2",
            segments: [
              {
                segmentId: "acp-msg-2",
                firstSeq: 5,
                charOffset: 0,
                charLength: 32,
                byteOffset: 0,
                byteLength: 32,
                isClosing: true,
              },
            ],
          },
        ],
        events: [
          {
            seq: 1,
            timestamp: 1_000,
            turnId: "t1",
            payload: { type: "turn_started", turnId: "t1" },
          },
          {
            seq: 2,
            timestamp: 1_200,
            turnId: "t1",
            payload: {
              type: "tool_call",
              toolCallId: "tc-before-retry",
              title: "read README.md",
              kind: "read",
              status: "completed",
            },
          },
          {
            seq: 3,
            timestamp: 1_500,
            turnId: "t1",
            payload: {
              type: "status_note",
              tone: "warn",
              text: "Retrying upstream request (attempt #2): ECONNRESET",
            },
          },
          {
            seq: 4,
            timestamp: 2_000,
            turnId: "t1",
            payload: {
              type: "tool_call",
              toolCallId: "tc-after-retry",
              title: "read package.json",
              kind: "read",
              status: "completed",
            },
          },
          {
            seq: 5,
            timestamp: 3_000,
            turnId: "t1",
            payload: {
              type: "message_segment",
              segmentId: "acp-msg-2",
              role: "assistant",
              mode: "replace",
              text: "No tests were run, as requested.",
              final: true,
              phase: "final_answer",
            },
          },
          {
            seq: 6,
            timestamp: 4_000,
            turnId: "t1",
            payload: {
              type: "turn_completed",
              turnId: "t1",
              startedAt: 1_000,
              completedAt: 4_000,
              stopReason: "completed",
              closingSegmentId: "acp-msg-2",
            },
          },
        ],
        pendingRequests: [],
      },
      0,
    );

    const turn1 = projectSessionTurns(store.getSessionSnapshot(sk)!).turns[0]!;
    expect(turn1.entries.map((entry) => entry.kind)).toEqual([
      "user",
      "process-group",
      "notice",
      "process-group",
      "assistant",
    ]);
    expect(
      turn1.entries[2]?.kind === "notice" ? turn1.entries[2].item.text : "",
    ).toContain("Retrying upstream request (attempt #2)");
    expect(turn1.closingAssistantItem?.text).toBe(
      "No tests were run, as requested.",
    );

    // Post-reply notice emitted after closingAssistantItem remains after closing without invalidating closingAssistantItem
    store.addNotice(sk, {
      tone: "warn",
      text: "Context compaction failed: quota",
      kind: "status_note",
      turnId: "t1",
    });
    const turn1WithTailNotice = projectSessionTurns(
      store.getSessionSnapshot(sk)!,
    ).turns[0]!;
    expect(turn1WithTailNotice.entries.map((entry) => entry.kind)).toEqual([
      "user",
      "process-group",
      "notice",
      "process-group",
      "assistant",
      "notice",
    ]);
    expect(turn1WithTailNotice.closingAssistantItem?.text).toBe(
      "No tests were run, as requested.",
    );

    // When earlier anchored items are FIFO-evicted (`maxItemsPerSession: 4`), the older notice stays at the leading edge rather than sinking to the tail
    store.upsertToolCall(sk, {
      toolCallId: "tc-evict-1",
      turnId: "t1",
      title: "extra 1",
      status: "completed",
    });
    store.upsertToolCall(sk, {
      toolCallId: "tc-evict-2",
      turnId: "t1",
      title: "extra 2",
      status: "completed",
    });
    const afterEviction = projectSessionTurns(store.getSessionSnapshot(sk)!)
      .turns[0]!;
    expect(afterEviction.entries[0]?.kind).toBe("notice");
    expect(
      afterEviction.entries[0]?.kind === "notice"
        ? afterEviction.entries[0].item.text
        : "",
    ).toContain("Retrying upstream request (attempt #2)");

    store.destroy();
  });
});

describe("@pretty-aui/session review regressions (#01, #02, #03, #04, #13, #19, #20, #27)", () => {
  it("#01 fences reused interaction IDs by registrationId across respond/timer calls and re-registers replaced mirrored definitions", async () => {
    const outbound: unknown[] = [];
    const store = createConversationStore({
      onRespondInteraction: ({ interaction, resolution }) => {
        outbound.push({
          registrationId: interaction.registrationId,
          resolution,
        });
      },
    });
    const sk = store.createSession({ remoteSessionId: "s-reg" });
    store.beginTurn({ sessionKey: sk, turnId: "t1", userText: "Turn 1" });

    const reg1 = store.registerInteraction({
      sessionKey: sk,
      interaction: {
        id: "shared-id",
        sessionId: "s-reg",
        turnId: "t1",
        type: "user_input",
        title: "Enter secret token",
        deadlineAtMs: Date.now() + 10_000,
        questions: [
          {
            id: "q",
            question: "API token",
            isSecret: true,
          },
        ],
      },
    });
    expect(reg1.registrationId).toMatch(/^ireg_\d+$/);

    // Timer pause/resume preserves registrationId
    expect(
      store.pauseInteractionTimer(
        sk,
        "shared-id",
        Date.now(),
        reg1.registrationId,
      ),
    ).toBe(true);
    expect(
      store.getSessionSnapshot(sk)?.pendingInteractions[0]?.registrationId,
    ).toBe(reg1.registrationId);
    expect(
      store.resumeInteractionTimer(
        sk,
        "shared-id",
        Date.now(),
        reg1.registrationId,
      ),
    ).toBe(true);

    // Revoke secret question and immediately register a public question reusing the exact same IDs (same turn AND next turn)
    store.revokeInteraction("shared-id", undefined, sk);
    await reg1.resolution;

    store.settleTurn({ sessionKey: sk, turnId: "t1", status: "completed" });
    store.beginTurn({ sessionKey: sk, turnId: "t2", userText: "Turn 2" });
    const reg2 = store.registerInteraction({
      sessionKey: sk,
      interaction: {
        id: "shared-id",
        sessionId: "s-reg",
        turnId: "t2",
        type: "user_input",
        title: "Public environment name",
        deadlineAtMs: Date.now() + 10_000,
        questions: [
          {
            id: "q",
            question: "Public environment?",
            isSecret: false,
          },
        ],
      },
    });
    expect(reg2.registrationId).not.toBe(reg1.registrationId);

    // Stale timer callbacks carrying reg1.registrationId silently no-op
    expect(
      store.pauseInteractionTimer(
        sk,
        "shared-id",
        Date.now(),
        reg1.registrationId,
      ),
    ).toBe(false);
    expect(
      store.holdInteractionTimer(sk, "shared-id", reg1.registrationId),
    ).toBe(false);
    expect(
      store.getSessionSnapshot(sk)?.pendingInteractions[0]?.holdIndefinitely,
    ).toBeUndefined();

    // Stale submit carrying reg1's secret answer is rejected before reaching outbound or settled summary
    expect(() =>
      store.respondInteraction({
        sessionKey: sk,
        interactionId: "shared-id",
        expectedRegistrationId: reg1.registrationId,
        resolution: {
          type: "user_input",
          answers: { q: "SYNTHETIC_SECRET_VALUE" },
        },
      }),
    ).toThrow(expect.objectContaining({ code: "STALE_INTERACTION" }));
    expect(outbound).toHaveLength(0);
    expect(store.getSessionSnapshot(sk)?.pendingInteractions).toHaveLength(1);

    // Unscoped interaction also rejects mismatched expectedTurnId
    store.settleTurn({ sessionKey: sk, turnId: "t2", status: "completed" });
    const unscoped = store.registerInteraction({
      sessionKey: sk,
      interaction: {
        id: "unscoped-id",
        sessionId: "s-reg",
        type: "permission",
        title: "Global perm",
        options: [{ id: "ok", name: "Allow", kind: "allow_once" }],
      },
    });
    expect(() =>
      store.respondInteraction({
        sessionKey: sk,
        interactionId: "unscoped-id",
        expectedTurnId: "t2",
        expectedRegistrationId: unscoped.registrationId,
        resolution: {
          type: "permission",
          decision: { outcome: "selected", optionId: "ok" },
        },
      }),
    ).toThrow(expect.objectContaining({ code: "STALE_INTERACTION" }));

    // Mirrored polling request reusing requestId with changed definition/turn gets a fresh registrationId
    const pollStore = createCardStore({ sessionKey: "card_mirror" });
    const adapter = createHarnessTranscriptAdapter({
      sessionId: "s-mirror",
      store: pollStore,
      sessionKey: pollStore.sessionKey,
    });
    adapter.applyTranscriptPage({
      status: "live",
      epochId: "ep1",
      stateRevision: 1,
      cursor: 1,
      events: [],
      turns: [],
      pendingRequests: [
        {
          requestId: "r-reuse",
          sessionId: "s-mirror",
          turnId: "t1",
          kind: "user_input",
          title: "Secret prompt",
          questions: [{ id: "q", question: "Token?", isSecret: true }],
        },
      ],
    });
    const firstMirroredRegId =
      pollStore.getSessionSnapshot().pendingInteractions[0]?.registrationId;
    expect(firstMirroredRegId).toBeTruthy();

    adapter.applyTranscriptPage({
      status: "live",
      epochId: "ep1",
      stateRevision: 2,
      cursor: 2,
      events: [],
      turns: [],
      pendingRequests: [
        {
          requestId: "r-reuse",
          sessionId: "s-mirror",
          turnId: "t2",
          kind: "user_input",
          title: "Public prompt",
          questions: [{ id: "q", question: "Public?", isSecret: false }],
        },
      ],
    });
    const secondMirrored =
      pollStore.getSessionSnapshot().pendingInteractions[0];
    expect(
      secondMirrored?.type === "user_input" ? secondMirrored.title : undefined,
    ).toBe("Public prompt");
    expect(secondMirrored?.registrationId).not.toBe(firstMirroredRegId);

    expect(JSON.stringify(store.getSessionSnapshot(sk))).not.toContain(
      "SYNTHETIC_SECRET_VALUE",
    );
    pollStore.destroy();
    store.destroy();
  });

  it("#02 delivers recommended timeout answers through onRespondInteraction once, surfaces transport errors, settles non-recommended deadlines as expired, and re-presents still-pending remote requests", async () => {
    vi.useFakeTimers();
    try {
      const responded: unknown[] = [];
      const resolved: unknown[] = [];
      let failNext = false;
      const cardStore = createCardStore({
        sessionKey: "card_timed",
        onRespondInteraction: ({ interactionId, resolution }) => {
          responded.push({ interactionId, resolution });
          if (failNext) {
            return Promise.reject(new Error("Host unreachable"));
          }
        },
        onInteractionResolved: (id, resolution) => {
          resolved.push({ id, resolution });
        },
      });

      // 1. Recommended timeout submits through respondInteraction once
      const recReg = cardStore.registerInteraction({
        sessionKey: cardStore.sessionKey,
        interaction: {
          id: "q-rec",
          sessionId: "s-timed",
          type: "user_input",
          title: "Pick target",
          deadlineAtMs: Date.now() + 20,
          timeoutPolicy: "recommended",
          questions: [
            {
              id: "choice",
              question: "Which option?",
              options: [{ label: "A (Recommended)" }, { label: "B" }],
            },
          ],
        },
      });

      // CardStore timer pause/resume/hold methods work directly on CardViewStore
      expect(
        cardStore.pauseInteractionTimer(
          cardStore.sessionKey,
          "q-rec",
          Date.now(),
          recReg.registrationId,
        ),
      ).toBe(true);
      await vi.advanceTimersByTimeAsync(50);
      expect(responded).toHaveLength(0);
      expect(
        cardStore.resumeInteractionTimer(
          cardStore.sessionKey,
          "q-rec",
          Date.now(),
          recReg.registrationId,
        ),
      ).toBe(true);

      await vi.advanceTimersByTimeAsync(25);
      expect(await recReg.resolution).toEqual({
        type: "user_input",
        answers: { choice: "A" },
      });
      expect(responded).toHaveLength(1);
      expect(resolved).toHaveLength(1);
      expect(cardStore.getSessionSnapshot().pendingInteractions).toHaveLength(
        0,
      );

      // 2. Transport rejection on timed recommended delivery surfaces submitError instead of false local success
      failNext = true;
      cardStore.registerInteraction({
        sessionKey: cardStore.sessionKey,
        interaction: {
          id: "q-fail",
          sessionId: "s-timed",
          type: "user_input",
          title: "Retryable timed submit",
          deadlineAtMs: Date.now() + 10,
          timeoutPolicy: "recommended",
          questions: [
            {
              id: "choice",
              question: "Which option?",
              options: [{ label: "(Recommended) A" }],
            },
          ],
        },
      });
      await vi.advanceTimersByTimeAsync(20);
      const pendingAfterReject =
        cardStore.getSessionSnapshot().pendingInteractions[0];
      expect(pendingAfterReject?.id).toBe("q-fail");
      expect(pendingAfterReject?.submitting).toBe(false);
      expect(pendingAfterReject?.submitError).toContain("Host unreachable");
      // Resolved count did NOT increment on failed host delivery
      expect(resolved).toHaveLength(1);
      cardStore.revokeInteraction("q-fail");
      failNext = false;

      // 3. Expiry during in-flight manual submission never double-submits
      let releaseInFlight!: () => void;
      let slowCalls = 0;
      const slowCard = createCardStore({
        sessionKey: "card_slow",
        onRespondInteraction: () => {
          slowCalls += 1;
          return new Promise<void>((r) => {
            releaseInFlight = r;
          });
        },
      });
      slowCard.registerInteraction({
        sessionKey: "card_slow",
        interaction: {
          id: "q-inflight",
          sessionId: "s-slow",
          type: "user_input",
          title: "In-flight",
          deadlineAtMs: Date.now() + 15,
          timeoutPolicy: "recommended",
          questions: [
            {
              id: "choice",
              question: "Pick",
              options: [{ label: "A (Recommended)" }, { label: "B" }],
            },
          ],
        },
      });
      slowCard.respondInteraction({
        sessionKey: "card_slow",
        interactionId: "q-inflight",
        resolution: { type: "user_input", answers: { choice: "B" } },
      });
      await vi.advanceTimersByTimeAsync(50);
      expect(slowCalls).toBe(1);
      releaseInFlight();
      await Promise.resolve();
      slowCard.destroy();

      // 4. Passive expiry without recommended choice settles with outcome "expired" and polling re-presents a repeated pending page
      const conv = createConversationStore({
        onRespondInteraction: () => {
          throw new Error("Passive expiry must not send fake cancel to host");
        },
      });
      const sk = conv.createSession({ remoteSessionId: "s-exp" });
      const adapter = createHarnessTranscriptAdapter({
        sessionId: "s-exp",
        store: conv,
        sessionKey: sk,
      });
      adapter.applyTranscriptPage({
        status: "live",
        epochId: "ep-1",
        stateRevision: 1,
        cursor: 1,
        events: [],
        turns: [],
        pendingRequests: [
          {
            requestId: "req-exp",
            sessionId: "s-exp",
            kind: "permission",
            title: "Approve deploy",
            options: [{ optionId: "ok", label: "Allow", kind: "allow_once" }],
          },
        ],
      });
      // Simulate local timer expiry on another timed request + verify outcome="expired"
      const timedCancel = conv.registerInteraction({
        sessionKey: sk,
        interaction: {
          id: "local-timed",
          sessionId: "s-exp",
          type: "permission",
          title: "Timed approval",
          deadlineAtMs: Date.now() + 10,
          timeoutPolicy: "cancel",
          options: [{ id: "ok", name: "Allow", kind: "allow_once" }],
        },
      });
      await vi.advanceTimersByTimeAsync(15);
      await timedCancel.resolution;
      expect(
        conv
          .getSessionSnapshot(sk)
          ?.settledInteractions.find((s) => s.interactionId === "local-timed"),
      ).toMatchObject({
        outcome: "expired",
        cancelled: true,
      });

      // Also verify that if a mirrored request expires locally, a subsequent poll still reporting it pending re-presents it
      conv.revokeInteraction("req-exp", undefined, sk);
      adapter.applyTranscriptPage({
        status: "live",
        epochId: "ep-1",
        stateRevision: 2,
        cursor: 2,
        events: [],
        turns: [],
        pendingRequests: [
          {
            requestId: "req-exp",
            sessionId: "s-exp",
            kind: "permission",
            title: "Approve deploy",
            options: [{ optionId: "ok", label: "Allow", kind: "allow_once" }],
          },
        ],
      });
      expect(
        conv.getSessionSnapshot(sk)?.pendingInteractions.map((p) => p.id),
      ).toEqual(["req-exp"]);

      conv.destroy();
      cardStore.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("#03 enforces request ownership and generation across session A->B->A, pin changes, reversed epochs, delayed expired pages, and post-reset slices", async () => {
    const store = createCardStore({ sessionKey: "card_owner" });
    const adapter = createHarnessTranscriptAdapter({
      sessionId: "one",
      store,
      sessionKey: store.sessionKey,
    });

    // 1. Live page at cursor 2, revision 3 resists delayed expired page at cursor 1, revision 1
    adapter.applyTranscriptPage({
      status: "live",
      epochId: "ep-1",
      stateRevision: 3,
      session: { sessionId: "one", state: "running" },
      cursor: 2,
      events: [],
      turns: [
        {
          turnId: "t1",
          turnNumber: 1,
          origin: "user_side",
          promptText: "Live prompt",
          outputText: "Live output",
        },
      ],
      pendingRequests: [],
    });
    const staleExpired = adapter.applyTranscriptPage({
      status: "expired",
      epochId: "ep-1",
      stateRevision: 1,
      cursor: 1,
      events: [],
      turns: [],
      pendingRequests: [],
    });
    expect(staleExpired.stale).toBe(true);
    expect(staleExpired.shouldContinuePolling).toBe(true);
    expect(adapter.getSnapshot().status).toBe("live");
    expect(store.getSessionSnapshot().phase).toBe("running");

    // 2. Session A -> B -> A and wrong-session page at cursor 0
    const reqOneOld = adapter.getNextPollParams();
    adapter.setSession("two");
    const wrongSessionRes = adapter.applyTranscriptPage(
      {
        status: "live",
        session: { sessionId: "one", state: "idle" },
        cursor: 1,
        events: [],
        turns: [
          {
            turnId: "t-old",
            turnNumber: 1,
            origin: "user_side",
            promptText: "Old one",
            outputText: "Old reply",
          },
        ],
        pendingRequests: [],
      },
      0,
    );
    expect(wrongSessionRes.stale).toBe(true);
    expect(adapter.getSnapshot().sessionId).toBe("two");
    expect(store.getSessionSnapshot().items).toHaveLength(0);

    // Switch back to "one" (A -> B -> A): old reqOneOld from generation 1 is rejected!
    adapter.setSession("one");
    expect(
      adapter.applyTranscriptPage(
        {
          status: "live",
          session: { sessionId: "one", state: "idle" },
          cursor: 1,
          events: [],
          turns: [
            {
              turnId: "t-gen1",
              turnNumber: 1,
              origin: "user_side",
              promptText: "Stale generation A",
              outputText: "Should not apply",
            },
          ],
          pendingRequests: [],
        },
        reqOneOld,
      ).stale,
    ).toBe(true);
    expect(store.getSessionSnapshot().items).toHaveLength(0);

    // 3. Pin change on same sessionId & reversed epoch responses via async fetchPage / fetchTurnOutputSlice
    adapter.setSession("one", { kind: "card", pinnedTurnId: "pin-1" });
    let resolvePin1Page!: (
      page: Parameters<typeof adapter.applyTranscriptPage>[0],
    ) => void;
    const pin1Fetch = adapter.fetchPage(
      () =>
        new Promise((res) => {
          resolvePin1Page = res;
        }),
    );
    adapter.setPinnedTurnId("pin-2");
    resolvePin1Page({
      status: "live",
      session: { sessionId: "one", state: "idle" },
      cursor: 1,
      events: [],
      turns: [
        {
          turnId: "pin-1",
          turnNumber: 1,
          origin: "user_side",
          promptText: "Pin 1",
          outputText: "Pin 1 out",
        },
      ],
      pendingRequests: [],
    });
    expect((await pin1Fetch).stale).toBe(true);

    // Reversed epoch responses: reqEpochOld issued before reqEpochNew, reqEpochNew lands first
    adapter.setPinnedTurnId(undefined);
    const reqEpochOld = adapter.getNextPollParams();
    const reqEpochNew = adapter.getNextPollParams();
    adapter.applyTranscriptPage(
      {
        status: "live",
        epochId: "ep-new",
        stateRevision: 1,
        cursor: 1,
        events: [],
        turns: [
          {
            turnId: "t-new",
            turnNumber: 1,
            origin: "user_side",
            promptText: "New epoch",
            outputText: "New answer",
            outputTruncated: true,
            outputTotalChars: 20,
          },
        ],
        pendingRequests: [],
      },
      reqEpochNew,
    );
    const reversedOld = adapter.applyTranscriptPage(
      {
        status: "live",
        epochId: "ep-old",
        stateRevision: 9,
        cursor: 9,
        events: [],
        turns: [],
        pendingRequests: [],
      },
      reqEpochOld,
    );
    expect(reversedOld.stale).toBe(true);
    expect(adapter.getSnapshot().epochId).toBe("ep-new");

    // 4. Stale slice at offset 0 after reset never materializes an unknown turn
    let resolveSlice!: (val: { offset: number; slice: string }) => void;
    const pendingSlice = adapter.fetchTurnOutputSlice(
      "t-new",
      () =>
        new Promise((res) => {
          resolveSlice = res;
        }),
    );
    adapter.reset();
    resolveSlice({ offset: 0, slice: "Ghost turn text" });
    expect((await pendingSlice).applied).toBe(false);
    expect(
      adapter.appendTurnOutputSlice({
        turnId: "unknown-turn",
        offset: 0,
        slice: "Ghost direct slice",
      }).applied,
    ).toBe(false);
    expect(adapter.getSnapshot().turns).toHaveLength(0);
    expect(store.getSessionSnapshot().items).toHaveLength(0);

    adapter.destroy();
    store.destroy();
  });

  it("#04 preserves loaded slices across repeated truncated previews, applies equal-length and shorter authoritative edits, and never suppresses unhydrated segment descriptors", () => {
    const store = createCardStore({ sessionKey: "card_p4" });
    const adapter = createHarnessTranscriptAdapter({
      sessionId: "s-p4",
      store,
      sessionKey: store.sessionKey,
    });

    const segDesc = [
      {
        segmentId: "s1",
        firstSeq: 1,
        charOffset: 0,
        charLength: 6,
        byteOffset: 0,
        byteLength: 6,
        isClosing: true,
      },
    ];

    // 1. Exact reproduction table: Preview "ab" -> Slice "cd" at 2 -> Repeated preview "ab" at newer revision -> Slice "ef" at 4 => "abcdef" Complete!
    adapter.applyTranscriptPage({
      status: "live",
      epochId: "ep1",
      stateRevision: 1,
      cursor: 1,
      turnsSnapshotSeq: 1,
      events: [],
      turns: [
        {
          turnId: "t1",
          turnNumber: 1,
          origin: "user_side",
          promptText: "Ask",
          outputText: "ab",
          outputTotalChars: 6,
          outputByteLength: 6,
          outputNextByteOffset: 2,
          outputTruncated: true,
          completedAt: 100,
          startedAt: 50,
          stopReason: "completed",
          closingSegmentId: "s1",
          segments: segDesc,
        },
      ],
      pendingRequests: [],
    });
    expect(store.readTurnAssistantText?.(store.sessionKey, "t1")).toBe("ab");
    expect(
      store.getSessionSnapshot().truncatedTurnOutputs?.["t1"]?.nextByteOffset,
    ).toBe(2);

    expect(
      adapter.appendTurnOutputSlice({
        turnId: "t1",
        offset: 2,
        slice: "cd",
        totalChars: 6,
        totalBytes: 6,
        nextByteOffset: 4,
        truncated: true,
      }).applied,
    ).toBe(true);
    expect(store.readTurnAssistantText?.(store.sessionKey, "t1")).toBe("abcd");
    expect(
      store.getSessionSnapshot().truncatedTurnOutputs?.["t1"]?.nextByteOffset,
    ).toBe(4);

    // Same preview "ab" at newer revision 2 MUST preserve "abcd" and nextByteOffset 4
    adapter.applyTranscriptPage({
      status: "live",
      epochId: "ep1",
      stateRevision: 2,
      cursor: 2,
      turnsSnapshotSeq: 2,
      events: [],
      turns: [
        {
          turnId: "t1",
          turnNumber: 1,
          origin: "user_side",
          promptText: "Ask",
          outputText: "ab",
          outputTotalChars: 6,
          outputByteLength: 6,
          outputNextByteOffset: 2,
          outputTruncated: true,
          completedAt: 100,
          startedAt: 50,
          stopReason: "completed",
          closingSegmentId: "s1",
          segments: segDesc,
        },
      ],
      pendingRequests: [],
    });
    expect(store.readTurnAssistantText?.(store.sessionKey, "t1")).toBe("abcd");
    expect(
      store.getSessionSnapshot().truncatedTurnOutputs?.["t1"]?.nextByteOffset,
    ).toBe(4);

    expect(
      adapter.appendTurnOutputSlice({
        turnId: "t1",
        offset: 4,
        slice: "ef",
        totalChars: 6,
        totalBytes: 6,
        nextByteOffset: 6,
        truncated: false,
      }).applied,
    ).toBe(true);
    expect(store.readTurnAssistantText?.(store.sessionKey, "t1")).toBe(
      "abcdef",
    );
    expect(
      store.getSessionSnapshot().truncatedTurnOutputs?.["t1"],
    ).toBeUndefined();

    // 2. Authoritative equal-length ("abcdef" -> "uvwxyz") and shorter ("uvwxyz" -> "xy") edits on both segmented and unsegmented turns
    adapter.applyTranscriptPage({
      status: "live",
      epochId: "ep1",
      stateRevision: 3,
      cursor: 3,
      turnsSnapshotSeq: 3,
      events: [],
      turns: [
        {
          turnId: "t1",
          turnNumber: 1,
          origin: "user_side",
          promptText: "Ask",
          outputText: "uvwxyz",
          outputTotalChars: 6,
          completedAt: 100,
          startedAt: 50,
          stopReason: "completed",
          closingSegmentId: "s1",
          segments: segDesc,
        },
        {
          turnId: "t2",
          turnNumber: 2,
          origin: "user_side",
          promptText: "Unseg",
          outputText: "abcdef",
          completedAt: 200,
          startedAt: 150,
          stopReason: "completed",
        },
      ],
      pendingRequests: [],
    });
    expect(store.readTurnAssistantText?.(store.sessionKey, "t1")).toBe(
      "uvwxyz",
    );
    expect(store.readTurnAssistantText?.(store.sessionKey, "t2")).toBe(
      "abcdef",
    );

    adapter.applyTranscriptPage({
      status: "live",
      epochId: "ep1",
      stateRevision: 4,
      cursor: 4,
      turnsSnapshotSeq: 4,
      events: [],
      turns: [
        {
          turnId: "t1",
          turnNumber: 1,
          origin: "user_side",
          promptText: "Ask",
          outputText: "xy",
          outputTotalChars: 2,
          completedAt: 100,
          startedAt: 50,
          stopReason: "completed",
          closingSegmentId: "s1",
          segments: [
            {
              segmentId: "s1",
              firstSeq: 1,
              charOffset: 0,
              charLength: 2,
              byteOffset: 0,
              byteLength: 2,
              isClosing: true,
            },
          ],
        },
        {
          turnId: "t2",
          turnNumber: 2,
          origin: "user_side",
          promptText: "Unseg",
          outputText: "z",
          completedAt: 200,
          startedAt: 150,
          stopReason: "completed",
        },
      ],
      pendingRequests: [],
    });
    expect(store.readTurnAssistantText?.(store.sessionKey, "t1")).toBe("xy");
    expect(store.readTurnAssistantText?.(store.sessionKey, "t2")).toBe("z");

    // 3. Segment descriptors without outputText do NOT suppress message_segment events at seq <= turnsSnapshotSeq
    adapter.reset();
    const resNoOut = adapter.applyTranscriptPage({
      status: "live",
      epochId: "ep2",
      stateRevision: 1,
      cursor: 1,
      turnsSnapshotSeq: 1,
      turns: [
        {
          turnId: "t-desc",
          turnNumber: 1,
          origin: "user_side",
          promptText: "Hello",
          segments: segDesc,
        },
      ],
      events: [
        {
          seq: 1,
          timestamp: 10,
          turnId: "t-desc",
          payload: {
            type: "message_segment",
            segmentId: "s1",
            role: "assistant",
            mode: "replace",
            text: "abcdef",
            final: true,
          },
        },
      ],
      pendingRequests: [],
    });
    expect(resNoOut.appliedEventsCount).toBe(1);
    expect(store.readTurnAssistantText?.(store.sessionKey, "t-desc")).toBe(
      "abcdef",
    );

    adapter.destroy();
    store.destroy();
  });

  it("#13 prunes settled adapter bodies on the first full page (including stopReason-only turns) and retires truncatedTurnOutputs on eviction", () => {
    const card = createCardStore({ sessionKey: "card_p13", maxItems: 4 });
    const adapter = createHarnessTranscriptAdapter({
      sessionId: "s-p13",
      store: card,
      sessionKey: card.sessionKey,
    });

    const turns300 = Array.from({ length: 300 }, (_, i) => ({
      turnId: `t-${i + 1}`,
      turnNumber: i + 1,
      origin: "user_side" as const,
      promptText: `Prompt ${i + 1}`,
      outputText: `Body ${i + 1} `.repeat(20),
      // Half have completedAt, half have stopReason only (unmeasured)
      ...(i % 2 === 0
        ? { startedAt: 10, completedAt: 20 }
        : { stopReason: "completed" }),
    }));

    adapter.applyTranscriptPage({
      status: "live",
      epochId: "ep-300",
      stateRevision: 1,
      cursor: 300,
      events: [],
      turns: turns300,
      pendingRequests: [],
    });

    const retainedBodiesInCardMode = adapter
      .getSnapshot()
      .turns.filter((t) => t.outputText !== undefined);
    expect(retainedBodiesInCardMode.length).toBeLessThanOrEqual(2);

    // Standalone detached adapter also prunes to <= 32 on the very first full page
    const detached = createHarnessTranscriptAdapter({
      sessionId: "s-detached",
    });
    detached.applyTranscriptPage({
      status: "retained",
      cursor: 300,
      events: [],
      turns: turns300,
      pendingRequests: [],
    });
    expect(
      detached.getSnapshot().turns.filter((t) => t.outputText !== undefined)
        .length,
    ).toBeLessThanOrEqual(32);

    // 100 truncated turns through a 4-item store retire their truncation entries on eviction
    const truncCard = createCardStore({ sessionKey: "card_tr", maxItems: 4 });
    for (let i = 1; i <= 100; i += 1) {
      truncCard.beginTurn({
        sessionKey: truncCard.sessionKey,
        turnId: `tr-${i}`,
        ...(i % 2 === 0 ? { userText: `u-${i}` } : {}),
      });
      truncCard.setTruncatedTurnOutput?.(truncCard.sessionKey, `tr-${i}`, {
        turnId: `tr-${i}`,
        loadedChars: 100,
        nextByteOffset: 100,
        totalChars: 500,
      });
      truncCard.settleTurn({
        sessionKey: truncCard.sessionKey,
        turnId: `tr-${i}`,
        status: "completed",
      });
    }
    const truncSnap = truncCard.getSessionSnapshot();
    expect(truncSnap.turns?.length ?? 0).toBeLessThanOrEqual(4);
    expect(
      Object.keys(truncSnap.truncatedTurnOutputs ?? {}).length,
    ).toBeLessThanOrEqual(4);

    truncCard.destroy();
    detached.destroy();
    adapter.destroy();
    card.destroy();
  });

  it("#19, #20 & #27 retain dequeued preview disposers without recording unsent history, preserve long pasted drafts until Send/Queue, and subtract base64 padding", () => {
    const store = createConversationStore({
      maxSingleFileBytes: 4,
      allowFiles: true,
    });
    const sk = store.createSession({ remoteSessionId: "s-comp" });

    // #27: 4-byte "abcd" encoded as "YWJjZA==" (length 8 with '==' padding) decodes to 4 bytes, not 6!
    const att4 = store.composer.addAttachment(sk, {
      kind: "file",
      name: "four.txt",
      mimeType: "text/plain",
      byteLength: 0,
      dataBase64: "YWJjZA==",
    });
    expect(att4.byteLength).toBe(4);
    store.composer.removeAttachment(sk, att4.id);

    // 5-byte "abcde" ("YWJjZGU=", single '=' padding -> 5 bytes) exceeds maxSingleFileBytes: 4
    expect(() =>
      store.composer.addAttachment(sk, {
        kind: "file",
        name: "five.txt",
        mimeType: "text/plain",
        byteLength: 0,
        dataBase64: "YWJjZGU=",
      }),
    ).toThrow(expect.objectContaining({ code: "IMAGE_BUDGET_EXCEEDED" }));

    // allowFiles: false forwarded from createConversationStore rejects generic files
    const noFilesStore = createConversationStore({ allowFiles: false });
    const nfSk = noFilesStore.createSession({ remoteSessionId: "s-nf" });
    expect(() =>
      noFilesStore.composer.addAttachment(nfSk, {
        kind: "file",
        name: "note.txt",
        mimeType: "text/plain",
        byteLength: 3,
      }),
    ).toThrow(expect.objectContaining({ code: "INVALID_ATTACHMENT" }));
    noFilesStore.destroy();

    // #19: Dequeued prompt keeps preview disposer until destroy() and never pollutes prompt history before commitSend
    let revokedDequeued = 0;
    store.composer.setText(sk, "never sent");
    store.composer.addAttachment(sk, {
      kind: "file",
      name: "q.txt",
      mimeType: "text/plain",
      byteLength: 4,
      dataBase64: "YWJjZA==",
      previewUrl: "blob:queued-1",
      revokePreview: () => {
        revokedDequeued += 1;
      },
    });
    store.composer.enqueueDraft(sk);
    expect(store.composer.recallHistory(sk, "previous")).toBeNull();
    const dequeued = store.composer.dequeueNextPrompt(sk);
    expect(dequeued?.text).toBe("never sent");
    expect(revokedDequeued).toBe(0);

    // #20: Long pasted draft (262,144 + astral emoji + "END") is preserved without silent truncation, and rejected cleanly on beginSend & enqueueDraft
    const longDraft = `${"a".repeat(262_143)}😀END`;
    store.composer.setText(sk, longDraft);
    expect(store.composer.getSnapshot(sk).text).toBe(longDraft);
    expect(store.composer.getSnapshot(sk).maxDraftChars).toBe(262_144);
    expect(() => store.composer.beginSend(sk)).toThrow(
      expect.objectContaining({ code: "INVALID_CONFIGURATION" }),
    );
    expect(() => store.composer.enqueueDraft(sk)).toThrow(
      expect.objectContaining({ code: "INVALID_CONFIGURATION" }),
    );
    // Draft remains unlocked and completely intact after send/queue refusal
    expect(store.composer.getSnapshot(sk).locked).toBe(false);
    expect(store.composer.getSnapshot(sk).text).toBe(longDraft);

    store.destroy();
    expect(revokedDequeued).toBe(1);
  });

  it("does not materialize phantom empty assistant bubbles on running outputText='' snapshots and preserves thought segments across completion", () => {
    const store = createCardStore({ sessionKey: "sk_stream_fold" });
    const adapter = createHarnessTranscriptAdapter({
      sessionId: "s-fold",
      store,
      sessionKey: store.sessionKey,
    });

    // Initial full snapshot of a newly started running turn with outputText: ""
    adapter.applyTranscriptPage({
      status: "live",
      epochId: "ep-fold",
      stateRevision: 1,
      cursor: 0,
      baseline: { epochId: "ep-fold", scopeKey: "recent:50", turnsRevision: 1 },
      turnsSnapshotSeq: 0,
      turns: [
        {
          turnId: "t-fold",
          turnNumber: 1,
          origin: "user_side",
          promptText: "Explain folding",
          startedAt: 1000,
          outputText: "",
        },
      ],
      events: [],
      pendingRequests: [],
    });
    expect(
      store
        .getSessionSnapshot()
        .items.filter((i) => i.kind === "message" && i.role === "assistant"),
    ).toHaveLength(0);

    // Stream thought segment -> tool call -> assistant closing segment (turnsOmitted: true)
    adapter.applyTranscriptPage(
      {
        status: "live",
        epochId: "ep-fold",
        stateRevision: 2,
        cursor: 3,
        baseline: {
          epochId: "ep-fold",
          scopeKey: "recent:50",
          turnsRevision: 1,
        },
        turnsOmitted: true,
        turns: [],
        events: [
          {
            seq: 1,
            timestamp: 1100,
            turnId: "t-fold",
            payload: {
              type: "message_segment",
              segmentId: "seg-thought-1",
              role: "thought",
              mode: "append",
              text: "Thinking...",
              final: true,
            },
          },
          {
            seq: 2,
            timestamp: 1200,
            turnId: "t-fold",
            payload: {
              type: "tool_call",
              toolCallId: "tc-1",
              title: "read",
              kind: "read",
              status: "completed",
            },
          },
          {
            seq: 3,
            timestamp: 1300,
            turnId: "t-fold",
            payload: {
              type: "message_segment",
              segmentId: "seg-ans-1",
              role: "assistant",
              mode: "append",
              text: "Final answer!",
              final: true,
            },
          },
        ],
        pendingRequests: [],
      },
      0,
    );

    // Complete turn with full turn snapshot containing assistant segments only
    adapter.applyTranscriptPage(
      {
        status: "live",
        epochId: "ep-fold",
        stateRevision: 3,
        cursor: 4,
        baseline: {
          epochId: "ep-fold",
          scopeKey: "recent:50",
          turnsRevision: 2,
        },
        turnsSnapshotSeq: 4,
        turns: [
          {
            turnId: "t-fold",
            turnNumber: 1,
            origin: "user_side",
            promptText: "Explain folding",
            startedAt: 1000,
            completedAt: 5000,
            timingProvenance: "measured",
            stopReason: "completed",
            closingSegmentId: "seg-ans-1",
            segments: [
              {
                segmentId: "seg-ans-1",
                firstSeq: 3,
                charOffset: 0,
                charLength: 13,
                byteOffset: 0,
                byteLength: 13,
                afterTool: true,
                isClosing: true,
              },
            ],
            segmentsComplete: true,
            outputText: "Final answer!",
          },
        ],
        events: [
          {
            seq: 4,
            timestamp: 5000,
            turnId: "t-fold",
            payload: {
              type: "turn_completed",
              turnId: "t-fold",
              stopReason: "completed",
              startedAt: 1000,
              completedAt: 5000,
              closingSegmentId: "seg-ans-1",
            },
          },
        ],
        pendingRequests: [],
      },
      3,
    );

    const snap = store.getSessionSnapshot();
    expect(
      snap.items.map((i) =>
        i.kind === "message" ? `${i.role}:${i.text}` : i.kind,
      ),
    ).toEqual([
      "user:Explain folding",
      "thought:Thinking...",
      "tool",
      "assistant:Final answer!",
    ]);
    const projected = projectSessionTurns(snap);
    expect(projected.turns[0]?.closingAssistantItem?.text).toBe(
      "Final answer!",
    );
    adapter.reset();
    store.destroy();
  });

  it("preserves chronological turn order when earlier turns have no live events (ring eviction / unsegmented history) and defers future segments across nextCursor pages", () => {
    // 1. Exact Codex subagent ring-eviction scenario:
    //    turn-1 was cancelled with 0 assistant output (events evicted from live ring),
    //    turn-2 streamed >15,000 deltas leaving only gap + tail turn-2 events in page.events.
    const store1 = createCardStore();
    const adapter1 = createHarnessTranscriptAdapter({
      sessionId: "s-codex-evicted",
      scope: { kind: "full" },
      store: store1,
      sessionKey: store1.sessionKey,
    });
    adapter1.applyTranscriptPage(
      {
        status: "live",
        epochId: "ep-codex",
        stateRevision: 10,
        cursor: 16231,
        baseline: {
          epochId: "ep-codex",
          scopeKey: "full:50",
          turnsRevision: 2,
        },
        turnsSnapshotSeq: 16231,
        turns: [
          {
            turnId: "turn-1",
            turnNumber: 1,
            origin: "parent",
            promptText: "Review slides.html source (turn 1)",
            startedAt: 1000,
            completedAt: 2000,
            timingProvenance: "measured",
            stopReason: "cancelled",
            segments: [],
            segmentsComplete: true,
            outputText: "",
          },
          {
            turnId: "turn-2",
            turnNumber: 2,
            origin: "parent",
            promptText: "Static review only (turn 2)",
            startedAt: 3000,
            completedAt: 9000,
            timingProvenance: "measured",
            stopReason: "completed",
            closingSegmentId: "msg-final",
            segments: [
              {
                segmentId: "msg-final",
                firstSeq: 611,
                charOffset: 0,
                charLength: 19,
                byteOffset: 0,
                byteLength: 19,
                afterTool: true,
                isClosing: true,
              },
            ],
            segmentsComplete: true,
            outputText: "P1-04 | Slide 04/06",
          },
        ],
        events: [
          {
            seq: 15459,
            timestamp: 8000,
            payload: { type: "gap", omittedEvents: 15459, beforeSeq: 15460 },
          },
          {
            seq: 16230,
            timestamp: 8900,
            turnId: "turn-2",
            payload: {
              type: "message_segment",
              segmentId: "msg-final",
              role: "assistant",
              mode: "append",
              text: "06",
            },
          },
          {
            seq: 16231,
            timestamp: 9000,
            turnId: "turn-2",
            payload: {
              type: "turn_completed",
              turnId: "turn-2",
              stopReason: "completed",
              startedAt: 3000,
              completedAt: 9000,
              closingSegmentId: "msg-final",
            },
          },
        ],
        pendingRequests: [],
      },
      0,
    );

    const snap1 = store1.getSessionSnapshot();
    expect(snap1.turns.map((t) => t.turnId)).toEqual(["turn-1", "turn-2"]);
    expect(
      snap1.items
        .filter((i) => i.kind !== "gap")
        .map((i) =>
          i.kind === "message"
            ? `${i.turnId}:${i.role}:${i.text}`
            : `${i.turnId}:${i.kind}`,
        ),
    ).toEqual([
      "turn-1:user:Review slides.html source (turn 1)",
      "turn-2:user:Static review only (turn 2)",
      "turn-2:assistant:P1-04 | Slide 04/06",
    ]);
    expect(projectSessionTurns(snap1).turns.map((t) => t.turnId)).toEqual([
      "turn-1",
      "turn-2",
    ]);
    adapter1.destroy();
    store1.destroy();

    // 2. Unsegmented historical turn-1 (no events) + evented live turn-2 stays strictly [turn-1, turn-2]
    const store2 = createCardStore();
    const adapter2 = createHarnessTranscriptAdapter({
      sessionId: "s-unseg",
      scope: { kind: "full" },
      store: store2,
      sessionKey: store2.sessionKey,
    });
    adapter2.applyTranscriptPage(
      {
        status: "live",
        epochId: "ep-unseg",
        stateRevision: 2,
        cursor: 12,
        baseline: {
          epochId: "ep-unseg",
          scopeKey: "full:50",
          turnsRevision: 2,
        },
        turnsSnapshotSeq: 12,
        turns: [
          {
            turnId: "t-hist",
            turnNumber: 1,
            origin: "user_side",
            promptText: "First question",
            startedAt: 100,
            completedAt: 200,
            stopReason: "completed",
            outputText: "First answer",
          },
          {
            turnId: "t-live",
            turnNumber: 2,
            origin: "user_side",
            promptText: "Second question",
            startedAt: 300,
            outputText: "",
          },
        ],
        events: [
          {
            seq: 10,
            timestamp: 300,
            turnId: "t-live",
            payload: {
              type: "turn_started",
              turnId: "t-live",
              promptPreview: "Second question",
              startedAt: 300,
            },
          },
          {
            seq: 11,
            timestamp: 310,
            turnId: "t-live",
            payload: {
              type: "tool_call",
              toolCallId: "tc-live",
              title: "rg foo",
              kind: "search",
              status: "completed",
            },
          },
        ],
        pendingRequests: [],
      },
      0,
    );
    const snap2 = store2.getSessionSnapshot();
    expect(snap2.turns.map((t) => t.turnId)).toEqual(["t-hist", "t-live"]);
    expect(
      snap2.items.map((i) =>
        i.kind === "gap"
          ? "gap"
          : i.kind === "message"
            ? `${i.turnId}:${i.role}:${i.text}`
            : `${i.turnId}:${i.kind}`,
      ),
    ).toEqual([
      "t-hist:user:First question",
      "t-hist:assistant:First answer",
      "t-live:user:Second question",
      "t-live:tool",
    ]);
    adapter2.destroy();
    store2.destroy();

    // 3. Paginated nextCursor defers turn-2 closing segment (firstSeq: 15) until page 2 reaches seq >= 15
    const store3 = createCardStore();
    const adapter3 = createHarnessTranscriptAdapter({
      sessionId: "s-paged",
      scope: { kind: "full" },
      store: store3,
      sessionKey: store3.sessionKey,
    });
    adapter3.applyTranscriptPage(
      {
        status: "retained",
        epochId: "ep-paged",
        stateRevision: 1,
        cursor: 5,
        nextCursor: 5,
        baseline: {
          epochId: "ep-paged",
          scopeKey: "full:50",
          turnsRevision: 2,
        },
        turnsSnapshotSeq: 20,
        turns: [
          {
            turnId: "t1",
            turnNumber: 1,
            origin: "parent",
            promptText: "Turn 1",
            startedAt: 100,
            completedAt: 200,
            stopReason: "cancelled",
            segments: [],
            segmentsComplete: true,
            outputText: "",
          },
          {
            turnId: "t2",
            turnNumber: 2,
            origin: "parent",
            promptText: "Turn 2",
            startedAt: 300,
            completedAt: 600,
            stopReason: "completed",
            closingSegmentId: "seg-close",
            segments: [
              {
                segmentId: "seg-close",
                firstSeq: 15,
                charOffset: 0,
                charLength: 10,
                byteOffset: 0,
                byteLength: 10,
                afterTool: true,
                isClosing: true,
              },
            ],
            segmentsComplete: true,
            outputText: "Final text",
          },
        ],
        events: [
          {
            seq: 1,
            timestamp: 100,
            turnId: "t1",
            payload: { type: "turn_started", turnId: "t1", startedAt: 100 },
          },
          {
            seq: 5,
            timestamp: 200,
            turnId: "t1",
            payload: {
              type: "turn_completed",
              turnId: "t1",
              stopReason: "cancelled",
              startedAt: 100,
              completedAt: 200,
            },
          },
        ],
        pendingRequests: [],
      },
      0,
    );
    adapter3.applyTranscriptPage(
      {
        status: "retained",
        epochId: "ep-paged",
        stateRevision: 1,
        cursor: 20,
        baseline: {
          epochId: "ep-paged",
          scopeKey: "full:50",
          turnsRevision: 2,
        },
        turnsOmitted: true,
        turns: [],
        events: [
          {
            seq: 11,
            timestamp: 300,
            turnId: "t2",
            payload: { type: "turn_started", turnId: "t2", startedAt: 300 },
          },
          {
            seq: 12,
            timestamp: 400,
            turnId: "t2",
            payload: {
              type: "tool_call",
              toolCallId: "tc-2",
              title: "cat slides.html",
              kind: "read",
              status: "completed",
            },
          },
          {
            seq: 20,
            timestamp: 600,
            turnId: "t2",
            payload: {
              type: "turn_completed",
              turnId: "t2",
              stopReason: "completed",
              startedAt: 300,
              completedAt: 600,
              closingSegmentId: "seg-close",
            },
          },
        ],
        pendingRequests: [],
      },
      5,
    );
    const snap3 = store3.getSessionSnapshot();
    expect(snap3.turns.map((t) => t.turnId)).toEqual(["t1", "t2"]);
    expect(
      snap3.items.map((i) =>
        i.kind === "gap"
          ? "gap"
          : i.kind === "message"
            ? `${i.turnId}:${i.role}:${i.text}`
            : `${i.turnId}:${i.kind}`,
      ),
    ).toEqual([
      "t1:user:Turn 1",
      "t2:user:Turn 2",
      "t2:tool",
      "t2:assistant:Final text",
    ]);
    adapter3.destroy();
    store3.destroy();
  });

  it("preserves seq-major interleaving across parent/worker turns (C3) and settles started turns after nextCursor gap pages (C4)", () => {
    // C3: Parent turn (turnIndex 0, closing segment firstSeq 7) + Worker turn (turnIndex 1, segment firstSeq 5, tool_call seq 6)
    const storeC3 = createCardStore({ sessionKey: "sess-c3" });
    const adapterC3 = createHarnessTranscriptAdapter({
      sessionId: "sess-c3",
      store: storeC3,
      sessionKey: storeC3.sessionKey,
    });
    adapterC3.applyTranscriptPage(
      {
        status: "live",
        epochId: "ep-c3",
        stateRevision: 1,
        cursor: 7,
        turnsSnapshotSeq: 7,
        turns: [
          {
            turnId: "parent",
            turnNumber: 1,
            origin: "parent",
            promptText: "",
            startedAt: 100,
            completedAt: 400,
            stopReason: "completed",
            outputText: "Parent answer",
            segments: [
              {
                segmentId: "p-seg",
                charOffset: 0,
                charLength: "Parent answer".length,
                byteOffset: 0,
                byteLength: "Parent answer".length,
                firstSeq: 7,
                isClosing: true,
              },
            ],
            closingSegmentId: "p-seg",
          },
          {
            turnId: "worker",
            turnNumber: 2,
            origin: "parent",
            promptText: "",
            startedAt: 200,
            completedAt: 350,
            stopReason: "completed",
            outputText: "Worker note",
            segments: [
              {
                segmentId: "w-seg",
                charOffset: 0,
                charLength: "Worker note".length,
                byteOffset: 0,
                byteLength: "Worker note".length,
                firstSeq: 5,
              },
            ],
          },
        ],
        events: [
          {
            seq: 6,
            timestamp: 250,
            turnId: "worker",
            payload: {
              type: "tool_call",
              toolCallId: "tc-w1",
              title: "worker tool",
              kind: "read",
              status: "completed",
            },
          },
        ],
        pendingRequests: [],
      },
      0,
    );
    const snapC3 = storeC3.getSessionSnapshot();
    expect(
      snapC3.items.map((i) =>
        i.kind === "message"
          ? `${i.turnId}:${i.role}:${i.text}`
          : i.kind === "tool"
            ? `${i.turnId}:tool`
            : i.kind,
      ),
    ).toEqual([
      "worker:assistant:Worker note",
      "worker:tool",
      "parent:assistant:Parent answer",
    ]);
    adapterC3.destroy();
    storeC3.destroy();

    // C4: Page 1 has nextCursor and starts turn T (already completed in snapshot); Page 2 has gap swallowing turn_completed
    const storeC4 = createCardStore({ sessionKey: "sess-c4" });
    const adapterC4 = createHarnessTranscriptAdapter({
      sessionId: "sess-c4",
      store: storeC4,
      sessionKey: storeC4.sessionKey,
    });
    adapterC4.applyTranscriptPage(
      {
        status: "live",
        epochId: "ep-c4",
        stateRevision: 1,
        cursor: 10,
        nextCursor: 10,
        baseline: {
          epochId: "ep-c4",
          scopeKey: "full:50",
          turnsRevision: 1,
        },
        turnsSnapshotSeq: 20,
        turns: [
          {
            turnId: "t-c4",
            turnNumber: 1,
            origin: "parent",
            promptText: "Run check",
            startedAt: 100,
            completedAt: 500,
            stopReason: "completed",
            outputText: "All green",
            segments: [
              {
                segmentId: "seg-1",
                charOffset: 0,
                charLength: "All green".length,
                byteOffset: 0,
                byteLength: "All green".length,
                firstSeq: 8,
                isClosing: true,
              },
            ],
            closingSegmentId: "seg-1",
          },
        ],
        events: [
          {
            seq: 1,
            timestamp: 100,
            turnId: "t-c4",
            payload: {
              type: "turn_started",
              turnId: "t-c4",
              promptPreview: "Run check",
              startedAt: 100,
            },
          },
        ],
        pendingRequests: [],
      },
      0,
    );
    // Final page: gap swallowed turn_completed; turnsOmitted = true -> deferred turn T MUST still settle to completed!
    const page2C4 = adapterC4.applyTranscriptPage(
      {
        status: "live",
        epochId: "ep-c4",
        stateRevision: 1,
        cursor: 20,
        baseline: {
          epochId: "ep-c4",
          scopeKey: "full:50",
          turnsRevision: 1,
        },
        turnsOmitted: true,
        turns: [],
        events: [
          {
            seq: 20,
            timestamp: 500,
            payload: {
              type: "gap",
              beforeSeq: 20,
              omittedEvents: 5,
            },
          },
        ],
        pendingRequests: [],
      },
      10,
    );
    expect(page2C4.needsReloadFromZero).toBe(false);
    const snapC4 = storeC4.getSessionSnapshot();
    expect(snapC4.turns.find((t) => t.turnId === "t-c4")?.status).toBe(
      "completed",
    );
    adapterC4.destroy();
    storeC4.destroy();
  });
});
