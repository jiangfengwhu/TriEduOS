import type {
  DnaBase,
  DnaMutationKind,
  EnzymeInhibitorType,
  GeneticsCrossMode,
  MicroscopeObjectiveMag,
  MicroscopeSpecimenId,
  SolutionTonicity,
} from "../../types";

/* ==========================================================================
 * Tab 1：虚拟光学显微镜与动植物细胞结构引擎
 * ========================================================================== */

export interface OrganelleInfo {
  id: string;
  name: string;
  englishName: string;
  presentIn: readonly MicroscopeSpecimenId[];
  structure: string;
  functionSummary: string;
}

export const ORGANELLE_CATALOG: readonly OrganelleInfo[] = [
  {
    id: "nucleus",
    name: "细胞核",
    englishName: "Nucleus",
    presentIn: ["animal", "plant", "onion-plasmolysis"],
    structure: "由双层核膜、核仁与染色质组成，核孔控制大分子进出。",
    functionSummary: "遗传信息库，是细胞代谢和遗传的控制中心。",
  },
  {
    id: "mitochondria",
    name: "线粒体",
    englishName: "Mitochondrion",
    presentIn: ["animal", "plant", "onion-plasmolysis"],
    structure: "双层膜结构，内膜向内折叠形成嵴，基质含少量 DNA 与核糖体。",
    functionSummary: "有氧呼吸的主要场所，被称为细胞的“动力车间”。",
  },
  {
    id: "chloroplast",
    name: "叶绿体",
    englishName: "Chloroplast",
    presentIn: ["plant"],
    structure: "双层膜包裹，内部含基粒（类囊体堆叠，分布叶绿素）与基质。",
    functionSummary: "绿色植物进行光合作用的场所，将光能转化为化学能。",
  },
  {
    id: "golgi",
    name: "高尔基体",
    englishName: "Golgi Apparatus",
    presentIn: ["animal", "plant", "onion-plasmolysis"],
    structure: "由单层膜围成的扁平囊泡与小泡堆叠而成。",
    functionSummary: "对来自内质网的蛋白质进行加工、分类与包装；植物中参与细胞壁形成。",
  },
  {
    id: "er",
    name: "内质网",
    englishName: "Endoplasmic Reticulum",
    presentIn: ["animal", "plant", "onion-plasmolysis"],
    structure: "由单层膜连接而成的网状管道系统，分粗面与滑面两类。",
    functionSummary: "蛋白质合成加工及脂质合成的“车间”。",
  },
  {
    id: "vacuole",
    name: "液泡",
    englishName: "Central Vacuole",
    presentIn: ["plant", "onion-plasmolysis"],
    structure: "单层液泡膜包裹细胞液，含色素、糖类、无机盐与有机酸。",
    functionSummary: "调节植物细胞渗透压、维持细胞膨压与形态，质壁分离时显著收缩。",
  },
  {
    id: "ribosome",
    name: "核糖体",
    englishName: "Ribosome",
    presentIn: ["animal", "plant", "bacteria", "onion-plasmolysis"],
    structure: "无膜结构，由 rRNA 与蛋白质构成的大小亚基组成。",
    functionSummary: "“生产蛋白质的机器”，按 mRNA 密码子合成多肽链。",
  },
  {
    id: "cell-wall",
    name: "细胞壁",
    englishName: "Cell Wall",
    presentIn: ["plant", "bacteria", "onion-plasmolysis"],
    structure: "植物以纤维素和果胶为主，原核细菌主要成分为肽聚糖。",
    functionSummary: "对细胞起机械支持和保护作用，具有全透性。",
  },
];

export interface MicroscopeOpticalMetrics {
  eyepieceMag: number;
  totalMagnification: number;
  /** 清晰度评分 0~100（100 最锐利） */
  sharpnessScore: number;
  /** SVG 高斯模糊半径 px（0 = 完全清晰） */
  blurPx: number;
  /** 视野缩放倍率 */
  viewportScale: number;
  /** 质壁分离液泡收缩比例（0.45 ~ 1.05） */
  protoplastScale: number;
  tonicityNote: string;
}

/**
 * 计算显微镜光学总倍率、准焦螺旋模糊度与质壁分离状态。
 * 目镜固定 10×；理想焦平面随物镜倍率微调（高倍镜景深更浅）。
 */
