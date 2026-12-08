import {
  createCardStore,
  createConversationStore,
  createHarnessTranscriptAdapter,
} from "/assets/peval/vendor/session.js";
import { mountSessionCard } from "/assets/peval/ui/session-card.js";
import { mountSessionPanel } from "/assets/peval/ui/session-panel.js";

const mode = document.body.dataset["mcpView"] === "card" ? "card" : "panel";
const hostEl = document.getElementById("mcp-session-host");
const statusEl = document.getElementById("mcp-sim-status");

// Simulated SEP-1865 MCP App host transcript state for ACP + Codex sessions
const simState = {
  acpSeq: 4,
  acpApproved: false,
  codexEpoch: 1,
  codexSeq: 2,
};

function buildAcpPage(afterSeq) {
  /** @type {any[]} */
  const allEvents = [
    {
      seq: 1,
      timestamp: 1000,
      turnId: "turn-acp-1",
      payload: {
        type: "turn_started",
        turnId: "turn-acp-1",
        origin: "parent",
        promptPreview: "Summarize module budgets",
      },
    },
    {
      seq: 2,
      timestamp: 1010,
      turnId: "turn-acp-1",
      payload: {
        type: "tool_call",
        toolCallId: "tc-acp-1",
        title: "Verify packed tarballs",
        kind: "read",
        status: "completed",
        locations: ["scripts/check-package.mjs"],
        outputSnapshot: "verified 5 packed tarballs",
      },
    },
    {
      seq: 3,
      timestamp: 1020,
      turnId: "turn-acp-1",
      payload: {
        type: "text_delta",
        text: "| Slice | Bytes |\n| --- | --- |\n| Card | 48999 |\n| Panel | 78681 |\n\n```ts\nexport const OK = true;\n```",
      },
    },
  ];
  if (simState.acpApproved) {
    allEvents.push({
      seq: 5,
      timestamp: 1050,
      turnId: "turn-acp-1",
      payload: {
        type: "turn_completed",
        turnId: "turn-acp-1",
        stopReason: "end_turn",
        finalText:
          "| Slice | Bytes |\n| --- | --- |\n| Card | 48999 |\n| Panel | 78681 |\n\n```ts\nexport const OK = true;\n```\n\nApproved and verified.",
      },
    });
  }

  // Two pending approvals: one on pinned `turn-acp-1`, one on sibling `turn-acp-2`!
  const pendingRequests = simState.acpApproved
    ? []
    : [
        {
          requestId: "req-turn-1",
          sessionId: "session-acp",
          turnId: "turn-acp-1",
          kind: "permission",
          title: "Run host budget gate",
          options: [
            { optionId: "allow", label: "Allow once", kind: "allow_once" },
            { optionId: "deny", label: "Deny", kind: "reject_once" },
          ],
        },
        {
          requestId: "req-turn-2",
          sessionId: "session-acp",
          turnId: "turn-acp-2",
          kind: "permission",
          title: "Unrelated background turn approval",
          options: [
            { optionId: "allow", label: "Allow once", kind: "allow_once" },
          ],
        },
      ];

  return {
    status: "live",
    session: {
      sessionId: "session-acp",
      title: "ACP Harness Session",
      state: simState.acpApproved ? "idle" : "requires_action",
      activeTurnId: simState.acpApproved ? undefined : "turn-acp-1",
    },
    cursor: simState.acpApproved ? 5 : 4,
    events: allEvents.filter((e) => e.seq > afterSeq),
    turns: [
      {
        turnId: "turn-acp-1",
        turnNumber: 1,
        origin: "parent",
        promptText: "Summarize module budgets",
        startedAt: 1000,
        ...(simState.acpApproved
          ? { completedAt: 1050, stopReason: "end_turn" }
          : {}),
      },
    ],
    turnsVersion: `1:acp-v1`,
    pendingRequests,
  };
}

