import { syncColorScheme } from "/assets/peval/vendor/core/controls.js";
import { mountBacklinks } from "/assets/peval/ui/backlinks.js";
import { createDialog } from "/assets/peval/ui/dialog.js";
import { mountHoverPreviews } from "/assets/peval/ui/hover-preview.js";
import { mountOutline } from "/assets/peval/ui/outline.js";
import { mountRelationshipGraph } from "/assets/peval/ui/relationship-graph.js";

let rootScheme = syncColorScheme({
  root: document.documentElement,
  storageKey: "aui-color-scheme",
});

const themeBtn = document.getElementById("btn-toggle-theme");
themeBtn?.addEventListener("click", () => {
  const next = rootScheme.resolved === "dark" ? "light" : "dark";
  rootScheme.setTheme(next);
});

const movableCallout = document.getElementById("movable-callout");
const openDialogBtn = document.getElementById("btn-open-note-dialog");
const createNoteInspectorDialog = () =>
  createDialog({
    title: "Note Inspector",
    ...(openDialogBtn ? { triggers: [openDialogBtn] } : {}),
    ...(movableCallout ? { movableContent: movableCallout } : {}),
  });
let noteDialog = createNoteInspectorDialog();
let pageTeardownActive = false;

/** @type {{ destroy(): void }[]} */
let pageDisposables = [];

function mountNoteEnhancements(currentId) {
  for (const d of pageDisposables.splice(0)) d.destroy();

  const articleRoot =
    document.getElementById("note-page-scope") ?? document.body;

  const outline = mountOutline({ root: articleRoot });
  pageDisposables.push(outline);

  const backlinksEl = document.querySelector("[data-backlinks]");
  if (backlinksEl instanceof HTMLElement) {
    mountBacklinks({
      container: backlinksEl,
      currentId,
      entries: [
        {
          sourceId: "architecture",
          sourceTitle: "Architecture",
          sourceUrl: "/subpath/notes/architecture.html",
          kind: "link",
          snippet: "References the core layer stack and token rules.",
        },
        {
          sourceId: "tokens",
          sourceTitle: "Design Tokens",
          sourceUrl: "/subpath/notes/tokens.html",
          kind: "embed",
          snippet: "Embeds semantic color-scheme variables.",
        },
      ],
    });
  }

  const graphEl = document.querySelector("[data-local-graph]");
  if (graphEl instanceof HTMLElement) {
    const graph = mountRelationshipGraph({
      container: graphEl,
      currentId,
      mode: "compact",
    });
    pageDisposables.push(graph);
  }

  const previews = mountHoverPreviews({
    root: document,
    contentSelector: "[data-note-content]",
    hoverDelayMs: 60,
    hideGraceMs: 80,
    loadCatalog: async (signal) => {
      const res = await fetch("/subpath/notes/catalog.json", { signal });
      return res.json();
    },
  });
  pageDisposables.push(previews);

  document.body.dataset["notesEnhanced"] = currentId;
}

mountNoteEnhancements("index");

const swapBtn = document.getElementById("btn-swap-note");
const initialArticleNodes = (() => {
  const article = document.getElementById("note-article");
  return article ? [...article.childNodes].map((n) => n.cloneNode(true)) : [];
})();
const initialOutlineHtml =
  document.querySelector("[data-outline]")?.innerHTML ?? "";
let swapped = false;
swapBtn?.addEventListener("click", () => {
  if (noteDialog.element.open) {
    noteDialog.behavior.close();
  }
  swapped = !swapped;
  const nextId = swapped ? "architecture" : "index";
  const article = document.getElementById("note-article");
  const outlineNav = document.querySelector("[data-outline]");
  const graphHost = document.querySelector("[data-local-graph]");
  if (article && outlineNav && graphHost) {
    if (movableCallout?.parentNode) {
      movableCallout.remove();
    }
    if (swapped) {
      article.innerHTML = [
        '<h1 id="h-arch">Architecture Note</h1>',
        '<p>Swapped client-side note linking to <a class="website-link" href="/subpath/notes/tokens.html" data-note-id="tokens">Design Tokens</a>.</p>',
        '<h2 id="h-contracts">Contracts</h2>',
        "<p>Zero orphan listeners or hover cards remain after swap.</p>",
      ].join("");
      if (movableCallout) {
        article.appendChild(movableCallout);
      }
      outlineNav.innerHTML = [
        '<ul><li><a data-outline-link href="#h-arch">Architecture Note</a></li>',
        '<li><a data-outline-link href="#h-contracts">Contracts</a></li></ul>',
      ].join("");
      graphHost.dataset["currentNoteId"] = "architecture";
    } else {
      article.replaceChildren(
        ...initialArticleNodes.map((n) => n.cloneNode(true)),
      );
      const clonedCallout = article.querySelector("#movable-callout");
      if (clonedCallout && movableCallout) {
        clonedCallout.replaceWith(movableCallout);
      }
      outlineNav.innerHTML = initialOutlineHtml;
      graphHost.dataset["currentNoteId"] = "index";
    }
  }
  mountNoteEnhancements(nextId);
});

window.addEventListener("pagehide", () => {
  if (pageTeardownActive) return;
  pageTeardownActive = true;
  for (const d of pageDisposables.splice(0)) d.destroy();
  noteDialog.destroy();
  rootScheme.destroy();
});

window.addEventListener("pageshow", (event) => {
  if (!event.persisted || !pageTeardownActive) return;
  pageTeardownActive = false;
  rootScheme = syncColorScheme({
    root: document.documentElement,
    storageKey: "aui-color-scheme",
  });
  noteDialog = createNoteInspectorDialog();
  mountNoteEnhancements(swapped ? "architecture" : "index");
});
