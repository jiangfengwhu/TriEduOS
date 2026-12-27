import {
  AlertTriangle,
  BookMarked,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Compass,
  Eye,
  FileCheck2,
  FileText,
  LayoutGrid,
  Link2,
  List,
  Loader2,
  MapPin,
  MessageSquare,
  PenLine,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type {
  ChapterProgressStatus,
  ClassTextbookBindingItem,
  ClientAISettings,
  CurriculumRegionItem,
  K12Stage,
  SchoolClassSummary,
  SchoolSystem,
  StudentPracticeSession,
  TextbookCatalogFacets,
  TextbookChapterNode,
  TextbookDetailResponse,
  TextbookDocumentDetailResponse,
  TextbookDocumentItem,
  TextbookProgressResponse,
  TextbookSummary,
  WorkbenchTextbookItem,
  WorkspaceRole,
} from "../../../shared/types";
import { useAgentContextBridge } from "../../agent/useAgentContextBridge";
import { InlineReadingCompanionOverlay } from "./InlineReadingCompanionOverlay";
import { useI18n } from "../../i18n/context";
import {
  formatBilingualText,
  formatTextbookKeyPointLabel,
} from "../../lib/bilingual-display";
import {
  addWorkbenchTextbooks,
  deleteDocumentApi,
  deleteTextbookBinding,
  fetchCurriculumRegions,
  fetchDocumentsApi,
  fetchStudentTextbookProgress,
  fetchTextbookBindings,
  fetchTextbookDetail,
  fetchTextbooks,
  fetchWorkbenchTextbooks,
  generateChapterPractice,
  openBuiltinTextbookReaderApi,
  registerAndParseDocumentApi,
  removeWorkbenchTextbook,
  submitPracticeAnswers,
  updateStudentChapterProgress,
  upsertTextbookBinding,
} from "../../lib/api";
import { getActiveProviderRequestConfig, loadClientAISettings } from "../../lib/ai-settings";
import { maybePreparseFileInBrowser } from "../../lib/client-doc-parser";
import {
  getLocalizedErrorInfo,
  getLocalizedErrorMessage,
  type LocalizedErrorInfo,
} from "../../lib/errors";
import { safeScrollIntoView } from "../../lib/motion";
import { isAbortError } from "../../lib/useAsyncResource";
import { useConfirm } from "../ui/ConfirmDialog";
import { Dialog } from "../ui/Dialog";
import { EmptyState } from "../ui/EmptyState";
import { FileUploadDropzone } from "../ui/FileUploadDropzone";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";
import { CardListSkeleton, ContentFadeIn } from "../ui/Skeleton";

const LazyPdfAnnotatorViewer = lazy(() => import("./PdfAnnotatorViewer"));

export function formatPdfFileSize(bytes?: number | null): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  const kb = bytes / 1024;
  return `${Math.max(1, Math.round(kb))} KB`;
}

// Low-saturation mineral matte spine accents (strictly no candy gradients or arbitrary hex classes)
const COVER_ACCENT_STYLES: Record<string, { spine: string }> = {
  chinese: { spine: "bg-rose-700/80" },
  math: { spine: "bg-sky-700/80" },
  english: { spine: "bg-teal-700/80" },
  physics: { spine: "bg-slate-600/85" },
  chemistry: { spine: "bg-emerald-700/80" },
  biology: { spine: "bg-emerald-800/75" },
  history: { spine: "bg-amber-700/80" },
  geography: { spine: "bg-cyan-700/80" },
  morality: { spine: "bg-orange-700/75" },
  morality_politics: { spine: "bg-orange-700/75" },
  politics: { spine: "bg-orange-700/75" },
  language: { spine: "bg-stone-600/85" },
  japanese: { spine: "bg-stone-600/85" },
  russian: { spine: "bg-stone-600/85" },
  art: { spine: "bg-amber-800/75" },
  music: { spine: "bg-teal-800/75" },
  art_performing: { spine: "bg-zinc-600/85" },
  science: { spine: "bg-cyan-800/75" },
};

function getCoverAccentStyle(accent?: string, subjectCode?: string) {
  const key = (accent || subjectCode || "").trim().toLowerCase();
  return COVER_ACCENT_STYLES[key] ?? { spine: "bg-[var(--role-primary)]" };
}

