import {
  DisposeBag,
  getOwnerDocument,
  type Destroyable,
} from "@pretty-aui/core/dom";

export type GraphMode = "compact" | "expanded" | "global";
export type GraphEdgeKind = "link" | "embed";
export type GraphPayloadStatus = "complete" | "partial" | "stats_only";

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
  readonly status?: GraphPayloadStatus;
  readonly partial?: boolean;
  readonly truncated?: boolean;
  readonly currentId?: string;
  readonly current_id?: string;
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
export const GRAPH_HIT_PADDING_PX = 4;

export function computeGraphScreenRadius(
  worldRadius: number,
  scale: number,
): number {
  return worldRadius * Math.sqrt(scale);
}

const GRID_DIM = 16;
const GRID_CELLS = GRID_DIM * GRID_DIM;

export type ValidatedGraphOutcome =
  | {
      readonly status: "complete";
      readonly partial: false;
      readonly currentId: string | null;
      readonly totalNodes: number;
      readonly totalEdges: number;
      readonly nodes: readonly GraphNodeRecord[];
      readonly edges: readonly GraphEdgeRecord[];
    }
  | {
      readonly status: "partial";
      readonly partial: true;
      readonly currentId: string | null;
      readonly totalNodes: number;
      readonly totalEdges: number;
      readonly nodes: readonly GraphNodeRecord[];
      readonly edges: readonly GraphEdgeRecord[];
    }
  | {
      readonly status: "stats_only";
      readonly totalNodes: number | null;
      readonly totalEdges: number | null;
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

function parseSafeNonNegativeInt(
  raw: string | number | undefined,
): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : undefined;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

export function validateGraphPayload(
  payload: GraphPayloadInput,
  scope: "local" | "global",
): ValidatedGraphOutcome {
  const maxNodes =
    scope === "local" ? LOCAL_GRAPH_MAX_NODES : GLOBAL_GRAPH_MAX_NODES;
  const maxEdges =
    scope === "local" ? LOCAL_GRAPH_MAX_EDGES : GLOBAL_GRAPH_MAX_EDGES;

  const declaredNodes = parseSafeNonNegativeInt(
    payload.totalNodes ?? payload.total_nodes,
  );
  const declaredEdges = parseSafeNonNegativeInt(
    payload.totalEdges ?? payload.total_edges,
  );
  const totalNodes = Math.max(
    declaredNodes ?? payload.nodes.length,
    payload.nodes.length,
  );
  const totalEdges = Math.max(
    declaredEdges ?? payload.edges.length,
    payload.edges.length,
  );

  const omitsNodesForSummary =
    payload.nodes.length === 0 &&
    (payload.truncated === true ||
      payload.partial === true ||
      payload.status === "partial" ||
      (declaredNodes !== undefined && declaredNodes > 0) ||
      (declaredEdges !== undefined && declaredEdges > 0));

  if (
    payload.status === "stats_only" ||
    omitsNodesForSummary ||
    payload.nodes.length > maxNodes ||
    payload.edges.length > maxEdges
  ) {
    const hasExplicitTotals =
      declaredNodes !== undefined ||
      declaredEdges !== undefined ||
      payload.nodes.length > 0 ||
      payload.edges.length > 0;
    return {
      status: "stats_only",
      totalNodes: hasExplicitTotals ? totalNodes : null,
      totalEdges: hasExplicitTotals ? totalEdges : null,
    };
  }

  const indexById = new Map<string, number>();
  for (let i = 0; i < payload.nodes.length; i += 1) {
    const n = payload.nodes[i]!;
    if (!n.id || !n.title || !n.url || indexById.has(n.id)) {
      throw new TypeError("Invalid or duplicate graph node");
    }
    if (
      n.degree !== undefined &&
      (!Number.isSafeInteger(n.degree) || n.degree < 0)
    ) {
      throw new TypeError("Invalid graph node degree");
    }
    indexById.set(n.id, i);
  }

  const neighbors = payload.nodes.map(() => new Set<number>());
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
      neighbors[srcIdx]!.add(dstIdx);
      neighbors[dstIdx]!.add(srcIdx);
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
    degree: n.degree ?? neighbors[idx]!.size,
  }));

  const totalEdgeOccurrences = edges.reduce((sum, e) => sum + e.count, 0);
  const isPartial =
    payload.status === "partial" ||
    payload.partial === true ||
    payload.truncated === true ||
    totalNodes > nodes.length ||
    (totalEdges > edges.length && totalEdges > totalEdgeOccurrences);

  const resolvedCurrentId =
    currentId && indexById.has(currentId) ? currentId : null;

  if (isPartial) {
    return {
      status: "partial",
      partial: true,
      currentId: resolvedCurrentId,
      totalNodes,
      totalEdges,
      nodes,
      edges,
    };
  }

  return {
    status: "complete",
    partial: false,
    currentId: resolvedCurrentId,
    totalNodes,
    totalEdges,
    nodes,
    edges,
  };
}

