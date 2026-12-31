import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, posix, relative, resolve } from "node:path";
import esbuild from "esbuild";
import * as ts from "typescript/unstable/ast";
import { API, NodeBuilderFlags } from "typescript/unstable/sync";

const root = process.cwd();
const require = createRequire(import.meta.url);
const rootPkg = JSON.parse(
  await readFile(resolve(root, "package.json"), "utf8"),
);
const version = rootPkg.version;

const JITLESS_BANNER =
  "globalThis.__zod_globalConfig ??= {}; globalThis.__zod_globalConfig.jitless = true;";

const registrySrcRoot = resolve(root, "packages/cli/registry/targets/web-dom");
const cliDistRoot = resolve(root, "packages/cli/dist");
const distRegistryTopRoot = resolve(cliDistRoot, "registry");
const distRegistryRoot = resolve(distRegistryTopRoot, "targets", "web-dom");
const distVendorRoot = resolve(cliDistRoot, "vendor");

await rm(distRegistryTopRoot, { recursive: true, force: true });
await rm(distVendorRoot, { recursive: true, force: true });
await mkdir(resolve(distRegistryRoot, "ts"), { recursive: true });
await mkdir(resolve(distRegistryRoot, "js"), { recursive: true });
await mkdir(resolve(distRegistryRoot, "styles"), { recursive: true });
await mkdir(distVendorRoot, { recursive: true });

const STYLES_ORDER = [
  "tokens.css",
  "base.css",
  "controls.css",
  "overlays.css",
  "navigation.css",
  "dialog.css",
  "drawer.css",
  "hover-preview.css",
  "relationship-graph.css",
  "search-panel.css",
  "search-dialog.css",
  "shortcut-settings.css",
  "markdown.css",
  "tool-blocks.css",
  "composer.css",
  "interactions.css",
  "session.css",
  "segmented-control.css",
  "trajectory.css",
  "workbench.css",
  "companion-dock.css",
  "file-tree.css",
  "file-viewer.css",
];

