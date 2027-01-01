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

/* ==========================================================================
 * 完整 PhET 扩展引擎：RLC 交流串联 / RC 充放电 / 二极管整流 / 自由元件组合
 * ========================================================================== */

export type ExtendedCircuitMode =
  | "classic"
  | "rlc-series"
  | "rc-transient"
  | "diode-rectifier"
  | "free-builder";

export type CurrentFlowVisualMode = "electron" | "conventional" | "hidden";
export type CircuitDiagramStyle = "schematic" | "realistic";

export type ExtendedComponentKind =
  | "resistor"
  | "rheostat"
  | "bulb"
  | "switch"
  | "capacitor"
  | "inductor"
  | "diode"
  | "fuse";

export interface ExtendedCircuitComponent {
  id: string;
  kind: ExtendedComponentKind;
  label: string;
  /** 定值电阻 / 灯泡阻值 / 滑动变阻器最大阻值（Ω） */
  resistanceOhm: number;
  /** 滑动变阻器滑片位置比例（0–1），实际接入阻值 = resistanceOhm * wiperRatio */
  wiperRatio?: number;
  /** 灯泡额定功率（W） */
  ratedPowerW?: number;
  /** 开关是否闭合 */
  closed?: boolean;
  /** 电容值（μF） */
  capacitanceUf?: number;
  /** 电感值（mH） */
  inductanceMh?: number;
  /** 二极管方向：forward 正向导通 / reverse 反向截止 */
  diodeDirection?: "forward" | "reverse";
  /** 保险丝额定熔断电流（A） */
  ratedCurrentA?: number;
  /** 保险丝是否已熔断 */
  blown?: boolean;
}

export interface ExtendedCircuitNode {
  id: string;
  label: string;
  /** 节点相对电源负极的参考电势（V，有效值或直流值） */
  potentialV: number;
}

export interface ExtendedComponentReading {
  id: string;
  kind: ExtendedComponentKind;
  label: string;
  impedanceOhm: number;
  currentA: number;
  voltageV: number;
  powerW: number;
  brightnessPct: number;
  statusText: string;
}

export interface RlcSolveResult {
  sourceMode: CircuitSourceMode;
  frequencyHz: number;
  resistanceOhm: number;
  inductanceMh: number;
  capacitanceUf: number;
  /** 感抗 X_L = 2πfL (Ω) */
  inductiveReactanceOhm: number;
  /** 容抗 X_C = 1/(2πfC) (Ω)，直流模式下为 Infinity */
  capacitiveReactanceOhm: number;
  /** 净电抗 X = X_L - X_C (Ω) */
  netReactanceOhm: number;
  /** 总阻抗 Z = √(R² + (X_L - X_C)²) (Ω) */
  impedanceOhm: number;
  /** 相位角 Δφ = arctan((X_L - X_C) / R)（弧度） */
  phaseAngleRad: number;
  /** 相位角（角度制，正值表示电压超前电流，负值表示电压滞后电流） */
  phaseAngleDeg: number;
  /** 功率因数 cosφ = R / Z */
  powerFactor: number;
  /** 谐振频率 f_0 = 1 / (2π√(LC)) (Hz) */
  resonanceFreqHz: number | null;
  /** 是否处于谐振附近（|f - f_0| / f_0 < 3%） */
  isNearResonance: boolean;
  rmsVoltageV: number;
  peakVoltageV: number;
  rmsCurrentA: number;
  peakCurrentA: number;
  activePowerW: number;
  apparentPowerVA: number;
  reactivePowerVar: number;
  voltageR: number;
  voltageL: number;
  voltageC: number;
  isOpenCircuit: boolean;
  isShortCircuit: boolean;
  fuseBlown: boolean;
  circuitNatureZh: "纯阻性 / 谐振" | "感性（电压超前电流）" | "容性（电流超前电压）" | "直流阻断（电容开路）" | "断路 / 熔断";
}

export interface RlcSeriesParams {
  sourceMode: CircuitSourceMode;
  voltageV: number;
  frequencyHz: number;
  resistanceOhm: number;
  inductanceMh: number;
  capacitanceUf: number;
  switchClosed: boolean;
  fuseRatedCurrentA: number;
  fuseBlown: boolean;
}

