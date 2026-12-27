import { Position } from '@xyflow/react';
import {
  GRAPH_ENTRY_NODE_ID,
  GRAPH_EXIT_NODE_ID,
  type GraphCanvasNode,
  type GraphEdge,
  type ProxyGraph,
} from '../types';
import { t } from '../i18n';

/**
 * Returns true if adding a reference edge currentGraphId -> candidateId
 * would introduce a cycle in the global ProxyGraph DAG.
 */
export function wouldCreateCycle(
  graphs: ProxyGraph[],
  currentGraphId: string,
  candidateId: string
): boolean {
  if (!candidateId || !currentGraphId) return false;
  if (candidateId === currentGraphId) return true;

  const byId = new Map<string, ProxyGraph>();
  graphs.forEach((g) => byId.set(g.id, g));

  const visited = new Set<string>();
  const stack = [candidateId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (id === currentGraphId) return true;
    if (visited.has(id)) continue;
    visited.add(id);
    const g = byId.get(id);
    if (!g) continue;
    for (const n of g.nodes) {
      if (n.kind === 'graph' && n.targetId && !visited.has(n.targetId)) {
        stack.push(n.targetId);
      }
    }
  }
  return false;
}

/**
 * Checks whether a single ProxyGraph canvas has a valid Entry -> Exit wiring
 * (local check; does not inspect referenced sub-graphs' readiness).
 */
export function inspectGraphWiring(graph: ProxyGraph): {
  ready: boolean;
  reason: string;
  wiredIds: string[];
} {
  if (graph.kind === 'load-balance') {
    const fromEntry = new Set<string>();
    const toExit = new Set<string>();
    for (const e of graph.edges) {
      if (e.source === GRAPH_ENTRY_NODE_ID) fromEntry.add(e.target);
      if (e.target === GRAPH_EXIT_NODE_ID) toExit.add(e.source);
    }
    const wired = graph.nodes.filter((n) => fromEntry.has(n.id) && toExit.has(n.id));
    if (wired.length === 0) {
      return {
        ready: false,
        reason: t('graphUtil.lbNotWired'),
        wiredIds: [],
      };
    }
    if (!wired.some((n) => !n.disabled)) {
      return {
        ready: false,
        reason: t('graphUtil.lbNoEnabled'),
        wiredIds: wired.map((n) => n.id),
      };
    }
    return { ready: true, reason: '', wiredIds: wired.map((n) => n.id) };
  }

  // Chain canvas check
  const nodeById = new Map<string, GraphCanvasNode>();
  graph.nodes.forEach((n) => nodeById.set(n.id, n));

  const outMap = new Map<string, string[]>();
  const inCount = new Map<string, number>();
  for (const e of graph.edges) {
    if (!outMap.has(e.source)) outMap.set(e.source, []);
    outMap.get(e.source)!.push(e.target);
    inCount.set(e.target, (inCount.get(e.target) || 0) + 1);
  }
  for (const [, dsts] of outMap) {
    if (dsts.length > 1) {
      return { ready: false, reason: t('graphUtil.chainNoBranch'), wiredIds: [] };
    }
  }
  for (const [, cnt] of inCount) {
    if (cnt > 1) {
      return { ready: false, reason: t('graphUtil.chainNoMerge'), wiredIds: [] };
    }
  }

  const starts = outMap.get(GRAPH_ENTRY_NODE_ID) || [];
  if (starts.length === 0) {
    return { ready: false, reason: t('graphUtil.chainNoEntry'), wiredIds: [] };
  }

  const visited = new Set<string>();
  const ordered: GraphCanvasNode[] = [];
  let cur = starts[0];
  while (cur !== GRAPH_EXIT_NODE_ID) {
    if (visited.has(cur)) {
      return { ready: false, reason: t('graphUtil.chainCycle'), wiredIds: [] };
    }
    visited.add(cur);
    const node = nodeById.get(cur);
    if (!node) {
      return { ready: false, reason: t('graphUtil.missingTarget'), wiredIds: [] };
    }
    ordered.push(node);
    const nexts = outMap.get(cur) || [];
    if (nexts.length === 0) {
      return {
        ready: false,
        reason: t('graphUtil.chainIncomplete'),
        wiredIds: ordered.map((n) => n.id),
      };
    }
    cur = nexts[0];
  }
  if (!ordered.some((n) => !n.disabled)) {
    return {
      ready: false,
      reason: t('graphUtil.chainNoEnabled'),
      wiredIds: ordered.map((n) => n.id),
    };
  }
  return { ready: true, reason: '', wiredIds: ordered.map((n) => n.id) };
}

