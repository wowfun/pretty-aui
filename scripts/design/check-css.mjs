/**
 * Enforces CSS semantic hygiene on consuming `web-dom` stylesheets (`styles/*.css` excluding `tokens.css`).
 */

const FORBIDDEN_COLOR_FUNC_RE =
  /\b(?:rgba?|hsla?|hwb|oklch|oklab|lch|lab|color)\s*\(/i;
const FORBIDDEN_HEX_RE = /#[0-9a-fA-F]{3,8}\b/;

// Complete W3C CSS Color 4 named colors (148 standard keywords; excludes `transparent` and `currentcolor`).
const FORBIDDEN_NAMED_COLORS = new Set([
  "aliceblue",
  "antiquewhite",
  "aqua",
  "aquamarine",
  "azure",
  "beige",
  "bisque",
  "black",
  "blanchedalmond",
  "blue",
  "blueviolet",
  "brown",
  "burlywood",
  "cadetblue",
  "chartreuse",
  "chocolate",
  "coral",
  "cornflowerblue",
  "cornsilk",
  "crimson",
  "cyan",
  "darkblue",
  "darkcyan",
  "darkgoldenrod",
  "darkgray",
  "darkgreen",
  "darkgrey",
  "darkkhaki",
  "darkmagenta",
  "darkolivegreen",
  "darkorange",
  "darkorchid",
  "darkred",
  "darksalmon",
  "darkseagreen",
  "darkslateblue",
  "darkslategray",
  "darkslategrey",
  "darkturquoise",
  "darkviolet",
  "deeppink",
  "deepskyblue",
  "dimgray",
  "dimgrey",
  "dodgerblue",
  "firebrick",
  "floralwhite",
  "forestgreen",
  "fuchsia",
  "gainsboro",
  "ghostwhite",
  "gold",
  "goldenrod",
  "gray",
  "green",
  "greenyellow",
  "grey",
  "honeydew",
  "hotpink",
  "indianred",
  "indigo",
  "ivory",
  "khaki",
  "lavender",
  "lavenderblush",
  "lawngreen",
  "lemonchiffon",
  "lightblue",
  "lightcoral",
  "lightcyan",
  "lightgoldenrodyellow",
  "lightgray",
  "lightgreen",
  "lightgrey",
  "lightpink",
  "lightsalmon",
  "lightseagreen",
  "lightskyblue",
  "lightslategray",
  "lightslategrey",
  "lightsteelblue",
  "lightyellow",
  "lime",
  "limegreen",
  "linen",
  "magenta",
  "maroon",
  "mediumaquamarine",
  "mediumblue",
  "mediumorchid",
  "mediumpurple",
  "mediumseagreen",
  "mediumslateblue",
  "mediumspringgreen",
  "mediumturquoise",
  "mediumvioletred",
  "midnightblue",
  "mintcream",
  "mistyrose",
  "moccasin",
  "navajowhite",
  "navy",
  "oldlace",
  "olive",
  "olivedrab",
  "orange",
  "orangered",
  "orchid",
  "palegoldenrod",
  "palegreen",
  "paleturquoise",
  "palevioletred",
  "papayawhip",
  "peachpuff",
  "peru",
  "pink",
  "plum",
  "powderblue",
  "purple",
  "rebeccapurple",
  "red",
  "rosybrown",
  "royalblue",
  "saddlebrown",
  "salmon",
  "sandybrown",
  "seagreen",
  "seashell",
  "sienna",
  "silver",
  "skyblue",
  "slateblue",
  "slategray",
  "slategrey",
  "snow",
  "springgreen",
  "steelblue",
  "tan",
  "teal",
  "thistle",
  "tomato",
  "turquoise",
  "violet",
  "wheat",
  "white",
  "whitesmoke",
  "yellow",
  "yellowgreen",
]);

const BORDER_WIDTH_OR_SHORTHAND_PROP_RE =
  /^border(?:-(?:top|right|bottom|left|inline|inline-start|inline-end|block|block-start|block-end))?(?:-width)?$/;

function stripCommentsAndStrings(css) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
}

