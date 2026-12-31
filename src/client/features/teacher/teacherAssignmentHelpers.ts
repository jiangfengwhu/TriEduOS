import type {
  AssignmentCategory,
  AssignmentItem,
  AssignmentQuestion,
  AssignmentRubricItem,
  CloneAssignmentRequest,
  GradeReleasePolicy,
  LessonPlanToAssignmentDraft,
  QuestionScoreItem,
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

export function resolvePooledAssignmentStampSeed(statusText: string): string {
  const normalized = statusText.trim().toLowerCase() || "draft";
  return `asg-st-${normalized}`;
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
    if (saved && typeof saved.score === "number") {
      map[q.id] = saved.score;
    } else {
      map[q.id] = 0;
    }
  }
  return map;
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
