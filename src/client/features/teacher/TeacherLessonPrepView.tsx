import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  Download,
  FileText,
  FolderOpen,
  Layers,
  Printer,
  Save,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  buildLessonPlanPrintModel,
  hasRichDocMarker,
  type LessonPlanPrintSource,
} from "@/lib/lesson-plan-document";
import type {
  ClassMistakesAnalyticsResponse,
  LessonPlanItem,
  SchoolClassSummary,
  WorkbenchTextbookItem,
} from "@shared/types";
import {
  createLessonPlan,
  deleteLessonPlan,
  fetchClassMistakesAnalyticsApi,
  fetchWorkbenchTextbooks,
  generateLessonPlanAI,
  listLessonPlans,
  streamAIChat,
  updateLessonPlan,
} from "@/api";
import { InlineContextualAgentBar } from "@/features/agent/InlineContextualAgentBar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notebook, NotebookTitle } from "@/components/ui/notebook";
import { Paper } from "@/components/ui/paper";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import {
  StickyNote,
  StickyNoteContent,
  StickyNoteFooter,
  StickyNoteTitle,
} from "@/components/ui/sticky-note";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  ClassContextBar,
  formatShortDate,
  handleTeacherAgentCardAction,
  shouldRefreshOnAgentActionUpdate,
  useSandboxWriteGuard,
  type TeacherTabId,
} from "./shared";

export interface TeacherLessonPrepViewProps {
  classes: SchoolClassSummary[];
  selectedClassId: string;
  onSelectClassId: (classId: string) => void;
  currentUserId?: string;
  onNavigateTab?: (tab: TeacherTabId) => void;
  onRefreshWorkspace?: () => void;
}

type TierKey = "general" | "foundation" | "advanced" | "challenge";

const TIER_META: Record<TierKey, { label: string; hint: string }> = {
  general: { label: "通用主教案", hint: "面向全班的完整课堂推进与板书脚本" },
  foundation: { label: "基础层", hint: "概念支架、例题分步拆解与低门槛练习" },
  advanced: { label: "进阶层", hint: "变式迁移、综合探究与一题多解" },
  challenge: { label: "挑战层", hint: "跨知识拓展、开放建模与压轴思维题" },
};

