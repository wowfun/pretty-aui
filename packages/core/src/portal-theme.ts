import {
  getOwnerDocument,
  getOwnerWindow,
  getParentOrShadowHost,
  type Destroyable,
} from "./dom-base.js";

export type EffectiveTheme = "light" | "dark";

const THEME_OBSERVER_ATTRS = [
  "class",
  "style",
  "data-aui-theme",
  "data-theme",
  "data-aui-resolved-theme",
  "data-color-scheme",
];

const SUPPORTED_PORTAL_BRAND_VARS = [
  "--aui-radius-none",
  "--aui-radius-xs",
  "--aui-radius-sm",
  "--aui-radius-md",
  "--aui-radius-lg",
  "--aui-radius-xl",
  "--aui-radius-panel",
  "--aui-radius-full",
  "--aui-font-sans",
  "--aui-font-mono",
  "--aui-font-family-sans",
  "--aui-content-font-size",
  "--aui-code-font-size",
  "--aui-font-ui-xl",
  "--aui-font-ui-xl-size",
  "--aui-font-ui-xl-tracking",
  "--aui-font-ui-lg",
  "--aui-font-ui-lg-size",
  "--aui-font-ui-lg-tracking",
  "--aui-font-ui-md",
  "--aui-font-ui-md-size",
  "--aui-font-ui-md-medium",
  "--aui-font-ui-md-medium-size",
  "--aui-font-ui-sm",
  "--aui-font-ui-sm-size",
  "--aui-font-ui-sm-medium",
  "--aui-font-ui-sm-medium-size",
  "--aui-font-ui-xs",
  "--aui-font-ui-xs-size",
  "--aui-font-ui-xxs",
  "--aui-font-ui-xxs-size",
  "--aui-font-code-md",
  "--aui-font-code-md-size",
  "--aui-font-code-xs",
  "--aui-font-code-xs-size",
  "--aui-duration-state-change",
  "--aui-ease-state-change",
  "--aui-duration-surface-enter",
  "--aui-ease-surface-enter",
  "--aui-duration-surface-exit",
  "--aui-ease-surface-exit",
  "--aui-duration-layout-shift",
  "--aui-ease-layout-shift",
  "--aui-border-hairline",
  "--aui-backdrop-menu",
  "--aui-scrollbar-size",
  "--aui-surface-base",
  "--aui-surface-layer-1",
  "--aui-surface-layer-2",
  "--aui-surface-layer-3",
  "--aui-surface-module",
  "--aui-surface-input",
  "--aui-surface-bubble",
  "--aui-surface-code",
  "--aui-surface-code-banner",
  "--aui-surface-menu",
  "--aui-scrim-modal",
  "--aui-ink-primary",
  "--aui-ink-secondary",
  "--aui-ink-tertiary",
  "--aui-ink-muted",
  "--aui-ink-on-accent",
  "--aui-ink-link",
  "--aui-ink-shimmer",
  "--aui-accent-solid",
  "--aui-accent-solid-hover",
  "--aui-accent-brand",
  "--aui-accent-primary",
  "--aui-focus-ring",
  "--aui-border-l1",
  "--aui-border-l2",
  "--aui-border-l3",
  "--aui-border-l4",
  "--aui-interactive-hover",
  "--aui-interactive-active",
  "--aui-interactive-selected",
  "--aui-state-info-fg",
  "--aui-state-info-bg",
  "--aui-state-info-border",
  "--aui-state-info-solid",
  "--aui-state-success-fg",
  "--aui-state-success-bg",
  "--aui-state-success-border",
  "--aui-state-success-solid",
  "--aui-state-warn-fg",
  "--aui-state-warn-bg",
  "--aui-state-warn-border",
  "--aui-state-warn-solid",
  "--aui-state-danger-fg",
  "--aui-state-danger-bg",
  "--aui-state-danger-border",
  "--aui-state-danger-solid",
  "--aui-state-done-fg",
  "--aui-state-done-bg",
  "--aui-state-done-border",
  "--aui-state-done-solid",
  "--aui-state-idle",
  "--aui-diff-add-fg",
  "--aui-diff-add-bg",
  "--aui-diff-add-bar",
  "--aui-diff-del-fg",
  "--aui-diff-del-bg",
  "--aui-diff-del-bar",
  "--aui-chart-system",
  "--aui-chart-tools",
  "--aui-chart-messages",
  "--aui-graph-node",
  "--aui-graph-accent",
  "--aui-graph-embed",
  "--aui-graph-edge",
  "--aui-graph-surface",
  "--aui-scrollbar-thumb",
  "--aui-scrollbar-thumb-hover",
  "--aui-shadow-ambient",
  "--aui-shadow-key",
  "--aui-elevation-stroke-color",
  "--aui-elevation-soft",
  "--aui-elevation-prominent",
  "--aui-elevation-panel",
] as const;

