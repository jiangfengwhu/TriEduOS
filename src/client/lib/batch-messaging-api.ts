import { ApiError, requestJson } from "./api";
import type { HomeSchoolThreadMessage } from "@shared/types";

export interface BatchMessageRecipientInput {
  studentId: string;
  parentId: string;
  classId?: string;
}

export interface SendTeacherBatchMessagesRequest {
  idempotencyKey: string;
  recipients: BatchMessageRecipientInput[];
  subjectTemplate: string;
  bodyTemplate: string;
  locale?: "zh-CN" | "en";
  attachmentKey?: string;
  attachmentName?: string;
  attachmentMime?: string;
  attachmentSize?: number;
}

export interface BatchMessageItemResult {
  studentId: string;
  parentId: string;
  classId?: string;
  status: "sent" | "failed";
  messageId?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface SendTeacherBatchMessagesResponse {
  batchId: string;
  idempotencyKey: string;
  status: "completed" | "partial_failed" | "failed";
  totalCount: number;
  sentCount: number;
  failedCount: number;
  idempotentReplay: boolean;
  createdAt: string;
  completedAt?: string;
  results: BatchMessageItemResult[];
}

export function createBatchIdempotencyKey(): string {
  const cryptoObj = typeof globalThis !== "undefined" ? globalThis.crypto : undefined;
  if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
    return `mbat_${cryptoObj.randomUUID()}`;
  }
  const rand = Math.random().toString(16).slice(2, 14);
  return `mbat_${Date.now().toString(36)}_${rand}`;
}

export function sendTeacherBatchMessagesApi(
  payload: SendTeacherBatchMessagesRequest,
): Promise<SendTeacherBatchMessagesResponse> {
  return requestJson<SendTeacherBatchMessagesResponse>("/teacher/messages/batch", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export interface BatchRecipientResultState {
  status: "pending" | "sent" | "failed";
  error?: string;
  errorCode?: string;
  messageId?: string;
}

export interface BatchSummaryState {
  batchId: string;
  idempotencyKey: string;
  totalCount: number;
  sentCount: number;
  failedCount: number;
  status: "completed" | "partial_failed" | "failed";
  idempotentReplay: boolean;
}

export function getBatchRecipientKey(studentId: string, parentId: string): string {
  return `${studentId}::${parentId}`;
}

export function extractFailedBatchRecipients<T extends { studentId: string; parentId: string }>(
  contacts: readonly T[],
  results: Record<string, BatchRecipientResultState>,
): T[] {
  return contacts.filter(
    (c) => results[getBatchRecipientKey(c.studentId, c.parentId)]?.status === "failed",
  );
}

export function mergeBatchResultsWithResponse(
  prevResults: Record<string, BatchRecipientResultState>,
  response: SendTeacherBatchMessagesResponse,
): {
  nextResults: Record<string, BatchRecipientResultState>;
  summary: BatchSummaryState;
} {
  const nextResults: Record<string, BatchRecipientResultState> = { ...prevResults };
  for (const item of response.results) {
    const key = getBatchRecipientKey(item.studentId, item.parentId);
    nextResults[key] = {
      status: item.status,
      messageId: item.messageId,
      errorCode: item.errorCode,
      error: item.errorMessage,
    };
  }

  let sentCount = 0;
  let failedCount = 0;
  let totalCount = 0;
  for (const val of Object.values(nextResults)) {
    if (val.status === "sent") {
      sentCount += 1;
      totalCount += 1;
    } else if (val.status === "failed") {
      failedCount += 1;
      totalCount += 1;
    }
  }

  const status: BatchSummaryState["status"] =
    failedCount === 0 ? "completed" : sentCount === 0 ? "failed" : "partial_failed";

  return {
    nextResults,
    summary: {
      batchId: response.batchId,
      idempotencyKey: response.idempotencyKey,
      totalCount: totalCount || response.totalCount,
      sentCount,
      failedCount,
      status,
      idempotentReplay: response.idempotentReplay,
    },
  };
}

export interface SendDirectMessageRequest {
  recipientId: string;
  studentId?: string;
  subject: string;
  body: string;
}

export interface SendDirectMessageResponse {
  message: HomeSchoolThreadMessage;
}

export function sendDirectMessageApi(
  payload: SendDirectMessageRequest,
  options?: { idempotencyKey?: string },
): Promise<SendDirectMessageResponse> {
  const headers: Record<string, string> = {};
  if (options?.idempotencyKey) {
    headers["Idempotency-Key"] = options.idempotencyKey;
  }
  return requestJson<SendDirectMessageResponse>("/messages", {
    method: "POST",
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    body: JSON.stringify(payload),
  });
}

export function isBatchRateLimitError(err: unknown): boolean {
  if (err instanceof ApiError) {
    if (err.status === 429) return true;
    const code = (err.code ?? "").toUpperCase();
    if (code === "RATE_LIMITED" || code === "TOO_MANY_REQUESTS" || code === "RATE_LIMIT_EXCEEDED") {
      return true;
    }
  }
  if (err && typeof err === "object") {
    const status = (err as { status?: unknown }).status;
    if (status === 429) return true;
  }
  return false;
}

export function formatBatchRateLimitMessage(
  err: unknown,
  locale: "zh-CN" | "en" = "zh-CN",
): string {
  let retrySeconds: number | null = null;
  if (err instanceof ApiError && err.details && typeof err.details === "object") {
    const raw =
      (err.details as Record<string, unknown>).retryAfterSeconds ??
      (err.details as Record<string, unknown>).retryAfter;
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
      retrySeconds = Math.ceil(raw);
    }
  }
  if (locale === "en") {
    return retrySeconds
      ? `Batch sending is temporarily rate-limited. Please wait about ${retrySeconds} seconds before retrying.`
      : "Batch sending is temporarily rate-limited (HTTP 429). Please wait a moment before retrying.";
  }
  return retrySeconds
    ? `批量发送请求过于频繁（已触发限流保护），请等待约 ${retrySeconds} 秒后再重试。`
    : "批量发送请求过于频繁（已触发限流保护），请稍等片刻后再重试。";
}
