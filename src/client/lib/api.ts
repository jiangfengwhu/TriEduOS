import type {
  AIChatRequest,
  AIChatResponse,
  AIProvidersResponse,
  AITestConnectionRequest,
  AITestConnectionResponse,
  AnnouncementItem,
  AuthSessionResponse,
  ClassInviteCodeInfo,
  HomeSchoolMessageItem,
  K12Stage,
  LinkedChildSummary,
  Locale,
  ParentLinkCodeInfo,
  SchoolClassSummary,
  StorageObjectSummary,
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
