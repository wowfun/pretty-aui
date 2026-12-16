import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import prettier from "prettier";
import { emitWebDomTokensCss } from "./design/emitters/web-dom.mjs";
import { loadDesignPackageInMemory } from "./design/load-design-pkg.mjs";

export async function renderExpectedTokensCss(repoRoot) {
  const designPkg = await loadDesignPackageInMemory(repoRoot);
  const designMdPath = resolve(repoRoot, "DESIGN.md");
  const markdown = await readFile(designMdPath, "utf8");
  const compiled = designPkg.compileDesignSystem(markdown, {
    enforceContractRoles: true,
  });
  if (!compiled.ok || !compiled.model) {
    const errors = compiled.findings
      .map((f) => `[${f.severity}:${f.code}] ${f.message}`)
      .join("\n");
    throw new Error(`DESIGN.md failed compilation:\n${errors}`);
  }
  const rawCss = emitWebDomTokensCss(compiled.model);
  const targetCssPath = resolve(
    repoRoot,
    "packages/cli/registry/targets/web-dom/styles/tokens.css",
  );
  const prettierConfig = (await prettier.resolveConfig(targetCssPath)) ?? {};
  const formattedCss = await prettier.format(rawCss, {
    ...prettierConfig,
    filepath: targetCssPath,
  });
  return {
    designPkg,
    markdown,
    model: compiled.model,
    formattedCss,
    targetCssPath,
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const root = process.cwd();
  const { formattedCss, targetCssPath } = await renderExpectedTokensCss(root);
  await writeFile(targetCssPath, formattedCss, "utf8");
  console.log(`Compiled DESIGN.md -> ${targetCssPath}`);
}
