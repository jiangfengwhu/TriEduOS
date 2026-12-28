import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Download,
  FileCheck2,
  FilePenLine,
  Flame,
  Loader2,
  Send,
  SlidersHorizontal,
  Upload,
} from "lucide-react";
import type {
  AssignmentCategory,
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
  commitGradebookCsvImportApi,
  fetchClassGradebook,
  fetchClassGradebookWeightsApi,
  isOfflineQueuedError,
  previewGradebookCsvImportApi,
  releaseAssignmentGrades,
  updateClassGradebookWeightsApi,
  upsertGradebookCellApi,
} from "@/api";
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
import { BarChart, ChartContainer, type ChartConfig } from "@/components/ui/chart";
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
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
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
import {
  LooseleafSectionSkeleton,
  useSandboxWriteGuard,
  type TeacherTabId,
} from "./shared";
import {
  useTeacherViewAssistantContext,
  type TeacherViewAssistantContextInput,
} from "./useTeacherViewAssistantContext";
import { TermReportCardDrawer } from "./TermReportCardDrawer";

import type { PendingAgentPrefill } from "@/lib/agent-store";
import { useAgentWorkspaceRefresh } from "@/lib/use-agent-workspace-refresh";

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

const CHART_CONFIG: ChartConfig = {
  count: { label: "人数", color: "var(--ll-ink-you)" },
};

interface GradebookCellProps {
  studentId: string;
  studentName: string;
  assignmentId: string;
  assignmentTitleZh: string;
  cell: GradebookCellSnapshot | undefined;
  heatmapClassName?: string;
  isSaving: boolean;
  isEditing: boolean;
  activeClassId?: string;
  onStartEdit: (cellKey: string) => void;
  onCancelEdit: () => void;
  onCommitEdit: (studentId: string, assignmentId: string, raw: string) => Promise<void>;
  onOpenGradingCell?: (assignmentId: string, studentId: string, classId?: string) => void;
}

