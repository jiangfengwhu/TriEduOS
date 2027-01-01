/**
 * Tab 5 引擎：化学平衡（勒夏特列原理）与原电池/电解池电化学实验引擎。
 */

/* ==========================================================================
 * 1. 化学平衡（勒夏特列原理）引擎
 * ========================================================================== */

export type EquilibriumReactionId = "haber" | "no2-dimer" | "hi-synthesis";
export type EquilibriumPerturbation =
  | "none"
  | "heat"
  | "cool"
  | "compress"
  | "expand"
  | "add-reactant"
  | "add-product"
  | "catalyst";

export interface EquilibriumReactionPreset {
  id: EquilibriumReactionId;
  titleZh: string;
  equationZh: string;
  deltaHKjMol: number; // <0 放热，>0 吸热
  deltaGasMoles: number; // 生成物气体分子数 - 反应物气体分子数
  kAt298K: number;
  reactantLabel: string;
  productLabel: string;
  hasColorChange?: boolean;
}

export const EQUILIBRIUM_REACTIONS: readonly EquilibriumReactionPreset[] = [
  {
    id: "haber",
    titleZh: "工业合成氨（放热·体积减小）",
    equationZh: "N₂(g) + 3H₂(g) ⇌ 2NH₃(g)",
    deltaHKjMol: -92.4,
    deltaGasMoles: -2,
    kAt298K: 4.2,
    reactantLabel: "[N₂ / H₂]",
    productLabel: "[NH₃]",
  },
  {
    id: "no2-dimer",
    titleZh: "二氧化氮二聚（红棕色 ⇌ 无色）",
    equationZh: "2NO₂(g, 红棕色) ⇌ N₂O₄(g, 无色)",
    deltaHKjMol: -57.2,
    deltaGasMoles: -1,
    kAt298K: 6.8,
    reactantLabel: "[NO₂] 红棕色",
    productLabel: "[N₂O₄] 无色",
    hasColorChange: true,
  },
  {
    id: "hi-synthesis",
    titleZh: "碘化氢合成（等体积可逆反应）",
    equationZh: "H₂(g) + I₂(g) ⇌ 2HI(g)",
    deltaHKjMol: -9.4,
    deltaGasMoles: 0,
    kAt298K: 50.0,
    reactantLabel: "[H₂ / I₂]",
    productLabel: "[HI]",
  },
];

export interface EquilibriumSimulationParams {
  reactionId: EquilibriumReactionId;
  temperatureK: number; // 250 – 800 K
  pressureAtm: number; // 0.5 – 10 atm
  catalystEnabled: boolean;
  perturbation: EquilibriumPerturbation;
}

export interface EquilibriumTimePoint {
  t: number;
  vForward: number;
  vReverse: number;
  reactantConc: number;
  productConc: number;
}

export interface EquilibriumSimulationResult {
  reaction: EquilibriumReactionPreset;
  kValue: number;
  shiftDirection: "forward" | "reverse" | "none";
  shiftLabelZh: string;
  explanationZh: string;
  /** 2NO2 ⇌ N2O4 体系红棕色深度 0..1 */
  no2ColorIntensity: number;
  series: EquilibriumTimePoint[];
}

/**
 * 基于范特霍夫方程与勒夏特列原理计算平衡常数 K、移动方向以及 v正/v逆-t 与浓度-t 动态演化曲线。
 */
