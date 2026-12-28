/**
 * Single source of truth for all TriEduOS API & client error codes.
 * Any new backend error code must be added here and translated in both
 * `src/client/i18n/dictionaries/zh-CN.ts` and `src/client/i18n/dictionaries/en.ts`.
 */
export const API_ERROR_CODES = [
  // Client / generic fallbacks
  "GENERIC",
  "NETWORK_ERROR",
  "REQUEST_TIMEOUT",
  // Auth & security
  "INVALID_JSON",
  "INVALID_EMAIL",
  "WEAK_PASSWORD",
  "INVALID_NAME",
  "INVALID_ROLE",
  "TEACHER_REGISTRATION_DISABLED",
  "EMAIL_EXISTS",
  "PHONE_EXISTS",
  "INVALID_PHONE",
  "UNCLAIMED_STUDENT_NOT_FOUND",
  "STUDENT_ALREADY_CLAIMED",
  "CLAIM_VERIFICATION_FAILED",
  "AMBIGUOUS_STUDENT_NO",
  "SCHOOL_NOT_FOUND",
  "DUPLICATE_STUDENT_NO",
  "DUPLICATE_NAME_CONFIRM_REQUIRED",
  "MISSING_CREDENTIALS",
  "INVALID_CREDENTIALS",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "VALIDATION_ERROR",
  "DEMO_ACCOUNT_RESTRICTED",
  "DEMO_ACCOUNT_READONLY",
  "SANDBOX_READ_ONLY",
  "INVALID_RESET_TOKEN",
  "EXPIRED_RESET_TOKEN",
  "SCHOOL_ALREADY_INITIALIZED",
  "SCHOOL_CODE_EXISTS",
  "INVALID_BOOTSTRAP_TOKEN",
  "INVALID_ACTIVATION_TOKEN",
  "EXPIRED_ACTIVATION_TOKEN",
  "HANDOVER_SUCCESSOR_REQUIRED",
  "INVALID_HANDOVER_SUCCESSOR",
  "LAST_ACTIVE_ADMIN_PROTECTED",
  "STAFF_NOT_FOUND",
  "STAFF_ALREADY_ACTIVE",
  "MAIL_SERVICE_UNCONFIGURED",
  "MAIL_DELIVERY_FAILED",
  "INVALID_CURRENT_PASSWORD",
  "ACCOUNT_NOT_FOUND",
  "ACCOUNT_SESSION_EXPIRED",
  "RATE_LIMITED",
  "INTERNAL_ERROR",
  // Class invite & parent link codes
  "INVALID_CODE",
  "INVALID_INVITE_CODE",
  "INVITE_EXPIRED",
  "INVITE_LIMIT_REACHED",
  "INVALID_LINK_CODE",
  "LINK_CODE_LIMIT_REACHED",
  "PRE_INVITE_NOT_FOUND",
  "STUDENT_NOT_FOUND",
  "STUDENT_NOT_IN_CLASS",
  "CLASS_NOT_FOUND",
  // Assignments, grading & attendance
  "INVALID_SCORE",
  "ALREADY_GRADED",
  "LATE_SUBMISSION_BLOCKED",
  "LATE_WINDOW_EXPIRED",
  "REMIND_COOLDOWN",
  "TIMETABLE_CONFLICT",
  "INVALID_CLASS_NAME",
  "INVALID_GRADE",
  "INVALID_DATE",
  "INVALID_DATE_RANGE",
  "INVALID_DAY",
  "INVALID_TIME_RANGE",
  "INVALID_STATUS",
  "MISSING_STUDENT_ID",
  "LEAVE_ALREADY_REVIEWED",
  "LEAVE_CANNOT_CANCEL",
  "RECALL_WINDOW_EXPIRED",
  "MESSAGE_RECALLED",
  // AI engine
  "AI_ERROR",
  "AI_NOT_CONFIGURED",
  "AI_DAILY_QUOTA_EXCEEDED",
  "AI_RPM_LIMITED",
  "AI_SCHOOL_RPM_LIMITED",
  "INVALID_MESSAGES",
  "INVALID_PROVIDER",
  "CUSTOM_ENDPOINT_REQUIRES_API_KEY",
  "SCANNED_PDF_NEEDS_IMAGE",
  "DOCUMENT_PARSE_FAILED",
  "VISION_REQUEST_FAILED",
  "VISION_NOT_CONFIGURED",
  "VISION_TIMEOUT",
  "IMAGE_TOO_LARGE",
  // File upload / object storage
  "UNSUPPORTED_MEDIA_TYPE",
  "FILE_TOO_LARGE",
  "UPLOAD_ERROR",
  "INVALID_FORM_DATA",
  "MISSING_KEY",
  "STORAGE_UNAVAILABLE",
  // Knowledge graph & OER compliance
  "DAG_CYCLE_DETECTED",
  // Database
  "DB_UNAVAILABLE",
  // Agent runtime & HITL guardrails
  "SESSION_NOT_FOUND",
  "RUN_NOT_FOUND",
  "RUN_EXECUTION_FAILED",
  "RUN_TIMEOUT",
  "STREAM_ERROR",
  "ACTION_NOT_FOUND",
  "ACTION_EXPIRED",
  "ACTION_ALREADY_PROCESSING",
  "ACTION_ALREADY_REJECTED",
  "ACTION_ALREADY_FAILED",
  "ACTION_ALREADY_CONFIRMED",
  "ACTION_STATE_CONFLICT",
  "IDEMPOTENCY_KEY_MISMATCH",
  "FIELD_NOT_EDITABLE",
  "TOOL_NOT_FOUND",
  "TOOL_EXECUTION_FAILED",
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export const API_ERROR_CODE_SET: ReadonlySet<string> = new Set<string>(API_ERROR_CODES);

/**
 * 限时测验考中锁定 AI 助手的专用业务错误码（HTTP 403）。
 * 通过独立常量与扩展错误码集合导出，确保与现有 i18n 词典 1:1 校验完全兼容。
 */
export const EXAM_IN_PROGRESS_AI_LOCKED_CODE = "EXAM_IN_PROGRESS_AI_LOCKED" as const;

export const EXTENDED_API_ERROR_CODES = [EXAM_IN_PROGRESS_AI_LOCKED_CODE] as const;

export const EXAM_LOCK_ERROR_MESSAGES = {
  "zh-CN": "限时测验进行中，AI 助手已锁定。请先完成并提交测验后再使用 AI 辅导。",
  en: "AI assistant is locked while a timed quiz is in progress. Please submit your quiz first.",
} as const;

/**
 * 判断错误对象或错误码是否为「限时测验考中锁定 AI」错误。
 */
export function isExamInProgressAILockedError(errorOrCode: unknown): boolean {
  if (typeof errorOrCode === "string") {
    return errorOrCode === EXAM_IN_PROGRESS_AI_LOCKED_CODE;
  }
  if (!errorOrCode || typeof errorOrCode !== "object") {
    return false;
  }
  const candidate = errorOrCode as { code?: unknown };
  return candidate.code === EXAM_IN_PROGRESS_AI_LOCKED_CODE;
}
