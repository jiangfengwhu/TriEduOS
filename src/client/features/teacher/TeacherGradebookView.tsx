import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useI18nNamespace } from "@/i18n/context";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BookOpen,
  CalendarClock,
  ChevronDown,
  Download,
  FileCheck2,
  FilePenLine,
  Flame,
  LayoutGrid,
  Loader2,
  Mail,
  MoreVertical,
  RotateCcw,
  Search,
  Send,
  SlidersHorizontal,
  Table2,
  Upload,
  X,
} from "lucide-react";
import type {
  AssignmentCategory,
  BatchGradeAssignmentColumnResponse,
  GradebookAssignmentSummary,
  GradebookBatchColumnMode,
  GradebookResponse,
  GradebookStudentRow,
  GradebookWeightConfig,
  GradebookWeightMissingPolicy,
  GradebookWeakPoint,
  RemediationLessonContext,
  SchoolClassSummary,
  ScoreDistributionStats,
  UpsertGradebookCellPayload,
  UpsertGradebookCellResponse,
} from "@shared/types";
import {
  batchGradeAssignmentColumnApi,
  commitGradebookCsvImportApi,
  fetchClassGradebook,
  fetchClassGradebookWeightsApi,
  isOfflineQueuedError,
  previewGradebookCsvImportApi,
  releaseAssignmentGrades,
  updateClassGradebookWeightsApi,
  upsertGradebookCellApi,
} from "@/api";
import { exportClassGradebookCsv } from "@/lib/wechat-share";
import { useLazyOverlayMount, useRetainedOverlayData } from "@/hooks/use-lazy-overlay-mount";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
  IndexCard,
  IndexCardContent,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tally } from "@/components/ui/tally";
import { Textarea } from "@/components/ui/textarea";
import { isAbortError, runWithConcurrency } from "@/lib/concurrency";
import { normalizeRemediationContext } from "@/lib/remediation-context";
import { getScrollBehavior } from "@/lib/scroll-behavior";
import {
  useRoleSandboxWriteGuard,
  WorkbenchErrorState,
  WorkbenchSectionSkeleton,
} from "@/features/shared/workbench-primitives";
import { getAsyncErrorMessage } from "@/lib/use-latest-async-request";
import type { TeacherTabId } from "./shared";
import {
  useTeacherViewAssistantContext,
  type TeacherViewAssistantContextInput,
} from "./useTeacherViewAssistantContext";

import type { PendingAgentPrefill, PendingEntityFocus } from "@/lib/agent-store";
import { useAgentWorkspaceRefresh } from "@/lib/use-agent-workspace-refresh";

const LazyGradebookDistributionChart = lazy(() => import("./GradebookDistributionChart"));
const LazyTermReportCardDrawer = lazy(() =>
  import("./TermReportCardDrawer").then((mod) => ({ default: mod.TermReportCardDrawer })),
);
const LazyGradebookBatchMessageDialog = lazy(() =>
  import("./GradebookBatchMessageDialog").then((mod) => ({
    default: mod.GradebookBatchMessageDialog,
  })),
);
const LazyAssignmentExtensionsDialog = lazy(() =>
  import("./AssignmentExtensionsDialog").then((mod) => ({
    default: mod.AssignmentExtensionsDialog,
  })),
);
import type { GradebookMessageCondition } from "./gradebook-batch-messaging";

export interface TeacherGradebookViewProps {
  classes: SchoolClassSummary[];
  selectedClassId: string;
  onSelectClassId: (classId: string) => void;
  currentUserId?: string;
  onNavigateTab?: (tab: TeacherTabId) => void;
  onOpenGradingCell?: (assignmentId: string, studentId: string, classId?: string) => void;
  onStartRemediationLesson?: (ctx: RemediationLessonContext) => void;
  initialAction?: "open-weights" | null;
  onClearInitialAction?: () => void;
  onRefreshWorkspace?: () => void;
  pendingAgentPrefill?: PendingAgentPrefill | null;
  onClearPendingPrefill?: (nonce?: number) => void;
  pendingEntityFocus?: PendingEntityFocus | null;
  onClearEntityFocus?: (nonce?: number) => void;
}

const GRADEBOOK_CATEGORY_META: Array<{ key: AssignmentCategory; label: string }> = [
  { key: "homework", label: "平时作业" },
  { key: "quiz", label: "随堂测验" },
  { key: "midterm", label: "期中考试" },
  { key: "final", label: "期末考试" },
  { key: "participation", label: "课堂参与" },
];

const DEFAULT_GRADEBOOK_WEIGHTS: Record<AssignmentCategory, number> = {
  homework: 30,
  quiz: 20,
  midterm: 20,
  final: 25,
  participation: 5,
};

export function getGradebookHeatmapCellClass(
  score: number | null | undefined,
  maxScore: number,
  enabled: boolean,
): string {
  if (!enabled || typeof score !== "number" || maxScore <= 0) return "";
  const pct = (score / maxScore) * 100;
  if (pct >= 85) return "bg-green/15";
  if (pct >= 70) return "bg-ink-you/10";
  if (pct >= 60) return "bg-marker/20";
  return "bg-red/15";
}

export function resolveStudentDisplayScore(
  student: GradebookStudentRow,
  assignments: GradebookResponse["assignments"],
  useWeighted: boolean,
): { value: number | null; isWeighted: boolean } {
  if (useWeighted && typeof student.weightedAverageScore === "number") {
    return { value: student.weightedAverageScore, isWeighted: true };
  }
  if (typeof student.averageScore === "number") {
    return { value: student.averageScore, isWeighted: false };
  }
  let sum = 0;
  let count = 0;
  for (const asg of assignments) {
    const score = student.scores[asg.id]?.score;
    if (typeof score === "number") {
      sum += score;
      count += 1;
    }
  }
  return { value: count > 0 ? sum / count : null, isWeighted: false };
}

export type GradebookCellSnapshot = GradebookStudentRow["scores"][string];

export function formatGradebookCellCsvValue(cell: GradebookCellSnapshot | undefined): string {
  if (!cell || cell.status === "not_assigned") return "";
  if (cell.status === "excused") return "EX";
  const lateSuffix =
    cell.latePenaltyApplied && cell.latePenaltyApplied > 0
      ? ` (迟交 -${cell.latePenaltyApplied})`
      : cell.isLate
        ? " (迟交)"
        : "";
  if (cell.status === "returned") {
    const revSuffix = cell.revisionCount && cell.revisionCount > 0 ? ` 第${cell.revisionCount}次` : "";
    return cell.score !== null && cell.score !== undefined
      ? `${cell.score} (待订正${revSuffix})${lateSuffix}`
      : `待订正${revSuffix}${lateSuffix}`;
  }
  if (cell.score !== null && cell.score !== undefined) {
    return `${cell.score}${lateSuffix}`;
  }
  return lateSuffix ? lateSuffix.trim() : "";
}

export interface LoadGradebookOptions {
  silent?: boolean;
}

export function makeGradebookCellKey(studentId: string, assignmentId: string): string {
  return `${studentId}:${assignmentId}`;
}

export type GradebookNavDirection = "up" | "down" | "left" | "right";

export type GradebookStatusFilter =
  | "all"
  | "missing"
  | "late"
  | "returned"
  | "draft"
  | "outlier";

export type GradebookSortDirection = "asc" | "desc";

export type GradebookSortKey =
  | { kind: "name" }
  | { kind: "total" }
  | { kind: "assignment"; assignmentId: string };

export interface GradebookSortState {
  key: GradebookSortKey;
  direction: GradebookSortDirection;
}

const GRADEBOOK_STATUS_FILTER_OPTIONS: Array<{ value: GradebookStatusFilter; label: string }> = [
  { value: "all", label: "全部" },
  { value: "missing", label: "含缺交" },
  { value: "late", label: "含迟交" },
  { value: "returned", label: "待订正" },
  { value: "draft", label: "含草稿" },
  { value: "outlier", label: "离群学生" },
];

const BATCH_GRADE_MODE_META: Record<
  GradebookBatchColumnMode,
  { title: string; description: string; confirmLabel: string }
> = {
  fill_default: {
    title: "未交批量赋默认分",
    description: "为本作业列中尚未评分的未交学生统一录入默认分数，默认不覆盖已评分或已免考记录。",
    confirmLabel: "确认批量赋分",
  },
  zero_missing_overdue: {
    title: "未交批量记 0 分",
    description: "将本作业列中未提交的学生统一记为 0 分，默认保护已提交、已评分及已免考记录。",
    confirmLabel: "确认记 0 分",
  },
  excuse_missing: {
    title: "未交批量免考 (EX)",
    description: "将本作业列中未提交的学生统一标记为免考 (EX)，免考记录不计入学生均分分母。",
    confirmLabel: "确认批量免考",
  },
};

export function isGradebookCellEditable(
  student: GradebookStudentRow | undefined,
  assignmentId: string,
): boolean {
  if (!student) return false;
  return student.scores[assignmentId]?.status !== "not_assigned";
}

export function isDirectEditTriggerKey(event: {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  if (/^[0-9.]$/.test(event.key)) return true;
  return event.key.toLowerCase() === "e";
}

export function findNextGradebookCell(
  visibleStudents: GradebookStudentRow[],
  assignments: GradebookResponse["assignments"],
  currentStudentId: string,
  currentAssignmentId: string,
  direction: GradebookNavDirection,
): { studentId: string; assignmentId: string; cellKey: string } | null {
  const rowIdx = visibleStudents.findIndex((s) => s.studentId === currentStudentId);
  const colIdx = assignments.findIndex((a) => a.id === currentAssignmentId);
  if (rowIdx < 0 || colIdx < 0) return null;

  const dr = direction === "down" ? 1 : direction === "up" ? -1 : 0;
  const dc = direction === "right" ? 1 : direction === "left" ? -1 : 0;

  let r = rowIdx + dr;
  let c = colIdx + dc;
  while (r >= 0 && r < visibleStudents.length && c >= 0 && c < assignments.length) {
    const targetStu = visibleStudents[r];
    const targetAsg = assignments[c];
    if (isGradebookCellEditable(targetStu, targetAsg.id)) {
      return {
        studentId: targetStu.studentId,
        assignmentId: targetAsg.id,
        cellKey: makeGradebookCellKey(targetStu.studentId, targetAsg.id),
      };
    }
    r += dr;
    c += dc;
  }

  return null;
}

export function matchesGradebookStudentFilter(
  student: GradebookStudentRow,
  assignments: GradebookResponse["assignments"],
  searchQuery: string,
  statusFilter: GradebookStatusFilter,
): boolean {
  const q = searchQuery.trim().toLowerCase();
  if (q) {
    const zhMatch = student.displayName.toLowerCase().includes(q);
    const enMatch = (student.displayNameEn ?? "").toLowerCase().includes(q);
    if (!zhMatch && !enMatch) return false;
  }

  if (statusFilter === "all") return true;
  if (statusFilter === "outlier") return Boolean(student.isOutlier);

  for (const asg of assignments) {
    const cell = student.scores[asg.id];
    if (statusFilter === "missing") {
      if (!cell || (cell.status === "pending" && (cell.score === null || cell.score === undefined))) {
        return true;
      }
    } else if (statusFilter === "late") {
      if (
        cell &&
        cell.status !== "not_assigned" &&
        cell.status !== "excused" &&
        (cell.isLate || cell.status === "late" || (cell.latePenaltyApplied ?? 0) > 0)
      ) {
        return true;
      }
    } else if (statusFilter === "returned") {
      if (cell?.status === "returned") return true;
    } else if (statusFilter === "draft") {
      if (cell?.isDraftGrade) return true;
    }
  }

  return false;
}

export function isSameGradebookSortKey(a: GradebookSortKey, b: GradebookSortKey): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "assignment" && b.kind === "assignment") {
    return a.assignmentId === b.assignmentId;
  }
  return true;
}

export function cycleGradebookSort(
  current: GradebookSortState | null,
  targetKey: GradebookSortKey,
): GradebookSortState | null {
  if (!current || !isSameGradebookSortKey(current.key, targetKey)) {
    return { key: targetKey, direction: "asc" };
  }
  if (current.direction === "asc") {
    return { key: targetKey, direction: "desc" };
  }
  return null;
}

export function filterAndSortGradebookStudents(
  students: GradebookStudentRow[],
  assignments: GradebookResponse["assignments"],
  options: {
    searchQuery: string;
    statusFilter: GradebookStatusFilter;
    sortState: GradebookSortState | null;
    useWeightedTotal: boolean;
  },
): GradebookStudentRow[] {
  const filtered = students.filter((stu) =>
    matchesGradebookStudentFilter(stu, assignments, options.searchQuery, options.statusFilter),
  );
  const { sortState, useWeightedTotal } = options;
  if (!sortState) return filtered;

  const dir = sortState.direction === "asc" ? 1 : -1;
  return [...filtered].sort((a, b) => {
    if (sortState.key.kind === "name") {
      return a.displayName.localeCompare(b.displayName, "zh-CN") * dir;
    }

    const scoreA =
      sortState.key.kind === "assignment"
        ? a.scores[sortState.key.assignmentId]?.score ?? null
        : resolveStudentDisplayScore(a, assignments, useWeightedTotal).value;
    const scoreB =
      sortState.key.kind === "assignment"
        ? b.scores[sortState.key.assignmentId]?.score ?? null
        : resolveStudentDisplayScore(b, assignments, useWeightedTotal).value;

    const hasA = typeof scoreA === "number" && Number.isFinite(scoreA);
    const hasB = typeof scoreB === "number" && Number.isFinite(scoreB);
    if (hasA && hasB) {
      if (scoreA !== scoreB) return (scoreA - scoreB) * dir;
      return a.displayName.localeCompare(b.displayName, "zh-CN");
    }
    if (hasA) return -1;
    if (hasB) return 1;
    return a.displayName.localeCompare(b.displayName, "zh-CN");
  });
}

export function formatBatchGradeResultMessage(
  mode: GradebookBatchColumnMode,
  res: BatchGradeAssignmentColumnResponse,
): string {
  const actionLabel = BATCH_GRADE_MODE_META[mode].title;
  const totalSkipped =
    (res.skippedGradedCount ?? 0) +
    (res.skippedExcusedCount ?? 0) +
    (res.skippedSubmittedCount ?? 0);
  if (totalSkipped === 0) {
    return `已完成「${actionLabel}」：共更新 ${res.updatedCount} 人`;
  }
  const details: string[] = [];
  if (res.skippedGradedCount > 0) details.push(`已评分 ${res.skippedGradedCount}`);
  if (res.skippedExcusedCount > 0) details.push(`已免考 ${res.skippedExcusedCount}`);
  if (res.skippedSubmittedCount > 0) details.push(`已提交 ${res.skippedSubmittedCount}`);
  return `已完成「${actionLabel}」：更新 ${res.updatedCount} 人，跳过 ${totalSkipped} 人（${details.join("、")}）`;
}

