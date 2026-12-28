import type {
  ClassCommentItem,
  ClassCommentListResponse,
  CreateClassCommentRequest,
  UpdateClassCommentRequest,
} from "@shared/types";
import { ApiError } from "./api";

const API_BASE = "/api";

async function commentRequestJson<T>(path: string, init?: RequestInit): Promise<T> {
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

/** 校验单条评论文本（去除空白后 1~1000 字符） */
export const MAX_CLASS_COMMENT_CHARS = 1000;

export function validateClassCommentDraft(raw: string): { ok: true; text: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "请输入评论内容后再发送" };
  }
  if (Array.from(trimmed).length > MAX_CLASS_COMMENT_CHARS) {
    return { ok: false, error: `单条评论最多 ${MAX_CLASS_COMMENT_CHARS} 个字符` };
  }
  return { ok: true, text: trimmed };
}

export interface ClassCommentListParams {
  limit?: number;
  before?: string | null;
  offset?: number;
}

export interface PaginatedClassCommentListResponse extends ClassCommentListResponse {
  hasMore?: boolean;
  total?: number;
  nextBefore?: string | null;
}

export function buildClassCommentListQuery(params?: ClassCommentListParams): string {
  if (!params) return "";
  const sp = new URLSearchParams();
  if (typeof params.limit === "number" && Number.isFinite(params.limit) && params.limit > 0) {
    sp.set("limit", String(Math.floor(params.limit)));
  }
  if (params.before && params.before.trim()) {
    sp.set("before", params.before.trim());
  }
  if (typeof params.offset === "number" && Number.isFinite(params.offset) && params.offset > 0) {
    sp.set("offset", String(Math.floor(params.offset)));
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : "";
}

// ==================== 作业公开评论 ====================

export function listAssignmentCommentsApi(
  assignmentId: string,
  params?: ClassCommentListParams,
): Promise<PaginatedClassCommentListResponse> {
  return commentRequestJson<PaginatedClassCommentListResponse>(
    `/assignments/${encodeURIComponent(assignmentId)}/comments${buildClassCommentListQuery(params)}`,
  );
}

export function createAssignmentCommentApi(
  assignmentId: string,
  payload: CreateClassCommentRequest,
): Promise<{ comment: ClassCommentItem }> {
  return commentRequestJson<{ comment: ClassCommentItem }>(
    `/assignments/${encodeURIComponent(assignmentId)}/comments`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function setAssignmentCommentsSettingApi(
  assignmentId: string,
  allowComments: boolean,
): Promise<{ assignmentId: string; allowComments: boolean }> {
  return commentRequestJson<{ assignmentId: string; allowComments: boolean }>(
    `/assignments/${encodeURIComponent(assignmentId)}/comments-setting`,
    {
      method: "PATCH",
      body: JSON.stringify({ allowComments }),
    },
  );
}

// ==================== 作业提交私密评论 ====================

export function listSubmissionCommentsApi(
  submissionId: string,
  params?: ClassCommentListParams,
): Promise<PaginatedClassCommentListResponse> {
  return commentRequestJson<PaginatedClassCommentListResponse>(
    `/submissions/${encodeURIComponent(submissionId)}/comments${buildClassCommentListQuery(params)}`,
  );
}

export function createSubmissionCommentApi(
  submissionId: string,
  payload: CreateClassCommentRequest,
): Promise<{ comment: ClassCommentItem }> {
  return commentRequestJson<{ comment: ClassCommentItem }>(
    `/submissions/${encodeURIComponent(submissionId)}/comments`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

// ==================== 班级公告评论 ====================

export function listAnnouncementCommentsApi(
  announcementId: string,
  params?: ClassCommentListParams,
): Promise<PaginatedClassCommentListResponse> {
  return commentRequestJson<PaginatedClassCommentListResponse>(
    `/announcements/${encodeURIComponent(announcementId)}/comments${buildClassCommentListQuery(params)}`,
  );
}

export function createAnnouncementCommentApi(
  announcementId: string,
  payload: CreateClassCommentRequest,
): Promise<{ comment: ClassCommentItem }> {
  return commentRequestJson<{ comment: ClassCommentItem }>(
    `/announcements/${encodeURIComponent(announcementId)}/comments`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

// ==================== 班级答疑讨论区 ====================

export function listClassQACommentsApi(
  classId: string,
  params?: ClassCommentListParams,
): Promise<PaginatedClassCommentListResponse> {
  return commentRequestJson<PaginatedClassCommentListResponse>(
    `/classes/${encodeURIComponent(classId)}/qa-comments${buildClassCommentListQuery(params)}`,
  );
}

export function createClassQACommentApi(
  classId: string,
  payload: CreateClassCommentRequest,
): Promise<{ comment: ClassCommentItem }> {
  return commentRequestJson<{ comment: ClassCommentItem }>(
    `/classes/${encodeURIComponent(classId)}/qa-comments`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

// ==================== 评论管理（置顶 / 已解决 / 软删除） ====================

export function updateClassCommentApi(
  commentId: string,
  payload: UpdateClassCommentRequest,
): Promise<{ comment: ClassCommentItem }> {
  return commentRequestJson<{ comment: ClassCommentItem }>(
    `/comments/${encodeURIComponent(commentId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
}

export function deleteClassCommentApi(commentId: string): Promise<{ deleted: boolean }> {
  return commentRequestJson<{ deleted: boolean }>(
    `/comments/${encodeURIComponent(commentId)}`,
    {
      method: "DELETE",
    },
  );
}
