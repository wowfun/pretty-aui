import { measureScrollbarCompensation } from "/assets/peval/vendor/core/scrollbar.js";
import {
  createAcpController,
  createWebSocketConnector,
} from "/assets/peval/vendor/acp.js";
import { mountChoiceGrid } from "/assets/peval/ui/choice-grid.js";
import { createDialog } from "/assets/peval/ui/dialog.js";
import { createDrawer } from "/assets/peval/ui/drawer.js";
import { createMenu } from "/assets/peval/ui/menu.js";
import { mountSessionPanel } from "/assets/peval/ui/session-panel.js";
import { createTabs } from "/assets/peval/ui/tabs.js";

const ZH_CN_LABELS = {
  close: "关闭",
  newSession: "新建会话",
  resetSession: "重置会话",
  reconnect: "重新连接",
  send: "发送",
  stop: "停止生成",
  attachImage: "添加图片",
  removeAttachment: "移除附件",
  placeholder: "输入临床评估分析指令…",
  copy: "复制",
  copied: "已复制",
  approve: "允许",
  deny: "拒绝",
  cancel: "取消",
  submit: "提交",
  historyOmitted: "已省略较早的 {count} 条记录",
};

const workspaceEl = document.querySelector(".workspace");
if (workspaceEl instanceof HTMLElement) {
  measureScrollbarCompensation({
    scrollContainer: workspaceEl,
    target: workspaceEl,
    property: "--aui-scrollbar-compensation",
  });
}

// 1. Host workspace Tabs (with until-found hidden panels)
const tabsHost = document.getElementById("peval-tabs");
if (tabsHost instanceof HTMLElement) {
  createTabs({
    container: tabsHost,
    ariaLabel: "评测工作台分区",
    items: [
      {
        value: "scale",
        label: "量表作答",
        content: "PHQ-9 临床抑郁筛查总分：14 分（中度风险）。",
      },
      {
        value: "notes",
        label: "访谈纪要",
        content: "受试者近两周入睡困难，日间注意力下降。",
      },
    ],
  });
}

// 2. Host workspace ranked Choice Grid
const choiceHost = document.getElementById("peval-choice-grid");
if (choiceHost instanceof HTMLElement) {
  mountChoiceGrid({
    container: choiceHost,
    ariaLabel: "重点复核维度",
    mode: "ranked",
    maxSelections: 2,
    options: [
      { id: "sleep", label: "睡眠障碍" },
      { id: "mood", label: "情绪低落" },
      { id: "energy", label: "精力减退" },
    ],
  });
}

// 3. Host workspace Action Menu & Help Dialog
const menuTrigger = document.getElementById("btn-peval-menu");
const menuOut = document.getElementById("peval-menu-status");
if (menuTrigger instanceof HTMLElement) {
  createMenu({
    trigger: menuTrigger,
    items: [
      { id: "export-json", label: "导出结构化报告" },
      { kind: "separator" },
      { id: "flag-review", label: "标记人工复核", checked: true },
    ],
    onAction(id) {
      if (menuOut) menuOut.textContent = `menu:${id}`;
    },
  });
}

const helpTrigger = document.getElementById("btn-peval-dialog");
const helpDialog = createDialog({
  title: "评测安全与隐私说明",
  ...(helpTrigger instanceof HTMLElement ? { triggers: [helpTrigger] } : {}),
  labels: { close: "关闭" },
});
const helpText = document.createElement("p");
helpText.textContent = "全部资源均遵循 12 条严格 CSP 指令，零内联脚本与样式。";
helpDialog.body.appendChild(helpText);

// 4. Chinese Light Copilot Drawer over Dark OS Workspace + Real WebSocket ACP
const drawerTrigger = document.getElementById("open-copilot-drawer");
const copilotDrawer = createDrawer({
  title: "临床评测助手",
  theme: "light",
  labels: { close: "关闭" },
  ...(drawerTrigger instanceof HTMLElement
    ? { triggers: [drawerTrigger] }
    : {}),
});

const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
const wsUrl = `${wsProto}//${window.location.host}/acp/ws`;

const controller = createAcpController({
  connector: createWebSocketConnector(wsUrl),
  protocol: "auto",
  defaultSession: { cwd: "/psycheval/case-2026" },
});

const panel = mountSessionPanel({
  container: copilotDrawer.body,
  store: controller.store,
  theme: "light",
  allowImages: true,
  labels: ZH_CN_LABELS,
  composerActions: [
    {
      id: "insert-eval-ctx",
      label: "插入当前评测上下文",
      async run() {
        return "[受试者 PHQ-9=14，睡眠与注意力条目异常] ";
      },
    },
  ],
  onSend(sessionKey) {
    controller.send(sessionKey);
  },
  onInterrupt(sessionKey) {
    void controller.interrupt(sessionKey);
  },
  onNewSession() {
    void controller.newSession();
  },
  onResetSession(sessionKey) {
    void controller.resetSession(sessionKey);
  },
  onReconnect() {
    void controller.reconnect();
  },
  onSetConfigOption(sessionKey, configId, value) {
    void controller.setConfigOption(sessionKey, configId, value);
  },
});

(async () => {
  await controller.connect();
  await controller.newSession();
  panel.flushNow();
  document.body.dataset["workspaceReady"] = "true";
})().catch((err) => {
  document.body.dataset["workspaceError"] =
    err instanceof Error ? err.message : String(err);
});
