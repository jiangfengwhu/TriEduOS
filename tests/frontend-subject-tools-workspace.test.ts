import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  clientDeltaToMathDelta,
  clientPointToMath,
  clientPointToSvgPoint,
} from "../src/client/features/subject-tools/useSvgCanvasInteraction";
import { compileGraphExpression } from "../src/client/features/subject-tools/plugins/function-grapher/math-engine";
import { simulateProjectileTrajectory } from "../src/client/features/subject-tools/plugins/physics-mechanics-lab/mechanics-engine";
import GeometryFunctionBoardPlugin from "../src/client/features/subject-tools/plugins/geometry-function-board/GeometryFunctionBoardPlugin";
import FunctionGrapherPlugin from "../src/client/features/subject-tools/plugins/function-grapher/FunctionGrapherPlugin";
import CircuitLabPlugin from "../src/client/features/subject-tools/plugins/circuit-lab/CircuitLabPlugin";
import PhysicsOpticsLabPlugin from "../src/client/features/subject-tools/plugins/physics-optics-lab/PhysicsOpticsLabPlugin";
import PhysicsMechanicsLabPlugin from "../src/client/features/subject-tools/plugins/physics-mechanics-lab/PhysicsMechanicsLabPlugin";
import ChemistrySolutionLabPlugin from "../src/client/features/subject-tools/plugins/chemistry-solution-lab/ChemistrySolutionLabPlugin";
import PeriodicTablePlugin from "../src/client/features/subject-tools/plugins/periodic-table/PeriodicTablePlugin";
import PhysicsEMThermoLabPlugin from "../src/client/features/subject-tools/plugins/physics-em-thermo-lab/PhysicsEmThermoLabPlugin";
import BiologyLabPlugin from "../src/client/features/subject-tools/plugins/biology-lab/BiologyLabPlugin";
import GeographyAstronomyLabPlugin from "../src/client/features/subject-tools/plugins/geography-astronomy-lab/GeographyAstronomyLabPlugin";

function createLetterboxedSvgMock(opts: {
  rectLeft: number;
  rectTop: number;
  rectWidth: number;
  rectHeight: number;
  viewBoxWidth: number;
  viewBoxHeight: number;
  withCtm: boolean;
}): SVGSVGElement {
  const { rectLeft, rectTop, rectWidth, rectHeight, viewBoxWidth, viewBoxHeight, withCtm } = opts;
  // preserveAspectRatio="xMidYMid meet" 下的真实等比缩放与居中留白偏移
  const scale = Math.min(rectWidth / viewBoxWidth, rectHeight / viewBoxHeight);
  const offsetX = rectLeft + (rectWidth - viewBoxWidth * scale) / 2;
  const offsetY = rectTop + (rectHeight - viewBoxHeight * scale) / 2;

  return {
    getBoundingClientRect: () => ({
      left: rectLeft,
      top: rectTop,
      width: rectWidth,
      height: rectHeight,
      right: rectLeft + rectWidth,
      bottom: rectTop + rectHeight,
      x: rectLeft,
      y: rectTop,
      toJSON: () => ({}),
    }),
    getScreenCTM: () =>
      withCtm
        ? ({
            a: scale,
            b: 0,
            c: 0,
            d: scale,
            e: offsetX,
            f: offsetY,
            inverse: () => ({
              a: 1 / scale,
              b: 0,
              c: 0,
              d: 1 / scale,
              e: -offsetX / scale,
              f: -offsetY / scale,
            }),
          } as unknown as DOMMatrix)
        : null,
  } as unknown as SVGSVGElement;
}