export function solveRlcSeriesCircuit(params: RlcSeriesParams): RlcSolveResult {
  const sourceMode: CircuitSourceMode = params.sourceMode === "ac" ? "ac" : "dc";
  const f = Math.max(1, Math.min(500, params.frequencyHz));
  const R = Math.max(0, params.resistanceOhm);
  const L = Math.max(0, params.inductanceMh) * 1e-3;
  const C = Math.max(0, params.capacitanceUf) * 1e-6;
  const U = Math.max(0, params.voltageV);
  const peakVoltageV = sourceMode === "ac" ? U * Math.SQRT2 : U;

  const resonanceFreqHz =
    L > 0 && C > 0 ? 1 / (2 * Math.PI * Math.sqrt(L * C)) : null;

  if (!params.switchClosed || params.fuseBlown) {
    const xL = sourceMode === "ac" ? 2 * Math.PI * f * L : 0;
    const xC = sourceMode === "ac" && C > 0 ? 1 / (2 * Math.PI * f * C) : C > 0 ? Number.POSITIVE_INFINITY : 0;
    const netX = Number.isFinite(xC) ? xL - xC : Number.NEGATIVE_INFINITY;
    const Z = Number.isFinite(netX) ? Math.hypot(R, netX) : Number.POSITIVE_INFINITY;
    return {
      sourceMode,
      frequencyHz: f,
      resistanceOhm: R,
      inductanceMh: params.inductanceMh,
      capacitanceUf: params.capacitanceUf,
      inductiveReactanceOhm: xL,
      capacitiveReactanceOhm: xC,
      netReactanceOhm: netX,
      impedanceOhm: Z,
      phaseAngleRad: 0,
      phaseAngleDeg: 0,
      powerFactor: 1,
      resonanceFreqHz,
      isNearResonance: false,
      rmsVoltageV: U,
      peakVoltageV,
      rmsCurrentA: 0,
      peakCurrentA: 0,
      activePowerW: 0,
      apparentPowerVA: 0,
      reactivePowerVar: 0,
      voltageR: 0,
      voltageL: 0,
      voltageC: 0,
      isOpenCircuit: true,
      isShortCircuit: false,
      fuseBlown: params.fuseBlown,
      circuitNatureZh: "断路 / 熔断",
    };
  }

  // 直流稳态下：串联电容相当于开路，电感相当于短路
  if (sourceMode === "dc" && C > 0) {
    return {
      sourceMode,
      frequencyHz: f,
      resistanceOhm: R,
      inductanceMh: params.inductanceMh,
      capacitanceUf: params.capacitanceUf,
      inductiveReactanceOhm: 0,
      capacitiveReactanceOhm: Number.POSITIVE_INFINITY,
      netReactanceOhm: Number.NEGATIVE_INFINITY,
      impedanceOhm: Number.POSITIVE_INFINITY,
      phaseAngleRad: -Math.PI / 2,
      phaseAngleDeg: -90,
      powerFactor: 0,
      resonanceFreqHz,
      isNearResonance: false,
      rmsVoltageV: U,
      peakVoltageV: U,
      rmsCurrentA: 0,
      peakCurrentA: 0,
      activePowerW: 0,
      apparentPowerVA: 0,
      reactivePowerVar: 0,
      voltageR: 0,
      voltageL: 0,
      voltageC: U,
      isOpenCircuit: true,
      isShortCircuit: false,
      fuseBlown: false,
      circuitNatureZh: "直流阻断（电容开路）",
    };
  }

  const omega = 2 * Math.PI * f;
  const xL = sourceMode === "ac" ? omega * L : 0;
  const xC = sourceMode === "ac" && C > 0 ? 1 / (omega * C) : 0;
  const netX = xL - xC;
  const Z = Math.hypot(R, netX);

  if (Z < SHORT_CIRCUIT_MIN_OHM) {
    return {
      sourceMode,
      frequencyHz: f,
      resistanceOhm: R,
      inductanceMh: params.inductanceMh,
      capacitanceUf: params.capacitanceUf,
      inductiveReactanceOhm: xL,
      capacitiveReactanceOhm: xC,
      netReactanceOhm: netX,
      impedanceOhm: Z,
      phaseAngleRad: 0,
      phaseAngleDeg: 0,
      powerFactor: 1,
      resonanceFreqHz,
      isNearResonance: true,
      rmsVoltageV: U,
      peakVoltageV,
      rmsCurrentA: 99.9,
      peakCurrentA: 99.9,
      activePowerW: 0,
      apparentPowerVA: 0,
      reactivePowerVar: 0,
      voltageR: 0,
      voltageL: 0,
      voltageC: 0,
      isOpenCircuit: false,
      isShortCircuit: true,
      fuseBlown: true,
      circuitNatureZh: "纯阻性 / 谐振",
    };
  }

  const rawI = U / Z;
  const fuseBlown = params.fuseRatedCurrentA > 0 && rawI > params.fuseRatedCurrentA;
  const isShortCircuit = !fuseBlown && rawI > SHORT_CIRCUIT_MAX_CURRENT_A;
  const rmsCurrentA = fuseBlown ? 0 : rawI;
  const peakCurrentA = sourceMode === "ac" ? rmsCurrentA * Math.SQRT2 : rmsCurrentA;
  const phaseAngleRad = Math.atan2(netX, R);
  const phaseAngleDeg = (phaseAngleRad * 180) / Math.PI;
  const powerFactor = R / Z;
  const apparentPowerVA = U * rmsCurrentA;
  const activePowerW = apparentPowerVA * powerFactor;
  const reactivePowerVar = apparentPowerVA * Math.sin(phaseAngleRad);
  const isNearResonance =
    sourceMode === "ac" &&
    resonanceFreqHz !== null &&
    Math.abs(f - resonanceFreqHz) / resonanceFreqHz < 0.03;

  let circuitNatureZh: RlcSolveResult["circuitNatureZh"] = "纯阻性 / 谐振";
  if (fuseBlown) {
    circuitNatureZh = "断路 / 熔断";
  } else if (Math.abs(phaseAngleDeg) <= 1.5) {
    circuitNatureZh = "纯阻性 / 谐振";
  } else if (phaseAngleDeg > 0) {
    circuitNatureZh = "感性（电压超前电流）";
  } else {
    circuitNatureZh = "容性（电流超前电压）";
  }

  return {
    sourceMode,
    frequencyHz: f,
    resistanceOhm: R,
    inductanceMh: params.inductanceMh,
    capacitanceUf: params.capacitanceUf,
    inductiveReactanceOhm: xL,
    capacitiveReactanceOhm: xC,
    netReactanceOhm: netX,
    impedanceOhm: Z,
    phaseAngleRad,
    phaseAngleDeg,
    powerFactor,
    resonanceFreqHz,
    isNearResonance,
    rmsVoltageV: U,
    peakVoltageV,
    rmsCurrentA,
    peakCurrentA,
    activePowerW,
    apparentPowerVA,
    reactivePowerVar,
    voltageR: rmsCurrentA * R,
    voltageL: rmsCurrentA * xL,
    voltageC: rmsCurrentA * xC,
    isOpenCircuit: fuseBlown,
    isShortCircuit,
    fuseBlown,
    circuitNatureZh,
  };
}