/**
 * Checks if adding an edge source -> target in a chain canvas creates an internal cycle.
 */
export function chainEdgeCreatesLoop(
  edges: GraphEdge[],
  source: string,
  target: string
): boolean {
  if (source === target) return true;
  const outMap = new Map<string, string[]>();
  for (const e of edges) {
    if (e.source === source) continue; // existing outgoing from source will be replaced
    if (!outMap.has(e.source)) outMap.set(e.source, []);
    outMap.get(e.source)!.push(e.target);
  }
  const visited = new Set<string>();
  const stack = [target];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === source) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const nexts = outMap.get(cur) || [];
    for (const nx of nexts) stack.push(nx);
  }
  return false;
}

/**
 * Chooses a balanced column count for serpentine Chain layouts so long chains wrap neatly.
 */
export function chainColumnCount(count: number): number {
  if (count <= 4) return Math.max(1, count);
  if (count <= 6) return 3;
  if (count <= 12) return 4;
  return 5;
}

/**
 * Auto-arranges nodes on a ProxyGraph canvas cleanly between Entry and Exit.
 * Chain graphs use an S-shaped serpentine multi-row layout so long chains stay compact.
 */
export function computeAutoLayout(graph: ProxyGraph): {
  nodes: GraphCanvasNode[];
  entryPos: { x: number; y: number };
  exitPos: { x: number; y: number };
} {
  if (graph.kind === 'chain') {
    const wired = inspectGraphWiring(graph).wiredIds;
    const wiredSet = new Set(wired);
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const wiredOrdered = wired.filter((id) => byId.has(id));
    const unwiredOrdered = graph.nodes
      .filter((n) => !wiredSet.has(n.id))
      .sort((a, b) => (a.y || 0) - (b.y || 0) || (a.x || 0) - (b.x || 0))
      .map((n) => n.id);

    const hasWired = wiredOrdered.length > 0;
    const mainSeq = hasWired ? wiredOrdered : unwiredOrdered;
    const extraSeq = hasWired ? unwiredOrdered : [];

    const cols = chainColumnCount(mainSeq.length);
    const startX = 210;
    const startY = 70;
    const colSpacing = 286;
    const rowSpacing = 172;
    const posMap = new Map<string, { x: number; y: number }>();

    mainSeq.forEach((id, idx) => {
      const row = Math.floor(idx / cols);
      const colInRow = idx % cols;
      const col = row % 2 === 0 ? colInRow : cols - 1 - colInRow;
      posMap.set(id, {
        x: startX + col * colSpacing,
        y: startY + row * rowSpacing,
      });
    });

    const totalMainRows = Math.max(1, Math.ceil(mainSeq.length / cols));
    if (extraSeq.length > 0) {
      const extraY = startY + totalMainRows * rowSpacing + 44;
      extraSeq.forEach((id, idx) => {
        const row = Math.floor(idx / cols);
        const col = idx % cols;
        posMap.set(id, {
          x: startX + col * colSpacing,
          y: extraY + row * rowSpacing,
        });
      });
    }

    const nodes = graph.nodes.map((n) => ({
      ...n,
      ...(posMap.get(n.id) || { x: startX, y: startY }),
    }));

    const entryPos = { x: 30, y: startY + 6 };
    let exitPos = { x: startX + colSpacing, y: startY + 6 };
    if (mainSeq.length > 0) {
      const lastIdx = mainSeq.length - 1;
      const lastRow = Math.floor(lastIdx / cols);
      const lastColInRow = lastIdx % cols;
      const lastCol = lastRow % 2 === 0 ? lastColInRow : cols - 1 - lastColInRow;
      if (lastRow % 2 === 0) {
        exitPos = {
          x: startX + (lastCol + 1) * colSpacing + 16,
          y: startY + lastRow * rowSpacing + 6,
        };
      } else {
        exitPos = {
          x: startX + lastCol * colSpacing - 160,
          y: startY + lastRow * rowSpacing + 6,
        };
      }
    }

    return { nodes, entryPos, exitPos };
  }

  // Load-balance layout: balanced grid depending on branch count
  const count = graph.nodes.length;
  const cols = count > 24 ? 4 : count > 8 ? 2 : 1;
  const colSpacing = 270;
  const rowSpacing = 112;
  const rows = Math.max(1, Math.ceil(count / cols));
  const nodes = graph.nodes.map((n, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    return {
      ...n,
      x: 260 + col * colSpacing,
      y: 60 + row * rowSpacing,
    };
  });
  const totalH = Math.max(96, (rows - 1) * rowSpacing + 96);
  const centerY = 60 + totalH / 2 - 42;
  return {
    nodes,
    entryPos: { x: 30, y: centerY },
    exitPos: { x: 260 + cols * colSpacing + 70, y: centerY },
  };
}

