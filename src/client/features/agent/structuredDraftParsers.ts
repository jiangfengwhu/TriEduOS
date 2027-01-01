import type {
  AgentContextPayload,
  AIGradeSuggestion,
  AIRubricScoreSuggestion,
  AssignmentQuestion,
  AssignmentRubricItem,
  OerQuestionItem,
  SchoolQuestionItem,
  TextbookChapterNode,
  TextbookDetailResponse,
  WorkspaceRole,
} from "@shared/types";
import {
  getActiveProviderRequestConfig,
  loadClientAISettings,
  streamAIStructuredDraft,
  type AIStructuredDraftScenarioId,
  type ParentWeeklyReportWithChecklist,
} from "@/api";

export type StructuredQuestionType =
  | "single_choice"
  | "multiple_choice"
  | "true_false"
  | "fill_blank"
  | "short_answer"
  | "problem_solving";

export interface StructuredQuestionDraft {
  id: string;
  type: StructuredQuestionType;
  points: number;
  prompt: string;
  answerKey: string;
  options?: string[];
  optionKeys?: string[];
  allowMultiple?: boolean;
  knowledgePoints?: string[];
}

export interface MistakeDiagnosisDraft {
  errorType: string;
  rootCause: string;
  knowledgeTags: string[];
  reviewSuggestions: string;
}

export interface ParentWeeklyReportDraft {
  title: string;
  summary: string;
  highlights: string[];
  weakPoints: string[];
  companionshipTips: [string, string, string];
}

export interface PreGradeDraft {
  suggestedScore: number;
  maxScore: number;
  feedback: string;
  strengths: string[];
  weaknesses: string[];
  rubricScores: AIRubricScoreSuggestion[];
  suggestedWrongQuestionIds?: string[];
  analyzedImageCount?: number;
}

export const QUESTION_TYPE_LABELS: Record<StructuredQuestionType, string> = {
  single_choice: "单选题",
  multiple_choice: "多选题",
  true_false: "判断题",
  fill_blank: "填空题",
  short_answer: "简答题",
  problem_solving: "解答题",
};

export function formatAssignmentQuestionTypeLabel(
  rawType?: AssignmentQuestion["type"] | StructuredQuestionType | string | null,
): string {
  const val = (rawType ?? "").trim().toLowerCase();
  if (val === "essay") return "作文/论述题";
  if (val === "true_false" || val === "true-false") return QUESTION_TYPE_LABELS.true_false;
  if (val === "single_choice") return QUESTION_TYPE_LABELS.single_choice;
  if (val === "multiple_choice" || val === "multiple-choice") return QUESTION_TYPE_LABELS.multiple_choice;
  if (val === "fill_blank") return QUESTION_TYPE_LABELS.fill_blank;
  if (val === "problem_solving" || val === "problem-solving") return QUESTION_TYPE_LABELS.problem_solving;
  if (val === "short_answer" || val === "short-answer") return QUESTION_TYPE_LABELS.short_answer;
  return QUESTION_TYPE_LABELS[normalizeQuestionType(rawType)];
}

export const MISTAKE_ERROR_TYPE_OPTIONS = [
  "概念混淆",
  "计算疏漏",
  "审题偏差",
  "思路断层",
  "表达不规范",
] as const;

export function normalizeQuestionType(raw?: string | null): StructuredQuestionType {
  const val = (raw ?? "").trim().toLowerCase();
  if (
    val === "true_false" ||
    val === "true-false" ||
    val.includes("true_false") ||
    val.includes("boolean") ||
    val.includes("判断")
  ) {
    return "true_false";
  }
  if (val.includes("multi") || val.includes("多选")) return "multiple_choice";
  if (val.includes("single") || val.includes("choice") || val.includes("单选") || val.includes("选择")) {
    return "single_choice";
  }
  if (val.includes("fill") || val.includes("blank") || val.includes("填空")) return "fill_blank";
  if (val.includes("problem") || val.includes("calc") || val.includes("解答") || val.includes("计算") || val.includes("证明")) {
    return "problem_solving";
  }
  return "short_answer";
}

/**
 * 从 AI 文本输出中稳健提取第一个合法 JSON 对象或数组。
 */
