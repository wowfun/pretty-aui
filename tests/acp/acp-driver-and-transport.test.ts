import { describe, expect, it, vi } from "vitest";
import {
  ZOD_JITLESS_INITIALIZED,
  createAcpController,
  createWebSocketConnector,
  type AcpConnector,
  type AcpWireStream,
  type WebSocketLike,
} from "@pretty-aui/acp";
import { createStreamableHttpConnector } from "@pretty-aui/acp/http";
import type { LifecycleEvent } from "@pretty-aui/session";

interface MockRpcPeer {
  readonly connector: AcpConnector;
  readonly attempts: { protocol: 1 | 2; attempt: number }[];
  sendToClient(msg: unknown): void;
  onRequest(
    handler: (
      method: string,
      params: Record<string, unknown>,
      id: unknown,
      attempt: number,
    ) => unknown | Promise<unknown>,
  ): void;
  onNotification(
    handler: (
      method: string,
      params: Record<string, unknown>,
      attempt: number,
    ) => void,
  ): void;
}

function createMockAcpPeer(maxMessageBytes = 2_097_152): MockRpcPeer {
  const attempts: { protocol: 1 | 2; attempt: number }[] = [];
  let activeClientController: ReadableStreamDefaultController<unknown> | null =
    null;
  let reqHandler:
    | ((
        method: string,
        params: Record<string, unknown>,
        id: unknown,
        attempt: number,
      ) => unknown | Promise<unknown>)
    | null = null;
  let notifHandler:
    | ((
        method: string,
        params: Record<string, unknown>,
        attempt: number,
      ) => void)
    | null = null;

  const connector: AcpConnector = {
    maxMessageBytes,
    open(ctx): AcpWireStream {
      attempts.push({ protocol: ctx.protocol, attempt: ctx.attempt });
      let localCtrl: ReadableStreamDefaultController<unknown> | null = null;
      const readable = new ReadableStream<unknown>({
        start(c) {
          localCtrl = c;
          activeClientController = c;
        },
      });
      const writable = new WritableStream<unknown>({
        write(raw) {
          const msg = raw as Record<string, unknown>;
          const method = String(msg["method"] ?? "");
          const params =
            (msg["params"] as Record<string, unknown> | undefined) ?? {};
          if ("id" in msg && msg["id"] !== undefined && method.length > 0) {
            const id = msg["id"];
            void (async () => {
              try {
                const result = await reqHandler?.(
                  method,
                  params,
                  id,
                  ctx.attempt,
                );
                localCtrl?.enqueue({ jsonrpc: "2.0", id, result });
              } catch (err) {
                const rpcErr = err as { code?: number; message?: string };
                localCtrl?.enqueue({
                  jsonrpc: "2.0",
                  id,
                  error: {
                    code: rpcErr.code ?? -32603,
                    message: rpcErr.message ?? "RPC error",
                  },
                });
              }
            })();
          } else if (method.length > 0) {
            notifHandler?.(method, params, ctx.attempt);
          }
        },
      });
      return { readable, writable };
    },
  };

  return {
    connector,
    attempts,
    sendToClient(msg: unknown) {
      activeClientController?.enqueue(msg);
    },
    onRequest(h) {
      reqHandler = h;
    },
    onNotification(h) {
      notifHandler = h;
    },
  };
}

it("projects structured execute and read results without rendering raw input JSON", async () => {
  const peer = createMockAcpPeer();
  peer.onRequest((method) =>
    method === "initialize"
      ? { protocolVersion: 1, agentCapabilities: {} }
      : { sessionId: "s" },
  );
  const ctrl = createAcpController({
    connector: peer.connector,
    protocol: 1,
    defaultSession: { cwd: "/fixture" },
  });
  try {
    await ctrl.connect();
    const key = await ctrl.newSession();
    for (const update of [
      {
        toolCallId: "search",
        kind: "search",
        title: "Search",
        rawInput: { regex: "TODO", glob: "*.ts" },
      },
      {
        toolCallId: "terminal",
        kind: "execute",
        title: "Print",
        rawInput: { command: "print", cwd: "/fixture" },
      },
      {
        toolCallId: "read",
        kind: "read",
        title: "Read",
        rawInput: { filePath: "note.txt" },
        rawOutput: {
          metadata: { display: { type: "file", text: "1: one\n2: two" } },
        },
      },
      {
        toolCallId: "read-unnumbered",
        kind: "read",
        title: "Read scores",
        rawInput: { filePath: "scores.txt" },
        rawOutput: {
          metadata: {
            display: { type: "file", text: "12: 30\nplain line" },
          },
        },
      },
      {
        toolCallId: "read-offset-limit",
        kind: "read",
        title: "Read slice",
        rawInput: { filePath: "slice.ts", offset: 100, limit: 10 },
      },
      {
        toolCallId: "read-zero-limit",
        kind: "read",
        title: "Read from offset",
        rawInput: { filePath: "tail.ts", offset: 100, limit: 0 },
      },
      {
        toolCallId: "read-backward-end",
        kind: "read",
        title: "Read malformed range",
        rawInput: { filePath: "bad.ts", startLine: 100, endLine: 10 },
      },
    ])
      peer.sendToClient({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "s",
          update: {
            sessionUpdate: "tool_call",
            status: "completed",
            ...update,
          },
        },
      });
    await vi.waitFor(() =>
      expect(ctrl.store.getSessionSnapshot(key)?.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            toolCallId: "search",
            presentation: { kind: "generic" },
            inputText: '{"regex":"TODO","glob":"*.ts"}',
            copyText: '{"regex":"TODO","glob":"*.ts"}',
          }),
          expect.objectContaining({
            presentation: {
              kind: "terminal",
              command: "print",
              cwd: "/fixture",
            },
            supplementary: [],
          }),
          expect.objectContaining({
            presentation: { kind: "read", path: "note.txt" },
            copyText: "one\ntwo",
          }),
          expect.objectContaining({
            presentation: { kind: "read", path: "scores.txt" },
            copyText: "12: 30\nplain line",
          }),
          expect.objectContaining({
            toolCallId: "read-offset-limit",
            presentation: {
              kind: "read",
              path: "slice.ts",
              startLine: 100,
              endLine: 109,
            },
          }),
          expect.objectContaining({
            toolCallId: "read-zero-limit",
            presentation: {
              kind: "read",
              path: "tail.ts",
              startLine: 100,
            },
          }),
          expect.objectContaining({
            toolCallId: "read-backward-end",
            presentation: {
              kind: "read",
              path: "bad.ts",
              startLine: 100,
            },
          }),
        ]),
      ),
    );
    const tools = ctrl.store
      .getSessionSnapshot(key)!
      .items.filter((item) => item.kind === "tool");
    expect(
      tools
        .filter((item) => item.inputText !== undefined)
        .map((item) => item.toolCallId),
    ).toEqual(["search"]);
  } finally {
    await ctrl.destroy();
  }
});

