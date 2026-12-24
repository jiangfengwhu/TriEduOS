import {
  BookMarked,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Compass,
  Link2,
  MapPin,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  ClassTextbookBindingItem,
  CurriculumRegionItem,
  K12Stage,
  SchoolClassSummary,
  SchoolSystem,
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

interface TextbookLibraryPanelProps {
  role: WorkspaceRole;
  classes?: SchoolClassSummary[];
  studentId?: string;
  onPrepLesson?: (payload: TextbookPrepLaunchPayload) => void;
  onStartTutor?: (payload: TextbookTutorLaunchPayload) => void;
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
  { code: "morality_law", zh: "道德与法治", en: "Morality & Law" },
  { code: "politics", zh: "思想政治", en: "Politics" },
  { code: "science", zh: "科学", en: "Science" },
];

export function TextbookLibraryPanel({
  role,
  classes = [],
  studentId,
  onPrepLesson,
  onStartTutor,
}: TextbookLibraryPanelProps) {
  const { t, pick, locale } = useI18n();

  const [regions, setRegions] = useState<CurriculumRegionItem[]>([]);
  const [textbooks, setTextbooks] = useState<TextbookSummary[]>([]);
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

  useEffect(() => {
    if (!targetClassId && classes.length > 0) {
      setTargetClassId(classes[0].id);
    }
  }, [classes, targetClassId]);

  const loadBindings = useCallback(async () => {
    try {
      const res = await fetchTextbookBindings(
        role === "parent" && studentId ? { studentId } : undefined,
      );
      setBindings(res.bindings);
    } catch {
      setBindings([]);
    }
  }, [role, studentId]);

  useEffect(() => {
    void fetchCurriculumRegions()
      .then((res) => setRegions(res.regions))
      .catch(() => setRegions([]));
  }, []);

  useEffect(() => {
    void loadBindings();
  }, [loadBindings]);

  const loadCatalog = useCallback(async () => {
    setLoadingCatalog(true);
    try {
      const res = await fetchTextbooks({
        region: regionFilter || undefined,
        stage: stageFilter || undefined,
        schoolSystem: schoolSystemFilter || undefined,
        grade: gradeFilter ? Number(gradeFilter) : undefined,
        subject: subjectFilter || undefined,
        q: searchQuery.trim() || undefined,
      });
      setTextbooks(res.textbooks);
      setSelectedTextbookId((prev) => {
        if (prev && res.textbooks.some((item) => item.id === prev)) return prev;
        return res.textbooks[0]?.id ?? "";
      });
    } catch {
      setTextbooks([]);
    } finally {
      setLoadingCatalog(false);
    }
  }, [regionFilter, stageFilter, schoolSystemFilter, gradeFilter, subjectFilter, searchQuery]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadCatalog();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadCatalog]);

  useEffect(() => {
    if (!selectedTextbookId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setLoadingDetail(true);
    void fetchTextbookDetail(selectedTextbookId)
      .then((res) => {
        if (cancelled) return;
        setDetail(res);
        const initialExpanded: Record<string, boolean> = {};
        for (const unit of res.chapters) {
          initialExpanded[unit.id] = true;
        }
        setExpandedUnitIds(initialExpanded);
      })
      .catch(() => {
        if (!cancelled) setDetail(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedTextbookId]);

  const boundTextbookIds = useMemo(() => new Set(bindings.map((b) => b.textbookId)), [bindings]);

  const stageGrades = useMemo(() => {
    if (stageFilter === "elementary") return [1, 2, 3, 4, 5, 6];
    if (stageFilter === "middle") return [6, 7, 8, 9];
    if (stageFilter === "high") return [10, 11, 12];
    return [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  }, [stageFilter]);

  function formatSchoolSystem(system: string): string {
    if (system === "5-4") return t.textbooks.schoolSystem54;
    if (system === "6-3") return t.textbooks.schoolSystem63;
    if (system.includes("5-4") && system.includes("6-3")) return t.textbooks.schoolSystemBoth;
    return system;
  }

  function formatGrade(grade: number): string {
    return t.textbooks.gradeFormat.replace("{grade}", String(grade));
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

  async function handleUnbind(bindingId: string) {
    setFeedback(null);
    try {
      await deleteTextbookBinding(bindingId);
      await loadBindings();
      setFeedback({ type: "ok", text: t.textbooks.unboundSuccess });
    } catch (err) {
      setFeedback({
        type: "err",
        text: getLocalizedErrorMessage(err, t, t.textbooks.unbindFailed),
      });
    }
  }

  const boundBannerTitle =
    role === "teacher"
      ? t.textbooks.boundBannerTitleTeacher
      : role === "student"
        ? t.textbooks.boundBannerTitleStudent
        : t.textbooks.boundBannerTitleParent;

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="rounded-2xl border border-slate-200 bg-gradient-to-r from-indigo-600 via-sky-600 to-emerald-600 p-6 text-white shadow-sm">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-xs font-semibold backdrop-blur-xs">
              <BookMarked className="h-3.5 w-3.5" />
              <span>{t.textbooks.curriculumBannerBadge}</span>
            </div>
            <h2 className="mt-2 text-2xl font-bold tracking-tight">{t.textbooks.title}</h2>
            <p className="mt-1 max-w-3xl text-sm text-indigo-50">{t.textbooks.subtitle}</p>
          </div>
          <div className="flex items-start gap-2 rounded-xl bg-slate-950/25 px-3.5 py-2.5 text-xs text-indigo-50 md:max-w-sm">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />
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
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Link2 className="h-4 w-4 text-indigo-600" />
            <h3 className="text-sm font-semibold text-slate-900">{boundBannerTitle}</h3>
          </div>
          <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold text-indigo-700">
            {bindings.length}
          </span>
        </div>

        {bindings.length === 0 ? (
          <p className="mt-2 text-xs text-slate-500">{t.textbooks.boundBannerEmpty}</p>
        ) : (
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {bindings.map((binding) => (
              <div
                key={binding.id}
                className="flex flex-col justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 transition hover:border-indigo-300"
              >
                <button
                  type="button"
                  onClick={() => setSelectedTextbookId(binding.textbookId)}
                  className="text-left"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded-md bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                      {pick(binding.className, binding.classNameEn)}
                    </span>
                    <span className="text-[11px] font-medium text-slate-500">
                      {pick(binding.textbook.regionNameZh, binding.textbook.regionNameEn)} ·{" "}
                      {binding.textbook.schoolSystem}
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
                      onClick={() => void handleUnbind(binding.id)}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50"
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
            <MapPin className="h-4 w-4 text-indigo-600" />
            {t.textbooks.regionsTitle}
          </h3>
          {regionFilter && (
            <button
              type="button"
              onClick={() => setRegionFilter("")}
              className="text-xs font-medium text-indigo-600 hover:underline"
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
                onClick={() => setRegionFilter(active ? "" : region.code)}
                className={`rounded-2xl border p-4 text-left transition ${
                  active
                    ? "border-indigo-500 bg-indigo-50/70 ring-2 ring-indigo-200"
                    : "border-slate-200 bg-white hover:border-indigo-300"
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
                <p className="mt-1 text-xs font-medium text-indigo-700">
                  {pick(region.stageNoteZh, region.stageNoteEn)}
                </p>
                <p className="mt-1.5 line-clamp-2 text-xs text-slate-500">
                  {pick(region.descriptionZh, region.descriptionEn)}
                </p>
                <div className="mt-2.5 flex items-center gap-2 text-[11px] font-semibold text-slate-600">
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
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <div className="relative lg:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t.textbooks.searchPlaceholder}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-800 placeholder:text-slate-400 focus:border-indigo-400 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
            />
          </div>

          <select
            aria-label={t.textbooks.stageLabel}
            value={stageFilter}
            onChange={(e) => {
              setStageFilter(e.target.value as "" | K12Stage);
              setGradeFilter("");
            }}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:border-indigo-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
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
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:border-indigo-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
          >
            <option value="">{t.textbooks.allSchoolSystems}</option>
            <option value="6-3">{t.textbooks.schoolSystem63}</option>
            <option value="5-4">{t.textbooks.schoolSystem54}</option>
          </select>

          <select
            aria-label={t.textbooks.gradeLabel}
            value={gradeFilter}
            onChange={(e) => setGradeFilter(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:border-indigo-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
          >
            <option value="">{t.textbooks.allGrades}</option>
            {stageGrades.map((g) => (
              <option key={g} value={String(g)}>
                {formatGrade(g)}
              </option>
            ))}
          </select>

          <select
            aria-label={t.textbooks.subjectLabel}
            value={subjectFilter}
            onChange={(e) => setSubjectFilter(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:border-indigo-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
          >
            <option value="">{t.textbooks.allSubjects}</option>
            {SUBJECT_OPTIONS.map((subj) => (
              <option key={subj.code} value={subj.code}>
                {locale === "en" ? subj.en : subj.zh}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Main Split: Catalog List + Textbook Detail & Chapter Tree */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left: Textbook List */}
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs lg:col-span-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">{t.textbooks.catalogTitle}</h3>
            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
              {t.textbooks.catalogCount.replace("{count}", String(textbooks.length))}
            </span>
          </div>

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
                    onClick={() => setSelectedTextbookId(tb.id)}
                    className={`w-full rounded-xl border p-3.5 text-left transition ${
                      selected
                        ? "border-indigo-500 bg-indigo-50/70 shadow-2xs"
                        : "border-slate-200 bg-white hover:border-indigo-300 hover:bg-slate-50/60"
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded-md bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                        {pick(tb.regionNameZh, tb.regionNameEn)}
                      </span>
                      <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                        {tb.schoolSystem}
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
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs lg:col-span-7">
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
                  <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 text-xs font-semibold text-indigo-700">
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

                <div className="mt-3 rounded-xl border border-indigo-100 bg-indigo-50/50 p-3 text-xs text-indigo-900">
                  <div className="flex items-center gap-1.5 font-semibold text-indigo-700">
                    <Compass className="h-3.5 w-3.5" />
                    <span>{t.textbooks.curriculumStandardLabel}</span>
                  </div>
                  <p className="mt-1 leading-relaxed">
                    {pick(
                      detail.textbook.curriculumStandardZh,
                      detail.textbook.curriculumStandardEn,
                    )}
                  </p>
                </div>

                {/* Teacher Class Binding Control */}
                {role === "teacher" && classes.length > 0 && (
                  <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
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
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-700 disabled:opacity-60"
                    >
                      <Link2 className="h-3.5 w-3.5" />
                      {bindingBusy ? t.textbooks.bindingBtn : t.textbooks.bindBtn}
                    </button>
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
                          <div className="flex items-center justify-between gap-2 bg-slate-50/80 px-4 py-3">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedUnitIds((prev) => ({
                                  ...prev,
                                  [unit.id]: !isExpanded,
                                }))
                              }
                              className="flex flex-1 items-center gap-2 text-left"
                            >
                              {isExpanded ? (
                                <ChevronDown className="h-4 w-4 text-slate-500" />
                              ) : (
                                <ChevronRight className="h-4 w-4 text-slate-500" />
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

                            {unit.children.length === 0 && role === "teacher" && onPrepLesson && (
                              <button
                                type="button"
                                onClick={() =>
                                  onPrepLesson({
                                    textbook: detail.textbook,
                                    chapter: unit,
                                    classId: targetClassId || undefined,
                                  })
                                }
                                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-indigo-700"
                              >
                                <Sparkles className="h-3 w-3" />
                                {t.textbooks.ctaPrepLesson}
                              </button>
                            )}
                            {unit.children.length === 0 && role === "student" && onStartTutor && (
                              <button
                                type="button"
                                onClick={() =>
                                  onStartTutor({
                                    textbook: detail.textbook,
                                    chapter: unit,
                                    knowledgePoint: unit.keyPoints[0],
                                  })
                                }
                                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-700"
                              >
                                <Sparkles className="h-3 w-3" />
                                {t.textbooks.ctaStartTutor}
                              </button>
                            )}
                          </div>

                          {isExpanded && (
                            <div className="divide-y divide-slate-100">
                              {unit.children.length === 0 && unit.keyPoints.length > 0 && (
                                <div className="px-4 py-3">
                                  <div className="flex flex-wrap gap-1.5">
                                    {unit.keyPoints.map((kp) => (
                                      <span
                                        key={kp}
                                        className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-medium text-indigo-700"
                                      >
                                        {kp}
                                      </span>
                                    ))}
                                  </div>
                                </div>
                              )}

                              {unit.children.map((section) => (
                                <div key={section.id} className="space-y-2 px-4 py-3">
                                  <div className="flex flex-wrap items-start justify-between gap-2">
                                    <div>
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
                                    </div>

                                    {role === "teacher" && onPrepLesson && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onPrepLesson({
                                            textbook: detail.textbook,
                                            chapter: section,
                                            classId: targetClassId || undefined,
                                          })
                                        }
                                        className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-700"
                                      >
                                        <Sparkles className="h-3.5 w-3.5" />
                                        {t.textbooks.ctaPrepLesson}
                                      </button>
                                    )}

                                    {role === "student" && onStartTutor && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onStartTutor({
                                            textbook: detail.textbook,
                                            chapter: section,
                                            knowledgePoint: section.keyPoints[0],
                                          })
                                        }
                                        className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-700"
                                      >
                                        <Sparkles className="h-3.5 w-3.5" />
                                        {t.textbooks.ctaStartTutor}
                                      </button>
                                    )}
                                  </div>

                                  {section.keyPoints.length > 0 && (
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="text-[11px] font-semibold text-slate-500">
                                        {t.textbooks.keyPointsLabel}:
                                      </span>
                                      {section.keyPoints.map((kp) => (
                                        <span
                                          key={kp}
                                          className="rounded-full bg-sky-50 px-2.5 py-0.5 text-[11px] font-medium text-sky-700"
                                        >
                                          {kp}
                                        </span>
                                      ))}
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
