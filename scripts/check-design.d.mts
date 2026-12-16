export interface DesignCheckOptions {
  readonly repoRoot?: string;
  readonly skipExternalRefs?: boolean;
  readonly tokensCssPath?: string;
  readonly stylesDir?: string;
}

export interface DesignCheckResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
}

export function runDesignCheck(
  options?: DesignCheckOptions,
): Promise<DesignCheckResult>;
