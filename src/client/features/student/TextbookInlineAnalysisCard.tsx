import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  BookMarked,
  CheckCircle2,
  Lightbulb,
  Loader2,
  Lock,
  Sparkles,
  Square,
  StickyNote,
  Target,
  X,
} from "lucide-react";
import type { AnnotationColor } from "@shared/types";
import {
  createStudentMistake,
  getActiveProviderRequestConfig,
  loadClientAISettings,
  streamAIStructuredDraft,
} from "@/api";
import {
  openGlobalAssistant,
  useGlobalAssistantExamLocked,
  useGlobalAssistantState,
} from "@/features/agent/GlobalAssistantContext";
import { ReadAloudButton } from "@/features/shared/ReadAloudButton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { RichMarkdownMath } from "@/components/ui/rich-markdown-math";
import { Separator } from "@/components/ui/separator";
import { Reveal } from "@/components/ui/reveal";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";
import { classifyAIError } from "@/lib/ai-error-presenter";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";

export type TextbookAnalysisMode = "concept" | "exam";

export interface TextbookStructuredAnalysis {
  mode: TextbookAnalysisMode;
  title: string;
  coreDefinition: string;
  pitfalls: string[];
  examTags: string[];
  exampleHint: string;
}

/**
 * 将 AI 输出的 JSON 或分段 Markdown 健壮解析为结构化知识卡片数据，
 * 确保即使模型未严格输出纯 JSON 也能清晰呈现核心定义、易错点与考点标签。
 */
export function parseTextbookAnalysisPayload(
  raw: string,
  mode: TextbookAnalysisMode,
  fallbackTitle: string,
): TextbookStructuredAnalysis {
  const trimmed = raw.trim();
  const jsonFenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = (jsonFenceMatch ? jsonFenceMatch[1] : trimmed).trim();

  const tryParseJson = (text: string): Record<string, unknown> | null => {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      const start = text.indexOf("{");
      const end = text.lastIndexOf("}");
      if (start >= 0 && end > start) {
        try {
          const sliceParsed: unknown = JSON.parse(text.slice(start, end + 1));
          if (sliceParsed && typeof sliceParsed === "object" && !Array.isArray(sliceParsed)) {
            return sliceParsed as Record<string, unknown>;
          }
        } catch {
          return null;
        }
      }
    }
    return null;
  };

  const toStringList = (val: unknown): string[] => {
    if (Array.isArray(val)) {
      return val.map((item) => String(item ?? "").trim()).filter(Boolean);
    }
    if (typeof val === "string" && val.trim()) {
      return val
        .split(/[\n；;、,，]/)
        .map((s) => s.replace(/^[-•*\d.)\s]+/, "").trim())
        .filter(Boolean);
    }
    return [];
  };

  const jsonObj = tryParseJson(candidate);
  if (jsonObj) {
    const title =
      typeof jsonObj.title === "string" && jsonObj.title.trim()
        ? jsonObj.title.trim()
        : fallbackTitle;
    const coreDefinition =
      typeof jsonObj.coreDefinition === "string" && jsonObj.coreDefinition.trim()
        ? jsonObj.coreDefinition.trim()
        : typeof jsonObj.summary === "string" && jsonObj.summary.trim()
          ? jsonObj.summary.trim()
          : trimmed.slice(0, 220);
    const pitfalls = toStringList(jsonObj.pitfalls ?? jsonObj.commonMistakes).slice(0, 4);
    const examTags = toStringList(jsonObj.examTags ?? jsonObj.keyTags).slice(0, 5);
    const exampleHint =
      typeof jsonObj.exampleHint === "string" && jsonObj.exampleHint.trim()
        ? jsonObj.exampleHint.trim()
        : typeof jsonObj.example === "string"
          ? jsonObj.example.trim()
          : "";
    return {
      mode,
      title,
      coreDefinition,
      pitfalls: pitfalls.length > 0 ? pitfalls : ["注意区分公式适用条件与边界符号变化"],
      examTags: examTags.length > 0 ? examTags : [mode === "exam" ? "高频考点" : "核心概念"],
      exampleHint,
    };
  }

  // 回退：从纯文本中分段抽取
  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const pitfalls = lines
    .filter((l) => /易错|陷阱|注意|误区|避免/.test(l))
    .map((l) => l.replace(/^[-•*\d.)\s]+/, "").trim())
    .slice(0, 3);
  const examTags = lines
    .filter((l) => /考点|题型|标签|重点/.test(l))
    .flatMap((l) =>
      l
        .replace(/^.*[:：]/, "")
        .split(/[、,，/｜|]/)
        .map((s) => s.trim()),
    )
    .filter((s) => s.length > 1 && s.length <= 16)
    .slice(0, 4);

  return {
    mode,
    title: fallbackTitle,
    coreDefinition: lines.slice(0, 3).join("\n") || trimmed,
    pitfalls: pitfalls.length > 0 ? pitfalls : ["结合本页定义核对隐含条件与单位/符号"],
    examTags: examTags.length > 0 ? examTags : [mode === "exam" ? "常考题型" : "概念理解"],
    exampleHint: lines.find((l) => /例题|变式|思路|示例/.test(l)) ?? "",
  };
}

