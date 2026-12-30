import { execFileSync } from "node:child_process";
import {
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { WebSocketServer } from "ws";

const WORKBENCH_DIR = fileURLToPath(new URL(".", import.meta.url));
const REPO_ROOT = resolve(WORKBENCH_DIR, "..", "..");
const CLIENT_DIR = resolve(WORKBENCH_DIR, "client");
const OUT_ROOT = resolve(REPO_ROOT, ".local", "workbench");
const PEVAL_ROOT = resolve(OUT_ROOT, "peval");
const PKG_OUT_DIR = resolve(OUT_ROOT, "pkg");

const PSYCHEVAL_CSP = [
  "default-src 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self' ws: wss:",
  "media-src 'self' data: blob:",
  "worker-src 'self'",
].join("; ");

const NOTES_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'none'; img-src 'self' data:";
const MCP_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'none'; img-src 'self' data: blob:";
const INDEX_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data: blob:";

const NAV_STYLES = ["tokens.css", "base.css", "controls.css"];

const ALL_STYLES = [
  "tokens.css",
  "base.css",
  "controls.css",
  "overlays.css",
  "navigation.css",
  "dialog.css",
  "drawer.css",
  "workbench.css",
  "hover-preview.css",
  "relationship-graph.css",
  "markdown.css",
  "tool-blocks.css",
  "composer.css",
  "interactions.css",
  "session.css",
  "segmented-control.css",
  "trajectory.css",
];

const WORKBENCH_RECIPES = [
  "color-scheme-bootstrap",
  "dialog",
  "drawer",
  "directory-picker",
  "tabs",
  "menu",
  "choice-grid",
  "outline",
  "backlinks",
  "hover-preview",
  "relationship-graph",
  "session-card",
  "session-organizer",
  "session-panel",
];

const NAV_STYLE_LINKS = NAV_STYLES.map(
  (s) => `    <link rel="stylesheet" href="/assets/peval/styles/${s}" />`,
).join("\n");

const ALL_STYLE_LINKS = ALL_STYLES.map(
  (s) => `    <link rel="stylesheet" href="/assets/peval/styles/${s}" />`,
).join("\n");

let inFlightDefaultPrepare = null;
let serverPreparedPromise = null;
let cliBuildVerified = false;

async function newestMtimeMs(dir) {
  let newest = 0;
  let entries = [];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      newest = Math.max(newest, await newestMtimeMs(full));
    } else {
      const st = await stat(full);
      newest = Math.max(newest, st.mtimeMs);
    }
  }
  return newest;
}

async function isCliBuildStale(manifestPath) {
  let manifestMtime = 0;
  try {
    manifestMtime = (await stat(manifestPath)).mtimeMs;
  } catch {
    return true;
  }
  const watchedDirs = [
    resolve(REPO_ROOT, "packages/design/src"),
    resolve(REPO_ROOT, "packages/core/src"),
    resolve(REPO_ROOT, "packages/wikilink/src"),
    resolve(REPO_ROOT, "packages/session/src"),
    resolve(REPO_ROOT, "packages/acp/src"),
    resolve(REPO_ROOT, "packages/cli/src"),
    resolve(REPO_ROOT, "packages/cli/registry/targets/web-dom"),
  ];
  for (const d of watchedDirs) {
    if ((await newestMtimeMs(d)) > manifestMtime) return true;
  }
  try {
    const scriptSt = await stat(
      resolve(REPO_ROOT, "scripts/build-cli-artifacts.mjs"),
    );
    if (scriptSt.mtimeMs > manifestMtime) return true;
  } catch {
    return true;
  }
  return false;
}

function collectRequiredWorkbenchFiles(manifest, pevalRoot) {
  const vendorFiles = (manifest.vendorClosures?.all ?? []).map((rel) =>
    resolve(pevalRoot, "assets/peval/vendor", rel),
  );
  const visitedRecipes = new Set();
  const uiFiles = [];
  const styleNames = new Set(ALL_STYLES);

  const visitRecipe = (name) => {
    if (visitedRecipes.has(name)) return;
    const entry = Object.hasOwn(manifest.recipes, name)
      ? manifest.recipes[name]
      : undefined;
    if (!entry) return;
    visitedRecipes.add(name);
    for (const dep of entry.recipeDeps) visitRecipe(dep);
    for (const css of entry.styleDeps) styleNames.add(css);
    uiFiles.push(resolve(pevalRoot, "assets/peval/ui", `${entry.uiFile}.js`));
  };

  for (const recipe of WORKBENCH_RECIPES) visitRecipe(recipe);
  const styleFiles = [...styleNames].map((css) =>
    resolve(pevalRoot, "assets/peval/styles", css),
  );
  const configFile = resolve(pevalRoot, "pretty-aui.json");
  return { vendorFiles, uiFiles, styleFiles, configFile };
}

