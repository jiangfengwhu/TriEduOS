import { requestJson } from "./api";

export type GuardrailEventCategory =
  | "self_harm_crisis"
  | "bullying_crisis"
  | "minor_harmful_content"
  | "prompt_injection"
  | "socratic_answer_leak"
  | "role_spoof"
  | "client_system_stripped";

export interface AIGuardrailEventItem {
  id: string;
  schoolId: string;
  studentUserId: string;
  sessionId?: string | null;
  category: GuardrailEventCategory | string;
  ruleHit: string;
  action: string;
  redactedSummary: string;
  status: "open" | "acknowledged";
  acknowledgedBy?: string | null;
  acknowledgedByName?: string | null;
  acknowledgedAt?: string | null;
  createdAt: string;
}

export interface TutorReviewSessionItem {
  id: string;
  studentUserId: string;
  title: string;
  subject: string;
  classId?: string | null;
  assignmentId?: string | null;
  mistakeId?: string | null;
  textbookId?: string | null;
  chapterId?: string | null;
  textbookTitle?: string | null;
  textbookTitleEn?: string | null;
  chapterTitle?: string | null;
  chapterTitleEn?: string | null;
  knowledgePoint: string;
  locale: string;
  aiProvider?: string | null;
  aiModel?: string | null;
  messageCount: number;
  lastMessagePreview?: string;
  createdAt: string;
  updatedAt: string;
  hintsUsed: number;
  guardrailEventsCount: number;
  hasCrisisAlert: boolean;
  hasAnswerLeak: boolean;
}

export interface TutorStuckKnowledgePoint {
  subject: string;
  knowledgePoint: string;
  sessionCount: number;
  hintsUsed: number;
}

export interface TutorReviewSummary {
  windowDays: number;
  recentSessionCount: number;
  totalHintsUsed: number;
  unacknowledgedAlertCount: number;
  openCrisisAlertCount: number;
  topStuckKnowledgePoints: TutorStuckKnowledgePoint[];
}

export interface TutorReviewSessionsResponse {
  studentId: string;
  sessions: TutorReviewSessionItem[];
  summary: TutorReviewSummary | null;
}

export interface TutorReviewMessageItem {
  id: string;
  sessionId: string;
  role: "user" | "assistant";
  content: string;
  hintLevel: number;
  aiProvider?: string | null;
  aiModel?: string | null;
  createdAt: string;
}

export interface TutorReviewSessionDetailResponse {
  session: TutorReviewSessionItem;
  messages: TutorReviewMessageItem[];
  scaffoldStage?: string;
  hintsUsed: number;
  maxHintLevel: number;
  guardrailEvents: AIGuardrailEventItem[];
  readOnly: boolean;
}

export interface TutorGuardrailEventsResponse {
  studentId: string;
  events: AIGuardrailEventItem[];
}

export function isCrisisGuardrailCategory(category: string): boolean {
  return (
    category === "self_harm_crisis" ||
    category === "bullying_crisis" ||
    category === "minor_harmful_content"
  );
}

export async function fetchStudentTutorReviewSessionsApi(
  studentId: string,
  signal?: AbortSignal,
): Promise<TutorReviewSessionsResponse> {
  return requestJson<TutorReviewSessionsResponse>(
    `/tutor/review/students/${encodeURIComponent(studentId)}/sessions`,
    { signal },
  );
}

export async function fetchStudentTutorReviewSessionDetailApi(
  studentId: string,
  sessionId: string,
  signal?: AbortSignal,
): Promise<TutorReviewSessionDetailResponse> {
  return requestJson<TutorReviewSessionDetailResponse>(
    `/tutor/review/students/${encodeURIComponent(studentId)}/sessions/${encodeURIComponent(sessionId)}`,
    { signal },
  );
}

export async function fetchStudentGuardrailEventsApi(
  studentId: string,
  status?: "open" | "acknowledged",
  signal?: AbortSignal,
): Promise<TutorGuardrailEventsResponse> {
  const qs = status ? `?status=${encodeURIComponent(status)}` : "";
  return requestJson<TutorGuardrailEventsResponse>(
    `/tutor/review/students/${encodeURIComponent(studentId)}/guardrail-events${qs}`,
    { signal },
  );
}

export async function acknowledgeGuardrailEventApi(
  eventId: string,
): Promise<{ event: AIGuardrailEventItem }> {
  return requestJson<{ event: AIGuardrailEventItem }>(
    `/tutor/review/guardrail-events/${encodeURIComponent(eventId)}/ack`,
    { method: "POST" },
  );
}
