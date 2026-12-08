import { execFileSync } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  getCliDistRoot,
  loadRegistryManifest,
  runCli,
} from "../../packages/cli/src/index.js";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const TSC_BIN = resolve(REPO_ROOT, "node_modules", "typescript", "bin", "tsc");

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pretty-aui-cli-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

function createLogCapture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    stdout: (line: string) => out.push(line),
    stderr: (line: string) => err.push(line),
  };
}

describe("CLI registry artifacts & JSDoc emission", () => {
  it("emits classic color-scheme-bootstrap.js, // @ts-check JSDoc modules, and byte-0 Zod jitless banner", async () => {
    const distRoot = getCliDistRoot();
    const manifest = await loadRegistryManifest();

    const bootstrapJs = await readFile(
      resolve(distRoot, "registry", "js", "color-scheme-bootstrap.js"),
      "utf8",
    );
    expect(bootstrapJs).not.toMatch(/\bimport\s/);
    expect(bootstrapJs).not.toMatch(/\bexport\s/);
    expect(bootstrapJs).toContain("data-aui-resolved-theme");

    for (const rec of Object.values(manifest.recipes)) {
      if (rec.classicScript) continue;
      const jsText = await readFile(
        resolve(distRoot, "registry", "js", `${rec.uiFile}.js`),
        "utf8",
      );
      expect(jsText.startsWith("// @ts-check\n")).toBe(true);
      expect(jsText).toMatch(/@(param|returns|typedef)\b/);
    }

    for (const entry of ["acp.js", "pretty-aui.js"]) {
      const vendorEntry = await readFile(
        resolve(distRoot, "vendor", entry),
        "utf8",
      );
      expect(
        vendorEntry.startsWith(
          "globalThis.__zod_globalConfig ??= {}; globalThis.__zod_globalConfig.jitless = true;",
        ),
      ).toBe(true);
    }
  });

  it("typechecks vendored JSDoc .js recipes outside node_modules and catches type errors via @ts-expect-error", async () => {
    const projectDir = await makeTempDir();
    const logs = createLogCapture();

    expect(
      await runCli(["vendor", "public/vendor"], {
        cwd: projectDir,
        stdout: logs.stdout,
        stderr: logs.stderr,
      }),
    ).toBe(0);

    expect(
      await runCli(
        [
          "init",
          "--lang",
          "js",
          "--import-mode",
          "vendor",
          "--vendor-dir",
          "public/vendor",
          "--ui-dir",
          "public/ui",
          "--css-dir",
          "public/styles",
        ],
        { cwd: projectDir, stdout: logs.stdout, stderr: logs.stderr },
      ),
    ).toBe(0);

    expect(
      await runCli(
        [
          "add",
          "color-scheme-bootstrap",
          "dialog",
          "drawer",
          "tabs",
          "menu",
          "choice-grid",
          "outline",
          "backlinks",
          "hover-preview",
          "relationship-graph",
          "session-card",
          "session-panel",
        ],
        { cwd: projectDir, stdout: logs.stdout, stderr: logs.stderr },
      ),
    ).toBe(0);

    await writeFile(
      join(projectDir, "public", "consumer.js"),
      [
        "// @ts-check",
        'import { createDialog } from "./ui/dialog.js";',
        'import { mountSessionCard } from "./ui/session-card.js";',
        'import { mountSessionPanel } from "./ui/session-panel.js";',
        'import { createConversationStore, createSessionStore } from "./vendor/session.js";',
        "",
        'const dlg = createDialog({ title: "Settings" });',
        "dlg.destroy();",
        "",
        "// @ts-expect-error title must be string, not number",
        "createDialog({ title: 42 });",
        "",
        "const host = /** @type {HTMLElement} */ (/** @type {unknown} */ (null));",
        "const cardStore = createSessionStore();",
        'mountSessionCard({ container: host, store: cardStore, sessionKey: "s1" });',
        "",
        "// @ts-expect-error mountSessionPanel requires ConversationStore (with composer), not composer-free SessionStore",
        "mountSessionPanel({ container: host, store: cardStore, onSend: () => {} });",
        "",
        "const panelStore = createConversationStore();",
        "mountSessionPanel({ container: host, store: panelStore, onSend: () => {} });",
        "",
        "// @ts-expect-error onSend callback must be a function",
        'mountSessionPanel({ container: host, store: panelStore, onSend: "invalid" });',
        "",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      join(projectDir, "jsconfig.json"),
      JSON.stringify(
        {
          compilerOptions: {
            target: "ES2023",
            module: "ESNext",
            moduleResolution: "Bundler",
            lib: ["ES2023", "DOM", "DOM.Iterable"],
            allowJs: true,
            checkJs: true,
            strict: true,
            noEmit: true,
            skipLibCheck: true,
          },
          include: ["public/consumer.js", "public/ui/*.js"],
          exclude: ["public/ui/color-scheme-bootstrap.js"],
        },
        null,
        2,
      ),
      "utf8",
    );

    try {
      execFileSync(
        process.execPath,
        [TSC_BIN, "-p", join(projectDir, "jsconfig.json")],
        { stdio: "pipe", encoding: "utf8" },
      );
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string };
      throw new Error(`tsc failed:\n${e.stdout ?? ""}\n${e.stderr ?? ""}`);
    }
  });
});

