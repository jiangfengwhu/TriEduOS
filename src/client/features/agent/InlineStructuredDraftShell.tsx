import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Lock,
  RefreshCw,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import { EXAM_IN_PROGRESS_AI_LOCKED_CODE } from "@shared/error-codes";
import { StreamAIChatError } from "@/core";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { Reveal } from "@/components/ui/reveal";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";

export type InlineDraftPhase = "idle" | "loading" | "draft" | "confirming" | "error";

export interface InlineStructuredDraftShellProps<T> {
  /** 模块标题（如「AI 结构化拆题草稿」） */
  title: string;
  /** 简短说明 */
  description?: string;
  /** 触发按钮文案 */
  triggerLabel: string;
  /** 确认落位按钮文案（默认「确认落位」） */
  confirmLabel?: string;
  /** 重新生成按钮文案（默认「重新生成」） */
  regenerateLabel?: string;
  /** 放弃草稿按钮文案（默认「放弃草稿」） */
  discardLabel?: string;
  /** 加载中提示文案 */
  loadingLabel?: string;
  /** 是否禁用触发按钮 */
  disabled?: boolean;
  /** 是否因考试锁定禁用 */
  examLocked?: boolean;
  /** 考试锁定提示文案 */
  examLockedHint?: string;
  /** 用于 Paper 手绘墨线的稳定种子 */
  seed: string;
  /** 测试定位标识前缀 */
  testIdPrefix: string;
  /** 触发按钮变体 */
  triggerVariant?: "default" | "outline" | "secondary" | "ghost";
  /** 触发按钮尺寸 */
  triggerSize?: "sm" | "default";
  /** 可选自定义次要动作（如家长周报「分享」） */
  extraDraftActions?: (draft: T) => ReactNode;
  /** 生成结构化草稿异步回调 */
  onGenerate: (helpers: {
    signal: AbortSignal;
    setProgressText: (text: string) => void;
  }) => Promise<T>;
  /** 确认落位回调（可返回 Promise，完成后自动收起草稿） */
  onConfirm: (draft: T) => void | Promise<void>;
  /** 放弃草稿回调 */
  onDiscard?: () => void;
  /** 渲染可编辑的结构化草稿主体 */
  renderDraft: (draft: T, updateDraft: (updater: T | ((prev: T) => T)) => void) => ReactNode;
  /** 初始状态（主要用于单元测试与受控场景） */
  initialDraft?: T | null;
  /** 隐藏默认触发按钮（当外部自定义触发位置时使用） */
  hideTriggerWhenIdle?: boolean;
  /** 外部命令式触发版本号（递增时自动发起生成） */
  externalTriggerNonce?: number;
  className?: string;
}

function isExamLockedError(err: unknown): boolean {
  if (err instanceof StreamAIChatError) {
    const code = err.code.toUpperCase();
    return code === EXAM_IN_PROGRESS_AI_LOCKED_CODE || code === "EXAM_LOCKED";
  }
  if (err && typeof err === "object" && "code" in err) {
    const code = String((err as { code?: unknown }).code ?? "").toUpperCase();
    return code === EXAM_IN_PROGRESS_AI_LOCKED_CODE || code === "EXAM_LOCKED";
  }
  return false;
}

/**
 * 通用原位结构化草稿生成框架（无聊天框、所见即所得、可微调草稿确认即落库）。
 * 状态机：idle → loading（骨架屏 + 流式进度）→ draft（可编辑预览 + 确认落位 / 重新生成 / 放弃草稿）→ confirming / error。
 */