export interface TextbookInlineExternalAction {
  type: "concept" | "exam" | "collect-mistake";
  nonce: number;
  excerpt?: string;
}

export interface TextbookInlineAnalysisCardProps {
  textbookId: string;
  textbookTitle: string;
  subject: string;
  chapterId?: string | null;
  chapterTitle?: string;
  currentPage: number;
  selectedExcerpt: string;
  pageContent: string;
  userId?: string | null;
  onClearExcerpt?: () => void;
  externalAction?: TextbookInlineExternalAction | null;
  onSaveAnalysisAsNote?: (params: {
    highlightText: string;
    noteContent: string;
    color: AnnotationColor;
  }) => Promise<boolean>;
}

/**
 * 教材 PDF 划词 / 选页原位解析浮卡（无多轮聊天气泡）：
 * - 提供「概念拆解」「考点提炼」「一键收错题」三大结构化快捷动作；
 * - 流式解析期间仅展示结构化骨架屏、分阶段中文状态文案与「停止」按钮，绝不向学生暴露原始 JSON；
 * - 解析结果以结构化知识卡片（核心定义、易错点、例题/考点标签）原位展示；
 * - 若需深度追问，仅提供一个轻量「转至全局助手继续追问」按钮唤起 openGlobalAssistant。
 */