export function simulateEquilibrium(
  params: EquilibriumSimulationParams,
): EquilibriumSimulationResult {
  const reaction =
    EQUILIBRIUM_REACTIONS.find((r) => r.id === params.reactionId) ?? EQUILIBRIUM_REACTIONS[0];
  const tempK = Math.min(800, Math.max(250, params.temperatureK));
  const pressure = Math.min(10, Math.max(0.5, params.pressureAtm));

  // Van't Hoff: ln(K2/K1) = -(ΔH/R) * (1/T2 - 1/T1)，做教学尺度温和阻尼防止数值溢出
  const rGas = 8.314e-3; // kJ/(mol·K)
  const rawExp = (-reaction.deltaHKjMol / rGas) * (1 / tempK - 1 / 298.15);
  const clampedExp = Math.min(6, Math.max(-6, rawExp * 0.25));
  const kValue = Number((reaction.kAt298K * Math.exp(clampedExp)).toFixed(2));

  // 依据扰动类型确定平衡移动方向与速率瞬时跳变
  let shiftDirection: "forward" | "reverse" | "none" = "none";
  let explanationZh = "体系处于动态平衡状态，v正 = v逆，各组分浓度保持恒定。";
  let vFJump = 1.0;
  let vRJump = 1.0;
  let rShift = 0;
  let pShift = 0;

  switch (params.perturbation) {
    case "heat":
      // 放热反应升温逆向移动，正逆速率均增大且 v逆 增幅更大
      shiftDirection = reaction.deltaHKjMol < 0 ? "reverse" : "forward";
      vFJump = 1.45;
      vRJump = reaction.deltaHKjMol < 0 ? 2.15 : 1.25;
      rShift = reaction.deltaHKjMol < 0 ? 0.28 : -0.22;
      pShift = reaction.deltaHKjMol < 0 ? -0.28 : 0.22;
      explanationZh =
        reaction.deltaHKjMol < 0
          ? "升高温度：v正、v逆均增大，因正反应放热（ΔH < 0），v逆增幅更大，平衡逆向移动，K 减小。"
          : "升高温度：正反应吸热，平衡正向移动，K 增大。";
      break;
    case "cool":
      shiftDirection = reaction.deltaHKjMol < 0 ? "forward" : "reverse";
      vFJump = 0.72;
      vRJump = reaction.deltaHKjMol < 0 ? 0.42 : 0.85;
      rShift = reaction.deltaHKjMol < 0 ? -0.26 : 0.22;
      pShift = reaction.deltaHKjMol < 0 ? 0.26 : -0.22;
      explanationZh =
        "降低温度：v正、v逆均减小，因正反应放热，v正减幅较小（v正 > v逆），平衡正向移动，K 增大。";
      break;
    case "compress":
      if (reaction.deltaGasMoles < 0) {
        shiftDirection = "forward";
        vFJump = 2.05;
        vRJump = 1.4;
        rShift = -0.24;
        pShift = 0.3;
        explanationZh =
          "增大压强（压缩体积）：各气体浓度同倍增大，正逆速率均加快，平衡向气体分子数减小的正反应方向移动，K 不变。";
      } else if (reaction.deltaGasMoles > 0) {
        shiftDirection = "reverse";
        vFJump = 1.35;
        vRJump = 1.95;
        rShift = 0.24;
        pShift = -0.24;
        explanationZh = "增大压强：平衡向气体分子数减小的逆反应方向移动，K 不变。";
      } else {
        shiftDirection = "none";
        vFJump = 1.65;
        vRJump = 1.65;
        explanationZh =
          "增大压强：反应前后气体分子数相等（Δn = 0），v正与v逆同等倍数增大，平衡不移动，K 不变。";
      }
      break;
    case "expand":
      if (reaction.deltaGasMoles < 0) {
        shiftDirection = "reverse";
        vFJump = 0.48;
        vRJump = 0.75;
        rShift = 0.22;
        pShift = -0.25;
        explanationZh =
          "减小压强（扩大体积）：正逆速率均减慢，平衡向气体分子数增大的逆反应方向移动，K 不变。";
      } else {
        shiftDirection = "none";
        vFJump = 0.6;
        vRJump = 0.6;
        explanationZh = "减小压强：等体积反应（Δn = 0），正逆速率同等减小，平衡不移动，K 不变。";
      }
      break;
    case "add-reactant":
      shiftDirection = "forward";
      vFJump = 1.95;
      vRJump = 1.0;
      rShift = 0.16; // 瞬时突增后部分消耗，仍高于原浓度
      pShift = 0.28;
      explanationZh =
        "增大反应物浓度：v正瞬间突增而 v逆瞬间不变（v正 > v逆），平衡正向移动，K 保持不变。";
      break;
    case "add-product":
      shiftDirection = "reverse";
      vFJump = 1.0;
      vRJump = 1.95;
      rShift = 0.26;
      pShift = 0.16;
      explanationZh =
        "增大生成物浓度：v逆瞬间突增而 v正瞬间不变（v逆 > v正），平衡逆向移动，K 保持不变。";
      break;
    case "catalyst":
      shiftDirection = "none";
      vFJump = 1.85;
      vRJump = 1.85;
      explanationZh =
        "加入催化剂：同等程度降低正逆反应活化能，v正与 v逆同等倍数加快，缩短达到平衡时间，平衡不移动且 K 不变。";
      break;
    default:
      break;
  }

  const catMult = params.catalystEnabled ? 1.45 : 1.0;
  const baseRate = 0.42 * catMult;
  const baseR = 0.52;
  const baseP = 0.48;

  // 结合静态 T/P 滑块调节稳态 NO2 颜色强度
  const tempColorFactor = (tempK - 250) / 550; // 升温 -> 更多红棕色 NO2
  const pressColorFactor = 1 - Math.min(1, (pressure - 0.5) / 9.5) * 0.45; // 加压 -> 向无色 N2O4 移动
  const perturbColorDelta =
    shiftDirection === "reverse" ? 0.18 : shiftDirection === "forward" ? -0.18 : 0;
  const no2ColorIntensity = Math.min(
    0.92,
    Math.max(0.12, 0.25 + tempColorFactor * 0.55 * pressColorFactor + perturbColorDelta),
  );

  // 生成 0..100 时间序列，在 t = 35 施加外界条件扰动
  const t0 = 35;
  const series: EquilibriumTimePoint[] = [];
  const finalRate =
    params.perturbation === "none"
      ? baseRate
      : baseRate * (vFJump * 0.5 + vRJump * 0.5);

  for (let i = 0; i <= 50; i += 1) {
    const t = i * 2;
    if (t < t0) {
      series.push({
        t,
        vForward: Number(baseRate.toFixed(3)),
        vReverse: Number(baseRate.toFixed(3)),
        reactantConc: Number(baseR.toFixed(3)),
        productConc: Number(baseP.toFixed(3)),
      });
    } else {
      const dt = (t - t0) / 18;
      const decay = Math.exp(-dt);
      const vF = finalRate + (baseRate * vFJump - finalRate) * decay;
      const vR = finalRate + (baseRate * vRJump - finalRate) * decay;

      const rInstant =
        params.perturbation === "add-reactant"
          ? baseR + 0.38
          : params.perturbation === "compress"
            ? baseR * 1.25
            : baseR;
      const pInstant =
        params.perturbation === "add-product"
          ? baseP + 0.38
          : params.perturbation === "compress"
            ? baseP * 1.25
            : baseP;

      const rTarget = Math.max(0.12, Math.min(0.95, baseR + rShift));
      const pTarget = Math.max(0.12, Math.min(0.95, baseP + pShift));

      const rConc = rTarget + (rInstant - rTarget) * decay;
      const pConc = pTarget + (pInstant - pTarget) * decay;

      series.push({
        t,
        vForward: Number(Math.min(1.5, Math.max(0.05, vF)).toFixed(3)),
        vReverse: Number(Math.min(1.5, Math.max(0.05, vR)).toFixed(3)),
        reactantConc: Number(rConc.toFixed(3)),
        productConc: Number(pConc.toFixed(3)),
      });
    }
  }

  const shiftLabelZh =
    shiftDirection === "forward"
      ? "平衡正向移动 (→)"
      : shiftDirection === "reverse"
        ? "平衡逆向移动 (←)"
        : "平衡不移动 (⇌)";

  return {
    reaction,
    kValue,
    shiftDirection,
    shiftLabelZh,
    explanationZh,
    no2ColorIntensity: Number(no2ColorIntensity.toFixed(2)),
    series,
  };
}

