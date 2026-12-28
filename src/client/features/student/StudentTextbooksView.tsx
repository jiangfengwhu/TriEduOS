import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  BookOpen,
  BookPlus,
  ChevronLeft,
  ChevronRight,
  FileUp,
  ListTree,
  Loader2,
  MessageSquarePlus,
  Plus,
  ScanText,
  Sparkles,
  Trash2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type {
  AnnotationColor,
  ChapterProgressStatus,
  K12Stage,
  StudentChapterProgressItem,
  TextbookAnnotationItem,
  TextbookChapterNode,
  TextbookSummary,
  UserRole,
  WorkbenchTextbookItem,
} from "@shared/types";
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
import { useRegisterAssistantContext } from "@/features/agent/GlobalAssistantContext";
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
  StudentSectionSkeleton,
  useStudentSandboxWriteGuard,
  type TutorLaunchContext,
} from "./shared";
import { CustomTextbookWizardDialog } from "./CustomTextbookWizardDialog";
import { TextbookInlineAnalysisCard } from "./TextbookInlineAnalysisCard";
import {
  buildHighlightedTextSegments,
  buildTextbookAssistantContext,
  canTriggerTextbookPageOcr,
  shouldOpenTextbookPdfReader,
} from "./textbook-reader-utils";

export interface StudentTextbooksViewProps {
  userRole?: UserRole;
  onLaunchTutor?: (ctx?: TutorLaunchContext) => void;
}

const ANNOTATION_COLOR_MAP: Record<AnnotationColor, "yellow" | "green" | "blue" | "pink"> = {
  yellow: "yellow",
  green: "green",
  blue: "blue",
  pink: "pink",
};