export function extractJsonBlock(raw: string): unknown | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1. 优先尝试提取 ```json ... ``` 或 ``` ... ``` 代码块
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fencedMatch?.[1]) {
    try {
      return JSON.parse(fencedMatch[1].trim());
    } catch {
      // fall through
    }
  }

  // 2. 直接整体解析
  try {
    return JSON.parse(trimmed);
  } catch {
    // fall through
  }

  // 3. 定位首个 { ... } 或 [ ... ]
  const firstObj = trimmed.indexOf("{");
  const firstArr = trimmed.indexOf("[");
  const start =
    firstObj === -1
      ? firstArr
      : firstArr === -1
        ? firstObj
        : Math.min(firstObj, firstArr);
  if (start === -1) return null;

  const openChar = trimmed[start];
  const closeChar = openChar === "{" ? "}" : "]";
  const end = trimmed.lastIndexOf(closeChar);
  if (end <= start) return null;

  try {
    return JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    return null;
  }
}

function toStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter(Boolean);
  }
  if (typeof value === "string" && value.trim()) {
    return value
      .split(/[、，,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function cleanNonEmptyStrings(items?: string[] | null): string[] {
  if (!Array.isArray(items)) return [];
  return items.map((s) => (typeof s === "string" ? s.trim() : "")).filter(Boolean);
}

export function mergeUniqueKnowledgePoints(existing: string[], incoming: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of [...existing, ...incoming]) {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function allocateUniqueQuestionId(
  preferredId: string | undefined,
  usedIds: Set<string>,
  fallbackPrefix: string,
): string {
  const base = (preferredId ?? "").trim();
  if (base && !usedIds.has(base)) {
    usedIds.add(base);
    return base;
  }
  const prefix = base || fallbackPrefix;
  let seq = 1;
  while (usedIds.has(`${prefix}-${seq}`)) {
    seq += 1;
  }
  const allocated = `${prefix}-${seq}`;
  usedIds.add(allocated);
  return allocated;
}

function mapDraftTypeToAssignmentQuestionType(
  type: StructuredQuestionType,
): AssignmentQuestion["type"] {
  switch (type) {
    case "single_choice":
      return "single_choice";
    case "multiple_choice":
      return "multiple_choice";
    case "true_false":
      return "true_false";
    case "fill_blank":
      return "short_answer";
    case "problem_solving":
      return "problem-solving";
    case "short_answer":
    default:
      return "short_answer";
  }
}

/**
 * 将后端 parseExamToAssignmentApi 返回的 AssignmentQuestion[] 转为可编辑草稿列表。
 */
export function convertAssignmentQuestionsToDrafts(
  questions: AssignmentQuestion[],
): StructuredQuestionDraft[] {
  return questions
    .filter((q) => (q.prompt ?? "").trim().length > 0)
    .map((q, idx) => {
      const normalizedType =
        q.type === "multiple-choice" && q.allowMultiple === false
          ? "single_choice"
          : normalizeQuestionType(q.type);
      const options = cleanNonEmptyStrings(q.options);
      const optionKeys = cleanNonEmptyStrings(q.optionKeys);
      return {
        id: q.id || `q-draft-${idx + 1}`,
        type: normalizedType,
        points: Math.max(1, Math.round(Number(q.points) || 10)),
        prompt: q.prompt.trim(),
        answerKey: (q.answerKey ?? "").trim(),
        ...(options.length > 0 ? { options } : {}),
        ...(optionKeys.length > 0 ? { optionKeys } : {}),
        ...(typeof q.allowMultiple === "boolean" ? { allowMultiple: q.allowMultiple } : {}),
      };
    });
}

/**
 * 将确认后的结构化草稿无损转为可持久化的 AssignmentQuestion[]（自动避免 ID 冲突）。
 */
export function convertDraftsToAssignmentQuestions(
  drafts: StructuredQuestionDraft[],
  existingIds: Iterable<string> = [],
): AssignmentQuestion[] {
  const usedIds = new Set<string>();
  for (const id of existingIds) {
    const trimmed = id.trim();
    if (trimmed) usedIds.add(trimmed);
  }

  return drafts
    .filter((q) => (q.prompt ?? "").trim().length > 0)
    .map((q, idx) => {
      const mappedType = mapDraftTypeToAssignmentQuestionType(q.type);
      const options = cleanNonEmptyStrings(q.options);
      const optionKeys = cleanNonEmptyStrings(q.optionKeys);
      const answerKey = (q.answerKey ?? "").trim();
      const allowMultiple =
        mappedType === "multiple_choice"
          ? true
          : mappedType === "single_choice"
            ? false
            : typeof q.allowMultiple === "boolean"
              ? q.allowMultiple
              : undefined;
      return {
        id: allocateUniqueQuestionId(q.id, usedIds, `q-${idx + 1}`),
        prompt: q.prompt.trim(),
        points: Math.max(1, Math.round(Number(q.points) || 10)),
        type: mappedType,
        ...(options.length > 0 ? { options } : {}),
        ...(optionKeys.length > 0 ? { optionKeys } : {}),
        ...(typeof allowMultiple === "boolean" ? { allowMultiple } : {}),
        ...(answerKey ? { answerKey } : {}),
      };
    });
}

/**
 * 将校本题库选中的题目无损转为 AssignmentQuestion[] 并聚合去重知识点。
 */
export function convertSchoolQuestionsToAssignmentQuestions(
  items: SchoolQuestionItem[],
  existingIds: Iterable<string> = [],
): { questions: AssignmentQuestion[]; knowledgePoints: string[] } {
  const usedIds = new Set<string>();
  for (const id of existingIds) {
    const trimmed = id.trim();
    if (trimmed) usedIds.add(trimmed);
  }

  const questions: AssignmentQuestion[] = [];
  const rawKnowledgePoints: string[] = [];

  for (let idx = 0; idx < items.length; idx += 1) {
    const item = items[idx];
    const prompt = (item.stem ?? "").trim();
    if (!prompt) continue;
    const options = cleanNonEmptyStrings(item.options);
    const answerKey = (item.answerKey ?? "").trim();
    const preferredId = item.id ? `q-bank-${item.id}` : `q-bank-${idx + 1}`;
    questions.push({
      id: allocateUniqueQuestionId(preferredId, usedIds, `q-bank-${idx + 1}`),
      prompt,
      points: Math.max(1, Math.round(Number(item.defaultPoints) || 5)),
      type: item.questionType,
      ...(options.length > 0 ? { options } : {}),
      ...(item.questionType === "multiple_choice" ? { allowMultiple: true } : {}),
      ...(answerKey ? { answerKey } : {}),
    });
    if (Array.isArray(item.knowledgePoints)) {
      rawKnowledgePoints.push(...item.knowledgePoints);
    }
  }

  return {
    questions,
    knowledgePoints: mergeUniqueKnowledgePoints([], rawKnowledgePoints),
  };
}

const SUBJECT_ZH_TO_CODE_MAP: Record<string, string> = {
  数学: "math",
  语文: "chinese",
  英语: "english",
  物理: "physics",
  化学: "chemistry",
  生物: "biology",
  历史: "history",
  地理: "geography",
  政治: "politics",
  道德与法治: "politics",
  科学: "science",
  信息技术: "it",
};

const SUBJECT_CODE_TO_ZH_MAP: Record<string, string> = {
  math: "数学",
  mathematics: "数学",
  chinese: "语文",
  english: "英语",
  physics: "物理",
  chemistry: "化学",
  biology: "生物",
  history: "历史",
  geography: "地理",
  politics: "道德与法治",
  science: "科学",
  it: "信息技术",
};

/**
 * 将中文学科名或英文学科代码归一化为 OER 后端使用的 subjectCode（小写英文）。
 */
export function normalizeSubjectCodeForOer(subject?: string | null): string {
  const raw = (subject ?? "").trim();
  if (!raw) return "";
  if (SUBJECT_ZH_TO_CODE_MAP[raw]) {
    return SUBJECT_ZH_TO_CODE_MAP[raw];
  }
  const lower = raw.toLowerCase();
  if (lower === "mathematics") return "math";
  if (SUBJECT_CODE_TO_ZH_MAP[lower]) {
    return lower;
  }
  for (const [zh, code] of Object.entries(SUBJECT_ZH_TO_CODE_MAP)) {
    if (raw.includes(zh)) return code;
  }
  return lower;
}

/**
 * 将 OER 学科代码或中文学科名展示为统一中文学科标签。
 */
export function formatOerSubjectLabel(subject?: string | null): string {
  const raw = (subject ?? "").trim();
  if (!raw) return "通用学科";
  const lower = raw.toLowerCase();
  return SUBJECT_CODE_TO_ZH_MAP[lower] ?? raw;
}

/**
 * 根据 OER 题目的选项与答案形态推断题型。
 */
export function inferOerQuestionType(
  item: Pick<OerQuestionItem, "options" | "answerKey">,
): SchoolQuestionItem["questionType"] {
  const options = cleanNonEmptyStrings(item.options);
  const answer = (item.answerKey ?? "").trim();
  if (options.length === 0) {
    return "short_answer";
  }
  if (
    options.length === 2 &&
    options.every((opt) =>
      /^(对|错|正确|错误|true|false|t|f|是|否)$/i.test(
        opt.replace(/^[A-B][.、:：\s]+/i, "").trim(),
      ),
    )
  ) {
    return "true_false";
  }
  const multiTokens = answer
    .replace(/\s+/g, "")
    .split(/[,，;；/、|]+/)
    .filter(Boolean);
  if (multiTokens.length > 1 || /^[A-F]{2,}$/i.test(answer.replace(/\s+/g, ""))) {
    return "multiple_choice";
  }
  return "single_choice";
}

/**
 * 根据 OER 题目难度映射默认分值。
 */
export function getDefaultPointsForOerDifficulty(difficulty?: string | null): number {
  const norm = (difficulty ?? "").trim().toLowerCase();
  if (norm === "hard") return 10;
  if (norm === "medium") return 8;
  return 5;
}

/**
 * 将 OER 公共题库选中的题目统一转换为 AssignmentQuestion[]，并聚合去重知识点。
 */
export function convertOerQuestionsToAssignmentQuestions(
  items: OerQuestionItem[],
  existingIds: Iterable<string> = [],
): { questions: AssignmentQuestion[]; knowledgePoints: string[] } {
  const usedIds = new Set<string>();
  for (const id of existingIds) {
    const trimmed = id.trim();
    if (trimmed) usedIds.add(trimmed);
  }

  const questions: AssignmentQuestion[] = [];
  const rawKnowledgePoints: string[] = [];

  for (let idx = 0; idx < items.length; idx += 1) {
    const item = items[idx];
    const basePrompt = (item.questionText ?? "").trim();
    if (!basePrompt) continue;

    const options = cleanNonEmptyStrings(item.options);
    const answerKey = (item.answerKey ?? "").trim();
    const explanation = (item.explanation ?? "").trim();
    const questionType = inferOerQuestionType(item);
    const sourceMeta = [item.sourceName?.trim(), item.contentLicense?.trim()]
      .filter(Boolean)
      .join(" · ");
    const promptWithSource = sourceMeta ? `${basePrompt} [OER: ${sourceMeta}]` : basePrompt;
    const combinedAnswerKey =
      answerKey && explanation
        ? `${answerKey}（解析：${explanation}）`
        : answerKey || (explanation ? `解析：${explanation}` : "");
    const preferredId = item.id ? `q-oer-${item.id}` : `q-oer-${idx + 1}`;

    questions.push({
      id: allocateUniqueQuestionId(preferredId, usedIds, `q-oer-${idx + 1}`),
      prompt: promptWithSource,
      points: getDefaultPointsForOerDifficulty(item.difficulty),
      type: questionType,
      ...(options.length > 0 ? { options } : {}),
      ...(questionType === "multiple_choice" ? { allowMultiple: true } : {}),
      ...(combinedAnswerKey ? { answerKey: combinedAnswerKey } : {}),
    });

    if (Array.isArray(item.knowledgePointRoutes)) {
      for (const route of item.knowledgePointRoutes) {
        const cleaned = (route ?? "").trim();
        if (cleaned) rawKnowledgePoints.push(cleaned);
      }
    }
  }

  return {
    questions,
    knowledgePoints: mergeUniqueKnowledgePoints([], rawKnowledgePoints),
  };
}

/**
 * 递归展平教材章节树，优先使用后端返回的 flatChapters。
 */
export function resolveFlatTextbookChapters(
  detail: Pick<TextbookDetailResponse, "chapters" | "flatChapters"> | null | undefined,
): TextbookChapterNode[] {
  if (!detail) return [];
  if (Array.isArray(detail.flatChapters) && detail.flatChapters.length > 0) {
    return detail.flatChapters;
  }
  const flatten = (nodes: TextbookChapterNode[]): TextbookChapterNode[] => {
    const result: TextbookChapterNode[] = [];
    for (const node of nodes) {
      result.push(node);
      if (Array.isArray(node.children) && node.children.length > 0) {
        result.push(...flatten(node.children));
      }
    }
    return result;
  };
  return Array.isArray(detail.chapters) ? flatten(detail.chapters) : [];
}

/**
 * 格式化教材章节下拉选项标签，区分顶层单元与缩进子章节。
 */
export function formatTextbookChapterOptionLabel(ch: TextbookChapterNode): string {
  const code = (ch.code ?? "").trim();
  const title = (ch.titleZh ?? "").trim();
  const baseLabel = code && !title.startsWith(code) ? `${code} ${title}`.trim() : title || code;
  const isChild = ch.nodeType === "section" || Boolean(ch.parentId);
  return isChild ? `\u3000└ ${baseLabel}` : baseLabel;
}

/**
 * 解析 AI 输出或粘贴题干为可逐题编辑的结构化题目草稿列表。
 */
export function parseExamQuestionsDraft(
  rawAIOutput: string,
  fallbackSourceText = "",
): StructuredQuestionDraft[] {
  const parsed = extractJsonBlock(rawAIOutput);
  const rawList: unknown[] = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).questions)
      ? ((parsed as Record<string, unknown>).questions as unknown[])
      : [];

  const fromJson: StructuredQuestionDraft[] = [];
  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i];
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const prompt = String(rec.prompt ?? rec.stem ?? rec.question ?? "").trim();
    if (!prompt) continue;
    const rawPoints = Number(rec.points ?? rec.score ?? 10);
    const options = toStringArray(rec.options);
    const optionKeys = toStringArray(rec.optionKeys);
    const knowledgePoints = toStringArray(
      rec.knowledgePoints ?? rec.knowledgeTags ?? rec.tags,
    );
    const allowMultiple =
      typeof rec.allowMultiple === "boolean" ? rec.allowMultiple : undefined;
    fromJson.push({
      id: `q-draft-${i + 1}`,
      type: normalizeQuestionType(String(rec.type ?? rec.questionType ?? "")),
      points: Number.isFinite(rawPoints) && rawPoints > 0 ? Math.round(rawPoints) : 10,
      prompt,
      answerKey: String(rec.answerKey ?? rec.answer ?? rec.referenceAnswer ?? "").trim(),
      ...(options.length > 0 ? { options } : {}),
      ...(optionKeys.length > 0 ? { optionKeys } : {}),
      ...(typeof allowMultiple === "boolean" ? { allowMultiple } : {}),
      ...(knowledgePoints.length > 0 ? { knowledgePoints } : {}),
    });
  }

  if (fromJson.length > 0) {
    return fromJson;
  }

  // 兜底：按题号或换行拆解原始题干文本
  const source = (rawAIOutput.trim() || fallbackSourceText.trim()).replace(/\r\n/g, "\n");
  if (!source) {
    return [];
  }

  const chunks = source
    .split(/\n(?=\s*(?:\d+[.、)）]|[一二三四五六七八九十]+[、.]))/)
    .map((c) => c.trim())
    .filter(Boolean);

  const lines = chunks.length > 0 ? chunks : source.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.slice(0, 20).map((line, idx) => {
    const pointsMatch = line.match(/[（(]\s*(\d+)\s*分\s*[）)]/);
    const points = pointsMatch ? Math.max(1, Number(pointsMatch[1])) : 10;
    const cleaned = line
      .replace(/^\s*(?:\d+[.、)）]|[一二三四五六七八九十]+[、.])\s*/, "")
      .trim();
    const inferredType: StructuredQuestionType =
      /[A-D][.、]/.test(cleaned)
        ? "single_choice"
        : /_{2,}|（\s*）|\(\s*\)/.test(cleaned)
          ? "fill_blank"
          : /求证|计算|求解|解答/.test(cleaned)
            ? "problem_solving"
            : "short_answer";
    return {
      id: `q-draft-${idx + 1}`,
      type: inferredType,
      points,
      prompt: cleaned || line,
      answerKey: "",
    };
  });
}

