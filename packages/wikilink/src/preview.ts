import {
  createDisposeBag,
  getActiveElementInScope,
  getOwnerDocument,
  getOwnerWindow,
  isComposingKeyEvent,
  isShadowRoot,
  syncPortalTheme,
  type Destroyable,
  type DisposeBag,
} from "@pretty-aui/core/dom";
import { bindFlowFocus } from "@pretty-aui/core/focus";
import { registerLayer, type LayerHandle } from "@pretty-aui/core/layers";
import { trackPosition, type PositionTracker } from "@pretty-aui/core/position";

export interface PreviewCatalogEntry {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly preview: string;
  readonly description?: string | null;
  readonly tags?: readonly string[];
}

export type PreviewCatalog =
  | ReadonlyMap<string, PreviewCatalogEntry>
  | Readonly<Record<string, PreviewCatalogEntry>>;

const ALLOWED_TAGS = /* @__PURE__ */ new Set(
  "ABBR,B,BLOCKQUOTE,BR,CODE,DD,DEL,DL,DT,EM,H1,H2,H3,H4,H5,H6,HR,I,KBD,LI,MARK,OL,P,PRE,S,SMALL,STRONG,SUB,SUP,TABLE,TBODY,TD,TFOOT,TH,THEAD,TR,UL".split(
    ",",
  ),
);
const BLOCKED_TAGS = /* @__PURE__ */ new Set(
  "AUDIO,BUTTON,CANVAS,EMBED,FORM,IFRAME,IMG,INPUT,MATH,NOSCRIPT,OBJECT,OPTION,PICTURE,SCRIPT,SELECT,SOURCE,STYLE,SVG,TEMPLATE,TEXTAREA,TRACK,VIDEO".split(
    ",",
  ),
);
const BLOCKED_SELECTOR = Array.from(BLOCKED_TAGS).join(",");
const CODE_LANG_RE = /^language-[a-z0-9_+-]+$/i;
const TH_SCOPES = /* @__PURE__ */ new Set([
  "row",
  "col",
  "rowgroup",
  "colgroup",
]);

export const DEFAULT_PREVIEW_MAX_RESPONSE_BYTES = 1_048_576;
export const DEFAULT_PREVIEW_MAX_NODES = 2_000;
export const DEFAULT_PREVIEW_CACHE_MAX_ENTRIES = 20;
export const DEFAULT_PREVIEW_CACHE_MAX_TOTAL_NODES = 12_000;
export const DEFAULT_PREVIEW_MAX_STACK_DEPTH = 4;

export interface SanitizePreviewOptions {
  doc?: Document;
  catalog?: PreviewCatalog;
  baseUrl?: string;
  catalogBaseUrl?: string;
  contentSelector?: string;
  metadataSelector?: string;
  maxNodes?: number;
  preserveLeadingBlocks?: boolean;
}

export interface SanitizedPreviewResult {
  readonly fragment: DocumentFragment;
  readonly nodeCount: number;
  readonly truncated: boolean;
  readonly metadataOmitted: boolean;
}

function lookupCatalog(
  cat: PreviewCatalog | undefined,
  id: string,
): PreviewCatalogEntry | undefined {
  if (!cat) return undefined;
  if (cat instanceof Map)
    return (cat as ReadonlyMap<string, PreviewCatalogEntry>).get(id);
  return Object.prototype.hasOwnProperty.call(cat, id)
    ? (cat as Readonly<Record<string, PreviewCatalogEntry>>)[id]
    : undefined;
}

function normPath(href: string, base: string): string | null {
  try {
    const u = new URL(href, base);
    if (
      (u.protocol !== "http:" && u.protocol !== "https:") ||
      u.origin !== new URL(base).origin
    ) {
      return null;
    }
    const p = u.pathname.replace(/\/index\.html$/i, "/");
    return p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p;
  } catch {
    return null;
  }
}

