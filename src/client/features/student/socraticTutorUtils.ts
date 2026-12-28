import type { TutorScaffoldStage } from "@shared/types";

export const SUBJECT_OPTIONS = [
  "数学",
  "物理",
  "化学",
  "语文",
  "英语",
  "历史",
  "地理",
  "生物",
] as const;

const SUBJECT_ALIAS_MAP: Record<string, (typeof SUBJECT_OPTIONS)[number]> = {
  math: "数学",
  mathematics: "数学",
  algebra: "数学",
  geometry: "数学",
  calculus: "数学",
  数学: "数学",
  physics: "物理",
  物理: "物理",
  chemistry: "化学",
  化学: "化学",
  chinese: "语文",
  literature: "语文",
  语文: "语文",
  english: "英语",
  英语: "英语",
  history: "历史",
  历史: "历史",
  geography: "地理",
  地理: "地理",
  biology: "生物",
  生物学: "生物",
  生物: "生物",
};

/**
 * 将后端学科编码、课程名或班级名规范化为学科下拉框的有效中文标签；
 * 未知但非空的学科名将被保留并动态挂载至下拉选项，避免 Select 空白渲染。
 */
export function normalizeTutorSubject(rawSubject?: string | null): string {
  const trimmed = (rawSubject ?? "").trim();
  if (!trimmed) return "数学";
  const lower = trimmed.toLowerCase();
  const exact = SUBJECT_ALIAS_MAP[lower];
  if (exact) return exact;
  for (const canonical of SUBJECT_OPTIONS) {
    if (trimmed.includes(canonical)) {
      return canonical;
    }
  }
  for (const [alias, canonical] of Object.entries(SUBJECT_ALIAS_MAP)) {
    if (/^[a-z]+$/.test(alias) && lower.includes(alias)) {
      return canonical;
    }
  }
  return trimmed;
}

/**
 * 流式输出期间隐藏尚未闭合或已闭合的 <subject_tool>...</subject_tool> 原始指令块，
 * 完成后由服务端返回的标准 resultCards 渲染为交互式学科教具 GenUI 卡片。
 */
export function stripStreamingSubjectToolDirective(content: string): string {
  if (!content || !content.includes("<subject_tool")) return content;
  const withoutClosed = content.replace(/<subject_tool>[\s\S]*?<\/subject_tool>/g, "");
  const openIdx = withoutClosed.indexOf("<subject_tool");
  const cleaned = openIdx >= 0 ? withoutClosed.slice(0, openIdx) : withoutClosed;
  return cleaned.trimEnd();
}

export const SCAFFOLD_STAGES: Array<{ id: TutorScaffoldStage; label: string }> = [
  { id: "understand", label: "1. 审题理解" },
  { id: "plan", label: "2. 思路规划" },
  { id: "derive", label: "3. 分步推导" },
  { id: "verify", label: "4. 检验反思" },
];

export const SOCRATIC_QUICK_STARTERS: readonly string[] = [
  "这道二次函数求最值我配完方总算错符号，能一步步问我吗？",
  "欧姆定律串联分压我老记混，请用生活例子启发我理解",
  "英语完形填空如何通过上下文逻辑排除干扰项？",
];

export const DEFAULT_SOCRATIC_HINT_PROMPT =
  "我有点卡住了，可以给我一步小提示引导我往下想吗？";