/**
 * 将确认后的结构化题目草稿格式化写入作业说明文本。
 */
export function formatQuestionsToAssignmentDescription(
  questions: StructuredQuestionDraft[],
): string {
  return questions
    .filter((q) => q.prompt.trim().length > 0)
    .map((q, idx) => {
      const typeLabel = QUESTION_TYPE_LABELS[q.type] ?? "简答题";
      const header = `${idx + 1}. 【${typeLabel} · ${q.points}分】${q.prompt.trim()}`;
      if (q.answerKey.trim()) {
        return `${header}\n   参考答案：${q.answerKey.trim()}`;
      }
      return header;
    })
    .join("\n\n");
}

/**
 * 解析 AI 输出的评分量规（Rubric）结构化草稿。
 */
export function parseRubricDraft(
  rawAIOutput: string,
  maxScore = 100,
): AssignmentRubricItem[] {
  const safeMax = Math.max(10, Math.round(Number(maxScore) || 100));
  const parsed = extractJsonBlock(rawAIOutput);
  const rawList: unknown[] = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).rubric)
      ? ((parsed as Record<string, unknown>).rubric as unknown[])
      : [];

  const items: AssignmentRubricItem[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const criterion = String(rec.criterion ?? rec.dimension ?? rec.name ?? "").trim();
    if (!criterion) continue;
    const pts = Number(rec.maxPoints ?? rec.points ?? rec.score ?? 20);
    items.push({
      criterion,
      maxPoints: Number.isFinite(pts) && pts > 0 ? Math.round(pts) : 20,
      description: String(rec.description ?? rec.detail ?? rec.standard ?? "").trim(),
    });
  }

  if (items.length > 0) {
    return items;
  }

  // 默认按满分比例切分 3 项量规
  const p1 = Math.round(safeMax * 0.4);
  const p2 = Math.round(safeMax * 0.35);
  const p3 = Math.max(1, safeMax - p1 - p2);
  return [
    { criterion: "思路分析与方法选择", maxPoints: p1, description: "题意理解准确，能选取恰当的公式或解题路径" },
    { criterion: "推理演算与步骤完整", maxPoints: p2, description: "关键推导步骤完整、计算准确无跳步" },
    { criterion: "规范表达与结论检验", maxPoints: p3, description: "书写清晰规范，单位、符号与边界条件检验完整" },
  ];
}

