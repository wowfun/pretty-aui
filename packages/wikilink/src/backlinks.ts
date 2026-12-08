export type BacklinkRelationKind = "link" | "embed" | "unlinked";

export interface BacklinkEntry {
  readonly sourceId: string;
  readonly sourceTitle: string;
  readonly sourceUrl: string;
  readonly kind?: BacklinkRelationKind;
  readonly snippet?: string;
  readonly count?: number;
}

export interface GroupBacklinksOptions {
  query?: string;
  maxSnippetChars?: number;
}

export interface BacklinkGroups {
  readonly linked: readonly BacklinkEntry[];
  readonly embeds: readonly BacklinkEntry[];
  readonly unlinked: readonly BacklinkEntry[];
  readonly totalCount: number;
}

export function groupBacklinks(
  entries: readonly BacklinkEntry[],
  options: GroupBacklinksOptions = {},
): BacklinkGroups {
  const normalizedQuery = (options.query ?? "").trim().toLowerCase();
  const maxSnippetChars = Math.max(32, options.maxSnippetChars ?? 240);

  const linked: BacklinkEntry[] = [];
  const embeds: BacklinkEntry[] = [];
  const unlinked: BacklinkEntry[] = [];

  for (const item of entries) {
    if (normalizedQuery.length > 0) {
      const haystack =
        `${item.sourceTitle}\n${item.snippet ?? ""}`.toLowerCase();
      if (!haystack.includes(normalizedQuery)) continue;
    }

    const snippet =
      item.snippet && item.snippet.length > maxSnippetChars
        ? `${item.snippet.slice(0, maxSnippetChars - 1)}…`
        : item.snippet;

    const normalized: BacklinkEntry = {
      sourceId: item.sourceId,
      sourceTitle: item.sourceTitle,
      sourceUrl: item.sourceUrl,
      kind: item.kind ?? "link",
      count: item.count ?? 1,
      ...(snippet !== undefined ? { snippet } : {}),
    };

    if (normalized.kind === "embed") {
      embeds.push(normalized);
    } else if (normalized.kind === "unlinked") {
      unlinked.push(normalized);
    } else {
      linked.push(normalized);
    }
  }

  const compareEntries = (a: BacklinkEntry, b: BacklinkEntry): number =>
    (b.count ?? 1) - (a.count ?? 1) ||
    a.sourceTitle.localeCompare(b.sourceTitle) ||
    a.sourceId.localeCompare(b.sourceId);

  linked.sort(compareEntries);
  embeds.sort(compareEntries);
  unlinked.sort(compareEntries);

  return {
    linked,
    embeds,
    unlinked,
    totalCount: linked.length + embeds.length + unlinked.length,
  };
}
