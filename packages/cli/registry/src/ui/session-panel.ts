import {
  DisposeBag,
  getOwnerDocument,
  type Destroyable,
} from "@pretty-aui/core/dom";
import { createStreamScroller } from "@pretty-aui/core/scroll";
import type { SessionKey } from "@pretty-aui/session/composer";
import {
  DirtyMask,
  type ConversationStore,
  type SessionSnapshot,
  type SessionSummarySnapshot,
  type StoreSnapshot,
} from "@pretty-aui/session/store";
import {
  createMarkdownDomView,
  type CodeBlockLabels,
  type MarkdownDomView,
} from "./code-block.js";
import {
  mountComposer,
  type ComposerActionDescriptor,
  type ComposerLabels,
} from "./composer.js";
import {
  createInteractionCard,
  type InteractionCardLabels,
} from "./interaction-card.js";
import {
  createToolCard,
  type MountedToolCard,
  type ToolCardLabels,
} from "./tool-card.js";

export interface SessionPanelLabels
  extends
    CodeBlockLabels,
    ToolCardLabels,
    InteractionCardLabels,
    ComposerLabels {
  readonly newSession?: string;
  readonly resetSession?: string;
  readonly reconnect?: string;
  readonly sessionOptionPrefix?: string;
  readonly historyOmitted?: string;
}

export interface MountSessionPanelOptions {
  readonly container: HTMLElement;
  readonly store: ConversationStore;
  readonly theme?: "light" | "dark" | "system" | "host";
  readonly allowImages?: boolean;
  readonly composerActions?: readonly ComposerActionDescriptor[];
  readonly labels?: SessionPanelLabels;
  readonly onSend: (sessionKey: SessionKey) => void;
  readonly onInterrupt?: (sessionKey: SessionKey) => void;
  readonly onNewSession?: () => void;
  readonly onResetSession?: (sessionKey: SessionKey) => void;
  readonly onReconnect?: () => void;
  readonly onSetConfigOption?: (
    sessionKey: SessionKey,
    configId: string,
    value: string | boolean,
  ) => void;
}

