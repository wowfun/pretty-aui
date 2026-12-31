import { lstat, readFile, readdir, rm } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import {
  CliUsageError,
  getCliPackageRoot,
  loadConfig,
  loadRegistryManifest,
  planManagedFiles,
  type PrettyAuiConfig,
  type RegistryManifest,
} from "./config.js";
import { classifyPlannedFile } from "./diff.js";
import {
  assertNoSymlinkAncestors,
  atomicReplaceBytes,
  readExistingRegularFile,
  toPosixPath,
  validateTargetRoot,
  type AtomicWriteOptions,
} from "./fs-replace.js";
import { runVendorCommand } from "./vendor.js";

const TMP_FILE_RE = /^\.pretty-aui-\d+-[0-9a-f-]+\.tmp$/;
const HOST_SKIP_DIRS = new Set(["node_modules", ".git", ".local", "dist"]);
const RELATIVE_JS_IMPORT_RE =
  /(?:\b(?:from|import)\s*\(?\s*|@typedef\s*\{\s*import\(\s*)["'`](\.{1,2}\/[^"'`\s)]+\.js)["'`]/g;

async function listManagedDirFiles(
  dirAbs: string,
  configDir: string,
): Promise<string[]> {
  const found: string[] = [];
  const walk = async (cur: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(cur, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      throw err;
    }
    for (const entry of entries) {
      const full = join(cur, entry.name);
      const st = await lstat(full);
      if (st.isSymbolicLink()) {
        throw new Error(`Refusing symlink inside managed directory: ${full}`);
      }
      if (st.isDirectory()) {
        await walk(full);
      } else if (st.isFile() && !TMP_FILE_RE.test(entry.name)) {
        found.push(toPosixPath(relative(configDir, full)));
      }
    }
  };
  await walk(dirAbs);
  found.sort();
  return found;
}

function collectVendorEntriesFromSource(
  sourceText: string,
  fromFileDirAbs: string,
  vendorDirAbs: string,
  reverseMap: ReadonlyMap<string, string>,
  manifest: RegistryManifest,
  outEntries: Set<string>,
): void {
  for (const match of sourceText.matchAll(RELATIVE_JS_IMPORT_RE)) {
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
  excludedAbsRoots: readonly string[],
  vendorDirAbs: string,
  reverseMap: ReadonlyMap<string, string>,
  manifest: RegistryManifest,
  outEntries: Set<string>,
): Promise<void> {
  const isExcluded = (absPath: string): boolean =>
    excludedAbsRoots.some(
      (ex) =>
        absPath === ex ||
        absPath.startsWith(`${ex}/`) ||
        absPath.startsWith(`${ex}\\`),
    );

  const walk = async (cur: string): Promise<void> => {
    if (isExcluded(cur)) return;
    let entries;
    try {
      entries = await readdir(cur, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      throw err;
    }
    for (const entry of entries) {
      if (HOST_SKIP_DIRS.has(entry.name)) continue;
      const full = join(cur, entry.name);
      if (isExcluded(full)) continue;
      const st = await lstat(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        await walk(full);
      } else if (
        st.isFile() &&
        (entry.name.endsWith(".js") ||
          entry.name.endsWith(".mjs") ||
          entry.name.endsWith(".ts"))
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
    await walk(resolve(configDir, relDir));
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
  if (
    config.vendorPackages &&
    config.vendorPackages.length > 0 &&
    !config.vendorEntries &&
    !config.hostScanDirs
  ) {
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
      excludedScanRoots,
      vendorDirAbs,
      reverseMap,
      manifest,
      entries,
    );
  }

  if (entries.size === 0) {
    if (config.vendorPackages && config.vendorPackages.length > 0) {
      return { packagesFlag: config.vendorPackages.join(",") };
    }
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
    const { config, configDir } = await loadConfig(options.configPath);
    const manifest = await loadRegistryManifest(
      config.target,
      options.check ? "check" : "sync",
    );

    if (!config.components || config.components.length === 0) {
      throw new CliUsageError(
        `pretty-aui.json must declare a non-empty "components" array for "pretty-aui ${options.check ? "check" : "sync"}"`,
      );
    }

    if (config.version !== undefined && config.version !== manifest.version) {
      options.stdout(
        `version-mismatch\tpretty-aui.json (expected ${config.version}, CLI is ${manifest.version})`,
      );
      return 1;
    }

    const cliRoot = getCliPackageRoot();
    const uiDirAbs = await validateTargetRoot(
      resolve(configDir, config.uiDir),
      [cliRoot],
    );
    const cssDirAbs = await validateTargetRoot(
      resolve(configDir, config.cssDir),
      [cliRoot],
    );

    const planned = await planManagedFiles(
      manifest,
      config,
      configDir,
      config.components,
      config.extraStyles ?? [],
      config.excludeStyles ?? [],
    );

    const plannedByRel = new Map(planned.map((p) => [p.relPath, p]));
    const allowedExtra = new Set(
      (config.allowExtraFiles ?? []).map((p) =>
        toPosixPath(relative(configDir, resolve(configDir, p))),
      ),
    );

    const [uiExisting, cssExisting] = await Promise.all([
      listManagedDirFiles(uiDirAbs, configDir),
      uiDirAbs === cssDirAbs
        ? Promise.resolve<string[]>([])
        : listManagedDirFiles(cssDirAbs, configDir),
    ]);
    const obsoleteRelPaths = [...new Set([...uiExisting, ...cssExisting])]
      .filter((rel) => !plannedByRel.has(rel) && !allowedExtra.has(rel))
      .sort();

    if (options.check) {
      let hasDrift = false;
      for (const item of planned) {
        const classified = await classifyPlannedFile(item, {
          includeDiff: true,
        });
        options.stdout(`${classified.state}\t${item.relPath}`);
        if (classified.state !== "clean") {
          hasDrift = true;
          if (classified.unifiedDiff) {
            options.stdout(classified.unifiedDiff);
          }
        }
      }
      for (const obsRel of obsoleteRelPaths) {
        options.stdout(`obsolete\t${obsRel}`);
        hasDrift = true;
      }

      if (config.importMode === "vendor" && config.vendorDir) {
        const vendorDirAbs = resolve(configDir, config.vendorDir);
        const selection = await resolveVendorSelection(
          manifest,
          config,
          configDir,
          planned,
          [uiDirAbs, cssDirAbs, vendorDirAbs],
        );
        const vendorRc = await runVendorCommand({
          targetDir: vendorDirAbs,
          targetId: config.target,
          ...(selection.packagesFlag
            ? { packagesFlag: selection.packagesFlag }
            : {}),
          ...(selection.entriesFlag
            ? { entriesFlag: selection.entriesFlag }
            : {}),
          check: true,
          stdout: options.stdout,
          stderr: options.stderr,
        });
        if (vendorRc !== 0) hasDrift = true;
      }

      return hasDrift ? 1 : 0;
    }

    // Sync mode: verify no local modifications or obsolete files would be lost without --overwrite
    const checkedParentDirs = new Set<string>([uiDirAbs, cssDirAbs]);
    for (const item of planned) {
      const parentDir = dirname(item.absPath);
      if (!checkedParentDirs.has(parentDir)) {
        await assertNoSymlinkAncestors(parentDir);
        checkedParentDirs.add(parentDir);
      }
    }

    const inspected = await Promise.all(
      planned.map(async (item) => ({
        item,
        expectedBytes: Buffer.from(item.expectedText, "utf8"),
        existingBytes: await readExistingRegularFile(item.absPath),
      })),
    );

    if (!options.overwrite) {
      const modified = inspected
        .filter(
          ({ expectedBytes, existingBytes }) =>
            existingBytes !== null &&
            Buffer.compare(existingBytes, expectedBytes) !== 0,
        )
        .map(({ item }) => item.relPath);
      const conflicts = [...modified, ...obsoleteRelPaths];
      if (conflicts.length > 0) {
        options.stderr(
          `Refusing to overwrite modified or obsolete managed files without --overwrite: ${conflicts.join(", ")}`,
        );
        return 1;
      }
    }

    if (config.importMode === "vendor" && config.vendorDir) {
      const vendorDirAbs = resolve(configDir, config.vendorDir);
      const selection = await resolveVendorSelection(
        manifest,
        config,
        configDir,
        planned,
        [uiDirAbs, cssDirAbs, vendorDirAbs],
      );
      const vendorRc = await runVendorCommand({
        targetDir: vendorDirAbs,
        targetId: config.target,
        ...(selection.packagesFlag
          ? { packagesFlag: selection.packagesFlag }
          : {}),
        ...(selection.entriesFlag
          ? { entriesFlag: selection.entriesFlag }
          : {}),
        overwrite: options.overwrite,
        check: false,
        stdout: options.stdout,
        stderr: options.stderr,
        ...(options.writeOptions ? { writeOptions: options.writeOptions } : {}),
      });
      if (vendorRc !== 0) return vendorRc;
    }

    for (const { item, expectedBytes, existingBytes } of inspected) {
      if (
        existingBytes !== null &&
        Buffer.compare(existingBytes, expectedBytes) === 0
      ) {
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

    for (const obsRel of obsoleteRelPaths) {
      await rm(resolve(configDir, obsRel), { force: true });
      options.stdout(`pruned\t${obsRel}`);
    }

    return 0;
  } catch (err) {
    options.stderr(err instanceof Error ? err.message : String(err));
    return err instanceof CliUsageError ? 2 : 1;
  }
}