describe("CLI lockfile-free diff & zero-clobber add", () => {
  it("compares on-disk recipes directly against registry output without lockfiles and preserves local edits unless --overwrite", async () => {
    const projectDir = await makeTempDir();
    const logs = createLogCapture();

    await runCli(["init", "--lang", "ts", "--import-mode", "package"], {
      cwd: projectDir,
      stdout: logs.stdout,
      stderr: logs.stderr,
    });
    expect(
      await runCli(["add", "dialog"], {
        cwd: projectDir,
        stdout: logs.stdout,
        stderr: logs.stderr,
      }),
    ).toBe(0);

    // No lockfile created anywhere in project root
    const rootEntries = await readdir(projectDir);
    expect(rootEntries).not.toContain("pretty-aui.lock.json");
    expect(rootEntries).not.toContain(".pretty-aui.lock");

    // 1. Clean state -> diff --check exits 0
    const cleanDiff = createLogCapture();
    expect(
      await runCli(["diff", "--check"], {
        cwd: projectDir,
        stdout: cleanDiff.stdout,
        stderr: cleanDiff.stderr,
      }),
    ).toBe(0);
    expect(
      cleanDiff.out.some((l) => l.startsWith("clean\tsrc/ui/dialog.ts")),
    ).toBe(true);

    // 2. Local edit -> modified in diff, preserved by repeat `add` without --overwrite
    const dialogPath = join(projectDir, "src", "ui", "dialog.ts");
    const originalDialog = await readFile(dialogPath, "utf8");
    const customizedDialog = `${originalDialog}\nexport const LOCAL_CUSTOM = true;\n`;
    await writeFile(dialogPath, customizedDialog, "utf8");

    const modifiedDiff = createLogCapture();
    expect(
      await runCli(["diff", "--check"], {
        cwd: projectDir,
        stdout: modifiedDiff.stdout,
        stderr: modifiedDiff.stderr,
      }),
    ).toBe(1);
    expect(
      modifiedDiff.out.some((l) => l.startsWith("modified\tsrc/ui/dialog.ts")),
    ).toBe(true);
    expect(modifiedDiff.out.join("\n")).toContain(
      "+export const LOCAL_CUSTOM = true;",
    );

    const repeatAdd = createLogCapture();
    expect(
      await runCli(["add", "dialog"], {
        cwd: projectDir,
        stdout: repeatAdd.stdout,
        stderr: repeatAdd.stderr,
      }),
    ).toBe(0);
    expect(
      repeatAdd.out.some((l) => l.startsWith("preserved\tsrc/ui/dialog.ts")),
    ).toBe(true);
    expect(await readFile(dialogPath, "utf8")).toBe(customizedDialog);

    // --overwrite=false also preserves customized file
    expect(
      await runCli(["add", "dialog", "--overwrite=false"], {
        cwd: projectDir,
        stdout: repeatAdd.stdout,
        stderr: repeatAdd.stderr,
      }),
    ).toBe(0);
    expect(await readFile(dialogPath, "utf8")).toBe(customizedDialog);

    // 3. --overwrite refreshes customized file back to clean registry output
    const overwriteAdd = createLogCapture();
    expect(
      await runCli(["add", "dialog", "--overwrite"], {
        cwd: projectDir,
        stdout: overwriteAdd.stdout,
        stderr: overwriteAdd.stderr,
      }),
    ).toBe(0);
    expect(await readFile(dialogPath, "utf8")).toBe(originalDialog);

    // 4. Missing CSS dependency detected when explicitly diffing recipe
    await rm(join(projectDir, "src", "ui", "styles", "dialog.css"));
    const missingDiff = createLogCapture();
    expect(
      await runCli(["diff", "dialog", "--check"], {
        cwd: projectDir,
        stdout: missingDiff.stdout,
        stderr: missingDiff.stderr,
      }),
    ).toBe(1);
    expect(
      missingDiff.out.some((l) =>
        l.startsWith("missing\tsrc/ui/styles/dialog.css"),
      ),
    ).toBe(true);

    // Invalid boolean value & missing string option value exit 2
    expect(
      await runCli(["add", "dialog", "--overwrite=maybe"], {
        cwd: projectDir,
        stdout: missingDiff.stdout,
        stderr: missingDiff.stderr,
      }),
    ).toBe(2);
    expect(
      await runCli(["init", "--ui-dir"], {
        cwd: projectDir,
        stdout: missingDiff.stdout,
        stderr: missingDiff.stderr,
      }),
    ).toBe(2);
  });
});