export function computeMicroscopeOptics(params: {
  specimenId: MicroscopeSpecimenId;
  objectiveMag: MicroscopeObjectiveMag;
  coarseFocus: number;
  fineFocus: number;
  solutionTonicity: SolutionTonicity;
}): MicroscopeOpticalMetrics {
  const eyepieceMag = 10;
  const totalMagnification = eyepieceMag * params.objectiveMag;

  // 目标清晰焦点在 coarse=50, fine=50 附近
  const coarseErr = Math.abs(params.coarseFocus - 50);
  const fineErr = Math.abs(params.fineFocus - 50);
  const depthSensitivity = params.objectiveMag >= 40 ? 1.45 : 0.85;
  const combinedErr = (coarseErr * 0.14 + fineErr * 0.03) * depthSensitivity;
  const blurPx = Math.min(8, Number(combinedErr.toFixed(2)));
  const sharpnessScore = Math.max(0, Math.round(100 - (blurPx / 8) * 100));

  const scaleMap: Record<MicroscopeObjectiveMag, number> = {
    4: 0.65,
    10: 0.85,
    40: 1.05,
    100: 1.32,
  };

  let protoplastScale = 1.0;
  let tonicityNote = "等渗溶液：水分子进出细胞动态平衡，原生质层紧贴细胞壁。";
  if (params.solutionTonicity === "hypertonic") {
    protoplastScale = 0.64;
    tonicityNote = "高渗溶液（如 0.3 g/mL 蔗糖）：细胞失水，液泡明显缩小、紫色加深，发生质壁分离！";
  } else if (params.solutionTonicity === "hypotonic") {
    protoplastScale = 1.02;
    tonicityNote = "低渗溶液（清水）：细胞吸水膨胀，液泡饱满；受细胞壁保护不会涨破。";
  }

  return {
    eyepieceMag,
    totalMagnification,
    sharpnessScore,
    blurPx,
    viewportScale: scaleMap[params.objectiveMag],
    protoplastScale,
    tonicityNote,
  };
}

/* ==========================================================================
 * Tab 2：孟德尔遗传定律与庞氏方格（Punnett Square）引擎
 * ========================================================================== */

export interface PunnettCell {
  row: number;
  col: number;
  gamete1: string;
  gamete2: string;
  genotype: string;
  phenotype: string;
}

export interface RatioItem {
  label: string;
  count: number;
  ratioPercent: number;
}

export interface PunnettResult {
  mode: GeneticsCrossMode;
  gametes1: string[];
  gametes2: string[];
  cells: PunnettCell[];
  genotypeRatios: RatioItem[];
  phenotypeRatios: RatioItem[];
}

export const GENETICS_PRESET_PARENTS: Record<GeneticsCrossMode, readonly string[]> = {
  monohybrid: ["AA", "Aa", "aa"],
  abo: ["IAIA", "IAi", "IBIB", "IBi", "IAIB", "ii"],
  dihybrid: ["YYRR", "YYRr", "YyRR", "YyRr", "Yyrr", "yyRr", "yyrr"],
};

function parseAboAlleles(genotype: string): [string, string] {
  const cleaned = genotype.trim();
  const tokens: string[] = [];
  for (let i = 0; i < cleaned.length; i += 1) {
    if (cleaned[i] === "I" && (cleaned[i + 1] === "A" || cleaned[i + 1] === "B")) {
      tokens.push(`I${cleaned[i + 1]}`);
      i += 1;
    } else if (cleaned[i] === "i") {
      tokens.push("i");
    }
  }
  if (tokens.length === 2) return [tokens[0], tokens[1]];
  return ["IA", "i"];
}

function normalizeAboGenotype(a: string, b: string): string {
  const order = (x: string) => (x === "IA" ? 0 : x === "IB" ? 1 : 2);
  return order(a) <= order(b) ? `${a}${b}` : `${b}${a}`;
}

function getAboPhenotype(genotype: string): string {
  const hasA = genotype.includes("IA");
  const hasB = genotype.includes("IB");
  if (hasA && hasB) return "AB 型血";
  if (hasA) return "A 型血";
  if (hasB) return "B 型血";
  return "O 型血";
}

function normalizeSingleLocus(a: string, b: string): string {
  const aUpper = a === a.toUpperCase();
  const bUpper = b === b.toUpperCase();
  if (aUpper && !bUpper) return `${a}${b}`;
  if (!aUpper && bUpper) return `${b}${a}`;
  return a <= b ? `${a}${b}` : `${b}${a}`;
}

