import type { ChemicalElementInfo } from "./elements-data";
import { K12_COMPOUNDS, type K12CompoundInfo } from "./elements-extended-data";

/* ==========================================================================
 * 1. 动态温度相态引擎（0 K – 6000 K）
 * ========================================================================== */

export type DynamicElementPhase = "solid" | "liquid" | "gas" | "unknown";

export const ROOM_TEMP_K = 298.15;
export const MIN_TEMP_K = 0;
export const MAX_TEMP_K = 6000;

export interface TemperaturePreset {
  id: string;
  labelZh: string;
  tempK: number;
}

export const TEMPERATURE_PRESETS: readonly TemperaturePreset[] = [
  { id: "0c", labelZh: "0°C", tempK: 273.15 },
  { id: "25c", labelZh: "25°C (常温)", tempK: 298.15 },
  { id: "100c", labelZh: "100°C", tempK: 373.15 },
  { id: "1000c", labelZh: "1000°C", tempK: 1273.15 },
  { id: "3000c", labelZh: "3000°C", tempK: 3273.15 },
  { id: "5500k", labelZh: "5500 K", tempK: 5500 },
];

export function kelvinToCelsius(tempK: number): number {
  return Number((tempK - 273.15).toFixed(2));
}

export function celsiusToKelvin(tempC: number): number {
  return Number(Math.min(MAX_TEMP_K, Math.max(MIN_TEMP_K, tempC + 273.15)).toFixed(2));
}

/**
 * 依据元素的真实熔点与沸点，判定在任意热力学温度 tempK（0–6000 K）下的聚集状态。
 */
export function getElementPhaseAtTemp(
  el: Pick<ChemicalElementInfo, "meltingPointC" | "boilingPointC" | "phase">,
  tempK: number,
): DynamicElementPhase {
  const mpC = el.meltingPointC;
  const bpC = el.boilingPointC;

  // 若处于常温默认温度且缺乏熔沸点实测数据（如部分超重人工元素），回退至常温标注相态
  if (mpC === null && bpC === null) {
    return Math.abs(tempK - ROOM_TEMP_K) < 0.5 ? el.phase : "unknown";
  }

  const mpK = mpC !== null ? mpC + 273.15 : null;
  const bpK = bpC !== null ? bpC + 273.15 : null;

  // 升华元素特例（如标准大气压下 As 沸点低于熔点）
  if (mpK !== null && bpK !== null && bpK <= mpK) {
    return tempK < bpK ? "solid" : "gas";
  }

  if (mpK !== null && tempK < mpK) {
    return "solid";
  }
  if (bpK !== null && tempK >= bpK) {
    return "gas";
  }
  if (mpK !== null && tempK >= mpK) {
    return "liquid";
  }
  if (bpK !== null && tempK < bpK) {
    return "liquid";
  }
  return "unknown";
}

export const DYNAMIC_PHASE_META: Record<
  DynamicElementPhase,
  { labelZh: string; shortZh: string; badgeClass: string; cellBorderClass: string }
> = {
  solid: {
    labelZh: "固态",
    shortZh: "固",
    badgeClass: "border-ink-muted/40 bg-paper-shade text-ink",
    cellBorderClass: "border-ink-muted/55",
  },
  liquid: {
    labelZh: "液态",
    shortZh: "液",
    badgeClass: "border-ink-you/55 bg-ink-you/15 text-ink-you",
    cellBorderClass: "border-ink-you",
  },
  gas: {
    labelZh: "气态",
    shortZh: "气",
    badgeClass: "border-marker/55 bg-marker/15 text-marker",
    cellBorderClass: "border-marker",
  },
  unknown: {
    labelZh: "未知",
    shortZh: "?",
    badgeClass: "border-dashed border-line-soft bg-paper text-ink-muted",
    cellBorderClass: "border-dashed border-line-soft",
  },
};

/* ==========================================================================
 * 2. 多维属性热力图着色引擎
 * ========================================================================== */

export type HeatmapMode =
  | "category"
  | "electronegativity"
  | "atomicRadius"
  | "ionization"
  | "meltingPoint"
  | "boilingPoint"
  | "density"
  | "discoveryYear";

export interface HeatmapModeMeta {
  key: HeatmapMode;
  labelZh: string;
  unit: string;
  minLabel: string;
  maxLabel: string;
  minValue: number;
  maxValue: number;
  logScale?: boolean;
}