function stripBalancedAtBlocks(css, headerPattern) {
  let out = "";
  let idx = 0;
  while (idx < css.length) {
    headerPattern.lastIndex = idx;
    const match = headerPattern.exec(css);
    if (!match) {
      out += css.slice(idx);
      break;
    }
    out += css.slice(idx, match.index);
    const braceStart = css.indexOf("{", match.index + match[0].length - 1);
    if (braceStart === -1) {
      out += css.slice(match.index);
      break;
    }
    let depth = 1;
    let cursor = braceStart + 1;
    while (cursor < css.length && depth > 0) {
      if (css[cursor] === "{") depth += 1;
      else if (css[cursor] === "}") depth -= 1;
      cursor += 1;
    }
    idx = cursor;
  }
  return out;
}

/**
 * Splits a CSS block body into top-level `;`-terminated declarations and nested `{ ... }` blocks
 * so parent declarations inside a rule that also uses CSS nesting are never skipped.
 */
function splitDeclarationsAndChildBlocks(body) {
  const ownDeclarations = [];
  const childBlocks = [];
  let cursor = 0;
  let segmentStart = 0;
  let parenDepth = 0;

  while (cursor < body.length) {
    const ch = body[cursor];
    if (ch === "(") {
      parenDepth += 1;
      cursor += 1;
      continue;
    }
    if (ch === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      cursor += 1;
      continue;
    }
    if (parenDepth === 0 && ch === ";") {
      const decl = body.slice(segmentStart, cursor).trim();
      if (decl && !decl.startsWith("@")) {
        ownDeclarations.push(decl);
      }
      cursor += 1;
      segmentStart = cursor;
      continue;
    }
    if (parenDepth === 0 && ch === "{") {
      const selector = body.slice(segmentStart, cursor).trim();
      let braceDepth = 1;
      let scan = cursor + 1;
      while (scan < body.length && braceDepth > 0) {
        if (body[scan] === "{") braceDepth += 1;
        else if (body[scan] === "}") braceDepth -= 1;
        scan += 1;
      }
      const inner = body.slice(cursor + 1, scan - 1);
      childBlocks.push({ selector, inner });
      cursor = scan;
      segmentStart = cursor;
      continue;
    }
    cursor += 1;
  }

  const trailing = body.slice(segmentStart).trim();
  if (trailing && !trailing.startsWith("@")) {
    ownDeclarations.push(trailing);
  }

  return { ownDeclarations, childBlocks };
}

function resolveNestedSelector(parentSelector, childSelector) {
  if (!parentSelector) return childSelector;
  if (childSelector.includes("&")) {
    return childSelector.replaceAll("&", parentSelector);
  }
  return `${parentSelector} ${childSelector}`;
}

function extractRules(css, activeAtRules = [], parentSelector = "") {
  const rules = [];
  const { ownDeclarations, childBlocks } = splitDeclarationsAndChildBlocks(css);

  if (parentSelector && ownDeclarations.length > 0) {
    rules.push({
      selector: parentSelector,
      declarations: ownDeclarations,
      atRules: activeAtRules,
    });
  }

  for (const block of childBlocks) {
    if (block.selector.startsWith("@")) {
      rules.push(
        ...extractRules(
          block.inner,
          [...activeAtRules, block.selector],
          parentSelector,
        ),
      );
    } else {
      const resolvedSelector = resolveNestedSelector(
        parentSelector,
        block.selector,
      );
      rules.push(...extractRules(block.inner, activeAtRules, resolvedSelector));
    }
  }

  return rules;
}

