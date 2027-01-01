import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Columns2,
  CornerDownLeft,
  FileDiff,
  Loader2,
  Lock,
  RotateCcw,
  Sparkles,
  Square,
  Undo2,
  X,
} from "lucide-react";
import type { WorkspaceRole } from "@shared/types";
import {
  getActiveProviderRequestConfig,
  loadClientAISettings,
  openAISettingsModal,
  streamAIInlinePolish,
  type AIInlinePolishExtendedActionId,
} from "@/api";
import { useIsSandbox } from "@/core";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { classifyAIError } from "@/lib/ai-error-presenter";
import { createKeyedDeltaBatcher, type KeyedDeltaBatcher } from "@/lib/rafBatcher";
import {
  BUILT_IN_INLINE_TEXT_ASSIST_PRESETS,
  selectInlineAssistPresets,
  usePromptRegistry,
  type InlineTextAssistPreset,
  type InlineTextAssistScenario,
} from "@/lib/prompt-registry";
import { requestOpenFamilyAIPackDialog } from "./family-ai-pack-events";
import { useGlobalAssistantState } from "./GlobalAssistantContext";
import {
  applySelectionReplacement,
  buildSelectionContextHint,
  captureSelectionSnapshot,
  computeInlineTextDiff,
  MAX_INLINE_CUSTOM_INSTRUCTION_LENGTH,
  summarizeDiffStats,
  validateCustomInstructionInput,
  type InlineDiffSegment,
  type TextSelectionSnapshot,
} from "./inlineTextAssistUtils";

const EMPTY_DIFF_SEGMENTS: readonly InlineDiffSegment[] = [];

export type { InlineTextAssistPreset, InlineTextAssistScenario };

export const INLINE_TEXT_ASSIST_PRESETS: Record<
  InlineTextAssistScenario,
  readonly InlineTextAssistPreset[]
> = BUILT_IN_INLINE_TEXT_ASSIST_PRESETS;

function resolveInlineAssistAction(presetId: string): AIInlinePolishExtendedActionId {
  switch (presetId) {
    case "draft_warm":
    case "draft_announcement":
    case "draft_batch":
    case "draft_parent_letter":
    case "draft_leave":
    case "draft_lesson_plan":
    case "draft_grading_feedback":
      return "draft";
    case "warmer_tone":
      return "parent_tone";
    case "concise_points":
      return "concise";
    case "add_time_place":
      return "add_details";
    case "expand_layered":
    case "expand_correction":
      return "expand";
    default:
      return "polish";
  }
}

export function buildInlineTextAssistPrompt(params: {
  preset: InlineTextAssistPreset;
  currentValue: string;
  contextHint?: string;
}): string {
  const parts: string[] = [params.preset.instruction];
  const hint = params.contextHint?.trim();
  if (hint) {
    parts.push(`业务上下文：${hint}`);
  }
  const current = params.currentValue.trim();
  if (current) {
    parts.push(`当前草稿内容：\n---\n${current}\n---`);
  }
  return parts.join("\n\n");
}

type AssistRunRequest =
  | { kind: "preset"; preset: InlineTextAssistPreset }
  | { kind: "custom"; instruction: string };

type DiffViewMode = "inline" | "side";

interface UndoSnapshot {
  previousValue: string;
  appliedValue: string;
}

export interface InlineTextAssistTriggerProps {
  role: WorkspaceRole;
  scenario: InlineTextAssistScenario;
  value: string;
  onChange: (nextValue: string) => void;
  targetRef?: RefObject<HTMLTextAreaElement | null>;
  userId?: string | null;
  contextHint?: string;
  presets?: readonly InlineTextAssistPreset[];
  disabled?: boolean;
  examLocked?: boolean;
  testIdPrefix?: string;
  className?: string;
}

