import { ELEMENT_BY_SYMBOL, type ChemicalElementInfo } from "./elements-data";

export interface FormulaElementBreakdown {
  symbol: string;
  nameZh: string;
  atomicNumber: number;
  count: number;
  atomicMass: number;
  subtotalMass: number;
  massPercent: number;
}

export type MolarMassResult =
  | {
      ok: true;
      normalizedFormula: string;
      totalMolarMass: number;
      totalAtomCount: number;
      breakdown: FormulaElementBreakdown[];
    }
  | {
      ok: false;
      error: string;
    };

const SUBSCRIPT_MAP: Record<string, string> = {
  "₀": "0",
  "₁": "1",
  "₂": "2",
  "₃": "3",
  "₄": "4",
  "₅": "5",
  "₆": "6",
  "₇": "7",
  "₈": "8",
  "₉": "9",
};

function normalizeFormulaInput(raw: string): string {
  return raw
    .trim()
    .replace(/[₀-₉]/g, (ch) => SUBSCRIPT_MAP[ch] ?? ch)
    .replace(/\s+/g, "")
    .replace(/[•∙⋅*]/g, "·")
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/【/g, "[")
    .replace(/】/g, "]");
}

function parseSingleSegment(segment: string): Record<string, number> {
  if (!segment) {
    throw new Error("结晶水或连接段不能为空");
  }

  let i = 0;
  const len = segment.length;

  // 允许段前计量系数（如 5H2O 中的 5）
  let leadingCoeff = 1;
  if (i < len && /[0-9]/.test(segment[i])) {
    let numStr = "";
    while (i < len && /[0-9]/.test(segment[i])) {
      numStr += segment[i];
      i += 1;
    }
    const parsedCoeff = Number.parseInt(numStr, 10);
    if (!Number.isFinite(parsedCoeff) || parsedCoeff <= 0 || parsedCoeff > 1000) {
      throw new Error(`无效的前导系数「${numStr}」`);
    }
    leadingCoeff = parsedCoeff;
    if (i >= len) {
      throw new Error(`前导系数「${numStr}」后缺少化学式`);
    }
  }

  const readNumber = (): number => {
    let numStr = "";
    while (i < len && /[0-9]/.test(segment[i])) {
      numStr += segment[i];
      i += 1;
    }
    if (!numStr) return 1;
    const val = Number.parseInt(numStr, 10);
    if (!Number.isFinite(val) || val <= 0 || val > 10000) {
      throw new Error(`无效的原子个数「${numStr}」`);
    }
    return val;
  };

  const stack: Array<{ counts: Record<string, number>; openBracket: string | null }> = [
    { counts: {}, openBracket: null },
  ];

  const addCounts = (target: Record<string, number>, sym: string, count: number) => {
    target[sym] = (target[sym] ?? 0) + count;
  };

  while (i < len) {
    const ch = segment[i];
    if (ch === "(" || ch === "[") {
      stack.push({ counts: {}, openBracket: ch });
      i += 1;
      continue;
    }
    if (ch === ")" || ch === "]") {
      if (stack.length <= 1) {
        throw new Error(`多余的右括号「${ch}」`);
      }
      const top = stack.pop()!;
      const expected = top.openBracket === "(" ? ")" : "]";
      if (ch !== expected) {
        throw new Error(`括号不匹配：期待「${expected}」但遇到「${ch}」`);
      }
      i += 1;
      const multiplier = readNumber();
      const parent = stack[stack.length - 1].counts;
      for (const [sym, cnt] of Object.entries(top.counts)) {
        addCounts(parent, sym, cnt * multiplier);
      }
      continue;
    }
    if (/[A-Z]/.test(ch)) {
      let sym = ch;
      i += 1;
      while (i < len && /[a-z]/.test(segment[i])) {
        sym += segment[i];
        i += 1;
      }
      if (!ELEMENT_BY_SYMBOL.has(sym)) {
        throw new Error(`未识别的元素符号「${sym}」`);
      }
      const count = readNumber();
      addCounts(stack[stack.length - 1].counts, sym, count);
      continue;
    }
    throw new Error(`无法识别的字符「${ch}」（元素符号首字母需大写，如 Na、Cl）`);
  }

  if (stack.length > 1) {
    throw new Error("化学式存在未闭合的括号");
  }

  const result: Record<string, number> = {};
  for (const [sym, cnt] of Object.entries(stack[0].counts)) {
    result[sym] = cnt * leadingCoeff;
  }
  return result;
}

