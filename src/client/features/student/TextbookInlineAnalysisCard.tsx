import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  BookMarked,
  CheckCircle2,
  Lightbulb,
  Loader2,
  Sparkles,
  Target,
  X,
} from "lucide-react";
import {
  createStudentMistake,
  getActiveProviderRequestConfig,
  loadClientAISettings,
  openAISettingsModal,
  streamAIStructuredDraft,
} from "@/api";
import { openGlobalAssistant } from "@/features/agent/GlobalAssistantContext";
import { ReadAloudButton } from "@/features/shared/ReadAloudButton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { RichMarkdownMath } from "@/components/ui/rich-markdown-math";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";
import { classifyLessonAIError } from "@/lib/lesson-plan-ai";
import { useStudentSandboxWriteGuard } from "./shared";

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

export interface TextbookInlineAnalysisCardProps {
  textbookId: string;
  textbookTitle: string;
  subject: string;
  chapterId?: string | null;
  chapterTitle?: string;
  currentPage: number;
  selectedExcerpt: string;
  pageContent: string;
  onClearExcerpt?: () => void;
}

/**
 * 教材 PDF 划词 / 选页原位解析浮卡（无多轮聊天气泡）：
 * - 提供「概念拆解」「考点提炼」「一键收错题」三大结构化快捷动作；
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
  onClearExcerpt,
}: TextbookInlineAnalysisCardProps) {
  const { isSandbox, guardWrite } = useStudentSandboxWriteGuard();
  const [analyzingMode, setAnalyzingMode] = useState<TextbookAnalysisMode | null>(null);
  const [rawStream, setRawStream] = useState("");
  const [analysis, setAnalysis] = useState<TextbookStructuredAnalysis | null>(null);
  const [savingMistake, setSavingMistake] = useState(false);
  const [mistakeSaved, setMistakeSaved] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  // 翻页或更换教材时重置旧页解析卡片
  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setAnalyzingMode(null);
    setRawStream("");
    setAnalysis(null);
    setMistakeSaved(false);
  }, [textbookId, currentPage]);

  const targetSnippet = selectedExcerpt.trim() || pageContent.trim();
  const scopeLabel = selectedExcerpt.trim()
    ? `划词片段（第 ${currentPage} 页）`
    : `第 ${currentPage} 页正文`;

  const runAnalysis = useCallback(
    async (mode: TextbookAnalysisMode) => {
      if (isSandbox) {
        toast.info("只读沙盒模式下已禁用 AI 原位解析，请先登录学生账号");
        return;
      }
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setAnalyzingMode(mode);
      setRawStream("");
      setAnalysis(null);

      const structuredInput = [
        `教材：《${textbookTitle}》（${subject}）`,
        chapterTitle ? `章节：${chapterTitle}` : "",
        `页码：第 ${currentPage} 页`,
        `待解析内容：\n${targetSnippet.slice(0, 1200)}`,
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

      const aiCfg = getActiveProviderRequestConfig(loadClientAISettings());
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
              setRawStream(accumulated);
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
        setAnalysis(parsed);
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          return;
        }
        const presented = classifyLessonAIError(err, "zh-CN");
        toast.error(presented.message);
        if (presented.offerPersonalKey) {
          openAISettingsModal("personal");
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        setAnalyzingMode(null);
      }
    },
    [chapterTitle, currentPage, isSandbox, subject, targetSnippet, textbookTitle],
  );

  const handleSaveToMistakes = async () => {
    if (!guardWrite("一键收录教材错题")) return;
    setSavingMistake(true);
    try {
      const questionText =
        selectedExcerpt.trim() ||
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
  };

  const handleHandoffToGlobalAssistant = () => {
    const prompt = selectedExcerpt.trim()
      ? `我在阅读《${textbookTitle}》第 ${currentPage} 页时划选了以下内容，想继续深入追问：\n「${selectedExcerpt.trim().slice(0, 260)}」`
      : `我在阅读《${textbookTitle}》第 ${currentPage} 页（${chapterTitle || "本节"}），想结合当前页核心概念继续追问。`;
    openGlobalAssistant({ prompt, autoSend: false });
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
            disabled={analyzingMode !== null}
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
            disabled={analyzingMode !== null}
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

      {selectedExcerpt.trim() ? (
        <p className="rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-1.5 text-xs text-ink-soft">
          当前划词：「{selectedExcerpt.trim().slice(0, 140)}
          {selectedExcerpt.trim().length > 140 ? "…" : ""}」
        </p>
      ) : null}

      {/* 流式加载中状态 */}
      {analyzingMode !== null ? (
        <div
          className="space-y-1.5 rounded-sm border border-line-soft bg-paper/70 p-3 text-xs text-ink-soft"
          data-testid="textbook-analysis-streaming"
        >
          <div className="flex items-center gap-1.5 font-medium text-ink">
            <Loader2 className="size-3.5 animate-spin text-marker" />
            <span>
              正在进行{analyzingMode === "concept" ? "概念拆解" : "考点提炼"}，即将生成结构化知识卡片...
            </span>
          </div>
          {rawStream ? (
            <p className="line-clamp-3 font-mono text-xs text-ink-muted">{rawStream}</p>
          ) : null}
        </div>
      ) : null}

      {/* 结构化知识卡片输出 */}
      {analysis ? (
        <div
          className="space-y-3 rounded-sm border border-line-soft bg-paper/80 p-3.5"
          data-testid="textbook-structured-knowledge-card"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-hand text-base font-bold text-ink">{analysis.title}</h4>
            <div className="flex flex-wrap items-center gap-1.5">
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
        </div>
      ) : null}

      {/* 轻量转至全局助手入口（非内联多轮聊天） */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-xs text-ink-muted">
        <span>选中教材正文或按当前页直接拆解，支持一键收录至错题本。</span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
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
