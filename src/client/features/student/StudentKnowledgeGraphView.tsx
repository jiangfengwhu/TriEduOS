import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  BookMarked,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Compass,
  GitBranch,
  RotateCcw,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import type {
  KnowledgeGraphNode,
  KnowledgeGraphResponse,
  StudentProgressResponse,
} from "@shared/types";
import { fetchStudentKnowledgeGraph, fetchStudentProgress } from "@/api";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AreaChart,
  BarChart,
  ChartContainer,
  type ChartConfig,
} from "@/components/ui/chart";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
  IndexCard,
  IndexCardContent,
  IndexCardFooter,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
import { Paper } from "@/components/ui/paper";
import { Progress } from "@/components/ui/progress";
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
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Stamp } from "@/components/ui/stamp";
import { StickyNote, StickyNoteContent, StickyNoteTitle } from "@/components/ui/sticky-note";
import { Tally } from "@/components/ui/tally";
import { useI18nNamespace } from "@/core";
import { WorkbenchSectionSkeleton } from "@/features/shared/workbench-primitives";
import {
  masteryBandLabel,
  type MistakeNavigationFilter,
  type StudentTabId,
  type TextbookFocusTarget,
  type TutorLaunchContext,
} from "./shared";
import type { StudentKnowledgeGraphFocusContext } from "./studentViewAssistantContext";

export type { MistakeNavigationFilter };

export interface StudentKnowledgeGraphViewProps {
  embedded?: boolean;
  userId?: string | null;
  studentId?: string | null;
  studentName?: string | null;
  isExamLocked?: boolean;
  onNavigateMistakes?: (filter?: MistakeNavigationFilter) => void;
  onLaunchTutor?: (ctx: TutorLaunchContext) => void;
  onNavigateTab?: (tab: StudentTabId) => void;
  onOpenTextbook?: (target: TextbookFocusTarget) => void;
  onRefreshHub?: () => void;
  onFocusContextChange?: (focus: StudentKnowledgeGraphFocusContext) => void;
}

const TREND_CHART_CONFIG: ChartConfig = {
  percent: {
    label: "得分率(%)",
    color: "var(--ll-ink-you)",
  },
};

const SUBJECT_CHART_CONFIG: ChartConfig = {
  masteryPercent: {
    label: "学科掌握度(%)",
    color: "var(--ll-green)",
  },
};

export interface WeakKnowledgeNodePartition {
  activeWeak: KnowledgeGraphNode[];
  unpracticedWeak: KnowledgeGraphNode[];
}

export function partitionWeakKnowledgeNodes(
  weakNodes: KnowledgeGraphNode[],
): WeakKnowledgeNodePartition {
  const activeWeak: KnowledgeGraphNode[] = [];
  const unpracticedWeak: KnowledgeGraphNode[] = [];

  for (const node of weakNodes) {
    const attempts = node.attempts ?? 0;
    const mistakeCount = node.mistakeCount ?? 0;
    if (attempts > 0 || mistakeCount > 0) {
      activeWeak.push(node);
    } else {
      unpracticedWeak.push(node);
    }
  }

  activeWeak.sort((a, b) => {
    const mistakeDiff = (b.mistakeCount ?? 0) - (a.mistakeCount ?? 0);
    if (mistakeDiff !== 0) return mistakeDiff;
    const attemptDiff = (b.attempts ?? 0) - (a.attempts ?? 0);
    if (attemptDiff !== 0) return attemptDiff;
    const masteryDiff = a.pKnow - b.pKnow;
    if (masteryDiff !== 0) return masteryDiff;
    return a.nameZh.localeCompare(b.nameZh, "zh-CN");
  });

  unpracticedWeak.sort((a, b) => {
    const masteryDiff = a.pKnow - b.pKnow;
    if (masteryDiff !== 0) return masteryDiff;
    const subjectDiff = a.subjectZh.localeCompare(b.subjectZh, "zh-CN");
    if (subjectDiff !== 0) return subjectDiff;
    return a.nameZh.localeCompare(b.nameZh, "zh-CN");
  });

  return { activeWeak, unpracticedWeak };
}