describe("@pretty-aui/acp CSP jitless init, O(1) WebSocket frame admission & HTTP redirects", () => {
  it("initializes globalThis.__zod_globalConfig.jitless = true prior to SDK evaluation", () => {
    expect(ZOD_JITLESS_INITIALIZED).toBe(true);
    expect(
      (globalThis as { __zod_globalConfig?: { jitless?: boolean } })
        .__zod_globalConfig?.jitless,
    ).toBe(true);
  });

  it("rejects binary frames, oversized inbound text frames BEFORE JSON.parse, and oversized outbound frames before ws.send", async () => {
    const createFakeSocketHarness = () => {
      const listeners = new Map<string, ((ev: unknown) => void)[]>();
      const sentFrames: string[] = [];

      class FakeWS implements WebSocketLike {
        readyState = 1;
        constructor(_url: string, _protocols?: string | string[]) {}
        send(data: string) {
          sentFrames.push(data);
        }
        close() {
          this.readyState = 3;
        }
        addEventListener(type: string, fn: (ev: unknown) => void) {
          const list = listeners.get(type) ?? [];
          list.push(fn);
          listeners.set(type, list);
        }
        removeEventListener(type: string, fn: (ev: unknown) => void) {
          const list = listeners.get(type) ?? [];
          listeners.set(
            type,
            list.filter((x) => x !== fn),
          );
        }
      }

      return { listeners, sentFrames, FakeWS };
    };

    // 1. Outbound single JSON.stringify + O(1) length admission + inbound binary rejection
    const h1 = createFakeSocketHarness();
    const wsConn1 = createWebSocketConnector("ws://127.0.0.1:9000/acp", {
      maxMessageBytes: 256,
      WebSocket: h1.FakeWS,
    });
    const stream1 = await wsConn1.open({
      protocol: 2,
      attempt: 1,
      signal: new AbortController().signal,
    });

    const writer1 = stream1.writable.getWriter();
    await writer1.write({ jsonrpc: "2.0", id: 1, method: "ping" });
    expect(h1.sentFrames).toEqual(['{"jsonrpc":"2.0","id":1,"method":"ping"}']);

    await expect(
      writer1.write({
        jsonrpc: "2.0",
        id: 2,
        method: "ping",
        params: { text: "x".repeat(300) },
      }),
    ).rejects.toMatchObject({ code: "PROTOCOL_VIOLATION" });
    // Oversized frame was never handed to ws.send!
    expect(h1.sentFrames).toHaveLength(1);

    // Binary frame rejected immediately on fresh stream
    const h2 = createFakeSocketHarness();
    const stream2 = await createWebSocketConnector("ws://127.0.0.1:9000/acp", {
      maxMessageBytes: 256,
      WebSocket: h2.FakeWS,
    }).open({
      protocol: 2,
      attempt: 1,
      signal: new AbortController().signal,
    });
    for (const fn of h2.listeners.get("message") ?? []) {
      fn({ data: new Uint8Array([1, 2, 3]) });
    }
    await expect(stream2.readable.getReader().read()).rejects.toMatchObject({
      code: "PROTOCOL_VIOLATION",
    });

    // 2. Oversized raw text frame rejected in O(1) BEFORE JSON.parse is invoked
    const h3 = createFakeSocketHarness();
    const stream3 = await createWebSocketConnector("ws://127.0.0.1:9000/acp", {
      maxMessageBytes: 256,
      WebSocket: h3.FakeWS,
    }).open({
      protocol: 2,
      attempt: 1,
      signal: new AbortController().signal,
    });
    const parseSpy = vi.spyOn(JSON, "parse");
    try {
      for (const fn of h3.listeners.get("message") ?? []) {
        fn({ data: "{" + "x".repeat(300) });
      }
      expect(parseSpy).not.toHaveBeenCalled();
      await expect(stream3.readable.getReader().read()).rejects.toMatchObject({
        code: "PROTOCOL_VIOLATION",
      });
    } finally {
      parseSpy.mockRestore();
    }
  });

  it("guards Streamable HTTP redirects to same-origin and rejects cross-origin or opaque redirects", async () => {
    const fetchCrossOrigin = vi.fn(async () => {
      return new Response(null, {
        status: 302,
        headers: { location: "https://evil.example/acp" },
      });
    });

    const httpConn = createStreamableHttpConnector("https://api.example/acp", {
      fetch: fetchCrossOrigin as unknown as typeof fetch,
    });
    const ac = new AbortController();
    const stream = await httpConn.open({
      protocol: 2,
      attempt: 1,
      signal: ac.signal,
    });
    const writer = stream.writable.getWriter();
    await expect(
      writer.write({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    ).rejects.toThrow(/origin boundary/);
  });
});

describe("@pretty-aui/acp protocol negotiation, duplicate-idle fence, resetSession & interaction caps", () => {
  it("falls back cleanly from ACP v2 probe to fresh v1 transport without emitting disconnect errors and applies fresh-only session preferences", async () => {
    const peer = createMockAcpPeer();
    const setModeCalls: { sessionId: string; modeId: string }[] = [];

    peer.onRequest((method, params, _id, attempt) => {
      if (method === "initialize") {
        // Both attempt 1 (v2 probe) and attempt 2 (v1) return protocolVersion: 1!
        return {
          protocolVersion: 1,
          agentInfo: { name: "v1-agent", version: "1.0.0" },
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: false },
          },
          authMethods: [],
        };
      }
      if (method === "session/new") {
        expect(attempt).toBe(2);
        return {
          sessionId: "remote-1",
          modes: {
            currentModeId: "ask",
            availableModes: [
              { id: "ask", name: "Ask" },
              { id: "code", name: "Code" },
            ],
          },
        };
      }
      if (method === "session/load") {
        return {
          sessionId: String(params["sessionId"]),
          modes: {
            currentModeId: "architect",
            availableModes: [
              { id: "architect", name: "Architect" },
              { id: "code", name: "Code" },
            ],
          },
        };
      }
      if (method === "session/set_mode") {
        setModeCalls.push({
          sessionId: String(params["sessionId"]),
          modeId: String(params["modeId"]),
        });
        return {};
      }
      throw new Error(`Unexpected method ${method}`);
    });

    const lifecycle: LifecycleEvent[] = [];
    const controller = createAcpController({
      connector: peer.connector,
      protocol: "auto",
      defaultSession: { cwd: "/workspace" },
      newSessionMode: "code",
    });
    controller.store.onLifecycle((e) => lifecycle.push(e));

    await controller.connect();
    expect(controller.protocolVersion).toBe(1);
    expect(peer.attempts).toEqual([
      { protocol: 2, attempt: 1 },
      { protocol: 1, attempt: 2 },
    ]);
    // Zero disconnect errors emitted from the closed v2 probe!
    expect(lifecycle.filter((e) => e.type === "error")).toHaveLength(0);

    // `newSession` applies `newSessionMode: "code"`
    const skNew = await controller.newSession();
    expect(setModeCalls).toEqual([{ sessionId: "remote-1", modeId: "code" }]);
    expect(
      controller.store.getSessionSnapshot(skNew)?.configOptions[0]
        ?.currentValue,
    ).toBe("code");

    // `openSession` MUST NOT overwrite Agent's existing `"architect"` mode!
    const skOpened = await controller.openSession("remote-existing");
    expect(setModeCalls).toHaveLength(1);
    expect(
      controller.store.getSessionSnapshot(skOpened)?.configOptions[0]
        ?.currentValue,
    ).toBe("architect");

    await controller.destroy();
  });

  it("protects replacement turns from duplicate queued `idle` updates and recovers wedged `cancelling` sessions via resetSession without disturbing background turns", async () => {
    vi.useFakeTimers();
    try {
      const peer = createMockAcpPeer();
      let promptCount = 0;
      const pendingPromptResolvers: (() => void)[] = [];
      let resolveCloseWedged: (() => void) | null = null;

      peer.onRequest((method, params) => {
        if (method === "initialize") {
          return {
            protocolVersion: 2,
            info: { name: "v2-agent", version: "2.0.0" },
            capabilities: { session: { prompt: { image: {} } } },
          };
        }
        if (method === "session/new") {
          promptCount += 1;
          return {
            sessionId: `v2-sess-${promptCount}`,
            configOptions: [],
          };
        }
        if (method === "session/prompt") {
          return new Promise<Record<string, unknown>>((res) => {
            pendingPromptResolvers.push(() => res({}));
          });
        }
        if (method === "session/close") {
          if (params["sessionId"] === "v2-sess-3") {
            // Keep close unconfirmed initially to test SESSION_WEDGED tombstone!
            return new Promise<Record<string, unknown>>((res) => {
              resolveCloseWedged = () => res({});
            });
          }
          return {};
        }
        return {};
      });

      const diagnostics: string[] = [];
      const controller = createAcpController({
        connector: peer.connector,
        protocol: 2,
        defaultSession: { cwd: "/workspace" },
        cancelAckTimeoutMs: 500,
      });
      controller.store.onLifecycle((e) => {
        if (e.type === "diagnostic") diagnostics.push(e.code);
      });

      await controller.connect();
      const sk1 = await controller.newSession(); // v2-sess-1
      const skBg = await controller.newSession({ cwd: "/workspace" }, false); // v2-sess-2

      // Start background turn on skBg
      const bgTurn = controller.send(skBg, [
        { type: "text", text: "Background work" },
      ]);
      await bgTurn.dispatched;
      pendingPromptResolvers.shift()!(); // Acknowledge bgTurn RPC

      // Start Turn 1 on sk1 and acknowledge RPC
      const turn1 = controller.send(sk1, [{ type: "text", text: "Turn 1" }]);
      await turn1.dispatched;
      pendingPromptResolvers.shift()!();

      // Interrupt Turn 1 -> enters `cancelling` fence!
      await controller.interrupt(sk1);
      expect((await turn1.settled).status).toBe("cancelled");
      expect(controller.store.getSessionSnapshot(sk1)?.phase).toBe(
        "cancelling",
      );

      // Sending while `cancelling` is blocked
      await expect(
        controller.send(sk1, [{ type: "text", text: "Blocked" }]).settled,
      ).rejects.toMatchObject({ code: "SESSION_CANCELLING" });

      // Agent sends first `idle` acknowledging Turn 1 cancel -> session returns to `idle`
      peer.sendToClient({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "v2-sess-1",
          update: { sessionUpdate: "state_update", state: "idle" },
        },
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(controller.store.getSessionSnapshot(sk1)?.phase).toBe("idle");

      // Extra `idle` on already-idle session is ignored and diagnosed!
      peer.sendToClient({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "v2-sess-1",
          update: { sessionUpdate: "state_update", state: "idle" },
        },
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(diagnostics).toContain("UNCORRELATED_IDLE_IGNORED");

      // User starts Replacement Turn 2 on sk1!
      // BEFORE Turn 2's `session/prompt` RPC resolves, a queued duplicate `idle` from Turn 1 arrives!
      diagnostics.length = 0;
      const turn2 = controller.send(sk1, [
        { type: "text", text: "Replacement Turn 2" },
      ]);
      await turn2.dispatched;

      peer.sendToClient({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "v2-sess-1",
          update: { sessionUpdate: "state_update", state: "idle" },
        },
      });
      await vi.advanceTimersByTimeAsync(0);

      // Turn 2 MUST still be running (NOT closed by the duplicate `idle`!)
      expect(diagnostics).toContain("UNCORRELATED_IDLE_IGNORED");
      expect(controller.store.getSessionSnapshot(sk1)?.phase).toBe("running");

      // Now Agent acknowledges Turn 2's `session/prompt`, streams Turn 2 text, and sends Turn 2's own `idle`!
      pendingPromptResolvers.shift()!();
      await vi.advanceTimersByTimeAsync(0);
      peer.sendToClient({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "v2-sess-1",
          update: {
            sessionUpdate: "agent_message_chunk",
            messageId: "msg-t2",
            content: { type: "text", text: "Turn 2 reply" },
          },
        },
      });
      peer.sendToClient({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "v2-sess-1",
          update: { sessionUpdate: "state_update", state: "idle" },
        },
      });
      expect((await turn2.settled).status).toBe("completed");

      // Now test a wedged `cancelling` session (`v2-sess-3`) + `CANCEL_ACK_TIMEOUT` + `resetSession`!
      const skWedged = await controller.newSession(); // v2-sess-3
      const wedgedTurn = controller.send(skWedged, [
        { type: "text", text: "Will wedge" },
      ]);
      await wedgedTurn.dispatched;
      pendingPromptResolvers.shift()!();
      await controller.interrupt(skWedged);

      // `reconnect()` is blocked because `skBg` still has an active turn!
      await expect(controller.reconnect()).rejects.toMatchObject({
        code: "RECONNECT_BLOCKED",
      });

      // Advance past cancelAckTimeoutMs -> CANCEL_ACK_TIMEOUT diagnostic fires!
      vi.advanceTimersByTime(600);
      expect(diagnostics).toContain("CANCEL_ACK_TIMEOUT");

      // `resetSession(skWedged)` recovers cleanly WITHOUT reconnect and WITHOUT disturbing `skBg`!
      const skRecovered = await controller.resetSession(skWedged); // creates v2-sess-4
      expect(skRecovered).not.toBe(skWedged);
      expect(controller.store.getSessionSnapshot(skWedged)).toBeNull();
      expect(controller.store.getSessionSnapshot(skRecovered)?.phase).toBe(
        "idle",
      );
      expect(controller.store.getSessionSnapshot(skBg)?.phase).toBe("running");

      // Re-opening `v2-sess-3` before `session/close` confirms rejects with SESSION_WEDGED!
      await expect(controller.openSession("v2-sess-3")).rejects.toMatchObject({
        code: "SESSION_WEDGED",
      });

      // Late update from retired `v2-sess-3` is quarantined and diagnosed
      peer.sendToClient({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "v2-sess-3",
          update: {
            sessionUpdate: "agent_message_chunk",
            messageId: "msg-ghost",
            content: { type: "text", text: "Ghost chunk" },
          },
        },
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(diagnostics).toContain("STALE_SESSION_STATE");

      // Once `session/close` confirms, tombstone clears
      (resolveCloseWedged as (() => void) | null)?.();
      await vi.advanceTimersByTimeAsync(0);

      await controller.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels the 17th simultaneous interaction on the wire with INTERACTION_LIMIT and correlates URL elicitations", async () => {
    const peer = createMockAcpPeer();
    const wireResponses: { id: number; result: unknown }[] = [];

    peer.onRequest((method) => {
      if (method === "initialize") {
        return {
          protocolVersion: 2,
          info: { name: "v2-agent", version: "2.0.0" },
          capabilities: { session: { prompt: {} } },
        };
      }
      if (method === "session/new") {
        return { sessionId: "s-int", configOptions: [] };
      }
      return {};
    });

    // Capture client responses to agent-initiated requests
    const baseOpen = peer.connector.open.bind(peer.connector);
    const wrappedConnector: AcpConnector = {
      maxMessageBytes: peer.connector.maxMessageBytes,
      async open(ctx) {
        const s = await baseOpen(ctx);
        const origWriter = s.writable;
        const interceptWritable = new WritableStream<unknown>({
          async write(msg) {
            const rec = msg as Record<string, unknown>;
            if (
              typeof rec["id"] === "number" &&
              rec["id"] >= 100 &&
              "result" in rec
            ) {
              wireResponses.push({ id: rec["id"], result: rec["result"] });
            }
            const w = origWriter.getWriter();
            try {
              await w.write(msg);
            } finally {
              w.releaseLock();
            }
          },
          close() {
            return origWriter.close();
          },
          abort(r) {
            return origWriter.abort(r);
          },
        });
        return { readable: s.readable, writable: interceptWritable };
      },
    };

    const diagnostics: string[] = [];
    const controller = createAcpController({
      connector: wrappedConnector,
      protocol: 2,
      defaultSession: { cwd: "/workspace" },
    });
    controller.store.onLifecycle((e) => {
      if (e.type === "diagnostic") diagnostics.push(e.code);
    });

    await controller.connect();
    const sk = await controller.newSession();

    // Push 15 permissions + 1 URL elicitation (= 16 active interactions), then 17th permission!
    for (let i = 0; i < 15; i += 1) {
      peer.sendToClient({
        jsonrpc: "2.0",
        id: 100 + i,
        method: "session/request_permission",
        params: {
          sessionId: "s-int",
          title: `Perm ${i}`,
          options: [{ optionId: "ok", name: "OK", kind: "allow_once" }],
        },
      });
    }
    peer.sendToClient({
      jsonrpc: "2.0",
      id: 115,
      method: "elicitation/create",
      params: {
        sessionId: "s-int",
        elicitationId: "elic-url-1",
        mode: "url",
        message: "Sign in via browser",
        url: "https://auth.example/login",
      },
    });

    await vi.waitFor(() =>
      expect(
        controller.store.getSessionSnapshot(sk)?.pendingInteractions.length,
      ).toBe(16),
    );

    // 17th incoming permission leaves existing 16 intact and immediately resolves `{ outcome: { outcome: "cancelled" } }`!
    peer.sendToClient({
      jsonrpc: "2.0",
      id: 116,
      method: "session/request_permission",
      params: {
        sessionId: "s-int",
        title: "Overflow Perm 17",
        options: [{ optionId: "ok", name: "OK", kind: "allow_once" }],
      },
    });

    await vi.waitFor(() =>
      expect(wireResponses.find((r) => r.id === 116)).toBeDefined(),
    );
    expect(wireResponses.find((r) => r.id === 116)?.result).toEqual({
      outcome: { outcome: "cancelled" },
    });
    expect(diagnostics).toContain("INTERACTION_LIMIT");
    expect(
      controller.store.getSessionSnapshot(sk)?.pendingInteractions.length,
    ).toBe(16);

    // Agent sends `elicitation/complete` for `elic-url-1` -> resolves interaction 115 automatically!
    peer.sendToClient({
      jsonrpc: "2.0",
      method: "elicitation/complete",
      params: { elicitationId: "elic-url-1" },
    });
    await vi.waitFor(() =>
      expect(wireResponses.find((r) => r.id === 115)).toBeDefined(),
    );
    expect(
      controller.store.getSessionSnapshot(sk)?.pendingInteractions.length,
    ).toBe(15);

    await controller.destroy();
  });

  it("enforces exact permission duration, settles early v2 idle completions, keeps TurnSubmission.turnId immutable, recovers failed transport writes, deduplicates openSession, restores v1 load/fresh reconnects, replaces/clears v2 messages, and streams 32KiB/split-UTF8 terminal chunks", async () => {
    // 1. Disconnected send rejects BOTH settled AND dispatched immediately with immutable turnId
    const peer = createMockAcpPeer();
    let promptResolvers: (() => void)[] = [];
    let failNextPromptWrite = false;
    const permWireResults: { id: number; result: unknown }[] = [];

    peer.onRequest((method, params) => {
      if (method === "initialize") {
        return {
          protocolVersion: 2,
          info: { name: "v2-agent", version: "2.0.0" },
          capabilities: {
            session: { delete: {}, prompt: { image: {} } },
          },
        };
      }
      if (method === "session/new") {
        return { sessionId: "v2-main", configOptions: [] };
      }
      if (method === "session/resume") {
        return {
          sessionId: String(params["sessionId"]),
          configOptions: [],
        };
      }
      if (method === "session/prompt") {
        return new Promise<Record<string, unknown>>((res) => {
          promptResolvers.push(() => res({}));
        });
      }
      return {};
    });

    const baseOpen = peer.connector.open.bind(peer.connector);
    const connectorWithFault: AcpConnector = {
      maxMessageBytes: peer.connector.maxMessageBytes,
      async open(ctx) {
        const s = await baseOpen(ctx);
        const w = new WritableStream<unknown>({
          async write(msg) {
            const rec = msg as Record<string, unknown>;
            if (rec["method"] === "session/prompt" && failNextPromptWrite) {
              failNextPromptWrite = false;
              throw new Error("Socket write failed before frame delivery");
            }
            if (
              typeof rec["id"] === "number" &&
              rec["id"] >= 500 &&
              "result" in rec
            ) {
              permWireResults.push({ id: rec["id"], result: rec["result"] });
            }
            const uw = s.writable.getWriter();
            try {
              await uw.write(msg);
            } finally {
              uw.releaseLock();
            }
          },
        });
        return { readable: s.readable, writable: w };
      },
    };

    const ctrl = createAcpController({
      connector: connectorWithFault,
      protocol: 2,
      defaultSession: { cwd: "/workspace" },
    });

    const discSub = ctrl.send("sk_missing", [
      { type: "text", text: "offline" },
    ]);
    const savedDiscTurnId = discSub.turnId;
    expect(savedDiscTurnId).toMatch(/^turn_\d+$/);
    await expect(discSub.dispatched).rejects.toMatchObject({
      code: "CONNECTION_CLOSED",
    });
    await expect(discSub.settled).rejects.toMatchObject({
      code: "CONNECTION_CLOSED",
    });
    expect(discSub.turnId).toBe(savedDiscTurnId);

    await ctrl.connect();
    const sk = await ctrl.newSession();

    // 3. Duplicate & concurrent openSession("remote-dup") yields strictly ONE SessionKey
    const [dup1, dup2] = await Promise.all([
      ctrl.openSession("remote-dup"),
      ctrl.openSession("remote-dup"),
    ]);
    const dup3 = await ctrl.openSession("remote-dup");
    expect(dup1).toBe(dup2);
    expect(dup2).toBe(dup3);

    // 4. Permission duration matching: rememberForSession: false refuses to select allow_always!
    ctrl.selectSession(sk);
    peer.sendToClient({
      jsonrpc: "2.0",
      id: 501,
      method: "session/request_permission",
      params: {
        sessionId: "v2-main",
        title: "Always-only permission",
        options: [
          { optionId: "always-1", name: "Always", kind: "allow_always" },
          { optionId: "deny-1", name: "Deny", kind: "reject_once" },
        ],
      },
    });
    await vi.waitFor(() =>
      expect(
        ctrl.store.getSessionSnapshot(sk)?.pendingInteractions,
      ).toHaveLength(1),
    );
    const permInt = ctrl.store.getSessionSnapshot(sk)!.pendingInteractions[0]!;
    // Store rejects approved(rememberForSession: false) when no allow_once exists
    expect(() =>
      ctrl.store.respondInteraction({
        sessionKey: sk,
        interactionId: permInt.id,
        resolution: {
          type: "permission",
          decision: { outcome: "approved", rememberForSession: false },
        },
      }),
    ).toThrow();
    // Approving with rememberForSession: true matches allow_always accurately
    ctrl.store.respondInteraction({
      sessionKey: sk,
      interactionId: permInt.id,
      resolution: {
        type: "permission",
        decision: { outcome: "approved", rememberForSession: true },
      },
    });
    await vi.waitFor(() =>
      expect(permWireResults.find((r) => r.id === 501)?.result).toEqual({
        outcome: { outcome: "selected", optionId: "always-1" },
      }),
    );

    // 5. Early v2 completion: `running` -> `idle(end_turn)` BEFORE empty `session/prompt` RPC ack settles cleanly!
    const earlyTurn = ctrl.send(sk, [{ type: "text", text: "Fast turn" }]);
    const earlyTurnId = earlyTurn.turnId;
    await earlyTurn.dispatched;
    peer.sendToClient({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "v2-main",
        update: { sessionUpdate: "state_update", state: "running" },
      },
    });
    // Authoritative message replacement & clear + 32KiB & split-UTF8 terminal chunks during turn!
    peer.sendToClient({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "v2-main",
        update: {
          sessionUpdate: "agent_message_chunk",
          messageId: "m-rep",
          content: { type: "text", text: "Hel" },
        },
      },
    });
    peer.sendToClient({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "v2-main",
        update: {
          sessionUpdate: "agent_message",
          messageId: "m-rep",
          content: [{ type: "text", text: "Hello replaced" }],
        },
      },
    });
    peer.sendToClient({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "v2-main",
        update: {
          sessionUpdate: "agent_thought",
          messageId: "th-clear",
          content: [{ type: "text", text: "Temp thought" }],
        },
      },
    });
    peer.sendToClient({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "v2-main",
        update: {
          sessionUpdate: "agent_thought",
          messageId: "th-clear",
          content: null,
        },
      },
    });
    // 32 KiB terminal chunk + split 4-byte UTF-8 emoji `🚀` (`F0 9F 9A 80`)
    const bigAscii = "A".repeat(32_768);
    peer.sendToClient({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "v2-main",
        update: {
          sessionUpdate: "terminal_update",
          terminalId: "term-1",
          command: "echo big",
        },
      },
    });
    peer.sendToClient({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "v2-main",
        update: {
          sessionUpdate: "terminal_output_chunk",
          terminalId: "term-1",
          data: globalThis.btoa(bigAscii + "\xf0\x9f"),
        },
      },
    });
    peer.sendToClient({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "v2-main",
        update: {
          sessionUpdate: "terminal_output_chunk",
          terminalId: "term-1",
          data: globalThis.btoa("\x9a\x80"),
        },
      },
    });
    peer.sendToClient({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "v2-main",
        update: {
          sessionUpdate: "terminal_update",
          terminalId: "term-1",
          exitStatus: { exitCode: 0 },
        },
      },
    });
    // Send `idle` BEFORE resolving `session/prompt` RPC!
    peer.sendToClient({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "v2-main",
        update: {
          sessionUpdate: "state_update",
          state: "idle",
          stopReason: "end_turn",
        },
      },
    });
    await new Promise((r) => setTimeout(r, 10));
    promptResolvers.shift()!();
    expect(await earlyTurn.settled).toEqual({
      status: "completed",
      stopReason: "end_turn",
    });
    expect(earlyTurn.turnId).toBe(earlyTurnId);

    const afterEarlySnap = ctrl.store.getSessionSnapshot(sk)!;
    const assistantMsg = afterEarlySnap.items.find(
      (i) => i.kind === "message" && i.id === "m-rep",
    );
    expect(assistantMsg?.kind === "message" ? assistantMsg.text : "").toBe(
      "Hello replaced",
    );
    expect(afterEarlySnap.items.some((i) => i.id === "th-clear")).toBe(false);
    const termTool = afterEarlySnap.items.find((i) => i.kind === "tool");
    expect(termTool?.kind === "tool" ? termTool.outputText.length : 0).toBe(
      32_768 + "🚀".length,
    );
    expect(
      termTool?.kind === "tool" ? termTool.outputText.endsWith("🚀") : false,
    ).toBe(true);

    // 6. Failed transport write before delivery preserves draft + attachment in recoverableSubmission
    ctrl.store.composer.setText(sk, "Precious prompt");
    ctrl.store.composer.addAttachment(sk, {
      name: "chart.png",
      mimeType: "image/png",
      byteLength: 4,
      dataBase64: "AAAA",
    });
    failNextPromptWrite = true;
    const failedSub = ctrl.send(sk);
    await expect(failedSub.dispatched).rejects.toMatchObject({
      code: "TURN_INTERRUPTED",
    });
    const recDraft = ctrl.store.composer.getSnapshot(sk);
    expect(recDraft.recoverableSubmission?.text).toBe("Precious prompt");
    expect(recDraft.recoverableSubmission?.attachments).toHaveLength(1);
    ctrl.store.composer.restoreRecoverable(sk);
    expect(ctrl.store.composer.getSnapshot(sk).text).toBe("Precious prompt");
    expect(ctrl.store.composer.getSnapshot(sk).attachments).toHaveLength(1);
    // Earlier TurnSubmission handle STILL holds its original immutable turnId!
    expect(earlyTurn.turnId).toBe(earlyTurnId);

    await ctrl.destroy();

    // 7. V1 load-only reconnect restores via session/load (coalescing replay chunks) or allocates fresh SessionKey on expiry
    const v1Peer = createMockAcpPeer();
    let allowLoad = true;
    let newSeq = 0;
    v1Peer.onRequest((method, params) => {
      if (method === "initialize") {
        return {
          protocolVersion: 1,
          agentInfo: { name: "v1-load-only", version: "1.0.0" },
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: false },
          },
          authMethods: [],
        };
      }
      if (method === "session/new") {
        return { sessionId: `v1-s-${++newSeq}` };
      }
      if (method === "session/load") {
        if (!allowLoad) {
          throw Object.assign(new Error("Session expired"), { code: -32001 });
        }
        const sid = String(params["sessionId"]);
        v1Peer.sendToClient({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "user_message_chunk",
              content: { type: "text", text: "How " },
            },
          },
        });
        v1Peer.sendToClient({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "user_message_chunk",
              content: { type: "text", text: "are you?" },
            },
          },
        });
        v1Peer.sendToClient({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "Doing great!" },
            },
          },
        });
        return { sessionId: sid };
      }
      return {};
    });

    const v1Ctrl = createAcpController({
      connector: v1Peer.connector,
      protocol: 1,
      defaultSession: { cwd: "/workspace" },
    });
    await v1Ctrl.connect();
    const v1Sk = await v1Ctrl.newSession();

    // First reconnect: loadSession succeeds -> coalesces 2 user chunks into 1 user message + 1 settled assistant reply!
    await v1Ctrl.reconnect();
    const loadedSnap = v1Ctrl.store.getSessionSnapshot(v1Sk)!;
    // Replay turns MUST NOT fabricate wall-clock `startedAt` / `firstTokenAt` timestamps!
    expect(loadedSnap.turns[0]?.startedAt).toBeUndefined();
    expect(loadedSnap.turns[0]?.firstTokenAt).toBeUndefined();
    const loadedMsgs = loadedSnap.items.filter((i) => i.kind === "message");
    expect(
      loadedMsgs.map((m) =>
        m.kind === "message"
          ? [m.role, m.text, m.streaming, Boolean(m.turnId)]
          : [],
      ),
    ).toEqual([
      ["user", "How are you?", false, true],
      ["assistant", "Doing great!", false, true],
    ]);

    // Second reconnect: remote session expired (`allowLoad = false`) -> allocates FRESH SessionKey with empty transcript!
    allowLoad = false;
    await v1Ctrl.reconnect();
    expect(v1Ctrl.store.getSessionSnapshot(v1Sk)).toBeNull();
    const freshActiveKey = v1Ctrl.store.getSnapshot().activeSessionKey!;
    expect(freshActiveKey).not.toBe(v1Sk);
    expect(v1Ctrl.store.getSessionSnapshot(freshActiveKey)!.items).toEqual([]);

    await v1Ctrl.destroy();
  });

  it("propagates connector.maxMessageBytes to composer frame preflight, fences reversed setConfigOption responses, and maps parentToolCallId + unknown tool statuses", async () => {
    const configGates = new Map<
      string,
      (opts: { id: string; currentValue: string }[]) => void
    >();
    const peer = createMockAcpPeer(2_097_152);
    peer.onRequest(async (method, params) => {
      if (method === "initialize") {
        return {
          protocolVersion: 2,
          info: { name: "test-agent", version: "1.0.0" },
          capabilities: { session: { prompt: { image: {} } } },
        };
      }
      if (method === "session/new") {
        return {
          sessionId: "s-cfg",
          configOptions: [
            {
              configId: "model",
              name: "Model",
              type: "select",
              currentValue: "m-initial",
              options: [
                { value: "m-initial", name: "Initial" },
                { value: "m-slow", name: "Slow" },
                { value: "m-fast", name: "Fast" },
              ],
            },
          ],
        };
      }
      if (method === "session/set_config_option") {
        const val = String(params["value"]);
        const resolved = await new Promise<
          { id: string; currentValue: string }[]
        >((res) => {
          configGates.set(val, res);
        });
        return {
          configOptions: [
            {
              configId: "model",
              name: "Model",
              type: "select",
              currentValue: resolved[0]!.currentValue,
              options: [
                { value: "m-initial", name: "Initial" },
                { value: "m-slow", name: "Slow" },
                { value: "m-fast", name: "Fast" },
              ],
            },
          ],
        };
      }
      return {};
    });

    const ctrl = createAcpController({
      connector: peer.connector,
      protocol: 2,
      defaultSession: { cwd: "/workspace" },
    });
    await ctrl.connect();
    const sk = await ctrl.newSession();

    // Connector's 2 MiB maxMessageBytes was propagated to composer frame budget!
    expect(ctrl.store.composer.maxTransportFrameChars).toBe(2_097_152);

    // Fire two overlapping setConfigOption calls: m-slow first, then m-fast; resolve m-fast FIRST, then m-slow!
    const pSlow = ctrl.setConfigOption(sk, "model", "m-slow");
    const pFast = ctrl.setConfigOption(sk, "model", "m-fast");
    await vi.waitFor(() => expect(configGates.size).toBe(2));

    configGates.get("m-fast")!([{ id: "model", currentValue: "m-fast" }]);
    await pFast;
    expect(
      ctrl.store.getSessionSnapshot(sk)?.configOptions[0]?.currentValue,
    ).toBe("m-fast");

    // Late m-slow response MUST NOT overwrite newer m-fast!
    configGates.get("m-slow")!([{ id: "model", currentValue: "m-slow" }]);
    await pSlow;
    expect(
      ctrl.store.getSessionSnapshot(sk)?.configOptions[0]?.currentValue,
    ).toBe("m-fast");

    // Parent/subcall correlation + unknown status preservation + usage telemetry
    peer.sendToClient({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "s-cfg",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "root-1",
          title: "Parent task",
          status: "preparing",
        },
      },
    });
    peer.sendToClient({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "s-cfg",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "sub-1",
          title: "Child task",
          status: "vendor_custom_phase",
          _meta: { parentToolCallId: "root-1" },
        },
      },
    });
    peer.sendToClient({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "s-cfg",
        update: {
          sessionUpdate: "_usage_update",
          usage: { scope: "session", inputTokens: 1200, outputTokens: 340 },
          contextOccupancy: { usedTokens: 15_000, contextWindow: 128_000 },
        },
      },
    });

    await vi.waitFor(() => {
      const snap = ctrl.store.getSessionSnapshot(sk)!;
      expect(snap.items).toHaveLength(1);
      const rootTool = snap.items[0];
      expect(rootTool?.kind).toBe("tool");
      if (rootTool?.kind === "tool") {
        expect(rootTool.status).toBe("preparing");
        expect(rootTool.startedAt).toBeTypeOf("number");
        expect(rootTool.subCalls[0]?.rawStatus).toBe("vendor_custom_phase");
      }
      expect(snap.usage?.inputTokens).toBe(1200);
      expect(snap.contextOccupancy?.contextWindow).toBe(128_000);
    });

    // Official ACP usage_update { used, size }, thoughtTokens, signal-killed terminal, and _meta.verdict auto_denied + stale rawStatus clearing
    peer.sendToClient({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "s-cfg",
        update: {
          sessionUpdate: "usage_update",
          used: 42_000,
          size: 200_000,
          _meta: {
            usage: { inputTokens: 1500, outputTokens: 400, thoughtTokens: 250 },
          },
        },
      },
    });
    peer.sendToClient({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "s-cfg",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "sub-1",
          status: "failed",
          _meta: { parentToolCallId: "root-1", verdict: "auto_denied" },
        },
      },
    });
    peer.sendToClient({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "s-cfg",
        update: {
          sessionUpdate: "terminal_update",
          terminalId: "term-sig",
          command: "sleep 99",
          exitStatus: { exitCode: null, signal: "SIGKILL" },
        },
      },
    });

    await vi.waitFor(() => {
      const snap = ctrl.store.getSessionSnapshot(sk)!;
      expect(snap.contextOccupancy?.usedTokens).toBe(42_000);
      expect(snap.contextOccupancy?.contextWindow).toBe(200_000);
      expect(snap.usage?.reasoningTokens).toBe(250);
      const rootTool = snap.items.find(
        (i) => i.kind === "tool" && i.toolCallId === "root-1",
      );
      if (rootTool?.kind === "tool") {
        expect(rootTool.subCalls[0]?.status).toBe("auto_denied");
        expect(rootTool.subCalls[0]?.rawStatus).toBeUndefined();
      }
      const sigTerm = snap.items.find(
        (i) => i.kind === "tool" && i.toolCallId === "terminal:term-sig",
      );
      expect(sigTerm?.kind === "tool" ? sigTerm.status : "").toBe("failed");
    });

    await ctrl.destroy();
  });

  it("gates live commands while reconnect restores sessions, preserves drafts on premature send, and fences superseding reconnect() and destroy() during held session/load", async () => {
    // (a) Held session/load during reconnect({ preserveSessions: true }) rejects premature send/setConfigOption
    //     without consuming the composer draft, then delivers both prompt and reply after load settles!
    let connSeq = 0;
    const clientControllersByConn = new Map<
      number,
      ReadableStreamDefaultController<unknown>
    >();
    const wireMethodsByConn = new Map<number, string[]>();
    const loadGates: {
      readonly conn: number;
      readonly sessionId: string;
      readonly resolve: (result: Record<string, unknown>) => void;
    }[] = [];
    let newSessionSeq = 0;

    const connector: AcpConnector = {
      maxMessageBytes: 2_097_152,
      open(): AcpWireStream {
        const myConn = ++connSeq;
        wireMethodsByConn.set(myConn, []);
        let ctrlRef: ReadableStreamDefaultController<unknown> | null = null;
        const readable = new ReadableStream<unknown>({
          start(c) {
            ctrlRef = c;
            clientControllersByConn.set(myConn, c);
          },
        });
        const writable = new WritableStream<unknown>({
          write(raw) {
            const msg = raw as Record<string, unknown>;
            const method = String(msg["method"] ?? "");
            const params =
              (msg["params"] as Record<string, unknown> | undefined) ?? {};
            if (method) wireMethodsByConn.get(myConn)?.push(method);
            if (!("id" in msg) || msg["id"] === undefined || !method) return;
            const id = msg["id"];

            void (async () => {
              let result: unknown = {};
              if (method === "initialize") {
                result = {
                  protocolVersion: 1,
                  agentInfo: { name: "v1-restore-peer", version: "1.0.0" },
                  agentCapabilities: {
                    loadSession: true,
                    promptCapabilities: { image: true },
                  },
                };
              } else if (method === "session/new") {
                result = {
                  sessionId: `v1-pres-${++newSessionSeq}`,
                  configOptions: [
                    {
                      configId: "mode",
                      name: "Mode",
                      type: "select",
                      currentValue: "ask",
                      options: [
                        { value: "ask", name: "Ask" },
                        { value: "code", name: "Code" },
                        { value: "architect", name: "Architect" },
                      ],
                    },
                  ],
                };
              } else if (method === "session/load") {
                const sid = String(params["sessionId"]);
                result = await new Promise<Record<string, unknown>>((res) => {
                  loadGates.push({
                    conn: myConn,
                    sessionId: sid,
                    resolve: res,
                  });
                });
              } else if (method === "session/prompt") {
                const sid = String(params["sessionId"]);
                const promptBlocks = params["prompt"] as { text?: string }[];
                const asked = promptBlocks?.[0]?.text ?? "";
                ctrlRef?.enqueue({
                  jsonrpc: "2.0",
                  method: "session/update",
                  params: {
                    sessionId: sid,
                    update: {
                      sessionUpdate: "agent_message_chunk",
                      content: { type: "text", text: `answer:${asked}` },
                    },
                  },
                });
                result = { stopReason: "end_turn" };
              }
              try {
                ctrlRef?.enqueue({ jsonrpc: "2.0", id, result });
              } catch {
                // Stream closed by superseded reconnect or destroy.
              }
            })();
          },
        });
        return { readable, writable };
      },
    };

    const ctrl = createAcpController({
      connector,
      protocol: 1,
      defaultSession: { cwd: "/workspace" },
    });

    await ctrl.connect();
    const skActive = await ctrl.newSession();
    const skBg = await ctrl.newSession({ cwd: "/workspace" }, false);
    ctrl.selectSession(skActive);

    // Seed an initial live turn on skActive before reconnecting
    ctrl.store.composer.setText(skActive, "hello");
    expect((await ctrl.send(skActive).settled).status).toBe("completed");

    // Stage unsent draft "ask" + image attachment before reconnect
    ctrl.store.composer.setText(skActive, "ask");
    ctrl.store.composer.addAttachment(skActive, {
      name: "diagram.png",
      mimeType: "image/png",
      byteLength: 3,
      dataBase64: "YWJj",
    });

    const reconnect1 = ctrl.reconnect({ preserveSessions: true });
    await vi.waitFor(() => expect(loadGates).toHaveLength(1));
    expect(ctrl.store.getSnapshot().connectionPhase).toBe("reconnecting");
    expect(loadGates[0]?.sessionId).toBe("v1-pres-1");

    // Premature send() and setConfigOption() MUST reject cleanly without dispatching or clearing draft!
    const prematureSend = ctrl.send(skActive);
    await expect(prematureSend.dispatched).rejects.toMatchObject({
      code: "CONNECTION_CLOSED",
    });
    await expect(prematureSend.settled).rejects.toMatchObject({
      code: "CONNECTION_CLOSED",
    });
    await expect(
      ctrl.setConfigOption(skActive, "mode", "code"),
    ).rejects.toMatchObject({ code: "CONNECTION_CLOSED" });

    // Peer received ZERO session/prompt or session/set_config_option frames on the restoring connection!
    expect(wireMethodsByConn.get(2)).toEqual(["initialize", "session/load"]);

    // Draft text and attachment remain editable in place!
    const draftDuringLoad = ctrl.store.composer.getSnapshot(skActive);
    expect(draftDuringLoad.locked).toBe(false);
    expect(draftDuringLoad.text).toBe("ask");
    expect(draftDuringLoad.attachments).toHaveLength(1);
    expect(draftDuringLoad.recoverableSubmission).toBeNull();

    // Emit replayed chunk during session/load (suppressed while preservingHistory is active)
    clientControllersByConn.get(2)?.enqueue({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "v1-pres-1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "DUPLICATE_REPLAY" },
        },
      },
    });

    // Release active session load; background session enters session/load next
    const gateActive1 = loadGates.shift()!;
    gateActive1.resolve({
      sessionId: "v1-pres-1",
      configOptions: [
        {
          configId: "mode",
          name: "Mode",
          type: "select",
          currentValue: "code",
          options: [
            { value: "ask", name: "Ask" },
            { value: "code", name: "Code" },
            { value: "architect", name: "Architect" },
          ],
        },
      ],
    });
    await vi.waitFor(() => expect(loadGates).toHaveLength(1));
    expect(loadGates[0]?.sessionId).toBe("v1-pres-2");

    // Even after active session finished loading, background session is still restoring so driver stays gated!
    await expect(ctrl.send(skActive).settled).rejects.toMatchObject({
      code: "CONNECTION_CLOSED",
    });
    expect(ctrl.store.composer.getSnapshot(skActive).text).toBe("ask");

    // Release background session load -> reconnect1 settles!
    loadGates.shift()!.resolve({ sessionId: "v1-pres-2", configOptions: [] });
    await reconnect1;
    expect(ctrl.store.getSnapshot().connectionPhase).toBe("connected");

    // Now send the preserved draft "ask" -> BOTH "ask" and "answer:ask" appear in transcript!
    const liveTurn = ctrl.send(skActive);
    expect(await liveTurn.settled).toEqual({
      status: "completed",
      stopReason: "end_turn",
    });
    const activeMsgs = ctrl.store
      .getSessionSnapshot(skActive)!
      .items.filter((i) => i.kind === "message")
      .map((m) => (m.kind === "message" ? [m.role, m.text] : []));
    expect(activeMsgs).toEqual([
      ["user", "hello"],
      ["assistant", "answer:hello"],
      ["user", "ask"],
      ["assistant", "answer:ask"],
    ]);

    // (b) Superseding reconnect() while background session/load is held on attempt A!
    const reconnectA = ctrl.reconnect({ preserveSessions: true });
    await vi.waitFor(() => expect(loadGates).toHaveLength(1));
    const connA = loadGates[0]!.conn;
    // Complete active session on connA, then hold background session on connA
    loadGates.shift()!.resolve({
      sessionId: "v1-pres-1",
      configOptions: [
        {
          configId: "mode",
          name: "Mode",
          type: "select",
          currentValue: "ask",
          options: [
            { value: "ask", name: "Ask" },
            { value: "architect", name: "Architect" },
          ],
        },
      ],
    });
    await vi.waitFor(() => expect(loadGates).toHaveLength(1));
    const heldBgGateA = loadGates.shift()!;
    expect(heldBgGateA.conn).toBe(connA);
    expect(heldBgGateA.sessionId).toBe("v1-pres-2");

    // Launch superseding reconnectB while connA is still held on v1-pres-2!
    const reconnectB = ctrl.reconnect({ preserveSessions: true });
    await vi.waitFor(() => expect(loadGates).toHaveLength(1));
    const connB = loadGates[0]!.conn;
    expect(connB).toBeGreaterThan(connA);

    loadGates.shift()!.resolve({
      sessionId: "v1-pres-1",
      configOptions: [
        {
          configId: "mode",
          name: "Mode",
          type: "select",
          currentValue: "architect",
          options: [
            { value: "ask", name: "Ask" },
            { value: "architect", name: "Architect" },
          ],
        },
      ],
    });
    await vi.waitFor(() => expect(loadGates).toHaveLength(1));
    loadGates.shift()!.resolve({
      sessionId: "v1-pres-2",
      configOptions: [
        {
          configId: "mode",
          name: "Mode",
          type: "select",
          currentValue: "architect",
          options: [
            { value: "ask", name: "Ask" },
            { value: "architect", name: "Architect" },
          ],
        },
      ],
    });
    await reconnectB;

    // Late resolution and stray update from superseded connA MUST NOT overwrite connB's state!
    try {
      clientControllersByConn.get(connA)?.enqueue({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "v1-pres-2",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "STALE_CONN_A_CHUNK" },
          },
        },
      });
    } catch {
      // Closed controller
    }
    heldBgGateA.resolve({
      sessionId: "v1-pres-2",
      configOptions: [
        {
          configId: "mode",
          name: "Mode",
          type: "select",
          currentValue: "ask",
          options: [
            { value: "ask", name: "Ask" },
            { value: "architect", name: "Architect" },
          ],
        },
      ],
    });
    await reconnectA;

    expect(ctrl.store.getSnapshot().connectionPhase).toBe("connected");
    expect(
      ctrl.store.getSessionSnapshot(skActive)?.configOptions[0]?.currentValue,
    ).toBe("architect");
    expect(
      ctrl.store.getSessionSnapshot(skBg)?.configOptions[0]?.currentValue,
    ).toBe("architect");

    // Background session is NOT stuck in replay suppression after superseded reconnect!
    ctrl.store.composer.setText(skBg, "bg-check");
    expect((await ctrl.send(skBg).settled).status).toBe("completed");
    const bgMsgs = ctrl.store
      .getSessionSnapshot(skBg)!
      .items.filter((i) => i.kind === "message")
      .map((m) => (m.kind === "message" ? [m.role, m.text] : []));
    expect(bgMsgs).toEqual([
      ["user", "bg-check"],
      ["assistant", "answer:bg-check"],
    ]);

    // (c) destroy() during held session/load (with active session loaded and background session still restoring)
    const reconnectBeforeDestroy = ctrl.reconnect({ preserveSessions: true });
    await vi.waitFor(() => expect(loadGates).toHaveLength(1));
    loadGates.shift()!.resolve({ sessionId: "v1-pres-1", configOptions: [] });
    await vi.waitFor(() => expect(loadGates).toHaveLength(1));
    const heldBgBeforeDestroy = loadGates.shift()!;
    expect(heldBgBeforeDestroy.sessionId).toBe("v1-pres-2");

    await ctrl.destroy();
    expect(ctrl.store.isDestroyed).toBe(true);
    heldBgBeforeDestroy.resolve({
      sessionId: "v1-pres-2",
      configOptions: [
        {
          configId: "mode",
          name: "Mode",
          type: "select",
          currentValue: "ask",
          options: [{ value: "ask", name: "Ask" }],
        },
      ],
    });
    await reconnectBeforeDestroy;
  });

  it("merges concurrent out-of-order setConfigOption responses and interleaved config notifications without reverting confirmed selections", async () => {
    const peer = createMockAcpPeer();
    const pendingConfigRpcs: {
      readonly configId: string;
      readonly value: string | boolean;
      readonly resolve: (options: readonly Record<string, unknown>[]) => void;
    }[] = [];

    const makeOptions = (
      modelVal: string,
      modeVal: string,
      reasoningVal = "low",
      reasoningChoices = ["low", "high"],
    ) => [
      {
        configId: "model",
        name: "Model",
        type: "select",
        currentValue: modelVal,
        options: [
          { value: "x", name: "Model X" },
          { value: "y", name: "Model Y" },
          { value: "z", name: "Model Z" },
        ],
      },
      {
        configId: "mode",
        name: "Mode",
        type: "select",
        currentValue: modeVal,
        options: [
          { value: "x", name: "Mode X" },
          { value: "y", name: "Mode Y" },
          { value: "plan", name: "Plan" },
        ],
      },
      {
        configId: "reasoning",
        name: "Reasoning",
        type: "select",
        currentValue: reasoningVal,
        options: reasoningChoices.map((v) => ({ value: v, name: v })),
      },
    ];

    peer.onRequest(async (method, params) => {
      if (method === "initialize") {
        return {
          protocolVersion: 2,
          info: { name: "v2-config-peer", version: "2.0.0" },
          capabilities: { session: { prompt: {} } },
        };
      }
      if (method === "session/new") {
        return {
          sessionId: "s-concurrent-cfg",
          configOptions: makeOptions("x", "x"),
        };
      }
      if (method === "session/set_config_option") {
        const configOptions = await new Promise<
          readonly Record<string, unknown>[]
        >((res) => {
          pendingConfigRpcs.push({
            configId: String(params["configId"]),
            value: params["value"] as string | boolean,
            resolve: res,
          });
        });
        return { configOptions };
      }
      return {};
    });

    const ctrl = createAcpController({
      connector: peer.connector,
      protocol: 2,
      defaultSession: { cwd: "/workspace" },
    });
    await ctrl.connect();
    const sk = await ctrl.newSession();

    const readValues = () =>
      Object.fromEntries(
        ctrl.store
          .getSessionSnapshot(sk)!
          .configOptions.map((o) => [o.id, o.currentValue]),
      );

    expect(readValues()).toEqual({ model: "x", mode: "x", reasoning: "low" });

    // 1. Reproduced case: start from [x, x]; delay model -> [y, x], complete mode -> [y, y] first!
    const pModel = ctrl.setConfigOption(sk, "model", "y");
    const pMode = ctrl.setConfigOption(sk, "mode", "y");
    await vi.waitFor(() => expect(pendingConfigRpcs).toHaveLength(2));

    const rpcModel = pendingConfigRpcs[0]!;
    const rpcMode = pendingConfigRpcs[1]!;
    expect(rpcModel).toMatchObject({ configId: "model", value: "y" });
    expect(rpcMode).toMatchObject({ configId: "mode", value: "y" });

    // Pre-response config_option_update arriving while mode="y" is still in-flight MUST NOT block mode="y"!
    peer.sendToClient({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "s-concurrent-cfg",
        update: {
          sessionUpdate: "config_option_update",
          configOptions: makeOptions("y", "x"),
        },
      },
    });

    // Mode completes first with [y, y]
    rpcMode.resolve(makeOptions("y", "y"));
    await pMode;
    expect(readValues()).toEqual({ model: "y", mode: "y", reasoning: "low" });

    // Delayed model response arrives later with stale mode="x", PLUS a genuine dependent update on reasoning="high"!
    rpcModel.resolve(makeOptions("y", "x", "high", ["medium", "high"]));
    await pModel;
    // Mode MUST remain "y" (never reverted to "x"), while untouched dependent "reasoning" accepts server update!
    expect(readValues()).toEqual({ model: "y", mode: "y", reasoning: "high" });
    expect(
      ctrl.store
        .getSessionSnapshot(sk)!
        .configOptions.find((o) => o.id === "reasoning")
        ?.options?.map((c) => c.id),
    ).toEqual(["medium", "high"]);

    // 2. Interleaved post-settlement notification while another field's RPC is delayed
    pendingConfigRpcs.length = 0;
    const pModelZ = ctrl.setConfigOption(sk, "model", "z");
    await vi.waitFor(() => expect(pendingConfigRpcs).toHaveLength(1));

    // Server pushes an asynchronous mode update ("plan") while model="z" RPC is still in flight
    peer.sendToClient({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "s-concurrent-cfg",
        update: {
          sessionUpdate: "current_mode_update",
          currentModeId: "plan",
        },
      },
    });
    await vi.waitFor(() => expect(readValues()["mode"]).toBe("plan"));

    // Delayed model="z" response carries pre-notification mode="y" -> mode="plan" MUST survive!
    pendingConfigRpcs[0]!.resolve(makeOptions("z", "y", "high"));
    await pModelZ;
    expect(readValues()).toEqual({
      model: "z",
      mode: "plan",
      reasoning: "high",
    });

    // 3. Server executes second RPC before first RPC ([z, x] returns first, then [x, plan] returns second) -> converges to [x, x]!
    pendingConfigRpcs.length = 0;
    const pModelBack = ctrl.setConfigOption(sk, "model", "x");
    const pModeBack = ctrl.setConfigOption(sk, "mode", "x");
    await vi.waitFor(() => expect(pendingConfigRpcs).toHaveLength(2));
    pendingConfigRpcs[1]!.resolve(makeOptions("z", "x", "high"));
    await pModeBack;
    pendingConfigRpcs[0]!.resolve(makeOptions("x", "plan", "high"));
    await pModelBack;
    expect(readValues()).toEqual({
      model: "x",
      mode: "x",
      reasoning: "high",
    });

    await ctrl.destroy();
  });

  it("maps file and image attachments by kind and promptCapabilities, preserving editable drafts on preflight rejection", async () => {
    const createAttachmentPeer = (caps: {
      readonly image: boolean;
      readonly embeddedContext: boolean;
    }) => {
      const peer = createMockAcpPeer();
      const receivedPrompts: unknown[][] = [];
      peer.onRequest((method, params) => {
        if (method === "initialize") {
          return {
            protocolVersion: 2,
            info: { name: "v2-att-peer", version: "2.0.0" },
            capabilities: {
              session: {
                prompt: {
                  ...(caps.image ? { image: {} } : {}),
                  ...(caps.embeddedContext ? { embeddedContext: {} } : {}),
                },
              },
            },
          };
        }
        if (method === "session/new") {
          return { sessionId: "s-att", configOptions: [] };
        }
        if (method === "session/prompt") {
          receivedPrompts.push(params["prompt"] as unknown[]);
          queueMicrotask(() => {
            peer.sendToClient({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: "s-att",
                update: {
                  sessionUpdate: "state_update",
                  state: "idle",
                  stopReason: "end_turn",
                },
              },
            });
          });
          return {};
        }
        return {};
      });
      return { peer, receivedPrompts };
    };

    // 1. Peer with image: true, embeddedContext: false -> rejects file-only and mixed image+file drafts in preflight!
    {
      const { peer, receivedPrompts } = createAttachmentPeer({
        image: true,
        embeddedContext: false,
      });
      const ctrl = createAcpController({
        connector: peer.connector,
        protocol: 2,
        defaultSession: { cwd: "/workspace" },
      });
      await ctrl.connect();
      const sk = await ctrl.newSession();

      ctrl.store.composer.setText(sk, "Inspect mixed attachments");
      ctrl.store.composer.addAttachment(sk, {
        kind: "image",
        name: "plot.png",
        mimeType: "image/png",
        byteLength: 3,
        dataBase64: "YWJj",
      });
      const fileAtt = ctrl.store.composer.addAttachment(sk, {
        kind: "file",
        name: "note.txt",
        mimeType: "text/plain",
        byteLength: 3,
        dataBase64: "YWJj",
      });

      const rejected = ctrl.send(sk);
      await expect(rejected.dispatched).rejects.toMatchObject({
        code: "CAPABILITY_REQUIRED",
      });
      await expect(rejected.settled).rejects.toMatchObject({
        code: "CAPABILITY_REQUIRED",
      });
      expect(receivedPrompts).toHaveLength(0);

      // Draft and BOTH attachments remain unlocked and editable!
      const snap = ctrl.store.composer.getSnapshot(sk);
      expect(snap.locked).toBe(false);
      expect(snap.text).toBe("Inspect mixed attachments");
      expect(snap.attachments).toHaveLength(2);
      expect(snap.recoverableSubmission).toBeNull();

      // User removes unsupported file attachment -> image-only prompt now succeeds!
      ctrl.store.composer.removeAttachment(sk, fileAtt.id);
      expect((await ctrl.send(sk).settled).status).toBe("completed");
      expect(receivedPrompts).toEqual([
        [
          { type: "text", text: "Inspect mixed attachments" },
          { type: "image", mimeType: "image/png", data: "YWJj" },
        ],
      ]);

      await ctrl.destroy();
    }

    // 2. Peer with image: false, embeddedContext: true -> rejects mixed image+file draft, accepts file-only (text, JSON, 0-byte, binary, invalid-UTF8)!
    {
      const { peer, receivedPrompts } = createAttachmentPeer({
        image: false,
        embeddedContext: true,
      });
      const ctrl = createAcpController({
        connector: peer.connector,
        protocol: 2,
        defaultSession: { cwd: "/workspace" },
      });
      await ctrl.connect();
      const sk = await ctrl.newSession();

      // Missing inline bytes on a non-empty file attachment rejects with INVALID_CONFIGURATION and keeps draft editable
      ctrl.store.composer.setText(sk, "Missing bytes check");
      const missingDataAtt = ctrl.store.composer.addAttachment(sk, {
        kind: "file",
        name: "hollow.txt",
        mimeType: "text/plain",
        byteLength: 5,
      });
      await expect(ctrl.send(sk).settled).rejects.toMatchObject({
        code: "INVALID_CONFIGURATION",
      });
      expect(receivedPrompts).toHaveLength(0);
      expect(ctrl.store.composer.getSnapshot(sk).text).toBe(
        "Missing bytes check",
      );
      expect(ctrl.store.composer.getSnapshot(sk).attachments).toHaveLength(1);
      ctrl.store.composer.removeAttachment(sk, missingDataAtt.id);

      // Mixed draft with image + file against image:false peer rejects cleanly and keeps draft editable
      const imgAtt = ctrl.store.composer.addAttachment(sk, {
        kind: "image",
        name: "photo.png",
        mimeType: "image/png",
        byteLength: 3,
        dataBase64: "YWJj",
      });
      ctrl.store.composer.addAttachment(sk, {
        kind: "file",
        name: "note.txt",
        mimeType: "text/plain",
        byteLength: 3,
        dataBase64: "YWJj", // "abc"
      });
      await expect(ctrl.send(sk).settled).rejects.toMatchObject({
        code: "CAPABILITY_REQUIRED",
      });
      expect(receivedPrompts).toHaveLength(0);
      expect(ctrl.store.composer.getSnapshot(sk).attachments).toHaveLength(2);

      // Remove image, add JSON, 0-byte empty text file, binary PDF, and invalid-UTF8 text/plain file
      ctrl.store.composer.removeAttachment(sk, imgAtt.id);
      ctrl.store.composer.setText(sk, "");
      ctrl.store.composer.addAttachment(sk, {
        kind: "file",
        name: "config.json",
        mimeType: "application/json",
        byteLength: 7,
        dataBase64: globalThis.btoa('{"a":1}'),
      });
      ctrl.store.composer.addAttachment(sk, {
        kind: "file",
        name: "empty.txt",
        mimeType: "text/plain",
        byteLength: 0,
        dataBase64: "",
      });
      ctrl.store.composer.addAttachment(sk, {
        kind: "file",
        name: "spec doc.pdf",
        mimeType: "application/pdf",
        byteLength: 5,
        dataBase64: "JVBERi0=",
      });
      ctrl.store.composer.addAttachment(sk, {
        kind: "file",
        name: "raw.txt",
        mimeType: "text/plain",
        byteLength: 2,
        dataBase64: "//4=", // 0xFF 0xFE -> invalid UTF-8 falls back to blob
      });

      // File-only draft (no text) dispatches as ACP embedded `resource` blocks — NEVER `type: "image"`!
      expect((await ctrl.send(sk).settled).status).toBe("completed");
      expect(receivedPrompts).toEqual([
        [
          {
            type: "resource",
            resource: {
              uri: "file:///note.txt",
              mimeType: "text/plain",
              text: "abc",
            },
          },
          {
            type: "resource",
            resource: {
              uri: "file:///config.json",
              mimeType: "application/json",
              text: '{"a":1}',
            },
          },
          {
            type: "resource",
            resource: {
              uri: "file:///empty.txt",
              mimeType: "text/plain",
              text: "",
            },
          },
          {
            type: "resource",
            resource: {
              uri: "file:///spec%20doc.pdf",
              mimeType: "application/pdf",
              blob: "JVBERi0=",
            },
          },
          {
            type: "resource",
            resource: {
              uri: "file:///raw.txt",
              mimeType: "text/plain",
              blob: "//4=",
            },
          },
        ],
      ]);

      await ctrl.destroy();
    }
  });

  it("marks post-dispatch disconnect and transport-drop settlements with deliveryUncertain: true while keeping explicit RPC errors unambiguous", async () => {
    let activeReaderCtrl: ReadableStreamDefaultController<unknown> | null =
      null;
    let promptMode: "drop_stream" | "transport_error" | "rpc_error" =
      "drop_stream";

    const connector: AcpConnector = {
      maxMessageBytes: 2_097_152,
      open(): AcpWireStream {
        const readable = new ReadableStream<unknown>({
          start(c) {
            activeReaderCtrl = c;
          },
        });
        const writable = new WritableStream<unknown>({
          write(raw) {
            const msg = raw as Record<string, unknown>;
            const method = String(msg["method"] ?? "");
            const id = msg["id"];
            if (method === "initialize") {
              activeReaderCtrl?.enqueue({
                jsonrpc: "2.0",
                id,
                result: {
                  protocolVersion: 2,
                  info: { name: "v2-drop-peer", version: "2.0.0" },
                  capabilities: { session: { prompt: {} } },
                },
              });
            } else if (method === "session/new") {
              activeReaderCtrl?.enqueue({
                jsonrpc: "2.0",
                id,
                result: { sessionId: "s-drop", configOptions: [] },
              });
            } else if (method === "session/resume") {
              activeReaderCtrl?.enqueue({
                jsonrpc: "2.0",
                id,
                result: { sessionId: "s-drop", configOptions: [] },
              });
            } else if (method === "session/prompt") {
              if (promptMode === "drop_stream") {
                // Acknowledge prompt RPC, stream partial assistant text, then drop connection!
                activeReaderCtrl?.enqueue({
                  jsonrpc: "2.0",
                  id,
                  result: {},
                });
                queueMicrotask(() => {
                  activeReaderCtrl?.enqueue({
                    jsonrpc: "2.0",
                    method: "session/update",
                    params: {
                      sessionId: "s-drop",
                      update: {
                        sessionUpdate: "agent_message_chunk",
                        messageId: "m-drop-1",
                        content: { type: "text", text: "Partial output..." },
                      },
                    },
                  });
                  activeReaderCtrl?.close();
                });
              } else if (promptMode === "transport_error") {
                // Transport errors before RPC ack (after frame write) -> completion is STILL unknown!
                queueMicrotask(() => {
                  activeReaderCtrl?.error(
                    Object.assign(new Error("Socket reset"), {
                      name: "Error",
                    }),
                  );
                });
              } else {
                // Explicit JSON-RPC error response from Agent -> completion is known failed (NOT uncertain)
                activeReaderCtrl?.enqueue({
                  jsonrpc: "2.0",
                  id,
                  error: { code: -32603, message: "Model quota exhausted" },
                });
              }
            }
          },
        });
        return { readable, writable };
      },
    };

    const ctrl = createAcpController({
      connector,
      protocol: 2,
      defaultSession: { cwd: "/workspace" },
    });
    await ctrl.connect();
    const sk = await ctrl.newSession();

    // 1. Mid-turn stream close after partial output -> deliveryUncertain: true!
    ctrl.store.composer.setText(sk, "Mutate production file");
    const dropTurn = ctrl.send(sk);
    await dropTurn.dispatched;
    await expect(dropTurn.settled).rejects.toMatchObject({
      code: "TURN_INTERRUPTED",
      accepted: true,
      completionUnknown: true,
      retryable: false,
    });
    const turnSnap1 = ctrl.store
      .getSessionSnapshot(sk)!
      .turns.find((t) => t.turnId === dropTurn.turnId);
    expect(turnSnap1).toMatchObject({
      status: "failed",
      deliveryUncertain: true,
    });
    expect(
      ctrl.store.composer.getSnapshot(sk).recoverableSubmission,
    ).toBeNull();

    // 2. Reconnect and test transport error right after dispatch (before RPC ack) -> deliveryUncertain: true!
    await ctrl.reconnect({ preserveSessions: true });
    promptMode = "transport_error";
    const errTurn = ctrl.send(sk, [{ type: "text", text: "Second mutation" }]);
    await errTurn.dispatched;
    await expect(errTurn.settled).rejects.toMatchObject({
      accepted: true,
      completionUnknown: true,
      retryable: false,
    });
    const turnSnap2 = ctrl.store
      .getSessionSnapshot(sk)!
      .turns.find((t) => t.turnId === errTurn.turnId);
    expect(turnSnap2).toMatchObject({
      status: "failed",
      deliveryUncertain: true,
    });

    // 3. Reconnect and test explicit JSON-RPC error from Agent -> deliveryUncertain is NOT set!
    await ctrl.reconnect({ preserveSessions: true });
    promptMode = "rpc_error";
    const rpcErrTurn = ctrl.send(sk, [{ type: "text", text: "Known failure" }]);
    await expect(rpcErrTurn.settled).rejects.toMatchObject({
      accepted: true,
      completionUnknown: false,
    });
    const turnSnap3 = ctrl.store
      .getSessionSnapshot(sk)!
      .turns.find((t) => t.turnId === rpcErrTurn.turnId);
    expect(turnSnap3?.status).toBe("failed");
    expect(turnSnap3?.deliveryUncertain).toBeUndefined();

    await ctrl.destroy();
  });
});