/* ==========================================================================
 * 2. 原电池与电解池电化学实验引擎
 * ========================================================================== */

export type GalvanicPairId = "zn-cu" | "fe-cu" | "zn-ag";

export interface GalvanicCellPreset {
  id: GalvanicPairId;
  titleZh: string;
  anodeSymbol: string;
  anodeNameZh: string;
  anodeElectrolyte: string;
  anodePotentialV: number;
  anodeHalfEq: string;
  cathodeSymbol: string;
  cathodeNameZh: string;
  cathodeElectrolyte: string;
  cathodePotentialV: number;
  cathodeHalfEq: string;
  overallEq: string;
  electronsTransferred: number;
  anodeColorHex: string;
  cathodeColorHex: string;
  cathodeSolutionHex: string;
}

export const GALVANIC_CELL_PRESETS: readonly GalvanicCellPreset[] = [
  {
    id: "zn-cu",
    titleZh: "铜锌原电池（Daniell 电池）",
    anodeSymbol: "Zn",
    anodeNameZh: "锌片（负极）",
    anodeElectrolyte: "ZnSO₄ 溶液",
    anodePotentialV: -0.76,
    anodeHalfEq: "Zn - 2e⁻ = Zn²⁺（氧化反应）",
    cathodeSymbol: "Cu",
    cathodeNameZh: "铜片（正极）",
    cathodeElectrolyte: "CuSO₄ 溶液",
    cathodePotentialV: 0.34,
    cathodeHalfEq: "Cu²⁺ + 2e⁻ = Cu（还原反应）",
    overallEq: "Zn + Cu²⁺ = Zn²⁺ + Cu",
    electronsTransferred: 2,
    anodeColorHex: "#7b8a99",
    cathodeColorHex: "#c46b3b",
    cathodeSolutionHex: "#1e88e5",
  },
  {
    id: "fe-cu",
    titleZh: "铁铜原电池",
    anodeSymbol: "Fe",
    anodeNameZh: "铁片（负极）",
    anodeElectrolyte: "FeSO₄ 溶液",
    anodePotentialV: -0.44,
    anodeHalfEq: "Fe - 2e⁻ = Fe²⁺（氧化反应）",
    cathodeSymbol: "Cu",
    cathodeNameZh: "铜片（正极）",
    cathodeElectrolyte: "CuSO₄ 溶液",
    cathodePotentialV: 0.34,
    cathodeHalfEq: "Cu²⁺ + 2e⁻ = Cu（还原反应）",
    overallEq: "Fe + Cu²⁺ = Fe²⁺ + Cu",
    electronsTransferred: 2,
    anodeColorHex: "#5f5a55",
    cathodeColorHex: "#c46b3b",
    cathodeSolutionHex: "#1e88e5",
  },
  {
    id: "zn-ag",
    titleZh: "锌银原电池",
    anodeSymbol: "Zn",
    anodeNameZh: "锌片（负极）",
    anodeElectrolyte: "Zn(NO₃)₂ 溶液",
    anodePotentialV: -0.76,
    anodeHalfEq: "Zn - 2e⁻ = Zn²⁺（氧化反应）",
    cathodeSymbol: "Ag",
    cathodeNameZh: "银片（正极）",
    cathodeElectrolyte: "AgNO₃ 溶液",
    cathodePotentialV: 0.8,
    cathodeHalfEq: "2Ag⁺ + 2e⁻ = 2Ag（还原反应）",
    overallEq: "Zn + 2Ag⁺ = Zn²⁺ + 2Ag",
    electronsTransferred: 2,
    anodeColorHex: "#7b8a99",
    cathodeColorHex: "#b8b4ab",
    cathodeSolutionHex: "#cfe5f5",
  },
];

