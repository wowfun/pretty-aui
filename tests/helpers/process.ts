import {
  execFile,
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { promisify } from "node:util";

export function assertPipedChild(
  child: ChildProcess,
): asserts child is ChildProcessWithoutNullStreams {
  if (!child.stdin || !child.stdout || !child.stderr)
    throw new Error("Expected piped child streams");
}

export function waitForExit(
  child: ChildProcessWithoutNullStreams,
  timeout = 5_000,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.off("exit", exited);
      reject(new Error("Timed out waiting for child process to exit"));
    }, timeout);
    const exited = (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer);
      resolve({ code, signal });
    };
    child.once("exit", exited);
  });
}

export async function stopChild(child: ChildProcessWithoutNullStreams) {
  if (child.exitCode !== null || child.signalCode !== null)
    return waitForExit(child);
  const exited = waitForExit(child, 3_000);
  if (child.connected) child.disconnect();
  else child.kill("SIGTERM");
  try {
    return await exited;
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) {
      if (process.platform === "win32") {
        await promisify(execFile)(
          "taskkill",
          ["/PID", String(child.pid), "/T", "/F"],
          { windowsHide: true },
        );
      } else child.kill("SIGKILL");
      await waitForExit(child);
    }
    throw error;
  }
}
