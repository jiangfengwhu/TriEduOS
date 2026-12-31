import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  Calendar,
  CheckCircle2,
  ClipboardList,
  Clock,
  FileEdit,
  Layers,
  RefreshCw,
} from "lucide-react";
import type {
  LessonPlanPacingChapterItem,
  LessonPlanPacingResponse,
  LessonPlanPacingStatus,
  SchoolClassSummary,
  TextbookSummary,
} from "@shared/types";
import { createLessonPlan, getLessonPlanPacing, updateLessonPlan } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "@/components/ui/sonner";
import { computePacingMetrics, selectDefaultTextbookForClass } from "@/lib/lesson-prep-utils";

export interface TeacherLessonPacingPanelProps {
  activeClass: SchoolClassSummary | null;
  availableTextbooks: TextbookSummary[];
  selectedTextbookId: string;
  onSelectTextbookId: (textbookId: string) => void;
  guardWrite: (actionName: string) => boolean;
  onPrepChapter: (chapter: LessonPlanPacingChapterItem, textbook: TextbookSummary | null) => void;
  onOpenExistingPlan: (planId: string) => void;
}

const STATUS_META: Record<
  LessonPlanPacingStatus,
  { label: string; badgeVariant: "outline" | "secondary" | "default" }
> = {
  planned: { label: "未开始", badgeVariant: "outline" },
  ready: { label: "已备课", badgeVariant: "secondary" },
  taught: { label: "已授课", badgeVariant: "default" },
};

