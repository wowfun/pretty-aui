import { lstat, readFile, readdir, rm, rmdir } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import {
  CliUsageError,
  getCliDistRoot,
  getCliPackageRoot,
  loadRegistryManifest,
} from "./config.js";
import {
  atomicReplaceBytes,
  toPosixPath,
  validateTargetRoot,
  type AtomicWriteOptions,
} from "./fs-replace.js";

export type VendorPackageSlug = "core" | "wikilink" | "session" | "acp";
const VALID_SLUGS = new Set<VendorPackageSlug>([
  "core",
  "wikilink",
  "session",
  "acp",
]);

const TMP_FILE_RE = /^\.pretty-aui-\d+-[0-9a-f-]+\.tmp$/;
const VENDOR_CHUNK_RE = /^chunks\/chunk-[A-Za-z0-9_-]+\.js(?:\.map)?$/;

export function parseVendorPackagesFlag(
  raw: string | undefined,
): readonly VendorPackageSlug[] | "all" {
  if (!raw || !raw.trim()) return "all";
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return "all";
  const selected = new Set<VendorPackageSlug>();
  for (const part of parts) {
    if (!VALID_SLUGS.has(part as VendorPackageSlug)) {
      throw new CliUsageError(
        `Invalid package "${part}" in --packages (expected core, wikilink, session, acp)`,
      );
    }
    selected.add(part as VendorPackageSlug);
  }
  if (selected.has("acp")) selected.add("session");
  if (selected.has("session") || selected.has("wikilink")) selected.add("core");
  if (selected.size === VALID_SLUGS.size) return "all";
  return [...selected];
}

