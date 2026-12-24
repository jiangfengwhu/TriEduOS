export type Locale = "zh-CN" | "en";

export type UserRole = "teacher" | "student" | "parent" | "admin";

export type WorkspaceRole = "teacher" | "student" | "parent";

export type K12Stage = "elementary" | "middle" | "high";

export type AIProviderId = "workers-ai" | "openai" | "gemini" | "anthropic" | "mock";

export interface AIProviderCapabilities {
  chat: boolean;
  streaming: boolean;
  systemPrompt: boolean;
  maxContextTokens: number;
}

export interface AIProviderStatus {
  id: AIProviderId;
  name: string;
  model: string;
  configured: boolean;
  healthy: boolean;
  isDefault: boolean;
  mode: "cloud-binding" | "external-api" | "local-fallback";
  capabilities: AIProviderCapabilities;
  reason?: string;
}

export interface AIMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AIChatRequest {
  provider?: AIProviderId;
  model?: string;
  role?: WorkspaceRole;
  locale?: Locale;
  sessionId?: string;
  allowFallback?: boolean;
  messages: AIMessage[];
}

export interface AIUsageMetrics {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencyMs: number;
}

export interface AIChatResponse {
  id: string;
  sessionId: string;
  provider: AIProviderId;
  requestedProvider: AIProviderId;
  model: string;
  reply: string;
  usedFallback: boolean;
  fallbackReason?: string;
  usage: AIUsageMetrics;
  createdAt: string;
}

export interface AIProvidersResponse {
  defaultProvider: AIProviderId;
  activeProvider: AIProviderId;
  providers: AIProviderStatus[];
}

export interface SchoolClassSummary {
  id: string;
  stage: K12Stage;
  gradeLevel: number;
  className: string;
  classNameEn: string;
  academicYear: string;
  studentCount: number;
}

export interface CourseItem {
  id: string;
  classId: string;
  code: string;
  nameZh: string;
  nameEn: string;
  stage: K12Stage;
  teacherName: string;
  teacherNameEn: string;
  schedule: Array<{ day: string; time: string; room: string }>;
}

export interface AssignmentItem {
  id: string;
  courseId: string;
  courseNameZh: string;
  courseNameEn: string;
  titleZh: string;
  titleEn: string;
  descriptionZh: string;
  descriptionEn: string;
  dueAt: string;
  maxScore: number;
  status: "draft" | "published" | "closed";
  submissionStatus?: "pending" | "submitted" | "graded" | "late";
  score?: number | null;
  feedback?: string | null;
  submittedCount?: number;
  totalStudents?: number;
}

export interface AttendanceItem {
  id: string;
  studentId: string;
  studentName: string;
  studentNameEn: string;
  recordDate: string;
  status: "present" | "late" | "absent" | "excused";
  noteZh: string;
  noteEn: string;
}

export interface AnnouncementItem {
  id: string;
  audience: "all" | "teachers" | "students" | "parents";
  titleZh: string;
  titleEn: string;
  bodyZh: string;
  bodyEn: string;
  priority: "normal" | "important" | "urgent";
  authorName: string;
  authorNameEn: string;
  publishedAt: string;
}

export interface HomeSchoolMessageItem {
  id: string;
  senderId: string;
  senderName: string;
  senderNameEn: string;
  senderRole: UserRole;
  recipientId: string;
  recipientName: string;
  recipientNameEn: string;
  subject: string;
  body: string;
  createdAt: string;
}

export interface StorageObjectSummary {
  key: string;
  category: "homework" | "lesson-materials" | "avatars";
  filename: string;
  size: number;
  contentType: string;
  uploadedAt: string;
}

export interface WorkspaceDashboardResponse {
  role: WorkspaceRole;
  dataSource: "d1" | "seed-fallback";
  school: {
    id: string;
    name: string;
    nameEn: string;
    code: string;
  };
  currentUser: {
    id: string;
    displayName: string;
    displayNameEn: string;
    role: UserRole;
    className?: string;
    classNameEn?: string;
  };
  stats: {
    primaryCount: number;
    secondaryCount: number;
    tertiaryValue: string;
    quaternaryCount: number;
  };
  classes: SchoolClassSummary[];
  courses: CourseItem[];
  assignments: AssignmentItem[];
  attendance: AttendanceItem[];
  announcements: AnnouncementItem[];
  messages: HomeSchoolMessageItem[];
  materials: StorageObjectSummary[];
  childSummary?: {
    studentId: string;
    displayName: string;
    displayNameEn: string;
    className: string;
    classNameEn: string;
    attendanceRate: number;
    averageScore: number;
    completedAssignments: number;
    totalAssignments: number;
  };
}
