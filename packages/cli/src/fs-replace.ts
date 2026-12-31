import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rmdir,
  unlink,
} from "node:fs/promises";
import { dirname, join, parse, relative, resolve, sep } from "node:path";

const DARWIN_ROOT_SYMLINKS = new Set(["/var", "/tmp", "/etc"]);
export const TMP_FILE_RE = /^\.pretty-aui-\d+-[0-9a-f-]+\.tmp$/;

export function toPosixPath(filePath: string): string {
  return filePath.split("\\").join("/");
}

export function isSameOrInside(parentDir: string, childPath: string): boolean {
  const rel = relative(resolve(parentDir), resolve(childPath));
  return (
    rel === "" ||
    (!rel.startsWith("..") && !rel.startsWith(sep) && !parse(rel).root)
  );
}

export async function assertNoSymlinkAncestors(
  targetPath: string,
): Promise<void> {
  const abs = resolve(targetPath);
  const parsed = parse(abs);
  const segments = abs.slice(parsed.root.length).split(sep).filter(Boolean);
  let current = parsed.root;
  for (const segment of segments) {
    current = join(current, segment);
    try {
      const stats = await lstat(current);
      if (stats.isSymbolicLink()) {
        if (
          process.platform === "darwin" &&
          current !== abs &&
          DARWIN_ROOT_SYMLINKS.has(current)
        ) {
          continue;
        }
        throw new Error(`Refusing symlink path component: ${current}`);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        break;
      }
      throw err;
    }
  }
}

export async function walkManagedFiles(
  rootDir: string,
  relativeBaseDir = rootDir,
): Promise<string[]> {
  const results: string[] = [];
  const walk = async (currentDir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(currentDir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      throw err;
    }
    for (const entry of entries) {
      const fullPath = join(currentDir, entry.name);
      let isSymlink = entry.isSymbolicLink();
      let isDir = entry.isDirectory();
      let isRegFile = entry.isFile();
      if (!isSymlink && !isDir && !isRegFile) {
        const stats = await lstat(fullPath);
        isSymlink = stats.isSymbolicLink();
        isDir = stats.isDirectory();
        isRegFile = stats.isFile();
      }
      if (isSymlink) {
        throw new Error(
          `Refusing symlink inside managed directory: ${fullPath}`,
        );
      }
      if (isDir) {
        await walk(fullPath);
      } else if (isRegFile) {
        if (!TMP_FILE_RE.test(entry.name)) {
          results.push(toPosixPath(relative(relativeBaseDir, fullPath)));
        }
      } else {
        throw new Error(`Refusing to overwrite non-file entry: ${fullPath}`);
      }
    }
  };
  await walk(rootDir);
  results.sort();
  return results;
}

export async function assertNoSymlinksInSubtree(
  dirPath: string,
): Promise<void> {
  await walkManagedFiles(dirPath);
}

export async function pruneEmptyParentDirs(
  rootDir: string,
  removedPathsAbsOrRel: readonly string[],
): Promise<void> {
  const rootAbs = resolve(rootDir);
  const candidateDirs = new Set<string>();
  for (const item of removedPathsAbsOrRel) {
    let cur = dirname(resolve(rootAbs, item));
    while (cur !== rootAbs && isSameOrInside(rootAbs, cur)) {
      candidateDirs.add(cur);
      const next = dirname(cur);
      if (next === cur) break;
      cur = next;
    }
  }
  const ordered = [...candidateDirs].sort((a, b) => b.length - a.length);
  for (const dir of ordered) {
    await rmdir(dir).catch(() => undefined);
  }
}

export async function validateTargetRoot(
  targetDir: string,
  forbiddenRoots: readonly string[],
  options: { readonly forbidExactDirs?: readonly string[] } = {},
): Promise<string> {
  const abs = resolve(targetDir);
  const parsed = parse(abs);
  if (abs === parsed.root) {
    throw new Error(`Refusing filesystem root as target directory: ${abs}`);
  }
  for (const exact of options.forbidExactDirs ?? []) {
    const exactAbs = resolve(exact);
    if (abs === exactAbs) {
      throw new Error(
        `Refusing config directory root as dedicated managed directory: ${abs}`,
      );
    }
  }
  for (const forbidden of forbiddenRoots) {
    const forbiddenAbs = resolve(forbidden);
    if (
      isSameOrInside(forbiddenAbs, abs) ||
      isSameOrInside(abs, forbiddenAbs)
    ) {
      throw new Error(
        `Target directory ${abs} overlaps protected path ${forbiddenAbs}`,
      );
    }
  }
  await assertNoSymlinkAncestors(abs);
  return abs;
}

export async function validateSafeTargetDir(
  targetDir: string,
  forbiddenRoots: readonly string[],
): Promise<string> {
  const abs = await validateTargetRoot(targetDir, forbiddenRoots);
  await assertNoSymlinksInSubtree(abs);
  return abs;
}

export async function readExistingRegularFile(
  filePath: string,
): Promise<Buffer | null> {
  const abs = resolve(filePath);
  try {
    const stats = await lstat(abs);
    if (stats.isSymbolicLink()) {
      throw new Error(`Refusing to overwrite symlink: ${abs}`);
    }
    if (!stats.isFile()) {
      throw new Error(`Refusing to overwrite non-file entry: ${abs}`);
    }
    return await readFile(abs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

export interface AtomicWriteOptions {
  /** Hook for fault-injection tests (e.g. simulating Windows EBUSY on rename). */
  renameImpl?: (from: string, to: string) => Promise<void>;
}

export async function atomicReplaceBytes(
  filePath: string,
  bytes: Uint8Array,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const abs = resolve(filePath);
  const dir = dirname(abs);
  await mkdir(dir, { recursive: true });

  const tmpPath = join(dir, `.pretty-aui-${process.pid}-${randomUUID()}.tmp`);
  const handle = await open(tmpPath, "wx", 0o644);
  let closed = false;
  try {
    await handle.writeFile(bytes);
    await handle.close();
    closed = true;

    const doRename = options.renameImpl ?? rename;
    let attempt = 0;
    while (true) {
      try {
        await doRename(tmpPath, abs);
        break;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        attempt += 1;
        if (
          (code === "EPERM" || code === "EBUSY" || code === "EACCES") &&
          attempt < 5
        ) {
          await new Promise((resolveDelay) =>
            setTimeout(resolveDelay, 15 * attempt),
          );
          continue;
        }
        throw err;
      }
    }
  } catch (err) {
    if (!closed) {
      await handle.close().catch(() => undefined);
    }
    await unlink(tmpPath).catch(() => undefined);
    throw err;
  }
}

export async function atomicWriteIfChanged(
  filePath: string,
  content: Uint8Array | string,
  options: AtomicWriteOptions = {},
): Promise<{ written: boolean }> {
  const abs = resolve(filePath);
  const bytes =
    typeof content === "string"
      ? Buffer.from(content, "utf8")
      : Buffer.from(content);

  const existing = await readExistingRegularFile(abs);
  if (existing !== null && Buffer.compare(existing, bytes) === 0) {
    return { written: false };
  }

  await atomicReplaceBytes(abs, bytes, options);
  return { written: true };
}