export interface RcTransientParams {
  voltageV: number;
  resistanceOhm: number;
  capacitanceUf: number;
  phase: "charge" | "discharge";
  timeSec: number;
}

export interface RcTransientResult {
  tauSec: number;
  capacitorVoltageV: number;
  resistorVoltageV: number;
  currentA: number;
  storedEnergyMj: number;
  chargeProgressPct: number;
}

export function solveRcTransient(params: RcTransientParams): RcTransientResult {
  const U = Math.max(0, params.voltageV);
  const R = Math.max(1, params.resistanceOhm);
  const C = Math.max(1, params.capacitanceUf) * 1e-6;
  const tauSec = R * C;
  const t = Math.max(0, params.timeSec);
  const decay = Math.exp(-t / Math.max(1e-6, tauSec));

  const capacitorVoltageV = params.phase === "charge" ? U * (1 - decay) : U * decay;
  const resistorVoltageV = params.phase === "charge" ? U * decay : -U * decay;
  const currentA = resistorVoltageV / R;
  const storedEnergyMj = 0.5 * C * capacitorVoltageV * capacitorVoltageV * 1000;
  const chargeProgressPct = U > 1e-6 ? Math.min(100, Math.max(0, (capacitorVoltageV / U) * 100)) : 0;

  return {
    tauSec,
    capacitorVoltageV,
    resistorVoltageV,
    currentA,
    storedEnergyMj,
    chargeProgressPct,
  };
}

