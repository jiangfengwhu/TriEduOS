import type {
  AssignmentCategory,
  AssignmentExtensionItem,
  AssignmentItem,
  AssignmentQuestion,
  AssignmentRubricItem,
  ClassStudentSummary,
  CloneAssignmentRequest,
  GradeReleasePolicy,
  LessonPlanToAssignmentDraft,
  QuestionAnalyticsItem,
  QuestionAnalyticsOptionItem,
  QuestionScoreItem,
  RemindMissingSubmissionsResponse,
  SubmissionItem,
} from "@shared/types";
import type { RecordedVoicePayload } from "@/features/shared/VoiceRecorderBar";

export type AssignmentDrawerSlot = "none" | "bank" | "exam" | "reuse";
export type AssignmentTargetMode = "all" | "groups" | "students";

export interface TeacherAssignmentDraftData {
  titleZh: string;
  titleEn: string;
  descriptionZh: string;
  descriptionEn: string;
  dueAt: string;
  publishAt: string;
  assignmentType: AssignmentCategory;
  maxScore: string;
  status: "draft" | "published" | "closed";
  rubric: AssignmentRubricItem[];
  gradeReleasePolicy: GradeReleasePolicy;
  targetMode: AssignmentTargetMode;
  selectedTargetGroupIds: string[];
  selectedTargetStudentIds: string[];
  textbookId: string;
  chapterId: string;
  lateWindowMinutes: number;
  lateDeductPercent: number;
  timeLimitGraceSeconds: number;
  attachmentKey: string;
}

export interface GradingDraftSnapshot {
  scoreInput: number;
  scoreTouched?: boolean;
  feedbackInput: string;
  recordedVoice: RecordedVoicePayload | null;
  clearSavedVoice: boolean;
  rubricScores: Record<string, number>;
}

export interface AssignmentEditorSession {
  nonce: number;
  editingAsg: AssignmentItem | null;
  initialSlot: AssignmentDrawerSlot;
  prefillDraft?: LessonPlanToAssignmentDraft | null;
  reuseSourceAssignment?: AssignmentItem | null;
  initialBankSearchQuery?: string;
}

export const DEFAULT_RUBRIC_ITEMS: AssignmentRubricItem[] = [
  { criterion: "解题思路与步骤完整度", maxPoints: 50, description: "逻辑清晰、步骤规范" },
  { criterion: "计算准确与规范作答", maxPoints: 50, description: "结果正确、书写工整" },
];

export const READONLY_QUESTION_TYPE_LABELS: Record<string, string> = {
  single_choice: "单选题",
  multi_choice: "多选题",
  fill_blank: "填空题",
  short_answer: "简答题",
  essay: "论述/解答题",
  true_false: "判断题",
};

export const ASSIGNMENT_CARD_SEED_POOL_SIZE = 6;

function hashAssignmentSeedKey(raw: string): number {
  let hash = 0;
  for (let i = 0; i < raw.length; i += 1) {
    hash = (hash * 31 + raw.charCodeAt(i)) >>> 0;
  }
  return hash;
}

export function resolvePooledAssignmentCardSeed(assignmentId: string): string {
  const bucket = hashAssignmentSeedKey(assignmentId) % ASSIGNMENT_CARD_SEED_POOL_SIZE;
  return `asg-card-pool-${bucket}`;
}

export interface AssignmentStatusStamp {
  text: string;
  ink: "green" | "ink" | "ink-you";
  seedKey: "live" | "closed" | "draft";
  isOverdue: boolean;
}

export function resolveAssignmentStatusStamp(
  assignment: Pick<AssignmentItem, "status" | "dueAt">,
  locale: string = "zh-CN",
  now: Date = new Date(),
): AssignmentStatusStamp {
  const isZh = locale.toLowerCase().startsWith("zh");
  if (assignment.status === "draft") {
    return {
      text: isZh ? "草稿" : "DRAFT",
      ink: "ink-you",
      seedKey: "draft",
      isOverdue: false,
    };
  }
  const dueMs = assignment.dueAt ? Date.parse(assignment.dueAt) : Number.NaN;
  const isOverdue = !Number.isNaN(dueMs) && dueMs < now.getTime();
  if (assignment.status === "closed" || isOverdue) {
    return {
      text: isZh ? "已截止" : "CLOSED",
      ink: "ink",
      seedKey: "closed",
      isOverdue: true,
    };
  }
  return {
    text: isZh ? "进行中" : "LIVE",
    ink: "green",
    seedKey: "live",
    isOverdue: false,
  };
}

export interface AssignmentProgressBadge {
  text: string;
  submittedCount: number;
  totalStudents: number | null;
  gradedCount: number | null;
  pendingCount: number;
}

