import {
  API_ERROR_CODE_SET,
  EXAM_IN_PROGRESS_AI_LOCKED_CODE,
  EXAM_LOCK_ERROR_MESSAGES,
  type ApiErrorCode,
} from "../../shared/error-codes";
import type { Locale } from "../../shared/types";
import type { TranslationDictionary } from "../i18n/types";

export interface ApiErrorLocalizationInput {
  status?: number;
  code?: string;
  isNetworkError?: boolean;
}

export interface ApiErrorLocalizationOptions {
  fallback?: string;
  locale?: Locale;
}

/**
 * 纯函数错误本地化解析器（不依赖 api.ts / errors.ts，彻底解除模块循环依赖）：
 * 按标准错误码 -> 特殊业务码 -> 网络异常 -> HTTP 状态码 -> 兜底文案的优先级返回当前语言友好提示。
 */
export function resolveLocalizedApiErrorMessage(
  input: ApiErrorLocalizationInput,
  t: TranslationDictionary,
  options?: ApiErrorLocalizationOptions,
): string {
  if (input.code) {
    if (API_ERROR_CODE_SET.has(input.code)) {
      return t.errors[input.code as ApiErrorCode];
    }
    if (input.code === EXAM_IN_PROGRESS_AI_LOCKED_CODE) {
      return EXAM_LOCK_ERROR_MESSAGES[options?.locale ?? "zh-CN"];
    }
  }

  if (input.isNetworkError) {
    return t.errors.NETWORK_ERROR;
  }

  const status = input.status;
  if (typeof status === "number") {
    if (status === 401) return t.errors.UNAUTHORIZED;
    if (status === 403) return t.errors.FORBIDDEN;
    if (status === 404) return t.errors.NOT_FOUND;
    if (status === 408) return t.errors.REQUEST_TIMEOUT;
    if (status === 413) return t.errors.FILE_TOO_LARGE;
    if (status === 429) return t.errors.RATE_LIMITED;
    if (status >= 500) return t.errors.INTERNAL_ERROR;
  }

  return options?.fallback ?? t.errors.GENERIC;
}
