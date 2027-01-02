/**
 * 原生 3D 立体几何透视投影、动态平面截面与展开图折叠动画引擎（零第三方依赖）。
 * 支持全部 8 种 K12 立体几何体：
 * 正方体、长方体、正三棱锥、正四棱锥、正三棱柱、圆柱、圆锥、球体。
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Camera3D {
  /** 方位角（度） */
  yawDeg: number;
  /** 仰角（度） */
  pitchDeg: number;
  /** 透视焦距距离 */
  distance: number;
  /** 缩放倍率 */
  zoom: number;
  /** 投影中心 X */
  cx: number;
  /** 投影中心 Y */
  cy: number;
}

export interface ProjectedPoint2D {
  x: number;
  y: number;
  depth: number;
}

export type Solid3DType =
  | "cube"
  | "cuboid"
  | "tetrahedron"
  | "square-pyramid"
  | "triangular-prism"
  | "cylinder"
  | "cone"
  | "sphere";

export interface Solid3DParams {
  /** 棱长/长 a */
  a: number;
  /** 宽 b（长方体） */
  b: number;
  /** 高 h */
  h: number;
  /** 底面半径 / 球半径 r */
  r: number;
}

export interface Solid3DMeta {
  id: Solid3DType;
  labelZh: string;
  supportsNet: boolean;
  paramFields: readonly ("a" | "b" | "h" | "r")[];
}

export const SOLID_3D_CATALOG: readonly Solid3DMeta[] = [
  { id: "cube", labelZh: "正方体", supportsNet: true, paramFields: ["a"] },
  { id: "cuboid", labelZh: "长方体", supportsNet: true, paramFields: ["a", "b", "h"] },
  { id: "tetrahedron", labelZh: "正三棱锥", supportsNet: true, paramFields: ["a", "h"] },
  { id: "square-pyramid", labelZh: "正四棱锥", supportsNet: true, paramFields: ["a", "h"] },
  { id: "triangular-prism", labelZh: "正三棱柱", supportsNet: true, paramFields: ["a", "h"] },
  { id: "cylinder", labelZh: "圆柱", supportsNet: true, paramFields: ["r", "h"] },
  { id: "cone", labelZh: "圆锥", supportsNet: true, paramFields: ["r", "h"] },
  { id: "sphere", labelZh: "球体", supportsNet: false, paramFields: ["r"] },
];

export const VIEW_PRESETS_3D = {
  isometric: { label: "等轴测", yawDeg: 38, pitchDeg: 26 },
  front: { label: "正视图", yawDeg: 0, pitchDeg: 0 },
  top: { label: "俯视图", yawDeg: 0, pitchDeg: 88 },
  side: { label: "侧视图", yawDeg: 90, pitchDeg: 0 },
} as const;

export interface Face3D {
  id: string;
  vertices: Vec3[];
  fillVar: string;
  opacity?: number;
  isBase?: boolean;
}

export interface SolidMetrics {
  volume: number;
  surfaceArea: number;
  lateralArea: number;
  volumeFormula: string;
  surfaceAreaFormula: string;
}

export interface CrossSectionResult {
  points: Vec3[];
  area: number;
  shapeLabel: string;
}

const EPS = 1e-7;

/* ==========================================================================
 * 1. 3D 向量与透视投影
 * ========================================================================== */

