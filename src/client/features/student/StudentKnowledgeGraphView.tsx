import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  BookMarked,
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
import { WorkbenchSectionSkeleton } from "@/features/shared/workbench-primitives";
import {
  masteryBandLabel,
  type StudentTabId,
  type TutorLaunchContext,
} from "./shared";
import type { StudentKnowledgeGraphFocusContext } from "./studentViewAssistantContext";

export interface StudentKnowledgeGraphViewProps {
  embedded?: boolean;
  userId?: string | null;
  studentId?: string | null;
  studentName?: string | null;
  isExamLocked?: boolean;
  onNavigateMistakes?: () => void;
  onLaunchTutor?: (ctx: TutorLaunchContext) => void;
  onNavigateTab?: (tab: StudentTabId) => void;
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

export function StudentKnowledgeGraphView({
  embedded = false,
  isExamLocked = false,
  onNavigateMistakes,
  onLaunchTutor,
  onFocusContextChange,
}: StudentKnowledgeGraphViewProps) {
  const [loading, setLoading] = useState(true);
  const [subject, setSubject] = useState<string>("all");
  const [graph, setGraph] = useState<KnowledgeGraphResponse | null>(null);
  const [progress, setProgress] = useState<StudentProgressResponse | null>(null);
  const [graphError, setGraphError] = useState<string | null>(null);
  const [progressError, setProgressError] = useState<string | null>(null);
  const [selectedNode, setSelectedNode] = useState<KnowledgeGraphNode | null>(null);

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
    return {
      weak: nodes.filter((n) => n.masteryBand === "weak"),
      developing: nodes.filter((n) => n.masteryBand === "developing"),
      mastered: nodes.filter((n) => n.masteryBand === "mastered"),
    };
  }, [nodes]);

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
      <Paper stock="paper" rules="ruled" seed="student-kg-header" className="space-y-4 p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            {embedded ? (
              <h2 className="font-hand text-xl font-bold text-ink">
                学科知识掌握与前置依赖诊断
              </h2>
            ) : (
              <h2 className="font-hand text-2xl font-bold text-ink">
                方格纸知识图谱与学习成长档案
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
              <p className="text-xs text-ink-muted">已扎实掌握</p>
              <p className="font-hand text-2xl font-bold text-green">{summary.mastered} 个</p>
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
              <p className="text-xs text-ink-muted">稳步巩固中</p>
              <p className="font-hand text-2xl font-bold text-ink-you">{summary.developing} 个</p>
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
              <p className="text-xs text-ink-muted">优先待加强</p>
              <p className="font-hand text-2xl font-bold text-red">{summary.weak} 个</p>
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

      {/* 方格纸知识图谱画布 */}
      {loading ? (
        <WorkbenchSectionSkeleton rows={3} seed="student-skeleton-sheet" />
      ) : (
        <Paper
          stock="graph"
          rules="graph"
          seed="student-kg-canvas"
          className="space-y-6 p-5 sm:p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <GitBranch className="size-4 text-ink-you" />
              <h2 className="font-hand text-xl font-bold text-ink">学科知识点手绘方格地图</h2>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge variant="destructive">待加强</Badge>
              <Badge variant="secondary">巩固中</Badge>
              <Badge variant="outline">已掌握</Badge>
            </div>
          </div>

          {graphError ? (
            <Alert variant="destructive" data-testid="kg-graph-error-alert">
              <AlertCircle className="size-4" />
              <AlertTitle>知识图谱加载失败</AlertTitle>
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
                  <span>重新加载</span>
                </Button>
              </AlertDescription>
            </Alert>
          ) : nodes.length === 0 ? (
            <Empty>
              <EmptyMedia pose="search" size={84} seed="student-kg-empty-mascot" />
              <EmptyHeader>
                <EmptyTitle>当前学科暂无知识点图谱</EmptyTitle>
                <EmptyDescription>
                  完成随堂作业或收录错题后，知识地图会自动点亮你的学习足迹。
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
              {(
                [
                  { key: "weak", title: "优先突破区", items: groupedNodes.weak, ink: "red" as const },
                  {
                    key: "developing",
                    title: "稳步巩固区",
                    items: groupedNodes.developing,
                    ink: "ink-you" as const,
                  },
                  {
                    key: "mastered",
                    title: "已掌握基石区",
                    items: groupedNodes.mastered,
                    ink: "green" as const,
                  },
                ] as const
              ).map((lane) => (
                <div key={lane.key} className="space-y-3">
                  <div className="flex items-center justify-between border-b border-line-soft pb-2">
                    <span className="font-hand text-base font-bold text-ink">{lane.title}</span>
                    <Badge variant="outline">{lane.items.length}</Badge>
                  </div>
                  {lane.items.length === 0 ? (
                    <p className="text-xs text-ink-muted">本区域暂无节点</p>
                  ) : (
                    <div className="flex flex-col gap-3">
                      {lane.items.map((node) => {
                        const pct = Math.round(Math.max(0, Math.min(1, node.pKnow)) * 100);
                        return (
                          <Button
                            key={node.id}
                            type="button"
                            variant="ghost"
                            onClick={() => setSelectedNode(node)}
                            className="block h-auto w-full p-0 text-left font-normal whitespace-normal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <IndexCard seed={`kg-node-${node.id}`} hole>
                              <IndexCardHeader className="flex flex-row items-start justify-between gap-2 pb-2">
                                <div className="min-w-0">
                                  <p className="text-xs text-ink-muted">{node.subjectZh}</p>
                                  <IndexCardTitle className="font-hand text-base font-bold text-ink">
                                    {node.nameZh}
                                  </IndexCardTitle>
                                </div>
                                <Stamp
                                  text={`${pct}%`}
                                  shape="rect"
                                  ink={lane.ink}
                                  w={52}
                                  h={24}
                                  tilt={-2}
                                  seed={`kg-node-stamp-${node.id}`}
                                />
                              </IndexCardHeader>
                              <IndexCardContent className="space-y-1.5 pt-0">
                                <Progress value={pct} />
                                <div className="ll-num flex items-center justify-between text-xs tabular-nums text-ink-muted">
                                  <span>练习 {node.attempts} 次</span>
                                  <span>关联错题 {node.mistakeCount ?? 0} 道</span>
                                </div>
                              </IndexCardContent>
                            </IndexCard>
                          </Button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </Paper>
      )}

      {/* 学习成长曲线与薄弱点建议卡 */}
      {progressError ? (
        <Alert variant="destructive" data-testid="kg-progress-error-alert">
          <AlertCircle className="size-4" />
          <AlertTitle>学习成长数据加载失败</AlertTitle>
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
              <span>重新加载</span>
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <IndexCard seed="student-growth-curve" hole className="h-full">
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center gap-2 font-hand text-lg font-bold text-ink">
                <TrendingUp className="size-4 text-ink-you" />
                <span>近期学习成长曲线</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent>
              {trendData.length === 0 ? (
                <Empty data-testid="kg-trend-empty">
                  <EmptyMedia pose="write" size={72} seed="student-kg-trend-empty" />
                  <EmptyHeader>
                    <EmptyTitle>暂无成绩趋势记录</EmptyTitle>
                    <EmptyDescription>
                      完成作业或测验批改后，这里会自动绘制你的真实得分率变化曲线。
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
                    label="近期作业与测验得分率变化"
                  />
                </ChartContainer>
              )}
            </IndexCardContent>
          </IndexCard>
        </div>

        <div className="flex flex-col gap-4 lg:col-span-5">
          <IndexCard seed="student-subject-mastery" hole>
            <IndexCardHeader>
              <IndexCardTitle className="font-hand text-lg font-bold text-ink">
                各学科掌握度分布
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent>
              {subjectMasteryData.length === 0 ? (
                <Empty data-testid="kg-subject-mastery-empty">
                  <EmptyMedia pose="search" size={64} seed="student-kg-mastery-empty" />
                  <EmptyHeader>
                    <EmptyTitle>暂无学科掌握度数据</EmptyTitle>
                    <EmptyDescription>
                      完成学科作业或错题复盘后，各学科真实掌握度分布将在此呈现。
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
                    label="各学科掌握度柱状图"
                  />
                </ChartContainer>
              )}
            </IndexCardContent>
          </IndexCard>

          <StickyNote color="yellow" seed="kg-advice-note" tilt={false}>
            <StickyNoteTitle className="flex items-center gap-1.5 text-base font-bold">
              <Compass className="size-4 text-marker" />
              <span>本周巩固建议</span>
            </StickyNoteTitle>
            <StickyNoteContent className="space-y-3 text-sm leading-relaxed">
              <p>
                {groupedNodes.weak[0]
                  ? `建议先巩固「${groupedNodes.weak[0].nameZh}」，再搭配 2 道同类变式练习，掌握度提升最快。`
                  : "目前各学科基础扎实，可以尝试在苏格拉底助教中挑战一道综合拓展题！"}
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
                      groupedNodes.weak[0]
                        ? {
                            subject: groupedNodes.weak[0].subjectZh,
                            knowledgePoint: groupedNodes.weak[0].nameZh,
                            sourceTab: "mistakes",
                            sourceLabel: `知识掌握 · ${groupedNodes.weak[0].nameZh}`,
                            prompt: `请用启发式提问帮我梳理薄弱知识点「${groupedNodes.weak[0].nameZh}」的核心思路与前置基础。`,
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
                  <span>唤起苏格拉底助教</span>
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
                <SheetTitle className="font-hand text-xl">{selectedNode.nameZh}</SheetTitle>
                <SheetDescription>
                  {selectedNode.subjectZh} · {masteryBandLabel(selectedNode.masteryBand)}
                </SheetDescription>
              </SheetHeader>

              <div className="mt-5 space-y-4">
                <IndexCard seed={`sheet-node-${selectedNode.id}`} hole>
                  <IndexCardHeader>
                    <IndexCardTitle className="text-sm font-bold text-ink">
                      当前掌握进度评估
                    </IndexCardTitle>
                  </IndexCardHeader>
                  <IndexCardContent className="space-y-3">
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-ink-muted">掌握度</span>
                      <span className="font-hand text-xl font-bold text-ink">
                        {Math.round(selectedNode.pKnow * 100)}%
                      </span>
                    </div>
                    <Progress value={Math.round(selectedNode.pKnow * 100)} />
                    <div className="flex items-center justify-between text-xs text-ink-muted">
                      <span>累计练习 {selectedNode.attempts} 次</span>
                      <span>答对 {selectedNode.correctCount} 次</span>
                      <span>关联错题 {selectedNode.mistakeCount ?? 0} 道</span>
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
                        <span>苏格拉底启发辅导</span>
                      </Button>
                    ) : null}
                    {onNavigateMistakes ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          onNavigateMistakes();
                          setSelectedNode(null);
                        }}
                      >
                        <BookMarked className="size-4" />
                        <span>去错题本巩固</span>
                      </Button>
                    ) : null}
                  </IndexCardFooter>
                </IndexCard>

                {selectedNode.description ? (
                  <Paper stock="slip" seed="node-desc-slip" className="space-y-1 p-4">
                    <p className="text-xs font-bold text-ink-muted">知识点说明</p>
                    <p className="text-sm leading-relaxed text-ink-soft">
                      {selectedNode.description}
                    </p>
                  </Paper>
                ) : null}

                <Separator />

                <div className="space-y-2">
                  <p className="font-hand text-base font-bold text-ink">前置基础知识点</p>
                  {selectedPrerequisites.length === 0 ? (
                    <p className="text-xs text-ink-muted">这是本单元的基础起点知识点，可直接开始学习。</p>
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
                            <p className="font-hand text-sm font-bold text-ink">{pre.nameZh}</p>
                            <p className="text-xs text-ink-muted">
                              掌握度 {Math.round(pre.pKnow * 100)}%
                            </p>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setSelectedNode(pre)}
                          >
                            <span>查看</span>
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