async function allNonEmptyFilesExist(paths) {
  let cursor = 0;
  let allOk = true;
  const workerCount = Math.min(16, paths.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (allOk && cursor < paths.length) {
        const idx = cursor++;
        try {
          const st = await stat(paths[idx]);
          if (!st.isFile() || st.size === 0) {
            allOk = false;
          }
        } catch {
          allOk = false;
        }
      }
    }),
  );
  return allOk;
}

export async function prepareWorkbenchArtifacts(options = {}) {
  const customOutRoot = options.outRoot ? resolve(options.outRoot) : null;
  const outRoot = customOutRoot ?? OUT_ROOT;
  const pevalRoot = resolve(outRoot, "peval");
  const pkgOutDir = resolve(outRoot, "pkg");
  const isDefaultTarget =
    !customOutRoot &&
    !options.runCliImpl &&
    !options.buildParityImpl &&
    !options.skipCliStaleCheck;

  if (isDefaultTarget && inFlightDefaultPrepare) {
    return inFlightDefaultPrepare;
  }

  const run = async () => {
    const manifestPath = resolve(
      REPO_ROOT,
      "packages/cli/dist/registry/targets/web-dom/manifest.json",
    );
    if (!options.skipCliStaleCheck && !cliBuildVerified) {
      if (await isCliBuildStale(manifestPath)) {
        execFileSync("pnpm", ["build"], { cwd: REPO_ROOT, stdio: "inherit" });
      }
      cliBuildVerified = true;
    }

    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const required = collectRequiredWorkbenchFiles(manifest, pevalRoot);

    const parityEntryPath = resolve(CLIENT_DIR, "parity-pkg-entry.ts");
    const parityOutPath = resolve(pkgOutDir, "parity-pkg.js");
    const serverSelfPath = fileURLToPath(import.meta.url);

    const [manifestSt, parityEntrySt, serverSt] = await Promise.all([
      stat(manifestPath),
      stat(parityEntryPath),
      stat(serverSelfPath),
    ]);

    let parityFresh = false;
    try {
      const parityOutSt = await stat(parityOutPath);
      parityFresh =
        parityOutSt.isFile() &&
        parityOutSt.size > 0 &&
        parityOutSt.mtimeMs >= manifestSt.mtimeMs &&
        parityOutSt.mtimeMs >= parityEntrySt.mtimeMs &&
        parityOutSt.mtimeMs >= serverSt.mtimeMs;
    } catch {
      parityFresh = false;
    }

    const [vendorComplete, recipesAndStylesComplete] = await Promise.all([
      allNonEmptyFilesExist(required.vendorFiles),
      allNonEmptyFilesExist([
        required.configFile,
        ...required.uiFiles,
        ...required.styleFiles,
      ]),
    ]);

    if (parityFresh && vendorComplete && recipesAndStylesComplete) {
      return;
    }

    const runCliFn =
      options.runCliImpl ??
      (await import(resolve(REPO_ROOT, "packages/cli/dist/index.js"))).runCli;
    await mkdir(pevalRoot, { recursive: true });
    await mkdir(pkgOutDir, { recursive: true });

    const noop = () => undefined;
    const throwOnErr = [];
    const errSink = (line) => throwOnErr.push(line);

    if (!parityFresh || !vendorComplete) {
      const vCode = await runCliFn(
        ["vendor", "assets/peval/vendor", "--overwrite"],
        {
          cwd: pevalRoot,
          stdout: noop,
          stderr: errSink,
        },
      );
      if (vCode !== 0) {
        throw new Error(`Workbench vendor failed: ${throwOnErr.join("\n")}`);
      }
    }

    if (!parityFresh || !recipesAndStylesComplete) {
      const iCode = await runCliFn(
        [
          "init",
          "--overwrite",
          "--lang",
          "js",
          "--import-mode",
          "vendor",
          "--vendor-dir",
          "assets/peval/vendor",
          "--ui-dir",
          "assets/peval/ui",
          "--css-dir",
          "assets/peval/styles",
        ],
        { cwd: pevalRoot, stdout: noop, stderr: errSink },
      );
      if (iCode !== 0) {
        throw new Error(`Workbench init failed: ${throwOnErr.join("\n")}`);
      }

      const aCode = await runCliFn(
        ["add", "--overwrite", ...WORKBENCH_RECIPES],
        { cwd: pevalRoot, stdout: noop, stderr: errSink },
      );
      if (aCode !== 0) {
        throw new Error(`Workbench add failed: ${throwOnErr.join("\n")}`);
      }
    }

    if (!parityFresh) {
      const buildParity =
        options.buildParityImpl ??
        (() =>
          esbuild.build({
            absWorkingDir: REPO_ROOT,
            entryPoints: [parityEntryPath],
            outfile: parityOutPath,
            bundle: true,
            format: "esm",
            platform: "browser",
            target: "es2023",
          }));
      await buildParity({ parityEntryPath, parityOutPath });
    }
  };

  if (!isDefaultTarget) {
    return run();
  }

  const task = run().finally(() => {
    if (inFlightDefaultPrepare === task) {
      inFlightDefaultPrepare = null;
    }
  });
  inFlightDefaultPrepare = task;
  return task;
}

