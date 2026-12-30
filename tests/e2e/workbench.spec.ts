import { expect, test, type Page } from "@playwright/test";

// Tiny 1x1 transparent PNG bytes for real File / blob: attachment tests
const TINY_PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

function attachCspAndErrorGuards(page: Page) {
  const cspViolations: string[] = [];
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  });
  void page.addInitScript(() => {
    (window as unknown as { __cspViolations: string[] }).__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (ev) => {
      (window as unknown as { __cspViolations: string[] }).__cspViolations.push(
        `${ev.violatedDirective}: ${ev.blockedURI || "inline"}`,
      );
    });
  });

  return {
    async assertZeroViolations() {
      const domViolations = await page.evaluate(
        () =>
          (window as unknown as { __cspViolations?: string[] })
            .__cspViolations ?? [],
      );
      expect([...cspViolations, ...domViolations]).toEqual([]);
      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);
    },
  };
}

test("loads static workbench index with zero JavaScript requests and stacks parity columns at 375px phone width", async ({
  page,
}) => {
  const guards = attachCspAndErrorGuards(page);
  const jsRequests: string[] = [];
  page.on("request", (req) => {
    if (req.resourceType() === "script" || req.url().endsWith(".js")) {
      jsRequests.push(req.url());
    }
  });

  await page.goto("/");
  await expect(page.locator("nav.wb-nav a")).toHaveCount(5);
  expect(jsRequests).toEqual([]);

  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto("/parity.html");
  await expect(page.locator("#col-package")).toHaveAttribute(
    "data-parity-mounted",
    "true",
  );
  const colWidth = await page
    .locator("#col-package")
    .evaluate((el) => el.getBoundingClientRect().width);
  expect(colWidth).toBeGreaterThan(300);

  await guards.assertZeroViolations();
});

test("loads all vendored browser ESM bundles under strict no-eval CSP on port 4174", async ({
  page,
}) => {
  const guards = attachCspAndErrorGuards(page);
  await page.goto("http://127.0.0.1:4174/");
  await expect(page.locator("body")).toHaveAttribute(
    "data-dist-verified",
    "true",
  );
  const text = await page.locator("#dist-status").textContent();
  expect(text).toContain('"jitless": true');
  expect(text).toContain('"zodInitFlag": true');
  await guards.assertZeroViolations();
});

test("directory picker keeps a single Tab stop for folders and only navigates once on a double click during a slow listing", async ({
  page,
}) => {
  const guards = attachCspAndErrorGuards(page);
  await page.goto("/parity.html");
  await page.evaluate(async () => {
    const url = "/assets/peval/ui/directory-picker.js";
    const { mountDirectoryPicker } = (await import(
      url
    )) as typeof import("../../packages/cli/registry/targets/web-dom/ui/directory-picker.js");
    const paths: string[] = [];
    const picker = mountDirectoryPicker({
      async listDirectory({ path = "/root" }) {
        paths.push(path);
        document.body.dataset["paths"] = paths.join(",");
        if (path !== "/root")
          await new Promise<void>((resolve) =>
            document.addEventListener("finish-listing", () => resolve(), {
              once: true,
            }),
          );
        return {
          currentPath: path,
          breadcrumbs: [],
          entries: ["first", "second"].map((name) => ({
            name,
            path: path + "/" + name,
          })),
        };
      },
      onPick() {},
    });
    picker.open();
  });
  const row = (path: string) =>
    page.locator('.aui-directory-picker__list [data-dir-path="' + path + '"]');
  await row("/root/first").focus();
  await page.keyboard.press("ArrowDown");
  await expect(row("/root/second")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    page.locator('.aui-directory-picker__hidden-toggle input[type="checkbox"]'),
  ).toBeFocused();
  await row("/root/first").dblclick();
  await expect(page.locator(".aui-directory-picker__list")).toHaveAttribute(
    "aria-busy",
    "true",
  );
  await page.evaluate(() =>
    document.dispatchEvent(new Event("finish-listing")),
  );
  await expect(row("/root/first/first")).toBeFocused();
  await expect(page.locator("body")).toHaveAttribute(
    "data-paths",
    "/root,/root/first",
  );
  await guards.assertZeroViolations();
});

