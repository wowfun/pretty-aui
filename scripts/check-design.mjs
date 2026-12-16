import { realpathSync, readFileSync, statSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { renderExpectedTokensCss } from "./compile-design.mjs";
import { lintConsumingStylesheet } from "./design/check-css.mjs";

export async function runDesignCheck(options = {}) {
  const repoRoot = options.repoRoot ?? process.cwd();
  const skipExternalRefs = Boolean(options.skipExternalRefs);
  const errors = [];
  const seenErrors = new Set();
  const pushError = (msg) => {
    if (!seenErrors.has(msg)) {
      seenErrors.add(msg);
      errors.push(msg);
    }
  };

  let rendered;
  try {
    rendered = await renderExpectedTokensCss(repoRoot);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
    return { ok: false, errors };
  }

  const { designPkg, markdown, model, formattedCss, targetCssPath } = rendered;

  // 1. Validate external @-reference graph (realpath-bounded within repoRoot & owning subtree DESIGN.md roots)
  if (!skipExternalRefs) {
    const fsAdapter = {
      resolveFromRoot: (relPath) => resolve(repoRoot, relPath),
      realpath: (absPath) => realpathSync(absPath),
      isWithinRoot: (realTarget, realRoot) => {
        const rel = relative(realRoot, realTarget);
        return (
          rel !== "" &&
          !rel.startsWith(`..${sep}`) &&
          rel !== ".." &&
          !isAbsolute(rel)
        );
      },
      existsFile: (realTarget) => {
        try {
          return statSync(realTarget).isFile();
        } catch {
          return false;
        }
      },
      readText: (realTarget) => readFileSync(realTarget, "utf8"),
    };

    const refFindings = designPkg.validateExternalReferenceGraph(
      markdown,
      repoRoot,
      fsAdapter,
    );
    for (const f of refFindings) {
      if (f.severity === "error") {
        pushError(`[${f.code}] ${f.message}`);
      }
    }

    // Discover and validate any standalone `<subtree>/DESIGN.md` under `packages/*`
    let pkgDirs = [];
    try {
      pkgDirs = await readdir(resolve(repoRoot, "packages"), {
        withFileTypes: true,
      });
    } catch {}
    for (const entry of pkgDirs) {
      if (!entry.isDirectory()) continue;
      const scopeRel = `packages/${entry.name}`;
      const subDesignAbs = resolve(repoRoot, scopeRel, "DESIGN.md");
      let subText = null;
      try {
        subText = await readFile(subDesignAbs, "utf8");
      } catch {
        continue;
      }
      const subFindings = designPkg.validateExternalReferenceGraph(
        subText,
        repoRoot,
        fsAdapter,
        5,
        scopeRel,
      );
      for (const f of subFindings) {
        if (f.severity === "error") {
          pushError(`[${f.code}] ${f.message}`);
        }
      }
    }
  }

  // 2. Validate alpha-composited WCAG 2.2 contrast rails on both light and dark modes
  for (const mode of ["light", "dark"]) {
    const violations = designPkg.validateSemanticContrast(
      model.modes[mode],
      mode,
    );
    for (const v of violations) {
      errors.push(
        `[CONTRAST_${mode.toUpperCase()}] ${v.rule}: actual ${v.actual}:1, expected ${v.expected}`,
      );
    }
  }

  // 3. Validate in-memory DTCG 2025.10 generation
  const dtcg = designPkg.emitDtcgArtifacts(model);
  if (
    dtcg.light.$schema !== designPkg.DTCG_FORMAT_SCHEMA ||
    dtcg.dark.$schema !== designPkg.DTCG_FORMAT_SCHEMA
  ) {
    errors.push("[DTCG_SCHEMA] Missing W3C DTCG 2025.10 $schema declaration");
  }

  // 4. Read-only freshness check on tracked tokens.css (never modifies disk!)
  const tokensPathToCheck = options.tokensCssPath ?? targetCssPath;
  let diskTokensCss = null;
  try {
    diskTokensCss = await readFile(tokensPathToCheck, "utf8");
  } catch {
    errors.push(
      `[STALE_TOKENS_CSS] Tracked tokens.css is missing at ${tokensPathToCheck} (run "pnpm compile:design")`,
    );
  }
  if (diskTokensCss !== null && diskTokensCss !== formattedCss) {
    errors.push(
      `[STALE_TOKENS_CSS] ${tokensPathToCheck} is out of sync with DESIGN.md (run "pnpm compile:design")`,
    );
  }

  // 5. CSS hygiene check across consuming stylesheets (excluding tokens.css)
  const stylesDir =
    options.stylesDir ??
    resolve(repoRoot, "packages/cli/registry/targets/web-dom/styles");
  let entries = [];
  try {
    entries = await readdir(stylesDir, { withFileTypes: true });
  } catch {
    errors.push(
      `[MISSING_STYLES_DIR] Styles directory missing at ${stylesDir}`,
    );
  }

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".css")) continue;
    if (entry.name === "tokens.css") continue;
    const cssText = await readFile(resolve(stylesDir, entry.name), "utf8");
    const cssFindings = lintConsumingStylesheet(entry.name, cssText);
    for (const finding of cssFindings) {
      errors.push(`[CSS_${finding.code}] ${finding.message}`);
    }
  }

  return { ok: errors.length === 0, errors };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const result = await runDesignCheck();
  if (!result.ok) {
    console.error(result.errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log(
      "Design system check passed (DESIGN.md spec, @-refs, WCAG 2.2 contrast rails, tokens.css freshness, and CSS hygiene).",
    );
  }
}
