import type { Locale } from "../../shared/types";

const CJK_CHAR_RE = /[\u4e00-\u9fff]/;
const LATIN_CHAR_RE = /[A-Za-z]/;

/**
 * Curated bilingual curriculum glossary for seeded K12 Chinese textbook knowledge points.
 * Dynamic or unmapped Chinese points gracefully fall back to an explicit source-language label.
 */
const TEXTBOOK_KEYPOINT_EN_MAP: Record<string, string> = {
  // Grade 8 Math (Rational Expressions, Triangles, Linear Functions)
  分式有意义条件: "Domain of Rational Expressions",
  分式约分与通分: "Simplifying & Common Denominators",
  分式方程验根与增根: "Rational Equations & Extraneous Roots",
  工程行程应用题: "Work & Motion Word Problems",
  分母不为零: "Non-zero Denominator Condition",
  分子为零且分母不为零: "Zero Numerator & Non-zero Denominator",
  公因式约分: "Common Factor Cancellation",
  最简公分母去分母: "Clearing Denominators via LCD",
  增根检验: "Extraneous Root Verification",
  分式方程实际建模: "Rational Equation Modeling",
  全等三角形判定: "Triangle Congruence Criteria",
  角平分线性质与判定: "Angle Bisector Properties",
  辅助线构造思路: "Auxiliary Line Construction",
  一次函数斜率与象限判断: "Linear Slope & Quadrant Analysis",
  待定系数法求解析式: "Undetermined Coefficients Method",
  分段函数行程费用模型: "Piecewise Distance & Cost Models",
  三角形三边关系: "Triangle Inequality Theorem",
  内角和定理: "Triangle Angle Sum Theorem",
  三角形的高: "Altitudes of a Triangle",
  中线与重心: "Medians & Centroid",

  // Grade 8 English
  "形容词/副词比较级规则": "Comparative Adjectives & Adverbs",
  "as...as 同级比较": "Equal Comparisons (as...as)",
  "both/neither 用法": "Usage of both & neither",
  比较级构成与不规则变化: "Comparative Forms & Irregulars",
  "much/a little 修饰比较级": "Modifiers for Comparatives",
  交友观表达: "Expressing Views on Friendship",

  // Grade 8 Physics (Density, Buoyancy, Optics)
  天平调平与读数: "Balance Calibration & Reading",
  "密度公式 ρ=m/V": "Density Formula (ρ = m/V)",
  排水法测不规则固体密度: "Water Displacement Density Method",
  浮力与密度综合衔接: "Buoyancy & Density Integration",
  "m-V 图像斜率含义": "Slope Meaning of m-V Graphs",
  先测质量还是先测体积的误差分析: "Mass vs. Volume Measurement Error",
  密度的实际应用: "Practical Applications of Density",
  光的反射定律: "Law of Reflection",
  平面镜成像等大等距: "Plane Mirror Image Symmetry",
  光的折射规律与作图: "Law of Refraction & Ray Diagrams",
  等效替代法: "Equivalent Substitution Method",
  虚像概念: "Virtual Image Concept",
  对称法画光路图: "Symmetry Ray Diagram Method",

  // Grade 9 Math (Quadratic Equations, Functions, Rotation)
  一元二次方程: "Quadratic Equations",
  求根公式: "Quadratic Formula",
  判别式: "Discriminant",
  韦达定理: "Vieta's Formulas",
  配方法: "Completing the Square",
  公式法: "Quadratic Formula Method",
  因式分解法: "Factoring Method",
  根的判别式: "Root Discriminant",
  抛物线顶点: "Parabola Vertex",
  对称轴与增减性: "Axis of Symmetry & Monotonicity",
  二次函数与方程: "Quadratic Functions & Equations",
  最值应用: "Optimization & Extrema",
  顶点式: "Vertex Form",
  图象平移: "Graph Translations",
  开口方向: "Parabola Opening Direction",
  对称轴: "Axis of Symmetry",
  图形旋转: "Geometric Rotation",
  中心对称: "Central Symmetry",
  中心对称图形: "Centrally Symmetric Figures",
  原点对称坐标: "Origin-Symmetric Coordinates",

  // Grade 9 Chinese Literature (Classical & Modern)
  岳阳楼记: "Memorial to Yueyang Tower",
  醉翁亭记: "Pavilion of the Old Drunkard",
  湖心亭看雪: "Snow at Mid-Lake Pavilion",
  诗词三首: "Three Classical Poems",
  先忧后乐: "Worry First, Enjoy Later (Theme)",
  寓情于景: "Emotion Through Scenery",
  文言虚词: "Classical Chinese Function Words",
  故乡: "My Old Home (Lu Xun)",
  我的叔叔于勒: "My Uncle Jules",
  孤独之旅: "A Solitary Journey",
  人物塑造: "Characterization",
  中国人失掉自信力了吗: "Have the Chinese Lost Self-Confidence?",
  怀疑与学问: "Skepticism & Scholarship",
  谈创造性思维: "On Creative Thinking",
  智取生辰纲: "Capturing the Birthday Convoy",
  范进中举: "Fan Jin Passes the Imperial Exam",
  三顾茅庐: "Three Visits to the Thatched Cottage",
  刘姥姥进大观园: "Granny Liu Visits Grand View Garden",
};

