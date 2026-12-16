import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.cwd();
const designDistDir = resolve(root, "packages/design/dist");
await mkdir(designDistDir, { recursive: true });

const designEntryUrl = pathToFileURL(resolve(designDistDir, "index.js")).href;
const { compileDesignSystem, emitDtcgArtifacts } = await import(designEntryUrl);

const markdown = await readFile(resolve(root, "DESIGN.md"), "utf8");
const compiled = compileDesignSystem(markdown, {
  enforceContractRoles: true,
});
if (!compiled.ok || !compiled.model) {
  const errors = compiled.findings
    .map((f) => `[${f.severity}:${f.code}] ${f.message}`)
    .join("\n");
  throw new Error(`DESIGN.md failed compilation during build:\n${errors}`);
}

const dtcg = emitDtcgArtifacts(compiled.model);

await Promise.all([
  writeFile(
    resolve(designDistDir, "tokens.light.dtcg.json"),
    `${JSON.stringify(dtcg.light, null, 2)}\n`,
    "utf8",
  ),
  writeFile(
    resolve(designDistDir, "tokens.dark.dtcg.json"),
    `${JSON.stringify(dtcg.dark, null, 2)}\n`,
    "utf8",
  ),
  writeFile(
    resolve(designDistDir, "tokens.resolver.json"),
    `${JSON.stringify(dtcg.resolver, null, 2)}\n`,
    "utf8",
  ),
  writeFile(
    resolve(designDistDir, "normalized-tokens.json"),
    `${JSON.stringify(compiled.model, null, 2)}\n`,
    "utf8",
  ),
]);

console.log(
  `Built @pretty-aui/design DTCG 2025.10 (light/dark/resolver) & normalized v${compiled.model.tokenContractVersion} artifacts.`,
);
