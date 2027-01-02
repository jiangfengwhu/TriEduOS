import type {
  GasProcessType,
  LorentzFieldMode,
  LorentzParticlePreset,
  MagnetSourceType,
  PointChargeItem,
} from "../../types";

/** 静电力常量 k_e = 8.98755 × 10^9 N·m^2/C^2 */
export const COULOMB_K = 8.98755e9;
/** 理想气体常量 R = 8.31446 J/(mol·K) */
export const GAS_R = 8.314462618;
/** 元电荷 e (C) */
export const ELEMENTARY_CHARGE_C = 1.602176634e-19;
/** 原子质量单位 u (kg) */
export const ATOMIC_MASS_UNIT_KG = 1.6605390666e-27;
/** 画布比例：100 px = 1 m */
export const FIELD_PX_PER_METER = 100;

/* ==========================================================================
 * Tab 1：静电场与磁场分布引擎
 * ========================================================================== */

export interface ElectricFieldSample {
  ex: number;
  ey: number;
  magnitude: number;
  potentialV: number;
}

/**
 * 计算任意画布坐标 (x, y) 处由多点电荷产生的合成电场 E (N/C) 与电势 φ (V)。
 * 软化半径 r_soft 防止奇点溢出。
 */
export function evaluateElectricField(
  charges: readonly PointChargeItem[],
  x: number,
  y: number,
): ElectricFieldSample {
  let ex = 0;
  let ey = 0;
  let potentialV = 0;

  for (const c of charges) {
    if (Math.abs(c.qUc) < 1e-9) continue;
    const dxM = (x - c.x) / FIELD_PX_PER_METER;
    const dyM = (y - c.y) / FIELD_PX_PER_METER;
    const r2 = dxM * dxM + dyM * dyM + 0.0025; // 5cm 软化避免无穷大
    const r = Math.sqrt(r2);
    const qC = c.qUc * 1e-6;
    const eMag = (COULOMB_K * qC) / r2;
    ex += eMag * (dxM / r);
    ey += eMag * (dyM / r);
    potentialV += (COULOMB_K * qC) / r;
  }

  return {
    ex,
    ey,
    magnitude: Math.hypot(ex, ey),
    potentialV,
  };
}

export interface FieldLineTrace {
  id: string;
  points: Array<{ x: number; y: number }>;
}

/**
 * 使用 RK2（中点法）从正电荷出发追踪静电场线（或无正电荷时反向从负电荷追踪）。
 */
export function traceElectricFieldLines(
  charges: readonly PointChargeItem[],
  width = 600,
  height = 320,
  linesPerCharge = 8,
): FieldLineTrace[] {
  const traces: FieldLineTrace[] = [];
  const activeCharges = charges.filter((c) => Math.abs(c.qUc) > 0.05);
  if (activeCharges.length === 0) return traces;

  const hasPositive = activeCharges.some((c) => c.qUc > 0);
  const seeds = hasPositive
    ? activeCharges.filter((c) => c.qUc > 0)
    : activeCharges;
  const dirSign = hasPositive ? 1 : -1;

  const stepPx = 7;
  const maxSteps = 90;
  const startRadius = 15;

  seeds.forEach((seed, sIdx) => {
    const count = Math.max(6, Math.min(12, Math.round(linesPerCharge * (0.7 + Math.abs(seed.qUc) / 10))));
    for (let i = 0; i < count; i += 1) {
      const angle = (i / count) * Math.PI * 2 + 0.12;
      let cx = seed.x + Math.cos(angle) * startRadius;
      let cy = seed.y + Math.sin(angle) * startRadius;
      const pts: Array<{ x: number; y: number }> = [{ x: cx, y: cy }];

      for (let step = 0; step < maxSteps; step += 1) {
        const f1 = evaluateElectricField(activeCharges, cx, cy);
        if (f1.magnitude < 1e-3) break;
        const ux1 = (dirSign * f1.ex) / f1.magnitude;
        const uy1 = (dirSign * f1.ey) / f1.magnitude;

        const mx = cx + ux1 * (stepPx * 0.5);
        const my = cy + uy1 * (stepPx * 0.5);
        const f2 = evaluateElectricField(activeCharges, mx, my);
        if (f2.magnitude < 1e-3) break;
        const ux2 = (dirSign * f2.ex) / f2.magnitude;
        const uy2 = (dirSign * f2.ey) / f2.magnitude;

        cx += ux2 * stepPx;
        cy += uy2 * stepPx;
        if (cx < 4 || cx > width - 4 || cy < 4 || cy > height - 4) break;
        pts.push({ x: cx, y: cy });

        // 命中任意异号电荷则停止
        const hitSink = activeCharges.some(
          (other) =>
            other.id !== seed.id &&
            other.qUc * dirSign < 0 &&
            Math.hypot(cx - other.x, cy - other.y) < 14,
        );
        if (hitSink) break;
      }

      if (pts.length >= 3) {
        traces.push({ id: `fl-${sIdx}-${i}`, points: pts });
      }
    }
  });

  return traces;
}