function ensureServerWorkbenchPrepared() {
  if (!serverPreparedPromise) {
    serverPreparedPromise = prepareWorkbenchArtifacts().catch((err) => {
      serverPreparedPromise = null;
      throw err;
    });
  }
  return serverPreparedPromise;
}

function renderIndexHtml(liveConfig) {
  const isLive = Boolean(liveConfig);
  const styleLinks = isLive ? ALL_STYLE_LINKS : NAV_STYLE_LINKS;
  const liveTag = isLive
    ? `\n    <script type="application/json" id="pretty-aui-live-config">${JSON.stringify(
        liveConfig,
      ).replaceAll("<", "\\u003c")}</script>`
    : "";
  const liveHost = isLive
    ? `\n      <div id="live-opencode-host" class="wb-session-host"></div>`
    : "";
  const liveScript = isLive
    ? `\n    <script type="module" src="/assets/workbench/live-app.js"></script>`
    : "";
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>pretty-aui Workbench</title>
${styleLinks}
    <link rel="stylesheet" href="/assets/workbench/workbench.css" />${liveTag}
  </head>
  <body>
    <div class="wb-shell">
      <header class="wb-header">
        <h1>pretty-aui Workbench</h1>
        <nav class="wb-nav" aria-label="Workbenches">
          <a class="aui-btn" href="/subpath/notes.html">OFM Notes (/subpath/notes.html)</a>
          <a class="aui-btn" href="/card.html">MCP Card (/card.html)</a>
          <a class="aui-btn" href="/panel.html">MCP Panel (/panel.html)</a>
          <a class="aui-btn" href="/workspace.html">Psycheval Strict CSP (/workspace.html)</a>
          <a class="aui-btn" href="/parity.html">Cross-Mode Parity (/parity.html)</a>
        </nav>
      </header>${liveHost}
    </div>${liveScript}
  </body>
</html>`;
}

function renderParityHtml() {
  const colMarkup = (id, modeLabel) => `
      <section id="${id}" class="wb-card" data-mode="${modeLabel}">
        <h2>${modeLabel}</h2>
        <p>
          <button type="button" class="aui-btn" data-open-dialog>Open Dialog</button>
          <a class="website-link" href="/subpath/notes/architecture.html" data-note-id="alpha">Alpha Spec</a>
        </p>
        <div class="wb-session-host" data-session-host></div>
      </section>`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Cross-Mode Parity</title>
${ALL_STYLE_LINKS}
    <link rel="stylesheet" href="/assets/workbench/workbench.css" />
  </head>
  <body>
    <div class="wb-shell">
      <header class="wb-header"><h1>Package vs Vendor Parity</h1></header>
      <div class="wb-parity-grid">
        ${colMarkup("col-package", "package")}
        ${colMarkup("col-vendor", "vendor")}
      </div>
    </div>
    <script type="module" src="/assets/pkg/parity-pkg.js"></script>
    <script type="module" src="/assets/workbench/parity-vendor.js"></script>
  </body>
</html>`;
}