function buildCodexPage(afterSeq, omittedWindow) {
  if (omittedWindow) {
    return {
      status: "live",
      session: {
        sessionId: "session-codex",
        title: "Codex Session",
        state: "idle",
      },
      cursor: simState.codexSeq + 1,
      gapBeforeSeq: simState.codexSeq,
      events: [],
      turns: [
        {
          turnId: `turn-codex-tail-${simState.codexEpoch}`,
          turnNumber: 4,
          origin: "worker",
          promptText: "Latest retained Codex turn",
          startedAt: 2040,
          completedAt: 2050,
          stopReason: "end_turn",
          outputText: "Tail Codex summary 🚀",
        },
      ],
      totalTurns: 4,
      turnsOmitted: true,
      turnsVersion: `4:epoch-${simState.codexEpoch}`,
      pendingRequests: [],
    };
  }

  return {
    status: "live",
    session: {
      sessionId: "session-codex",
      title: "Codex Session",
      state: "idle",
    },
    cursor: simState.codexSeq,
    events:
      afterSeq === 0
        ? [
            {
              seq: 1,
              timestamp: 2000,
              turnId: `turn-codex-1-e${simState.codexEpoch}`,
              payload: {
                type: "turn_started",
                turnId: `turn-codex-1-e${simState.codexEpoch}`,
                origin: "worker",
                promptPreview: `Codex epoch ${simState.codexEpoch} prompt`,
              },
            },
            {
              seq: 2,
              timestamp: 2010,
              turnId: `turn-codex-1-e${simState.codexEpoch}`,
              payload: {
                type: "turn_completed",
                turnId: `turn-codex-1-e${simState.codexEpoch}`,
                stopReason: "end_turn",
                finalText: `Codex epoch ${simState.codexEpoch} base output `,
              },
            },
          ]
        : [],
    turns: [
      {
        turnId: `turn-codex-1-e${simState.codexEpoch}`,
        turnNumber: 1,
        origin: "worker",
        promptText: `Codex epoch ${simState.codexEpoch} prompt`,
        startedAt: 2000,
        completedAt: 2010,
        stopReason: "end_turn",
        outputText: `Codex epoch ${simState.codexEpoch} base output `,
      },
    ],
    turnsVersion: `1:epoch-${simState.codexEpoch}`,
    pendingRequests: [],
  };
}