export function formatAssignmentProgressBadge(
  assignment: Pick<
    AssignmentItem,
    "submittedCount" | "totalStudents" | "draftGradedCount" | "releasedGradedCount"
  >,
): AssignmentProgressBadge | null {
  const hasSubmitted = typeof assignment.submittedCount === "number";
  const hasTotal = typeof assignment.totalStudents === "number" && assignment.totalStudents >= 0;
  if (!hasSubmitted && !hasTotal) return null;

  const submittedCount = Math.max(0, assignment.submittedCount ?? 0);
  const totalStudents = hasTotal ? Math.max(0, assignment.totalStudents ?? 0) : null;
  const hasGradedStats =
    typeof assignment.draftGradedCount === "number" ||
    typeof assignment.releasedGradedCount === "number";
  const gradedCount = hasGradedStats
    ? Math.max(0, (assignment.draftGradedCount ?? 0) + (assignment.releasedGradedCount ?? 0))
    : null;
  const pendingCount = gradedCount !== null ? Math.max(0, submittedCount - gradedCount) : 0;

  const base =
    totalStudents !== null ? `已交 ${submittedCount}/${totalStudents}` : `已交 ${submittedCount}`;
  let text = base;
  if (gradedCount !== null) {
    if (pendingCount > 0) {
      text = `${base} · 待批 ${pendingCount}`;
    } else if (submittedCount > 0) {
      text = `${base} · 已批完`;
    }
  }

  return {
    text,
    submittedCount,
    totalStudents,
    gradedCount,
    pendingCount,
  };
}

export function resolvePooledAssignmentStampSeed(statusText: string): string {
  const normalized = statusText.trim().toLowerCase() || "draft";
  return `asg-st-${normalized}`;
}

function normalizeObjectiveTextForMatch(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/，/g, ",")
    .replace(/。/g, ".")
    .replace(/：/g, ":")
    .replace(/；/g, ";")
    .replace(/\s+/g, "");
}

function extractOptionLetterLocal(raw: string): string {
  const trimmed = raw.trim();
  if (/^[A-Za-z]$/.test(trimmed)) return trimmed.toUpperCase();
  const m = trimmed.match(/^([A-Za-z])\s*[.、:：)）]\s*/);
  return m ? m[1].toUpperCase() : "";
}

function stripOptionPrefixLocal(raw: string): string {
  return raw.trim().replace(/^[A-Za-z]\s*[.、:：)）]\s*/, "").trim();
}

export function normalizeQuestionOptionAnalytics(
  question: Pick<
    QuestionAnalyticsItem,
    "answerKey" | "answeredCount" | "optionDistribution" | "mostConfusingDistractor"
  >,
  assignmentOptions?: string[],
): {
  optionDistribution: QuestionAnalyticsOptionItem[];
  mostConfusingDistractor: string | null;
} {
  const rawDist = question.optionDistribution ?? [];
  if (rawDist.length === 0) {
    return { optionDistribution: [], mostConfusingDistractor: null };
  }

  const options = Array.isArray(assignmentOptions) ? assignmentOptions : [];
  const textToLetter = new Map<string, string>();
  const letterToDisplay = new Map<string, string>();
  options.forEach((opt, idx) => {
    const letter = extractOptionLetterLocal(opt) || String.fromCharCode(65 + idx);
    const fullNorm = normalizeObjectiveTextForMatch(opt);
    const bodyNorm = normalizeObjectiveTextForMatch(stripOptionPrefixLocal(opt));
    if (fullNorm) textToLetter.set(fullNorm, letter);
    if (bodyNorm) textToLetter.set(bodyNorm, letter);
    letterToDisplay.set(letter, letter);
  });

  const canonicalize = (raw: string): string => {
    const trimmed = raw.trim();
    if (!trimmed) return "";
    const fullNorm = normalizeObjectiveTextForMatch(trimmed);
    const bodyNorm = normalizeObjectiveTextForMatch(stripOptionPrefixLocal(trimmed));
    if (fullNorm && textToLetter.has(fullNorm)) return textToLetter.get(fullNorm)!;
    if (bodyNorm && textToLetter.has(bodyNorm)) return textToLetter.get(bodyNorm)!;
    const letter = extractOptionLetterLocal(trimmed);
    if (letter && (letterToDisplay.size === 0 || letterToDisplay.has(letter))) {
      return letter;
    }
    return trimmed;
  };

  const answerKeyRaw = (question.answerKey ?? "").trim();
  const canonicalAnswer = answerKeyRaw ? canonicalize(answerKeyRaw) : "";
  const answerFullNorm = answerKeyRaw ? normalizeObjectiveTextForMatch(answerKeyRaw) : "";
  const answerBodyNorm = answerKeyRaw
    ? normalizeObjectiveTextForMatch(stripOptionPrefixLocal(answerKeyRaw))
    : "";

  const isBucketCorrect = (label: string, flagFromApi: boolean): boolean => {
    if (flagFromApi) return true;
    if (!answerKeyRaw) return false;
    const canonicalLabel = canonicalize(label);
    if (canonicalAnswer && canonicalLabel.toUpperCase() === canonicalAnswer.toUpperCase()) {
      return true;
    }
    const labelFullNorm = normalizeObjectiveTextForMatch(label);
    const labelBodyNorm = normalizeObjectiveTextForMatch(stripOptionPrefixLocal(label));
    if (answerFullNorm && labelFullNorm === answerFullNorm) return true;
    if (answerBodyNorm && labelBodyNorm && labelBodyNorm === answerBodyNorm) return true;
    return false;
  };

  const merged = new Map<
    string,
    { option: string; count: number; isCorrect: boolean }
  >();
  const order: string[] = [];

  for (const item of rawDist) {
    const canonical = canonicalize(item.option) || item.option;
    const isCorr = isBucketCorrect(item.option, Boolean(item.isCorrect)) || isBucketCorrect(canonical, false);
    const existing = merged.get(canonical);
    if (existing) {
      existing.count += item.count;
      existing.isCorrect = existing.isCorrect || isCorr;
    } else {
      merged.set(canonical, {
        option: canonical,
        count: item.count,
        isCorrect: isCorr,
      });
      order.push(canonical);
    }
  }

  const totalCount = Math.max(
    question.answeredCount ?? 0,
    Array.from(merged.values()).reduce((sum, item) => sum + item.count, 0),
  );

  let maxWrongCount = 0;
  let mostConfusing: string | null = null;
  for (const key of order) {
    const entry = merged.get(key)!;
    if (!entry.isCorrect && entry.count > maxWrongCount) {
      maxWrongCount = entry.count;
      mostConfusing = entry.option;
    }
  }

  const optionDistribution: QuestionAnalyticsOptionItem[] = order.map((key) => {
    const entry = merged.get(key)!;
    const percent = totalCount > 0 ? Math.round((entry.count / totalCount) * 10000) / 100 : 0;
    return {
      option: entry.option,
      count: entry.count,
      percent,
      isCorrect: entry.isCorrect,
      isDistractor: !entry.isCorrect && mostConfusing !== null && entry.option === mostConfusing,
    };
  });

  return {
    optionDistribution,
    mostConfusingDistractor: mostConfusing,
  };
}