export interface GalvanicCellResult {
  preset: GalvanicCellPreset;
  standardEmfV: number;
  cellEmfV: number;
  circuitClosed: boolean;
  saltBridgeInserted: boolean;
  currentFlowing: boolean;
  ammeterDeflectionDeg: number;
}

/**
 * 计算原电池标准电动势 E° 与 25°C 能斯特方程实际电动势 E。
 */
export function solveGalvanicCell(params: {
  pairId: GalvanicPairId;
  anodeConcM: number;
  cathodeConcM: number;
  saltBridgeInserted: boolean;
  circuitClosed: boolean;
}): GalvanicCellResult {
  const preset =
    GALVANIC_CELL_PRESETS.find((p) => p.id === params.pairId) ?? GALVANIC_CELL_PRESETS[0];
  const standardEmfV = Number((preset.cathodePotentialV - preset.anodePotentialV).toFixed(2));
  const cAnode = Math.max(0.01, params.anodeConcM);
  const cCathode = Math.max(0.01, params.cathodeConcM);

  // Nernst equation at 298.15 K: E = E° - (0.0592 / n) * log10(Q)
  const q = preset.id === "zn-ag" ? cAnode / (cCathode * cCathode) : cAnode / cCathode;
  const rawEmf = standardEmfV - (0.0592 / preset.electronsTransferred) * Math.log10(q);
  const currentFlowing = params.saltBridgeInserted && params.circuitClosed;
  const cellEmfV = currentFlowing ? Number(Math.max(0, rawEmf).toFixed(3)) : 0;
  const ammeterDeflectionDeg = currentFlowing
    ? Math.min(48, Math.max(6, (cellEmfV / 1.8) * 45))
    : 0;

  return {
    preset,
    standardEmfV,
    cellEmfV,
    circuitClosed: params.circuitClosed,
    saltBridgeInserted: params.saltBridgeInserted,
    currentFlowing,
    ammeterDeflectionDeg: Number(ammeterDeflectionDeg.toFixed(1)),
  };
}

