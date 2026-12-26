import {
  AlertTriangle,
  Check,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Ref,
  type TextareaHTMLAttributes,
} from "react";
import type { ClientAISettings, WorkspaceRole } from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { getActiveProviderRequestConfig, loadClientAISettings } from "../../lib/ai-settings";
import { ApiError, streamAIInlinePolish } from "../../lib/api";
import { isAIDailyQuotaExceededError, openAISettingsModal } from "../../lib/errors";
import {
  applyInlinePolishResult,
  buildInlinePolishRequest,
  extractPolishTargetText,
  getInlinePolishAction,
  INLINE_POLISH_ACTIONS,
  type InlinePolishActionId,
  type InlinePolishScenarioId,
  type TextSelectionRange,
} from "../../lib/inline-ai-polish";
import { isAbortError } from "../../lib/useAsyncResource";

export interface InlineAIPolishTextareaProps
  extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange"> {
  value: string;
  onValueChange: (nextValue: string) => void;
  /** 可选 AI 配置；未传时自动读取客户端本地配置 */
  aiSettings?: ClientAISettings;
  /** 可选当前用户 ID，用于在未传入 aiSettings 时按用户作用域读取配置 */
  userId?: string;
  /** 业务角色上下文（默认 teacher） */
  role?: WorkspaceRole;
  /** 服务端白名单写作场景枚举（对应 POST /api/ai/inline-polish 的 scenario 字段） */
  polishScenario?: InlinePolishScenarioId;
  /** 当前写作场景提示（如“家校公告正文”、“教案教学目标”） */
  contextHint?: string;
  /** 透传底层原生 textarea ref（用于光标位置插入模板变量等场景） */
  textareaRef?: Ref<HTMLTextAreaElement>;
  /** 可选自定义 data-testid 前缀 */
  testId?: string;
}

/**
 * 校验当前正文与发起润色时的目标快照是否仍然一致，防止并发编辑引发过期下标错位覆盖。
 */
export function isInlinePolishSnapshotValid(
  currentValue: string,
  targetRange: TextSelectionRange | null,
  sourceSnapshot: string,
): boolean {
  if (!targetRange) {
    return currentValue === sourceSnapshot;
  }
  return currentValue.slice(targetRange.start, targetRange.end) === sourceSnapshot;
}

/**
 * 判断内联 AI 润色错误是否属于每日配额超限或鉴权失败，需要展示“配置个人 AI Key”快捷入口。
 */
export function shouldOfferPersonalAIKeyAction(err: unknown): boolean {
  if (isAIDailyQuotaExceededError(err)) return true;
  if (!err || typeof err !== "object") return false;
  if (err instanceof ApiError) {
    return (
      err.status === 401 ||
      err.status === 403 ||
      err.code === "UNAUTHORIZED" ||
      err.code === "FORBIDDEN" ||
      err.code === "AI_DAILY_QUOTA_EXCEEDED"
    );
  }
  const candidate = err as { status?: unknown; code?: unknown };
  return (
    candidate.status === 401 ||
    candidate.status === 403 ||
    candidate.code === "UNAUTHORIZED" ||
    candidate.code === "FORBIDDEN" ||
    candidate.code === "AI_DAILY_QUOTA_EXCEEDED"
  );
}

/**
 * 可复用的内联 AI 润色文本域组件：
 * - 封装原生 `<textarea>`，完全保留纯文本与受控表单契约，不引入富文本编辑器。
 * - 选中文本时展示浮动操作条；未选中文本时在角落提供整段润色快捷 AI 按钮。
 * - 复用 POST /api/ai/inline-polish 服务端白名单接口流式获取改写建议，展示原文/新文对比预览，支持替换、追加、一步撤销与取消。
 * - 网络异常或模型降级时给出明确提示，绝不清空用户已输入正文。
 */