export function sanitizePreviewFragment(
  html: string,
  options: SanitizePreviewOptions = {},
): SanitizedPreviewResult {
  const doc = options.doc ?? document;
  const maxNodes = Math.max(1, options.maxNodes ?? DEFAULT_PREVIEW_MAX_NODES);
  const baseUrl =
    options.baseUrl ?? doc.defaultView?.location?.href ?? "https://localhost/";
  const catalogBaseUrl = options.catalogBaseUrl ?? baseUrl;
  const tpl = doc.createElement("template");
  tpl.innerHTML = html;
  const src = tpl.content.querySelector<HTMLElement>(
    options.contentSelector ?? ".note-content, [data-note-content]",
  );
  if (!src) throw new TypeError("Missing preview content");
  const metadata = options.metadataSelector
    ? tpl.content.querySelector(options.metadataSelector)
    : null;

  if (!options.preserveLeadingBlocks) {
    if (src.firstElementChild?.tagName === "H1") src.firstElementChild.remove();
    const firstP = src.querySelector("p");
    if (firstP) {
      let b: Element = firstP;
      while (b.parentElement && b.parentElement !== src) {
        while (b.previousSibling) b.previousSibling.remove();
        b = b.parentElement;
      }
      while (b.previousSibling) b.previousSibling.remove();
    }
  }

  let nodeLimit = maxNodes;
  let nodeCount = 0;
  let truncated = false;
  let metadataOmitted = false;
  let inMetadata = false;
  let sameOrigin = true;
  try {
    sameOrigin = new URL(baseUrl).origin === new URL(catalogBaseUrl).origin;
  } catch {
    sameOrigin = false;
  }

  const MAX_PREVIEW_DOM_DEPTH = 128;

  const walkChildren = (from: Node, into: Node, depth: number): void => {
    for (let c = from.firstChild; c; c = c.nextSibling) {
      if (nodeCount >= nodeLimit) {
        truncated = true;
        break;
      }
      appendSanitized(c, into, depth);
    }
  };

  const appendSanitized = (node: Node, into: Node, depth: number): void => {
    if (nodeCount >= nodeLimit || depth > MAX_PREVIEW_DOM_DEPTH) {
      truncated = true;
      return;
    }
    if (node.nodeType === 3) {
      const t = node.textContent ?? "";
      if (!t) return;
      nodeCount += 1;
      into.appendChild(doc.createTextNode(t));
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.tagName.toUpperCase();
    if (BLOCKED_TAGS.has(tag)) return;

    if (tag === "A") {
      const id = el.getAttribute("data-note-id");
      const href = el.getAttribute("href");
      const entry = id ? lookupCatalog(options.catalog, id) : undefined;
      if (entry && href && sameOrigin) {
        const fp = normPath(href, baseUrl);
        if (fp && fp === normPath(entry.url, catalogBaseUrl)) {
          nodeCount += 1;
          const a = doc.createElement("a");
          a.className = "website-link";
          a.setAttribute("data-note-id", entry.id);
          a.setAttribute("href", entry.url);
          if (el.getAttribute("data-autolink") === "true") {
            a.setAttribute("data-autolink", "true");
          }
          walkChildren(el, a, depth + 1);
          into.appendChild(a);
          return;
        }
      }
      walkChildren(el, into, depth + 1);
      return;
    }

    if (!ALLOWED_TAGS.has(tag)) {
      walkChildren(el, into, depth + 1);
      return;
    }

    nodeCount += 1;
    const out = doc.createElement(tag.toLowerCase());
    if (tag === "CODE") {
      const cls = Array.from(el.classList).filter((c) => CODE_LANG_RE.test(c));
      if (cls.length) out.className = cls.join(" ");
    } else if (tag === "DT" && inMetadata) {
      const kind = el.getAttribute("data-property-kind");
      if (kind === "aliases" || kind === "list" || kind === "text") {
        out.setAttribute("data-property-kind", kind);
      }
    } else if (tag === "TH") {
      const sc = el.getAttribute("scope");
      if (sc && TH_SCOPES.has(sc)) out.setAttribute("scope", sc);
    }
    if (tag === "TH" || tag === "TD") {
      for (const attr of ["colspan", "rowspan"] as const) {
        const n = Number(el.getAttribute(attr));
        if (Number.isSafeInteger(n) && n >= 1 && n <= 100) {
          out.setAttribute(attr, String(n));
        }
      }
    }
    walkChildren(el, out, depth + 1);
    into.appendChild(out);
  };

  const fragment = doc.createDocumentFragment();
  if (
    metadata?.tagName === "DL" &&
    !metadata.contains(src) &&
    !src.contains(metadata) &&
    !metadata.closest(BLOCKED_SELECTOR)
  ) {
    // Keep complete properties together and reserve most of the preview for the note.
    nodeLimit = Math.floor(maxNodes / 3);
    inMetadata = true;
    appendSanitized(metadata, fragment, 0);
    inMetadata = false;
    if (truncated) {
      fragment.replaceChildren();
      nodeCount = 0;
      truncated = false;
      metadataOmitted = true;
    } else {
      fragment.firstElementChild?.setAttribute("data-preview-metadata", "");
    }
    nodeLimit = maxNodes;
  }
  walkChildren(src, fragment, 0);
  return { fragment, nodeCount, truncated, metadataOmitted };
}

export async function readBoundedHtmlResponse(
  response: Response,
  options: { maxBytes?: number; baseUrl?: string; signal?: AbortSignal } = {},
): Promise<string> {
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const max = options.maxBytes ?? DEFAULT_PREVIEW_MAX_RESPONSE_BYTES;
  if (
    options.baseUrl &&
    response.url &&
    new URL(response.url, options.baseUrl).origin !==
      new URL(options.baseUrl).origin
  ) {
    throw new Error("Cross-origin redirect");
  }
  const cl = response.headers?.get("content-length");
  if (cl && Number(cl) > max)
    throw new RangeError("Response exceeds byte budget");

  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const dec = new TextDecoder();
    const parts: string[] = [];
    let total = 0;
    try {
      while (true) {
        options.signal?.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > max) {
            await reader.cancel();
            throw new RangeError("Response exceeds byte budget");
          }
          parts.push(dec.decode(value, { stream: true }));
        }
      }
      parts.push(dec.decode());
      return parts.join("");
    } finally {
      reader.releaseLock();
    }
  }
  const buf = await response.arrayBuffer();
  if (buf.byteLength > max)
    throw new RangeError("Response exceeds byte budget");
  return new TextDecoder().decode(buf);
}