function renderNotesMainHtml() {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>OFM Static Note Workbench</title>
    <script src="/assets/peval/ui/color-scheme-bootstrap.js"></script>
    <link rel="stylesheet" href="/assets/peval/styles/tokens.css" />
    <link rel="stylesheet" href="/assets/peval/styles/base.css" />
    <link rel="stylesheet" href="/assets/peval/styles/controls.css" />
    <link rel="stylesheet" href="/assets/peval/styles/dialog.css" />
    <link rel="stylesheet" href="/assets/peval/styles/navigation.css" />
    <link rel="stylesheet" href="/assets/peval/styles/hover-preview.css" />
    <link rel="stylesheet" href="/assets/peval/styles/relationship-graph.css" />
    <link rel="stylesheet" href="/assets/workbench/workbench.css" />
  </head>
  <body class="aui-root">
    <div class="wb-shell" id="note-page-scope">
      <header class="wb-header">
        <strong>Knowledge Base (/subpath/)</strong>
        <div class="wb-nav">
          <button type="button" class="aui-btn" id="btn-toggle-theme">Toggle Theme</button>
          <button type="button" class="aui-btn" id="btn-open-note-dialog">Inspect Note</button>
          <button type="button" class="aui-btn" id="btn-swap-note">Swap Note Page</button>
        </div>
      </header>
      <div class="wb-grid-notes">
        <article id="note-article" data-note-content>
          <h1 id="h-overview">Zero-Framework UI Architecture</h1>
          <p>
            Static Markdown notes remain 100% readable without JavaScript and enhance
            progressively when behavioral controllers attach. Explore
            <a class="website-link" href="/subpath/notes/architecture.html" data-note-id="architecture">Architecture</a>
            and
            <a class="website-link" href="/subpath/notes/tokens.html" data-note-id="tokens">Design Tokens</a>.
          </p>
          <div id="movable-callout" class="wb-card">
            <strong>Movable Metadata Block:</strong> Adopted into native dialog while open and restored in-place on close.
          </div>
          <h2 id="h-layers">Layer &amp; Focus Contracts</h2>
          <p>Topmost dismissible layers isolate Escape and outside-pointer dismissal cleanly.</p>
          <h2 id="h-graph">Bounded Graph &amp; Previews</h2>
          <p>Force simulation runs in O(N + E) per tick with idle rAF termination.</p>
        </article>
        <aside class="wb-sidebar">
          <section class="wb-card">
            <h3>Outline</h3>
            <nav data-outline aria-label="Outline">
              <ul>
                <li><a data-outline-link href="#h-overview">Zero-Framework UI Architecture</a></li>
                <li><a data-outline-link href="#h-layers">Layer &amp; Focus Contracts</a></li>
                <li><a data-outline-link href="#h-graph">Bounded Graph &amp; Previews</a></li>
              </ul>
            </nav>
          </section>
          <section class="wb-card">
            <h3>Relationship Graph</h3>
            <div data-local-graph data-current-note-id="index">
              <details data-graph-fallback open>
                <summary>Connected Notes (2)</summary>
                <ul>
                  <li><a href="/subpath/notes/architecture.html">Architecture</a></li>
                  <li><a href="/subpath/notes/tokens.html">Design Tokens</a></li>
                </ul>
              </details>
              <template data-local-graph-data>
                <span data-graph-node data-node-id="index" data-node-title="Index" data-node-url="/subpath/notes.html"></span>
                <span data-graph-node data-node-id="architecture" data-node-title="Architecture" data-node-url="/subpath/notes/architecture.html"></span>
                <span data-graph-node data-node-id="tokens" data-node-title="Design Tokens" data-node-url="/subpath/notes/tokens.html"></span>
                <span data-graph-edge data-edge-source="index" data-edge-target="architecture" data-edge-kind="link"></span>
                <span data-graph-edge data-edge-source="architecture" data-edge-target="tokens" data-edge-kind="link"></span>
              </template>
            </div>
          </section>
          <section class="wb-card">
            <h3>Backlinks</h3>
            <div data-backlinks>
              <p>2 linked references.</p>
            </div>
          </section>
        </aside>
      </div>
    </div>
    <script type="module" src="/assets/workbench/notes-app.js"></script>
  </body>
</html>`;
}

function renderLinkedNoteHtml(id) {
  if (id === "architecture") {
    return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Architecture</title></head>
  <body>
    <article data-note-content>
      <h1>Architecture</h1>
      <p>Four behavioral packages plus source-copy recipes. Nested reference to <a class="website-link" href="/subpath/notes/tokens.html" data-note-id="tokens">Design Tokens</a>.</p>
    </article>
  </body>
</html>`;
  }
  return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Design Tokens</title></head>
  <body>
    <article data-note-content>
      <h1>Design Tokens</h1>
      <p>CSS <code>light-dark()</code> semantic tokens scoped under <code>@layer aui.tokens</code>.</p>
    </article>
  </body>
