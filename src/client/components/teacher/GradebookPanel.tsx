import {
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Search,
  SlidersHorizontal,
  User,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState, type SubmitEvent } from "react";
import type {
  AgentFocusedEntity,
  AssignmentCategory,
  GradebookAssignmentSummary,
  GradebookResponse,
  GradebookStudentRow,
  GradebookWeightMissingPolicy,
  LessonPlanToAssignmentDraft,
  RemediationLessonContext,
  SchoolClassSummary,
} from "../../../shared/types";
import { useAgentContextBridge } from "../../agent/useAgentContextBridge";
import { useI18n } from "../../i18n/context";
import {
  fetchClassGradebook,
  gradeSubmission,
  updateGradebookWeightsApi,
} from "../../lib/api";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { shouldShowDispersionStats, shouldShowGradebookCharts } from "../../lib/ui-semantics";
import { isAbortError } from "../../lib/useAsyncResource";
import type { EChartsCoreOption } from "echarts/core";
import { EChartsBox } from "../charts/EChartsBox";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";
import { Dialog } from "../ui/Dialog";
import { EmptyState } from "../ui/EmptyState";
import { ContentFadeIn, TableSkeleton } from "../ui/Skeleton";
import { QuestionAnalyticsModal } from "./QuestionAnalyticsModal";
import { StudentProfile360Drawer } from "./StudentProfile360Drawer";
import { ClassMistakesAnalyticsPanel } from "./ClassMistakesAnalyticsPanel";
import { useSelectedClassId } from "./useSelectedClassId";

const ASSESSMENT_CATEGORIES: Array<{
  key: AssignmentCategory;
  zh: string;
  en: string;
}> = [
  { key: "homework", zh: "作业", en: "Homework" },
  { key: "quiz", zh: "测验", en: "Quiz" },
  { key: "midterm", zh: "期中", en: "Midterm" },
  { key: "final", zh: "期末", en: "Final" },
  { key: "participation", zh: "平时", en: "Participation" },
];

const DEFAULT_WEIGHTS: Record<AssignmentCategory, number> = {
  homework: 30,
  quiz: 20,
  midterm: 20,
  final: 25,
  participation: 5,
};

interface GradebookPanelProps {
  classes: SchoolClassSummary[];
  selectedClassId?: string;
  onSelectClassId?: (classId: string) => void;
  onOpenAssignmentGrading?: (assignmentId: string, studentId?: string) => void;
  onCreateRemediationLesson?: (
    context: RemediationLessonContext | string,
    classId?: string,
  ) => void;
  onCreateRemediationAssignment?: (draft: LessonPlanToAssignmentDraft) => void;
  onGoToParentLinkCode?: (studentId: string) => void;
}

type SortKey = "name" | "avgDesc" | "avgAsc" | "completionDesc";

