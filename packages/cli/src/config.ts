import { readFile, readdir } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  atomicWriteIfChanged,
  toPosixPath,
  type AtomicWriteOptions,
} from "./fs-replace.js";

export type TargetAssetKind = "tokens" | "styles" | "recipes" | "vendor-esm";
export type TargetCommand =
  "init" | "add" | "diff" | "vendor" | "sync" | "check";
export type DonorSlug = string;
export type VendorPackageSlug = "core" | "wikilink" | "session" | "acp";
export const VALID_VENDOR_PACKAGE_SLUGS = new Set<VendorPackageSlug>([
  "core",
  "wikilink",
  "session",
  "acp",
]);

export interface RegisteredTargetDescriptor {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly tokenContractVersion: string;
  readonly languages: readonly string[];
  readonly importModes: readonly string[];
  readonly assetKinds: readonly TargetAssetKind[];
  readonly supportedCommands: readonly TargetCommand[];
  readonly manifestPath: string;
}

export interface TargetsIndex {
  readonly schemaVersion: 1;
  readonly version: string;
  readonly defaultTarget: string;
  readonly targets: Record<string, RegisteredTargetDescriptor>;
}

export interface PrettyAuiConfig {
  readonly schemaVersion: 1;
  readonly target: string;
  readonly lang: "ts" | "js";
  readonly importMode: "package" | "vendor";
  readonly uiDir: string;
  readonly cssDir: string;
  readonly vendorDir?: string;
  readonly version?: string;
  readonly components?: readonly string[];
  readonly extraStyles?: readonly string[];
  readonly excludeStyles?: readonly string[];
  readonly vendorPackages?: readonly VendorPackageSlug[];
  readonly vendorEntries?: readonly string[];
  readonly hostScanDirs?: readonly string[];
  readonly hostScanIgnoreDirs?: readonly string[];
  readonly allowExtraFiles?: readonly string[];
}

export interface RegistryRecipeEntry {
  readonly name: string;
  readonly uiFile: string;
  readonly classicScript?: boolean;
  readonly derivedFrom?: readonly DonorSlug[];
  readonly recipeDeps: readonly string[];
  readonly styleDeps: readonly string[];
  readonly packageDeps: readonly VendorPackageSlug[];
}

export interface RegistryManifest {
  readonly schemaVersion: 1;
  readonly target: string;
  readonly version: string;
  readonly recipes: Record<string, RegistryRecipeEntry>;
  readonly styles: readonly string[];
  readonly donorCopyrights?: Readonly<Record<string, string>>;
  readonly vendorSpecifierMap: Record<string, string>;
  readonly vendorEntryClosures: Record<string, readonly string[]>;
  readonly vendorClosures: Record<VendorPackageSlug | "all", readonly string[]>;
  readonly allVendorFiles: readonly string[];
}

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

export function getCliPackageRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..");
}

export function getCliDistRoot(): string {
  return resolve(getCliPackageRoot(), "dist");
}

export async function loadTargetsIndex(): Promise<TargetsIndex> {
  const indexPath = resolve(getCliDistRoot(), "registry", "targets.json");
  return JSON.parse(await readFile(indexPath, "utf8")) as TargetsIndex;
}

export async function resolveRegisteredTarget(
  targetId: string,
  requiredCommand: TargetCommand,
): Promise<RegisteredTargetDescriptor> {
  const index = await loadTargetsIndex();
  const descriptor = Object.hasOwn(index.targets, targetId)
    ? index.targets[targetId]
    : undefined;
  if (!descriptor) {
    const known = Object.keys(index.targets).sort().join(", ");
    throw new CliUsageError(
      `Unknown target "${targetId}". Registered targets: ${known}`,
    );
  }
  if (!descriptor.supportedCommands.includes(requiredCommand)) {
    throw new CliUsageError(
      `Target "${targetId}" does not support "${requiredCommand}" (supported: ${descriptor.supportedCommands.join(", ")})`,
    );
  }
  return descriptor;
}

