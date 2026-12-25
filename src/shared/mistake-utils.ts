import type { Locale } from "./types";

export interface PresetErrorReasonOption {
  tag: string;
  labelZh: string;
  labelEn: string;
}

/**
 * Standard K12 error-reason chips serialized into the existing `error_reason` text column
 * via bracketed prefixes (e.g. `[计算失误] 移项时忘记变号`). Zero DB migration required.
 */
export const PRESET_ERROR_REASONS: readonly PresetErrorReasonOption[] = [
  { tag: "概念偏差", labelZh: "概念偏差", labelEn: "Concept Gap" },
  { tag: "审题遗漏", labelZh: "审题遗漏", labelEn: "Misread Question" },
  { tag: "计算失误", labelZh: "计算失误", labelEn: "Calculation Error" },
  { tag: "公式混淆", labelZh: "公式混淆", labelEn: "Formula Confusion" },
  { tag: "思路卡壳", labelZh: "思路卡壳", labelEn: "Stuck on Approach" },
] as const;

export interface ParsedErrorReason {
  tags: string[];
  detail: string;
}

const LEADING_TAG_RE = /^\[([^[\]]{1,24})\]\s*/;

/**
 * Parses leading `[tag]` prefixes from `error_reason`, while remaining 100% compatible
 * with legacy free-text entries (returns `{ tags: [], detail: raw }`).
 */
export function parseErrorReason(raw: string | null | undefined): ParsedErrorReason {
  const input = (raw ?? "").trim();
  if (!input) {
    return { tags: [], detail: "" };
  }
  const tags: string[] = [];
  let rest = input;
  while (tags.length < 6) {
    const match = LEADING_TAG_RE.exec(rest);
    if (!match) break;
    const tag = match[1].trim();
    if (tag && !tags.includes(tag)) {
      tags.push(tag);
    }
    rest = rest.slice(match[0].length);
  }
  return { tags, detail: rest.trim() };
}

/**
 * Serializes selected tags and optional free-text detail into the `error_reason` text column.
 */
export function serializeErrorReason(tags: string[], detail: string): string {
  const uniqueTags: string[] = [];
  for (const t of tags) {
    const clean = t.trim().replace(/[[\]]/g, "");
    if (clean && !uniqueTags.includes(clean)) {
      uniqueTags.push(clean);
    }
  }
  const prefix = uniqueTags.map((t) => `[${t}]`).join("");
  const trimmedDetail = detail.trim();
  if (!prefix) return trimmedDetail;
  if (!trimmedDetail) return prefix;
  return `${prefix} ${trimmedDetail}`;
}

/**
 * Toggles a preset tag in an existing `error_reason` string while preserving free-text notes.
 */
export function toggleErrorReasonTag(raw: string, tag: string): string {
  const { tags, detail } = parseErrorReason(raw);
  const exists = tags.includes(tag);
  const nextTags = exists ? tags.filter((t) => t !== tag) : [...tags, tag];
  return serializeErrorReason(nextTags, detail);
}

/**
 * Localizes a preset tag label for display while preserving custom/unknown tags verbatim.
 */
export function localizeErrorReasonTag(tag: string, locale: Locale): string {
  const found = PRESET_ERROR_REASONS.find((item) => item.tag === tag);
  if (!found) return tag;
  return locale === "en" ? found.labelEn : found.labelZh;
}

export const MAX_REVIEW_ELAPSED_MS = 300_000; // 5 minutes cap to avoid idle skew

export function clampReviewElapsedMs(rawMs: number): number {
  if (!Number.isFinite(rawMs) || rawMs <= 0) return 500;
  return Math.min(MAX_REVIEW_ELAPSED_MS, Math.max(200, Math.round(rawMs)));
}

export function formatElapsedDuration(ms: number, locale: Locale): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return locale === "en" ? "0s" : "0 秒";
  }
  const secs = ms / 1000;
  if (secs < 60) {
    const formatted = secs < 10 ? secs.toFixed(1) : String(Math.round(secs));
    return locale === "en" ? `${formatted}s` : `${formatted} 秒`;
  }
  const mins = Math.floor(secs / 60);
  const remSecs = Math.round(secs % 60);
  if (locale === "en") {
    return remSecs > 0 ? `${mins}m ${remSecs}s` : `${mins}m`;
  }
  return remSecs > 0 ? `${mins} 分 ${remSecs} 秒` : `${mins} 分钟`;
}

/**
 * Maps backend `recognize-photo` failure reason codes to clear, actionable bilingual messages.
 */
export function getVisionFailureMessage(reason: string | undefined, locale: Locale): string {
  const code = (reason ?? "").trim().toUpperCase();
  const isEn = locale === "en";

  switch (code) {
    case "VISION_NOT_CONFIGURED":
      return isEn
        ? "No vision-capable AI provider is configured yet. Open AI Settings to configure an API key, or fill in the question manually."
        : "当前尚未配置支持识图的视觉模型。请先在 AI 设置中配置可用模型，或手动补充题干。";
    case "IMAGE_TOO_LARGE":
      return isEn
        ? "Image payload exceeds the 6 MB limit. Please crop tighter and try recognizing again."
        : "图片体积超过 6 MB 上限，请重新裁剪聚焦题干后再尝试识别。";
    case "VISION_TIMEOUT":
      return isEn
        ? "Photo recognition timed out (20s). Please check network connectivity and click Retry Recognition."
        : "拍照识题超时（超过 20 秒），请检查网络后点击「重新识别」。";
    case "NO_IMAGE_DATA":
      return isEn
        ? "Invalid image data. Please capture or upload the photo again."
        : "图片数据无效，请重新拍照或选择图片。";
    case "VISION_PARSE_FAILED":
      return isEn
        ? "The vision model returned an unreadable format. Click Retry Recognition or edit the fields manually."
        : "模型返回格式异常，未能解析出题目字段。可点击「重新识别」或手动补充。";
    case "VISION_HTTP_401":
    case "VISION_HTTP_403":
      return isEn
        ? "Vision provider authentication failed (401/403). Please verify your API key in AI Settings."
        : "视觉模型鉴权失败（401/403），请检查 AI 设置中的密钥与权限。";
    case "VISION_HTTP_429":
      return isEn
        ? "Vision provider rate limit reached (429). Wait a few seconds and click Retry Recognition."
        : "视觉模型请求频率受限（429），请稍候几秒后点击「重新识别」。";
    default:
      if (code.startsWith("VISION_HTTP_")) {
        const status = code.replace("VISION_HTTP_", "");
        return isEn
          ? `Vision service returned HTTP ${status}. You can retry recognition or enter details manually.`
          : `视觉识别服务返回异常状态（HTTP ${status}），可点击「重新识别」或手动补充题干。`;
      }
      return isEn
        ? "Vision recognition failed. You can click Retry Recognition or enter the question details manually."
        : "拍照识题暂时失败，可点击「重新识别」重试，或手动补充题干内容。";
  }
}
