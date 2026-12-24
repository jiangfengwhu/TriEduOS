/**
 * Single source of truth for all TriEduOS API & client error codes.
 * Any new backend error code must be added here and translated in both
 * `src/client/i18n/dictionaries/zh-CN.ts` and `src/client/i18n/dictionaries/en.ts`.
 */
export const API_ERROR_CODES = [
  // Client / generic fallbacks
  "GENERIC",
  "NETWORK_ERROR",
  "EXPIRED_CODE",
  // Auth & security
  "INVALID_JSON",
  "INVALID_EMAIL",
  "WEAK_PASSWORD",
  "INVALID_NAME",
  "INVALID_ROLE",
  "EMAIL_EXISTS",
  "MISSING_CREDENTIALS",
  "INVALID_CREDENTIALS",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "VALIDATION_ERROR",
  "DEMO_ACCOUNT_RESTRICTED",
  "DEMO_ACCOUNT_READONLY",
  "INVALID_RESET_TOKEN",
  "EXPIRED_RESET_TOKEN",
  "INVALID_CURRENT_PASSWORD",
  "RATE_LIMITED",
  "INTERNAL_ERROR",
  // Class invite & parent link codes
  "INVALID_CODE",
  "INVALID_INVITE_CODE",
  "INVITE_EXPIRED",
  "INVITE_LIMIT_REACHED",
  "INVALID_LINK_CODE",
  "STUDENT_NOT_FOUND",
  "STUDENT_NOT_IN_CLASS",
  "CLASS_NOT_FOUND",
  // Assignments, grading & attendance
  "INVALID_SCORE",
  "INVALID_RUBRIC_SCORE",
  "ASSIGNMENT_NOT_OPEN",
  "ALREADY_GRADED",
  "CANNOT_UNSUBMIT",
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
  "INVALID_MESSAGES",
  "INVALID_PROVIDER",
  // File upload / R2 storage
  "UNSUPPORTED_MEDIA_TYPE",
  "UPLOAD_ERROR",
  "INVALID_FORM_DATA",
  "MISSING_KEY",
  // Knowledge graph & OER compliance
  "DAG_CYCLE_DETECTED",
  "LICENSE_COMPLIANCE_REJECTED",
  // Database
  "DB_UNAVAILABLE",
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export const API_ERROR_CODE_SET: ReadonlySet<string> = new Set<string>(API_ERROR_CODES);
