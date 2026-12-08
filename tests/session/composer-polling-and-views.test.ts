import { describe, expect, it } from "vitest";
import {
  DirtyMask,
  createCardStore,
  createConversationStore,
  createElicitationFormModel,
  createHarnessTranscriptAdapter,
  type FrameScheduler,
  type LifecycleEvent,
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

    // User keeps typing in sk1 (editRevision increments, draftEpoch stays 1) and switches to sk2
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
    expect(flushes[0]!.dirtyItems.get(msgId)! & DirtyMask.TEXT).toBeTruthy();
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
});
