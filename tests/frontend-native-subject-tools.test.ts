import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ELEMENT_BY_SYMBOL,
  PERIODIC_ELEMENTS,
} from "@/features/subject-tools/plugins/periodic-table/elements-data";
import {
  calculateMolarMass,
  parseChemicalFormula,
} from "@/features/subject-tools/plugins/periodic-table/molar-mass";
import {
  combinations,
  compileGraphExpression,
  evaluateScientificExpression,
  extractFreeParameters,
  factorial,
  findCurveIntersections,
  findFunctionRoots,
  findLocalExtrema,
  numericalDerivative,
  numericalIntegral,
  permutations,
} from "@/features/subject-tools/plugins/function-grapher/math-engine";
import FunctionGrapherPlugin from "@/features/subject-tools/plugins/function-grapher/FunctionGrapherPlugin";
import {
  angleDeg3Pts,
  createCircumcirclePresetScene,
  createIncirclePresetScene,
  createInscribedAnglePresetScene,
  createPythagoreanPresetScene,
  distance2D,
  solveGeometryScene,
  type DynamicGeometryScene,
} from "@/features/subject-tools/plugins/geometry-function-board/geometry-engine";

const ROOT = resolve(process.cwd());
const CLIENT_DIR = resolve(ROOT, "src/client");

function collectAllSourceFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectAllSourceFiles(full));
    } else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

