import type { Writable } from "node:stream";
import type { WebSocket } from "ws";

export function forwardBridgeInput(
  socket: WebSocket,
  input: Writable,
  terminate: () => void,
  maxBufferedBytes: number,
): void;
