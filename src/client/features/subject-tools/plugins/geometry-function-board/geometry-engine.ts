/**
 * 原生动态几何尺规作图、变换与度量求解引擎（零第三方依赖）：
 * - 基础与尺规构造：自由点、中点、交点（线线/线圆/圆圆）、线段、直线、射线、圆（两点/定半径）、
 *   多边形、角平分线、垂直平分线、垂线、平行线；
 * - 几何变换：向量平移、绕中心旋转、轴对称变换；
 * - 实时度量：两点距离/线段长度、三点夹角度数、多边形周长与面积；
 * - DAG 依赖拓扑求解：拖动任意自由点时，全部派生图形与度量实时联动重算。
 */

export interface GeoPoint2D {
  x: number;
  y: number;
}

export type DynamicGeoObject =
  | { id: string; kind: "free-point"; x: number; y: number; label: string; color?: string }
  | { id: string; kind: "midpoint"; p1Id: string; p2Id: string; label: string }
  | { id: string; kind: "intersection"; obj1Id: string; obj2Id: string; index: 0 | 1; label: string }
  | { id: string; kind: "segment"; p1Id: string; p2Id: string; label?: string; showLength?: boolean; color?: string }
  | { id: string; kind: "line"; p1Id: string; p2Id: string; label?: string; dashed?: boolean; color?: string }
  | { id: string; kind: "ray"; p1Id: string; p2Id: string; label?: string; color?: string }
  | { id: string; kind: "perpendicular-bisector"; p1Id: string; p2Id: string; label?: string }
  | { id: string; kind: "angle-bisector"; p1Id: string; vertexId: string; p3Id: string; label?: string }
  | { id: string; kind: "perpendicular-line"; pointId: string; lineId: string; label?: string }
  | { id: string; kind: "parallel-line"; pointId: string; lineId: string; label?: string }
  | { id: string; kind: "circle-two-points"; centerId: string; edgePointId: string; label?: string; color?: string }
  | { id: string; kind: "circle-radius"; centerId: string; radius: number; label?: string; color?: string }
  | { id: string; kind: "polygon"; pointIds: string[]; label?: string; showMetrics?: boolean; color?: string }
  | { id: string; kind: "translated"; sourceId: string; fromId: string; toId: string; label?: string }
  | { id: string; kind: "rotated"; sourceId: string; centerId: string; angleDeg: number; label?: string }
  | { id: string; kind: "reflected"; sourceId: string; axisLineId: string; label?: string }
  | { id: string; kind: "measure-distance"; p1Id: string; p2Id: string; label?: string }
  | { id: string; kind: "measure-angle"; p1Id: string; vertexId: string; p3Id: string; label?: string }
  | { id: string; kind: "measure-polygon"; polygonId: string; label?: string };

export interface DynamicGeometryScene {
  objects: DynamicGeoObject[];
}

export interface LineEquation {
  /** 直线一点 */
  p1: GeoPoint2D;
  /** 直线另一点（单位方向向量从 p1 指向 p2） */
  p2: GeoPoint2D;
  /** 标准方程 ax + by + c = 0 */
  a: number;
  b: number;
  c: number;
}

export type SolvedGeometryValue =
  | { type: "point"; point: GeoPoint2D }
  | { type: "segment"; p1: GeoPoint2D; p2: GeoPoint2D; line: LineEquation; length: number }
  | { type: "line"; line: LineEquation }
  | { type: "ray"; origin: GeoPoint2D; through: GeoPoint2D; line: LineEquation }
  | { type: "circle"; center: GeoPoint2D; radius: number }
  | { type: "polygon"; points: GeoPoint2D[]; perimeter: number; area: number }
  | { type: "measure-distance"; p1: GeoPoint2D; p2: GeoPoint2D; distance: number }
  | { type: "measure-angle"; p1: GeoPoint2D; vertex: GeoPoint2D; p3: GeoPoint2D; angleDeg: number }
  | { type: "measure-polygon"; centroid: GeoPoint2D; perimeter: number; area: number };

export interface SolvedGeoEntry {
  object: DynamicGeoObject;
  defined: boolean;
  value: SolvedGeometryValue | null;
}

