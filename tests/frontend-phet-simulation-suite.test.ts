import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  createDefaultChemistrySolutionLabState,
  createDefaultCircuitLabState,
  createDefaultPhysicsMechanicsLabState,
  createDefaultPhysicsOpticsLabState,
  deserializeChemistrySolutionLabState,
  deserializeCircuitLabState,
  deserializePhysicsMechanicsLabState,
  deserializePhysicsOpticsLabState,
  partitionSubjectToolPluginsBySubject,
} from "@/features/subject-tools";
import {
  generateCircuitWaveform,
  sampleCircuitInstantaneous,
  solveCircuitState,
} from "@/features/subject-tools/plugins/circuit-lab/circuit-engine";
import CircuitLabPlugin from "@/features/subject-tools/plugins/circuit-lab/CircuitLabPlugin";
import {
  computePendulumEnergy,
  measurePendulumPeriodRK4,
  simulateProjectileTrajectory,
  smallAnglePendulumPeriod,
  solveInclinedPlane,
  solveProjectileAnalytic,
  stepPendulumRK4,
} from "@/features/subject-tools/plugins/physics-mechanics-lab/mechanics-engine";
import PhysicsMechanicsLabPlugin from "@/features/subject-tools/plugins/physics-mechanics-lab/PhysicsMechanicsLabPlugin";
import {
  solveSnellRefraction,
  solveThinLens,
} from "@/features/subject-tools/plugins/physics-optics-lab/optics-engine";
import PhysicsOpticsLabPlugin from "@/features/subject-tools/plugins/physics-optics-lab/PhysicsOpticsLabPlugin";
import {
  calculateTitrationPH,
  generateTitrationCurve,
  getIndicatorVisual,
  solveSolutionConcentration,
} from "@/features/subject-tools/plugins/chemistry-solution-lab/solution-engine";
import ChemistrySolutionLabPlugin from "@/features/subject-tools/plugins/chemistry-solution-lab/ChemistrySolutionLabPlugin";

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