export interface VectorGridPoint {
  x: number;
  y: number;
  ux: number;
  uy: number;
  strengthNorm: number;
}

/**
 * 采样静电场矢量网格，用于画布箭头阵列展示。
 */
export function sampleElectricVectorGrid(
  charges: readonly PointChargeItem[],
  width = 600,
  height = 320,
  cols = 12,
  rows = 6,
): VectorGridPoint[] {
  const result: VectorGridPoint[] = [];
  const dx = width / (cols + 1);
  const dy = height / (rows + 1);

  for (let r = 1; r <= rows; r += 1) {
    for (let c = 1; c <= cols; c += 1) {
      const x = c * dx;
      const y = r * dy;
      const tooClose = charges.some((ch) => Math.hypot(x - ch.x, y - ch.y) < 22);
      if (tooClose) continue;
      const f = evaluateElectricField(charges, x, y);
      if (f.magnitude < 1e-3) continue;
      const strengthNorm = Math.min(1, Math.log10(1 + f.magnitude / 1000) / 3.5);
      result.push({
        x,
        y,
        ux: f.ex / f.magnitude,
        uy: f.ey / f.magnitude,
        strengthNorm,
      });
    }
  }
  return result;
}

export interface MagneticFieldSample {
  bx: number;
  by: number;
  magnitude: number;
  angleDeg: number;
}

/**
 * 计算条形磁铁或通电螺线管在 (x, y) 处的磁场矢量（N 极向外，S 极向内）。
 * 中心位于 (300, 160)，半长 halfL = 75px。
 */
export function evaluateMagneticField(
  source: MagnetSourceType,
  flipped: boolean,
  x: number,
  y: number,
  centerX = 300,
  centerY = 160,
): MagneticFieldSample {
  const halfL = source === "solenoid" ? 85 : 70;
  const nX = flipped ? centerX - halfL : centerX + halfL;
  const sX = flipped ? centerX + halfL : centerX - halfL;
  const poleStrength = source === "solenoid" ? 1.25 : 1.0;

  const dnx = x - nX;
  const dny = y - centerY;
  const rn2 = dnx * dnx + dny * dny + 225;
  const rn = Math.sqrt(rn2);

  const dsx = x - sX;
  const dsy = y - centerY;
  const rs2 = dsx * dsx + dsy * dsy + 225;
  const rs = Math.sqrt(rs2);

  // 磁偶极双磁荷模型（外部从 N 指向 S，内部近似匀强）
  let bx = poleStrength * ((dnx / (rn2 * rn)) - (dsx / (rs2 * rs))) * 1e5;
  let by = poleStrength * ((dny / (rn2 * rn)) - (dsy / (rs2 * rs))) * 1e5;

  // 若在磁铁/螺线管内部区域，叠加 S -> N 内部匀强场
  if (Math.abs(x - centerX) < halfL && Math.abs(y - centerY) < 22) {
    const internalDir = flipped ? -1 : 1;
    bx = internalDir * (source === "solenoid" ? 2.4 : 1.8);
    by = 0;
  }

  const magnitude = Math.hypot(bx, by);
  const angleDeg = (Math.atan2(by, bx) * 180) / Math.PI;
  return { bx, by, magnitude, angleDeg };
}