/**
 * Strips duplicated Chinese/English bilingual concatenations such as:
 * - "数学 / Mathematics" -> "Mathematics" (en) or "数学" (zh-CN)
 * - "第1节 / P1" -> "P1" (en) or "第1节" (zh-CN)
 * - "Linear Functions（一次函数）" -> "Linear Functions" (en)
 */
export function stripDuplicateBilingualTitle(text: string, locale: Locale): string {
  const trimmed = text.trim();
  if (!trimmed) return "";

  const hasCjk = CJK_CHAR_RE.test(trimmed);
  const hasLatin = LATIN_CHAR_RE.test(trimmed);
  if (!hasCjk || !hasLatin) {
    return trimmed;
  }

  // Handle slash or pipe separated bilingual strings: "中文 / English" or "English / 中文"
  const separatorMatch = trimmed.match(/^(.+?)\s*(?:\/|\|)\s*(.+)$/);
  if (separatorMatch) {
    const left = separatorMatch[1].trim();
    const right = separatorMatch[2].trim();
    const leftHasCjk = CJK_CHAR_RE.test(left);
    const rightHasCjk = CJK_CHAR_RE.test(right);
    const leftHasLatin = LATIN_CHAR_RE.test(left);
    const rightHasLatin = LATIN_CHAR_RE.test(right);

    if (leftHasCjk && !rightHasCjk && rightHasLatin) {
      return locale === "en" ? right : left;
    }
    if (rightHasCjk && !leftHasCjk && leftHasLatin) {
      return locale === "en" ? left : right;
    }
  }

  if (locale === "en") {
    // Strip trailing parenthetical Chinese explanation like "Linear Functions（一次函数）"
    const strippedParenZh = trimmed.replace(/\s*[（(][^()（）]*[\u4e00-\u9fff][^()（）]*[）)]\s*$/u, "").trim();
    if (strippedParenZh && LATIN_CHAR_RE.test(strippedParenZh) && !CJK_CHAR_RE.test(strippedParenZh)) {
      return strippedParenZh;
    }
    // Extract English inside trailing parentheses when leading text is pure Chinese: "一次函数 (Linear Functions)"
    const parenEnMatch = trimmed.match(/^[^A-Za-z]*[\u4e00-\u9fff][^()（）]*[（(]\s*([A-Za-z][^()（）]*)[）)]\s*$/u);
    if (parenEnMatch?.[1] && !CJK_CHAR_RE.test(parenEnMatch[1])) {
      return parenEnMatch[1].trim();
    }
  }

  return trimmed;
}

/**
 * Unified bilingual text picker that prioritizes the active locale field
 * and strips duplicated Chinese/English concatenations.
 */
export function formatBilingualText(
  locale: Locale,
  zh?: string | null,
  enText?: string | null,
): string {
  const cleanZh = zh?.trim() ?? "";
  const cleanEn = enText?.trim() ?? "";

  if (locale === "en") {
    if (cleanEn) {
      return stripDuplicateBilingualTitle(cleanEn, "en");
    }
    if (cleanZh) {
      return stripDuplicateBilingualTitle(cleanZh, "en");
    }
    return "";
  }

  if (cleanZh) {
    return stripDuplicateBilingualTitle(cleanZh, "zh-CN");
  }
  if (cleanEn) {
    return stripDuplicateBilingualTitle(cleanEn, "zh-CN");
  }
  return "";
}

export interface FormattedKeyPointLabel {
  label: string;
  isOriginalLanguageFallback: boolean;
  originalText: string;
}

/**
 * Formats a textbook knowledge point label for display.
 * - In `zh-CN`: returns the original text unchanged.
 * - In `en`: returns the English text directly if already non-CJK, checks the
 *   bilingual curriculum glossary, and falls back to an explicit source-language
 *   curriculum label so raw Chinese text never leaks unannounced into English UI.
 */
export function formatTextbookKeyPointLabel(
  keyPoint: string,
  locale: Locale,
): FormattedKeyPointLabel {
  const originalText = keyPoint.trim();
  if (!originalText || locale !== "en") {
    return {
      label: originalText,
      isOriginalLanguageFallback: false,
      originalText,
    };
  }

  if (!CJK_CHAR_RE.test(originalText)) {
    return {
      label: originalText,
      isOriginalLanguageFallback: false,
      originalText,
    };
  }

  const mapped = TEXTBOOK_KEYPOINT_EN_MAP[originalText];
  if (mapped) {
    return {
      label: mapped,
      isOriginalLanguageFallback: false,
      originalText,
    };
  }

  // Handle bilingual slash-concatenated knowledge point if present
  const stripped = stripDuplicateBilingualTitle(originalText, "en");
  if (stripped && !CJK_CHAR_RE.test(stripped)) {
    return {
      label: stripped,
      isOriginalLanguageFallback: false,
      originalText,
    };
  }

  return {
    label: `ZH Topic · ${originalText}`,
    isOriginalLanguageFallback: true,
    originalText,
  };
}
