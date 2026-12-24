import type { AuthUser, Locale, UserRole } from "../../../shared/types";
import type { AuthService } from "../../auth/service";
import type { TriEduRepository } from "../../db/repository";
import type { DocumentLibraryService } from "../../services/document-library";
import type { KnowledgeOerService } from "../../services/knowledge-oer";
import type { NotificationService } from "../../services/notification-service";
import type { ParentCompanionHubService } from "../../services/parent-companion-hub";
import type { StudentLearningHubService } from "../../services/student-learning-hub";
import type { TeacherWorkbenchService } from "../../services/teacher-workbench";
import type { TextbookCurriculumService } from "../../services/textbook-curriculum";

export type AgentToolRiskLevel = "read" | "write" | "high_risk";

export type AgentToolCategory =
  | "timetable_announcement"
  | "assignment_grading"
  | "attendance_leave"
  | "student_learning"
  | "home_school"
  | "knowledge_courseware";

export type JsonSchemaPrimitiveType =
  | "object"
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "array";

export interface JsonSchema {
  type?: JsonSchemaPrimitiveType;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: readonly string[];
  items?: JsonSchema;
  enum?: readonly (string | number | boolean)[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  pattern?: string;
  minItems?: number;
  maxItems?: number;
  additionalProperties?: boolean | JsonSchema;
  default?: unknown;
}

export interface SchemaValidationIssue {
  path: string;
  message: string;
  keyword: string;
}

export interface SchemaValidationSuccess<T = Record<string, unknown>> {
  ok: true;
  value: T;
}

export interface SchemaValidationFailure {
  ok: false;
  code: "VALIDATION_ERROR";
  message: string;
  errors: SchemaValidationIssue[];
}

export type SchemaValidationResult<T = Record<string, unknown>> =
  | SchemaValidationSuccess<T>
  | SchemaValidationFailure;

export type AgentResultCardType =
  | "timetable"
  | "announcement"
  | "assignment"
  | "grading"
  | "attendance"
  | "leave_request"
  | "learning_hub"
  | "mistake_review"
  | "companion_overview"
  | "message"
  | "notification"
  | "knowledge_graph"
  | "textbook"
  | "courseware"
  | "confirmation"
  | "error";

export type AgentResultCardStatus = "ok" | "pending_confirmation" | "error";

export interface AgentResultCardMetric {
  label: string;
  value: string | number;
  unit?: string;
  tone?: "default" | "success" | "warning" | "danger";
}

export interface AgentResultCardItem {
  id?: string;
  title: string;
  subtitle?: string;
  badge?: string;
  meta?: Record<string, string | number | boolean | null | undefined>;
}

export interface AgentResultCardAction {
  id: string;
  label: string;
  kind: "confirm" | "cancel" | "navigate" | "retry" | "custom";
  payload?: Record<string, unknown>;
}

export interface AgentResultCard {
  cardType: AgentResultCardType;
  title: string;
  summary: string;
  status: AgentResultCardStatus;
  riskLevel: AgentToolRiskLevel;
  metrics?: AgentResultCardMetric[];
  items?: AgentResultCardItem[];
  actions?: AgentResultCardAction[];
  auditId: string;
  truncated?: boolean;
  totalCount?: number;
  errorCode?: string;
  validationErrors?: SchemaValidationIssue[];
  confirmationToken?: string;
}

export interface AgentToolAuditRecord {
  auditId: string;
  toolName: string;
  category: AgentToolCategory | "unknown";
  userId: string;
  userRole: UserRole | "anonymous";
  schoolId: string;
  riskLevel: AgentToolRiskLevel;
  status: AgentResultCardStatus;
  confirmed: boolean;
  durationMs: number;
  timestamp: string;
  errorCode?: string;
  summary: string;
}

export interface AgentToolServices {
  db?: D1Database;
  bucket?: R2Bucket;
  authService: AuthService;
  repository: TriEduRepository;
  teacherWorkbench: TeacherWorkbenchService;
  studentLearningHub: StudentLearningHubService;
  parentCompanionHub: ParentCompanionHubService;
  textbookCurriculum: TextbookCurriculumService;
  documentLibrary: DocumentLibraryService;
  knowledgeOer: KnowledgeOerService;
  notificationService: NotificationService;
}

export interface AgentToolExecutionContext {
  user: AuthUser;
  db?: D1Database;
  bucket?: R2Bucket;
  services: AgentToolServices;
  confirmed: boolean;
  confirmationToken?: string;
  locale: Locale;
  requestId?: string;
  maxListItems: number;
  auditSink?: (record: AgentToolAuditRecord) => void | Promise<void>;
}

export interface AgentToolExecuteOptions {
  user: AuthUser | null | undefined;
  db?: D1Database;
  bucket?: R2Bucket;
  services?: AgentToolServices;
  confirmed?: boolean;
  confirmationToken?: string;
  locale?: Locale;
  requestId?: string;
  maxListItems?: number;
  auditSink?: (record: AgentToolAuditRecord) => void | Promise<void>;
}

export interface AgentToolConfirmationPreview {
  title: string;
  summary: string;
  metrics?: AgentResultCardMetric[];
  items?: AgentResultCardItem[];
}

export interface AgentToolHandlerResult {
  cardType: Exclude<AgentResultCardType, "confirmation" | "error">;
  title: string;
  summary: string;
  metrics?: AgentResultCardMetric[];
  items?: AgentResultCardItem[];
  actions?: AgentResultCardAction[];
  totalCount?: number;
  truncated?: boolean;
  llmSummary?: string;
  data?: unknown;
}

export interface AgentToolDefinition<TInput = Record<string, unknown>> {
  name: string;
  description: string;
  category: AgentToolCategory;
  allowedRoles: readonly UserRole[];
  riskLevel: AgentToolRiskLevel;
  inputSchema: JsonSchema;
  requiresConfirmation?: boolean;
  guard?: (input: TInput, ctx: AgentToolExecutionContext) => Promise<void> | void;
  buildConfirmationPreview?: (
    input: TInput,
    ctx: AgentToolExecutionContext,
  ) => Promise<AgentToolConfirmationPreview> | AgentToolConfirmationPreview;
  execute: (input: TInput, ctx: AgentToolExecutionContext) => Promise<AgentToolHandlerResult>;
}

export interface AgentFunctionCallingTool {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: JsonSchema;
  };
  category: AgentToolCategory;
  riskLevel: AgentToolRiskLevel;
  requiresConfirmation: boolean;
}

export interface AgentToolExecutionResult {
  ok: boolean;
  toolName: string;
  status: AgentResultCardStatus;
  card: AgentResultCard;
  llmSummary: string;
  data?: unknown;
  audit: AgentToolAuditRecord;
}
