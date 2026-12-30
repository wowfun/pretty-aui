import { createConversationStore } from "/assets/peval/vendor/session.js";
import { createDialog } from "/assets/peval/ui/dialog.js";
import { mountHoverPreviews } from "/assets/peval/ui/hover-preview.js";
import { mountSessionOrganizer } from "/assets/peval/ui/session-organizer.js";
import { mountSessionPanel } from "/assets/peval/ui/session-panel.js";

export function mountParityColumnVendor(columnEl) {
  const trigger = columnEl.querySelector("[data-open-dialog]");
  const dlg = createDialog({
    title: "Parity Dialog",
    ...(trigger instanceof HTMLElement ? { triggers: [trigger] } : {}),
  });
  const p = document.createElement("p");
  p.textContent = "Identical dialog body across package and vendor modes.";
  dlg.body.appendChild(p);

  const previews = mountHoverPreviews({
    root: columnEl,
    hoverDelayMs: 40,
    hideGraceMs: 60,
    loadCatalog: async () => ({
      alpha: {
        id: "alpha",
        title: "Alpha Spec",
        url: "/subpath/notes/architecture.html",
        preview: "Shared behavioral preview card.",
      },
    }),
  });

  const store = createConversationStore();
  const sk = store.createSession({
    remoteSessionId: "parity-sess",
    title: "Parity Session",
    select: true,
  });
  const { turnId } = store.beginTurn({
    sessionKey: sk,
    turnId: "t-parity-1",
    userText: "Check cross-mode parity",
  });
  store.upsertToolCall(sk, {
    toolCallId: "tc-parity",
    turnId,
    title: "Verify DOM parity",
    status: "completed",
    outputText: "0 drift",
  });
  store.appendMessageDelta({
    sessionKey: sk,
    turnId,
    role: "assistant",
    delta: "Both **package** and **vendor** modes share identical structure.",
  });
  store.settleTurn({ sessionKey: sk, turnId, status: "completed" });

  const sessionHost = columnEl.querySelector("[data-session-host]");
  if (sessionHost instanceof HTMLElement) {
    const identitySlot = document.createElement("div");
    const historySlot = document.createElement("div");
    mountSessionOrganizer({
      overlayParent: columnEl,
      identityHost: identitySlot,
      triggerHost: historySlot,
      initialData: {
        activeId: "parity-sess",
        activeTitle: "Parity Session",
        rows: [
          {
            id: "parity-sess",
            title: "Parity Session",
            phase: "idle",
            updatedAt: 1_700_000_000_000,
            active: true,
          },
        ],
      },
      onSelect() {},
      onRename(_id, nextTitle) {
        store.setSessionTitle(sk, nextTitle);
      },
    });
    const view = mountSessionPanel({
      container: sessionHost,
      store,
      slots: {
        sessionIdentity: identitySlot,
        beforeNewSession: historySlot,
      },
      onSend(key) {
        const snap = store.composer.beginSend(key);
        if (!snap.text.trim()) {
          store.composer.abortSend(key);
          return;
        }
        const t = store.beginTurn({ sessionKey: key, userText: snap.text });
        store.composer.commitSend(key, t.userMessageId ?? t.turnId);
        store.appendMessageDelta({
          sessionKey: key,
          turnId: t.turnId,
          role: "assistant",
          delta: `Echo: ${snap.text}`,
        });
        store.settleTurn({
          sessionKey: key,
          turnId: t.turnId,
          status: "completed",
        });
        view.flushNow();
      },
    });
    view.flushNow();
  }

  columnEl.dataset["parityMounted"] = "true";
  return { dlg, previews, store };
}

const vendorCol = document.getElementById("col-vendor");
if (vendorCol) {
  mountParityColumnVendor(vendorCol);
}
