/**
 * 按用户与作业维度隔离的本地容灾草稿存储（localStorage）：
 * - 仅保存作答文本、逐题答案映射、附件 key 与保存时间戳，不写入 PII 或认证令牌；
 * - 隐私模式或配额超限时静默降级，不阻塞作答流程。
 */

export const STUDENT_ASSIGNMENT_DRAFT_PREFIX = "triedu:student-assignment-draft:";

export interface StudentAssignmentDraftPayload {
  answerText: string;
  quizAnswers: Record<string, string>;
  attachmentKey: string | null;
  attachmentKeys?: string[];
}

export interface StoredStudentAssignmentDraft {
  version: 1;
  savedAt: string;
  data: StudentAssignmentDraftPayload;
}

export function normalizeDraftAttachmentKeys(
  attachmentKeys?: readonly string[] | null,
  attachmentKey?: string | null,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (raw: unknown) => {
    if (typeof raw !== "string") return;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    out.push(trimmed);
  };
  if (Array.isArray(attachmentKeys)) {
    for (const key of attachmentKeys) {
      add(key);
    }
  }
  if (out.length === 0 && attachmentKey) {
    add(attachmentKey);
  }
  return out;
}

function sanitizeSegment(raw: string | null | undefined, fallback: string): string {
  const trimmed = (raw ?? "").trim().replaceAll(":", "_");
  return trimmed || fallback;
}

export function buildStudentAssignmentDraftKey(
  userId: string | null | undefined,
  assignmentId: string,
): string {
  const userSeg = sanitizeSegment(userId, "anon");
  const asgSeg = sanitizeSegment(assignmentId, "unknown");
  return `${STUDENT_ASSIGNMENT_DRAFT_PREFIX}${userSeg}:${asgSeg}`;
}

function getDefaultStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function readStudentAssignmentDraft(
  userId: string | null | undefined,
  assignmentId: string,
  storage?: Storage | null,
): StoredStudentAssignmentDraft | null {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store || !assignmentId.trim()) return null;
  try {
    const raw = store.getItem(buildStudentAssignmentDraftKey(userId, assignmentId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredStudentAssignmentDraft>;
    if (
      !parsed ||
      parsed.version !== 1 ||
      typeof parsed.savedAt !== "string" ||
      !parsed.data ||
      typeof parsed.data !== "object"
    ) {
      return null;
    }
    const rawData = parsed.data as Partial<StudentAssignmentDraftPayload>;
    const answerText = typeof rawData.answerText === "string" ? rawData.answerText : "";
    const quizAnswers: Record<string, string> = {};
    if (rawData.quizAnswers && typeof rawData.quizAnswers === "object") {
      for (const [k, v] of Object.entries(rawData.quizAnswers)) {
        if (typeof v === "string") {
          quizAnswers[k] = v;
        }
      }
    }
    const attachmentKeys = normalizeDraftAttachmentKeys(
      Array.isArray(rawData.attachmentKeys) ? rawData.attachmentKeys : undefined,
      typeof rawData.attachmentKey === "string" ? rawData.attachmentKey : null,
    );
    const attachmentKey = attachmentKeys[0] ?? null;
    return {
      version: 1,
      savedAt: parsed.savedAt,
      data: { answerText, quizAnswers, attachmentKey, attachmentKeys },
    };
  } catch {
    return null;
  }
}

export function writeStudentAssignmentDraft(
  userId: string | null | undefined,
  assignmentId: string,
  data: StudentAssignmentDraftPayload,
  storage?: Storage | null,
): StoredStudentAssignmentDraft | null {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store || !assignmentId.trim()) return null;
  const normalizedKeys = normalizeDraftAttachmentKeys(data.attachmentKeys, data.attachmentKey);
  const record: StoredStudentAssignmentDraft = {
    version: 1,
    savedAt: new Date().toISOString(),
    data: {
      answerText: data.answerText,
      quizAnswers: { ...data.quizAnswers },
      attachmentKey: normalizedKeys[0] ?? null,
      attachmentKeys: normalizedKeys,
    },
  };
  try {
    store.setItem(buildStudentAssignmentDraftKey(userId, assignmentId), JSON.stringify(record));
    return record;
  } catch {
    return null;
  }
}

export function clearStudentAssignmentDraft(
  userId: string | null | undefined,
  assignmentId: string,
  storage?: Storage | null,
): void {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store || !assignmentId.trim()) return;
  try {
    store.removeItem(buildStudentAssignmentDraftKey(userId, assignmentId));
  } catch {
    // 忽略存储清理异常
  }
}

export function hasNonEmptyDraftContent(data: StudentAssignmentDraftPayload): boolean {
  if (data.answerText.trim().length > 0) return true;
  if (normalizeDraftAttachmentKeys(data.attachmentKeys, data.attachmentKey).length > 0) return true;
  return Object.values(data.quizAnswers).some((val) => val.trim().length > 0);
}

/**
 * 判断本地容灾草稿是否比服务端记录更新（可用于断点自动恢复）。
 */
export function isLocalDraftNewerThanServer(
  localDraft: StoredStudentAssignmentDraft | null,
  serverDraftUpdatedAt?: string | null,
): boolean {
  if (!localDraft || !hasNonEmptyDraftContent(localDraft.data)) return false;
  const localMs = new Date(localDraft.savedAt).getTime();
  if (!Number.isFinite(localMs)) return false;
  if (!serverDraftUpdatedAt) return true;
  const serverMs = new Date(serverDraftUpdatedAt).getTime();
  if (!Number.isFinite(serverMs)) return true;
  return localMs > serverMs;
}