export interface DiodeRectifierParams {
  sourceMode: CircuitSourceMode;
  voltageV: number;
  frequencyHz: number;
  loadResistanceOhm: number;
  diodeDirection: "forward" | "reverse";
  forwardDropV?: number;
  switchClosed: boolean;
  fuseRatedCurrentA: number;
  fuseBlown: boolean;
}

export interface DiodeRectifierResult {
  conducting: boolean;
  statusZh: string;
  avgOutputVoltageV: number;
  avgCurrentA: number;
  peakCurrentA: number;
  rmsCurrentA: number;
  activePowerW: number;
  fuseBlown: boolean;
}

export function solveDiodeRectifier(params: DiodeRectifierParams): DiodeRectifierResult {
  const U = Math.max(0, params.voltageV);
  const R = Math.max(0.5, params.loadResistanceOhm);
  const vf = params.forwardDropV ?? 0.7;

  if (!params.switchClosed || params.fuseBlown) {
    return {
      conducting: false,
      statusZh: params.fuseBlown ? "保险丝已熔断" : "开关已断开",
      avgOutputVoltageV: 0,
      avgCurrentA: 0,
      peakCurrentA: 0,
      rmsCurrentA: 0,
      activePowerW: 0,
      fuseBlown: params.fuseBlown,
    };
  }

  if (params.sourceMode === "dc") {
    if (params.diodeDirection === "reverse") {
      return {
        conducting: false,
        statusZh: "反向偏置 · 二极管截止（I = 0）",
        avgOutputVoltageV: 0,
        avgCurrentA: 0,
        peakCurrentA: 0,
        rmsCurrentA: 0,
        activePowerW: 0,
        fuseBlown: false,
      };
    }
    if (U <= vf) {
      return {
        conducting: false,
        statusZh: `正向电压未达导通阈值（${vf.toFixed(1)} V）`,
        avgOutputVoltageV: 0,
        avgCurrentA: 0,
        peakCurrentA: 0,
        rmsCurrentA: 0,
        activePowerW: 0,
        fuseBlown: false,
      };
    }
    const vOut = U - vf;
    const iDc = vOut / R;
    const blown = params.fuseRatedCurrentA > 0 && iDc > params.fuseRatedCurrentA;
    if (blown) {
      return {
        conducting: false,
        statusZh: "过流熔断（保险丝已保护性断开）",
        avgOutputVoltageV: 0,
        avgCurrentA: 0,
        peakCurrentA: 0,
        rmsCurrentA: 0,
        activePowerW: 0,
        fuseBlown: true,
      };
    }
    return {
      conducting: true,
      statusZh: "正向偏置 · 导通（压降 0.7 V）",
      avgOutputVoltageV: vOut,
      avgCurrentA: iDc,
      peakCurrentA: iDc,
      rmsCurrentA: iDc,
      activePowerW: vOut * iDc,
      fuseBlown: false,
    };
  }

  // AC 半波整流：导通半周期有效电流约 I_m / 2，平均电流约 I_m / π
  const uPeak = U * Math.SQRT2;
  const vPeakOut = Math.max(0, uPeak - vf);
  const peakCurrentA = vPeakOut / R;
  const rmsCurrentA = peakCurrentA / 2;
  const avgCurrentA = peakCurrentA / Math.PI;
  const avgOutputVoltageV = vPeakOut / Math.PI;
  const blown = params.fuseRatedCurrentA > 0 && rmsCurrentA > params.fuseRatedCurrentA;
  if (blown) {
    return {
      conducting: false,
      statusZh: "过流熔断（保险丝已保护性断开）",
      avgOutputVoltageV: 0,
      avgCurrentA: 0,
      peakCurrentA: 0,
      rmsCurrentA: 0,
      activePowerW: 0,
      fuseBlown: true,
    };
  }
  return {
    conducting: peakCurrentA > 1e-4,
    statusZh:
      params.diodeDirection === "forward"
        ? "交流半波整流 · 正半周导通 / 负半周截止"
        : "交流半波整流 · 负半周导通 / 正半周截止",
    avgOutputVoltageV,
    avgCurrentA,
    peakCurrentA,
    rmsCurrentA,
    activePowerW: rmsCurrentA * rmsCurrentA * R,
    fuseBlown: false,
  };
}