/* ==========================================================================
 * Tab 2：法拉第电磁感应与楞次定律引擎
 * ========================================================================== */

export interface FaradayStepResult {
  /** 穿过单匝线圈的磁通量 Φ (mWb) */
  fluxMwb: number;
  /** 总磁链 Ψ = N·Φ (mWb) */
  fluxLinkageMwb: number;
  /** 感应电动势 ε = -N * ΔΦ/Δt (V) */
  emfV: number;
  /** 检流计指针偏转角（度，[-55, 55]） */
  galvanometerAngleDeg: number;
  /** 小灯泡亮度（0~1） */
  bulbBrightness: number;
  /** 楞次定律方向说明 */
  lenzNote: string;
}

/**
 * 计算条形磁铁位于归一化位置 magnetX ∈ [-1, 1]（0 为线圈正中心）时的单匝磁通量 Φ (mWb)。
 */
export function computeCoilFluxMwb(
  magnetX: number,
  fieldStrengthT: number,
  magnetFlipped: boolean,
): number {
  const polarity = magnetFlipped ? -1 : 1;
  // 高斯钟形耦合曲线：磁铁在中心 (x=0) 处磁通量最大
  const coupling = Math.exp(-5.5 * magnetX * magnetX);
  // 假定等效线圈面积 A = 0.012 m^2 -> Φ(mWb) = B * A * 1000 * coupling
  return polarity * fieldStrengthT * 12 * coupling;
}

/**
 * 根据位置变化量计算法拉第电磁感应瞬时结果。
 */
export function evaluateFaradayInduction(params: {
  coilTurns: number;
  fieldStrengthT: number;
  magnetFlipped: boolean;
  prevMagnetX: number;
  nextMagnetX: number;
  dtSec: number;
}): FaradayStepResult {
  const dt = Math.max(1e-3, params.dtSec);
  const phiPrev = computeCoilFluxMwb(params.prevMagnetX, params.fieldStrengthT, params.magnetFlipped);
  const phiNext = computeCoilFluxMwb(params.nextMagnetX, params.fieldStrengthT, params.magnetFlipped);
  const dPhiWb = (phiNext - phiPrev) * 1e-3;
  // ε = -N * dΦ/dt（为了教学视觉可读性，放大系数 25 对应典型实验室微安/毫伏级放大检流计）
  const rawEmfV = -params.coilTurns * (dPhiWb / dt) * 25;
  const emfV = Math.max(-12, Math.min(12, rawEmfV));
  const galvanometerAngleDeg = Math.max(-55, Math.min(55, (emfV / 8) * 55));
  const bulbBrightness = Math.min(1, Math.abs(emfV) / 5);

  let lenzNote = "磁通量未变化，线圈中无感应电流（ε = 0）。";
  if (Math.abs(emfV) >= 0.08) {
    const fluxIncreasing = Math.abs(phiNext) > Math.abs(phiPrev);
    lenzNote = fluxIncreasing
      ? "磁通量增大：感应磁场方向与原磁场相反（阻碍磁铁靠近）。"
      : "磁通量减小：感应磁场方向与原磁场相同（阻碍磁铁远离）。";
  }

  return {
    fluxMwb: phiNext,
    fluxLinkageMwb: phiNext * params.coilTurns,
    emfV,
    galvanometerAngleDeg,
    bulbBrightness,
    lenzNote,
  };
}

/* ==========================================================================
 * Tab 3：带电粒子在匀强电场/磁场中的偏转（洛伦兹力与回旋半径）
 * ========================================================================== */

