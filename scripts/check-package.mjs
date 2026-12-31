import assert from "node:assert/strict";
import { execFile as execFileCb, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { publint } from "publint";
import { formatMessage } from "publint/utils";
import { PUBLISHABLE_PACKAGES, tarballFilename } from "./pack-packages.mjs";

const execFileAsync = promisify(execFileCb);

const require = createRequire(import.meta.url);
const attwBin = join(
  dirname(require.resolve("@arethetypeswrong/cli/package.json")),
  "dist/index.js",
);

const rootManifest = JSON.parse(await readFile("package.json", "utf8"));
assert.equal(rootManifest.name, "pretty-aui-workspace");
assert.equal(rootManifest.private, true);
const version = rootManifest.version;
const isPrerelease = version.includes("-");
const rootThirdPartyNotices = await readFile("THIRD_PARTY_NOTICES.md", "utf8");

const output = resolve(".local/package");
const sumsFile = await readFile(join(output, "SHA256SUMS.txt"), "utf8");
const recordedSums = new Map(
  sumsFile
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [hash, file] = line.trim().split(/\s+/, 2);
      return [file, hash];
    }),
);
assert.equal(
  recordedSums.size,
  PUBLISHABLE_PACKAGES.length,
  "SHA256SUMS.txt entry count mismatch",
);

await mkdir(resolve(".local"), { recursive: true });
const unpackedRoot = await mkdtemp(resolve(".local/package-check-"));

