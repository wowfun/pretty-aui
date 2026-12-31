import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  PUBLISHABLE_PACKAGES,
  tarballFilename,
} from "../../scripts/pack-packages.mjs";
import {
  compareSemver,
  evaluatePromotionPolicy,
  executeGroupPublish,
  fetchPackumentState,
} from "../../scripts/publish-packages.mjs";

const tempDirs: string[] = [];

async function createSyntheticPackagesDir(version: string) {
  const dir = await mkdtemp(join(tmpdir(), "pretty-aui-pub-test-"));
  tempDirs.push(dir);
  const sumLines: string[] = [];
  const integrities = new Map<string, string>();
  for (const pkg of PUBLISHABLE_PACKAGES) {
    const filename = tarballFilename(pkg.name, version);
    const bytes = Buffer.from(`synthetic-tarball:${pkg.name}@${version}`);
    await writeFile(join(dir, filename), bytes);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
    sumLines.push(`${sha256}  ${filename}`);
    integrities.set(pkg.name, integrity);
  }
  await writeFile(join(dir, "SHA256SUMS.txt"), `${sumLines.join("\n")}\n`);
  return { dir, integrities };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("publish-packages 5-outcome promotion policy, packument client, and group orchestration", () => {
  it("compares SemVer release and prerelease versions deterministically", () => {
    expect(compareSemver("0.0.1-rc.2", "0.0.1-rc.1")).toBe(1);
    expect(compareSemver("0.0.1", "0.0.1-rc.9")).toBe(1);
    expect(compareSemver("0.0.1-rc.1", "0.0.0-stage.1")).toBe(1);
    expect(compareSemver("0.0.1-rc.1", "0.0.1-rc.2")).toBe(-1);
  });

  it("covers all five promotion policy outcomes", () => {
    expect(
      evaluatePromotionPolicy(
        { kind: "network_error", error: "HTTP 503" },
        "0.0.1-rc.1",
      ),
    ).toMatchObject({ allowed: false, state: "network_error" });

    expect(
      evaluatePromotionPolicy(
        { kind: "not_found", versions: [], distTags: {} },
        "0.0.0-stage.1",
      ),
    ).toMatchObject({ allowed: false, state: "staging_channel_only" });

    expect(
      evaluatePromotionPolicy(
        {
          kind: "found",
          versions: ["0.0.0-stage.1", "0.0.1-rc.1"],
          distTags: {
            stage: "0.0.0-stage.1",
            latest: "0.0.0-stage.1",
            next: "0.0.1-rc.1",
          },
        },
        "0.0.1-rc.1",
      ),
    ).toEqual({
      allowed: true,
      alreadyCurrent: false,
      state: "absent_or_stage_only",
    });

    const activeRcState = {
      kind: "found" as const,
      versions: ["0.0.0-stage.1", "0.0.1-rc.1", "0.0.1-rc.2"],
      distTags: { latest: "0.0.1-rc.2", next: "0.0.1-rc.2" },
    };
    expect(evaluatePromotionPolicy(activeRcState, "0.0.1-rc.1").allowed).toBe(
      false,
    );
    expect(evaluatePromotionPolicy(activeRcState, "0.0.1-rc.2")).toEqual({
      allowed: true,
      alreadyCurrent: true,
      state: "prerelease_latest",
    });
    expect(evaluatePromotionPolicy(activeRcState, "0.0.1-rc.3")).toEqual({
      allowed: true,
      alreadyCurrent: false,
      state: "prerelease_latest",
    });

    const afterStable = {
      kind: "found" as const,
      versions: ["0.0.1-rc.1", "0.1.0", "0.2.0-rc.1"],
      distTags: { latest: "0.1.0", next: "0.2.0-rc.1" },
    };
    expect(evaluatePromotionPolicy(afterStable, "0.2.0-rc.1")).toMatchObject({
      allowed: false,
      state: "stable_history_present",
    });
    expect(evaluatePromotionPolicy(afterStable, "0.2.0").allowed).toBe(true);
  });

  it("requests abbreviated packuments and maps 404, 5xx, and transport errors accurately", async () => {
    let seenAccept = "";
    const found = await fetchPackumentState(
      "@pretty-aui/core",
      "https://registry.example.test/",
      (async (_url, init) => {
        seenAccept = String(
          (init?.headers as Record<string, string> | undefined)?.accept ?? "",
        );
        return new Response(
          JSON.stringify({
            "dist-tags": { latest: "0.0.0-stage.1" },
            versions: {
              "0.0.0-stage.1": { dist: { integrity: "sha512-abc" } },
            },
          }),
          { status: 200 },
        );
      }) as typeof fetch,
    );
    expect(seenAccept).toContain("application/vnd.npm.install-v1+json");
    expect(found.kind).toBe("found");

    const missing = await fetchPackumentState(
      "@pretty-aui/core",
      "https://registry.example.test",
      (async () => new Response("{}", { status: 404 })) as typeof fetch,
    );
    expect(missing.kind).toBe("not_found");

    const serverErr = await fetchPackumentState(
      "@pretty-aui/core",
      "https://registry.example.test",
      (async () => new Response("err", { status: 502 })) as typeof fetch,
    );
    expect(serverErr).toMatchObject({ kind: "network_error" });
  });

  it("orchestrates upload, skips matching integrities, retries lagged dist-tag read-back, and preserves INCOMPLETE_PROMOTION on failure", async () => {
    const rootPkg = JSON.parse(await readFile("package.json", "utf8")) as {
      version: string;
    };
    const version = rootPkg.version;
    const { dir, integrities } = await createSyntheticPackagesDir(version);

    // Mutable simulated registry state across all 6 packages
    const registry = new Map<
      string,
      {
        distTags: Record<string, string>;
        versions: Record<string, { dist: { integrity: string } }>;
        staleReadsRemaining: number;
      }
    >();
    for (const pkg of PUBLISHABLE_PACKAGES) {
      registry.set(pkg.name, {
        distTags: { stage: "0.0.0-stage.1", latest: "0.0.0-stage.1" },
        versions: {
          "0.0.0-stage.1": { dist: { integrity: "sha512-stage" } },
        },
        staleReadsRemaining: pkg.slug === "cli" ? 1 : 0,
      });
    }
    // Pre-populate @pretty-aui/design with matching integrity to verify idempotent upload skip
    const designState = registry.get("@pretty-aui/design")!;
    designState.versions[version] = {
      dist: { integrity: integrities.get("@pretty-aui/design")! },
    };
    designState.distTags["next"] = version;

    const mockFetch = (async (input) => {
      const url = String(input);
      const pkgName = decodeURIComponent(url.split("/").pop()!);
      const st = registry.get(pkgName);
      if (!st) return new Response("{}", { status: 404 });
      const latestTag =
        st.staleReadsRemaining > 0 && st.distTags["latest"] === version
          ? (st.staleReadsRemaining--, "0.0.0-stage.1")
          : st.distTags["latest"];
      return new Response(
        JSON.stringify({
          "dist-tags": { ...st.distTags, latest: latestTag },
          versions: st.versions,
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const npmCalls: string[][] = [];
    const receiptPath = join(dir, "receipt.json");
    const receipt = await executeGroupPublish({
      packagesDir: dir,
      registryOrigin: "https://registry.example.test",
      mode: "full",
      provenance: true,
      receiptOut: receiptPath,
      commitSha: "abc123",
      gitTag: `v${version}`,
      retryDelayMs: 0,
      fetchImpl: mockFetch,
      runNpm: (args) => {
        npmCalls.push([...args]);
        if (args[0] === "publish") {
          const tgz = args[1]!;
          const pkg = PUBLISHABLE_PACKAGES.find((p) =>
            tgz.endsWith(tarballFilename(p.name, version)),
          )!;
          const st = registry.get(pkg.name)!;
          st.versions[version] = {
            dist: { integrity: integrities.get(pkg.name)! },
          };
          st.distTags["next"] = version;
        } else if (args[0] === "dist-tag" && args[1] === "add") {
          const [pkgName, ver] = args[2]!.split("@").slice(-2);
          const fullName = `@${pkgName}`;
          registry.get(fullName)!.distTags[args[3]!] = ver!;
        }
        return { status: 0, stdout: "published ok", stderr: "" };
      },
    });

    // 5 packages published (@pretty-aui/design skipped as already uploaded) + 6 promoted
    expect(npmCalls.filter((c) => c[0] === "publish")).toHaveLength(5);
    expect(npmCalls.filter((c) => c[0] === "dist-tag")).toHaveLength(6);
    expect(receipt.promotion_status).toBe("promoted_and_verified");

    // Crash-journal test: failing mid-promotion leaves INCOMPLETE_PROMOTION receipt on disk
    for (const st of registry.values()) {
      st.distTags["latest"] = "0.0.0-stage.1";
    }
    const crashReceiptPath = join(dir, "crash-receipt.json");
    await expect(
      executeGroupPublish({
        packagesDir: dir,
        registryOrigin: "https://registry.example.test",
        mode: "promote",
        receiptOut: crashReceiptPath,
        retryDelayMs: 0,
        fetchImpl: mockFetch,
        runNpm: (args) => {
          if (
            args[0] === "dist-tag" &&
            args[2]?.startsWith("@pretty-aui/session@")
          ) {
            return { status: 1, stdout: "", stderr: "OIDC dist-tag denied" };
          }
          if (args[0] === "dist-tag" && args[1] === "add") {
            const [pkgName, ver] = args[2]!.split("@").slice(-2);
            registry.get(`@${pkgName}`)!.distTags[args[3]!] = ver!;
          }
          return { status: 0, stdout: "", stderr: "" };
        },
      }),
    ).rejects.toThrow("OIDC dist-tag denied");

    const crashJournal = JSON.parse(
      await readFile(crashReceiptPath, "utf8"),
    ) as { promotion_status: string };
    expect(crashJournal.promotion_status).toBe("INCOMPLETE_PROMOTION");
  });

  it("blocks integrity conflicts and @next dist-tag downgrades before invoking npm publish", async () => {
    const rootPkg = JSON.parse(await readFile("package.json", "utf8")) as {
      version: string;
    };
    const version = rootPkg.version;
    const { dir } = await createSyntheticPackagesDir(version);

    // 1. Integrity conflict on already-published version
    await expect(
      executeGroupPublish({
        packagesDir: dir,
        mode: "upload",
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              "dist-tags": { next: version },
              versions: {
                [version]: { dist: { integrity: "sha512-DIFFERENT" } },
              },
            }),
            { status: 200 },
          )) as typeof fetch,
        runNpm: () => ({ status: 0 }),
      }),
    ).rejects.toThrow("Integrity conflict");

    // 2. Newer RC already on @next blocks older publish from downgrading @next
    await expect(
      executeGroupPublish({
        packagesDir: dir,
        mode: "dry-run",
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              "dist-tags": { next: "9.9.9-rc.1", latest: "0.0.0-stage.1" },
              versions: {
                "9.9.9-rc.1": { dist: { integrity: "sha512-newer" } },
              },
            }),
            { status: 200 },
          )) as typeof fetch,
        runNpm: () => ({ status: 0 }),
      }),
    ).rejects.toThrow('Refusing to move "next" dist-tag backwards');
  });
});
