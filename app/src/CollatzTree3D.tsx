import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  applyThemeToNode,
  computeNodeMetrics,
  generateCollatzTopology,
  type CollatzTreeRef,
  type Density,
} from './collatzGraph';
import { computeLayout3D, type TreeShape3D } from './layouts3D';
import { getSchemeTheme, type ColorScheme, type SchemeTheme } from './themes';

export interface CollatzTree3DProps {
  speed: number;
  isPaused: boolean;
  palette: 'dark' | 'light';
  colorScheme: ColorScheme;
  edgeStyle: 'curved' | 'straight';
  density: Density;
  shape3D: TreeShape3D;
  showLabels: boolean;
  hoveredNodeId: number | null | undefined;
  onHoverNode: (id: number | null) => void;
  onSelectNode: (id: number) => void;
  onRequestSeed?: (id: number) => void;
  onPathComplete?: () => void;
}

interface Node3D {
  id: number;
  idStr: string;
  labelWidth: number;
  x: number;
  y: number;
  z: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  parent: number | null;
  depth: number;
  isMainPath: boolean;
  weight: number;
  radius: number;
  hoveredRadius: number;
  radius3D: number;
  edgeWidth: number;
  depthAlpha: number;
  nodeColor: string;
  sideEdgeColor: string;
  instanceIndex: number;
}

interface Edge3D {
  source: Node3D;
  target: Node3D;
  isMain: boolean;
  curveParamX: number;
  curveParamY: number;
}

interface WakeParticle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  alpha: number;
}

const CURVE_SUBDIVISIONS = 5;
const MAX_WAKE_PARTICLES = 120;
const INITIAL_SIDE_NODE_CAP = 2048;
const INITIAL_MAIN_NODE_CAP = 512;
const INITIAL_SIDE_EDGE_CAP = 2048;
const INITIAL_MAIN_EDGE_CAP = 512 * CURVE_SUBDIVISIONS;
const INITIAL_PATH_SEG_CAP = 512 * CURVE_SUBDIVISIONS;
const INITIAL_RING_CAP = 512;
const UP_VEC = new THREE.Vector3(0, 1, 0);
const FALLBACK_AXIS = new THREE.Vector3(1, 0, 0);

const IMPOSTOR_VERTEX_SHADER = `
  attribute float aSize;
  attribute vec3 aColor;
  attribute float aAlpha;
  uniform float uScale;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vColor = aColor;
    vAlpha = aAlpha;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    float dist = max(1.0, -mvPosition.z);
    gl_PointSize = clamp((aSize * uScale) / dist, 2.5, 42.0);
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const IMPOSTOR_FRAGMENT_SHADER = `
  uniform float uIsLight;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vec2 uv = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(uv, uv);
    if (r2 > 1.0) discard;

    float z = sqrt(1.0 - r2);
    vec3 normal = vec3(uv.x, -uv.y, z);
    vec3 lightDir = normalize(vec3(0.45, 0.72, 0.55));
    float diff = max(dot(normal, lightDir), 0.0);
    float rim = pow(1.0 - z, 2.2);

    vec3 lit = vColor * (0.58 + 0.42 * diff);
    if (uIsLight < 0.5) {
      lit += vColor * rim * 0.35 + vec3(0.18) * pow(diff, 6.0);
    } else {
      lit += vec3(0.12) * pow(diff, 5.0);
    }

    float edgeAA = 1.0 - smoothstep(0.84, 1.0, r2);
    gl_FragColor = vec4(lit, vAlpha * edgeAA);
  }
`;

const SIDE_EDGE_VERTEX_SHADER = `
  attribute float aT;
  attribute vec3 aStart;
  attribute vec3 aEnd;
  attribute vec3 aEdgeColor;
  attribute vec2 aCurveParams;
  uniform float uIsCurved;
  varying vec3 vColor;
  varying float vFogDepth;

  void main() {
    vColor = aEdgeColor;
    vec3 pos;
    if (uIsCurved > 0.5) {
      vec3 d = aEnd - aStart;
      float len = length(d);
      vec3 m = (aStart + aEnd) * 0.5;
      vec3 cp = m;
      if (len > 1e-4) {
        vec3 p = vec3(-d.z, 0.0, d.x);
        float plen = length(p);
        if (plen < 1e-3) {
          p = vec3(1.0, 0.0, 0.0);
        } else {
          p /= plen;
        }
        vec3 nd = d / len;
        vec3 q = cross(nd, p);
        cp = m + (p * aCurveParams.x + q * aCurveParams.y) * len;
      }
      float inv = 1.0 - aT;
      pos = inv * inv * aStart + 2.0 * inv * aT * cp + aT * aT * aEnd;
    } else {
      float t = aT > 0.1 ? 1.0 : 0.0;
      pos = mix(aStart, aEnd, t);
    }
    vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
    vFogDepth = length(mvPosition.xyz);
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const SIDE_EDGE_FRAGMENT_SHADER = `
  uniform float uOpacity;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  varying vec3 vColor;
  varying float vFogDepth;

  void main() {
    float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
    fogFactor = clamp(fogFactor, 0.0, 1.0);
    vec3 finalColor = mix(vColor, uFogColor, fogFactor);
    gl_FragColor = vec4(finalColor, uOpacity);
  }
`;

function computeEdgeCurveParams(sourceId: number, targetId: number): [number, number] {
  const phase = (targetId * 2.399963229728653) % (Math.PI * 2);
  const isEvenStep = targetId === sourceId * 2;
  const severity = (isEvenStep ? 0.065 : 0.175) * (targetId % 2 === 0 ? 1 : -1);
  return [Math.cos(phase) * severity, Math.sin(phase) * severity];
}

function computeRadius3D(node: { id: number; weight: number; isMainPath: boolean }): number {
  const base = 0.72 + Math.log10(node.id) * 0.36 + Math.log10(node.weight || 1) * 0.24;
  return node.isMainPath ? base * 1.38 : base * 0.85;
}

function computeControlPoint3D(
  x1: number,
  y1: number,
  z1: number,
  x2: number,
  y2: number,
  z2: number,
  sourceId: number,
  targetId: number,
  out: THREE.Vector3
): THREE.Vector3 {
  const mx = (x1 + x2) * 0.5;
  const my = (y1 + y2) * 0.5;
  const mz = (z1 + z2) * 0.5;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const dz = z2 - z1;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-4) {
    return out.set(mx, my, mz);
  }

  let px = -dz;
  let py = 0;
  let pz = dx;
  let plen = Math.hypot(px, py, pz);
  if (plen < 1e-3) {
    px = 1;
    py = 0;
    pz = 0;
    plen = 1;
  }
  px /= plen;
  py /= plen;
  pz /= plen;

  const ndx = dx / len;
  const ndy = dy / len;
  const ndz = dz / len;
  const qx = ndy * pz - ndz * py;
  const qy = ndz * px - ndx * pz;
  const qz = ndx * py - ndy * px;

  const phase = (targetId * 2.399963229728653) % (Math.PI * 2);
  const cpDirX = px * Math.cos(phase) + qx * Math.sin(phase);
  const cpDirY = py * Math.cos(phase) + qy * Math.sin(phase);
  const cpDirZ = pz * Math.cos(phase) + qz * Math.sin(phase);

  const isEvenStep = targetId === sourceId * 2;
  const severity = isEvenStep ? 0.065 : 0.175;
  const offset = len * severity * (targetId % 2 === 0 ? 1 : -1);

  return out.set(mx + cpDirX * offset, my + cpDirY * offset, mz + cpDirZ * offset);
}

function createSoftGlowTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
    grad.addColorStop(0.32, 'rgba(255, 255, 255, 0.72)');
    grad.addColorStop(0.7, 'rgba(255, 255, 255, 0.16)');
    grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

