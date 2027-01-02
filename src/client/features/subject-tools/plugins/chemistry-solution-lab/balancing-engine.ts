/**
 * Tab 3 引擎：化学方程式配平与化学计量/过量反应物计算（对标 PhET Balancing & Reactants/Products/Leftovers）。
 */

export interface ReactionSpecies {
  formula: string;
  nameZh: string;
  /** 每个分子中各元素的原子个数 */
  atoms: Readonly<Record<string, number>>;
  /** 标准最简整数配平系数 */
  balancedCoeff: number;
  /** 视觉渲染球颜色 */
  colorHex: string;
}

export interface ChemicalReactionPreset {
  id: string;
  titleZh: string;
  conditionZh: string;
  categoryZh: "化合" | "分解" | "置换" | "复分解" | "氧化还原";
  reactants: readonly ReactionSpecies[];
  products: readonly ReactionSpecies[];
}

export const K12_REACTION_PRESETS: readonly ChemicalReactionPreset[] = [
  {
    id: "haber-ammonia",
    titleZh: "工业合成氨",
    conditionZh: "高温高压 / 催化剂",
    categoryZh: "化合",
    reactants: [
      { formula: "N₂", nameZh: "氮气", atoms: { N: 2 }, balancedCoeff: 1, colorHex: "#2b5b84" },
      { formula: "H₂", nameZh: "氢气", atoms: { H: 2 }, balancedCoeff: 3, colorHex: "#5b8a72" },
    ],
    products: [
      { formula: "NH₃", nameZh: "氨气", atoms: { N: 1, H: 3 }, balancedCoeff: 2, colorHex: "#d96b38" },
    ],
  },
  {
    id: "water-electrolysis",
    titleZh: "电解水制氢氧",
    conditionZh: "通电",
    categoryZh: "分解",
    reactants: [
      { formula: "H₂O", nameZh: "水", atoms: { H: 2, O: 1 }, balancedCoeff: 2, colorHex: "#2b5b84" },
    ],
    products: [
      { formula: "H₂", nameZh: "氢气", atoms: { H: 2 }, balancedCoeff: 2, colorHex: "#5b8a72" },
      { formula: "O₂", nameZh: "氧气", atoms: { O: 2 }, balancedCoeff: 1, colorHex: "#c94a3c" },
    ],
  },
  {
    id: "methane-combustion",
    titleZh: "甲烷完全燃烧",
    conditionZh: "点燃",
    categoryZh: "氧化还原",
    reactants: [
      { formula: "CH₄", nameZh: "甲烷", atoms: { C: 1, H: 4 }, balancedCoeff: 1, colorHex: "#5d534a" },
      { formula: "O₂", nameZh: "氧气", atoms: { O: 2 }, balancedCoeff: 2, colorHex: "#c94a3c" },
    ],
    products: [
      { formula: "CO₂", nameZh: "二氧化碳", atoms: { C: 1, O: 2 }, balancedCoeff: 1, colorHex: "#d96b38" },
      { formula: "H₂O", nameZh: "水", atoms: { H: 2, O: 1 }, balancedCoeff: 2, colorHex: "#2b5b84" },
    ],
  },
  {
    id: "iron-steam",
    titleZh: "铁与水蒸气反应",
    conditionZh: "高温",
    categoryZh: "置换",
    reactants: [
      { formula: "Fe", nameZh: "铁粉", atoms: { Fe: 1 }, balancedCoeff: 3, colorHex: "#6d5b4b" },
      { formula: "H₂O(g)", nameZh: "水蒸气", atoms: { H: 2, O: 1 }, balancedCoeff: 4, colorHex: "#2b5b84" },
    ],
    products: [
      { formula: "Fe₃O₄", nameZh: "四氧化三铁", atoms: { Fe: 3, O: 4 }, balancedCoeff: 1, colorHex: "#3a3530" },
      { formula: "H₂", nameZh: "氢气", atoms: { H: 2 }, balancedCoeff: 4, colorHex: "#5b8a72" },
    ],
  },
  {
    id: "kmno4-decomposition",
    titleZh: "高锰酸钾受热分解",
    conditionZh: "△（加热）",
    categoryZh: "分解",
    reactants: [
      { formula: "KMnO₄", nameZh: "高锰酸钾", atoms: { K: 1, Mn: 1, O: 4 }, balancedCoeff: 2, colorHex: "#7b3f8c" },
    ],
    products: [
      { formula: "K₂MnO₄", nameZh: "锰酸钾", atoms: { K: 2, Mn: 1, O: 4 }, balancedCoeff: 1, colorHex: "#2f7d4d" },
      { formula: "MnO₂", nameZh: "二氧化锰", atoms: { Mn: 1, O: 2 }, balancedCoeff: 1, colorHex: "#463f38" },
      { formula: "O₂", nameZh: "氧气", atoms: { O: 2 }, balancedCoeff: 1, colorHex: "#c94a3c" },
    ],
  },
  {
    id: "thermite-reaction",
    titleZh: "铝热反应（焊接钢轨）",
    conditionZh: "高温",
    categoryZh: "置换",
    reactants: [
      { formula: "Al", nameZh: "铝粉", atoms: { Al: 1 }, balancedCoeff: 2, colorHex: "#6f7d8c" },
      { formula: "Fe₂O₃", nameZh: "氧化铁", atoms: { Fe: 2, O: 3 }, balancedCoeff: 1, colorHex: "#b04832" },
    ],
    products: [
      { formula: "Al₂O₃", nameZh: "氧化铝", atoms: { Al: 2, O: 3 }, balancedCoeff: 1, colorHex: "#9b8c78" },
      { formula: "Fe", nameZh: "铁", atoms: { Fe: 1 }, balancedCoeff: 2, colorHex: "#4e463f" },
    ],
  },
  {
    id: "cu-conc-hno3",
    titleZh: "铜与浓硝酸反应",
    conditionZh: "常温",
    categoryZh: "氧化还原",
    reactants: [
      { formula: "Cu", nameZh: "铜", atoms: { Cu: 1 }, balancedCoeff: 1, colorHex: "#c46b3b" },
      { formula: "HNO₃(浓)", nameZh: "浓硝酸", atoms: { H: 1, N: 1, O: 3 }, balancedCoeff: 4, colorHex: "#2b5b84" },
    ],
    products: [
      { formula: "Cu(NO₃)₂", nameZh: "硝酸铜", atoms: { Cu: 1, N: 2, O: 6 }, balancedCoeff: 1, colorHex: "#1e78b4" },
      { formula: "NO₂", nameZh: "二氧化氮", atoms: { N: 1, O: 2 }, balancedCoeff: 2, colorHex: "#a84a2a" },
      { formula: "H₂O", nameZh: "水", atoms: { H: 2, O: 1 }, balancedCoeff: 2, colorHex: "#5b8a72" },
    ],
  },
  {
    id: "cu-dilute-hno3",
    titleZh: "铜与稀硝酸反应",
    conditionZh: "常温/微热",
    categoryZh: "氧化还原",
    reactants: [
      { formula: "Cu", nameZh: "铜", atoms: { Cu: 1 }, balancedCoeff: 3, colorHex: "#c46b3b" },
      { formula: "HNO₃(稀)", nameZh: "稀硝酸", atoms: { H: 1, N: 1, O: 3 }, balancedCoeff: 8, colorHex: "#2b5b84" },
    ],
    products: [
      { formula: "Cu(NO₃)₂", nameZh: "硝酸铜", atoms: { Cu: 1, N: 2, O: 6 }, balancedCoeff: 3, colorHex: "#1e78b4" },
      { formula: "NO", nameZh: "一氧化氮", atoms: { N: 1, O: 1 }, balancedCoeff: 2, colorHex: "#7b6c5c" },
      { formula: "H₂O", nameZh: "水", atoms: { H: 2, O: 1 }, balancedCoeff: 4, colorHex: "#5b8a72" },
    ],
  },
  {
    id: "kclo3-oxygen",
    titleZh: "氯酸钾催化制氧气",
    conditionZh: "MnO₂ / △",
    categoryZh: "分解",
    reactants: [
      { formula: "KClO₃", nameZh: "氯酸钾", atoms: { K: 1, Cl: 1, O: 3 }, balancedCoeff: 2, colorHex: "#2b5b84" },
    ],
    products: [
      { formula: "KCl", nameZh: "氯化钾", atoms: { K: 1, Cl: 1 }, balancedCoeff: 2, colorHex: "#5b8a72" },
      { formula: "O₂", nameZh: "氧气", atoms: { O: 2 }, balancedCoeff: 3, colorHex: "#c94a3c" },
    ],
  },
  {
    id: "h2o2-decomposition",
    titleZh: "过氧化氢催化分解",
    conditionZh: "MnO₂",
    categoryZh: "分解",
    reactants: [
      { formula: "H₂O₂", nameZh: "过氧化氢", atoms: { H: 2, O: 2 }, balancedCoeff: 2, colorHex: "#2b5b84" },
    ],
    products: [
      { formula: "H₂O", nameZh: "水", atoms: { H: 2, O: 1 }, balancedCoeff: 2, colorHex: "#5b8a72" },
      { formula: "O₂", nameZh: "氧气", atoms: { O: 2 }, balancedCoeff: 1, colorHex: "#c94a3c" },
    ],
  },
  {
    id: "fe-oxygen-combustion",
    titleZh: "铁丝在纯氧中燃烧",
    conditionZh: "点燃",
    categoryZh: "化合",
    reactants: [
      { formula: "Fe", nameZh: "铁", atoms: { Fe: 1 }, balancedCoeff: 3, colorHex: "#6d5b4b" },
      { formula: "O₂", nameZh: "氧气", atoms: { O: 2 }, balancedCoeff: 2, colorHex: "#c94a3c" },
    ],
    products: [
      { formula: "Fe₃O₄", nameZh: "四氧化三铁", atoms: { Fe: 3, O: 4 }, balancedCoeff: 1, colorHex: "#3a3530" },
    ],
  },
  {
    id: "mno2-hcl-chlorine",
    titleZh: "实验室制取氯气",
    conditionZh: "△（加热）",
    categoryZh: "氧化还原",
    reactants: [
      { formula: "MnO₂", nameZh: "二氧化锰", atoms: { Mn: 1, O: 2 }, balancedCoeff: 1, colorHex: "#463f38" },
      { formula: "HCl(浓)", nameZh: "浓盐酸", atoms: { H: 1, Cl: 1 }, balancedCoeff: 4, colorHex: "#2b5b84" },
    ],
    products: [
      { formula: "MnCl₂", nameZh: "氯化锰", atoms: { Mn: 1, Cl: 2 }, balancedCoeff: 1, colorHex: "#d96b38" },
      { formula: "Cl₂", nameZh: "氯气", atoms: { Cl: 2 }, balancedCoeff: 1, colorHex: "#6b8e23" },
      { formula: "H₂O", nameZh: "水", atoms: { H: 2, O: 1 }, balancedCoeff: 2, colorHex: "#5b8a72" },
    ],
  },
  {
    id: "caco3-hcl",
    titleZh: "碳酸钙与稀盐酸制 CO₂",
    conditionZh: "常温",
    categoryZh: "复分解",
    reactants: [
      { formula: "CaCO₃", nameZh: "碳酸钙", atoms: { Ca: 1, C: 1, O: 3 }, balancedCoeff: 1, colorHex: "#7b6c5c" },
      { formula: "HCl", nameZh: "稀盐酸", atoms: { H: 1, Cl: 1 }, balancedCoeff: 2, colorHex: "#2b5b84" },
    ],
    products: [
      { formula: "CaCl₂", nameZh: "氯化钙", atoms: { Ca: 1, Cl: 2 }, balancedCoeff: 1, colorHex: "#5b8a72" },
      { formula: "H₂O", nameZh: "水", atoms: { H: 2, O: 1 }, balancedCoeff: 1, colorHex: "#2b5b84" },
      { formula: "CO₂", nameZh: "二氧化碳", atoms: { C: 1, O: 2 }, balancedCoeff: 1, colorHex: "#d96b38" },
    ],
  },
  {
    id: "blast-furnace-iron",
    titleZh: "高炉炼铁（CO 还原氧化铁）",
    conditionZh: "高温",
    categoryZh: "氧化还原",
    reactants: [
      { formula: "Fe₂O₃", nameZh: "氧化铁", atoms: { Fe: 2, O: 3 }, balancedCoeff: 1, colorHex: "#b04832" },
      { formula: "CO", nameZh: "一氧化碳", atoms: { C: 1, O: 1 }, balancedCoeff: 3, colorHex: "#5d534a" },
    ],
    products: [
      { formula: "Fe", nameZh: "铁", atoms: { Fe: 1 }, balancedCoeff: 2, colorHex: "#4e463f" },
      { formula: "CO₂", nameZh: "二氧化碳", atoms: { C: 1, O: 2 }, balancedCoeff: 3, colorHex: "#d96b38" },
    ],
  },
];