/**
 * 通用输入框原位「AI 起草 / 润色」触发器：
 * - 支持捕获目标 <Textarea> 选区快照（targetRef），存在非空选区时仅针对选区及少量上下文改写，采纳时仅替换该区间并恢复选区；无选区自动退化为整框模式；
 * - 弹层顶部提供自然语言自定义指令输入（支持 Enter 提交），走后端 /api/ai/inline-polish 受控 custom 动作，零客户端 system 注入；
 * - 流式生成过程在非破坏性差异对比审阅栏中缓冲展示（支持紧凑行内差异 / 并排对比切换），提供停止、采纳替换（带单步撤销）、重写与放弃；
 * - 审阅期间若原框内容被手动修改，自动检测过期状态防止错位替换；
 * - 自动遵守只读沙盒、按账号 userId 隔离密钥与考试防作弊锁禁用门禁。
 */
export function InlineTextAssistTrigger({
  role,
  scenario,
  value,
  onChange,
  targetRef,
  userId,
  contextHint,
  presets,
  disabled = false,
  examLocked = false,
  testIdPrefix = "inline-text-assist",
  className = "",
}: InlineTextAssistTriggerProps) {
  const isSandbox = useIsSandbox();
  const { context: assistantContext } = useGlobalAssistantState();
  const effectiveUserId = userId ?? assistantContext.userId ?? null;
  const { customTemplates, recordUse: recordPromptTemplateUse } = usePromptRegistry({
    role,
    isSandbox,
    isExamLocked: examLocked,
    enabled: !disabled,
  });
  const { builtInPresets: effectivePresets, customPresets } = useMemo(
    () =>
      selectInlineAssistPresets({
        role,
        scenario,
        customTemplates,
        overridePresets: presets,
      }),
    [customTemplates, presets, role, scenario],
  );

  const [menuOpen, setMenuOpen] = useState(false);
  const [customInput, setCustomInput] = useState("");
  const [activeSelectionPreview, setActiveSelectionPreview] = useState<TextSelectionSnapshot | null>(
    null,
  );
  const [streaming, setStreaming] = useState(false);
  const [reviewSnapshot, setReviewSnapshot] = useState<TextSelectionSnapshot | null>(null);
  const [draftText, setDraftText] = useState<string | null>(null);
  const [diffMode, setDiffMode] = useState<DiffViewMode>("inline");
  const [lastRequest, setLastRequest] = useState<AssistRunRequest | null>(null);
  const [undoSnapshot, setUndoSnapshot] = useState<UndoSnapshot | null>(null);

  const pendingSelectionRef = useRef<TextSelectionSnapshot | null>(null);
  const lastGeneratedValueRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const activeRunKeyRef = useRef<string | null>(null);
  const runSeqRef = useRef(0);
  const deltaBatcherRef = useRef<KeyedDeltaBatcher | null>(null);

  const getDeltaBatcher = useCallback(() => {
    if (!deltaBatcherRef.current) {
      deltaBatcherRef.current = createKeyedDeltaBatcher((deltasByKey) => {
        const activeKey = activeRunKeyRef.current;
        if (!activeKey) return;
        const chunk = deltasByKey[activeKey];
        if (!chunk) return;
        setDraftText((prev) => (prev ?? "") + chunk);
      });
    }
    return deltaBatcherRef.current;
  }, []);

  useEffect(() => {
    return () => {
      activeRunKeyRef.current = null;
      deltaBatcherRef.current?.cancel();
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  // 采纳后若用户继续手动修改原输入框偏离采纳快照，自动收起单步撤销条，防止误覆盖手改内容
  useEffect(() => {
    if (
      undoSnapshot &&
      lastGeneratedValueRef.current !== null &&
      value !== lastGeneratedValueRef.current
    ) {
      lastGeneratedValueRef.current = null;
      setUndoSnapshot(null);
    }
  }, [undoSnapshot, value]);

  const blockedReason = useMemo(() => {
    if (examLocked) return "考试防作弊锁定期间已禁用 AI 起草与润色";
    if (isSandbox) return "只读体验模式下已禁用 AI 起草与润色";
    if (disabled) return "当前输入不可编辑，暂不可调用 AI 辅助";
    return null;
  }, [disabled, examLocked, isSandbox]);

  const isReviewOpen = streaming || (reviewSnapshot !== null && draftText !== null);
  const isStale = reviewSnapshot !== null && value !== reviewSnapshot.originalFullValue;

  const diffSegments = useMemo(() => {
    if (streaming || !reviewSnapshot || draftText === null) return EMPTY_DIFF_SEGMENTS;
    return computeInlineTextDiff(reviewSnapshot.selectedText, draftText);
  }, [draftText, reviewSnapshot, streaming]);

  const diffStats = useMemo(() => summarizeDiffStats(diffSegments), [diffSegments]);

  const captureCurrentSelection = useCallback(() => {
    const snap = captureSelectionSnapshot(value, targetRef?.current ?? null);
    pendingSelectionRef.current = snap;
    setActiveSelectionPreview(snap);
    return snap;
  }, [targetRef, value]);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen) {
        if (!pendingSelectionRef.current || pendingSelectionRef.current.originalFullValue !== value) {
          captureCurrentSelection();
        }
      }
      setMenuOpen(nextOpen);
    },
    [captureCurrentSelection, value],
  );

  const runAssist = useCallback(
    async (request: AssistRunRequest, snapshotOverride?: TextSelectionSnapshot) => {
      if (blockedReason) {
        toast.info(blockedReason);
        return;
      }

      const snapshot =
        snapshotOverride ??
        (pendingSelectionRef.current && pendingSelectionRef.current.originalFullValue === value
          ? pendingSelectionRef.current
          : captureSelectionSnapshot(value, targetRef?.current ?? null));

      if (request.kind === "preset" && request.preset.requiresExistingText && !snapshot.selectedText.trim()) {
        toast.info("请先输入少量草稿内容，或选择「起草」指令 / 输入自定义指令直接生成");
        return;
      }

      if (request.kind === "custom") {
        const validation = validateCustomInstructionInput(request.instruction);
        if (!validation.valid) {
          toast.info(validation.error ?? "请输入有效的自定义指令");
          return;
        }
      }

      deltaBatcherRef.current?.cancel();
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      runSeqRef.current += 1;
      const runKey = `inline-assist-${runSeqRef.current}`;
      activeRunKeyRef.current = runKey;
      const batcher = getDeltaBatcher();

      setMenuOpen(false);
      lastGeneratedValueRef.current = null;
      setUndoSnapshot(null);
      setLastRequest(request);
      setReviewSnapshot(snapshot);
      setDraftText("");
      setStreaming(true);

      const action: AIInlinePolishExtendedActionId =
        request.kind === "custom" ? "custom" : resolveInlineAssistAction(request.preset.id);
      const labelForHint =
        request.kind === "custom" ? "自定义改写指令" : request.preset.label;
      const effectiveHint = buildSelectionContextHint(contextHint, labelForHint, snapshot);
      const effectiveText =
        request.kind === "custom"
          ? snapshot.selectedText.trim()
          : snapshot.selectedText.trim() ||
            contextHint?.trim() ||
            `${request.preset.label}（${request.preset.description}）`;
      const aiCfg = getActiveProviderRequestConfig(loadClientAISettings(effectiveUserId));
      let streamedText = "";

      try {
        const res = await streamAIInlinePolish(
          {
            action,
            scenario,
            text: effectiveText,
            ...(effectiveHint ? { contextHint: effectiveHint } : {}),
            ...(request.kind === "custom"
              ? { customInstruction: request.instruction.trim() }
              : {}),
            language: "zh",
            locale: "zh-CN",
            ...(aiCfg.provider ? { provider: aiCfg.provider } : {}),
            ...(aiCfg.model ? { model: aiCfg.model } : {}),
            ...(aiCfg.apiKey ? { apiKey: aiCfg.apiKey } : {}),
            ...(aiCfg.baseUrl ? { baseUrl: aiCfg.baseUrl } : {}),
          },
          {
            signal: controller.signal,
            onDelta: (delta) => {
              if (!delta || activeRunKeyRef.current !== runKey) return;
              streamedText += delta;
              batcher.push(runKey, delta);
            },
          },
        );
        batcher.cancel(runKey);
        if (activeRunKeyRef.current !== runKey) {
          return;
        }
        const finalText = (streamedText || res.reply || "").trim();
        if (finalText) {
          setDraftText(finalText);
        } else {
          setReviewSnapshot(null);
          setDraftText(null);
          toast.error("AI 未返回可用文本，已保留原文");
        }
      } catch (err) {
        batcher.cancel(runKey);
        if (activeRunKeyRef.current !== runKey) {
          return;
        }
        if (err instanceof Error && err.name === "AbortError") {
          if (streamedText.trim()) {
            setDraftText(streamedText.trim());
          } else {
            setReviewSnapshot(null);
            setDraftText(null);
          }
          return;
        }
        setReviewSnapshot(null);
        setDraftText(null);
        const presented = classifyAIError(err, { role, scenario, locale: "zh-CN" });
        if (presented.offerPersonalKey) {
          toast.error(presented.message, {
            action: {
              label: presented.actionLabel ?? "配置个人 AI Key",
              onClick: () => openAISettingsModal("personal"),
            },
          });
        } else if (presented.offerFamilyPack) {
          toast.error(presented.message, {
            action: {
              label: presented.actionLabel ?? "购买家庭 AI 加量包",
              onClick: () => requestOpenFamilyAIPackDialog(),
            },
          });
        } else {
          toast.error(presented.message);
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        if (activeRunKeyRef.current === runKey) {
          activeRunKeyRef.current = null;
          setStreaming(false);
        }
      }
    },
    [blockedReason, contextHint, effectiveUserId, getDeltaBatcher, role, scenario, targetRef, value],
  );

  const handleSubmitCustomInstruction = useCallback(() => {
    const validation = validateCustomInstructionInput(customInput);
    if (!validation.valid) {
      toast.info(validation.error ?? "请输入有效的自定义指令");
      return;
    }
    const instruction = validation.trimmed;
    setCustomInput("");
    void runAssist({ kind: "custom", instruction });
  }, [customInput, runAssist]);

  const handleStop = () => {
    deltaBatcherRef.current?.cancel();
    abortRef.current?.abort();
  };

  const handleAccept = () => {
    if (!reviewSnapshot || draftText === null || !draftText.trim()) return;
    if (isStale) {
      toast.info("原输入框内容已手动变更，请点击「重写」基于最新文本生成，或放弃本次草稿");
      return;
    }
    const applied = applySelectionReplacement(reviewSnapshot, draftText);
    lastGeneratedValueRef.current = applied.nextValue;
    setUndoSnapshot({
      previousValue: reviewSnapshot.originalFullValue,
      appliedValue: applied.nextValue,
    });
    onChange(applied.nextValue);
    setReviewSnapshot(null);
    setDraftText(null);
    pendingSelectionRef.current = null;

    const el = targetRef?.current;
    if (el && typeof el.setSelectionRange === "function") {
      requestAnimationFrame(() => {
        try {
          el.focus({ preventScroll: true });
          el.setSelectionRange(applied.nextSelectionStart, applied.nextSelectionEnd);
        } catch {
          // Ignore focus/selection restoration errors in non-interactive environments
        }
      });
    }
    toast.success(reviewSnapshot.isSelection ? "已采纳并替换选中区间" : "已采纳 AI 生成内容");
  };

  const handleRetry = () => {
    const targetReq: AssistRunRequest =
      lastRequest ?? { kind: "preset", preset: effectivePresets[0] };
    if (targetReq.kind === "preset" && !targetReq.preset) return;
    const nextSnapshot =
      reviewSnapshot && !isStale
        ? reviewSnapshot
        : captureSelectionSnapshot(value, targetRef?.current ?? null);
    void runAssist(targetReq, nextSnapshot);
  };

  const handleDiscard = () => {
    activeRunKeyRef.current = null;
    deltaBatcherRef.current?.cancel();
    abortRef.current?.abort();
    setReviewSnapshot(null);
    setDraftText(null);
    setStreaming(false);
    pendingSelectionRef.current = null;
    toast.info("已放弃草稿，原文保持不变");
  };

  const handleUndo = () => {
    if (!undoSnapshot) return;
    lastGeneratedValueRef.current = null;
    onChange(undoSnapshot.previousValue);
    setUndoSnapshot(null);
    toast.info("已撤销并恢复原文");
  };

  const customRuneCount = Array.from(customInput.trim()).length;
  const customOverLimit = customRuneCount > MAX_INLINE_CUSTOM_INSTRUCTION_LENGTH;

  return (
    <div
      className={`${isReviewOpen ? "flex w-full flex-col gap-2" : "inline-flex flex-wrap items-center gap-1.5"} ${className}`}
      data-testid={testIdPrefix}
      data-inline-text-assist={scenario}
    >
      <div className="inline-flex flex-wrap items-center gap-1.5">
        {blockedReason ? (
          <TooltipProvider delayDuration={150}>
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled
                    data-testid={`${testIdPrefix}-trigger`}
                    className="h-7 gap-1 px-2 text-xs text-ink-muted"
                  >
                    <Lock className="size-3.5" />
                    <span>AI 起草/润色</span>
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent side="top" className="text-xs">
                {blockedReason}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        ) : (
          <Popover open={menuOpen} onOpenChange={handleOpenChange}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={streaming}
                onPointerDown={captureCurrentSelection}
                data-testid={`${testIdPrefix}-trigger`}
                className="h-7 gap-1 px-2 text-xs"
              >
                {streaming ? (
                  <Loader2 className="size-3.5 animate-spin text-marker motion-reduce:animate-none" />
                ) : (
                  <Sparkles className="size-3.5 text-marker" />
                )}
                <span>{streaming ? "原位生成中..." : "AI 起草 / 润色"}</span>
                <ChevronDown className="size-3 text-ink-muted" />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              tilt={false}
              seed={`${testIdPrefix}-popover`}
              data-testid={`${testIdPrefix}-popover`}
              className="w-80 max-w-[calc(100vw-2rem)] space-y-2.5 p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-xs font-semibold text-ink">原位 AI 写作助手</span>
                <Badge
                  variant={activeSelectionPreview?.isSelection ? "default" : "secondary"}
                  data-testid={`${testIdPrefix}-scope-badge`}
                  className="text-xs"
                >
                  {activeSelectionPreview?.isSelection
                    ? `已选 ${Array.from(activeSelectionPreview.selectedText).length} 字 · 局部改写`
                    : "整框模式"}
                </Badge>
              </div>

              {/* 自然语言自定义指令输入区 */}
              <div className="space-y-1">
                <div className="flex items-center gap-1.5">
                  <Input
                    value={customInput}
                    onChange={(e) => setCustomInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        handleSubmitCustomInstruction();
                      }
                    }}
                    placeholder="输入自定义指令（如：改为可观测动词表述）..."
                    aria-label="自定义 AI 改写指令"
                    data-testid={`${testIdPrefix}-custom-input`}
                    className="h-8 flex-1 text-xs"
                  />
                  <Button
                    type="button"
                    size="sm"
                    disabled={!customInput.trim() || customOverLimit}
                    data-testid={`${testIdPrefix}-custom-submit`}
                    onClick={handleSubmitCustomInstruction}
                    className="h-8 shrink-0 gap-1 px-2 text-xs"
                  >
                    <CornerDownLeft className="size-3" />
                    <span>执行</span>
                  </Button>
                </div>
                <div className="flex items-center justify-between text-xs text-ink-muted">
                  <span>Enter 提交 · 先预览差异再采纳</span>
                  <span className={customOverLimit ? "text-red" : "tabular-nums"}>
                    {customRuneCount}/{MAX_INLINE_CUSTOM_INSTRUCTION_LENGTH}
                  </span>
                </div>
              </div>

              <Separator />

              {/* 教师自定义 /command 模板列表（统一提示词注册层实时同步） */}
              {customPresets.length > 0 ? (
                <>
                  <div className="space-y-1" data-testid={`${testIdPrefix}-custom-templates`}>
                    <div className="flex items-center justify-between px-1">
                      <span className="text-xs font-medium text-ink-muted">我的快捷模板</span>
                      <span className="text-xs text-ink-muted">同步自指令中心</span>
                    </div>
                    {customPresets.map((tpl) => (
                      <Button
                        key={tpl.id}
                        type="button"
                        variant="ghost"
                        data-testid={`${testIdPrefix}-custom-template-${tpl.templateId ?? tpl.id}`}
                        onClick={() => {
                          if (tpl.templateId) {
                            recordPromptTemplateUse(tpl.templateId);
                          }
                          void runAssist({ kind: "custom", instruction: tpl.instruction });
                        }}
                        className="h-auto w-full flex-col items-start justify-start gap-0.5 rounded-sm px-2 py-1.5 text-left font-sans whitespace-normal hover:bg-paper-shade/70"
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <span className="truncate text-xs font-medium text-ink">{tpl.label}</span>
                          {tpl.command ? (
                            <Badge variant="secondary" className="shrink-0 font-mono text-xs">
                              /{tpl.command}
                            </Badge>
                          ) : null}
                        </div>
                        <span className="line-clamp-1 text-xs font-normal text-ink-muted">
                          {tpl.description}
                        </span>
                      </Button>
                    ))}
                  </div>
                  <Separator />
                </>
              ) : null}

              {/* 场景快捷预设列表 */}
              <div className="space-y-1">
                {effectivePresets.map((preset) => (
                  <Button
                    key={preset.id}
                    type="button"
                    variant="ghost"
                    data-testid={`${testIdPrefix}-preset-${preset.id}`}
                    onClick={() => void runAssist({ kind: "preset", preset })}
                    className="h-auto w-full flex-col items-start justify-start gap-0.5 rounded-sm px-2 py-1.5 text-left font-sans whitespace-normal hover:bg-paper-shade/70"
                  >
                    <span className="text-xs font-medium text-ink">{preset.label}</span>
                    <span className="text-xs font-normal text-ink-muted">{preset.description}</span>
                  </Button>
                ))}
              </div>
            </PopoverContent>
          </Popover>
        )}

        {undoSnapshot && !isReviewOpen ? (
          <div
            className="inline-flex items-center gap-1 rounded-sm border border-line-soft bg-paper-shade/70 px-2 py-0.5 text-xs"
            data-testid={`${testIdPrefix}-undo-bar`}
          >
            <span className="text-ink-muted">已替换</span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-testid={`${testIdPrefix}-undo`}
              onClick={handleUndo}
              className="h-6 gap-1 px-1.5 text-xs text-ink-soft"
            >
              <Undo2 className="size-3" />
              <span>撤销</span>
            </Button>
          </div>
        ) : null}
      </div>

      {/* 非破坏性差异对比审阅栏 */}
      {isReviewOpen && reviewSnapshot ? (
        <div
          className="w-full space-y-2 rounded-sm border border-line bg-paper-shade/55 p-2.5 text-xs text-ink"
          data-testid={`${testIdPrefix}-review-panel`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {streaming ? (
                <Loader2 className="size-3.5 animate-spin text-marker motion-reduce:animate-none" />
              ) : (
                <FileDiff className="size-3.5 text-ink-you" />
              )}
              <span className="font-semibold text-ink">
                {streaming
                  ? "正在缓冲生成差异预览..."
                  : reviewSnapshot.isSelection
                    ? "局部选区差异对比"
                    : "整框差异对比"}
              </span>
              {!streaming && (diffStats.addedChars > 0 || diffStats.removedChars > 0) ? (
                <span className="inline-flex items-center gap-1 font-mono text-xs tabular-nums">
                  {diffStats.addedChars > 0 ? (
                    <span className="text-green">+{diffStats.addedChars}</span>
                  ) : null}
                  {diffStats.removedChars > 0 ? (
                    <span className="text-red">-{diffStats.removedChars}</span>
                  ) : null}
                </span>
              ) : null}
            </div>

            <div className="inline-flex items-center gap-1 rounded-sm border border-line-soft bg-paper/70 p-0.5">
              <Button
                type="button"
                size="sm"
                variant={diffMode === "inline" ? "secondary" : "ghost"}
                data-testid={`${testIdPrefix}-diff-mode-inline`}
                onClick={() => setDiffMode("inline")}
                className="h-6 gap-1 px-1.5 text-xs"
              >
                <FileDiff className="size-3" />
                <span>行内差异</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant={diffMode === "side" ? "secondary" : "ghost"}
                data-testid={`${testIdPrefix}-diff-mode-side`}
                onClick={() => setDiffMode("side")}
                className="h-6 gap-1 px-1.5 text-xs"
              >
                <Columns2 className="size-3" />
                <span>并排对比</span>
              </Button>
            </div>
          </div>

          {isStale ? (
            <div
              className="flex items-start gap-1.5 rounded-sm border border-red/40 bg-red/10 px-2 py-1.5 text-xs text-red"
              data-testid={`${testIdPrefix}-stale-warning`}
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>
                原输入框内容在审阅期间已手动修改，为防错位替换已禁用直接采纳。可点击「重写」基于最新内容重新生成，或放弃本次草稿。
              </span>
            </div>
          ) : null}

          <ScrollCueContainer
            direction="vertical"
            showScrollButtons={false}
            deferInitialSync
            className="rounded-sm border border-line-soft bg-paper/85"
            viewportClassName="max-h-56 p-2 leading-relaxed"
            data-testid={`${testIdPrefix}-diff-body`}
          >
            {!draftText && streaming ? (
              <p className="text-xs text-ink-muted">正在等待 AI 返回改写建议，原文未被修改...</p>
            ) : streaming ? (
              diffMode === "inline" ? (
                <div
                  className="whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-ink"
                  data-testid={`${testIdPrefix}-stream-preview`}
                >
                  {draftText}
                </div>
              ) : (
                <div
                  className="grid grid-cols-1 gap-2 sm:grid-cols-2"
                  data-testid={`${testIdPrefix}-stream-preview`}
                >
                  <div className="space-y-1 rounded-sm border border-line-soft/80 bg-paper-shade/35 p-2">
                    <p className="text-xs font-medium text-ink-muted">
                      {reviewSnapshot.isSelection ? "选中原文" : "原文本"}
                    </p>
                    <div className="whitespace-pre-wrap break-words text-xs leading-relaxed text-ink">
                      {reviewSnapshot.selectedText ? (
                        reviewSnapshot.selectedText
                      ) : (
                        <span className="text-ink-muted">（空白起草）</span>
                      )}
                    </div>
                  </div>
                  <div className="space-y-1 rounded-sm border border-line-soft/80 bg-paper p-2">
                    <p className="text-xs font-medium text-ink-you">AI 改写稿</p>
                    <div className="whitespace-pre-wrap break-words text-xs leading-relaxed text-ink">
                      {draftText}
                    </div>
                  </div>
                </div>
              )
            ) : diffMode === "inline" ? (
              <div className="whitespace-pre-wrap break-words font-sans text-xs leading-relaxed">
                {diffSegments.map((seg, idx) => {
                  if (seg.type === "delete") {
                    return (
                      <del
                        key={idx}
                        className="rounded-xs bg-red/12 px-0.5 text-red line-through decoration-red/70"
                      >
                        {seg.text}
                      </del>
                    );
                  }
                  if (seg.type === "insert") {
                    return (
                      <ins
                        key={idx}
                        className="rounded-xs bg-green/12 px-0.5 text-green no-underline"
                      >
                        {seg.text}
                      </ins>
                    );
                  }
                  return <span key={idx}>{seg.text}</span>;
                })}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="space-y-1 rounded-sm border border-line-soft/80 bg-paper-shade/35 p-2">
                  <p className="text-xs font-medium text-ink-muted">
                    {reviewSnapshot.isSelection ? "选中原文" : "原文本"}
                  </p>
                  <div className="whitespace-pre-wrap break-words text-xs leading-relaxed text-ink">
                    {reviewSnapshot.selectedText ? (
                      diffSegments.map((seg, idx) =>
                        seg.type === "insert" ? null : seg.type === "delete" ? (
                          <del
                            key={idx}
                            className="rounded-xs bg-red/12 px-0.5 text-red line-through decoration-red/70"
                          >
                            {seg.text}
                          </del>
                        ) : (
                          <span key={idx}>{seg.text}</span>
                        ),
                      )
                    ) : (
                      <span className="text-ink-muted">（空白起草）</span>
                    )}
                  </div>
                </div>
                <div className="space-y-1 rounded-sm border border-line-soft/80 bg-paper p-2">
                  <p className="text-xs font-medium text-ink-you">AI 改写稿</p>
                  <div className="whitespace-pre-wrap break-words text-xs leading-relaxed text-ink">
                    {diffSegments.map((seg, idx) =>
                      seg.type === "delete" ? null : seg.type === "insert" ? (
                        <ins
                          key={idx}
                          className="rounded-xs bg-green/12 px-0.5 text-green no-underline"
                        >
                          {seg.text}
                        </ins>
                      ) : (
                        <span key={idx}>{seg.text}</span>
                      ),
                    )}
                  </div>
                </div>
              </div>
            )}
          </ScrollCueContainer>

          <div
            className="flex flex-wrap items-center justify-between gap-1.5"
            data-testid={`${testIdPrefix}-review-bar`}
          >
            <span className="text-xs text-ink-muted">
              {streaming
                ? "流式缓冲中，确认采纳前不会改动原文"
                : reviewSnapshot.isSelection
                  ? "采纳后仅替换选中文本，其余内容不变"
                  : "采纳后可单步撤销恢复原文"}
            </span>
            <div className="flex flex-wrap items-center gap-1">
              {streaming ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  data-testid={`${testIdPrefix}-stop`}
                  onClick={handleStop}
                  className="h-7 gap-1 px-2 text-xs text-red"
                >
                  <Square className="size-3" />
                  <span>停止生成</span>
                </Button>
              ) : (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    data-testid={`${testIdPrefix}-discard`}
                    onClick={handleDiscard}
                    className="h-7 gap-1 px-2 text-xs text-ink-soft"
                  >
                    <X className="size-3" />
                    <span>放弃</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid={`${testIdPrefix}-retry`}
                    onClick={handleRetry}
                    className="h-7 gap-1 px-2 text-xs text-ink"
                  >
                    <RotateCcw className="size-3" />
                    <span>重写</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={isStale || !draftText?.trim()}
                    data-testid={`${testIdPrefix}-accept`}
                    onClick={handleAccept}
                    className="h-7 gap-1 px-2 text-xs"
                  >
                    <Check className="size-3" />
                    <span>{reviewSnapshot.isSelection ? "采纳替换选区" : "采纳替换"}</span>
                  </Button>
                </>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
