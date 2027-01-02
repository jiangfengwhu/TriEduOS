import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  compileGraphExpression,
  compileRelationExpression,
  computeInequalityFillPolygons,
  computeMarchingSquaresSegments,
  computeTangentAndNormal,
} from "@/features/subject-tools/plugins/function-grapher/math-engine";
import {
  binomialPmf,
  binomialRangeProbability,
  fitExponentialRegression,
  fitLinearRegression,
  fitQuadraticRegression,
  generateFunctionTable,
  matrixAdd,
  matrixDeterminant,
  matrixInverse,
  matrixMultiply,
  matrixScale,
  matrixSubtract,
  matrixTranspose,
  normalPdf,
  normalRangeProbability,
} from "@/features/subject-tools/plugins/function-grapher/stats-matrix-engine";
import FunctionGrapherPlugin from "@/features/subject-tools/plugins/function-grapher/FunctionGrapherPlugin";
import {
  circleTangentsFromPoint,
  distance2D,
  solveGeometryScene,
  type DynamicGeometryScene,
} from "@/features/subject-tools/plugins/geometry-function-board/geometry-engine";
import {
  EXTENDED_GEOMETRY_PRESETS,
  GEOMETRY_BOARD_PRESETS,
} from "@/features/subject-tools/plugins/geometry-function-board/presets";
import {
  computeCrossSection,
  computeSolidMetrics,
  generateSolidNetFaces,
  projectPoint3D,
  SOLID_3D_CATALOG,
  type Solid3DParams,
} from "@/features/subject-tools/plugins/geometry-function-board/solid3d-engine";
import GeometryFunctionBoardPlugin from "@/features/subject-tools/plugins/geometry-function-board/GeometryFunctionBoardPlugin";
import { SolidGeometry3DView } from "@/features/subject-tools/plugins/geometry-function-board/SolidGeometry3DView";