</html>`;
}

const NOTES_CATALOG = {
  index: {
    id: "index",
    title: "Zero-Framework UI Architecture",
    url: "/subpath/notes.html",
    preview: "Progressive enhancement over static Markdown.",
  },
  architecture: {
    id: "architecture",
    title: "Architecture",
    url: "/subpath/notes/architecture.html",
    description: "Package boundaries & layer rules",
    preview: "Four behavioral packages plus source-copy recipes.",
  },
  tokens: {
    id: "tokens",
    title: "Design Tokens",
    url: "/subpath/notes/tokens.html",
    description: "CSS cascade layers & color-scheme",
    preview: "CSS light-dark() semantic tokens scoped under @layer aui.tokens.",
  },
};

function renderMcpHtml(viewKind) {
  const controls =
    viewKind === "panel"
      ? `
        <div class="wb-nav">
          <button type="button" class="aui-btn" id="btn-sim-switch-codex">Switch to Codex</button>
          <button type="button" class="aui-btn" id="btn-sim-codex-utf16">Append UTF-16 Slice</button>
          <button type="button" class="aui-btn" id="btn-sim-codex-omitted">Simulate turnsOmitted</button>
          <button type="button" class="aui-btn" id="btn-sim-codex-epoch">Simulate Epoch Reset</button>
        </div>`
      : "";
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>SEP-1865 MCP ${viewKind === "card" ? "Card" : "Panel"}</title>
${ALL_STYLE_LINKS}
    <link rel="stylesheet" href="/assets/workbench/workbench.css" />
  </head>
  <body data-mcp-view="${viewKind}">
    <div class="wb-shell">
      <header class="wb-header">
        <h1>SEP-1865 MCP ${viewKind === "card" ? "Inline Card" : "Sidecar Panel"}</h1>
        <span id="mcp-sim-status" class="aui-badge">ready</span>
        ${controls}
      </header>
      <div id="mcp-session-host" class="wb-session-host"></div>
    </div>
    <script type="module" src="/assets/workbench/mcp-simulator.js"></script>
  </body>
</html>`;
}

function renderWorkspaceHtml() {
  return `<!doctype html>
<html lang="zh-CN" data-theme="dark">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Psycheval 临床评测工作台</title>
${ALL_STYLE_LINKS}
    <link rel="stylesheet" href="/assets/peval/workspace.css" />
  </head>
  <body>
    <main class="workspace" id="peval-workspace">
      <header class="peval-topbar aui-root" data-aui-theme="dark">
        <strong>Psycheval 评测工作台 (Case #2026-08)</strong>
        <div class="peval-actions">
          <span id="peval-menu-status" class="aui-badge">idle</span>
          <button type="button" class="aui-btn" id="btn-peval-menu">操作菜单</button>
          <button type="button" class="aui-btn" id="btn-peval-dialog">安全说明</button>
          <button type="button" class="aui-btn aui-btn--primary" id="open-copilot-drawer">打开评测助手</button>
        </div>
      </header>
      <section class="peval-section" data-aui-theme="dark">
        <div id="peval-tabs"></div>
      </section>
      <section class="peval-section" data-aui-theme="dark">
        <div id="peval-choice-grid"></div>
      </section>
      <section class="peval-tall-spacer">
        评测长表单滚动区域（用于验证 .workspace 容器滚动条宽度补偿与顶层抽屉锁定）。
      </section>
    </main>
    <script type="module" src="/assets/peval/workspace-app.js"></script>
  </body>
</html>`;
}