export const HEATMAP_MODES: readonly HeatmapModeMeta[] = [
  {
    key: "category",
    labelZh: "元素分类",
    unit: "",
    minLabel: "",
    maxLabel: "",
    minValue: 0,
    maxValue: 1,
  },
  {
    key: "electronegativity",
    labelZh: "电负性",
    unit: "",
    minLabel: "0.70 (Fr)",
    maxLabel: "3.98 (F)",
    minValue: 0.7,
    maxValue: 3.98,
  },
  {
    key: "atomicRadius",
    labelZh: "原子半径",
    unit: "pm",
    minLabel: "31 pm (He)",
    maxLabel: "348 pm (Fr)",
    minValue: 31,
    maxValue: 348,
  },
  {
    key: "ionization",
    labelZh: "第一电离能",
    unit: "kJ/mol",
    minLabel: "376 (Cs)",
    maxLabel: "2372 (He)",
    minValue: 375,
    maxValue: 2373,
  },
  {
    key: "meltingPoint",
    labelZh: "熔点",
    unit: "°C",
    minLabel: "-272°C (He)",
    maxLabel: "3550°C (C)",
    minValue: -273,
    maxValue: 3550,
  },
  {
    key: "boilingPoint",
    labelZh: "沸点",
    unit: "°C",
    minLabel: "-269°C (He)",
    maxLabel: "5596°C (Re)",
    minValue: -269,
    maxValue: 5600,
  },
  {
    key: "density",
    labelZh: "密度",
    unit: "g/cm³",
    minLabel: "0.0001 (H)",
    maxLabel: "22.6+ (Os)",
    minValue: 0.00008,
    maxValue: 25,
    logScale: true,
  },
  {
    key: "discoveryYear",
    labelZh: "发现年代",
    unit: "年",
    minLabel: "古代",
    maxLabel: "2010 (Ts)",
    minValue: 1650,
    maxValue: 2010,
  },
];

export const HEATMAP_MODE_MAP: Record<HeatmapMode, HeatmapModeMeta> = Object.fromEntries(
  HEATMAP_MODES.map((m) => [m.key, m]),
) as Record<HeatmapMode, HeatmapModeMeta>;

export function getElementHeatmapValue(
  el: ChemicalElementInfo,
  mode: HeatmapMode,
): number | null {
  switch (mode) {
    case "category":
      return null;
    case "electronegativity":
      return el.electronegativity;
    case "atomicRadius":
      return el.atomicRadiusPm;
    case "ionization":
      return el.firstIonizationKjMol;
    case "meltingPoint":
      return el.meltingPointC;
    case "boilingPoint":
      return el.boilingPointC;
    case "density":
      return el.densityGCm3;
    case "discoveryYear":
      return el.discoveryYear;
  }
}

export function computeHeatmapNormalized(
  el: ChemicalElementInfo,
  mode: HeatmapMode,
): number | null {
  if (mode === "category") return null;
  const val = getElementHeatmapValue(el, mode);
  if (val === null || !Number.isFinite(val)) return null;
  const meta = HEATMAP_MODE_MAP[mode];

  if (meta.logScale) {
    const safeVal = Math.max(meta.minValue, val);
    const ratio =
      (Math.log10(safeVal) - Math.log10(meta.minValue)) /
      (Math.log10(meta.maxValue) - Math.log10(meta.minValue));
    return Math.min(1, Math.max(0, ratio));
  }

  // 古代元素（公元前）统一映射至 0 端
  if (mode === "discoveryYear" && val < meta.minValue) {
    return 0;
  }

  const ratio = (val - meta.minValue) / (meta.maxValue - meta.minValue);
  return Math.min(1, Math.max(0, ratio));
}

/**
 * 哑光纸感热力图色阶（低值青蓝 -> 中值暖琥珀 -> 高值朱砂红），
 * 控制透明度以确保日间/暗黑模式下文字对比度 >= 4.5:1。
 */
