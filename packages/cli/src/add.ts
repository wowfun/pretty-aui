import { dirname, resolve } from "node:path";
import {
  CliUsageError,
  getCliPackageRoot,
  loadConfig,
  loadRegistryManifest,
  planManagedFiles,
} from "./config.js";
import {
  assertNoSymlinkAncestors,
  atomicReplaceBytes,
  readExistingRegularFile,
  validateTargetRoot,
  type AtomicWriteOptions,
} from "./fs-replace.js";

export async function runAddCommand(options: {
  configPath: string;
  recipes: readonly string[];
  overwrite: boolean;
  stdout: (line: string) => void;
  stderr: (line: string) => void;
  writeOptions?: AtomicWriteOptions;
}): Promise<number> {
  if (options.recipes.length === 0) {
    options.stderr("Expected at least one recipe name for `pretty-aui add`.");
    return 2;
  }

  try {
    const { config, configDir } = await loadConfig(options.configPath);
    const manifest = await loadRegistryManifest(config.target, "add");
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
      options.recipes,
    );

    const checkedParentDirs = new Set<string>([uiDirAbs, cssDirAbs]);
    for (const item of planned) {
      const parentDir = dirname(item.absPath);
      if (!checkedParentDirs.has(parentDir)) {
        await assertNoSymlinkAncestors(parentDir);
        checkedParentDirs.add(parentDir);
      }
    }

    // Preflight and read existing destination files once before writing any file
    const inspected = await Promise.all(
      planned.map(async (item) => ({
        item,
        expectedBytes: Buffer.from(item.expectedText, "utf8"),
        existingBytes: await readExistingRegularFile(item.absPath),
      })),
    );

    for (const { item, expectedBytes, existingBytes } of inspected) {
      if (existingBytes !== null) {
        if (Buffer.compare(existingBytes, expectedBytes) === 0) {
          options.stdout(`unchanged\t${item.relPath}`);
          continue;
        }
        if (!options.overwrite) {
          options.stdout(`preserved\t${item.relPath}`);
          continue;
        }
      }

      await atomicReplaceBytes(
        item.absPath,
        expectedBytes,
        options.writeOptions,
      );
      options.stdout(`installed\t${item.relPath}`);
    }

    return 0;
  } catch (err) {
    options.stderr(err instanceof Error ? err.message : String(err));
    return err instanceof CliUsageError ? 2 : 1;
  }
}