export function resolveSubmissionAttachmentKeysLocal(
  attachmentKeys?: string[] | null,
  attachmentKey?: string | null,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  if (Array.isArray(attachmentKeys)) {
    for (const raw of attachmentKeys) {
      const k = typeof raw === "string" ? raw.trim() : "";
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(k);
    }
  }
  const single = typeof attachmentKey === "string" ? attachmentKey.trim() : "";
  if (single && !seen.has(single)) {
    out.unshift(single);
  }
  return out;
}

export function buildInitialQuestionScoresMap(
  questions: AssignmentQuestion[] | undefined,
  submission: SubmissionItem | null,
): Record<string, number> {
  const map: Record<string, number> = {};
  if (!questions || questions.length === 0) return map;
  const existing = new Map<string, QuestionScoreItem>();
  for (const item of submission?.questionScores ?? []) {
    if (item.questionId) existing.set(item.questionId, item);
  }
  for (const q of questions) {
    const saved = existing.get(q.id);
    if (saved && typeof saved.score === "number" && Number.isFinite(saved.score)) {
      map[q.id] = saved.score;
    }
  }
  return map;
}

export function hasAnyQuestionScoreEntry(
  questions: AssignmentQuestion[] | undefined,
  scoresMap: Record<string, number>,
): boolean {
  if (!questions || questions.length === 0) return false;
  return questions.some((q) => {
    const val = scoresMap[q.id];
    return typeof val === "number" && Number.isFinite(val);
  });
}

export function computeQuestionScoresTotal(
  questions: AssignmentQuestion[] | undefined,
  scoresMap: Record<string, number>,
): number {
  if (!questions || questions.length === 0) return 0;
  return questions.reduce((sum, q) => sum + (Number(scoresMap[q.id]) || 0), 0);
}

export function buildQuestionScoresPayload(
  questions: AssignmentQuestion[] | undefined,
  scoresMap: Record<string, number>,
): QuestionScoreItem[] | undefined {
  if (!questions || questions.length === 0) return undefined;
  return questions.map((q) => {
    const maxPoints = Number(q.points) > 0 ? Number(q.points) : 10;
    const score = Math.max(0, Math.min(maxPoints, Number(scoresMap[q.id]) || 0));
    return {
      questionId: q.id,
      score,
      maxPoints,
    };
  });
}

export type GradingViewMode = "by_student" | "by_question";
export type QuestionQueueFilter = "all" | "pending" | "graded";

/**
 * 为提交列表生成稳定的匿名盲评序号标签（如「匿名学生 #01」）。
 * 按原始提交列表顺序分配，切换筛选条件不会改变编号。
 */
export function buildBlindStudentLabelMap(submissions: SubmissionItem[]): Map<string, string> {
  const map = new Map<string, string>();
  submissions.forEach((sub, idx) => {
    const seq = String(idx + 1).padStart(2, "0");
    map.set(sub.id, `匿名学生 #${seq}`);
  });
  return map;
}

export function getStudentDisplayName(
  submission: Pick<SubmissionItem, "id" | "studentName"> | null | undefined,
  blindMode: boolean,
  blindLabelMap: Map<string, string>,
): string {
  if (!submission) return "";
  if (!blindMode) return submission.studentName;
  return blindLabelMap.get(submission.id) ?? "匿名学生 #01";
}

export function getQuestionScoreEntry(
  submission: Pick<SubmissionItem, "questionScores"> | null | undefined,
  questionId: string | null | undefined,
): QuestionScoreItem | null {
  if (!submission || !questionId) return null;
  const entry = (submission.questionScores ?? []).find(
    (item) => item.questionId === questionId && typeof item.score === "number" && Number.isFinite(item.score),
  );
  return entry ?? null;
}

export function hasQuestionScoreForSubmission(
  submission: Pick<SubmissionItem, "questionScores"> | null | undefined,
  questionId: string | null | undefined,
): boolean {
  return getQuestionScoreEntry(submission, questionId) !== null;
}

export function computeQuestionGradingProgress(
  submissions: SubmissionItem[],
  questions: AssignmentQuestion[] | undefined,
): Record<string, { graded: number; total: number }> {
  const result: Record<string, { graded: number; total: number }> = {};
  const total = submissions.length;
  for (const q of questions ?? []) {
    let graded = 0;
    for (const sub of submissions) {
      if (hasQuestionScoreForSubmission(sub, q.id)) {
        graded += 1;
      }
    }
    result[q.id] = { graded, total };
  }
  return result;
}