export interface FreeBuilderParams {
  sourceMode: CircuitSourceMode;
  voltageV: number;
  frequencyHz: number;
  mainSwitchClosed: boolean;
  components: ExtendedCircuitComponent[];
}

export interface FreeBuilderSolveResult {
  isOpenCircuit: boolean;
  isShortCircuit: boolean;
  fuseBlownIds: string[];
  diodeBlocked: boolean;
  reasonZh: string | null;
  totalResistanceOhm: number;
  inductiveReactanceOhm: number;
  capacitiveReactanceOhm: number;
  impedanceOhm: number;
  phaseAngleRad: number;
  phaseAngleDeg: number;
  powerFactor: number;
  resonanceFreqHz: number | null;
  rmsCurrentA: number;
  peakCurrentA: number;
  activePowerW: number;
  nodes: ExtendedCircuitNode[];
  readings: ExtendedComponentReading[];
}

export function getEffectiveResistance(comp: ExtendedCircuitComponent): number {
  if (comp.kind === "rheostat") {
    const ratio = Math.min(1, Math.max(0, comp.wiperRatio ?? 0.5));
    return comp.resistanceOhm * ratio;
  }
  if (comp.kind === "resistor" || comp.kind === "bulb") {
    return Math.max(0, comp.resistanceOhm);
  }
  return 0;
}

