import type { CircuitLabToolState, CircuitPresetId, CircuitSourceMode } from "../../types";

export interface CircuitPresetMeta {
  id: CircuitPresetId;
  labelZh: string;
  descriptionZh: string;
  hasBranchSwitch: boolean;
}

export const CIRCUIT_PRESET_META: readonly CircuitPresetMeta[] = [
  {
    id: "series",
    labelZh: "串联电路",
    descriptionZh: "验证串联电路电流处处相等、总电压等于各用电器分压之和",
    hasBranchSwitch: false,
  },
  {
    id: "parallel",
    labelZh: "并联电路",
    descriptionZh: "探究并联各支路电压相等、干路电流等于各支路电流之和",
    hasBranchSwitch: true,
  },
  {
    id: "ohms-law",
    labelZh: "欧姆定律探究",
    descriptionZh: "通过调节电源电压与滑动变阻器阻值，观测 I = U / R 实时变化",
    hasBranchSwitch: false,
  },
  {
    id: "mixed",
    labelZh: "混联电路",
    descriptionZh: "干路电阻 R₁ 与并联支路（R₂ // L₁）组合，演示局部开关通断对干路电流的影响",
    hasBranchSwitch: true,
  },
];

export interface CircuitComponentReading {
  id: string;
  kind: "resistor" | "bulb";
  label: string;
  resistanceOhm: number;
  currentA: number;
  voltageV: number;
  powerW: number;
  /** 灯泡亮度百分比（0–100），非灯泡为 0 */
  brightnessPct: number;
}

export interface CircuitSolveResult {
  sourceMode: CircuitSourceMode;
  frequencyHz: number;
  rmsVoltageV: number;
  peakVoltageV: number;
  rmsCurrentA: number;
  peakCurrentA: number;
  activePowerW: number;
  isOpenCircuit: boolean;
  isShortCircuit: boolean;
  shortCircuitReason: string | null;
  equivalentResistanceOhm: number | null;
  totalCurrentA: number;
  voltmeterV: number;
  voltmeterTargetLabel: string;
  readings: CircuitComponentReading[];
}

export interface CircuitInstantaneousSample {
  timeSec: number;
  voltageV: number;
  currentA: number;
  instantPowerW: number;
  phaseRad: number;
}

const SHORT_CIRCUIT_MIN_OHM = 0.05;
const SHORT_CIRCUIT_MAX_CURRENT_A = 20;

function calcBrightnessPct(powerW: number, ratedPowerW = 4): number {
  if (powerW <= 0.01) return 0;
  const ratio = powerW / Math.max(0.5, ratedPowerW);
  return Math.min(100, Math.max(8, Math.round(ratio * 100)));
}

function attachAcPowerMetrics(
  state: CircuitLabToolState,
  base: Omit<
    CircuitSolveResult,
    | "sourceMode"
    | "frequencyHz"
    | "rmsVoltageV"
    | "peakVoltageV"
    | "rmsCurrentA"
    | "peakCurrentA"
    | "activePowerW"
  >,
): CircuitSolveResult {
  const sourceMode: CircuitSourceMode = state.sourceMode === "ac" ? "ac" : "dc";
  const frequencyHz =
    typeof state.acFrequencyHz === "number" && Number.isFinite(state.acFrequencyHz)
      ? Math.min(200, Math.max(1, state.acFrequencyHz))
      : 50;
  const rmsVoltageV = state.voltageV;
  const peakVoltageV = sourceMode === "ac" ? rmsVoltageV * Math.SQRT2 : rmsVoltageV;
  const rmsCurrentA = base.isOpenCircuit ? 0 : base.totalCurrentA;
  const peakCurrentA =
    base.isOpenCircuit || base.isShortCircuit
      ? rmsCurrentA
      : sourceMode === "ac"
        ? rmsCurrentA * Math.SQRT2
        : rmsCurrentA;
  const activePowerW =
    base.isOpenCircuit || base.isShortCircuit ? 0 : rmsVoltageV * rmsCurrentA;

  return {
    sourceMode,
    frequencyHz,
    rmsVoltageV,
    peakVoltageV,
    rmsCurrentA,
    peakCurrentA,
    activePowerW,
    ...base,
  };
}

