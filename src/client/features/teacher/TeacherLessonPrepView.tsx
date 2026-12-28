import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  BookOpen,
  BookPlus,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Download,
  FileText,
  FolderOpen,
  Layers,
  Link2,
  ListTree,
  Plus,
  Printer,
  Save,
  Sparkles,
  Trash2,
  Unlink,
  Users,
  X,
} from "lucide-react";
import {
  buildLessonPlanPrintModel,
  hasRichDocMarker,
  type LessonPlanPrintSource,
} from "@/lib/lesson-plan-document";
import type {
  AssignmentQuestion,
  ClassMistakesAnalyticsResponse,
  ClassTextbookBindingItem,
  DocumentChunkItem,
  LessonPlanItem,
  LessonPlanToAssignmentDraft,
  RemediationLessonContext,
  SchoolClassSummary,
  TextbookChapterNode,
  TextbookSummary,
  WorkbenchTextbookItem,
} from "@shared/types";
import {
  createLessonPlan,
  deleteLessonPlan,
  fetchClassMistakesAnalyticsApi,
  fetchTextbookDetail,
  fetchTextbooks,
  fetchWorkbenchTextbooks,
  generateLessonPlanAI,
  listLessonPlans,
  updateLessonPlan,
} from "@/api";
import {
  deleteTextbookBindingApi,
  fetchDocumentChunksApi,
  fetchTextbookBindingsApi,
  openBuiltinTextbookReaderLightApi,
  upsertTextbookBindingApi,
} from "@/lib/textbook-chunks-api";
import {
  useRegisterAssistantContext,
  type AssistantContextPatch,
} from "@/features/agent/GlobalAssistantContext";
import { CustomTextbookWizardDialog } from "@/features/shared/CustomTextbookWizardDialog";
import { PrintableWorksheetDialog } from "@/features/shared/PrintableWorksheetDialog";
import type { PrintWorksheetItemSnapshot } from "@/lib/paper-scan-worksheet-api";
import { formatRemediationAdditionalContext } from "@/lib/remediation-context";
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
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notebook, NotebookTitle } from "@/components/ui/notebook";
import { Paper } from "@/components/ui/paper";
import { ScrollArea } from "@/components/ui/scroll-area";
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
import { LessonInlineEditor } from "./LessonInlineEditor";
import {
  formatShortDate,
  useSandboxWriteGuard,
  type TeacherTabId,
} from "./shared";
import { TeacherRecycleBinSheet } from "./TeacherRecycleBinSheet";

export interface TeacherLessonPrepViewProps {
  classes: SchoolClassSummary[];
  selectedClassId: string;
  onSelectClassId: (classId: string) => void;
  currentUserId?: string;
  onNavigateTab?: (tab: TeacherTabId) => void;
  onCreateAssignmentFromPlan?: (draft: LessonPlanToAssignmentDraft) => void;
  pendingRemediationContext?: RemediationLessonContext | null;
  onClearPendingRemediationContext?: () => void;
  onRefreshWorkspace?: () => void;
  initialLibraryTab?: "plans" | "textbook" | null;
  onClearInitialLibraryTab?: () => void;
}

