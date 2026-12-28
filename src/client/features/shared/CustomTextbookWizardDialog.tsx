import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  BookPlus,
  CheckCircle2,
  FileUp,
  ListTree,
  Loader2,
  Plus,
  ScanText,
  Sparkles,
  Square,
  Trash2,
  Users,
} from "lucide-react";
import type {
  CustomTextbookChapterDraft,
  DocumentOutlineSource,
  K12Stage,
  SchoolClassSummary,
  TextbookChapterNode,
  TextbookDocumentDetailResponse,
  TextbookSummary,
} from "@shared/types";
import {
  createCustomTextbookApi,
  deleteCustomTextbookApi,
  fetchTextbookDetail,
  registerAndParseDocumentApi,
  updateTextbookChaptersApi,
  uploadStorageFile,
} from "@/api";
import { renderPdfPageToImageDataUrl } from "@/lib/client-doc-parser";
import {
  extractOutlineDraftsFromOcrPages,
  runBatchOcrPages,
  submitDocumentOcrPageLightApi,
  upsertTextbookBindingApi,
  type BatchOcrProgress,
} from "@/lib/textbook-chunks-api";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";

export interface CustomTextbookWizardDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: (textbook: TextbookSummary) => void;
  guardWrite?: (actionLabel: string) => boolean;
  classes?: SchoolClassSummary[];
  defaultClassId?: string;
}

const STAGE_GRADE_OPTIONS: Record<K12Stage, Array<{ value: number; label: string }>> = {
  elementary: [
    { value: 1, label: "一年级" },
    { value: 2, label: "二年级" },
    { value: 3, label: "三年级" },
    { value: 4, label: "四年级" },
    { value: 5, label: "五年级" },
    { value: 6, label: "六年级" },
  ],
  middle: [
    { value: 7, label: "七年级（初一）" },
    { value: 8, label: "八年级（初二）" },
    { value: 9, label: "九年级（初三）" },
  ],
  high: [
    { value: 10, label: "高一（10年级）" },
    { value: 11, label: "高二（11年级）" },
    { value: 12, label: "高三（12年级）" },
  ],
};

const SEMESTER_OPTIONS_BY_STAGE: Record<K12Stage, string[]> = {
  elementary: ["上册", "下册", "全一册"],
  middle: ["上册", "下册", "全一册"],
  high: [
    "必修第一册",
    "必修第二册",
    "选择性必修第一册",
    "选择性必修第二册",
    "选择性必修第三册",
    "全一册",
  ],
};

const SUBJECT_OPTIONS: Array<{ code: string; label: string }> = [
  { code: "chinese", label: "语文" },
  { code: "math", label: "数学" },
  { code: "english", label: "英语" },
  { code: "physics", label: "物理" },
  { code: "chemistry", label: "化学" },
  { code: "biology", label: "生物学" },
  { code: "history", label: "历史" },
  { code: "geography", label: "地理" },
  { code: "morality_politics", label: "道德与法治" },
  { code: "science", label: "科学" },
];

type OutlineDisplaySource = DocumentOutlineSource | "vision" | "manual";

interface ParsedPdfMeta {
  documentId: string | null;
  pdfUrl: string | null;
  pageCount: number;
  parseStatus: string;
  isScanned: boolean;
  scannedPages: number[];
  outlineFallback: boolean;
  outlineSource: OutlineDisplaySource;
}

const DEFAULT_PARSED_META: ParsedPdfMeta = {
  documentId: null,
  pdfUrl: null,
  pageCount: 1,
  parseStatus: "ready",
  isScanned: false,
  scannedPages: [],
  outlineFallback: false,
  outlineSource: "manual",
};

function outlineSourceLabel(source: OutlineDisplaySource): string {
  switch (source) {
    case "bookmark":
      return "书签目录";
    case "heuristic":
      return "启发式目录";
    case "vision":
      return "视觉识别目录";
    case "fallback":
      return "扫描件 / 单章兜底";
    default:
      return "手动编目";
  }
}

function flattenChapterNodes(nodes: TextbookChapterNode[]): CustomTextbookChapterDraft[] {
  const out: CustomTextbookChapterDraft[] = [];
  for (const n of nodes) {
    out.push({
      id: n.id,
      parentId: n.parentId,
      nodeType: n.nodeType === "section" ? "section" : "unit",
      code: n.code || "",
      titleZh: n.titleZh,
      titleEn: n.titleEn,
      learningObjectives: n.learningObjectives,
      keyPoints: n.keyPoints ?? [],
      startPage: n.startPage ?? 1,
      endPage: n.endPage ?? n.startPage ?? 1,
    });
    if (n.children?.length) {
      out.push(...flattenChapterNodes(n.children));
    }
  }
  return out;
}

