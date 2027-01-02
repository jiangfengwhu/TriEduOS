import type { BuiltinSubjectToolId } from "./types";

/**
 * 面向学生错题复习闭环按需接入的高频刚需理科核心教具 ID。
 */
export type MistakeCoreSubjectToolId = Extract<
  BuiltinSubjectToolId,
  | "math-function-grapher"
  | "geometry-function-board"
  | "physics-mechanics-lab"
  | "circuit-lab"
>;

export interface MistakeSubjectToolMatch {
  /** 命中的核心教具插件 ID */
  toolId: MistakeCoreSubjectToolId;
  /** 错题卡片与 FSRS 复习卡片操作栏展示的轻量按钮文案 */
  buttonLabel: string;
  /** 教具简洁名称 */
  toolLabel: string;
  /** 在居中工作台弹窗中展示的上下文标题 */
  modalTitle: string;
}

export interface MistakeSubjectToolMatchInput {
  subject?: string | null;
  knowledgePoint?: string | null;
}

const MATH_SUBJECT_KEYWORDS = ["数学", "math", "代数", "几何", "微积分"] as const;
const PHYSICS_SUBJECT_KEYWORDS = ["物理", "phys", "力学", "电学", "电路"] as const;

const NON_CORE_SUBJECT_KEYWORDS = [
  "语文",
  "英语",
  "历史",
  "政治",
  "道德与法治",
  "道法",
  "地理",
  "生物",
  "化学",
  "音乐",
  "美术",
  "体育",
  "信息",
  "chinese",
  "english",
  "history",
  "politics",
  "geography",
  "biology",
  "chemistry",
] as const;

const MATH_FUNCTION_KEYWORDS = [
  "一次函数",
  "二次函数",
  "反比例函数",
  "三角函数",
  "指数函数",
  "对数函数",
  "幂函数",
  "函数图像",
  "函数",
  "导数",
  "单调性",
  "极值",
  "零点",
  "正弦",
  "余弦",
  "正切",
  "抛物线",
  "不等式图像",
  "function",
  "linear function",
  "quadratic",
  "trigonometric",
  "exponential",
  "logarithm",
  "derivative",
  "parabola",
  "sine",
  "cosine",
  "graph",
] as const;

const MATH_GEOMETRY_KEYWORDS = [
  "解析几何",
  "立体几何",
  "平面几何",
  "三角形",
  "全等",
  "相似",
  "圆周角",
  "圆的切线",
  "圆",
  "四边形",
  "平行四边形",
  "矩形",
  "菱形",
  "梯形",
  "勾股",
  "平移",
  "旋转",
  "对称",
  "几何",
  "向量",
  "椭圆",
  "双曲线",
  "triangle",
  "circle",
  "geometry",
  "congruent",
  "similar",
  "rotation",
  "translation",
  "symmetry",
  "vector",
] as const;

const PHYSICS_CIRCUIT_KEYWORDS = [
  "欧姆定律",
  "欧姆",
  "闭合电路",
  "串并联",
  "串联",
  "并联",
  "电路",
  "电阻",
  "电流",
  "电压",
  "电功率",
  "焦耳定律",
  "伏安法",
  "滑动变阻器",
  "基尔霍夫",
  "电表",
  "ohm",
  "circuit",
  "resistor",
  "series",
  "parallel",
  "current",
  "voltage",
] as const;

const PHYSICS_MECHANICS_KEYWORDS = [
  "受力分析",
  "牛顿定律",
  "牛顿第一",
  "牛顿第二",
  "牛顿第三",
  "牛顿",
  "力学",
  "受力",
  "摩擦力",
  "重力",
  "弹力",
  "胡克定律",
  "二力平衡",
  "合力",
  "分力",
  "惯性",
  "斜面",
  "滑轮",
  "杠杆",
  "浮力",
  "压强",
  "机械能",
  "动能",
  "势能",
  "动量",
  "圆周运动",
  "平抛",
  "自由落体",
  "匀变速",
  "加速度",
  "运动学",
  "mechanics",
  "force",
  "newton",
  "friction",
  "gravity",
  "pulley",
  "lever",
  "buoyancy",
  "momentum",
  "kinematics",
  "projectile",
  "acceleration",
] as const;