const RECIPES = {
  "color-scheme-bootstrap": {
    name: "color-scheme-bootstrap",
    uiFile: "color-scheme-bootstrap",
    classicScript: true,
    recipeDeps: [],
    styleDeps: ["tokens.css", "base.css"],
    packageDeps: [],
  },
  icons: {
    name: "icons",
    uiFile: "icons",
    derivedFrom: ["deepseek-harness"],
    recipeDeps: [],
    styleDeps: ["tokens.css", "base.css", "controls.css"],
    packageDeps: [],
  },
  "state-dot": {
    name: "state-dot",
    uiFile: "state-dot",
    recipeDeps: [],
    styleDeps: ["tokens.css", "base.css", "tool-blocks.css"],
    packageDeps: [],
  },
  "text-shimmer": {
    name: "text-shimmer",
    uiFile: "text-shimmer",
    recipeDeps: [],
    styleDeps: ["tokens.css", "base.css", "session.css"],
    packageDeps: [],
  },
  "disclosure-row": {
    name: "disclosure-row",
    uiFile: "disclosure-row",
    recipeDeps: ["icons"],
    styleDeps: ["tokens.css", "base.css", "session.css"],
    packageDeps: [],
  },
  "segmented-control": {
    name: "segmented-control",
    uiFile: "segmented-control",
    recipeDeps: [],
    styleDeps: ["tokens.css", "base.css", "segmented-control.css"],
    packageDeps: ["core"],
  },
  button: {
    name: "button",
    uiFile: "button",
    recipeDeps: [],
    styleDeps: ["tokens.css", "base.css", "controls.css"],
    packageDeps: ["core"],
  },
  badge: {
    name: "badge",
    uiFile: "badge",
    recipeDeps: [],
    styleDeps: ["tokens.css", "base.css", "controls.css"],
    packageDeps: [],
  },
  banner: {
    name: "banner",
    uiFile: "banner",
    recipeDeps: [],
    styleDeps: ["tokens.css", "base.css", "controls.css"],
    packageDeps: ["core"],
  },
  disclosure: {
    name: "disclosure",
    uiFile: "disclosure",
    recipeDeps: [],
    styleDeps: ["tokens.css", "base.css", "controls.css"],
    packageDeps: ["core"],
  },
  dialog: {
    name: "dialog",
    uiFile: "dialog",
    recipeDeps: [],
    styleDeps: ["tokens.css", "base.css", "controls.css", "dialog.css"],
    packageDeps: ["core"],
  },
  popover: {
    name: "popover",
    uiFile: "popover",
    recipeDeps: [],
    styleDeps: ["tokens.css", "base.css", "overlays.css"],
    packageDeps: ["core"],
  },
  menu: {
    name: "menu",
    uiFile: "menu",
    recipeDeps: ["icons"],
    styleDeps: ["tokens.css", "base.css", "controls.css", "overlays.css"],
    packageDeps: ["core"],
  },
  drawer: {
    name: "drawer",
    uiFile: "drawer",
    recipeDeps: [],
    styleDeps: ["tokens.css", "base.css", "controls.css", "drawer.css"],
    packageDeps: ["core"],
  },
  tabs: {
    name: "tabs",
    uiFile: "tabs",
    recipeDeps: [],
    styleDeps: ["tokens.css", "base.css", "navigation.css"],
    packageDeps: ["core"],
  },
  "choice-grid": {
    name: "choice-grid",
    uiFile: "choice-grid",
    recipeDeps: [],
    styleDeps: ["tokens.css", "base.css", "controls.css", "navigation.css"],
    packageDeps: ["core"],
  },
  "stream-scroller": {
    name: "stream-scroller",
    uiFile: "stream-scroller",
    recipeDeps: ["icons"],
    styleDeps: ["tokens.css", "base.css", "controls.css"],
    packageDeps: ["core"],
  },
  outline: {
    name: "outline",
    uiFile: "outline",
    derivedFrom: ["jekyll-obsidian"],
    recipeDeps: [],
    styleDeps: ["tokens.css", "base.css"],
    packageDeps: ["core", "wikilink"],
  },
  backlinks: {
    name: "backlinks",
    uiFile: "backlinks",
    derivedFrom: ["jekyll-obsidian"],
    recipeDeps: [],
    styleDeps: ["tokens.css", "base.css", "navigation.css"],
    packageDeps: ["core", "wikilink"],
  },
  "hover-preview": {
    name: "hover-preview",
    uiFile: "hover-preview",
    derivedFrom: ["jekyll-obsidian"],
    recipeDeps: [],
    styleDeps: ["tokens.css", "base.css", "hover-preview.css"],
    packageDeps: ["core", "wikilink"],
  },
  "relationship-graph": {
    name: "relationship-graph",
    uiFile: "relationship-graph",
    derivedFrom: ["jekyll-obsidian"],
    recipeDeps: [],
    styleDeps: ["tokens.css", "base.css", "relationship-graph.css"],
    packageDeps: ["core", "wikilink"],
  },
  "search-panel": {
    name: "search-panel",
    uiFile: "search-panel",
    recipeDeps: ["icons"],
    styleDeps: ["tokens.css", "base.css", "search-panel.css"],
    packageDeps: ["core"],
  },
  "search-dialog": {
    name: "search-dialog",
    uiFile: "search-dialog",
    derivedFrom: ["jekyll-obsidian"],
    recipeDeps: [],
    styleDeps: ["tokens.css", "base.css", "search-dialog.css"],
    packageDeps: ["core"],
  },
  "shortcut-settings": {
    name: "shortcut-settings",
    uiFile: "shortcut-settings",
    derivedFrom: ["deepseek-harness"],
    recipeDeps: ["icons"],
    styleDeps: ["tokens.css", "base.css", "shortcut-settings.css"],
    packageDeps: ["core"],
  },
  "code-block": {
    name: "code-block",
    uiFile: "code-block",
    recipeDeps: ["button", "icons"],
    styleDeps: ["tokens.css", "base.css", "controls.css", "markdown.css"],
    packageDeps: ["core", "session"],
  },
  "tool-blocks": {
    name: "tool-blocks",
    uiFile: "tool-blocks",
    recipeDeps: ["button"],
    styleDeps: ["tokens.css", "base.css", "controls.css", "tool-blocks.css"],
    packageDeps: ["core", "session"],
  },
  "tool-card": {
    name: "tool-card",
    uiFile: "tool-card",
    recipeDeps: ["icons", "state-dot", "tool-blocks"],
    styleDeps: ["tokens.css", "base.css", "controls.css", "tool-blocks.css"],
    packageDeps: ["core", "session"],
  },
  "interaction-outcome": {
    name: "interaction-outcome",
    uiFile: "interaction-outcome",
    recipeDeps: [],
    styleDeps: [],
    packageDeps: ["session"],
  },
  "interaction-card": {
    name: "interaction-card",
    uiFile: "interaction-card",
    recipeDeps: ["code-block", "interaction-outcome"],
    styleDeps: [
      "tokens.css",
      "base.css",
      "controls.css",
      "markdown.css",
      "interactions.css",
      "session.css",
    ],
    packageDeps: ["core", "session"],
  },
  composer: {
    name: "composer",
    uiFile: "composer",
    recipeDeps: ["icons"],
    styleDeps: [
      "overlays.css",
      "tokens.css",
      "base.css",
      "controls.css",
      "session.css",
      "composer.css",
    ],
    packageDeps: ["core", "session"],
  },
  "turn-navigator": {
    name: "turn-navigator",
    uiFile: "turn-navigator",
    recipeDeps: [],
    styleDeps: ["tokens.css", "base.css", "session.css"],
    packageDeps: ["core", "session"],
  },
  "trajectory-view": {
    name: "trajectory-view",
    uiFile: "trajectory-view",
    recipeDeps: ["segmented-control", "state-dot", "interaction-outcome"],
    styleDeps: [
      "tokens.css",
      "base.css",
      "controls.css",
      "tool-blocks.css",
      "composer.css",
      "session.css",
      "trajectory.css",
    ],
    packageDeps: ["core", "session"],
  },
  "session-card": {
    name: "session-card",
    uiFile: "session-card",
    recipeDeps: [
      "code-block",
      "tool-card",
      "interaction-card",
      "state-dot",
      "text-shimmer",
    ],
    styleDeps: [
      "tokens.css",
      "base.css",
      "controls.css",
      "markdown.css",
      "tool-blocks.css",
      "interactions.css",
      "session.css",
    ],
    packageDeps: ["core", "session"],
  },
  "model-picker": {
    name: "model-picker",
    uiFile: "model-picker",
    recipeDeps: ["icons"],
    styleDeps: [
      "tokens.css",
      "base.css",
      "controls.css",
      "overlays.css",
      "composer.css",
    ],
    packageDeps: ["core", "session"],
  },
  "session-organizer": {
    name: "session-organizer",
    uiFile: "session-organizer",
    derivedFrom: ["psycheval", "deepseek-harness"],
    recipeDeps: [
      "button",
      "icons",
      "state-dot",
      "menu",
      "dialog",
      "file-tree-controller",
    ],
    styleDeps: [
      "tokens.css",
      "base.css",
      "controls.css",
      "overlays.css",
      "dialog.css",
      "session.css",
      "workbench.css",
    ],
    packageDeps: ["core", "session"],
  },
  "workspace-picker": {
    name: "workspace-picker",
    uiFile: "workspace-picker",
    derivedFrom: ["deepseek-harness"],
    recipeDeps: ["icons"],
    styleDeps: [
      "tokens.css",
      "base.css",
      "controls.css",
      "overlays.css",
      "composer.css",
      "workbench.css",
    ],
    packageDeps: ["core"],
  },
  "directory-picker": {
    name: "directory-picker",
    uiFile: "directory-picker",
    derivedFrom: ["deepseek-harness"],
    recipeDeps: ["icons", "dialog"],
    styleDeps: [
      "tokens.css",
      "base.css",
      "controls.css",
      "overlays.css",
      "dialog.css",
      "composer.css",
      "session.css",
      "workbench.css",
    ],
    packageDeps: ["core"],
  },
  "settings-dialog": {
    name: "settings-dialog",
    uiFile: "settings-dialog",
    derivedFrom: ["deepseek-harness"],
    recipeDeps: ["icons", "dialog", "choice-grid", "model-picker"],
    styleDeps: [
      "tokens.css",
      "base.css",
      "controls.css",
      "overlays.css",
      "navigation.css",
      "dialog.css",
      "composer.css",
      "session.css",
      "workbench.css",
    ],
    packageDeps: ["core", "session"],
  },
  "workbench-shell": {
    name: "workbench-shell",
    uiFile: "workbench-shell",
    derivedFrom: ["deepseek-harness"],
    recipeDeps: [],
    styleDeps: ["tokens.css", "base.css", "controls.css", "workbench.css"],
    packageDeps: ["core"],
  },
  "companion-dock": {
    name: "companion-dock",
    uiFile: "companion-dock",
    derivedFrom: ["deepseek-harness"],
    recipeDeps: ["icons", "menu"],
    styleDeps: [
      "tokens.css",
      "base.css",
      "controls.css",
      "overlays.css",
      "companion-dock.css",
    ],
    packageDeps: ["core"],
  },
  "file-tree-controller": {
    name: "file-tree-controller",
    uiFile: "file-tree-controller",
    derivedFrom: ["deepseek-harness"],
    recipeDeps: [],
    styleDeps: [],
    packageDeps: [],
  },
  "file-tree": {
    name: "file-tree",
    uiFile: "file-tree",
    derivedFrom: ["deepseek-harness"],
    recipeDeps: [
      "button",
      "dialog",
      "icons",
      "menu",
      "popover",
      "file-tree-controller",
    ],
    styleDeps: [
      "tokens.css",
      "base.css",
      "controls.css",
      "dialog.css",
      "overlays.css",
      "file-tree.css",
    ],
    packageDeps: ["core"],
  },
  "file-viewer": {
    name: "file-viewer",
    uiFile: "file-viewer",
    derivedFrom: ["deepseek-harness"],
    recipeDeps: ["button", "code-block", "dialog", "icons", "menu"],
    styleDeps: [
      "tokens.css",
      "base.css",
      "controls.css",
      "dialog.css",
      "overlays.css",
      "markdown.css",
      "file-viewer.css",
    ],
    packageDeps: ["core", "session"],
  },
  "chat-activity": {
    name: "chat-activity",
    uiFile: "chat-activity",
    recipeDeps: ["icons"],
    styleDeps: [],
    packageDeps: ["session"],
  },
  "chat-panel": {
    name: "chat-panel",
    uiFile: "chat-panel",
    recipeDeps: [
      "button",
      "icons",
      "chat-activity",
      "model-picker",
      "code-block",
      "tool-card",
      "interaction-card",
      "composer",
      "state-dot",
      "stream-scroller",
      "text-shimmer",
      "turn-navigator",
    ],
    styleDeps: [
      "tokens.css",
      "base.css",
      "controls.css",
      "markdown.css",
      "tool-blocks.css",
      "interactions.css",
      "session.css",
      "composer.css",
    ],
    packageDeps: ["core", "session"],
  },
  "session-panel": {
    name: "session-panel",
    uiFile: "session-panel",
    recipeDeps: ["chat-panel", "segmented-control", "trajectory-view"],
    styleDeps: [],
    packageDeps: ["core", "session"],
  },
};

// 1. Copy canonical CSS files
for (const styleName of STYLES_ORDER) {
  await copyFile(
    resolve(registrySrcRoot, "styles", styleName),
    resolve(distRegistryRoot, "styles", styleName),
  );
}