function getSystemTheme(win: Window & typeof globalThis): EffectiveTheme {
  return win.matchMedia?.("(prefers-color-scheme: dark)")?.matches
    ? "dark"
    : "light";
}

function parseExplicitThemeAttr(
  raw: string | null,
  win: Window & typeof globalThis,
): EffectiveTheme | null {
  if (!raw) return null;
  const norm = raw.trim().toLowerCase();
  if (norm === "light" || norm === "dark") return norm;
  if (norm === "system" || norm === "auto") return getSystemTheme(win);
  return null;
}

function resolveOwnExplicitTheme(
  el: Element,
  win: Window & typeof globalThis,
  ignoreAuiTheme = false,
): EffectiveTheme | null {
  const attrTheme =
    (ignoreAuiTheme
      ? null
      : parseExplicitThemeAttr(el.getAttribute("data-aui-theme"), win)) ??
    parseExplicitThemeAttr(el.getAttribute("data-theme"), win) ??
    parseExplicitThemeAttr(el.getAttribute("data-color-scheme"), win);
  if (attrTheme) return attrTheme;
  for (const theme of ["dark", "light"] as const) {
    if (
      el.classList.contains(theme) ||
      el.classList.contains(`theme-${theme}`)
    ) {
      return theme;
    }
  }
  return null;
}

export function resolveEffectiveTheme(
  node: Node | null | undefined,
  ignoreResolvedOn?: Element,
): EffectiveTheme {
  const doc = getOwnerDocument(node);
  const win = getOwnerWindow(node);
  const start: Element | null =
    node && node.nodeType === 1
      ? (node as Element)
      : (getParentOrShadowHost(node) ?? doc.documentElement);

  for (let cur: Element | null = start; cur; cur = getParentOrShadowHost(cur)) {
    const ignoreSelf = cur === ignoreResolvedOn;
    const resolved =
      parseExplicitThemeAttr(
        ignoreSelf ? null : cur.getAttribute("data-aui-resolved-theme"),
        win,
      ) ?? resolveOwnExplicitTheme(cur, win, ignoreSelf);
    if (resolved) return resolved;
  }

  const target = start ?? doc.documentElement;
  let scheme: string;
  if (
    ignoreResolvedOn &&
    (ignoreResolvedOn.hasAttribute("data-aui-resolved-theme") ||
      ignoreResolvedOn.hasAttribute("data-aui-theme"))
  ) {
    const prevResolved = ignoreResolvedOn.getAttribute(
      "data-aui-resolved-theme",
    );
    const prevAuiTheme = ignoreResolvedOn.getAttribute("data-aui-theme");
    runWithSelfThemeMutation(doc, ignoreResolvedOn, () => {
      if (prevResolved !== null) {
        ignoreResolvedOn.removeAttribute("data-aui-resolved-theme");
      }
      if (prevAuiTheme !== null) {
        ignoreResolvedOn.removeAttribute("data-aui-theme");
      }
    });
    try {
      scheme = win.getComputedStyle(target).colorScheme;
    } finally {
      runWithSelfThemeMutation(doc, ignoreResolvedOn, () => {
        if (prevAuiTheme !== null) {
          ignoreResolvedOn.setAttribute("data-aui-theme", prevAuiTheme);
        }
        if (prevResolved !== null) {
          ignoreResolvedOn.setAttribute(
            "data-aui-resolved-theme",
            prevResolved,
          );
        }
      });
    }
  } else {
    scheme = win.getComputedStyle(target).colorScheme;
  }
  return scheme === "light" || scheme === "dark" ? scheme : getSystemTheme(win);
}

