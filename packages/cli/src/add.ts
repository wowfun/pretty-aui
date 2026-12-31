import { dirname, resolve } from "node:path";
import {
  CliUsageError,
  getCliPackageRoot,
  loadConfig,
  loadRegistryManifest,
  planFromConfig,
  saveConfig,
} from "./config.js";
import { classifyPlannedBuffer } from "./diff.js";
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
    const { config, configDir, absConfigPath } = await loadConfig(
      options.configPath,
    );
    const manifest = await loadRegistryManifest(config.target, "add");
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

    const { planned } = await planFromConfig(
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

    for (const { item, expectedBytes, classified } of inspected) {
      if (classified.state === "clean") {
        options.stdout(`unchanged\t${item.relPath}`);
        continue;
      }
      if (classified.state === "modified" && !options.overwrite) {
        options.stdout(`preserved\t${item.relPath}`);
        continue;
      }

      await atomicReplaceBytes(
        item.absPath,
        expectedBytes,
        options.writeOptions,
      );
      options.stdout(`installed\t${item.relPath}`);
    }

    const mergedComponents = [...(config.components ?? [])];
    for (const recipeName of options.recipes) {
      if (!mergedComponents.includes(recipeName)) {
        mergedComponents.push(recipeName);
      }
    }
    await saveConfig(
      absConfigPath,
      { ...config, components: mergedComponents },
      options.writeOptions,
    );

    return 0;
  } catch (err) {
    options.stderr(err instanceof Error ? err.message : String(err));
    return err instanceof CliUsageError ? 2 : 1;
  }
}
