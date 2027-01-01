import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const host = "127.0.0.1";
const port = Number(process.env.PRETTY_AUI_DIST_TEST_PORT ?? 4174);
const root = resolve(
  process.env.PRETTY_AUI_DIST_ROOT ??
    fileURLToPath(new URL("../packages/cli/dist/vendor", import.meta.url)),
);

const FIXTURE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <link rel="icon" href="data:," />
    <title>Vendored Browser ESM Verification</title>
  </head>
  <body>
    <pre id="dist-status">loading</pre>
    <script type="module" src="/__dist-verify.js"></script>
  </body>
</html>`;

const FIXTURE_JS = `const out = document.getElementById("dist-status");
try {
  const [allMod, coreMod, wikiMod, sessMod, acpMod, httpMod] = await Promise.all([
    import("/pretty-aui.js"),
    import("/core.js"),
    import("/wikilink.js"),
    import("/session.js"),
    import("/acp.js"),
    import("/acp-http.js"),
  ]);

  const store = sessMod.createConversationStore();
  const sk = store.createSession({ remoteSessionId: "dist-1", title: "Dist Check" });
  const parsed = wikiMod.scanWikilinks("Link to [[Alpha|Alpha Note]]");
  const bag = coreMod.createDisposeBag();
  bag.destroy();

  const summary = {
    ok: true,
    jitless: Boolean(globalThis.__zod_globalConfig?.jitless),
    zodInitFlag: acpMod.ZOD_JITLESS_INITIALIZED === true,
    hasAcpController: typeof acpMod.createAcpController === "function",
    hasHttpConnector: typeof httpMod.createStreamableHttpConnector === "function",
    hasRootBarrel: typeof allMod.createAcpController === "function",
    sessionKey: sk,
    wikilinkTarget: parsed.wikilinks[0]?.target ?? null,
  };
  document.body.dataset.distVerified = String(
    summary.ok &&
      summary.jitless &&
      summary.zodInitFlag &&
      summary.hasAcpController &&
      summary.hasHttpConnector &&
      summary.hasRootBarrel &&
      summary.wikilinkTarget === "Alpha",
  );
  out.textContent = JSON.stringify(summary, null, 2);
} catch (err) {
  document.body.dataset.distVerified = "false";
  out.textContent = err instanceof Error ? (err.stack || err.message) : String(err);
}
`;

const server = createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    if (pathname === "/") {
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy":
          "default-src 'none'; script-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'",
      });
      response.end(FIXTURE_HTML);
      return;
    }
    if (pathname === "/favicon.ico") {
      response.writeHead(204, { "Cache-Control": "no-store" });
      response.end();
      return;
    }
    if (pathname === "/__dist-verify.js") {
      response.writeHead(200, {
        "Content-Type": "text/javascript; charset=utf-8",
        "Cache-Control": "no-store",
      });
      response.end(FIXTURE_JS);
      return;
    }

    const filePath = resolve(root, `.${pathname}`);
    if (filePath !== root && !filePath.startsWith(`${root}${sep}`)) {
      respond(response, 403, "Forbidden");
      return;
    }
    const metadata = await stat(filePath);
    if (!metadata.isFile()) throw new Error("Not a file");
    response.writeHead(200, {
      "Content-Type": contentType(filePath),
      "Cache-Control": "no-store",
    });
    const stream = createReadStream(filePath);
    stream.on("error", (error) => response.destroy(error));
    stream.pipe(response);
  } catch {
    respond(response, 404, "Not found");
  }
});

server.listen(port, host, () => {
  console.log(`pretty-aui dist fixture: http://${host}:${port}/`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => server.close(() => process.exit(0)));
}

function respond(response, status, body) {
  response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  response.end(body);
}

function contentType(filePath) {
  switch (extname(filePath)) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".map":
    case ".json":
      return "application/json; charset=utf-8";
    default:
      return "application/octet-stream";
  }
}