const MASTERY_BADGE_TONE_CLASS = {
  red: "border-red/40 bg-red/10 text-red",
  "ink-you": "border-ink-you/40 bg-ink-you/10 text-ink-you",
  green: "border-green/40 bg-green/10 text-green",
} as const;

export function StudentKnowledgeGraphView({
  embedded = false,
  isExamLocked = false,
  onNavigateMistakes,
  onLaunchTutor,
  onOpenTextbook,
  onFocusContextChange,
}: StudentKnowledgeGraphViewProps) {
  const { locale, tn } = useI18nNamespace("student");
  const [loading, setLoading] = useState(true);
  const [subject, setSubject] = useState<string>("all");
  const [graph, setGraph] = useState<KnowledgeGraphResponse | null>(null);
  const [progress, setProgress] = useState<StudentProgressResponse | null>(null);
  const [graphError, setGraphError] = useState<string | null>(null);
  const [progressError, setProgressError] = useState<string | null>(null);
  const [selectedNode, setSelectedNode] = useState<KnowledgeGraphNode | null>(null);
  const [unpracticedWeakExpanded, setUnpracticedWeakExpanded] = useState(false);

  const loadData = useCallback(async (selectedSubject: string) => {
    setLoading(true);
    setGraphError(null);
    setProgressError(null);
    try {
      const [graphRes, progRes] = await Promise.allSettled([
        fetchStudentKnowledgeGraph(selectedSubject === "all" ? undefined : selectedSubject),
        fetchStudentProgress(),
      ]);
      if (graphRes.status === "fulfilled") {
        setGraph(graphRes.value);
      } else {
        setGraph(null);
        setGraphError(
          graphRes.reason instanceof Error ? graphRes.reason.message : "加载知识图谱失败，请稍后重试",
        );
      }
      if (progRes.status === "fulfilled") {
        setProgress(progRes.value);
      } else {
        setProgress(null);
        setProgressError(
          progRes.reason instanceof Error
            ? progRes.reason.message
            : "加载学习成长数据失败，请稍后重试",
        );
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setUnpracticedWeakExpanded(false);
    void loadData(subject);
  }, [loadData, subject]);

  const nodes = useMemo(() => graph?.nodes ?? [], [graph?.nodes]);
  const edges = useMemo(() => graph?.edges ?? [], [graph?.edges]);
  const subjects = useMemo(() => graph?.availableSubjects ?? [], [graph?.availableSubjects]);

  const summary = useMemo(() => {
    if (graph?.summary) return graph.summary;
    return {
      totalNodes: nodes.length,
      mastered: nodes.filter((n) => n.masteryBand === "mastered").length,
      developing: nodes.filter((n) => n.masteryBand === "developing").length,
      weak: nodes.filter((n) => n.masteryBand === "weak").length,
    };
  }, [graph?.summary, nodes]);

  useEffect(() => {
    onFocusContextChange?.({
      selectedNode: selectedNode
        ? {
            id: selectedNode.id,
            label: selectedNode.nameZh || selectedNode.nameEn,
            subject: selectedNode.subjectZh || selectedNode.subjectEn,
            masteryBandLabel: masteryBandLabel(selectedNode.masteryBand),
            masteryScore: Math.round(selectedNode.pKnow * 100),
          }
        : null,
      subject,
      summary,
    });
  }, [onFocusContextChange, selectedNode, subject, summary]);

  const groupedNodes = useMemo(() => {
    const rawWeak = nodes.filter((n) => n.masteryBand === "weak");
    const { activeWeak, unpracticedWeak } = partitionWeakKnowledgeNodes(rawWeak);
    return {
      weak: activeWeak,
      unpracticedWeak,
      developing: nodes.filter((n) => n.masteryBand === "developing"),
      mastered: nodes.filter((n) => n.masteryBand === "mastered"),
    };
  }, [nodes]);

  const primaryAdviceNode = groupedNodes.weak[0] ?? groupedNodes.unpracticedWeak[0] ?? null;

  const trendData = useMemo(() => {
    const raw = progress?.scoreTrend ?? [];
    if (raw.length === 0) {
      return [];
    }
    return raw.slice(-8).map((pt, idx) => ({
      label: pt.titleZh.slice(0, 6) || `测验${idx + 1}`,
      percent: Math.round(pt.percent),
    }));
  }, [progress?.scoreTrend]);

  const subjectMasteryData = useMemo(() => {
    const raw = progress?.subjectMastery ?? [];
    if (raw.length === 0) {
      return [];
    }
    return raw.map((item) => ({
      subject: item.subject,
      masteryPercent: Math.round(item.masteryPercent),
    }));
  }, [progress?.subjectMastery]);

  const selectedPrerequisites = useMemo(() => {
    if (!selectedNode) return [];
    const prereqIds = new Set(
      edges
        .filter((e) => e.targetNodeId === selectedNode.id)
        .map((e) => e.sourceNodeId),
    );
    return nodes.filter((n) => prereqIds.has(n.id));
  }, [edges, nodes, selectedNode]);

  return (
    <div className="flex flex-col gap-6" data-student-view="knowledge-graph">
      {/* 顶部纸眉与学科筛选 */}
      <Paper stock="paper" rules="none" seed="student-kg-header" className="space-y-4 p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            {embedded ? (
              <h2 className="font-hand text-xl font-bold text-ink">
                学科知识掌握与前置依赖诊断
              </h2>
            ) : (
              <h2 className="font-hand text-2xl font-bold text-ink">
                知识图谱与学习成长档案
              </h2>
            )}
            <p className="text-sm text-ink-muted">
              点击任意知识点卡片，即可查看前置基础、关联错题并一键唤起苏格拉底启发辅导
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Select value={subject} onValueChange={setSubject}>
              <SelectTrigger className="w-44" aria-label="筛选知识图谱学科">
                <SelectValue placeholder="全部学科" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部学科</SelectItem>
                {subjects.map((opt) => (
                  <SelectItem key={opt.code} value={opt.code}>
                    {opt.nameZh} ({opt.count})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Stamp
              text={`${summary.mastered}/${summary.totalNodes}`}
              shape="round"
              ink="green"
              size={54}
              tilt={-4}
              seed="kg-mastered-stamp"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Paper
            stock="slip"
            seed="kg-kpi-mastered"
            className="flex min-w-0 items-center justify-between gap-2 overflow-hidden p-3.5"
          >
            <div className="shrink-0">
              <p className="text-xs text-ink-muted">{tn("kg.kpiMastered", "已扎实掌握")}</p>
              <p className="font-hand text-2xl font-bold text-green">
                {tn("kg.unitCount", "{count} 个", { count: summary.mastered })}
              </p>
            </div>
            {summary.mastered > 0 ? (
              <Tally count={summary.mastered} maxCount={15} size="sm" tone="green" seed="kg-t-1" />
            ) : (
              <span
                className="ll-num text-sm font-medium tabular-nums text-ink-muted"
                data-testid="kg-kpi-mastered-zero"
              >
                0
              </span>
            )}
          </Paper>
          <Paper
            stock="slip"
            seed="kg-kpi-dev"
            className="flex min-w-0 items-center justify-between gap-2 overflow-hidden p-3.5"
          >
            <div className="shrink-0">
              <p className="text-xs text-ink-muted">{tn("kg.kpiDeveloping", "稳步巩固中")}</p>
              <p className="font-hand text-2xl font-bold text-ink-you">
                {tn("kg.unitCount", "{count} 个", { count: summary.developing })}
              </p>
            </div>
            {summary.developing > 0 ? (
              <Tally count={summary.developing} maxCount={15} size="sm" tone="blue" seed="kg-t-2" />
            ) : (
              <span
                className="ll-num text-sm font-medium tabular-nums text-ink-muted"
                data-testid="kg-kpi-developing-zero"
              >
                0
              </span>
            )}
          </Paper>
          <Paper
            stock="slip"
            seed="kg-kpi-weak"
            className="flex min-w-0 items-center justify-between gap-2 overflow-hidden p-3.5"
          >
            <div className="shrink-0">
              <p className="text-xs text-ink-muted">{tn("kg.kpiWeak", "优先待加强")}</p>
              <p className="font-hand text-2xl font-bold text-red">
                {tn("kg.unitCount", "{count} 个", { count: summary.weak })}
              </p>
            </div>
            {summary.weak > 0 ? (
              <Tally count={summary.weak} maxCount={15} size="sm" tone="red" seed="kg-t-3" />
            ) : (
              <span
                className="ll-num text-sm font-medium tabular-nums text-ink-muted"
                data-testid="kg-kpi-weak-zero"
              >
                0
              </span>
            )}
          </Paper>
        </div>
      </Paper>

      {/* 素纸知识图谱卡片区 */}
      {loading ? (
        <WorkbenchSectionSkeleton rows={3} seed="student-skeleton-sheet" />
      ) : (
        <Paper
          stock="paper"
          rules="none"
          seed="student-kg-canvas"
          className="space-y-6 p-5 sm:p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <GitBranch className="size-4 text-ink-you" />
              <h2 className="font-hand text-xl font-bold text-ink">{tn("kg.mapTitle", "学科知识点手绘地图")}</h2>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge variant="destructive">{tn("kg.badgeWeak", "待加强")}</Badge>
              <Badge variant="secondary">{tn("kg.badgeDeveloping", "巩固中")}</Badge>
              <Badge variant="outline">{tn("kg.badgeMastered", "已掌握")}</Badge>
            </div>
          </div>

          {graphError ? (
            <Alert variant="destructive" data-testid="kg-graph-error-alert">
              <AlertCircle className="size-4" />
              <AlertTitle>{tn("kg.graphErrorTitle", "知识图谱加载失败")}</AlertTitle>
              <AlertDescription className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>{graphError}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="kg-graph-retry-btn"
                  onClick={() => void loadData(subject)}
                >
                  <RotateCcw className="size-3.5" />
                  <span>{tn("kg.retry", "重新加载")}</span>
                </Button>
              </AlertDescription>
            </Alert>
          ) : nodes.length === 0 ? (
            <Empty>
              <EmptyMedia pose="search" size={84} seed="student-kg-empty-mascot" />
              <EmptyHeader>
                <EmptyTitle>{tn("kg.emptyTitle", "当前学科暂无知识点图谱")}</EmptyTitle>
                <EmptyDescription>
                  {tn("kg.emptyDesc", "完成随堂作业或收录错题后，知识地图会自动点亮你的学习足迹。")}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
              {(
                [
                  {
                    key: "weak",
                    title: tn("kg.laneWeak", "优先突破区"),
                    items: groupedNodes.weak,
                    unpracticedItems: groupedNodes.unpracticedWeak,
                    ink: "red" as const,
                  },
                  {
                    key: "developing",
                    title: tn("kg.laneDeveloping", "稳步巩固区"),
                    items: groupedNodes.developing,
                    unpracticedItems: [] as KnowledgeGraphNode[],
                    ink: "ink-you" as const,
                  },
                  {
                    key: "mastered",
                    title: tn("kg.laneMastered", "已掌握基石区"),
                    items: groupedNodes.mastered,
                    unpracticedItems: [] as KnowledgeGraphNode[],
                    ink: "green" as const,
                  },
                ] as const
              ).map((lane) => {
                const renderNodeCard = (node: KnowledgeGraphNode) => {
                  const pct = Math.round(Math.max(0, Math.min(1, node.pKnow)) * 100);
                  return (
                    <Button
                      key={node.id}
                      type="button"
                      variant="ghost"
                      data-testid={`kg-node-card-${node.id}`}
                      onClick={() => setSelectedNode(node)}
                      className="block h-auto w-full p-0 text-left font-normal whitespace-normal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <IndexCard
                        seed={`kg-node-${node.id}`}
                        rules="none"
                        className="min-h-0 max-w-none px-4 py-3.5 leading-normal"
                      >
                        <IndexCardHeader className="h-auto min-h-0 flex-row items-start justify-between gap-2 pb-2">
                          <div className="min-w-0 flex-1">
                            <p className="text-xs text-ink-muted">
                              {locale === "en" ? node.subjectEn || node.subjectZh : node.subjectZh}
                            </p>
                            <IndexCardTitle className="whitespace-normal font-hand text-base leading-snug font-bold text-ink">
                              {locale === "en" ? node.nameEn || node.nameZh : node.nameZh}
                            </IndexCardTitle>
                          </div>
                          <span
                            data-testid={`kg-node-mastery-badge-${node.id}`}
                            aria-label={`${tn("kg.masteryLabel", "掌握度")} ${pct}%`}
                            className={`ll-num inline-flex shrink-0 items-center rounded-sm border px-2 py-0.5 text-xs leading-tight font-bold tabular-nums ${MASTERY_BADGE_TONE_CLASS[lane.ink]}`}
                          >
                            {pct}%
                          </span>
                        </IndexCardHeader>
                        <IndexCardContent className="space-y-1.5 pt-0">
                          <Progress value={pct} />
                          <div className="ll-num flex items-center justify-between text-xs tabular-nums text-ink-muted">
                            <span>{tn("kg.attemptsLabel", "练习 {count} 次", { count: node.attempts })}</span>
                            <span
                              data-testid={`kg-node-mistake-count-${node.id}`}
                              className={(node.mistakeCount ?? 0) > 0 ? "font-medium text-red" : undefined}
                            >
                              {tn("kg.mistakesLabel", "关联错题 {count} 道", { count: node.mistakeCount ?? 0 })}
                            </span>
                          </div>
                        </IndexCardContent>
                      </IndexCard>
                    </Button>
                  );
                };

                const totalLaneCount = lane.items.length + lane.unpracticedItems.length;
                return (
                  <div key={lane.key} className="space-y-3" data-testid={`kg-lane-${lane.key}`}>
                    <div className="flex items-center justify-between border-b border-line-soft pb-2">
                      <span className="font-hand text-base font-bold text-ink">{lane.title}</span>
                      <Badge variant="outline">
                        {lane.key === "weak" && lane.unpracticedItems.length > 0
                          ? `${lane.items.length} / ${totalLaneCount}`
                          : lane.items.length}
                      </Badge>
                    </div>
                    {lane.items.length === 0 && lane.unpracticedItems.length === 0 ? (
                      <p className="text-xs text-ink-muted">{tn("kg.laneEmpty", "本区域暂无节点")}</p>
                    ) : (
                      <div className="flex flex-col gap-3">
                        {lane.items.length > 0 ? (
                          lane.items.map(renderNodeCard)
                        ) : (
                          <p className="text-xs text-ink-muted">
                            {tn("kg.noActiveWeak", "暂无已练习或含错题的薄弱知识点，可展开下方未开始练习列表查看全部。")}
                          </p>
                        )}
                        {lane.unpracticedItems.length > 0 ? (
                          <div
                            className="space-y-2.5 rounded-sm border border-dashed border-line-soft bg-paper-shade/25 p-2.5"
                            data-testid="kg-unpracticed-weak-section"
                          >
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              aria-expanded={unpracticedWeakExpanded}
                              data-testid="kg-unpracticed-weak-toggle"
                              onClick={() => setUnpracticedWeakExpanded((prev) => !prev)}
                              className="flex h-auto w-full items-center justify-between px-1.5 py-1 text-xs font-medium text-ink-soft hover:text-ink"
                            >
                              <span>
                                {locale === "en" ? (
                                  tn("kg.unpracticedToggle", "未开始练习（{count} 个）", {
                                    count: lane.unpracticedItems.length,
                                  })
                                ) : (
                                  <>未开始练习（{lane.unpracticedItems.length} 个）</>
                                )}
                              </span>
                              <span className="inline-flex items-center gap-1 text-ink-muted">
                                <span>{unpracticedWeakExpanded ? tn("kg.collapse", "收起") : tn("kg.expand", "展开查看")}</span>
                                {unpracticedWeakExpanded ? (
                                  <ChevronUp className="size-3.5" />
                                ) : (
                                  <ChevronDown className="size-3.5" />
                                )}
                              </span>
                            </Button>
                            {unpracticedWeakExpanded ? (
                              <div
                                className="flex flex-col gap-2.5"
                                data-testid="kg-unpracticed-weak-list"
                              >
                                {lane.unpracticedItems.map(renderNodeCard)}
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </Paper>
      )}

      {/* 学习成长曲线与薄弱点建议卡 */}
      {progressError ? (
        <Alert variant="destructive" data-testid="kg-progress-error-alert">
          <AlertCircle className="size-4" />
          <AlertTitle>{tn("kg.progressErrorTitle", "学习成长数据加载失败")}</AlertTitle>
          <AlertDescription className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>{progressError}</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="kg-progress-retry-btn"
              onClick={() => void loadData(subject)}
            >
              <RotateCcw className="size-3.5" />
              <span>{tn("kg.retry", "重新加载")}</span>
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <IndexCard seed="student-growth-curve" rules="none" className="h-full max-w-none">
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center gap-2 font-hand text-lg font-bold text-ink">
                <TrendingUp className="size-4 text-ink-you" />
                <span>{tn("kg.growthCurveTitle", "近期学习成长曲线")}</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent>
              {trendData.length === 0 ? (
                <Empty data-testid="kg-trend-empty">
                  <EmptyMedia pose="write" size={72} seed="student-kg-trend-empty" />
                  <EmptyHeader>
                    <EmptyTitle>{tn("kg.trendEmptyTitle", "暂无成绩趋势记录")}</EmptyTitle>
                    <EmptyDescription>
                      {tn("kg.trendEmptyDesc", "完成作业或测验批改后，这里会自动绘制你的真实得分率变化曲线。")}
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <ChartContainer config={TREND_CHART_CONFIG} className="h-56 w-full">
                  <AreaChart
                    data={trendData}
                    xKey="label"
                    series={["percent"]}
                    showGrid
                    label={tn("kg.growthCurveTitle", "近期作业与测验得分率变化")}
                  />
                </ChartContainer>
              )}
            </IndexCardContent>
          </IndexCard>
        </div>

        <div className="flex flex-col gap-4 lg:col-span-5">
          <IndexCard seed="student-subject-mastery" rules="none" className="max-w-none">
            <IndexCardHeader>
              <IndexCardTitle className="font-hand text-lg font-bold text-ink">
                {tn("kg.subjectMasteryTitle", "各学科掌握度分布")}
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent>
              {subjectMasteryData.length === 0 ? (
                <Empty data-testid="kg-subject-mastery-empty">
                  <EmptyMedia pose="search" size={64} seed="student-kg-mastery-empty" />
                  <EmptyHeader>
                    <EmptyTitle>{tn("kg.subjectMasteryEmptyTitle", "暂无学科掌握度数据")}</EmptyTitle>
                    <EmptyDescription>
                      {tn("kg.subjectMasteryEmptyDesc", "完成学科作业或错题复盘后，各学科真实掌握度分布将在此呈现。")}
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <ChartContainer config={SUBJECT_CHART_CONFIG} className="h-44 w-full">
                  <BarChart
                    data={subjectMasteryData}
                    xKey="subject"
                    series={["masteryPercent"]}
                    showValues
                    showGrid
                    label={tn("kg.subjectMasteryTitle", "各学科掌握度柱状图")}
                  />
                </ChartContainer>
              )}
            </IndexCardContent>
          </IndexCard>

          <StickyNote color="yellow" seed="kg-advice-note" tilt={false}>
            <StickyNoteTitle className="flex items-center gap-1.5 text-base font-bold">
              <Compass className="size-4 text-marker" />
              <span>{tn("kg.weeklyAdviceTitle", "本周巩固建议")}</span>
            </StickyNoteTitle>
            <StickyNoteContent className="space-y-3 text-sm leading-relaxed">
              <p>
                {primaryAdviceNode
                  ? tn("kg.adviceWithNode", "建议先巩固「{name}」，再搭配 2 道同类变式练习，掌握度提升最快。", {
                      name: locale === "en" ? primaryAdviceNode.nameEn || primaryAdviceNode.nameZh : primaryAdviceNode.nameZh,
                    })
                  : tn("kg.adviceAllSolid", "目前各学科基础扎实，可以尝试在苏格拉底助教中挑战一道综合拓展题！")}
              </p>
              {onLaunchTutor ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={isExamLocked}
                  data-testid="knowledge-launch-tutor-btn"
                  onClick={() =>
                    onLaunchTutor(
                      primaryAdviceNode
                        ? {
                            subject: primaryAdviceNode.subjectZh,
                            knowledgePoint: primaryAdviceNode.nameZh,
                            sourceTab: "mistakes",
                            sourceLabel: `知识掌握 · ${primaryAdviceNode.nameZh}`,
                            prompt: `请用启发式提问帮我梳理薄弱知识点「${primaryAdviceNode.nameZh}」的核心思路与前置基础。`,
                          }
                        : {
                            sourceTab: "mistakes",
                            sourceLabel: "知识掌握与学情",
                            prompt: "请结合我当前的知识掌握情况，给我出一道综合拓展题并分步启发引导。",
                          },
                    )
                  }
                >
                  <Sparkles className="size-3.5 text-marker" />
                  <span>{tn("kg.launchTutorBtn", "唤起苏格拉底助教")}</span>
                </Button>
              ) : null}
            </StickyNoteContent>
          </StickyNote>
        </div>
      </div>

      {/* 右侧活页知识点详情抽屉 */}
      <Sheet
        open={Boolean(selectedNode)}
        onOpenChange={(open) => {
          if (!open) setSelectedNode(null);
        }}
      >
        <SheetContent side="right" className="flex w-full flex-col overflow-hidden sm:max-w-md">
          {selectedNode ? (
            <ScrollCueContainer direction="vertical" className="min-h-0 flex-1" viewportClassName="h-full pr-1">
              <SheetHeader>
                <SheetTitle className="font-hand text-xl">
                  {locale === "en" ? selectedNode.nameEn || selectedNode.nameZh : selectedNode.nameZh}
                </SheetTitle>
                <SheetDescription>
                  {locale === "en" ? selectedNode.subjectEn || selectedNode.subjectZh : selectedNode.subjectZh} · {masteryBandLabel(selectedNode.masteryBand)}
                </SheetDescription>
              </SheetHeader>

              <div className="mt-5 space-y-4">
                <IndexCard seed={`sheet-node-${selectedNode.id}`} rules="none" className="min-h-0 max-w-none">
                  <IndexCardHeader>
                    <IndexCardTitle className="text-sm font-bold text-ink">
                      {tn("kg.sheetMasteryCardTitle", "当前掌握进度评估")}
                    </IndexCardTitle>
                  </IndexCardHeader>
                  <IndexCardContent className="space-y-3">
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-ink-muted">{tn("kg.masteryLabel", "掌握度")}</span>
                      <span className="font-hand text-xl font-bold text-ink">
                        {Math.round(selectedNode.pKnow * 100)}%
                      </span>
                    </div>
                    <Progress value={Math.round(selectedNode.pKnow * 100)} />
                    <div className="flex items-center justify-between text-xs text-ink-muted">
                      <span>{tn("kg.totalAttempts", "累计练习 {count} 次", { count: selectedNode.attempts })}</span>
                      <span>{tn("kg.correctAttempts", "答对 {count} 次", { count: selectedNode.correctCount })}</span>
                      <span
                        data-testid="kg-sheet-mistake-count"
                        className={(selectedNode.mistakeCount ?? 0) > 0 ? "font-medium text-red" : undefined}
                      >
                        {tn("kg.mistakesLabel", "关联错题 {count} 道", { count: selectedNode.mistakeCount ?? 0 })}
                      </span>
                    </div>
                  </IndexCardContent>
                  <IndexCardFooter className="flex flex-wrap gap-2">
                    {onLaunchTutor ? (
                      <Button
                        type="button"
                        size="sm"
                        disabled={isExamLocked}
                        onClick={() => {
                          onLaunchTutor({
                            subject: selectedNode.subjectZh,
                            knowledgePoint: selectedNode.nameZh,
                            prompt: `请用苏格拉底提问法帮我梳理「${selectedNode.nameZh}」的核心思路与常见易错点。`,
                          });
                          setSelectedNode(null);
                        }}
                      >
                        <Sparkles className="size-4" />
                        <span>{tn("kg.socraticTutorBtn", "苏格拉底启发辅导")}</span>
                      </Button>
                    ) : null}
                    {onOpenTextbook && (selectedNode.textbookId || selectedNode.chapterId) ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="kg-sheet-open-textbook-btn"
                        onClick={() => {
                          onOpenTextbook({
                            textbookId: selectedNode.textbookId ?? undefined,
                            chapterId: selectedNode.chapterId ?? undefined,
                            entityLabel: selectedNode.nameZh,
                          });
                          setSelectedNode(null);
                        }}
                      >
                        <BookOpen className="size-4" />
                        <span>{tn("kg.openTextbookBtn", "翻回教材章节")}</span>
                      </Button>
                    ) : null}
                    {onNavigateMistakes ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="kg-sheet-go-mistakes-btn"
                        onClick={() => {
                          onNavigateMistakes({
                            subject: selectedNode.subjectZh,
                            knowledgePoint: selectedNode.nameZh,
                            nodeId: selectedNode.id,
                            textbookId: selectedNode.textbookId ?? undefined,
                            chapterId: selectedNode.chapterId ?? undefined,
                            chapterTitle: selectedNode.chapterId ? selectedNode.nameZh : undefined,
                          });
                          setSelectedNode(null);
                        }}
                      >
                        <BookMarked className="size-4" />
                        <span>
                          {(selectedNode.mistakeCount ?? 0) > 0
                            ? `${tn("kg.goMistakesBtn", "去错题本巩固")} (${selectedNode.mistakeCount})`
                            : tn("kg.goMistakesBtn", "去错题本巩固")}
                        </span>
                      </Button>
                    ) : null}
                  </IndexCardFooter>
                </IndexCard>

                {selectedNode.description ? (
                  <Paper stock="slip" seed="node-desc-slip" className="space-y-1 p-4">
                    <p className="text-xs font-bold text-ink-muted">{tn("kg.nodeDescriptionTitle", "知识点说明")}</p>
                    <p className="text-sm leading-relaxed text-ink-soft">
                      {selectedNode.description}
                    </p>
                  </Paper>
                ) : null}

                <Separator />

                <div className="space-y-2">
                  <p className="font-hand text-base font-bold text-ink">{tn("kg.prerequisitesTitle", "前置基础知识点")}</p>
                  {selectedPrerequisites.length === 0 ? (
                    <p className="text-xs text-ink-muted">{tn("kg.noPrerequisites", "这是本单元的基础起点知识点，可直接开始学习。")}</p>
                  ) : (
                    <div className="space-y-2">
                      {selectedPrerequisites.map((pre) => (
                        <Paper
                          key={pre.id}
                          stock="slip"
                          seed={`pre-${pre.id}`}
                          className="flex items-center justify-between p-3"
                        >
                          <div>
                            <p className="font-hand text-sm font-bold text-ink">
                              {locale === "en" ? pre.nameEn || pre.nameZh : pre.nameZh}
                            </p>
                            <p className="text-xs text-ink-muted">
                              {tn("kg.masteryLabel", "掌握度")} {Math.round(pre.pKnow * 100)}%
                            </p>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setSelectedNode(pre)}
                          >
                            <span>{tn("kg.viewNode", "查看")}</span>
                            <ArrowRight className="size-3.5" />
                          </Button>
                        </Paper>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </ScrollCueContainer>
          ) : null}
        </SheetContent>
      </Sheet>
    </div>
  );
}