describe("函数图像绘制器（完整 Desmos + 统计概率 + 矩阵引擎）", () => {
  it("支持隐函数方程 Marching Squares 等值线提取（圆/椭圆/双曲线）", () => {
    const circle = compileRelationExpression("x^2 + y^2 = 9");
    expect(circle.ok).toBe(true);
    if (!circle.ok || circle.kind !== "implicit") return;
    const segs = computeMarchingSquaresSegments(
      (x, y) => circle.evaluateDiff({ x, y }),
      { xMin: -5, xMax: 5, yMin: -5, yMax: 5 },
      48,
      48,
    );
    expect(segs.length).toBeGreaterThan(20);
    for (const seg of segs) {
      const mx = (seg.x1 + seg.x2) / 2;
      const my = (seg.y1 + seg.y2) / 2;
      const r = Math.hypot(mx, my);
      expect(Math.abs(r - 3)).toBeLessThan(0.25);
    }

    const ellipse = compileRelationExpression("x^2/9 + y^2/4 = 1");
    expect(ellipse.ok).toBe(true);
    if (ellipse.ok && ellipse.kind === "implicit") {
      const eSegs = computeMarchingSquaresSegments(
        (x, y) => ellipse.evaluateDiff({ x, y }),
        { xMin: -5, xMax: 5, yMin: -5, yMax: 5 },
        40,
        40,
      );
      expect(eSegs.length).toBeGreaterThan(15);
    }

    const hyperbola = compileRelationExpression("x^2 - y^2 = 4");
    expect(hyperbola.ok).toBe(true);
    if (hyperbola.ok && hyperbola.kind === "implicit") {
      const hSegs = computeMarchingSquaresSegments(
        (x, y) => hyperbola.evaluateDiff({ x, y }),
        { xMin: -6, xMax: 6, yMin: -6, yMax: 6 },
        40,
        40,
      );
      expect(hSegs.length).toBeGreaterThan(15);
    }
  });

  it("支持不等式与不等式组区域填充及严格/非严格边界区分", () => {
    const strictIneq = compileRelationExpression("y < x + 1");
    expect(strictIneq.ok).toBe(true);
    if (strictIneq.ok && strictIneq.kind === "inequality") {
      expect(strictIneq.isStrict).toBe(true);
      expect(strictIneq.operator).toBe("<");
      expect(strictIneq.satisfies({ x: 0, y: 0 })).toBe(true);
      expect(strictIneq.satisfies({ x: 0, y: 2 })).toBe(false);
    }

    const nonStrictIneq = compileRelationExpression("x^2 + y^2 <= 4");
    expect(nonStrictIneq.ok).toBe(true);
    if (!nonStrictIneq.ok || nonStrictIneq.kind !== "inequality") return;
    expect(nonStrictIneq.isStrict).toBe(false);
    const polys = computeInequalityFillPolygons(
      (x, y) => nonStrictIneq.evaluateDiff({ x, y }),
      nonStrictIneq.operator,
      { xMin: -3, xMax: 3, yMin: -3, yMax: 3 },
      28,
      28,
    );
    expect(polys.length).toBeGreaterThan(10);
  });

  it("支持分段函数 {条件: 表达式}、求和 sum() 与平方根符号 √", () => {
    const pw = compileRelationExpression("{x < 0: -x, x >= 0: x^2}");
    expect(pw.ok).toBe(true);
    if (pw.ok && pw.kind === "piecewise") {
      expect(pw.evaluate({ x: -3 })).toBeCloseTo(3, 6);
      expect(pw.evaluate({ x: 0 })).toBeCloseTo(0, 6);
      expect(pw.evaluate({ x: 2.5 })).toBeCloseTo(6.25, 6);
    }

    const sumExpr = compileGraphExpression("sum(k, 1, 5, k^2)");
    expect(sumExpr.ok).toBe(true);
    if (sumExpr.ok) {
      expect(sumExpr.evaluate({ x: 0 })).toBeCloseTo(55, 6);
    }

    const sqrtExpr = compileGraphExpression("√(16) + √(x)");
    expect(sqrtExpr.ok).toBe(true);
    if (sqrtExpr.ok) {
      expect(sqrtExpr.evaluate({ x: 9 })).toBeCloseTo(7, 6);
    }
  });

  it("支持动态切线与法线斜率及方程计算", () => {
    const compiled = compileGraphExpression("x^2");
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const tn = computeTangentAndNormal((x) => compiled.evaluate({ x }), 1);
    expect(tn).not.toBeNull();
    if (!tn) return;
    expect(tn.x0).toBeCloseTo(1, 6);
    expect(tn.y0).toBeCloseTo(1, 6);
    expect(tn.slope).toBeCloseTo(2, 4);
    expect(tn.normalSlope).toBeCloseTo(-0.5, 4);
  });

  it("支持函数求值表与线性/二次/指数回归拟合及 R² 计算", () => {
    const rows = generateFunctionTable((x) => x * x, -2, 2, 1);
    expect(rows.map((r) => [r.x, r.y])).toEqual([
      [-2, 4],
      [-1, 1],
      [0, 0],
      [1, 1],
      [2, 4],
    ]);

    const lin = fitLinearRegression([
      { x: 0, y: 1 },
      { x: 1, y: 3 },
      { x: 2, y: 5 },
      { x: 3, y: 7 },
    ]);
    expect(lin.ok).toBe(true);
    if (lin.ok) {
      expect(lin.coefficients[0]).toBeCloseTo(2, 6);
      expect(lin.coefficients[1]).toBeCloseTo(1, 6);
      expect(lin.r2).toBeCloseTo(1, 6);
    }

    const quad = fitQuadraticRegression([
      { x: -1, y: 6 },
      { x: 0, y: 3 },
      { x: 1, y: 2 },
      { x: 2, y: 3 },
      { x: 3, y: 6 },
    ]);
    expect(quad.ok).toBe(true);
    if (quad.ok) {
      expect(quad.coefficients[0]).toBeCloseTo(1, 5);
      expect(quad.coefficients[1]).toBeCloseTo(-2, 5);
      expect(quad.coefficients[2]).toBeCloseTo(3, 5);
      expect(quad.r2).toBeCloseTo(1, 6);
    }

    const expFit = fitExponentialRegression([
      { x: 0, y: 2 },
      { x: 1, y: 2 * Math.exp(0.5) },
      { x: 2, y: 2 * Math.exp(1.0) },
      { x: 3, y: 2 * Math.exp(1.5) },
    ]);
    expect(expFit.ok).toBe(true);
    if (expFit.ok) {
      expect(expFit.coefficients[0]).toBeCloseTo(2, 5);
      expect(expFit.coefficients[1]).toBeCloseTo(0.5, 5);
      expect(expFit.r2).toBeCloseTo(1, 6);
    }
  });

  it("支持正态分布 N(μ, σ²) 与二项分布 B(n, p) 区间概率计算", () => {
    expect(normalPdf(0, 0, 1)).toBeCloseTo(1 / Math.sqrt(2 * Math.PI), 5);
    expect(normalRangeProbability(-1, 1, 0, 1)).toBeCloseTo(0.682689, 3);
    expect(normalRangeProbability(-1.96, 1.96, 0, 1)).toBeCloseTo(0.95, 2);

    let total = 0;
    for (let k = 0; k <= 10; k += 1) {
      total += binomialPmf(k, 10, 0.5);
    }
    expect(total).toBeCloseTo(1, 6);
    expect(binomialPmf(5, 10, 0.5)).toBeCloseTo(252 / 1024, 6);
    expect(binomialRangeProbability(4, 6, 10, 0.5)).toBeCloseTo((210 + 252 + 210) / 1024, 6);
  });

  it("支持 2×2 与 3×3 矩阵加减、数乘、乘法、转置、行列式与逆矩阵", () => {
    const A2 = [
      [4, 7],
      [2, 6],
    ];
    const B2 = [
      [1, 2],
      [3, 4],
    ];
    const addRes = matrixAdd(A2, B2);
    expect(addRes.ok).toBe(true);
    if (addRes.ok) {
      expect(addRes.matrix).toEqual([
        [5, 9],
        [5, 10],
      ]);
    }
    const subRes = matrixSubtract(A2, B2);
    expect(subRes.ok).toBe(true);
    if (subRes.ok) {
      expect(subRes.matrix).toEqual([
        [3, 5],
        [-1, 2],
      ]);
    }
    const scaleRes = matrixScale(B2, 2);
    expect(scaleRes.ok).toBe(true);
    if (scaleRes.ok) {
      expect(scaleRes.matrix).toEqual([
        [2, 4],
        [6, 8],
      ]);
    }
    const trRes = matrixTranspose(B2);
    expect(trRes.ok).toBe(true);
    if (trRes.ok) {
      expect(trRes.matrix).toEqual([
        [1, 3],
        [2, 4],
      ]);
    }
    const det2 = matrixDeterminant(A2);
    expect(det2.ok).toBe(true);
    if (det2.ok) expect(det2.value).toBeCloseTo(10, 6);

    const invA2 = matrixInverse(A2);
    expect(invA2.ok).toBe(true);
    if (invA2.ok) {
      const prod2 = matrixMultiply(A2, invA2.matrix);
      expect(prod2.ok).toBe(true);
      if (prod2.ok) {
        expect(prod2.matrix[0][0]).toBeCloseTo(1, 6);
        expect(prod2.matrix[0][1]).toBeCloseTo(0, 6);
        expect(prod2.matrix[1][0]).toBeCloseTo(0, 6);
        expect(prod2.matrix[1][1]).toBeCloseTo(1, 6);
      }
    }

    const A3 = [
      [2, -1, 0],
      [-1, 2, -1],
      [0, -1, 2],
    ];
    const det3 = matrixDeterminant(A3);
    expect(det3.ok).toBe(true);
    if (det3.ok) expect(det3.value).toBeCloseTo(4, 6);
    const invA3 = matrixInverse(A3);
    expect(invA3.ok).toBe(true);
    if (invA3.ok) {
      const prod3 = matrixMultiply(A3, invA3.matrix);
      expect(prod3.ok).toBe(true);
      if (prod3.ok) {
        for (let r = 0; r < 3; r += 1) {
          for (let c = 0; c < 3; c += 1) {
            expect(prod3.matrix[r][c]).toBeCloseTo(r === c ? 1 : 0, 5);
          }
        }
      }
    }

    // 奇异矩阵不可逆
    const singularInv = matrixInverse([
      [1, 2],
      [2, 4],
    ]);
    expect(singularInv.ok).toBe(false);
  });
});

