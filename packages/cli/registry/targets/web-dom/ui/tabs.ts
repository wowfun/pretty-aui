import { getOwnerDocument } from "@pretty-aui/core/dom";
import {
  bindTabsBehavior,
  type TabsBehaviorHandle,
  type TabsBehaviorOptions,
} from "@pretty-aui/core/overlays";

export function mountTabs(options: TabsBehaviorOptions): TabsBehaviorHandle {
  options.tablist.classList.add("aui-tabs__list");
  return bindTabsBehavior(options);
}

export interface TabDefinition {
  readonly value: string;
  readonly label: string;
  readonly content: Node | string;
}

export interface CreateTabsOptions {
  readonly container: HTMLElement;
  readonly ariaLabel: string;
  readonly items: readonly TabDefinition[];
  readonly defaultValue?: string;
  readonly activationMode?: "automatic" | "manual";
  readonly onValueChange?: (value: string) => void;
}

export interface MountedTabs extends TabsBehaviorHandle {
  setTabLabel(value: string, label: string): void;
}

export function createTabs(options: CreateTabsOptions): MountedTabs {
  const { container } = options;
  const doc = getOwnerDocument(container);
  container.classList.add("aui-root", "aui-tabs");

  const tablist = doc.createElement("div");
  tablist.className = "aui-tabs__list";
  tablist.setAttribute("focusgroup", "tablist nomemory");
  tablist.setAttribute("aria-label", options.ariaLabel);

  const tabs: HTMLElement[] = [];
  const tabsByValue = new Map<string, HTMLElement>();
  const panels: HTMLElement[] = [];
  const prefix = `aui-tab-${Math.random().toString(36).slice(2, 8)}`;

  for (let i = 0; i < options.items.length; i += 1) {
    const item = options.items[i]!;
    const tabId = `${prefix}-${i}`;
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.id = tabId;
    btn.className = "aui-tabs__tab";
    btn.dataset["value"] = item.value;
    btn.textContent = item.label;
    tablist.appendChild(btn);
    tabs.push(btn);
    tabsByValue.set(item.value, btn);

    const panel = doc.createElement("div");
    panel.dataset["value"] = item.value;
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", tabId);
    const inner = doc.createElement("div");
    inner.className = "aui-tabs__panel-inner";
    if (typeof item.content === "string") inner.textContent = item.content;
    else inner.appendChild(item.content);
    panel.appendChild(inner);
    panels.push(panel);
  }

  container.replaceChildren(tablist, ...panels);
  const handle = bindTabsBehavior({
    tablist,
    tabs,
    panels,
    ...(options.defaultValue !== undefined
      ? { defaultValue: options.defaultValue }
      : {}),
    ...(options.activationMode !== undefined
      ? { activationMode: options.activationMode }
      : {}),
    ...(options.onValueChange !== undefined
      ? { onValueChange: options.onValueChange }
      : {}),
  });

  return {
    get value() {
      return handle.value;
    },
    select: (value) => handle.select(value),
    sync(nextTabs, nextPanels, nextActive) {
      tabsByValue.clear();
      for (const tab of nextTabs) {
        const val = tab.dataset["value"];
        if (val) tabsByValue.set(val, tab);
      }
      handle.sync(nextTabs, nextPanels, nextActive);
    },
    setTabLabel(value, label) {
      const btn = tabsByValue.get(value);
      if (btn && btn.textContent !== label) btn.textContent = label;
    },
    destroy: () => handle.destroy(),
  };
}