function HighlightText({ text, query }: { text: string; query: string }) {
  const trimmed = query.trim();
  if (!trimmed) return <>{text}</>;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escaped})`, "gi"));
  return (
    <>
      {parts.map((part, idx) =>
        part.toLowerCase() === trimmed.toLowerCase() ? (
          <mark
            key={idx}
            className="rounded bg-amber-200/80 px-0.5 font-semibold text-[var(--ink-primary)]"
          >
            {part}
          </mark>
        ) : (
          <span key={idx}>{part}</span>
        ),
      )}
    </>
  );
}

export interface TextbookPrepLaunchPayload {
  textbook: TextbookSummary;
  chapter: TextbookChapterNode;
  classId?: string;
}

export interface TextbookTutorLaunchPayload {
  textbook: TextbookSummary;
  chapter: TextbookChapterNode;
  knowledgePoint?: string;
}

export interface ParentTextbookAILaunchPayload {
  textbook: TextbookSummary;
  chapter: TextbookChapterNode;
  prompt: string;
}

export interface ParentTextbookTeacherLaunchPayload {
  textbook: TextbookSummary;
  chapter: TextbookChapterNode;
  subjectHint: string;
  subjectHintEn: string;
}

interface TextbookLibraryPanelProps {
  role: WorkspaceRole;
  currentUserId?: string;
  aiSettings?: ClientAISettings;
  classes?: SchoolClassSummary[];
  studentId?: string;
  weakKnowledgePoints?: string[];
  initialTextbookId?: string | null;
  initialChapterId?: string | null;
  initialPageNumber?: number | null;
  initialSubjectCode?: string | null;
  autoOpenReader?: boolean;
  onConsumeInitialSelection?: () => void;
  onPrepLesson?: (payload: TextbookPrepLaunchPayload) => void;
  onAssignFromChapter?: (payload: TextbookPrepLaunchPayload) => void;
  onStartTutor?: (payload: TextbookTutorLaunchPayload) => void;
  onParentAskAI?: (payload: ParentTextbookAILaunchPayload) => void;
  onParentContactTeacher?: (payload: ParentTextbookTeacherLaunchPayload) => void;
  initialDetail?: TextbookDetailResponse | null;
}

export const SUBJECT_OPTIONS: Array<{ code: string; zh: string; en: string }> = [
  { code: "chinese", zh: "语文", en: "Chinese" },
  { code: "math", zh: "数学", en: "Mathematics" },
  { code: "english", zh: "英语", en: "English" },
  { code: "physics", zh: "物理", en: "Physics" },
  { code: "chemistry", zh: "化学", en: "Chemistry" },
  { code: "history", zh: "历史", en: "History" },
  { code: "morality_politics", zh: "道德与法治", en: "Morality & Law" },
  { code: "biology", zh: "生物", en: "Biology" },
  { code: "geography", zh: "地理", en: "Geography" },
  { code: "japanese", zh: "日语", en: "Japanese" },
  { code: "russian", zh: "俄语", en: "Russian" },
  { code: "art", zh: "美术", en: "Fine Art" },
  { code: "music", zh: "音乐", en: "Music" },
  { code: "art_performing", zh: "艺术·影视戏剧舞蹈", en: "Performing Arts" },
  { code: "politics", zh: "思想政治", en: "Politics" },
  { code: "science", zh: "科学", en: "Science" },
];

interface ActiveReaderSession {
  documentId: string;
  initialDetail?: TextbookDocumentDetailResponse | null;
  initialPage?: number | null;
  initialChapterId?: string | null;
  chapters?: TextbookChapterNode[];
  textbookMeta?: {
    id?: string;
    title?: string;
    subject?: string;
    subjectCode?: string;
  };
}

export function TextbookLibraryPanel({
  role,
  currentUserId,
  aiSettings,
  classes = [],
  studentId,
  weakKnowledgePoints = [],
  initialTextbookId,
  initialChapterId,
  initialPageNumber,
  initialSubjectCode,
  autoOpenReader = false,
  onConsumeInitialSelection,
  onPrepLesson,
  onAssignFromChapter,
  onStartTutor,
  onParentAskAI,
  onParentContactTeacher,
  initialDetail = null,
}: TextbookLibraryPanelProps) {
  const { t, pick, locale } = useI18n();
  const isEn = locale === "en";
  const confirm = useConfirm();
  const detailRef = useRef<HTMLDivElement | null>(null);
  const pendingAutoOpenRef = useRef<{
    textbookId: string;
    chapterId?: string | null;
    pageNumber?: number | null;
  } | null>(null);
  const practiceModalTitleId = useId();
  const catalogModalTitleId = useId();

  // Converged role workbench state (default view)
  const [workbenchItems, setWorkbenchItems] = useState<WorkbenchTextbookItem[]>([]);
  const [loadingWorkbench, setLoadingWorkbench] = useState(true);
  const [workbenchError, setWorkbenchError] = useState<string | null>(null);
  const [workbenchSearchQuery, setWorkbenchSearchQuery] = useState("");
  const [workbenchSubjectFilter, setWorkbenchSubjectFilter] = useState("");
  const [workbenchHasPdfOnly, setWorkbenchHasPdfOnly] = useState(false);

  // Full public catalog modal state (loaded lazily only when opened)
  const [catalogModalOpen, setCatalogModalOpen] = useState(false);
  const [regions, setRegions] = useState<CurriculumRegionItem[]>([]);
  const [textbooks, setTextbooks] = useState<TextbookSummary[]>([]);
  const [facets, setFacets] = useState<TextbookCatalogFacets | null>(null);
  const [selectedCatalogIds, setSelectedCatalogIds] = useState<Set<string>>(() => new Set());
  const [shelfActionBusyId, setShelfActionBusyId] = useState<string | null>(null);
  const [batchAddingBusy, setBatchAddingBusy] = useState(false);

  const [bindings, setBindings] = useState<ClassTextbookBindingItem[]>([]);
  const [selectedTextbookId, setSelectedTextbookId] = useState<string>("");
  const [detail, setDetail] = useState<TextbookDetailResponse | null>(initialDetail);
  const [expandedUnitIds, setExpandedUnitIds] = useState<Record<string, boolean>>({});

  // Student textbook progress, bookmarks & direct chapter practice state
  const [textbookProgress, setTextbookProgress] = useState<TextbookProgressResponse | null>(null);
  const [bookmarkedOnly, setBookmarkedOnly] = useState(false);
  const [updatingChapterId, setUpdatingChapterId] = useState<string | null>(null);
  const [practiceOpen, setPracticeOpen] = useState(false);
  const [practiceContextLabel, setPracticeContextLabel] = useState("");
  const [practiceSession, setPracticeSession] = useState<StudentPracticeSession | null>(null);
  const [practiceAnswers, setPracticeAnswers] = useState<Record<string, string>>({});
  const [practiceLoading, setPracticeLoading] = useState(false);
  const [practiceSubmitting, setPracticeSubmitting] = useState(false);
  const [practiceError, setPracticeError] = useState<string | null>(null);
  const [practiceErrorInfo, setPracticeErrorInfo] = useState<LocalizedErrorInfo | null>(null);

  // Filters & bookshelf view mode
  const [regionFilter, setRegionFilter] = useState<string>("");
  const [stageFilter, setStageFilter] = useState<"" | K12Stage>("");
  const [schoolSystemFilter, setSchoolSystemFilter] = useState<"" | SchoolSystem>("");
  const [gradeFilter, setGradeFilter] = useState<string>("");
  const [subjectFilter, setSubjectFilter] = useState<string>("");
  const [hasPdfOnly, setHasPdfOnly] = useState<boolean>(false);
  const [viewMode, setViewMode] = useState<"shelf" | "list">("shelf");
  const [searchQuery, setSearchQuery] = useState<string>("");

  // Teacher binding controls
  const [targetClassId, setTargetClassId] = useState<string>(classes[0]?.id ?? "");
  const [bindingBusy, setBindingBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // BYOD textbook documents & built-in PDF reader state
  const [tbDocs, setTbDocs] = useState<TextbookDocumentItem[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [openingReaderId, setOpeningReaderId] = useState<string | null>(null);
  const [activeReader, setActiveReader] = useState<ActiveReaderSession | null>(null);

  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);

  const sortedRegions = useMemo(() => {
    return [...regions].sort((a, b) => {
      if (a.code === "national_pep") return -1;
      if (b.code === "national_pep") return 1;
      return 0;
    });
  }, [regions]);

  const textbookBridgeLayer = useMemo(() => {
    if (!detail?.textbook) return null;
    const tb = detail.textbook;
    const tbTitle = locale === "en" ? tb.titleEn : tb.titleZh;
    const tbSubject = locale === "en" ? tb.subjectEn : tb.subjectZh;
    const entities: Array<{
      type: "textbook" | "chapter" | "document";
      id: string;
      label: string;
      sublabel?: string;
    }> = [
      {
        type: "textbook",
        id: tb.id,
        label: tbTitle,
        sublabel: `${tbSubject} · ${tb.editionName}`,
      },
    ];
    const firstExpandedUnit =
      detail.chapters.find((u) => expandedUnitIds[u.id]) ?? detail.chapters[0];
    const focusChapter = firstExpandedUnit?.children?.[0] ?? firstExpandedUnit;
    if (focusChapter) {
      entities.push({
        type: "chapter",
        id: focusChapter.id,
        label: locale === "en" ? focusChapter.titleEn : focusChapter.titleZh,
        sublabel: focusChapter.keyPoints?.slice(0, 2).join(" / ") || undefined,
      });
    }
    if (activeReader?.documentId) {
      const doc = tbDocs.find((d) => d.id === activeReader.documentId);
      entities.push({
        type: "document",
        id: activeReader.documentId,
        label: doc?.filename || activeReader.textbookMeta?.title || tbTitle,
      });
    }
    return {
      entities,
      summary: `电子教材：${tbTitle}（${tbSubject}）${focusChapter ? `｜当前章节：${focusChapter.titleZh}` : ""}`,
    };
  }, [activeReader, detail, expandedUnitIds, locale, tbDocs]);

  useAgentContextBridge("textbook-library", textbookBridgeLayer);

  const surfaceClass = role === "parent" ? "parent-editorial-card" : "k12-card-surface";

  useEffect(() => {
    if (!targetClassId && classes.length > 0) {
      setTargetClassId(classes[0].id);
    }
  }, [classes, targetClassId]);

  const loadWorkbench = useCallback(
    async (signal?: AbortSignal) => {
      setLoadingWorkbench(true);
      setWorkbenchError(null);
      try {
        const res = await fetchWorkbenchTextbooks(
          role === "parent" && studentId ? { studentId } : undefined,
          signal,
        );
        if (signal?.aborted) return;
        const items = res.items ?? [];
        setWorkbenchItems(items);
        setSelectedTextbookId((prev) => {
          if (prev && items.some((it) => it.textbook.id === prev)) return prev;
          if (prev && initialTextbookId && prev === initialTextbookId) return prev;
          return items[0]?.textbook.id ?? "";
        });
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return;
        setWorkbenchItems([]);
        setWorkbenchError(getLocalizedErrorMessage(err, t, t.common.loadFailed));
      } finally {
        if (!signal?.aborted) setLoadingWorkbench(false);
      }
    },
    [initialTextbookId, role, studentId, t],
  );

  const loadBindings = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await fetchTextbookBindings(
          role === "parent" && studentId ? { studentId } : undefined,
          signal,
        );
        if (signal?.aborted) return;
        setBindings(res.bindings);
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return;
        setBindings([]);
      }
    },
    [role, studentId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadWorkbench(controller.signal);
    return () => controller.abort();
  }, [loadWorkbench]);

  useEffect(() => {
    if (!catalogModalOpen || regions.length > 0) return;
    const controller = new AbortController();
    void fetchCurriculumRegions(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setRegions(res.regions);
      })
      .catch((err) => {
        if (!isAbortError(err) && !controller.signal.aborted) setRegions([]);
      });
    return () => controller.abort();
  }, [catalogModalOpen, regions.length]);

  useEffect(() => {
    const controller = new AbortController();
    void loadBindings(controller.signal);
    return () => controller.abort();
  }, [loadBindings]);

  const loadTextbookDocs = useCallback(
    async (textbookId: string, signal?: AbortSignal) => {
      if (!textbookId) {
        setTbDocs([]);
        return;
      }
      setLoadingDocs(true);
      try {
        const res = await fetchDocumentsApi({ textbookId }, signal);
        if (!signal?.aborted) setTbDocs(res.documents);
      } catch (err) {
        if (!isAbortError(err) && !signal?.aborted) setTbDocs([]);
      } finally {
        if (!signal?.aborted) setLoadingDocs(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!selectedTextbookId) {
      setTbDocs([]);
      return;
    }
    const controller = new AbortController();
    void loadTextbookDocs(selectedTextbookId, controller.signal);
    return () => controller.abort();
  }, [selectedTextbookId, loadTextbookDocs]);

  async function handleOpenBuiltinReader(
    tb: TextbookSummary,
    opts?: {
      initialPage?: number | null;
      initialChapterId?: string | null;
      chapters?: TextbookChapterNode[];
    },
  ) {
    if (!tb.hasPdf) return;
    setOpeningReaderId(tb.id);
    setSelectedTextbookId(tb.id);
    try {
      const readerDetail = await openBuiltinTextbookReaderApi(tb.id);
      const resolvedChapters =
        opts?.chapters ?? (detail && detail.textbook.id === tb.id ? detail.chapters : undefined);
      setActiveReader({
        documentId: readerDetail.document.id,
        initialDetail: readerDetail,
        initialPage: opts?.initialPage ?? null,
        initialChapterId: opts?.initialChapterId ?? null,
        chapters: resolvedChapters,
        textbookMeta: {
          id: tb.id,
          title: pick(tb.titleZh, tb.titleEn),
          subject: pick(tb.subjectZh, tb.subjectEn),
          subjectCode: tb.subjectCode,
        },
      });
    } catch (err) {
      const msg = getLocalizedErrorMessage(
        err,
        t,
        isEn ? "Failed to open textbook PDF reader" : "打开内置教材阅读器失败，请稍后重试",
      );
      toast.error(msg);
      setFeedback({ type: "err", text: msg });
    } finally {
      setOpeningReaderId(null);
    }
  }

  async function handleByodDocUploaded(uploaded: {
    object: { key: string; filename: string; contentType: string; size: number };
    file: File;
  }) {
    if (!detail) return;
    setUploadingDoc(true);
    setFeedback(null);
    try {
      let preparsed = null;
      try {
        preparsed = await maybePreparseFileInBrowser(uploaded.file);
      } catch {
        preparsed = null;
      }

      const parsed = await registerAndParseDocumentApi({
        r2Key: uploaded.object.key,
        filename: uploaded.object.filename,
        mimeType: uploaded.object.contentType,
        fileSize: uploaded.object.size,
        sourceType: "textbook",
        textbookId: detail.textbook.id,
        classId: targetClassId || null,
        preparsedChunks: preparsed?.chunks,
        preparsedOutline: preparsed?.outline,
        preparsedSummary: preparsed?.summaryText,
        pageCount: preparsed?.pageCount,
      });

      setTbDocs((prev) => [
        parsed.document,
        ...prev.filter((d) => d.id !== parsed.document.id),
      ]);
      void loadWorkbench();
      setFeedback({
        type: "ok",
        text:
          parsed.document.parseStatus === "needs_ocr"
            ? isEn
              ? "Uploaded scanned PDF. Open reader to run Vision OCR on scanned pages."
              : "已上传扫描版 PDF，请点击「在线阅读与批注」触发视觉识别。"
            : isEn
              ? `Uploaded & parsed "${parsed.document.filename}" (${parsed.document.wordCount} words).`
              : `已上传并解析「${parsed.document.filename}」（共提取 ${parsed.document.wordCount} 字）。`,
      });
    } catch (err) {
      setFeedback({ type: "err", text: getLocalizedErrorMessage(err, t) });
    } finally {
      setUploadingDoc(false);
    }
  }

  async function handleDeleteByodDoc(docId: string) {
    const targetDoc = tbDocs.find((d) => d.id === docId);
    const ok = await confirm({
      title: isEn ? "Delete this handout?" : "确认删除这份讲义？",
      description: isEn
        ? `Delete "${targetDoc?.filename ?? "document"}" and its extracted text & annotations? This action cannot be undone.`
        : `删除讲义「${targetDoc?.filename ?? "文档"}」后，其解析文本与批注将一并清除且不可恢复。`,
      confirmLabel: isEn ? "Delete" : "确认删除",
      variant: "danger",
    });
    if (!ok) return;
    try {
      await deleteDocumentApi(docId);
      setTbDocs((prev) => prev.filter((d) => d.id !== docId));
      setFeedback({
        type: "ok",
        text: isEn ? "Handout deleted." : "已删除讲义。",
      });
    } catch (err) {
      setFeedback({ type: "err", text: getLocalizedErrorMessage(err, t) });
    }
  }

  const loadCatalog = useCallback(
    async (signal?: AbortSignal) => {
      setLoadingCatalog(true);
      setCatalogError(null);
      try {
        const res = await fetchTextbooks(
          {
            region: regionFilter || undefined,
            stage: stageFilter || undefined,
            schoolSystem: schoolSystemFilter || undefined,
            grade: gradeFilter ? Number(gradeFilter) : undefined,
            subject: subjectFilter || undefined,
            hasPdf: hasPdfOnly ? true : undefined,
            q: searchQuery.trim() || undefined,
          },
          signal,
        );
        if (signal?.aborted) return;
        setTextbooks(res.textbooks);
        if (res.facets) setFacets(res.facets);
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return;
        setTextbooks([]);
        setCatalogError(getLocalizedErrorMessage(err, t, t.common.loadFailed));
      } finally {
        if (!signal?.aborted) setLoadingCatalog(false);
      }
    },
    [
      regionFilter,
      stageFilter,
      schoolSystemFilter,
      gradeFilter,
      subjectFilter,
      hasPdfOnly,
      searchQuery,
      t,
    ],
  );

  const hasLoadedCatalogOnceRef = useRef(false);
  const prevSearchQueryRef = useRef(searchQuery);

  useEffect(() => {
    if (!catalogModalOpen) return;
    const controller = new AbortController();
    const isInitialLoad = !hasLoadedCatalogOnceRef.current;
    const searchChanged = prevSearchQueryRef.current !== searchQuery;
    hasLoadedCatalogOnceRef.current = true;
    prevSearchQueryRef.current = searchQuery;

    if (isInitialLoad || !searchChanged) {
      void loadCatalog(controller.signal);
      return () => {
        controller.abort();
      };
    }

    const timer = setTimeout(() => {
      void loadCatalog(controller.signal);
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [catalogModalOpen, loadCatalog, searchQuery]);

  const loadDetail = useCallback(
    async (tbId: string, signal?: AbortSignal) => {
      setLoadingDetail(true);
      setDetailError(null);
      try {
        const res = await fetchTextbookDetail(tbId, signal);
        if (signal?.aborted) return;
        setDetail(res);
        const initialExpanded: Record<string, boolean> = {};
        for (const unit of res.chapters) {
          initialExpanded[unit.id] = true;
        }
        setExpandedUnitIds(initialExpanded);
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return;
        setDetail(null);
        setDetailError(getLocalizedErrorMessage(err, t, t.common.loadFailed));
      } finally {
        if (!signal?.aborted) setLoadingDetail(false);
      }
    },
    [t],
  );

  useEffect(() => {
    if (!selectedTextbookId) {
      setDetail(null);
      setDetailError(null);
      return;
    }
    const controller = new AbortController();
    void loadDetail(selectedTextbookId, controller.signal);
    return () => controller.abort();
  }, [selectedTextbookId, loadDetail]);

  const boundTextbookIds = useMemo(() => new Set(bindings.map((b) => b.textbookId)), [bindings]);
  const workbenchTextbookIds = useMemo(
    () => new Set(workbenchItems.map((it) => it.textbook.id)),
    [workbenchItems],
  );
  const shelfTextbookIds = useMemo(
    () =>
      new Set(
        workbenchItems
          .filter((it) => it.sources.includes("shelf"))
          .map((it) => it.textbook.id),
      ),
    [workbenchItems],
  );

  const workbenchSubjects = useMemo(() => {
    const map = new Map<string, { code: string; zh: string; en: string; count: number }>();
    for (const item of workbenchItems) {
      const tb = item.textbook;
      const existing = map.get(tb.subjectCode);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(tb.subjectCode, {
          code: tb.subjectCode,
          zh: tb.subjectZh,
          en: tb.subjectEn,
          count: 1,
        });
      }
    }
    return Array.from(map.values());
  }, [workbenchItems]);

  const filteredWorkbenchItems = useMemo(() => {
    const q = workbenchSearchQuery.trim().toLowerCase();
    return workbenchItems.filter((item) => {
      const tb = item.textbook;
      if (workbenchHasPdfOnly && !tb.hasPdf) return false;
      if (workbenchSubjectFilter && tb.subjectCode !== workbenchSubjectFilter) return false;
      if (!q) return true;
      const hay = [
        tb.titleZh,
        tb.titleEn,
        tb.subjectZh,
        tb.subjectEn,
        tb.publisher,
        tb.editionName,
        ...item.bindings.map((b) => `${b.className} ${b.classNameEn}`),
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [workbenchHasPdfOnly, workbenchItems, workbenchSearchQuery, workbenchSubjectFilter]);

  const hasActiveWorkbenchFilter =
    workbenchHasPdfOnly ||
    Boolean(workbenchSubjectFilter) ||
    Boolean(workbenchSearchQuery.trim());

  const resetWorkbenchFilters = useCallback(() => {
    setWorkbenchSearchQuery("");
    setWorkbenchSubjectFilter("");
    setWorkbenchHasPdfOnly(false);
  }, []);

  useEffect(() => {
    if (loadingWorkbench) return;
    if (filteredWorkbenchItems.length === 0) {
      if (hasActiveWorkbenchFilter || (workbenchItems.length === 0 && !initialTextbookId)) {
        if (selectedTextbookId !== "") {
          setSelectedTextbookId("");
        }
        setDetail(null);
        setDetailError(null);
      }
      return;
    }
    const stillVisible =
      selectedTextbookId !== "" &&
      filteredWorkbenchItems.some((item) => item.textbook.id === selectedTextbookId);
    if (!stillVisible && (hasActiveWorkbenchFilter || selectedTextbookId === "")) {
      setSelectedTextbookId(filteredWorkbenchItems[0].textbook.id);
    }
  }, [
    filteredWorkbenchItems,
    hasActiveWorkbenchFilter,
    initialTextbookId,
    loadingWorkbench,
    selectedTextbookId,
    workbenchItems.length,
  ]);

  async function handleAddToWorkbench(textbookIds: string[]) {
    const uniqueIds = Array.from(new Set(textbookIds.filter(Boolean)));
    if (uniqueIds.length === 0) return;
    if (uniqueIds.length === 1) {
      setShelfActionBusyId(uniqueIds[0]);
    } else {
      setBatchAddingBusy(true);
    }
    setFeedback(null);
    try {
      await addWorkbenchTextbooks({ textbookIds: uniqueIds });
      await loadWorkbench();
      setSelectedCatalogIds((prev) => {
        const next = new Set(prev);
        for (const id of uniqueIds) next.delete(id);
        return next;
      });
      if (!selectedTextbookId && uniqueIds[0]) {
        setSelectedTextbookId(uniqueIds[0]);
      }
      toast.success(t.textbooks.addedToWorkbenchSuccess);
    } catch (err) {
      const msg = getLocalizedErrorMessage(err, t, t.common.loadFailed);
      toast.error(msg);
      setFeedback({ type: "err", text: msg });
    } finally {
      setShelfActionBusyId(null);
      setBatchAddingBusy(false);
    }
  }

  async function handleRemoveFromWorkbench(item: WorkbenchTextbookItem) {
    const tb = item.textbook;
    const title = pick(tb.titleZh, tb.titleEn);
    const ok = await confirm({
      title: t.textbooks.removeFromWorkbenchConfirmTitle,
      description: t.textbooks.removeFromWorkbenchConfirmDesc.replace("{title}", title),
      variant: "danger",
    });
    if (!ok) return;
    setShelfActionBusyId(tb.id);
    setFeedback(null);
    try {
      await removeWorkbenchTextbook(tb.id);
      await loadWorkbench();
      toast.success(t.textbooks.removedFromWorkbenchSuccess);
    } catch (err) {
      const msg = getLocalizedErrorMessage(err, t, t.common.loadFailed);
      toast.error(msg);
      setFeedback({ type: "err", text: msg });
    } finally {
      setShelfActionBusyId(null);
    }
  }

  async function handleBindCatalogTextbook(tb: TextbookSummary) {
    if (!targetClassId) return;
    setShelfActionBusyId(tb.id);
    setFeedback(null);
    try {
      await upsertTextbookBinding({
        classId: targetClassId,
        textbookId: tb.id,
        subjectCode: tb.subjectCode,
      });
      await Promise.all([loadBindings(), loadWorkbench()]);
      if (!selectedTextbookId) {
        setSelectedTextbookId(tb.id);
      }
      toast.success(t.textbooks.boundSuccess);
    } catch (err) {
      const msg = getLocalizedErrorMessage(err, t, t.textbooks.bindFailed);
      toast.error(msg);
      setFeedback({ type: "err", text: msg });
    } finally {
      setShelfActionBusyId(null);
    }
  }

  const existingSameSubjectBinding = useMemo(() => {
    if (role !== "teacher" || !detail || !targetClassId) return null;
    return (
      bindings.find(
        (b) =>
          b.classId === targetClassId &&
          b.subjectCode === detail.textbook.subjectCode &&
          b.textbookId !== detail.textbook.id,
      ) ?? null
    );
  }, [bindings, detail, role, targetClassId]);

  const normalizedWeakPoints = useMemo(
    () => weakKnowledgePoints.map((kp) => kp.trim().toLowerCase()).filter(Boolean),
    [weakKnowledgePoints],
  );

  const isWeakKnowledgePoint = useCallback(
    (kp: string) => {
      if (normalizedWeakPoints.length === 0) return false;
      const lower = kp.trim().toLowerCase();
      return normalizedWeakPoints.some((wp) => lower.includes(wp) || wp.includes(lower));
    },
    [normalizedWeakPoints],
  );

  const stageGrades = useMemo(() => {
    if (stageFilter === "elementary") return [1, 2, 3, 4, 5, 6];
    if (stageFilter === "middle") return [6, 7, 8, 9];
    if (stageFilter === "high") return [10, 11, 12];
    return [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  }, [stageFilter]);

  function formatSchoolSystem(system: string): string {
    if (system === "5-4") return t.textbooks.schoolSystem54;
    if (system === "6-3") return t.textbooks.schoolSystem63;
    if (system === "unified") return t.textbooks.schoolSystemUnified;
    if (system.includes("5-4") && system.includes("6-3")) return t.textbooks.schoolSystemBoth;
    return system;
  }

  function formatGrade(grade: number): string {
    return t.textbooks.gradeFormat.replace("{grade}", String(grade));
  }

  useEffect(() => {
    if (!initialTextbookId && !initialSubjectCode) return;
    if (initialSubjectCode) {
      setWorkbenchSubjectFilter(initialSubjectCode);
    }
    if (initialTextbookId) {
      setSelectedTextbookId(initialTextbookId);
      if (autoOpenReader) {
        pendingAutoOpenRef.current = {
          textbookId: initialTextbookId,
          chapterId: initialChapterId ?? null,
          pageNumber: initialPageNumber ?? null,
        };
      }
    }
    onConsumeInitialSelection?.();
  }, [
    autoOpenReader,
    initialChapterId,
    initialPageNumber,
    initialSubjectCode,
    initialTextbookId,
    onConsumeInitialSelection,
  ]);

  useEffect(() => {
    const pending = pendingAutoOpenRef.current;
    if (!pending || !detail || detail.textbook.id !== pending.textbookId) return;
    pendingAutoOpenRef.current = null;
    if (detail.textbook.hasPdf) {
      void handleOpenBuiltinReader(detail.textbook, {
        initialPage: pending.pageNumber,
        initialChapterId: pending.chapterId,
        chapters: detail.chapters,
      });
    }
  }, [detail]);

  function handleSelectTextbookCard(tbId: string) {
    setSelectedTextbookId(tbId);
    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      requestAnimationFrame(() => {
        safeScrollIntoView(detailRef.current, { behavior: "smooth", block: "start" });
      });
    }
  }

  async function handleBindToClass() {
    if (!detail || !targetClassId) return;
    setBindingBusy(true);
    setFeedback(null);
    try {
      await upsertTextbookBinding({
        classId: targetClassId,
        textbookId: detail.textbook.id,
        subjectCode: detail.textbook.subjectCode,
      });
      await Promise.all([loadBindings(), loadWorkbench()]);
      setFeedback({ type: "ok", text: t.textbooks.boundSuccess });
    } catch (err) {
      setFeedback({
        type: "err",
        text: getLocalizedErrorMessage(err, t, t.textbooks.bindFailed),
      });
    } finally {
      setBindingBusy(false);
    }
  }

  async function handleUnbind(binding: ClassTextbookBindingItem) {
    const tb = binding.textbook;
    const title = tb ? pick(tb.titleZh, tb.titleEn) : binding.subjectZh || binding.textbookId;
    const ok = await confirm({
      title: t.textbooks.unbindConfirmTitle,
      description: t.textbooks.unbindConfirmDesc.replace("{title}", title),
      variant: "danger",
    });
    if (!ok) return;
    setFeedback(null);
    try {
      await deleteTextbookBinding(binding.id);
      await Promise.all([loadBindings(), loadWorkbench()]);
      setFeedback({ type: "ok", text: t.textbooks.unboundSuccess });
    } catch (err) {
      setFeedback({
        type: "err",
        text: getLocalizedErrorMessage(err, t, t.textbooks.unbindFailed),
      });
    }
  }

  function buildParentChapterPrompt(
    textbook: TextbookSummary,
    chapter: TextbookChapterNode,
  ): string {
    const tbTitle = pick(textbook.titleZh, textbook.titleEn);
    const chTitle = pick(chapter.titleZh, chapter.titleEn);
    const kps = (chapter.keyPoints ?? []).join("、");
    if (locale === "en") {
      return `Please provide practical home coaching tips for "${tbTitle} - ${chTitle}"${kps ? ` (Key points: ${kps})` : ""}.`;
    }
    return `请针对教材《${tbTitle}》的「${chTitle}」${kps ? `（核心知识点：${kps}）` : ""}，结合孩子的近期学习情况，给出具体可执行的家庭辅导与巩固建议。`;
  }

  const boundBannerTitle =
    role === "teacher"
      ? t.textbooks.boundBannerTitleTeacher
      : role === "student"
        ? t.textbooks.boundBannerTitleStudent
        : t.textbooks.boundBannerTitleParent;

  const workbenchHeaderTitle =
    role === "teacher"
      ? t.textbooks.workbenchTitleTeacher
      : role === "student"
        ? t.textbooks.workbenchTitleStudent
        : t.textbooks.workbenchTitleParent;

  const workbenchHeaderSubtitle =
    role === "teacher"
      ? t.textbooks.workbenchSubtitleTeacher
      : role === "student"
        ? t.textbooks.workbenchSubtitleStudent
        : t.textbooks.workbenchSubtitleParent;

  const loadStudentProgress = useCallback(
    async (textbookId: string, signal?: AbortSignal) => {
      if (role !== "student" || !textbookId) return;
      try {
        const res = await fetchStudentTextbookProgress(textbookId, signal);
        if (signal?.aborted) return;
        setTextbookProgress(res);
      } catch {
        // Non-blocking: chapter tree still renders without progress overlay
      }
    },
    [role],
  );

  useEffect(() => {
    if (role !== "student" || !selectedTextbookId) {
      setTextbookProgress(null);
      return;
    }
    const controller = new AbortController();
    void loadStudentProgress(selectedTextbookId, controller.signal);
    return () => controller.abort();
  }, [role, selectedTextbookId, loadStudentProgress]);

  async function handleCycleChapterStatus(textbookId: string, chapterId: string) {
    if (role !== "student") return;
    const current = textbookProgress?.chapters[chapterId]?.status ?? "not_started";
    const next: ChapterProgressStatus =
      current === "not_started"
        ? "in_progress"
        : current === "in_progress"
          ? "mastered"
          : "not_started";
    setUpdatingChapterId(chapterId);
    try {
      await updateStudentChapterProgress(textbookId, chapterId, { status: next });
      await loadStudentProgress(textbookId);
    } catch (err) {
      setFeedback({ type: "err", text: getLocalizedErrorMessage(err, t, t.common.loadFailed) });
    } finally {
      setUpdatingChapterId(null);
    }
  }

  async function handleToggleChapterBookmark(textbookId: string, chapterId: string) {
    if (role !== "student") return;
    const current = Boolean(textbookProgress?.chapters[chapterId]?.isBookmarked);
    setUpdatingChapterId(chapterId);
    try {
      await updateStudentChapterProgress(textbookId, chapterId, { isBookmarked: !current });
      await loadStudentProgress(textbookId);
    } catch (err) {
      setFeedback({ type: "err", text: getLocalizedErrorMessage(err, t, t.common.loadFailed) });
    } finally {
      setUpdatingChapterId(null);
    }
  }

  async function handleStartChapterPractice(
    textbook: TextbookSummary,
    chapter: TextbookChapterNode,
    knowledgePoint?: string,
  ) {
    setPracticeOpen(true);
    setPracticeLoading(true);
    setPracticeError(null);
    setPracticeErrorInfo(null);
    setPracticeSession(null);
    setPracticeAnswers({});
    const chLabel = pick(chapter.titleZh, chapter.titleEn);
    setPracticeContextLabel(knowledgePoint ? `${chLabel} · ${knowledgePoint}` : chLabel);
    try {
      const providerCfg = getActiveProviderRequestConfig(
        aiSettings ?? loadClientAISettings(currentUserId),
      );
      const res = await generateChapterPractice(textbook.id, chapter.id, {
        ...providerCfg,
        knowledgePoint,
        questionCount: 3,
        locale,
      });
      setPracticeSession(res.session);
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t, t.common.loadFailed);
      setPracticeError(info.message);
      setPracticeErrorInfo(info);
    } finally {
      setPracticeLoading(false);
    }
  }

  async function handleSubmitChapterPractice() {
    if (!practiceSession) return;
    setPracticeSubmitting(true);
    setPracticeError(null);
    try {
      const answers = practiceSession.questions.map((q) => ({
        questionId: q.id,
        answer: practiceAnswers[q.id] ?? "",
      }));
      const res = await submitPracticeAnswers(practiceSession.id, answers);
      setPracticeSession(res.session);
    } catch (err) {
      setPracticeError(getLocalizedErrorMessage(err, t, t.common.loadFailed));
    } finally {
      setPracticeSubmitting(false);
    }
  }

  function renderStudentChapterBadges(textbookId: string, chapterId: string) {
    if (role !== "student") return null;
    const item = textbookProgress?.chapters[chapterId];
    const status = item?.status ?? "not_started";
    const bookmarked = Boolean(item?.isBookmarked);
    const busy = updatingChapterId === chapterId;
    const statusLabel =
      status === "mastered"
        ? isEn
          ? "Mastered"
          : "已掌握"
        : status === "in_progress"
          ? isEn
            ? "In Progress"
            : "学习中"
          : isEn
            ? "Not Started"
            : "未学";
    const statusCls =
      status === "mastered"
        ? "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
        : status === "in_progress"
          ? "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
          : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-muted)]";
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleCycleChapterStatus(textbookId, chapterId)}
          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-semibold transition hover:opacity-85 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${statusCls}`}
          title={isEn ? "Click to cycle chapter status" : "点击切换章节学习状态"}
        >
          <CheckCircle2 className="h-3 w-3" />
          <span>{statusLabel}</span>
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleToggleChapterBookmark(textbookId, chapterId)}
          aria-label={isEn ? "Toggle bookmark" : "收藏章节"}
          className={`rounded-lg border p-1 transition disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
            bookmarked
              ? "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-amber-500"
              : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-muted)] hover:text-amber-500"
          }`}
        >
          <Star className={`h-3.5 w-3.5 ${bookmarked ? "fill-amber-400" : ""}`} />
        </button>
        {(item?.mistakeCount ?? 0) > 0 && (
          <span className="rounded-md bg-[var(--tone-danger-bg)] px-1.5 py-0.5 text-xs font-semibold text-[var(--tone-danger-ink)] tabular-nums">
            {isEn ? `Mistakes ${item!.mistakeCount}` : `错题 ${item!.mistakeCount}`}
          </span>
        )}
        {(item?.assignmentCount ?? 0) > 0 && (
          <span className="rounded-md bg-[var(--role-soft)] px-1.5 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)] tabular-nums">
            {isEn ? `Tasks ${item!.assignmentCount}` : `作业 ${item!.assignmentCount}`}
          </span>
        )}
      </div>
    );
  }

  function renderChapterActions(textbook: TextbookSummary, chapter: TextbookChapterNode) {
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {renderStudentChapterBadges(textbook.id, chapter.id)}
        {role === "student" && (
          <button
            type="button"
            onClick={() => void handleStartChapterPractice(textbook, chapter)}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-2.5 py-1 text-xs font-semibold text-[var(--tone-success-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
          >
            <PenLine className="h-3 w-3" />
            <span>{isEn ? "Practice" : "同步练习"}</span>
          </button>
        )}
        {role === "teacher" && onPrepLesson && (
          <button
            type="button"
            onClick={() =>
              onPrepLesson({
                textbook,
                chapter,
                classId: targetClassId || undefined,
              })
            }
            className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-1 text-xs font-semibold text-white transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
          >
            <Sparkles className="h-3 w-3" />
            <span>{t.textbooks.ctaPrepLesson}</span>
          </button>
        )}
        {role === "teacher" && onAssignFromChapter && (
          <button
            type="button"
            onClick={() =>
              onAssignFromChapter({
                textbook,
                chapter,
                classId: targetClassId || undefined,
              })
            }
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
          >
            <ClipboardCheck className="h-3 w-3" />
            <span>{t.textbooks.ctaAssignHomework}</span>
          </button>
        )}
        {role === "student" && onStartTutor && (
          <button
            type="button"
            onClick={() =>
              onStartTutor({
                textbook,
                chapter,
                knowledgePoint: chapter.keyPoints?.[0],
              })
            }
            className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-1 text-xs font-semibold text-white transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
          >
            <Sparkles className="h-3 w-3" />
            <span>{t.textbooks.ctaStartTutor}</span>
          </button>
        )}
        {role === "parent" && onParentAskAI && (
          <button
            type="button"
            onClick={() =>
              onParentAskAI({
                textbook,
                chapter,
                prompt: buildParentChapterPrompt(textbook, chapter),
              })
            }
            className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-1 text-xs font-semibold text-white transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
          >
            <Sparkles className="h-3 w-3" />
            <span>{t.parent.textbookAskAiBtn}</span>
          </button>
        )}
        {role === "parent" && onParentContactTeacher && (
          <button
            type="button"
            onClick={() =>
              onParentContactTeacher({
                textbook,
                chapter,
                subjectHint: textbook.subjectZh,
                subjectHintEn: textbook.subjectEn,
              })
            }
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
          >
            <MessageSquare className="h-3 w-3" />
            <span>{t.parent.textbookContactTeacherBtn}</span>
          </button>
        )}
      </div>
    );
  }

  const workbenchEmptyDesc =
    role === "teacher"
      ? t.textbooks.workbenchEmptyTeacher
      : role === "parent"
        ? t.textbooks.workbenchEmptyParent
        : t.textbooks.workbenchEmptyStudent;

  const toggleCatalogSelection = (tbId: string) => {
    setSelectedCatalogIds((prev) => {
      const next = new Set(prev);
      if (next.has(tbId)) {
        next.delete(tbId);
      } else {
        next.add(tbId);
      }
      return next;
    });
  };

  return (
    <div className="space-y-5">
      {/* Compact Role-Aware Matte Header Card */}
      <div className={`${surfaceClass} p-5`}>
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)]">
              <BookMarked className="h-3.5 w-3.5 text-[var(--role-primary)]" />
              <span>{t.textbooks.curriculumBannerBadge}</span>
            </div>
            <h2 className="mt-2 text-xl font-bold tracking-tight text-[var(--ink-primary)]">
              {workbenchHeaderTitle}
            </h2>
            <p className="mt-1 max-w-3xl text-xs leading-relaxed text-[var(--ink-secondary)] sm:text-sm">
              {workbenchHeaderSubtitle}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              data-testid="textbook-open-catalog-modal"
              onClick={() => setCatalogModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1 sm:text-sm"
            >
              <Plus className="h-4 w-4" />
              <span>{t.textbooks.openCatalogModalBtn}</span>
            </button>
            <div className="flex items-start gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-xs leading-relaxed text-[var(--ink-secondary)] md:max-w-xs">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--role-primary)]" />
              <span>{t.textbooks.copyrightNotice}</span>
            </div>
          </div>
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-xl border px-4 py-2.5 text-sm font-medium ${
            feedback.type === "ok"
              ? "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
              : "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Bound Class Textbooks Banner (shown when current role has class bindings) */}
      {bindings.length > 0 && (
        <div className={`${surfaceClass} p-4 sm:p-5`}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Link2 className="h-4 w-4 text-[var(--role-primary)]" />
              <h3 className="text-sm font-semibold text-[var(--ink-primary)]">{boundBannerTitle}</h3>
            </div>
            <span className="rounded-full bg-[var(--role-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)] tabular-nums">
              {bindings.length}
            </span>
          </div>

          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {bindings.map((binding) => {
              const tb = binding.textbook;
              const fallbackFlat = binding as unknown as {
                titleZh?: string;
                titleEn?: string;
                editionName?: string;
                publisher?: string;
                regionCode?: string;
              };
              const regionLabel = tb
                ? pick(tb.regionNameZh, tb.regionNameEn)
                : fallbackFlat.regionCode || "";
              const schoolSystemLabel = tb?.schoolSystem
                ? formatSchoolSystem(tb.schoolSystem)
                : "";
              const metaRight = [regionLabel, schoolSystemLabel].filter(Boolean).join(" · ");
              const titleText = tb
                ? pick(tb.titleZh, tb.titleEn)
                : pick(
                    fallbackFlat.titleZh || binding.subjectZh || binding.textbookId,
                    fallbackFlat.titleEn ||
                      fallbackFlat.titleZh ||
                      binding.subjectZh ||
                      binding.textbookId,
                  );
              const editionLine = [
                tb?.editionName || fallbackFlat.editionName || "",
                tb?.publisher || fallbackFlat.publisher || "",
              ]
                .filter(Boolean)
                .join(" · ");

              return (
                <div
                  key={binding.id}
                  className="flex flex-col justify-between gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-3.5 transition hover:border-[var(--role-primary)]"
                >
                  <button
                    type="button"
                    onClick={() => handleSelectTextbookCard(binding.textbookId)}
                    className="rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="rounded-md bg-[var(--role-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)]">
                        {pick(binding.className, binding.classNameEn)}
                      </span>
                      {metaRight && (
                        <span className="text-xs font-medium text-[var(--ink-muted)]">
                          {metaRight}
                        </span>
                      )}
                    </div>
                    <p className="mt-1.5 text-sm font-semibold text-[var(--ink-primary)]">
                      {titleText}
                    </p>
                    {editionLine && (
                      <p className="mt-0.5 text-xs text-[var(--ink-muted)]">{editionLine}</p>
                    )}
                  </button>
                  <div className="flex items-center justify-between gap-2 pt-1">
                    {tb?.hasPdf ? (
                      <button
                        type="button"
                        disabled={openingReaderId === tb.id}
                        onClick={() => void handleOpenBuiltinReader(tb)}
                        className="inline-flex items-center gap-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-1 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                      >
                        {openingReaderId === tb.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <BookOpen className="h-3 w-3" />
                        )}
                        <span>{isEn ? "Read PDF" : "开始阅读"}</span>
                      </button>
                    ) : (
                      <span />
                    )}
                    {role === "teacher" && (
                      <button
                        type="button"
                        onClick={() => void handleUnbind(binding)}
                        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[var(--tone-danger-ink)] hover:bg-[var(--tone-danger-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {t.textbooks.unbindBtn}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Compact Workbench Filter Bar (filters only the user's converged textbooks) */}
      <div className={`${surfaceClass} space-y-3 p-4`}>
        {workbenchSubjects.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              aria-pressed={workbenchSubjectFilter === ""}
              onClick={() => setWorkbenchSubjectFilter("")}
              className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                workbenchSubjectFilter === ""
                  ? "border-[var(--role-primary)] bg-[var(--role-soft)] font-semibold text-[var(--role-soft-ink)]"
                  : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {t.textbooks.allSubjects}
            </button>
            {workbenchSubjects.map((subj) => {
              const active = workbenchSubjectFilter === subj.code;
              return (
                <button
                  key={subj.code}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setWorkbenchSubjectFilter(active ? "" : subj.code)}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                    active
                      ? "border-[var(--role-primary)] bg-[var(--role-soft)] font-semibold text-[var(--role-soft-ink)]"
                      : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <span>{isEn ? subj.en : subj.zh}</span>
                  <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                    {subj.count}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[var(--ink-muted)]" />
            <input
              type="text"
              data-testid="textbook-workbench-search"
              value={workbenchSearchQuery}
              onChange={(e) => setWorkbenchSearchQuery(e.target.value)}
              placeholder={t.textbooks.workbenchSearchPlaceholder}
              className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] py-2 pl-9 pr-3 text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
            />
          </div>

          <button
            type="button"
            data-testid="textbook-has-pdf-toggle"
            aria-pressed={workbenchHasPdfOnly}
            onClick={() => setWorkbenchHasPdfOnly((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
              workbenchHasPdfOnly
                ? "border-[var(--role-primary)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
            }`}
          >
            <FileCheck2 className="h-3.5 w-3.5 text-[var(--role-primary)]" />
            <span>{isEn ? "Readable PDF Only" : "仅看可在线阅读（含 PDF）"}</span>
          </button>

          {/* Bookshelf / Compact List View Toggle */}
          <div className="inline-flex rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-0.5">
            <button
              type="button"
              data-testid="textbook-view-shelf"
              aria-pressed={viewMode === "shelf"}
              onClick={() => setViewMode("shelf")}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                viewMode === "shelf"
                  ? "bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-2xs"
                  : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
              title={isEn ? "Bookshelf card view" : "书架卡片视图"}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{isEn ? "Bookshelf" : "书架"}</span>
            </button>
            <button
              type="button"
              data-testid="textbook-view-list"
              aria-pressed={viewMode === "list"}
              onClick={() => setViewMode("list")}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                viewMode === "list"
                  ? "bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-2xs"
                  : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
              title={isEn ? "Compact list view" : "紧凑列表视图"}
            >
              <List className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{isEn ? "List" : "列表"}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Split: Converged Role Workbench Bookshelf + Detail & Chapter Workflow Panel */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Converged Workbench Bookshelf Grid or Compact List */}
        <div className={`${surfaceClass} min-w-0 p-4 lg:col-span-6`}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
              {t.textbooks.workbenchListTitle}
            </h3>
            <div className="flex items-center gap-2">
              <span
                data-testid="textbook-workbench-count"
                className="rounded-full bg-[var(--surface-muted)] px-2.5 py-0.5 text-xs font-medium text-[var(--ink-secondary)] tabular-nums"
              >
                {t.textbooks.catalogCount.replace(
                  "{count}",
                  String(filteredWorkbenchItems.length),
                )}
              </span>
              <button
                type="button"
                onClick={() => setCatalogModalOpen(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-1 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                <Plus className="h-3 w-3" />
                <span>{t.textbooks.addToWorkbenchBtn}</span>
              </button>
            </div>
          </div>

          {workbenchError && (
            <div className="mb-3">
              <InlineErrorAlert
                message={workbenchError}
                retryLabel={t.common.retry}
                onRetry={() => void loadWorkbench()}
              />
            </div>
          )}

          {loadingWorkbench ? (
            <CardListSkeleton count={3} />
          ) : workbenchItems.length === 0 ? (
            <div data-testid="textbook-workbench-empty">
              <EmptyState
                illustration="assignments"
                title={t.textbooks.workbenchEmptyTitle}
                description={workbenchEmptyDesc}
                action={
                  <button
                    type="button"
                    data-testid="textbook-empty-open-catalog"
                    onClick={() => setCatalogModalOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2 text-xs font-semibold text-white transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                  >
                    <Plus className="h-4 w-4" />
                    <span>{t.textbooks.openCatalogModalBtn}</span>
                  </button>
                }
              />
            </div>
          ) : filteredWorkbenchItems.length === 0 ? (
            <EmptyState
              illustration="assignments"
              title={t.textbooks.emptyCatalog}
              compact
              action={
                <button
                  type="button"
                  onClick={() => {
                    setWorkbenchSearchQuery("");
                    setWorkbenchSubjectFilter("");
                    setWorkbenchHasPdfOnly(false);
                  }}
                  className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                >
                  {isEn ? "Reset Filters" : "重置筛选"}
                </button>
              }
            />
          ) : (
            <ContentFadeIn>
              {viewMode === "shelf" ? (
                <div
                  data-testid="textbook-bookshelf-grid"
                  className="grid max-h-[760px] grid-cols-1 gap-3.5 overflow-y-auto pr-1 sm:grid-cols-2"
                >
                  {filteredWorkbenchItems.map((item) => {
                    const tb = item.textbook;
                    const selected = tb.id === selectedTextbookId;
                    const accent = getCoverAccentStyle(tb.coverAccent, tb.subjectCode);
                    const pdfSizeLabel = formatPdfFileSize(tb.pdfFileSize);
                    const isOpeningThis = openingReaderId === tb.id;
                    const isRemovingThis = shelfActionBusyId === tb.id;

                    return (
                      <article
                        key={tb.id}
                        data-testid={`workbench-textbook-card-${tb.id}`}
                        className={`group relative flex flex-col justify-between overflow-hidden rounded-xl border bg-[var(--surface-card)] transition ${
                          selected
                            ? "border-[var(--role-primary)] ring-1 ring-[var(--role-primary)]/40"
                            : "border-[var(--surface-border)] hover:border-[var(--role-border)]"
                        }`}
                      >
                        {/* Subtle matte left book spine */}
                        <span
                          aria-hidden="true"
                          className={`absolute inset-y-0 left-0 w-1.5 ${accent.spine}`}
                        />

                        {/* Book cover clickable body -> opens outline & workflow detail */}
                        <button
                          type="button"
                          onClick={() => handleSelectTextbookCard(tb.id)}
                          className="flex flex-1 flex-col justify-between p-3.5 pl-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--role-primary)]"
                        >
                          <div>
                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                              <span className="inline-flex items-center gap-1.5 rounded-md border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-0.5 text-xs font-semibold text-[var(--ink-primary)]">
                                <span
                                  aria-hidden="true"
                                  className={`h-1.5 w-1.5 rounded-full ${accent.spine}`}
                                />
                                {pick(tb.subjectZh, tb.subjectEn)}
                              </span>
                              <span className="rounded-md bg-[var(--surface-muted)] px-1.5 py-0.5 text-xs font-semibold text-[var(--ink-secondary)]">
                                {formatGrade(tb.gradeLevel)} · {pick(tb.semester, tb.semesterEn)}
                              </span>
                            </div>

                            <h4 className="mt-2.5 line-clamp-2 text-sm font-bold leading-snug text-[var(--ink-primary)]">
                              <HighlightText
                                text={pick(tb.titleZh, tb.titleEn)}
                                query={workbenchSearchQuery}
                              />
                            </h4>

                            {/* Source badges (class binding / shelf / child shelf / uploaded handout) */}
                            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
                              {item.sources.includes("class_binding") && (
                                <span className="inline-flex items-center gap-0.5 rounded bg-[var(--role-soft)] px-1.5 py-0.5 font-semibold text-[var(--role-soft-ink)]">
                                  <CheckCircle2 className="h-2.5 w-2.5" />
                                  {item.bindings.length > 0
                                    ? item.bindings
                                        .map((b) => pick(b.className, b.classNameEn))
                                        .join(" / ")
                                    : t.textbooks.sourceClassBinding}
                                </span>
                              )}
                              {item.sources.includes("shelf") && (
                                <span className="rounded border border-[var(--surface-border)] bg-[var(--surface-muted)] px-1.5 py-0.5 font-medium text-[var(--ink-secondary)]">
                                  {t.textbooks.sourcePersonalShelf}
                                </span>
                              )}
                              {item.sources.includes("child_shelf") && (
                                <span className="rounded bg-[var(--tone-info-bg)] px-1.5 py-0.5 font-semibold text-[var(--tone-info-ink)]">
                                  {t.textbooks.sourceChildShelf}
                                </span>
                              )}
                              {item.sources.includes("uploaded") && (
                                <span className="rounded bg-[var(--tone-warning-bg)] px-1.5 py-0.5 font-semibold text-[var(--tone-warning-ink)]">
                                  {t.textbooks.sourceUploadedHandout}
                                  {item.uploadedDocCount > 0 ? ` (${item.uploadedDocCount})` : ""}
                                </span>
                              )}
                              {tb.hasPdf && (
                                <span className="inline-flex items-center gap-0.5 rounded border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-1.5 py-0.5 font-semibold text-[var(--tone-success-ink)]">
                                  <FileCheck2 className="h-2.5 w-2.5" />
                                  {isEn ? "HD PDF" : "内置高清 PDF"}
                                </span>
                              )}
                            </div>
                          </div>

                          <p className="mt-3 text-xs text-[var(--ink-muted)]">
                            {tb.publisher} · {tb.revisionYear}
                            {pdfSizeLabel ? ` · ${pdfSizeLabel}` : ""}
                          </p>
                        </button>

                        {/* Bottom Book Footer with Direct One-Click Reader CTA + Remove from Shelf */}
                        <div className="flex items-center justify-between gap-2 border-t border-[var(--surface-border)] bg-[var(--surface-muted)]/60 px-3.5 py-2 pl-4">
                          <div className="flex min-w-0 items-center gap-1.5">
                            {item.sources.includes("shelf") ? (
                              <button
                                type="button"
                                data-testid={`workbench-remove-btn-${tb.id}`}
                                disabled={isRemovingThis}
                                onClick={() => void handleRemoveFromWorkbench(item)}
                                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--tone-danger-bg)] hover:text-[var(--tone-danger-ink)] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                                title={t.textbooks.removeFromWorkbenchBtn}
                              >
                                <Trash2 className="h-3 w-3" />
                                <span>{t.textbooks.removeFromWorkbenchBtn}</span>
                              </button>
                            ) : (
                              <span className="truncate text-xs font-medium text-[var(--ink-muted)]">
                                {pick(tb.regionNameZh, tb.regionNameEn)}
                              </span>
                            )}
                          </div>
                          {tb.hasPdf ? (
                            <button
                              type="button"
                              data-testid={`textbook-read-btn-${tb.id}`}
                              disabled={isOpeningThis}
                              onClick={() => void handleOpenBuiltinReader(tb)}
                              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-1 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                            >
                              {isOpeningThis ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <BookOpen className="h-3 w-3" />
                              )}
                              <span>{isEn ? "Start Reading" : "开始阅读"}</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleSelectTextbookCard(tb.id)}
                              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                            >
                              <span>{isEn ? "Outline" : "查看目录"}</span>
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <div
                  data-testid="textbook-compact-list"
                  className="max-h-[760px] space-y-2 overflow-y-auto pr-1"
                >
                  {filteredWorkbenchItems.map((item) => {
                    const tb = item.textbook;
                    const selected = tb.id === selectedTextbookId;
                    const accent = getCoverAccentStyle(tb.coverAccent, tb.subjectCode);
                    const pdfSizeLabel = formatPdfFileSize(tb.pdfFileSize);
                    const isOpeningThis = openingReaderId === tb.id;
                    const isRemovingThis = shelfActionBusyId === tb.id;

                    return (
                      <div
                        key={tb.id}
                        data-testid={`workbench-textbook-row-${tb.id}`}
                        className={`relative flex items-center justify-between gap-3 overflow-hidden rounded-xl border p-3 pl-4 transition ${
                          selected
                            ? "border-[var(--role-primary)] bg-[var(--role-soft)]/50"
                            : "border-[var(--surface-border)] bg-[var(--surface-card)] hover:bg-[var(--surface-muted)]/60"
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`absolute inset-y-0 left-0 w-1 ${accent.spine}`}
                        />
                        <button
                          type="button"
                          onClick={() => handleSelectTextbookCard(tb.id)}
                          className="min-w-0 flex-1 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center gap-1 rounded border border-[var(--surface-border)] bg-[var(--surface-muted)] px-1.5 py-0.5 text-xs font-semibold text-[var(--ink-primary)]">
                              <span
                                aria-hidden="true"
                                className={`h-1.5 w-1.5 rounded-full ${accent.spine}`}
                              />
                              {pick(tb.subjectZh, tb.subjectEn)}
                            </span>
                            <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-xs font-medium text-[var(--ink-secondary)]">
                              {formatGrade(tb.gradeLevel)} · {pick(tb.semester, tb.semesterEn)}
                            </span>
                            {tb.hasPdf && (
                              <span className="rounded bg-[var(--tone-success-bg)] px-1.5 py-0.5 text-xs font-semibold text-[var(--tone-success-ink)]">
                                {isEn ? "PDF" : "内置 PDF"}
                                {pdfSizeLabel ? ` · ${pdfSizeLabel}` : ""}
                              </span>
                            )}
                            {item.sources.includes("class_binding") && (
                              <span className="inline-flex items-center gap-0.5 rounded bg-[var(--role-soft)] px-1.5 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)]">
                                <CheckCircle2 className="h-2.5 w-2.5" />
                                {t.textbooks.sourceClassBinding}
                              </span>
                            )}
                            {item.sources.includes("shelf") && (
                              <span className="rounded border border-[var(--surface-border)] bg-[var(--surface-muted)] px-1.5 py-0.5 text-xs font-medium text-[var(--ink-secondary)]">
                                {t.textbooks.sourcePersonalShelf}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 truncate text-sm font-semibold text-[var(--ink-primary)]">
                            <HighlightText
                              text={pick(tb.titleZh, tb.titleEn)}
                              query={workbenchSearchQuery}
                            />
                          </p>
                          <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                            {tb.revisionLabel || tb.editionName} · {tb.publisher} ·{" "}
                            {tb.revisionYear}
                          </p>
                        </button>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {item.sources.includes("shelf") && (
                            <button
                              type="button"
                              disabled={isRemovingThis}
                              onClick={() => void handleRemoveFromWorkbench(item)}
                              title={t.textbooks.removeFromWorkbenchBtn}
                              className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-1.5 text-[var(--ink-muted)] hover:bg-[var(--tone-danger-bg)] hover:text-[var(--tone-danger-ink)] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {tb.hasPdf && (
                            <button
                              type="button"
                              disabled={isOpeningThis}
                              onClick={() => void handleOpenBuiltinReader(tb)}
                              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-1.5 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                            >
                              {isOpeningThis ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <BookOpen className="h-3.5 w-3.5" />
                              )}
                              <span>{isEn ? "Read" : "开始阅读"}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </ContentFadeIn>
          )}
        </div>

        {/* Right: Detail & Hierarchical Chapter Tree */}
        <div ref={detailRef} className={`${surfaceClass} min-w-0 p-5 lg:col-span-6`}>
          {detailError && (
            <div className="mb-4">
              <InlineErrorAlert
                message={detailError}
                retryLabel={t.common.retry}
                onRetry={() => {
                  if (selectedTextbookId) void loadDetail(selectedTextbookId);
                }}
              />
            </div>
          )}

          {loadingDetail ? (
            <CardListSkeleton count={3} className="py-4" />
          ) : !detail ? (
            workbenchItems.length > 0 && filteredWorkbenchItems.length === 0 ? (
              <div data-testid="textbook-detail-filter-empty" className="py-6">
                <EmptyState
                  illustration="assignments"
                  title={isEn ? "No Matching Textbooks" : "暂无符合筛选条件的教材"}
                  description={
                    isEn
                      ? "No textbooks in your workbench match the current filter criteria. Reset filters to view all textbooks."
                      : "当前筛选条件下暂无匹配教材，请重置筛选以恢复完整教材列表与详情。"
                  }
                  action={
                    <button
                      type="button"
                      data-testid="textbook-detail-reset-filters"
                      onClick={resetWorkbenchFilters}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3.5 py-2 text-xs font-semibold text-[var(--ink-primary)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                    >
                      {isEn ? "Reset Filters" : "重置筛选"}
                    </button>
                  }
                />
              </div>
            ) : (
              <div className="flex min-h-[300px] flex-col items-center justify-center gap-2 text-center text-sm text-[var(--ink-muted)]">
                <BookOpen className="h-8 w-8 text-[var(--ink-muted)]/60" />
                <p>{t.textbooks.selectTextbookPrompt}</p>
              </div>
            )
          ) : (
            <ContentFadeIn className="space-y-5">
              {/* Metadata Header */}
              <div className="border-b border-[var(--surface-border)] pb-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-full bg-[var(--role-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)]">
                      {pick(detail.textbook.regionNameZh, detail.textbook.regionNameEn)}
                    </span>
                    <span className="rounded-full bg-[var(--surface-muted)] px-2.5 py-0.5 text-xs font-semibold text-[var(--ink-secondary)]">
                      {formatSchoolSystem(detail.textbook.schoolSystem)}
                    </span>
                    <span className="rounded-full bg-[var(--tone-info-bg)] px-2.5 py-0.5 text-xs font-semibold text-[var(--tone-info-ink)]">
                      {t.stages[detail.textbook.stage]} · {formatGrade(detail.textbook.gradeLevel)}{" "}
                      · {pick(detail.textbook.semester, detail.textbook.semesterEn)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {!workbenchTextbookIds.has(detail.textbook.id) && (
                      <button
                        type="button"
                        disabled={shelfActionBusyId === detail.textbook.id}
                        onClick={() => void handleAddToWorkbench([detail.textbook.id])}
                        className="inline-flex items-center gap-1 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>{t.textbooks.addToWorkbenchBtn}</span>
                      </button>
                    )}
                    {detail.textbook.hasPdf && (
                      <button
                        type="button"
                        disabled={openingReaderId === detail.textbook.id}
                        onClick={() => void handleOpenBuiltinReader(detail.textbook)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3.5 py-1.5 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                      >
                        {openingReaderId === detail.textbook.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <BookOpen className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {isEn ? "Open Built-in PDF Workbench" : "打开三栏 PDF 研读工作台"}
                        </span>
                      </button>
                    )}
                  </div>
                </div>

                <h3 className="mt-2.5 text-lg font-bold text-[var(--ink-primary)]">
                  {pick(detail.textbook.titleZh, detail.textbook.titleEn)}
                </h3>

                <div className="mt-2 grid grid-cols-1 gap-2 text-xs text-[var(--ink-secondary)] sm:grid-cols-2">
                  <div>
                    <span className="font-semibold text-[var(--ink-primary)]">
                      {t.textbooks.editionLabel}:{" "}
                    </span>
                    {detail.textbook.revisionLabel || detail.textbook.editionName} (
                    {detail.textbook.revisionYear})
                  </div>
                  <div>
                    <span className="font-semibold text-[var(--ink-primary)]">
                      {t.textbooks.publisherLabel}:{" "}
                    </span>
                    {detail.textbook.publisher}
                    {detail.textbook.pdfFileSize
                      ? ` · ${formatPdfFileSize(detail.textbook.pdfFileSize)}`
                      : ""}
                  </div>
                </div>

                <div className="mt-3 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/50 p-3 text-xs text-[var(--ink-primary)]">
                  <div className="flex items-center gap-1.5 font-semibold text-[var(--role-soft-ink)]">
                    <Compass className="h-3.5 w-3.5 text-[var(--role-primary)]" />
                    <span>{t.textbooks.curriculumStandardLabel}</span>
                  </div>
                  <p className="mt-1 leading-relaxed text-[var(--ink-secondary)]">
                    {pick(
                      detail.textbook.curriculumStandardZh,
                      detail.textbook.curriculumStandardEn,
                    )}
                  </p>
                </div>

                {/* Teacher Class Binding Control */}
                {role === "teacher" && classes.length > 0 && (
                  <div className="mt-4 space-y-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-[var(--ink-primary)]">
                        {t.textbooks.bindToClassTitle}:
                      </span>
                      <select
                        aria-label={t.textbooks.selectClassToBind}
                        value={targetClassId}
                        onChange={(e) => setTargetClassId(e.target.value)}
                        className="max-w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                      >
                        {classes.map((cls) => (
                          <option key={cls.id} value={cls.id}>
                            {pick(cls.className, cls.classNameEn)}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={bindingBusy || !targetClassId}
                        onClick={() => void handleBindToClass()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--role-primary)] px-3 py-1.5 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                      >
                        <Link2 className="h-3.5 w-3.5" />
                        {bindingBusy ? t.textbooks.bindingBtn : t.textbooks.bindBtn}
                      </button>
                    </div>
                    {existingSameSubjectBinding && (
                      <p className="flex items-start gap-1.5 text-xs font-medium text-[var(--tone-warning-ink)]">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>
                          {t.textbooks.bindOverwriteWarning.replace(
                            "{title}",
                            existingSameSubjectBinding.textbook
                              ? pick(
                                  existingSameSubjectBinding.textbook.titleZh,
                                  existingSameSubjectBinding.textbook.titleEn,
                                )
                              : existingSameSubjectBinding.textbookId,
                          )}
                        </span>
                      </p>
                    )}
                  </div>
                )}

                {/* School-Owned & Custom Handouts Reader / Annotator */}
                <div className="mt-4 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--ink-primary)]">
                      <FileText className="h-4 w-4 text-[var(--role-primary)]" />
                      <span>
                        {isEn
                          ? "School & Custom Handouts & Online Reader"
                          : "校本与自带讲义与在线阅读批注"}
                      </span>
                    </div>
                    {role === "teacher" && (
                      <div className="w-full sm:w-auto sm:min-w-[260px]">
                        <FileUploadDropzone
                          category="textbook-docs"
                          scopeId={detail.textbook.id}
                          compact
                          disabled={uploadingDoc}
                          label={
                            uploadingDoc
                              ? isEn
                                ? "Parsing..."
                                : "上传并解析中…"
                              : isEn
                                ? "Upload Handout (PDF/DOCX/PPTX)"
                                : "上传校本讲义（PDF/DOCX/PPTX）"
                          }
                          onError={(msg) => setFeedback(msg ? { type: "err", text: msg } : null)}
                          onUploaded={handleByodDocUploaded}
                        />
                      </div>
                    )}
                  </div>

                  {loadingDocs ? (
                    <p className="mt-2 text-xs text-[var(--ink-muted)]">
                      {isEn ? "Loading attached handouts..." : "正在加载已挂载讲义…"}
                    </p>
                  ) : tbDocs.length === 0 ? (
                    <p className="mt-2 text-xs text-[var(--ink-secondary)]">
                      {role === "teacher"
                        ? isEn
                          ? "Upload school-owned PDF, DOCX, or PPTX handouts (up to 25 MB) for automatic TOC extraction, online reading, and AI lesson prep context."
                          : "支持教师上传自有合规 PDF / DOCX / PPTX 校本讲义（上限 25 MB），系统自动提取目录与正文并支持师生在线阅读与批注。"
                        : isEn
                          ? "No school handouts attached to this textbook yet."
                          : "教师尚未为本册教材挂载校本讲义。"}
                    </p>
                  ) : (
                    <div className="mt-2.5 space-y-2">
                      {tbDocs.map((doc) => (
                        <div
                          key={doc.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-2 text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate font-semibold text-[var(--ink-primary)]">
                                {doc.filename}
                              </span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                                  doc.parseStatus === "ready"
                                    ? "bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                                    : doc.parseStatus === "needs_ocr"
                                      ? "bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                                      : doc.parseStatus === "failed"
                                        ? "bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
                                        : "bg-[var(--surface-muted)] text-[var(--ink-secondary)]"
                                }`}
                              >
                                {doc.parseStatus === "ready"
                                  ? isEn
                                    ? `Ready · ${doc.wordCount} words`
                                    : `已就绪 · ${doc.wordCount} 字`
                                  : doc.parseStatus === "needs_ocr"
                                    ? isEn
                                      ? "Needs Vision OCR"
                                      : "需视觉识别"
                                    : doc.parseStatus === "failed"
                                      ? isEn
                                        ? "Parse Failed"
                                        : "解析失败"
                                      : isEn
                                        ? "Pending"
                                        : "解析中"}
                              </span>
                              {doc.pageCount > 0 && (
                                <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                                  {doc.pageCount} {isEn ? "pages" : "页"}
                                </span>
                              )}
                            </div>
                            {doc.summaryText && (
                              <p className="mt-0.5 line-clamp-1 text-xs text-[var(--ink-muted)]">
                                {doc.summaryText}
                              </p>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setActiveReader({
                                  documentId: doc.id,
                                  initialDetail: null,
                                  textbookMeta: {
                                    id: detail.textbook.id,
                                    title: doc.filename,
                                    subject: pick(
                                      detail.textbook.subjectZh,
                                      detail.textbook.subjectEn,
                                    ),
                                    subjectCode: detail.textbook.subjectCode,
                                  },
                                })
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--role-soft-ink)] hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                            >
                              <Eye className="h-3.5 w-3.5" />
                              <span>{isEn ? "Read & Annotate" : "在线阅读与批注"}</span>
                            </button>
                            {role === "teacher" && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteByodDoc(doc.id)}
                                title={isEn ? "Delete document" : "删除讲义"}
                                className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-1 text-[var(--ink-muted)] hover:bg-[var(--tone-danger-bg)] hover:text-[var(--tone-danger-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Student Textbook Progress Summary & Bookmark Filter */}
              {role === "student" && textbookProgress && (
                <div className="rounded-xl border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)]/60 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 font-semibold text-[var(--tone-success-ink)]">
                      <span>
                        {isEn ? "Chapter Mastery Progress" : "本册学习进度"}:{" "}
                        <span className="tabular-nums">
                          {textbookProgress.summary.masteredCount}/
                          {textbookProgress.summary.totalChapters}
                        </span>{" "}
                        ({textbookProgress.summary.completionPercent}%)
                      </span>
                      <span className="rounded-full bg-[var(--surface-card)] px-2 py-0.5 text-xs text-[var(--tone-warning-ink)] tabular-nums">
                        ★ {textbookProgress.summary.bookmarkedCount}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setBookmarkedOnly((v) => !v)}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                        bookmarkedOnly
                          ? "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                          : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                      }`}
                    >
                      <Star
                        className={`h-3 w-3 ${bookmarkedOnly ? "fill-amber-400 text-amber-500" : ""}`}
                      />
                      <span>{isEn ? "Bookmarked Only" : "仅看收藏章节"}</span>
                    </button>
                  </div>
                  <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[var(--surface-card)]">
                    <div
                      className="h-full rounded-full bg-[var(--role-primary)] transition-[width]"
                      style={{ width: `${textbookProgress.summary.completionPercent}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Hierarchical Chapters Tree */}
              <div>
                <h4 className="mb-3 text-sm font-semibold text-[var(--ink-primary)]">
                  {t.textbooks.chaptersTitle}
                </h4>

                {(detail.chapters ?? []).length === 0 ? (
                  <EmptyState
                    illustration="assignments"
                    title={t.textbooks.emptyChapters}
                    compact
                  />
                ) : (
                  <div className="space-y-3">
                    {(detail.chapters ?? [])
                      .filter((unit) => {
                        if (!bookmarkedOnly || role !== "student") return true;
                        const unitBookmarked = Boolean(
                          textbookProgress?.chapters[unit.id]?.isBookmarked,
                        );
                        const childBookmarked = (unit.children ?? []).some((s) =>
                          Boolean(textbookProgress?.chapters[s.id]?.isBookmarked),
                        );
                        return unitBookmarked || childBookmarked;
                      })
                      .map((unit) => {
                        const isExpanded = expandedUnitIds[unit.id] ?? true;
                        const unitKeyPoints = unit.keyPoints ?? [];
                        const unitChildren = unit.children ?? [];
                        return (
                          <div
                            key={unit.id}
                            className="overflow-hidden rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)]"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 bg-[var(--surface-muted)] px-4 py-3">
                              <button
                                type="button"
                                aria-expanded={isExpanded}
                                onClick={() =>
                                  setExpandedUnitIds((prev) => ({
                                    ...prev,
                                    [unit.id]: !isExpanded,
                                  }))
                                }
                                className="flex min-w-0 flex-1 items-center gap-2 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] sm:min-w-[200px]"
                              >
                                {isExpanded ? (
                                  <ChevronDown className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" />
                                ) : (
                                  <ChevronRight className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" />
                                )}
                                <div className="min-w-0">
                                  <div className="text-sm font-semibold text-[var(--ink-primary)]">
                                    {unit.code ? `${unit.code} ` : ""}
                                    <HighlightText
                                      text={formatBilingualText(locale, unit.titleZh, unit.titleEn)}
                                      query={searchQuery}
                                    />
                                  </div>
                                  {unit.learningObjectives && (
                                    <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                                      {unit.learningObjectives}
                                    </p>
                                  )}
                                </div>
                              </button>

                              {renderChapterActions(detail.textbook, unit)}
                            </div>

                            {isExpanded && (
                              <div className="divide-y divide-[var(--surface-border)]">
                                {(unitKeyPoints.length > 0 || unit.curriculumStandard) && (
                                  <div className="space-y-2 bg-[var(--surface-muted)]/35 px-4 py-3">
                                    {unit.curriculumStandard && (
                                      <p className="text-xs text-[var(--ink-secondary)]">
                                        <span className="font-semibold text-[var(--ink-primary)]">
                                          {t.textbooks.chapterCurriculumLabel}:{" "}
                                        </span>
                                        {unit.curriculumStandard}
                                      </p>
                                    )}
                                    {unitKeyPoints.length > 0 && (
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <span className="text-xs font-semibold text-[var(--ink-muted)]">
                                          {t.textbooks.keyPointsLabel}:
                                        </span>
                                        {unitKeyPoints.map((kp) => {
                                          const weak =
                                            role === "parent" && isWeakKnowledgePoint(kp);
                                          const formattedKp = formatTextbookKeyPointLabel(kp, locale);
                                          if (role === "student") {
                                            return (
                                              <button
                                                key={kp}
                                                type="button"
                                                lang={
                                                  formattedKp.isOriginalLanguageFallback
                                                    ? "zh-CN"
                                                    : undefined
                                                }
                                                onClick={() =>
                                                  void handleStartChapterPractice(
                                                    detail.textbook,
                                                    unit,
                                                    kp,
                                                  )
                                                }
                                                title={
                                                  isEn
                                                    ? formattedKp.isOriginalLanguageFallback
                                                      ? `Click to practice this curriculum topic (source Chinese term: ${kp})`
                                                      : "Click to practice this knowledge point"
                                                    : "点击直接生成该知识点同步练习"
                                                }
                                                className="inline-flex items-center gap-1 rounded-full bg-[var(--role-soft)] px-2.5 py-0.5 text-xs font-medium text-[var(--role-soft-ink)] transition hover:ring-1 hover:ring-[var(--role-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                                              >
                                                <HighlightText
                                                  text={formattedKp.label}
                                                  query={searchQuery}
                                                />
                                                <PenLine className="h-2.5 w-2.5 opacity-70" />
                                              </button>
                                            );
                                          }
                                          return (
                                            <span
                                              key={kp}
                                              lang={
                                                formattedKp.isOriginalLanguageFallback
                                                  ? "zh-CN"
                                                  : undefined
                                              }
                                              title={
                                                isEn && formattedKp.isOriginalLanguageFallback
                                                  ? `Source Chinese curriculum topic: ${kp}`
                                                  : undefined
                                              }
                                              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                                                weak
                                                  ? "border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                                                  : "bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                                              }`}
                                            >
                                              <HighlightText
                                                text={formattedKp.label}
                                                query={searchQuery}
                                              />
                                              {weak && (
                                                <span className="rounded bg-[var(--tone-warning-ink)] px-1 text-xs font-bold text-[var(--ink-inverse)]">
                                                  {t.parent.textbookWeakPointBadge}
                                                </span>
                                              )}
                                            </span>
                                          );
                                        })}
                                      </div>
                                    )}
                                  </div>
                                )}

                                {unitChildren
                                  .filter((section) => {
                                    if (!bookmarkedOnly || role !== "student") return true;
                                    return Boolean(
                                      textbookProgress?.chapters[section.id]?.isBookmarked,
                                    );
                                  })
                                  .map((section) => {
                                    const sectionKeyPoints = section.keyPoints ?? [];
                                    return (
                                    <div key={section.id} className="space-y-2 px-4 py-3">
                                      <div className="flex flex-wrap items-start justify-between gap-2">
                                        <div className="min-w-0 flex-1 sm:min-w-[200px]">
                                          <p className="text-sm font-medium text-[var(--ink-primary)]">
                                            {section.code ? `${section.code} ` : ""}
                                            <HighlightText
                                              text={formatBilingualText(
                                                locale,
                                                section.titleZh,
                                                section.titleEn,
                                              )}
                                              query={searchQuery}
                                            />
                                          </p>
                                          {section.learningObjectives && (
                                            <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                                              <span className="font-semibold text-[var(--ink-primary)]">
                                                {t.textbooks.learningObjectivesLabel}:{" "}
                                              </span>
                                              {section.learningObjectives}
                                            </p>
                                          )}
                                          {section.curriculumStandard && (
                                            <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                                              <span className="font-semibold text-[var(--ink-primary)]">
                                                {t.textbooks.chapterCurriculumLabel}:{" "}
                                              </span>
                                              {section.curriculumStandard}
                                            </p>
                                          )}
                                        </div>

                                        {renderChapterActions(detail.textbook, section)}
                                      </div>

                                      {sectionKeyPoints.length > 0 && (
                                        <div className="flex flex-wrap items-center gap-1.5">
                                          <span className="text-xs font-semibold text-[var(--ink-muted)]">
                                            {t.textbooks.keyPointsLabel}:
                                          </span>
                                          {sectionKeyPoints.map((kp) => {
                                            const weak =
                                              role === "parent" && isWeakKnowledgePoint(kp);
                                            const formattedKp = formatTextbookKeyPointLabel(kp, locale);
                                            if (role === "student") {
                                              return (
                                                <button
                                                  key={kp}
                                                  type="button"
                                                  lang={
                                                    formattedKp.isOriginalLanguageFallback
                                                      ? "zh-CN"
                                                      : undefined
                                                  }
                                                  onClick={() =>
                                                    void handleStartChapterPractice(
                                                      detail.textbook,
                                                      section,
                                                      kp,
                                                    )
                                                  }
                                                  title={
                                                    isEn
                                                      ? formattedKp.isOriginalLanguageFallback
                                                        ? `Click to practice this curriculum topic (source Chinese term: ${kp})`
                                                        : "Click to practice this knowledge point"
                                                      : "点击直接生成该知识点同步练习"
                                                  }
                                                  className="inline-flex items-center gap-1 rounded-full bg-[var(--tone-info-bg)] px-2.5 py-0.5 text-xs font-medium text-[var(--tone-info-ink)] transition hover:ring-1 hover:ring-[var(--role-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                                                >
                                                  <HighlightText
                                                    text={formattedKp.label}
                                                    query={searchQuery}
                                                  />
                                                  <PenLine className="h-2.5 w-2.5 opacity-70" />
                                                </button>
                                              );
                                            }
                                            return (
                                              <span
                                                key={kp}
                                                lang={
                                                  formattedKp.isOriginalLanguageFallback
                                                    ? "zh-CN"
                                                    : undefined
                                                }
                                                title={
                                                  isEn && formattedKp.isOriginalLanguageFallback
                                                    ? `Source Chinese curriculum topic: ${kp}`
                                                    : undefined
                                                }
                                                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                                                  weak
                                                    ? "border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                                                    : "bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]"
                                                }`}
                                              >
                                                <HighlightText
                                                  text={formattedKp.label}
                                                  query={searchQuery}
                                                />
                                                {weak && (
                                                  <span className="rounded bg-[var(--tone-warning-ink)] px-1 text-xs font-bold text-[var(--ink-inverse)]">
                                                    {t.parent.textbookWeakPointBadge}
                                                  </span>
                                                )}
                                              </span>
                                            );
                                          })}
                                        </div>
                                      )}
                                    </div>
                                    );
                                  })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                  </div>
                )}
              </div>
            </ContentFadeIn>
          )}
        </div>
      </div>

      {/* Zero-Mistake Direct Chapter / Knowledge-Point Practice Modal */}
      <Dialog
        open={practiceOpen}
        onClose={() => setPracticeOpen(false)}
        labelledBy={practiceModalTitleId}
        maxWidthClassName="max-w-2xl"
      >
        <div className="p-5">
          <div className="flex items-start justify-between gap-2 border-b border-[var(--surface-border)] pb-3">
            <div>
              <h3
                id={practiceModalTitleId}
                className="text-base font-bold text-[var(--ink-primary)]"
              >
                {isEn ? "Chapter Sync Practice" : "章节知识点同步练习"}
              </h3>
              <p className="mt-0.5 text-xs text-[var(--ink-muted)]">{practiceContextLabel}</p>
            </div>
            <button
              type="button"
              onClick={() => setPracticeOpen(false)}
              aria-label={t.common.closeDialog}
              className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-4 max-h-[65vh] space-y-4 overflow-y-auto pr-1">
            {practiceLoading ? (
              <div className="flex items-center justify-center gap-2 py-10 text-sm text-[var(--ink-muted)]">
                <Loader2 className="h-4 w-4 animate-spin text-[var(--role-primary)]" />
                <span>
                  {isEn ? "Generating targeted questions..." : "正在生成章节同步巩固题..."}
                </span>
              </div>
            ) : practiceError ? (
              <InlineErrorAlert
                message={practiceError}
                errorCode={practiceErrorInfo?.code}
                requestId={practiceErrorInfo?.requestId}
              />
            ) : practiceSession ? (
              <>
                {practiceSession.status === "completed" && practiceSession.score !== null && (
                  <div className="rounded-xl border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-4 py-3 text-sm font-semibold text-[var(--tone-success-ink)]">
                    {isEn
                      ? `Completed! Score: ${practiceSession.score}/${practiceSession.maxScore} (${Math.round((practiceSession.score / Math.max(1, practiceSession.maxScore)) * 100)}%)`
                      : `已完成批改！本次得分：${practiceSession.score}/${practiceSession.maxScore}（${Math.round((practiceSession.score / Math.max(1, practiceSession.maxScore)) * 100)}%）`}
                  </div>
                )}

                {practiceSession.questions.map((q, idx) => {
                  const ansRecord = practiceSession.answers.find((a) => a.questionId === q.id);
                  return (
                    <div
                      key={q.id}
                      className="space-y-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-3.5 text-xs"
                    >
                      <p className="font-semibold text-[var(--ink-primary)]">
                        {idx + 1}. {q.prompt}
                      </p>
                      {q.options && q.options.length > 0 ? (
                        <div className="space-y-1.5">
                          {q.options.map((opt) => (
                            <label
                              key={opt}
                              className="flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-[var(--ink-secondary)] hover:border-[var(--role-primary)]"
                            >
                              <input
                                type="radio"
                                name={`chapter-q-${q.id}`}
                                value={opt}
                                disabled={practiceSession.status === "completed"}
                                checked={(practiceAnswers[q.id] ?? "") === opt}
                                onChange={() =>
                                  setPracticeAnswers((prev) => ({ ...prev, [q.id]: opt }))
                                }
                              />
                              <span>{opt}</span>
                            </label>
                          ))}
                        </div>
                      ) : (
                        <input
                          type="text"
                          disabled={practiceSession.status === "completed"}
                          value={practiceAnswers[q.id] ?? ""}
                          onChange={(e) =>
                            setPracticeAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                          }
                          placeholder={isEn ? "Type your answer..." : "请输入你的解答..."}
                          className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-1.5 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                        />
                      )}

                      {practiceSession.status === "completed" && (
                        <div
                          className={`rounded-lg px-2.5 py-1.5 text-xs ${
                            ansRecord?.isCorrect
                              ? "bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                              : "bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
                          }`}
                        >
                          <p className="font-semibold">
                            {ansRecord?.isCorrect
                              ? isEn
                                ? "Correct"
                                : "回答正确"
                              : isEn
                                ? `Reference Answer: ${q.referenceAnswer}`
                                : `参考答案：${q.referenceAnswer}`}
                          </p>
                          {q.explanation && (
                            <p className="mt-0.5 text-[var(--ink-secondary)]">{q.explanation}</p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}

                {practiceSession.status !== "completed" && (
                  <div className="flex justify-end pt-2">
                    <button
                      type="button"
                      disabled={practiceSubmitting}
                      onClick={() => void handleSubmitChapterPractice()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                    >
                      {practiceSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      <span>{isEn ? "Submit & Grade" : "提交并批改"}</span>
                    </button>
                  </div>
                )}
              </>
            ) : null}
          </div>
        </div>
      </Dialog>

      {/* On-Demand Public Textbook Catalog Selection Modal */}
      <Dialog
        open={catalogModalOpen}
        onClose={() => setCatalogModalOpen(false)}
        labelledBy={catalogModalTitleId}
        maxWidthClassName="max-w-5xl"
      >
        <div data-testid="textbook-catalog-modal" className="flex max-h-[86vh] flex-col p-5">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--surface-border)] pb-3">
            <div>
              <h3
                id={catalogModalTitleId}
                className="text-base font-bold text-[var(--ink-primary)]"
              >
                {t.textbooks.catalogModalTitle}
              </h3>
              <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                {t.textbooks.catalogModalSubtitle}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {selectedCatalogIds.size > 0 && (
                <button
                  type="button"
                  data-testid="catalog-batch-add-btn"
                  disabled={batchAddingBusy}
                  onClick={() => void handleAddToWorkbench(Array.from(selectedCatalogIds))}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3.5 py-1.5 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  {batchAddingBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {t.textbooks.batchAddToWorkbenchBtn.replace(
                      "{count}",
                      String(selectedCatalogIds.size),
                    )}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setCatalogModalOpen(false)}
                aria-label={t.common.closeDialog}
                className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Full Public Catalog Filters */}
          <div className="mt-3 space-y-2.5 border-b border-[var(--surface-border)] pb-3">
            {/* Region Switcher (national_pep first) */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 inline-flex items-center gap-1 text-xs font-semibold text-[var(--ink-secondary)]">
                <MapPin className="h-3.5 w-3.5 text-[var(--role-primary)]" />
                <span>{isEn ? "Edition Zone:" : "教材专区："}</span>
              </span>
              <button
                type="button"
                aria-pressed={regionFilter === ""}
                onClick={() => setRegionFilter("")}
                className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                  regionFilter === ""
                    ? "border-[var(--role-primary)] bg-[var(--role-primary)] text-white"
                    : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                }`}
              >
                {t.textbooks.allRegions}
              </button>
              {sortedRegions.map((region) => {
                const active = regionFilter === region.code;
                const isPep = region.code === "national_pep";
                return (
                  <button
                    key={region.code}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setRegionFilter(active ? "" : region.code)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                      active
                        ? "border-[var(--role-primary)] bg-[var(--role-primary)] text-white"
                        : isPep
                          ? "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)] hover:opacity-90"
                          : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                    }`}
                  >
                    <span>{pick(region.nameZh, region.nameEn)}</span>
                    <span
                      className={`rounded-full px-1.5 py-0.2 text-xs tabular-nums ${
                        active
                          ? "bg-white/20 text-white"
                          : "bg-[var(--surface-muted)] text-[var(--ink-muted)]"
                      }`}
                    >
                      {region.textbookCount ?? 0}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Subject Quick-Filter Chips */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                aria-pressed={subjectFilter === ""}
                onClick={() => setSubjectFilter("")}
                className={`rounded-lg border px-2 py-0.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                  subjectFilter === ""
                    ? "border-[var(--role-primary)] bg-[var(--role-soft)] font-semibold text-[var(--role-soft-ink)]"
                    : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                }`}
              >
                {t.textbooks.allSubjects}
              </button>
              {SUBJECT_OPTIONS.map((subj) => {
                const active = subjectFilter === subj.code;
                const count = facets?.bySubject?.[subj.code];
                return (
                  <button
                    key={subj.code}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSubjectFilter(active ? "" : subj.code)}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                      active
                        ? "border-[var(--role-primary)] bg-[var(--role-soft)] font-semibold text-[var(--role-soft-ink)]"
                        : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                    }`}
                  >
                    <span>{isEn ? subj.en : subj.zh}</span>
                    {count !== undefined && count > 0 && (
                      <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Search + PDF Toggle + Stage/System/Grade + Teacher Target Class */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[200px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-2 h-4 w-4 text-[var(--ink-muted)]" />
                <input
                  type="text"
                  data-testid="catalog-modal-search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t.textbooks.searchPlaceholder}
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] py-1.5 pl-9 pr-3 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                />
              </div>

              <button
                type="button"
                aria-pressed={hasPdfOnly}
                onClick={() => setHasPdfOnly((v) => !v)}
                className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                  hasPdfOnly
                    ? "border-[var(--role-primary)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                    : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                }`}
              >
                <FileCheck2 className="h-3.5 w-3.5 text-[var(--role-primary)]" />
                <span>{isEn ? "PDF Only" : "仅含 PDF"}</span>
              </button>

              <select
                aria-label={t.textbooks.stageLabel}
                value={stageFilter}
                onChange={(e) => {
                  setStageFilter(e.target.value as "" | K12Stage);
                  setGradeFilter("");
                }}
                className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1.5 text-xs text-[var(--ink-primary)]"
              >
                <option value="">{t.textbooks.allStages}</option>
                <option value="elementary">{t.stages.elementary}</option>
                <option value="middle">{t.stages.middle}</option>
                <option value="high">{t.stages.high}</option>
              </select>

              <select
                aria-label={t.textbooks.schoolSystemLabel}
                value={schoolSystemFilter}
                onChange={(e) => setSchoolSystemFilter(e.target.value as "" | SchoolSystem)}
                className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1.5 text-xs text-[var(--ink-primary)]"
              >
                <option value="">{t.textbooks.allSchoolSystems}</option>
                <option value="6-3">{t.textbooks.schoolSystem63}</option>
                <option value="5-4">{t.textbooks.schoolSystem54}</option>
                <option value="unified">{t.textbooks.schoolSystemUnified}</option>
              </select>

              <select
                aria-label={t.textbooks.gradeLabel}
                value={gradeFilter}
                onChange={(e) => setGradeFilter(e.target.value)}
                className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1.5 text-xs text-[var(--ink-primary)]"
              >
                <option value="">{t.textbooks.allGrades}</option>
                {stageGrades.map((g) => (
                  <option key={g} value={String(g)}>
                    {formatGrade(g)}
                  </option>
                ))}
              </select>

              {role === "teacher" && classes.length > 0 && (
                <select
                  aria-label={t.textbooks.selectClassToBind}
                  value={targetClassId}
                  onChange={(e) => setTargetClassId(e.target.value)}
                  className="rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-1.5 text-xs font-semibold text-[var(--role-soft-ink)]"
                >
                  {classes.map((cls) => (
                    <option key={cls.id} value={cls.id}>
                      {pick(cls.className, cls.classNameEn)}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {/* Public Catalog Results List */}
          <div className="mt-3 min-h-[260px] flex-1 overflow-y-auto pr-1">
            {catalogError && (
              <div className="mb-3">
                <InlineErrorAlert
                  message={catalogError}
                  retryLabel={t.common.retry}
                  onRetry={() => void loadCatalog()}
                />
              </div>
            )}

            {loadingCatalog ? (
              <CardListSkeleton count={4} />
            ) : textbooks.length === 0 ? (
              <EmptyState illustration="assignments" title={t.textbooks.emptyCatalog} compact />
            ) : (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {textbooks.map((tb) => {
                  const inWorkbench = workbenchTextbookIds.has(tb.id);
                  const isOnShelf = shelfTextbookIds.has(tb.id);
                  const isBound = boundTextbookIds.has(tb.id);
                  const checked = selectedCatalogIds.has(tb.id);
                  const accent = getCoverAccentStyle(tb.coverAccent, tb.subjectCode);
                  const isBusy = shelfActionBusyId === tb.id;

                  return (
                    <div
                      key={tb.id}
                      data-testid={`catalog-item-${tb.id}`}
                      className={`relative flex flex-col justify-between gap-2 overflow-hidden rounded-xl border p-3 pl-4 transition ${
                        inWorkbench
                          ? "border-[var(--role-border)] bg-[var(--role-soft)]/30"
                          : checked
                            ? "border-[var(--role-primary)] bg-[var(--role-soft)]/45"
                            : "border-[var(--surface-border)] bg-[var(--surface-card)] hover:border-[var(--role-border)]"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`absolute inset-y-0 left-0 w-1 ${accent.spine}`}
                      />
                      <div className="flex items-start gap-2.5">
                        <input
                          type="checkbox"
                          aria-label={pick(tb.titleZh, tb.titleEn)}
                          disabled={isOnShelf}
                          checked={isOnShelf || checked}
                          onChange={() => toggleCatalogSelection(tb.id)}
                          className="mt-1 h-4 w-4 rounded border-[var(--surface-border)] accent-[var(--role-primary)]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-xs font-semibold text-[var(--ink-primary)]">
                              {pick(tb.subjectZh, tb.subjectEn)}
                            </span>
                            <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-xs text-[var(--ink-secondary)]">
                              {formatGrade(tb.gradeLevel)} · {pick(tb.semester, tb.semesterEn)}
                            </span>
                            {tb.hasPdf && (
                              <span className="rounded bg-[var(--tone-success-bg)] px-1.5 py-0.5 text-xs font-semibold text-[var(--tone-success-ink)]">
                                PDF
                              </span>
                            )}
                            {inWorkbench && (
                              <span className="inline-flex items-center gap-0.5 rounded bg-[var(--role-soft)] px-1.5 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)]">
                                <CheckCircle2 className="h-2.5 w-2.5" />
                                {isBound
                                  ? t.textbooks.alreadyBoundBadge
                                  : t.textbooks.addedToWorkbenchBadge}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-sm font-semibold text-[var(--ink-primary)]">
                            <HighlightText
                              text={pick(tb.titleZh, tb.titleEn)}
                              query={searchQuery}
                            />
                          </p>
                          <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                            {tb.revisionLabel || tb.editionName} · {tb.publisher} ·{" "}
                            {pick(tb.regionNameZh, tb.regionNameEn)}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
                        {role === "teacher" && classes.length > 0 && (
                          <button
                            type="button"
                            disabled={isBusy || !targetClassId}
                            onClick={() => void handleBindCatalogTextbook(tb)}
                            className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 disabled:opacity-50"
                          >
                            <Link2 className="h-3 w-3" />
                            <span>{t.textbooks.bindBtn}</span>
                          </button>
                        )}
                        {inWorkbench ? (
                          <span className="inline-flex items-center gap-1 rounded-lg bg-[var(--surface-muted)] px-2.5 py-1 text-xs font-semibold text-[var(--ink-muted)]">
                            <CheckCircle2 className="h-3 w-3 text-[var(--role-primary)]" />
                            <span>{t.textbooks.addedToWorkbenchBadge}</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            data-testid={`catalog-add-btn-${tb.id}`}
                            disabled={isBusy}
                            onClick={() => void handleAddToWorkbench([tb.id])}
                            className="inline-flex items-center gap-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-1 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
                          >
                            {isBusy ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Plus className="h-3 w-3" />
                            )}
                            <span>{t.textbooks.addToWorkbenchBtn}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </Dialog>

      {/* Lazy-Loaded Online PDF / Handout Reader & Three-Column Study Workbench */}
      {activeReader && (
        <>
          <Suspense
            fallback={
              <div className="k12-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 text-sm text-white">
                <Loader2 className="mr-2 h-5 w-5 animate-spin" />
                {isEn ? "Loading PDF Study Workbench..." : "正在按需加载 PDF 研读工作台…"}
              </div>
            }
          >
            <LazyPdfAnnotatorViewer
              documentId={activeReader.documentId}
              initialDetail={activeReader.initialDetail}
              initialPage={activeReader.initialPage}
              initialChapterId={activeReader.initialChapterId}
              chapters={activeReader.chapters}
              role={role}
              textbookMeta={activeReader.textbookMeta}
              currentUserId={currentUserId}
              canRunOcr={role === "teacher"}
              aiSettings={aiSettings}
              locale={locale}
              onClose={() => setActiveReader(null)}
              onUpdated={() => {
                if (selectedTextbookId) void loadTextbookDocs(selectedTextbookId);
              }}
            />
          </Suspense>
          <InlineReadingCompanionOverlay
            active={Boolean(activeReader)}
            role={role}
            aiSettings={aiSettings}
          />
        </>
      )}
    </div>
  );
}