export function getHeatmapSwatchColor(normalized: number, theme: "light" | "dark"): {
  backgroundColor: string;
  borderColor: string;
} {
  const t = Math.min(1, Math.max(0, normalized));
  // Hue: 205 (steel blue) -> 42 (amber) -> 8 (vermilion)
  const hue = t < 0.5 ? 205 - (t / 0.5) * 163 : 42 - ((t - 0.5) / 0.5) * 34;
  const sat = theme === "dark" ? 58 : 66;
  const light = theme === "dark" ? 46 : 48;
  const bgAlpha = theme === "dark" ? 0.28 + t * 0.2 : 0.14 + t * 0.26;
  const borderAlpha = theme === "dark" ? 0.55 + t * 0.25 : 0.42 + t * 0.32;

  return {
    backgroundColor: `hsla(${hue.toFixed(0)}, ${sat}%, ${light}%, ${bgAlpha.toFixed(2)})`,
    borderColor: `hsla(${hue.toFixed(0)}, ${sat}%, ${light}%, ${borderAlpha.toFixed(2)})`,
  };
}

export function formatDiscoveryYear(year: number | null): string {
  if (year === null) return "未知";
  if (year < 0) return "古代";
  return `${year} 年`;
}

export function formatDensity(density: number | null): string {
  if (density === null || !Number.isFinite(density)) return "—";
  if (density < 0.01) return `${(density * 1000).toFixed(2)} g/L`;
  if (density < 10) return `${density.toFixed(2)} g/cm³`;
  return `${density.toFixed(1)} g/cm³`;
}

export function formatHeatmapCellShortValue(
  el: ChemicalElementInfo,
  mode: HeatmapMode,
): string {
  const val = getElementHeatmapValue(el, mode);
  if (val === null) return "—";
  switch (mode) {
    case "electronegativity":
      return val.toFixed(2);
    case "atomicRadius":
      return `${Math.round(val)}`;
    case "ionization":
      return `${Math.round(val)}`;
    case "meltingPoint":
    case "boilingPoint":
      return `${Math.round(val)}°`;
    case "density":
      return val < 0.01 ? `${val.toExponential(1)}` : val.toFixed(1);
    case "discoveryYear":
      return val < 0 ? "古代" : `${val}`;
    default:
      return "";
  }
}

/* ==========================================================================
 * 3. 构造原理（Aufbau）与洪特规则电子轨道盒图 + 四量子数引擎
 * ========================================================================== */

export interface OrbitalBoxState {
  m: number;
  up: boolean;
  down: boolean;
}

export interface SubshellOrbitalData {
  label: string;
  n: number;
  l: number;
  orbitalCount: number;
  capacity: number;
  electrons: number;
  boxes: OrbitalBoxState[];
}

export interface QuantumNumbers {
  n: number;
  l: number;
  m: number;
  s: "+1/2" | "-1/2";
}

export interface OrbitalConfigurationResult {
  atomicNumber: number;
  subshells: SubshellOrbitalData[];
  lastSubshellLabel: string;
  lastElectronQuantum: QuantumNumbers;
  fullConfigStr: string;
  nobleGasConfigStr: string;
  isException: boolean;
  exceptionNoteZh?: string;
}

interface SubshellSpec {
  label: string;
  n: number;
  l: number;
  orbitalCount: number;
}

const AUFBAU_ORDER: readonly SubshellSpec[] = [
  { label: "1s", n: 1, l: 0, orbitalCount: 1 },
  { label: "2s", n: 2, l: 0, orbitalCount: 1 },
  { label: "2p", n: 2, l: 1, orbitalCount: 3 },
  { label: "3s", n: 3, l: 0, orbitalCount: 1 },
  { label: "3p", n: 3, l: 1, orbitalCount: 3 },
  { label: "4s", n: 4, l: 0, orbitalCount: 1 },
  { label: "3d", n: 3, l: 2, orbitalCount: 5 },
  { label: "4p", n: 4, l: 1, orbitalCount: 3 },
  { label: "5s", n: 5, l: 0, orbitalCount: 1 },
  { label: "4d", n: 4, l: 2, orbitalCount: 5 },
  { label: "5p", n: 5, l: 1, orbitalCount: 3 },
  { label: "6s", n: 6, l: 0, orbitalCount: 1 },
  { label: "4f", n: 4, l: 3, orbitalCount: 7 },
  { label: "5d", n: 5, l: 2, orbitalCount: 5 },
  { label: "6p", n: 6, l: 1, orbitalCount: 3 },
  { label: "7s", n: 7, l: 0, orbitalCount: 1 },
  { label: "5f", n: 5, l: 3, orbitalCount: 7 },
  { label: "6d", n: 6, l: 2, orbitalCount: 5 },
  { label: "7p", n: 7, l: 1, orbitalCount: 3 },
];