try {
  let pkgCursor = 0;
  const verifyOnePackage = async (pkg) => {
    const filename = tarballFilename(pkg.name, version);
    const tarball = join(output, filename);
    const recordedDigest = recordedSums.get(filename);
    assert(
      typeof recordedDigest === "string" &&
        /^[0-9a-f]{64}$/.test(recordedDigest),
      `Missing or invalid SHA-256 entry for ${filename} in SHA256SUMS.txt`,
    );
    const actualDigest = createHash("sha256")
      .update(await readFile(tarball))
      .digest("hex");
    assert.equal(
      actualDigest,
      recordedDigest,
      `SHA-256 mismatch for ${filename}: expected ${recordedDigest}, got ${actualDigest}`,
    );

    const pkgSourceDir = resolve(pkg.dir);

    const expected = new Set([
      "package.json",
      "README.md",
      "LICENSE",
      "THIRD_PARTY_NOTICES.md",
    ]);
    if (pkg.slug === "cli") {
      expected.add("bin/pretty-aui.mjs");
    }
    for (const entry of await readdir(join(pkgSourceDir, "dist"), {
      recursive: true,
      withFileTypes: true,
    })) {
      if (entry.isFile()) {
        const rel = relative(
          pkgSourceDir,
          join(entry.parentPath, entry.name),
        ).replaceAll("\\", "/");
        expected.add(rel);
      }
    }

    // Explicit artifact guards so missing emitter outputs cannot silently pass dynamic dist enumeration
    if (pkg.slug === "design") {
      for (const requiredFile of [
        "dist/index.js",
        "dist/index.d.ts",
        "dist/tokens.light.dtcg.json",
        "dist/tokens.dark.dtcg.json",
        "dist/tokens.resolver.json",
        "dist/normalized-tokens.json",
      ]) {
        assert(
          expected.has(requiredFile),
          `Missing required design artifact "${requiredFile}" in @pretty-aui/design`,
        );
      }
    } else if (pkg.slug === "cli") {
      for (const requiredFile of [
        "dist/registry/targets.json",
        "dist/registry/THIRD_PARTY_NOTICES.md",
        "dist/registry/targets/web-dom/manifest.json",
        "dist/registry/targets/web-dom/styles/tokens.css",
      ]) {
        assert(
          expected.has(requiredFile),
          `Missing required CLI registry artifact "${requiredFile}" in @pretty-aui/cli`,
        );
      }
    }

    const { stdout: tarListOut } = await execFileAsync(
      "tar",
      ["-tzf", filename],
      {
        cwd: output,
        encoding: "utf8",
      },
    );
    const members = tarListOut
      .trim()
      .split(/\r?\n/)
      .map((entry) => {
        assert(entry.startsWith("package/") && !entry.includes("../"), entry);
        return entry.slice(8);
      });

    assert.deepEqual(
      members.sort(),
      [...expected].sort(),
      `Unexpected tarball contents for ${pkg.name}`,
    );

    const destDir = join(unpackedRoot, pkg.slug);
    await mkdir(destDir, { recursive: true });
    await execFileAsync("tar", ["-xzf", filename, "-C", destDir], {
      cwd: output,
    });

    const packedNotices = await readFile(
      join(destDir, "package", "THIRD_PARTY_NOTICES.md"),
      "utf8",
    );
    assert.equal(
      packedNotices,
      rootThirdPartyNotices,
      `THIRD_PARTY_NOTICES.md drift in ${filename}`,
    );

    const packedManifestText = await readFile(
      join(destDir, "package", "package.json"),
      "utf8",
    );
    assert.doesNotMatch(
      packedManifestText,
      /workspace:/,
      `Unresolved workspace specifier in ${filename}`,
    );
    const packedManifest = JSON.parse(packedManifestText);
    assert.equal(packedManifest.name, pkg.name);
    assert.equal(packedManifest.version, version);
    assert.equal(packedManifest.peerDependencies, undefined);
    assert.equal(
      packedManifest.repository?.url,
      "git+https://github.com/wowfun/pretty-aui.git",
      `Invalid or missing repository.url in ${filename}`,
    );
    assert.equal(
      packedManifest.repository?.directory,
      pkg.dir,
      `Invalid or missing repository.directory in ${filename}`,
    );

    const pubTag = packedManifest.publishConfig?.tag;
    assert(
      typeof pubTag === "string" && pubTag.length > 0,
      `Missing publishConfig.tag in ${filename}`,
    );
    if (isPrerelease) {
      assert.notEqual(
        pubTag,
        "latest",
        `SemVer prerelease "${version}" in ${filename} must not target npm dist-tag "latest" (got "${pubTag}")`,
      );
    }

    if (pkg.slug === "design" || pkg.slug === "core" || pkg.slug === "cli") {
      assert.deepEqual(packedManifest.dependencies ?? {}, {});
    } else if (pkg.slug === "wikilink" || pkg.slug === "session") {
      assert.deepEqual(packedManifest.dependencies, {
        "@pretty-aui/core": version,
      });
    } else if (pkg.slug === "acp") {
      assert.deepEqual(Object.keys(packedManifest.dependencies ?? {}).sort(), [
        "@agentclientprotocol/sdk",
        "@pretty-aui/session",
        "zod",
      ]);
      assert.equal(packedManifest.dependencies["@pretty-aui/session"], version);
      assert.deepEqual(packedManifest.sideEffects, ["./dist/zod-csp-init.js"]);
    }

    const lintResult = await publint({
      pkgDir: join(destDir, "package"),
      pack: false,
      strict: true,
    });
    if (lintResult.messages.length > 0) {
      const formatted = lintResult.messages
        .map((msg) => formatMessage(msg, lintResult.pkg) ?? msg.code)
        .join("\n");
      assert.fail(`publint failed for ${filename}:\n${formatted}`);
    }
    await execFileAsync(process.execPath, [
      attwBin,
      tarball,
      "--no-definitely-typed",
      "--profile",
      "esm-only",
      "--quiet",
    ]);

    console.log(`verified ${filename}`);
  };

  await Promise.all(
    Array.from(
      { length: Math.min(3, PUBLISHABLE_PACKAGES.length) },
      async () => {
        while (pkgCursor < PUBLISHABLE_PACKAGES.length) {
          const pkg = PUBLISHABLE_PACKAGES[pkgCursor++];
          await verifyOnePackage(pkg);
        }
      },
    ),
  );

  execFileSync(process.execPath, ["scripts/check-dist.mjs", unpackedRoot], {
    stdio: "inherit",
  });
} finally {
  await rm(unpackedRoot, { recursive: true, force: true });
}
