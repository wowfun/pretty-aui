import {
  getActiveElementInScope,
  isComposingKeyEvent,
  isElementVisible,
  observeElementHeight,
  type Destroyable,
  type ElementHeightObserver,
} from "./dom-base.js";
import {
  fuzzyMatchText,
  matchPreparedFuzzy,
  prepareFuzzyQuery,
  type FuzzyHighlightRange,
  type FuzzyMatchResult,
} from "./fuzzy.js";

export type SearchPanelHighlightRange = FuzzyHighlightRange;
export type { ElementHeightObserver, FuzzyMatchResult };
export { fuzzyMatchText, observeElementHeight };

export interface SearchPanelItem {
  readonly id: string;
  readonly label: string;
  readonly aliases?: readonly string[];
  readonly detail?: string;
  readonly keywords?: readonly string[];
  readonly badge?: string;
  readonly url?: string;
  readonly meta?: unknown;
}

export interface SearchPanelMatch {
  readonly item: SearchPanelItem;
  readonly score: number;
  readonly labelRanges: readonly SearchPanelHighlightRange[];
  readonly matchedAlias?: string;
  readonly aliasRanges?: readonly SearchPanelHighlightRange[];
}

export interface FilterSearchPanelOptions {
  readonly limit?: number;
}

export interface SearchQuerySchedulerOptions {
  readonly debounceMs?: number;
  readonly maxQueryLength?: number;
  readonly execute: (query: string, queryId: number) => void;
  readonly onClear?: () => void;
}

export interface SearchQueryScheduler extends Destroyable {
  readonly latestQueryId: number;
  schedule(rawQuery: string, debounce?: boolean): number;
  complete(queryId: number): boolean;
  fail(queryId: number): boolean;
  reset(): void;
}

export interface BindSearchResultListNavigationOptions {
  readonly selector: string;
}

const DIRECT_LABEL_BONUS = 450;
const ALIAS_BONUS = 350;
const KEYWORD_PENALTY = 400;
const MAX_POSSIBLE_ALIAS_SCORE = 10_000 + ALIAS_BONUS;

/**
 * Filters and ranks `items` against `query` across path/label, path basename, aliases, and
 * keywords, hoisting query normalization once and returning highlight ranges ready for DOM rendering.
 */
export function filterSearchPanelItems(
  items: readonly SearchPanelItem[],
  query: string,
  options: FilterSearchPanelOptions = {},
): SearchPanelMatch[] {
  const limit = Math.max(1, options.limit ?? 50);
  const prepared = prepareFuzzyQuery(query);

  if (!prepared) {
    return items.slice(0, limit).map((item) => ({
      item,
      score: 0,
      labelRanges: [],
    }));
  }

  interface ScoredCandidate {
    readonly item: SearchPanelItem;
    readonly order: number;
    readonly score: number;
    readonly labelKind: "none" | "full" | "base";
    readonly baseStart: number;
    readonly matchedAlias?: string;
  }

  const scored: ScoredCandidate[] = [];

  for (let order = 0; order < items.length; order += 1) {
    const item = items[order]!;
    let bestScore = Number.NEGATIVE_INFINITY;
    let labelKind: "none" | "full" | "base" = "none";
    let bestAlias: string | undefined;

    const slashIdx = Math.max(
      item.label.lastIndexOf("/"),
      item.label.lastIndexOf("\\"),
    );
    const hasPathPrefix = slashIdx >= 0 && slashIdx + 1 < item.label.length;
    const baseStart = hasPathPrefix ? slashIdx + 1 : 0;

    const fullLabelMatch = matchPreparedFuzzy(prepared, item.label, true, 0);
    if (fullLabelMatch) {
      // Give direct label matches without path prefixes the same direct-name boost as basenames.
      bestScore =
        fullLabelMatch.score + (hasPathPrefix ? 0 : DIRECT_LABEL_BONUS);
      labelKind = "full";
    }

    if (hasPathPrefix) {
      const baseMatch = matchPreparedFuzzy(
        prepared,
        item.label.slice(baseStart),
        true,
        0,
      );
      if (baseMatch && baseMatch.score + DIRECT_LABEL_BONUS > bestScore) {
        bestScore = baseMatch.score + DIRECT_LABEL_BONUS;
        labelKind = "base";
      }
    }

    if (item.aliases && bestScore < MAX_POSSIBLE_ALIAS_SCORE) {
      for (const alias of item.aliases) {
        const aliasMatch = matchPreparedFuzzy(prepared, alias, true, 0);
        if (!aliasMatch) continue;
        // Prefer direct filename/label matches on exact ties while keeping aliases prominent.
        const adjusted = aliasMatch.score + ALIAS_BONUS;
        if (adjusted > bestScore) {
          bestScore = adjusted;
          bestAlias = alias;
        }
      }
    }

    if (item.keywords && bestScore === Number.NEGATIVE_INFINITY) {
      for (const kw of item.keywords) {
        const kwMatch = matchPreparedFuzzy(prepared, kw, true, 0);
        if (kwMatch && kwMatch.score - KEYWORD_PENALTY > bestScore) {
          bestScore = kwMatch.score - KEYWORD_PENALTY;
        }
      }
    }

    if (bestScore > Number.NEGATIVE_INFINITY) {
      scored.push({
        item,
        order,
        score: bestScore,
        labelKind,
        baseStart,
        ...(bestAlias !== undefined ? { matchedAlias: bestAlias } : {}),
      });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    return a.order - b.order;
  });

  const top = scored.slice(0, limit);
  return top.map((entry) => {
    const labelRanges =
      entry.labelKind === "full"
        ? (matchPreparedFuzzy(prepared, entry.item.label, false, 0)?.ranges ??
          [])
        : entry.labelKind === "base"
          ? (matchPreparedFuzzy(
              prepared,
              entry.item.label.slice(entry.baseStart),
              false,
              entry.baseStart,
            )?.ranges ?? [])
          : [];
    if (entry.matchedAlias !== undefined) {
      const aliasRanges =
        matchPreparedFuzzy(prepared, entry.matchedAlias, false, 0)?.ranges ??
        [];
      return {
        item: entry.item,
        score: entry.score,
        labelRanges,
        matchedAlias: entry.matchedAlias,
        aliasRanges,
      };
    }
    return {
      item: entry.item,
      score: entry.score,
      labelRanges,
    };
  });
}

