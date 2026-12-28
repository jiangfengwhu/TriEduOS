import type { AuthUser } from "../../shared/types";
import { requestJson } from "./api";

export interface SchoolOnboardingStatus {
  initialized: boolean;
  requiresBootstrapToken: boolean;
  bootstrapEnabled?: boolean;
  mailConfigured: boolean;
}

export interface SchoolRecord {
  id: string;
  name: string;
  nameEn: string;
  code: string;
  stageRange: "elementary" | "middle" | "high" | "k12";
  timezone: string;
  defaultLocale: "zh-CN" | "en";
  isDemo: boolean;
  onboardingCompletedAt?: string;
}

export interface BootstrapSchoolInput {
  schoolName: string;
  schoolNameEn?: string;
  schoolCode: string;
  stageRange: "elementary" | "middle" | "high" | "k12";
  timezone: string;
  defaultLocale: "zh-CN" | "en";
  adminName: string;
  adminNameEn?: string;
  adminEmail: string;
  adminPassword: string;
  bootstrapToken?: string;
}

export interface BootstrapSchoolResponse {
  school: SchoolRecord;
  user: AuthUser;
  token: string;
}

export type StaffStatus = "active" | "unclaimed" | "inactive" | "suspended";
export type StaffRole = "teacher" | "admin";

export interface StaffMemberSummary {
  id: string;
  schoolId: string;
  email: string;
  phone?: string;
  displayName: string;
  displayNameEn: string;
  role: StaffRole;
  status: StaffStatus;
  preferredLocale: string;
  employeeNo?: string;
  subjects: string[];
  claimedAt?: string;
  createdAt: string;
  homeroomClassCount: number;
  collaboratorClassCount: number;
  courseCount: number;
  hasPendingInvite: boolean;
  inviteExpiresAt?: string;
}

export interface StaffListResponse {
  staff: StaffMemberSummary[];
  total: number;
  limit: number;
  offset: number;
  mailConfigured: boolean;
}

export interface InviteDeliveryInfo {
  activationUrl?: string;
  expiresAt: string;
  expiresInHours: number;
  mailConfigured: boolean;
  mailSent: boolean;
  mailWarning?: string;
}

export interface ProvisionTeacherInput {
  displayName: string;
  displayNameEn?: string;
  email: string;
  phone?: string;
  employeeNo?: string;
  subjects?: string[];
  preferredLocale?: "zh-CN" | "en";
}

export interface ProvisionTeacherResult {
  staff: StaffMemberSummary;
  invite: InviteDeliveryInfo;
}

export interface CSVImportRowResult {
  rowNumber: number;
  displayName: string;
  email: string;
  employeeNo?: string;
  status: "valid" | "created" | "duplicate" | "invalid";
  reason?: string;
  staffId?: string;
  activationUrl?: string;
  mailSent?: boolean;
  mailQueued?: boolean;
}

export interface BatchImportTeachersResult {
  dryRun: boolean;
  totalRows: number;
  createdCount: number;
  validCount: number;
  duplicateCount: number;
  invalidCount: number;
  mailConfigured: boolean;
  mailQueued?: boolean;
  rows: CSVImportRowResult[];
}

export interface TeacherActivationPreview {
  schoolName: string;
  schoolNameEn: string;
  schoolCode: string;
  displayName: string;
  displayNameEn: string;
  email: string;
  expiresAt: string;
}

export interface HandoverClassItem {
  classId: string;
  className: string;
  classNameEn: string;
  academicYear: string;
  role: string;
  subjectLabel?: string;
}

export interface HandoverCourseItem {
  courseId: string;
  classId: string;
  className: string;
  code: string;
  nameZh: string;
  nameEn: string;
}

export interface TeacherHandoverPreview {
  staff: StaffMemberSummary;
  homeroomClasses: HandoverClassItem[];
  collaboratorClasses: HandoverClassItem[];
  courses: HandoverCourseItem[];
  requiresSuccessor: boolean;
}

export interface OffboardHandoverResult {
  staffId: string;
  status: "inactive" | "suspended";
  successorId?: string;
  revokedSessions: number;
  transferredHomeroomClasses: number;
  transferredCollaborations: number;
  transferredCourses: number;
}

export async function getSchoolOnboardingStatus(): Promise<SchoolOnboardingStatus> {
  return requestJson<SchoolOnboardingStatus>("/schools/onboarding-status");
}

