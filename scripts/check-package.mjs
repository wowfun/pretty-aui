import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { PUBLISHABLE_PACKAGES, tarballFilename } from "./pack-packages.mjs";

const rootManifest = JSON.parse(await readFile("package.json", "utf8"));
assert.equal(rootManifest.name, "pretty-aui-workspace");
assert.equal(rootManifest.private, true);
const version = rootManifest.version;

const output = resolve(".local/package");
await mkdir(resolve(".local"), { recursive: true });
const unpackedRoot = await mkdtemp(resolve(".local/package-check-"));

try {
  for (const pkg of PUBLISHABLE_PACKAGES) {
    const filename = tarballFilename(pkg.name, version);
    const tarball = join(output, filename);
    const pkgSourceDir = resolve(pkg.dir);

    const expected = new Set(["package.json", "README.md", "LICENSE"]);
    if (pkg.slug === "cli") {
      expected.add("bin/pretty-aui.mjs");
      expected.add("THIRD_PARTY_NOTICES.md");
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

    const members = execFileSync("tar", ["-tzf", tarball], { encoding: "utf8" })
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
    execFileSync("tar", ["-xzf", tarball, "-C", destDir]);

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

    if (pkg.slug === "core" || pkg.slug === "cli") {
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

    for (const args of [
      ["publint", tarball],
      [
        "attw",
        tarball,
        "--no-definitely-typed",
        "--profile",
        "esm-only",
        "--quiet",
      ],
    ]) {
      runPnpmExec(args);
    }

    console.log(`verified ${filename}`);
  }

  execFileSync(process.execPath, ["scripts/check-dist.mjs", unpackedRoot], {
    stdio: "inherit",
  });
} finally {
  await rm(unpackedRoot, { recursive: true, force: true });
}

function runPnpmExec(args) {
  if (process.env.npm_execpath && process.env.npm_execpath.includes("pnpm")) {
    execFileSync(
      process.execPath,
      [process.env.npm_execpath, "exec", ...args],
      { stdio: "inherit" },
    );
    return;
  }
  execFileSync(
    process.platform === "win32" ? "pnpm.cmd" : "pnpm",
    ["exec", ...args],
    { stdio: "inherit" },
  );
}