export function bindWheelBoundaryContainment(el: HTMLElement): Destroyable {
  const bag = createDisposeBag();
  bag.listen(
    el,
    "wheel",
    (ev: WheelEvent) => {
      if (!ev.deltaY) return;
      const unit =
        ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? el.clientHeight : 1;
      const max = Math.max(0, el.scrollHeight - el.clientHeight);
      if (
        max <= 0 ||
        (ev.deltaY < 0 && el.scrollTop <= 0) ||
        (ev.deltaY > 0 && el.scrollTop >= max)
      ) {
        return;
      }
      ev.stopPropagation();
      ev.preventDefault();
      el.scrollTop = Math.min(
        max,
        Math.max(0, el.scrollTop + ev.deltaY * unit),
      );
    },
    { passive: false },
  );
  return bag;
}

export interface PreviewCardMountContext {
  readonly entry: PreviewCatalogEntry;
  readonly depth: number;
  readonly anchor: HTMLElement;
}

export interface MountedPreviewCard {
  readonly surface: HTMLElement;
  readonly scrollBody?: HTMLElement | null;
  setBodyFragment(fragment: DocumentFragment, truncated: boolean): void;
  setBodyError(): void;
  focusFirstControl?(): void;
  destroy?(): void;
}

export interface HoverPreviewControllerOptions {
  root?: Document | ShadowRoot | HTMLElement;
  baseUrl?: string;
  anchorSelector?: string;
  contentSelector?: string;
  metadataSelector?: string;
  loadCatalog: (signal: AbortSignal) => Promise<PreviewCatalog>;
  fetchHtml?: (url: string, signal: AbortSignal) => Promise<Response>;
  mountCard: (context: PreviewCardMountContext) => MountedPreviewCard;
  hoverDelayMs?: number;
  hideGraceMs?: number;
  maxStackDepth?: number;
  maxResponseBytes?: number;
  maxPreviewNodes?: number;
  cacheMaxEntries?: number;
  cacheMaxTotalNodes?: number;
}

export interface HoverPreviewController extends Destroyable {
  readonly depth: number;
  openForAnchor(
    anchor: HTMLElement,
    options?: { expandBody?: boolean; focusInside?: boolean },
  ): Promise<void>;
  closeFromDepth(depth?: number): void;
  clearCache(): void;
}

interface StackItem {
  depth: number;
  anchor: HTMLElement;
  card: MountedPreviewCard;
  bag: DisposeBag;
  layer: LayerHandle;
  pos: PositionTracker;
  abort: AbortController | null;
  expanded: boolean;
}