/**
 * 从后端 AIGradeSuggestion 构建可微调的智能预批草稿。
 */
export function buildPreGradeDraft(
  suggestion: AIGradeSuggestion,
  fallbackMaxScore = 100,
): PreGradeDraft {
  const maxScore = Math.max(1, Math.round(suggestion.maxScore || fallbackMaxScore));
  const suggestedScore = Math.max(
    0,
    Math.min(maxScore, Math.round(Number(suggestion.suggestedScore) || 0)),
  );
  return {
    suggestedScore,
    maxScore,
    feedback: (suggestion.feedback ?? "").trim(),
    strengths: (suggestion.strengths ?? []).filter(Boolean),
    weaknesses: (suggestion.weaknesses ?? []).filter(Boolean),
    rubricScores: (suggestion.rubricScores ?? []).map((item) => ({
      criterion: item.criterion,
      score: Math.max(0, Math.min(item.maxPoints, Math.round(item.score))),
      maxPoints: item.maxPoints,
      comment: item.comment,
    })),
    suggestedWrongQuestionIds: (suggestion.suggestedWrongQuestionIds ?? []).filter(Boolean),
    analyzedImageCount: suggestion.analyzedImageCount ?? 0,
  };
}

/**
 * 清洗评语润色输出，去除多余的引号或 Markdown 代码围栏。
 */
