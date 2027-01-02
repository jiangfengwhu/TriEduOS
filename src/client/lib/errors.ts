import type { TranslationDictionary } from "../i18n/types";
import { ApiError } from "./api";
import { resolveLocalizedApiErrorMessage } from "./error-localization";

export type SeatLimitErrorCode = "SEAT_LIMIT_EXCEEDED" | "PLAN_EXPIRED";

export interface SeatLimitErrorDetails {
  code: SeatLimitErrorCode;
  status?: number;
  message: string;
  requestId?: string;
  planCode?: string;
  planName?: string;
  planStatus?: string;
  activeSeats?: number;
  maxSeats?: number;
  remainingSeats?: number;
  requestedSeats?: number;
  deficitSeats?: number;
  utilizationPct?: number;
  trialEndsAt?: string;
  upgradeHint?: string;
  upgradeRoute?: string;
}

export interface LocalizedErrorInfo {
  message: string;
  requestId?: string;
  status?: number;
  code?: string;
  isQuotaExceeded?: boolean;
  seatLimit?: SeatLimitErrorDetails;
}

export const OPEN_AI_SETTINGS_EVENT = "trieduos:open-ai-settings";
export const OPEN_SCHOOL_BILLING_EVENT = "trieduos:open-school-billing";

export type AISettingsModalTab = "school" | "personal" | "instructions";
export type SchoolBillingTargetSubTab = "plans" | "expansions";

function toFiniteNonNegativeInt(value: unknown): number | undefined {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return undefined;
    return Math.floor(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) return undefined;
    return Math.floor(parsed);
  }
  return undefined;
}

function toNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function isSeatLimitOrPlanExpiredError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if (error instanceof ApiError) {
    return error.code === "SEAT_LIMIT_EXCEEDED" || error.code === "PLAN_EXPIRED";
  }
  const candidate = error as { code?: unknown };
  return candidate.code === "SEAT_LIMIT_EXCEEDED" || candidate.code === "PLAN_EXPIRED";
}

export function extractSeatLimitErrorDetails(
  error: unknown,
  t?: TranslationDictionary,
): SeatLimitErrorDetails | null {
  if (!isSeatLimitOrPlanExpiredError(error)) return null;

  const isApi = error instanceof ApiError;
  const candidate = error as {
    code: SeatLimitErrorCode;
    status?: unknown;
    message?: unknown;
    details?: Record<string, unknown>;
  };

  const code = (isApi ? error.code : candidate.code) as SeatLimitErrorCode;
  const status = isApi
    ? error.status
    : typeof candidate.status === "number" && Number.isFinite(candidate.status)
      ? candidate.status
      : undefined;
  const rawDetails = (isApi ? error.details : candidate.details) ?? {};
  const detailsRecord =
    rawDetails && typeof rawDetails === "object"
      ? (rawDetails as Record<string, unknown>)
      : {};

  const planCode = toNonEmptyString(detailsRecord.planCode);
  const planName = toNonEmptyString(detailsRecord.planName);
  const planStatus = toNonEmptyString(detailsRecord.planStatus);
  const activeSeats = toFiniteNonNegativeInt(detailsRecord.activeSeats);
  const maxSeats = toFiniteNonNegativeInt(detailsRecord.maxSeats);
  const parsedRemainingSeats = toFiniteNonNegativeInt(detailsRecord.remainingSeats);
  const requestedSeats = toFiniteNonNegativeInt(detailsRecord.requestedSeats);
  const parsedDeficitSeats = toFiniteNonNegativeInt(detailsRecord.deficitSeats);
  const parsedUtilizationPct = toFiniteNonNegativeInt(detailsRecord.utilizationPct);
  const trialEndsAt = toNonEmptyString(detailsRecord.trialEndsAt);
  const upgradeHint = toNonEmptyString(detailsRecord.upgradeHint);
  const upgradeRoute = toNonEmptyString(detailsRecord.upgradeRoute);

  const remainingSeats =
    parsedRemainingSeats ??
    (activeSeats !== undefined && maxSeats !== undefined
      ? Math.max(0, maxSeats - activeSeats)
      : undefined);

  const deficitSeats =
    parsedDeficitSeats ??
    (code === "SEAT_LIMIT_EXCEEDED" &&
    activeSeats !== undefined &&
    maxSeats !== undefined &&
    requestedSeats !== undefined
      ? Math.max(0, activeSeats + requestedSeats - maxSeats)
      : undefined);

  const utilizationPct =
    parsedUtilizationPct !== undefined
      ? Math.min(100, parsedUtilizationPct)
      : activeSeats !== undefined && maxSeats !== undefined && maxSeats > 0
        ? Math.min(100, Math.floor((activeSeats * 100) / maxSeats))
        : undefined;

  const localizedMessage = t ? getLocalizedErrorMessage(error, t) : undefined;
  const rawMessage = toNonEmptyString(candidate.message);
  const message =
    localizedMessage ??
    upgradeHint ??
    rawMessage ??
    (code === "PLAN_EXPIRED"
      ? "当前学校套餐试用期或付费周期已到期，存量师生可正常教学，如需新增席位请前往套餐与账单中心续费。"
      : "当前学校活跃师生席位已达套餐上限，请前往套餐与账单中心增购席位。");

  return {
    code,
    status,
    message,
    requestId: extractErrorRequestId(error),
    planCode,
    planName,
    planStatus,
    activeSeats,
    maxSeats,
    remainingSeats,
    requestedSeats,
    deficitSeats,
    utilizationPct,
    trialEndsAt,
    upgradeHint,
    upgradeRoute,
  };
}

