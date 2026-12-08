import { readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

const root = process.cwd();
const targets = [
  resolve(root, "dist"),
  resolve(root, "examples/workbench/dist"),
  resolve(root, ".local/package"),
];

const packagesDir = resolve(root, "packages");
for (const entry of await readdir(packagesDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  targets.push(resolve(packagesDir, entry.name, "dist"));
  targets.push(resolve(packagesDir, entry.name, "tsconfig.tsbuildinfo"));
}

await Promise.all(
  targets.map((target) => rm(target, { recursive: true, force: true })),
);
