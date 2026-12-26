import type {
  CloudSubmissionDraft,
  QuizAnswerItem,
  StudentAssignmentDetail,
  StudentSubmitAssignmentRequest,
} from "../../shared/types";

export interface LocalDraftPayload {
  answerText: string;
  quizAnswers: Record<string, string>;
  attachmentKey: string | null;
  flaggedIds?: Record<string, boolean>;
  savedAt: string;
}

export interface DraftHydrationResult {
  restored: boolean;
  restoredSource?: "local" | "cloud";
  answerText: string;
  quizAnswers: Record<string, string>;
  attachmentKey: string | null;
  attachmentTouched: boolean;
  flaggedIds: Record<string, boolean>;
  draftSavedAt: string | null;
}

export function buildCloudDraftPayload(params: {
  answerText: string;
  quizAnswers: Record<string, string>;
  attachmentKey: string | null;
  flaggedIds: Record<string, boolean>;
}): {
  answerText: string;
  quizAnswers: Record<string, string>;
  attachmentKey: string | null;
  flaggedQuestionIds: string[];
} {
  return {
    answerText: params.answerText,
    quizAnswers: { ...params.quizAnswers },
    attachmentKey: params.attachmentKey,
    flaggedQuestionIds: Object.keys(params.flaggedIds).filter((k) => params.flaggedIds[k]),
  };
}

export function buildServerQuizAnswerMap(
  asg: Pick<StudentAssignmentDetail, "quizAnswers">,
): Record<string, string> {
  const qMap: Record<string, string> = {};
  for (const qa of asg.quizAnswers ?? []) {
    qMap[qa.questionId] = qa.answer;
  }
  return qMap;
}

export function buildServerFlaggedMap(flaggedQuestionIds?: string[]): Record<string, boolean> {
  const map: Record<string, boolean> = {};
  for (const fid of flaggedQuestionIds ?? []) {
    if (fid) {
      map[fid] = true;
    }
  }
  return map;
}

export function normalizeFlaggedMap(raw: unknown): Record<string, boolean> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === true) {
      out[k] = true;
    }
  }
  return out;
}

export function areFlaggedMapsEqual(
  a: Record<string, boolean>,
  b: Record<string, boolean>,
): boolean {
  const keysA = Object.keys(a).filter((k) => a[k]);
  const keysB = Object.keys(b).filter((k) => b[k]);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (!b[k]) return false;
  }
  return true;
}

export function mergeFlaggedIds(
  draftFlagged: unknown,
  serverFlaggedIds?: string[],
): Record<string, boolean> {
  const normalized = normalizeFlaggedMap(draftFlagged);
  if (normalized !== null) {
    return normalized;
  }
  return buildServerFlaggedMap(serverFlaggedIds);
}

function areQuizAnswerMapsEqual(
  a: Record<string, string>,
  b: Record<string, string>,
  questionIds: string[],
): boolean {
  const allKeys = new Set<string>([...questionIds, ...Object.keys(a), ...Object.keys(b)]);
  for (const id of allKeys) {
    if ((a[id] ?? "") !== (b[id] ?? "")) {
      return false;
    }
  }
  return true;
}