test("maintains DOM structure and interaction parity between package and vendor modes", async ({
  page,
}) => {
  const guards = attachCspAndErrorGuards(page);
  await page.goto("/parity.html");

  const pkgCol = page.locator("#col-package");
  const vendCol = page.locator("#col-vendor");
  await expect(pkgCol).toHaveAttribute("data-parity-mounted", "true");
  await expect(vendCol).toHaveAttribute("data-parity-mounted", "true");

  // Compare rendered session panel message + tool card structure across both modes
  await expect(pkgCol.locator(".aui-msg--user > div").first()).toHaveText(
    "Check cross-mode parity",
  );
  await expect(vendCol.locator(".aui-msg--user > div").first()).toHaveText(
    "Check cross-mode parity",
  );
  await expect(
    pkgCol.locator(".aui-msg--user .aui-msg__footer button"),
  ).toHaveAccessibleName("Copy");
  await expect(
    vendCol.locator(".aui-msg--user .aui-msg__footer button"),
  ).toHaveAccessibleName("Copy");
  await expect(pkgCol.locator(".aui-tool")).toHaveCount(1);
  await expect(vendCol.locator(".aui-tool")).toHaveCount(1);

  // Exercise composer send on both modes
  for (const col of [pkgCol, vendCol]) {
    const shell = col.locator(".aui-composer__shell");
    const shadow = await shell.evaluate((el) => getComputedStyle(el).boxShadow);
    const editor = col.locator(".aui-composer__textarea");
    await editor.fill("Hello parity");
    await expect(editor).toBeFocused();
    await expect(editor).toHaveCSS("outline-style", "none");
    await expect(shell).toHaveCSS("box-shadow", shadow);
    await editor.press("Enter");
    await expect(col.locator(".aui-msg").last()).toContainText(
      "Echo: Hello parity",
    );
  }

  // Exercise dialog open & close on vendor column
  await vendCol.locator("[data-open-dialog]").click();
  const openDialog = page.locator("dialog[open]");
  await expect(openDialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(openDialog).toHaveCount(0);

  await guards.assertZeroViolations();
});

test("renders readable OFM static notes with JS disabled", async ({
  browser,
}) => {
  const ctx = await browser.newContext({ javaScriptEnabled: false });
  try {
    const page = await ctx.newPage();
    await page.goto("/subpath/notes.html");
    await expect(page.locator("#h-overview")).toHaveText(
      "Zero-Framework UI Architecture",
    );
    await expect(page.locator("[data-graph-fallback]")).toBeVisible();
    await expect(page.locator("[data-outline] a")).toHaveCount(3);
    await expect(page.locator("canvas.aui-graph__canvas")).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});

test("a graph mounted out of view has exactly one keyboard entry when revealed", async ({
  page,
}) => {
  await page.route("**/subpath/notes.html", async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(
      "<div data-local-graph ",
      "<div hidden data-local-graph ",
    );
    await route.fulfill({ response, body });
  });
  await page.goto("/subpath/notes.html");
  const graph = page.locator("[data-local-graph]");
  await expect(graph).toHaveAttribute("data-graph-ready", "true");
  await graph.evaluate((el) => el.removeAttribute("hidden"));
  await expect(graph.locator('a[tabindex="0"]')).toHaveCount(1);
  const current = graph
    .getByRole("group")
    .and(graph.locator('[aria-current="page"]'));
  await expect(current).toHaveAccessibleName(/.+/);
  await graph.locator('a[tabindex="0"]').press("Home");
  await expect(current).toBeFocused();
  await expect(graph.locator('[tabindex="0"]')).toHaveCount(1);
  await current.press("+");
  await expect(graph).toHaveAttribute("data-graph-scale", "2");
});

test("visible graph nodes grow to their settled radii unless motion is reduced", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const paints: { radius: number; alpha: number }[] = [];
    Object.assign(window, { graphEntrancePaints: paints });
    const proto = CanvasRenderingContext2D.prototype;
    const arc = proto.arc;
    proto.arc = function (x, y, radius, start, end, counterclockwise) {
      if (
        this.canvas.matches(".aui-graph__canvas") &&
        Math.abs(x - this.canvas.clientWidth / 2) < 0.5 &&
        Math.abs(y - this.canvas.clientHeight / 2) < 0.5
      ) {
        paints.push({ radius, alpha: this.globalAlpha });
      }
      return arc.call(this, x, y, radius, start, end, counterclockwise);
    };
  });
  const paints = () =>
    page.evaluate(
      () =>
        (
          window as unknown as {
            graphEntrancePaints: { radius: number; alpha: number }[];
          }
        ).graphEntrancePaints,
    );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/subpath/notes.html");
  const stage = page.locator("[data-graph-stage]");
  await stage.scrollIntoViewIfNeeded();
  await expect.poll(async () => (await paints()).length).toBeGreaterThan(0);
  const rest = (await paints())[0]!;
  expect(rest.alpha).toBe(1);
  expect(
    (await paints()).every(
      (frame) => frame.radius === rest.radius && frame.alpha === 1,
    ),
  ).toBe(true);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.reload();
  await stage.scrollIntoViewIfNeeded();
  await expect.poll(async () => (await paints()).at(-1)).toEqual(rest);
  const frames = await paints();
  expect(frames[0]!.radius).toBeLessThan(rest.radius * 0.5);
  expect(frames[0]!.alpha).toBeLessThan(0.5);
  expect(
    frames.some(
      (frame) =>
        frame.alpha > 0.5 && frame.alpha < 1 && frame.radius < rest.radius,
    ),
  ).toBe(true);
});