export function solveFreeBuilderCircuit(params: FreeBuilderParams): FreeBuilderSolveResult {
  const sourceMode: CircuitSourceMode = params.sourceMode === "ac" ? "ac" : "dc";
  const U = Math.max(0, params.voltageV);
  const f = Math.max(1, Math.min(500, params.frequencyHz));
  const omega = 2 * Math.PI * f;

  let hasOpenSwitch = !params.mainSwitchClosed;
  let hasReverseDiode = false;
  let hasForwardDiode = false;
  const alreadyBlownIds: string[] = [];

  let totalR = 0;
  let totalL = 0;
  let invC = 0;
  let hasCapacitor = false;

  for (const c of params.components) {
    if (c.kind === "switch" && c.closed === false) hasOpenSwitch = true;
    if (c.kind === "fuse" && c.blown) alreadyBlownIds.push(c.id);
    if (c.kind === "diode") {
      if (c.diodeDirection === "reverse") hasReverseDiode = true;
      else hasForwardDiode = true;
    }
    if (c.kind === "resistor" || c.kind === "rheostat" || c.kind === "bulb") {
      totalR += getEffectiveResistance(c);
    }
    if (c.kind === "inductor") {
      totalL += Math.max(0, c.inductanceMh ?? 50) * 1e-3;
    }
    if (c.kind === "capacitor") {
      const capF = Math.max(1, c.capacitanceUf ?? 100) * 1e-6;
      invC += 1 / capF;
      hasCapacitor = true;
    }
  }

  const eqC = hasCapacitor && invC > 0 ? 1 / invC : 0;
  const xL = sourceMode === "ac" ? omega * totalL : 0;
  const xC = sourceMode === "ac" && eqC > 0 ? 1 / (omega * eqC) : eqC > 0 ? Number.POSITIVE_INFINITY : 0;
  const resonanceFreqHz = totalL > 0 && eqC > 0 ? 1 / (2 * Math.PI * Math.sqrt(totalL * eqC)) : null;

  const diodeBlocked = sourceMode === "dc" && hasReverseDiode;
  const dcCapBlocked = sourceMode === "dc" && hasCapacitor;

  const makeBlockedResult = (reasonZh: string, fuseBlownIds: string[]): FreeBuilderSolveResult => {
    const nodes: ExtendedCircuitNode[] = [{ id: "N0", label: "电源正极 N₀", potentialV: U }];
    params.components.forEach((c, idx) => {
      nodes.push({
        id: `N${idx + 1}`,
        label: `${c.label} 后 N${idx + 1}`,
        potentialV: 0,
      });
    });
    return {
      isOpenCircuit: true,
      isShortCircuit: false,
      fuseBlownIds,
      diodeBlocked,
      reasonZh,
      totalResistanceOhm: totalR,
      inductiveReactanceOhm: xL,
      capacitiveReactanceOhm: xC,
      impedanceOhm: Number.POSITIVE_INFINITY,
      phaseAngleRad: 0,
      phaseAngleDeg: 0,
      powerFactor: 0,
      resonanceFreqHz,
      rmsCurrentA: 0,
      peakCurrentA: 0,
      activePowerW: 0,
      nodes,
      readings: params.components.map((c) => ({
        id: c.id,
        kind: c.kind,
        label: c.label,
        impedanceOhm: getEffectiveResistance(c),
        currentA: 0,
        voltageV: 0,
        powerW: 0,
        brightnessPct: 0,
        statusText:
          c.kind === "fuse" && fuseBlownIds.includes(c.id)
            ? "已熔断"
            : c.kind === "switch" && c.closed === false
              ? "断开"
              : c.kind === "diode" && c.diodeDirection === "reverse"
                ? "反向截止"
                : "无电流",
      })),
    };
  };

  if (alreadyBlownIds.length > 0) {
    return makeBlockedResult("保险丝已熔断，电路已自动保护断开。请点击「更换保险丝」复位。", alreadyBlownIds);
  }
  if (hasOpenSwitch) {
    return makeBlockedResult("开关处于断开状态，电路无电流。", []);
  }
  if (diodeBlocked) {
    return makeBlockedResult("直流回路中二极管反向偏置，回路截止无电流。", []);
  }
  if (dcCapBlocked) {
    return makeBlockedResult("直流稳态下电容器隔直，回路稳态电流为 0 A（切换交流 AC 可导通）。", []);
  }

  const netX = xL - xC;
  const Z = Math.hypot(totalR, netX);
  const diodeDrop = sourceMode === "dc" && hasForwardDiode ? 0.7 : 0;
  const effectiveU = Math.max(0, U - diodeDrop);

  if (Z < SHORT_CIRCUIT_MIN_OHM) {
    const blownNow = params.components
      .filter((c) => c.kind === "fuse")
      .map((c) => c.id);
    if (blownNow.length > 0) {
      return makeBlockedResult("回路总阻抗接近 0 Ω，触发保险丝瞬时熔断保护！", blownNow);
    }
    const nodes: ExtendedCircuitNode[] = [{ id: "N0", label: "电源正极 N₀", potentialV: U }];
    params.components.forEach((c, idx) => {
      nodes.push({ id: `N${idx + 1}`, label: `${c.label} 后 N${idx + 1}`, potentialV: 0 });
    });
    return {
      isOpenCircuit: false,
      isShortCircuit: true,
      fuseBlownIds: [],
      diodeBlocked: false,
      reasonZh: "串联回路总阻抗接近 0 Ω，发生短路告警！",
      totalResistanceOhm: totalR,
      inductiveReactanceOhm: xL,
      capacitiveReactanceOhm: xC,
      impedanceOhm: Z,
      phaseAngleRad: 0,
      phaseAngleDeg: 0,
      powerFactor: 1,
      resonanceFreqHz,
      rmsCurrentA: 99.9,
      peakCurrentA: 99.9,
      activePowerW: 0,
      nodes,
      readings: params.components.map((c) => ({
        id: c.id,
        kind: c.kind,
        label: c.label,
        impedanceOhm: getEffectiveResistance(c),
        currentA: 99.9,
        voltageV: 0,
        powerW: 0,
        brightnessPct: 0,
        statusText: "过载短路",
      })),
    };
  }

  // AC 含二极管时按半波整流有效值系数 0.5 折算
  const diodeAcFactor = sourceMode === "ac" && (hasForwardDiode || hasReverseDiode) ? 0.5 : 1;
  const rawI = (effectiveU / Z) * diodeAcFactor;

  const newlyBlown = params.components
    .filter((c) => c.kind === "fuse" && (c.ratedCurrentA ?? 3) > 0 && rawI > (c.ratedCurrentA ?? 3))
    .map((c) => c.id);

  if (newlyBlown.length > 0) {
    return makeBlockedResult(
      `回路电流达 ${rawI.toFixed(2)} A，超过保险丝额定电流，保险丝已自动熔断！`,
      newlyBlown,
    );
  }

  const isShort = rawI > SHORT_CIRCUIT_MAX_CURRENT_A;
  const phaseAngleRad = sourceMode === "ac" ? Math.atan2(netX, totalR) : 0;
  const phaseAngleDeg = (phaseAngleRad * 180) / Math.PI;
  const powerFactor = Z > 1e-6 ? totalR / Z : 1;
  const peakCurrentA = sourceMode === "ac" ? rawI * Math.SQRT2 : rawI;
  const activePowerW = rawI * rawI * totalR;

  let runningV = U;
  const nodes: ExtendedCircuitNode[] = [{ id: "N0", label: "电源正极 N₀", potentialV: runningV }];
  const readings: ExtendedComponentReading[] = params.components.map((c, idx) => {
    let compZ = 0;
    let vDrop = 0;
    let powerW = 0;
    let brightnessPct = 0;
    let statusText = "正常工作";

    if (c.kind === "resistor" || c.kind === "rheostat" || c.kind === "bulb") {
      compZ = getEffectiveResistance(c);
      vDrop = rawI * compZ;
      powerW = vDrop * rawI;
      if (c.kind === "bulb") {
        brightnessPct = calcBrightnessPct(powerW, c.ratedPowerW ?? 4);
        statusText = `亮度 ${brightnessPct}%`;
      } else if (c.kind === "rheostat") {
        statusText = `滑片 ${Math.round((c.wiperRatio ?? 0.5) * 100)}%`;
      }
    } else if (c.kind === "inductor") {
      compZ = sourceMode === "ac" ? omega * (Math.max(0, c.inductanceMh ?? 50) * 1e-3) : 0;
      vDrop = rawI * compZ;
      statusText = sourceMode === "ac" ? `X_L = ${compZ.toFixed(1)} Ω` : "直流导通";
    } else if (c.kind === "capacitor") {
      const capF = Math.max(1, c.capacitanceUf ?? 100) * 1e-6;
      compZ = sourceMode === "ac" ? 1 / (omega * capF) : Number.POSITIVE_INFINITY;
      vDrop = Number.isFinite(compZ) ? rawI * compZ : 0;
      statusText = `X_C = ${compZ.toFixed(1)} Ω`;
    } else if (c.kind === "diode") {
      vDrop = sourceMode === "dc" ? 0.7 : 0.7;
      statusText = sourceMode === "ac" ? "半波整流" : "正向导通";
    } else if (c.kind === "fuse") {
      statusText = `完好 (额定 ${c.ratedCurrentA ?? 3} A)`;
    } else if (c.kind === "switch") {
      statusText = "闭合";
    }

    runningV = Math.max(0, runningV - vDrop);
    nodes.push({
      id: `N${idx + 1}`,
      label: `${c.label} 后 N${idx + 1}`,
      potentialV: idx === params.components.length - 1 ? 0 : runningV,
    });

    return {
      id: c.id,
      kind: c.kind,
      label: c.label,
      impedanceOhm: compZ,
      currentA: rawI,
      voltageV: vDrop,
      powerW,
      brightnessPct,
      statusText,
    };
  });

  return {
    isOpenCircuit: false,
    isShortCircuit: isShort,
    fuseBlownIds: [],
    diodeBlocked: false,
    reasonZh: isShort ? `回路电流 ${rawI.toFixed(2)} A 超过安全上限！` : null,
    totalResistanceOhm: totalR,
    inductiveReactanceOhm: xL,
    capacitiveReactanceOhm: xC,
    impedanceOhm: Z,
    phaseAngleRad,
    phaseAngleDeg,
    powerFactor,
    resonanceFreqHz,
    rmsCurrentA: rawI,
    peakCurrentA,
    activePowerW,
    nodes,
    readings,
  };
}