// 2. Copy canonical TS recipes & build TS program for AST -> JSDoc compilation
for (const rec of Object.values(RECIPES)) {
  const srcPath = resolve(registrySrcRoot, "ui", `${rec.uiFile}.ts`);
  await copyFile(srcPath, resolve(distRegistryRoot, "ts", `${rec.uiFile}.ts`));
}

const tempConfigDir = resolve(root, ".local/cli-build-check");
await mkdir(tempConfigDir, { recursive: true });
const tsRecipeConfigPath = resolve(tempConfigDir, "tsconfig.registry-ts.json");
const jsRecipeConfigPath = resolve(tempConfigDir, "tsconfig.registry-js.json");

const sharedPaths = {
  "@pretty-aui/core": ["../../packages/core/dist/index.d.ts"],
  "@pretty-aui/core/*": ["../../packages/core/dist/*.d.ts"],
  "@pretty-aui/wikilink": ["../../packages/wikilink/dist/index.d.ts"],
  "@pretty-aui/wikilink/*": ["../../packages/wikilink/dist/*.d.ts"],
  "@pretty-aui/session": ["../../packages/session/dist/index.d.ts"],
  "@pretty-aui/session/*": ["../../packages/session/dist/*.d.ts"],
  "@pretty-aui/acp": ["../../packages/acp/dist/index.d.ts"],
  "@pretty-aui/acp/*": ["../../packages/acp/dist/*.d.ts"],
};

await writeFile(
  tsRecipeConfigPath,
  JSON.stringify(
    {
      extends: "../../tsconfig.base.json",
      compilerOptions: {
        noEmit: true,
        paths: sharedPaths,
      },
      include: ["../../packages/cli/registry/targets/web-dom/ui/**/*.ts"],
    },
    null,
    2,
  ),
  "utf8",
);

const tscBin = resolve(root, "node_modules/typescript/bin/tsc");