/**
 * Computes sensible Entry / Exit port positions relative to existing saved node coordinates.
 */
export function computePortPositionsFromNodes(graph: ProxyGraph): {
  entryPos: { x: number; y: number };
  exitPos: { x: number; y: number };
} {
  if (graph.nodes.length === 0) {
    const def = computeAutoLayout(graph);
    return { entryPos: def.entryPos, exitPos: def.exitPos };
  }
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  if (graph.kind === 'chain') {
    const wired = inspectGraphWiring(graph).wiredIds.filter((id) => byId.has(id));
    if (wired.length === 0) {
      const def = computeAutoLayout(graph);
      return { entryPos: def.entryPos, exitPos: def.exitPos };
    }
    const first = byId.get(wired[0])!;
    const last = byId.get(wired[wired.length - 1])!;
    const entryPos = { x: (first.x || 210) - 160, y: (first.y || 70) + 6 };

    let exitOnLeft = false;
    if (wired.length >= 2) {
      const prev = byId.get(wired[wired.length - 2])!;
      if ((prev.x || 0) > (last.x || 0) + 20) {
        exitOnLeft = true;
      }
    }
    const exitPos = exitOnLeft
      ? { x: (last.x || 210) - 160, y: (last.y || 70) + 6 }
      : { x: (last.x || 210) + 302, y: (last.y || 70) + 6 };
    return { entryPos, exitPos };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const n of graph.nodes) {
    const x = n.x || 0;
    const y = n.y || 0;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x + 248);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y + 96);
  }
  const centerY = (minY + maxY) / 2 - 42;
  return {
    entryPos: { x: minX - 170, y: centerY },
    exitPos: { x: maxX + 90, y: centerY },
  };
}

function oppositePosition(pos: Position): Position {
  switch (pos) {
    case Position.Left:
      return Position.Right;
    case Position.Right:
      return Position.Left;
    case Position.Top:
      return Position.Bottom;
    case Position.Bottom:
      return Position.Top;
  }
}

function vectorToPosition(dx: number, dy: number): Position {
  if (Math.abs(dy) > Math.abs(dx) * 0.85) {
    return dy >= 0 ? Position.Bottom : Position.Top;
  }
  return dx >= 0 ? Position.Right : Position.Left;
}

/**
 * Determines optimal target/source handle orientations for every node in a Chain graph
 * based on neighbor center-to-center geometry (supporting serpentine S-curve turns).
 */