function sub3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function add3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function scale3(v: Vec3, s: number): Vec3 {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

function dot3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function norm3(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len < EPS) return { x: 0, y: 0, z: 1 };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

/**
 * Rodrigues 公式：将点 p 绕过 axisOrigin、方向为 axisDir 的 3D 轴旋转 angleRad 弧度。
 */
export function rotateAroundAxis3D(
  p: Vec3,
  axisOrigin: Vec3,
  axisDir: Vec3,
  angleRad: number,
): Vec3 {
  if (Math.abs(angleRad) < 1e-9) return p;
  const k = norm3(axisDir);
  const v = sub3(p, axisOrigin);
  const cosA = Math.cos(angleRad);
  const sinA = Math.sin(angleRad);
  const term1 = scale3(v, cosA);
  const term2 = scale3(cross3(k, v), sinA);
  const term3 = scale3(k, dot3(k, v) * (1 - cosA));
  return add3(axisOrigin, add3(add3(term1, term2), term3));
}

export function projectPoint3D(
  pt: Vec3,
  camera: Camera3D,
  centerZ = 0,
): ProjectedPoint2D {
  const yaw = (camera.yawDeg * Math.PI) / 180;
  const pitch = (camera.pitchDeg * Math.PI) / 180;

  const px = pt.x;
  const py = pt.y;
  const pz = pt.z - centerZ;

  // 绕 Z 轴水平旋转 yaw
  const x1 = px * Math.cos(yaw) - py * Math.sin(yaw);
  const y1 = px * Math.sin(yaw) + py * Math.cos(yaw);
  const z1 = pz;

  // 绕 X 轴俯仰旋转 pitch（相机看向前方 +y）
  const y2 = y1 * Math.cos(pitch) - z1 * Math.sin(pitch);
  const z2 = y1 * Math.sin(pitch) + z1 * Math.cos(pitch);

  const dist = Math.max(4, camera.distance);
  const persp = dist / Math.max(1.2, dist + y2);
  const scale = camera.zoom * 54 * persp;

  return {
    x: camera.cx + x1 * scale,
    y: camera.cy - z2 * scale,
    depth: y2,
  };
}

export function getSolidHeight(type: Solid3DType, params: Solid3DParams): number {
  switch (type) {
    case "cube":
      return params.a;
    case "sphere":
      return params.r * 2;
    default:
      return params.h;
  }
}

/* ==========================================================================
 * 2. 表面积与体积公式及精确数值
 * ========================================================================== */

export function computeSolidMetrics(type: Solid3DType, params: Solid3DParams): SolidMetrics {
  const { a, b, h, r } = params;
  switch (type) {
    case "cube":
      return {
        volume: a * a * a,
        surfaceArea: 6 * a * a,
        lateralArea: 4 * a * a,
        volumeFormula: "V = a³",
        surfaceAreaFormula: "S = 6a²",
      };
    case "cuboid":
      return {
        volume: a * b * h,
        surfaceArea: 2 * (a * b + a * h + b * h),
        lateralArea: 2 * (a + b) * h,
        volumeFormula: "V = a·b·h",
        surfaceAreaFormula: "S = 2(ab + ah + bh)",
      };
    case "tetrahedron": {
      const baseArea = (Math.sqrt(3) / 4) * a * a;
      const inradius = (Math.sqrt(3) / 6) * a;
      const slantH = Math.hypot(h, inradius);
      const lateralArea = 3 * (0.5 * a * slantH);
      return {
        volume: (baseArea * h) / 3,
        surfaceArea: baseArea + lateralArea,
        lateralArea,
        volumeFormula: "V = (1/3)·S底·h = (√3/12)·a²·h",
        surfaceAreaFormula: "S = (√3/4)a² + (3/2)a·h斜",
      };
    }
    case "square-pyramid": {
      const baseArea = a * a;
      const slantH = Math.hypot(h, a / 2);
      const lateralArea = 4 * (0.5 * a * slantH);
      return {
        volume: (baseArea * h) / 3,
        surfaceArea: baseArea + lateralArea,
        lateralArea,
        volumeFormula: "V = (1/3)·a²·h",
        surfaceAreaFormula: "S = a² + 2a·√(h² + (a/2)²)",
      };
    }
    case "triangular-prism": {
      const baseArea = (Math.sqrt(3) / 4) * a * a;
      const lateralArea = 3 * a * h;
      return {
        volume: baseArea * h,
        surfaceArea: 2 * baseArea + lateralArea,
        lateralArea,
        volumeFormula: "V = S底·h = (√3/4)·a²·h",
        surfaceAreaFormula: "S = (√3/2)a² + 3ah",
      };
    }
    case "cylinder": {
      const baseArea = Math.PI * r * r;
      const lateralArea = 2 * Math.PI * r * h;
      return {
        volume: baseArea * h,
        surfaceArea: 2 * baseArea + lateralArea,
        lateralArea,
        volumeFormula: "V = πr²h",
        surfaceAreaFormula: "S = 2πr² + 2πrh",
      };
    }
    case "cone": {
      const baseArea = Math.PI * r * r;
      const slantL = Math.hypot(r, h);
      const lateralArea = Math.PI * r * slantL;
      return {
        volume: (baseArea * h) / 3,
        surfaceArea: baseArea + lateralArea,
        lateralArea,
        volumeFormula: "V = (1/3)πr²h",
        surfaceAreaFormula: "S = πr² + πr·√(r² + h²)",
      };
    }
    case "sphere":
      return {
        volume: (4 / 3) * Math.PI * r * r * r,
        surfaceArea: 4 * Math.PI * r * r,
        lateralArea: 4 * Math.PI * r * r,
        volumeFormula: "V = (4/3)πr³",
        surfaceAreaFormula: "S = 4πr²",
      };
  }
}

/* ==========================================================================
 * 3. 立体网格与展开图折叠动画生成（unfold ∈ [0, 1]）
 * ========================================================================== */

function equilateralBaseVertices(a: number): [Vec3, Vec3, Vec3] {
  const R = a / Math.sqrt(3);
  const rIn = a / (2 * Math.sqrt(3));
  return [
    { x: -a / 2, y: -rIn, z: 0 },
    { x: a / 2, y: -rIn, z: 0 },
    { x: 0, y: R, z: 0 },
  ];
}

function rotateFaceAroundEdge(
  verts: Vec3[],
  edgeA: Vec3,
  edgeB: Vec3,
  angleRad: number,
): Vec3[] {
  const dir = sub3(edgeB, edgeA);
  return verts.map((v) => rotateAroundAxis3D(v, edgeA, dir, angleRad));
}

function buildBoxNetFaces(a: number, b: number, h: number, u: number): Face3D[] {
  const hx = a / 2;
  const hy = b / 2;
  const B0: Vec3 = { x: -hx, y: -hy, z: 0 };
  const B1: Vec3 = { x: hx, y: -hy, z: 0 };
  const B2: Vec3 = { x: hx, y: hy, z: 0 };
  const B3: Vec3 = { x: -hx, y: hy, z: 0 };
  const T0: Vec3 = { x: -hx, y: -hy, z: h };
  const T1: Vec3 = { x: hx, y: -hy, z: h };
  const T2: Vec3 = { x: hx, y: hy, z: h };
  const T3: Vec3 = { x: -hx, y: hy, z: h };

  const ang = (Math.PI / 2) * u;
  // 底面固定
  const bottom: Face3D = {
    id: "bottom",
    vertices: [B0, B1, B2, B3],
    fillVar: "var(--ll-ink-you, #2b5b84)",
    isBase: true,
  };
  // 前面（绕 B0->B1 向前外展）
  const frontVerts = rotateFaceAroundEdge([B0, B1, T1, T0], B0, B1, -ang);
  // 右面（绕 B1->B2 向右外展）
  const rightVerts = rotateFaceAroundEdge([B1, B2, T2, T1], B1, B2, -ang);
  // 后面（绕 B2->B3 向后外展）
  const backVerts = rotateFaceAroundEdge([B2, B3, T3, T2], B2, B3, -ang);
  // 左面（绕 B3->B0 向左外展）
  const leftVerts = rotateFaceAroundEdge([B3, B0, T0, T3], B3, B0, -ang);
  // 顶面铰接于后面顶边 (T2->T3)：先绕 (T2->T3) 展开 -ang，再随后一起绕 (B2->B3) 展开 -ang
  const topLocal = rotateFaceAroundEdge([T0, T1, T2, T3], T2, T3, -ang);
  const topVerts = rotateFaceAroundEdge(topLocal, B2, B3, -ang);

  return [
    bottom,
    { id: "front", vertices: frontVerts, fillVar: "var(--ll-marker, #d96b38)" },
    { id: "right", vertices: rightVerts, fillVar: "var(--ll-green, #2f7d4d)" },
    { id: "back", vertices: backVerts, fillVar: "var(--ll-ink-you, #2b5b84)" },
    { id: "left", vertices: leftVerts, fillVar: "var(--ll-green, #2f7d4d)" },
    { id: "top", vertices: topVerts, fillVar: "var(--ll-marker, #d96b38)" },
  ];
}

function buildPyramidSideUnfold(
  baseEdgeA: Vec3,
  baseEdgeB: Vec3,
  apex: Vec3,
  baseCenter: Vec3,
  u: number,
): Vec3[] {
  const mid = scale3(add3(baseEdgeA, baseEdgeB), 0.5);
  const toApex = sub3(apex, mid);
  const outward = sub3(mid, baseCenter);
  const outDist = Math.hypot(outward.x, outward.y);
  const slant = Math.hypot(toApex.x, toApex.y, toApex.z);
  // 二面角：侧面与底面内侧夹角 alpha，展开需要向外旋转 (pi - alpha)
  const cosAlpha = outDist > EPS && slant > EPS ? (outDist / slant) : 0;
  const alpha = Math.acos(Math.min(1, Math.max(-1, cosAlpha)));
  const unfoldAngle = (Math.PI - alpha) * u;
  // 测试旋转方向，保证展开后顶点远离底面中心且 z -> 0
  const candPos = rotateAroundAxis3D(apex, baseEdgeA, sub3(baseEdgeB, baseEdgeA), unfoldAngle);
  const candNeg = rotateAroundAxis3D(apex, baseEdgeA, sub3(baseEdgeB, baseEdgeA), -unfoldAngle);
  const fullPos = rotateAroundAxis3D(apex, baseEdgeA, sub3(baseEdgeB, baseEdgeA), Math.PI - alpha);
  const fullNeg = rotateAroundAxis3D(apex, baseEdgeA, sub3(baseEdgeB, baseEdgeA), -(Math.PI - alpha));
  const usePos =
    Math.abs(fullPos.z) < Math.abs(fullNeg.z) ||
    (Math.abs(fullPos.z - fullNeg.z) < 1e-4 &&
      Math.hypot(fullPos.x - baseCenter.x, fullPos.y - baseCenter.y) >
        Math.hypot(fullNeg.x - baseCenter.x, fullNeg.y - baseCenter.y));
  return [baseEdgeA, baseEdgeB, usePos ? candPos : candNeg];
}

function buildTetrahedronNetFaces(a: number, h: number, u: number): Face3D[] {
  const [B0, B1, B2] = equilateralBaseVertices(a);
  const apex: Vec3 = { x: 0, y: 0, z: h };
  const center: Vec3 = { x: 0, y: 0, z: 0 };
  return [
    { id: "base", vertices: [B0, B1, B2], fillVar: "var(--ll-ink-you, #2b5b84)", isBase: true },
    { id: "s0", vertices: buildPyramidSideUnfold(B0, B1, apex, center, u), fillVar: "var(--ll-marker, #d96b38)" },
    { id: "s1", vertices: buildPyramidSideUnfold(B1, B2, apex, center, u), fillVar: "var(--ll-green, #2f7d4d)" },
    { id: "s2", vertices: buildPyramidSideUnfold(B2, B0, apex, center, u), fillVar: "var(--ll-ink-you, #2b5b84)" },
  ];
}

function buildSquarePyramidNetFaces(a: number, h: number, u: number): Face3D[] {
  const hx = a / 2;
  const B0: Vec3 = { x: -hx, y: -hx, z: 0 };
  const B1: Vec3 = { x: hx, y: -hx, z: 0 };
  const B2: Vec3 = { x: hx, y: hx, z: 0 };
  const B3: Vec3 = { x: -hx, y: hx, z: 0 };
  const apex: Vec3 = { x: 0, y: 0, z: h };
  const center: Vec3 = { x: 0, y: 0, z: 0 };
  return [
    { id: "base", vertices: [B0, B1, B2, B3], fillVar: "var(--ll-ink-you, #2b5b84)", isBase: true },
    { id: "s0", vertices: buildPyramidSideUnfold(B0, B1, apex, center, u), fillVar: "var(--ll-marker, #d96b38)" },
    { id: "s1", vertices: buildPyramidSideUnfold(B1, B2, apex, center, u), fillVar: "var(--ll-green, #2f7d4d)" },
    { id: "s2", vertices: buildPyramidSideUnfold(B2, B3, apex, center, u), fillVar: "var(--ll-marker, #d96b38)" },
    { id: "s3", vertices: buildPyramidSideUnfold(B3, B0, apex, center, u), fillVar: "var(--ll-green, #2f7d4d)" },
  ];
}

function buildTriangularPrismNetFaces(a: number, h: number, u: number): Face3D[] {
  const [B0, B1, B2] = equilateralBaseVertices(a);
  const T0: Vec3 = { ...B0, z: h };
  const T1: Vec3 = { ...B1, z: h };
  const T2: Vec3 = { ...B2, z: h };
  const ang = (Math.PI / 2) * u;

  const s0 = rotateFaceAroundEdge([B0, B1, T1, T0], B0, B1, -ang);
  const s1 = rotateFaceAroundEdge([B1, B2, T2, T1], B1, B2, -ang);
  const s2 = rotateFaceAroundEdge([B2, B0, T0, T2], B2, B0, -ang);
  const topLocal = rotateFaceAroundEdge([T0, T1, T2], T0, T1, -ang);
  const top = rotateFaceAroundEdge(topLocal, B0, B1, -ang);

  return [
    { id: "base", vertices: [B0, B1, B2], fillVar: "var(--ll-ink-you, #2b5b84)", isBase: true },
    { id: "s0", vertices: s0, fillVar: "var(--ll-marker, #d96b38)" },
    { id: "s1", vertices: s1, fillVar: "var(--ll-green, #2f7d4d)" },
    { id: "s2", vertices: s2, fillVar: "var(--ll-green, #2f7d4d)" },
    { id: "top", vertices: top, fillVar: "var(--ll-ink-you, #2b5b84)" },
  ];
}

function buildCylinderNetFaces(r: number, h: number, u: number): Face3D[] {
  const segs = 24;
  const faces: Face3D[] = [];

  // 底面圆（固定于 z=0）
  const baseVerts: Vec3[] = [];
  for (let i = 0; i < segs; i += 1) {
    const phi = (i / segs) * 2 * Math.PI;
    baseVerts.push({ x: r * Math.cos(phi), y: r * Math.sin(phi), z: 0 });
  }
  faces.push({ id: "base", vertices: baseVerts, fillVar: "var(--ll-ink-you, #2b5b84)", isBase: true });

  // 侧面沿 (0, r, 0) 切线平展为宽 2πr、高 h 的矩形，再绕 y=r 铰链放平到 z=0
  const hingeOrigin: Vec3 = { x: 0, y: r, z: 0 };
  const hingeDir: Vec3 = { x: 1, y: 0, z: 0 };
  const layFlatAngle = (Math.PI / 2) * u;

  const arcPt = (s: number): { x: number; y: number } => {
    // s ∈ [-πr, πr] 为沿底面圆周的弧长偏移（中点 s=0 位于 (0, r)）
    const k = (1 - u) / Math.max(r, EPS);
    if (Math.abs(k) < 1e-4) {
      return { x: s, y: r };
    }
    const theta = s * k;
    const R = 1 / k;
    return {
      x: R * Math.sin(theta),
      y: r - R * (1 - Math.cos(theta)),
    };
  };

  for (let i = 0; i < segs; i += 1) {
    const s0 = ((i / segs) - 0.5) * 2 * Math.PI * r;
    const s1 = (((i + 1) / segs) - 0.5) * 2 * Math.PI * r;
    const p0 = arcPt(s0);
    const p1 = arcPt(s1);
    const rawQuad: Vec3[] = [
      { x: p0.x, y: p0.y, z: 0 },
      { x: p1.x, y: p1.y, z: 0 },
      { x: p1.x, y: p1.y, z: h },
      { x: p0.x, y: p0.y, z: h },
    ];
    const verts = rawQuad.map((v) => rotateAroundAxis3D(v, hingeOrigin, hingeDir, -layFlatAngle));
    faces.push({
      id: `lat-${i}`,
      vertices: verts,
      fillVar: "var(--ll-marker, #d96b38)",
      opacity: 0.24,
    });
  }

  // 顶面圆铰接于 (0, r, h)
  const topHinge: Vec3 = { x: 0, y: r, z: h };
  const topVerts: Vec3[] = [];
  for (let i = 0; i < segs; i += 1) {
    const phi = (i / segs) * 2 * Math.PI;
    const raw: Vec3 = { x: r * Math.cos(phi), y: r * Math.sin(phi), z: h };
    const step1 = rotateAroundAxis3D(raw, topHinge, hingeDir, -layFlatAngle);
    const step2 = rotateAroundAxis3D(step1, hingeOrigin, hingeDir, -layFlatAngle);
    topVerts.push(step2);
  }
  faces.push({ id: "top", vertices: topVerts, fillVar: "var(--ll-green, #2f7d4d)" });

  return faces;
}

function buildConeNetFaces(r: number, h: number, u: number): Face3D[] {
  const segs = 24;
  const faces: Face3D[] = [];
  const baseVerts: Vec3[] = [];
  for (let i = 0; i < segs; i += 1) {
    const phi = (i / segs) * 2 * Math.PI;
    baseVerts.push({ x: r * Math.cos(phi), y: r * Math.sin(phi), z: 0 });
  }
  faces.push({ id: "base", vertices: baseVerts, fillVar: "var(--ll-ink-you, #2b5b84)", isBase: true });

  const slantL = Math.hypot(r, h);
  const sectorAngle = (2 * Math.PI * r) / Math.max(slantL, EPS);
  // 展开后的扇形圆心位于 (0, r + slantL, 0)，弧中点与底面圆在 (0, r, 0) 相切
  const flatApex: Vec3 = { x: 0, y: r + slantL, z: 0 };
  const coneApex: Vec3 = { x: 0, y: 0, z: h };

  const lerp3 = (p: Vec3, q: Vec3, t: number): Vec3 => ({
    x: p.x + (q.x - p.x) * t,
    y: p.y + (q.y - p.y) * t,
    z: p.z + (q.z - p.z) * t,
  });

  const apexNow = lerp3(coneApex, flatApex, u);

  for (let i = 0; i < segs; i += 1) {
    const f0 = i / segs - 0.5;
    const f1 = (i + 1) / segs - 0.5;

    const phi0 = Math.PI / 2 + f0 * 2 * Math.PI;
    const phi1 = Math.PI / 2 + f1 * 2 * Math.PI;
    const c0: Vec3 = { x: r * Math.cos(phi0), y: r * Math.sin(phi0), z: 0 };
    const c1: Vec3 = { x: r * Math.cos(phi1), y: r * Math.sin(phi1), z: 0 };

    const sAng0 = -Math.PI / 2 + f0 * sectorAngle;
    const sAng1 = -Math.PI / 2 + f1 * sectorAngle;
    const n0: Vec3 = {
      x: flatApex.x + slantL * Math.cos(sAng0),
      y: flatApex.y + slantL * Math.sin(sAng0),
      z: 0,
    };
    const n1: Vec3 = {
      x: flatApex.x + slantL * Math.cos(sAng1),
      y: flatApex.y + slantL * Math.sin(sAng1),
      z: 0,
    };

    faces.push({
      id: `cone-${i}`,
      vertices: [lerp3(c0, n0, u), lerp3(c1, n1, u), apexNow],
      fillVar: "var(--ll-marker, #d96b38)",
      opacity: 0.24,
    });
  }

  return faces;
}

function buildSphereFaces(r: number): Face3D[] {
  const latSteps = 8;
  const lonSteps = 16;
  const faces: Face3D[] = [];
  const cz = r;

  const pt = (latIdx: number, lonIdx: number): Vec3 => {
    const phi = (latIdx / latSteps) * Math.PI;
    const theta = (lonIdx / lonSteps) * 2 * Math.PI;
    return {
      x: r * Math.sin(phi) * Math.cos(theta),
      y: r * Math.sin(phi) * Math.sin(theta),
      z: cz + r * Math.cos(phi),
    };
  };

  for (let i = 0; i < latSteps; i += 1) {
    for (let j = 0; j < lonSteps; j += 1) {
      const p00 = pt(i, j);
      const p01 = pt(i, j + 1);
      const p11 = pt(i + 1, j + 1);
      const p10 = pt(i + 1, j);
      faces.push({
        id: `sph-${i}-${j}`,
        vertices: i === 0 ? [p00, p11, p10] : i === latSteps - 1 ? [p00, p01, p10] : [p00, p01, p11, p10],
        fillVar: "var(--ll-ink-you, #2b5b84)",
        opacity: 0.16,
      });
    }
  }
  return faces;
}

/**
 * 生成指定立体在展开进度 unfoldProgress ∈ [0, 1] 下的 3D 面片列表。
 */
export function generateSolidNetFaces(
  type: Solid3DType,
  params: Solid3DParams,
  unfoldProgress = 0,
): Face3D[] {
  const u = Math.max(0, Math.min(1, unfoldProgress));
  switch (type) {
    case "cube":
      return buildBoxNetFaces(params.a, params.a, params.a, u);
    case "cuboid":
      return buildBoxNetFaces(params.a, params.b, params.h, u);
    case "tetrahedron":
      return buildTetrahedronNetFaces(params.a, params.h, u);
    case "square-pyramid":
      return buildSquarePyramidNetFaces(params.a, params.h, u);
    case "triangular-prism":
      return buildTriangularPrismNetFaces(params.a, params.h, u);
    case "cylinder":
      return buildCylinderNetFaces(params.r, params.h, u);
    case "cone":
      return buildConeNetFaces(params.r, params.h, u);
    case "sphere":
      return buildSphereFaces(params.r);
  }
}

/* ==========================================================================
 * 4. 动态平面截面求解与面积计算
 * ========================================================================== */

function sortAndComputePlanarArea(
  rawPoints: Vec3[],
  normal: Vec3,
): { points: Vec3[]; area: number } {
  // 去重
  const unique: Vec3[] = [];
  for (const p of rawPoints) {
    if (!unique.some((q) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < 1e-4)) {
      unique.push(p);
    }
  }
  if (unique.length < 3) return { points: [], area: 0 };

  const centroid: Vec3 = {
    x: unique.reduce((s, p) => s + p.x, 0) / unique.length,
    y: unique.reduce((s, p) => s + p.y, 0) / unique.length,
    z: unique.reduce((s, p) => s + p.z, 0) / unique.length,
  };

  // 在截平面内构建正交基 (uAxis, vAxis)
  const ref = Math.abs(normal.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
  const uAxis = norm3(cross3(normal, ref));
  const vAxis = norm3(cross3(normal, uAxis));

  const projected = unique.map((p) => {
    const d = sub3(p, centroid);
    const u = dot3(d, uAxis);
    const v = dot3(d, vAxis);
    return { p, u, v, angle: Math.atan2(v, u) };
  });
  projected.sort((a, b) => a.angle - b.angle);

  let area2 = 0;
  for (let i = 0; i < projected.length; i += 1) {
    const a = projected[i];
    const b = projected[(i + 1) % projected.length];
    area2 += a.u * b.v - b.u * a.v;
  }

  return {
    points: projected.map((item) => item.p),
    area: Math.abs(area2) / 2,
  };
}

function classifyPolygonName(n: number): string {
  if (n === 3) return "三角形截面";
  if (n === 4) return "四边形截面";
  if (n === 5) return "五边形截面";
  if (n === 6) return "六边形截面";
  return `${n} 边形截面`;
}

/**
 * 计算过点 (0, 0, z0)、倾角为 tiltDeg 的平面与指定立体（闭合态）的截面多边形/曲线与精确面积。
 */
export function computeCrossSection(
  type: Solid3DType,
  params: Solid3DParams,
  planeHeightRatio: number,
  tiltDeg = 0,
): CrossSectionResult {
  const totalH = getSolidHeight(type, params);
  const z0 = Math.max(0.01, Math.min(0.99, planeHeightRatio)) * totalH;
  const tiltRad = (tiltDeg * Math.PI) / 180;
  const normal: Vec3 = norm3({ x: Math.sin(tiltRad), y: 0, z: Math.cos(tiltRad) });
  const planeOrigin: Vec3 = { x: 0, y: 0, z: z0 };

  if (type === "sphere") {
    const r = params.r;
    const center: Vec3 = { x: 0, y: 0, z: r };
    const signedDist = dot3(sub3(center, planeOrigin), normal);
    if (Math.abs(signedDist) >= r - 1e-4) {
      return { points: [], area: 0, shapeLabel: "未相交" };
    }
    const rc = Math.sqrt(Math.max(0, r * r - signedDist * signedDist));
    const secCenter = sub3(center, scale3(normal, signedDist));
    const ref = Math.abs(normal.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
    const uAxis = norm3(cross3(normal, ref));
    const vAxis = norm3(cross3(normal, uAxis));
    const pts: Vec3[] = [];
    const steps = 48;
    for (let i = 0; i < steps; i += 1) {
      const ang = (i / steps) * 2 * Math.PI;
      pts.push(
        add3(
          secCenter,
          add3(scale3(uAxis, rc * Math.cos(ang)), scale3(vAxis, rc * Math.sin(ang))),
        ),
      );
    }
    return {
      points: pts,
      area: Math.PI * rc * rc,
      shapeLabel: "圆形截面",
    };
  }

  if (type === "cylinder") {
    const { r, h } = params;
    const pts: Vec3[] = [];
    const steps = 64;
    const tanT = Math.tan(tiltRad);
    for (let i = 0; i < steps; i += 1) {
      const phi = (i / steps) * 2 * Math.PI;
      const x = r * Math.cos(phi);
      const y = r * Math.sin(phi);
      const z = z0 - x * tanT;
      if (z >= -1e-5 && z <= h + 1e-5) {
        pts.push({ x, y, z: Math.max(0, Math.min(h, z)) });
      }
    }
    // 截平面与上下底面圆周的交点
    if (Math.abs(Math.sin(tiltRad)) > 1e-5) {
      for (const zCap of [0, h]) {
        const xCap = ((z0 - zCap) * Math.cos(tiltRad)) / Math.sin(tiltRad);
        if (Math.abs(xCap) < r - 1e-5) {
          const yCap = Math.sqrt(r * r - xCap * xCap);
          pts.push({ x: xCap, y: yCap, z: zCap });
          pts.push({ x: xCap, y: -yCap, z: zCap });
        }
      }
    }
    const { points, area } = sortAndComputePlanarArea(pts, normal);
    return {
      points,
      area,
      shapeLabel: Math.abs(tiltDeg) < 0.5 ? "圆形截面" : "椭圆/截圆截面",
    };
  }

  if (type === "cone") {
    const { r, h } = params;
    const pts: Vec3[] = [];
    const steps = 72;
    const nx = normal.x;
    const nz = normal.z;
    for (let i = 0; i < steps; i += 1) {
      const phi = (i / steps) * 2 * Math.PI;
      // 母线 P(t) = (t*r*cos(phi), t*r*sin(phi), h*(1-t)), t ∈ [0, 1]
      const denom = nx * r * Math.cos(phi) - nz * h;
      if (Math.abs(denom) > 1e-7) {
        const t = (nz * (z0 - h)) / denom;
        if (t >= 0 && t <= 1) {
          pts.push({
            x: t * r * Math.cos(phi),
            y: t * r * Math.sin(phi),
            z: h * (1 - t),
          });
        }
      }
    }
    // 与底面 z=0 的交弦端点
    if (Math.abs(nx) > 1e-5) {
      const xCap = (nz * z0) / nx;
      if (Math.abs(xCap) < r - 1e-5) {
        const yCap = Math.sqrt(r * r - xCap * xCap);
        pts.push({ x: xCap, y: yCap, z: 0 });
        pts.push({ x: xCap, y: -yCap, z: 0 });
      }
    }
    const { points, area } = sortAndComputePlanarArea(pts, normal);
    return {
      points,
      area,
      shapeLabel: Math.abs(tiltDeg) < 0.5 ? "圆形截面" : "圆锥曲线截面",
    };
  }

  // 多面体：遍历闭合体全部面边与截平面求交
  const closedFaces = generateSolidNetFaces(type, params, 0);
  const hits: Vec3[] = [];
  for (const face of closedFaces) {
    const verts = face.vertices;
    for (let i = 0; i < verts.length; i += 1) {
      const p1 = verts[i];
      const p2 = verts[(i + 1) % verts.length];
      const d1 = dot3(sub3(p1, planeOrigin), normal);
      const d2 = dot3(sub3(p2, planeOrigin), normal);
      if (Math.abs(d1) < 1e-6) {
        hits.push(p1);
      } else if (Math.abs(d2) < 1e-6) {
        hits.push(p2);
      } else if (d1 * d2 < 0) {
        const t = d1 / (d1 - d2);
        hits.push({
          x: p1.x + t * (p2.x - p1.x),
          y: p1.y + t * (p2.y - p1.y),
          z: p1.z + t * (p2.z - p1.z),
        });
      }
    }
  }

  const { points, area } = sortAndComputePlanarArea(hits, normal);
  return {
    points,
    area,
    shapeLabel: points.length >= 3 ? classifyPolygonName(points.length) : "未相交",
  };
}
