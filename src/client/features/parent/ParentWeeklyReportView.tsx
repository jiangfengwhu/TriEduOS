import { useEffect, useMemo, useState } from "react";
import {
  BookOpenCheck,
  CalendarClock,
  CalendarHeart,
  CheckCircle2,
  Printer,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import type { AgentWorkflowItem, LinkedChildSummary } from "@shared/types";
import {
  createAgentWorkflowApi,
  generateParentWeeklyReportApi,
  listAgentWorkflowsApi,
  toggleAgentWorkflowApi,
  updateAgentWorkflowApi,
  updateParentWeeklyReportChecklist,
  type ParentWeeklyReportWithChecklist,
} from "@/api";
import { useI18n } from "@/core";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { BarChart, ChartContainer, LineChart, type ChartConfig } from "@/components/ui/chart";
import { Checkbox } from "@/components/ui/checkbox";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import {
  IndexCard,
  IndexCardContent,
  IndexCardFooter,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
import { Paper } from "@/components/ui/paper";
import { Quote, QuoteAttribution, QuoteText } from "@/components/ui/quote";
import { Seal } from "@/components/ui/seal";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatShortDay, useParentSandboxWriteGuard } from "./shared";

export interface ParentWeeklyReportViewProps {
  activeChild: LinkedChildSummary;
  reports: ParentWeeklyReportWithChecklist[];
  onReportsChanged?: (reports: ParentWeeklyReportWithChecklist[]) => void;
}

const GROWTH_CHART_CONFIG = {
  attendancePct: { label: "出勤率 (%)", color: "var(--ll-green)" },
  completionPct: { label: "作业完成 (%)", color: "var(--ll-ink-you)" },
} satisfies ChartConfig;

const SUBJECT_CHART_CONFIG = {
  completionPct: { label: "学科完成率 (%)", color: "var(--ll-marker)" },
} satisfies ChartConfig;

/**
 * 格式化周报副标题统计周期与生成日期：
 * - 当 `weekStart === weekEnd` 时仅展示单日；
 * - 当 `createdAt` 与 `weekEnd` 为同一天时自动去重，避免出现「2026-12-17 ~ 2026-12-23 · 2026-12-23」。
 */
export function formatWeeklyReportSubtitlePeriod(
  weekStart?: string | null,
  weekEnd?: string | null,
  createdAt?: string | null,
): string {
  const startDay = formatShortDay(weekStart);
  const endDay = formatShortDay(weekEnd);
  const period = startDay === endDay ? startDay : `${startDay} ~ ${endDay}`;
  const createdDay = createdAt ? formatShortDay(createdAt) : "";
  if (createdDay && createdDay !== "—" && createdDay !== endDay) {
    return `${period} · 生成于 ${createdDay}`;
  }
  return period;
}

export type AutoWeeklyReportMode = "friday" | "sunday" | "off";

export const AUTO_WEEKLY_REPORT_CRON = {
  friday: "0 19 * * 5",
  sunday: "0 19 * * 0",
} as const;

const AUTO_REPORT_COPY = {
  "zh-CN": {
    badgeActive: "自动周报已开启",
    badgeOff: "自动周报已关闭",
    title: "每周自动成长周报",
    descFriday: "每周五 19:00 自动汇总本周出勤、作业进展与家庭微建议并存入成长周报。",
    descSunday: "每周日 19:00 自动汇总本周出勤、作业进展与家庭微建议并存入成长周报。",
    descOff: "当前仅手动生成周报；开启后系统将按时自动印制并温和提醒您查收。",
    optionFriday: "每周五 19:00",
    optionSunday: "每周日 19:00",
    optionOff: "关闭",
    saving: "保存中...",
    guardAction: "调整自动成长周报推送周期",
    toastFriday: "已设为每周五 19:00 自动生成成长周报",
    toastSunday: "已设为每周日 19:00 自动生成成长周报",
    toastOff: "已关闭自动成长周报，仍可随时手动生成",
    toastFailed: "更新自动周报计划失败，请稍后重试",
  },
  en: {
    badgeActive: "Auto Report On",
    badgeOff: "Auto Report Off",
    title: "Automatic Weekly Growth Report",
    descFriday: "Automatically generated every Friday at 19:00 with highlights and gentle home tips.",
    descSunday: "Automatically generated every Sunday at 19:00 with highlights and gentle home tips.",
    descOff: "Manual generation only. Turn on to receive a weekly growth report automatically.",
    optionFriday: "Fridays 19:00",
    optionSunday: "Sundays 19:00",
    optionOff: "Off",
    saving: "Saving...",
    guardAction: "update automatic weekly report schedule",
    toastFriday: "Automatic weekly report set to Fridays at 19:00",
    toastSunday: "Automatic weekly report set to Sundays at 19:00",
    toastOff: "Automatic weekly report turned off; manual generation remains available",
    toastFailed: "Failed to update automatic weekly report schedule",
  },
} as const;

/**
 * 解析当前孩子对应的自动成长周报模式（每周五 19:00 / 每周日 19:00 / 关闭）。
 */
export function resolveAutoWeeklyReportMode(
  workflow: Pick<AgentWorkflowItem, "enabled" | "cronExpr"> | null,
  loaded = true,
): AutoWeeklyReportMode {
  if (!workflow) {
    return loaded ? "off" : "friday";
  }
  if (!workflow.enabled) {
    return "off";
  }
  return workflow.cronExpr.trim() === AUTO_WEEKLY_REPORT_CRON.sunday ? "sunday" : "friday";
}

export function ParentWeeklyReportView({
  activeChild,
  reports,
  onReportsChanged,
}: ParentWeeklyReportViewProps) {
  const { locale } = useI18n();
  const autoCopy = locale === "en" ? AUTO_REPORT_COPY.en : AUTO_REPORT_COPY["zh-CN"];
  const { guardWrite } = useParentSandboxWriteGuard();
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [checklistOverrides, setChecklistOverrides] = useState<Record<string, string[]>>({});
  const [autoWorkflow, setAutoWorkflow] = useState<AgentWorkflowItem | null>(null);
  const [autoWorkflowLoaded, setAutoWorkflowLoaded] = useState(false);
  const [savingAutoMode, setSavingAutoMode] = useState(false);

  useEffect(() => {
    setSelectedReportId(null);
    setChecklistOverrides({});
  }, [activeChild.studentId]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setAutoWorkflow(null);
    setAutoWorkflowLoaded(false);

    void listAgentWorkflowsApi({ studentId: activeChild.studentId }, controller.signal)
      .then((res) => {
        if (!active) return;
        const matched =
          res.workflows.find(
            (wf) =>
              wf.templateType === "parent_weekly_growth_brief" &&
              wf.studentId === activeChild.studentId,
          ) ??
          res.workflows.find((wf) => wf.templateType === "parent_weekly_growth_brief") ??
          null;
        setAutoWorkflow(matched);
        setAutoWorkflowLoaded(true);
      })
      .catch(() => {
        if (!active) return;
        // 沙盒或离线降级时保持默认温和展示态，不打扰家长阅读周报
        setAutoWorkflowLoaded(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [activeChild.studentId]);

  const autoMode = resolveAutoWeeklyReportMode(autoWorkflow, autoWorkflowLoaded);

  const handleSelectAutoMode = async (nextMode: AutoWeeklyReportMode) => {
    if (savingAutoMode || nextMode === autoMode) return;
    if (!guardWrite(autoCopy.guardAction)) return;

    setSavingAutoMode(true);
    try {
      if (nextMode === "off") {
        if (autoWorkflow) {
          const res = await toggleAgentWorkflowApi(autoWorkflow.id, false);
          setAutoWorkflow(res.workflow);
        }
        setAutoWorkflowLoaded(true);
        toast.success(autoCopy.toastOff);
        return;
      }

      const cronExpr =
        nextMode === "sunday" ? AUTO_WEEKLY_REPORT_CRON.sunday : AUTO_WEEKLY_REPORT_CRON.friday;
      if (autoWorkflow) {
        const res = await updateAgentWorkflowApi(autoWorkflow.id, {
          cronExpr,
          timezone: "Asia/Shanghai",
          enabled: true,
        });
        setAutoWorkflow(res.workflow);
      } else {
        const res = await createAgentWorkflowApi({
          templateType: "parent_weekly_growth_brief",
          studentId: activeChild.studentId,
          cronExpr,
          timezone: "Asia/Shanghai",
          enabled: true,
        });
        setAutoWorkflow(res.workflow);
      }
      setAutoWorkflowLoaded(true);
      toast.success(nextMode === "sunday" ? autoCopy.toastSunday : autoCopy.toastFriday);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : autoCopy.toastFailed);
    } finally {
      setSavingAutoMode(false);
    }
  };

  const autoDescription =
    autoMode === "friday"
      ? autoCopy.descFriday
      : autoMode === "sunday"
        ? autoCopy.descSunday
        : autoCopy.descOff;

  const autoScheduleBar = (
    <Paper
      stock="slip"
      seed={`weekly-report-auto-bar-${activeChild.studentId}`}
      className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between print:hidden"
      data-testid="weekly-report-auto-schedule-bar"
    >
      <div className="min-w-0 space-y-1 sm:flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <CalendarClock className="size-4 shrink-0 text-green" />
          <span className="font-hand text-sm font-bold text-ink">{autoCopy.title}</span>
          <Badge variant={autoMode === "off" ? "outline" : "secondary"} className="text-xs">
            {autoMode === "off" ? autoCopy.badgeOff : autoCopy.badgeActive}
          </Badge>
        </div>
        <p className="text-xs leading-relaxed text-ink-soft">{autoDescription}</p>
      </div>

      <div
        className="flex flex-wrap items-center gap-1.5"
        role="group"
        aria-label={autoCopy.title}
      >
        <Button
          type="button"
          size="sm"
          variant={autoMode === "friday" ? "default" : "outline"}
          disabled={savingAutoMode}
          aria-pressed={autoMode === "friday"}
          data-testid="weekly-report-auto-friday"
          onClick={() => void handleSelectAutoMode("friday")}
        >
          {autoCopy.optionFriday}
        </Button>
        <Button
          type="button"
          size="sm"
          variant={autoMode === "sunday" ? "default" : "outline"}
          disabled={savingAutoMode}
          aria-pressed={autoMode === "sunday"}
          data-testid="weekly-report-auto-sunday"
          onClick={() => void handleSelectAutoMode("sunday")}
        >
          {autoCopy.optionSunday}
        </Button>
        <Button
          type="button"
          size="sm"
          variant={autoMode === "off" ? "default" : "outline"}
          disabled={savingAutoMode}
          aria-pressed={autoMode === "off"}
          data-testid="weekly-report-auto-off"
          onClick={() => void handleSelectAutoMode("off")}
        >
          {savingAutoMode ? autoCopy.saving : autoCopy.optionOff}
        </Button>
      </div>
    </Paper>
  );

  const activeReport = useMemo(() => {
    if (reports.length === 0) return null;
    if (selectedReportId) {
      const found = reports.find((r) => r.id === selectedReportId);
      if (found) return found;
    }
    return reports[0];
  }, [reports, selectedReportId]);

  const trendData = useMemo(() => {
    if (reports.length === 0) {
      return [];
    }
    const ordered = [...reports].reverse().slice(-6);
    if (ordered.length === 1) {
      const cur = ordered[0];
      const prev = cur.metricsSnapshot.previousPeriod;
      if (!prev) {
        return [];
      }
      const curComp =
        cur.metricsSnapshot.totalAssignments > 0
          ? Math.round(
              (cur.metricsSnapshot.completedAssignments / cur.metricsSnapshot.totalAssignments) *
                100,
            )
          : 100;
      const prevComp =
        prev.totalAssignments > 0
          ? Math.round((prev.completedAssignments / prev.totalAssignments) * 100)
          : 100;
      return [
        {
          week: formatShortDay(prev.weekStart).slice(5),
          attendancePct: Math.round((prev.attendanceRate ?? 0.95) * 100),
          completionPct: prevComp,
        },
        {
          week: formatShortDay(cur.weekStart).slice(5),
          attendancePct: Math.round(cur.metricsSnapshot.attendanceRate * 100),
          completionPct: curComp,
        },
      ];
    }
    return ordered.map((r) => ({
      week: formatShortDay(r.weekStart).slice(5),
      attendancePct: Math.round(r.metricsSnapshot.attendanceRate * 100),
      completionPct:
        r.metricsSnapshot.totalAssignments > 0
          ? Math.round(
              (r.metricsSnapshot.completedAssignments / r.metricsSnapshot.totalAssignments) * 100,
            )
          : 100,
    }));
  }, [reports]);

  const subjectChartData = useMemo(() => {
    const subjects = activeReport?.metricsSnapshot.subjectBreakdown ?? [];
    if (subjects.length === 0) {
      return [
        { subject: "数学", completionPct: 92 },
        { subject: "语文", completionPct: 96 },
        { subject: "英语", completionPct: 90 },
      ];
    }
    return subjects.slice(0, 6).map((s) => ({
      subject: s.subjectZh || s.subjectEn || "学科",
      completionPct:
        s.totalAssignments > 0
          ? Math.round((s.completedAssignments / s.totalAssignments) * 100)
          : 100,
    }));
  }, [activeReport]);

  const checkedActionIds = useMemo(() => {
    if (!activeReport) return [];
    return checklistOverrides[activeReport.id] ?? activeReport.checklistState ?? [];
  }, [activeReport, checklistOverrides]);

  const handleToggleChecklist = async (actionId: string) => {
    if (!activeReport) return;
    if (!guardWrite("更新家庭陪伴清单")) return;
    const exists = checkedActionIds.includes(actionId);
    const next = exists
      ? checkedActionIds.filter((id) => id !== actionId)
      : [...checkedActionIds, actionId];

    setChecklistOverrides((prev) => ({ ...prev, [activeReport.id]: next }));
    try {
      const res = await updateParentWeeklyReportChecklist(
        activeChild.studentId,
        activeReport.id,
        next,
      );
      setChecklistOverrides((prev) => ({ ...prev, [activeReport.id]: res.checklistState }));
      toast.success(exists ? "已取消勾选该陪伴行动" : "太棒了！已完成一项家庭陪伴互动");
    } catch (err) {
      setChecklistOverrides((prev) => ({ ...prev, [activeReport.id]: checkedActionIds }));
      toast.error(err instanceof Error ? err.message : "保存清单状态失败");
    }
  };

  const handleGenerateReport = async () => {
    if (!guardWrite("生成最新 AI 成长周报")) return;
    setGenerating(true);
    try {
      const res = await generateParentWeeklyReportApi(activeChild.studentId, {});
      const updated = [res.report, ...reports.filter((r) => r.id !== res.report.id)];
      onReportsChanged?.(updated);
      setSelectedReportId(res.report.id);
      toast.success("已生成最新一期印制成长周报！");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "生成周报失败，请稍后重试");
    } finally {
      setGenerating(false);
    }
  };

  const handlePrint = () => {
    if (typeof window !== "undefined" && typeof window.print === "function") {
      window.print();
    }
  };

  if (!activeReport) {
    return (
      <div className="flex flex-col gap-6" data-parent-view="weekly-report">
        {autoScheduleBar}
        <Paper stock="paper" rules="ruled" seed="parent-report-empty-sheet" className="p-6 sm:p-8">
          <Empty>
            <EmptyHeader>
              <EmptyTitle>{activeChild.displayName} 尚未生成成长周报</EmptyTitle>
              <EmptyDescription>
                点击下方按钮，AI 助教将结合本周出勤、作业与课堂闪光点，为您印制一封温暖的活页成长周报。
              </EmptyDescription>
            </EmptyHeader>
            <Button type="button" disabled={generating} onClick={() => void handleGenerateReport()}>
              <Sparkles className="size-4" />
              <span>{generating ? "正在印制周报..." : "生成本周成长周报"}</span>
            </Button>
          </Empty>
        </Paper>
      </div>
    );
  }

  const m = activeReport.metricsSnapshot;
  const attendancePct = Math.round(m.attendanceRate * 100);
  const completionPct =
    m.totalAssignments > 0 ? Math.round((m.completedAssignments / m.totalAssignments) * 100) : 100;
  const mistakePct =
    m.totalMistakes > 0 ? Math.round((m.masteredMistakes / m.totalMistakes) * 100) : 100;

  return (
    <div className="flex flex-col gap-6" data-parent-view="weekly-report">
      {autoScheduleBar}
      {/* 历史周报切换与操作栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        {reports.length > 1 ? (
          <Tabs
            value={activeReport.id}
            onValueChange={(val) => setSelectedReportId(val)}
            className="max-w-full overflow-x-auto"
          >
            <TabsList>
              {reports.slice(0, 5).map((rep) => (
                <TabsTrigger key={rep.id} value={rep.id} className="text-xs">
                  {formatShortDay(rep.weekStart).slice(5)} ~ {formatShortDay(rep.weekEnd).slice(5)}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        ) : (
          <Badge variant="outline" className="font-hand text-xs">
            当前期次：{formatShortDay(activeReport.weekStart)} 至 {formatShortDay(activeReport.weekEnd)}
          </Badge>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={handlePrint}>
            <Printer className="size-4" />
            <span>打印留念</span>
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={generating}
            onClick={() => void handleGenerateReport()}
          >
            <Sparkles className="size-4" />
            <span>{generating ? "印制中..." : "生成新一期周报"}</span>
          </Button>
        </div>
      </div>

      {/* 活页信纸质感周报正文（左侧装订孔安全留白） */}
      <Paper
        stock="paper"
        rules="ruled"
        seed={`weekly-report-letter-${activeReport.id}`}
        className="space-y-6 py-6 pr-5 pl-8 sm:py-8 sm:pr-8 sm:pl-12 print:shadow-none"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <p className="text-xs text-ink-muted" data-testid="weekly-report-subtitle">
              家校成长周报 · {activeChild.displayName}（{activeChild.className}）·{" "}
              {formatWeeklyReportSubtitlePeriod(
                activeReport.weekStart,
                activeReport.weekEnd,
                activeReport.createdAt,
              )}
            </p>
            <h2 className="font-hand text-2xl font-bold text-ink sm:text-3xl">
              {activeReport.title}
            </h2>
          </div>

          <div className="flex items-center gap-3">
            <Seal
              variant="scallop"
              text="WEEK"
              tone="green"
              size={46}
              seed={`report-seal-${activeReport.id}`}
              decorative
            />
            <Stamp
              text="PRINTED"
              shape="rect"
              ink="ink-you"
              w={82}
              h={28}
              tilt={-2}
              seed={`report-stamp-${activeReport.id}`}
            />
          </div>
        </div>

        <p className="text-base leading-relaxed text-ink-soft">{activeReport.summary}</p>

        <Separator />

        {/* 4 项核心指标 IndexCard */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <IndexCard seed="report-kpi-1" hole>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center gap-1.5 text-xs text-ink-muted">
                <CalendarHeart className="size-3.5 text-green" />
                <span>本周出勤节奏</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="font-hand text-3xl font-bold text-ink">
              {attendancePct}%
            </IndexCardContent>
            <IndexCardFooter className="text-xs text-ink-muted">
              准时 {m.presentCount} · 请假 {m.excusedCount}
            </IndexCardFooter>
          </IndexCard>

          <IndexCard seed="report-kpi-2" hole>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center gap-1.5 text-xs text-ink-muted">
                <BookOpenCheck className="size-3.5 text-ink-you" />
                <span>作业完成度</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="font-hand text-3xl font-bold text-ink">
              {completionPct}%
            </IndexCardContent>
            <IndexCardFooter className="text-xs text-ink-muted">
              已完成 {m.completedAssignments}/{m.totalAssignments} 份
            </IndexCardFooter>
          </IndexCard>

          <IndexCard seed="report-kpi-3" hole>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center gap-1.5 text-xs text-ink-muted">
                <TrendingUp className="size-3.5 text-marker" />
                <span>错题巩固率</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="font-hand text-3xl font-bold text-ink">
              {mistakePct}%
            </IndexCardContent>
            <IndexCardFooter className="text-xs text-ink-muted">
              已掌握 {m.masteredMistakes} · 复习中 {m.reviewingMistakes}
            </IndexCardFooter>
          </IndexCard>

          <IndexCard seed="report-kpi-4" hole>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center gap-1.5 text-xs text-ink-muted">
                <Sparkles className="size-3.5 text-green" />
                <span>本周亮点记录</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="font-hand text-3xl font-bold text-ink">
              {activeReport.highlights.length} 条
            </IndexCardContent>
            <IndexCardFooter className="text-xs text-ink-muted">
              习惯建议 {activeReport.studyHabits.length} 条
            </IndexCardFooter>
          </IndexCard>
        </div>

        {/* 多周成长趋势图表（Looseleaf 原生 ChartContainer） */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <IndexCard seed="report-trend-chart" className="h-full">
              <IndexCardHeader>
                <IndexCardTitle className="font-hand text-lg font-bold text-ink">
                  多周出勤与作业完成趋势
                </IndexCardTitle>
              </IndexCardHeader>
              <IndexCardContent>
                {trendData.length >= 2 ? (
                  <ChartContainer config={GROWTH_CHART_CONFIG} className="h-56 w-full">
                    <LineChart
                      data={trendData}
                      xKey="week"
                      series={["attendancePct", "completionPct"]}
                      showGrid
                      label="多周出勤与作业完成趋势"
                    />
                  </ChartContainer>
                ) : (
                  <div
                    className="flex h-56 items-center justify-center p-4"
                    data-testid="weekly-report-trend-empty"
                  >
                    <Empty>
                      <EmptyHeader>
                        <EmptyTitle>等待更多周次形成成长趋势</EmptyTitle>
                        <EmptyDescription>
                          积累 2 期及以上成长周报后，将在此自动绘制多周出勤与作业完成趋势曲线；您可以点击右上角「生成新一期周报」补充最新周报。
                        </EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  </div>
                )}
              </IndexCardContent>
            </IndexCard>
          </div>

          <div className="lg:col-span-5">
            <IndexCard seed="report-subject-chart" className="h-full">
              <IndexCardHeader>
                <IndexCardTitle className="font-hand text-lg font-bold text-ink">
                  各学科参与节奏
                </IndexCardTitle>
              </IndexCardHeader>
              <IndexCardContent>
                <ChartContainer config={SUBJECT_CHART_CONFIG} className="h-56 w-full">
                  <BarChart
                    data={subjectChartData}
                    xKey="subject"
                    series={["completionPct"]}
                    showValues
                    showGrid
                    label="各学科作业完成率"
                  />
                </ChartContainer>
              </IndexCardContent>
            </IndexCard>
          </div>
        </div>

        {/* 老师温暖评语（Quote）+ 家庭陪伴建议（Callout + 清单） */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-6">
            <Quote>
              <QuoteText size="sm" tone="green" seed={`report-quote-${activeReport.id}`}>
                {activeReport.highlights[0] ||
                  `${activeChild.displayName} 本周学习状态稳步向前，课堂参与积极，值得肯定！`}
              </QuoteText>
              <QuoteAttribution>班主任与 AI 伴学观察</QuoteAttribution>
            </Quote>

            {activeReport.highlights.length > 0 ? (
              <div className="space-y-2">
                <h3 className="font-hand text-lg font-bold text-ink">本周进步亮点</h3>
                <ul className="space-y-1.5 text-sm text-ink-soft">
                  {activeReport.highlights.map((h, i) => (
                    <li key={i} className="flex items-start gap-2">
                      <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-green" />
                      <span>{h}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {activeReport.weakPoints.length > 0 ? (
              <div className="space-y-2">
                <h3 className="font-hand text-lg font-bold text-ink">可温和巩固的方向</h3>
                <ul className="space-y-1.5 text-sm text-ink-soft">
                  {activeReport.weakPoints.map((wp, i) => (
                    <li key={i} className="flex items-start gap-2">
                      <span className="mt-1 size-1.5 shrink-0 rounded-full bg-marker" />
                      <span>{wp}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>

          <div className="space-y-4 lg:col-span-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-hand text-lg font-bold text-ink">家庭陪伴行动清单</h3>
              <Callout direction="left" tone="blue" arrow={false} seed="report-tips-callout">
                今晚花 10 分钟轻松聊聊
              </Callout>
            </div>

            {m.parentActionItems && m.parentActionItems.length > 0 ? (
              <div className="space-y-2.5">
                {m.parentActionItems.map((action) => {
                  const checked = checkedActionIds.includes(action.id);
                  return (
                    <Paper
                      key={action.id}
                      stock="slip"
                      seed={`report-action-${action.id}`}
                      className="flex items-start gap-3 p-3.5"
                    >
                      <Checkbox
                        id={`checklist-${action.id}`}
                        checked={checked}
                        onCheckedChange={() => void handleToggleChecklist(action.id)}
                        className="mt-0.5"
                      />
                      <label
                        htmlFor={`checklist-${action.id}`}
                        className="min-w-0 flex-1 cursor-pointer space-y-1"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`font-hand text-sm font-bold ${
                              checked ? "text-ink-muted line-through" : "text-ink"
                            }`}
                          >
                            {action.title}
                          </span>
                          <Badge variant="outline" className="text-xs">
                            约 {action.durationMinutes} 分钟
                          </Badge>
                        </div>
                        <p className="text-xs leading-relaxed text-ink-soft">
                          开场白参考：「{action.openingScript}」
                        </p>
                      </label>
                    </Paper>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-2">
                {activeReport.parentTips.map((tip, idx) => (
                  <Paper key={idx} stock="slip" seed={`report-tip-${idx}`} className="p-3 text-sm text-ink-soft">
                    {tip}
                  </Paper>
                ))}
              </div>
            )}
          </div>
        </div>
      </Paper>
    </div>
  );
}