const tsApi = new API({ cwd: root });
let checker;
let tsProject;
try {
  const snapshot = tsApi.updateSnapshot({ openProject: tsRecipeConfigPath });
  tsProject =
    snapshot.getProject(tsRecipeConfigPath) ?? snapshot.getProjects()[0];
  assert(
    tsProject,
    "Failed to open TypeScript 7 project for canonical recipes",
  );
  checker = tsProject.checker;

  function resolveTypeString(node, sf) {
    const t = checker.getTypeAtLocation(node);
    if (!t) return "unknown";
    return sanitizeJsdocType(
      checker.typeToString(t, sf, NodeBuilderFlags.NoTruncation),
    );
  }

  function sanitizeJsdocType(typeText) {
    return typeText
      .replace(/\*\//g, "*\\/")
      .replace(/\r?\n\s*/g, " ")
      .trim();
  }

  function getIndent(text, pos) {
    let lineStart = pos;
    while (lineStart > 0 && text[lineStart - 1] !== "\n") {
      lineStart -= 1;
    }
    let i = lineStart;
    while (i < pos && (text[i] === " " || text[i] === "\t")) {
      i += 1;
    }
    return { lineStart, indent: text.slice(lineStart, i) };
  }

  function transformSourceFileToJsdoc(sf) {
    const src = sf.getFullText();
    const importedTypeTypedefs = [];
    /** @type {{ start: number, end: number, text: string }[]} */
    const edits = [];

    const replaceSpan = (start, end, text) => {
      edits.push({ start, end, text });
    };

    const formatInterfaceToTypedef = (node) => {
      const name = node.name.text;
      const tpl =
        node.typeParameters && node.typeParameters.length > 0
          ? node.typeParameters
              .map((tp) => {
                const constraint = tp.constraint
                  ? `{${sanitizeJsdocType(tp.constraint.getText(sf))}} `
                  : "";
                return ` * @template ${constraint}${tp.name.text}`;
              })
              .join("\n") + "\n"
          : "";

      const heritageTypes = [];
      for (const hc of node.heritageClauses ?? []) {
        for (const t of hc.types) {
          heritageTypes.push(sanitizeJsdocType(t.getText(sf)));
        }
      }
      const membersText = node.members
        .map((m) => sanitizeJsdocType(m.getText(sf)))
        .join(" ");
      const fullType =
        heritageTypes.length > 0
          ? membersText
            ? `${heritageTypes.join(" & ")} & { ${membersText} }`
            : heritageTypes.join(" & ")
          : membersText
            ? `{ ${membersText} }`
            : "Record<string, never>";
      return `/**\n${tpl} * @typedef {${fullType}} ${name}\n */`;
    };

    const formatTypeAliasToTypedef = (node) => {
      const name = node.name.text;
      const tpl =
        node.typeParameters && node.typeParameters.length > 0
          ? node.typeParameters
              .map((tp) => {
                const constraint = tp.constraint
                  ? `{${sanitizeJsdocType(tp.constraint.getText(sf))}} `
                  : "";
                return ` * @template ${constraint}${tp.name.text}`;
              })
              .join("\n") + "\n"
          : "";
      const rhs = sanitizeJsdocType(node.type.getText(sf));
      return `/**\n${tpl} * @typedef {${rhs}} ${name}\n */`;
    };

    const buildFunctionJsdoc = (fnNode, indent) => {
      const lines = [];
      if (fnNode.typeParameters && fnNode.typeParameters.length > 0) {
        for (const tp of fnNode.typeParameters) {
          const constraint = tp.constraint
            ? `{${sanitizeJsdocType(tp.constraint.getText(sf))}} `
            : "";
          lines.push(`${indent} * @template ${constraint}${tp.name.text}`);
        }
      }
      fnNode.parameters.forEach((p, idx) => {
        const pType = p.type
          ? sanitizeJsdocType(p.type.getText(sf))
          : resolveTypeString(p, sf);
        const rawName = ts.isIdentifier(p.name) ? p.name.text : `param${idx}`;
        const isOpt = Boolean(p.questionToken || p.initializer);
        const paramLabel = p.dotDotDotToken
          ? `...${rawName}`
          : isOpt
            ? `[${rawName}]`
            : rawName;
        const typeAnnotation = p.dotDotDotToken ? `...(${pType})` : pType;
        lines.push(`${indent} * @param {${typeAnnotation}} ${paramLabel}`);
      });
      if (fnNode.type) {
        lines.push(
          `${indent} * @returns {${sanitizeJsdocType(fnNode.type.getText(sf))}}`,
        );
      }
      if (lines.length === 0) return "";
      return `${indent}/**\n${lines.join("\n")}\n${indent} */\n`;
    };

    const stripAngleBracketList = (list) => {
      const openAngle = src.lastIndexOf("<", list.pos);
      const closeAngle = src.indexOf(">", list.end);
      if (openAngle !== -1 && closeAngle !== -1) {
        replaceSpan(openAngle, closeAngle + 1, "");
      }
    };

    const stripFunctionSignatureTypes = (fnNode) => {
      if (fnNode.typeParameters) {
        stripAngleBracketList(fnNode.typeParameters);
      }
      for (const p of fnNode.parameters) {
        if (p.questionToken && p.type) {
          replaceSpan(p.questionToken.getStart(sf), p.type.end, "");
        } else if (p.questionToken) {
          replaceSpan(p.questionToken.getStart(sf), p.questionToken.end, "");
        } else if (p.type) {
          replaceSpan(p.name.end, p.type.end, "");
        }
      }
      if (fnNode.type) {
        const closeParen = src.lastIndexOf(")", fnNode.type.pos);
        if (closeParen !== -1) {
          replaceSpan(closeParen + 1, fnNode.type.end, "");
        }
      }
    };

    const visitExpr = (node) => {
      if (ts.isInterfaceDeclaration(node)) {
        replaceSpan(
          node.getStart(sf),
          node.end,
          formatInterfaceToTypedef(node),
        );
        return;
      }
      if (ts.isTypeAliasDeclaration(node)) {
        replaceSpan(
          node.getStart(sf),
          node.end,
          formatTypeAliasToTypedef(node),
        );
        return;
      }

      if (ts.isFunctionDeclaration(node)) {
        const { lineStart, indent } = getIndent(src, node.getStart(sf));
        const jsdoc = buildFunctionJsdoc(node, indent);
        if (jsdoc) {
          replaceSpan(lineStart, lineStart, jsdoc);
        }
        stripFunctionSignatureTypes(node);
        if (node.body) node.body.forEachChild(visitExpr);
        return;
      }

      if (ts.isVariableStatement(node)) {
        const decls = node.declarationList.declarations;
        if (decls.length === 1) {
          const d = decls[0];
          const { lineStart, indent } = getIndent(src, node.getStart(sf));
          if (d.type) {
            const tStr = sanitizeJsdocType(d.type.getText(sf));
            replaceSpan(
              lineStart,
              lineStart,
              `${indent}/** @type {${tStr}} */\n`,
            );
            replaceSpan(d.name.end, d.type.end, "");
            if (d.initializer) visitExpr(d.initializer);
            return;
          }
          if (
            d.initializer &&
            ts.isNewExpression(d.initializer) &&
            d.initializer.typeArguments &&
            d.initializer.typeArguments.length > 0
          ) {
            const resolved = resolveTypeString(d, sf);
            replaceSpan(
              lineStart,
              lineStart,
              `${indent}/** @type {${resolved}} */\n`,
            );
            stripAngleBracketList(d.initializer.typeArguments);
            for (const arg of d.initializer.arguments ?? []) visitExpr(arg);
            return;
          }
          if (
            d.initializer &&
            ts.isArrowFunction(d.initializer) &&
            (d.initializer.typeParameters ||
              d.initializer.type ||
              d.initializer.parameters.some((p) => p.type || p.questionToken))
          ) {
            const jsdoc = buildFunctionJsdoc(d.initializer, indent);
            if (jsdoc) replaceSpan(lineStart, lineStart, jsdoc);
            stripFunctionSignatureTypes(d.initializer);
            if (ts.isBlock(d.initializer.body)) {
              d.initializer.body.forEachChild(visitExpr);
            } else {
              visitExpr(d.initializer.body);
            }
            return;
          }
        }
      }

      if (
        (ts.isArrowFunction(node) ||
          ts.isFunctionExpression(node) ||
          ts.isMethodDeclaration(node)) &&
        (node.typeParameters ||
          node.type ||
          node.parameters.some((p) => p.type || p.questionToken))
      ) {
        if (ts.isMethodDeclaration(node)) {
          const { lineStart, indent } = getIndent(src, node.getStart(sf));
          const jsdoc = buildFunctionJsdoc(node, indent);
          if (jsdoc) replaceSpan(lineStart, lineStart, jsdoc);
          stripFunctionSignatureTypes(node);
        } else {
          if (node.typeParameters) {
            stripAngleBracketList(node.typeParameters);
          }
          for (const p of node.parameters) {
            if (p.type) {
              const pType = sanitizeJsdocType(p.type.getText(sf));
              const pNameText = p.name.getText(sf);
              // Inline parameter JSDoc requires parenthesized param list: `(/** @type {T} */ x) =>`
              const hasParens = src[node.parameters.pos - 1] === "(";
              if (hasParens) {
                replaceSpan(
                  p.getStart(sf),
                  p.type.end,
                  `/** @type {${pType}} */ ${pNameText}`,
                );
              } else {
                replaceSpan(p.name.end, p.type.end, "");
              }
            } else if (p.questionToken) {
              replaceSpan(
                p.questionToken.getStart(sf),
                p.questionToken.end,
                "",
              );
            }
          }
          if (node.type) {
            const closeParen = src.lastIndexOf(")", node.type.pos);
            if (closeParen !== -1)
              replaceSpan(closeParen + 1, node.type.end, "");
          }
        }
        if (node.body) {
          if (ts.isBlock(node.body)) node.body.forEachChild(visitExpr);
          else visitExpr(node.body);
        }
        return;
      }

      if (
        ts.isCallExpression(node) &&
        node.typeArguments &&
        node.typeArguments.length > 0
      ) {
        const retType = resolveTypeString(node, sf);
        replaceSpan(
          node.getStart(sf),
          node.getStart(sf),
          `/** @type {${retType}} */ (`,
        );
        stripAngleBracketList(node.typeArguments);
        replaceSpan(node.end, node.end, ")");
        visitExpr(node.expression);
        for (const arg of node.arguments) visitExpr(arg);
        return;
      }

      if (
        ts.isNewExpression(node) &&
        node.typeArguments &&
        node.typeArguments.length > 0
      ) {
        const retType = resolveTypeString(node, sf);
        replaceSpan(
          node.getStart(sf),
          node.getStart(sf),
          `/** @type {${retType}} */ (`,
        );
        stripAngleBracketList(node.typeArguments);
        replaceSpan(node.end, node.end, ")");
        visitExpr(node.expression);
        for (const arg of node.arguments ?? []) visitExpr(arg);
        return;
      }

      if (ts.isAsExpression(node)) {
        const tText = node.type.getText(sf).trim();
        if (tText === "const") {
          replaceSpan(node.expression.end, node.end, "");
          visitExpr(node.expression);
        } else {
          const castType = sanitizeJsdocType(tText);
          replaceSpan(
            node.getStart(sf),
            node.getStart(sf),
            `/** @type {${castType}} */ (`,
          );
          replaceSpan(node.expression.end, node.end, ")");
          visitExpr(node.expression);
        }
        return;
      }

      if (ts.isNonNullExpression(node)) {
        const nonNullType = resolveTypeString(node, sf);
        replaceSpan(
          node.getStart(sf),
          node.getStart(sf),
          `/** @type {${nonNullType}} */ (`,
        );
        replaceSpan(node.expression.end, node.end, ")");
        visitExpr(node.expression);
        return;
      }

      node.forEachChild(visitExpr);
    };

    for (const stmt of sf.statements) {
      if (ts.isImportDeclaration(stmt)) {
        const modSpec = ts.isStringLiteral(stmt.moduleSpecifier)
          ? stmt.moduleSpecifier.text
          : "";
        const clause = stmt.importClause;
        if (!clause) continue;

        if (clause.isTypeOnly) {
          if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
            for (const el of clause.namedBindings.elements) {
              const orig = el.propertyName
                ? el.propertyName.text
                : el.name.text;
              const local = el.name.text;
              importedTypeTypedefs.push(
                ` * @typedef {import("${modSpec}").${orig}} ${local}`,
              );
            }
          }
          replaceSpan(stmt.getFullStart(), stmt.end, "");
          continue;
        }

        if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          const valueSpecs = [];
          for (const el of clause.namedBindings.elements) {
            if (el.isTypeOnly) {
              const orig = el.propertyName
                ? el.propertyName.text
                : el.name.text;
              const local = el.name.text;
              importedTypeTypedefs.push(
                ` * @typedef {import("${modSpec}").${orig}} ${local}`,
              );
            } else {
              valueSpecs.push(el.getText(sf));
            }
          }
          if (valueSpecs.length === 0 && !clause.name) {
            replaceSpan(stmt.getFullStart(), stmt.end, "");
          } else if (
            valueSpecs.length !== clause.namedBindings.elements.length
          ) {
            const defaultPart = clause.name ? `${clause.name.text}, ` : "";
            replaceSpan(
              stmt.getStart(sf),
              stmt.end,
              `import ${defaultPart}{ ${valueSpecs.join(", ")} } from "${modSpec}";`,
            );
          }
        }
        continue;
      }

      if (ts.isExportDeclaration(stmt) && stmt.isTypeOnly) {
        replaceSpan(stmt.getFullStart(), stmt.end, "");
        continue;
      }

      visitExpr(stmt);
    }

    // Single-pass O(fileSize) forward assembly (preserving original insertion order for equal start offsets)
    const indexedEdits = edits.map((edit, idx) => ({ edit, idx }));
    indexedEdits.sort(
      (a, b) =>
        a.edit.start - b.edit.start || a.edit.end - b.edit.end || a.idx - b.idx,
    );
    const outChunks = [];
    let srcCursor = 0;
    for (const { edit } of indexedEdits) {
      if (edit.start > srcCursor) {
        outChunks.push(src.slice(srcCursor, edit.start));
      }
      if (edit.text) {
        outChunks.push(edit.text);
      }
      if (edit.end > srcCursor) {
        srcCursor = edit.end;
      }
    }
    if (srcCursor < src.length) {
      outChunks.push(src.slice(srcCursor));
    }
    const out = outChunks.join("");

    const headerParts = ["// @ts-check"];
    if (importedTypeTypedefs.length > 0) {
      headerParts.push(`/**\n${importedTypeTypedefs.join("\n")}\n */`);
    }
    return `${headerParts.join("\n")}\n${out.trimStart()}`;
  }

  for (const rec of Object.values(RECIPES)) {
    const srcPath = resolve(registrySrcRoot, "ui", `${rec.uiFile}.ts`);
    const outJsPath = resolve(distRegistryRoot, "js", `${rec.uiFile}.js`);
    if (rec.classicScript) {
      const raw = await readFile(srcPath, "utf8");
      const transformed = await esbuild.transform(raw, {
        loader: "ts",
        format: "esm",
        target: "es2023",
      });
      assert.doesNotMatch(
        transformed.code,
        /\b(?:import|export)\b/,
        "color-scheme-bootstrap.js must remain a classic blocking script without import/export",
      );
      await writeFile(outJsPath, transformed.code, "utf8");
    } else {
      const sf = tsProject.program.getSourceFile(srcPath);
      assert(sf, `Missing SourceFile for ${srcPath}`);
      const jsCode = transformSourceFileToJsdoc(sf);
      await writeFile(outJsPath, jsCode, "utf8");
    }
  }
} finally {
  tsApi.close();
}