test("graph resolves light-dark() design tokens to bright non-black canvas styles in dark mode", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const labelStyles: string[] = [];
    Object.assign(window, { __graphLabelFillStyles: labelStyles });
    const proto = CanvasRenderingContext2D.prototype;
    const fillText = proto.fillText;
    proto.fillText = function (text, x, y, maxWidth) {
      if (this.canvas.matches(".aui-graph__canvas")) {
        labelStyles.push(String(this.fillStyle));
      }
      return maxWidth !== undefined
        ? fillText.call(this, text, x, y, maxWidth)
        : fillText.call(this, text, x, y);
    };
  });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.goto("/subpath/notes.html");
  const graph = page.locator("[data-local-graph]");
  await expect(graph).toHaveAttribute("data-graph-ready", "true");
  const styles = await page.evaluate(
    () =>
      (window as unknown as { __graphLabelFillStyles: string[] })
        .__graphLabelFillStyles,
  );
  expect(styles.length).toBeGreaterThan(0);
  // Before fixing D1, light-dark(...) failed canvas parsing and stayed "#000000"
  for (const style of styles) {
    expect(style).not.toBe("#000000");
    expect(style).not.toBe("rgb(0, 0, 0)");
  }
});

test("graph focus fades second-degree notes and restores them on blur", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/subpath/notes.html");
  const graph = page.locator("[data-local-graph]");
  await expect(graph).toHaveAttribute("data-graph-ready", "true");
  const opacity = (title: string) =>
    graph.evaluate((view, title) => {
      const canvas = view.querySelector("canvas")!;
      const bounds = canvas.getBoundingClientRect();
      const node = Array.from(
        view.querySelectorAll<HTMLElement>(".aui-graph__node-link"),
      )
        .find((link) => link.title === title)!
        .getBoundingClientRect();
      const x =
        ((node.left + node.width / 2 - bounds.left) * canvas.width) /
        bounds.width;
      const y =
        ((node.top + node.height / 2 - bounds.top) * canvas.height) /
        bounds.height;
      // A link between the two outer notes crosses the centre disc.
      const pixels = canvas
        .getContext("2d")!
        .getImageData(x - 2, y - 2, 5, 5).data;
      let alpha = 255;
      for (let i = 3; i < pixels.length; i += 4)
        alpha = Math.min(alpha, pixels[i]!);
      return alpha;
    }, title);
  const rest = await opacity("Index");
  const neighbor = await opacity("Architecture");
  const target = graph.getByTitle("Design Tokens", { exact: true });
  await target.focus();
  await expect.poll(() => opacity("Index")).toBeLessThan(rest / 2);
  expect(await opacity("Architecture")).toBe(neighbor);
  await target.blur();
  await expect.poll(() => opacity("Index")).toBe(rest);
});

