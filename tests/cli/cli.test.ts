import { execFileSync } from "node:child_process";
import {
  lstat,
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
import { join, resolve, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getCliDistRoot,
  loadRegistryManifest,
  runCli,
} from "../../packages/cli/src/index.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: vi.fn(actual.readFile),
    lstat: vi.fn(actual.lstat),
  };
});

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
      resolve(
        distRoot,
        "registry",
        "targets",
        "web-dom",
        "js",
        "color-scheme-bootstrap.js",
      ),
      "utf8",
    );
    expect(bootstrapJs).not.toMatch(/\bimport\s/);
    expect(bootstrapJs).not.toMatch(/\bexport\s/);
    expect(bootstrapJs).toContain("data-aui-resolved-theme");

    for (const rec of Object.values(manifest.recipes)) {
      if (rec.classicScript) continue;
      const jsText = await readFile(
        resolve(
          distRoot,
          "registry",
          "targets",
          "web-dom",
          "js",
          `${rec.uiFile}.js`,
        ),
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
          "search-panel",
          "search-dialog",
          "shortcut-settings",
          "session-card",
          "session-panel",
          "companion-dock",
          "file-tree",
          "workspace-picker",
          "directory-picker",
          "settings-dialog",
        ],
        { cwd: projectDir, stdout: logs.stdout, stderr: logs.stderr },
      ),
    ).toBe(0);

    await writeFile(
      join(projectDir, "public", "consumer.js"),
      [
        "// @ts-check",
        'import { createDialog } from "./ui/dialog.js";',
        'import { mountSearchPanel } from "./ui/search-panel.js";',
        'import { enhanceSearchPanel } from "./ui/search-dialog.js";',
        'import { mountShortcutSettings } from "./ui/shortcut-settings.js";',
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
        "const sp = mountSearchPanel({ container: host, items: [] });",
        "sp.destroy();",
        "const sd = enhanceSearchPanel({ container: host, onQuery: () => {} });",
        "sd.destroy();",
        "const ss = mountShortcutSettings({ container: host, commands: [] });",
        "ss.destroy();",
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

    // 5. Target schema contract: init writes target: "web-dom", omitted target defaults to "web-dom",
    // unknown target fails fast with exit 2 before writing, add/diff reject --target, and donor recipes emit THIRD_PARTY_NOTICES.md
    const targetDir = await makeTempDir();
    const tLogs = createLogCapture();
    expect(
      await runCli(["init", "--target", "unknown-native-target"], {
        cwd: targetDir,
        stdout: tLogs.stdout,
        stderr: tLogs.stderr,
      }),
    ).toBe(2);
    expect(await readdir(targetDir)).toEqual([]);

    expect(
      await runCli(["init", "--lang", "ts", "--import-mode", "package"], {
        cwd: targetDir,
        stdout: tLogs.stdout,
        stderr: tLogs.stderr,
      }),
    ).toBe(0);
    const writtenCfg = JSON.parse(
      await readFile(join(targetDir, "pretty-aui.json"), "utf8"),
    ) as { target: string };
    expect(writtenCfg.target).toBe("web-dom");

    expect(
      await runCli(["add", "dialog", "--target", "web-dom"], {
        cwd: targetDir,
        stdout: tLogs.stdout,
        stderr: tLogs.stderr,
      }),
    ).toBe(2);

    // Legacy v1 config without explicit target defaults cleanly to web-dom; donor recipe writes THIRD_PARTY_NOTICES.md
    await writeFile(
      join(targetDir, "pretty-aui.json"),
      JSON.stringify({
        schemaVersion: 1,
        lang: "ts",
        importMode: "package",
        uiDir: "src/ui",
        cssDir: "src/styles",
      }),
      "utf8",
    );
    expect(
      await runCli(["add", "hover-preview", "code-block"], {
        cwd: targetDir,
        stdout: tLogs.stdout,
        stderr: tLogs.stderr,
      }),
    ).toBe(0);
    const noticeText = await readFile(
      join(targetDir, "src", "ui", "THIRD_PARTY_NOTICES.md"),
      "utf8",
    );
    expect(noticeText).toContain(
      "Copyright (c) 2026 jekyll-obsidian contributors",
    );
    expect(
      await runCli(["diff", "--check"], {
        cwd: targetDir,
        stdout: tLogs.stdout,
        stderr: tLogs.stderr,
      }),
    ).toBe(0);
  });
});

