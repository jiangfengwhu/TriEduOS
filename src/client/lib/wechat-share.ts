import { isAbortLikeError } from "./abort";
import { requestBlob, requestJson } from "./api";
import { triggerCsvDownload } from "./class-lifecycle-api";
import { reportApiError } from "./errorReporter";

function parseFilenameFromContentDisposition(
  header: string | null | undefined,
  fallback: string,
): string {
  if (!header) return fallback;
  const utf8Match = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      return fallback;
    }
  }
  const plainMatch = header.match(/filename="?([^";]+)"?/i);
  return plainMatch?.[1]?.trim() || fallback;
}

export type ShareResourceType = "announcement" | "assignment" | "weekly_report";

export interface ShareLinkItem {
  id: string;
  token: string;
  sharePath: string;
  resourceType: ShareResourceType;
  resourceId: string;
  classId?: string | null;
  hasPasscode: boolean;
  expiresAt: string;
  revokedAt?: string | null;
  createdAt: string;
  isActive: boolean;
}

export interface CreateShareLinkPayload {
  resourceType: ShareResourceType;
  resourceId: string;
  expiresInDays?: number;
  passcode?: string;
}

export interface PublicShareAnnouncementPayload {
  title: string;
  titleEn?: string;
  body: string;
  bodyEn?: string;
  priority: string;
  authorName?: string;
  publishedAt: string;
}

export interface PublicShareAssignmentQuestion {
  index: number;
  type: string;
  prompt: string;
  options?: string[];
  points?: number;
}

export interface PublicShareAssignmentPayload {
  title: string;
  titleEn?: string;
  subject?: string;
  description: string;
  dueAt: string;
  maxScore: number;
  questions?: PublicShareAssignmentQuestion[];
}

export interface PublicShareWeeklyReportPayload {
  studentName: string;
  title: string;
  weekStart: string;
  weekEnd: string;
  summary: string;
  highlights: string[];
  parentTips: string[];
  studyHabits?: string[];
  attendanceRate?: number | null;
  completedAssignments?: number | null;
  totalAssignments?: number | null;
  createdAt: string;
}

export interface PublicShareViewResponse {
  resourceType: ShareResourceType;
  schoolName: string;
  className?: string;
  expiresAt: string;
  confirmedCount?: number;
  announcement?: PublicShareAnnouncementPayload;
  assignment?: PublicShareAssignmentPayload;
  weeklyReport?: PublicShareWeeklyReportPayload;
}

export interface SubmitPublicReceiptResponse {
  confirmed: boolean;
  studentName: string;
  confirmedAt: string;
  alreadyConfirmed: boolean;
}

/**
 * 提取 `/s/:token` 公开分享路径中的令牌；非公开分享路径返回 null。
 */
export function extractPublicShareToken(pathname: string): string | null {
  const match = /^\/s\/([A-Za-z0-9_-]{8,128})\/?$/.exec(pathname.trim());
  return match?.[1] ?? null;
}

