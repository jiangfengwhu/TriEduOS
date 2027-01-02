import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  BookPlus,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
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

export interface InferredTextbookMetadata {
  titleZh: string;
  stage?: K12Stage;
  gradeLevel?: number;
  semester?: string;
  subjectCode?: string;
  editionName?: string;
}

export function inferTextbookMetadataFromFilename(filename: string): InferredTextbookMetadata {
  const cleaned = filename
    .replace(/\.pdf$/i, "")
    .replace(/[_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  let stage: K12Stage | undefined;
  let gradeLevel: number | undefined;
  let semester: string | undefined;
  let subjectCode: string | undefined;
  let editionName: string | undefined;

  const gradePatterns: Array<{ pattern: RegExp; stage: K12Stage; grade: number }> = [
    { pattern: /一年级|1年级/, stage: "elementary", grade: 1 },
    { pattern: /二年级|2年级/, stage: "elementary", grade: 2 },
    { pattern: /三年级|3年级/, stage: "elementary", grade: 3 },
    { pattern: /四年级|4年级/, stage: "elementary", grade: 4 },
    { pattern: /五年级|5年级/, stage: "elementary", grade: 5 },
    { pattern: /六年级|6年级/, stage: "elementary", grade: 6 },
    { pattern: /七年级|初一|7年级/, stage: "middle", grade: 7 },
    { pattern: /八年级|初二|8年级/, stage: "middle", grade: 8 },
    { pattern: /九年级|初三|9年级/, stage: "middle", grade: 9 },
    { pattern: /高一|10年级|十年级/, stage: "high", grade: 10 },
    { pattern: /高二|11年级|十一年级/, stage: "high", grade: 11 },
    { pattern: /高三|12年级|十二年级/, stage: "high", grade: 12 },
  ];
  for (const rule of gradePatterns) {
    if (rule.pattern.test(cleaned)) {
      stage = rule.stage;
      gradeLevel = rule.grade;
      break;
    }
  }
  if (!stage) {
    if (/小学/.test(cleaned)) stage = "elementary";
    else if (/初中/.test(cleaned)) stage = "middle";
    else if (/高中|必修|选择性必修/.test(cleaned)) stage = "high";
  }

  const semesterPatterns: Array<{
    pattern: RegExp;
    value: string;
    impliedStage?: K12Stage;
    impliedGrade?: number;
  }> = [
    { pattern: /选择性必修第?[一1]册?/, value: "选择性必修第一册", impliedStage: "high", impliedGrade: 11 },
    { pattern: /选择性必修第?[二2]册?/, value: "选择性必修第二册", impliedStage: "high", impliedGrade: 11 },
    { pattern: /选择性必修第?[三3]册?/, value: "选择性必修第三册", impliedStage: "high", impliedGrade: 12 },
    { pattern: /必修第?[一1]册?|必修上/, value: "必修第一册", impliedStage: "high", impliedGrade: 10 },
    { pattern: /必修第?[二2]册?|必修下/, value: "必修第二册", impliedStage: "high", impliedGrade: 10 },
    { pattern: /上册/, value: "上册" },
    { pattern: /下册/, value: "下册" },
    { pattern: /全一册/, value: "全一册" },
  ];
  for (const rule of semesterPatterns) {
    if (rule.pattern.test(cleaned)) {
      semester = rule.value;
      if (!stage && rule.impliedStage) stage = rule.impliedStage;
      if (!gradeLevel && rule.impliedGrade) gradeLevel = rule.impliedGrade;
      break;
    }
  }

  const subjectPatterns: Array<{ pattern: RegExp; code: string }> = [
    { pattern: /语文/, code: "chinese" },
    { pattern: /数学|math/i, code: "math" },
    { pattern: /英语|english/i, code: "english" },
    { pattern: /物理|physics/i, code: "physics" },
    { pattern: /化学|chem/i, code: "chemistry" },
    { pattern: /生物|biology/i, code: "biology" },
    { pattern: /历史|history/i, code: "history" },
    { pattern: /地理|geo/i, code: "geography" },
    { pattern: /道德与法治|政治|思政/, code: "morality_politics" },
    { pattern: /科学|science/i, code: "science" },
  ];
  for (const rule of subjectPatterns) {
    if (rule.pattern.test(cleaned)) {
      subjectCode = rule.code;
      break;
    }
  }

  const editionMatch = cleaned.match(
    /(人教[AB]?版|部编版|统编版|苏教版|北师大版|沪教版|浙教版|外研版|鲁科版|粤教版|校本版)/,
  );
  if (editionMatch) {
    editionName = editionMatch[1];
  }

  return {
    titleZh: cleaned || "校本自建教材",
    stage,
    gradeLevel,
    semester,
    subjectCode,
    editionName,
  };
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
  const [dragActive, setDragActive] = useState(false);
  const [metadataExpanded, setMetadataExpanded] = useState(false);
  const [advancedOcrExpanded, setAdvancedOcrExpanded] = useState(false);
  const [autoPrefillNotice, setAutoPrefillNotice] = useState<string | null>(null);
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
    if (!open) {
      ocrAbortRef.current?.abort();
      ocrAbortRef.current = null;
    }
  }, [open]);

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
    setDragActive(false);
    setMetadataExpanded(false);
    setAdvancedOcrExpanded(false);
    setAutoPrefillNotice(null);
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

  const applySelectedPdfFile = (file: File | null) => {
    setSelectedFile(file);
    if (!file) {
      setAutoPrefillNotice(null);
      return;
    }
    const inferred = inferTextbookMetadataFromFilename(file.name);
    if (!titleZh.trim()) {
      setTitleZh(inferred.titleZh);
    }
    if (inferred.stage) {
      setStage(inferred.stage);
      const validGrades = STAGE_GRADE_OPTIONS[inferred.stage];
      if (inferred.gradeLevel && validGrades.some((g) => g.value === inferred.gradeLevel)) {
        setGradeLevel(inferred.gradeLevel);
      } else {
        setGradeLevel(validGrades[0].value);
      }
      const validSems = SEMESTER_OPTIONS_BY_STAGE[inferred.stage];
      if (inferred.semester && validSems.includes(inferred.semester)) {
        setSemester(inferred.semester);
      } else {
        setSemester(validSems[0]);
      }
    } else {
      if (inferred.gradeLevel) setGradeLevel(inferred.gradeLevel);
      if (inferred.semester) setSemester(inferred.semester);
    }
    if (inferred.subjectCode) {
      setSubjectCode(inferred.subjectCode);
    }
    if (inferred.editionName) {
      setEditionName(inferred.editionName);
    }

    const subjLabel =
      SUBJECT_OPTIONS.find((s) => s.code === (inferred.subjectCode ?? subjectCode))?.label ?? "学科";
    setAutoPrefillNotice(`已根据文件名自动预填：${inferred.titleZh} · ${subjLabel}`);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    applySelectedPdfFile(file);
  };

  const handleFileDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    const file = e.dataTransfer?.files?.[0] ?? null;
    if (!file) return;
    if (file.type && file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      toast.error("请拖入 PDF 格式的教材文件");
      return;
    }
    applySelectedPdfFile(file);
  };

  const handleStartBackgroundAsyncOcr = () => {
    if (!createdBook) return;
    const bookSnapshot = createdBook;
    const docId = parseMeta.documentId;
    const pdfUrl = parseMeta.pdfUrl;
    const pageCount = Math.max(1, parseMeta.pageCount);
    const tocPageLimit = Math.min(10, pageCount);
    const targetPages = Array.from({ length: tocPageLimit }, (_, idx) => idx + 1);

    completedRef.current = true;
    onCreated?.(bookSnapshot);
    resetWizard();
    onOpenChange(false);

    if (!docId || !pdfUrl) {
      toast.success(`《${bookSnapshot.titleZh}》已入库，可随时在目录侧栏补充章节`);
      return;
    }

    toast.info(
      `《${bookSnapshot.titleZh}》已转入后台异步 OCR 与目录提取（前 ${tocPageLimit} 页），完成后自动同步目录`,
    );

    // Fire-and-forget background async OCR task decoupled from modal lifecycle
    void (async () => {
      try {
        const result = await runBatchOcrPages({
          pageNumbers: targetPages,
          concurrency: 2,
          pageTimeoutMs: 45_000,
          renderPage: async (pageNumber) => renderPdfPageToImageDataUrl(pdfUrl, pageNumber, 1.4),
          submitOcr: async (pageNumber, imageDataUrl, signal) =>
            submitDocumentOcrPageLightApi(docId, { pageNumber, imageDataUrl }, signal),
        });
        if (result.visionNotConfigured) {
          toast.warning(`《${bookSnapshot.titleZh}》未配置视觉模型，可直接在书架目录侧栏微调章节`);
          return;
        }
        const extracted = extractOutlineDraftsFromOcrPages(result.pages, pageCount);
        if (extracted.length > 0) {
          await updateTextbookChaptersApi(bookSnapshot.id, { chapters: extracted });
          toast.success(
            `《${bookSnapshot.titleZh}》后台 OCR 完成，已自动同步 ${extracted.length} 个章节目录`,
          );
        } else if (result.succeeded > 0) {
          toast.success(
            `《${bookSnapshot.titleZh}》后台已完成 ${result.succeeded} 页正文 OCR 入库`,
          );
        }
      } catch {
        toast.warning(`《${bookSnapshot.titleZh}》后台 OCR 未完全完成，可稍后在阅读器按页补识`);
      }
    })();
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
        className="flex max-h-[88vh] flex-col overflow-hidden sm:max-w-2xl"
        data-testid="custom-textbook-wizard-dialog"
      >
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-center gap-2 font-hand text-xl text-ink">
            <BookPlus className="size-5 text-ink-you" />
            <span>上传校本 PDF 新建教材</span>
          </DialogTitle>
          <DialogDescription>
            支持小学、初中、高中全学段独立建书，一键分发绑定至所带班级，自动识别章节目录并支持扫描版 PDF 视觉识别。
          </DialogDescription>
        </DialogHeader>

        <ScrollCueContainer
          direction="vertical"
          showScrollButtons={false}
          className="min-h-0 flex-1"
          viewportClassName="space-y-4 pr-0.5"
        >
        {/* 步骤指示条 */}
        <div className="flex items-center gap-2 text-xs">
          <Badge variant={step === 1 ? "default" : "secondary"}>
            1. 拖入 PDF 并核对预填信息
          </Badge>
          <Separator className="flex-1" />
          <Badge variant={step === 2 ? "default" : "outline"}>
            2. 目录预览与异步识别
          </Badge>
        </div>

        {step === 1 ? (
          <form onSubmit={(e) => void handleCreateAndParse(e)} className="space-y-4">
            {/* 第一步核心：先拖入/选择 PDF 文件 */}
            <div
              role="region"
              aria-label="PDF 拖拽上传区"
              data-testid="custom-tb-dropzone"
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handleFileDrop}
              className={`rounded-sm border-2 border-dashed p-5 text-center transition-colors ${
                dragActive
                  ? "border-ink-you bg-paper-shade/60"
                  : "border-line bg-paper-shade/30 hover:border-ink-you/70"
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="application/pdf"
                className="hidden"
                onChange={handleFileChange}
              />
              <div className="flex flex-col items-center gap-2">
                <FileUp className="size-7 text-ink-you" />
                <div className="space-y-0.5 text-xs">
                  <p className="font-hand text-base font-bold text-ink">
                    {selectedFile ? selectedFile.name : "拖入校本 PDF 教材，或点击选择文件"}
                  </p>
                  <p className="text-ink-muted">
                    {selectedFile
                      ? `文件大小约 ${Math.max(1, Math.round(selectedFile.size / 1024))} KB · 已自动解析文件名并预填下方信息`
                      : "系统将自动解析书名、学段、年级、册次与学科，文字版自动提取书签目录，扫描版支持后台异步 OCR"}
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant={selectedFile ? "outline" : "default"}
                  data-testid="custom-tb-pick-pdf-btn"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <FileUp className="size-4" />
                  <span>{selectedFile ? "更换 PDF 文件" : "选择 PDF 文件"}</span>
                </Button>
              </div>
            </div>

            {autoPrefillNotice ? (
              <p
                className="flex items-center gap-1.5 rounded-sm border border-line-soft bg-paper-shade/40 px-3 py-1.5 text-xs text-ink-soft"
                data-testid="custom-tb-auto-prefill-notice"
              >
                <Sparkles className="size-3.5 shrink-0 text-marker" />
                <span>{autoPrefillNotice}</span>
              </p>
            ) : null}

            {/* 折叠摘要核对区：默认仅展示书名与一行元数据摘要徽标 */}
            <Paper
              stock="slip"
              seed="custom-tb-metadata-summary"
              className="space-y-3 p-3.5"
              data-testid="custom-tb-metadata-summary"
            >
              <div className="space-y-1.5">
                <Label htmlFor="custom-tb-title">教材书名（自动预填，可轻改）</Label>
                <Input
                  id="custom-tb-title"
                  value={titleZh}
                  onChange={(e) => setTitleZh(e.target.value)}
                  placeholder="拖入 PDF 自动预填，或手动输入书名..."
                  required
                />
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline">
                      {stage === "elementary" ? "小学" : stage === "middle" ? "初中" : "高中"}
                    </Badge>
                    <Badge variant="outline">
                      {STAGE_GRADE_OPTIONS[stage].find((g) => g.value === gradeLevel)?.label ??
                        `${gradeLevel}年级`}
                    </Badge>
                    <Badge variant="outline">{semester}</Badge>
                    <Badge variant="secondary">
                      {SUBJECT_OPTIONS.find((s) => s.code === subjectCode)?.label ?? subjectCode}
                    </Badge>
                    {classes.length > 0 && selectedClassIds.length > 0 ? (
                      <Badge variant="secondary">已绑 {selectedClassIds.length} 班</Badge>
                    ) : null}
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    aria-expanded={metadataExpanded}
                    data-testid="custom-tb-toggle-metadata-btn"
                    onClick={() => setMetadataExpanded((prev) => !prev)}
                  >
                    <span>{metadataExpanded ? "收起详细元数据" : "核对/修改学段与班级"}</span>
                    {metadataExpanded ? (
                      <ChevronUp className="size-3.5" />
                    ) : (
                      <ChevronDown className="size-3.5" />
                    )}
                  </Button>
                </div>

                {metadataExpanded ? (
                  <div className="mt-3 space-y-3 border-t border-line-soft pt-3">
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
                    <div
                      className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/25 p-3"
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
                    </div>
                  ) : null}
                  </div>
                ) : null}
              </div>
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
            {/* 扫描件 / 无目录 PDF：默认支持后台异步 OCR 立即关闭弹窗，高级选项折叠 */}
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
                      <span>检测到扫描版 / 无目录 PDF（共 {parseMeta.pageCount} 页）</span>
                    </p>
                    <p className="text-ink-muted">
                      推荐提交后台异步 OCR 与目录提取任务，立即关闭弹窗继续其他工作，识别完成后自动同步目录并支持原位微调。
                    </p>
                  </div>
                  <Badge variant="outline">
                    {parseMeta.parseStatus === "needs_ocr" ? "待后台 OCR" : "单章兜底"}
                  </Badge>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={ocrMode !== "idle"}
                    data-testid="custom-tb-async-ocr-btn"
                    onClick={handleStartBackgroundAsyncOcr}
                  >
                    <Sparkles className="size-3.5" />
                    <span>提交后台异步 OCR 并关闭弹窗</span>
                  </Button>

                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    onClick={() => setAdvancedOcrExpanded((v) => !v)}
                  >
                    <span>{advancedOcrExpanded ? "收起弹窗内识别选项" : "高级：在弹窗内立即识别"}</span>
                    {advancedOcrExpanded ? (
                      <ChevronUp className="size-3.5" />
                    ) : (
                      <ChevronDown className="size-3.5" />
                    )}
                  </Button>
                </div>

                {advancedOcrExpanded ? (
                  <div className="space-y-2.5 border-t border-line-soft pt-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/30 p-2.5">
                      <div className="space-y-0.5">
                        <p className="font-medium text-ink">
                          1. 视觉识别前部目录（前 {Math.min(10, parseMeta.pageCount)} 页）
                        </p>
                        <p className="text-ink-muted">限流并发 ≤ 2 页渲染并回填章节列表。</p>
                      </div>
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

                    <div className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/30 p-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-medium text-ink">2. 分批 OCR 写入正文切片</p>
                        {ocrIngestedCount > 0 ? (
                          <Badge variant="secondary">已入库 {ocrIngestedCount} 页</Badge>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-ink-muted">页码：第</span>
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
                        <span className="text-ink-muted">页（本次 {selectedRangePages} 页）</span>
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
                    </div>
                  </div>
                ) : null}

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
                  <span>加章</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => handleAddChapterRow("section")}
                >
                  <Plus className="size-3.5" />
                  <span>加节</span>
                </Button>
              </div>
            </Paper>

            {/* 轻量目录列表原位编辑（取代 5 列手工章节表格） */}
            <ScrollCueContainer
              direction="vertical"
              viewportClassName="max-h-72 space-y-1.5 pr-1"
              data-testid="custom-tb-chapter-list"
            >
              {chapterDrafts.map((ch, idx) => (
                <div
                  key={ch.id ?? `draft-${idx}`}
                  className={`flex items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/30 px-2.5 py-1.5 ${
                    ch.nodeType === "section" ? "ml-5" : ""
                  }`}
                >
                  <button
                    type="button"
                    title="点击切换章/节层级"
                    aria-label={`切换章节层级 ${idx + 1}`}
                    onClick={() =>
                      handleChapterFieldChange(idx, {
                        nodeType: ch.nodeType === "unit" ? "section" : "unit",
                      })
                    }
                    className="shrink-0 rounded-sm transition-transform active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-ink-you focus-visible:outline-none"
                  >
                    <Badge variant={ch.nodeType === "unit" ? "default" : "outline"} className="text-xs">
                      {ch.nodeType === "unit" ? "章" : "节"}
                    </Badge>
                  </button>
                  <Input
                    className="h-8 min-w-0 flex-1 text-xs"
                    value={ch.titleZh}
                    onChange={(e) => handleChapterFieldChange(idx, { titleZh: e.target.value })}
                    placeholder={ch.code ? `${ch.code} 章节标题` : "输入章节标题..."}
                    aria-label={`章节标题 ${idx + 1}`}
                  />
                  <div className="flex shrink-0 items-center gap-1 text-xs text-ink-muted">
                    <span>P.</span>
                    <Input
                      type="number"
                      min={1}
                      className="h-7 w-14 px-1 text-center text-xs"
                      value={ch.startPage ?? 1}
                      onChange={(e) =>
                        handleChapterFieldChange(idx, {
                          startPage: Math.max(1, Number.parseInt(e.target.value, 10) || 1),
                        })
                      }
                      aria-label={`起始页 ${idx + 1}`}
                    />
                    <span>-</span>
                    <Input
                      type="number"
                      min={1}
                      className="h-7 w-14 px-1 text-center text-xs"
                      value={ch.endPage ?? ch.startPage ?? 1}
                      onChange={(e) =>
                        handleChapterFieldChange(idx, {
                          endPage: Math.max(1, Number.parseInt(e.target.value, 10) || 1),
                        })
                      }
                      aria-label={`结束页 ${idx + 1}`}
                    />
                  </div>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-7 shrink-0"
                    aria-label={`删除章节 ${idx + 1}`}
                    onClick={() => handleRemoveChapterRow(idx)}
                  >
                    <Trash2 className="size-3.5 text-red" />
                  </Button>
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
        </ScrollCueContainer>
      </DialogContent>
    </Dialog>
  );
}