export interface SolvedGeometryScene {
  entries: SolvedGeoEntry[];
  byId: Map<string, SolvedGeoEntry>;
}

const EPS = 1e-8;

export function distance2D(a: GeoPoint2D, b: GeoPoint2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function makeLineFromTwoPoints(p1: GeoPoint2D, p2: GeoPoint2D): LineEquation | null {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  if (len < EPS) return null;
  // a*x + b*y + c = 0，归一化法向量
  const a = -dy / len;
  const b = dx / len;
  const c = -(a * p1.x + b * p1.y);
  return { p1, p2, a, b, c };
}

export function makeLineFromPointAndDir(p: GeoPoint2D, dx: number, dy: number): LineEquation | null {
  const len = Math.hypot(dx, dy);
  if (len < EPS) return null;
  return makeLineFromTwoPoints(p, { x: p.x + dx / len, y: p.y + dy / len });
}

export function lineLineIntersection(l1: LineEquation, l2: LineEquation): GeoPoint2D | null {
  const det = l1.a * l2.b - l2.a * l1.b;
  if (Math.abs(det) < EPS) return null;
  const x = (l1.b * l2.c - l2.b * l1.c) / det;
  const y = (l2.a * l1.c - l1.a * l2.c) / det;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

export function lineCircleIntersections(
  line: LineEquation,
  center: GeoPoint2D,
  radius: number,
): GeoPoint2D[] {
  if (radius < EPS) return [];
  // 有向距离 d = a*cx + b*cy + c（因 a^2 + b^2 = 1）
  const d = line.a * center.x + line.b * center.y + line.c;
  const distSq = d * d;
  const rSq = radius * radius;
  if (distSq > rSq + 1e-6) return [];
  // 圆心在直线上的垂足
  const fx = center.x - d * line.a;
  const fy = center.y - d * line.b;
  const h = Math.sqrt(Math.max(0, rSq - distSq));
  // 直线方向向量 (-b, a)
  const ux = -line.b;
  const uy = line.a;
  if (h < 1e-6) {
    return [{ x: fx, y: fy }];
  }
  return [
    { x: fx + ux * h, y: fy + uy * h },
    { x: fx - ux * h, y: fy - uy * h },
  ];
}

export function circleCircleIntersections(
  c1: GeoPoint2D,
  r1: number,
  c2: GeoPoint2D,
  r2: number,
): GeoPoint2D[] {
  const dx = c2.x - c1.x;
  const dy = c2.y - c1.y;
  const d = Math.hypot(dx, dy);
  if (d < EPS || d > r1 + r2 + 1e-6 || d < Math.abs(r1 - r2) - 1e-6) {
    return [];
  }
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const hSq = r1 * r1 - a * a;
  if (hSq < -1e-6) return [];
  const h = Math.sqrt(Math.max(0, hSq));
  const px = c1.x + (a * dx) / d;
  const py = c1.y + (a * dy) / d;
  if (h < 1e-6) {
    return [{ x: px, y: py }];
  }
  const rx = (-dy * h) / d;
  const ry = (dx * h) / d;
  return [
    { x: px + rx, y: py + ry },
    { x: px - rx, y: py - ry },
  ];
}

export function translatePoint(p: GeoPoint2D, dx: number, dy: number): GeoPoint2D {
  return { x: p.x + dx, y: p.y + dy };
}

export function rotatePointAround(p: GeoPoint2D, center: GeoPoint2D, angleDeg: number): GeoPoint2D {
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = p.x - center.x;
  const dy = p.y - center.y;
  return {
    x: center.x + dx * cos - dy * sin,
    y: center.y + dx * sin + dy * cos,
  };
}

export function reflectPointAcrossLine(p: GeoPoint2D, line: LineEquation): GeoPoint2D {
  const d = line.a * p.x + line.b * p.y + line.c;
  return {
    x: p.x - 2 * d * line.a,
    y: p.y - 2 * d * line.b,
  };
}

export function angleDeg3Pts(p1: GeoPoint2D, vertex: GeoPoint2D, p3: GeoPoint2D): number {
  const v1x = p1.x - vertex.x;
  const v1y = p1.y - vertex.y;
  const v2x = p3.x - vertex.x;
  const v2y = p3.y - vertex.y;
  const m1 = Math.hypot(v1x, v1y);
  const m2 = Math.hypot(v2x, v2y);
  if (m1 < EPS || m2 < EPS) return NaN;
  const cos = Math.min(1, Math.max(-1, (v1x * v2x + v1y * v2y) / (m1 * m2)));
  return (Math.acos(cos) * 180) / Math.PI;
}

export function polygonPerimeter(pts: readonly GeoPoint2D[]): number {
  if (pts.length < 2) return 0;
  let sum = 0;
  for (let i = 0; i < pts.length; i += 1) {
    sum += distance2D(pts[i], pts[(i + 1) % pts.length]);
  }
  return sum;
}

export function polygonArea(pts: readonly GeoPoint2D[]): number {
  if (pts.length < 3) return 0;
  let acc = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    acc += a.x * b.y - b.x * a.y;
  }
  return Math.abs(acc) / 2;
}

function getPoint(byId: Map<string, SolvedGeoEntry>, id: string): GeoPoint2D | null {
  const entry = byId.get(id);
  if (!entry || !entry.defined || entry.value?.type !== "point") return null;
  return entry.value.point;
}

function getLine(byId: Map<string, SolvedGeoEntry>, id: string): LineEquation | null {
  const entry = byId.get(id);
  if (!entry || !entry.defined || !entry.value) return null;
  if (entry.value.type === "line" || entry.value.type === "segment" || entry.value.type === "ray") {
    return entry.value.line;
  }
  return null;
}

function transformSolvedValue(
  source: SolvedGeometryValue,
  mapPoint: (p: GeoPoint2D) => GeoPoint2D,
): SolvedGeometryValue | null {
  switch (source.type) {
    case "point":
      return { type: "point", point: mapPoint(source.point) };
    case "segment": {
      const p1 = mapPoint(source.p1);
      const p2 = mapPoint(source.p2);
      const line = makeLineFromTwoPoints(p1, p2);
      if (!line) return null;
      return { type: "segment", p1, p2, line, length: distance2D(p1, p2) };
    }
    case "line": {
      const p1 = mapPoint(source.line.p1);
      const p2 = mapPoint(source.line.p2);
      const line = makeLineFromTwoPoints(p1, p2);
      return line ? { type: "line", line } : null;
    }
    case "ray": {
      const origin = mapPoint(source.origin);
      const through = mapPoint(source.through);
      const line = makeLineFromTwoPoints(origin, through);
      return line ? { type: "ray", origin, through, line } : null;
    }
    case "circle":
      return { type: "circle", center: mapPoint(source.center), radius: source.radius };
    case "polygon": {
      const points = source.points.map(mapPoint);
      return {
        type: "polygon",
        points,
        perimeter: polygonPerimeter(points),
        area: polygonArea(points),
      };
    }
    default:
      return null;
  }
}

/**
 * 按声明拓扑顺序求解整个动态几何场景。
 */
export function solveGeometryScene(scene: DynamicGeometryScene): SolvedGeometryScene {
  const byId = new Map<string, SolvedGeoEntry>();
  const entries: SolvedGeoEntry[] = [];

  for (const obj of scene.objects) {
    let value: SolvedGeometryValue | null = null;

    switch (obj.kind) {
      case "free-point":
        value = { type: "point", point: { x: obj.x, y: obj.y } };
        break;

      case "midpoint": {
        const p1 = getPoint(byId, obj.p1Id);
        const p2 = getPoint(byId, obj.p2Id);
        if (p1 && p2) {
          value = {
            type: "point",
            point: { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 },
          };
        }
        break;
      }

      case "intersection": {
        const e1 = byId.get(obj.obj1Id);
        const e2 = byId.get(obj.obj2Id);
        if (e1?.defined && e2?.defined && e1.value && e2.value) {
          const l1 = getLine(byId, obj.obj1Id);
          const l2 = getLine(byId, obj.obj2Id);
          if (l1 && l2) {
            const pt = lineLineIntersection(l1, l2);
            if (pt && obj.index === 0) value = { type: "point", point: pt };
          } else if (l1 && e2.value.type === "circle") {
            const pts = lineCircleIntersections(l1, e2.value.center, e2.value.radius);
            if (pts[obj.index]) value = { type: "point", point: pts[obj.index] };
          } else if (e1.value.type === "circle" && l2) {
            const pts = lineCircleIntersections(l2, e1.value.center, e1.value.radius);
            if (pts[obj.index]) value = { type: "point", point: pts[obj.index] };
          } else if (e1.value.type === "circle" && e2.value.type === "circle") {
            const pts = circleCircleIntersections(
              e1.value.center,
              e1.value.radius,
              e2.value.center,
              e2.value.radius,
            );
            if (pts[obj.index]) value = { type: "point", point: pts[obj.index] };
          }
        }
        break;
      }

      case "segment": {
        const p1 = getPoint(byId, obj.p1Id);
        const p2 = getPoint(byId, obj.p2Id);
        if (p1 && p2) {
          const line = makeLineFromTwoPoints(p1, p2);
          if (line) {
            value = { type: "segment", p1, p2, line, length: distance2D(p1, p2) };
          }
        }
        break;
      }

      case "line": {
        const p1 = getPoint(byId, obj.p1Id);
        const p2 = getPoint(byId, obj.p2Id);
        if (p1 && p2) {
          const line = makeLineFromTwoPoints(p1, p2);
          if (line) value = { type: "line", line };
        }
        break;
      }

      case "ray": {
        const p1 = getPoint(byId, obj.p1Id);
        const p2 = getPoint(byId, obj.p2Id);
        if (p1 && p2) {
          const line = makeLineFromTwoPoints(p1, p2);
          if (line) value = { type: "ray", origin: p1, through: p2, line };
        }
        break;
      }

      case "perpendicular-bisector": {
        const p1 = getPoint(byId, obj.p1Id);
        const p2 = getPoint(byId, obj.p2Id);
        if (p1 && p2) {
          const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
          const dx = p2.x - p1.x;
          const dy = p2.y - p1.y;
          const line = makeLineFromPointAndDir(mid, -dy, dx);
          if (line) value = { type: "line", line };
        }
        break;
      }

      case "angle-bisector": {
        const p1 = getPoint(byId, obj.p1Id);
        const v = getPoint(byId, obj.vertexId);
        const p3 = getPoint(byId, obj.p3Id);
        if (p1 && v && p3) {
          const d1x = p1.x - v.x;
          const d1y = p1.y - v.y;
          const m1 = Math.hypot(d1x, d1y);
          const d2x = p3.x - v.x;
          const d2y = p3.y - v.y;
          const m2 = Math.hypot(d2x, d2y);
          if (m1 > EPS && m2 > EPS) {
            const bx = d1x / m1 + d2x / m2;
            const by = d1y / m1 + d2y / m2;
            const line =
              Math.hypot(bx, by) > EPS
                ? makeLineFromPointAndDir(v, bx, by)
                : makeLineFromPointAndDir(v, -d1y, d1x);
            if (line) value = { type: "line", line };
          }
        }
        break;
      }

      case "perpendicular-line": {
        const pt = getPoint(byId, obj.pointId);
        const baseLine = getLine(byId, obj.lineId);
        if (pt && baseLine) {
          // baseLine 的法向量即为垂线方向向量 (a, b)
          const line = makeLineFromPointAndDir(pt, baseLine.a, baseLine.b);
          if (line) value = { type: "line", line };
        }
        break;
      }

      case "parallel-line": {
        const pt = getPoint(byId, obj.pointId);
        const baseLine = getLine(byId, obj.lineId);
        if (pt && baseLine) {
          // baseLine 的方向向量 (-b, a)
          const line = makeLineFromPointAndDir(pt, -baseLine.b, baseLine.a);
          if (line) value = { type: "line", line };
        }
        break;
      }

      case "circle-two-points": {
        const center = getPoint(byId, obj.centerId);
        const edge = getPoint(byId, obj.edgePointId);
        if (center && edge) {
          const r = distance2D(center, edge);
          if (r > EPS) value = { type: "circle", center, radius: r };
        }
        break;
      }

      case "circle-radius": {
        const center = getPoint(byId, obj.centerId);
        if (center && Number.isFinite(obj.radius) && obj.radius > EPS) {
          value = { type: "circle", center, radius: obj.radius };
        }
        break;
      }

      case "polygon": {
        const pts: GeoPoint2D[] = [];
        let ok = obj.pointIds.length >= 3;
        for (const pid of obj.pointIds) {
          const p = getPoint(byId, pid);
          if (!p) {
            ok = false;
            break;
          }
          pts.push(p);
        }
        if (ok) {
          value = {
            type: "polygon",
            points: pts,
            perimeter: polygonPerimeter(pts),
            area: polygonArea(pts),
          };
        }
        break;
      }

      case "translated": {
        const src = byId.get(obj.sourceId);
        const from = getPoint(byId, obj.fromId);
        const to = getPoint(byId, obj.toId);
        if (src?.defined && src.value && from && to) {
          const dx = to.x - from.x;
          const dy = to.y - from.y;
          value = transformSolvedValue(src.value, (p) => translatePoint(p, dx, dy));
        }
        break;
      }

      case "rotated": {
        const src = byId.get(obj.sourceId);
        const center = getPoint(byId, obj.centerId);
        if (src?.defined && src.value && center) {
          value = transformSolvedValue(src.value, (p) =>
            rotatePointAround(p, center, obj.angleDeg),
          );
        }
        break;
      }

      case "reflected": {
        const src = byId.get(obj.sourceId);
        const axis = getLine(byId, obj.axisLineId);
        if (src?.defined && src.value && axis) {
          value = transformSolvedValue(src.value, (p) => reflectPointAcrossLine(p, axis));
        }
        break;
      }

      case "measure-distance": {
        const p1 = getPoint(byId, obj.p1Id);
        const p2 = getPoint(byId, obj.p2Id);
        if (p1 && p2) {
          value = { type: "measure-distance", p1, p2, distance: distance2D(p1, p2) };
        }
        break;
      }

      case "measure-angle": {
        const p1 = getPoint(byId, obj.p1Id);
        const vertex = getPoint(byId, obj.vertexId);
        const p3 = getPoint(byId, obj.p3Id);
        if (p1 && vertex && p3) {
          const deg = angleDeg3Pts(p1, vertex, p3);
          if (Number.isFinite(deg)) {
            value = { type: "measure-angle", p1, vertex, p3, angleDeg: deg };
          }
        }
        break;
      }

      case "measure-polygon": {
        const poly = byId.get(obj.polygonId);
        if (poly?.defined && poly.value?.type === "polygon") {
          const pts = poly.value.points;
          const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
          const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
          value = {
            type: "measure-polygon",
            centroid: { x: cx, y: cy },
            perimeter: poly.value.perimeter,
            area: poly.value.area,
          };
        }
        break;
      }
    }

    const entry: SolvedGeoEntry = {
      object: obj,
      defined: value !== null,
      value,
    };
    entries.push(entry);
    byId.set(obj.id, entry);
  }

  return { entries, byId };
}

/* ==========================================================================
 * 经典 K12 动态几何演示预设场景工厂
 * ========================================================================== */

export function createCircumcirclePresetScene(): DynamicGeometryScene {
  return {
    objects: [
      { id: "A", kind: "free-point", x: -3.5, y: -2, label: "A" },
      { id: "B", kind: "free-point", x: 3.5, y: -1.5, label: "B" },
      { id: "C", kind: "free-point", x: 0.5, y: 3.5, label: "C" },
      { id: "tri", kind: "polygon", pointIds: ["A", "B", "C"], label: "△ABC", showMetrics: true },
      { id: "pbAB", kind: "perpendicular-bisector", p1Id: "A", p2Id: "B", label: "AB 中垂线" },
      { id: "pbBC", kind: "perpendicular-bisector", p1Id: "B", p2Id: "C", label: "BC 中垂线" },
      { id: "pbCA", kind: "perpendicular-bisector", p1Id: "C", p2Id: "A", label: "CA 中垂线" },
      { id: "O", kind: "intersection", obj1Id: "pbAB", obj2Id: "pbBC", index: 0, label: "外心 O" },
      { id: "circO", kind: "circle-two-points", centerId: "O", edgePointId: "A", label: "外接圆 ⊙O" },
      { id: "mOA", kind: "measure-distance", p1Id: "O", p2Id: "A", label: "外接半径 R" },
      { id: "mPoly", kind: "measure-polygon", polygonId: "tri", label: "△ABC" },
    ],
  };
}

export function createIncirclePresetScene(): DynamicGeometryScene {
  return {
    objects: [
      { id: "A", kind: "free-point", x: -4, y: -2.2, label: "A" },
      { id: "B", kind: "free-point", x: 4, y: -2.2, label: "B" },
      { id: "C", kind: "free-point", x: 0.8, y: 3.6, label: "C" },
      { id: "tri", kind: "polygon", pointIds: ["A", "B", "C"], label: "△ABC", showMetrics: true },
      { id: "sAB", kind: "segment", p1Id: "A", p2Id: "B", showLength: true },
      { id: "abA", kind: "angle-bisector", p1Id: "B", vertexId: "A", p3Id: "C", label: "∠A 角平分线" },
      { id: "abB", kind: "angle-bisector", p1Id: "A", vertexId: "B", p3Id: "C", label: "∠B 角平分线" },
      { id: "I", kind: "intersection", obj1Id: "abA", obj2Id: "abB", index: 0, label: "内心 I" },
      { id: "perpI", kind: "perpendicular-line", pointId: "I", lineId: "sAB", label: "内切半径垂线" },
      { id: "T", kind: "intersection", obj1Id: "perpI", obj2Id: "sAB", index: 0, label: "切点 T" },
      { id: "circI", kind: "circle-two-points", centerId: "I", edgePointId: "T", label: "内切圆 ⊙I" },
      { id: "mIT", kind: "measure-distance", p1Id: "I", p2Id: "T", label: "内切半径 r" },
    ],
  };
}

export function createInscribedAnglePresetScene(): DynamicGeometryScene {
  return {
    objects: [
      { id: "O", kind: "free-point", x: 0, y: 0, label: "O" },
      { id: "R", kind: "free-point", x: 4, y: 0, label: "R" },
      { id: "circ", kind: "circle-two-points", centerId: "O", edgePointId: "R", label: "⊙O" },
      { id: "A", kind: "free-point", x: -3.2, y: -2.4, label: "A" },
      { id: "B", kind: "free-point", x: 3.2, y: -2.4, label: "B" },
      { id: "P", kind: "free-point", x: 0, y: 4, label: "P" },
      { id: "sOA", kind: "segment", p1Id: "O", p2Id: "A", showLength: false },
      { id: "sOB", kind: "segment", p1Id: "O", p2Id: "B", showLength: false },
      { id: "sPA", kind: "segment", p1Id: "P", p2Id: "A", showLength: false },
      { id: "sPB", kind: "segment", p1Id: "P", p2Id: "B", showLength: false },
      { id: "angO", kind: "measure-angle", p1Id: "A", vertexId: "O", p3Id: "B", label: "圆心角 ∠AOB" },
      { id: "angP", kind: "measure-angle", p1Id: "A", vertexId: "P", p3Id: "B", label: "圆周角 ∠APB" },
    ],
  };
}

export function createPythagoreanPresetScene(): DynamicGeometryScene {
  return {
    objects: [
      { id: "C", kind: "free-point", x: 0, y: 0, label: "C" },
      { id: "B", kind: "free-point", x: 4, y: 0, label: "B" },
      { id: "A", kind: "free-point", x: 0, y: 3, label: "A" },
      { id: "tri", kind: "polygon", pointIds: ["C", "B", "A"], label: "Rt△ABC", showMetrics: true },
      { id: "sBC", kind: "segment", p1Id: "B", p2Id: "C", showLength: true, label: "a" },
      { id: "sAC", kind: "segment", p1Id: "A", p2Id: "C", showLength: true, label: "b" },
      { id: "sAB", kind: "segment", p1Id: "A", p2Id: "B", showLength: true, label: "c" },
      { id: "angC", kind: "measure-angle", p1Id: "B", vertexId: "C", p3Id: "A", label: "∠C" },
      { id: "mPoly", kind: "measure-polygon", polygonId: "tri", label: "Rt△ABC" },
    ],
  };
}
