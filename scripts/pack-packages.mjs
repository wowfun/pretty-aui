import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PUBLISHABLE_PACKAGES = [
  { slug: "core", dir: "packages/core", name: "@pretty-aui/core" },
  { slug: "wikilink", dir: "packages/wikilink", name: "@pretty-aui/wikilink" },
  { slug: "session", dir: "packages/session", name: "@pretty-aui/session" },
  { slug: "acp", dir: "packages/acp", name: "@pretty-aui/acp" },
  { slug: "cli", dir: "packages/cli", name: "pretty-aui" },
];

export function tarballFilename(packageName, version) {
  return `${packageName.replace(/^@/, "").replace("/", "-")}-${version}.tgz`;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const rootManifest = JSON.parse(await readFile("package.json", "utf8"));
  assert.equal(rootManifest.name, "pretty-aui-workspace");
  assert.equal(rootManifest.private, true);
  const expectedVersion = rootManifest.version;
  assert.equal(typeof expectedVersion, "string");

  const output = resolve(".local/package");
  await rm(output, { recursive: true, force: true });
  await mkdir(output, { recursive: true });

  for (const pkg of PUBLISHABLE_PACKAGES) {
    const manifest = JSON.parse(
      await readFile(resolve(pkg.dir, "package.json"), "utf8"),
    );
    assert.equal(manifest.name, pkg.name);
    assert.equal(
      manifest.version,
      expectedVersion,
      `Version mismatch in ${pkg.dir}/package.json: expected ${expectedVersion}, got ${manifest.version}`,
    );
    runPnpm(["pack", "--pack-destination", output], resolve(pkg.dir));
  }
  console.log(
    `Packed ${PUBLISHABLE_PACKAGES.length} tarballs (v${expectedVersion}) into .local/package`,
  );
}

function runPnpm(args, cwd) {
  if (process.env.npm_execpath && process.env.npm_execpath.includes("pnpm")) {
    execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
      cwd,
      stdio: "inherit",
    });
    return;
  }
  execFileSync(process.platform === "win32" ? "pnpm.cmd" : "pnpm", args, {
    cwd,
    stdio: "inherit",
  });
}
