import { readFile } from "node:fs/promises";
import {
  CliUsageError,
  loadConfig,
  loadRegistryManifest,
  planFromConfig,
  type PlannedManagedFile,
} from "./config.js";

export type FileDiffState = "clean" | "modified" | "missing";

export interface ClassifiedManagedFile {
  readonly planned: PlannedManagedFile;
  readonly state: FileDiffState;
  readonly diskText: string | null;
  readonly unifiedDiff: string | null;
}

export function classifyPlannedBuffer(
  planned: PlannedManagedFile,
  existingBytes: Buffer | null,
  options: { includeDiff?: boolean } = {},
): ClassifiedManagedFile {
  const wantDiff = options.includeDiff ?? true;
  if (existingBytes === null) {
    return {
      planned,
      state: "missing",
      diskText: null,
      unifiedDiff: null,
    };
  }

  const diskText = existingBytes.toString("utf8");
  const normalizedDisk = diskText.replaceAll("\r\n", "\n");
  const requiredBlocks =
    planned.requiredNoticeBlocks ?? planned.requiredCopyrights;

  if (
    diskText === planned.expectedText ||
    (planned.isNotice &&
      requiredBlocks !== undefined &&
      requiredBlocks.length > 0 &&
      requiredBlocks.every((block) => normalizedDisk.includes(block)))
  ) {
    return {
      planned,
      state: "clean",
      diskText,
      unifiedDiff: null,
    };
  }

  return {
    planned,
    state: "modified",
    diskText,
    unifiedDiff: wantDiff
      ? formatUnifiedDiff(
          `registry/${planned.relPath}`,
          `local/${planned.relPath}`,
          planned.expectedText,
          diskText,
        )
      : null,
  };
}

export async function classifyPlannedFile(
  planned: PlannedManagedFile,
  options: { includeDiff?: boolean } = {},
): Promise<ClassifiedManagedFile> {
  let existingBytes: Buffer | null = null;
  try {
    existingBytes = await readFile(planned.absPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw err;
    }
  }
  return classifyPlannedBuffer(planned, existingBytes, options);
}

export async function reportPlannedDrift(
  planned: readonly PlannedManagedFile[],
  stdout: (line: string) => void,
): Promise<boolean> {
  let hasDrift = false;
  for (const item of planned) {
    const classified = await classifyPlannedFile(item, { includeDiff: true });
    stdout(`${classified.state}\t${item.relPath}`);
    if (classified.state !== "clean") {
      hasDrift = true;
      if (classified.unifiedDiff) {
        stdout(classified.unifiedDiff);
      }
    }
  }
  return hasDrift;
}

export function formatUnifiedDiff(
  oldLabel: string,
  newLabel: string,
  oldText: string,
  newText: string,
): string {
  if (oldText === newText) return "";
  const oldLines = oldText.split("\n");
  const newLines = newText.split("\n");
  const output: string[] = [`--- ${oldLabel}`, `+++ ${newLabel}`];

  let start = 0;
  while (
    start < oldLines.length &&
    start < newLines.length &&
    oldLines[start] === newLines[start]
  ) {
    start += 1;
  }
  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (
    oldEnd >= start &&
    newEnd >= start &&
    oldLines[oldEnd] === newLines[newEnd]
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const contextBefore = Math.max(0, start - 2);
  const contextAfterOld = Math.min(oldLines.length - 1, oldEnd + 2);
  const contextAfterNew = Math.min(newLines.length - 1, newEnd + 2);

  output.push(
    `@@ -${contextBefore + 1},${Math.max(0, contextAfterOld - contextBefore + 1)} +${contextBefore + 1},${Math.max(0, contextAfterNew - contextBefore + 1)} @@`,
  );
  for (let i = contextBefore; i < start; i += 1) {
    output.push(` ${oldLines[i]}`);
  }
  for (let i = start; i <= oldEnd; i += 1) {
    output.push(`-${oldLines[i]}`);
  }
  for (let i = start; i <= newEnd; i += 1) {
    output.push(`+${newLines[i]}`);
  }
  for (let i = oldEnd + 1; i <= contextAfterOld; i += 1) {
    output.push(` ${oldLines[i]}`);
  }
  return output.join("\n");
}

export async function runDiffCommand(options: {
  configPath: string;
  recipes: readonly string[];
  check: boolean;
  stdout: (line: string) => void;
  stderr?: (line: string) => void;
}): Promise<number> {
  try {
    const { config, configDir } = await loadConfig(options.configPath);
    const manifest = await loadRegistryManifest(config.target, "diff");

    const { planned } = await planFromConfig(
      manifest,
      config,
      configDir,
      options.recipes.length > 0 ? options.recipes : undefined,
    );

    if (planned.length === 0) {
      options.stdout("No managed UI files found.");
      return 0;
    }

    const hasDrift = await reportPlannedDrift(planned, options.stdout);
    return options.check && hasDrift ? 1 : 0;
  } catch (err) {
    (options.stderr ?? options.stdout)(
      err instanceof Error ? err.message : String(err),
    );
    return err instanceof CliUsageError ? 2 : 1;
  }
}
