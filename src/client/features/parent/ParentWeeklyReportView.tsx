import { useEffect, useMemo, useState } from "react";
import {
  BookOpenCheck,
  CalendarHeart,
  CheckCircle2,
  Printer,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import type { LinkedChildSummary } from "@shared/types";
import {
  generateParentWeeklyReportApi,
  updateParentWeeklyReportChecklist,
  type ParentWeeklyReportWithChecklist,
} from "@/api";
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

export function ParentWeeklyReportView({
  activeChild,
  reports,
  onReportsChanged,
}: ParentWeeklyReportViewProps) {
  const { guardWrite } = useParentSandboxWriteGuard();
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [checklistOverrides, setChecklistOverrides] = useState<Record<string, string[]>>({});

  useEffect(() => {
    setSelectedReportId(null);
    setChecklistOverrides({});
  }, [activeChild.studentId]);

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