const HIGHLIGHT_MARK_CLASS_MAP: Record<"yellow" | "green" | "blue" | "pink", string> = {
  yellow: "bg-amber-200/80 text-ink hover:bg-amber-300/85 ring-amber-400/70",
  green: "bg-emerald-200/75 text-ink hover:bg-emerald-300/85 ring-emerald-400/70",
  blue: "bg-sky-200/75 text-ink hover:bg-sky-300/85 ring-sky-400/70",
  pink: "bg-rose-200/75 text-ink hover:bg-rose-300/85 ring-rose-400/70",
};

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
  onLaunchTutor,
}: StudentTextbooksViewProps) {
  const { guardWrite } = useStudentSandboxWriteGuard();
  const canCreateCustomTextbook = userRole === "teacher" || userRole === "admin";
  const [loading, setLoading] = useState(true);
  const [shelfItems, setShelfItems] = useState<WorkbenchTextbookItem[]>([]);
  const [subjectTab, setSubjectTab] = useState("all");

  // Add / Upload textbook Dialog
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [customWizardOpen, setCustomWizardOpen] = useState(false);
  const [catalogBooks, setCatalogBooks] = useState<TextbookSummary[]>([]);
  const [catalogQuery, setCatalogQuery] = useState("");
  const [catalogStage, setCatalogStage] = useState<string>("all");
  const [catalogGrade, setCatalogGrade] = useState<string>("all");
  const [catalogSemester, setCatalogSemester] = useState<string>("all");
  const [uploadingPdf, setUploadingPdf] = useState(false);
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
  const [tocOpen, setTocOpen] = useState(false);
  const [notesTab, setNotesTab] = useState<"page" | "all">("page");
  const [selectedExcerpt, setSelectedExcerpt] = useState("");

  // Add annotation form
  const [noteContent, setNoteContent] = useState("");
  const [noteColor, setNoteColor] = useState<AnnotationColor>("yellow");
  const [savingNote, setSavingNote] = useState(false);

  const loadShelf = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchWorkbenchTextbooks();
      setShelfItems(res.items ?? []);
    } catch {
      setShelfItems([]);
    } finally {
      setLoading(false);
    }
  }, []);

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
    setAddDialogOpen(true);
    await loadCatalogBooks();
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

  const handleUploadCustomPdf = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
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

  const handleOpenReader = async (book: TextbookSummary) => {
    abortAllReaderRequests();
    const controller = new AbortController();
    readerAbortRef.current = controller;

    setActiveBook(book);
    setReaderLoading(true);
    setCurrentPage(1);
    setPageInput("1");
    setZoom(100);
    setNotesTab("page");
    setSelectedExcerpt("");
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
  }, [currentPage, abortPendingOcrFetch]);

  const handleRunPageOcr = useCallback(async () => {
    const docId = docDetail?.document?.id;
    if (!docId) return;
    if (!guardWrite("触发扫描页 OCR 补识")) return;

    abortPendingOcrFetch();
    const controller = new AbortController();
    ocrAbortRef.current = controller;
    const targetPage = currentPage;
    setOcrLoadingPage(targetPage);

    try {
      const ocrRes = await submitDocumentOcrPageLightApi(
        docId,
        { pageNumber: targetPage },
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
  }, [abortPendingOcrFetch, applyOcrPageResponse, currentPage, docDetail?.document?.id, guardWrite]);

  const handleFocusAnnotation = useCallback((annotationId: string) => {
    setNotesTab("page");
    setFocusedAnnotationId(annotationId);
    if (typeof window !== "undefined") {
      window.requestAnimationFrame(() => {
        annotationCardRefs.current[annotationId]?.scrollIntoView({
          behavior: "smooth",
          block: "nearest",
        });
      });
    }
  }, []);

  const flatChapters = useMemo(() => flattenChapters(chapters), [chapters]);
  const totalPages = Math.max(
    1,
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

  const handleCreateAnnotation = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!noteContent.trim()) {
      toast.error("请写下你的批注笔记内容");
      return;
    }
    if (!guardWrite("添加教材便签批注")) return;
    setSavingNote(true);
    try {
      const docId = docDetail?.document?.id;
      if (docId) {
        const res = await createDocumentAnnotationApi(docId, {
          pageNumber: currentPage,
          highlightText: selectedExcerpt.trim() || `第 ${currentPage} 页重点摘录`,
          noteContent: noteContent.trim(),
          color: noteColor,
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
            highlightText: selectedExcerpt.trim() || `第 ${currentPage} 页重点摘录`,
            noteContent: noteContent.trim(),
            color: noteColor,
            rect: null,
            createdAt: now,
            updatedAt: now,
          },
          ...prev,
        ]);
      }
      setNoteContent("");
      setSelectedExcerpt("");
      toast.success(`已在第 ${currentPage} 页贴上批注便签`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存批注失败");
    } finally {
      setSavingNote(false);
    }
  };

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
    const isChapterReadingMode = activeBook.hasPdf !== true && !docDetail?.document?.id;
    const isCurrentPageScanned = Boolean(docDetail?.document?.scannedPages?.includes(currentPage));
    const showPageOcrAction = canTriggerTextbookPageOcr({
      docDetail,
      currentPage,
      activeChunk,
      chunkLoadingPage,
    });
    const isOcrRunning = ocrLoadingPage === currentPage;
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
            <span className="max-w-52 truncate font-hand text-base font-bold text-ink">
              {activeBook.titleZh}
            </span>
            {isChapterReadingMode ? (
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

            {showPageOcrAction ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isOcrRunning}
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

            {onLaunchTutor ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="textbook-launch-tutor-btn"
                onClick={() =>
                  onLaunchTutor({
                    subject: activeBook.subjectZh || undefined,
                    knowledgePoint: activeChapter?.titleZh || activeBook.titleZh,
                    sourceTab: "textbooks",
                    sourceLabel: `${activeBook.titleZh} · 第 ${currentPage} 页`,
                    excerpt: selectedExcerpt || undefined,
                    pageContext: pageTextForCompanion,
                    prompt: selectedExcerpt
                      ? `我在读《${activeBook.titleZh}》第 ${currentPage} 页时划选了这段内容，请用启发式提问帮我理解它。`
                      : `请用通俗的例子和启发式提问帮我理解《${activeBook.titleZh}》第 ${currentPage} 页的核心概念。`,
                  })
                }
              >
                <Sparkles className="size-4 text-marker" />
                <span>{selectedExcerpt ? "携选段问助教" : "苏格拉底伴学"}</span>
              </Button>
            ) : null}
          </div>
        </Paper>

        {/* 主阅读区 + 页边批注区 */}
        {readerLoading ? (
          <StudentSectionSkeleton rows={2} />
        ) : (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* 中央 PDF 实体纸面渲染画布（保持 .pdf-page-surface 清晰白底） + 原位解析浮卡 */}
            <div className="space-y-4 lg:col-span-8">
              <ScrollCueContainer
                direction="horizontal"
                showHorizontalHint
                hintLabel="左右滑动浏览页面"
                className="rounded-sm border border-line-soft bg-paper-shade/40"
                viewportClassName="p-4 sm:p-6"
              >
                <article
                  className="pdf-page-surface mx-auto min-h-[34rem] max-w-3xl rounded-sm border border-line-soft p-6 sm:p-10"
                  style={{ fontSize: `${Math.round((zoom / 100) * 15)}px` }}
                  onMouseUp={() => {
                    if (typeof window === "undefined") return;
                    const sel = window.getSelection()?.toString().trim();
                    if (sel) setSelectedExcerpt(sel);
                  }}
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
                            <span>本页标记为扫描页，可按需重新执行单页 OCR 补识提升排版准确度。</span>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={isOcrRunning}
                              data-testid="textbook-canvas-ocr-page-btn"
                              onClick={() => void handleRunPageOcr()}
                              className="h-7 gap-1 px-2 text-xs"
                            >
                              {isOcrRunning ? (
                                <Loader2 className="size-3.5 animate-spin" />
                              ) : (
                                <ScanText className="size-3.5" />
                              )}
                              <span>{isOcrRunning ? "识别中..." : "OCR 补识本页"}</span>
                            </Button>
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
                                ? "当前页为扫描图像页，尚未提取正文文本，可点击触发单页 OCR 补识。"
                                : "当前页暂无解析分块文本，可尝试触发单页 OCR 补识本页正文。"}
                            </span>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={isOcrRunning}
                              data-testid="textbook-canvas-ocr-page-btn"
                              onClick={() => void handleRunPageOcr()}
                              className="h-7 gap-1 px-2.5 text-xs"
                            >
                              {isOcrRunning ? (
                                <Loader2 className="size-3.5 animate-spin" />
                              ) : (
                                <ScanText className="size-3.5" />
                              )}
                              <span>{isOcrRunning ? "正在 OCR 补识..." : "OCR 补识本页"}</span>
                            </Button>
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

              {/* 划词 / 选页原位解析浮卡：概念拆解 / 考点提炼 / 一键收错题 / 转至全局助手 */}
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
              />
            </div>

            {/* 右侧单栏统一批注区：支持「本页批注 / 全书笔记」切换 */}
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
                  <Paper stock="index-card" seed="pdf-margin-form" className="space-y-3 p-4">
                    <div className="flex items-center justify-between">
                      <h3 className="flex items-center gap-1.5 font-hand text-base font-bold text-ink">
                        <MessageSquarePlus className="size-4 text-marker" />
                        <span>第 {currentPage} 页便签批注</span>
                      </h3>
                      <Badge variant="outline">{pageAnnotations.length} 条</Badge>
                    </div>

                    <form onSubmit={(e) => void handleCreateAnnotation(e)} className="space-y-2.5">
                      {selectedExcerpt ? (
                        <div
                          className="flex flex-col gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-2.5 py-2 text-xs text-ink-soft"
                          data-testid="selected-excerpt-preview"
                        >
                          <p>摘录：「{selectedExcerpt.slice(0, 70)}」</p>
                          {onLaunchTutor ? (
                            <div className="flex justify-end">
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="h-7 px-2 text-xs"
                                data-testid="textbook-excerpt-launch-tutor-btn"
                                onClick={() =>
                                  onLaunchTutor({
                                    subject: activeBook.subjectZh || undefined,
                                    knowledgePoint: activeChapter?.titleZh || activeBook.titleZh,
                                    sourceTab: "textbooks",
                                    sourceLabel: `${activeBook.titleZh} · 第 ${currentPage} 页`,
                                    excerpt: selectedExcerpt,
                                    pageContext: pageTextForCompanion,
                                    prompt: `请结合我划选的这段教材内容，用启发式提问帮我理解其中的关键概念。`,
                                  })
                                }
                              >
                                <Sparkles className="size-3.5 text-marker" />
                                <span>携选段唤起助教</span>
                              </Button>
                            </div>
                          ) : null}
                        </div>
                      ) : null}

                      <Textarea
                        rows={3}
                        value={noteContent}
                        onChange={(e) => setNoteContent(e.target.value)}
                        placeholder="划选正文自动摘录，在此记下你的重点理解、推导步骤或疑问..."
                      />

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Select
                          value={noteColor}
                          onValueChange={(v) => setNoteColor(v as AnnotationColor)}
                        >
                          <SelectTrigger className="h-8 w-28 text-xs" aria-label="便签颜色">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="yellow">暖黄便签</SelectItem>
                            <SelectItem value="blue">天蓝便签</SelectItem>
                            <SelectItem value="green">青绿便签</SelectItem>
                            <SelectItem value="pink">浅粉便签</SelectItem>
                          </SelectContent>
                        </Select>

                        <Button type="submit" size="sm" disabled={savingNote}>
                          {savingNote ? "保存中..." : "贴上便签"}
                        </Button>
                      </div>
                    </form>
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
                            <StickyNoteTitle className="flex items-center justify-between text-xs font-bold">
                              <span className="truncate">{ann.highlightText || `P.${ann.pageNumber}`}</span>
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
                            </StickyNoteTitle>
                            <StickyNoteContent className="text-sm leading-relaxed">
                              {ann.noteContent}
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
      </div>
    );
  }

  // =================== 教材书架态 ===================
  return (
    <div className="flex flex-col gap-6" data-student-view="textbooks">
      <Paper
        stock="paper"
        rules="ruled"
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
            {canCreateCustomTextbook ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="open-custom-textbook-wizard-btn"
                onClick={() => setCustomWizardOpen(true)}
              >
                <BookPlus className="size-4" />
                <span>上传校本 PDF 新建教材</span>
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              data-testid="open-add-textbook-dialog-btn"
              onClick={() => void openAddDialog()}
            >
              <Plus className="size-4" />
              <span>{canCreateCustomTextbook ? "添加 / 上传教材" : "添加教材"}</span>
            </Button>
          </div>
        </div>

        <Tabs value={subjectTab} onValueChange={setSubjectTab}>
          <TabsList>
            <TabsTrigger value="all">全部教材 ({shelfItems.length})</TabsTrigger>
            {subjects.map((sub) => (
              <TabsTrigger key={sub} value={sub}>
                {sub}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </Paper>

      {loading ? (
        <StudentSectionSkeleton rows={3} />
      ) : filteredShelf.length === 0 ? (
        <Paper stock="index-card" seed="bookshelf-empty" className="p-8">
          <Empty>
            <EmptyMedia pose="sketch" size={84} seed="bookshelf-empty-mascot" />
            <EmptyHeader>
              <EmptyTitle>书架上还没有摆放教材</EmptyTitle>
              <EmptyDescription>
                {canCreateCustomTextbook
                  ? "点击右上角「添加 / 上传教材」，从校本教材库挑选课本或上传校本 PDF 讲义。"
                  : "点击右上角「添加教材」，从学校教材库挑选课本加入你的个人书架。"}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </Paper>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {filteredShelf.map((item) => {
            const book = item.textbook;
            return (
              <IndexCard key={book.id} seed={`book-card-${book.id}`} hole>
                <IndexCardHeader className="h-auto min-h-[49px] flex-row items-start justify-between gap-2 pt-2 pb-2.5">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline">{book.subjectZh}</Badge>
                      <Badge variant="secondary">{book.gradeLevel} 年级</Badge>
                      {book.isCustom ? <Badge variant="default">校本</Badge> : null}
                    </div>
                    <IndexCardTitle className="font-hand text-base leading-snug font-bold text-ink">
                      {book.titleZh}
                    </IndexCardTitle>
                  </div>
                  <Stamp
                    text={
                      book.semester?.includes("上")
                        ? "TERM 1"
                        : book.semester?.includes("下")
                          ? "TERM 2"
                          : "BOOK"
                    }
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
                  <p>共 {book.chapterCount || 8} 个章节目录</p>
                  <Progress value={35} />
                </IndexCardContent>

                <IndexCardFooter className="flex items-center justify-between gap-2">
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => void handleOpenReader(book)}
                  >
                    <BookOpen className="size-4" />
                    <span>打开批注阅读</span>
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
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle className="font-hand text-xl">添加教材到书架或上传 PDF</DialogTitle>
            <DialogDescription>
              可以从内置教材目录一键关联，也可以上传你自己的 PDF 学习讲义进行批注阅读。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/40 p-3">
              <div className="text-xs text-ink-soft">
                <p className="font-bold text-ink">上传个人 PDF 教材 / 复习讲义</p>
                <p className="text-ink-muted">上传后自动解析页码并支持页边便签批注</p>
              </div>
              <input
                ref={uploadInputRef}
                type="file"
                accept="application/pdf"
                className="hidden"
                onChange={(e) => void handleUploadCustomPdf(e)}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={uploadingPdf}
                onClick={() => uploadInputRef.current?.click()}
              >
                <FileUp className="size-4" />
                <span>{uploadingPdf ? "解析中..." : "上传 PDF"}</span>
              </Button>
            </div>

            <div className="space-y-2">
              <Label htmlFor="catalog-search">筛选全学段教材库（小学 1-6 / 初中 7-9 / 高中 10-12）</Label>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <Select
                  value={catalogStage}
                  onValueChange={(v) => {
                    setCatalogStage(v);
                    setCatalogGrade("all");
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
                onChange={(e) => setCatalogQuery(e.target.value)}
                placeholder="搜索书名、学科或出版社..."
              />
            </div>

            <ScrollCueContainer direction="vertical" viewportClassName="max-h-64 space-y-2 pr-1">
              {catalogBooks
                .filter((b) => {
                  const q = catalogQuery.trim().toLowerCase();
                  if (!q) return true;
                  return `${b.titleZh} ${b.subjectZh} ${b.publisher}`.toLowerCase().includes(q);
                })
                .slice(0, 20)
                .map((b) => (
                  <Paper
                    key={b.id}
                    stock="slip"
                    seed={`cat-${b.id}`}
                    className="flex items-center justify-between gap-2 p-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="truncate font-hand text-sm font-bold text-ink">{b.titleZh}</p>
                        {b.isCustom ? <Badge variant="secondary">校本</Badge> : null}
                      </div>
                      <p className="text-xs text-ink-muted">
                        {b.subjectZh} · {b.gradeLevel}年级 · {b.semester} · {b.publisher}
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void handleAddToShelf(b.id)}
                    >
                      加入书架
                    </Button>
                  </Paper>
                ))}
            </ScrollCueContainer>
          </div>

          <DialogFooter className="flex-wrap justify-between gap-2">
            {canCreateCustomTextbook ? (
              <Button
                type="button"
                variant="outline"
                data-testid="dialog-open-custom-textbook-wizard-btn"
                onClick={() => {
                  setAddDialogOpen(false);
                  setCustomWizardOpen(true);
                }}
              >
                <BookPlus className="size-4" />
                <span>上传校本 PDF 新建教材</span>
              </Button>
            ) : null}
            <Button type="button" variant="outline" onClick={() => setAddDialogOpen(false)}>
              完成
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {canCreateCustomTextbook ? (
        <CustomTextbookWizardDialog
          open={customWizardOpen}
          onOpenChange={setCustomWizardOpen}
          guardWrite={guardWrite}
          onCreated={() => {
            void loadShelf();
          }}
        />
      ) : null}
    </div>
  );
}
