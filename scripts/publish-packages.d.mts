export interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
}

export type PromotionState =
  | "network_error"
  | "staging_channel_only"
  | "absent_or_stage_only"
  | "prerelease_latest"
  | "stable_history_present";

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
      readonly versionMap?: Readonly<
        Record<string, { readonly dist?: { readonly integrity?: string } }>
      >;
    };

export type PromotionDecision =
  | {
      readonly allowed: false;
      readonly state: PromotionState;
      readonly reason: string;
    }
  | {
      readonly allowed: true;
      readonly alreadyCurrent: boolean;
      readonly state: PromotionState;
    };

export interface NpmCommandResult {
  readonly status: number | null;
  readonly stdout?: string;
  readonly stderr?: string;
}

export interface PublishArtifactReceipt {
  readonly name: string;
  readonly filename: string;
  readonly sha256: string;
  readonly integrity: string;
}

export interface PublishReceipt {
  readonly repo: string;
  readonly tag: string | null;
  readonly commit_sha: string;
  readonly version: string;
  readonly promotion_status:
    | "dry_run_verified"
    | "uploaded_to_staging_tag"
    | "kept_on_staging_channel"
    | "kept_on_next_due_to_stable_history"
    | "INCOMPLETE_PROMOTION"
    | "promoted_and_verified"
    | "pending";
  readonly previous_dist_tags: Readonly<
    Record<string, Readonly<Record<string, string>>>
  >;
  readonly final_dist_tags: Readonly<
    Record<string, Readonly<Record<string, string>>>
  >;
  readonly artifacts: readonly PublishArtifactReceipt[];
  readonly verified_at?: string;
}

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
  timeoutMs?: number,
): Promise<PackumentState>;
export function executeGroupPublish(options?: {
  readonly packagesDir?: string;
  readonly registryOrigin?: string;
  readonly mode?: "dry-run" | "upload" | "promote" | "full";
  readonly offline?: boolean;
  readonly provenance?: boolean;
  readonly receiptOut?: string;
  readonly repoSlug?: string;
  readonly commitSha?: string;
  readonly gitTag?: string | null;
  readonly runNpm?: (
    args: readonly string[],
    env?: NodeJS.ProcessEnv,
  ) => NpmCommandResult;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly readBackRetries?: number;
  readonly retryDelayMs?: number;
}): Promise<PublishReceipt>;