interface SharedThemeSubscriber {
  readonly targets: ReadonlySet<Element>;
  readonly selfOwnedTarget?: Element | null;
  readonly onMutate: (scanStyles: boolean) => void;
}

interface SharedThemeHub {
  observer: MutationObserver | null;
  readonly targetCounts: Map<Element, number>;
  readonly subscribers: Set<SharedThemeSubscriber>;
  readonly suppressedSelfCounts: Map<Element, number>;
  dispatchRecords: (records: readonly MutationRecord[]) => void;
  mql: MediaQueryList | null;
  readonly onMediaChange: () => void;
}

const SHARED_THEME_HUBS = new WeakMap<Document, SharedThemeHub>();

export function runWithSelfThemeMutation(
  doc: Document,
  target: Element,
  fn: () => void,
): void {
  const hub = SHARED_THEME_HUBS.get(doc);
  if (!hub) {
    fn();
    return;
  }
  if (typeof hub.observer?.takeRecords === "function") {
    const pendingExternal = hub.observer.takeRecords();
    if (pendingExternal.length > 0) {
      hub.dispatchRecords(pendingExternal);
    }
  }
  const prevCount = hub.suppressedSelfCounts.get(target) ?? 0;
  hub.suppressedSelfCounts.set(target, prevCount + 1);
  try {
    fn();
    if (typeof hub.observer?.takeRecords === "function") {
      const ownRecords = hub.observer.takeRecords();
      if (ownRecords.length > 0) {
        hub.dispatchRecords(ownRecords);
      }
    }
  } finally {
    const nextCount = (hub.suppressedSelfCounts.get(target) ?? 1) - 1;
    if (nextCount <= 0) {
      hub.suppressedSelfCounts.delete(target);
    } else {
      hub.suppressedSelfCounts.set(target, nextCount);
    }
  }
}

function subscribeSharedThemeHub(
  doc: Document,
  win: Window & typeof globalThis,
  targets: ReadonlySet<Element>,
  onMutate: (scanStyles: boolean) => void,
  selfOwnedTarget?: Element | null,
): () => void {
  let hub = SHARED_THEME_HUBS.get(doc);
  if (!hub) {
    const subscribers = new Set<SharedThemeSubscriber>();
    const onMediaChange = () => {
      for (const sub of [...subscribers]) {
        sub.onMutate(true);
      }
    };
    hub = {
      observer: null,
      targetCounts: new Map(),
      subscribers,
      suppressedSelfCounts: new Map(),
      dispatchRecords: () => undefined,
      mql: null,
      onMediaChange,
    };
    SHARED_THEME_HUBS.set(doc, hub);
  }

  const activeHub = hub;
  const dispatchRecords = (records: readonly MutationRecord[]) => {
    if (records.length === 0) return;
    const dispatch = (sub: SharedThemeSubscriber) => {
      let matched = false;
      for (const rec of records) {
        const recTarget = rec.target as Element;
        if (!sub.targets.has(recTarget)) continue;
        if (sub.selfOwnedTarget && recTarget === sub.selfOwnedTarget) {
          if (rec.attributeName === "data-aui-resolved-theme") {
            continue;
          }
          if ((activeHub.suppressedSelfCounts.get(recTarget) ?? 0) > 0) {
            continue;
          }
        }
        matched = true;
        break;
      }
      if (matched) {
        sub.onMutate(true);
      }
    };
    if (activeHub.subscribers.size === 1) {
      const only = activeHub.subscribers.values().next().value;
      if (only) dispatch(only);
      return;
    }
    for (const sub of [...activeHub.subscribers]) {
      dispatch(sub);
    }
  };
  activeHub.dispatchRecords = dispatchRecords;

  if (!activeHub.observer && typeof win.MutationObserver === "function") {
    activeHub.observer = new win.MutationObserver(dispatchRecords);
    for (const existingTarget of activeHub.targetCounts.keys()) {
      activeHub.observer.observe(existingTarget, {
        attributes: true,
        attributeFilter: THEME_OBSERVER_ATTRS,
      });
    }
  }

  if (activeHub.subscribers.size === 0) {
    const mql = win.matchMedia?.("(prefers-color-scheme: dark)") ?? null;
    if (mql && typeof mql.addEventListener === "function") {
      mql.addEventListener("change", activeHub.onMediaChange);
      activeHub.mql = mql;
    }
  }

  const sub: SharedThemeSubscriber = {
    targets,
    onMutate,
    ...(selfOwnedTarget ? { selfOwnedTarget } : {}),
  };
  activeHub.subscribers.add(sub);
  for (const target of targets) {
    const prev = activeHub.targetCounts.get(target) ?? 0;
    activeHub.targetCounts.set(target, prev + 1);
    if (prev === 0 && activeHub.observer) {
      activeHub.observer.observe(target, {
        attributes: true,
        attributeFilter: THEME_OBSERVER_ATTRS,
      });
    }
  }

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    activeHub.subscribers.delete(sub);
    let removedTarget = false;
    for (const target of targets) {
      const count = activeHub.targetCounts.get(target) ?? 0;
      if (count <= 1) {
        activeHub.targetCounts.delete(target);
        removedTarget = true;
      } else {
        activeHub.targetCounts.set(target, count - 1);
      }
    }
    if (activeHub.subscribers.size === 0) {
      activeHub.observer?.disconnect();
      activeHub.observer = null;
      activeHub.targetCounts.clear();
      if (
        activeHub.mql &&
        typeof activeHub.mql.removeEventListener === "function"
      ) {
        activeHub.mql.removeEventListener("change", activeHub.onMediaChange);
      }
      activeHub.mql = null;
    } else if (removedTarget && activeHub.observer) {
      const pending = activeHub.observer.takeRecords();
      if (pending.length > 0) {
        dispatchRecords(pending);
      }
      activeHub.observer.disconnect();
      for (const remaining of activeHub.targetCounts.keys()) {
        activeHub.observer.observe(remaining, {
          attributes: true,
          attributeFilter: THEME_OBSERVER_ATTRS,
        });
      }
    }
  };
}

