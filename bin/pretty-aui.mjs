#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  opendir,
  readFile,
  realpath,
  rename,
  unlink,
} from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";

const entry = "pretty-aui.js";
const notice = "THIRD_PARTY_LICENSES.txt";
const noticeHeader = "pretty-aui standalone third-party licenses";
const usage = "Usage: pretty-aui vendor <directory> [--check]";
const args = process.argv.slice(2);
const tmpName = /^\.pretty-aui-(\d+)-[0-9a-f-]{36}\.tmp$/;
const rootFiles = new Set([entry, entry + ".map", notice, "LICENSE"]);
const [command, directory, flag] = args;

if (args.length === 1 && command === "--help") {
  console.log(usage);
} else if (
  command !== "vendor" ||
  !directory ||
  directory.startsWith("-") ||
  args.length > 3 ||
  (flag !== undefined && flag !== "--check")
) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try {
    await vendor(resolve(directory), flag === "--check");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

function contains(parent, child) {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
}

async function statIfPresent(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

async function checkAncestors(path) {
  const parent = dirname(path);
  if (parent !== path) await checkAncestors(parent);
  const stat = await statIfPresent(path);
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) {
    throw new Error("Expected a directory without links: " + path);
  }
}

async function fileSet(root) {
  const files = new Map();
  if (!(await statIfPresent(root))) return files;
  async function visit(dir, prefix) {
    for await (const item of await opendir(dir)) {
      const key = prefix + item.name;
      if (files.size >= 512)
        throw new Error("Too many vendor entries in " + root);
      if (item.isDirectory() && key === "chunks") {
        await visit(join(dir, item.name), "chunks/");
      } else if (item.isFile()) {
        files.set(key, (await lstat(join(root, key))).size);
      } else {
        throw new Error("Unsupported vendor path: " + key);
      }
    }
  }
  await visit(root, "");
  return files;
}

function isChunk(key) {
  return /^chunks\/[\w.-]+\.js(?:\.map)?$/.test(key);
}

function isChunkMap(text, filename) {
  try {
    const map = JSON.parse(text);
    return (
      map.version === 3 && map.file === filename && Array.isArray(map.sources)
    );
  } catch {
    return false;
  }
}

async function vendor(target, checking) {
  const source = await realpath(
    fileURLToPath(new URL("../dist/standalone/", import.meta.url)),
  );
  await checkAncestors(target);
  if (
    target === parse(target).root ||
    contains(source, target) ||
    contains(target, source)
  ) {
    throw new Error("Unsafe vendor directory: " + target);
  }
  const expected = await fileSet(source);
  const actual = await fileSet(target);
  for (const key of rootFiles) {
    if (!expected.has(key)) throw new Error("Incomplete package: " + key);
  }
  const desired = new Map();
  let size = 0;
  for (const [key, length] of expected) {
    size += length;
    if (
      (!rootFiles.has(key) && !isChunk(key)) ||
      length > 32 * 1024 ** 2 ||
      size > 128 * 1024 ** 2
    ) {
      throw new Error("Invalid packaged asset: " + key);
    }
    desired.set(key, await readFile(join(source, key)));
  }
  const changes = [];
  const extra = [...actual.keys()].filter((key) => !expected.has(key)).sort();
  for (const [key, bytes] of desired) {
    if (
      actual.get(key) !== bytes.length ||
      !bytes.equals(await readFile(join(target, key)))
    )
      changes.push(key);
  }
  if (checking) {
    for (const key of changes)
      console.error((actual.has(key) ? "changed " : "missing ") + key);
    for (const key of extra) console.error("extra " + key);
    if (changes.length || extra.length) process.exitCode = 1;
    return;
  }
  if (!changes.length && !extra.length) return;

  const staleTemps = [];
  for (const key of extra) {
    const match = tmpName.exec(basename(key));
    if (match) {
      // An interrupted atomic write leaves only this process-specific file.
      try {
        process.kill(Number(match[1]), 0);
      } catch (error) {
        if (error.code === "ESRCH") {
          staleTemps.push(key);
          continue;
        }
        throw error;
      }
      throw new Error("Another vendor write is active: " + key);
    }
    if (!isChunk(key) || actual.get(key) > 32 * 1024 ** 2)
      throw new Error("Unrelated file in vendor directory: " + key);
    const contents = await readFile(join(target, key), "utf8");
    const recognized = key.endsWith(".js")
      ? contents
          .trimEnd()
          .endsWith("//# sourceMappingURL=" + basename(key) + ".map") &&
        actual.has(key + ".map")
      : isChunkMap(contents, basename(key, ".map"));
    if (!recognized) throw new Error("Unrecognized obsolete chunk: " + key);
  }
  if (actual.has(notice)) {
    const file = await open(join(target, notice), "r");
    try {
      const header = Buffer.alloc(Buffer.byteLength(noticeHeader) + 1);
      await file.read(header);
      if (header.toString().trimEnd() !== noticeHeader)
        throw new Error("Unrecognized vendor directory: " + target);
    } finally {
      await file.close();
    }
  } else if (
    [...actual.keys()].some(
      (key) =>
        !staleTemps.includes(key) &&
        (!desired.has(key) || changes.includes(key)),
    )
  ) {
    throw new Error("Missing pretty-aui license notice in " + target);
  }

  const order = (key) => (key === notice ? 0 : key === entry ? 2 : 1);
  for (const key of changes.sort((a, b) => order(a) - order(b))) {
    const path = join(target, key);
    await mkdir(dirname(path), { recursive: true });
    const tmp = join(
      dirname(path),
      `.pretty-aui-${process.pid}-${randomUUID()}.tmp`,
    );
    const file = await open(tmp, "wx");
    try {
      try {
        await file.writeFile(desired.get(key));
      } finally {
        await file.close();
      }
      await rename(tmp, path);
    } catch (error) {
      await unlink(tmp).catch(() => {});
      throw new Error(`Cannot update ${path}: ${error.message}`);
    }
  }
  for (const key of extra) await unlink(join(target, key));
}
