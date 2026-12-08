import {
  DisposeBag,
  getOwnerDocument,
  type Destroyable,
} from "@pretty-aui/core/dom";
import { createStreamScroller } from "@pretty-aui/core/scroll";
import type { SessionKey } from "@pretty-aui/session/composer";
import type {
  CardSessionSnapshot,
  CardViewStore,
} from "@pretty-aui/session/polling";
import type { ViewScope } from "@pretty-aui/session/store";
import {
  createMarkdownDomView,
  type CodeBlockLabels,
  type MarkdownDomView,
} from "./code-block.js";
import {
  createInteractionCard,
  type InteractionCardLabels,
} from "./interaction-card.js";
import {
  createToolCard,
  type MountedToolCard,
  type ToolCardLabels,
} from "./tool-card.js";

export interface SessionCardLabels
  extends CodeBlockLabels, ToolCardLabels, InteractionCardLabels {
  readonly openPanel?: string;
  readonly interrupt?: string;
  readonly historyOmitted?: string;
}

export interface MountSessionCardOptions {
  readonly container: HTMLElement;
  readonly store: CardViewStore;
  readonly sessionKey: SessionKey;
  readonly pinnedTurnId?: string;
  readonly theme?: "light" | "dark" | "system" | "host";
  readonly labels?: SessionCardLabels;
  readonly onInterrupt?: (sessionKey: SessionKey, turnId?: string) => void;
  readonly onOpenPanel?: (sessionKey: SessionKey) => void;
}