export function computeChainHandleOrientations(
  edges: GraphEdge[],
  posMap: Map<string, { x: number; y: number }>,
  sizeMap: Map<string, { w: number; h: number }>
): Map<string, { targetPosition: Position; sourcePosition: Position }> {
  const centerOf = (id: string): { x: number; y: number } | null => {
    const p = posMap.get(id);
    if (!p) return null;
    const s = sizeMap.get(id) || { w: 216, h: 88 };
    return { x: p.x + s.w / 2, y: p.y + s.h / 2 };
  };

  const inMap = new Map<string, string>();
  const outMap = new Map<string, string>();
  for (const e of edges) {
    inMap.set(e.target, e.source);
    outMap.set(e.source, e.target);
  }

  const result = new Map<string, { targetPosition: Position; sourcePosition: Position }>();
  for (const id of posMap.keys()) {
    const c = centerOf(id);
    let targetPosition: Position = Position.Left;
    let sourcePosition: Position = Position.Right;

    const srcId = inMap.get(id);
    const dstId = outMap.get(id);
    const sc = srcId ? centerOf(srcId) : null;
    const dc = dstId ? centerOf(dstId) : null;

    if (c && sc) {
      targetPosition = vectorToPosition(sc.x - c.x, sc.y - c.y);
    }
    if (c && dc) {
      sourcePosition = vectorToPosition(dc.x - c.x, dc.y - c.y);
    }

    if (sc && !dc) {
      sourcePosition = oppositePosition(targetPosition);
    } else if (!sc && dc) {
      targetPosition = oppositePosition(sourcePosition);
    } else if (sourcePosition === targetPosition) {
      sourcePosition = oppositePosition(targetPosition);
    }

    result.set(id, { targetPosition, sourcePosition });
  }
  return result;
}

/**
 * Generates sequential Entry -> n1 -> n2 -> ... -> Exit edges for a chain canvas,
 * clustering nodes by visual row and following serpentine order (L->R on even rows, R->L on odd rows).
 */
export function buildSequentialChainEdges(nodes: GraphCanvasNode[]): GraphEdge[] {
  if (nodes.length === 0) return [];
  const byY = [...nodes].sort((a, b) => (a.y || 0) - (b.y || 0) || (a.x || 0) - (b.x || 0));
  const rows: GraphCanvasNode[][] = [];
  for (const n of byY) {
    const ny = n.y || 0;
    const lastRow = rows[rows.length - 1];
    if (lastRow && Math.abs(ny - (lastRow[0].y || 0)) <= 90) {
      lastRow.push(n);
    } else {
      rows.push([n]);
    }
  }
  const sorted: GraphCanvasNode[] = [];
  rows.forEach((row, rowIdx) => {
    row.sort((a, b) =>
      rowIdx % 2 === 0 ? (a.x || 0) - (b.x || 0) : (b.x || 0) - (a.x || 0)
    );
    sorted.push(...row);
  });

  const edges: GraphEdge[] = [];
  let prev = GRAPH_ENTRY_NODE_ID;
  sorted.forEach((n, idx) => {
    edges.push({
      id: `e-seq-${idx + 1}-${n.id}`,
      source: prev,
      target: n.id,
    });
    prev = n.id;
  });
  edges.push({
    id: `e-seq-exit-${prev}`,
    source: prev,
    target: GRAPH_EXIT_NODE_ID,
  });
  return edges;
}

/**
 * Counts how many other ProxyGraphs reference each graph ID.
 */
export function countIncomingGraphRefs(graphs: ProxyGraph[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const g of graphs) {
    const seen = new Set<string>();
    for (const n of g.nodes) {
      if (n.kind === 'graph' && n.targetId && n.targetId !== g.id && !seen.has(n.targetId)) {
        seen.add(n.targetId);
        counts[n.targetId] = (counts[n.targetId] || 0) + 1;
      }
    }
  }
  return counts;
}

