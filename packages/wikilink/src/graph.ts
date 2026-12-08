import {
  DisposeBag,
  getOwnerDocument,
  prefersReducedMotion,
  type Destroyable,
} from "@pretty-aui/core/dom";

export type GraphMode = "compact" | "expanded" | "global";
export type GraphEdgeKind = "link" | "embed";

export interface GraphNodeInput {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly degree?: number;
}

export interface GraphEdgeInput {
  readonly source: string;
  readonly target: string;
  readonly kind: GraphEdgeKind;
  readonly count?: number;
}

export interface GraphPayloadInput {
  readonly currentId?: string;
  readonly current_id?: string;
  readonly truncated?: boolean;
  readonly totalNodes?: number;
  readonly totalEdges?: number;
  readonly total_nodes?: number;
  readonly total_edges?: number;
  readonly nodes: readonly GraphNodeInput[];
  readonly edges: readonly GraphEdgeInput[];
}

export const LOCAL_GRAPH_MAX_NODES = 32;
export const LOCAL_GRAPH_MAX_EDGES = 64;
export const GLOBAL_GRAPH_MAX_NODES = 250;
export const GLOBAL_GRAPH_MAX_EDGES = 1_000;
export const MAX_CELL_COMPARISONS = 24;
export const MAX_SIMULATION_TICKS = 180;

const GRID_DIM = 16;
const GRID_CELLS = GRID_DIM * GRID_DIM;

export type ValidatedGraphOutcome =
  | {
      readonly status: "ready";
      readonly currentId: string | null;
      readonly nodes: readonly GraphNodeRecord[];
      readonly edges: readonly GraphEdgeRecord[];
    }
  | {
      readonly status: "truncated";
      readonly totalNodes: number;
      readonly totalEdges: number;
    };

export interface GraphNodeRecord {
  readonly index: number;
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly degree: number;
}

export interface GraphEdgeRecord {
  readonly sourceIndex: number;
  readonly targetIndex: number;
  readonly kind: GraphEdgeKind;
  readonly count: number;
}

export function validateGraphPayload(
  payload: GraphPayloadInput,
  scope: "local" | "global",
): ValidatedGraphOutcome {
  const maxNodes =
    scope === "local" ? LOCAL_GRAPH_MAX_NODES : GLOBAL_GRAPH_MAX_NODES;
  const maxEdges =
    scope === "local" ? LOCAL_GRAPH_MAX_EDGES : GLOBAL_GRAPH_MAX_EDGES;

  const declaredNodes =
    payload.totalNodes ?? payload.total_nodes ?? payload.nodes.length;
  const declaredEdges =
    payload.totalEdges ?? payload.total_edges ?? payload.edges.length;

  if (
    payload.truncated === true ||
    payload.nodes.length > maxNodes ||
    payload.edges.length > maxEdges
  ) {
    return {
      status: "truncated",
      totalNodes: Math.max(declaredNodes, payload.nodes.length),
      totalEdges: Math.max(declaredEdges, payload.edges.length),
    };
  }

  const indexById = new Map<string, number>();
  for (let i = 0; i < payload.nodes.length; i += 1) {
    const n = payload.nodes[i]!;
    if (!n.id || !n.title || !n.url || indexById.has(n.id)) {
      throw new TypeError("Invalid or duplicate graph node");
    }
    indexById.set(n.id, i);
  }

  const computedDegrees = new Uint16Array(payload.nodes.length);
  const edges: GraphEdgeRecord[] = [];
  for (const e of payload.edges) {
    const srcIdx = indexById.get(e.source);
    const dstIdx = indexById.get(e.target);
    if (
      srcIdx === undefined ||
      dstIdx === undefined ||
      (e.kind !== "link" && e.kind !== "embed")
    ) {
      throw new TypeError("Graph edge references unknown node or invalid kind");
    }
    const count = e.count ?? 1;
    if (!Number.isSafeInteger(count) || count < 1) {
      throw new TypeError("Invalid graph edge count");
    }
    if (srcIdx !== dstIdx) {
      computedDegrees[srcIdx] = (computedDegrees[srcIdx] ?? 0) + 1;
      computedDegrees[dstIdx] = (computedDegrees[dstIdx] ?? 0) + 1;
    }
    edges.push({
      sourceIndex: srcIdx,
      targetIndex: dstIdx,
      kind: e.kind,
      count,
    });
  }

  const currentId = payload.currentId ?? payload.current_id ?? null;
  if (scope === "local" && (!currentId || !indexById.has(currentId))) {
    throw new TypeError("Local graph missing current note node");
  }

  const nodes: GraphNodeRecord[] = payload.nodes.map((n, idx) => ({
    index: idx,
    id: n.id,
    title: n.title,
    url: n.url,
    degree: n.degree ?? computedDegrees[idx] ?? 0,
  }));

  return {
    status: "ready",
    currentId: currentId && indexById.has(currentId) ? currentId : null,
    nodes,
    edges,
  };
}

