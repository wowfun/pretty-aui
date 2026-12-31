# pretty-aui

[English](./README.md) | [设计系统](./DESIGN.md) | [架构契约](./docs/architecture.md) | [第三方声明](./THIRD_PARTY_NOTICES.md)

语言与平台无关的语义设计系统、零依赖无头行为/投影引擎，以及按需注册的原生源码复制（Source-Copy）UI 注册表，面向严格 CSP 环境、流式增量更新与有界内存留存设计。

## 包结构

| 包名                                                    | 职责                                                                                                                                                                                            | 外部运行时依赖                                           |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| [`@pretty-aui/design`](./packages/design/README.md)     | 可移植 W3C DTCG `2025.10`（`light` / `dark` / `resolver`）与规范化语义 Token（`tokenContractVersion: "1.0.0"`）、严格 `DESIGN.md` 编译器及 WCAG 2.2 对比度护栏校验器                            | `0`                                                      |
| [`@pretty-aui/core`](./packages/core/README.md)         | 无头 DOM 生命周期、顶层关闭栈、视口几何定位、输入模态与 Portal 主题继承（`syncPortalTheme`）、焦点漫游与陷阱、原生 `<dialog>`/浮层状态及锚点保持流式滚动                                        | `0`                                                      |
| [`@pretty-aui/wikilink`](./packages/wikilink/README.md) | Obsidian 风格双向链接语法解析、白名单悬停预览栈、空间网格加速的 `<canvas>` 关系图谱引擎、标题大纲联动与反向链接分组                                                                             | `@pretty-aui/core`                                       |
| [`@pretty-aui/session`](./packages/session/README.md)   | 协议无关的流式会话存储、统一调用树留存控制、结构化 Turn 与 ProcessGroup 投影、单遍 ANSI 终端回放、增量 CommonMark/GFM/数学公式分词器、单一归属交互结算、输入框预检与轨迹台账投影                | `@pretty-aui/core`                                       |
| [`@pretty-aui/acp`](./packages/acp/README.md)           | Agent Client Protocol（ACP v1 与 v2）控制器、实时与回放遥测溯源、WebSocket 与 Streamable HTTP 传输层，以及兼容严格 CSP 的 Zod `jitless` 初始化                                                  | `@pretty-aui/session`, `@agentclientprotocol/sdk`, `zod` |
| [`@pretty-aui/cli`](./packages/cli/README.md)           | 零运行时依赖多 Target CLI（`init`、`add`、`diff`、`sync`、`check`、`vendor`），提供 `web-dom` 标准组件配方、`@layer aui.*` 级联样式、`// @ts-check` JSDoc `.js` 源码与免打包浏览器原生 ESM 产物 | `0`                                                      |

## 快速上手

> 预发布构建发布在 `@pretty-aui/*` 作用域的 `next` 渠道下（`@pretty-aui/core@next`、`@pretty-aui/cli@next`）。

### TypeScript + 打包器宿主（`target: "web-dom"`）

```bash
pnpm add @pretty-aui/core@next @pretty-aui/session@next @pretty-aui/acp@next
pnpm add -D @pretty-aui/cli@next

pnpm exec pretty-aui init --target web-dom --lang ts --import-mode package
pnpm exec pretty-aui add dialog drawer session-panel
```

### 跨语言 / 跨平台可移植语义 Token

```bash
pnpm add @pretty-aui/design@next
# Rust、Python、Ruby 或 Android 构建可直接消费 @pretty-aui/design/tokens.light.dtcg.json、
# tokens.dark.dtcg.json、tokens.resolver.json 或 normalized-tokens.json。
```

### 免打包 / 静态站点 / 严格 CSP 宿主

```bash
npx @pretty-aui/cli@next vendor public/assets/vendor --packages core,wikilink
npx @pretty-aui/cli@next init --target web-dom --lang js --import-mode vendor \
  --vendor-dir public/assets/vendor \
  --ui-dir public/assets/ui \
  --css-dir public/assets/styles
npx @pretty-aui/cli@next add color-scheme-bootstrap hover-preview relationship-graph
```

基于 `pretty-aui.json` 校验受管配方、样式与 vendor 闭包无漂移：

```bash
npx @pretty-aui/cli@next check
```

## 工作台与验证

宿主验证工作台（`/subpath/notes.html`、`/card.html`、`/panel.html`、`/workspace.html`、`/parity.html`）详见 [Host Workbenches](./examples/workbench/README.md)。

```bash
pnpm dev            # 启动本地 HTTP + WebSocket 工作台服务
pnpm check:design   # 只读校验 DESIGN.md、对比度护栏、产物新鲜度与组件 CSS 卫生规则
pnpm check          # 格式、设计门禁、文档链接、构建、类型、单测与六包发布产物校验
pnpm test:e2e       # 本地按需 Chromium 端到端、输入模态、强制高对比度与严格 CSP 浏览器验证
```

## 许可证

[MIT](./LICENSE)