export function cleanPolishedComment(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  const parsed = extractJsonBlock(trimmed);
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const rec = parsed as Record<string, unknown>;
    const candidate = String(rec.polished ?? rec.comment ?? rec.feedback ?? "").trim();
    if (candidate) return candidate;
  }

  return trimmed
    .replace(/^```(?:\w+)?\s*/, "")
    .replace(/\s*```$/, "")
    .replace(/^[「“"']|[」”"']$/g, "")
    .trim();
}

/**
 * 解析学生错题 AI 错因诊断结构化草稿。
 */
export function parseMistakeDiagnosisDraft(
  rawAIOutput: string,
  fallback?: {
    subject?: string;
    knowledgePoint?: string;
    questionText?: string;
  },
): MistakeDiagnosisDraft {
  const parsed = extractJsonBlock(rawAIOutput);
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const rec = parsed as Record<string, unknown>;
    const errorType = String(rec.errorType ?? rec.type ?? "概念混淆").trim() || "概念混淆";
    const rootCause = String(rec.rootCause ?? rec.analysis ?? rec.reason ?? "").trim();
    const knowledgeTags = toStringArray(rec.knowledgeTags ?? rec.tags ?? rec.knowledgePoints);
    const reviewSuggestions = String(
      rec.reviewSuggestions ?? rec.suggestion ?? rec.practiceAdvice ?? "",
    ).trim();

    if (rootCause || reviewSuggestions || knowledgeTags.length > 0) {
      return {
        errorType,
        rootCause:
          rootCause ||
          `在「${fallback?.knowledgePoint || fallback?.subject || "本题"}」关键步骤存在理解偏差，建议先核对核心条件再推导。`,
        knowledgeTags:
          knowledgeTags.length > 0
            ? knowledgeTags.slice(0, 5)
            : [fallback?.knowledgePoint || fallback?.subject || "核心知识点"].filter(Boolean),
        reviewSuggestions:
          reviewSuggestions ||
          "先独立重做原题并口述每一步依据，再完成 1~2 道同类变式练习巩固。",
      };
    }
  }

  const plain = rawAIOutput.trim();
  const defaultTag = fallback?.knowledgePoint || fallback?.subject || "核心知识点";
  return {
    errorType: "思路断层",
    rootCause:
      plain ||
      `在「${defaultTag}」的审题与关键公式衔接处容易卡壳，建议先标出已知条件再列式。`,
    knowledgeTags: [defaultTag],
    reviewSuggestions:
      "建议先对照参考正解补全缺失步骤，24 小时后遮住答案重做 1 遍并尝试 1 道变式题。",
  };
}

