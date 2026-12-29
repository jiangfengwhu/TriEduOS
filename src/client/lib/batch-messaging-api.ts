import { requestJson } from "./api";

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