export interface MountedSessionCard extends Destroyable {
  setScope(scope: ViewScope): void;
  flushNow(): void;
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

export function mountSessionCard(
  options: MountSessionCardOptions,
): MountedSessionCard {
  const { container, store } = options;
  const doc = getOwnerDocument(container);
  const bag = new DisposeBag();
  const labels = options.labels;

  container.classList.add("aui-root", "aui-session");
  if (options.theme) container.dataset["auiTheme"] = options.theme;

  const topbar = createElement(doc, "header", "aui-session__topbar");
  const badge = createElement(doc, "span", "aui-badge");
  const controls = createElement(doc, "div", "aui-session__controls");

  let currentSessionKey: SessionKey = options.sessionKey;
  let currentPinnedTurnId: string | undefined = options.pinnedTurnId;

  const syncScopeState = (scope: ViewScope): void => {
    if (scope.kind === "session") {
      currentSessionKey = scope.sessionKey;
      currentPinnedTurnId = undefined;
    } else if (scope.kind === "pinned-turn") {
      currentSessionKey = scope.sessionKey;
      currentPinnedTurnId = scope.turnId;
    }
  };

  const stopButton = createElement(
    doc,
    "button",
    "aui-btn aui-btn--danger",
    labels?.interrupt ?? "Stop",
  );
  stopButton.type = "button";
  stopButton.hidden = true;
  bag.listen(stopButton, "click", () => {
    if (!bag.isDestroyed) {
      options.onInterrupt?.(currentSessionKey, currentPinnedTurnId);
    }
  });
  controls.append(stopButton);

  if (options.onOpenPanel) {
    const openButton = createElement(
      doc,
      "button",
      "aui-btn",
      labels?.openPanel ?? "Open panel",
    );
    openButton.type = "button";
    bag.listen(openButton, "click", () => {
      if (!bag.isDestroyed) {
        options.onOpenPanel?.(currentSessionKey);
      }
    });
    controls.append(openButton);
  }
  topbar.append(badge, controls);

  const streamElement = createElement(doc, "div", "aui-stream");
  const interactionsHost = createElement(doc, "div");
  container.replaceChildren(topbar, streamElement, interactionsHost);

  const scroller = createStreamScroller({ viewport: streamElement });
  bag.add(scroller);

  const markdownViews = new Map<
    string,
    { readonly root: HTMLElement; readonly view: MarkdownDomView }
  >();
  const toolViews = new Map<string, MountedToolCard>();
  const plainElements = new Map<string, HTMLElement>();
  const interactionElements = new Map<
    string,
    { readonly element: HTMLElement; readonly titleElement: HTMLElement | null }
  >();

  const clearRenderedMaps = (): void => {
    plainElements.clear();
    markdownViews.clear();
    toolViews.clear();
    interactionElements.clear();
  };

  const resetDom = (): void => {
    clearRenderedMaps();
    streamElement.replaceChildren();
    interactionsHost.replaceChildren();
  };

  const getOrCreatePlainElement = (
    id: string,
    tag: "div" | "ul",
    className: string,
    placement?: { readonly prepend?: boolean },
  ): HTMLElement => {
    let element = plainElements.get(id);
    if (!element) {
      element = createElement(doc, tag, className);
      plainElements.set(id, element);
      if (placement?.prepend) streamElement.prepend(element);
      else streamElement.append(element);
    }
    return element;
  };

  const render = (session: CardSessionSnapshot | null) => {
    if (!session) {
      badge.textContent = "disconnected";
      stopButton.hidden = true;
      resetDom();
      return;
    }
    currentSessionKey = session.sessionKey;
    badge.textContent = badge.dataset["status"] = session.phase;
    stopButton.hidden = !(
      options.onInterrupt &&
      (session.phase === "running" || session.phase === "requires_action")
    );

    const seenItemIds = new Set<string>();
    for (const item of session.items) {
      seenItemIds.add(item.id);
      if (item.kind === "gap") {
        getOrCreatePlainElement(item.id, "div", "aui-banner", {
          prepend: true,
        }).textContent = (
          labels?.historyOmitted ?? "{count} earlier items omitted."
        ).replace("{count}", String(item.omittedItems || item.omittedEvents));
      } else if (item.kind === "message") {
        if (item.role === "user") {
          getOrCreatePlainElement(
            item.id,
            "div",
            "aui-msg aui-msg--user",
          ).textContent = item.text;
        } else {
          let entry = markdownViews.get(item.id);
          if (!entry) {
            const root = createElement(
              doc,
              "div",
              item.role === "thought" ? "aui-msg aui-msg--thought" : "aui-msg",
            );
            const view = createMarkdownDomView({
              container: root,
              ...(labels ? { labels } : {}),
            });
            entry = { root, view };
            markdownViews.set(item.id, entry);
            streamElement.append(root);
          }
          entry.view.updateText(
            item.text,
            !item.streaming,
            item.contentRevision,
          );
        }
      } else if (item.kind === "tool") {
        let toolCard = toolViews.get(item.id);
        if (!toolCard) {
          toolCard = createToolCard({
            doc,
            item,
            ...(labels ? { labels } : {}),
          });
          toolViews.set(item.id, toolCard);
          streamElement.append(toolCard.element);
        } else {
          toolCard.update(item);
        }
      } else if (item.kind === "plan") {
        getOrCreatePlainElement(item.id, "ul", "aui-banner").replaceChildren(
          ...item.entries.map((entry) =>
            createElement(
              doc,
              "li",
              undefined,
              `[${entry.status}] ${entry.content}`,
            ),
          ),
        );
      }
    }

    const pruneMap = <V>(
      map: Map<string, V>,
      keep: Set<string>,
      removeDom: (value: V) => void,
    ) => {
      for (const [id, value] of [...map]) {
        if (!keep.has(id)) {
          removeDom(value);
          map.delete(id);
        }
      }
    };
    pruneMap(plainElements, seenItemIds, (element) => element.remove());
    pruneMap(markdownViews, seenItemIds, (entry) => entry.root.remove());
    pruneMap(toolViews, seenItemIds, (toolCard) => toolCard.element.remove());

    const seenInteractionIds = new Set<string>();
    for (const interaction of session.pendingInteractions) {
      seenInteractionIds.add(interaction.id);
      const existing = interactionElements.get(interaction.id);
      if (existing) {
        const nextTitle =
          interaction.type === "elicitation"
            ? interaction.message
            : interaction.title;
        if (
          existing.titleElement &&
          existing.titleElement.textContent !== nextTitle
        ) {
          existing.titleElement.textContent = nextTitle;
        }
        continue;
      }
      const targetInteractionId = interaction.id;
      const element = createInteractionCard({
        doc,
        interaction,
        ...(labels ? { labels } : {}),
        onResolve: (resolution) => {
          if (bag.isDestroyed) return;
          store.respondInteraction({
            sessionKey: currentSessionKey,
            interactionId: targetInteractionId,
            ...(currentPinnedTurnId !== undefined
              ? { expectedTurnId: currentPinnedTurnId }
              : {}),
            resolution,
          });
        },
      });
      interactionElements.set(interaction.id, {
        element,
        titleElement: element.querySelector(".aui-interaction__title"),
      });
      interactionsHost.append(element);
    }
    pruneMap(interactionElements, seenInteractionIds, (entry) =>
      entry.element.remove(),
    );
    scroller.notifyContentGrew();
  };

  const view = store.attachView({
    scope:
      options.pinnedTurnId !== undefined
        ? {
            kind: "pinned-turn",
            sessionKey: options.sessionKey,
            turnId: options.pinnedTurnId,
          }
        : { kind: "session", sessionKey: options.sessionKey },
    sink: {
      onHydrate(session) {
        resetDom();
        render(session);
        scroller.pinToBottom();
      },
      onFlush(batch) {
        render(batch.session);
      },
    },
  });
  bag.add(() => view.detach());

  return {
    setScope: (scope) => {
      syncScopeState(scope);
      view.setScope(scope);
    },
    flushNow: () => view.flushNow(),
    destroy: () => {
      bag.destroy();
      clearRenderedMaps();
      container.replaceChildren();
    },
  };
}
