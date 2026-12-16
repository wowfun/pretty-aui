import "./zod-csp-init.js";
import { SessionError } from "@pretty-aui/session/composer";

export const DEFAULT_MAX_MESSAGE_BYTES = 2_097_152; // 2 MiB

export type AcpProtocolVersion = 1 | 2;
export type AcpProtocolPolicy = "auto" | AcpProtocolVersion;

export interface AcpWireStream {
  readonly readable: ReadableStream<unknown>;
  readonly writable: WritableStream<unknown>;
}

export interface AcpConnectorOpenContext {
  readonly protocol: AcpProtocolVersion;
  readonly attempt: number;
  readonly signal: AbortSignal;
}

export interface AcpConnector {
  readonly maxMessageBytes: number;
  open(
    context: AcpConnectorOpenContext,
  ): Promise<AcpWireStream> | AcpWireStream;
}

export interface WebSocketLike {
  readonly readyState: number;
  binaryType?: string;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: { once?: boolean },
  ): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
}

export type WebSocketConstructorLike = new (
  url: string,
  protocols?: string | string[],
) => WebSocketLike;

export interface WebSocketConnectorOptions {
  readonly protocols?: readonly string[];
  readonly maxMessageBytes?: number;
  readonly WebSocket?: WebSocketConstructorLike;
}

export function resolveMaxMessageBytes(value: number | undefined): number {
  if (value === undefined) return DEFAULT_MAX_MESSAGE_BYTES;
  if (!Number.isSafeInteger(value) || value < 256) {
    throw new SessionError(
      "INVALID_CONFIGURATION",
      `Invalid maxMessageBytes: ${String(value)}`,
      { phase: "transport/config" },
    );
  }
  return value;
}

/**
 * Direct raw-frame WebSocket ACP connector:
 * - Rejects binary frames on text JSON-RPC connections.
 * - Enforces `O(1)` frame length admission (`data.length <= maxMessageBytes`) before `JSON.parse`.
 * - Serializes outbound messages once (`JSON.stringify`), checks `json.length <= maxMessageBytes` in `O(1)`, and sends directly over `ws.send`.
 */
