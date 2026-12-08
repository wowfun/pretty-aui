import { getOwnerDocument } from "@pretty-aui/core/dom";
import {
  groupBacklinks,
  type BacklinkEntry,
  type GroupBacklinksOptions,
} from "@pretty-aui/wikilink/backlinks";

export interface BacklinksLabels {
  readonly empty?: string;
}

export interface MountBacklinksOptions extends GroupBacklinksOptions {
  readonly container: HTMLElement;
  readonly entries: readonly BacklinkEntry[];
  readonly labels?: BacklinksLabels;
}

export function mountBacklinks(options: MountBacklinksOptions): void {
  const { container } = options;
  const doc = getOwnerDocument(container);
  container.classList.add("aui-root", "aui-backlinks");

  const groups = groupBacklinks(options.entries, options);
  const all = [...groups.linked, ...groups.embeds, ...groups.unlinked];
  if (all.length === 0) {
    const p = doc.createElement("p");
    p.textContent = options.labels?.empty ?? "No backlinks.";
    container.replaceChildren(p);
    return;
  }

  const ul = doc.createElement("ul");
  ul.className = "aui-backlinks__list";
  for (const item of all) {
    const li = doc.createElement("li");
    const a = doc.createElement("a");
    a.className = "website-link";
    a.href = item.sourceUrl;
    a.dataset["noteId"] = item.sourceId;
    a.textContent = item.sourceTitle;
    li.appendChild(a);
    if (item.snippet) {
      const sn = doc.createElement("div");
      sn.textContent = item.snippet;
      li.appendChild(sn);
    }
    ul.appendChild(li);
  }
  container.replaceChildren(ul);
}
