export type Locale = "zh-CN" | "en";

export type UserRole = "teacher" | "student" | "parent" | "admin";

export type WorkspaceRole = "teacher" | "student" | "parent";

export type K12Stage = "elementary" | "middle" | "high";

export type AIProviderId = "openai" | "gemini" | "anthropic" | "custom" | "mock";

export interface AIProviderCapabilities {
  chat: boolean;
  streaming: boolean;
  systemPrompt: boolean;
  maxContextTokens: number;
  toolCalling?: boolean;
  structuredOutput?: boolean;
}

export interface AIToolParameterSchema {
  type: "object";
  properties?: Record<string, Record<string, unknown>>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface AIToolDefinition {
  name: string;
  description: string;
  parameters: AIToolParameterSchema;
}

export type AIToolChoice =
  | "auto"
  | "none"
  | "required"
  | { type: "function"; name: string };

export interface AIToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  rawArguments?: string;
}

export type AIFinishReason =
  | "stop"
  | "tool_calls"
  | "length"
  | "max_steps"
  | "loop_detected"
  | "error";

export interface AIToolExecutionTraceStep {
  step: number;
  toolCallId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  result?: string;
  error?: string;
  durationMs: number;
  usedReactFallback?: boolean;
}

export interface AIMultiStepConfig {
  maxSteps?: number;
  maxDuplicateCalls?: number;
}

export interface AIMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCallId?: string;
  toolName?: string;
  toolCalls?: AIToolCall[];
}

export interface ParentAIChatContext {
  weekStart?: string;
  weekEnd?: string;
  summary?: string;
  highlights?: string[];
  weakPoints?: string[];
  metrics?: Partial<ParentWeeklyReportMetrics>;
}

export type AgentEntityType =
  | "class"
  | "student"
  | "assignment"
  | "textbook"
  | "chapter"
  | "mistake"
  | "practice"
  | "weekly_report"
  | "attendance"
  | "announcement"
  | "message_thread"
  | "lesson_plan"
  | "knowledge_node"
  | "document"
  | "class_qa";

export interface AgentFocusedEntity {
  type: AgentEntityType;
  id: string;
  label: string;
  sublabel?: string;
  metadata?: Record<string, unknown>;
}

export interface AgentContextPayload {
  role: WorkspaceRole;
  activeTab: string;
  tabLabel?: string;
  classId?: string;
  className?: string;
  studentId?: string;
  studentName?: string;
  entities?: AgentFocusedEntity[];
  summary?: string;
  parentContext?: ParentAIChatContext;
}

export type InlinePolishActionId = "polish" | "concise" | "expand" | "parent_tone";

export type InlinePolishScenarioId =
  | "lesson_plan"
  | "announcement"
  | "grading_feedback"
  | "return_reason"
  | "direct_message"
  | "batch_message";

export interface InlinePolishOptions {
  action: InlinePolishActionId;
  scenario?: InlinePolishScenarioId;
  contextHint?: string;
  customInstruction?: string;
}

export interface AIInlinePolishRequest {
  action: InlinePolishActionId;
  scenario: InlinePolishScenarioId;
  text: string;
  contextHint?: string;
  customInstruction?: string;
  language?: "zh" | "en";
  locale?: Locale;
  provider?: AIProviderId;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  temperature?: number;
  maxTokens?: number;
  allowFallback?: boolean;
  stream?: boolean;
}

export interface AIChatRequest {
  provider?: AIProviderId;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  role?: WorkspaceRole;
  locale?: Locale;
  sessionId?: string;
  allowFallback?: boolean;
  stream?: boolean;
  studentId?: string;
  parentContext?: ParentAIChatContext;
  agentContext?: AgentContextPayload;
  inlinePolish?: InlinePolishOptions;
  messages: AIMessage[];
  tools?: AIToolDefinition[];
  toolChoice?: AIToolChoice;
  maxSteps?: number;
  toolLoopConfig?: AIMultiStepConfig;
}

export interface AITestConnectionRequest {
  provider: AIProviderId;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
}

export interface AITestConnectionResponse {
  ok: boolean;
  provider: AIProviderId;
  model: string;
  latencyMs: number;
  message?: string;
  error?: string;
}

export interface ClientAIProviderConfig {
  apiKey: string;
  model: string;
  baseUrl: string;
}

export interface ClientAISettings {
  activeProvider: AIProviderId;
  providers: Record<Exclude<AIProviderId, "mock">, ClientAIProviderConfig>;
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
  toolCalls?: AIToolCall[];
  finishReason?: AIFinishReason;
  toolTrace?: AIToolExecutionTraceStep[];
  usedFallback: boolean;
  fallbackReason?: string;
  degraded?: boolean;
  degradeReason?: string;
  usage: AIUsageMetrics;
  createdAt: string;
}

export interface SchoolClassSummary {
  id: string;
  stage: K12Stage;
  gradeLevel: number;
  className: string;
  classNameEn: string;
  subject?: string;
  academicYear: string;
  homeroomTeacherId?: string;
  inviteCode?: string;
  studentCount: number;
  archivedAt?: string | null;
  myRole?: "admin" | "homeroom" | "subject_teacher" | "assistant" | "substitute";
}

export interface AuthUser {
  id: string;
  schoolId: string;
  email: string;
  phone?: string | null;
  avatarKey?: string | null;
  displayName: string;
  displayNameEn: string;
  role: UserRole;
  preferredLocale: Locale;
  isDemo?: boolean;
  isSandbox?: boolean;
}

export interface AuthSessionResponse {
  user: AuthUser;
  token?: string;
  readOnly?: boolean;
  expiresInSeconds?: number;
}

export type SavedAccountStatus = "active" | "expired";

export interface SavedAccountItem {
  userId: string;
  email: string;
  displayName: string;
  displayNameEn: string;
  role: UserRole;
  schoolId: string;
  schoolName: string;
  schoolNameEn: string;
  avatarKey?: string;
  isDemo?: boolean;
  isCurrent: boolean;
  status: SavedAccountStatus;
  expiresAt?: string;
}

export interface SavedAccountsResponse {
  accounts: SavedAccountItem[];
  activeUserId?: string;
}

export interface SwitchAccountResponse {
  user: AuthUser;
  accounts?: SavedAccountItem[];
}

export interface RemoveAccountResponse {
  ok: boolean;
  removedUserId: string;
  switchedToUser?: AuthUser | null;
  accounts?: SavedAccountItem[];
}

export interface LogoutAccountResponse {
  ok: boolean;
  nextUser?: AuthUser | null;
  accounts?: SavedAccountItem[];
}

export interface AuthRecoveryStatusResponse {
  emailResetEnabled: boolean;
  demoLoginEnabled?: boolean;
  sandboxTourEnabled?: boolean;
}

export interface StudentPasswordResetTokenResponse {
  studentId: string;
  displayName: string;
  displayNameEn: string;
  email: string;
  token: string;
  resetUrl: string;
  issuedAt: string;
  expiresAt: string;
  expiresInMinutes: number;
}

export interface ResetClassStudentPasswordResponse {
  studentId: string;
  classId: string;
  displayName: string;
  displayNameEn: string;
  studentNo?: string;
  temporaryPassword: string;
  accountActivated: boolean;
  resetAt: string;
}

export type SubmissionStatus = "pending" | "submitted" | "graded" | "late" | "returned" | "excused";

export interface ClassInviteCodeInfo {
  id: string;
  classId: string;
  code: string;
  isActive: boolean;
  useCount: number;
  maxUses?: number | null;
  expiresAt?: string | null;
  createdAt: string;
}

export interface UpdateClassInviteCodeRequest {
  isActive?: boolean;
  maxUses?: number | null;
  expiresAt?: string | null;
}