export function observeThemeAncestors(
  root: Element,
  onChange: () => void,
  options?: {
    readonly includeSelf?: boolean;
    readonly ignoreSelfOwnedMutations?: boolean;
    readonly exclude?: ReadonlySet<Element>;
  },
): Destroyable {
  const doc = getOwnerDocument(root);
  const win = getOwnerWindow(root);
  const includeSelf = Boolean(options?.includeSelf);
  const ignoreSelfOwned = Boolean(options?.ignoreSelfOwnedMutations);
  const start = includeSelf ? root : getParentOrShadowHost(root);

  if (!start && doc.documentElement && root !== doc.documentElement) {
    let detachedObserver: MutationObserver | null = null;
    if (typeof win.MutationObserver === "function") {
      detachedObserver = new win.MutationObserver((records) => {
        if (
          records.some(
            (r) => r.target !== root && (r.target as Node).contains(root),
          )
        ) {
          onChange();
        }
      });
      detachedObserver.observe(doc.documentElement, {
        attributes: true,
        subtree: true,
        attributeFilter: THEME_OBSERVER_ATTRS,
      });
    }
    const mql = win.matchMedia?.("(prefers-color-scheme: dark)") ?? null;
    if (mql && typeof mql.addEventListener === "function") {
      mql.addEventListener("change", onChange);
    }
    return {
      destroy() {
        detachedObserver?.disconnect();
        detachedObserver = null;
        if (mql && typeof mql.removeEventListener === "function") {
          mql.removeEventListener("change", onChange);
        }
      },
    };
  }

  const targets = new Set<Element>();
  for (let cur: Element | null = start; cur; cur = getParentOrShadowHost(cur)) {
    targets.add(cur);
  }
  if (includeSelf && doc.body && root !== doc.documentElement) {
    targets.add(doc.body);
  }
  if (doc.documentElement && doc.documentElement !== root) {
    targets.add(doc.documentElement);
  }
  if (options?.exclude) {
    for (const ex of options.exclude) targets.delete(ex);
  }
  const unsubscribe = subscribeSharedThemeHub(
    doc,
    win,
    targets,
    () => onChange(),
    ignoreSelfOwned ? root : null,
  );
  return { destroy: unsubscribe };
}