function extractGametes(mode: GeneticsCrossMode, genotype: string): string[] {
  if (mode === "abo") {
    const [a1, a2] = parseAboAlleles(genotype);
    return [a1, a2];
  }
  if (mode === "dihybrid") {
    const g = genotype.length >= 4 ? genotype.slice(0, 4) : "YyRr";
    const y1 = g[0];
    const y2 = g[1];
    const r1 = g[2];
    const r2 = g[3];
    return [`${y1}${r1}`, `${y1}${r2}`, `${y2}${r1}`, `${y2}${r2}`];
  }
  const g = genotype.length >= 2 ? genotype.slice(0, 2) : "Aa";
  return [g[0], g[1]];
}

/**
 * 构建完整庞氏方格，并统计基因型比例与表现型比例。
 */
export function buildPunnettSquare(
  mode: GeneticsCrossMode,
  parent1Genotype: string,
  parent2Genotype: string,
): PunnettResult {
  const gametes1 = extractGametes(mode, parent1Genotype);
  const gametes2 = extractGametes(mode, parent2Genotype);
  const cells: PunnettCell[] = [];
  const genoCounts = new Map<string, number>();
  const phenoCounts = new Map<string, number>();

  gametes1.forEach((g1, row) => {
    gametes2.forEach((g2, col) => {
      let genotype = "";
      let phenotype = "";
      if (mode === "abo") {
        genotype = normalizeAboGenotype(g1, g2);
        phenotype = getAboPhenotype(genotype);
      } else if (mode === "dihybrid") {
        const locus1 = normalizeSingleLocus(g1[0], g2[0]);
        const locus2 = normalizeSingleLocus(g1[1], g2[1]);
        genotype = `${locus1}${locus2}`;
        const yellow = locus1.includes("Y");
        const round = locus2.includes("R");
        phenotype = `${yellow ? "黄色" : "绿色"}${round ? "圆粒" : "皱粒"}`;
      } else {
        genotype = normalizeSingleLocus(g1, g2);
        phenotype = genotype.includes("A") ? "高茎（显性）" : "矮茎（隐性）";
      }

      cells.push({ row, col, gamete1: g1, gamete2: g2, genotype, phenotype });
      genoCounts.set(genotype, (genoCounts.get(genotype) ?? 0) + 1);
      phenoCounts.set(phenotype, (phenoCounts.get(phenotype) ?? 0) + 1);
    });
  });

  const total = cells.length || 1;
  const toRatios = (map: Map<string, number>): RatioItem[] =>
    Array.from(map.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([label, count]) => ({
        label,
        count,
        ratioPercent: Number(((count / total) * 100).toFixed(2)),
      }));

  return {
    mode,
    gametes1,
    gametes2,
    cells,
    genotypeRatios: toRatios(genoCounts),
    phenotypeRatios: toRatios(phenoCounts),
  };
}

/**
 * 模拟随机杂交 N 次（如 100 / 1000 次），用于与理论表现型比例柱状图对比。
 */
export function simulateGeneticCrossTrials(
  punnett: PunnettResult,
  trials: number,
  rng: () => number = Math.random,
): RatioItem[] {
  const counts = new Map<string, number>();
  for (const item of punnett.phenotypeRatios) {
    counts.set(item.label, 0);
  }
  const n = Math.max(1, Math.round(trials));
  const cellLen = punnett.cells.length;
  for (let i = 0; i < n; i += 1) {
    const pick = punnett.cells[Math.floor(rng() * cellLen) % cellLen];
    counts.set(pick.phenotype, (counts.get(pick.phenotype) ?? 0) + 1);
  }
  return Array.from(counts.entries()).map(([label, count]) => ({
    label,
    count,
    ratioPercent: Number(((count / n) * 100).toFixed(2)),
  }));
}

/* ==========================================================================
 * Tab 3：DNA 双螺旋复制、转录与 64 密码子翻译实验室引擎
 * ========================================================================== */

export interface AminoAcidInfo {
  code3: string;
  zhName: string;
  isStart?: boolean;
  isStop?: boolean;
}

