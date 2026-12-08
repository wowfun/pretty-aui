import {
  DisposeBag,
  getOwnerDocument,
  getOwnerWindow,
  prefersReducedMotion,
  setInlineStyle,
  type Destroyable,
} from "@pretty-aui/core/dom";
import { createRovingFocus } from "@pretty-aui/core/focus";
import {
  createForceGraphEngine,
  observeGraphActivity,
  parseLocalGraphTemplate,
  validateGraphPayload,
  type GraphMode,
  type GraphPayloadInput,
  type ValidatedGraphOutcome,
} from "@pretty-aui/wikilink/graph";

export interface RelationshipGraphLabels {
  readonly title?: string;
  readonly summary?: string;
  readonly nodeAria?: string;
  readonly truncated?: string;
  readonly unavailable?: string;
}

export interface MountRelationshipGraphOptions {
  readonly container: HTMLElement;
  readonly payload?: GraphPayloadInput;
  readonly template?: HTMLTemplateElement | null;
  readonly currentId?: string;
  readonly scope?: "local" | "global";
  readonly mode?: GraphMode;
  readonly labels?: RelationshipGraphLabels;
  readonly onNavigate?: (
    url: string,
    nodeId: string,
    event: MouseEvent,
  ) => void;
}

export interface MountedRelationshipGraph extends Destroyable {
  readonly status: "ready" | "truncated" | "error";
  redraw(): void;
}

