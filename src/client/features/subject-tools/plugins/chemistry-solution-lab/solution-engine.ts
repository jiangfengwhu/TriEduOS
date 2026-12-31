import type {
  IndicatorId,
  SoluteId,
  TitrationAnalyteId,
  TitrationTitrantId,
} from "../../types";

const KW = 1e-14;
const KA_ACETIC = 1.8e-5; // CH3COOH 25°C 电离常数

/* ==========================================================================
 * 实验 A：酸碱中和滴定与 pH 实时仿真引擎
 * ========================================================================== */

export interface AnalytePresetMeta {
  id: TitrationAnalyteId;
  labelZh: string;
  formula: string;
  kind: "strong-acid" | "weak-acid" | "strong-base" | "daily-acid" | "neutral" | "daily-base";
  recommendedTitrant: TitrationTitrantId;
  defaultConcM: number;
}

export const ANALYTE_PRESETS: readonly AnalytePresetMeta[] = [
  {
    id: "hcl",
    labelZh: "盐酸（强酸）",
    formula: "HCl",
    kind: "strong-acid",
    recommendedTitrant: "naoh",
    defaultConcM: 0.1,
  },
  {
    id: "ch3cooh",
    labelZh: "醋酸（弱酸）",
    formula: "CH₃COOH",
    kind: "weak-acid",
    recommendedTitrant: "naoh",
    defaultConcM: 0.1,
  },
  {
    id: "naoh",
    labelZh: "氢氧化钠（强碱）",
    formula: "NaOH",
    kind: "strong-base",
    recommendedTitrant: "hcl",
    defaultConcM: 0.1,
  },
  {
    id: "lemon",
    labelZh: "柠檬汁（日常酸性）",
    formula: "pH≈2.2",
    kind: "daily-acid",
    recommendedTitrant: "naoh",
    defaultConcM: 0.0063,
  },
  {
    id: "water",
    labelZh: "纯水（中性）",
    formula: "H₂O",
    kind: "neutral",
    recommendedTitrant: "naoh",
    defaultConcM: 0,
  },
  {
    id: "soap",
    labelZh: "肥皂水（日常碱性）",
    formula: "pH≈10.0",
    kind: "daily-base",
    recommendedTitrant: "hcl",
    defaultConcM: 0.0001,
  },
];

export interface IndicatorMeta {
  id: IndicatorId;
  labelZh: string;
  rangeNoteZh: string;
}

export const INDICATOR_PRESETS: readonly IndicatorMeta[] = [
  { id: "phenolphthalein", labelZh: "酚酞", rangeNoteZh: "<8.2 无色 · 8.2~10 浅红 · >10 紫红" },
  { id: "litmus", labelZh: "紫色石蕊", rangeNoteZh: "<5.0 红 · 5.0~8.0 紫 · >8.0 蓝" },
  { id: "methyl-orange", labelZh: "甲基橙", rangeNoteZh: "<3.1 红 · 3.1~4.4 橙 · >4.4 黄" },
  { id: "universal-paper", labelZh: "广范 pH 试纸", rangeNoteZh: "pH 1~14 全谱显色" },
];

export interface TitrationParams {
  analyteId: TitrationAnalyteId;
  titrantId: TitrationTitrantId;
  analyteConcM: number;
  analyteVolMl: number;
  titrantConcM: number;
  titrantVolMl: number;
  addedWaterMl: number;
}

export interface TitrationResult {
  pH: number;
  hPlusM: number;
  ohMinusM: number;
  totalVolMl: number;
  equivalenceVolMl: number | null;
  equivalencePH: number | null;
  acidityLabelZh: "强酸性" | "弱酸性" | "中性" | "弱碱性" | "强碱性";
}

function solveStrongAcidBaseHPlus(cAcid: number, cBase: number): number {
  const diff = cAcid - cBase;
  return 0.5 * (diff + Math.sqrt(diff * diff + 4 * KW));
}

