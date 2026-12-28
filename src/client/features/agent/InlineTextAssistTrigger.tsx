import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Loader2,
  Lock,
  RotateCcw,
  Sparkles,
  Square,
  Undo2,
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
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/sonner";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { classifyAIError } from "@/lib/ai-error-presenter";
import { useGlobalAssistantState } from "./GlobalAssistantContext";

export interface InlineTextAssistPreset {
  id: string;
  label: string;
  description: string;
  instruction: string;
  requiresExistingText?: boolean;
}

export type InlineTextAssistScenario =
  | "direct_message"
  | "announcement"
  | "batch_message"
  | "parent_message"
  | "leave_reason";

export const INLINE_TEXT_ASSIST_PRESETS: Record<
  InlineTextAssistScenario,
  readonly InlineTextAssistPreset[]
> = {
  direct_message: [
    {
      id: "draft_warm",
      label: "起草温暖家校沟通",
      description: "基于当前上下文直接生成一封简短得体的家校私信",
      instruction:
        "请起草一段发送给学生家长的温暖、真诚、条理清晰的家校沟通短消息，重点表达关怀与协同建议，直接输出纯文本正文，不要添加标题、引号或多余解释。",
    },
    {
      id: "warmer_tone",
      label: "语气更温和",
      description: "转为低焦虑、尊重鼓励的家校沟通口吻",
      instruction:
        "请将以下家校沟通内容改写为更温和、尊重、低焦虑且具鼓励性的语气，保留全部关键事实与配合事项，直接输出改写后的纯文本正文，不要添加额外说明。",
      requiresExistingText: true,
    },
    {
      id: "concise_points",
      label: "精简要点",
      description: "去除冗余表述，保留核心信息与行动项",
      instruction:
        "请将以下消息精简提炼为条理清晰、简明扼要的纯文本，保留关键信息与行动项，不要添加多余解释。",
      requiresExistingText: true,
    },
    {
      id: "add_time_place",
      label: "补充时间地点提醒",
      description: "补齐时间、地点与家长配合事项提示结构",
      instruction:
        "请在保留原意的基础上，为以下家校消息补充清晰的时间、地点及需要家长配合事项的提醒框架（未明确的细节用【待填】占位），直接输出纯文本正文，不要添加额外解释。",
    },
  ],
  announcement: [
    {
      id: "draft_announcement",
      label: "一键起草班级公告",
      description: "按背景、时间地点、配合事项结构直接起草公告正文",
      instruction:
        "请起草一份面向学生家长的班级通知公告正文，结构清晰（通知事由、时间与地点、需家长配合事项与温馨提醒，未确定信息可用【待补充】占位），语气亲切规范，直接输出纯文本正文，不要添加额外解释。",
    },
    {
      id: "add_time_place",
      label: "补充时间地点与事项",
      description: "补全时间、地点、物品准备与回执提醒",
      instruction:
        "请在以下班级公告基础上补充完整的时间、地点、需准备物品及回执确认提醒（未提供的具体字段用【待填】占位），条理清晰，直接输出改写后的纯文本正文。",
    },
    {
      id: "warmer_tone",
      label: "语气更温和亲切",
      description: "优化措辞为尊重、低焦虑、鼓励式家校口吻",
      instruction:
        "请将以下班级公告改写为更温和、亲切、尊重家长的沟通语气，保留所有时间地点与事项要求，直接输出纯文本正文，不要添加多余解释。",
      requiresExistingText: true,
    },
    {
      id: "concise_points",
      label: "精简要点",
      description: "提炼分条要点，方便家长快速阅读",
      instruction:
        "请将以下班级公告精简为清晰易读的要点结构，保留全部时间、地点和配合要求，直接输出纯文本正文，不要添加额外说明。",
      requiresExistingText: true,
    },
  ],
  batch_message: [
    {
      id: "draft_batch",
      label: "起草群发提醒",
      description: "生成通用且礼貌的班级家长群发通知",
      instruction:
        "请起草一段适合一对一群发给全班家长的简短提醒消息，开头使用「各位家长好，」，内容条理清晰、温和实用，直接输出纯文本正文，不要添加额外解释。",
    },
    {
      id: "add_time_place",
      label: "补充时间地点",
      description: "补全时间、地点与物品准备清单",
      instruction:
        "请完善以下群发通知，补充清晰的时间、地点与需要孩子或家长准备的事项（未具体给出的信息用【待填】占位），直接输出纯文本正文。",
    },
    {
      id: "warmer_tone",
      label: "语气更温和",
      description: "改为亲切低焦虑的沟通口吻",
      instruction:
        "请将以下群发通知改写为更温和、亲切且低焦虑的家校沟通语气，保留核心提醒事项，直接输出纯文本正文。",
      requiresExistingText: true,
    },
    {
      id: "concise_points",
      label: "精简要点",
      description: "压缩字数，突出核心提醒",
      instruction:
        "请将以下群发通知精简为简明扼要的纯文本，保留全部关键信息与时间节点，不要添加额外说明。",
      requiresExistingText: true,
    },
  ],
  parent_message: [
    {
      id: "draft_parent_letter",
      label: "起草礼貌沟通留言",
      description: "生成礼貌、清晰、合作式的家长致教师留言",
      instruction:
        "请以学生家长的口吻起草一段发送给任课或班主任老师的礼貌沟通留言，表达感谢并清晰说明希望交流的孩子学习或作息情况，直接输出纯文本正文，不要添加标题或多余说明。",
    },
    {
      id: "warmer_tone",
      label: "语气更委婉礼貌",
      description: "润色为尊重理解、合作共育的语气",
      instruction:
        "请将以下家长发给老师的留言改写为更委婉、礼貌、合作共育的语气，保留原意与核心诉求，直接输出纯文本正文，不要添加额外说明。",
      requiresExistingText: true,
    },
    {
      id: "concise_points",
      label: "精简要点",
      description: "条理清晰、直入主题，方便老师快速回复",
      instruction:
        "请将以下家长留言精简为条理清晰、简洁明了的纯文本，保留核心信息与期望配合事项，不要添加多余解释。",
      requiresExistingText: true,
    },
  ],
  leave_reason: [
    {
      id: "draft_leave",
      label: "起草礼貌请假说明",
      description: "结合日期与事由生成规范简短的请假说明",
      instruction:
        "请以学生家长口吻起草一段简短规范、礼貌得体的请假事由说明，表达对老师的理解与配合（如居家休息后及时补齐作业），直接输出纯文本正文，不要添加标题或多余解释。",
    },
    {
      id: "concise_points",
      label: "精简规范措辞",
      description: "润色为简洁明了的书面请假说明",
      instruction:
        "请将以下请假事由润色为简洁、礼貌、规范的纯文本说明，保留原意与关键时间/原因，不要添加额外说明。",
      requiresExistingText: true,
    },
  ],
};

