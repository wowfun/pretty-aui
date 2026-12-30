import { describe, expect, it, vi } from "vitest";
import {
  GRAPH_HIT_PADDING_PX,
  MAX_CELL_COMPARISONS,
  MAX_SIMULATION_TICKS,
  bindHeadingOutline,
  computeGraphNodeRadius,
  computeGraphScreenRadius,
  createForceGraphEngine,
  createHoverPreviewController,
  groupBacklinks,
  observeGraphActivity,
  parseLocalGraphTemplate,
  parseWikilinkTarget,
  readBoundedHtmlResponse,
  sanitizePreviewFragment,
  scanWikilinks,
  validateGraphPayload,
  type MountedPreviewCard,
  type PreviewCatalogEntry,
} from "@pretty-aui/wikilink";
import { mountHoverPreviews } from "../../packages/cli/registry/targets/web-dom/ui/hover-preview.js";
import { mountRelationshipGraph } from "../../packages/cli/registry/targets/web-dom/ui/relationship-graph.js";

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

  it("retains only known property kinds on terms in preview metadata", () => {
    const { fragment } = sanitizePreviewFragment(
      '<dl><dt data-property-kind="list" onclick="bad()">links</dt><dd data-property-kind="list">[]</dd><dt data-property-kind="other">name</dt><dd>A</dd></dl><article class="note-content"><dl><dt data-property-kind="text">B</dt></dl></article>',
      { metadataSelector: "dl", preserveLeadingBlocks: true },
    );
    expect(fragment.querySelectorAll("[data-property-kind]")).toHaveLength(1);
    expect(fragment.querySelector("dt")?.outerHTML).toBe(
      '<dt data-property-kind="list">links</dt>',
    );
  });

  it("opts into published metadata under the same sanitizer and body budget", () => {
    const html = `<dl onclick="bad()"><dt>alias</dt><dd><img src="x"><a href="javascript:bad()">A</a></dd></dl><article class="note-content"><h1>T</h1><p>Body</p></article>`;
    const options = { metadataSelector: "dl" };
    expect(sanitizePreviewFragment(html).fragment.textContent).toBe("Body");
    const { fragment, nodeCount, metadataOmitted } = sanitizePreviewFragment(
      html,
      options,
    );
    expect(metadataOmitted).toBe(false);
    expect(fragment.firstElementChild?.outerHTML).toBe(
      '<dl data-preview-metadata=""><dt>alias</dt><dd>A</dd></dl>',
    );
    expect(fragment.textContent).toBe("aliasABody");
    expect(nodeCount).toBe(7);
    const limited = sanitizePreviewFragment(html, { ...options, maxNodes: 5 });
    expect(limited.metadataOmitted).toBe(true);
    expect(limited.truncated).toBe(false);
    expect(limited.fragment.textContent).toBe("Body");
    expect(limited.nodeCount).toBe(2);
    expect(limited.fragment.querySelector("dl")).toBeNull();
    const bodyTruncated = sanitizePreviewFragment(html, {
      ...options,
      maxNodes: 1,
    });
    expect(bodyTruncated.metadataOmitted).toBe(true);
    expect(bodyTruncated.truncated).toBe(true);
    const exact = sanitizePreviewFragment(html, { ...options, maxNodes: 15 });
    expect(exact.fragment.textContent).toBe("aliasABody");
    expect(exact.metadataOmitted).toBe(false);
    expect(exact.truncated).toBe(false);
    const invalid = sanitizePreviewFragment(html, { metadataSelector: "dt" });
    expect(invalid.fragment.textContent).toBe("Body");
  });

  it("enforces exact element/attribute allowlist and reconstructs only catalog-verified nested anchors", () => {
    const html = `
      <html><body>
        <article class="note-content">
          <h1>Stripped Title</h1>
          <div class="meta-bar">Stripped pre-paragraph metadata</div>
          <p onclick="alert(1)">
            Hello <strong>world</strong>,
            <a class="custom" onclick="evil()" data-note-id="note-b" data-autolink="true" href="/subpath/notes/b/index.html">Valid Nested</a>,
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
    expect(validAnchor.getAttribute("data-autolink")).toBe("true");
    expect(validAnchor.getAttribute("href")).toBe("/subpath/notes/b/");
    expect(validAnchor.getAttribute("onclick")).toBeNull();
    expect(host.textContent).toContain("Spoofed Path");
    expect(host.textContent).toContain("External Link");

    const preservedLeading = sanitizePreviewFragment(
      "<div data-note-content><h2>Overview</h2><ul><li>Lead bullet</li></ul><p>Body</p></div>",
      {
        catalog,
        baseUrl: "https://docs.example/subpath/notes/a/",
        preserveLeadingBlocks: true,
      },
    );
    const fullHost = document.createElement("div");
    fullHost.appendChild(preservedLeading.fragment);
    expect(fullHost.querySelector("h2")?.textContent).toBe("Overview");
    expect(fullHost.querySelector("li")?.textContent).toBe("Lead bullet");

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

  it.each([
    [1, 2],
    [4, 1],
  ])(
    "renders truncated previews with cache budget %i",
    async (budget, fetches) => {
      const anchor = document.createElement("a");
      anchor.dataset["noteId"] = "note-a";
      document.body.append(anchor);
      const fetchHtml = vi.fn(
        async () =>
          new Response(
            '<div class="note-content"><p>First</p><p>Second</p></div>',
          ),
      );
      const setBodyFragment = vi.fn();
      const controller = createHoverPreviewController({
        loadCatalog: async () => catalog,
        fetchHtml,
        maxPreviewNodes: 2,
        cacheMaxTotalNodes: budget,
        mountCard: () => ({
          surface: document.createElement("aside"),
          setBodyFragment,
          setBodyError: vi.fn(),
        }),
      });
      try {
        for (let i = 0; i < 2; i++) {
          await controller.openForAnchor(anchor);
          expect(setBodyFragment).toHaveBeenLastCalledWith(
            expect.any(DocumentFragment),
            true,
          );
          controller.closeFromDepth(0);
        }
        expect(fetchHtml).toHaveBeenCalledTimes(fetches);
      } finally {
        controller.destroy();
        anchor.remove();
      }
    },
  );

  it("wires mountHoverPreviews onNavigate(url, noteId, event) cleanly without recursive title self-previews", async () => {
    const anchor = document.createElement("a");
    anchor.dataset["noteId"] = "note-a";
    anchor.href = "/subpath/notes/a/";
    document.body.append(anchor);

    const onNavigate = vi.fn();
    const controller = mountHoverPreviews({
      anchorSelector: "a[data-note-id]",
      loadCatalog: async () => catalog,
      fetchHtml: async () =>
        new Response(
          '<div class="note-content"><p>See <a class="website-link" data-note-id="note-b" href="/subpath/notes/b/">B</a></p></div>',
        ),
      onNavigate,
    });
    try {
      await controller.openForAnchor(anchor);
      const card = document.querySelector<HTMLElement>("[data-note-preview]")!;
      expect(card).not.toBeNull();

      // F-10: titleLink uses data-preview-nav-id, NOT data-note-id, so custom a[data-note-id] selectors cannot recurse!
      const titleLink = card.querySelector<HTMLAnchorElement>(
        ".aui-hover-preview__title-link",
      )!;
      expect(titleLink.dataset["noteId"]).toBeUndefined();
      expect(titleLink.dataset["previewNavId"]).toBe("note-a");

      // Modifier click passes through natively without calling onNavigate
      titleLink.dispatchEvent(
        new MouseEvent("click", {
          button: 0,
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(onNavigate).not.toHaveBeenCalled();

      // Plain primary click calls onNavigate(url, noteId, event) matching relationship-graph and closes stack
      const clickEv = new MouseEvent("click", {
        button: 0,
        bubbles: true,
        cancelable: true,
      });
      titleLink.dispatchEvent(clickEv);
      expect(clickEv.defaultPrevented).toBe(true);
      expect(onNavigate).toHaveBeenCalledWith(
        "/subpath/notes/a/",
        "note-a",
        clickEv,
      );
      expect(document.querySelector("[data-note-preview]")).toBeNull();
    } finally {
      controller.destroy();
      anchor.remove();
    }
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

    cardB.tabIndex = -1;
    cardB.focus();
    cardB.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(controller.depth).toBe(1);
    expect(document.activeElement).toBe(nestedAnchorToB);
    nestedAnchorToB.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await Promise.resolve();
    expect(controller.depth).toBe(0);
    expect(document.activeElement).toBe(rootLink);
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
    colB.dataset["auiTheme"] = "light";
    await ctrlB.openForAnchor(linkB, { expandBody: true });
    const cardAside = document.body.querySelector("aside");
    expect(cardAside?.getAttribute("data-aui-resolved-theme")).toBe("light");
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

  it("retains keyboard focus across hide timers and restores focus on Escape inside an open ShadowRoot", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const shadow = host.attachShadow({ mode: "open" });
    const anchor = shadow.appendChild(document.createElement("a"));
    anchor.className = "website-link";
    anchor.dataset["noteId"] = "note-a";
    anchor.href = "/subpath/notes/a/";

    const controller = mountHoverPreviews({
      root: shadow,
      hideGraceMs: 10,
      loadCatalog: async () => catalog,
      fetchHtml: async () =>
        new Response(
          '<div class="note-content"><p>Shadow body <a class="website-link" data-note-id="note-b" href="/subpath/notes/b/">Nested B</a></p></div>',
        ),
    });

    try {
      anchor.focus();
      anchor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          altKey: true,
          bubbles: true,
          composed: true,
        }),
      );
      await vi.waitFor(() => expect(controller.depth).toBe(1));
      const card = shadow.querySelector<HTMLElement>("[data-note-preview]")!;
      expect(card).not.toBeNull();
      const titleLink = card.querySelector<HTMLAnchorElement>(
        ".aui-hover-preview__title-link",
      )!;
      await vi.waitFor(() => expect(shadow.activeElement).toBe(titleLink));

      // Even after pointer leaves and hideGraceMs elapses, shadow focus inside the card must keep it open
      card.dispatchEvent(
        new PointerEvent("pointerleave", {
          bubbles: false,
          relatedTarget: document.body,
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(controller.depth).toBe(1);

      // Escape dismisses the shadow-mounted preview card and restores focus to the shadow anchor
      titleLink.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          composed: true,
        }),
      );
      expect(controller.depth).toBe(0);
      expect(shadow.activeElement).toBe(anchor);
    } finally {
      controller.destroy();
      host.remove();
    }
  });

  it("opens nested previews from custom mountCard surfaces portaled to document.body outside a ShadowRoot", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const shadow = host.attachShadow({ mode: "open" });
    const anchor = shadow.appendChild(document.createElement("a"));
    anchor.className = "website-link";
    anchor.dataset["noteId"] = "note-a";
    anchor.href = "/subpath/notes/a/";

    const controller = createHoverPreviewController({
      root: shadow,
      hoverDelayMs: 0,
      hideGraceMs: 20,
      loadCatalog: async () => catalog,
      fetchHtml: async (url) =>
        new Response(
          url.includes("/a/")
            ? '<div class="note-content"><p><a class="website-link" data-note-id="note-b" href="/subpath/notes/b/">Nested B</a></p></div>'
            : '<div class="note-content"><p>Body B</p></div>',
        ),
      mountCard({ depth }) {
        const surface = document.body.appendChild(
          document.createElement("div"),
        );
        surface.dataset["bodyCardDepth"] = String(depth);
        return {
          surface,
          setBodyFragment(fragment) {
            surface.replaceChildren(fragment);
          },
          setBodyError() {},
          destroy() {
            surface.remove();
          },
        };
      },
    });

    try {
      await controller.openForAnchor(anchor);
      expect(controller.depth).toBe(1);
      const nested = document.body.querySelector<HTMLAnchorElement>(
        '[data-body-card-depth="0"] a[data-note-id="note-b"]',
      )!;
      expect(nested).not.toBeNull();
      nested.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          altKey: true,
          bubbles: true,
          composed: true,
        }),
      );
      await vi.waitFor(() => expect(controller.depth).toBe(2));
    } finally {
      controller.destroy();
      host.remove();
    }
  });

  it("accepts null catalog descriptions and aborts pending catalog requests on non-persisted pagehide", async () => {
    let abortSignal: AbortSignal | undefined;
    const link = document.createElement("a");
    link.className = "website-link";
    link.dataset["noteId"] = "n-null";
    link.href = "/n-null/";
    document.body.appendChild(link);
    const nullDescEntry: PreviewCatalogEntry = {
      id: "n-null",
      title: "Null desc",
      url: "/n-null/",
      preview: "Summary",
      description: null,
    };
    expect(nullDescEntry.description).toBeNull();

    const ctrl = createHoverPreviewController({
      loadCatalog: (signal) => {
        abortSignal = signal;
        return new Promise(() => {});
      },
      mountCard: () => ({
        surface: document.createElement("aside"),
        setBodyFragment: () => {},
        setBodyError: () => {},
      }),
    });
    void ctrl.openForAnchor(link, { expandBody: false });
    await vi.waitFor(() => expect(abortSignal).toBeDefined());
    expect(abortSignal!.aborted).toBe(false);
    const hide = new Event("pagehide");
    Object.defineProperty(hide, "persisted", { value: false });
    window.dispatchEvent(hide);
    expect(abortSignal!.aborted).toBe(true);
    ctrl.destroy();
    link.remove();
  });

  it("flattens skipped wrapper elements without extra fragments and avoids cloneNode when previews are uncached", async () => {
    const createFragSpy = vi.spyOn(document, "createDocumentFragment");
    try {
      const sanitized = sanitizePreviewFragment(
        '<article class="note-content"><div><p><span><a href="https://example.test">Wrapped</a></span></p></div></article>',
        { doc: document, baseUrl: "https://docs.example/n/" },
      );
      expect(createFragSpy).toHaveBeenCalledTimes(1);
      const out = document.createElement("div");
      out.appendChild(sanitized.fragment);
      expect(out.innerHTML).toBe("<p>Wrapped</p>");
    } finally {
      createFragSpy.mockRestore();
    }

    const anchor = document.createElement("a");
    anchor.dataset["noteId"] = "note-a";
    document.body.appendChild(anchor);

    const cloneSpy = vi.spyOn(DocumentFragment.prototype, "cloneNode");
    const runWithCacheLimits = async (
      cacheMaxEntries: number,
      cacheMaxTotalNodes: number,
      opens: number,
    ) => {
      cloneSpy.mockClear();
      let fetches = 0;
      const bodies: string[] = [];
      const ctrl = createHoverPreviewController({
        loadCatalog: async () => catalog,
        cacheMaxEntries,
        cacheMaxTotalNodes,
        fetchHtml: async () => {
          fetches += 1;
          return new Response(
            '<div class="note-content"><p>First <strong>bold</strong></p></div>',
          );
        },
        mountCard: () => {
          const surface = document.createElement("aside");
          const body = document.createElement("div");
          surface.appendChild(body);
          document.body.appendChild(surface);
          return {
            surface,
            scrollBody: body,
            setBodyFragment(frag) {
              body.replaceChildren(frag);
              bodies.push(body.textContent ?? "");
            },
            setBodyError: () => undefined,
            destroy: () => surface.remove(),
          };
        },
      });
      try {
        for (let i = 0; i < opens; i += 1) {
          await ctrl.openForAnchor(anchor, { expandBody: true });
          ctrl.closeFromDepth(0);
        }
        return { clones: cloneSpy.mock.calls.length, fetches, bodies };
      } finally {
        ctrl.destroy();
      }
    };

    try {
      // 1. Cache disabled via cacheMaxTotalNodes: 0 -> 0 clones, direct fragment transfer
      const zeroBudget = await runWithCacheLimits(20, 0, 2);
      expect(zeroBudget.clones).toBe(0);
      expect(zeroBudget.fetches).toBe(2);
      expect(zeroBudget.bodies).toEqual(["First bold", "First bold"]);

      // 2. Cache disabled via cacheMaxEntries: 0 -> 0 clones
      const zeroEntries = await runWithCacheLimits(0, 100, 1);
      expect(zeroEntries.clones).toBe(0);
      expect(zeroEntries.fetches).toBe(1);

      // 3. Oversized preview exceeding cacheMaxTotalNodes (nodeCount=4 > 2) -> 0 clones
      const oversized = await runWithCacheLimits(20, 2, 2);
      expect(oversized.clones).toBe(0);
      expect(oversized.fetches).toBe(2);
      expect(oversized.bodies).toEqual(["First bold", "First bold"]);

      // 4. Cached preview -> 1 fetch, cloned on store + hit so cached fragment stays reusable
      const cached = await runWithCacheLimits(20, 100, 2);
      expect(cached.fetches).toBe(1);
      expect(cached.clones).toBe(2);
      expect(cached.bodies).toEqual(["First bold", "First bold"]);
    } finally {
      cloneSpy.mockRestore();
      anchor.remove();
    }
  });
});

describe("@pretty-aui/wikilink force graph solver, outline & backlinks", () => {
  it("follows motion preference changes and still pauses an opted-in graph in a hidden tab", () => {
    const media = Object.assign(new EventTarget(), { matches: true });
    vi.stubGlobal("matchMedia", () => media);
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const system = vi.fn();
    const playback = vi.fn();
    const container = document.createElement("div");
    const auto = observeGraphActivity({
      container,
      mode: "global",
      onStateChange: system,
    });
    const manual = observeGraphActivity({
      container: document.createElement("div"),
      mode: "global",
      reducedMotion: false,
      onStateChange: playback,
    });
    try {
      expect(system).toHaveBeenLastCalledWith(true, true);
      expect(playback).toHaveBeenLastCalledWith(false, false);
      media.matches = false;
      media.dispatchEvent(new Event("change"));
      expect(system).toHaveBeenLastCalledWith(false, false);
      hidden.mockReturnValue(true);
      document.dispatchEvent(new Event("visibilitychange"));
      expect(playback).toHaveBeenLastCalledWith(true, false);
    } finally {
      auto.destroy();
      manual.destroy();
      hidden.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("sizes discs by distinct neighboring notes and keeps hubs bounded", () => {
    const nodes = ["a", "b", "c"].map((id) => ({
      id,
      title: id,
      url: "/" + id,
    }));
    const graph = validateGraphPayload(
      {
        nodes,
        edges: [
          { source: "a", target: "b", kind: "link", count: 9 },
          { source: "b", target: "a", kind: "embed" },
          { source: "a", target: "a", kind: "link" },
          { source: "c", target: "b", kind: "link" },
        ],
      },
      "global",
    );
    expect(
      graph.status === "complete" && graph.nodes.map((n) => n.degree),
    ).toEqual([1, 2, 1]);
    for (const mode of ["compact", "expanded", "global"] as const) {
      const radius = (degree: number) => computeGraphNodeRadius(degree, mode);
      expect(radius(0)).toBeGreaterThan(0);
      expect(radius(1)).toBeGreaterThan(radius(0));
      expect(radius(16)).toBeGreaterThan(2 * radius(1));
      expect(radius(250)).toBeGreaterThan(radius(16));
      expect(radius(Number.MAX_SAFE_INTEGER)).toBeLessThanOrEqual(
        mode === "compact" ? 17 : 28,
      );
    }
  });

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
    expect(validated.status).toBe("complete");
    if (validated.status !== "complete") return;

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

    // Large global graph stays spread across the canvas and resetLayout matches fresh sizing (M1)
    const spreadNodes = Array.from({ length: 23 }, (_, i) => ({
      index: i,
      id: `g-${i}`,
      title: `Note ${i}`,
      url: `/g-${i}/`,
      degree: i === 0 ? 12 : 4,
    }));
    const spreadEdges = Array.from({ length: 40 }, (_, i) => ({
      sourceIndex: i % 23,
      targetIndex: (i * 5 + 3) % 23,
      kind: (i % 7 === 0 ? "embed" : "link") as "link" | "embed",
      count: 1,
    }));
    const spreadEngine = createForceGraphEngine({
      nodes: spreadNodes,
      edges: spreadEdges,
      currentId: "g-0",
      mode: "global",
      width: 1370,
      height: 830,
    });
    spreadEngine.settleStatic(120);
    const directSpread =
      Math.max(...spreadEngine.x) - Math.min(...spreadEngine.x);
    expect(directSpread).toBeGreaterThan(600);

    const hiddenEngine = createForceGraphEngine({
      nodes: spreadNodes,
      edges: spreadEdges,
      currentId: "g-0",
      mode: "global",
      width: 640,
      height: 440,
    });
    hiddenEngine.resetLayout(1370, 830);
    hiddenEngine.settleStatic(120);
    const resetSpread =
      Math.max(...hiddenEngine.x) - Math.min(...hiddenEngine.x);
    expect(Math.abs(resetSpread - directSpread)).toBeLessThan(1);

    // Disconnected multi-node island stays contained inside the global canvas (M2)
    const islandNodes = Array.from({ length: 14 }, (_, i) => ({
      index: i,
      id: `isl-${i}`,
      title: `Island ${i}`,
      url: `/isl-${i}/`,
      degree: 2,
    }));
    const islandEdges = [
      ...Array.from({ length: 9 }, (_, i) => ({
        sourceIndex: 0,
        targetIndex: i + 1,
        kind: "link" as const,
        count: 1,
      })),
      { sourceIndex: 10, targetIndex: 11, kind: "link" as const, count: 1 },
      { sourceIndex: 11, targetIndex: 12, kind: "link" as const, count: 1 },
      { sourceIndex: 12, targetIndex: 13, kind: "link" as const, count: 1 },
      { sourceIndex: 13, targetIndex: 10, kind: "link" as const, count: 1 },
    ];
    const islandEngine = createForceGraphEngine({
      nodes: islandNodes,
      edges: islandEdges,
      currentId: "isl-0",
      mode: "global",
      width: 900,
      height: 600,
    });
    islandEngine.settleStatic(160);
    for (let i = 10; i < 14; i += 1) {
      expect(islandEngine.x[i]!).toBeGreaterThan(30);
      expect(islandEngine.x[i]!).toBeLessThan(870);
      expect(islandEngine.y[i]!).toBeGreaterThan(30);
      expect(islandEngine.y[i]!).toBeLessThan(570);
    }

    // Compact mode reserves horizontal clearance for labels without collapsing wide labels onto centerX (H3, L3)
    const compactLabelEngine = createForceGraphEngine({
      nodes: spreadNodes.slice(0, 6),
      edges: [],
      currentId: "g-0",
      mode: "compact",
      width: 240,
      height: 210,
      reducedMotion: true,
    });
    compactLabelEngine.setLabelMetrics([60, 260, 260, 260, 260, 260], 14);
    expect(compactLabelEngine.x[0]).toBe(120);
    expect(compactLabelEngine.y[0]).toBe(105);
    for (let i = 1; i < 6; i += 1) {
      if (compactLabelEngine.labelSide[i] === -1) {
        expect(compactLabelEngine.x[i]!).toBeLessThan(118);
      } else if (compactLabelEngine.labelSide[i] === 1) {
        expect(compactLabelEngine.x[i]!).toBeGreaterThan(122);
      }
    }

    // Shrinking a compact graph via resize clamps nodes inside the new bounds (L3)
    const shrinkEngine = createForceGraphEngine({
      nodes: spreadNodes.slice(0, 6),
      edges: [],
      currentId: "g-0",
      mode: "compact",
      width: 400,
      height: 300,
      reducedMotion: true,
    });
    shrinkEngine.resize(240, 210);
    for (let i = 0; i < 6; i += 1) {
      expect(shrinkEngine.x[i]!).toBeGreaterThanOrEqual(0);
      expect(shrinkEngine.x[i]!).toBeLessThanOrEqual(240);
      expect(shrinkEngine.y[i]!).toBeGreaterThanOrEqual(0);
      expect(shrinkEngine.y[i]!).toBeLessThanOrEqual(210);
    }
  });

  it.each(["compact", "expanded", "global"] as const)(
    "reserves both halves of a centered title in the %s layout",
    (mode) => {
      const graph = createForceGraphEngine({
        nodes: [{ index: 0, id: "a", title: "Note", url: "/a/", degree: 0 }],
        edges: [],
        mode,
        width: 300,
        height: 240,
        reducedMotion: true,
      });
      graph.x[0] = 12;
      graph.setLabelMetrics([100]);
      expect(graph.x[0]).toBe(54);
      graph.x[0] = 288;
      graph.resize(240, 240);
      expect(graph.x[0]).toBe(186);
      if (mode !== "compact") {
        graph.pinNode(0, 230, 90);
        graph.step();
        expect(graph.x[0]).toBe(230);
      }
    },
  );

  it.each(["compact", "expanded", "global"] as const)(
    "separates measured titles in %s without moving pinned notes or drifting on font readiness",
    (mode) => {
      const graph = createForceGraphEngine({
        nodes: ["current", "peer", "pinned"].map((id, index) => ({
          index,
          id,
          title: id,
          url: `/${id}/`,
          degree: 3,
        })),
        edges: [],
        currentId: "current",
        mode,
        width: 360,
        height: 240,
        reducedMotion: true,
      });
      graph.pinNode(2, 60, 60);
      graph.x[1] = 245;
      graph.y[1] = 120;
      graph.setLabelMetrics([90.4, 90.4, 80], 14);
      expect([graph.x[0], graph.y[0], graph.x[2], graph.y[2]]).toEqual([
        180, 120, 60, 60,
      ]);
      expect(Math.abs(graph.y[1]! - graph.y[0]!)).toBeGreaterThanOrEqual(14);
      const positions = [...graph.x, ...graph.y];
      graph.setLabelMetrics([90.4, 90.4, 80], 14);
      expect([...graph.x, ...graph.y]).toEqual(positions);
    },
  );

  it("keeps the dragged current note anchored within the compact viewport", () => {
    const graph = createForceGraphEngine({
      nodes: [{ index: 0, id: "a", title: "A", url: "/a/", degree: 0 }],
      edges: [],
      currentId: "a",
      mode: "compact",
      width: 220,
      height: 180,
    });
    expect([graph.x[0], graph.y[0]]).toEqual([110, 90]);
    graph.pinNode(0, 150, 120);
    graph.unpinNode(0);
    graph.step();
    expect([graph.x[0], graph.y[0]]).toEqual([150, 120]);
    graph.pinNode(0, -100, 300);
    expect(graph.x[0]).toBeGreaterThanOrEqual(graph.radius[0]!);
    expect(graph.y[0]).toBeLessThanOrEqual(graph.height - graph.radius[0]!);
  });

  it("distinguishes partial pruned subgraphs from stats-only fallbacks and supports searchable focus", () => {
    const statsOnly = validateGraphPayload(
      {
        truncated: true,
        total_nodes: 912,
        total_edges: 3410,
        nodes: [],
        edges: [],
      },
      "global",
    );
    expect(statsOnly).toEqual({
      status: "stats_only",
      totalNodes: 912,
      totalEdges: 3410,
    });

    const partialGlobal = validateGraphPayload(
      {
        status: "partial",
        partial: true,
        total_nodes: 420,
        total_edges: 1300,
        nodes: [
          { id: "hub", title: "CogNexus", url: "/cognexus/" },
          { id: "leaf", title: "Auto Link", url: "/auto-link/" },
        ],
        edges: [{ source: "hub", target: "leaf", kind: "link", count: 2 }],
      },
      "global",
    );
    expect(partialGlobal.status).toBe("partial");
    if (partialGlobal.status !== "partial") return;
    expect(partialGlobal.partial).toBe(true);
    expect(partialGlobal.totalNodes).toBe(420);
    expect(partialGlobal.nodes.length).toBe(2);

    // parseLocalGraphTemplate renders partial pruned templates instead of collapsing to empty stats_only
    const partialTpl = document.createElement("template");
    partialTpl.dataset["partial"] = "true";
    partialTpl.dataset["totalNodes"] = "54";
    partialTpl.dataset["totalEdges"] = "96";
    partialTpl.innerHTML = [
      '<span data-graph-node data-node-id="n-0" data-node-title="Origin" data-node-url="/n-0/"></span>',
      '<span data-graph-node data-node-id="n-1" data-node-title="Segment Index" data-node-url="/n-1/"></span>',
      '<span data-graph-edge data-edge-source="n-0" data-edge-target="n-1" data-edge-kind="link"></span>',
    ].join("");
    const parsedPartial = parseLocalGraphTemplate(partialTpl, "n-0");
    expect(parsedPartial.status).toBe("partial");
    if (parsedPartial.status === "partial") {
      expect(parsedPartial.totalNodes).toBe(54);
      expect(parsedPartial.nodes.length).toBe(2);
    }

    // Empty truncated template still returns stats_only cleanly
    const tpl = document.createElement("template");
    tpl.dataset["truncated"] = "true";
    tpl.dataset["totalNodes"] = "512";
    tpl.dataset["totalEdges"] = "1800";
    expect(parseLocalGraphTemplate(tpl, "n-0")).toEqual({
      status: "stats_only",
      totalNodes: 512,
      totalEdges: 1800,
    });

    // F-14: omitted or malformed counts never fabricate fake 33/65 or NaN counts
    const unknownStatsTpl = document.createElement("template");
    unknownStatsTpl.dataset["graphStatus"] = "stats_only";
    unknownStatsTpl.dataset["totalNodes"] = "not-a-number";
    expect(parseLocalGraphTemplate(unknownStatsTpl, "n-0")).toEqual({
      status: "stats_only",
      totalNodes: null,
      totalEdges: null,
    });

    // F-14: stats_only mount reports partial: false and count-free copy when totals are null
    const unknownHost = document.body.appendChild(
      document.createElement("div"),
    );
    const unknownMounted = mountRelationshipGraph({
      container: unknownHost,
      outcome: { status: "stats_only", totalNodes: null, totalEdges: null },
      reducedMotion: true,
    });
    expect(unknownMounted.status).toBe("stats_only");
    expect(unknownMounted.partial).toBe(false);
    expect(unknownHost.querySelector("[data-graph-status]")?.textContent).toBe(
      "Graph too large to display.",
    );
    unknownMounted.destroy();
    unknownHost.remove();

    // F-14: deduplicated edge with count=2 and total_edges=2 stays complete
    const completeMultiLink = validateGraphPayload(
      {
        currentId: "a",
        total_nodes: 2,
        total_edges: 2,
        nodes: [
          { id: "a", title: "Alpha", url: "/a/" },
          { id: "b", title: "Beta", url: "/b/" },
        ],
        edges: [{ source: "a", target: "b", kind: "link", count: 2 }],
      },
      "local",
    );
    expect(completeMultiLink.status).toBe("complete");

    // Mount partial searchable graph: renders interactive canvas + partial banner + IME-safe search
    const host = document.body.appendChild(document.createElement("div"));
    const mounted = mountRelationshipGraph({
      container: host,
      outcome: partialGlobal,
      mode: "global",
      searchable: true,
      reducedMotion: true,
    });
    try {
      expect(mounted.status).toBe("partial");
      expect(mounted.partial).toBe(true);
      expect(host.dataset["graphPartial"]).toBe("true");
      expect(host.querySelector("canvas")).not.toBeNull();
      expect(host.querySelector("[data-graph-status]")?.textContent).toContain(
        "Showing 2 of 420 notes",
      );

      const input = host.querySelector<HTMLInputElement>(
        "[data-graph-search]",
      )!;
      expect(input).not.toBeNull();
      input.value = "Auto";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      expect(host.querySelectorAll('[data-search-match="true"]').length).toBe(
        1,
      );

      // Composing Enter must not move focus away from the search input
      input.focus();
      const composingEnter = new KeyboardEvent("keydown", {
        key: "Enter",
        isComposing: true,
        bubbles: true,
      });
      input.dispatchEvent(composingEnter);
      expect(document.activeElement).toBe(input);

      // Confirmed Enter centers & focuses the matched node link
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
      expect(
        (document.activeElement as HTMLElement | null)?.getAttribute("href"),
      ).toBe("/auto-link/");

      // F-18: programmatic setSearchQuery syncs search input value & localized count
      mounted.setSearchQuery("Cog");
      expect(input.value).toBe("Cog");
      expect(host.querySelector("[data-graph-search-count]")?.textContent).toBe(
        "1 of 2 notes",
      );

      // Escape clears input and active search
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
      expect(input.value).toBe("");
    } finally {
      mounted.destroy();
      host.remove();
    }
  });

  it("highlights between-match edges in accent pass, debounces aria-live count, and prevents default on Escape unpin", async () => {
    vi.useFakeTimers();
    const host = document.createElement("div");
    document.body.append(host);
    const strokeStyles: string[] = [];
    const fakeCtx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      arc: vi.fn(),
      stroke: vi.fn(function (this: { strokeStyle: string }) {
        strokeStyles.push(this.strokeStyle);
      }),
      fill: vi.fn(),
      setLineDash: vi.fn(),
      measureText: vi.fn(() => ({ width: 24 })),
      strokeText: vi.fn(),
      fillText: vi.fn(),
      strokeStyle: "",
      fillStyle: "",
      globalAlpha: 1,
      lineWidth: 1,
      lineJoin: "round",
      font: "",
      textBaseline: "top",
      textAlign: "center",
    };
    const ctxSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(fakeCtx as unknown as CanvasRenderingContext2D);
    try {
      const mounted = mountRelationshipGraph({
        container: host,
        mode: "global",
        searchable: true,
        reducedMotion: true,
        payload: {
          nodes: [
            { id: "alpha", title: "Alpha", url: "/alpha/", degree: 5 },
            { id: "beta", title: "Alpha Beta", url: "/beta/", degree: 2 },
            { id: "gamma", title: "Alpha Gamma", url: "/gamma/", degree: 1 },
          ],
          edges: [{ source: "beta", target: "gamma", kind: "link" }],
        },
      });
      try {
        // Multi-match search: primary is "alpha", matched pair beta-gamma edge must paint in accent pass
        strokeStyles.length = 0;
        mounted.setSearchQuery("Alpha");
        expect(
          host.querySelector("[data-graph-search-count]")?.textContent,
        ).toBe("3 of 3 notes");
        // Live region announcement is debounced so rapid typing does not spam assistive tech
        expect(
          host.querySelector("[data-graph-search-live]")?.textContent,
        ).toBe("");
        await vi.advanceTimersByTimeAsync(250);
        expect(
          host.querySelector("[data-graph-search-live]")?.textContent,
        ).toBe("3 of 3 notes");
        // The single edge (beta-gamma) is between two search matches (neither is primary "alpha"),
        // so it must be painted in the accented non-dimmed pass (#7c3aed light fallback), not dimmed edge color.
        expect(strokeStyles).toContain("#7c3aed");

        // Escape when unpinning a focused node calls preventDefault() so enclosing dialogs stay open
        mounted.setSearchQuery("");
        expect(mounted.focusNode("beta")).toBe(true);
        const esc = new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        });
        host.dispatchEvent(esc);
        expect(esc.defaultPrevented).toBe(true);
      } finally {
        mounted.destroy();
      }
    } finally {
      ctxSpy.mockRestore();
      vi.useRealTimers();
      host.remove();
    }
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

    // Deeply nested HTML (> 128 levels) truncates safely without stack overflow
    const deepHtml = `<article class="note-content">${"<div>".repeat(160)}leaf${"</div>".repeat(160)}</article>`;
    const deepSanitized = sanitizePreviewFragment(deepHtml, {
      baseUrl: "https://docs.example/n/",
      maxNodes: 1_000,
    });
    expect(deepSanitized?.truncated).toBe(true);
  });

  it("unifies screen-space disc, overlay, and hit-test radii across zoom levels and culls offscreen canvas painting", () => {
    const engine = createForceGraphEngine({
      nodes: [
        { index: 0, id: "hub", title: "Hub", url: "/hub/", degree: 6 },
        { index: 1, id: "peer", title: "Peer", url: "/peer/", degree: 1 },
      ],
      edges: [{ sourceIndex: 0, targetIndex: 1, kind: "link", count: 1 }],
      currentId: "hub",
      mode: "expanded",
      width: 400,
      height: 300,
      reducedMotion: true,
    });
    engine.x[0] = 200;
    engine.y[0] = 150;
    engine.radius[0] = 10;
    engine.x[1] = 340;
    engine.y[1] = 150;

    for (const targetScale of [0.45, 1, 3]) {
      engine.resetTransform();
      engine.zoomAt(200, 150, targetScale);
      expect(engine.transform.scale).toBeCloseTo(targetScale, 5);
      const sx = engine.worldToScreenX(engine.x[0]!);
      const sy = engine.worldToScreenY(engine.y[0]!);
      const expectedHitR =
        computeGraphScreenRadius(10, targetScale) + GRAPH_HIT_PADDING_PX;

      expect(engine.hitTest(sx + expectedHitR - 0.25, sy)).toBe(0);
      expect(engine.hitTest(sx + expectedHitR + 0.5, sy)).toBe(-1);
    }
    // Specifically at zoom 3 and radius 10: painted ~17.32, hit ~21.32, so 24px (well inside old 34px bug) misses!
    expect(engine.hitTest(200 + 24, 150)).toBe(-1);

    // Mount relationship graph with an instrumented 2D canvas context to verify overlay sizing and offscreen culling
    const host = document.body.appendChild(document.createElement("div"));
    let arcsDrawn = 0;
    let textsDrawn = 0;
    let linesDrawn = 0;
    const fakeCtx = {
      setTransform: () => undefined,
      clearRect: () => undefined,
      save: () => undefined,
      restore: () => undefined,
      beginPath: () => undefined,
      moveTo: () => undefined,
      lineTo: () => {
        linesDrawn += 1;
      },
      stroke: () => undefined,
      setLineDash: () => undefined,
      arc: () => {
        arcsDrawn += 1;
      },
      fill: () => undefined,
      fillText: () => {
        textsDrawn += 1;
      },
      strokeText: () => undefined,
      strokeStyle: "",
      fillStyle: "",
      font: "",
      textBaseline: "top",
      textAlign: "center",
      lineJoin: "round",
      globalAlpha: 1,
      lineWidth: 1,
    } as unknown as CanvasRenderingContext2D;

    const getCtxSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation(((contextId: string) =>
        contextId === "2d"
          ? fakeCtx
          : null) as typeof HTMLCanvasElement.prototype.getContext);

    const mounted = mountRelationshipGraph({
      container: host,
      mode: "expanded",
      reducedMotion: true,
      payload: {
        currentId: "hub",
        nodes: [
          { id: "hub", title: "Hub Note", url: "/hub/" },
          { id: "peer", title: "Peer Note", url: "/peer/" },
        ],
        edges: [{ source: "hub", target: "peer", kind: "link" }],
      },
    });

    try {
      expect(mounted.status).toBe("complete");
      expect(arcsDrawn).toBe(2);
      expect(textsDrawn).toBe(2);
      expect(linesDrawn).toBe(1);

      const stage = host.querySelector<HTMLElement>("[data-graph-stage]")!;
      const peerLink = host.querySelector<HTMLAnchorElement>(
        "a.aui-graph__node-link",
      )!;
      expect(peerLink.tabIndex).toBe(0);

      // Zoom in to 3x via double-click on empty space (0, 0) twice
      stage.dispatchEvent(
        new MouseEvent("dblclick", { bubbles: true, clientX: 0, clientY: 0 }),
      );
      stage.dispatchEvent(
        new MouseEvent("dblclick", { bubbles: true, clientX: 0, clientY: 0 }),
      );
      expect(mounted.scale).toBe(3);
      mounted.redraw();

      const peerWorldR = computeGraphNodeRadius(1, "expanded");
      const expectedOverlayDiameter = Math.round(
        (computeGraphScreenRadius(peerWorldR, 3) + GRAPH_HIT_PADDING_PX) * 2,
      );
      expect(peerLink.style.width).toBe(`${expectedOverlayDiameter}px`);
      expect(peerLink.style.height).toBe(`${expectedOverlayDiameter}px`);

      // Pan far away so all nodes/edges/titles are offscreen -> redraw paints 0 arcs, 0 edges, 0 titles
      stage.dispatchEvent(
        new MouseEvent("pointerdown", {
          bubbles: true,
          button: 0,
          clientX: 10,
          clientY: 10,
        }),
      );
      stage.dispatchEvent(
        new MouseEvent("pointermove", {
          bubbles: true,
          clientX: 5000,
          clientY: 5000,
        }),
      );
      stage.dispatchEvent(
        new MouseEvent("pointerup", {
          bubbles: true,
          clientX: 5000,
          clientY: 5000,
        }),
      );

      arcsDrawn = 0;
      textsDrawn = 0;
      linesDrawn = 0;
      mounted.redraw();
      expect(arcsDrawn).toBe(0);
      expect(textsDrawn).toBe(0);
      expect(linesDrawn).toBe(0);
      // Native link remains mounted and keyboard-focusable even while panned offscreen
      expect(peerLink.isConnected).toBe(true);
      expect(peerLink.tabIndex).toBe(0);
    } finally {
      mounted.destroy();
      getCtxSpy.mockRestore();
      host.remove();
    }
  });
});
