import type {
  ClassInviteCodeInfo,
  K12Stage,
  SchoolClassSummary,
} from "../../shared/types";
import { API_BASE, ApiError, parseErrorPayload, requestJson } from "./api";
import { reportApiError } from "./errorReporter";

export type ClassTeacherRole = "homeroom" | "subject_teacher" | "assistant";
export type ClassStatusFilter = "active" | "archived" | "all";

export interface ClassTeacherSummary {
  id: string;
  classId: string;
  teacherUserId: string;
  displayName: string;
  displayNameEn: string;
  email: string;
  role: ClassTeacherRole;
  subjectLabel: string;
  addedBy?: string;
  createdAt: string;
}

export interface ClassLifecycleSummary extends SchoolClassSummary {
  archivedAt?: string | null;
  archivedBy?: string;
  promotedFromClassId?: string;
  myRole?: "admin" | ClassTeacherRole;
  teachers?: ClassTeacherSummary[];
}

export interface UpdateClassRequest {
  className: string;
  classNameEn?: string;
  gradeLevel: number;
  stage?: K12Stage;
  subject?: string;
  academicYear: string;
}

export interface PromoteClassRequest {
  className: string;
  classNameEn?: string;
  gradeLevel: number;
  stage?: K12Stage;
  subject?: string;
  academicYear: string;
  copyStudyGroups: boolean;
  archiveSourceClass: boolean;
}

export interface PromoteClassResponse {
  class: ClassLifecycleSummary;
  inviteCode: ClassInviteCodeInfo;
  copiedStudents: number;
  copiedStudyGroups: number;
  sourceArchived: boolean;
}

export interface AddClassTeacherRequest {
  teacherUserId?: string;
  email?: string;
  role: "subject_teacher" | "assistant";
  subjectLabel?: string;
}

export function inferStageFromGrade(gradeLevel: number): K12Stage {
  if (gradeLevel <= 6) return "elementary";
  if (gradeLevel <= 9) return "middle";
  return "high";
}

export function suggestNextAcademicYear(raw?: string): string {
  const trimmed = (raw ?? "").trim();
  const match = /^(\d{4})\s*-\s*(\d{4})$/.exec(trimmed);
  if (match) {
    const start = Number(match[1]);
    const end = Number(match[2]);
    if (Number.isFinite(start) && end === start + 1) {
      return `${start + 1}-${end + 1}`;
    }
  }
  const nowYear = new Date().getFullYear();
  return `${nowYear}-${nowYear + 1}`;
}

export function suggestPromotedClassName(currentName: string, nextGradeLevel: number): string {
  const cnDigits = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"];
  const trimmed = currentName.trim();
  if (!trimmed) {
    return `${cnDigits[nextGradeLevel] ?? nextGradeLevel}年级(1)班`;
  }
  // Replace "Grade N" pattern if present
  if (/Grade\s+\d+/i.test(trimmed)) {
    return trimmed.replace(/Grade\s+\d+/i, `Grade ${nextGradeLevel}`);
  }
  // Replace Chinese grade prefix like "七年级" -> "八年级"
  const prevDigit = cnDigits[nextGradeLevel - 1];
  const nextDigit = cnDigits[nextGradeLevel];
  if (prevDigit && nextDigit && trimmed.includes(`${prevDigit}年级`)) {
    return trimmed.replace(`${prevDigit}年级`, `${nextDigit}年级`);
  }
  if (trimmed.includes(`初一`) && nextGradeLevel === 8) {
    return trimmed.replace("初一", "初二");
  }
  if (trimmed.includes(`初二`) && nextGradeLevel === 9) {
    return trimmed.replace("初二", "初三");
  }
  if (trimmed.includes(`高一`) && nextGradeLevel === 11) {
    return trimmed.replace("高一", "高二");
  }
  if (trimmed.includes(`高二`) && nextGradeLevel === 12) {
    return trimmed.replace("高二", "高三");
  }
  return `${trimmed} (${nextGradeLevel}年级)`;
}

