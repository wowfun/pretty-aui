import { describe, expect, it, vi } from "vitest";
import {
  MAX_CELL_COMPARISONS,
  MAX_SIMULATION_TICKS,
  bindHeadingOutline,
  createForceGraphEngine,
  createHoverPreviewController,
  groupBacklinks,
  parseLocalGraphTemplate,
  parseWikilinkTarget,
  readBoundedHtmlResponse,
  sanitizePreviewFragment,
  scanWikilinks,
  validateGraphPayload,
  type MountedPreviewCard,
  type PreviewCatalogEntry,
} from "@pretty-aui/wikilink";

describe("@pretty-aui/wikilink OFM syntax scanner conformance", () => {
  it("matches JekyllObsidian::OfmScanner across wikilinks, embeds, blockquotes, lists, code, comments, escapes, raw HTML, tags, and block IDs", () => {
    const source = [
      "Opening [[Note One|First Note]] and [[Folder/Note Two#Section A]] plus [[Target#^blk-9]].",
      "Embed: ![[diagram.png|640x480]] and escaped \\![[not-an-embed]] and \\[[not-a-link]].",
      "Inline code `` `[[ignored-in-code]]` `` followed by [[After Code]].",
      "<!-- multi-line html comment [[ignored-html-comment]]",
      "still in comment --> [[After Html Comment]]",
      "%% multi-line ofm comment ![[ignored-ofm]]",
      "end ofm %% [[After Ofm Comment]] #topic/sub_1 and #123 and email@#not_a_tag?",
      "> ```md",
      "> [[ignored-in-quoted-fence]]",
      "[[Outside Broken Quote Fence]]",
      "- list item with [[In List Item]]",
      "  - nested item",
      "        [[ignored-indented-code-beyond-list-baseline]]",
      "    [[In Nested List Continuation]]",
      "<div><span>[[ignored-inside-raw-html]]</span></div> <br> [[After Void Tag]]",
      '<iframe src="https://example.test">[[ignored-in-iframe]]</iframe> [[After Iframe]]',
      "Paragraph with block anchor ^my-block_1   ",
    ].join("\n");

    const result = scanWikilinks(source);

    expect(result.wikilinks.map((w) => [w.target, w.display])).toEqual([
      ["Note One", "First Note"],
      ["Folder/Note Two#Section A", null],
      ["Target#^blk-9", null],
      ["After Code", null],
      ["After Html Comment", null],
      ["After Ofm Comment", null],
      ["Outside Broken Quote Fence", null],
      ["In List Item", null],
      ["In Nested List Continuation", null],
      ["After Void Tag", null],
      ["After Iframe", null],
    ]);

    expect(result.embeds.map((e) => [e.path, e.parameter])).toEqual([
      ["diagram.png", "640x480"],
    ]);

    expect(result.tags).toEqual(["topic/sub_1", "not_a_tag"]);
    expect(result.blockIds.map((b) => b.id)).toEqual(["my-block_1"]);

    expect(parseWikilinkTarget("Folder/Note Two#Section A")).toEqual({
      raw: "Folder/Note Two#Section A",
      path: "Folder/Note Two",
      subpathKind: "heading",
      subpath: "Section A",
    });
    expect(parseWikilinkTarget("Target#^blk-9")).toEqual({
      raw: "Target#^blk-9",
      path: "Target",
      subpathKind: "block",
      subpath: "blk-9",
    });

    // Mixed backtick run inside 1-backtick span MUST NOT close early on 2-backtick run
    const mixedBackticks = scanWikilinks(
      "`a ``[[ignored-inside-one-backtick]]` [[Extracted After Code]]",
    );
    expect(mixedBackticks.wikilinks.map((w) => w.target)).toEqual([
      "Extracted After Code",
    ]);

    // 32 KiB line of unmatched `[[` completes in O(N) without quadratic rescanning
    const bracketWall = "[".repeat(32_768);
    const t0 = performance.now();
    expect(scanWikilinks(bracketWall).wikilinks).toEqual([]);
    expect(performance.now() - t0).toBeLessThan(25);
  });
});

