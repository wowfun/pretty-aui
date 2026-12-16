export interface CssLintFinding {
  readonly fileName: string;
  readonly code: string;
  readonly message: string;
}

export function lintConsumingStylesheet(
  fileName: string,
  css: string,
): CssLintFinding[];