/**
 * 将学生微调后的错因诊断草稿转为现有错题记录的可落库字段（零后端迁移）。
 */
export function formatMistakeDiagnosisForRecord(
  draft: MistakeDiagnosisDraft,
): {
  errorReason: string;
  notes: string;
  knowledgePoint?: string;
} {
  const cleanType = draft.errorType.trim() || "错因诊断";
  const cleanCause = draft.rootCause.trim();
  const cleanTags = draft.knowledgeTags.map((t) => t.trim()).filter(Boolean);
  const cleanReview = draft.reviewSuggestions.trim();

  const errorReason = cleanCause ? `【${cleanType}】${cleanCause}` : `【${cleanType}】`;
  const noteParts: string[] = [];
  if (cleanTags.length > 0) {
    noteParts.push(`知识点标签：${cleanTags.join("、")}`);
  }
  if (cleanReview) {
    noteParts.push(`复习建议：${cleanReview}`);
  }

  return {
    errorReason,
    notes: noteParts.join("\n"),
    knowledgePoint: cleanTags[0] || undefined,
  };
}

/**
 * 解析家长端结构化周报草稿（本周亮点、待关注薄弱项、3 条下周家庭陪伴建议）。
 */
export function parseParentWeeklyReportDraft(
  rawAIOutput: string,
  childName: string,
  fallbackReport?: ParentWeeklyReportWithChecklist | null,
): ParentWeeklyReportDraft {
  const defaultTitle = `${childName} 本周学习成长周报`;
  const defaultSummary =
    fallbackReport?.summary ||
    `${childName} 本周保持了稳定的学习节奏，课堂与日常作业均有积极进展，继续以温和鼓励陪伴前行。`;
  const defaultHighlights =
    fallbackReport?.highlights && fallbackReport.highlights.length > 0
      ? fallbackReport.highlights.slice(0, 4)
      : [
          `${childName} 本周能够按时跟进课堂节奏，主动完成主要学习任务。`,
          "在遇到较难题型时愿意动笔尝试并记录反思。",
        ];
  const defaultWeakPoints =
    fallbackReport?.weakPoints && fallbackReport.weakPoints.length > 0
      ? fallbackReport.weakPoints.slice(0, 3)
      : ["部分综合题的审题与步骤完整性还可以更从容一些。"];
  const defaultTips: [string, string, string] = [
    `花 10 分钟请 ${childName} 当「小老师」，讲一道本周最有成就感的题目。`,
    "睡前一起翻看 1~2 道错题避坑便签，只聊思路不催进度。",
    "周末预留一段无打扰的轻松阅读或户外活动时间，帮孩子充能。",
  ];

  const parsed = extractJsonBlock(rawAIOutput);
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const rec = parsed as Record<string, unknown>;
    const title = String(rec.title ?? "").trim() || defaultTitle;
    const summary = String(rec.summary ?? "").trim() || defaultSummary;
    const highlights = toStringArray(rec.highlights);
    const weakPoints = toStringArray(rec.weakPoints ?? rec.focusAreas);
    const rawTips = toStringArray(
      rec.companionshipTips ?? rec.parentTips ?? rec.homeSuggestions,
    );
    const tips: [string, string, string] = [
      rawTips[0] || defaultTips[0],
      rawTips[1] || defaultTips[1],
      rawTips[2] || defaultTips[2],
    ];

    return {
      title,
      summary,
      highlights: highlights.length > 0 ? highlights.slice(0, 5) : defaultHighlights,
      weakPoints: weakPoints.length > 0 ? weakPoints.slice(0, 4) : defaultWeakPoints,
      companionshipTips: tips,
    };
  }

  return {
    title: defaultTitle,
    summary: defaultSummary,
    highlights: defaultHighlights,
    weakPoints: defaultWeakPoints,
    companionshipTips: defaultTips,
  };
}