describe("@pretty-aui/wikilink preview sanitizer, stream limits & nested stack", () => {
  const catalog = new Map<string, PreviewCatalogEntry>([
    [
      "note-a",
      {
        id: "note-a",
        title: "Note A",
        url: "/subpath/notes/a/",
        preview: "Summary A",
      },
    ],
    [
      "note-b",
      {
        id: "note-b",
        title: "Note B",
        url: "/subpath/notes/b/",
        preview: "Summary B",
      },
    ],
    [
      "note-c",
      {
        id: "note-c",
        title: "Note C",
        url: "/subpath/notes/c/",
        preview: "Summary C",
      },
    ],
  ]);

  it("enforces exact element/attribute allowlist and reconstructs only catalog-verified nested anchors", () => {
    const html = `
      <html><body>
        <article class="note-content">
          <h1>Stripped Title</h1>
          <div class="meta-bar">Stripped pre-paragraph metadata</div>
          <p onclick="alert(1)">
            Hello <strong>world</strong>,
            <a class="custom" onclick="evil()" data-note-id="note-b" href="/subpath/notes/b/index.html">Valid Nested</a>,
            <a data-note-id="note-b" href="/subpath/notes/spoofed/">Spoofed Path</a>,
            <a href="https://external.example">External Link</a>!
          </p>
          <pre><code class="language-ts rogue-class">const x = 1;</code></pre>
          <table>
            <thead><tr><th scope="col" scope-evil="x" colspan="2">Header</th></tr></thead>
            <tbody><tr><td colspan="999" rowspan="2">Cell</td></tr></tbody>
          </table>
          <img src="x" onerror="alert(1)">
          <svg><script>alert(1)</script></svg>
          <math><mi>x</mi></math>
          <script>alert(2)</script>
          <form><input value="secret"><button>Click</button></form>
        </article>
      </body></html>
    `;

    const { fragment, truncated } = sanitizePreviewFragment(html, {
      catalog,
      baseUrl: "https://docs.example/subpath/notes/a/",
    });
    expect(truncated).toBe(false);

    const host = document.createElement("div");
    host.appendChild(fragment);

    expect(host.querySelector("h1")).toBeNull();
    expect(host.textContent).not.toContain("Stripped pre-paragraph metadata");
    expect(
      host.querySelector("img, svg, math, script, form, input, button"),
    ).toBeNull();

    const anchors = host.querySelectorAll("a");
    expect(anchors.length).toBe(1);
    const validAnchor = anchors[0]!;
    expect(validAnchor.className).toBe("website-link");
    expect(validAnchor.getAttribute("data-note-id")).toBe("note-b");
    expect(validAnchor.getAttribute("href")).toBe("/subpath/notes/b/");
    expect(validAnchor.getAttribute("onclick")).toBeNull();
    expect(host.textContent).toContain("Spoofed Path");
    expect(host.textContent).toContain("External Link");

    const code = host.querySelector("code")!;
    expect(code.className).toBe("language-ts");

    const th = host.querySelector("th")!;
    expect(th.getAttribute("scope")).toBe("col");
    expect(th.getAttribute("colspan")).toBe("2");
    expect(th.hasAttribute("scope-evil")).toBe(false);

    const td = host.querySelector("td")!;
    expect(td.hasAttribute("colspan")).toBe(false);
    expect(td.getAttribute("rowspan")).toBe("2");
  });

  it("rejects responses exceeding maxBytes and cross-origin redirects", async () => {
    const oversizedChunk = new Uint8Array(600_000);
    const stream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(oversizedChunk);
        ctrl.enqueue(oversizedChunk);
        ctrl.close();
      },
    });
    const bigRes = new Response(stream, { status: 200 });
    await expect(
      readBoundedHtmlResponse(bigRes, { maxBytes: 1_048_576 }),
    ).rejects.toThrow(/exceeds byte budget/);

    const redirected = {
      ok: true,
      status: 200,
      url: "https://attacker.example/note/",
      headers: new Headers(),
      arrayBuffer: async () => new ArrayBuffer(8),
    } as unknown as Response;
    await expect(
      readBoundedHtmlResponse(redirected, {
        baseUrl: "https://docs.example/subpath/",
      }),
    ).rejects.toThrow(/Cross-origin/);
  });

  it("supports nested previews up to maxStackDepth and clones cached fragments so LRU eviction never detaches open parent cards", async () => {
    const rootLink = document.createElement("a");
    rootLink.className = "website-link";
    rootLink.dataset["noteId"] = "note-a";
    rootLink.href = "/subpath/notes/a/";
    document.body.appendChild(rootLink);

    const mountedCards: HTMLElement[] = [];
    const controller = createHoverPreviewController({
      loadCatalog: async () => catalog,
      cacheMaxEntries: 1, // Force immediate LRU eviction on 2nd fetch!
      maxStackDepth: 2,
      fetchHtml: async (url) => {
        const nextId = url.includes("/a/") ? "note-b" : "note-c";
        const nextUrl = `/subpath/notes/${nextId.slice(-1)}/`;
        return new Response(
          `<div class="note-content"><p>Body for ${url} <a class="website-link" data-note-id="${nextId}" href="${nextUrl}">Nested</a></p></div>`,
          { status: 200 },
        );
      },
      mountCard: ({ entry }) => {
        const surface = document.createElement("aside");
        const body = document.createElement("div");
        body.textContent = entry.preview;
        surface.appendChild(body);
        document.body.appendChild(surface);
        mountedCards.push(surface);
        const card: MountedPreviewCard = {
          surface,
          scrollBody: body,
          setBodyFragment(frag) {
            body.replaceChildren(frag);
          },
          setBodyError() {
            body.dataset["error"] = "true";
          },
          focusFirstControl() {
            surface.querySelector<HTMLElement>("a")?.focus();
          },
          destroy() {
            surface.remove();
          },
        };
        return card;
      },
    });

    await controller.openForAnchor(rootLink, {
      expandBody: true,
      focusInside: true,
    });
    expect(controller.depth).toBe(1);
    const cardA = mountedCards[0]!;
    const nestedAnchorToB = cardA.querySelector<HTMLElement>(
      "a[data-note-id='note-b']",
    )!;
    expect(nestedAnchorToB).not.toBeNull();

    // Opening nested card B evicts A from the 1-slot LRU cache, but live card A's DOM must stay intact!
    await controller.openForAnchor(nestedAnchorToB, { expandBody: true });
    expect(controller.depth).toBe(2);
    expect(cardA.isConnected).toBe(true);
    expect(cardA.textContent).toContain("Body for /subpath/notes/a/");

    // Depth 3 exceeds maxStackDepth=2 and is ignored cleanly
    const cardB = mountedCards[1]!;
    const nestedAnchorToC = cardB.querySelector<HTMLElement>(
      "a[data-note-id='note-c']",
    )!;
    await controller.openForAnchor(nestedAnchorToC, { expandBody: true });
    expect(controller.depth).toBe(2);

    controller.destroy();
    expect(controller.depth).toBe(0);
    rootLink.remove();
  });

  it("isolates scoped hover-preview controllers on the same document and resolves relative links against fetched note URLs", async () => {
    const colA = document.createElement("section");
    const colB = document.createElement("section");
    const linkA = document.createElement("a");
    linkA.className = "website-link";
    linkA.dataset["noteId"] = "note-a";
    linkA.href = "/subpath/notes/a/";
    colA.appendChild(linkA);

    const linkB = document.createElement("a");
    linkB.className = "website-link";
    linkB.dataset["noteId"] = "note-b";
    linkB.href = "/subpath/notes/b/";
    colB.appendChild(linkB);
    document.body.append(colA, colB);

    const relCatalog = new Map<string, PreviewCatalogEntry>([
      ...catalog,
      [
        "sibling",
        {
          id: "sibling",
          title: "Sibling",
          url: "/subpath/notes/b/sibling.html",
          preview: "Sibling summary",
        },
      ],
    ]);

    const makeScoped = (root: HTMLElement) =>
      createHoverPreviewController({
        root,
        hoverDelayMs: 0,
        baseUrl: "https://docs.example/subpath/index.html",
        loadCatalog: async () => relCatalog,
        fetchHtml: async (url) => {
          const res = new Response(
            '<article class="note-content"><p>Fetched <a data-note-id="sibling" href="sibling.html">Sibling Link</a></p></article>',
            { status: 200 },
          );
          Object.defineProperty(res, "url", { value: url });
          return res;
        },
        mountCard: ({ entry }) => {
          const surface = document.createElement("aside");
          const body = document.createElement("div");
          body.textContent = entry.preview;
          surface.appendChild(body);
          document.body.appendChild(surface);
          return {
            surface,
            scrollBody: body,
            setBodyFragment: (f) => body.replaceChildren(f),
            setBodyError: () => undefined,
            focusFirstControl: () => undefined,
            destroy: () => surface.remove(),
          };
        },
      });

    const ctrlA = makeScoped(colA);
    const ctrlB = makeScoped(colB);

    // Focusing linkB in colB MUST ONLY trigger ctrlB (ctrlA.depth stays 0)
    linkB.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    await vi.waitFor(() => expect(ctrlB.depth).toBe(1));
    expect(ctrlA.depth).toBe(0);

    // Expand body on linkB and verify relative `sibling.html` resolved against `/subpath/notes/b/` (NOT `/subpath/index.html`)
    await ctrlB.openForAnchor(linkB, { expandBody: true });
    const preservedRelative = document.body.querySelector(
      "aside a[data-note-id='sibling']",
    );
    expect(preservedRelative?.getAttribute("href")).toBe(
      "/subpath/notes/b/sibling.html",
    );

    ctrlA.destroy();
    ctrlB.destroy();
    colA.remove();
    colB.remove();
  });
});