export function TeacherLessonPacingPanel({
  activeClass,
  availableTextbooks,
  selectedTextbookId,
  onSelectTextbookId,
  guardWrite,
  onPrepChapter,
  onOpenExistingPlan,
}: TeacherLessonPacingPanelProps) {
  const [groupBy, setGroupBy] = useState<"unit" | "week">("unit");
  const [pacing, setPacing] = useState<LessonPlanPacingResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [savingChapterId, setSavingChapterId] = useState<string | null>(null);

  const activeTextbook = useMemo(
    () =>
      availableTextbooks.find((tb) => tb.id === selectedTextbookId) ??
      selectDefaultTextbookForClass({
        activeClass,
        availableTextbooks,
      }),
    [activeClass, availableTextbooks, selectedTextbookId],
  );

  const pacingMetrics = useMemo(() => computePacingMetrics(pacing), [pacing]);

  const loadPacing = useCallback(
    async (signal?: AbortSignal) => {
      if (!activeTextbook) {
        setPacing(null);
        return;
      }
      setLoading(true);
      try {
        const res = await getLessonPlanPacing(
          { classId: activeClass?.id, textbookId: activeTextbook.id },
          signal,
        );
        if (!signal?.aborted) {
          setPacing(res);
        }
      } catch (err) {
        if (!signal?.aborted) {
          toast.error(err instanceof Error ? err.message : "加载教学进度表失败");
        }
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [activeClass?.id, activeTextbook],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadPacing(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadPacing]);

  const handleUpdateChapterPacing = async (
    chapter: LessonPlanPacingChapterItem,
    patch: {
      scheduledDate?: string | null;
      pacingWeek?: number | null;
      pacingStatus?: LessonPlanPacingStatus;
    },
  ) => {
    if (!activeTextbook) return;
    if (!guardWrite("更新章节教学进度")) return;
    setSavingChapterId(chapter.chapterId);
    try {
      const nextDate =
        patch.scheduledDate !== undefined ? patch.scheduledDate : (chapter.scheduledDate ?? null);
      const nextWeek =
        patch.pacingWeek !== undefined ? patch.pacingWeek : (chapter.pacingWeek ?? null);
      const nextStatus = patch.pacingStatus ?? chapter.pacingStatus ?? "planned";

      if (chapter.primaryPlanId) {
        await updateLessonPlan(chapter.primaryPlanId, {
          scheduledDate: nextDate ?? "",
          pacingWeek: nextWeek ?? 0,
          pacingStatus: nextStatus,
        });
      } else {
        await createLessonPlan({
          classId: activeClass?.id ?? null,
          stage: activeClass?.stage ?? "middle",
          gradeLevel: activeClass?.gradeLevel ?? activeTextbook.gradeLevel ?? 9,
          subject: activeClass?.subject || activeTextbook.subjectZh || "数学",
          topic: `${chapter.code ? `${chapter.code} ` : ""}${chapter.titleZh}`,
          durationMinutes: 45,
          objectives: [],
          keyPoints: [],
          difficultPoints: [],
          teachingFlow: [],
          differentiatedExercises: [],
          notes: "",
          textbookId: activeTextbook.id,
          chapterId: chapter.chapterId,
          visibility: "private",
          scheduledDate: nextDate,
          pacingWeek: nextWeek,
          pacingStatus: nextStatus,
        });
      }
      toast.success(`已更新《${chapter.titleZh}》教学排期`);
      await loadPacing();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新教学排期失败");
    } finally {
      setSavingChapterId(null);
    }
  };

  const groupedChapters = useMemo(() => {
    const list = pacing?.chapters ?? [];
    if (groupBy === "unit") {
      const unitMap = new Map<string, LessonPlanPacingChapterItem>();
      for (const ch of list) {
        if (ch.nodeType === "unit") {
          unitMap.set(ch.chapterId, ch);
        }
      }
      const groups: Array<{ key: string; title: string; items: LessonPlanPacingChapterItem[] }> = [];
      const groupIndex = new Map<string, number>();

      for (const ch of list) {
        if (ch.nodeType === "unit") {
          const hasChildren = list.some((c) => c.parentId === ch.chapterId);
          if (!hasChildren) {
            const key = ch.chapterId;
            if (!groupIndex.has(key)) {
              groupIndex.set(key, groups.length);
              groups.push({
                key,
                title: `${ch.code ? `${ch.code} ` : ""}${ch.titleZh}`,
                items: [ch],
              });
            }
          }
          continue;
        }
        const parent = ch.parentId ? unitMap.get(ch.parentId) : undefined;
        const key = parent ? parent.chapterId : "__ungrouped__";
        const title = parent
          ? `${parent.code ? `${parent.code} ` : ""}${parent.titleZh}`
          : "未分组章节";
        let idx = groupIndex.get(key);
        if (idx === undefined) {
          idx = groups.length;
          groupIndex.set(key, idx);
          groups.push({ key, title, items: [] });
        }
        groups[idx].items.push(ch);
      }
      return groups;
    }

    // Group by teaching week
    const weekMap = new Map<number, LessonPlanPacingChapterItem[]>();
    const unscheduled: LessonPlanPacingChapterItem[] = [];
    for (const ch of list) {
      if (ch.nodeType === "unit" && list.some((c) => c.parentId === ch.chapterId)) {
        continue;
      }
      if (ch.pacingWeek && ch.pacingWeek > 0) {
        const arr = weekMap.get(ch.pacingWeek) ?? [];
        arr.push(ch);
        weekMap.set(ch.pacingWeek, arr);
      } else {
        unscheduled.push(ch);
      }
    }
    const groups: Array<{ key: string; title: string; items: LessonPlanPacingChapterItem[] }> = [];
    Array.from(weekMap.keys())
      .sort((a, b) => a - b)
      .forEach((week) => {
        groups.push({
          key: `week-${week}`,
          title: `第 ${week} 教学周`,
          items: weekMap.get(week) ?? [],
        });
      });
    if (unscheduled.length > 0) {
      groups.push({
        key: "week-unscheduled",
        title: "待安排周次",
        items: unscheduled,
      });
    }
    return groups;
  }, [groupBy, pacing?.chapters]);

  if (availableTextbooks.length === 0) {
    return (
      <Paper stock="paper" seed="lesson-pacing-empty-tb" className="p-6" data-testid="lesson-pacing-panel">
        <Empty seed="lesson-pacing-no-textbook">
          <EmptyHeader>
            <EmptyMedia doodle="book" size={56} />
            <EmptyTitle>暂未关联电子教材</EmptyTitle>
            <EmptyDescription>
              为当前班级绑定电子教材或上传校本 PDF 后，即可在此按教材单元或教学周次统筹全书教学进度。
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </Paper>
    );
  }

  return (
    <div className="space-y-4" data-testid="lesson-pacing-panel">
      {/* 顶栏控制区：教材选择、分组模式切换与刷新 */}
      <Paper stock="paper" seed="lesson-pacing-toolbar" className="flex flex-wrap items-end justify-between gap-3 p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-60 space-y-1">
            <Label className="text-xs text-ink-muted">当前排期教材</Label>
            <Select
              value={activeTextbook?.id ?? ""}
              onValueChange={(val) => onSelectTextbookId(val)}
            >
              <SelectTrigger data-testid="lesson-pacing-textbook-select">
                <SelectValue placeholder="选择一本教材" />
              </SelectTrigger>
              <SelectContent>
                {availableTextbooks.map((tb) => (
                  <SelectItem key={tb.id} value={tb.id}>
                    {tb.titleZh}
                    {tb.publisher ? ` · ${tb.publisher}` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center gap-1 rounded-sm border border-line-soft bg-paper-shade/40 p-1">
            <Button
              type="button"
              size="sm"
              variant={groupBy === "unit" ? "secondary" : "ghost"}
              data-testid="lesson-pacing-group-unit-btn"
              onClick={() => setGroupBy("unit")}
            >
              <Layers className="size-3.5" />
              <span>按教材单元</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant={groupBy === "week" ? "secondary" : "ghost"}
              data-testid="lesson-pacing-group-week-btn"
              onClick={() => setGroupBy("week")}
            >
              <Calendar className="size-3.5" />
              <span>按教学周次</span>
            </Button>
          </div>
        </div>

        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={loading}
          onClick={() => void loadPacing()}
        >
          <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>{loading ? "同步中..." : "刷新进度"}</span>
        </Button>
      </Paper>

      {/* 进度概览统计卡 */}
      {pacing ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Paper stock="slip" edge="cut" tilt={false} seed="pacing-stat-taught" className="p-3.5">
            <p className="text-xs text-ink-muted">已授课章节</p>
            <p
              className="mt-1 flex items-baseline gap-1 font-hand text-2xl font-bold text-ink tabular-nums"
              data-testid="lesson-pacing-stat-taught"
            >
              <span>{pacingMetrics.taughtCount}</span>
              <span className="text-xs font-normal text-ink-muted">
                / {pacingMetrics.totalChapters} 节
              </span>
            </p>
          </Paper>
          <Paper stock="slip" edge="cut" tilt={false} seed="pacing-stat-ready" className="p-3.5">
            <p className="text-xs text-ink-muted">已备课待授</p>
            <p className="mt-1 font-hand text-2xl font-bold text-ink tabular-nums">
              {pacingMetrics.readyCount}
            </p>
          </Paper>
          <Paper stock="slip" edge="cut" tilt={false} seed="pacing-stat-plans" className="p-3.5">
            <p className="text-xs text-ink-muted">已关联教案</p>
            <p className="mt-1 font-hand text-2xl font-bold text-ink tabular-nums">
              {pacing.summary.totalLessonPlans}
            </p>
          </Paper>
          <Paper stock="slip" edge="cut" tilt={false} seed="pacing-stat-asg" className="p-3.5">
            <p className="text-xs text-ink-muted">同章关联作业</p>
            <p className="mt-1 font-hand text-2xl font-bold text-ink tabular-nums">
              {pacing.summary.totalAssignments}
            </p>
          </Paper>
        </div>
      ) : null}

      {/* 分组章节进度表 */}
      {loading && !pacing ? (
        <Paper stock="paper" seed="pacing-loading" className="p-8 text-center text-sm text-ink-muted">
          正在加载全书教学进度表...
        </Paper>
      ) : groupedChapters.length === 0 ? (
        <Paper stock="paper" seed="pacing-empty" className="p-6">
          <Empty seed="lesson-pacing-no-chapters">
            <EmptyHeader>
              <EmptyMedia doodle="calendar" size={56} />
              <EmptyTitle>该教材暂无结构化章节目录</EmptyTitle>
              <EmptyDescription>
                切换其他已配置目录的教材，或在教材管理中补充章节结构后即可进行学期进度排期。
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </Paper>
      ) : (
        <div className="space-y-4">
          {groupedChapters.map((group) => (
            <Paper
              key={group.key}
              stock="paper"
              seed={`pacing-group-${group.key}`}
              className="space-y-3 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft pb-2">
                <h3 className="flex items-center gap-1.5 font-hand text-base font-bold text-ink">
                  <BookOpen className="size-4 text-ink-you" />
                  <span>{group.title}</span>
                </h3>
                <Badge variant="outline" className="text-xs tabular-nums">
                  共 {group.items.length} 课时
                </Badge>
              </div>

              <div className="space-y-2">
                {group.items.map((ch) => {
                  const busy = savingChapterId === ch.chapterId;
                  const statusInfo = STATUS_META[ch.pacingStatus] ?? STATUS_META.planned;
                  return (
                    <div
                      key={ch.chapterId}
                      data-testid={`lesson-pacing-row-${ch.chapterId}`}
                      className="flex flex-col gap-3 rounded-sm border border-line-soft bg-paper-shade/25 p-3 lg:flex-row lg:items-center lg:justify-between"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-sm text-ink">
                            {ch.code ? `${ch.code} ` : ""}
                            {ch.titleZh}
                          </span>
                          <Badge variant={statusInfo.badgeVariant} className="text-xs">
                            {statusInfo.label}
                          </Badge>
                        </div>
                        <div className="flex flex-wrap items-center gap-3 text-xs text-ink-muted">
                          <span className="inline-flex items-center gap-1 tabular-nums">
                            <FileEdit className="size-3.5" />
                            教案 {ch.lessonPlanCount} 份
                          </span>
                          <span className="inline-flex items-center gap-1 tabular-nums">
                            <ClipboardList className="size-3.5" />
                            作业 {ch.assignmentCount} 份
                          </span>
                          {ch.lessonPlans[0]?.topic ? (
                            <span className="truncate">
                              最近教案：{ch.lessonPlans[0].topic}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <div className="flex items-center gap-1">
                          <Clock className="size-3.5 text-ink-muted" />
                          <Input
                            type="date"
                            aria-label={`${ch.titleZh} 计划授课日期`}
                            data-testid={`lesson-pacing-date-${ch.chapterId}`}
                            value={ch.scheduledDate ?? ""}
                            disabled={busy}
                            onChange={(e) =>
                              void handleUpdateChapterPacing(ch, {
                                scheduledDate: e.target.value || null,
                              })
                            }
                            className="h-8 w-36 text-xs tabular-nums"
                          />
                        </div>

                        <Input
                          type="number"
                          min={1}
                          max={52}
                          aria-label={`${ch.titleZh} 教学周次`}
                          data-testid={`lesson-pacing-week-${ch.chapterId}`}
                          placeholder="周次"
                          value={ch.pacingWeek ?? ""}
                          disabled={busy}
                          onChange={(e) => {
                            const raw = e.target.value.trim();
                            const parsed = raw ? Number(raw) : null;
                            if (parsed !== null && (!Number.isFinite(parsed) || parsed < 1 || parsed > 52)) {
                              return;
                            }
                            void handleUpdateChapterPacing(ch, { pacingWeek: parsed });
                          }}
                          className="h-8 w-20 text-xs tabular-nums"
                        />

                        <Select
                          value={ch.pacingStatus}
                          disabled={busy}
                          onValueChange={(val) =>
                            void handleUpdateChapterPacing(ch, {
                              pacingStatus: val as LessonPlanPacingStatus,
                            })
                          }
                        >
                          <SelectTrigger
                            className="h-8 w-24 text-xs"
                            data-testid={`lesson-pacing-status-${ch.chapterId}`}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="planned">未开始</SelectItem>
                            <SelectItem value="ready">已备课</SelectItem>
                            <SelectItem value="taught">已授课</SelectItem>
                          </SelectContent>
                        </Select>

                        {ch.primaryPlanId ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-8 text-xs"
                            onClick={() => onOpenExistingPlan(ch.primaryPlanId!)}
                          >
                            <CheckCircle2 className="size-3.5" />
                            <span>打开教案</span>
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            className="h-8 text-xs"
                            data-testid={`lesson-pacing-prep-${ch.chapterId}`}
                            onClick={() => onPrepChapter(ch, activeTextbook)}
                          >
                            <FileEdit className="size-3.5" />
                            <span>去备课</span>
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </Paper>
          ))}
        </div>
      )}
    </div>
  );
}