export interface MountedSessionPanel extends Destroyable {
  flushNow(): void;
  focusComposer(): void;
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

export function mountSessionPanel(
  options: MountSessionPanelOptions,
): MountedSessionPanel {
  const { container, store } = options;
  const doc = getOwnerDocument(container);
  const bag = new DisposeBag();
  const labels = options.labels;

  const createButton = (text: string, hidden = false) => {
    const button = createElement(doc, "button", "aui-btn", text);
    button.type = "button";
    button.hidden = hidden;
    return button;
  };

  container.classList.add("aui-root", "aui-session");
  if (options.theme) {
    container.dataset["auiTheme"] = options.theme;
  }

  const topbar = createElement(doc, "header", "aui-session__topbar");
  const leftBar = createElement(doc, "div", "aui-session__controls");
  const sessionSelect = createElement(doc, "select", "aui-select");
  sessionSelect.setAttribute("aria-label", "Session");
  const phaseBadge = createElement(doc, "span", "aui-badge");
  leftBar.append(sessionSelect, phaseBadge);

  const rightBar = createElement(doc, "div", "aui-session__controls");
  const configHost = createElement(doc, "div", "aui-session__controls");
  const resetBtn = createButton(labels?.resetSession ?? "Reset", true);
  const reconnectBtn = createButton(labels?.reconnect ?? "Reconnect", true);
  const newBtn = createButton(
    labels?.newSession ?? "New",
    !options.onNewSession,
  );

  rightBar.append(configHost, resetBtn, reconnectBtn, newBtn);
  topbar.append(leftBar, rightBar);

  const noticesHost = createElement(doc, "div");
  const streamEl = createElement(doc, "div", "aui-stream");
  const interactionsHost = createElement(doc, "div");
  const composerHost = createElement(doc, "div");

  container.replaceChildren(
    topbar,
    noticesHost,
    streamEl,
    interactionsHost,
    composerHost,
  );

  const scroller = createStreamScroller({ viewport: streamEl });
  bag.add(scroller);

  let currentSessionKey: SessionKey | null = null;

  const composer = mountComposer({
    container: composerHost,
    store,
    getSessionKey: () => currentSessionKey,
    onSend: options.onSend,
    ...(options.onInterrupt !== undefined
      ? { onInterrupt: options.onInterrupt }
      : {}),
    ...(options.composerActions !== undefined
      ? { actions: options.composerActions }
      : {}),
    ...(options.allowImages !== undefined
      ? { allowImages: options.allowImages }
      : {}),
    ...(labels !== undefined ? { labels } : {}),
  });
  bag.add(composer);

  bag.listen(sessionSelect, "change", () => {
    const targetKey = sessionSelect.value;
    if (targetKey) {
      store.selectSession(targetKey);
    }
  });

  bag.listen(newBtn, "click", () => {
    options.onNewSession?.();
  });

  bag.listen(resetBtn, "click", () => {
    if (currentSessionKey) {
      options.onResetSession?.(currentSessionKey);
    }
  });

  bag.listen(reconnectBtn, "click", () => {
    options.onReconnect?.();
  });

  const mdViews = new Map<
    string,
    { root: HTMLElement; view: MarkdownDomView }
  >();
  const toolViews = new Map<string, MountedToolCard>();
  const plainEls = new Map<string, HTMLElement>();
  const interactionEls = new Map<
    string,
    { el: HTMLElement; titleEl: HTMLElement | null }
  >();

  const clearRenderedMaps = (): void => {
    plainEls.clear();
    mdViews.clear();
    toolViews.clear();
    interactionEls.clear();
  };

  const syncSessionDropdown = (
    summaries: readonly SessionSummarySnapshot[],
    activeKey: SessionKey | null,
  ): void => {
    sessionSelect.replaceChildren();
    sessionSelect.hidden = summaries.length <= 1;
    const prefix = labels?.sessionOptionPrefix ?? "Session";
    summaries.forEach((s, idx) => {
      const opt = doc.createElement("option");
      opt.value = s.sessionKey;
      const pendingBadge =
        s.pendingInteractionCount > 0 ? ` (${s.pendingInteractionCount})` : "";
      opt.textContent = `${s.title ?? `${prefix} ${idx + 1}`}${pendingBadge}`;
      opt.selected = s.sessionKey === activeKey;
      sessionSelect.appendChild(opt);
    });
  };

  const renderActiveSession = (
    session: SessionSnapshot | null,
    connPhase: StoreSnapshot["connectionPhase"],
    summaries: readonly SessionSummarySnapshot[],
    activeKey: SessionKey | null,
    dirtyItems?: ReadonlyMap<string, number>,
    sessionDirtyMask = ~0,
  ): void => {
    currentSessionKey = session?.sessionKey ?? null;
    syncSessionDropdown(summaries, activeKey);

    reconnectBtn.hidden = !(options.onReconnect && connPhase === "error");

    if (!session) {
      phaseBadge.textContent = connPhase;
      phaseBadge.dataset["status"] = connPhase;
      resetBtn.hidden = true;
      clearRenderedMaps();
      configHost.replaceChildren();
      noticesHost.replaceChildren();
      streamEl.replaceChildren();
      interactionsHost.replaceChildren();
      composer.sync(null, null);
      return;
    }

    phaseBadge.textContent = session.phase;
    phaseBadge.dataset["status"] = session.phase;
    resetBtn.hidden = !(
      options.onResetSession &&
      (session.phase === "cancelling" || session.phase === "error")
    );

    if (
      !dirtyItems ||
      (sessionDirtyMask & (DirtyMask.CHROME | DirtyMask.STRUCTURE)) !== 0
    ) {
      // Config selects and boolean toggles (e.g. Mode / Model / switches)
      configHost.replaceChildren();
      if (options.onSetConfigOption) {
        for (const cfg of session.configOptions) {
          if (cfg.type === "select" && cfg.options && cfg.options.length > 0) {
            const sel = createElement(doc, "select", "aui-select");
            sel.setAttribute("aria-label", cfg.name);
            for (const choice of cfg.options) {
              const o = createElement(doc, "option", undefined, choice.name);
              o.value = choice.id;
              o.selected = choice.id === cfg.currentValue;
              sel.appendChild(o);
            }
            sel.addEventListener("change", () => {
              if (!bag.isDestroyed) {
                options.onSetConfigOption?.(
                  session.sessionKey,
                  cfg.id,
                  sel.value,
                );
              }
            });
            configHost.appendChild(sel);
          } else if (cfg.type === "boolean") {
            const wrap = createElement(doc, "label", "aui-session__controls");
            const cb = createElement(doc, "input");
            cb.type = "checkbox";
            cb.checked = cfg.currentValue === true;
            cb.setAttribute("aria-label", cfg.name);
            cb.addEventListener("change", () => {
              if (!bag.isDestroyed) {
                options.onSetConfigOption?.(
                  session.sessionKey,
                  cfg.id,
                  cb.checked,
                );
              }
            });
            wrap.append(cb, createElement(doc, "span", undefined, cfg.name));
            configHost.appendChild(wrap);
          }
        }
      }

      noticesHost.replaceChildren();
      for (const notice of session.notices.slice(-3)) {
        const b = createElement(doc, "div", "aui-banner", notice.text);
        b.dataset["tone"] = notice.tone;
        noticesHost.appendChild(b);
      }
    }

    const structureDirty =
      !dirtyItems || (sessionDirtyMask & DirtyMask.STRUCTURE) !== 0;
    const seenIds = new Set<string>();
    for (const item of session.items) {
      seenIds.add(item.id);
      const itemDirty =
        structureDirty || !dirtyItems || dirtyItems.has(item.id);
      if (item.kind === "gap") {
        let el = plainEls.get(item.id);
        if (!el) {
          el = createElement(doc, "div", "aui-banner");
          plainEls.set(item.id, el);
          streamEl.prepend(el);
        }
        el.textContent = (
          labels?.historyOmitted ?? "{count} earlier items omitted."
        ).replace("{count}", String(item.omittedItems || item.omittedEvents));
      } else if (item.kind === "message") {
        if (item.role === "user") {
          let el = plainEls.get(item.id);
          const isNew = !el;
          if (!el) {
            el = createElement(doc, "div", "aui-msg aui-msg--user");
            plainEls.set(item.id, el);
            streamEl.appendChild(el);
          }
          if (isNew || itemDirty) {
            el.replaceChildren();
            if (item.text.length > 0) {
              el.appendChild(createElement(doc, "div", undefined, item.text));
            }
            if (item.attachments && item.attachments.length > 0) {
              const strip = createElement(doc, "div", "aui-msg__attachments");
              for (const att of item.attachments) {
                if (att.previewUrl) {
                  const img = createElement(doc, "img", "aui-msg__thumb");
                  img.src = att.previewUrl;
                  img.alt = att.name;
                  strip.appendChild(img);
                }
              }
              if (strip.childElementCount > 0) el.appendChild(strip);
            }
          }
        } else {
          let entry = mdViews.get(item.id);
          const isNew = !entry;
          if (!entry) {
            const root = createElement(
              doc,
              "div",
              item.role === "thought" ? "aui-msg aui-msg--thought" : "aui-msg",
            );
            const view = createMarkdownDomView({
              container: root,
              ...(labels !== undefined ? { labels } : {}),
            });
            entry = { root, view };
            mdViews.set(item.id, entry);
            streamEl.appendChild(root);
          }
          if (isNew || itemDirty) {
            entry.view.updateText(
              item.text,
              !item.streaming,
              item.contentRevision,
            );
          }
        }
      } else if (item.kind === "tool") {
        let tc = toolViews.get(item.id);
        if (!tc) {
          tc = createToolCard({
            doc,
            item,
            ...(labels !== undefined ? { labels } : {}),
          });
          toolViews.set(item.id, tc);
          streamEl.appendChild(tc.element);
        } else if (itemDirty) {
          tc.update(item);
        }
      } else if (item.kind === "plan") {
        let el = plainEls.get(item.id);
        const isNew = !el;
        if (!el) {
          el = createElement(doc, "ul", "aui-banner");
          plainEls.set(item.id, el);
          streamEl.appendChild(el);
        }
        if (isNew || itemDirty) {
          el.replaceChildren(
            ...item.entries.map((e) =>
              createElement(doc, "li", undefined, `[${e.status}] ${e.content}`),
            ),
          );
        }
      }
    }

    const pruneMap = <V>(
      m: Map<string, V>,
      keep: Set<string>,
      rm: (v: V) => void,
    ) => {
      for (const [id, v] of [...m]) {
        if (!keep.has(id)) {
          rm(v);
          m.delete(id);
        }
      }
    };
    pruneMap(plainEls, seenIds, (el) => el.remove());
    pruneMap(mdViews, seenIds, (e) => e.root.remove());
    pruneMap(toolViews, seenIds, (tc) => tc.element.remove());

    const seenInteractionIds = new Set<string>();
    for (const interaction of session.pendingInteractions) {
      seenInteractionIds.add(interaction.id);
      const existing = interactionEls.get(interaction.id);
      if (existing) {
        const nextTitle =
          interaction.type === "elicitation"
            ? interaction.message
            : interaction.title;
        if (existing.titleEl && existing.titleEl.textContent !== nextTitle) {
          existing.titleEl.textContent = nextTitle;
        }
        continue;
      }
      const targetSessionKey = session.sessionKey;
      const targetInteractionId = interaction.id;
      const el = createInteractionCard({
        doc,
        interaction,
        ...(labels !== undefined ? { labels } : {}),
        onResolve: (resolution) => {
          if (bag.isDestroyed) return;
          store.respondInteraction({
            sessionKey: targetSessionKey,
            interactionId: targetInteractionId,
            resolution,
          });
        },
      });
      interactionEls.set(interaction.id, {
        el,
        titleEl: el.querySelector(".aui-interaction__title"),
      });
      interactionsHost.appendChild(el);
    }
    pruneMap(interactionEls, seenInteractionIds, (e) => e.el.remove());

    composer.sync(session.composer, session.phase);
    scroller.notifyContentGrew();
  };

  const viewHandle = store.attachView({
    scope: { kind: "active-session" },
    sink: {
      onHydrate(session, storeSnap) {
        clearRenderedMaps();
        streamEl.replaceChildren();
        interactionsHost.replaceChildren();
        renderActiveSession(
          session,
          storeSnap.connectionPhase,
          store.getSessionSummaries(),
          storeSnap.activeSessionKey,
        );
        scroller.pinToBottom();
      },
      onFlush(batch) {
        renderActiveSession(
          batch.session,
          batch.connectionPhase,
          batch.sessionSummaries,
          batch.activeSessionKey,
          batch.dirtyItems,
          batch.sessionDirtyMask,
        );
      },
    },
  });
  bag.add(() => viewHandle.detach());

  return {
    flushNow: () => viewHandle.flushNow(),
    focusComposer: () => composer.textarea.focus(),
    destroy: () => {
      bag.destroy();
      clearRenderedMaps();
      container.replaceChildren();
    },
  };
}