export function parseLocalGraphTemplate(
  template: HTMLTemplateElement,
  currentId: string,
): ValidatedGraphOutcome {
  const declaredNodes =
    template.dataset["totalNodes"] !== undefined
      ? Number(template.dataset["totalNodes"])
      : undefined;
  const declaredEdges =
    template.dataset["totalEdges"] !== undefined
      ? Number(template.dataset["totalEdges"])
      : undefined;
  if (
    template.dataset["truncated"] === "true" ||
    (declaredNodes !== undefined && declaredNodes > LOCAL_GRAPH_MAX_NODES) ||
    (declaredEdges !== undefined && declaredEdges > LOCAL_GRAPH_MAX_EDGES)
  ) {
    return {
      status: "truncated",
      totalNodes: declaredNodes ?? LOCAL_GRAPH_MAX_NODES + 1,
      totalEdges: declaredEdges ?? LOCAL_GRAPH_MAX_EDGES + 1,
    };
  }

  const doc = getOwnerDocument(template);
  const walker = doc.createTreeWalker(
    template.content,
    1 /* NodeFilter.SHOW_ELEMENT */,
  );
  const nodeEls: HTMLElement[] = [];
  const edgeEls: HTMLElement[] = [];
  let visited = 0;
  let overflow = false;
  const MAX_VISITED = (LOCAL_GRAPH_MAX_NODES + LOCAL_GRAPH_MAX_EDGES) * 4;

  while (walker.nextNode()) {
    visited += 1;
    const el = walker.currentNode as HTMLElement;
    if (el.hasAttribute("data-graph-node")) {
      nodeEls.push(el);
    } else if (el.hasAttribute("data-graph-edge")) {
      edgeEls.push(el);
    }
    if (
      nodeEls.length > LOCAL_GRAPH_MAX_NODES ||
      edgeEls.length > LOCAL_GRAPH_MAX_EDGES ||
      visited > MAX_VISITED
    ) {
      overflow = true;
      break;
    }
  }

  if (overflow) {
    return {
      status: "truncated",
      totalNodes: Math.max(declaredNodes ?? 0, nodeEls.length),
      totalEdges: Math.max(declaredEdges ?? 0, edgeEls.length),
    };
  }

  const nodes: GraphNodeInput[] = nodeEls.map((el) => {
    const id = el.dataset["nodeId"];
    const title = el.dataset["nodeTitle"];
    const url = el.dataset["nodeUrl"];
    if (!id || !title || !url) {
      throw new TypeError("Invalid local graph node element");
    }
    const rawDeg = el.dataset["nodeDegree"];
    const parsedDeg = rawDeg !== undefined ? Number(rawDeg) : undefined;
    if (
      parsedDeg !== undefined &&
      (!Number.isSafeInteger(parsedDeg) || parsedDeg < 0)
    ) {
      throw new TypeError("Invalid local graph node degree");
    }
    const item: GraphNodeInput =
      parsedDeg !== undefined
        ? { id, title, url, degree: parsedDeg }
        : { id, title, url };
    return item;
  });

  const edges: GraphEdgeInput[] = edgeEls.map((el) => {
    const source = el.dataset["edgeSource"];
    const target = el.dataset["edgeTarget"];
    const kind = el.dataset["edgeKind"];
    const rawCount = el.dataset["edgeCount"];
    if (!source || !target || (kind !== "link" && kind !== "embed")) {
      throw new TypeError("Invalid local graph edge element");
    }
    const count = rawCount !== undefined ? Number(rawCount) : 1;
    if (!Number.isSafeInteger(count) || count < 1) {
      throw new TypeError("Invalid local graph edge count");
    }
    return { source, target, kind, count };
  });

  return validateGraphPayload({ currentId, nodes, edges }, "local");
}

export function computeGraphNodeRadius(
  degree: number,
  mode: GraphMode,
): number {
  const minR = mode === "compact" ? 5 : 7;
  const step = mode === "compact" ? 28 : 56;
  return Math.sqrt(minR * minR + Math.log2(degree + 1) * step);
}

