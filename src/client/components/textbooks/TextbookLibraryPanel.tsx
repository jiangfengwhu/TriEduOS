import {
  AlertTriangle,
  BookMarked,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Compass,
  Link2,
  MapPin,
  MessageSquare,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ClassTextbookBindingItem,
  CurriculumRegionItem,
  K12Stage,
  SchoolClassSummary,
  SchoolSystem,
  TextbookCatalogFacets,
  TextbookChapterNode,
  TextbookDetailResponse,
  TextbookSummary,
  WorkspaceRole,
} from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import {
  deleteTextbookBinding,
  fetchCurriculumRegions,
  fetchTextbookBindings,
  fetchTextbookDetail,
  fetchTextbooks,
  upsertTextbookBinding,
} from "../../lib/api";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { isAbortError } from "../../lib/useAsyncResource";
import { useConfirm } from "../ui/ConfirmDialog";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";
import { CardListSkeleton } from "../ui/Skeleton";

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
  classes?: SchoolClassSummary[];
  studentId?: string;
  weakKnowledgePoints?: string[];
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
  classes = [],
  studentId,
  weakKnowledgePoints = [],
  onPrepLesson,
  onAssignFromChapter,
  onStartTutor,
  onParentAskAI,
  onParentContactTeacher,
}: TextbookLibraryPanelProps) {
  const { t, pick, locale } = useI18n();
  const confirm = useConfirm();
  const detailRef = useRef<HTMLDivElement | null>(null);

  const [regions, setRegions] = useState<CurriculumRegionItem[]>([]);
  const [textbooks, setTextbooks] = useState<TextbookSummary[]>([]);
  const [facets, setFacets] = useState<TextbookCatalogFacets | null>(null);
  const [bindings, setBindings] = useState<ClassTextbookBindingItem[]>([]);
  const [selectedTextbookId, setSelectedTextbookId] = useState<string>("");
  const [detail, setDetail] = useState<TextbookDetailResponse | null>(null);
  const [expandedUnitIds, setExpandedUnitIds] = useState<Record<string, boolean>>({});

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

  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);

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

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void loadCatalog(controller.signal);
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [loadCatalog]);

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

  function handleSelectTextbookCard(tbId: string) {
    setSelectedTextbookId(tbId);
    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      requestAnimationFrame(() => {
        detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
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
    const title = pick(binding.textbook.titleZh, binding.textbook.titleEn);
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

  function renderChapterActions(textbook: TextbookSummary, chapter: TextbookChapterNode) {
    return (
      <div className="flex flex-wrap items-center gap-1.5">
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
            {bindings.map((binding) => (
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
                    <span className="text-[11px] font-medium text-slate-500">
                      {pick(binding.textbook.regionNameZh, binding.textbook.regionNameEn)} ·{" "}
                      {formatSchoolSystem(binding.textbook.schoolSystem)}
                    </span>
                  </div>
                  <p className="mt-1.5 text-sm font-semibold text-slate-900">
                    {pick(binding.textbook.titleZh, binding.textbook.titleEn)}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {binding.textbook.editionName} · {binding.textbook.publisher}
                  </p>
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
            ))}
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
                <div className="mt-2.5 flex items-center gap-2 text-[11px] font-semibold text-slate-600 tabular-nums">
                  <span className="rounded-md bg-slate-100 px-2 py-0.5">
                    {t.textbooks.catalogCount.replace("{count}", String(region.textbookCount))}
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
              {facets?.bySchoolSystem["6-3"] ? ` (${facets.bySchoolSystem["6-3"]})` : ""}
            </option>
            <option value="5-4">
              {t.textbooks.schoolSystem54}
              {facets?.bySchoolSystem["5-4"] ? ` (${facets.bySchoolSystem["5-4"]})` : ""}
            </option>
            <option value="unified">
              {t.textbooks.schoolSystemUnified}
              {facets?.bySchoolSystem["unified"] ? ` (${facets.bySchoolSystem["unified"]})` : ""}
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
              const count = facets?.byGrade[String(g)];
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
              const count = facets?.bySubject[subj.code];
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
            <div className="rounded-xl border border-dashed border-slate-200 p-8 text-center text-sm text-slate-500">
              {t.textbooks.emptyCatalog}
            </div>
          ) : (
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
                      {pick(tb.titleZh, tb.titleEn)}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {tb.editionName} · {tb.publisher} · {tb.revisionYear}
                    </p>
                  </button>
                );
              })}
            </div>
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
            <div className="space-y-5">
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
              </div>

              {/* Hierarchical Chapters Tree */}
              <div>
                <h4 className="mb-3 text-sm font-semibold text-slate-900">
                  {t.textbooks.chaptersTitle}
                </h4>

                {detail.chapters.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
                    {t.textbooks.emptyChapters}
                  </p>
                ) : (
                  <div className="space-y-3">
                    {detail.chapters.map((unit) => {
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
                                  {pick(unit.titleZh, unit.titleEn)}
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
                                        return (
                                          <span
                                            key={kp}
                                            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                                              weak
                                                ? "border border-rose-200 bg-rose-50 text-rose-700"
                                                : "bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                                            }`}
                                          >
                                            <span>{kp}</span>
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

                              {unit.children.map((section) => (
                                <div key={section.id} className="space-y-2 px-4 py-3">
                                  <div className="flex flex-wrap items-start justify-between gap-2">
                                    <div className="min-w-[200px] flex-1">
                                      <p className="text-sm font-medium text-slate-900">
                                        {section.code ? `${section.code} ` : ""}
                                        {pick(section.titleZh, section.titleEn)}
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
                                        return (
                                          <span
                                            key={kp}
                                            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                                              weak
                                                ? "border border-rose-200 bg-rose-50 text-rose-700"
                                                : "bg-sky-50 text-sky-700"
                                            }`}
                                          >
                                            <span>{kp}</span>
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
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