// Self-verify all generated JSDoc .js recipes under BOTH `strict: true` and `strict: false` (`checkJs`)
const jsRecipeNonStrictConfigPath = resolve(
  tempConfigDir,
  "tsconfig.registry-js-nonstrict.json",
);
for (const [cfgPath, strictFlag] of [
  [jsRecipeConfigPath, true],
  [jsRecipeNonStrictConfigPath, false],
]) {
  await writeFile(
    cfgPath,
    JSON.stringify(
      {
        extends: "../../tsconfig.base.json",
        compilerOptions: {
          allowJs: true,
          checkJs: true,
          strict: strictFlag,
          exactOptionalPropertyTypes: false,
          skipLibCheck: !strictFlag,
          noEmit: true,
          paths: sharedPaths,
        },
        include: [
          "../../packages/cli/dist/registry/targets/web-dom/js/**/*.js",
        ],
        exclude: [
          "../../packages/cli/dist/registry/targets/web-dom/js/color-scheme-bootstrap.js",
        ],
      },
      null,
      2,
    ),
    "utf8",
  );
}
try {
  execFileSync(process.execPath, [tscBin, "-p", jsRecipeConfigPath], {
    stdio: "inherit",
  });
  execFileSync(process.execPath, [tscBin, "-p", jsRecipeNonStrictConfigPath], {
    stdio: "inherit",
  });
} finally {
  await rm(tempConfigDir, { recursive: true, force: true });
}

