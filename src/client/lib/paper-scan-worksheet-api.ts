import type { MistakeNotebookItem } from "@shared/types";
import { ApiError } from "./api";

const API_BASE = "/api";

async function worksheetRequestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const text = await response.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // 非 JSON 响应走默认错误消息
    }
  }
  if (!response.ok) {
    const errObj =
      data.error && typeof data.error === "object"
        ? (data.error as { code?: string; message?: string })
        : undefined;
    throw new ApiError(
      response.status,
      errObj?.message || `请求失败（${response.status}）`,
      errObj?.code,
    );
  }
  return data as T;
}

// ==================== 教师批量扫卷归档 ====================

export interface PaperScanFilePayload {
  fileKey: string;
  filename: string;
  contentType: string;
  ocrTextHint?: string;
}

export interface PaperScanCandidate {
  studentId: string;
  studentNo: string;
  displayName: string;
  confidence: number;
  matchReason: string;
}

export type PaperScanMatchStatus =
  | "auto_matched"
  | "low_confidence"
  | "unmatched"
  | "manual_assigned"
  | "skipped";

export type PaperScanBatchStatus =
  | "processing"
  | "draft"
  | "archived"
  | "pregrading"
  | "completed";

export interface PaperScanBatchRecord {
  id: string;
  schoolId: string;
  classId: string;
  assignmentId: string;
  teacherUserId: string;
  status: PaperScanBatchStatus;
  totalPages: number;
  matchedCount: number;
  archivedCount: number;
  ocrMode: "vision" | "fallback_manual";
  createdAt: string;
  updatedAt: string;
}