export function canManageClassLifecycle(
  cls: ClassLifecycleSummary,
  currentUserId?: string,
  isAdmin?: boolean,
): boolean {
  if (isAdmin) return true;
  if (cls.myRole === "admin" || cls.myRole === "homeroom") return true;
  if (cls.myRole === "subject_teacher" || cls.myRole === "assistant") return false;
  if (currentUserId && cls.homeroomTeacherId) {
    return cls.homeroomTeacherId === currentUserId;
  }
  return true;
}

export function listClassesByStatus(
  status: ClassStatusFilter = "active",
): Promise<{ classes: ClassLifecycleSummary[] }> {
  const qs = `?status=${encodeURIComponent(status)}`;
  return requestJson<{ classes: ClassLifecycleSummary[] }>(`/classes${qs}`);
}

export function updateClassInfo(
  classId: string,
  payload: UpdateClassRequest,
): Promise<{ class: ClassLifecycleSummary }> {
  return requestJson<{ class: ClassLifecycleSummary }>(`/classes/${encodeURIComponent(classId)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function archiveClass(classId: string): Promise<{ class: ClassLifecycleSummary }> {
  return requestJson<{ class: ClassLifecycleSummary }>(
    `/classes/${encodeURIComponent(classId)}/archive`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );
}

export function restoreClass(classId: string): Promise<{ class: ClassLifecycleSummary }> {
  return requestJson<{ class: ClassLifecycleSummary }>(
    `/classes/${encodeURIComponent(classId)}/restore`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );
}

export function promoteClass(
  classId: string,
  payload: PromoteClassRequest,
): Promise<PromoteClassResponse> {
  return requestJson<PromoteClassResponse>(
    `/classes/${encodeURIComponent(classId)}/promote`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function listClassTeachers(
  classId: string,
): Promise<{ teachers: ClassTeacherSummary[] }> {
  return requestJson<{ teachers: ClassTeacherSummary[] }>(
    `/classes/${encodeURIComponent(classId)}/teachers`,
  );
}

export function addClassTeacher(
  classId: string,
  payload: AddClassTeacherRequest,
): Promise<{ teacher: ClassTeacherSummary }> {
  return requestJson<{ teacher: ClassTeacherSummary }>(
    `/classes/${encodeURIComponent(classId)}/teachers`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function removeClassTeacher(
  classId: string,
  teacherId: string,
): Promise<{ removed: boolean; classId: string; teacherId: string }> {
  return requestJson<{ removed: boolean; classId: string; teacherId: string }>(
    `/classes/${encodeURIComponent(classId)}/teachers/${encodeURIComponent(teacherId)}`,
    {
      method: "DELETE",
    },
  );
}

function parseFilenameFromContentDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      // fallback below
    }
  }
  const asciiMatch = /filename="([^"]+)"/i.exec(header);
  if (asciiMatch?.[1]) {
    return asciiMatch[1].trim();
  }
  return fallback;
}

export async function exportClassStudentsCsv(
  classId: string,
  fallbackName = "class-roster.csv",
): Promise<{ blob: Blob; filename: string }> {
  const startedAt = Date.now();
  const path = `${API_BASE}/classes/${encodeURIComponent(classId)}/students/export`;
  let response: Response;
  try {
    response = await fetch(path, {
      method: "GET",
      credentials: "include",
    });
  } catch (err) {
    reportApiError({
      path,
      method: "GET",
      message: err instanceof Error ? err.message : "Export network error",
      durationMs: Date.now() - startedAt,
      error: err,
    });
    throw err;
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    const { message, code, details } = parseErrorPayload(
      text,
      `Export failed (${response.status})`,
    );
    const headerId =
      response.headers.get("X-Request-ID") || response.headers.get("x-request-id");
    const detailId = typeof details?.requestId === "string" ? details.requestId.trim() : undefined;
    const requestId = headerId?.trim() || detailId || undefined;
    const apiErr = new ApiError(response.status, message, code, details, requestId);
    if (response.status >= 500) {
      reportApiError({
        path,
        method: "GET",
        status: response.status,
        code,
        message,
        requestId,
        durationMs: Date.now() - startedAt,
        error: apiErr,
      });
    }
    throw apiErr;
  }
  const blob = await response.blob();
  const filename = parseFilenameFromContentDisposition(
    response.headers.get("Content-Disposition"),
    fallbackName,
  );
  return { blob, filename };
}

export function triggerCsvDownload(blob: Blob, filename: string): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}