/**
 * 将确认后的家长周报草稿格式化为便于微信/家校分享的纯文本摘要。
 */
export function formatWeeklyReportDraftShareText(
  draft: ParentWeeklyReportDraft,
  childName: string,
): string {
  const lines: string[] = [
    `【${draft.title || `${childName} 本周学习周报`}】`,
    draft.summary.trim(),
    "",
    "本周亮点：",
    ...draft.highlights.filter(Boolean).map((h, i) => `${i + 1}. ${h}`),
    "",
    "待关注薄弱项：",
    ...draft.weakPoints.filter(Boolean).map((w, i) => `${i + 1}. ${w}`),
    "",
    "下周家庭陪伴建议：",
    ...draft.companionshipTips.filter(Boolean).map((t, i) => `${i + 1}. ${t}`),
  ];
  return lines.join("\n").trim();
}

export interface RequestStructuredAIDraftOptions<T> {
  role: WorkspaceRole;
  scenario: AIStructuredDraftScenarioId;
  mode?: string;
  activeTab: string;
  tabLabel: string;
  input: string;
  contextHint?: string;
  parse: (rawText: string) => T;
  userId?: string | null;
  classId?: string | null;
  studentId?: string | null;
  signal?: AbortSignal;
  onProgress?: (streamedText: string) => void;
}

