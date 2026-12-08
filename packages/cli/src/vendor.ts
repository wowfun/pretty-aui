import { readFile, readdir, rm } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import {
  getCliDistRoot,
  getCliPackageRoot,
  loadRegistryManifest,
} from "./config.js";
import {
  atomicWriteIfChanged,
  toPosixPath,
  validateSafeTargetDir,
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
      throw new Error(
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

async function listExistingFilesRelative(rootDir: string): Promise<string[]> {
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
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else {
        results.push(toPosixPath(relative(rootDir, fullPath)));
      }
    }
  };
  await walk(rootDir);
  return results;
}

export async function runVendorCommand(options: {
  targetDir: string;
  packagesFlag?: string;
  overwrite?: boolean;
  check: boolean;
  stdout: (line: string) => void;
  stderr: (line: string) => void;
  writeOptions?: AtomicWriteOptions;
}): Promise<number> {
  const manifest = await loadRegistryManifest();
  const cliRoot = getCliPackageRoot();
  const vendorSrcRoot = resolve(getCliDistRoot(), "vendor");

  const targetAbs = await validateSafeTargetDir(options.targetDir, [cliRoot]);
  const selected = parseVendorPackagesFlag(options.packagesFlag);

  const desiredSet = new Set<string>();
  if (selected === "all") {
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

  const existingRelFiles = (await listExistingFilesRelative(targetAbs)).filter(
    (relPath) => {
      const baseName = relPath.split("/").pop() ?? "";
      return !TMP_FILE_RE.test(baseName);
    },
  );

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

  if (options.check) {
    let hasDrift = false;
    for (const relPath of desiredFiles) {
      const srcBytes = await readFile(resolve(vendorSrcRoot, relPath));
      try {
        const dstBytes = await readFile(resolve(targetAbs, relPath));
        if (Buffer.compare(srcBytes, dstBytes) !== 0) {
          options.stdout(`modified\t${relPath}`);
          hasDrift = true;
        }
      } catch {
        options.stdout(`missing\t${relPath}`);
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

  let writtenCount = 0;
  for (const relPath of [...leafFiles, ...entryFiles]) {
    const srcBytes = await readFile(resolve(vendorSrcRoot, relPath));
    const result = await atomicWriteIfChanged(
      resolve(targetAbs, relPath),
      srcBytes,
      options.writeOptions,
    );
    if (result.written) writtenCount += 1;
  }

  for (const relPath of existingRelFiles) {
    if (isRecognizedVendorFile(relPath) && !desiredSet.has(relPath)) {
      await rm(resolve(targetAbs, relPath), { force: true });
    }
  }

  options.stdout(
    `Vendored ${desiredFiles.length} files to ${targetAbs} (${writtenCount} updated).`,
  );
  return 0;
}