/**
 * Maps each graph ID to the IDs of other ProxyGraphs that reference it.
 */
export function mapIncomingGraphReferrers(graphs: ProxyGraph[]): Record<string, string[]> {
  const referrers: Record<string, string[]> = {};
  for (const g of graphs) {
    const seen = new Set<string>();
    for (const n of g.nodes) {
      if (n.kind === 'graph' && n.targetId && n.targetId !== g.id && !seen.has(n.targetId)) {
        seen.add(n.targetId);
        (referrers[n.targetId] ||= []).push(g.id);
      }
    }
  }
  return referrers;
}

export interface GraphPreviewItem {
  name: string;
  isGraph: boolean;
  disabled: boolean;
}

export interface GraphPreviewSummary {
  wiredCount: number;
  subGraphCount: number;
  items: GraphPreviewItem[];
  fullText: string;
}

function resolveCanvasNodeName(
  n: GraphCanvasNode,
  proxyMap: Map<string, { name: string }>,
  graphMap: Map<string, ProxyGraph>
): string {
  if (n.label) return n.label;
  if (n.kind === 'graph') return graphMap.get(n.targetId)?.name || t('graphUtil.deletedSubGraph');
  if (n.targetId === 'DIRECT') return 'DIRECT';
  if (n.targetId === 'REJECT') return 'REJECT';
  if (n.targetId.startsWith('sub-pg:')) return n.targetId.split(':').slice(2).join(':') || t('graphUtil.subPolicyGroup');
  if (n.targetId.startsWith('sub-group:')) return t('graphUtil.subNodePool');
  return proxyMap.get(n.targetId)?.name || t('graphUtil.missingNode');
}

/**
 * Generates a compact human-readable topology preview string for graph cards.
 */
export function summarizeGraphTopology(
  graph: ProxyGraph,
  proxyMap: Map<string, { name: string }>,
  graphMap: Map<string, ProxyGraph>
): string {
  const nameOf = (n: GraphCanvasNode) => resolveCanvasNodeName(n, proxyMap, graphMap);

  const wiring = inspectGraphWiring(graph);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const items = wiring.wiredIds
    .map((id) => byId.get(id))
    .filter((n): n is GraphCanvasNode => Boolean(n));

  if (items.length === 0) return t('graphUtil.draftNotWired');
  if (graph.kind === 'chain') {
    const labels = items.map((n) => (n.disabled ? t('graphUtil.skipPrefix', { name: nameOf(n) }) : nameOf(n)));
    return `${t('graphUtil.localEntry')} → ${labels.join(' → ')} → ${t('graphUtil.probeExit')}`;
  }
  const preview = items.slice(0, 3).map(nameOf).join(' | ');
  const suffix = items.length > 3 ? t('graphUtil.totalSuffix', { n: items.length }) : '';
  return `${t('graphUtil.localEntry')} ⇉ [${preview}${suffix}] ⇉ ${t('graphUtil.probeExit')}`;
}

/**
 * Builds structured topology preview metadata for ProxyGraph list cards.
 */
export function describeGraphPreview(
  graph: ProxyGraph,
  proxyMap: Map<string, { name: string }>,
  graphMap: Map<string, ProxyGraph>
): GraphPreviewSummary {
  const wiring = inspectGraphWiring(graph);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const wiredNodes = wiring.wiredIds
    .map((id) => byId.get(id))
    .filter((n): n is GraphCanvasNode => Boolean(n));

  const items: GraphPreviewItem[] = wiredNodes.map((n) => ({
    name: resolveCanvasNodeName(n, proxyMap, graphMap),
    isGraph: n.kind === 'graph',
    disabled: Boolean(n.disabled),
  }));

  return {
    wiredCount: wiredNodes.length,
    subGraphCount: wiredNodes.filter((n) => n.kind === 'graph').length,
    items,
    fullText: summarizeGraphTopology(graph, proxyMap, graphMap),
  };
}