test("graph zoom follows the pointer and focused link while respecting reduced motion", async ({
  page,
}) => {
  for (const reducedMotion of ["reduce", "no-preference"] as const) {
    await page.emulateMedia({ reducedMotion });
    await page.goto("/subpath/notes.html");
    const graph = page.locator("[data-local-graph]");
    await expect(graph).toHaveAttribute("data-graph-ready", "true");
    const stage = graph.locator("[data-graph-stage]");
    await stage.scrollIntoViewIfNeeded();
    await stage.dblclick({ position: { x: 5, y: 5 } });
    await expect(graph).toHaveAttribute("data-graph-scale", "2");
    await stage.dblclick({ position: { x: 5, y: 5 }, modifiers: ["Shift"] });
    await expect(graph).toHaveAttribute("data-graph-scale", "1");
    const link = graph.locator("a[data-roving-item]").first();
    await link.press("+");
    await expect(graph).toHaveAttribute("data-graph-scale", "2");
    await link.press("-");
    await expect(graph).toHaveAttribute("data-graph-scale", "1");
    await expect(link).toBeFocused();
  }
});

test("progressively enhances OFM notes with nested hover previews, canvas graph, movable dialog, and clean page swap", async ({
  page,
}) => {
  const guards = attachCspAndErrorGuards(page);
  await page.goto("/subpath/notes.html");
  await expect(page.locator("body")).toHaveAttribute(
    "data-notes-enhanced",
    "index",
  );

  // 1. Relationship graph canvas & keyboard-focusable node links
  const graphHost = page.locator("[data-local-graph]");
  await expect(graphHost).toHaveAttribute("data-graph-ready", "true");
  await expect(graphHost.locator("canvas.aui-graph__canvas")).toBeVisible();
  await expect(
    graphHost.locator("a.aui-graph__node-link[data-roving-item]"),
  ).toHaveCount(2);

  // 2. Native dialog adopts #movable-callout while open and restores it on close
  await expect(page.locator("#note-article #movable-callout")).toHaveCount(1);
  await page.locator("#btn-open-note-dialog").click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("#movable-callout")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("#note-article #movable-callout")).toHaveCount(1);

  // 3. Nested depth-2 hover preview stack (article -> depth 0 Architecture -> depth 1 Design Tokens)
  const archLink = page
    .locator('#note-article a.website-link[data-note-id="architecture"]')
    .first();
  await archLink.hover();
  const depth0Card = page.locator('aside.aui-hover-preview[data-depth="0"]');
  await expect(depth0Card).toBeVisible();
  await expect(depth0Card.locator("[data-preview-body-ready]")).toBeVisible();

  const nestedTokensLink = depth0Card.locator(
    'a.website-link[data-note-id="tokens"]',
  );
  await nestedTokensLink.hover();
  const depth1Card = page.locator('aside.aui-hover-preview[data-depth="1"]');
  await expect(depth1Card).toBeVisible();

  // Escape dismisses ONLY topmost depth-1 card first, keeping depth-0 open!
  await page.keyboard.press("Escape");
  await expect(depth1Card).toHaveCount(0);
  await expect(depth0Card).toBeVisible();

  // 4. Client-side page swap tears down open preview cards, re-mounts cleanly, and preserves #movable-callout for the inspector dialog
  await page.locator("#btn-swap-note").click();
  await expect(page.locator("body")).toHaveAttribute(
    "data-notes-enhanced",
    "architecture",
  );
  await expect(page.locator("aside.aui-hover-preview")).toHaveCount(0);
  await expect(page.locator("#h-arch")).toHaveText("Architecture Note");
  await page.locator("#btn-open-note-dialog").click();
  await expect(page.locator("dialog[open] #movable-callout")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog[open]")).toHaveCount(0);

  await guards.assertZeroViolations();
});