describe("CLI vendor dotfile-free output, subset pruning, foreign-file protection & .d.ts checks", () => {
  it("emits zero hidden dotfiles, prunes obsolete chunks, supports --packages & --check, retries EBUSY, and refuses foreign files unless --overwrite", async () => {
    const projectDir = await makeTempDir();
    const vendorDir = join(projectDir, "vendor");

    // 1. Subset vendor: core + wikilink
    const subLogs = createLogCapture();
    expect(
      await runCli(["vendor", "vendor", "--packages", "wikilink"], {
        cwd: projectDir,
        stdout: subLogs.stdout,
        stderr: subLogs.stderr,
      }),
    ).toBe(0);
    const subFiles = await readdir(vendorDir);
    expect(subFiles).toContain("core.js");
    expect(subFiles).toContain("wikilink.js");
    expect(subFiles).toContain("LICENSE");
    expect(subFiles).not.toContain("acp.js");
    expect(subFiles.some((f) => f.startsWith("."))).toBe(false);

    // 2. --check passes on clean subset
    const checkLogs = createLogCapture();
    expect(
      await runCli(["vendor", "vendor", "--packages", "wikilink", "--check"], {
        cwd: projectDir,
        stdout: checkLogs.stdout,
        stderr: checkLogs.stderr,
      }),
    ).toBe(0);

    // 3. Obsolete prior-version chunk is flagged by --check and pruned on upgrade, with EBUSY rename retry
    const staleChunk = join(vendorDir, "chunks", "chunk-OLD12345.js");
    await writeFile(staleChunk, "export {};", "utf8");

    const staleCheck = createLogCapture();
    expect(
      await runCli(["vendor", "vendor", "--check"], {
        cwd: projectDir,
        stdout: staleCheck.stdout,
        stderr: staleCheck.stderr,
      }),
    ).toBe(1);
    expect(staleCheck.out.join("\n")).toContain(
      "obsolete\tchunks/chunk-OLD12345.js",
    );

    let ebusyInjected = false;
    const retryLogs = createLogCapture();
    expect(
      await runCli(["vendor", "vendor"], {
        cwd: projectDir,
        stdout: retryLogs.stdout,
        stderr: retryLogs.stderr,
        writeOptions: {
          async renameImpl(from, to) {
            if (!ebusyInjected) {
              ebusyInjected = true;
              throw Object.assign(new Error("Simulated EBUSY"), {
                code: "EBUSY",
              });
            }
            await rename(from, to);
          },
        },
      }),
    ).toBe(0);
    expect(ebusyInjected).toBe(true);

    const fullFiles = await readdir(vendorDir);
    expect(fullFiles).toContain("acp.js");
    expect(fullFiles.some((f) => f.startsWith("."))).toBe(false);
    const chunkFiles = await readdir(join(vendorDir, "chunks"));
    expect(chunkFiles).not.toContain("chunk-OLD12345.js");

    // Repeat full vendor -> 0 updated
    const noopLogs = createLogCapture();
    expect(
      await runCli(["vendor", "vendor"], {
        cwd: projectDir,
        stdout: noopLogs.stdout,
        stderr: noopLogs.stderr,
      }),
    ).toBe(0);
    expect(noopLogs.out.join("\n")).toContain("(0 updated)");

    // 4. Foreign file rejection without --overwrite, and cleanup when --overwrite is passed
    await writeFile(join(vendorDir, "foreign.txt"), "keep me safe", "utf8");
    const foreignLogs = createLogCapture();
    expect(
      await runCli(["vendor", "vendor"], {
        cwd: projectDir,
        stdout: foreignLogs.stdout,
        stderr: foreignLogs.stderr,
      }),
    ).toBe(1);
    expect(foreignLogs.err.join("\n")).toContain(
      'unrecognized file "foreign.txt"',
    );
    expect(await readFile(join(vendorDir, "foreign.txt"), "utf8")).toBe(
      "keep me safe",
    );

    expect(
      await runCli(["vendor", "vendor", "--overwrite"], {
        cwd: projectDir,
        stdout: foreignLogs.stdout,
        stderr: foreignLogs.stderr,
      }),
    ).toBe(0);
    // --overwrite permits vendoring into a shared directory while preserving non-vendor host files
    expect(await readdir(vendorDir)).toContain("foreign.txt");

    // 5. Symlink target directory rejection
    const realTarget = join(projectDir, "real-dir");
    const symTarget = join(projectDir, "sym-dir");
    await mkdir(realTarget);
    await symlink(realTarget, symTarget);
    const symLogs = createLogCapture();
    expect(
      await runCli(["vendor", "sym-dir"], {
        cwd: projectDir,
        stdout: symLogs.stdout,
        stderr: symLogs.stderr,
      }),
    ).toBe(1);
    expect(symLogs.err.join("\n")).toContain("Refusing symlink");
  });

  it("passes strict skipLibCheck:false TypeScript verification on full vendor and --packages acp subset", async () => {
    const dtsDir = await makeTempDir();
    const dtsLogs = createLogCapture();
    expect(
      await runCli(["vendor", "vendor-all"], {
        cwd: dtsDir,
        stdout: dtsLogs.stdout,
        stderr: dtsLogs.stderr,
      }),
    ).toBe(0);
    expect(
      await runCli(["vendor", "vendor-acp", "--packages", "acp"], {
        cwd: dtsDir,
        stdout: dtsLogs.stdout,
        stderr: dtsLogs.stderr,
      }),
    ).toBe(0);

    expect(
      await readFile(join(dtsDir, "vendor-acp", "LICENSE"), "utf8"),
    ).toContain("jekyll-obsidian");
    expect(
      await readFile(
        join(dtsDir, "vendor-acp", "THIRD_PARTY_LICENSES.txt"),
        "utf8",
      ),
    ).toContain("jekyll-obsidian");
    const acpMap = JSON.parse(
      await readFile(join(dtsDir, "vendor-acp", "acp.js.map"), "utf8"),
    ) as { mappings: string };
    expect(acpMap.mappings.startsWith(";")).toBe(true);

    await writeFile(
      join(dtsDir, "check.ts"),
      [
        'import { ZOD_JITLESS_INITIALIZED, createAcpController } from "./vendor-all/pretty-aui.js";',
        'import { ZOD_JITLESS_INITIALIZED as ACP_ONLY_FLAG, createWebSocketConnector } from "./vendor-acp/acp.js";',
        "const a: true = ZOD_JITLESS_INITIALIZED;",
        "const b: true = ACP_ONLY_FLAG;",
        "void a; void b; void createAcpController; void createWebSocketConnector;",
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      join(dtsDir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2023",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          lib: ["ES2023", "DOM", "DOM.Iterable"],
          strict: true,
          skipLibCheck: false,
          noEmit: true,
          types: [],
        },
        include: ["check.ts", "vendor-all/**/*.d.ts", "vendor-acp/**/*.d.ts"],
      }),
      "utf8",
    );
    execFileSync(
      process.execPath,
      [TSC_BIN, "-p", join(dtsDir, "tsconfig.json")],
      {
        stdio: "pipe",
      },
    );
  });
});
