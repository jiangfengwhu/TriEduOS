import type {
  ClassInviteCodeInfo,
  K12Stage,
  SchoolClassSummary,
} from "../../shared/types";
import { requestBlob, requestJson } from "./api";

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
  myRole?: "admin" | ClassTeacherRole | "substitute";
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
  const { blob, contentDisposition } = await requestBlob(
    `/classes/${encodeURIComponent(classId)}/students/export`,
    {
      method: "GET",
      fallbackErrorMessage: (status) => `Export failed (${status})`,
    },
  );
  const filename = parseFilenameFromContentDisposition(
    contentDisposition,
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