export interface ElementAtomBalanceRow {
  element: string;
  leftCount: number;
  rightCount: number;
  balanced: boolean;
}

export interface EquationBalanceEvaluation {
  rows: ElementAtomBalanceRow[];
  isBalanced: boolean;
  isMinimalIntegerRatio: boolean;
  totalLeftAtoms: number;
  totalRightAtoms: number;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

/**
 * 依据用户调节的反应物/生成物化学计量数，实时判定各元素原子守恒及最简整数比。
 */
export function evaluateEquationBalance(
  reaction: ChemicalReactionPreset,
  reactantCoeffs: readonly number[],
  productCoeffs: readonly number[],
): EquationBalanceEvaluation {
  const leftCounts: Record<string, number> = {};
  const rightCounts: Record<string, number> = {};
  const elements = new Set<string>();

  reaction.reactants.forEach((sp, idx) => {
    const c = Math.max(0, Math.round(reactantCoeffs[idx] ?? 1));
    for (const [el, cnt] of Object.entries(sp.atoms)) {
      elements.add(el);
      leftCounts[el] = (leftCounts[el] ?? 0) + cnt * c;
    }
  });

  reaction.products.forEach((sp, idx) => {
    const c = Math.max(0, Math.round(productCoeffs[idx] ?? 1));
    for (const [el, cnt] of Object.entries(sp.atoms)) {
      elements.add(el);
      rightCounts[el] = (rightCounts[el] ?? 0) + cnt * c;
    }
  });

  const rows: ElementAtomBalanceRow[] = Array.from(elements).map((element) => {
    const leftCount = leftCounts[element] ?? 0;
    const rightCount = rightCounts[element] ?? 0;
    return {
      element,
      leftCount,
      rightCount,
      balanced: leftCount === rightCount && leftCount > 0,
    };
  });

  const allPositive =
    reaction.reactants.every((_, idx) => (reactantCoeffs[idx] ?? 0) > 0) &&
    reaction.products.every((_, idx) => (productCoeffs[idx] ?? 0) > 0);
  const isBalanced = allPositive && rows.length > 0 && rows.every((r) => r.balanced);

  const allCoeffs = [
    ...reaction.reactants.map((_, i) => Math.max(0, Math.round(reactantCoeffs[i] ?? 0))),
    ...reaction.products.map((_, i) => Math.max(0, Math.round(productCoeffs[i] ?? 0))),
  ];
  const commonDivisor = allCoeffs.reduce((acc, v) => gcd(acc, v), allCoeffs[0] ?? 1);
  const isMinimalIntegerRatio = isBalanced && commonDivisor === 1;

  const totalLeftAtoms = rows.reduce((s, r) => s + r.leftCount, 0);
  const totalRightAtoms = rows.reduce((s, r) => s + r.rightCount, 0);

  return {
    rows,
    isBalanced,
    isMinimalIntegerRatio,
    totalLeftAtoms,
    totalRightAtoms,
  };
}

/* ==========================================================================
 * 化学计量与限量/过量反应物求解器
 * ========================================================================== */

export interface StoichiometryReactantOutcome {
  formula: string;
  nameZh: string;
  initialMoles: number;
  consumedMoles: number;
  leftoverMoles: number;
  conversionPct: number;
  isLimiting: boolean;
  colorHex: string;
}

export interface StoichiometryProductOutcome {
  formula: string;
  nameZh: string;
  producedMoles: number;
  colorHex: string;
}

export interface StoichiometryResult {
  reactionExtentMol: number;
  reactants: StoichiometryReactantOutcome[];
  products: StoichiometryProductOutcome[];
  limitingFormulas: string[];
  exactStoichiometricMatch: boolean;
}

/**
 * 给定各反应物初始物质的量（mol），按配平化学方程式计算反应进度 ξ、限量反应物、生成物与剩余过量物。
 */
export function solveStoichiometry(
  reaction: ChemicalReactionPreset,
  initialReactantMoles: readonly number[],
): StoichiometryResult {
  const safeInitials = reaction.reactants.map((_, idx) =>
    Math.max(0, Number((initialReactantMoles[idx] ?? 0).toFixed(3))),
  );

  const extents = reaction.reactants.map(
    (sp, idx) => safeInitials[idx] / Math.max(1, sp.balancedCoeff),
  );
  const reactionExtentMol = extents.length > 0 ? Math.min(...extents) : 0;

  const reactants: StoichiometryReactantOutcome[] = reaction.reactants.map((sp, idx) => {
    const initialMoles = safeInitials[idx];
    const consumedMoles = Number((reactionExtentMol * sp.balancedCoeff).toFixed(3));
    const leftoverMoles = Number(Math.max(0, initialMoles - consumedMoles).toFixed(3));
    const conversionPct =
      initialMoles > 1e-9 ? Number(((consumedMoles / initialMoles) * 100).toFixed(1)) : 0;
    const isLimiting =
      reactionExtentMol > 0
        ? Math.abs(extents[idx] - reactionExtentMol) < 1e-6
        : initialMoles <= 1e-9;

    return {
      formula: sp.formula,
      nameZh: sp.nameZh,
      initialMoles,
      consumedMoles,
      leftoverMoles,
      conversionPct,
      isLimiting,
      colorHex: sp.colorHex,
    };
  });

  const products: StoichiometryProductOutcome[] = reaction.products.map((sp) => ({
    formula: sp.formula,
    nameZh: sp.nameZh,
    producedMoles: Number((reactionExtentMol * sp.balancedCoeff).toFixed(3)),
    colorHex: sp.colorHex,
  }));

  const limitingFormulas = reactants.filter((r) => r.isLimiting).map((r) => r.formula);
  const exactStoichiometricMatch =
    reactionExtentMol > 0 && reactants.every((r) => r.leftoverMoles < 1e-4);

  return {
    reactionExtentMol: Number(reactionExtentMol.toFixed(3)),
    reactants,
    products,
    limitingFormulas,
    exactStoichiometricMatch,
  };
}
