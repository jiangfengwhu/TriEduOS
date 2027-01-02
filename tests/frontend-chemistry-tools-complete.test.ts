import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ELEMENT_BY_SYMBOL,
  PERIODIC_ELEMENTS,
} from "@/features/subject-tools/plugins/periodic-table/elements-data";
import {
  getElementIsotopes,
  K12_COMPOUNDS,
} from "@/features/subject-tools/plugins/periodic-table/elements-extended-data";
import {
  buildOrbitalConfiguration,
  celsiusToKelvin,
  computeHeatmapNormalized,
  findMatchingCompounds,
  formatDensity,
  formatDiscoveryYear,
  getCombinableElements,
  getElementPhaseAtTemp,
  getHeatmapSwatchColor,
  HEATMAP_MODES,
  kelvinToCelsius,
  ROOM_TEMP_K,
} from "@/features/subject-tools/plugins/periodic-table/periodic-engine";
import PeriodicTablePlugin from "@/features/subject-tools/plugins/periodic-table/PeriodicTablePlugin";
import {
  evaluateEquationBalance,
  K12_REACTION_PRESETS,
  solveStoichiometry,
} from "@/features/subject-tools/plugins/chemistry-solution-lab/balancing-engine";
import {
  project3DPoint,
  solveVseprGeometry,
  VSEPR_PRESET_MOLECULES,
} from "@/features/subject-tools/plugins/chemistry-solution-lab/vsepr-engine";
import {
  ELECTROLYTIC_CELL_PRESETS,
  EQUILIBRIUM_REACTIONS,
  GALVANIC_CELL_PRESETS,
  simulateEquilibrium,
  solveElectrolyticCell,
  solveGalvanicCell,
} from "@/features/subject-tools/plugins/chemistry-solution-lab/equilibrium-electrochem-engine";
import ChemistrySolutionLabPlugin from "@/features/subject-tools/plugins/chemistry-solution-lab/ChemistrySolutionLabPlugin";