export function resolveDraftHydration(
  asg: Pick<
    StudentAssignmentDetail,
    | "submissionStatus"
    | "submissionContent"
    | "submissionAttachmentKey"
    | "quizAnswers"
    | "flaggedQuestionIds"
    | "questions"
    | "cloudDraft"
  >,
  rawDraft: string | null,
  cloudDraftOverride?: CloudSubmissionDraft | null,
): DraftHydrationResult {
  const serverContent = asg.submissionContent || "";
  const serverQuiz = buildServerQuizAnswerMap(asg);
  const serverAttachment = asg.submissionAttachmentKey ?? null;
  const serverFlags = buildServerFlaggedMap(asg.flaggedQuestionIds);

  const defaultResult: DraftHydrationResult = {
    restored: false,
    answerText: serverContent,
    quizAnswers: serverQuiz,
    attachmentKey: serverAttachment,
    attachmentTouched: false,
    flaggedIds: serverFlags,
    draftSavedAt: null,
  };

  if (asg.submissionStatus === "graded") {
    return defaultResult;
  }

  let parsedLocal: Partial<LocalDraftPayload> | null = null;
  if (rawDraft) {
    try {
      const candidate = JSON.parse(rawDraft) as Partial<LocalDraftPayload>;
      if (candidate && typeof candidate === "object") {
        parsedLocal = candidate;
      }
    } catch {
      parsedLocal = null;
    }
  }

  const effectiveCloud = cloudDraftOverride !== undefined ? cloudDraftOverride : (asg.cloudDraft ?? null);
  let parsedCloud: Partial<LocalDraftPayload> | null = null;
  if (effectiveCloud && typeof effectiveCloud === "object") {
    parsedCloud = {
      answerText: effectiveCloud.answerText,
      quizAnswers: effectiveCloud.quizAnswers,
      attachmentKey: effectiveCloud.attachmentKey,
      flaggedIds: buildServerFlaggedMap(effectiveCloud.flaggedQuestionIds),
      savedAt: effectiveCloud.savedAt,
    };
  }

  let parsed: Partial<LocalDraftPayload> | null = null;
  let restoredSource: "local" | "cloud" | undefined;
  if (parsedLocal && parsedCloud) {
    const localMs = typeof parsedLocal.savedAt === "string" ? Date.parse(parsedLocal.savedAt) : Number.NaN;
    const cloudMs = typeof parsedCloud.savedAt === "string" ? Date.parse(parsedCloud.savedAt) : Number.NaN;
    if (Number.isFinite(cloudMs) && (!Number.isFinite(localMs) || cloudMs > localMs)) {
      parsed = parsedCloud;
      restoredSource = "cloud";
    } else {
      parsed = parsedLocal;
      restoredSource = "local";
    }
  } else if (parsedLocal) {
    parsed = parsedLocal;
    restoredSource = "local";
  } else if (parsedCloud) {
    parsed = parsedCloud;
    restoredSource = "cloud";
  }

  if (!parsed) {
    return defaultResult;
  }

  const nextAnswerText =
    typeof parsed.answerText === "string" ? parsed.answerText : serverContent;

  const hasDraftQuizObject =
    Boolean(parsed.quizAnswers) &&
    typeof parsed.quizAnswers === "object" &&
    !Array.isArray(parsed.quizAnswers);
  const nextQuizAnswers: Record<string, string> = hasDraftQuizObject
    ? (parsed.quizAnswers as Record<string, string>)
    : serverQuiz;

  const hasDraftAttachmentField =
    parsed.attachmentKey === null || typeof parsed.attachmentKey === "string";
  const nextAttachmentKey = hasDraftAttachmentField
    ? (parsed.attachmentKey as string | null)
    : serverAttachment;

  const nextFlaggedIds = mergeFlaggedIds(parsed.flaggedIds, asg.flaggedQuestionIds);

  const questionIds = asg.questions.map((q) => q.id);
  const hasDraftText =
    typeof parsed.answerText === "string" && parsed.answerText !== serverContent;
  const hasDraftQuiz =
    hasDraftQuizObject && !areQuizAnswerMapsEqual(nextQuizAnswers, serverQuiz, questionIds);
  const hasDraftAttachment =
    hasDraftAttachmentField && nextAttachmentKey !== serverAttachment;
  const hasDraftFlags =
    parsed.flaggedIds !== undefined && !areFlaggedMapsEqual(nextFlaggedIds, serverFlags);

  if (!hasDraftText && !hasDraftQuiz && !hasDraftAttachment && !hasDraftFlags) {
    return defaultResult;
  }

  return {
    restored: true,
    restoredSource,
    answerText: nextAnswerText,
    quizAnswers: nextQuizAnswers,
    attachmentKey: nextAttachmentKey,
    attachmentTouched: nextAttachmentKey !== serverAttachment,
    flaggedIds: nextFlaggedIds,
    draftSavedAt: typeof parsed.savedAt === "string" ? parsed.savedAt : null,
  };
}

