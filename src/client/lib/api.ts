import type {
  ActiveSessionsResponse,
  AuthUser,
  OAuthProvidersResponse,
  OerQuestionItem,
  OerQuestionsQuery,
  UserIdentitiesResponse,
  AgentCardPreviewEvent,
  AgentCitationItem,
  AgentContextPayload,
  AgentPendingActionItem,
  AgentPendingActionStatus,
  AgentResultCard,
  AgentRunDetailResponse,
  AgentRunItem,
  AgentRunsListResponse,
  AgentRunSteeredEvent,
  AgentRunStepItem,
  AgentSessionDetailResponse,
  AgentSessionItem,
  AgentSessionQueueItem,
  AgentSessionQueueResponse,
  AgentSteerRunRequest,
  AgentSteerRunResponse,
  EnqueueAgentSessionMessageRequest,
  AgentWorkflowItem,
  AgentWorkflowRunItem,
  AgentWorkflowTemplateInfo,
  CreateAgentWorkflowRequest,
  TriggerAgentWorkflowResponse,
  UpdateAgentWorkflowRequest,
  AIChatRequest,
  AIChatResponse,
  AIGradeSuggestion,
  AIInlinePolishRequest,
  AIRequestProviderConfig,
  AITestConnectionRequest,
  AITestConnectionResponse,
  AnnouncementFormInput,
  AnnouncementFormSubmissionItem,
  AnnouncementFormSummaryResponse,
  AnnouncementItem,
  AnnouncementReceiptsResponse,
  CopyTimetableDayRequest,
  CopyTimetableDayResponse,
  SwapTimetableSlotsRequest,
  SwapTimetableSlotsResponse,
  AssignmentItem,
  AssignmentExtensionsResponse,
  AssignmentQuestion,
  AssignmentQuestionAnalyticsResponse,
  RevokeAssignmentExtensionsResponse,
  UpsertAssignmentExtensionsPayload,
  UpsertAssignmentExtensionsResponse,
  AvailableTeachersResponse,
  ClassMistakesAnalyticsResponse,
  TimetableHandoverPackResponse,
  AuthRecoveryStatusResponse,
  AuthSessionResponse,
  LogoutAccountResponse,
  RemoveAccountResponse,
  SavedAccountsResponse,
  SwitchAccountResponse,
  AwardBehaviorRequest,
  BadgeSummaryResponse,
  BatchGradeAssignmentColumnPayload,
  BatchGradeAssignmentColumnResponse,
  BatchImportClassStudentsRequest,
  BatchImportClassStudentsResponse,
  BatchParentLinksResponse,
  BehaviorLog,
  BehaviorRule,
  BulkAttendanceRequest,
  CreateBehaviorRuleRequest,
  CancelAgentActionRequest,
  CancelAgentActionResponse,
  ChapterProgressStatus,
  ClassAttendanceResponse,
  ClassBehaviorSummaryResponse,
  ClassInviteCodeInfo,
  ClassStudentSummary,
  ClassStudyGroup,
  CloudSubmissionDraft,
  WorkbenchTextbookItem,
  CloneAssignmentRequest,
  CollectRubricFromAssignmentPayload,
  CommentTemplateInput,
  ConferenceSlotPreviewRequest,
  ConferenceSlotPreviewResponse,
  CreateConferenceEventRequest,
  CreateRubricTemplatePayload,
  CreateTimetableOverrideRequest,
  RespondTimetableHandoverRequest,
  SubmitTimetableHandoverFeedbackRequest,
  SwapTimetableDateOverridesRequest,
  SwapTimetableDateOverridesResponse,
  ParentConferenceEvent,
  ParentConferenceEventView,
  ParentConferenceMyBooking,
  TeacherConferenceDetailResponse,
  TimetableConflict,
  UpdateConferenceEventRequest,
  CreateParentEncouragementRequest,
  ParentEncouragementMutationResponse,
  StudentEncouragementsResponse,
  SchoolTeacherOption,
  TimetableDateOverride,
  StudyGroupUpsertRequest,
  ConfirmAgentActionRequest,
  ConfirmAgentActionResponse,
  CreateAgentRunRequest,
  CreateAgentRunResponse,
  CreateAssignmentRequest,
  CreateCustomTextbookRequest,
  CreateCustomTextbookResponse,
  CreateDocumentAnnotationRequest,
  UpdateDocumentAnnotationRequest,
  UpdateTextbookChaptersRequest,
  UpdateTextbookChaptersResponse,
  CreateLeaveRequestInput,
  CreateLessonPlanRequest,
  CreateMistakeRequest,
  CreateTimetableSlotRequest,
  CreateTutorSessionRequest,
  DueMistakesResponse,
  FsrsRating,
  GenerateAssignmentAIRequest,
  GenerateAssignmentAIResponse,
  ParseExamResponse,
  GenerateLessonPlanRequest,
  GenerateLessonPlanResponse,
  GenerateParentWeeklyReportRequest,
  UpdateParentWeeklyReportRequest,
  GradebookCsvImportCommitResponse,
  GradebookCsvImportPayload,
  GradebookCsvImportPreview,
  GradebookResponse,
  GradebookWeightConfig,
  GradebookWeightMissingPolicy,
  ReleaseAssignmentGradesResponse,
  SubmissionVersionItem,
  UpsertGradebookCellPayload,
  UpsertGradebookCellResponse,
  HomeSchoolThreadMessage,
  ImportMistakeFromSubmissionRequest,
  ImportMistakeResponse,
  K12Stage,
  KnowledgeGraphResponse,
  LeaveRequest,
  CloneLessonPlanRequest,
  LessonPlanItem,
  LessonPlanPacingResponse,
  LessonPlanScope,
  LinkedChildSummary,
  Locale,
  MistakeNotebookItem,
  MistakeReviewStats,
  ReviewMistakeResponse,
  UndoReviewMistakeRequest,
  NotificationItem,
  NotificationListResponse,
  NotificationPreferences,
  ParentWeeklyEmailSummaryPreviewResponse,
  SendTestParentWeeklyEmailSummaryResponse,
  ParentChildHubResponse,
  ReviewLeaveRequestInput,
  ReviewLeaveRequestResponse,
  RubricTemplateItem,
  RubricTemplateListFilter,
  TeacherMessageTemplateItem,
  TeacherMessageTemplateListFilter,
  CreateTeacherMessageTemplatePayload,
  UpdateTeacherMessageTemplatePayload,
  UpdateCommentTemplateInput,
  UpdateRubricTemplatePayload,
  UpdateNotificationPreferencesRequest,
  ParentThreadsResponse,
  ParentUnreadSummaryResponse,
  ParentWeeklyReportItem,
  PracticeAnswerResult,
  PracticeQuestionItem,
  GradeReleaseStatus,
  QuestionScoreItem,
  QuizAnswerItem,
  SubmissionStatus,
  RegisterParseDocumentRequest,
  RemindAnnouncementUnreadResponse,
  RemindMissingSubmissionsResponse,
  RubricScoreItem,
  SchoolClassSummary,
  SchoolQuestionItem,
  SchoolSystem,
  SendHomeSchoolThreadMessageRequest,
  SendTutorMessageRequest,
  SendTutorMessageResponse,
  StartAssignmentResponse,
  StorageObjectSummary,
  StudentChapterProgressItem,
  StudentHubResponse,
  StudentPasswordResetTokenResponse,
  StudentProfile360Response,
  ResetClassStudentPasswordResponse,
  StudentProgressResponse,
  StudentSubmitAssignmentRequest,
  TextbookAnnotationItem,
  TextbookDocumentDetailResponse,
  TextbookProgressResponse,
  SubmissionItem,
  TeacherCommentTemplate,
  TeacherThreadsResponse,
  TextbookCatalogFacets,
  TextbookDetailResponse,
  TextbookSummary,
  ThreadMessagesResponse,
  TimetableBulkSaveRequest,
  TimetableBulkSaveResponse,
  TimetableSlot,
  TranslateMessageResponse,
  TutorSessionDetail,
  TutorSessionItem,
  UpdateAnnouncementRequest,
  UpdateAssignmentRequest,
  UpdateClassInviteCodeRequest,
  UpdateLessonPlanRequest,
  UpdateMistakeRequest,
  UpdateTimetableSlotRequest,
  WorkspaceDashboardResponse,
  WorkspaceRole,
} from "../../shared/types";
import type { StorageCategory } from "../../shared/upload-rules";
import { readSSEStream } from "../core/sse";
import { getCurrentDictionary, getCurrentLocale } from "../i18n/context";
import { createAbortError, isAbortError } from "./abort";
import {
  API_BASE,
  handleUnauthorizedResponse,
  hasSessionRecoveryCoordinator,
  isAwaitingSessionReauth,
  isBackgroundPollingPaused,
  notifyUnauthorized,
  requestInPlaceReauth,
  resetSessionRecoveryState,
  resolveSessionReauth,
  setSessionRecoveryCoordinator,
  setSessionRefreshExecutor,
  setUnauthorizedHandler,
  type SessionRecoveryCoordinator,
  type SessionRecoveryOutcome,
  type UnauthorizedContext,
} from "./api-config";
import { recordLastApiRequestId } from "./diagnostics-context";
import { resolveLocalizedApiErrorMessage } from "./error-localization";
import { reportApiError } from "./errorReporter";
import {
  generateIdempotencyKey,
  OfflineQueuedError,
  offlineWriteQueue,
  type OfflineQueueRequestOptions,
} from "./offline-queue";

export {
  API_BASE,
  isAwaitingSessionReauth,
  isBackgroundPollingPaused,
  requestInPlaceReauth,
  resetSessionRecoveryState,
  resolveSessionReauth,
  setSessionRecoveryCoordinator,
  setSessionRefreshExecutor,
  setUnauthorizedHandler,
  type SessionRecoveryCoordinator,
  type SessionRecoveryOutcome,
  type UnauthorizedContext,
};

export interface RefreshSessionResponse {
  user: AuthUser;
  expiresAt: string;
  absoluteExpiresAt?: string;
  extended?: boolean;
}

export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
export const DEFAULT_UPLOAD_TIMEOUT_MS = 120_000;
export const DEFAULT_GET_MAX_RETRIES = 2;
export const DEFAULT_RETRY_BASE_DELAY_MS = 300;
const RETRYABLE_GET_STATUSES = new Set([502, 503, 504]);

export interface RequestJsonInit extends RequestInit {
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  offlineQueue?: OfflineQueueRequestOptions;
  /** Marks background polling requests (e.g. badge counts) so 401s pause polling instead of queuing retries. */
  background?: boolean;
}

function sleepWithAbort(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

export function parseErrorPayload(
  text: string,
  fallbackMessage: string,
): {
  message: string;
  code?: string;
  details?: Record<string, unknown>;
} {
  let message = text || fallbackMessage;
  let code: string | undefined;
  let details: Record<string, unknown> | undefined;
  try {
    const parsed = JSON.parse(text) as {
      error?: string | { code?: string; message?: string; [key: string]: unknown };
      message?: string;
      code?: string;
    };
    if (typeof parsed.error === "string" && parsed.error.trim()) {
      message = parsed.error;
      code = parsed.code;
    } else if (parsed.error && typeof parsed.error === "object" && parsed.error.message) {
      message = parsed.error.message;
      code = parsed.error.code;
      details = parsed.error;
    } else if (typeof parsed.message === "string" && parsed.message.trim()) {
      message = parsed.message;
      code = parsed.code;
    }
  } catch {
    // keep raw text
  }
  return { message, code, details };
}

const UNAUTHORIZED_EXCLUDED_PATHS = [
  "/auth/login",
  "/auth/refresh",
  "/auth/register",
  "/auth/me",
  "/auth/session",
  "/auth/recovery-status",
  "/auth/forgot-password",
  "/auth/reset-password",
  "/auth/change-password",
  "/auth/accounts/switch",
  "/auth/accounts",
];

function isUnauthorizedExcludedPath(
  path: string,
  excludedPaths: readonly string[] = UNAUTHORIZED_EXCLUDED_PATHS,
): boolean {
  return excludedPaths.some(
    (excluded) => path === excluded || path.startsWith(`${excluded}?`),
  );
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: Record<string, unknown>;
  readonly requestId?: string;
  readonly rawMessage: string;

  constructor(
    status: number,
    message: string,
    code?: string,
    details?: Record<string, unknown>,
    requestId?: string,
    rawMessage?: string,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
    this.rawMessage = rawMessage ?? message;
  }
}

function createLocalizedApiError(params: {
  status: number;
  rawMessage: string;
  code?: string;
  details?: Record<string, unknown>;
  requestId?: string;
  isNetworkError?: boolean;
}): ApiError {
  const dictionary = getCurrentDictionary();
  const locale = getCurrentLocale();
  const localizedMessage = resolveLocalizedApiErrorMessage(
    {
      status: params.status,
      code: params.code,
      isNetworkError: params.isNetworkError,
    },
    dictionary,
    { locale },
  );
  return new ApiError(
    params.status,
    localizedMessage,
    params.code,
    params.details,
    params.requestId,
    params.rawMessage,
  );
}

function wrapNetworkError(err: unknown, fallbackRawMessage: string): ApiError {
  if (err instanceof ApiError) {
    return err;
  }
  const rawMessage =
    err instanceof Error && err.message.trim()
      ? err.message
      : fallbackRawMessage;
  return createLocalizedApiError({
    status: 0,
    rawMessage,
    code: "NETWORK_ERROR",
    isNetworkError: true,
  });
}

function extractResponseRequestId(
  response: Response,
  details?: Record<string, unknown>,
): string | undefined {
  const headerId =
    response.headers?.get?.("X-Request-ID") || response.headers?.get?.("x-request-id");
  if (headerId && headerId.trim()) {
    return headerId.trim();
  }
  const detailId = details?.requestId;
  if (typeof detailId === "string" && detailId.trim()) {
    return detailId.trim();
  }
  return undefined;
}

export interface RequestNonJsonInit extends Omit<RequestInit, "body"> {
  fallbackErrorMessage?: string | ((status: number) => string);
  background?: boolean;
}

interface BuildHttpErrorOptions {
  path: string;
  method: string;
  startedAt: number;
  fallbackMessage?: string;
  unauthorizedExcludedPaths?: readonly string[];
  skipUnauthorizedNotify?: boolean;
}

async function buildAndReportHttpError(
  response: Response,
  options: BuildHttpErrorOptions,
): Promise<ApiError> {
  const text = await response.text().catch(() => "");
  const fallbackMessage =
    options.fallbackMessage ?? `Request failed with status ${response.status}`;
  const { message: rawMessage, code, details } = parseErrorPayload(text, fallbackMessage);
  const requestId = extractResponseRequestId(response, details);
  recordLastApiRequestId(requestId);
  const apiErr = createLocalizedApiError({
    status: response.status,
    rawMessage,
    code,
    details,
    requestId,
  });

  if (response.status >= 500) {
    reportApiError({
      path: `${API_BASE}${options.path}`,
      method: options.method,
      status: response.status,
      code,
      message: apiErr.rawMessage,
      requestId,
      durationMs: Date.now() - options.startedAt,
      error: apiErr,
    });
  }

  const excludedPaths = options.unauthorizedExcludedPaths ?? UNAUTHORIZED_EXCLUDED_PATHS;
  if (
    response.status === 401 &&
    !options.skipUnauthorizedNotify &&
    !isUnauthorizedExcludedPath(options.path, excludedPaths)
  ) {
    notifyUnauthorized();
  }

  return apiErr;
}

function resolveFallbackErrorMessage(
  fallbackErrorMessage: RequestNonJsonInit["fallbackErrorMessage"],
  status: number,
): string | undefined {
  if (typeof fallbackErrorMessage === "function") {
    return fallbackErrorMessage(status);
  }
  return fallbackErrorMessage;
}

export async function requestFormData<T>(
  path: string,
  formData: FormData,
  init?: RequestNonJsonInit,
): Promise<T> {
  const startedAt = Date.now();
  const { fallbackErrorMessage, background, ...fetchInit } = init ?? {};
  const method = (fetchInit.method ?? "POST").toUpperCase();
  const fullPath = `${API_BASE}${path}`;

  for (let authAttempt = 0; authAttempt < 2; authAttempt++) {
    let response: Response;
    try {
      response = await fetch(fullPath, {
        credentials: "include",
        ...fetchInit,
        method,
        body: formData,
      });
    } catch (err) {
      if (isAbortError(err)) {
        throw err;
      }
      const networkErr = wrapNetworkError(err, "Network request failed");
      reportApiError({
        path: fullPath,
        method,
        code: networkErr.code,
        message: networkErr.rawMessage,
        durationMs: Date.now() - startedAt,
        error: networkErr,
      });
      throw networkErr;
    }

    if (!response.ok) {
      if (
        response.status === 401 &&
        authAttempt === 0 &&
        !isUnauthorizedExcludedPath(path) &&
        hasSessionRecoveryCoordinator()
      ) {
        const outcome = await handleUnauthorizedResponse({
          path,
          method,
          background: Boolean(background),
          retryable: true,
          signal: fetchInit.signal,
        });
        if (outcome === "recovered") {
          continue;
        }
        throw await buildAndReportHttpError(response, {
          path,
          method,
          startedAt,
          fallbackMessage: resolveFallbackErrorMessage(fallbackErrorMessage, response.status),
          skipUnauthorizedNotify: true,
        });
      }
      throw await buildAndReportHttpError(response, {
        path,
        method,
        startedAt,
        fallbackMessage: resolveFallbackErrorMessage(fallbackErrorMessage, response.status),
      });
    }

    const text = await response.text();
    return (text ? JSON.parse(text) : null) as T;
  }

  throw createLocalizedApiError({
    status: 401,
    rawMessage: "Authentication required",
    code: "UNAUTHORIZED",
  });
}

export async function requestBlob(
  path: string,
  init?: RequestNonJsonInit,
): Promise<{ blob: Blob; response: Response; contentDisposition: string | null }> {
  const startedAt = Date.now();
  const { fallbackErrorMessage, background, ...fetchInit } = init ?? {};
  const method = (fetchInit.method ?? "GET").toUpperCase();
  const fullPath = `${API_BASE}${path}`;

  for (let authAttempt = 0; authAttempt < 2; authAttempt++) {
    let response: Response;
    try {
      response = await fetch(fullPath, {
        credentials: "include",
        ...fetchInit,
        method,
      });
    } catch (err) {
      if (isAbortError(err)) {
        throw err;
      }
      const networkErr = wrapNetworkError(err, "Network request failed");
      reportApiError({
        path: fullPath,
        method,
        code: networkErr.code,
        message: networkErr.rawMessage,
        durationMs: Date.now() - startedAt,
        error: networkErr,
      });
      throw networkErr;
    }

    if (!response.ok) {
      if (
        response.status === 401 &&
        authAttempt === 0 &&
        !isUnauthorizedExcludedPath(path) &&
        hasSessionRecoveryCoordinator()
      ) {
        const outcome = await handleUnauthorizedResponse({
          path,
          method,
          background: Boolean(background),
          retryable: true,
          signal: fetchInit.signal,
        });
        if (outcome === "recovered") {
          continue;
        }
        throw await buildAndReportHttpError(response, {
          path,
          method,
          startedAt,
          fallbackMessage: resolveFallbackErrorMessage(fallbackErrorMessage, response.status),
          skipUnauthorizedNotify: true,
        });
      }
      throw await buildAndReportHttpError(response, {
        path,
        method,
        startedAt,
        fallbackMessage: resolveFallbackErrorMessage(fallbackErrorMessage, response.status),
      });
    }

    const blob = await response.blob();
    return {
      blob,
      response,
      contentDisposition: response.headers.get("Content-Disposition"),
    };
  }

  throw createLocalizedApiError({
    status: 401,
    rawMessage: "Authentication required",
    code: "UNAUTHORIZED",
  });
}

export async function readSseResponseStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (eventName: string, parsed: Record<string, unknown>, eventId?: string) => void,
): Promise<void> {
  await readSSEStream(body, (frame) => {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(frame.data) as Record<string, unknown>;
    } catch {
      return;
    }
    onEvent(frame.event, parsed, frame.id);
  });
}