describe("SVG 画布 CTM 逆矩阵坐标换算（消除等比留白偏移）", () => {
  const viewport = { xMin: -10, xMax: 10, yMin: -6, yMax: 6 };
  const svgW = 800;
  const svgH = 480;

  it("宽屏留白容器下通过 getScreenCTM().inverse() 精准映射到 SVG 与数学坐标", () => {
    // 外层 SVG 宽高 1200×480，viewBox 800×480 -> scale=1，左右各留白 200px
    const svg = createLetterboxedSvgMock({
      rectLeft: 100,
      rectTop: 50,
      rectWidth: 1200,
      rectHeight: 480,
      viewBoxWidth: svgW,
      viewBoxHeight: svgH,
      withCtm: true,
    });

    // 真实 SVG 中心点在 clientX = 100 + 200 + 400 = 700, clientY = 50 + 240 = 290
    const svgCenter = clientPointToSvgPoint(svg, 700, 290, svgW, svgH);
    expect(svgCenter).not.toBeNull();
    expect(svgCenter!.x).toBeCloseTo(400, 6);
    expect(svgCenter!.y).toBeCloseTo(240, 6);

    const mathCenter = clientPointToMath(svg, 700, 290, svgW, svgH, viewport);
    expect(mathCenter).not.toBeNull();
    expect(mathCenter!.x).toBeCloseTo(0, 6);
    expect(mathCenter!.y).toBeCloseTo(0, 6);

    // 真实 SVG 左上角 (0, 0) 位于 clientX = 300, clientY = 50 -> 数学坐标 (-10, 6)
    const mathTopLeft = clientPointToMath(svg, 300, 50, svgW, svgH, viewport);
    expect(mathTopLeft).not.toBeNull();
    expect(mathTopLeft!.x).toBeCloseTo(-10, 6);
    expect(mathTopLeft!.y).toBeCloseTo(6, 6);

    // 拖拽位移 delta (+40px, +40px) 在 scale=1 下对应视口平移 dx = -1, dy = +1
    const delta = clientDeltaToMathDelta(svg, 40, 40, svgW, svgH, viewport);
    expect(delta).not.toBeNull();
    expect(delta!.x).toBeCloseTo(-1, 6);
    expect(delta!.y).toBeCloseTo(1, 6);
  });

  it("在无 CTM 的无头/SSR 环境中自动按留白比例回退换算", () => {
    const svg = createLetterboxedSvgMock({
      rectLeft: 100,
      rectTop: 50,
      rectWidth: 1200,
      rectHeight: 480,
      viewBoxWidth: svgW,
      viewBoxHeight: svgH,
      withCtm: false,
    });
    const pt = clientPointToMath(svg, 700, 290, svgW, svgH, viewport);
    expect(pt).not.toBeNull();
    expect(pt!.x).toBeCloseTo(0, 6);
    expect(pt!.y).toBeCloseTo(0, 6);
  });
});

describe("数学表达式引擎未识别函数词法严格校验", () => {
  it("拒绝未知多字母函数名并给出明确简体中文错误与拼写建议", () => {
    const res1 = compileGraphExpression("sinn(x)");
    expect(res1.ok).toBe(false);
    if (!res1.ok) {
      expect(res1.error).toContain("sinn");
      expect(res1.error).toContain("sin");
    }

    const res2 = compileGraphExpression("foo(x)");
    expect(res2.ok).toBe(false);
    if (!res2.ok) {
      expect(res2.error).toContain("未知函数");
    }
  });

  it("拒绝漏写括号的函数写法（如 sinx、cosx、lnx）并提示补全括号", () => {
    for (const expr of ["sinx", "cosx", "lnx"]) {
      const res = compileGraphExpression(expr);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain("括号");
      }
    }
  });

  it("保留合法双字母隐式乘法与参数表达式（ax+b、kx^2、2πx）", () => {
    const c1 = compileGraphExpression("a*x + b");
    expect(c1.ok).toBe(true);
    if (c1.ok) expect(c1.evaluate({ x: 3, a: 2, b: 1 })).toBeCloseTo(7, 6);

    const c2 = compileGraphExpression("ax + b");
    expect(c2.ok).toBe(true);
    if (c2.ok) expect(c2.evaluate({ x: 3, a: 2, b: 1 })).toBeCloseTo(7, 6);

    const c3 = compileGraphExpression("kx^2");
    expect(c3.ok).toBe(true);
    if (c3.ok) expect(c3.evaluate({ x: 2, k: 3 })).toBeCloseTo(12, 6);

    const c4 = compileGraphExpression("sin(2πx)");
    expect(c4.ok).toBe(true);
    if (c4.ok) expect(c4.evaluate({ x: 0.25 })).toBeCloseTo(1, 6);
  });
});

