import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const manifest = JSON.parse(await readFile("package.json", "utf8"));
const output = resolve(".local/package");
const filename = `${manifest.name}-${manifest.version}.tgz`;
const tarball = join(output, filename);
const unpacked = await mkdtemp(resolve(".local/package-check-"));
const commit = git("rev-parse", "HEAD").trim();
try {
  const expected = new Set(["package.json", "README.md", "LICENSE"]);
  for (const path of git("ls-files", "-z", "--", ...manifest.files).split(
    "\0",
  )) {
    if (path) expected.add(path);
  }
  for (const name of await readdir("dist", {
    recursive: true,
    withFileTypes: true,
  })) {
    if (name.isFile())
      expected.add(join(name.parentPath, name.name).replaceAll("\\", "/"));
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
    "Unexpected tarball contents",
  );
  execFileSync("tar", ["-xzf", tarball, "-C", unpacked]);
  execFileSync(
    process.execPath,
    ["scripts/check-dist.mjs", join(unpacked, "package")],
    { stdio: "inherit" },
  );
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
    execFileSync(
      process.execPath,
      [process.env.npm_execpath, "exec", ...args],
      { stdio: "inherit" },
    );
  }
  const integrity =
    "sha512-" +
    createHash("sha512")
      .update(await readFile(tarball))
      .digest("base64");
  await writeFile(
    join(output, "receipt.json"),
    JSON.stringify({ filename, commit, integrity }, null, 2) + "\n",
  );
  console.log(`${filename}  ${integrity}`);
} finally {
  await rm(unpacked, { recursive: true, force: true });
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" });
}