export function lintConsumingStylesheet(fileName, sourceText) {
  const findings = [];
  const cleaned = stripCommentsAndStrings(sourceText);
  // Strip `@media (forced-colors: active)` blocks where system colors and 1px border restorations are required.
  const withoutForcedColors = stripBalancedAtBlocks(
    cleaned,
    /@media\s*\(\s*forced-colors\s*:\s*active\s*\)\s*\{/gi,
  );

  const rules = extractRules(withoutForcedColors);

  for (const rule of rules) {
    const inHoverMedia = rule.atRules.some((at) =>
      /\(\s*(?:any-)?hover(?:\s*:\s*hover)?\s*\)/i.test(at),
    );

    let hasElevationShadow = false;
    let hasNonZeroBorder = false;
    let hasSuperellipse = false;
    let hasFullOrCircleRadius = false;

    for (const decl of rule.declarations) {
      const colonIdx = decl.indexOf(":");
      if (colonIdx <= 0) continue;
      const prop = decl.slice(0, colonIdx).trim().toLowerCase();
      const val = decl.slice(colonIdx + 1).trim();

      if (FORBIDDEN_HEX_RE.test(val) || FORBIDDEN_COLOR_FUNC_RE.test(val)) {
        findings.push({
          fileName,
          code: "LITERAL_COLOR",
          message: `${fileName} (${rule.selector}): literal color in "${prop}: ${val}" (use semantic --aui-* tokens)`,
        });
      } else {
        const withoutFuncs = val
          .toLowerCase()
          .replace(/[a-z0-9_-]+\s*\(/g, "(");
        for (const word of withoutFuncs.split(/[^a-z0-9_-]+/)) {
          if (word && FORBIDDEN_NAMED_COLORS.has(word)) {
            findings.push({
              fileName,
              code: "NAMED_COLOR",
              message: `${fileName} (${rule.selector}): named color "${word}" in "${prop}: ${val}" (use semantic --aui-* tokens)`,
            });
          }
        }
      }

      if (
        prop === "border-radius" ||
        (prop.startsWith("border-top-") && prop.endsWith("-radius")) ||
        (prop.startsWith("border-bottom-") && prop.endsWith("-radius")) ||
        (prop.startsWith("border-start-") && prop.endsWith("-radius")) ||
        (prop.startsWith("border-end-") && prop.endsWith("-radius"))
      ) {
        const tokens = val
          .replace(/calc\([^)]*\)/gi, "")
          .replace(/var\(--aui-radius-[a-z0-9-]+\)/gi, "")
          .trim();
        const remainingParts = tokens.split(/[\s/]+/).filter(Boolean);
        for (const part of remainingParts) {
          if (
            part !== "0" &&
            part !== "0px" &&
            part !== "inherit" &&
            part !== "50%"
          ) {
            findings.push({
              fileName,
              code: "OFF_SCALE_RADIUS",
              message: `${fileName} (${rule.selector}): off-scale radius "${val}" (use var(--aui-radius-*))`,
            });
            break;
          }
        }
        if (val.includes("--aui-radius-full") || val.includes("50%")) {
          hasFullOrCircleRadius = true;
        }
      }

      if (prop === "corner-shape" && /superellipse/i.test(val)) {
        hasSuperellipse = true;
      }

      if (prop === "box-shadow" && val.includes("--aui-elevation-")) {
        hasElevationShadow = true;
      }

      if (
        BORDER_WIDTH_OR_SHORTHAND_PROP_RE.test(prop) &&
        !/^(?:0|0px|none)\b/i.test(val)
      ) {
        hasNonZeroBorder = true;
      }

      if (
        !inHoverMedia &&
        /:hover\b/.test(rule.selector) &&
        (prop === "background" || prop === "background-color")
      ) {
        findings.push({
          fileName,
          code: "UNSCOPED_HOVER",
          message: `${fileName} (${rule.selector}): pointer hover background must be gated inside @media (hover: hover)`,
        });
      }
    }

    if (hasElevationShadow && hasNonZeroBorder) {
      findings.push({
        fileName,
        code: "BORDER_WITH_ELEVATION",
        message: `${fileName} (${rule.selector}): elevated surfaces (--aui-elevation-*) already carry a 0.5px stroke in box-shadow and must set border: 0`,
      });
    }

    if (hasSuperellipse && hasFullOrCircleRadius) {
      findings.push({
        fileName,
        code: "SUPERELLIPSE_ON_CIRCLE",
        message: `${fileName} (${rule.selector}): corner-shape: superellipse(...) must not be paired with --aui-radius-full or 50%`,
      });
    }
  }

  return findings;
}
