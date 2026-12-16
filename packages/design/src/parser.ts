export interface DesignFinding {
  readonly severity: "error" | "warning";
  readonly code: string;
  readonly message: string;
  readonly path?: string;
}

export interface ExternalReference {
  readonly raw: string;
  readonly targetPath: string;
  readonly fragment?: string;
}

export type YamlScalar = string | number | boolean;
export type YamlValue = YamlScalar | readonly YamlScalar[] | YamlMap;
export interface YamlMap {
  readonly [key: string]: YamlValue;
}

export interface ParsedDesignDocument {
  readonly sections: readonly string[];
  readonly yamlBlocks: readonly YamlMap[];
  readonly mergedYaml: YamlMap;
  readonly externalReferences: readonly ExternalReference[];
  readonly findings: readonly DesignFinding[];
}

export const CANONICAL_SECTIONS: ReadonlyArray<{
  readonly canonical: string;
  readonly aliases: readonly string[];
}> = [
  { canonical: "Overview", aliases: ["Brand & Style"] },
  { canonical: "Colors", aliases: [] },
  { canonical: "Typography", aliases: [] },
  { canonical: "Layout", aliases: ["Layout & Spacing"] },
  { canonical: "Elevation & Depth", aliases: ["Elevation"] },
  { canonical: "Shapes", aliases: [] },
  {
    canonical: "Motion & Micro-interaction",
    aliases: ["Motion & Micro-interactions", "Motion"],
  },
  { canonical: "Voice & Content Strategy", aliases: [] },
  { canonical: "Components", aliases: [] },
  { canonical: "Do's and Don'ts", aliases: [] },
];

const OMITTED_SECTION_ALIASES: Readonly<Record<string, string>> = {
  colors: "Colors",
  typography: "Typography",
  spacing: "Layout",
  layout: "Layout",
  elevation: "Elevation & Depth",
  rounded: "Shapes",
  shapes: "Shapes",
  motion: "Motion & Micro-interaction",
  voice: "Voice & Content Strategy",
  components: "Components",
};

function resolveCanonicalSectionName(raw: string): string | null {
  const lower = raw.trim().toLowerCase();
  const mapped = OMITTED_SECTION_ALIASES[lower];
  if (mapped) return mapped;
  const found = CANONICAL_SECTIONS.find(
    (s) =>
      s.canonical.toLowerCase() === lower ||
      s.aliases.some((a) => a.toLowerCase() === lower),
  );
  return found ? found.canonical : null;
}

const EXTERNAL_REF_RE = /^@([^\s#]+\.[a-zA-Z0-9]+)(?:#([^\s#]+))?$/;

function unquoteScalar(raw: string): YamlScalar {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    const quote = trimmed[0];
    const body = trimmed.slice(1, -1);
    return quote === '"'
      ? body.replace(/\\"/g, '"').replace(/\\\\/g, "\\")
      : body.replace(/''/g, "'");
  }
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return num;
  }
  return trimmed;
}

function stripInlineComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && line[i - 1] !== "\\") {
      inDouble = !inDouble;
    } else if (
      ch === "#" &&
      !inSingle &&
      !inDouble &&
      (i === 0 || /\s/.test(line[i - 1]!))
    ) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line.trimEnd();
}