export async function bootstrapSchool(input: BootstrapSchoolInput): Promise<BootstrapSchoolResponse> {
  return requestJson<BootstrapSchoolResponse>("/schools/bootstrap", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function inspectTeacherActivationToken(token: string): Promise<TeacherActivationPreview> {
  return requestJson<TeacherActivationPreview>("/auth/teacher-activation/inspect", {
    method: "POST",
    body: JSON.stringify({ token }),
  });
}

export async function completeTeacherActivation(input: {
  token: string;
  password: string;
}): Promise<{ user: AuthUser; token: string }> {
  return requestJson<{ user: AuthUser; token: string }>("/auth/teacher-activation/complete", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function listAdminStaff(params?: {
  q?: string;
  status?: StaffStatus | "all";
  role?: StaffRole | "all";
  limit?: number;
  offset?: number;
}): Promise<StaffListResponse> {
  const sp = new URLSearchParams();
  if (params?.q?.trim()) sp.set("q", params.q.trim());
  if (params?.status && params.status !== "all") sp.set("status", params.status);
  if (params?.role && params.role !== "all") sp.set("role", params.role);
  if (params?.limit) sp.set("limit", String(params.limit));
  if (params?.offset) sp.set("offset", String(params.offset));
  const qs = sp.toString();
  return requestJson<StaffListResponse>(`/admin/staff${qs ? `?${qs}` : ""}`);
}

export async function provisionTeacher(input: ProvisionTeacherInput): Promise<ProvisionTeacherResult> {
  return requestJson<ProvisionTeacherResult>("/admin/staff", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function batchImportTeachersCsv(input: {
  csvText: string;
  dryRun?: boolean;
}): Promise<BatchImportTeachersResult> {
  return requestJson<BatchImportTeachersResult>("/admin/staff/import-csv", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function reissueTeacherInvite(staffId: string): Promise<ProvisionTeacherResult> {
  return requestJson<ProvisionTeacherResult>(`/admin/staff/${encodeURIComponent(staffId)}/reissue-invite`, {
    method: "POST",
  });
}

export async function revokeTeacherInvite(staffId: string): Promise<{ revokedCount: number }> {
  return requestJson<{ revokedCount: number }>(`/admin/staff/${encodeURIComponent(staffId)}/revoke-invite`, {
    method: "POST",
  });
}

export async function getTeacherHandoverPreview(staffId: string): Promise<TeacherHandoverPreview> {
  return requestJson<TeacherHandoverPreview>(`/admin/staff/${encodeURIComponent(staffId)}/handover-preview`);
}

export async function offboardTeacher(
  staffId: string,
  input: { status: "inactive" | "suspended"; successorId?: string; reason?: string },
): Promise<OffboardHandoverResult> {
  return requestJson<OffboardHandoverResult>(`/admin/staff/${encodeURIComponent(staffId)}/offboard`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function updateStaffRole(
  staffId: string,
  role: StaffRole,
): Promise<{ staff: StaffMemberSummary }> {
  return requestJson<{ staff: StaffMemberSummary }>(`/admin/staff/${encodeURIComponent(staffId)}/role`, {
    method: "PATCH",
    body: JSON.stringify({ role }),
  });
}

/**
 * Generates a UTF-8 BOM CSV template for batch teacher provisioning.
 */
export function buildTeacherImportCsvTemplate(): string {
  return [
    "\uFEFF姓名,邮箱,工号,任教学科,手机号,英文名",
    "张敏,zhang.min@school.edu.cn,T2026001,数学;物理,13800138101,Min Zhang",
    "李婷,li.ting@school.edu.cn,T2026002,语文,13800138102,Ting Li",
  ].join("\n");
}

/**
 * Extracts a teacher activation token from URL fragment (`#token=...&action=activate` or `#activateToken=...`).
 * Deliberately ignores `#resetToken=...` used by password recovery.
 */
export function extractTeacherActivationTokenFromLocation(loc: { hash?: string }): string {
  const rawHash = (loc.hash ?? "").trim();
  if (!rawHash) return "";
  const cleaned = rawHash.replace(/^#/, "").replace(/^\?/, "");
  const params = new URLSearchParams(cleaned);
  if (params.has("resetToken")) return "";
  const explicit = (params.get("activateToken") ?? "").trim();
  if (explicit) return explicit;
  const tok = (params.get("token") ?? "").trim();
  if (tok) return tok;
  return "";
}

/**
 * Removes activation token parameters from the URL fragment so sensitive one-time tokens
 * do not remain in browser history or the address bar.
 */
export function stripTeacherActivationTokenFromURL(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (!url.hash) return null;
  const cleaned = url.hash.replace(/^#/, "").replace(/^\?/, "");
  const params = new URLSearchParams(cleaned);
  if (!params.has("token") && !params.has("activateToken")) {
    return null;
  }
  params.delete("token");
  params.delete("activateToken");
  if (params.get("action") === "activate") {
    params.delete("action");
  }
  const nextHash = params.toString();
  url.hash = nextHash ? `#${nextHash}` : "";
  return `${url.pathname}${url.search}${url.hash}`;
}
