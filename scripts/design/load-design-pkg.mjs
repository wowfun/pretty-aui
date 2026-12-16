import { resolve } from "node:path";
import esbuild from "esbuild";

/**
 * Loads `@pretty-aui/design` directly from TypeScript source in memory (zero disk writes)
 * so `pnpm check:design` works on a clean checkout before `pnpm build` runs.
 */
const designModuleCache = new Map();

export async function loadDesignPackageInMemory(repoRoot) {
  const key = resolve(repoRoot);
  let pending = designModuleCache.get(key);
  if (!pending) {
    pending = (async () => {
      const entry = resolve(key, "packages/design/src/index.ts");
      const result = await esbuild.build({
        absWorkingDir: key,
        entryPoints: [entry],
        bundle: true,
        write: false,
        format: "esm",
        platform: "neutral",
        target: "es2023",
      });
      const code = result.outputFiles[0]?.text;
      if (!code) {
        throw new Error(
          "Failed to bundle packages/design/src/index.ts in memory",
        );
      }
      const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
      return import(dataUrl);
    })();
    designModuleCache.set(key, pending);
  }
  return pending;
}