export interface ForceGraphEngineOptions {
  nodes: readonly GraphNodeRecord[];
  edges: readonly GraphEdgeRecord[];
  currentId?: string | null;
  mode?: GraphMode;
  width: number;
  height: number;
  reducedMotion?: boolean;
}

export interface GraphTransform {
  x: number;
  y: number;
  scale: number;
}

export interface ForceGraphEngine {
  readonly mode: GraphMode;
  readonly nodes: readonly GraphNodeRecord[];
  readonly edges: readonly GraphEdgeRecord[];
  readonly currentIndex: number;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  readonly radius: Float32Array;
  readonly labelSide: Int8Array;
  readonly edgeSrc: Uint16Array;
  readonly edgeDst: Uint16Array;
  readonly edgeKind: Uint8Array;
  readonly edgeStrokeWidth: Float32Array;
  readonly transform: GraphTransform;
  readonly tickCount: number;
  readonly alpha: number;
  width: number;
  height: number;
  step(): boolean;
  settleStatic(maxSteps?: number): void;
  reheat(targetAlpha?: number): void;
  resize(nextWidth: number, nextHeight: number): void;
  hitTest(screenX: number, screenY: number, extraRadius?: number): number;
  worldToScreenX(wx: number): number;
  worldToScreenY(wy: number): number;
  screenToWorldX(sx: number): number;
  screenToWorldY(sy: number): number;
  zoomAt(screenX: number, screenY: number, factor: number): void;
  panBy(dx: number, dy: number): void;
  resetTransform(): void;
  shouldConsumeWheel(modifiers: {
    ctrlKey: boolean;
    metaKey: boolean;
  }): boolean;
  pinNode(index: number, worldX: number, worldY: number): void;
  unpinNode(index: number): void;
  isNeighbor(indexA: number, indexB: number): boolean;
}