export interface ExtendedWaveformConfig {
  mode: "rlc-series" | "rc-transient" | "diode-rectifier" | "free-builder";
  sourceMode: CircuitSourceMode;
  frequencyHz: number;
  peakVoltageV: number;
  peakCurrentA: number;
  phaseAngleRad: number;
  diodeDirection?: "forward" | "reverse";
  rcParams?: RcTransientParams;
  isBlocked?: boolean;
}

/**
 * 生成带相位差（RLC）、指数暂态（RC）或半波整流（二极管）的双通道示波器采样点。
 */
export function generateExtendedWaveform(
  config: ExtendedWaveformConfig,
  timeOffsetSec: number,
  timeWindowSec: number,
  samples = 160,
): CircuitInstantaneousSample[] {
  const count = Math.max(16, Math.min(400, Math.round(samples)));
  const out: CircuitInstantaneousSample[] = [];

  for (let idx = 0; idx < count; idx += 1) {
    const frac = idx / (count - 1);
    const t = timeOffsetSec + frac * timeWindowSec;

    if (config.mode === "rc-transient" && config.rcParams) {
      const sampleT = frac * Math.max(0.05, config.rcParams.resistanceOhm * config.rcParams.capacitanceUf * 1e-6 * 5);
      const rc = solveRcTransient({ ...config.rcParams, timeSec: sampleT });
      out.push({
        timeSec: sampleT,
        voltageV: rc.capacitorVoltageV,
        currentA: rc.currentA,
        instantPowerW: rc.capacitorVoltageV * rc.currentA,
        phaseRad: 0,
      });
      continue;
    }

    if (config.sourceMode === "dc") {
      const u = config.peakVoltageV;
      const i = config.isBlocked ? 0 : config.peakCurrentA;
      out.push({
        timeSec: t,
        voltageV: u,
        currentA: i,
        instantPowerW: u * i,
        phaseRad: 0,
      });
      continue;
    }

    const omega = 2 * Math.PI * config.frequencyHz;
    const phaseRad = omega * t;
    const u = config.peakVoltageV * Math.sin(phaseRad);
    let i = 0;
    if (!config.isBlocked) {
      if (config.mode === "diode-rectifier") {
        const s = Math.sin(phaseRad);
        const conducts =
          config.diodeDirection === "reverse" ? s < 0 : s > 0;
        i = conducts ? config.peakCurrentA * s : 0;
      } else {
        i = config.peakCurrentA * Math.sin(phaseRad - config.phaseAngleRad);
      }
    }
    out.push({
      timeSec: t,
      voltageV: u,
      currentA: i,
      instantPowerW: u * i,
      phaseRad,
    });
  }
  return out;
}

/**
 * 虚拟电压表探针：计算任意两节点之间的电势差 V_A - V_B。
 */
export function measureVirtualVoltmeter(
  nodes: readonly ExtendedCircuitNode[],
  nodeAId: string,
  nodeBId: string,
): number {
  const a = nodes.find((n) => n.id === nodeAId);
  const b = nodes.find((n) => n.id === nodeBId);
  if (!a || !b) return 0;
  return a.potentialV - b.potentialV;
}

/**
 * 虚拟非接触式电流表探针：读取指定支路/元件位置的电流读数。
 */
export function measureVirtualAmmeter(
  branches: ReadonlyArray<{ id: string; label: string; currentA: number }>,
  branchId: string,
): { label: string; currentA: number } {
  const found = branches.find((b) => b.id === branchId);
  if (!found) return { label: "干路", currentA: 0 };
  return { label: found.label, currentA: found.currentA };
}