describe("原生专业学科工具完整移植验证（阶段 1）", () => {
  describe("1. 全站零第三方学科工具外链静态门禁", () => {
    it("src/client 全量源码严禁包含 GeoGebra / Desmos / PhET / Ptable 外部跳转链接或第三方 iframe", () => {
      const files = collectAllSourceFiles(CLIENT_DIR);
      expect(files.length).toBeGreaterThan(50);

      const forbiddenUrls = [
        /https?:\/\/(?:www\.)?geogebra\.org/i,
        /https?:\/\/(?:www\.)?desmos\.com/i,
        /https?:\/\/phet\.colorado\.edu/i,
        /https?:\/\/(?:www\.)?ptable\.com/i,
      ];

      const violations: string[] = [];
      for (const file of files) {
        const src = readFileSync(file, "utf8");
        const rel = file.slice(ROOT.length + 1);
        for (const re of forbiddenUrls) {
          if (re.test(src)) {
            violations.push(`${rel} 包含禁止的第三方学科工具外链 ${re.source}`);
          }
        }
      }
      expect(violations).toEqual([]);
    });
  });

  describe("2. 原生 Ptable：118 元素完整物性与摩尔质量化学式解析", () => {
    it("1~118 号元素均包含完整电子排布、常温状态、相对原子质量数值与典型应用", () => {
      expect(PERIODIC_ELEMENTS).toHaveLength(118);
      for (let z = 1; z <= 118; z += 1) {
        const el = PERIODIC_ELEMENTS[z - 1];
        expect(el.atomicNumber).toBe(z);
        expect(el.atomicMassValue).toBeGreaterThan(0);
        expect(el.electronConfig.length).toBeGreaterThan(1);
        expect(["solid", "liquid", "gas"]).toContain(el.phase);
        expect(el.applications.length).toBeGreaterThan(4);
      }

      // 关键物理性质抽检：液态 Br/Hg、气态 O/Cl/He、高电负性 F
      expect(ELEMENT_BY_SYMBOL.get("Br")?.phase).toBe("liquid");
      expect(ELEMENT_BY_SYMBOL.get("Hg")?.phase).toBe("liquid");
      expect(ELEMENT_BY_SYMBOL.get("O")?.phase).toBe("gas");
      expect(ELEMENT_BY_SYMBOL.get("F")?.electronegativity).toBeCloseTo(3.98, 2);
      expect(ELEMENT_BY_SYMBOL.get("Fe")?.meltingPointC).toBeCloseTo(1538, 0);
    });

    it("化学式解析与摩尔质量计算器支持常见酸碱盐、嵌套括号与结晶水", () => {
      // H2SO4 ≈ 98.078 g/mol
      const h2so4 = calculateMolarMass("H2SO4");
      expect(h2so4.ok).toBe(true);
      if (h2so4.ok) {
        expect(h2so4.totalMolarMass).toBeCloseTo(98.08, 1);
        expect(h2so4.totalAtomCount).toBe(7);
        const pctSum = h2so4.breakdown.reduce((s, item) => s + item.massPercent, 0);
        expect(pctSum).toBeCloseTo(100, 0);
      }

      // Ca(OH)2 ≈ 74.093 g/mol
      const caoh2 = calculateMolarMass("Ca(OH)2");
      expect(caoh2.ok).toBe(true);
      if (caoh2.ok) {
        expect(caoh2.totalMolarMass).toBeCloseTo(74.09, 1);
        expect(caoh2.totalAtomCount).toBe(5);
      }

      // Al2(SO4)3 ≈ 342.15 g/mol
      const al2so43 = calculateMolarMass("Al2(SO4)3");
      expect(al2so43.ok).toBe(true);
      if (al2so43.ok) {
        expect(al2so43.totalMolarMass).toBeCloseTo(342.15, 0);
        expect(al2so43.totalAtomCount).toBe(17);
      }

      // CuSO4·5H2O ≈ 249.68 g/mol
      const hydrate = calculateMolarMass("CuSO4·5H2O");
      expect(hydrate.ok).toBe(true);
      if (hydrate.ok) {
        expect(hydrate.totalMolarMass).toBeCloseTo(249.68, 0);
        const hEntry = hydrate.breakdown.find((b) => b.symbol === "H");
        const oEntry = hydrate.breakdown.find((b) => b.symbol === "O");
        expect(hEntry?.count).toBe(10);
        expect(oEntry?.count).toBe(9);
      }

      // 嵌套配合物 [Cu(NH3)4]SO4
      const complex = parseChemicalFormula("[Cu(NH3)4]SO4");
      expect(complex.ok).toBe(true);
      if (complex.ok) {
        expect(complex.counts).toEqual({ Cu: 1, N: 4, H: 12, S: 1, O: 4 });
      }

      // 非法化学式容错
      expect(calculateMolarMass("Xx2O3").ok).toBe(false);
      expect(calculateMolarMass("Ca(OH2").ok).toBe(false);
      expect(calculateMolarMass("").ok).toBe(false);
    });
  });

  describe("3. 原生 Desmos：安全数学解析、特征点求解、微积分与科学计算器", () => {
    it("安全数学表达式解析器支持隐式乘法、反三角/对数指数、自由参数提取并拦截非法代码", () => {
      const expr = compileGraphExpression("a*sin(2x) + ln(e) + asin(0.5)");
      expect(expr.ok).toBe(true);
      if (expr.ok) {
        const val = expr.evaluate({ a: 2, x: Math.PI / 4 });
        expect(val).toBeCloseTo(2 + 1 + Math.PI / 6, 5);
      }

      expect(extractFreeParameters(["a*x^2 + b*x + c", "k*sin(x)"])).toEqual(["a", "b", "c", "k"]);
      expect(compileGraphExpression("process.exit(1)").ok).toBe(false);
      expect(compileGraphExpression("window.alert(1)").ok).toBe(false);
    });

    it("数值求根（零点）、局部极值点、多函数交点、一阶导数与定积分精度准确", () => {
      // f(x) = x^2 - 4：零点 -2, 2；极小值 (0, -4)；f'(3) = 6；∫[0, 3] (x^2 - 4) dx = 9 - 12 = -3
      const f = (x: number) => x * x - 4;
      const roots = findFunctionRoots(f, -5, 5);
      expect(roots).toHaveLength(2);
      expect(roots[0].x).toBeCloseTo(-2, 3);
      expect(roots[1].x).toBeCloseTo(2, 3);

      const extrema = findLocalExtrema(f, -5, 5);
      expect(extrema).toHaveLength(1);
      expect(extrema[0].kind).toBe("min");
      expect(extrema[0].x).toBeCloseTo(0, 3);
      expect(extrema[0].y).toBeCloseTo(-4, 3);

      expect(numericalDerivative(f, 3)).toBeCloseTo(6, 4);
      expect(numericalIntegral(f, 0, 3)).toBeCloseTo(-3, 4);

      // 交点：f(x) = x^2 与 g(x) = x + 2 -> (-1, 1) 与 (2, 4)
      const hits = findCurveIntersections(
        (x) => x * x,
        (x) => x + 2,
        -4,
        4,
      );
      expect(hits).toHaveLength(2);
      expect(hits[0].x).toBeCloseTo(-1, 3);
      expect(hits[0].y).toBeCloseTo(1, 3);
      expect(hits[1].x).toBeCloseTo(2, 3);
      expect(hits[1].y).toBeCloseTo(4, 3);
    });

    it("科学计算器支持 DEG/RAD 切换、阶乘、排列组合与组件 SSR 渲染", () => {
      expect(factorial(5)).toBe(120);
      expect(combinations(6, 2)).toBe(15);
      expect(permutations(5, 2)).toBe(20);

      const degSin = evaluateScientificExpression("sin(30)", "deg");
      expect(degSin.ok).toBe(true);
      if (degSin.ok) expect(degSin.value).toBeCloseTo(0.5, 6);

      const degAsin = evaluateScientificExpression("asin(0.5)", "deg");
      expect(degAsin.ok).toBe(true);
      if (degAsin.ok) expect(degAsin.value).toBeCloseTo(30, 5);

      const combo = evaluateScientificExpression("5! + nCr(6,2) + ans", "rad", 10);
      expect(combo.ok).toBe(true);
      if (combo.ok) expect(combo.value).toBeCloseTo(145, 6);

      const html = renderToStaticMarkup(
        React.createElement(FunctionGrapherPlugin, {
          theme: "light",
          subject: "数学",
          mode: "interactive",
        }),
      );
      expect(html).toContain('data-testid="function-grapher-plugin"');
      expect(html).toContain('data-testid="fg-svg-canvas"');
      expect(html).toContain('data-testid="fg-scicalc-panel"');
    });
  });

  describe("4. 原生 GeoGebra：动态几何尺规构造、变换与实时联动度量", () => {
    it("三角形外接圆预设：垂直平分线交于外心且拖动顶点后仍与三顶点等距", () => {
      const scene = createCircumcirclePresetScene();
      const solved1 = solveGeometryScene(scene);
      const o1 = solved1.byId.get("O")?.value;
      const a1 = solved1.byId.get("A")?.value;
      const b1 = solved1.byId.get("B")?.value;
      const c1 = solved1.byId.get("C")?.value;
      expect(o1?.type).toBe("point");
      if (o1?.type === "point" && a1?.type === "point" && b1?.type === "point" && c1?.type === "point") {
        const rA = distance2D(o1.point, a1.point);
        const rB = distance2D(o1.point, b1.point);
        const rC = distance2D(o1.point, c1.point);
        expect(rA).toBeCloseTo(rB, 5);
        expect(rB).toBeCloseTo(rC, 5);
      }

      // 拖动顶点 A 至新位置 (x=-1, y=-4)，验证外心实时重算并保持等距
      const movedScene: DynamicGeometryScene = {
        objects: scene.objects.map((o) =>
          o.id === "A" && o.kind === "free-point" ? { ...o, x: -1, y: -4 } : o,
        ),
      };
      const solved2 = solveGeometryScene(movedScene);
      const o2 = solved2.byId.get("O")?.value;
      const a2 = solved2.byId.get("A")?.value;
      const b2 = solved2.byId.get("B")?.value;
      const c2 = solved2.byId.get("C")?.value;
      if (o2?.type === "point" && a2?.type === "point" && b2?.type === "point" && c2?.type === "point") {
        expect(distance2D(o2.point, a2.point)).toBeCloseTo(distance2D(o2.point, b2.point), 5);
        expect(distance2D(o2.point, b2.point)).toBeCloseTo(distance2D(o2.point, c2.point), 5);
      }
    });

    it("三角形内切圆、圆周角定理（圆心角=2×圆周角）与勾股定理度量精准", () => {
      const incircleSolved = solveGeometryScene(createIncirclePresetScene());
      const circI = incircleSolved.byId.get("circI")?.value;
      expect(circI?.type).toBe("circle");
      if (circI?.type === "circle") {
        expect(circI.radius).toBeGreaterThan(1);
      }

      const inscribedSolved = solveGeometryScene(createInscribedAnglePresetScene());
      const angO = inscribedSolved.byId.get("angO")?.value;
      const angP = inscribedSolved.byId.get("angP")?.value;
      expect(angO?.type).toBe("measure-angle");
      expect(angP?.type).toBe("measure-angle");
      if (angO?.type === "measure-angle" && angP?.type === "measure-angle") {
        expect(angO.angleDeg).toBeCloseTo(angP.angleDeg * 2, 2);
      }

      const pythSolved = solveGeometryScene(createPythagoreanPresetScene());
      const polyMeasure = pythSolved.byId.get("mPoly")?.value;
      const angC = pythSolved.byId.get("angC")?.value;
      expect(polyMeasure?.type).toBe("measure-polygon");
      if (polyMeasure?.type === "measure-polygon") {
        expect(polyMeasure.perimeter).toBeCloseTo(12, 5);
        expect(polyMeasure.area).toBeCloseTo(6, 5);
      }
      if (angC?.type === "measure-angle") {
        expect(angC.angleDeg).toBeCloseTo(90, 5);
      }
    });

    it("几何变换（平移、旋转、轴对称）与中点/垂线/平行线/交点求解准确", () => {
      const scene: DynamicGeometryScene = {
        objects: [
          { id: "O", kind: "free-point", x: 0, y: 0, label: "O" },
          { id: "A", kind: "free-point", x: 2, y: 0, label: "A" },
          { id: "B", kind: "free-point", x: 0, y: 2, label: "B" },
          { id: "M", kind: "midpoint", p1Id: "A", p2Id: "B", label: "M" },
          { id: "L_y", kind: "line", p1Id: "O", p2Id: "B", label: "y轴" },
          { id: "A_tr", kind: "translated", sourceId: "A", fromId: "O", toId: "B", label: "A平移" },
          { id: "A_rot", kind: "rotated", sourceId: "A", centerId: "O", angleDeg: 90, label: "A旋转" },
          { id: "A_ref", kind: "reflected", sourceId: "A", axisLineId: "L_y", label: "A对称" },
        ],
      };

      const solved = solveGeometryScene(scene);
      const mid = solved.byId.get("M")?.value;
      expect(mid?.type === "point" ? mid.point : null).toEqual({ x: 1, y: 1 });

      const tr = solved.byId.get("A_tr")?.value;
      if (tr?.type === "point") {
        expect(tr.point.x).toBeCloseTo(2, 5);
        expect(tr.point.y).toBeCloseTo(2, 5);
      }

      const rot = solved.byId.get("A_rot")?.value;
      if (rot?.type === "point") {
        expect(rot.point.x).toBeCloseTo(0, 5);
        expect(rot.point.y).toBeCloseTo(2, 5);
      }

      const ref = solved.byId.get("A_ref")?.value;
      if (ref?.type === "point") {
        expect(ref.point.x).toBeCloseTo(-2, 5);
        expect(ref.point.y).toBeCloseTo(0, 5);
      }

      expect(angleDeg3Pts({ x: 1, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 1 })).toBeCloseTo(90, 5);
    });
  });
});
