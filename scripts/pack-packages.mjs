import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PUBLISHABLE_PACKAGES = [
  { slug: "design", dir: "packages/design", name: "@pretty-aui/design" },
  { slug: "core", dir: "packages/core", name: "@pretty-aui/core" },
  { slug: "wikilink", dir: "packages/wikilink", name: "@pretty-aui/wikilink" },
  { slug: "session", dir: "packages/session", name: "@pretty-aui/session" },
  { slug: "acp", dir: "packages/acp", name: "@pretty-aui/acp" },
  { slug: "cli", dir: "packages/cli", name: "@pretty-aui/cli" },
];

export function tarballFilename(packageName, version) {
  return `${packageName.replace(/^@/, "").replace("/", "-")}-${version}.tgz`;
}

export function parseSha256Sums(sumsText) {
  return new Map(
    String(sumsText)
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [hash, file] = line.trim().split(/\s+/, 2);
        return [file, hash];
      }),
  );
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

  const digestEntries = [];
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
    const filename = tarballFilename(pkg.name, expectedVersion);
    const bytes = await readFile(join(output, filename));
    const digest = createHash("sha256").update(bytes).digest("hex");
    digestEntries.push({ filename, digest });
  }

  digestEntries.sort((a, b) => a.filename.localeCompare(b.filename));
  await writeFile(
    join(output, "SHA256SUMS.txt"),
    `${digestEntries.map((e) => `${e.digest}  ${e.filename}`).join("\n")}\n`,
    "utf8",
  );

  console.log(
    `Packed ${PUBLISHABLE_PACKAGES.length} tarballs (v${expectedVersion}) + SHA256SUMS.txt into .local/package`,
  );
}

export function runPnpm(args, cwd) {
  const execPath = process.env.npm_execpath;
  if (execPath && execPath.includes("pnpm")) {
    if (/\.(?:c|m)?js$/i.test(execPath)) {
      execFileSync(process.execPath, [execPath, ...args], {
        cwd,
        stdio: "inherit",
      });
      return;
    }
    if (process.platform !== "win32") {
      execFileSync(execPath, args, {
        cwd,
        stdio: "inherit",
      });
      return;
    }
  }
  execFileSync(process.platform === "win32" ? "pnpm.cmd" : "pnpm", args, {
    cwd,
    stdio: "inherit",
  });
}