export function isAssignmentDraftDirty(params: {
  assignment: Pick<
    StudentAssignmentDetail,
    | "submissionStatus"
    | "submissionContent"
    | "submissionAttachmentKey"
    | "quizAnswers"
    | "flaggedQuestionIds"
    | "questions"
  >;
  answerText: string;
  quizAnswers: Record<string, string>;
  attachmentKey: string | null;
  attachmentTouched: boolean;
  flaggedIds: Record<string, boolean>;
}): boolean {
  const { assignment, answerText, quizAnswers, attachmentKey, attachmentTouched, flaggedIds } =
    params;
  if (assignment.submissionStatus === "graded") return false;
  if (answerText !== (assignment.submissionContent || "")) return true;

  const serverAttachment = assignment.submissionAttachmentKey ?? null;
  if (attachmentTouched && attachmentKey !== serverAttachment) {
    return true;
  }

  const serverQuiz = buildServerQuizAnswerMap(assignment);
  for (const q of assignment.questions) {
    if ((quizAnswers[q.id] ?? "") !== (serverQuiz[q.id] ?? "")) {
      return true;
    }
  }

  const serverFlags = buildServerFlaggedMap(assignment.flaggedQuestionIds);
  if (!areFlaggedMapsEqual(flaggedIds, serverFlags)) {
    return true;
  }

  return false;
}

export function computeClockOffsetMs(
  serverNow?: string | null,
  localNowMs: number = Date.now(),
): number | null {
  if (!serverNow) return null;
  const parsed = Date.parse(serverNow);
  if (!Number.isFinite(parsed)) return null;
  return parsed - localNowMs;
}

export function computeDeadlineMs(
  startedAt: string,
  timeLimitMinutes: number,
  explicitDeadlineAt?: string | null,
): number | null {
  if (explicitDeadlineAt) {
    const parsedDeadline = Date.parse(explicitDeadlineAt);
    if (Number.isFinite(parsedDeadline)) {
      return parsedDeadline;
    }
  }
  const parsedStart = Date.parse(startedAt);
  if (!Number.isFinite(parsedStart) || timeLimitMinutes <= 0) {
    return null;
  }
  return parsedStart + timeLimitMinutes * 60 * 1000;
}

export function computeRemainingSeconds(
  deadlineMs: number,
  clockOffsetMs: number,
  localNowMs: number = Date.now(),
): number {
  const calibratedNowMs = localNowMs + clockOffsetMs;
  return Math.max(0, Math.ceil((deadlineMs - calibratedNowMs) / 1000));
}

export function buildAutoSubmitPayload(params: {
  assignment: Pick<
    StudentAssignmentDetail,
    "questions" | "submissionAttachmentKey"
  >;
  answerText: string;
  quizAnswers: Record<string, string>;
  flaggedIds: Record<string, boolean>;
  attachmentKey: string | null;
  attachmentTouched: boolean;
}): StudentSubmitAssignmentRequest {
  const { assignment, answerText, quizAnswers, flaggedIds, attachmentKey, attachmentTouched } =
    params;

  const structured: QuizAnswerItem[] = assignment.questions
    .map((q) => ({ questionId: q.id, answer: (quizAnswers[q.id] ?? "").trim() }))
    .filter((item) => item.answer.length > 0);

  const finalAttachmentKey = attachmentTouched
    ? attachmentKey
    : (assignment.submissionAttachmentKey ?? null);

  const payloadAttachmentKey = attachmentTouched
    ? attachmentKey
    : (assignment.submissionAttachmentKey ?? undefined);

  const trimmedContent = answerText.trim();
  const content =
    !trimmedContent && structured.length === 0 && !finalAttachmentKey
      ? "(Timed Quiz Auto-Submitted)"
      : trimmedContent;

  const flaggedQuestionIds = Object.keys(flaggedIds).filter((k) => flaggedIds[k]);

  return {
    content,
    quizAnswers: structured,
    attachmentKey: payloadAttachmentKey,
    flaggedQuestionIds,
  };
}

export function isNonRetryableAutoSubmitError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const maybeCode =
    "code" in err && typeof (err as { code?: unknown }).code === "string"
      ? (err as { code: string }).code.toUpperCase()
      : "";
  if (
    maybeCode === "ALREADY_GRADED" ||
    maybeCode === "ALREADY_SUBMITTED" ||
    maybeCode === "ASSIGNMENT_CLOSED" ||
    maybeCode === "TIME_LIMIT_EXCEEDED"
  ) {
    return true;
  }
  const maybeMsg =
    "message" in err && typeof (err as { message?: unknown }).message === "string"
      ? (err as { message: string }).message.toLowerCase()
      : "";
  return (
    maybeMsg.includes("already graded") ||
    maybeMsg.includes("already submitted") ||
    maybeMsg.includes("assignment is closed")
  );
}
