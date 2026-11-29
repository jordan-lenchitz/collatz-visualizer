import type { Density } from './collatzGraph';

export type TreeShape3D = 'canopy' | 'coral';

export interface LayoutNode3D {
  id: number;
  parent: number | null;
  depth: number;
  isMainPath: boolean;
  weight: number;
  targetX: number;
  targetY: number;
  targetZ: number;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function rotateAroundAxis(v: Vec3, axis: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const dot = v.x * axis.x + v.y * axis.y + v.z * axis.z;
  const cx = cross(axis, v);
  return {
    x: v.x * c + cx.x * s + axis.x * dot * (1 - c),
    y: v.y * c + cx.y * s + axis.y * dot * (1 - c),
    z: v.z * c + cx.z * s + axis.z * dot * (1 - c),
  };
}

function buildChildrenMap<T extends LayoutNode3D>(nodes: Map<number, T>): Map<number, T[]> {
  const childrenOf = new Map<number, T[]>();
  for (const node of nodes.values()) {
    if (node.parent !== null) {
      let list = childrenOf.get(node.parent);
      if (!list) {
        list = [];
        childrenOf.set(node.parent, list);
      }
      list.push(node);
    }
  }
  // Sort deterministically: even child (2n) first, odd child second
  for (const list of childrenOf.values()) {
    if (list.length > 1) {
      list.sort((a, b) => (a.id % 2) - (b.id % 2));
    }
  }
  return childrenOf;
}

/**
 * Conical / Canopy 3D Tree Layout:
 * - Y grows upward with Collatz depth (steps to 1)
 * - Every subtree owns a non-overlapping angular wedge around the Y axis,
 *   allocated sublinearly by subtree weight so both major limbs and delicate
 *   side branches remain open and readable from any 360° orbit angle.
 */
function computeCanopyLayout<T extends LayoutNode3D>(
  nodes: Map<number, T>,
  childrenOf: Map<number, T[]>,
  density: Density
): void {
  const root = nodes.get(1);
  if (!root) return;

  const stepY = density === 'high' ? 4.8 : density === 'medium' ? 5.6 : 6.5;
  const radialScale = density === 'high' ? 5.2 : density === 'medium' ? 6.2 : 7.2;

  // Find initial unbranched stem depth (1 -> 2 -> 4 -> 8 -> 16)
  let stemDepth = 0;
  let stemCurr: T | undefined = root;
  while (stemCurr) {
    const kids = childrenOf.get(stemCurr.id);
    if (!kids || kids.length !== 1) {
      stemDepth = stemCurr.depth;
      break;
    }
    stemCurr = kids[0];
  }

  // Precompute sublinear angular weights bottom-up
  const allocWeight = new Map<number, number>();
  const postOrder: T[] = [];
  const stack: T[] = [root];
  while (stack.length > 0) {
    const n = stack.pop()!;
    postOrder.push(n);
    const kids = childrenOf.get(n.id);
    if (kids) {
      for (let i = 0; i < kids.length; i++) stack.push(kids[i]);
    }
  }
  for (let i = postOrder.length - 1; i >= 0; i--) {
    const n = postOrder[i];
    const kids = childrenOf.get(n.id);
    if (!kids || kids.length === 0) {
      allocWeight.set(n.id, 1);
    } else {
      let sum = 0;
      for (let j = 0; j < kids.length; j++) {
        sum += allocWeight.get(kids[j].id) || 1;
      }
      allocWeight.set(n.id, Math.pow(sum, 0.92));
    }
  }

  interface Frame {
    node: T;
    thetaStart: number;
    thetaEnd: number;
    forkCount: number;
  }

  const queue: Frame[] = [
    {
      node: root,
      thetaStart: 0,
      thetaEnd: Math.PI * 2,
      forkCount: 0,
    },
  ];

  while (queue.length > 0) {
    const { node, thetaStart, thetaEnd, forkCount } = queue.pop()!;
    const theta = (thetaStart + thetaEnd) * 0.5;
    const effectiveDepth = Math.max(0, node.depth - stemDepth);

    let radius = 0;
    if (node.depth > stemDepth) {
      // Gentle fountain-like flare: widens smoothly with depth and fork count
      const forkBoost = 1 + Math.min(forkCount, 8) * 0.08;
      radius = radialScale * Math.pow(effectiveDepth, 0.72) * forkBoost;
      // Keep main path subtly elevated toward the inner core of the canopy
      if (node.isMainPath) {
        radius *= 0.72;
      }
    } else if (node.depth > 0) {
      // Subtle organic curve along the initial stem
      radius = node.depth * 0.4;
    }

    // Subtle helical twist with depth so vertical columns read organically in 3D
    const twist = effectiveDepth * 0.025;
    const angle = theta + twist;

    node.targetX = Math.cos(angle) * radius;
    node.targetY = node.depth * stepY;
    node.targetZ = Math.sin(angle) * radius;

    const kids = childrenOf.get(node.id);
    if (!kids || kids.length === 0) continue;

    if (kids.length === 1) {
      queue.push({
        node: kids[0],
        thetaStart,
        thetaEnd,
        forkCount,
      });
    } else {
      let totalW = 0;
      for (let i = 0; i < kids.length; i++) {
        totalW += allocWeight.get(kids[i].id) || 1;
      }
      let cursor = thetaStart;
      const span = thetaEnd - thetaStart;
      // Rotate child split phase slightly per depth for richer 3D symmetry
      const phaseFlip = node.depth % 2 === 1;
      const orderedKids = phaseFlip ? [...kids].reverse() : kids;
      for (let i = 0; i < orderedKids.length; i++) {
        const kid = orderedKids[i];
        const share = ((allocWeight.get(kid.id) || 1) / totalW) * span;
        queue.push({
          node: kid,
          thetaStart: cursor,
          thetaEnd: cursor + share,
          forkCount: forkCount + 1,
        });
        cursor += share;
      }
    }
  }
}

/**
 * Organic 3D Collatz Coral Layout:
 * - Extends classic parity-driven Collatz coral into 3D using an orthonormal
 *   turtle frame (dir, right, binormal).
 * - Even predecessors (2n) sweep gently forward with a subtle helical roll.
 * - Odd predecessors ((n-1)/3) pitch outward and counter-twist into 3D space.
 */
function computeCoralLayout<T extends LayoutNode3D>(
  nodes: Map<number, T>,
  childrenOf: Map<number, T[]>,
  density: Density
): void {
  const root = nodes.get(1);
  if (!root) return;

  const baseStep = density === 'high' ? 8.2 : density === 'medium' ? 9.4 : 10.6;

  interface TurtleFrame {
    node: T;
    pos: Vec3;
    dir: Vec3;
    right: Vec3;
    binormal: Vec3;
  }

  root.targetX = 0;
  root.targetY = 0;
  root.targetZ = 0;

  const stack: TurtleFrame[] = [
    {
      node: root,
      pos: { x: 0, y: 0, z: 0 },
      dir: { x: 0, y: 1, z: 0 },
      right: { x: 1, y: 0, z: 0 },
      binormal: { x: 0, y: 0, z: 1 },
    },
  ];

  while (stack.length > 0) {
    const { node, pos, dir, right, binormal } = stack.pop()!;
    const kids = childrenOf.get(node.id);
    if (!kids || kids.length === 0) continue;

    for (let i = 0; i < kids.length; i++) {
      const child = kids[i];
      const isEvenChild = child.id === node.id * 2;

      let nextDir = dir;
      let nextRight = right;

      if (isEvenChild) {
        // Gentle forward sweep + subtle helical twist
        const pitch = 0.145;
        const roll = 0.21;
        nextDir = rotateAroundAxis(nextDir, binormal, pitch);
        nextRight = rotateAroundAxis(nextRight, binormal, pitch);
        nextRight = rotateAroundAxis(nextRight, nextDir, roll);
      } else {
        // Sharper counter-bend + 3D dihedral yaw/roll flare
        const pitch = -0.36;
        const yaw = 0.28 * (child.depth % 2 === 0 ? 1 : -1);
        const roll = -0.52;

        nextDir = rotateAroundAxis(nextDir, binormal, pitch);
        nextRight = rotateAroundAxis(nextRight, binormal, pitch);
        nextDir = rotateAroundAxis(nextDir, nextRight, yaw);
        nextRight = rotateAroundAxis(nextRight, nextDir, roll);
      }

      // Gentle upward buoyancy keeps the reef growing gracefully skyward
      const buoyancy = isEvenChild ? 0.018 : 0.012;
      nextDir = normalize({
        x: nextDir.x,
        y: nextDir.y + buoyancy,
        z: nextDir.z,
      });
      const nextBinormal = normalize(cross(nextDir, nextRight));
      nextRight = normalize(cross(nextBinormal, nextDir));

      // Slight taper with depth for delicate outer coral tips
      const stepLen = baseStep * (0.58 + 0.42 * Math.exp(-child.depth / 85));
      const nextPos: Vec3 = {
        x: pos.x + nextDir.x * stepLen,
        y: pos.y + nextDir.y * stepLen,
        z: pos.z + nextDir.z * stepLen,
      };

      child.targetX = nextPos.x;
      child.targetY = nextPos.y;
      child.targetZ = nextPos.z;

      stack.push({
        node: child,
        pos: nextPos,
        dir: nextDir,
        right: nextRight,
        binormal: nextBinormal,
      });
    }
  }
}

export function computeLayout3D<T extends LayoutNode3D>(
  nodes: Map<number, T>,
  shape: TreeShape3D,
  density: Density
): void {
  if (nodes.size === 0) return;
  const childrenOf = buildChildrenMap(nodes);
  if (shape === 'coral') {
    computeCoralLayout(nodes, childrenOf, density);
  } else {
    computeCanopyLayout(nodes, childrenOf, density);
  }
}