export function filterSubmissionsByQuestion(
  submissions: SubmissionItem[],
  questionId: string | null,
  filter: QuestionQueueFilter,
): SubmissionItem[] {
  if (!questionId || filter === "all") return submissions;
  if (filter === "graded") {
    return submissions.filter((sub) => hasQuestionScoreForSubmission(sub, questionId));
  }
  return submissions.filter((sub) => !hasQuestionScoreForSubmission(sub, questionId));
}

export function findNextPendingSubmissionForQuestion(
  submissions: SubmissionItem[],
  questionId: string,
  currentSubmissionId: string | null,
): SubmissionItem | null {
  if (submissions.length === 0) return null;
  const currentIdx = currentSubmissionId
    ? submissions.findIndex((s) => s.id === currentSubmissionId)
    : -1;
  const total = submissions.length;

  // 优先找当前位置之后（含环绕）下一位本题待批学生
  for (let offset = 1; offset <= total; offset += 1) {
    const candidate = submissions[(currentIdx + offset + total) % total];
    if (candidate && candidate.id !== currentSubmissionId && !hasQuestionScoreForSubmission(candidate, questionId)) {
      return candidate;
    }
  }

  // 若全部学生本题均已批完，则顺延切至下一位（若不止 1 人）
  if (total > 1 && currentIdx >= 0) {
    return submissions[(currentIdx + 1) % total] ?? null;
  }
  return null;
}

export function pickInitialGradingQuestionId(
  questions: AssignmentQuestion[] | undefined,
): string | null {
  if (!questions || questions.length === 0) return null;
  const subjectiveTypes = new Set(["short-answer", "short_answer", "problem-solving", "essay"]);
  const firstSubjective = questions.find((q) => subjectiveTypes.has(q.type));
  return (firstSubjective ?? questions[0])?.id ?? null;
}

export function formatGradingVersionTriggerLabel(triggerEvent: string): string {
  switch (triggerEvent) {
    case "return":
      return "退回订正快照";
    case "resubmit":
      return "订正重交";
    case "submit":
      return "提交记录";
    case "current":
      return "当前版本";
    case "regrade_snapshot":
      return "重评快照";
    case "paper_scan_overwrite":
      return "扫卷覆盖快照";
    default:
      return "历史版本";
  }
}