function scrollCellIntoHorizontalView(viewport: HTMLDivElement | null, cellKey: string) {
  if (!viewport) return;
  const escapedKey =
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(cellKey)
      : cellKey.replace(/"/g, '\\"');
  const cellEl = viewport.querySelector<HTMLElement>(`[data-cell-key="${escapedKey}"]`);
  if (!cellEl) return;

  const viewportRect = viewport.getBoundingClientRect();
  const cellRect = cellEl.getBoundingClientRect();
  const stickyHeader = viewport.querySelector<HTMLElement>("thead th:first-child");
  const stickyWidth = stickyHeader ? stickyHeader.getBoundingClientRect().width : 0;
  const visibleLeft = viewportRect.left + stickyWidth + 8;
  const visibleRight = viewportRect.right - 8;

  if (cellRect.left < visibleLeft) {
    const delta = cellRect.left - visibleLeft;
    if (typeof viewport.scrollBy === "function") {
      viewport.scrollBy({ left: delta, behavior: getScrollBehavior(viewport) });
    } else {
      viewport.scrollLeft += delta;
    }
  } else if (cellRect.right > visibleRight) {
    const delta = cellRect.right - visibleRight;
    if (typeof viewport.scrollBy === "function") {
      viewport.scrollBy({ left: delta, behavior: getScrollBehavior(viewport) });
    } else {
      viewport.scrollLeft += delta;
    }
  }
}

export const DEFAULT_GRADEBOOK_SILENT_REFRESH_DEBOUNCE_MS = 700;

export interface DebouncedGradebookRefreshSchedulerOptions {
  delayMs?: number;
  hasInFlightCommits: () => boolean;
  onRefresh: (classId: string) => Promise<void> | void;
}

export interface DebouncedGradebookRefreshScheduler {
  schedule: (classId: string) => void;
  cancel: (targetClassId?: string) => void;
  dispose: () => void;
}

/**
 * 尾触发防抖合批静默刷新调度器：
 * - 连续单格提交重置防抖窗口（默认 700 ms），将 N 次全表重拉合并为 1 次；
 * - 若防抖到期时仍有在途单格提交，自动顺延等待直至提交落库；
 * - 同班级静默刷新单飞去重，飞行期间若再次触发则结束后补跑 1 次；
 * - 切换班级、列级批处理或组件卸载时可立即取消残留定时器。
 */
export function createDebouncedGradebookRefreshScheduler(
  options: DebouncedGradebookRefreshSchedulerOptions,
): DebouncedGradebookRefreshScheduler {
  const delayMs = options.delayMs ?? DEFAULT_GRADEBOOK_SILENT_REFRESH_DEBOUNCE_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let scheduledClassId: string | null = null;
  let inFlightRefreshClassId: string | null = null;
  let pendingFollowUpClassId: string | null = null;
  let disposed = false;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const flush = async (classId: string) => {
    if (disposed || scheduledClassId !== classId) return;

    if (options.hasInFlightCommits()) {
      clearTimer();
      timer = setTimeout(() => {
        timer = null;
        void flush(classId);
      }, delayMs);
      return;
    }

    if (inFlightRefreshClassId === classId) {
      scheduledClassId = null;
      pendingFollowUpClassId = classId;
      return;
    }

    scheduledClassId = null;
    inFlightRefreshClassId = classId;
    try {
      await options.onRefresh(classId);
    } finally {
      if (inFlightRefreshClassId === classId) {
        inFlightRefreshClassId = null;
      }
      if (!disposed && pendingFollowUpClassId === classId) {
        const followUpClassId = pendingFollowUpClassId;
        pendingFollowUpClassId = null;
        if (scheduledClassId === null) {
          schedule(followUpClassId);
        }
      }
    }
  };

  const schedule = (classId: string) => {
    if (disposed || !classId) return;
    clearTimer();
    scheduledClassId = classId;
    timer = setTimeout(() => {
      timer = null;
      void flush(classId);
    }, delayMs);
  };

  const cancel = (targetClassId?: string) => {
    if (targetClassId === undefined || scheduledClassId === targetClassId) {
      clearTimer();
      scheduledClassId = null;
    }
    if (targetClassId === undefined || pendingFollowUpClassId === targetClassId) {
      pendingFollowUpClassId = null;
    }
  };

  const dispose = () => {
    disposed = true;
    cancel();
    inFlightRefreshClassId = null;
  };

  return { schedule, cancel, dispose };
}

function areNumberRecordsEqual(
  a?: Record<string, number>,
  b?: Record<string, number>,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

function areGradebookCellsEqual(
  a: GradebookCellSnapshot | undefined,
  b: GradebookCellSnapshot | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.submissionId === b.submissionId &&
    a.score === b.score &&
    a.status === b.status &&
    a.feedback === b.feedback &&
    a.gradeNote === b.gradeNote &&
    a.isOfflineEntry === b.isOfflineEntry &&
    a.hasRubricScores === b.hasRubricScores &&
    a.gradeReleaseStatus === b.gradeReleaseStatus &&
    a.isDraftGrade === b.isDraftGrade &&
    a.isLate === b.isLate &&
    a.latePenaltyApplied === b.latePenaltyApplied &&
    a.submittedAt === b.submittedAt &&
    a.returnedAt === b.returnedAt &&
    a.revisionCount === b.revisionCount &&
    a.isExtended === b.isExtended &&
    a.effectiveDueAt === b.effectiveDueAt &&
    a.extensionReason === b.extensionReason &&
    a.isOverdue === b.isOverdue
  );
}

function areGradebookAssignmentsEqual(
  a: GradebookAssignmentSummary,
  b: GradebookAssignmentSummary,
): boolean {
  if (a === b) return true;
  return (
    a.id === b.id &&
    a.titleZh === b.titleZh &&
    a.titleEn === b.titleEn &&
    a.assignmentType === b.assignmentType &&
    a.maxScore === b.maxScore &&
    a.dueAt === b.dueAt &&
    a.status === b.status &&
    a.gradeReleasePolicy === b.gradeReleasePolicy &&
    a.draftGradedCount === b.draftGradedCount &&
    a.textbookId === b.textbookId &&
    a.chapterId === b.chapterId &&
    a.averageScore === b.averageScore &&
    a.gradedCount === b.gradedCount &&
    a.submittedCount === b.submittedCount &&
    a.returnedCount === b.returnedCount &&
    a.excusedCount === b.excusedCount &&
    a.targetStudentCount === b.targetStudentCount &&
    a.completionRate === b.completionRate
  );
}

function areGradebookStudentsScalarEqual(
  a: GradebookStudentRow,
  b: GradebookStudentRow,
): boolean {
  return (
    a.studentId === b.studentId &&
    a.displayName === b.displayName &&
    a.displayNameEn === b.displayNameEn &&
    a.email === b.email &&
    a.averageScore === b.averageScore &&
    a.equalAverageScore === b.equalAverageScore &&
    a.weightedAverageScore === b.weightedAverageScore &&
    a.completionRate === b.completionRate &&
    a.gradedCount === b.gradedCount &&
    a.submittedCount === b.submittedCount &&
    a.returnedCount === b.returnedCount &&
    a.excusedCount === b.excusedCount &&
    a.totalAssignments === b.totalAssignments &&
    a.masteryLevel === b.masteryLevel &&
    a.zScore === b.zScore &&
    a.isOutlier === b.isOutlier &&
    areNumberRecordsEqual(a.categoryAverages, b.categoryAverages) &&
    areNumberRecordsEqual(a.effectiveWeights, b.effectiveWeights)
  );
}

/**
 * 静默合入服务端整班成绩册时进行结构共享，保留未变更学生行、scores 映射与单元格快照的对象引用，
 * 让 React.memo 边界（GradebookRow / GradebookCell）跳过未改动行的冗余重渲染。
 */
export function mergeGradebookWithStructuralSharing(
  prev: GradebookResponse | null,
  next: GradebookResponse,
): GradebookResponse {
  if (!prev || prev.classId !== next.classId) {
    return next;
  }

  const prevAssignmentMap = new Map<string, GradebookAssignmentSummary>();
  for (const asg of prev.assignments) {
    prevAssignmentMap.set(asg.id, asg);
  }
  let assignmentsChanged = prev.assignments.length !== next.assignments.length;
  const mergedAssignments = next.assignments.map((nextAsg, idx) => {
    const prevAsg = prevAssignmentMap.get(nextAsg.id);
    if (prevAsg && areGradebookAssignmentsEqual(prevAsg, nextAsg)) {
      if (prev.assignments[idx] !== prevAsg) assignmentsChanged = true;
      return prevAsg;
    }
    assignmentsChanged = true;
    return nextAsg;
  });

  const prevStudentMap = new Map<string, GradebookStudentRow>();
  for (const stu of prev.students) {
    prevStudentMap.set(stu.studentId, stu);
  }
  let studentsChanged = prev.students.length !== next.students.length;
  const mergedStudents = next.students.map((nextStu, idx) => {
    const prevStu = prevStudentMap.get(nextStu.studentId);
    if (!prevStu) {
      studentsChanged = true;
      return nextStu;
    }

    const prevScoreKeys = Object.keys(prevStu.scores);
    const nextScoreEntries = Object.entries(nextStu.scores);
    let scoresChanged = prevScoreKeys.length !== nextScoreEntries.length;
    const mergedScores: GradebookStudentRow["scores"] = {};

    for (const [asgId, nextCell] of nextScoreEntries) {
      const prevCell = prevStu.scores[asgId];
      if (prevCell && areGradebookCellsEqual(prevCell, nextCell)) {
        mergedScores[asgId] = prevCell;
      } else {
        scoresChanged = true;
        mergedScores[asgId] = nextCell;
      }
    }

    const finalScores = scoresChanged ? mergedScores : prevStu.scores;
    if (!scoresChanged && areGradebookStudentsScalarEqual(prevStu, nextStu)) {
      if (prev.students[idx] !== prevStu) studentsChanged = true;
      return prevStu;
    }

    studentsChanged = true;
    return {
      ...nextStu,
      scores: finalScores,
    };
  });

  return {
    ...next,
    assignments: assignmentsChanged ? mergedAssignments : prev.assignments,
    students: studentsChanged ? mergedStudents : prev.students,
  };
}

/**
 * 仅在非静默模式且当前无本地数据或已切换到新班级时显示全表骨架屏，
 * 确保单格录分、免评切换与批量操作后的静默刷新绝不卸载表格 DOM 与统计视图。
 */
export function shouldShowFullGradebookLoading(
  currentGradebook: GradebookResponse | null,
  targetClassId: string,
  options?: LoadGradebookOptions,
): boolean {
  if (options?.silent) return false;
  if (!currentGradebook) return true;
  return currentGradebook.classId !== targetClassId;
}

/**
 * 按 (studentId, assignmentId) 原位乐观更新单个单元格分值与状态，
 * 保留其他学生行对象引用并返回更新前的原值快照用于失败时精准回滚。
 */
export function applyOptimisticGradebookCellUpdate(
  gradebook: GradebookResponse,
  studentId: string,
  assignmentId: string,
  patch: Partial<GradebookCellSnapshot> & {
    status: GradebookCellSnapshot["status"];
    score: number | null;
  },
): {
  nextGradebook: GradebookResponse;
  previousCell: GradebookCellSnapshot | undefined;
  nextCell: GradebookCellSnapshot;
} {
  let previousCell: GradebookCellSnapshot | undefined;
  let nextCell: GradebookCellSnapshot = {
    status: patch.status,
    score: patch.score,
  };

  const students = gradebook.students.map((stu) => {
    if (stu.studentId !== studentId) return stu;
    const existing = stu.scores[assignmentId];
    previousCell = existing ? { ...existing } : undefined;
    nextCell = {
      ...(existing ?? {}),
      ...patch,
      status: patch.status,
      score: patch.score,
    };
    return {
      ...stu,
      scores: {
        ...stu.scores,
        [assignmentId]: nextCell,
      },
    };
  });

  return {
    nextGradebook: {
      ...gradebook,
      students,
    },
    previousCell,
    nextCell,
  };
}

/**
 * 请求失败时按原值精准回滚目标单元格，不影响并发修改的其他单元格。
 */
export function rollbackGradebookCell(
  gradebook: GradebookResponse,
  studentId: string,
  assignmentId: string,
  previousCell: GradebookCellSnapshot | undefined,
): GradebookResponse {
  const students = gradebook.students.map((stu) => {
    if (stu.studentId !== studentId) return stu;
    const nextScores = { ...stu.scores };
    if (previousCell === undefined) {
      delete nextScores[assignmentId];
    } else {
      nextScores[assignmentId] = { ...previousCell };
    }
    return {
      ...stu,
      scores: nextScores,
    };
  });

  return {
    ...gradebook,
    students,
  };
}

export function isGradebookCellUnchanged(
  existingCell: GradebookCellSnapshot | undefined,
  isExcused: boolean,
  numScore: number | null,
): boolean {
  if (!existingCell) return false;
  if (isExcused) {
    return existingCell.status === "excused" && existingCell.score === null;
  }
  return existingCell.status !== "excused" && existingCell.score === numScore;
}

export interface GradebookCellCommitDeps {
  classId: string;
  studentId: string;
  assignmentId: string;
  raw: string;
  inFlightCells: Set<string>;
  getGradebook: () => GradebookResponse | null;
  applyGradebookUpdate: (updater: (prev: GradebookResponse | null) => GradebookResponse | null) => void;
  onSavingStart: (cellKey: string) => void;
  onSavingEnd: (cellKey: string) => void;
  upsertCell: (
    classId: string,
    assignmentId: string,
    studentId: string,
    payload: UpsertGradebookCellPayload,
  ) => Promise<UpsertGradebookCellResponse | void>;
  onSilentRefresh: (classId: string) => Promise<void> | void;
  onSuccessMessage: (message: string) => void;
  onErrorMessage: (message: string) => void;
  onPendingOptimisticSet?: (
    cellKey: string,
    entry: { classId: string; studentId: string; assignmentId: string; cell: GradebookCellSnapshot } | null,
  ) => void;
}

/**
 * 单格录分提交编排：防重入守卫 -> 校验 -> 原位乐观更新 -> 接口提交 ->
 * 后台静默刷新汇总（成功）或精准回滚原值（失败）。
 */
export async function executeOptimisticGradebookCellCommit(
  deps: GradebookCellCommitDeps,
): Promise<"skipped" | "invalid" | "committed" | "rolled_back"> {
  const {
    classId,
    studentId,
    assignmentId,
    raw,
    inFlightCells,
    getGradebook,
    applyGradebookUpdate,
    onSavingStart,
    onSavingEnd,
    upsertCell,
    onSilentRefresh,
    onSuccessMessage,
    onErrorMessage,
    onPendingOptimisticSet,
  } = deps;

  const currentGradebook = getGradebook();
  if (!classId || !currentGradebook) return "skipped";

  const cellKey = makeGradebookCellKey(studentId, assignmentId);
  if (inFlightCells.has(cellKey)) {
    return "skipped";
  }

  const trimmed = raw.trim().toUpperCase();
  if (!trimmed) return "skipped";

  const isExcused = trimmed === "EX";
  const numScore = isExcused ? null : Number(trimmed);
  if (!isExcused && (Number.isNaN(numScore) || (numScore ?? 0) < 0)) {
    onErrorMessage("请输入有效分数，或输入 EX 标记免考");
    return "invalid";
  }

  const targetStudent = currentGradebook.students.find((s) => s.studentId === studentId);
  const existingCell = targetStudent?.scores[assignmentId];
  if (isGradebookCellUnchanged(existingCell, isExcused, numScore)) {
    return "skipped";
  }

  const optimisticPatch: { status: "excused" | "graded"; score: number | null } = {
    status: isExcused ? "excused" : "graded",
    score: numScore,
  };

  let previousCell: GradebookCellSnapshot | undefined = existingCell
    ? { ...existingCell }
    : undefined;
  let optimisticCell: GradebookCellSnapshot = {
    ...(existingCell ?? {}),
    ...optimisticPatch,
  };

  inFlightCells.add(cellKey);
  onSavingStart(cellKey);

  applyGradebookUpdate((prev) => {
    if (!prev || prev.classId !== classId) return prev;
    const res = applyOptimisticGradebookCellUpdate(prev, studentId, assignmentId, optimisticPatch);
    previousCell = res.previousCell;
    optimisticCell = res.nextCell;
    return res.nextGradebook;
  });
  onPendingOptimisticSet?.(cellKey, {
    classId,
    studentId,
    assignmentId,
    cell: optimisticCell,
  });

  try {
    const response = await upsertCell(classId, assignmentId, studentId, optimisticPatch);
    onPendingOptimisticSet?.(cellKey, null);
    if (response?.cell) {
      applyGradebookUpdate((prev) => {
        if (!prev || prev.classId !== classId) return prev;
        return applyOptimisticGradebookCellUpdate(prev, studentId, assignmentId, {
          submissionId: response.cell.submissionId,
          status: response.cell.status,
          score: response.cell.score,
          feedback: response.cell.feedback,
          gradeNote: response.cell.gradeNote,
          isOfflineEntry: response.cell.isOfflineEntry,
          gradeReleaseStatus: response.cell.gradeReleaseStatus,
          isDraftGrade: response.cell.isDraftGrade,
        }).nextGradebook;
      });
    }
    onSuccessMessage(isExcused ? "已标记免考 (EX)" : `已录入成绩：${numScore} 分`);
    if (getGradebook()?.classId === classId) {
      void onSilentRefresh(classId);
    }
    return "committed";
  } catch (err) {
    if (isOfflineQueuedError(err)) {
      onSuccessMessage(
        isExcused
          ? "当前离线，已将免考 (EX) 暂存至本地同步队列，联网后自动同步"
          : `当前离线，已将成绩 ${numScore} 分暂存至本地同步队列，联网后自动同步`,
      );
      return "committed";
    }
    onPendingOptimisticSet?.(cellKey, null);
    applyGradebookUpdate((prev) => {
      if (!prev || prev.classId !== classId) return prev;
      return rollbackGradebookCell(prev, studentId, assignmentId, previousCell);
    });
    onErrorMessage(
      err instanceof Error ? `保存成绩失败，已恢复原值：${err.message}` : "保存成绩失败，已恢复原值",
    );
    return "rolled_back";
  } finally {
    inFlightCells.delete(cellKey);
    onSavingEnd(cellKey);
  }
}

interface GradebookCellProps {
  studentId: string;
  studentName: string;
  assignmentId: string;
  assignmentTitleZh: string;
  cell: GradebookCellSnapshot | undefined;
  heatmapClassName?: string;
  isSaving: boolean;
  isFocused: boolean;
  isEditing: boolean;
  editSeedValue?: string | null;
  activeClassId?: string;
  onFocusCell: (cellKey: string) => void;
  onMoveFocus: (studentId: string, assignmentId: string, direction: GradebookNavDirection) => void;
  onStartEdit: (cellKey: string, seedValue?: string | null) => void;
  onCancelEdit: (cellKey: string) => void;
  onCommitEdit: (
    studentId: string,
    assignmentId: string,
    raw: string,
    nextDirection?: GradebookNavDirection,
  ) => Promise<void>;
  onOpenGradingCell?: (assignmentId: string, studentId: string, classId?: string) => void;
  onOpenExtensionCell?: (assignmentId: string, studentId: string) => void;
}

const GradebookCell = memo(function GradebookCell({
  studentId,
  studentName,
  assignmentId,
  assignmentTitleZh,
  cell,
  heatmapClassName,
  isSaving,
  isFocused,
  isEditing,
  editSeedValue,
  activeClassId,
  onFocusCell,
  onMoveFocus,
  onStartEdit,
  onCancelEdit,
  onCommitEdit,
  onOpenGradingCell,
  onOpenExtensionCell,
}: GradebookCellProps) {
  const cellKey = makeGradebookCellKey(studentId, assignmentId);
  const isNotAssigned = cell?.status === "not_assigned";
  const [draftValue, setDraftValue] = useState("");
  const skipBlurCommitRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const getInitialDraftValue = useCallback(() => {
    if (cell?.status === "excused") return "EX";
    if (cell?.score !== null && cell?.score !== undefined) return String(cell.score);
    return "";
  }, [cell?.score, cell?.status]);

  const getInitialDraftValueRef = useRef(getInitialDraftValue);
  getInitialDraftValueRef.current = getInitialDraftValue;

  useEffect(() => {
    if (isEditing) {
      skipBlurCommitRef.current = false;
      const initial =
        editSeedValue !== undefined && editSeedValue !== null
          ? editSeedValue
          : getInitialDraftValueRef.current();
      setDraftValue(initial);
      const inputEl = inputRef.current;
      if (inputEl) {
        inputEl.focus();
        if (editSeedValue === undefined || editSeedValue === null) {
          inputEl.select();
        } else {
          const end = initial.length;
          inputEl.setSelectionRange?.(end, end);
        }
      }
    }
  }, [isEditing, editSeedValue]);

  return (
    <TableCell
      data-cell-key={cellKey}
      data-focused={isFocused ? "true" : undefined}
      data-editing={isEditing ? "true" : undefined}
      data-saving={isSaving ? "true" : undefined}
      className={`text-center tabular-nums transition-colors ${heatmapClassName ?? ""} ${
        isFocused && !isEditing ? "bg-paper-shade/60" : ""
      }`}
    >
      {isEditing ? (
        <Input
          ref={inputRef}
          autoFocus
          aria-label={`编辑 ${studentName} 的《${assignmentTitleZh}》成绩`}
          value={draftValue}
          onChange={(e) => setDraftValue(e.target.value)}
          onBlur={() => {
            if (skipBlurCommitRef.current) {
              skipBlurCommitRef.current = false;
              return;
            }
            void onCommitEdit(studentId, assignmentId, draftValue);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              skipBlurCommitRef.current = true;
              void onCommitEdit(studentId, assignmentId, draftValue, e.shiftKey ? "up" : "down");
            } else if (e.key === "Tab") {
              e.preventDefault();
              skipBlurCommitRef.current = true;
              void onCommitEdit(studentId, assignmentId, draftValue, e.shiftKey ? "left" : "right");
            } else if (e.key === "Escape") {
              e.preventDefault();
              skipBlurCommitRef.current = true;
              onCancelEdit(cellKey);
            }
          }}
          className="mx-auto h-7 w-16 text-center font-mono text-xs tabular-nums"
        />
      ) : (
        <div className="inline-flex items-center justify-center gap-0.5">
          <button
            type="button"
            data-gradebook-cell-trigger="true"
            aria-busy={isSaving}
            aria-label={`${studentName}，《${assignmentTitleZh}》${
              isNotAssigned
                ? "，未布置"
                : cell?.status === "excused"
                  ? "，免考 EX"
                  : cell?.score !== null && cell?.score !== undefined
                    ? `，${cell.score} 分`
                    : "，未录分"
            }`}
            onFocus={() => onFocusCell(cellKey)}
            onClick={() => {
              if (isNotAssigned) {
                onFocusCell(cellKey);
                return;
              }
              skipBlurCommitRef.current = false;
              setDraftValue(getInitialDraftValue());
              onStartEdit(cellKey, null);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowUp") {
                e.preventDefault();
                onMoveFocus(studentId, assignmentId, "up");
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                onMoveFocus(studentId, assignmentId, "down");
              } else if (e.key === "ArrowLeft") {
                e.preventDefault();
                onMoveFocus(studentId, assignmentId, "left");
              } else if (e.key === "ArrowRight") {
                e.preventDefault();
                onMoveFocus(studentId, assignmentId, "right");
              } else if (e.key === "Enter" || e.key === "F2") {
                e.preventDefault();
                if (!isNotAssigned) {
                  onStartEdit(cellKey, null);
                }
              } else if (!isNotAssigned && isDirectEditTriggerKey(e)) {
                e.preventDefault();
                onStartEdit(cellKey, e.key);
              }
            }}
            className={`inline-flex h-auto min-w-12 items-center justify-center gap-1 rounded-sm px-2 py-1 font-sans text-sm font-normal transition-[background-color,transform] hover:bg-paper-shade focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-you focus-visible:ring-offset-1 active:scale-[0.98] motion-reduce:active:scale-100 [[data-motion=reduced]_&]:active:scale-100 ${
              isSaving ? "opacity-80" : ""
            } ${isFocused ? "ring-2 ring-ink-you ring-offset-1" : ""}`}
          >
            {cell?.status === "not_assigned" ? (
              <span className="text-xs text-ink-muted">未布置</span>
            ) : cell?.status === "excused" ? (
              <span
                data-gradebook-pill="excused"
                className="inline-flex h-5 items-center justify-center rounded-sm border border-ink-you/45 bg-ink-you/10 px-1.5 font-mono text-xs font-bold tracking-wider text-ink-you"
              >
                EX
              </span>
            ) : cell?.status === "returned" ? (
              <Badge
                variant="destructive"
                disableInk
                data-testid={`gradebook-returned-badge-${studentId}-${assignmentId}`}
                className="px-1.5 py-0 text-xs"
                title={`已退回待订正${cell.returnedAt ? `（退回时间：${cell.returnedAt.slice(0, 16).replace("T", " ")}）` : ""}${cell.revisionCount ? ` · 已订正 ${cell.revisionCount} 次` : ""}`}
              >
                待订正
              </Badge>
            ) : cell?.score !== null && cell?.score !== undefined ? (
              <>
                <span className="font-mono font-bold tabular-nums text-ink">{cell.score}</span>
                {cell.isDraftGrade ? (
                  <span
                    data-gradebook-pill="draft"
                    className="inline-flex h-5 items-center justify-center rounded-sm border border-red/45 bg-red/10 px-1 font-hand text-xs font-bold leading-none text-red"
                  >
                    草稿
                  </span>
                ) : null}
              </>
            ) : (
              <span className="font-mono tabular-nums text-ink-muted">--</span>
            )}
            {cell &&
            cell.status !== "not_assigned" &&
            cell.status !== "excused" &&
            (cell.isLate || (cell.latePenaltyApplied ?? 0) > 0) ? (
              <Badge
                variant="outline"
                disableInk
                data-testid={`gradebook-late-badge-${studentId}-${assignmentId}`}
                className="border-red/40 px-1 py-0 text-xs text-red"
                title={
                  cell.latePenaltyApplied && cell.latePenaltyApplied > 0
                    ? `迟交扣分：-${cell.latePenaltyApplied} 分`
                    : "迟交提交"
                }
              >
                {cell.latePenaltyApplied && cell.latePenaltyApplied > 0
                  ? `迟交 -${cell.latePenaltyApplied}`
                  : "迟交"}
              </Badge>
            ) : null}
            {cell?.isExtended && cell.status !== "not_assigned" ? (
              <Badge
                variant="outline"
                disableInk
                data-testid={`gradebook-extended-badge-${studentId}-${assignmentId}`}
                className="border-ink-you/45 px-1 py-0 text-xs text-ink-you"
                title={`已延期至 ${cell.effectiveDueAt ? cell.effectiveDueAt.slice(0, 16).replace("T", " ") : ""}${cell.extensionReason ? `（${cell.extensionReason}）` : ""}`}
              >
                已延期
              </Badge>
            ) : null}
            {isSaving ? (
              <Loader2 className="size-3 animate-spin text-ink-muted" aria-label="单元格保存中" />
            ) : null}
          </button>
          {onOpenGradingCell ? (
            <button
              type="button"
              title="查看并红笔批改该生答卷"
              aria-label={`查看 ${studentName} 的《${assignmentTitleZh}》批改卷面`}
              data-testid={`gradebook-open-paper-${studentId}-${assignmentId}`}
              onClick={() => onOpenGradingCell(assignmentId, studentId, activeClassId)}
              className="inline-flex size-7 items-center justify-center rounded-sm p-1 text-ink-muted transition-[color,background-color,transform] hover:bg-paper-shade hover:text-red focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-you focus-visible:ring-offset-1 active:scale-[0.98] motion-reduce:active:scale-100 [[data-motion=reduced]_&]:active:scale-100"
            >
              <FilePenLine className="size-3.5" />
            </button>
          ) : null}
          {!isNotAssigned && onOpenExtensionCell ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  title="单元格操作菜单（延期 / 批改）"
                  aria-label={`${studentName}，《${assignmentTitleZh}》单元格操作菜单`}
                  data-testid={`gradebook-cell-menu-${studentId}-${assignmentId}`}
                  className="inline-flex size-7 items-center justify-center rounded-sm p-1 text-ink-muted transition-[color,background-color,transform] hover:bg-paper-shade hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-you focus-visible:ring-offset-1"
                >
                  <MoreVertical className="size-3.5" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  data-testid={`gradebook-open-extension-${studentId}-${assignmentId}`}
                  onClick={() => onOpenExtensionCell(assignmentId, studentId)}
                >
                  <CalendarClock className="size-4 text-ink-you" />
                  <span>{cell?.isExtended ? "修改/撤销个人延期" : "设置个人延期"}</span>
                </DropdownMenuItem>
                {onOpenGradingCell ? (
                  <DropdownMenuItem
                    onClick={() => onOpenGradingCell(assignmentId, studentId, activeClassId)}
                  >
                    <FilePenLine className="size-4 text-red" />
                    <span>查看并红笔批改</span>
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      )}
    </TableCell>
  );
});

interface GradebookRowProps {
  student: GradebookStudentRow;
  assignments: GradebookResponse["assignments"];
  activeClassId?: string;
  focusedAssignmentId: string | null;
  activeEditingAssignmentId: string | null;
  editSeedValue?: string | null;
  savingAssignmentMap?: Record<string, boolean>;
  heatmapMode: boolean;
  useWeightedTotal: boolean;
  isHighlighted?: boolean;
  onFocusCell: (cellKey: string) => void;
  onMoveFocus: (studentId: string, assignmentId: string, direction: GradebookNavDirection) => void;
  onStartEdit: (cellKey: string, seedValue?: string | null) => void;
  onCancelEdit: (cellKey: string) => void;
  onCommitEdit: (
    studentId: string,
    assignmentId: string,
    raw: string,
    nextDirection?: GradebookNavDirection,
  ) => Promise<void>;
  onOpenGradingCell?: (assignmentId: string, studentId: string, classId?: string) => void;
  onOpenExtensionCell?: (assignmentId: string, studentId: string) => void;
}

const GradebookRow = memo(function GradebookRow({
  student,
  assignments,
  activeClassId,
  focusedAssignmentId,
  activeEditingAssignmentId,
  editSeedValue,
  savingAssignmentMap,
  heatmapMode,
  useWeightedTotal,
  isHighlighted = false,
  onFocusCell,
  onMoveFocus,
  onStartEdit,
  onCancelEdit,
  onCommitEdit,
  onOpenGradingCell,
  onOpenExtensionCell,
}: GradebookRowProps) {
  const displayScore = useMemo(
    () => resolveStudentDisplayScore(student, assignments, useWeightedTotal),
    [assignments, student, useWeightedTotal],
  );

  return (
    <TableRow
      data-student-id={student.studentId}
      data-outlier={student.isOutlier ? "true" : undefined}
      data-focused-student={isHighlighted ? "true" : undefined}
      className={
        isHighlighted
          ? "bg-ink-you/10 ring-1 ring-inset ring-ink-you/40"
          : undefined
      }
    >
      <TableCell
        className={
          isHighlighted
            ? "sticky left-0 z-10 border-r border-line-soft bg-[color-mix(in_srgb,var(--ll-ink-you)_12%,var(--ll-paper))] font-hand font-bold text-ink"
            : "sticky left-0 z-10 border-r border-line-soft bg-paper font-hand font-bold text-ink"
        }
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <span>{student.displayName}</span>
          {student.isOutlier ? (
            <Badge
              variant="destructive"
              disableInk
              data-testid={`gradebook-outlier-badge-${student.studentId}`}
              className="gap-0.5 px-1.5 py-0 text-xs tabular-nums"
              title={
                typeof student.zScore === "number"
                  ? `成绩显著偏离班级均值（Z = ${student.zScore.toFixed(2)}）`
                  : "成绩显著离群，建议关注"
              }
            >
              <AlertTriangle className="size-2.5" />
              <span>
                离群
                {typeof student.zScore === "number" ? ` Z=${student.zScore.toFixed(1)}` : ""}
              </span>
            </Badge>
          ) : null}
        </div>
      </TableCell>
      {assignments.map((asg) => (
        <GradebookCell
          key={asg.id}
          studentId={student.studentId}
          studentName={student.displayName}
          assignmentId={asg.id}
          assignmentTitleZh={asg.titleZh}
          cell={student.scores[asg.id]}
          heatmapClassName={getGradebookHeatmapCellClass(
            student.scores[asg.id]?.score,
            asg.maxScore || 100,
            heatmapMode,
          )}
          isSaving={Boolean(savingAssignmentMap?.[asg.id])}
          isFocused={focusedAssignmentId === asg.id}
          isEditing={activeEditingAssignmentId === asg.id}
          editSeedValue={activeEditingAssignmentId === asg.id ? editSeedValue : null}
          activeClassId={activeClassId}
          onFocusCell={onFocusCell}
          onMoveFocus={onMoveFocus}
          onStartEdit={onStartEdit}
          onCancelEdit={onCancelEdit}
          onCommitEdit={onCommitEdit}
          onOpenGradingCell={onOpenGradingCell}
          onOpenExtensionCell={onOpenExtensionCell}
        />
      ))}
      <TableCell
        className={
          isHighlighted
            ? "border-l border-line-soft bg-[color-mix(in_srgb,var(--ll-ink-you)_12%,var(--ll-paper))] text-right font-mono font-bold tabular-nums text-ink sm:sticky sm:right-0 sm:z-10 sm:shadow-[-4px_0_8px_-6px_rgba(42,36,32,0.18)]"
            : "border-l border-line-soft bg-paper text-right font-mono font-bold tabular-nums text-ink sm:sticky sm:right-0 sm:z-10 sm:shadow-[-4px_0_8px_-6px_rgba(42,36,32,0.18)]"
        }
        data-testid={`gradebook-total-cell-${student.studentId}`}
      >
        <div>{displayScore.value !== null ? displayScore.value.toFixed(1) : "--"}</div>
        {displayScore.isWeighted && typeof student.equalAverageScore === "number" ? (
          <div className="text-xs font-normal text-ink-muted">
            算术 {student.equalAverageScore.toFixed(1)}
          </div>
        ) : null}
      </TableCell>
    </TableRow>
  );
});

interface GradebookDistributionCardProps {
  distributionData: Array<{ band: string; count: number }>;
  statistics?: ScoreDistributionStats | null;
}

const GradebookDistributionCard = memo(function GradebookDistributionCard({
  distributionData,
  statistics,
}: GradebookDistributionCardProps) {
  return (
    <IndexCard seed="gradebook-dist-card" rules="none" hole className="h-full">
      <IndexCardHeader>
        <IndexCardTitle className="font-hand text-lg font-bold text-ink">
          班级成绩分布纸墨图
        </IndexCardTitle>
      </IndexCardHeader>
      <IndexCardContent className="space-y-3 pt-2">
        {statistics && statistics.count > 0 ? (
          <div
            className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums"
            data-testid="gradebook-statistics-summary"
          >
            <Badge variant="secondary">均值 {statistics.mean.toFixed(1)}</Badge>
            <Badge variant="outline">中位数 {statistics.median.toFixed(1)}</Badge>
            <Badge variant="outline">标准差 {statistics.stdDev.toFixed(1)}</Badge>
            <Badge variant="outline">
              区间 {statistics.min.toFixed(0)}~{statistics.max.toFixed(0)}
            </Badge>
          </div>
        ) : null}
        <Suspense
          fallback={
            <div
              className="flex h-56 w-full items-center justify-center rounded-sm border border-dashed border-line-soft bg-paper-soft/40 text-xs text-ink-muted"
              data-testid="gradebook-distribution-chart-fallback"
            >
              正在加载成绩分布图表...
            </div>
          }
        >
          <LazyGradebookDistributionChart data={distributionData} integerAxis />
        </Suspense>
      </IndexCardContent>
    </IndexCard>
  );
});

export function TeacherGradebookView({
  classes,
  selectedClassId,
  onOpenGradingCell,
  onStartRemediationLesson,
  initialAction,
  onClearInitialAction,
  pendingAgentPrefill,
  onClearPendingPrefill,
  pendingEntityFocus,
  onClearEntityFocus,
}: TeacherGradebookViewProps) {
  const { tn } = useI18nNamespace("teacher");
  const { guardWrite } = useRoleSandboxWriteGuard("教师");
  const activeClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? classes[0] ?? null,
    [classes, selectedClassId],
  );

  const [gradebook, setGradebook] = useState<GradebookResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingCellKey, setSavingCellKey] = useState<string | null>(null);
  const [savingCellKeys, setSavingCellKeys] = useState<Record<string, boolean>>({});
  const [focusedCellKey, setFocusedCellKey] = useState<string | null>(null);
  const [activeCellKey, setActiveCellKey] = useState<string | null>(null);
  const [editSeedValue, setEditSeedValue] = useState<string | null>(null);
  const [domFocusNonce, setDomFocusNonce] = useState(0);
  const [highlightedStudentId, setHighlightedStudentId] = useState<string | null>(null);

  // Search, status filter & column sort (view-only, never mutates class stats)
  const [searchQuery, setSearchQuery] = useState("");
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const isSearchPending = searchQuery !== deferredSearchQuery;
  const [statusFilter, setStatusFilter] = useState<GradebookStatusFilter>("all");
  const [sortState, setSortState] = useState<GradebookSortState | null>(null);
  const [gradebookViewMode, setGradebookViewMode] = useState<"table" | "cards">(() =>
    typeof window !== "undefined" && window.matchMedia?.("(max-width: 639px)")?.matches
      ? "cards"
      : "table",
  );

  // Column-level batch grade dialog & single-column draft release dialog
  const [batchDialogTarget, setBatchDialogTarget] = useState<{
    assignment: GradebookAssignmentSummary;
    mode: GradebookBatchColumnMode;
  } | null>(null);
  const [batchDefaultScore, setBatchDefaultScore] = useState("");
  const [batchOverwriteGraded, setBatchOverwriteGraded] = useState(false);
  const [batchOverwriteExcused, setBatchOverwriteExcused] = useState(false);
  const [batchGradeNote, setBatchGradeNote] = useState("");
  const [batchSubmitting, setBatchSubmitting] = useState(false);

  const [singleReleaseTarget, setSingleReleaseTarget] = useState<GradebookAssignmentSummary | null>(
    null,
  );
  const [singleReleasing, setSingleReleasing] = useState(false);
  const [batchMessageTrigger, setBatchMessageTrigger] = useState<{
    condition: GradebookMessageCondition;
    assignmentId: string | null;
  } | null>(null);
  const retainedBatchMessageTrigger = useRetainedOverlayData(batchMessageTrigger);
  const [extensionDialogTarget, setExtensionDialogTarget] = useState<{
    assignmentId: string;
    studentId: string;
  } | null>(null);
  const retainedExtensionDialogTarget = useRetainedOverlayData(extensionDialogTarget);

  const gradebookRef = useRef<GradebookResponse | null>(null);
  const visibleStudentsRef = useRef<GradebookStudentRow[]>([]);
  const tableViewportRef = useRef<HTMLDivElement | null>(null);
  const loadSeqRef = useRef(0);
  const inFlightCellsRef = useRef<Set<string>>(new Set());
  const pendingOptimisticCellsRef = useRef<
    Map<string, { classId: string; studentId: string; assignmentId: string; cell: GradebookCellSnapshot }>
  >(new Map());
  const releaseAbortRef = useRef<AbortController | null>(null);
  const silentRefreshSchedulerRef = useRef<DebouncedGradebookRefreshScheduler | null>(null);

  useEffect(() => {
    return () => {
      releaseAbortRef.current?.abort();
      releaseAbortRef.current = null;
    };
  }, []);

  const updateGradebookState = useCallback(
    (updater: (prev: GradebookResponse | null) => GradebookResponse | null) => {
      setGradebook((prev) => {
        const next = updater(prev);
        gradebookRef.current = next;
        return next;
      });
    },
    [],
  );

  // Release draft grades AlertDialog
  const [releaseDialogOpen, setReleaseDialogOpen] = useState(false);

  // Term Report Card Drawer
  const [reportCardDrawerOpen, setReportCardDrawerOpen] = useState(false);
  const batchMessageDialogOpen = Boolean(activeClass?.id && gradebook && batchMessageTrigger);
  const batchMessageDialogMounted = useLazyOverlayMount(batchMessageDialogOpen);
  const extensionDialogOpen = Boolean(activeClass?.id && gradebook && extensionDialogTarget);
  const extensionDialogMounted = useLazyOverlayMount(extensionDialogOpen);
  const reportCardDrawerActive = Boolean(activeClass?.id && reportCardDrawerOpen);
  const reportCardDrawerMounted = useLazyOverlayMount(reportCardDrawerActive);

  // Heatmap toggle & Weights Configuration Sheet
  const [heatmapMode, setHeatmapMode] = useState(false);
  const [weightsSheetOpen, setWeightsSheetOpen] = useState(false);
  const [loadingWeights, setLoadingWeights] = useState(false);
  const [savingWeights, setSavingWeights] = useState(false);
  const [weightInputs, setWeightInputs] = useState<Record<AssignmentCategory, number>>(
    () => ({ ...DEFAULT_GRADEBOOK_WEIGHTS }),
  );
  const [missingCategoryPolicy, setMissingCategoryPolicy] =
    useState<GradebookWeightMissingPolicy>("normalize");
  const [dropLowestRules, setDropLowestRules] = useState<Partial<Record<AssignmentCategory, number>>>(
    {},
  );

  // CSV Import Dialog
  const [csvOpen, setCsvOpen] = useState(false);
  const [csvText, setCsvText] = useState("");
  const [csvPreviewCount, setCsvPreviewCount] = useState<number | null>(null);
  const [csvBusy, setCsvBusy] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);

  const loadGradebook = useCallback(async (classId: string, options?: LoadGradebookOptions) => {
    if (!classId) return;
    const reqSeq = ++loadSeqRef.current;
    const showLoading = shouldShowFullGradebookLoading(gradebookRef.current, classId, options);
    if (showLoading) {
      setLoading(true);
    }
    if (!options?.silent) {
      setLoadError(null);
    }
    try {
      const data = await fetchClassGradebook(classId);
      if (reqSeq !== loadSeqRef.current) return;
      let merged = data;
      for (const pending of pendingOptimisticCellsRef.current.values()) {
        if (pending.classId !== classId) continue;
        merged = applyOptimisticGradebookCellUpdate(
          merged,
          pending.studentId,
          pending.assignmentId,
          pending.cell,
        ).nextGradebook;
      }
      const nextGradebook = mergeGradebookWithStructuralSharing(gradebookRef.current, merged);
      gradebookRef.current = nextGradebook;
      setGradebook(nextGradebook);
      setLoadError(null);
    } catch (err) {
      if (reqSeq !== loadSeqRef.current) return;
      if (!options?.silent) {
        setLoadError(getAsyncErrorMessage(err, "加载班级成绩册失败，请稍后重试"));
        if (!gradebookRef.current || gradebookRef.current.classId !== classId) {
          gradebookRef.current = null;
          setGradebook(null);
        }
      }
    } finally {
      if (showLoading && reqSeq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const scheduler = createDebouncedGradebookRefreshScheduler({
      delayMs: DEFAULT_GRADEBOOK_SILENT_REFRESH_DEBOUNCE_MS,
      hasInFlightCommits: () => inFlightCellsRef.current.size > 0,
      onRefresh: (classId) => {
        if (gradebookRef.current?.classId !== classId) return;
        return loadGradebook(classId, { silent: true });
      },
    });
    silentRefreshSchedulerRef.current = scheduler;
    return () => {
      scheduler.dispose();
      if (silentRefreshSchedulerRef.current === scheduler) {
        silentRefreshSchedulerRef.current = null;
      }
    };
  }, [loadGradebook]);

  useEffect(() => {
    silentRefreshSchedulerRef.current?.cancel();
    if (activeClass?.id) {
      setFocusedCellKey(null);
      setActiveCellKey(null);
      setEditSeedValue(null);
      setHighlightedStudentId(null);
      setSearchQuery("");
      setStatusFilter("all");
      setSortState(null);
      setBatchDialogTarget(null);
      setSingleReleaseTarget(null);
      setLoadError(null);
      void loadGradebook(activeClass.id);
    }
  }, [activeClass?.id, loadGradebook]);

  const applyWeightConfigToForm = useCallback((cfg?: GradebookWeightConfig | null) => {
    if (!cfg) {
      setWeightInputs({ ...DEFAULT_GRADEBOOK_WEIGHTS });
      setMissingCategoryPolicy("normalize");
      setDropLowestRules({});
      return;
    }
    setWeightInputs({
      homework: Number(cfg.weights?.homework ?? 0),
      quiz: Number(cfg.weights?.quiz ?? 0),
      midterm: Number(cfg.weights?.midterm ?? 0),
      final: Number(cfg.weights?.final ?? 0),
      participation: Number(cfg.weights?.participation ?? 0),
    });
    setMissingCategoryPolicy(cfg.missingCategoryPolicy || "normalize");
    setDropLowestRules(cfg.dropLowestRules ? { ...cfg.dropLowestRules } : {});
  }, []);

  const openWeightsDrawer = useCallback(async () => {
    setWeightsSheetOpen(true);
    if (!activeClass?.id) return;
    if (gradebookRef.current?.weightConfig) {
      applyWeightConfigToForm(gradebookRef.current.weightConfig);
    }
    setLoadingWeights(true);
    try {
      const cfg = await fetchClassGradebookWeightsApi(activeClass.id);
      applyWeightConfigToForm(cfg);
    } catch {
      // Fallback to gradebook.weightConfig or default weights
    } finally {
      setLoadingWeights(false);
    }
  }, [activeClass?.id, applyWeightConfigToForm]);

  const consumedPrefillNonceRef = useRef<number>(0);
  const consumedFocusNonceRef = useRef<number>(0);

  // 消费学生 360 卡片跳转成绩册时的实体聚焦请求：自动滚动并高亮目标学生行，消费后清理焦点
  useEffect(() => {
    if (!pendingEntityFocus || consumedFocusNonceRef.current === pendingEntityFocus.nonce) {
      return;
    }
    if (
      pendingEntityFocus.classId &&
      activeClass?.id === pendingEntityFocus.classId &&
      gradebook?.classId !== pendingEntityFocus.classId
    ) {
      return;
    }
    if (!gradebook) {
      if (loading) return;
      consumedFocusNonceRef.current = pendingEntityFocus.nonce;
      onClearEntityFocus?.(pendingEntityFocus.nonce);
      return;
    }
    const targetStudentId =
      pendingEntityFocus.entityType === "student"
        ? pendingEntityFocus.entityId || pendingEntityFocus.studentId
        : pendingEntityFocus.studentId;
    consumedFocusNonceRef.current = pendingEntityFocus.nonce;
    if (targetStudentId) {
      const existsInClass = gradebook.students.some((stu) => stu.studentId === targetStudentId);
      if (existsInClass) {
        setSearchQuery("");
        setStatusFilter("all");
        setHighlightedStudentId(targetStudentId);
      }
    }
    onClearEntityFocus?.(pendingEntityFocus.nonce);
  }, [activeClass?.id, gradebook, loading, onClearEntityFocus, pendingEntityFocus]);

  useEffect(() => {
    if (!highlightedStudentId) return;
    const viewport = tableViewportRef.current;
    if (viewport) {
      const escapedId =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(highlightedStudentId)
          : highlightedStudentId.replace(/["\\]/g, "\\$&");
      const targetRow = viewport.querySelector<HTMLElement>(
        `tr[data-student-id="${escapedId}"]`,
      );
      if (targetRow && typeof targetRow.scrollIntoView === "function") {
        targetRow.scrollIntoView({
          block: "center",
          behavior: getScrollBehavior(viewport),
        });
      }
    }
    const timer = setTimeout(() => {
      setHighlightedStudentId((prev) => (prev === highlightedStudentId ? null : prev));
    }, 4500);
    return () => {
      clearTimeout(timer);
    };
  }, [highlightedStudentId, gradebook]);

  useEffect(() => {
    if (
      !pendingAgentPrefill ||
      pendingAgentPrefill.formKey !== "gradebook_weights" ||
      consumedPrefillNonceRef.current === pendingAgentPrefill.nonce
    ) {
      return;
    }
    consumedPrefillNonceRef.current = pendingAgentPrefill.nonce;
    const draft = pendingAgentPrefill.draftParams ?? {};
    const nextWeights: Record<AssignmentCategory, number> = { ...DEFAULT_GRADEBOOK_WEIGHTS };
    const rawWeights = draft.weights;
    if (Array.isArray(rawWeights)) {
      for (const row of rawWeights) {
        if (!row || typeof row !== "object") continue;
        const cat = (row as Record<string, unknown>).category;
        const val = Number((row as Record<string, unknown>).weight);
        if (typeof cat === "string" && cat in nextWeights && Number.isFinite(val)) {
          nextWeights[cat as AssignmentCategory] = val;
        }
      }
    } else if (rawWeights && typeof rawWeights === "object") {
      for (const [k, v] of Object.entries(rawWeights as Record<string, unknown>)) {
        const val = Number(v);
        if (k in nextWeights && Number.isFinite(val)) {
          nextWeights[k as AssignmentCategory] = val;
        }
      }
    }
    setWeightInputs(nextWeights);
    if (
      draft.missingCategoryPolicy === "normalize" ||
      draft.missingCategoryPolicy === "zero"
    ) {
      setMissingCategoryPolicy(draft.missingCategoryPolicy);
    }
    if (draft.dropLowestRules && typeof draft.dropLowestRules === "object" && !Array.isArray(draft.dropLowestRules)) {
      const nextRules: Partial<Record<AssignmentCategory, number>> = {};
      for (const [k, v] of Object.entries(draft.dropLowestRules as Record<string, unknown>)) {
        const num = Number(v);
        if (k in nextWeights && Number.isFinite(num) && num >= 0) {
          nextRules[k as AssignmentCategory] = Math.floor(num);
        }
      }
      setDropLowestRules(nextRules);
    }
    setWeightsSheetOpen(true);
    onClearPendingPrefill?.(pendingAgentPrefill.nonce);
    if (initialAction === "open-weights") {
      onClearInitialAction?.();
    }
  }, [initialAction, onClearInitialAction, onClearPendingPrefill, pendingAgentPrefill]);

  useEffect(() => {
    if (initialAction === "open-weights") {
      if (pendingAgentPrefill?.formKey === "gradebook_weights") {
        return;
      }
      void openWeightsDrawer();
      onClearInitialAction?.();
    }
  }, [initialAction, onClearInitialAction, openWeightsDrawer, pendingAgentPrefill?.formKey]);

  useAgentWorkspaceRefresh(
    ["gradebook", "assignments"],
    () => {
      if (activeClass?.id) {
        void loadGradebook(activeClass.id, { silent: true });
      }
    },
    { enabled: Boolean(activeClass?.id) },
  );

  const totalWeightPercent = useMemo(
    () =>
      GRADEBOOK_CATEGORY_META.reduce(
        (sum, item) => sum + (Number(weightInputs[item.key]) || 0),
        0,
      ),
    [weightInputs],
  );

  const handleSaveWeights = useCallback(async () => {
    if (!activeClass?.id) return;
    if (!guardWrite("保存成绩册权重配置")) return;
    if (Math.abs(totalWeightPercent - 100) > 0.01) {
      toast.error(`各项权重总和需等于 100%（当前为 ${totalWeightPercent.toFixed(1)}%）`);
      return;
    }
    setSavingWeights(true);
    try {
      const cleanDropRules: Record<string, number> = {};
      for (const item of GRADEBOOK_CATEGORY_META) {
        const val = Number(dropLowestRules[item.key] ?? 0);
        if (val > 0) cleanDropRules[item.key] = Math.floor(val);
      }
      await updateClassGradebookWeightsApi(activeClass.id, {
        weights: weightInputs,
        missingCategoryPolicy,
        dropLowestRules: cleanDropRules,
      });
      toast.success("已保存加权总评权重配置，成绩册总评已实时刷新");
      setWeightsSheetOpen(false);
      silentRefreshSchedulerRef.current?.cancel();
      await loadGradebook(activeClass.id, { silent: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存权重配置失败");
    } finally {
      setSavingWeights(false);
    }
  }, [
    activeClass?.id,
    dropLowestRules,
    guardWrite,
    loadGradebook,
    missingCategoryPolicy,
    totalWeightPercent,
    weightInputs,
  ]);

  const handleStartWeakPointRemediation = useCallback(
    (wp: GradebookWeakPoint) => {
      if (!onStartRemediationLesson) return;
      const ctx = normalizeRemediationContext(
        {
          topic: `${wp.titleZh} 针对性补救与讲评`,
          classId: activeClass?.id,
          subject: activeClass?.subject,
          textbookId: wp.textbookId ?? null,
          chapterId: wp.chapterId ?? null,
          sourceAssignmentId: wp.assignmentId,
          sourceLabel: `教务成绩册薄弱项：${wp.titleZh}（班均 ${Math.round(wp.averagePercent)}%）`,
          knowledgePoints: wp.knowledgeGaps ?? [],
          frequentMistakes: (wp.knowledgeGaps ?? []).map((gap, idx) => ({
            id: `${wp.assignmentId}-gap-${idx}`,
            knowledgePoint: gap,
            prompt: `作业《${wp.titleZh}》中「${gap}」相关题型得分偏低（班级均分 ${Math.round(wp.averagePercent)}%，共 ${wp.belowThresholdCount} 人待强化）`,
            scoreRate: wp.averagePercent,
            studentCount: wp.belowThresholdCount,
          })),
        },
        activeClass?.id,
      );
      onStartRemediationLesson(ctx);
    },
    [activeClass?.id, activeClass?.subject, onStartRemediationLesson],
  );

  const isWeightedConfigured = Boolean(gradebook?.weightConfig?.configured);

  const stableRowAssignmentsRef = useRef<GradebookResponse["assignments"]>([]);
  const rowAssignments = useMemo(() => {
    const next = gradebook?.assignments ?? [];
    const prev = stableRowAssignmentsRef.current;
    if (
      prev.length === next.length &&
      prev.every(
        (asg, idx) =>
          asg.id === next[idx].id &&
          asg.titleZh === next[idx].titleZh &&
          asg.maxScore === next[idx].maxScore,
      )
    ) {
      return prev;
    }
    stableRowAssignmentsRef.current = next;
    return next;
  }, [gradebook?.assignments]);

  const visibleStudents = useMemo(() => {
    if (!gradebook) return [];
    return filterAndSortGradebookStudents(gradebook.students, gradebook.assignments, {
      searchQuery: deferredSearchQuery,
      statusFilter,
      sortState,
      useWeightedTotal: isWeightedConfigured,
    });
  }, [deferredSearchQuery, gradebook, isWeightedConfigured, sortState, statusFilter]);

  useEffect(() => {
    visibleStudentsRef.current = visibleStudents;
  }, [visibleStudents]);

  const hasActiveFilterOrSort =
    searchQuery.trim().length > 0 || statusFilter !== "all" || sortState !== null;

  const handleResetFiltersAndSort = useCallback(() => {
    setSearchQuery("");
    setStatusFilter("all");
    setSortState(null);
  }, []);

  const handleToggleColumnSort = useCallback((targetKey: GradebookSortKey) => {
    setSortState((prev) => cycleGradebookSort(prev, targetKey));
  }, []);

  const handleSetColumnSort = useCallback(
    (targetKey: GradebookSortKey, direction: GradebookSortDirection) => {
      setSortState({ key: targetKey, direction });
    },
    [],
  );

  const openBatchGradeDialog = useCallback(
    (assignment: GradebookAssignmentSummary, mode: GradebookBatchColumnMode) => {
      setBatchDialogTarget({ assignment, mode });
      setBatchDefaultScore(mode === "fill_default" ? String(Math.round((assignment.maxScore || 100) * 0.6)) : "");
      setBatchOverwriteGraded(false);
      setBatchOverwriteExcused(false);
      setBatchGradeNote("");
    },
    [],
  );

  const handleSubmitBatchGrade = useCallback(async () => {
    if (!activeClass?.id || !batchDialogTarget) return;
    const { assignment, mode } = batchDialogTarget;
    if (!guardWrite(`批量操作作业《${assignment.titleZh}》`)) return;

    let parsedScore: number | null | undefined;
    if (mode === "fill_default") {
      const trimmed = batchDefaultScore.trim();
      const num = Number(trimmed);
      const maxScore = assignment.maxScore || 100;
      if (!trimmed || !Number.isFinite(num) || num < 0 || num > maxScore) {
        toast.error(`请输入 0 到 ${maxScore} 之间的有效默认分数`);
        return;
      }
      parsedScore = num;
    }

    setBatchSubmitting(true);
    try {
      const res = await batchGradeAssignmentColumnApi(activeClass.id, assignment.id, {
        mode,
        score: mode === "fill_default" ? parsedScore : undefined,
        gradeNote: batchGradeNote.trim() ? batchGradeNote.trim() : undefined,
        overwriteGraded: batchOverwriteGraded,
        overwriteExcused: mode === "excuse_missing" ? false : batchOverwriteExcused,
        notify: false,
      });
      toast.success(formatBatchGradeResultMessage(mode, res));
      setBatchDialogTarget(null);
      silentRefreshSchedulerRef.current?.cancel();
      await loadGradebook(activeClass.id, { silent: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "列级批量评分失败");
    } finally {
      setBatchSubmitting(false);
    }
  }, [
    activeClass?.id,
    batchDefaultScore,
    batchDialogTarget,
    batchGradeNote,
    batchOverwriteExcused,
    batchOverwriteGraded,
    guardWrite,
    loadGradebook,
  ]);

  const handleReleaseSingleColumn = useCallback(async () => {
    if (!activeClass?.id || !singleReleaseTarget) return;
    if (!guardWrite(`发布作业《${singleReleaseTarget.titleZh}》草稿成绩`)) return;
    setSingleReleasing(true);
    try {
      const res = await releaseAssignmentGrades(singleReleaseTarget.id);
      const releasedCount = res.releasedCount ?? singleReleaseTarget.draftGradedCount ?? 0;
      toast.success(
        `已发布《${singleReleaseTarget.titleZh}》草稿成绩${releasedCount > 0 ? `（共 ${releasedCount} 条）` : ""}`,
      );
      setSingleReleaseTarget(null);
      silentRefreshSchedulerRef.current?.cancel();
      await loadGradebook(activeClass.id, { silent: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "发布本列草稿成绩失败");
    } finally {
      setSingleReleasing(false);
    }
  }, [activeClass?.id, guardWrite, loadGradebook, singleReleaseTarget]);

  const draftAssignmentIds = useMemo(() => {
    if (!gradebook) return [];
    return gradebook.assignments
      .filter((a) => (a.draftGradedCount ?? 0) > 0)
      .map((a) => a.id);
  }, [gradebook]);

  const distributionData = useMemo(() => {
    const buckets = [
      { band: "90+", count: 0 },
      { band: "80-89", count: 0 },
      { band: "70-79", count: 0 },
      { band: "60-69", count: 0 },
      { band: "<60", count: 0 },
    ];
    if (!gradebook) return buckets;
    for (const row of gradebook.students) {
      const scores = Object.values(row.scores ?? {})
        .map((c) => c.score)
        .filter((s): s is number => typeof s === "number");
      if (scores.length === 0) continue;
      const avg = scores.reduce((a, b) => a + b, 0) / scores.length;
      if (avg >= 90) buckets[0].count += 1;
      else if (avg >= 80) buckets[1].count += 1;
      else if (avg >= 70) buckets[2].count += 1;
      else if (avg >= 60) buckets[3].count += 1;
      else buckets[4].count += 1;
    }
    return buckets;
  }, [gradebook]);

  const prevSavingByStudentRef = useRef<Map<string, Record<string, boolean>>>(new Map());
  const savingByStudentMap = useMemo(() => {
    const map = new Map<string, Record<string, boolean>>();
    const allKeys = new Set<string>(Object.keys(savingCellKeys));
    if (savingCellKey) allKeys.add(savingCellKey);
    for (const key of allKeys) {
      if (key !== savingCellKey && !savingCellKeys[key]) continue;
      const sepIdx = key.indexOf(":");
      if (sepIdx <= 0) continue;
      const stuId = key.slice(0, sepIdx);
      const asgId = key.slice(sepIdx + 1);
      const existing = map.get(stuId);
      if (existing) {
        existing[asgId] = true;
      } else {
        map.set(stuId, { [asgId]: true });
      }
    }
    const prevMap = prevSavingByStudentRef.current;
    for (const [stuId, nextRecord] of map.entries()) {
      const prevRecord = prevMap.get(stuId);
      if (prevRecord) {
        const prevKeys = Object.keys(prevRecord);
        const nextKeys = Object.keys(nextRecord);
        if (prevKeys.length === nextKeys.length && nextKeys.every((k) => prevRecord[k])) {
          map.set(stuId, prevRecord);
        }
      }
    }
    prevSavingByStudentRef.current = map;
    return map;
  }, [savingCellKey, savingCellKeys]);

  const focusedCellCoords = useMemo(() => {
    if (!focusedCellKey) return null;
    const sepIdx = focusedCellKey.indexOf(":");
    if (sepIdx <= 0) return null;
    return {
      studentId: focusedCellKey.slice(0, sepIdx),
      assignmentId: focusedCellKey.slice(sepIdx + 1),
    };
  }, [focusedCellKey]);

  const editingCellCoords = useMemo(() => {
    if (!activeCellKey) return null;
    const sepIdx = activeCellKey.indexOf(":");
    if (sepIdx <= 0) return null;
    return {
      studentId: activeCellKey.slice(0, sepIdx),
      assignmentId: activeCellKey.slice(sepIdx + 1),
    };
  }, [activeCellKey]);

  const activeCellCoords = editingCellCoords ?? focusedCellCoords;

  useEffect(() => {
    const targetKey = activeCellKey ?? focusedCellKey;
    if (!targetKey) return;
    scrollCellIntoHorizontalView(tableViewportRef.current, targetKey);
  }, [activeCellKey, focusedCellKey]);

  useEffect(() => {
    if (!focusedCellKey || activeCellKey || domFocusNonce === 0) return;
    const viewport = tableViewportRef.current;
    if (!viewport) return;
    const escapedKey =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(focusedCellKey)
        : focusedCellKey.replace(/"/g, '\\"');
    const btn = viewport.querySelector<HTMLButtonElement>(
      `[data-cell-key="${escapedKey}"] button[data-gradebook-cell-trigger="true"]`,
    );
    btn?.focus({ preventScroll: true });
  }, [activeCellKey, domFocusNonce, focusedCellKey]);

  const gradebookAssistantInput = useMemo<TeacherViewAssistantContextInput>(() => {
    const focusedStu = activeCellCoords
      ? gradebook?.students.find((s) => s.studentId === activeCellCoords.studentId) ?? null
      : null;
    const focusedAsg = activeCellCoords
      ? gradebook?.assignments.find((a) => a.id === activeCellCoords.assignmentId) ?? null
      : null;

    return {
      view: "gradebook",
      activeClass: activeClass
        ? {
            id: activeClass.id,
            className: activeClass.className,
            subject: activeClass.subject,
            studentCount: activeClass.studentCount,
          }
        : null,
      studentCount: gradebook?.students.length ?? 0,
      assignmentCount: gradebook?.assignments.length ?? 0,
      draftAssignmentCount: draftAssignmentIds.length,
      classAveragePercent: gradebook?.classAveragePercent ?? null,
      isWeightedConfigured,
      focusedStudent: focusedStu
        ? {
            id: focusedStu.studentId,
            name: focusedStu.displayName,
          }
        : null,
      focusedAssignment: focusedAsg
        ? {
            id: focusedAsg.id,
            title: focusedAsg.titleZh,
            maxScore: focusedAsg.maxScore,
          }
        : null,
    };
  }, [
    activeCellCoords,
    activeClass,
    draftAssignmentIds.length,
    gradebook,
    isWeightedConfigured,
  ]);
  useTeacherViewAssistantContext(gradebookAssistantInput);

  const handleFocusCell = useCallback((cellKey: string) => {
    setFocusedCellKey(cellKey);
  }, []);

  const handleMoveFocus = useCallback(
    (studentId: string, assignmentId: string, direction: GradebookNavDirection) => {
      const currentGradebook = gradebookRef.current;
      if (!currentGradebook) return;
      const next = findNextGradebookCell(
        visibleStudentsRef.current,
        currentGradebook.assignments,
        studentId,
        assignmentId,
        direction,
      );
      if (!next) return;
      setActiveCellKey(null);
      setEditSeedValue(null);
      setFocusedCellKey(next.cellKey);
      setDomFocusNonce((n) => n + 1);
    },
    [],
  );

  const handleStartCellEdit = useCallback((cellKey: string, seedValue?: string | null) => {
    setFocusedCellKey(cellKey);
    setEditSeedValue(seedValue ?? null);
    setActiveCellKey(cellKey);
  }, []);

  const handleCancelCellEdit = useCallback((cellKey: string) => {
    setActiveCellKey(null);
    setEditSeedValue(null);
    setFocusedCellKey(cellKey);
    setDomFocusNonce((n) => n + 1);
  }, []);

  const commitCellEdit = useCallback(
    async (
      studentId: string,
      assignmentId: string,
      raw: string,
      nextDirection?: GradebookNavDirection,
    ) => {
      const currentCellKey = makeGradebookCellKey(studentId, assignmentId);
      const trimmed = raw.trim().toUpperCase();
      const isExcused = trimmed === "EX";
      const parsedNum = isExcused || !trimmed ? null : Number(trimmed);
      if (trimmed && !isExcused && (Number.isNaN(parsedNum) || (parsedNum ?? 0) < 0)) {
        toast.error("请输入有效分数，或输入 EX 标记免考");
        setFocusedCellKey(currentCellKey);
        setActiveCellKey(currentCellKey);
        return;
      }

      if (nextDirection && gradebookRef.current) {
        const nextTarget = findNextGradebookCell(
          visibleStudentsRef.current,
          gradebookRef.current.assignments,
          studentId,
          assignmentId,
          nextDirection,
        );
        setEditSeedValue(null);
        if (nextTarget) {
          setFocusedCellKey(nextTarget.cellKey);
          setActiveCellKey(nextTarget.cellKey);
        } else {
          setActiveCellKey(null);
          setFocusedCellKey(currentCellKey);
          setDomFocusNonce((n) => n + 1);
        }
      } else {
        setActiveCellKey(null);
        setEditSeedValue(null);
      }

      const activeClassId = activeClass?.id;
      if (!activeClassId || !gradebookRef.current) return;
      if (!trimmed) return;
      if (inFlightCellsRef.current.has(currentCellKey)) return;
      if (!guardWrite("修改成绩册单元格")) return;

      await executeOptimisticGradebookCellCommit({
        classId: activeClassId,
        studentId,
        assignmentId,
        raw,
        inFlightCells: inFlightCellsRef.current,
        getGradebook: () => gradebookRef.current,
        applyGradebookUpdate: updateGradebookState,
        onSavingStart: (key) => {
          setSavingCellKey(key);
          setSavingCellKeys((prev) => ({ ...prev, [key]: true }));
        },
        onSavingEnd: (key) => {
          setSavingCellKey((prev) => (prev === key ? null : prev));
          setSavingCellKeys((prev) => {
            if (!prev[key]) return prev;
            const next = { ...prev };
            delete next[key];
            return next;
          });
        },
        upsertCell: upsertGradebookCellApi,
        onSilentRefresh: (classId) => {
          silentRefreshSchedulerRef.current?.schedule(classId);
        },
        onSuccessMessage: (msg) => toast.success(msg),
        onErrorMessage: (msg) => toast.error(msg),
        onPendingOptimisticSet: (key, entry) => {
          if (entry) {
            pendingOptimisticCellsRef.current.set(key, entry);
          } else {
            pendingOptimisticCellsRef.current.delete(key);
          }
        },
      });
    },
    [activeClass?.id, guardWrite, updateGradebookState],
  );

  const handleReleaseAllDrafts = async () => {
    if (!guardWrite("一键发布全部草稿成绩")) return;
    const targets =
      draftAssignmentIds.length > 0
        ? draftAssignmentIds
        : (gradebook?.assignments ?? []).slice(0, 1).map((a) => a.id);
    if (targets.length === 0) {
      toast.info("当前没有可发布的草稿成绩");
      setReleaseDialogOpen(false);
      return;
    }

    releaseAbortRef.current?.abort();
    const controller = new AbortController();
    releaseAbortRef.current = controller;

    try {
      const results = await runWithConcurrency(
        targets,
        (id, _idx, signal) => releaseAssignmentGrades(id, signal),
        { concurrency: 4, signal: controller.signal },
      );
      if (controller.signal.aborted) return;

      let succeeded = 0;
      let failed = 0;
      for (const entry of results) {
        if (entry.status === "fulfilled") {
          succeeded += 1;
        } else if (!isAbortError(entry.reason)) {
          failed += 1;
        }
      }

      if (succeeded > 0 && failed === 0) {
        toast.success(`已正式发布 ${succeeded} 份作业的草稿成绩`);
        setReleaseDialogOpen(false);
      } else if (succeeded > 0 && failed > 0) {
        toast.warning(`已发布 ${succeeded} 份作业成绩，另有 ${failed} 份发布失败，请稍后重试`);
        setReleaseDialogOpen(false);
      } else {
        toast.error(`发布成绩失败（共 ${failed || targets.length} 份未成功）`);
      }

      if (succeeded > 0 && activeClass?.id) {
        silentRefreshSchedulerRef.current?.cancel();
        await loadGradebook(activeClass.id, { silent: true });
      }
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) return;
      toast.error(err instanceof Error ? err.message : "发布成绩失败");
    } finally {
      if (releaseAbortRef.current === controller) {
        releaseAbortRef.current = null;
      }
    }
  };

  const handleExportCsv = async () => {
    if (!activeClass?.id || exportingCsv) return;
    setExportingCsv(true);
    try {
      await exportClassGradebookCsv(activeClass.id);
      toast.success("已导出教务成绩册 CSV");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "导出教务成绩册失败");
    } finally {
      setExportingCsv(false);
    }
  };

  const handleCsvPreview = async () => {
    if (!activeClass || !csvText.trim() || !guardWrite("预览 CSV 成绩导入")) return;
    setCsvBusy(true);
    try {
      const res = await previewGradebookCsvImportApi(activeClass.id, { csvContent: csvText });
      setCsvPreviewCount(res.matchedStudents ?? res.totalRows ?? 0);
      toast.success(`解析成功，可导入 ${res.matchedStudents ?? res.totalRows ?? 0} 名学生成绩记录`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "CSV 预览失败");
    } finally {
      setCsvBusy(false);
    }
  };

  const handleCsvCommit = async () => {
    if (!activeClass || !csvText.trim() || !guardWrite("提交 CSV 成绩导入")) return;
    setCsvBusy(true);
    try {
      await commitGradebookCsvImportApi(activeClass.id, { csvContent: csvText });
      toast.success("CSV 成绩已写入教务成绩册");
      setCsvOpen(false);
      setCsvText("");
      setCsvPreviewCount(null);
      silentRefreshSchedulerRef.current?.cancel();
      await loadGradebook(activeClass.id, { silent: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "导入失败");
    } finally {
      setCsvBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-end gap-2" data-testid="gradebook-top-toolbar">
        <Button
          type="button"
          size="sm"
          variant={weightsSheetOpen ? "default" : "outline"}
          data-testid="gradebook-weights-trigger"
          onClick={() => {
            if (weightsSheetOpen) {
              setWeightsSheetOpen(false);
              return;
            }
            void openWeightsDrawer();
          }}
        >
          <SlidersHorizontal className="size-4" />
          <span>
            {isWeightedConfigured
              ? tn("gradebook.weightsEnabled", "权重配置（已启用）")
              : tn("gradebook.weightsBtn", "权重配置")}
          </span>
          <ChevronDown
            className={`size-3.5 transition-transform ${weightsSheetOpen ? "rotate-180" : ""}`}
          />
        </Button>
        <Button
          type="button"
          size="sm"
          variant={heatmapMode ? "default" : "outline"}
          data-testid="gradebook-heatmap-toggle"
          onClick={() => setHeatmapMode((prev) => !prev)}
        >
          <Flame className="size-4" />
          <span>
            {heatmapMode
              ? tn("gradebook.heatmapClose", "关闭热力图")
              : tn("gradebook.heatmapOpen", "热力图视图")}
          </span>
        </Button>
        <Button type="button" size="sm" onClick={() => setReleaseDialogOpen(true)}>
          <Send className="size-4" />
          <span>{tn("gradebook.releaseDrafts", "一键发布草稿成绩")}</span>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="gradebook-more-actions-btn"
            >
              <MoreVertical className="size-4" />
              <span>{tn("gradebook.moreActions", "更多操作")}</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => setCsvOpen(true)}>
              <Upload className="size-4" />
              <span>{tn("gradebook.importCsv", "CSV 导入")}</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              data-testid="gradebook-export-csv-btn"
              disabled={!activeClass?.id || exportingCsv}
              onClick={() => void handleExportCsv()}
            >
              <Download className="size-4" />
              <span>
                {exportingCsv
                  ? tn("gradebook.exporting", "导出中...")
                  : tn("gradebook.exportCsv", "导出成绩册")}
              </span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              data-testid="gradebook-term-report-cards-trigger"
              disabled={!activeClass?.id}
              onClick={() => setReportCardDrawerOpen(true)}
            >
              <FileCheck2 className="size-4" />
              <span>{tn("gradebook.reportCardsBtn", "学期报告单")}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* 成绩矩阵上方：宽幅可折叠加权总评内联配置条 */}
      <Collapsible open={weightsSheetOpen} onOpenChange={setWeightsSheetOpen}>
        <CollapsibleContent>
          <Paper
            stock="paper"
            edge="cut"
            tilt={false}
            seed="gradebook-weights-inline"
            data-testid="gradebook-weights-sheet"
            className="space-y-4 p-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="flex items-center gap-2 font-hand text-lg font-bold text-ink">
                  <SlidersHorizontal className="size-4 text-ink-you" />
                  <span>{tn("gradebook.weightsTitle", "成绩册加权总评配置")}</span>
                </h3>
                <p className="mt-0.5 text-xs text-ink-muted">
                  按作业、测验、期中、期末与课堂参与设置权重（总和须为 100%），保存后立即重新计算下方成绩矩阵的加权总评。
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-ink">权重总和</span>
                <Badge
                  variant={Math.abs(totalWeightPercent - 100) <= 0.01 ? "secondary" : "destructive"}
                  className="tabular-nums"
                  data-testid="gradebook-weights-total-badge"
                >
                  {totalWeightPercent.toFixed(1)}%
                </Badge>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  aria-label="收起权重配置"
                  onClick={() => setWeightsSheetOpen(false)}
                >
                  <X className="size-3.5" />
                </Button>
              </div>
            </div>

            {loadingWeights ? (
              <div className="flex items-center justify-center gap-2 py-6 text-sm text-ink-muted">
                <Loader2 className="size-4 animate-spin" />
                <span>正在读取班级权重配置...</span>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
                  {GRADEBOOK_CATEGORY_META.map((cat) => (
                    <div
                      key={cat.key}
                      className="space-y-2 rounded-sm border border-line-soft bg-paper-soft/60 p-2.5"
                    >
                      <Label
                        htmlFor={`weight-${cat.key}`}
                        className="block text-xs font-bold text-ink"
                      >
                        {cat.label}
                      </Label>
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs text-ink-muted">权重</span>
                        <Input
                          id={`weight-${cat.key}`}
                          type="number"
                          min={0}
                          max={100}
                          step={5}
                          data-testid={`gradebook-weight-input-${cat.key}`}
                          value={weightInputs[cat.key]}
                          onChange={(e) =>
                            setWeightInputs((prev) => ({
                              ...prev,
                              [cat.key]: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                            }))
                          }
                          className="h-8 flex-1 text-right font-mono text-xs tabular-nums"
                        />
                        <span className="text-xs text-ink-muted">%</span>
                      </div>
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-xs text-ink-muted">去最低分</span>
                        <Input
                          type="number"
                          min={0}
                          max={5}
                          aria-label={`${cat.label}去最低分数量`}
                          value={dropLowestRules[cat.key] ?? 0}
                          onChange={(e) =>
                            setDropLowestRules((prev) => ({
                              ...prev,
                              [cat.key]: Math.max(0, Math.min(5, Number(e.target.value) || 0)),
                            }))
                          }
                          className="h-8 w-16 text-right font-mono text-xs tabular-nums"
                        />
                      </div>
                    </div>
                  ))}
                </div>

                <div className="flex flex-wrap items-end justify-between gap-3 border-t border-line-soft pt-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Label className="text-xs font-bold text-ink">缺失分类成绩策略</Label>
                    <Select
                      value={missingCategoryPolicy}
                      onValueChange={(v) =>
                        setMissingCategoryPolicy(v as GradebookWeightMissingPolicy)
                      }
                    >
                      <SelectTrigger
                        className="h-8 w-64 text-xs"
                        data-testid="gradebook-weight-policy-select"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="normalize">按已有分类等比例归一化（推荐）</SelectItem>
                        <SelectItem value="zero">缺失分类按 0 分计入总评</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setWeightsSheetOpen(false)}
                    >
                      收起
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={savingWeights || loadingWeights}
                      data-testid="gradebook-weights-save-btn"
                      onClick={() => void handleSaveWeights()}
                    >
                      {savingWeights ? "保存中..." : "保存权重并刷新总评"}
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </Paper>
        </CollapsibleContent>
      </Collapsible>

      {/* 教务账本主纸页 + 粘性首列成绩矩阵 */}
      <section
        data-testid="gradebook-ledger-surface"
        className="rounded-sm border border-line bg-paper p-5 shadow-xs"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-hand text-2xl font-bold text-ink">
              {gradebook?.className ?? activeClass?.className ?? "班级"} · 纸质教务成绩册
            </h2>
            <p className="text-xs text-ink-muted" data-testid="gradebook-keyboard-hint">
              方向键移动焦点，Enter / F2 或直接输入数字 / EX 录分；编辑中按 Enter / Shift+Enter 上下连录，Tab / Shift+Tab 左右切换，Esc 退出编辑；点击作业列头菜单可批量处理与单列放分
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="secondary" className="tabular-nums">
              班级均分：{gradebook?.classAveragePercent != null ? `${Math.round(gradebook.classAveragePercent)}%` : "--"}
            </Badge>
            <Badge variant="outline" className="tabular-nums">
              完成率：{gradebook ? `${Math.round((gradebook.overallCompletionRate ?? 0) > 1 ? gradebook.overallCompletionRate : (gradebook.overallCompletionRate ?? 0) * 100)}%` : "--"}
            </Badge>
          </div>
        </div>

        <Separator className="my-4" />

        {gradebook && gradebook.students.length > 0 ? (
          <div
            className="mb-4 flex flex-wrap items-center justify-between gap-3"
            data-testid="gradebook-filter-toolbar"
          >
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-56 max-w-full">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-muted" />
                <Input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索学生姓名（中/英文）..."
                  aria-label="搜索学生姓名"
                  data-testid="gradebook-search-input"
                  className="h-8 pr-7 pl-8 text-xs"
                />
                {searchQuery ? (
                  <button
                    type="button"
                    aria-label="清空搜索关键词"
                    onClick={() => setSearchQuery("")}
                    className="absolute top-1/2 right-2 -translate-y-1/2 rounded-sm p-0.5 text-ink-muted transition-[color,transform] hover:text-ink active:scale-[0.98] motion-reduce:active:scale-100 [[data-motion=reduced]_&]:active:scale-100"
                  >
                    <X className="size-3.5" />
                  </button>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-1" role="group" aria-label="学生状态筛选">
                {GRADEBOOK_STATUS_FILTER_OPTIONS.map((opt) => (
                  <Button
                    key={opt.value}
                    type="button"
                    size="sm"
                    variant={statusFilter === opt.value ? "default" : "outline"}
                    aria-pressed={statusFilter === opt.value}
                    data-testid={`gradebook-filter-${opt.value}`}
                    onClick={() => setStatusFilter(opt.value)}
                    className="min-h-9 px-2.5 text-xs sm:min-h-0 sm:h-7"
                  >
                    {opt.label}
                  </Button>
                ))}
                <Button
                  type="button"
                  size="sm"
                  variant={statusFilter !== "all" || searchQuery.trim().length > 0 ? "default" : "outline"}
                  disabled={visibleStudents.length === 0}
                  data-testid="gradebook-notify-filtered-btn"
                  onClick={() =>
                    setBatchMessageTrigger({
                      condition: "filtered_roster",
                      assignmentId: gradebook.assignments[0]?.id ?? null,
                    })
                  }
                  className="min-h-9 gap-1 px-2.5 text-xs sm:min-h-0 sm:h-7"
                >
                  <Mail className="size-3.5" />
                  <span>通知当前筛选名单</span>
                  {visibleStudents.length > 0 ? (
                    <span className="tabular-nums">({visibleStudents.length})</span>
                  ) : null}
                </Button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted tabular-nums">
              <div
                role="group"
                aria-label="成绩册视图切换"
                data-testid="gradebook-view-mode-switcher"
                className="inline-flex items-center gap-1 rounded-sm border border-line-soft bg-paper-shade/60 p-0.5"
              >
                <Button
                  type="button"
                  size="sm"
                  variant={gradebookViewMode === "cards" ? "default" : "ghost"}
                  aria-pressed={gradebookViewMode === "cards"}
                  data-testid="gradebook-view-mode-cards"
                  onClick={() => setGradebookViewMode("cards")}
                  className="min-h-9 gap-1 px-2.5 text-xs sm:min-h-0 sm:h-7"
                >
                  <LayoutGrid className="size-3.5" />
                  <span>学生卡片</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={gradebookViewMode === "table" ? "default" : "ghost"}
                  aria-pressed={gradebookViewMode === "table"}
                  data-testid="gradebook-view-mode-table"
                  onClick={() => setGradebookViewMode("table")}
                  className="min-h-9 gap-1 px-2.5 text-xs sm:min-h-0 sm:h-7"
                >
                  <Table2 className="size-3.5" />
                  <span>成绩表格</span>
                </Button>
              </div>
              <span
                data-testid="gradebook-filtered-count"
                data-search-pending={isSearchPending ? "true" : undefined}
              >
                当前显示 {visibleStudents.length} / {gradebook.students.length} 名学生
                {isSearchPending ? "（筛选同步中…）" : ""}
              </span>
              {hasActiveFilterOrSort ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  data-testid="gradebook-reset-filters-btn"
                  onClick={handleResetFiltersAndSort}
                  className="min-h-9 gap-1 px-2 text-xs text-ink-you hover:text-ink sm:min-h-0 sm:h-7"
                >
                  <RotateCcw className="size-3" />
                  <span>重置筛选与排序</span>
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}

        {loading ? (
          <WorkbenchSectionSkeleton rows={3} seed="teacher-skeleton-sheet" />
        ) : loadError && !gradebook ? (
          <WorkbenchErrorState
            title="成绩册加载失败"
            error={loadError}
            onRetry={() => {
              if (activeClass?.id) void loadGradebook(activeClass.id);
            }}
            seed="gradebook-error"
            testId="gradebook-error-state"
            retryTestId="gradebook-retry-btn"
          />
        ) : !gradebook || gradebook.students.length === 0 ? (
          <Empty seed="gradebook-empty">
            <EmptyHeader>
              <EmptyMedia doodle="book" size={56} />
              <EmptyTitle>成绩册暂无学生记录</EmptyTitle>
              <EmptyDescription>在班级花名册添加学生并发布作业后，成绩矩阵会自动铺开。</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : visibleStudents.length === 0 ? (
          <Empty seed="gradebook-filtered-empty" data-testid="gradebook-filtered-empty">
            <EmptyHeader>
              <EmptyMedia doodle="book" size={48} />
              <EmptyTitle>没有匹配当前筛选条件的学生</EmptyTitle>
              <EmptyDescription>
                尝试调整姓名关键词或状态筛选条件，或一键恢复查看全班成绩册。
              </EmptyDescription>
              <div className="mt-3">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="gradebook-clear-filters-btn"
                  onClick={handleResetFiltersAndSort}
                >
                  清除筛选
                </Button>
              </div>
            </EmptyHeader>
          </Empty>
        ) : (
          <div
            data-search-pending={isSearchPending ? "true" : undefined}
            className={isSearchPending ? "opacity-75 transition-opacity" : "transition-opacity"}
          >
            {gradebookViewMode === "cards" ? (
              <div
                data-testid="gradebook-mobile-cards"
                className="grid grid-cols-1 gap-3 md:grid-cols-2"
              >
                {visibleStudents.map((stu) => {
                  const displayScore = resolveStudentDisplayScore(
                    stu,
                    rowAssignments,
                    isWeightedConfigured,
                  );
                  const isHighlighted = highlightedStudentId === stu.studentId;
                  return (
                    <div
                      key={stu.studentId}
                      data-testid={`gradebook-student-card-${stu.studentId}`}
                      className={`rounded-sm border p-3.5 shadow-xs ${
                        isHighlighted
                          ? "border-ink-you/60 bg-ink-you/5"
                          : "border-line-soft bg-paper/90"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3 border-b border-line-soft pb-2.5">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate font-hand text-base font-bold text-ink">
                              {stu.displayName}
                            </span>
                            {stu.isOutlier ? (
                              <Badge
                                variant="destructive"
                                disableInk
                                className="gap-0.5 px-1.5 py-0 text-xs tabular-nums"
                              >
                                <AlertTriangle className="size-2.5" />
                                <span>
                                  离群
                                  {typeof stu.zScore === "number"
                                    ? ` Z=${stu.zScore.toFixed(1)}`
                                    : ""}
                                </span>
                              </Badge>
                            ) : null}
                          </div>
                        </div>
                        <div className="shrink-0 text-right tabular-nums">
                          <div className="text-xs text-ink-muted">
                            {isWeightedConfigured ? "加权总评" : "个人均分"}
                          </div>
                          <div className="font-mono text-lg font-bold text-ink">
                            {displayScore.value !== null ? displayScore.value.toFixed(1) : "--"}
                          </div>
                          {displayScore.isWeighted &&
                          typeof stu.equalAverageScore === "number" ? (
                            <div className="text-xs text-ink-muted">
                              算术 {stu.equalAverageScore.toFixed(1)}
                            </div>
                          ) : null}
                        </div>
                      </div>

                      {gradebook.assignments.length === 0 ? (
                        <p className="pt-2.5 text-xs text-ink-muted">暂无作业记录</p>
                      ) : (
                        <div className="mt-2.5 space-y-1.5">
                          {gradebook.assignments.map((asg) => {
                            const cell = stu.scores[asg.id];
                            const hasScore = typeof cell?.score === "number";
                            const isExcused = cell?.status === "excused";
                            const isDraft = Boolean(cell?.isDraftGrade);
                            const scoreLabel = isExcused
                              ? "EX 免考"
                              : hasScore
                                ? `${cell.score} / ${asg.maxScore}`
                                : cell?.status === "submitted"
                                  ? "待批改"
                                  : "未交";
                            return (
                              <button
                                key={asg.id}
                                type="button"
                                disabled={!onOpenGradingCell}
                                onClick={() => {
                                  if (onOpenGradingCell) {
                                    onOpenGradingCell(asg.id, stu.studentId, activeClass?.id);
                                  }
                                }}
                                className="flex min-h-9 w-full items-center justify-between gap-2 rounded-sm border border-line-soft/80 bg-paper-shade/30 px-2.5 py-1.5 text-left transition-colors hover:bg-paper-shade/60 disabled:cursor-default"
                              >
                                <span className="min-w-0 flex-1 truncate text-xs font-medium text-ink">
                                  {asg.titleZh}
                                </span>
                                <span className="flex shrink-0 items-center gap-1.5 font-mono text-xs tabular-nums">
                                  {isDraft ? (
                                    <span className="rounded-sm bg-red/10 px-1 py-0.5 font-sans text-xs text-red">
                                      草稿
                                    </span>
                                  ) : null}
                                  <span
                                    className={
                                      isExcused
                                        ? "font-semibold text-ink-muted"
                                        : hasScore
                                          ? "font-bold text-ink"
                                          : "text-ink-muted"
                                    }
                                  >
                                    {scoreLabel}
                                  </span>
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
            <ScrollCueContainer
              direction="horizontal"
              controlsPlacement="top"
              showHorizontalHint
              hintLabel="左右切换作业列"
              viewportRef={tableViewportRef}
            >
              <Table data-testid="teacher-gradebook-table" aria-busy={isSearchPending}>
              <TableHeader>
                <TableRow>
                  <TableHead
                    className="sticky left-0 z-10 min-w-24 bg-paper font-bold sm:min-w-32"
                    aria-sort={
                      sortState?.key.kind === "name"
                        ? sortState.direction === "asc"
                          ? "ascending"
                          : "descending"
                        : "none"
                    }
                  >
                    <button
                      type="button"
                      data-testid="gradebook-sort-name"
                      onClick={() => handleToggleColumnSort({ kind: "name" })}
                      className="inline-flex items-center gap-1 text-left font-bold text-ink transition-[color,transform] hover:text-ink-you active:scale-[0.98] motion-reduce:active:scale-100 [[data-motion=reduced]_&]:active:scale-100"
                    >
                      <span>学生姓名</span>
                      {sortState?.key.kind === "name" ? (
                        sortState.direction === "asc" ? (
                          <ArrowUp className="size-3.5 text-ink-you" />
                        ) : (
                          <ArrowDown className="size-3.5 text-ink-you" />
                        )
                      ) : (
                        <ArrowUpDown className="size-3 text-ink-muted" />
                      )}
                    </button>
                  </TableHead>
                  {gradebook.assignments.map((asg) => {
                    const isSortedCol =
                      sortState?.key.kind === "assignment" && sortState.key.assignmentId === asg.id;
                    const draftCount = asg.draftGradedCount ?? 0;
                    return (
                      <TableHead
                        key={asg.id}
                        className="min-w-36 text-center"
                        aria-sort={
                          isSortedCol
                            ? sortState.direction === "asc"
                              ? "ascending"
                              : "descending"
                            : "none"
                        }
                      >
                        <div className="flex items-center justify-center gap-1">
                          <button
                            type="button"
                            data-testid={`gradebook-sort-asg-${asg.id}`}
                            onClick={() =>
                              handleToggleColumnSort({ kind: "assignment", assignmentId: asg.id })
                            }
                            className="inline-flex max-w-28 items-center gap-1 truncate font-hand text-xs font-bold text-ink transition-[color,transform] hover:text-ink-you active:scale-[0.98] motion-reduce:active:scale-100 [[data-motion=reduced]_&]:active:scale-100"
                            title={`点击按《${asg.titleZh}》成绩排序`}
                          >
                            <span className="truncate">{asg.titleZh}</span>
                            {isSortedCol ? (
                              sortState.direction === "asc" ? (
                                <ArrowUp className="size-3 shrink-0 text-ink-you" />
                              ) : (
                                <ArrowDown className="size-3 shrink-0 text-ink-you" />
                              )
                            ) : (
                              <ArrowUpDown className="size-3 shrink-0 text-ink-muted" />
                            )}
                          </button>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                disableInk
                                data-testid={`gradebook-col-menu-${asg.id}`}
                                aria-label={`作业《${asg.titleZh}》列操作菜单`}
                                className="size-6 shrink-0 rounded-sm p-0.5 text-ink-muted hover:bg-paper-shade hover:text-ink"
                              >
                                <MoreVertical className="size-3.5" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-48">
                              <DropdownMenuLabel className="truncate text-xs">
                                {asg.titleZh}
                              </DropdownMenuLabel>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                onSelect={() =>
                                  handleSetColumnSort(
                                    { kind: "assignment", assignmentId: asg.id },
                                    "asc",
                                  )
                                }
                              >
                                <ArrowUp className="size-3.5" />
                                <span>按本列成绩升序</span>
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onSelect={() =>
                                  handleSetColumnSort(
                                    { kind: "assignment", assignmentId: asg.id },
                                    "desc",
                                  )
                                }
                              >
                                <ArrowDown className="size-3.5" />
                                <span>按本列成绩降序</span>
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                data-testid={`gradebook-batch-fill-${asg.id}`}
                                onSelect={() => openBatchGradeDialog(asg, "fill_default")}
                              >
                                <span>未交批量赋默认分...</span>
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                data-testid={`gradebook-batch-zero-${asg.id}`}
                                onSelect={() => openBatchGradeDialog(asg, "zero_missing_overdue")}
                              >
                                <span>未交批量记 0 分...</span>
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                data-testid={`gradebook-batch-excuse-${asg.id}`}
                                onSelect={() => openBatchGradeDialog(asg, "excuse_missing")}
                              >
                                <span>未交批量免考 EX...</span>
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                data-testid={`gradebook-notify-col-${asg.id}`}
                                onSelect={() =>
                                  setBatchMessageTrigger({
                                    condition: "missing",
                                    assignmentId: asg.id,
                                  })
                                }
                              >
                                <Mail className="size-3.5" />
                                <span>按条件通知学生/家长...</span>
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                disabled={draftCount <= 0}
                                data-testid={`gradebook-release-col-${asg.id}`}
                                onSelect={() => setSingleReleaseTarget(asg)}
                              >
                                <Send className="size-3.5" />
                                <span>
                                  发布本列草稿成绩{draftCount > 0 ? ` (${draftCount})` : "（无草稿）"}
                                </span>
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                        <div className="text-xs tabular-nums text-ink-muted">
                          满分 {asg.maxScore} · 均分{" "}
                          {asg.averageScore != null ? asg.averageScore.toFixed(1) : "--"}
                          {draftCount > 0 ? (
                            <span className="ml-1 text-red">· 草稿 {draftCount}</span>
                          ) : null}
                        </div>
                      </TableHead>
                    );
                  })}
                  <TableHead
                    className="min-w-24 border-l border-line-soft bg-paper text-right font-bold sm:sticky sm:right-0 sm:z-10 sm:shadow-[-4px_0_8px_-6px_rgba(42,36,32,0.18)]"
                    data-testid="gradebook-total-header"
                    aria-sort={
                      sortState?.key.kind === "total"
                        ? sortState.direction === "asc"
                          ? "ascending"
                          : "descending"
                        : "none"
                    }
                  >
                    <button
                      type="button"
                      data-testid="gradebook-sort-total"
                      onClick={() => handleToggleColumnSort({ kind: "total" })}
                      className="inline-flex items-center justify-end gap-1 font-bold text-ink transition-[color,transform] hover:text-ink-you active:scale-[0.98] motion-reduce:active:scale-100 [[data-motion=reduced]_&]:active:scale-100"
                    >
                      <span>{isWeightedConfigured ? "加权总评" : "个人均分"}</span>
                      {sortState?.key.kind === "total" ? (
                        sortState.direction === "asc" ? (
                          <ArrowUp className="size-3.5 text-ink-you" />
                        ) : (
                          <ArrowDown className="size-3.5 text-ink-you" />
                        )
                      ) : (
                        <ArrowUpDown className="size-3 text-ink-muted" />
                      )}
                    </button>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleStudents.map((stu) => (
                  <GradebookRow
                    key={stu.studentId}
                    student={stu}
                    assignments={rowAssignments}
                    activeClassId={activeClass?.id}
                    focusedAssignmentId={
                      focusedCellCoords?.studentId === stu.studentId
                        ? focusedCellCoords.assignmentId
                        : null
                    }
                    activeEditingAssignmentId={
                      editingCellCoords?.studentId === stu.studentId
                        ? editingCellCoords.assignmentId
                        : null
                    }
                    editSeedValue={
                      editingCellCoords?.studentId === stu.studentId ? editSeedValue : null
                    }
                    savingAssignmentMap={savingByStudentMap.get(stu.studentId)}
                    heatmapMode={heatmapMode}
                    useWeightedTotal={isWeightedConfigured}
                    isHighlighted={highlightedStudentId === stu.studentId}
                    onFocusCell={handleFocusCell}
                    onMoveFocus={handleMoveFocus}
                    onStartEdit={handleStartCellEdit}
                    onCancelEdit={handleCancelCellEdit}
                    onCommitEdit={commitCellEdit}
                    onOpenGradingCell={onOpenGradingCell}
                    onOpenExtensionCell={(assignmentId, studentId) =>
                      setExtensionDialogTarget({ assignmentId, studentId })
                    }
                  />
                ))}
              </TableBody>
            </Table>
          </ScrollCueContainer>
            )}
          </div>
        )}
      </section>

      {/* 成绩分布纸墨图表 + 薄弱知识点分析卡 */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <GradebookDistributionCard
            distributionData={distributionData}
            statistics={gradebook?.statistics}
          />
        </div>

        <div className="lg:col-span-5">
          <IndexCard seed="gradebook-weak-card" rules="none" hole className="h-full">
            <IndexCardHeader>
              <IndexCardTitle className="font-hand text-lg font-bold text-ink">
                薄弱知识点排查卡
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="space-y-3">
              {gradebook?.weakPoints && gradebook.weakPoints.length > 0 ? (
                gradebook.weakPoints.slice(0, 5).map((wp) => (
                  <div
                    key={wp.assignmentId}
                    className="flex items-center justify-between gap-2 border-b border-line-soft pb-2"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-hand text-sm font-bold text-ink">
                        {wp.titleZh}
                      </p>
                      <p className="text-xs text-ink-muted tabular-nums">
                        均分 {Math.round(wp.averagePercent)}%
                        {wp.knowledgeGaps?.length ? ` · ${wp.knowledgeGaps.slice(0, 2).join("、")}` : ""}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Tally
                        count={Math.max(1, Math.min(15, wp.belowThresholdCount ?? 3))}
                        size="sm"
                        tone="red"
                        seed={`wp-${wp.assignmentId}`}
                      />
                      {onStartRemediationLesson ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          data-testid={`gradebook-remediate-${wp.assignmentId}`}
                          onClick={() => handleStartWeakPointRemediation(wp)}
                          className="h-7 gap-1 px-2 text-xs"
                        >
                          <BookOpen className="size-3" />
                          <span>补救备课</span>
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ))
              ) : (
                <p className="text-sm text-ink-muted">
                  当前班级的薄弱知识点会在作业批改沉淀后自动汇总呈现。
                </p>
              )}
            </IndexCardContent>
          </IndexCard>
        </div>
      </div>

      {/* 一键发布草稿成绩 AlertDialog */}
      <AlertDialog open={releaseDialogOpen} onOpenChange={setReleaseDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认发布全部草稿成绩？</AlertDialogTitle>
            <AlertDialogDescription>
              发布后，成绩册中标记为「草稿」的分数将立即对学生和家长端可见。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleReleaseAllDrafts()}>
              确认发布
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 单列发布草稿成绩 AlertDialog */}
      <AlertDialog
        open={Boolean(singleReleaseTarget)}
        onOpenChange={(open) => {
          if (!open && !singleReleasing) setSingleReleaseTarget(null);
        }}
      >
        <AlertDialogContent data-testid="gradebook-single-release-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>
              确认发布《{singleReleaseTarget?.titleZh ?? ""}》草稿成绩？
            </AlertDialogTitle>
            <AlertDialogDescription>
              仅发布该作业列的 {singleReleaseTarget?.draftGradedCount ?? 0} 条草稿成绩，使其对学生和家长可见，不会影响其他作业列的草稿状态。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={singleReleasing}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={singleReleasing}
              onClick={() => void handleReleaseSingleColumn()}
            >
              {singleReleasing ? "发布中..." : "确认发布本列"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 作业列级批量评分二次确认 Dialog */}
      <Dialog
        open={Boolean(batchDialogTarget)}
        onOpenChange={(open) => {
          if (!open && !batchSubmitting) setBatchDialogTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md" data-testid="gradebook-batch-dialog">
          <DialogHeader>
            <DialogTitle>
              {batchDialogTarget ? BATCH_GRADE_MODE_META[batchDialogTarget.mode].title : "批量评分"}
            </DialogTitle>
            <DialogDescription>
              {batchDialogTarget
                ? `目标作业：《${batchDialogTarget.assignment.titleZh}》（满分 ${batchDialogTarget.assignment.maxScore} 分）。${BATCH_GRADE_MODE_META[batchDialogTarget.mode].description}`
                : ""}
            </DialogDescription>
          </DialogHeader>

          {batchDialogTarget ? (
            <div className="space-y-4 py-1">
              {batchDialogTarget.mode === "fill_default" ? (
                <div className="space-y-1.5">
                  <Label htmlFor="gradebook-batch-score" className="text-xs font-bold text-ink">
                    默认分值（0 ~ {batchDialogTarget.assignment.maxScore} 分）
                  </Label>
                  <Input
                    id="gradebook-batch-score"
                    type="number"
                    min={0}
                    max={batchDialogTarget.assignment.maxScore}
                    step="0.5"
                    data-testid="gradebook-batch-score-input"
                    value={batchDefaultScore}
                    onChange={(e) => setBatchDefaultScore(e.target.value)}
                    placeholder={`请输入 0 ~ ${batchDialogTarget.assignment.maxScore} 之间的分数`}
                    className="font-mono text-sm tabular-nums"
                  />
                </div>
              ) : null}

              <div className="space-y-2.5 rounded-sm border border-line-soft bg-paper-soft/60 p-3">
                <div className="text-xs font-bold text-ink">覆盖保护选项（默认均不覆盖已有记录）</div>
                <label className="flex cursor-pointer items-center gap-2 text-xs text-ink">
                  <Checkbox
                    id="gradebook-batch-overwrite-graded"
                    checked={batchOverwriteGraded}
                    onCheckedChange={(checked) => setBatchOverwriteGraded(Boolean(checked))}
                    data-testid="gradebook-batch-overwrite-graded"
                  />
                  <span>同时覆盖已有成绩记录</span>
                </label>
                {batchDialogTarget.mode !== "excuse_missing" ? (
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-ink">
                    <Checkbox
                      id="gradebook-batch-overwrite-excused"
                      checked={batchOverwriteExcused}
                      onCheckedChange={(checked) => setBatchOverwriteExcused(Boolean(checked))}
                      data-testid="gradebook-batch-overwrite-excused"
                    />
                    <span>同时覆盖已免考 (EX) 记录</span>
                  </label>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="gradebook-batch-note" className="text-xs font-bold text-ink">
                  操作备注（可选）
                </Label>
                <Input
                  id="gradebook-batch-note"
                  type="text"
                  data-testid="gradebook-batch-note-input"
                  value={batchGradeNote}
                  onChange={(e) => setBatchGradeNote(e.target.value)}
                  placeholder="例如：期中前未交统一补录"
                  className="text-xs"
                />
              </div>
            </div>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={batchSubmitting}
              onClick={() => setBatchDialogTarget(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              disabled={batchSubmitting}
              data-testid="gradebook-batch-confirm-btn"
              onClick={() => void handleSubmitBatchGrade()}
            >
              {batchSubmitting
                ? "处理中..."
                : batchDialogTarget
                  ? BATCH_GRADE_MODE_META[batchDialogTarget.mode].confirmLabel
                  : "确认"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* CSV 导入 Dialog */}
      <Dialog open={csvOpen} onOpenChange={setCsvOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>CSV 批量导入成绩</DialogTitle>
            <DialogDescription>粘贴 CSV 文本（首行为列名：学生姓名, 作业名称），先预览校验再确认写入。</DialogDescription>
          </DialogHeader>
          <Textarea
            rows={6}
            value={csvText}
            onChange={(e) => {
              setCsvText(e.target.value);
              setCsvPreviewCount(null);
            }}
            placeholder={"学生姓名,二次函数顶点式练习\n林星辰,94\n周子墨,88"}
          />
          {csvPreviewCount !== null ? (
            <p className="text-xs font-bold text-green">预检通过：共识别 {csvPreviewCount} 条成绩记录。</p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={csvBusy} onClick={() => void handleCsvPreview()}>
              预检 CSV
            </Button>
            <Button type="button" disabled={csvBusy || !csvText.trim()} onClick={() => void handleCsvCommit()}>
              确认导入
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {activeClass?.id && gradebook && batchMessageDialogMounted && retainedBatchMessageTrigger ? (
        <Suspense fallback={null}>
          <LazyGradebookBatchMessageDialog
            open={batchMessageDialogOpen}
            onOpenChange={(nextOpen) => {
              if (!nextOpen) {
                setBatchMessageTrigger(null);
              }
            }}
            classId={activeClass.id}
            className={gradebook.className || activeClass.className}
            assignments={gradebook.assignments}
            allStudents={gradebook.students}
            filteredStudents={visibleStudents}
            activeStatusFilter={statusFilter}
            initialCondition={retainedBatchMessageTrigger.condition}
            initialAssignmentId={retainedBatchMessageTrigger.assignmentId}
          />
        </Suspense>
      ) : null}

      {activeClass?.id && gradebook && extensionDialogMounted && retainedExtensionDialogTarget ? (
        <Suspense fallback={null}>
          <LazyAssignmentExtensionsDialog
            open={extensionDialogOpen}
            onOpenChange={(nextOpen) => {
              if (!nextOpen) setExtensionDialogTarget(null);
            }}
            assignment={(() => {
              const asg = gradebook.assignments.find(
                (item) => item.id === retainedExtensionDialogTarget.assignmentId,
              );
              return asg
                ? {
                    id: asg.id,
                    titleZh: asg.titleZh,
                    titleEn: asg.titleEn,
                    dueAt: asg.dueAt,
                  }
                : null;
            })()}
            students={gradebook.students.map((stu) => {
              const c = stu.scores?.[retainedExtensionDialogTarget.assignmentId];
              return {
                studentId: stu.studentId,
                studentNo: stu.studentNo,
                displayName: stu.displayName,
                displayNameEn: stu.displayNameEn,
                submissionStatus: c?.status,
                isLate: c?.isLate,
                latePenaltyApplied: c?.latePenaltyApplied,
                score: c?.score ?? null,
              };
            })}
            initialSelectedStudentId={retainedExtensionDialogTarget.studentId}
            onChanged={() => {
              void loadGradebook(activeClass.id, { silent: true });
            }}
          />
        </Suspense>
      ) : null}

      {activeClass?.id && reportCardDrawerMounted ? (
        <Suspense
          fallback={
            <div
              className="rounded-sm border border-line bg-paper p-5 text-xs text-ink-muted"
              data-testid="term-report-card-drawer-fallback"
            >
              正在加载学期报告单模块...
            </div>
          }
        >
          <LazyTermReportCardDrawer
            open={reportCardDrawerActive}
            onOpenChange={setReportCardDrawerOpen}
            classId={activeClass.id}
            className={gradebook?.className ?? activeClass.className}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
