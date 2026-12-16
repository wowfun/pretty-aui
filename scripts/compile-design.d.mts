import type * as DesignPkg from "@pretty-aui/design";
import type { NormalizedDesignSystem } from "@pretty-aui/design";

export interface RenderedTokensCss {
  readonly designPkg: typeof DesignPkg;
  readonly markdown: string;
  readonly model: NormalizedDesignSystem;
  readonly formattedCss: string;
  readonly targetCssPath: string;
}

export function renderExpectedTokensCss(
  repoRoot: string,
): Promise<RenderedTokensCss>;