/**
 * 计算任意时刻 t（秒）电路的瞬时电压 u(t)、瞬时电流 i(t) 与瞬时功率 p(t)。
 * 纯阻性负载下电压与电流同相（Δφ = 0°）：
 * - DC：u(t) = U，i(t) = I，p(t) = U·I
 * - AC：u(t) = U_m·sin(2πft)，i(t) = I_m·sin(2πft)，p(t) = u(t)·i(t)
 */
export function sampleCircuitInstantaneous(
  state: CircuitLabToolState,
  result: CircuitSolveResult,
  timeSec: number,
): CircuitInstantaneousSample {
  const sourceMode: CircuitSourceMode = state.sourceMode === "ac" ? "ac" : "dc";
  if (sourceMode === "dc") {
    const u = result.rmsVoltageV;
    const i = result.isOpenCircuit || result.isShortCircuit ? 0 : result.rmsCurrentA;
    return {
      timeSec,
      voltageV: u,
      currentA: i,
      instantPowerW: u * i,
      phaseRad: 0,
    };
  }
  const omega = 2 * Math.PI * result.frequencyHz;
  const phaseRad = omega * timeSec;
  const s = Math.sin(phaseRad);
  const u = result.peakVoltageV * s;
  const i = result.isOpenCircuit || result.isShortCircuit ? 0 : result.peakCurrentA * s;
  return {
    timeSec,
    voltageV: u,
    currentA: i,
    instantPowerW: u * i,
    phaseRad,
  };
}

/**
 * 生成虚拟示波器时间窗口内的双通道（电压/电流）及瞬时功率采样点。
 */
export function generateCircuitWaveform(
  state: CircuitLabToolState,
  result: CircuitSolveResult,
  timeOffsetSec: number,
  timeWindowSec: number,
  samples = 160,
): CircuitInstantaneousSample[] {
  const count = Math.max(16, Math.min(400, Math.round(samples)));
  const out: CircuitInstantaneousSample[] = [];
  for (let idx = 0; idx < count; idx += 1) {
    const t = timeOffsetSec + (idx / (count - 1)) * timeWindowSec;
    out.push(sampleCircuitInstantaneous(state, result, t));
  }
  return out;
}

/**
 * 实时计算 K12 交直流电路拓扑的等效电阻、干路/支路有效电流、分压、灯泡亮度、有功功率与短路状态。
 */
