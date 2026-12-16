export interface FrameScheduler {
  schedule(callback: () => void): () => void;
}

export const defaultFrameScheduler: FrameScheduler = {
  schedule(callback) {
    if (typeof requestAnimationFrame === "function") {
      const id = requestAnimationFrame(() => callback());
      return () => cancelAnimationFrame(id);
    }
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) callback();
    });
    return () => {
      cancelled = true;
    };
  },
};
