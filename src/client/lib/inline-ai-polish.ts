import type {
  AIInlinePolishRequest,
  AIMessage,
  AIProviderId,
  InlinePolishActionId,
  InlinePolishOptions,
  InlinePolishScenarioId,
  Locale,
} from "../../shared/types";

export type {
  AIInlinePolishRequest,
  InlinePolishActionId,
  InlinePolishOptions,
  InlinePolishScenarioId,
};

export const INLINE_POLISH_SCENARIOS: readonly InlinePolishScenarioId[] = [
  "lesson_plan",
  "announcement",
  "grading_feedback",
  "return_reason",
  "direct_message",
  "batch_message",
] as const;

export interface InlinePolishActionSpec {
  id: InlinePolishActionId;
  labelZh: string;
  labelEn: string;
  shortDescZh: string;
  shortDescEn: string;
  instructionZh: string;
  instructionEn: string;
}

export interface TextSelectionRange {
  start: number;
  end: number;
}

export const INLINE_POLISH_ACTIONS: readonly InlinePolishActionSpec[] = [
  {
    id: "polish",
    labelZh: "润色措辞",
    labelEn: "Polish wording",
    shortDescZh: "提升表达流畅度与专业度，保留原意",
    shortDescEn: "Improve clarity and fluency while preserving meaning",
    instructionZh:
      "请对以下中文/英文教学文本进行专业润色，修正语病、优化用词与句式，保持原意不变，直接输出改写后的纯文本，不要添加额外解释或引号。",
    instructionEn:
      "Polish the following K12 education text for clarity, grammar, and professionalism while keeping the original meaning. Output only the rewritten plain text without commentary or quotes.",
  },
  {
    id: "concise",
    labelZh: "精简要点",
    labelEn: "Make concise",
    shortDescZh: "去除冗余表述，提炼核心信息",
    shortDescEn: "Trim filler and distill key points",
    instructionZh:
      "请精简以下文本，保留所有关键事实、时间与要求，去除冗余修饰，条理清晰，直接输出精简后的纯文本，不要添加额外说明。",
    instructionEn:
      "Make the following text more concise while preserving all key facts, dates, and requirements. Output only the concise plain text without commentary.",
  },
  {
    id: "expand",
    labelZh: "扩写内容",
    labelEn: "Expand details",
    shortDescZh: "补充具体细节与可执行指引",
    shortDescEn: "Add concrete details and actionable guidance",
    instructionZh:
      "请在保持原意的前提下适度扩写以下教学或家校文本，补充清晰、可执行的细节或步骤，篇幅适中，直接输出扩写后的纯文本，不要添加额外说明。",
    instructionEn:
      "Thoughtfully expand the following text with clear, actionable details while keeping the original intent. Output only the expanded plain text without commentary.",
  },
  {
    id: "parent_tone",
    labelZh: "调整家长沟通语气",
    labelEn: "Parent-friendly tone",
    shortDescZh: "温和尊重、低焦虑、鼓励式家校沟通语气",
    shortDescEn: "Warm, respectful, encouraging home-school tone",
    instructionZh:
      "请将以下内容改写为温和、尊重、低焦虑且具鼓励性的家校沟通语气，适合发送给学生家长，保留关键信息与配合事项，直接输出改写后的纯文本，不要添加额外解释。",
    instructionEn:
      "Rewrite the following text in a warm, respectful, low-anxiety, and encouraging tone suitable for parent communication while preserving all key details. Output only the rewritten plain text.",
  },
];

export function getInlinePolishAction(actionId: InlinePolishActionId): InlinePolishActionSpec {
  return (
    INLINE_POLISH_ACTIONS.find((item) => item.id === actionId) ?? INLINE_POLISH_ACTIONS[0]
  );
}

/**
 * 构造发送给 POST /api/ai/inline-polish 的服务端白名单内联润色请求体。
 * 客户端仅提交白名单动作、白名单场景、语言与待润色文本，严禁发送 system 提示词。
 */
export function buildInlinePolishRequest(params: {
  actionId: InlinePolishActionId;
  scenario: InlinePolishScenarioId;
  sourceText: string;
  locale: Locale;
  contextHint?: string;
  provider?: AIProviderId;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  allowFallback?: boolean;
}): AIInlinePolishRequest {
  const hint = params.contextHint?.trim();
  return {
    action: params.actionId,
    scenario: params.scenario,
    text: params.sourceText,
    language: params.locale === "en" ? "en" : "zh",
    locale: params.locale,
    ...(hint ? { contextHint: hint } : {}),
    ...(params.provider ? { provider: params.provider } : {}),
    ...(params.model ? { model: params.model } : {}),
    ...(params.apiKey ? { apiKey: params.apiKey } : {}),
    ...(params.baseUrl ? { baseUrl: params.baseUrl } : {}),
    ...(params.allowFallback !== undefined ? { allowFallback: params.allowFallback } : {}),
  };
}