async function discoverAndValidateVendorFiles(
  rootDir: string,
): Promise<string[]> {
  const results: string[] = [];
  const walk = async (currentDir: string) => {
    let entries;
    try {
      entries = await readdir(currentDir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      throw err;
    }
    for (const entry of entries) {
      const fullPath = join(currentDir, entry.name);
      const stats = await lstat(fullPath);
      if (stats.isSymbolicLink()) {
        throw new Error(
          `Refusing symlink inside managed directory: ${fullPath}`,
        );
      }
      if (stats.isDirectory()) {
        await walk(fullPath);
      } else if (stats.isFile()) {
        if (!TMP_FILE_RE.test(entry.name)) {
          results.push(toPosixPath(relative(rootDir, fullPath)));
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

async function pruneEmptyParentDirs(
  rootDir: string,
  removedRelPaths: readonly string[],
): Promise<void> {
  const candidateDirs = new Set<string>();
  for (const relPath of removedRelPaths) {
    let cur = dirname(resolve(rootDir, relPath));
    while (cur !== rootDir && cur.startsWith(rootDir)) {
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

export async function runVendorCommand(options: {
  targetDir: string;
  targetId?: string;
  packagesFlag?: string;
  entriesFlag?: string;
  overwrite?: boolean;
  check: boolean;
  stdout: (line: string) => void;
  stderr: (line: string) => void;
  writeOptions?: AtomicWriteOptions;
}): Promise<number> {
  try {
    const manifest = await loadRegistryManifest(
      options.targetId ?? "web-dom",
      "vendor",
    );
    const cliRoot = getCliPackageRoot();
    const vendorSrcRoot = resolve(getCliDistRoot(), "vendor");

    const targetAbs = await validateTargetRoot(options.targetDir, [cliRoot]);
    const selected = parseVendorPackagesFlag(options.packagesFlag);

    const desiredSet = new Set<string>();
    if (options.entriesFlag !== undefined) {
      if (options.packagesFlag !== undefined)
        throw new CliUsageError("Choose either --entries or --packages");
      for (const part of options.entriesFlag.split(",")) {
        const specifier = part.trim();
        if (!Object.hasOwn(manifest.vendorEntryClosures, specifier))
          throw new CliUsageError(`Unknown vendor entry "${specifier}"`);
        for (const file of manifest.vendorEntryClosures[specifier]!)
          desiredSet.add(file);
      }
    } else if (selected === "all") {
      for (const file of manifest.vendorClosures.all) desiredSet.add(file);
    } else {
      for (const slug of selected) {
        for (const file of manifest.vendorClosures[slug]) desiredSet.add(file);
      }
    }
    const desiredFiles = [...desiredSet].sort();

    const knownVendorFiles = new Set<string>(manifest.allVendorFiles);
    const isRecognizedVendorFile = (relPath: string): boolean =>
      knownVendorFiles.has(relPath) || VENDOR_CHUNK_RE.test(relPath);

    const existingRelFiles = await discoverAndValidateVendorFiles(targetAbs);
    const existingSet = new Set<string>(existingRelFiles);

    const mapLimit = async <T, R>(
      items: readonly T[],
      limit: number,
      fn: (item: T, index: number) => Promise<R>,
    ): Promise<R[]> => {
      const out = new Array<R>(items.length);
      let cursor = 0;
      await Promise.all(
        Array.from({ length: Math.min(limit, items.length) }, async () => {
          while (cursor < items.length) {
            const idx = cursor++;
            out[idx] = await fn(items[idx]!, idx);
          }
        }),
      );
      return out;
    };

    if (options.check) {
      const results = await mapLimit(
        desiredFiles,
        8,
        async (relPath): Promise<"clean" | "modified" | "missing"> => {
          if (!existingSet.has(relPath)) return "missing";
          const [srcBytes, dstBytes] = await Promise.all([
            readFile(resolve(vendorSrcRoot, relPath)),
            readFile(resolve(targetAbs, relPath)),
          ]);
          return Buffer.compare(srcBytes, dstBytes) !== 0
            ? "modified"
            : "clean";
        },
      );
      let hasDrift = false;
      for (let i = 0; i < desiredFiles.length; i += 1) {
        const st = results[i]!;
        if (st !== "clean") {
          options.stdout(`${st}\t${desiredFiles[i]!}`);
          hasDrift = true;
        }
      }
      for (const relPath of existingRelFiles) {
        if (!desiredSet.has(relPath)) {
          options.stdout(`obsolete\t${relPath}`);
          hasDrift = true;
        }
      }
      return hasDrift ? 1 : 0;
    }

    if (!options.overwrite) {
      for (const relPath of existingRelFiles) {
        if (!isRecognizedVendorFile(relPath)) {
          options.stderr(
            `Refusing to manage ${targetAbs}: found unrecognized file "${relPath}" (pass --overwrite to allow).`,
          );
          return 1;
        }
      }
    }

    const desiredSrcEntries = await mapLimit(
      desiredFiles,
      8,
      async (relPath) =>
        [relPath, await readFile(resolve(vendorSrcRoot, relPath))] as const,
    );
    const desiredSrcByRel = new Map<string, Buffer>(desiredSrcEntries);

    const existingDiskEntries = await mapLimit(
      existingRelFiles,
      8,
      async (relPath) =>
        [relPath, await readFile(resolve(targetAbs, relPath))] as const,
    );
    const existingDiskByRel = new Map<string, Buffer>(existingDiskEntries);

    if (!options.overwrite) {
      const conflicts: string[] = [];
      for (const relPath of existingRelFiles) {
        const diskBytes = existingDiskByRel.get(relPath)!;
        if (desiredSet.has(relPath)) {
          const plannedBytes = desiredSrcByRel.get(relPath)!;
          if (Buffer.compare(diskBytes, plannedBytes) !== 0) {
            conflicts.push(relPath);
          }
          continue;
        }
        if (!knownVendorFiles.has(relPath)) {
          conflicts.push(relPath);
          continue;
        }
        const canonicalBytes = await readFile(resolve(vendorSrcRoot, relPath));
        if (Buffer.compare(diskBytes, canonicalBytes) !== 0) {
          conflicts.push(relPath);
        }
      }
      if (conflicts.length > 0) {
        options.stderr(
          `Refusing to overwrite or remove modified vendor files in ${targetAbs}: ${conflicts.join(", ")} (pass --overwrite to replace).`,
        );
        return 1;
      }
    }

    const leafFiles = desiredFiles.filter(
      (file) =>
        file === "LICENSE" ||
        file === "THIRD_PARTY_LICENSES.txt" ||
        file.startsWith("chunks/"),
    );
    const entryFiles = desiredFiles.filter(
      (file) =>
        file !== "LICENSE" &&
        file !== "THIRD_PARTY_LICENSES.txt" &&
        !file.startsWith("chunks/"),
    );

    const syncBatch = async (files: readonly string[]): Promise<number> => {
      const writtenFlags = await mapLimit(files, 8, async (relPath) => {
        const srcBytes = desiredSrcByRel.get(relPath)!;
        const diskBytes = existingDiskByRel.get(relPath);
        if (
          diskBytes !== undefined &&
          Buffer.compare(diskBytes, srcBytes) === 0
        ) {
          return 0;
        }
        await atomicReplaceBytes(
          resolve(targetAbs, relPath),
          srcBytes,
          options.writeOptions,
        );
        return 1;
      });
      return writtenFlags.reduce<number>((sum, v) => sum + v, 0);
    };

    // Write leaf chunks/licenses first, then entry points, preserving atomic entry visibility
    const writtenCount =
      (await syncBatch(leafFiles)) + (await syncBatch(entryFiles));

    const removedRelPaths: string[] = [];
    for (const relPath of existingRelFiles) {
      if (isRecognizedVendorFile(relPath) && !desiredSet.has(relPath)) {
        await rm(resolve(targetAbs, relPath), { force: true });
        removedRelPaths.push(relPath);
      }
    }
    if (removedRelPaths.length > 0) {
      await pruneEmptyParentDirs(targetAbs, removedRelPaths);
    }

    options.stdout(
      `Vendored ${desiredFiles.length} files to ${targetAbs} (${writtenCount} updated).`,
    );
    return 0;
  } catch (err) {
    options.stderr(err instanceof Error ? err.message : String(err));
    return err instanceof CliUsageError ? 2 : 1;
  }
}
