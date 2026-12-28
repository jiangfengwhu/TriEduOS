import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Command,
  CornerDownLeft,
  Loader2,
  Lock,
  Replace,
  RotateCcw,
  Sparkles,
  Square,
  Undo2,
  Wrench,
  X,
} from "lucide-react";
import {
  getActiveProviderRequestConfig,
  loadClientAISettings,
  openAISettingsModal,
  streamAIInlinePolish,
  type AIInlinePolishExtendedActionId,
} from "@/api";
import { useIsSandbox } from "@/core";
import {
  extractSubjectToolBlocks,
  filterSubjectToolSlashCommands,
  getSubjectTagLabel,
  removeSubjectToolBlockAt,
  replaceSubjectToolBlockAt,
  serializeSubjectToolBlock,
  SubjectToolContentRenderer,
  type SubjectToolBlockMatch,
  type SubjectToolPlugin,
} from "@/features/subject-tools";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { toast } from "@/components/ui/sonner";
import { Textarea } from "@/components/ui/textarea";
import {
  classifyLessonAIError,
  filterSlashAICommands,
  LESSON_SELECTION_AI_ACTIONS,
  type LessonAIContextInfo,
  type LessonSelectionAIActionId,
  type LessonSlashAICommandId,
} from "@/lib/lesson-plan-ai";

export interface LessonSelectionRange {
  start: number;
  end: number;
  text: string;
}

export interface SlashTriggerState {
  start: number;
  end: number;
  query: string;
}

export function detectSlashCommandTrigger(
  text: string,
  caretPos: number,
): SlashTriggerState | null {
  const beforeCaret = text.slice(0, caretPos);
  const match = /(?:^|\s)\/([^\s/]*)$/.exec(beforeCaret);
  if (!match) return null;
  const slashOffset = beforeCaret.lastIndexOf("/");
  if (slashOffset < 0) return null;
  return {
    start: slashOffset,
    end: caretPos,
    query: match[1] ?? "",
  };
}

export function applyLessonInlineDraft(params: {
  source: string;
  generated: string;
  mode: "replace" | "insert";
  selectionRange: LessonSelectionRange | null;
  slashRange: SlashTriggerState | null;
  caretPos: number;
}): string {
  const { source, generated, mode, selectionRange, slashRange, caretPos } = params;
  const cleaned = generated.trim();
  if (!cleaned) return source;

  if (slashRange) {
    const before = source.slice(0, slashRange.start);
    const after = source.slice(slashRange.end);
    const prefix = before && !before.endsWith("\n") ? "\n" : "";
    const suffix = after && !after.startsWith("\n") ? "\n" : "";
    return `${before}${prefix}${cleaned}${suffix}${after}`;
  }

  if (selectionRange && selectionRange.end > selectionRange.start) {
    if (mode === "replace") {
      return (
        source.slice(0, selectionRange.start) + cleaned + source.slice(selectionRange.end)
      );
    }
    const before = source.slice(0, selectionRange.end);
    const after = source.slice(selectionRange.end);
    const sep = before.endsWith("\n") ? "" : "\n";
    return `${before}${sep}${cleaned}${after}`;
  }

  if (mode === "replace") {
    return cleaned;
  }

  const clampedCaret = Math.max(0, Math.min(caretPos, source.length));
  const before = source.slice(0, clampedCaret);
  const after = source.slice(clampedCaret);
  const prefix = before && !before.endsWith("\n") ? "\n" : "";
  const suffix = after && !after.startsWith("\n") ? "\n" : "";
  return `${before}${prefix}${cleaned}${suffix}${after}`;
}

export interface LessonInlineEditorProps {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  tierLabel: string;
  context: LessonAIContextInfo;
  testIdPrefix?: string;
}

interface ActiveGenerationRequest {
  label: string;
  selectionActionId?: LessonSelectionAIActionId;
  slashCommandId?: LessonSlashAICommandId;
  customInstruction?: string;
  selectedText?: string;
  selectionRange: LessonSelectionRange | null;
  slashRange: SlashTriggerState | null;
  caretPos: number;
}

/**
 * 备课活页正文原位 AI 编辑器：
 * - 选中任意文本弹出紧凑划词浮条（润色 / 扩写 / 精简 / 例题与提问 / 分层目标 / 板书要点）；
 * - 键入 `/` 唤起斜杠指令菜单（完整教案大纲 / 导入环节 / 重难点突破 / 小结与板书 / 分层作业）；
 * - 原位流式预览并支持一键「替换 / 插入 / 撤销」，全程零多轮聊天气泡。
 */