/**
 * 调用服务端权威结构化草稿接口 POST /api/ai/structured-draft（零客户端 system 消息），
 * 自动携带用户 BYOK 配置与上下文边界。
 */
export async function requestStructuredAIDraft<T>({
  role,
  scenario,
  mode,
  activeTab,
  tabLabel,
  input,
  contextHint,
  parse,
  userId,
  classId,
  studentId,
  signal,
  onProgress,
}: RequestStructuredAIDraftOptions<T>): Promise<T> {
  const aiConfig = getActiveProviderRequestConfig(loadClientAISettings(userId));
  let accumulated = "";
  const agentContext: AgentContextPayload = {
    role,
    activeTab,
    tabLabel,
    ...(classId ? { classId } : {}),
    ...(studentId ? { studentId } : {}),
  };

  const res = await streamAIStructuredDraft(
    {
      scenario,
      ...(mode ? { mode } : {}),
      input,
      ...(contextHint ? { contextHint } : {}),
      locale: "zh-CN",
      studentId: studentId ?? undefined,
      classId: classId ?? undefined,
      agentContext,
      ...(aiConfig.provider ? { provider: aiConfig.provider } : {}),
      ...(aiConfig.model ? { model: aiConfig.model } : {}),
      ...(aiConfig.apiKey ? { apiKey: aiConfig.apiKey } : {}),
      ...(aiConfig.baseUrl ? { baseUrl: aiConfig.baseUrl } : {}),
    },
    {
      signal,
      onDelta: (delta) => {
        accumulated += delta;
        onProgress?.(accumulated);
      },
    },
  );

  return parse(accumulated || res.reply || "");
}