const CollatzTree3D = forwardRef<CollatzTreeRef, CollatzTree3DProps>((props, ref) => {
  const propsRef = useRef(props);
  propsRef.current = props;

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const labelCanvasRef = useRef<HTMLCanvasElement>(null);
  const labelCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const tooltipElRef = useRef<HTMLDivElement>(null);
  const a11yContainerRef = useRef<HTMLDivElement>(null);

  const nodesMapRef = useRef<Map<number, Node3D>>(new Map());
  const mainNodesRef = useRef<Node3D[]>([]);
  const sideNodesRef = useRef<Node3D[]>([]);
  const edgesRef = useRef<Edge3D[]>([]);
  const mainEdgesRef = useRef<Edge3D[]>([]);
  const sideEdgesRef = useRef<Edge3D[]>([]);
  const themeRef = useRef<SchemeTheme>(getSchemeTheme(props.colorScheme, props.palette));

  const [isAnimating, setIsAnimating] = useState(false);
  const [hoveredNode, setHoveredNode] = useState<Node3D | null>(null);
  const [holdingNodeId, setHoldingNodeId] = useState<number | null>(null);
  const [hasInteracted, setHasInteracted] = useState(false);

  const hoveredNodeRef = useRef<Node3D | null>(null);
  const hoveredPathSetRef = useRef<Set<number>>(new Set());
  const prevHoveredSetRef = useRef<Set<number>>(new Set());
  const isExploreModeRef = useRef(false);
  const isLayoutSettledRef = useRef(true);
  const userMovedDuringFollowRef = useRef(false);
  const followZoomScaleRef = useRef(1.0);
  const activeTaskRef = useRef<{ rafId?: number; isRunning: boolean }>({ isRunning: false });
  const activePathRef = useRef<{ nodes: Node3D[]; progress: number; finished: boolean } | null>(null);
  const lastSeedRef = useRef<number>(1);
  const lastCometPosRef = useRef<THREE.Vector3 | null>(null);
  const isCoarsePointerRef = useRef<boolean>(false);
  const viewportRef = useRef<{ width: number; height: number; dpr: number }>({
    width: 0,
    height: 0,
    dpr: 1,
  });

  const labelStateRef = useRef({
    dirty: true,
    camX: NaN,
    camY: NaN,
    camZ: NaN,
    tgtX: NaN,
    tgtY: NaN,
    tgtZ: NaN,
    width: 0,
    height: 0,
    dpr: 0,
    hoveredId: null as number | null,
    activeIdx: -1,
    seedId: -1,
    palette: props.palette,
  });

  // Camera goals: manual goals (zoom/reset/focus) ALWAYS work, even in explore mode
  const cameraGoalModeRef = useRef<'none' | 'auto' | 'manual'>('none');
  const goalPosRef = useRef(new THREE.Vector3());
  const goalTargetRef = useRef(new THREE.Vector3());

  // Incremental active-path build cache
  const activeBuiltStepRef = useRef(0);
  const activeBuiltSegCountRef = useRef(0);

  // Frame loop guards (prevents any duplicate/exponential rAF scheduling!)
  const rafIdRef = useRef<number | null>(null);
  const isInsideDrawRef = useRef<boolean>(false);
  const lastTimeRef = useRef<number>(0);
  const controlsMovingRef = useRef<boolean>(false);
  const needsEdgeRebuildRef = useRef<boolean>(false);
  const needsHoverMeshUpdateRef = useRef<boolean>(false);

  const threeRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    fog: THREE.FogExp2;
    ambientLight: THREE.AmbientLight;
    keyLight: THREE.DirectionalLight;
    rimLight: THREE.DirectionalLight;
    starField: THREE.Points;
    starMat: THREE.PointsMaterial;
    mainSphereGeo: THREE.SphereGeometry;
    cylinderGeo: THREE.CylinderGeometry;
    ringGeo: THREE.RingGeometry;
    glowTex: THREE.CanvasTexture;
    sidePoints: THREE.Points | null;
    sidePointsGeo: THREE.BufferGeometry | null;
    sidePointsCap: number;
    sidePointsMat: THREE.ShaderMaterial;
    mainNodeMesh: THREE.InstancedMesh | null;
    mainNodeCap: number;
    mainNodeMat: THREE.MeshLambertMaterial;
    sideEdgeLines: THREE.Line | null;
    sideEdgeGeo: THREE.InstancedBufferGeometry | null;
    sideEdgeCap: number;
    sideEdgeMat: THREE.ShaderMaterial;
    mainEdgeMesh: THREE.InstancedMesh | null;
    mainEdgeCap: number;
    mainEdgeMat: THREE.MeshBasicMaterial;
    hoverEdgeMesh: THREE.InstancedMesh | null;
    hoverEdgeCap: number;
    hoverEdgeMat: THREE.MeshBasicMaterial;
    hoverHaloMesh: THREE.Mesh;
    hoverHaloMat: THREE.MeshBasicMaterial;
    activeEdgeMesh: THREE.InstancedMesh | null;
    activeEdgeCap: number;
    activeEdgeMat: THREE.MeshBasicMaterial;
    visitedRingMesh: THREE.InstancedMesh | null;
    visitedRingCap: number;
    visitedRingMat: THREE.MeshBasicMaterial;
    cometGroup: THREE.Group;
    cometCoreMat: THREE.MeshBasicMaterial;
    cometHaloMat: THREE.SpriteMaterial;
    wakePoints: THREE.Points;
    wakeGeo: THREE.BufferGeometry;
    wakeMat: THREE.PointsMaterial;
    wakeParticles: WakeParticle[];
    hasCompiled: boolean;
  } | null>(null);

  const scratchRef = useRef({
    dummy: new THREE.Object3D(),
    v0: new THREE.Vector3(),
    v1: new THREE.Vector3(),
    cp: new THREE.Vector3(),
    mid: new THREE.Vector3(),
    dir: new THREE.Vector3(),
    quat: new THREE.Quaternion(),
    scale: new THREE.Vector3(),
    mat4: new THREE.Matrix4(),
    projScreenMatrix: new THREE.Matrix4(),
    color: new THREE.Color(),
    proj: new THREE.Vector3(),
  });

  const drawRef = useRef<(time: number) => void>(() => {});
  const scheduleDraw = useCallback(() => {
    if (isInsideDrawRef.current) return;
    if (rafIdRef.current === null) {
      rafIdRef.current = requestAnimationFrame((t) => drawRef.current(t));
    }
  }, []);

  const disposeObject = (scene: THREE.Scene, obj: THREE.Object3D | null) => {
    if (!obj) return;
    scene.remove(obj);
    if (obj instanceof THREE.InstancedMesh) {
      obj.dispose();
    } else if (obj instanceof THREE.Line || obj instanceof THREE.LineSegments || obj instanceof THREE.Points) {
      obj.geometry.dispose();
    }
  };

  const setCylinderMatrix = useCallback(
    (
      mesh: THREE.InstancedMesh,
      index: number,
      p0: THREE.Vector3,
      p1: THREE.Vector3,
      radius: number
    ) => {
      const s = scratchRef.current;
      s.dir.subVectors(p1, p0);
      const len = s.dir.length();
      if (len < 1e-4) {
        s.scale.set(0, 0, 0);
        s.mat4.compose(p0, s.quat.identity(), s.scale);
        mesh.setMatrixAt(index, s.mat4);
        return;
      }
      s.mid.addVectors(p0, p1).multiplyScalar(0.5);
      s.dir.divideScalar(len);
      if (Math.abs(s.dir.y) > 0.9999) {
        s.quat.setFromAxisAngle(FALLBACK_AXIS, s.dir.y > 0 ? 0 : Math.PI);
      } else {
        s.quat.setFromUnitVectors(UP_VEC, s.dir);
      }
      s.scale.set(radius, len, radius);
      s.mat4.compose(s.mid, s.quat, s.scale);
      mesh.setMatrixAt(index, s.mat4);
    },
    []
  );

  // Full node position + size update (called when layout positions change or meshes rebuild)
  const updateNodePositions = useCallback(() => {
    const t3 = threeRef.current;
    if (!t3) return;
    const s = scratchRef.current;
    const hoveredSet = hoveredPathSetRef.current;
    const hoveredId = hoveredNodeRef.current?.id ?? null;

    // 1. Update side node GPU impostor points (1 vertex per node!)
    if (t3.sidePoints && t3.sidePointsGeo) {
      const list = sideNodesRef.current;
      if (list.length > 0) {
        const posAttr = t3.sidePointsGeo.getAttribute('position') as THREE.BufferAttribute;
        const sizeAttr = t3.sidePointsGeo.getAttribute('aSize') as THREE.BufferAttribute;
        const posArr = posAttr.array as Float32Array;
        const sizeArr = sizeAttr.array as Float32Array;

        for (let i = 0; i < list.length; i++) {
          const n = list[i];
          posArr[i * 3] = n.x;
          posArr[i * 3 + 1] = n.y;
          posArr[i * 3 + 2] = n.z;
          const isHovered = hoveredSet.has(n.id);
          sizeArr[i] = n.radius3D * (n.id === hoveredId ? 1.85 : isHovered ? 1.35 : 1.0);
        }
        posAttr.needsUpdate = true;
        sizeAttr.needsUpdate = true;
      }
      t3.sidePointsGeo.setDrawRange(0, list.length);
      t3.sidePoints.visible = list.length > 0;
    }

    // 2. Update main path 3D spheres
    if (t3.mainNodeMesh) {
      const list = mainNodesRef.current;
      for (let i = 0; i < list.length; i++) {
        const n = list[i];
        const isHovered = hoveredSet.has(n.id);
        const r = n.radius3D * (n.id === hoveredId ? 1.5 : isHovered ? 1.25 : 1.0);
        s.dummy.position.set(n.x, n.y, n.z);
        s.dummy.scale.setScalar(r);
        s.dummy.rotation.set(0, 0, 0);
        s.dummy.updateMatrix();
        t3.mainNodeMesh.setMatrixAt(i, s.dummy.matrix);
      }
      t3.mainNodeMesh.count = list.length;
      t3.mainNodeMesh.visible = list.length > 0;
      if (list.length > 0) {
        t3.mainNodeMesh.instanceMatrix.needsUpdate = true;
      }
    }

    // 3. Hover wireframe halo
    const hovered = hoveredNodeRef.current;
    if (hovered) {
      t3.hoverHaloMesh.visible = true;
      t3.hoverHaloMesh.position.set(hovered.x, hovered.y, hovered.z);
      t3.hoverHaloMesh.scale.setScalar(hovered.radius3D * 2.15);
    } else {
      t3.hoverHaloMesh.visible = false;
    }

    prevHoveredSetRef.current = new Set(hoveredSet);
  }, []);

  // O(depth) differential hover size update (never touches sidePoints positions or unhovered nodes!)
  const updateNodeHoverVisuals = useCallback(() => {
    const t3 = threeRef.current;
    if (!t3) return;
    const s = scratchRef.current;
    const hoveredSet = hoveredPathSetRef.current;
    const prevSet = prevHoveredSetRef.current;
    const hoveredId = hoveredNodeRef.current?.id ?? null;
    const nodesMap = nodesMapRef.current;

    const sideSizeAttr =
      t3.sidePointsGeo && sideNodesRef.current.length > 0
        ? (t3.sidePointsGeo.getAttribute('aSize') as THREE.BufferAttribute)
        : null;
    const sideSizeArr = sideSizeAttr ? (sideSizeAttr.array as Float32Array) : null;
    let sideDirty = false;
    let mainDirty = false;

    const updateSingleNode = (id: number) => {
      const n = nodesMap.get(id);
      if (!n) return;
      const isHovered = hoveredSet.has(id);
      if (n.isMainPath) {
        if (t3.mainNodeMesh && n.instanceIndex < mainNodesRef.current.length) {
          const r = n.radius3D * (id === hoveredId ? 1.5 : isHovered ? 1.25 : 1.0);
          s.dummy.position.set(n.x, n.y, n.z);
          s.dummy.scale.setScalar(r);
          s.dummy.rotation.set(0, 0, 0);
          s.dummy.updateMatrix();
          t3.mainNodeMesh.setMatrixAt(n.instanceIndex, s.dummy.matrix);
          mainDirty = true;
        }
      } else if (sideSizeArr && n.instanceIndex < sideNodesRef.current.length) {
        sideSizeArr[n.instanceIndex] =
          n.radius3D * (id === hoveredId ? 1.85 : isHovered ? 1.35 : 1.0);
        sideDirty = true;
      }
    };

    for (const id of prevSet) {
      if (!hoveredSet.has(id)) {
        updateSingleNode(id);
      }
    }
    for (const id of hoveredSet) {
      updateSingleNode(id);
    }

    if (sideSizeAttr && sideDirty) {
      sideSizeAttr.needsUpdate = true;
    }
    if (t3.mainNodeMesh && mainDirty) {
      t3.mainNodeMesh.instanceMatrix.needsUpdate = true;
    }

    const hovered = hoveredNodeRef.current;
    if (hovered) {
      t3.hoverHaloMesh.visible = true;
      t3.hoverHaloMesh.position.set(hovered.x, hovered.y, hovered.z);
      t3.hoverHaloMesh.scale.setScalar(hovered.radius3D * 2.15);
    } else {
      t3.hoverHaloMesh.visible = false;
    }

    prevHoveredSetRef.current = new Set(hoveredSet);
  }, []);

  const updateEdgeGeometries = useCallback(
    (positionsChanged = true) => {
      const t3 = threeRef.current;
      if (!t3) return;
      const s = scratchRef.current;
      const isCurved = propsRef.current.edgeStyle === 'curved';
      const segsPerEdge = isCurved ? CURVE_SUBDIVISIONS : 1;

      if (t3.sideEdgeLines && t3.sideEdgeGeo) {
        const sideEdges = sideEdgesRef.current;
        t3.sideEdgeMat.uniforms.uIsCurved.value = isCurved ? 1.0 : 0.0;
        if (positionsChanged && sideEdges.length > 0) {
          const startAttr = t3.sideEdgeGeo.getAttribute('aStart') as THREE.InstancedBufferAttribute;
          const endAttr = t3.sideEdgeGeo.getAttribute('aEnd') as THREE.InstancedBufferAttribute;
          const startArr = startAttr.array as Float32Array;
          const endArr = endAttr.array as Float32Array;

          for (let i = 0; i < sideEdges.length; i++) {
            const edge = sideEdges[i];
            const p0 = edge.source;
            const p1 = edge.target;
            const i3 = i * 3;
            startArr[i3] = p0.x;
            startArr[i3 + 1] = p0.y;
            startArr[i3 + 2] = p0.z;
            endArr[i3] = p1.x;
            endArr[i3 + 1] = p1.y;
            endArr[i3 + 2] = p1.z;
          }
          startAttr.needsUpdate = true;
          endAttr.needsUpdate = true;
        }
        t3.sideEdgeGeo.instanceCount = sideEdges.length;
        t3.sideEdgeGeo.setDrawRange(0, isCurved ? CURVE_SUBDIVISIONS + 1 : 2);
        t3.sideEdgeLines.visible = sideEdges.length > 0;
      }

      if (t3.mainEdgeMesh) {
        const mainEdges = mainEdgesRef.current;
        let idx = 0;
        for (let i = 0; i < mainEdges.length; i++) {
          const edge = mainEdges[i];
          const p0 = edge.source;
          const p1 = edge.target;
          const cylRadius = Math.min(0.62, Math.max(0.24, edge.target.edgeWidth * 0.08));

          if (!isCurved) {
            s.v0.set(p0.x, p0.y, p0.z);
            s.v1.set(p1.x, p1.y, p1.z);
            setCylinderMatrix(t3.mainEdgeMesh, idx++, s.v0, s.v1, cylRadius);
          } else {
            computeControlPoint3D(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, p0.id, p1.id, s.cp);
            s.v0.set(p0.x, p0.y, p0.z);
            for (let step = 1; step <= segsPerEdge; step++) {
              const u = step / segsPerEdge;
              const inv = 1 - u;
              s.v1.set(
                inv * inv * p0.x + 2 * inv * u * s.cp.x + u * u * p1.x,
                inv * inv * p0.y + 2 * inv * u * s.cp.y + u * u * p1.y,
                inv * inv * p0.z + 2 * inv * u * s.cp.z + u * u * p1.z
              );
              setCylinderMatrix(t3.mainEdgeMesh, idx++, s.v0, s.v1, cylRadius);
              s.v0.copy(s.v1);
            }
          }
        }
        t3.mainEdgeMesh.count = idx;
        t3.mainEdgeMesh.visible = idx > 0;
        if (idx > 0) {
          t3.mainEdgeMesh.instanceMatrix.needsUpdate = true;
        }
      }

      activeBuiltStepRef.current = 0;
      activeBuiltSegCountRef.current = 0;
    },
    [setCylinderMatrix]
  );

  // O(depth) ancestor walk instead of scanning all 2,000 edges
  const updateHoverEdgeMesh = useCallback(() => {
    const t3 = threeRef.current;
    if (!t3 || !t3.hoverEdgeMesh) return;
    const hovered = hoveredNodeRef.current;
    if (!hovered || hovered.parent === null) {
      t3.hoverEdgeMesh.count = 0;
      t3.hoverEdgeMesh.visible = false;
      return;
    }

    const s = scratchRef.current;
    const isCurved = propsRef.current.edgeStyle === 'curved';
    const maxCount = t3.hoverEdgeCap;
    const nodesMap = nodesMapRef.current;
    const cylRadius = 0.44;
    let idx = 0;

    let curr: Node3D | undefined = hovered;
    while (curr && curr.parent !== null) {
      const p0 = nodesMap.get(curr.parent);
      if (!p0) break;
      const p1 = curr;

      if (!isCurved) {
        if (idx >= maxCount) break;
        s.v0.set(p0.x, p0.y, p0.z);
        s.v1.set(p1.x, p1.y, p1.z);
        setCylinderMatrix(t3.hoverEdgeMesh, idx++, s.v0, s.v1, cylRadius);
      } else {
        computeControlPoint3D(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, p0.id, p1.id, s.cp);
        s.v0.set(p0.x, p0.y, p0.z);
        for (let step = 1; step <= CURVE_SUBDIVISIONS; step++) {
          if (idx >= maxCount) break;
          const u = step / CURVE_SUBDIVISIONS;
          const inv = 1 - u;
          s.v1.set(
            inv * inv * p0.x + 2 * inv * u * s.cp.x + u * u * p1.x,
            inv * inv * p0.y + 2 * inv * u * s.cp.y + u * u * p1.y,
            inv * inv * p0.z + 2 * inv * u * s.cp.z + u * u * p1.z
          );
          setCylinderMatrix(t3.hoverEdgeMesh, idx++, s.v0, s.v1, cylRadius);
          s.v0.copy(s.v1);
        }
      }
      curr = p0;
    }

    t3.hoverEdgeMesh.count = idx;
    t3.hoverEdgeMesh.visible = idx > 0;
    if (idx > 0) {
      t3.hoverEdgeMesh.instanceMatrix.needsUpdate = true;
    }
  }, [setCylinderMatrix]);

  const applyThemeColorsToScene = useCallback(() => {
    const t3 = threeRef.current;
    if (!t3) return;
    const theme = themeRef.current;
    const isLight = propsRef.current.palette === 'light';
    const s = scratchRef.current;

    const bgHex = isLight ? 0xffffff : 0x020610;
    const fogDensity = isLight ? 0.00018 : 0.00024;
    t3.scene.background = new THREE.Color(bgHex);
    t3.fog.color.setHex(bgHex);
    t3.fog.density = fogDensity;

    t3.ambientLight.intensity = isLight ? 1.55 : 1.35;
    t3.keyLight.intensity = isLight ? 0.95 : 1.05;
    t3.rimLight.intensity = isLight ? 0.45 : 0.65;

    t3.starMat.color.setHex(isLight ? 0x334155 : 0xe2f3ff);
    t3.starMat.opacity = isLight ? 0.24 : 0.62;
    t3.starMat.blending = isLight ? THREE.NormalBlending : THREE.AdditiveBlending;

    t3.sidePointsMat.uniforms.uIsLight.value = isLight ? 1.0 : 0.0;

    t3.mainNodeMat.color.set(theme.mainNodeColor);
    t3.mainNodeMat.emissive.set(isLight ? '#000000' : theme.mainEdgeHex);
    t3.mainNodeMat.emissiveIntensity = isLight ? 0 : 0.35;

    t3.mainEdgeMat.color.set(theme.mainEdgeHex);
    t3.mainEdgeMat.opacity = theme.mainEdgeAlpha;

    t3.sideEdgeMat.blending = isLight ? THREE.NormalBlending : THREE.AdditiveBlending;
    t3.sideEdgeMat.depthWrite = isLight;
    t3.sideEdgeMat.uniforms.uOpacity.value = isLight ? 0.6 : 0.72;
    (t3.sideEdgeMat.uniforms.uFogColor.value as THREE.Color).setHex(bgHex);
    t3.sideEdgeMat.uniforms.uFogDensity.value = fogDensity;

    const hoverHex = isLight ? '#d80073' : '#ff00b8';
    t3.hoverEdgeMat.color.set(hoverHex);
    t3.hoverHaloMat.color.set(hoverHex);

    t3.activeEdgeMat.color.set(theme.activePathHex);
    t3.visitedRingMat.color.set(theme.pulseFill);
    t3.cometCoreMat.color.set(theme.pulseFill);
    t3.cometHaloMat.color.set(theme.pulseShadow);
    t3.wakeMat.color.set(theme.pulseShadow);
    t3.wakeMat.blending = isLight ? THREE.NormalBlending : THREE.AdditiveBlending;

    if (t3.sidePointsGeo && sideNodesRef.current.length > 0) {
      const sideNodes = sideNodesRef.current;
      const colorAttr = t3.sidePointsGeo.getAttribute('aColor') as THREE.BufferAttribute;
      const alphaAttr = t3.sidePointsGeo.getAttribute('aAlpha') as THREE.BufferAttribute;
      const cArr = colorAttr.array as Float32Array;
      const aArr = alphaAttr.array as Float32Array;
      for (let i = 0; i < sideNodes.length; i++) {
        s.color.set(sideNodes[i].nodeColor);
        cArr[i * 3] = s.color.r;
        cArr[i * 3 + 1] = s.color.g;
        cArr[i * 3 + 2] = s.color.b;
        aArr[i] = sideNodes[i].depthAlpha;
      }
      colorAttr.needsUpdate = true;
      alphaAttr.needsUpdate = true;
    }

    if (t3.sideEdgeGeo && sideEdgesRef.current.length > 0) {
      const sideEdges = sideEdgesRef.current;
      const colorAttr = t3.sideEdgeGeo.getAttribute('aEdgeColor') as THREE.InstancedBufferAttribute;
      const arr = colorAttr.array as Float32Array;
      for (let i = 0; i < sideEdges.length; i++) {
        const edge = sideEdges[i];
        s.color.set(edge.target.nodeColor);
        const dim = isLight ? 0.92 : Math.max(0.55, edge.target.depthAlpha);
        const i3 = i * 3;
        arr[i3] = s.color.r * dim;
        arr[i3 + 1] = s.color.g * dim;
        arr[i3 + 2] = s.color.b * dim;
      }
      colorAttr.needsUpdate = true;
    }
  }, []);

  // Grow-only GPU buffer pooling: reuses buffers across seeds without dispose/reallocate churn
  const rebuildSceneMeshes = useCallback(() => {
    const t3 = threeRef.current;
    if (!t3) return;
    const { scene } = t3;

    const sideNodes = sideNodesRef.current;
    const mainNodes = mainNodesRef.current;
    const sideEdges = sideEdgesRef.current;
    const mainEdges = mainEdgesRef.current;

    // 1. Side points pool
    const neededSideNodeCap = Math.max(INITIAL_SIDE_NODE_CAP, sideNodes.length);
    if (!t3.sidePoints || !t3.sidePointsGeo || neededSideNodeCap > t3.sidePointsCap) {
      const cap =
        t3.sidePointsCap > 0
          ? Math.max(neededSideNodeCap, t3.sidePointsCap * 2)
          : neededSideNodeCap;
      if (!t3.sidePointsGeo) {
        t3.sidePointsGeo = new THREE.BufferGeometry();
      }
      t3.sidePointsGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(cap * 3), 3));
      t3.sidePointsGeo.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(cap * 3), 3));
      t3.sidePointsGeo.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(cap), 1));
      t3.sidePointsGeo.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(cap), 1));
      t3.sidePointsCap = cap;
      if (!t3.sidePoints) {
        const pts = new THREE.Points(t3.sidePointsGeo, t3.sidePointsMat);
        pts.frustumCulled = false;
        scene.add(pts);
        t3.sidePoints = pts;
      }
    }

    // 2. Main node InstancedMesh pool
    const neededMainNodeCap = Math.max(INITIAL_MAIN_NODE_CAP, mainNodes.length);
    if (!t3.mainNodeMesh || neededMainNodeCap > t3.mainNodeCap) {
      const cap =
        t3.mainNodeCap > 0
          ? Math.max(neededMainNodeCap, t3.mainNodeCap * 2)
          : neededMainNodeCap;
      disposeObject(scene, t3.mainNodeMesh);
      const mesh = new THREE.InstancedMesh(t3.mainSphereGeo, t3.mainNodeMat, cap);
      mesh.frustumCulled = false;
      scene.add(mesh);
      t3.mainNodeMesh = mesh;
      t3.mainNodeCap = cap;
    }

    // 3. Instanced Bezier side edges pool
    const neededSideEdgeCap = Math.max(INITIAL_SIDE_EDGE_CAP, sideEdges.length);
    if (!t3.sideEdgeLines || !t3.sideEdgeGeo || neededSideEdgeCap > t3.sideEdgeCap) {
      const cap =
        t3.sideEdgeCap > 0
          ? Math.max(neededSideEdgeCap, t3.sideEdgeCap * 2)
          : neededSideEdgeCap;
      if (!t3.sideEdgeGeo) {
        const geo = new THREE.InstancedBufferGeometry();
        const tValues = new Float32Array(CURVE_SUBDIVISIONS + 1);
        for (let i = 0; i <= CURVE_SUBDIVISIONS; i++) {
          tValues[i] = i / CURVE_SUBDIVISIONS;
        }
        geo.setAttribute('aT', new THREE.BufferAttribute(tValues, 1));
        t3.sideEdgeGeo = geo;
      }
      t3.sideEdgeGeo.setAttribute(
        'aStart',
        new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3)
      );
      t3.sideEdgeGeo.setAttribute(
        'aEnd',
        new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3)
      );
      t3.sideEdgeGeo.setAttribute(
        'aEdgeColor',
        new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3)
      );
      t3.sideEdgeGeo.setAttribute(
        'aCurveParams',
        new THREE.InstancedBufferAttribute(new Float32Array(cap * 2), 2)
      );
      t3.sideEdgeCap = cap;
      if (!t3.sideEdgeLines) {
        const lines = new THREE.Line(t3.sideEdgeGeo, t3.sideEdgeMat);
        lines.frustumCulled = false;
        scene.add(lines);
        t3.sideEdgeLines = lines;
      }
    }

    if (t3.sideEdgeGeo && sideEdges.length > 0) {
      const curveAttr = t3.sideEdgeGeo.getAttribute('aCurveParams') as THREE.InstancedBufferAttribute;
      const curveArr = curveAttr.array as Float32Array;
      for (let i = 0; i < sideEdges.length; i++) {
        const edge = sideEdges[i];
        curveArr[i * 2] = edge.curveParamX;
        curveArr[i * 2 + 1] = edge.curveParamY;
      }
      curveAttr.needsUpdate = true;
    }

    // 4. Main edge InstancedMesh pool
    const neededMainEdgeCap = Math.max(INITIAL_MAIN_EDGE_CAP, mainEdges.length * CURVE_SUBDIVISIONS);
    if (!t3.mainEdgeMesh || neededMainEdgeCap > t3.mainEdgeCap) {
      const cap =
        t3.mainEdgeCap > 0
          ? Math.max(neededMainEdgeCap, t3.mainEdgeCap * 2)
          : neededMainEdgeCap;
      disposeObject(scene, t3.mainEdgeMesh);
      const mesh = new THREE.InstancedMesh(t3.cylinderGeo, t3.mainEdgeMat, cap);
      mesh.frustumCulled = false;
      scene.add(mesh);
      t3.mainEdgeMesh = mesh;
      t3.mainEdgeCap = cap;
    }

    // 5. Hover & Active path edge pools
    const neededPathSegCap = Math.max(
      INITIAL_PATH_SEG_CAP,
      (mainNodes.length + 160) * CURVE_SUBDIVISIONS
    );
    if (!t3.hoverEdgeMesh || neededPathSegCap > t3.hoverEdgeCap) {
      const cap =
        t3.hoverEdgeCap > 0
          ? Math.max(neededPathSegCap, t3.hoverEdgeCap * 2)
          : neededPathSegCap;
      disposeObject(scene, t3.hoverEdgeMesh);
      const hoverMesh = new THREE.InstancedMesh(t3.cylinderGeo, t3.hoverEdgeMat, cap);
      hoverMesh.frustumCulled = false;
      scene.add(hoverMesh);
      t3.hoverEdgeMesh = hoverMesh;
      t3.hoverEdgeCap = cap;
    }
    t3.hoverEdgeMesh.count = 0;
    t3.hoverEdgeMesh.visible = false;

    if (!t3.activeEdgeMesh || neededPathSegCap > t3.activeEdgeCap) {
      const cap =
        t3.activeEdgeCap > 0
          ? Math.max(neededPathSegCap, t3.activeEdgeCap * 2)
          : neededPathSegCap;
      disposeObject(scene, t3.activeEdgeMesh);
      const activeMesh = new THREE.InstancedMesh(t3.cylinderGeo, t3.activeEdgeMat, cap);
      activeMesh.frustumCulled = false;
      scene.add(activeMesh);
      t3.activeEdgeMesh = activeMesh;
      t3.activeEdgeCap = cap;
    }
    t3.activeEdgeMesh.count = 0;
    t3.activeEdgeMesh.visible = false;

    // 6. Visited ring pool
    const neededRingCap = Math.max(INITIAL_RING_CAP, mainNodes.length);
    if (!t3.visitedRingMesh || neededRingCap > t3.visitedRingCap) {
      const cap =
        t3.visitedRingCap > 0
          ? Math.max(neededRingCap, t3.visitedRingCap * 2)
          : neededRingCap;
      disposeObject(scene, t3.visitedRingMesh);
      const ringMesh = new THREE.InstancedMesh(t3.ringGeo, t3.visitedRingMat, cap);
      ringMesh.frustumCulled = false;
      scene.add(ringMesh);
      t3.visitedRingMesh = ringMesh;
      t3.visitedRingCap = cap;
    }
    t3.visitedRingMesh.count = 0;
    t3.visitedRingMesh.visible = false;

    labelStateRef.current.dirty = true;
    applyThemeColorsToScene();
    updateNodePositions();
    updateEdgeGeometries(true);
    updateHoverEdgeMesh();

    if (!t3.hasCompiled) {
      t3.renderer.compile(t3.scene, t3.camera);
      t3.hasCompiled = true;
    }
  }, [applyThemeColorsToScene, updateEdgeGeometries, updateHoverEdgeMesh, updateNodePositions]);

  const setFramingGoal = useCallback((mode: 'auto' | 'manual') => {
    const nodes = nodesMapRef.current;
    if (nodes.size <= 1) {
      goalPosRef.current.set(0, 12, 46);
      goalTargetRef.current.set(0, 2, 0);
      cameraGoalModeRef.current = mode;
      return;
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const n of nodes.values()) {
      if (n.targetX < minX) minX = n.targetX;
      if (n.targetX > maxX) maxX = n.targetX;
      if (n.targetY < minY) minY = n.targetY;
      if (n.targetY > maxY) maxY = n.targetY;
      if (n.targetZ < minZ) minZ = n.targetZ;
      if (n.targetZ > maxZ) maxZ = n.targetZ;
    }

    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const spanX = maxX - minX;
    const spanY = maxY - minY;
    const spanZ = maxZ - minZ;
    const radius = Math.max(24, Math.hypot(spanX, spanY, spanZ) * 0.52);

    const fovRad = THREE.MathUtils.degToRad(50);
    const dist = (radius / Math.sin(fovRad / 2)) * 0.88;

    const azimuth = propsRef.current.shape3D === 'coral' ? 0.65 : 0.45;
    const elevation = 0.3;

    goalTargetRef.current.set(cx, cy, cz);
    goalPosRef.current.set(
      cx + Math.cos(elevation) * Math.sin(azimuth) * dist,
      cy + Math.sin(elevation) * dist,
      cz + Math.cos(elevation) * Math.cos(azimuth) * dist
    );
    cameraGoalModeRef.current = mode;
  }, []);

  const resetTreeData = useCallback(() => {
    nodesMapRef.current.clear();
    mainNodesRef.current = [];
    sideNodesRef.current = [];
    edgesRef.current = [];
    mainEdgesRef.current = [];
    sideEdgesRef.current = [];
    activePathRef.current = null;
    activeBuiltStepRef.current = 0;
    activeBuiltSegCountRef.current = 0;
    lastCometPosRef.current = null;
    userMovedDuringFollowRef.current = false;
    followZoomScaleRef.current = 1.0;
    isLayoutSettledRef.current = true;
    hoveredNodeRef.current = null;
    hoveredPathSetRef.current.clear();
    prevHoveredSetRef.current.clear();
    labelStateRef.current.dirty = true;
    setHoveredNode(null);

    const rootNode: Node3D = {
      id: 1,
      idStr: '1',
      labelWidth: 0,
      x: 0,
      y: 0,
      z: 0,
      targetX: 0,
      targetY: 0,
      targetZ: 0,
      parent: null,
      depth: 0,
      isMainPath: true,
      weight: 1,
      radius: 0,
      hoveredRadius: 0,
      radius3D: computeRadius3D({ id: 1, weight: 1, isMainPath: true }),
      edgeWidth: 0,
      depthAlpha: 1,
      nodeColor: '',
      sideEdgeColor: '',
      instanceIndex: 0,
    };
    computeNodeMetrics(rootNode);
    applyThemeToNode(rootNode, themeRef.current);
    nodesMapRef.current.set(1, rootNode);
    mainNodesRef.current = [rootNode];

    if (threeRef.current) {
      const t = threeRef.current;
      t.cometGroup.visible = false;
      t.wakeParticles.length = 0;
      t.wakePoints.visible = false;
      t.hoverHaloMesh.visible = false;
      if (t.sidePoints) t.sidePoints.visible = false;
      if (t.sideEdgeLines) t.sideEdgeLines.visible = false;
      if (t.mainEdgeMesh) t.mainEdgeMesh.visible = false;
      if (t.hoverEdgeMesh) t.hoverEdgeMesh.visible = false;
      if (t.activeEdgeMesh) t.activeEdgeMesh.visible = false;
      if (t.visitedRingMesh) t.visitedRingMesh.visible = false;
    }

    if (a11yContainerRef.current) {
      a11yContainerRef.current.innerHTML = '';
      const btn = document.createElement('button');
      btn.className = 'sr-only';
      btn.dataset.nodeId = '1';
      btn.textContent = 'Node 1, the end of the sequence. Press enter to use as seed.';
      a11yContainerRef.current.appendChild(btn);
    }
  }, []);

  const initSingleNode = useCallback(() => {
    resetTreeData();
    rebuildSceneMeshes();
  }, [rebuildSceneMeshes, resetTreeData]);

  const recalculateLayoutInternal = useCallback(
    (reframeCamera = false) => {
      const nodes = nodesMapRef.current;
      if (nodes.size === 0) return;
      computeLayout3D(nodes, propsRef.current.shape3D, propsRef.current.density);
      isLayoutSettledRef.current = false;
      labelStateRef.current.dirty = true;
      activeBuiltStepRef.current = 0;
      activeBuiltSegCountRef.current = 0;
      const isDescending = Boolean(activePathRef.current && !activePathRef.current.finished);
      if (reframeCamera && !isExploreModeRef.current && !isDescending) {
        setFramingGoal('auto');
      }
      scheduleDraw();
    },
    [setFramingGoal, scheduleDraw]
  );

  // Sync theme / palette changes
  useEffect(() => {
    const theme = getSchemeTheme(props.colorScheme, props.palette);
    themeRef.current = theme;
    for (const node of nodesMapRef.current.values()) {
      applyThemeToNode(node, theme);
    }
    labelStateRef.current.dirty = true;
    applyThemeColorsToScene();
    scheduleDraw();
  }, [props.colorScheme, props.palette, applyThemeColorsToScene, scheduleDraw]);

  // Sync shape3D & density changes with smooth morph
  useEffect(() => {
    if (nodesMapRef.current.size > 1) {
      recalculateLayoutInternal(true);
    }
  }, [props.shape3D, props.density, recalculateLayoutInternal]);

  // Sync edgeStyle changes
  useEffect(() => {
    needsEdgeRebuildRef.current = true;
    needsHoverMeshUpdateRef.current = true;
    scheduleDraw();
  }, [props.edgeStyle, scheduleDraw]);

  useEffect(() => {
    if (labelCanvasRef.current) {
      labelCanvasRef.current.style.display = props.showLabels ? 'block' : 'none';
    }
    labelStateRef.current.dirty = true;
    scheduleDraw();
  }, [props.showLabels, scheduleDraw]);

  useEffect(() => {
    scheduleDraw();
  }, [props.isPaused, props.speed, scheduleDraw]);

  // Sync hovered path set & parent callback
  const onHoverNodeProp = props.onHoverNode;
  useEffect(() => {
    hoveredNodeRef.current = hoveredNode;
    const set = new Set<number>();
    if (hoveredNode) {
      let curr: Node3D | null = hoveredNode;
      while (curr) {
        set.add(curr.id);
        const parentId: number | null = curr.parent;
        curr = parentId !== null ? nodesMapRef.current.get(parentId) || null : null;
      }
    }
    hoveredPathSetRef.current = set;
    needsHoverMeshUpdateRef.current = true;
    labelStateRef.current.dirty = true;
    onHoverNodeProp(hoveredNode ? hoveredNode.id : null);
    updateNodeHoverVisuals();
    updateHoverEdgeMesh();
    scheduleDraw();
  }, [hoveredNode, onHoverNodeProp, scheduleDraw, updateHoverEdgeMesh, updateNodeHoverVisuals]);

  // Sync external hover state from SequenceAnalysisPanel
  const externalHoveredNodeId = props.hoveredNodeId;
  useEffect(() => {
    if (externalHoveredNodeId !== undefined) {
      const node = externalHoveredNodeId ? nodesMapRef.current.get(externalHoveredNodeId) || null : null;
      setHoveredNode((prev) => (prev?.id !== node?.id ? node : prev));
    }
  }, [externalHoveredNodeId]);

  // Crisp, zero-flicker 2D canvas overlay for main-path labels (0 DOM mutations!)
  const drawOverlayLabels = useCallback((camera: THREE.PerspectiveCamera, controlsTarget: THREE.Vector3) => {
    if (!propsRef.current.showLabels) return;
    const ctx = labelCtxRef.current;
    const { width: w, height: h, dpr } = viewportRef.current;
    if (!ctx || w <= 0 || h <= 0) return;

    const hoveredId = hoveredNodeRef.current?.id ?? null;
    const seedId = lastSeedRef.current;
    const active = activePathRef.current;
    const activeIdx =
      active && active.nodes.length > 0
        ? Math.min(active.nodes.length - 1, Math.floor(active.progress))
        : -1;
    const palette = propsRef.current.palette;

    // Dirty check: skip full-screen 2D canvas clear + GPU compositor upload when stationary
    const ls = labelStateRef.current;
    const camPos = camera.position;
    if (
      !ls.dirty &&
      isLayoutSettledRef.current &&
      ls.width === w &&
      ls.height === h &&
      ls.dpr === dpr &&
      ls.hoveredId === hoveredId &&
      ls.activeIdx === activeIdx &&
      ls.seedId === seedId &&
      ls.palette === palette &&
      Math.abs(ls.camX - camPos.x) < 1e-4 &&
      Math.abs(ls.camY - camPos.y) < 1e-4 &&
      Math.abs(ls.camZ - camPos.z) < 1e-4 &&
      Math.abs(ls.tgtX - controlsTarget.x) < 1e-4 &&
      Math.abs(ls.tgtY - controlsTarget.y) < 1e-4 &&
      Math.abs(ls.tgtZ - controlsTarget.z) < 1e-4
    ) {
      return;
    }

    ls.dirty = false;
    ls.camX = camPos.x;
    ls.camY = camPos.y;
    ls.camZ = camPos.z;
    ls.tgtX = controlsTarget.x;
    ls.tgtY = controlsTarget.y;
    ls.tgtZ = controlsTarget.z;
    ls.width = w;
    ls.height = h;
    ls.dpr = dpr;
    ls.hoveredId = hoveredId;
    ls.activeIdx = activeIdx;
    ls.seedId = seedId;
    ls.palette = palette;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const mainNodes = mainNodesRef.current;
    if (mainNodes.length === 0) return;

    const isLight = palette === 'light';
    const isMobileText = w <= 768 || isCoarsePointerRef.current;
    const s = scratchRef.current;
    s.projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const m = s.projScreenMatrix.elements;

    const cometCurrId = active && activeIdx >= 0 ? active.nodes[activeIdx].id : null;
    const cometNextId =
      active && activeIdx >= 0 && activeIdx + 1 < active.nodes.length
        ? active.nodes[activeIdx + 1].id
        : null;

    // Deterministic stride keeps the EXACT same set of labels visible while moving (no flickering!)
    const stride =
      mainNodes.length <= 24 ? 1 : mainNodes.length <= 60 ? 3 : mainNodes.length <= 140 ? 6 : 10;

    const priorityNodes: Node3D[] = [];
    const regularNodes: Node3D[] = [];

    for (let i = 0; i < mainNodes.length; i++) {
      const n = mainNodes[i];
      const isPriority =
        n.id === 1 ||
        n.id === seedId ||
        n.id === hoveredId ||
        n.id === cometCurrId ||
        n.id === cometNextId;
      if (isPriority) {
        priorityNodes.push(n);
      } else if (i % stride === 0) {
        regularNodes.push(n);
      }
    }

    const placedX: number[] = [];
    const placedY: number[] = [];

    const drawNodeLabel = (n: Node3D, isPriority: boolean) => {
      const x = n.x;
      const y = n.y + n.radius3D + 1.1;
      const z = n.z;
      const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
      if (cw <= 0) return;
      const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
      if (cx < -cw || cx > cw) return;
      const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
      if (cy < -cw || cy > cw) return;
      const cz = m[2] * x + m[6] * y + m[10] * z + m[14];
      if (cz < -cw || cz > cw) return;

      const invW = 1 / cw;
      const sx = (cx * invW * 0.5 + 0.5) * w;
      const sy = (-cy * invW * 0.5 + 0.5) * h;
      if (sx < 26 || sx > w - 26 || sy < 24 || sy > h - 24) return;

      if (!isPriority) {
        for (let j = 0; j < placedX.length; j++) {
          if (Math.abs(placedX[j] - sx) < 44 && Math.abs(placedY[j] - sy) < 20) {
            return;
          }
        }
      }

      placedX.push(sx);
      placedY.push(sy);

      ctx.font = isPriority
        ? `700 12px 'Outfit', sans-serif`
        : `600 11px 'Outfit', sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      const text = n.idStr;
      if (isPriority) {
        if (n.labelWidth === 0) {
          n.labelWidth = ctx.measureText(text).width;
        }
        const textW = n.labelWidth;
        const padX = 6;
        const boxW = textW + padX * 2;
        const boxH = 18;
        const rx = sx - boxW * 0.5;
        const ry = sy - boxH - 2;

        ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.86)' : 'rgba(2, 6, 16, 0.72)';
        ctx.strokeStyle = isLight ? 'rgba(0, 0, 0, 0.22)' : 'rgba(255, 255, 255, 0.28)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(rx, ry, boxW, boxH, 6);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = isLight ? '#000000' : '#ffffff';
        ctx.fillText(text, sx, ry + boxH * 0.5 + 0.5);
      } else {
        const ty = sy - 8;
        if (isMobileText) {
          ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.9)' : 'rgba(2, 6, 16, 0.9)';
          ctx.fillText(text, sx + 1, ty + 1);
        } else {
          ctx.lineWidth = 3;
          ctx.strokeStyle = isLight ? 'rgba(255, 255, 255, 0.9)' : 'rgba(2, 6, 16, 0.9)';
          ctx.strokeText(text, sx, ty);
        }
        ctx.fillStyle = isLight ? 'rgba(15, 23, 42, 0.85)' : 'rgba(255, 255, 255, 0.85)';
        ctx.fillText(text, sx, ty);
      }
    };

    // Draw regular labels first so priority labels cleanly sit on top
    for (let i = 0; i < priorityNodes.length; i++) {
      // Reserve screen space for priority nodes first without drawing yet
      const n = priorityNodes[i];
      const x = n.x;
      const y = n.y + n.radius3D + 1.1;
      const z = n.z;
      const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
      if (cw <= 0) continue;
      const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
      const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
      const cz = m[2] * x + m[6] * y + m[10] * z + m[14];
      if (cz >= -cw && cz <= cw) {
        const invW = 1 / cw;
        placedX.push((cx * invW * 0.5 + 0.5) * w);
        placedY.push((-cy * invW * 0.5 + 0.5) * h);
      }
    }
    for (let i = 0; i < regularNodes.length; i++) {
      drawNodeLabel(regularNodes[i], false);
    }
    for (let i = 0; i < priorityNodes.length; i++) {
      drawNodeLabel(priorityNodes[i], true);
    }
  }, []);

  // Main render loop (strictly single-rAF guarded)
  drawRef.current = (time: number) => {
    rafIdRef.current = null;
    isInsideDrawRef.current = true;

    try {
      const t3 = threeRef.current;
      if (!t3) return;

      const rawDt = lastTimeRef.current ? time - lastTimeRef.current : 16.6;
      const dt = rawDt <= 0 || rawDt > 100 ? 16.6 : rawDt;
      lastTimeRef.current = time;
      const dtScale = dt / 16.6;

      const s = scratchRef.current;
      let needsNextFrame = false;

      // 1. Node layout morphing
      let positionsChanged = false;
      if (!isLayoutSettledRef.current) {
        let anyMoving = false;
        const factor = Math.min(1, 0.12 * dtScale);
        for (const node of nodesMapRef.current.values()) {
          const dx = node.targetX - node.x;
          const dy = node.targetY - node.y;
          const dz = node.targetZ - node.z;
          if (Math.abs(dx) > 0.04 || Math.abs(dy) > 0.04 || Math.abs(dz) > 0.04) {
            node.x += dx * factor;
            node.y += dy * factor;
            node.z += dz * factor;
            anyMoving = true;
            positionsChanged = true;
          } else if (dx !== 0 || dy !== 0 || dz !== 0) {
            node.x = node.targetX;
            node.y = node.targetY;
            node.z = node.targetZ;
            positionsChanged = true;
          }
        }
        if (anyMoving) {
          needsNextFrame = true;
        } else {
          isLayoutSettledRef.current = true;
        }
      }

      if (positionsChanged) {
        labelStateRef.current.dirty = true;
        updateNodePositions();
        updateEdgeGeometries(true);
        updateHoverEdgeMesh();
      } else {
        if (needsEdgeRebuildRef.current) {
          needsEdgeRebuildRef.current = false;
          updateEdgeGeometries(false);
        }
        if (needsHoverMeshUpdateRef.current) {
          needsHoverMeshUpdateRef.current = false;
          updateHoverEdgeMesh();
        }
      }

      // 2. Comet descent animation (O(1) incremental mesh update per frame)
      const active = activePathRef.current;
      if (active && active.nodes.length > 0) {
        const pathNodes = active.nodes;
        const maxIdx = pathNodes.length - 1;
        const progress = Math.min(active.progress, maxIdx);
        const currentIdx = Math.floor(progress);
        const fraction = progress - currentIdx;
        const isCurved = propsRef.current.edgeStyle === 'curved';

        if (t3.activeEdgeMesh) {
          const maxSegs = t3.activeEdgeCap;
          const activeRadius = 0.52;

          if (currentIdx < activeBuiltStepRef.current) {
            activeBuiltStepRef.current = 0;
            activeBuiltSegCountRef.current = 0;
          }
          let builtSegs = activeBuiltSegCountRef.current;
          for (let i = activeBuiltStepRef.current; i < currentIdx; i++) {
            const p0 = pathNodes[i];
            const p1 = pathNodes[i + 1];
            if (!isCurved) {
              if (builtSegs < maxSegs) {
                s.v0.set(p0.x, p0.y, p0.z);
                s.v1.set(p1.x, p1.y, p1.z);
                setCylinderMatrix(t3.activeEdgeMesh, builtSegs++, s.v0, s.v1, activeRadius);
              }
            } else {
              computeControlPoint3D(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, p0.id, p1.id, s.cp);
              s.v0.set(p0.x, p0.y, p0.z);
              for (let step = 1; step <= CURVE_SUBDIVISIONS && builtSegs < maxSegs; step++) {
                const u = step / CURVE_SUBDIVISIONS;
                const inv = 1 - u;
                s.v1.set(
                  inv * inv * p0.x + 2 * inv * u * s.cp.x + u * u * p1.x,
                  inv * inv * p0.y + 2 * inv * u * s.cp.y + u * u * p1.y,
                  inv * inv * p0.z + 2 * inv * u * s.cp.z + u * u * p1.z
                );
                setCylinderMatrix(t3.activeEdgeMesh, builtSegs++, s.v0, s.v1, activeRadius);
                s.v0.copy(s.v1);
              }
            }
          }
          activeBuiltStepRef.current = currentIdx;
          activeBuiltSegCountRef.current = builtSegs;

          let segIdx = builtSegs;
          let lightX = pathNodes[currentIdx].x;
          let lightY = pathNodes[currentIdx].y;
          let lightZ = pathNodes[currentIdx].z;

          if (currentIdx < maxIdx) {
            const p0 = pathNodes[currentIdx];
            const p1 = pathNodes[currentIdx + 1];

            if (isCurved) {
              computeControlPoint3D(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, p0.id, p1.id, s.cp);
              const steps = Math.max(1, Math.ceil(fraction * CURVE_SUBDIVISIONS));
              s.v0.set(p0.x, p0.y, p0.z);
              for (let step = 1; step <= steps && segIdx < maxSegs; step++) {
                const u = Math.min(fraction, (step / steps) * fraction);
                const inv = 1 - u;
                s.v1.set(
                  inv * inv * p0.x + 2 * inv * u * s.cp.x + u * u * p1.x,
                  inv * inv * p0.y + 2 * inv * u * s.cp.y + u * u * p1.y,
                  inv * inv * p0.z + 2 * inv * u * s.cp.z + u * u * p1.z
                );
                setCylinderMatrix(t3.activeEdgeMesh, segIdx++, s.v0, s.v1, activeRadius);
                s.v0.copy(s.v1);
              }
              const invU = 1 - fraction;
              lightX = invU * invU * p0.x + 2 * invU * fraction * s.cp.x + fraction * fraction * p1.x;
              lightY = invU * invU * p0.y + 2 * invU * fraction * s.cp.y + fraction * fraction * p1.y;
              lightZ = invU * invU * p0.z + 2 * invU * fraction * s.cp.z + fraction * fraction * p1.z;
            } else {
              lightX = p0.x + fraction * (p1.x - p0.x);
              lightY = p0.y + fraction * (p1.y - p0.y);
              lightZ = p0.z + fraction * (p1.z - p0.z);
              if (segIdx < maxSegs) {
                s.v0.set(p0.x, p0.y, p0.z);
                s.v1.set(lightX, lightY, lightZ);
                setCylinderMatrix(t3.activeEdgeMesh, segIdx++, s.v0, s.v1, activeRadius);
              }
            }
          }

          t3.activeEdgeMesh.count = segIdx;
          t3.activeEdgeMesh.visible = segIdx > 0;
          t3.activeEdgeMesh.instanceMatrix.needsUpdate = true;

          // Billboard visited rings
          if (t3.visitedRingMesh) {
            const ringCount = Math.min(currentIdx + 1, t3.visitedRingCap);
            for (let i = 0; i < ringCount; i++) {
              const n = pathNodes[i];
              s.dummy.position.set(n.x, n.y, n.z);
              s.dummy.quaternion.copy(t3.camera.quaternion);
              s.dummy.scale.setScalar(n.radius3D * 1.48);
              s.dummy.updateMatrix();
              t3.visitedRingMesh.setMatrixAt(i, s.dummy.matrix);
            }
            t3.visitedRingMesh.count = ringCount;
            t3.visitedRingMesh.visible = ringCount > 0;
            t3.visitedRingMesh.instanceMatrix.needsUpdate = true;
          }

          t3.cometGroup.visible = true;
          t3.cometGroup.position.set(lightX, lightY, lightZ);

          // Spawn wake particles while actively descending
          if (!active.finished && !propsRef.current.isPaused && Math.random() < 0.35) {
            if (t3.wakeParticles.length >= MAX_WAKE_PARTICLES) {
              t3.wakeParticles.shift();
            }
            t3.wakeParticles.push({
              x: lightX,
              y: lightY,
              z: lightZ,
              vx: (Math.random() - 0.5) * 0.25,
              vy: (Math.random() - 0.5) * 0.25,
              vz: (Math.random() - 0.5) * 0.25,
              alpha: 1.0,
            });
          }

          const refStepDist = 14.0;
          let currentEdgeDist = refStepDist;
          let nextEdgeDist = refStepDist;
          if (currentIdx < maxIdx) {
            const p0 = pathNodes[currentIdx];
            const p1 = pathNodes[currentIdx + 1];
            currentEdgeDist = Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z) || refStepDist;
            if (currentIdx + 1 < maxIdx) {
              const p2 = pathNodes[currentIdx + 2];
              nextEdgeDist = Math.hypot(p2.x - p1.x, p2.y - p1.y, p2.z - p1.z) || refStepDist;
            }
          }

          // Camera tracking ONLY while actively descending (releases cleanly once finished!)
          if (!active.finished && !isExploreModeRef.current && cameraGoalModeRef.current !== 'manual') {
            if (userMovedDuringFollowRef.current && lastCometPosRef.current) {
              const deltaX = lightX - lastCometPosRef.current.x;
              const deltaY = lightY - lastCometPosRef.current.y;
              const deltaZ = lightZ - lastCometPosRef.current.z;
              t3.controls.target.x += deltaX;
              t3.controls.target.y += deltaY;
              t3.controls.target.z += deltaZ;
              t3.camera.position.x += deltaX;
              t3.camera.position.y += deltaY;
              t3.camera.position.z += deltaZ;
            } else {
              const effectiveJump = Math.max(currentEdgeDist, nextEdgeDist * fraction);
              const baseDist = 56 + Math.min(64, effectiveJump * 1.1);
              const followDist = Math.max(16, Math.min(900, baseDist * followZoomScaleRef.current));
              const orbitAngle = progress * 0.065 + 0.5;
              goalTargetRef.current.set(lightX, lightY, lightZ);
              goalPosRef.current.set(
                lightX + Math.sin(orbitAngle) * followDist,
                lightY + followDist * 0.3,
                lightZ + Math.cos(orbitAngle) * followDist
              );
              cameraGoalModeRef.current = 'auto';
            }
            if (!lastCometPosRef.current) {
              lastCometPosRef.current = new THREE.Vector3(lightX, lightY, lightZ);
            } else {
              lastCometPosRef.current.set(lightX, lightY, lightZ);
            }
          }

          // Advance comet progress
          if (!active.finished && !propsRef.current.isPaused && active.progress < maxIdx) {
            const speedMultipliers = [0.008, 0.016, 0.028, 0.05, 0.09];
            const baseSpeed = speedMultipliers[propsRef.current.speed - 1] || 0.028;
            const distRatio = Math.max(1, Math.min(6, currentEdgeDist / refStepDist));
            const distanceScale = 1 / Math.pow(distRatio, 0.6);

            let turnFactor = 1.0;
            if (currentEdgeDist > refStepDist * 1.8) {
              turnFactor *= 0.65 + 0.35 * Math.sin(fraction * Math.PI);
            }
            if (nextEdgeDist > refStepDist * 2.0 && fraction > 0.65) {
              const approach = (fraction - 0.65) / 0.35;
              turnFactor *= 1 - 0.35 * approach;
            }

            active.progress += baseSpeed * distanceScale * turnFactor * dtScale;
            if (active.progress >= maxIdx) {
              active.progress = maxIdx;
              active.finished = true;
              if (cameraGoalModeRef.current === 'auto') {
                cameraGoalModeRef.current = 'none';
              }
              if (propsRef.current.onPathComplete) {
                propsRef.current.onPathComplete();
              }
            } else {
              needsNextFrame = true;
            }
          }
        }
      } else {
        t3.cometGroup.visible = false;
        if (t3.activeEdgeMesh) t3.activeEdgeMesh.visible = false;
        if (t3.visitedRingMesh) t3.visitedRingMesh.visible = false;
      }

      // 3. Update 3D wake particles
      const wake = t3.wakeParticles;
      if (wake.length > 0) {
        const posAttr = t3.wakeGeo.getAttribute('position') as THREE.BufferAttribute;
        const arr = posAttr.array as Float32Array;
        for (let i = wake.length - 1; i >= 0; i--) {
          const p = wake[i];
          p.x += p.vx * dtScale;
          p.y += p.vy * dtScale;
          p.z += p.vz * dtScale;
          p.alpha -= 0.028 * dtScale;
          if (p.alpha <= 0) {
            wake.splice(i, 1);
          }
        }
        for (let i = 0; i < wake.length; i++) {
          arr[i * 3] = wake[i].x;
          arr[i * 3 + 1] = wake[i].y;
          arr[i * 3 + 2] = wake[i].z;
        }
        posAttr.needsUpdate = true;
        t3.wakeGeo.setDrawRange(0, wake.length);
        t3.wakePoints.visible = wake.length > 0;
        if (wake.length > 0) needsNextFrame = true;
      } else {
        t3.wakePoints.visible = false;
      }

      // 4. Camera easing OR OrbitControls damping (with distance-scaled screen-space cutoff!)
      // Manual goals (zoom +, -, reset, focusOnNode) ALWAYS work even in Explore Mode!
      const goalMode = cameraGoalModeRef.current;
      const shouldEaseToGoal =
        !controlsMovingRef.current &&
        (goalMode === 'manual' || (goalMode === 'auto' && !isExploreModeRef.current));

      if (shouldEaseToGoal) {
        const isAutoFollow = Boolean(active && !active.finished && goalMode === 'auto');
        const ease = Math.min(1, (isAutoFollow ? 0.08 : 0.14) * dtScale);
        const posDist = t3.camera.position.distanceTo(goalPosRef.current);
        const tgtDist = t3.controls.target.distanceTo(goalTargetRef.current);
        if (posDist > 0.12 || tgtDist > 0.12) {
          t3.camera.position.lerp(goalPosRef.current, ease);
          t3.controls.target.lerp(goalTargetRef.current, ease);
          needsNextFrame = true;
        } else {
          t3.camera.position.copy(goalPosRef.current);
          t3.controls.target.copy(goalTargetRef.current);
          if (!isAutoFollow) {
            cameraGoalModeRef.current = 'none';
          }
        }
        t3.camera.lookAt(t3.controls.target);
      } else {
        const prevCamX = t3.camera.position.x;
        const prevCamY = t3.camera.position.y;
        const prevCamZ = t3.camera.position.z;
        const prevTgtX = t3.controls.target.x;
        const prevTgtY = t3.controls.target.y;
        const prevTgtZ = t3.controls.target.z;
        t3.controls.update();
        const camDx = t3.camera.position.x - prevCamX;
        const camDy = t3.camera.position.y - prevCamY;
        const camDz = t3.camera.position.z - prevCamZ;
        const tgtDx = t3.controls.target.x - prevTgtX;
        const tgtDy = t3.controls.target.y - prevTgtY;
        const tgtDz = t3.controls.target.z - prevTgtZ;
        const moveSq =
          camDx * camDx +
          camDy * camDy +
          camDz * camDz +
          tgtDx * tgtDx +
          tgtDy * tgtDy +
          tgtDz * tgtDz;
        const distSq = Math.max(1, t3.camera.position.distanceToSquared(t3.controls.target));
        const camMoved = moveSq / distSq > 1e-8;
        if (camMoved || controlsMovingRef.current) {
          needsNextFrame = true;
        }
      }

      // 5. Render WebGL frame + synced crisp 2D canvas labels
      t3.renderer.render(t3.scene, t3.camera);
      drawOverlayLabels(t3.camera, t3.controls.target);

      // 6. Position tooltip directly via DOM ref (zero React re-renders)
      const tooltipEl = tooltipElRef.current;
      const hovered = hoveredNodeRef.current;
      if (tooltipEl) {
        if (hovered) {
          const { width: w, height: h } = viewportRef.current;
          s.proj.set(hovered.x, hovered.y, hovered.z).project(t3.camera);
          if (s.proj.z >= -1 && s.proj.z <= 1 && w > 0 && h > 0) {
            const sx = (s.proj.x * 0.5 + 0.5) * w;
            const sy = (-s.proj.y * 0.5 + 0.5) * h;
            tooltipEl.style.opacity = '1';
            tooltipEl.style.transform = `translate3d(${(sx + 16).toFixed(1)}px, ${(sy - 16).toFixed(1)}px, 0) translate(0, -50%)`;
          } else {
            tooltipEl.style.opacity = '0';
          }
        } else {
          tooltipEl.style.opacity = '0';
        }
      }

      if (needsNextFrame && rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame((nextT) => drawRef.current(nextT));
      } else if (!needsNextFrame) {
        lastTimeRef.current = 0;
      }
    } finally {
      isInsideDrawRef.current = false;
    }
  };

  // Imperative handle matching CollatzTreeRef
  useImperativeHandle(ref, () => ({
    buildTree: (seed: number, onComplete: () => void) => {
      if (activeTaskRef.current.rafId !== undefined) {
        cancelAnimationFrame(activeTaskRef.current.rafId);
      }
      activeTaskRef.current.isRunning = true;
      lastSeedRef.current = seed;
      setIsAnimating(true);
      resetTreeData();

      activeTaskRef.current.rafId = requestAnimationFrame(() => {
        activeTaskRef.current.rafId = undefined;
        if (!activeTaskRef.current.isRunning) return;

        const topology = generateCollatzTopology(seed, propsRef.current.density);
        const nodesMap = nodesMapRef.current;
        const mainNodes: Node3D[] = [];
        const sideNodes: Node3D[] = [];
        const edgeList: Edge3D[] = [];
        const mainEdges: Edge3D[] = [];
        const sideEdges: Edge3D[] = [];
        const theme = themeRef.current;
        const a11yFrag = a11yContainerRef.current ? document.createDocumentFragment() : undefined;

        const rootNode = nodesMap.get(1)!;
        if (topology[0]) {
          rootNode.weight = topology[0].weight;
        }
        rootNode.radius3D = computeRadius3D(rootNode);
        computeNodeMetrics(rootNode);
        applyThemeToNode(rootNode, theme);
        mainNodes.push(rootNode);

        for (let i = 1; i < topology.length; i++) {
          const topo = topology[i];
          const parent = topo.parent !== null ? nodesMap.get(topo.parent) : undefined;
          if (!parent) continue;

          const jitterX = (Math.random() - 0.5) * 3.0;
          const jitterY = (Math.random() - 0.5) * 3.0;
          const jitterZ = (Math.random() - 0.5) * 3.0;

          const node: Node3D = {
            id: topo.id,
            idStr: topo.id.toString(),
            labelWidth: 0,
            x: parent.x + jitterX,
            y: parent.y + jitterY,
            z: parent.z + jitterZ,
            targetX: parent.x + jitterX,
            targetY: parent.y + jitterY,
            targetZ: parent.z + jitterZ,
            parent: parent.id,
            depth: topo.depth,
            isMainPath: topo.isMainPath,
            weight: topo.weight,
            radius: 0,
            hoveredRadius: 0,
            radius3D: computeRadius3D(topo),
            edgeWidth: 0,
            depthAlpha: Math.max(0.65, 1 - topo.depth / 100),
            nodeColor: '',
            sideEdgeColor: '',
            instanceIndex: 0,
          };

          computeNodeMetrics(node);
          applyThemeToNode(node, theme);
          nodesMap.set(node.id, node);

          if (node.isMainPath) {
            node.instanceIndex = mainNodes.length;
            mainNodes.push(node);
          } else {
            node.instanceIndex = sideNodes.length;
            sideNodes.push(node);
          }

          const [curveParamX, curveParamY] = computeEdgeCurveParams(parent.id, node.id);
          const edge: Edge3D = {
            source: parent,
            target: node,
            isMain: node.isMainPath,
            curveParamX,
            curveParamY,
          };
          edgeList.push(edge);
          if (edge.isMain) {
            mainEdges.push(edge);
          } else {
            sideEdges.push(edge);
          }

          if (a11yFrag && nodesMap.size <= 2000) {
            const btn = document.createElement('button');
            btn.className = 'sr-only';
            btn.dataset.nodeId = node.idStr;
            btn.textContent = `Node ${node.id}, ${node.id % 2 === 0 ? 'even' : 'odd'}, ${node.depth} steps to one. Press enter to use as seed.`;
            a11yFrag.appendChild(btn);
          }
        }

        if (a11yFrag && a11yContainerRef.current) {
          a11yContainerRef.current.appendChild(a11yFrag);
        }

        mainNodesRef.current = mainNodes;
        sideNodesRef.current = sideNodes;
        edgesRef.current = edgeList;
        mainEdgesRef.current = mainEdges;
        sideEdgesRef.current = sideEdges;

        computeLayout3D(nodesMap, propsRef.current.shape3D, propsRef.current.density);
        isLayoutSettledRef.current = false;

        rebuildSceneMeshes();
        setFramingGoal('auto');

        activeTaskRef.current.isRunning = false;
        setIsAnimating(false);
        scheduleDraw();
        onComplete();
      });
    },
    followPathDown: (seed: number) => {
      const fullPath: Node3D[] = [];
      let c: number | null = seed;
      while (c !== null) {
        const n: Node3D | undefined = nodesMapRef.current.get(c);
        if (!n) break;
        fullPath.push(n);
        c = n.parent;
      }
      userMovedDuringFollowRef.current = false;
      followZoomScaleRef.current = 1.0;
      lastCometPosRef.current = null;
      activeBuiltStepRef.current = 0;
      activeBuiltSegCountRef.current = 0;
      cameraGoalModeRef.current = 'auto';
      activePathRef.current = {
        nodes: fullPath,
        progress: 0,
        finished: false,
      };
      scheduleDraw();
    },
    setExploreMode: (explore: boolean) => {
      isExploreModeRef.current = explore;
      if (explore && cameraGoalModeRef.current === 'auto') {
        cameraGoalModeRef.current = 'none';
      }
      scheduleDraw();
    },
    focusOnNode: (id: number) => {
      const node = nodesMapRef.current.get(id);
      const t3 = threeRef.current;
      if (!node || !t3) return;
      const offset = new THREE.Vector3().subVectors(t3.camera.position, t3.controls.target);
      if (offset.lengthSq() < 1) {
        offset.set(16, 10, 26);
      } else {
        offset.normalize().multiplyScalar(34);
      }
      goalTargetRef.current.set(node.x, node.y, node.z);
      goalPosRef.current.set(node.x + offset.x, node.y + offset.y, node.z + offset.z);
      cameraGoalModeRef.current = 'manual';
      setHoveredNode(node);
      scheduleDraw();
    },
    recalculateLayout: () => {
      recalculateLayoutInternal(true);
    },
    stopBuilding: () => {
      if (activeTaskRef.current.rafId !== undefined) {
        cancelAnimationFrame(activeTaskRef.current.rafId);
        activeTaskRef.current.rafId = undefined;
      }
      activeTaskRef.current.isRunning = false;
      setIsAnimating(false);
    },
    zoomIn: () => {
      const t3 = threeRef.current;
      if (!t3) return;
      const isAutoFollowing = Boolean(
        activePathRef.current &&
          !activePathRef.current.finished &&
          !isExploreModeRef.current &&
          !userMovedDuringFollowRef.current
      );
      if (isAutoFollowing) {
        followZoomScaleRef.current = Math.max(0.3, followZoomScaleRef.current / 1.4);
        scheduleDraw();
        return;
      }
      const baseTarget =
        cameraGoalModeRef.current === 'manual' ? goalTargetRef.current : t3.controls.target;
      const basePos =
        cameraGoalModeRef.current === 'manual' ? goalPosRef.current : t3.camera.position;
      const offset = new THREE.Vector3().subVectors(basePos, baseTarget);
      const newLen = Math.max(14, offset.length() / 1.45);
      offset.setLength(newLen);
      goalTargetRef.current.copy(baseTarget);
      goalPosRef.current.copy(baseTarget).add(offset);
      cameraGoalModeRef.current = 'manual';
      scheduleDraw();
    },
    zoomOut: () => {
      const t3 = threeRef.current;
      if (!t3) return;
      const isAutoFollowing = Boolean(
        activePathRef.current &&
          !activePathRef.current.finished &&
          !isExploreModeRef.current &&
          !userMovedDuringFollowRef.current
      );
      if (isAutoFollowing) {
        followZoomScaleRef.current = Math.min(4.0, followZoomScaleRef.current * 1.4);
        scheduleDraw();
        return;
      }
      const baseTarget =
        cameraGoalModeRef.current === 'manual' ? goalTargetRef.current : t3.controls.target;
      const basePos =
        cameraGoalModeRef.current === 'manual' ? goalPosRef.current : t3.camera.position;
      const offset = new THREE.Vector3().subVectors(basePos, baseTarget);
      const newLen = Math.min(3600, offset.length() * 1.45);
      offset.setLength(newLen);
      goalTargetRef.current.copy(baseTarget);
      goalPosRef.current.copy(baseTarget).add(offset);
      cameraGoalModeRef.current = 'manual';
      scheduleDraw();
    },
    resetView: () => {
      userMovedDuringFollowRef.current = true;
      followZoomScaleRef.current = 1.0;
      setFramingGoal('manual');
      scheduleDraw();
    },
    exportImage: () => {
      const t3 = threeRef.current;
      if (!t3) return null;
      t3.renderer.render(t3.scene, t3.camera);
      try {
        return t3.renderer.domElement.toDataURL('image/png');
      } catch {
        return null;
      }
    },
  }));

  // Initialize Three.js scene, OrbitControls, 2D label overlay, and pointer picking
  useEffect(() => {
    const container = containerRef.current;
    const canvasHost = canvasHostRef.current;
    const labelCanvas = labelCanvasRef.current;
    if (!container || !canvasHost || !labelCanvas) return;

    isCoarsePointerRef.current =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches;

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    viewportRef.current = { width, height, dpr };

    labelCanvas.width = Math.round(width * dpr);
    labelCanvas.height = Math.round(height * dpr);
    labelCanvas.style.display = propsRef.current.showLabels ? 'block' : 'none';
    labelCtxRef.current = labelCanvas.getContext('2d');

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    canvasHost.innerHTML = '';
    canvasHost.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const isLight = propsRef.current.palette === 'light';
    const bgHex = isLight ? 0xffffff : 0x020610;
    const fogDensity = isLight ? 0.00018 : 0.00024;
    scene.background = new THREE.Color(bgHex);
    const fog = new THREE.FogExp2(bgHex, fogDensity);
    scene.fog = fog;

    const camera = new THREE.PerspectiveCamera(50, width / height, 0.5, 10000);
    camera.position.set(0, 12, 46);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.075;
    controls.rotateSpeed = 0.78;
    controls.zoomSpeed = 1.1;
    controls.panSpeed = 0.85;
    controls.minDistance = 12;
    controls.maxDistance = 4200;
    controls.target.set(0, 2, 0);

    const onControlsStart = () => {
      controlsMovingRef.current = true;
      setHasInteracted(true);
      if (activePathRef.current && !activePathRef.current.finished) {
        userMovedDuringFollowRef.current = true;
      }
      cameraGoalModeRef.current = 'none';
      scheduleDraw();
    };
    const onControlsChange = () => {
      if (!isInsideDrawRef.current) {
        scheduleDraw();
      }
    };
    const onControlsEnd = () => {
      controlsMovingRef.current = false;
      scheduleDraw();
    };
    controls.addEventListener('start', onControlsStart);
    controls.addEventListener('change', onControlsChange);
    controls.addEventListener('end', onControlsEnd);

    const ambientLight = new THREE.AmbientLight(0xffffff, 1.35);
    scene.add(ambientLight);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.05);
    keyLight.position.set(160, 260, 180);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x88ccff, 0.65);
    rimLight.position.set(-180, -80, -160);
    scene.add(rimLight);

    const glowTex = createSoftGlowTexture();

    // 3D Starfield
    const starCount = 500;
    const starPositions = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const r = 480 + Math.random() * 2000;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      starPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPositions[i * 3 + 1] = r * Math.cos(phi) + 120;
      starPositions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    const starMat = new THREE.PointsMaterial({
      size: 5.5,
      map: glowTex,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      color: 0xe2f3ff,
    });
    const starField = new THREE.Points(starGeo, starMat);
    scene.add(starField);

    const mainSphereGeo = new THREE.SphereGeometry(1, 14, 10);
    const cylinderGeo = new THREE.CylinderGeometry(1, 1, 1, 5, 1, true);
    const ringGeo = new THREE.RingGeometry(0.92, 1.18, 16);

    const computePointScale = (h: number, pixelRatio: number) =>
      (h * pixelRatio) / (2 * Math.tan(THREE.MathUtils.degToRad(25)));

    const sidePointsMat = new THREE.ShaderMaterial({
      vertexShader: IMPOSTOR_VERTEX_SHADER,
      fragmentShader: IMPOSTOR_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: true,
      uniforms: {
        uScale: { value: computePointScale(height, dpr) * 2.0 },
        uIsLight: { value: isLight ? 1.0 : 0.0 },
      },
    });

    const mainNodeMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const sideEdgeMat = new THREE.ShaderMaterial({
      vertexShader: SIDE_EDGE_VERTEX_SHADER,
      fragmentShader: SIDE_EDGE_FRAGMENT_SHADER,
      transparent: true,
      blending: isLight ? THREE.NormalBlending : THREE.AdditiveBlending,
      depthWrite: isLight,
      uniforms: {
        uIsCurved: { value: propsRef.current.edgeStyle === 'curved' ? 1.0 : 0.0 },
        uOpacity: { value: isLight ? 0.6 : 0.72 },
        uFogColor: { value: new THREE.Color(bgHex) },
        uFogDensity: { value: fogDensity },
      },
    });
    const mainEdgeMat = new THREE.MeshBasicMaterial({
      color: 0x00f0ff,
      transparent: true,
      opacity: 0.95,
    });
    const hoverEdgeMat = new THREE.MeshBasicMaterial({
      color: 0xff00b8,
      transparent: true,
      opacity: 0.96,
    });
    const hoverHaloMat = new THREE.MeshBasicMaterial({
      color: 0xff00b8,
      transparent: true,
      opacity: 0.38,
      wireframe: true,
    });
    const hoverHaloMesh = new THREE.Mesh(mainSphereGeo, hoverHaloMat);
    hoverHaloMesh.visible = false;
    scene.add(hoverHaloMesh);

    const activeEdgeMat = new THREE.MeshBasicMaterial({
      color: 0x00ffaa,
      transparent: true,
      opacity: 0.92,
    });
    const visitedRingMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
    });

    const cometGroup = new THREE.Group();
    cometGroup.visible = false;
    const cometCoreMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const cometCore = new THREE.Mesh(mainSphereGeo, cometCoreMat);
    cometCore.scale.setScalar(1.9);
    cometGroup.add(cometCore);

    const cometHaloMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: 0x00ffaa,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const cometHalo = new THREE.Sprite(cometHaloMat);
    cometHalo.scale.setScalar(13);
    cometGroup.add(cometHalo);
    scene.add(cometGroup);

    const wakeGeo = new THREE.BufferGeometry();
    wakeGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_WAKE_PARTICLES * 3), 3));
    wakeGeo.setDrawRange(0, 0);
    const wakeMat = new THREE.PointsMaterial({
      size: 4.0,
      map: glowTex,
      color: 0x00ffaa,
      transparent: true,
      opacity: 0.75,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const wakePoints = new THREE.Points(wakeGeo, wakeMat);
    wakePoints.frustumCulled = false;
    wakePoints.visible = false;
    scene.add(wakePoints);

    threeRef.current = {
      renderer,
      scene,
      camera,
      controls,
      fog,
      ambientLight,
      keyLight,
      rimLight,
      starField,
      starMat,
      mainSphereGeo,
      cylinderGeo,
      ringGeo,
      glowTex,
      sidePoints: null,
      sidePointsGeo: null,
      sidePointsCap: 0,
      sidePointsMat,
      mainNodeMesh: null,
      mainNodeCap: 0,
      mainNodeMat,
      sideEdgeLines: null,
      sideEdgeGeo: null,
      sideEdgeCap: 0,
      sideEdgeMat,
      mainEdgeMesh: null,
      mainEdgeCap: 0,
      mainEdgeMat,
      hoverEdgeMesh: null,
      hoverEdgeCap: 0,
      hoverEdgeMat,
      hoverHaloMesh,
      hoverHaloMat,
      activeEdgeMesh: null,
      activeEdgeCap: 0,
      activeEdgeMat,
      visitedRingMesh: null,
      visitedRingCap: 0,
      visitedRingMat,
      cometGroup,
      cometCoreMat,
      cometHaloMat,
      wakePoints,
      wakeGeo,
      wakeMat,
      wakeParticles: [],
      hasCompiled: false,
    };

    initSingleNode();

    const handleResize = () => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w <= 0 || h <= 0) return;
      const nextDpr = Math.min(window.devicePixelRatio || 1, 1.5);
      viewportRef.current = { width: w, height: h, dpr: nextDpr };
      labelCanvas.width = Math.round(w * nextDpr);
      labelCanvas.height = Math.round(h * nextDpr);
      labelStateRef.current.dirty = true;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(nextDpr);
      renderer.setSize(w, h);
      sidePointsMat.uniforms.uScale.value = computePointScale(h, nextDpr) * 2.0;
      scheduleDraw();
    };
    window.addEventListener('resize', handleResize);

    // Delegated a11y listeners
    const a11yEl = a11yContainerRef.current;
    const handleA11yClick = (e: Event) => {
      const btn = (e.target as HTMLElement | null)?.closest('button[data-node-id]') as HTMLButtonElement | null;
      if (!btn) return;
      const id = Number(btn.dataset.nodeId);
      if (id && propsRef.current.onSelectNode) {
        propsRef.current.onSelectNode(id);
      }
    };
    const handleA11yFocusIn = (e: FocusEvent) => {
      const btn = (e.target as HTMLElement | null)?.closest('button[data-node-id]') as HTMLButtonElement | null;
      if (!btn) return;
      const id = Number(btn.dataset.nodeId);
      const n = nodesMapRef.current.get(id);
      if (n) {
        setHoveredNode(n);
        goalTargetRef.current.set(n.x, n.y, n.z);
        goalPosRef.current.set(n.x + 16, n.y + 10, n.z + 26);
        cameraGoalModeRef.current = 'manual';
        scheduleDraw();
      }
    };
    a11yEl?.addEventListener('click', handleA11yClick);
    a11yEl?.addEventListener('focusin', handleA11yFocusIn);

    // Fast O(N) screen-space 3D node picking (<0.05ms via pre-multiplied projScreenMatrix + clip-space rejection)
    let startX = 0;
    let startY = 0;
    let isPointerDown = false;
    let longPressTimer: ReturnType<typeof setTimeout> | null = null;
    let touchHoverTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingTouchNode: Node3D | null = null;
    let touchMoved = false;
    let hoverRafId: number | null = null;
    let pendingHoverX = 0;
    let pendingHoverY = 0;

    const clearLongPress = () => {
      if (longPressTimer) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
      }
      if (touchHoverTimer) {
        clearTimeout(touchHoverTimer);
        touchHoverTimer = null;
      }
      pendingTouchNode = null;
      setHoldingNodeId(null);
    };

    const pickNodeAtScreenPos = (clientX: number, clientY: number, pxRadius = 18): Node3D | null => {
      const t = threeRef.current;
      if (!t) return null;
      const rect = renderer.domElement.getBoundingClientRect();
      const mx = clientX - rect.left;
      const my = clientY - rect.top;
      if (mx < 0 || my < 0 || mx > rect.width || my > rect.height) return null;

      const s = scratchRef.current;
      s.projScreenMatrix.multiplyMatrices(t.camera.projectionMatrix, t.camera.matrixWorldInverse);
      const m = s.projScreenMatrix.elements;

      let bestNode: Node3D | null = null;
      let bestScore = Infinity;
      const maxDistSq = pxRadius * pxRadius;

      for (const node of nodesMapRef.current.values()) {
        const x = node.x;
        const y = node.y;
        const z = node.z;
        const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
        if (cw <= 0) continue;
        const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
        if (cx < -cw || cx > cw) continue;
        const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
        if (cy < -cw || cy > cw) continue;
        const cz = m[2] * x + m[6] * y + m[10] * z + m[14];
        if (cz < -cw || cz > cw) continue;

        const invW = 1 / cw;
        const sx = (cx * invW * 0.5 + 0.5) * rect.width;
        const sy = (-cy * invW * 0.5 + 0.5) * rect.height;
        const dx = sx - mx;
        const dy = sy - my;
        const dSq = dx * dx + dy * dy;
        if (dSq < maxDistSq) {
          const ndcZ = cz * invW;
          const score = dSq + (ndcZ + 1) * 45 - (node.isMainPath ? 30 : 0);
          if (score < bestScore) {
            bestScore = score;
            bestNode = node;
          }
        }
      }
      return bestNode;
    };

    const domEl = renderer.domElement;

    const handleMouseMove = (e: MouseEvent) => {
      if (isPointerDown) {
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (dx * dx + dy * dy > 80) {
          clearLongPress();
        }
        return;
      }
      pendingHoverX = e.clientX;
      pendingHoverY = e.clientY;
      if (hoverRafId === null) {
        hoverRafId = requestAnimationFrame(() => {
          hoverRafId = null;
          const closest = pickNodeAtScreenPos(pendingHoverX, pendingHoverY);
          setHoveredNode((prev) => (prev?.id !== closest?.id ? closest : prev));
        });
      }
    };

    const handleMouseDown = (e: MouseEvent) => {
      isPointerDown = true;
      startX = e.clientX;
      startY = e.clientY;
      const closest = pickNodeAtScreenPos(e.clientX, e.clientY);
      if (closest) {
        setHoveredNode(closest);
        setHoldingNodeId(closest.id);
        longPressTimer = setTimeout(() => {
          if (propsRef.current.onRequestSeed) {
            propsRef.current.onRequestSeed(closest.id);
          }
          setHoldingNodeId(null);
        }, 2000);
      }
    };

    const handleMouseUp = () => {
      isPointerDown = false;
      clearLongPress();
    };

    const handleMouseLeave = () => {
      isPointerDown = false;
      clearLongPress();
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 1) {
        const touch = e.touches[0];
        startX = touch.clientX;
        startY = touch.clientY;
        touchMoved = false;
        const closest = pickNodeAtScreenPos(touch.clientX, touch.clientY, 28);
        pendingTouchNode = closest;
        if (closest) {
          // Defer hover & holding state slightly so 1-finger orbit drags don't trigger React re-renders
          touchHoverTimer = setTimeout(() => {
            touchHoverTimer = null;
            if (!touchMoved && pendingTouchNode) {
              setHoveredNode(pendingTouchNode);
              setHoldingNodeId(pendingTouchNode.id);
            }
          }, 120);
          longPressTimer = setTimeout(() => {
            if (!touchMoved && propsRef.current.onRequestSeed) {
              propsRef.current.onRequestSeed(closest.id);
            }
            setHoldingNodeId(null);
          }, 2000);
        }
      } else {
        touchMoved = true;
        clearLongPress();
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 1) {
        const touch = e.touches[0];
        const dx = touch.clientX - startX;
        const dy = touch.clientY - startY;
        if (dx * dx + dy * dy > 64) {
          touchMoved = true;
          clearLongPress();
        }
      } else {
        touchMoved = true;
        clearLongPress();
      }
    };

    const handleTouchEnd = () => {
      if (!touchMoved && pendingTouchNode) {
        setHoveredNode(pendingTouchNode);
      }
      clearLongPress();
    };

    domEl.addEventListener('mousemove', handleMouseMove);
    domEl.addEventListener('mousedown', handleMouseDown);
    domEl.addEventListener('mouseup', handleMouseUp);
    domEl.addEventListener('mouseleave', handleMouseLeave);
    domEl.addEventListener('touchstart', handleTouchStart, { passive: true });
    domEl.addEventListener('touchmove', handleTouchMove, { passive: true });
    domEl.addEventListener('touchend', handleTouchEnd);
    domEl.addEventListener('touchcancel', handleTouchEnd);

    scheduleDraw();

    const activeTask = activeTaskRef.current;
    return () => {
      window.removeEventListener('resize', handleResize);
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      if (hoverRafId !== null) cancelAnimationFrame(hoverRafId);
      if (activeTask.rafId !== undefined) cancelAnimationFrame(activeTask.rafId);

      clearLongPress();
      a11yEl?.removeEventListener('click', handleA11yClick);
      a11yEl?.removeEventListener('focusin', handleA11yFocusIn);

      domEl.removeEventListener('mousemove', handleMouseMove);
      domEl.removeEventListener('mousedown', handleMouseDown);
      domEl.removeEventListener('mouseup', handleMouseUp);
      domEl.removeEventListener('mouseleave', handleMouseLeave);
      domEl.removeEventListener('touchstart', handleTouchStart);
      domEl.removeEventListener('touchmove', handleTouchMove);
      domEl.removeEventListener('touchend', handleTouchEnd);
      domEl.removeEventListener('touchcancel', handleTouchEnd);

      controls.removeEventListener('start', onControlsStart);
      controls.removeEventListener('change', onControlsChange);
      controls.removeEventListener('end', onControlsEnd);
      controls.dispose();

      const t = threeRef.current;
      if (t) {
        disposeObject(t.scene, t.sidePoints);
        disposeObject(t.scene, t.mainNodeMesh);
        disposeObject(t.scene, t.sideEdgeLines);
        disposeObject(t.scene, t.mainEdgeMesh);
        disposeObject(t.scene, t.hoverEdgeMesh);
        disposeObject(t.scene, t.activeEdgeMesh);
        disposeObject(t.scene, t.visitedRingMesh);

        starGeo.dispose();
        t.starMat.dispose();
        t.mainSphereGeo.dispose();
        t.cylinderGeo.dispose();
        t.ringGeo.dispose();
        t.glowTex.dispose();
        t.sidePointsMat.dispose();
        t.mainNodeMat.dispose();
        t.sideEdgeMat.dispose();
        t.mainEdgeMat.dispose();
        t.hoverEdgeMat.dispose();
        t.hoverHaloMat.dispose();
        t.activeEdgeMat.dispose();
        t.visitedRingMat.dispose();
        t.cometCoreMat.dispose();
        t.cometHaloMat.dispose();
        t.wakeGeo.dispose();
        t.wakeMat.dispose();
        t.renderer.dispose();
        threeRef.current = null;
      }
      canvasHost.innerHTML = '';
    };
  }, [initSingleNode, scheduleDraw]);

  return (
    <div ref={containerRef} className="canvas-container" style={{ position: 'relative' }}>
      <div
        ref={a11yContainerRef}
        className="sr-only"
        aria-label="Collatz 3D Tree Nodes. Tab to navigate through the tree."
      />

      <div ref={canvasHostRef} className="webgl-host" />
      <canvas ref={labelCanvasRef} className="labels-canvas-3d" aria-hidden="true" />

      {!hasInteracted && (
        <div className="orbit-hint-3d" aria-hidden="true">
          drag to orbit · scroll to zoom · right-drag to pan
        </div>
      )}

      {isAnimating && (
        <div className="growing-indicator">
          computing...
        </div>
      )}

      <div
        ref={tooltipElRef}
        className="canvas-tooltip"
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          opacity: 0,
          pointerEvents: 'none',
          zIndex: 100,
        }}
      >
        {hoveredNode && (
          <>
            <div className="tooltip-header">
              <span>#{hoveredNode.id}</span>
              <span>{hoveredNode.id % 2 === 0 ? 'even' : 'odd'}</span>
            </div>
            <div>
              <div className="tooltip-row">
                <span>next step:</span>
                <span>
                  {hoveredNode.id % 2 === 0
                    ? `${hoveredNode.id} ÷ 2 = ${hoveredNode.id / 2}`
                    : `3 × ${hoveredNode.id} + 1 = ${hoveredNode.id * 3 + 1}`}
                </span>
              </div>
              <div className="tooltip-row">
                <span>steps to one:</span>
                <span>{hoveredNode.depth}</span>
              </div>
              {hoveredNode.parent && (
                <div className="tooltip-row">
                  <span>parent:</span>
                  <span>#{hoveredNode.parent}</span>
                </div>
              )}
            </div>
            <div className="tooltip-footer">
              {holdingNodeId === hoveredNode.id ? (
                <div className="hold-indicator">
                  <div className="hold-bar-fill" />
                  <span>planting seed...</span>
                </div>
              ) : (
                <span>hold for 2s to plant as seed</span>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
});

CollatzTree3D.displayName = 'CollatzTree3D';

export default memo(CollatzTree3D);
