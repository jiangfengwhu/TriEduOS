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
  | "leave_reason"
  | "lesson_plan"
  | "grading_feedback";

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
  lesson_plan: [
    {
      id: "draft_lesson_plan",
      label: "起草教学目标 / 备课要点",
      description: "结合课题与学情上下文直接生成条理清晰的目标或补救要点",
      instruction:
        "请结合当前课题与学情背景，起草清晰、可观测、适合 K12 课堂实施的教学目标或备课补救要点，每行一条，直接输出纯文本正文。",
    },
    {
      id: "polish_observable",
      label: "润色为可观测表述",
      description: "使用清晰行为动词优化表达，提升可评估性与专业度",
      instruction:
        "请将以下备课内容润色为清晰、专业、可观测评估的教学表述，保留原有知识核心，直接输出纯文本正文。",
      requiresExistingText: true,
    },
    {
      id: "expand_layered",
      label: "补充重难点与分层要求",
      description: "适度扩写易错点、支架策略或基础/进阶分层达成要求",
      instruction:
        "请在保留原意的基础上适度扩写，补充课堂重难点拆解、常见易错点或分层学习达成要求，直接输出纯文本正文。",
      requiresExistingText: true,
    },
    {
      id: "concise_points",
      label: "精简条理要点",
      description: "去除冗余表述，提炼紧凑易读的备课条目",
      instruction:
        "请将以下备课内容精简为条理清晰、简明扼要的纯文本要点，保留所有核心知识点与教学要求。",
      requiresExistingText: true,
    },
  ],
  grading_feedback: [
    {
      id: "draft_grading_feedback",
      label: "起草鼓励式红笔评语",
      description: "结合得分与学生作答亮点，直接起草温暖具体的批改评语",
      instruction:
        "请结合当前作业与得分情况，起草一段先肯定学生亮点、再给出具体可执行订正建议的温暖红笔评语，字数精炼，直接输出纯文本正文。",
    },
    {
      id: "warmer_tone",
      label: "先扬后抑（温和鼓励）",
      description: "转为尊重鼓励、低焦虑的语气，先肯定再温和指正",
      instruction:
        "请将以下批改评语改写为先肯定亮点、再温和指出问题的鼓励式红笔评语，避免生硬批评，直接输出纯文本正文。",
      requiresExistingText: true,
    },
    {
      id: "expand_correction",
      label: "补充具体订正步骤",
      description: "在原有评语基础上细化可落地的改错与自查建议",
      instruction:
        "请在保留原评语核心判断的基础上，补充 1-2 条具体、可操作的订正步骤或复查建议，篇幅适中，直接输出纯文本正文。",
      requiresExistingText: true,
    },
    {
      id: "concise_points",
      label: "精炼评语措辞",
      description: "压缩冗余句子，保留核心肯定与扣分改进点",
      instruction:
        "请将以下批改评语精简为简明扼要、重点突出的红笔评语，保留关键亮点与改进建议，直接输出纯文本正文。",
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
  const effectivePresets = useMemo(
    () => (presets && presets.length > 0 ? presets : INLINE_TEXT_ASSIST_PRESETS[scenario]),
    [presets, scenario],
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