/** 完整标准遗传密码表（64 种三联体密码子） */
export const CODON_TABLE: Readonly<Record<string, AminoAcidInfo>> = {
  UUU: { code3: "Phe", zhName: "苯丙氨酸" },
  UUC: { code3: "Phe", zhName: "苯丙氨酸" },
  UUA: { code3: "Leu", zhName: "亮氨酸" },
  UUG: { code3: "Leu", zhName: "亮氨酸" },
  CUU: { code3: "Leu", zhName: "亮氨酸" },
  CUC: { code3: "Leu", zhName: "亮氨酸" },
  CUA: { code3: "Leu", zhName: "亮氨酸" },
  CUG: { code3: "Leu", zhName: "亮氨酸" },
  AUU: { code3: "Ile", zhName: "异亮氨酸" },
  AUC: { code3: "Ile", zhName: "异亮氨酸" },
  AUA: { code3: "Ile", zhName: "异亮氨酸" },
  AUG: { code3: "Met", zhName: "甲硫氨酸(起始)", isStart: true },
  GUU: { code3: "Val", zhName: "缬氨酸" },
  GUC: { code3: "Val", zhName: "缬氨酸" },
  GUA: { code3: "Val", zhName: "缬氨酸" },
  GUG: { code3: "Val", zhName: "缬氨酸" },
  UCU: { code3: "Ser", zhName: "丝氨酸" },
  UCC: { code3: "Ser", zhName: "丝氨酸" },
  UCA: { code3: "Ser", zhName: "丝氨酸" },
  UCG: { code3: "Ser", zhName: "丝氨酸" },
  CCU: { code3: "Pro", zhName: "脯氨酸" },
  CCC: { code3: "Pro", zhName: "脯氨酸" },
  CCA: { code3: "Pro", zhName: "脯氨酸" },
  CCG: { code3: "Pro", zhName: "脯氨酸" },
  ACU: { code3: "Thr", zhName: "苏氨酸" },
  ACC: { code3: "Thr", zhName: "苏氨酸" },
  ACA: { code3: "Thr", zhName: "苏氨酸" },
  ACG: { code3: "Thr", zhName: "苏氨酸" },
  GCU: { code3: "Ala", zhName: "丙氨酸" },
  GCC: { code3: "Ala", zhName: "丙氨酸" },
  GCA: { code3: "Ala", zhName: "丙氨酸" },
  GCG: { code3: "Ala", zhName: "丙氨酸" },
  UAU: { code3: "Tyr", zhName: "酪氨酸" },
  UAC: { code3: "Tyr", zhName: "酪氨酸" },
  UAA: { code3: "STOP", zhName: "终止密码子", isStop: true },
  UAG: { code3: "STOP", zhName: "终止密码子", isStop: true },
  CAU: { code3: "His", zhName: "组氨酸" },
  CAC: { code3: "His", zhName: "组氨酸" },
  CAA: { code3: "Gln", zhName: "谷氨酰胺" },
  CAG: { code3: "Gln", zhName: "谷氨酰胺" },
  AAU: { code3: "Asn", zhName: "天冬酰胺" },
  AAC: { code3: "Asn", zhName: "天冬酰胺" },
  AAA: { code3: "Lys", zhName: "赖氨酸" },
  AAG: { code3: "Lys", zhName: "赖氨酸" },
  GAU: { code3: "Asp", zhName: "天冬氨酸" },
  GAC: { code3: "Asp", zhName: "天冬氨酸" },
  GAA: { code3: "Glu", zhName: "谷氨酸" },
  GAG: { code3: "Glu", zhName: "谷氨酸" },
  UGU: { code3: "Cys", zhName: "半胱氨酸" },
  UGC: { code3: "Cys", zhName: "半胱氨酸" },
  UGA: { code3: "STOP", zhName: "终止密码子", isStop: true },
  UGG: { code3: "Trp", zhName: "色氨酸" },
  CGU: { code3: "Arg", zhName: "精氨酸" },
  CGC: { code3: "Arg", zhName: "精氨酸" },
  CGA: { code3: "Arg", zhName: "精氨酸" },
  CGG: { code3: "Arg", zhName: "精氨酸" },
  AGU: { code3: "Ser", zhName: "丝氨酸" },
  AGC: { code3: "Ser", zhName: "丝氨酸" },
  AGA: { code3: "Arg", zhName: "精氨酸" },
  AGG: { code3: "Arg", zhName: "精氨酸" },
  GGU: { code3: "Gly", zhName: "甘氨酸" },
  GGC: { code3: "Gly", zhName: "甘氨酸" },
  GGA: { code3: "Gly", zhName: "甘氨酸" },
  GGG: { code3: "Gly", zhName: "甘氨酸" },
};