/** 真实基态电子排布特例（半满/全满规则及相对论效应） */
const AUFBAU_EXCEPTIONS: Readonly<
  Record<number, { overrides: Record<string, number>; noteZh: string }>
> = {
  24: { overrides: { "4s": 1, "3d": 5 }, noteZh: "3d⁵ 半充满结构能量更低（洪特规则特例）" },
  29: { overrides: { "4s": 1, "3d": 10 }, noteZh: "3d¹⁰ 全充满结构能量更低（洪特规则特例）" },
  41: { overrides: { "5s": 1, "4d": 4 }, noteZh: "4d 与 5s 能级接近，基态为 4d⁴ 5s¹" },
  42: { overrides: { "5s": 1, "4d": 5 }, noteZh: "4d⁵ 半充满结构更稳定" },
  44: { overrides: { "5s": 1, "4d": 7 }, noteZh: "4d 与 5s 电子排斥最小化，基态为 4d⁷ 5s¹" },
  45: { overrides: { "5s": 1, "4d": 8 }, noteZh: "4d⁸ 5s¹ 基态能量更低" },
  46: { overrides: { "5s": 0, "4d": 10 }, noteZh: "4d¹⁰ 全充满闭壳层，5s 轨道为空" },
  47: { overrides: { "5s": 1, "4d": 10 }, noteZh: "4d¹⁰ 全充满结构更稳定" },
  57: { overrides: { "4f": 0, "5d": 1 }, noteZh: "5d¹ 6s² 先进入 5d 轨道" },
  58: { overrides: { "4f": 1, "5d": 1 }, noteZh: "4f¹ 5d¹ 6s² 混合填充" },
  64: { overrides: { "4f": 7, "5d": 1 }, noteZh: "4f⁷ 半充满结构更稳定，第 8 个电子进入 5d" },
  78: { overrides: { "6s": 1, "5d": 9 }, noteZh: "5d⁹ 6s¹ 基态能量更低" },
  79: { overrides: { "6s": 1, "5d": 10 }, noteZh: "5d¹⁰ 全充满结构更稳定" },
  89: { overrides: { "5f": 0, "6d": 1 }, noteZh: "6d¹ 7s² 先进入 6d 轨道" },
  90: { overrides: { "5f": 0, "6d": 2 }, noteZh: "6d² 7s² 尚未进入 5f 轨道" },
  91: { overrides: { "5f": 2, "6d": 1 }, noteZh: "5f² 6d¹ 7s² 混合填充" },
  92: { overrides: { "5f": 3, "6d": 1 }, noteZh: "5f³ 6d¹ 7s² 混合填充" },
  93: { overrides: { "5f": 4, "6d": 1 }, noteZh: "5f⁴ 6d¹ 7s² 混合填充" },
  96: { overrides: { "5f": 7, "6d": 1 }, noteZh: "5f⁷ 半充满结构更稳定" },
  103: { overrides: { "6d": 0, "7p": 1 }, noteZh: "相对论效应使 7p¹ 能量低于 6d¹" },
};

const SUPERSCRIPT_DIGITS: Record<string, string> = {
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
};

function toSuperscript(n: number): string {
  return String(n)
    .split("")
    .map((d) => SUPERSCRIPT_DIGITS[d] ?? d)
    .join("");
}

const NOBLE_CORES: readonly { z: number; symbol: string }[] = [
  { z: 86, symbol: "Rn" },
  { z: 54, symbol: "Xe" },
  { z: 36, symbol: "Kr" },
  { z: 18, symbol: "Ar" },
  { z: 10, symbol: "Ne" },
  { z: 2, symbol: "He" },
];

/**
 * 基于构造原理（Aufbau）与洪特规则生成 1s–7p 电子轨道盒图及最后填入电子的四个量子数 (n, l, m, s)。
 */
