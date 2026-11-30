import type { SchemeTheme } from './themes';

export interface CollatzTreeRef {
  buildTree: (seed: number, onComplete: () => void) => void;
  followPathDown: (seed: number) => void;
  setExploreMode: (explore: boolean) => void;
  focusOnNode: (id: number) => void;
  recalculateLayout: () => void;
  stopBuilding: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  resetView: () => void;
  exportImage: () => string | null;
}

export type Density = 'low' | 'medium' | 'high';

export interface CollatzNodeMetrics {
  id: number;
  depth: number;
  isMainPath: boolean;
  weight: number;
  radius: number;
  hoveredRadius: number;
  edgeWidth: number;
  depthAlpha: number;
  nodeColor: string;
  sideEdgeColor: string;
}

export interface TopologyNode {
  id: number;
  parent: number | null;
  depth: number;
  isMainPath: boolean;
  weight: number;
}

export function calculateSequence(num: number): number[] {
  const seq: number[] = [];
  let curr = num;
  while (curr > 1) {
    seq.push(curr);
    curr = curr % 2 === 0 ? curr / 2 : curr * 3 + 1;
  }
  seq.push(1);
  return seq;
}

export function computeNodeMetrics(node: CollatzNodeMetrics): void {
  const baseR = 5.0 + Math.log10(node.id) * 3.5 + Math.log10(node.weight || 1) * 2.0;
  const radius = node.isMainPath ? baseR * 1.3 : baseR;
  node.radius = radius;
  node.hoveredRadius = radius * 1.4;
  const w = 0.5 + Math.log10(node.weight || 1) * 1.5;
  node.edgeWidth = node.isMainPath ? w * 2.5 : w;
  node.depthAlpha = Math.max(0.65, 1 - node.depth / 100);
}

export function applyThemeToNode(node: CollatzNodeMetrics, theme: SchemeTheme): void {
  if (node.isMainPath) {
    node.nodeColor = theme.mainNodeColor;
    node.sideEdgeColor = theme.mainEdgeRgba;
  } else {
    const c = theme.getSideNodeColor(node.depth, node.id);
    node.nodeColor = c;
    node.sideEdgeColor = c.replace(')', ', 0.55)').replace('hsl', 'hsla');
  }
}

export function generateCollatzTopology(seed: number, density: Density): TopologyNode[] {
  const pathSeq = calculateSequence(seed).reverse(); // [1, ..., seed]
  const nodeMap = new Map<number, TopologyNode>();
  const ordered: TopologyNode[] = [];

  const root: TopologyNode = {
    id: 1,
    parent: null,
    depth: 0,
    isMainPath: true,
    weight: 1,
  };
  nodeMap.set(1, root);
  ordered.push(root);

  const pushNode = (id: number, parent: TopologyNode, isMainPath: boolean): TopologyNode => {
    const n: TopologyNode = {
      id,
      parent: parent.id,
      depth: parent.depth + 1,
      isMainPath,
      weight: 1,
    };
    nodeMap.set(id, n);
    ordered.push(n);
    return n;
  };

  let branchTips: TopologyNode[] = [];
  const targetNodes =
    density === 'low'
      ? Math.min(300, pathSeq.length * 6)
      : density === 'medium'
        ? Math.min(1000, pathSeq.length * 20)
        : Math.min(2000, pathSeq.length * 40);

  const branchProb = density === 'low' ? 0.12 : density === 'medium' ? 0.28 : 0.45;
  const lowerTrunkSteps = Math.max(14, Math.min(28, Math.floor(pathSeq.length * 0.35)));
  const lowerGrowDepth = Math.max(26, Math.min(48, Math.floor(pathSeq.length * 0.45)));

  // 1. Build main path (boost branching along the lower trunk so the base isn't bare)
  for (let step = 1; step < pathSeq.length; step++) {
    const val = pathSeq[step];
    const prevVal = pathSeq[step - 1];
    const parent = nodeMap.get(prevVal)!;
    const node = pushNode(val, parent, true);

    const c1 = node.id * 2;
    const c2 = (node.id - 1) / 3;

    const effectiveProb =
      step <= lowerTrunkSteps ? Math.min(0.88, branchProb + 0.38) : branchProb;
    const canOdd = node.id > 4 && (node.id - 1) % 3 === 0 && !nodeMap.has(c2);
    const canEven = !nodeMap.has(c1) && Math.random() < effectiveProb;

    if (canOdd || canEven) {
      branchTips.push(node);
    }
  }

  // 2. Sprout side branches (protect lower-depth boughs from being starved by upper-canopy tips)
  let panic = 0;
  while (branchTips.length > 0 && nodeMap.size < targetNodes && panic < 250) {
    const newTips: TopologyNode[] = [];
    for (let i = 0; i < branchTips.length; i++) {
      if (nodeMap.size > targetNodes) break;
      const tip = branchTips[i];
      const isLowerTip = tip.depth <= lowerGrowDepth;

      const t1 = tip.id * 2;
      const t2 = (tip.id - 1) / 3;

      let pushed = false;
      if (!nodeMap.has(t1)) {
        if (Math.random() < (isLowerTip ? 0.9 : 0.78)) {
          newTips.push(pushNode(t1, tip, false));
          pushed = true;
        } else {
          newTips.push(tip);
          pushed = true;
        }
      }
      if (tip.id > 4 && (tip.id - 1) % 3 === 0) {
        if (t2 % 2 !== 0 && t2 > 1 && !nodeMap.has(t2)) {
          if (Math.random() < (isLowerTip ? 0.94 : 0.88)) {
            newTips.push(pushNode(t2, tip, false));
          } else if (!pushed) {
            newTips.push(tip);
          }
        }
      }
    }
    if (newTips.length > 150) {
      const lowerTips: TopologyNode[] = [];
      const upperTips: TopologyNode[] = [];
      for (let i = 0; i < newTips.length; i++) {
        if (newTips[i].depth <= lowerGrowDepth) {
          lowerTips.push(newTips[i]);
        } else {
          upperTips.push(newTips[i]);
        }
      }
      const shufflePick = (arr: TopologyNode[], limit: number) => {
        const count = Math.min(arr.length, limit);
        for (let i = 0; i < count; i++) {
          const j = i + Math.floor(Math.random() * (arr.length - i));
          const tmp = arr[i];
          arr[i] = arr[j];
          arr[j] = tmp;
        }
        arr.length = count;
      };
      // Reserve up to 42 slots for lower-tree boughs so they survive single-file doubling chains
      shufflePick(lowerTips, 42);
      shufflePick(upperTips, 100 - lowerTips.length);
      branchTips = lowerTips.concat(upperTips);
    } else {
      branchTips = newTips;
    }
    panic++;
  }

  // 3. Calculate subtree weights in O(N) via depth buckets
  const buckets: TopologyNode[][] = [];
  let maxDepth = 0;
  for (let i = 0; i < ordered.length; i++) {
    const node = ordered[i];
    if (node.depth > maxDepth) maxDepth = node.depth;
    let bucket = buckets[node.depth];
    if (!bucket) {
      bucket = [];
      buckets[node.depth] = bucket;
    }
    bucket.push(node);
  }
  for (let d = maxDepth; d >= 1; d--) {
    const bucket = buckets[d];
    if (!bucket) continue;
    for (let i = 0; i < bucket.length; i++) {
      const node = bucket[i];
      if (node.parent !== null) {
        const p = nodeMap.get(node.parent);
        if (p) {
          p.weight += node.weight;
        }
      }
    }
  }

  return ordered;
}
