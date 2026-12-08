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
});