export function parseStrictYamlBlock(
  source: string,
  findings: DesignFinding[],
  blockLabel: string,
): YamlMap {
  const rawLines = source.split(/\r?\n/);
  interface CleanLine {
    readonly indent: number;
    readonly text: string;
    readonly lineNo: number;
  }
  const lines: CleanLine[] = [];
  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const raw = rawLines[idx]!;
    if (raw.includes("\t")) {
      findings.push({
        severity: "error",
        code: "YAML_TAB_INDENT",
        message: `Tabs are not permitted in YAML indentation (${blockLabel}:${idx + 1})`,
      });
      return {};
    }
    const stripped = stripInlineComment(raw);
    if (!stripped.trim()) continue;
    const indent = stripped.length - stripped.trimStart().length;
    lines.push({ indent, text: stripped.trim(), lineNo: idx + 1 });
  }

  let cursor = 0;

  const MAX_YAML_MAPPING_DEPTH = 20;

  const parseMapping = (
    expectedIndent: number,
    pathPrefix: string,
    depth = 0,
  ): YamlMap => {
    const out: Record<string, YamlValue> = Object.create(null) as Record<
      string,
      YamlValue
    >;
    if (depth > MAX_YAML_MAPPING_DEPTH) {
      const cur = lines[cursor];
      findings.push({
        severity: "error",
        code: "YAML_MAX_DEPTH",
        message: `YAML nesting exceeds maximum depth (${MAX_YAML_MAPPING_DEPTH}) at ${blockLabel}:${cur?.lineNo ?? 1}`,
        path: pathPrefix,
      });
      while (cursor < lines.length && lines[cursor]!.indent >= expectedIndent) {
        cursor += 1;
      }
      return out;
    }
    while (cursor < lines.length) {
      const cur = lines[cursor]!;
      if (cur.indent < expectedIndent) break;
      if (cur.indent > expectedIndent) {
        findings.push({
          severity: "error",
          code: "YAML_BAD_INDENT",
          message: `Unexpected indentation at ${blockLabel}:${cur.lineNo}`,
          path: pathPrefix,
        });
        cursor += 1;
        continue;
      }
      const colonIdx = cur.text.indexOf(":");
      if (colonIdx <= 0) {
        findings.push({
          severity: "error",
          code: "YAML_SYNTAX_ERROR",
          message: `Expected "key: value" entry at ${blockLabel}:${cur.lineNo}`,
          path: pathPrefix,
        });
        cursor += 1;
        continue;
      }
      const rawKey = cur.text.slice(0, colonIdx).trim();
      const key = String(unquoteScalar(rawKey));
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        findings.push({
          severity: "error",
          code: "YAML_UNSAFE_KEY",
          message: `Unsafe YAML key "${key}" at ${blockLabel}:${cur.lineNo}`,
        });
        cursor += 1;
        continue;
      }
      const fullPath = pathPrefix ? `${pathPrefix}.${key}` : key;
      if (Object.prototype.hasOwnProperty.call(out, key)) {
        findings.push({
          severity: "error",
          code: "DUPLICATE_TOKEN_KEY",
          message: `Duplicate YAML key "${fullPath}" at ${blockLabel}:${cur.lineNo}`,
          path: fullPath,
        });
      }
      const rest = cur.text.slice(colonIdx + 1).trim();
      cursor += 1;
      if (rest.length > 0) {
        out[key] = unquoteScalar(rest);
      } else {
        const next = lines[cursor];
        if (!next || next.indent <= expectedIndent) {
          out[key] = {};
        } else if (next.text.startsWith("- ")) {
          const listIndent = next.indent;
          const items: YamlScalar[] = [];
          while (
            cursor < lines.length &&
            lines[cursor]!.indent === listIndent &&
            lines[cursor]!.text.startsWith("- ")
          ) {
            items.push(unquoteScalar(lines[cursor]!.text.slice(2)));
            cursor += 1;
          }
          out[key] = items;
        } else {
          out[key] = parseMapping(next.indent, fullPath, depth + 1);
        }
      }
    }
    return out;
  };

  return lines.length === 0 ? {} : parseMapping(lines[0]!.indent, "");
}

export function extractExternalReferences(
  markdown: string,
): ExternalReference[] {
  const withoutFences = markdown.replace(/```[\s\S]*?```/g, "");
  const refs: ExternalReference[] = [];
  for (const match of withoutFences.matchAll(/`([^`\r\n]+)`/g)) {
    const content = match[1]?.trim() ?? "";
    const parsed = EXTERNAL_REF_RE.exec(content);
    if (!parsed) continue;
    refs.push({
      raw: content,
      targetPath: parsed[1]!,
      ...(parsed[2] !== undefined ? { fragment: parsed[2] } : {}),
    });
  }
  return refs;
}

export function headingSlug(headingText: string): string {
  return headingText
    .toLowerCase()
    .replace(/<[^>]*>/g, "")
    .replace(/[`*_{}[\]()#+.!,:;?'"/\\&]/g, "")
    .trim()
    .replace(/\s/g, "-");
}

