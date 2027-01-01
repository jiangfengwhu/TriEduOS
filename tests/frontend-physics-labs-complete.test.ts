import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  generateExtendedWaveform,
  getEffectiveResistance,
  measureVirtualAmmeter,
  measureVirtualVoltmeter,
  solveDiodeRectifier,
  solveFreeBuilderCircuit,
  solveRcTransient,
  solveRlcSeriesCircuit,
} from "@/features/subject-tools/plugins/circuit-lab/circuit-engine";
import CircuitLabPlugin from "@/features/subject-tools/plugins/circuit-lab/CircuitLabPlugin";
import { CircuitExtendedView } from "@/features/subject-tools/plugins/circuit-lab/CircuitExtendedView";
import {
  computeCircularSpeed,
  computeEscapeSpeed,
  computeOrbitDiagnostics,
  computeSpringMetrics,
  generateSpringWaveforms,
  resolveCollision2D,
  solveBuoyancy,
  solveCollision1D,
  solveSpringStaticEquilibrium,
  stepOrbitRK4,
  stepSpringRK4,
} from "@/features/subject-tools/plugins/physics-mechanics-lab/mechanics-engine";
import PhysicsMechanicsLabPlugin from "@/features/subject-tools/plugins/physics-mechanics-lab/PhysicsMechanicsLabPlugin";
import { MechanicsExtendedTabs } from "@/features/subject-tools/plugins/physics-mechanics-lab/MechanicsExtendedTabs";
import {
  cauchyRefractiveIndex,
  sampleStringWave,
  solveDopplerEffect,
  solveDoubleSlitInterference,
  solveMirrorImaging,
  solvePrismDispersion,
  wavelengthToRgb,
} from "@/features/subject-tools/plugins/physics-optics-lab/optics-engine";
import PhysicsOpticsLabPlugin from "@/features/subject-tools/plugins/physics-optics-lab/PhysicsOpticsLabPlugin";
import { OpticsExtendedTabs } from "@/features/subject-tools/plugins/physics-optics-lab/OpticsExtendedTabs";