describe("动态几何画板 2D 进阶引擎（切线、圆弧扇形、向量、圆锥曲线、位似、新预设）", () => {
  it("支持圆外一点作两条切线且半径与切线垂直", () => {
    const tangents = circleTangentsFromPoint({ x: 5, y: 0 }, { x: 0, y: 0 }, 3);
    expect(tangents).toHaveLength(2);
    for (const t of tangents) {
      expect(distance2D(t.tangentPoint, { x: 0, y: 0 })).toBeCloseTo(3, 5);
      const dot =
        t.tangentPoint.x * (5 - t.tangentPoint.x) + t.tangentPoint.y * (0 - t.tangentPoint.y);
      expect(dot).toBeCloseTo(0, 5);
    }
  });

  it("支持圆弧/扇形弧长面积、向量运算、圆锥曲线与位似缩放求解", () => {
    const scene: DynamicGeometryScene = {
      objects: [
        { id: "O", kind: "free-point", x: 0, y: 0, label: "O" },
        { id: "A", kind: "free-point", x: 4, y: 0, label: "A" },
        { id: "B", kind: "free-point", x: 0, y: 4, label: "B" },
        {
          id: "sec",
          kind: "arc-sector",
          centerId: "O",
          startPointId: "A",
          endPointId: "B",
          isSector: true,
        },
        { id: "u", kind: "vector", fromId: "O", toId: "A", label: "u" },
        { id: "v", kind: "vector", fromId: "O", toId: "B", label: "v" },
        { id: "uplusv", kind: "vector-op", op: "add", vec1Id: "u", vec2Id: "v", label: "u+v" },
        { id: "udotv", kind: "vector-op", op: "dot", vec1Id: "u", vec2Id: "v", label: "u·v" },
        { id: "dilA", kind: "dilated", sourceId: "A", centerId: "O", scale: 1.5, label: "A'" },
        { id: "F1", kind: "free-point", x: -3, y: 0, label: "F1" },
        { id: "F2", kind: "free-point", x: 3, y: 0, label: "F2" },
        { id: "P", kind: "free-point", x: 0, y: 4, label: "P" },
        {
          id: "ell",
          kind: "conic",
          conicType: "ellipse",
          focus1Id: "F1",
          focus2Id: "F2",
          pointOnConicId: "P",
        },
      ],
    };

    const solved = solveGeometryScene(scene);

    const sec = solved.byId.get("sec");
    expect(sec?.defined).toBe(true);
    if (sec?.value?.type === "arc-sector") {
      expect(sec.value.radius).toBeCloseTo(4, 5);
      expect(sec.value.arcLength).toBeCloseTo(2 * Math.PI, 4);
      expect(sec.value.sectorArea).toBeCloseTo(4 * Math.PI, 4);
    }

    const sumVec = solved.byId.get("uplusv");
    expect(sumVec?.defined).toBe(true);
    if (sumVec?.value?.type === "vector") {
      expect(sumVec.value.dx).toBeCloseTo(4, 5);
      expect(sumVec.value.dy).toBeCloseTo(4, 5);
    }

    const dotVal = solved.byId.get("udotv");
    expect(dotVal?.defined).toBe(true);
    if (dotVal?.value?.type === "measure-scalar") {
      expect(dotVal.value.value).toBeCloseTo(0, 5);
    }

    const dilA = solved.byId.get("dilA");
    expect(dilA?.defined).toBe(true);
    if (dilA?.value?.type === "point") {
      expect(dilA.value.point.x).toBeCloseTo(6, 5);
      expect(dilA.value.point.y).toBeCloseTo(0, 5);
    }

    const ell = solved.byId.get("ell");
    expect(ell?.defined).toBe(true);
    if (ell?.value?.type === "conic") {
      expect(ell.value.a).toBeCloseTo(5, 4);
      expect(ell.value.b).toBeCloseTo(4, 4);
      expect(ell.value.c).toBeCloseTo(3, 4);
      expect(ell.value.eccentricity).toBeCloseTo(0.6, 4);
      expect(ell.value.directrices).toHaveLength(2);
    }
  });

  it("保持原 7 项预设契约并新增 3 个经典 K12 预设（欧拉线/椭圆轨迹/向量平行四边形）", () => {
    expect(GEOMETRY_BOARD_PRESETS).toHaveLength(7);
    expect(EXTENDED_GEOMETRY_PRESETS.map((p) => p.id)).toEqual([
      "euler-line",
      "ellipse-locus",
      "vector-parallelogram",
    ]);

    // 校验欧拉线性质：O、G、H 共线且 |GH| = 2|OG|
    const eulerState = EXTENDED_GEOMETRY_PRESETS[0].buildState();
    const eulerSolved = solveGeometryScene(
      eulerState.dynamicScene as unknown as DynamicGeometryScene,
    );
    const O = eulerSolved.byId.get("O")?.value;
    const G = eulerSolved.byId.get("G")?.value;
    const H = eulerSolved.byId.get("H")?.value;
    expect(O?.type).toBe("point");
    expect(G?.type).toBe("point");
    expect(H?.type).toBe("point");
    if (O?.type === "point" && G?.type === "point" && H?.type === "point") {
      const og = distance2D(O.point, G.point);
      const gh = distance2D(G.point, H.point);
      expect(gh).toBeCloseTo(2 * og, 3);
      const cross =
        (G.point.x - O.point.x) * (H.point.y - O.point.y) -
        (G.point.y - O.point.y) * (H.point.x - O.point.x);
      expect(Math.abs(cross)).toBeLessThan(1e-3);
    }

    // 校验椭圆定义预设
    const ellipseState = EXTENDED_GEOMETRY_PRESETS[1].buildState();
    const ellipseSolved = solveGeometryScene(
      ellipseState.dynamicScene as unknown as DynamicGeometryScene,
    );
    const conicEntry = ellipseSolved.byId.get("ellipse");
    expect(conicEntry?.defined).toBe(true);
    expect(conicEntry?.value?.type).toBe("conic");

    // 校验向量平行四边形法则预设
    const vecState = EXTENDED_GEOMETRY_PRESETS[2].buildState();
    const vecSolved = solveGeometryScene(
      vecState.dynamicScene as unknown as DynamicGeometryScene,
    );
    const sumEntry = vecSolved.byId.get("vecSum");
    expect(sumEntry?.defined).toBe(true);
    expect(sumEntry?.value?.type).toBe("vector");
  });
});