test("simulates SEP-1865 MCP card pinned-turn isolation and MCP panel Codex UTF-16, turnsOmitted, and epoch reset", async ({
  page,
}) => {
  const guards = attachCspAndErrorGuards(page);

  // 1. Card view: filters out turn-acp-2 approval and renders GFM table + code block
  await page.goto("/card.html");
  await expect(page.locator("body")).toHaveAttribute("data-mcp-ready", "card");
  await expect(page.locator(".aui-md table")).toBeVisible();
  await expect(page.locator(".aui-code-block")).toBeVisible();
  await expect(page.locator(".aui-interaction")).toHaveCount(1);
  await expect(page.locator(".aui-interaction__title")).toHaveText(
    "Run host budget gate",
  );
  await page
    .locator(".aui-interaction button", { hasText: "Allow once" })
    .click();
  await expect(page.locator("#mcp-sim-status")).toHaveText("approved-turn-1");
  await expect(page.locator(".aui-interaction")).toHaveCount(0);

  // 2. Panel view: full session shows BOTH pending approvals on ACP, plus Codex UTF-16 & epoch handling
  await page.goto("/panel.html");
  await expect(page.locator("body")).toHaveAttribute("data-mcp-ready", "panel");
  await expect(page.locator(".aui-interaction")).toHaveCount(2);

  await page.locator("#btn-sim-switch-codex").click();
  await expect(page.locator("#mcp-sim-status")).toHaveText(
    "active:session-codex",
  );
  await expect(page.locator(".aui-msg").last()).toContainText(
    "Codex epoch 1 base output",
  );

  await page.locator("#btn-sim-codex-utf16").click();
  await expect(page.locator(".aui-msg").last()).toContainText("Slice 🚀 done");

  await page.locator("#btn-sim-codex-omitted").click();
  await expect(page.locator("#mcp-sim-status")).toHaveText(
    "turns:1,reset:false",
  );
  await expect(page.locator(".aui-msg").last()).toContainText("Slice 🚀 done");

  await page.locator("#btn-sim-codex-epoch").click();
  await expect(page.locator("#mcp-sim-status")).toHaveText(
    "epoch:2,reset:true",
  );
  await expect(page.locator(".aui-msg").last()).toContainText(
    "Codex epoch 2 base output",
  );

  await guards.assertZeroViolations();
});

test("sizes the composer mode menu to its labels within the viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 720 });
  await page.goto("/workspace.html");
  await expect(page.locator("body")).toHaveAttribute(
    "data-workspace-ready",
    "true",
  );
  await page.locator("#open-copilot-drawer").click();
  const mode = page.getByRole("button", { name: /^模式:/ });
  await mode.click();
  const menu = page.getByRole("menu", { name: "模式" });
  const choice = menu.getByRole("menuitemradio", { name: "严谨" });
  await expect(choice).toBeVisible();
  const { x: menuStart, width: compact } = (await menu.boundingBox())!;
  const rem = await page.evaluate(() =>
    parseFloat(getComputedStyle(document.documentElement).fontSize),
  );
  expect(compact).toBeLessThan(7.5 * rem);
  const selected = menu.getByRole("menuitemradio", { checked: true });
  await expect(selected).toHaveAccessibleName("均衡");
  await expect(menu.locator("svg:visible")).toHaveCount(1);
  const check = selected.locator("svg");
  await expect(check).toHaveAttribute("width", "14");
  expect(
    await selected.evaluate((el) => getComputedStyle(el, "::before").content),
  ).toBe("none");
  const labelEnd = await selected.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el.firstChild!);
    return range.getBoundingClientRect().right;
  });
  const mark = (await check.boundingBox())!;
  expect(mark.x - labelEnd).toBeCloseTo(8, 0);
  expect(menuStart + compact - mark.x - mark.width).toBeCloseTo(8, 0);
  await choice.click();
  await expect(mode).toHaveAccessibleName("模式: 严谨");
  await mode.click();
  await expect(selected).toHaveAccessibleName("严谨");
  await expect(menu.locator("svg:visible")).toHaveCount(1);
  await expect(check).toBeVisible();
  expect((await check.boundingBox())!.x).toBeCloseTo(mark.x, 0);
  expect((await menu.boundingBox())!.width).toBeCloseTo(compact, 0);
  await choice.evaluate((el) => {
    el.firstChild!.textContent = "LongModeLabel".repeat(6);
  });
  await expect
    .poll(() => menu.evaluate((el) => el.getBoundingClientRect().width))
    .toBeGreaterThan(compact);
  await expect(menu).toBeInViewport({ ratio: 1 });
  expect(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await page.keyboard.press("Escape");
  await expect(mode).toBeFocused();
});