// 3. Prebuild bundler-free browser ESM vendor directory (`packages/cli/dist/vendor/`)
const VENDOR_ENTRIES = {
  "pretty-aui": {
    virtual: `
      import "../../packages/acp/dist/zod-csp-init.js";
      export * from "@pretty-aui/core";
      export * from "@pretty-aui/wikilink";
      export * from "@pretty-aui/session";
      export * from "@pretty-aui/acp";
    `,
    dtsContent: `export * from "./core.js";\nexport * from "./wikilink.js";\nexport * from "./session.js";\nexport * from "./acp.js";\n`,
    pkgGroup: "all",
  },
  core: {
    file: "packages/core/dist/index.js",
    dts: "packages/core/dist/index.d.ts",
    specifier: "@pretty-aui/core",
    pkgGroup: "core",
  },
  "core/dom": {
    file: "packages/core/dist/dom.js",
    dts: "packages/core/dist/dom.d.ts",
    specifier: "@pretty-aui/core/dom",
    pkgGroup: "core",
  },
  "core/layers": {
    file: "packages/core/dist/layers.js",
    dts: "packages/core/dist/layers.d.ts",
    specifier: "@pretty-aui/core/layers",
    pkgGroup: "core",
  },
  "core/position": {
    file: "packages/core/dist/position.js",
    dts: "packages/core/dist/position.d.ts",
    specifier: "@pretty-aui/core/position",
    pkgGroup: "core",
  },
  "core/focus": {
    file: "packages/core/dist/focus.js",
    dts: "packages/core/dist/focus.d.ts",
    specifier: "@pretty-aui/core/focus",
    pkgGroup: "core",
  },
  "core/scrollbar": {
    file: "packages/core/dist/scrollbar.js",
    dts: "packages/core/dist/scrollbar.d.ts",
    specifier: "@pretty-aui/core/scrollbar",
    pkgGroup: "core",
  },
  "core/native-dialog": {
    file: "packages/core/dist/native-dialog.js",
    dts: "packages/core/dist/native-dialog.d.ts",
    specifier: "@pretty-aui/core/native-dialog",
    pkgGroup: "core",
  },
  "core/overlays": {
    file: "packages/core/dist/overlays.js",
    dts: "packages/core/dist/overlays.d.ts",
    specifier: "@pretty-aui/core/overlays",
    pkgGroup: "core",
  },
  "core/controls": {
    file: "packages/core/dist/controls.js",
    dts: "packages/core/dist/controls.d.ts",
    specifier: "@pretty-aui/core/controls",
    pkgGroup: "core",
  },
  "core/scroll": {
    file: "packages/core/dist/scroll.js",
    dts: "packages/core/dist/scroll.d.ts",
    specifier: "@pretty-aui/core/scroll",
    pkgGroup: "core",
  },
  "core/search-panel": {
    file: "packages/core/dist/search-panel.js",
    dts: "packages/core/dist/search-panel.d.ts",
    specifier: "@pretty-aui/core/search-panel",
    pkgGroup: "core",
  },
  "core/shortcuts": {
    file: "packages/core/dist/shortcuts.js",
    dts: "packages/core/dist/shortcuts.d.ts",
    specifier: "@pretty-aui/core/shortcuts",
    pkgGroup: "core",
  },
  "core/dom-base": {
    file: "packages/core/dist/dom-base.js",
    dts: "packages/core/dist/dom-base.d.ts",
    pkgGroup: "core",
  },
  "core/fuzzy": {
    file: "packages/core/dist/fuzzy.js",
    dts: "packages/core/dist/fuzzy.d.ts",
    pkgGroup: "core",
  },
  "core/portal-theme": {
    file: "packages/core/dist/portal-theme.js",
    dts: "packages/core/dist/portal-theme.d.ts",
    pkgGroup: "core",
  },
  wikilink: {
    file: "packages/wikilink/dist/index.js",
    dts: "packages/wikilink/dist/index.d.ts",
    specifier: "@pretty-aui/wikilink",
    pkgGroup: "wikilink",
  },
  "wikilink/syntax": {
    file: "packages/wikilink/dist/syntax.js",
    dts: "packages/wikilink/dist/syntax.d.ts",
    specifier: "@pretty-aui/wikilink/syntax",
    pkgGroup: "wikilink",
  },
  "wikilink/preview": {
    file: "packages/wikilink/dist/preview.js",
    dts: "packages/wikilink/dist/preview.d.ts",
    specifier: "@pretty-aui/wikilink/preview",
    pkgGroup: "wikilink",
  },
  "wikilink/graph": {
    file: "packages/wikilink/dist/graph.js",
    dts: "packages/wikilink/dist/graph.d.ts",
    specifier: "@pretty-aui/wikilink/graph",
    pkgGroup: "wikilink",
  },
  "wikilink/outline": {
    file: "packages/wikilink/dist/outline.js",
    dts: "packages/wikilink/dist/outline.d.ts",
    specifier: "@pretty-aui/wikilink/outline",
    pkgGroup: "wikilink",
  },
  "wikilink/backlinks": {
    file: "packages/wikilink/dist/backlinks.js",
    dts: "packages/wikilink/dist/backlinks.d.ts",
    specifier: "@pretty-aui/wikilink/backlinks",
    pkgGroup: "wikilink",
  },
  session: {
    file: "packages/session/dist/index.js",
    dts: "packages/session/dist/index.d.ts",
    specifier: "@pretty-aui/session",
    pkgGroup: "session",
  },
  "session/buffer": {
    file: "packages/session/dist/buffer.js",
    dts: "packages/session/dist/buffer.d.ts",
    specifier: "@pretty-aui/session/buffer",
    pkgGroup: "session",
  },
  "session/ansi": {
    file: "packages/session/dist/ansi.js",
    dts: "packages/session/dist/ansi.d.ts",
    specifier: "@pretty-aui/session/ansi",
    pkgGroup: "session",
  },
  "session/tools": {
    file: "packages/session/dist/tools.js",
    dts: "packages/session/dist/tools.d.ts",
    specifier: "@pretty-aui/session/tools",
    pkgGroup: "session",
  },
  "session/markdown": {
    file: "packages/session/dist/markdown.js",
    dts: "packages/session/dist/markdown.d.ts",
    specifier: "@pretty-aui/session/markdown",
    pkgGroup: "session",
  },
  "session/interaction": {
    file: "packages/session/dist/interaction.js",
    dts: "packages/session/dist/interaction.d.ts",
    specifier: "@pretty-aui/session/interaction",
    pkgGroup: "session",
  },
  "session/composer": {
    file: "packages/session/dist/composer.js",
    dts: "packages/session/dist/composer.d.ts",
    specifier: "@pretty-aui/session/composer",
    pkgGroup: "session",
  },
  "session/errors": {
    file: "packages/session/dist/errors.js",
    dts: "packages/session/dist/errors.d.ts",
    pkgGroup: "session",
  },
  "session/transcript-state": {
    file: "packages/session/dist/transcript-state.js",
    dts: "packages/session/dist/transcript-state.d.ts",
    pkgGroup: "session",
  },
  "session/notices": {
    file: "packages/session/dist/notices.js",
    dts: "packages/session/dist/notices.d.ts",
    pkgGroup: "session",
  },
  "session/scheduler": {
    file: "packages/session/dist/scheduler.js",
    dts: "packages/session/dist/scheduler.d.ts",
    pkgGroup: "session",
  },
  "session/store": {
    file: "packages/session/dist/store.js",
    dts: "packages/session/dist/store.d.ts",
    specifier: "@pretty-aui/session/store",
    pkgGroup: "session",
  },
  "session/process-groups": {
    file: "packages/session/dist/process-groups.js",
    dts: "packages/session/dist/process-groups.d.ts",
    specifier: "@pretty-aui/session/process-groups",
    pkgGroup: "session",
  },
  "session/trajectory": {
    file: "packages/session/dist/trajectory.js",
    dts: "packages/session/dist/trajectory.d.ts",
    specifier: "@pretty-aui/session/trajectory",
    pkgGroup: "session",
  },
  "session/polling": {
    file: "packages/session/dist/polling.js",
    dts: "packages/session/dist/polling.d.ts",
    specifier: "@pretty-aui/session/polling",
    pkgGroup: "session",
  },
  acp: {
    file: "packages/acp/dist/index.js",
    dts: "packages/acp/dist/index.d.ts",
    specifier: "@pretty-aui/acp",
    pkgGroup: "acp",
  },
  "acp/zod-csp-init": {
    file: "packages/acp/dist/zod-csp-init.js",
    dts: "packages/acp/dist/zod-csp-init.d.ts",
    pkgGroup: "acp",
  },
  "acp/transport": {
    file: "packages/acp/dist/transport.js",
    dts: "packages/acp/dist/transport.d.ts",
    specifier: "@pretty-aui/acp/transport",
    pkgGroup: "acp",
  },
  "acp/http": {
    file: "packages/acp/dist/http.js",
    dts: "packages/acp/dist/http.d.ts",
    specifier: "@pretty-aui/acp/http",
    pkgGroup: "acp",
  },
  "acp/driver": {
    file: "packages/acp/dist/driver.js",
    dts: "packages/acp/dist/driver.d.ts",
    specifier: "@pretty-aui/acp/driver",
    pkgGroup: "acp",
  },
  "acp-http": {
    file: "packages/acp/dist/http.js",
    dts: "packages/acp/dist/http.d.ts",
    pkgGroup: "acp",
  },
};

const vendorTempDir = resolve(root, ".local/vendor-entries");
await mkdir(vendorTempDir, { recursive: true });
const virtualBarrelPath = resolve(vendorTempDir, "pretty-aui-entry.js");
await writeFile(
  virtualBarrelPath,
  VENDOR_ENTRIES["pretty-aui"].virtual,
  "utf8",
);

const esbuildEntries = {};
const vendorSpecifierMap = {};
for (const [outKey, info] of Object.entries(VENDOR_ENTRIES)) {
  esbuildEntries[outKey] = info.file
    ? resolve(root, info.file)
    : virtualBarrelPath;
  if (info.specifier) {
    vendorSpecifierMap[info.specifier] = `${outKey}.js`;
  }
}

const vendorResult = await esbuild.build({
  absWorkingDir: root,
  entryPoints: esbuildEntries,
  outdir: distVendorRoot,
  bundle: true,
  splitting: true,
  minify: true,
  sourcemap: true,
  metafile: true,
  format: "esm",
  platform: "browser",
  target: "es2023",
  chunkNames: "chunks/[name]-[hash]",
  legalComments: "none",
});

await rm(vendorTempDir, { recursive: true, force: true });

// Ensure byte-0 Zod jitless banner on every ACP/Zod entry or chunk
async function collectAllFiles(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await collectAllFiles(full)));
    else out.push(full);
  }
  return out;
}

for (const filePath of await collectAllFiles(distVendorRoot)) {
  if (!filePath.endsWith(".js")) continue;
  const rel = relative(distVendorRoot, filePath).split("\\").join("/");
  const source = await readFile(filePath, "utf8");
  const needsJitless =
    rel === "pretty-aui.js" ||
    rel === "acp.js" ||
    rel === "acp-http.js" ||
    rel.startsWith("acp/") ||
    source.includes("__zod") ||
    source.includes("jitless") ||
    source.includes("new Function");
  if (needsJitless && !source.startsWith(JITLESS_BANNER)) {
    await writeFile(filePath, `${JITLESS_BANNER}\n${source}`, "utf8");
    const mapPath = `${filePath}.map`;
    try {
      const rawMap = JSON.parse(await readFile(mapPath, "utf8"));
      if (typeof rawMap.mappings === "string") {
        rawMap.mappings = `;${rawMap.mappings}`;
        await writeFile(mapPath, JSON.stringify(rawMap), "utf8");
      }
    } catch {
      // Map file optional for synthetic entries.
    }
  }
}