export function parseLocalGraphTemplate(
  template: HTMLTemplateElement,
  currentId: string,
): ValidatedGraphOutcome {
  const declaredNodes = parseSafeNonNegativeInt(template.dataset["totalNodes"]);
  const declaredEdges = parseSafeNonNegativeInt(template.dataset["totalEdges"]);
  const explicitStatus = template.dataset["graphStatus"];
  const isPartialFlag =
    template.dataset["partial"] === "true" ||
    template.dataset["truncated"] === "true" ||
    explicitStatus === "partial";

  if (explicitStatus === "stats_only") {
    return {
      status: "stats_only",
      totalNodes: declaredNodes ?? null,
      totalEdges: declaredEdges ?? null,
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

  if (
    overflow ||
    (nodeEls.length === 0 &&
      (isPartialFlag ||
        (declaredNodes !== undefined && declaredNodes > 0) ||
        (declaredEdges !== undefined && declaredEdges > 0)))
  ) {
    return {
      status: "stats_only",
      totalNodes:
        declaredNodes !== undefined
          ? Math.max(declaredNodes, nodeEls.length)
          : null,
      totalEdges:
        declaredEdges !== undefined
          ? Math.max(declaredEdges, edgeEls.length)
          : null,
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

  return validateGraphPayload(
    {
      currentId,
      partial: isPartialFlag,
      ...(declaredNodes !== undefined ? { totalNodes: declaredNodes } : {}),
      ...(declaredEdges !== undefined ? { totalEdges: declaredEdges } : {}),
      nodes,
      edges,
    },
    "local",
  );
}

export function computeGraphNodeRadius(
  degree: number,
  mode: GraphMode,
): number {
  const minRadius = mode === "compact" ? 3.5 : 5;
  const maxRadius = mode === "compact" ? 17 : 28;
  // Interpolate area. Twenty distinct neighbors gets half the available area increase.
  const fraction = degree / (degree + 20);
  return Math.sqrt(
    minRadius ** 2 + fraction * (maxRadius ** 2 - minRadius ** 2),
  );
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
  setLabelMetrics(widths: readonly number[], height?: number): void;
  resetLayout(nextWidth: number, nextHeight: number): void;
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
  const labelWidths = new Float32Array(nCount);
  const labelOrder = Uint16Array.from(nodes, (_, i) => i);
  const labelShiftX = new Float32Array(nCount);
  const labelShiftY = new Float32Array(nCount);
  let hasLabelWidths = false;
  let labelHeight = 14;

  fx.fill(Number.NaN);
  fy.fill(Number.NaN);

  const ringCount = Math.max(1, nCount - (currentIndex !== -1 ? 1 : 0));
  let ringRadius = Math.max(
    58,
    Math.min(width, height) * (mode === "compact" ? 0.31 : 0.36),
  );

  const initRingPositions = (): void => {
    ringRadius = Math.max(
      58,
      Math.min(width, height) * (mode === "compact" ? 0.31 : 0.36),
    );
    fx.fill(Number.NaN);
    fy.fill(Number.NaN);
    vx.fill(0);
    vy.fill(0);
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
  };
  initRingPositions();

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

  const collisionPad = mode === "compact" ? 12 : 24;
  let chargeStrength = 115;
  let repulsionCutoff = 160;
  let cellSize = 104;
  const updateForceConstants = (): void => {
    const span = Math.min(width, height);
    const embedRest = mode === "compact" ? 56 : Math.max(82, span * 0.14);
    const linkRest = mode === "compact" ? 72 : Math.max(110, span * 0.19);
    for (let e = 0; e < eCount; e += 1) {
      edgeRestLen[e] = edgeKind[e] === 1 ? embedRest : linkRest;
    }
    chargeStrength = mode === "compact" ? 115 : Math.max(240, span * 0.55);
    repulsionCutoff = mode === "compact" ? 160 : Math.max(260, span * 0.52);
    cellSize = Math.max(48, repulsionCutoff * 0.65);
    ringRadius = Math.max(58, span * (mode === "compact" ? 0.31 : 0.36));
  };
  updateForceConstants();
  const alphaMin = 0.005;
  const alphaDecay = 1 - Math.pow(alphaMin, 1 / MAX_SIMULATION_TICKS);
  const velocityDecay = 0.6;

  let alpha = 1;
  let tickCount = 0;
  const transform: GraphTransform = { x: 0, y: 0, scale: 1 };

  const applyLayoutBounds = (start = 0, end = nCount): void => {
    if (mode !== "compact" && !hasLabelWidths) return;
    // Keep space for a centered title without forcing long names onto a single axis.
    const maxReserve = width * 0.42;
    for (let i = start; i < end; i += 1) {
      const pinned = !Number.isNaN(fx[i]!);
      if (pinned && mode !== "compact") continue;
      const curX = x[i]!;
      const curY = y[i]!;
      if (Math.abs(curX - centerX) > 6) {
        labelSide[i] = curX < centerX ? -1 : 1;
      }
      const r = radius[i]!;
      const padX = Math.max(
        r + 4,
        Math.min(maxReserve, labelWidths[i]! / 2 + 4),
      );
      const padY = r + labelHeight + 6;
      const bx =
        padX <= centerX
          ? Math.max(padX, Math.min(width - padX, curX))
          : centerX;
      const by =
        padY <= centerY
          ? Math.max(padY, Math.min(height - padY, curY))
          : centerY;
      if (bx !== curX) vx[i] = 0;
      if (by !== curY) vy[i] = 0;
      x[i] = bx;
      y[i] = by;
      if (pinned) {
        fx[i] = bx;
        fy[i] = by;
      }
    }
  };

  // Sweep by the bottom of each disc. Only the upper title can run into
  // the lower disc, so stagger names when there isn't room side by side.
  const labelTop = (i: number) => y[i]! + radius[i]! + 3;
  const compareTitles = (i: number, j: number) =>
    labelTop(i) - labelTop(j) || i - j;
  const separateTitles = (passes = 12, maxShift = 4): void => {
    if (!hasLabelWidths || nCount < 2) return;
    for (let pass = 0; pass < passes; pass++) {
      let moved = false;
      labelShiftX.fill(0);
      labelShiftY.fill(0);
      labelOrder.sort(compareTitles);
      for (let a = 0; a < nCount; a++) {
        const i = labelOrder[a]!;
        const fixedI = !Number.isNaN(fx[i]!);
        const halfI = labelWidths[i]! / 2;
        for (let b = a + 1; b < nCount && b <= a + MAX_CELL_COMPARISONS; b++) {
          const j = labelOrder[b]!;
          const fixedJ = !Number.isNaN(fx[j]!);
          if (fixedI && fixedJ) continue;
          const dy = labelTop(j) - labelTop(i);
          const discGap = labelHeight + 2 * radius[j]! + 5;
          if (dy >= discGap) continue;
          const dx = Math.abs(x[j]! - x[i]!);
          const titleGap = labelHeight + 1;
          const discWidth = Math.max(halfI, radius[i]!) + radius[j]! + 3;
          const titleWidth = halfI + labelWidths[j]! / 2 + 5;
          const pushX =
            (dy < titleGap ? Math.max(titleWidth, discWidth) : discWidth) - dx;
          const pushY = (dx < discWidth ? discGap : titleGap) - dy;
          if (pushX < 0.1 || pushY < 0.1) continue;
          const share = fixedI || fixedJ ? 1 : 0.5;
          if (pushX < pushY) {
            const delta = (x[i]! < x[j]! ? 1 : -1) * pushX * share;
            if (!fixedI) labelShiftX[i] = labelShiftX[i]! - delta;
            if (!fixedJ) labelShiftX[j] = labelShiftX[j]! + delta;
          } else {
            if (!fixedI) labelShiftY[i] = labelShiftY[i]! - pushY * share;
            if (!fixedJ) labelShiftY[j] = labelShiftY[j]! + pushY * share;
          }
          moved = true;
        }
      }
      if (!moved) break;
      // Bound the total correction, even if many names compete for the same space.
      for (let i = 0; i < nCount; i++) {
        x[i] = x[i]! + Math.max(-maxShift, Math.min(maxShift, labelShiftX[i]!));
        y[i] = y[i]! + Math.max(-maxShift, Math.min(maxShift, labelShiftY[i]!));
      }
      applyLayoutBounds();
    }
  };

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

    // 4. Velocity integration + soft outer halo + centroid centering + layout bounds
    const maxOuterR = Math.max(
      ringRadius * 1.12,
      Math.min(width, height) * 0.41,
    );
    let sumX = 0;
    let sumY = 0;
    for (let i = 0; i < nCount; i += 1) {
      const pinnedX = fx[i]!;
      const pinnedY = fy[i]!;
      if (!Number.isNaN(pinnedX) && !Number.isNaN(pinnedY)) {
        x[i] = pinnedX;
        y[i] = pinnedY;
        vx[i] = 0;
        vy[i] = 0;
        sumX += pinnedX;
        sumY += pinnedY;
        continue;
      }

      vx[i] = vx[i]! * velocityDecay;
      vy[i] = vy[i]! * velocityDecay;
      let nextX = x[i]! + vx[i]!;
      let nextY = y[i]! + vy[i]!;

      // Soft outer halo for all unpinned nodes (contains disconnected islands without compressing interior)
      const dxC = nextX - centerX;
      const dyC = nextY - centerY;
      const distC = Math.hypot(dxC, dyC);
      if (distC > maxOuterR) {
        const pull = ((distC - maxOuterR) / distC) * 0.18 * alpha;
        nextX -= dxC * pull;
        nextY -= dyC * pull;
      }

      x[i] = nextX;
      y[i] = nextY;
      sumX += nextX;
      sumY += nextY;
    }

    if (nCount > 1) {
      const shiftX = (centerX - sumX / nCount) * 0.12 * alpha;
      const shiftY = (centerY - sumY / nCount) * 0.12 * alpha;
      for (let i = 0; i < nCount; i += 1) {
        if (!Number.isNaN(fx[i]!) && !Number.isNaN(fy[i]!)) continue;
        x[i] = x[i]! + shiftX;
        y[i] = y[i]! + shiftY;
      }
    }

    applyLayoutBounds();
    separateTitles(1, 4 * Math.sqrt(alpha));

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
    applyLayoutBounds();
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
      updateForceConstants();
    },
    get height() {
      return height;
    },
    set height(h: number) {
      height = Math.max(64, h);
      centerY = height / 2;
      updateForceConstants();
    },
    setLabelMetrics: (widths: readonly number[], height?: number) => {
      let anyWidth = false;
      let changed = false;
      for (let i = 0; i < nCount; i += 1) {
        const w = Math.fround(widths[i] ?? 0);
        if (labelWidths[i] !== w) changed = true;
        labelWidths[i] = w;
        if (w > 0) anyWidth = true;
      }
      hasLabelWidths = anyWidth;
      if (height !== undefined && height > 0 && labelHeight !== height) {
        changed = true;
        labelHeight = height;
      }
      if (!changed) return;
      applyLayoutBounds();
      separateTitles();
    },
    resetLayout: (nextWidth: number, nextHeight: number) => {
      if (nextWidth <= 0 || nextHeight <= 0) return;
      width = Math.max(64, nextWidth);
      height = Math.max(64, nextHeight);
      centerX = width / 2;
      centerY = height / 2;
      updateForceConstants();
      initRingPositions();
      applyLayoutBounds();
      tickCount = 0;
      alpha = 1;
      if (options.reducedMotion) {
        settleStatic(90);
        applyLayoutBounds();
      }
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
      const clampedW = Math.max(64, nextWidth);
      const clampedH = Math.max(64, nextHeight);
      const dx = (clampedW - width) / 2;
      const dy = (clampedH - height) / 2;
      for (let i = 0; i < nCount; i += 1) {
        x[i] = x[i]! + dx;
        y[i] = y[i]! + dy;
        if (!Number.isNaN(fx[i]!)) fx[i] = fx[i]! + dx;
        if (!Number.isNaN(fy[i]!)) fy[i] = fy[i]! + dy;
      }
      width = clampedW;
      height = clampedH;
      centerX = width / 2;
      centerY = height / 2;
      updateForceConstants();
      applyLayoutBounds();
      separateTitles();
    },
    hitTest: (
      screenX: number,
      screenY: number,
      extraRadius = GRAPH_HIT_PADDING_PX,
    ) => {
      const scale = transform.scale;
      const pad = Math.max(0, extraRadius);
      let bestIdx = -1;
      let bestDistSq = Number.POSITIVE_INFINITY;
      for (let i = nCount - 1; i >= 0; i -= 1) {
        const dx = screenX - worldToScreenX(x[i]!);
        const dy = screenY - worldToScreenY(y[i]!);
        const hitR = computeGraphScreenRadius(radius[i]!, scale) + pad;
        const dSq = dx * dx + dy * dy;
        if (dSq <= hitR * hitR && dSq < bestDistSq) {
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
      applyLayoutBounds(index, index + 1);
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
  reducedMotion?: boolean;
  onStateChange: (paused: boolean, reducedMotion: boolean) => void;
}

export function observeGraphActivity(
  options: GraphActivityObserverOptions,
): Destroyable {
  const { container } = options;
  const doc = getOwnerDocument(container);
  const bag = new DisposeBag();
  const motionPreference =
    options.reducedMotion === undefined
      ? doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)")
      : undefined;
  let inView =
    options.mode !== "compact" || typeof IntersectionObserver === "undefined";

  const evaluate = (): void => {
    const reduced = options.reducedMotion ?? motionPreference?.matches ?? false;
    const paused = bag.isDestroyed || reduced || doc.hidden || !inView;
    container.dataset["graphPaused"] = String(paused);
    options.onStateChange(paused, reduced);
  };

  if (typeof IntersectionObserver !== "undefined") {
    const io = new IntersectionObserver((entries) => {
      inView = entries.some((entry) => entry.isIntersecting);
      evaluate();
    });
    io.observe(container);
    bag.add(() => io.disconnect());
  }

  if (motionPreference?.addEventListener)
    bag.listen(motionPreference, "change", evaluate);
  bag.listen(doc, "visibilitychange", evaluate);
  evaluate();

  return bag;
}

function clampInt(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}