function attachMockAcpWebSocket(wss) {
  let sessionCounter = 0;

  wss.on("connection", (ws) => {
    let nextReqId = 500;
    const pendingClientResponses = new Map();
    const activeTimersBySession = new Map();
    const configBySession = new Map();

    const sendJson = (payload) => {
      if (ws.readyState === 1) {
        ws.send(JSON.stringify(payload));
      }
    };

    const requestFromClient = (method, params) =>
      new Promise((resolveReq) => {
        const id = nextReqId++;
        pendingClientResponses.set(id, resolveReq);
        sendJson({ jsonrpc: "2.0", id, method, params });
      });

    const clearSessionTimer = (sid) => {
      const t = activeTimersBySession.get(sid);
      if (t) {
        clearInterval(t);
        activeTimersBySession.delete(sid);
      }
    };

    ws.on("close", () => {
      for (const sid of [...activeTimersBySession.keys()]) {
        clearSessionTimer(sid);
      }
      pendingClientResponses.clear();
    });

    ws.on("message", async (raw, isBinary) => {
      if (isBinary) {
        ws.close(1003, "Binary frames unsupported");
        return;
      }
      let msg;
      try {
        msg = JSON.parse(raw.toString("utf8"));
      } catch {
        return;
      }

      // Client response to server-initiated request (e.g. session/request_permission)
      if (
        msg &&
        typeof msg.id === "number" &&
        !("method" in msg) &&
        pendingClientResponses.has(msg.id)
      ) {
        const resolver = pendingClientResponses.get(msg.id);
        pendingClientResponses.delete(msg.id);
        resolver(msg.result);
        return;
      }

      const method = msg?.method;
      const params = msg?.params ?? {};
      const id = msg?.id;

      if (method === "session/cancel") {
        const sid = String(params.sessionId ?? "");
        clearSessionTimer(sid);
        sendJson({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: sid,
            update: { sessionUpdate: "state_update", state: "idle" },
          },
        });
        return;
      }

      if (id === undefined) return;

      if (method === "initialize") {
        sendJson({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: 2,
            info: { name: "psycheval-copilot", version: "2.0.0" },
            capabilities: {
              session: { close: {}, prompt: { image: {} } },
            },
          },
        });
        return;
      }

      if (method === "session/new") {
        sessionCounter += 1;
        const sessionId = `peval-sess-${sessionCounter}`;
        const opts = [
          {
            configId: "mode",
            name: "模式",
            type: "select",
            currentValue: "balanced",
            options: [
              { value: "balanced", name: "均衡" },
              { value: "rigorous", name: "严谨" },
            ],
          },
        ];
        configBySession.set(sessionId, opts);
        sendJson({
          jsonrpc: "2.0",
          id,
          result: { sessionId, configOptions: opts },
        });
        return;
      }

      if (method === "session/close") {
        clearSessionTimer(String(params.sessionId ?? ""));
        sendJson({ jsonrpc: "2.0", id, result: {} });
        return;
      }

      if (method === "session/set_config_option") {
        const sid = String(params.sessionId ?? "");
        const opts = (configBySession.get(sid) ?? []).map((o) =>
          o.configId === params.configId
            ? { ...o, currentValue: params.value }
            : o,
        );
        configBySession.set(sid, opts);
        sendJson({ jsonrpc: "2.0", id, result: { configOptions: opts } });
        return;
      }

      if (method === "session/prompt") {
        const sid = String(params.sessionId ?? "");
        const blocks = Array.isArray(params.prompt) ? params.prompt : [];
        const text = blocks
          .filter((b) => b && b.type === "text")
          .map((b) => b.text)
          .join("");
        const imageCount = blocks.filter((b) => b && b.type === "image").length;

        // Acknowledge prompt RPC immediately per ACP v2
        sendJson({ jsonrpc: "2.0", id, result: {} });

        if (text.includes("slow-stream")) {
          let step = 0;
          const timer = setInterval(() => {
            step += 1;
            sendJson({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: sid,
                update: {
                  sessionUpdate: "agent_message_chunk",
                  messageId: `msg-slow-${sid}`,
                  content: { type: "text", text: `流式分析片段 ${step}… ` },
                },
              },
            });
            if (step >= 40) {
              clearSessionTimer(sid);
              sendJson({
                jsonrpc: "2.0",
                method: "session/update",
                params: {
                  sessionId: sid,
                  update: { sessionUpdate: "state_update", state: "idle" },
                },
              });
            }
          }, 45);
          activeTimersBySession.set(sid, timer);
          return;
        }

        if (text.includes("need-approval")) {
          const res = await requestFromClient("session/request_permission", {
            sessionId: sid,
            title: "读取受试者量表记录",
            options: [
              { optionId: "allow", name: "允许本次", kind: "allow_once" },
              { optionId: "deny", name: "拒绝", kind: "reject_once" },
            ],
          });
          const approved =
            res?.outcome?.outcome === "selected" &&
            res?.outcome?.optionId === "allow";
          sendJson({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: sid,
              update: {
                sessionUpdate: "agent_message_chunk",
                messageId: `msg-perm-${sid}`,
                content: {
                  type: "text",
                  text: approved
                    ? "已获授权并完成量表分析。"
                    : "已按用户指示取消读取。",
                },
              },
            },
          });
          sendJson({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: sid,
              update: { sessionUpdate: "state_update", state: "idle" },
            },
          });
          return;
        }

        sendJson({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "agent_thought_chunk",
              messageId: `th-${sid}-${Date.now()}`,
              content: { type: "text", text: "正在核对量表与附件信息…" },
            },
          },
        });
        const tcId = `tc-${Date.now()}`;
        sendJson({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "tool_call",
              toolCallId: tcId,
              title: "读取当前量表得分",
              kind: "read",
              status: "in_progress",
            },
          },
        });
        sendJson({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: tcId,
              status: "completed",
              content: [
                {
                  type: "content",
                  content: { type: "text", text: "PHQ-9: 14 (中度)" },
                },
              ],
            },
          },
        });
        sendJson({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "agent_message_chunk",
              messageId: `msg-${sid}-${Date.now()}`,
              content: {
                type: "text",
                text: `评测摘要：已接收 **${imageCount}** 张图片附件。输入内容：${text}`,
              },
            },
          },
        });
        sendJson({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: sid,
            update: { sessionUpdate: "state_update", state: "idle" },
          },
        });
      }
    });
  });
}

