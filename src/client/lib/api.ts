import type {
  AIChatRequest,
  AIChatResponse,
  AIGradeSuggestion,
  AIProvidersResponse,
  AIRequestProviderConfig,
  AITestConnectionRequest,
  AITestConnectionResponse,
  AnnouncementItem,
  AssignmentItem,
  AuthSessionResponse,
  BulkAttendanceRequest,
  ClassAttendanceResponse,
  ClassInviteCodeInfo,
  ClassStudentSummary,
  CreateAssignmentRequest,
  CreateLessonPlanRequest,
  CreateTimetableSlotRequest,
  GenerateAssignmentAIRequest,
  GenerateAssignmentAIResponse,
  GenerateLessonPlanRequest,
  GenerateLessonPlanResponse,
  GradebookResponse,
  HomeSchoolMessageItem,
  K12Stage,
  LessonPlanItem,
  LinkedChildSummary,
  Locale,
  ParentLinkCodeInfo,
  SchoolClassSummary,
  StorageObjectSummary,
  SubmissionItem,
  TimetableSlot,
  UpdateAssignmentRequest,
  UpdateLessonPlanRequest,
  UpdateTimetableSlotRequest,
  WorkspaceDashboardResponse,
  WorkspaceRole,
} from "../../shared/types";

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) || "/api";

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  if (!response.ok) {
    const text = await response.text();
    let message = text || `Request failed with status ${response.status}`;
    let code: string | undefined;
    try {
      const parsed = JSON.parse(text) as { error?: { code?: string; message?: string } };
      if (parsed.error?.message) {
        message = parsed.error.message;
        code = parsed.error.code;
      }
    } catch {
      // keep raw text
    }
    throw new ApiError(response.status, message, code);
  }
  return (await response.json()) as T;
}

// -------------------- Auth --------------------

export function fetchCurrentUser(): Promise<AuthSessionResponse> {
  return requestJson<AuthSessionResponse>("/auth/me");
}

