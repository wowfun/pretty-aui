import {
  createDisposeBag,
  getOwnerDocument,
  getOwnerWindow,
  type Destroyable,
} from "@pretty-aui/core/dom";

export interface HeadingOutlineOptions {
  root?: Document | HTMLElement;
  links?: readonly HTMLAnchorElement[];
  linkSelector?: string;
  rootMargin?: string;
  onActiveChange?: (headingId: string, link: HTMLAnchorElement) => void;
}

export interface HeadingOutlineHandle extends Destroyable {
  readonly activeId: string | null;
  setActiveId(id: string): void;
}

export function bindHeadingOutline(
  options: HeadingOutlineOptions = {},
): HeadingOutlineHandle {
  const {
    root = document,
    links: explicitLinks,
    linkSelector = "[data-outline-link][href^='#'],[data-outline] a[href^='#']",
    rootMargin = "-12% 0px -72% 0px",
    onActiveChange,
  } = options;
  const doc = getOwnerDocument(root);
  const win = getOwnerWindow(doc);
  const bag = createDisposeBag();

  const links =
    explicitLinks ?? root.querySelectorAll<HTMLAnchorElement>(linkSelector);

  const headingMap = new Map<
    Element,
    { readonly id: string; readonly link: HTMLAnchorElement }
  >();
  for (const link of links) {
    let id = link.getAttribute("href")?.split("#")[1];
    if (!id) continue;
    try {
      id = decodeURIComponent(id);
    } catch {
      // Keep raw fragment if percent-decoding fails.
    }
    const element = doc.getElementById(id);
    if (element) headingMap.set(element, { id, link });
  }

  let activeLink: HTMLAnchorElement | null = null;
  let activeId: string | null = null;
  const setActive = (entry: {
    readonly id: string;
    readonly link: HTMLAnchorElement;
  }): void => {
    if (activeLink === entry.link) return;
    if (activeLink) {
      activeLink.removeAttribute("aria-current");
      delete activeLink.dataset["active"];
    }
    entry.link.setAttribute("aria-current", "location");
    entry.link.dataset["active"] = "true";
    activeLink = entry.link;
    activeId = entry.id;
    onActiveChange?.(entry.id, entry.link);
  };

  const firstEntry = headingMap.values().next().value;
  if (firstEntry) {
    setActive(firstEntry);
  }

  if (headingMap.size > 0 && win.IntersectionObserver) {
    const observer = new win.IntersectionObserver(
      (entries) => {
        let best: IntersectionObserverEntry | undefined;
        for (const entry of entries) {
          if (
            entry.isIntersecting &&
            (!best ||
              entry.boundingClientRect.top < best.boundingClientRect.top)
          ) {
            best = entry;
          }
        }
        const matched = best && headingMap.get(best.target);
        if (matched) setActive(matched);
      },
      { rootMargin, threshold: [0, 1] },
    );
    for (const element of headingMap.keys()) observer.observe(element);
    bag.add(() => observer.disconnect());
  }

  return {
    get activeId() {
      return activeId;
    },
    setActiveId(id) {
      for (const entry of headingMap.values()) {
        if (entry.id === id) {
          setActive(entry);
          return;
        }
      }
    },
    destroy: () => bag.destroy(),
  };
}