describe("@pretty-aui/wikilink force graph solver, outline & backlinks", () => {
  it("caps spatial-cell pairwise comparisons on a 250-node single-cell crowd and halts at MAX_SIMULATION_TICKS", () => {
    const nodes = Array.from({ length: 250 }, (_, i) => ({
      id: `n-${i}`,
      title: `Node ${i}`,
      url: `/notes/${i}/`,
    }));
    const edges = Array.from({ length: 249 }, (_, i) => ({
      source: `n-${i}`,
      target: `n-${i + 1}`,
      kind: "link" as const,
      count: 1,
    }));

    const validated = validateGraphPayload(
      { currentId: "n-0", nodes, edges },
      "global",
    );
    expect(validated.status).toBe("ready");
    if (validated.status !== "ready") return;

    const engine = createForceGraphEngine({
      nodes: validated.nodes,
      edges: validated.edges,
      currentId: "n-0",
      mode: "global",
      width: 640,
      height: 480,
    });

    // Force all 250 nodes into the exact same coordinates (single spatial bucket worst case!)
    engine.x.fill(320);
    engine.y.fill(240);

    expect(MAX_CELL_COMPARISONS).toBe(24);
    const t0 = performance.now();
    const active = engine.step();
    expect(active).toBe(true);

    let steps = 1;
    while (engine.step()) {
      steps += 1;
    }
    expect(performance.now() - t0).toBeLessThan(200);
    expect(engine.tickCount).toBeLessThanOrEqual(MAX_SIMULATION_TICKS);
    expect(steps).toBeLessThanOrEqual(MAX_SIMULATION_TICKS);

    // Compact mode passes unmodified wheel events through to page scroll
    const compactEngine = createForceGraphEngine({
      nodes: validated.nodes.slice(0, 4),
      edges: [],
      mode: "compact",
      width: 220,
      height: 210,
      reducedMotion: true,
    });
    expect(
      compactEngine.shouldConsumeWheel({ ctrlKey: false, metaKey: false }),
    ).toBe(false);
    expect(
      compactEngine.shouldConsumeWheel({ ctrlKey: true, metaKey: false }),
    ).toBe(true);
    expect(engine.shouldConsumeWheel({ ctrlKey: false, metaKey: false })).toBe(
      true,
    );
  });

  it("surfaces truncated summary counts cleanly when nodes and edges are omitted", () => {
    const truncated = validateGraphPayload(
      {
        truncated: true,
        total_nodes: 912,
        total_edges: 3410,
        nodes: [],
        edges: [],
      },
      "global",
    );
    expect(truncated).toEqual({
      status: "truncated",
      totalNodes: 912,
      totalEdges: 3410,
    });

    // parseLocalGraphTemplate honours producer attributes without serializing innerHTML
    const tpl = document.createElement("template");
    tpl.dataset["truncated"] = "true";
    tpl.dataset["totalNodes"] = "512";
    tpl.dataset["totalEdges"] = "1800";
    expect(parseLocalGraphTemplate(tpl, "n-0")).toEqual({
      status: "truncated",
      totalNodes: 512,
      totalEdges: 1800,
    });
  });

  it("tracks active outline headings and groups backlinks deterministically", () => {
    const h2a = document.createElement("h2");
    h2a.id = "intro";
    const h2b = document.createElement("h2");
    h2b.id = "architecture";
    const nav = document.createElement("nav");
    nav.dataset["outline"] = "";
    const linkA = document.createElement("a");
    linkA.href = "#intro";
    const linkB = document.createElement("a");
    linkB.href = "#architecture";
    nav.append(linkA, linkB);
    document.body.append(h2a, h2b, nav);

    let ioCallback: IntersectionObserverCallback | null = null;
    const origIO = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = class {
      constructor(cb: IntersectionObserverCallback) {
        ioCallback = cb;
      }
      observe() {}
      disconnect() {}
      unobserve() {}
      takeRecords() {
        return [];
      }
      root = null;
      rootMargin = "";
      thresholds = [0];
    } as unknown as typeof IntersectionObserver;

    try {
      const activeChanges: string[] = [];
      const outline = bindHeadingOutline({
        root: document,
        onActiveChange: (id) => activeChanges.push(id),
      });
      expect(outline.activeId).toBe("intro");
      expect(linkA.getAttribute("aria-current")).toBe("location");

      (ioCallback as IntersectionObserverCallback | null)?.(
        [
          {
            isIntersecting: true,
            target: h2b,
            boundingClientRect: { top: 40 } as DOMRectReadOnly,
          } as unknown as IntersectionObserverEntry,
        ],
        {} as IntersectionObserver,
      );
      expect(outline.activeId).toBe("architecture");
      expect(linkA.getAttribute("aria-current")).toBeNull();
      expect(linkB.getAttribute("aria-current")).toBe("location");
      outline.destroy();
    } finally {
      globalThis.IntersectionObserver = origIO;
      h2a.remove();
      h2b.remove();
      nav.remove();
    }

    const grouped = groupBacklinks(
      [
        {
          sourceId: "b",
          sourceTitle: "Beta",
          sourceUrl: "/b",
          kind: "link",
          count: 1,
        },
        {
          sourceId: "a",
          sourceTitle: "Alpha",
          sourceUrl: "/a",
          kind: "link",
          count: 3,
        },
        {
          sourceId: "e",
          sourceTitle: "Embed Doc",
          sourceUrl: "/e",
          kind: "embed",
        },
      ],
      { query: "" },
    );
    expect(grouped.totalCount).toBe(3);
    expect(grouped.linked.map((x) => x.sourceId)).toEqual(["a", "b"]);
    expect(grouped.embeds.map((x) => x.sourceId)).toEqual(["e"]);
  });
});