export async function requestJson<T>(path: string, init?: RequestJsonInit): Promise<T> {
  const startedAt = Date.now();
  const method = (init?.method ?? "GET").toUpperCase();
  const isIdempotentGet = method === "GET";
  const timeoutMs = init?.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const maxRetries = isIdempotentGet ? Math.max(0, init?.maxRetries ?? DEFAULT_GET_MAX_RETRIES) : 0;
  const retryBaseDelayMs = init?.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
  const externalSignal = init?.signal ?? null;

  const {
    timeoutMs: _timeoutMs,
    maxRetries: _maxRetries,
    retryBaseDelayMs: _retryBaseDelayMs,
    signal: _externalSignal,
    offlineQueue,
    background,
    ...fetchInit
  } = init ?? {};

  const canOfflineQueue =
    Boolean(offlineQueue?.enabled) &&
    !isIdempotentGet &&
    typeof fetchInit.body === "string" &&
    offlineWriteQueue.getScope() !== null;
  const idempotencyKey =
    offlineQueue?.enabled && !isIdempotentGet
      ? offlineQueue.idempotencyKey?.trim() || generateIdempotencyKey()
      : undefined;

  if (
    canOfflineQueue &&
    offlineQueue &&
    typeof navigator !== "undefined" &&
    navigator.onLine === false
  ) {
    const entry = await offlineWriteQueue.enqueue({
      path,
      method,
      body: fetchInit.body as string,
      label: offlineQueue.label,
      category: offlineQueue.category,
      idempotencyKey,
    });
    throw new OfflineQueuedError(entry);
  }

  let hasReplayedAfter401 = false;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (externalSignal?.aborted) {
      throw createAbortError();
    }

    const attemptController = new AbortController();
    let timedOut = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const onExternalAbort = () => {
      attemptController.abort();
    };
    if (externalSignal) {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      timeoutId = setTimeout(() => {
        timedOut = true;
        attemptController.abort();
      }, timeoutMs);
    }

    const cleanupAttempt = () => {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    };

    let response: Response;
    try {
      const requestHeaders: Record<string, string> = {
        "Content-Type": "application/json",
        ...((fetchInit.headers as Record<string, string> | undefined) ?? {}),
      };
      if (idempotencyKey && !requestHeaders["Idempotency-Key"]) {
        requestHeaders["Idempotency-Key"] = idempotencyKey;
      }
      response = await fetch(`${API_BASE}${path}`, {
        credentials: "include",
        ...fetchInit,
        headers: requestHeaders,
        signal: attemptController.signal,
      });
    } catch (err) {
      cleanupAttempt();
      if (timedOut && !externalSignal?.aborted) {
        const timeoutErr = createLocalizedApiError({
          status: 408,
          rawMessage: "Request timed out",
          code: "REQUEST_TIMEOUT",
        });
        reportApiError({
          path: `${API_BASE}${path}`,
          method,
          status: 408,
          code: "REQUEST_TIMEOUT",
          message: timeoutErr.rawMessage,
          durationMs: Date.now() - startedAt,
          error: timeoutErr,
        });
        throw timeoutErr;
      }
      if (externalSignal?.aborted || isAbortError(err)) {
        throw err;
      }
      if (canOfflineQueue && offlineQueue) {
        const entry = await offlineWriteQueue.enqueue({
          path,
          method,
          body: fetchInit.body as string,
          label: offlineQueue.label,
          category: offlineQueue.category,
          idempotencyKey,
        });
        throw new OfflineQueuedError(entry);
      }
      if (isIdempotentGet && attempt < maxRetries) {
        await sleepWithAbort(retryBaseDelayMs * 2 ** attempt, externalSignal);
        continue;
      }
      const networkErr = wrapNetworkError(err, "Network request failed");
      reportApiError({
        path: `${API_BASE}${path}`,
        method,
        code: networkErr.code,
        message: networkErr.rawMessage,
        durationMs: Date.now() - startedAt,
        error: networkErr,
      });
      throw networkErr;
    }

    cleanupAttempt();
    recordLastApiRequestId(extractResponseRequestId(response));

    if (!response.ok) {
      if (
        response.status === 401 &&
        !hasReplayedAfter401 &&
        !isUnauthorizedExcludedPath(path) &&
        hasSessionRecoveryCoordinator()
      ) {
        const outcome = await handleUnauthorizedResponse({
          path,
          method,
          background: Boolean(background),
          retryable: true,
          signal: externalSignal,
        });
        if (outcome === "recovered") {
          hasReplayedAfter401 = true;
          attempt -= 1;
          continue;
        }
        throw await buildAndReportHttpError(response, {
          path,
          method,
          startedAt,
          skipUnauthorizedNotify: true,
        });
      }

      if (isIdempotentGet && RETRYABLE_GET_STATUSES.has(response.status) && attempt < maxRetries) {
        await sleepWithAbort(retryBaseDelayMs * 2 ** attempt, externalSignal);
        continue;
      }

      throw await buildAndReportHttpError(response, {
        path,
        method,
        startedAt,
      });
    }
    return (await response.json()) as T;
  }

  throw createLocalizedApiError({
    status: 503,
    rawMessage: "Request failed after retries",
    code: "NETWORK_ERROR",
  });
}

async function streamSSEPost<TDone>(
  path: string,
  payload: unknown,
  options: {
    signal?: AbortSignal;
    onDelta?: (delta: string) => void;
  } = {},
): Promise<TDone> {
  const startedAt = Date.now();
  let response!: Response;
  for (let authAttempt = 0; authAttempt < 2; authAttempt++) {
    try {
      response = await fetch(`${API_BASE}${path}`, {
        method: "POST",
        credentials: "include",
        signal: options.signal,
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify(payload),
      });
    } catch (err) {
      if (options.signal?.aborted || isAbortError(err)) {
        throw err;
      }
      const networkErr = wrapNetworkError(err, "SSE network request failed");
      reportApiError({
        path: `${API_BASE}${path}`,
        method: "POST",
        code: networkErr.code,
        message: networkErr.rawMessage,
        durationMs: Date.now() - startedAt,
        error: networkErr,
      });
      throw networkErr;
    }

    if (
      !response.ok &&
      response.status === 401 &&
      authAttempt === 0 &&
      !isUnauthorizedExcludedPath(path) &&
      hasSessionRecoveryCoordinator()
    ) {
      const outcome = await handleUnauthorizedResponse({
        path,
        method: "POST",
        retryable: false,
        signal: options.signal,
      });
      if (outcome === "recovered") {
        continue;
      }
      throw await buildAndReportHttpError(response, {
        path,
        method: "POST",
        startedAt,
        skipUnauthorizedNotify: true,
      });
    }
    break;
  }

  const responseRequestId = extractResponseRequestId(response);

  if (!response.ok) {
    throw await buildAndReportHttpError(response, {
      path,
      method: "POST",
      startedAt,
    });
  }

  const contentType = response.headers.get("content-type") || "";
  if (!contentType.includes("text/event-stream") || !response.body) {
    return (await response.json()) as TDone;
  }

  let donePayload: TDone | null = null;

  try {
    await readSseResponseStream(response.body, (eventName, parsed) => {
      if (eventName === "delta") {
        if (typeof parsed.delta === "string" && parsed.delta) {
          options.onDelta?.(parsed.delta);
        }
      } else if (eventName === "done") {
        donePayload = parsed as unknown as TDone;
      } else if (eventName === "error") {
        const errObj = parsed.error as { code?: string; message?: string } | undefined;
        throw createLocalizedApiError({
          status: 502,
          rawMessage: errObj?.message || "AI stream error",
          code: errObj?.code || "AI_ERROR",
          requestId: responseRequestId,
        });
      }
    });
  } catch (err) {
    if (options.signal?.aborted || isAbortError(err)) {
      throw err;
    }
    const streamErr =
      err instanceof ApiError ? err : wrapNetworkError(err, "SSE stream failed");
    reportApiError({
      path: `${API_BASE}${path}`,
      method: "POST",
      status: streamErr.status || 502,
      code: streamErr.code || "SSE_STREAM_ERROR",
      message: streamErr.rawMessage,
      requestId: responseRequestId,
      durationMs: Date.now() - startedAt,
      error: streamErr,
    });
    throw streamErr;
  }

  if (donePayload === null) {
    const streamEndErr = createLocalizedApiError({
      status: 502,
      rawMessage: "Stream ended unexpectedly before completion",
      code: "AI_ERROR",
      requestId: responseRequestId,
    });
    reportApiError({
      path: `${API_BASE}${path}`,
      method: "POST",
      status: 502,
      code: "AI_ERROR",
      message: streamEndErr.rawMessage,
      requestId: responseRequestId,
      durationMs: Date.now() - startedAt,
      error: streamEndErr,
    });
    throw streamEndErr;
  }
  return donePayload;
}

// -------------------- Auth --------------------

export function fetchOptionalSession(): Promise<{
  authenticated: boolean;
  user: AuthSessionResponse["user"] | null;
  capabilities?: {
    demoLoginEnabled?: boolean;
    sandboxTourEnabled?: boolean;
  };
}> {
  return requestJson<{
    authenticated: boolean;
    user: AuthSessionResponse["user"] | null;
    capabilities?: {
      demoLoginEnabled?: boolean;
      sandboxTourEnabled?: boolean;
    };
  }>("/auth/session");
}