/**
 * 解析化学式为元素计数映射（支持括号、方括号与结晶水，如 H2SO4、Ca(OH)2、Al2(SO4)3、CuSO4·5H2O）。
 */
export function parseChemicalFormula(
  formula: string,
): { ok: true; counts: Record<string, number>; normalized: string } | { ok: false; error: string } {
  const normalized = normalizeFormulaInput(formula);
  if (!normalized) {
    return { ok: false, error: "请输入化学式（如 H2SO4、Ca(OH)2、CuSO4·5H2O）" };
  }
  if (normalized.length > 120) {
    return { ok: false, error: "化学式长度不能超过 120 个字符" };
  }

  // 同时支持 "·" 与 "." 作为结晶水连接符（仅在不构成小数时拆分）
  const segments = normalized.split(/[·.]/);
  const totalCounts: Record<string, number> = {};

  try {
    for (const seg of segments) {
      const segCounts = parseSingleSegment(seg);
      for (const [sym, cnt] of Object.entries(segCounts)) {
        totalCounts[sym] = (totalCounts[sym] ?? 0) + cnt;
      }
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "化学式解析失败",
    };
  }

  if (Object.keys(totalCounts).length === 0) {
    return { ok: false, error: "化学式中未包含有效元素" };
  }

  return { ok: true, counts: totalCounts, normalized };
}

/**
 * 实时计算化学式的摩尔质量（g/mol）与各元素质量分数百分比。
 */
export function calculateMolarMass(formula: string): MolarMassResult {
  const parsed = parseChemicalFormula(formula);
  if (!parsed.ok) return parsed;

  const entries: Array<{ el: ChemicalElementInfo; count: number; subtotalMass: number }> = [];
  let totalMolarMass = 0;
  let totalAtomCount = 0;

  for (const [symbol, count] of Object.entries(parsed.counts)) {
    const el = ELEMENT_BY_SYMBOL.get(symbol);
    if (!el) {
      return { ok: false, error: `未找到元素「${symbol}」的相对原子质量` };
    }
    const subtotalMass = el.atomicMassValue * count;
    totalMolarMass += subtotalMass;
    totalAtomCount += count;
    entries.push({ el, count, subtotalMass });
  }

  const breakdown: FormulaElementBreakdown[] = entries
    .map(({ el, count, subtotalMass }) => ({
      symbol: el.symbol,
      nameZh: el.nameZh,
      atomicNumber: el.atomicNumber,
      count,
      atomicMass: el.atomicMassValue,
      subtotalMass: Number(subtotalMass.toFixed(4)),
      massPercent:
        totalMolarMass > 0 ? Number(((subtotalMass / totalMolarMass) * 100).toFixed(2)) : 0,
    }))
    .sort((a, b) => b.massPercent - a.massPercent);

  return {
    ok: true,
    normalizedFormula: parsed.normalized,
    totalMolarMass: Number(totalMolarMass.toFixed(3)),
    totalAtomCount,
    breakdown,
  };
}

export const COMMON_FORMULA_PRESETS: readonly { formula: string; labelZh: string }[] = [
  { formula: "H2O", labelZh: "水" },
  { formula: "H2SO4", labelZh: "硫酸" },
  { formula: "Ca(OH)2", labelZh: "氢氧化钙" },
  { formula: "Al2(SO4)3", labelZh: "硫酸铝" },
  { formula: "CuSO4·5H2O", labelZh: "胆矾" },
  { formula: "NaHCO3", labelZh: "小苏打" },
];