export interface PaperScanPageRecord {
  id: string;
  batchId: string;
  schoolId: string;
  pageIndex: number;
  fileKey: string;
  filename: string;
  contentType: string;
  ocrRawText: string;
  detectedStudentNo: string;
  detectedStudentName: string;
  matchedStudentId: string | null;
  matchedStudentName?: string;
  matchedStudentNo?: string;
  matchStatus: PaperScanMatchStatus;
  matchConfidence: number;
  candidates: PaperScanCandidate[];
  submissionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PaperScanRosterStudent {
  studentId: string;
  displayName: string;
  displayNameEn?: string;
  email?: string;
  studentNo?: string;
}

export interface PaperScanMatchSummary {
  autoMatched: number;
  lowConfidence: number;
  unmatched: number;
  manualAssigned: number;
  skipped: number;
}

export interface PaperScanBatchDetail {
  batch: PaperScanBatchRecord;
  pages: PaperScanPageRecord[];
  roster: PaperScanRosterStudent[];
  summary: PaperScanMatchSummary;
}

export interface ArchivedPaperSubmission {
  submissionId: string;
  studentId: string;
  pageIds: string[];
  fileKeys: string[];
  created: boolean;
}

export interface ConfirmPaperScanBatchResponse {
  batch: PaperScanBatchRecord;
  pages: PaperScanPageRecord[];
  submissions: ArchivedPaperSubmission[];
  summary: PaperScanMatchSummary;
}

export function createPaperScanBatchApi(
  assignmentId: string,
  files: PaperScanFilePayload[],
): Promise<PaperScanBatchDetail> {
  return worksheetRequestJson<PaperScanBatchDetail>(
    `/assignments/${encodeURIComponent(assignmentId)}/paper-scans`,
    {
      method: "POST",
      body: JSON.stringify({ files }),
    },
  );
}

export function listPaperScanBatchesApi(
  assignmentId: string,
): Promise<{ batches: PaperScanBatchRecord[] }> {
  return worksheetRequestJson<{ batches: PaperScanBatchRecord[] }>(
    `/assignments/${encodeURIComponent(assignmentId)}/paper-scans`,
  );
}

export function getPaperScanBatchApi(batchId: string): Promise<PaperScanBatchDetail> {
  return worksheetRequestJson<PaperScanBatchDetail>(
    `/paper-scans/${encodeURIComponent(batchId)}`,
  );
}

export function updatePaperScanBatchPagesApi(
  batchId: string,
  pages: Array<{ pageId: string; matchedStudentId: string | null; skipped: boolean }>,
): Promise<PaperScanBatchDetail> {
  return worksheetRequestJson<PaperScanBatchDetail>(
    `/paper-scans/${encodeURIComponent(batchId)}/pages`,
    {
      method: "PUT",
      body: JSON.stringify({ pages }),
    },
  );
}

export function confirmPaperScanBatchApi(
  batchId: string,
): Promise<ConfirmPaperScanBatchResponse> {
  return worksheetRequestJson<ConfirmPaperScanBatchResponse>(
    `/paper-scans/${encodeURIComponent(batchId)}/confirm`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );
}

// ==================== 家长只读子女错题 ====================

export interface ParentChildMistakesResponse {
  studentId: string;
  studentName: string;
  studentNo: string;
  mistakes: MistakeNotebookItem[];
  total: number;
}

export function fetchParentChildMistakesApi(
  studentId: string,
  params?: { subject?: string; masteryStatus?: string; dueOnly?: boolean; limit?: number },
): Promise<ParentChildMistakesResponse> {
  const qs = new URLSearchParams();
  if (params?.subject) qs.set("subject", params.subject);
  if (params?.masteryStatus) qs.set("masteryStatus", params.masteryStatus);
  if (params?.dueOnly) qs.set("dueOnly", "1");
  if (params?.limit) qs.set("limit", String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return worksheetRequestJson<ParentChildMistakesResponse>(
    `/parent/children/${encodeURIComponent(studentId)}/mistakes${suffix}`,
  );
}

// ==================== 跨角色 A4 错题巩固卷与纸面重做回填 ====================

export type PrintWorksheetScopeType =
  | "class_mistakes"
  | "student_mistakes"
  | "parent_child_mistakes"
  | "assignment_blank";

export interface PrintWorksheetItemSnapshot {
  id: string;
  mistakeId?: string;
  subject: string;
  knowledgePoint: string;
  questionText: string;
  studentAnswer?: string;
  correctAnswer?: string;
  errorReason?: string;
  errorReasons?: string[];
  difficulty?: string;
  masteryStatus?: string;
  studentRatio?: number;
  mistakeCount?: number;
}

export interface PrintWorksheetBatchRecord {
  id: string;
  batchCode: string;
  schoolId: string;
  creatorUserId: string;
  creatorRole: "teacher" | "student" | "parent" | "admin";
  scopeType: PrintWorksheetScopeType;
  classId?: string | null;
  studentUserId?: string | null;
  title: string;
  includeAnswerSheet: boolean;
  blankHeightMm: number;
  mistakeIds: string[];
  items: PrintWorksheetItemSnapshot[];
  backfillStatus: "pending" | "partial" | "completed";
  backfilledCount: number;
  lastBackfilledAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreatePrintWorksheetRequest {
  scopeType: PrintWorksheetScopeType;
  classId?: string;
  studentUserId?: string;
  title: string;
  includeAnswerSheet?: boolean;
  blankHeightMm?: number;
  mistakeIds?: string[];
  items: PrintWorksheetItemSnapshot[];
}

export interface BackfillWorksheetOutcome {
  mistakeId: string;
  rating: 1 | 2 | 3 | 4;
  masteryStatus: string;
  dueAfter: string;
  scheduledDays: number;
}

export interface BackfillWorksheetResponse {
  batch: PrintWorksheetBatchRecord;
  outcomes: BackfillWorksheetOutcome[];
}

export function createPrintWorksheetApi(
  payload: CreatePrintWorksheetRequest,
): Promise<{ batch: PrintWorksheetBatchRecord }> {
  return worksheetRequestJson<{ batch: PrintWorksheetBatchRecord }>("/print-worksheets", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function listPrintWorksheetsApi(params?: {
  classId?: string;
  studentId?: string;
}): Promise<{ batches: PrintWorksheetBatchRecord[] }> {
  const qs = new URLSearchParams();
  if (params?.classId) qs.set("classId", params.classId);
  if (params?.studentId) qs.set("studentId", params.studentId);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return worksheetRequestJson<{ batches: PrintWorksheetBatchRecord[] }>(
    `/print-worksheets${suffix}`,
  );
}

export function backfillPrintWorksheetApi(
  batchIdOrCode: string,
  results: Array<{ mistakeId: string; rating: 1 | 2 | 3 | 4 }>,
): Promise<BackfillWorksheetResponse> {
  return worksheetRequestJson<BackfillWorksheetResponse>(
    `/print-worksheets/${encodeURIComponent(batchIdOrCode)}/backfill`,
    {
      method: "POST",
      body: JSON.stringify({ results }),
    },
  );
}

// ==================== 纯函数工具（便于单测） ====================

export const PAPER_SCAN_POLL_INTERVAL_MS = 1500;
export const PAPER_SCAN_POLL_MAX_CONSECUTIVE_FAILURES = 3;
export const PAPER_SCAN_POLL_TIMEOUT_MS = 180_000;
const PAPER_SCAN_POLL_MAX_BACKOFF_MS = 12_000;

export function computePaperScanPollDelayMs(consecutiveFailures: number): number {
  if (!Number.isFinite(consecutiveFailures) || consecutiveFailures <= 0) {
    return PAPER_SCAN_POLL_INTERVAL_MS;
  }
  const exponent = Math.min(Math.floor(consecutiveFailures), 6);
  return Math.min(
    PAPER_SCAN_POLL_INTERVAL_MS * Math.pow(2, exponent),
    PAPER_SCAN_POLL_MAX_BACKOFF_MS,
  );
}

export function pickRecoverablePaperScanBatch(
  batches: ReadonlyArray<PaperScanBatchRecord> | null | undefined,
): PaperScanBatchRecord | null {
  if (!batches || batches.length === 0) return null;
  const recoverable = batches.filter(
    (b) => b.status === "processing" || b.status === "draft",
  );
  if (recoverable.length === 0) return null;
  return [...recoverable].sort((a, b) => {
    const aTime = Date.parse(a.updatedAt || a.createdAt || "");
    const bTime = Date.parse(b.updatedAt || b.createdAt || "");
    const safeA = Number.isNaN(aTime) ? 0 : aTime;
    const safeB = Number.isNaN(bTime) ? 0 : bTime;
    return safeB - safeA;
  })[0] ?? null;
}

export function isPdfScanPage(
  page: Pick<PaperScanPageRecord, "contentType" | "filename">,
): boolean {
  const ct = (page.contentType || "").toLowerCase();
  if (ct.includes("pdf")) return true;
  return (page.filename || "").trim().toLowerCase().endsWith(".pdf");
}

export function isLocalWorksheetBatch(
  batch: Pick<PrintWorksheetBatchRecord, "id"> | null | undefined,
): boolean {
  return Boolean(batch?.id && batch.id.startsWith("local_"));
}

export function filterServerWorksheetBatches(
  batches: ReadonlyArray<PrintWorksheetBatchRecord> | null | undefined,
): PrintWorksheetBatchRecord[] {
  if (!batches || batches.length === 0) return [];
  return batches.filter((b) => Boolean(b.studentUserId) && !isLocalWorksheetBatch(b));
}

export function isPaperScanBatchProcessing(
  batch: Pick<PaperScanBatchRecord, "status"> | null | undefined,
): boolean {
  return batch?.status === "processing";
}

export function canConfirmPaperScanBatch(
  detail: { batch: Pick<PaperScanBatchRecord, "status"> } | null | undefined,
  assignableCount: number,
  confirming: boolean,
): boolean {
  if (!detail || confirming || assignableCount <= 0) {
    return false;
  }
  return !isPaperScanBatchProcessing(detail.batch);
}

export const WORKSHEET_BACKFILL_RATING_OPTIONS: ReadonlyArray<{
  rating: 1 | 2 | 3 | 4;
  label: string;
  hint: string;
}> = [
  { rating: 1, label: "仍不会", hint: "安排近期重练" },
  { rating: 2, label: "有点模糊", hint: "缩短间隔巩固" },
  { rating: 3, label: "已掌握", hint: "按节奏推进复习" },
  { rating: 4, label: "很熟练", hint: "延长巩固间隔" },
];

export function filterMistakesForWorksheetPreset(
  mistakes: MistakeNotebookItem[],
  preset: "due_today" | "week_unmastered" | "all_unmastered" | "all",
  now: Date = new Date(),
): MistakeNotebookItem[] {
  const nowMs = now.getTime();
  const weekAgoMs = nowMs - 7 * 24 * 60 * 60 * 1000;
  switch (preset) {
    case "due_today":
      return mistakes.filter((m) => {
        if (m.masteryStatus === "mastered") return false;
        if (!m.dueAt) return true;
        const dueMs = Date.parse(m.dueAt);
        return Number.isNaN(dueMs) || dueMs <= nowMs;
      });
    case "week_unmastered":
      return mistakes.filter((m) => {
        if (m.masteryStatus === "mastered") return false;
        const updatedMs = Date.parse(m.updatedAt || m.createdAt || "");
        return Number.isNaN(updatedMs) || updatedMs >= weekAgoMs;
      });
    case "all_unmastered":
      return mistakes.filter((m) => m.masteryStatus !== "mastered");
    default:
      return mistakes;
  }
}

export function mistakeItemToWorksheetSnapshot(
  m: MistakeNotebookItem,
): PrintWorksheetItemSnapshot {
  return {
    id: m.id,
    mistakeId: m.id,
    subject: m.subject,
    knowledgePoint: m.knowledgePoint,
    questionText: m.questionText,
    studentAnswer: m.studentAnswer,
    correctAnswer: m.correctAnswer,
    errorReason: m.errorReason,
    difficulty: m.difficulty,
    masteryStatus: m.masteryStatus,
  };
}