export function InlineAIPolishTextarea({
  value,
  onValueChange,
  aiSettings,
  userId,
  role: _role = "teacher",
  polishScenario = "lesson_plan",
  contextHint,
  textareaRef: externalTextareaRef,
  testId = "inline-ai-polish",
  className = "",
  disabled = false,
  ...textareaProps
}: InlineAIPolishTextareaProps) {
  const { locale } = useI18n();
  const isEn = locale === "en";

  const internalTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const setMergedTextareaRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      internalTextareaRef.current = node;
      if (typeof externalTextareaRef === "function") {
        externalTextareaRef(node);
      } else if (externalTextareaRef && "current" in externalTextareaRef) {
        (externalTextareaRef as { current: HTMLTextAreaElement | null }).current = node;
      }
    },
    [externalTextareaRef],
  );
  const abortRef = useRef<AbortController | null>(null);

  const [selectionRange, setSelectionRange] = useState<TextSelectionRange | null>(null);
  const [cornerMenuOpen, setCornerMenuOpen] = useState(false);

  // 预览与流式状态
  const [activeActionId, setActiveActionId] = useState<InlinePolishActionId | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [sourceSnapshot, setSourceSnapshot] = useState("");
  const [targetRange, setTargetRange] = useState<TextSelectionRange | null>(null);
  const [isFullParagraph, setIsFullParagraph] = useState(true);
  const [streamingText, setStreamingText] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [showPersonalKeyAction, setShowPersonalKeyAction] = useState(false);
  const [lastRequest, setLastRequest] = useState<{
    actionId: InlinePolishActionId;
    forceFullText: boolean;
    selection: TextSelectionRange | null;
  } | null>(null);

  // 组件级一步撤销快照
  const [undoSnapshot, setUndoSnapshot] = useState<string | null>(null);

  const isLockedForPreview = loading || previewOpen;

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  function syncSelectionFromTextarea() {
    const el = internalTextareaRef.current;
    if (!el || disabled || isLockedForPreview) {
      if (disabled) setSelectionRange(null);
      return;
    }
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    if (end > start && value.slice(start, end).trim().length > 0) {
      setSelectionRange({ start, end });
      setCornerMenuOpen(false);
    } else {
      setSelectionRange(null);
    }
  }

  function handleStopGeneration() {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
  }

  function handleDiscardPreview() {
    abortRef.current?.abort();
    abortRef.current = null;
    setPreviewOpen(false);
    setLoading(false);
    setStreamingText("");
    setError(null);
    setFallbackNotice(null);
    setShowPersonalKeyAction(false);
    setActiveActionId(null);
  }

  async function runPolishAction(
    actionId: InlinePolishActionId,
    forceFullText = false,
    overrideSelection?: TextSelectionRange | null,
  ) {
    if (disabled) return;
    const effectiveSelection = forceFullText
      ? null
      : overrideSelection !== undefined
        ? overrideSelection
        : selectionRange;
    setLastRequest({ actionId, forceFullText, selection: effectiveSelection });

    const extracted = extractPolishTargetText(value, effectiveSelection);
    if (!extracted.targetText.trim()) {
      setShowPersonalKeyAction(false);
      setError(
        isEn
          ? "Please enter some text before using AI polish."
          : "请先输入正文内容后再使用 AI 润色。",
      );
      setPreviewOpen(true);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setCornerMenuOpen(false);
    setActiveActionId(actionId);
    setSourceSnapshot(extracted.targetText);
    setTargetRange(extracted.range);
    setIsFullParagraph(extracted.isFullText);
    setStreamingText("");
    setError(null);
    setFallbackNotice(null);
    setShowPersonalKeyAction(false);
    setPreviewOpen(true);
    setLoading(true);

    try {
      const resolvedSettings = aiSettings ?? loadClientAISettings(userId);
      const providerCfg = getActiveProviderRequestConfig(resolvedSettings);
      const polishRequest = buildInlinePolishRequest({
        actionId,
        scenario: polishScenario,
        sourceText: extracted.targetText,
        locale,
        contextHint,
        provider: providerCfg.provider,
        model: providerCfg.model,
        apiKey: providerCfg.apiKey,
        baseUrl: providerCfg.baseUrl,
        allowFallback: true,
      });

      let accumulated = "";
      const response = await streamAIInlinePolish(polishRequest, {
        signal: controller.signal,
        onDelta: (delta) => {
          if (controller.signal.aborted) return;
          accumulated += delta;
          setStreamingText(accumulated);
        },
      });

      if (controller.signal.aborted) return;

      const finalText = (response.reply || accumulated).trim();
      if (!finalText) {
        setError(
          isEn
            ? "AI returned an empty suggestion. Your original text is preserved."
            : "AI 未返回有效改写内容，已完整保留您的原文。",
        );
      } else {
        setStreamingText(finalText);
      }

      if (response.usedFallback || response.degraded) {
        const reason = response.fallbackReason || response.degradeReason;
        setFallbackNotice(
          reason
            ? isEn
              ? `Model fallback active: ${reason}`
              : `当前处于模型降级模式：${reason}`
            : isEn
              ? "Model fallback active. Review the draft before applying."
              : "当前处于模型降级模式，请核对改写内容后再应用。",
        );
      }
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return;
      const offerPersonalKey = shouldOfferPersonalAIKeyAction(err);
      setShowPersonalKeyAction(offerPersonalKey);
      const rawMsg = err instanceof Error ? err.message : "";
      if (isAIDailyQuotaExceededError(err)) {
        setError(
          isEn
            ? "Daily school AI quota reached. Configure your personal AI Key to continue."
            : "今日学校 AI 公共额度已用尽，可配置个人 AI Key 继续使用。",
        );
      } else {
        setError(
          isEn
            ? `AI polish failed${rawMsg ? ` (${rawMsg})` : ""}. Your original text was not modified.`
            : `AI 润色请求失败${rawMsg ? `（${rawMsg}）` : ""}，已保留您原有的正文内容。`,
        );
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setLoading(false);
      }
    }
  }

  function handleApply(mode: "replace" | "append") {
    if (!streamingText.trim()) return;
    if (!isInlinePolishSnapshotValid(value, targetRange, sourceSnapshot)) {
      setError(
        isEn
          ? "Original text changed since polish started. Replacement was aborted to prevent misplacement."
          : "原文已发生变化，为避免错位覆盖已中止替换，请重试或重新选区。",
      );
      return;
    }
    const { nextValue, previousValue } = applyInlinePolishResult({
      fullText: value,
      selection: isFullParagraph ? null : targetRange,
      generatedText: streamingText,
      mode,
    });
    if (nextValue !== previousValue) {
      setUndoSnapshot(previousValue);
      onValueChange(nextValue);
    }
    setSelectionRange(null);
    handleDiscardPreview();
    internalTextareaRef.current?.focus();
  }

  function handleUndo() {
    if (undoSnapshot === null) return;
    onValueChange(undoSnapshot);
    setUndoSnapshot(null);
    internalTextareaRef.current?.focus();
  }

  const hasSelection = Boolean(selectionRange && selectionRange.end > selectionRange.start);
  const hasContent = value.trim().length > 0;
  const activeSpec = activeActionId ? getInlinePolishAction(activeActionId) : null;

  const isReadOnly = Boolean(textareaProps.readOnly) || isLockedForPreview;

  return (
    <div className="relative" data-testid={`${testId}-wrapper`}>
      {/* 选区浮动操作条（绝对悬浮定位，避免划词时挤压下方表单产生 0px 以外的纵向抖动） */}
      {hasSelection && !disabled && !previewOpen && (
        <div
          role="toolbar"
          aria-label={isEn ? "Inline AI selection actions" : "选中文本 AI 润色操作条"}
          data-testid={`${testId}-selection-toolbar`}
          className="absolute bottom-full left-0 z-20 mb-1.5 flex max-w-full flex-wrap items-center gap-1 rounded-xl border border-[var(--role-border)] bg-[var(--surface-elevated)] px-2 py-1.5 shadow-md"
        >
          <span className="inline-flex items-center gap-1 pr-1 text-[11px] font-semibold text-[var(--role-primary)]">
            <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>{isEn ? "Selection AI" : "选区 AI"}</span>
          </span>
          {INLINE_POLISH_ACTIONS.map((action) => (
            <button
              key={action.id}
              type="button"
              data-testid={`${testId}-sel-action-${action.id}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void runPolishAction(action.id, false)}
              className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-primary)] transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              {isEn ? action.labelEn : action.labelZh}
            </button>
          ))}
        </div>
      )}

      {/* 原生 textarea + 角落整段润色/撤销按钮 */}
      <div className="relative">
        <textarea
          {...textareaProps}
          ref={setMergedTextareaRef}
          value={value}
          disabled={disabled}
          readOnly={isReadOnly}
          aria-readonly={isReadOnly || undefined}
          onChange={(e) => {
            if (isLockedForPreview) return;
            setUndoSnapshot(null);
            setSelectionRange(null);
            onValueChange(e.target.value);
          }}
          onSelect={syncSelectionFromTextarea}
          onMouseUp={syncSelectionFromTextarea}
          onKeyUp={syncSelectionFromTextarea}
          className={`${className} pr-10 ${isLockedForPreview ? "cursor-not-allowed opacity-85" : ""}`}
        />

        {/* 右上角快捷 AI 润色入口（无选区时提供整段润色）+ 一步撤销 */}
        {!disabled && (
          <div className="absolute top-1.5 right-1.5 flex items-center gap-1">
            {undoSnapshot !== null && !isLockedForPreview && (
              <button
                type="button"
                data-testid={`${testId}-undo-btn`}
                onClick={handleUndo}
                title={isEn ? "Undo last AI rewrite" : "撤销上一步 AI 改写"}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-1.5 py-1 text-[10px] font-semibold text-[var(--tone-warning-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                <span>{isEn ? "Undo" : "撤销"}</span>
              </button>
            )}

            <button
              type="button"
              data-testid={`${testId}-corner-btn`}
              disabled={!hasContent || isLockedForPreview}
              onClick={() => setCornerMenuOpen((prev) => !prev)}
              aria-expanded={cornerMenuOpen}
              aria-label={isEn ? "AI polish full text" : "AI 润色整段文本"}
              title={
                hasContent
                  ? isEn
                    ? "AI polish full text"
                    : "AI 润色整段内容"
                  : isEn
                    ? "Enter text first to use AI polish"
                    : "输入文本后可使用 AI 润色"
              }
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)]/95 text-[var(--role-primary)] shadow-xs transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      {/* 流式生成/预览期间只读锁定轻提示 */}
      {isLockedForPreview && (
        <p
          role="status"
          data-testid={`${testId}-readonly-notice`}
          className="mt-1 inline-flex items-center gap-1.5 text-[11px] text-[var(--ink-muted)]"
        >
          <Lock className="h-3 w-3 shrink-0 text-[var(--role-primary)]" aria-hidden="true" />
          <span>
            {loading
              ? isEn
                ? "AI is generating — original text is temporarily locked to protect selection."
                : "AI 正在流式生成，已临时锁定原文以防止选区错位。"
              : isEn
                ? "Preview open — apply or discard to resume editing."
                : "正在预览 AI 改写建议，应用或放弃后可继续编辑原文。"}
          </span>
        </p>
      )}

      {/* 角落整段润色下拉菜单 */}
      {cornerMenuOpen && !disabled && (
        <div
          role="menu"
          data-testid={`${testId}-corner-menu`}
          className="mt-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-elevated)] p-2 shadow-md"
        >
          <div className="mb-1.5 flex items-center justify-between px-1">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--ink-secondary)]">
              <Sparkles className="h-3 w-3 text-[var(--role-primary)]" aria-hidden="true" />
              <span>{isEn ? "AI Polish (Full Text)" : "AI 整段润色"}</span>
            </span>
            <button
              type="button"
              onClick={() => setCornerMenuOpen(false)}
              aria-label={isEn ? "Close AI menu" : "关闭 AI 菜单"}
              className="rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            {INLINE_POLISH_ACTIONS.map((action) => (
              <button
                key={action.id}
                type="button"
                role="menuitem"
                data-testid={`${testId}-full-action-${action.id}`}
                onClick={() => void runPolishAction(action.id, true)}
                className="flex flex-col items-start rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-left transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                <span className="text-[11px] font-semibold text-[var(--ink-primary)]">
                  {isEn ? action.labelEn : action.labelZh}
                </span>
                <span className="mt-0.5 line-clamp-1 text-[10px] text-[var(--ink-muted)]">
                  {isEn ? action.shortDescEn : action.shortDescZh}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 流式对比预览浮层 */}
      {previewOpen && (
        <div
          data-testid={`${testId}-preview-panel`}
          className="mt-2 overflow-hidden rounded-xl border border-[var(--role-border)] bg-[var(--surface-elevated)] shadow-md"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--surface-border)] bg-[var(--role-soft)]/50 px-3 py-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--role-soft-ink)]">
              <Sparkles className="h-3.5 w-3.5 text-[var(--role-primary)]" aria-hidden="true" />
              <span>
                {activeSpec
                  ? isEn
                    ? `${activeSpec.labelEn} (${isFullParagraph ? "Full text" : "Selection"})`
                    : `${activeSpec.labelZh}（${isFullParagraph ? "整段" : "选区"}）`
                  : isEn
                    ? "AI Polish Preview"
                    : "AI 润色预览"}
              </span>
              {loading && (
                <Loader2
                  className="h-3 w-3 animate-spin text-[var(--role-primary)] motion-reduce:animate-none"
                  aria-hidden="true"
                />
              )}
            </div>
            <div className="flex items-center gap-1">
              {loading && (
                <button
                  type="button"
                  onClick={handleStopGeneration}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--tone-danger-ink)] hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  <Square className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                  <span>{isEn ? "Stop" : "停止"}</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleDiscardPreview}
                aria-label={isEn ? "Discard preview" : "关闭预览"}
                className="rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="space-y-2 p-3">
            {fallbackNotice && (
              <div
                role="status"
                className="flex items-start gap-1.5 rounded-lg border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2.5 py-1.5 text-[11px] text-[var(--tone-warning-ink)]"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{fallbackNotice}</span>
              </div>
            )}

            {error ? (
              <div
                role="alert"
                data-testid={`${testId}-error-alert`}
                className="flex items-start gap-2 rounded-lg border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2.5 py-2 text-xs text-[var(--tone-danger-ink)]"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{error}</span>
              </div>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 p-2.5">
                  <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
                    {isEn ? "Original" : "原文"}
                  </p>
                  <p className="max-h-36 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-[var(--ink-secondary)]">
                    {sourceSnapshot}
                  </p>
                </div>

                <div className="rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] p-2.5">
                  <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--role-primary)]">
                    {isEn ? "AI Suggestion" : "AI 改写建议"}
                  </p>
                  <p
                    data-testid={`${testId}-suggestion-text`}
                    className="max-h-36 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-[var(--ink-primary)]"
                  >
                    {streamingText ||
                      (loading
                        ? isEn
                          ? "Generating suggestion…"
                          : "正在流式生成改写建议…"
                        : "")}
                  </p>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
              <button
                type="button"
                data-testid={`${testId}-discard-btn`}
                onClick={handleDiscardPreview}
                className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                {isEn ? "Discard" : "放弃"}
              </button>

              {error ? (
                <>
                  {showPersonalKeyAction && (
                    <button
                      type="button"
                      data-testid={`${testId}-open-ai-settings-btn`}
                      onClick={() => openAISettingsModal("personal")}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                    >
                      <KeyRound className="h-3 w-3" aria-hidden="true" />
                      <span>{isEn ? "Configure Personal AI Key" : "配置个人 AI Key"}</span>
                    </button>
                  )}
                  {lastRequest && (
                    <button
                      type="button"
                      data-testid={`${testId}-retry-btn`}
                      disabled={loading}
                      onClick={() =>
                        void runPolishAction(
                          lastRequest.actionId,
                          lastRequest.forceFullText,
                          lastRequest.selection,
                        )
                      }
                      className="k12-btn-primary inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold text-white transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <RefreshCw className="h-3 w-3" aria-hidden="true" />
                      <span>{isEn ? "Retry" : "重试"}</span>
                    </button>
                  )}
                </>
              ) : (
                <>
                  <button
                    type="button"
                    data-testid={`${testId}-append-btn`}
                    disabled={loading || !streamingText.trim()}
                    onClick={() => handleApply("append")}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Plus className="h-3 w-3" aria-hidden="true" />
                    <span>{isEn ? "Append to end" : "追加到末尾"}</span>
                  </button>
                  <button
                    type="button"
                    data-testid={`${testId}-replace-btn`}
                    disabled={loading || !streamingText.trim()}
                    onClick={() => handleApply("replace")}
                    className="k12-btn-primary inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold text-white transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Check className="h-3 w-3" aria-hidden="true" />
                    <span>
                      {isFullParagraph
                        ? isEn
                          ? "Replace all"
                          : "替换全文"
                        : isEn
                          ? "Replace selection"
                          : "替换选区"}
                    </span>
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