describe("3D 立体几何引擎（8 种 K12 立体模型、截面求解与展开图折叠动画）", () => {
  const params: Solid3DParams = { a: 3, b: 2, h: 4, r: 2 };

  it("精确计算 8 种 K12 常见立体几何体的表面积与体积", () => {
    expect(SOLID_3D_CATALOG).toHaveLength(8);

    const cube = computeSolidMetrics("cube", params);
    expect(cube.surfaceArea).toBeCloseTo(6 * 9, 5);
    expect(cube.volume).toBeCloseTo(27, 5);

    const cuboid = computeSolidMetrics("cuboid", params);
    expect(cuboid.surfaceArea).toBeCloseTo(2 * (3 * 2 + 3 * 4 + 2 * 4), 5);
    expect(cuboid.volume).toBeCloseTo(24, 5);

    const sqPyr = computeSolidMetrics("square-pyramid", params);
    expect(sqPyr.volume).toBeCloseTo((9 * 4) / 3, 5);

    const triPrism = computeSolidMetrics("triangular-prism", params);
    expect(triPrism.volume).toBeCloseTo((Math.sqrt(3) / 4) * 9 * 4, 5);

    const cyl = computeSolidMetrics("cylinder", params);
    expect(cyl.volume).toBeCloseTo(Math.PI * 4 * 4, 5);
    expect(cyl.surfaceArea).toBeCloseTo(2 * Math.PI * 2 * (2 + 4), 5);

    const cone = computeSolidMetrics("cone", params);
    expect(cone.volume).toBeCloseTo((Math.PI * 4 * 4) / 3, 5);

    const sphere = computeSolidMetrics("sphere", params);
    expect(sphere.surfaceArea).toBeCloseTo(4 * Math.PI * 4, 5);
    expect(sphere.volume).toBeCloseTo((4 / 3) * Math.PI * 8, 5);
  });

  it("支持动态平面截面求解与面积计算（正方体/圆柱/球体水平截面）", () => {
    const cubeSec = computeCrossSection("cube", params, 0.5, 0);
    expect(cubeSec).not.toBeNull();
    expect(cubeSec!.area).toBeCloseTo(9, 2);

    const cylSec = computeCrossSection("cylinder", params, 0.5, 0);
    expect(cylSec).not.toBeNull();
    expect(cylSec!.area).toBeCloseTo(Math.PI * 4, 1);

    const sphereSec = computeCrossSection("sphere", params, 0.5, 0);
    expect(sphereSec).not.toBeNull();
    expect(sphereSec!.area).toBeCloseTo(Math.PI * 4, 1);
  });

  it("支持 0% 到 100% 展开图折叠动画并在 100% 时完全展开至 z=0 平面", () => {
    const folded = generateSolidNetFaces("cube", params, 0);
    expect(folded.length).toBe(6);
    const maxZFolded = Math.max(
      ...folded.flatMap((f) => f.vertices.map((v) => Math.abs(v.z))),
    );
    expect(maxZFolded).toBeGreaterThan(2.5);

    const unfolded = generateSolidNetFaces("cube", params, 100);
    expect(unfolded.length).toBe(6);
    const maxZUnfolded = Math.max(
      ...unfolded.flatMap((f) => f.vertices.map((v) => Math.abs(v.z))),
    );
    expect(maxZUnfolded).toBeLessThan(1e-4);

    const proj = projectPoint3D(
      { x: 1, y: 2, z: 3 },
      { yawDeg: -38, pitchDeg: 26, distance: 12, zoom: 1, cx: 360, cy: 220 },
    );
    expect(Number.isFinite(proj.x)).toBe(true);
    expect(Number.isFinite(proj.y)).toBe(true);
    expect(Number.isFinite(proj.depth)).toBe(true);
  });
});

