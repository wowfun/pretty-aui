import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  getCliPackageRoot,
  loadConfig,
  loadRegistryManifest,
  planManagedFiles,
} from "./config.js";
import {
  atomicWriteIfChanged,
  validateSafeTargetDir,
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

  const manifest = await loadRegistryManifest();
  const { config, configDir } = await loadConfig(options.configPath);
  const cliRoot = getCliPackageRoot();

  await validateSafeTargetDir(resolve(configDir, config.uiDir), [cliRoot]);
  await validateSafeTargetDir(resolve(configDir, config.cssDir), [cliRoot]);

  const planned = await planManagedFiles(
    manifest,
    config,
    configDir,
    options.recipes,
  );

  for (const item of planned) {
    let existingText: string | null = null;
    try {
      const stats = await lstat(item.absPath);
      if (stats.isSymbolicLink()) {
        throw new Error(`Refusing to overwrite symlink: ${item.absPath}`);
      }
      if (!stats.isFile()) {
        throw new Error(
          `Refusing to overwrite non-file entry: ${item.absPath}`,
        );
      }
      existingText = await readFile(item.absPath, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw err;
      }
    }

    if (existingText !== null) {
      if (existingText === item.expectedText) {
        options.stdout(`unchanged\t${item.relPath}`);
        continue;
      }
      if (!options.overwrite) {
        options.stdout(`preserved\t${item.relPath}`);
        continue;
      }
    }

    const result = await atomicWriteIfChanged(
      item.absPath,
      item.expectedText,
      options.writeOptions,
    );
    options.stdout(
      `${result.written ? "installed" : "unchanged"}\t${item.relPath}`,
    );
  }

  return 0;
}