/**
 * 电荷守恒精确求解弱酸（CH3COOH）+ 强碱/强酸体系的 pH。
 * f(h) = h + cStrongBase - Kw/h - cStrongAcid - cWeakAcid * Ka / (h + Ka) = 0
 */
function solveWeakAcidSystemPH(cWeakAcid: number, cStrongBase: number, cStrongAcid: number): number {
  let lo = 0;
  let hi = 14;
  for (let i = 0; i < 56; i += 1) {
    const mid = (lo + hi) * 0.5;
    const h = Math.pow(10, -mid);
    const f = h + cStrongBase - KW / h - cStrongAcid - (cWeakAcid * KA_ACETIC) / (h + KA_ACETIC);
    if (f > 0) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return (lo + hi) * 0.5;
}

export function calculateTitrationPH(params: TitrationParams): TitrationResult {
  const preset = ANALYTE_PRESETS.find((a) => a.id === params.analyteId) ?? ANALYTE_PRESETS[0];
  const vA = Math.max(1, params.analyteVolMl);
  const vT = Math.max(0, params.titrantVolMl);
  const vW = Math.max(0, params.addedWaterMl);
  const totalVolMl = vA + vT + vW;

  const effAnalyteConc =
    preset.kind === "daily-acid" || preset.kind === "daily-base" || preset.kind === "neutral"
      ? preset.defaultConcM
      : Math.max(0.001, params.analyteConcM);
  const cT = Math.max(0.001, params.titrantConcM);

  const titrantIsBase = params.titrantId === "naoh";
  let pH = 7;
  let equivalenceVolMl: number | null = null;
  let equivalencePH: number | null = null;

  if (preset.kind === "weak-acid") {
    const cWeak = (effAnalyteConc * vA) / totalVolMl;
    const cBase = titrantIsBase ? (cT * vT) / totalVolMl : 0;
    const cAcid = titrantIsBase ? 0 : (cT * vT) / totalVolMl;
    pH = solveWeakAcidSystemPH(cWeak, cBase, cAcid);
    if (titrantIsBase) {
      equivalenceVolMl = (effAnalyteConc * vA) / cT;
      const vEqTot = vA + equivalenceVolMl + vW;
      const cEq = (effAnalyteConc * vA) / vEqTot;
      equivalencePH = solveWeakAcidSystemPH(cEq, cEq, 0);
    }
  } else if (preset.kind === "strong-acid" || preset.kind === "daily-acid") {
    const cAcid =
      (effAnalyteConc * vA) / totalVolMl + (titrantIsBase ? 0 : (cT * vT) / totalVolMl);
    const cBase = titrantIsBase ? (cT * vT) / totalVolMl : 0;
    const h = solveStrongAcidBaseHPlus(cAcid, cBase);
    pH = -Math.log10(h);
    if (titrantIsBase && preset.kind === "strong-acid") {
      equivalenceVolMl = (effAnalyteConc * vA) / cT;
      equivalencePH = 7.0;
    }
  } else if (preset.kind === "strong-base" || preset.kind === "daily-base") {
    const cBase =
      (effAnalyteConc * vA) / totalVolMl + (titrantIsBase ? (cT * vT) / totalVolMl : 0);
    const cAcid = titrantIsBase ? 0 : (cT * vT) / totalVolMl;
    const h = solveStrongAcidBaseHPlus(cAcid, cBase);
    pH = -Math.log10(h);
    if (!titrantIsBase && preset.kind === "strong-base") {
      equivalenceVolMl = (effAnalyteConc * vA) / cT;
      equivalencePH = 7.0;
    }
  } else {
    // neutral water
    const cBase = titrantIsBase ? (cT * vT) / totalVolMl : 0;
    const cAcid = titrantIsBase ? 0 : (cT * vT) / totalVolMl;
    const h = solveStrongAcidBaseHPlus(cAcid, cBase);
    pH = -Math.log10(h);
  }

  pH = Math.min(14, Math.max(0, pH));
  const hPlusM = Math.pow(10, -pH);
  const ohMinusM = KW / hPlusM;

  let acidityLabelZh: TitrationResult["acidityLabelZh"] = "中性";
  if (pH < 3) acidityLabelZh = "强酸性";
  else if (pH < 6.8) acidityLabelZh = "弱酸性";
  else if (pH <= 7.2) acidityLabelZh = "中性";
  else if (pH < 11) acidityLabelZh = "弱碱性";
  else acidityLabelZh = "强碱性";

  return {
    pH,
    hPlusM,
    ohMinusM,
    totalVolMl,
    equivalenceVolMl,
    equivalencePH,
    acidityLabelZh,
  };
}

export interface TitrationCurvePoint {
  volMl: number;
  pH: number;
}

export function generateTitrationCurve(
  params: Omit<TitrationParams, "titrantVolMl">,
  maxVolMl = 60,
  steps = 120,
): TitrationCurvePoint[] {
  const pts: TitrationCurvePoint[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const volMl = (i / steps) * maxVolMl;
    const res = calculateTitrationPH({ ...params, titrantVolMl: volMl });
    pts.push({ volMl, pH: res.pH });
  }
  return pts;
}

export interface IndicatorVisual {
  fillHex: string;
  opacity: number;
  colorNameZh: string;
}

export function getIndicatorVisual(indicatorId: IndicatorId, pH: number): IndicatorVisual {
  if (indicatorId === "phenolphthalein") {
    if (pH < 8.2) return { fillHex: "#cfe5f5", opacity: 0.35, colorNameZh: "无色透明" };
    if (pH < 10.0) return { fillHex: "#f48fb1", opacity: 0.55, colorNameZh: "浅粉红色（变色区）" };
    return { fillHex: "#c2185b", opacity: 0.72, colorNameZh: "深紫红色" };
  }
  if (indicatorId === "litmus") {
    if (pH < 5.0) return { fillHex: "#d64545", opacity: 0.65, colorNameZh: "红色（酸性）" };
    if (pH <= 8.0) return { fillHex: "#7e57c2", opacity: 0.6, colorNameZh: "紫色（中性过渡）" };
    return { fillHex: "#2e6db4", opacity: 0.68, colorNameZh: "蓝色（碱性）" };
  }
  if (indicatorId === "methyl-orange") {
    if (pH < 3.1) return { fillHex: "#d94336", opacity: 0.68, colorNameZh: "红色（pH < 3.1）" };
    if (pH <= 4.4) return { fillHex: "#e67e22", opacity: 0.66, colorNameZh: "橙色（变色区）" };
    return { fillHex: "#f1c40f", opacity: 0.62, colorNameZh: "黄色（pH > 4.4）" };
  }
  // universal-paper
  const palette = [
    "#c0392b", // 0-1
    "#d35400", // 2
    "#e67e22", // 3
    "#f39c12", // 4
    "#f1c40f", // 5
    "#9ccc65", // 6
    "#4caf50", // 7
    "#26a69a", // 8
    "#29b6f6", // 9
    "#1e88e5", // 10
    "#3949ab", // 11
    "#5e35b1", // 12
    "#6a1b9a", // 13
    "#4a148c", // 14
  ];
  const idx = Math.min(palette.length - 1, Math.max(0, Math.round(pH) - 1));
  return {
    fillHex: palette[idx],
    opacity: 0.68,
    colorNameZh: `广范 pH ≈ ${Math.round(pH)}`,
  };
}

/* ==========================================================================
 * 实验 B：溶液浓度配比与 20°C 溶解度仿真引擎
 * ========================================================================== */

export interface SolutePresetMeta {
  id: SoluteId;
  labelZh: string;
  formula: string;
  molarMassGPerMol: number;
  /** 20°C 溶解度（g / 100 mL 水） */
  solubility20CPer100Ml: number;
  solutionHex: string;
  crystalHex: string;
  colorDescZh: string;
}

export const SOLUTE_PRESETS: readonly SolutePresetMeta[] = [
  {
    id: "nacl",
    labelZh: "氯化钠",
    formula: "NaCl",
    molarMassGPerMol: 58.44,
    solubility20CPer100Ml: 36.0,
    solutionHex: "#cfe5f5",
    crystalHex: "#e6e2d8",
    colorDescZh: "无色透明溶液",
  },
  {
    id: "cuso4",
    labelZh: "硫酸铜",
    formula: "CuSO₄",
    molarMassGPerMol: 159.61,
    solubility20CPer100Ml: 20.7,
    solutionHex: "#1e88e5",
    crystalHex: "#1565c0",
    colorDescZh: "天蓝色溶液",
  },
  {
    id: "kmno4",
    labelZh: "高锰酸钾",
    formula: "KMnO₄",
    molarMassGPerMol: 158.03,
    solubility20CPer100Ml: 6.38,
    solutionHex: "#8e24aa",
    crystalHex: "#4a148c",
    colorDescZh: "紫红色溶液",
  },
  {
    id: "k2cr2o7",
    labelZh: "重铬酸钾",
    formula: "K₂Cr₂O₇",
    molarMassGPerMol: 294.18,
    solubility20CPer100Ml: 12.5,
    solutionHex: "#ef6c00",
    crystalHex: "#bf360c",
    colorDescZh: "橙红色溶液",
  },
  {
    id: "glucose",
    labelZh: "葡萄糖",
    formula: "C₆H₁₂O₆",
    molarMassGPerMol: 180.16,
    solubility20CPer100Ml: 90.9,
    solutionHex: "#e8dec8",
    crystalHex: "#dcd3be",
    colorDescZh: "无色澄清溶液",
  },
];

export interface SolutionConcentrationParams {
  soluteId: SoluteId;
  soluteMoles: number;
  solventVolL: number;
}

export interface SolutionConcentrationResult {
  solute: SolutePresetMeta;
  addedMassG: number;
  maxDissolvedMassG: number;
  dissolvedMassG: number;
  precipitateMassG: number;
  dissolvedMoles: number;
  molarityM: number;
  saturationMolarityM: number;
  massFractionPct: number;
  isSaturated: boolean;
  saturationRatio: number;
  visualOpacity: number;
}

export function solveSolutionConcentration(
  params: SolutionConcentrationParams,
): SolutionConcentrationResult {
  const solute = SOLUTE_PRESETS.find((s) => s.id === params.soluteId) ?? SOLUTE_PRESETS[0];
  const moles = Math.max(0, params.soluteMoles);
  const volL = Math.max(0.05, params.solventVolL);

  const addedMassG = moles * solute.molarMassGPerMol;
  const maxDissolvedMassG = solute.solubility20CPer100Ml * (volL * 10);
  const isSaturated = addedMassG >= maxDissolvedMassG - 1e-9 && maxDissolvedMassG > 0;
  const dissolvedMassG = Math.min(addedMassG, maxDissolvedMassG);
  const precipitateMassG = Math.max(0, addedMassG - maxDissolvedMassG);

  const dissolvedMoles = dissolvedMassG / solute.molarMassGPerMol;
  const molarityM = dissolvedMoles / volL;
  const saturationMolarityM = maxDissolvedMassG / solute.molarMassGPerMol / volL;

  const waterMassG = volL * 1000;
  const massFractionPct =
    dissolvedMassG > 0 ? (dissolvedMassG / (dissolvedMassG + waterMassG)) * 100 : 0;

  const saturationRatio =
    maxDissolvedMassG > 0 ? Math.min(1, dissolvedMassG / maxDissolvedMassG) : 0;

  const isColorless = solute.id === "nacl" || solute.id === "glucose";
  const visualOpacity = isColorless
    ? 0.22 + saturationRatio * 0.16
    : 0.12 + saturationRatio * 0.72;

  return {
    solute,
    addedMassG,
    maxDissolvedMassG,
    dissolvedMassG,
    precipitateMassG,
    dissolvedMoles,
    molarityM,
    saturationMolarityM,
    massFractionPct,
    isSaturated,
    saturationRatio,
    visualOpacity,
  };
}