export interface DnaBasePairItem {
  index: number;
  templateBase: DnaBase;
  complementBase: DnaBase;
  mrnaBase: "A" | "U" | "C" | "G";
  hydrogenBonds: 2 | 3;
}

export interface TranslatedCodonItem {
  codonIndex: number;
  codon: string;
  aminoAcid: AminoAcidInfo;
}

export type MutationEffectClass =
  | "none"
  | "synonymous"
  | "missense"
  | "nonsense"
  | "frameshift";

export const MUTATION_EFFECT_LABELS_ZH: Readonly<Record<MutationEffectClass | "silent", string>> = {
  none: "无突变",
  synonymous: "同义突变",
  silent: "同义突变",
  missense: "错义突变",
  nonsense: "无义突变",
  frameshift: "移码突变",
};

/**
 * 将基因突变判定枚举映射为规范简体中文标签。
 */
export function formatMutationEffectZh(effect: MutationEffectClass | "silent" | string): string {
  return (
    MUTATION_EFFECT_LABELS_ZH[effect as MutationEffectClass | "silent"] ??
    "无突变"
  );
}

export interface DnaCentralDogmaResult {
  cleanTemplate: string;
  mutatedTemplate: string;
  complementStrand: string;
  mrnaStrand: string;
  basePairs: DnaBasePairItem[];
  wildTypeCodons: TranslatedCodonItem[];
  mutatedCodons: TranslatedCodonItem[];
  wildTypeProtein: string[];
  mutatedProtein: string[];
  mutationEffect: MutationEffectClass;
  mutationSummaryZh: string;
}

const COMPLEMENT_DNA: Record<DnaBase, DnaBase> = { A: "T", T: "A", C: "G", G: "C" };
const TRANSCRIBE_RNA: Record<DnaBase, "A" | "U" | "C" | "G"> = { A: "U", T: "A", C: "G", G: "C" };

export function transcribeDnaTemplateToMrna(template: string): string {
  const clean = template.toUpperCase().replace(/[^ATCG]/g, "");
  let out = "";
  for (const ch of clean) {
    out += TRANSCRIBE_RNA[ch as DnaBase];
  }
  return out;
}

export function translateMrnaToCodons(mrna: string): {
  codons: TranslatedCodonItem[];
  protein: string[];
} {
  const codons: TranslatedCodonItem[] = [];
  const protein: string[] = [];
  let started = false;
  let stopped = false;

  for (let i = 0; i + 2 < mrna.length; i += 3) {
    const triplet = mrna.slice(i, i + 3);
    const info = CODON_TABLE[triplet] ?? { code3: "???", zhName: "未知" };
    codons.push({ codonIndex: Math.floor(i / 3), codon: triplet, aminoAcid: info });
    if (!started && info.isStart) {
      started = true;
    }
    if (started && !stopped) {
      if (info.isStop) {
        stopped = true;
      } else {
        protein.push(info.code3);
      }
    }
  }

  // 若序列不含 AUG 起始密码子，则从首个三联体直接译读直至终止密码子，便于教学展示
  if (!started) {
    for (const c of codons) {
      if (c.aminoAcid.isStop) break;
      protein.push(c.aminoAcid.code3);
    }
  }

  return { codons, protein };
}

/**
 * 执行中心法则全流程（DNA 复制互补链、转录 mRNA、翻译多肽）与点突变效应分析。
 */