/**
 * 构造发送给 POST /api/ai/chat 的白名单结构化润色参数，由服务端注入权威 system 提示词与 contextHint。
 */
export function buildInlinePolishOptions(params: {
  actionId: InlinePolishActionId;
  scenario?: InlinePolishScenarioId;
  contextHint?: string;
}): InlinePolishOptions {
  const hint = params.contextHint?.trim();
  return {
    action: params.actionId,
    ...(params.scenario ? { scenario: params.scenario } : {}),
    ...(hint ? { contextHint: hint } : {}),
  };
}

/**
 * 构造发送给 POST /api/ai/chat 的纯文本改写消息序列。
 * 严格遵循服务端护栏契约：客户端绝不发送 role: "system" 消息，
 * 格式约束与 contextHint 由服务端通过 inlinePolish 参数构造权威 system 提示词。
 */
export function buildInlinePolishMessages(params: {
  actionId: InlinePolishActionId;
  sourceText: string;
  locale: Locale;
  contextHint?: string;
}): AIMessage[] {
  const { actionId, sourceText, locale } = params;
  const spec = getInlinePolishAction(actionId);
  const isEn = locale === "en";

  const userPrompt = isEn
    ? `${spec.instructionEn}\n\n---\n${sourceText}`
    : `${spec.instructionZh}\n\n---\n${sourceText}`;

  return [{ role: "user", content: userPrompt }];
}

/**
 * 规范化选区边界，确保在当前文本长度范围内且 start <= end。
 */
export function clampSelectionRange(
  fullText: string,
  selection: TextSelectionRange | null,
): TextSelectionRange | null {
  if (!selection) return null;
  const len = fullText.length;
  const start = Math.max(0, Math.min(selection.start, len));
  const end = Math.max(start, Math.min(selection.end, len));
  if (end <= start) return null;
  return { start, end };
}

/**
 * 提取本次润色的目标源文本（有有效选区则取选区，否则取全文）。
 */
export function extractPolishTargetText(
  fullText: string,
  selection: TextSelectionRange | null,
): { targetText: string; range: TextSelectionRange | null; isFullText: boolean } {
  const clamped = clampSelectionRange(fullText, selection);
  if (clamped) {
    const selected = fullText.slice(clamped.start, clamped.end);
    if (selected.trim().length > 0) {
      return { targetText: selected, range: clamped, isFullText: false };
    }
  }
  return { targetText: fullText, range: null, isFullText: true };
}

/**
 * 将 AI 生成的改写文本应用到原文本（支持替换选区/替换全文、追加到末尾），并返回用于一步撤销的 previousValue。
 */
export function applyInlinePolishResult(params: {
  fullText: string;
  selection: TextSelectionRange | null;
  generatedText: string;
  mode: "replace" | "append";
}): { nextValue: string; previousValue: string } {
  const { fullText, selection, generatedText, mode } = params;
  const cleaned = generatedText.trim();
  if (!cleaned) {
    return { nextValue: fullText, previousValue: fullText };
  }

  const clamped = clampSelectionRange(fullText, selection);

  if (mode === "replace") {
    if (clamped) {
      const nextValue =
        fullText.slice(0, clamped.start) + cleaned + fullText.slice(clamped.end);
      return { nextValue, previousValue: fullText };
    }
    return { nextValue: cleaned, previousValue: fullText };
  }

  // append 模式：若存在选区则追加在选区之后，否则追加在全文末尾
  if (clamped) {
    const before = fullText.slice(0, clamped.end);
    const after = fullText.slice(clamped.end);
    const joiner = before.endsWith("\n") || before.endsWith(" ") ? "" : "\n";
    const nextValue = `${before}${joiner}${cleaned}${after}`;
    return { nextValue, previousValue: fullText };
  }

  const separator = !fullText.trim()
    ? ""
    : fullText.endsWith("\n")
      ? ""
      : "\n\n";
  return {
    nextValue: `${fullText}${separator}${cleaned}`,
    previousValue: fullText,
  };
}
