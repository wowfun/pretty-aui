export interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
}

export type PackumentState =
  | {
      readonly kind: "network_error";
      readonly error: string;
    }
  | {
      readonly kind: "not_found";
      readonly versions: readonly string[];
      readonly distTags: Readonly<Record<string, string>>;
    }
  | {
      readonly kind: "found";
      readonly versions: readonly string[];
      readonly distTags: Readonly<Record<string, string>>;
      readonly versionMap?: Readonly<Record<string, unknown>>;
    };

export type PromotionDecision =
  | {
      readonly allowed: false;
      readonly state: string;
      readonly reason: string;
    }
  | {
      readonly allowed: true;
      readonly alreadyCurrent: boolean;
      readonly state: string;
    };

export function parseSemver(raw: string): ParsedSemver;
export function compareSemver(aRaw: string, bRaw: string): -1 | 0 | 1;
export function evaluatePromotionPolicy(
  packumentState: PackumentState,
  candidateVersion: string,
): PromotionDecision;
export function fetchPackumentState(
  packageName: string,
  registryOrigin?: string,
  fetchImpl?: typeof fetch,
): Promise<PackumentState>;
export function executeGroupPublish(options: {
  readonly packagesDir?: string;
  readonly registryOrigin?: string;
  readonly mode?: "dry-run" | "upload" | "promote" | "full";
  readonly provenance?: boolean;
  readonly receiptOut?: string;
  readonly commitSha?: string;
  readonly gitTag?: string | null;
}): Promise<Record<string, unknown>>;