export function createWebSocketConnector(
  url: string,
  options: WebSocketConnectorOptions = {},
): AcpConnector {
  const maxMessageBytes = resolveMaxMessageBytes(options.maxMessageBytes);
  const WebSocketCtor =
    options.WebSocket ??
    (globalThis.WebSocket as unknown as WebSocketConstructorLike | undefined);
  if (!WebSocketCtor) {
    throw new SessionError(
      "INVALID_CONFIGURATION",
      "No WebSocket implementation available in globalThis or options.WebSocket",
      { phase: "transport/ws" },
    );
  }

  return {
    maxMessageBytes,
    open({ signal }) {
      const protocols = options.protocols ? [...options.protocols] : [];
      const ws =
        protocols.length > 0
          ? new WebSocketCtor(url, protocols)
          : new WebSocketCtor(url);

      let stopped = false;
      let isOpen = ws.readyState === 1;
      let readableController: ReadableStreamDefaultController<unknown> | null =
        null;
      const openWaiters: {
        resolve: () => void;
        reject: (err: unknown) => void;
      }[] = [];

      const cleanupListeners = (): void => {
        ws.removeEventListener("open", onOpen);
        ws.removeEventListener("message", onMessage);
        ws.removeEventListener("error", onError);
        ws.removeEventListener("close", onClose);
        signal.removeEventListener("abort", onAbort);
      };

      const failAll = (err: unknown, closeSocket: boolean): void => {
        if (stopped) return;
        stopped = true;
        cleanupListeners();
        for (const waiter of openWaiters.splice(0)) {
          waiter.reject(err);
        }
        try {
          readableController?.error(err);
        } catch {
          // Readable may already be closed.
        }
        if (closeSocket) {
          try {
            ws.close(1000);
          } catch {
            // Ignore close errors on broken sockets.
          }
        }
      };

      const closeCleanly = (): void => {
        if (stopped) return;
        stopped = true;
        cleanupListeners();
        for (const waiter of openWaiters.splice(0)) {
          waiter.reject(
            new SessionError("CONNECTION_CLOSED", "WebSocket closed", {
              phase: "transport/ws",
              retryable: true,
            }),
          );
        }
        try {
          readableController?.close();
        } catch {
          // Readable may already be closed.
        }
      };

      const onOpen = (): void => {
        isOpen = true;
        for (const waiter of openWaiters.splice(0)) {
          waiter.resolve();
        }
      };

      const onMessage = (rawEvent: unknown): void => {
        if (stopped) return;
        const data = (rawEvent as { data?: unknown })?.data;
        if (typeof data !== "string") {
          failAll(
            new SessionError(
              "PROTOCOL_VIOLATION",
              "ACP WebSocket rejected unexpected binary frame",
              { phase: "transport/input" },
            ),
            true,
          );
          return;
        }

        if (data.length > maxMessageBytes) {
          failAll(
            new SessionError(
              "PROTOCOL_VIOLATION",
              `ACP WebSocket frame exceeded the ${maxMessageBytes} character input limit`,
              { phase: "transport/input" },
            ),
            true,
          );
          return;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(data);
        } catch (cause) {
          failAll(
            new SessionError(
              "PROTOCOL_VIOLATION",
              "Malformed JSON in ACP WebSocket text frame",
              { cause, phase: "transport/input" },
            ),
            true,
          );
          return;
        }

        readableController?.enqueue(parsed);
      };

      const onError = (): void => {
        failAll(
          new SessionError(
            "CONNECTION_CLOSED",
            "ACP WebSocket transport error",
            {
              phase: "transport/ws",
              retryable: true,
            },
          ),
          true,
        );
      };

      const onClose = (): void => {
        closeCleanly();
      };

      const onAbort = (): void => {
        failAll(
          signal.reason ??
            new SessionError("CONNECTION_CLOSED", "ACP transport aborted", {
              phase: "transport/ws",
              retryable: true,
            }),
          true,
        );
      };

      ws.addEventListener("open", onOpen);
      ws.addEventListener("message", onMessage);
      ws.addEventListener("error", onError);
      ws.addEventListener("close", onClose);
      signal.addEventListener("abort", onAbort, { once: true });

      const waitForOpen = (): Promise<void> => {
        if (stopped) {
          return Promise.reject(
            new SessionError(
              "CONNECTION_CLOSED",
              "ACP WebSocket transport has ended",
              { phase: "transport/output" },
            ),
          );
        }
        if (isOpen || ws.readyState === 1) {
          isOpen = true;
          return Promise.resolve();
        }
        if (ws.readyState >= 2) {
          return Promise.reject(
            new SessionError("CONNECTION_CLOSED", "ACP WebSocket is closed", {
              phase: "transport/output",
            }),
          );
        }
        return new Promise<void>((resolve, reject) => {
          openWaiters.push({ resolve, reject });
        });
      };

      const readable = new ReadableStream<unknown>({
        start(controller) {
          readableController = controller;
          if (signal.aborted) onAbort();
        },
        cancel() {
          closeCleanly();
          try {
            ws.close(1000);
          } catch {
            // Ignore close errors.
          }
        },
      });

      const writable = new WritableStream<unknown>({
        async write(message) {
          if (stopped) {
            throw new SessionError(
              "CONNECTION_CLOSED",
              "ACP WebSocket lifetime has ended",
              {
                phase: "transport/output",
                accepted: false,
                completionUnknown: false,
              },
            );
          }
          let json: string;
          try {
            json = JSON.stringify(message);
          } catch (cause) {
            throw new SessionError(
              "PROTOCOL_VIOLATION",
              "Failed to serialize ACP WebSocket message",
              {
                cause,
                phase: "transport/output",
                accepted: false,
                completionUnknown: false,
              },
            );
          }
          if (json.length > maxMessageBytes) {
            throw new SessionError(
              "PROTOCOL_VIOLATION",
              `ACP WebSocket frame exceeded the ${maxMessageBytes} character output limit`,
              {
                phase: "transport/output",
                accepted: false,
                completionUnknown: false,
              },
            );
          }
          await waitForOpen();
          if (stopped) {
            throw new SessionError(
              "CONNECTION_CLOSED",
              "ACP WebSocket closed before frame send",
              {
                phase: "transport/output",
                accepted: false,
                completionUnknown: false,
              },
            );
          }
          ws.send(json);
        },
        close() {
          closeCleanly();
          try {
            ws.close(1000);
          } catch {
            // Ignore close errors.
          }
        },
        abort(reason) {
          failAll(reason, true);
        },
      });

      return { readable, writable };
    },
  };
}