interface SavedInlineProperty {
  readonly hadPrior: boolean;
  readonly priorValue: string;
  readonly priorPriority: string;
  writtenValue: string;
}

interface SavedThemeAttribute {
  readonly el: HTMLElement;
  readonly hadPriorTheme: boolean;
  readonly priorTheme: string | null;
  writtenTheme: string;
}

function hasInlineDeclaration(
  style: CSSStyleDeclaration,
  prop: string,
): boolean {
  if (style.getPropertyValue(prop) !== "") return true;
  for (let i = 0; i < style.length; i += 1) {
    if (style.item(i) === prop) return true;
  }
  return false;
}

function restoreOwnedProperty(
  target: HTMLElement,
  prop: string,
  entry: SavedInlineProperty,
): void {
  if (
    target.style.getPropertyValue(prop) !== entry.writtenValue ||
    target.style.getPropertyPriority(prop) !== ""
  ) {
    return;
  }
  if (entry.hadPrior) {
    target.style.setProperty(prop, entry.priorValue, entry.priorPriority);
  } else {
    target.style.removeProperty(prop);
  }
}

function restoreSavedThemes(states: readonly SavedThemeAttribute[]): void {
  for (const st of states) {
    if (st.el.getAttribute("data-aui-resolved-theme") !== st.writtenTheme) {
      continue;
    }
    if (st.hadPriorTheme && st.priorTheme !== null) {
      st.el.setAttribute("data-aui-resolved-theme", st.priorTheme);
    } else {
      st.el.removeAttribute("data-aui-resolved-theme");
    }
  }
}