export function buildDefaultAssignmentDueAt(now = new Date()): string {
  const target = new Date(now.getTime() + 3 * 86400_000);
  target.setHours(21, 0, 0, 0);
  const year = target.getFullYear();
  const month = String(target.getMonth() + 1).padStart(2, "0");
  const day = String(target.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}T21:00`;
}

export function buildAssignmentDraftEntityId(
  editingId: string | null | undefined,
  selectedClassId: string | null | undefined,
): string {
  const trimmedEditing = editingId?.trim();
  if (trimmedEditing) return trimmedEditing;
  const trimmedClass = selectedClassId?.trim();
  return `new:${trimmedClass || "unassigned"}`;
}

export function buildCloneAssignmentPayload(input: {
  targetClassIds: string[];
  dueAt?: string;
  publishAt?: string | null;
  status?: "draft" | "published" | "closed";
}): CloneAssignmentRequest {
  const seen = new Set<string>();
  const targetClassIds: string[] = [];
  for (const rawId of input.targetClassIds) {
    const id = rawId.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    targetClassIds.push(id);
  }

  const payload: CloneAssignmentRequest = {
    targetClassIds,
    status:
      input.status === "draft" || input.status === "published" || input.status === "closed"
        ? input.status
        : "published",
  };

  const trimmedDue = input.dueAt?.trim() ?? "";
  if (trimmedDue) {
    const parsedDue = new Date(trimmedDue);
    if (!Number.isNaN(parsedDue.getTime())) {
      payload.dueAt = parsedDue.toISOString();
    }
  }

  const trimmedPublish = input.publishAt?.trim() ?? "";
  if (trimmedPublish) {
    const parsedPublish = new Date(trimmedPublish);
    if (!Number.isNaN(parsedPublish.getTime())) {
      payload.publishAt = parsedPublish.toISOString();
    }
  } else {
    payload.publishAt = null;
  }

  return payload;
}

export function buildCreateTargetClassIds(
  primaryClassId: string,
  selectedClassIds: string[],
): string[] {
  const primary = primaryClassId.trim();
  const seen = new Set<string>(primary ? [primary] : []);
  const extra: string[] = [];
  for (const rawId of selectedClassIds) {
    const id = rawId.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    extra.push(id);
  }
  return extra;
}

export function formatDateTimeLocalInput(raw?: string | null): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return "";
  const year = parsed.getFullYear();
  const month = String(parsed.getMonth() + 1).padStart(2, "0");
  const day = String(parsed.getDate()).padStart(2, "0");
  const hours = String(parsed.getHours()).padStart(2, "0");
  const minutes = String(parsed.getMinutes()).padStart(2, "0");
  return `${year}-${month}-${day}T${hours}:${minutes}`;
}

const VALID_ASSIGNMENT_CATEGORIES: ReadonlySet<AssignmentCategory> = new Set<AssignmentCategory>([
  "homework",
  "quiz",
  "midterm",
  "final",
  "participation",
]);

function normalizeAssignmentCategory(
  value: unknown,
  fallback: AssignmentCategory = "homework",
): AssignmentCategory {
  if (typeof value === "string") {
    const trimmed = value.trim() as AssignmentCategory;
    if (VALID_ASSIGNMENT_CATEGORIES.has(trimmed)) {
      return trimmed;
    }
  }
  return fallback;
}

function normalizeAssignmentStatus(
  value: unknown,
): "draft" | "published" | "closed" | undefined {
  if (value === "draft" || value === "published" || value === "closed") {
    return value;
  }
  return undefined;
}

function normalizeClassIdList(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of values) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

/**
 * 将 AI 审批卡片（create_class_assignment）的 draftParams 完整映射为 LessonPlanToAssignmentDraft，
 * 完整覆盖 classId、targetClassIds、titleZh、titleEn、descriptionZh、descriptionEn、
 * dueAt、publishAt、assignmentType、status 与 maxScore 全部 11 个可编辑字段。
 */
export function buildAssignmentPrefillDraftFromAgent(
  draft: Record<string, unknown>,
  options?: { fallbackClassId?: string; entityLabel?: string },
): LessonPlanToAssignmentDraft {
  const titleZh =
    (typeof draft.titleZh === "string" && draft.titleZh.trim()) ||
    (typeof draft.title === "string" && draft.title.trim()) ||
    options?.entityLabel?.trim() ||
    "AI 作业草稿";
  const titleEn =
    typeof draft.titleEn === "string" && draft.titleEn.trim()
      ? draft.titleEn.trim()
      : undefined;
  const descriptionZh =
    (typeof draft.descriptionZh === "string" && draft.descriptionZh.trim()) ||
    (typeof draft.description === "string" && draft.description.trim()) ||
    "";
  const descriptionEn =
    typeof draft.descriptionEn === "string" && draft.descriptionEn.trim()
      ? draft.descriptionEn.trim()
      : undefined;
  const knowledgePoints = Array.isArray(draft.knowledgePoints)
    ? draft.knowledgePoints.filter(
        (item): item is string => typeof item === "string" && item.trim().length > 0,
      )
    : [];
  const questions = Array.isArray(draft.questions)
    ? (draft.questions as AssignmentQuestion[])
    : [];
  const targetClassId =
    typeof draft.classId === "string" && draft.classId.trim()
      ? draft.classId.trim()
      : options?.fallbackClassId;
  const targetClassIds = normalizeClassIdList(draft.targetClassIds);
  const dueAt =
    typeof draft.dueAt === "string" && draft.dueAt.trim() ? draft.dueAt.trim() : undefined;
  const publishAt =
    typeof draft.publishAt === "string" && draft.publishAt.trim()
      ? draft.publishAt.trim()
      : draft.publishAt === null
        ? null
        : undefined;
  const assignmentType =
    typeof draft.assignmentType === "string" &&
    VALID_ASSIGNMENT_CATEGORIES.has(draft.assignmentType.trim() as AssignmentCategory)
      ? (draft.assignmentType.trim() as AssignmentCategory)
      : undefined;
  const status = normalizeAssignmentStatus(draft.status);
  const parsedMaxScore =
    typeof draft.maxScore === "number"
      ? draft.maxScore
      : typeof draft.maxScore === "string" && draft.maxScore.trim()
        ? Number(draft.maxScore)
        : NaN;
  const maxScore =
    Number.isFinite(parsedMaxScore) && parsedMaxScore > 0 ? parsedMaxScore : undefined;

  return {
    titleZh,
    titleEn,
    descriptionZh,
    descriptionEn,
    subject: typeof draft.subject === "string" ? draft.subject.trim() : undefined,
    textbookId: typeof draft.textbookId === "string" ? draft.textbookId.trim() : null,
    chapterId: typeof draft.chapterId === "string" ? draft.chapterId.trim() : null,
    knowledgePoints,
    questions,
    layerFilter: "all",
    targetClassId,
    ...(targetClassIds.length > 0 ? { targetClassIds } : {}),
    ...(dueAt ? { dueAt } : {}),
    ...(publishAt !== undefined ? { publishAt } : {}),
    ...(assignmentType ? { assignmentType } : {}),
    ...(status ? { status } : {}),
    ...(maxScore !== undefined ? { maxScore } : {}),
  };
}

/**
 * 将 LessonPlanToAssignmentDraft 应用到作业编辑器表单快照与目标班级列表，
 * 确保全部 11 个 HITL 字段与扩展字段均无损回填。
 */
export function resolveAssignmentPrefillFormValues(
  draft: LessonPlanToAssignmentDraft,
  options: { activeClassId?: string; fallbackDueAt: string },
): { snapshot: TeacherAssignmentDraftData; selectedTargetClassIds: string[] } {
  const baseline = createEmptyAssignmentDraftBaseline(options.fallbackDueAt);
  const explicitMaxScore =
    typeof draft.maxScore === "number" && Number.isFinite(draft.maxScore) && draft.maxScore > 0
      ? draft.maxScore
      : null;
  const computedMaxScore =
    explicitMaxScore ??
    (draft.questions && draft.questions.length > 0
      ? draft.questions.reduce((sum, q) => sum + (Number(q.points) || 0), 0) || 100
      : 100);
  const resolvedTargetMode: AssignmentTargetMode =
    draft.targetStudentIds && draft.targetStudentIds.length > 0
      ? "students"
      : draft.targetGroupIds && draft.targetGroupIds.length > 0
        ? "groups"
        : "all";
  const resolvedDueAt = formatDateTimeLocalInput(draft.dueAt) || baseline.dueAt;
  const resolvedPublishAt = formatDateTimeLocalInput(draft.publishAt);
  const resolvedAssignmentType = normalizeAssignmentCategory(
    draft.assignmentType,
    baseline.assignmentType,
  );
  const resolvedStatus = normalizeAssignmentStatus(draft.status) ?? baseline.status;

  const primaryClassId = draft.targetClassId?.trim() || options.activeClassId?.trim() || "";
  const extraClassIds = normalizeClassIdList(draft.targetClassIds);
  const mergedClassIds: string[] = [];
  const seenClasses = new Set<string>();
  for (const cid of [primaryClassId, ...extraClassIds]) {
    if (!cid || seenClasses.has(cid)) continue;
    seenClasses.add(cid);
    mergedClassIds.push(cid);
  }

  return {
    snapshot: {
      ...baseline,
      titleZh: draft.titleZh || "",
      titleEn: draft.titleEn?.trim() || "",
      descriptionZh: draft.descriptionZh || "",
      descriptionEn: draft.descriptionEn?.trim() || "",
      dueAt: resolvedDueAt,
      publishAt: resolvedPublishAt,
      assignmentType: resolvedAssignmentType,
      maxScore: String(computedMaxScore),
      status: resolvedStatus,
      targetMode: resolvedTargetMode,
      selectedTargetGroupIds: draft.targetGroupIds ?? [],
      selectedTargetStudentIds: draft.targetStudentIds ?? [],
      textbookId: draft.textbookId ?? "",
      chapterId: draft.chapterId ?? "",
    },
    selectedTargetClassIds: mergedClassIds,
  };
}

export function createEmptyAssignmentDraftBaseline(dueAt: string): TeacherAssignmentDraftData {
  return {
    titleZh: "",
    titleEn: "",
    descriptionZh: "",
    descriptionEn: "",
    dueAt,
    publishAt: "",
    assignmentType: "homework",
    maxScore: "100",
    status: "published",
    rubric: DEFAULT_RUBRIC_ITEMS,
    gradeReleasePolicy: "immediate",
    targetMode: "all",
    selectedTargetGroupIds: [],
    selectedTargetStudentIds: [],
    textbookId: "",
    chapterId: "",
    lateWindowMinutes: 0,
    lateDeductPercent: 0,
    timeLimitGraceSeconds: 0,
    attachmentKey: "",
  };
}

export function createAssignmentBaselineFromItem(asg: AssignmentItem): TeacherAssignmentDraftData {
  const groupIds = Array.isArray(asg.targetGroupIds) ? asg.targetGroupIds : [];
  const studentIds = Array.isArray(asg.targetStudentIds) ? asg.targetStudentIds : [];
  const targetMode: AssignmentTargetMode =
    groupIds.length > 0 ? "groups" : studentIds.length > 0 ? "students" : "all";
  return {
    titleZh: asg.titleZh,
    titleEn: asg.titleEn && asg.titleEn !== asg.titleZh ? asg.titleEn : "",
    descriptionZh: asg.descriptionZh,
    descriptionEn:
      asg.descriptionEn && asg.descriptionEn !== asg.descriptionZh ? asg.descriptionEn : "",
    dueAt: formatDateTimeLocalInput(asg.dueAt) || (asg.dueAt || new Date().toISOString()).slice(0, 16),
    publishAt: formatDateTimeLocalInput(asg.publishAt),
    assignmentType: normalizeAssignmentCategory(asg.assignmentType, "homework"),
    maxScore: String(asg.maxScore ?? 100),
    status: asg.status,
    rubric: asg.rubric && asg.rubric.length > 0 ? asg.rubric : DEFAULT_RUBRIC_ITEMS,
    gradeReleasePolicy: asg.gradeReleasePolicy === "manual" ? "manual" : "immediate",
    targetMode,
    selectedTargetGroupIds: [...groupIds],
    selectedTargetStudentIds: [...studentIds],
    textbookId: asg.textbookId ?? "",
    chapterId: asg.chapterId ?? "",
    lateWindowMinutes: typeof asg.lateWindowMinutes === "number" ? asg.lateWindowMinutes : 0,
    lateDeductPercent: typeof asg.lateDeductPercent === "number" ? asg.lateDeductPercent : 0,
    timeLimitGraceSeconds:
      typeof asg.timeLimitGraceSeconds === "number" ? asg.timeLimitGraceSeconds : 0,
    attachmentKey: asg.attachmentKey ?? "",
  };
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function toNonNegativeNumber(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * Normalizes a restored localStorage draft (including legacy version: 1 drafts missing newer fields)
 * with type guards and safe defaults.
 */
export function normalizeRestoredAssignmentDraft(
  raw: Partial<TeacherAssignmentDraftData> | null | undefined,
  fallbackDueAt: string,
): TeacherAssignmentDraftData {
  const base = createEmptyAssignmentDraftBaseline(fallbackDueAt);
  if (!raw || typeof raw !== "object") return base;

  const status =
    raw.status === "draft" || raw.status === "published" || raw.status === "closed"
      ? raw.status
      : base.status;
  const gradeReleasePolicy: GradeReleasePolicy =
    raw.gradeReleasePolicy === "manual" || raw.gradeReleasePolicy === "immediate"
      ? raw.gradeReleasePolicy
      : base.gradeReleasePolicy;
  const targetMode: AssignmentTargetMode =
    raw.targetMode === "all" || raw.targetMode === "groups" || raw.targetMode === "students"
      ? raw.targetMode
      : base.targetMode;
  const rubric =
    Array.isArray(raw.rubric) && raw.rubric.length > 0
      ? raw.rubric
          .filter(
            (item): item is AssignmentRubricItem =>
              Boolean(item) &&
              typeof item.criterion === "string" &&
              typeof item.maxPoints === "number",
          )
          .map((item) => ({
            criterion: item.criterion,
            maxPoints: item.maxPoints,
            description: typeof item.description === "string" ? item.description : "",
          }))
      : base.rubric;

  return {
    titleZh: typeof raw.titleZh === "string" ? raw.titleZh : base.titleZh,
    titleEn: typeof raw.titleEn === "string" ? raw.titleEn : base.titleEn,
    descriptionZh: typeof raw.descriptionZh === "string" ? raw.descriptionZh : base.descriptionZh,
    descriptionEn: typeof raw.descriptionEn === "string" ? raw.descriptionEn : base.descriptionEn,
    dueAt: typeof raw.dueAt === "string" && raw.dueAt.trim() ? raw.dueAt : base.dueAt,
    publishAt: typeof raw.publishAt === "string" ? raw.publishAt : base.publishAt,
    assignmentType: normalizeAssignmentCategory(raw.assignmentType, base.assignmentType),
    maxScore:
      typeof raw.maxScore === "string" && raw.maxScore.trim()
        ? raw.maxScore
        : typeof raw.maxScore === "number"
          ? String(raw.maxScore)
          : base.maxScore,
    status,
    rubric: rubric.length > 0 ? rubric : base.rubric,
    gradeReleasePolicy,
    targetMode,
    selectedTargetGroupIds: toStringArray(raw.selectedTargetGroupIds),
    selectedTargetStudentIds: toStringArray(raw.selectedTargetStudentIds),
    textbookId: typeof raw.textbookId === "string" ? raw.textbookId : base.textbookId,
    chapterId: typeof raw.chapterId === "string" ? raw.chapterId : base.chapterId,
    lateWindowMinutes: toNonNegativeNumber(raw.lateWindowMinutes, base.lateWindowMinutes),
    lateDeductPercent: toNonNegativeNumber(raw.lateDeductPercent, base.lateDeductPercent),
    timeLimitGraceSeconds: toNonNegativeNumber(
      raw.timeLimitGraceSeconds,
      base.timeLimitGraceSeconds,
    ),
    attachmentKey: typeof raw.attachmentKey === "string" ? raw.attachmentKey : base.attachmentKey,
  };
}

export function isAssignmentDraftDirty(
  current: TeacherAssignmentDraftData,
  baseline: TeacherAssignmentDraftData,
): boolean {
  return (
    current.titleZh !== baseline.titleZh ||
    current.titleEn !== baseline.titleEn ||
    current.descriptionZh !== baseline.descriptionZh ||
    current.descriptionEn !== baseline.descriptionEn ||
    current.dueAt !== baseline.dueAt ||
    current.publishAt !== baseline.publishAt ||
    current.assignmentType !== baseline.assignmentType ||
    current.maxScore !== baseline.maxScore ||
    current.status !== baseline.status ||
    current.gradeReleasePolicy !== baseline.gradeReleasePolicy ||
    current.targetMode !== baseline.targetMode ||
    current.textbookId !== baseline.textbookId ||
    current.chapterId !== baseline.chapterId ||
    current.lateWindowMinutes !== baseline.lateWindowMinutes ||
    current.lateDeductPercent !== baseline.lateDeductPercent ||
    current.timeLimitGraceSeconds !== baseline.timeLimitGraceSeconds ||
    current.attachmentKey !== baseline.attachmentKey ||
    JSON.stringify(current.selectedTargetGroupIds) !==
      JSON.stringify(baseline.selectedTargetGroupIds) ||
    JSON.stringify(current.selectedTargetStudentIds) !==
      JSON.stringify(baseline.selectedTargetStudentIds) ||
    JSON.stringify(current.rubric) !== JSON.stringify(baseline.rubric)
  );
}

export function formatDraftTimeLabel(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}

export type RemindMissingCategory = "unsubmitted" | "returned";

export interface RemindMissingCandidate {
  studentId: string;
  displayName: string;
  displayNameEn?: string;
  studentNo?: string;
  category: RemindMissingCategory;
  parentBound: boolean;
  returnReason?: string | null;
}

export interface RemindMissingGroups {
  unsubmitted: RemindMissingCandidate[];
  returned: RemindMissingCandidate[];
  all: RemindMissingCandidate[];
  excludedExtendedCount: number;
}

/**
 * 与后端 RemindMissingStudents（server/internal/service/assignment_service.go）一致的候选学生分组规则：
 * - 若作业指定了非空 targetStudentIds，仅保留交集学生；
 * - 处于有效个人延期窗口内（extendedDueAt > now）的未交/待订正学生自动排除并计入 excludedExtendedCount；
 * - 无提交记录或状态为 pending 归入「未提交」组；
 * - 状态为 returned 归入「待订正」组；
 * - 其余状态（submitted / graded / excused 等）排除。
 */
export function groupRemindMissingCandidates(
  students: ClassStudentSummary[],
  submissions: SubmissionItem[],
  targetStudentIds?: string[] | null,
  extensions?: AssignmentExtensionItem[] | null,
  nowMs: number = Date.now(),
): RemindMissingGroups {
  const normalizedTargetIds = (targetStudentIds ?? [])
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
  const targetSet = normalizedTargetIds.length > 0 ? new Set(normalizedTargetIds) : null;

  const activeExtendedStudentIds = new Set<string>();
  for (const ext of extensions ?? []) {
    const sid = ext.studentId?.trim();
    if (!sid || !ext.extendedDueAt) continue;
    const dueMs = Date.parse(ext.extendedDueAt);
    if (Number.isFinite(dueMs) && dueMs > nowMs) {
      activeExtendedStudentIds.add(sid);
    }
  }

  const submissionByStudent = new Map<string, SubmissionItem>();
  for (const sub of submissions) {
    if (sub.studentUserId) {
      submissionByStudent.set(sub.studentUserId, sub);
    }
  }

  const unsubmitted: RemindMissingCandidate[] = [];
  const returned: RemindMissingCandidate[] = [];
  const seenStudentIds = new Set<string>();
  let excludedExtendedCount = 0;

  for (const student of students) {
    const sid = student.studentId?.trim();
    if (!sid || seenStudentIds.has(sid)) continue;
    if (targetSet && !targetSet.has(sid)) continue;
    seenStudentIds.add(sid);

    const sub = submissionByStudent.get(sid);
    const isMissingOrReturned = !sub || sub.status === "pending" || sub.status === "returned";
    if (!isMissingOrReturned) continue;

    if (activeExtendedStudentIds.has(sid)) {
      excludedExtendedCount += 1;
      continue;
    }

    const parentBound =
      typeof student.parentBound === "boolean"
        ? student.parentBound
        : (student.linkedParents?.length ?? 0) > 0;

    if (!sub || sub.status === "pending") {
      unsubmitted.push({
        studentId: sid,
        displayName: student.displayName || student.displayNameEn || sid,
        displayNameEn: student.displayNameEn,
        studentNo: student.studentNo,
        category: "unsubmitted",
        parentBound,
      });
    } else if (sub.status === "returned") {
      returned.push({
        studentId: sid,
        displayName: student.displayName || student.displayNameEn || sid,
        displayNameEn: student.displayNameEn,
        studentNo: student.studentNo,
        category: "returned",
        parentBound,
        returnReason: sub.returnReason ?? null,
      });
    }
  }

  return {
    unsubmitted,
    returned,
    all: [...unsubmitted, ...returned],
    excludedExtendedCount,
  };
}

export interface RemindMissingReceiptSummary {
  tone: "success" | "info";
  message: string;
  remindedStudents: number;
  remindedParents: number;
  alreadyRemindedCount: number;
  skippedWithoutParent: number;
  skippedExtendedCount: number;
}

export function formatRemindMissingReceipt(
  res: RemindMissingSubmissionsResponse,
): RemindMissingReceiptSummary {
  const remindedStudents = Math.max(0, res.remindedStudents ?? res.remindedCount ?? 0);
  const remindedParents = Math.max(0, res.remindedParents ?? res.notifiedParents ?? 0);
  const alreadyRemindedCount = Math.max(0, res.alreadyRemindedCount ?? 0);
  const skippedWithoutParent = Math.max(0, res.skippedWithoutParent ?? 0);
  const skippedExtendedCount = Math.max(0, res.skippedExtendedCount ?? 0);

  if (remindedStudents === 0 && alreadyRemindedCount > 0 && skippedExtendedCount > 0) {
    return {
      tone: "info",
      message: `所选学生已自动跳过（12 小时内已提醒 ${alreadyRemindedCount} 人，有效延期 ${skippedExtendedCount} 人）`,
      remindedStudents,
      remindedParents,
      alreadyRemindedCount,
      skippedWithoutParent,
      skippedExtendedCount,
    };
  }

  if (remindedStudents === 0 && alreadyRemindedCount > 0) {
    return {
      tone: "info",
      message: `所选 ${alreadyRemindedCount} 位学生在 12 小时内已提醒过，已自动跳过重复提醒`,
      remindedStudents,
      remindedParents,
      alreadyRemindedCount,
      skippedWithoutParent,
      skippedExtendedCount,
    };
  }

  if (remindedStudents === 0 && skippedExtendedCount > 0) {
    return {
      tone: "info",
      message: `所选 ${skippedExtendedCount} 位学生处于有效延期窗口内，已自动跳过催交`,
      remindedStudents,
      remindedParents,
      alreadyRemindedCount,
      skippedWithoutParent,
      skippedExtendedCount,
    };
  }

  if (remindedStudents === 0) {
    return {
      tone: "info",
      message: "所选学生当前均已提交或无需提醒",
      remindedStudents,
      remindedParents,
      alreadyRemindedCount,
      skippedWithoutParent,
      skippedExtendedCount,
    };
  }

  const parts = [
    `已提醒 ${remindedStudents} 位学生`,
    `同步通知 ${remindedParents} 位家长`,
  ];
  if (alreadyRemindedCount > 0) {
    parts.push(`12 小时内已提醒跳过 ${alreadyRemindedCount} 人`);
  }
  if (skippedExtendedCount > 0) {
    parts.push(`有效延期跳过 ${skippedExtendedCount} 人`);
  }
  if (skippedWithoutParent > 0) {
    parts.push(`${skippedWithoutParent} 人未绑定家长`);
  }

  return {
    tone: "success",
    message: parts.join("，"),
    remindedStudents,
    remindedParents,
    alreadyRemindedCount,
    skippedWithoutParent,
    skippedExtendedCount,
  };
}
