# pretty-aui

[English](./README.md) | [架构契约](./docs/architecture.md) | [第三方声明](./THIRD_PARTY_NOTICES.md)

零框架、原生 DOM 行为运行时与源码复制（Source-Copy）UI 注册表，面向严格 CSP 环境、`O(1)` 流式增量更新与有界内存留存设计。

## 包结构

| 包名                                                    | 职责                                                                                                                                                            | 外部运行时依赖                                           |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| [`@pretty-aui/core`](./packages/core/README.md)         | 无头 DOM 生命周期、顶层关闭栈、视口几何定位、焦点漫游与焦点陷阱、滚动条宽度补偿、原生 `<dialog>`/`popover`/抽屉/标签页/菜单状态与流式贴底滚动                   | `0`                                                      |
| [`@pretty-aui/wikilink`](./packages/wikilink/README.md) | Obsidian 风格双向链接语法解析、白名单悬停预览栈、空间网格加速的 `<canvas>` 关系图谱引擎、标题大纲联动与反向链接分组                                             | `@pretty-aui/core`                                       |
| [`@pretty-aui/session`](./packages/session/README.md)   | 协议无关的流式会话状态机、代理对安全的滑动字符窗口缓冲区、增量 CommonMark/GFM 解析器、工具调用与交互审批模型、输入框附件管理与轮询适配器                        | `@pretty-aui/core`                                       |
| [`@pretty-aui/acp`](./packages/acp/README.md)           | Agent Client Protocol（ACP v1 与 v2）控制器、WebSocket 与 Streamable HTTP 传输层，以及兼容严格 CSP 的 Zod `jitless` 初始化                                      | `@pretty-aui/session`, `@agentclientprotocol/sdk`, `zod` |
| [`pretty-aui`](./packages/cli/README.md)                | 零运行时依赖 CLI（`init`、`add`、`diff`、`vendor`），提供标准 DOM 组件配方、`@layer aui.*` 级联样式、`// @ts-check` JSDoc `.js` 源码与免打包浏览器原生 ESM 产物 | `0`                                                      |

## 快速上手

### TypeScript + 打包器宿主

```bash
pnpm add @pretty-aui/core @pretty-aui/session @pretty-aui/acp
pnpm add -D pretty-aui

pnpm exec pretty-aui init --lang ts --import-mode package
pnpm exec pretty-aui add dialog drawer session-panel
```

### 免打包 / 静态站点 / 严格 CSP 宿主

```bash
npx pretty-aui vendor public/assets/vendor --packages core,wikilink
npx pretty-aui init --lang js --import-mode vendor \
  --vendor-dir public/assets/vendor \
  --ui-dir public/assets/ui \
  --css-dir public/assets/styles
npx pretty-aui add color-scheme-bootstrap hover-preview relationship-graph
```

在升级时安全比对本地定制与上游更新：

```bash
npx pretty-aui diff --check
```

## 工作台与验证

四套宿主验证工作台（`/subpath/notes.html`、`/card.html`、`/panel.html`、`/workspace.html`）详见 [Host Workbenches](./examples/workbench/README.md)。

```bash
pnpm dev          # 启动本地 HTTP + WebSocket 工作台服务
pnpm check        # 格式、类型、单测/复杂度门禁、文档链接与五包发布产物校验
pnpm test:e2e     # Chromium 端到端与严格 CSP 浏览器验证
```

## 许可证

[MIT](./LICENSE)