export function syncPortalTheme(
  sourceEl: HTMLElement,
  portalEl: HTMLElement,
  companionPortalEl?: HTMLElement | null,
): Destroyable {
  const portals: HTMLElement[] = [];
  const ownThemeRestores: SavedThemeAttribute[] = [];
  const win = getOwnerWindow(sourceEl);
  for (const candidate of [portalEl, companionPortalEl]) {
    if (!candidate || candidate === sourceEl || sourceEl.contains(candidate)) {
      continue;
    }
    if (
      portals.includes(candidate) ||
      ownThemeRestores.some((r) => r.el === candidate)
    ) {
      continue;
    }
    const portalOwnTheme = resolveOwnExplicitTheme(candidate, win);
    if (portalOwnTheme !== null) {
      const hadPriorTheme = candidate.hasAttribute("data-aui-resolved-theme");
      const priorTheme = candidate.getAttribute("data-aui-resolved-theme");
      if (candidate.dataset["auiResolvedTheme"] !== portalOwnTheme) {
        candidate.dataset["auiResolvedTheme"] = portalOwnTheme;
      }
      ownThemeRestores.push({
        el: candidate,
        hadPriorTheme,
        priorTheme,
        writtenTheme: portalOwnTheme,
      });
      continue;
    }
    if (
      !candidate.classList.contains("aui-root") &&
      candidate.parentElement !== null &&
      candidate.parentElement === sourceEl.parentElement &&
      !sourceEl.hasAttribute("data-aui-resolved-theme") &&
      resolveOwnExplicitTheme(sourceEl, win) === null &&
      sourceEl.style.length === 0 &&
      sourceEl.classList.length === 0
    ) {
      continue;
    }
    portals.push(candidate);
  }
  if (portals.length === 0) {
    return { destroy: () => restoreSavedThemes(ownThemeRestores) };
  }

  const doc = getOwnerDocument(sourceEl);
  const managedThemes: SavedThemeAttribute[] = portals.map((el) => ({
    el,
    hadPriorTheme: el.hasAttribute("data-aui-resolved-theme"),
    priorTheme: el.getAttribute("data-aui-resolved-theme"),
    writtenTheme: el.getAttribute("data-aui-resolved-theme") ?? "",
  }));
  const ownedPropsByTarget = new Map<
    HTMLElement,
    Map<string, SavedInlineProperty>
  >();
  for (const target of portals) {
    ownedPropsByTarget.set(target, new Map());
  }
  let destroyed = false;

  const applySync = (scanStyles: boolean) => {
    if (destroyed) return;
    const nextTheme = resolveEffectiveTheme(sourceEl);
    for (const st of managedThemes) {
      if (st.el.dataset["auiResolvedTheme"] !== nextTheme) {
        st.el.dataset["auiResolvedTheme"] = nextTheme;
      }
      st.writtenTheme = nextTheme;
    }

    if (!scanStyles) return;

    const chain: Element[] = [];
    for (
      let cur: Element | null = sourceEl;
      cur;
      cur = getParentOrShadowHost(cur)
    ) {
      chain.push(cur);
    }
    const computedCache = new Map<Element, CSSStyleDeclaration>();
    const getComputed = (el: Element): CSSStyleDeclaration => {
      let cached = computedCache.get(el);
      if (!cached) {
        cached = win.getComputedStyle(el);
        computedCache.set(el, cached);
      }
      return cached;
    };

    const sourceBrandValues = new Map<string, string>();
    for (const prop of SUPPORTED_PORTAL_BRAND_VARS) {
      for (let i = 0; i < chain.length; i += 1) {
        const val = getComputed(chain[i]!).getPropertyValue(prop).trim();
        if (val !== "") {
          sourceBrandValues.set(prop, val);
          break;
        }
      }
    }

    for (const target of portals) {
      const owned = ownedPropsByTarget.get(target)!;
      // Temporarily detach currently owned overrides that are still ours to measure target's natural baseline
      const detachedOwned: Array<[string, SavedInlineProperty]> = [];
      for (const [prop, entry] of [...owned.entries()]) {
        if (
          target.style.getPropertyValue(prop) !== entry.writtenValue ||
          target.style.getPropertyPriority(prop) !== ""
        ) {
          owned.delete(prop);
          continue;
        }
        detachedOwned.push([prop, entry]);
        if (entry.hadPrior) {
          target.style.setProperty(prop, entry.priorValue, entry.priorPriority);
        } else {
          target.style.removeProperty(prop);
        }
      }

      const targetComputed = win.getComputedStyle(target);
      const detachedMap = new Map(detachedOwned);

      for (const prop of SUPPORTED_PORTAL_BRAND_VARS) {
        const sourceVal = sourceBrandValues.get(prop) ?? "";
        const priorOwned = detachedMap.get(prop);
        const hadPreExistingInline = priorOwned
          ? priorOwned.hadPrior
          : hasInlineDeclaration(target.style, prop);
        const targetBaseline = hadPreExistingInline
          ? ""
          : targetComputed.getPropertyValue(prop).trim();
        const shouldMirror =
          sourceVal !== "" &&
          (hadPreExistingInline || sourceVal !== targetBaseline);

        if (!shouldMirror) {
          if (priorOwned) {
            owned.delete(prop);
          }
          continue;
        }

        const record: SavedInlineProperty = priorOwned ?? {
          hadPrior: hadPreExistingInline,
          priorValue: target.style.getPropertyValue(prop),
          priorPriority: target.style.getPropertyPriority(prop),
          writtenValue: "",
        };
        target.style.setProperty(prop, sourceVal);
        record.writtenValue = target.style.getPropertyValue(prop);
        owned.set(prop, record);
      }
    }
  };

  applySync(true);

  const observed = new Set<Element>();
  for (
    let cur: Element | null = sourceEl;
    cur;
    cur = getParentOrShadowHost(cur)
  ) {
    observed.add(cur);
  }
  if (doc.body) observed.add(doc.body);
  if (doc.documentElement) observed.add(doc.documentElement);
  for (const target of portals) observed.delete(target);

  const unsubscribe = subscribeSharedThemeHub(doc, win, observed, applySync);

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      unsubscribe();
      for (const [target, owned] of ownedPropsByTarget) {
        for (const [prop, entry] of owned) {
          restoreOwnedProperty(target, prop, entry);
        }
        owned.clear();
      }
      restoreSavedThemes([...ownThemeRestores, ...managedThemes]);
    },
  };
}