export function CustomTextbookWizardDialog({
  open,
  onOpenChange,
  onCreated,
  guardWrite,
  classes = [],
  defaultClassId,
}: CustomTextbookWizardDialogProps) {
  const [step, setStep] = useState<1 | 2>(1);
  const [stage, setStage] = useState<K12Stage>("high");
  const [gradeLevel, setGradeLevel] = useState<number>(11);
  const [semester, setSemester] = useState<string>("选择性必修第一册");
  const [subjectCode, setSubjectCode] = useState<string>("math");
  const [titleZh, setTitleZh] = useState<string>("");
  const [editionName, setEditionName] = useState<string>("校本版");
  const [publisher, setPublisher] = useState<string>("本校教研组");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [selectedClassIds, setSelectedClassIds] = useState<string[]>(() =>
    defaultClassId && classes.some((c) => c.id === defaultClassId) ? [defaultClassId] : [],
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [savingChapters, setSavingChapters] = useState(false);
  const [cleaningUp, setCleaningUp] = useState(false);
  const [createdBook, setCreatedBook] = useState<TextbookSummary | null>(null);
  const [chapterDrafts, setChapterDrafts] = useState<CustomTextbookChapterDraft[]>([]);
  const [stepError, setStepError] = useState<string | null>(null);
  const [parseMeta, setParseMeta] = useState<ParsedPdfMeta>(DEFAULT_PARSED_META);

  // Scanned PDF visual TOC & batch OCR state
  const [ocrMode, setOcrMode] = useState<"idle" | "toc" | "batch">("idle");
  const [ocrProgress, setOcrProgress] = useState<BatchOcrProgress | null>(null);
  const [ocrRangeStart, setOcrRangeStart] = useState<number>(1);
  const [ocrRangeEnd, setOcrRangeEnd] = useState<number>(10);
  const [ocrIngestedCount, setOcrIngestedCount] = useState<number>(0);
  const [visionFallbackMessage, setVisionFallbackMessage] = useState<string | null>(null);
  const ocrAbortRef = useRef<AbortController | null>(null);
  const completedRef = useRef(false);

  // Sync default selected class when dialog opens at step 1
  useEffect(() => {
    if (!open || step !== 1 || createdBook) return;
    if (defaultClassId && classes.some((c) => c.id === defaultClassId)) {
      setSelectedClassIds((prev) => (prev.length === 0 ? [defaultClassId] : prev));
    }
  }, [open, step, createdBook, defaultClassId, classes]);

  useEffect(() => {
    return () => {
      ocrAbortRef.current?.abort();
      ocrAbortRef.current = null;
    };
  }, []);

  const resetWizard = () => {
    ocrAbortRef.current?.abort();
    ocrAbortRef.current = null;
    setStep(1);
    setTitleZh("");
    setSelectedFile(null);
    setCreatedBook(null);
    setChapterDrafts([]);
    setStepError(null);
    setParseMeta(DEFAULT_PARSED_META);
    setOcrMode("idle");
    setOcrProgress(null);
    setOcrRangeStart(1);
    setOcrRangeEnd(10);
    setOcrIngestedCount(0);
    setVisionFallbackMessage(null);
    setSelectedClassIds(
      defaultClassId && classes.some((c) => c.id === defaultClassId) ? [defaultClassId] : [],
    );
    completedRef.current = false;
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleCloseWithCleanup = async () => {
    if (cleaningUp || submitting || savingChapters) return;
    if (ocrAbortRef.current) {
      ocrAbortRef.current.abort();
      ocrAbortRef.current = null;
      setOcrMode("idle");
    }
    const pendingBook = createdBook;
    if (pendingBook && !completedRef.current) {
      setCleaningUp(true);
      try {
        await deleteCustomTextbookApi(pendingBook.id);
      } catch (err) {
        toast.error(
          err instanceof Error
            ? `清理未完成教材失败：${err.message}`
            : "清理未完成教材失败，请稍后手动删除",
        );
      } finally {
        setCleaningUp(false);
      }
    }
    resetWizard();
    onOpenChange(false);
  };

  const handleStageChange = (nextStage: K12Stage) => {
    setStage(nextStage);
    const grades = STAGE_GRADE_OPTIONS[nextStage];
    setGradeLevel(grades[0].value);
    setSemester(SEMESTER_OPTIONS_BY_STAGE[nextStage][0]);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    setSelectedFile(file);
    if (file && !titleZh.trim()) {
      setTitleZh(file.name.replace(/\.pdf$/i, "").trim());
    }
  };

  const toggleClassSelection = (classId: string) => {
    setSelectedClassIds((prev) =>
      prev.includes(classId) ? prev.filter((id) => id !== classId) : [...prev, classId],
    );
  };

  const handleCreateAndParse = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!titleZh.trim()) {
      toast.error("请填写校本教材书名");
      return;
    }
    if (guardWrite && !guardWrite("上传校本 PDF 新建教材")) return;

    setSubmitting(true);
    setStepError(null);
    setVisionFallbackMessage(null);
    try {
      let book = createdBook;
      const validSelectedClassIds = selectedClassIds.filter((id) =>
        classes.some((cls) => cls.id === id),
      );
      const primaryClassId = validSelectedClassIds[0];

      if (!book) {
        const created = await createCustomTextbookApi({
          stage,
          schoolSystem: stage === "high" ? "unified" : "6-3",
          gradeLevel,
          semester,
          subjectCode,
          titleZh: titleZh.trim(),
          editionName: editionName.trim() || "校本版",
          publisher: publisher.trim() || "本校教研组",
          addToWorkbench: true,
          ...(primaryClassId ? { classId: primaryClassId } : {}),
        });
        book = created.textbook;
        setCreatedBook(book);
        completedRef.current = false;

        // 多班场景：首班已随 createCustomTextbookApi 绑定，其余班级串联调用既有绑定接口
        if (validSelectedClassIds.length > 1) {
          let extraBound = 0;
          let extraFailed = 0;
          for (const extraClassId of validSelectedClassIds.slice(1)) {
            try {
              await upsertTextbookBindingApi({
                classId: extraClassId,
                textbookId: book.id,
                subjectCode,
                note: "校本自建教材绑定",
              });
              extraBound += 1;
            } catch {
              extraFailed += 1;
            }
          }
          if (extraFailed > 0) {
            toast.warning(
              `已绑定 ${extraBound + 1} 个班级，另有 ${extraFailed} 个班级绑定失败，可稍后在教材面板重试`,
            );
          }
        }
      }

      let drafts: CustomTextbookChapterDraft[] = [];
      let nextMeta: ParsedPdfMeta = {
        ...DEFAULT_PARSED_META,
        outlineSource: selectedFile ? "bookmark" : "manual",
      };

      if (selectedFile) {
        const uploaded = await uploadStorageFile({
          file: selectedFile,
          category: "textbook-docs",
          scopeId: book.id,
        });
        const parseRes: TextbookDocumentDetailResponse = await registerAndParseDocumentApi({
          r2Key: uploaded.object.key,
          filename: selectedFile.name,
          mimeType: selectedFile.type || "application/pdf",
          fileSize: selectedFile.size,
          sourceType: "textbook",
          textbookId: book.id,
        });

        const doc = parseRes.document;
        const pageCount = Math.max(1, doc?.pageCount ?? 1);
        const parseStatus = parseRes.parseStatus ?? doc?.parseStatus ?? "ready";
        const isScanned = Boolean(
          parseRes.isScanned ?? doc?.isScanned ?? parseStatus === "needs_ocr",
        );
        const scannedPages = parseRes.scannedPages ?? doc?.scannedPages ?? [];
        const outlineFallback = Boolean(
          parseRes.outlineFallback ?? parseRes.outlineSource === "fallback",
        );
        const outlineSource: OutlineDisplaySource =
          parseRes.outlineSource ?? (outlineFallback ? "fallback" : "bookmark");

        nextMeta = {
          documentId: doc?.id ?? null,
          pdfUrl:
            parseRes.pdfUrl ??
            doc?.pdfUrl ??
            `/api/textbooks/${encodeURIComponent(book.id)}/pdf`,
          pageCount,
          parseStatus,
          isScanned,
          scannedPages,
          outlineFallback,
          outlineSource,
        };

        if (parseRes.materializedChapters && parseRes.materializedChapters.length > 0) {
          drafts = flattenChapterNodes(parseRes.materializedChapters);
        } else {
          const detail = await fetchTextbookDetail(book.id);
          drafts = flattenChapterNodes(detail.chapters ?? []);
        }
      }

      if (drafts.length === 0) {
        drafts = [
          {
            nodeType: "unit",
            code: "第1章",
            titleZh: book.titleZh,
            startPage: 1,
            endPage: Math.max(1, nextMeta.pageCount || 20),
          },
        ];
      }

      setParseMeta(nextMeta);
      setOcrRangeStart(1);
      setOcrRangeEnd(Math.min(Math.max(1, nextMeta.pageCount), 20));
      setChapterDrafts(drafts);
      setStep(2);

      if (selectedFile && (nextMeta.isScanned || nextMeta.outlineFallback)) {
        toast.info("检测到扫描版或无目录 PDF，已进入扫描件识别与编目模式");
      } else if (selectedFile) {
        toast.success(
          `已建书并解析出 ${drafts.length} 个章节（${outlineSourceLabel(nextMeta.outlineSource)}），可微调页码后确认`,
        );
      } else {
        toast.success("已创建校本教材，请确认章节目录");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "创建校本教材失败";
      setStepError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelOcr = () => {
    ocrAbortRef.current?.abort();
    ocrAbortRef.current = null;
    setOcrMode("idle");
    toast.info("已取消当前视觉识别任务");
  };

  const handleVisualExtractToc = async () => {
    if (!parseMeta.documentId || !parseMeta.pdfUrl) {
      toast.error("缺少可渲染的 PDF 文档信息，请直接手动编辑章节目录");
      return;
    }
    if (guardWrite && !guardWrite("视觉识别扫描版 PDF 目录")) return;

    const tocPageLimit = Math.min(10, Math.max(1, parseMeta.pageCount));
    const targetPages = Array.from({ length: tocPageLimit }, (_, idx) => idx + 1);

    ocrAbortRef.current?.abort();
    const controller = new AbortController();
    ocrAbortRef.current = controller;
    setOcrMode("toc");
    setVisionFallbackMessage(null);
    setOcrProgress({
      completed: 0,
      total: targetPages.length,
      succeeded: 0,
      failed: 0,
      currentPage: 1,
    });

    try {
      const result = await runBatchOcrPages({
        pageNumbers: targetPages,
        concurrency: 2,
        pageTimeoutMs: 45_000,
        signal: controller.signal,
        renderPage: async (pageNumber) => {
          return renderPdfPageToImageDataUrl(parseMeta.pdfUrl!, pageNumber, 1.4);
        },
        submitOcr: async (pageNumber, imageDataUrl, signal) => {
          return submitDocumentOcrPageLightApi(
            parseMeta.documentId!,
            { pageNumber, imageDataUrl },
            signal,
          );
        },
        onProgress: (progress) => setOcrProgress(progress),
      });

      if (result.succeeded > 0) {
        setOcrIngestedCount((prev) => prev + result.succeeded);
      }

      if (result.visionNotConfigured) {
        const msg =
          "当前学校未配置多模态视觉模型或视觉识别服务暂不可用，已平滑降级为手动编目模式，您可直接编辑下方章节与页码区间完成建书。";
        setVisionFallbackMessage(msg);
        toast.warning("未配置视觉模型，已切换为手动编目模式");
        return;
      }

      if (result.cancelled) {
        return;
      }

      const extracted = extractOutlineDraftsFromOcrPages(result.pages, parseMeta.pageCount);
      if (extracted.length > 0) {
        setChapterDrafts(extracted);
        setParseMeta((prev) => ({
          ...prev,
          outlineSource: "vision",
          outlineFallback: false,
        }));
        toast.success(`已从前 ${tocPageLimit} 页视觉提取 ${extracted.length} 个章节目录`);
      } else if (result.failed > 0 && result.succeeded === 0) {
        const msg = `视觉识别前部目录失败（${result.lastError ?? "网络或模型服务异常"}），已平滑降级为手动编目模式。`;
        setVisionFallbackMessage(msg);
        toast.error(msg);
      } else {
        setVisionFallbackMessage(
          `已完成前 ${result.succeeded} 页视觉识别并写入正文切片，但未检测到标准目录行，请直接在下方手动增删章节与页码区间。`,
        );
        toast.info("未检测到标准目录行，请在下方手动编目");
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? `视觉目录提取失败：${err.message}，已降级为手动编目模式。`
          : "视觉目录提取失败，已降级为手动编目模式。";
      setVisionFallbackMessage(msg);
      toast.error(msg);
    } finally {
      if (ocrAbortRef.current === controller) {
        ocrAbortRef.current = null;
      }
      setOcrMode("idle");
    }
  };

  const handleBatchOcrIngest = async () => {
    if (!parseMeta.documentId || !parseMeta.pdfUrl) {
      toast.error("缺少可渲染的 PDF 文档信息");
      return;
    }
    if (guardWrite && !guardWrite("分批视觉 OCR 入库")) return;

    const safeStart = Math.max(1, Math.min(ocrRangeStart, parseMeta.pageCount));
    const safeEnd = Math.max(safeStart, Math.min(ocrRangeEnd, parseMeta.pageCount));
    const targetPages: number[] = [];
    for (let p = safeStart; p <= safeEnd; p += 1) {
      targetPages.push(p);
    }

    ocrAbortRef.current?.abort();
    const controller = new AbortController();
    ocrAbortRef.current = controller;
    setOcrMode("batch");
    setVisionFallbackMessage(null);
    setOcrProgress({
      completed: 0,
      total: targetPages.length,
      succeeded: 0,
      failed: 0,
      currentPage: safeStart,
    });

    try {
      const result = await runBatchOcrPages({
        pageNumbers: targetPages,
        concurrency: 2,
        pageTimeoutMs: 45_000,
        signal: controller.signal,
        renderPage: async (pageNumber) => {
          return renderPdfPageToImageDataUrl(parseMeta.pdfUrl!, pageNumber, 1.4);
        },
        submitOcr: async (pageNumber, imageDataUrl, signal) => {
          return submitDocumentOcrPageLightApi(
            parseMeta.documentId!,
            { pageNumber, imageDataUrl },
            signal,
          );
        },
        onProgress: (progress) => setOcrProgress(progress),
      });

      if (result.succeeded > 0) {
        setOcrIngestedCount((prev) => prev + result.succeeded);
      }

      if (result.visionNotConfigured) {
        const msg =
          "当前学校未配置多模态视觉模型，无法执行分批 OCR，您仍可直接确认章节目录完成建书。";
        setVisionFallbackMessage(msg);
        toast.warning("未配置视觉模型，已停止分批 OCR");
        return;
      }

      if (result.cancelled) {
        toast.info(`已取消分批 OCR，此前成功入库 ${result.succeeded} 页`);
        return;
      }

      if (result.failed > 0) {
        toast.warning(
          `分批 OCR 完成：成功入库 ${result.succeeded} 页，失败 ${result.failed} 页（保存章节后将自动按页码回填章节检索）`,
        );
      } else {
        toast.success(
          `已完成第 ${safeStart}-${safeEnd} 页分批 OCR（共 ${result.succeeded} 页），点击下方确认章节后即可按章节检索`,
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "分批 OCR 失败";
      setVisionFallbackMessage(`分批 OCR 中断：${msg}，您仍可保存当前章节目录完成建书。`);
      toast.error(msg);
    } finally {
      if (ocrAbortRef.current === controller) {
        ocrAbortRef.current = null;
      }
      setOcrMode("idle");
    }
  };

  const handleChapterFieldChange = (
    idx: number,
    patch: Partial<CustomTextbookChapterDraft>,
  ) => {
    setChapterDrafts((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)),
    );
  };

  const handleAddChapterRow = (nodeType: "unit" | "section") => {
    setChapterDrafts((prev) => {
      const lastEnd = prev.length > 0 ? (prev[prev.length - 1].endPage ?? 1) : 0;
      const nextStart = Math.max(1, lastEnd + 1);
      return [
        ...prev,
        {
          nodeType,
          code: nodeType === "unit" ? `第${prev.length + 1}章` : `${prev.length + 1}.1`,
          titleZh: "",
          startPage: nextStart,
          endPage: nextStart + 9,
        },
      ];
    });
  };

  const handleRemoveChapterRow = (idx: number) => {
    setChapterDrafts((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSaveChapters = async () => {
    if (!createdBook) return;
    if (ocrMode !== "idle") {
      toast.error("请先等待或取消正在进行的视觉识别任务");
      return;
    }
    const valid = chapterDrafts.filter((ch) => ch.titleZh.trim() !== "");
    if (valid.length === 0) {
      toast.error("请至少保留一个带标题的章节");
      return;
    }
    setSavingChapters(true);
    try {
      const res = await updateTextbookChaptersApi(createdBook.id, { chapters: valid });
      completedRef.current = true;
      toast.success(
        `已同步 ${res.flatChapters.length} 个章节与知识节点，回填 ${res.reassignedChunks} 个章节 RAG 分片`,
      );
      onCreated?.(res.textbook);
      resetWizard();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存章节目录失败");
    } finally {
      setSavingChapters(false);
    }
  };

  const showScannedPanel =
    Boolean(selectedFile) && (parseMeta.isScanned || parseMeta.outlineFallback);
  const selectedRangePages = Math.max(
    1,
    Math.min(parseMeta.pageCount, Math.max(ocrRangeStart, ocrRangeEnd)) -
      Math.max(1, Math.min(ocrRangeStart, parseMeta.pageCount)) +
      1,
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          void handleCloseWithCleanup();
        } else {
          onOpenChange(true);
        }
      }}
    >
      <DialogContent
        className="max-h-[88vh] overflow-y-auto sm:max-w-2xl"
        data-testid="custom-textbook-wizard-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-hand text-xl text-ink">
            <BookPlus className="size-5 text-ink-you" />
            <span>上传校本 PDF 新建教材</span>
          </DialogTitle>
          <DialogDescription>
            支持小学、初中、高中全学段独立建书，一键分发绑定至所带班级，自动识别章节目录并支持扫描版 PDF 视觉识别。
          </DialogDescription>
        </DialogHeader>

        {/* 步骤指示条 */}
        <div className="flex items-center gap-2 text-xs">
          <Badge variant={step === 1 ? "default" : "secondary"}>
            1. 学段信息、班级绑定与 PDF 上传
          </Badge>
          <Separator className="flex-1" />
          <Badge variant={step === 2 ? "default" : "outline"}>
            2. 章节目录预览、视觉识别与页码微调
          </Badge>
        </div>

        {step === 1 ? (
          <form onSubmit={(e) => void handleCreateAndParse(e)} className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="custom-tb-stage">学段</Label>
                <Select value={stage} onValueChange={(v) => handleStageChange(v as K12Stage)}>
                  <SelectTrigger id="custom-tb-stage" aria-label="学段">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="elementary">小学（1-6年级）</SelectItem>
                    <SelectItem value="middle">初中（7-9年级）</SelectItem>
                    <SelectItem value="high">高中（高一至高三）</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="custom-tb-grade">年级</Label>
                <Select
                  value={String(gradeLevel)}
                  onValueChange={(v) => setGradeLevel(Number.parseInt(v, 10))}
                >
                  <SelectTrigger id="custom-tb-grade" aria-label="年级">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {STAGE_GRADE_OPTIONS[stage].map((opt) => (
                      <SelectItem key={opt.value} value={String(opt.value)}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="custom-tb-semester">学期 / 册次</Label>
                <Select value={semester} onValueChange={setSemester}>
                  <SelectTrigger id="custom-tb-semester" aria-label="学期册次">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SEMESTER_OPTIONS_BY_STAGE[stage].map((sem) => (
                      <SelectItem key={sem} value={sem}>
                        {sem}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="custom-tb-subject">学科</Label>
                <Select value={subjectCode} onValueChange={setSubjectCode}>
                  <SelectTrigger id="custom-tb-subject" aria-label="学科">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SUBJECT_OPTIONS.map((subj) => (
                      <SelectItem key={subj.code} value={subj.code}>
                        {subj.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="custom-tb-title">教材书名</Label>
              <Input
                id="custom-tb-title"
                value={titleZh}
                onChange={(e) => setTitleZh(e.target.value)}
                placeholder="例如：高二数学选修校本导学案（2026版）"
                required
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="custom-tb-edition">版本名称</Label>
                <Input
                  id="custom-tb-edition"
                  value={editionName}
                  onChange={(e) => setEditionName(e.target.value)}
                  placeholder="校本版 / 人教A版 / 苏教版"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="custom-tb-publisher">出版社 / 编写教研组</Label>
                <Input
                  id="custom-tb-publisher"
                  value={publisher}
                  onChange={(e) => setPublisher(e.target.value)}
                  placeholder="本校教研组"
                />
              </div>
            </div>

            {/* 班级绑定多选器 */}
            {classes.length > 0 ? (
              <Paper
                stock="slip"
                seed="custom-tb-class-bindings"
                className="space-y-2.5 p-3.5"
                data-testid="custom-tb-class-binding-selector"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs">
                    <Users className="size-4 text-ink-you" />
                    <span className="font-bold text-ink">同步绑定至所管班级</span>
                    <Badge variant="secondary">已选 {selectedClassIds.length} 个班</Badge>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-xs"
                      onClick={() => setSelectedClassIds(classes.map((c) => c.id))}
                    >
                      全选
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-xs"
                      onClick={() => setSelectedClassIds([])}
                    >
                      清空
                    </Button>
                  </div>
                </div>
                <p className="text-xs text-ink-muted">
                  勾选后建书即自动绑定至对应班级，目标班级学生书架将立即展示该校本教材。
                </p>
                <div className="flex flex-wrap gap-2">
                  {classes.map((cls) => {
                    const checked = selectedClassIds.includes(cls.id);
                    return (
                      <Button
                        key={cls.id}
                        type="button"
                        size="sm"
                        variant={checked ? "default" : "outline"}
                        aria-pressed={checked}
                        data-testid={`custom-tb-class-option-${cls.id}`}
                        onClick={() => toggleClassSelection(cls.id)}
                        className="h-7 px-2.5 text-xs"
                      >
                        <span>{cls.className}</span>
                        {cls.id === defaultClassId ? (
                          <span className="opacity-80">（当前）</span>
                        ) : null}
                      </Button>
                    );
                  })}
                </div>
              </Paper>
            ) : null}

            <Paper stock="slip" seed="custom-tb-upload-box" className="space-y-2 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5 text-xs">
                  <p className="font-bold text-ink">上传校本 PDF 教材文件（推荐）</p>
                  <p className="text-ink-muted">
                    仅本校账号可见；文字版自动抽取章节目录，扫描版可进入视觉识别提取目录与分批 OCR。
                  </p>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/pdf"
                  className="hidden"
                  onChange={handleFileChange}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <FileUp className="size-4" />
                  <span>{selectedFile ? "更换 PDF" : "选择 PDF 文件"}</span>
                </Button>
              </div>
              {selectedFile ? (
                <p className="truncate text-xs font-medium text-ink-you">
                  已选文件：{selectedFile.name}（{Math.max(1, Math.round(selectedFile.size / 1024))}{" "}
                  KB）
                </p>
              ) : null}
            </Paper>

            {stepError ? (
              <Alert variant="destructive" data-testid="custom-tb-error-alert">
                <AlertCircle className="size-4" />
                <AlertTitle>{createdBook ? "PDF 上传或解析未完成" : "创建校本教材失败"}</AlertTitle>
                <AlertDescription className="text-xs">
                  {stepError}
                  {createdBook
                    ? "（已保留本次建书记录，直接重试将复用该教材继续上传解析；点击取消将自动清理未完成的空教材。）"
                    : ""}
                </AlertDescription>
              </Alert>
            ) : null}

            <DialogFooter className="gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={submitting || cleaningUp}
                data-testid="custom-tb-cancel-btn"
                onClick={() => void handleCloseWithCleanup()}
              >
                {cleaningUp ? "正在清理未完成教材..." : "取消"}
              </Button>
              <Button
                type="submit"
                disabled={submitting || cleaningUp}
                data-testid="custom-tb-submit-btn"
              >
                {submitting
                  ? "建书并解析目录中..."
                  : createdBook
                    ? "重试上传并解析章节"
                    : "创建教材并识别章节"}
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <div className="space-y-4">
            {/* 扫描件 / 单章兜底状态与视觉识别闭环 */}
            {showScannedPanel ? (
              <Paper
                stock="slip"
                seed="custom-tb-scanned-panel"
                className="space-y-3 border-amber-400/70 p-3.5 text-xs dark:border-amber-500/55"
                data-testid="custom-tb-scanned-panel"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <p className="flex items-center gap-1.5 font-bold text-ink">
                      <ScanText className="size-4 text-orange-text" />
                      <span>已进入扫描版 / 无目录 PDF 识别模式</span>
                    </p>
                    <p className="text-ink-muted">
                      共 {parseMeta.pageCount} 页
                      {parseMeta.scannedPages.length > 0
                        ? `（检测到 ${parseMeta.scannedPages.length} 页无文字层扫描页）`
                        : "（未检测到内置书签或结构化目录）"}
                      。不会静默按单章结束，可使用学校视觉模型识别目录与正文，或直接手动编目。
                    </p>
                  </div>
                  <Badge variant="outline">
                    {parseMeta.parseStatus === "needs_ocr" ? "待 OCR" : "单章兜底"}
                  </Badge>
                </div>

                {/* 前部目录视觉提取 */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/30 p-2.5">
                  <div className="space-y-0.5">
                    <p className="font-medium text-ink">
                      1. 视觉识别前部目录（前 {Math.min(10, parseMeta.pageCount)} 页）
                    </p>
                    <p className="text-ink-muted">
                      限流并发 ≤ 2 页渲染并调用学校多模态视觉模型（消耗视觉模型配额），自动回填章节树。
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {ocrMode === "toc" ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="custom-tb-cancel-ocr-btn"
                        onClick={handleCancelOcr}
                      >
                        <Square className="size-3.5" />
                        <span>取消识别</span>
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={ocrMode !== "idle" || !parseMeta.documentId}
                        data-testid="custom-tb-visual-toc-btn"
                        onClick={() => void handleVisualExtractToc()}
                      >
                        <Sparkles className="size-3.5" />
                        <span>视觉识别目录</span>
                      </Button>
                    )}
                  </div>
                </div>

                {/* 按页码范围 / 整本分批 OCR 入库 */}
                <div className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/30 p-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium text-ink">
                      2. 分批 OCR 写入正文切片（用于备课抽屉按章节检索）
                    </p>
                    {ocrIngestedCount > 0 ? (
                      <Badge variant="secondary">已入库 {ocrIngestedCount} 页</Badge>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-ink-muted">页码区间：第</span>
                    <Input
                      type="number"
                      min={1}
                      max={parseMeta.pageCount}
                      className="h-7 w-16 px-1.5 text-center text-xs"
                      value={ocrRangeStart}
                      disabled={ocrMode !== "idle"}
                      aria-label="分批 OCR 起始页"
                      onChange={(e) =>
                        setOcrRangeStart(
                          Math.max(
                            1,
                            Math.min(
                              parseMeta.pageCount,
                              Number.parseInt(e.target.value, 10) || 1,
                            ),
                          ),
                        )
                      }
                    />
                    <span className="text-ink-muted">至</span>
                    <Input
                      type="number"
                      min={1}
                      max={parseMeta.pageCount}
                      className="h-7 w-16 px-1.5 text-center text-xs"
                      value={ocrRangeEnd}
                      disabled={ocrMode !== "idle"}
                      aria-label="分批 OCR 结束页"
                      onChange={(e) =>
                        setOcrRangeEnd(
                          Math.max(
                            1,
                            Math.min(
                              parseMeta.pageCount,
                              Number.parseInt(e.target.value, 10) || 1,
                            ),
                          ),
                        )
                      }
                    />
                    <span className="text-ink-muted">
                      页（本次 {selectedRangePages} 页 / 共 {parseMeta.pageCount} 页）
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs"
                      disabled={ocrMode !== "idle"}
                      onClick={() => {
                        setOcrRangeStart(1);
                        setOcrRangeEnd(parseMeta.pageCount);
                      }}
                    >
                      设为全书
                    </Button>
                    {ocrMode === "batch" ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="custom-tb-cancel-ocr-btn"
                        onClick={handleCancelOcr}
                      >
                        <Square className="size-3.5" />
                        <span>取消分批</span>
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={ocrMode !== "idle" || !parseMeta.documentId}
                        data-testid="custom-tb-batch-ocr-btn"
                        onClick={() => void handleBatchOcrIngest()}
                      >
                        <ScanText className="size-3.5" />
                        <span>开始分批 OCR</span>
                      </Button>
                    )}
                  </div>
                  {selectedRangePages > 20 ? (
                    <p className="text-orange-text">
                      配额提示：本次选定 {selectedRangePages} 页将逐页调用学校视觉模型（并发上限 2），建议按教学单元分批识别并可随时取消。
                    </p>
                  ) : null}
                </div>

                {/* 实时进度条 */}
                {ocrProgress && ocrMode !== "idle" ? (
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper px-2.5 py-2"
                    data-testid="custom-tb-ocr-progress"
                  >
                    <span className="flex items-center gap-1.5 font-medium text-ink">
                      <Loader2 className="size-3.5 animate-spin text-ink-you" />
                      <span>
                        {ocrMode === "toc" ? "正在视觉提取目录" : "正在分批 OCR 入库"}：第{" "}
                        {ocrProgress.currentPage} 页（已完成 {ocrProgress.completed}/
                        {ocrProgress.total}，成功 {ocrProgress.succeeded}
                        {ocrProgress.failed > 0 ? `，失败 ${ocrProgress.failed}` : ""}）
                      </span>
                    </span>
                  </div>
                ) : null}

                {/* 视觉模型未配置或失败时的平滑降级提示 */}
                {visionFallbackMessage ? (
                  <Alert data-testid="custom-tb-vision-fallback-alert">
                    <AlertCircle className="size-4" />
                    <AlertTitle>已平滑降级为手动编目模式</AlertTitle>
                    <AlertDescription className="text-xs">{visionFallbackMessage}</AlertDescription>
                  </Alert>
                ) : null}
              </Paper>
            ) : null}

            <Paper
              stock="slip"
              seed="custom-tb-chapters-summary"
              className="flex flex-wrap items-center justify-between gap-2 p-3 text-xs"
            >
              <div className="flex flex-wrap items-center gap-2">
                <ListTree className="size-4 text-ink-you" />
                <span className="font-bold text-ink">{createdBook?.titleZh}</span>
                <Badge variant="secondary">{chapterDrafts.length} 个章节</Badge>
                <Badge variant="outline" data-testid="custom-tb-outline-source-badge">
                  {outlineSourceLabel(parseMeta.outlineSource)}
                </Badge>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => handleAddChapterRow("unit")}
                >
                  <Plus className="size-3.5" />
                  <span>新增章/单元</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => handleAddChapterRow("section")}
                >
                  <Plus className="size-3.5" />
                  <span>新增节</span>
                </Button>
              </div>
            </Paper>

            <ScrollCueContainer direction="vertical" viewportClassName="max-h-72 space-y-2 pr-1">
              {chapterDrafts.map((ch, idx) => (
                <div
                  key={ch.id ?? `draft-${idx}`}
                  className="grid grid-cols-12 items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/30 p-2"
                >
                  <div className="col-span-2">
                    <Select
                      value={ch.nodeType}
                      onValueChange={(v) =>
                        handleChapterFieldChange(idx, { nodeType: v as "unit" | "section" })
                      }
                    >
                      <SelectTrigger className="h-8 text-xs" aria-label={`章节层级 ${idx + 1}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="unit">章/单元</SelectItem>
                        <SelectItem value="section">节</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="col-span-2">
                    <Input
                      className="h-8 text-xs"
                      value={ch.code}
                      onChange={(e) => handleChapterFieldChange(idx, { code: e.target.value })}
                      placeholder="编号"
                      aria-label={`章节编号 ${idx + 1}`}
                    />
                  </div>
                  <div className="col-span-4">
                    <Input
                      className="h-8 text-xs"
                      value={ch.titleZh}
                      onChange={(e) => handleChapterFieldChange(idx, { titleZh: e.target.value })}
                      placeholder="章节标题"
                      aria-label={`章节标题 ${idx + 1}`}
                    />
                  </div>
                  <div className="col-span-3 flex items-center gap-1">
                    <Input
                      type="number"
                      min={1}
                      className="h-8 px-1.5 text-center text-xs"
                      value={ch.startPage ?? 1}
                      onChange={(e) =>
                        handleChapterFieldChange(idx, {
                          startPage: Math.max(1, Number.parseInt(e.target.value, 10) || 1),
                        })
                      }
                      aria-label={`起始页 ${idx + 1}`}
                    />
                    <span className="text-xs text-ink-muted">-</span>
                    <Input
                      type="number"
                      min={1}
                      className="h-8 px-1.5 text-center text-xs"
                      value={ch.endPage ?? ch.startPage ?? 1}
                      onChange={(e) =>
                        handleChapterFieldChange(idx, {
                          endPage: Math.max(1, Number.parseInt(e.target.value, 10) || 1),
                        })
                      }
                      aria-label={`结束页 ${idx + 1}`}
                    />
                  </div>
                  <div className="col-span-1 flex justify-end">
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-7"
                      aria-label={`删除章节 ${idx + 1}`}
                      onClick={() => handleRemoveChapterRow(idx)}
                    >
                      <Trash2 className="size-3.5 text-red" />
                    </Button>
                  </div>
                </div>
              ))}
            </ScrollCueContainer>

            <DialogFooter className="gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={savingChapters || cleaningUp || ocrMode !== "idle"}
                onClick={() => {
                  completedRef.current = true;
                  if (createdBook) onCreated?.(createdBook);
                  resetWizard();
                  onOpenChange(false);
                }}
              >
                跳过微调直接完成
              </Button>
              <Button
                type="button"
                disabled={savingChapters || ocrMode !== "idle"}
                onClick={() => void handleSaveChapters()}
                data-testid="custom-tb-save-chapters-btn"
              >
                <CheckCircle2 className="size-4" />
                <span>{savingChapters ? "正在同步章节知识检索..." : "确认章节并同步知识节点"}</span>
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