describe("原生 PhET 物理/化学多实验交互仿真套件（阶段 2）", () => {
  describe("1. 交直流电路实验台：AC 有效值、峰值、有功功率与双通道示波器波形", () => {
    it("AC 模式下精准计算 U_m = √2 U_rms、I_m = √2 I_rms、有功功率 P 与同相正弦波形", () => {
      const acState = deserializeCircuitLabState({
        ...createDefaultCircuitLabState("series"),
        sourceMode: "ac",
        acFrequencyHz: 50,
        voltageV: 12,
      });
      // R1=6Ω + L1=6Ω = 12Ω -> I_rms = 1.0 A, P = 12 W
      const res = solveCircuitState(acState);
      expect(res.sourceMode).toBe("ac");
      expect(res.frequencyHz).toBe(50);
      expect(res.rmsVoltageV).toBeCloseTo(12, 5);
      expect(res.peakVoltageV).toBeCloseTo(12 * Math.SQRT2, 5);
      expect(res.rmsCurrentA).toBeCloseTo(1.0, 5);
      expect(res.peakCurrentA).toBeCloseTo(Math.SQRT2, 5);
      expect(res.activePowerW).toBeCloseTo(12, 5);

      // 1/4 周期（t = 5 ms @ 50Hz）：sin(π/2) = 1，瞬时电压/电流达峰值，瞬时功率 = 2P
      const quarterPeriod = sampleCircuitInstantaneous(acState, res, 0.005);
      expect(quarterPeriod.voltageV).toBeCloseTo(12 * Math.SQRT2, 4);
      expect(quarterPeriod.currentA).toBeCloseTo(Math.SQRT2, 4);
      expect(quarterPeriod.instantPowerW).toBeCloseTo(24, 4);

      // 半周期（t = 10 ms）：sin(π) = 0
      const halfPeriod = sampleCircuitInstantaneous(acState, res, 0.01);
      expect(Math.abs(halfPeriod.voltageV)).toBeLessThan(1e-6);
      expect(Math.abs(halfPeriod.currentA)).toBeLessThan(1e-6);

      // 示波器采样点数量与连续性
      const wave = generateCircuitWaveform(acState, res, 0, 0.04, 120);
      expect(wave).toHaveLength(120);
      expect(Math.max(...wave.map((w) => w.voltageV))).toBeCloseTo(12 * Math.SQRT2, 1);

      const html = renderToStaticMarkup(
        React.createElement(CircuitLabPlugin, {
          theme: "light",
          subject: "物理",
          mode: "interactive",
          initialState: acState,
        }),
      );
      expect(html).toContain('data-testid="circuit-oscilloscope"');
      expect(html).toContain('data-testid="circuit-power-meter"');
      expect(html).toContain("50 Hz");
    });
  });

  describe("2. 物理力学交互仿真插件（physics-mechanics-lab）", () => {
    it("斜面受力分解：精确区分静止自锁（tanθ ≤ μ）与匀加速下滑", () => {
      // θ=30°, tan30°≈0.577, μ=0.65 -> 静止自锁
      const staticRes = solveInclinedPlane(
        { angleDeg: 30, massKg: 4, frictionCoeff: 0.65, gravity: 9.8 },
        2,
      );
      expect(staticRes.status).toBe("static");
      expect(staticRes.accelerationMs2).toBe(0);
      expect(staticRes.velocityMs).toBe(0);
      expect(staticRes.displacementM).toBe(0);
      expect(staticRes.frictionForceN).toBeCloseTo(staticRes.parallelForceN, 5);

      // θ=30°, m=4kg, μ=0.2, g=9.8 -> a = g(sin30° - 0.2*cos30°) ≈ 3.2026 m/s²
      const slideRes = solveInclinedPlane(
        { angleDeg: 30, massKg: 4, frictionCoeff: 0.2, gravity: 9.8 },
        1.5,
      );
      const expectedA = 9.8 * (Math.sin(Math.PI / 6) - 0.2 * Math.cos(Math.PI / 6));
      expect(slideRes.status).toBe("sliding");
      expect(slideRes.accelerationMs2).toBeCloseTo(expectedA, 4);
      expect(slideRes.velocityMs).toBeCloseTo(expectedA * 1.5, 4);
      expect(slideRes.displacementM).toBeCloseTo(0.5 * expectedA * 1.5 * 1.5, 4);
    });

    it("单摆 RK4 数值积分：无阻尼机械能守恒、小角周期逼近 2π√(L/g) 且大角周期显著变长", () => {
      const smallParams = {
        lengthM: 1.0,
        massKg: 2.0,
        initialAngleDeg: 5,
        damping: 0,
        gravity: 9.8,
      };
      const tSmallFormula = smallAnglePendulumPeriod(1.0, 9.8);
      const tSmallMeasured = measurePendulumPeriodRK4(smallParams);
      expect(tSmallMeasured).toBeCloseTo(tSmallFormula, 2);

      // 大摆角 70° 周期应明显大于小角近似周期
      const tLargeMeasured = measurePendulumPeriodRK4({
        ...smallParams,
        initialAngleDeg: 70,
      });
      expect(tLargeMeasured).toBeGreaterThan(tSmallFormula * 1.08);

      // RK4 能量守恒校验（无阻尼步进 500 步）
      let st = { thetaRad: (45 * Math.PI) / 180, omegaRadS: 0, timeSec: 0 };
      const e0 = computePendulumEnergy(st, smallParams).totalJ;
      for (let i = 0; i < 500; i += 1) {
        st = stepPendulumRK4(st, 0.005, smallParams);
      }
      const eEnd = computePendulumEnergy(st, smallParams).totalJ;
      expect(Math.abs(eEnd - e0) / e0).toBeLessThan(1e-4);
    });

    it("抛体运动：无阻力 RK4 与解析解高度吻合，开启空气阻力后射程与最大高度降低", () => {
      const base = { v0: 20, angleDeg: 45, h0: 5, gravity: 9.8 };
      const analytic = solveProjectileAnalytic(base);
      const ideal = simulateProjectileTrajectory({ ...base, airDragEnabled: false });
      expect(ideal.flightTimeSec).toBeCloseTo(analytic.flightTimeSec, 2);
      expect(ideal.maxHeightM).toBeCloseTo(analytic.maxHeightM, 2);
      expect(ideal.horizontalRangeM).toBeCloseTo(analytic.horizontalRangeM, 1);

      const dragged = simulateProjectileTrajectory({ ...base, airDragEnabled: true });
      expect(dragged.horizontalRangeM).toBeLessThan(ideal.horizontalRangeM);
      expect(dragged.maxHeightM).toBeLessThan(ideal.maxHeightM);

      const defState = deserializePhysicsMechanicsLabState("invalid");
      expect(defState).toEqual(createDefaultPhysicsMechanicsLabState());

      const html = renderToStaticMarkup(
        React.createElement(PhysicsMechanicsLabPlugin, {
          theme: "light",
          subject: "物理",
          mode: "interactive",
        }),
      );
      expect(html).toContain('data-testid="physics-mechanics-lab-plugin"');
      expect(html).toContain('data-testid="mechanics-incline-svg"');
    });
  });

  describe("3. 物理光学折射与透镜成像仿真插件（physics-optics-lab）", () => {
    it("薄透镜成像公式 1/u + 1/v = 1/f：覆盖凸透镜实像/虚像/u=f 不成像边界与凹透镜虚像", () => {
      // 凸透镜 u=30, f=10 -> v=15, m=-0.5（倒立缩小实像）
      const realDim = solveThinLens({
        lensType: "convex",
        objectDistanceCm: 30,
        focalLengthCm: 10,
        objectHeightCm: 4,
      });
      expect(realDim.noImage).toBe(false);
      expect(realDim.imageDistanceCm).toBeCloseTo(15, 5);
      expect(realDim.magnification).toBeCloseTo(-0.5, 5);
      expect(realDim.isReal).toBe(true);
      expect(realDim.isUpright).toBe(false);
      expect(realDim.sizeClass).toBe("diminished");

      // 凸透镜 u=10, f=10 -> 不成像
      const atFocus = solveThinLens({
        lensType: "convex",
        objectDistanceCm: 10,
        focalLengthCm: 10,
        objectHeightCm: 4,
      });
      expect(atFocus.noImage).toBe(true);
      expect(atFocus.imageDistanceCm).toBeNull();

      // 凸透镜 u=6, f=10 -> v=-15, m=+2.5（正立放大虚像）
      const virtualMag = solveThinLens({
        lensType: "convex",
        objectDistanceCm: 6,
        focalLengthCm: 10,
        objectHeightCm: 4,
      });
      expect(virtualMag.imageDistanceCm).toBeCloseTo(-15, 5);
      expect(virtualMag.magnification).toBeCloseTo(2.5, 5);
      expect(virtualMag.isReal).toBe(false);
      expect(virtualMag.isUpright).toBe(true);
      expect(virtualMag.sizeClass).toBe("magnified");

      // 凹透镜 u=20, f=-10 -> v=-20/3, m=+1/3（正立缩小虚像）
      const concave = solveThinLens({
        lensType: "concave",
        objectDistanceCm: 20,
        focalLengthCm: 10,
        objectHeightCm: 4,
      });
      expect(concave.imageDistanceCm).toBeCloseTo(-20 / 3, 4);
      expect(concave.isReal).toBe(false);
      expect(concave.isUpright).toBe(true);
      expect(concave.sizeClass).toBe("diminished");
    });

    it("斯涅尔折射定律与全反射临界角判断准确", () => {
      // 空气(1.0) -> 玻璃(1.5), θ1 = 30° -> sinθ2 = 1/3 -> θ2 ≈ 19.47°
      const airToGlass = solveSnellRefraction({ incidentAngleDeg: 30, n1: 1.0, n2: 1.5 });
      expect(airToGlass.reflectionAngleDeg).toBe(30);
      expect(airToGlass.isTotalInternalReflection).toBe(false);
      expect(airToGlass.criticalAngleDeg).toBeNull();
      expect(airToGlass.refractedAngleDeg).toBeCloseTo((Math.asin(1 / 3) * 180) / Math.PI, 3);

      // 玻璃(1.5) -> 空气(1.0), 临界角 arcsin(1/1.5) ≈ 41.81°
      const tir = solveSnellRefraction({ incidentAngleDeg: 45, n1: 1.5, n2: 1.0 });
      expect(tir.criticalAngleDeg).toBeCloseTo((Math.asin(1 / 1.5) * 180) / Math.PI, 3);
      expect(tir.isTotalInternalReflection).toBe(true);
      expect(tir.refractedAngleDeg).toBeNull();

      expect(deserializePhysicsOpticsLabState(null)).toEqual(createDefaultPhysicsOpticsLabState());

      const html = renderToStaticMarkup(
        React.createElement(PhysicsOpticsLabPlugin, {
          theme: "light",
          subject: "物理",
          mode: "interactive",
        }),
      );
      expect(html).toContain('data-testid="physics-optics-lab-plugin"');
      expect(html).toContain('data-testid="optics-lens-svg"');
    });
  });

  describe("4. 化学酸碱 pH 与溶液浓度配比仿真插件（chemistry-solution-lab）", () => {
    it("强酸强碱与弱酸强碱滴定：pH、等当点水解与指示剂变色计算精准", () => {
      // 0.1M HCl (25mL) + 0.1M NaOH: 初始 pH = 1.00，25mL 等当点 pH = 7.00
      const hclStart = calculateTitrationPH({
        analyteId: "hcl",
        titrantId: "naoh",
        analyteConcM: 0.1,
        analyteVolMl: 25,
        titrantConcM: 0.1,
        titrantVolMl: 0,
        addedWaterMl: 0,
      });
      expect(hclStart.pH).toBeCloseTo(1.0, 2);
      expect(hclStart.equivalenceVolMl).toBeCloseTo(25, 4);

      const hclEq = calculateTitrationPH({
        analyteId: "hcl",
        titrantId: "naoh",
        analyteConcM: 0.1,
        analyteVolMl: 25,
        titrantConcM: 0.1,
        titrantVolMl: 25,
        addedWaterMl: 0,
      });
      expect(hclEq.pH).toBeCloseTo(7.0, 2);

      // 0.1M CH3COOH (25mL) + 0.1M NaOH:
      // 初始 pH ≈ 2.87，半等当点 12.5mL pH ≈ pKa ≈ 4.74，等当点 25mL 呈碱性 pH ≈ 8.72
      const weakHalf = calculateTitrationPH({
        analyteId: "ch3cooh",
        titrantId: "naoh",
        analyteConcM: 0.1,
        analyteVolMl: 25,
        titrantConcM: 0.1,
        titrantVolMl: 12.5,
        addedWaterMl: 0,
      });
      expect(weakHalf.pH).toBeCloseTo(-Math.log10(1.8e-5), 1);

      const weakEq = calculateTitrationPH({
        analyteId: "ch3cooh",
        titrantId: "naoh",
        analyteConcM: 0.1,
        analyteVolMl: 25,
        titrantConcM: 0.1,
        titrantVolMl: 25,
        addedWaterMl: 0,
      });
      expect(weakEq.pH).toBeGreaterThan(8.5);
      expect(weakEq.pH).toBeLessThan(9.0);

      // 酚酞在 pH=7 无色，pH=9 变浅粉红
      expect(getIndicatorVisual("phenolphthalein", 7).colorNameZh).toContain("无色");
      expect(getIndicatorVisual("phenolphthalein", 9).colorNameZh).toContain("粉红");

      // 滴定曲线单调递增（酸被碱滴定）
      const curve = generateTitrationCurve(
        {
          analyteId: "hcl",
          titrantId: "naoh",
          analyteConcM: 0.1,
          analyteVolMl: 25,
          titrantConcM: 0.1,
          addedWaterMl: 0,
        },
        50,
        50,
      );
      expect(curve[0].pH).toBeLessThan(2);
      expect(curve[curve.length - 1].pH).toBeGreaterThan(12);
    });

    it("溶液摩尔浓度与 20°C 过饱和晶体析出锁定计算精准", () => {
      // CuSO4 (M=159.61, S=20.7g/100mL): 0.5L 水最大可溶 103.5g (≈0.6485 mol)
      // 加入 0.3 mol (47.88g) -> 未饱和，c = 0.60 mol/L
      const unsat = solveSolutionConcentration({
        soluteId: "cuso4",
        soluteMoles: 0.3,
        solventVolL: 0.5,
      });
      expect(unsat.isSaturated).toBe(false);
      expect(unsat.molarityM).toBeCloseTo(0.6, 3);
      expect(unsat.precipitateMassG).toBe(0);

      // 加入 1.5 mol (239.42g) -> 超过 103.5g 上限，锁定饱和浓度并析出未溶晶体
      const oversat = solveSolutionConcentration({
        soluteId: "cuso4",
        soluteMoles: 1.5,
        solventVolL: 0.5,
      });
      expect(oversat.isSaturated).toBe(true);
      expect(oversat.dissolvedMassG).toBeCloseTo(103.5, 2);
      expect(oversat.precipitateMassG).toBeCloseTo(1.5 * 159.61 - 103.5, 1);
      expect(oversat.molarityM).toBeCloseTo(oversat.saturationMolarityM, 4);

      expect(deserializeChemistrySolutionLabState(null)).toEqual(
        createDefaultChemistrySolutionLabState(),
      );

      const html = renderToStaticMarkup(
        React.createElement(ChemistrySolutionLabPlugin, {
          theme: "light",
          subject: "化学",
          mode: "interactive",
        }),
      );
      expect(html).toContain('data-testid="chemistry-solution-lab-plugin"');
      expect(html).toContain('data-testid="chem-titration-beaker-svg"');
      expect(html).toContain('data-testid="chem-titration-curve-svg"');
    });
  });

  describe("5. 学科推荐自动适配与全站零第三方学科外链静态门禁", () => {
    it("物理与化学班级自动置顶推荐对应全部新插件，全站保持零第三方外链", () => {
      const physPart = partitionSubjectToolPluginsBySubject("高中物理", "teacher");
      expect(physPart.matched.map((p) => p.id)).toEqual([
        "circuit-lab",
        "physics-mechanics-lab",
        "physics-optics-lab",
        "physics-em-thermo-lab",
      ]);

      const chemPart = partitionSubjectToolPluginsBySubject("高一化学", "teacher");
      expect(chemPart.matched.map((p) => p.id)).toEqual([
        "periodic-table",
        "chemistry-solution-lab",
      ]);

      const files = collectAllSourceFiles(CLIENT_DIR);
      const forbidden = [
        /https?:\/\/(?:www\.)?geogebra\.org/i,
        /https?:\/\/(?:www\.)?desmos\.com/i,
        /https?:\/\/phet\.colorado\.edu/i,
        /https?:\/\/(?:www\.)?ptable\.com/i,
      ];
      const hits: string[] = [];
      for (const file of files) {
        const src = readFileSync(file, "utf8");
        for (const re of forbidden) {
          if (re.test(src)) hits.push(`${file}: ${re.source}`);
        }
      }
      expect(hits).toEqual([]);
    });
  });
});