export function buildAbsoluteShareUrl(sharePath: string, origin?: string): string {
  const base =
    origin ??
    (typeof window !== "undefined" && window.location?.origin ? window.location.origin : "");
  const normalizedPath = sharePath.startsWith("/") ? sharePath : `/${sharePath}`;
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

export async function createShareLinkApi(
  payload: CreateShareLinkPayload,
): Promise<ShareLinkItem> {
  const res = await requestJson<{ shareLink: ShareLinkItem }>("/share-links", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return res.shareLink;
}

export async function listShareLinksApi(params?: {
  resourceType?: ShareResourceType;
  resourceId?: string;
  includeRevoked?: boolean;
}): Promise<ShareLinkItem[]> {
  const q = new URLSearchParams();
  if (params?.resourceType) q.set("resourceType", params.resourceType);
  if (params?.resourceId) q.set("resourceId", params.resourceId);
  if (params?.includeRevoked) q.set("includeRevoked", "1");
  const qs = q.toString();
  const res = await requestJson<{ shareLinks: ShareLinkItem[] }>(
    `/share-links${qs ? `?${qs}` : ""}`,
  );
  return res.shareLinks ?? [];
}

export async function revokeShareLinkApi(linkId: string): Promise<{ revoked: boolean; id: string }> {
  return requestJson<{ revoked: boolean; id: string }>(
    `/share-links/${encodeURIComponent(linkId)}`,
    { method: "DELETE" },
  );
}

export interface PublicShareFetchError extends Error {
  status: number;
  code: string;
}

export async function fetchPublicShareApi(
  token: string,
  passcode?: string,
): Promise<PublicShareViewResponse> {
  const path = `/api/public/share/${encodeURIComponent(token)}`;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (passcode?.trim()) {
    headers["X-Share-Passcode"] = passcode.trim();
  }
  let resp: Response;
  try {
    resp = await fetch(path, {
      method: "GET",
      headers,
      credentials: "omit",
    });
  } catch (err) {
    if (!isAbortLikeError(err)) {
      reportApiError({
        path,
        method: "GET",
        code: "PUBLIC_SHARE_NETWORK_ERROR",
        message: err instanceof Error ? err.message : "公开分享链接网络请求失败",
        error: err,
      });
    }
    throw err;
  }
  const data = (await resp.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    code?: string;
  } & Partial<PublicShareViewResponse>;
  if (!resp.ok) {
    const err = new Error(
      data.message || data.error || `分享链接不可用 (${resp.status})`,
    ) as PublicShareFetchError;
    err.status = resp.status;
    err.code = data.code || "SHARE_LINK_UNAVAILABLE";
    if (resp.status >= 500) {
      reportApiError({
        path,
        method: "GET",
        status: resp.status,
        code: err.code,
        message: err.message,
        requestId: resp.headers.get("x-request-id") ?? undefined,
        error: err,
      });
    }
    throw err;
  }
  return data as PublicShareViewResponse;
}

export async function submitPublicAnnouncementReceiptApi(
  token: string,
  payload: { studentName: string; signerNote?: string; passcode?: string },
): Promise<SubmitPublicReceiptResponse> {
  const path = `/api/public/share/${encodeURIComponent(token)}/receipt`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (payload.passcode?.trim()) {
    headers["X-Share-Passcode"] = payload.passcode.trim();
  }
  let resp: Response;
  try {
    resp = await fetch(path, {
      method: "POST",
      headers,
      credentials: "omit",
      body: JSON.stringify(payload),
    });
  } catch (err) {
    if (!isAbortLikeError(err)) {
      reportApiError({
        path,
        method: "POST",
        code: "PUBLIC_SHARE_RECEIPT_NETWORK_ERROR",
        message: err instanceof Error ? err.message : "提交公开分享回执网络请求失败",
        error: err,
      });
    }
    throw err;
  }
  const data = (await resp.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    code?: string;
  } & Partial<SubmitPublicReceiptResponse>;
  if (!resp.ok) {
    const err = new Error(
      data.message || data.error || `提交回执失败 (${resp.status})`,
    ) as PublicShareFetchError;
    err.status = resp.status;
    err.code = data.code || "RECEIPT_SUBMIT_FAILED";
    if (resp.status >= 500) {
      reportApiError({
        path,
        method: "POST",
        status: resp.status,
        code: err.code,
        message: err.message,
        requestId: resp.headers.get("x-request-id") ?? undefined,
        error: err,
      });
    }
    throw err;
  }
  return data as SubmitPublicReceiptResponse;
}

// ==================== 微信群格式化文案模板 ====================

export interface WeChatAnnouncementCopyInput {
  title: string;
  body?: string;
  className?: string;
  priority?: string;
  shareUrl: string;
  passcode?: string;
}

export function formatWeChatAnnouncementText(input: WeChatAnnouncementCopyInput): string {
  const priorityTag =
    input.priority === "urgent"
      ? "【紧急通知】"
      : input.priority === "important"
        ? "【重要通知】"
        : "【班级通知】";
  const header = input.className ? `${priorityTag}${input.className} · ${input.title}` : `${priorityTag}${input.title}`;
  const summary = (input.body ?? "").trim().replace(/\s+/g, " ");
  const snippet = summary.length > 140 ? `${summary.slice(0, 140)}...` : summary;

  const lines = [header];
  if (snippet) {
    lines.push("", snippet);
  }
  lines.push(
    "",
    `查看详情并免登录一键确认收到：${input.shareUrl}`,
  );
  if (input.passcode?.trim()) {
    lines.push(`访问口令：${input.passcode.trim()}`);
  }
  lines.push(
    "",
    "—— 也可直接在群内接龙确认 ——",
    "#接龙 收到请填写学生姓名",
    "1. ",
  );
  return lines.join("\n");
}

export interface WeChatAssignmentCopyInput {
  title: string;
  subject?: string;
  className?: string;
  dueDate?: string;
  summary?: string;
  shareUrl: string;
  passcode?: string;
}

export function formatWeChatAssignmentText(input: WeChatAssignmentCopyInput): string {
  const subjectTag = input.subject ? `【${input.subject}作业】` : "【今日作业】";
  const header = input.className
    ? `${subjectTag}${input.className} · ${input.title}`
    : `${subjectTag}${input.title}`;
  const cleanSummary = (input.summary ?? "").trim().replace(/\s+/g, " ");
  const snippet = cleanSummary.length > 120 ? `${cleanSummary.slice(0, 120)}...` : cleanSummary;

  const lines = [header];
  if (input.dueDate) {
    lines.push(`截止时间：${input.dueDate}`);
  }
  if (snippet) {
    lines.push(`作业要点：${snippet}`);
  }
  lines.push("", `免登录查看完整作业单：${input.shareUrl}`);
  if (input.passcode?.trim()) {
    lines.push(`访问口令：${input.passcode.trim()}`);
  }
  lines.push("请家长督促孩子按时完成，感谢配合！");
  return lines.join("\n");
}

export interface WeChatWeeklyReportCopyInput {
  studentName: string;
  periodLabel: string;
  summary?: string;
  shareUrl: string;
  passcode?: string;
}

export function formatWeChatWeeklyReportText(input: WeChatWeeklyReportCopyInput): string {
  const cleanSummary = (input.summary ?? "").trim().replace(/\s+/g, " ");
  const snippet = cleanSummary.length > 120 ? `${cleanSummary.slice(0, 120)}...` : cleanSummary;
  const lines = [
    `【成长周报】${input.studentName}（${input.periodLabel}）`,
  ];
  if (snippet) {
    lines.push("", snippet);
  }
  lines.push("", `免登录查看完整成长周报卡片：${input.shareUrl}`);
  if (input.passcode?.trim()) {
    lines.push(`访问口令：${input.passcode.trim()}`);
  }
  return lines.join("\n");
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

// ==================== Excel 友好 UTF-8 BOM CSV 导出 ====================

export async function exportClassAttendanceCsv(
  classId: string,
  params?: { date?: string; fromDate?: string; toDate?: string; timetableSlotId?: string },
): Promise<{ blob: Blob; filename: string }> {
  const q = new URLSearchParams();
  if (params?.date) q.set("date", params.date);
  if (params?.fromDate) q.set("fromDate", params.fromDate);
  if (params?.toDate) q.set("toDate", params.toDate);
  if (params?.timetableSlotId) q.set("timetableSlotId", params.timetableSlotId);
  const qs = q.toString();
  const { blob, contentDisposition } = await requestBlob(
    `/classes/${encodeURIComponent(classId)}/attendance/export${qs ? `?${qs}` : ""}`,
    {
      method: "GET",
      fallbackErrorMessage: (status) => `导出考勤失败 (${status})`,
    },
  );
  const filename = parseFilenameFromContentDisposition(contentDisposition, "class-attendance.csv");
  triggerCsvDownload(blob, filename);
  return { blob, filename };
}

export async function exportClassTimetableCsv(
  classId: string,
): Promise<{ blob: Blob; filename: string }> {
  const { blob, contentDisposition } = await requestBlob(
    `/classes/${encodeURIComponent(classId)}/timetable/export`,
    {
      method: "GET",
      fallbackErrorMessage: (status) => `导出课表失败 (${status})`,
    },
  );
  const filename = parseFilenameFromContentDisposition(contentDisposition, "class-timetable.csv");
  triggerCsvDownload(blob, filename);
  return { blob, filename };
}

export async function exportAnnouncementReceiptsCsv(
  announcementId: string,
): Promise<{ blob: Blob; filename: string }> {
  const { blob, contentDisposition } = await requestBlob(
    `/announcements/${encodeURIComponent(announcementId)}/receipts/export`,
    {
      method: "GET",
      fallbackErrorMessage: (status) => `导出回执名单失败 (${status})`,
    },
  );
  const filename = parseFilenameFromContentDisposition(
    contentDisposition,
    "announcement-receipts.csv",
  );
  triggerCsvDownload(blob, filename);
  return { blob, filename };
}

export async function exportClassGradebookCsv(
  classId: string,
): Promise<{ blob: Blob; filename: string }> {
  const { blob, contentDisposition } = await requestBlob(
    `/classes/${encodeURIComponent(classId)}/gradebook/export`,
    {
      method: "GET",
      fallbackErrorMessage: (status) => `导出教务成绩册失败 (${status})`,
    },
  );
  const filename = parseFilenameFromContentDisposition(contentDisposition, "class-gradebook.csv");
  triggerCsvDownload(blob, filename);
  return { blob, filename };
}
