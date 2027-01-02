import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  BookMarked,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Edit3,
  FileText,
  FileUp,
  Lightbulb,
  ListTree,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  Plus,
  ScanText,
  Target,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type {
  AnnotationColor,
  ChapterProgressStatus,
  K12Stage,
  Locale,
  StudentChapterProgressItem,
  TextbookAnnotationItem,
  TextbookChapterNode,
  TextbookProgressResponse,
  TextbookSummary,
  UserRole,
  WorkbenchTextbookItem,
} from "@shared/types";
import { useI18n } from "@/i18n/context";
import {
  addWorkbenchTextbooks,
  createDocumentAnnotationApi,
  deleteDocumentAnnotationApi,
  fetchStudentTextbookProgress,
  fetchTextbookDetail,
  fetchTextbooks,
  fetchWorkbenchTextbooks,
  registerAndParseDocumentApi,
  removeWorkbenchTextbook,
  updateDocumentAnnotationApi,
  updateStudentChapterProgress,
  uploadStorageFile,
} from "@/api";
import {
  fetchDocumentChunksApi,
  isAbortError,
  mergeChunksIntoPageCache,
  mergeOcrResponseIntoPageCache,
  openBuiltinTextbookReaderLightApi,
  submitDocumentOcrPageLightApi,
  type DocumentOcrPageLightResponse,
  type LightweightDocumentDetailResponse,
  type PageChunkCache,
} from "@/lib/textbook-chunks-api";
import {
  useGlobalAssistantExamLocked,
  useGlobalAssistantState,
  useRegisterAssistantContext,
} from "@/features/agent/GlobalAssistantContext";
import type { PendingEntityFocus } from "@/lib/agent-store";
import { getScrollBehavior } from "@/lib/scroll-behavior";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
  IndexCard,
  IndexCardContent,
  IndexCardFooter,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import {
  StickyNote,
  StickyNoteContent,
  StickyNoteFooter,
  StickyNoteTitle,
} from "@/components/ui/sticky-note";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  useRoleSandboxWriteGuard,
  WorkbenchSectionSkeleton,
} from "@/features/shared/workbench-primitives";
import { InAppDocumentPreviewDialog } from "@/features/shared/InAppDocumentPreviewDialog";
import type {
  PdfAnnotationHighlightInput,
  PdfPaperTint,
} from "@/features/shared/document-preview-utils";
import type { PdfTextSelectionPayload } from "@/features/shared/InAppPdfViewer";
import type { TutorLaunchContext } from "./shared";
import {
  TextbookInlineAnalysisCard,
  type TextbookInlineExternalAction,
} from "./TextbookInlineAnalysisCard";
import {
  buildHighlightedTextSegments,
  buildTextbookAssistantContext,
  canTriggerTextbookPageOcr,
  isBuiltinTextbookR2Key,
  resolveDefaultTextbookReaderMode,
  resolveTextbookPdfUrl,
  shouldOpenTextbookPdfReader,
  type TextbookReaderViewMode,
} from "./textbook-reader-utils";

const LazyInAppPdfViewer = lazy(() => import("@/features/shared/InAppPdfViewer"));

const PAPER_TINT_OPTIONS: Array<{
  value: PdfPaperTint;
  label: string;
  dotClass: string;
}> = [
  {
    value: "warm-charcoal",
    label: "护眼暖炭",
    dotClass: "bg-amber-400",
  },
  {
    value: "eye-care-cream",
    label: "护眼米黄",
    dotClass: "bg-amber-200 border border-amber-500/60",
  },
  {
    value: "original",
    label: "原纸原色",
    dotClass: "bg-white border border-stone-400",
  },
];

function isDarkThemeDocument(): boolean {
  if (typeof document === "undefined") return false;
  const root = document.documentElement;
  if (!root) return false;
  return Boolean(
    root.classList?.contains?.("dark") ||
      (typeof root.getAttribute === "function" && root.getAttribute("data-theme") === "dark"),
  );
}

export interface StudentTextbooksViewProps {
  userRole?: UserRole;
  currentUserId?: string | null;
  isExamLocked?: boolean;
  studentGradeLevel?: number | null;
  onLaunchTutor?: (ctx?: TutorLaunchContext) => void;
  pendingEntityFocus?: PendingEntityFocus | null;
  onClearEntityFocus?: () => void;
}

export function getTextbookSemesterStampText(
  semester?: string | null,
  locale: Locale = "zh-CN",
): string {
  const isEn = locale === "en";
  if (semester?.includes("上")) return isEn ? "TERM 1" : "上册";
  if (semester?.includes("下")) return isEn ? "TERM 2" : "下册";
  return isEn ? "BOOK" : "全一册";
}

export function resolveStageFromGradeLevel(gradeLevel?: number | null): K12Stage | "all" {
  if (typeof gradeLevel !== "number" || !Number.isFinite(gradeLevel) || gradeLevel < 1 || gradeLevel > 12) {
    return "all";
  }
  if (gradeLevel <= 6) return "elementary";
  if (gradeLevel <= 9) return "middle";
  return "high";
}

const ANNOTATION_COLOR_MAP: Record<AnnotationColor, "yellow" | "green" | "blue" | "pink"> = {
  yellow: "yellow",
  green: "green",
  blue: "blue",
  pink: "pink",
};

const HIGHLIGHT_MARK_CLASS_MAP: Record<"yellow" | "green" | "blue" | "pink", string> = {
  yellow:
    "bg-amber-200/80 text-ink hover:bg-amber-300/85 ring-amber-400/70 dark:bg-amber-900/65 dark:hover:bg-amber-800/75 dark:ring-amber-500/60",
  green:
    "bg-emerald-200/75 text-ink hover:bg-emerald-300/85 ring-emerald-400/70 dark:bg-emerald-900/60 dark:hover:bg-emerald-800/70 dark:ring-emerald-500/60",
  blue:
    "bg-sky-200/75 text-ink hover:bg-sky-300/85 ring-sky-400/70 dark:bg-sky-900/60 dark:hover:bg-sky-800/70 dark:ring-sky-500/60",
  pink:
    "bg-rose-200/75 text-ink hover:bg-rose-300/85 ring-rose-400/70 dark:bg-rose-900/60 dark:hover:bg-rose-800/70 dark:ring-rose-500/60",
};

const HIGHLIGHT_SWATCH_OPTIONS: Array<{
  color: AnnotationColor;
  label: string;
  swatchClass: string;
}> = [
  {
    color: "yellow",
    label: "暖黄高亮",
    swatchClass: "bg-amber-300 border-amber-500 dark:bg-amber-500 dark:border-amber-300",
  },
  {
    color: "green",
    label: "青绿高亮",
    swatchClass: "bg-emerald-300 border-emerald-500 dark:bg-emerald-500 dark:border-emerald-300",
  },
  {
    color: "blue",
    label: "天蓝高亮",
    swatchClass: "bg-sky-300 border-sky-500 dark:bg-sky-500 dark:border-sky-300",
  },
  {
    color: "pink",
    label: "浅粉高亮",
    swatchClass: "bg-rose-300 border-rose-500 dark:bg-rose-500 dark:border-rose-300",
  },
];

export const TEXTBOOK_RESUME_STORAGE_KEY = "trieduos:student:textbook-resume:v1";

export function buildTextbookResumeStorageKey(userId?: string | null): string | null {
  const normalizedUserId = userId?.trim();
  if (!normalizedUserId) return null;
  return `${TEXTBOOK_RESUME_STORAGE_KEY}:${normalizedUserId}`;
}

export interface TextbookResumeState {
  lastPage: number;
  totalPages: number;
  chapterTitle?: string;
  updatedAt: string;
}