export function LessonInlineEditor({
  value,
  onChange,
  placeholder,
  tierLabel,
  context,
  testIdPrefix = "lesson-inline-editor",
}: LessonInlineEditorProps) {
  const isSandbox = useIsSandbox();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [selectionRange, setSelectionRange] = useState<LessonSelectionRange | null>(null);
  const [slashState, setSlashState] = useState<SlashTriggerState | null>(null);
  const [slashHighlightIdx, setSlashHighlightIdx] = useState(0);
  const [caretPos, setCaretPos] = useState(value.length);

  const [streaming, setStreaming] = useState(false);
  const [previewText, setPreviewText] = useState("");
  const [activeRequest, setActiveRequest] = useState<ActiveGenerationRequest | null>(null);
  const [undoSnapshot, setUndoSnapshot] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const filteredSlashCommands = useMemo(
    () => (slashState ? filterSlashAICommands(slashState.query, "zh-CN") : []),
    [slashState],
  );

  const filteredToolCommands = useMemo(
    () => (slashState ? filterSubjectToolSlashCommands(slashState.query, context.subject, "teacher") : []),
    [context.subject, slashState],
  );

  const totalSlashItems = filteredToolCommands.length + filteredSlashCommands.length;

  const embeddedToolBlocks = useMemo(() => extractSubjectToolBlocks(value), [value]);

  useEffect(() => {
    setSlashHighlightIdx(0);
  }, [slashState?.query]);

  const syncSelectionState = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    setCaretPos(end);
    if (end > start) {
      const selected = el.value.slice(start, end);
      if (selected.trim()) {
        setSelectionRange({ start, end, text: selected });
        setSlashState(null);
        return;
      }
    }
    setSelectionRange(null);
  }, []);

  const runStreamGeneration = useCallback(
    async (req: ActiveGenerationRequest) => {
      if (isSandbox) {
        toast.info("只读沙盒模式下已禁用 AI 原位生成，请先登录正式账号");
        return;
      }
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setActiveRequest(req);
      setPreviewText("");
      setStreaming(true);
      setSlashState(null);

      const resolvedAction: AIInlinePolishExtendedActionId = req.slashCommandId
        ? req.slashCommandId
        : req.selectionActionId
          ? req.selectionActionId
          : "board_points";

      const contextHintParts = [
        context.subject ? `学科:${context.subject}` : "",
        context.topic ? `课题:${context.topic}` : "",
        context.gradeLevel ? `${context.gradeLevel}年级` : "",
        tierLabel ? `层次:${tierLabel}` : "",
        req.label ? `指令:${req.label}` : "",
      ].filter(Boolean);
      const contextHint = contextHintParts.join(" · ").slice(0, 190);
      const sourceText = (req.selectedText || value || context.topic || tierLabel || "教案内容").trim();

      const aiCfg = getActiveProviderRequestConfig(loadClientAISettings());
      let accumulated = "";

      try {
        const res = await streamAIInlinePolish(
          {
            action: resolvedAction,
            scenario: "lesson_plan",
            text: sourceText,
            ...(contextHint ? { contextHint } : {}),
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
              accumulated += delta;
              setPreviewText(accumulated);
            },
          },
        );
        const finalContent = (accumulated || res.reply || "").trim();
        if (finalContent) {
          setPreviewText(finalContent);
        } else {
          setActiveRequest(null);
          toast.error("AI 未返回有效内容，原教案未受影响");
        }
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          return;
        }
        setActiveRequest(null);
        setPreviewText("");
        const presented = classifyLessonAIError(err, "zh-CN");
        toast.error(presented.message);
        if (presented.offerPersonalKey) {
          openAISettingsModal("personal");
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        setStreaming(false);
      }
    },
    [context, isSandbox, tierLabel, value],
  );

  const handleSelectAction = (actionId: LessonSelectionAIActionId, label: string) => {
    const selectedText = selectionRange?.text || value;
    if (!selectedText.trim()) {
      toast.info("请先输入教案正文或划选需要改写的片段");
      return;
    }
    void runStreamGeneration({
      label,
      selectionActionId: actionId,
      selectedText,
      selectionRange,
      slashRange: null,
      caretPos,
    });
  };

  const handleBoardPointsAction = () => {
    const selectedText = selectionRange?.text || value;
    void runStreamGeneration({
      label: "生成板书要点",
      customInstruction: `请围绕当前「${tierLabel}」教案内容提炼清晰的课堂板书要点（主板书知识框架 + 副板书易错警示），直接输出精炼要点正文。`,
      selectedText: selectedText.trim() || undefined,
      selectionRange,
      slashRange: null,
      caretPos,
    });
  };

  const handleTriggerSlashCommand = (commandId: LessonSlashAICommandId, label: string) => {
    void runStreamGeneration({
      label: `/ ${label}`,
      slashCommandId: commandId,
      selectionRange: null,
      slashRange: slashState,
      caretPos,
    });
  };

  const handleInsertSubjectTool = (plugin: SubjectToolPlugin) => {
    setUndoSnapshot(value);
    const blockText = serializeSubjectToolBlock({
      toolId: plugin.id,
      title: plugin.name,
      state: plugin.createDefaultState() as Record<string, unknown>,
    });
    const next = applyLessonInlineDraft({
      source: value,
      generated: blockText,
      mode: "insert",
      selectionRange: null,
      slashRange: slashState,
      caretPos,
    });
    onChange(next);
    setSlashState(null);
    toast.success(`已插入「${plugin.name}」互动教具块，可在下方实时调参并自动保存状态`);
  };

  const handleUpdateEmbeddedToolBlock = useCallback(
    (match: SubjectToolBlockMatch, nextState: unknown) => {
      const next = replaceSubjectToolBlockAt(value, match, nextState);
      if (next !== value) {
        onChange(next);
      }
    },
    [onChange, value],
  );

  const handleRemoveEmbeddedToolBlock = useCallback(
    (match: SubjectToolBlockMatch) => {
      setUndoSnapshot(value);
      onChange(removeSubjectToolBlockAt(value, match));
      toast.info("已移除该互动教具块");
    },
    [onChange, value],
  );

  const handleOpenSlashMenuManual = () => {
    const el = textareaRef.current;
    const pos = el?.selectionEnd ?? value.length;
    setCaretPos(pos);
    setSlashState({ start: pos, end: pos, query: "" });
  };

  const handleApplyPreview = (mode: "replace" | "insert") => {
    if (!previewText.trim() || !activeRequest) return;
    setUndoSnapshot(value);
    const next = applyLessonInlineDraft({
      source: value,
      generated: previewText,
      mode,
      selectionRange: activeRequest.selectionRange,
      slashRange: activeRequest.slashRange,
      caretPos: activeRequest.caretPos,
    });
    onChange(next);
    setPreviewText("");
    setActiveRequest(null);
    setSelectionRange(null);
    toast.success(mode === "replace" ? "已原位替换至教案正文" : "已原位插入至教案正文");
  };

  const handleUndoApplied = () => {
    if (undoSnapshot === null) return;
    onChange(undoSnapshot);
    setUndoSnapshot(null);
    toast.info("已撤销上次 AI 落位内容");
  };

  return (
    <div className="space-y-2.5" data-testid={testIdPrefix}>
      {/* 顶部轻量原位指令条：支持一键打开 / 斜杠指令与撤销上次落位 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={streaming}
            data-testid={`${testIdPrefix}-slash-btn`}
            onClick={handleOpenSlashMenuManual}
            className="h-7 gap-1 px-2 text-xs"
          >
            {isSandbox ? <Lock className="size-3.5" /> : <Command className="size-3.5 text-marker" />}
            <span>/ 斜杠指令与教具</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={isSandbox || streaming}
            data-testid={`${testIdPrefix}-quick-polish`}
            onClick={() => handleSelectAction("polish", "AI 润色")}
            className="h-7 gap-1 px-2 text-xs"
          >
            <Sparkles className="size-3.5 text-marker" />
            <span>润色本层</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={isSandbox || streaming}
            data-testid={`${testIdPrefix}-quick-board`}
            onClick={handleBoardPointsAction}
            className="h-7 px-2 text-xs"
          >
            生成板书要点
          </Button>
          <span className="text-xs text-ink-muted">
            划选正文唤起浮条，或行首键入 <kbd className="rounded border border-line-soft px-1 text-xs">/</kbd> 插入模块
          </span>
        </div>

        {undoSnapshot !== null ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid={`${testIdPrefix}-undo-apply`}
            onClick={handleUndoApplied}
            className="h-7 gap-1 px-2 text-xs"
          >
            <Undo2 className="size-3.5" />
            <span>撤销上次 AI 落位</span>
          </Button>
        ) : null}
      </div>

      {/* 划词浮条：选中正文片段后原位显现 */}
      {selectionRange && !streaming ? (
        <Paper
          stock="slip"
          edge="cut"
          tilt={false}
          seed={`${testIdPrefix}-selection-bar`}
          data-testid={`${testIdPrefix}-selection-toolbar`}
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary" className="text-xs">
              已选 {selectionRange.text.length} 字
            </Badge>
            {LESSON_SELECTION_AI_ACTIONS.map((action) => (
              <Button
                key={action.id}
                type="button"
                size="sm"
                variant="ghost"
                disabled={isSandbox}
                data-testid={`${testIdPrefix}-sel-${action.id}`}
                onClick={() => handleSelectAction(action.id, action.labelZh)}
                className="h-7 px-2 text-xs"
              >
                {action.labelZh}
              </Button>
            ))}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={isSandbox}
              onClick={handleBoardPointsAction}
              className="h-7 px-2 text-xs"
            >
              板书要点
            </Button>
          </div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label="收起划词浮条"
            onClick={() => setSelectionRange(null)}
            className="h-6 w-6 p-0 text-ink-muted"
          >
            <X className="size-3.5" />
          </Button>
        </Paper>
      ) : null}

      {/* / 斜杠指令菜单 */}
      {slashState ? (
        <Paper
          stock="index-card"
          seed={`${testIdPrefix}-slash-menu`}
          data-testid={`${testIdPrefix}-slash-menu`}
          className="space-y-1.5 p-2.5"
        >
          <div className="flex items-center justify-between px-1">
            <span className="text-xs font-medium text-ink-muted">
              / 教案斜杠指令{slashState.query ? `：筛选「${slashState.query}」` : "（↑↓ 选择，Enter 生成）"}
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setSlashState(null)}
              className="h-6 px-1.5 text-xs text-ink-muted"
            >
              关闭
            </Button>
          </div>
          {totalSlashItems === 0 ? (
            <p className="px-2 py-1.5 text-xs text-ink-muted">未匹配到对应指令或教具，可继续输入关键字</p>
          ) : (
            <div className="space-y-2">
              {filteredToolCommands.length > 0 ? (
                <div className="space-y-1">
                  <div className="flex items-center gap-1 px-1 text-xs font-medium text-ink-you">
                    <Wrench className="size-3" />
                    <span>插入学科互动教具块（实时保存状态）</span>
                  </div>
                  <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                    {filteredToolCommands.map((plugin, idx) => (
                      <Button
                        key={`tool-${plugin.id}`}
                        type="button"
                        variant="ghost"
                        data-testid={`${testIdPrefix}-slash-tool-${plugin.id}`}
                        onClick={() => handleInsertSubjectTool(plugin)}
                        className={`h-auto w-full flex-col items-start justify-start gap-0.5 rounded-sm border px-2.5 py-2 text-left font-normal whitespace-normal ${
                          idx === slashHighlightIdx
                            ? "border-ink-you bg-paper-shade/80 hover:bg-paper-shade/80"
                            : "border-line-soft bg-paper/70 hover:bg-paper-shade/50"
                        }`}
                      >
                        <span className="flex flex-wrap items-center gap-1.5 text-xs font-bold text-ink">
                          <span>/{plugin.name}</span>
                          {plugin.subjects.map((tag) => (
                            <Badge key={tag} variant="outline" className="text-xs font-normal">
                              {getSubjectTagLabel(tag)}
                            </Badge>
                          ))}
                        </span>
                        <span className="text-xs text-ink-muted">{plugin.description}</span>
                      </Button>
                    ))}
                  </div>
                </div>
              ) : null}

              {filteredSlashCommands.length > 0 ? (
                <div className="space-y-1">
                  <div className="flex items-center gap-1 px-1 text-xs font-medium text-ink-muted">
                    <Sparkles className="size-3 text-marker" />
                    <span>AI 教案原位生成</span>
                  </div>
                  <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                    {filteredSlashCommands.map((cmd, idx) => {
                      const flatIdx = filteredToolCommands.length + idx;
                      return (
                        <Button
                          key={cmd.id}
                          type="button"
                          variant="ghost"
                          data-testid={`${testIdPrefix}-slash-${cmd.id}`}
                          onClick={() => handleTriggerSlashCommand(cmd.id, cmd.labelZh)}
                          className={`h-auto w-full flex-col items-start justify-start gap-0.5 rounded-sm border px-2.5 py-2 text-left font-normal whitespace-normal ${
                            flatIdx === slashHighlightIdx
                              ? "border-ink-you bg-paper-shade/80 hover:bg-paper-shade/80"
                              : "border-line-soft bg-paper/70 hover:bg-paper-shade/50"
                          }`}
                        >
                          <span className="text-xs font-bold text-ink">/{cmd.labelZh}</span>
                          <span className="text-xs text-ink-muted">{cmd.descriptionZh}</span>
                        </Button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </Paper>
      ) : null}

      {/* 教案正文编辑区 */}
      <Textarea
        ref={textareaRef}
        rows={10}
        value={value}
        onChange={(e) => {
          const nextVal = e.target.value;
          const pos = e.target.selectionStart ?? nextVal.length;
          onChange(nextVal);
          setCaretPos(pos);
          const detected = detectSlashCommandTrigger(nextVal, pos);
          setSlashState(detected);
        }}
        onSelect={syncSelectionState}
        onMouseUp={syncSelectionState}
        onKeyUp={syncSelectionState}
        onKeyDown={(e) => {
          if (!slashState || totalSlashItems === 0) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setSlashHighlightIdx((i) => (i + 1) % totalSlashItems);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setSlashHighlightIdx(
              (i) => (i - 1 + totalSlashItems) % totalSlashItems,
            );
          } else if (e.key === "Enter") {
            e.preventDefault();
            if (slashHighlightIdx < filteredToolCommands.length) {
              const chosenTool = filteredToolCommands[slashHighlightIdx];
              if (chosenTool) handleInsertSubjectTool(chosenTool);
            } else {
              const chosen = filteredSlashCommands[slashHighlightIdx - filteredToolCommands.length];
              if (chosen) handleTriggerSlashCommand(chosen.id, chosen.labelZh);
            }
          } else if (e.key === "Escape") {
            e.preventDefault();
            setSlashState(null);
          }
        }}
        className="font-hand text-sm leading-7"
        placeholder={placeholder}
      />

      {/* 原位流式生成预览与一键「插入 / 替换 / 撤销」操作条 */}
      {activeRequest || previewText ? (
        <Paper
          stock="paper"
          rules="ruled"
          seed={`${testIdPrefix}-preview-card`}
          data-testid={`${testIdPrefix}-preview`}
          className="space-y-3 border-ink-you/60 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {streaming ? (
                <Loader2 className="size-4 animate-spin text-marker" />
              ) : (
                <Sparkles className="size-4 text-marker" />
              )}
              <span className="font-hand text-sm font-bold text-ink">
                原位预览 · {activeRequest?.label ?? "AI 生成"}
              </span>
              {activeRequest?.selectionRange ? (
                <Badge variant="outline" className="text-xs">
                  作用于选中片段
                </Badge>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {streaming ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => abortRef.current?.abort()}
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
                    data-testid={`${testIdPrefix}-apply-insert`}
                    onClick={() => handleApplyPreview("insert")}
                    className="h-7 gap-1 px-2.5 text-xs"
                  >
                    <CornerDownLeft className="size-3.5" />
                    <span>插入</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid={`${testIdPrefix}-apply-replace`}
                    onClick={() => handleApplyPreview("replace")}
                    className="h-7 gap-1 px-2.5 text-xs"
                  >
                    <Replace className="size-3.5" />
                    <span>{activeRequest?.selectionRange ? "替换选区" : "替换"}</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    data-testid={`${testIdPrefix}-retry`}
                    onClick={() => {
                      if (activeRequest) void runStreamGeneration(activeRequest);
                    }}
                    className="h-7 gap-1 px-2 text-xs"
                  >
                    <RotateCcw className="size-3.5" />
                    <span>重写</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    data-testid={`${testIdPrefix}-discard`}
                    onClick={() => {
                      setPreviewText("");
                      setActiveRequest(null);
                    }}
                    className="h-7 gap-1 px-2 text-xs text-ink-muted"
                  >
                    <X className="size-3.5" />
                    <span>放弃</span>
                  </Button>
                </>
              )}
            </div>
          </div>

          <ScrollCueContainer
            direction="vertical"
            className="rounded-sm border border-line-soft bg-paper-shade/40"
            viewportClassName="max-h-64 p-3 text-sm leading-relaxed whitespace-pre-wrap text-ink"
          >
            {previewText || "正在结合当前课题与学情原位生成教案草稿..."}
          </ScrollCueContainer>
        </Paper>
      ) : null}

      {/* 已嵌入教案的学科互动教具实时预览与状态回写区 */}
      {embeddedToolBlocks.length > 0 ? (
        <div
          className="space-y-2.5 pt-1"
          data-testid={`${testIdPrefix}-embedded-tools`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-bold text-ink">
              <Wrench className="size-3.5 text-ink-you" />
              <span>已嵌入本层教案的互动教具（{embeddedToolBlocks.length} 个 · 操作后自动同步至活页状态）</span>
            </span>
          </div>
          <SubjectToolContentRenderer
            content={value}
            subject={context.subject}
            mode="embedded"
            toolsOnly
            onBlockStateChange={handleUpdateEmbeddedToolBlock}
            onRemoveBlock={handleRemoveEmbeddedToolBlock}
          />
        </div>
      ) : null}
    </div>
  );
}