export interface ParticlePresetSpec {
  id: LorentzParticlePreset;
  label: string;
  chargeE: number;
  massU: number;
}

export const LORENTZ_PARTICLE_PRESETS: readonly ParticlePresetSpec[] = [
  { id: "proton", label: "质子 p⁺ (+1e, 1u)", chargeE: 1, massU: 1.0073 },
  { id: "alpha", label: "α 粒子 He²⁺ (+2e, 4u)", chargeE: 2, massU: 4.0015 },
  { id: "electron", label: "电子 e⁻ (-1e, 1/1836u)", chargeE: -1, massU: 0.0005486 },
  { id: "custom", label: "自定义粒子", chargeE: 1, massU: 2.0 },
];

export interface LorentzSolution {
  fieldMode: LorentzFieldMode;
  /** 磁场回旋半径 R = mv/(|q|B) (m)，无磁场或 q=0 时为 null */
  cyclotronRadiusM: number | null;
  /** 磁场回旋周期 T = 2πm/(|q|B) (μs)，无磁场或 q=0 时为 null */
  cyclotronPeriodUs: number | null;
  /** 洛伦兹力大小 F_B = |q|vB (fN = 10^-15 N) */
  lorentzForceFn: number;
  /** 电场力大小 F_E = |q|E (fN = 10^-15 N) */
  electricForceFn: number;
  /** 速度选择器平衡速度 v_sel = E / B (km/s) */
  selectorVelocityKms: number;
  /** 粒子在速度选择器中是否直线通过 */
  selectorBalanced: boolean;
  /** 偏转轨迹归一化坐标点（画布 600×320） */
  trajectory: Array<{ x: number; y: number }>;
  /** 偏转方向说明 */
  deflectionSummary: string;
}

/**
 * 求解带电粒子在匀强磁场、匀强电场或速度选择器中的运动轨迹与解析量。
 */
