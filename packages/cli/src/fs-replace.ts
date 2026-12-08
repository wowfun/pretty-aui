import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  unlink,
} from "node:fs/promises";
import { dirname, join, parse, relative, resolve, sep } from "node:path";

const DARWIN_ROOT_SYMLINKS = new Set(["/var", "/tmp", "/etc"]);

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

export async function assertNoSymlinksInSubtree(
  dirPath: string,
): Promise<void> {
  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw err;
  }
  for (const entry of entries) {
    const fullPath = join(dirPath, entry.name);
    const stats = await lstat(fullPath);
    if (stats.isSymbolicLink()) {
      throw new Error(`Refusing symlink inside managed directory: ${fullPath}`);
    }
    if (stats.isDirectory()) {
      await assertNoSymlinksInSubtree(fullPath);
    }
  }
}

export async function validateSafeTargetDir(
  targetDir: string,
  forbiddenRoots: readonly string[],
): Promise<string> {
  const abs = resolve(targetDir);
  const parsed = parse(abs);
  if (abs === parsed.root) {
    throw new Error(`Refusing filesystem root as target directory: ${abs}`);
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
  await assertNoSymlinksInSubtree(abs);
  return abs;
}

export interface AtomicWriteOptions {
  /** Hook for fault-injection tests (e.g. simulating Windows EBUSY on rename). */
  renameImpl?: (from: string, to: string) => Promise<void>;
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

  try {
    const stats = await lstat(abs);
    if (stats.isSymbolicLink()) {
      throw new Error(`Refusing to overwrite symlink: ${abs}`);
    }
    if (!stats.isFile()) {
      throw new Error(`Refusing to overwrite non-file entry: ${abs}`);
    }
    const existing = await readFile(abs);
    if (Buffer.compare(existing, bytes) === 0) {
      return { written: false };
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw err;
    }
  }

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
    return { written: true };
  } catch (err) {
    if (!closed) {
      await handle.close().catch(() => undefined);
    }
    await unlink(tmpPath).catch(() => undefined);
    throw err;
  }
}