describe("CLI vendor dotfile-free output, subset pruning, foreign-file protection & .d.ts checks", () => {
  it("installs chat independently and vendors only the selected entry closures", async () => {
    const cwd = await makeTempDir();
    const io = { cwd, ...createLogCapture() };
    expect(
      await runCli(
        [
          "init",
          "--lang",
          "js",
          "--import-mode",
          "vendor",
          "--vendor-dir",
          "vendor",
          "--ui-dir",
          "ui",
          "--css-dir",
          "styles",
        ],
        io,
      ),
    ).toBe(0);
    expect(await runCli(["add", "chat-panel"], io)).toBe(0);
    const ui = await readdir(join(cwd, "ui"));
    expect(ui).toContain("chat-panel.js");
    expect(ui).not.toContain("trajectory-view.js");
    expect(ui).not.toContain("segmented-control.js");
    expect(await readdir(join(cwd, "styles"))).not.toContain("trajectory.css");
    const args = [
      "vendor",
      "vendor",
      "--entries",
      "@pretty-aui/acp/driver,@pretty-aui/core/dom",
    ];
    expect(await runCli(args, io)).toBe(0);
    expect(await runCli([...args, "--check"], io)).toBe(0);
    expect(await runCli([...args, "--packages", "core"], io)).toBe(2);
    expect(
      await runCli(["vendor", "vendor", "--entries", "constructor"], io),
    ).toBe(2);
    const files = await readdir(join(cwd, "vendor"), { recursive: true });
    const paths = files.map((file) => file.replaceAll(sep, "/"));
    expect(paths).toEqual(
      expect.arrayContaining([
        "acp/driver.js",
        "acp/driver.js.map",
        "acp/transport.d.ts",
        "session/store.d.ts",
        "core/dom.js",
        "LICENSE",
        "THIRD_PARTY_LICENSES.txt",
      ]),
    );
    expect(
      paths.filter((file) => /trajectory|polling|http/.test(file)),
    ).toEqual([]);
    for (const file of files.filter((file) => file.endsWith(".js.map"))) {
      const map = JSON.parse(await readFile(join(cwd, "vendor", file), "utf8"));
      expect(map.sources.join(" ")).not.toMatch(
        /session\/src\/(trajectory|polling)\.ts/,
      );
    }
  });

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

    // 3. Unverified prior-version chunk is flagged by --check, refused without --overwrite, and pruned under --overwrite (with EBUSY rename retry)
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

    const refusedStaleLogs = createLogCapture();
    expect(
      await runCli(["vendor", "vendor"], {
        cwd: projectDir,
        stdout: refusedStaleLogs.stdout,
        stderr: refusedStaleLogs.stderr,
      }),
    ).toBe(1);
    expect(refusedStaleLogs.err.join("\n")).toContain(
      "chunks/chunk-OLD12345.js",
    );
    expect(await readFile(staleChunk, "utf8")).toBe("export {};");

    let ebusyInjected = false;
    const retryLogs = createLogCapture();
    expect(
      await runCli(["vendor", "vendor", "--overwrite"], {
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

  it("scaffolds session-organizer cleanly in package and vendor modes and emits psycheval donor notice", async () => {
    for (const importMode of ["package", "vendor"] as const) {
      const dir = await makeTempDir();
      const logs = createLogCapture();
      const initArgs =
        importMode === "vendor"
          ? [
              "init",
              "--lang",
              "ts",
              "--import-mode",
              "vendor",
              "--vendor-dir",
              "src/vendor",
            ]
          : ["init", "--lang", "ts", "--import-mode", "package"];
      expect(
        await runCli(initArgs, {
          cwd: dir,
          stdout: logs.stdout,
          stderr: logs.stderr,
        }),
      ).toBe(0);
      if (importMode === "vendor") {
        expect(
          await runCli(["vendor", "src/vendor", "--packages", "core,session"], {
            cwd: dir,
            stdout: logs.stdout,
            stderr: logs.stderr,
          }),
        ).toBe(0);
      }
      expect(
        await runCli(
          ["add", "session-panel", "session-organizer", "session-card"],
          {
            cwd: dir,
            stdout: logs.stdout,
            stderr: logs.stderr,
          },
        ),
      ).toBe(0);
      expect(
        await runCli(
          [
            "diff",
            "session-panel",
            "session-organizer",
            "session-card",
            "--check",
          ],
          {
            cwd: dir,
            stdout: logs.stdout,
            stderr: logs.stderr,
          },
        ),
      ).toBe(0);
      const noticePath =
        importMode === "vendor"
          ? join(dir, "src", "vendor", "THIRD_PARTY_LICENSES.txt")
          : join(dir, "src", "ui", "THIRD_PARTY_NOTICES.md");
      const notices = await readFile(noticePath, "utf8");
      expect(notices.toLowerCase()).toContain("psycheval contributors");
    }
  });

  it("rejects prototype recipe/target names and malformed config JSON with exit code 2", async () => {
    const dir = await makeTempDir();
    const logs = createLogCapture();
    expect(
      await runCli(["init", "--lang", "ts", "--import-mode", "package"], {
        cwd: dir,
        stdout: logs.stdout,
        stderr: logs.stderr,
      }),
    ).toBe(0);
    expect(
      await runCli(["add", "constructor"], {
        cwd: dir,
        stdout: logs.stdout,
        stderr: logs.stderr,
      }),
    ).toBe(2);

    await writeFile(join(dir, "pretty-aui.json"), "{ invalid json", "utf8");
    expect(
      await runCli(["add", "button"], {
        cwd: dir,
        stdout: logs.stdout,
        stderr: logs.stderr,
      }),
    ).toBe(2);
  });

  it("preflights vendor conflicts across same and narrower --entries selections, prunes unmodified narrowed subsets, and describes exact replacement in --help", async () => {
    const dir = await makeTempDir();
    const outDir = join(dir, "out");

    const helpLogs = createLogCapture();
    expect(
      await runCli(["vendor", "--help"], {
        cwd: dir,
        stdout: helpLogs.stdout,
        stderr: helpLogs.stderr,
      }),
    ).toBe(0);
    expect(helpLogs.out.join("\n")).toContain(
      "Synchronizes <dir> to the exact selected ESM closure",
    );

    // 1. Fresh export of two entries + identical rerun
    const freshLogs = createLogCapture();
    expect(
      await runCli(
        [
          "vendor",
          "out",
          "--entries",
          "@pretty-aui/core/dom,@pretty-aui/session/polling",
        ],
        { cwd: dir, stdout: freshLogs.stdout, stderr: freshLogs.stderr },
      ),
    ).toBe(0);

    const rerunLogs = createLogCapture();
    expect(
      await runCli(
        [
          "vendor",
          "out",
          "--entries",
          "@pretty-aui/core/dom,@pretty-aui/session/polling",
        ],
        { cwd: dir, stdout: rerunLogs.stdout, stderr: rerunLogs.stderr },
      ),
    ).toBe(0);
    expect(rerunLogs.out.join("\n")).toContain("(0 updated)");

    // 2. Unmodified narrower selection prunes unselected canonical files cleanly (and --check flags stale extra entries)
    const staleEntryCheck = createLogCapture();
    expect(
      await runCli(
        ["vendor", "out", "--entries", "@pretty-aui/core/dom", "--check"],
        {
          cwd: dir,
          stdout: staleEntryCheck.stdout,
          stderr: staleEntryCheck.stderr,
        },
      ),
    ).toBe(1);
    expect(staleEntryCheck.out.join("\n")).toContain(
      "obsolete\tsession/polling.js",
    );

    const narrowCleanLogs = createLogCapture();
    expect(
      await runCli(["vendor", "out", "--entries", "@pretty-aui/core/dom"], {
        cwd: dir,
        stdout: narrowCleanLogs.stdout,
        stderr: narrowCleanLogs.stderr,
      }),
    ).toBe(0);
    const narrowedFiles = (await readdir(outDir, { recursive: true })).map(
      (f) => f.replaceAll(sep, "/"),
    );
    expect(narrowedFiles).toContain("core/dom.js");
    expect(narrowedFiles).not.toContain("session/polling.js");
    expect(narrowedFiles).not.toContain("session");

    // 3. Local edit on same selection aborts before writing unless --overwrite
    const domJsPath = join(outDir, "core", "dom.js");
    const canonicalDomJs = await readFile(domJsPath, "utf8");
    const editedDomJs = `${canonicalDomJs}\n// local-vendor-edit\n`;
    await writeFile(domJsPath, editedDomJs, "utf8");

    const conflictSame = createLogCapture();
    expect(
      await runCli(["vendor", "out", "--entries", "@pretty-aui/core/dom"], {
        cwd: dir,
        stdout: conflictSame.stdout,
        stderr: conflictSame.stderr,
      }),
    ).toBe(1);
    expect(conflictSame.err.join("\n")).toContain("core/dom.js");
    expect(await readFile(domJsPath, "utf8")).toBe(editedDomJs);

    // 4. Local edit on unselected file when switching/narrowing selection ALSO aborts before writing or deleting!
    const conflictSwitch = createLogCapture();
    expect(
      await runCli(
        ["vendor", "out", "--entries", "@pretty-aui/session/polling"],
        {
          cwd: dir,
          stdout: conflictSwitch.stdout,
          stderr: conflictSwitch.stderr,
        },
      ),
    ).toBe(1);
    expect(conflictSwitch.err.join("\n")).toContain("core/dom.js");
    expect(await readFile(domJsPath, "utf8")).toBe(editedDomJs);
    const filesAfterAbort = (await readdir(outDir, { recursive: true })).map(
      (f) => f.replaceAll(sep, "/"),
    );
    expect(filesAfterAbort).not.toContain("session/polling.js");

    // 5. Explicit --overwrite replaces/prunes divergent vendor content cleanly
    const overwriteSwitch = createLogCapture();
    expect(
      await runCli(
        [
          "vendor",
          "out",
          "--entries",
          "@pretty-aui/session/polling",
          "--overwrite",
        ],
        {
          cwd: dir,
          stdout: overwriteSwitch.stdout,
          stderr: overwriteSwitch.stderr,
        },
      ),
    ).toBe(0);
    const filesAfterOverwrite = (
      await readdir(outDir, { recursive: true })
    ).map((f) => f.replaceAll(sep, "/"));
    expect(filesAfterOverwrite).toContain("session/polling.js");
    expect(
      await runCli(
        [
          "vendor",
          "out",
          "--entries",
          "@pretty-aui/session/polling",
          "--check",
        ],
        {
          cwd: dir,
          stdout: overwriteSwitch.stdout,
          stderr: overwriteSwitch.stderr,
        },
      ),
    ).toBe(0);
  });

  it("rejects THIRD_PARTY_NOTICES.md stripped of license bodies while permitting merged host sections and unused-donor omission", async () => {
    const dir = await makeTempDir();
    const logs = createLogCapture();

    expect(
      await runCli(["init", "--lang", "ts", "--import-mode", "package"], {
        cwd: dir,
        stdout: logs.stdout,
        stderr: logs.stderr,
      }),
    ).toBe(0);
    expect(
      await runCli(["add", "hover-preview", "code-block"], {
        cwd: dir,
        stdout: logs.stdout,
        stderr: logs.stderr,
      }),
    ).toBe(0);

    const noticePath = join(dir, "src", "ui", "THIRD_PARTY_NOTICES.md");
    const fullNotice = await readFile(noticePath, "utf8");

    // 1. Replacing notice file with bare copyright lines MUST fail diff --check!
    await writeFile(
      noticePath,
      [
        "Copyright (c) 2026 jekyll-obsidian contributors",
        "Copyright (c) 2026 DeepSeek",
        "Copyright (c) 2026 Psycheval contributors",
      ].join("\n"),
      "utf8",
    );
    const strippedDiff = createLogCapture();
    expect(
      await runCli(["diff", "--check", "hover-preview", "code-block"], {
        cwd: dir,
        stdout: strippedDiff.stdout,
        stderr: strippedDiff.stderr,
      }),
    ).toBe(1);
    expect(strippedDiff.out.join("\n")).toContain(
      "modified\tsrc/ui/THIRD_PARTY_NOTICES.md",
    );

    // 2. Keeping donor headers + copyright lines while stripping the MIT license body MUST also fail!
    const withoutMitBody = fullNotice.replace(
      /Permission is hereby granted[\s\S]*?SOFTWARE\./,
      "License stripped.",
    );
    await writeFile(noticePath, withoutMitBody, "utf8");
    const noBodyDiff = createLogCapture();
    expect(
      await runCli(["diff", "--check", "hover-preview", "code-block"], {
        cwd: dir,
        stdout: noBodyDiff.stdout,
        stderr: noBodyDiff.stderr,
      }),
    ).toBe(1);

    // 3. Merged host document with extra host sections and unused `psycheval` donor omitted passes diff --check!
    const withoutUnusedPsycheval = fullNotice.replace(
      /### `psycheval`[\s\S]*?Copyright \(c\) 2026 Psycheval contributors\n*/,
      "",
    );
    const mergedHostNotice = `${withoutUnusedPsycheval}\n### Host Application Library\n\nCopyright (c) 2026 Example Host\n`;
    await writeFile(noticePath, mergedHostNotice, "utf8");
    const mergedDiff = createLogCapture();
    expect(
      await runCli(["diff", "--check", "hover-preview", "code-block"], {
        cwd: dir,
        stdout: mergedDiff.stdout,
        stderr: mergedDiff.stderr,
      }),
    ).toBe(0);
  });

  it("ignores unrelated symlinks in uiDir during add, blocks directly targeted symlinks, and reads unchanged or overwritten destinations once", async () => {
    const dir = await makeTempDir();
    const logs = createLogCapture();

    expect(
      await runCli(
        [
          "init",
          "--lang",
          "ts",
          "--import-mode",
          "package",
          "--ui-dir",
          "src/ui",
          "--css-dir",
          "src/styles",
        ],
        { cwd: dir, stdout: logs.stdout, stderr: logs.stderr },
      ),
    ).toBe(0);

    await mkdir(join(dir, "src", "ui"), { recursive: true });
    await mkdir(join(dir, "src", "styles"), { recursive: true });
    const unrelatedSym = join(dir, "src", "ui", "unrelated");
    await symlink(join(dir, "src", "styles"), unrelatedSym);

    const lstatMock = vi.mocked(lstat);
    const readFileMock = vi.mocked(readFile);
    lstatMock.mockClear();

    // 1. Unrelated sibling symlink inside src/ui does NOT block `add badge` and is never lstat'd
    expect(
      await runCli(["add", "badge"], {
        cwd: dir,
        stdout: logs.stdout,
        stderr: logs.stderr,
      }),
    ).toBe(0);
    const lstatTargets = lstatMock.mock.calls.map((c) => String(c[0]));
    expect(lstatTargets).not.toContain(unrelatedSym);

    const badgePath = join(dir, "src", "ui", "badge.ts");

    // 2. Unchanged rerun reads badge.ts exactly once
    readFileMock.mockClear();
    expect(
      await runCli(["add", "badge"], {
        cwd: dir,
        stdout: logs.stdout,
        stderr: logs.stderr,
      }),
    ).toBe(0);
    expect(
      readFileMock.mock.calls.filter((c) => String(c[0]) === badgePath),
    ).toHaveLength(1);

    // 3. Overwriting a modified file reads badge.ts once (shared compare/replace decision)
    await writeFile(badgePath, "// local badge customization\n", "utf8");
    readFileMock.mockClear();
    expect(
      await runCli(["add", "badge", "--overwrite"], {
        cwd: dir,
        stdout: logs.stdout,
        stderr: logs.stderr,
      }),
    ).toBe(0);
    expect(
      readFileMock.mock.calls.filter((c) => String(c[0]) === badgePath),
    ).toHaveLength(1);

    // 4. Directly targeted symlink at a managed destination path IS refused
    await rm(badgePath);
    const externalFile = join(dir, "outside.ts");
    await writeFile(externalFile, "export const KEEP = 1;\n", "utf8");
    await symlink(externalFile, badgePath);

    const symErr = createLogCapture();
    expect(
      await runCli(["add", "badge", "--overwrite"], {
        cwd: dir,
        stdout: symErr.stdout,
        stderr: symErr.stderr,
      }),
    ).toBe(1);
    expect(symErr.err.join("\n")).toContain("Refusing to overwrite symlink");
    expect(await readFile(externalFile, "utf8")).toBe(
      "export const KEEP = 1;\n",
    );
  });
});