export function extractMarkdownAnchors(markdown: string): ReadonlySet<string> {
  const withoutFences = markdown.replace(/```[\s\S]*?```/g, "");
  const slugs = new Set<string>();
  const counts = new Map<string, number>();
  for (const match of withoutFences.matchAll(/^#{1,6}\s+(.+?)\s*#*$/gm)) {
    const base = headingSlug(match[1] ?? "");
    if (!base) continue;
    const count = counts.get(base) ?? 0;
    counts.set(base, count + 1);
    slugs.add(count > 0 ? `${base}-${count}` : base);
  }
  return slugs;
}

export function parseDesignMarkdown(markdown: string): ParsedDesignDocument {
  const findings: DesignFinding[] = [];
  const yamlBlocks: YamlMap[] = [];
  let body = markdown;

  if (body.startsWith("---\n") || body.startsWith("---\r\n")) {
    const endMatch = /\r?\n---(?:\r?\n|$)/.exec(body.slice(3));
    if (endMatch) {
      const frontMatter = body.slice(4, 3 + endMatch.index);
      yamlBlocks.push(
        parseStrictYamlBlock(frontMatter, findings, "frontmatter"),
      );
      body = body.slice(3 + endMatch.index + endMatch[0].length);
    }
  }

  let fenceIndex = 0;
  for (const match of body.matchAll(/```yaml[ \t]*\r?\n([\s\S]*?)```/g)) {
    fenceIndex += 1;
    yamlBlocks.push(
      parseStrictYamlBlock(
        match[1] ?? "",
        findings,
        `yaml-block-${fenceIndex}`,
      ),
    );
  }

  const merged: Record<string, YamlValue> = Object.create(null) as Record<
    string,
    YamlValue
  >;
  for (const block of yamlBlocks) {
    for (const [key, val] of Object.entries(block)) {
      if (Object.prototype.hasOwnProperty.call(merged, key)) {
        findings.push({
          severity: "error",
          code: "DUPLICATE_TOP_LEVEL_KEY",
          message: `Top-level YAML key "${key}" is defined in multiple blocks`,
          path: key,
        });
      } else {
        merged[key] = val;
      }
    }
  }

  const withoutFences = body.replace(/```[\s\S]*?```/g, "");
  const sections: string[] = [];
  for (const match of withoutFences.matchAll(/^##\s+(.+?)\s*#*$/gm)) {
    sections.push((match[1] ?? "").trim());
  }

  const seenCanonical = new Map<string, number>();
  let lastCanonicalOrder = -1;
  for (const heading of sections) {
    const orderIdx = CANONICAL_SECTIONS.findIndex(
      (s) =>
        s.canonical.toLowerCase() === heading.toLowerCase() ||
        s.aliases.some((a) => a.toLowerCase() === heading.toLowerCase()),
    );
    if (orderIdx === -1) continue;
    const canonicalName = CANONICAL_SECTIONS[orderIdx]!.canonical;
    if (seenCanonical.has(canonicalName)) {
      findings.push({
        severity: "error",
        code: "DUPLICATE_SECTION",
        message: `Duplicate canonical section heading "${heading}"`,
      });
      continue;
    }
    seenCanonical.set(canonicalName, orderIdx);
    if (orderIdx < lastCanonicalOrder) {
      findings.push({
        severity: "error",
        code: "SECTION_ORDER",
        message: `Section "${heading}" appears out of canonical DESIGN.md order`,
      });
    }
    lastCanonicalOrder = Math.max(lastCanonicalOrder, orderIdx);
  }

  const omittedCanonical = new Set<string>();
  const rawOmitted = merged["omitted"];
  if (Array.isArray(rawOmitted)) {
    for (const entry of rawOmitted) {
      if (typeof entry === "string") {
        const resolved = resolveCanonicalSectionName(entry);
        if (resolved) omittedCanonical.add(resolved);
      }
    }
  }

  for (const required of CANONICAL_SECTIONS) {
    if (
      !seenCanonical.has(required.canonical) &&
      !omittedCanonical.has(required.canonical)
    ) {
      findings.push({
        severity: "warning",
        code: "MISSING_SECTION",
        message: `Recommended canonical section "${required.canonical}" is absent`,
      });
    }
  }

  return {
    sections,
    yamlBlocks,
    mergedYaml: merged,
    externalReferences: extractExternalReferences(body),
    findings,
  };
}

export interface ExternalReferenceFsAdapter {
  resolveFromRoot(relPath: string): string;
  realpath(absPath: string): string;
  isWithinRoot(realTargetPath: string, realRootPath: string): boolean;
  existsFile(realTargetPath: string): boolean;
  readText(realTargetPath: string): string;
}

const FORBIDDEN_REF_PREFIXES = [".references/", ".local/", "node_modules/"];
const NORMATIVE_TOKEN_KEYS = new Set([
  "colors",
  "typography",
  "rounded",
  "spacing",
  "motion",
  "components",
]);

export function validateExternalReferenceGraph(
  rootMarkdown: string,
  rootPath: string,
  fs: ExternalReferenceFsAdapter,
  maxDepth = 5,
  initialScopeRelDir = "",
): DesignFinding[] {
  const findings: DesignFinding[] = [];
  const realRoot = fs.realpath(rootPath);
  const visitedFiles = new Set<string>();
  const targetCache = new Map<
    string,
    { readonly text: string; readonly anchors: ReadonlySet<string> }
  >();

  const validateSecondaryDesignDoc = (
    targetText: string,
    repoRel: string,
    isSubtreeDesignMd: boolean,
  ) => {
    if (isSubtreeDesignMd) {
      const parsedSubtree = parseDesignMarkdown(targetText);
      for (const f of parsedSubtree.findings) {
        if (f.severity === "error") {
          findings.push({
            ...f,
            message: `${repoRel}: ${f.message}`,
            path: repoRel,
          });
        }
      }
      for (const key of Object.keys(parsedSubtree.mergedYaml)) {
        if (NORMATIVE_TOKEN_KEYS.has(key)) {
          findings.push({
            severity: "error",
            code: "SECONDARY_NORMATIVE_TOKENS",
            message: `Subtree design doc "${repoRel}" must not declare normative "${key}" YAML tokens; root DESIGN.md is the sole owner`,
            path: repoRel,
          });
        }
      }
      return;
    }

    const parsedDoc = parseDesignMarkdown(targetText);
    for (const f of parsedDoc.findings) {
      if (f.severity === "error") {
        findings.push({
          ...f,
          message: `${repoRel}: ${f.message}`,
          path: repoRel,
        });
      }
    }
    for (const key of Object.keys(parsedDoc.mergedYaml)) {
      if (NORMATIVE_TOKEN_KEYS.has(key)) {
        findings.push({
          severity: "error",
          code: "SECONDARY_NORMATIVE_TOKENS",
          message: `Secondary design doc "${repoRel}" must not declare normative "${key}" YAML tokens; root DESIGN.md is the sole owner`,
          path: repoRel,
        });
      }
    }
  };

  const hasForbiddenRefSegment = (relPath: string): boolean =>
    relPath
      .replace(/\\/g, "/")
      .split("/")
      .some((seg) => {
        const lower = seg.toLowerCase();
        return (
          lower === ".references" ||
          lower === ".local" ||
          lower === "node_modules"
        );
      });

  const walkRefs = (
    refs: readonly ExternalReference[],
    sourceLabel: string,
    depth: number,
    scopeRelDir: string,
  ) => {
    if (depth > maxDepth) {
      findings.push({
        severity: "error",
        code: "REF_DEPTH_EXCEEDED",
        message: `External @-reference traversal exceeded max depth ${maxDepth} from ${sourceLabel}`,
      });
      return;
    }
    const realScopeRoot = scopeRelDir
      ? fs.realpath(fs.resolveFromRoot(scopeRelDir))
      : realRoot;

    for (const ref of refs) {
      const normalizedRel = ref.targetPath.replace(/\\/g, "/");
      const repoRel = scopeRelDir
        ? `${scopeRelDir}/${normalizedRel}`
        : normalizedRel;
      if (
        normalizedRel.startsWith("/") ||
        normalizedRel.split("/").includes("..") ||
        hasForbiddenRefSegment(normalizedRel) ||
        hasForbiddenRefSegment(repoRel) ||
        FORBIDDEN_REF_PREFIXES.some(
          (prefix) =>
            normalizedRel === prefix.slice(0, -1) ||
            normalizedRel.startsWith(prefix) ||
            repoRel === prefix.slice(0, -1) ||
            repoRel.startsWith(prefix),
        )
      ) {
        findings.push({
          severity: "error",
          code: "FORBIDDEN_EXTERNAL_REF",
          message: `External reference "${ref.raw}" in ${sourceLabel} points outside permitted repository paths`,
          path: ref.raw,
        });
        continue;
      }

      const candidateAbs = fs.resolveFromRoot(repoRel);
      let realTarget: string;
      try {
        realTarget = fs.realpath(candidateAbs);
      } catch {
        findings.push({
          severity: "error",
          code: "MISSING_EXTERNAL_REF",
          message: `External reference "${ref.raw}" in ${sourceLabel} does not exist (resolved as "${repoRel}")`,
          path: ref.raw,
        });
        continue;
      }

      if (
        !fs.isWithinRoot(realTarget, realRoot) ||
        !fs.isWithinRoot(realTarget, realScopeRoot) ||
        !fs.existsFile(realTarget)
      ) {
        findings.push({
          severity: "error",
          code: "ESCAPED_EXTERNAL_REF",
          message: `External reference "${ref.raw}" in ${sourceLabel} resolves outside owning DESIGN.md directory`,
          path: ref.raw,
        });
        continue;
      }

      const realRelFromRoot = realTarget
        .slice(realRoot.length)
        .replace(/^[\\/]+/, "");
      if (hasForbiddenRefSegment(realRelFromRoot)) {
        findings.push({
          severity: "error",
          code: "FORBIDDEN_EXTERNAL_REF",
          message: `External reference "${ref.raw}" in ${sourceLabel} resolves into a forbidden repository directory`,
          path: ref.raw,
        });
        continue;
      }

      if (/\.(?:md|markdown)$/i.test(normalizedRel)) {
        let cachedTarget = targetCache.get(realTarget);
        if (!cachedTarget) {
          const text = fs.readText(realTarget);
          cachedTarget = {
            text,
            anchors: extractMarkdownAnchors(text),
          };
          targetCache.set(realTarget, cachedTarget);
        }
        if (ref.fragment) {
          if (!cachedTarget.anchors.has(ref.fragment.toLowerCase())) {
            findings.push({
              severity: "error",
              code: "MISSING_EXTERNAL_ANCHOR",
              message: `External reference "${ref.raw}" in ${sourceLabel} has missing heading anchor "#${ref.fragment}"`,
              path: ref.raw,
            });
          }
        }
        if (!visitedFiles.has(realTarget)) {
          visitedFiles.add(realTarget);
          const isSubtreeDesignMd = /(?:^|\/)DESIGN\.md$/i.test(repoRel);
          validateSecondaryDesignDoc(
            cachedTarget.text,
            repoRel,
            isSubtreeDesignMd,
          );
          const nextScopeRelDir = isSubtreeDesignMd
            ? repoRel.includes("/")
              ? repoRel.slice(0, repoRel.lastIndexOf("/"))
              : ""
            : scopeRelDir;
          walkRefs(
            extractExternalReferences(cachedTarget.text),
            repoRel,
            depth + 1,
            nextScopeRelDir,
          );
        }
      }
    }
  };

  const initialLabel = initialScopeRelDir
    ? `${initialScopeRelDir}/DESIGN.md`
    : "DESIGN.md";
  if (initialScopeRelDir) {
    validateSecondaryDesignDoc(rootMarkdown, initialLabel, true);
  }
  walkRefs(
    extractExternalReferences(rootMarkdown),
    initialLabel,
    1,
    initialScopeRelDir,
  );
  return findings;
}
