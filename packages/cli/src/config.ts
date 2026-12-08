import { readFile, readdir } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { toPosixPath } from "./fs-replace.js";

export interface PrettyAuiConfig {
  readonly schemaVersion: 1;
  readonly lang: "ts" | "js";
  readonly importMode: "package" | "vendor";
  readonly uiDir: string;
  readonly cssDir: string;
  readonly vendorDir?: string;
}

export interface RegistryRecipeEntry {
  readonly name: string;
  readonly uiFile: string;
  readonly classicScript?: boolean;
  readonly recipeDeps: readonly string[];
  readonly styleDeps: readonly string[];
  readonly packageDeps: readonly ("core" | "wikilink" | "session" | "acp")[];
}

export interface RegistryManifest {
  readonly schemaVersion: 1;
  readonly version: string;
  readonly recipes: Record<string, RegistryRecipeEntry>;
  readonly styles: readonly string[];
  readonly vendorSpecifierMap: Record<string, string>;
  readonly vendorClosures: Record<
    "core" | "wikilink" | "session" | "acp" | "all",
    readonly string[]
  >;
  readonly allVendorFiles: readonly string[];
}

export function getCliPackageRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..");
}

export function getCliDistRoot(): string {
  return resolve(getCliPackageRoot(), "dist");
}

export async function loadRegistryManifest(): Promise<RegistryManifest> {
  const manifestPath = resolve(getCliDistRoot(), "registry", "manifest.json");
  return JSON.parse(await readFile(manifestPath, "utf8")) as RegistryManifest;
}

export async function loadConfig(configPath: string): Promise<{
  config: PrettyAuiConfig;
  configDir: string;
  absConfigPath: string;
}> {
  const absConfigPath = resolve(configPath);
  const raw = JSON.parse(await readFile(absConfigPath, "utf8")) as Record<
    string,
    unknown
  >;
  if (raw["schemaVersion"] !== 1) {
    throw new Error(`Unsupported schemaVersion in ${absConfigPath}`);
  }
  const lang = raw["lang"];
  if (lang !== "ts" && lang !== "js") {
    throw new Error(
      `Invalid "lang" in ${absConfigPath}: expected "ts" or "js"`,
    );
  }
  const importMode = raw["importMode"];
  if (importMode !== "package" && importMode !== "vendor") {
    throw new Error(
      `Invalid "importMode" in ${absConfigPath}: expected "package" or "vendor"`,
    );
  }
  const uiDir = raw["uiDir"];
  const cssDir = raw["cssDir"];
  if (typeof uiDir !== "string" || !uiDir.trim()) {
    throw new Error(`Missing "uiDir" in ${absConfigPath}`);
  }
  if (typeof cssDir !== "string" || !cssDir.trim()) {
    throw new Error(`Missing "cssDir" in ${absConfigPath}`);
  }
  const vendorDir = raw["vendorDir"];
  if (
    importMode === "vendor" &&
    (typeof vendorDir !== "string" || !vendorDir.trim())
  ) {
    throw new Error(`"vendorDir" is required when "importMode" is "vendor"`);
  }

  return {
    config: {
      schemaVersion: 1,
      lang,
      importMode,
      uiDir,
      cssDir,
      ...(typeof vendorDir === "string" && vendorDir.trim()
        ? { vendorDir }
        : {}),
    },
    configDir: dirname(absConfigPath),
    absConfigPath,
  };
}

export function rewriteVendorSpecifiers(
  source: string,
  fromFileDirAbs: string,
  vendorDirAbs: string,
  specifierMap: Record<string, string>,
): string {
  const replaceSpecifier = (specifier: string): string => {
    const mapped = specifierMap[specifier];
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
      /(\bimport\(\s*["'])(@pretty-aui\/[^"']+)(["']\s*\))/g,
      (_match, prefix: string, specifier: string, suffix: string) =>
        `${prefix}${replaceSpecifier(specifier)}${suffix}`,
    );
}

export interface PlannedManagedFile {
  readonly recipe: string;
  readonly isStyle: boolean;
  readonly relPath: string;
  readonly absPath: string;
  readonly expectedText: string;
}

export function resolveRecipeOrder(
  manifest: RegistryManifest,
  requested: readonly string[],
): { recipes: RegistryRecipeEntry[]; styles: string[] } {
  const visited = new Set<string>();
  const ordered: RegistryRecipeEntry[] = [];
  const styleSet = new Set<string>();

  const visit = (name: string) => {
    if (visited.has(name)) return;
    const entry = manifest.recipes[name];
    if (!entry) {
      throw new Error(
        `Unknown recipe "${name}". Available: ${Object.keys(manifest.recipes).sort().join(", ")}`,
      );
    }
    visited.add(name);
    for (const dep of entry.recipeDeps) visit(dep);
    for (const css of entry.styleDeps) styleSet.add(css);
    ordered.push(entry);
  };

  for (const recipeName of requested) visit(recipeName);
  const styles = manifest.styles.filter((styleName) => styleSet.has(styleName));
  return { recipes: ordered, styles };
}

export async function planManagedFiles(
  manifest: RegistryManifest,
  config: PrettyAuiConfig,
  configDir: string,
  recipeNames: readonly string[],
  extraStyles: readonly string[] = [],
): Promise<PlannedManagedFile[]> {
  const { recipes, styles } = resolveRecipeOrder(manifest, recipeNames);
  const styleSet = new Set([...styles, ...extraStyles]);
  const orderedStyles = manifest.styles.filter((styleName) =>
    styleSet.has(styleName),
  );
  const distRegistry = resolve(getCliDistRoot(), "registry");
  const planned: PlannedManagedFile[] = [];

  for (const cssName of orderedStyles) {
    const absPath = resolve(configDir, config.cssDir, cssName);
    const relPath = toPosixPath(relative(configDir, absPath));
    const expectedText = await readFile(
      resolve(distRegistry, "styles", cssName),
      "utf8",
    );
    planned.push({
      recipe: `style:${cssName}`,
      isStyle: true,
      relPath,
      absPath,
      expectedText,
    });
  }

  const vendorDirAbs =
    config.importMode === "vendor" && config.vendorDir
      ? resolve(configDir, config.vendorDir)
      : null;

  for (const recipe of recipes) {
    const isClassic = Boolean(recipe.classicScript);
    const ext = isClassic ? "js" : config.lang;
    const outFilename = `${recipe.uiFile}.${ext}`;
    const absPath = resolve(configDir, config.uiDir, outFilename);
    const relPath = toPosixPath(relative(configDir, absPath));
    const srcFolder = isClassic || config.lang === "js" ? "js" : "ts";
    let expectedText = await readFile(
      resolve(distRegistry, srcFolder, `${recipe.uiFile}.${srcFolder}`),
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

    planned.push({
      recipe: recipe.name,
      isStyle: false,
      relPath,
      absPath,
      expectedText,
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
  );
}
