import type {
  AIChatRequest,
  AIChatResponse,
  AIProvidersResponse,
  AnnouncementItem,
  HomeSchoolMessageItem,
  StorageObjectSummary,
  WorkspaceDashboardResponse,
  WorkspaceRole,
} from "../../shared/types";

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) || "/api";

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(text || `Request failed with status ${response.status}`);
  }
  return (await response.json()) as T;
}

export function fetchAIProviders(): Promise<AIProvidersResponse> {
  return requestJson<AIProvidersResponse>("/ai/providers");
}

export function sendAIChat(payload: AIChatRequest): Promise<AIChatResponse> {
  return requestJson<AIChatResponse>("/ai/chat", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function fetchWorkspace(role: WorkspaceRole): Promise<WorkspaceDashboardResponse> {
  return requestJson<WorkspaceDashboardResponse>(`/workspace/${role}`);
}

export function createAnnouncement(payload: {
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
  senderId?: string;
  recipientId?: string;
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
