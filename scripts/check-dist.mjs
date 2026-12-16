import assert from "node:assert/strict";
import { access, readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const unpackedRoot = resolve(process.argv[2]);
const JITLESS_BANNER =
  "globalThis.__zod_globalConfig ??= {}; globalThis.__zod_globalConfig.jitless = true;";

const FILE_IMPORT_GUARDS = [
  {
    slug: "core",
    suffix: "/native-dialog.js",
    forbidden: /from\s+["']\.\/(?:focus|layers|position|scrollbar)\.js["']/,
    reason:
      "native-dialog.js must stay independent of focus/layers/position/scrollbar",
  },
  {
    slug: "session",
    suffix: "/polling.js",
    forbidden: /from\s+["']\.\/(?:store|composer|tools)\.js["']/,
    reason: "polling.js must stay independent of store/composer/tools",
  },
];

// 1. Zero-ACP / Zero-SDK / Zero-React / Zero-setAttribute("style") import-graph & CSSOM checks
for (const slug of ["design", "core", "wikilink", "session"]) {
  const pkgDist = join(unpackedRoot, slug, "package", "dist");
  const files = await collectTextFiles(pkgDist, [".js", ".d.ts"]);
  assert(files.length > 0, `Expected built files in ${slug}/dist`);
  for (const [filePath, source] of files) {
    assert.doesNotMatch(
      source,
      /@pretty-aui\/acp|@agentclientprotocol\/sdk|["']zod(?:\/|["'])|["']react(?:\/|["'])|["']marked["']|dompurify/,
      `Forbidden dependency import in ${filePath}`,
    );
    assert.doesNotMatch(
      source,
      /\.setAttribute\(\s*["']style["']/i,
      `Forbidden setAttribute("style") in ${filePath}`,
    );
    for (const guard of FILE_IMPORT_GUARDS) {
      if (guard.slug === slug && filePath.endsWith(guard.suffix)) {
        assert.doesNotMatch(
          source,
          guard.forbidden,
          `${guard.reason}: ${filePath}`,
        );
      }
    }
    if (slug === "design") {
      assert.doesNotMatch(
        source,
        /@pretty-aui\/(?:core|wikilink|session|acp)/,
        `Forbidden runtime package import in design: ${filePath}`,
      );
    }
    if (slug === "session") {
      assert.doesNotMatch(
        source,
        /@pretty-aui\/wikilink/,
        `Forbidden wikilink import in session: ${filePath}`,
      );
    }
    if (slug === "wikilink") {
      assert.doesNotMatch(
        source,
        /@pretty-aui\/session/,
        `Forbidden session import in wikilink: ${filePath}`,
      );
    }
  }
}

// Verify @pretty-aui/design DTCG & normalized JSON payloads parse cleanly
const designDist = join(unpackedRoot, "design", "package", "dist");
for (const jsonName of [
  "tokens.light.dtcg.json",
  "tokens.dark.dtcg.json",
  "tokens.resolver.json",
  "normalized-tokens.json",
]) {
  const parsed = JSON.parse(await readFile(join(designDist, jsonName), "utf8"));
  assert.equal(typeof parsed, "object");
  assert.notEqual(parsed, null);
}

// 2. ACP package CSP jitless ordering & CSSOM check
const acpDist = join(unpackedRoot, "acp", "package", "dist");
for (const entryName of ["index.js", "transport.js", "http.js", "driver.js"]) {
  const entryPath = join(acpDist, entryName);
  const source = await readFile(entryPath, "utf8");
  const firstImport = source.match(/^\s*import\s+["']([^"']+)["']/m);
  assert.equal(
    firstImport?.[1],
    "./zod-csp-init.js",
    `Expected ${entryName} to import ./zod-csp-init.js before all other modules`,
  );
}
for (const [filePath, source] of await collectTextFiles(acpDist, [
  ".js",
  ".d.ts",
])) {
  assert.doesNotMatch(
    source,
    /\.setAttribute\(\s*["']style["']/i,
    `Forbidden setAttribute("style") in ${filePath}`,
  );
}

// 3. CLI & Multi-Target Registry & Vendor bundle checks
const cliPkg = join(unpackedRoot, "cli", "package");
const cliBin = await readFile(join(cliPkg, "bin", "pretty-aui.mjs"), "utf8");
assert(
  cliBin.startsWith("#!/usr/bin/env node\n"),
  "CLI binary missing shebang",
);

const cliDist = join(cliPkg, "dist");
for (const [filePath, source] of await collectTextFiles(cliDist, [
  ".js",
  ".ts",
  ".d.ts",
  ".css",
])) {
  if (!filePath.includes(`${join("dist", "vendor")}`)) {
    assert.doesNotMatch(
      source,
      /from\s+["'](?:typescript|esbuild|react|prettier)["']/,
      `Unexpected build-tool/framework import in packed CLI file ${filePath}`,
    );
  }
  assert.doesNotMatch(
    source,
    /\.setAttribute\(\s*["']style["']/i,
    `Forbidden setAttribute("style") in ${filePath}`,
  );
}

const vendorDir = join(cliDist, "vendor");
for (const requiredVendorFile of [
  "pretty-aui.js",
  "pretty-aui.js.map",
  "pretty-aui.d.ts",
  "core.js",
  "wikilink.js",
  "session.js",
  "acp.js",
  "acp-http.js",
  "LICENSE",
  "THIRD_PARTY_LICENSES.txt",
]) {
  await access(join(vendorDir, requiredVendorFile));
}

const vendorJsFiles = await collectTextFiles(vendorDir, [".js"]);
for (const [filePath, source] of vendorJsFiles) {
  await access(`${filePath}.map`);
  if (
    filePath.endsWith("pretty-aui.js") ||
    filePath.endsWith("acp.js") ||
    filePath.endsWith("acp-http.js") ||
    source.includes("__zod") ||
    source.includes("jitless") ||
    source.includes("new Function")
  ) {
    assert(
      source.startsWith(JITLESS_BANNER),
      `Vendored module ${filePath} does not begin with universal Zod jitless banner at byte 0`,
    );
  }
  const fileUrl = pathToFileURL(filePath);
  for (const match of source.matchAll(
    /(?:from\s*|import\s*\()\s*["'](\.[^"']+)["']/g,
  )) {
    await access(new URL(match[1], fileUrl));
  }
}

const targetsIndex = JSON.parse(
  await readFile(join(cliDist, "registry", "targets.json"), "utf8"),
);
assert.equal(targetsIndex.defaultTarget, "web-dom");
assert(targetsIndex.targets["web-dom"]);

const registryJsFiles = await collectTextFiles(
  join(cliDist, "registry", "targets", "web-dom", "js"),
  [".js"],
);
assert(registryJsFiles.length > 0, "Expected precompiled JSDoc .js recipes");
for (const [filePath, source] of registryJsFiles) {
  if (!filePath.endsWith("color-scheme-bootstrap.js")) {
    assert(
      source.startsWith("// @ts-check\n"),
      `Expected // @ts-check header in ${filePath}`,
    );
  }
}

console.log("Distribution & import-graph checks passed across all 6 packages.");

async function collectTextFiles(directory, extensions) {
  const results = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectTextFiles(fullPath, extensions)));
    } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
      results.push([fullPath, await readFile(fullPath, "utf8")]);
    }
  }
  return results;
}
