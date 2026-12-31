export interface PublishablePackageEntry {
  readonly slug: "design" | "core" | "wikilink" | "session" | "acp" | "cli";
  readonly dir: string;
  readonly name: string;
}

export const PUBLISHABLE_PACKAGES: readonly PublishablePackageEntry[];
export function tarballFilename(packageName: string, version: string): string;
export function parseSha256Sums(sumsText: string): Map<string, string>;
export function runPnpm(args: readonly string[], cwd?: string): void;