test("passes Psycheval 12-directive strict CSP with light Chinese drawer in dark workspace, ws:// ACP, approval, cancel, and blob: image preview", async ({
  page,
}) => {
  const guards = attachCspAndErrorGuards(page);
  await page.emulateMedia({ colorScheme: "dark" });

  const resp = await page.goto("/workspace.html");
  expect(resp?.headers()["content-security-policy"]).toBe(
    "default-src 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' ws: wss:; media-src 'self' data: blob:; worker-src 'self'",
  );
  await expect(page.locator("body")).toHaveAttribute(
    "data-workspace-ready",
    "true",
  );

  // 1. Verify .workspace scrollbar compensation CSS variable is populated
  const sbVar = await page
    .locator(".workspace")
    .evaluate((el) =>
      el.style.getPropertyValue("--aui-scrollbar-compensation").trim(),
    );
  expect(sbVar).toMatch(/^\d+px$/);

  // 2. Open Chinese light Copilot drawer inside dark host workspace
  await page.locator("#open-copilot-drawer").click();
  const drawer = page.locator("aside.aui-drawer");
  await expect(drawer).toBeVisible();
  await expect(drawer).toHaveAttribute("data-aui-resolved-theme", "light");

  // Verify light computed background on drawer vs dark computed background on body
  const [bodyBg, drawerBg] = await Promise.all([
    page.locator("body").evaluate((el) => getComputedStyle(el).backgroundColor),
    drawer.evaluate((el) => getComputedStyle(el).backgroundColor),
  ]);
  expect(bodyBg).toBe("rgb(15, 17, 21)");
  expect(drawerBg).toBe("rgb(255, 255, 255)");

  // 3. Composer action + real File / blob: image attachment preview & WebSocket ACP roundtrip
  await drawer.locator("button", { hasText: "插入当前评测上下文" }).click();
  const fileInput = drawer.locator('input[type="file"]');
  await fileInput.setInputFiles({
    name: "scale-scan.png",
    mimeType: "image/png",
    buffer: TINY_PNG_BYTES,
  });

  const thumbImg = drawer.locator("img.aui-composer__thumb");
  await expect(thumbImg).toBeVisible();
  const thumbSrc = await thumbImg.getAttribute("src");
  expect(thumbSrc?.startsWith("blob:")).toBe(true);

  const composerInput = drawer.locator(".aui-composer__textarea");
  await composerInput.focus();
  await page.keyboard.type("请汇总风险等级");
  await drawer.getByRole("button", { name: "发送", exact: true }).click();

  await expect(drawer.locator(".aui-msg").last()).toContainText(
    "已接收 1 张图片附件",
  );
  await expect(drawer.locator(".aui-tool")).toHaveCount(1);

  // 4. Permission approval turn over WebSocket ACP
  await composerInput.fill("need-approval");
  await drawer.getByRole("button", { name: "发送", exact: true }).click();
  const permCard = drawer.locator(".aui-interaction");
  await expect(permCard).toBeVisible();
  await expect(permCard).toContainText("读取受试者量表记录");
  await permCard.locator("button", { hasText: "允许本次" }).click();
  await expect(drawer.locator(".aui-msg").last()).toContainText(
    "已获授权并完成量表分析。",
  );

  // 5. Slow streaming turn + Stop (session/cancel) fence recovery
  await composerInput.fill("slow-stream");
  await drawer.getByRole("button", { name: "发送", exact: true }).click();
  const stopBtn = drawer.getByRole("button", { name: "停止生成", exact: true });
  await expect(stopBtn).toBeVisible();
  await stopBtn.click();
  const badge = drawer.locator(".aui-session__topbar .aui-badge");
  await expect(badge).toHaveAttribute("data-status", "idle");
  await expect(badge).toHaveText("Idle");

  await guards.assertZeroViolations();
});