function resolveInlineAssistAction(presetId: string): AIInlinePolishExtendedActionId {
  switch (presetId) {
    case "draft_warm":
    case "draft_announcement":
    case "draft_batch":
    case "draft_parent_letter":
    case "draft_leave":
      return "draft";
    case "warmer_tone":
      return "parent_tone";
    case "concise_points":
      return "concise";
    case "add_time_place":
      return "add_details";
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

export interface InlineTextAssistTriggerProps {
  role: WorkspaceRole;
  scenario: InlineTextAssistScenario;
  value: string;
  onChange: (nextValue: string) => void;
  userId?: string | null;
  contextHint?: string;
  presets?: readonly InlineTextAssistPreset[];
  disabled?: boolean;
  examLocked?: boolean;
  testIdPrefix?: string;
  className?: string;
}

/**
 * 通用输入框原位「AI 起草 / 润色」轻量触发器：
 * - 无多轮聊天气泡、无居中弹窗，流式生成的纯文本直接写入目标输入框；
 * - 提供紧凑操作条「采纳 / 重写 / 撤销」，撤销即恢复触发前原文；
 * - 用户在原位写入后若手动编辑偏离 AI 快照，自动收起撤销栏以防误覆写；
 * - 自动遵守只读沙盒、按账号 userId 隔离密钥与考试防作弊锁禁用门禁。
 */
export function InlineTextAssistTrigger({
  role,
  scenario,
  value,
  onChange,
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
  const effectivePresets = useMemo(
    () => (presets && presets.length > 0 ? presets : INLINE_TEXT_ASSIST_PRESETS[scenario]),
    [presets, scenario],
  );

  const [streaming, setStreaming] = useState(false);
  const [hasPendingReview, setHasPendingReview] = useState(false);
  const [lastPreset, setLastPreset] = useState<InlineTextAssistPreset | null>(null);
  const previousValueRef = useRef<string>("");
  const lastGeneratedValueRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  // 当用户在 AI 写入后手动编辑输入框内容导致偏离 AI 快照时，自动关闭撤销栏，避免误撤销覆写手改内容
  useEffect(() => {
    if (
      hasPendingReview &&
      !streaming &&
      lastGeneratedValueRef.current !== null &&
      value !== lastGeneratedValueRef.current
    ) {
      lastGeneratedValueRef.current = null;
      setHasPendingReview(false);
      setLastPreset(null);
    }
  }, [hasPendingReview, streaming, value]);

  const blockedReason = useMemo(() => {
    if (examLocked) return "考试防作弊锁定期间已禁用 AI 起草与润色";
    if (isSandbox) return "只读沙盒模式（SANDBOX_READ_ONLY）下已禁用 AI 起草与润色";
    if (disabled) return "当前输入不可编辑，暂不可调用 AI 辅助";
    return null;
  }, [disabled, examLocked, isSandbox]);

  const runAssist = useCallback(
    async (preset: InlineTextAssistPreset, baseTextOverride?: string) => {
      if (blockedReason) {
        toast.info(blockedReason);
        return;
      }
      const sourceText = baseTextOverride !== undefined ? baseTextOverride : value;
      if (preset.requiresExistingText && !sourceText.trim()) {
        toast.info("请先输入少量草稿内容，或选择「起草」指令直接生成");
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      if (baseTextOverride === undefined) {
        previousValueRef.current = value;
      }
      setLastPreset(preset);
      setStreaming(true);
      setHasPendingReview(false);
      lastGeneratedValueRef.current = null;

      const action = resolveInlineAssistAction(preset.id);
      const effectiveText =
        sourceText.trim() || contextHint?.trim() || `${preset.label}（${preset.description}）`;
      const effectiveHint = [contextHint?.trim(), preset.label].filter(Boolean).join(" · ");
      const aiCfg = getActiveProviderRequestConfig(loadClientAISettings(effectiveUserId));
      let streamedText = "";

      try {
        const res = await streamAIInlinePolish(
          {
            action,
            scenario,
            text: effectiveText,
            ...(effectiveHint ? { contextHint: effectiveHint } : {}),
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
              streamedText += delta;
              onChange(streamedText);
            },
          },
        );
        const finalText = (streamedText || res.reply || "").trim();
        if (finalText) {
          lastGeneratedValueRef.current = finalText;
          onChange(finalText);
          setHasPendingReview(true);
        } else {
          lastGeneratedValueRef.current = null;
          onChange(previousValueRef.current);
          toast.error("AI 未返回可用文本，已保留原文");
        }
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          if (streamedText.trim()) {
            lastGeneratedValueRef.current = streamedText;
            setHasPendingReview(true);
          } else {
            lastGeneratedValueRef.current = null;
            onChange(previousValueRef.current);
          }
          return;
        }
        lastGeneratedValueRef.current = null;
        onChange(previousValueRef.current);
        const presented = classifyAIError(err, { role, scenario, locale: "zh-CN" });
        if (presented.offerPersonalKey) {
          toast.error(presented.message, {
            action: {
              label: presented.actionLabel ?? "配置个人 AI Key",
              onClick: () => openAISettingsModal("personal"),
            },
          });
        } else {
          toast.error(presented.message);
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        setStreaming(false);
      }
    },
    [blockedReason, contextHint, effectiveUserId, onChange, role, scenario, value],
  );

  const handleStop = () => {
    abortRef.current?.abort();
  };

  const handleAccept = () => {
    lastGeneratedValueRef.current = null;
    setHasPendingReview(false);
    setLastPreset(null);
    toast.success("已采纳 AI 生成内容");
  };

  const handleRetry = () => {
    const targetPreset = lastPreset ?? effectivePresets[0];
    if (!targetPreset) return;
    void runAssist(targetPreset, previousValueRef.current);
  };

  const handleUndo = () => {
    abortRef.current?.abort();
    lastGeneratedValueRef.current = null;
    onChange(previousValueRef.current);
    setHasPendingReview(false);
    setLastPreset(null);
    toast.info("已撤销并恢复原文");
  };

  return (
    <div
      className={`inline-flex flex-wrap items-center gap-1.5 ${className}`}
      data-testid={testIdPrefix}
      data-inline-text-assist={scenario}
    >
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
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={streaming}
              data-testid={`${testIdPrefix}-trigger`}
              className="h-7 gap-1 px-2 text-xs"
            >
              {streaming ? (
                <Loader2 className="size-3.5 animate-spin text-marker" />
              ) : (
                <Sparkles className="size-3.5 text-marker" />
              )}
              <span>{streaming ? "原位生成中..." : "AI 起草 / 润色"}</span>
              <ChevronDown className="size-3 text-ink-muted" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64">
            <DropdownMenuLabel className="text-xs text-ink-muted">
              原位流式写入目标输入框（无聊天框）
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {effectivePresets.map((preset) => (
              <DropdownMenuItem
                key={preset.id}
                data-testid={`${testIdPrefix}-preset-${preset.id}`}
                onSelect={() => void runAssist(preset)}
                className="flex flex-col items-start gap-0.5 py-2"
              >
                <span className="text-xs font-medium text-ink">{preset.label}</span>
                <span className="text-xs text-ink-muted">{preset.description}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      {streaming ? (
        <div
          className="inline-flex items-center gap-1.5 rounded-sm border border-line-soft bg-paper-shade/70 px-2 py-0.5 text-xs text-ink-soft"
          data-testid={`${testIdPrefix}-streaming-bar`}
        >
          <span>正在直接写入...</span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={handleStop}
            className="h-6 gap-1 px-1.5 text-xs text-red"
          >
            <Square className="size-3" />
            <span>停止</span>
          </Button>
        </div>
      ) : null}

      {hasPendingReview && !streaming ? (
        <div
          className="inline-flex flex-wrap items-center gap-1 rounded-sm border border-line-soft bg-paper-shade/70 px-2 py-0.5 text-xs"
          data-testid={`${testIdPrefix}-review-bar`}
        >
          <span className="text-ink-muted">已原位写入</span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-testid={`${testIdPrefix}-accept`}
            onClick={handleAccept}
            className="h-6 gap-1 px-1.5 text-xs text-green"
          >
            <Check className="size-3" />
            <span>采纳</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-testid={`${testIdPrefix}-retry`}
            onClick={handleRetry}
            className="h-6 gap-1 px-1.5 text-xs text-ink"
          >
            <RotateCcw className="size-3" />
            <span>重写</span>
          </Button>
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
  );
}
