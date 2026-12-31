import { lstat, readFile, readdir, rm, stat } from "node:fs/promises";
import { dirname, extname, join, relative, resolve } from "node:path";
import {
  CliUsageError,
  getCliPackageRoot,
  loadConfig,
  loadRegistryManifest,
  planFromConfig,
  saveConfig,
  type PrettyAuiConfig,
  type RegistryManifest,
} from "./config.js";
import { classifyPlannedBuffer, reportPlannedDrift } from "./diff.js";
import {
  assertNoSymlinkAncestors,
  atomicReplaceBytes,
  isSameOrInside,
  pruneEmptyParentDirs,
  readExistingRegularFile,
  toPosixPath,
  validateTargetRoot,
  walkManagedFiles,
  type AtomicWriteOptions,
} from "./fs-replace.js";
import { runVendorCommand } from "./vendor.js";

const DEFAULT_HOST_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".local",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
  ".cache",
  ".output",
  "target",
  ".venv",
  "venv",
  "__pycache__",
]);

const SCANNABLE_HOST_EXTS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".ts",
  ".mts",
  ".cts",
  ".tsx",
]);

const RELATIVE_JS_IMPORT_RE =
  /(?:\b(?:from|import)\s*\(?\s*|@(?:typedef|type|param|returns)\s*\{[^}]*?\bimport\(\s*)["'`](\.{1,2}\/[^"'`\s)]+\.js)["'`]/g;

/**
 * Strips line comments (`// ...`) and non-JSDoc block comments (`/* ... *\/`,
 * keeping `/** ... *\/` for JSDoc `import(...)` types) while leaving string
 * literals intact so commented-out imports do not pull stale vendor chunks.
 */
function stripNonJsdocComments(sourceText: string): string {
  return sourceText.replace(
    /(["'`])(?:\\[\s\S]|(?!\1)[\s\S])*\1|\/\*\*[\s\S]*?\*\/|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,
    (token) => {
      if (
        token.startsWith('"') ||
        token.startsWith("'") ||
        token.startsWith("`") ||
        token.startsWith("/**")
      ) {
        return token;
      }
      return " ";
    },
  );
}

function collectVendorEntriesFromSource(
  sourceText: string,
  fromFileDirAbs: string,
  vendorDirAbs: string,
  reverseMap: ReadonlyMap<string, string>,
  manifest: RegistryManifest,
  outEntries: Set<string>,
): void {
  const cleaned = stripNonJsdocComments(sourceText);
  for (const match of cleaned.matchAll(RELATIVE_JS_IMPORT_RE)) {
    const spec = match[1];
    if (!spec) continue;
    const targetAbs = resolve(fromFileDirAbs, spec);
    const relToVendor = toPosixPath(relative(vendorDirAbs, targetAbs));
    if (
      relToVendor === "" ||
      relToVendor.startsWith("../") ||
      relToVendor === ".."
    ) {
      continue;
    }
    const mapped = reverseMap.get(relToVendor);
    if (mapped) {
      outEntries.add(mapped);
      continue;
    }
    if (relToVendor.endsWith(".js")) {
      const candidate = `@pretty-aui/${relToVendor.slice(0, -3)}`;
      if (Object.hasOwn(manifest.vendorEntryClosures, candidate)) {
        outEntries.add(candidate);
      }
    }
  }
}

async function scanHostVendorImports(
  configDir: string,
  hostScanDirs: readonly string[],
  extraIgnoreDirs: readonly string[],
  excludedAbsRoots: readonly string[],
  vendorDirAbs: string,
  reverseMap: ReadonlyMap<string, string>,
  manifest: RegistryManifest,
  outEntries: Set<string>,
): Promise<void> {
  const skipDirs = new Set([...DEFAULT_HOST_SKIP_DIRS, ...extraIgnoreDirs]);
  const isExcluded = (absPath: string): boolean =>
    excludedAbsRoots.some((ex) => isSameOrInside(ex, absPath));

  const walk = async (cur: string): Promise<void> => {
    if (isExcluded(cur)) return;
    const entries = await readdir(cur, { withFileTypes: true });
    for (const entry of entries) {
      if (skipDirs.has(entry.name)) continue;
      const full = join(cur, entry.name);
      if (isExcluded(full)) continue;
      let isSymlink = entry.isSymbolicLink();
      let isDir = entry.isDirectory();
      let isRegFile = entry.isFile();
      if (!isSymlink && !isDir && !isRegFile) {
        const st = await lstat(full);
        isSymlink = st.isSymbolicLink();
        isDir = st.isDirectory();
        isRegFile = st.isFile();
      }
      if (isSymlink) continue;
      if (isDir) {
        await walk(full);
      } else if (
        isRegFile &&
        SCANNABLE_HOST_EXTS.has(extname(entry.name).toLowerCase())
      ) {
        const text = await readFile(full, "utf8");
        collectVendorEntriesFromSource(
          text,
          dirname(full),
          vendorDirAbs,
          reverseMap,
          manifest,
          outEntries,
        );
      }
    }
  };

  for (const relDir of hostScanDirs) {
    const absScanDir = resolve(configDir, relDir);
    let st;
    try {
      st = await stat(absScanDir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        throw new CliUsageError(
          `hostScanDirs directory not found: "${relDir}" (${absScanDir})`,
        );
      }
      throw err;
    }
    if (!st.isDirectory()) {
      throw new CliUsageError(
        `hostScanDirs entry "${relDir}" is not a directory (${absScanDir})`,
      );
    }
    await walk(absScanDir);
  }
}

async function resolveVendorSelection(
  manifest: RegistryManifest,
  config: PrettyAuiConfig,
  configDir: string,
  plannedRecipes: readonly {
    absPath: string;
    expectedText: string;
    isStyle: boolean;
    isNotice?: boolean;
  }[],
  excludedScanRoots: readonly string[],
): Promise<{ packagesFlag?: string; entriesFlag?: string }> {
  if (config.vendorPackages && config.vendorPackages.length > 0) {
    return { packagesFlag: config.vendorPackages.join(",") };
  }

  const vendorDirAbs = resolve(configDir, config.vendorDir!);
  const reverseMap = new Map<string, string>();
  for (const [spec, relFile] of Object.entries(manifest.vendorSpecifierMap)) {
    if (
      Object.hasOwn(manifest.vendorEntryClosures, spec) &&
      !reverseMap.has(relFile)
    ) {
      reverseMap.set(relFile, spec);
    }
  }

  const entries = new Set<string>();
  for (const explicit of config.vendorEntries ?? []) {
    if (!Object.hasOwn(manifest.vendorEntryClosures, explicit)) {
      throw new CliUsageError(
        `Unknown vendor entry "${explicit}" in pretty-aui.json`,
      );
    }
    entries.add(explicit);
  }

  for (const item of plannedRecipes) {
    if (item.isStyle || item.isNotice) continue;
    collectVendorEntriesFromSource(
      item.expectedText,
      dirname(item.absPath),
      vendorDirAbs,
      reverseMap,
      manifest,
      entries,
    );
  }

  if (config.hostScanDirs && config.hostScanDirs.length > 0) {
    await scanHostVendorImports(
      configDir,
      config.hostScanDirs,
      config.hostScanIgnoreDirs ?? [],
      excludedScanRoots,
      vendorDirAbs,
      reverseMap,
      manifest,
      entries,
    );
  }

  if (entries.size === 0) {
    throw new CliUsageError(
      `No vendor entries resolved for importMode="vendor" in pretty-aui.json (declare "vendorEntries", "vendorPackages", or "hostScanDirs")`,
    );
  }

  return { entriesFlag: [...entries].sort().join(",") };
}

export async function runSyncCommand(options: {
  configPath: string;
  check: boolean;
  overwrite: boolean;
  stdout: (line: string) => void;
  stderr: (line: string) => void;
  writeOptions?: AtomicWriteOptions;
}): Promise<number> {
  try {
    const { config, configDir, absConfigPath } = await loadConfig(
      options.configPath,
    );
    const manifest = await loadRegistryManifest(
      config.target,
      options.check ? "check" : "sync",
    );

    if (!config.components || config.components.length === 0) {
      throw new CliUsageError(
        `pretty-aui.json must declare a non-empty "components" array for "pretty-aui ${options.check ? "check" : "sync"}"`,
      );
    }

    if (
      options.check &&
      config.version !== undefined &&
      config.version !== manifest.version
    ) {
      options.stdout(
        `version-mismatch\tpretty-aui.json (expected ${config.version}, CLI is ${manifest.version})`,
      );
      return 1;
    }

    const cliRoot = getCliPackageRoot();
    const uiDirAbs = await validateTargetRoot(
      resolve(configDir, config.uiDir),
      [cliRoot],
      { forbidExactDirs: [configDir] },
    );
    const cssDirAbs = await validateTargetRoot(
      resolve(configDir, config.cssDir),
      [cliRoot],
      { forbidExactDirs: [configDir] },
    );
    const vendorDirAbs =
      config.importMode === "vendor" && config.vendorDir
        ? await validateTargetRoot(
            resolve(configDir, config.vendorDir),
            [cliRoot],
            { forbidExactDirs: [configDir] },
          )
        : null;

    const { planned, excludedComponentStyles } = await planFromConfig(
      manifest,
      config,
      configDir,
    );

    const plannedByRel = new Map(planned.map((p) => [p.relPath, p]));
    const allowedExtra = new Set(
      (config.allowExtraFiles ?? []).map((p) =>
        toPosixPath(relative(configDir, resolve(configDir, p))),
      ),
    );

    const [uiExisting, cssExisting] = await Promise.all([
      walkManagedFiles(uiDirAbs, configDir),
      uiDirAbs === cssDirAbs
        ? Promise.resolve<string[]>([])
        : walkManagedFiles(cssDirAbs, configDir),
    ]);
    const obsoleteRelPaths = [...new Set([...uiExisting, ...cssExisting])]
      .filter((rel) => !plannedByRel.has(rel) && !allowedExtra.has(rel))
      .sort();

    const vendorSelection = vendorDirAbs
      ? await resolveVendorSelection(manifest, config, configDir, planned, [
          uiDirAbs,
          cssDirAbs,
          vendorDirAbs,
        ])
      : null;

    if (options.check) {
      let hasDrift = await reportPlannedDrift(planned, options.stdout);
      for (const obsRel of obsoleteRelPaths) {
        options.stdout(`obsolete\t${obsRel}`);
        hasDrift = true;
      }

      if (vendorDirAbs && vendorSelection) {
        const vendorRc = await runVendorCommand({
          targetDir: vendorDirAbs,
          targetId: config.target,
          forbidExactDirs: [configDir],
          ...(vendorSelection.packagesFlag
            ? { packagesFlag: vendorSelection.packagesFlag }
            : {}),
          ...(vendorSelection.entriesFlag
            ? { entriesFlag: vendorSelection.entriesFlag }
            : {}),
          check: true,
          stdout: options.stdout,
          stderr: options.stderr,
        });
        if (vendorRc !== 0) hasDrift = true;
      }

      return hasDrift ? 1 : 0;
    }

    if (excludedComponentStyles.length > 0) {
      options.stderr(
        `Warning: excludeStyles omits stylesheet(s) declared by active components: ${excludedComponentStyles.join(", ")}`,
      );
    }

    // Sync preflight: validate all target paths & classify existing files before mutating anything on disk
    const checkedParentDirs = new Set<string>([uiDirAbs, cssDirAbs]);
    for (const item of planned) {
      const parentDir = dirname(item.absPath);
      if (!checkedParentDirs.has(parentDir)) {
        await assertNoSymlinkAncestors(parentDir);
        checkedParentDirs.add(parentDir);
      }
    }

    const inspected = await Promise.all(
      planned.map(async (item) => {
        const existingBytes = await readExistingRegularFile(item.absPath);
        const classified = classifyPlannedBuffer(item, existingBytes, {
          includeDiff: false,
        });
        return {
          item,
          expectedBytes: Buffer.from(item.expectedText, "utf8"),
          classified,
        };
      }),
    );

    if (!options.overwrite) {
      const modified = inspected
        .filter(({ classified }) => classified.state === "modified")
        .map(({ item }) => item.relPath);
      const conflicts = [...modified, ...obsoleteRelPaths];
      if (conflicts.length > 0) {
        options.stderr(
          `Refusing to overwrite modified or obsolete managed files without --overwrite: ${conflicts.join(", ")}`,
        );
        return 1;
      }
    }

    // Vendor synchronization (itself preflights vendorDir conflicts before writing any vendor file)
    if (vendorDirAbs && vendorSelection) {
      const vendorRc = await runVendorCommand({
        targetDir: vendorDirAbs,
        targetId: config.target,
        forbidExactDirs: [configDir],
        ...(vendorSelection.packagesFlag
          ? { packagesFlag: vendorSelection.packagesFlag }
          : {}),
        ...(vendorSelection.entriesFlag
          ? { entriesFlag: vendorSelection.entriesFlag }
          : {}),
        overwrite: options.overwrite,
        check: false,
        stdout: options.stdout,
        stderr: options.stderr,
        ...(options.writeOptions ? { writeOptions: options.writeOptions } : {}),
      });
      if (vendorRc !== 0) return vendorRc;
    }

    for (const { item, expectedBytes, classified } of inspected) {
      if (classified.state === "clean") {
        options.stdout(`unchanged\t${item.relPath}`);
        continue;
      }
      await atomicReplaceBytes(
        item.absPath,
        expectedBytes,
        options.writeOptions,
      );
      options.stdout(`installed\t${item.relPath}`);
    }

    if (obsoleteRelPaths.length > 0) {
      const uiRemoved: string[] = [];
      const cssRemoved: string[] = [];
      for (const obsRel of obsoleteRelPaths) {
        const obsAbs = resolve(configDir, obsRel);
        await rm(obsAbs, { force: true });
        options.stdout(`pruned\t${obsRel}`);
        if (isSameOrInside(uiDirAbs, obsAbs)) uiRemoved.push(obsAbs);
        if (isSameOrInside(cssDirAbs, obsAbs)) cssRemoved.push(obsAbs);
      }
      if (uiRemoved.length > 0) await pruneEmptyParentDirs(uiDirAbs, uiRemoved);
      if (cssRemoved.length > 0 && uiDirAbs !== cssDirAbs) {
        await pruneEmptyParentDirs(cssDirAbs, cssRemoved);
      }
    }

    if (config.version !== undefined && config.version !== manifest.version) {
      await saveConfig(
        absConfigPath,
        { ...config, version: manifest.version },
        options.writeOptions,
      );
    }

    return 0;
  } catch (err) {
    options.stderr(err instanceof Error ? err.message : String(err));
    return err instanceof CliUsageError ? 2 : 1;
  }
}