export function fetchPreviewPolicy(): Promise<{
  trustedConferenceDomains?: string[];
  trustedCheckoutDomains?: string[];
}> {
  return requestJson<{
    trustedConferenceDomains?: string[];
    trustedCheckoutDomains?: string[];
  }>("/preview-policy");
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

export function claimStudentAccount(payload: {
  joinCode?: string;
  schoolCode?: string;
  displayName: string;
  studentNo: string;
  claimCode: string;
  password: string;
  email?: string;
  preferredLocale?: Locale;
}): Promise<AuthSessionResponse> {
  return requestJson<AuthSessionResponse>("/auth/claim-student", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function loginAccount(payload: {
  email?: string;
  phone?: string;
  identifier?: string;
  studentNo?: string;
  classCode?: string;
  joinCode?: string;
  schoolCode?: string;
  password: string;
}): Promise<AuthSessionResponse> {
  return requestJson<AuthSessionResponse>("/auth/login", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function refreshAuthSession(): Promise<RefreshSessionResponse> {
  return requestJson<RefreshSessionResponse>("/auth/refresh", {
    method: "POST",
    maxRetries: 0,
  });
}

setSessionRefreshExecutor(async () => {
  try {
    const res = await refreshAuthSession();
    return { ok: true, user: res.user };
  } catch {
    return { ok: false };
  }
});

export function loginDemoAccount(role: WorkspaceRole): Promise<AuthSessionResponse> {
  return requestJson<AuthSessionResponse>("/auth/demo", {
    method: "POST",
    body: JSON.stringify({ role }),
  });
}

export function startSandboxTour(role: WorkspaceRole): Promise<AuthSessionResponse> {
  return requestJson<AuthSessionResponse>("/auth/sandbox-tour", {
    method: "POST",
    body: JSON.stringify({ role }),
  });
}

export function logoutAccount(options?: {
  autoSwitch?: boolean;
}): Promise<LogoutAccountResponse> {
  return requestJson<LogoutAccountResponse>("/auth/logout", {
    method: "POST",
    body: JSON.stringify({ autoSwitch: Boolean(options?.autoSwitch) }),
  });
}

export function logoutAllAccounts(): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>("/auth/logout-all", {
    method: "POST",
  });
}

export function fetchSavedAccounts(signal?: AbortSignal): Promise<SavedAccountsResponse> {
  return requestJson<SavedAccountsResponse>("/auth/accounts", { signal });
}

export function switchSavedAccount(userId: string): Promise<SwitchAccountResponse> {
  return requestJson<SwitchAccountResponse>("/auth/accounts/switch", {
    method: "POST",
    body: JSON.stringify({ userId }),
  });
}

export function removeSavedAccount(userId: string): Promise<RemoveAccountResponse> {
  return requestJson<RemoveAccountResponse>(
    `/auth/accounts/${encodeURIComponent(userId)}`,
    {
      method: "DELETE",
    },
  );
}

export function getAuthRecoveryStatus(): Promise<AuthRecoveryStatusResponse> {
  return requestJson<AuthRecoveryStatusResponse>("/auth/recovery-status");
}

export function requestPasswordReset(email: string): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>("/auth/forgot-password", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

export function resetPassword(payload: {
  token: string;
  newPassword: string;
}): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>("/auth/reset-password", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function issueStudentPasswordResetToken(
  studentId: string,
): Promise<StudentPasswordResetTokenResponse> {
  return requestJson<StudentPasswordResetTokenResponse>(
    `/auth/admin/students/${encodeURIComponent(studentId)}/reset-token`,
    { method: "POST" },
  );
}

export function resetClassStudentPassword(
  classId: string,
  studentId: string,
  payload?: { newPassword?: string },
): Promise<ResetClassStudentPasswordResponse> {
  return requestJson<ResetClassStudentPasswordResponse>(
    `/classes/${encodeURIComponent(classId)}/students/${encodeURIComponent(studentId)}/reset-password`,
    {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    },
  );
}

export function changePasswordApi(payload: {
  currentPassword: string;
  newPassword: string;
}): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>("/auth/change-password", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// -------------------- AI --------------------

export function streamAIChat(
  payload: AIChatRequest,
  options?: { signal?: AbortSignal; onDelta?: (delta: string) => void },
): Promise<AIChatResponse> {
  return streamSSEPost<AIChatResponse>("/ai/chat", { ...payload, stream: true }, options);
}

export type AIInlinePolishExtendedActionId =
  | AIInlinePolishRequest["action"]
  | "draft"
  | "add_details"
  | "quiz"
  | "layered_objectives"
  | "board_points"
  | "full_outline"
  | "lead_in"
  | "key_difficult_breakthrough"
  | "summary_board"
  | "layered_homework"
  | "custom";

export type AIInlinePolishExtendedScenarioId =
  | AIInlinePolishRequest["scenario"]
  | "parent_message"
  | "leave_reason";

export type AIInlinePolishPayload = Omit<AIInlinePolishRequest, "action" | "scenario"> & {
  action: AIInlinePolishExtendedActionId;
  scenario: AIInlinePolishExtendedScenarioId;
};

export type AIStructuredDraftScenarioId =
  | "student_mistake_diagnosis"
  | "student_textbook_analysis"
  | "teacher_exam_split"
  | "teacher_rubric_draft"
  | "parent_weekly_report";

export interface AIStructuredDraftRequest {
  scenario: AIStructuredDraftScenarioId;
  mode?: string;
  input: string;
  contextHint?: string;
  language?: "zh" | "en";
  locale?: AIChatRequest["locale"];
  studentId?: string;
  classId?: string;
  agentContext?: AIChatRequest["agentContext"];
  provider?: AIChatRequest["provider"];
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  temperature?: number;
  maxTokens?: number;
  allowFallback?: boolean;
  stream?: boolean;
}

export function streamAIInlinePolish(
  payload: AIInlinePolishPayload,
  options?: { signal?: AbortSignal; onDelta?: (delta: string) => void },
): Promise<AIChatResponse> {
  return streamSSEPost<AIChatResponse>("/ai/inline-polish", { ...payload, stream: true }, options);
}

export function streamAIStructuredDraft(
  payload: AIStructuredDraftRequest,
  options?: { signal?: AbortSignal; onDelta?: (delta: string) => void },
): Promise<AIChatResponse> {
  return streamSSEPost<AIChatResponse>("/ai/structured-draft", { ...payload, stream: true }, options);
}

export async function testAIConnection(
  payload: AITestConnectionRequest,
): Promise<AITestConnectionResponse> {
  try {
    return await requestJson<AITestConnectionResponse>("/ai/test", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  } catch (err) {
    if (err instanceof ApiError) {
      return {
        ok: false,
        provider: payload.provider,
        model: payload.model ?? "",
        latencyMs: 0,
        error: err.message,
      };
    }
    return {
      ok: false,
      provider: payload.provider,
      model: payload.model ?? "",
      latencyMs: 0,
      error: resolveLocalizedApiErrorMessage(
        { isNetworkError: err instanceof TypeError },
        getCurrentDictionary(),
        { locale: getCurrentLocale() },
      ),
    };
  }
}

// -------------------- Workspace & Classes --------------------

export function fetchWorkspace(
  role: WorkspaceRole,
  studentId?: string,
  signal?: AbortSignal,
): Promise<WorkspaceDashboardResponse> {
  const qs = studentId ? `?studentId=${encodeURIComponent(studentId)}` : "";
  return requestJson<WorkspaceDashboardResponse>(`/workspace/${role}${qs}`, { signal });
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

export function fetchClassInviteCode(
  classId: string,
): Promise<{ inviteCode: ClassInviteCodeInfo }> {
  return requestJson<{ inviteCode: ClassInviteCodeInfo }>(
    `/classes/${encodeURIComponent(classId)}/invite-code`,
  );
}

export function rotateClassInviteCode(
  classId: string,
): Promise<{ inviteCode: ClassInviteCodeInfo }> {
  return requestJson<{ inviteCode: ClassInviteCodeInfo }>(
    `/classes/${encodeURIComponent(classId)}/invite-code/rotate`,
    { method: "POST" },
  );
}

export function updateClassInviteCode(
  classId: string,
  payload: UpdateClassInviteCodeRequest,
): Promise<{ inviteCode: ClassInviteCodeInfo }> {
  return requestJson<{ inviteCode: ClassInviteCodeInfo }>(
    `/classes/${encodeURIComponent(classId)}/invite-code`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
}

export function removeClassStudent(
  classId: string,
  studentId: string,
): Promise<{ removed: boolean; classId: string; studentId: string }> {
  return requestJson<{ removed: boolean; classId: string; studentId: string }>(
    `/classes/${encodeURIComponent(classId)}/students/${encodeURIComponent(studentId)}`,
    { method: "DELETE" },
  );
}

export function importClassStudents(
  classId: string,
  payload: BatchImportClassStudentsRequest,
): Promise<BatchImportClassStudentsResponse> {
  return requestJson<BatchImportClassStudentsResponse>(
    `/classes/${encodeURIComponent(classId)}/students/import`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function batchGenerateClassParentLinks(
  classId: string,
  maxUses = 2,
): Promise<BatchParentLinksResponse> {
  return requestJson<BatchParentLinksResponse>(
    `/classes/${encodeURIComponent(classId)}/parent-links/batch`,
    {
      method: "POST",
      body: JSON.stringify({ maxUses }),
    },
  );
}

export interface ClassStudentClaimCodeItem {
  studentId: string;
  displayName: string;
  displayNameEn: string;
  studentNo?: string;
  accountStatus: string;
  claimCode: string;
  expiresAt: string;
  failedAttempts: number;
  maxAttempts: number;
  status: string;
  reused: boolean;
}

export interface BatchClassClaimCodesResponse {
  classId: string;
  className: string;
  classNameEn: string;
  items: ClassStudentClaimCodeItem[];
  issuedCount: number;
  reusedCount: number;
}

export interface RotatedStudentClaimCodeResponse {
  studentId: string;
  displayName: string;
  displayNameEn: string;
  studentNo?: string;
  claimCode: string;
  expiresAt: string;
  maxAttempts: number;
  status: string;
}

export function batchIssueClassClaimCodes(
  classId: string,
  options?: { regenerate?: boolean },
): Promise<BatchClassClaimCodesResponse> {
  return requestJson<BatchClassClaimCodesResponse>(
    `/classes/${encodeURIComponent(classId)}/claim-codes/batch`,
    {
      method: "POST",
      body: JSON.stringify({ regenerate: Boolean(options?.regenerate) }),
    },
  );
}

export function rotateStudentClaimCode(
  classId: string,
  studentId: string,
): Promise<RotatedStudentClaimCodeResponse> {
  return requestJson<RotatedStudentClaimCodeResponse>(
    `/classes/${encodeURIComponent(classId)}/students/${encodeURIComponent(studentId)}/claim-code/rotate`,
    {
      method: "POST",
    },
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

export function redeemParentLinkCode(payload: {
  code: string;
  relationship: "mother" | "father" | "guardian";
}): Promise<{ child: LinkedChildSummary; linked: boolean }> {
  return requestJson<{ child: LinkedChildSummary; linked: boolean }>("/parent-links/redeem", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateParentChildRelationship(
  studentId: string,
  relationship: "mother" | "father" | "guardian",
): Promise<{ studentId: string; relationship: string }> {
  return requestJson<{ studentId: string; relationship: string }>(
    `/parent/children/${encodeURIComponent(studentId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ relationship }),
    },
  );
}

export function unlinkParentChild(
  studentId: string,
): Promise<{ unlinked: boolean; studentId: string }> {
  return requestJson<{ unlinked: boolean; studentId: string }>(
    `/parent/children/${encodeURIComponent(studentId)}`,
    {
      method: "DELETE",
    },
  );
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
  allowComments?: boolean;
  attachmentKey?: string | null;
  attachmentName?: string | null;
  attachmentMime?: string | null;
  scheduledPublishAt?: string | null;
  form?: AnnouncementFormInput | null;
}): Promise<{ announcement: AnnouncementItem }> {
  return requestJson<{ announcement: AnnouncementItem }>("/announcements", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateAnnouncement(
  id: string,
  payload: UpdateAnnouncementRequest,
): Promise<{ announcement: AnnouncementItem }> {
  return requestJson<{ announcement: AnnouncementItem }>(
    `/announcements/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
}

export function remindAnnouncementUnread(
  id: string,
  parentIds?: string[],
): Promise<RemindAnnouncementUnreadResponse> {
  return requestJson<RemindAnnouncementUnreadResponse>(
    `/announcements/${encodeURIComponent(id)}/remind`,
    {
      method: "POST",
      body: JSON.stringify(parentIds ? { parentIds } : {}),
    },
  );
}

export interface UploadStorageFilePayload {
  file: File;
  category: StorageCategory;
  scopeId: string;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
}

function uploadStorageFileViaXHR(
  formData: FormData,
  options: {
    onProgress?: (percent: number) => void;
    signal?: AbortSignal;
    timeoutMs: number;
    startedAt: number;
  },
): Promise<{ object: StorageObjectSummary }> {
  const { onProgress, signal, timeoutMs, startedAt } = options;
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  return new Promise<{ object: StorageObjectSummary }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;

    const cleanup = () => {
      if (signal) {
        signal.removeEventListener("abort", onAbortSignal);
      }
    };

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const succeed = (data: { object: StorageObjectSummary }) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(data);
    };

    const onAbortSignal = () => {
      xhr.abort();
      fail(createAbortError());
    };

    if (signal) {
      signal.addEventListener("abort", onAbortSignal, { once: true });
    }

    xhr.open("POST", `${API_BASE}/storage/upload`, true);
    xhr.withCredentials = true;
    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      xhr.timeout = timeoutMs;
    }

    if (xhr.upload) {
      xhr.upload.onprogress = (event: ProgressEvent) => {
        if (!onProgress) return;
        if (event.lengthComputable && event.total > 0) {
          const percent = Math.min(100, Math.max(0, Math.round((event.loaded / event.total) * 100)));
          onProgress(percent);
        }
      };
    }

    xhr.ontimeout = () => {
      const timeoutErr = createLocalizedApiError({
        status: 408,
        rawMessage: "File upload timed out",
        code: "REQUEST_TIMEOUT",
      });
      reportApiError({
        path: `${API_BASE}/storage/upload`,
        method: "POST",
        status: 408,
        code: "REQUEST_TIMEOUT",
        message: timeoutErr.rawMessage,
        durationMs: Date.now() - startedAt,
        error: timeoutErr,
      });
      fail(timeoutErr);
    };

    xhr.onabort = () => {
      fail(createAbortError());
    };

    xhr.onerror = () => {
      const netErr = createLocalizedApiError({
        status: 0,
        rawMessage: "File upload network error",
        code: "NETWORK_ERROR",
        isNetworkError: true,
      });
      reportApiError({
        path: `${API_BASE}/storage/upload`,
        method: "POST",
        code: netErr.code,
        message: netErr.rawMessage,
        durationMs: Date.now() - startedAt,
        error: netErr,
      });
      fail(netErr);
    };

    xhr.onload = () => {
      const status = xhr.status;
      const text = typeof xhr.responseText === "string" ? xhr.responseText : "";

      if (status < 200 || status >= 300) {
        const { message: rawMessage, code, details } = parseErrorPayload(
          text,
          `Upload failed with status ${status}`,
        );
        const headerId =
          xhr.getResponseHeader?.("X-Request-ID") || xhr.getResponseHeader?.("x-request-id");
        const detailId = typeof details?.requestId === "string" ? details.requestId.trim() : undefined;
        const requestId = headerId?.trim() || detailId || undefined;
        const apiErr = createLocalizedApiError({
          status,
          rawMessage,
          code,
          details,
          requestId,
        });

        if (status >= 500) {
          reportApiError({
            path: `${API_BASE}/storage/upload`,
            method: "POST",
            status,
            code,
            message: apiErr.rawMessage,
            requestId,
            durationMs: Date.now() - startedAt,
            error: apiErr,
          });
        }
        if (status === 401) {
          notifyUnauthorized();
        }
        fail(apiErr);
        return;
      }

      try {
        const parsed = JSON.parse(text) as { object: StorageObjectSummary };
        onProgress?.(100);
        succeed(parsed);
      } catch {
        fail(
          createLocalizedApiError({
            status,
            rawMessage: "Invalid upload response payload",
            code: "UPLOAD_ERROR",
          }),
        );
      }
    };

    xhr.send(formData);
  });
}

export async function uploadStorageFile(
  payload: UploadStorageFilePayload,
): Promise<{ object: StorageObjectSummary }> {
  const formData = new FormData();
  formData.append("file", payload.file);
  formData.append("category", payload.category);
  formData.append("scopeId", payload.scopeId);

  const startedAt = Date.now();
  const timeoutMs = payload.timeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS;

  if (typeof XMLHttpRequest !== "undefined") {
    return uploadStorageFileViaXHR(formData, {
      onProgress: payload.onProgress,
      signal: payload.signal,
      timeoutMs,
      startedAt,
    });
  }

  // Fallback for non-browser environments (e.g. Node unit tests mocking globalThis.fetch)
  if (payload.signal?.aborted) {
    throw createAbortError();
  }
  const controller = new AbortController();
  let timedOut = false;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const onExternalAbort = () => controller.abort();
  if (payload.signal) {
    payload.signal.addEventListener("abort", onExternalAbort, { once: true });
  }
  if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
    timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  const cleanup = () => {
    if (timeoutId !== null) clearTimeout(timeoutId);
    if (payload.signal) payload.signal.removeEventListener("abort", onExternalAbort);
  };

  let response: Response;
  try {
    response = await fetch(`${API_BASE}/storage/upload`, {
      method: "POST",
      credentials: "include",
      body: formData,
      signal: controller.signal,
    });
  } catch (err) {
    cleanup();
    if (timedOut && !payload.signal?.aborted) {
      const timeoutErr = createLocalizedApiError({
        status: 408,
        rawMessage: "File upload timed out",
        code: "REQUEST_TIMEOUT",
      });
      reportApiError({
        path: `${API_BASE}/storage/upload`,
        method: "POST",
        status: 408,
        code: "REQUEST_TIMEOUT",
        message: timeoutErr.rawMessage,
        durationMs: Date.now() - startedAt,
        error: timeoutErr,
      });
      throw timeoutErr;
    }
    if (payload.signal?.aborted || isAbortError(err)) {
      throw err;
    }
    const networkErr = wrapNetworkError(err, "File upload network error");
    reportApiError({
      path: `${API_BASE}/storage/upload`,
      method: "POST",
      code: networkErr.code,
      message: networkErr.rawMessage,
      durationMs: Date.now() - startedAt,
      error: networkErr,
    });
    throw networkErr;
  }
  cleanup();

  if (!response.ok) {
    const text = await response.text();
    const { message: rawMessage, code, details } = parseErrorPayload(
      text,
      `Upload failed with status ${response.status}`,
    );
    const requestId = extractResponseRequestId(response, details);
    const apiErr = createLocalizedApiError({
      status: response.status,
      rawMessage,
      code,
      details,
      requestId,
    });
    if (response.status >= 500) {
      reportApiError({
        path: `${API_BASE}/storage/upload`,
        method: "POST",
        status: response.status,
        code,
        message: apiErr.rawMessage,
        requestId,
        durationMs: Date.now() - startedAt,
        error: apiErr,
      });
    }
    if (response.status === 401) {
      notifyUnauthorized();
    }
    throw apiErr;
  }

  payload.onProgress?.(100);
  return (await response.json()) as { object: StorageObjectSummary };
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

export function listLessonPlans(
  classId?: string,
  signal?: AbortSignal,
  scope?: LessonPlanScope,
): Promise<{ lessonPlans: LessonPlanItem[] }> {
  const params = new URLSearchParams();
  if (classId) params.set("classId", classId);
  if (scope) params.set("scope", scope);
  const qs = params.toString() ? `?${params.toString()}` : "";
  return requestJson<{ lessonPlans: LessonPlanItem[] }>(`/teacher/lesson-plans${qs}`, { signal });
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

export function cloneLessonPlan(
  id: string,
  payload?: CloneLessonPlanRequest,
): Promise<{ lessonPlan: LessonPlanItem }> {
  return requestJson<{ lessonPlan: LessonPlanItem }>(
    `/teacher/lesson-plans/${encodeURIComponent(id)}/clone`,
    {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    },
  );
}

export function getLessonPlanPacing(
  params: { classId?: string; textbookId: string },
  signal?: AbortSignal,
): Promise<LessonPlanPacingResponse> {
  const qs = new URLSearchParams();
  if (params.classId) qs.set("classId", params.classId);
  qs.set("textbookId", params.textbookId);
  return requestJson<LessonPlanPacingResponse>(`/teacher/lesson-plans/pacing?${qs.toString()}`, {
    signal,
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

export interface ParseExamUploadPayload {
  file: File;
  subject?: string;
  gradeLevel?: number;
  stage?: string;
  locale?: string;
  maxScore?: number;
  provider?: string;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
}

export async function parseExamToAssignmentApi(
  payload: ParseExamUploadPayload,
): Promise<ParseExamResponse> {
  const formData = new FormData();
  formData.append("file", payload.file);
  if (payload.subject) formData.append("subject", payload.subject);
  if (payload.gradeLevel) formData.append("gradeLevel", String(payload.gradeLevel));
  if (payload.stage) formData.append("stage", payload.stage);
  if (payload.locale) formData.append("locale", payload.locale);
  if (payload.maxScore) formData.append("maxScore", String(payload.maxScore));
  if (payload.provider) formData.append("provider", payload.provider);
  if (payload.model) formData.append("model", payload.model);
  if (payload.apiKey) formData.append("apiKey", payload.apiKey);
  if (payload.baseUrl) formData.append("baseUrl", payload.baseUrl);

  const headers: Record<string, string> = {};
  if (payload.apiKey && payload.apiKey.trim()) {
    headers["X-AI-BYOK"] = "1";
  }

  return requestFormData<ParseExamResponse>("/ai/assignments/parse-exam", formData, {
    headers,
  });
}

export function listClassAssignments(
  classId: string,
  signal?: AbortSignal,
): Promise<{ assignments: AssignmentItem[] }> {
  return requestJson<{ assignments: AssignmentItem[] }>(
    `/classes/${encodeURIComponent(classId)}/assignments`,
    { signal },
  );
}

export function listClassStudyGroups(
  classId: string,
  signal?: AbortSignal,
): Promise<{ studyGroups: ClassStudyGroup[] }> {
  return requestJson<{ studyGroups: ClassStudyGroup[] }>(
    `/classes/${encodeURIComponent(classId)}/study-groups`,
    { signal },
  );
}

export function createClassStudyGroup(
  classId: string,
  payload: StudyGroupUpsertRequest,
): Promise<{ studyGroup: ClassStudyGroup }> {
  return requestJson<{ studyGroup: ClassStudyGroup }>(
    `/classes/${encodeURIComponent(classId)}/study-groups`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function createClassAssignment(
  classId: string,
  payload: CreateAssignmentRequest,
): Promise<{ assignment: AssignmentItem; assignments?: AssignmentItem[] }> {
  return requestJson<{ assignment: AssignmentItem; assignments?: AssignmentItem[] }>(
    `/classes/${encodeURIComponent(classId)}/assignments`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function cloneAssignment(
  assignmentId: string,
  payload: CloneAssignmentRequest,
): Promise<{ assignments: AssignmentItem[] }> {
  return requestJson<{ assignments: AssignmentItem[] }>(
    `/assignments/${encodeURIComponent(assignmentId)}/clone`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function remindMissingSubmissions(
  assignmentId: string,
  options?: { studentIds?: string[] },
): Promise<RemindMissingSubmissionsResponse> {
  const normalizedStudentIds = Array.from(
    new Set(
      (options?.studentIds ?? [])
        .map((id) => id.trim())
        .filter((id) => id.length > 0),
    ),
  );
  const init: RequestInit =
    normalizedStudentIds.length > 0
      ? {
          method: "POST",
          body: JSON.stringify({ studentIds: normalizedStudentIds }),
        }
      : { method: "POST" };
  return requestJson<RemindMissingSubmissionsResponse>(
    `/assignments/${encodeURIComponent(assignmentId)}/remind-missing`,
    init,
  );
}

export function releaseAssignmentGrades(
  assignmentId: string,
  signal?: AbortSignal,
): Promise<ReleaseAssignmentGradesResponse> {
  return requestJson<ReleaseAssignmentGradesResponse>(
    `/assignments/${encodeURIComponent(assignmentId)}/release-grades`,
    { method: "POST", signal },
  );
}

export function listSubmissionVersions(
  submissionId: string,
  signal?: AbortSignal,
): Promise<{ submissionId: string; versions: SubmissionVersionItem[] }> {
  return requestJson<{ submissionId: string; versions: SubmissionVersionItem[] }>(
    `/submissions/${encodeURIComponent(submissionId)}/versions`,
    { signal },
  );
}

export function saveAssignmentDraft(
  assignmentId: string,
  payload: {
    answerText: string;
    quizAnswers: Record<string, string>;
    attachmentKey: string | null;
    attachmentKeys?: string[];
    flaggedQuestionIds: string[];
  },
): Promise<{
  submissionId: string;
  assignmentId: string;
  cloudDraft: CloudSubmissionDraft;
  draftUpdatedAt: string;
}> {
  return requestJson(
    `/assignments/${encodeURIComponent(assignmentId)}/draft`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  );
}

export function returnSubmissionForRevision(
  submissionId: string,
  reason: string,
): Promise<{ submission: SubmissionItem }> {
  return requestJson<{ submission: SubmissionItem }>(
    `/submissions/${encodeURIComponent(submissionId)}/return`,
    {
      method: "POST",
      body: JSON.stringify({ reason }),
    },
  );
}

export function unsubmitStudentAssignment(
  assignmentId: string,
): Promise<{ submission: SubmissionItem }> {
  return requestJson<{ submission: SubmissionItem }>(
    `/student/assignments/${encodeURIComponent(assignmentId)}/unsubmit`,
    { method: "POST" },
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

export function fetchAssignmentExtensionsApi(
  assignmentId: string,
): Promise<AssignmentExtensionsResponse> {
  return requestJson<AssignmentExtensionsResponse>(
    `/assignments/${encodeURIComponent(assignmentId)}/extensions`,
  );
}

export function upsertAssignmentExtensionsApi(
  assignmentId: string,
  payload: UpsertAssignmentExtensionsPayload,
): Promise<UpsertAssignmentExtensionsResponse> {
  return requestJson<UpsertAssignmentExtensionsResponse>(
    `/assignments/${encodeURIComponent(assignmentId)}/extensions`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  );
}

export function revokeAssignmentExtensionApi(
  assignmentId: string,
  studentIds: string[],
): Promise<RevokeAssignmentExtensionsResponse> {
  if (studentIds.length === 1) {
    return requestJson<RevokeAssignmentExtensionsResponse>(
      `/assignments/${encodeURIComponent(assignmentId)}/extensions/${encodeURIComponent(studentIds[0])}`,
      { method: "DELETE" },
    );
  }
  return requestJson<RevokeAssignmentExtensionsResponse>(
    `/assignments/${encodeURIComponent(assignmentId)}/extensions`,
    {
      method: "DELETE",
      body: JSON.stringify({ studentIds }),
    },
  );
}

export function requestAIGradeSuggestion(
  submissionId: string,
  payload: AIRequestProviderConfig,
  signal?: AbortSignal,
): Promise<{ suggestion: AIGradeSuggestion }> {
  return requestJson<{ suggestion: AIGradeSuggestion }>(
    `/submissions/${encodeURIComponent(submissionId)}/ai-grade`,
    {
      method: "POST",
      body: JSON.stringify(payload),
      signal,
    },
  );
}

export function gradeSubmission(
  submissionId: string,
  payload: {
    score?: number;
    feedback?: string;
    voiceFeedbackKey?: string | null;
    voiceFeedbackMime?: string | null;
    voiceFeedbackDurationSec?: number | null;
    clearVoiceFeedback?: boolean;
    annotatedAttachmentKey?: string | null;
    annotationsJson?: string | null;
    clearAnnotation?: boolean;
    saveAnnotationOnly?: boolean;
    wrongQuestionIds?: string[];
    rubricScores?: RubricScoreItem[];
    questionScores?: QuestionScoreItem[];
  },
  options?: { offlineLabel?: string },
): Promise<{ submission: SubmissionItem }> {
  return requestJson<{ submission: SubmissionItem }>(
    `/submissions/${encodeURIComponent(submissionId)}/grade`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
      offlineQueue: {
        enabled: true,
        label: options?.offlineLabel || "作业批改打分",
        category: "grading",
      },
    },
  );
}

export interface BatchGradeQuestionScoreItemInput {
  submissionId: string;
  score: number;
  comment?: string;
}

export interface BatchGradeQuestionScoreUpdatedSubmission {
  id: string;
  assignmentId: string;
  studentId: string;
  studentUserId: string;
  score: number;
  status: SubmissionStatus;
  gradedAt?: string | null;
  gradeReleaseStatus?: GradeReleaseStatus;
  gradeReleasedAt?: string | null;
  questionScores: QuestionScoreItem[];
  allQuestionsGraded?: boolean;
}

export interface BatchGradeQuestionScoresResponse {
  assignmentId: string;
  questionId: string;
  titleZh?: string;
  updatedCount: number;
  submissions: BatchGradeQuestionScoreUpdatedSubmission[];
}

export function batchGradeQuestionScores(
  assignmentId: string,
  questionId: string,
  payload: {
    items: BatchGradeQuestionScoreItemInput[];
    markAsGraded?: boolean;
  },
  options?: { offlineLabel?: string },
): Promise<BatchGradeQuestionScoresResponse> {
  return requestJson<BatchGradeQuestionScoresResponse>(
    `/assignments/${encodeURIComponent(assignmentId)}/questions/${encodeURIComponent(questionId)}/scores`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
      offlineQueue: {
        enabled: true,
        label: options?.offlineLabel || "按题批改打分",
        category: "grading",
      },
    },
  );
}

export function fetchClassGradebook(
  classId: string,
  signal?: AbortSignal,
): Promise<GradebookResponse> {
  return requestJson<GradebookResponse>(`/classes/${encodeURIComponent(classId)}/gradebook`, {
    signal,
  });
}

export function listClassStudents(
  classId: string,
  signal?: AbortSignal,
): Promise<{ students: ClassStudentSummary[] }> {
  return requestJson<{ students: ClassStudentSummary[] }>(
    `/classes/${encodeURIComponent(classId)}/students`,
    { signal },
  );
}

export function fetchClassAttendance(
  classId: string,
  dateOrOptions?:
    | string
    | {
        date?: string;
        fromDate?: string;
        toDate?: string;
        timetableSlotId?: string;
        limit?: number;
        offset?: number;
      },
): Promise<ClassAttendanceResponse> {
  const params = new URLSearchParams();
  if (typeof dateOrOptions === "string") {
    if (dateOrOptions) params.set("date", dateOrOptions);
  } else if (dateOrOptions) {
    if (dateOrOptions.date) params.set("date", dateOrOptions.date);
    if (dateOrOptions.fromDate) params.set("fromDate", dateOrOptions.fromDate);
    if (dateOrOptions.toDate) params.set("toDate", dateOrOptions.toDate);
    if (dateOrOptions.timetableSlotId !== undefined) {
      params.set("timetableSlotId", dateOrOptions.timetableSlotId);
    }
    if (dateOrOptions.limit !== undefined) params.set("limit", String(dateOrOptions.limit));
    if (dateOrOptions.offset !== undefined) params.set("offset", String(dateOrOptions.offset));
  }
  const qs = params.toString() ? `?${params.toString()}` : "";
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

export function listClassTimetable(
  classId: string,
  range?: { weekStart?: string; weekEnd?: string },
): Promise<{ slots: TimetableSlot[]; overrides?: TimetableDateOverride[] }> {
  const qs = new URLSearchParams();
  if (range?.weekStart) qs.set("weekStart", range.weekStart);
  if (range?.weekEnd) qs.set("weekEnd", range.weekEnd);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return requestJson<{ slots: TimetableSlot[]; overrides?: TimetableDateOverride[] }>(
    `/classes/${encodeURIComponent(classId)}/timetable${suffix}`,
  );
}

export function listSchoolTeachers(): Promise<{ teachers: SchoolTeacherOption[] }> {
  return requestJson<{ teachers: SchoolTeacherOption[] }>("/school/teachers");
}

export function listClassTimetableOverrides(
  classId: string,
  params?: { fromDate?: string; toDate?: string },
): Promise<{ overrides: TimetableDateOverride[] }> {
  const qs = new URLSearchParams();
  if (params?.fromDate) qs.set("fromDate", params.fromDate);
  if (params?.toDate) qs.set("toDate", params.toDate);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return requestJson<{ overrides: TimetableDateOverride[] }>(
    `/classes/${encodeURIComponent(classId)}/timetable/overrides${suffix}`,
  );
}

export function createTimetableOverride(
  classId: string,
  payload: CreateTimetableOverrideRequest,
): Promise<{ override: TimetableDateOverride }> {
  return requestJson<{ override: TimetableDateOverride }>(
    `/classes/${encodeURIComponent(classId)}/timetable/overrides`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function deleteTimetableOverride(overrideId: string): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/timetable/overrides/${encodeURIComponent(overrideId)}`,
    { method: "DELETE" },
  );
}

export function fetchAvailableTeachers(params: {
  date: string;
  startTime?: string;
  endTime?: string;
  subject?: string;
  baseSlotId?: string;
  classId?: string;
}): Promise<AvailableTeachersResponse> {
  const qs = new URLSearchParams();
  qs.set("date", params.date);
  if (params.startTime) qs.set("startTime", params.startTime);
  if (params.endTime) qs.set("endTime", params.endTime);
  if (params.subject) qs.set("subject", params.subject);
  if (params.baseSlotId) qs.set("baseSlotId", params.baseSlotId);
  if (params.classId) qs.set("classId", params.classId);
  return requestJson<AvailableTeachersResponse>(
    `/school/timetable/available-teachers?${qs.toString()}`,
  );
}

export function fetchTimetableHandoverPack(
  overrideId: string,
): Promise<TimetableHandoverPackResponse> {
  return requestJson<TimetableHandoverPackResponse>(
    `/timetable/overrides/${encodeURIComponent(overrideId)}/handover-pack`,
  );
}

export function respondTimetableHandover(
  overrideId: string,
  payload: RespondTimetableHandoverRequest,
): Promise<{ override: TimetableDateOverride }> {
  return requestJson<{ override: TimetableDateOverride }>(
    `/timetable/overrides/${encodeURIComponent(overrideId)}/handover-response`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function submitTimetableHandoverFeedback(
  overrideId: string,
  payload: SubmitTimetableHandoverFeedbackRequest,
): Promise<{ override: TimetableDateOverride }> {
  return requestJson<{ override: TimetableDateOverride }>(
    `/timetable/overrides/${encodeURIComponent(overrideId)}/handover-feedback`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function swapTimetableDateOverrides(
  payload: SwapTimetableDateOverridesRequest,
): Promise<SwapTimetableDateOverridesResponse> {
  return requestJson<SwapTimetableDateOverridesResponse>(`/timetable/overrides/swap`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function fetchClassBehaviorSummary(
  classId: string,
  limit = 50,
): Promise<ClassBehaviorSummaryResponse> {
  return requestJson<ClassBehaviorSummaryResponse>(
    `/classes/${encodeURIComponent(classId)}/behavior/summary?limit=${encodeURIComponent(String(limit))}`,
  );
}

export function listBehaviorRules(classId: string): Promise<{ rules: BehaviorRule[] }> {
  return requestJson<{ rules: BehaviorRule[] }>(
    `/classes/${encodeURIComponent(classId)}/behavior/rules`,
  );
}

export function createBehaviorRule(
  classId: string,
  payload: CreateBehaviorRuleRequest,
): Promise<{ rule: BehaviorRule }> {
  return requestJson<{ rule: BehaviorRule }>(
    `/classes/${encodeURIComponent(classId)}/behavior/rules`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function deleteBehaviorRule(
  classId: string,
  ruleId: string,
): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/classes/${encodeURIComponent(classId)}/behavior/rules/${encodeURIComponent(ruleId)}`,
    {
      method: "DELETE",
    },
  );
}

export function awardClassroomBehavior(
  classId: string,
  payload: AwardBehaviorRequest,
): Promise<{ logs: BehaviorLog[] }> {
  return requestJson<{ logs: BehaviorLog[] }>(
    `/classes/${encodeURIComponent(classId)}/behavior/award`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function sendParentEncouragement(
  studentId: string,
  payload: CreateParentEncouragementRequest,
): Promise<ParentEncouragementMutationResponse> {
  return requestJson<ParentEncouragementMutationResponse>(
    `/parent/children/${encodeURIComponent(studentId)}/encouragements`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function fetchStudentEncouragements(
  limit = 20,
): Promise<StudentEncouragementsResponse> {
  return requestJson<StudentEncouragementsResponse>(
    `/student/encouragements?limit=${encodeURIComponent(String(limit))}`,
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

export function listSchoolTimetable(params?: {
  classId?: string;
  teacherUserId?: string;
  teacherName?: string;
  room?: string;
}): Promise<{ slots: TimetableSlot[]; teachers: string[]; rooms: string[] }> {
  const qs = new URLSearchParams();
  if (params?.classId) qs.set("classId", params.classId);
  if (params?.teacherUserId) qs.set("teacherUserId", params.teacherUserId);
  if (params?.teacherName) qs.set("teacherName", params.teacherName);
  if (params?.room) qs.set("room", params.room);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return requestJson<{ slots: TimetableSlot[]; teachers: string[]; rooms: string[] }>(
    `/school/timetable${suffix}`,
  );
}

export function bulkSaveSchoolTimetable(
  payload: TimetableBulkSaveRequest,
): Promise<TimetableBulkSaveResponse> {
  return requestJson<TimetableBulkSaveResponse>("/school/timetable/bulk", {
    method: "POST",
    body: JSON.stringify(payload),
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

export function acknowledgeAnnouncement(
  id: string,
): Promise<{ announcementId: string; acknowledged: boolean; acknowledgedAt: string }> {
  return requestJson<{ announcementId: string; acknowledged: boolean; acknowledgedAt: string }>(
    `/announcements/${encodeURIComponent(id)}/acknowledge`,
    { method: "POST" },
  );
}

export function fetchAnnouncementReceipts(id: string): Promise<AnnouncementReceiptsResponse> {
  return requestJson<AnnouncementReceiptsResponse>(
    `/announcements/${encodeURIComponent(id)}/receipts`,
  );
}

// -------------------- Phase 3: Student Super Learning Hub APIs --------------------

export function getBrowserTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof tz === "string" && tz.trim()) {
      return tz.trim();
    }
  } catch {
    // Fallback below
  }
  return "Asia/Shanghai";
}

function appendTimezoneParam(path: string): string {
  const tz = encodeURIComponent(getBrowserTimezone());
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}tz=${tz}`;
}

export function appendParentTimezoneParams(path: string, now: Date = new Date()): string {
  const withTz = appendTimezoneParam(path);
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const clientDate = `${y}-${m}-${d}`;
  const tzOffset = now.getTimezoneOffset();
  return `${withTz}&clientDate=${encodeURIComponent(clientDate)}&tzOffset=${encodeURIComponent(String(tzOffset))}`;
}

export function fetchStudentHub(signal?: AbortSignal): Promise<StudentHubResponse> {
  return requestJson<StudentHubResponse>(appendTimezoneParam("/student/hub"), { signal });
}

export function startStudentAssignment(
  assignmentId: string,
): Promise<StartAssignmentResponse> {
  return requestJson<StartAssignmentResponse>(
    `/assignments/${encodeURIComponent(assignmentId)}/start`,
    { method: "POST" },
  );
}

export function submitStudentAssignment(
  assignmentId: string,
  payload: StudentSubmitAssignmentRequest,
  options?: { offlineLabel?: string },
): Promise<{ submission: SubmissionItem & { quizAnswers?: QuizAnswerItem[] } }> {
  return requestJson<{ submission: SubmissionItem & { quizAnswers?: QuizAnswerItem[] } }>(
    `/assignments/${encodeURIComponent(assignmentId)}/submit`,
    {
      method: "POST",
      body: JSON.stringify(payload),
      offlineQueue: {
        enabled: true,
        label: options?.offlineLabel || "提交作业答案",
        category: "submission",
      },
    },
  );
}

export function listStudentMistakes(filters?: {
  subject?: string;
  masteryStatus?: string;
  difficulty?: string;
  q?: string;
  dueOnly?: boolean;
}): Promise<{ mistakes: MistakeNotebookItem[] }> {
  const params = new URLSearchParams();
  if (filters?.subject) params.set("subject", filters.subject);
  if (filters?.masteryStatus) params.set("masteryStatus", filters.masteryStatus);
  if (filters?.difficulty) params.set("difficulty", filters.difficulty);
  if (filters?.q) params.set("q", filters.q);
  if (filters?.dueOnly) params.set("dueOnly", "true");
  const qs = params.toString() ? `?${params.toString()}` : "";
  return requestJson<{ mistakes: MistakeNotebookItem[] }>(`/student/mistakes${qs}`);
}

export function listDueStudentMistakes(
  signal?: AbortSignal,
): Promise<DueMistakesResponse> {
  return requestJson<DueMistakesResponse>(appendTimezoneParam("/student/mistakes/due"), { signal });
}

export function getStudentMistakeReviewStats(
  signal?: AbortSignal,
): Promise<MistakeReviewStats> {
  return requestJson<MistakeReviewStats>(appendTimezoneParam("/student/mistakes/review-stats"), {
    signal,
  });
}

export function reviewStudentMistake(
  id: string,
  payload: { rating: FsrsRating; elapsedMs?: number },
): Promise<ReviewMistakeResponse> {
  return requestJson<ReviewMistakeResponse>(
    `/student/mistakes/${encodeURIComponent(id)}/review`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function undoStudentMistakeReview(
  id: string,
  payload: UndoReviewMistakeRequest,
): Promise<{ undone: boolean; mistake: MistakeNotebookItem }> {
  return requestJson<{ undone: boolean; mistake: MistakeNotebookItem }>(
    `/student/mistakes/${encodeURIComponent(id)}/review/undo`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function createStudentMistake(
  payload: CreateMistakeRequest,
): Promise<{ mistake: MistakeNotebookItem }> {
  return requestJson<{ mistake: MistakeNotebookItem }>("/student/mistakes", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function importMistakeFromSubmission(
  payload: ImportMistakeFromSubmissionRequest,
): Promise<ImportMistakeResponse> {
  return requestJson<ImportMistakeResponse>(
    "/student/mistakes/import-from-submission",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function updateStudentMistake(
  id: string,
  payload: UpdateMistakeRequest,
): Promise<{ mistake: MistakeNotebookItem }> {
  return requestJson<{ mistake: MistakeNotebookItem }>(
    `/student/mistakes/${encodeURIComponent(id)}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  );
}

export function deleteStudentMistake(id: string): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(`/student/mistakes/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export interface RecognizeStudentMistakePhotoRequest extends AIRequestProviderConfig {
  imageDataUrl: string;
  imageKey?: string;
  subject?: string;
}

export interface RecognizedMistakeDraft {
  subject: string;
  knowledgePoint: string;
  questionText: string;
  studentAnswer: string;
  correctAnswer: string;
  errorReason: string;
  isBlankQuestion?: boolean;
  guidanceMode?: string;
  answerGuardTriggered?: boolean;
}

export interface RecognizeStudentMistakePhotoResponse {
  recognized: boolean;
  reason?: string;
  draft: RecognizedMistakeDraft | null;
}

export interface StudentPracticeQuestionItem extends Omit<PracticeQuestionItem, "type"> {
  type: PracticeQuestionItem["type"] | "single_choice" | "multiple_choice" | "true_false" | string;
}

export interface StudentPracticeSession {
  id: string;
  schoolId: string;
  studentUserId: string;
  mistakeId: string | null;
  tutorSessionId?: string | null;
  textbookId?: string | null;
  chapterId?: string | null;
  subject: string;
  knowledgePoint: string;
  title: string;
  questions: StudentPracticeQuestionItem[];
  answers: PracticeAnswerResult[];
  score: number | null;
  maxScore: number;
  status: string;
  aiProvider?: string | null;
  aiModel?: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface GenerateStudentMistakePracticeRequest extends AIRequestProviderConfig {
  knowledgePoint?: string;
  questionCount?: number;
  textbookId?: string;
  chapterId?: string;
}

export interface GenerateStudentMistakePracticeResponse {
  session: StudentPracticeSession;
  provider?: string;
  model?: string;
  usedFallback?: boolean;
  degraded?: boolean;
  degradeReason?: string;
}

export interface SubmitStudentPracticeRequest extends AIRequestProviderConfig {
  answers: Array<{
    questionId: string;
    answer: string;
  }>;
}

export interface SubmitStudentPracticeResponse {
  session: StudentPracticeSession;
  alreadyCompleted?: boolean;
  updatedMistake?: MistakeNotebookItem;
  masteryUpdate?: Record<string, unknown>;
}

export function recognizeStudentMistakePhoto(
  payload: RecognizeStudentMistakePhotoRequest,
  options?: { signal?: AbortSignal },
): Promise<RecognizeStudentMistakePhotoResponse> {
  return requestJson<RecognizeStudentMistakePhotoResponse>(
    appendTimezoneParam("/student/mistakes/recognize-photo"),
    {
      method: "POST",
      headers: {
        "X-Timezone": getBrowserTimezone(),
      },
      body: JSON.stringify(payload),
      signal: options?.signal,
      timeoutMs: 45_000,
    },
  );
}

export function generateStudentMistakePractice(
  mistakeId: string,
  payload: GenerateStudentMistakePracticeRequest = {},
  options?: { signal?: AbortSignal },
): Promise<GenerateStudentMistakePracticeResponse> {
  return requestJson<GenerateStudentMistakePracticeResponse>(
    appendTimezoneParam(`/student/mistakes/${encodeURIComponent(mistakeId)}/practice`),
    {
      method: "POST",
      headers: {
        "X-Timezone": getBrowserTimezone(),
      },
      body: JSON.stringify(payload),
      signal: options?.signal,
      timeoutMs: 45_000,
    },
  );
}

export function submitStudentPracticeSession(
  sessionId: string,
  payload: SubmitStudentPracticeRequest,
  options?: { signal?: AbortSignal },
): Promise<SubmitStudentPracticeResponse> {
  return requestJson<SubmitStudentPracticeResponse>(
    appendTimezoneParam(`/student/practice/${encodeURIComponent(sessionId)}/submit`),
    {
      method: "POST",
      headers: {
        "X-Timezone": getBrowserTimezone(),
      },
      body: JSON.stringify(payload),
      signal: options?.signal,
      timeoutMs: 45_000,
    },
  );
}

export function listTutorSessions(): Promise<{ sessions: TutorSessionItem[] }> {
  return requestJson<{ sessions: TutorSessionItem[] }>("/student/tutor/sessions");
}

export function createTutorSession(
  payload: CreateTutorSessionRequest,
): Promise<TutorSessionDetail> {
  return requestJson<TutorSessionDetail>("/student/tutor/sessions", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function fetchTutorSessionDetail(
  sessionId: string,
  signal?: AbortSignal,
): Promise<TutorSessionDetail> {
  return requestJson<TutorSessionDetail>(
    `/student/tutor/sessions/${encodeURIComponent(sessionId)}`,
    { signal },
  );
}

export function streamTutorMessage(
  sessionId: string,
  payload: SendTutorMessageRequest,
  options?: { signal?: AbortSignal; onDelta?: (delta: string) => void },
): Promise<SendTutorMessageResponse> {
  return streamSSEPost<SendTutorMessageResponse>(
    `/student/tutor/sessions/${encodeURIComponent(sessionId)}/messages`,
    { ...payload, stream: true },
    options,
  );
}

export function deleteTutorSession(sessionId: string): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/student/tutor/sessions/${encodeURIComponent(sessionId)}`,
    { method: "DELETE" },
  );
}

export function fetchStudentProgress(signal?: AbortSignal): Promise<StudentProgressResponse> {
  return requestJson<StudentProgressResponse>("/student/progress", { signal });
}

// -------------------- Phase 4: Parent Companion & Home-School Communication Hub --------------------

export function fetchParentChildHub(
  studentId: string,
  signal?: AbortSignal,
): Promise<ParentChildHubResponse> {
  return requestJson<ParentChildHubResponse>(
    appendParentTimezoneParams(`/parent/children/${encodeURIComponent(studentId)}/hub`),
    { signal },
  );
}

export type ParentWeeklyReportWithChecklist = ParentWeeklyReportItem & {
  checklistState?: string[];
};

export interface UpdateParentWeeklyReportChecklistResponse {
  reportId: string;
  checklistState: string[];
}

export function listParentWeeklyReports(
  studentId: string,
  signal?: AbortSignal,
): Promise<{ reports: ParentWeeklyReportWithChecklist[] }> {
  return requestJson<{ reports: ParentWeeklyReportWithChecklist[] }>(
    `/parent/children/${encodeURIComponent(studentId)}/reports`,
    { signal },
  );
}

export function generateParentWeeklyReportApi(
  studentId: string,
  payload: GenerateParentWeeklyReportRequest,
): Promise<{ report: ParentWeeklyReportWithChecklist }> {
  return requestJson<{ report: ParentWeeklyReportWithChecklist }>(
    appendParentTimezoneParams(
      `/parent/children/${encodeURIComponent(studentId)}/reports/generate`,
    ),
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function updateParentWeeklyReportApi(
  studentId: string,
  reportId: string,
  payload: UpdateParentWeeklyReportRequest,
): Promise<{ report: ParentWeeklyReportWithChecklist }> {
  return requestJson<{ report: ParentWeeklyReportWithChecklist }>(
    `/parent/children/${encodeURIComponent(studentId)}/reports/${encodeURIComponent(reportId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
}

export function updateParentWeeklyReportChecklist(
  studentId: string,
  reportId: string,
  actionIds: string[],
): Promise<UpdateParentWeeklyReportChecklistResponse> {
  return requestJson<UpdateParentWeeklyReportChecklistResponse>(
    `/parent/children/${encodeURIComponent(studentId)}/reports/${encodeURIComponent(reportId)}/checklist`,
    {
      method: "PATCH",
      body: JSON.stringify({ actionIds }),
    },
  );
}

export function fetchBadgeSummary(
  options?: { skipMessages?: boolean },
  signal?: AbortSignal,
): Promise<BadgeSummaryResponse> {
  const query = options?.skipMessages ? "?skipMessages=1" : "";
  return requestJson<BadgeSummaryResponse>(`/badges/summary${query}`, {
    signal,
    background: true,
  });
}

export function fetchParentUnreadSummary(
  signal?: AbortSignal,
): Promise<ParentUnreadSummaryResponse> {
  return requestJson<ParentUnreadSummaryResponse>("/parent/unread-summary", { signal });
}

export function fetchParentThreads(
  studentId: string,
  signal?: AbortSignal,
): Promise<ParentThreadsResponse> {
  return requestJson<ParentThreadsResponse>(
    `/parent/children/${encodeURIComponent(studentId)}/threads`,
    { signal },
  );
}

export interface ThreadMessagesPaginationParams {
  limit?: number;
  beforeCursor?: string | null;
}

function buildThreadMessagesQuery(params?: ThreadMessagesPaginationParams): string {
  if (!params) return "";
  const query = new URLSearchParams();
  if (typeof params.limit === "number" && Number.isFinite(params.limit) && params.limit > 0) {
    query.set("limit", String(Math.floor(params.limit)));
  }
  if (typeof params.beforeCursor === "string" && params.beforeCursor.trim().length > 0) {
    query.set("beforeCursor", params.beforeCursor.trim());
  }
  const serialized = query.toString();
  return serialized ? `?${serialized}` : "";
}

export function fetchParentThreadMessages(
  studentId: string,
  teacherId: string,
  options?: AbortSignal | (ThreadMessagesPaginationParams & { signal?: AbortSignal }),
): Promise<ThreadMessagesResponse> {
  const isAbortSignal =
    typeof options === "object" &&
    options !== null &&
    "aborted" in options &&
    !("limit" in options) &&
    !("beforeCursor" in options) &&
    !("signal" in options);
  const signal = isAbortSignal ? (options as AbortSignal) : (options as { signal?: AbortSignal } | undefined)?.signal;
  const pagination = isAbortSignal ? undefined : (options as ThreadMessagesPaginationParams | undefined);
  const qs = buildThreadMessagesQuery(pagination);
  return requestJson<ThreadMessagesResponse>(
    `/parent/children/${encodeURIComponent(studentId)}/threads/${encodeURIComponent(teacherId)}/messages${qs}`,
    { signal },
  );
}

export function sendParentThreadMessageApi(
  studentId: string,
  teacherId: string,
  payload: SendHomeSchoolThreadMessageRequest,
  options?: { offlineLabel?: string },
): Promise<{ message: HomeSchoolThreadMessage }> {
  return requestJson<{ message: HomeSchoolThreadMessage }>(
    `/parent/children/${encodeURIComponent(studentId)}/threads/${encodeURIComponent(teacherId)}/messages`,
    {
      method: "POST",
      body: JSON.stringify(payload),
      offlineQueue: {
        enabled: true,
        label: options?.offlineLabel || "发送家校留言",
        category: "message",
      },
    },
  );
}

export function cancelScheduledParentMessageApi(
  studentId: string,
  teacherId: string,
  messageId: string,
): Promise<{ id: string; deliveryStatus: "cancelled"; cancelledAt: string }> {
  return requestJson<{ id: string; deliveryStatus: "cancelled"; cancelledAt: string }>(
    `/parent/children/${encodeURIComponent(studentId)}/threads/${encodeURIComponent(teacherId)}/messages/${encodeURIComponent(messageId)}/cancel`,
    { method: "POST" },
  );
}

export function sendScheduledParentMessageNowApi(
  studentId: string,
  teacherId: string,
  messageId: string,
): Promise<{ message: HomeSchoolThreadMessage }> {
  return requestJson<{ message: HomeSchoolThreadMessage }>(
    `/parent/children/${encodeURIComponent(studentId)}/threads/${encodeURIComponent(teacherId)}/messages/${encodeURIComponent(messageId)}/send-now`,
    { method: "POST" },
  );
}

export function fetchTeacherMessageThreads(
  classId?: string,
  signal?: AbortSignal,
  options?: { unreadOnly?: boolean },
): Promise<TeacherThreadsResponse> {
  const params = new URLSearchParams();
  if (classId) {
    params.set("classId", classId);
  }
  if (options?.unreadOnly) {
    params.set("unreadOnly", "1");
  }
  const qs = params.toString() ? `?${params.toString()}` : "";
  return requestJson<TeacherThreadsResponse>(`/teacher/messages/threads${qs}`, { signal });
}

export function fetchTeacherThreadMessages(
  studentId: string,
  parentId: string,
  options?: ThreadMessagesPaginationParams & { signal?: AbortSignal },
): Promise<ThreadMessagesResponse> {
  const qs = buildThreadMessagesQuery(options);
  return requestJson<ThreadMessagesResponse>(
    `/teacher/messages/threads/${encodeURIComponent(studentId)}/${encodeURIComponent(parentId)}${qs}`,
    options?.signal ? { signal: options.signal } : undefined,
  );
}

export function sendTeacherThreadMessageApi(
  studentId: string,
  parentId: string,
  payload: SendHomeSchoolThreadMessageRequest,
  options?: { offlineLabel?: string },
): Promise<{ message: HomeSchoolThreadMessage }> {
  return requestJson<{ message: HomeSchoolThreadMessage }>(
    `/teacher/messages/threads/${encodeURIComponent(studentId)}/${encodeURIComponent(parentId)}`,
    {
      method: "POST",
      body: JSON.stringify(payload),
      offlineQueue: {
        enabled: true,
        label: options?.offlineLabel || "发送家校书信",
        category: "message",
      },
    },
  );
}

export function buildStorageDownloadUrl(
  key: string,
  disposition?: "attachment" | "inline",
): string {
  const params = new URLSearchParams({ key });
  if (disposition) {
    params.set("disposition", disposition);
  }
  return `${API_BASE}/storage/download?${params.toString()}`;
}

// -------------------- Phase 5: Built-in K12 Textbook & Curriculum Catalog --------------------

export function fetchTextbooks(
  params?: {
    region?: string;
    stage?: K12Stage;
    schoolSystem?: SchoolSystem;
    grade?: number;
    semester?: string;
    subject?: string;
    publisher?: string;
    q?: string;
    hasPdf?: boolean;
  },
  signal?: AbortSignal,
): Promise<{ textbooks: TextbookSummary[]; facets?: TextbookCatalogFacets }> {
  const qs = new URLSearchParams();
  if (params?.region) qs.set("region", params.region);
  if (params?.stage) qs.set("stage", params.stage);
  if (params?.schoolSystem) qs.set("school_system", params.schoolSystem);
  if (params?.grade) qs.set("grade", String(params.grade));
  if (params?.semester) qs.set("semester", params.semester);
  if (params?.subject) qs.set("subject", params.subject);
  if (params?.publisher) qs.set("publisher", params.publisher);
  if (params?.q) qs.set("q", params.q);
  if (typeof params?.hasPdf === "boolean") qs.set("hasPdf", String(params.hasPdf));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return requestJson<{ textbooks: TextbookSummary[]; facets?: TextbookCatalogFacets }>(
    `/textbooks${suffix}`,
    { signal },
  );
}

export function createCustomTextbookApi(
  payload: CreateCustomTextbookRequest,
): Promise<CreateCustomTextbookResponse> {
  return requestJson<CreateCustomTextbookResponse>("/textbooks/custom", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateTextbookChaptersApi(
  textbookId: string,
  payload: UpdateTextbookChaptersRequest,
): Promise<UpdateTextbookChaptersResponse> {
  return requestJson<UpdateTextbookChaptersResponse>(
    `/textbooks/${encodeURIComponent(textbookId)}/chapters`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
}

export function deleteCustomTextbookApi(
  textbookId: string,
): Promise<{ deleted: boolean; id: string }> {
  return requestJson<{ deleted: boolean; id: string }>(
    `/textbooks/custom/${encodeURIComponent(textbookId)}`,
    {
      method: "DELETE",
    },
  );
}

export function fetchTextbookDetail(
  textbookId: string,
  signal?: AbortSignal,
): Promise<TextbookDetailResponse> {
  return requestJson<TextbookDetailResponse>(`/textbooks/${encodeURIComponent(textbookId)}`, {
    signal,
  });
}

export function fetchWorkbenchTextbooks(
  params?: { studentId?: string },
  signal?: AbortSignal,
): Promise<{ items: WorkbenchTextbookItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params?.studentId) qs.set("studentId", params.studentId);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return requestJson<{ items: WorkbenchTextbookItem[]; total: number }>(
    `/textbooks/workbench${suffix}`,
    { signal },
  );
}

export function addWorkbenchTextbooks(payload: {
  textbookId?: string;
  textbookIds?: string[];
  note?: string;
}): Promise<{ added: unknown[]; item?: unknown }> {
  return requestJson<{ added: unknown[]; item?: unknown }>("/textbooks/workbench", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function removeWorkbenchTextbook(
  textbookId: string,
): Promise<{ deleted: boolean; textbookId: string }> {
  return requestJson<{ deleted: boolean; textbookId: string }>(
    `/textbooks/workbench/${encodeURIComponent(textbookId)}`,
    { method: "DELETE" },
  );
}

// -------------------- Loop 8: Textbook Progress, Knowledge Graph (BKT) & OER Bank --------------------

export function fetchStudentTextbookProgress(
  textbookId: string,
  signal?: AbortSignal,
): Promise<TextbookProgressResponse> {
  return requestJson<TextbookProgressResponse>(
    `/student/textbooks/${encodeURIComponent(textbookId)}/progress`,
    { signal },
  );
}

export function updateStudentChapterProgress(
  textbookId: string,
  chapterId: string,
  payload: { status?: ChapterProgressStatus; isBookmarked?: boolean; notes?: string },
): Promise<{ progress: StudentChapterProgressItem }> {
  return requestJson<{ progress: StudentChapterProgressItem }>(
    `/student/textbooks/${encodeURIComponent(textbookId)}/chapters/${encodeURIComponent(chapterId)}/progress`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  );
}

export function fetchStudentKnowledgeGraph(
  subject?: string,
  signal?: AbortSignal,
): Promise<KnowledgeGraphResponse> {
  const qs = subject ? `?subject=${encodeURIComponent(subject)}` : "";
  return requestJson<KnowledgeGraphResponse>(`/student/knowledge-graph${qs}`, { signal });
}

export function fetchOerQuestionsApi(
  filters?: OerQuestionsQuery,
  signal?: AbortSignal,
): Promise<{ questions: OerQuestionItem[] }> {
  const qs = new URLSearchParams();
  if (filters?.subjectCode?.trim()) qs.set("subjectCode", filters.subjectCode.trim());
  if (filters?.difficulty?.trim()) qs.set("difficulty", filters.difficulty.trim());
  if (filters?.knowledgeNodeId?.trim()) qs.set("knowledgeNodeId", filters.knowledgeNodeId.trim());
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return requestJson<{ questions: OerQuestionItem[] }>(`/oer/questions${suffix}`, { signal });
}

// -------------------- Loop 9: Leave Requests, Rich Messaging, Profile/Sessions & Notifications --------------------

export function fetchParentLeaveRequests(
  studentId: string,
  signal?: AbortSignal,
): Promise<{ leaveRequests: LeaveRequest[] }> {
  return requestJson<{ leaveRequests: LeaveRequest[] }>(
    `/parent/children/${encodeURIComponent(studentId)}/leave-requests`,
    { signal },
  );
}

export function createParentLeaveRequestApi(
  studentId: string,
  payload: CreateLeaveRequestInput,
): Promise<{ leaveRequest: LeaveRequest }> {
  return requestJson<{ leaveRequest: LeaveRequest }>(
    `/parent/children/${encodeURIComponent(studentId)}/leave-requests`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function cancelParentLeaveRequestApi(
  studentId: string,
  requestId: string,
): Promise<{ leaveRequest: LeaveRequest }> {
  return requestJson<{ leaveRequest: LeaveRequest }>(
    `/parent/children/${encodeURIComponent(studentId)}/leave-requests/${encodeURIComponent(requestId)}/cancel`,
    { method: "PATCH" },
  );
}

export function fetchClassLeaveRequests(
  classId: string,
  status?: string,
  signal?: AbortSignal,
): Promise<{ leaveRequests: LeaveRequest[] }> {
  const qs = status ? `?status=${encodeURIComponent(status)}` : "";
  return requestJson<{ leaveRequests: LeaveRequest[] }>(
    `/classes/${encodeURIComponent(classId)}/leave-requests${qs}`,
    { signal },
  );
}

export function reviewClassLeaveRequestApi(
  classId: string,
  requestId: string,
  payload: ReviewLeaveRequestInput,
  signal?: AbortSignal,
): Promise<ReviewLeaveRequestResponse> {
  return requestJson<ReviewLeaveRequestResponse>(
    `/classes/${encodeURIComponent(classId)}/leave-requests/${encodeURIComponent(requestId)}/review`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
      signal,
    },
  );
}

export function recallMessageApi(
  messageId: string,
): Promise<{ id: string; recalledAt: string; recalledBy: string }> {
  return requestJson<{ id: string; recalledAt: string; recalledBy: string }>(
    `/messages/${encodeURIComponent(messageId)}/recall`,
    { method: "DELETE" },
  );
}

export function fetchActiveSessionsApi(
  signal?: AbortSignal,
): Promise<ActiveSessionsResponse> {
  return requestJson<ActiveSessionsResponse>("/auth/sessions", { signal });
}

export function revokeSessionApi(
  sessionId: string,
): Promise<{ ok: boolean; sessionId: string; isCurrent: boolean }> {
  return requestJson<{ ok: boolean; sessionId: string; isCurrent: boolean }>(
    `/auth/sessions/${encodeURIComponent(sessionId)}`,
    { method: "DELETE" },
  );
}

export function revokeAllSessionsApi(
  keepCurrent: boolean,
): Promise<{ ok: boolean; keepCurrent: boolean }> {
  return requestJson<{ ok: boolean; keepCurrent: boolean }>("/auth/sessions/revoke-all", {
    method: "POST",
    body: JSON.stringify({ keepCurrent }),
  });
}

export function fetchOAuthProvidersApi(
  signal?: AbortSignal,
): Promise<OAuthProvidersResponse> {
  return requestJson<OAuthProvidersResponse>("/auth/oauth/providers", { signal });
}

export function buildOAuthStartUrl(provider: string, returnTo = "/"): string {
  const qs = new URLSearchParams({ mode: "login" });
  if (returnTo && returnTo.startsWith("/") && !returnTo.startsWith("//")) {
    qs.set("returnTo", returnTo);
  }
  return `${API_BASE}/auth/oauth/${encodeURIComponent(provider)}/start?${qs.toString()}`;
}

export function fetchUserIdentitiesApi(
  signal?: AbortSignal,
): Promise<UserIdentitiesResponse> {
  return requestJson<UserIdentitiesResponse>("/auth/identities", { signal });
}

export function startOAuthBindApi(
  provider: string,
  returnTo = "/",
): Promise<{ provider: string; authUrl: string }> {
  const qs = new URLSearchParams();
  if (returnTo && returnTo.startsWith("/") && !returnTo.startsWith("//")) {
    qs.set("returnTo", returnTo);
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return requestJson<{ provider: string; authUrl: string }>(
    `/auth/identities/${encodeURIComponent(provider)}/bind/start${suffix}`,
    { method: "POST" },
  );
}

export function unbindUserIdentityApi(
  provider: string,
): Promise<{ ok: boolean; provider: string }> {
  return requestJson<{ ok: boolean; provider: string }>(
    `/auth/identities/${encodeURIComponent(provider)}`,
    { method: "DELETE" },
  );
}

export function getOAuthProviderDisplayName(provider?: string | null): string {
  switch ((provider ?? "").trim().toLowerCase()) {
    case "google":
      return "Google";
    case "microsoft":
      return "Microsoft";
    case "wechat":
      return "微信";
    case "dingtalk":
      return "钉钉";
    default:
      return provider?.trim() || "第三方账号";
  }
}

export function formatOAuthErrorMessage(
  code?: string | null,
  provider?: string | null,
): string {
  const name = getOAuthProviderDisplayName(provider);
  switch ((code ?? "").trim().toUpperCase()) {
    case "OAUTH_ACCOUNT_NOT_LINKED":
      return `该 ${name} 账号尚未绑定站内账号（或邮箱未通过验证）。请先使用账号密码或学号登录，并在「账号安全与设备」中手动绑定。`;
    case "OAUTH_STATE_INVALID":
      return `${name} 登录状态已失效或已被使用，请重新点击免登按钮发起授权。`;
    case "OAUTH_NONCE_MISMATCH":
      return `${name} 身份令牌安全校验失败，请重新发起登录。`;
    case "OAUTH_ACCESS_DENIED":
      return `您已取消 ${name} 授权登录，可随时重新尝试或使用密码登录。`;
    case "OAUTH_PROVIDER_DISABLED":
      return `${name} 免登服务当前未启用，请使用账号密码或学号登录。`;
    case "OAUTH_IDENTITY_ALREADY_BOUND":
      return `该 ${name} 账号已绑定到其他站内用户，请先解绑或切换对应账号。`;
    case "OAUTH_PROVIDER_ALREADY_BOUND":
      return `当前账号已绑定 ${name}，如需更换请先解绑原账号。`;
    default:
      return `${name} 免登回调失败，请重新尝试或改用账号密码登录。`;
  }
}

export function fetchNotificationsApi(
  params?: { unreadOnly?: boolean; category?: string; limit?: number; offset?: number },
  signal?: AbortSignal,
): Promise<NotificationListResponse> {
  const qs = new URLSearchParams();
  if (params?.unreadOnly) qs.set("unreadOnly", "1");
  if (params?.category) qs.set("category", params.category);
  if (typeof params?.limit === "number") qs.set("limit", String(params.limit));
  if (typeof params?.offset === "number") qs.set("offset", String(params.offset));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return requestJson<NotificationListResponse>(`/notifications${suffix}`, { signal });
}

export function markNotificationReadApi(
  id: string,
): Promise<{ notification: NotificationItem }> {
  return requestJson<{ notification: NotificationItem }>(
    `/notifications/${encodeURIComponent(id)}/read`,
    { method: "POST" },
  );
}

export function markAllNotificationsReadApi(): Promise<{
  markedReadCount: number;
  unreadCount: number;
}> {
  return requestJson<{ markedReadCount: number; unreadCount: number }>("/notifications/read-all", {
    method: "POST",
  });
}

export function fetchNotificationPreferencesApi(
  signal?: AbortSignal,
): Promise<{ preferences: NotificationPreferences }> {
  return requestJson<{ preferences: NotificationPreferences }>("/notification-preferences", {
    signal,
  });
}

export function updateNotificationPreferencesApi(
  payload: UpdateNotificationPreferencesRequest,
): Promise<{ preferences: NotificationPreferences }> {
  return requestJson<{ preferences: NotificationPreferences }>("/notification-preferences", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export function fetchParentWeeklyEmailSummaryPreviewApi(
  studentId: string,
  signal?: AbortSignal,
): Promise<ParentWeeklyEmailSummaryPreviewResponse> {
  return requestJson<ParentWeeklyEmailSummaryPreviewResponse>(
    `/parent/children/${encodeURIComponent(studentId)}/weekly-email-summary/preview`,
    { signal },
  );
}

export function sendTestParentWeeklyEmailSummaryApi(
  studentId: string,
): Promise<SendTestParentWeeklyEmailSummaryResponse> {
  return requestJson<SendTestParentWeeklyEmailSummaryResponse>(
    `/parent/children/${encodeURIComponent(studentId)}/weekly-email-summary/test`,
    { method: "POST" },
  );
}

// -------------------- Loop 10: BYOD Textbook Documents, Courseware Parsing & Annotations --------------------

export function registerAndParseDocumentApi(
  payload: RegisterParseDocumentRequest,
): Promise<TextbookDocumentDetailResponse> {
  return requestJson<TextbookDocumentDetailResponse>("/documents/parse", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function createDocumentAnnotationApi(
  documentId: string,
  payload: CreateDocumentAnnotationRequest,
): Promise<{ annotation: TextbookAnnotationItem }> {
  return requestJson<{ annotation: TextbookAnnotationItem }>(
    `/documents/${encodeURIComponent(documentId)}/annotations`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function updateDocumentAnnotationApi(
  documentId: string,
  annotationId: string,
  payload: UpdateDocumentAnnotationRequest,
): Promise<{ annotation: TextbookAnnotationItem }> {
  return requestJson<{ annotation: TextbookAnnotationItem }>(
    `/documents/${encodeURIComponent(documentId)}/annotations/${encodeURIComponent(annotationId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
}

export function deleteDocumentAnnotationApi(
  documentId: string,
  annotationId: string,
): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/documents/${encodeURIComponent(documentId)}/annotations/${encodeURIComponent(annotationId)}`,
    { method: "DELETE" },
  );
}

// -------------------- Wave 2 & 3: Persistent Global Agent Runtime & HITL --------------------

export function listAgentSessionsApi(
  params?: { studentId?: string; q?: string; limit?: number },
  signal?: AbortSignal,
): Promise<{ sessions: AgentSessionItem[] }> {
  const qs = new URLSearchParams();
  if (params?.studentId) qs.set("studentId", params.studentId);
  if (params?.q && params.q.trim()) qs.set("q", params.q.trim());
  if (typeof params?.limit === "number") qs.set("limit", String(params.limit));
  const query = qs.toString() ? `?${qs.toString()}` : "";
  return requestJson<{ sessions: AgentSessionItem[] }>(`/agent/sessions${query}`, { signal });
}

export function createAgentSessionApi(payload?: {
  title?: string;
  studentId?: string;
}): Promise<{ session: AgentSessionItem }> {
  return requestJson<{ session: AgentSessionItem }>("/agent/sessions", {
    method: "POST",
    body: JSON.stringify(payload ?? {}),
  });
}

export function renameAgentSessionApi(
  sessionId: string,
  title: string,
): Promise<{ session: AgentSessionItem }> {
  return requestJson<{ session: AgentSessionItem }>(
    `/agent/sessions/${encodeURIComponent(sessionId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ title }),
    },
  );
}

export function archiveAgentSessionApi(
  sessionId: string,
): Promise<{ session: AgentSessionItem }> {
  return requestJson<{ session: AgentSessionItem }>(
    `/agent/sessions/${encodeURIComponent(sessionId)}`,
    {
      method: "DELETE",
    },
  );
}

export interface InvokeAgentCardToolRequest {
  toolName: string;
  args?: Record<string, unknown>;
  cardId?: string;
  actionId?: string;
  label?: string;
  locale?: string;
  agentContext?: AgentContextPayload;
}

export interface InvokeAgentCardToolResponse {
  status: "completed" | "awaiting_confirmation" | "failed";
  session: AgentSessionItem;
  run: AgentRunItem;
  steps: AgentRunStepItem[];
  resultCard?: AgentResultCard;
  pendingAction?: AgentPendingActionItem;
  errorCode?: string;
  errorMessage?: string;
}

export function invokeAgentCardToolApi(
  sessionId: string,
  payload: InvokeAgentCardToolRequest,
): Promise<InvokeAgentCardToolResponse> {
  return requestJson<InvokeAgentCardToolResponse>(
    `/agent/sessions/${encodeURIComponent(sessionId)}/actions/invoke`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function fetchAgentSessionDetailApi(
  sessionId: string,
  signal?: AbortSignal,
): Promise<AgentSessionDetailResponse> {
  return requestJson<AgentSessionDetailResponse>(
    `/agent/sessions/${encodeURIComponent(sessionId)}`,
    { signal },
  );
}

export function createAgentRunApi(
  payload: CreateAgentRunRequest,
  signal?: AbortSignal,
): Promise<CreateAgentRunResponse> {
  const headers: Record<string, string> = {};
  if (payload.apiKey && payload.apiKey.trim()) {
    headers["X-AI-BYOK"] = "1";
  }
  return requestJson<CreateAgentRunResponse>("/agent/runs", {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal,
  });
}

export function fetchAgentRunDetailApi(
  runId: string,
  afterSeq = 0,
  signal?: AbortSignal,
): Promise<AgentRunDetailResponse> {
  const qs = afterSeq > 0 ? `?afterSeq=${Math.floor(afterSeq)}` : "";
  return requestJson<AgentRunDetailResponse>(
    `/agent/runs/${encodeURIComponent(runId)}${qs}`,
    { signal },
  );
}

const DEFAULT_AGENT_SSE_MAX_RECONNECT_ATTEMPTS = 3;
const DEFAULT_AGENT_SSE_RECONNECT_BASE_DELAY_MS = 300;
const DEFAULT_AGENT_SSE_RECONNECT_MAX_DELAY_MS = 4_000;
const AGENT_RUN_TERMINAL_OR_PAUSED_STATUSES = new Set<string>([
  "completed",
  "failed",
  "cancelled",
  "timed_out",
  "awaiting_confirmation",
]);

export interface AgentRunEventStreamHandlers {
  signal?: AbortSignal;
  lastEventId?: string;
  maxReconnectAttempts?: number;
  reconnectBaseDelayMs?: number;
  reconnectMaxDelayMs?: number;
  onSnapshot?: (snapshot: {
    run: AgentRunItem;
    pendingActions?: AgentPendingActionItem[];
    lastSeq?: number;
  }) => void;
  onDelta?: (delta: {
    runId: string;
    delta: string;
    provider?: string;
    model?: string;
    seq?: number;
    eventId?: string;
  }) => void;
  onCardPreview?: (event: {
    runId: string;
    seq?: number;
    eventId?: string;
    toolCallId?: string;
    toolName?: string;
    cardPreview: AgentCardPreviewEvent;
  }) => void;
  onCitationDelta?: (event: {
    runId: string;
    seq?: number;
    eventId?: string;
    toolCallId?: string;
    toolName?: string;
    citations: AgentCitationItem[];
  }) => void;
  onRunSteered?: (event: {
    runId: string;
    seq?: number;
    eventId?: string;
    runSteered: AgentRunSteeredEvent;
  }) => void;
  onStep?: (step: AgentRunStepItem) => void;
  onSync?: (sync: {
    run: AgentRunItem;
    pendingActions: AgentPendingActionItem[];
    lastSeq: number;
  }) => void;
  onDone?: (done: { runId: string; status: AgentRunItem["status"]; lastSeq: number }) => void;
}

export async function streamAgentRunEventsApi(
  runId: string,
  afterSeq = 0,
  handlers: AgentRunEventStreamHandlers = {},
): Promise<{
  run?: AgentRunItem;
  pendingActions?: AgentPendingActionItem[];
  lastSeq: number;
  lastEventId?: string;
  status?: AgentRunItem["status"];
}> {
  const startedAt = Date.now();
  const maxReconnectAttempts = Math.max(
    0,
    handlers.maxReconnectAttempts ?? DEFAULT_AGENT_SSE_MAX_RECONNECT_ATTEMPTS,
  );
  const reconnectBaseDelayMs = Math.max(
    0,
    handlers.reconnectBaseDelayMs ?? DEFAULT_AGENT_SSE_RECONNECT_BASE_DELAY_MS,
  );
  const reconnectMaxDelayMs = Math.max(
    reconnectBaseDelayMs,
    handlers.reconnectMaxDelayMs ?? DEFAULT_AGENT_SSE_RECONNECT_MAX_DELAY_MS,
  );

  let latestSeq = afterSeq;
  let currentLastEventId = handlers.lastEventId?.trim() || "";
  let latestRun: AgentRunItem | undefined;
  let latestPendingActions: AgentPendingActionItem[] | undefined;
  let latestStatus: AgentRunItem["status"] | undefined;
  let receivedDone = false;

  const isFinished = () =>
    receivedDone || Boolean(latestStatus && AGENT_RUN_TERMINAL_OR_PAUSED_STATUSES.has(latestStatus));

  for (let attempt = 0; attempt <= maxReconnectAttempts; attempt++) {
    if (handlers.signal?.aborted) {
      throw createAbortError();
    }

    const qs = latestSeq > 0 ? `?afterSeq=${Math.floor(latestSeq)}` : "";
    const relativePath = `/agent/runs/${encodeURIComponent(runId)}/events${qs}`;
    const streamPath = `${API_BASE}${relativePath}`;
    const headers: Record<string, string> = {
      Accept: "text/event-stream, application/json",
    };
    if (currentLastEventId) {
      headers["Last-Event-ID"] = currentLastEventId;
    }

    let response: Response;
    try {
      response = await fetch(streamPath, {
        method: "GET",
        credentials: "include",
        headers,
        signal: handlers.signal,
      });
    } catch (err) {
      if (isAbortError(err) || handlers.signal?.aborted) {
        throw err;
      }
      if (attempt < maxReconnectAttempts) {
        const delayMs = Math.min(reconnectMaxDelayMs, reconnectBaseDelayMs * 2 ** attempt);
        await sleepWithAbort(delayMs, handlers.signal);
        continue;
      }
      const networkErr = wrapNetworkError(err, "Agent event stream network error");
      reportApiError({
        path: streamPath,
        method: "GET",
        code: networkErr.code,
        message: networkErr.rawMessage,
        durationMs: Date.now() - startedAt,
        error: networkErr,
      });
      throw networkErr;
    }

    const responseRequestId = extractResponseRequestId(response);

    if (!response.ok) {
      const retryableStatus =
        response.status === 500 || RETRYABLE_GET_STATUSES.has(response.status);
      if (retryableStatus && attempt < maxReconnectAttempts) {
        const delayMs = Math.min(reconnectMaxDelayMs, reconnectBaseDelayMs * 2 ** attempt);
        await sleepWithAbort(delayMs, handlers.signal);
        continue;
      }
      throw await buildAndReportHttpError(response, {
        path: relativePath,
        method: "GET",
        startedAt,
        fallbackMessage: `Request failed (${response.status})`,
      });
    }

    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("text/event-stream") || !response.body) {
      const json = (await response.json()) as AgentRunDetailResponse;
      for (const step of json.steps ?? []) {
        if (typeof step.seq === "number") {
          latestSeq = Math.max(latestSeq, step.seq);
          currentLastEventId = String(step.seq);
        }
        handlers.onStep?.(step);
      }
      const nextLastSeq = Math.max(latestSeq, json.lastSeq ?? afterSeq);
      handlers.onSync?.({
        run: json.run,
        pendingActions: json.pendingActions ?? [],
        lastSeq: nextLastSeq,
      });
      handlers.onDone?.({
        runId: json.run.id,
        status: json.run.status,
        lastSeq: nextLastSeq,
      });
      return {
        run: json.run,
        pendingActions: json.pendingActions,
        lastSeq: nextLastSeq,
        lastEventId: currentLastEventId || undefined,
        status: json.run.status,
      };
    }

    let explicitStreamError = false;
    try {
      await readSseResponseStream(response.body, (eventName, parsed, eventId) => {
        const trimmedEventId = eventId?.trim();
        if (trimmedEventId) {
          currentLastEventId = trimmedEventId;
        }

        if (eventName === "snapshot") {
          const snapPayload = parsed as unknown as {
            run?: AgentRunItem;
            pendingActions?: AgentPendingActionItem[];
            lastSeq?: number;
          };
          if (snapPayload.run) {
            latestRun = snapPayload.run;
            latestStatus = snapPayload.run.status;
            if (typeof snapPayload.run.lastSeq === "number") {
              latestSeq = Math.max(latestSeq, snapPayload.run.lastSeq);
            }
            if (typeof snapPayload.lastSeq === "number") {
              latestSeq = Math.max(latestSeq, snapPayload.lastSeq);
            }
            if (snapPayload.pendingActions) {
              latestPendingActions = snapPayload.pendingActions;
            }
            handlers.onSnapshot?.({
              run: snapPayload.run,
              pendingActions: snapPayload.pendingActions,
              lastSeq: snapPayload.lastSeq ?? snapPayload.run.lastSeq,
            });
          }
        } else if (eventName === "delta") {
          const seq = typeof parsed.seq === "number" ? parsed.seq : undefined;
          if (!trimmedEventId && typeof seq === "number" && seq > 0) {
            currentLastEventId = `ephemeral:${seq}`;
          }
          const deltaText = typeof parsed.delta === "string" ? parsed.delta : "";
          if (deltaText) {
            handlers.onDelta?.({
              runId: typeof parsed.runId === "string" ? parsed.runId : runId,
              delta: deltaText,
              provider: typeof parsed.provider === "string" ? parsed.provider : undefined,
              model: typeof parsed.model === "string" ? parsed.model : undefined,
              seq,
              eventId: trimmedEventId || (typeof seq === "number" && seq > 0 ? `ephemeral:${seq}` : undefined),
            });
          }
        } else if (eventName === "card_preview") {
          const seq = typeof parsed.seq === "number" ? parsed.seq : undefined;
          if (!trimmedEventId && typeof seq === "number" && seq > 0) {
            currentLastEventId = `ephemeral:${seq}`;
          }
          const rawPreview =
            parsed.cardPreview && typeof parsed.cardPreview === "object"
              ? (parsed.cardPreview as AgentCardPreviewEvent)
              : undefined;
          if (rawPreview) {
            handlers.onCardPreview?.({
              runId: typeof parsed.runId === "string" ? parsed.runId : runId,
              seq,
              eventId: trimmedEventId || (typeof seq === "number" && seq > 0 ? `ephemeral:${seq}` : undefined),
              toolCallId: typeof parsed.toolCallId === "string" ? parsed.toolCallId : rawPreview.toolCallId,
              toolName: typeof parsed.toolName === "string" ? parsed.toolName : rawPreview.toolName,
              cardPreview: rawPreview,
            });
          }
        } else if (eventName === "citation_delta") {
          const seq = typeof parsed.seq === "number" ? parsed.seq : undefined;
          if (!trimmedEventId && typeof seq === "number" && seq > 0) {
            currentLastEventId = `ephemeral:${seq}`;
          }
          const rawCitations = Array.isArray(parsed.citations)
            ? (parsed.citations as AgentCitationItem[])
            : [];
          if (rawCitations.length > 0) {
            handlers.onCitationDelta?.({
              runId: typeof parsed.runId === "string" ? parsed.runId : runId,
              seq,
              eventId: trimmedEventId || (typeof seq === "number" && seq > 0 ? `ephemeral:${seq}` : undefined),
              toolCallId: typeof parsed.toolCallId === "string" ? parsed.toolCallId : undefined,
              toolName: typeof parsed.toolName === "string" ? parsed.toolName : undefined,
              citations: rawCitations,
            });
          }
        } else if (eventName === "run.steered") {
          const seq = typeof parsed.seq === "number" ? parsed.seq : undefined;
          if (!trimmedEventId && typeof seq === "number" && seq > 0) {
            currentLastEventId = `ephemeral:${seq}`;
          }
          const rawSteered =
            parsed.runSteered && typeof parsed.runSteered === "object"
              ? (parsed.runSteered as AgentRunSteeredEvent)
              : typeof parsed.steerId === "string" && typeof parsed.message === "string"
                ? ({
                    steerId: parsed.steerId,
                    runId: typeof parsed.runId === "string" ? parsed.runId : runId,
                    message: parsed.message,
                    step: typeof parsed.step === "number" ? parsed.step : undefined,
                    injectedAt:
                      typeof parsed.injectedAt === "string"
                        ? parsed.injectedAt
                        : new Date().toISOString(),
                  } satisfies AgentRunSteeredEvent)
                : undefined;
          if (rawSteered) {
            handlers.onRunSteered?.({
              runId: typeof parsed.runId === "string" ? parsed.runId : runId,
              seq,
              eventId:
                trimmedEventId || (typeof seq === "number" && seq > 0 ? `ephemeral:${seq}` : undefined),
              runSteered: rawSteered,
            });
          }
        } else if (eventName === "step") {
          const step = parsed as unknown as AgentRunStepItem;
          if (typeof step.seq === "number") {
            latestSeq = Math.max(latestSeq, step.seq);
            if (!trimmedEventId) {
              currentLastEventId = String(step.seq);
            }
          }
          handlers.onStep?.(step);
        } else if (eventName === "sync") {
          const syncPayload = parsed as unknown as {
            run: AgentRunItem;
            pendingActions: AgentPendingActionItem[];
            lastSeq: number;
          };
          latestRun = syncPayload.run;
          latestPendingActions = syncPayload.pendingActions;
          latestStatus = syncPayload.run?.status;
          if (typeof syncPayload.lastSeq === "number") {
            latestSeq = Math.max(latestSeq, syncPayload.lastSeq);
          }
          handlers.onSync?.(syncPayload);
        } else if (eventName === "done") {
          const donePayload = parsed as unknown as {
            runId: string;
            status: AgentRunItem["status"];
            lastSeq: number;
          };
          receivedDone = true;
          latestStatus = donePayload.status;
          if (typeof donePayload.lastSeq === "number") {
            latestSeq = Math.max(latestSeq, donePayload.lastSeq);
          }
          handlers.onDone?.(donePayload);
        } else if (eventName === "error") {
          explicitStreamError = true;
          const errObj =
            parsed.error && typeof parsed.error === "object"
              ? (parsed.error as { code?: string; message?: string })
              : undefined;
          const flatMsg = typeof parsed.message === "string" ? parsed.message : undefined;
          const flatCode = typeof parsed.code === "string" ? parsed.code : undefined;
          const strErr = typeof parsed.error === "string" ? parsed.error : undefined;
          throw createLocalizedApiError({
            status: 502,
            rawMessage: errObj?.message || flatMsg || strErr || "Agent stream error",
            code: errObj?.code || flatCode || "AI_ERROR",
            requestId: responseRequestId,
          });
        }
      });
    } catch (err) {
      if (isAbortError(err) || handlers.signal?.aborted) {
        throw err;
      }
      if (!explicitStreamError && attempt < maxReconnectAttempts && !isFinished()) {
        const delayMs = Math.min(reconnectMaxDelayMs, reconnectBaseDelayMs * 2 ** attempt);
        await sleepWithAbort(delayMs, handlers.signal);
        continue;
      }
      const streamErr =
        err instanceof ApiError ? err : wrapNetworkError(err, "Agent event stream failed");
      reportApiError({
        path: streamPath,
        method: "GET",
        status: streamErr.status || 502,
        code: streamErr.code || "AGENT_SSE_ERROR",
        message: streamErr.rawMessage,
        requestId: responseRequestId,
        durationMs: Date.now() - startedAt,
        error: streamErr,
      });
      throw streamErr;
    }

    if (isFinished() || handlers.signal?.aborted) {
      break;
    }

    if (attempt < maxReconnectAttempts) {
      const delayMs = Math.min(reconnectMaxDelayMs, reconnectBaseDelayMs * 2 ** attempt);
      await sleepWithAbort(delayMs, handlers.signal);
      continue;
    }
  }

  return {
    run: latestRun,
    pendingActions: latestPendingActions,
    lastSeq: latestSeq,
    lastEventId: currentLastEventId || undefined,
    status: latestStatus,
  };
}

export function cancelAgentRunApi(runId: string): Promise<{ run: AgentRunItem }> {
  return requestJson<{ run: AgentRunItem }>(
    `/agent/runs/${encodeURIComponent(runId)}/cancel`,
    { method: "POST" },
  );
}

export function steerAgentRunApi(
  runId: string,
  payload: AgentSteerRunRequest,
): Promise<AgentSteerRunResponse> {
  return requestJson<AgentSteerRunResponse>(
    `/agent/runs/${encodeURIComponent(runId)}/steer`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function listAgentSessionQueueApi(
  sessionId: string,
  signal?: AbortSignal,
): Promise<AgentSessionQueueResponse> {
  return requestJson<AgentSessionQueueResponse>(
    `/agent/sessions/${encodeURIComponent(sessionId)}/queue`,
    { signal },
  );
}

export function enqueueAgentSessionMessageApi(
  sessionId: string,
  payload: EnqueueAgentSessionMessageRequest,
): Promise<AgentSessionQueueResponse & { item: AgentSessionQueueItem }> {
  const headers: Record<string, string> = {};
  if (payload.apiKey && payload.apiKey.trim()) {
    headers["X-AI-BYOK"] = "1";
  }
  return requestJson<AgentSessionQueueResponse & { item: AgentSessionQueueItem }>(
    `/agent/sessions/${encodeURIComponent(sessionId)}/queue`,
    {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    },
  );
}

export function updateAgentSessionQueueItemApi(
  sessionId: string,
  itemId: string,
  payload: { message: string },
): Promise<AgentSessionQueueResponse & { item: AgentSessionQueueItem }> {
  return requestJson<AgentSessionQueueResponse & { item: AgentSessionQueueItem }>(
    `/agent/sessions/${encodeURIComponent(sessionId)}/queue/${encodeURIComponent(itemId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
}

export function deleteAgentSessionQueueItemApi(
  sessionId: string,
  itemId: string,
): Promise<AgentSessionQueueResponse> {
  return requestJson<AgentSessionQueueResponse>(
    `/agent/sessions/${encodeURIComponent(sessionId)}/queue/${encodeURIComponent(itemId)}`,
    { method: "DELETE" },
  );
}

export function clearAgentSessionQueueApi(sessionId: string): Promise<AgentSessionQueueResponse> {
  return requestJson<AgentSessionQueueResponse>(
    `/agent/sessions/${encodeURIComponent(sessionId)}/queue`,
    { method: "DELETE" },
  );
}

export interface RetryAgentRunRequest extends AIRequestProviderConfig {
  allowFallback?: boolean;
  maxSteps?: number;
  agentContext?: AgentContextPayload;
}

export function retryAgentRunApi(
  runId: string,
  payload: RetryAgentRunRequest = {},
): Promise<CreateAgentRunResponse> {
  const headers: Record<string, string> = {};
  if (payload.apiKey && payload.apiKey.trim()) {
    headers["X-AI-BYOK"] = "1";
  }
  return requestJson<CreateAgentRunResponse>(
    `/agent/runs/${encodeURIComponent(runId)}/retry`,
    {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    },
  );
}

export function listAgentRunsApi(
  params?: { status?: string; sessionId?: string; studentId?: string; limit?: number },
  signal?: AbortSignal,
): Promise<AgentRunsListResponse> {
  const qs = new URLSearchParams();
  if (params?.status) qs.set("status", params.status);
  if (params?.sessionId) qs.set("sessionId", params.sessionId);
  if (params?.studentId) qs.set("studentId", params.studentId);
  if (typeof params?.limit === "number") qs.set("limit", String(params.limit));
  const query = qs.toString() ? `?${qs.toString()}` : "";
  return requestJson<AgentRunsListResponse>(`/agent/runs${query}`, { signal });
}

export function listAgentPendingActionsApi(
  params?: { status?: AgentPendingActionStatus | "all"; runId?: string; limit?: number },
  signal?: AbortSignal,
): Promise<{ actions: AgentPendingActionItem[] }> {
  const qs = new URLSearchParams();
  if (params?.status) qs.set("status", params.status);
  if (params?.runId) qs.set("runId", params.runId);
  if (typeof params?.limit === "number") qs.set("limit", String(params.limit));
  const query = qs.toString() ? `?${qs.toString()}` : "";
  return requestJson<{ actions: AgentPendingActionItem[] }>(`/agent/actions${query}`, { signal });
}

export function confirmAgentActionApi(
  actionId: string,
  payload: ConfirmAgentActionRequest = {},
): Promise<ConfirmAgentActionResponse> {
  return requestJson<ConfirmAgentActionResponse>(
    `/agent/actions/${encodeURIComponent(actionId)}/confirm`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function cancelAgentActionApi(
  actionId: string,
  payload: CancelAgentActionRequest = {},
): Promise<CancelAgentActionResponse> {
  return requestJson<CancelAgentActionResponse>(
    `/agent/actions/${encodeURIComponent(actionId)}/cancel`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function listAgentWorkflowsApi(
  params?: { studentId?: string },
  signal?: AbortSignal,
): Promise<{ workflows: AgentWorkflowItem[]; templates: AgentWorkflowTemplateInfo[] }> {
  const qs = new URLSearchParams();
  if (params?.studentId) qs.set("studentId", params.studentId);
  const query = qs.toString() ? `?${qs.toString()}` : "";
  return requestJson<{ workflows: AgentWorkflowItem[]; templates: AgentWorkflowTemplateInfo[] }>(
    `/agent/workflows${query}`,
    { signal },
  );
}

export function createAgentWorkflowApi(
  payload: CreateAgentWorkflowRequest,
): Promise<{ workflow: AgentWorkflowItem }> {
  return requestJson<{ workflow: AgentWorkflowItem }>(`/agent/workflows`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateAgentWorkflowApi(
  workflowId: string,
  payload: UpdateAgentWorkflowRequest,
): Promise<{ workflow: AgentWorkflowItem }> {
  return requestJson<{ workflow: AgentWorkflowItem }>(
    `/agent/workflows/${encodeURIComponent(workflowId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
}

export function toggleAgentWorkflowApi(
  workflowId: string,
  enabled: boolean,
): Promise<{ workflow: AgentWorkflowItem }> {
  return requestJson<{ workflow: AgentWorkflowItem }>(
    `/agent/workflows/${encodeURIComponent(workflowId)}/toggle`,
    {
      method: "POST",
      body: JSON.stringify({ enabled }),
    },
  );
}

export function deleteAgentWorkflowApi(workflowId: string): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/agent/workflows/${encodeURIComponent(workflowId)}`,
    { method: "DELETE" },
  );
}

export function listAgentWorkflowRunsApi(
  workflowId: string,
  limit = 20,
  signal?: AbortSignal,
): Promise<{ runs: AgentWorkflowRunItem[] }> {
  return requestJson<{ runs: AgentWorkflowRunItem[] }>(
    `/agent/workflows/${encodeURIComponent(workflowId)}/runs?limit=${encodeURIComponent(String(limit))}`,
    { signal },
  );
}

export function triggerAgentWorkflowApi(
  workflowId: string,
): Promise<TriggerAgentWorkflowResponse> {
  return requestJson<TriggerAgentWorkflowResponse>(
    `/agent/workflows/${encodeURIComponent(workflowId)}/trigger`,
    { method: "POST" },
  );
}

// -------------------- Wave 1 Teacher Core Workflows --------------------

export function listSchoolQuestionsApi(
  filters?: {
    subject?: string;
    difficulty?: string;
    questionType?: string;
    knowledgePoint?: string;
    q?: string;
  },
  signal?: AbortSignal,
): Promise<{ questions: SchoolQuestionItem[] }> {
  const qs = new URLSearchParams();
  if (filters?.subject) qs.set("subject", filters.subject);
  if (filters?.difficulty) qs.set("difficulty", filters.difficulty);
  if (filters?.questionType) qs.set("questionType", filters.questionType);
  if (filters?.knowledgePoint) qs.set("knowledgePoint", filters.knowledgePoint);
  if (filters?.q) qs.set("q", filters.q);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return requestJson<{ questions: SchoolQuestionItem[] }>(`/teacher/question-bank${suffix}`, {
    signal,
  });
}

export function collectQuestionsFromAssignmentApi(payload: {
  assignmentId?: string;
  subjectCode?: string;
  difficulty?: string;
  gradeLevel?: number | null;
  knowledgePoints?: string[];
  questions?: AssignmentQuestion[];
}): Promise<{ questions: SchoolQuestionItem[]; count: number }> {
  return requestJson<{ questions: SchoolQuestionItem[]; count: number }>(
    "/teacher/question-bank/from-assignment",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function fetchClassGradebookWeightsApi(
  classId: string,
  signal?: AbortSignal,
): Promise<GradebookWeightConfig> {
  return requestJson<GradebookWeightConfig>(
    `/classes/${encodeURIComponent(classId)}/gradebook/weights`,
    { signal },
  );
}

export function updateClassGradebookWeightsApi(
  classId: string,
  payload: {
    weights: Record<string, number>;
    missingCategoryPolicy: GradebookWeightMissingPolicy;
    dropLowestRules?: Record<string, number>;
  },
): Promise<GradebookWeightConfig> {
  return requestJson<GradebookWeightConfig>(
    `/classes/${encodeURIComponent(classId)}/gradebook/weights`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  );
}

export function getAssignmentQuestionAnalyticsApi(
  assignmentId: string,
  signal?: AbortSignal,
): Promise<AssignmentQuestionAnalyticsResponse> {
  return requestJson<AssignmentQuestionAnalyticsResponse>(
    `/assignments/${encodeURIComponent(assignmentId)}/question-analytics`,
    { signal },
  );
}

export function fetchStudentProfile360Api(
  classId: string,
  studentId: string,
  signal?: AbortSignal,
): Promise<StudentProfile360Response> {
  return requestJson<StudentProfile360Response>(
    `/classes/${encodeURIComponent(classId)}/students/${encodeURIComponent(studentId)}/profile360`,
    { signal },
  );
}

export function translateMessageApi(
  messageId: string,
  payload: {
    targetLocale: Locale;
  } & Partial<AIRequestProviderConfig>,
): Promise<TranslateMessageResponse> {
  return requestJson<TranslateMessageResponse>(
    `/messages/${encodeURIComponent(messageId)}/translate`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function listCommentTemplatesApi(
  signal?: AbortSignal,
): Promise<{ templates: TeacherCommentTemplate[] }> {
  return requestJson<{ templates: TeacherCommentTemplate[] }>("/teacher/comment-templates", {
    signal,
  });
}

export function createCommentTemplateApi(
  payload: CommentTemplateInput,
): Promise<{ template: TeacherCommentTemplate }> {
  return requestJson<{ template: TeacherCommentTemplate }>("/teacher/comment-templates", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateCommentTemplateApi(
  id: string,
  payload: UpdateCommentTemplateInput,
): Promise<{ template: TeacherCommentTemplate }> {
  return requestJson<{ template: TeacherCommentTemplate }>(
    `/teacher/comment-templates/${encodeURIComponent(id)}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  );
}

export function deleteCommentTemplateApi(id: string): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/teacher/comment-templates/${encodeURIComponent(id)}`,
    {
      method: "DELETE",
    },
  );
}

export function listRubricTemplatesApi(
  filter?: RubricTemplateListFilter,
  signal?: AbortSignal,
): Promise<{ templates: RubricTemplateItem[] }> {
  const qs = new URLSearchParams();
  if (filter?.scope && filter.scope !== "all") {
    qs.set("scope", filter.scope);
  }
  if (filter?.subjectCode && filter.subjectCode !== "all") {
    qs.set("subjectCode", filter.subjectCode);
  }
  if (filter?.q && filter.q.trim()) {
    qs.set("q", filter.q.trim());
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return requestJson<{ templates: RubricTemplateItem[] }>(`/teacher/rubric-templates${suffix}`, {
    signal,
  });
}

export function createRubricTemplateApi(
  payload: CreateRubricTemplatePayload,
): Promise<{ template: RubricTemplateItem }> {
  return requestJson<{ template: RubricTemplateItem }>("/teacher/rubric-templates", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateRubricTemplateApi(
  id: string,
  payload: UpdateRubricTemplatePayload,
): Promise<{ template: RubricTemplateItem }> {
  return requestJson<{ template: RubricTemplateItem }>(
    `/teacher/rubric-templates/${encodeURIComponent(id)}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  );
}

export function deleteRubricTemplateApi(id: string): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/teacher/rubric-templates/${encodeURIComponent(id)}`,
    {
      method: "DELETE",
    },
  );
}

export function collectRubricFromAssignmentApi(
  payload: CollectRubricFromAssignmentPayload,
): Promise<{ template: RubricTemplateItem }> {
  return requestJson<{ template: RubricTemplateItem }>("/teacher/rubric-templates/from-assignment", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function listMessageTemplatesApi(
  filter?: TeacherMessageTemplateListFilter,
  signal?: AbortSignal,
): Promise<{ templates: TeacherMessageTemplateItem[] }> {
  const qs = new URLSearchParams();
  if (filter?.scope && filter.scope !== "all") {
    qs.set("scope", filter.scope);
  }
  if (filter?.category && filter.category !== "all") {
    qs.set("category", filter.category);
  }
  if (filter?.q && filter.q.trim()) {
    qs.set("q", filter.q.trim());
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return requestJson<{ templates: TeacherMessageTemplateItem[] }>(
    `/teacher/message-templates${suffix}`,
    { signal },
  );
}

export function createMessageTemplateApi(
  payload: CreateTeacherMessageTemplatePayload,
): Promise<{ template: TeacherMessageTemplateItem }> {
  return requestJson<{ template: TeacherMessageTemplateItem }>("/teacher/message-templates", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateMessageTemplateApi(
  id: string,
  payload: UpdateTeacherMessageTemplatePayload,
): Promise<{ template: TeacherMessageTemplateItem }> {
  return requestJson<{ template: TeacherMessageTemplateItem }>(
    `/teacher/message-templates/${encodeURIComponent(id)}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  );
}

export function deleteMessageTemplateApi(id: string): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/teacher/message-templates/${encodeURIComponent(id)}`,
    {
      method: "DELETE",
    },
  );
}

export function upsertGradebookCellApi(
  classId: string,
  assignmentId: string,
  studentId: string,
  payload: UpsertGradebookCellPayload,
  options?: { offlineLabel?: string },
): Promise<UpsertGradebookCellResponse> {
  return requestJson<UpsertGradebookCellResponse>(
    `/classes/${encodeURIComponent(classId)}/assignments/${encodeURIComponent(assignmentId)}/students/${encodeURIComponent(studentId)}/grade`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
      offlineQueue: {
        enabled: true,
        label: options?.offlineLabel || "成绩册打分录入",
        category: "grading",
      },
    },
  );
}

export function batchGradeAssignmentColumnApi(
  classId: string,
  assignmentId: string,
  payload: BatchGradeAssignmentColumnPayload,
): Promise<BatchGradeAssignmentColumnResponse> {
  return requestJson<BatchGradeAssignmentColumnResponse>(
    `/classes/${encodeURIComponent(classId)}/assignments/${encodeURIComponent(assignmentId)}/batch-grade`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function previewGradebookCsvImportApi(
  classId: string,
  payload: GradebookCsvImportPayload,
): Promise<GradebookCsvImportPreview> {
  return requestJson<GradebookCsvImportPreview>(
    `/classes/${encodeURIComponent(classId)}/gradebook/import/preview`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function commitGradebookCsvImportApi(
  classId: string,
  payload: GradebookCsvImportPayload,
): Promise<GradebookCsvImportCommitResponse> {
  return requestJson<GradebookCsvImportCommitResponse>(
    `/classes/${encodeURIComponent(classId)}/gradebook/import/commit`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export interface FetchClassMistakesAnalyticsParams {
  textbookId?: string;
  chapterId?: string;
  subject?: string;
  days?: number;
  since?: string;
  limit?: number;
}

export function fetchClassMistakesAnalyticsApi(
  classId: string,
  params?: FetchClassMistakesAnalyticsParams,
  signal?: AbortSignal,
): Promise<ClassMistakesAnalyticsResponse> {
  const qs = new URLSearchParams();
  if (params?.textbookId) qs.set("textbookId", params.textbookId);
  if (params?.chapterId) qs.set("chapterId", params.chapterId);
  if (params?.subject) qs.set("subject", params.subject);
  if (params?.days && params.days > 0) qs.set("days", String(params.days));
  if (params?.since) qs.set("since", params.since);
  if (params?.limit && params.limit > 0) qs.set("limit", String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return requestJson<ClassMistakesAnalyticsResponse>(
    `/classes/${encodeURIComponent(classId)}/mistakes/analytics${suffix}`,
    { signal },
  );
}

// ============================================================================
// Admin Observability Diagnostics APIs (GET /api/v1/observability/errors/*)
// ============================================================================

export type ObservabilityErrorScope = "school" | "system" | "all";
export type ObservabilityErrorGroupStatus = "open" | "resolved" | "ignored";

export interface ObservabilityErrorGroup {
  id: string;
  schoolId?: string;
  fingerprint: string;
  source: string;
  errorType: string;
  normalizedMessage: string;
  sampleMessage: string;
  sampleStack?: string;
  route: string;
  releaseVersion: string;
  statusCode?: number;
  affectedRoles: string[];
  occurrenceCount: number;
  status?: ObservabilityErrorGroupStatus;
  resolvedAt?: string;
  resolvedBy?: string;
  resolvedInRelease?: string;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface ObservabilityErrorGroupsSummary {
  totalGroups: number;
  totalOccurrences: number;
  frontendGroups: number;
  backendGroups: number;
  latestRelease: string;
}

export interface ObservabilityErrorEvent {
  id: string;
  schoolId?: string;
  groupId: string;
  eventId?: string;
  requestId?: string;
  source: string;
  errorType: string;
  message: string;
  stack?: string;
  route: string;
  releaseVersion: string;
  role: string;
  httpStatus?: number;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface ObservabilityErrorGroupsQuery {
  scope?: ObservabilityErrorScope;
  status?: ObservabilityErrorGroupStatus | "all";
  source?: string;
  releaseVersion?: string;
  route?: string;
  role?: string;
  from?: string;
  to?: string;
  sortBy?: "last_seen" | "count";
  limit?: number;
  offset?: number;
}

export interface ObservabilityErrorGroupsResponse {
  groups: ObservabilityErrorGroup[];
  total: number;
  limit: number;
  offset: number;
  summary?: ObservabilityErrorGroupsSummary;
  canAccessSystemScope?: boolean;
  scope?: ObservabilityErrorScope;
  hasBoundSchool?: boolean;
}

export interface ObservabilityErrorGroupDetailResponse {
  group: ObservabilityErrorGroup;
  events: ObservabilityErrorEvent[];
  eventsTotal?: number;
  eventsLimit?: number;
  eventsOffset?: number;
}

export interface ObservabilityErrorEventsQuery {
  scope?: ObservabilityErrorScope;
  eventId?: string;
  requestId?: string;
  groupId?: string;
  source?: string;
  releaseVersion?: string;
  route?: string;
  role?: string;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}

export interface ObservabilityErrorEventsResponse {
  events: ObservabilityErrorEvent[];
  total: number;
  limit: number;
  offset: number;
  scope?: ObservabilityErrorScope;
  hasBoundSchool?: boolean;
}

function buildObservabilityQueryString(
  params?: Record<string, string | number | undefined>,
): string {
  if (!params) return "";
  const search = new URLSearchParams();
  for (const [key, val] of Object.entries(params)) {
    if (val === undefined || val === null) continue;
    const str = String(val).trim();
    if (!str) continue;
    search.set(key, str);
  }
  const qs = search.toString();
  return qs ? `?${qs}` : "";
}

export function fetchObservabilityErrorGroupsApi(
  query?: ObservabilityErrorGroupsQuery,
  signal?: AbortSignal,
): Promise<ObservabilityErrorGroupsResponse> {
  const qs = buildObservabilityQueryString(query as Record<string, string | number | undefined>);
  return requestJson<ObservabilityErrorGroupsResponse>(`/v1/observability/errors/groups${qs}`, {
    signal,
  });
}

export function fetchObservabilityErrorGroupDetailApi(
  groupId: string,
  limit = 20,
  signal?: AbortSignal,
  offset = 0,
): Promise<ObservabilityErrorGroupDetailResponse> {
  const qs = buildObservabilityQueryString({ limit, offset: offset > 0 ? offset : undefined });
  return requestJson<ObservabilityErrorGroupDetailResponse>(
    `/v1/observability/errors/groups/${encodeURIComponent(groupId)}${qs}`,
    { signal },
  );
}

export function updateObservabilityErrorGroupStatusApi(
  groupId: string,
  payload: { status: ObservabilityErrorGroupStatus; resolvedInRelease?: string },
): Promise<{ group: ObservabilityErrorGroup }> {
  return requestJson<{ group: ObservabilityErrorGroup }>(
    `/v1/observability/errors/groups/${encodeURIComponent(groupId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
}

export function fetchObservabilityErrorEventsApi(
  query?: ObservabilityErrorEventsQuery,
  signal?: AbortSignal,
): Promise<ObservabilityErrorEventsResponse> {
  const qs = buildObservabilityQueryString(query as Record<string, string | number | undefined>);
  return requestJson<ObservabilityErrorEventsResponse>(`/v1/observability/errors/events${qs}`, {
    signal,
  });
}

// ==================== Parent Conference & Office Hours Booking ====================

export function previewTeacherConferenceSlotsApi(
  payload: ConferenceSlotPreviewRequest,
  signal?: AbortSignal,
): Promise<ConferenceSlotPreviewResponse> {
  return requestJson<ConferenceSlotPreviewResponse>("/teacher/conferences/preview", {
    method: "POST",
    body: JSON.stringify(payload),
    signal,
  });
}

export function listTeacherConferenceEventsApi(
  classId?: string,
  signal?: AbortSignal,
): Promise<{ events: ParentConferenceEvent[] }> {
  const qs = classId ? `?classId=${encodeURIComponent(classId)}` : "";
  return requestJson<{ events: ParentConferenceEvent[] }>(`/teacher/conferences${qs}`, { signal });
}

export function createTeacherConferenceEventApi(
  payload: CreateConferenceEventRequest,
): Promise<{ event: ParentConferenceEvent; conflicts: TimetableConflict[] }> {
  return requestJson<{ event: ParentConferenceEvent; conflicts: TimetableConflict[] }>(
    "/teacher/conferences",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function fetchTeacherConferenceDetailApi(
  eventId: string,
  signal?: AbortSignal,
): Promise<TeacherConferenceDetailResponse> {
  return requestJson<TeacherConferenceDetailResponse>(
    `/teacher/conferences/${encodeURIComponent(eventId)}`,
    { signal },
  );
}

export function updateTeacherConferenceEventApi(
  eventId: string,
  payload: UpdateConferenceEventRequest,
): Promise<{ event: ParentConferenceEvent }> {
  return requestJson<{ event: ParentConferenceEvent }>(
    `/teacher/conferences/${encodeURIComponent(eventId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
}

export function cancelTeacherConferenceSlotApi(
  eventId: string,
  slotId: string,
  reason?: string,
): Promise<{ eventId: string; slotId: string; affectedCount: number }> {
  return requestJson<{ eventId: string; slotId: string; affectedCount: number }>(
    `/teacher/conferences/${encodeURIComponent(eventId)}/slots/${encodeURIComponent(slotId)}/cancel`,
    {
      method: "POST",
      body: JSON.stringify({ reason: reason ?? "" }),
    },
  );
}

export function remindUnbookedConferenceParentsApi(
  eventId: string,
): Promise<{ eventId: string; remindedCount: number; remindedParentIds: string[]; lastRemindedAt: string }> {
  return requestJson<{
    eventId: string;
    remindedCount: number;
    remindedParentIds: string[];
    lastRemindedAt: string;
  }>(`/teacher/conferences/${encodeURIComponent(eventId)}/remind-unbooked`, {
    method: "POST",
  });
}

export function listParentConferencesForChildApi(
  studentId: string,
  signal?: AbortSignal,
): Promise<{ conferences: ParentConferenceEventView[] }> {
  return requestJson<{ conferences: ParentConferenceEventView[] }>(
    `/parent/children/${encodeURIComponent(studentId)}/conferences`,
    { signal },
  );
}

export function bookParentConferenceSlotApi(
  eventId: string,
  payload: { slotId: string; studentId: string; note?: string },
): Promise<{ booking: ParentConferenceMyBooking }> {
  return requestJson<{ booking: ParentConferenceMyBooking }>(
    `/parent/conferences/${encodeURIComponent(eventId)}/bookings`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function rescheduleParentConferenceBookingApi(
  bookingId: string,
  payload: { newSlotId: string; note?: string },
): Promise<{ booking: ParentConferenceMyBooking }> {
  return requestJson<{ booking: ParentConferenceMyBooking }>(
    `/parent/conferences/bookings/${encodeURIComponent(bookingId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
}

export function cancelParentConferenceBookingApi(
  bookingId: string,
): Promise<{ cancelled: boolean }> {
  return requestJson<{ cancelled: boolean }>(
    `/parent/conferences/bookings/${encodeURIComponent(bookingId)}`,
    {
      method: "DELETE",
    },
  );
}

// ==================== Timetable Copy-Day & Atomic Swap ====================

export function copyTimetableDay(
  classId: string,
  payload: CopyTimetableDayRequest,
): Promise<CopyTimetableDayResponse> {
  return requestJson<CopyTimetableDayResponse>(
    `/classes/${encodeURIComponent(classId)}/timetable/copy-day`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function swapTimetableSlots(
  payload: SwapTimetableSlotsRequest,
): Promise<SwapTimetableSlotsResponse> {
  return requestJson<SwapTimetableSlotsResponse>("/school/timetable/swap", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// ==================== Announcement Collection Forms & Polls ====================

export function submitAnnouncementForm(
  announcementId: string,
  payload: {
    studentUserId?: string;
    answers: Record<string, string | string[]>;
    signatureText?: string;
  },
): Promise<{ submission: AnnouncementFormSubmissionItem }> {
  return requestJson<{ submission: AnnouncementFormSubmissionItem }>(
    `/announcements/${encodeURIComponent(announcementId)}/form/submit`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function getAnnouncementFormSummary(
  announcementId: string,
): Promise<AnnouncementFormSummaryResponse> {
  return requestJson<AnnouncementFormSummaryResponse>(
    `/announcements/${encodeURIComponent(announcementId)}/form/summary`,
  );
}

export function remindAnnouncementFormUnsubmitted(
  announcementId: string,
  parentIds?: string[],
): Promise<{ announcementId: string; remindedCount: number; remindedParentIds: string[] }> {
  return requestJson<{ announcementId: string; remindedCount: number; remindedParentIds: string[] }>(
    `/announcements/${encodeURIComponent(announcementId)}/form/remind`,
    {
      method: "POST",
      body: JSON.stringify(parentIds ? { parentIds } : {}),
    },
  );
}

export function buildAnnouncementFormCsvExportUrl(announcementId: string): string {
  return `/api/announcements/${encodeURIComponent(announcementId)}/form/export`;
}

// -------------------- User Feedback & Admin Feedback Triage --------------------

export type UserFeedbackCategory = "bug" | "suggestion" | "network_sync";
export type UserFeedbackStatus = "open" | "in_progress" | "resolved" | "closed";

export interface FeedbackAttachment {
  id: string;
  feedbackId?: string;
  filename: string;
  contentType: string;
  size: number;
  url: string;
  createdAt?: string;
}

export interface UserFeedbackTicket {
  id: string;
  receiptCode: string;
  schoolId: string;
  userId: string;
  userRole: string;
  userDisplayName: string;
  category: UserFeedbackCategory;
  description: string;
  status: UserFeedbackStatus;
  diagnostics?: Record<string, unknown>;
  attachments?: FeedbackAttachment[];
  requestId?: string;
  resolutionNote?: string;
  resolvedBy?: string;
  resolvedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SubmitUserFeedbackPayload {
  category: UserFeedbackCategory;
  description: string;
  diagnostics?: Record<string, unknown>;
  attachmentIds?: string[];
}

export interface SubmitUserFeedbackResponse {
  feedback: UserFeedbackTicket;
  receiptCode: string;
}

export interface ObservabilityFeedbackSummary {
  total: number;
  open: number;
  inProgress: number;
  resolved: number;
  closed: number;
}

export interface ObservabilityFeedbackListResponse {
  items: UserFeedbackTicket[];
  total: number;
  limit: number;
  offset: number;
  summary: ObservabilityFeedbackSummary;
}

export type MyFeedbackListResponse = ObservabilityFeedbackListResponse;

export function uploadFeedbackAttachmentApi(
  file: File,
  signal?: AbortSignal,
): Promise<{ attachment: FeedbackAttachment }> {
  const formData = new FormData();
  formData.append("file", file, file.name || "screenshot.png");
  return requestFormData<{ attachment: FeedbackAttachment }>(
    "/v1/feedback/attachments",
    formData,
    { signal },
  );
}

export function fetchMyFeedbackApi(
  query?: {
    status?: UserFeedbackStatus | "all";
    limit?: number;
    offset?: number;
  },
  signal?: AbortSignal,
): Promise<MyFeedbackListResponse> {
  const params = new URLSearchParams();
  if (query?.status && query.status !== "all") params.set("status", query.status);
  if (typeof query?.limit === "number") params.set("limit", String(query.limit));
  if (typeof query?.offset === "number") params.set("offset", String(query.offset));
  const qs = params.toString() ? `?${params.toString()}` : "";
  return requestJson<MyFeedbackListResponse>(`/v1/feedback/mine${qs}`, {
    signal,
  });
}

export function submitUserFeedbackApi(
  payload: SubmitUserFeedbackPayload,
): Promise<SubmitUserFeedbackResponse> {
  return requestJson<SubmitUserFeedbackResponse>("/v1/feedback", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function fetchObservabilityFeedbackApi(
  query?: {
    status?: UserFeedbackStatus | "all";
    category?: UserFeedbackCategory | "all";
    role?: string;
    q?: string;
    limit?: number;
    offset?: number;
  },
  signal?: AbortSignal,
): Promise<ObservabilityFeedbackListResponse> {
  const params = new URLSearchParams();
  if (query?.status && query.status !== "all") params.set("status", query.status);
  if (query?.category && query.category !== "all") params.set("category", query.category);
  if (query?.role && query.role !== "all") params.set("role", query.role);
  if (query?.q?.trim()) params.set("q", query.q.trim());
  if (typeof query?.limit === "number") params.set("limit", String(query.limit));
  if (typeof query?.offset === "number") params.set("offset", String(query.offset));
  const qs = params.toString() ? `?${params.toString()}` : "";
  return requestJson<ObservabilityFeedbackListResponse>(`/v1/observability/feedback${qs}`, {
    signal,
  });
}

export function updateObservabilityFeedbackStatusApi(
  feedbackId: string,
  payload: { status: UserFeedbackStatus; resolutionNote?: string },
): Promise<{ feedback: UserFeedbackTicket }> {
  return requestJson<{ feedback: UserFeedbackTicket }>(
    `/v1/observability/feedback/${encodeURIComponent(feedbackId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
}