export type ElectrolyticCellId = "cucl2" | "brine";

export interface ElectrolyticCellPreset {
  id: ElectrolyticCellId;
  titleZh: string;
  electrolyteFormula: string;
  solutionHex: string;
  cathodeHalfEq: string;
  cathodeObservationZh: string;
  anodeHalfEq: string;
  anodeObservationZh: string;
  overallEq: string;
  minVoltageV: number;
  industrialNoteZh: string;
}

export const ELECTROLYTIC_CELL_PRESETS: readonly ElectrolyticCellPreset[] = [
  {
    id: "cucl2",
    titleZh: "惰性电极电解氯化铜溶液",
    electrolyteFormula: "CuCl₂(aq)",
    solutionHex: "#2094b8",
    cathodeHalfEq: "Cu²⁺ + 2e⁻ = Cu（还原）",
    cathodeObservationZh: "阴极石墨棒表面析出红棕色金属铜",
    anodeHalfEq: "2Cl⁻ - 2e⁻ = Cl₂↑（氧化）",
    anodeObservationZh: "阳极产生黄绿色刺激性氯气（湿润淀粉-KI 试纸变蓝）",
    overallEq: "CuCl₂ =通电= Cu + Cl₂↑",
    minVoltageV: 1.5,
    industrialNoteZh: "阳离子放电顺序 Cu²⁺ > H⁺，阴离子放电顺序 Cl⁻ > OH⁻，属于电解溶质本身型。",
  },
  {
    id: "brine",
    titleZh: "电解饱和食盐水（氯碱工业）",
    electrolyteFormula: "NaCl(aq) + H₂O",
    solutionHex: "#cfe5f5",
    cathodeHalfEq: "2H₂O + 2e⁻ = H₂↑ + 2OH⁻（还原）",
    cathodeObservationZh: "阴极产生无色氢气，附近滴加酚酞溶液迅速变红",
    anodeHalfEq: "2Cl⁻ - 2e⁻ = Cl₂↑（氧化）",
    anodeObservationZh: "阳极产生黄绿色氯气",
    overallEq: "2NaCl + 2H₂O =通电= 2NaOH + H₂↑ + Cl₂↑",
    minVoltageV: 2.2,
    industrialNoteZh: "离子交换膜法氯碱工业可防止 Cl₂ 与 NaOH 反应，同步生产烧碱、氯气与氢气。",
  },
];

export function solveElectrolyticCell(params: {
  cellId: ElectrolyticCellId;
  appliedVoltageV: number;
  powerOn: boolean;
}) {
  const preset =
    ELECTROLYTIC_CELL_PRESETS.find((c) => c.id === params.cellId) ??
    ELECTROLYTIC_CELL_PRESETS[0];
  const isElectrolyzing = params.powerOn && params.appliedVoltageV >= preset.minVoltageV;
  const reactionIntensity = isElectrolyzing
    ? Math.min(1, (params.appliedVoltageV - preset.minVoltageV) / 4 + 0.35)
    : 0;
  return {
    preset,
    isElectrolyzing,
    reactionIntensity: Number(reactionIntensity.toFixed(2)),
    appliedVoltageV: params.appliedVoltageV,
    powerOn: params.powerOn,
  };
}