export function analyzeDnaCentralDogma(params: {
  templateStrand: string;
  mutationKind: DnaMutationKind;
  mutationIndex: number;
  mutationBase: DnaBase;
}): DnaCentralDogmaResult {
  const cleanTemplate = params.templateStrand.toUpperCase().replace(/[^ATCG]/g, "") || "TACGGACTACCGATT";
  const idx = Math.max(0, Math.min(cleanTemplate.length - 1, Math.floor(params.mutationIndex)));

  let mutatedTemplate = cleanTemplate;
  if (params.mutationKind === "substitution") {
    mutatedTemplate =
      cleanTemplate.slice(0, idx) + params.mutationBase + cleanTemplate.slice(idx + 1);
  } else if (params.mutationKind === "insertion") {
    mutatedTemplate =
      cleanTemplate.slice(0, idx) + params.mutationBase + cleanTemplate.slice(idx);
  } else if (params.mutationKind === "deletion" && cleanTemplate.length > 3) {
    mutatedTemplate = cleanTemplate.slice(0, idx) + cleanTemplate.slice(idx + 1);
  }

  const basePairs: DnaBasePairItem[] = [];
  let complementStrand = "";
  let mrnaStrand = "";
  for (let i = 0; i < mutatedTemplate.length; i += 1) {
    const t = mutatedTemplate[i] as DnaBase;
    const c = COMPLEMENT_DNA[t];
    const r = TRANSCRIBE_RNA[t];
    complementStrand += c;
    mrnaStrand += r;
    basePairs.push({
      index: i,
      templateBase: t,
      complementBase: c,
      mrnaBase: r,
      hydrogenBonds: t === "A" || t === "T" ? 2 : 3,
    });
  }

  const wildMrna = transcribeDnaTemplateToMrna(cleanTemplate);
  const wild = translateMrnaToCodons(wildMrna);
  const mut = translateMrnaToCodons(mrnaStrand);

  let mutationEffect: MutationEffectClass = "none";
  let mutationSummaryZh = "当前为野生型序列，未引入点突变。";

  if (params.mutationKind === "insertion" || params.mutationKind === "deletion") {
    mutationEffect = "frameshift";
    mutationSummaryZh = `第 ${idx + 1} 位发生${params.mutationKind === "insertion" ? "碱基插入" : "碱基缺失"}，导致阅读框整体移动（移码突变），下游氨基酸序列大幅改变！`;
  } else if (params.mutationKind === "substitution") {
    if (mutatedTemplate === cleanTemplate) {
      mutationEffect = "none";
      mutationSummaryZh = "替换碱基与原碱基相同，序列未发生变化。";
    } else if (mut.protein.length < wild.protein.length) {
      mutationEffect = "nonsense";
      mutationSummaryZh = `第 ${idx + 1} 位替换提前产生终止密码子（无义突变），肽链由 ${wild.protein.length} 截短至 ${mut.protein.length} 个氨基酸！`;
    } else if (mut.protein.join("-") === wild.protein.join("-")) {
      mutationEffect = "synonymous";
      mutationSummaryZh = "同义突变（密码子简并性）：mRNA 碱基改变但编码的氨基酸完全不变。";
    } else {
      mutationEffect = "missense";
      mutationSummaryZh = "错义突变：单个碱基替换导致对应位置编码的氨基酸发生改变。";
    }
  }

  return {
    cleanTemplate,
    mutatedTemplate,
    complementStrand,
    mrnaStrand,
    basePairs,
    wildTypeCodons: wild.codons,
    mutatedCodons: mut.codons,
    wildTypeProtein: wild.protein,
    mutatedProtein: mut.protein,
    mutationEffect,
    mutationSummaryZh,
  };
}

/* ==========================================================================
 * Tab 4：酶促反应动力学与光合/呼吸作用速率曲线引擎
 * ========================================================================== */

export interface EnzymeKineticsResult {
  /** 当前相对反应速率 (0~100) */
  currentRate: number;
  /** 是否进入高温变性失活区 */
  isDenatured: boolean;
  /** 温度因子 (0~1) */
  tempFactor: number;
  /** pH 因子 (0~1) */
  phFactor: number;
  /** 有效 Vmax */
  effectiveVmax: number;
  /** 有效 Km */
  effectiveKm: number;
  /** 速率-底物浓度曲线采样 */
  substrateCurve: Array<{ s: number; rate: number }>;
  /** 速率-温度曲线采样 */
  temperatureCurve: Array<{ tempC: number; rate: number; denatured: boolean }>;
}

/**
 * 计算酶促反应米氏方程速率、抑制剂效应及温度/pH 变性失活。
 */
