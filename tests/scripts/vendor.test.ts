// @vitest-environment node
import { spawnSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

let root: string, source: string, target: string, cli: string;
const notice = "THIRD_PARTY_LICENSES.txt";
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pretty-aui-vendor-"));
  source = join(root, "pkg/dist/standalone");
  target = join(root, "site/assets");
  cli = join(root, "pkg/bin/pretty-aui.mjs");
  await mkdir(join(source, "chunks"), { recursive: true });
  await mkdir(join(root, "pkg/bin"));
  await copyFile("bin/pretty-aui.mjs", cli);
  for (const [path, text] of Object.entries({
    [notice]: "pretty-aui standalone third-party licenses\n",
    LICENSE: "MIT",
    "pretty-aui.js": "import './chunks/old.js';",
    "pretty-aui.js.map": "{}",
    "chunks/old.js": "//# sourceMappingURL=old.js.map\n",
    "chunks/old.js.map": '{"version":3,"file":"old.js","sources":["src/a.ts"]}',
  }))
    await writeFile(join(source, path), text);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
function run(...args: string[]) {
  return spawnSync(process.execPath, [cli, "vendor", ...args], {
    encoding: "utf8",
  });
}
it("reports exact drift, updates the whole tree and never rewrites identical files", async () => {
  expect(run(target, "--check").status).toBe(1);
  await expect(stat(target)).rejects.toMatchObject({ code: "ENOENT" });
  expect(run(target).status).toBe(0);
  await utimes(join(target, "LICENSE"), 1000, 1000);
  const before = await stat(join(target, "LICENSE"));
  expect(run(target).status).toBe(0);
  expect((await stat(join(target, "LICENSE"))).mtimeMs).toBe(before.mtimeMs);
  await rm(join(source, "chunks/old.js"));
  await rm(join(source, "chunks/old.js.map"));
  await writeFile(join(source, "pretty-aui.js"), "export {};");
  await rm(join(target, "LICENSE"));
  const check = run(target, "--check");
  expect(check.status).toBe(1);
  expect(check.stderr).toContain("extra chunks/old.js");
  expect(check.stderr).toContain("missing LICENSE");
  expect(check.stderr).toContain("changed pretty-aui.js");
  expect(run(target).status).toBe(0);
  expect(run(target, "--check").status).toBe(0);
});
it("resumes an interrupted first write and refuses foreign files before modifying anything", async () => {
  await mkdir(target, { recursive: true });
  await writeFile(
    join(
      target,
      ".pretty-aui-9999999-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.tmp",
    ),
    "partial",
  );
  expect(run(target).status).toBe(0);
  await writeFile(join(target, "pretty-aui.js"), "old");
  await writeFile(join(target, "chunks/host.js"), "host content");
  expect(run(target).status).toBe(1);
  expect(await readFile(join(target, "pretty-aui.js"), "utf8")).toBe("old");
  expect(await readFile(join(target, "chunks/host.js"), "utf8")).toBe(
    "host content",
  );
});
it("rejects overlapping, linked and unrelated destinations", async () => {
  expect(run(source).status).toBe(1);
  expect(run(join(source, "nested")).status).toBe(1);
  expect(run(root).status).toBe(1);
  expect(run(target, "--unknown").status).toBe(2);
  await mkdir(target, { recursive: true });
  await writeFile(join(target, "LICENSE"), "someone else's license");
  expect(run(target).status).toBe(1);
  const alias = join(root, "alias");
  await symlink(
    target,
    alias,
    process.platform === "win32" ? "junction" : "dir",
  );
  expect(run(join(alias, "export")).status).toBe(1);
  await expect(stat(join(target, "export"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});