export interface ClassStudentPreInvite {
  id: string;
  schoolId: string;
  classId: string;
  email: string;
  displayName: string;
  createdBy: string;
  status: "pending" | "redeemed" | "revoked";
  redeemedByStudentId?: string | null;
  redeemedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BatchImportStudentRowInput {
  row?: number;
  email?: string;
  displayName?: string;
  studentNo?: string;
  parentPhone?: string;
  allowDuplicateName?: boolean;
}

export interface BatchImportRowError {
  row: number;
  email: string;
  reason: string;
}

export interface BatchImportClassStudentsRequest {
  emails?: string[];
  items?: BatchImportStudentRowInput[];
}

export interface BatchImportClassStudentsResponse {
  added: ClassStudentSummary[];
  unclaimedCreated?: ClassStudentSummary[];
  alreadyEnrolled: string[];
  notFound: string[];
  preInvited?: ClassStudentPreInvite[];
  errors?: BatchImportRowError[];
  totalProcessed: number;
}

export interface ParentLinkCodeInfo {
  id: string;
  studentUserId: string;
  code: string;
  isUsed: boolean;
  maxUses?: number;
  useCount?: number;
  remainingUses?: number;
  expiresAt: string;
  createdAt: string;
}

export interface BatchParentLinkItem {
  studentId: string;
  displayName: string;
  displayNameEn: string;
  accountStatus?: string;
  code: string;
  maxUses: number;
  useCount: number;
  remainingUses: number;
  expiresAt: string;
  reused: boolean;
}

export interface BatchParentLinksResponse {
  classId: string;
  className: string;
  classNameEn: string;
  maxUses: number;
  items: BatchParentLinkItem[];
}

export interface LinkedChildSummary {
  studentId: string;
  displayName: string;
  displayNameEn: string;
  relationship: "mother" | "father" | "guardian";
  className: string;
  classNameEn: string;
  attendanceRate: number;
  averageScore: number;
  completedAssignments: number;
  totalAssignments: number;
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

export type AssignmentCategory = "homework" | "quiz" | "midterm" | "final" | "participation";

export interface AssignmentQuestion {
  id: string;
  prompt: string;
  points: number;
  type:
    | "short-answer"
    | "multiple-choice"
    | "problem-solving"
    | "single_choice"
    | "multiple_choice"
    | "true_false"
    | "short_answer"
    | "essay";
  options?: string[];
  optionKeys?: string[];
  allowMultiple?: boolean;
  answerKey?: string;
}

export type GradeReleasePolicy = "immediate" | "manual";

export type GradeReleaseStatus = "draft" | "released";

export interface AssignmentRubricLevel {
  label: string;
  points: number;
  description: string;
}

export interface AssignmentRubricItem {
  criterion: string;
  maxPoints: number;
  description: string;
  levels?: AssignmentRubricLevel[];
}

export interface RubricScoreItem {
  criterion: string;
  score: number;
  maxPoints: number;
  selectedLevelLabel?: string;
}

export interface AssignmentItem {
  id: string;
  courseId: string;
  classId?: string;
  courseNameZh: string;
  courseNameEn: string;
  titleZh: string;
  titleEn: string;
  descriptionZh: string;
  descriptionEn: string;
  assignmentType?: AssignmentCategory;
  attachmentKey?: string | null;
  questions?: AssignmentQuestion[];
  rubric?: AssignmentRubricItem[];
  dueAt: string;
  effectiveDueAt?: string;
  originalDueAt?: string;
  isExtended?: boolean;
  extensionReason?: string | null;
  waiveLatePenalty?: boolean;
  publishAt?: string | null;
  isScheduled?: boolean;
  timeLimitMinutes?: number | null;
  maxScore: number;
  status: "draft" | "published" | "closed";
  submissionStatus?: SubmissionStatus;
  score?: number | null;
  feedback?: string | null;
  voiceFeedbackKey?: string | null;
  voiceFeedbackMime?: string | null;
  voiceFeedbackDurationSec?: number | null;
  submittedCount?: number;
  totalStudents?: number;
  textbookId?: string | null;
  chapterId?: string | null;
  textbookTitle?: string | null;
  textbookTitleEn?: string | null;
  chapterTitle?: string | null;
  chapterTitleEn?: string | null;
  knowledgePoints?: string[];
  targetStudentIds?: string[];
  targetGroupIds?: string[];
  latePolicy?: AssignmentLatePolicy;
  lateWindowMinutes?: number;
  lateDeductPercent?: number;
  autoRemindBeforeMinutes?: number | null;
  autoRemindedAt?: string | null;
  answerReleasePolicy?: AnswerReleasePolicy;
  answersReleasedAt?: string | null;
  answersReleased?: boolean;
  gradeReleasePolicy?: GradeReleasePolicy;
  gradesReleasedAt?: string | null;
  draftGradedCount?: number;
  releasedGradedCount?: number;
  gradeReleaseStatus?: GradeReleaseStatus;
  gradePendingRelease?: boolean;
  shuffleQuestions?: boolean;
  shuffleOptions?: boolean;
  timeLimitGraceSeconds?: number;
  multiSelectScoring?: MultiSelectScoringMode;
  isLate?: boolean;
  latePenaltyApplied?: number;
  allowComments?: boolean;
}

export interface AttendanceItem {
  id: string;
  classId?: string;
  studentId: string;
  studentName: string;
  studentNameEn: string;
  recordDate: string;
  timetableSlotId?: string;
  periodLabel?: string;
  status: "present" | "late" | "absent" | "excused";
  noteZh: string;
  noteEn: string;
}

export type AnnouncementFormType = "collection" | "poll" | "signoff";
export type AnnouncementFormFieldType = "single_choice" | "multi_choice" | "text";

export interface AnnouncementFormOption {
  id: string;
  labelZh: string;
  labelEn: string;
}

export interface AnnouncementFormField {
  id: string;
  type: AnnouncementFormFieldType;
  labelZh: string;
  labelEn: string;
  required: boolean;
  options?: AnnouncementFormOption[];
}

export interface AnnouncementFormInput {
  formType: AnnouncementFormType;
  titleZh?: string;
  titleEn?: string;
  fields: AnnouncementFormField[];
  requireSignature?: boolean;
  allowEditBeforeDeadline?: boolean;
  deadlineAt?: string | null;
}

export interface AnnouncementFormSubmissionItem {
  id: string;
  formId: string;
  announcementId: string;
  respondentUserId: string;
  respondentRole: string;
  respondentName: string;
  respondentNameEn: string;
  studentUserId?: string | null;
  studentNames?: string[];
  answers: Record<string, string | string[]>;
  signatureText?: string;
  signedAt?: string | null;
  submittedAt: string;
  updatedAt: string;
}

export interface AnnouncementFormItem {
  id: string;
  announcementId: string;
  formType: AnnouncementFormType;
  titleZh: string;
  titleEn: string;
  fields: AnnouncementFormField[];
  requireSignature: boolean;
  allowEditBeforeDeadline: boolean;
  deadlineAt?: string | null;
  isClosed: boolean;
  submissionCount: number;
  mySubmission?: AnnouncementFormSubmissionItem | null;
  createdAt: string;
  updatedAt: string;
}

export interface AnnouncementFormOptionTally {
  optionId: string;
  labelZh: string;
  labelEn: string;
  count: number;
}

export interface AnnouncementFormFieldSummary {
  fieldId: string;
  type: AnnouncementFormFieldType;
  labelZh: string;
  labelEn: string;
  answerCount: number;
  options?: AnnouncementFormOptionTally[];
  textAnswers?: string[];
}

export interface AnnouncementFormUnsubmittedParent {
  parentId: string;
  parentName: string;
  parentNameEn: string;
  studentNames: string[];
}

export interface AnnouncementFormSummaryResponse {
  announcementId: string;
  form: AnnouncementFormItem;
  totalTargetParents: number;
  submittedCount: number;
  unsubmittedCount: number;
  fieldSummaries: AnnouncementFormFieldSummary[];
  submissions: AnnouncementFormSubmissionItem[];
  unsubmittedParents: AnnouncementFormUnsubmittedParent[];
}

export interface AnnouncementItem {
  id: string;
  classId?: string | null;
  audience: "all" | "teachers" | "students" | "parents";
  titleZh: string;
  titleEn: string;
  bodyZh: string;
  bodyEn: string;
  priority: "normal" | "important" | "urgent";
  isPinned?: boolean;
  allowComments?: boolean;
  authorId?: string;
  authorName: string;
  authorNameEn: string;
  publishedAt: string;
  updatedAt?: string | null;
  lastRemindedAt?: string | null;
  attachmentKey?: string | null;
  attachmentName?: string | null;
  attachmentMime?: string | null;
  acknowledgedByMe?: boolean;
  acknowledgedAt?: string | null;
  acknowledgedCount?: number;
  targetParentCount?: number;
  scheduledPublishAt?: string | null;
  isScheduledPending?: boolean;
  form?: AnnouncementFormItem | null;
}

export interface UpdateAnnouncementRequest {
  titleZh?: string;
  titleEn?: string;
  bodyZh?: string;
  bodyEn?: string;
  priority?: "normal" | "important" | "urgent";
  audience?: "all" | "teachers" | "students" | "parents";
  allowComments?: boolean;
  attachmentKey?: string | null;
  attachmentName?: string | null;
  attachmentMime?: string | null;
  scheduledPublishAt?: string | null;
  form?: AnnouncementFormInput | null;
}

export type ClassCommentTargetType = "assignment" | "submission" | "announcement" | "class_qa";
export type ClassCommentVisibility = "public" | "private";

export interface ClassCommentItem {
  id: string;
  schoolId: string;
  classId?: string | null;
  targetType: ClassCommentTargetType;
  targetId: string;
  visibility: ClassCommentVisibility;
  parentCommentId?: string | null;
  authorUserId: string;
  authorRole: "teacher" | "student" | "parent" | "admin";
  authorName: string;
  authorNameEn: string;
  body: string;
  isPinned: boolean;
  isResolved: boolean;
  resolvedAt?: string | null;
  resolvedBy?: string | null;
  createdAt: string;
  updatedAt: string;
  canDelete: boolean;
  canManage: boolean;
}

export interface ClassCommentListResponse {
  targetType: ClassCommentTargetType;
  targetId: string;
  visibility: ClassCommentVisibility;
  allowComments: boolean;
  canPost: boolean;
  canManage: boolean;
  comments: ClassCommentItem[];
}

export interface CreateClassCommentRequest {
  body: string;
  parentCommentId?: string | null;
}

export interface UpdateClassCommentRequest {
  isPinned?: boolean;
  isResolved?: boolean;
}

export interface RemindAnnouncementUnreadResponse {
  announcementId: string;
  remindedCount: number;
  remindedParentIds: string[];
  lastRemindedAt: string;
}

export interface AnnouncementReceiptItem {
  parentId: string;
  parentName: string;
  parentNameEn: string;
  studentNames: string[];
  studentNamesEn?: string[];
  acknowledged: boolean;
  acknowledgedAt: string | null;
  source?: "in_app" | "wechat_share" | string;
}

export interface PublicAnnouncementReceiptItem {
  id: string;
  shareLinkId?: string;
  studentName: string;
  signerNote?: string;
  source: "wechat_share" | string;
  confirmedAt: string;
}

export interface AnnouncementReceiptsResponse {
  announcementId: string;
  acknowledgedCount: number;
  targetParentCount: number;
  totalParents?: number;
  unacknowledgedCount?: number;
  publicReceiptCount?: number;
  totalAcknowledgedCount?: number;
  acknowledged: AnnouncementReceiptItem[];
  unacknowledged: AnnouncementReceiptItem[];
  publicReceipts?: PublicAnnouncementReceiptItem[];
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
  category:
    | "homework"
    | "lesson-materials"
    | "textbook-docs"
    | "avatars"
    | "announcements"
    | "mistake-photos"
    | "leave-attachments"
    | "messages";
  filename: string;
  size: number;
  contentType: string;
  uploadedAt: string;
}

// -------------------- Phase 2: Teacher Workbench Types --------------------

export interface AIRequestProviderConfig {
  provider?: AIProviderId;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  locale?: Locale;
}

export interface LessonPlanFlowStep {
  phase: string;
  durationMinutes: number;
  activity: string;
}

export interface LessonPlanExercise {
  level: "foundation" | "standard" | "challenge";
  prompt: string;
  hint?: string;
  type?: AssignmentQuestion["type"];
  options?: string[];
  answerKey?: string;
  allowMultiple?: boolean;
}

export interface LessonPlanLayerContent {
  objectives: string[];
  teachingFlowNotes: string;
}

export interface LessonPlanLayeredData {
  basic?: LessonPlanLayerContent | null;
  standard?: LessonPlanLayerContent | null;
  challenge?: LessonPlanLayerContent | null;
}

export type LessonPlanVisibility = "private" | "class" | "school";

export type LessonPlanPacingStatus = "planned" | "ready" | "taught";

export type LessonPlanScope = "mine" | "class" | "school" | "all";

export interface LessonPlanItem {
  id: string;
  classId: string | null;
  teacherUserId: string;
  teacherName?: string;
  teacherNameEn?: string;
  stage: K12Stage;
  gradeLevel: number;
  subject: string;
  topic: string;
  durationMinutes: number;
  objectives: string[];
  keyPoints: string[];
  difficultPoints: string[];
  teachingFlow: LessonPlanFlowStep[];
  differentiatedExercises: LessonPlanExercise[];
  layeredPlan?: LessonPlanLayeredData | null;
  attachmentKeys: string[];
  notes: string;
  aiProvider?: string | null;
  aiModel?: string | null;
  textbookId?: string | null;
  chapterId?: string | null;
  textbookTitle?: string | null;
  textbookTitleEn?: string | null;
  chapterTitle?: string | null;
  chapterTitleEn?: string | null;
  visibility?: LessonPlanVisibility;
  sourcePlanId?: string | null;
  scheduledDate?: string | null;
  pacingWeek?: number | null;
  pacingStatus?: LessonPlanPacingStatus;
  createdAt: string;
  updatedAt: string;
}

export interface GenerateLessonPlanRequest extends AIRequestProviderConfig {
  classId?: string;
  stage: K12Stage;
  gradeLevel: number;
  subject: string;
  topic: string;
  durationMinutes?: number;
  additionalContext?: string;
  textbookId?: string | null;
  chapterId?: string | null;
  attachmentKeys?: string[];
}

export interface LessonPlanClassContextSummary {
  totalStudents: number;
  totalUnmasteredMistakes: number;
  affectedStudents: number;
  weakPointNames: string[];
  frequentMistakeCount: number;
  injectedRuneCount: number;
}

export interface GenerateLessonPlanResponse {
  draft: Omit<LessonPlanItem, "id" | "teacherUserId" | "createdAt" | "updatedAt">;
  provider: AIProviderId;
  model: string;
  usedFallback: boolean;
  degraded?: boolean;
  degradeReason?: string;
  classContextSummary?: LessonPlanClassContextSummary | null;
}

export interface CreateLessonPlanRequest {
  classId?: string | null;
  stage: K12Stage;
  gradeLevel: number;
  subject: string;
  topic: string;
  durationMinutes?: number;
  objectives: string[];
  keyPoints: string[];
  difficultPoints: string[];
  teachingFlow: LessonPlanFlowStep[];
  differentiatedExercises: LessonPlanExercise[];
  layeredPlan?: LessonPlanLayeredData | null;
  attachmentKeys?: string[];
  notes?: string;
  aiProvider?: string | null;
  aiModel?: string | null;
  textbookId?: string | null;
  chapterId?: string | null;
  visibility?: LessonPlanVisibility;
  scheduledDate?: string | null;
  pacingWeek?: number | null;
  pacingStatus?: LessonPlanPacingStatus;
}

export type UpdateLessonPlanRequest = Partial<CreateLessonPlanRequest>;

export interface CloneLessonPlanRequest {
  classId?: string | null;
  topic?: string;
  scheduledDate?: string | null;
  pacingWeek?: number | null;
}

export interface LessonPlanPacingPlanSummary {
  id: string;
  topic: string;
  teacherUserId: string;
  teacherName: string;
  visibility: LessonPlanVisibility;
  scheduledDate?: string | null;
  pacingWeek?: number | null;
  pacingStatus: LessonPlanPacingStatus;
  updatedAt: string;
}

export interface LessonPlanPacingChapterItem {
  chapterId: string;
  parentId: string | null;
  nodeType: "unit" | "section";
  sortOrder: number;
  code: string;
  titleZh: string;
  titleEn: string;
  lessonPlanCount: number;
  assignmentCount: number;
  primaryPlanId?: string | null;
  scheduledDate?: string | null;
  pacingWeek?: number | null;
  pacingStatus: LessonPlanPacingStatus;
  lessonPlans: LessonPlanPacingPlanSummary[];
}

export interface LessonPlanPacingSummary {
  totalChapters: number;
  plannedCount: number;
  readyCount: number;
  taughtCount: number;
  totalLessonPlans: number;
  totalAssignments: number;
}

export interface LessonPlanPacingResponse {
  textbookId: string;
  classId: string;
  summary: LessonPlanPacingSummary;
  chapters: LessonPlanPacingChapterItem[];
}

export type StudyGroupTier = "foundation" | "standard" | "challenge" | "custom";

export type AssignmentLatePolicy = "allow" | "block" | "window" | "deduct";

export type AnswerReleasePolicy = "immediate" | "after_due" | "manual";

export type MultiSelectScoringMode = "all_or_nothing" | "half_for_partial" | "proportional";

export interface CloudSubmissionDraft {
  answerText: string;
  quizAnswers: Record<string, string>;
  attachmentKey: string | null;
  attachmentKeys?: string[];
  flaggedQuestionIds: string[];
  savedAt: string;
}

export interface ClassStudyGroup {
  id: string;
  schoolId: string;
  classId: string;
  name: string;
  tier: StudyGroupTier;
  description: string;
  studentIds: string[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface StudyGroupUpsertRequest {
  name: string;
  tier: StudyGroupTier;
  description?: string;
  studentIds: string[];
}

export interface CreateAssignmentRequest {
  courseId?: string;
  titleZh?: string;
  titleEn?: string;
  descriptionZh?: string;
  descriptionEn?: string;
  assignmentType?: AssignmentCategory;
  dueAt: string;
  publishAt?: string | null;
  timeLimitMinutes?: number | null;
  targetClassIds?: string[];
  targetStudentIds?: string[];
  targetGroupIds?: string[];
  latePolicy?: AssignmentLatePolicy;
  lateWindowMinutes?: number;
  lateDeductPercent?: number;
  autoRemindBeforeMinutes?: number | null;
  answerReleasePolicy?: AnswerReleasePolicy;
  gradeReleasePolicy?: GradeReleasePolicy;
  shuffleQuestions?: boolean;
  shuffleOptions?: boolean;
  timeLimitGraceSeconds?: number;
  multiSelectScoring?: MultiSelectScoringMode;
  maxScore?: number;
  status?: "draft" | "published" | "closed";
  allowComments?: boolean;
  attachmentKey?: string | null;
  questions?: AssignmentQuestion[];
  rubric?: AssignmentRubricItem[];
  textbookId?: string | null;
  chapterId?: string | null;
  knowledgePoints?: string[];
}

export type UpdateAssignmentRequest = Partial<CreateAssignmentRequest>;

export interface CloneAssignmentRequest {
  targetClassIds: string[];
  dueAt?: string;
  publishAt?: string | null;
  status?: "draft" | "published" | "closed";
}

export interface RemindMissingSubmissionsResponse {
  assignmentId: string;
  remindedStudents: number;
  remindedParents?: number;
  notifiedParents: number;
  skippedWithoutParent: number;
  alreadyRemindedCount: number;
  remindedCount?: number;
  remindedStudentIds?: string[];
}

export interface GenerateAssignmentAIRequest extends AIRequestProviderConfig {
  subject: string;
  topic: string;
  gradeLevel: number;
  stage?: K12Stage;
  assignmentType?: AssignmentCategory;
  questionCount?: number;
  maxScore?: number;
  textbookId?: string | null;
  chapterId?: string | null;
  knowledgePoints?: string[];
  attachmentKeys?: string[];
}

export interface GenerateAssignmentAIResponse {
  titleZh: string;
  titleEn: string;
  descriptionZh: string;
  descriptionEn: string;
  questions: AssignmentQuestion[];
  rubric: AssignmentRubricItem[];
  provider: AIProviderId;
  model: string;
  usedFallback: boolean;
  degraded?: boolean;
  degradeReason?: string;
}

export interface ParseExamResponse extends GenerateAssignmentAIResponse {
  maxScore: number;
  sourceType: "pdf" | "docx" | "text" | "image" | string;
  pageCount: number;
  scannedPages: number[];
  warnings?: string[];
}

export interface AIRubricScoreSuggestion {
  criterion: string;
  score: number;
  maxPoints: number;
  comment?: string;
}

export interface AIGradeSuggestion {
  suggestedScore: number;
  maxScore: number;
  strengths: string[];
  weaknesses: string[];
  knowledgeGaps: string[];
  feedback: string;
  rubricScores?: AIRubricScoreSuggestion[];
  suggestedWrongQuestionIds?: string[];
  analyzedImageCount?: number;
  provider: AIProviderId;
  model: string;
  usedFallback: boolean;
  degraded?: boolean;
  degradeReason?: string;
  emptySubmissionGuard?: boolean;
}

export interface QuestionScoreItem {
  questionId: string;
  score: number;
  maxPoints: number;
  autoGraded?: boolean;
  isCorrect?: boolean | null;
  comment?: string;
}

export interface AutoObjectiveQuestionResult {
  questionId: string;
  studentAnswer: string;
  correctAnswer: string;
  isCorrect: boolean;
  earnedPoints: number;
  maxPoints: number;
}

export interface AutoObjectiveSummary {
  earned: number;
  possible: number;
  correctCount: number;
  totalObjective: number;
  totalQuestions: number;
  allObjective: boolean;
  items: AutoObjectiveQuestionResult[];
}

export interface SubmissionItem {
  id: string;
  assignmentId: string;
  studentUserId: string;
  studentName: string;
  studentNameEn: string;
  studentEmail?: string;
  content: string;
  quizAnswers?: QuizAnswerItem[];
  rubricScores?: RubricScoreItem[];
  questionScores?: QuestionScoreItem[];
  autoObjectiveScore?: number | null;
  autoObjectiveSummary?: AutoObjectiveSummary | null;
  attachmentKey?: string | null;
  attachmentKeys?: string[];
  annotatedAttachmentKey?: string | null;
  annotationsJson?: string | null;
  score: number | null;
  feedback: string | null;
  voiceFeedbackKey?: string | null;
  voiceFeedbackMime?: string | null;
  voiceFeedbackDurationSec?: number | null;
  status: SubmissionStatus;
  isLate?: boolean;
  latePenaltyApplied?: number;
  timedOut?: boolean;
  timeLimitExceededSeconds?: number;
  timeoutReason?: string | null;
  submittedAt: string | null;
  gradedAt: string | null;
  returnedAt?: string | null;
  returnReason?: string | null;
  revisionCount?: number;
  gradeReleaseStatus?: GradeReleaseStatus;
  gradeReleasedAt?: string | null;
  versionCount?: number;
  aiSuggestedScore?: number | null;
  aiFeedback?: AIGradeSuggestion | null;
  submissionSource?: "online" | "paper_scan" | "teacher_proxy";
  paperScanBatchId?: string | null;
}

export interface SubmissionVersionItem {
  id: string;
  submissionId: string;
  assignmentId: string;
  studentUserId: string;
  versionNumber: number;
  triggerEvent:
    | "current"
    | "submit"
    | "resubmit"
    | "return"
    | "regrade_snapshot"
    | "manual_snapshot"
    | string;
  submissionStatus?: string;
  content: string;
  attachmentKey?: string | null;
  attachmentKeys?: string[];
  answers?: QuizAnswerItem[];
  score: number | null;
  feedback: string | null;
  rubricScores?: RubricScoreItem[];
  questionScores?: QuestionScoreItem[];
  gradeReleaseStatus: GradeReleaseStatus;
  returnReason?: string | null;
  revisionCount?: number;
  submittedAt: string | null;
  gradedAt: string | null;
  returnedAt?: string | null;
  createdBy?: string | null;
  createdAt: string;
  isCurrent?: boolean;
}

export interface ReleaseAssignmentGradesResponse {
  assignmentId: string;
  releasedCount: number;
  alreadyReleasedCount: number;
  totalGradedCount: number;
  releasedSubmissionIds?: string[];
  notifiedStudents?: number;
  notifiedParents?: number;
  gradesReleasedAt: string | null;
  idempotentNoop?: boolean;
}

export interface ClassStudentLinkedParent {
  parentId: string;
  displayName: string;
  displayNameEn: string;
  relationship: string;
  phone?: string;
}

export interface ClassStudentSummary {
  studentId: string;
  displayName: string;
  displayNameEn: string;
  email: string;
  studentNo?: string;
  status?: string;
  parentPhone?: string;
  enrolledAt?: string;
  parentBound?: boolean;
  linkedParents?: ClassStudentLinkedParent[];
}

export interface GradebookAssignmentSummary {
  id: string;
  titleZh: string;
  titleEn: string;
  assignmentType: AssignmentCategory;
  maxScore: number;
  dueAt: string;
  status: "draft" | "published" | "closed";
  gradeReleasePolicy?: GradeReleasePolicy;
  draftGradedCount?: number;
  textbookId?: string | null;
  chapterId?: string | null;
  averageScore: number | null;
  gradedCount: number;
  submittedCount: number;
  returnedCount?: number;
  excusedCount?: number;
  extendedCount?: number;
  targetStudentCount?: number;
  completionRate: number;
}

export interface AssignmentExtensionItem {
  id: string;
  assignmentId: string;
  studentId: string;
  studentNo?: string;
  displayName: string;
  displayNameEn: string;
  extendedDueAt: string;
  waiveLatePenalty: boolean;
  reason: string;
  grantedBy: string;
  grantedByName?: string;
  submissionStatus: SubmissionStatus;
  isLate: boolean;
  latePenaltyApplied: number;
  submittedAt?: string | null;
  score: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface AssignmentExtensionsResponse {
  assignmentId: string;
  classId: string;
  titleZh: string;
  titleEn: string;
  dueAt: string;
  publishAt?: string | null;
  latePolicy?: AssignmentLatePolicy;
  lateWindowMinutes?: number;
  lateDeductPercent?: number;
  extensions: AssignmentExtensionItem[];
}

export interface UpsertAssignmentExtensionsPayload {
  studentIds: string[];
  extendedDueAt: string;
  waiveLatePenalty?: boolean;
  reason?: string;
  recalculateSubmitted?: boolean;
  allowEarlierThanDueAt?: boolean;
}

export interface UpsertAssignmentExtensionsResponse extends AssignmentExtensionsResponse {
  updatedCount: number;
  recalculatedCount: number;
  recalculatedStudentIds: string[];
  restoredPenaltyTotal: number;
}

export interface RevokeAssignmentExtensionsResponse extends AssignmentExtensionsResponse {
  revokedCount: number;
  preservedGradedCount: number;
}

export interface GradebookStudentRow {
  studentId: string;
  studentNo?: string;
  displayName: string;
  displayNameEn: string;
  email?: string;
  scores: Record<
    string,
    {
      submissionId?: string;
      score: number | null;
      status: SubmissionStatus | "not_assigned";
      feedback?: string | null;
      gradeNote?: string | null;
      isOfflineEntry?: boolean;
      hasRubricScores?: boolean;
      gradeReleaseStatus?: GradeReleaseStatus;
      isDraftGrade?: boolean;
      isLate?: boolean;
      latePenaltyApplied?: number;
      submittedAt?: string | null;
      returnedAt?: string | null;
      revisionCount?: number;
      isExtended?: boolean;
      effectiveDueAt?: string | null;
      originalDueAt?: string | null;
      extensionReason?: string | null;
      waiveLatePenalty?: boolean;
      isOverdue?: boolean;
    }
  >;
  averageScore: number | null;
  equalAverageScore?: number | null;
  weightedAverageScore?: number | null;
  categoryAverages?: Record<string, number>;
  effectiveWeights?: Record<string, number>;
  completionRate: number;
  gradedCount: number;
  submittedCount?: number;
  returnedCount?: number;
  excusedCount?: number;
  totalAssignments: number;
  masteryLevel: "excellent" | "proficient" | "developing" | "needs-support" | "no-data";
  zScore?: number | null;
  isOutlier?: boolean;
}

export interface ScoreDistributionStats {
  count: number;
  mean: number;
  median: number;
  stdDev: number;
  q1: number;
  q3: number;
  iqr: number;
  min: number;
  max: number;
}

export interface ScoreTrendStats {
  slope: number;
  intercept: number;
  direction: "improving" | "stable" | "declining";
}

export interface GradebookWeakPoint {
  assignmentId: string;
  titleZh: string;
  titleEn: string;
  averagePercent: number;
  belowThresholdCount: number;
  knowledgeGaps: string[];
  textbookId?: string | null;
  chapterId?: string | null;
}

export type GradebookWeightMissingPolicy = "normalize" | "zero";

export interface GradebookWeightConfig {
  classId?: string;
  configured?: boolean;
  weights: Record<AssignmentCategory, number>;
  missingCategoryPolicy: GradebookWeightMissingPolicy;
  dropLowestRules?: Partial<Record<AssignmentCategory, number>>;
  updatedAt?: string;
}

export type GradebookBatchColumnMode =
  | "fill_default"
  | "zero_missing_overdue"
  | "excuse_missing";

export interface BatchGradeAssignmentColumnPayload {
  mode: GradebookBatchColumnMode;
  score?: number | null;
  gradeNote?: string | null;
  overwriteGraded?: boolean;
  overwriteExcused?: boolean;
  notify?: boolean;
}

export interface BatchGradeAssignmentColumnResponse {
  assignmentId: string;
  classId: string;
  mode: GradebookBatchColumnMode;
  updatedCount: number;
  skippedExcusedCount: number;
  skippedGradedCount: number;
  skippedSubmittedCount: number;
  gradeReleasePolicy?: GradeReleasePolicy;
  gradeReleaseStatus?: GradeReleaseStatus;
}

export interface UpsertGradebookCellPayload {
  score?: number | null;
  status?: "graded" | "excused" | "pending";
  excused?: boolean;
  clearExcused?: boolean;
  feedback?: string;
  gradeNote?: string;
  notify?: boolean;
}

export interface UpsertGradebookCellResponse {
  cell: {
    submissionId: string;
    assignmentId: string;
    studentId: string;
    status: SubmissionStatus;
    score: number | null;
    feedback?: string | null;
    gradeNote?: string | null;
    isOfflineEntry?: boolean;
    gradeReleaseStatus?: GradeReleaseStatus;
    isDraftGrade?: boolean;
  };
}

export interface GradebookCsvImportPayload {
  csvContent: string;
  overwriteGraded?: boolean;
  overwriteExcused?: boolean;
  notify?: boolean;
}

export interface GradebookCsvImportPreview {
  totalRows: number;
  matchedStudents: number;
  unmatchedStudents: Array<{
    rowNumber: number;
    identifier: string;
    reason: string;
  }>;
  matchedColumns: Array<{
    columnIndex: number;
    header: string;
    assignmentId: string;
    titleZh: string;
    titleEn: string;
    maxScore: number;
  }>;
  unmatchedColumns: string[];
  validCellCount: number;
  excusedCellCount: number;
  outOfRangeWarnings: Array<{
    rowNumber: number;
    studentId: string;
    studentName: string;
    assignmentId: string;
    assignmentTitle: string;
    rawValue: string;
    maxScore: number;
    reason: string;
  }>;
  previewItems: Array<{
    rowNumber: number;
    studentId: string;
    studentName: string;
    assignmentId: string;
    assignmentTitle: string;
    status: "graded" | "excused";
    score: number | null;
  }>;
}

export interface GradebookCsvImportCommitResponse {
  classId: string;
  appliedCount: number;
  gradedCount: number;
  excusedCount: number;
  skippedCount: number;
  outOfRangeSkippedCount: number;
  unmatchedStudentCount: number;
}

export interface GradebookResponse {
  classId: string;
  className: string;
  classNameEn: string;
  totalStudents: number;
  totalAssignments: number;
  classAveragePercent: number | null;
  overallCompletionRate: number;
  assignments: GradebookAssignmentSummary[];
  students: GradebookStudentRow[];
  weakPoints: GradebookWeakPoint[];
  statistics?: ScoreDistributionStats | null;
  scoreClusters?: number[][];
  weightConfig?: GradebookWeightConfig;
}

export type TermReportCardStatus = "draft" | "published" | "recalled";
export type TermReportCardTermType = "midterm" | "final" | "monthly" | "custom";

export interface TermReportCardAttendanceSnapshot {
  present: number;
  late: number;
  absent: number;
  excused: number;
  total: number;
  rate: number;
}

export interface TermReportCardBehaviorSnapshot {
  positiveCount: number;
  needsSupportCount: number;
  totalPoints: number;
}

export interface TermReportCardScoreEntry {
  assignmentId: string;
  titleZh: string;
  titleEn: string;
  assignmentType: AssignmentCategory | string;
  maxScore: number;
  score: number | null;
  percent: number | null;
  status: string;
  isLate?: boolean;
  latePenaltyApplied?: number;
}

export interface TermReportCardSnapshot {
  studentName: string;
  studentNameEn: string;
  className: string;
  classNameEn: string;
  subject: string;
  schoolName: string;
  weightedAverageScore: number | null;
  equalAverageScore: number | null;
  averagePercent: number | null;
  masteryLevel: string;
  categoryAverages: Record<string, number>;
  effectiveWeights?: Record<string, number>;
  completionRate: number;
  totalAssignments: number;
  submittedCount: number;
  gradedCount: number;
  excusedCount: number;
  returnedCount: number;
  attendanceSummary: TermReportCardAttendanceSnapshot;
  behaviorSummary: TermReportCardBehaviorSnapshot;
  weakKnowledgePoints: string[];
  recentScores: TermReportCardScoreEntry[];
  generatedAt: string;
}

export interface TermReportCardRecord {
  id: string;
  schoolId: string;
  classId: string;
  className: string;
  classNameEn: string;
  subject: string;
  schoolName: string;
  studentId: string;
  studentName: string;
  studentNameEn: string;
  termName: string;
  termType: TermReportCardTermType;
  periodStart?: string | null;
  periodEnd?: string | null;
  status: TermReportCardStatus;
  snapshot: TermReportCardSnapshot;
  teacherCommentZh: string;
  teacherCommentEn: string;
  strengthsZh: string;
  growthSuggestionsZh: string;
  createdByUserId: string;
  updatedByUserId?: string | null;
  publishedByUserId?: string | null;
  publishedByName?: string | null;
  publishedAt?: string | null;
  recalledAt?: string | null;
  parentAcknowledgedAt?: string | null;
  parentAcknowledgedByUserId?: string | null;
  parentAcknowledgedByName?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TermReportCardProgressSummary {
  total: number;
  draft: number;
  published: number;
  recalled: number;
  acknowledged: number;
}

export interface ClassTermReportCardsResponse {
  classId: string;
  termName: string;
  reportCards: TermReportCardRecord[];
  summary: TermReportCardProgressSummary;
  updatedCount?: number;
  skippedPublished?: number;
}

export interface GenerateTermReportCardsPayload {
  termName: string;
  termType?: TermReportCardTermType;
  periodStart?: string | null;
  periodEnd?: string | null;
  studentId?: string;
}

export interface UpdateTermReportCardCommentPayload {
  teacherCommentZh: string;
  teacherCommentEn: string;
  strengthsZh: string;
  growthSuggestionsZh: string;
}

export interface DraftTermReportCardCommentResponse {
  draft: {
    teacherCommentZh: string;
    teacherCommentEn: string;
    strengthsZh: string;
    growthSuggestionsZh: string;
    source: "ai" | "template";
  };
}

export interface PublishTermReportCardsPayload {
  cardIds?: string[];
  termName?: string;
}

export interface PublishTermReportCardsResponse {
  publishedCount: number;
  publishedCards: TermReportCardRecord[];
  reportCards: TermReportCardRecord[];
  summary: TermReportCardProgressSummary;
}

export type DayOfWeek = "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat" | "Sun";

export interface TimetableSlot {
  id: string;
  classId: string;
  className?: string;
  classNameEn?: string;
  teacherUserId: string;
  teacherName?: string;
  teacherNameEn?: string;
  dayOfWeek: DayOfWeek;
  periodLabel: string;
  startTime: string;
  endTime: string;
  subject: string;
  room: string;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTimetableSlotRequest {
  classId?: string;
  teacherUserId?: string;
  dayOfWeek: DayOfWeek;
  periodLabel?: string;
  startTime: string;
  endTime: string;
  subject: string;
  room?: string;
  note?: string;
}

export type UpdateTimetableSlotRequest = Partial<CreateTimetableSlotRequest>;

export interface CopyTimetableDayRequest {
  sourceDay: DayOfWeek;
  targetDays: DayOfWeek[];
  replaceTarget?: boolean;
}

export interface CopyTimetableDayResponse {
  sourceDay: DayOfWeek;
  targetDays: DayOfWeek[];
  copiedCount: number;
  slots: TimetableSlot[];
}

export interface SwapTimetableSlotsRequest {
  slotAId: string;
  slotBId: string;
}

export interface SwapTimetableSlotsResponse {
  swapped: boolean;
  slotA: TimetableSlot;
  slotB: TimetableSlot;
}

export type TimetableConflictType = "class" | "teacher" | "room" | "blocked" | "double_period";

export interface TimetableConflict {
  type: TimetableConflictType;
  dayOfWeek: DayOfWeek;
  startTime: string;
  endTime: string;
  entityId: string;
  entityLabel: string;
  conflictingSlotId?: string;
  conflictingSubject?: string;
  conflictingClassId?: string;
  message: string;
}

export interface TimetableBulkSaveRequest {
  slots: Array<{
    id?: string;
    classId: string;
    teacherUserId?: string;
    dayOfWeek: DayOfWeek;
    periodLabel?: string;
    startTime: string;
    endTime: string;
    subject: string;
    room?: string;
    note?: string;
  }>;
  replaceClassIds?: string[];
}

export interface TimetableBulkSaveResponse {
  savedCount: number;
  slots: TimetableSlot[];
}

export interface BulkAttendanceEntry {
  studentUserId: string;
  status: "present" | "late" | "absent" | "excused";
  noteZh?: string;
  noteEn?: string;
}

export interface BulkAttendanceRequest {
  recordDate: string;
  timetableSlotId?: string;
  periodLabel?: string;
  records: BulkAttendanceEntry[];
  notifyGuardiansOnAnomaly?: boolean;
}

export interface SchoolTeacherOption {
  id: string;
  displayName: string;
  displayNameEn: string;
  email: string;
  role: string;
}

export type TimetableOverrideType = "substitute" | "reschedule" | "cancelled";

export interface TimetableDateOverride {
  id: string;
  schoolId: string;
  classId: string;
  className?: string;
  classNameEn?: string;
  baseSlotId?: string | null;
  overrideDate: string;
  overrideType: TimetableOverrideType;
  teacherUserId: string;
  teacherName?: string;
  teacherNameEn?: string;
  periodLabel: string;
  startTime: string;
  endTime: string;
  subject: string;
  room: string;
  reason: string;
  lessonPlanId?: string | null;
  handoverNote?: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTimetableOverrideRequest {
  baseSlotId?: string;
  overrideDate: string;
  overrideType: TimetableOverrideType;
  teacherUserId?: string;
  periodLabel?: string;
  startTime?: string;
  endTime?: string;
  subject?: string;
  room?: string;
  reason?: string;
  lessonPlanId?: string;
  handoverNote?: string;
}

export type TeacherRecommendationGroup =
  | "recommended_same_subject"
  | "available_other"
  | "conflicted";

export interface AvailableTeacherConflict {
  source: "base_slot" | "override" | string;
  classId: string;
  className: string;
  subject: string;
  startTime: string;
  endTime: string;
  room?: string;
}

export interface AvailableTeacherItem {
  id: string;
  displayName: string;
  displayNameEn: string;
  email: string;
  role: string;
  subjects: string[];
  sameSubject: boolean;
  available: boolean;
  recommendationGroup: TeacherRecommendationGroup;
  dailySlotCount: number;
  conflicts: AvailableTeacherConflict[];
}

export interface AvailableTeachersResponse {
  date: string;
  dayOfWeek: DayOfWeek;
  startTime: string;
  endTime: string;
  subject: string;
  teachers: AvailableTeacherItem[];
}

export interface HandoverLessonPlanSummary {
  id: string;
  topic: string;
  subject: string;
  durationMinutes: number;
  objectives: string[];
  keyPoints: string[];
  difficultPoints: string[];
  teachingFlow: Array<Record<string, unknown>>;
  notes: string;
  attachmentKeys: string[];
  isFallback: boolean;
  updatedAt: string;
}

export interface HandoverStudentItem {
  studentId: string;
  displayName: string;
  displayNameEn: string;
  studentNo?: string;
  leaveStatus: "none" | "approved" | "pending" | string;
  leaveType?: string;
  leaveDurationSlot?: string;
  leaveReason?: string;
}

export interface HandoverRosterSummary {
  totalStudents: number;
  onLeaveCount: number;
  students: HandoverStudentItem[];
}

export interface HandoverAssignmentItem {
  id: string;
  titleZh: string;
  titleEn: string;
  dueAt: string;
  status: string;
  submittedCount: number;
  unsubmittedCount: number;
  totalStudents: number;
}

export interface HandoverMistakesSummary {
  windowDays: number;
  totalUnmasteredMistakes: number;
  affectedStudents: number;
  weakNodes: Array<{
    nodeId: string;
    nameZh: string;
    nameEn: string;
    subjectCode: string;
    avgPKnow: number;
    studentCount: number;
    weakStudentCount: number;
    masteryBand: string;
  }>;
  knowledgeGroups: Array<{
    knowledgePoint: string;
    subject: string;
    mistakeCount: number;
    studentCount: number;
    studentRatio: number;
    topErrorReasons: string[];
    sampleQuestion: string;
  }>;
  frequentMistakes: Array<{
    id: string;
    knowledgePoint: string;
    subject: string;
    questionText: string;
    correctAnswer?: string;
    errorReasons: string[];
    mistakeCount: number;
    studentCount: number;
    studentRatio: number;
    difficulty: string;
    latestAt: string;
  }>;
}

export interface TimetableHandoverPackResponse {
  override: TimetableDateOverride;
  lessonPlan: HandoverLessonPlanSummary | null;
  roster: HandoverRosterSummary;
  recentAssignments: HandoverAssignmentItem[];
  mistakesSummary: HandoverMistakesSummary;
  canAccessClassroomToday: boolean;
  generatedAt: string;
}

export type BehaviorCategory = "positive" | "needs_work";

export interface BehaviorRule {
  id: string;
  schoolId: string;
  classId?: string | null;
  labelZh: string;
  labelEn: string;
  category: BehaviorCategory;
  defaultDelta: number;
  icon: string;
  isActive: boolean;
  createdBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BehaviorLog {
  id: string;
  schoolId: string;
  classId: string;
  className?: string;
  classNameEn?: string;
  studentUserId: string;
  studentName: string;
  studentNameEn: string;
  teacherUserId: string;
  teacherName: string;
  teacherNameEn: string;
  timetableSlotId: string;
  ruleId?: string | null;
  labelZh: string;
  labelEn: string;
  category: BehaviorCategory;
  delta: number;
  comment: string;
  createdAt: string;
}

export interface StudentBehaviorTotal {
  studentUserId: string;
  studentName: string;
  studentNameEn: string;
  totalPoints: number;
  positiveCount: number;
  needsWorkCount: number;
}

export interface ClassHomeSchoolLoopbackSummary {
  enrolledStudentCount: number;
  weeklyReportStudentCount: number;
  checklistActiveStudentCount: number;
  weeklyChecklistParticipationRate: number;
  weeklyChecklistAvgCompletionRate: number;
  recentPositivePraiseCount: number;
  encouragedPraiseCount: number;
  praiseEncouragementResponseRate: number;
  totalEncouragementCount: number;
  topResonantLabels: string[];
}

export interface ClassBehaviorSummaryResponse {
  classId: string;
  rules: BehaviorRule[];
  students: StudentBehaviorTotal[];
  recentLogs: BehaviorLog[];
  homeSchoolLoopback?: ClassHomeSchoolLoopbackSummary;
}

export interface AwardBehaviorRequest {
  studentUserIds: string[];
  ruleId?: string;
  labelZh?: string;
  labelEn?: string;
  category?: BehaviorCategory;
  delta?: number;
  comment?: string;
  timetableSlotId?: string;
  notifyParents?: boolean;
}

export interface CreateBehaviorRuleRequest {
  labelZh: string;
  labelEn?: string;
  category: BehaviorCategory;
  defaultDelta: number;
  icon?: string;
  scope?: "class" | "school";
}

export type EncouragementTargetType = "behavior_log" | "assignment";
export type EncouragementReactionType = "flower" | "heart" | "clap";

export interface ParentEncouragementItem {
  id: string;
  schoolId: string;
  studentUserId: string;
  parentUserId: string;
  parentName: string;
  parentNameEn: string;
  targetType: EncouragementTargetType;
  targetId: string;
  reactionType: EncouragementReactionType;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface ParentEncouragementSummary {
  totalCount: number;
  flowerCount: number;
  heartCount: number;
  clapCount: number;
  myReactions?: Partial<Record<EncouragementReactionType, string>>;
  myNote?: string;
  recentNotes: ParentEncouragementItem[];
}

export interface ClassroomHighlightItem {
  id: string;
  classId: string;
  className: string;
  classNameEn: string;
  subject?: string;
  teacherName: string;
  teacherNameEn: string;
  labelZh: string;
  labelEn: string;
  delta: number;
  comment: string;
  createdAt: string;
  encouragement: ParentEncouragementSummary;
}

export interface ClassroomHighlightsSummary {
  weeklyPraiseCount: number;
  todayPraiseCount: number;
  totalFlowerCount: number;
  items: ClassroomHighlightItem[];
}

export interface CreateParentEncouragementRequest {
  targetType: EncouragementTargetType;
  targetId: string;
  reactionType: EncouragementReactionType;
  note?: string;
}

export interface ParentEncouragementMutationResponse {
  encouragement?: ParentEncouragementItem;
  deleted?: boolean;
  summary: ParentEncouragementSummary;
}

export interface StudentEncouragementsResponse {
  studentId: string;
  weeklyPraiseCount: number;
  totalPraiseCount: number;
  totalFlowerCount: number;
  totalEncouragementCount: number;
  highlights: ClassroomHighlightItem[];
  recentEncouragements: ParentEncouragementItem[];
}

export interface ClassAttendanceResponse {
  classId: string;
  date?: string;
  students: ClassStudentSummary[];
  records: AttendanceItem[];
  notifiedParentsCount?: number;
}

export interface WorkspaceDashboardResponse {
  role: WorkspaceRole;
  dataSource: "postgres" | "seed-fallback";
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
    classId?: string;
    className?: string;
    classNameEn?: string;
  };
  defaultClassId?: string;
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
  parentLinkCodes?: ParentLinkCodeInfo[];
  linkedChildren?: LinkedChildSummary[];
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

// -------------------- Phase 3: Student Super Learning Hub Types --------------------

export interface QuizAnswerItem {
  questionId: string;
  answer: string;
}

export interface QuestionGradeSummary {
  questionId: string;
  isObjective: boolean;
  isCorrect?: boolean;
  earnedPoints?: number;
  maxPoints: number;
  studentAnswer: string;
  answerKey?: string;
  comment?: string;
}

export interface StudentAssignmentDetail extends AssignmentItem {
  classId: string;
  className: string;
  classNameEn: string;
  assignmentType: "homework" | "quiz";
  questions: AssignmentQuestion[];
  rubric: AssignmentRubricItem[];
  submissionId: string | null;
  submissionContent: string;
  quizAnswers: QuizAnswerItem[];
  rubricScores?: RubricScoreItem[];
  submissionAttachmentKey: string | null;
  submissionAttachmentKeys?: string[];
  submissionSource?: "online" | "paper_scan" | "teacher_proxy";
  annotatedAttachmentKey?: string | null;
  annotationsJson?: string | null;
  submissionStatus: SubmissionStatus;
  score: number | null;
  feedback: string | null;
  voiceFeedbackKey?: string | null;
  voiceFeedbackMime?: string | null;
  voiceFeedbackDurationSec?: number | null;
  returnedAt?: string | null;
  returnReason?: string | null;
  revisionCount?: number;
  gradeReleasePolicy?: GradeReleasePolicy;
  gradeReleaseStatus?: GradeReleaseStatus;
  gradeReleasedAt?: string | null;
  gradePendingRelease?: boolean;
  versionCount?: number;
  aiSuggestedScore: number | null;
  aiFeedback: AIGradeSuggestion | null;
  submittedAt: string | null;
  gradedAt: string | null;
  startedAt?: string | null;
  flaggedQuestionIds?: string[];
  isOverdue: boolean;
  importedMistakeCount?: number;
  serverNow?: string;
  questionGrades?: QuestionGradeSummary[];
  cloudDraft?: CloudSubmissionDraft | null;
  draftUpdatedAt?: string | null;
  timedOut?: boolean;
  timeLimitExceededSeconds?: number;
  timeoutReason?: string | null;
}

export interface StudentSubmitAssignmentRequest {
  content?: string;
  quizAnswers?: QuizAnswerItem[];
  attachmentKey?: string | null;
  attachmentKeys?: string[];
  flaggedQuestionIds?: string[];
}

export interface StartAssignmentResponse {
  submissionId: string;
  assignmentId: string;
  startedAt: string;
  timeLimitMinutes: number | null;
  deadlineAt: string | null;
  serverNow: string;
  flaggedQuestionIds: string[];
}

export interface StudentLessonMaterial {
  id: string;
  classId: string;
  className: string;
  classNameEn: string;
  teacherName: string;
  teacherNameEn: string;
  stage: K12Stage;
  gradeLevel: number;
  subject: string;
  topic: string;
  durationMinutes: number;
  objectives: string[];
  keyPoints: string[];
  difficultPoints: string[];
  differentiatedExercises: LessonPlanExercise[];
  attachmentKeys: string[];
  notes: string;
  updatedAt: string;
}

export interface StudentTimetableSlot extends TimetableSlot {
  className: string;
  classNameEn: string;
  overrideId?: string;
  overrideType?: "substitute" | "reschedule" | "cancelled";
  overrideReason?: string;
  overrideDate?: string;
  overrideTeacherName?: string;
  overrideTeacherNameEn?: string;
  originalRoom?: string;
  originalSubject?: string;
  isCancelled?: boolean;
}

export type MistakeDifficulty = "easy" | "medium" | "hard";
export type MistakeMasteryStatus = "unmastered" | "reviewing" | "mastered";
export type FsrsRating = 1 | 2 | 3 | 4;

export interface MistakeFsrsState {
  dueAt: string | null;
  state: number;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  scheduledDays: number;
  learningSteps: number;
  lastReviewAt: string | null;
  retrievability: number;
}

export interface MistakeSchedulePreviewItem {
  rating: FsrsRating;
  dueAt: string;
  scheduledDays: number;
  intervalMinutes: number;
  intervalLabelZh: string;
  intervalLabelEn: string;
  nextState: number;
}

export interface MistakeNotebookItem {
  id: string;
  studentUserId: string;
  classId: string | null;
  courseId: string | null;
  assignmentId: string | null;
  submissionId: string | null;
  subject: string;
  knowledgePoint: string;
  questionText: string;
  studentAnswer: string;
  correctAnswer: string;
  errorReason: string;
  difficulty: MistakeDifficulty;
  masteryStatus: MistakeMasteryStatus;
  notes: string;
  imageKey?: string | null;
  sourceType: "manual" | "submission" | "oer" | "practice";
  practiceCount: number;
  lastPracticedAt: string | null;
  dueAt?: string | null;
  fsrs?: MistakeFsrsState;
  schedulePreview?: Record<FsrsRating, MistakeSchedulePreviewItem>;
  textbookId?: string | null;
  chapterId?: string | null;
  sourcePage?: number | null;
  textbookTitle?: string | null;
  textbookTitleEn?: string | null;
  chapterTitle?: string | null;
  chapterTitleEn?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateMistakeRequest {
  classId?: string | null;
  courseId?: string | null;
  assignmentId?: string | null;
  submissionId?: string | null;
  textbookId?: string | null;
  chapterId?: string | null;
  sourcePage?: number | null;
  imageKey?: string | null;
  subject: string;
  knowledgePoint: string;
  questionText: string;
  studentAnswer?: string;
  correctAnswer?: string;
  errorReason?: string;
  difficulty?: MistakeDifficulty;
  masteryStatus?: MistakeMasteryStatus;
  notes?: string;
}

export interface UpdateMistakeRequest {
  textbookId?: string | null;
  chapterId?: string | null;
  imageKey?: string | null;
  subject?: string;
  knowledgePoint?: string;
  questionText?: string;
  studentAnswer?: string;
  correctAnswer?: string;
  errorReason?: string;
  difficulty?: MistakeDifficulty;
  masteryStatus?: MistakeMasteryStatus;
  notes?: string;
}

export interface MistakePreviousFsrsSnapshot {
  dueAt: string | null;
  state: number;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  scheduledDays: number;
  learningSteps: number;
  lastReviewAt: string | null;
  masteryStatus: MistakeMasteryStatus;
  practiceCount: number;
  lastPracticedAt: string | null;
}

export interface MistakeReviewLogSummary {
  id: string;
  mistakeId: string;
  rating: FsrsRating;
  stateBefore: number;
  stateAfter: number;
  scheduledDays: number;
  dueAfter: string;
  elapsedMs?: number | null;
  reviewedAt: string;
}

export interface ReviewMistakeResponse {
  mistake: MistakeNotebookItem;
  reviewLog?: MistakeReviewLogSummary;
  previousSnapshot?: MistakePreviousFsrsSnapshot;
}

export interface UndoReviewMistakeRequest {
  reviewLogId: string;
  previousSnapshot: MistakePreviousFsrsSnapshot;
}

export interface MistakeRatingDistribution {
  again: number;
  hard: number;
  good: number;
  easy: number;
}

export interface MistakeReviewDayCount {
  date: string;
  count: number;
}

export interface MistakeReviewStats {
  reviewedToday: number;
  ratingDistributionToday: MistakeRatingDistribution;
  avgElapsedMsToday: number;
  streakDays: number;
  last7Days: MistakeReviewDayCount[];
}

export interface DueMistakesResponse {
  items: MistakeNotebookItem[];
  dueCount: number;
  totalCount: number;
  dueMistakes?: MistakeNotebookItem[];
  totalDue?: number;
  reviewedToday?: number;
  stats?: MistakeReviewStats;
}

export interface ImportMistakeFromSubmissionRequest {
  submissionId: string;
  questionId?: string;
  splitByQuestion?: boolean;
  knowledgePoint?: string;
  errorReason?: string;
  difficulty?: MistakeDifficulty;
}

export interface ImportMistakeResponse {
  mistake: MistakeNotebookItem | null;
  mistakes: MistakeNotebookItem[];
  createdCount: number;
  importedCount?: number;
  skippedCount?: number;
  skippedCorrectCount?: number;
  alreadyImported: boolean;
}

export interface PracticeQuestionItem {
  id: string;
  prompt: string;
  type: "short-answer" | "multiple-choice" | "problem-solving";
  options?: string[];
  hint: string;
  referenceAnswer: string;
  explanation: string;
  points: number;
}

export interface PracticeAnswerResult {
  questionId: string;
  studentAnswer: string;
  isCorrect: boolean;
  earnedPoints: number;
  maxPoints: number;
  feedback: string;
}

export interface TutorSessionItem {
  id: string;
  studentUserId: string;
  title: string;
  subject: string;
  classId: string | null;
  assignmentId: string | null;
  mistakeId: string | null;
  textbookId?: string | null;
  chapterId?: string | null;
  textbookTitle?: string | null;
  textbookTitleEn?: string | null;
  chapterTitle?: string | null;
  chapterTitleEn?: string | null;
  knowledgePoint?: string;
  locale: Locale;
  aiProvider: string | null;
  aiModel: string | null;
  messageCount: number;
  lastMessagePreview?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TutorMessageItem {
  id: string;
  sessionId: string;
  role: "user" | "assistant";
  content: string;
  attachments?: ChatImageAttachmentPayload[];
  resultCards?: AgentResultCard[];
  hintLevel: number;
  aiProvider: string | null;
  aiModel: string | null;
  createdAt: string;
}

export type TutorScaffoldStage = "understand" | "plan" | "derive" | "verify";

export interface TutorSessionDetail {
  session: TutorSessionItem;
  messages: TutorMessageItem[];
  scaffoldStage?: TutorScaffoldStage;
  hintsUsed?: number;
  maxHintLevel?: number;
}

export interface CreateTutorSessionRequest {
  title?: string;
  subject?: string;
  classId?: string | null;
  assignmentId?: string | null;
  mistakeId?: string | null;
  textbookId?: string | null;
  chapterId?: string | null;
  knowledgePoint?: string;
  locale?: Locale;
}

export interface ChatImageAttachmentPayload {
  name?: string;
  mimeType?: string;
  dataUrl: string;
}

export interface SendTutorMessageRequest extends AIRequestProviderConfig {
  content: string;
  imageDataUrl?: string;
  attachments?: ChatImageAttachmentPayload[];
  requestHint?: boolean;
  stream?: boolean;
  agentContext?: AgentContextPayload;
}

export interface SendTutorMessageResponse {
  session: TutorSessionItem;
  userMessage: TutorMessageItem;
  assistantMessage: TutorMessageItem;
  provider: AIProviderId;
  model: string;
  usedFallback: boolean;
  degraded?: boolean;
  degradeReason?: string;
  scaffoldStage?: TutorScaffoldStage;
  hintsUsed?: number;
  maxHintLevel?: number;
}

export interface StudentDailyGoalSummary {
  completed: number;
  total: number;
  completedAssignmentsToday: number;
  reviewedMistakesToday: number;
  dueAssignmentsToday: number;
  returnedAssignments: number;
  dueMistakesToday: number;
}

export interface StudentDailyActivitySummary {
  streakDays: number;
  checkedInToday: boolean;
  activeDates: string[];
  dailyGoal: StudentDailyGoalSummary;
}

export type MasteryPathNodeStatus = "mastered" | "in_progress" | "upcoming";

export interface StudentKnowledgeMasteryNode {
  nodeId: string;
  subjectCode: string;
  subjectZh: string;
  subjectEn: string;
  nameZh: string;
  nameEn: string;
  pKnow: number;
  masteryBand: "mastered" | "developing" | "weak";
  status: MasteryPathNodeStatus;
  attempts: number;
  correctCount: number;
  lastEventAt?: string;
  textbookId?: string | null;
  chapterId?: string | null;
}

export interface StudentSubjectBKTSummary {
  subjectCode: string;
  subjectZh: string;
  subjectEn: string;
  averagePKnow: number;
  masteredCount: number;
  inProgressCount: number;
  observedNodes: number;
  totalAttempts: number;
  status: MasteryPathNodeStatus;
}

export interface StudentKnowledgeMasterySummary {
  totalNodes: number;
  masteredCount: number;
  developingCount: number;
  weakCount: number;
  averagePKnow: number;
  nodes: StudentKnowledgeMasteryNode[];
  subjects: StudentSubjectBKTSummary[];
}

export interface StudentHubResponse {
  enrolledClasses: SchoolClassSummary[];
  assignments: StudentAssignmentDetail[];
  materials: StudentLessonMaterial[];
  r2Materials: StorageObjectSummary[];
  timetable: StudentTimetableSlot[];
  timetableOverrides?: TimetableDateOverride[];
  announcements: AnnouncementItem[];
  mistakesSummary: {
    total: number;
    totalCount?: number;
    unmastered: number;
    reviewing: number;
    mastered: number;
    dueCount?: number;
  };
  knowledgeMastery?: StudentKnowledgeMasterySummary;
  dailyActivity?: StudentDailyActivitySummary;
}

export interface SubjectMasteryItem {
  subject: string;
  subjectEn: string;
  courseId?: string;
  gradedCount: number;
  averageScorePercent: number | null;
  mistakesTotal: number;
  mistakesMastered: number;
  masteryPercent: number;
}

export interface ScoreTrendPoint {
  assignmentId: string;
  titleZh: string;
  titleEn: string;
  subject: string;
  score: number;
  maxScore: number;
  percent: number;
  gradedAt: string;
}

export interface StudentAttendanceSummary {
  total: number;
  present: number;
  late: number;
  absent: number;
  excused: number;
  attendanceRate: number;
  recent: AttendanceItem[];
}

export interface StudentProgressResponse {
  overview: {
    totalAssignments: number;
    completedAssignments: number;
    completedCount?: number;
    gradedAssignments: number;
    pendingAssignments: number;
    pendingCount?: number;
    returnedAssignments?: number;
    returnedCount?: number;
    overdueAssignments: number;
    completionRate: number;
    averageScorePercent: number | null;
    avgScore?: number | null;
    overallMasteryPercent: number;
  };
  subjectMastery: SubjectMasteryItem[];
  scoreTrend: ScoreTrendPoint[];
  mistakesSummary: {
    total: number;
    unmastered: number;
    reviewing: number;
    mastered: number;
    masteryRate: number;
    practiceSessionsCompleted: number;
  };
  attendance: StudentAttendanceSummary;
  statistics?: ScoreDistributionStats | null;
  scoreTrendStats?: ScoreTrendStats | null;
  classAnonymousDistribution?: ScoreDistributionStats | null;
}

// -------------------- Phase 4: Parent Companion & Home-School Communication Hub --------------------

export interface ParentChildAssignmentItem {
  id: string;
  classId: string;
  className: string;
  classNameEn: string;
  courseId: string;
  courseNameZh: string;
  courseNameEn: string;
  titleZh: string;
  titleEn: string;
  assignmentType: "homework" | "quiz";
  dueAt: string;
  effectiveDueAt?: string;
  originalDueAt?: string;
  isExtended?: boolean;
  extensionReason?: string | null;
  waiveLatePenalty?: boolean;
  maxScore: number;
  status: "draft" | "published" | "closed";
  latePolicy?: AssignmentLatePolicy;
  lateWindowMinutes?: number;
  lateDeductPercent?: number;
  lateCutoffAt?: string | null;
  isTargeted?: boolean;
  submissionStatus: SubmissionStatus;
  score: number | null;
  feedback: string | null;
  voiceFeedbackKey?: string | null;
  voiceFeedbackMime?: string | null;
  voiceFeedbackDurationSec?: number | null;
  aiSuggestedScore: number | null;
  aiFeedback: AIGradeSuggestion | null;
  submittedAt: string | null;
  gradedAt: string | null;
  gradeReleaseStatus?: GradeReleaseStatus;
  gradePendingRelease?: boolean;
}

export interface ParentMistakeWeakItem {
  id: string;
  knowledgePoint: string;
  masteryStatus: "unmastered" | "reviewing";
  errorReason: string;
}

export interface ParentMistakeSubjectBreakdown {
  subject: string;
  total: number;
  mastered: number;
  reviewing: number;
  unmastered: number;
  weakItems?: ParentMistakeWeakItem[];
}

export type ParentTimelineActionHint =
  | "overdue"
  | "pending"
  | "absent"
  | "late"
  | "low_score";

export interface ParentTimelineEvent {
  id: string;
  type: "attendance" | "grade" | "announcement" | "praise";
  timestamp: string;
  recordDate?: string;
  titleZh: string;
  titleEn: string;
  detailZh: string;
  detailEn: string;
  badgeZh: string;
  badgeEn: string;
  tone: "emerald" | "amber" | "rose" | "indigo" | "slate";
  actionHint?: ParentTimelineActionHint;
  classId?: string;
  className?: string;
  classNameEn?: string;
  studentId?: string;
  childName?: string;
  childNameEn?: string;
  subject?: string;
  announcementId?: string;
  acknowledgedByMe?: boolean;
  acknowledgedAt?: string | null;
  behaviorLogId?: string;
  targetType?: EncouragementTargetType;
  targetId?: string;
  delta?: number;
  teacherName?: string;
  teacherNameEn?: string;
  encouragement?: ParentEncouragementSummary;
}

export interface ParentUnifiedFeedChildItem {
  studentId: string;
  displayName: string;
  displayNameEn: string;
  relationship: "mother" | "father" | "guardian";
  className: string;
  classNameEn: string;
  attendanceSummary: {
    total: number;
    present: number;
    late: number;
    absent: number;
    excused: number;
    rate: number;
  };
  assignmentSummary: {
    total: number;
    completed: number;
    graded: number;
    pending: number;
    returned: number;
    averageScore: number | null;
  };
}

export interface ParentUnifiedFeedTodoItem {
  id: string;
  studentId: string;
  childName: string;
  childNameEn: string;
  classId: string;
  className: string;
  classNameEn: string;
  courseId: string;
  courseNameZh: string;
  courseNameEn: string;
  titleZh: string;
  titleEn: string;
  assignmentType: string;
  dueAt: string;
  maxScore: number;
  submissionStatus: "pending" | "returned";
  isOverdue: boolean;
  isDueToday: boolean;
  latePolicy?: AssignmentLatePolicy;
  lateCutoffAt?: string | null;
  lateDeductPercent?: number;
}

export interface ParentUnifiedFeedAttendanceSummary {
  studentId: string;
  childName: string;
  childNameEn: string;
  className: string;
  classNameEn: string;
  total: number;
  present: number;
  late: number;
  absent: number;
  excused: number;
  rate: number;
  absenceCount?: number;
  excusedDays?: number;
  unexcusedCount?: number;
  effectiveTotal?: number;
}

export interface ParentUnifiedFeedResponse {
  children: ParentUnifiedFeedChildItem[];
  todayTodoAssignments: ParentUnifiedFeedTodoItem[];
  attendanceSummaries: ParentUnifiedFeedAttendanceSummary[];
  announcements: AnnouncementItem[];
  timeline: ParentTimelineEvent[];
  todayDateKey?: string;
  summary: {
    childCount: number;
    pendingAssignments: number;
    dueTodayAssignments: number;
    overdueAssignments: number;
    returnedAssignments: number;
    attendanceRate: number;
    absentCount: number;
    lateCount: number;
    unreadAnnouncements: number;
    lowScoreCount: number;
    gradeThreshold: number;
  };
}

export interface ParentChildHubResponse {
  child: {
    studentId: string;
    displayName: string;
    displayNameEn: string;
    relationship: "mother" | "father" | "guardian";
    className: string;
    classNameEn: string;
  };
  enrolledClasses: SchoolClassSummary[];
  attendanceSummary: {
    total: number;
    present: number;
    late: number;
    absent: number;
    excused: number;
    rate: number;
    absenceCount?: number;
    excusedDays?: number;
    unexcusedCount?: number;
    effectiveTotal?: number;
  };
  attendanceRecords: AttendanceItem[];
  assignmentSummary: {
    total: number;
    completed: number;
    graded: number;
    pending: number;
    returned?: number;
    averageScore: number | null;
  };
  assignments: ParentChildAssignmentItem[];
  mistakesSummary: {
    total: number;
    mastered: number;
    reviewing: number;
    unmastered: number;
    masteryRate: number;
    bySubject: ParentMistakeSubjectBreakdown[];
  };
  timetable: StudentTimetableSlot[];
  timetableOverrides?: TimetableDateOverride[];
  announcements: AnnouncementItem[];
  classroomHighlights?: ClassroomHighlightsSummary;
  timeline: ParentTimelineEvent[];
  todayDateKey?: string;
}

export interface ParentWeeklyReportPreviousMetrics {
  weekStart: string;
  weekEnd: string;
  attendanceRate: number | null;
  attendanceRecordsCount: number;
  averageScore: number | null;
  completedAssignments: number;
  totalAssignments: number;
  totalMistakes: number;
  masteredMistakes: number;
}

export interface ParentWeeklySubjectMetric {
  subjectZh: string;
  subjectEn: string;
  completedAssignments: number;
  totalAssignments: number;
  gradedAssignments: number;
  averageScore: number | null;
  totalMistakes: number;
  masteredMistakes: number;
}

export interface ParentWeeklyActionItem {
  id: string;
  title: string;
  durationMinutes: number;
  openingScript: string;
  subject?: string;
}

export interface ParentWeeklyReportMetrics {
  attendanceRate: number;
  attendanceRecordsCount?: number;
  presentCount: number;
  lateCount: number;
  absentCount: number;
  excusedCount: number;
  averageScore: number | null;
  completedAssignments: number;
  totalAssignments: number;
  gradedAssignments: number;
  totalMistakes: number;
  masteredMistakes: number;
  reviewingMistakes: number;
  unmasteredMistakes: number;
  cumulativeTotalMistakes?: number;
  cumulativeMasteredMistakes?: number;
  previousPeriod?: ParentWeeklyReportPreviousMetrics;
  subjectBreakdown?: ParentWeeklySubjectMetric[];
  parentActionItems?: ParentWeeklyActionItem[];
}

export interface ParentWeeklyReportItem {
  id: string;
  studentUserId: string;
  parentUserId: string;
  locale: Locale;
  weekStart: string;
  weekEnd: string;
  title: string;
  summary: string;
  highlights: string[];
  weakPoints: string[];
  studyHabits: string[];
  parentTips: string[];
  metricsSnapshot: ParentWeeklyReportMetrics;
  aiProvider: string | null;
  aiModel: string | null;
  usedFallback: boolean;
  degraded?: boolean;
  degradeReason?: string;
  createdAt: string;
}

export interface GenerateParentWeeklyReportRequest extends AIRequestProviderConfig {
  weekStart?: string;
  weekEnd?: string;
  timezone?: string;
}

export interface UpdateParentWeeklyReportRequest {
  title: string;
  summary: string;
  highlights: string[];
  weakPoints: string[];
  parentTips: string[];
}

export interface HomeSchoolContactTeacher {
  teacherId: string;
  displayName: string;
  displayNameEn: string;
  email: string;
  classId: string;
  className: string;
  classNameEn: string;
  subjects: string[];
  subjectsEn?: string[];
  unreadCount: number;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  quietHoursStart?: string | null;
  quietHoursEnd?: string | null;
  inQuietHours?: boolean;
  nextAvailableAt?: string | null;
}

export interface HomeSchoolContactParent {
  parentId: string;
  parentName: string;
  parentNameEn: string;
  parentEmail: string;
  relationship: "mother" | "father" | "guardian";
  studentId: string;
  studentName: string;
  studentNameEn: string;
  classId: string;
  className: string;
  classNameEn: string;
  unreadCount: number;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
}

export type HomeSchoolMessageDeliveryStatus = "scheduled" | "sent" | "cancelled";

export interface HomeSchoolThreadMessage {
  id: string;
  classId: string | null;
  studentUserId: string | null;
  senderId: string;
  senderName: string;
  senderNameEn: string;
  senderRole: UserRole;
  recipientId: string;
  recipientName: string;
  recipientNameEn: string;
  subject: string;
  body: string;
  readAt: string | null;
  createdAt: string;
  attachmentKey?: string | null;
  attachmentName?: string | null;
  attachmentMime?: string | null;
  attachmentSize?: number | null;
  recalledAt?: string | null;
  recalledBy?: string | null;
  isRecalled?: boolean;
  translations?: Partial<Record<Locale, string>>;
  scheduledAt?: string | null;
  deliveryStatus?: HomeSchoolMessageDeliveryStatus;
  deliveredAt?: string | null;
  cancelledAt?: string | null;
}

export interface ParentThreadsResponse {
  childId: string;
  teachers: HomeSchoolContactTeacher[];
  totalUnread: number;
}

export interface ParentUnreadSummaryResponse {
  totalUnread: number;
  unreadByChild: Record<string, number>;
}

export interface BadgeSummaryResponse {
  unreadNotifications: number;
  unreadMessages: number;
  unreadAnnouncements: number;
  unreadByChild: Record<string, number>;
}

export interface TeacherThreadsResponse {
  contacts: HomeSchoolContactParent[];
  totalUnread: number;
}

export interface ThreadMessagesResponse {
  studentId: string;
  counterpartId: string;
  messages: HomeSchoolThreadMessage[];
  markedReadCount: number;
  hasMore?: boolean;
  nextCursor?: string | null;
}

export interface SendHomeSchoolThreadMessageRequest {
  subject?: string;
  body?: string;
  classId?: string | null;
  attachmentKey?: string | null;
  attachmentName?: string | null;
  attachmentMime?: string | null;
  attachmentSize?: number | null;
  scheduledAt?: string | null;
}

// -------------------- Phase 5: Built-in K12 Textbook & Regional Curriculum System --------------------

export type SchoolSystem = "6-3" | "5-4" | "unified";

export interface TextbookSummary {
  id: string;
  regionCode: string;
  regionNameZh: string;
  regionNameEn: string;
  stage: K12Stage;
  schoolSystem: SchoolSystem;
  gradeLevel: number;
  semester: string;
  semesterEn: string;
  subjectCode: string;
  subjectZh: string;
  subjectEn: string;
  titleZh: string;
  titleEn: string;
  editionName: string;
  publisher: string;
  revisionYear: number;
  curriculumStandardZh: string;
  curriculumStandardEn: string;
  chapterCount: number;
  hasPdf?: boolean;
  pdfFilename?: string;
  pdfFileSize?: number;
  coverAccent?: string;
  revisionLabel?: string;
  pdfUrl?: string;
  schoolId?: string | null;
  createdByUserId?: string | null;
  isCustom?: boolean;
}

export interface CreateCustomTextbookRequest {
  regionCode?: string;
  stage: K12Stage;
  schoolSystem?: SchoolSystem;
  gradeLevel: number;
  semester: string;
  semesterEn?: string;
  subjectCode: string;
  subjectZh?: string;
  subjectEn?: string;
  titleZh: string;
  titleEn?: string;
  editionName?: string;
  publisher?: string;
  revisionYear?: number;
  curriculumStandardZh?: string;
  curriculumStandardEn?: string;
  addToWorkbench?: boolean;
  classId?: string | null;
}

export interface CreateCustomTextbookResponse {
  textbook: TextbookSummary;
  binding?: ClassTextbookBindingItem | null;
}

export interface CustomTextbookChapterDraft {
  id?: string;
  parentId?: string | null;
  nodeType: "unit" | "section";
  code: string;
  titleZh: string;
  titleEn?: string;
  learningObjectives?: string;
  keyPoints?: string[];
  curriculumStandard?: string;
  startPage?: number | null;
  endPage?: number | null;
}

export interface UpdateTextbookChaptersRequest {
  chapters: CustomTextbookChapterDraft[];
}

export interface UpdateTextbookChaptersResponse {
  textbook: TextbookSummary;
  chapters: TextbookChapterNode[];
  flatChapters: TextbookChapterNode[];
  reassignedChunks: number;
}

export interface TextbookChapterNode {
  id: string;
  textbookId: string;
  parentId: string | null;
  sortOrder: number;
  nodeType: "unit" | "section";
  code: string;
  titleZh: string;
  titleEn: string;
  learningObjectives: string;
  keyPoints: string[];
  curriculumStandard: string;
  startPage?: number | null;
  endPage?: number | null;
  children: TextbookChapterNode[];
}

export interface TextbookCatalogFacets {
  bySubject: Record<string, number>;
  byGrade: Record<string, number>;
  bySchoolSystem: Record<string, number>;
}

export interface TextbookDetailResponse {
  textbook: TextbookSummary;
  chapters: TextbookChapterNode[];
  flatChapters?: TextbookChapterNode[];
}

export interface ClassTextbookBindingItem {
  id: string;
  classId: string;
  className: string;
  classNameEn: string;
  gradeLevel: number;
  stage: K12Stage;
  subjectCode: string;
  subjectZh: string;
  textbookId: string;
  note: string;
  updatedAt: string;
  textbook: TextbookSummary;
}

export type WorkbenchTextbookSource = "shelf" | "class_binding" | "uploaded" | "child_shelf";

export interface WorkbenchTextbookBindingSummary {
  bindingId: string;
  classId: string;
  className: string;
  classNameEn: string;
  subjectCode: string;
}

export interface WorkbenchTextbookItem {
  textbook: TextbookSummary;
  sources: WorkbenchTextbookSource[];
  shelfId?: string | null;
  bindings: WorkbenchTextbookBindingSummary[];
  uploadedDocCount: number;
  updatedAt: string;
}

// -------------------- Loop 8: Textbook Progress, Knowledge Graph (BKT) & OER Bank --------------------

export type ChapterProgressStatus = "not_started" | "in_progress" | "mastered";

export interface StudentChapterProgressItem {
  chapterId: string;
  status: ChapterProgressStatus;
  isBookmarked: boolean;
  mistakeCount: number;
  assignmentCount: number;
  updatedAt: string | null;
}

export interface TextbookProgressResponse {
  textbookId: string;
  chapters: Record<string, StudentChapterProgressItem>;
  summary: {
    totalChapters: number;
    masteredCount: number;
    inProgressCount: number;
    bookmarkedCount: number;
    completionPercent: number;
  };
}

export interface KnowledgeGraphNode {
  id: string;
  subjectCode: string;
  subjectZh: string;
  subjectEn: string;
  nameZh: string;
  nameEn: string;
  stage: K12Stage;
  gradeLevel: number;
  textbookId?: string | null;
  chapterId?: string | null;
  difficulty: MistakeDifficulty;
  description: string;
  pKnow: number;
  attempts: number;
  correctCount: number;
  mistakeCount?: number;
  masteryBand: "mastered" | "developing" | "weak";
}

export interface KnowledgeGraphEdge {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
  relationType: "prerequisite" | "related";
  weight: number;
}

export interface KnowledgeGraphSubjectOption {
  code: string;
  nameZh: string;
  nameEn: string;
  count: number;
}

export interface KnowledgeGraphResponse {
  nodes: KnowledgeGraphNode[];
  edges: KnowledgeGraphEdge[];
  weakPrerequisites?: Record<string, string[]>;
  weakRootCauses?: Record<string, string[]>;
  studentStage?: K12Stage | string;
  studentGradeLevel?: number;
  appliedStage?: K12Stage | string;
  appliedGradeLevel?: number;
  availableSubjects?: KnowledgeGraphSubjectOption[];
  summary?: {
    totalNodes: number;
    mastered: number;
    developing: number;
    weak: number;
  };
}

export interface OerQuestionItem {
  id: string;
  sourceId: string;
  sourceName: string;
  contentLicense: string;
  externalId: string;
  subjectCode: string;
  difficulty: string;
  questionText: string;
  options: string[];
  answerKey: string;
  explanation: string;
  knowledgePointRoutes: string[];
  knowledgeNodeId?: string | null;
  locale: string;
  createdAt: string;
}

export interface OerQuestionsQuery {
  subjectCode?: string;
  difficulty?: string;
  knowledgeNodeId?: string;
}

// -------------------- Loop 9: Leave Requests, Rich Messaging, Profile/Sessions & Notifications --------------------

export type LeaveType = "sick" | "personal";
export type LeaveDurationSlot = "full_day" | "morning" | "afternoon";
export type LeaveRequestStatus = "pending" | "approved" | "rejected" | "cancelled";

export interface LeaveRequest {
  id: string;
  schoolId: string;
  classId: string;
  className?: string;
  classNameEn?: string;
  studentId: string;
  studentName?: string;
  studentNameEn?: string;
  parentId: string;
  parentName?: string;
  parentNameEn?: string;
  leaveType: LeaveType;
  durationSlot?: LeaveDurationSlot;
  startDate: string;
  endDate: string;
  reason: string;
  attachmentKey: string | null;
  attachmentName: string | null;
  status: LeaveRequestStatus;
  reviewerId: string | null;
  reviewerName?: string | null;
  reviewerNameEn?: string | null;
  reviewNote: string;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateLeaveRequestInput {
  classId?: string;
  leaveType: LeaveType;
  durationSlot?: LeaveDurationSlot;
  startDate: string;
  endDate: string;
  reason: string;
  attachmentKey?: string | null;
  attachmentName?: string | null;
}

export interface ReviewLeaveRequestInput {
  decision: "approved" | "rejected";
  reviewNote?: string;
}

export interface ReviewLeaveRequestResponse {
  leaveRequest: LeaveRequest;
  syncedAttendanceDays: number;
  overwrittenPresentDays: number;
}

export type SessionDeviceType = "desktop" | "mobile" | "tablet" | "unknown";

export interface UserSessionSummary {
  id: string;
  deviceType?: SessionDeviceType;
  browserName?: string;
  osName?: string;
  deviceLabel?: string;
  maskedIp?: string;
  userAgentSummary?: string;
  lastActiveAt?: string;
  createdAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

export interface ActiveSessionsResponse {
  sessions: UserSessionSummary[];
  isDemo: boolean;
}

export type OAuthProviderId = "google" | "microsoft" | "wechat" | "dingtalk";

export interface OAuthProviderInfo {
  id: OAuthProviderId | string;
  name: string;
  displayName: string;
  protocol: "oidc" | "oauth2";
  enabled: boolean;
}

export interface OAuthProvidersResponse {
  providers: OAuthProviderInfo[];
}

export interface UserIdentitySummary {
  id: string;
  provider: OAuthProviderId | string;
  email?: string;
  emailVerified: boolean;
  displayName?: string;
  createdAt: string;
}

export interface UserIdentitiesResponse {
  identities: UserIdentitySummary[];
  enabledProviders: OAuthProviderInfo[];
  hasLocalPassword: boolean;
  isDemo: boolean;
}

export type NotificationCategory =
  | "grade"
  | "assignment"
  | "announcement"
  | "attendance"
  | "message"
  | "agent"
  | "conference";

export type NotificationSeverity = "info" | "warning" | "urgent";

export interface NotificationItem {
  id: string;
  schoolId: string;
  userId: string;
  role: UserRole;
  category: NotificationCategory;
  severity: NotificationSeverity;
  title: string;
  titleEn?: string;
  body: string;
  bodyEn?: string;
  targetView: string;
  targetEntityId: string | null;
  childStudentId: string | null;
  isRead: boolean;
  isSilent?: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationListResponse {
  notifications: NotificationItem[];
  unreadCount: number;
  total: number;
}

export type WeeklyEmailSummaryFrequency = "off" | "weekly";

export interface NotificationPreferences {
  userId: string;
  enableGradeAlerts: boolean;
  gradeThreshold: number;
  enableAssignmentAlerts: boolean;
  enableAnnouncementAlerts: boolean;
  enableAttendanceAlerts: boolean;
  enableMessageAlerts: boolean;
  enableAgentAlerts: boolean;
  enableWeeklyEmailSummary?: boolean;
  weeklyEmailFrequency?: WeeklyEmailSummaryFrequency;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  updatedAt: string;
}

export interface UpdateNotificationPreferencesRequest {
  enableGradeAlerts?: boolean;
  gradeThreshold?: number;
  enableAssignmentAlerts?: boolean;
  enableAnnouncementAlerts?: boolean;
  enableAttendanceAlerts?: boolean;
  enableMessageAlerts?: boolean;
  enableAgentAlerts?: boolean;
  enableWeeklyEmailSummary?: boolean;
  weeklyEmailFrequency?: WeeklyEmailSummaryFrequency;
  quietHoursStart?: string | null;
  quietHoursEnd?: string | null;
}

export interface ParentWeeklyEmailSummaryPreview {
  subject: string;
  periodLabel: string;
  locale: string;
  childName: string;
  schoolName: string;
  summary: string;
  highlights: string[];
  attentionItems: string[];
  parentTips: string[];
  attendanceRate?: number;
  completedAssignments?: number;
  totalAssignments?: number;
  reportUrl: string;
  reportId?: string | null;
  isSample: boolean;
}

export interface ParentWeeklyEmailSummaryPreviewResponse {
  mailConfigured: boolean;
  recipientEmail: string;
  maskedEmail: string;
  hasValidEmail: boolean;
  subscriptionEnabled: boolean;
  frequency: WeeklyEmailSummaryFrequency;
  preview: ParentWeeklyEmailSummaryPreview;
}

export interface SendTestParentWeeklyEmailSummaryResponse {
  sent: boolean;
  maskedEmail: string;
  subject: string;
}

// -------------------- Loop 10: BYOD Textbook Documents, Courseware Parsing & Annotations --------------------

export type DocumentSourceType = "textbook" | "courseware";
export type DocumentParseStatus = "pending" | "ready" | "needs_ocr" | "failed";
export type AnnotationColor = "yellow" | "green" | "blue" | "pink";

export interface DocumentOutlineItem {
  title: string;
  pageNumber: number;
  level: number;
}

export interface DocumentChunkItem {
  id: string;
  documentId: string;
  chunkIndex: number;
  pageNumber: number;
  chapterId: string | null;
  heading: string;
  content: string;
  notesText: string;
  isOcr: boolean;
  createdAt: string;
}

export interface DocumentAnnotationRectBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DocumentAnnotationRect extends DocumentAnnotationRectBox {
  rects?: DocumentAnnotationRectBox[];
}

export interface TextbookAnnotationItem {
  id: string;
  documentId: string;
  schoolId: string;
  userId: string;
  authorName?: string;
  userName?: string;
  pageNumber: number;
  highlightText: string;
  noteContent: string;
  color: AnnotationColor;
  rect: DocumentAnnotationRect | null;
  createdAt: string;
  updatedAt: string;
}

export interface TextbookDocumentItem {
  id: string;
  schoolId: string;
  uploaderUserId: string;
  classId: string | null;
  textbookId: string | null;
  chapterId: string | null;
  r2Key: string;
  filename: string;
  mimeType: string;
  fileSize: number;
  sourceType: DocumentSourceType;
  parseStatus: DocumentParseStatus;
  pageCount: number;
  isScanned: boolean;
  scannedPages: number[];
  outline: DocumentOutlineItem[];
  summaryText: string;
  wordCount: number;
  parseError: string | null;
  pdfUrl?: string;
  createdAt: string;
  updatedAt: string;
}

export type DocumentOutlineSource = "bookmark" | "heuristic" | "fallback";

export interface TextbookDocumentDetailResponse {
  document: TextbookDocumentItem;
  chunks: DocumentChunkItem[];
  annotations: TextbookAnnotationItem[];
  pdfUrl?: string;
  parseStatus?: DocumentParseStatus;
  isScanned?: boolean;
  scannedPages?: number[];
  outlineFallback?: boolean;
  outlineSource?: DocumentOutlineSource;
  materializedChapters?: TextbookChapterNode[];
}

export interface PreparsedChunkInput {
  pageNumber?: number;
  heading?: string;
  content: string;
  notesText?: string;
}

export interface RegisterParseDocumentRequest {
  r2Key: string;
  filename: string;
  mimeType: string;
  fileSize?: number;
  sourceType?: DocumentSourceType;
  classId?: string | null;
  textbookId?: string | null;
  chapterId?: string | null;
  preparsedChunks?: PreparsedChunkInput[];
  outline?: DocumentOutlineItem[];
  summaryText?: string;
  preparsedOutline?: DocumentOutlineItem[];
  preparsedSummary?: string;
  pageCount?: number;
}

export interface SubmitOcrPageRequest extends AIRequestProviderConfig {
  pageNumber: number;
  imageDataUrl?: string;
  extractedText?: string;
}

export interface CreateDocumentAnnotationRequest {
  pageNumber: number;
  highlightText?: string;
  noteContent: string;
  color?: AnnotationColor;
  rect?: DocumentAnnotationRect | null;
}

export interface UpdateDocumentAnnotationRequest {
  highlightText?: string;
  noteContent?: string;
  color?: AnnotationColor;
  rect?: DocumentAnnotationRect | null;
}

// -------------------- Wave 2: Persistent Agent Runtime & HITL Guardrails --------------------

export type AgentSessionStatus = "active" | "archived";

export type AgentRunStatus =
  | "queued"
  | "running"
  | "awaiting_confirmation"
  | "completed"
  | "failed"
  | "cancelled"
  | "timed_out";

export type AgentRunStepType =
  | "plan"
  | "tool_call"
  | "tool_result"
  | "assistant_delta"
  | "assistant_message"
  | "result_card"
  | "confirmation_required"
  | "action_confirmed"
  | "action_cancelled"
  | "status_change"
  | "error";

export type AgentPendingActionStatus =
  | "pending"
  | "confirmed"
  | "executing"
  | "executed"
  | "rejected"
  | "expired"
  | "failed";

export interface AgentEditableField {
  name: string;
  label: string;
  type: "string" | "number" | "integer" | "boolean" | "array" | "object";
  required?: boolean;
  enum?: readonly (string | number | boolean)[];
  description?: string;
}

export interface AgentSessionItem {
  id: string;
  schoolId: string;
  userId: string;
  role: UserRole;
  studentId: string | null;
  title: string;
  status: AgentSessionStatus;
  lastRunId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentResultCardMetric {
  label: string;
  value: unknown;
  unit?: string;
  tone?: "default" | "info" | "success" | "warning" | "danger" | string;
}

export interface AgentResultCardItem {
  id?: string;
  title: string;
  subtitle?: string;
  badge?: string;
  meta?: Record<string, unknown>;
}

export type AgentResultCardActionKind =
  | "confirm"
  | "cancel"
  | "navigate"
  | "invoke_tool"
  | "prompt"
  | "prefill_form";

export interface AgentResultCardAction {
  id: string;
  label: string;
  kind: AgentResultCardActionKind | string;
  variant?: "primary" | "secondary" | "danger" | string;
  disabled?: boolean;
  payload?: Record<string, unknown>;
}

export interface AgentResultCardFollowUpChip {
  id?: string;
  label: string;
  prompt: string;
}

export interface AgentResultCard {
  cardId?: string;
  schemaVersion?: string;
  cardType?: string;
  type?: string;
  uiComponent?: string;
  uiPayload?: Record<string, unknown>;
  title?: string;
  name?: string;
  summary?: string;
  description?: string;
  status?: "ok" | "pending_confirmation" | "error" | string;
  riskLevel?: "read" | "write" | "high_risk" | string;
  metrics?: AgentResultCardMetric[] | Record<string, unknown>;
  items?: (AgentResultCardItem | string | Record<string, unknown>)[];
  actions?: AgentResultCardAction[];
  followUpChips?: AgentResultCardFollowUpChip[];
  totalCount?: number;
  truncated?: boolean;
  confirmationToken?: string;
  errorCode?: string;
  auditId?: string;
  data?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface AgentCardPreviewEvent {
  previewId: string;
  toolCallId?: string;
  toolName?: string;
  cardType?: string;
  uiComponent?: string;
  title?: string;
  summary?: string;
  status?: "loading" | "streaming" | "ready" | "error" | string;
  metrics?: AgentResultCardMetric[];
  items?: AgentResultCardItem[];
  uiPayload?: Record<string, unknown>;
  progress?: number;
  card?: AgentResultCard;
}

export type AgentCitationEntityType =
  | "textbook"
  | "chapter"
  | "courseware"
  | "assignment"
  | "submission"
  | "student"
  | "mistake"
  | "announcement"
  | "class"
  | "knowledge_node"
  | "context";

export interface AgentCitationItem {
  citationId: string;
  entityType: AgentCitationEntityType | string;
  entityId: string;
  label: string;
  sublabel?: string;
  snippet?: string;
  targetTab?: string;
  targetSubtab?: string;
  pageNumber?: number;
  classId?: string;
  studentId?: string;
  assignmentId?: string;
  textbookId?: string;
  chapterId?: string;
  toolName?: string;
}

export interface AgentRunItem {
  id: string;
  sessionId: string;
  sessionTitle?: string;
  schoolId: string;
  userId: string;
  role: UserRole;
  studentId: string | null;
  status: AgentRunStatus;
  provider: string | null;
  model: string | null;
  usedFallback?: boolean;
  fallbackReason?: string;
  locale: Locale;
  inputMessage: string;
  attachments?: ChatImageAttachmentPayload[];
  finalOutput: string;
  resultCards: AgentResultCard[];
  citations?: AgentCitationItem[];
  errorCode: string | null;
  errorMessage: string | null;
  lastSeq: number;
  heartbeatAt: string;
  timeoutAt: string;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentRunStepItem {
  id: string;
  runId: string;
  seq: number;
  stepType: AgentRunStepType;
  title: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface HitlWorkspacePrefillTarget {
  tab: string;
  formKey: string;
  labelZh: string;
  labelEn: string;
  supportsDraft?: boolean;
}

export interface AgentPendingActionItem {
  id: string;
  runId: string;
  sessionId: string;
  stepSeq: number;
  schoolId: string;
  actorUserId: string;
  actorRole: UserRole;
  toolName: string;
  toolCallId: string;
  riskLevel: "read" | "write" | "high_risk";
  title: string;
  summary: string;
  impactSummary: string;
  paramsSnapshot: Record<string, unknown>;
  editableFields: AgentEditableField[];
  editedParams: Record<string, unknown> | null;
  workspaceTarget?: HitlWorkspacePrefillTarget | null;
  refreshDomains?: string[] | null;
  idempotencyKey: string;
  status: AgentPendingActionStatus;
  expiresAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  confirmedAt: string | null;
  executedAt: string | null;
  result: Record<string, unknown> | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateAgentRunRequest extends AIRequestProviderConfig {
  sessionId?: string;
  studentId?: string | null;
  message: string;
  imageDataUrl?: string;
  attachments?: ChatImageAttachmentPayload[];
  locale?: Locale;
  allowFallback?: boolean;
  maxSteps?: number;
  timeoutSeconds?: number;
  agentContext?: AgentContextPayload;
}

export interface CreateAgentRunResponse {
  session: AgentSessionItem;
  run: AgentRunItem;
  lastSeq: number;
}

export interface AgentRunDetailResponse {
  run: AgentRunItem;
  steps: AgentRunStepItem[];
  pendingActions: AgentPendingActionItem[];
  lastSeq: number;
}

export interface AgentRunSteeredEvent {
  steerId: string;
  runId: string;
  message: string;
  step?: number;
  injectedAt: string;
}

export interface AgentSteerRunRequest {
  message: string;
}

export interface AgentSteerRunResponse {
  runId: string;
  sessionId?: string;
  steerId?: string;
  status: "buffered" | "terminal";
  runStatus: string;
  message?: string;
  bufferedCount?: number;
}

export interface AgentSessionQueueItem {
  id: string;
  sessionId: string;
  message: string;
  attachments?: ChatImageAttachmentPayload[];
  attachmentCount?: number;
  locale?: Locale;
  createdAt: string;
  updatedAt: string;
}

export interface AgentSessionQueueDispatchedRun {
  itemId: string;
  run: AgentRunItem;
  dispatchedAt: string;
}

export interface AgentSessionQueueResponse {
  sessionId: string;
  maxSize: number;
  items: AgentSessionQueueItem[];
  dispatchedRun?: AgentSessionQueueDispatchedRun;
}

export interface EnqueueAgentSessionMessageRequest extends AIRequestProviderConfig {
  studentId?: string | null;
  message: string;
  imageDataUrl?: string;
  attachments?: ChatImageAttachmentPayload[];
  locale?: Locale;
  allowFallback?: boolean;
  maxSteps?: number;
  timeoutSeconds?: number;
  agentContext?: AgentContextPayload;
}

export interface AgentSessionDetailResponse {
  session: AgentSessionItem;
  runs: AgentRunItem[];
  steps: AgentRunStepItem[];
  pendingActions: AgentPendingActionItem[];
}

export interface ConfirmAgentActionRequest {
  editedParams?: Record<string, unknown>;
  idempotencyKey?: string;
}

export interface ConfirmAgentActionResponse {
  idempotentReplay: boolean;
  action: AgentPendingActionItem;
  result: Record<string, unknown> | null;
  run: AgentRunItem;
  shouldResumeRun?: boolean;
}

export interface CancelAgentActionRequest {
  reason?: string;
}

export interface CancelAgentActionResponse {
  idempotentReplay: boolean;
  action: AgentPendingActionItem;
  run: AgentRunItem;
}

export interface AgentRunsListResponse {
  runs: AgentRunItem[];
  runningCount: number;
}

export type AgentWorkflowTemplateType =
  | "teacher_daily_missing_homework"
  | "teacher_weekly_weakness_brief"
  | "parent_weekly_growth_brief"
  | "student_weekly_review_brief"
  | "custom_prompt";

export type AgentWorkflowRunStatus =
  | "queued"
  | "running"
  | "awaiting_confirmation"
  | "completed"
  | "failed"
  | "skipped_quota"
  | "skipped_concurrency"
  | "cancelled"
  | "timed_out";

export interface AgentWorkflowTemplateInfo {
  templateType: AgentWorkflowTemplateType;
  allowedRoles: UserRole[];
  titleZh: string;
  titleEn: string;
  descriptionZh: string;
  descriptionEn: string;
  defaultCronExpr: string;
  defaultTimezone: string;
  scheduleHintZh: string;
  scheduleHintEn: string;
  requiresStudentId: boolean;
  supportsClassScope: boolean;
}

export interface AgentWorkflowItem {
  id: string;
  schoolId: string;
  userId: string;
  role: UserRole;
  studentId: string | null;
  classId: string | null;
  name: string;
  templateType: AgentWorkflowTemplateType;
  cronExpr: string;
  timezone: string;
  customPrompt: string;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastRunStatus: AgentWorkflowRunStatus | null;
  lastRunId: string | null;
  lastSessionId: string | null;
  lastErrorMessage: string | null;
  consecutiveFailures?: number;
  disabledReason?: string | null;
  disabledAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentWorkflowRunItem {
  id: string;
  workflowId: string;
  schoolId: string;
  userId: string;
  scheduledFor: string;
  triggerType: "scheduled" | "manual";
  status: AgentWorkflowRunStatus;
  sessionId: string | null;
  runId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateAgentWorkflowRequest {
  name?: string;
  templateType: AgentWorkflowTemplateType;
  cronExpr?: string;
  timezone?: string;
  studentId?: string | null;
  classId?: string | null;
  customPrompt?: string;
  enabled?: boolean;
}

export interface UpdateAgentWorkflowRequest {
  name?: string;
  cronExpr?: string;
  timezone?: string;
  studentId?: string | null;
  classId?: string | null;
  customPrompt?: string;
  enabled?: boolean;
}

export interface TriggerAgentWorkflowResponse {
  workflow: AgentWorkflowItem;
  workflowRun: AgentWorkflowRunItem;
  session: AgentSessionItem;
  run: AgentRunItem;
  lastSeq: number;
}

// ==================== Wave 1 Teacher Core Workflows ====================

export interface LessonPlanToAssignmentDraft {
  sourceLessonPlanId?: string;
  titleZh: string;
  titleEn?: string;
  descriptionZh?: string;
  descriptionEn?: string;
  subject?: string;
  textbookId?: string | null;
  chapterId?: string | null;
  knowledgePoints?: string[];
  questions: AssignmentQuestion[];
  layerFilter?: "all" | "foundation" | "standard" | "challenge";
  targetClassId?: string;
  targetClassIds?: string[];
  targetStudentIds?: string[];
  targetGroupIds?: string[];
  lockedTargetStudent?: { id: string; name: string };
  dueAt?: string;
  publishAt?: string | null;
  assignmentType?: AssignmentCategory;
  status?: "draft" | "published" | "closed";
  maxScore?: number;
}

export interface SchoolQuestionItem {
  id: string;
  schoolId: string;
  creatorUserId: string;
  creatorName?: string;
  subject: string;
  gradeLevel?: number | null;
  questionType: "single_choice" | "multiple_choice" | "true_false" | "short_answer" | "essay";
  difficulty: "easy" | "medium" | "hard";
  stem: string;
  options: string[];
  answerKey: string;
  explanation: string;
  knowledgePoints: string[];
  defaultPoints: number;
  sourceAssignmentId?: string | null;
  usageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface TeacherCommentTemplate {
  id: string;
  schoolId: string;
  teacherUserId: string;
  category: string;
  content: string;
  isPinned: boolean;
  usageCount?: number;
  sortOrder?: number;
  createdAt: string;
  updatedAt: string;
}

export interface CommentTemplateInput {
  category?: string;
  content: string;
  isPinned?: boolean;
}

export interface UpdateCommentTemplateInput {
  category?: string;
  content?: string;
  isPinned?: boolean;
}

export type RubricTemplateScope = "personal" | "school";

export interface RubricTemplateItem {
  id: string;
  schoolId: string;
  creatorUserId: string;
  creatorName?: string;
  scope: RubricTemplateScope;
  subjectCode: string;
  gradeLevel?: number | null;
  title: string;
  description: string;
  items: AssignmentRubricItem[];
  totalPoints: number;
  sourceAssignmentId?: string | null;
  usageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface RubricTemplateListFilter {
  scope?: "all" | RubricTemplateScope;
  subjectCode?: string;
  q?: string;
}

export interface CreateRubricTemplatePayload {
  scope?: RubricTemplateScope;
  subjectCode?: string;
  gradeLevel?: number | null;
  title: string;
  description?: string;
  items: AssignmentRubricItem[];
  sourceAssignmentId?: string | null;
}

export type UpdateRubricTemplatePayload = Partial<CreateRubricTemplatePayload>;

export interface CollectRubricFromAssignmentPayload {
  assignmentId: string;
  title?: string;
  description?: string;
  scope?: RubricTemplateScope;
  subjectCode?: string;
  gradeLevel?: number | null;
}

export type TeacherMessageTemplateScope = "personal" | "school";

export type TeacherMessageTemplateCategory =
  | "homework"
  | "leave"
  | "praise"
  | "activity"
  | "general";

export interface TeacherMessageTemplateItem {
  id: string;
  schoolId: string;
  creatorUserId: string;
  creatorName?: string;
  scope: TeacherMessageTemplateScope;
  category: TeacherMessageTemplateCategory;
  title: string;
  content: string;
  isPinned: boolean;
  usageCount: number;
  createdAt: string;
  updatedAt: string;
  /** True only for client-side built-in K12 starter templates */
  isDefault?: boolean;
}

export interface TeacherMessageTemplateListFilter {
  scope?: "all" | TeacherMessageTemplateScope;
  category?: "all" | TeacherMessageTemplateCategory;
  q?: string;
}

export interface CreateTeacherMessageTemplatePayload {
  scope?: TeacherMessageTemplateScope;
  category?: TeacherMessageTemplateCategory;
  title: string;
  content: string;
  isPinned?: boolean;
}

export type UpdateTeacherMessageTemplatePayload = Partial<CreateTeacherMessageTemplatePayload>;

export interface QuestionAnalyticsOptionItem {
  option: string;
  count: number;
  percent: number;
  isCorrect: boolean;
  isDistractor: boolean;
}

export interface QuestionAnalyticsItem {
  questionId: string;
  index: number;
  prompt: string;
  type: string;
  maxPoints: number;
  answeredCount: number;
  totalSubmissions: number;
  averageScore: number | null;
  scoreRate: number | null;
  correctRate?: number | null;
  lowScoreRate: number;
  answerKey?: string;
  optionDistribution?: QuestionAnalyticsOptionItem[];
  mostConfusingDistractor?: string | null;
  subjectiveErrorSummary?: string[];
}

export interface AssignmentQuestionAnalyticsResponse {
  assignmentId: string;
  classId?: string;
  titleZh: string;
  titleEn: string;
  maxScore: number;
  totalSubmissions: number;
  knowledgePoints?: string[];
  textbookId?: string | null;
  chapterId?: string | null;
  questions: QuestionAnalyticsItem[];
}

// ==================== 全班错题聚合分析与结构化补救上下文 ====================

export interface RemediationMistakeItem {
  id?: string;
  questionIndex?: number;
  knowledgePoint?: string;
  prompt: string;
  scoreRate?: number | null;
  mostConfusingDistractor?: string | null;
  errorReasons?: string[];
  studentCount?: number;
  mistakeCount?: number;
}

export interface RemediationLessonContext {
  topic: string;
  classId?: string;
  textbookId?: string | null;
  chapterId?: string | null;
  subject?: string;
  sourceAssignmentId?: string;
  sourceLabel?: string;
  knowledgePoints?: string[];
  frequentMistakes?: RemediationMistakeItem[];
}

export interface ClassMistakeKnowledgeGroup {
  knowledgePoint: string;
  subject: string;
  mistakeCount: number;
  studentCount: number;
  studentRatio: number;
  textbookId?: string | null;
  textbookTitleZh?: string | null;
  textbookTitleEn?: string | null;
  chapterId?: string | null;
  chapterTitleZh?: string | null;
  chapterTitleEn?: string | null;
  topErrorReasons: string[];
  sampleQuestion: string;
  studentIds: string[];
}

export interface ClassFrequentMistakeItem {
  id: string;
  knowledgePoint: string;
  subject: string;
  questionText: string;
  correctAnswer?: string;
  errorReasons: string[];
  mistakeCount: number;
  studentCount: number;
  studentRatio: number;
  difficulty: "easy" | "medium" | "hard" | string;
  textbookId?: string | null;
  textbookTitleZh?: string | null;
  textbookTitleEn?: string | null;
  chapterId?: string | null;
  chapterTitleZh?: string | null;
  chapterTitleEn?: string | null;
  latestAt: string;
  studentIds: string[];
}

export interface ClassWeakKnowledgeNode {
  nodeId: string;
  nameZh: string;
  nameEn: string;
  subjectCode: string;
  avgPKnow: number;
  studentCount: number;
  weakStudentCount: number;
  masteryBand: "weak" | "developing" | "proficient" | string;
  textbookId?: string | null;
  chapterId?: string | null;
}

export interface ClassMistakesAnalyticsResponse {
  classId: string;
  className: string;
  classNameEn: string;
  classSubject: string;
  totalStudents: number;
  totalUnmasteredMistakes: number;
  affectedStudents: number;
  knowledgeGroups: ClassMistakeKnowledgeGroup[];
  frequentMistakes: ClassFrequentMistakeItem[];
  weakNodes: ClassWeakKnowledgeNode[];
  generatedAt: string;
}

export interface StudentProfile360ScoreItem {
  assignmentId: string;
  titleZh: string;
  titleEn: string;
  assignmentType: AssignmentCategory;
  dueAt: string;
  maxScore: number;
  status: SubmissionStatus | string;
  /** 后端 360° 画像接口标准字段 */
  studentScore?: number | null;
  studentPercent?: number | null;
  classAvgScore?: number | null;
  classAvgPercent?: number | null;
  /** 兼容历史别名字段 */
  score?: number | null;
  scorePercent?: number | null;
  classAveragePercent?: number | null;
}

export interface StudentProfile360MistakeItem {
  id: string;
  subject: string;
  knowledgePoint: string;
  questionText: string;
  errorReason: string;
  masteryStatus: string;
  reviewCount: number;
  createdAt: string;
}

export interface StudentProfile360WeakNode {
  id: string;
  titleZh: string;
  titleEn?: string;
  nameZh?: string;
  nameEn?: string;
  subjectCode: string;
  pKnow: number;
  masteryBand: string;
  weakPrerequisites?: string[];
}

export interface StudentProfile360LinkedParent {
  parentUserId: string;
  displayName: string;
  displayNameEn?: string;
  email?: string;
  relationship: string;
}

export interface StudentProfile360BehaviorLog {
  id: string;
  labelZh: string;
  labelEn?: string;
  category: BehaviorCategory;
  delta: number;
  comment?: string;
  teacherName?: string;
  teacherNameEn?: string;
  createdAt: string;
  encouragementCount?: number;
  flowerCount?: number;
  heartCount?: number;
  clapCount?: number;
  hasParentNote?: boolean;
}

export interface StudentProfile360Behavior {
  totalPoints: number;
  positiveCount: number;
  needsWorkCount: number;
  recentLogs: StudentProfile360BehaviorLog[];
}

export interface StudentProfile360WeeklyChecklistLoopback {
  hasWeeklyReport: boolean;
  weekStart: string;
  weekEnd: string;
  completedCount: number;
  totalCount: number;
  completionRate: number;
}

export interface StudentProfile360EncouragementsLoopback {
  windowDays: number;
  totalCount: number;
  flowerCount: number;
  heartCount: number;
  clapCount: number;
  notedCount: number;
  activeParentCount: number;
}

export interface StudentProfile360HomeSchoolLoopback {
  hasLinkedParent: boolean;
  weeklyChecklist: StudentProfile360WeeklyChecklistLoopback;
  recentEncouragements: StudentProfile360EncouragementsLoopback;
}

export interface StudentProfile360AttendanceRecord {
  recordDate: string;
  status: string;
  noteZh?: string;
  noteEn?: string;
}

export interface StudentProfile360Response {
  classId: string;
  className: string;
  classNameEn?: string;
  classSubject?: string;
  student: {
    studentId: string;
    displayName: string;
    displayNameEn?: string;
    email?: string;
  };
  recentScores: StudentProfile360ScoreItem[];
  attendance: {
    summary: Record<string, number>;
    recent: StudentProfile360AttendanceRecord[];
  };
  behavior?: StudentProfile360Behavior;
  homeSchoolLoopback?: StudentProfile360HomeSchoolLoopback | null;
  mistakes: StudentProfile360MistakeItem[];
  knowledgeGraph?: {
    summary?: Record<string, unknown> | null;
    weakNodes: StudentProfile360WeakNode[];
  };
  linkedParents: Array<
    Partial<StudentProfile360LinkedParent> & {
      parentId?: string;
      displayName: string;
      displayNameEn?: string;
      email?: string;
      relationship?: string;
      canMessage?: boolean;
    }
  >;
  hasLinkedParent: boolean;
}

export interface TranslateMessageResponse {
  messageId: string;
  targetLocale: Locale;
  translatedText: string;
  cached: boolean;
  provider?: string;
}

// ==================== Parent Conference & Office Hours Booking ====================

export type ParentConferenceEventType = "conference" | "office_hours";
export type ParentConferenceEventStatus = "open" | "closed" | "cancelled";
export type ParentConferenceSlotAvailability = "available" | "full" | "booked_by_me" | "cancelled";

export interface ParentConferenceEvent {
  id: string;
  schoolId: string;
  classId: string;
  className: string;
  classNameEn: string;
  teacherUserId: string;
  teacherName: string;
  teacherNameEn: string;
  title: string;
  description: string;
  eventType: ParentConferenceEventType;
  eventDate: string;
  startTime: string;
  endTime: string;
  slotDurationMinutes: number;
  slotCapacity: number;
  location: string;
  meetingLink: string;
  status: ParentConferenceEventStatus;
  changeDeadlineAt?: string | null;
  remindBeforeMinutes: number;
  lastRemindedAt?: string | null;
  totalSlots: number;
  openSlots: number;
  totalCapacity: number;
  bookedCount: number;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface GeneratedConferenceSlot {
  slotIndex: number;
  startAt: string;
  endAt: string;
  startTime: string;
  endTime: string;
  capacity: number;
}

export interface ConferenceSlotPreviewRequest {
  classId: string;
  eventDate: string;
  startTime: string;
  endTime: string;
  slotDurationMinutes: 10 | 15 | 20 | 30;
  slotCapacity: number;
}

export interface ConferenceSlotPreviewResponse {
  eventDate: string;
  dayOfWeek: string;
  slots: GeneratedConferenceSlot[];
  conflicts: TimetableConflict[];
}

export interface CreateConferenceEventRequest {
  classId: string;
  title: string;
  description?: string;
  eventType?: ParentConferenceEventType;
  eventDate: string;
  startTime: string;
  endTime: string;
  slotDurationMinutes: 10 | 15 | 20 | 30;
  slotCapacity?: number;
  location?: string;
  meetingLink?: string;
  changeDeadlineAt?: string | null;
  remindBeforeMinutes?: number;
}

export interface UpdateConferenceEventRequest {
  title?: string;
  description?: string;
  location?: string;
  meetingLink?: string;
  status?: ParentConferenceEventStatus;
  changeDeadlineAt?: string | null;
  remindBeforeMinutes?: number;
}

export interface TeacherConferenceSlotBooking {
  bookingId: string;
  slotId: string;
  startTime: string;
  endTime: string;
  studentId: string;
  studentName: string;
  studentNameEn: string;
  parentId: string;
  parentName: string;
  parentNameEn: string;
  note: string;
  bookedAt: string;
}

export interface TeacherConferenceSlot {
  id: string;
  eventId: string;
  slotIndex: number;
  startAt: string;
  endAt: string;
  startTime: string;
  endTime: string;
  capacity: number;
  bookedCount: number;
  remaining: number;
  status: "open" | "cancelled";
  cancelReason?: string;
  bookings: TeacherConferenceSlotBooking[];
}

export interface UnbookedConferenceStudent {
  studentId: string;
  studentName: string;
  studentNameEn: string;
  parentIds: string[];
  parentNames: string[];
}

export interface TeacherConferenceDetailResponse {
  event: ParentConferenceEvent;
  slots: TeacherConferenceSlot[];
  bookedStudents: TeacherConferenceSlotBooking[];
  unbookedStudents: UnbookedConferenceStudent[];
}

export interface ParentConferenceSlotView {
  id: string;
  eventId: string;
  slotIndex: number;
  startAt: string;
  endAt: string;
  startTime: string;
  endTime: string;
  capacity: number;
  bookedCount: number;
  remaining: number;
  status: "open" | "cancelled";
  availability: ParentConferenceSlotAvailability;
  isBookedByMe: boolean;
}

export interface ParentConferenceMyBooking {
  id: string;
  eventId: string;
  slotId: string;
  studentId: string;
  startAt: string;
  endAt: string;
  startTime: string;
  endTime: string;
  note: string;
  status: string;
  canModify: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ParentConferenceEventView {
  event: ParentConferenceEvent;
  slots: ParentConferenceSlotView[];
  myBooking?: ParentConferenceMyBooking | null;
}