// Emit standalone .d.ts files for every vendored entry (rewriting @pretty-aui/* imports to local vendor relative paths)
function rewriteDtsImports(dtsText, outKey) {
  const fromDir = posix.dirname(outKey);
  const mapSpec = (spec) => {
    const mapped = vendorSpecifierMap[spec];
    if (!mapped) return spec;
    let rel = posix.relative(fromDir === "." ? "" : fromDir, mapped);
    if (!rel.startsWith(".")) rel = `./${rel}`;
    return rel;
  };
  return (
    dtsText
      .replace(/\/\/#\s*sourceMappingURL=.*$/gm, "")
      .replace(
        /(\bfrom\s+["'])(@pretty-aui\/[^"']+)(["'])/g,
        (_m, pre, spec, post) => `${pre}${mapSpec(spec)}${post}`,
      )
      .replace(
        /(\bimport\s+["'])(@pretty-aui\/[^"']+)(["'])/g,
        (_m, pre, spec, post) => `${pre}${mapSpec(spec)}${post}`,
      )
      .replace(
        /(\bimport\(\s*["'])(@pretty-aui\/[^"']+)(["']\s*\))/g,
        (_m, pre, spec, post) => `${pre}${mapSpec(spec)}${post}`,
      )
      // Rewrite internal sibling `./foo.js` inside top-level barrels (`core.d.ts` -> `./core/dom.js`, etc.)
      .replace(
        /(\bfrom\s+["'])(\.\/[^"']+)(["'])/g,
        (_m, pre, relSpec, post) => {
          if (
            !outKey.includes("/") &&
            outKey !== "pretty-aui" &&
            outKey !== "acp-http"
          ) {
            const clean = relSpec.slice(2);
            return `${pre}./${outKey}/${clean}${post}`;
          }
          if (outKey === "acp-http") {
            const clean = relSpec.slice(2);
            return `${pre}./acp/${clean}${post}`;
          }
          return `${pre}${relSpec}${post}`;
        },
      )
      // Drop non-exported side-effect `import "./zod-csp-init.js";` from `.d.ts`
      .replace(/^\s*import\s+["'][^"']*zod-csp-init\.js["'];?\s*$/gm, "")
  );
}

const emittedDtsByPath = new Map();
for (const [outKey, info] of Object.entries(VENDOR_ENTRIES)) {
  const relDtsPath = `${outKey}.d.ts`;
  const dtsTarget = resolve(distVendorRoot, relDtsPath);
  await mkdir(dirname(dtsTarget), { recursive: true });
  if (info.dtsContent) {
    emittedDtsByPath.set(relDtsPath, info.dtsContent);
    await writeFile(dtsTarget, info.dtsContent, "utf8");
  } else if (info.dts) {
    const rawDts = await readFile(resolve(root, info.dts), "utf8");
    const rewrittenDts = rewriteDtsImports(rawDts, outKey);
    emittedDtsByPath.set(relDtsPath, rewrittenDts);
    await writeFile(dtsTarget, rewrittenDts, "utf8");
  }
}

// Copy LICENSE (including wikilink donor copyright) & generate THIRD_PARTY_LICENSES.txt
await copyFile(
  resolve(root, "packages/wikilink/LICENSE"),
  resolve(distVendorRoot, "LICENSE"),
);

async function readDependencyLicense(pkgName, searchFromDir) {
  const localReq = createRequire(resolve(root, searchFromDir, "package.json"));
  const resolvedEntry = localReq.resolve(pkgName);
  let cur = dirname(resolvedEntry);
  while (cur.length > 1) {
    try {
      const pj = JSON.parse(await readFile(join(cur, "package.json"), "utf8"));
      if (pj.name === pkgName) {
        for (const licFile of ["LICENSE", "LICENSE.md", "LICENSE.txt"]) {
          try {
            const text = await readFile(join(cur, licFile), "utf8");
            return `=== ${pj.name}@${pj.version} (${pj.license ?? "See text"}) ===\n\n${text.trim()}\n`;
          } catch {}
        }
      }
    } catch {}
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  throw new Error(`Could not locate LICENSE file for ${pkgName}`);
}

const donorNotices = await readFile(
  resolve(root, "THIRD_PARTY_NOTICES.md"),
  "utf8",
);
const sdkLic = await readDependencyLicense(
  "@agentclientprotocol/sdk",
  "packages/acp",
);
const zodLic = await readDependencyLicense("zod", "packages/acp");
await writeFile(
  resolve(distVendorRoot, "THIRD_PARTY_LICENSES.txt"),
  `Third-Party Notices for Vendored pretty-aui Browser Runtime\n\n${donorNotices.trim()}\n\n${sdkLic}\n${zodLic}`,
  "utf8",
);

// Compute exact transitive file closures per package group from esbuild metafile
const metaOutputs = vendorResult.metafile.outputs;
const memoizedJsClosures = new Map();
function collectJsClosureForOutput(relFromRoot) {
  const cached = memoizedJsClosures.get(relFromRoot);
  if (cached) return new Set(cached);
  const seen = new Set();
  const stack = [relFromRoot];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || seen.has(cur)) continue;
    seen.add(cur);
    const subCached = memoizedJsClosures.get(cur);
    if (subCached) {
      for (const item of subCached) seen.add(item);
      continue;
    }
    const meta = metaOutputs[cur];
    if (!meta) continue;
    for (const imp of meta.imports) {
      if (!imp.external) stack.push(imp.path);
    }
  }
  memoizedJsClosures.set(relFromRoot, seen);
  return new Set(seen);
}

const vendorClosures = {
  core: [],
  wikilink: [],
  session: [],
  acp: [],
  all: [],
};