describe("物理力学抛体仿真零高度边界条件", () => {
  it("初始高度 h0=0 且水平发射 angleDeg=0 时飞行时间与水平射程严格为 0", () => {
    const ideal = simulateProjectileTrajectory({
      v0: 20,
      angleDeg: 0,
      h0: 0,
      gravity: 9.8,
      airDragEnabled: false,
    });
    expect(ideal.flightTimeSec).toBe(0);
    expect(ideal.horizontalRangeM).toBe(0);
    expect(ideal.maxHeightM).toBe(0);
    expect(ideal.points).toHaveLength(1);

    const withDrag = simulateProjectileTrajectory({
      v0: 20,
      angleDeg: 0,
      h0: 0,
      gravity: 9.8,
      airDragEnabled: true,
    });
    expect(withDrag.flightTimeSec).toBe(0);
    expect(withDrag.horizontalRangeM).toBe(0);
    expect(withDrag.maxHeightM).toBe(0);
  });

  it("极低初始高度（h0=0.001m，首步落地）不产生负值或越界插值", () => {
    const res = simulateProjectileTrajectory({
      v0: 10,
      angleDeg: 0,
      h0: 0.001,
      gravity: 9.8,
      airDragEnabled: false,
    });
    expect(res.flightTimeSec).toBeGreaterThanOrEqual(0);
    expect(res.flightTimeSec).toBeLessThan(0.05);
    expect(res.horizontalRangeM).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(res.horizontalRangeM)).toBe(true);
  });

  it("标准 45° 斜抛（无空气阻力）与解析解一致", () => {
    const v0 = 20;
    const g = 9.8;
    const res = simulateProjectileTrajectory({
      v0,
      angleDeg: 45,
      h0: 0,
      gravity: g,
      airDragEnabled: false,
    });
    const expectedRange = (v0 * v0) / g;
    const expectedTime = (2 * v0 * Math.SQRT1_2) / g;
    expect(res.horizontalRangeM).toBeCloseTo(expectedRange, 0);
    expect(res.flightTimeSec).toBeCloseTo(expectedTime, 1);
  });
});

describe("全量 10 个学科互动教具统一画布下置双栏渲染验证", () => {
  const plugins = [
    { name: "几何函数画板", Component: GeometryFunctionBoardPlugin },
    { name: "函数图像与微积分实验台", Component: FunctionGrapherPlugin },
    { name: "中学电学仿真实验台", Component: CircuitLabPlugin },
    { name: "物理光学实验台", Component: PhysicsOpticsLabPlugin },
    { name: "物理力学仿真实验台", Component: PhysicsMechanicsLabPlugin },
    { name: "物理电磁与热力学实验台", Component: PhysicsEMThermoLabPlugin },
    { name: "化学溶液与酸碱滴定实验台", Component: ChemistrySolutionLabPlugin },
    { name: "交互式化学元素周期表", Component: PeriodicTablePlugin },
    { name: "生物显微与遗传实验台", Component: BiologyLabPlugin },
    { name: "地理天文与地形实验台", Component: GeographyAstronomyLabPlugin },
  ];

  for (const { name, Component } of plugins) {
    it(`${name} 默认渲染包含统一工作台画布下置双栏标记`, () => {
      const html = renderToStaticMarkup(
        createElement(Component as never, {
          mode: "interactive",
          initialState: undefined,
          onStateChange: () => {},
        }),
      );
      expect(html).toContain('data-workspace-layout="canvas-top-two-col"');
      expect(html).not.toContain("lg:col-span-5");
      expect(html).not.toContain("xl:col-span-5");
    });
  }
});