/**
 * Steps the active option index with wrap-around semantics (`-1` when `count <= 0`).
 */
export function stepSearchPanelIndex(
  currentIndex: number,
  count: number,
  delta: number,
): number {
  if (count <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= count) {
    return delta >= 0 ? 0 : count - 1;
  }
  return (((currentIndex + delta) % count) + count) % count;
}

/**
 * Replaces `{key}` placeholders in localized status templates without interpreting HTML.
 */
export function formatSearchMessage(
  template: string,
  values: Readonly<Record<string, string | number>>,
): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key)
      ? String(values[key])
      : match,
  );
}

/**
 * Coordinates debounced, single-in-flight async search queries (such as Web Worker or IPC
 * backends) while dropping stale out-of-order responses and queries cleared by the user.
 */
export function createSearchQueryScheduler(
  options: SearchQuerySchedulerOptions,
): SearchQueryScheduler {
  const debounceMs = Math.max(0, options.debounceMs ?? 120);
  const maxQueryLength = Math.max(1, options.maxQueryLength ?? 256);
  let latestQueryId = 0;
  let inFlightQueryId: number | null = null;
  let pending: { id: number; query: string } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  const clearTimer = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const sendPending = (): void => {
    if (destroyed || inFlightQueryId !== null || !pending) return;
    const next = pending;
    pending = undefined;
    inFlightQueryId = next.id;
    try {
      options.execute(next.query, next.id);
    } catch (err) {
      inFlightQueryId = null;
      throw err;
    }
  };

  const sliceQuerySafe = (raw: string): string => {
    const trimmed = raw.trim();
    if (trimmed.length <= maxQueryLength) return trimmed;
    let end = maxQueryLength;
    const lastCode = trimmed.charCodeAt(end - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff && end > 1) {
      end -= 1;
    }
    return trimmed.slice(0, end);
  };

  const settle = (queryId: number): boolean => {
    if (destroyed) return false;
    if (inFlightQueryId === queryId) {
      inFlightQueryId = null;
      if (timer === undefined) {
        sendPending();
      }
    }
    return queryId === latestQueryId;
  };

  return {
    get latestQueryId() {
      return latestQueryId;
    },
    schedule(rawQuery: string, debounce = true): number {
      if (destroyed) return latestQueryId;
      clearTimer();
      pending = undefined;
      latestQueryId += 1;
      const value = sliceQuerySafe(rawQuery);
      if (!value) {
        options.onClear?.();
        return latestQueryId;
      }
      pending = { id: latestQueryId, query: value };
      if (debounce && debounceMs > 0) {
        timer = setTimeout(() => {
          timer = undefined;
          sendPending();
        }, debounceMs);
      } else {
        sendPending();
      }
      return latestQueryId;
    },
    complete(queryId: number): boolean {
      return settle(queryId);
    },
    fail(queryId: number): boolean {
      return settle(queryId);
    },
    reset(): void {
      latestQueryId += 1;
      clearTimer();
      pending = undefined;
      inFlightQueryId = null;
    },
    destroy(): void {
      destroyed = true;
      clearTimer();
      pending = undefined;
      inFlightQueryId = null;
    },
  };
}

/**
 * Binds IME-safe, unmodified `ArrowDown`/`ArrowUp` focus traversal across visible interactive
 * links or items inside an existing search dialog or panel container.
 */
export function bindSearchResultListNavigation(
  container: HTMLElement,
  options: BindSearchResultListNavigationOptions,
): Destroyable {
  const doc = container.ownerDocument;
  const onKeydown = (event: KeyboardEvent): void => {
    if (
      isComposingKeyEvent(event) ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    ) {
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;

    const active = getActiveElementInScope(container) as HTMLElement | null;
    const isTextInput =
      active !== null &&
      (active.tagName === "INPUT" || active.tagName === "TEXTAREA");
    if (isTextInput && event.key === "ArrowUp") {
      // Preserve native caret movement to start of text input.
      return;
    }

    const targets = Array.from(
      container.querySelectorAll<HTMLElement>(options.selector),
    ).filter((el) => isElementVisible(el));
    if (targets.length === 0) return;

    const current = active ? targets.indexOf(active) : -1;
    const nextIdx = stepSearchPanelIndex(
      current,
      targets.length,
      event.key === "ArrowDown" ? 1 : -1,
    );
    const next = targets[nextIdx];
    if (next) {
      event.preventDefault();
      next.focus();
    }
  };
  container.addEventListener("keydown", onKeydown);
  return {
    destroy() {
      container.removeEventListener("keydown", onKeydown);
    },
  };
}
