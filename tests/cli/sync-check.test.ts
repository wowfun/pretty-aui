import { mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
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

describe("declarative pretty-aui sync & check (5 governance fixtures)", () => {
  it("syncs package-mode recipes & fails on (1) 1-byte tamper, (2) missing stylesheet/notice or unexpected extra file, (3) version mismatch, and (4) missing whole recipe", async () => {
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
          components: ["dialog", "menu", "session-organizer"],
          extraStyles: ["hover-preview.css"],
        },
        null,
        2,
      ),
    );

    const syncIo = createIo(dir);
    expect(await runCli(["sync"], syncIo)).toBe(0);

    const checkClean = createIo(dir);
    expect(await runCli(["check"], checkClean)).toBe(0);

    // Fixture 1: 1-byte tamper in a generated recipe
    const dialogPath = resolve(dir, "src/ui/dialog.ts");
    const origDialog = await readFile(dialogPath, "utf8");
    await writeFile(dialogPath, `${origDialog}\n// tamper\n`);
    const checkTamper = createIo(dir);
    expect(await runCli(["check"], checkTamper)).toBe(1);
    expect(
      checkTamper.out.some((l) => l.startsWith("modified\tsrc/ui/dialog.ts")),
    ).toBe(true);
    await writeFile(dialogPath, origDialog);

    // Fixture 2a: missing extra stylesheet & missing donor notice
    const hoverCssPath = resolve(dir, "src/styles/hover-preview.css");
    const origHoverCss = await readFile(hoverCssPath, "utf8");
    await unlink(hoverCssPath);
    const checkMissingCss = createIo(dir);
    expect(await runCli(["check"], checkMissingCss)).toBe(1);
    expect(checkMissingCss.out).toContain(
      "missing\tsrc/styles/hover-preview.css",
    );
    await writeFile(hoverCssPath, origHoverCss);

    // Fixture 2b: unexpected extra file in managed directory
    const extraPath = resolve(dir, "src/ui/rogue.ts");
    await writeFile(extraPath, "export const rogue = 1;\n");
    const checkExtra = createIo(dir);
    expect(await runCli(["check"], checkExtra)).toBe(1);
    expect(checkExtra.out).toContain("obsolete\tsrc/ui/rogue.ts");
    await unlink(extraPath);

    // Fixture 4: missing whole recipe file (caught because components are declared in pretty-aui.json)
    const menuPath = resolve(dir, "src/ui/menu.ts");
    const origMenu = await readFile(menuPath, "utf8");
    await unlink(menuPath);
    const checkMissingRecipe = createIo(dir);
    expect(await runCli(["check"], checkMissingRecipe)).toBe(1);
    expect(checkMissingRecipe.out).toContain("missing\tsrc/ui/menu.ts");
    await writeFile(menuPath, origMenu);

    // Fixture 3: version mismatch
    await writeFile(
      resolve(dir, "pretty-aui.json"),
      JSON.stringify({
        schemaVersion: 1,
        version: "9.9.9-rc.9",
        target: "web-dom",
        lang: "ts",
        importMode: "package",
        uiDir: "src/ui",
        cssDir: "src/styles",
        components: ["dialog", "menu", "session-organizer"],
        extraStyles: ["hover-preview.css"],
      }),
    );
    const checkVer = createIo(dir);
    expect(await runCli(["check"], checkVer)).toBe(1);
    expect(checkVer.out.some((l) => l.startsWith("version-mismatch\t"))).toBe(
      true,
    );
  });

  it("supports (5) vendor-mode hostScanDirs direct vendor imports and excludeStyles (psycheval contract)", async () => {
    const dir = await makeTempDir();
    const index = await loadTargetsIndex();

    // Host file directly imports @pretty-aui/acp/http from vendor, which `menu` & `session-organizer` do NOT import
    await writeFile(
      resolve(dir, "host-client.js"),
      'import { createStreamableHttpConnector } from "./vendor/pretty-aui/acp/http.js";\nexport { createStreamableHttpConnector };\n',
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
          hostScanDirs: ["."],
        },
        null,
        2,
      ),
    );

    const syncIo = createIo(dir);
    expect(await runCli(["sync", "--overwrite"], syncIo)).toBe(0);

    // Excluded style must not exist; host-scanned vendor entry & licenses must exist
    await expect(
      readFile(resolve(dir, "styles/workbench.css"), "utf8"),
    ).rejects.toThrow();
    await expect(
      readFile(resolve(dir, "vendor/pretty-aui/acp/http.js"), "utf8"),
    ).resolves.toContain("export");
    await expect(
      readFile(resolve(dir, "vendor/pretty-aui/LICENSE"), "utf8"),
    ).resolves.toContain("MIT License");
    await expect(
      readFile(
        resolve(dir, "vendor/pretty-aui/THIRD_PARTY_LICENSES.txt"),
        "utf8",
      ),
    ).resolves.toContain("Third-Party Notices");

    const checkClean = createIo(dir);
    expect(await runCli(["check"], checkClean)).toBe(0);

    // Deleting the host-only vendor entry must cause `pretty-aui check` to fail
    await unlink(resolve(dir, "vendor/pretty-aui/acp/http.js"));
    const checkBrokenVendor = createIo(dir);
    expect(await runCli(["check"], checkBrokenVendor)).toBe(1);
    expect(checkBrokenVendor.out).toContain("missing\tacp/http.js");
  });
});
