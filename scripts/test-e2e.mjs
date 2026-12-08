import { execFileSync, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

if (!process.env.PRETTY_AUI_DIST_ROOT) {
  execFileSync("pnpm", ["build"], { cwd: root, stdio: "inherit" });
}

const environment = { ...process.env };
delete environment.FORCE_COLOR;
delete environment.NO_COLOR;

const cliPath = fileURLToPath(import.meta.resolve("@playwright/test/cli"));
const args = process.argv.slice(2);
if (args[0] === "--") {
  args.shift();
}
const result = spawnSync(process.execPath, [cliPath, "test", ...args], {
  cwd: root,
  env: environment,
  stdio: "inherit",
});

if (result.error) {
  throw result.error;
}

process.exitCode = result.status ?? 1;