test("restores 1px borders under forced-colors: active, gates focus rings by input modality, and promotes menus to modal bottom sheets on coarse-pointer mobile", async ({
  browser,
}) => {
  // 1. Forced-colors mode restores visible borders on stroke-in-shadow elevated surfaces
  const hcCtx = await browser.newContext({ forcedColors: "active" });
  try {
    const hcPage = await hcCtx.newPage();
    const guards = attachCspAndErrorGuards(hcPage);
    await hcPage.goto("/panel.html");
    await expect(hcPage.locator("body")).toHaveAttribute(
      "data-mcp-ready",
      "panel",
    );
    const shellBorderWidth = await hcPage
      .locator(".aui-composer__shell")
      .evaluate((el) => getComputedStyle(el).borderTopWidth);
    expect(shellBorderWidth).toBe("1px");

    // Keyboard Tab activates keyboard modality attribute
    await hcPage.keyboard.press("Tab");
    await expect(hcPage.locator("html")).toHaveAttribute(
      "data-aui-modality",
      "keyboard",
    );
    const editor = hcPage.locator(".aui-composer__textarea").first();
    await editor.focus();
    await expect(editor).toHaveCSS("outline-style", "none");
    await expect(hcPage.locator(".aui-composer__shell")).toHaveCSS(
      "outline-style",
      "solid",
    );
    await guards.assertZeroViolations();
  } finally {
    await hcCtx.close();
  }

  // 2. Coarse-pointer mobile context promotes menu to modal bottom sheet and restores focus on dismiss
  const mobileCtx = await browser.newContext({
    viewport: { width: 375, height: 667 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const mobilePage = await mobileCtx.newPage();
    const guards = attachCspAndErrorGuards(mobilePage);
    await mobilePage.goto("/workspace.html");
    await expect(mobilePage.locator("body")).toHaveAttribute(
      "data-workspace-ready",
      "true",
    );

    const menuBtn = mobilePage.locator("#btn-peval-menu");
    await menuBtn.tap();
    const menu = mobilePage.getByRole("menu");
    await expect(menu).toBeVisible();
    await expect(menu).toHaveAttribute("data-presentation", "sheet");

    await mobilePage.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    const activeId = await mobilePage.evaluate(
      () => document.activeElement?.id ?? "",
    );
    expect(activeId).toBe("btn-peval-menu");

    await mobilePage.goto("/parity.html");
    const column = mobilePage.locator("#col-vendor");
    await column.getByRole("button", { name: "Session history" }).tap();
    const row = column.locator(".aui-organizer__row");
    const time = row.locator("time");
    const more = row.getByRole("button", {
      name: "Actions for Parity Session",
    });
    await expect(time).toBeVisible();
    const timeBox = (await time.boundingBox())!;
    expect(timeBox.x + timeBox.width).toBeLessThanOrEqual(
      (await more.boundingBox())!.x,
    );
    await more.tap();
    await expect(mobilePage.getByRole("menuitem").first()).toBeVisible();

    await guards.assertZeroViolations();
  } finally {
    await mobileCtx.close();
  }
});
