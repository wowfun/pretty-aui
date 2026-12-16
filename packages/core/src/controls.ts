import {
  observeThemeAncestors,
  resolveEffectiveTheme,
  runWithSelfThemeMutation,
} from "./portal-theme.js";
import {
  createDisposeBag,
  getOwnerDocument,
  getOwnerWindow,
  type Destroyable,
} from "./dom-base.js";

export type ChoiceMode = "single" | "multi" | "ranked";

export interface ChoiceModelOptions {
  mode: ChoiceMode;
  optionIds: readonly string[];
  initialSelected?: readonly string[];
  allowEmpty?: boolean;
  minSelections?: number;
  maxSelections?: number;
}

export interface ChoiceSnapshot {
  readonly mode: ChoiceMode;
  readonly optionIds: readonly string[];
  readonly selected: readonly string[];
  readonly rankCeiling: number;
}

export interface ChoiceModel extends Destroyable {
  getSnapshot(): ChoiceSnapshot;
  isSelected(id: string): boolean;
  getRank(id: string): number | null;
  toggle(id: string): void;
  select(id: string): void;
  setRank(id: string, rank: number | null): void;
  setOptions(optionIds: readonly string[]): void;
  clear(): void;
  subscribe(listener: (snapshot: ChoiceSnapshot) => void): () => void;
}

export function createChoiceModel(options: ChoiceModelOptions): ChoiceModel {
  const { mode } = options;
  const allowEmpty = options.allowEmpty ?? mode !== "single";
  const minSel = Math.max(0, options.minSelections ?? 0);
  const maxLim = options.maxSelections;
  let validIds = Array.from(new Set(options.optionIds));

  const ceiling = () =>
    mode === "single"
      ? Math.min(1, validIds.length)
      : maxLim && maxLim > 0
        ? Math.min(maxLim, validIds.length)
        : validIds.length;

  const normalize = (cand: readonly string[]): string[] => {
    const set = new Set(validIds);
    const cap = ceiling();
    const out: string[] = [];
    for (const id of cand) {
      if (set.has(id) && !out.includes(id)) {
        out.push(id);
        if (out.length >= cap) break;
      }
    }
    if (mode === "single" && !allowEmpty && !out.length && validIds[0]) {
      out.push(validIds[0]);
    }
    return out;
  };

  let selected = normalize(options.initialSelected ?? []);
  const subs = new Set<(s: ChoiceSnapshot) => void>();
  const snap = (): ChoiceSnapshot => ({
    mode,
    optionIds: [...validIds],
    selected: [...selected],
    rankCeiling: ceiling(),
  });
  const commit = (next: string[]) => {
    if (
      next.length === selected.length &&
      next.every((v, i) => v === selected[i])
    ) {
      return;
    }
    selected = next;
    const s = snap();
    for (const fn of subs) fn(s);
  };

  return {
    getSnapshot: snap,
    isSelected: (id) => selected.includes(id),
    getRank: (id) => {
      if (mode !== "ranked") return null;
      const idx = selected.indexOf(id);
      return idx === -1 ? null : idx + 1;
    },
    toggle(id) {
      if (!validIds.includes(id)) return;
      if (mode === "single") {
        if (selected[0] !== id) commit([id]);
        else if (allowEmpty && minSel === 0) commit([]);
        return;
      }
      const idx = selected.indexOf(id);
      if (idx !== -1) {
        if (selected.length > minSel) {
          const next = selected.slice();
          next.splice(idx, 1);
          commit(next);
        }
      } else if (selected.length < ceiling()) {
        commit([...selected, id]);
      }
    },
    select(id) {
      if (!validIds.includes(id)) return;
      if (mode === "single") commit([id]);
      else if (!selected.includes(id) && selected.length < ceiling()) {
        commit([...selected, id]);
      }
    },
    setRank(id, rank) {
      if (mode !== "ranked" || !validIds.includes(id)) return;
      const without = selected.filter((x) => x !== id);
      if (rank == null || rank <= 0) {
        if (selected.length > minSel || !selected.includes(id)) commit(without);
        return;
      }
      const cap = ceiling();
      if (!cap) return;
      const pos = Math.min(
        Math.max(0, Math.trunc(rank) - 1),
        Math.min(without.length, cap - 1),
      );
      const next = without.slice(0, cap - 1);
      next.splice(pos, 0, id);
      commit(next);
    },
    setOptions(ids) {
      validIds = Array.from(new Set(ids));
      commit(normalize(selected));
    },
    clear() {
      if (minSel > 0) return;
      commit(
        mode === "single" && !allowEmpty && validIds[0] ? [validIds[0]] : [],
      );
    },
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    destroy: () => subs.clear(),
  };
}

export interface NoticeTimerOptions {
  durationMs: number;
  surface?: HTMLElement | null;
  onDismiss: () => void;
}

export interface NoticeTimerHandle extends Destroyable {
  pause(): void;
  resume(): void;
  reset(): void;
  readonly remainingMs: number;
}

