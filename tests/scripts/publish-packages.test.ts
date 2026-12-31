import { describe, expect, it } from "vitest";
import {
  compareSemver,
  evaluatePromotionPolicy,
} from "../../scripts/publish-packages.mjs";

describe("publish-packages 4-state registry promotion & monotonic safety", () => {
  it("compares SemVer release and prerelease versions deterministically", () => {
    expect(compareSemver("0.0.1-rc.2", "0.0.1-rc.1")).toBe(1);
    expect(compareSemver("0.0.1", "0.0.1-rc.9")).toBe(1);
    expect(compareSemver("0.0.1-rc.1", "0.0.0-stage.1")).toBe(1);
    expect(compareSemver("0.0.1-rc.1", "0.0.1-rc.2")).toBe(-1);
  });

  it("hard-stops on registry lookup/network failure instead of treating as absent", () => {
    const res = evaluatePromotionPolicy(
      { kind: "network_error", error: "HTTP 503" },
      "0.0.1-rc.1",
    );
    expect(res.allowed).toBe(false);
    expect(res.state).toBe("network_error");
  });

  it("allows initial 0.0.1-rc.1 promotion when package is absent or only has 0.0.0-stage.1", () => {
    expect(
      evaluatePromotionPolicy(
        { kind: "not_found", versions: [], distTags: {} },
        "0.0.1-rc.1",
      ),
    ).toEqual({
      allowed: true,
      alreadyCurrent: false,
      state: "absent_or_stage_only",
    });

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
  });

  it("advances pre-stable RC monotonically, is idempotent on interruption retry, and rejects older RC replay", () => {
    const activeRcState = {
      kind: "found" as const,
      versions: ["0.0.0-stage.1", "0.0.1-rc.1", "0.0.1-rc.2"],
      distTags: { latest: "0.0.1-rc.2", next: "0.0.1-rc.2" },
    };

    // Replaying older 0.0.1-rc.1 workflow must NOT move latest backwards
    const backwards = evaluatePromotionPolicy(activeRcState, "0.0.1-rc.1");
    expect(backwards.allowed).toBe(false);

    // Retrying interrupted 0.0.1-rc.2 promotion recognizes already-promoted packages
    const retrySame = evaluatePromotionPolicy(activeRcState, "0.0.1-rc.2");
    expect(retrySame).toEqual({
      allowed: true,
      alreadyCurrent: true,
      state: "prerelease_latest",
    });

    // Forward 0.0.1-rc.3 advances cleanly
    const forward = evaluatePromotionPolicy(activeRcState, "0.0.1-rc.3");
    expect(forward).toEqual({
      allowed: true,
      alreadyCurrent: false,
      state: "prerelease_latest",
    });
  });

  it("permanently blocks any RC from touching latest once any stable version exists in history", () => {
    const afterStable = {
      kind: "found" as const,
      versions: ["0.0.1-rc.1", "0.1.0", "0.2.0-rc.1"],
      distTags: { latest: "0.1.0", next: "0.2.0-rc.1" },
    };
    const rcAttempt = evaluatePromotionPolicy(afterStable, "0.2.0-rc.1");
    expect(rcAttempt.allowed).toBe(false);
    expect(rcAttempt.state).toBe("stable_history_present");

    // Even if latest tag were manually altered, stable history still blocks RC
    const alteredTag = {
      kind: "found" as const,
      versions: ["0.1.0", "0.2.0-rc.1"],
      distTags: { next: "0.2.0-rc.1" },
    };
    expect(evaluatePromotionPolicy(alteredTag, "0.2.0-rc.1").allowed).toBe(
      false,
    );
    expect(evaluatePromotionPolicy(afterStable, "0.2.0").allowed).toBe(true);
  });
});