export function openSchoolBillingCenter(subTab: SchoolBillingTargetSubTab = "plans"): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<{ subTab: SchoolBillingTargetSubTab }>(OPEN_SCHOOL_BILLING_EVENT, {
      detail: { subTab },
    }),
  );
}

export function isAIDailyQuotaExceededError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if (error instanceof ApiError) {
    return error.code === "AI_DAILY_QUOTA_EXCEEDED";
  }
  const candidate = error as { code?: unknown };
  return candidate.code === "AI_DAILY_QUOTA_EXCEEDED";
}

export function openAISettingsModal(tab: AISettingsModalTab = "personal"): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<{ tab: AISettingsModalTab }>(OPEN_AI_SETTINGS_EVENT, {
      detail: { tab },
    }),
  );
}

export function extractErrorRequestId(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  if (error instanceof ApiError) {
    if (error.requestId && error.requestId.trim()) {
      return error.requestId.trim();
    }
    const detailId = error.details?.requestId;
    if (typeof detailId === "string" && detailId.trim()) {
      return detailId.trim();
    }
    return undefined;
  }
  const candidate = error as { requestId?: unknown; details?: { requestId?: unknown } };
  if (typeof candidate.requestId === "string" && candidate.requestId.trim()) {
    return candidate.requestId.trim();
  }
  if (typeof candidate.details?.requestId === "string" && candidate.details.requestId.trim()) {
    return candidate.details.requestId.trim();
  }
  return undefined;
}

export function getRoleAwareQuotaExceededMessage(
  role: string | undefined,
  t: TranslationDictionary,
): string {
  switch ((role ?? "").toLowerCase()) {
    case "student":
      return t.ai.quotaExceededStudent;
    case "parent":
      return t.ai.quotaExceededParent;
    case "teacher":
      return t.ai.quotaExceededTeacher;
    case "admin":
      return t.ai.quotaExceededAdmin;
    default:
      return t.errors.AI_DAILY_QUOTA_EXCEEDED;
  }
}

export function getLocalizedErrorMessage(
  error: unknown,
  t: TranslationDictionary,
  fallback?: string,
): string {
  if (error instanceof ApiError) {
    return resolveLocalizedApiErrorMessage(
      { status: error.status, code: error.code },
      t,
      { fallback },
    );
  }

  if (error instanceof TypeError) {
    return t.errors.NETWORK_ERROR;
  }

  return fallback ?? t.errors.GENERIC;
}

export function getLocalizedErrorInfo(
  error: unknown,
  t: TranslationDictionary,
  fallback?: string,
): LocalizedErrorInfo {
  const message = getLocalizedErrorMessage(error, t, fallback);
  const requestId = extractErrorRequestId(error);
  const seatLimit = extractSeatLimitErrorDetails(error, t) ?? undefined;
  if (error instanceof ApiError) {
    return {
      message,
      requestId,
      status: error.status,
      code: error.code,
      isQuotaExceeded: error.code === "AI_DAILY_QUOTA_EXCEEDED",
      seatLimit,
    };
  }
  return {
    message,
    requestId,
    isQuotaExceeded: isAIDailyQuotaExceededError(error),
    seatLimit,
  };
}
