# pretty-aui

[English](README.md) | 简体中文

pretty-aui 为 React 应用和静态站点提供支持 Agent Client Protocol（ACP）的聊天界面。控制器可独立于框架使用。React 项目可以直接使用组件，静态页面则可以通过 Shadow DOM 挂载同一套界面。项目处于预发布阶段，1.0 之前的版本可能包含不兼容变更。

![pretty-aui 聊天界面中的 Agent 任务与回复](https://raw.githubusercontent.com/wowfun/pretty-aui/v0.1.0-rc.1/tests/e2e/visual.spec.ts-snapshots/agent-inline-light-chromium-linux.png)

## 安装

在 React 项目中，用 npm 或 pnpm 安装当前候选版本：

```sh
npm install pretty-aui@rc react react-dom
# or
pnpm add pretty-aui@rc react react-dom
```

静态站点和 Python Web 应用可以[导出独立版浏览器资源](#静态站点)。

npm 包支持 Node.js `^22.22.2`、`^24.15.0` 或 `>=26.0.0`，与 React 入口在服务端使用的内容净化器要求一致。独立版导出后直接在浏览器中运行，无需 Node.js。

## React

```tsx
import { Chat, createWebSocketConnector } from "pretty-aui/react";
import "pretty-aui/styles.css";

export function Assistant() {
  return (
    <Chat
      surface="inline"
      colorScheme="system"
      options={{
        connector: createWebSocketConnector("wss://example.com/acp"),
        session: { cwd: "/workspace/project" },
      }}
    />
  );
}
```

`Chat` 包含标题栏、聊天记录、交互请求和消息输入区。要自行组合组件或定制工具调用的显示方式，请看[组件组合](docs/composition.md)。界面样式、稳定的 data 属性和 CSS 变量见[设计系统](docs/design-system.md)。

根入口 `pretty-aui` 可独立于框架使用。只有 `pretty-aui/react` 需要宿主提供 React 和 React DOM，独立版已自带浏览器运行所需的依赖。

## 静态站点

将 pretty-aui 安装为开发依赖，再把独立版导出到站点的静态资源目录。分发时请连同许可证一起保留。

```sh
npm install -D pretty-aui@rc
npm exec -- pretty-aui vendor assets/pretty-aui

# pnpm
pnpm add -D pretty-aui@rc
pnpm exec pretty-aui vendor assets/pretty-aui
```

在导出命令末尾加上 `--check`，可以只读校验仓库里的副本。命令行为见[独立版导出说明](docs/distribution.md#vendoring-standalone)。

```html
<div id="assistant"></div>

<script type="module">
  import {
    mountChat,
    createWebSocketConnector,
  } from "/assets/pretty-aui/pretty-aui.js";

  const mounted = mountChat(document.querySelector("#assistant"), {
    options: {
      connector: createWebSocketConnector("wss://example.com/acp"),
      session: { cwd: "/workspace/project" },
    },
    surface: "sidebar",
    colorScheme: "system",
  });

  await mounted.ready;
</script>
```

默认使用 ACP v1。传入 `options` 时，挂载实例负责创建和销毁控制器；要复用已有控制器，请改传 `controller`，两者只能选一个。宿主使用严格的 CSP 时，可通过 `styleNonce` 给组件的样式元素设置 nonce。用 `setDraft()` 设置草稿，或用 `focusComposer()` 将焦点移到输入区，无需遍历 Shadow DOM。调用 `mounted.unmount()` 即可卸载组件。如果宿主元素已挂到文档上，将它移除也会触发卸载。

浏览器需要通过已认证的 HTTP 或 WebSocket 网关连接 ACP。生产网关应沿用宿主应用的认证通道。本仓库的 OpenCode 桥接服务用于本地开发，每个进程生成一个短期令牌，注入本机页面，并通过 WebSocket 子协议传递。服务仅接受回环 TCP 连接，校验浏览器 Origin，并限制连接数。令牌不会出现在日志或页面 URL 中。

## 消息输入区

`+` 菜单按类别展示图片、Agent 命令、宿主操作，以及可选的 ContextProvider 添加操作。给 `composerActions` 中的宿主操作设置 `placement: "shortcut"`，即可将它显示在输入框上方。通过 `children` 提供分组选项。选中操作后，返回的文本会追加到草稿，用户仍可编辑。选择命令也会保留已有正文和图片。

会话就绪后，可通过控制器的 `setDraft`、`appendDraft`、`addDraftImages` 和 `sendDraft` 操作草稿。`getSnapshot().draft` 提供文本、图片、修订号、提交准备期间的锁定状态，以及可恢复的提交。独立版的 `setDraft` 也使用这份草稿，React 会异步渲染更新。同一控制器重连或切换会话时会保留草稿，草稿只存在于内存中。详见[输入区操作](docs/composition.md#composer-actions)和[草稿归属与提交](docs/architecture.md#composer-ownership-and-delivery)。

如果网关声明了消息大小上限，可为内置连接器设置 `maxMessageBytes`。收发两个方向和控制器发送前的检查都按解码后 JSON 的 UTF-8 字节数计量，默认上限为 2 MiB。图片保留原始字节；即使整条消息未超限，图片也可能不符合接收条件。服务提供方还可以设置自己的限制。

## 本地开发

仓库通过 `.node-version` 指定开发用的 Node.js 版本（26.3.1 或更新版本），并使用 pnpm 10.34。安装依赖后即可启动 React 示例：

```sh
pnpm install
pnpm dev
```

示例默认使用可重复运行的 ACP 测试数据，无需启动 Agent 服务或提供凭据。你可以在发送消息前编辑选中的上下文，发送后在聊天记录里展开查看。界面会随宿主容器的宽度调整。切换主题时，页面 URL 中的 `thoughtDelay`、`subagentDelay` 和 `usage=extreme` 调试参数会保留。

提交改动前运行：

```sh
pnpm check
pnpm test:e2e
```

`pnpm test:e2e` 使用 Chromium。截图基线只在 Linux 上的 Chromium 中核对。要检查 Firefox 和 WebKit 的兼容性，可运行 `pnpm test:e2e:compat`。这些检查跳过 `visual.spec.ts`，不阻塞发布。

修改 `src/` 后，可运行 `pnpm build` 将分发文件生成到 `dist/`。

要用本机的真实 OpenCode 会话打开示例，先安装 OpenCode CLI，再运行：

```sh
pnpm dev:opencode
```

这会启动 Vite 和本机桥接服务，将随机生成的短期令牌注入开发页面，再用默认浏览器打开它。页面仍可试用相同的上下文和输入区功能，本次会话固定连接 OpenCode。启动过程不会发送提示词，令牌也不会进入浏览器历史或日志。桥接服务只绑定回环地址，仅接受本机连接；要允许其他页面来源，需显式加入 Origin 允许列表。启动的 OpenCode 子进程不会继承桥接令牌。

## 许可证

MIT