function sanitizeCsvCell(value: string | number | null | undefined): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const formulaSafe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  const escaped = formulaSafe.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function GradebookPanel({
  classes,
  selectedClassId: controlledClassId,
  onSelectClassId,
  onOpenAssignmentGrading,
  onCreateRemediationLesson,
  onCreateRemediationAssignment,
  onGoToParentLinkCode,
}: GradebookPanelProps) {
  const { t, pick, locale } = useI18n();
  const inlineGradeTitleId = useId();
  const weightsModalTitleId = useId();
  const [selectedClassId, setSelectedClassId] = useSelectedClassId({
    classes,
    controlledClassId,
    onSelectClassId,
  });

  const [gradebook, setGradebook] = useState<GradebookResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Wave 1: Weighted Gradebook Config Modal, Question Analytics Modal, Student 360° Drawer
  const [weightsModalOpen, setWeightsModalOpen] = useState(false);
  const [weightDraft, setWeightDraft] = useState<Record<AssignmentCategory, number>>({
    ...DEFAULT_WEIGHTS,
  });
  const [missingPolicyDraft, setMissingPolicyDraft] =
    useState<GradebookWeightMissingPolicy>("normalize");
  const [savingWeights, setSavingWeights] = useState(false);
  const [weightsError, setWeightsError] = useState<string | null>(null);
  const [analyticsAssignmentId, setAnalyticsAssignmentId] = useState<string | null>(null);
  const [profile360StudentId, setProfile360StudentId] = useState<string | null>(null);
  const [chartsExpanded, setChartsExpanded] = useState(false);

  const gradebookAgentContext = useMemo(() => {
    const activeClass = classes.find((c) => c.id === selectedClassId);
    const focusedStudent = profile360StudentId
      ? gradebook?.students.find((s) => s.studentId === profile360StudentId)
      : undefined;
    const focusedAssignment = analyticsAssignmentId
      ? gradebook?.assignments.find((a) => a.id === analyticsAssignmentId)
      : undefined;
    const entities: AgentFocusedEntity[] = [];
    if (focusedStudent) {
      entities.push({
        type: "student",
        id: focusedStudent.studentId,
        label: pick(focusedStudent.displayName, focusedStudent.displayNameEn),
      });
    }
    if (focusedAssignment) {
      entities.push({
        type: "assignment",
        id: focusedAssignment.id,
        label: pick(focusedAssignment.titleZh, focusedAssignment.titleEn),
      });
    }
    if (!selectedClassId && entities.length === 0) return null;
    return {
      classId: selectedClassId || undefined,
      className: activeClass ? pick(activeClass.className, activeClass.classNameEn) : undefined,
      studentId: focusedStudent?.studentId,
      studentName: focusedStudent
        ? pick(focusedStudent.displayName, focusedStudent.displayNameEn)
        : undefined,
      entities,
    };
  }, [classes, selectedClassId, gradebook, profile360StudentId, analyticsAssignmentId, pick]);
  const handleGradebookWorkspaceAction = useCallback(
    (action: import("../../lib/agent-store").AgentWorkspaceAction): boolean | void => {
      const classIdFromDraft =
        typeof action.draftValues?.classId === "string" ? action.draftValues.classId.trim() : "";
      if (classIdFromDraft && classes.some((c) => c.id === classIdFromDraft)) {
        setSelectedClassId(classIdFromDraft);
      }
      if (action.type === "focusEntity") {
        if (action.entity?.type === "student" && action.entity.id) {
          setProfile360StudentId(action.entity.id);
          return true;
        }
        if (action.entity?.type === "assignment" && action.entity.id) {
          setAnalyticsAssignmentId(action.entity.id);
          return true;
        }
      }
      if (action.type === "navigate" && action.targetTab === "gradebook") {
        return true;
      }
      return false;
    },
    [classes, setSelectedClassId],
  );
  useAgentContextBridge("teacher-gradebook", gradebookAgentContext, {
    targetTab: "gradebook",
    onWorkspaceAction: handleGradebookWorkspaceAction,
  });

  // Filter / sort state
  const [searchQuery, setSearchQuery] = useState("");
  const [sortBy, setSortBy] = useState<SortKey>("name");
  const [masteryFilter, setMasteryFilter] = useState<string>("all");

  // Inline grading popover state
  const [inlineCell, setInlineCell] = useState<{
    student: GradebookStudentRow;
    assignment: GradebookAssignmentSummary;
    submissionId: string;
    score: string;
    feedback: string;
    initialFeedback: string;
    hasRubricScores: boolean;
  } | null>(null);
  const [savingInline, setSavingInline] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const loadGradebook = useCallback(
    async (clsId: string, signal?: AbortSignal) => {
      if (!clsId) return;
      setLoading(true);
      setLoadError(null);
      try {
        const data = await fetchClassGradebook(clsId, signal);
        if (signal?.aborted) return;
        setGradebook(data);
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return;
        setLoadError(getLocalizedErrorMessage(err, t, t.common.loadFailed));
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [t],
  );

  useEffect(() => {
    if (!selectedClassId) return;
    setInlineCell(null);
    const controller = new AbortController();
    void loadGradebook(selectedClassId, controller.signal);
    return () => controller.abort();
  }, [selectedClassId, loadGradebook]);

  const filteredStudents = useMemo(() => {
    if (!gradebook) return [];
    const q = searchQuery.trim().toLowerCase();
    const list = gradebook.students.filter((st) => {
      if (masteryFilter !== "all" && st.masteryLevel !== masteryFilter) return false;
      if (!q) return true;
      return (
        st.displayName.toLowerCase().includes(q) ||
        st.displayNameEn.toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) => {
      if (sortBy === "avgDesc") return (b.averageScore ?? -1) - (a.averageScore ?? -1);
      if (sortBy === "avgAsc") return (a.averageScore ?? 999) - (b.averageScore ?? 999);
      if (sortBy === "completionDesc") return b.completionRate - a.completionRate;
      return a.displayName.localeCompare(b.displayName);
    });
  }, [gradebook, masteryFilter, searchQuery, sortBy]);

  const distribution = useMemo(() => {
    const counts = { excellent: 0, proficient: 0, developing: 0, needsSupport: 0 };
    if (!gradebook) return counts;
    for (const st of gradebook.students) {
      if (st.masteryLevel === "excellent") counts.excellent += 1;
      else if (st.masteryLevel === "proficient") counts.proficient += 1;
      else if (st.masteryLevel === "developing") counts.developing += 1;
      else if (st.masteryLevel === "needs-support") counts.needsSupport += 1;
    }
    return counts;
  }, [gradebook]);

  function handleExportCsv() {
    if (!gradebook) return;
    const activeCls = classes.find((c) => c.id === selectedClassId);
    const headers = [
      t.teacher.gbStudentCol,
      ...gradebook.assignments.map((a) => `${pick(a.titleZh, a.titleEn)} (/${a.maxScore})`),
      isEn ? "Weighted Total (%)" : "加权总评 (%)",
      `${t.teacher.gbAverageCol} (%)`,
      ...ASSESSMENT_CATEGORIES.map((c) => `${isEn ? c.en : c.zh} (%)`),
      `${t.teacher.gbCompletionCol} (%)`,
      t.teacher.gbMasteryCol,
    ];
    const rows = filteredStudents.map((st) => [
      pick(st.displayName, st.displayNameEn),
      ...gradebook.assignments.map((a) => {
        const cell = st.scores[a.id];
        if ((cell?.status as string | undefined) === "not_assigned") {
          return isEn ? "Not assigned" : "未布置";
        }
        if (cell?.score !== null && cell?.score !== undefined) return cell.score;
        if (cell?.status === "late") return t.common.submissionLate;
        if (cell?.status === "submitted") return t.common.submissionSubmitted;
        return "";
      }),
      st.weightedAverageScore !== null && st.weightedAverageScore !== undefined
        ? st.weightedAverageScore
        : st.averageScore !== null
          ? st.averageScore
          : "",
      st.equalAverageScore !== null && st.equalAverageScore !== undefined
        ? st.equalAverageScore
        : st.averageScore !== null
          ? st.averageScore
          : "",
      ...ASSESSMENT_CATEGORIES.map((c) => {
        const val = st.categoryAverages?.[c.key];
        return val !== null && val !== undefined ? val : "";
      }),
      st.completionRate,
      masteryText(st.masteryLevel),
    ]);
    const csvLines = [headers, ...rows].map((row) => row.map(sanitizeCsvCell).join(","));
    const blob = new Blob(["\uFEFF" + csvLines.join("\r\n")], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const safeName = (activeCls ? pick(activeCls.className, activeCls.classNameEn) : "gradebook")
      .replace(/[^\w\u4e00-\u9fa5-]+/g, "_");
    link.href = url;
    link.download = `${safeName}_gradebook.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function handleOpenWeightsModal() {
    const cfg = gradebook?.weightConfig;
    setWeightDraft({
      homework: cfg?.weights?.homework ?? DEFAULT_WEIGHTS.homework,
      quiz: cfg?.weights?.quiz ?? DEFAULT_WEIGHTS.quiz,
      midterm: cfg?.weights?.midterm ?? DEFAULT_WEIGHTS.midterm,
      final: cfg?.weights?.final ?? DEFAULT_WEIGHTS.final,
      participation: cfg?.weights?.participation ?? DEFAULT_WEIGHTS.participation,
    });
    setMissingPolicyDraft(cfg?.missingCategoryPolicy ?? "normalize");
    setWeightsError(null);
    setWeightsModalOpen(true);
  }

  const totalWeightPercent = useMemo(
    () =>
      ASSESSMENT_CATEGORIES.reduce(
        (acc, cat) => acc + (Number(weightDraft[cat.key]) || 0),
        0,
      ),
    [weightDraft],
  );

  async function handleSaveWeights(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selectedClassId) return;
    if (Math.round(totalWeightPercent * 100) !== 10000) {
      setWeightsError(
        isEn
          ? `Weights must sum to 100% (currently ${totalWeightPercent}%)`
          : `各类别权重之和必须等于 100%（当前为 ${totalWeightPercent}%）`,
      );
      return;
    }
    setSavingWeights(true);
    setWeightsError(null);
    try {
      await updateGradebookWeightsApi(selectedClassId, {
        weights: weightDraft,
        missingCategoryPolicy: missingPolicyDraft,
      });
      setWeightsModalOpen(false);
      await loadGradebook(selectedClassId);
    } catch (err) {
      setWeightsError(getLocalizedErrorMessage(err, t));
    } finally {
      setSavingWeights(false);
    }
  }

  async function handleSaveInlineGrade(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!inlineCell) return;
    const numeric = Number(inlineCell.score);
    if (Number.isNaN(numeric) || numeric < 0 || numeric > inlineCell.assignment.maxScore) {
      setInlineError(t.errors.INVALID_SCORE);
      return;
    }
    setSavingInline(true);
    setInlineError(null);
    try {
      const trimmedFeedback = inlineCell.feedback.trim();
      const feedbackChanged = trimmedFeedback !== inlineCell.initialFeedback.trim();
      await gradeSubmission(inlineCell.submissionId, {
        score: numeric,
        ...(feedbackChanged ? { feedback: trimmedFeedback } : {}),
      });
      setInlineCell(null);
      await loadGradebook(selectedClassId);
    } catch (err) {
      setInlineError(getLocalizedErrorMessage(err, t));
    } finally {
      setSavingInline(false);
    }
  }

  const masteryText = (level: GradebookStudentRow["masteryLevel"]) => {
    switch (level) {
      case "excellent":
        return t.teacher.gbMasteryExcellent;
      case "proficient":
        return t.teacher.gbMasteryProficient;
      case "developing":
        return t.teacher.gbMasteryDeveloping;
      case "needs-support":
        return t.teacher.gbMasteryNeedsSupport;
      default:
        return t.teacher.gbMasteryNoData;
    }
  };

  const masteryBadge = (level: GradebookStudentRow["masteryLevel"]) => {
    const cls =
      level === "excellent"
        ? "bg-emerald-100 text-emerald-700"
        : level === "proficient"
          ? "bg-sky-100 text-sky-700"
          : level === "developing"
            ? "bg-amber-100 text-amber-800"
            : level === "needs-support"
              ? "bg-rose-100 text-rose-700"
              : "bg-[var(--surface-muted)] text-[var(--ink-muted)]";
    return (
      <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${cls}`}>
        {masteryText(level)}
      </span>
    );
  };

  const heatmapPillClass = (score: number, maxScore: number) => {
    const pct = maxScore > 0 ? (score / maxScore) * 100 : 0;
    if (pct >= 90) return "border-emerald-200 bg-emerald-50 text-emerald-700";
    if (pct >= 80) return "border-sky-200 bg-sky-50 text-sky-700";
    if (pct >= 60) return "border-amber-200 bg-amber-50 text-amber-800";
    return "border-rose-200 bg-rose-50 text-rose-700";
  };

  const isEn = locale === "en";

  const outlierCount = useMemo(
    () => (gradebook?.students ?? []).filter((s) => s.isOutlier).length,
    [gradebook],
  );

  const histogramOption = useMemo<EChartsCoreOption>(() => {
    const students = gradebook?.students ?? [];
    const buckets = [0, 0, 0, 0, 0];
    for (const s of students) {
      if (s.averageScore === null) continue;
      if (s.averageScore < 60) buckets[0]++;
      else if (s.averageScore < 70) buckets[1]++;
      else if (s.averageScore < 80) buckets[2]++;
      else if (s.averageScore < 90) buckets[3]++;
      else buckets[4]++;
    }
    return {
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
      },
      grid: { left: 36, right: 16, top: 24, bottom: 28 },
      xAxis: {
        type: "category",
        data: ["<60", "60-69", "70-79", "80-89", "90-100"],
        axisLabel: { color: "#64748b", fontSize: 11 },
      },
      yAxis: {
        type: "value",
        minInterval: 1,
        axisLabel: { color: "#64748b", fontSize: 11 },
        splitLine: { lineStyle: { type: "dashed", color: "#e2e8f0" } },
      },
      series: [
        {
          name: isEn ? "Students" : "人数",
          type: "bar",
          barMaxWidth: 38,
          data: buckets.map((val, idx) => ({
            value: val,
            itemStyle: {
              borderRadius: [6, 6, 0, 0],
              color: ["#f43f5e", "#f59e0b", "#fbbf24", "#0ea5e9", "#10b981"][idx],
            },
          })),
        },
      ],
    };
  }, [gradebook, isEn]);

  const scatterOption = useMemo<EChartsCoreOption>(() => {
    const students = (gradebook?.students ?? []).filter((s) => s.averageScore !== null);
    const normalPts = students
      .filter((s) => !s.isOutlier)
      .map((s) => ({
        value: [s.completionRate, s.averageScore ?? 0],
        name: pick(s.displayName, s.displayNameEn),
        zScore: s.zScore ?? 0,
      }));
    const outlierPts = students
      .filter((s) => s.isOutlier)
      .map((s) => ({
        value: [s.completionRate, s.averageScore ?? 0],
        name: pick(s.displayName, s.displayNameEn),
        zScore: s.zScore ?? 0,
      }));
    return {
      tooltip: {
        trigger: "item",
        formatter: (params: unknown) => {
          const p = params as {
            data?: { name?: string; value?: [number, number]; zScore?: number };
          };
          const d = p.data;
          if (!d?.value) return "";
          return isEn
            ? `<strong>${d.name}</strong><br/>Completion: ${d.value[0]}%<br/>Avg Score: ${d.value[1]}%<br/>Z-Score: ${d.zScore}`
            : `<strong>${d.name}</strong><br/>完成率：${d.value[0]}%<br/>均分：${d.value[1]}%<br/>偏离指数：${d.zScore}`;
        },
      },
      legend: {
        top: 0,
        right: 8,
        textStyle: { fontSize: 11, color: "#64748b" },
      },
      grid: { left: 42, right: 18, top: 30, bottom: 30 },
      xAxis: {
        type: "value",
        name: isEn ? "Completion %" : "完成率%",
        nameLocation: "middle",
        nameGap: 18,
        min: 0,
        max: 100,
        axisLabel: { color: "#64748b", fontSize: 10 },
        splitLine: { lineStyle: { type: "dashed", color: "#e2e8f0" } },
      },
      yAxis: {
        type: "value",
        name: isEn ? "Avg %" : "均分%",
        min: 0,
        max: 100,
        axisLabel: { color: "#64748b", fontSize: 10 },
        splitLine: { lineStyle: { type: "dashed", color: "#e2e8f0" } },
      },
      series: [
        {
          name: isEn ? "Normal" : "正常区间",
          type: "scatter",
          symbolSize: 11,
          itemStyle: { color: "#0f4c81" },
          data: normalPts,
        },
        {
          name: isEn ? "Outlier (|Z|>=1.5)" : "异常预警",
          type: "scatter",
          symbolSize: 13,
          itemStyle: { color: "#e11d48" },
          data: outlierPts,
        },
      ],
    };
  }, [gradebook, isEn, pick]);

  const gradedSampleCount = useMemo(
    () => (gradebook?.students ?? []).filter((s) => s.averageScore !== null).length,
    [gradebook],
  );
  const canShowCharts = shouldShowGradebookCharts(gradedSampleCount);

  return (
    <div className="space-y-3">
      {/* Unified Filter Toolbar & Single-Row Horizontal Summary Strip */}
      <section className="overflow-hidden rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label={t.teacher.selectClassLabel}
              value={selectedClassId}
              onChange={(e) => setSelectedClassId(e.target.value)}
              className="h-8 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 text-xs font-medium text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
            >
              {classes.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  {pick(cls.className, cls.classNameEn)}
                </option>
              ))}
            </select>
            <div className="relative min-w-[150px] max-w-[200px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t.teacher.gbSearchPlaceholder}
                className="h-8 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] pl-7 pr-2.5 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />
            </div>
            <select
              aria-label={t.teacher.gbFilterMasteryAll}
              value={masteryFilter}
              onChange={(e) => setMasteryFilter(e.target.value)}
              className="h-8 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 text-xs font-medium text-[var(--ink-secondary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
            >
              <option value="all">{t.teacher.gbFilterMasteryAll}</option>
              <option value="excellent">{t.teacher.gbMasteryExcellent}</option>
              <option value="proficient">{t.teacher.gbMasteryProficient}</option>
              <option value="developing">{t.teacher.gbMasteryDeveloping}</option>
              <option value="needs-support">{t.teacher.gbMasteryNeedsSupport}</option>
            </select>
            <select
              aria-label={t.teacher.gbSortName}
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortKey)}
              className="h-8 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 text-xs font-medium text-[var(--ink-secondary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
            >
              <option value="name">{t.teacher.gbSortName}</option>
              <option value="avgDesc">{t.teacher.gbSortAvgDesc}</option>
              <option value="avgAsc">{t.teacher.gbSortAvgAsc}</option>
              <option value="completionDesc">{t.teacher.gbSortCompletionDesc}</option>
            </select>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!gradebook}
              onClick={handleOpenWeightsModal}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>{isEn ? "Weights" : "权重配置"}</span>
            </button>
            <button
              type="button"
              disabled={!gradebook || filteredStudents.length === 0}
              onClick={handleExportCsv}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--role-primary)] px-3 text-xs font-semibold text-white shadow-2xs transition hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{t.teacher.gbExportCsvBtn}</span>
            </button>
          </div>
        </div>

        {/* Single-Row Horizontal Summary Strip */}
        {gradebook && gradebook.students.length > 0 && (
          <div
            data-testid="gradebook-summary-strip"
            className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--surface-border)] bg-[var(--surface-muted)]/60 px-3.5 py-2"
          >
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              <div className="flex items-baseline gap-1.5">
                <span className="text-[var(--ink-muted)]">{t.teacher.gbClassAvg}</span>
                <span className="text-sm font-bold text-[var(--role-soft-ink)] tabular-nums">
                  {gradebook.classAveragePercent !== null ? `${gradebook.classAveragePercent}%` : "—"}
                </span>
              </div>
              <div className="hidden h-3.5 w-px bg-[var(--surface-border)] sm:block" />
              <div className="flex items-baseline gap-1.5">
                <span className="text-[var(--ink-muted)]">{t.teacher.gbCompletionRate}</span>
                <span className="text-sm font-bold text-[var(--tone-success-ink)] tabular-nums">
                  {gradebook.overallCompletionRate}%
                </span>
              </div>
              <div className="hidden h-3.5 w-px bg-[var(--surface-border)] sm:block" />
              <div className="flex items-baseline gap-1.5">
                <span className="text-[var(--ink-muted)]">{t.teacher.gbStudentsCount}</span>
                <span className="text-sm font-bold text-[var(--ink-primary)] tabular-nums">
                  {gradebook.totalStudents}
                </span>
              </div>
              <div className="hidden h-3.5 w-px bg-[var(--surface-border)] sm:block" />
              <div className="flex items-baseline gap-1.5">
                <span className="text-[var(--ink-muted)]">{t.teacher.gbAssignmentsCount}</span>
                <span className="text-sm font-bold text-[var(--ink-primary)] tabular-nums">
                  {gradebook.totalAssignments}
                </span>
              </div>
              {gradebook.statistics && canShowCharts && (
                <>
                  <div className="hidden h-3.5 w-px bg-[var(--surface-border)] md:block" />
                  <div className="hidden items-baseline gap-1.5 md:flex">
                    <span className="text-[var(--ink-muted)]">{isEn ? "Median" : "中位数"}</span>
                    <span className="text-sm font-bold text-[var(--ink-primary)] tabular-nums">
                      {gradebook.statistics.median}%
                    </span>
                  </div>
                </>
              )}
              {outlierCount > 0 && canShowCharts && (
                <span className="rounded-md border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--tone-danger-ink)] tabular-nums">
                  {isEn ? `Outliers: ${outlierCount}` : `异常预警 ${outlierCount} 人`}
                </span>
              )}
            </div>

            {canShowCharts ? (
              <button
                type="button"
                data-testid="gradebook-toggle-charts-btn"
                aria-expanded={chartsExpanded}
                onClick={() => setChartsExpanded((prev) => !prev)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] transition hover:border-[var(--role-border)] hover:text-[var(--role-soft-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                <BarChart3 className="h-3.5 w-3.5 text-[var(--role-primary)]" />
                <span>
                  {chartsExpanded
                    ? isEn
                      ? "Hide Analytics Charts"
                      : "收起统计图表"
                    : isEn
                      ? "Show Analytics Charts"
                      : "展开统计图表"}
                </span>
                {chartsExpanded ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>
            ) : (
              <span
                data-testid="gradebook-small-sample-hint"
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-muted)]"
              >
                <BarChart3 className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                <span>
                  {isEn
                    ? "Analytics hidden (fewer than 3 graded students)"
                    : "样本量不足 3 人，暂不展示分布图表与极值区间"}
                </span>
              </span>
            )}
          </div>
        )}
      </section>

      {loadError && (
        <InlineErrorAlert
          message={loadError}
          retryLabel={t.common.retry}
          onRetry={() => void loadGradebook(selectedClassId)}
        />
      )}

      {loading ? (
        <TableSkeleton rows={5} cols={4} />
      ) : !gradebook || gradebook.students.length === 0 ? (
        !loadError ? (
          <EmptyState illustration="assignments" title={t.teacher.gbEmpty} />
        ) : null
      ) : (
        <ContentFadeIn className="space-y-4">
          {/* On-Demand Collapsible Analytics Drawer (Hidden by default & guarded when gradedSampleCount < 3) */}
          {canShowCharts && chartsExpanded && gradebook.statistics && (() => {
            const showDispersion = shouldShowDispersionStats(
              gradedSampleCount,
              gradebook.statistics.stdDev,
              gradebook.statistics.iqr,
            );
            return (
              <div data-testid="gradebook-analytics-drawer" className="space-y-3">
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/50 px-3.5 py-2 text-xs text-[var(--ink-secondary)]">
                  <span className="font-semibold text-[var(--role-soft-ink)]">
                    {isEn ? "Class Distribution Stats" : "班级成绩分布概览"}:
                  </span>
                  <span className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 font-medium tabular-nums">
                    {isEn ? "Median" : "中位数"}: <strong>{gradebook.statistics.median}%</strong>
                  </span>
                  <span className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 font-medium tabular-nums">
                    {isEn ? "Range" : "分数区间"}:{" "}
                    <strong>
                      {gradebook.statistics.min}%–{gradebook.statistics.max}%
                    </strong>
                  </span>
                  {showDispersion && (
                    <>
                      <span className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 font-medium tabular-nums">
                        {isEn ? "Std Dev" : "标准差"}:{" "}
                        <strong>{gradebook.statistics.stdDev}</strong>
                      </span>
                      <span className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 font-medium tabular-nums">
                        {isEn ? "Q1–Q3" : "四分位区间"}:{" "}
                        <strong>
                          {gradebook.statistics.q1}%–{gradebook.statistics.q3}%
                        </strong>
                      </span>
                    </>
                  )}
                  <div className="flex flex-wrap gap-1 text-[10px] font-semibold tabular-nums">
                    <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-700">
                      ≥90: {distribution.excellent}
                    </span>
                    <span className="rounded bg-sky-50 px-1.5 py-0.5 text-sky-700">
                      80+: {distribution.proficient}
                    </span>
                    <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-800">
                      60+: {distribution.developing}
                    </span>
                    <span className="rounded bg-rose-50 px-1.5 py-0.5 text-rose-700">
                      &lt;60: {distribution.needsSupport}
                    </span>
                  </div>
                  {showDispersion && gradebook.scoreClusters && gradebook.scoreClusters.length > 0 && (
                    <span className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 font-medium text-[var(--ink-secondary)] tabular-nums">
                      {isEn ? "Score Tiers" : "自然分层"}:{" "}
                      {gradebook.scoreClusters
                        .map((c) => `${Math.min(...c)}–${Math.max(...c)}% (${c.length})`)
                        .join(" · ")}
                    </span>
                  )}
                </div>

                <div className="grid gap-3 lg:grid-cols-2">
                  <section className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3.5 shadow-2xs">
                    <h3 className="mb-2 text-xs font-semibold text-[var(--ink-primary)]">
                      {isEn ? "Score Distribution Histogram" : "班级成绩分段分布直方图"}
                    </h3>
                    <EChartsBox
                      option={histogramOption}
                      height={200}
                      ariaLabel={isEn ? "Score distribution histogram" : "成绩分布直方图"}
                    />
                  </section>
                  <section className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3.5 shadow-2xs">
                    <h3 className="mb-2 text-xs font-semibold text-[var(--ink-primary)]">
                      {isEn ? "Avg Score vs Completion (Outliers)" : "均分与完成率散点图（异常预警）"}
                    </h3>
                    <EChartsBox
                      option={scatterOption}
                      height={200}
                      ariaLabel={isEn ? "Score vs completion scatter plot" : "均分与完成率散点图"}
                    />
                  </section>
                </div>
              </div>
            );
          })()}

          {gradebook.assignments.length === 0 ? (
            <EmptyState
              illustration="assignments"
              title={t.teacher.gbDraftOnlyHint}
              compact
            />
          ) : (
            /* Heatmap Score Matrix with Sticky Header & Sticky Student Column */
            <section className="overflow-hidden rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] shadow-2xs">
              <div className="max-h-[540px] overflow-auto">
                <table className="w-full min-w-[680px] border-collapse text-left text-xs">
                  <thead className="sticky top-0 z-20 border-b border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] shadow-2xs">
                    <tr>
                      <th className="sticky left-0 z-30 min-w-[110px] whitespace-nowrap bg-[var(--surface-muted)] px-4 py-3 font-semibold shadow-[1px_0_0_0_rgb(226,232,240)]">
                        {t.teacher.gbStudentCol}
                      </th>
                      {gradebook.assignments.map((asg) => {
                        const catMeta = ASSESSMENT_CATEGORIES.find(
                          (c) => c.key === (asg.assignmentType || "homework"),
                        );
                        return (
                          <th key={asg.id} className="px-3 py-3 font-semibold">
                            <button
                              type="button"
                              onClick={() => onOpenAssignmentGrading?.(asg.id)}
                              className="group max-w-[140px] truncate text-left hover:text-[var(--role-soft-ink)]"
                              title={pick(asg.titleZh, asg.titleEn)}
                            >
                              {pick(asg.titleZh, asg.titleEn)}
                            </button>
                            <div className="mt-0.5 flex items-center gap-1 text-[10px] font-normal text-[var(--ink-muted)] tabular-nums">
                              <span>
                                /{asg.maxScore} ·{" "}
                                {asg.averageScore !== null
                                  ? `${t.common.avgPrefix} ${asg.averageScore}`
                                  : "—"}
                              </span>
                            </div>
                            <div className="mt-1 flex items-center gap-1">
                              {catMeta && (
                                <span className="rounded bg-[var(--surface-hover)]/70 px-1 py-0.5 text-[9px] font-medium text-[var(--ink-secondary)]">
                                  {isEn ? catMeta.en : catMeta.zh}
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => setAnalyticsAssignmentId(asg.id)}
                                className="inline-flex items-center gap-0.5 rounded border border-[var(--role-border)] bg-[var(--role-soft)]/80 px-1.5 py-0.5 text-[9px] font-semibold text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]"
                                title={isEn ? "Per-question analytics" : "查看逐题作答分析"}
                              >
                                <BarChart3 className="h-2.5 w-2.5" />
                                <span>{isEn ? "Items" : "逐题分析"}</span>
                              </button>
                            </div>
                          </th>
                        );
                      })}
                      <th className="px-3 py-3 font-semibold">
                        <div>{isEn ? "Weighted" : "加权总评"}</div>
                        <div className="text-[10px] font-normal text-[var(--ink-muted)]">
                          {isEn ? "vs Equal" : "含等权均分"}
                        </div>
                      </th>
                      <th className="px-3 py-3 font-semibold">{t.teacher.gbCompletionCol}</th>
                      <th className="px-4 py-3 font-semibold">{t.teacher.gbMasteryCol}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--surface-border)]">
                    {filteredStudents.map((st) => (
                      <tr key={st.studentId} className="group hover:bg-[var(--surface-hover)]">
                        <td className="sticky left-0 z-10 bg-[var(--surface-card)] px-4 py-3 font-medium text-[var(--ink-primary)] shadow-[1px_0_0_0_rgb(241,245,249)] group-hover:bg-[var(--surface-hover)]">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setProfile360StudentId(st.studentId)}
                              className="inline-flex items-center gap-1 text-left font-semibold text-[var(--ink-primary)] hover:text-[var(--role-soft-ink)] hover:underline"
                              title={isEn ? "Open 360° student profile" : "查看学生 360° 档案"}
                            >
                              <User className="h-3 w-3 shrink-0 text-[var(--ink-muted)]" />
                              <span>{pick(st.displayName, st.displayNameEn)}</span>
                            </button>
                            {st.isOutlier && (
                              <button
                                type="button"
                                onClick={() => setProfile360StudentId(st.studentId)}
                                title={`Z-Score: ${st.zScore ?? ""} (${isEn ? "Click for 360° profile" : "点击查看 360° 档案"})`}
                                className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-700 tabular-nums hover:bg-rose-200"
                              >
                                Z={st.zScore}
                              </button>
                            )}
                          </div>
                        </td>
                        {gradebook.assignments.map((asg) => {
                          const cell = st.scores[asg.id];
                          const isNotAssigned =
                            (cell?.status as string | undefined) === "not_assigned";
                          const clickable = !isNotAssigned && Boolean(cell?.submissionId);
                          return (
                            <td key={asg.id} className="px-3 py-2.5 tabular-nums">
                              {isNotAssigned ? (
                                <span
                                  className="inline-block rounded bg-[var(--surface-muted)]/80 px-1.5 py-0.5 text-[10px] font-medium text-[var(--ink-muted)]"
                                  title={isEn ? "Not assigned" : "未布置"}
                                >
                                  {isEn ? "Not assigned" : "未布置"}
                                </span>
                              ) : cell?.score !== null && cell?.score !== undefined ? (
                                <button
                                  type="button"
                                  disabled={!clickable}
                                  onClick={() => {
                                    if (!cell.submissionId) return;
                                    setInlineError(null);
                                      setInlineCell({
                                        student: st,
                                        assignment: asg,
                                        submissionId: cell.submissionId,
                                        score: String(cell.score),
                                        feedback: cell.feedback ?? "",
                                        initialFeedback: cell.feedback ?? "",
                                        hasRubricScores: Boolean(cell.hasRubricScores),
                                      });
                                    }}
                                    className={`inline-flex min-w-[42px] items-center justify-center rounded-lg border px-2 py-0.5 text-xs font-bold transition ${heatmapPillClass(cell.score, asg.maxScore)} ${
                                      clickable ? "cursor-pointer hover:ring-2 hover:ring-[var(--role-border)]" : ""
                                    }`}
                                  >
                                    {cell.score}
                                  </button>
                                ) : cell?.status === "late" ? (
                                  <button
                                    type="button"
                                    disabled={!clickable}
                                    onClick={() => {
                                      if (!cell.submissionId) return;
                                      setInlineError(null);
                                      setInlineCell({
                                        student: st,
                                        assignment: asg,
                                        submissionId: cell.submissionId,
                                        score: "",
                                        feedback: cell.feedback ?? "",
                                        initialFeedback: cell.feedback ?? "",
                                        hasRubricScores: Boolean(cell.hasRubricScores),
                                      });
                                    }}
                                    className="rounded-md border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 hover:bg-rose-100"
                                  >
                                    {t.common.submissionLate}
                                  </button>
                                ) : cell?.status === "submitted" ? (
                                  <button
                                    type="button"
                                    disabled={!clickable}
                                    onClick={() => {
                                      if (!cell.submissionId) return;
                                      setInlineError(null);
                                      setInlineCell({
                                        student: st,
                                        assignment: asg,
                                        submissionId: cell.submissionId,
                                        score: "",
                                        feedback: cell.feedback ?? "",
                                        initialFeedback: cell.feedback ?? "",
                                        hasRubricScores: Boolean(cell.hasRubricScores),
                                      });
                                  }}
                                  className="rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 hover:bg-amber-100"
                                >
                                  {t.common.submissionSubmitted}
                                </button>
                              ) : (
                                <span className="text-[var(--ink-muted)]">—</span>
                              )}
                            </td>
                          );
                        })}
                        <td className="px-3 py-3 tabular-nums">
                          <div className="font-bold text-[var(--role-soft-ink)]">
                            {st.weightedAverageScore !== null &&
                            st.weightedAverageScore !== undefined
                              ? `${st.weightedAverageScore}%`
                              : st.averageScore !== null
                                ? `${st.averageScore}%`
                                : "—"}
                          </div>
                          {st.equalAverageScore !== null &&
                            st.equalAverageScore !== undefined &&
                            st.equalAverageScore !== st.weightedAverageScore && (
                              <div className="text-[10px] text-[var(--ink-muted)]">
                                {isEn ? "Eq:" : "等权"} {st.equalAverageScore}%
                              </div>
                            )}
                          {st.categoryAverages &&
                            Object.keys(st.categoryAverages).length > 0 && (
                              <div className="mt-0.5 flex flex-wrap gap-0.5">
                                {ASSESSMENT_CATEGORIES.map((cat) => {
                                  const val = st.categoryAverages?.[cat.key];
                                  if (val === null || val === undefined) return null;
                                  return (
                                    <span
                                      key={cat.key}
                                      className="rounded bg-[var(--surface-muted)] px-1 py-0.2 text-[9px] text-[var(--ink-muted)]"
                                      title={`${isEn ? cat.en : cat.zh}: ${val}%`}
                                    >
                                      {(isEn ? cat.en[0] : cat.zh[0])}:{val}
                                    </span>
                                  );
                                })}
                              </div>
                            )}
                        </td>
                        <td className="px-3 py-3 text-[var(--ink-secondary)] tabular-nums">
                          {st.completionRate}%
                        </td>
                        <td className="px-4 py-3">{masteryBadge(st.masteryLevel)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Weak-Point & Mastery Insights */}
          <section className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs">
            <div className="mb-3 flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-500" />
              <h3 className="text-base font-semibold text-[var(--ink-primary)]">
                {t.teacher.gbWeakPointsTitle}
              </h3>
            </div>
            {gradebook.weakPoints.length === 0 ? (
              <p className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                <CheckCircle2 className="h-4 w-4" />
                {t.teacher.gbNoWeakPoints}
              </p>
            ) : (
              <div className="grid gap-3 md:grid-cols-2">
                {gradebook.weakPoints.map((wp) => (
                  <div
                    key={wp.assignmentId}
                    className="rounded-xl border border-amber-200 bg-amber-50/50 p-3.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-semibold text-[var(--ink-primary)]">{pick(wp.titleZh, wp.titleEn)}</p>
                      <span className="rounded-full bg-amber-200/70 px-2 py-0.5 font-semibold text-amber-900 tabular-nums">
                        {wp.averagePercent}%
                      </span>
                    </div>
                    <p className="mt-1 text-[var(--ink-secondary)]">
                      {wp.belowThresholdCount} {t.teacher.gbBelowThresholdLabel}
                    </p>
                    {wp.knowledgeGaps.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {wp.knowledgeGaps.map((gap, idx) => (
                          <span
                            key={idx}
                            className="rounded-md bg-[var(--surface-card)] px-2 py-0.5 text-[11px] text-rose-700 shadow-2xs"
                          >
                            {gap}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      {onOpenAssignmentGrading && (
                        <button
                          type="button"
                          onClick={() => onOpenAssignmentGrading(wp.assignmentId)}
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-[var(--surface-card)] px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-50"
                        >
                          <span>{t.teacher.gbGoToGradingBtn}</span>
                          <ArrowUpRight className="h-3 w-3" />
                        </button>
                      )}
                      {onCreateRemediationLesson && (
                        <button
                          type="button"
                          onClick={() =>
                            onCreateRemediationLesson({
                              topic:
                                wp.knowledgeGaps[0]
                                  ? `${pick(wp.titleZh, wp.titleEn)} · ${wp.knowledgeGaps[0]} 专项补救`
                                  : `${pick(wp.titleZh, wp.titleEn)} 补救讲评`,
                              classId: selectedClassId,
                              textbookId: wp.textbookId ?? null,
                              chapterId: wp.chapterId ?? null,
                              sourceAssignmentId: wp.assignmentId,
                              sourceLabel: pick(wp.titleZh, wp.titleEn),
                              knowledgePoints: wp.knowledgeGaps,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[var(--role-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                        >
                          <BookOpen className="h-3 w-3" />
                          <span>{t.teacher.gbCreateRemediationBtn}</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 全班高频错题聚合分析与一键讲评卷/补救教案面板 */}
          {selectedClassId && (
            <ClassMistakesAnalyticsPanel
              classId={selectedClassId}
              locale={locale}
              onCreateRemediationLesson={
                onCreateRemediationLesson
                  ? (ctx) => onCreateRemediationLesson(ctx)
                  : undefined
              }
              onCreateRemediationAssignment={onCreateRemediationAssignment}
            />
          )}
        </ContentFadeIn>
      )}

      {/* Inline Quick Grading Popover Modal */}
      <Dialog
        open={Boolean(inlineCell)}
        onClose={() => setInlineCell(null)}
        labelledBy={inlineGradeTitleId}
        maxWidthClassName="max-w-md"
      >
        {inlineCell && (
          <div className="p-5">
            <div className="flex items-start justify-between gap-2 border-b border-[var(--surface-border)] pb-3">
              <div>
                <h3 id={inlineGradeTitleId} className="text-sm font-bold text-[var(--ink-primary)]">
                  {t.teacher.gbInlineGradeTitle}
                </h3>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                  {pick(inlineCell.student.displayName, inlineCell.student.displayNameEn)} ·{" "}
                  {pick(inlineCell.assignment.titleZh, inlineCell.assignment.titleEn)}
                </p>
              </div>
              <button
                type="button"
                aria-label={t.common.closeDialog}
                onClick={() => setInlineCell(null)}
                className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-secondary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveInlineGrade} className="mt-3.5 space-y-3">
              {inlineCell.hasRubricScores && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    <div className="space-y-1.5">
                      <p className="leading-relaxed">{t.teacher.gbRubricMismatchWarning}</p>
                      {onOpenAssignmentGrading && (
                        <button
                          type="button"
                          onClick={() => {
                            const asgId = inlineCell.assignment.id;
                            const stuId = inlineCell.student.studentId;
                            setInlineCell(null);
                            onOpenAssignmentGrading(asgId, stuId);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-[var(--surface-card)] px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
                        >
                          <span>{t.teacher.gbOpenSplitGradingBtn}</span>
                          <ArrowUpRight className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                  {t.teacher.subScoreLabel} (0 - {inlineCell.assignment.maxScore})
                </label>
                <input
                  type="number"
                  min={0}
                  max={inlineCell.assignment.maxScore}
                  step="0.5"
                  required
                  value={inlineCell.score}
                  onChange={(e) => setInlineCell({ ...inlineCell, score: e.target.value })}
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm font-semibold tabular-nums focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                  {t.teacher.subFeedbackLabel}
                </label>
                <textarea
                  rows={3}
                  value={inlineCell.feedback}
                  onChange={(e) => setInlineCell({ ...inlineCell, feedback: e.target.value })}
                  placeholder={t.teacher.subFeedbackPlaceholder}
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-xs focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                />
              </div>
              {inlineError && <p className="text-xs font-medium text-rose-600">{inlineError}</p>}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                {onOpenAssignmentGrading ? (
                  <button
                    type="button"
                    onClick={() => {
                      const asgId = inlineCell.assignment.id;
                      const stuId = inlineCell.student.studentId;
                      setInlineCell(null);
                      onOpenAssignmentGrading(asgId, stuId);
                    }}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--role-soft-ink)] hover:text-[var(--role-soft-ink)]"
                  >
                    <span>{t.teacher.gbGoToGradingBtn}</span>
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setInlineCell(null)}
                    className="rounded-xl border border-[var(--surface-border)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                  >
                    {t.confirm.cancel}
                  </button>
                  <button
                    type="submit"
                    disabled={savingInline || !inlineCell.score.trim()}
                    className="rounded-xl bg-[var(--role-primary)] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                  >
                    {savingInline ? t.common.saving : t.teacher.subConfirmGradeBtn}
                  </button>
                </div>
              </div>
            </form>
          </div>
        )}
      </Dialog>

      {/* Weighted Gradebook Configuration Modal */}
      <Dialog
        open={weightsModalOpen}
        onClose={() => setWeightsModalOpen(false)}
        labelledBy={weightsModalTitleId}
        maxWidthClassName="max-w-md"
      >
        <div className="p-5">
          <div className="flex items-start justify-between gap-2 border-b border-[var(--surface-border)] pb-3">
            <div>
              <h3 id={weightsModalTitleId} className="text-sm font-bold text-[var(--ink-primary)]">
                {isEn ? "Gradebook Category Weights" : "班级成绩册权重配置"}
              </h3>
              <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                {isEn
                  ? "Configure weights across 5 assessment categories (must total 100%)."
                  : "配置 5 类考核权重，总计须为 100%，保存后自动重新计算加权总评。"}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setWeightsModalOpen(false)}
              className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-secondary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <form onSubmit={handleSaveWeights} className="mt-4 space-y-3">
            <div className="space-y-2">
              {ASSESSMENT_CATEGORIES.map((cat) => (
                <div key={cat.key} className="flex items-center justify-between gap-3">
                  <label className="text-xs font-medium text-[var(--ink-secondary)]">
                    {isEn ? cat.en : cat.zh}
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step={1}
                      value={weightDraft[cat.key]}
                      onChange={(e) =>
                        setWeightDraft((prev) => ({
                          ...prev,
                          [cat.key]: Number(e.target.value) || 0,
                        }))
                      }
                      className="w-20 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-right text-xs font-semibold tabular-nums focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                    />
                    <span className="text-xs text-[var(--ink-muted)]">%</span>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between rounded-xl bg-[var(--surface-muted)] px-3 py-2 text-xs">
              <span className="font-medium text-[var(--ink-secondary)]">
                {isEn ? "Total Weight" : "权重总计"}
              </span>
              <span
                className={`font-bold tabular-nums ${
                  Math.round(totalWeightPercent * 100) === 10000
                    ? "text-emerald-700"
                    : "text-rose-600"
                }`}
              >
                {totalWeightPercent}%
              </span>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-[var(--ink-secondary)]">
                {isEn ? "Missing Category Policy" : "缺失类别计分策略"}
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setMissingPolicyDraft("normalize")}
                  className={`rounded-xl border px-3 py-2 text-left text-xs transition ${
                    missingPolicyDraft === "normalize"
                      ? "border-[var(--role-primary)] bg-[var(--role-soft)] font-semibold text-[var(--role-soft-ink)]"
                      : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                  }`}
                >
                  <div>{isEn ? "Normalize (Default)" : "按已有类别归一化"}</div>
                  <div className="mt-0.5 text-[10px] font-normal opacity-80">
                    {isEn ? "Ignore empty categories" : "暂无期中/期末时不拉低总评"}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setMissingPolicyDraft("zero")}
                  className={`rounded-xl border px-3 py-2 text-left text-xs transition ${
                    missingPolicyDraft === "zero"
                      ? "border-[var(--role-primary)] bg-[var(--role-soft)] font-semibold text-[var(--role-soft-ink)]"
                      : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                  }`}
                >
                  <div>{isEn ? "Count as Zero" : "缺失类别按 0 分计"}</div>
                  <div className="mt-0.5 text-[10px] font-normal opacity-80">
                    {isEn ? "Strict fixed denominator" : "严格按 100% 满分分母计算"}
                  </div>
                </button>
              </div>
            </div>

            {weightsError && <p className="text-xs font-medium text-rose-600">{weightsError}</p>}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setWeightsModalOpen(false)}
                className="rounded-xl border border-[var(--surface-border)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
              >
                {t.confirm.cancel}
              </button>
              <button
                type="submit"
                disabled={savingWeights || Math.round(totalWeightPercent * 100) !== 10000}
                className="rounded-xl bg-[var(--role-primary)] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
              >
                {savingWeights ? t.common.saving : isEn ? "Save Weights" : "保存权重"}
              </button>
            </div>
          </form>
        </div>
      </Dialog>

      {/* Per-Question Analytics Modal */}
      <QuestionAnalyticsModal
        open={Boolean(analyticsAssignmentId)}
        assignmentId={analyticsAssignmentId}
        classId={selectedClassId}
        locale={locale}
        onClose={() => setAnalyticsAssignmentId(null)}
        onCreateRemediationLesson={
          onCreateRemediationLesson
            ? (ctx) => onCreateRemediationLesson({ ...ctx, classId: ctx.classId || selectedClassId })
            : undefined
        }
      />

      {/* Lazy-Loaded Student 360° Profile Drawer */}
      <StudentProfile360Drawer
        open={Boolean(profile360StudentId)}
        classId={selectedClassId || null}
        studentId={profile360StudentId}
        locale={locale}
        onClose={() => setProfile360StudentId(null)}
        onGoToParentLinkCode={onGoToParentLinkCode}
        onCreateRemediationAssignment={onCreateRemediationAssignment}
      />
    </div>
  );
}
