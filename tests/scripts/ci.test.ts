import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach } from "vitest";
import { runCli } from "../../packages/cli/src/index.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pretty-aui-ci-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("CI package scripts", () => {
  it("references scripts that exist in package.json", async () => {
    const [workflow, packageText] = await Promise.all([
      readFile(".github/workflows/ci.yml", "utf8"),
      readFile("package.json", "utf8"),
    ]);
    const scripts = Object.keys(
      (JSON.parse(packageText) as { scripts: Record<string, string> }).scripts,
    );
    const builtIns = new Set(["exec", "install"]);
    const referenced = [...workflow.matchAll(/^\s*- run: pnpm ([\w:-]+)\s*$/gm)]
      .map((match) => match[1]!)
      .filter((script) => !builtIns.has(script));

    expect(referenced).not.toHaveLength(0);
    expect(referenced.filter((script) => !scripts.includes(script))).toEqual(
      [],
    );
  });

  it("requires SHA256SUMS.txt and rejects altered archives at the test-installed-package handoff", async () => {
    const dir = await makeTempDir();
    const scriptPath = resolve("scripts/test-installed-package.sh");
    const archivePath = join(dir, "sample-0.3.0-rc.1.tgz");
    await writeFile(archivePath, "synthetic-archive-bytes", "utf8");

    // 1. Missing SHA256SUMS.txt must fail before invoking package manager
    let missingErr = "";
    try {
      execFileSync("bash", [scriptPath, "npm", dir], {
        stdio: "pipe",
        encoding: "utf8",
      });
    } catch (err) {
      const e = err as { status?: number; stderr?: string };
      expect(e.status).toBe(1);
      missingErr = e.stderr ?? "";
    }
    expect(missingErr).toContain("SHA256SUMS.txt");

    // 2. Altered archive after manifest generation must fail sha256sum -c
    const digest = createHash("sha256")
      .update("synthetic-archive-bytes")
      .digest("hex");
    await writeFile(
      join(dir, "SHA256SUMS.txt"),
      `${digest}  sample-0.3.0-rc.1.tgz\n`,
      "utf8",
    );
    await writeFile(archivePath, "tampered-archive-bytes", "utf8");

    let tamperedStatus = 0;
    try {
      execFileSync("bash", [scriptPath, "npm", dir], {
        stdio: "pipe",
        encoding: "utf8",
      });
    } catch (err) {
      tamperedStatus = (err as { status?: number }).status ?? 1;
    }
    expect(tamperedStatus).not.toBe(0);
  });

  it("verifies completeness of generated workbench stylesheets and vendor chunks before fast-returning and retries after interrupted preparation", async () => {
    const { prepareWorkbenchArtifacts } = (await import(
      pathToFileURL(resolve("examples/workbench/server.mjs")).href
    )) as {
      prepareWorkbenchArtifacts: (opts?: {
        outRoot?: string;
        skipCliStaleCheck?: boolean;
        runCliImpl?: typeof runCli;
        buildParityImpl?: (ctx: {
          parityEntryPath: string;
          parityOutPath: string;
        }) => Promise<void>;
      }) => Promise<void>;
    };
    const outRoot = await makeTempDir();
    let cliInvocations: string[] = [];
    let parityBuilds = 0;

    const runPrepare = (failOnAdd = false) =>
      prepareWorkbenchArtifacts({
        outRoot,
        skipCliStaleCheck: true,
        runCliImpl: async (
          argv: readonly string[],
          io?: Parameters<typeof runCli>[1],
        ) => {
          cliInvocations.push(argv[0]!);
          if (failOnAdd && argv[0] === "add") {
            throw new Error("Simulated interrupted workbench preparation");
          }
          return runCli([...argv], io);
        },
        buildParityImpl: async ({
          parityOutPath,
        }: {
          parityOutPath: string;
        }) => {
          parityBuilds += 1;
          await writeFile(parityOutPath, "export const PARITY_OK = true;\n");
        },
      });

    // 1. Interrupted preparation rejects and leaves subsequent retry free to complete
    await expect(runPrepare(true)).rejects.toThrow(/Simulated interrupted/);
    cliInvocations = [];
    await runPrepare(false);
    expect(cliInvocations).toEqual(["vendor", "init", "add"]);
    expect(parityBuilds).toBe(1);

    const tokensCssPath = join(
      outRoot,
      "peval",
      "assets",
      "peval",
      "styles",
      "tokens.css",
    );
    expect((await stat(tokensCssPath)).size).toBeGreaterThan(0);

    // 2. Clean fast path runs zero CLI or bundle steps
    cliInvocations = [];
    await runPrepare(false);
    expect(cliInvocations).toEqual([]);
    expect(parityBuilds).toBe(1);

    // 3. Deleting only generated tokens.css triggers incremental recipe/style repair instead of returning incomplete output
    await rm(tokensCssPath);
    cliInvocations = [];
    await runPrepare(false);
    expect(cliInvocations).toEqual(["init", "add"]);
    expect(parityBuilds).toBe(1);
    expect((await stat(tokensCssPath)).size).toBeGreaterThan(0);

    // 4. Deleting a single vendor chunk triggers incremental vendor repair
    const chunksDir = join(
      outRoot,
      "peval",
      "assets",
      "peval",
      "vendor",
      "chunks",
    );
    const chunkFiles = (await readdir(chunksDir)).filter((f) =>
      f.endsWith(".js"),
    );
    expect(chunkFiles.length).toBeGreaterThan(0);
    const victimChunk = join(chunksDir, chunkFiles[0]!);
    await rm(victimChunk);

    cliInvocations = [];
    await runPrepare(false);
    expect(cliInvocations).toEqual(["vendor"]);
    expect(parityBuilds).toBe(1);
    expect((await stat(victimChunk)).size).toBeGreaterThan(0);
  });
});