export function TeacherLessonPrepView({
  classes,
  selectedClassId,
  onSelectClassId,
  currentUserId,
  onNavigateTab,
  onRefreshWorkspace,
}: TeacherLessonPrepViewProps) {
  const { guardWrite } = useSandboxWriteGuard();
  const activeClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? classes[0] ?? null,
    [classes, selectedClassId],
  );

  const [plans, setPlans] = useState<LessonPlanItem[]>([]);
  const [activePlanId, setActivePlanId] = useState<string | null>(null);
  const [textbooks, setTextbooks] = useState<WorkbenchTextbookItem[]>([]);
  const [mistakes, setMistakes] = useState<ClassMistakesAnalyticsResponse | null>(null);

  // Canvas fields
  const [topic, setTopic] = useState("二次函数的图像与性质（第一课时）");
  const [subject, setSubject] = useState(activeClass?.subject || "数学");
  const [duration, setDuration] = useState("45");
  const [objectivesText, setObjectivesText] = useState(
    "1. 理解二次函数 y=ax²+bx+c 的对称轴与顶点坐标公式\n2. 能通过配方法将一般式化为顶点式并画出草图\n3. 结合高频错题辨析开口方向与增减性",
  );
  const [keyPointsText, setKeyPointsText] = useState("顶点式配方法、对称轴与最值判定、图像平移规律");
  const [tierTab, setTierTab] = useState<TierKey>("general");
  const [tierContent, setTierContent] = useState<Record<TierKey, string>>({
    general:
      "【导入 5min】通过投篮抛物线轨迹引出二次函数图像特征。\n【新授 20min】从 y=ax² 到 y=a(x-h)²+k，板书配方法核心三步。\n【例题精讲 12min】结合本班高频错题，示范符号陷阱排查。\n【课堂小结与布置分层作业 8min】学生口述顶点公式，完成活页小测。",
    foundation:
      "• 提供配方法填空脚手架卡片，先练系数 a=1 的标准题型\n• 列表描点画 y=(x-1)²-2，直观标出顶点与对称轴",
    advanced:
      "• 讨论含参数 m 的二次函数在给定闭区间 [0, 3] 上的最值分类讨论\n• 完成 2 道图像与系数 a,b,c 符号综合判断题",
    challenge:
      "• 探究抛物线与一次函数交点围成的三角形面积最值问题\n• 尝试用数形结合思想构造生活应用建模题",
  });
  const [selectedTextbookId, setSelectedTextbookId] = useState<string>("");
  const [metaOpen, setMetaOpen] = useState(true);
  const [libraryOpen, setLibraryOpen] = useState(false);

  const [saving, setSaving] = useState(false);
  const [generatingAI, setGeneratingAI] = useState(false);
  const [streamingRewrite, setStreamingRewrite] = useState(false);
  const [printTimestamp, setPrintTimestamp] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const loadData = useCallback(async () => {
    const [plansRes, tbRes, mistakeRes] = await Promise.allSettled([
      listLessonPlans(activeClass?.id),
      fetchWorkbenchTextbooks(),
      activeClass?.id ? fetchClassMistakesAnalyticsApi(activeClass.id, { limit: 6 }) : Promise.resolve(null),
    ]);

    if (plansRes.status === "fulfilled") {
      const list = plansRes.value.lessonPlans ?? [];
      setPlans(list);
      if (list.length > 0 && !activePlanId) {
        const first = list[0];
        setActivePlanId(first.id);
        setTopic(first.topic);
        setSubject(first.subject || activeClass?.subject || "数学");
        setDuration(String(first.durationMinutes || 45));
        if (first.objectives?.length) setObjectivesText(first.objectives.join("\n"));
        if (first.keyPoints?.length) setKeyPointsText(first.keyPoints.join("、"));
        setTierContent((prev) => ({
          ...prev,
          general:
            first.notes ||
            (first.teachingFlow ?? [])
              .map((s) => `【${s.phase} ${s.durationMinutes}min】${s.activity}`)
              .join("\n") ||
            prev.general,
          foundation:
            first.layeredPlan?.basic?.teachingFlowNotes ||
            first.differentiatedExercises?.find((e) => e.level === "foundation")?.prompt ||
            prev.foundation,
          advanced:
            first.layeredPlan?.standard?.teachingFlowNotes ||
            first.differentiatedExercises?.find((e) => e.level === "standard")?.prompt ||
            prev.advanced,
          challenge:
            first.layeredPlan?.challenge?.teachingFlowNotes ||
            first.differentiatedExercises?.find((e) => e.level === "challenge")?.prompt ||
            prev.challenge,
        }));
      }
    }
    if (tbRes.status === "fulfilled") {
      setTextbooks(tbRes.value.items ?? []);
    }
    if (mistakeRes.status === "fulfilled" && mistakeRes.value) {
      setMistakes(mistakeRes.value);
    }
  }, [activeClass?.id, activeClass?.subject, activePlanId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const selectLessonPlan = (plan: LessonPlanItem) => {
    setActivePlanId(plan.id);
    setTopic(plan.topic);
    setSubject(plan.subject || "数学");
    setDuration(String(plan.durationMinutes || 45));
    setObjectivesText((plan.objectives ?? []).join("\n"));
    setKeyPointsText((plan.keyPoints ?? []).join("、"));
    setTierContent((prev) => ({
      ...prev,
      general:
        plan.notes ||
        (plan.teachingFlow ?? [])
          .map((s) => `【${s.phase} ${s.durationMinutes}min】${s.activity}`)
          .join("\n"),
      foundation:
        plan.layeredPlan?.basic?.teachingFlowNotes ||
        plan.differentiatedExercises?.find((e) => e.level === "foundation")?.prompt ||
        prev.foundation,
      advanced:
        plan.layeredPlan?.standard?.teachingFlowNotes ||
        plan.differentiatedExercises?.find((e) => e.level === "standard")?.prompt ||
        prev.advanced,
      challenge:
        plan.layeredPlan?.challenge?.teachingFlowNotes ||
        plan.differentiatedExercises?.find((e) => e.level === "challenge")?.prompt ||
        prev.challenge,
    }));
    setSelectedTextbookId(plan.textbookId || "");
    setLibraryOpen(false);
    toast.success(`已载入教案《${plan.topic}》`);
  };

  const handleSavePlan = async () => {
    if (!guardWrite("保存活页教案")) return;
    if (!topic.trim()) {
      toast.error("请先填写课题名称");
      return;
    }
    setSaving(true);
    try {
      const payload = {
        classId: activeClass?.id ?? null,
        stage: activeClass?.stage ?? ("middle" as const),
        gradeLevel: activeClass?.gradeLevel ?? 9,
        subject: subject.trim() || "数学",
        topic: topic.trim(),
        durationMinutes: Math.max(15, Number(duration) || 45),
        objectives: objectivesText
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean),
        keyPoints: keyPointsText
          .split(/[、,，\n]/)
          .map((s) => s.trim())
          .filter(Boolean),
        difficultPoints: (mistakes?.knowledgeGroups ?? []).slice(0, 3).map((k) => k.knowledgePoint),
        teachingFlow: [
          {
            phase: "主课堂推进",
            durationMinutes: Math.max(15, Number(duration) || 45),
            activity: tierContent.general,
          },
        ],
        differentiatedExercises: [
          { level: "foundation" as const, prompt: tierContent.foundation, hint: "夯实核心概念" },
          { level: "standard" as const, prompt: tierContent.advanced, hint: "完成变式迁移" },
          { level: "challenge" as const, prompt: tierContent.challenge, hint: "综合思维拓展" },
        ],
        notes: tierContent.general,
        textbookId: selectedTextbookId || null,
      };

      if (activePlanId) {
        const res = await updateLessonPlan(activePlanId, payload);
        setPlans((prev) => prev.map((p) => (p.id === activePlanId ? res.lessonPlan : p)));
        toast.success("已更新活页教案");
      } else {
        const res = await createLessonPlan(payload);
        setActivePlanId(res.lessonPlan.id);
        setPlans((prev) => [res.lessonPlan, ...prev]);
        toast.success("已新建并保存活页教案");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存教案失败");
    } finally {
      setSaving(false);
    }
  };

  const handleAIGenerateFull = async () => {
    if (!guardWrite("AI 一键生成结构化教案")) return;
    if (!topic.trim()) {
      toast.error("请先输入课题名称");
      return;
    }
    setGeneratingAI(true);
    try {
      const res = await generateLessonPlanAI({
        classId: activeClass?.id,
        stage: activeClass?.stage ?? "middle",
        gradeLevel: activeClass?.gradeLevel ?? 9,
        subject: subject.trim() || "数学",
        topic: topic.trim(),
        durationMinutes: Math.max(15, Number(duration) || 45),
        textbookId: selectedTextbookId || null,
      });
      const plan = res.draft;
      setObjectivesText((plan.objectives ?? []).join("\n"));
      setKeyPointsText((plan.keyPoints ?? []).join("、"));
      const flowText = (plan.teachingFlow ?? [])
        .map((step) => `【${step.phase} ${step.durationMinutes}min】\n${step.activity}`)
        .join("\n\n");
      setTierContent((prev) => ({
        ...prev,
        general: flowText || plan.notes || prev.general,
        foundation: plan.differentiatedExercises?.[0]?.prompt || prev.foundation,
        advanced: plan.differentiatedExercises?.[1]?.prompt || prev.advanced,
        challenge: plan.differentiatedExercises?.[2]?.prompt || prev.challenge,
      }));
      toast.success("AI 已结合学情生成完整活页教案");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "AI 备课生成失败");
    } finally {
      setGeneratingAI(false);
    }
  };

  const handleStreamRewrite = async () => {
    if (!guardWrite("AI 流式润色当前分层教案")) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setStreamingRewrite(true);

    const currentText = tierContent[tierTab];
    let streamed = "";
    try {
      await streamAIChat(
        {
          role: "teacher",
          messages: [
            {
              role: "user",
              content: `请作为资深教研员，将以下「${TIER_META[tierTab].label}」教案内容润色得更清晰、可执行，直接输出正文：\n课题：${topic}\n内容：\n${currentText}`,
            },
          ],
        },
        {
          signal: controller.signal,
          onDelta: (delta) => {
            streamed += delta;
            setTierContent((prev) => ({ ...prev, [tierTab]: streamed }));
          },
        },
      );
      toast.success("已完成 AI 流式润色");
    } catch (err) {
      if (!(err instanceof Error && err.name === "AbortError")) {
        toast.error(err instanceof Error ? err.message : "流式润色失败");
      }
    } finally {
      setStreamingRewrite(false);
    }
  };

  const handleExportMarkdown = () => {
    const md = [
      `# ${topic}`,
      `- 班级：${activeClass?.className ?? "未指定"} | 学科：${subject} | 时长：${duration} 分钟`,
      "",
      "## 教学目标",
      objectivesText,
      "",
      "## 教学重点",
      keyPointsText,
      "",
      "## 通用主教案",
      tierContent.general,
      "",
      "## 分层设计",
      `### 基础层\n${tierContent.foundation}`,
      `### 进阶层\n${tierContent.advanced}`,
      `### 挑战层\n${tierContent.challenge}`,
    ].join("\n");
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${topic || "活页教案"}.md`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("已导出 Markdown 活页教案");
  };

  const handleDeletePlan = async (planId: string) => {
    if (!guardWrite("删除历史教案")) return;
    try {
      await deleteLessonPlan(planId);
      setPlans((prev) => prev.filter((p) => p.id !== planId));
      if (activePlanId === planId) setActivePlanId(null);
      toast.success("已移入回收站");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除失败");
    }
  };

  const weakPoints = useMemo(() => mistakes?.knowledgeGroups ?? [], [mistakes]);
  const activePlan = useMemo(
    () => plans.find((p) => p.id === activePlanId) ?? null,
    [plans, activePlanId],
  );

  const printSource = useMemo<LessonPlanPrintSource>(() => {
    const parsedObjectives = objectivesText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const parsedKeyPoints = keyPointsText
      .split(/[、,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const parsedDifficultPoints =
      weakPoints.length > 0
        ? weakPoints.slice(0, 3).map((k) => k.knowledgePoint)
        : (activePlan?.difficultPoints ?? []);

    const isRichNotes = hasRichDocMarker(tierContent.general);
    const useSavedStructuredFlow =
      !isRichNotes &&
      Boolean(activePlan?.teachingFlow && activePlan.teachingFlow.length > 1) &&
      tierContent.general.trim() === (activePlan?.notes ?? "").trim();

    return {
      topic: topic.trim() || "未命名教案",
      subject: subject.trim() || activeClass?.subject || "数学",
      gradeLevel: activeClass?.gradeLevel ?? activePlan?.gradeLevel ?? 9,
      className: activeClass?.className ?? "",
      durationMinutes: Math.max(15, Number(duration) || 45),
      objectives: parsedObjectives,
      keyPoints: parsedKeyPoints,
      difficultPoints: parsedDifficultPoints,
      teachingFlow: useSavedStructuredFlow ? (activePlan?.teachingFlow ?? []) : [],
      exercises: activePlan?.differentiatedExercises ?? [],
      layeredPlan: {
        basic: tierContent.foundation.trim()
          ? {
              objectives: activePlan?.layeredPlan?.basic?.objectives ?? [],
              teachingFlowNotes: tierContent.foundation.trim(),
            }
          : (activePlan?.layeredPlan?.basic ?? null),
        standard: tierContent.advanced.trim()
          ? {
              objectives: activePlan?.layeredPlan?.standard?.objectives ?? [],
              teachingFlowNotes: tierContent.advanced.trim(),
            }
          : (activePlan?.layeredPlan?.standard ?? null),
        challenge: tierContent.challenge.trim()
          ? {
              objectives: activePlan?.layeredPlan?.challenge?.objectives ?? [],
              teachingFlowNotes: tierContent.challenge.trim(),
            }
          : (activePlan?.layeredPlan?.challenge ?? null),
      },
      notes: tierContent.general,
    };
  }, [
    activeClass?.className,
    activeClass?.gradeLevel,
    activeClass?.subject,
    activePlan,
    duration,
    keyPointsText,
    objectivesText,
    subject,
    tierContent,
    topic,
    weakPoints,
  ]);

  const printModel = useMemo(() => buildLessonPlanPrintModel(printSource), [printSource]);

  const handlePrintLessonPlan = () => {
    flushSync(() => {
      setPrintTimestamp(new Date().toLocaleDateString("zh-CN"));
    });
    if (typeof window !== "undefined" && typeof window.print === "function") {
      window.print();
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="print-hidden flex flex-col gap-6">
      <ClassContextBar
        classes={classes}
        selectedClassId={selectedClassId}
        onSelectClassId={onSelectClassId}
        extra={
          <>
            <Button type="button" size="sm" variant="outline" onClick={() => setLibraryOpen(true)}>
              <FolderOpen className="size-4" />
              <span>教案库与教材 ({plans.length})</span>
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={handleExportMarkdown}>
              <Download className="size-4" />
              <span>导出教案</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="lesson-prep-print-btn"
              onClick={handlePrintLessonPlan}
            >
              <Printer className="size-4" />
              <span>打印讲义 / PDF</span>
            </Button>
            <Button type="button" size="sm" disabled={saving} onClick={() => void handleSavePlan()}>
              <Save className="size-4" />
              <span>{saving ? "保存中..." : "保存活页"}</span>
            </Button>
          </>
        }
      />

      {/* 主画布：左 8 栏 3 孔活页教案纸 + 右 4 栏暖黄学情依据便签 */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-8">
          <Notebook
            binding="spiral"
            side="start"
            rules="ruled"
            pages={2}
            seed="lesson-prep-notebook"
            className="w-full"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-xs text-ink-muted">AI 活页备课工作室 · 三孔教案纸</p>
                <NotebookTitle className="font-hand text-2xl font-bold text-ink">
                  {topic || "未命名教案"}
                </NotebookTitle>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={generatingAI}
                  onClick={() => void handleAIGenerateFull()}
                >
                  <Sparkles className="size-3.5" />
                  <span>{generatingAI ? "AI 生成中..." : "AI 生成教案"}</span>
                </Button>
                <Stamp
                  text={activePlanId ? "SAVED" : "DRAFT"}
                  shape="rect"
                  ink={activePlanId ? "green" : "ink-you"}
                  w={68}
                  h={26}
                  tilt={-2}
                  seed="lesson-status-stamp"
                />
              </div>
            </div>

            <Separator className="my-4" />

            {/* 折叠式课程信息与教材关联区 */}
            <Collapsible open={metaOpen} onOpenChange={setMetaOpen}>
              <div className="flex items-center justify-between">
                <span className="font-hand text-sm font-bold text-ink">课程元信息与教材关联</span>
                <CollapsibleTrigger asChild>
                  <Button type="button" variant="ghost" size="sm">
                    {metaOpen ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
                    <span>{metaOpen ? "收起信息" : "展开信息"}</span>
                  </Button>
                </CollapsibleTrigger>
              </div>
              <CollapsibleContent className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <Label htmlFor="lp-topic" className="text-xs">课题名称</Label>
                  <Input
                    id="lp-topic"
                    value={topic}
                    onChange={(e) => setTopic(e.target.value)}
                    placeholder="输入本节课课题..."
                    className="mt-1"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label htmlFor="lp-subject" className="text-xs">学科</Label>
                    <Input
                      id="lp-subject"
                      value={subject}
                      onChange={(e) => setSubject(e.target.value)}
                      className="mt-1"
                    />
                  </div>
                  <div>
                    <Label htmlFor="lp-duration" className="text-xs">时长(分)</Label>
                    <Input
                      id="lp-duration"
                      type="number"
                      value={duration}
                      onChange={(e) => setDuration(e.target.value)}
                      className="mt-1 tabular-nums"
                    />
                  </div>
                </div>
                <div className="sm:col-span-3">
                  <Label htmlFor="lp-obj" className="text-xs">核心教学目标（每行一条）</Label>
                  <Textarea
                    id="lp-obj"
                    rows={3}
                    value={objectivesText}
                    onChange={(e) => setObjectivesText(e.target.value)}
                    className="mt-1"
                  />
                </div>
                <div className="sm:col-span-3">
                  <Label htmlFor="lp-kp" className="text-xs">教学重难点</Label>
                  <Input
                    id="lp-kp"
                    value={keyPointsText}
                    onChange={(e) => setKeyPointsText(e.target.value)}
                    className="mt-1"
                  />
                </div>
              </CollapsibleContent>
            </Collapsible>

            <Separator className="my-4" />

            {/* 分层教学 Tabs：通用 / 基础 / 进阶 / 挑战 */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-hand text-sm font-bold text-ink">
                  <Layers className="size-4 text-ink-you" />
                  <span>分层教学活页正文</span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={streamingRewrite}
                  onClick={() => void handleStreamRewrite()}
                >
                  <Sparkles className="size-3.5" />
                  <span>{streamingRewrite ? "流式改写中..." : "AI 润色当前层"}</span>
                </Button>
              </div>

              <Tabs value={tierTab} onValueChange={(v) => setTierTab(v as TierKey)}>
                <TabsList className="w-full flex-wrap">
                  {(Object.keys(TIER_META) as TierKey[]).map((key) => (
                    <TabsTrigger key={key} value={key} className="flex-1">
                      {TIER_META[key].label}
                    </TabsTrigger>
                  ))}
                </TabsList>

                {(Object.keys(TIER_META) as TierKey[]).map((key) => (
                  <TabsContent key={key} value={key} className="mt-3 space-y-2">
                    <p className="text-xs text-ink-muted">{TIER_META[key].hint}</p>
                    <Textarea
                      rows={10}
                      value={tierContent[key]}
                      onChange={(e) =>
                        setTierContent((prev) => ({ ...prev, [key]: e.target.value }))
                      }
                      className="font-hand text-sm leading-7"
                      placeholder={`在此撰写${TIER_META[key].label}教学流程、板书与练习...`}
                    />
                  </TabsContent>
                ))}
              </Tabs>
            </div>
          </Notebook>
        </div>

        {/* 右侧：暖黄学情依据便签 + 快捷教材卡片 */}
        <div className="flex flex-col gap-4 lg:col-span-4">
          <StickyNote color="yellow" seed="lesson-weakpoint-sticky" tilt={-1} className="w-full max-w-none">
            <StickyNoteTitle className="flex items-center justify-between text-base font-bold">
              <span>班级学情与高频错题依据</span>
              <Badge variant="outline">{activeClass?.className ?? "默认班"}</Badge>
            </StickyNoteTitle>
            <StickyNoteContent className="mt-2 space-y-2.5 text-sm">
              {weakPoints.length > 0 ? (
                weakPoints.slice(0, 4).map((wp) => (
                  <div
                    key={wp.knowledgePoint}
                    className="flex items-center justify-between gap-2 border-b border-line-soft/60 pb-1.5"
                  >
                    <span className="font-medium text-ink">{wp.knowledgePoint}</span>
                    <Badge variant="secondary" className="tabular-nums">
                      错题 {wp.mistakeCount} 次
                    </Badge>
                  </div>
                ))
              ) : (
                <div className="space-y-1.5 text-xs leading-relaxed text-ink-soft">
                  <p>• 顶点式配方符号易错（建议板书对比正负号）</p>
                  <p>• 对称轴与闭区间最值讨论（进阶层重点演练）</p>
                  <p>• 抛物线平移口诀混淆（课前 3 分钟小测核验）</p>
                </div>
              )}
            </StickyNoteContent>
            <StickyNoteFooter className="mt-3 text-xs text-ink-muted">
              备课时自动将薄弱点注入教学重难点
            </StickyNoteFooter>
          </StickyNote>

          <Paper stock="index-card" seed="lesson-textbook-ref" className="space-y-3 p-4">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 font-hand text-sm font-bold text-ink">
                <BookOpen className="size-4 text-ink-you" />
                关联教材参考
              </span>
              <Button type="button" size="sm" variant="ghost" onClick={() => setLibraryOpen(true)}>
                切换
              </Button>
            </div>
            {textbooks.length > 0 ? (
              <div className="space-y-2">
                {textbooks.slice(0, 3).map((tb) => {
                  const chosen = selectedTextbookId === tb.textbook.id;
                  return (
                    <button
                      key={tb.textbook.id}
                      type="button"
                      onClick={() => setSelectedTextbookId(chosen ? "" : tb.textbook.id)}
                      className="flex w-full items-center justify-between rounded-sm border border-line-soft px-3 py-2 text-left text-xs hover:bg-paper-shade/60"
                    >
                      <span className="truncate font-medium text-ink">{tb.textbook.titleZh}</span>
                      {chosen ? <Badge variant="secondary">已关联</Badge> : null}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-ink-muted">
                当前工作台暂无已绑定的电子教材，可随时自由备课或导出 Markdown 教案。
              </p>
            )}
          </Paper>
        </div>
      </div>

      <InlineContextualAgentBar
        role="teacher"
        sectionLabel="活页备课工作室"
        activeTab="lesson-prep"
        classId={activeClass?.id ?? null}
        classNameLabel={activeClass?.className}
        userId={currentUserId || null}
        entities={[
          ...(activeClass
            ? [{ type: "class" as const, id: activeClass.id, label: activeClass.className }]
            : []),
          ...(activePlanId
            ? [{ type: "lesson_plan" as const, id: activePlanId, label: topic || "当前教案" }]
            : []),
        ]}
        contextSummary={`正在备课：《${topic}》（${subject} · ${duration} 分钟）`}
        quickPrompts={[
          `帮我为《${topic}》设计 3 道由浅入深的随堂检测题`,
          "把这份教案改写成 1 份简洁的课堂板书提纲",
        ]}
        onCardAction={(card, action) => handleTeacherAgentCardAction(card, action, onNavigateTab)}
        onActionUpdated={(action) => {
          if (shouldRefreshOnAgentActionUpdate(action)) {
            void loadData();
            onRefreshWorkspace?.();
          }
        }}
      />

      {/* 历史教案库与教材参考 Sheet */}
      <Sheet open={libraryOpen} onOpenChange={setLibraryOpen}>
        <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>历史教案库与教材参考</SheetTitle>
            <SheetDescription>点击任意历史活页教案载入编辑，或新建空白教案。</SheetDescription>
          </SheetHeader>

          <div className="mt-4 space-y-4">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="w-full"
              onClick={() => {
                setActivePlanId(null);
                setTopic("");
                setObjectivesText("");
                setKeyPointsText("");
                setLibraryOpen(false);
              }}
            >
              <FileText className="size-4" />
              <span>新建空白活页教案</span>
            </Button>

            {plans.length === 0 ? (
              <Empty seed="lesson-plans-empty">
                <EmptyHeader>
                  <EmptyTitle>教案库暂无历史记录</EmptyTitle>
                  <EmptyDescription>保存当前活页后，教案会自动归档至此。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="space-y-2.5">
                {plans.map((p) => (
                  <Paper
                    key={p.id}
                    stock="slip"
                    edge="cut"
                    tilt={false}
                    seed={`lp-item-${p.id}`}
                    className="flex items-start justify-between gap-2 p-3.5"
                  >
                    <button
                      type="button"
                      className="min-w-0 flex-1 text-left"
                      onClick={() => selectLessonPlan(p)}
                    >
                      <p className="truncate font-hand text-sm font-bold text-ink">{p.topic}</p>
                      <p className="mt-0.5 text-xs text-ink-muted">
                        {p.subject} · {p.durationMinutes} 分钟 · 更新于 {formatShortDate(p.updatedAt)}
                      </p>
                    </button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="text-red"
                      onClick={() => void handleDeletePlan(p.id)}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </Paper>
                ))}
              </div>
            )}
          </div>
        </SheetContent>
      </Sheet>
      </div>

      {/* 专属打印讲义视图：屏幕态隐藏，@media print 下高对比度无损输出 */}
      <article
        className="lesson-plan-print-only"
        data-testid="lesson-plan-print-only"
        aria-label="教案打印讲义视图"
      >
        <header className="lesson-plan-print-header">
          <h1 className="lesson-plan-print-title">{printModel.meta.topic}</h1>
          <div className="lesson-plan-print-meta">
            <span>学科：{printModel.meta.subject}</span>
            {printModel.meta.gradeLabel ? <span>年级：{printModel.meta.gradeLabel}</span> : null}
            {printModel.meta.className ? <span>班级：{printModel.meta.className}</span> : null}
            <span>课时：{printModel.meta.durationMinutes} 分钟</span>
            <span>状态：{activePlanId ? "已保存教案" : "草稿快照"}</span>
          </div>
        </header>

        {printModel.isRichDocument ? (
          <section className="lesson-plan-print-section">
            <div
              className="lesson-rich-prose"
              dangerouslySetInnerHTML={{ __html: printModel.richBodyHtml }}
            />
          </section>
        ) : (
          <>
            {printModel.objectivesHtml.length > 0 ? (
              <section className="lesson-plan-print-section">
                <h2 className="lesson-plan-print-section-title">一、教学目标</h2>
                <ol className="lesson-plan-print-list">
                  {printModel.objectivesHtml.map((html, idx) => (
                    <li key={`obj-${idx}`} dangerouslySetInnerHTML={{ __html: html }} />
                  ))}
                </ol>
              </section>
            ) : null}

            {printModel.keyPointsHtml.length > 0 || printModel.difficultPointsHtml.length > 0 ? (
              <section className="lesson-plan-print-section">
                <h2 className="lesson-plan-print-section-title">二、教学重难点</h2>
                <div className="lesson-plan-print-grid">
                  {printModel.keyPointsHtml.length > 0 ? (
                    <div className="lesson-plan-print-card">
                      <h3 className="lesson-plan-print-card-title">教学重点</h3>
                      <ul className="lesson-plan-print-list">
                        {printModel.keyPointsHtml.map((html, idx) => (
                          <li key={`kp-${idx}`} dangerouslySetInnerHTML={{ __html: html }} />
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {printModel.difficultPointsHtml.length > 0 ? (
                    <div className="lesson-plan-print-card">
                      <h3 className="lesson-plan-print-card-title">教学难点（学情薄弱点）</h3>
                      <ul className="lesson-plan-print-list">
                        {printModel.difficultPointsHtml.map((html, idx) => (
                          <li key={`dp-${idx}`} dangerouslySetInnerHTML={{ __html: html }} />
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              </section>
            ) : null}

            {printModel.teachingFlow.length > 0 ? (
              <section className="lesson-plan-print-section">
                <h2 className="lesson-plan-print-section-title">三、教学流程</h2>
                {printModel.teachingFlow.map((step) => (
                  <div key={`flow-${step.index}`} className="lesson-plan-print-flow-step">
                    <h3 className="lesson-plan-print-card-title">
                      {step.index}. {step.phase}（{step.durationMinutes} 分钟）
                    </h3>
                    <div
                      className="lesson-rich-prose"
                      dangerouslySetInnerHTML={{ __html: step.activityHtml }}
                    />
                  </div>
                ))}
              </section>
            ) : null}

            {printModel.notesHtml ? (
              <section className="lesson-plan-print-section">
                <h2 className="lesson-plan-print-section-title">
                  {printModel.teachingFlow.length > 0 ? "教学反思与备注" : "三、教学流程与主教案"}
                </h2>
                <div
                  className="lesson-rich-prose"
                  dangerouslySetInnerHTML={{ __html: printModel.notesHtml }}
                />
              </section>
            ) : null}
          </>
        )}

        {printModel.layeredTiers.length > 0 ? (
          <section className="lesson-plan-print-section">
            <h2 className="lesson-plan-print-section-title">分层教学设计</h2>
            {printModel.layeredTiers.map((tier) => (
              <div key={`tier-${tier.key}`} className="lesson-plan-print-tier">
                <h3 className="lesson-plan-print-card-title">{tier.label}</h3>
                {tier.objectivesHtml.length > 0 ? (
                  <ul className="lesson-plan-print-list">
                    {tier.objectivesHtml.map((html, idx) => (
                      <li key={`tier-obj-${tier.key}-${idx}`} dangerouslySetInnerHTML={{ __html: html }} />
                    ))}
                  </ul>
                ) : null}
                {tier.notesHtml ? (
                  <div
                    className="lesson-rich-prose"
                    dangerouslySetInnerHTML={{ __html: tier.notesHtml }}
                  />
                ) : null}
              </div>
            ))}
          </section>
        ) : null}

        {printModel.exercises.length > 0 ? (
          <section className="lesson-plan-print-section">
            <h2 className="lesson-plan-print-section-title">课堂练习与作业设计</h2>
            {printModel.exercises.map((ex) => (
              <div key={`ex-${ex.index}`} className="lesson-plan-print-exercise">
                <h3 className="lesson-plan-print-card-title">
                  {ex.index}. [{ex.levelLabel}]
                </h3>
                <div
                  className="lesson-rich-prose"
                  dangerouslySetInnerHTML={{ __html: ex.promptHtml }}
                />
                {ex.hintHtml ? (
                  <p
                    className="lesson-plan-print-hint"
                    dangerouslySetInnerHTML={{ __html: `提示：${ex.hintHtml}` }}
                  />
                ) : null}
              </div>
            ))}
          </section>
        ) : null}

        <footer className="lesson-plan-print-footer">
          <span>三元教育活页备课讲义 · {printModel.meta.subject}</span>
          <span>{printTimestamp ? `打印日期：${printTimestamp}` : "A4 讲义打印视图"}</span>
        </footer>
      </article>
    </div>
  );
}