export function solveLorentzMotion(params: {
  fieldMode: LorentzFieldMode;
  chargeE: number;
  massU: number;
  v0Kms: number;
  magneticB_mT: number;
  electricE_kVm: number;
}): LorentzSolution {
  const q = params.chargeE * ELEMENTARY_CHARGE_C;
  const absQ = Math.abs(q);
  const m = Math.max(1e-4, params.massU) * ATOMIC_MASS_UNIT_KG;
  const v0 = params.v0Kms * 1000; // m/s
  const B = params.magneticB_mT * 1e-3; // T
  const E = params.electricE_kVm * 1e3; // V/m

  const lorentzForceFn = absQ * v0 * B * 1e15;
  const electricForceFn = absQ * E * 1e15;
  const selectorVelocityKms = B > 1e-9 ? E / B / 1000 : 0;

  let cyclotronRadiusM: number | null = null;
  let cyclotronPeriodUs: number | null = null;
  if (absQ > 1e-30 && B > 1e-9) {
    cyclotronRadiusM = (m * v0) / (absQ * B);
    cyclotronPeriodUs = ((2 * Math.PI * m) / (absQ * B)) * 1e6;
  }

  const trajectory: Array<{ x: number; y: number }> = [];
  const startX = 90;
  const startY = 160;
  let deflectionSummary = "中性粒子不受电磁力，沿直线匀速运动。";

  if (params.fieldMode === "magnetic") {
    if (absQ < 1e-30 || cyclotronRadiusM === null) {
      for (let i = 0; i <= 40; i += 1) {
        trajectory.push({ x: startX + i * 11, y: startY });
      }
    } else {
      // 视觉半径映射到 [28, 125] px，保留 R 大小单调关系
      const rPx = Math.max(28, Math.min(125, 25 + Math.log10(1 + cyclotronRadiusM * 18) * 58));
      const sign = params.chargeE >= 0 ? -1 : 1; // B 垂直纸面向里：正电荷向上偏转
      const cy = startY + sign * rPx;
      const startAngle = sign < 0 ? Math.PI / 2 : -Math.PI / 2;
      const sweep = sign < 0 ? -Math.PI * 1.65 : Math.PI * 1.65;
      for (let i = 0; i <= 72; i += 1) {
        const ang = startAngle + (sweep * i) / 72;
        trajectory.push({
          x: startX + rPx * Math.cos(ang),
          y: cy + rPx * Math.sin(ang),
        });
      }
      deflectionSummary =
        params.chargeE > 0
          ? "B 垂直向里，由左手定则正电荷受向上洛伦兹力，逆时针做匀速圆周运动。"
          : "B 垂直向里，负电荷受向下洛伦兹力，顺时针做匀速圆周运动。";
    }
  } else if (params.fieldMode === "electric") {
    // 匀强电场向下：正电荷向下类平抛，负电荷向上类平抛
    const sign = params.chargeE >= 0 ? 1 : -1;
    const accelRatio = absQ > 1e-30 ? (absQ * E) / (m * v0 * v0) : 0;
    const visualK = Math.min(0.0022, Math.max(0.00015, Math.log10(1 + accelRatio * 10) * 0.0009));
    for (let i = 0; i <= 48; i += 1) {
      const dx = i * 9;
      const dy = sign * visualK * dx * dx;
      const py = startY + dy;
      if (py < 24 || py > 296) break;
      trajectory.push({ x: startX + dx, y: py });
    }
    deflectionSummary =
      params.chargeE > 0
        ? "匀强电场竖直向下，正电荷向下做类平抛偏转。"
        : params.chargeE < 0
          ? "匀强电场竖直向下，负电荷向上做类平抛偏转。"
          : deflectionSummary;
  } else {
    // 速度选择器：向下电场力 qE 与向上洛伦兹力 qvB 平衡 -> v_sel = E / B
    const relErr = selectorVelocityKms > 1e-6 ? (params.v0Kms - selectorVelocityKms) / selectorVelocityKms : 0;
    const balanced = Math.abs(relErr) < 0.06;
    const sign = params.chargeE >= 0 ? 1 : -1;
    // v > E/B 时洛伦兹力胜出（正电荷向上偏）；v < E/B 时电场力胜出（正电荷向下偏）
    const netDir = balanced ? 0 : -sign * Math.sign(relErr);
    const curveFactor = Math.min(0.0014, Math.abs(relErr) * 0.0008);
    for (let i = 0; i <= 48; i += 1) {
      const dx = i * 9;
      const py = startY + netDir * curveFactor * dx * dx;
      if (py < 24 || py > 296) break;
      trajectory.push({ x: startX + dx, y: py });
    }
    deflectionSummary = balanced
      ? `v₀ ≈ E/B (${selectorVelocityKms.toFixed(1)} km/s)，电场力与洛伦兹力平衡，粒子沿直线通过狭缝！`
      : params.v0Kms > selectorVelocityKms
        ? `v₀ > E/B，洛伦兹力大于电场力，粒子向洛伦兹力一侧偏转。`
        : `v₀ < E/B，电场力大于洛伦兹力，粒子向电场力一侧偏转。`;
  }

  const selectorBalanced =
    selectorVelocityKms > 1e-6 &&
    Math.abs(params.v0Kms - selectorVelocityKms) / selectorVelocityKms < 0.06;

  return {
    fieldMode: params.fieldMode,
    cyclotronRadiusM,
    cyclotronPeriodUs,
    lorentzForceFn,
    electricForceFn,
    selectorVelocityKms,
    selectorBalanced,
    trajectory,
    deflectionSummary,
  };
}

/* ==========================================================================
 * Tab 4：理想气体分子运动论与热力学循环引擎
 * ========================================================================== */