export function readTextbookResumeMap(
  userId?: string | null,
): Record<string, TextbookResumeState> {
  if (typeof window === "undefined" || !window.localStorage) return {};
  const key = buildTextbookResumeStorageKey(userId);
  if (!key) return {};
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, TextbookResumeState>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function saveTextbookResumeState(
  bookId: string,
  state: TextbookResumeState,
  userId?: string | null,
): void {
  if (typeof window === "undefined" || !window.localStorage || !bookId) return;
  const key = buildTextbookResumeStorageKey(userId);
  if (!key) return;
  try {
    const prev = readTextbookResumeMap(userId);
    prev[bookId] = state;
    window.localStorage.setItem(key, JSON.stringify(prev));
  } catch {
    // Ignore quota or storage restriction errors
  }
}

export interface ComputedTextbookShelfProgress {
  started: boolean;
  percent: number;
  chapterLabel: string;
  statusLabel: string;
}

export function computeTextbookShelfProgress(
  book: TextbookSummary,
  serverSummary?: TextbookProgressResponse["summary"] | null,
  resumeState?: TextbookResumeState | null,
): ComputedTextbookShelfProgress {
  const realChapterCount = serverSummary?.totalChapters || book.chapterCount || 0;
  const chapterLabel =
    realChapterCount > 0 ? `共 ${realChapterCount} 个章节目录` : "章节目录待同步";

  const masteredCount = serverSummary?.masteredCount ?? 0;
  const inProgressCount = serverSummary?.inProgressCount ?? 0;
  const serverPercent = Math.max(0, Math.min(100, Math.round(serverSummary?.completionPercent ?? 0)));
  const hasServerProgress = masteredCount > 0 || inProgressCount > 0 || serverPercent > 0;

  const lastPage = resumeState?.lastPage ?? 0;
  const totalPages = Math.max(1, resumeState?.totalPages ?? 1);
  const hasLocalResume = lastPage >= 1 && Boolean(resumeState?.updatedAt);
  const pagePercent = hasLocalResume
    ? Math.max(1, Math.min(100, Math.round((lastPage / totalPages) * 100)))
    : 0;

  if (!hasServerProgress && !hasLocalResume) {
    return {
      started: false,
      percent: 0,
      chapterLabel,
      statusLabel: "尚未开始",
    };
  }

  const percent = Math.max(serverPercent, pagePercent);
  const statusLabel = hasLocalResume
    ? `续读至第 ${lastPage} / ${totalPages} 页`
    : `已学习 ${masteredCount + inProgressCount} / ${Math.max(1, realChapterCount)} 节`;

  return {
    started: true,
    percent,
    chapterLabel,
    statusLabel,
  };
}

function flattenChapters(nodes: TextbookChapterNode[]): TextbookChapterNode[] {
  const result: TextbookChapterNode[] = [];
  for (const n of nodes) {
    result.push(n);
    if (n.children?.length) {
      result.push(...flattenChapters(n.children));
    }
  }
  return result;
}

export function StudentTextbooksView({
  userRole = "student",
  currentUserId = null,
  isExamLocked = false,
  studentGradeLevel = null,
  pendingEntityFocus,
  onClearEntityFocus,
}: StudentTextbooksViewProps) {
  const { locale } = useI18n();
  const { guardWrite } = useRoleSandboxWriteGuard("学生");
  const globalExamLocked = useGlobalAssistantExamLocked();
  const assistantState = useGlobalAssistantState();
  const effectiveExamLocked = Boolean(isExamLocked || globalExamLocked);
  const effectiveUserId = currentUserId ?? assistantState.context.userId ?? null;
  const [loading, setLoading] = useState(true);
  const [shelfItems, setShelfItems] = useState<WorkbenchTextbookItem[]>([]);
  const [shelfProgressMap, setShelfProgressMap] = useState<
    Record<string, TextbookProgressResponse["summary"]>
  >({});
  const [resumeMap, setResumeMap] = useState<Record<string, TextbookResumeState>>(() =>
    readTextbookResumeMap(effectiveUserId),
  );
  const [subjectTab, setSubjectTab] = useState("all");

  useEffect(() => {
    setResumeMap(readTextbookResumeMap(effectiveUserId));
  }, [effectiveUserId]);

  // Add textbook Dialog
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [catalogBooks, setCatalogBooks] = useState<TextbookSummary[]>([]);
  const [catalogQuery, setCatalogQuery] = useState("");
  const [catalogStage, setCatalogStage] = useState<string>("all");
  const [catalogGrade, setCatalogGrade] = useState<string>("all");
  const [catalogSemester, setCatalogSemester] = useState<string>("all");
  const [catalogVisibleCount, setCatalogVisibleCount] = useState(20);
  const [uploadingPdf, setUploadingPdf] = useState(false);
  const [pdfDropActive, setPdfDropActive] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  // Active PDF Reader state
  const [activeBook, setActiveBook] = useState<TextbookSummary | null>(null);
  const [readerLoading, setReaderLoading] = useState(false);
  const [chapters, setChapters] = useState<TextbookChapterNode[]>([]);
  const [chapterProgress, setChapterProgress] = useState<
    Record<string, StudentChapterProgressItem>
  >({});
  const [docDetail, setDocDetail] = useState<LightweightDocumentDetailResponse | null>(null);
  const [annotations, setAnnotations] = useState<TextbookAnnotationItem[]>([]);
  const [pageChunkCache, setPageChunkCache] = useState<PageChunkCache>({});
  const [chunkLoadingPage, setChunkLoadingPage] = useState<number | null>(null);
  const [ocrLoadingPage, setOcrLoadingPage] = useState<number | null>(null);
  const [focusedAnnotationId, setFocusedAnnotationId] = useState<string | null>(null);
  const readerAbortRef = useRef<AbortController | null>(null);
  const chunkAbortRef = useRef<AbortController | null>(null);
  const ocrAbortRef = useRef<AbortController | null>(null);
  const pageChunkCacheRef = useRef<PageChunkCache>({});
  const annotationCardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    pageChunkCacheRef.current = pageChunkCache;
  }, [pageChunkCache]);

  const abortPendingReaderOpen = useCallback(() => {
    if (readerAbortRef.current) {
      readerAbortRef.current.abort();
      readerAbortRef.current = null;
    }
  }, []);

  const abortPendingChunkFetch = useCallback(() => {
    if (chunkAbortRef.current) {
      chunkAbortRef.current.abort();
      chunkAbortRef.current = null;
    }
  }, []);

  const abortPendingOcrFetch = useCallback(() => {
    if (ocrAbortRef.current) {
      ocrAbortRef.current.abort();
      ocrAbortRef.current = null;
    }
    setOcrLoadingPage(null);
  }, []);

  const abortAllReaderRequests = useCallback(() => {
    abortPendingReaderOpen();
    abortPendingChunkFetch();
    abortPendingOcrFetch();
  }, [abortPendingChunkFetch, abortPendingOcrFetch, abortPendingReaderOpen]);

  useEffect(() => {
    return () => {
      abortAllReaderRequests();
    };
  }, [abortAllReaderRequests]);

  // Reader toolbar state
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [zoom, setZoom] = useState(100);
  const [readerMode, setReaderMode] = useState<TextbookReaderViewMode>("text");
  const [pdfTotalPages, setPdfTotalPages] = useState<number | null>(null);
  const [paperTint, setPaperTint] = useState<PdfPaperTint>(() =>
    isDarkThemeDocument() ? "warm-charcoal" : "original",
  );
  const userOverrodeTintRef = useRef(false);
  const pdfCanvasCaptureRef = useRef<(() => string | null) | null>(null);
  const [tocOpen, setTocOpen] = useState(false);
  const [pdfDialogOpen, setPdfDialogOpen] = useState(false);

  // Sync default PDF paper tint with dark/light theme changes unless manually overridden
  useEffect(() => {
    if (
      typeof document === "undefined" ||
      !document.documentElement ||
      typeof MutationObserver === "undefined"
    ) {
      return;
    }
    const syncTint = () => {
      if (userOverrodeTintRef.current) return;
      setPaperTint(isDarkThemeDocument() ? "warm-charcoal" : "original");
    };
    const observer = new MutationObserver(syncTint);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    });
    return () => observer.disconnect();
  }, []);
  const [notesTab, setNotesTab] = useState<"page" | "all">("page");
  const [noteComposerOpen, setNoteComposerOpen] = useState(false);
  const [editingAnnotation, setEditingAnnotation] = useState<TextbookAnnotationItem | null>(null);
  const [pendingAnalysisAction, setPendingAnalysisAction] =
    useState<TextbookInlineExternalAction | null>(null);
  const [selectedExcerpt, setSelectedExcerpt] = useState("");
  const [selectionPopover, setSelectionPopover] = useState<{
    text: string;
    top: number;
    left: number;
  } | null>(null);
  const pdfCanvasContainerRef = useRef<HTMLDivElement | null>(null);
  const noteComposerRef = useRef<HTMLDivElement | null>(null);
  const noteTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const analysisCardRef = useRef<HTMLDivElement | null>(null);

  // Add / edit annotation form (rendered non-blocking inside main canvas)
  const [noteContent, setNoteContent] = useState("");
  const [noteColor, setNoteColor] = useState<AnnotationColor>("yellow");
  const [savingNote, setSavingNote] = useState(false);

  const loadShelf = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchWorkbenchTextbooks();
      const items = res.items ?? [];
      setShelfItems(items);
      setResumeMap(readTextbookResumeMap(effectiveUserId));

      if (items.length > 0) {
        const progressResults = await Promise.allSettled(
          items.slice(0, 12).map(async (entry) => {
            const prog = await fetchStudentTextbookProgress(entry.textbook.id);
            return { bookId: entry.textbook.id, summary: prog?.summary };
          }),
        );
        const nextMap: Record<string, TextbookProgressResponse["summary"]> = {};
        for (const r of progressResults) {
          if (r.status === "fulfilled" && r.value.summary) {
            nextMap[r.value.bookId] = r.value.summary;
          }
        }
        if (Object.keys(nextMap).length > 0) {
          setShelfProgressMap((prev) => ({ ...prev, ...nextMap }));
        }
      }
    } catch {
      setShelfItems([]);
    } finally {
      setLoading(false);
    }
  }, [effectiveUserId]);

  useEffect(() => {
    void loadShelf();
  }, [loadShelf]);

  const loadCatalogBooks = useCallback(
    async (opts?: { stage?: string; grade?: string; semester?: string }) => {
      const targetStage = opts?.stage ?? catalogStage;
      const targetGrade = opts?.grade ?? catalogGrade;
      const targetSemester = opts?.semester ?? catalogSemester;
      try {
        const res = await fetchTextbooks({
          stage: targetStage !== "all" ? (targetStage as K12Stage) : undefined,
          grade: targetGrade !== "all" ? Number.parseInt(targetGrade, 10) : undefined,
          semester: targetSemester !== "all" ? targetSemester : undefined,
        });
        setCatalogBooks(res.textbooks ?? []);
      } catch {
        setCatalogBooks([]);
      }
    },
    [catalogStage, catalogGrade, catalogSemester],
  );

  const openAddDialog = async () => {
    const defaultStage = resolveStageFromGradeLevel(studentGradeLevel);
    const defaultGrade =
      typeof studentGradeLevel === "number" && studentGradeLevel >= 1 && studentGradeLevel <= 12
        ? String(studentGradeLevel)
        : "all";
    setCatalogStage(defaultStage);
    setCatalogGrade(defaultGrade);
    setCatalogSemester("all");
    setCatalogQuery("");
    setCatalogVisibleCount(20);
    setAddDialogOpen(true);
    await loadCatalogBooks({ stage: defaultStage, grade: defaultGrade, semester: "all" });
  };

  const handleAddToShelf = async (textbookId: string) => {
    if (!guardWrite("添加教材到书架")) return;
    try {
      await addWorkbenchTextbooks({ textbookId });
      toast.success("已将教材摆放到你的书架上");
      void loadShelf();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "添加教材失败");
    }
  };

  const handleRemoveFromShelf = async (textbookId: string) => {
    if (!guardWrite("从书架移除教材")) return;
    try {
      await removeWorkbenchTextbook(textbookId);
      setShelfItems((prev) => prev.filter((item) => item.textbook.id !== textbookId));
      toast.success("已从书架移除该教材");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "移除教材失败");
    }
  };

  const uploadCustomPdfFile = async (file: File) => {
    const isPdf =
      file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
    if (!isPdf) {
      toast.error("仅支持上传 PDF 格式的教材或复习讲义");
      return;
    }
    if (!guardWrite("上传个人 PDF 教材")) return;
    setUploadingPdf(true);
    try {
      const uploaded = await uploadStorageFile({
        file,
        category: "textbook-docs",
        scopeId: `student-tb-${Date.now()}`,
      });
      await registerAndParseDocumentApi({
        r2Key: uploaded.object.key,
        filename: file.name,
        mimeType: file.type || "application/pdf",
        fileSize: file.size,
        sourceType: "textbook",
      });
      toast.success(`已上传并解析教材文档：${file.name}`);
      setAddDialogOpen(false);
      void loadShelf();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "上传 PDF 失败");
    } finally {
      setUploadingPdf(false);
      if (uploadInputRef.current) uploadInputRef.current.value = "";
    }
  };

  const handleUploadCustomPdf = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await uploadCustomPdfFile(file);
  };

  const handleDropCustomPdf = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setPdfDropActive(false);
    if (uploadingPdf) return;
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    void uploadCustomPdfFile(file);
  };

  const handleOpenReader = async (
    book: TextbookSummary,
    options?: { initialPage?: number },
  ) => {
    abortAllReaderRequests();
    const controller = new AbortController();
    readerAbortRef.current = controller;

    const savedResume = readTextbookResumeMap(effectiveUserId)[book.id];
    const requestedPage =
      typeof options?.initialPage === "number" && options.initialPage > 0
        ? Math.floor(options.initialPage)
        : null;
    const initialPage =
      requestedPage ?? (savedResume && savedResume.lastPage > 1 ? savedResume.lastPage : 1);

    setActiveBook(book);
    setReaderLoading(true);
    setCurrentPage(initialPage);
    setPageInput(String(initialPage));
    setZoom(100);
    setPdfTotalPages(null);
    setReaderMode(resolveDefaultTextbookReaderMode(book.hasPdf === true));
    setNotesTab("page");
    setSelectedExcerpt("");
    setSelectionPopover(null);
    setNoteComposerOpen(false);
    setEditingAnnotation(null);
    setPendingAnalysisAction(null);
    setFocusedAnnotationId(null);
    setDocDetail(null);
    setAnnotations([]);
    setPageChunkCache({});
    pageChunkCacheRef.current = {};
    setChunkLoadingPage(null);

    try {
      const knownHasPdf = book.hasPdf === true;
      const [detailRes, progRes, initialReaderRes] = await Promise.allSettled([
        fetchTextbookDetail(book.id),
        fetchStudentTextbookProgress(book.id),
        knownHasPdf
          ? openBuiltinTextbookReaderLightApi(book.id, { includeChunks: false }, controller.signal)
          : Promise.resolve<LightweightDocumentDetailResponse | null>(null),
      ]);

      if (controller.signal.aborted) return;

      let detailHasPdf: boolean | undefined;
      if (detailRes.status === "fulfilled") {
        setChapters(detailRes.value.chapters ?? []);
        if (detailRes.value.textbook) {
          detailHasPdf = detailRes.value.textbook.hasPdf;
          setActiveBook(detailRes.value.textbook);
        }
      }
      if (progRes.status === "fulfilled") {
        setChapterProgress(progRes.value.chapters ?? {});
        if (progRes.value.summary) {
          setShelfProgressMap((prev) => ({ ...prev, [book.id]: progRes.value.summary }));
        }
      }

      let readerDetail: LightweightDocumentDetailResponse | null = null;
      if (knownHasPdf) {
        if (initialReaderRes.status === "fulfilled") {
          readerDetail = initialReaderRes.value;
        }
      } else if (
        book.hasPdf === undefined &&
        shouldOpenTextbookPdfReader(book.hasPdf, detailHasPdf)
      ) {
        try {
          readerDetail = await openBuiltinTextbookReaderLightApi(
            book.id,
            { includeChunks: false },
            controller.signal,
          );
        } catch (err) {
          if (controller.signal.aborted || isAbortError(err)) return;
          readerDetail = null;
        }
      }

      if (controller.signal.aborted) return;

      if (readerDetail) {
        setDocDetail(readerDetail);
        setAnnotations(readerDetail.annotations ?? []);
        if (readerDetail.chunks && readerDetail.chunks.length > 0) {
          const seeded = mergeChunksIntoPageCache({}, 1, readerDetail.chunks);
          pageChunkCacheRef.current = seeded;
          setPageChunkCache(seeded);
        }
      } else {
        setDocDetail(null);
        setAnnotations([]);
      }

      const resolvedHasPdf = Boolean(
        readerDetail?.pdfUrl ||
          readerDetail?.document?.pdfUrl ||
          readerDetail?.document?.id ||
          shouldOpenTextbookPdfReader(book.hasPdf, detailHasPdf),
      );
      setReaderMode(resolveDefaultTextbookReaderMode(resolvedHasPdf));
    } finally {
      if (readerAbortRef.current === controller) {
        readerAbortRef.current = null;
      }
      if (!controller.signal.aborted) {
        setReaderLoading(false);
      }
    }
  };

  // 元数据优先打开后，按当前页码懒加载对应分块，翻页时通过 AbortController 取消过期请求
  useEffect(() => {
    const docId = docDetail?.document?.id;
    if (!activeBook || !docId || readerLoading) {
      return;
    }
    if (Object.prototype.hasOwnProperty.call(pageChunkCacheRef.current, currentPage)) {
      return;
    }
    abortPendingChunkFetch();
    const controller = new AbortController();
    chunkAbortRef.current = controller;
    setChunkLoadingPage(currentPage);

    void fetchDocumentChunksApi(docId, { page: currentPage, limit: 10 }, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setPageChunkCache((prev) => {
          const updated = mergeChunksIntoPageCache(prev, currentPage, res.chunks ?? []);
          pageChunkCacheRef.current = updated;
          return updated;
        });
        if (typeof res.chunkCount === "number" && res.chunkCount > 0) {
          setDocDetail((prev) =>
            prev && (prev.chunkCount ?? 0) < res.chunkCount
              ? { ...prev, chunkCount: res.chunkCount }
              : prev,
          );
        }
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setPageChunkCache((prev) => {
          if (Object.prototype.hasOwnProperty.call(prev, currentPage)) return prev;
          const fallback = { ...prev, [currentPage]: null };
          pageChunkCacheRef.current = fallback;
          return fallback;
        });
      })
      .finally(() => {
        if (chunkAbortRef.current === controller) {
          chunkAbortRef.current = null;
        }
        setChunkLoadingPage((p) => (p === currentPage ? null : p));
      });
  }, [activeBook, docDetail?.document?.id, currentPage, readerLoading, abortPendingChunkFetch]);

  // 逐页 OCR 完成后增量写回当前页缓存与文档元数据，不重新拉取全本分块
  const applyOcrPageResponse = useCallback(
    (ocrRes: DocumentOcrPageLightResponse, targetPageOverride?: number) => {
      const targetPage = targetPageOverride ?? currentPage;
      setDocDetail((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          document: ocrRes.document ?? prev.document,
          chunkCount: ocrRes.chunkCount ?? prev.chunkCount,
        };
      });
      setPageChunkCache((prev) => {
        const updated = mergeOcrResponseIntoPageCache(prev, ocrRes, targetPage);
        pageChunkCacheRef.current = updated;
        return updated;
      });
    },
    [currentPage],
  );

  // 翻页时自动中止尚未完成的旧页 OCR 请求，防止旧页结果串写到新页
  useEffect(() => {
    abortPendingOcrFetch();
    setFocusedAnnotationId(null);
    setSelectionPopover(null);
  }, [currentPage, abortPendingOcrFetch]);

  const handleRunPageOcr = useCallback(async () => {
    const docId = docDetail?.document?.id;
    if (!docId) return;
    if (effectiveExamLocked) {
      toast.error("当前处于考试锁定模式，已暂停 OCR 文本补识");
      return;
    }
    if (!guardWrite("触发扫描页 OCR 补识")) return;

    const capturedFromRef = pdfCanvasCaptureRef.current?.() ?? null;
    const fallbackCanvas = pdfCanvasContainerRef.current?.querySelector<HTMLCanvasElement>(
      'canvas[data-testid="in-app-pdf-canvas"]',
    );
    let imageDataUrl = capturedFromRef;
    if (!imageDataUrl && fallbackCanvas && fallbackCanvas.width > 0 && fallbackCanvas.height > 0) {
      try {
        imageDataUrl = fallbackCanvas.toDataURL("image/jpeg", 0.9);
      } catch {
        imageDataUrl = null;
      }
    }
    if (!imageDataUrl) {
      if (readerMode !== "pdf") {
        setReaderMode("pdf");
      }
      toast.error("请先在「PDF 原页」加载当前页画面后，再点击 OCR 补识本页");
      return;
    }

    abortPendingOcrFetch();
    const controller = new AbortController();
    ocrAbortRef.current = controller;
    const targetPage = currentPage;
    setOcrLoadingPage(targetPage);

    try {
      const ocrRes = await submitDocumentOcrPageLightApi(
        docId,
        { pageNumber: targetPage, imageDataUrl },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      applyOcrPageResponse(ocrRes, targetPage);
      toast.success(`已完成第 ${targetPage} 页 OCR 文本补识`);
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) return;
      toast.error(err instanceof Error ? err.message : "单页 OCR 补识失败，请稍后重试");
    } finally {
      if (ocrAbortRef.current === controller) {
        ocrAbortRef.current = null;
      }
      setOcrLoadingPage((p) => (p === targetPage ? null : p));
    }
  }, [
    abortPendingOcrFetch,
    applyOcrPageResponse,
    currentPage,
    docDetail?.document?.id,
    effectiveExamLocked,
    guardWrite,
    readerMode,
  ]);

  const handleFocusAnnotation = useCallback((annotationId: string) => {
    setNotesTab("page");
    setFocusedAnnotationId(annotationId);
    if (typeof window !== "undefined") {
      window.requestAnimationFrame(() => {
        const node = annotationCardRefs.current[annotationId];
        node?.scrollIntoView({
          behavior: getScrollBehavior(node),
          block: "nearest",
        });
      });
    }
  }, []);

  const flatChapters = useMemo(() => flattenChapters(chapters), [chapters]);
  const totalPages = Math.max(
    1,
    pdfTotalPages ||
      docDetail?.document?.pageCount ||
      docDetail?.chunkCount ||
      docDetail?.chunks?.length ||
      flatChapters.length ||
      12,
  );

  const goToPage = (target: number) => {
    const clamped = Math.max(1, Math.min(totalPages, target));
    setCurrentPage(clamped);
    setPageInput(String(clamped));
  };

  // 消费来自 Agent 教材引用的细粒度深链聚焦（textbookId / chapterId / pageNumber）
  const lastConsumedFocusNonceRef = useRef<number | null>(null);
  const pendingChapterIdRef = useRef<string | null>(null);
  const handleOpenReaderRef = useRef(handleOpenReader);
  handleOpenReaderRef.current = handleOpenReader;

  useEffect(() => {
    if (!pendingEntityFocus || pendingEntityFocus.tab !== "textbooks") return;
    if (lastConsumedFocusNonceRef.current === pendingEntityFocus.nonce) return;

    const targetTextbookId = pendingEntityFocus.textbookId || pendingEntityFocus.documentId;
    const targetChapterId = pendingEntityFocus.chapterId;
    const targetPage =
      typeof pendingEntityFocus.pageNumber === "number" && pendingEntityFocus.pageNumber > 0
        ? Math.floor(pendingEntityFocus.pageNumber)
        : undefined;

    if (!targetTextbookId) {
      if (targetPage && activeBook) {
        const clamped = Math.max(1, Math.min(totalPages, targetPage));
        setCurrentPage(clamped);
        setPageInput(String(clamped));
      }
      lastConsumedFocusNonceRef.current = pendingEntityFocus.nonce;
      onClearEntityFocus?.();
      return;
    }

    if (loading && shelfItems.length === 0) return;

    lastConsumedFocusNonceRef.current = pendingEntityFocus.nonce;
    pendingChapterIdRef.current = targetPage ? null : (targetChapterId ?? null);

    if (activeBook?.id === targetTextbookId) {
      if (targetPage) {
        const clamped = Math.max(1, Math.min(totalPages, targetPage));
        setCurrentPage(clamped);
        setPageInput(String(clamped));
      } else if (targetChapterId) {
        const matched = flatChapters.find((c) => c.id === targetChapterId);
        if (matched?.startPage && matched.startPage > 0) {
          const clamped = Math.max(1, Math.min(totalPages, matched.startPage));
          setCurrentPage(clamped);
          setPageInput(String(clamped));
          pendingChapterIdRef.current = null;
        }
      }
      onClearEntityFocus?.();
      return;
    }

    const shelfMatch = shelfItems.find((item) => item.textbook.id === targetTextbookId)?.textbook;
    if (shelfMatch) {
      void handleOpenReaderRef.current(shelfMatch, { initialPage: targetPage });
      onClearEntityFocus?.();
      return;
    }

    void fetchTextbookDetail(targetTextbookId)
      .then((res) => {
        if (res.textbook) {
          void handleOpenReaderRef.current(res.textbook, { initialPage: targetPage });
        }
      })
      .catch(() => {})
      .finally(() => {
        onClearEntityFocus?.();
      });
  }, [
    pendingEntityFocus,
    loading,
    shelfItems,
    activeBook,
    flatChapters,
    totalPages,
    onClearEntityFocus,
  ]);

  useEffect(() => {
    const pendingChapterId = pendingChapterIdRef.current;
    if (!pendingChapterId || readerLoading || flatChapters.length === 0) return;
    const matched = flatChapters.find((c) => c.id === pendingChapterId);
    pendingChapterIdRef.current = null;
    if (matched?.startPage && matched.startPage > 0) {
      const clamped = Math.max(1, Math.min(totalPages, matched.startPage));
      setCurrentPage(clamped);
      setPageInput(String(clamped));
    }
  }, [flatChapters, readerLoading, totalPages]);

  // Persist real reading resume page whenever the reader is active
  useEffect(() => {
    if (!activeBook || readerLoading) return;
    const nextState: TextbookResumeState = {
      lastPage: Math.max(1, Math.min(totalPages, currentPage)),
      totalPages: Math.max(1, totalPages),
      updatedAt: new Date().toISOString(),
    };
    saveTextbookResumeState(activeBook.id, nextState, effectiveUserId);
    setResumeMap((prev) => ({ ...prev, [activeBook.id]: nextState }));
  }, [activeBook, currentPage, effectiveUserId, readerLoading, totalPages]);

  const handleToggleChapterBookmark = async (chapter: TextbookChapterNode) => {
    if (!activeBook) return;
    if (!guardWrite("更新章节书签与阅读进度")) return;
    const prev = chapterProgress[chapter.id];
    const nextBookmark = !prev?.isBookmarked;
    const nextStatus: ChapterProgressStatus = prev?.status ?? "in_progress";
    try {
      const res = await updateStudentChapterProgress(activeBook.id, chapter.id, {
        status: nextStatus,
        isBookmarked: nextBookmark,
      });
      setChapterProgress((map) => ({ ...map, [chapter.id]: res.progress }));
      toast.success(nextBookmark ? `已为「${chapter.titleZh}」贴上书签` : "已取消章节书签");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存书签失败");
    }
  };

  const submitAnnotation = async (params: {
    highlightText: string;
    noteContent: string;
    color: AnnotationColor;
    clearSidebarDraft?: boolean;
  }) => {
    const trimmedHighlight = params.highlightText.trim();
    const trimmedNote = params.noteContent.trim();
    if (!trimmedHighlight && !trimmedNote) {
      toast.error("请先划选正文或写下批注笔记内容");
      return false;
    }
    if (!guardWrite("添加教材高亮与批注")) return false;
    setSavingNote(true);
    try {
      const finalHighlight = trimmedHighlight || `第 ${currentPage} 页重点摘录`;
      const docId = docDetail?.document?.id;
      if (docId) {
        const res = await createDocumentAnnotationApi(docId, {
          pageNumber: currentPage,
          highlightText: finalHighlight,
          noteContent: trimmedNote,
          color: params.color,
        });
        setAnnotations((prev) => [res.annotation, ...prev]);
      } else {
        // Local optimistic note when textbook has no parsed document ID yet
        const now = new Date().toISOString();
        setAnnotations((prev) => [
          {
            id: `local-ann-${Date.now()}`,
            documentId: activeBook?.id ?? "local",
            schoolId: "",
            userId: "",
            pageNumber: currentPage,
            highlightText: finalHighlight,
            noteContent: trimmedNote,
            color: params.color,
            rect: null,
            createdAt: now,
            updatedAt: now,
          },
          ...prev,
        ]);
      }
      if (params.clearSidebarDraft) {
        setNoteContent("");
      }
      setSelectedExcerpt("");
      setSelectionPopover(null);
      toast.success(
        trimmedNote
          ? `已在第 ${currentPage} 页贴上批注便签`
          : `已在第 ${currentPage} 页完成荧光高亮`,
      );
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存批注失败");
      return false;
    } finally {
      setSavingNote(false);
    }
  };

  const focusInlineNoteComposer = () => {
    const focusNow = () => {
      const card = noteComposerRef.current;
      if (card && typeof card.scrollIntoView === "function") {
        card.scrollIntoView({ behavior: getScrollBehavior(card), block: "nearest" });
      }
      noteTextareaRef.current?.focus();
    };
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(focusNow);
    } else {
      focusNow();
    }
  };

  const openNewNoteComposer = (excerptOverride?: string) => {
    if (typeof excerptOverride === "string" && excerptOverride.trim()) {
      setSelectedExcerpt(excerptOverride.trim());
    }
    setEditingAnnotation(null);
    setNoteContent("");
    setNoteComposerOpen(true);
    setSelectionPopover(null);
    focusInlineNoteComposer();
  };

  const openEditNoteComposer = (ann: TextbookAnnotationItem) => {
    if (ann.pageNumber !== currentPage) {
      goToPage(ann.pageNumber);
    }
    setEditingAnnotation(ann);
    setNoteContent(ann.noteContent ?? "");
    setNoteColor(ann.color ?? "yellow");
    setNoteComposerOpen(true);
    setSelectionPopover(null);
    focusInlineNoteComposer();
  };

  const closeNoteComposer = () => {
    setNoteComposerOpen(false);
    setEditingAnnotation(null);
    setNoteContent("");
  };

  const handleSubmitNoteComposer = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (editingAnnotation) {
      const trimmedNote = noteContent.trim();
      if (!trimmedNote && !editingAnnotation.highlightText.trim()) {
        toast.error("便签内容与高亮摘录不能同时为空");
        return;
      }
      if (!guardWrite("编辑教材批注便签")) return;
      setSavingNote(true);
      try {
        const docId = docDetail?.document?.id;
        if (docId && !editingAnnotation.id.startsWith("local-ann-")) {
          const res = await updateDocumentAnnotationApi(docId, editingAnnotation.id, {
            noteContent: trimmedNote,
            color: noteColor,
          });
          setAnnotations((prev) =>
            prev.map((item) => (item.id === editingAnnotation.id ? res.annotation : item)),
          );
        } else {
          const now = new Date().toISOString();
          setAnnotations((prev) =>
            prev.map((item) =>
              item.id === editingAnnotation.id
                ? { ...item, noteContent: trimmedNote, color: noteColor, updatedAt: now }
                : item,
            ),
          );
        }
        closeNoteComposer();
        toast.success("已更新批注便签");
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "更新批注失败");
      } finally {
        setSavingNote(false);
      }
      return;
    }

    const ok = await submitAnnotation({
      highlightText: selectedExcerpt,
      noteContent,
      color: noteColor,
      clearSidebarDraft: true,
    });
    if (ok) {
      setNoteComposerOpen(false);
    }
  };

  const handleQuickHighlightFromSelection = async (color: AnnotationColor) => {
    const targetText = selectionPopover?.text || selectedExcerpt;
    if (!targetText.trim()) return;
    setNoteColor(color);
    await submitAnnotation({
      highlightText: targetText,
      noteContent: "",
      color,
    });
  };

  const handleSelectionAnalysisAction = (type: TextbookInlineExternalAction["type"]) => {
    const targetText = (selectionPopover?.text || selectedExcerpt).trim();
    if (targetText) {
      setSelectedExcerpt(targetText);
    }
    setSelectionPopover(null);
    setPendingAnalysisAction({
      type,
      nonce: Date.now(),
      excerpt: targetText || undefined,
    });
    const node = analysisCardRef.current;
    if (node && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ behavior: getScrollBehavior(node), block: "nearest" });
    }
  };

  const handleCaptureTextSelection = () => {
    if (typeof window === "undefined") return;
    const selection = window.getSelection?.();
    const sel = selection?.toString().trim() ?? "";
    if (!sel) {
      setSelectionPopover(null);
      return;
    }
    setSelectedExcerpt(sel);

    let top = 12;
    let left = 24;
    try {
      const containerEl = pdfCanvasContainerRef.current;
      const range =
        selection && typeof selection.rangeCount === "number" && selection.rangeCount > 0
          ? selection.getRangeAt(0)
          : null;
      if (containerEl && range && typeof range.getBoundingClientRect === "function") {
        const containerRect = containerEl.getBoundingClientRect();
        const rangeRect = range.getBoundingClientRect();
        if (rangeRect.width > 0 || rangeRect.height > 0) {
          top = Math.max(8, rangeRect.top - containerRect.top - 52);
          left = Math.max(
            12,
            Math.min(
              Math.max(12, containerRect.width - 320),
              rangeRect.left - containerRect.left,
            ),
          );
        }
      }
    } catch {
      // Fallback to default top-left placement inside canvas container
    }
    setSelectionPopover({ text: sel, top, left });
  };

  const handlePdfTextSelection = useCallback((payload: PdfTextSelectionPayload) => {
    const sel = payload.text.trim();
    if (!sel) {
      setSelectionPopover(null);
      return;
    }
    setSelectedExcerpt(sel);

    let top = 12;
    let left = 24;
    const containerEl = pdfCanvasContainerRef.current;
    if (containerEl && payload.clientRect) {
      const containerRect = containerEl.getBoundingClientRect();
      top = Math.max(8, payload.clientRect.top - containerRect.top - 52);
      left = Math.max(
        12,
        Math.min(
          Math.max(12, containerRect.width - 320),
          payload.clientRect.left - containerRect.left,
        ),
      );
    }
    setSelectionPopover({ text: sel, top, left });
  }, []);

  const handleEmbeddedPdfPageChange = useCallback((page: number, total: number) => {
    if (total > 0) {
      setPdfTotalPages(total);
    }
    if (page > 0) {
      setCurrentPage((prev) => (prev === page ? prev : page));
      setPageInput(String(page));
    }
  }, []);

  const handleCyclePaperTint = useCallback(() => {
    userOverrodeTintRef.current = true;
    setPaperTint((prev) => {
      const idx = PAPER_TINT_OPTIONS.findIndex((opt) => opt.value === prev);
      const nextOpt = PAPER_TINT_OPTIONS[(idx + 1) % PAPER_TINT_OPTIONS.length];
      return nextOpt?.value ?? "warm-charcoal";
    });
  }, []);

  const handleDeleteAnnotation = async (ann: TextbookAnnotationItem) => {
    if (!guardWrite("删除教材批注便签")) return;
    try {
      if (docDetail?.document?.id && !ann.id.startsWith("local-ann-")) {
        await deleteDocumentAnnotationApi(docDetail.document.id, ann.id);
      }
      setAnnotations((prev) => prev.filter((item) => item.id !== ann.id));
      setFocusedAnnotationId((prev) => (prev === ann.id ? null : prev));
      toast.success("已撕下该批注便签");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除批注失败");
    }
  };

  const pageAnnotations = useMemo(
    () => annotations.filter((a) => a.pageNumber === currentPage),
    [annotations, currentPage],
  );

  const pdfAnnotationHighlights = useMemo<PdfAnnotationHighlightInput[]>(
    () =>
      pageAnnotations
        .filter((ann) => Boolean(ann.highlightText?.trim()))
        .map((ann) => ({
          id: ann.id,
          highlightText: ann.highlightText,
          color: ANNOTATION_COLOR_MAP[ann.color] ?? "yellow",
        })),
    [pageAnnotations],
  );

  const activeChunk = useMemo(() => {
    if (Object.prototype.hasOwnProperty.call(pageChunkCache, currentPage)) {
      return pageChunkCache[currentPage] ?? null;
    }
    const chunks = docDetail?.chunks ?? [];
    return chunks.find((c) => c.pageNumber === currentPage) ?? null;
  }, [currentPage, docDetail?.chunks, pageChunkCache]);

  const activeChapter = useMemo(() => {
    return (
      flatChapters.find(
        (ch) =>
          typeof ch.startPage === "number" &&
          typeof ch.endPage === "number" &&
          currentPage >= ch.startPage &&
          currentPage <= ch.endPage,
      ) ?? flatChapters[Math.min(flatChapters.length - 1, currentPage - 1)]
    );
  }, [currentPage, flatChapters]);

  const subjects = useMemo(() => {
    const set = new Set<string>();
    for (const item of shelfItems) {
      if (item.textbook.subjectZh) set.add(item.textbook.subjectZh);
    }
    return Array.from(set);
  }, [shelfItems]);

  const filteredShelf = useMemo(() => {
    if (subjectTab === "all") return shelfItems;
    return shelfItems.filter((item) => item.textbook.subjectZh === subjectTab);
  }, [shelfItems, subjectTab]);

  const shelfBookIds = useMemo(
    () => new Set(shelfItems.map((item) => item.textbook.id)),
    [shelfItems],
  );

  const filteredCatalogBooks = useMemo(() => {
    const q = catalogQuery.trim().toLowerCase();
    if (!q) return catalogBooks;
    return catalogBooks.filter((b) =>
      `${b.titleZh} ${b.subjectZh} ${b.publisher}`.toLowerCase().includes(q),
    );
  }, [catalogBooks, catalogQuery]);

  // 向全局个人助手注册教材阅读器 / 书架上下文（scope="view"）
  const textbookAssistantContext = useMemo(
    () =>
      buildTextbookAssistantContext({
        activeBook,
        activeChapter,
        currentPage,
        totalPages,
        selectedExcerpt,
        shelfCount: shelfItems.length,
        subjectTab,
      }),
    [activeBook, activeChapter, currentPage, totalPages, selectedExcerpt, shelfItems.length, subjectTab],
  );
  useRegisterAssistantContext(textbookAssistantContext, "view");

  const renderHighlightedText = useCallback(
    (rawText: string) => {
      const segments = buildHighlightedTextSegments(rawText, pageAnnotations);
      return segments.map((seg, idx) => {
        if (!seg.annotationId || !seg.color) {
          return <span key={`plain-${idx}`}>{seg.text}</span>;
        }
        const mappedColor = ANNOTATION_COLOR_MAP[seg.color] ?? "yellow";
        const isFocused = focusedAnnotationId === seg.annotationId;
        return (
          <mark
            key={`hl-${seg.annotationId}-${idx}`}
            role="button"
            tabIndex={0}
            data-testid={`textbook-inline-highlight-${seg.annotationId}`}
            data-highlight-color={mappedColor}
            onClick={() => handleFocusAnnotation(seg.annotationId!)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                handleFocusAnnotation(seg.annotationId!);
              }
            }}
            className={`cursor-pointer rounded-xs px-0.5 transition-colors ${HIGHLIGHT_MARK_CLASS_MAP[mappedColor]} ${isFocused ? "ring-2 ring-offset-1" : ""}`}
            title="点击定位对应页边批注便签"
          >
            {seg.text}
          </mark>
        );
      });
    },
    [focusedAnnotationId, handleFocusAnnotation, pageAnnotations],
  );

  // =================== 无干扰 PDF 批注阅读器 ===================
  if (activeBook) {
    const resolvedPdfUrl = resolveTextbookPdfUrl(activeBook, docDetail);
    const hasEmbeddedPdf = Boolean(resolvedPdfUrl);
    const activeViewMode: TextbookReaderViewMode = hasEmbeddedPdf ? readerMode : "text";
    const isChapterReadingMode = !hasEmbeddedPdf;
    const isCurrentPageScanned = Boolean(docDetail?.document?.scannedPages?.includes(currentPage));
    const isBuiltinBookDoc = isBuiltinTextbookR2Key(docDetail?.document?.r2Key);
    const showPageOcrAction = canTriggerTextbookPageOcr({
      docDetail,
      currentPage,
      activeChunk,
      chunkLoadingPage,
      userRole,
      currentUserId: effectiveUserId,
      isExamLocked: effectiveExamLocked,
    });
    const isOcrRunning = ocrLoadingPage === currentPage;
    const activeTintOption =
      PAPER_TINT_OPTIONS.find((opt) => opt.value === paperTint) ?? PAPER_TINT_OPTIONS[0]!;
    const pageTextForCompanion =
      activeChunk?.content ||
      activeChapter?.learningObjectives ||
      `${activeBook.titleZh} 第 ${currentPage} 页`;

    return (
      <div className="flex flex-col gap-4" data-student-view="textbook-reader">
        {/* 顶部极简阅读工具条 */}
        <Paper
          stock="slip"
          edge="cut"
          tilt={false}
          seed="pdf-reader-toolbar"
          className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                abortAllReaderRequests();
                setNoteComposerOpen(false);
                setEditingAnnotation(null);
                setPendingAnalysisAction(null);
                setActiveBook(null);
              }}
            >
              <ArrowLeft className="size-4" />
              <span>返回书架</span>
            </Button>
            <Separator orientation="vertical" className="hidden h-5 sm:block" />
            <Button type="button" size="sm" variant="outline" onClick={() => setTocOpen(true)}>
              <ListTree className="size-4" />
              <span>章节目录</span>
            </Button>
            <span
              title={activeBook.titleZh}
              data-testid="textbook-reader-title"
              className="max-w-52 truncate font-hand text-base font-bold text-ink"
            >
              {activeBook.titleZh}
            </span>
            {hasEmbeddedPdf ? (
              <div
                role="group"
                aria-label="阅读模式切换"
                data-testid="textbook-reader-mode-toggle"
                className="inline-flex items-center rounded-sm border border-line-soft bg-paper-shade/60 p-0.5"
              >
                <button
                  type="button"
                  data-testid="textbook-mode-pdf-btn"
                  aria-pressed={activeViewMode === "pdf"}
                  onClick={() => {
                    setSelectionPopover(null);
                    setReaderMode("pdf");
                  }}
                  className={`rounded-xs px-2.5 py-1 text-xs font-medium transition-colors ${
                    activeViewMode === "pdf"
                      ? "bg-paper text-ink shadow-xs ring-1 ring-marker/40"
                      : "text-ink-muted hover:text-ink"
                  }`}
                >
                  PDF 原页
                </button>
                <button
                  type="button"
                  data-testid="textbook-mode-text-btn"
                  aria-pressed={activeViewMode === "text"}
                  onClick={() => {
                    setSelectionPopover(null);
                    setReaderMode("text");
                  }}
                  className={`rounded-xs px-2.5 py-1 text-xs font-medium transition-colors ${
                    activeViewMode === "text"
                      ? "bg-paper text-ink shadow-xs ring-1 ring-marker/40"
                      : "text-ink-muted hover:text-ink"
                  }`}
                >
                  文本精读
                </button>
              </div>
            ) : isChapterReadingMode ? (
              <Badge
                variant="secondary"
                data-testid="textbook-chapter-reading-mode-badge"
                className="text-xs"
              >
                章节精读模式
              </Badge>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="icon"
              variant="outline"
              aria-label="上一页"
              disabled={currentPage <= 1}
              onClick={() => goToPage(currentPage - 1)}
            >
              <ChevronLeft className="size-4" />
            </Button>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const parsed = Number.parseInt(pageInput, 10);
                if (!Number.isNaN(parsed)) goToPage(parsed);
              }}
              className="flex items-center gap-1"
            >
              <Input
                value={pageInput}
                onChange={(e) => setPageInput(e.target.value)}
                className="h-8 w-14 text-center text-xs"
                aria-label="当前页码"
              />
              <span className="text-xs text-ink-muted">/ {totalPages}</span>
            </form>
            <Button
              type="button"
              size="icon"
              variant="outline"
              aria-label="下一页"
              disabled={currentPage >= totalPages}
              onClick={() => goToPage(currentPage + 1)}
            >
              <ChevronRight className="size-4" />
            </Button>

            <Separator orientation="vertical" className="mx-1 hidden h-5 sm:block" />

            <Button
              type="button"
              size="icon"
              variant="outline"
              aria-label="缩小页面"
              onClick={() => setZoom((z) => Math.max(75, z - 10))}
            >
              <ZoomOut className="size-4" />
            </Button>
            <span className="min-w-10 text-center text-xs text-ink-muted">{zoom}%</span>
            <Button
              type="button"
              size="icon"
              variant="outline"
              aria-label="放大页面"
              onClick={() => setZoom((z) => Math.min(140, z + 10))}
            >
              <ZoomIn className="size-4" />
            </Button>

            {hasEmbeddedPdf && activeViewMode === "pdf" ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="textbook-paper-tint-btn"
                data-paper-tint={paperTint}
                title="点击切换 PDF 护眼纸面滤镜（护眼暖炭 / 护眼米黄 / 原纸原色）"
                onClick={handleCyclePaperTint}
                className="h-8 gap-1.5 rounded-full px-2.5 text-xs"
              >
                <span className={`size-2 rounded-full ${activeTintOption.dotClass}`} />
                <span>{activeTintOption.label}</span>
              </Button>
            ) : null}

            {hasEmbeddedPdf ? (
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="size-8"
                aria-label="全屏原版 PDF 预览"
                title="全屏原版 PDF 预览与全文检索"
                data-testid="student-textbook-open-pdf-btn"
                onClick={() => setPdfDialogOpen(true)}
              >
                <Maximize2 className="size-3.5 text-ink-you" />
              </Button>
            ) : null}

            {showPageOcrAction ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isOcrRunning || effectiveExamLocked}
                data-testid="textbook-ocr-page-btn"
                onClick={() => void handleRunPageOcr()}
              >
                {isOcrRunning ? (
                  <Loader2 className="size-4 animate-spin text-marker" />
                ) : (
                  <ScanText className="size-4 text-ink-you" />
                )}
                <span>{isOcrRunning ? "正在 OCR 补识..." : "OCR 补识本页"}</span>
              </Button>
            ) : null}
          </div>
        </Paper>

        {/* 主阅读区 + 页边批注区 */}
        {readerLoading ? (
          <WorkbenchSectionSkeleton rows={2} seed="student-skeleton-sheet" />
        ) : (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* 中央 PDF 实体纸面渲染画布（保持 .pdf-page-surface 清晰白底） + 原位选区浮标 */}
            <div className="space-y-4 lg:col-span-8">
              <div ref={pdfCanvasContainerRef} className="relative">
                {selectionPopover ? (
                  <div
                    role="toolbar"
                    aria-label="正文选区快捷操作浮标"
                    data-testid="textbook-selection-popover"
                    style={{ top: `${selectionPopover.top}px`, left: `${selectionPopover.left}px` }}
                    className="absolute z-20 flex max-w-[96%] flex-wrap items-center gap-1.5 rounded-sm border border-line bg-paper p-2 text-xs text-ink shadow-md"
                  >
                    <span className="px-1 text-ink-muted">高亮</span>
                    {HIGHLIGHT_SWATCH_OPTIONS.map((opt) => (
                      <button
                        key={opt.color}
                        type="button"
                        disabled={savingNote}
                        aria-label={opt.label}
                        title={opt.label}
                        data-testid={`selection-highlight-${opt.color}`}
                        onClick={() => void handleQuickHighlightFromSelection(opt.color)}
                        className={`size-5 rounded-full border transition-transform hover:scale-110 active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-ink-you focus-visible:outline-none ${opt.swatchClass}`}
                      />
                    ))}
                    <Separator orientation="vertical" className="mx-0.5 h-4" />
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={effectiveExamLocked}
                      className="h-7 gap-1 px-2 text-xs"
                      data-testid="selection-action-concept"
                      onClick={() => handleSelectionAnalysisAction("concept")}
                    >
                      <Lightbulb className="size-3.5 text-marker" />
                      <span>概念拆解</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={effectiveExamLocked}
                      className="h-7 gap-1 px-2 text-xs"
                      data-testid="selection-action-exam"
                      onClick={() => handleSelectionAnalysisAction("exam")}
                    >
                      <Target className="size-3.5 text-ink-you" />
                      <span>考点提炼</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 gap-1 px-2 text-xs"
                      data-testid="selection-action-collect-mistake"
                      onClick={() => handleSelectionAnalysisAction("collect-mistake")}
                    >
                      <BookMarked className="size-3.5 text-green" />
                      <span>一键收错题</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 gap-1 px-2 text-xs"
                      data-testid="selection-add-note-btn"
                      onClick={() => openNewNoteComposer(selectionPopover.text)}
                    >
                      <MessageSquarePlus className="size-3.5 text-ink-you" />
                      <span>写批注</span>
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-6 text-ink-muted"
                      aria-label="关闭选区浮标"
                      onClick={() => setSelectionPopover(null)}
                    >
                      <X className="size-3.5" />
                    </Button>
                  </div>
                ) : null}

                {activeViewMode === "pdf" && resolvedPdfUrl ? (
                  <article
                    data-testid="textbook-embedded-pdf-stage"
                    onMouseUp={handleCaptureTextSelection}
                    className="rounded-sm border border-line-soft bg-paper-shade/40 p-2 sm:p-4"
                  >
                    <Suspense
                      fallback={
                        <div className="flex min-h-[34rem] flex-col items-center justify-center gap-2 text-xs text-ink-muted">
                          <Loader2 className="size-6 animate-spin text-ink-you motion-reduce:animate-none" />
                          <span>正在加载站内原版 PDF 页面...</span>
                        </div>
                      }
                    >
                      <LazyInAppPdfViewer
                        embedded
                        url={resolvedPdfUrl}
                        filename={activeBook.pdfFilename || `${activeBook.titleZh}.pdf`}
                        page={currentPage}
                        zoom={zoom}
                        paperTint={paperTint}
                        enableTextLayer
                        annotationHighlights={pdfAnnotationHighlights}
                        focusedAnnotationId={focusedAnnotationId}
                        onAnnotationHighlightClick={handleFocusAnnotation}
                        onPageChange={handleEmbeddedPdfPageChange}
                        onTextSelect={handlePdfTextSelection}
                        captureCanvasRef={pdfCanvasCaptureRef}
                      />
                    </Suspense>
                  </article>
                ) : (
                <ScrollCueContainer
                  direction="horizontal"
                  showHorizontalHint
                  hintLabel="左右滑动浏览页面"
                  className="rounded-sm border border-line-soft bg-paper-shade/40"
                  viewportClassName="p-4 sm:p-6"
                >
                  <article
                    data-testid="textbook-text-reading-article"
                    className="pdf-page-surface mx-auto min-h-[34rem] max-w-3xl rounded-sm border border-line-soft p-6 sm:p-10"
                    style={{ fontSize: `${Math.round((zoom / 100) * 15)}px` }}
                    onMouseUp={handleCaptureTextSelection}
                  >
                  <div className="mb-5 flex flex-wrap items-center justify-between gap-2 border-b pb-3 text-xs opacity-75">
                    <span>
                      {activeBook.publisher} · {activeBook.editionName}
                    </span>
                    <span>
                      {activeChapter ? `${activeChapter.code} ${activeChapter.titleZh}` : activeBook.subjectZh} · 第{" "}
                      {currentPage} 页
                    </span>
                  </div>

                  <div className="space-y-4 leading-relaxed">
                    <h2 className="text-xl font-bold">
                      {activeChunk?.heading ||
                        activeChapter?.titleZh ||
                        `${activeBook.titleZh} — 第 ${currentPage} 页`}
                    </h2>

                    {chunkLoadingPage === currentPage && !activeChunk ? (
                      <p className="text-sm text-ink-muted">
                        正在按页加载第 {currentPage} 页教材内容...
                      </p>
                    ) : activeChunk?.content ? (
                      <div className="space-y-3">
                        {isCurrentPageScanned ? (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/40 px-3 py-2 text-xs text-ink-soft">
                            <span>
                              {showPageOcrAction
                                ? "本页标记为扫描页，可点击上方工具栏「OCR 补识本页」重新识别以提升排版准确度。"
                                : "本页标记为扫描页，已完成基础识别。"}
                            </span>
                          </div>
                        ) : null}
                        <p className="whitespace-pre-wrap">
                          {renderHighlightedText(activeChunk.content)}
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-4">
                        {showPageOcrAction ? (
                          <div
                            data-testid="textbook-scanned-page-ocr-banner"
                            className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-3.5 py-2.5 text-xs text-ink-soft"
                          >
                            <span>
                              {isCurrentPageScanned
                                ? "当前页为扫描图像页，尚未提取正文文本，可点击右侧按钮触发单页 OCR 补识。"
                                : "当前页暂无解析分块文本，可点击右侧按钮提取本页正文。"}
                            </span>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={isOcrRunning || effectiveExamLocked}
                              data-testid="textbook-inline-ocr-btn"
                              onClick={() => void handleRunPageOcr()}
                            >
                              {isOcrRunning ? (
                                <Loader2 className="size-3.5 animate-spin text-marker" />
                              ) : (
                                <ScanText className="size-3.5 text-ink-you" />
                              )}
                              <span>{isOcrRunning ? "正在 OCR 补识..." : "立即 OCR 补识"}</span>
                            </Button>
                          </div>
                        ) : docDetail?.document?.id && (isCurrentPageScanned || isBuiltinBookDoc) ? (
                          <div
                            data-testid="textbook-scanned-page-readonly-hint"
                            className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/45 px-3.5 py-2.5 text-xs text-ink-soft"
                          >
                            <span>
                              {effectiveExamLocked
                                ? "当前处于考试锁定模式，已暂停 OCR 识别与 AI 辅助，可直接对照教材原页阅读并手动记便签。"
                                : "当前为原版扫描教材页，已为你保留原版排版阅读；可直接切换「PDF 原页」查看公式与插图，并随时在下方写本页便签。"}
                            </span>
                            {hasEmbeddedPdf ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-7 shrink-0 gap-1 px-2 text-xs"
                                onClick={() => setReaderMode("pdf")}
                              >
                                <FileText className="size-3.5 text-ink-you" />
                                <span>查看 PDF 原页</span>
                              </Button>
                            ) : null}
                          </div>
                        ) : null}
                        <p>
                          <strong>本节学习目标：</strong>
                          {renderHighlightedText(
                            activeChapter?.learningObjectives ||
                              "理解本节核心定义与推导方法，能够结合例题独立完成迁移应用。",
                          )}
                        </p>
                        {activeChapter?.keyPoints?.length ? (
                          <div className="space-y-1.5">
                            <p className="font-bold">核心知识点梳理：</p>
                            <ul className="list-disc space-y-1 pl-5">
                              {activeChapter.keyPoints.map((kp, i) => (
                                <li key={i}>{renderHighlightedText(kp)}</li>
                              ))}
                            </ul>
                          </div>
                        ) : (
                          <p>
                            {renderHighlightedText(
                              "请结合课堂板书与例题推导，用鼠标划选本页任意文字即可贴上荧光便签批注，或点击右上角「页边伴学」随时提问。",
                            )}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                  </article>
                </ScrollCueContainer>
                )}
              </div>

              {/* 主画布下方非遮挡可折叠便签编辑卡（支持新建与编辑已有批注，不遮挡 PDF 正文） */}
              {noteComposerOpen ? (
                <div ref={noteComposerRef} data-testid="textbook-inline-note-composer">
                  <Paper
                    stock="index-card"
                    rules="none"
                    edge="cut"
                    tilt={false}
                    seed={`textbook-note-composer-${activeBook.id}-${currentPage}`}
                    className="space-y-3 p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <MessageSquarePlus className="size-4 text-marker" />
                        <h3 className="font-hand text-base font-bold text-ink">
                          {editingAnnotation
                            ? `编辑第 ${editingAnnotation.pageNumber} 页便签批注`
                            : `写第 ${currentPage} 页教材便签批注`}
                        </h3>
                      </div>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="size-7 text-ink-muted"
                        aria-label="收起便签编辑区"
                        onClick={closeNoteComposer}
                      >
                        <X className="size-4" />
                      </Button>
                    </div>

                    <form onSubmit={(e) => void handleSubmitNoteComposer(e)} className="space-y-3">
                      {editingAnnotation ? (
                        editingAnnotation.highlightText ? (
                          <div className="rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2 text-xs text-ink-soft">
                            摘录：「{editingAnnotation.highlightText}」
                          </div>
                        ) : null
                      ) : selectedExcerpt ? (
                        <div className="flex items-start justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2 text-xs text-ink-soft">
                          <p className="leading-relaxed">摘录：「{selectedExcerpt}」</p>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-6 shrink-0 px-2 text-xs text-ink-muted"
                            onClick={() => setSelectedExcerpt("")}
                          >
                            清除摘录
                          </Button>
                        </div>
                      ) : null}

                      <div className="space-y-1.5">
                        <Label
                          htmlFor="textbook-note-textarea"
                          className="text-xs font-medium text-ink"
                        >
                          便签内容（对照上方正文随时补充）
                        </Label>
                        <Textarea
                          ref={noteTextareaRef}
                          id="textbook-note-textarea"
                          data-testid="textbook-note-composer-textarea"
                          rows={4}
                          value={noteContent}
                          onChange={(e) => setNoteContent(e.target.value)}
                          placeholder="在此记下你的重点理解、推导步骤或疑问..."
                        />
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <Select
                          value={noteColor}
                          onValueChange={(v) => setNoteColor(v as AnnotationColor)}
                        >
                          <SelectTrigger
                            className="h-9 w-32 text-xs"
                            aria-label="便签颜色"
                            data-testid="textbook-note-color-select"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="yellow">暖黄便签</SelectItem>
                            <SelectItem value="blue">天蓝便签</SelectItem>
                            <SelectItem value="green">青绿便签</SelectItem>
                            <SelectItem value="pink">浅粉便签</SelectItem>
                          </SelectContent>
                        </Select>

                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={closeNoteComposer}
                          >
                            取消
                          </Button>
                          <Button
                            type="submit"
                            size="sm"
                            disabled={savingNote}
                            data-testid="textbook-note-composer-submit"
                          >
                            {savingNote
                              ? "保存中..."
                              : editingAnnotation
                                ? "保存修改"
                                : "贴上便签"}
                          </Button>
                        </div>
                      </div>
                    </form>
                  </Paper>
                </div>
              ) : null}

              {/* 划词 / 选页原位解析浮卡：概念拆解 / 考点提炼 / 一键收错题 / 贴为本页便签 / 转至全局助手 */}
              <div ref={analysisCardRef}>
                <TextbookInlineAnalysisCard
                  textbookId={activeBook.id}
                  textbookTitle={activeBook.titleZh}
                  subject={activeBook.subjectZh || "综合"}
                  chapterId={activeChapter?.id ?? null}
                  chapterTitle={activeChapter?.titleZh}
                  currentPage={currentPage}
                  selectedExcerpt={selectedExcerpt}
                  pageContent={pageTextForCompanion}
                  onClearExcerpt={() => setSelectedExcerpt("")}
                  externalAction={pendingAnalysisAction}
                  onSaveAnalysisAsNote={(params) => submitAnnotation(params)}
                />
              </div>
            </div>

            {/* 右侧单栏统一批注区：严格保持零输入，仅提供跳转、编辑触发与删除按钮 */}
            <div className="flex flex-col gap-4 lg:col-span-4" data-testid="textbook-notes-sidebar">
              <Tabs
                value={notesTab}
                onValueChange={(v) => setNotesTab(v as "page" | "all")}
                className="w-full"
              >
                <TabsList className="grid w-full grid-cols-2">
                  <TabsTrigger value="page" data-testid="notes-tab-page">
                    本页批注 ({pageAnnotations.length})
                  </TabsTrigger>
                  <TabsTrigger value="all" data-testid="notes-tab-all">
                    全书笔记 ({annotations.length})
                  </TabsTrigger>
                </TabsList>
              </Tabs>

              {notesTab === "page" ? (
                <>
                  {/* 侧边栏零输入原则：仅保留批注概览与触发按钮，实际编写在 PDF 主画布下方非遮挡区展开 */}
                  <Paper stock="index-card" rules="none" seed="pdf-margin-form" className="space-y-3 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="flex items-center gap-1.5 font-hand text-base font-bold text-ink">
                        <MessageSquarePlus className="size-4 text-marker" />
                        <span>第 {currentPage} 页便签批注</span>
                      </h3>
                      <Badge variant="outline">{pageAnnotations.length} 条</Badge>
                    </div>

                    {selectedExcerpt ? (
                      <div
                        className="flex flex-col gap-1.5 rounded-sm border border-line-soft bg-paper-shade/50 px-2.5 py-2 text-xs text-ink-soft"
                        data-testid="selected-excerpt-preview"
                      >
                        <p>已摘录：「{selectedExcerpt.slice(0, 70)}」</p>
                      </div>
                    ) : (
                      <p className="text-xs leading-relaxed text-ink-muted">
                        划选左侧正文可自动带入摘录，点击下方按钮在主画布下方展开无遮挡便签区边看正文边记录。
                      </p>
                    )}

                    <Button
                      type="button"
                      size="sm"
                      className="w-full"
                      data-testid="open-textbook-note-dialog-btn"
                      onClick={() => openNewNoteComposer()}
                    >
                      <MessageSquarePlus className="size-4" />
                      <span>{selectedExcerpt ? "基于摘录写便签" : `写第 ${currentPage} 页便签`}</span>
                    </Button>
                  </Paper>

                  <div className="space-y-3">
                    {pageAnnotations.length === 0 ? (
                      <p className="text-center text-xs text-ink-muted">
                        本页暂无批注便签，划选正文或直接写一条学习笔记贴在页边吧。
                      </p>
                    ) : (
                      pageAnnotations.map((ann) => (
                        <div
                          key={ann.id}
                          ref={(el) => {
                            annotationCardRefs.current[ann.id] = el;
                          }}
                          data-testid={`annotation-card-${ann.id}`}
                          data-focused={focusedAnnotationId === ann.id ? "true" : undefined}
                          className={
                            focusedAnnotationId === ann.id
                              ? "rounded-sm ring-2 ring-marker ring-offset-2 transition-shadow"
                              : "rounded-sm transition-shadow"
                          }
                        >
                          <StickyNote
                            color={ANNOTATION_COLOR_MAP[ann.color] ?? "yellow"}
                            seed={`pdf-ann-${ann.id}`}
                            tilt={false}
                          >
                            <StickyNoteTitle className="flex items-center justify-between gap-1 text-xs font-bold">
                              <span className="truncate">{ann.highlightText || `P.${ann.pageNumber}`}</span>
                              <div className="flex shrink-0 items-center gap-0.5">
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  className="size-6"
                                  aria-label="编辑批注"
                                  data-testid={`annotation-edit-btn-${ann.id}`}
                                  onClick={() => openEditNoteComposer(ann)}
                                >
                                  <Edit3 className="size-3.5 text-ink-you" />
                                </Button>
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  className="size-6"
                                  aria-label="删除批注"
                                  onClick={() => void handleDeleteAnnotation(ann)}
                                >
                                  <Trash2 className="size-3.5 text-red" />
                                </Button>
                              </div>
                            </StickyNoteTitle>
                            <StickyNoteContent className="text-sm leading-relaxed">
                              {ann.noteContent || (
                                <span className="text-xs italic text-ink-muted">荧光高亮重点</span>
                              )}
                            </StickyNoteContent>
                            <StickyNoteFooter className="text-xs text-ink-muted">
                              第 {ann.pageNumber} 页批注
                            </StickyNoteFooter>
                          </StickyNote>
                        </div>
                      ))
                    )}
                  </div>
                </>
              ) : (
                <div className="space-y-3" data-testid="all-book-notes-list">
                  {annotations.length === 0 ? (
                    <Paper stock="slip" seed="all-ann-empty" className="p-4 text-center text-xs text-ink-muted">
                      全书还没有批注笔记，切回「本页批注」记下第一条吧。
                    </Paper>
                  ) : (
                    annotations.map((ann) => (
                      <Paper
                        key={ann.id}
                        stock="slip"
                        seed={`all-ann-${ann.id}`}
                        className="space-y-1.5 p-3.5 transition-colors hover:bg-paper-shade/40"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            data-testid={`all-note-jump-${ann.id}`}
                            className="h-7 px-2 text-xs font-bold text-ink-you"
                            onClick={() => goToPage(ann.pageNumber)}
                          >
                            跳转第 {ann.pageNumber} 页
                          </Button>
                          <div className="flex items-center gap-0.5">
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              className="size-7"
                              aria-label="编辑批注"
                              data-testid={`all-note-edit-btn-${ann.id}`}
                              onClick={() => openEditNoteComposer(ann)}
                            >
                              <Edit3 className="size-3.5 text-ink-you" />
                            </Button>
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              className="size-7"
                              aria-label="删除批注"
                              onClick={() => void handleDeleteAnnotation(ann)}
                            >
                              <Trash2 className="size-3.5 text-red" />
                            </Button>
                          </div>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={() => goToPage(ann.pageNumber)}
                          className="block h-auto w-full space-y-1 p-0 text-left font-normal whitespace-normal"
                        >
                          <p className="text-xs text-ink-muted">{ann.highlightText}</p>
                          <p className="text-sm text-ink">{ann.noteContent}</p>
                        </Button>
                      </Paper>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* 章节目录抽屉 Sheet */}
        <Sheet open={tocOpen} onOpenChange={setTocOpen}>
          <SheetContent side="left" className="flex w-full flex-col overflow-hidden sm:max-w-md">
            <SheetHeader>
              <SheetTitle className="font-hand text-xl">教材章节目录与书签</SheetTitle>
              <SheetDescription>点击章节快速跳页，随时贴上或取消章节书签。</SheetDescription>
            </SheetHeader>
            <ScrollCueContainer direction="vertical" className="mt-5 min-h-0 flex-1" viewportClassName="h-full space-y-2.5 pr-1">
              {flatChapters.length === 0 ? (
                <p className="text-sm text-ink-muted">本书暂无结构化目录，可直接使用页码跳转。</p>
              ) : (
                flatChapters.map((ch, idx) => {
                  const prog = chapterProgress[ch.id];
                  const targetPage = ch.startPage ?? idx + 1;
                  return (
                    <Paper
                      key={ch.id}
                      stock="slip"
                      seed={`toc-${ch.id}`}
                      className="flex items-center justify-between gap-2 p-3"
                    >
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => {
                          goToPage(targetPage);
                          setTocOpen(false);
                        }}
                        className="block h-auto min-w-0 flex-1 p-0 text-left font-normal whitespace-normal"
                      >
                        <p className="truncate font-hand text-sm font-bold text-ink">
                          {ch.code} {ch.titleZh}
                        </p>
                        <p className="ll-num text-xs tabular-nums text-ink-muted">第 {targetPage} 页起</p>
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={`切换 ${ch.titleZh} 书签`}
                        onClick={() => void handleToggleChapterBookmark(ch)}
                      >
                        {prog?.isBookmarked ? (
                          <BookmarkCheck className="size-4 text-marker" />
                        ) : (
                          <Bookmark className="size-4 text-ink-muted" />
                        )}
                      </Button>
                    </Paper>
                  );
                })
              )}
            </ScrollCueContainer>
          </SheetContent>
        </Sheet>

        <InAppDocumentPreviewDialog
          open={pdfDialogOpen}
          onOpenChange={setPdfDialogOpen}
          url={`/api/textbooks/${encodeURIComponent(activeBook.id)}/pdf`}
          title={activeBook.titleZh}
          filename={activeBook.pdfFilename || `${activeBook.titleZh}.pdf`}
          mimeType="application/pdf"
          initialPage={currentPage}
          testId="student-textbook-pdf-preview-dialog"
        />
      </div>
    );
  }

  // =================== 教材书架态 ===================
  return (
    <div className="flex flex-col gap-6" data-student-view="textbooks">
      <Paper
        stock="paper"
        rules="none"
        fastener="clip"
        fastenerClassName="right-3 sm:right-4"
        seed="student-bookshelf-header"
        className="space-y-4 p-6"
      >
        <div className="flex flex-wrap items-start justify-between gap-4 pr-10 sm:pr-12">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 font-hand text-2xl font-bold text-ink">
              <BookOpen className="size-5 text-ink-you" />
              <span>我的电子教材书架与批注阅读台</span>
            </h2>
            <p className="text-sm text-ink-muted">
              按学科整齐摆放课本，点开即可进入无干扰实体纸面阅读、页边贴便签与划词伴学
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={uploadInputRef}
              type="file"
              accept="application/pdf"
              className="hidden"
              data-testid="bookshelf-upload-pdf-input"
              onChange={(e) => void handleUploadCustomPdf(e)}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={uploadingPdf}
              data-testid="bookshelf-upload-pdf-btn"
              onClick={() => uploadInputRef.current?.click()}
            >
              <FileUp className="size-4" />
              <span>{uploadingPdf ? "解析中..." : "上传个人 PDF"}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              data-testid="open-add-textbook-dialog-btn"
              onClick={() => void openAddDialog()}
            >
              <Plus className="size-4" />
              <span>添加教材</span>
            </Button>
          </div>
        </div>

        <div
          data-testid="bookshelf-pdf-dropzone"
          onDragOver={(e) => {
            e.preventDefault();
            if (!pdfDropActive) setPdfDropActive(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            setPdfDropActive(false);
          }}
          onDrop={handleDropCustomPdf}
          className={`flex flex-wrap items-center justify-between gap-2 rounded-sm border border-dashed px-3.5 py-2.5 text-xs transition-colors ${
            pdfDropActive
              ? "border-ink-you bg-paper-shade/70 text-ink"
              : "border-line-soft bg-paper-shade/30 text-ink-soft"
          }`}
        >
          <div className="flex items-center gap-2">
            <FileUp className="size-4 shrink-0 text-ink-you" />
            <span>
              {uploadingPdf
                ? "正在上传并解析个人 PDF 教材..."
                : "拖拽个人 PDF 教材 / 复习讲义到此处即可直接解析上架，或点击右侧按钮选取文件"}
            </span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={uploadingPdf}
            className="h-7 px-2 text-xs text-ink-you"
            onClick={() => uploadInputRef.current?.click()}
          >
            选择 PDF 文件
          </Button>
        </div>

        <Tabs value={subjectTab} onValueChange={setSubjectTab}>
          <ScrollCueContainer direction="horizontal" className="w-full" viewportClassName="py-0.5">
            <TabsList layout="scroll" className="w-max max-w-none overflow-x-visible">
              <TabsTrigger value="all">全部教材 ({shelfItems.length})</TabsTrigger>
              {subjects.map((sub) => (
                <TabsTrigger key={sub} value={sub}>
                  {sub}
                </TabsTrigger>
              ))}
            </TabsList>
          </ScrollCueContainer>
        </Tabs>
      </Paper>

      {loading ? (
        <WorkbenchSectionSkeleton rows={3} seed="student-skeleton-sheet" />
      ) : filteredShelf.length === 0 ? (
        <Paper stock="index-card" rules="none" seed="bookshelf-empty" className="p-8">
          <Empty>
            <EmptyMedia pose="sketch" size={84} seed="bookshelf-empty-mascot" />
            <EmptyHeader>
              <EmptyTitle>书架上还没有摆放教材</EmptyTitle>
              <EmptyDescription>
                点击右上角「添加教材」，从学校教材库挑选课本加入你的个人书架。
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </Paper>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {filteredShelf.map((item) => {
            const book = item.textbook;
            const shelfProgress = computeTextbookShelfProgress(
              book,
              shelfProgressMap[book.id],
              resumeMap[book.id],
            );
            return (
              <IndexCard key={book.id} seed={`book-card-${book.id}`} rules="none" hole>
                <IndexCardHeader className="h-auto min-h-[49px] flex-row items-start justify-between gap-2 pt-2 pb-2.5">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline">{book.subjectZh}</Badge>
                      <Badge variant="secondary">{book.gradeLevel} 年级</Badge>
                      {book.isCustom ? <Badge variant="default">校本</Badge> : null}
                    </div>
                    <IndexCardTitle
                      title={book.titleZh}
                      className="line-clamp-2 whitespace-normal font-hand text-base leading-snug font-bold text-ink"
                    >
                      {book.titleZh}
                    </IndexCardTitle>
                  </div>
                  <Stamp
                    text={getTextbookSemesterStampText(book.semester, locale)}
                    shape="rect"
                    ink="ink-you"
                    w={66}
                    h={26}
                    tilt={-3}
                    seed={`book-stamp-${book.id}`}
                  />
                </IndexCardHeader>

                <IndexCardContent className="space-y-2.5 pt-2 text-xs text-ink-muted">
                  <p>
                    {book.publisher} · {book.editionName}
                  </p>
                  <p data-testid={`book-chapter-count-${book.id}`}>{shelfProgress.chapterLabel}</p>
                  {shelfProgress.started ? (
                    <div className="space-y-1" data-testid={`book-progress-bar-${book.id}`}>
                      <div className="flex items-center justify-between text-xs text-ink-soft">
                        <span data-testid={`book-progress-status-${book.id}`}>
                          {shelfProgress.statusLabel}
                        </span>
                        <span className="font-semibold text-ink">{shelfProgress.percent}%</span>
                      </div>
                      <Progress value={shelfProgress.percent} />
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <Badge
                        variant="outline"
                        className="text-xs font-normal text-ink-muted"
                        data-testid={`book-progress-status-${book.id}`}
                      >
                        尚未开始
                      </Badge>
                    </div>
                  )}
                </IndexCardContent>

                <IndexCardFooter className="flex items-center justify-between gap-2">
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => void handleOpenReader(book)}
                  >
                    <BookOpen className="size-4" />
                    <span>{shelfProgress.started ? "继续批注阅读" : "打开批注阅读"}</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => void handleRemoveFromShelf(book.id)}
                  >
                    移出书架
                  </Button>
                </IndexCardFooter>
              </IndexCard>
            );
          })}
        </div>
      )}

      {/* 添加 / 上传教材 Dialog */}
      <Dialog open={addDialogOpen} onOpenChange={setAddDialogOpen}>
        <DialogContent className="flex max-h-[85vh] flex-col overflow-hidden sm:max-w-xl">
          <DialogHeader className="shrink-0">
            <DialogTitle className="font-hand text-xl">添加教材到书架或上传 PDF</DialogTitle>
            <DialogDescription>
              可以从内置教材目录一键关联，也可以上传你自己的 PDF 学习讲义进行批注阅读。
            </DialogDescription>
          </DialogHeader>

          <ScrollCueContainer
            direction="vertical"
            showScrollButtons={false}
            className="min-h-0 flex-1"
            viewportClassName="space-y-4 pr-0.5"
          >
          <div className="space-y-4">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label htmlFor="catalog-search">
                  筛选全学段教材库（小学 1-6 / 初中 7-9 / 高中 10-12）
                </Label>
                <span
                  data-testid="catalog-match-count"
                  className="text-xs text-ink-muted"
                >
                  共匹配 {filteredCatalogBooks.length} 本教材
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <Select
                  value={catalogStage}
                  onValueChange={(v) => {
                    setCatalogStage(v);
                    setCatalogGrade("all");
                    setCatalogVisibleCount(20);
                    void loadCatalogBooks({ stage: v, grade: "all" });
                  }}
                >
                  <SelectTrigger aria-label="筛选学段">
                    <SelectValue placeholder="全部学段" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">全部学段</SelectItem>
                    <SelectItem value="elementary">小学（1-6年级）</SelectItem>
                    <SelectItem value="middle">初中（7-9年级）</SelectItem>
                    <SelectItem value="high">高中（10-12年级）</SelectItem>
                  </SelectContent>
                </Select>

                <Select
                  value={catalogGrade}
                  onValueChange={(v) => {
                    setCatalogGrade(v);
                    setCatalogVisibleCount(20);
                    void loadCatalogBooks({ grade: v });
                  }}
                >
                  <SelectTrigger aria-label="筛选年级">
                    <SelectValue placeholder="全部年级" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">全部年级</SelectItem>
                    {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((g) => (
                      <SelectItem key={g} value={String(g)}>
                        {g} 年级
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <Select
                  value={catalogSemester}
                  onValueChange={(v) => {
                    setCatalogSemester(v);
                    setCatalogVisibleCount(20);
                    void loadCatalogBooks({ semester: v });
                  }}
                >
                  <SelectTrigger aria-label="筛选册次">
                    <SelectValue placeholder="全部册次" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">全部册次</SelectItem>
                    <SelectItem value="上册">上册</SelectItem>
                    <SelectItem value="下册">下册</SelectItem>
                    <SelectItem value="必修第一册">必修第一册</SelectItem>
                    <SelectItem value="必修第二册">必修第二册</SelectItem>
                    <SelectItem value="选择性必修第一册">选择性必修第一册</SelectItem>
                    <SelectItem value="选择性必修第二册">选择性必修第二册</SelectItem>
                    <SelectItem value="选择性必修第三册">选择性必修第三册</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Input
                id="catalog-search"
                value={catalogQuery}
                onChange={(e) => {
                  setCatalogQuery(e.target.value);
                  setCatalogVisibleCount(20);
                }}
                placeholder="搜索书名、学科或出版社..."
              />
            </div>

            <ScrollCueContainer direction="vertical" viewportClassName="max-h-64 space-y-2 pr-1">
              {filteredCatalogBooks.length === 0 ? (
                <p className="py-6 text-center text-xs text-ink-muted">
                  当前筛选条件下暂无匹配教材，可切换学段/年级或清空关键词查看全部。
                </p>
              ) : (
                filteredCatalogBooks.slice(0, catalogVisibleCount).map((b) => {
                  const isOnShelf = shelfBookIds.has(b.id);
                  return (
                    <Paper
                      key={b.id}
                      stock="slip"
                      seed={`cat-${b.id}`}
                      className="flex items-center justify-between gap-2 p-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <p title={b.titleZh} className="truncate font-hand text-sm font-bold text-ink">
                            {b.titleZh}
                          </p>
                          {b.isCustom ? <Badge variant="secondary">校本</Badge> : null}
                        </div>
                        <p className="text-xs text-ink-muted">
                          {b.subjectZh} · {b.gradeLevel}年级 · {b.semester} · {b.publisher}
                        </p>
                      </div>
                      {isOnShelf ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled
                          data-testid={`catalog-on-shelf-${b.id}`}
                          className="shrink-0 gap-1"
                        >
                          <CheckCircle2 className="size-3.5 text-green" />
                          <span>已在书架</span>
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          data-testid={`catalog-add-book-${b.id}`}
                          className="shrink-0"
                          onClick={() => void handleAddToShelf(b.id)}
                        >
                          加入书架
                        </Button>
                      )}
                    </Paper>
                  );
                })
              )}
              {filteredCatalogBooks.length > catalogVisibleCount ? (
                <div className="flex justify-center pt-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    data-testid="catalog-load-more-btn"
                    onClick={() => setCatalogVisibleCount((c) => c + 20)}
                  >
                    加载更多（剩余 {filteredCatalogBooks.length - catalogVisibleCount} 本）
                  </Button>
                </div>
              ) : null}
            </ScrollCueContainer>
          </div>
          </ScrollCueContainer>

          <DialogFooter className="shrink-0 flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setAddDialogOpen(false)}>
              完成
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