const GradebookCell = memo(function GradebookCell({
  studentId,
  studentName,
  assignmentId,
  assignmentTitleZh,
  cell,
  heatmapClassName,
  isSaving,
  isEditing,
  activeClassId,
  onStartEdit,
  onCancelEdit,
  onCommitEdit,
  onOpenGradingCell,
}: GradebookCellProps) {
  const cellKey = makeGradebookCellKey(studentId, assignmentId);
  const [draftValue, setDraftValue] = useState("");
  const skipBlurCommitRef = useRef(false);

  const getInitialDraftValue = useCallback(() => {
    if (cell?.status === "excused") return "EX";
    if (cell?.score !== null && cell?.score !== undefined) return String(cell.score);
    return "";
  }, [cell?.score, cell?.status]);

  useEffect(() => {
    if (isEditing) {
      skipBlurCommitRef.current = false;
      setDraftValue(getInitialDraftValue());
    }
  }, [isEditing, getInitialDraftValue]);

  return (
    <TableCell
      data-cell-key={cellKey}
      data-saving={isSaving ? "true" : undefined}
      className={`text-center tabular-nums transition-colors ${heatmapClassName ?? ""}`}
    >
      {isEditing ? (
        <Input
          autoFocus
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
              void onCommitEdit(studentId, assignmentId, draftValue);
            } else if (e.key === "Escape") {
              e.preventDefault();
              skipBlurCommitRef.current = true;
              onCancelEdit();
            }
          }}
          className="mx-auto h-7 w-16 text-center font-mono text-xs tabular-nums"
        />
      ) : (
        <div className="inline-flex items-center justify-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            aria-busy={isSaving}
            onClick={() => {
              skipBlurCommitRef.current = false;
              setDraftValue(getInitialDraftValue());
              onStartEdit(cellKey);
            }}
            className={`h-auto min-w-12 justify-center gap-1 rounded-sm px-2 py-1 font-sans text-sm font-normal hover:bg-paper-shade ${
              isSaving ? "opacity-80" : ""
            }`}
          >
            {cell?.status === "not_assigned" ? (
              <span className="text-xs text-ink-muted">未布置</span>
            ) : cell?.status === "excused" ? (
              <Stamp
                text="EX"
                shape="rect"
                ink="ink-you"
                w={36}
                h={20}
                seed={`ex-${studentId}-${assignmentId}`}
              />
            ) : cell?.status === "returned" ? (
              <Badge
                variant="destructive"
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
                  <Stamp
                    text="草稿"
                    shape="rect"
                    ink="red"
                    w={38}
                    h={18}
                    seed={`dr-${studentId}-${assignmentId}`}
                  />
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
            {isSaving ? (
              <Loader2 className="size-3 animate-spin text-ink-muted" aria-label="单元格保存中" />
            ) : null}
          </Button>
          {onOpenGradingCell ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              title="查看并红笔批改该生答卷"
              aria-label={`查看 ${studentName} 的《${assignmentTitleZh}》批改卷面`}
              data-testid={`gradebook-open-paper-${studentId}-${assignmentId}`}
              onClick={() => onOpenGradingCell(assignmentId, studentId, activeClassId)}
              className="size-7 rounded-sm p-1 text-ink-muted hover:bg-paper-shade hover:text-red"
            >
              <FilePenLine className="size-3.5" />
            </Button>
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
  activeEditingAssignmentId: string | null;
  savingAssignmentMap?: Record<string, boolean>;
  heatmapMode: boolean;
  useWeightedTotal: boolean;
  onStartEdit: (cellKey: string) => void;
  onCancelEdit: () => void;
  onCommitEdit: (studentId: string, assignmentId: string, raw: string) => Promise<void>;
  onOpenGradingCell?: (assignmentId: string, studentId: string, classId?: string) => void;
}

const GradebookRow = memo(function GradebookRow({
  student,
  assignments,
  activeClassId,
  activeEditingAssignmentId,
  savingAssignmentMap,
  heatmapMode,
  useWeightedTotal,
  onStartEdit,
  onCancelEdit,
  onCommitEdit,
  onOpenGradingCell,
}: GradebookRowProps) {
  const displayScore = useMemo(
    () => resolveStudentDisplayScore(student, assignments, useWeightedTotal),
    [assignments, student, useWeightedTotal],
  );

  return (
    <TableRow data-outlier={student.isOutlier ? "true" : undefined}>
      <TableCell className="sticky left-0 z-10 bg-paper font-hand font-bold text-ink">
        <div className="flex flex-wrap items-center gap-1.5">
          <span>{student.displayName}</span>
          {student.isOutlier ? (
            <Badge
              variant="destructive"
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
          isEditing={activeEditingAssignmentId === asg.id}
          activeClassId={activeClassId}
          onStartEdit={onStartEdit}
          onCancelEdit={onCancelEdit}
          onCommitEdit={onCommitEdit}
          onOpenGradingCell={onOpenGradingCell}
        />
      ))}
      <TableCell
        className="text-right font-mono font-bold tabular-nums text-ink"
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
    <IndexCard seed="gradebook-dist-card" hole className="h-full">
      <IndexCardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <IndexCardTitle className="font-hand text-lg font-bold text-ink">
            班级成绩分布纸墨图
          </IndexCardTitle>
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
        </div>
      </IndexCardHeader>
      <IndexCardContent>
        <ChartContainer config={CHART_CONFIG} className="h-56 w-full">
          <BarChart
            data={distributionData}
            xKey="band"
            series={["count"]}
            integerAxis
            showValues
            showGrid
            label="班级成绩分数段分布"
          />
        </ChartContainer>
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
}: TeacherGradebookViewProps) {
  const { guardWrite } = useSandboxWriteGuard();
  const activeClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? classes[0] ?? null,
    [classes, selectedClassId],
  );

  const [gradebook, setGradebook] = useState<GradebookResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [savingCellKey, setSavingCellKey] = useState<string | null>(null);
  const [savingCellKeys, setSavingCellKeys] = useState<Record<string, boolean>>({});
  const [activeCellKey, setActiveCellKey] = useState<string | null>(null);

  const gradebookRef = useRef<GradebookResponse | null>(null);
  const loadSeqRef = useRef(0);
  const inFlightCellsRef = useRef<Set<string>>(new Set());
  const pendingOptimisticCellsRef = useRef<
    Map<string, { classId: string; studentId: string; assignmentId: string; cell: GradebookCellSnapshot }>
  >(new Map());
  const releaseAbortRef = useRef<AbortController | null>(null);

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

  const loadGradebook = useCallback(async (classId: string, options?: LoadGradebookOptions) => {
    if (!classId) return;
    const reqSeq = ++loadSeqRef.current;
    const showLoading = shouldShowFullGradebookLoading(gradebookRef.current, classId, options);
    if (showLoading) {
      setLoading(true);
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
      gradebookRef.current = merged;
      setGradebook(merged);
    } catch {
      if (reqSeq !== loadSeqRef.current) return;
      if (!options?.silent && (!gradebookRef.current || gradebookRef.current.classId !== classId)) {
        gradebookRef.current = null;
        setGradebook(null);
      }
    } finally {
      if (showLoading && reqSeq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (activeClass?.id) {
      setActiveCellKey(null);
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
    return map;
  }, [savingCellKey, savingCellKeys]);

  const activeCellCoords = useMemo(() => {
    if (!activeCellKey) return null;
    const sepIdx = activeCellKey.indexOf(":");
    if (sepIdx <= 0) return null;
    return {
      studentId: activeCellKey.slice(0, sepIdx),
      assignmentId: activeCellKey.slice(sepIdx + 1),
    };
  }, [activeCellKey]);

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

  const handleStartCellEdit = useCallback((cellKey: string) => {
    setActiveCellKey(cellKey);
  }, []);

  const handleCancelCellEdit = useCallback(() => {
    setActiveCellKey(null);
  }, []);

  const commitCellEdit = useCallback(
    async (studentId: string, assignmentId: string, raw: string) => {
      setActiveCellKey(null);
      if (!activeClass || !gradebookRef.current) return;
      const trimmed = raw.trim().toUpperCase();
      if (!trimmed) return;
      const cellKey = makeGradebookCellKey(studentId, assignmentId);
      if (inFlightCellsRef.current.has(cellKey)) return;
      if (!guardWrite("修改成绩册单元格")) return;

      await executeOptimisticGradebookCellCommit({
        classId: activeClass.id,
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
        onSilentRefresh: (classId) => loadGradebook(classId, { silent: true }),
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
    [activeClass, guardWrite, loadGradebook, updateGradebookState],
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

  const handleExportCsv = () => {
    if (!gradebook) return;
    const headers = ["学生姓名", ...gradebook.assignments.map((a) => a.titleZh)];
    const rows = gradebook.students.map((stu) => [
      stu.displayName,
      ...gradebook.assignments.map((a) => formatGradebookCellCsvValue(stu.scores[a.id])),
    ]);
    const csv = [headers, ...rows].map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${gradebook.className}-教务成绩册.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("已导出教务成绩册 CSV");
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
      await loadGradebook(activeClass.id, { silent: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "导入失败");
    } finally {
      setCsvBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant={heatmapMode ? "default" : "outline"}
          data-testid="gradebook-heatmap-toggle"
          onClick={() => setHeatmapMode((prev) => !prev)}
        >
          <Flame className="size-4" />
          <span>{heatmapMode ? "关闭热力图" : "热力图视图"}</span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="gradebook-weights-trigger"
          onClick={() => void openWeightsDrawer()}
        >
          <SlidersHorizontal className="size-4" />
          <span>权重配置{isWeightedConfigured ? "（已启用）" : ""}</span>
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={() => setCsvOpen(true)}>
          <Upload className="size-4" />
          <span>CSV 导入</span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="gradebook-term-report-cards-trigger"
          disabled={!activeClass?.id}
          onClick={() => setReportCardDrawerOpen(true)}
        >
          <FileCheck2 className="size-4" />
          <span>学期报告单</span>
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={handleExportCsv}>
          <Download className="size-4" />
          <span>导出成绩册</span>
        </Button>
        <Button type="button" size="sm" onClick={() => setReleaseDialogOpen(true)}>
          <Send className="size-4" />
          <span>一键发布草稿成绩</span>
        </Button>
      </div>

      {/* 教务账本主纸页 + 粘性首列成绩矩阵 */}
      <Paper stock="ledger" rules="ledger" seed="gradebook-ledger" className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-hand text-2xl font-bold text-ink">
              {gradebook?.className ?? activeClass?.className ?? "班级"} · 纸质教务成绩册
            </h2>
            <p className="text-xs text-ink-muted">
              点击任意单元格直接录分（输入 EX 标记免考，Enter 保存）；支持键盘导航与草稿成绩统一发布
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

        {loading ? (
          <LooseleafSectionSkeleton rows={3} />
        ) : !gradebook || gradebook.students.length === 0 ? (
          <Empty seed="gradebook-empty">
            <EmptyHeader>
              <EmptyMedia doodle="book" size={56} />
              <EmptyTitle>成绩册暂无学生记录</EmptyTitle>
              <EmptyDescription>在班级花名册添加学生并发布作业后，成绩矩阵会自动铺开。</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ScrollCueContainer
            direction="horizontal"
            controlsPlacement="top"
            showHorizontalHint
            hintLabel="左右切换作业列"
          >
            <Table data-testid="teacher-gradebook-table">
              <TableHeader>
                <TableRow>
                  <TableHead className="sticky left-0 z-10 min-w-32 bg-paper font-bold">
                    学生姓名
                  </TableHead>
                  {gradebook.assignments.map((asg) => (
                    <TableHead key={asg.id} className="min-w-32 text-center">
                      <div className="font-hand text-xs font-bold text-ink">{asg.titleZh}</div>
                      <div className="text-xs tabular-nums text-ink-muted">
                        满分 {asg.maxScore} · 均分 {asg.averageScore != null ? asg.averageScore.toFixed(1) : "--"}
                      </div>
                    </TableHead>
                  ))}
                  <TableHead className="min-w-24 text-right font-bold">
                    {isWeightedConfigured ? "加权总评" : "个人均分"}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {gradebook.students.map((stu) => (
                  <GradebookRow
                    key={stu.studentId}
                    student={stu}
                    assignments={gradebook.assignments}
                    activeClassId={activeClass?.id}
                    activeEditingAssignmentId={
                      activeCellCoords?.studentId === stu.studentId
                        ? activeCellCoords.assignmentId
                        : null
                    }
                    savingAssignmentMap={savingByStudentMap.get(stu.studentId)}
                    heatmapMode={heatmapMode}
                    useWeightedTotal={isWeightedConfigured}
                    onStartEdit={handleStartCellEdit}
                    onCancelEdit={handleCancelCellEdit}
                    onCommitEdit={commitCellEdit}
                    onOpenGradingCell={onOpenGradingCell}
                  />
                ))}
              </TableBody>
            </Table>
          </ScrollCueContainer>
        )}
      </Paper>

      {/* 成绩分布纸墨图表 + 薄弱知识点分析卡 */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <GradebookDistributionCard
            distributionData={distributionData}
            statistics={gradebook?.statistics}
          />
        </div>

        <div className="lg:col-span-5">
          <IndexCard seed="gradebook-weak-card" hole className="h-full">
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

      {/* 加权总评权重配置抽屉 */}
      <Sheet open={weightsSheetOpen} onOpenChange={setWeightsSheetOpen}>
        <SheetContent
          side="right"
          className="flex w-full flex-col gap-4 overflow-y-auto sm:max-w-md"
          data-testid="gradebook-weights-sheet"
        >
          <SheetHeader>
            <SheetTitle className="flex items-center gap-2 font-hand text-xl font-bold text-ink">
              <SlidersHorizontal className="size-5 text-ink-you" />
              <span>成绩册加权总评配置</span>
            </SheetTitle>
            <SheetDescription>
              按作业、测验、期中、期末与课堂参与设置权重（总和须为 100%），保存后立即重新计算学生加权总评。
            </SheetDescription>
          </SheetHeader>

          {loadingWeights ? (
            <div className="flex items-center justify-center gap-2 py-8 text-sm text-ink-muted">
              <Loader2 className="size-4 animate-spin" />
              <span>正在读取班级权重配置...</span>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="space-y-3">
                {GRADEBOOK_CATEGORY_META.map((cat) => (
                  <div
                    key={cat.key}
                    className="grid grid-cols-12 items-center gap-2 rounded-sm border border-line-soft bg-paper-soft/60 p-2.5"
                  >
                    <Label htmlFor={`weight-${cat.key}`} className="col-span-4 text-xs font-bold text-ink">
                      {cat.label}
                    </Label>
                    <div className="col-span-4 flex items-center gap-1">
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
                        className="h-8 text-right font-mono text-xs tabular-nums"
                      />
                      <span className="text-xs text-ink-muted">%</span>
                    </div>
                    <div className="col-span-4 flex items-center justify-end gap-1">
                      <span className="text-xs text-ink-muted">去最低</span>
                      <Input
                        type="number"
                        min={0}
                        max={5}
                        value={dropLowestRules[cat.key] ?? 0}
                        onChange={(e) =>
                          setDropLowestRules((prev) => ({
                            ...prev,
                            [cat.key]: Math.max(0, Math.min(5, Number(e.target.value) || 0)),
                          }))
                        }
                        className="h-8 w-14 text-right font-mono text-xs tabular-nums"
                      />
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-between rounded-sm border border-line-soft px-3 py-2 text-xs">
                <span className="font-bold text-ink">当前权重总和</span>
                <Badge
                  variant={Math.abs(totalWeightPercent - 100) <= 0.01 ? "secondary" : "destructive"}
                  className="tabular-nums"
                >
                  {totalWeightPercent.toFixed(1)}%
                </Badge>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-bold text-ink">缺失分类成绩策略</Label>
                <Select
                  value={missingCategoryPolicy}
                  onValueChange={(v) => setMissingCategoryPolicy(v as GradebookWeightMissingPolicy)}
                >
                  <SelectTrigger data-testid="gradebook-weight-policy-select">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="normalize">按已有分类等比例归一化（推荐）</SelectItem>
                    <SelectItem value="zero">缺失分类按 0 分计入总评</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}

          <SheetFooter className="mt-auto pt-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => setWeightsSheetOpen(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              disabled={savingWeights || loadingWeights}
              data-testid="gradebook-weights-save-btn"
              onClick={() => void handleSaveWeights()}
            >
              {savingWeights ? "保存中..." : "保存权重并刷新总评"}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      {activeClass?.id ? (
        <TermReportCardDrawer
          open={reportCardDrawerOpen}
          onOpenChange={setReportCardDrawerOpen}
          classId={activeClass.id}
          className={gradebook?.className ?? activeClass.className}
        />
      ) : null}
    </div>
  );
}
