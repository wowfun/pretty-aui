import {
  DisposeBag,
  getOwnerDocument,
  isComposingKeyEvent,
  type Destroyable,
} from "@pretty-aui/core/dom";
import type {
  ComposerActionFn,
  ComposerAttachmentInput,
  ComposerDraftSnapshot,
  SessionKey,
} from "@pretty-aui/session/composer";
import type {
  ConversationStore,
  SessionPhase,
} from "@pretty-aui/session/store";

export interface ComposerActionDescriptor {
  readonly id: string;
  readonly label: string;
  readonly run: ComposerActionFn;
}

export interface ComposerLabels {
  readonly placeholder?: string;
  readonly send?: string;
  readonly stop?: string;
  readonly attachImage?: string;
  readonly restoreDraft?: string;
  readonly removeAttachment?: string;
}

export interface MountComposerOptions {
  readonly container: HTMLElement;
  readonly store: ConversationStore;
  readonly getSessionKey: () => SessionKey | null;
  readonly onSend: (sessionKey: SessionKey) => void;
  readonly onInterrupt?: (sessionKey: SessionKey) => void;
  readonly actions?: readonly ComposerActionDescriptor[];
  readonly allowImages?: boolean;
  readonly labels?: ComposerLabels;
}

export interface MountedComposer extends Destroyable {
  readonly textarea: HTMLTextAreaElement;
  sync(draft: ComposerDraftSnapshot | null, phase: SessionPhase | null): void;
}

function createElement<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = doc.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