export function InlineStructuredDraftShell<T>({
  title,
  description,
  triggerLabel,
  confirmLabel = "确认落位",
  regenerateLabel = "重新生成",
  discardLabel = "放弃草稿",
  loadingLabel = "正在原位生成结构化草稿...",
  disabled = false,
  examLocked = false,
  examLockedHint = "考试锁定期间已暂停 AI 生成功能，交卷后自动恢复。",
  seed,
  testIdPrefix,
  triggerVariant = "outline",
  triggerSize = "sm",
  extraDraftActions,
  onGenerate,
  onConfirm,
  onDiscard,
  renderDraft,
  initialDraft = null,
  hideTriggerWhenIdle = false,
  externalTriggerNonce = 0,
  className = "",
}: InlineStructuredDraftShellProps<T>) {
  const [phase, setPhase] = useState<InlineDraftPhase>(initialDraft ? "draft" : "idle");
  const [draft, setDraft] = useState<T | null>(initialDraft);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lockedByError, setLockedByError] = useState(false);
  const [progressChars, setProgressChars] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const prevNonceRef = useRef(externalTriggerNonce);
  const prevExamLockedRef = useRef(examLocked);

  const effectiveExamLocked = examLocked || lockedByError;

  // 外部 examLocked 解除（由 true 变为 false）时自动清除内部异常锁态，恢复生成能力
  useEffect(() => {
    if (prevExamLockedRef.current && !examLocked && lockedByError) {
      setLockedByError(false);
      setErrorMessage(null);
      setPhase((prev) => (prev === "error" ? (draft ? "draft" : "idle") : prev));
    }
    prevExamLockedRef.current = examLocked;
  }, [draft, examLocked, lockedByError]);

  const stopGeneration = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setPhase((prev) => (prev === "loading" ? (draft ? "draft" : "idle") : prev));
  }, [draft]);

  const handleGenerate = useCallback(
    async (bypassErrorLock = false) => {
      if (disabled || examLocked || (!bypassErrorLock && lockedByError)) return;
      if (bypassErrorLock && lockedByError) {
        setLockedByError(false);
      }
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setPhase("loading");
      setErrorMessage(null);
      setProgressChars(0);

      try {
        const nextDraft = await onGenerate({
          signal: controller.signal,
          setProgressText: (text) => {
            setProgressChars(text.length);
          },
        });
        if (controller.signal.aborted) return;
        setLockedByError(false);
        setDraft(nextDraft);
        setPhase("draft");
      } catch (err) {
        if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
          setPhase(draft ? "draft" : "idle");
          return;
        }
        if (isExamLockedError(err)) {
          setLockedByError(true);
          setErrorMessage(examLockedHint);
        } else {
          setErrorMessage(err instanceof Error ? err.message : "生成结构化草稿失败，请稍后重试。");
        }
        setPhase("error");
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
    },
    [disabled, draft, examLocked, examLockedHint, lockedByError, onGenerate],
  );

  useEffect(() => {
    if (externalTriggerNonce > 0 && externalTriggerNonce !== prevNonceRef.current) {
      prevNonceRef.current = externalTriggerNonce;
      void handleGenerate();
    }
  }, [externalTriggerNonce, handleGenerate]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const updateDraft = useCallback((updater: T | ((prev: T) => T)) => {
    setDraft((prev) => {
      if (typeof updater === "function") {
        if (prev === null) return prev;
        return (updater as (current: T) => T)(prev);
      }
      return updater;
    });
  }, []);

  const handleConfirm = async () => {
    if (draft === null || phase === "confirming") return;
    setPhase("confirming");
    setErrorMessage(null);
    try {
      await onConfirm(draft);
      setDraft(null);
      setPhase("idle");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "确认落位失败，请重试。");
      setPhase("draft");
    }
  };

  const handleDiscard = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setDraft(null);
    setErrorMessage(null);
    setLockedByError(false);
    setPhase("idle");
    onDiscard?.();
  };

  if (phase === "idle") {
    if (hideTriggerWhenIdle) {
      return null;
    }
    return (
      <div className={`inline-flex flex-wrap items-center gap-2 ${className}`}>
        <Button
          type="button"
          size={triggerSize}
          variant={triggerVariant}
          disabled={disabled || effectiveExamLocked}
          data-testid={`${testIdPrefix}-trigger`}
          onClick={() => void handleGenerate()}
        >
          {effectiveExamLocked ? (
            <Lock className="size-3.5 text-ink-muted" />
          ) : (
            <Sparkles className="size-3.5 text-marker" />
          )}
          <span>{triggerLabel}</span>
        </Button>
        {effectiveExamLocked ? (
          <span
            className="text-xs text-ink-muted"
            data-testid={`${testIdPrefix}-exam-locked-hint`}
          >
            {examLockedHint}
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <Paper
      stock="slip"
      edge="cut"
      tilt={false}
      seed={seed}
      data-testid={`${testIdPrefix}-shell`}
      data-draft-phase={phase}
      className={`space-y-3 p-3.5 ${className}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="size-4 shrink-0 text-marker" />
            <span className="font-hand text-sm font-bold text-ink">{title}</span>
            <Badge variant="secondary" className="text-xs">
              {phase === "loading"
                ? "生成中"
                : phase === "confirming"
                  ? "落位中"
                  : phase === "error"
                    ? "需重试"
                    : "待微调确认"}
            </Badge>
          </div>
          {description ? <p className="text-xs text-ink-muted">{description}</p> : null}
        </div>

        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-label={discardLabel}
          data-testid={`${testIdPrefix}-close`}
          onClick={handleDiscard}
          className="h-7 shrink-0 px-2 text-xs text-ink-muted hover:text-ink"
        >
          <X className="size-3.5" />
        </Button>
      </div>

      {phase === "loading" ? (
        <div className="space-y-2.5 py-1" data-testid={`${testIdPrefix}-loading`}>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-soft">
            <span>
              {loadingLabel}
              {progressChars > 0 ? `（已接收 ${progressChars} 字）` : ""}
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-testid={`${testIdPrefix}-stop`}
              onClick={stopGeneration}
              className="h-7 px-2 text-xs"
            >
              <Square className="size-3" />
              <span>停止</span>
            </Button>
          </div>
          <div className="space-y-2">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-5/6" />
          </div>
        </div>
      ) : null}

      {phase === "error" ? (
        <div className="space-y-3" data-testid={`${testIdPrefix}-error`}>
          <div className="flex items-start gap-2 rounded-sm border border-line-soft bg-paper/70 p-2.5 text-xs text-ink">
            {effectiveExamLocked ? (
              <Lock className="mt-0.5 size-4 shrink-0 text-ink-muted" />
            ) : (
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-red" />
            )}
            <span className="leading-relaxed">{errorMessage || "生成失败，请稍后重试。"}</span>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-testid={`${testIdPrefix}-discard`}
              onClick={handleDiscard}
            >
              {discardLabel}
            </Button>
            {lockedByError && !examLocked ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid={`${testIdPrefix}-recheck-retry`}
                onClick={() => void handleGenerate(true)}
              >
                <RefreshCw className="size-3.5" />
                <span>重新检测并重试</span>
              </Button>
            ) : !effectiveExamLocked ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid={`${testIdPrefix}-retry`}
                onClick={() => void handleGenerate()}
              >
                <RefreshCw className="size-3.5" />
                <span>{regenerateLabel}</span>
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {(phase === "draft" || phase === "confirming") && draft !== null ? (
        <Reveal effect="soak" threshold={0.01} className="space-y-3" data-testid={`${testIdPrefix}-preview`}>
          {errorMessage ? (
            <p className="rounded-sm border border-line-soft bg-paper/70 px-2.5 py-1.5 text-xs text-red">
              {errorMessage}
            </p>
          ) : null}

          <div className="space-y-2.5">{renderDraft(draft, updateDraft)}</div>

          <Separator />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={phase === "confirming"}
                data-testid={`${testIdPrefix}-discard`}
                onClick={handleDiscard}
              >
                <X className="size-3.5" />
                <span>{discardLabel}</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={phase === "confirming" || effectiveExamLocked}
                data-testid={`${testIdPrefix}-regenerate`}
                onClick={() => void handleGenerate()}
              >
                <RefreshCw className="size-3.5" />
                <span>{regenerateLabel}</span>
              </Button>
              {extraDraftActions ? extraDraftActions(draft) : null}
            </div>

            <Button
              type="button"
              size="sm"
              disabled={phase === "confirming"}
              data-testid={`${testIdPrefix}-confirm`}
              onClick={() => void handleConfirm()}
            >
              <CheckCircle2 className="size-3.5" />
              <span>{phase === "confirming" ? "正在落位..." : confirmLabel}</span>
            </Button>
          </div>
        </Reveal>
      ) : null}
    </Paper>
  );
}