describe("化学学科教具完整补全（Ptable 完整版 + PhET 化学 5 大实验）", () => {
  describe("1. periodic-table：温度相态模拟、8 维热力图、轨道盒图、同位素与化合物组合器", () => {
    it("1–118 号元素均已补齐第一电离能、密度（或合理空值）与发现年代，且所有元素均支持同位素查询", () => {
      expect(PERIODIC_ELEMENTS).toHaveLength(118);
      for (const el of PERIODIC_ELEMENTS) {
        expect(el.firstIonizationKjMol).not.toBeNull();
        expect(el.firstIonizationKjMol!).toBeGreaterThan(300);
        expect(el.discoveryYear).not.toBeNull();

        const isotopes = getElementIsotopes(
          el.symbol,
          el.atomicNumber,
          el.atomicMassValue,
          el.nameZh,
        );
        expect(isotopes.length).toBeGreaterThanOrEqual(2);
      }

      // 关键抽检
      expect(ELEMENT_BY_SYMBOL.get("He")?.firstIonizationKjMol).toBeCloseTo(2372.3, 1);
      expect(ELEMENT_BY_SYMBOL.get("Os")?.densityGCm3).toBeCloseTo(22.59, 2);
      expect(formatDiscoveryYear(ELEMENT_BY_SYMBOL.get("Fe")?.discoveryYear ?? null)).toBe("古代");
      expect(formatDensity(ELEMENT_BY_SYMBOL.get("H")?.densityGCm3 ?? null)).toContain("g/L");
      expect(K12_COMPOUNDS.length).toBeGreaterThanOrEqual(40);
    });

    it("温度滑块动态相态引擎（0 K – 6000 K）准确判定固态/液态/气态与升华特例", () => {
      const fe = ELEMENT_BY_SYMBOL.get("Fe")!;
      const hg = ELEMENT_BY_SYMBOL.get("Hg")!;
      const br = ELEMENT_BY_SYMBOL.get("Br")!;
      const as = ELEMENT_BY_SYMBOL.get("As")!;

      expect(kelvinToCelsius(273.15)).toBe(0);
      expect(celsiusToKelvin(25)).toBe(298.15);

      // 常温 298.15 K
      expect(getElementPhaseAtTemp(fe, ROOM_TEMP_K)).toBe("solid");
      expect(getElementPhaseAtTemp(hg, ROOM_TEMP_K)).toBe("liquid");
      expect(getElementPhaseAtTemp(br, ROOM_TEMP_K)).toBe("liquid");

      // 极低温 100 K：Hg、Br 均凝固为固态
      expect(getElementPhaseAtTemp(hg, 100)).toBe("solid");
      expect(getElementPhaseAtTemp(br, 100)).toBe("solid");

      // 2000°C (2273.15 K)：Fe（熔点 1538°C，沸点 2862°C）为液态，Hg 为气态
      expect(getElementPhaseAtTemp(fe, celsiusToKelvin(2000))).toBe("liquid");
      expect(getElementPhaseAtTemp(hg, celsiusToKelvin(2000))).toBe("gas");

      // 4000°C (4273.15 K)：Fe 气化为气态
      expect(getElementPhaseAtTemp(fe, celsiusToKelvin(4000))).toBe("gas");

      // 砷 As（常压 614°C 升华）：低于沸点固态，高于沸点直接气态
      expect(getElementPhaseAtTemp(as, celsiusToKelvin(500))).toBe("solid");
      expect(getElementPhaseAtTemp(as, celsiusToKelvin(700))).toBe("gas");
    });

    it("8 维属性热力图归一化与双主题哑光色阶计算正确", () => {
      expect(HEATMAP_MODES).toHaveLength(8);
      const f = ELEMENT_BY_SYMBOL.get("F")!;
      const cs = ELEMENT_BY_SYMBOL.get("Cs")!;
      const os = ELEMENT_BY_SYMBOL.get("Os")!;
      const h = ELEMENT_BY_SYMBOL.get("H")!;

      expect(computeHeatmapNormalized(f, "electronegativity")).toBeCloseTo(1, 2);
      expect(computeHeatmapNormalized(cs, "electronegativity")!).toBeLessThan(0.1);
      expect(computeHeatmapNormalized(os, "density")!).toBeGreaterThan(0.9);
      expect(computeHeatmapNormalized(h, "density")!).toBeLessThan(0.1);
      expect(computeHeatmapNormalized(f, "category")).toBeNull();

      const lightSwatch = getHeatmapSwatchColor(0.75, "light");
      const darkSwatch = getHeatmapSwatchColor(0.75, "dark");
      expect(lightSwatch.backgroundColor).toContain("hsla(");
      expect(darkSwatch.borderColor).toContain("hsla(");
    });

    it("构造原理（Aufbau）与洪特规则轨道盒图：精准处理常规元素与 Cr/Cu/Pd 特例及四量子数", () => {
      // O (Z=8): 1s² 2s² 2p⁴ -> 2p 三个盒依次 ↑↓, ↑, ↑，最后一个电子在 m=-1, s=-1/2
      const oxygen = buildOrbitalConfiguration(8);
      expect(oxygen.isException).toBe(false);
      expect(oxygen.lastSubshellLabel).toBe("2p");
      expect(oxygen.lastElectronQuantum).toEqual({ n: 2, l: 1, m: -1, s: "-1/2" });
      const p2 = oxygen.subshells.find((s) => s.label === "2p")!;
      expect(p2.boxes).toEqual([
        { m: -1, up: true, down: true },
        { m: 0, up: true, down: false },
        { m: 1, up: true, down: false },
      ]);

      // Cr (Z=24): 特例 [Ar] 3d⁵ 4s¹
      const cr = buildOrbitalConfiguration(24);
      expect(cr.isException).toBe(true);
      expect(cr.subshells.find((s) => s.label === "4s")?.electrons).toBe(1);
      expect(cr.subshells.find((s) => s.label === "3d")?.electrons).toBe(5);
      expect(cr.lastElectronQuantum).toEqual({ n: 3, l: 2, m: 2, s: "+1/2" });

      // Cu (Z=29): 特例 [Ar] 3d¹⁰ 4s¹
      const cu = buildOrbitalConfiguration(29);
      expect(cu.isException).toBe(true);
      expect(cu.subshells.find((s) => s.label === "4s")?.electrons).toBe(1);
      expect(cu.subshells.find((s) => s.label === "3d")?.electrons).toBe(10);
      expect(cu.lastElectronQuantum).toEqual({ n: 3, l: 2, m: 2, s: "-1/2" });

      // Pd (Z=46): 特例 5s⁰ 4d¹⁰
      const pd = buildOrbitalConfiguration(46);
      expect(pd.isException).toBe(true);
      expect(pd.subshells.find((s) => s.label === "5s")?.electrons).toBe(0);
      expect(pd.subshells.find((s) => s.label === "4d")?.electrons).toBe(10);
    });

    it("化合物组合器精准匹配包含已选元素的 K12 化合物并返回可组合候选元素", () => {
      const naClMatches = findMatchingCompounds(["Na", "Cl"]);
      expect(naClMatches.some((c) => c.formula === "NaCl")).toBe(true);
      expect(naClMatches.some((c) => c.formula === "NaClO")).toBe(true);

      const combinable = getCombinableElements(["Na", "Cl"]);
      expect(combinable.has("O")).toBe(true);

      const html = renderToStaticMarkup(
        React.createElement(PeriodicTablePlugin, {
          theme: "light",
          subject: "化学",
          mode: "interactive",
        }),
      );
      expect(html).toContain('data-testid="pt-temperature-panel"');
      expect(html).toContain('data-testid="pt-heatmap-panel"');
      expect(html).toContain('data-testid="pt-subview-orbitals"');
      expect(html).toContain('data-testid="pt-subview-isotopes"');
      expect(html).toContain('data-testid="pt-right-tab-compounds"');
      expect(html).toContain('data-testid="pt-compare-panel"');
    });
  });

  describe("2. chemistry-solution-lab Tab 3：化学方程式配平与限量反应物计算", () => {
    it("内置 14 个经典 K12 化学方程式的预设最简配平系数全部严格守恒", () => {
      expect(K12_REACTION_PRESETS.length).toBeGreaterThanOrEqual(12);
      for (const rxn of K12_REACTION_PRESETS) {
        const res = evaluateEquationBalance(
          rxn,
          rxn.reactants.map((r) => r.balancedCoeff),
          rxn.products.map((p) => p.balancedCoeff),
        );
        expect(res.isBalanced, `反应 ${rxn.id} 应守恒`).toBe(true);
        expect(res.isMinimalIntegerRatio, `反应 ${rxn.id} 应为最简整数比`).toBe(true);

        // 系数翻倍后原子守恒但非最简整数比
        const doubled = evaluateEquationBalance(
          rxn,
          rxn.reactants.map((r) => r.balancedCoeff * 2),
          rxn.products.map((p) => p.balancedCoeff * 2),
        );
        expect(doubled.isBalanced).toBe(true);
        expect(doubled.isMinimalIntegerRatio).toBe(false);
      }
    });

    it("化学计量与限量反应物求解准确（含过量剩余与转化率）", () => {
      // N2 + 3H2 -> 2NH3：投入 3 mol N2 + 6 mol H2 -> H2 限量（ξ=2），生成 4 mol NH3，剩余 1 mol N2
      const haber = K12_REACTION_PRESETS.find((r) => r.id === "haber-ammonia")!;
      const res = solveStoichiometry(haber, [3, 6]);
      expect(res.reactionExtentMol).toBeCloseTo(2, 4);
      expect(res.limitingFormulas).toEqual(["H₂"]);
      expect(res.exactStoichiometricMatch).toBe(false);
      expect(res.reactants[0].leftoverMoles).toBeCloseTo(1, 3);
      expect(res.reactants[0].conversionPct).toBeCloseTo(66.7, 1);
      expect(res.reactants[1].leftoverMoles).toBe(0);
      expect(res.reactants[1].conversionPct).toBe(100);
      expect(res.products[0].producedMoles).toBeCloseTo(4, 3);

      // 恰好完全反应：2 mol N2 + 6 mol H2
      const exact = solveStoichiometry(haber, [2, 6]);
      expect(exact.exactStoichiometricMatch).toBe(true);
    });
  });

  describe("3. chemistry-solution-lab Tab 4：VSEPR 分子空间构型与极性判定", () => {
    it("涵盖 10 种 K12 预设分子及自定义成键/孤对电子构型、键角与整体极性判定", () => {
      expect(VSEPR_PRESET_MOLECULES).toHaveLength(10);

      // H2O (2 成键 + 2 孤对 -> V形，极性)
      const h2o = solveVseprGeometry(2, 2, -1.24);
      expect(h2o.molecularGeometryZh).toContain("V形");
      expect(h2o.idealBondAngleDeg).toBeCloseTo(104.5, 1);
      expect(h2o.isPolarMolecule).toBe(true);

      // NH3 (3 成键 + 1 孤对 -> 三角锥形，极性)
      const nh3 = solveVseprGeometry(3, 1, -0.84);
      expect(nh3.molecularGeometryZh).toContain("三角锥");
      expect(nh3.isPolarMolecule).toBe(true);

      // CO2 (2 成键 + 0 孤对 -> 直线型，非极性)
      const co2 = solveVseprGeometry(2, 0, 0.89);
      expect(co2.molecularGeometryZh).toBe("直线型");
      expect(co2.idealBondAngleDeg).toBe(180);
      expect(co2.isPolarMolecule).toBe(false);

      // CH4 (4 成键 + 0 孤对 -> 正四面体，非极性)
      const ch4 = solveVseprGeometry(4, 0, -0.35);
      expect(ch4.molecularGeometryZh).toBe("正四面体");
      expect(ch4.isPolarMolecule).toBe(false);

      // PCl5 (三角双锥，非极性) & SF6 (正八面体，非极性)
      expect(solveVseprGeometry(5, 0, 0.97).molecularGeometryZh).toBe("三角双锥");
      expect(solveVseprGeometry(5, 0, 0.97).isPolarMolecule).toBe(false);
      expect(solveVseprGeometry(6, 0, 1.4).molecularGeometryZh).toBe("正八面体");
      expect(solveVseprGeometry(6, 0, 1.4).isPolarMolecule).toBe(false);

      // 3D 透视投影返回有限坐标
      const proj = project3DPoint({ x: 1, y: 0, z: 0 }, 0.3, 0.4, 1, 230, 128);
      expect(Number.isFinite(proj.sx)).toBe(true);
      expect(Number.isFinite(proj.sy)).toBe(true);
    });
  });

  describe("4. chemistry-solution-lab Tab 5：勒夏特列化学平衡与原电池/电解池", () => {
    it("化学平衡移动方向、平衡常数 K 与速率曲线符合勒夏特列原理", () => {
      expect(EQUILIBRIUM_REACTIONS).toHaveLength(3);

      // 合成氨（放热，Δn = -2）：升温逆向移动且 K 减小，加压正向移动，催化剂不移动
      const cold = simulateEquilibrium({
        reactionId: "haber",
        temperatureK: 300,
        pressureAtm: 2,
        catalystEnabled: false,
        perturbation: "cool",
      });
      const hot = simulateEquilibrium({
        reactionId: "haber",
        temperatureK: 650,
        pressureAtm: 2,
        catalystEnabled: false,
        perturbation: "heat",
      });
      expect(cold.shiftDirection).toBe("forward");
      expect(hot.shiftDirection).toBe("reverse");
      expect(cold.kValue).toBeGreaterThan(hot.kValue);
      expect(hot.series.length).toBe(51);

      const compressHaber = simulateEquilibrium({
        reactionId: "haber",
        temperatureK: 400,
        pressureAtm: 5,
        catalystEnabled: false,
        perturbation: "compress",
      });
      expect(compressHaber.shiftDirection).toBe("forward");

      // HI 合成（Δn = 0）：加压平衡不移动
      const compressHi = simulateEquilibrium({
        reactionId: "hi-synthesis",
        temperatureK: 400,
        pressureAtm: 5,
        catalystEnabled: false,
        perturbation: "compress",
      });
      expect(compressHi.shiftDirection).toBe("none");

      // 催化剂：平衡不移动
      const cat = simulateEquilibrium({
        reactionId: "no2-dimer",
        temperatureK: 350,
        pressureAtm: 1,
        catalystEnabled: true,
        perturbation: "catalyst",
      });
      expect(cat.shiftDirection).toBe("none");
    });

    it("原电池标准电动势、能斯特方程、盐桥断路与电解池分解电压计算精准", () => {
      expect(GALVANIC_CELL_PRESETS).toHaveLength(3);
      expect(ELECTROLYTIC_CELL_PRESETS).toHaveLength(2);

      // 铜锌原电池标准态：E° = 0.34 - (-0.76) = 1.10 V
      const stdZnCu = solveGalvanicCell({
        pairId: "zn-cu",
        anodeConcM: 1.0,
        cathodeConcM: 1.0,
        saltBridgeInserted: true,
        circuitClosed: true,
      });
      expect(stdZnCu.standardEmfV).toBeCloseTo(1.1, 2);
      expect(stdZnCu.cellEmfV).toBeCloseTo(1.1, 3);
      expect(stdZnCu.currentFlowing).toBe(true);

      // 拔出盐桥后内电路断路，电动势归零
      const noBridge = solveGalvanicCell({
        pairId: "zn-cu",
        anodeConcM: 1.0,
        cathodeConcM: 1.0,
        saltBridgeInserted: false,
        circuitClosed: true,
      });
      expect(noBridge.currentFlowing).toBe(false);
      expect(noBridge.cellEmfV).toBe(0);

      // 电解池：低于分解电压时不电解，高于分解电压时启动电解
      const lowV = solveElectrolyticCell({ cellId: "brine", appliedVoltageV: 1.0, powerOn: true });
      const highV = solveElectrolyticCell({ cellId: "brine", appliedVoltageV: 4.5, powerOn: true });
      expect(lowV.isElectrolyzing).toBe(false);
      expect(highV.isElectrolyzing).toBe(true);
    });

    it("ChemistrySolutionLabPlugin 支持 5 大实验 Tab 完整 SSR 渲染", () => {
      const tabs = ["titration", "solubility", "balancing", "vsepr", "equilibrium"] as const;
      for (const tab of tabs) {
        const html = renderToStaticMarkup(
          React.createElement(ChemistrySolutionLabPlugin, {
            theme: "light",
            subject: "化学",
            mode: "interactive",
            initialState: { activeTab: tab } as Record<string, unknown>,
          }),
        );
        expect(html).toContain(`data-testid="chem-tab-${tab}"`);
      }

      const balHtml = renderToStaticMarkup(
        React.createElement(ChemistrySolutionLabPlugin, {
          theme: "light",
          subject: "化学",
          mode: "interactive",
          initialState: { activeTab: "balancing" } as Record<string, unknown>,
        }),
      );
      expect(balHtml).toContain('data-testid="chem-balance-scale-svg"');

      const vseprHtml = renderToStaticMarkup(
        React.createElement(ChemistrySolutionLabPlugin, {
          theme: "light",
          subject: "化学",
          mode: "interactive",
          initialState: { activeTab: "vsepr" } as Record<string, unknown>,
        }),
      );
      expect(vseprHtml).toContain('data-testid="chem-vsepr-svg"');

      const eqHtml = renderToStaticMarkup(
        React.createElement(ChemistrySolutionLabPlugin, {
          theme: "light",
          subject: "化学",
          mode: "interactive",
          initialState: { activeTab: "equilibrium" } as Record<string, unknown>,
        }),
      );
      expect(eqHtml).toContain('data-testid="chem-eq-rate-svg"');
    });
  });
});