export function solveEnzymeKinetics(params: {
  temperatureC: number;
  pH: number;
  substrateConc: number;
  inhibitor: EnzymeInhibitorType;
}): EnzymeKineticsResult {
  const baseVmax = 100;
  const baseKm = 20;

  // 温度活性：最适 37°C，高于 55°C 迅速变性失活
  const calcTempFactor = (t: number): number => {
    if (t <= 37) {
      return Math.exp(-Math.pow((t - 37) / 22, 2));
    }
    if (t >= 68) return 0;
    return Math.exp(-Math.pow((t - 37) / 11, 2));
  };

  // pH 活性：最适 pH = 7.0
  const phFactor = Math.exp(-Math.pow((params.pH - 7.0) / 2.2, 2));
  const tempFactor = calcTempFactor(params.temperatureC);
  const isDenatured = params.temperatureC >= 55;

  const effectiveKm = params.inhibitor === "competitive" ? baseKm * 2.4 : baseKm;
  const inhibitorVmaxScale = params.inhibitor === "noncompetitive" ? 0.52 : 1.0;
  const effectiveVmax = baseVmax * inhibitorVmaxScale * tempFactor * phFactor;

  const calcRate = (s: number, vmax: number, km: number) =>
    s <= 0 ? 0 : (vmax * s) / (km + s);

  const currentRate = calcRate(params.substrateConc, effectiveVmax, effectiveKm);

  const substrateCurve: Array<{ s: number; rate: number }> = [];
  for (let s = 0; s <= 100; s += 5) {
    substrateCurve.push({ s, rate: calcRate(s, effectiveVmax, effectiveKm) });
  }

  const temperatureCurve: Array<{ tempC: number; rate: number; denatured: boolean }> = [];
  for (let t = 0; t <= 80; t += 4) {
    const tf = calcTempFactor(t);
    const vmaxAtT = baseVmax * inhibitorVmaxScale * tf * phFactor;
    temperatureCurve.push({
      tempC: t,
      rate: calcRate(params.substrateConc, vmaxAtT, effectiveKm),
      denatured: t >= 55,
    });
  }

  return {
    currentRate,
    isDenatured,
    tempFactor,
    phFactor,
    effectiveVmax,
    effectiveKm,
    substrateCurve,
    temperatureCurve,
  };
}

export interface PhotosynthesisPoint {
  light: number;
  grossPhoto: number;
  respiration: number;
  netPhoto: number;
}

export interface PhotosynthesisResult {
  grossPhotoRate: number;
  respirationRate: number;
  netPhotoRate: number;
  /** 光补偿点（净光合 = 0 时的光照强度） */
  lightCompensationPoint: number;
  /** 光饱和点（总光合达到最大值 95% 时的光照强度） */
  lightSaturationPoint: number;
  curve: PhotosynthesisPoint[];
}

/**
 * 计算植物总光合速率、细胞呼吸速率、净光合速率及光补偿点/光饱和点。
 */
export function solvePhotosynthesisRespiration(params: {
  lightIntensity: number;
  co2ConcPpm: number;
  photoTempC: number;
}): PhotosynthesisResult {
  // CO2 限制因子（米氏饱和，400 ppm 约为 0.67）
  const co2Factor = params.co2ConcPpm / (params.co2ConcPpm + 200);
  // 光合酶温度因子（最适 28°C）
  const photoTempFactor = Math.exp(-Math.pow((params.photoTempC - 28) / 15, 2));
  // 呼吸速率随温度升高而增大（在 35°C 附近较强）
  const respirationRate = 4 + 14 * Math.exp(-Math.pow((params.photoTempC - 36) / 20, 2));

  const pMax = 65 * co2Factor * photoTempFactor;
  const kLight = 18; // 光强半饱和常数

  const calcGross = (light: number) => (light <= 0 ? 0 : (pMax * light) / (kLight + light));
  const grossPhotoRate = calcGross(params.lightIntensity);
  const netPhotoRate = grossPhotoRate - respirationRate;

  // 解析求解光补偿点：pMax * L / (kLight + L) = R => L_comp = R * kLight / (pMax - R)
  const lightCompensationPoint =
    pMax > respirationRate ? (respirationRate * kLight) / (pMax - respirationRate) : 100;
  // 光饱和点（达到 85% pMax 的光强近似教学标定点）
  const lightSaturationPoint = Math.min(100, kLight * 4.2);

  const curve: PhotosynthesisPoint[] = [];
  for (let light = 0; light <= 100; light += 5) {
    const gross = calcGross(light);
    curve.push({
      light,
      grossPhoto: gross,
      respiration: respirationRate,
      netPhoto: gross - respirationRate,
    });
  }

  return {
    grossPhotoRate,
    respirationRate,
    netPhotoRate,
    lightCompensationPoint,
    lightSaturationPoint,
    curve,
  };
}
