import type { Locale, UserRole, WorkspaceRole } from "../../shared/types";
import { ApiError } from "./api";
import { isAIDailyQuotaExceededError } from "./errors";

export type AIErrorScenario =
  | "lesson_plan"
  | "grading_feedback"
  | "direct_message"
  | "announcement"
  | "batch_message"
  | "parent_message"
  | "leave_reason"
  | "textbook_analysis"
  | "structured_draft"
  | "generic";

export interface ClassifyAIErrorOptions {
  role?: UserRole | WorkspaceRole | string;
  scenario?: AIErrorScenario;
  locale?: Locale;
}

export interface AIErrorPresentation {
  message: string;
  offerPersonalKey: boolean;
  offerFamilyPack?: boolean;
  actionLabel?: string;
  isQuotaExceeded: boolean;
  isAuthError: boolean;
  isRateLimited: boolean;
}

function getPreservedContentClause(scenario: AIErrorScenario, isEn: boolean): string {
  if (isEn) {
    switch (scenario) {
      case "lesson_plan":
        return "Your existing lesson plan was not modified.";
      case "grading_feedback":
        return "Your current grading feedback draft has been preserved.";
      case "textbook_analysis":
        return "Your current textbook reading progress was not affected.";
      case "direct_message":
      case "announcement":
      case "batch_message":
      case "parent_message":
        return "Your current message draft has been preserved.";
      case "leave_reason":
        return "Your current leave note has been preserved.";
      case "structured_draft":
        return "Your current form content has been preserved.";
      default:
        return "Your current content was not affected.";
    }
  }

  switch (scenario) {
    case "lesson_plan":
      return "已有教案内容未受影响。";
    case "grading_feedback":
      return "当前批改评语草稿已保留。";
    case "textbook_analysis":
      return "当前教材阅读进度未受影响。";
    case "direct_message":
    case "announcement":
    case "batch_message":
    case "parent_message":
      return "当前消息内容已完整保留。";
    case "leave_reason":
      return "当前请假说明已完整保留。";
    case "structured_draft":
      return "当前表单内容已完整保留。";
    default:
      return "当前内容未受影响。";
  }
}

function extractStatusAndCode(err: unknown): { status: number; code: string } {
  const status =
    err instanceof ApiError
      ? err.status
      : typeof err === "object" && err !== null && "status" in err
        ? Number((err as { status?: unknown }).status)
        : 0;
  const code =
    err instanceof ApiError
      ? (err.code ?? "")
      : typeof err === "object" && err !== null && "code" in err
        ? String((err as { code?: unknown }).code ?? "")
        : "";
  return { status: Number.isFinite(status) ? status : 0, code };
}

/**
 * 共享角色感知 AI 报错呈现层：
 * - 按业务场景生成对应内容保留提示，避免在非教案场景出现“教案”字样；
 * - 按角色控制个人 BYOK 密钥引导权限（仅教师与管理员允许展示可选配置引导，学生与家长不弹窗且不暴露密钥概念）；
 * - 学生与家长端不透出原始错误堆栈或内部错误码。
 */
export function classifyAIError(
  err: unknown,
  options: ClassifyAIErrorOptions = {},
): AIErrorPresentation {
  const normalizedRole = (options.role ?? "").toLowerCase();
  const scenario: AIErrorScenario = options.scenario ?? "generic";
  const isEn = options.locale === "en";
  const canOfferPersonalKey = normalizedRole === "teacher" || normalizedRole === "admin";
  const isStudentOrParent = normalizedRole === "student" || normalizedRole === "parent";
  const preservedClause = getPreservedContentClause(scenario, isEn);
  const actionLabel = isEn ? "Configure AI Key" : "配置个人 AI Key";

  if (isAIDailyQuotaExceededError(err)) {
    if (canOfferPersonalKey) {
      return {
        message: isEn
          ? `Daily school AI quota reached. You can configure your personal AI Key to continue. ${preservedClause}`
          : `今日学校 AI 公共额度已用尽，可配置个人 AI Key 继续使用；${preservedClause}`,
        offerPersonalKey: true,
        actionLabel,
        isQuotaExceeded: true,
        isAuthError: false,
        isRateLimited: false,
      };
    }

    if (normalizedRole === "parent") {
      return {
        message: isEn
          ? `Daily school AI quota reached. You can buy a Family AI Pack to continue. ${preservedClause}`
          : `今日学校 AI 公共额度已用尽，可购买家庭 AI 加量包继续使用；${preservedClause}`,
        offerPersonalKey: false,
        offerFamilyPack: true,
        actionLabel: isEn ? "Buy Family AI Pack" : "购买家庭 AI 加量包",
        isQuotaExceeded: true,
        isAuthError: false,
        isRateLimited: false,
      };
    }

    return {
      message: isEn
        ? `Daily school AI quota reached. Please contact your teacher or school administrator for expansion. ${preservedClause}`
        : `今日学校 AI 额度已用尽，可联系老师或学校管理员申请扩容；${preservedClause}`,
      offerPersonalKey: false,
      isQuotaExceeded: true,
      isAuthError: false,
      isRateLimited: false,
    };
  }

  const { status, code } = extractStatusAndCode(err);
  const upperCode = code.toUpperCase();

  if (status === 401 || status === 403 || upperCode === "UNAUTHORIZED" || upperCode === "FORBIDDEN") {
    if (canOfferPersonalKey) {
      return {
        message: isEn
          ? `AI provider is not configured or API key is invalid. Please check your AI Key settings. ${preservedClause}`
          : `AI 服务未配置或密钥校验失败，请检查个人 AI Key 配置；${preservedClause}`,
        offerPersonalKey: true,
        actionLabel,
        isQuotaExceeded: false,
        isAuthError: true,
        isRateLimited: false,
      };
    }

    return {
      message: isEn
        ? `School AI service is temporarily unavailable. Please contact your teacher or try again later. ${preservedClause}`
        : `学校 AI 服务暂未就绪或鉴权失效，请联系老师或稍后再试；${preservedClause}`,
      offerPersonalKey: false,
      isQuotaExceeded: false,
      isAuthError: true,
      isRateLimited: false,
    };
  }

  if (status === 429 || upperCode === "RATE_LIMITED") {
    return {
      message: isEn
        ? `AI requests are temporarily rate-limited. Please wait a moment and retry. ${preservedClause}`
        : `当前 AI 请求较频繁，请稍候片刻再试；${preservedClause}`,
      offerPersonalKey: false,
      isQuotaExceeded: false,
      isAuthError: false,
      isRateLimited: true,
    };
  }

  if (isStudentOrParent) {
    return {
      message: isEn
        ? `AI assistant is temporarily unavailable. Please retry later. ${preservedClause}`
        : `AI 辅助暂时开小差了，请稍后重试；${preservedClause}`,
      offerPersonalKey: false,
      isQuotaExceeded: false,
      isAuthError: false,
      isRateLimited: false,
    };
  }

  const rawMsg = err instanceof Error ? err.message.trim() : "";
  const safeDetail =
    rawMsg && rawMsg.length <= 120 && !/\bat\s+\S+:\d+/.test(rawMsg) ? rawMsg : "";

  return {
    message: isEn
      ? `AI assistant request failed${safeDetail ? ` (${safeDetail})` : ""}. ${preservedClause}`
      : `AI 辅助请求失败${safeDetail ? `（${safeDetail}）` : ""}，${preservedClause}`,
    offerPersonalKey: false,
    isQuotaExceeded: false,
    isAuthError: false,
    isRateLimited: false,
  };
}