export interface IdealGasStateMetrics {
  /** 压强 P (kPa) */
  pressureKpa: number;
  /** 压强 P (atm) */
  pressureAtm: number;
  /** 方均根速率 v_rms (m/s)，以氮气 M = 0.028 kg/mol 计 */
  vRmsMs: number;
  /** 最概然速率 v_p (m/s) */
  vMostProbableMs: number;
  /** 单原子/双原子近似内能 U = (3/2) nRT (kJ) */
  internalEnergyKj: number;
}

const NITROGEN_MOLAR_MASS_KG = 0.0280134;

/**
 * 根据 PV = nRT 计算理想气体压强、方均根速率、最概然速率与内能。
 * V 单位为 L（10^-3 m^3），返回压强单位 kPa（P_kPa = nRT / V_L）。
 */
export function computeIdealGasMetrics(
  moles: number,
  temperatureK: number,
  volumeL: number,
): IdealGasStateMetrics {
  const safeV = Math.max(1, volumeL);
  const safeT = Math.max(50, temperatureK);
  const pressureKpa = (moles * GAS_R * safeT) / safeV;
  const pressureAtm = pressureKpa / 101.325;
  const vRmsMs = Math.sqrt((3 * GAS_R * safeT) / NITROGEN_MOLAR_MASS_KG);
  const vMostProbableMs = Math.sqrt((2 * GAS_R * safeT) / NITROGEN_MOLAR_MASS_KG);
  const internalEnergyKj = (1.5 * moles * GAS_R * safeT) / 1000;

  return {
    pressureKpa,
    pressureAtm,
    vRmsMs,
    vMostProbableMs,
    internalEnergyKj,
  };
}

export interface MaxwellSpeedBin {
  speedMs: number;
  density: number;
}

/**
 * 生成麦克斯韦-玻尔兹曼分子速率分布直方图采样点（0 ~ 1400 m/s）。
 */
export function sampleMaxwellSpeedDistribution(
  temperatureK: number,
  binCount = 16,
  maxSpeedMs = 1400,
): MaxwellSpeedBin[] {
  const safeT = Math.max(50, temperatureK);
  const a = NITROGEN_MOLAR_MASS_KG / (2 * GAS_R * safeT);
  const factor = 4 * Math.PI * Math.pow(a / Math.PI, 1.5);
  const bins: MaxwellSpeedBin[] = [];
  const step = maxSpeedMs / binCount;

  for (let i = 0; i < binCount; i += 1) {
    const v = (i + 0.5) * step;
    const density = factor * v * v * Math.exp(-a * v * v);
    bins.push({ speedMs: Math.round(v), density });
  }
  return bins;
}

export interface PvCurvePoint {
  volumeL: number;
  pressureKpa: number;
}

/**
 * 根据热力学过程类型生成 P-V 状态曲线（含参考等温线/绝热线）。
 */
export function sampleThermodynamicPvCurve(
  processType: GasProcessType,
  moles: number,
  temperatureK: number,
  volumeL: number,
  samples = 24,
): PvCurvePoint[] {
  const pts: PvCurvePoint[] = [];
  const currentP = computeIdealGasMetrics(moles, temperatureK, volumeL).pressureKpa;
  const gamma = 5 / 3; // 单原子理想气体绝热指数

  if (processType === "isochoric") {
    for (let i = 0; i <= samples; i += 1) {
      const t = 150 + (750 * i) / samples;
      pts.push({ volumeL, pressureKpa: (moles * GAS_R * t) / volumeL });
    }
    return pts;
  }

  for (let i = 0; i <= samples; i += 1) {
    const v = 5 + (35 * i) / samples;
    if (processType === "isobaric") {
      pts.push({ volumeL: v, pressureKpa: currentP });
    } else if (processType === "isothermal") {
      pts.push({ volumeL: v, pressureKpa: (moles * GAS_R * temperatureK) / v });
    } else {
      // 绝热过程 PV^γ = const
      const p = currentP * Math.pow(volumeL / v, gamma);
      pts.push({ volumeL: v, pressureKpa: Math.min(2000, p) });
    }
  }
  return pts;
}