describe("三款物理学科教具插件完整功能补全单元测试", () => {
  describe("1. circuit-lab：RLC 交流阻抗/相位差/谐振、RC 暂态、二极管整流、自由电路与保险丝熔断", () => {
    it("精确计算感抗 X_L、容抗 X_C、总阻抗 Z、相位差 Δφ、谐振频率 f_0 与功率因数 cosφ", () => {
      // L = 100 mH = 0.1 H, C = 100 μF = 1e-4 F -> f0 = 1 / (2π√(1e-5)) ≈ 50.3292 Hz
      const f0Expected = 1 / (2 * Math.PI * Math.sqrt(0.1 * 1e-4));
      const resAtResonance = solveRlcSeriesCircuit({
        sourceMode: "ac",
        voltageV: 12,
        frequencyHz: f0Expected,
        resistanceOhm: 10,
        inductanceMh: 100,
        capacitanceUf: 100,
        switchClosed: true,
        fuseRatedCurrentA: 5,
        fuseBlown: false,
      });

      expect(resAtResonance.resonanceFreqHz).toBeCloseTo(f0Expected, 3);
      expect(resAtResonance.isNearResonance).toBe(true);
      expect(resAtResonance.impedanceOhm).toBeCloseTo(10, 3);
      expect(Math.abs(resAtResonance.phaseAngleDeg)).toBeLessThan(0.5);
      expect(resAtResonance.powerFactor).toBeCloseTo(1, 3);
      expect(resAtResonance.rmsCurrentA).toBeCloseTo(1.2, 3);
      expect(resAtResonance.activePowerW).toBeCloseTo(14.4, 2);

      // 高于谐振频率（f = 120 Hz）呈感性，X_L > X_C，Δφ > 0
      const inductive = solveRlcSeriesCircuit({
        sourceMode: "ac",
        voltageV: 12,
        frequencyHz: 120,
        resistanceOhm: 10,
        inductanceMh: 100,
        capacitanceUf: 100,
        switchClosed: true,
        fuseRatedCurrentA: 5,
        fuseBlown: false,
      });
      expect(inductive.inductiveReactanceOhm).toBeGreaterThan(inductive.capacitiveReactanceOhm);
      expect(inductive.phaseAngleDeg).toBeGreaterThan(0);
      expect(inductive.powerFactor).toBeLessThan(1);

      // 保险丝过流自动熔断保护（U=24V, R=2Ω, 谐振时 I=12A > 3A）
      const blown = solveRlcSeriesCircuit({
        sourceMode: "ac",
        voltageV: 24,
        frequencyHz: f0Expected,
        resistanceOhm: 2,
        inductanceMh: 100,
        capacitanceUf: 100,
        switchClosed: true,
        fuseRatedCurrentA: 3,
        fuseBlown: false,
      });
      expect(blown.fuseBlown).toBe(true);
      expect(blown.rmsCurrentA).toBe(0);
    });

    it("RC 充放电满足指数响应（t = τ 时充电达 63.2%），二极管支持正向导通/反向截止与交流半波整流", () => {
      // R=100Ω, C=1000μF -> τ = 0.1 s
      const rcCharge = solveRcTransient({
        voltageV: 10,
        resistanceOhm: 100,
        capacitanceUf: 1000,
        phase: "charge",
        timeSec: 0.1,
      });
      expect(rcCharge.tauSec).toBeCloseTo(0.1, 5);
      expect(rcCharge.capacitorVoltageV).toBeCloseTo(10 * (1 - Math.exp(-1)), 4);
      expect(rcCharge.currentA).toBeCloseTo(0.1 * Math.exp(-1), 4);

      const dcForward = solveDiodeRectifier({
        sourceMode: "dc",
        voltageV: 10.7,
        frequencyHz: 50,
        loadResistanceOhm: 10,
        diodeDirection: "forward",
        switchClosed: true,
        fuseRatedCurrentA: 5,
        fuseBlown: false,
      });
      expect(dcForward.conducting).toBe(true);
      expect(dcForward.avgCurrentA).toBeCloseTo(1.0, 4);

      const dcReverse = solveDiodeRectifier({
        sourceMode: "dc",
        voltageV: 10.7,
        frequencyHz: 50,
        loadResistanceOhm: 10,
        diodeDirection: "reverse",
        switchClosed: true,
        fuseRatedCurrentA: 5,
        fuseBlown: false,
      });
      expect(dcReverse.conducting).toBe(false);
      expect(dcReverse.rmsCurrentA).toBe(0);

      // 交流半波整流波形：负半周电流恒为 0
      const rectWave = generateExtendedWaveform(
        {
          mode: "diode-rectifier",
          sourceMode: "ac",
          frequencyHz: 50,
          peakVoltageV: 12,
          peakCurrentA: 1.2,
          phaseAngleRad: 0,
          diodeDirection: "forward",
        },
        0,
        0.02,
        100,
      );
      expect(rectWave.some((p) => p.currentA > 0.5)).toBe(true);
      expect(rectWave.every((p) => p.currentA >= -1e-9)).toBe(true);
    });

    it("自由电路滑动变阻器、虚拟电压表/非接触电流表探针与扩展视图 SSR 渲染正常", () => {
      const free = solveFreeBuilderCircuit({
        sourceMode: "dc",
        voltageV: 12,
        frequencyHz: 50,
        mainSwitchClosed: true,
        components: [
          { id: "rh", kind: "rheostat", label: "滑动变阻器", resistanceOhm: 20, wiperRatio: 0.4 },
          { id: "b1", kind: "bulb", label: "小灯泡", resistanceOhm: 4, ratedPowerW: 4 },
          { id: "f1", kind: "fuse", label: "保险丝", resistanceOhm: 0, ratedCurrentA: 3, blown: false },
        ],
      });
      // R_eff = 20*0.4 + 4 = 12Ω -> I = 1.0 A
      expect(getEffectiveResistance({ id: "rh", kind: "rheostat", label: "R", resistanceOhm: 20, wiperRatio: 0.4 })).toBeCloseTo(8, 5);
      expect(free.rmsCurrentA).toBeCloseTo(1.0, 4);
      expect(measureVirtualVoltmeter(free.nodes, "N0", "N1")).toBeCloseTo(8.0, 4);
      expect(measureVirtualAmmeter([{ id: "main", label: "干路", currentA: free.rmsCurrentA }], "main").currentA).toBeCloseTo(1.0, 4);

      const mainHtml = renderToStaticMarkup(
        React.createElement(CircuitLabPlugin, { theme: "light", subject: "物理", mode: "interactive" }),
      );
      expect(mainHtml).toContain('data-testid="circuit-mode-rlc-series"');
      expect(mainHtml).toContain('data-testid="circuit-flow-electron"');
      expect(mainHtml).toContain('data-testid="circuit-style-realistic"');

      for (const extMode of ["rlc-series", "rc-transient", "diode-rectifier", "free-builder"] as const) {
        const html = renderToStaticMarkup(
          React.createElement(CircuitExtendedView, {
            mode: extMode,
            isReadonly: false,
            sourceMode: "ac",
            voltageV: 12,
            acFrequencyHz: 50,
            mainSwitchClosed: true,
            flowMode: "electron",
            diagramStyle: "realistic",
            scopeRunning: false,
            msPerDiv: 10,
            scopeTimeSec: 0,
            onToggleScopeRunning: () => {},
            onChangeMsPerDiv: () => {},
            onChangeVoltage: () => {},
            onChangeFrequency: () => {},
            onToggleMainSwitch: () => {},
          }),
        );
        expect(html).toContain(`data-testid="circuit-extended-${extMode}"`);
      }
    });
  });

  describe("2. physics-mechanics-lab：弹簧振子、碰撞动量守恒、天体轨道与浮力压强", () => {
    it("弹簧振子：胡克平衡伸长量、简谐周期与无阻尼 RK4 能量守恒精确", () => {
      const eq = solveSpringStaticEquilibrium({ kNm: 40, massKg: 1.6, gravity: 9.8 });
      expect(eq.equilibriumExtM).toBeCloseTo((1.6 * 9.8) / 40, 5);
      expect(eq.periodSec).toBeCloseTo(2 * Math.PI * Math.sqrt(1.6 / 40), 5);

      const params = { kNm: 40, massKg: 1.6, damping: 0, gravity: 9.8, initialDispM: 0.3 };
      let st = { xM: 0.3, vMs: 0, aMs2: (-40 * 0.3) / 1.6, timeSec: 0 };
      const e0 = computeSpringMetrics(st, params).totalEnergyJ;
      for (let i = 0; i < 400; i += 1) {
        st = stepSpringRK4(st, 0.005, params);
      }
      const eEnd = computeSpringMetrics(st, params).totalEnergyJ;
      expect(Math.abs(eEnd - e0) / e0).toBeLessThan(1e-3);

      const wave = generateSpringWaveforms(params, 2, 60);
      expect(wave).toHaveLength(60);
    });

    it("碰撞实验室：1D/2D 碰撞总动量严格守恒，弹性碰撞动能守恒，非弹性碰撞动能损失准确", () => {
      const elastic = solveCollision1D({ m1: 2, m2: 3, v1: 5, v2: -2, restitution: 1 });
      expect(elastic.momentumDiff).toBeLessThan(1e-9);
      expect(elastic.keLossJ).toBeLessThan(1e-9);

      const inelastic = solveCollision1D({ m1: 2, m2: 3, v1: 5, v2: 0, restitution: 0 });
      expect(inelastic.momentumDiff).toBeLessThan(1e-9);
      expect(inelastic.v1After).toBeCloseTo(2, 5);
      expect(inelastic.v2After).toBeCloseTo(2, 5);
      expect(inelastic.keLossJ).toBeCloseTo(15, 4);

      const col2d = resolveCollision2D(
        { x: 100, y: 100, vx: 6, vy: 1, mass: 2, radius: 20 },
        { x: 132, y: 112, vx: -2, vy: 0, mass: 3, radius: 20 },
        0.8,
      );
      expect(col2d.collided).toBe(true);
      expect(col2d.pxAfter).toBeCloseTo(col2d.pxBefore, 6);
      expect(col2d.pyAfter).toBeCloseTo(col2d.pyBefore, 6);
      expect(col2d.keLossJ).toBeGreaterThan(0);
    });

    it("万有引力与天体轨道：RK4 积分保持角动量与机械能守恒，精准区分圆轨道与逃逸轨道", () => {
      const r0 = 100;
      const vc = computeCircularSpeed(1, r0);
      const vesc = computeEscapeSpeed(1, r0);
      expect(vesc).toBeCloseTo(vc * Math.SQRT2, 5);

      let st = { x: r0, y: 0, vx: 0, vy: vc, timeSec: 0 };
      const d0 = computeOrbitDiagnostics(st, 1);
      expect(d0.orbitClassZh).toBe("近圆轨道");
      for (let i = 0; i < 400; i += 1) {
        st = stepOrbitRK4(st, 0.01, 1);
      }
      const dEnd = computeOrbitDiagnostics(st, 1);
      expect(Math.abs(dEnd.angularMomentum - d0.angularMomentum) / Math.abs(d0.angularMomentum)).toBeLessThan(1e-4);
      expect(Math.abs(dEnd.specificEnergy - d0.specificEnergy) / Math.abs(d0.specificEnergy)).toBeLessThan(1e-4);

      const escapeDiag = computeOrbitDiagnostics({ x: r0, y: 0, vx: 0, vy: vesc * 1.15, timeSec: 0 }, 1);
      expect(escapeDiag.orbitClassZh).toBe("双曲线逃逸");
    });

    it("浮力与流体压强：阿基米德浮力、视重、静水压强与漂浮/悬浮/沉底判定准确，4 个新 Tab SSR 渲染正常", () => {
      const woodInWater = solveBuoyancy({
        objectDensityKgM3: 600,
        fluidDensityKgM3: 1000,
        objectVolumeL: 5,
        submergedFraction: 0.6,
        depthM: 0.3,
        gravity: 9.8,
      });
      expect(woodInWater.naturalState).toBe("floating");
      expect(woodInWater.equilibriumSubmergedFraction).toBeCloseTo(0.6, 4);
      expect(woodInWater.buoyancyN).toBeCloseTo(1000 * 9.8 * 0.003, 4);
      expect(woodInWater.apparentWeightN).toBeCloseTo(0, 4);
      expect(woodInWater.gaugePressureKpa).toBeCloseTo((1000 * 9.8 * 0.3) / 1000, 4);

      const ironInWater = solveBuoyancy({
        objectDensityKgM3: 7870,
        fluidDensityKgM3: 1000,
        objectVolumeL: 2,
        submergedFraction: 1,
        depthM: 0.5,
        gravity: 9.8,
      });
      expect(ironInWater.naturalState).toBe("sinking");
      expect(ironInWater.apparentWeightN).toBeCloseTo(ironInWater.weightN - ironInWater.buoyancyN, 4);

      const mainHtml = renderToStaticMarkup(
        React.createElement(PhysicsMechanicsLabPlugin, { theme: "light", subject: "物理", mode: "interactive" }),
      );
      expect(mainHtml).toContain('data-testid="mechanics-tab-spring"');
      expect(mainHtml).toContain('data-testid="mechanics-tab-collision"');
      expect(mainHtml).toContain('data-testid="mechanics-tab-orbit"');
      expect(mainHtml).toContain('data-testid="mechanics-tab-buoyancy"');

      for (const tab of ["spring", "collision", "orbit", "buoyancy"] as const) {
        const html = renderToStaticMarkup(
          React.createElement(MechanicsExtendedTabs, {
            activeTab: tab,
            isReadonly: false,
            playing: false,
            speed: 1,
            resetSignal: 0,
          }),
        );
        expect(html).toContain(`data-testid="mechanics-${tab}-view"`);
      }
    });
  });

  describe("3. physics-optics-lab：球面镜/平面镜、三棱镜色散、双缝干涉、驻波与多普勒效应", () => {
    it("平面镜与球面镜成像公式精准覆盖实像、虚像与 u=f 临界不成像", () => {
      const plane = solveMirrorImaging({
        mirrorType: "plane",
        objectDistanceCm: 20,
        curvatureRadiusCm: 20,
        objectHeightCm: 4,
      });
      expect(plane.imageDistanceCm).toBe(-20);
      expect(plane.magnification).toBe(1);
      expect(plane.isReal).toBe(false);

      // 凹面镜 R=20 -> f=10, u=30 -> v=15, m=-0.5（倒立缩小实像）
      const concaveReal = solveMirrorImaging({
        mirrorType: "concave",
        objectDistanceCm: 30,
        curvatureRadiusCm: 20,
        objectHeightCm: 4,
      });
      expect(concaveReal.imageDistanceCm).toBeCloseTo(15, 5);
      expect(concaveReal.magnification).toBeCloseTo(-0.5, 5);
      expect(concaveReal.isReal).toBe(true);

      const concaveNoImg = solveMirrorImaging({
        mirrorType: "concave",
        objectDistanceCm: 10,
        curvatureRadiusCm: 20,
        objectHeightCm: 4,
      });
      expect(concaveNoImg.noImage).toBe(true);

      const convex = solveMirrorImaging({
        mirrorType: "convex",
        objectDistanceCm: 20,
        curvatureRadiusCm: 20,
        objectHeightCm: 4,
      });
      expect(convex.isReal).toBe(false);
      expect(convex.isUpright).toBe(true);
      expect(convex.magnification!).toBeLessThan(1);
    });

    it("三棱镜柯西色散紫光偏折大于红光，杨氏双缝干涉 Δx = Lλ/d 与 RGB 映射准确", () => {
      expect(cauchyRefractiveIndex(405, 1.701, 0.0138)).toBeGreaterThan(
        cauchyRefractiveIndex(680, 1.701, 0.0138),
      );
      const rays = solvePrismDispersion({ apexAngleDeg: 60, incidentAngleDeg: 52, glassId: "crown" });
      expect(rays).toHaveLength(7);
      const red = rays[0];
      const violet = rays[rays.length - 1];
      expect(red.deviationDeg).not.toBeNull();
      expect(violet.deviationDeg).not.toBeNull();
      expect(violet.deviationDeg!).toBeGreaterThan(red.deviationDeg!);

      // L=1.5m, λ=600nm, d=0.5mm -> Δx = 1.5 * 600 * 1e-3 / 0.5 = 1.8 mm
      const slit = solveDoubleSlitInterference({
        wavelengthNm: 600,
        slitSeparationMm: 0.5,
        screenDistanceM: 1.5,
      });
      expect(slit.fringeSpacingMm).toBeCloseTo(1.8, 5);
      expect(wavelengthToRgb(650)).toMatch(/^#[0-9a-f]{6}$/i);
      const centerSample = slit.samples[Math.floor(slit.samples.length / 2)];
      expect(centerSample.intensity).toBeCloseTo(1, 3);
    });

    it("弦波驻波波节/波腹位置准确，多普勒频移与超音速马赫锥计算正确，3 个新 Tab SSR 渲染正常", () => {
      const fixedWave = sampleStringWave(
        {
          waveMode: "continuous",
          boundary: "fixed",
          amplitude: 1,
          frequencyHz: 2,
          waveSpeed: 4,
          damping: 0,
          stringLengthM: 4,
        },
        0.125,
      );
      expect(fixedWave.wavelengthM).toBeCloseTo(2, 5);
      expect(fixedWave.nodePositionsM).toContain(4);
      expect(fixedWave.antinodePositionsM.length).toBeGreaterThan(0);

      // 固定端 x=L 处合成振幅应为 0
      const endSample = fixedWave.samples[fixedWave.samples.length - 1];
      expect(Math.abs(endSample.yTotal)).toBeLessThan(1e-6);

      const doppler = solveDopplerEffect({ sourceSpeedMs: 170, waveSpeedMs: 340, sourceFreqHz: 400 });
      expect(doppler.machNumber).toBeCloseTo(0.5, 5);
      expect(doppler.approachingFreqHz).toBeCloseTo(800, 4);
      expect(doppler.recedingFreqHz).toBeCloseTo(400 * (340 / 510), 4);

      const supersonic = solveDopplerEffect({ sourceSpeedMs: 680, waveSpeedMs: 340, sourceFreqHz: 400 });
      expect(supersonic.isSupersonic).toBe(true);
      expect(supersonic.machConeHalfAngleDeg).toBeCloseTo(30, 3);

      const mainHtml = renderToStaticMarkup(
        React.createElement(PhysicsOpticsLabPlugin, { theme: "light", subject: "物理", mode: "interactive" }),
      );
      expect(mainHtml).toContain('data-testid="optics-tab-mirror"');
      expect(mainHtml).toContain('data-testid="optics-tab-dispersion"');
      expect(mainHtml).toContain('data-testid="optics-tab-wave"');

      for (const tab of ["mirror", "dispersion", "wave"] as const) {
        const html = renderToStaticMarkup(
          React.createElement(OpticsExtendedTabs, { activeTab: tab, isReadonly: false }),
        );
        expect(html).toContain(`data-testid="optics-${tab}-view"`);
      }
    });
  });
});