export function buildOrbitalConfiguration(atomicNumber: number): OrbitalConfigurationResult {
  const z = Math.min(118, Math.max(1, Math.round(atomicNumber)));
  const counts: Record<string, number> = {};
  let remaining = z;

  for (const spec of AUFBAU_ORDER) {
    const cap = spec.orbitalCount * 2;
    const take = Math.min(remaining, cap);
    counts[spec.label] = take;
    remaining -= take;
  }

  const exception = AUFBAU_EXCEPTIONS[z];
  if (exception) {
    for (const [label, val] of Object.entries(exception.overrides)) {
      counts[label] = val;
    }
  }

  const subshells: SubshellOrbitalData[] = AUFBAU_ORDER.map((spec) => {
    const electrons = counts[spec.label] ?? 0;
    const boxes: OrbitalBoxState[] = [];
    for (let idx = 0; idx < spec.orbitalCount; idx += 1) {
      const m = -spec.l + idx;
      // 洪特规则：先以平行自旋（↑）分占各等价轨道，再以反平行自旋（↓）成对
      const up = idx < electrons;
      const down = idx + spec.orbitalCount < electrons;
      boxes.push({ m, up, down });
    }
    return {
      label: spec.label,
      n: spec.n,
      l: spec.l,
      orbitalCount: spec.orbitalCount,
      capacity: spec.orbitalCount * 2,
      electrons,
      boxes,
    };
  });

  // 查找按构造顺序最后有电子占据的能级（即最高能级电子）
  let lastSub = subshells[0];
  for (const sub of subshells) {
    if (sub.electrons > 0) {
      lastSub = sub;
    }
  }

  const eCount = Math.max(1, lastSub.electrons);
  const isSecondHalf = eCount > lastSub.orbitalCount;
  const boxIndex = isSecondHalf ? eCount - lastSub.orbitalCount - 1 : eCount - 1;
  const lastElectronQuantum: QuantumNumbers = {
    n: lastSub.n,
    l: lastSub.l,
    m: -lastSub.l + boxIndex,
    s: isSecondHalf ? "-1/2" : "+1/2",
  };

  // 按主量子数 n、角量子数 l 排序生成标准电子排布式
  const occupiedSorted = subshells
    .filter((s) => s.electrons > 0)
    .sort((a, b) => (a.n !== b.n ? a.n - b.n : a.l - b.l));

  const fullConfigStr = occupiedSorted
    .map((s) => `${s.label}${toSuperscript(s.electrons)}`)
    .join(" ");

  // 简化稀有气体实电子排布式
  const core = NOBLE_CORES.find((c) => z > c.z);
  let nobleGasConfigStr = fullConfigStr;
  if (core) {
    const coreCounts = buildCoreCounts(core.z);
    const valenceParts = occupiedSorted
      .filter((s) => (coreCounts[s.label] ?? 0) < s.electrons)
      .map((s) => `${s.label}${toSuperscript(s.electrons)}`);
    nobleGasConfigStr = `[${core.symbol}] ${valenceParts.join(" ")}`;
  }

  return {
    atomicNumber: z,
    subshells,
    lastSubshellLabel: lastSub.label,
    lastElectronQuantum,
    fullConfigStr,
    nobleGasConfigStr,
    isException: Boolean(exception),
    exceptionNoteZh: exception?.noteZh,
  };
}

function buildCoreCounts(z: number): Record<string, number> {
  const counts: Record<string, number> = {};
  let rem = z;
  for (const spec of AUFBAU_ORDER) {
    const take = Math.min(rem, spec.orbitalCount * 2);
    counts[spec.label] = take;
    rem -= take;
  }
  return counts;
}

/* ==========================================================================
 * 4. 化合物组合器匹配引擎
 * ========================================================================== */

/**
 * 匹配包含组合篮中全部已选元素的常见 K12 化合物。
 */
export function findMatchingCompounds(selectedSymbols: readonly string[]): K12CompoundInfo[] {
  const unique = Array.from(new Set(selectedSymbols.filter(Boolean)));
  if (unique.length === 0) {
    return [...K12_COMPOUNDS];
  }
  return K12_COMPOUNDS.filter((comp) =>
    unique.every((sym) => comp.elements.includes(sym)),
  ).sort((a, b) => a.elements.length - b.elements.length);
}

/**
 * 计算与当前组合篮能共同组成已知 K12 化合物的候选元素集合，用于在周期表中高亮提示。
 */
export function getCombinableElements(selectedSymbols: readonly string[]): Set<string> {
  const matches = findMatchingCompounds(selectedSymbols);
  const out = new Set<string>();
  for (const comp of matches) {
    for (const sym of comp.elements) {
      out.add(sym);
    }
  }
  return out;
}
