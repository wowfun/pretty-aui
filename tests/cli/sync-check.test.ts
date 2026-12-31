import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadTargetsIndex, runCli } from "../../packages/cli/src/index.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pretty-aui-sync-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

function createIo(cwd: string) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    cwd,
    out,
    err,
    stdout: (line: string) => out.push(line),
    stderr: (line: string) => err.push(line),
  };
}

describe("CLI --version, unified planner, notice preservation, and declarative sync/check", () => {
  it("prints CLI version on --version and -v", async () => {
    const dir = await makeTempDir();
    const index = await loadTargetsIndex();
    const vLong = createIo(dir);
    expect(await runCli(["--version"], vLong)).toBe(0);
    expect(vLong.out).toEqual([index.version]);

    const vShort = createIo(dir);
    expect(await runCli(["-v"], vShort)).toBe(0);
    expect(vShort.out).toEqual([index.version]);
  });

  it("unifies init -> add -> diff -> sync -> check under one planner including excludeStyles", async () => {
    const dir = await makeTempDir();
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
        createIo(dir),
      ),
    ).toBe(0);

    // init -> add upserts components so check & sync work without hand-editing JSON
    expect(await runCli(["add", "dialog"], createIo(dir))).toBe(0);
    expect(await runCli(["check"], createIo(dir))).toBe(0);
    expect(await runCli(["diff", "--check"], createIo(dir))).toBe(0);

    // Configure excludeStyles: ["workbench.css"] with session-organizer
    const index = await loadTargetsIndex();
    await writeFile(
      resolve(dir, "pretty-aui.json"),
      JSON.stringify(
        {
          schemaVersion: 1,
          version: index.version,
          target: "web-dom",
          lang: "ts",
          importMode: "package",
          uiDir: "src/ui",
          cssDir: "src/styles",
          components: ["session-organizer"],
          excludeStyles: ["workbench.css"],
        },
        null,
        2,
      ),
    );

    const syncIo = createIo(dir);
    expect(await runCli(["sync", "--overwrite"], syncIo)).toBe(0);
    expect(syncIo.err.join("\n")).toContain("workbench.css");
    await expect(
      readFile(resolve(dir, "src/styles/workbench.css"), "utf8"),
    ).rejects.toThrow();

    // All four commands agree on the exact managed file set
    expect(await runCli(["diff", "--check"], createIo(dir))).toBe(0);
    expect(await runCli(["add", "session-organizer"], createIo(dir))).toBe(0);
    await expect(
      readFile(resolve(dir, "src/styles/workbench.css"), "utf8"),
    ).rejects.toThrow();
    expect(await runCli(["check"], createIo(dir))).toBe(0);
  });

  it("preserves host-extended THIRD_PARTY_NOTICES.md across check, sync, sync --overwrite, and add --overwrite", async () => {
    const dir = await makeTempDir();
    await writeFile(
      resolve(dir, "pretty-aui.json"),
      JSON.stringify(
        {
          schemaVersion: 1,
          target: "web-dom",
          lang: "ts",
          importMode: "package",
          uiDir: "src/ui",
          cssDir: "src/styles",
          components: ["session-organizer"],
        },
        null,
        2,
      ),
    );

    expect(await runCli(["sync"], createIo(dir))).toBe(0);

    const noticePath = resolve(dir, "src/ui/THIRD_PARTY_NOTICES.md");
    const canonicalNotice = await readFile(noticePath, "utf8");
    const hostExtendedNotice = `${canonicalNotice}\n### Host Extra Dependency\n\nCopyright (c) 2026 Host Project\n`;
    await writeFile(noticePath, hostExtendedNotice, "utf8");

    expect(await runCli(["check"], createIo(dir))).toBe(0);
    expect(await runCli(["sync"], createIo(dir))).toBe(0);
    expect(await readFile(noticePath, "utf8")).toBe(hostExtendedNotice);

    expect(await runCli(["sync", "--overwrite"], createIo(dir))).toBe(0);
    expect(await readFile(noticePath, "utf8")).toBe(hostExtendedNotice);

    expect(
      await runCli(["add", "session-organizer", "--overwrite"], createIo(dir)),
    ).toBe(0);
    expect(await readFile(noticePath, "utf8")).toBe(hostExtendedNotice);

    // Stripping required donor attribution blocks is flagged by check and repaired by sync --overwrite
    await writeFile(noticePath, "# Incomplete Notices\n", "utf8");
    const strippedCheck = createIo(dir);
    expect(await runCli(["check"], strippedCheck)).toBe(1);
    expect(
      strippedCheck.out.some((l) =>
        l.startsWith("modified\tsrc/ui/THIRD_PARTY_NOTICES.md"),
      ),
    ).toBe(true);
    expect(await runCli(["sync"], createIo(dir))).toBe(1);
    expect(await runCli(["sync", "--overwrite"], createIo(dir))).toBe(0);
    expect(await runCli(["check"], createIo(dir))).toBe(0);
  });

  it("detects recipe tampering, missing stylesheet, missing recipe, and extra files while pruning empty subdirectories", async () => {
    const dir = await makeTempDir();
    const index = await loadTargetsIndex();
    await writeFile(
      resolve(dir, "pretty-aui.json"),
      JSON.stringify(
        {
          schemaVersion: 1,
          version: index.version,
          target: "web-dom",
          lang: "ts",
          importMode: "package",
          uiDir: "src/ui",
          cssDir: "src/styles",
          components: ["dialog", "menu"],
          extraStyles: ["hover-preview.css"],
          allowExtraFiles: ["src/ui/custom-helper.ts"],
        },
        null,
        2,
      ),
    );

    expect(await runCli(["sync"], createIo(dir))).toBe(0);
    await writeFile(
      resolve(dir, "src/ui/custom-helper.ts"),
      "export const helper = true;\n",
      "utf8",
    );
    expect(await runCli(["check"], createIo(dir))).toBe(0);

    // 1. 1-byte tamper
    const dialogPath = resolve(dir, "src/ui/dialog.ts");
    const origDialog = await readFile(dialogPath, "utf8");
    await writeFile(dialogPath, `${origDialog}\n// tamper\n`);
    const checkTamper = createIo(dir);
    expect(await runCli(["check"], checkTamper)).toBe(1);
    expect(
      checkTamper.out.some((l) => l.startsWith("modified\tsrc/ui/dialog.ts")),
    ).toBe(true);
    await writeFile(dialogPath, origDialog);

    // 2. Missing extra stylesheet
    const hoverCssPath = resolve(dir, "src/styles/hover-preview.css");
    const origHoverCss = await readFile(hoverCssPath, "utf8");
    await unlink(hoverCssPath);
    const checkMissingCss = createIo(dir);
    expect(await runCli(["check"], checkMissingCss)).toBe(1);
    expect(checkMissingCss.out).toContain(
      "missing\tsrc/styles/hover-preview.css",
    );
    await writeFile(hoverCssPath, origHoverCss);

    // 3. Missing declared recipe file
    const menuPath = resolve(dir, "src/ui/menu.ts");
    const origMenu = await readFile(menuPath, "utf8");
    await unlink(menuPath);
    const checkMissingRecipe = createIo(dir);
    expect(await runCli(["check"], checkMissingRecipe)).toBe(1);
    expect(checkMissingRecipe.out).toContain("missing\tsrc/ui/menu.ts");
    await writeFile(menuPath, origMenu);

    // 4. Nested rogue file reported obsolete and its emptied parent directory pruned on sync --overwrite
    await mkdir(resolve(dir, "src/ui/nested"), { recursive: true });
    await writeFile(
      resolve(dir, "src/ui/nested/rogue.ts"),
      "export const rogue = 1;\n",
    );
    const checkExtra = createIo(dir);
    expect(await runCli(["check"], checkExtra)).toBe(1);
    expect(checkExtra.out).toContain("obsolete\tsrc/ui/nested/rogue.ts");

    expect(await runCli(["sync", "--overwrite"], createIo(dir))).toBe(0);
    expect(await readdir(resolve(dir, "src/ui"))).not.toContain("nested");
    expect(await readdir(resolve(dir, "src/ui"))).toContain("custom-helper.ts");
  });

  it("fails check on version pin mismatch, upgrades version pin on sync, and refuses config root as uiDir", async () => {
    const dir = await makeTempDir();
    const index = await loadTargetsIndex();
    await writeFile(
      resolve(dir, "pretty-aui.json"),
      JSON.stringify(
        {
          schemaVersion: 1,
          version: "0.0.0-old.1",
          target: "web-dom",
          lang: "ts",
          importMode: "package",
          uiDir: "src/ui",
          cssDir: "src/styles",
          components: ["badge"],
        },
        null,
        2,
      ),
    );

    const checkBefore = createIo(dir);
    expect(await runCli(["check"], checkBefore)).toBe(1);
    expect(
      checkBefore.out.some((l) => l.startsWith("version-mismatch\t")),
    ).toBe(true);

    // sync upgrades managed files and updates the version pin in pretty-aui.json
    expect(await runCli(["sync"], createIo(dir))).toBe(0);
    const updatedCfg = JSON.parse(
      await readFile(resolve(dir, "pretty-aui.json"), "utf8"),
    ) as { version: string };
    expect(updatedCfg.version).toBe(index.version);
    expect(await runCli(["check"], createIo(dir))).toBe(0);

    // Dangerous uiDir="." pointing at config root is refused
    await writeFile(
      resolve(dir, "pretty-aui.json"),
      JSON.stringify({
        schemaVersion: 1,
        target: "web-dom",
        lang: "ts",
        importMode: "package",
        uiDir: ".",
        cssDir: "src/styles",
        components: ["badge"],
      }),
    );
    const rootRefusal = createIo(dir);
    expect(await runCli(["sync", "--overwrite"], rootRefusal)).toBe(1);
    expect(rootRefusal.err.join("\n")).toContain(
      "Refusing config directory root",
    );
  });

  it("validates vendor hostScanDirs, ignores commented-out imports, and rejects ambiguous vendorPackages combinations", async () => {
    const dir = await makeTempDir();
    const index = await loadTargetsIndex();

    // Ambiguous vendorPackages + hostScanDirs exits 2
    await writeFile(
      resolve(dir, "pretty-aui.json"),
      JSON.stringify({
        schemaVersion: 1,
        target: "web-dom",
        lang: "js",
        importMode: "vendor",
        uiDir: "ui",
        cssDir: "styles",
        vendorDir: "vendor/pretty-aui",
        components: ["menu"],
        vendorPackages: ["core"],
        hostScanDirs: ["app"],
      }),
    );
    expect(await runCli(["sync"], createIo(dir))).toBe(2);

    // Non-existent hostScanDirs exits 2
    await writeFile(
      resolve(dir, "pretty-aui.json"),
      JSON.stringify({
        schemaVersion: 1,
        target: "web-dom",
        lang: "js",
        importMode: "vendor",
        uiDir: "ui",
        cssDir: "styles",
        vendorDir: "vendor/pretty-aui",
        components: ["menu"],
        hostScanDirs: ["missing-host-dir"],
      }),
    );
    const missingDirIo = createIo(dir);
    expect(await runCli(["sync"], missingDirIo)).toBe(2);
    expect(missingDirIo.err.join("\n")).toContain("missing-host-dir");

    // Active host import is vendored while commented-out import is ignored
    await mkdir(join(dir, "app"), { recursive: true });
    await writeFile(
      resolve(dir, "app/host-client.mjs"),
      [
        '// import "./../vendor/pretty-aui/wikilink/graph.js";',
        '/* import "./../vendor/pretty-aui/session/trajectory.js"; */',
        '/** @typedef {import("../vendor/pretty-aui/acp/transport.js").AcpTransport} AcpTransport */',
        'import { createStreamableHttpConnector } from "../vendor/pretty-aui/acp/http.js";',
        "export { createStreamableHttpConnector };",
      ].join("\n"),
    );
    await writeFile(
      resolve(dir, "pretty-aui.json"),
      JSON.stringify(
        {
          schemaVersion: 1,
          version: index.version,
          target: "web-dom",
          lang: "js",
          importMode: "vendor",
          uiDir: "ui",
          cssDir: "styles",
          vendorDir: "vendor/pretty-aui",
          components: ["chat-panel", "session-organizer", "menu"],
          excludeStyles: ["workbench.css"],
          hostScanDirs: ["app"],
        },
        null,
        2,
      ),
    );

    expect(await runCli(["sync", "--overwrite"], createIo(dir))).toBe(0);
    await expect(
      readFile(resolve(dir, "vendor/pretty-aui/acp/http.js"), "utf8"),
    ).resolves.toContain("export");
    await expect(
      readFile(resolve(dir, "vendor/pretty-aui/acp/transport.js"), "utf8"),
    ).resolves.toContain("export");
    await expect(
      readFile(resolve(dir, "vendor/pretty-aui/wikilink/graph.js"), "utf8"),
    ).rejects.toThrow();
    await expect(
      readFile(resolve(dir, "vendor/pretty-aui/session/trajectory.js"), "utf8"),
    ).rejects.toThrow();

    expect(await runCli(["check"], createIo(dir))).toBe(0);

    await unlink(resolve(dir, "vendor/pretty-aui/acp/http.js"));
    const brokenVendor = createIo(dir);
    expect(await runCli(["check"], brokenVendor)).toBe(1);
    expect(brokenVendor.out).toContain("missing\tacp/http.js");
  });
});