export function mountRelationshipGraph(
  options: MountRelationshipGraphOptions,
): MountedRelationshipGraph {
  const { container } = options;
  const doc = getOwnerDocument(container);
  const win = getOwnerWindow(container);
  const bag = new DisposeBag();

  const mode: GraphMode =
    options.mode ??
    (container.dataset["graphMode"] === "expanded" ||
    container.dataset["graphMode"] === "global"
      ? container.dataset["graphMode"]
      : "compact");
  const scope = options.scope ?? (mode === "global" ? "global" : "local");
  container.classList.add("aui-root", "aui-graph");
  container.dataset["graphMode"] = mode;

  const statusEl =
    container.querySelector<HTMLElement>("[data-graph-status]") ??
    (() => {
      const p = doc.createElement("p");
      p.className = "aui-graph__status";
      p.dataset["graphStatus"] = "";
      container.appendChild(p);
      return p;
    })();

  let outcome: ValidatedGraphOutcome;
  try {
    if (options.payload) {
      outcome = validateGraphPayload(options.payload, scope);
    } else {
      const tpl =
        options.template ??
        container.querySelector<HTMLTemplateElement>(
          "template[data-local-graph-data]",
        );
      const currentId =
        options.currentId ?? container.dataset["currentNoteId"] ?? "";
      if (!tpl || !currentId) {
        throw new TypeError("Missing graph payload or template");
      }
      outcome = parseLocalGraphTemplate(tpl, currentId);
    }
  } catch {
    container.dataset["graphError"] = "true";
    statusEl.textContent =
      options.labels?.unavailable ??
      "Graph unavailable. Use the linked notes list.";
    return {
      status: "error",
      redraw: () => undefined,
      destroy: () => bag.destroy(),
    };
  }

  if (outcome.status === "truncated") {
    container.dataset["graphBoundedFallback"] = "true";
    container.dataset["graphReady"] = "fallback";
    statusEl.textContent = (
      options.labels?.truncated ??
      "Graph truncated ({notes} notes, {relations} relations). Use local graphs or search."
    )
      .replace("{notes}", String(outcome.totalNodes))
      .replace("{relations}", String(outcome.totalEdges));
    return {
      status: "truncated",
      redraw: () => undefined,
      destroy: () => bag.destroy(),
    };
  }

  // Remove any previous canvas stage while keeping server-rendered <details data-graph-fallback> untouched!
  container.querySelector("[data-graph-stage]")?.remove();
  const stage = doc.createElement("div");
  stage.dataset["graphStage"] = "";
  setInlineStyle(stage, "position", "relative");
  setInlineStyle(stage, "width", "100%");
  setInlineStyle(stage, "height", `${mode === "compact" ? 210 : 440}px`);

  const canvas = doc.createElement("canvas");
  canvas.className = "aui-graph__canvas";
  canvas.setAttribute("aria-hidden", "true");

  const overlay = doc.createElement("div");
  overlay.className = "aui-graph__overlay";
  overlay.setAttribute("role", "group");
  overlay.setAttribute(
    "aria-label",
    options.labels?.title ?? "Note relationship graph",
  );

  stage.append(canvas, overlay);
  container.prepend(stage);

  const width = stage.clientWidth || (mode === "compact" ? 220 : 640);
  const height = stage.clientHeight || (mode === "compact" ? 210 : 440);
  const reduced = prefersReducedMotion(doc);

  const engine = createForceGraphEngine({
    nodes: outcome.nodes,
    edges: outcome.edges,
    currentId: outcome.currentId,
    mode,
    width,
    height,
    reducedMotion: reduced,
  });

  // Build accessible semantic link overlay with roving focus
  const isLocal = mode !== "global";
  const linkEls: HTMLElement[] = [];
  const nodeAriaTpl = options.labels?.nodeAria ?? "{title}, {count} relations";

  for (const node of engine.nodes) {
    const isCurrentLocal = isLocal && node.id === outcome.currentId;
    const el = doc.createElement(isCurrentLocal ? "span" : "a");
    el.className = "aui-graph__node-link";
    el.dataset["nodeId"] = node.id;
    el.setAttribute(
      "aria-label",
      nodeAriaTpl
        .replace("{title}", node.title)
        .replace("{count}", String(node.degree)),
    );
    if (node.id === outcome.currentId) {
      el.setAttribute("aria-current", "page");
    }
    if (el instanceof win.HTMLAnchorElement) {
      el.href = node.url;
      el.dataset["rovingItem"] = "";
      bag.listen(el, "click", (ev: MouseEvent) => {
        if (options.onNavigate) {
          ev.preventDefault();
          options.onNavigate(node.url, node.id, ev);
        }
      });
    }
    bag.listen(el, "focus", () => {
      hoveredIndex = node.index;
      draw();
    });
    bag.listen(el, "blur", () => {
      if (hoveredIndex === node.index) {
        hoveredIndex = -1;
        draw();
      }
    });
    linkEls.push(el);
    overlay.appendChild(el);
  }

  bag.add(
    createRovingFocus({
      container: overlay,
      itemSelector: "a[data-roving-item]",
      orientation: "both",
    }),
  );

  // Rank top-6 degree nodes for compact dense label culling
  const topLabelSet = new Set(
    [...engine.nodes]
      .sort((a, b) => b.degree - a.degree || a.id.localeCompare(b.id))
      .slice(0, 6)
      .map((n) => n.index),
  );

  let hoveredIndex = -1;
  let rafId: number | null = null;
  let activityPaused = false;

  const syncCanvasResolution = (): CanvasRenderingContext2D | null => {
    const dpr = Math.min(2, win.devicePixelRatio || 1);
    const targetW = Math.max(1, Math.round(engine.width * dpr));
    const targetH = Math.max(1, Math.round(engine.height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx =
      typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    return ctx;
  };

  const syncOverlayPositions = (): void => {
    for (let i = 0; i < linkEls.length; i += 1) {
      const el = linkEls[i]!;
      const sx = Math.round(engine.worldToScreenX(engine.x[i]!));
      const sy = Math.round(engine.worldToScreenY(engine.y[i]!));
      setInlineStyle(el, "left", `${sx}px`);
      setInlineStyle(el, "top", `${sy}px`);
    }
  };

  const draw = (): void => {
    const ctx = syncCanvasResolution();
    if (!ctx) {
      syncOverlayPositions();
      return;
    }

    const styles = win.getComputedStyle(container);
    const fg = styles.getPropertyValue("--aui-fg").trim() || "#0f172a";
    const muted = styles.getPropertyValue("--aui-fg-muted").trim() || "#64748b";
    const border =
      styles.getPropertyValue("--aui-border-strong").trim() || "#cbd5e1";
    const accent =
      styles.getPropertyValue("--aui-focus-ring").trim() || "#2563eb";

    ctx.clearRect(0, 0, engine.width, engine.height);

    // 1. Edges
    const eCount = engine.edges.length;
    for (let e = 0; e < eCount; e += 1) {
      const u = engine.edgeSrc[e]!;
      const v = engine.edgeDst[e]!;
      const dimmed =
        hoveredIndex !== -1 && u !== hoveredIndex && v !== hoveredIndex;
      ctx.save();
      ctx.globalAlpha = dimmed ? 0.18 : 0.72;
      ctx.strokeStyle = border;
      ctx.lineWidth = engine.edgeStrokeWidth[e]!;
      if (engine.edgeKind[e] === 1) {
        ctx.setLineDash([4, 4]);
      }
      ctx.beginPath();
      ctx.moveTo(
        engine.worldToScreenX(engine.x[u]!),
        engine.worldToScreenY(engine.y[u]!),
      );
      ctx.lineTo(
        engine.worldToScreenX(engine.x[v]!),
        engine.worldToScreenY(engine.y[v]!),
      );
      ctx.stroke();
      ctx.restore();
    }

    // 2. Nodes
    const nCount = engine.nodes.length;
    for (let i = 0; i < nCount; i += 1) {
      const sx = engine.worldToScreenX(engine.x[i]!);
      const sy = engine.worldToScreenY(engine.y[i]!);
      const r = engine.radius[i]! * Math.sqrt(engine.transform.scale);
      const dimmed = hoveredIndex !== -1 && !engine.isNeighbor(hoveredIndex, i);
      ctx.save();
      ctx.globalAlpha = dimmed ? 0.22 : 1;
      ctx.fillStyle =
        i === engine.currentIndex || i === hoveredIndex ? accent : fg;
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 3. Collision-culled node labels
    ctx.save();
    ctx.font = `12px ${styles.fontFamily || "sans-serif"}`;
    ctx.textBaseline = "middle";
    const placedBoxes: { l: number; r: number; t: number; b: number }[] = [];

    for (let i = 0; i < nCount; i += 1) {
      const alwaysShow =
        i === hoveredIndex ||
        i === engine.currentIndex ||
        nCount <= 12 ||
        topLabelSet.has(i);
      if (!alwaysShow) continue;
      if (hoveredIndex !== -1 && !engine.isNeighbor(hoveredIndex, i)) continue;

      const node = engine.nodes[i]!;
      const maxChars = mode === "compact" ? 26 : 38;
      const text =
        node.title.length > maxChars
          ? `${node.title.slice(0, maxChars - 1)}…`
          : node.title;
      const sx = engine.worldToScreenX(engine.x[i]!);
      const sy = engine.worldToScreenY(engine.y[i]!);
      const r = engine.radius[i]! * Math.sqrt(engine.transform.scale) + 5;
      const w = text.length * 6.5;
      const lx = sx + r + w > engine.width - 4 ? sx - r - w : sx + r;
      const box = { l: lx - 2, r: lx + w + 2, t: sy - 7, b: sy + 7 };

      if (
        i !== hoveredIndex &&
        i !== engine.currentIndex &&
        placedBoxes.some(
          (o) => box.l < o.r && box.r > o.l && box.t < o.b && box.b > o.t,
        )
      ) {
        continue;
      }
      placedBoxes.push(box);
      ctx.fillStyle = i === engine.currentIndex ? fg : muted;
      ctx.fillText(text, lx, sy);
    }
    ctx.restore();
  };

  const cancelRaf = (): void => {
    if (rafId !== null) {
      win.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const loop = (): void => {
    rafId = null;
    if (bag.isDestroyed || activityPaused) return;
    const stillRunning = engine.step();
    draw();
    if (stillRunning) {
      rafId = win.requestAnimationFrame(loop);
    } else {
      syncOverlayPositions();
    }
  };

  const ensureLoop = (): void => {
    if (
      !bag.isDestroyed &&
      !activityPaused &&
      !reduced &&
      rafId === null &&
      typeof win.requestAnimationFrame === "function"
    ) {
      rafId = win.requestAnimationFrame(loop);
    }
  };

  bag.add(cancelRaf);

  // Pointer drag, hover hit-test, pan, and wheel zoom
  let dragState: {
    pointerId: number;
    nodeIndex: number;
    startX: number;
    startY: number;
    moved: boolean;
  } | null = null;

  const canvasCoords = (ev: PointerEvent | WheelEvent): [number, number] => {
    const rect = canvas.getBoundingClientRect();
    return [ev.clientX - rect.left, ev.clientY - rect.top];
  };

  bag.listen(canvas, "pointermove", (ev: PointerEvent) => {
    const [sx, sy] = canvasCoords(ev);
    if (dragState && dragState.pointerId === ev.pointerId) {
      const dx = sx - dragState.startX;
      const dy = sy - dragState.startY;
      if (Math.hypot(dx, dy) > 4) dragState.moved = true;
      if (dragState.nodeIndex !== -1) {
        engine.pinNode(
          dragState.nodeIndex,
          engine.screenToWorldX(sx),
          engine.screenToWorldY(sy),
        );
        engine.reheat(0.25);
        if (reduced) {
          draw();
          syncOverlayPositions();
        } else {
          ensureLoop();
        }
      } else if (mode !== "compact" || ev.pointerType === "mouse") {
        engine.panBy(dx, dy);
        dragState.startX = sx;
        dragState.startY = sy;
        draw();
        syncOverlayPositions();
      }
      return;
    }

    const hit = engine.hitTest(sx, sy);
    if (hit !== hoveredIndex) {
      hoveredIndex = hit;
      setInlineStyle(canvas, "cursor", hit !== -1 ? "pointer" : null);
      draw();
    }
  });

  bag.listen(canvas, "pointerleave", () => {
    if (!dragState && hoveredIndex !== -1) {
      hoveredIndex = -1;
      setInlineStyle(canvas, "cursor", null);
      draw();
    }
  });

  bag.listen(canvas, "pointerdown", (ev: PointerEvent) => {
    if (ev.button !== 0) return;
    if (mode === "compact" && ev.pointerType === "touch") return;
    const [sx, sy] = canvasCoords(ev);
    const hit = engine.hitTest(sx, sy);
    const draggableNode =
      hit !== -1 && !(isLocal && hit === engine.currentIndex) ? hit : -1;
    dragState = {
      pointerId: ev.pointerId,
      nodeIndex: draggableNode,
      startX: sx,
      startY: sy,
      moved: false,
    };
    canvas.setPointerCapture?.(ev.pointerId);
  });

  bag.listen(canvas, "pointerup", (ev: PointerEvent) => {
    if (!dragState || dragState.pointerId !== ev.pointerId) return;
    const ended = dragState;
    dragState = null;
    if (ended.nodeIndex !== -1) {
      engine.unpinNode(ended.nodeIndex);
      if (!ended.moved) {
        const node = engine.nodes[ended.nodeIndex];
        if (node && !(isLocal && ended.nodeIndex === engine.currentIndex)) {
          linkEls[ended.nodeIndex]?.click();
        }
      }
    }
    syncOverlayPositions();
  });

  bag.listen(
    canvas,
    "wheel",
    (ev: WheelEvent) => {
      if (
        !engine.shouldConsumeWheel({
          ctrlKey: ev.ctrlKey,
          metaKey: ev.metaKey,
        })
      ) {
        return;
      }
      ev.preventDefault();
      const [sx, sy] = canvasCoords(ev);
      const factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
      engine.zoomAt(sx, sy, factor);
      container.dataset["graphScale"] = String(
        Math.round(engine.transform.scale * 100) / 100,
      );
      draw();
      syncOverlayPositions();
    },
    { passive: false },
  );

  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => {
      const nextW = stage.clientWidth;
      const nextH = stage.clientHeight;
      if (
        nextW > 0 &&
        nextH > 0 &&
        (Math.abs(nextW - engine.width) >= 1 ||
          Math.abs(nextH - engine.height) >= 1)
      ) {
        engine.resize(nextW, nextH);
        draw();
        syncOverlayPositions();
      }
    });
    ro.observe(stage);
    bag.add(() => ro.disconnect());
  }

  bag.add(
    observeGraphActivity({
      container,
      mode,
      onStateChange: (paused) => {
        activityPaused = paused;
        if (paused) cancelRaf();
        else ensureLoop();
      },
    }),
  );

  statusEl.textContent = (
    options.labels?.summary ?? "{notes} notes and {relations} relations."
  )
    .replace("{notes}", String(engine.nodes.length))
    .replace("{relations}", String(engine.edges.length));
  container.dataset["graphReady"] = "true";

  draw();
  syncOverlayPositions();
  ensureLoop();

  return {
    status: "ready",
    redraw: () => {
      draw();
      syncOverlayPositions();
    },
    destroy: () => {
      container.dataset["graphDisposed"] = "true";
      bag.destroy();
    },
  };
}