export function createHoverPreviewController(
  options: HoverPreviewControllerOptions,
): HoverPreviewController {
  const root = options.root ?? document;
  const doc = root instanceof Document ? root : getOwnerDocument(root);
  const rootScope = root.getRootNode();
  const eventRoot: Document | ShadowRoot = isShadowRoot(rootScope)
    ? rootScope
    : doc;
  const win = getOwnerWindow(
    root instanceof Document ? root.documentElement : root,
  );
  const sel =
    options.anchorSelector ?? "[data-wikilink], .website-link[data-note-id]";
  const hoverMs = Math.max(0, options.hoverDelayMs ?? 300);
  const hideMs = Math.max(0, options.hideGraceMs ?? 100);
  const maxDepth = Math.max(
    1,
    options.maxStackDepth ?? DEFAULT_PREVIEW_MAX_STACK_DEPTH,
  );
  const maxBytes =
    options.maxResponseBytes ?? DEFAULT_PREVIEW_MAX_RESPONSE_BYTES;
  const maxNodes = options.maxPreviewNodes ?? DEFAULT_PREVIEW_MAX_NODES;
  const maxEntries = Math.max(
    0,
    options.cacheMaxEntries ?? DEFAULT_PREVIEW_CACHE_MAX_ENTRIES,
  );
  const maxTotalNodes = Math.max(
    0,
    options.cacheMaxTotalNodes ?? DEFAULT_PREVIEW_CACHE_MAX_TOTAL_NODES,
  );

  const bag = createDisposeBag();
  const lifeAbort = new AbortController();
  bag.add(() => lifeAbort.abort());

  let catPromise: Promise<PreviewCatalog> | null = null;
  const cache = new Map<string, SanitizedPreviewResult>();
  let cachedNodes = 0;
  const stack: StackItem[] = [];
  let pendingAnchor: HTMLElement | null = null;
  let showTimer: ReturnType<typeof setTimeout> | null = null;
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let gen = 0;

  const getCat = () =>
    (catPromise ??= options.loadCatalog(lifeAbort.signal).catch((e) => {
      catPromise = null;
      throw e;
    }));

  const clearShow = () => {
    if (showTimer !== null) {
      clearTimeout(showTimer);
      showTimer = null;
    }
    pendingAnchor = null;
  };
  const clearHide = () => {
    if (hideTimer !== null) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
  };
  const depthOf = (n: Node | null, surfaceOnly = false): number => {
    if (!n) return -1;
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      const it = stack[i]!;
      if (
        it.card.surface.contains(n) ||
        (!surfaceOnly && it.anchor.contains(n))
      ) {
        return i;
      }
    }
    return -1;
  };

  const closeFromDepth = (d = 0) => {
    if (d <= 0) {
      clearShow();
      clearHide();
    }
    gen += 1;
    while (stack.length > d) {
      const p = stack.pop()!;
      p.abort?.abort();
      p.bag.destroy();
      p.card.destroy?.();
    }
  };

  const activeDepth = (): number => {
    let best = depthOf(getActiveElementInScope(root));
    for (let i = stack.length - 1; i > best; i -= 1) {
      const surface = stack[i]!.card.surface;
      if (surface.getRootNode() !== rootScope) {
        best = Math.max(best, depthOf(getActiveElementInScope(surface)));
      }
    }
    return best;
  };

  const scheduleHide = (rel: EventTarget | null) => {
    const keep = rel instanceof Node ? depthOf(rel) : -1;
    if (keep === stack.length - 1) return;
    clearHide();
    hideTimer = setTimeout(() => {
      hideTimer = null;
      closeFromDepth(Math.max(keep, activeDepth()) + 1);
    }, hideMs);
  };

  const expandBody = async (
    item: StackItem,
    entry: PreviewCatalogEntry,
    cat: PreviewCatalog,
    focusIn: boolean,
  ) => {
    if (item.expanded) {
      if (focusIn) item.card.focusFirstControl?.();
      return;
    }
    item.expanded = true;
    item.abort?.abort();
    const ac = new AbortController();
    item.abort = ac;
    try {
      let hit = cache.get(entry.url);
      let isSharedCacheEntry = false;
      if (hit) {
        cache.delete(entry.url);
        cache.set(entry.url, hit);
        isSharedCacheEntry = true;
      } else {
        const candidateBase = options.baseUrl ?? doc.baseURI;
        const hostBaseUrl =
          candidateBase && /^https?:\/\//i.test(candidateBase)
            ? candidateBase
            : (win.location?.href ?? "https://localhost/");
        const hostOrigin = new URL(hostBaseUrl).origin;
        const requestedUrl = new URL(entry.url, hostBaseUrl);
        if (requestedUrl.origin !== hostOrigin) {
          throw new Error("Cross-origin preview URL");
        }
        const res = await (options.fetchHtml
          ? options.fetchHtml(entry.url, ac.signal)
          : win.fetch(entry.url, {
              credentials: "same-origin",
              headers: { Accept: "text/html" },
              signal: ac.signal,
            }));
        const html = await readBoundedHtmlResponse(res, {
          maxBytes,
          baseUrl: hostBaseUrl,
          signal: ac.signal,
        });
        ac.signal.throwIfAborted();
        const verifiedDocUrl = new URL(
          res.url || requestedUrl.href,
          hostBaseUrl,
        );
        if (verifiedDocUrl.origin !== hostOrigin) {
          throw new Error("Cross-origin redirect");
        }
        hit = sanitizePreviewFragment(html, {
          doc,
          catalog: cat,
          baseUrl: verifiedDocUrl.href,
          catalogBaseUrl: hostBaseUrl,
          maxNodes,
          ...(options.contentSelector !== undefined
            ? { contentSelector: options.contentSelector }
            : {}),
          ...(options.metadataSelector !== undefined
            ? { metadataSelector: options.metadataSelector }
            : {}),
        });
        if (
          maxEntries > 0 &&
          maxTotalNodes > 0 &&
          hit.nodeCount <= maxTotalNodes
        ) {
          while (
            cache.size >= maxEntries ||
            cachedNodes + hit.nodeCount > maxTotalNodes
          ) {
            const k = cache.keys().next().value;
            if (k === undefined) break;
            cachedNodes -= cache.get(k)?.nodeCount ?? 0;
            cache.delete(k);
          }
          cache.set(entry.url, hit);
          cachedNodes += hit.nodeCount;
          isSharedCacheEntry = true;
        }
      }
      if (ac.signal.aborted || stack[item.depth] !== item) return;
      const fragmentToMount = isSharedCacheEntry
        ? (hit.fragment.cloneNode(true) as DocumentFragment)
        : hit.fragment;
      item.card.setBodyFragment(fragmentToMount, hit.truncated);
      item.pos.updateNow();
      if (focusIn) item.card.focusFirstControl?.();
    } catch {
      if (!ac.signal.aborted && stack[item.depth] === item)
        item.card.setBodyError();
    }
  };

  const openForAnchor = async (
    anchor: HTMLElement,
    opts: { expandBody?: boolean; focusInside?: boolean } = {},
  ) => {
    const expand = opts.expandBody ?? true;
    const focusIn = opts.focusInside ?? false;
    clearShow();
    clearHide();
    const id = anchor.dataset["noteId"] ?? anchor.dataset["wikilink"] ?? "";
    if (!id || bag.isDestroyed) return;

    const targetDepth = depthOf(anchor, true) + 1;
    if (targetDepth >= maxDepth) return;

    const existing = stack[targetDepth];
    if (existing?.anchor === anchor) {
      closeFromDepth(targetDepth + 1);
      if (expand && !existing.expanded) {
        const cat = await getCat();
        const entry = lookupCatalog(cat, id);
        if (entry && stack[targetDepth] === existing) {
          await expandBody(existing, entry, cat, focusIn);
        }
      } else if (focusIn) {
        existing.card.focusFirstControl?.();
      }
      return;
    }

    closeFromDepth(targetDepth);
    const curGen = ++gen;
    let cat: PreviewCatalog;
    try {
      cat = await getCat();
    } catch {
      return;
    }
    if (bag.isDestroyed || curGen !== gen) return;
    const entry = lookupCatalog(cat, id);
    if (!entry) return;

    const card = options.mountCard({ entry, depth: targetDepth, anchor });
    const itemBag = createDisposeBag();
    itemBag.add(syncPortalTheme(anchor, card.surface));
    if (card.scrollBody)
      itemBag.add(bindWheelBoundaryContainment(card.scrollBody));

    const pos = trackPosition({
      anchor,
      floating: card.surface,
      side: "bottom",
      align: "start",
      sideOffset: 10,
      collisionPadding: 12,
      observeMutations: false,
    });
    itemBag.add(pos);

    const layer = registerLayer({
      surface: card.surface,
      anchors: [anchor],
      modal: false,
      parent: targetDepth > 0 ? (stack[targetDepth - 1]?.layer ?? null) : null,
      onDismiss: (r) => {
        const active = getActiveElementInScope(card.surface);
        const restore =
          r === "escape" && active !== null && card.surface.contains(active);
        if (restore && anchor.isConnected)
          anchor.focus({ preventScroll: true });
        closeFromDepth(targetDepth);
      },
    });
    itemBag.add(layer);

    itemBag.add(
      bindFlowFocus({
        container: card.surface,
        anchor,
        onFlowExit: () => closeFromDepth(targetDepth),
      }),
    );

    itemBag.listen(card.surface, "pointerenter", clearHide);
    itemBag.listen(card.surface, "pointerleave", (e: PointerEvent) =>
      scheduleHide(e.relatedTarget),
    );
    itemBag.listen(card.surface, "focusin", clearHide);
    itemBag.listen(card.surface, "focusout", (e: FocusEvent) =>
      scheduleHide(e.relatedTarget),
    );

    const item: StackItem = {
      depth: targetDepth,
      anchor,
      card,
      bag: itemBag,
      layer,
      pos,
      abort: null,
      expanded: false,
    };
    stack.push(item);
    if (expand) await expandBody(item, entry, cat, focusIn);
  };

  const eventTarget = (e: Event): EventTarget | null =>
    e.composedPath()[0] ?? e.target;

  const anchorOf = (t: EventTarget | null) => {
    if (!t || (t as Node).nodeType !== 1) return null;
    const candidate = (t as Element).closest<HTMLElement>(sel);
    if (!candidate) return null;
    if (depthOf(candidate, true) >= 0) return candidate;
    return root.contains(candidate) ? candidate : null;
  };

  const listenAnchorEvent = <K extends keyof DocumentEventMap>(
    type: K,
    handler: (event: DocumentEventMap[K]) => void,
  ) => {
    bag.listen(eventRoot, type, handler as EventListener);
    if (eventRoot !== doc) {
      bag.listen(doc, type, ((event: DocumentEventMap[K]) => {
        if (event.composedPath().includes(eventRoot)) return;
        handler(event);
      }) as EventListener);
    }
  };

  listenAnchorEvent("pointerover", (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    const a = anchorOf(eventTarget(e));
    if (!a) return;
    const nextD = depthOf(a, true) + 1;
    if (nextD >= maxDepth) return;
    if (stack[nextD]?.anchor === a || pendingAnchor === a) {
      clearHide();
      return;
    }
    clearShow();
    clearHide();
    pendingAnchor = a;
    showTimer = setTimeout(() => {
      showTimer = null;
      pendingAnchor = null;
      void openForAnchor(a);
    }, hoverMs);
  });

  listenAnchorEvent("pointerout", (e: PointerEvent) => {
    const a = anchorOf(eventTarget(e));
    if (
      !a ||
      (e.relatedTarget instanceof Node && a.contains(e.relatedTarget))
    ) {
      return;
    }
    if (pendingAnchor === a) clearShow();
    scheduleHide(e.relatedTarget);
  });

  listenAnchorEvent("focusin", (e: FocusEvent) => {
    const a = anchorOf(eventTarget(e));
    if (!a) return;
    a.setAttribute("aria-keyshortcuts", "Alt+ArrowDown");
    if (depthOf(a, true) === -1) {
      void openForAnchor(a, { expandBody: false });
    }
  });

  listenAnchorEvent("focusout", (e: FocusEvent) => {
    if (anchorOf(eventTarget(e))) scheduleHide(e.relatedTarget);
  });

  listenAnchorEvent("keydown", (e: KeyboardEvent) => {
    if (!isComposingKeyEvent(e) && e.altKey && e.key === "ArrowDown") {
      const a = anchorOf(eventTarget(e));
      if (a) {
        e.preventDefault();
        void openForAnchor(a, { expandBody: true, focusInside: true });
      }
    }
  });

  const destroy = () => {
    closeFromDepth(0);
    cache.clear();
    cachedNodes = 0;
    catPromise = null;
    bag.destroy();
  };

  bag.listen(win, "pagehide", (e: PageTransitionEvent) => {
    if (!e.persisted) destroy();
  });

  return {
    get depth() {
      return stack.length;
    },
    openForAnchor,
    closeFromDepth,
    clearCache() {
      cache.clear();
      cachedNodes = 0;
    },
    destroy,
  };
}