export function buildLessonPlanToAssignmentDraft(input: {
  activePlanId?: string | null;
  topic: string;
  subject: string;
  textbookId?: string | null;
  chapterId?: string | null;
  keyPointsText: string;
  tierContent: { foundation: string; advanced: string; challenge: string };
  targetClassId?: string;
}): LessonPlanToAssignmentDraft {
  const knowledgePoints = input.keyPointsText
    .split(/[、,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const layers: Array<{ label: string; prompt: string; points: number }> = [
    { label: "基础层", prompt: input.tierContent.foundation.trim(), points: 30 },
    { label: "进阶层", prompt: input.tierContent.advanced.trim(), points: 35 },
    { label: "挑战层", prompt: input.tierContent.challenge.trim(), points: 35 },
  ];
  const questions: AssignmentQuestion[] = layers
    .filter((l) => l.prompt.length > 0)
    .map((l, idx) => ({
      id: `q_lp_${idx + 1}`,
      type: "short-answer",
      prompt: `【${l.label}】${l.prompt}`,
      points: l.points,
    }));

  const safeTopic = input.topic.trim() || "课堂分层练习";
  return {
    sourceLessonPlanId: input.activePlanId || undefined,
    titleZh: `${safeTopic} · 课后分层作业`,
    titleEn: `${safeTopic} Practice`,
    descriptionZh:
      knowledgePoints.length > 0
        ? `围绕本课重点（${knowledgePoints.join("、")}）布置的分层巩固作业，请按自身层级完成并写出关键推导步骤。`
        : `围绕《${safeTopic}》教案生成的课后分层巩固作业。`,
    subject: input.subject.trim() || undefined,
    textbookId: input.textbookId || null,
    chapterId: input.chapterId || null,
    knowledgePoints,
    questions,
    layerFilter: "all",
    targetClassId: input.targetClassId || undefined,
  };
}

type TierKey = "general" | "foundation" | "advanced" | "challenge";

const TIER_META: Record<TierKey, { label: string; hint: string }> = {
  general: { label: "通用主教案", hint: "面向全班的完整课堂推进与板书脚本" },
  foundation: { label: "基础层", hint: "概念支架、例题分步拆解与低门槛练习" },
  advanced: { label: "进阶层", hint: "变式迁移、综合探究与一题多解" },
  challenge: { label: "挑战层", hint: "跨知识拓展、开放建模与压轴思维题" },
};

export function flattenTextbookChapters(nodes: TextbookChapterNode[]): TextbookChapterNode[] {
  const result: TextbookChapterNode[] = [];
  for (const node of nodes) {
    result.push(node);
    if (node.children?.length) {
      result.push(...flattenTextbookChapters(node.children));
    }
  }
  return result;
}

export function hasTextbookPdf(textbook: TextbookSummary | null | undefined): boolean {
  if (!textbook) return false;
  if (typeof textbook.hasPdf === "boolean") {
    return textbook.hasPdf;
  }
  return Boolean(textbook.pdfUrl?.trim() || textbook.pdfFilename?.trim());
}

export const LESSON_PREP_CONTEXT_DEBOUNCE_MS = 280;

function areLessonPrepAssistantContextsEqual(
  prev: AssistantContextPatch,
  next: AssistantContextPatch,
): boolean {
  if (prev === next) return true;
  if (prev.sectionLabel !== next.sectionLabel || prev.contextSummary !== next.contextSummary) {
    return false;
  }
  const prevEntities = prev.entities ?? [];
  const nextEntities = next.entities ?? [];
  if (prevEntities.length !== nextEntities.length) return false;
  for (let i = 0; i < prevEntities.length; i += 1) {
    if (
      prevEntities[i].type !== nextEntities[i].type ||
      prevEntities[i].id !== nextEntities[i].id ||
      prevEntities[i].label !== nextEntities[i].label
    ) {
      return false;
    }
  }
  const prevPrompts = prev.quickPrompts ?? [];
  const nextPrompts = next.quickPrompts ?? [];
  if (prevPrompts.length !== nextPrompts.length) return false;
  for (let i = 0; i < prevPrompts.length; i += 1) {
    if (prevPrompts[i] !== nextPrompts[i]) return false;
  }
  return true;
}

export function TeacherLessonPrepView({
  classes,
  selectedClassId,
  onNavigateTab,
  onCreateAssignmentFromPlan,
  pendingRemediationContext,
  onClearPendingRemediationContext,
  initialLibraryTab,
  onClearInitialLibraryTab,
}: TeacherLessonPrepViewProps) {
  const { guardWrite } = useSandboxWriteGuard();
  const activeClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? classes[0] ?? null,
    [classes, selectedClassId],
  );

  const [plans, setPlans] = useState<LessonPlanItem[]>([]);
  const [activePlanId, setActivePlanId] = useState<string | null>(null);
  const activePlanIdRef = useRef<string | null>(null);
  const loadSeqRef = useRef(0);
  const prevClassIdRef = useRef<string | undefined>(activeClass?.id);
  const [textbooks, setTextbooks] = useState<WorkbenchTextbookItem[]>([]);
  const [catalogTextbooks, setCatalogTextbooks] = useState<TextbookSummary[]>([]);
  const [mistakes, setMistakes] = useState<ClassMistakesAnalyticsResponse | null>(null);
  const [classWorksheetOpen, setClassWorksheetOpen] = useState(false);

  const classWorksheetItems = useMemo<PrintWorksheetItemSnapshot[]>(
    () =>
      (mistakes?.frequentMistakes ?? []).map((fm) => ({
        id: fm.id,
        subject: fm.subject || activeClass?.subject || "综合",
        knowledgePoint: fm.knowledgePoint,
        questionText: fm.questionText,
        correctAnswer: fm.correctAnswer || "",
        errorReasons: fm.errorReasons ?? [],
        difficulty: fm.difficulty,
        studentRatio: fm.studentRatio,
        mistakeCount: fm.mistakeCount,
      })),
    [mistakes?.frequentMistakes, activeClass?.subject],
  );

  const setActivePlanIdSync = useCallback((nextId: string | null) => {
    activePlanIdRef.current = nextId;
    setActivePlanId(nextId);
  }, []);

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
  const [libraryTab, setLibraryTab] = useState<"plans" | "textbook">("plans");
  const [recycleBinOpen, setRecycleBinOpen] = useState(false);
  const [customWizardOpen, setCustomWizardOpen] = useState(false);
  const [textbookBindings, setTextbookBindings] = useState<ClassTextbookBindingItem[]>([]);
  const [loadingBindings, setLoadingBindings] = useState(false);
  const [bindingBusyClassId, setBindingBusyClassId] = useState<string | null>(null);
  const [bindingsPanelOpen, setBindingsPanelOpen] = useState(false);

  // Embedded textbook chapter reader state
  const [chapters, setChapters] = useState<TextbookChapterNode[]>([]);
  const [loadingChapters, setLoadingChapters] = useState(false);
  const [selectedChapterId, setSelectedChapterId] = useState<string>("");
  const [chapterChunks, setChapterChunks] = useState<DocumentChunkItem[]>([]);
  const [loadingChapterChunks, setLoadingChapterChunks] = useState(false);
  const chapterDetailCacheRef = useRef<Map<string, TextbookChapterNode[]>>(new Map());
  const textbookDocIdCacheRef = useRef<Map<string, string | null>>(new Map());

  const [saving, setSaving] = useState(false);
  const [generatingAI, setGeneratingAI] = useState(false);
  const [printTimestamp, setPrintTimestamp] = useState("");
  const [isPrintMounted, setIsPrintMounted] = useState(false);
  const [remediationNotes, setRemediationNotes] = useState("");
  const [remediationSourceLabel, setRemediationSourceLabel] = useState("");
  const [pendingOverwriteRemediation, setPendingOverwriteRemediation] =
    useState<RemediationLessonContext | null>(null);
  const hasUserEditedRef = useRef(false);

  const applyRemediationContext = useCallback(
    (ctx: RemediationLessonContext) => {
      setActivePlanIdSync(null);
      if (ctx.topic?.trim()) {
        setTopic(ctx.topic.trim());
      }
      if (ctx.subject?.trim()) {
        setSubject(ctx.subject.trim());
      }
      if (ctx.knowledgePoints && ctx.knowledgePoints.length > 0) {
        setKeyPointsText(ctx.knowledgePoints.join("、"));
      }
      if (ctx.textbookId !== undefined) {
        setSelectedTextbookId(ctx.textbookId || "");
      }
      if (ctx.chapterId !== undefined) {
        setSelectedChapterId(ctx.chapterId || "");
      }
      const formatted = formatRemediationAdditionalContext(ctx, "zh-CN");
      setRemediationNotes(formatted);
      setRemediationSourceLabel(ctx.sourceLabel || ctx.topic || "学情补救上下文");
      hasUserEditedRef.current = false;
      toast.success(`已注入补救备课上下文：《${ctx.topic}》`);
    },
    [setActivePlanIdSync],
  );

  useEffect(() => {
    if (!pendingRemediationContext) return;
    if (hasUserEditedRef.current) {
      setPendingOverwriteRemediation(pendingRemediationContext);
    } else {
      applyRemediationContext(pendingRemediationContext);
    }
    onClearPendingRemediationContext?.();
  }, [applyRemediationContext, onClearPendingRemediationContext, pendingRemediationContext]);

  const handleConvertPlanToAssignment = useCallback(() => {
    const draft = buildLessonPlanToAssignmentDraft({
      activePlanId,
      topic,
      subject,
      textbookId: selectedTextbookId || null,
      chapterId: selectedChapterId || null,
      keyPointsText,
      tierContent,
      targetClassId: activeClass?.id,
    });
    if (onCreateAssignmentFromPlan) {
      onCreateAssignmentFromPlan(draft);
      toast.success("已携带教材章节与分层练习跳转至作业布置草稿");
    } else {
      onNavigateTab?.("assignments");
    }
  }, [
    activeClass?.id,
    activePlanId,
    keyPointsText,
    onCreateAssignmentFromPlan,
    onNavigateTab,
    selectedChapterId,
    selectedTextbookId,
    subject,
    tierContent,
    topic,
  ]);

  const lessonPrepAssistantContext = useMemo<AssistantContextPatch>(
    () => ({
      sectionLabel: "活页备课",
      entities: [
        ...(activeClass
          ? [{ type: "class" as const, id: activeClass.id, label: activeClass.className }]
          : []),
        ...(activePlanId
          ? [{ type: "lesson_plan" as const, id: activePlanId, label: topic || "当前教案" }]
          : []),
      ],
      contextSummary: `正在备课：《${topic}》（${subject} · ${duration} 分钟）`,
      quickPrompts: [
        `帮我为《${topic}》设计 3 道由浅入深的随堂检测题`,
        "把这份教案改写成 1 份简洁的课堂板书提纲",
      ],
    }),
    [activeClass, activePlanId, duration, subject, topic],
  );

  const [debouncedAssistantContext, setDebouncedAssistantContext] =
    useState<AssistantContextPatch>(() => lessonPrepAssistantContext);

  useEffect(() => {
    if (areLessonPrepAssistantContextsEqual(debouncedAssistantContext, lessonPrepAssistantContext)) {
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedAssistantContext((prev) =>
        areLessonPrepAssistantContextsEqual(prev, lessonPrepAssistantContext)
          ? prev
          : lessonPrepAssistantContext,
      );
    }, LESSON_PREP_CONTEXT_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [debouncedAssistantContext, lessonPrepAssistantContext]);

  useRegisterAssistantContext(debouncedAssistantContext, "view");

  const loadData = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    const [plansRes, tbRes, mistakeRes] = await Promise.allSettled([
      listLessonPlans(activeClass?.id),
      fetchWorkbenchTextbooks(),
      activeClass?.id ? fetchClassMistakesAnalyticsApi(activeClass.id, { limit: 6 }) : Promise.resolve(null),
    ]);
    if (seq !== loadSeqRef.current) return;

    if (plansRes.status === "fulfilled") {
      const list = plansRes.value.lessonPlans ?? [];
      setPlans(list);
      if (list.length > 0 && !activePlanIdRef.current) {
        const first = list[0];
        setActivePlanIdSync(first.id);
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
    if (mistakeRes.status === "fulfilled") {
      setMistakes(mistakeRes.value);
    }
  }, [activeClass?.id, activeClass?.subject, setActivePlanIdSync]);

  useEffect(() => {
    if (prevClassIdRef.current !== activeClass?.id) {
      prevClassIdRef.current = activeClass?.id;
      setActivePlanIdSync(null);
      setMistakes(null);
    }
    void loadData();
  }, [activeClass?.id, loadData, setActivePlanIdSync]);

  useEffect(() => {
    return () => {
      loadSeqRef.current += 1;
    };
  }, []);

  const selectLessonPlan = (plan: LessonPlanItem) => {
    setActivePlanIdSync(plan.id);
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
    setSelectedChapterId(plan.chapterId || "");
    hasUserEditedRef.current = false;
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
        chapterId: selectedChapterId || null,
      };

      if (activePlanId) {
        const res = await updateLessonPlan(activePlanId, payload);
        setPlans((prev) => prev.map((p) => (p.id === activePlanId ? res.lessonPlan : p)));
        hasUserEditedRef.current = false;
        toast.success("已更新活页教案");
      } else {
        const res = await createLessonPlan(payload);
        setActivePlanIdSync(res.lessonPlan.id);
        setPlans((prev) => [res.lessonPlan, ...prev]);
        hasUserEditedRef.current = false;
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
        chapterId: selectedChapterId || null,
        ...(remediationNotes.trim() ? { additionalContext: remediationNotes.trim() } : {}),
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
      if (activePlanId === planId) setActivePlanIdSync(null);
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

  const printSource = useMemo<LessonPlanPrintSource | null>(() => {
    if (!isPrintMounted) return null;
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
    isPrintMounted,
    keyPointsText,
    objectivesText,
    subject,
    tierContent,
    topic,
    weakPoints,
  ]);

  const availableTextbooks = useMemo<TextbookSummary[]>(() => {
    const seen = new Set<string>();
    const list: TextbookSummary[] = [];
    for (const item of textbooks) {
      if (item.textbook && !seen.has(item.textbook.id)) {
        seen.add(item.textbook.id);
        list.push(item.textbook);
      }
    }
    for (const tb of catalogTextbooks) {
      if (tb && !seen.has(tb.id)) {
        seen.add(tb.id);
        list.push(tb);
      }
    }
    return list;
  }, [textbooks, catalogTextbooks]);

  const activeTextbook = useMemo(
    () =>
      availableTextbooks.find((tb) => tb.id === selectedTextbookId) ??
      availableTextbooks[0] ??
      null,
    [availableTextbooks, selectedTextbookId],
  );

  const flatChapters = useMemo(() => flattenTextbookChapters(chapters), [chapters]);
  const activeChapter = useMemo(
    () => flatChapters.find((ch) => ch.id === selectedChapterId) ?? flatChapters[0] ?? null,
    [flatChapters, selectedChapterId],
  );

  // Support external deep-link / shortcut opening the textbook management panel directly
  useEffect(() => {
    if (!initialLibraryTab) return;
    setLibraryTab(initialLibraryTab);
    setLibraryOpen(true);
    onClearInitialLibraryTab?.();
  }, [initialLibraryTab, onClearInitialLibraryTab]);

  const loadTextbookBindings = useCallback(async (signal?: AbortSignal) => {
    setLoadingBindings(true);
    try {
      const res = await fetchTextbookBindingsApi(undefined, signal);
      if (!signal?.aborted) {
        setTextbookBindings(res.bindings ?? []);
      }
    } catch {
      // Keep previous bindings snapshot if request fails or is aborted
    } finally {
      if (!signal?.aborted) {
        setLoadingBindings(false);
      }
    }
  }, []);

  // Lazily load full textbook catalog & class bindings when textbook reader tab is opened
  useEffect(() => {
    if (!libraryOpen || libraryTab !== "textbook") return;
    const controller = new AbortController();
    void loadTextbookBindings(controller.signal);

    if (catalogTextbooks.length === 0) {
      void fetchTextbooks()
        .then((res) => {
          if (!controller.signal.aborted) {
            setCatalogTextbooks(res.textbooks ?? []);
          }
        })
        .catch(() => {
          // Keep workbench textbooks fallback if catalog request fails
        });
    }
    return () => {
      controller.abort();
    };
  }, [libraryOpen, libraryTab, catalogTextbooks.length, loadTextbookBindings]);

  const activeTextbookBindings = useMemo(() => {
    if (!activeTextbook) return [];
    return textbookBindings.filter((b) => b.textbookId === activeTextbook.id);
  }, [activeTextbook, textbookBindings]);

  const handleBindClassToActiveTextbook = async (classId: string) => {
    if (!activeTextbook) return;
    if (!guardWrite("绑定班级电子教材")) return;
    setBindingBusyClassId(classId);
    try {
      await upsertTextbookBindingApi({
        classId,
        textbookId: activeTextbook.id,
        subjectCode: activeTextbook.subjectCode,
        note: "教师端备课教材面板绑定",
      });
      toast.success("已绑定至该班级，学生端书架立即同步可见");
      await loadTextbookBindings();
      const tbRes = await fetchWorkbenchTextbooks().catch(() => null);
      if (tbRes?.items) {
        setTextbooks(tbRes.items);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "绑定班级失败");
    } finally {
      setBindingBusyClassId(null);
    }
  };

  const handleUnbindClassFromActiveTextbook = async (classId: string, bindingId: string) => {
    if (!guardWrite("解除班级教材绑定")) return;
    setBindingBusyClassId(classId);
    try {
      await deleteTextbookBindingApi(bindingId);
      toast.success("已解除该班级的教材绑定");
      setTextbookBindings((prev) => prev.filter((b) => b.id !== bindingId));
      const tbRes = await fetchWorkbenchTextbooks().catch(() => null);
      if (tbRes?.items) {
        setTextbooks(tbRes.items);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "解除绑定失败");
    } finally {
      setBindingBusyClassId(null);
    }
  };

  const handleCustomTextbookCreated = (created: TextbookSummary) => {
    chapterDetailCacheRef.current.delete(created.id);
    textbookDocIdCacheRef.current.delete(created.id);
    setSelectedTextbookId(created.id);
    setLibraryTab("textbook");
    setLibraryOpen(true);
    void Promise.allSettled([
      fetchWorkbenchTextbooks().then((res) => setTextbooks(res.items ?? [])),
      fetchTextbooks().then((res) => setCatalogTextbooks(res.textbooks ?? [])),
      loadTextbookBindings(),
    ]);
  };

  // Load textbook chapter outline when textbook reader tab is open
  useEffect(() => {
    if (!libraryOpen || libraryTab !== "textbook") return;
    const targetId = selectedTextbookId || availableTextbooks[0]?.id || "";
    if (!targetId) {
      setChapters([]);
      setSelectedChapterId("");
      return;
    }
    if (!selectedTextbookId) {
      setSelectedTextbookId(targetId);
    }
    const cached = chapterDetailCacheRef.current.get(targetId);
    if (cached) {
      setChapters(cached);
      const flat = flattenTextbookChapters(cached);
      const preferred = flat.find((c) => c.nodeType === "section") ?? flat[0];
      setSelectedChapterId((prev) => (flat.some((c) => c.id === prev) ? prev : (preferred?.id ?? "")));
      return;
    }
    let cancelled = false;
    setLoadingChapters(true);
    void fetchTextbookDetail(targetId)
      .then((detail) => {
        if (cancelled) return;
        const tree = detail.chapters ?? [];
        chapterDetailCacheRef.current.set(targetId, tree);
        setChapters(tree);
        const flat = flattenTextbookChapters(tree);
        const preferred = flat.find((c) => c.nodeType === "section") ?? flat[0];
        setSelectedChapterId(preferred?.id ?? "");
      })
      .catch(() => {
        if (!cancelled) {
          setChapters([]);
          setSelectedChapterId("");
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingChapters(false);
      });
    return () => {
      cancelled = true;
    };
  }, [availableTextbooks, libraryOpen, libraryTab, selectedTextbookId]);

  // Lazily fetch chapter text chunks when a chapter is selected in the reader drawer
  useEffect(() => {
    if (
      !libraryOpen ||
      libraryTab !== "textbook" ||
      !activeTextbook ||
      !activeChapter ||
      (activeChapter.textbookId && activeChapter.textbookId !== activeTextbook.id)
    ) {
      setChapterChunks([]);
      setLoadingChapterChunks(false);
      return;
    }
    if (!hasTextbookPdf(activeTextbook)) {
      textbookDocIdCacheRef.current.set(activeTextbook.id, null);
      setChapterChunks([]);
      setLoadingChapterChunks(false);
      return;
    }
    const controller = new AbortController();
    let active = true;
    setLoadingChapterChunks(true);

    (async () => {
      try {
        let docId = textbookDocIdCacheRef.current.get(activeTextbook.id);
        if (docId === undefined) {
          const opened = await openBuiltinTextbookReaderLightApi(
            activeTextbook.id,
            { includeChunks: false },
            controller.signal,
          );
          docId = opened.document?.id ?? null;
          textbookDocIdCacheRef.current.set(activeTextbook.id, docId);
        }
        if (!active || !docId) {
          if (active) setChapterChunks([]);
          return;
        }
        const pageStart = activeChapter.startPage ?? 1;
        const pageEnd = activeChapter.endPage ?? pageStart + 3;
        const res = await fetchDocumentChunksApi(
          docId,
          { pageStart, pageEnd, limit: 12 },
          controller.signal,
        );
        if (active) {
          setChapterChunks(res.chunks ?? []);
        }
      } catch {
        if (active) {
          setChapterChunks([]);
        }
      } finally {
        if (active) setLoadingChapterChunks(false);
      }
    })();

    return () => {
      active = false;
      controller.abort();
    };
  }, [activeChapter, activeTextbook, libraryOpen, libraryTab]);

  const handleOpenTextbookReader = (textbookId?: string) => {
    if (textbookId) {
      setSelectedTextbookId(textbookId);
    } else if (!selectedTextbookId && availableTextbooks[0]) {
      setSelectedTextbookId(availableTextbooks[0].id);
    }
    setLibraryTab("textbook");
    setLibraryOpen(true);
  };

  const handleExcerptChapterToLesson = () => {
    if (!activeChapter) return;
    const excerptParts: string[] = [
      `\n【教材摘录：${activeChapter.code ? `${activeChapter.code} ` : ""}${activeChapter.titleZh}】`,
    ];
    if (activeChapter.learningObjectives?.trim()) {
      excerptParts.push(`学习目标：${activeChapter.learningObjectives.trim()}`);
    }
    if (activeChapter.keyPoints?.length) {
      excerptParts.push(`核心知识点：${activeChapter.keyPoints.join("、")}`);
    }
    const chunkSnippet = chapterChunks
      .map((c) => c.content?.trim())
      .filter(Boolean)
      .slice(0, 2)
      .join("\n")
      .slice(0, 320);
    if (chunkSnippet) {
      excerptParts.push(`正文参考：\n${chunkSnippet}`);
    }
    const addition = excerptParts.join("\n");
    setTierContent((prev) => ({
      ...prev,
      [tierTab]: `${prev[tierTab].trimEnd()}\n${addition}`,
    }));
    toast.success(`已摘录《${activeChapter.titleZh}》到「${TIER_META[tierTab].label}」`);
  };

  const printModel = useMemo(
    () => (printSource ? buildLessonPlanPrintModel(printSource) : null),
    [printSource],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleBeforePrint = () => {
      flushSync(() => {
        setPrintTimestamp(new Date().toLocaleDateString("zh-CN"));
        setIsPrintMounted(true);
      });
    };
    const handleAfterPrint = () => {
      setIsPrintMounted(false);
    };
    window.addEventListener("beforeprint", handleBeforePrint);
    window.addEventListener("afterprint", handleAfterPrint);
    return () => {
      window.removeEventListener("beforeprint", handleBeforePrint);
      window.removeEventListener("afterprint", handleAfterPrint);
    };
  }, []);

  const handlePrintLessonPlan = () => {
    flushSync(() => {
      setPrintTimestamp(new Date().toLocaleDateString("zh-CN"));
      setIsPrintMounted(true);
    });
    if (typeof window !== "undefined" && typeof window.print === "function") {
      window.print();
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="print-hidden flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="lesson-prep-library-btn"
          onClick={() => {
            setLibraryTab("plans");
            setLibraryOpen(true);
          }}
        >
          <FolderOpen className="size-4" />
          <span>教案库与教材 ({plans.length})</span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="lesson-prep-upload-textbook-btn"
          onClick={() => setCustomWizardOpen(true)}
        >
          <BookPlus className="size-4" />
          <span>上传校本 PDF</span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="lesson-prep-recycle-bin-btn"
          onClick={() => setRecycleBinOpen(true)}
        >
          <Trash2 className="size-4" />
          <span>教案回收站</span>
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
        <Button
          type="button"
          size="sm"
          variant="secondary"
          data-testid="lesson-prep-to-assignment-btn"
          onClick={handleConvertPlanToAssignment}
        >
          <ClipboardCheck className="size-4" />
          <span>一键转为结构化作业</span>
        </Button>
        <Button type="button" size="sm" disabled={saving} onClick={() => void handleSavePlan()}>
          <Save className="size-4" />
          <span>{saving ? "保存中..." : "保存活页"}</span>
        </Button>
      </div>

      {remediationNotes.trim().length > 0 ? (
        <Paper
          stock="slip"
          edge="cut"
          tilt={false}
          seed="lesson-prep-remediation-banner"
          data-testid="lesson-prep-remediation-context"
          className="space-y-2 border border-marker/40 bg-marker/10 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="size-4 text-ink-you" />
              <span className="font-hand text-sm font-bold text-ink">
                已注入学情补救备课上下文：{remediationSourceLabel}
              </span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs text-ink-muted"
              onClick={() => {
                setRemediationNotes("");
                setRemediationSourceLabel("");
              }}
            >
              <X className="size-3.5" />
              <span>清除上下文</span>
            </Button>
          </div>
          <Textarea
            rows={4}
            value={remediationNotes}
            onChange={(e) => setRemediationNotes(e.target.value)}
            data-testid="lesson-prep-remediation-notes-input"
            className="bg-paper/80 text-xs leading-relaxed"
            placeholder="AI 备课补充上下文（将随「AI 生成教案」一并提交，保留完整题干与干扰项错因）"
          />
        </Paper>
      ) : null}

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
                <span className="sr-only">{activePlanId ? "已保存教案" : "草稿快照"}</span>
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
              <CollapsibleContent className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-12">
                <div className="sm:col-span-6">
                  <Label htmlFor="lp-topic" className="text-xs">课题名称</Label>
                  <Input
                    id="lp-topic"
                    value={topic}
                    onChange={(e) => {
                      hasUserEditedRef.current = true;
                      setTopic(e.target.value);
                    }}
                    placeholder="输入本节课课题..."
                    className="mt-1"
                  />
                </div>
                <div className="sm:col-span-4">
                  <Label htmlFor="lp-subject" className="text-xs">学科</Label>
                  <Input
                    id="lp-subject"
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    className="mt-1"
                  />
                </div>
                <div className="sm:col-span-2">
                  <Label htmlFor="lp-duration" className="text-xs">时长(分)</Label>
                  <Input
                    id="lp-duration"
                    type="number"
                    value={duration}
                    onChange={(e) => setDuration(e.target.value)}
                    className="mt-1 tabular-nums"
                  />
                </div>
                <div className="sm:col-span-12">
                  <Label htmlFor="lp-obj" className="text-xs">核心教学目标（每行一条）</Label>
                  <Textarea
                    id="lp-obj"
                    rows={3}
                    value={objectivesText}
                    onChange={(e) => setObjectivesText(e.target.value)}
                    className="mt-1"
                  />
                </div>
                <div className="sm:col-span-12">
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
                <Badge variant="outline" className="text-xs">
                  支持划词浮条与 / 斜杠原位生成
                </Badge>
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
                    <LessonInlineEditor
                      value={tierContent[key]}
                      onChange={(nextVal) =>
                        setTierContent((prev) => ({ ...prev, [key]: nextVal }))
                      }
                      tierLabel={TIER_META[key].label}
                      context={{
                        subject: subject.trim() || "数学",
                        gradeLevel: activeClass?.gradeLevel ?? 9,
                        topic: topic.trim() || "未命名课题",
                        durationMinutes: Math.max(15, Number(duration) || 45),
                      }}
                      testIdPrefix={`lesson-inline-editor-${key}`}
                      placeholder={`在此撰写${TIER_META[key].label}教学流程、板书与练习（行首输入 / 唤起 AI 模块）...`}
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
            <StickyNoteFooter className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
              <span>备课时自动将薄弱点注入教学重难点</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="lesson-print-class-worksheet-btn"
                onClick={() => setClassWorksheetOpen(true)}
              >
                <Printer className="size-3.5" />
                <span>打印全班讲评卷</span>
              </Button>
            </StickyNoteFooter>
          </StickyNote>

          <Paper
            stock="index-card"
            seed="lesson-textbook-ref"
            data-testid="lesson-textbook-ref-card"
            className="space-y-3 p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-hand text-sm font-bold text-ink">
                <BookOpen className="size-4 text-ink-you" />
                关联教材参考 ({availableTextbooks.length})
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="lesson-open-textbook-reader-btn"
                onClick={() => handleOpenTextbookReader()}
              >
                <ListTree className="size-3.5" />
                <span>阅读章节正文</span>
              </Button>
            </div>
            {availableTextbooks.length > 0 ? (
              <ScrollArea className="max-h-52 pr-1">
                <div className="space-y-2">
                  {availableTextbooks.map((tb) => {
                    const chosen = selectedTextbookId === tb.id;
                    return (
                      <div
                        key={tb.id}
                        className="flex items-center justify-between gap-2 rounded-sm border border-line-soft px-3 py-2 text-xs hover:bg-paper-shade/60"
                      >
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={() => setSelectedTextbookId(chosen ? "" : tb.id)}
                          className="h-auto min-w-0 flex-1 flex-col items-start justify-start p-0 text-left font-sans text-xs font-normal hover:bg-transparent"
                        >
                          <span className="block w-full truncate font-medium text-ink">{tb.titleZh}</span>
                          {tb.publisher ? (
                            <span className="block w-full truncate text-ink-muted">{tb.publisher}</span>
                          ) : null}
                        </Button>
                        <div className="flex shrink-0 items-center gap-1">
                          {chosen ? <Badge variant="secondary">已关联</Badge> : null}
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-xs"
                            onClick={() => handleOpenTextbookReader(tb.id)}
                          >
                            阅读
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </ScrollArea>
            ) : (
              <p className="text-xs text-ink-muted">
                当前工作台暂无已绑定的电子教材，可随时自由备课或导出 Markdown 教案。
              </p>
            )}
          </Paper>
        </div>
      </div>

      {/* 历史教案库与关联教材章节阅读 Sheet */}
      <PrintableWorksheetDialog
        open={classWorksheetOpen}
        onOpenChange={setClassWorksheetOpen}
        role="teacher"
        scopeType="class_mistakes"
        defaultTitle={`${activeClass?.className || "班级"} · 讲评课高频错题巩固卷`}
        classId={activeClass?.id}
        className={activeClass?.className}
        items={classWorksheetItems}
      />

      <Sheet open={libraryOpen} onOpenChange={setLibraryOpen}>
        <SheetContent
          side="right"
          className="flex w-full flex-col sm:max-w-2xl"
          data-testid="lesson-reference-drawer"
        >
          <SheetHeader>
            <SheetTitle>历史教案库与关联教材阅读</SheetTitle>
            <SheetDescription>
              载入历史活页教案，或直接切换关联教材章节阅读正文并摘录要点到当前教案。
            </SheetDescription>
          </SheetHeader>

          <ScrollCueContainer direction="vertical" className="mt-4 flex-1 min-h-0" viewportClassName="h-full">
          <Tabs
            value={libraryTab}
            onValueChange={(v) => setLibraryTab(v as "plans" | "textbook")}
          >
            <TabsList className="w-full">
              <TabsTrigger value="plans" className="flex-1 gap-1.5" data-testid="lesson-drawer-tab-plans">
                <FolderOpen className="size-3.5" />
                <span>历史教案库 ({plans.length})</span>
              </TabsTrigger>
              <TabsTrigger
                value="textbook"
                className="flex-1 gap-1.5"
                data-testid="lesson-drawer-tab-textbook"
              >
                <BookOpen className="size-3.5" />
                <span>教材章节阅读</span>
              </TabsTrigger>
            </TabsList>

            <TabsContent value="plans" className="mt-4 space-y-4">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="w-full"
                onClick={() => {
                  setActivePlanIdSync(null);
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
                    <EmptyMedia doodle="pencil" size={56} />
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
                      <Button
                        type="button"
                        variant="ghost"
                        className="h-auto min-w-0 flex-1 flex-col items-start justify-start p-0 text-left font-normal whitespace-normal hover:bg-transparent"
                        onClick={() => selectLessonPlan(p)}
                      >
                        <p className="w-full truncate font-hand text-sm font-bold text-ink">{p.topic}</p>
                        <p className="mt-0.5 text-xs text-ink-muted">
                          {p.subject} · {p.durationMinutes} 分钟 · 更新于 {formatShortDate(p.updatedAt)}
                        </p>
                      </Button>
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
            </TabsContent>

            <TabsContent value="textbook" className="mt-4 space-y-4" data-testid="lesson-textbook-reader-panel">
              {/* 教材面板顶栏：上传校本 PDF 与班级绑定管理 */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                  <BookOpen className="size-3.5 text-ink-you" />
                  <span>共 {availableTextbooks.length} 本可用教材</span>
                  {activeTextbook ? (
                    <Badge variant="secondary">
                      已绑定 {activeTextbookBindings.length} 个班
                    </Badge>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {activeTextbook && classes.length > 0 ? (
                    <Button
                      type="button"
                      size="sm"
                      variant={bindingsPanelOpen ? "secondary" : "outline"}
                      data-testid="lesson-textbook-toggle-bindings-btn"
                      onClick={() => setBindingsPanelOpen((prev) => !prev)}
                    >
                      <Users className="size-3.5" />
                      <span>班级绑定管理</span>
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="lesson-textbook-upload-btn"
                    onClick={() => setCustomWizardOpen(true)}
                  >
                    <BookPlus className="size-3.5" />
                    <span>上传校本 PDF 新建教材</span>
                  </Button>
                </div>
              </div>

              {availableTextbooks.length === 0 ? (
                <Empty seed="lesson-textbooks-empty">
                  <EmptyHeader>
                    <EmptyMedia doodle="book" size={56} />
                    <EmptyTitle>暂无可阅读的电子教材</EmptyTitle>
                    <EmptyDescription>
                      上传本校校本 PDF 讲义或为班级绑定电子教材后，即可在备课抽屉内直接对照章节目录与正文。
                    </EmptyDescription>
                  </EmptyHeader>
                  <Button
                    type="button"
                    size="sm"
                    data-testid="lesson-textbook-empty-upload-btn"
                    onClick={() => setCustomWizardOpen(true)}
                  >
                    <BookPlus className="size-4" />
                    <span>上传校本 PDF 新建教材</span>
                  </Button>
                </Empty>
              ) : (
                <>
                  <div className="space-y-1.5">
                    <Label className="text-xs">选择参考教材</Label>
                    <Select
                      value={activeTextbook?.id ?? ""}
                      onValueChange={(val) => setSelectedTextbookId(val)}
                    >
                      <SelectTrigger data-testid="lesson-textbook-select">
                        <SelectValue placeholder="选择一本教材" />
                      </SelectTrigger>
                      <SelectContent>
                        {availableTextbooks.map((tb) => (
                          <SelectItem key={tb.id} value={tb.id}>
                            {tb.titleZh}
                            {tb.isCustom ? "（校本）" : ""}
                            {tb.publisher ? ` · ${tb.publisher}` : ""}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  {/* 当前教材班级绑定管理卡片 */}
                  {activeTextbook && classes.length > 0 && bindingsPanelOpen ? (
                    <Paper
                      stock="slip"
                      edge="cut"
                      tilt={false}
                      seed={`lesson-tb-bindings-${activeTextbook.id}`}
                      className="space-y-2.5 p-3.5 text-xs"
                      data-testid="lesson-textbook-bindings-panel"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 font-bold text-ink">
                          <Users className="size-3.5 text-ink-you" />
                          <span>《{activeTextbook.titleZh}》班级绑定</span>
                        </div>
                        {loadingBindings ? (
                          <span className="text-ink-muted">同步绑定状态中...</span>
                        ) : (
                          <Badge variant="outline">
                            {activeTextbookBindings.length} / {classes.length} 个班已绑定
                          </Badge>
                        )}
                      </div>
                      <div className="space-y-1.5">
                        {classes.map((cls) => {
                          const existing = activeTextbookBindings.find(
                            (b) => b.classId === cls.id,
                          );
                          const busy = bindingBusyClassId === cls.id;
                          return (
                            <div
                              key={cls.id}
                              className="flex items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/30 px-2.5 py-1.5"
                              data-testid={`lesson-textbook-binding-row-${cls.id}`}
                            >
                              <div className="min-w-0">
                                <p className="truncate font-medium text-ink">
                                  {cls.className}
                                  {cls.id === activeClass?.id ? "（当前班级）" : ""}
                                </p>
                                <p className="text-ink-muted">
                                  {existing ? "已绑定 · 学生书架可见" : "未绑定"}
                                </p>
                              </div>
                              {existing ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy}
                                  data-testid={`lesson-textbook-unbind-btn-${cls.id}`}
                                  className="h-7 text-red"
                                  onClick={() =>
                                    void handleUnbindClassFromActiveTextbook(cls.id, existing.id)
                                  }
                                >
                                  <Unlink className="size-3.5" />
                                  <span>{busy ? "处理中..." : "解绑"}</span>
                                </Button>
                              ) : (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={busy}
                                  data-testid={`lesson-textbook-bind-btn-${cls.id}`}
                                  className="h-7"
                                  onClick={() => void handleBindClassToActiveTextbook(cls.id)}
                                >
                                  <Link2 className="size-3.5" />
                                  <span>{busy ? "处理中..." : "绑定"}</span>
                                </Button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </Paper>
                  ) : null}

                  {loadingChapters ? (
                    <p className="py-6 text-center text-xs text-ink-muted">正在加载教材章节目录...</p>
                  ) : flatChapters.length === 0 ? (
                    <Paper stock="slip" edge="cut" tilt={false} seed="lesson-tb-no-chapters" className="p-4 text-xs text-ink-muted">
                      该教材暂未配置结构化章节目录。
                    </Paper>
                  ) : (
                    <div className="space-y-4">
                      {/* 章节目录 */}
                      <div className="space-y-1.5">
                        <p className="font-hand text-xs font-bold text-ink">
                          章节目录（共 {flatChapters.length} 节）
                        </p>
                        <ScrollArea className="max-h-44 rounded-sm border border-line-soft p-2">
                          <div className="space-y-1">
                            {flatChapters.map((ch) => {
                              const isCurrent = ch.id === activeChapter?.id;
                              return (
                                <Button
                                  key={ch.id}
                                  type="button"
                                  variant="ghost"
                                  data-testid={`lesson-textbook-chapter-${ch.id}`}
                                  onClick={() => setSelectedChapterId(ch.id)}
                                  className={`h-auto w-full items-center justify-between gap-2 rounded-sm px-2.5 py-1.5 text-left font-sans text-xs ${
                                    ch.nodeType === "section" ? "pl-5 font-normal" : "font-bold"
                                  } ${
                                    isCurrent
                                      ? "bg-paper-shade text-ink hover:bg-paper-shade"
                                      : "text-ink-soft hover:bg-paper-shade/60"
                                  }`}
                                >
                                  <span className="truncate">
                                    {ch.code ? `${ch.code} ` : ""}
                                    {ch.titleZh}
                                  </span>
                                  {ch.startPage ? (
                                    <span className="shrink-0 font-mono text-xs text-ink-muted">
                                      P{ch.startPage}
                                      {ch.endPage && ch.endPage !== ch.startPage ? `-${ch.endPage}` : ""}
                                    </span>
                                  ) : null}
                                </Button>
                              );
                            })}
                          </div>
                        </ScrollArea>
                      </div>

                      {/* 当前章节正文与知识点阅读区 */}
                      {activeChapter ? (
                        <Paper
                          stock="paper"
                          rules="ruled"
                          seed={`lesson-tb-ch-${activeChapter.id}`}
                          data-testid="lesson-textbook-chapter-body"
                          className="space-y-3 p-4"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <h4 className="font-hand text-base font-bold text-ink">
                                {activeChapter.code ? `${activeChapter.code} ` : ""}
                                {activeChapter.titleZh}
                              </h4>
                              {activeChapter.curriculumStandard ? (
                                <p className="mt-0.5 text-xs text-ink-muted">
                                  课标要求：{activeChapter.curriculumStandard}
                                </p>
                              ) : null}
                            </div>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              data-testid="lesson-excerpt-chapter-btn"
                              onClick={handleExcerptChapterToLesson}
                            >
                              <Plus className="size-3.5" />
                              <span>摘录到当前教案</span>
                            </Button>
                          </div>

                          {activeChapter.keyPoints?.length ? (
                            <div className="flex flex-wrap gap-1.5">
                              {activeChapter.keyPoints.map((kp) => (
                                <Badge key={kp} variant="secondary" className="text-xs">
                                  {kp}
                                </Badge>
                              ))}
                            </div>
                          ) : null}

                          {activeChapter.learningObjectives ? (
                            <div className="rounded-sm border border-line-soft bg-paper-shade/40 p-3 text-xs leading-relaxed text-ink">
                              <p className="mb-1 font-bold text-ink">学习目标</p>
                              <p className="whitespace-pre-wrap">{activeChapter.learningObjectives}</p>
                            </div>
                          ) : null}

                          <Separator />

                          <div className="space-y-2">
                            <p className="font-hand text-xs font-bold text-ink-muted">章节正文内容</p>
                            {!hasTextbookPdf(activeTextbook) ? (
                              <p
                                className="text-xs leading-relaxed text-ink-muted"
                                data-testid="lesson-textbook-no-pdf-hint"
                              >
                                该教材暂未配置电子书 PDF，当前仅展示结构化章节大纲、学习目标与核心知识点，可直接点击上方按钮摘录到教案。
                              </p>
                            ) : loadingChapterChunks ? (
                              <p className="py-4 text-center text-xs text-ink-muted">
                                正在加载教材章节正文...
                              </p>
                            ) : chapterChunks.length > 0 ? (
                              <ScrollArea className="max-h-72 pr-2">
                                <div className="space-y-3 text-sm leading-7 text-ink">
                                  {chapterChunks.map((chunk) => (
                                    <div
                                      key={chunk.id}
                                      className="rounded-sm border border-line-soft/70 bg-paper p-3"
                                    >
                                      {chunk.pageNumber ? (
                                        <p className="mb-1 font-mono text-xs text-ink-muted">
                                          第 {chunk.pageNumber} 页
                                          {chunk.heading ? ` · ${chunk.heading}` : ""}
                                        </p>
                                      ) : null}
                                      <p className="whitespace-pre-wrap">{chunk.content}</p>
                                    </div>
                                  ))}
                                </div>
                              </ScrollArea>
                            ) : (
                              <p className="text-xs leading-relaxed text-ink-muted">
                                本章节暂未解析出电子书正文段落，可参考上方学习目标与核心知识点进行备课摘录。
                              </p>
                            )}
                          </div>
                        </Paper>
                      ) : null}
                    </div>
                  )}
                </>
              )}
            </TabsContent>
          </Tabs>
          </ScrollCueContainer>
        </SheetContent>
      </Sheet>

      {/* 教案模块内回收站抽屉 */}
      <TeacherRecycleBinSheet
        open={recycleBinOpen}
        onOpenChange={setRecycleBinOpen}
        defaultEntityType="lesson_plan"
        title="活页教案回收站"
        description="恢复误删的历史教案，恢复后将立即同步回历史教案库。"
        onRestored={() => {
          void loadData();
        }}
      />

      {/* 校本 PDF 建书与多班绑定向导 */}
      <CustomTextbookWizardDialog
        open={customWizardOpen}
        onOpenChange={setCustomWizardOpen}
        guardWrite={guardWrite}
        classes={classes}
        defaultClassId={activeClass?.id}
        onCreated={handleCustomTextbookCreated}
      />

      {/* 补救备课上下文覆盖未保存编辑确认框 */}
      <AlertDialog
        open={Boolean(pendingOverwriteRemediation)}
        onOpenChange={(open) => {
          if (!open) setPendingOverwriteRemediation(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>覆盖当前未保存的备课内容？</AlertDialogTitle>
            <AlertDialogDescription>
              检测到当前活页教案有未保存的编辑内容。确认后将注入补救备课上下文
              {pendingOverwriteRemediation?.topic ? `《${pendingOverwriteRemediation.topic}》` : ""}
              并替换当前课题与教材章节。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>保留当前内容</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pendingOverwriteRemediation) {
                  applyRemediationContext(pendingOverwriteRemediation);
                  setPendingOverwriteRemediation(null);
                }
              }}
            >
              确认注入补救上下文
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      </div>

      {/* 专属打印讲义视图：仅在打印按钮或 beforeprint 触发时按需挂载，afterprint 后释放 */}
      {isPrintMounted && printModel ? (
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
      ) : null}
    </div>
  );
}