export function createNoticeTimer(
  options: NoticeTimerOptions,
): NoticeTimerHandle {
  const bag = createDisposeBag();
  let rem = Math.max(0, options.durationMs);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let started = 0;
  let hovered = false;
  let focused = false;
  let done = false;

  const clear = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const pause = () => {
    if (!done && timer !== null) {
      rem = Math.max(0, rem - (Date.now() - started));
      clear();
    }
  };
  const resume = () => {
    if (
      done ||
      bag.isDestroyed ||
      timer !== null ||
      hovered ||
      focused ||
      options.durationMs <= 0
    ) {
      return;
    }
    started = Date.now();
    timer = setTimeout(() => {
      timer = null;
      rem = 0;
      if (!done && !bag.isDestroyed) {
        done = true;
        options.onDismiss();
      }
    }, rem);
  };

  if (options.surface) {
    const s = options.surface;
    bag.listen(s, "pointerenter", () => {
      hovered = true;
      pause();
    });
    bag.listen(s, "pointerleave", () => {
      hovered = false;
      resume();
    });
    bag.listen(s, "focusin", () => {
      focused = true;
      pause();
    });
    bag.listen(s, "focusout", (e: FocusEvent) => {
      focused = Boolean(
        e.relatedTarget instanceof Node && s.contains(e.relatedTarget),
      );
      if (!focused) resume();
    });
  }
  bag.add(clear);
  if (options.durationMs > 0) resume();

  return {
    pause,
    resume,
    reset() {
      if (done || bag.isDestroyed) return;
      const wasRunning = timer !== null;
      clear();
      rem = Math.max(0, options.durationMs);
      if (wasRunning) resume();
    },
    get remainingMs() {
      return timer === null ? rem : Math.max(0, rem - (Date.now() - started));
    },
    destroy: () => bag.destroy(),
  };
}

export async function writeClipboard(
  text: string,
  doc: Document = document,
): Promise<boolean> {
  const cb = (doc.defaultView ?? globalThis).navigator?.clipboard;
  if (!cb?.writeText) return false;
  try {
    await cb.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export type ThemePreference = "light" | "dark" | "system" | "host";
export type ResolvedTheme = "light" | "dark";

export interface ColorSchemeOptions {
  root: HTMLElement;
  theme?: ThemePreference;
  storageKey?: string | null;
  onChange?: (resolved: ResolvedTheme, preference: ThemePreference) => void;
}

export interface ColorSchemeHandle extends Destroyable {
  readonly preference: ThemePreference;
  readonly resolved: ResolvedTheme;
  setTheme(next: ThemePreference): void;
}

export function syncColorScheme(
  options: ColorSchemeOptions,
): ColorSchemeHandle {
  const { root, theme, storageKey, onChange } = options;
  const doc = getOwnerDocument(root);
  const win = getOwnerWindow(root);
  const bag = createDisposeBag();
  const mediaQuery = win.matchMedia?.("(prefers-color-scheme: dark)");
  const isResolvedTheme = (value: unknown): value is ResolvedTheme =>
    value === "dark" || value === "light";

  let preference: ThemePreference = theme ?? "system";
  if (!theme && storageKey) {
    try {
      const stored = win.localStorage?.getItem(storageKey);
      if (isResolvedTheme(stored) || stored === "system" || stored === "host") {
        preference = stored;
      }
    } catch {
      // Ignore storage access errors under strict privacy policies.
    }
  }

  const resolveNow = (): ResolvedTheme => {
    if (isResolvedTheme(preference)) return preference;
    if (preference === "host") {
      return resolveEffectiveTheme(root, root);
    }
    return mediaQuery?.matches ? "dark" : "light";
  };

  let isApplying = false;
  let resolved: ResolvedTheme = "light";
  const applyTheme = (
    notifyMode: "none" | "changed" | "always" = "none",
  ): void => {
    if (isApplying) return;
    isApplying = true;
    try {
      const next = resolveNow();
      const changed = next !== resolved;
      resolved = next;
      runWithSelfThemeMutation(doc, root, () => {
        if (root.getAttribute("data-aui-theme") !== preference) {
          root.dataset["auiTheme"] = preference;
        }
        if (root.getAttribute("data-aui-resolved-theme") !== next) {
          root.dataset["auiResolvedTheme"] = next;
        }
      });
      if (notifyMode === "always" || (notifyMode === "changed" && changed)) {
        onChange?.(next, preference);
      }
    } finally {
      isApplying = false;
    }
  };
  applyTheme("none");

  bag.add(
    observeThemeAncestors(
      root,
      () => {
        if (preference === "host" || preference === "system") {
          applyTheme("changed");
        }
      },
      { includeSelf: true, ignoreSelfOwnedMutations: true },
    ),
  );

  return {
    get preference() {
      return preference;
    },
    get resolved() {
      return resolved;
    },
    setTheme(next) {
      const preferenceChanged = next !== preference;
      preference = next;
      if (storageKey) {
        try {
          win.localStorage?.setItem(storageKey, next);
        } catch {
          // Ignore storage write errors.
        }
      }
      applyTheme(preferenceChanged ? "always" : "changed");
    },
    destroy: () => bag.destroy(),
  };
}