// A type-only import needs its declarations, without pulling in the JS barrel.
const declarationImports = new Map();
for (const outKey of Object.keys(VENDOR_ENTRIES)) {
  const path = `${outKey}.d.ts`;
  const content =
    emittedDtsByPath.get(path) ??
    (await readFile(resolve(distVendorRoot, path), "utf8"));
  const imports = content.matchAll(
    /(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"']+)\.js["']/g,
  );
  declarationImports.set(
    path,
    Array.from(imports, ([, spec]) =>
      posix.join(posix.dirname(path), `${spec}.d.ts`),
    ),
  );
}
function addDeclarations(path, files) {
  if (files.has(path)) return;
  files.add(path);
  const deps = declarationImports.get(path);
  assert(deps, `Missing declaration ${path}`);
  for (const dep of deps) addDeclarations(dep, files);
}

const vendorEntryClosures = {};
for (const [outKey, info] of Object.entries(VENDOR_ENTRIES)) {
  const files = new Set(["LICENSE", "THIRD_PARTY_LICENSES.txt"]);
  const js = relative(root, resolve(distVendorRoot, `${outKey}.js`))
    .split("\\")
    .join("/");
  for (const output of collectJsClosureForOutput(js)) {
    const path = relative(distVendorRoot, resolve(root, output))
      .split("\\")
      .join("/");
    files.add(path);
    files.add(`${path}.map`);
  }
  addDeclarations(`${outKey}.d.ts`, files);
  if (info.specifier) vendorEntryClosures[info.specifier] = [...files].sort();
  if (info.pkgGroup !== "all") vendorClosures[info.pkgGroup].push(...files);
}
for (const group of Object.keys(vendorClosures))
  vendorClosures[group] = [...new Set(vendorClosures[group])].sort();

const allVendorFiles = (await collectAllFiles(distVendorRoot))
  .map((f) => relative(distVendorRoot, f).split("\\").join("/"))
  .sort();
vendorClosures.all = allVendorFiles;

// Self-verify shipped vendor .d.ts declarations under strict `skipLibCheck: false`
const vendorDtsCheckDir = resolve(root, ".local/vendor-dts-check");
await mkdir(vendorDtsCheckDir, { recursive: true });
const vendorDtsTsconfig = resolve(vendorDtsCheckDir, "tsconfig.json");
await writeFile(
  vendorDtsTsconfig,
  JSON.stringify(
    {
      compilerOptions: {
        target: "ES2023",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        lib: ["ES2023", "DOM", "DOM.Iterable"],
        strict: true,
        skipLibCheck: false,
        noEmit: true,
        types: [],
      },
      include: ["../../packages/cli/dist/vendor/**/*.d.ts"],
    },
    null,
    2,
  ),
  "utf8",
);
try {
  execFileSync(process.execPath, [tscBin, "-p", vendorDtsTsconfig], {
    stdio: "inherit",
  });
} finally {
  await rm(vendorDtsCheckDir, { recursive: true, force: true });
}

// Bidirectional vendor-map invariant across all browser-vendorable packages
const VENDORABLE_PACKAGES = ["core", "wikilink", "session", "acp"];
const declaredSpecifiers = new Set(Object.keys(vendorSpecifierMap));
const expectedSpecifiers = new Set();
for (const slug of VENDORABLE_PACKAGES) {
  const pkgJson = JSON.parse(
    await readFile(resolve(root, "packages", slug, "package.json"), "utf8"),
  );
  for (const expKey of Object.keys(pkgJson.exports ?? {})) {
    if (expKey === "./package.json") continue;
    const spec =
      expKey === "."
        ? `@pretty-aui/${slug}`
        : `@pretty-aui/${slug}/${expKey.slice(2)}`;
    expectedSpecifiers.add(spec);
    assert(
      declaredSpecifiers.has(spec),
      `Export "${spec}" in packages/${slug}/package.json is missing from VENDOR_ENTRIES in scripts/build-cli-artifacts.mjs`,
    );
  }
}
for (const spec of declaredSpecifiers) {
  assert(
    expectedSpecifiers.has(spec),
    `VENDOR_ENTRIES specifier "${spec}" is missing from its owning package.json "exports"`,
  );
}

await copyFile(
  resolve(root, "THIRD_PARTY_NOTICES.md"),
  resolve(distRegistryTopRoot, "THIRD_PARTY_NOTICES.md"),
);

const normalizedTokens = JSON.parse(
  await readFile(
    resolve(root, "packages/design/dist/normalized-tokens.json"),
    "utf8",
  ),
);

const targetsIndex = {
  schemaVersion: 1,
  version,
  defaultTarget: "web-dom",
  targets: {
    "web-dom": {
      schemaVersion: 1,
      id: "web-dom",
      tokenContractVersion: normalizedTokens.tokenContractVersion,
      languages: ["ts", "js"],
      importModes: ["package", "vendor"],
      assetKinds: ["tokens", "styles", "recipes", "vendor-esm"],
      supportedCommands: ["init", "add", "diff", "vendor", "sync", "check"],
      manifestPath: "targets/web-dom/manifest.json",
    },
  },
};

await writeFile(
  resolve(distRegistryTopRoot, "targets.json"),
  `${JSON.stringify(targetsIndex, null, 2)}\n`,
  "utf8",
);

const DONOR_COPYRIGHTS = {
  "deepseek-harness": "Copyright (c) 2026 DeepSeek",
  "jekyll-obsidian": "Copyright (c) 2026 jekyll-obsidian contributors",
  psycheval: "Copyright (c) 2026 Psycheval contributors",
};

// Verify every derivedFrom donor slug has an authoritative DONOR_COPYRIGHTS entry
// and every .aui-* CSS class referenced in any standalone recipe closure is covered by its styleDeps closure.
const cssClassOwners = new Map();
for (const styleName of STYLES_ORDER) {
  const cssText = await readFile(
    resolve(registrySrcRoot, "styles", styleName),
    "utf8",
  );
  for (const match of cssText.matchAll(/\.(aui-[a-z0-9_-]+)/g)) {
    const cls = match[1];
    let owners = cssClassOwners.get(cls);
    if (!owners) {
      owners = new Set();
      cssClassOwners.set(cls, owners);
    }
    owners.add(styleName);
  }
}

const recipeSourceCache = new Map();
const recipeByUiFile = new Map(
  Object.values(RECIPES).map((r) => [r.uiFile, r.name]),
);
for (const rec of Object.values(RECIPES)) {
  for (const donor of rec.derivedFrom ?? []) {
    assert(
      Object.hasOwn(DONOR_COPYRIGHTS, donor),
      `Recipe "${rec.name}" references unknown derivedFrom donor "${donor}"`,
    );
  }
  const srcText = await readFile(
    resolve(registrySrcRoot, "ui", `${rec.uiFile}.ts`),
    "utf8",
  );
  recipeSourceCache.set(rec.name, srcText);

  const declaredRecipeDeps = new Set(rec.recipeDeps);
  const declaredPkgDeps = new Set(rec.packageDeps);
  for (const m of srcText.matchAll(
    /\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g,
  )) {
    const spec = m[1];
    if (spec.startsWith("./") && spec.endsWith(".js")) {
      const targetUiFile = spec.slice(2, -3);
      const depRecipeName = recipeByUiFile.get(targetUiFile);
      assert(
        depRecipeName,
        `Recipe "${rec.name}" imports unknown local module "${spec}"`,
      );
      assert(
        declaredRecipeDeps.has(depRecipeName),
        `Recipe "${rec.name}" imports "${spec}" ("${depRecipeName}") without declaring it in RECIPES["${rec.name}"].recipeDeps`,
      );
    } else if (spec.startsWith("@pretty-aui/")) {
      const pkgParts = spec.split("/");
      const pkgSlug = pkgParts[1];
      const pkgRoot = `${pkgParts[0]}/${pkgSlug}`;
      assert(
        declaredPkgDeps.has(pkgSlug) || declaredPkgDeps.has(pkgRoot),
        `Recipe "${rec.name}" imports "${spec}" without declaring "${pkgSlug}" in RECIPES["${rec.name}"].packageDeps`,
      );
    }
  }
}

const collectClosure = (
  recipeName,
  recVisited = new Set(),
  styleVisited = new Set(),
) => {
  if (recVisited.has(recipeName)) return { recVisited, styleVisited };
  const entry = RECIPES[recipeName];
  assert(entry, `Unknown recipe dependency "${recipeName}"`);
  recVisited.add(recipeName);
  for (const dep of entry.recipeDeps) {
    collectClosure(dep, recVisited, styleVisited);
  }
  for (const css of entry.styleDeps) {
    styleVisited.add(css);
  }
  return { recVisited, styleVisited };
};

for (const recipeName of Object.keys(RECIPES)) {
  const { recVisited, styleVisited } = collectClosure(recipeName);
  for (const member of recVisited) {
    const srcText = recipeSourceCache.get(member) ?? "";
    for (const match of srcText.matchAll(/\b(aui-[a-z0-9_-]+)\b/g)) {
      const cls = match[1];
      const owners = cssClassOwners.get(cls);
      if (owners && ![...owners].some((owner) => styleVisited.has(owner))) {
        assert.fail(
          `Standalone recipe "${recipeName}" (via "${member}") references CSS class ".${cls}" defined in [${[...owners].join(", ")}], which is missing from its styleDeps closure`,
        );
      }
    }
  }
}

const manifest = {
  schemaVersion: 1,
  target: "web-dom",
  version,
  recipes: RECIPES,
  styles: STYLES_ORDER,
  donorCopyrights: DONOR_COPYRIGHTS,
  vendorSpecifierMap,
  vendorClosures,
  vendorEntryClosures,
  allVendorFiles,
};

await writeFile(
  resolve(distRegistryRoot, "manifest.json"),
  `${JSON.stringify(manifest, null, 2)}\n`,
  "utf8",
);

console.log(
  `Built CLI registry (${Object.keys(RECIPES).length} TS + JSDoc JS recipes, ${STYLES_ORDER.length} stylesheets) and ${allVendorFiles.length} vendor artifacts.`,
);
