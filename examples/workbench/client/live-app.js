import {
  createAcpController,
  createWebSocketConnector,
} from "/assets/peval/vendor/acp.js";
import { mountSessionPanel } from "/assets/peval/ui/session-panel.js";

const cfgEl = document.getElementById("pretty-aui-live-config");
const liveHost = document.getElementById("live-opencode-host");

if (cfgEl?.textContent && liveHost instanceof HTMLElement) {
  const cfg = JSON.parse(cfgEl.textContent);
  liveHost.hidden = false;
  const controller = createAcpController({
    connector: createWebSocketConnector(cfg.url, { protocols: cfg.protocols }),
    protocol: "auto",
    defaultSession: { cwd: cfg.cwd },
  });
  mountSessionPanel({
    container: liveHost,
    store: controller.store,
    allowImages: true,
    onSend: (sk) => {
      controller.send(sk);
    },
    onInterrupt: (sk) => {
      void controller.interrupt(sk);
    },
    onNewSession: () => {
      void controller.newSession();
    },
    onResetSession: (sk) => {
      void controller.resetSession(sk);
    },
    onReconnect: () => {
      void controller.reconnect();
    },
    onSetConfigOption: (sk, id, val) => {
      void controller.setConfigOption(sk, id, val);
    },
  });
  void controller.connect().then(() => controller.newSession());
}