function contentTypeFor(filePath) {
  switch (extname(filePath)) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".json":
    case ".map":
      return "application/json; charset=utf-8";
    default:
      return "application/octet-stream";
  }
}

async function serveStaticFile(res, baseDir, relPath) {
  const target = resolve(baseDir, relPath);
  if (target !== baseDir && !target.startsWith(`${baseDir}${sep}`)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }
  const bytes = await readFile(target);
  res.writeHead(200, {
    "Content-Type": contentTypeFor(target),
    "Cache-Control": "no-store",
  });
  res.end(bytes);
}

export async function startWorkbenchServer(options = {}) {
  const host =
    typeof options.host === "string" && options.host.trim()
      ? options.host
      : "127.0.0.1";
  const requestedPort = Number(options.port ?? 4173);
  const strictPort = Boolean(options.strictPort);
  const liveConfig = options.liveConfig ?? null;

  if (options.eagerPrepare) {
    await ensureServerWorkbenchPrepared();
  }

  const wss = new WebSocketServer({ noServer: true });
  attachMockAcpWebSocket(wss);

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const p = url.pathname;

      if (p === "/" || p === "/index.html") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Security-Policy": INDEX_CSP,
        });
        res.end(renderIndexHtml(liveConfig));
        return;
      }

      if (p === "/parity.html") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Security-Policy": MCP_CSP,
        });
        res.end(renderParityHtml());
        return;
      }

      if (p === "/subpath/notes.html") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Security-Policy": NOTES_CSP,
        });
        res.end(renderNotesMainHtml());
        return;
      }

      if (p === "/subpath/notes/architecture.html") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Security-Policy": NOTES_CSP,
        });
        res.end(renderLinkedNoteHtml("architecture"));
        return;
      }

      if (p === "/subpath/notes/tokens.html") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Security-Policy": NOTES_CSP,
        });
        res.end(renderLinkedNoteHtml("tokens"));
        return;
      }

      if (p === "/subpath/notes/catalog.json") {
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(JSON.stringify(NOTES_CATALOG));
        return;
      }

      if (p === "/card.html") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Security-Policy": MCP_CSP,
        });
        res.end(renderMcpHtml("card"));
        return;
      }

      if (p === "/panel.html") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Security-Policy": MCP_CSP,
        });
        res.end(renderMcpHtml("panel"));
        return;
      }

      if (p === "/workspace.html") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Security-Policy": PSYCHEVAL_CSP,
        });
        res.end(renderWorkspaceHtml());
        return;
      }

      if (p === "/assets/peval/workspace.css") {
        await serveStaticFile(res, CLIENT_DIR, "workspace.css");
        return;
      }

      if (p === "/assets/peval/workspace-app.js") {
        await serveStaticFile(res, CLIENT_DIR, "workspace-app.js");
        return;
      }

      if (p.startsWith("/assets/peval/")) {
        await ensureServerWorkbenchPrepared();
        try {
          await serveStaticFile(res, PEVAL_ROOT, p.slice(1));
        } catch (err) {
          if (err && err.code === "ENOENT") {
            serverPreparedPromise = null;
            await ensureServerWorkbenchPrepared();
            await serveStaticFile(res, PEVAL_ROOT, p.slice(1));
          } else {
            throw err;
          }
        }
        return;
      }

      if (p.startsWith("/assets/pkg/")) {
        await ensureServerWorkbenchPrepared();
        const rel = p.slice("/assets/pkg/".length);
        try {
          await serveStaticFile(res, PKG_OUT_DIR, rel);
        } catch (err) {
          if (err && err.code === "ENOENT") {
            serverPreparedPromise = null;
            await ensureServerWorkbenchPrepared();
            await serveStaticFile(res, PKG_OUT_DIR, rel);
          } else {
            throw err;
          }
        }
        return;
      }

      if (p.startsWith("/assets/workbench/")) {
        await serveStaticFile(
          res,
          CLIENT_DIR,
          p.slice("/assets/workbench/".length),
        );
        return;
      }

      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
    } catch {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
    }
  });

  server.on("upgrade", (req, socket, head) => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    if (pathname !== "/acp/ws") {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

  const listenOn = (candidatePort) =>
    new Promise((resolveListen, rejectListen) => {
      const onError = (err) => {
        server.off("listening", onListening);
        rejectListen(err);
      };
      const onListening = () => {
        server.off("error", onError);
        resolveListen();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(candidatePort, host);
    });

  let portToTry = requestedPort;
  while (true) {
    try {
      await listenOn(portToTry);
      break;
    } catch (err) {
      if (!strictPort && err && err.code === "EADDRINUSE" && portToTry > 0) {
        portToTry += 1;
        continue;
      }
      throw err;
    }
  }

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : portToTry;
  const displayHost = host.includes(":") ? `[${host}]` : host;
  const url = `http://${displayHost}:${actualPort}/`;

  return {
    server,
    url,
    port: actualPort,
    async close() {
      for (const client of wss.clients) {
        client.terminate();
      }
      await new Promise((r) => wss.close(() => r()));
      await new Promise((r) => server.close(() => r()));
    },
  };
}

function parseCliArgs(argv) {
  let host = "127.0.0.1";
  let port = Number(process.env.PORT ?? 4173);
  let strictPort = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--") continue;
    if (a === "--host" && argv[i + 1]) {
      host = argv[++i];
    } else if (a.startsWith("--host=")) {
      host = a.slice("--host=".length);
    } else if (a === "--port" && argv[i + 1]) {
      port = Number(argv[++i]);
    } else if (a.startsWith("--port=")) {
      port = Number(a.slice("--port=".length));
    } else if (a === "--strictPort") {
      strictPort = true;
    }
  }
  return { host, port, strictPort };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const opts = parseCliArgs(process.argv.slice(2));
  const running = await startWorkbenchServer(opts);
  console.log(`  ➜  Local:   ${running.url}`);
  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.once(sig, () => {
      void running.close().then(() => process.exit(0));
    });
  }
}
