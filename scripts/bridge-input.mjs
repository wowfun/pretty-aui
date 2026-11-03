import { WebSocket } from "ws";

export function forwardBridgeInput(socket, input, terminate, maxBufferedBytes) {
  input.on("error", () => {
    if (socket.readyState === WebSocket.OPEN)
      socket.close(1011, "OpenCode input failed");
    terminate();
  });
  socket.on("message", (data, binary) => {
    if (binary) {
      socket.close(1003, "ACP requires JSON text frames");
      return;
    }
    const text = data.toString();
    if (Buffer.byteLength(text) + 1 + input.writableLength > maxBufferedBytes) {
      socket.close(1009, "ACP input exceeded the bridge buffer limit");
      terminate();
      return;
    }
    try {
      const value = JSON.parse(text);
      if ((!value || typeof value !== "object") && !Array.isArray(value))
        throw new Error("not an object");
      input.write(`${text}\n`);
    } catch {
      socket.close(1007, "Invalid ACP JSON");
    }
  });
}