export async function loadRegistryManifest(
  targetId = "web-dom",
  requiredCommand: TargetCommand = "add",
): Promise<RegistryManifest> {
  const descriptor = await resolveRegisteredTarget(targetId, requiredCommand);
  const registryRoot = resolve(getCliDistRoot(), "registry");
  const manifestPath = resolve(registryRoot, descriptor.manifestPath);
  const relToRegistry = relative(registryRoot, manifestPath);
  if (
    relToRegistry === "" ||
    relToRegistry.startsWith("..") ||
    isAbsolute(relToRegistry)
  ) {
    throw new CliUsageError(
      `Invalid manifestPath "${descriptor.manifestPath}" for target "${targetId}"`,
    );
  }
  return JSON.parse(await readFile(manifestPath, "utf8")) as RegistryManifest;
}

export async function loadConfig(configPath: string): Promise<{
  config: PrettyAuiConfig;
  configDir: string;
  absConfigPath: string;
}> {
  const absConfigPath = resolve(configPath);
  let text: string;
  try {
    text = await readFile(absConfigPath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new CliUsageError(`Config file not found: ${absConfigPath}`);
    }
    throw err;
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch (err) {
    throw new CliUsageError(
      `Invalid JSON in ${absConfigPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (
    typeof parsedJson !== "object" ||
    parsedJson === null ||
    Array.isArray(parsedJson)
  ) {
    throw new CliUsageError(
      `Invalid config in ${absConfigPath}: expected a JSON object`,
    );
  }
  const raw = parsedJson as Record<string, unknown>;
  if (raw["schemaVersion"] !== 1) {
    throw new CliUsageError(`Unsupported schemaVersion in ${absConfigPath}`);
  }
  const rawTarget = raw["target"];
  if (
    rawTarget !== undefined &&
    (typeof rawTarget !== "string" || !rawTarget.trim())
  ) {
    throw new CliUsageError(
      `Invalid "target" in ${absConfigPath}: expected non-empty target id`,
    );
  }
  const target = typeof rawTarget === "string" ? rawTarget.trim() : "web-dom";
  const lang = raw["lang"];
  if (lang !== "ts" && lang !== "js") {
    throw new CliUsageError(
      `Invalid "lang" in ${absConfigPath}: expected "ts" or "js"`,
    );
  }
  const importMode = raw["importMode"];
  if (importMode !== "package" && importMode !== "vendor") {
    throw new CliUsageError(
      `Invalid "importMode" in ${absConfigPath}: expected "package" or "vendor"`,
    );
  }
  const uiDir = raw["uiDir"];
  const cssDir = raw["cssDir"];
  if (typeof uiDir !== "string" || !uiDir.trim()) {
    throw new CliUsageError(`Missing "uiDir" in ${absConfigPath}`);
  }
  if (typeof cssDir !== "string" || !cssDir.trim()) {
    throw new CliUsageError(`Missing "cssDir" in ${absConfigPath}`);
  }
  const vendorDir = raw["vendorDir"];
  if (
    importMode === "vendor" &&
    (typeof vendorDir !== "string" || !vendorDir.trim())
  ) {
    throw new CliUsageError(
      `"vendorDir" is required when "importMode" is "vendor"`,
    );
  }

  const parseOptionalStringArray = (
    key: string,
  ): readonly string[] | undefined => {
    const val = raw[key];
    if (val === undefined) return undefined;
    if (
      !Array.isArray(val) ||
      !val.every((item) => typeof item === "string" && item.trim().length > 0)
    ) {
      throw new CliUsageError(
        `Invalid "${key}" in ${absConfigPath}: expected an array of non-empty strings`,
      );
    }
    return val.map((item) => item.trim());
  };

  const rawVersion = raw["version"];
  if (
    rawVersion !== undefined &&
    (typeof rawVersion !== "string" || !rawVersion.trim())
  ) {
    throw new CliUsageError(
      `Invalid "version" in ${absConfigPath}: expected non-empty string`,
    );
  }
  const components = parseOptionalStringArray("components");
  const extraStyles = parseOptionalStringArray("extraStyles");
  const excludeStyles = parseOptionalStringArray("excludeStyles");
  const vendorEntries = parseOptionalStringArray("vendorEntries");
  const hostScanDirs = parseOptionalStringArray("hostScanDirs");
  const hostScanIgnoreDirs = parseOptionalStringArray("hostScanIgnoreDirs");
  const allowExtraFiles = parseOptionalStringArray("allowExtraFiles");
  const rawVendorPackages = parseOptionalStringArray("vendorPackages");
  let vendorPackages: readonly VendorPackageSlug[] | undefined;
  if (rawVendorPackages !== undefined) {
    for (const p of rawVendorPackages) {
      if (!VALID_VENDOR_PACKAGE_SLUGS.has(p as VendorPackageSlug)) {
        throw new CliUsageError(
          `Invalid package "${p}" in "vendorPackages" in ${absConfigPath}`,
        );
      }
    }
    if (vendorEntries !== undefined || hostScanDirs !== undefined) {
      throw new CliUsageError(
        `Cannot combine "vendorPackages" with "vendorEntries" or "hostScanDirs" in ${absConfigPath}`,
      );
    }
    vendorPackages = rawVendorPackages as readonly VendorPackageSlug[];
  }

  return {
    config: {
      schemaVersion: 1,
      target,
      lang,
      importMode,
      uiDir,
      cssDir,
      ...(typeof vendorDir === "string" && vendorDir.trim()
        ? { vendorDir }
        : {}),
      ...(typeof rawVersion === "string" ? { version: rawVersion.trim() } : {}),
      ...(components !== undefined ? { components } : {}),
      ...(extraStyles !== undefined ? { extraStyles } : {}),
      ...(excludeStyles !== undefined ? { excludeStyles } : {}),
      ...(vendorPackages !== undefined ? { vendorPackages } : {}),
      ...(vendorEntries !== undefined ? { vendorEntries } : {}),
      ...(hostScanDirs !== undefined ? { hostScanDirs } : {}),
      ...(hostScanIgnoreDirs !== undefined ? { hostScanIgnoreDirs } : {}),
      ...(allowExtraFiles !== undefined ? { allowExtraFiles } : {}),
    },
    configDir: dirname(absConfigPath),
    absConfigPath,
  };
}

export async function saveConfig(
  absConfigPath: string,
  config: PrettyAuiConfig,
  writeOptions?: AtomicWriteOptions,
): Promise<{ written: boolean }> {
  return atomicWriteIfChanged(
    absConfigPath,
    `${JSON.stringify(config, null, 2)}\n`,
    writeOptions,
  );
}

export function rewriteVendorSpecifiers(
  source: string,
  fromFileDirAbs: string,
  vendorDirAbs: string,
  specifierMap: Record<string, string>,
): string {
  const replaceSpecifier = (specifier: string): string => {
    const mapped = Object.hasOwn(specifierMap, specifier)
      ? specifierMap[specifier]
      : undefined;
    if (!mapped) return specifier;
    const targetAbs = resolve(vendorDirAbs, mapped);
    let rel = toPosixPath(relative(fromFileDirAbs, targetAbs));
    if (!rel.startsWith(".")) {
      rel = `./${rel}`;
    }
    return rel;
  };

  return source
    .replace(
      /(\bfrom\s+["'])(@pretty-aui\/[^"']+)(["'])/g,
      (_match, prefix: string, specifier: string, suffix: string) =>
        `${prefix}${replaceSpecifier(specifier)}${suffix}`,
    )
    .replace(
      /(\bimport\s+["'])(@pretty-aui\/[^"']+)(["'])/g,
      (_match, prefix: string, specifier: string, suffix: string) =>
        `${prefix}${replaceSpecifier(specifier)}${suffix}`,
    )
    .replace(
      /(\bimport\(\s*["'])(@pretty-aui\/[^"']+)(["']\s*\))/g,
      (_match, prefix: string, specifier: string, suffix: string) =>
        `${prefix}${replaceSpecifier(specifier)}${suffix}`,
    );
}

export interface PlannedManagedFile {
  readonly recipe: string;
  readonly isStyle: boolean;
  readonly isNotice?: boolean;
  readonly requiredCopyrights?: readonly string[];
  readonly requiredNoticeBlocks?: readonly string[];
  readonly relPath: string;
  readonly absPath: string;
  readonly expectedText: string;
}

export function extractRequiredNoticeBlocks(
  expectedNotice: string,
  requiredCopyrights: readonly string[],
): readonly string[] {
  const normalized = expectedNotice.replaceAll("\r\n", "\n");
  const donorSections: string[] = [];
  const headingMatches = [...normalized.matchAll(/^#{2,3}\s+.*$/gm)];
  for (let i = 0; i < headingMatches.length; i += 1) {
    const cur = headingMatches[i]!;
    if (!cur[0].startsWith("### ")) continue;
    const start = cur.index!;
    const end = headingMatches[i + 1]?.index ?? normalized.length;
    donorSections.push(normalized.slice(start, end).trim());
  }

  const licenseBodyMatch = normalized.match(
    /Permission is hereby granted, free of charge,[\s\S]*?OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE\nSOFTWARE\./,
  );
  const mitLicenseBody = licenseBodyMatch ? licenseBodyMatch[0].trim() : null;

  const blocks = new Set<string>();
  let needsSharedMitBody = false;
  for (const copyright of requiredCopyrights) {
    const matchedSection = donorSections.find((sec) => sec.includes(copyright));
    if (matchedSection) {
      blocks.add(matchedSection);
      if (mitLicenseBody && !matchedSection.includes(mitLicenseBody)) {
        needsSharedMitBody = true;
      }
    } else {
      blocks.add(copyright);
      needsSharedMitBody = true;
    }
  }
  if (needsSharedMitBody && mitLicenseBody) {
    blocks.add(mitLicenseBody);
  }
  return [...blocks];
}

export function resolveRecipeOrder(
  manifest: RegistryManifest,
  requested: readonly string[],
): {
  recipes: RegistryRecipeEntry[];
  styles: string[];
  donors: DonorSlug[];
} {
  const visited = new Set<string>();
  const ordered: RegistryRecipeEntry[] = [];
  const styleSet = new Set<string>();
  const donorSet = new Set<DonorSlug>();

  const visit = (name: string) => {
    if (visited.has(name)) return;
    const entry = Object.hasOwn(manifest.recipes, name)
      ? manifest.recipes[name]
      : undefined;
    if (!entry) {
      throw new CliUsageError(
        `Unknown recipe "${name}". Available: ${Object.keys(manifest.recipes).sort().join(", ")}`,
      );
    }
    visited.add(name);
    for (const dep of entry.recipeDeps) visit(dep);
    for (const css of entry.styleDeps) styleSet.add(css);
    for (const donor of entry.derivedFrom ?? []) donorSet.add(donor);
    ordered.push(entry);
  };

  for (const recipeName of requested) visit(recipeName);
  const styles = manifest.styles.filter((styleName) => styleSet.has(styleName));
  return { recipes: ordered, styles, donors: [...donorSet].sort() };
}

export async function planManagedFiles(
  manifest: RegistryManifest,
  config: PrettyAuiConfig,
  configDir: string,
  recipeNames: readonly string[],
  extraStyles: readonly string[] = [],
  excludeStyles: readonly string[] = [],
): Promise<PlannedManagedFile[]> {
  const { recipes, styles, donors } = resolveRecipeOrder(manifest, recipeNames);
  const excludedSet = new Set(excludeStyles);
  for (const cssName of [...extraStyles, ...excludeStyles]) {
    if (!manifest.styles.includes(cssName)) {
      throw new CliUsageError(
        `Unknown stylesheet "${cssName}". Available: ${manifest.styles.join(", ")}`,
      );
    }
  }
  const styleSet = new Set(
    [...styles, ...extraStyles].filter((s) => !excludedSet.has(s)),
  );
  const orderedStyles = manifest.styles.filter((styleName) =>
    styleSet.has(styleName),
  );
  const distTargetDir = resolve(
    getCliDistRoot(),
    "registry",
    "targets",
    manifest.target,
  );
  const stylePlans = await Promise.all(
    orderedStyles.map(async (cssName): Promise<PlannedManagedFile> => {
      const absPath = resolve(configDir, config.cssDir, cssName);
      const relPath = toPosixPath(relative(configDir, absPath));
      const expectedText = await readFile(
        resolve(distTargetDir, "styles", cssName),
        "utf8",
      );
      return {
        recipe: `style:${cssName}`,
        isStyle: true,
        relPath,
        absPath,
        expectedText,
      };
    }),
  );

  const vendorDirAbs =
    config.importMode === "vendor" && config.vendorDir
      ? resolve(configDir, config.vendorDir)
      : null;

  const recipePlans = await Promise.all(
    recipes.map(async (recipe): Promise<PlannedManagedFile> => {
      const isClassic = Boolean(recipe.classicScript);
      const ext = isClassic ? "js" : config.lang;
      const outFilename = `${recipe.uiFile}.${ext}`;
      const absPath = resolve(configDir, config.uiDir, outFilename);
      const relPath = toPosixPath(relative(configDir, absPath));
      const srcFolder = isClassic || config.lang === "js" ? "js" : "ts";
      let expectedText = await readFile(
        resolve(distTargetDir, srcFolder, `${recipe.uiFile}.${srcFolder}`),
        "utf8",
      );

      if (!isClassic && vendorDirAbs) {
        expectedText = rewriteVendorSpecifiers(
          expectedText,
          dirname(absPath),
          vendorDirAbs,
          manifest.vendorSpecifierMap,
        );
      }

      return {
        recipe: recipe.name,
        isStyle: false,
        relPath,
        absPath,
        expectedText,
      };
    }),
  );

  const planned: PlannedManagedFile[] = [...stylePlans, ...recipePlans];

  if (donors.length > 0 && config.importMode !== "vendor") {
    const noticeAbs = resolve(
      configDir,
      config.uiDir,
      "THIRD_PARTY_NOTICES.md",
    );
    const noticeRel = toPosixPath(relative(configDir, noticeAbs));
    const expectedNotice = await readFile(
      resolve(getCliDistRoot(), "registry", "THIRD_PARTY_NOTICES.md"),
      "utf8",
    );
    const requiredCopyrights = donors.flatMap((d) =>
      manifest.donorCopyrights?.[d] ? [manifest.donorCopyrights[d]!] : [],
    );
    planned.push({
      recipe: "notice:THIRD_PARTY_NOTICES.md",
      isStyle: false,
      isNotice: true,
      requiredCopyrights,
      requiredNoticeBlocks: extractRequiredNoticeBlocks(
        expectedNotice,
        requiredCopyrights,
      ),
      relPath: noticeRel,
      absPath: noticeAbs,
      expectedText: expectedNotice,
    });
  }

  return planned;
}

async function readDirNames(dirPath: string): Promise<Set<string>> {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true });
    return new Set(entries.filter((e) => !e.isDirectory()).map((e) => e.name));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return new Set();
    throw err;
  }
}

export async function discoverInstalledManagedFiles(
  manifest: RegistryManifest,
  config: PrettyAuiConfig,
  configDir: string,
): Promise<PlannedManagedFile[]> {
  const uiFiles = await readDirNames(resolve(configDir, config.uiDir));
  const cssFiles = await readDirNames(resolve(configDir, config.cssDir));

  const installedRecipes: string[] = [];
  for (const recipe of Object.values(manifest.recipes)) {
    const ext = recipe.classicScript ? "js" : config.lang;
    if (uiFiles.has(`${recipe.uiFile}.${ext}`)) {
      installedRecipes.push(recipe.name);
    }
  }

  const installedStyles = manifest.styles.filter((styleName) =>
    cssFiles.has(styleName),
  );
  if (installedRecipes.length === 0 && installedStyles.length === 0) {
    return [];
  }
  return planManagedFiles(
    manifest,
    config,
    configDir,
    installedRecipes,
    installedStyles,
    config.excludeStyles ?? [],
  );
}

/**
 * Single canonical managed-file planner shared across `add`, `diff`, `sync`, and `check`.
 */
export async function planFromConfig(
  manifest: RegistryManifest,
  config: PrettyAuiConfig,
  configDir: string,
  explicitRecipes?: readonly string[],
): Promise<{
  planned: PlannedManagedFile[];
  excludedComponentStyles: string[];
}> {
  const excludeStyles = config.excludeStyles ?? [];
  const excludedSet = new Set(excludeStyles);

  if (explicitRecipes !== undefined && explicitRecipes.length > 0) {
    const { styles } = resolveRecipeOrder(manifest, explicitRecipes);
    const planned = await planManagedFiles(
      manifest,
      config,
      configDir,
      explicitRecipes,
      [],
      excludeStyles,
    );
    return {
      planned,
      excludedComponentStyles: styles.filter((s) => excludedSet.has(s)),
    };
  }

  if (config.components && config.components.length > 0) {
    const { styles } = resolveRecipeOrder(manifest, config.components);
    const planned = await planManagedFiles(
      manifest,
      config,
      configDir,
      config.components,
      config.extraStyles ?? [],
      excludeStyles,
    );
    return {
      planned,
      excludedComponentStyles: styles.filter((s) => excludedSet.has(s)),
    };
  }

  return {
    planned: await discoverInstalledManagedFiles(manifest, config, configDir),
    excludedComponentStyles: [],
  };
}
