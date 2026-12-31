import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  mountCompanionDock,
  mountCompanionGuide,
} from "../../packages/cli/registry/targets/web-dom/ui/companion-dock.js";
import {
  DEFAULT_EXCLUDED_PATHS,
  computeDisambiguatedFileDescriptions,
  createWorkspaceFileTreeController,
  joinWorkspaceAbsolutePath,
  resolveTreeMoveTarget,
  validateExclusionRulePattern,
} from "../../packages/cli/registry/targets/web-dom/ui/file-tree-controller.js";
import { classifyFileIcon } from "../../packages/cli/registry/targets/web-dom/ui/icons.js";
import {
  mountFileNavigator,
  mountFilesPage,
  mountFileTree,
  openFileBreadcrumbPicker,
} from "../../packages/cli/registry/targets/web-dom/ui/file-tree.js";
import {
  decodeEditableText,
  encodeEditableText,
  hasMixedLineEndings,
  mountFileViewer,
} from "../../packages/cli/registry/targets/web-dom/ui/file-viewer.js";
import { mountSessionOrganizer } from "../../packages/cli/registry/targets/web-dom/ui/session-organizer.js";
import { mountWorkbenchShell } from "../../packages/cli/registry/targets/web-dom/ui/workbench-shell.js";

describe("Workbench companion dock, pinned organizer, file tree, and file viewer", () => {
  it.each(["workspace", "toggle", "removed", "outside"] as const)(
    "keeps browse rows mounted and restores the right focus on %s exit",
    async (exit) => {
      const container = document.body.appendChild(
        document.createElement("div"),
      );
      const outside = document.body.appendChild(
        document.createElement("button"),
      );
      let names = ["a", "b"];
      const controller = createWorkspaceFileTreeController({
        workspaceCwd: "/work",
        listDirectory: async (relativePath) => ({
          relativePath,
          entries: names.map((name) => ({
            name,
            relativePath: name,
            kind: "directory",
          })),
        }),
        searchText: async () => ({ matches: [] }),
      });
      const page = mountFilesPage({
        container,
        controller,
        onSelectFile: vi.fn(),
      });
      try {
        await controller.loadDirectory("");
        const first = container.querySelector(".aui-file-tree__item")!;
        const input = page.navigator.searchInput;
        controller.setSearchFolder(exit === "workspace" ? "" : "b/src");
        input.focus();
        expect(container.querySelector(".aui-file-tree__item")).toBe(first);
        names = ["a", "c"];
        await controller.loadDirectory("", { force: true });
        expect(
          container.querySelector('.aui-file-tree__item[data-path="c"]'),
        ).toBeNull();
        if (exit === "toggle") {
          container
            .querySelector<HTMLButtonElement>(
              '[data-files-action="toggle-search"]',
            )!
            .click();
        } else if (exit === "workspace") {
          container
            .querySelector<HTMLButtonElement>(
              '[data-nav-action="exit-folder-search"]',
            )!
            .click();
        } else {
          if (exit === "outside") outside.focus();
          controller.removeDirectoryPrefix("b");
        }
        expect(controller.getState().searchFolder).toBeNull();
        expect(container.querySelectorAll(".aui-file-tree__item")).toHaveLength(
          2,
        );
        expect(first.closest("[hidden]")).toBeNull();
        expect(
          container.querySelector('.aui-file-tree__item[data-path="c"]'),
        ).not.toBeNull();
        expect(document.activeElement).toBe(
          exit === "toggle" ? input : exit === "outside" ? outside : first,
        );
      } finally {
        page.destroy();
        controller.destroy();
        outside.remove();
        container.remove();
      }
    },
  );

  it("transitions to failed search status when an untyped host omits hit metadata", async () => {
    const controller = createWorkspaceFileTreeController({
      workspaceCwd: "/work",
      listDirectory: async (relativePath) => ({ relativePath, entries: [] }),
      searchDebounceMs: 0,
      // @ts-expect-error Simulate a JavaScript host returning a name-only match.
      searchText: async () => ({
        matches: [
          { relativePath: "a" },
          {
            relativePath: "b",
            hit: { line: 1, preview: "foo", start: 0, end: 3 },
          },
        ],
      }),
    });
    controller.setSearchFolder("");
    controller.setQuery("foo");
    controller.retrySearch();
    await vi.waitFor(() =>
      expect(controller.getState().searchStatus).toBe("failed"),
    );
    expect(controller.getState().searchError).toContain("hit metadata");
    expect(controller.getState().searchTruncated).toBe(false);
    expect(controller.getState().searchMatches).toEqual([]);
    controller.destroy();
  });

  it("normalizes the browse scope, follows renames and preserves literal text spacing", () => {
    const searchText = vi.fn(async (_folder: string, _query: string) => ({
      matches: [],
    }));
    const controller = createWorkspaceFileTreeController({
      workspaceCwd: "/work",
      rootRelativePath: "./src/",
      listDirectory: async (relativePath) => ({ relativePath, entries: [] }),
      searchDebounceMs: 0,
      searchText,
    });
    controller.setSearchFolder("");
    expect(controller.getState().searchFolder).toBe("src");
    controller.setSearchFolder("./src/lib/");
    controller.setQuery(" x ");
    expect(searchText).not.toHaveBeenCalled();
    controller.retrySearch();
    controller.renameDirectoryPrefix("src/lib", "src/new");
    expect(
      searchText.mock.calls.map(([folder, query]) => [folder, query]),
    ).toEqual([
      ["src/lib", " x "],
      ["src/new", " x "],
    ]);
    controller.removeDirectoryPrefix("src/newer");
    expect(controller.getState().searchFolder).toBe("src/new");
    controller.removeDirectoryPrefix("src/new");
    expect(controller.getState()).toMatchObject({
      searchFolder: null,
      query: "",
      searchStatus: "idle",
    });
    controller.destroy();
  });

  it("moves a single Tab stop between headings and visible lines, caps rendered hits, and keeps open errors until a new search", async () => {
    const container = document.body.appendChild(document.createElement("div"));
    let hitTotal = 3;
    const controller = createWorkspaceFileTreeController({
      workspaceCwd: "/work",
      listDirectory: async (relativePath) => ({ relativePath, entries: [] }),
      searchFiles: async () => ({ matches: [], indexTruncated: true }),
      initialPrefs: {
        rules: [{ id: "custom", pattern: "build", enabled: true }],
      },
      searchDebounceMs: 0,
      searchText: async () => ({
        matches:
          hitTotal === 3
            ? ["a", "a", "b"].map((relativePath, i) => ({
                relativePath,
                hit: { line: i + 1, preview: "foo", start: 0, end: 3 },
              }))
            : Array.from({ length: hitTotal }, (_, i) => ({
                relativePath: "large.ts",
                hit: { line: i + 1, preview: "foo", start: 0, end: 3 },
              })),
      }),
    });
    const page = mountFilesPage({
      container,
      controller,
      labels: { findInFolder: "Find in Folder…" },
      onSelectFile: async () => {
        throw Error("Cannot open line");
      },
    });
    try {
      controller.setSearchFolder("");
      controller.setQuery("foo");
      // Typing alone does not trigger content search until Enter/retrySearch
      expect(container.querySelectorAll(".aui-file-nav__hit")).toHaveLength(0);
      controller.retrySearch();
      await vi.waitFor(() =>
        expect(container.querySelectorAll(".aui-file-nav__hit")).toHaveLength(
          3,
        ),
      );
      const results = container.querySelector(".aui-file-nav__results")!;
      expect(results.getAttribute("aria-label")).toBe("Find in Folder");
      expect(
        results.querySelector(".aui-file-nav__hit-line")?.textContent,
      ).toBe("1");
      expect(
        results.querySelector(".aui-file-nav__hit-text")?.textContent,
      ).toBe("foo");
      const rows = Array.from(
        results.querySelectorAll<HTMLElement>("summary,button"),
      );
      const press = (key: string) =>
        document.activeElement!.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true }),
        );
      page.navigator.searchInput.focus();
      press("ArrowDown");
      expect(document.activeElement).toBe(rows[1]);
      press("ArrowDown");
      expect(document.activeElement).toBe(rows[2]);
      press("Home");
      expect(document.activeElement).toBe(rows[0]);
      rows[0]!.click();
      press("ArrowDown");
      expect(document.activeElement).toBe(rows[3]);
      press("End");
      expect(document.activeElement).toBe(rows[4]);
      expect(rows.filter((row) => row.tabIndex === 0)).toEqual([rows[4]]);

      // Editing the query in folder mode keeps existing results mounted without blank flicker
      controller.setQuery("foo edited");
      expect(container.querySelectorAll(".aui-file-nav__hit")).toHaveLength(3);

      rows[4]!.click();
      await vi.waitFor(() =>
        expect(container.textContent).toContain("Cannot open line"),
      );
      page.navigator.syncNow();
      expect(
        container.querySelector(
          '.aui-file-tree__error[role="alert"]:not([hidden])',
        )?.textContent,
      ).toBe("Cannot open line");
      expect(
        container.querySelector(".aui-file-nav__status")?.textContent,
      ).not.toContain("Cannot open line");
      expect(results.getAttribute("role")).toBe("group");
      expect(
        document.getElementById(results.getAttribute("aria-describedby")!)
          ?.textContent,
      ).toContain("Up, Down");

      // Large hit result sets cap rendered DOM rows at 1,500 and report Partial results
      hitTotal = 1_600;
      controller.retrySearch();
      await vi.waitFor(() =>
        expect(container.querySelectorAll(".aui-file-nav__hit")).toHaveLength(
          1_500,
        ),
      );
      expect(
        container.querySelector(".aui-file-nav__status")?.textContent,
      ).toContain("1600 matches · Partial results");

      controller.setSearchFolder(null);
      expect(
        container.querySelector(".aui-file-tree__error")?.textContent,
      ).toBe("");
      controller.setQuery("missing");
      await vi.waitFor(() =>
        expect(
          container.querySelector(".aui-file-nav__status")?.textContent,
        ).toContain(
          "No matching files · Custom filters active · Partial index",
        ),
      );
    } finally {
      page.destroy();
      controller.destroy();
      container.remove();
    }
  });

  it("ignores late line-open failures after another selection or leaving folder search", async () => {
    const container = document.body.appendChild(document.createElement("div"));
    const controller = createWorkspaceFileTreeController({
      workspaceCwd: "/work",
      listDirectory: async (relativePath) => ({ relativePath, entries: [] }),
      searchDebounceMs: 0,
      searchText: async () => ({
        matches: [1, 2].map((line) => ({
          relativePath: "a",
          hit: { line, preview: "foo", start: 0, end: 3 },
        })),
      }),
    });
    let fail!: (error: Error) => void;
    const page = mountFilesPage({
      container,
      controller,
      onSelectFile: (_path, line) => {
        if (line === 1)
          return new Promise<void>((_, reject) => {
            fail = reject;
          });
      },
    });
    try {
      controller.setSearchFolder("");
      controller.setQuery("foo");
      controller.retrySearch();
      await vi.waitFor(() =>
        expect(container.querySelectorAll(".aui-file-nav__hit")).toHaveLength(
          2,
        ),
      );
      const open = (line: number) =>
        container
          .querySelector<HTMLButtonElement>('[data-line="' + line + '"]')!
          .click();
      open(1);
      open(2);
      fail(new Error("superseded"));
      await Promise.resolve();
      expect(container.textContent).not.toContain("superseded");
      open(1);
      controller.setSearchFolder(null);
      fail(new Error("abandoned"));
      await Promise.resolve();
      expect(container.textContent).not.toContain("abandoned");
    } finally {
      page.destroy();
      controller.destroy();
      container.remove();
    }
  });

  it("scopes text search to a focused directory and discards stale lines on exit", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const select = vi.fn();
    let release!: () => void;
    const late = new Promise<void>((resolve) => {
      release = resolve;
    });
    const searchText = vi.fn(async (folder: string, query: string) => {
      if (query === "old") await late;
      return {
        matches: [2, 5].map((line) => ({
          relativePath: folder + "/note.md",
          hit: { line, preview: query, start: 0, end: query.length },
        })),
      };
    });
    const controller = createWorkspaceFileTreeController({
      workspaceCwd: "/work",
      listDirectory: async (relativePath) => ({
        relativePath,
        entries: [
          { name: "src", relativePath: "src", kind: "directory" },
          {
            name: "external",
            relativePath: "external",
            kind: "directory",
            readOnly: true,
          },
          {
            name: "broken",
            relativePath: "broken",
            kind: "directory",
            linkState: "broken",
          },
          { name: "file", relativePath: "file", kind: "file" },
        ],
      }),
      searchDebounceMs: 0,
      searchText,
    });
    const page = mountFilesPage({
      container: host,
      controller,
      onSelectFile: select,
    });
    await controller.loadDirectory("");
    const find = (path: string) => {
      const item = host.querySelector<HTMLButtonElement>(
        `.aui-file-tree__item[data-path="${path}"]`,
      )!;
      item.focus();
      item.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "f",
          shiftKey: true,
          altKey: true,
          bubbles: true,
        }),
      );
    };
    find("external");
    find("broken");
    find("file");
    expect(controller.getState().searchFolder).toBeNull();
    find("src");
    const input = page.navigator.searchInput;
    expect(document.activeElement).toBe(input);
    controller.setQuery("old");
    expect(searchText).not.toHaveBeenCalled();
    controller.retrySearch();
    controller.setQuery("text");
    expect(searchText).toHaveBeenCalledTimes(1);
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(searchText).toHaveBeenCalledTimes(2);
    await vi.waitFor(() =>
      expect(host.querySelector("mark")?.textContent).toBe("text"),
    );
    expect(searchText.mock.calls[1]?.[0]).toBe("src");
    expect(
      host.querySelectorAll(".aui-file-nav__results details"),
    ).toHaveLength(1);
    expect(select).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(host.querySelector('[data-line="5"]')).not.toBeNull(),
    );
    host.querySelector<HTMLButtonElement>('[data-line="5"]')!.click();
    expect(select).toHaveBeenCalledWith("src/note.md", 5);
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    release();
    await late;
    expect(controller.getState().searchFolder).toBeNull();
    expect(host.querySelector(".aui-file-nav__hit")).toBeNull();
    expect(document.activeElement?.getAttribute("data-path")).toBe("src");
    page.destroy();
    controller.destroy();
    host.remove();
  });

  it("browses each breadcrumb's siblings on demand and follows the selected logical path", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const selected = vi.fn();
    const requests: string[] = [];
    const viewer = mountFileViewer({
      container: host,
      relativePath: "snippets/dev/implement.md",
      openBreadcrumbPicker: (segment) =>
        openFileBreadcrumbPicker({
          ...segment,
          workspaceCwd: "/work",
          listDirectory: async (relativePath) => {
            requests.push(relativePath);
            const folder = relativePath === "snippets";
            return {
              relativePath,
              entries: (folder
                ? ["dev", "common"]
                : ["implement.md", "qa #1.md"]
              ).map((name) => ({
                name,
                relativePath: relativePath + "/" + name,
                kind: folder ? "directory" : "file",
              })),
            };
          },
          onSelectFile: (path) => {
            selected(path);
            viewer.setRelativePath(path);
          },
        }),
    });
    const crumbs = host.querySelectorAll<HTMLButtonElement>("nav button");
    expect(Array.from(crumbs, (button) => button.textContent)).toEqual([
      "snippets",
      "dev",
      "implement.md",
    ]);
    expect(requests).toEqual([]);
    const picker = () => document.querySelector(".aui-file-breadcrumb-picker");
    const dev = crumbs[1]!;
    expect(Array.from(crumbs, (button) => button.tabIndex)).toEqual([
      -1, -1, 0,
    ]);
    crumbs[2]!.focus();
    crumbs[2]!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
    );
    expect(document.activeElement).toBe(dev);
    expect(Array.from(crumbs, (button) => button.tabIndex)).toEqual([
      -1, 0, -1,
    ]);
    dev.click();
    await vi.waitFor(() =>
      expect(picker()?.querySelectorAll('[role="treeitem"]')).toHaveLength(4),
    );
    expect(requests).toEqual(["snippets", "snippets/dev"]);
    expect(document.activeElement?.getAttribute("data-path")).toBe(
      "snippets/dev",
    );
    expect(document.activeElement?.getAttribute("aria-expanded")).toBe("true");
    expect(picker()?.querySelector("[data-tree-action]")).toBeNull();
    dev.click();
    expect(picker()).toBeNull();
    crumbs[2]!.click();
    await vi.waitFor(() =>
      expect(document.activeElement?.getAttribute("data-path")).toBe(
        "snippets/dev/implement.md",
      ),
    );
    expect(requests).toEqual(["snippets", "snippets/dev", "snippets/dev"]);
    picker()!
      .querySelector<HTMLButtonElement>(
        '[role="treeitem"][data-path="snippets/dev/qa #1.md"]',
      )!
      .click();
    expect(selected).toHaveBeenCalledWith("snippets/dev/qa #1.md");
    const current = host.querySelector("nav [aria-current]");
    expect(current?.textContent).toBe("qa #1.md");
    expect(document.activeElement).toBe(current);
    expect(host.querySelectorAll("nav button")[1]).toBe(dev);
    expect(host.querySelectorAll("nav button[tabindex='0']")).toHaveLength(1);
    expect(picker()).toBeNull();
    viewer.destroy();
    host.remove();
  });

  it("retries a failed breadcrumb listing and discards stale pickers on rename and teardown", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    let fail = true;
    const requests: string[] = [];
    const viewer = mountFileViewer({
      container: host,
      relativePath: "README.md",
      openBreadcrumbPicker: (segment) =>
        openFileBreadcrumbPicker({
          ...segment,
          workspaceCwd: "/work",
          listDirectory: async (relativePath) => {
            requests.push(relativePath);
            if (fail) throw new Error("Access denied");
            return {
              relativePath,
              entries: [
                { name: "README.md", relativePath: "README.md", kind: "file" },
              ],
            };
          },
          onSelectFile: vi.fn(),
        }),
    });
    const picker = () => document.querySelector(".aui-file-breadcrumb-picker");
    host.querySelector<HTMLButtonElement>("nav button")!.click();
    await vi.waitFor(() =>
      expect(picker()?.textContent).toContain("Access denied"),
    );
    fail = false;
    picker()!.querySelector<HTMLButtonElement>(".aui-file-nav__retry")!.click();
    await vi.waitFor(() =>
      expect(picker()?.querySelector('[role="treeitem"]')).toBe(
        document.activeElement,
      ),
    );
    expect(requests).toEqual(["", ""]);
    viewer.setRelativePath("lib/README.md");
    expect(picker()).toBeNull();
    host.querySelector<HTMLButtonElement>("nav button")!.click();
    viewer.setRelativePath("src/README.md");
    expect(picker()).toBeNull();
    host.querySelector<HTMLButtonElement>("nav button[aria-current]")!.click();
    viewer.destroy();
    await Promise.resolve();
    expect(picker()).toBeNull();
    host.remove();
  });

  it("keeps logical link paths, blocks invalid and read-only actions and only removes the link", async () => {
    const selected = vi.fn();
    const removed = vi.fn();
    const controller = createWorkspaceFileTreeController({
      workspaceCwd: "/work/demo",
      listDirectory: async (relativePath) => ({
        relativePath,
        entries:
          relativePath === ""
            ? [
                {
                  name: "lib",
                  relativePath: "lib",
                  kind: "directory",
                  linkState: "resolved",
                  readOnly: true,
                  canUnlink: true,
                },
                {
                  name: "alias",
                  relativePath: "alias",
                  kind: "file",
                  linkState: "resolved",
                  canonicalRelativePath: "src/a.ts",
                },
                {
                  name: "missing",
                  relativePath: "missing",
                  kind: "other",
                  linkState: "broken",
                  readOnly: true,
                },
              ]
            : [
                {
                  name: "back",
                  relativePath: "lib/back",
                  kind: "directory",
                  linkState: "cycle",
                  readOnly: true,
                },
                {
                  name: "README.md",
                  relativePath: "lib/README.md",
                  kind: "file",
                  readOnly: true,
                },
              ],
      }),
      searchFiles: async () => ({ matches: [] }),
    });
    await controller.loadDirectory("");
    const host = document.body.appendChild(document.createElement("div"));
    const tree = mountFileTree({
      container: host,
      controller,
      supportsTrash: true,
      onSelectFile: selected,
      pinnedPaths: new Set(["src/a.ts"]),
      onDelete: removed,
      onRename() {},
      onCreateFile() {},
      onTogglePinFile() {},
    });
    const item = (path: string) =>
      host.querySelector<HTMLButtonElement>(
        `.aui-file-tree__item[data-path="${path}"]`,
      )!;
    expect(item("alias").parentElement?.dataset["pinned"]).toBe("true");
    expect(item("lib").querySelector(".aui-file-tree__link")).not.toBeNull();
    expect(item("lib").title).toContain("Read-only");
    expect(
      item("lib").querySelector(".aui-file-tree__readonly"),
    ).not.toBeNull();
    expect(item("alias").querySelector(".aui-file-tree__readonly")).toBeNull();
    item("lib").focus();
    item("lib").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
    await controller.loadDirectory("lib");
    await controller.refreshAllExpanded();
    expect(item("lib").getAttribute("aria-expanded")).toBe("true");
    expect(item("lib/back").getAttribute("aria-disabled")).toBe("true");
    item("lib/back").click();
    item("lib/back").focus();
    item("lib/back").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
    expect(item("lib/back").getAttribute("aria-expanded")).toBe("false");
    expect(controller.getState().dirCache.has("lib/back")).toBe(false);
    item("missing").click();
    expect(selected).not.toHaveBeenCalled();
    const doc = item("lib/README.md");
    expect(doc.querySelector(".aui-file-tree__readonly")).not.toBeNull();
    expect(
      document.getElementById(doc.getAttribute("aria-describedby")!)
        ?.textContent,
    ).toBe("Read-only");
    doc.click();
    expect(selected).toHaveBeenCalledWith("lib/README.md");
    expect(doc.parentElement?.draggable).toBe(false);
    expect(
      doc.parentElement?.querySelector('[data-tree-action="pin"]'),
    ).toBeNull();
    doc.focus();
    for (const key of ["F2", "Delete"]) {
      doc.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    }
    tree.startCreate("file", "lib");
    await Promise.resolve();
    await Promise.resolve();
    expect(host.querySelector(".aui-file-tree__edit-wrap")).toBeNull();
    expect(removed).not.toHaveBeenCalled();
    item("lib").dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    const menu = document.querySelector(".aui-menu:not([hidden])")!;
    expect(
      menu.querySelector('[data-menu-id="rename"], [data-menu-id="new-file"]'),
    ).toBeNull();
    menu.querySelector<HTMLButtonElement>('[data-menu-id="delete"]')!.click();
    await vi.waitFor(() => {
      expect(document.querySelector("dialog[open]")?.textContent).toContain(
        "target",
      );
      expect(
        document.querySelector('dialog[open] [data-confirm-action="delete"]')
          ?.textContent,
      ).toBe("Remove Link");
      expect(document.querySelector("dialog[open]")?.textContent).not.toContain(
        "Delete Permanently",
      );
    });
    document
      .querySelector<HTMLButtonElement>(
        'dialog[open] [data-confirm-action="delete"]',
      )!
      .click();
    await vi.waitFor(() =>
      expect(removed).toHaveBeenCalledWith("lib", "directory", {
        permanent: true,
        linkOnly: true,
      }),
    );
    tree.destroy();
    controller.destroy();
    host.remove();
  });

  it("keeps link restrictions, canonical pins and unlink confirmation in search results", async () => {
    let canUnlink = true;
    const controller = createWorkspaceFileTreeController({
      workspaceCwd: "/work",
      searchDebounceMs: 0,
      listDirectory: async (relativePath) => ({
        relativePath,
        entries: [
          {
            name: "lib",
            relativePath: "lib",
            kind: "directory",
            linkState: "resolved",
            readOnly: true,
            canUnlink,
          },
          {
            name: "alias.ts",
            relativePath: "alias.ts",
            kind: "file",
            canonicalRelativePath: "src/a.ts",
            linkState: "resolved",
          },
          {
            name: "old.ts",
            relativePath: "old.ts",
            kind: "file",
            readOnly: true,
          },
          {
            name: "dead",
            relativePath: "dead",
            kind: "directory",
            linkState: "unavailable",
          },
        ],
      }),
      searchFiles: async () => ({
        matches: [
          { relativePath: "lib/child.ts" },
          { relativePath: "old.ts" },
          { relativePath: "alias.ts" },
          { relativePath: "dead/child.ts" },
          { relativePath: "uncached.ts", readOnly: true },
        ],
      }),
    });
    await controller.loadDirectory("");
    const host = document.body.appendChild(document.createElement("div"));
    const remove = vi.fn();
    const confirm = vi.fn(async () => false);
    const pin = vi.fn();
    const tree = mountFileTree({
      container: host,
      controller,
      onDelete: remove,
      onRename() {},
      onCreateFile() {},
      onTogglePinFile: pin,
      onSelectFile() {},
      confirmPermanentDelete: confirm,
      supportsTrash: true,
      pinnedPaths: new Set(["src/a.ts", "old.ts"]),
    });
    controller.setQuery("ts");
    await vi.waitFor(() =>
      expect(controller.getState().searchStatus).toBe("ready"),
    );
    const row = (path: string) =>
      host.querySelector<HTMLElement>(
        '.aui-file-tree__row[data-path="' + path + '"]',
      );
    const press = (path: string, key: string) => {
      const button = row(path)!.querySelector<HTMLButtonElement>(
        ".aui-file-tree__item",
      )!;
      button.focus();
      button.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true }),
      );
    };
    for (const path of ["old.ts", "lib/child.ts", "uncached.ts"]) {
      press(path, "F2");
      expect(host.querySelector("input")).toBeNull();
      press(path, "Delete");
    }
    expect(confirm).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(row("alias.ts")!.dataset["pinned"]).toBe("true");
    expect(row("dead/child.ts")).toBeNull();
    press("dead", "ArrowRight");
    expect(row("dead/child.ts")).toBeNull();
    row("old.ts")!
      .querySelector<HTMLButtonElement>('[data-tree-action="pin"]')!
      .click();
    expect(pin).toHaveBeenCalledWith("old.ts", false);
    tree.setPinnedPaths(new Set());
    expect(row("old.ts")!.querySelector('[data-tree-action="pin"]')).toBeNull();
    press("lib", "Delete");
    expect(confirm).toHaveBeenCalledWith("lib", "directory", "lib", {
      permanent: true,
      linkOnly: true,
    });
    await Promise.resolve();
    expect(remove).not.toHaveBeenCalled();
    confirm.mockImplementationOnce(async () => {
      canUnlink = false;
      await controller.loadDirectory("", { force: true });
      return true;
    });
    press("lib", "Delete");
    await vi.waitFor(() =>
      expect(host.querySelector('[role="alert"]')?.textContent).toContain(
        "entry changed",
      ),
    );
    expect(remove).not.toHaveBeenCalled();
    tree.destroy();
    controller.destroy();
    host.remove();
  });

  it("supports explicit narrow companion takeover (< 768px) while preserving wide->narrow parking", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const shell = mountWorkbenchShell({
      container: host,
      initialWidthPx: 1280,
      initialCompanionOpen: true,
    });

    expect(shell.getLayout().companionMode).toBe("split");
    expect(shell.primaryHost.hidden).toBe(false);
    expect(shell.companionHost.hidden).toBe(false);

    // Wide -> narrow resize automatically parks companion and keeps primaryHost visible
    shell.measureLayout(440);
    expect(shell.getLayout().isNarrow).toBe(true);
    expect(shell.getLayout().companionOpen).toBe(false);
    expect(shell.getLayout().companionMode).toBe("closed");
    expect(shell.primaryHost.hidden).toBe(false);
    expect(shell.companionHost.hidden).toBe(true);

    // Explicit open while narrow enters full-width takeover mode
    shell.setCompanionOpen(true);
    expect(shell.getLayout().companionOpen).toBe(true);
    expect(shell.getLayout().companionMode).toBe("takeover");
    expect(shell.root.dataset["companionMode"]).toBe("takeover");
    expect(shell.primaryHost.hidden).toBe(true);
    expect(shell.companionHost.hidden).toBe(false);
    expect(shell.companionResizer.hidden).toBe(true);

    // Widening from narrow takeover transitions smoothly to split
    shell.measureLayout(1280);
    expect(shell.getLayout().companionMode).toBe("split");
    expect(shell.primaryHost.hidden).toBe(false);
    expect(shell.companionHost.hidden).toBe(false);
    expect(shell.companionResizer.hidden).toBe(false);

    // Narrow takeover close returns cleanly to primaryHost
    shell.measureLayout(440);
    shell.setCompanionOpen(true);
    expect(shell.getLayout().companionMode).toBe("takeover");
    shell.setCompanionOpen(false);
    expect(shell.getLayout().companionMode).toBe("closed");
    expect(shell.primaryHost.hidden).toBe(false);
    expect(shell.companionHost.hidden).toBe(true);

    shell.destroy();
    host.remove();
  });

  it("renders Pinned (sessions + files with distinct icons) above Workspaces and per-workspace [Files] in both tree and dialog layouts", async () => {
    const identityHost = document.body.appendChild(
      document.createElement("div"),
    );
    const treeHost = document.body.appendChild(document.createElement("div"));
    const openedGroupFiles: string[] = [];
    const selectedFiles: string[] = [];
    const unpinnedFiles: string[] = [];
    const unpinnedSessions: string[] = [];

    const organizer = mountSessionOrganizer({
      layout: "tree",
      treeHost,
      identityHost,
      initialData: {
        activeId: "s-1",
        activeFilesGroupKey: "/work/alpha",
        rows: [],
        pinnedRows: [
          {
            id: "s-1",
            title: "Pinned Chat",
            pinned: true,
            phase: "running",
            updatedAt: 2000,
          },
          {
            id: "s-sub",
            title: "Pinned Subagent",
            pinned: true,
            icon: "agent",
            updatedAt: 1000,
          },
        ],
        pinnedFiles: [
          {
            id: "f-1",
            workspaceCwd: "/work/alpha",
            relativePath: "README.md",
            name: "README.md",
            workspaceLabel: "alpha",
            active: true,
          },
          {
            id: "f-2",
            workspaceCwd: "/work/beta",
            relativePath: "README.md",
            name: "README.md",
            workspaceLabel: "beta",
          },
        ],
        groups: [
          {
            key: "/work/alpha",
            label: "alpha",
            fullPath: "/work/alpha",
            rows: [
              {
                id: "s-1",
                title: "Pinned Chat",
                pinned: true,
                updatedAt: 2000,
              },
              { id: "s-2", title: "Regular Chat", updatedAt: 1500 },
            ],
          },
          {
            key: "/work/beta",
            label: "beta",
            fullPath: "/work/beta",
            rows: [],
          },
        ],
      },
      onSelect() {},
      onTogglePin(id, next) {
        if (!next) unpinnedSessions.push(id);
      },
      onOpenGroupFiles(groupKey) {
        openedGroupFiles.push(groupKey);
      },
      onSelectPinnedFile(file) {
        selectedFiles.push(`${file.workspaceCwd}:${file.relativePath}`);
      },
      onUnpinFile(file) {
        unpinnedFiles.push(file.id);
      },
    });

    // Tree Pinned section appears above Workspaces header
    const pinnedSection = treeHost.querySelector<HTMLElement>(
      ".aui-organizer-tree__pinned",
    )!;
    const workspacesHeader = treeHost.querySelector<HTMLElement>(
      ".aui-organizer-tree__header",
    )!;
    expect(pinnedSection.hidden).toBe(false);
    expect(
      Boolean(
        pinnedSection.compareDocumentPosition(workspacesHeader) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);

    // Pinned session appears in BOTH Pinned and its original workspace group
    expect(
      treeHost.querySelector('[data-pinned-session-id="s-1"]'),
    ).not.toBeNull();
    expect(
      treeHost.querySelector(
        '.aui-organizer__group-rows [data-session-id="s-1"]',
      ),
    ).not.toBeNull();

    // Pinned file has collision suffix ("alpha" & "beta") and distinct kind attribute
    const fileRow1 = treeHost.querySelector<HTMLElement>(
      '[data-pinned-file-id="f-1"]',
    )!;
    expect(fileRow1.dataset["pinnedKind"]).toBe("file");
    expect(fileRow1.getAttribute("aria-current")).toBe("true");
    expect(
      fileRow1.querySelector(".aui-organizer__pinned-suffix")?.textContent,
    ).toBe("alpha");

    // Click pinned file & unpin buttons
    fileRow1
      .querySelector<HTMLButtonElement>(".aui-organizer__pinned-select")!
      .click();
    await Promise.resolve();
    expect(selectedFiles).toEqual(["/work/alpha:README.md"]);

    fileRow1
      .querySelector<HTMLButtonElement>('[data-pinned-action="unpin"]')!
      .click();
    await Promise.resolve();
    expect(unpinnedFiles).toEqual(["f-1"]);

    treeHost
      .querySelector<HTMLButtonElement>(
        '[data-pinned-session-id="s-1"] [data-pinned-action="unpin"]',
      )!
      .click();
    await Promise.resolve();
    expect(unpinnedSessions).toEqual(["s-1"]);

    // Per-workspace [Files] icon button
    const alphaFilesBtn = treeHost.querySelector<HTMLButtonElement>(
      '.aui-organizer__group[data-group-key="/work/alpha"] [data-group-action="files"]',
    )!;
    const betaFilesBtn = treeHost.querySelector<HTMLButtonElement>(
      '.aui-organizer__group[data-group-key="/work/beta"] [data-group-action="files"]',
    )!;
    expect(alphaFilesBtn.getAttribute("aria-pressed")).toBe("true");
    expect(betaFilesBtn.getAttribute("aria-pressed")).toBe("false");
    betaFilesBtn.click();
    await Promise.resolve();
    expect(openedGroupFiles).toEqual(["/work/beta"]);

    // Dialog layout parity (< 768px narrow mode)
    organizer.open();
    const dialogPinned = organizer.dialog.querySelector<HTMLElement>(
      ".aui-organizer__dialog-pinned",
    )!;
    expect(dialogPinned.hidden).toBe(false);
    expect(
      dialogPinned.querySelector('[data-pinned-session-id="s-1"]'),
    ).not.toBeNull();
    expect(
      dialogPinned.querySelector('[data-pinned-file-id="f-1"]'),
    ).not.toBeNull();

    const dialogWsFilesBtn = organizer.dialog.querySelector<HTMLButtonElement>(
      '.aui-organizer__dialog-workspaces [data-group-action="files"][data-group-key="/work/alpha"]',
    )!;
    expect(dialogWsFilesBtn).not.toBeNull();
    dialogWsFilesBtn.click();
    await Promise.resolve();
    expect(openedGroupFiles).toEqual(["/work/beta", "/work/alpha"]);

    organizer.destroy();
    identityHost.remove();
    treeHost.remove();
  });

  it("enforces sibling role=tab + focusgroup=none close button, arrow roving, Delete close, and park-safe removeTab in CompanionDock", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const requestedCloses: string[] = [];
    const activeChanges: Array<string | null> = [];

    const dock = mountCompanionDock({
      container: host,
      onActiveTabChange(id) {
        activeChanges.push(id);
      },
      onRequestCloseTab(id) {
        requestedCloses.push(id);
      },
    });

    const chatEl = document.createElement("div");
    const chatDraft = document.createElement("textarea");
    chatDraft.value = "keep my side chat draft";
    chatEl.appendChild(chatDraft);

    const filesEl = document.createElement("div");
    filesEl.textContent = "Files tree";

    dock.upsertTab(
      { id: "side-chat", label: "Side Chat", icon: "chat", content: chatEl },
      { activate: true },
    );
    dock.upsertTab(
      {
        id: "files",
        label: "Files",
        icon: "files",
        dirty: true,
        content: filesEl,
      },
      { activate: false },
    );

    expect(dock.getActiveTabId()).toBe("side-chat");
    const chips = host.querySelectorAll<HTMLElement>(".aui-dock__chip");
    expect(chips).toHaveLength(2);

    // Verify sibling ARIA structure: close button is NOT inside role="tab" and has focusgroup="none"
    const tab1 = chips[0]!.querySelector<HTMLButtonElement>('[role="tab"]')!;
    const close1 = chips[0]!.querySelector<HTMLButtonElement>(
      ".aui-dock__tab-close",
    )!;
    expect(tab1.contains(close1)).toBe(false);
    expect(close1.tabIndex).toBe(-1);
    expect(close1.getAttribute("focusgroup")).toBe("none");

    // ArrowRight moves directly from tab 1 to tab 2 without stopping on close button
    tab1.focus();
    tab1.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
    const tab2 = chips[1]!.querySelector<HTMLButtonElement>('[role="tab"]')!;
    expect(document.activeElement).toBe(tab2);
    expect(dock.getActiveTabId()).toBe("files");

    // Delete key on focused closable tab requests close
    tab2.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Delete", bubbles: true }),
    );
    expect(requestedCloses).toEqual(["files"]);

    // Park-safe removal: removing side-chat detaches panel without destroying chatDraft value
    expect(dock.removeTab("side-chat")).toBe(true);
    expect(chatDraft.value).toBe("keep my side chat draft");
    expect(dock.getTabIds()).toEqual(["files"]);

    // Flash active pane
    dock.flashActivePane();
    expect(dock.panelsEl.dataset["flash"]).toBe("true");
    expect(activeChanges.length).toBeGreaterThan(0);

    dock.destroy();
    host.remove();
  });

  it("validates exclusion rules, runs lazy FileTree + responsive FileNavigator + FilesPage, and skips hidden DOM reconciliation", async () => {
    expect(validateExclusionRulePattern("*.log").ok).toBe(false);
    expect(validateExclusionRulePattern("build[1]").ok).toBe(false);
    expect(validateExclusionRulePattern(" ./target/ ").ok).toBe(true);
    expect(classifyFileIcon("README.md")).toBe("file-markdown");
    expect(classifyFileIcon("index.ts")).toBe("file-code");
    expect(classifyFileIcon("photo.png")).toBe("file-image");

    const listDirectory = vi.fn(async (relPath: string) => {
      if (relPath === "") {
        return {
          relativePath: "",
          entries: [
            { name: "z.txt", relativePath: "z.txt", kind: "file" as const },
            {
              name: ".env",
              relativePath: ".env",
              kind: "file" as const,
              hidden: true,
            },
            { name: "src", relativePath: "src", kind: "directory" as const },
          ],
        };
      }
      return {
        relativePath: "src",
        entries: [
          {
            name: "app.ts",
            relativePath: "src/app.ts",
            kind: "file" as const,
          },
        ],
      };
    });

    const searchFiles = vi.fn(async (query: string) => ({
      matches: [{ relativePath: `src/${query}.ts` }],
      truncated: false,
    }));

    const controller = createWorkspaceFileTreeController({
      workspaceCwd: "/work/demo",
      listDirectory,
      searchFiles,
      searchDebounceMs: 0,
    });

    await controller.loadDirectory("");
    // Directories first, hidden excluded by default
    expect(
      controller.getState().visibleNodes.map((n) => n.relativePath),
    ).toEqual(["src", "z.txt"]);

    // Hidden host skips DOM render until visible + syncNow()
    const hiddenHost = document.body.appendChild(document.createElement("div"));
    hiddenHost.hidden = true;
    const tree = mountFileTree({
      container: hiddenHost,
      controller,
      onSelectFile() {},
    });
    expect(hiddenHost.querySelectorAll(".aui-file-tree__row")).toHaveLength(0);
    hiddenHost.hidden = false;
    tree.syncNow();
    expect(hiddenHost.querySelectorAll(".aui-file-tree__row")).toHaveLength(2);
    tree.destroy();
    hiddenHost.remove();

    // Responsive inline FileNavigator: push -> overlay -> fill + Escape return focus
    const navHost = document.body.appendChild(document.createElement("div"));
    const toggleBtn = document.body.appendChild(
      document.createElement("button"),
    );
    const modes: string[] = [];
    let closed = false;
    const nav = mountFileNavigator({
      container: navHost,
      controller,
      page: false,
      onSelectFile() {},
      onModeChange(m) {
        modes.push(m);
      },
      onClose() {
        closed = true;
      },
      getReturnFocusTarget: () => toggleBtn,
    });

    expect(nav.measureLayout(640)).toBe("push");
    expect(nav.measureLayout(460)).toBe("overlay");
    expect(nav.measureLayout(360)).toBe("fill");
    expect(modes).toContain("fill");

    // Embedded side-pane iframe (< 768px window width) still uses container width so 640px renders side-by-side push (never obscuring the editor with fill!)
    const origInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      value: 640,
      configurable: true,
    });
    try {
      expect(nav.measureLayout(640)).toBe("push");
      expect(nav.measureLayout(460)).toBe("overlay");
      expect(nav.measureLayout(360)).toBe("fill");
    } finally {
      Object.defineProperty(window, "innerWidth", {
        value: origInnerWidth,
        configurable: true,
      });
    }

    // Search renders <mark> highlight
    nav.searchInput.value = "app";
    nav.searchInput.dispatchEvent(new Event("input"));
    await Promise.resolve();
    await Promise.resolve();
    expect(navHost.querySelector("mark.aui-file-tree__mark")?.textContent).toBe(
      "app",
    );

    // First Escape clears search when focused in input, second closes navigator & restores focus
    nav.searchInput.focus();
    nav.searchInput.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(closed).toBe(false);
    expect(nav.searchInput.value).toBe("");
    nav.searchInput.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(closed).toBe(true);
    expect(document.activeElement).toBe(toggleBtn);

    // FilesPage revealPath expands nested directories
    const pageHost = document.body.appendChild(document.createElement("div"));
    const page = mountFilesPage({
      container: pageHost,
      controller,
      showHiddenToggle: false,
      onSelectFile() {},
    });
    const toggle = '[data-nav-action="toggle-hidden"]';
    expect(navHost.querySelector(toggle)).not.toBeNull();
    expect(pageHost.querySelector(toggle)).toBeNull();
    await page.revealPath("src/app.ts");
    expect(
      pageHost.querySelector('.aui-file-tree__item[data-path="src/app.ts"]'),
    ).not.toBeNull();

    page.destroy();
    nav.destroy();
    controller.destroy();
    pageHost.remove();
    navHost.remove();
    toggleBtn.remove();
  });

  it("preserves CRLF + BOM in FileViewer, calls loadFullForEdit on paged files, handles conflicts, confirmClose dialog, dehydrate/rehydrate, and stays decoupled from file-tree", async () => {
    // Structural decoupling invariant: file-viewer.ts must NOT import file-tree
    const viewerSrc = readFileSync(
      resolve(
        process.cwd(),
        "packages/cli/registry/targets/web-dom/ui/file-viewer.ts",
      ),
      "utf8",
    );
    expect(viewerSrc).not.toMatch(/from\s+["']\.\/file-tree/);

    // Pure CRLF + BOM round-trip
    const rawCrlfBom = "\uFEFFline1\r\nline2\r\n";
    const decoded = decodeEditableText(rawCrlfBom);
    expect(decoded.meta).toEqual({ eol: "\r\n", hasBom: true });
    expect(decoded.normalized).toBe("line1\nline2\n");
    expect(encodeEditableText(decoded.normalized, decoded.meta)).toBe(
      rawCrlfBom,
    );

    const host = document.body.appendChild(document.createElement("div"));
    const savedPayloads: Array<{
      content: string;
      force?: boolean | undefined;
    }> = [];
    let saveMode: "conflict" | "ok" = "conflict";
    let fullEditLoads = 0;

    const viewer = mountFileViewer({
      container: host,
      relativePath: "src/app.ts",
      onToggleNavigator() {},
      onReload: async () => ({
        kind: "text",
        relativePath: "src/app.ts",
        content: rawCrlfBom,
        size: rawCrlfBom.length,
        eof: true,
        version: "sha-reloaded",
        editable: true,
      }),
      onLoadMore: async () => ({
        content: "Tail\nline3\n",
        eof: true,
        nextOffset: 24,
      }),
      loadFullForEdit: async () => {
        fullEditLoads += 1;
        return {
          kind: "text",
          relativePath: "src/app.ts",
          content: rawCrlfBom,
          size: rawCrlfBom.length,
          eof: true,
          version: "sha-full",
          editable: true,
        };
      },
      onSave: async (params) => {
        savedPayloads.push({ content: params.content, force: params.force });
        if (saveMode === "conflict" && !params.force) {
          return {
            ok: false,
            conflict: true,
            message: "Modified on disk",
          };
        }
        return { ok: true, version: "sha-next" };
      },
    });

    // Partially paged source file with partial trailing line seam
    viewer.setDocument({
      kind: "text",
      relativePath: "src/app.ts",
      content: "line1\npart",
      size: 24,
      eof: false,
      nextOffset: 10,
      version: "1:24",
      editable: true,
    });
    expect(host.querySelectorAll(".aui-file-viewer__line")).toHaveLength(2);

    // Load more merges partial line cleanly (2 lines + "Tail\nline3\n" -> 3 lines total, line 2 = "partTail")
    const loadMoreBtn = host.querySelector<HTMLButtonElement>(
      ".aui-file-viewer__load-more button",
    )!;
    loadMoreBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    const linesAfter = Array.from(
      host.querySelectorAll<HTMLElement>(".aui-file-viewer__code"),
    ).map((el) => el.textContent);
    expect(linesAfter).toEqual(["line1", "partTail", "line3"]);

    // revealLine highlights line 2
    viewer.revealLine(2);
    expect(
      host
        .querySelector('.aui-file-viewer__line[data-line="2"]')
        ?.getAttribute("data-flash"),
    ).toBe("true");

    // Entering Edit when unhashed invokes loadFullForEdit() rather than stitching pages
    const entered = await viewer.enterEditMode();
    expect(entered).toBe(true);
    expect(fullEditLoads).toBe(1);
    expect(viewer.isDirty()).toBe(false);

    // Edit text and save -> conflict banner appears, preserving unsaved text
    const textarea = host.querySelector<HTMLTextAreaElement>(
      ".aui-file-viewer__editor",
    )!;
    textarea.value = "line1\nline2 edited\n";
    textarea.dispatchEvent(new Event("input"));
    expect(viewer.isDirty()).toBe(true);

    // Dirty viewer refuses dehydration
    expect(viewer.dehydrate()).toBe(false);

    // Trigger Ctrl+S save -> conflict banner
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true }),
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(
      host.querySelector<HTMLElement>('[data-banner="conflict"]')?.hidden,
    ).toBe(false);
    expect(savedPayloads[0]?.content).toBe("\uFEFFline1\r\nline2 edited\r\n");

    // Force overwrite succeeds & clears dirty
    host
      .querySelector<HTMLButtonElement>('[data-conflict-action="overwrite"]')!
      .click();
    await Promise.resolve();
    await Promise.resolve();
    expect(viewer.isDirty()).toBe(false);
    expect(savedPayloads[1]?.force).toBe(true);

    // Make dirty again and verify <dialog> confirmClose() Discard path
    textarea.value = "unsaved change";
    textarea.dispatchEvent(new Event("input"));
    const decisionPromise = viewer.confirmClose();
    const confirmDialog = document.body.querySelector<HTMLDialogElement>(
      "dialog.aui-file-viewer__confirm-dialog",
    )!;
    expect(confirmDialog).not.toBeNull();
    confirmDialog
      .querySelector<HTMLButtonElement>('[data-confirm-action="discard"]')!
      .click();
    expect(await decisionPromise).toBe("discard");
    expect(viewer.isDirty()).toBe(false);

    // Switch back to clean view & verify dehydrate() / rehydrate() + navigatorHost inert control
    viewer.setNavigatorOpen(true);
    viewer.setBodyInert(true);
    expect(viewer.navigatorHost.hidden).toBe(false);
    expect(viewer.bodyHost.inert).toBe(true);
    viewer.setBodyInert(false);

    viewer.setDocument({
      kind: "markdown",
      relativePath: "README.md",
      content: "# Intro\n\n[Jump](#intro)\n",
      size: 24,
      eof: true,
      editable: true,
    });
    expect(host.querySelector("h1")?.textContent).toBe("Intro");
    expect(viewer.dehydrate()).toBe(true);
    expect(viewer.isDehydrated()).toBe(true);
    await viewer.rehydrate();
    expect(viewer.isDehydrated()).toBe(false);

    viewer.destroy();
    host.remove();
  });

  it("keeps edits dirty when keystrokes arrive mid-save, guards dirty setDocument, and gates dehydrate on restorability", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    let resolveSave!: (res: { ok: true; version: string }) => void;

    const viewer = mountFileViewer({
      container: host,
      relativePath: "notes.txt",
      onSave: () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        }),
    });

    viewer.setDocument({
      kind: "text",
      relativePath: "notes.txt",
      content: "v1",
      size: 2,
      eof: true,
      version: "sha-v1",
      editable: true,
    });

    // Without onReload, dehydrate() refuses so content cannot be silently lost; rehydrate(nextDoc) still works if provided
    expect(viewer.dehydrate()).toBe(false);

    await viewer.enterEditMode();
    const textarea = host.querySelector<HTMLTextAreaElement>(
      ".aui-file-viewer__editor",
    )!;
    textarea.value = "v1-edit";
    textarea.dispatchEvent(new Event("input"));
    expect(viewer.isDirty()).toBe(true);

    // setDocument refuses to discard dirty edits unless { force: true }
    expect(
      viewer.setDocument({
        kind: "text",
        relativePath: "other.txt",
        content: "other",
        size: 5,
        eof: true,
        editable: true,
      }),
    ).toBe(false);
    expect(textarea.value).toBe("v1-edit");

    // Start saving "v1-edit" programmatically (as invoked by tab context menu), then type "-MORE" before the save resolves
    expect(viewer.canSave()).toBe(true);
    void viewer.save();
    expect(viewer.isSaving()).toBe(true);
    textarea.value = "v1-edit-MORE";
    textarea.dispatchEvent(new Event("input"));
    resolveSave({ ok: true, version: "sha-v1-edit" });
    await Promise.resolve();
    await Promise.resolve();

    // Unsaved suffix typed during save MUST remain dirty
    expect(viewer.isDirty()).toBe(true);
    // Editor suppresses outer focus ring (focus shown via text caret)
    expect(textarea.dataset["auiFocusSuppress"]).toBe("true");

    // Escape in editor returns focus to single mode toggle button (not Copy path)
    textarea.focus();
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(
      (document.activeElement as HTMLElement | null)?.dataset["viewerAction"],
    ).toBe("toggle-mode");

    // Force-switching document succeeds and resets dirty state
    expect(
      viewer.setDocument(
        {
          kind: "text",
          relativePath: "other.txt",
          content: "other",
          size: 5,
          eof: true,
          editable: true,
        },
        { force: true },
      ),
    ).toBe(true);
    expect(viewer.isDirty()).toBe(false);

    viewer.destroy();
    host.remove();
  });

  it("enforces FileTree roving tabindex, valid ARIA tree ownership, exclusion checkbox focus preservation, and honest empty search copy", async () => {
    const controller = createWorkspaceFileTreeController({
      workspaceCwd: "/work/demo",
      listDirectory: async () => ({
        relativePath: "",
        entries: [
          { name: "a.ts", relativePath: "a.ts", kind: "file" },
          { name: "b.ts", relativePath: "b.ts", kind: "file" },
        ],
      }),
      searchFiles: async () => ({ matches: [], truncated: false }),
      searchDebounceMs: 0,
    });
    await controller.loadDirectory("");

    const host = document.body.appendChild(document.createElement("div"));
    const nav = mountFileNavigator({
      container: host,
      controller,
      page: true,
      onSelectFile() {},
      onTogglePinFile() {},
    });

    const treeRole = host.querySelector('[role="tree"]');
    expect(treeRole?.classList.contains("aui-file-tree__list")).toBe(true);
    const items = Array.from(
      host.querySelectorAll<HTMLButtonElement>('[role="treeitem"]'),
    );
    expect(items).toHaveLength(2);
    expect(items.map((el) => el.tabIndex)).toEqual([0, -1]);

    // Pin and More row buttons are out of Tab order (tabIndex === -1)
    for (const btn of host.querySelectorAll<HTMLButtonElement>(
      ".aui-file-tree__pin-btn, .aui-file-tree__more-btn",
    )) {
      expect(btn.tabIndex).toBe(-1);
    }

    // ArrowDown moves roving tabIndex from item 0 to item 1
    items[0]!.focus();
    items[0]!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(document.activeElement).toBe(items[1]);
    expect(items.map((el) => el.tabIndex)).toEqual([-1, 0]);

    // Toggling an exclusion checkbox preserves focus on the exact same checkbox node
    host
      .querySelector<HTMLButtonElement>('[data-nav-action="search-settings"]')!
      .click();
    const firstRuleCheckbox = document.body.querySelector<HTMLInputElement>(
      ".aui-file-nav__rules-list input[type='checkbox']",
    )!;
    firstRuleCheckbox.focus();
    firstRuleCheckbox.click();
    expect(firstRuleCheckbox.isConnected).toBe(true);
    expect(document.activeElement).toBe(firstRuleCheckbox);

    // Default empty search must NOT emit vacuous "Filters active" hint
    nav.searchInput.value = "does-not-exist";
    nav.searchInput.dispatchEvent(new Event("input"));
    await Promise.resolve();
    await Promise.resolve();
    const status = host.querySelector(".aui-file-nav__status span")!;
    expect(status.textContent).toBe("No matching files");

    nav.destroy();
    controller.destroy();
    host.remove();
  });

  it("preserves focus on dialog workspace chips, filters dialog Pinned under search, and avoids duplicating pinned sessions in the dialog flat list", () => {
    const identityHost = document.body.appendChild(
      document.createElement("div"),
    );
    const organizer = mountSessionOrganizer({
      layout: "dialog",
      identityHost,
      initialData: {
        activeId: "s-1",
        rows: [
          { id: "s-1", title: "Pinned Chat", pinned: true, updatedAt: 2000 },
          { id: "s-2", title: "Regular Chat", updatedAt: 1000 },
        ],
        groups: [
          {
            key: "/work/alpha",
            label: "alpha",
            rows: [
              {
                id: "s-1",
                title: "Pinned Chat",
                pinned: true,
                updatedAt: 2000,
              },
              { id: "s-2", title: "Regular Chat", updatedAt: 1000 },
            ],
          },
        ],
      },
      onSelect() {},
      onOpenGroupFiles() {},
    });

    organizer.open();
    // Pinned session appears in dialog Pinned section, NOT duplicated in flat main list
    expect(
      organizer.dialog.querySelector(
        '.aui-organizer__dialog-pinned [data-pinned-session-id="s-1"]',
      ),
    ).not.toBeNull();
    expect(
      organizer.dialog.querySelector(
        '.aui-organizer__list [data-session-id="s-1"]',
      ),
    ).toBeNull();
    expect(
      organizer.dialog.querySelector(
        '.aui-organizer__list [data-session-id="s-2"]',
      ),
    ).not.toBeNull();

    // Workspace chip retains DOM identity and keyboard focus across organizer.update()
    const wsChip = organizer.dialog.querySelector<HTMLButtonElement>(
      '.aui-organizer__dialog-ws-btn[data-group-key="/work/alpha"]',
    )!;
    wsChip.focus();
    organizer.update({
      activeId: "s-1",
      activeFilesGroupKey: "/work/alpha",
      rows: [
        { id: "s-1", title: "Pinned Chat", pinned: true, updatedAt: 2000 },
        { id: "s-2", title: "Regular Chat", updatedAt: 1000 },
      ],
      groups: [
        {
          key: "/work/alpha",
          label: "alpha",
          rows: [
            { id: "s-1", title: "Pinned Chat", pinned: true, updatedAt: 2000 },
            { id: "s-2", title: "Regular Chat", updatedAt: 1000 },
          ],
        },
      ],
    });
    expect(wsChip.isConnected).toBe(true);
    expect(document.activeElement).toBe(wsChip);
    expect(wsChip.getAttribute("aria-pressed")).toBe("true");

    // Active searchQuery filters the dialog Pinned section too
    organizer.update({
      activeId: "s-1",
      searchQuery: "no-such-session",
      rows: [
        { id: "s-1", title: "Pinned Chat", pinned: true, updatedAt: 2000 },
        { id: "s-2", title: "Regular Chat", updatedAt: 1000 },
      ],
    });
    expect(
      organizer.dialog.querySelector<HTMLElement>(
        ".aui-organizer__dialog-pinned",
      )?.hidden,
    ).toBe(true);

    organizer.destroy();
    identityHost.remove();
  });

  it("blocks editing on mixed line endings, confirms before discarding on conflict reload, and handles malformed markdown anchors", async () => {
    expect(DEFAULT_EXCLUDED_PATHS).toContain("target");

    expect(hasMixedLineEndings("a\r\nb\nc\r\n")).toBe(true);
    expect(hasMixedLineEndings("a\rb\n")).toBe(true);
    expect(hasMixedLineEndings("a\r")).toBe(true);
    expect(hasMixedLineEndings("a\r\nb\r\n")).toBe(false);
    expect(hasMixedLineEndings("a\nb\n")).toBe(false);

    const viewerHost = document.body.appendChild(document.createElement("div"));
    const reloadFn = vi.fn(async () => ({
      kind: "text" as const,
      relativePath: "mixed.txt",
      content: "fresh\n",
      size: 6,
      eof: true,
      version: "sha-fresh",
      editable: true,
    }));
    const viewer = mountFileViewer({
      container: viewerHost,
      relativePath: "mixed.txt",
      onSave: async () => ({
        ok: false,
        conflict: true,
        message: "Modified externally",
      }),
      onReload: reloadFn,
    });

    viewer.setDocument({
      kind: "text",
      relativePath: "mixed.txt",
      content: "a\r\nb\nc\r\n",
      size: 8,
      eof: true,
      version: "sha-mixed",
      editable: true,
    });
    expect(await viewer.enterEditMode()).toBe(false);

    // Malformed percent-encoded markdown anchor must not throw URIError
    viewer.setDocument({
      kind: "markdown",
      relativePath: "doc.md",
      content: "# Heading\n\n[Broken](#bad%anchor)\n",
      size: 32,
      eof: true,
      version: "sha-md",
      editable: true,
    });
    const brokenAnchor = viewerHost.querySelector<HTMLAnchorElement>(
      'a[href="#bad%anchor"]',
    )!;
    expect(() => brokenAnchor.click()).not.toThrow();

    // Context-accurate confirmClose prompt + conflict reload confirmation
    await viewer.enterEditMode();
    const editor = viewerHost.querySelector<HTMLTextAreaElement>(
      ".aui-file-viewer__editor",
    )!;
    editor.value = "# Heading\n\nedited\n";
    editor.dispatchEvent(new Event("input"));

    const switchDecision = viewer.confirmClose("switch");
    const confirmDialog = document.body.querySelector<HTMLDialogElement>(
      "dialog.aui-file-viewer__confirm-dialog",
    )!;
    expect(
      confirmDialog.querySelector(".aui-file-viewer__confirm-text")
        ?.textContent,
    ).toContain("before switching to View mode");
    confirmDialog
      .querySelector<HTMLButtonElement>('[data-confirm-action="cancel"]')!
      .click();
    expect(await switchDecision).toBe("cancel");

    // Trigger conflict banner via save(), click Reload from disk -> opens confirm dialog instead of instant wipe
    await viewer.save();
    viewerHost
      .querySelector<HTMLButtonElement>('[data-conflict-action="reload"]')!
      .click();
    await Promise.resolve();
    expect(reloadFn).not.toHaveBeenCalled();
    expect(
      confirmDialog.querySelector<HTMLButtonElement>(
        '[data-confirm-action="save"]',
      )?.hidden,
    ).toBe(true);
    confirmDialog
      .querySelector<HTMLButtonElement>('[data-confirm-action="discard"]')!
      .click();
    await vi.waitFor(() => expect(reloadFn).toHaveBeenCalledTimes(1));

    viewer.destroy();
    viewerHost.remove();
  });

  it("batches revealPath notifications and prevents stale directory loads from overwriting forced reloads", async () => {
    let notifyCount = 0;
    const ctrl = createWorkspaceFileTreeController({
      workspaceCwd: "/work/repo",
      listDirectory: async (rel) => {
        const map: Record<
          string,
          Array<{
            name: string;
            relativePath: string;
            kind: "directory" | "file";
          }>
        > = {
          "": [{ name: "a", relativePath: "a", kind: "directory" }],
          a: [{ name: "b", relativePath: "a/b", kind: "directory" }],
          "a/b": [{ name: "c", relativePath: "a/b/c", kind: "directory" }],
          "a/b/c": [{ name: "d.ts", relativePath: "a/b/c/d.ts", kind: "file" }],
        };
        return { relativePath: rel, entries: map[rel] ?? [] };
      },
      searchFiles: async () => ({ matches: [] }),
    });
    ctrl.subscribe(() => {
      notifyCount += 1;
    });
    await ctrl.revealPath("a/b/c/d.ts");
    expect(notifyCount).toBeLessThanOrEqual(2);
    expect(ctrl.getState().rootDirState?.status).toBe("ready");
    ctrl.destroy();

    // Forced reload supersedes an earlier slow in-flight load for the same directory
    const resolvers: Array<
      (res: {
        relativePath: string;
        entries: Array<{ name: string; relativePath: string; kind: "file" }>;
      }) => void
    > = [];
    const raceCtrl = createWorkspaceFileTreeController({
      workspaceCwd: "/work/race",
      listDirectory: () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        }),
      searchFiles: async () => ({ matches: [] }),
    });
    const staleLoad = raceCtrl.loadDirectory("");
    const freshLoad = raceCtrl.loadDirectory("", { force: true });
    expect(resolvers).toHaveLength(2);
    resolvers[1]!({
      relativePath: "",
      entries: [{ name: "fresh.ts", relativePath: "fresh.ts", kind: "file" }],
    });
    await freshLoad;
    resolvers[0]!({
      relativePath: "",
      entries: [{ name: "stale.ts", relativePath: "stale.ts", kind: "file" }],
    });
    await staleLoad;
    expect(
      raceCtrl
        .getState()
        .rootDirState?.entries.map((entry) => entry.relativePath),
    ).toEqual(["fresh.ts"]);
    raceCtrl.destroy();
  });

  it("supports dock tab status dots, custom context menu, upsertTab field preservation, and same-workspace pinned file disambiguation", async () => {
    const dockHost = document.body.appendChild(document.createElement("div"));
    const customActions: Array<{ tabId: string; actionId: string }> = [];
    const dock = mountCompanionDock({
      container: dockHost,
      getTabContextMenuItems: (tabId) =>
        tabId === "file:ws.md"
          ? [
              { id: "save", label: "Save", disabled: false },
              { id: "toggle-pin", label: "Unpin" },
            ]
          : [],
      onTabContextMenuAction: (tabId, actionId) => {
        customActions.push({ tabId, actionId });
      },
    });
    dock.upsertTab(
      {
        id: "side-chat",
        label: "Side Chat",
        icon: "chat",
        status: "running",
        content: document.createElement("div"),
      },
      { activate: true },
    );
    const statusDot = dockHost.querySelector<HTMLElement>(
      ".aui-dock__tab-status",
    )!;
    expect(statusDot.hidden).toBe(false);
    expect(statusDot.dataset["status"]).toBe("running");
    dock.updateTab("side-chat", { status: "requires_action" });
    expect(statusDot.dataset["status"]).toBe("requires_action");
    dock.updateTab("side-chat", { status: "idle" });
    expect(statusDot.hidden).toBe(true);

    const fileContent = document.createElement("div");
    dock.upsertTab(
      {
        id: "file:ws.md",
        label: "ws.md",
        icon: "file-markdown",
        pinned: true,
        dirty: true,
        content: fileContent,
      },
      { activate: true },
    );
    const fileChip = dockHost.querySelector<HTMLElement>(
      '.aui-dock__chip[data-tab-id="file:ws.md"]',
    )!;
    expect(fileChip.dataset["pinned"]).toBe("true");
    expect(fileChip.dataset["dirty"]).toBe("true");
    const end = fileChip.querySelector(".aui-dock__tab-end")!;
    expect(
      end.querySelectorAll(
        ":scope > .aui-dock__tab-pin, :scope > .aui-dock__tab-dirty",
      ),
    ).toHaveLength(2);
    expect(
      fileChip.querySelector<HTMLElement>(".aui-dock__tab-pin")?.hidden,
    ).toBe(false);
    expect(
      fileChip.querySelector<HTMLElement>(".aui-dock__tab-dirty")?.hidden,
    ).toBe(false);

    // Re-upserting an existing tab with only label/content preserves dirty, pinned, and icon
    dock.upsertTab({
      id: "file:ws.md",
      label: "ws-renamed.md",
      content: fileContent,
    });
    expect(fileChip.dataset["pinned"]).toBe("true");
    expect(fileChip.dataset["dirty"]).toBe("true");

    // Right-click tab opens custom Save / Unpin menu items before Close
    fileChip.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    const saveItem = document.body.querySelector<HTMLButtonElement>(
      '.aui-menu [data-menu-id="save"]',
    )!;
    expect(saveItem).not.toBeNull();
    expect(
      document.body.querySelector('.aui-menu [data-menu-id="toggle-pin"]'),
    ).not.toBeNull();
    saveItem.click();
    await Promise.resolve();
    expect(customActions).toEqual([{ tabId: "file:ws.md", actionId: "save" }]);

    dock.updateTab("file:ws.md", { pinned: false, dirty: false });
    expect(fileChip.dataset["pinned"]).toBe("false");
    expect(
      fileChip.querySelector<HTMLElement>(".aui-dock__tab-pin")?.hidden,
    ).toBe(true);
    expect(
      fileChip.querySelector<HTMLElement>(".aui-dock__tab-dirty")?.hidden,
    ).toBe(true);
    dock.destroy();
    dockHost.remove();

    // Same-workspace pinned file name collision disambiguates via parent directory
    const idHost = document.body.appendChild(document.createElement("div"));
    const trHost = document.body.appendChild(document.createElement("div"));
    const org = mountSessionOrganizer({
      layout: "tree",
      identityHost: idHost,
      treeHost: trHost,
      initialData: {
        rows: [],
        pinnedFiles: [
          {
            id: "f-a",
            workspaceCwd: "/work/alpha",
            relativePath: "packages/a/README.md",
            name: "README.md",
            workspaceLabel: "alpha",
          },
          {
            id: "f-b",
            workspaceCwd: "/work/alpha",
            relativePath: "packages/b/README.md",
            name: "README.md",
            workspaceLabel: "alpha",
          },
        ],
      },
      onSelect() {},
    });
    expect(
      trHost.querySelector(
        '[data-pinned-file-id="f-a"] .aui-organizer__pinned-suffix',
      )?.textContent,
    ).toBe("packages/a");
    expect(
      trHost.querySelector(
        '[data-pinned-file-id="f-b"] .aui-organizer__pinned-suffix',
      )?.textContent,
    ).toBe("packages/b");
    org.destroy();
    idHost.remove();
    trHost.remove();
  });

  it("supports desktop companion fullscreen, dock fullscreen button, and FileViewer defaultMode='edit'", async () => {
    // 1. WorkbenchShell desktop fullscreen covers sidebar + primary, restores both on exit, and preserves across narrow resize
    const shHost = document.body.appendChild(document.createElement("div"));
    const sh = mountWorkbenchShell({
      container: shHost,
      initialWidthPx: 1280,
      initialCompanionOpen: true,
    });
    expect(sh.getLayout().companionMode).toBe("split");
    expect(sh.getLayout().companionFullscreen).toBe(false);
    expect(sh.sidebarEl.hidden).toBe(false);
    expect(sh.primaryHost.hidden).toBe(false);

    expect(sh.toggleCompanionFullscreen()).toBe(true);
    expect(sh.getLayout().companionMode).toBe("fullscreen");
    expect(sh.getLayout().companionFullscreen).toBe(true);
    expect(sh.root.dataset["companionMode"]).toBe("fullscreen");
    expect(sh.sidebarEl.hidden).toBe(true);
    expect(sh.primaryHost.hidden).toBe(true);
    expect(sh.companionHost.hidden).toBe(false);
    expect(sh.companionResizer.hidden).toBe(true);

    // Resizing narrow -> wide preserves manual fullscreen choice (matches DSH)
    sh.measureLayout(440);
    expect(sh.getLayout().companionMode).toBe("closed");
    sh.measureLayout(1280);
    expect(sh.getLayout().companionMode).toBe("fullscreen");

    // Exiting fullscreen restores sidebar and split view
    expect(sh.toggleCompanionFullscreen()).toBe(false);
    expect(sh.getLayout().companionMode).toBe("split");
    expect(sh.sidebarEl.hidden).toBe(false);
    expect(sh.primaryHost.hidden).toBe(false);
    expect(sh.companionResizer.hidden).toBe(false);

    // Closing companion while fullscreen resets fullscreen so reopen starts in split
    sh.setCompanionFullscreen(true);
    expect(sh.getLayout().companionMode).toBe("fullscreen");
    sh.setCompanionOpen(false);
    sh.setCompanionOpen(true);
    expect(sh.getLayout().companionMode).toBe("split");

    sh.destroy();
    shHost.remove();

    // 2. CompanionDock + button, fullscreen toggle button, and dedicated Start guide launcher
    const dockHost = document.body.appendChild(document.createElement("div"));
    let fsToggles = 0;
    let addTabClicks = 0;
    const dock = mountCompanionDock({
      container: dockHost,
      onRequestAddTab: () => {
        addTabClicks += 1;
      },
      onRequestToggleFullscreen: () => {
        fsToggles += 1;
      },
    });
    expect(dock.addTabBtn.hidden).toBe(false);
    dock.addTabBtn.click();
    expect(addTabClicks).toBe(1);
    dock.setAddTabVisible(false);
    expect(dock.addTabBtn.hidden).toBe(true);
    expect(dock.fullscreenBtn.hidden).toBe(false);
    expect(dock.fullscreenBtn.getAttribute("aria-pressed")).toBe("false");
    expect(dock.stripActionsEl.firstElementChild).toBe(dock.fullscreenBtn);
    dock.fullscreenBtn.click();
    expect(fsToggles).toBe(1);
    dock.setFullscreenState(true);
    expect(dock.fullscreenBtn.getAttribute("aria-pressed")).toBe("true");
    expect(dock.fullscreenBtn.getAttribute("aria-label")).toBe(
      "Exit full screen",
    );
    dock.setFullscreenState(false, { hidden: true });
    expect(dock.fullscreenBtn.hidden).toBe(true);

    const guideHost = document.createElement("div");
    const pickedGuideEntries: string[] = [];
    const controls = document.createElement("button");
    const guide = mountCompanionGuide({
      container: guideHost,
      controls,
      entries: [
        {
          id: "side-chat",
          title: "Side Chat",
          description: "Isolated companion conversation",
          icon: "chat",
        },
        {
          id: "files",
          title: "Files",
          description: "Browse workspace files",
          icon: "files",
        },
      ],
      onSelect: (id) => {
        pickedGuideEntries.push(id);
      },
    });
    dock.upsertTab(
      {
        id: "guide",
        label: "Start",
        icon: "compass",
        content: guideHost,
      },
      { activate: true },
    );
    const guideBtns = dockHost.querySelectorAll<HTMLButtonElement>(
      ".aui-dock-guide__entry",
    );
    expect(guideBtns).toHaveLength(2);
    guideBtns[1]!.click();
    expect(pickedGuideEntries).toEqual(["files"]);
    guide.setEntries([]);
    expect(controls.parentElement).toBe(guide.root);
    expect(controls.nextElementSibling?.className).toBe("aui-dock-guide__list");
    guide.destroy();
    dock.destroy();
    dockHost.remove();

    // 3. FileViewer defaultMode='edit' opens complete editable files straight into edit, auto-upgrades paged files, allows clean dehydration, and falls back for read-only
    const fvHost = document.body.appendChild(document.createElement("div"));
    let fullLoads = 0;
    const viewer = mountFileViewer({
      container: fvHost,
      relativePath: "README.md",
      defaultMode: "edit",
      onReload: async () => undefined,
      loadFullForEdit: async () => {
        fullLoads += 1;
        return {
          kind: "text",
          relativePath: "paged.txt",
          content: "line1\nline2\nline3\n",
          size: 18,
          eof: true,
          version: "sha-full",
          editable: true,
        };
      },
      onSave: async () => ({ ok: true, version: "sha-saved" }),
    });

    // Complete editable Markdown opens directly in Edit mode with single icon toggle (no Save/Pin header buttons)
    viewer.setDocument({
      kind: "markdown",
      relativePath: "README.md",
      content: "# Heading\n\nBody text\n",
      size: 21,
      eof: true,
      version: "sha-md",
      editable: true,
    });
    expect(viewer.getMode()).toBe("edit");
    expect(fvHost.querySelector('[data-viewer-action="save"]')).toBeNull();
    expect(fvHost.querySelector('[data-viewer-action="pin"]')).toBeNull();
    const modeToggleBtn = fvHost.querySelector<HTMLButtonElement>(
      'button[data-viewer-action="toggle-mode"]',
    )!;
    expect(modeToggleBtn).not.toBeNull();
    expect(modeToggleBtn.dataset["icon"]).toBe("preview");
    expect(modeToggleBtn.dataset["mode"]).toBe("edit");
    const ta = fvHost.querySelector<HTMLTextAreaElement>(
      "textarea.aui-file-viewer__editor",
    )!;
    expect(ta).not.toBeNull();
    expect(ta.dataset["auiFocusSuppress"]).toBe("true");
    expect(ta.value).toBe("# Heading\n\nBody text\n");

    // Clicking single mode toggle switches to Preview and swaps icon to file-code,
    // staying in the same slot to the right of Copy (left of Reload/Navigator) in both modes!
    modeToggleBtn.click();
    await vi.waitFor(() => {
      expect(viewer.getMode()).toBe("view");
      expect(modeToggleBtn.dataset["icon"]).toBe("file-code");
    });
    const visibleToolbarActions = Array.from(
      fvHost.querySelectorAll<HTMLButtonElement>(
        ".aui-file-viewer__toolbar > button:not([hidden])",
      ),
    ).map(
      (b) => b.dataset["viewerAction"] ?? b.dataset["filesNavigatorToggle"],
    );
    expect(visibleToolbarActions.indexOf("copy")).toBeGreaterThanOrEqual(0);
    expect(visibleToolbarActions.indexOf("toggle-mode")).toBe(
      visibleToolbarActions.indexOf("copy") + 1,
    );
    modeToggleBtn.click();
    await vi.waitFor(() => {
      expect(viewer.getMode()).toBe("edit");
      expect(modeToggleBtn.dataset["icon"]).toBe("preview");
    });

    // revealLine selects target line inside textarea in edit mode
    const taAfter = fvHost.querySelector<HTMLTextAreaElement>(
      "textarea.aui-file-viewer__editor",
    )!;
    viewer.revealLine(3);
    expect(
      taAfter.value.slice(taAfter.selectionStart, taAfter.selectionEnd),
    ).toBe("Body text");

    // Clean edit-mode tab still supports LRU dehydration
    expect(viewer.dehydrate()).toBe(true);
    expect(viewer.isDehydrated()).toBe(true);

    // Paged editable file auto-invokes loadFullForEdit and upgrades to Edit mode
    viewer.setDocument(
      {
        kind: "text",
        relativePath: "paged.txt",
        content: "line1\n",
        size: 150_000,
        eof: false,
        nextOffset: 6,
        editable: true,
      },
      { force: true },
    );
    await vi.waitFor(() => {
      expect(fullLoads).toBe(1);
      expect(viewer.getMode()).toBe("edit");
    });

    // Read-only file gracefully stays in view mode with zero error notice
    viewer.setDocument(
      {
        kind: "text",
        relativePath: "readonly.txt",
        content: "a\r\nb\nc\n",
        size: 7,
        eof: true,
        version: "sha-ro",
        editable: true,
      },
      { force: true },
    );
    expect(viewer.getMode()).toBe("view");
    expect(
      fvHost.querySelector<HTMLElement>(".aui-file-viewer__notice")?.hidden,
    ).toBe(true);

    viewer.destroy();
    fvHost.remove();
  });

  it("provides VS Code-style node-type-aware FileTree context menus (New File/Folder, Reveal in File Manager, Copy Path/Relative Path, Rename) and IME-safe inline creation & F2 rename", async () => {
    expect(joinWorkspaceAbsolutePath("/work/demo", "src/app.ts")).toBe(
      "/work/demo/src/app.ts",
    );
    expect(joinWorkspaceAbsolutePath("C:\\Work\\Demo\\", "src/app.ts")).toBe(
      "C:\\Work\\Demo\\src\\app.ts",
    );

    const createdFiles: Array<{ parent: string; name: string }> = [];
    const createdFolders: Array<{ parent: string; name: string }> = [];
    const renamedItems: Array<{
      oldRel: string;
      newRel: string;
      kind: string;
    }> = [];
    const revealedItems: Array<{ rel: string; kind: string }> = [];
    const copiedEvents: Array<{ path: string; kind?: string }> = [];

    const controller = createWorkspaceFileTreeController({
      workspaceCwd: "/work/demo",
      listDirectory: async (rel) => {
        if (rel === "") {
          return {
            relativePath: "",
            entries: [
              { name: "src", relativePath: "src", kind: "directory" },
              { name: "README.md", relativePath: "README.md", kind: "file" },
            ],
          };
        }
        if (rel === "src") {
          return {
            relativePath: "src",
            entries: [
              { name: "index.ts", relativePath: "src/index.ts", kind: "file" },
            ],
          };
        }
        return { relativePath: rel, entries: [] };
      },
      searchFiles: async () => ({ matches: [] }),
    });
    await controller.loadDirectory("");

    const host = document.body.appendChild(document.createElement("div"));
    const tree = mountFileTree({
      container: host,
      controller,
      onSelectFile() {},
      onTogglePinFile() {},
      onCreateFile(parent, name) {
        createdFiles.push({ parent, name });
      },
      onCreateFolder(parent, name) {
        createdFolders.push({ parent, name });
      },
      onRename(oldRel, newRel, kind) {
        renamedItems.push({ oldRel, newRel, kind });
      },
      onRevealInFileManager(rel, kind) {
        revealedItems.push({ rel, kind });
      },
      onCopyPath(copiedPath, _ok, kind) {
        copiedEvents.push({ path: copiedPath, ...(kind ? { kind } : {}) });
      },
    });

    // 1. Directory row context menu has New File, New Folder, Reveal, Copy Path, Copy Relative Path, Rename (NO Open or Pin!)
    const srcRow = host.querySelector<HTMLElement>(
      '.aui-file-tree__row[data-path="src"]',
    )!;
    srcRow.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    const dirMenuIds = Array.from(
      document.body.querySelectorAll<HTMLElement>(".aui-menu [data-menu-id]"),
    ).map((el) => el.dataset["menuId"]);
    expect(dirMenuIds).toEqual([
      "new-file",
      "new-folder",
      "reveal-in-file-manager",
      "copy-absolute-path",
      "copy-relative-path",
      "rename",
    ]);

    // Click New File inside src -> expands src and opens inline edit input at depth 1
    document.body
      .querySelector<HTMLButtonElement>('.aui-menu [data-menu-id="new-file"]')!
      .click();
    const createInput = await vi.waitFor(() => {
      const inp = host.querySelector<HTMLInputElement>(
        'input[data-tree-edit-input="create-file"]',
      );
      expect(inp).not.toBeNull();
      return inp!;
    });
    createInput.value = "utils.ts";
    createInput.dispatchEvent(new Event("input"));
    // IME composing Enter MUST NOT submit
    createInput.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        isComposing: true,
        bubbles: true,
      }),
    );
    expect(createdFiles).toHaveLength(0);
    // Normal Enter submits
    createInput.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await vi.waitFor(() => {
      expect(createdFiles).toEqual([{ parent: "src", name: "utils.ts" }]);
    });

    // 2. File row context menu includes Open & Pin in addition to New File/Folder, Reveal, Copy Path/Relative Path, Rename
    const readmeRow = host.querySelector<HTMLElement>(
      '.aui-file-tree__row[data-path="README.md"]',
    )!;
    readmeRow.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    const fileMenuIds = Array.from(
      document.body.querySelectorAll<HTMLElement>(".aui-menu [data-menu-id]"),
    ).map((el) => el.dataset["menuId"]);
    expect(fileMenuIds).toEqual([
      "open",
      "pin",
      "new-file",
      "new-folder",
      "reveal-in-file-manager",
      "copy-absolute-path",
      "copy-relative-path",
      "rename",
    ]);

    // Reveal in File Manager triggers callback with file path & kind
    const revealBtn = document.body.querySelector<HTMLButtonElement>(
      '.aui-menu [data-menu-id="reveal-in-file-manager"]',
    )!;
    expect(revealBtn.textContent).toBe("Reveal in File Manager");
    revealBtn.click();
    await vi.waitFor(() => {
      expect(revealedItems).toEqual([{ rel: "README.md", kind: "file" }]);
    });

    // Copy Path copies full absolute path
    readmeRow.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    document.body
      .querySelector<HTMLButtonElement>(
        '.aui-menu [data-menu-id="copy-absolute-path"]',
      )!
      .click();
    await vi.waitFor(() => {
      expect(copiedEvents).toContainEqual({
        path: "/work/demo/README.md",
        kind: "absolute",
      });
    });

    // Copy Relative Path copies relative path
    readmeRow.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    document.body
      .querySelector<HTMLButtonElement>(
        '.aui-menu [data-menu-id="copy-relative-path"]',
      )!
      .click();
    await vi.waitFor(() => {
      expect(copiedEvents).toContainEqual({
        path: "README.md",
        kind: "relative",
      });
    });

    // 3. F2 on focused file row opens inline rename with basename before extension selected!
    const readmeBtn = readmeRow.querySelector<HTMLButtonElement>(
      ".aui-file-tree__item",
    )!;
    readmeBtn.focus();
    readmeBtn.dispatchEvent(
      new KeyboardEvent("keydown", { key: "F2", bubbles: true }),
    );
    const renameInput = host.querySelector<HTMLInputElement>(
      'input[data-tree-edit-input="rename"]',
    )!;
    expect(renameInput).not.toBeNull();
    expect(renameInput.value).toBe("README.md");
    expect(
      renameInput.value.slice(
        renameInput.selectionStart ?? 0,
        renameInput.selectionEnd ?? 0,
      ),
    ).toBe("README");
    renameInput.value = "GUIDE.md";
    renameInput.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await vi.waitFor(() => {
      expect(renamedItems).toEqual([
        { oldRel: "README.md", newRel: "GUIDE.md", kind: "file" },
      ]);
    });

    // 4. Root context menu creates folder at workspace root
    tree.root.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    document.body
      .querySelector<HTMLButtonElement>(
        '.aui-menu [data-menu-id="new-folder"]',
      )!
      .click();
    const folderInput = await vi.waitFor(() => {
      const inp = host.querySelector<HTMLInputElement>(
        'input[data-tree-edit-input="create-folder"]',
      );
      expect(inp).not.toBeNull();
      return inp!;
    });
    folderInput.value = "docs";
    folderInput.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await vi.waitFor(() => {
      expect(createdFolders).toEqual([{ parent: "", name: "docs" }]);
    });

    // 5. renameDirectoryPrefix preserves expanded state under renamed directory
    await controller.setDirectoryExpanded("src", true);
    controller.renameDirectoryPrefix("src", "lib");
    expect(controller.getState().expandedDirs.has("lib")).toBe(true);
    expect(controller.getState().expandedDirs.has("src")).toBe(false);

    tree.destroy();
    controller.destroy();
    host.remove();
  });

  it("supports drag-and-drop moving files and folders into folders, sibling enclosing folders, and workspace root while rejecting invalid moves", async () => {
    // Pure helper validation
    expect(resolveTreeMoveTarget("README.md", "file", "src")).toEqual({
      valid: true,
      sourceRelativePath: "README.md",
      sourceParent: "",
      targetDir: "src",
      destinationRelativePath: "src/README.md",
    });
    expect(resolveTreeMoveTarget("src/index.ts", "file", "src")).toEqual({
      valid: false,
    });
    expect(resolveTreeMoveTarget("README.md", "file", "")).toEqual({
      valid: false,
    });
    expect(resolveTreeMoveTarget("src", "directory", "src")).toEqual({
      valid: false,
    });
    expect(resolveTreeMoveTarget("src", "directory", "src/nested")).toEqual({
      valid: false,
    });
    expect(resolveTreeMoveTarget("src/index.ts", "file", "")).toEqual({
      valid: true,
      sourceRelativePath: "src/index.ts",
      sourceParent: "src",
      targetDir: "",
      destinationRelativePath: "index.ts",
    });

    const movedEvents: Array<{ src: string; dst: string; kind: string }> = [];
    const controller = createWorkspaceFileTreeController({
      workspaceCwd: "/work/demo",
      listDirectory: async (rel) => {
        if (rel === "") {
          return {
            relativePath: "",
            entries: [
              { name: "docs", relativePath: "docs", kind: "directory" },
              {
                name: "library",
                relativePath: "library",
                kind: "directory",
                readOnly: true,
              },
              { name: "src", relativePath: "src", kind: "directory" },
              { name: "README.md", relativePath: "README.md", kind: "file" },
            ],
          };
        }
        if (rel === "library")
          return {
            relativePath: rel,
            entries: [
              { name: "child", relativePath: "library/child", kind: "file" },
            ],
          };
        if (rel === "src") {
          return {
            relativePath: "src",
            entries: [
              { name: "sub", relativePath: "src/sub", kind: "directory" },
              { name: "index.ts", relativePath: "src/index.ts", kind: "file" },
              {
                name: "locked",
                relativePath: "src/locked",
                kind: "file",
                readOnly: true,
              },
            ],
          };
        }
        return { relativePath: rel, entries: [] };
      },
      searchFiles: async () => ({ matches: [] }),
    });
    await controller.loadDirectory("");
    await controller.setDirectoryExpanded("src", true);
    await controller.setDirectoryExpanded("library", true);

    const host = document.body.appendChild(document.createElement("div"));
    const tree = mountFileTree({
      container: host,
      controller,
      onSelectFile() {},
      onMove(src, dst, kind) {
        movedEvents.push({ src, dst, kind });
      },
    });

    const makeDragEvent = (type: string) => {
      const ev = new Event(type, {
        bubbles: true,
        cancelable: true,
      }) as DragEvent;
      Object.defineProperty(ev, "dataTransfer", {
        value: {
          effectAllowed: "",
          dropEffect: "",
          setData: vi.fn(),
        },
      });
      return ev;
    };

    const readmeRow = host.querySelector<HTMLElement>(
      '.aui-file-tree__row[data-path="README.md"]',
    )!;
    const docsRow = host.querySelector<HTMLElement>(
      '.aui-file-tree__row[data-path="docs"]',
    )!;
    const srcRow = host.querySelector<HTMLElement>(
      '.aui-file-tree__row[data-path="src"]',
    )!;
    const subRow = host.querySelector<HTMLElement>(
      '.aui-file-tree__row[data-path="src/sub"]',
    )!;
    const indexRow = host.querySelector<HTMLElement>(
      '.aui-file-tree__row[data-path="src/index.ts"]',
    )!;

    expect(readmeRow.draggable).toBe(true);
    expect(srcRow.draggable).toBe(true);

    const outside = host.querySelector<HTMLElement>(
      '.aui-file-tree__row[data-path="library/child"]',
    )!;
    readmeRow.dispatchEvent(makeDragEvent("dragstart"));
    const rejected = makeDragEvent("dragover");
    outside.dispatchEvent(rejected);
    expect(rejected.defaultPrevented).toBe(false);
    outside.dispatchEvent(makeDragEvent("drop"));
    expect(movedEvents).toHaveLength(0);

    // 1. Drag README.md onto docs directory -> highlights docs and moves to docs/README.md
    readmeRow.dispatchEvent(makeDragEvent("dragstart"));
    expect(readmeRow.dataset["dragging"]).toBe("true");
    const overDocs = makeDragEvent("dragover");
    docsRow.dispatchEvent(overDocs);
    expect(overDocs.defaultPrevented).toBe(true);
    expect(docsRow.dataset["dropTarget"]).toBe("true");
    docsRow.dispatchEvent(makeDragEvent("drop"));
    await vi.waitFor(() => {
      expect(movedEvents).toEqual([
        { src: "README.md", dst: "docs/README.md", kind: "file" },
      ]);
    });
    expect(docsRow.dataset["dropTarget"]).toBeUndefined();
    expect(readmeRow.dataset["dragging"]).toBeUndefined();

    // The read-only sibling is not the drop destination. Its parent src is writable.
    const locked = host.querySelector<HTMLElement>(
      '.aui-file-tree__row[data-path="src/locked"]',
    )!;
    readmeRow.dispatchEvent(makeDragEvent("dragstart"));
    const overIndex = makeDragEvent("dragover");
    locked.dispatchEvent(overIndex);
    expect(overIndex.defaultPrevented).toBe(true);
    expect(srcRow.dataset["dropTarget"]).toBe("true");
    locked.dispatchEvent(makeDragEvent("drop"));
    await vi.waitFor(() => {
      expect(movedEvents).toHaveLength(2);
      expect(movedEvents[1]).toEqual({
        src: "README.md",
        dst: "src/README.md",
        kind: "file",
      });
    });

    // 3. Drag src/index.ts onto root empty canvas -> highlights root and moves to index.ts
    indexRow.dispatchEvent(makeDragEvent("dragstart"));
    const overRoot = makeDragEvent("dragover");
    tree.root.dispatchEvent(overRoot);
    expect(overRoot.defaultPrevented).toBe(true);
    expect(tree.root.dataset["dropTarget"]).toBe("root");
    tree.root.dispatchEvent(makeDragEvent("drop"));
    await vi.waitFor(() => {
      expect(movedEvents).toHaveLength(3);
      expect(movedEvents[2]).toEqual({
        src: "src/index.ts",
        dst: "index.ts",
        kind: "file",
      });
    });

    // 4. Reject dragging src directory into its own descendant src/sub
    srcRow.dispatchEvent(makeDragEvent("dragstart"));
    const overSub = makeDragEvent("dragover");
    subRow.dispatchEvent(overSub);
    expect(overSub.defaultPrevented).toBe(false);
    expect(subRow.dataset["dropTarget"]).toBeUndefined();
    subRow.dispatchEvent(makeDragEvent("drop"));
    await Promise.resolve();
    expect(movedEvents).toHaveLength(3);

    // 5. Reject dragging src/index.ts onto its current parent src (no-op)
    indexRow.dispatchEvent(makeDragEvent("dragstart"));
    const overSameParent = makeDragEvent("dragover");
    srcRow.dispatchEvent(overSameParent);
    expect(overSameParent.defaultPrevented).toBe(false);
    srcRow.dispatchEvent(makeDragEvent("drop"));
    await Promise.resolve();
    expect(movedEvents).toHaveLength(3);

    tree.destroy();
    controller.destroy();
    host.remove();
  });

  it("computes VS Code-style duplicate-filename path descriptions and renders them on CompanionDock tabs and SessionOrganizer pinned files", () => {
    // 1. Unique filenames produce empty map; duplicate filenames produce parent paths (same ws & cross-ws)
    const unique = computeDisambiguatedFileDescriptions([
      {
        id: "1",
        workspaceCwd: "/work/demo",
        relativePath: "README.md",
        name: "README.md",
        workspaceLabel: "demo",
      },
      {
        id: "2",
        workspaceCwd: "/work/demo",
        relativePath: "src/app.ts",
        name: "app.ts",
        workspaceLabel: "demo",
      },
    ]);
    expect(unique.size).toBe(0);

    // Same workspace: root vs nested subfolder
    const sameWs = computeDisambiguatedFileDescriptions([
      {
        id: "root",
        workspaceCwd: "/work/demo",
        relativePath: "README.md",
        name: "README.md",
        workspaceLabel: "demo",
      },
      {
        id: "docs",
        workspaceCwd: "/work/demo",
        relativePath: "docs/README.md",
        name: "README.md",
        workspaceLabel: "demo",
      },
    ]);
    expect(sameWs.get("root")).toBe("demo");
    expect(sameWs.get("docs")).toBe("docs");

    // Multi-workspace: root vs nested subfolder across workspaces
    const crossWs = computeDisambiguatedFileDescriptions([
      {
        id: "a",
        workspaceCwd: "/work/alpha",
        relativePath: "src/index.ts",
        name: "index.ts",
        workspaceLabel: "alpha",
      },
      {
        id: "b",
        workspaceCwd: "/work/beta",
        relativePath: "index.ts",
        name: "index.ts",
        workspaceLabel: "beta",
      },
    ]);
    expect(crossWs.get("a")).toBe("alpha/src");
    expect(crossWs.get("b")).toBe("beta");

    // 2. CompanionDock renders & clears .aui-dock__tab-desc and data-has-description
    const dockHost = document.body.appendChild(document.createElement("div"));
    const dock = mountCompanionDock({ container: dockHost });
    dock.upsertTab(
      {
        id: "f1",
        label: "README.md",
        description: "docs",
        content: document.createElement("div"),
      },
      { activate: true },
    );
    const chip = dockHost.querySelector<HTMLElement>(
      '.aui-dock__chip[data-tab-id="f1"]',
    )!;
    const desc = chip.querySelector<HTMLElement>(".aui-dock__tab-desc")!;
    expect(chip.dataset["hasDescription"]).toBe("true");
    expect(desc.hidden).toBe(false);
    expect(desc.textContent).toBe("docs");

    dock.updateTab("f1", { description: "" });
    expect(chip.dataset["hasDescription"]).toBe("false");
    expect(desc.hidden).toBe(true);
    expect(desc.textContent).toBe("");
    dock.destroy();
    dockHost.remove();

    // 3. SessionOrganizer honors explicit pinned-file description override alongside automatic collision suffixes
    const idHost = document.body.appendChild(document.createElement("div"));
    const trHost = document.body.appendChild(document.createElement("div"));
    const org = mountSessionOrganizer({
      layout: "tree",
      identityHost: idHost,
      treeHost: trHost,
      initialData: {
        rows: [],
        pinnedFiles: [
          {
            id: "pf-1",
            workspaceCwd: "/work/demo",
            relativePath: "docs/ws.md",
            name: "ws.md",
            workspaceLabel: "demo",
            description: "docs",
          },
        ],
      },
      onSelect() {},
    });
    const suffix = trHost.querySelector<HTMLElement>(
      '[data-pinned-file-id="pf-1"] .aui-organizer__pinned-suffix',
    )!;
    expect(suffix.hidden).toBe(false);
    expect(suffix.textContent).toBe("docs");
    org.destroy();
    idHost.remove();
    trHost.remove();
  });

  it("supports VS Code-style node delete: permanent delete with <dialog> confirmation on WSL/Linux and Recycle Bin + live Shift permanent toggle on Windows", async () => {
    const deleteCalls: Array<{
      rel: string;
      kind: string;
      permanent: boolean;
    }> = [];
    const controller = createWorkspaceFileTreeController({
      workspaceCwd: "/work/demo",
      listDirectory: async (rel) => {
        if (rel === "") {
          return {
            relativePath: "",
            entries: [
              { name: "src", relativePath: "src", kind: "directory" },
              { name: "README.md", relativePath: "README.md", kind: "file" },
            ],
          };
        }
        return { relativePath: rel, entries: [] };
      },
      searchFiles: async () => ({ matches: [] }),
    });
    await controller.loadDirectory("");
    await controller.setDirectoryExpanded("src", true);

    const host = document.body.appendChild(document.createElement("div"));
    const tree = mountFileTree({
      container: host,
      controller,
      supportsTrash: false,
      onSelectFile() {},
      onRename() {},
      onDelete(rel, kind, opts) {
        deleteCalls.push({ rel, kind, permanent: opts.permanent });
      },
    });

    const srcRow = host.querySelector<HTMLElement>(
      '.aui-file-tree__row[data-path="src"]',
    )!;
    const readmeRow = host.querySelector<HTMLElement>(
      '.aui-file-tree__row[data-path="README.md"]',
    )!;

    // 1. WSL/Linux mode (supportsTrash: false) -> always displays "Delete Permanently" & opens <dialog> confirmation
    srcRow.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    const dirDeleteBtn = document.body.querySelector<HTMLButtonElement>(
      '.aui-menu:not([hidden]) [data-menu-id="delete"]',
    )!;
    expect(dirDeleteBtn.textContent).toBe("Delete Permanently");
    expect(dirDeleteBtn.dataset["deleteMode"]).toBe("permanent");
    dirDeleteBtn.click();

    const confirmDlg = await vi.waitFor(() => {
      const dlg = document.body.querySelector<HTMLDialogElement>(
        "dialog.aui-file-tree__confirm-dialog[open]",
      );
      expect(dlg).not.toBeNull();
      return dlg!;
    });
    expect(confirmDlg.textContent).toContain('folder "src"');
    // Cancel aborts deletion
    confirmDlg
      .querySelector<HTMLButtonElement>('[data-confirm-action="cancel"]')!
      .click();
    await Promise.resolve();
    expect(deleteCalls).toHaveLength(0);

    // Confirm triggers permanent delete
    readmeRow.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    document.body
      .querySelector<HTMLButtonElement>(
        '.aui-menu:not([hidden]) [data-menu-id="delete"]',
      )!
      .click();
    await vi.waitFor(() => {
      expect(confirmDlg.hasAttribute("open")).toBe(true);
    });
    confirmDlg
      .querySelector<HTMLButtonElement>('[data-confirm-action="delete"]')!
      .click();
    await vi.waitFor(() => {
      expect(deleteCalls).toEqual([
        { rel: "README.md", kind: "file", permanent: true },
      ]);
    });

    // 2. Windows mode (supportsTrash: true) -> "Delete" moves to Recycle Bin immediately without permanent dialog;
    //    holding Shift live-toggles menu label to "Delete Permanently" and prompts secondary confirmation!
    tree.setSupportsTrash(true);
    readmeRow.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    const winDeleteBtn = document.body.querySelector<HTMLButtonElement>(
      '.aui-menu:not([hidden]) [data-menu-id="delete"]',
    )!;
    expect(winDeleteBtn.textContent).toBe("Delete");
    expect(winDeleteBtn.dataset["deleteMode"]).toBe("trash");

    // Live Shift keydown -> switches to "Delete Permanently"; keyup -> switches back to "Delete"
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift" }));
    expect(winDeleteBtn.textContent).toBe("Delete Permanently");
    expect(winDeleteBtn.dataset["deleteMode"]).toBe("permanent");
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift" }));
    expect(winDeleteBtn.textContent).toBe("Delete");
    expect(winDeleteBtn.dataset["deleteMode"]).toBe("trash");

    // Normal click -> Recycle Bin (permanent: false), NO confirm dialog
    winDeleteBtn.click();
    await vi.waitFor(() => {
      expect(deleteCalls).toHaveLength(2);
      expect(deleteCalls[1]).toEqual({
        rel: "README.md",
        kind: "file",
        permanent: false,
      });
    });
    expect(confirmDlg.hasAttribute("open")).toBe(false);

    // Shift + right-click -> opens directly as "Delete Permanently" & requires <dialog> confirmation
    srcRow.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        shiftKey: true,
      }),
    );
    const shiftDeleteBtn = document.body.querySelector<HTMLButtonElement>(
      '.aui-menu:not([hidden]) [data-menu-id="delete"]',
    )!;
    expect(shiftDeleteBtn.textContent).toBe("Delete Permanently");
    expect(shiftDeleteBtn.dataset["deleteMode"]).toBe("permanent");
    shiftDeleteBtn.click();
    await vi.waitFor(() => {
      expect(confirmDlg.hasAttribute("open")).toBe(true);
    });
    confirmDlg
      .querySelector<HTMLButtonElement>('[data-confirm-action="delete"]')!
      .click();
    await vi.waitFor(() => {
      expect(deleteCalls).toHaveLength(3);
      expect(deleteCalls[2]).toEqual({
        rel: "src",
        kind: "directory",
        permanent: true,
      });
    });

    // 3. removeDirectoryPrefix prunes expanded state
    expect(controller.getState().expandedDirs.has("src")).toBe(true);
    controller.removeDirectoryPrefix("src");
    expect(controller.getState().expandedDirs.has("src")).toBe(false);

    tree.destroy();
    controller.destroy();
    host.remove();
  });

  it("renders VS Code-style line numbers in FileViewer Edit mode with live updates, active line highlight, wrap toggle, underscore heading anchors, and reload scroll restoration", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    let reloadCount = 0;
    const viewer = mountFileViewer({
      container: host,
      relativePath: "guide.md",
      defaultMode: "edit",
      onSave: async () => ({ ok: true, version: "v2" }),
      onReload: async () => {
        reloadCount += 1;
        return {
          kind: "markdown",
          relativePath: "guide.md",
          content:
            "# Intro\n\n```md\n# foo_bar\n```\n\n## foo_bar\n\nSetext Heading\n==============\n",
          size: 74,
          eof: true,
          version: `v-${reloadCount}`,
          editable: true,
        };
      },
    });

    const mdContent =
      "# Intro\n\n```md\n# foo_bar\n```\n\n## foo_bar\n\nSetext Heading\n==============\n";
    viewer.setDocument({
      kind: "markdown",
      relativePath: "guide.md",
      content: mdContent,
      size: mdContent.length,
      eof: true,
      version: "v1",
      editable: true,
    });

    // Edit mode renders 1..N gutter rows aligned with each logical line
    const editorWrap = host.querySelector<HTMLElement>(
      ".aui-file-viewer__editor-wrap",
    )!;
    expect(editorWrap).not.toBeNull();
    expect(editorWrap.dataset["wrap"]).toBe("true");
    const gutters = Array.from(
      host.querySelectorAll<HTMLElement>(
        ".aui-file-viewer__editor-row .aui-file-viewer__gutter",
      ),
    ).map((el) => el.textContent);
    expect(gutters).toEqual([
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
      "9",
      "10",
      "11",
    ]);

    // Jumping to #foo_bar in Edit mode skips the fenced code block on line 4 and lands on line 7
    viewer.scrollToHeading("foo_bar");
    const textarea = host.querySelector<HTMLTextAreaElement>(
      "textarea.aui-file-viewer__editor",
    )!;
    expect(
      textarea.value.slice(textarea.selectionStart, textarea.selectionEnd),
    ).toBe("## foo_bar");
    expect(
      host
        .querySelector<HTMLElement>(
          '.aui-file-viewer__editor-row[data-line="7"]',
        )
        ?.getAttribute("data-active"),
    ).toBe("true");

    // Setext headings are also resolved in Edit mode
    viewer.scrollToHeading("setext-heading");
    expect(
      textarea.value.slice(textarea.selectionStart, textarea.selectionEnd),
    ).toBe("Setext Heading");

    // Typing adds/removes lines and updates gutter incrementally; 1000+ lines widens gutter CSS var
    textarea.value = "alpha\nbeta\ngamma";
    textarea.selectionStart = textarea.value.length;
    textarea.selectionEnd = textarea.value.length;
    textarea.dispatchEvent(new Event("input"));
    expect(
      Array.from(
        host.querySelectorAll<HTMLElement>(
          ".aui-file-viewer__editor-row .aui-file-viewer__gutter",
        ),
      ).map((el) => el.textContent),
    ).toEqual(["1", "2", "3"]);
    expect(
      host
        .querySelector<HTMLElement>(
          '.aui-file-viewer__editor-row[data-line="3"]',
        )
        ?.getAttribute("data-active"),
    ).toBe("true");

    // Wrap button is visible in Edit mode and toggles data-wrap
    const wrapBtn = host.querySelector<HTMLButtonElement>(
      'button[data-viewer-action="wrap"]',
    )!;
    expect(wrapBtn.hidden).toBe(false);
    wrapBtn.click();
    expect(editorWrap.dataset["wrap"]).toBe("false");
    expect(wrapBtn.getAttribute("aria-pressed")).toBe("false");

    // Reset clean document & verify reload preserves scrollTop and clears savedScrollTop afterward
    viewer.setDocument(
      {
        kind: "markdown",
        relativePath: "guide.md",
        content: mdContent,
        size: mdContent.length,
        eof: true,
        version: "v1",
        editable: true,
      },
      { force: true },
    );
    viewer.bodyHost.scrollTop = 180;
    const reloadBtn = host.querySelector<HTMLButtonElement>(
      'button[data-viewer-action="reload"]',
    )!;
    reloadBtn.click();
    await vi.waitFor(() => expect(reloadCount).toBe(1));
    expect(viewer.bodyHost.scrollTop).toBe(180);

    // Switching to another document does NOT inherit the old reload scrollTop
    viewer.bodyHost.scrollTop = 0;
    viewer.setDocument({
      kind: "markdown",
      relativePath: "other.md",
      content: "# foo_bar\n\n[Jump](#foo_bar)\n",
      size: 27,
      eof: true,
      version: "o1",
      editable: true,
    });
    expect(viewer.bodyHost.scrollTop).toBe(0);

    // Underscore heading anchor slug matches in Preview mode
    await viewer.toggleMode();
    expect(viewer.getMode()).toBe("view");
    const h1 = host.querySelector("h1");
    expect(h1?.textContent).toBe("foo_bar");
    expect(() =>
      host.querySelector<HTMLAnchorElement>('a[href="#foo_bar"]')?.click(),
    ).not.toThrow();

    viewer.destroy();
    host.remove();
  });

  it("supports inline rename directly on unpaginated pinned sessions, guards stale pinned deletes, and keeps rows actionable when header identity is readOnly", async () => {
    const idHost = document.body.appendChild(document.createElement("div"));
    const treeHost = document.body.appendChild(document.createElement("div"));
    const renamed: Array<[string, string]> = [];
    const deleted: string[] = [];
    const splitOpened: string[] = [];
    let resolveConfirm!: (ok: boolean) => void;

    const org = mountSessionOrganizer({
      layout: "tree",
      identityHost: idHost,
      treeHost,
      initialData: {
        activeId: null,
        activeTitle: "New session",
        filterKey: "ws-a",
        readOnly: true,
        rows: [
          {
            id: "s-main",
            title: "Main Session",
            groupKey: "/work/a",
          },
        ],
        groups: [
          {
            key: "/work/a",
            label: "a",
            rows: [
              {
                id: "s-main",
                title: "Main Session",
                groupKey: "/work/a",
              },
            ],
          },
        ],
        pinnedRows: [
          {
            id: "s-unpaginated",
            title: "Older Pinned",
            pinned: true,
            groupKey: "/work/a",
          },
        ],
      },
      onSelect() {},
      onRename: (id, nextTitle) => {
        renamed.push([id, nextTitle]);
      },
      onOpenInSplit: (id) => {
        splitOpened.push(id);
      },
      onDelete: (id) => {
        deleted.push(id);
      },
      confirmDelete: () =>
        new Promise<boolean>((resolve) => {
          resolveConfirm = resolve;
        }),
    });

    // Header identity is read-only static text, yet pinned session menu remains actionable
    expect(
      idHost.querySelector(".aui-organizer-identity__static")?.textContent,
    ).toBe("New session");

    const pinnedMore = treeHost.querySelector<HTMLButtonElement>(
      '[data-pinned-session-id="s-unpaginated"] [data-pinned-action="more"]',
    )!;
    expect(pinnedMore).not.toBeNull();
    pinnedMore.click();

    // Pinned session menu includes open-split (consistent with regular rows)
    document.body
      .querySelector<HTMLButtonElement>(
        '.aui-menu [data-menu-id="open-split"]',
      )!
      .click();
    await Promise.resolve();
    expect(splitOpened).toEqual(["s-unpaginated"]);

    // Rename on an unpaginated pinned session renders inline rename form directly inside the pinned row
    pinnedMore.click();
    document.body
      .querySelector<HTMLButtonElement>('.aui-menu [data-menu-id="rename"]')!
      .click();
    await Promise.resolve();
    expect(org.getState().activeRenameRowId).toBe("s-unpaginated");
    const renameInput = treeHost.querySelector<HTMLInputElement>(
      '[data-pinned-session-id="s-unpaginated"] form.aui-organizer__rename-form input.aui-input',
    )!;
    expect(renameInput).not.toBeNull();
    renameInput.value = "Renamed Pinned";
    renameInput.form!.dispatchEvent(new Event("submit", { cancelable: true }));
    await Promise.resolve();
    expect(renamed).toEqual([["s-unpaginated", "Renamed Pinned"]]);
    expect(org.getState().activeRenameRowId).toBeNull();

    // Delete on pinned session aborts cleanly if filterKey changed before confirmation resolves
    const pinnedMoreAfter = treeHost.querySelector<HTMLButtonElement>(
      '[data-pinned-session-id="s-unpaginated"] [data-pinned-action="more"]',
    )!;
    pinnedMoreAfter.click();
    document.body
      .querySelector<HTMLButtonElement>('.aui-menu [data-menu-id="delete"]')!
      .click();
    await Promise.resolve();
    org.update({
      activeId: null,
      activeTitle: "New session",
      filterKey: "ws-b",
      readOnly: true,
      rows: [],
      pinnedRows: [
        {
          id: "s-unpaginated",
          title: "Older Pinned",
          pinned: true,
        },
      ],
    });
    resolveConfirm(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(deleted).toEqual([]);

    org.destroy();
    idHost.remove();
    treeHost.remove();
  });

  it("surfaces FileTree action rejections, restores focus when focused node vanishes, and emits onPrefsChange + onWidthChange", async () => {
    const prefsUpdates: Array<{ showHidden: boolean }> = [];
    const widthUpdates: number[] = [];
    let entries = [
      { name: "src", relativePath: "src", kind: "directory" as const },
      { name: "README.md", relativePath: "README.md", kind: "file" as const },
    ];
    let srcEntries = [
      {
        name: "vanish.ts",
        relativePath: "src/vanish.ts",
        kind: "file" as const,
      },
    ];

    const controller = createWorkspaceFileTreeController({
      workspaceCwd: "/work/demo",
      listDirectory: async (rel) => ({
        relativePath: rel,
        entries: rel === "" ? entries : rel === "src" ? srcEntries : [],
      }),
      searchFiles: async () => ({ matches: [] }),
      onPrefsChange: (prefs) => {
        prefsUpdates.push({ showHidden: prefs.showHidden });
      },
    });
    await controller.loadDirectory("");
    await controller.toggleDirectory("src");

    controller.updateSearchPrefs((prev) => ({ ...prev, showHidden: true }));
    expect(prefsUpdates).toEqual([{ showHidden: true }]);

    const host = document.body.appendChild(document.createElement("div"));
    const tree = mountFileTree({
      container: host,
      controller,
      onSelectFile: async () => {
        throw new Error("Permission denied");
      },
    });

    // Clicking file whose onSelectFile rejects surfaces inline error banner instead of silent swallow
    const vanishBtn = host.querySelector<HTMLButtonElement>(
      '.aui-file-tree__row[data-path="src/vanish.ts"] .aui-file-tree__item',
    )!;
    vanishBtn.focus();
    vanishBtn.click();
    await vi.waitFor(() => {
      const errEl = host.querySelector<HTMLElement>(".aui-file-tree__error");
      expect(errEl?.hidden).toBe(false);
      expect(errEl?.textContent).toContain("Permission denied");
    });

    // When the focused child vanishes on reload, focus moves to its parent directory instead of dropping to body
    vanishBtn.focus();
    expect(document.activeElement).toBe(vanishBtn);
    srcEntries = [];
    await controller.loadDirectory("src", { force: true });
    expect(document.activeElement).toBe(
      host.querySelector<HTMLButtonElement>(
        '.aui-file-tree__row[data-path="src"] .aui-file-tree__item',
      ),
    );
    tree.destroy();
    host.remove();

    // FileNavigator keyboard resize emits onWidthChange
    const navHost = document.body.appendChild(document.createElement("div"));
    const nav = mountFileNavigator({
      container: navHost,
      controller,
      initialWidthPx: 260,
      onSelectFile() {},
      onWidthChange: (widthPx) => {
        widthUpdates.push(widthPx);
      },
    });
    nav.measureLayout(900);
    navHost
      .querySelector<HTMLElement>(".aui-file-nav__resizer")!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
      );
    expect(widthUpdates).toEqual([276]);
    nav.destroy();
    controller.destroy();
    navHost.remove();
  });

  it("opens VS Code-style cursor-anchored context menus on text selection in Edit, Markdown Preview, and Source View modes", async () => {
    const writtenClipboard: string[] = [];
    let clipboardReadTextValue = "PASTED\r\nLINE";
    const origClipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: vi.fn(async (text: string) => {
          writtenClipboard.push(text);
        }),
        readText: vi.fn(async () => clipboardReadTextValue),
      },
    });

    const host = document.body.appendChild(document.createElement("div"));
    const quoted: Array<{
      relativePath: string;
      mode: string;
      selectedText: string;
      startLine?: number;
      endLine?: number;
    }> = [];
    const savedContents: string[] = [];

    const viewer = mountFileViewer({
      container: host,
      relativePath: "src/app.ts",
      getAbsolutePath: () => "/work/repo/src/app.ts",
      defaultMode: "edit",
      onQuoteSelection: (sel) => {
        quoted.push(sel);
      },
      onSave: async ({ content }) => {
        savedContents.push(content);
        return { ok: true, version: "v2", size: content.length };
      },
    });

    try {
      viewer.setDocument({
        kind: "text",
        relativePath: "src/app.ts",
        content: "const a = 1;\nconst b = 2;\nconst c = 3;\n",
        size: 39,
        eof: true,
        version: "v1",
        editable: true,
      });

      const editor = host.querySelector<HTMLTextAreaElement>(
        ".aui-file-viewer__editor",
      )!;
      expect(editor).not.toBeNull();

      // 1. Edit mode without selection: Cut/Copy/Delete disabled; Duplicate Line works
      editor.focus();
      editor.setSelectionRange(6, 6);
      editor.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 120,
          clientY: 84,
        }),
      );
      const editMenuNoSel = document.body.querySelector<HTMLElement>(
        '.aui-menu[data-file-viewer-context-menu="edit"]',
      )!;
      expect(editMenuNoSel).not.toBeNull();
      expect(editMenuNoSel.hidden).toBe(false);
      expect(
        editMenuNoSel.querySelector<HTMLButtonElement>('[data-menu-id="cut"]')
          ?.disabled,
      ).toBe(true);
      expect(
        editMenuNoSel.querySelector<HTMLButtonElement>('[data-menu-id="copy"]')
          ?.disabled,
      ).toBe(true);
      expect(
        editMenuNoSel.querySelector<HTMLButtonElement>(
          '[data-menu-id="delete"]',
        )?.disabled,
      ).toBe(true);
      expect(
        editMenuNoSel.querySelector<HTMLButtonElement>('[data-menu-id="save"]')
          ?.disabled,
      ).toBe(true);
      expect(
        editMenuNoSel.querySelector(".aui-menu__shortcut")?.textContent,
      ).toMatch(/^(?:Ctrl\+|⌘)X$/);
      const anchorEl = host.querySelector<HTMLElement>(
        ".aui-file-viewer__context-anchor",
      )!;
      expect(anchorEl.style.left).toBe("120px");
      expect(anchorEl.style.top).toBe("84px");

      editMenuNoSel
        .querySelector<HTMLButtonElement>('[data-menu-id="duplicate"]')!
        .click();
      await Promise.resolve();
      expect(editor.value).toBe(
        "const a = 1;\nconst a = 1;\nconst b = 2;\nconst c = 3;\n",
      );
      expect(viewer.isDirty()).toBe(true);

      // 2. Edit mode WITH multi-line selection: Copy, Copy Reference, Add Selection to Chat, Cut, Paste, Save
      const selStart = editor.value.indexOf("const b = 2;");
      const selEnd =
        editor.value.indexOf("const c = 3;") + "const c = 3;".length;
      editor.setSelectionRange(selStart, selEnd);
      editor.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 140,
          clientY: 110,
        }),
      );
      let menu = document.body.querySelector<HTMLElement>(
        '.aui-menu[data-file-viewer-context-menu="edit"]',
      )!;
      expect(
        menu.querySelector<HTMLButtonElement>('[data-menu-id="copy"]')
          ?.disabled,
      ).toBe(false);
      menu
        .querySelector<HTMLButtonElement>('[data-menu-id="copy-reference"]')!
        .click();
      await Promise.resolve();
      expect(writtenClipboard.at(-1)).toBe("src/app.ts:3-4");

      // Add Selection to Chat
      editor.setSelectionRange(selStart, selEnd);
      editor.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
      menu = document.body.querySelector<HTMLElement>(
        '.aui-menu[data-file-viewer-context-menu="edit"]',
      )!;
      menu
        .querySelector<HTMLButtonElement>('[data-menu-id="quote-to-chat"]')!
        .click();
      await Promise.resolve();
      expect(quoted).toEqual([
        {
          relativePath: "src/app.ts",
          mode: "edit",
          selectedText: "const b = 2;\nconst c = 3;",
          startLine: 3,
          endLine: 4,
        },
      ]);

      // Cut selection -> copies & removes it
      editor.setSelectionRange(selStart, selEnd);
      editor.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
      menu = document.body.querySelector<HTMLElement>(
        '.aui-menu[data-file-viewer-context-menu="edit"]',
      )!;
      menu.querySelector<HTMLButtonElement>('[data-menu-id="cut"]')!.click();
      await Promise.resolve();
      expect(writtenClipboard.at(-1)).toBe("const b = 2;\nconst c = 3;");
      expect(editor.value).toBe("const a = 1;\nconst a = 1;\n\n");

      // Paste -> reads clipboard, normalizes CRLF -> LF, and inserts at caret
      editor.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
      menu = document.body.querySelector<HTMLElement>(
        '.aui-menu[data-file-viewer-context-menu="edit"]',
      )!;
      menu.querySelector<HTMLButtonElement>('[data-menu-id="paste"]')!.click();
      await vi.waitFor(() => {
        expect(editor.value).toContain("PASTED\nLINE");
      });

      // Save from context menu clears dirty state
      editor.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
      menu = document.body.querySelector<HTMLElement>(
        '.aui-menu[data-file-viewer-context-menu="edit"]',
      )!;
      expect(
        menu.querySelector<HTMLButtonElement>('[data-menu-id="save"]')
          ?.disabled,
      ).toBe(false);
      menu.querySelector<HTMLButtonElement>('[data-menu-id="save"]')!.click();
      await vi.waitFor(() => {
        expect(savedContents).toHaveLength(1);
        expect(viewer.isDirty()).toBe(false);
      });

      // Escape restores editor focus & selection
      editor.setSelectionRange(0, 5);
      editor.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
      menu = document.body.querySelector<HTMLElement>(
        '.aui-menu[data-file-viewer-context-menu="edit"]',
      )!;
      menu.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
      await Promise.resolve();
      expect(document.activeElement).toBe(editor);
      expect(editor.selectionStart).toBe(0);
      expect(editor.selectionEnd).toBe(5);

      // 3. Switch to Source View via context menu, select lines 1-2 -> Copy excludes gutter numbers & Copy Reference yields :1-2
      editor.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
      document.body
        .querySelector<HTMLButtonElement>(
          '.aui-menu[data-file-viewer-context-menu="edit"] [data-menu-id="toggle-mode"]',
        )!
        .click();
      await vi.waitFor(() => {
        expect(viewer.getMode()).toBe("view");
      });
      const line1Code = host.querySelector<HTMLElement>(
        '.aui-file-viewer__line[data-line="1"] .aui-file-viewer__code',
      )!;
      const line2Code = host.querySelector<HTMLElement>(
        '.aui-file-viewer__line[data-line="2"] .aui-file-viewer__code',
      )!;
      const srcRange = document.createRange();
      srcRange.setStart(line1Code.firstChild!, 0);
      srcRange.setEnd(line2Code.firstChild!, line2Code.textContent!.length);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(srcRange);

      line2Code.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
      const sourceMenu = document.body.querySelector<HTMLElement>(
        '.aui-menu[data-file-viewer-context-menu="view"]',
      )!;
      expect(sourceMenu).not.toBeNull();
      sourceMenu
        .querySelector<HTMLButtonElement>('[data-menu-id="copy"]')!
        .click();
      await Promise.resolve();
      expect(writtenClipboard.at(-1)).toBe("const a = 1;\nconst a = 1;");

      line2Code.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
      document.body
        .querySelector<HTMLButtonElement>(
          '.aui-menu[data-file-viewer-context-menu="view"] [data-menu-id="copy-reference"]',
        )!
        .click();
      await Promise.resolve();
      expect(writtenClipboard.at(-1)).toBe("src/app.ts:1-2");

      // 4. Markdown Preview mode: selection Copy, Copy Link, Copy Path, and Add Selection to Chat
      viewer.setDocument(
        {
          kind: "markdown",
          relativePath: "docs/guide.md",
          content:
            "# Guide\n\nRead [the docs](https://example.com/docs) carefully.\n",
          size: 60,
          eof: true,
          version: "md1",
          editable: true,
        },
        { force: true },
      );
      // defaultMode is "edit", toggle to Preview mode
      await viewer.toggleMode();
      expect(viewer.getMode()).toBe("view");

      const linkEl = host.querySelector<HTMLAnchorElement>(
        '.aui-file-viewer__markdown-body a[href="https://example.com/docs"]',
      )!;
      const paraEl = linkEl.closest("p")!;
      const mdRange = document.createRange();
      mdRange.selectNodeContents(paraEl);
      sel.removeAllRanges();
      sel.addRange(mdRange);

      linkEl.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
      const mdMenu = document.body.querySelector<HTMLElement>(
        '.aui-menu[data-file-viewer-context-menu="view"]',
      )!;
      expect(mdMenu).not.toBeNull();
      expect(
        mdMenu.querySelector<HTMLButtonElement>('[data-menu-id="copy"]')
          ?.disabled,
      ).toBe(false);
      expect(
        mdMenu.querySelector<HTMLButtonElement>('[data-menu-id="copy-link"]'),
      ).not.toBeNull();
      mdMenu
        .querySelector<HTMLButtonElement>('[data-menu-id="copy-link"]')!
        .click();
      await Promise.resolve();
      expect(writtenClipboard.at(-1)).toBe("https://example.com/docs");

      // Re-select and invoke Copy Path + Add Selection to Chat in Markdown Preview
      sel.removeAllRanges();
      sel.addRange(mdRange);
      paraEl.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
      document.body
        .querySelector<HTMLButtonElement>(
          '.aui-menu[data-file-viewer-context-menu="view"] [data-menu-id="quote-to-chat"]',
        )!
        .click();
      await Promise.resolve();
      expect(quoted.at(-1)).toEqual({
        relativePath: "docs/guide.md",
        mode: "view",
        selectedText: "Read the docs carefully.",
      });

      paraEl.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
      document.body
        .querySelector<HTMLButtonElement>(
          '.aui-menu[data-file-viewer-context-menu="view"] [data-menu-id="copy-absolute-path"]',
        )!
        .click();
      await Promise.resolve();
      expect(writtenClipboard.at(-1)).toBe("/work/repo/src/app.ts");
    } finally {
      clipboardReadTextValue = "";
      void clipboardReadTextValue;
      viewer.destroy();
      host.remove();
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: origClipboard,
      });
    }
  });

  it("covers review regressions C1, C2, C5, C6, C7, C8, A3, and blur-cancel on inline create", async () => {
    // C1: FileTree root & row context menus NEVER turn root or row buttons into persistent triggers
    let entries = [
      { name: "alpha.ts", relativePath: "alpha.ts", kind: "file" as const },
      { name: "beta.ts", relativePath: "beta.ts", kind: "file" as const },
    ];
    const createdFiles: string[] = [];
    const ctrl = createWorkspaceFileTreeController({
      workspaceCwd: "/work/c1",
      listDirectory: async (rel) => ({
        relativePath: rel,
        entries: rel === "" ? entries : [],
      }),
      searchFiles: async () => ({ matches: [] }),
    });
    await ctrl.loadDirectory("");
    const treeHost = document.body.appendChild(document.createElement("div"));
    const selected: string[] = [];
    const tree = mountFileTree({
      container: treeHost,
      controller: ctrl,
      onSelectFile: (rel) => {
        selected.push(rel);
      },
      onCreateFile: async (parent, name) => {
        const nextRel = parent ? `${parent}/${name}` : name;
        createdFiles.push(nextRel);
        entries = [
          ...entries,
          { name, relativePath: nextRel, kind: "file" as const },
        ];
        return nextRel;
      },
    });

    // Right-click empty root -> Escape -> clicking alpha MUST NOT reopen any context menu!
    tree.root.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    const rootMenu = document.body.querySelector<HTMLElement>(
      ".aui-menu:not([hidden])",
    )!;
    expect(rootMenu).not.toBeNull();
    rootMenu.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await Promise.resolve();
    expect(document.body.querySelectorAll(".aui-menu")).toHaveLength(0);

    const alphaBtn = treeHost.querySelector<HTMLButtonElement>(
      '.aui-file-tree__row[data-path="alpha.ts"] .aui-file-tree__item',
    )!;
    alphaBtn.click();
    expect(selected).toEqual(["alpha.ts"]);
    expect(document.body.querySelectorAll(".aui-menu")).toHaveLength(0);

    // Keyboard ContextMenu on row -> Escape -> ArrowDown MUST move focus to beta without reopening menu
    alphaBtn.focus();
    alphaBtn.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ContextMenu",
        bubbles: true,
        cancelable: true,
      }),
    );
    const rowMenu = document.body.querySelector<HTMLElement>(
      ".aui-menu:not([hidden])",
    )!;
    expect(rowMenu).not.toBeNull();
    rowMenu.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await Promise.resolve();
    expect(document.body.querySelectorAll(".aui-menu")).toHaveLength(0);
    alphaBtn.focus();
    alphaBtn.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(document.body.querySelectorAll(".aui-menu")).toHaveLength(0);
    expect(document.activeElement).toBe(
      treeHost.querySelector(
        '.aui-file-tree__row[data-path="beta.ts"] .aui-file-tree__item',
      ),
    );

    // Blur during inline create cancels instead of accidentally creating a file
    tree.startCreate("file", "");
    const createInput = await vi.waitFor(() => {
      const inp = treeHost.querySelector<HTMLInputElement>(
        'input[data-tree-edit-input="create-file"]',
      );
      expect(inp).not.toBeNull();
      return inp!;
    });
    createInput.value = "accidental.ts";
    createInput.dispatchEvent(new FocusEvent("blur"));
    await Promise.resolve();
    expect(createdFiles).toEqual([]);

    // A3: Submitting inline create when host does NOT manually reload controller still refreshes listing & focuses new file
    tree.startCreate("file", "");
    const createInput2 = await vi.waitFor(() => {
      const inp = treeHost.querySelector<HTMLInputElement>(
        'input[data-tree-edit-input="create-file"]',
      );
      expect(inp).not.toBeNull();
      return inp!;
    });
    createInput2.value = "fresh.ts";
    createInput2.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
    await vi.waitFor(() => {
      expect(
        treeHost.querySelector('.aui-file-tree__row[data-path="fresh.ts"]'),
      ).not.toBeNull();
    });
    expect(document.activeElement).toBe(
      treeHost.querySelector(
        '.aui-file-tree__row[data-path="fresh.ts"] .aui-file-tree__item',
      ),
    );

    tree.destroy();
    ctrl.destroy();
    treeHost.remove();

    // C2 + C6 + Close button gating: Dock tab context menu destroys on close, never turns tab into trigger, and removeTab hands focus to neighbor
    const dockHost = document.body.appendChild(document.createElement("div"));
    const dock = mountCompanionDock({ container: dockHost });
    expect(
      dockHost.querySelector<HTMLButtonElement>(".aui-dock__close-dock")
        ?.hidden,
    ).toBe(true);
    dock.upsertTab(
      { id: "tab-1", label: "One", content: document.createElement("div") },
      { activate: true },
    );
    dock.upsertTab({
      id: "tab-2",
      label: "Two",
      content: document.createElement("div"),
    });
    const tab1Btn = dockHost.querySelector<HTMLButtonElement>(
      '.aui-dock__tab[data-value="tab-1"]',
    )!;
    const tab2Btn = dockHost.querySelector<HTMLButtonElement>(
      '.aui-dock__tab[data-value="tab-2"]',
    )!;
    tab1Btn.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    const tabMenu = document.body.querySelector<HTMLElement>(
      ".aui-menu:not([hidden])",
    )!;
    expect(tabMenu).not.toBeNull();
    tabMenu.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await Promise.resolve();
    expect(document.body.querySelectorAll(".aui-menu")).toHaveLength(0);
    tab1Btn.click();
    tab1Btn.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(document.body.querySelectorAll(".aui-menu")).toHaveLength(0);

    // Removing focused tab-1 hands focus to neighbor tab-2 instead of dropping to body
    tab1Btn.focus();
    dock.removeTab("tab-1");
    expect(document.activeElement).toBe(tab2Btn);
    dock.destroy();
    dockHost.remove();

    // C6 + C8: WorkbenchShell hands focus across narrow takeover/close and makes toggleCompanionFullscreen a narrow no-op
    const shellHost = document.body.appendChild(document.createElement("div"));
    const primaryBtn = document.createElement("button");
    primaryBtn.textContent = "Primary";
    const companionBtn = document.createElement("button");
    companionBtn.textContent = "Companion";
    const shell = mountWorkbenchShell({
      container: shellHost,
      initialWidthPx: 440,
    });
    shell.primaryHost.appendChild(primaryBtn);
    shell.companionHost.appendChild(companionBtn);
    expect(shell.toggleCompanionFullscreen()).toBe(false);
    // Widening after narrow toggleCompanionFullscreen MUST NOT unexpectedly enter fullscreen
    const afterWiden = shell.measureLayout(1200);
    expect(afterWiden.companionFullscreen).toBe(false);

    shell.measureLayout(440);
    primaryBtn.focus();
    shell.setCompanionOpen(true);
    expect(document.activeElement).toBe(companionBtn);
    shell.setCompanionOpen(false);
    expect(document.activeElement).toBe(primaryBtn);
    shell.destroy();
    shellHost.remove();

    // C5: FileViewer fences stale loadMore & reload completions with docGeneration
    let resolveLoadMore!: (chunk: {
      content: string;
      eof: boolean;
      version: string;
    }) => void;
    const viewerHost = document.body.appendChild(document.createElement("div"));
    const viewer = mountFileViewer({
      container: viewerHost,
      relativePath: "old.txt",
      onLoadMore: () =>
        new Promise((res) => {
          resolveLoadMore = res;
        }),
    });
    viewer.setDocument({
      kind: "text",
      relativePath: "old.txt",
      content: "old-chunk\n",
      size: 20,
      eof: false,
      nextOffset: 10,
      version: "v-old",
      editable: false,
    });
    viewerHost
      .querySelector<HTMLButtonElement>(".aui-file-viewer__load-more button")!
      .click();
    // Switch document while loadMore is in flight
    viewer.setDocument({
      kind: "text",
      relativePath: "new.txt",
      content: "fresh-doc\n",
      size: 10,
      eof: true,
      version: "v-new",
      editable: false,
    });
    resolveLoadMore({
      content: "STALE_APPEND\n",
      eof: true,
      version: "v-old-2",
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(viewerHost.textContent).toContain("fresh-doc");
    expect(viewerHost.textContent).not.toContain("STALE_APPEND");
    viewer.destroy();
    viewerHost.remove();

    // C7 + Section 6 CSS: companion-dock.css uses valid physical gradient directions and distinct running vs attention status dots
    const dockCss = readFileSync(
      resolve(
        process.cwd(),
        "packages/cli/registry/targets/web-dom/styles/companion-dock.css",
      ),
      "utf8",
    );
    expect(dockCss).not.toContain("to inline-end");
    expect(dockCss).toContain("to right");
    expect(dockCss).toContain("to left");
    expect(dockCss).toContain("aui-dock-status-pulse");
    expect(dockCss).toContain("--aui-state-success-solid");

    const depthHost = document.body.appendChild(document.createElement("div"));
    const depthCtrl = createWorkspaceFileTreeController({
      workspaceCwd: "/work",
      listDirectory: async (rel) => ({
        relativePath: rel,
        entries:
          rel === ""
            ? [{ name: "src", relativePath: "src", kind: "directory" }]
            : [{ name: "app.ts", relativePath: "src/app.ts", kind: "file" }],
      }),
    });
    const depthTree = mountFileTree({
      container: depthHost,
      controller: depthCtrl,
      onSelectFile: () => {},
    });
    try {
      await depthCtrl.loadDirectory("");
      await depthCtrl.toggleDirectory("src");
      depthTree.syncNow();
      const rows = depthHost.querySelectorAll<HTMLElement>(
        ".aui-file-tree__row",
      );
      expect(rows).toHaveLength(2);
      expect(rows[0]!.style.getPropertyValue("--aui-tree-depth")).toBe("0");
      expect(rows[1]!.style.getPropertyValue("--aui-tree-depth")).toBe("1");
    } finally {
      depthTree.destroy();
      depthCtrl.destroy();
      depthHost.remove();
    }
  });

  it("checks line endings across pages without rejecting a split CRLF", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const pages = [
      { content: "\nbeta\r\n", eof: false, nextOffset: 13 },
      { content: "gamma\n", eof: true },
    ];
    const viewer = mountFileViewer({
      container: host,
      relativePath: "seams.txt",
      onSave: async () => ({ ok: true }),
      onLoadMore: async () => pages.shift()!,
    });
    viewer.setDocument({
      kind: "text",
      relativePath: "seams.txt",
      content: "alpha\r",
      size: 19,
      eof: false,
      nextOffset: 6,
    });
    const toggle = host.querySelector<HTMLButtonElement>(
      '[data-viewer-action="toggle-mode"]',
    )!;
    const more = host.querySelector<HTMLButtonElement>(
      ".aui-file-viewer__load-more button",
    )!;
    expect(toggle.disabled).toBe(false);
    more.click();
    await vi.waitFor(() => expect(more.disabled).toBe(false));
    expect(
      Array.from(
        host.querySelectorAll(".aui-file-viewer__code"),
        (row) => row.textContent,
      ),
    ).toEqual(["alpha", "beta"]);
    expect(toggle.disabled).toBe(false);
    more.click();
    await vi.waitFor(() => expect(toggle.disabled).toBe(true));
    expect(toggle.title).toMatch(/mixed line endings/i);
    viewer.destroy();
    host.remove();
  });

  it("shows the full read-only preview when an edit upgrade finds mixed endings", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const first = {
      kind: "text" as const,
      relativePath: "mixed.txt",
      content: "alpha\r\n",
      size: 12,
      eof: false,
      nextOffset: 7,
    };
    const viewer = mountFileViewer({
      container: host,
      relativePath: first.relativePath,
      onSave: async () => ({ ok: true }),
      onLoadMore: async () => ({ content: "beta\n", eof: true }),
      loadFullForEdit: async () => ({
        ...first,
        content: "alpha\r\nbeta\n",
        eof: true,
      }),
    });
    viewer.setDocument(first);
    const toggle = host.querySelector<HTMLButtonElement>(
      '[data-viewer-action="toggle-mode"]',
    )!;
    toggle.click();
    await vi.waitFor(() => expect(toggle.title).toMatch(/mixed line endings/i));
    expect(viewer.getMode()).toBe("view");
    expect(viewer.bodyHost.textContent).toContain("beta");
    expect(host.querySelector(".aui-file-viewer__load-more")).toBeNull();
    viewer.destroy();
    host.remove();
  });

  it("merges page seams and ignores an obsolete page after Edit starts", async () => {
    const fvHost = document.body.appendChild(document.createElement("div"));
    let pendingLoadMoreResolve:
      | ((chunk: {
          content: string;
          eof: boolean;
          nextOffset?: number;
          version?: string;
        }) => void)
      | null = null;
    let loadMoreCalls = 0;
    let pendingFullResolve:
      | ((doc: {
          kind: "text";
          relativePath: string;
          content: string;
          size: number;
          eof: boolean;
          version: string;
          editable: boolean;
        }) => void)
      | null = null;
    const viewer = mountFileViewer({
      container: fvHost,
      relativePath: "paged.txt",
      onSave: async () => ({ ok: true, version: "sha-saved", size: 20 }),
      onLoadMore: () => {
        loadMoreCalls += 1;
        return new Promise((resolveChunk) => {
          pendingLoadMoreResolve = resolveChunk;
        });
      },
      loadFullForEdit: () =>
        new Promise((resolveDoc) => {
          pendingFullResolve = resolveDoc;
        }),
    });
    viewer.setDocument({
      kind: "text",
      relativePath: "paged.txt",
      content: "alpha\n",
      size: 30,
      eof: false,
      nextOffset: 6,
      version: "v1",
      editable: true,
    });
    const readLineTexts = () =>
      Array.from(
        fvHost.querySelectorAll<HTMLElement>(".aui-file-viewer__line"),
      ).map((row) => ({
        line: row.dataset["line"],
        code: row.querySelector(".aui-file-viewer__code")?.textContent,
      }));
    expect(readLineTexts()).toEqual([{ line: "1", code: "alpha" }]);

    // The next page ends mid-line. Entering Edit will fetch the full text.
    fvHost
      .querySelector<HTMLButtonElement>(".aui-file-viewer__load-more button")!
      .click();
    pendingLoadMoreResolve!({
      content: "beta",
      eof: false,
      nextOffset: 10,
      version: "v1",
    });
    await vi.waitFor(() => {
      expect(readLineTexts()).toEqual([
        { line: "1", code: "alpha" },
        { line: "2", code: "beta" },
      ]);
    });

    // Start Load more #2 and race with Edit mode transition before it settles
    const loadMoreBtn = fvHost.querySelector<HTMLButtonElement>(
      ".aui-file-viewer__load-more button",
    )!;
    loadMoreBtn.click();
    const staleLoadMoreResolve = pendingLoadMoreResolve!;
    expect(loadMoreCalls).toBe(2);

    const editBtn = fvHost.querySelector<HTMLButtonElement>(
      '[data-viewer-action="toggle-mode"]',
    )!;
    editBtn.click();
    expect(loadMoreBtn.disabled).toBe(true);

    // Late Load more resolves during/after loadFullForEdit -> MUST NOT corrupt editor!
    staleLoadMoreResolve({
      content: "CORRUPT_STALE_CHUNK\n",
      eof: false,
      nextOffset: 99,
      version: "v-stale",
    });
    await Promise.resolve();
    pendingFullResolve!({
      kind: "text",
      relativePath: "paged.txt",
      content: "alpha\nbeta-gamma\n",
      size: 17,
      eof: true,
      version: "sha-full",
      editable: true,
    });
    await vi.waitFor(() => {
      expect(viewer.getMode()).toBe("edit");
    });
    const editorTa = fvHost.querySelector<HTMLTextAreaElement>(
      "textarea.aui-file-viewer__editor",
    )!;
    expect(editorTa.value).toBe("alpha\nbeta-gamma\n");
    expect(editorTa.value).not.toContain("CORRUPT_STALE_CHUNK");
    viewer.destroy();
    fvHost.remove();
  });

  it("rejects overlong workspace exclusion rules", () => {
    expect(validateExclusionRulePattern("a".repeat(257))).toMatchObject({
      ok: false,
      code: "too-long",
    });
  });

  it("invalidates an in-flight search as soon as the next query is queued", async () => {
    let resolveFirstSearch!: (res: {
      matches: Array<{ relativePath: string }>;
    }) => void;
    let firstSearchAborted = false;
    const searchController = createWorkspaceFileTreeController({
      workspaceCwd: "/work/demo",
      searchDebounceMs: 60,
      listDirectory: async (relativePath) => ({ relativePath, entries: [] }),
      searchFiles: (q, _prefs, signal) => {
        if (q === "old") {
          signal.addEventListener("abort", () => {
            firstSearchAborted = true;
          });
          return new Promise((r) => {
            resolveFirstSearch = r;
          });
        }
        return Promise.resolve({
          matches: [{ relativePath: "a/b/leaf.ts" }],
        });
      },
    });
    searchController.setQuery("old");
    await new Promise((r) => setTimeout(r, 80));
    searchController.setQuery("new");
    expect(firstSearchAborted).toBe(true);
    // Resolving the stale "old" search during the debounce window MUST NOT overwrite "new" searching state!
    resolveFirstSearch({ matches: [{ relativePath: "stale.ts" }] });
    await Promise.resolve();
    expect(searchController.getState().searchStatus).toBe("searching");
    expect(searchController.getState().searchMatches).toEqual([]);
    await vi.waitFor(() => {
      expect(searchController.getState().searchStatus).toBe("ready");
      expect(
        searchController.getState().searchMatches.map((m) => m.relativePath),
      ).toEqual(["a/b/leaf.ts"]);
    });

    searchController.destroy();
  });

  it("reveals the ancestor chain before creating in a nested search result", async () => {
    const searchController = createWorkspaceFileTreeController({
      workspaceCwd: "/work/demo",
      searchDebounceMs: 0,
      listDirectory: async (rel) => {
        if (rel === "") {
          return {
            relativePath: "",
            entries: [{ name: "a", relativePath: "a", kind: "directory" }],
          };
        }
        if (rel === "a") {
          return {
            relativePath: "a",
            entries: [{ name: "b", relativePath: "a/b", kind: "directory" }],
          };
        }
        if (rel === "a/b") {
          return {
            relativePath: "a/b",
            entries: [
              { name: "leaf.ts", relativePath: "a/b/leaf.ts", kind: "file" },
            ],
          };
        }
        return { relativePath: rel, entries: [] };
      },
      searchFiles: async () => ({ matches: [{ relativePath: "a/b/leaf.ts" }] }),
    });
    searchController.setQuery("leaf");
    await vi.waitFor(() =>
      expect(searchController.getState().searchStatus).toBe("ready"),
    );
    const treeHost = document.body.appendChild(document.createElement("div"));
    const nestedTree = mountFileTree({
      container: treeHost,
      controller: searchController,
      onSelectFile() {},
      onTogglePinFile() {},
      onCreateFile() {},
    });
    nestedTree.startCreate("file", "a/b");
    const nestedInput = await vi.waitFor(() => {
      const inp = treeHost.querySelector<HTMLInputElement>(
        'input[data-tree-edit-input="create-file"]',
      );
      expect(inp).not.toBeNull();
      return inp!;
    });
    const inlineRow = nestedInput.closest<HTMLElement>(
      ".aui-file-tree__edit-wrap",
    )!;
    expect(inlineRow.style.getPropertyValue("--aui-tree-depth")).toBe("2");
    nestedTree.destroy();
    treeHost.remove();

    searchController.destroy();
  });

  it("rebinds the navigator resize observer when its host changes", () => {
    const searchController = createWorkspaceFileTreeController({
      workspaceCwd: "/work/demo",
      listDirectory: async (relativePath) => ({ relativePath, entries: [] }),
    });
    const observedEls: Element[] = [];
    class TrackingRO {
      observe(el: Element) {
        observedEls.push(el);
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", TrackingRO);
    try {
      const row1 = document.body.appendChild(document.createElement("div"));
      const host1 = row1.appendChild(document.createElement("div"));
      const row2 = document.body.appendChild(document.createElement("div"));
      const host2 = row2.appendChild(document.createElement("div"));
      const nav = mountFileNavigator({
        container: host1,
        controller: searchController,
        page: false,
        onSelectFile() {},
        onTogglePinFile() {},
      });
      expect(observedEls.at(-1)).toBe(row1);
      host2.appendChild(nav.root);
      nav.measureLayout();
      expect(observedEls.at(-1)).toBe(row2);
      nav.destroy();
      row1.remove();
      row2.remove();
    } finally {
      vi.unstubAllGlobals();
    }
    searchController.destroy();
  });

  it("keeps file-viewer unsaved confirmation dialog inside a shadow root", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const shadow = host.attachShadow({ mode: "open" });
    const viewerHost = shadow.appendChild(document.createElement("div"));
    const viewer = mountFileViewer({
      container: viewerHost,
      relativePath: "a.txt",
      onSave: async () => ({ ok: true, version: "v2", size: 10 }),
    });
    try {
      viewer.setDocument({
        kind: "text",
        relativePath: "a.txt",
        content: "hello\n",
        size: 6,
        eof: true,
        editable: true,
        version: "v1",
      });
      await viewer.enterEditMode();
      const editor = viewerHost.querySelector<HTMLTextAreaElement>(
        ".aui-file-viewer__editor",
      )!;
      editor.focus();
      editor.value = "hello world\n";
      editor.dispatchEvent(new Event("input", { bubbles: true }));

      const closePromise = viewer.confirmClose("close");
      const dialog = await vi.waitFor(() => {
        const d = shadow.querySelector<HTMLDialogElement>(
          "dialog.aui-file-viewer__confirm-dialog[open]",
        );
        expect(d).not.toBeNull();
        return d!;
      });
      expect(
        document.body.querySelector("dialog.aui-file-viewer__confirm-dialog"),
      ).toBeNull();
      dialog
        .querySelector<HTMLButtonElement>('[data-confirm-action="discard"]')!
        .click();
      expect(await closePromise).toBe("discard");
    } finally {
      viewer.destroy();
      host.remove();
    }
  });

  it("hands focus to the remaining companion-dock tab on close inside a shadow root", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const shadow = host.attachShadow({ mode: "open" });
    const dockHost = shadow.appendChild(document.createElement("div"));
    const dock = mountCompanionDock({ container: dockHost });

    dock.upsertTab(
      {
        id: "file-a",
        label: "a.txt",
        content: document.createElement("div"),
        closable: true,
      },
      { activate: true },
    );
    dock.upsertTab(
      {
        id: "file-b",
        label: "b.txt",
        content: document.createElement("div"),
        closable: true,
      },
      { activate: false },
    );

    try {
      const tabA = dockHost.querySelector<HTMLButtonElement>(
        '[role="tab"][data-value="file-a"]',
      )!;
      tabA.focus();
      expect(shadow.activeElement).toBe(tabA);
      dock.removeTab("file-a");
      expect(shadow.activeElement).toBe(
        dockHost.querySelector('[role="tab"][data-value="file-b"]'),
      );
    } finally {
      dock.destroy();
      host.remove();
    }
  });

  it("renders a trailing reload button in inline FileNavigator search bar that refreshes expanded folders, prunes deleted folders, refreshes active search, and preserves focus", async () => {
    let generation = 1;
    let releasePendingRefresh: () => void = () => {};
    let holdNextRootRefresh = false;
    let searchCalls = 0;

    const controller = createWorkspaceFileTreeController({
      workspaceCwd: "/repo",
      searchDebounceMs: 0,
      async listDirectory(rel) {
        if (rel === "" && holdNextRootRefresh) {
          holdNextRootRefresh = false;
          await new Promise<void>((resolve) => {
            releasePendingRefresh = resolve;
          });
        }
        if (rel === "") {
          return {
            relativePath: rel,
            entries:
              generation === 1
                ? [
                    {
                      name: "src",
                      relativePath: "src",
                      kind: "directory" as const,
                    },
                    {
                      name: "README.md",
                      relativePath: "README.md",
                      kind: "file" as const,
                    },
                  ]
                : [
                    {
                      name: "src",
                      relativePath: "src",
                      kind: "directory" as const,
                    },
                    {
                      name: "README.md",
                      relativePath: "README.md",
                      kind: "file" as const,
                    },
                    {
                      name: "CHANGELOG.md",
                      relativePath: "CHANGELOG.md",
                      kind: "file" as const,
                    },
                  ],
          };
        }
        if (rel === "src") {
          return {
            relativePath: rel,
            entries:
              generation === 1
                ? [
                    {
                      name: "legacy",
                      relativePath: "src/legacy",
                      kind: "directory" as const,
                    },
                    {
                      name: "index.ts",
                      relativePath: "src/index.ts",
                      kind: "file" as const,
                    },
                  ]
                : [
                    {
                      name: "index.ts",
                      relativePath: "src/index.ts",
                      kind: "file" as const,
                    },
                    {
                      name: "fresh.ts",
                      relativePath: "src/fresh.ts",
                      kind: "file" as const,
                    },
                  ],
          };
        }
        if (rel === "src/legacy") {
          if (generation > 1) {
            throw new Error("ENOENT: src/legacy deleted");
          }
          return {
            relativePath: rel,
            entries: [
              {
                name: "old.ts",
                relativePath: "src/legacy/old.ts",
                kind: "file" as const,
              },
            ],
          };
        }
        return { relativePath: rel, entries: [] };
      },
      async searchFiles(query) {
        searchCalls += 1;
        const candidates =
          generation === 1
            ? ["README.md", "src/index.ts"]
            : ["README.md", "CHANGELOG.md", "src/index.ts", "src/fresh.ts"];
        return {
          matches: candidates
            .filter((p) => p.toLowerCase().includes(query.toLowerCase()))
            .map((relativePath) => ({
              relativePath,
              name: relativePath.split("/").pop()!,
              kind: "file" as const,
            })),
        };
      },
    });

    const navHost = document.body.appendChild(document.createElement("div"));
    const pageHost = document.body.appendChild(document.createElement("div"));
    const nav = mountFileNavigator({
      container: navHost,
      controller,
      page: false,
      showHiddenToggle: false,
      onSelectFile() {},
    });
    const page = mountFilesPage({
      container: pageHost,
      controller,
      showHiddenToggle: false,
      onSelectFile() {},
    });

    try {
      await controller.loadDirectory("");
      await controller.setDirectoryExpanded("src", true);
      await controller.setDirectoryExpanded("src/legacy", true);
      nav.syncNow();

      // Inline navigator places reload button immediately to the right of the search control
      const searchBar = navHost.querySelector<HTMLElement>(
        ".aui-file-nav__search-bar",
      )!;
      const children = Array.from(searchBar.children);
      expect(
        children.map(
          (el) =>
            (el as HTMLElement).dataset["navAction"] ??
            el.tagName.toLowerCase(),
        ),
      ).toEqual(["search-settings", "input", "clear-search", "reload"]);

      // FilesPage keeps reload in its page header without duplicating it inside the page search bar
      expect(
        pageHost.querySelector(
          '.aui-files-page .aui-file-nav__search-bar [data-nav-action="reload"]',
        ),
      ).toBeNull();
      expect(
        pageHost.querySelector('.aui-files-page [data-files-action="reload"]'),
      ).not.toBeNull();

      const reloadBtn = searchBar.querySelector<HTMLButtonElement>(
        'button[data-nav-action="reload"]',
      )!;
      expect(reloadBtn.getAttribute("aria-label")).toBe("Reload files");

      // Mutate workspace listing (new files added, expanded src/legacy deleted) and click reload
      generation = 2;
      holdNextRootRefresh = true;
      reloadBtn.focus();
      expect(document.activeElement).toBe(reloadBtn);
      reloadBtn.click();
      // Rapid second click while in-flight is ignored and focus stays on reloadBtn
      expect(reloadBtn.getAttribute("aria-disabled")).toBe("true");
      expect(document.activeElement).toBe(reloadBtn);
      reloadBtn.click();

      releasePendingRefresh();
      await vi.waitFor(() => {
        expect(reloadBtn.hasAttribute("aria-disabled")).toBe(false);
      });
      expect(document.activeElement).toBe(reloadBtn);

      expect(
        navHost.querySelector('.aui-file-tree__item[data-path="CHANGELOG.md"]'),
      ).not.toBeNull();
      expect(
        navHost.querySelector('.aui-file-tree__item[data-path="src/fresh.ts"]'),
      ).not.toBeNull();
      expect(
        navHost.querySelector('.aui-file-tree__item[data-path="src/legacy"]'),
      ).toBeNull();
      expect(controller.getState().expandedDirs.has("src/legacy")).toBe(false);
      expect(controller.getState().dirCache.has("src/legacy")).toBe(false);

      // With an active search query, clicking reload also refreshes search results
      nav.searchInput.value = "fresh";
      nav.searchInput.dispatchEvent(new Event("input"));
      await vi.waitFor(() => expect(searchCalls).toBe(1));
      reloadBtn.click();
      await vi.waitFor(() => expect(searchCalls).toBe(2));
    } finally {
      page.destroy();
      nav.destroy();
      controller.destroy();
      pageHost.remove();
      navHost.remove();
    }
  });

  it("switches read-only and external Markdown between Preview and line-numbered Raw mode, and mounts workspaceControl above file-tree search", async () => {
    const viewerHost = document.body.appendChild(document.createElement("div"));
    const quotes: Array<{
      mode: string;
      selectedText: string;
      startLine?: number;
      endLine?: number;
    }> = [];
    const viewer = mountFileViewer({
      container: viewerHost,
      relativePath: ".references/pretty-aui/README.md",
      defaultMode: "edit",
      onSave: async () => ({ ok: false, message: "Should never save" }),
      onQuoteSelection: (sel) => {
        quotes.push(sel);
      },
    });
    const navHost = document.body.appendChild(document.createElement("div"));
    const pageHost = document.body.appendChild(document.createElement("div"));
    const controller = createWorkspaceFileTreeController({
      workspaceCwd: "/workspace/hagency-kit",
      async listDirectory() {
        return { relativePath: "", entries: [] };
      },
    });
    const navWsControl = document.createElement("div");
    navWsControl.className = "aui-workspace-picker";
    navWsControl.dataset["testid"] = "nav-ws-picker";
    const pageWsControl = document.createElement("div");
    pageWsControl.className = "aui-workspace-picker";
    pageWsControl.dataset["testid"] = "page-ws-picker";

    const nav = mountFileNavigator({
      container: navHost,
      controller,
      workspaceControl: navWsControl,
      page: false,
      showHiddenToggle: false,
      onSelectFile() {},
    });
    const page = mountFilesPage({
      container: pageHost,
      controller,
      workspaceControl: pageWsControl,
      showHiddenToggle: false,
      onSelectFile() {},
    });

    try {
      // 1. Workspace control sits directly above the search bar in inline navigator, and in header of FilesPage
      const navBody = navHost.querySelector<HTMLElement>(
        ".aui-file-nav__body",
      )!;
      expect(
        navBody.firstElementChild?.classList.contains(
          "aui-file-nav__workspace",
        ),
      ).toBe(true);
      expect(navBody.firstElementChild?.contains(navWsControl)).toBe(true);
      expect(
        navBody.children[1]?.classList.contains("aui-file-nav__search-bar"),
      ).toBe(true);

      const pageHeader = pageHost.querySelector<HTMLElement>(
        ".aui-files-page__header",
      )!;
      expect(
        pageHeader.firstElementChild?.classList.contains(
          "aui-files-page__workspace",
        ),
      ).toBe(true);
      expect(pageHeader.firstElementChild?.contains(pageWsControl)).toBe(true);
      expect(pageHost.querySelector(".aui-files-page__path")).toBeNull();

      // 2. External/read-only Markdown opened with { initialMode: "raw" } starts in Raw mode and toggles Raw <-> Preview
      viewer.setDocument(
        {
          kind: "markdown",
          relativePath: ".references/pretty-aui/README.md",
          content:
            "# Title\r\n\r\nSecond paragraph\r\n## Details\r\nLine five\r\n",
          size: 52,
          eof: true,
          editable: false,
          notEditableReason: "Files outside the workspace are read-only.",
        },
        { initialMode: "raw" },
      );
      expect(viewer.getMode()).toBe("raw");
      expect(viewerHost.querySelector(".aui-file-viewer__markdown")).toBeNull();

      const toggleBtn = viewerHost.querySelector<HTMLButtonElement>(
        'button[data-viewer-action="toggle-mode"]',
      )!;
      expect(toggleBtn.hidden).toBe(false);
      expect(toggleBtn.disabled).toBe(false);
      expect(toggleBtn.dataset["mode"]).toBe("raw");
      expect(toggleBtn.dataset["nextMode"]).toBe("view");
      expect(toggleBtn.getAttribute("aria-label")).toBe("Preview");

      const textarea = viewerHost.querySelector<HTMLTextAreaElement>(
        "textarea.aui-file-viewer__editor",
      )!;
      expect(textarea).not.toBeNull();
      expect(textarea.readOnly).toBe(true);
      expect(textarea.value).toBe(
        "# Title\n\nSecond paragraph\n## Details\nLine five\n",
      );

      const gutters = Array.from(
        viewerHost.querySelectorAll<HTMLElement>(
          ".aui-file-viewer__editor-row > .aui-file-viewer__gutter",
        ),
        (el) => el.textContent,
      );
      expect(gutters).toEqual(["1", "2", "3", "4", "5", "6"]);
      expect(viewer.canSave()).toBe(false);
      expect(viewer.isDirty()).toBe(false);

      // revealLine & active-line gutter highlight work identically to Edit mode
      viewer.revealLine(3);
      expect(
        textarea.value.slice(textarea.selectionStart, textarea.selectionEnd),
      ).toBe("Second paragraph");
      expect(
        viewerHost
          .querySelector('.aui-file-viewer__editor-row[data-line="3"]')
          ?.getAttribute("data-active"),
      ).toBe("true");

      // Word wrap toggle works in Raw mode
      const wrapBtn = viewerHost.querySelector<HTMLButtonElement>(
        'button[data-viewer-action="wrap"]',
      )!;
      expect(wrapBtn.hidden).toBe(false);
      expect(wrapBtn.getAttribute("aria-pressed")).toBe("true");
      wrapBtn.click();
      expect(wrapBtn.getAttribute("aria-pressed")).toBe("false");
      expect(
        viewerHost
          .querySelector(".aui-file-viewer__editor-wrap")
          ?.getAttribute("data-wrap"),
      ).toBe("false");

      // Context menu in Raw mode omits edit mutations while keeping Copy Reference, Quote, Preview, and Word Wrap
      viewer.bodyHost.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 24,
          clientY: 24,
        }),
      );
      const rawMenu = document.querySelector<HTMLElement>(
        '.aui-menu[data-file-viewer-context-menu="raw"]',
      )!;
      expect(rawMenu).not.toBeNull();
      expect(rawMenu.querySelector('[data-menu-id="cut"]')).toBeNull();
      expect(rawMenu.querySelector('[data-menu-id="paste"]')).toBeNull();
      expect(rawMenu.querySelector('[data-menu-id="delete"]')).toBeNull();
      expect(rawMenu.querySelector('[data-menu-id="duplicate"]')).toBeNull();
      expect(rawMenu.querySelector('[data-menu-id="save"]')).toBeNull();
      expect(
        rawMenu.querySelector('[data-menu-id="copy-reference"]'),
      ).not.toBeNull();
      expect(
        rawMenu.querySelector('[data-menu-id="toggle-wrap"]'),
      ).not.toBeNull();

      rawMenu
        .querySelector<HTMLButtonElement>('[data-menu-id="quote-to-chat"]')!
        .click();
      expect(quotes).toEqual([
        {
          relativePath: ".references/pretty-aui/README.md",
          mode: "raw",
          selectedText: "Second paragraph",
          startLine: 3,
          endLine: 3,
        },
      ]);

      // Switch Raw -> Preview -> Raw
      toggleBtn.click();
      await vi.waitFor(() => expect(viewer.getMode()).toBe("view"));
      expect(toggleBtn.dataset["mode"]).toBe("view");
      expect(toggleBtn.dataset["nextMode"]).toBe("raw");
      expect(toggleBtn.getAttribute("aria-label")).toBe("Raw");
      expect(
        viewerHost.querySelector(".aui-file-viewer__markdown"),
      ).not.toBeNull();

      toggleBtn.click();
      await vi.waitFor(() => expect(viewer.getMode()).toBe("raw"));
      expect(
        viewerHost.querySelector<HTMLTextAreaElement>(
          "textarea.aui-file-viewer__editor",
        )?.readOnly,
      ).toBe(true);

      // 3. External/read-only plain-text opened with { initialMode: "raw" } also starts in Raw and toggles Raw <-> View
      viewer.setDocument(
        {
          kind: "text",
          relativePath: ".references/pretty-aui/src/index.ts",
          content: "export const x = 1;\nexport const y = 2;\n",
          size: 40,
          eof: true,
          editable: false,
          notEditableReason: "Files outside the workspace are read-only.",
        },
        { initialMode: "raw" },
      );
      expect(viewer.getMode()).toBe("raw");
      expect(toggleBtn.getAttribute("aria-label")).toBe("View");
      expect(
        viewerHost.querySelector<HTMLTextAreaElement>(
          "textarea.aui-file-viewer__editor",
        )?.readOnly,
      ).toBe(true);
      toggleBtn.click();
      await vi.waitFor(() => expect(viewer.getMode()).toBe("view"));
      expect(toggleBtn.getAttribute("aria-label")).toBe("Raw");
      expect(
        viewerHost.querySelector(".aui-file-viewer__source"),
      ).not.toBeNull();
      toggleBtn.click();
      await vi.waitFor(() => expect(viewer.getMode()).toBe("raw"));

      // 4. Read-only Markdown opened WITHOUT initialMode starts in Preview ("view") and toggles Preview <-> Raw
      viewer.setDocument({
        kind: "markdown",
        relativePath: "docs/guide.md",
        content: "# Guide\n\nRead-only body.\n",
        size: 25,
        eof: true,
        editable: false,
      });
      expect(viewer.getMode()).toBe("view");
      expect(
        viewerHost.querySelector(".aui-file-viewer__markdown"),
      ).not.toBeNull();
      expect(toggleBtn.getAttribute("aria-label")).toBe("Raw");
      toggleBtn.click();
      await vi.waitFor(() => expect(viewer.getMode()).toBe("raw"));
      toggleBtn.click();
      await vi.waitFor(() => expect(viewer.getMode()).toBe("view"));
    } finally {
      page.destroy();
      nav.destroy();
      expect(navWsControl.parentElement).toBeNull();
      expect(pageWsControl.parentElement).toBeNull();
      controller.destroy();
      viewer.destroy();
      pageHost.remove();
      navHost.remove();
      viewerHost.remove();
    }
  });

  it("auto-upgrades paged initialMode='raw', surfaces loadFullForEdit failures on enterRawMode, preserves initialMode across reload/rehydrate, and never locks editable documents out of Edit", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    let fullFetchShouldFail = false;
    let reloadCount = 0;
    const viewer = mountFileViewer({
      container: host,
      relativePath: "notes/editable.md",
      onSave: async () => ({ ok: true, version: "v2" }),
      onReload: async () => {
        reloadCount += 1;
        return {
          kind: "markdown",
          relativePath: "notes/external.md",
          content: `# Reloaded ${reloadCount}\n`,
          size: 14,
          eof: true,
          editable: false,
        };
      },
      loadFullForEdit: async () => {
        if (fullFetchShouldFail) {
          throw new Error("Full fetch unavailable");
        }
        return {
          kind: "text",
          relativePath: "notes/large.ts",
          content: "line 1\nline 2\nline 3\n",
          size: 21,
          eof: true,
          editable: false,
        };
      },
    });

    try {
      // 1. Paged read-only document opened with initialMode: "raw" auto-upgrades to full text
      viewer.setDocument(
        {
          kind: "text",
          relativePath: "notes/large.ts",
          content: "line 1\n",
          size: 21,
          eof: false,
          nextOffset: 7,
          editable: false,
        },
        { initialMode: "raw" },
      );
      expect(viewer.getMode()).toBe("raw");
      await vi.waitFor(() =>
        expect(
          host.querySelector<HTMLTextAreaElement>(
            "textarea.aui-file-viewer__editor",
          )?.value,
        ).toBe("line 1\nline 2\nline 3\n"),
      );

      // 2. Explicit enterRawMode() surfaces notice banner when loadFullForEdit fails
      fullFetchShouldFail = true;
      viewer.setDocument({
        kind: "markdown",
        relativePath: "notes/large.md",
        content: "# Partial\n",
        size: 40,
        eof: false,
        nextOffset: 10,
        editable: false,
      });
      expect(viewer.getMode()).toBe("view");
      expect(await viewer.enterRawMode()).toBe(false);
      expect(
        host.querySelector<HTMLElement>('[data-banner="notice"]')?.hidden,
      ).toBe(false);
      expect(
        host.querySelector<HTMLElement>('[data-banner="notice"]')?.textContent,
      ).toContain("Full fetch unavailable");
      fullFetchShouldFail = false;

      // 3. Reload & dehydrate/rehydrate preserve initialMode: "raw"
      viewer.setDocument(
        {
          kind: "markdown",
          relativePath: "notes/external.md",
          content: "# Initial\n",
          size: 10,
          eof: true,
          editable: false,
        },
        { initialMode: "raw" },
      );
      expect(viewer.getMode()).toBe("raw");
      host
        .querySelector<HTMLButtonElement>(
          'button[data-viewer-action="reload"]',
        )!
        .click();
      await vi.waitFor(() =>
        expect(
          host.querySelector<HTMLTextAreaElement>(
            "textarea.aui-file-viewer__editor",
          )?.value,
        ).toBe("# Reloaded 1\n"),
      );
      expect(viewer.getMode()).toBe("raw");

      expect(viewer.dehydrate()).toBe(true);
      await viewer.rehydrate();
      expect(viewer.getMode()).toBe("raw");
      expect(
        host.querySelector<HTMLTextAreaElement>(
          "textarea.aui-file-viewer__editor",
        )?.value,
      ).toBe("# Reloaded 2\n");

      // 4. Editable document opened with { initialMode: "raw" } is NOT locked out of Edit
      viewer.setDocument(
        {
          kind: "markdown",
          relativePath: "notes/editable.md",
          content: "# Editable\n",
          size: 11,
          eof: true,
          editable: true,
        },
        { initialMode: "raw" },
      );
      expect(viewer.getMode()).toBe("raw");
      const toggleBtn = host.querySelector<HTMLButtonElement>(
        'button[data-viewer-action="toggle-mode"]',
      )!;
      expect(toggleBtn.getAttribute("aria-label")).toBe("Preview");

      // Toggling Raw -> Preview exposes Edit on the header button instead of locking out Edit
      toggleBtn.click();
      await vi.waitFor(() => expect(viewer.getMode()).toBe("view"));
      expect(toggleBtn.getAttribute("aria-label")).toBe("Edit");

      toggleBtn.click();
      await vi.waitFor(() => expect(viewer.getMode()).toBe("edit"));
      expect(
        host.querySelector<HTMLTextAreaElement>(
          "textarea.aui-file-viewer__editor",
        )?.readOnly,
      ).toBe(false);
    } finally {
      viewer.destroy();
      host.remove();
    }
  });
});
