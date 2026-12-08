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
  await expect(pkgCol.locator(".aui-msg--user")).toHaveText(
    "Check cross-mode parity",
  );
  await expect(vendCol.locator(".aui-msg--user")).toHaveText(
    "Check cross-mode parity",
  );
  await expect(pkgCol.locator(".aui-tool")).toHaveCount(1);
  await expect(vendCol.locator(".aui-tool")).toHaveCount(1);

  // Exercise composer send on both modes
  for (const col of [pkgCol, vendCol]) {
    await col.locator(".aui-composer__textarea").fill("Hello parity");
    await col.locator(".aui-composer__textarea").press("Enter");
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
  await drawer.locator("button", { hasText: "发送" }).click();

  await expect(drawer.locator(".aui-msg").last()).toContainText(
    "已接收 1 张图片附件",
  );
  await expect(drawer.locator(".aui-tool")).toHaveCount(1);

  // 4. Permission approval turn over WebSocket ACP
  await composerInput.fill("need-approval");
  await drawer.locator("button", { hasText: "发送" }).click();
  const permCard = drawer.locator(".aui-interaction");
  await expect(permCard).toBeVisible();
  await expect(permCard).toContainText("读取受试者量表记录");
  await permCard.locator("button", { hasText: "允许本次" }).click();
  await expect(drawer.locator(".aui-msg").last()).toContainText(
    "已获授权并完成量表分析。",
  );

  // 5. Slow streaming turn + Stop (session/cancel) fence recovery
  await composerInput.fill("slow-stream");
  await drawer.locator("button", { hasText: "发送" }).click();
  const stopBtn = drawer.locator("button", { hasText: "停止生成" });
  await expect(stopBtn).toBeVisible();
  await stopBtn.click();
  await expect(drawer.locator(".aui-session__topbar .aui-badge")).toHaveText(
    "idle",
  );

  await guards.assertZeroViolations();
});