describe("SSR 渲染与向后兼容性检查", () => {
  it("FunctionGrapherPlugin 在默认状态下 SSR 渲染包含全部新增面板入口与软键盘", () => {
    const html = renderToStaticMarkup(
      React.createElement(FunctionGrapherPlugin, {
        mode: "interactive",
        theme: "light",
        initialState: undefined,
      }),
    );
    expect(html).toContain('data-testid="function-grapher-plugin"');
    expect(html).toContain('data-testid="fg-svg-canvas"');
    expect(html).toContain('data-testid="fg-scicalc-panel"');
    expect(html).toContain('data-testid="fg-quick-templates"');
    expect(html).toContain('data-testid="fg-tab-table"');
    expect(html).toContain('data-testid="fg-tab-prob"');
    expect(html).toContain('data-testid="fg-tab-matrix"');
    expect(html).toContain('data-testid="fg-tangent-toggle-btn"');
  });

  it("GeometryFunctionBoardPlugin 在默认状态下 SSR 渲染包含 2D/3D 切换器、新预设与轨迹追踪", () => {
    const html = renderToStaticMarkup(
      React.createElement(GeometryFunctionBoardPlugin, {
        mode: "interactive",
        theme: "light",
        initialState: undefined,
      }),
    );
    expect(html).toContain('data-testid="geometry-function-board-plugin"');
    expect(html).toContain('data-testid="geo-mode-2d-btn"');
    expect(html).toContain('data-testid="geo-mode-3d-btn"');
    expect(html).toContain('data-testid="geo-preset-euler-line"');
    expect(html).toContain('data-testid="geo-preset-ellipse-locus"');
    expect(html).toContain('data-testid="geo-preset-vector-parallelogram"');
    expect(html).toContain('data-testid="geo-trace-toggle-btn"');
    expect(html).toContain('data-testid="geo-tool-tangent-line"');
    expect(html).toContain('data-testid="geo-tool-conic-ellipse"');
    expect(html).toContain('data-testid="geo-tool-dilated"');
  });

  it("SolidGeometry3DView 独立 SSR 渲染包含 8 种立体模型按钮、截面与展开图控制", () => {
    const html = renderToStaticMarkup(
      React.createElement(SolidGeometry3DView, { isReadonly: false }),
    );
    expect(html).toContain('data-testid="geo-3d-view"');
    expect(html).toContain('data-testid="geo-3d-svg-canvas"');
    expect(html).toContain('data-testid="geo-3d-metrics-panel"');
    expect(html).toContain('data-testid="geo-3d-solid-cube"');
    expect(html).toContain('data-testid="geo-3d-solid-sphere"');
    expect(html).toContain('data-testid="geo-3d-unfold-slider"');
  });
});
