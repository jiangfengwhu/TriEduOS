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
  FileText,
  Link2,
  Loader2,
  MapPin,
  MessageSquare,
  PenLine,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { safeScrollIntoView } from "../../lib/motion";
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
  TextbookDocumentItem,
  TextbookProgressResponse,
  TextbookSummary,
  WorkspaceRole,
} from "../../../shared/types";
import { useAgentContextBridge } from "../../agent/useAgentContextBridge";
import { useI18n } from "../../i18n/context";
import {
  deleteDocumentApi,
  deleteTextbookBinding,
  fetchCurriculumRegions,
  fetchDocumentsApi,
  fetchStudentTextbookProgress,
  fetchTextbookBindings,
  fetchTextbookDetail,
  fetchTextbooks,
  generateChapterPractice,
  registerAndParseDocumentApi,
  submitPracticeAnswers,
  updateStudentChapterProgress,
  upsertTextbookBinding,
} from "../../lib/api";
import { maybePreparseFileInBrowser } from "../../lib/client-doc-parser";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { isAbortError } from "../../lib/useAsyncResource";
import { useConfirm } from "../ui/ConfirmDialog";
import { Dialog } from "../ui/Dialog";
import { EmptyState } from "../ui/EmptyState";
import { FileUploadDropzone } from "../ui/FileUploadDropzone";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";
import { CardListSkeleton, ContentFadeIn } from "../ui/Skeleton";

const LazyPdfAnnotatorViewer = lazy(() => import("./PdfAnnotatorViewer"));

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
            className="rounded bg-amber-200/80 px-0.5 font-semibold text-slate-900"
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
  initialSubjectCode?: string | null;
  onConsumeInitialSelection?: () => void;
  onPrepLesson?: (payload: TextbookPrepLaunchPayload) => void;
  onAssignFromChapter?: (payload: TextbookPrepLaunchPayload) => void;
  onStartTutor?: (payload: TextbookTutorLaunchPayload) => void;
  onParentAskAI?: (payload: ParentTextbookAILaunchPayload) => void;
  onParentContactTeacher?: (payload: ParentTextbookTeacherLaunchPayload) => void;
}

const SUBJECT_OPTIONS: Array<{ code: string; zh: string; en: string }> = [
  { code: "chinese", zh: "语文", en: "Chinese" },
  { code: "math", zh: "数学", en: "Mathematics" },
  { code: "english", zh: "英语", en: "English" },
  { code: "physics", zh: "物理", en: "Physics" },
  { code: "chemistry", zh: "化学", en: "Chemistry" },
  { code: "biology", zh: "生物学", en: "Biology" },
  { code: "history", zh: "历史", en: "History" },
  { code: "geography", zh: "地理", en: "Geography" },
  { code: "morality_politics", zh: "道德与法治", en: "Morality & Politics" },
  { code: "politics", zh: "思想政治", en: "Politics" },
  { code: "science", zh: "科学", en: "Science" },
];