function includesAny(haystack: string, keywords: readonly string[]): boolean {
  return keywords.some((kw) => haystack.includes(kw));
}

function resolveCoreSubjectDomain(subject: string): "math" | "physics" | null {
  if (!subject) return null;
  if (includesAny(subject, NON_CORE_SUBJECT_KEYWORDS)) {
    return null;
  }
  if (includesAny(subject, MATH_SUBJECT_KEYWORDS)) {
    return "math";
  }
  if (includesAny(subject, PHYSICS_SUBJECT_KEYWORDS)) {
    return "physics";
  }
  return null;
}

function buildModalTitle(toolLabel: string, knowledgePoint: string): string {
  const trimmedKp = knowledgePoint.trim();
  if (!trimmedKp) return toolLabel;
  return `${toolLabel} · ${trimmedKp}`;
}

/**
 * 纯函数：根据错题学科与知识点按需匹配高频刚需理科核心教具。
 * - 仅覆盖数学函数、数学几何、物理力学与物理电路 4 类高频验算场景；
 * - 语文、英语、其他学科或未命中关键词的知识点一律返回 null，保持零多余按钮噪音。
 */
export function matchMistakeSubjectTool(
  input: MistakeSubjectToolMatchInput,
): MistakeSubjectToolMatch | null {
  const normalizedSubject = (input.subject ?? "").trim().toLowerCase();
  const rawKnowledgePoint = (input.knowledgePoint ?? "").trim();
  const normalizedKp = rawKnowledgePoint.toLowerCase();

  if (!normalizedSubject || !normalizedKp) {
    return null;
  }

  const domain = resolveCoreSubjectDomain(normalizedSubject);
  if (domain === null) {
    return null;
  }

  if (domain === "math") {
    // 解析几何等明确几何概念优先落入几何画板；其余函数/图像/导数知识点优先落入函数绘图器
    if (normalizedKp.includes("解析几何") || normalizedKp.includes("立体几何") || normalizedKp.includes("平面几何")) {
      return {
        toolId: "geometry-function-board",
        buttonLabel: "用几何画板验算",
        toolLabel: "2D/3D 几何画板",
        modalTitle: buildModalTitle("2D/3D 几何画板", rawKnowledgePoint),
      };
    }
    if (includesAny(normalizedKp, MATH_FUNCTION_KEYWORDS)) {
      return {
        toolId: "math-function-grapher",
        buttonLabel: "用函数画板验算",
        toolLabel: "函数绘图",
        modalTitle: buildModalTitle("函数绘图", rawKnowledgePoint),
      };
    }
    if (includesAny(normalizedKp, MATH_GEOMETRY_KEYWORDS)) {
      return {
        toolId: "geometry-function-board",
        buttonLabel: "用几何画板验算",
        toolLabel: "2D/3D 几何画板",
        modalTitle: buildModalTitle("2D/3D 几何画板", rawKnowledgePoint),
      };
    }
    return null;
  }

  // domain === "physics"
  if (includesAny(normalizedKp, PHYSICS_CIRCUIT_KEYWORDS)) {
    return {
      toolId: "circuit-lab",
      buttonLabel: "用电路实验验算",
      toolLabel: "交直流电路实验",
      modalTitle: buildModalTitle("交直流电路实验", rawKnowledgePoint),
    };
  }
  if (includesAny(normalizedKp, PHYSICS_MECHANICS_KEYWORDS)) {
    return {
      toolId: "physics-mechanics-lab",
      buttonLabel: "用力学实验验算",
      toolLabel: "物理力学实验",
      modalTitle: buildModalTitle("物理力学实验", rawKnowledgePoint),
    };
  }

  return null;
}