if (hostEl instanceof HTMLElement) {
  if (mode === "card") {
    const cardStore = createCardStore({
      sessionKey: "sk-card",
      onInteractionResolved: () => {
        simState.acpApproved = true;
        const page = buildAcpPage(adapter.getNextPollParams().afterSeq);
        adapter.applyTranscriptPage(page, adapter.getNextPollParams().afterSeq);
        cardView.flushNow();
        if (statusEl) statusEl.textContent = "approved-turn-1";
      },
    });
    const adapter = createHarnessTranscriptAdapter({
      sessionId: "session-acp",
      scope: { kind: "card", pinnedTurnId: "turn-acp-1" },
      store: cardStore,
      sessionKey: "sk-card",
    });
    const cardView = mountSessionCard({
      container: hostEl,
      store: cardStore,
      sessionKey: "sk-card",
      pinnedTurnId: "turn-acp-1",
      onOpenPanel: () => {
        if (statusEl) statusEl.textContent = "open-panel-requested";
      },
    });

    adapter.applyTranscriptPage(buildAcpPage(0), 0);
    cardView.flushNow();
    document.body.dataset["mcpReady"] = "card";
  } else {
    const panelStore = createConversationStore();
    const skAcp = panelStore.createSession({
      remoteSessionId: "session-acp",
      title: "ACP Harness Session",
      select: true,
    });
    const skCodex = panelStore.createSession({
      remoteSessionId: "session-codex",
      title: "Codex Session",
      select: false,
    });

    const acpAdapter = createHarnessTranscriptAdapter({
      sessionId: "session-acp",
      scope: { kind: "full" },
      store: panelStore,
      sessionKey: skAcp,
    });
    const codexAdapter = createHarnessTranscriptAdapter({
      sessionId: "session-codex",
      scope: { kind: "full" },
      store: panelStore,
      sessionKey: skCodex,
    });

    const panelView = mountSessionPanel({
      container: hostEl,
      store: panelStore,
      onSend(sk) {
        const snap = panelStore.composer.beginSend(sk);
        if (!snap.text.trim()) {
          panelStore.composer.abortSend(sk);
          return;
        }
        const t = panelStore.beginTurn({ sessionKey: sk, userText: snap.text });
        panelStore.composer.commitSend(sk, t.userMessageId ?? t.turnId);
        panelStore.appendMessageDelta({
          sessionKey: sk,
          turnId: t.turnId,
          role: "assistant",
          delta: `MCP echo: ${snap.text}`,
        });
        panelStore.settleTurn({
          sessionKey: sk,
          turnId: t.turnId,
          status: "completed",
        });
        panelView.flushNow();
      },
    });

    acpAdapter.applyTranscriptPage(buildAcpPage(0), 0);
    codexAdapter.applyTranscriptPage(buildCodexPage(0, false), 0);
    panelView.flushNow();

    document
      .getElementById("btn-sim-switch-codex")
      ?.addEventListener("click", () => {
        panelStore.selectSession(skCodex);
        panelView.flushNow();
        if (statusEl) statusEl.textContent = "active:session-codex";
      });

    document
      .getElementById("btn-sim-codex-utf16")
      ?.addEventListener("click", () => {
        const turnId = `turn-codex-1-e${simState.codexEpoch}`;
        const cur = codexAdapter
          .getSnapshot()
          .turns.find((t) => t.turnId === turnId);
        const baseLen = cur?.outputText?.length ?? 0;
        // Split astral emoji 🚀 (\uD83D\uDE80) across two UTF-16 slice calls!
        const r1 = codexAdapter.appendTurnOutputSlice({
          turnId,
          offset: baseLen,
          slice: "Slice \uD83D",
        });
        const r2 = codexAdapter.appendTurnOutputSlice({
          turnId,
          offset: r1.nextOffset,
          slice: "\uDE80 done",
        });
        panelStore.replaceTurnAssistantText({
          sessionKey: skCodex,
          turnId,
          text:
            codexAdapter.getSnapshot().turns.find((t) => t.turnId === turnId)
              ?.outputText ?? "",
          streaming: false,
        });
        panelView.flushNow();
        if (statusEl) statusEl.textContent = `utf16-len:${r2.currentLength}`;
      });

    document
      .getElementById("btn-sim-codex-omitted")
      ?.addEventListener("click", () => {
        const res = codexAdapter.applyTranscriptPage(
          buildCodexPage(codexAdapter.getNextPollParams().afterSeq, true),
          codexAdapter.getNextPollParams().afterSeq,
        );
        panelView.flushNow();
        if (statusEl) {
          statusEl.textContent = `turns:${codexAdapter.getSnapshot().turns.length},reset:${res.resetTriggered}`;
        }
      });

    document
      .getElementById("btn-sim-codex-epoch")
      ?.addEventListener("click", () => {
        simState.codexEpoch += 1;
        const first = codexAdapter.applyTranscriptPage(
          buildCodexPage(codexAdapter.getNextPollParams().afterSeq, false),
          codexAdapter.getNextPollParams().afterSeq,
        );
        if (first.needsReloadFromZero) {
          codexAdapter.applyTranscriptPage(buildCodexPage(0, false), 0);
        }
        panelView.flushNow();
        if (statusEl) {
          statusEl.textContent = `epoch:${simState.codexEpoch},reset:${first.resetTriggered}`;
        }
      });

    document.body.dataset["mcpReady"] = "panel";
  }
}
