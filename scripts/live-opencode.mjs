import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { Readable, Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { createAcpController } from "../packages/acp/dist/index.js";

const acpRequire = createRequire(
  new URL("../packages/acp/package.json", import.meta.url),
);
const acpPackageVersion = acpRequire("./package.json").version;
const { ndJsonStream } = await import(
  pathToFileURL(acpRequire.resolve("@agentclientprotocol/sdk")).href
);

const cwd = process.env.PRETTY_AUI_LIVE_CWD ?? process.cwd();
const executable = process.env.PRETTY_AUI_OPENCODE ?? "opencode";
const requestedModel = process.env.PRETTY_AUI_LIVE_MODEL;
const inspectOnly = process.env.PRETTY_AUI_LIVE_INSPECT === "1";
const marker = "PRETTY_AUI_LIVE_OK";
let child;
let controller;
let stderr = "";
const events = [];

try {
  controller = createAcpController({
    protocol: 1,
    defaultSession: { cwd },
    clientInfo: { name: "pretty-aui-live-check", version: acpPackageVersion },
    connector: {
      open({ signal }) {
        child = spawn(executable, ["acp"], {
          cwd,
          stdio: ["pipe", "pipe", "pipe"],
        });
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (chunk) => {
          stderr = (stderr + chunk).slice(-8_000);
        });
        signal.addEventListener("abort", () => child?.kill("SIGTERM"), {
          once: true,
        });
        return ndJsonStream(
          Writable.toWeb(child.stdin),
          Readable.toWeb(child.stdout),
        );
      },
    },
  });
  controller.store.onLifecycle((e) => events.push(e));

  await withTimeout(
    controller.connect(),
    30_000,
    "OpenCode ACP initialization",
  );
  const sk = await withTimeout(
    controller.newSession({ cwd }),
    30_000,
    "OpenCode ACP session creation",
  );
  const ready = controller.store.getSessionSnapshot(sk);
  if (!ready || ready.phase !== "idle" || controller.protocolVersion !== 1) {
    throw new Error(
      `OpenCode ACP did not create a ready v1 session: ${JSON.stringify(ready)}`,
    );
  }

  if (inspectOnly) {
    console.log(
      JSON.stringify(
        {
          agent: controller.store.getSnapshot().agentName,
          protocol: controller.protocolVersion,
          sessionId: ready.remoteSessionId,
          configOptions: ready.configOptions,
        },
        null,
        2,
      ),
    );
    process.exitCode = 0;
  } else {
    if (requestedModel) {
      const modelOption = ready.configOptions.find(
        (option) => option.id === "model",
      );
      if (!modelOption) {
        throw new Error("OpenCode ACP did not expose a model config option");
      }
      await controller.setConfigOption(sk, modelOption.id, requestedModel);
    }

    const turn = controller.send(sk, [
      {
        type: "text",
        text: `Reply with exactly ${marker} and nothing else. Do not use tools.`,
      },
    ]);
    const settled = await withTimeout(
      turn.settled,
      180_000,
      "OpenCode ACP prompt",
    );
    const snap = controller.store.getSessionSnapshot(sk);
    const response = (snap?.items ?? [])
      .filter((item) => item.kind === "message" && item.role === "assistant")
      .map((item) => item.text)
      .join("");
    if (!response.includes(marker)) {
      throw new Error(
        `OpenCode ACP response did not contain ${marker}: ${JSON.stringify(
          {
            response: response.slice(0, 500),
            stopReason: settled.stopReason,
            snapshot: snap,
            events: events.slice(-30),
          },
          null,
          2,
        )}`,
      );
    }
    console.log(
      JSON.stringify(
        {
          agent: controller.store.getSnapshot().agentName,
          protocol: controller.protocolVersion,
          sessionId: ready.remoteSessionId,
          stopReason: settled.stopReason,
          response,
        },
        null,
        2,
      ),
    );
  }
} catch (error) {
  if (stderr.trim()) console.error(stderr.trim());
  throw error;
} finally {
  child?.kill("SIGTERM");
  await controller?.destroy().catch(() => undefined);
}

function withTimeout(promise, milliseconds, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${label} timed out after ${milliseconds}ms`)),
        milliseconds,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}