export function TextbookLibraryPanel({
  role,
  currentUserId,
  aiSettings,
  classes = [],
  studentId,
  weakKnowledgePoints = [],
  initialTextbookId,
  initialSubjectCode,
  onConsumeInitialSelection,
  onPrepLesson,
  onAssignFromChapter,
  onStartTutor,
  onParentAskAI,
  onParentContactTeacher,
}: TextbookLibraryPanelProps) {
  const { t, pick, locale } = useI18n();
  const isEn = locale === "en";
  const confirm = useConfirm();
  const detailRef = useRef<HTMLDivElement | null>(null);
  const practiceModalTitleId = useId();

  const [regions, setRegions] = useState<CurriculumRegionItem[]>([]);
  const [textbooks, setTextbooks] = useState<TextbookSummary[]>([]);
  const [facets, setFacets] = useState<TextbookCatalogFacets | null>(null);
  const [bindings, setBindings] = useState<ClassTextbookBindingItem[]>([]);
  const [selectedTextbookId, setSelectedTextbookId] = useState<string>("");
  const [detail, setDetail] = useState<TextbookDetailResponse | null>(null);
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

  // Filters
  const [regionFilter, setRegionFilter] = useState<string>("");
  const [stageFilter, setStageFilter] = useState<"" | K12Stage>("");
  const [schoolSystemFilter, setSchoolSystemFilter] = useState<"" | SchoolSystem>("");
  const [gradeFilter, setGradeFilter] = useState<string>("");
  const [subjectFilter, setSubjectFilter] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState<string>("");

  // Teacher binding controls
  const [targetClassId, setTargetClassId] = useState<string>(classes[0]?.id ?? "");
  const [bindingBusy, setBindingBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // BYOD textbook documents & online reader/annotator state
  const [tbDocs, setTbDocs] = useState<TextbookDocumentItem[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [activeReaderDocId, setActiveReaderDocId] = useState<string | null>(null);

  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);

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
    if (activeReaderDocId) {
      const doc = tbDocs.find((d) => d.id === activeReaderDocId);
      if (doc) {
        entities.push({
          type: "document",
          id: doc.id,
          label: doc.filename,
        });
      }
    }
    return {
      entities,
      summary: `电子教材：${tbTitle}（${tbSubject}）${focusChapter ? `｜当前章节：${focusChapter.titleZh}` : ""}`,
    };
  }, [activeReaderDocId, detail, expandedUnitIds, locale, tbDocs]);

  useAgentContextBridge("textbook-library", textbookBridgeLayer);

  const surfaceClass = role === "parent" ? "parent-editorial-card" : "k12-card-surface";

  useEffect(() => {
    if (!targetClassId && classes.length > 0) {
      setTargetClassId(classes[0].id);
    }
  }, [classes, targetClassId]);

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
    void fetchCurriculumRegions(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setRegions(res.regions);
      })
      .catch((err) => {
        if (!isAbortError(err) && !controller.signal.aborted) setRegions([]);
      });
    return () => controller.abort();
  }, []);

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
            q: searchQuery.trim() || undefined,
          },
          signal,
        );
        if (signal?.aborted) return;
        setTextbooks(res.textbooks);
        if (res.facets) setFacets(res.facets);
        setSelectedTextbookId((prev) => {
          if (prev && res.textbooks.some((item) => item.id === prev)) return prev;
          return res.textbooks[0]?.id ?? "";
        });
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return;
        setTextbooks([]);
        setCatalogError(getLocalizedErrorMessage(err, t, t.common.loadFailed));
      } finally {
        if (!signal?.aborted) setLoadingCatalog(false);
      }
    },
    [regionFilter, stageFilter, schoolSystemFilter, gradeFilter, subjectFilter, searchQuery, t],
  );

  const hasLoadedCatalogOnceRef = useRef(false);
  const prevSearchQueryRef = useRef(searchQuery);

  useEffect(() => {
    const controller = new AbortController();
    const searchChanged = prevSearchQueryRef.current !== searchQuery;
    prevSearchQueryRef.current = searchQuery;
    const isInitialEmptyMount = !hasLoadedCatalogOnceRef.current && searchQuery.trim() === "";
    hasLoadedCatalogOnceRef.current = true;

    if (isInitialEmptyMount || !searchChanged) {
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
  }, [loadCatalog, searchQuery]);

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
      setSubjectFilter(initialSubjectCode);
    }
    if (initialTextbookId) {
      setSelectedTextbookId(initialTextbookId);
    }
    onConsumeInitialSelection?.();
  }, [initialTextbookId, initialSubjectCode, onConsumeInitialSelection]);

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
      await loadBindings();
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
    const title = tb
      ? pick(tb.titleZh, tb.titleEn)
      : binding.subjectZh || binding.textbookId;
    const ok = await confirm({
      title: t.textbooks.unbindConfirmTitle,
      description: t.textbooks.unbindConfirmDesc.replace("{title}", title),
      variant: "danger",
    });
    if (!ok) return;
    setFeedback(null);
    try {
      await deleteTextbookBinding(binding.id);
      await loadBindings();
      setFeedback({ type: "ok", text: t.textbooks.unboundSuccess });
    } catch (err) {
      setFeedback({
        type: "err",
        text: getLocalizedErrorMessage(err, t, t.textbooks.unbindFailed),
      });
    }
  }

  function buildParentChapterPrompt(textbook: TextbookSummary, chapter: TextbookChapterNode): string {
    const tbTitle = pick(textbook.titleZh, textbook.titleEn);
    const chTitle = pick(chapter.titleZh, chapter.titleEn);
    const kps = chapter.keyPoints.join("、");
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

  const boundBannerEmptyCopy =
    role === "teacher"
      ? t.textbooks.boundBannerEmpty
      : role === "student"
        ? t.textbooks.boundBannerEmptyStudent
        : t.textbooks.boundBannerEmptyParent;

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
    setPracticeSession(null);
    setPracticeAnswers({});
    const chLabel = pick(chapter.titleZh, chapter.titleEn);
    setPracticeContextLabel(knowledgePoint ? `${chLabel} · ${knowledgePoint}` : chLabel);
    try {
      const res = await generateChapterPractice(textbook.id, chapter.id, {
        knowledgePoint,
        questionCount: 3,
        locale,
      });
      setPracticeSession(res.session);
    } catch (err) {
      setPracticeError(getLocalizedErrorMessage(err, t, t.common.loadFailed));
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
        ? "border-emerald-200 bg-emerald-50 text-emerald-700"
        : status === "in_progress"
          ? "border-amber-200 bg-amber-50 text-amber-800"
          : "border-slate-200 bg-white text-slate-500";
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleCycleChapterStatus(textbookId, chapterId)}
          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition hover:opacity-85 disabled:opacity-50 ${statusCls}`}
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
          className={`rounded-lg border p-1 transition disabled:opacity-50 ${
            bookmarked
              ? "border-amber-300 bg-amber-50 text-amber-500"
              : "border-slate-200 bg-white text-slate-400 hover:text-amber-500"
          }`}
        >
          <Star className={`h-3.5 w-3.5 ${bookmarked ? "fill-amber-400" : ""}`} />
        </button>
        {(item?.mistakeCount ?? 0) > 0 && (
          <span className="rounded-md bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 tabular-nums">
            {isEn ? `Mistakes ${item!.mistakeCount}` : `错题 ${item!.mistakeCount}`}
          </span>
        )}
        {(item?.assignmentCount ?? 0) > 0 && (
          <span className="rounded-md bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 tabular-nums">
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
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100"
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
                knowledgePoint: chapter.keyPoints[0],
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

  return (
    <div className="space-y-5">
      {/* Compact Role-Aware Header Card */}
      <div className={`${surfaceClass} p-5`}>
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)]">
              <BookMarked className="h-3.5 w-3.5 text-[var(--role-primary)]" />
              <span>{t.textbooks.curriculumBannerBadge}</span>
            </div>
            <h2 className="mt-2 text-xl font-bold tracking-tight text-slate-900">
              {t.textbooks.title}
            </h2>
            <p className="mt-1 max-w-3xl text-xs leading-relaxed text-slate-600 sm:text-sm">
              {t.textbooks.subtitle}
            </p>
          </div>
          <div className="flex items-start gap-2 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/50 px-3 py-2 text-[11px] leading-relaxed text-slate-600 md:max-w-sm">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--role-primary)]" />
            <span>{t.textbooks.copyrightNotice}</span>
          </div>
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-xl border px-4 py-2.5 text-sm font-medium ${
            feedback.type === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-rose-200 bg-rose-50 text-rose-700"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Bound Class Textbooks Banner */}
      <div className={`${surfaceClass} p-5`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Link2 className="h-4 w-4 text-[var(--role-primary)]" />
            <h3 className="text-sm font-semibold text-slate-900">{boundBannerTitle}</h3>
          </div>
          <span className="rounded-full bg-[var(--role-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)] tabular-nums">
            {bindings.length}
          </span>
        </div>

        {bindings.length === 0 ? (
          <p className="mt-2 text-xs text-slate-500">{boundBannerEmptyCopy}</p>
        ) : (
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
                    fallbackFlat.titleEn || fallbackFlat.titleZh || binding.subjectZh || binding.textbookId,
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
                  className="flex flex-col justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 transition hover:border-[var(--role-primary)]"
                >
                  <button
                    type="button"
                    onClick={() => handleSelectTextbookCard(binding.textbookId)}
                    className="text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] rounded-lg"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="rounded-md bg-[var(--role-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--role-soft-ink)]">
                        {pick(binding.className, binding.classNameEn)}
                      </span>
                      {metaRight && (
                        <span className="text-[11px] font-medium text-slate-500">
                          {metaRight}
                        </span>
                      )}
                    </div>
                    <p className="mt-1.5 text-sm font-semibold text-slate-900">
                      {titleText}
                    </p>
                    {editionLine && (
                      <p className="mt-0.5 text-xs text-slate-500">
                        {editionLine}
                      </p>
                    )}
                  </button>
                  {role === "teacher" && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => void handleUnbind(binding)}
                        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {t.textbooks.unbindBtn}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Priority Regions Matrix */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-800">
            <MapPin className="h-4 w-4 text-[var(--role-primary)]" />
            {t.textbooks.regionsTitle}
          </h3>
          {regionFilter && (
            <button
              type="button"
              onClick={() => setRegionFilter("")}
              className="text-xs font-medium text-[var(--role-primary)] hover:underline"
            >
              {t.textbooks.allRegions}
            </button>
          )}
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {regions.map((region) => {
            const active = regionFilter === region.code;
            return (
              <button
                key={region.code}
                type="button"
                aria-pressed={active}
                onClick={() => setRegionFilter(active ? "" : region.code)}
                className={`rounded-2xl border p-4 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1 ${
                  active
                    ? "border-[var(--role-primary)] bg-[var(--role-soft)]/70 ring-1 ring-[var(--role-primary)]/30"
                    : "border-slate-200 bg-white hover:border-[var(--role-border)]"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-base font-bold text-slate-900">
                    {pick(region.nameZh, region.nameEn)}
                  </span>
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                    {formatSchoolSystem(region.defaultSchoolSystem)}
                  </span>
                </div>
                <p className="mt-1 text-xs font-medium text-[var(--role-soft-ink)]">
                  {pick(region.stageNoteZh, region.stageNoteEn)}
                </p>
                <p className="mt-1.5 line-clamp-2 text-xs text-slate-500">
                  {pick(region.descriptionZh, region.descriptionEn)}
                </p>
                <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[11px] font-semibold text-slate-600 tabular-nums">
                  <span className="rounded-md bg-slate-100 px-2 py-0.5">
                    {t.textbooks.catalogCount.replace(
                      "{count}",
                      String(region.textbookCount ?? 0),
                    )}
                  </span>
                  <span className="rounded-md bg-slate-100 px-2 py-0.5">
                    {locale === "en"
                      ? `${region.subjectCount ?? 0} subjects`
                      : `${region.subjectCount ?? 0} 门学科`}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Cascading Filter Bar */}
      <div className={`${surfaceClass} p-4`}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <div className="relative lg:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t.textbooks.searchPlaceholder}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-800 placeholder:text-slate-400 focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
            />
          </div>

          <select
            aria-label={t.textbooks.stageLabel}
            value={stageFilter}
            onChange={(e) => {
              setStageFilter(e.target.value as "" | K12Stage);
              setGradeFilter("");
            }}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:border-[var(--role-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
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
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:border-[var(--role-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
          >
            <option value="">{t.textbooks.allSchoolSystems}</option>
            <option value="6-3">
              {t.textbooks.schoolSystem63}
              {facets?.bySchoolSystem?.["6-3"] ? ` (${facets.bySchoolSystem["6-3"]})` : ""}
            </option>
            <option value="5-4">
              {t.textbooks.schoolSystem54}
              {facets?.bySchoolSystem?.["5-4"] ? ` (${facets.bySchoolSystem["5-4"]})` : ""}
            </option>
            <option value="unified">
              {t.textbooks.schoolSystemUnified}
              {facets?.bySchoolSystem?.["unified"] ? ` (${facets.bySchoolSystem["unified"]})` : ""}
            </option>
          </select>

          <select
            aria-label={t.textbooks.gradeLabel}
            value={gradeFilter}
            onChange={(e) => setGradeFilter(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:border-[var(--role-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
          >
            <option value="">{t.textbooks.allGrades}</option>
            {stageGrades.map((g) => {
              const count = facets?.byGrade?.[String(g)];
              return (
                <option key={g} value={String(g)}>
                  {formatGrade(g)}
                  {count !== undefined ? ` (${count})` : ""}
                </option>
              );
            })}
          </select>

          <select
            aria-label={t.textbooks.subjectLabel}
            value={subjectFilter}
            onChange={(e) => setSubjectFilter(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:border-[var(--role-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
          >
            <option value="">{t.textbooks.allSubjects}</option>
            {SUBJECT_OPTIONS.map((subj) => {
              const count = facets?.bySubject?.[subj.code];
              return (
                <option key={subj.code} value={subj.code}>
                  {locale === "en" ? subj.en : subj.zh}
                  {count !== undefined ? ` (${count})` : ""}
                </option>
              );
            })}
          </select>
        </div>
      </div>

      {/* Main Split: Catalog List + Textbook Detail & Chapter Tree */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left: Textbook List */}
        <div className={`${surfaceClass} p-4 lg:col-span-5`}>
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">{t.textbooks.catalogTitle}</h3>
            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600 tabular-nums">
              {t.textbooks.catalogCount.replace("{count}", String(textbooks.length))}
            </span>
          </div>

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
            <EmptyState
              illustration="assignments"
              title={t.textbooks.emptyCatalog}
              compact
            />
          ) : (
            <ContentFadeIn>
            <div className="max-h-[640px] space-y-2.5 overflow-y-auto pr-1">
              {textbooks.map((tb) => {
                const selected = tb.id === selectedTextbookId;
                const isBound = boundTextbookIds.has(tb.id);
                return (
                  <button
                    key={tb.id}
                    type="button"
                    onClick={() => handleSelectTextbookCard(tb.id)}
                    className={`w-full rounded-xl border p-3.5 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1 ${
                      selected
                        ? "border-[var(--role-primary)] bg-[var(--role-soft)]/60 shadow-2xs"
                        : "border-slate-200 bg-white hover:border-[var(--role-border)] hover:bg-slate-50/60"
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded-md bg-[var(--role-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--role-soft-ink)]">
                        {pick(tb.regionNameZh, tb.regionNameEn)}
                      </span>
                      <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                        {formatSchoolSystem(tb.schoolSystem)}
                      </span>
                      <span className="rounded-md bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-700">
                        {formatGrade(tb.gradeLevel)} · {pick(tb.subjectZh, tb.subjectEn)}
                      </span>
                      {isBound && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                          <CheckCircle2 className="h-3 w-3" />
                          {t.textbooks.alreadyBoundBadge}
                        </span>
                      )}
                    </div>
                    <p className="mt-2 text-sm font-semibold text-slate-900">
                      <HighlightText text={pick(tb.titleZh, tb.titleEn)} query={searchQuery} />
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {tb.editionName} · {tb.publisher} · {tb.revisionYear}
                    </p>
                  </button>
                );
              })}
            </div>
            </ContentFadeIn>
          )}
        </div>

        {/* Right: Detail & Hierarchical Chapter Tree */}
        <div ref={detailRef} className={`${surfaceClass} p-5 lg:col-span-7`}>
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
            <div className="flex min-h-[300px] flex-col items-center justify-center gap-2 text-center text-sm text-slate-500">
              <BookOpen className="h-8 w-8 text-slate-300" />
              <p>{t.textbooks.selectTextbookPrompt}</p>
            </div>
          ) : (
            <ContentFadeIn className="space-y-5">
              {/* Metadata Header */}
              <div className="border-b border-slate-100 pb-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-[var(--role-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)]">
                    {pick(detail.textbook.regionNameZh, detail.textbook.regionNameEn)}
                  </span>
                  <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
                    {formatSchoolSystem(detail.textbook.schoolSystem)}
                  </span>
                  <span className="rounded-full bg-sky-50 px-2.5 py-0.5 text-xs font-semibold text-sky-700">
                    {t.stages[detail.textbook.stage]} · {formatGrade(detail.textbook.gradeLevel)} ·{" "}
                    {pick(detail.textbook.semester, detail.textbook.semesterEn)}
                  </span>
                </div>

                <h3 className="mt-2.5 text-lg font-bold text-slate-900">
                  {pick(detail.textbook.titleZh, detail.textbook.titleEn)}
                </h3>

                <div className="mt-2 grid gap-2 text-xs text-slate-600 sm:grid-cols-2">
                  <div>
                    <span className="font-semibold text-slate-700">{t.textbooks.editionLabel}: </span>
                    {detail.textbook.editionName} ({detail.textbook.revisionYear})
                  </div>
                  <div>
                    <span className="font-semibold text-slate-700">
                      {t.textbooks.publisherLabel}:{" "}
                    </span>
                    {detail.textbook.publisher}
                  </div>
                </div>

                <div className="mt-3 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/50 p-3 text-xs text-slate-800">
                  <div className="flex items-center gap-1.5 font-semibold text-[var(--role-soft-ink)]">
                    <Compass className="h-3.5 w-3.5 text-[var(--role-primary)]" />
                    <span>{t.textbooks.curriculumStandardLabel}</span>
                  </div>
                  <p className="mt-1 leading-relaxed text-slate-700">
                    {pick(
                      detail.textbook.curriculumStandardZh,
                      detail.textbook.curriculumStandardEn,
                    )}
                  </p>
                </div>

                {/* Teacher Class Binding Control */}
                {role === "teacher" && classes.length > 0 && (
                  <div className="mt-4 space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-slate-700">
                        {t.textbooks.bindToClassTitle}:
                      </span>
                      <select
                        aria-label={t.textbooks.selectClassToBind}
                        value={targetClassId}
                        onChange={(e) => setTargetClassId(e.target.value)}
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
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
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--role-primary)] px-3 py-1.5 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-60"
                      >
                        <Link2 className="h-3.5 w-3.5" />
                        {bindingBusy ? t.textbooks.bindingBtn : t.textbooks.bindBtn}
                      </button>
                    </div>
                    {existingSameSubjectBinding && (
                      <p className="flex items-start gap-1.5 text-[11px] font-medium text-amber-800">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                        <span>
                          {t.textbooks.bindOverwriteWarning.replace(
                            "{title}",
                            pick(
                              existingSameSubjectBinding.textbook.titleZh,
                              existingSameSubjectBinding.textbook.titleEn,
                            ),
                          )}
                        </span>
                      </p>
                    )}
                  </div>
                )}

                {/* School-Owned & Custom Handouts Reader / Annotator */}
                <div className="mt-4 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/45 p-3.5">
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
                      <div className="w-full sm:w-auto sm:min-w-[280px]">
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
                    <p className="mt-2 text-xs text-slate-500">
                      {isEn ? "Loading attached handouts..." : "正在加载已挂载讲义…"}
                    </p>
                  ) : tbDocs.length === 0 ? (
                    <p className="mt-2 text-[11px] text-slate-600">
                      {role === "teacher"
                        ? isEn
                          ? "Upload school-owned PDF, DOCX, or PPTX handouts (up to 25 MB) for automatic TOC extraction, online reading, and AI lesson prep context."
                          : "仅支持教师上传自有合规 PDF / DOCX / PPTX 校本讲义（上限 25 MB），系统自动提取目录与正文并支持师生在线阅读与批注。"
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
                              <span className="truncate font-semibold text-slate-900">
                                {doc.filename}
                              </span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                  doc.parseStatus === "ready"
                                    ? "bg-emerald-100 text-emerald-800"
                                    : doc.parseStatus === "needs_ocr"
                                      ? "bg-amber-100 text-amber-800"
                                      : doc.parseStatus === "failed"
                                        ? "bg-rose-100 text-rose-700"
                                        : "bg-slate-100 text-slate-600"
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
                                <span className="text-[10px] text-slate-400">
                                  {doc.pageCount} {isEn ? "pages" : "页"}
                                </span>
                              )}
                            </div>
                            {doc.summaryText && (
                              <p className="mt-0.5 line-clamp-1 text-[11px] text-slate-500">
                                {doc.summaryText}
                              </p>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setActiveReaderDocId(doc.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--role-soft-ink)] hover:opacity-90"
                            >
                              <Eye className="h-3.5 w-3.5" />
                              <span>{isEn ? "Read & Annotate" : "在线阅读与批注"}</span>
                            </button>
                            {role === "teacher" && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteByodDoc(doc.id)}
                                title={isEn ? "Delete document" : "删除讲义"}
                                className="rounded-lg border border-slate-200 bg-white p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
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
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 font-semibold text-emerald-900">
                      <span>
                        {isEn ? "Chapter Mastery Progress" : "本册学习进度"}:{" "}
                        <span className="tabular-nums">
                          {textbookProgress.summary.masteredCount}/{textbookProgress.summary.totalChapters}
                        </span>{" "}
                        ({textbookProgress.summary.completionPercent}%)
                      </span>
                      <span className="rounded-full bg-white px-2 py-0.5 text-[11px] text-amber-700 tabular-nums">
                        ★ {textbookProgress.summary.bookmarkedCount}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setBookmarkedOnly((v) => !v)}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                        bookmarkedOnly
                          ? "border-amber-400 bg-amber-100 text-amber-900"
                          : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                      }`}
                    >
                      <Star className={`h-3 w-3 ${bookmarkedOnly ? "fill-amber-400 text-amber-500" : ""}`} />
                      <span>{isEn ? "Bookmarked Only" : "仅看收藏章节"}</span>
                    </button>
                  </div>
                  <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-emerald-100">
                    <div
                      className="h-full rounded-full bg-emerald-600 transition-all"
                      style={{ width: `${textbookProgress.summary.completionPercent}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Hierarchical Chapters Tree */}
              <div>
                <h4 className="mb-3 text-sm font-semibold text-slate-900">
                  {t.textbooks.chaptersTitle}
                </h4>

                {detail.chapters.length === 0 ? (
                  <EmptyState
                    illustration="assignments"
                    title={t.textbooks.emptyChapters}
                    compact
                  />
                ) : (
                  <div className="space-y-3">
                    {detail.chapters
                      .filter((unit) => {
                        if (!bookmarkedOnly || role !== "student") return true;
                        const unitBookmarked = Boolean(textbookProgress?.chapters[unit.id]?.isBookmarked);
                        const childBookmarked = unit.children.some((s) =>
                          Boolean(textbookProgress?.chapters[s.id]?.isBookmarked),
                        );
                        return unitBookmarked || childBookmarked;
                      })
                      .map((unit) => {
                      const isExpanded = expandedUnitIds[unit.id] ?? true;
                      return (
                        <div
                          key={unit.id}
                          className="overflow-hidden rounded-xl border border-slate-200 bg-white"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50/80 px-4 py-3">
                            <button
                              type="button"
                              aria-expanded={isExpanded}
                              onClick={() =>
                                setExpandedUnitIds((prev) => ({
                                  ...prev,
                                  [unit.id]: !isExpanded,
                                }))
                              }
                              className="flex min-w-[200px] flex-1 items-center gap-2 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                            >
                              {isExpanded ? (
                                <ChevronDown className="h-4 w-4 shrink-0 text-slate-500" />
                              ) : (
                                <ChevronRight className="h-4 w-4 shrink-0 text-slate-500" />
                              )}
                              <div>
                                <div className="text-sm font-semibold text-slate-900">
                                  {unit.code ? `${unit.code} ` : ""}
                                  <HighlightText
                                    text={pick(unit.titleZh, unit.titleEn)}
                                    query={searchQuery}
                                  />
                                </div>
                                {unit.learningObjectives && (
                                  <p className="mt-0.5 text-xs text-slate-500">
                                    {unit.learningObjectives}
                                  </p>
                                )}
                              </div>
                            </button>

                            {renderChapterActions(detail.textbook, unit)}
                          </div>

                          {isExpanded && (
                            <div className="divide-y divide-slate-100">
                              {(unit.keyPoints.length > 0 || unit.curriculumStandard) && (
                                <div className="space-y-2 bg-slate-50/30 px-4 py-3">
                                  {unit.curriculumStandard && (
                                    <p className="text-xs text-slate-600">
                                      <span className="font-semibold text-slate-700">
                                        {t.textbooks.chapterCurriculumLabel}:{" "}
                                      </span>
                                      {unit.curriculumStandard}
                                    </p>
                                  )}
                                  {unit.keyPoints.length > 0 && (
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="text-[11px] font-semibold text-slate-500">
                                        {t.textbooks.keyPointsLabel}:
                                      </span>
                                      {unit.keyPoints.map((kp) => {
                                        const weak = role === "parent" && isWeakKnowledgePoint(kp);
                                        if (role === "student") {
                                          return (
                                            <button
                                              key={kp}
                                              type="button"
                                              onClick={() =>
                                                void handleStartChapterPractice(detail.textbook, unit, kp)
                                              }
                                              title={
                                                isEn
                                                  ? "Click to practice this knowledge point"
                                                  : "点击直接生成该知识点同步练习"
                                              }
                                              className="inline-flex items-center gap-1 rounded-full bg-[var(--role-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--role-soft-ink)] transition hover:ring-1 hover:ring-[var(--role-primary)]"
                                            >
                                              <HighlightText text={kp} query={searchQuery} />
                                              <PenLine className="h-2.5 w-2.5 opacity-70" />
                                            </button>
                                          );
                                        }
                                        return (
                                          <span
                                            key={kp}
                                            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                                              weak
                                                ? "border border-rose-200 bg-rose-50 text-rose-700"
                                                : "bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                                            }`}
                                          >
                                            <HighlightText text={kp} query={searchQuery} />
                                            {weak && (
                                              <span className="rounded bg-rose-600 px-1 text-[9px] font-bold text-white">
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

                              {unit.children
                                .filter((section) => {
                                  if (!bookmarkedOnly || role !== "student") return true;
                                  return Boolean(textbookProgress?.chapters[section.id]?.isBookmarked);
                                })
                                .map((section) => (
                                <div key={section.id} className="space-y-2 px-4 py-3">
                                  <div className="flex flex-wrap items-start justify-between gap-2">
                                    <div className="min-w-[200px] flex-1">
                                      <p className="text-sm font-medium text-slate-900">
                                        {section.code ? `${section.code} ` : ""}
                                        <HighlightText
                                          text={pick(section.titleZh, section.titleEn)}
                                          query={searchQuery}
                                        />
                                      </p>
                                      {section.learningObjectives && (
                                        <p className="mt-1 text-xs text-slate-600">
                                          <span className="font-semibold text-slate-700">
                                            {t.textbooks.learningObjectivesLabel}:{" "}
                                          </span>
                                          {section.learningObjectives}
                                        </p>
                                      )}
                                      {section.curriculumStandard && (
                                        <p className="mt-1 text-xs text-slate-600">
                                          <span className="font-semibold text-slate-700">
                                            {t.textbooks.chapterCurriculumLabel}:{" "}
                                          </span>
                                          {section.curriculumStandard}
                                        </p>
                                      )}
                                    </div>

                                    {renderChapterActions(detail.textbook, section)}
                                  </div>

                                  {section.keyPoints.length > 0 && (
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="text-[11px] font-semibold text-slate-500">
                                        {t.textbooks.keyPointsLabel}:
                                      </span>
                                      {section.keyPoints.map((kp) => {
                                        const weak = role === "parent" && isWeakKnowledgePoint(kp);
                                        if (role === "student") {
                                          return (
                                            <button
                                              key={kp}
                                              type="button"
                                              onClick={() =>
                                                void handleStartChapterPractice(
                                                  detail.textbook,
                                                  section,
                                                  kp,
                                                )
                                              }
                                              title={
                                                isEn
                                                  ? "Click to practice this knowledge point"
                                                  : "点击直接生成该知识点同步练习"
                                              }
                                              className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2.5 py-0.5 text-[11px] font-medium text-sky-700 transition hover:bg-sky-100 hover:ring-1 hover:ring-sky-300"
                                            >
                                              <HighlightText text={kp} query={searchQuery} />
                                              <PenLine className="h-2.5 w-2.5 opacity-70" />
                                            </button>
                                          );
                                        }
                                        return (
                                          <span
                                            key={kp}
                                            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                                              weak
                                                ? "border border-rose-200 bg-rose-50 text-rose-700"
                                                : "bg-sky-50 text-sky-700"
                                            }`}
                                          >
                                            <HighlightText text={kp} query={searchQuery} />
                                            {weak && (
                                              <span className="rounded bg-rose-600 px-1 text-[9px] font-bold text-white">
                                                {t.parent.textbookWeakPointBadge}
                                              </span>
                                            )}
                                          </span>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              ))}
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
          <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-3">
            <div>
              <h3 id={practiceModalTitleId} className="text-base font-bold text-slate-900">
                {isEn ? "Chapter Sync Practice" : "章节知识点同步练习"}
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">{practiceContextLabel}</p>
            </div>
            <button
              type="button"
              onClick={() => setPracticeOpen(false)}
              aria-label={t.common.closeDialog}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-4 max-h-[65vh] space-y-4 overflow-y-auto pr-1">
            {practiceLoading ? (
              <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin text-emerald-600" />
                <span>{isEn ? "Generating targeted questions..." : "正在生成章节同步巩固题..."}</span>
              </div>
            ) : practiceError ? (
              <InlineErrorAlert message={practiceError} />
            ) : practiceSession ? (
              <>
                {practiceSession.status === "completed" && practiceSession.score !== null && (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800">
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
                      className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 text-xs"
                    >
                      <p className="font-semibold text-slate-900">
                        {idx + 1}. {q.prompt}
                      </p>
                      {q.options && q.options.length > 0 ? (
                        <div className="space-y-1.5">
                          {q.options.map((opt) => (
                            <label
                              key={opt}
                              className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-slate-700 hover:border-emerald-300"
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
                          className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-800"
                        />
                      )}

                      {practiceSession.status === "completed" && (
                        <div
                          className={`rounded-lg px-2.5 py-1.5 text-[11px] ${
                            ansRecord?.isCorrect
                              ? "bg-emerald-50 text-emerald-800"
                              : "bg-rose-50 text-rose-800"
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
                          {q.explanation && <p className="mt-0.5 text-slate-600">{q.explanation}</p>}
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
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-60"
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

      {/* Lazy-Loaded Online PDF / Handout Reader & Annotator Modal */}
      {activeReaderDocId && (
        <Suspense
          fallback={
            <div className="k12-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 text-sm text-white">
              <Loader2 className="mr-2 h-5 w-5 animate-spin" />
              {isEn ? "Loading PDF Reader..." : "正在按需加载在线阅读器…"}
            </div>
          }
        >
          <LazyPdfAnnotatorViewer
            documentId={activeReaderDocId}
            currentUserId={currentUserId}
            canRunOcr={role === "teacher"}
            aiSettings={aiSettings}
            locale={locale}
            onClose={() => setActiveReaderDocId(null)}
            onUpdated={() => {
              if (selectedTextbookId) void loadTextbookDocs(selectedTextbookId);
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