export function solveCircuitState(state: CircuitLabToolState): CircuitSolveResult {
  const { presetId, voltageV, mainSwitchClosed, branchSwitchClosed, components } = state;

  if (!mainSwitchClosed) {
    return attachAcPowerMetrics(state, {
      isOpenCircuit: true,
      isShortCircuit: false,
      shortCircuitReason: null,
      equivalentResistanceOhm: null,
      totalCurrentA: 0,
      voltmeterV: 0,
      voltmeterTargetLabel: components[0]?.label ?? "用电器",
      readings: components.map((c) => ({
        id: c.id,
        kind: c.kind,
        label: c.label,
        resistanceOhm: c.resistanceOhm,
        currentA: 0,
        voltageV: 0,
        powerW: 0,
        brightnessPct: 0,
      })),
    });
  }

  if (presetId === "series" || presetId === "ohms-law") {
    const rTotal = components.reduce((sum, c) => sum + Math.max(0, c.resistanceOhm), 0);
    if (rTotal < SHORT_CIRCUIT_MIN_OHM) {
      return attachAcPowerMetrics(state, {
        isOpenCircuit: false,
        isShortCircuit: true,
        shortCircuitReason: "串联回路总电阻接近 0 Ω，电源发生短路！请增大电阻阻值或立即断开开关。",
        equivalentResistanceOhm: rTotal,
        totalCurrentA: 99.9,
        voltmeterV: 0,
        voltmeterTargetLabel: components[0]?.label ?? "R₁",
        readings: components.map((c) => ({
          id: c.id,
          kind: c.kind,
          label: c.label,
          resistanceOhm: c.resistanceOhm,
          currentA: 99.9,
          voltageV: 0,
          powerW: 0,
          brightnessPct: 0,
        })),
      });
    }

    const totalCurrentA = voltageV / rTotal;
    const isShort = totalCurrentA > SHORT_CIRCUIT_MAX_CURRENT_A;
    const readings: CircuitComponentReading[] = components.map((c) => {
      const v = totalCurrentA * c.resistanceOhm;
      const p = v * totalCurrentA;
      return {
        id: c.id,
        kind: c.kind,
        label: c.label,
        resistanceOhm: c.resistanceOhm,
        currentA: totalCurrentA,
        voltageV: v,
        powerW: p,
        brightnessPct: c.kind === "bulb" ? calcBrightnessPct(p, c.ratedPowerW) : 0,
      };
    });

    return attachAcPowerMetrics(state, {
      isOpenCircuit: false,
      isShortCircuit: isShort,
      shortCircuitReason: isShort
        ? `干路电流达到 ${totalCurrentA.toFixed(2)} A，超过安全阈值（20 A），存在过流短路风险！`
        : null,
      equivalentResistanceOhm: rTotal,
      totalCurrentA,
      voltmeterV: readings[0]?.voltageV ?? 0,
      voltmeterTargetLabel: readings[0]?.label ?? "R₁",
      readings,
    });
  }

  if (presetId === "parallel") {
    const c1 = components[0];
    const c2 = components[1];
    const r1 = Math.max(0, c1?.resistanceOhm ?? 10);
    const r2 = Math.max(0, c2?.resistanceOhm ?? 10);

    const b1Short = r1 < SHORT_CIRCUIT_MIN_OHM;
    const b2Short = branchSwitchClosed && r2 < SHORT_CIRCUIT_MIN_OHM;
    if (b1Short || b2Short) {
      return attachAcPowerMetrics(state, {
        isOpenCircuit: false,
        isShortCircuit: true,
        shortCircuitReason: b1Short
          ? "支路 1 阻值接近 0 Ω，导致电源直接短路！请立即断开总开关并调大阻值。"
          : "支路 2 闭合且阻值接近 0 Ω，导致电源直接短路！请断开支路开关或调大阻值。",
        equivalentResistanceOhm: 0,
        totalCurrentA: 99.9,
        voltmeterV: 0,
        voltmeterTargetLabel: "并联支路两端",
        readings: components.map((c) => ({
          id: c.id,
          kind: c.kind,
          label: c.label,
          resistanceOhm: c.resistanceOhm,
          currentA: 99.9,
          voltageV: 0,
          powerW: 0,
          brightnessPct: 0,
        })),
      });
    }

    const i1 = voltageV / r1;
    const i2 = branchSwitchClosed ? voltageV / r2 : 0;
    const totalCurrentA = i1 + i2;
    const rEq = totalCurrentA > 1e-6 ? voltageV / totalCurrentA : null;
    const isShort = totalCurrentA > SHORT_CIRCUIT_MAX_CURRENT_A;

    const readings: CircuitComponentReading[] = [];
    if (c1) {
      const p1 = voltageV * i1;
      readings.push({
        id: c1.id,
        kind: c1.kind,
        label: c1.label,
        resistanceOhm: c1.resistanceOhm,
        currentA: i1,
        voltageV,
        powerW: p1,
        brightnessPct: c1.kind === "bulb" ? calcBrightnessPct(p1, c1.ratedPowerW) : 0,
      });
    }
    if (c2) {
      const v2 = branchSwitchClosed ? voltageV : 0;
      const p2 = v2 * i2;
      readings.push({
        id: c2.id,
        kind: c2.kind,
        label: c2.label,
        resistanceOhm: c2.resistanceOhm,
        currentA: i2,
        voltageV: v2,
        powerW: p2,
        brightnessPct: c2.kind === "bulb" ? calcBrightnessPct(p2, c2.ratedPowerW) : 0,
      });
    }

    return attachAcPowerMetrics(state, {
      isOpenCircuit: false,
      isShortCircuit: isShort,
      shortCircuitReason: isShort
        ? `干路总电流达到 ${totalCurrentA.toFixed(2)} A，超过 20 A 安全上限，请降低电压或增大支路电阻！`
        : null,
      equivalentResistanceOhm: rEq,
      totalCurrentA,
      voltmeterV: voltageV,
      voltmeterTargetLabel: "并联支路两端",
      readings,
    });
  }

  // mixed: 干路 R1 串联 (R2 // L1，branchSwitch 控制 L1)
  const c1 = components[0];
  const c2 = components[1];
  const c3 = components[2];
  const r1 = Math.max(0, c1?.resistanceOhm ?? 6);
  const r2 = Math.max(0, c2?.resistanceOhm ?? 12);
  const r3 = Math.max(0, c3?.resistanceOhm ?? 12);

  let rParallel: number;
  if (!branchSwitchClosed) {
    rParallel = r2;
  } else if (r2 < SHORT_CIRCUIT_MIN_OHM || r3 < SHORT_CIRCUIT_MIN_OHM) {
    rParallel = 0;
  } else {
    rParallel = (r2 * r3) / (r2 + r3);
  }

  const rTotal = r1 + rParallel;
  if (rTotal < SHORT_CIRCUIT_MIN_OHM) {
    return attachAcPowerMetrics(state, {
      isOpenCircuit: false,
      isShortCircuit: true,
      shortCircuitReason: "混联干路与并联段总电阻接近 0 Ω，触发电源短路告警！",
      equivalentResistanceOhm: rTotal,
      totalCurrentA: 99.9,
      voltmeterV: 0,
      voltmeterTargetLabel: "并联段两端",
      readings: components.map((c) => ({
        id: c.id,
        kind: c.kind,
        label: c.label,
        resistanceOhm: c.resistanceOhm,
        currentA: 99.9,
        voltageV: 0,
        powerW: 0,
        brightnessPct: 0,
      })),
    });
  }

  const totalCurrentA = voltageV / rTotal;
  const v1 = totalCurrentA * r1;
  const vParallel = voltageV - v1;
  const i2 = r2 >= SHORT_CIRCUIT_MIN_OHM ? vParallel / r2 : totalCurrentA;
  const i3 = branchSwitchClosed ? (r3 >= SHORT_CIRCUIT_MIN_OHM ? vParallel / r3 : totalCurrentA) : 0;
  const isShort = totalCurrentA > SHORT_CIRCUIT_MAX_CURRENT_A;

  const readings: CircuitComponentReading[] = [];
  if (c1) {
    const p1 = v1 * totalCurrentA;
    readings.push({
      id: c1.id,
      kind: c1.kind,
      label: c1.label,
      resistanceOhm: c1.resistanceOhm,
      currentA: totalCurrentA,
      voltageV: v1,
      powerW: p1,
      brightnessPct: 0,
    });
  }
  if (c2) {
    const p2 = vParallel * i2;
    readings.push({
      id: c2.id,
      kind: c2.kind,
      label: c2.label,
      resistanceOhm: c2.resistanceOhm,
      currentA: i2,
      voltageV: vParallel,
      powerW: p2,
      brightnessPct: 0,
    });
  }
  if (c3) {
    const v3 = branchSwitchClosed ? vParallel : 0;
    const p3 = v3 * i3;
    readings.push({
      id: c3.id,
      kind: c3.kind,
      label: c3.label,
      resistanceOhm: c3.resistanceOhm,
      currentA: i3,
      voltageV: v3,
      powerW: p3,
      brightnessPct: calcBrightnessPct(p3, c3.ratedPowerW),
    });
  }

  return attachAcPowerMetrics(state, {
    isOpenCircuit: false,
    isShortCircuit: isShort,
    shortCircuitReason: isShort
      ? `干路总电流达 ${totalCurrentA.toFixed(2)} A，存在过流短路危险！`
      : null,
    equivalentResistanceOhm: rTotal,
    totalCurrentA,
    voltmeterV: vParallel,
    voltmeterTargetLabel: "并联段两端",
    readings,
  });
}