export function mountComposer(options: MountComposerOptions): MountedComposer {
  const { container, store } = options;
  const doc = getOwnerDocument(container);
  const bag = new DisposeBag();
  const labels = options.labels;
  const createButton = (className: string, text: string, hidden = false) => {
    const button = createElement(doc, "button", className, text);
    button.type = "button";
    button.hidden = hidden;
    return button;
  };

  container.classList.add("aui-composer");

  const recoveryBanner = createElement(doc, "div", "aui-banner");
  recoveryBanner.hidden = true;
  const recoveryText = createElement(doc, "span");
  const restoreBtn = createButton(
    "aui-btn",
    labels?.restoreDraft ?? "Restore draft",
  );
  recoveryBanner.append(recoveryText, restoreBtn);

  const errorBanner = createElement(doc, "div", "aui-banner");
  errorBanner.dataset["tone"] = "error";
  errorBanner.hidden = true;

  const attachmentStrip = createElement(doc, "div", "aui-msg__attachments");
  attachmentStrip.hidden = true;

  const textarea = createElement(doc, "textarea", "aui-composer__textarea");
  textarea.placeholder = labels?.placeholder ?? "Ask a follow-up…";
  textarea.rows = 2;

  const footer = createElement(doc, "div", "aui-composer__footer");
  const leftTools = createElement(doc, "div", "aui-session__controls");
  const fileInput = createElement(doc, "input");
  fileInput.type = "file";
  fileInput.accept = "image/png,image/jpeg,image/webp,image/gif";
  fileInput.hidden = true;

  const attachBtn = createButton(
    "aui-btn",
    labels?.attachImage ?? "Attach image",
    options.allowImages === false,
  );
  leftTools.append(fileInput, attachBtn);

  for (const act of options.actions ?? []) {
    const actBtn = createButton("aui-btn", act.label);
    actBtn.dataset["composerAction"] = act.id;
    bag.listen(actBtn, "click", () => {
      const sk = options.getSessionKey();
      if (sk) void store.runComposerAction(sk, act.run);
    });
    leftTools.appendChild(actBtn);
  }

  const rightTools = createElement(doc, "div", "aui-session__controls");
  const stopBtn = createButton(
    "aui-btn aui-btn--danger",
    labels?.stop ?? "Stop",
    true,
  );
  const sendBtn = createButton(
    "aui-btn aui-btn--primary",
    labels?.send ?? "Send",
  );

  rightTools.append(stopBtn, sendBtn);
  footer.append(leftTools, rightTools);
  container.replaceChildren(
    recoveryBanner,
    errorBanner,
    attachmentStrip,
    textarea,
    footer,
  );

  let currentPhase: SessionPhase | null = null;

  bag.listen(textarea, "input", () => {
    const sk = options.getSessionKey();
    if (!sk) return;
    store.composer.setText(sk, textarea.value);
    sync(store.composer.getSnapshot(sk), currentPhase);
  });

  bag.listen(textarea, "keydown", (ev: KeyboardEvent) => {
    if (isComposingKeyEvent(ev)) return;
    if (ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault();
      if (!sendBtn.disabled) {
        sendBtn.click();
      }
    }
  });

  bag.listen(sendBtn, "click", () => {
    const sk = options.getSessionKey();
    if (sk) options.onSend(sk);
  });

  bag.listen(stopBtn, "click", () => {
    const sk = options.getSessionKey();
    if (sk) options.onInterrupt?.(sk);
  });

  bag.listen(restoreBtn, "click", () => {
    const sk = options.getSessionKey();
    if (sk) store.composer.restoreRecoverable(sk);
  });

  bag.listen(attachBtn, "click", () => {
    fileInput.click();
  });

  bag.listen(fileInput, "change", () => {
    const sk = options.getSessionKey();
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (!sk || !file) return;
    const mimeType = file.type || "image/png";
    const preflight = store.composer.canAcceptAttachment(sk, {
      mimeType,
      byteLength: file.size,
    });
    if (!preflight.ok) {
      errorBanner.hidden = false;
      errorBanner.textContent = preflight.message;
      return;
    }
    errorBanner.hidden = true;
    errorBanner.textContent = "";
    const startEpoch = store.composer.getSnapshot(sk).draftEpoch;
    void readFileAttachment(file).then(
      (att) => {
        if (bag.isDestroyed || options.getSessionKey() !== sk) {
          att.revokePreview?.();
          return;
        }
        const curSnap = store.composer.getSnapshot(sk);
        if (curSnap.locked || curSnap.draftEpoch !== startEpoch) {
          att.revokePreview?.();
          return;
        }
        try {
          store.composer.addAttachment(sk, att);
          errorBanner.hidden = true;
          errorBanner.textContent = "";
        } catch (err) {
          att.revokePreview?.();
          errorBanner.hidden = false;
          errorBanner.textContent =
            err instanceof Error ? err.message : String(err);
        }
      },
      (err) => {
        if (!bag.isDestroyed) {
          errorBanner.hidden = false;
          errorBanner.textContent =
            err instanceof Error ? err.message : String(err);
        }
      },
    );
  });

  const sync = (
    draft: ComposerDraftSnapshot | null,
    phase: SessionPhase | null,
  ): void => {
    currentPhase = phase;
    const busy =
      phase === "running" ||
      phase === "requires_action" ||
      phase === "cancelling";

    if (!draft) {
      textarea.value = "";
      textarea.disabled = true;
      sendBtn.disabled = true;
      stopBtn.hidden = true;
      attachmentStrip.hidden = true;
      recoveryBanner.hidden = true;
      errorBanner.hidden = true;
      return;
    }

    textarea.disabled = draft.locked || phase === "cancelling";
    if (textarea.value !== draft.text) {
      textarea.value = draft.text;
    }

    const canSend =
      !busy &&
      !draft.locked &&
      (draft.text.trim().length > 0 || draft.attachments.length > 0);
    sendBtn.disabled = !canSend;
    stopBtn.hidden = !(phase === "running" || phase === "requires_action");

    if (draft.recoverableSubmission) {
      recoveryBanner.hidden = false;
      recoveryText.textContent = draft.recoverableSubmission.errorMessage;
    } else {
      recoveryBanner.hidden = true;
    }

    attachmentStrip.replaceChildren();
    attachmentStrip.hidden = draft.attachments.length === 0;
    for (const att of draft.attachments) {
      const chip = doc.createElement("div");
      if (att.previewUrl) {
        const img = doc.createElement("img");
        img.className = "aui-composer__thumb";
        img.src = att.previewUrl;
        img.alt = att.name;
        chip.appendChild(img);
      }
      const rmBtn = doc.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "aui-btn";
      rmBtn.textContent = labels?.removeAttachment ?? "×";
      rmBtn.setAttribute(
        "aria-label",
        `${labels?.removeAttachment ?? "Remove"} ${att.name}`,
      );
      rmBtn.addEventListener("click", () => {
        store.composer.removeAttachment(draft.sessionKey, att.id);
      });
      chip.appendChild(rmBtn);
      attachmentStrip.appendChild(chip);
    }
  };

  return {
    textarea,
    sync,
    destroy: () => bag.destroy(),
  };
}

async function readFileAttachment(
  file: File,
): Promise<ComposerAttachmentInput> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const dataBase64 = globalThis.btoa(binary);
  const previewUrl =
    typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
      ? URL.createObjectURL(file)
      : undefined;

  return {
    name: file.name,
    mimeType: file.type || "image/png",
    byteLength: bytes.byteLength,
    dataBase64,
    ...(previewUrl !== undefined
      ? {
          previewUrl,
          revokePreview: () => URL.revokeObjectURL(previewUrl),
        }
      : {}),
  };
}