export function TextbookInlineAnalysisCard({
  textbookId,
  textbookTitle,
  subject,
  chapterId,
  chapterTitle,
  currentPage,
  selectedExcerpt,
  pageContent,
  userId,
  onClearExcerpt,
  externalAction,
  onSaveAnalysisAsNote,
}: TextbookInlineAnalysisCardProps) {
  const { isSandbox, guardWrite } = useRoleSandboxWriteGuard("学生");
  const { context: assistantContext } = useGlobalAssistantState();
  const isExamLocked = useGlobalAssistantExamLocked();
  const effectiveUserId = userId ?? assistantContext.userId ?? null;
  const [analyzingMode, setAnalyzingMode] = useState<TextbookAnalysisMode | null>(null);
  const [streamCharCount, setStreamCharCount] = useState(0);
  const [analysis, setAnalysis] = useState<TextbookStructuredAnalysis | null>(null);
  const [savingMistake, setSavingMistake] = useState(false);
  const [mistakeSaved, setMistakeSaved] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [noteSaved, setNoteSaved] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const analysisCacheRef = useRef<Record<string, TextbookStructuredAnalysis>>({});
  const prevTextbookIdRef = useRef<string>(textbookId);
  const lastHandledActionNonceRef = useRef<number>(0);

  useEffect(() => {
    const cache = analysisCacheRef.current;
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
      for (const k of Object.keys(cache)) {
        delete cache[k];
      }
    };
  }, []);

  // 按 textbookId:pageNumber 维护会话级内存缓存：切换教材时清空，翻页返回时自动恢复
  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    if (prevTextbookIdRef.current !== textbookId) {
      analysisCacheRef.current = {};
      prevTextbookIdRef.current = textbookId;
    }
    const cacheKey = `${textbookId}:${currentPage}`;
    setAnalyzingMode(null);
    setStreamCharCount(0);
    setAnalysis(analysisCacheRef.current[cacheKey] ?? null);
    setMistakeSaved(false);
    setNoteSaved(false);
  }, [textbookId, currentPage]);

  const handleStopAnalysis = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setAnalyzingMode(null);
    setStreamCharCount(0);
  }, []);

  // 进入测验锁定态时立即中止在途流式解析
  useEffect(() => {
    if (isExamLocked) {
      handleStopAnalysis();
    }
  }, [isExamLocked, handleStopAnalysis]);

  const targetSnippet = selectedExcerpt.trim() || pageContent.trim();
  const scopeLabel = selectedExcerpt.trim()
    ? `划词片段（第 ${currentPage} 页）`
    : `第 ${currentPage} 页正文`;

  const runAnalysis = useCallback(
    async (mode: TextbookAnalysisMode, overrideExcerpt?: string) => {
      if (isExamLocked) {
        toast.info("当前处于限时测验锁定状态，已暂禁教材 AI 原位精讲");
        return;
      }
      if (isSandbox) {
        toast.info("只读沙盒模式下已禁用 AI 原位解析，请先登录学生账号");
        return;
      }
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const effectiveSnippet = overrideExcerpt?.trim() || targetSnippet;
      const cacheKey = `${textbookId}:${currentPage}`;

      setAnalyzingMode(mode);
      setStreamCharCount(0);
      setAnalysis(null);
      setNoteSaved(false);

      const structuredInput = [
        `教材：《${textbookTitle}》（${subject}）`,
        chapterTitle ? `章节：${chapterTitle}` : "",
        `页码：第 ${currentPage} 页`,
        `待解析内容：\n${effectiveSnippet.slice(0, 1200)}`,
      ]
        .filter(Boolean)
        .join("\n");
      const contextHint = [
        `教材:《${textbookTitle}》`,
        subject ? `学科:${subject}` : "",
        chapterTitle ? `章节:${chapterTitle}` : "",
        `第${currentPage}页`,
      ]
        .filter(Boolean)
        .join(" · ")
        .slice(0, 190);

      const aiCfg = getActiveProviderRequestConfig(loadClientAISettings(effectiveUserId));
      let accumulated = "";

      try {
        const res = await streamAIStructuredDraft(
          {
            scenario: "student_textbook_analysis",
            mode,
            input: structuredInput,
            contextHint,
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
              setStreamCharCount(accumulated.length);
            },
          },
        );

        const finalRaw = (accumulated || res.reply || "").trim();
        if (!finalRaw) {
          toast.error("未能生成解析结果，请稍后重试");
          return;
        }
        const parsed = parseTextbookAnalysisPayload(
          finalRaw,
          mode,
          chapterTitle || `${textbookTitle} 第 ${currentPage} 页`,
        );
        analysisCacheRef.current[cacheKey] = parsed;
        setAnalysis(parsed);
      } catch (err) {
        if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
          return;
        }
        const presented = classifyAIError(err, {
          role: "student",
          scenario: "textbook_analysis",
          locale: "zh-CN",
        });
        toast.error(presented.message);
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        setAnalyzingMode(null);
        setStreamCharCount(0);
      }
    },
    [
      chapterTitle,
      currentPage,
      effectiveUserId,
      isExamLocked,
      isSandbox,
      subject,
      targetSnippet,
      textbookId,
      textbookTitle,
    ],
  );

  const handleSaveToMistakes = useCallback(
    async (overrideExcerpt?: string) => {
      if (!guardWrite("一键收录教材错题")) return;
      setSavingMistake(true);
      try {
        const excerptText = (overrideExcerpt ?? selectedExcerpt).trim();
        const questionText =
          excerptText ||
          analysis?.exampleHint ||
          analysis?.coreDefinition ||
          `《${textbookTitle}》第 ${currentPage} 页重点摘录：${pageContent.slice(0, 180)}`;
        const errorReason =
          analysis?.pitfalls?.[0] || "教材划词/选页重点易错概念，待结合例题巩固";
        const notesParts = [
          `来源：《${textbookTitle}》第 ${currentPage} 页${chapterTitle ? ` · ${chapterTitle}` : ""}`,
          analysis?.coreDefinition ? `核心定义：${analysis.coreDefinition}` : "",
          analysis?.examTags?.length ? `考点标签：${analysis.examTags.join(" / ")}` : "",
        ].filter(Boolean);

        await createStudentMistake({
          textbookId,
          chapterId: chapterId ?? null,
          sourcePage: currentPage,
          subject: subject || "综合",
          knowledgePoint: chapterTitle || analysis?.title || textbookTitle,
          questionText,
          errorReason,
          difficulty: "medium",
          masteryStatus: "unmastered",
          notes: notesParts.join("\n"),
        });
        setMistakeSaved(true);
        toast.success("已一键收录至错题本，可前往「错题与学情」巩固复习");
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "收录错题失败");
      } finally {
        setSavingMistake(false);
      }
    },
    [
      analysis,
      chapterId,
      chapterTitle,
      currentPage,
      guardWrite,
      pageContent,
      selectedExcerpt,
      subject,
      textbookId,
      textbookTitle,
    ],
  );

  // 响应正文选区浮标直接触发的概念拆解 / 考点提炼 / 一键收错题动作
  useEffect(() => {
    if (!externalAction || externalAction.nonce <= 0) return;
    if (externalAction.nonce === lastHandledActionNonceRef.current) return;
    lastHandledActionNonceRef.current = externalAction.nonce;
    if (externalAction.type === "concept" || externalAction.type === "exam") {
      void runAnalysis(externalAction.type, externalAction.excerpt);
    } else if (externalAction.type === "collect-mistake") {
      void handleSaveToMistakes(externalAction.excerpt);
    }
  }, [externalAction, handleSaveToMistakes, runAnalysis]);

  const handleSaveAnalysisAsNote = async () => {
    if (!analysis || !onSaveAnalysisAsNote || savingNote) return;
    if (!guardWrite("将 AI 解析贴为本页便签")) return;
    setSavingNote(true);
    try {
      const modeLabel = analysis.mode === "concept" ? "概念拆解" : "考点提炼";
      const noteParts = [
        `【${modeLabel}】${analysis.title}`,
        `核心定义：${analysis.coreDefinition}`,
        analysis.pitfalls.length > 0 ? `易错点：${analysis.pitfalls.join("；")}` : "",
      ].filter(Boolean);
      const ok = await onSaveAnalysisAsNote({
        highlightText: selectedExcerpt.trim() || analysis.title || `第 ${currentPage} 页重点`,
        noteContent: noteParts.join("\n"),
        color: "yellow",
      });
      if (ok) {
        setNoteSaved(true);
      }
    } finally {
      setSavingNote(false);
    }
  };

  const handleHandoffToGlobalAssistant = () => {
    if (isExamLocked) {
      toast.info("当前处于限时测验锁定状态，已暂禁唤起全局 AI 助手");
      return;
    }
    const prompt = selectedExcerpt.trim()
      ? `我在阅读《${textbookTitle}》第 ${currentPage} 页时划选了以下内容，想继续深入追问：\n「${selectedExcerpt.trim().slice(0, 260)}」`
      : `我在阅读《${textbookTitle}》第 ${currentPage} 页（${chapterTitle || "本节"}），想结合当前页核心概念继续追问。`;
    openGlobalAssistant({
      mode: "socratic",
      tutorContext: {
        subject: subject || undefined,
        knowledgePoint: chapterTitle || analysis?.title || textbookTitle,
        sourceTab: "textbooks",
        sourceLabel: `${textbookTitle} · 第 ${currentPage} 页`,
        excerpt: selectedExcerpt.trim() || undefined,
        pageContext: pageContent?.trim() ? pageContent.trim().slice(0, 420) : undefined,
        prompt,
      },
      prompt,
      autoSend: false,
    });
  };

  return (
    <Paper
      stock="slip"
      edge="cut"
      tilt={false}
      seed={`textbook-inline-analysis-${textbookId}-${currentPage}`}
      data-testid="textbook-inline-analysis-card"
      className="space-y-3 p-4"
    >
      {/* 顶部动作条：划词/选页原位三动作（无多轮聊天气泡） */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Sparkles className="size-4 text-marker" />
          <span className="font-hand text-sm font-bold text-ink">原位解析浮卡</span>
          <Badge variant="outline" className="text-xs">
            {scopeLabel}
          </Badge>
          {selectedExcerpt.trim() && onClearExcerpt ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={onClearExcerpt}
              className="h-6 px-1.5 text-xs text-ink-muted"
            >
              <X className="size-3" />
              <span>清除划词</span>
            </Button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <ReadAloudButton
            text={targetSnippet}
            label="朗读正文"
            testId="textbook-read-aloud-excerpt"
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={analyzingMode !== null || isExamLocked}
            data-testid="textbook-action-concept"
            onClick={() => void runAnalysis("concept")}
            className="h-8 gap-1 text-xs"
          >
            {analyzingMode === "concept" ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Lightbulb className="size-3.5 text-marker" />
            )}
            <span>概念拆解</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={analyzingMode !== null || isExamLocked}
            data-testid="textbook-action-exam"
            onClick={() => void runAnalysis("exam")}
            className="h-8 gap-1 text-xs"
          >
            {analyzingMode === "exam" ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Target className="size-3.5 text-ink-you" />
            )}
            <span>考点提炼</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant={mistakeSaved ? "secondary" : "default"}
            disabled={savingMistake}
            data-testid="textbook-action-collect-mistake"
            onClick={() => void handleSaveToMistakes()}
            className="h-8 gap-1 text-xs"
          >
            {mistakeSaved ? (
              <CheckCircle2 className="size-3.5 text-green" />
            ) : (
              <BookMarked className="size-3.5" />
            )}
            <span>{savingMistake ? "收录中..." : mistakeSaved ? "已收错题" : "一键收错题"}</span>
          </Button>
        </div>
      </div>

      {isExamLocked ? (
        <div
          data-testid="textbook-inline-exam-lock-notice"
          className="flex items-center gap-2 rounded-sm border border-amber-300/80 bg-amber-50/80 px-3 py-2 text-xs text-amber-900 dark:border-amber-500/45 dark:bg-amber-950/35 dark:text-amber-200"
        >
          <Lock className="size-3.5 shrink-0" />
          <span>当前处于限时测验锁定状态，AI 概念拆解、考点提炼与全局助手追问已暂时禁用。</span>
        </div>
      ) : null}

      {selectedExcerpt.trim() ? (
        <p className="rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-1.5 text-xs text-ink-soft">
          当前划词：「{selectedExcerpt.trim().slice(0, 140)}
          {selectedExcerpt.trim().length > 140 ? "…" : ""}」
        </p>
      ) : null}

      {/* 流式加载中状态：结构化骨架屏 + 分阶段中文提示 + 停止按钮（绝不暴露原始 JSON） */}
      {analyzingMode !== null ? (
        <div
          className="space-y-3 rounded-sm border border-line-soft bg-paper/70 p-3.5 text-xs text-ink-soft"
          data-testid="textbook-analysis-streaming"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-medium text-ink">
              <Loader2 className="size-3.5 animate-spin text-marker" />
              <span data-testid="textbook-analysis-stage-label">
                {streamCharCount === 0
                  ? `正在连接解析引擎，准备${analyzingMode === "concept" ? "拆解本页概念" : "提炼高频考点"}...`
                  : streamCharCount < 120
                    ? analyzingMode === "concept"
                      ? "正在提炼核心定义与知识脉络..."
                      : "正在识别高频考点与命题规律..."
                    : "正在整理高频易错点与思维提示，即将呈现知识卡片..."}
              </span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-testid="textbook-analysis-stop"
              onClick={handleStopAnalysis}
              className="h-7 gap-1 px-2 text-xs text-red hover:text-red"
            >
              <Square className="size-3" />
              <span>停止</span>
            </Button>
          </div>
          <div className="space-y-2.5" aria-hidden="true">
            <div className="flex items-center justify-between gap-2">
              <Skeleton className="h-4 w-40" />
              <div className="flex items-center gap-1.5">
                <Skeleton className="h-5 w-14 rounded-full" />
                <Skeleton className="h-5 w-16 rounded-full" />
              </div>
            </div>
            <Skeleton className="h-12 w-full" />
            <Separator />
            <div className="space-y-1.5">
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="h-3.5 w-11/12" />
              <Skeleton className="h-3.5 w-4/5" />
            </div>
          </div>
        </div>
      ) : null}

      {/* 结构化知识卡片输出 */}
      {analysis ? (
        <Reveal
          effect="soak"
          threshold={0.01}
          className="space-y-3 rounded-sm border border-line-soft bg-paper/80 p-3.5"
          data-testid="textbook-structured-knowledge-card"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-hand text-base font-bold text-ink">{analysis.title}</h4>
            <div className="flex flex-wrap items-center gap-1.5">
              {onSaveAnalysisAsNote ? (
                <Button
                  type="button"
                  size="sm"
                  variant={noteSaved ? "secondary" : "outline"}
                  disabled={savingNote}
                  data-testid="textbook-analysis-save-note-btn"
                  onClick={() => void handleSaveAnalysisAsNote()}
                  className="h-7 gap-1 px-2 text-xs"
                >
                  {savingNote ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : noteSaved ? (
                    <CheckCircle2 className="size-3.5 text-green" />
                  ) : (
                    <StickyNote className="size-3.5 text-marker" />
                  )}
                  <span>{savingNote ? "保存中..." : noteSaved ? "已贴为便签" : "贴为本页便签"}</span>
                </Button>
              ) : null}
              <ReadAloudButton
                text={[
                  analysis.title,
                  analysis.coreDefinition,
                  ...analysis.pitfalls,
                  analysis.exampleHint,
                ]
                  .filter(Boolean)
                  .join("。")}
                label="朗读解析"
                testId="textbook-read-aloud-analysis"
              />
              {analysis.examTags.map((tag, idx) => (
                <Badge key={`${tag}-${idx}`} variant="secondary" className="text-xs">
                  #{tag}
                </Badge>
              ))}
            </div>
          </div>

          <div className="space-y-1">
            <p className="text-xs font-bold text-ink-muted">
              {analysis.mode === "concept" ? "核心定义" : "核心考点与规律"}
            </p>
            <RichMarkdownMath
              content={analysis.coreDefinition}
              compact
              className="text-sm text-ink"
            />
          </div>

          <Separator />

          <div className="space-y-1.5">
            <p className="flex items-center gap-1 text-xs font-bold text-red">
              <AlertTriangle className="size-3.5" />
              <span>高频易错点</span>
            </p>
            <ul className="list-disc space-y-1 pl-5 text-xs leading-relaxed text-ink-soft">
              {analysis.pitfalls.map((pitfall, idx) => (
                <li key={idx}>
                  <RichMarkdownMath content={pitfall} compact className="text-ink-soft" />
                </li>
              ))}
            </ul>
          </div>

          {analysis.exampleHint ? (
            <div className="rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2 text-xs text-ink-soft">
              <span className="font-bold text-ink">例题/思维提示：</span>
              <RichMarkdownMath
                content={analysis.exampleHint}
                compact
                className="mt-1 text-ink-soft"
              />
            </div>
          ) : null}
        </Reveal>
      ) : null}

      {/* 轻量转至全局助手入口（非内联多轮聊天） */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-xs text-ink-muted">
        <span>选中教材正文或按当前页直接拆解，支持一键收录至错题本。</span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={isExamLocked}
          data-testid="textbook-handoff-global-assistant-btn"
          onClick={handleHandoffToGlobalAssistant}
          className="h-7 gap-1 px-2 text-xs text-ink-you"
        >
          <span>转至全局助手继续追问</span>
          <ArrowUpRight className="size-3.5" />
        </Button>
      </div>
    </Paper>
  );
}