export function registerAccount(payload: {
  email: string;
  password: string;
  displayName: string;
  role: WorkspaceRole;
  preferredLocale?: Locale;
}): Promise<AuthSessionResponse> {
  return requestJson<AuthSessionResponse>("/auth/register", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function loginAccount(payload: {
  email: string;
  password: string;
}): Promise<AuthSessionResponse> {
  return requestJson<AuthSessionResponse>("/auth/login", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function loginDemoAccount(role: WorkspaceRole): Promise<AuthSessionResponse> {
  return requestJson<AuthSessionResponse>("/auth/demo", {
    method: "POST",
    body: JSON.stringify({ role }),
  });
}

export function logoutAccount(): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>("/auth/logout", {
    method: "POST",
  });
}

// -------------------- AI --------------------

export function fetchAIProviders(): Promise<AIProvidersResponse> {
  return requestJson<AIProvidersResponse>("/ai/providers");
}

export function sendAIChat(payload: AIChatRequest): Promise<AIChatResponse> {
  return requestJson<AIChatResponse>("/ai/chat", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function testAIConnection(
  payload: AITestConnectionRequest,
): Promise<AITestConnectionResponse> {
  const response = await fetch(`${API_BASE}/ai/test`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return (await response.json()) as AITestConnectionResponse;
}

// -------------------- Workspace & Classes --------------------

export function fetchWorkspace(
  role: WorkspaceRole,
  studentId?: string,
): Promise<WorkspaceDashboardResponse> {
  const qs = studentId ? `?studentId=${encodeURIComponent(studentId)}` : "";
  return requestJson<WorkspaceDashboardResponse>(`/workspace/${role}${qs}`);
}

export function createClass(payload: {
  className: string;
  classNameEn?: string;
  gradeLevel: number;
  stage?: K12Stage;
  subject?: string;
  academicYear?: string;
}): Promise<{ class: SchoolClassSummary; inviteCode: ClassInviteCodeInfo }> {
  return requestJson<{ class: SchoolClassSummary; inviteCode: ClassInviteCodeInfo }>("/classes", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function rotateClassInviteCode(
  classId: string,
): Promise<{ inviteCode: ClassInviteCodeInfo }> {
  return requestJson<{ inviteCode: ClassInviteCodeInfo }>(
    `/classes/${encodeURIComponent(classId)}/invite-code/rotate`,
    { method: "POST" },
  );
}

export function joinClassByCode(
  code: string,
): Promise<{ class: SchoolClassSummary; enrolled: boolean; alreadyEnrolled: boolean }> {
  return requestJson<{ class: SchoolClassSummary; enrolled: boolean; alreadyEnrolled: boolean }>(
    "/classes/join",
    {
      method: "POST",
      body: JSON.stringify({ code }),
    },
  );
}

// -------------------- Parent-Student Links --------------------

export function createParentLinkCode(
  studentId?: string,
): Promise<{ linkCode: ParentLinkCodeInfo }> {
  return requestJson<{ linkCode: ParentLinkCodeInfo }>("/parent-links/codes", {
    method: "POST",
    body: JSON.stringify(studentId ? { studentId } : {}),
  });
}

export function redeemParentLinkCode(payload: {
  code: string;
  relationship: "mother" | "father" | "guardian";
}): Promise<{ child: LinkedChildSummary; linked: boolean }> {
  return requestJson<{ child: LinkedChildSummary; linked: boolean }>("/parent-links/redeem", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// -------------------- Announcements, Messages & Storage --------------------

export function createAnnouncement(payload: {
  classId?: string;
  titleZh: string;
  titleEn?: string;
  bodyZh: string;
  bodyEn?: string;
  audience: "all" | "teachers" | "students" | "parents";
  priority: "normal" | "important" | "urgent";
}): Promise<{ announcement: AnnouncementItem }> {
  return requestJson<{ announcement: AnnouncementItem }>("/announcements", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function createHomeSchoolMessage(payload: {
  recipientId?: string;
  studentId?: string;
  subject: string;
  body: string;
}): Promise<{ message: HomeSchoolMessageItem }> {
  return requestJson<{ message: HomeSchoolMessageItem }>("/messages", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function uploadStorageMaterial(payload: {
  category: "homework" | "lesson-materials" | "avatars";
  scopeId: string;
  filename: string;
  contentType: string;
  content: string;
}): Promise<{ object: StorageObjectSummary }> {
  return requestJson<{ object: StorageObjectSummary }>("/storage/upload", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// -------------------- Phase 2: Teacher Workbench APIs --------------------

export function generateLessonPlanAI(
  payload: GenerateLessonPlanRequest,
): Promise<GenerateLessonPlanResponse> {
  return requestJson<GenerateLessonPlanResponse>("/teacher/lesson-plans/generate", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function listLessonPlans(classId?: string): Promise<{ lessonPlans: LessonPlanItem[] }> {
  const qs = classId ? `?classId=${encodeURIComponent(classId)}` : "";
  return requestJson<{ lessonPlans: LessonPlanItem[] }>(`/teacher/lesson-plans${qs}`);
}

export function createLessonPlan(
  payload: CreateLessonPlanRequest,
): Promise<{ lessonPlan: LessonPlanItem }> {
  return requestJson<{ lessonPlan: LessonPlanItem }>("/teacher/lesson-plans", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateLessonPlan(
  id: string,
  payload: UpdateLessonPlanRequest,
): Promise<{ lessonPlan: LessonPlanItem }> {
  return requestJson<{ lessonPlan: LessonPlanItem }>(
    `/teacher/lesson-plans/${encodeURIComponent(id)}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  );
}

export function deleteLessonPlan(id: string): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(`/teacher/lesson-plans/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function generateAssignmentAI(
  payload: GenerateAssignmentAIRequest,
): Promise<GenerateAssignmentAIResponse> {
  return requestJson<GenerateAssignmentAIResponse>("/teacher/assignments/generate", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function listClassAssignments(
  classId: string,
): Promise<{ assignments: AssignmentItem[] }> {
  return requestJson<{ assignments: AssignmentItem[] }>(
    `/classes/${encodeURIComponent(classId)}/assignments`,
  );
}

export function createClassAssignment(
  classId: string,
  payload: CreateAssignmentRequest,
): Promise<{ assignment: AssignmentItem }> {
  return requestJson<{ assignment: AssignmentItem }>(
    `/classes/${encodeURIComponent(classId)}/assignments`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function updateAssignment(
  assignmentId: string,
  payload: UpdateAssignmentRequest,
): Promise<{ assignment: AssignmentItem }> {
  return requestJson<{ assignment: AssignmentItem }>(
    `/assignments/${encodeURIComponent(assignmentId)}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  );
}

export function deleteAssignment(assignmentId: string): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/assignments/${encodeURIComponent(assignmentId)}`,
    { method: "DELETE" },
  );
}

export function listAssignmentSubmissions(
  assignmentId: string,
): Promise<{ assignment: AssignmentItem; submissions: SubmissionItem[] }> {
  return requestJson<{ assignment: AssignmentItem; submissions: SubmissionItem[] }>(
    `/assignments/${encodeURIComponent(assignmentId)}/submissions`,
  );
}

export function requestAIGradeSuggestion(
  submissionId: string,
  payload: AIRequestProviderConfig,
): Promise<{ suggestion: AIGradeSuggestion }> {
  return requestJson<{ suggestion: AIGradeSuggestion }>(
    `/submissions/${encodeURIComponent(submissionId)}/ai-grade`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function gradeSubmission(
  submissionId: string,
  payload: { score: number; feedback: string },
): Promise<{ submission: SubmissionItem }> {
  return requestJson<{ submission: SubmissionItem }>(
    `/submissions/${encodeURIComponent(submissionId)}/grade`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  );
}

export function fetchClassGradebook(classId: string): Promise<GradebookResponse> {
  return requestJson<GradebookResponse>(`/classes/${encodeURIComponent(classId)}/gradebook`);
}

export function listClassStudents(
  classId: string,
): Promise<{ students: ClassStudentSummary[] }> {
  return requestJson<{ students: ClassStudentSummary[] }>(
    `/classes/${encodeURIComponent(classId)}/students`,
  );
}

export function fetchClassAttendance(
  classId: string,
  date?: string,
): Promise<ClassAttendanceResponse> {
  const qs = date ? `?date=${encodeURIComponent(date)}` : "";
  return requestJson<ClassAttendanceResponse>(
    `/classes/${encodeURIComponent(classId)}/attendance${qs}`,
  );
}

export function bulkMarkAttendance(
  classId: string,
  payload: BulkAttendanceRequest,
): Promise<ClassAttendanceResponse> {
  return requestJson<ClassAttendanceResponse>(
    `/classes/${encodeURIComponent(classId)}/attendance/bulk`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function listClassTimetable(classId: string): Promise<{ slots: TimetableSlot[] }> {
  return requestJson<{ slots: TimetableSlot[] }>(
    `/classes/${encodeURIComponent(classId)}/timetable`,
  );
}

export function createTimetableSlot(
  classId: string,
  payload: CreateTimetableSlotRequest,
): Promise<{ slot: TimetableSlot }> {
  return requestJson<{ slot: TimetableSlot }>(
    `/classes/${encodeURIComponent(classId)}/timetable`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function updateTimetableSlot(
  slotId: string,
  payload: UpdateTimetableSlotRequest,
): Promise<{ slot: TimetableSlot }> {
  return requestJson<{ slot: TimetableSlot }>(
    `/timetable/${encodeURIComponent(slotId)}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  );
}

export function deleteTimetableSlot(slotId: string): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(`/timetable/${encodeURIComponent(slotId)}`, {
    method: "DELETE",
  });
}

export function listAnnouncements(classId?: string): Promise<{ announcements: AnnouncementItem[] }> {
  const qs = classId ? `?classId=${encodeURIComponent(classId)}` : "";
  return requestJson<{ announcements: AnnouncementItem[] }>(`/announcements${qs}`);
}

export function toggleAnnouncementPin(
  id: string,
  isPinned?: boolean,
): Promise<{ id: string; isPinned: boolean }> {
  return requestJson<{ id: string; isPinned: boolean }>(
    `/announcements/${encodeURIComponent(id)}/pin`,
    {
      method: "PATCH",
      body: JSON.stringify(typeof isPinned === "boolean" ? { isPinned } : {}),
    },
  );
}

export function deleteAnnouncement(id: string): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(`/announcements/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}