export function createForceGraphEngine(
  options: ForceGraphEngineOptions,
): ForceGraphEngine {
  const mode: GraphMode = options.mode ?? "compact";
  const nodes = options.nodes;
  const edges = options.edges;
  const nCount = nodes.length;
  const eCount = edges.length;

  let width = Math.max(64, options.width);
  let height = Math.max(64, options.height);
  let centerX = width / 2;
  let centerY = height / 2;

  const currentIndex = options.currentId
    ? nodes.findIndex((n) => n.id === options.currentId)
    : -1;

  // Flat preallocated typed buffers: zero heap allocation during step()
  const x = new Float32Array(nCount);
  const y = new Float32Array(nCount);
  const vx = new Float32Array(nCount);
  const vy = new Float32Array(nCount);
  const fx = new Float32Array(nCount);
  const fy = new Float32Array(nCount);
  const radius = new Float32Array(nCount);
  const labelSide = new Int8Array(nCount);

  fx.fill(Number.NaN);
  fy.fill(Number.NaN);

  const ringCount = Math.max(1, nCount - (currentIndex !== -1 ? 1 : 0));
  const ringRadius = Math.max(
    58,
    Math.min(width, height) * (mode === "compact" ? 0.31 : 0.36),
  );

  for (let i = 0; i < nCount; i += 1) {
    const node = nodes[i]!;
    radius[i] = computeGraphNodeRadius(node.degree, mode);
    if (i === currentIndex) {
      x[i] = centerX;
      y[i] = centerY;
      fx[i] = centerX;
      fy[i] = centerY;
      labelSide[i] = 0;
    } else {
      const offset = currentIndex !== -1 && currentIndex < i ? i - 1 : i;
      const angle = (offset / ringCount) * Math.PI * 2 - Math.PI / 2;
      const cosA = Math.cos(angle);
      x[i] = centerX + cosA * ringRadius;
      y[i] = centerY + Math.sin(angle) * ringRadius;
      labelSide[i] = Math.abs(cosA) < 0.1 ? 0 : cosA < 0 ? -1 : 1;
    }
  }

  const edgeSrc = new Uint16Array(eCount);
  const edgeDst = new Uint16Array(eCount);
  const edgeKind = new Uint8Array(eCount);
  const edgeRestLen = new Float32Array(eCount);
  const edgeStrokeWidth = new Float32Array(eCount);

  for (let e = 0; e < eCount; e += 1) {
    const edge = edges[e]!;
    edgeSrc[e] = edge.sourceIndex;
    edgeDst[e] = edge.targetIndex;
    edgeKind[e] = edge.kind === "embed" ? 1 : 0;
    edgeRestLen[e] =
      edge.kind === "embed"
        ? mode === "compact"
          ? 56
          : 82
        : mode === "compact"
          ? 72
          : 110;
    edgeStrokeWidth[e] = Math.min(1 + Math.log2(edge.count), 4);
  }

  // Flat CSR adjacency table for O(deg) zero-allocation neighbor lookups
  const adjCounts = new Uint16Array(nCount);
  for (let e = 0; e < eCount; e += 1) {
    const u = edgeSrc[e]!;
    const v = edgeDst[e]!;
    if (u !== v) {
      adjCounts[u] = (adjCounts[u] ?? 0) + 1;
      adjCounts[v] = (adjCounts[v] ?? 0) + 1;
    }
  }
  const adjOffsets = new Uint32Array(nCount + 1);
  for (let i = 0; i < nCount; i += 1) {
    adjOffsets[i + 1] = (adjOffsets[i] ?? 0) + (adjCounts[i] ?? 0);
  }
  const adjTargets = new Uint16Array(adjOffsets[nCount] ?? 0);
  const adjWriteCursor = new Uint32Array(adjOffsets);
  for (let e = 0; e < eCount; e += 1) {
    const u = edgeSrc[e]!;
    const v = edgeDst[e]!;
    if (u !== v) {
      const posU = adjWriteCursor[u]!;
      adjTargets[posU] = v;
      adjWriteCursor[u] = posU + 1;
      const posV = adjWriteCursor[v]!;
      adjTargets[posV] = u;
      adjWriteCursor[v] = posV + 1;
    }
  }

  // Preallocated spatial hash grid buffers
  const gridHead = new Int32Array(GRID_CELLS);
  const nodeNext = new Int32Array(nCount);
  const nodeCellX = new Int16Array(nCount);
  const nodeCellY = new Int16Array(nCount);

  const chargeStrength = mode === "compact" ? 115 : 220;
  const collisionPad = mode === "compact" ? 12 : 20;
  const repulsionCutoff = mode === "compact" ? 160 : 240;
  const cellSize = Math.max(48, repulsionCutoff * 0.65);
  const alphaMin = 0.005;
  const alphaDecay = 1 - Math.pow(alphaMin, 1 / MAX_SIMULATION_TICKS);
  const velocityDecay = 0.6;

  let alpha = 1;
  let tickCount = 0;
  const transform: GraphTransform = { x: 0, y: 0, scale: 1 };

  const step = (): boolean => {
    if (nCount === 0 || tickCount >= MAX_SIMULATION_TICKS || alpha < alphaMin) {
      return false;
    }

    tickCount += 1;

    // 1. Populate spatial grid without allocations
    gridHead.fill(-1);
    const halfGrid = GRID_DIM >> 1;
    for (let i = 0; i < nCount; i += 1) {
      const cx = clampInt(
        Math.floor((x[i]! - centerX) / cellSize) + halfGrid,
        0,
        GRID_DIM - 1,
      );
      const cy = clampInt(
        Math.floor((y[i]! - centerY) / cellSize) + halfGrid,
        0,
        GRID_DIM - 1,
      );
      nodeCellX[i] = cx;
      nodeCellY[i] = cy;
      const cellIdx = cy * GRID_DIM + cx;
      nodeNext[i] = gridHead[cellIdx]!;
      gridHead[cellIdx] = i;
    }

    // 2. Bounded-comparison spatial repulsion + collision
    const cutoffSq = repulsionCutoff * repulsionCutoff;
    for (let i = 0; i < nCount; i += 1) {
      const xi = x[i]!;
      const yi = y[i]!;
      const ri = radius[i]! + collisionPad;
      const cx = nodeCellX[i]!;
      const cy = nodeCellY[i]!;
      let nodeComps = 0;

      const minGy = cx >= 0 ? Math.max(0, cy - 1) : 0;
      const maxGy = Math.min(GRID_DIM - 1, cy + 1);
      const minGx = Math.max(0, cx - 1);
      const maxGx = Math.min(GRID_DIM - 1, cx + 1);

      outerCells: for (let gy = minGy; gy <= maxGy; gy += 1) {
        const rowBase = gy * GRID_DIM;
        for (let gx = minGx; gx <= maxGx; gx += 1) {
          let j = gridHead[rowBase + gx]!;
          while (j !== -1) {
            if (j !== i) {
              nodeComps += 1;
              let dx = xi - x[j]!;
              let dy = yi - y[j]!;
              let distSq = dx * dx + dy * dy;
              if (distSq < 1e-4) {
                // Deterministic tiny nudge for coincident nodes (zero Math.random!)
                const angle = ((i * 73 + j * 37) % 360) * (Math.PI / 180);
                dx = Math.cos(angle) * 0.5;
                dy = Math.sin(angle) * 0.5;
                distSq = 0.25;
              }
              if (distSq < cutoffSq) {
                const invDistSq =
                  (alpha * chargeStrength) / Math.max(16, distSq);
                vx[i] = vx[i]! + dx * invDistSq;
                vy[i] = vy[i]! + dy * invDistSq;
              }
              const minSep = ri + radius[j]! + collisionPad * 0.5;
              if (distSq < minSep * minSep) {
                const dist = Math.sqrt(distSq);
                const push = ((minSep - dist) / dist) * 0.35;
                vx[i] = vx[i]! + dx * push;
                vy[i] = vy[i]! + dy * push;
              }
              if (nodeComps >= MAX_CELL_COMPARISONS) {
                break outerCells;
              }
            }
            j = nodeNext[j]!;
          }
        }
      }
    }

    // 3. Spring link forces
    for (let e = 0; e < eCount; e += 1) {
      const u = edgeSrc[e]!;
      const v = edgeDst[e]!;
      if (u === v) continue;
      const dx = x[v]! - x[u]!;
      const dy = y[v]! - y[u]!;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const rest = edgeRestLen[e]!;
      const force = ((dist - rest) / dist) * 0.17 * alpha;
      const fxLink = dx * force;
      const fyLink = dy * force;
      vx[u] = vx[u]! + fxLink;
      vy[u] = vy[u]! + fyLink;
      vx[v] = vx[v]! - fxLink;
      vy[v] = vy[v]! - fyLink;
    }

    // 4. Gentle centering gravity + position integration + compact bounds
    for (let i = 0; i < nCount; i += 1) {
      const pinnedX = fx[i]!;
      const pinnedY = fy[i]!;
      if (!Number.isNaN(pinnedX) && !Number.isNaN(pinnedY)) {
        x[i] = pinnedX;
        y[i] = pinnedY;
        vx[i] = 0;
        vy[i] = 0;
        continue;
      }

      vx[i] = (vx[i]! + (centerX - x[i]!) * 0.03 * alpha) * velocityDecay;
      vy[i] = (vy[i]! + (centerY - y[i]!) * 0.03 * alpha) * velocityDecay;
      let nextX = x[i]! + vx[i]!;
      let nextY = y[i]! + vy[i]!;

      if (mode === "compact") {
        const padX = radius[i]! + 8;
        const padY = radius[i]! + 16;
        if (nextX < padX) {
          nextX = padX;
          vx[i] = 0;
        } else if (nextX > width - padX) {
          nextX = width - padX;
          vx[i] = 0;
        }
        if (nextY < padY) {
          nextY = padY;
          vy[i] = 0;
        } else if (nextY > height - padY) {
          nextY = height - padY;
          vy[i] = 0;
        }
      }

      x[i] = nextX;
      y[i] = nextY;
    }

    alpha += (0 - alpha) * alphaDecay;
    return tickCount < MAX_SIMULATION_TICKS && alpha >= alphaMin;
  };

  const settleStatic = (maxSteps = 90): void => {
    const budget = Math.min(maxSteps, MAX_SIMULATION_TICKS);
    for (let s = 0; s < budget; s += 1) {
      if (!step()) break;
    }
    alpha = 0;
  };

  if (options.reducedMotion) {
    settleStatic(90);
  }

  const worldToScreenX = (wx: number): number =>
    wx * transform.scale + transform.x;
  const worldToScreenY = (wy: number): number =>
    wy * transform.scale + transform.y;
  const screenToWorldX = (sx: number): number =>
    (sx - transform.x) / transform.scale;
  const screenToWorldY = (sy: number): number =>
    (sy - transform.y) / transform.scale;

  return {
    mode,
    nodes,
    edges,
    currentIndex,
    x,
    y,
    vx,
    vy,
    radius,
    labelSide,
    edgeSrc,
    edgeDst,
    edgeKind,
    edgeStrokeWidth,
    transform,
    get tickCount() {
      return tickCount;
    },
    get alpha() {
      return alpha;
    },
    get width() {
      return width;
    },
    set width(w: number) {
      width = Math.max(64, w);
      centerX = width / 2;
    },
    get height() {
      return height;
    },
    set height(h: number) {
      height = Math.max(64, h);
      centerY = height / 2;
    },
    step,
    settleStatic,
    reheat: (targetAlpha = 0.35) => {
      alpha = Math.max(alpha, Math.min(1, targetAlpha));
      if (tickCount >= MAX_SIMULATION_TICKS) {
        tickCount = Math.max(0, MAX_SIMULATION_TICKS - 45);
      }
    },
    resize: (nextWidth: number, nextHeight: number) => {
      if (nextWidth <= 0 || nextHeight <= 0) return;
      const dx = (nextWidth - width) / 2;
      const dy = (nextHeight - height) / 2;
      for (let i = 0; i < nCount; i += 1) {
        x[i] = x[i]! + dx;
        y[i] = y[i]! + dy;
        if (!Number.isNaN(fx[i]!)) fx[i] = fx[i]! + dx;
        if (!Number.isNaN(fy[i]!)) fy[i] = fy[i]! + dy;
      }
      width = nextWidth;
      height = nextHeight;
      centerX = width / 2;
      centerY = height / 2;
    },
    hitTest: (screenX: number, screenY: number, extraRadius = 4) => {
      const wx = screenToWorldX(screenX);
      const wy = screenToWorldY(screenY);
      const worldPad = extraRadius / transform.scale;
      let bestIdx = -1;
      let bestDistSq = Number.POSITIVE_INFINITY;
      for (let i = nCount - 1; i >= 0; i -= 1) {
        const dx = wx - x[i]!;
        const dy = wy - y[i]!;
        const r = radius[i]! + worldPad;
        const dSq = dx * dx + dy * dy;
        if (dSq <= r * r && dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = i;
        }
      }
      return bestIdx;
    },
    worldToScreenX,
    worldToScreenY,
    screenToWorldX,
    screenToWorldY,
    zoomAt: (screenX: number, screenY: number, factor: number) => {
      const nextScale = Math.min(3, Math.max(0.45, transform.scale * factor));
      const wx = screenToWorldX(screenX);
      const wy = screenToWorldY(screenY);
      transform.scale = nextScale;
      transform.x = screenX - wx * nextScale;
      transform.y = screenY - wy * nextScale;
    },
    panBy: (dx: number, dy: number) => {
      transform.x += dx;
      transform.y += dy;
    },
    resetTransform: () => {
      transform.x = 0;
      transform.y = 0;
      transform.scale = 1;
    },
    shouldConsumeWheel: (modifiers) =>
      mode !== "compact" || modifiers.ctrlKey || modifiers.metaKey,
    pinNode: (index: number, worldX: number, worldY: number) => {
      if (index < 0 || index >= nCount) return;
      x[index] = worldX;
      y[index] = worldY;
      fx[index] = worldX;
      fy[index] = worldY;
      vx[index] = 0;
      vy[index] = 0;
    },
    unpinNode: (index: number) => {
      if (index < 0 || index >= nCount || index === currentIndex) return;
      fx[index] = Number.NaN;
      fy[index] = Number.NaN;
    },
    isNeighbor: (indexA: number, indexB: number) => {
      if (indexA === indexB) return true;
      if (indexA < 0 || indexA >= nCount || indexB < 0 || indexB >= nCount) {
        return false;
      }
      const start = adjOffsets[indexA]!;
      const end = adjOffsets[indexA + 1]!;
      for (let k = start; k < end; k += 1) {
        if (adjTargets[k] === indexB) return true;
      }
      return false;
    },
  };
}

export interface GraphActivityObserverOptions {
  container: HTMLElement;
  mode?: GraphMode;
  onStateChange: (paused: boolean) => void;
}

export function observeGraphActivity(
  options: GraphActivityObserverOptions,
): Destroyable {
  const { container } = options;
  const doc = getOwnerDocument(container);
  const bag = new DisposeBag();
  let inView =
    options.mode !== "compact" || typeof IntersectionObserver === "undefined";

  const evaluate = (): void => {
    const paused =
      bag.isDestroyed || prefersReducedMotion(doc) || doc.hidden || !inView;
    container.dataset["graphPaused"] = String(paused);
    options.onStateChange(paused);
  };

  if (typeof IntersectionObserver !== "undefined") {
    const io = new IntersectionObserver((entries) => {
      inView = entries.some((entry) => entry.isIntersecting);
      evaluate();
    });
    io.observe(container);
    bag.add(() => io.disconnect());
  }

  bag.listen(doc, "visibilitychange", evaluate);
  evaluate();

  return bag;
}

function clampInt(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}
