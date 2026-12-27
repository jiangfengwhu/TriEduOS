import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  BellRing,
  BookOpenCheck,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  FileUp,
  History,
  MessageSquareQuote,
  Plus,
  RotateCcw,
  Search,
  Send,
  Sparkles,
  Trash2,
} from "lucide-react";
import type {
  AssignmentItem,
  AssignmentRubricItem,
  SchoolClassSummary,
  SchoolQuestionItem,
  SubmissionItem,
  SubmissionVersionItem,
  TeacherCommentTemplate,
} from "@shared/types";
import {
  createClassAssignment,
  deleteAssignment,
  gradeSubmission,
  listAssignmentSubmissions,
  listClassAssignments,
  listCommentTemplatesApi,
  listSchoolQuestionsApi,
  listSubmissionVersions,
  parseExamToAssignmentApi,
  releaseAssignmentGrades,
  remindMissingSubmissions,
  requestAIGradeSuggestion,
  returnSubmissionForRevision,
  updateAssignment,
} from "@/api";
import { InlineContextualAgentBar } from "@/features/agent/InlineContextualAgentBar";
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
import { Callout } from "@/components/ui/callout";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import {
  IndexCard,
  IndexCardContent,
  IndexCardFooter,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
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
import { Slider } from "@/components/ui/slider";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import {
  StickyNote,
  StickyNoteContent,
  StickyNoteFooter,
  StickyNoteTitle,
} from "@/components/ui/sticky-note";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tally } from "@/components/ui/tally";
import { Textarea } from "@/components/ui/textarea";
import {
  ClassContextBar,
  formatShortDate,
  handleTeacherAgentCardAction,
  LooseleafSectionSkeleton,
  shouldRefreshOnAgentActionUpdate,
  useSandboxWriteGuard,
  type TeacherTabId,
} from "./shared";

export interface TeacherAssignmentsViewProps {
  classes: SchoolClassSummary[];
  initialAssignments: AssignmentItem[];
  selectedClassId: string;
  onSelectClassId: (classId: string) => void;
  currentUserId?: string;
  onNavigateTab?: (tab: TeacherTabId) => void;
  onRefreshWorkspace?: () => void;
  initialGradingAssignmentId?: string | null;
  onClearInitialGrading?: () => void;
  initialAction?: "create-assignment" | null;
  onClearInitialAction?: () => void;
}

type StatusFilter = "all" | "published" | "draft" | "closed";
type AssignmentDrawerSlot = "none" | "bank" | "exam";

const DEFAULT_RUBRIC_ITEMS: AssignmentRubricItem[] = [
  { criterion: "解题思路与步骤完整度", maxPoints: 50, description: "逻辑清晰、步骤规范" },
  { criterion: "计算准确与规范作答", maxPoints: 50, description: "结果正确、书写工整" },
];

export function buildDefaultAssignmentDueAt(now = new Date()): string {
  const target = new Date(now.getTime() + 3 * 86400_000);
  target.setHours(21, 0, 0, 0);
  const year = target.getFullYear();
  const month = String(target.getMonth() + 1).padStart(2, "0");
  const day = String(target.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}T21:00`;
}

export function TeacherAssignmentsView({
  classes,
  initialAssignments,
  selectedClassId,
  onSelectClassId,
  currentUserId,
  onNavigateTab,
  onRefreshWorkspace,
  initialGradingAssignmentId,
  onClearInitialGrading,
  initialAction,
  onClearInitialAction,
}: TeacherAssignmentsViewProps) {
  const { guardWrite } = useSandboxWriteGuard();
  const activeClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? classes[0] ?? null,
    [classes, selectedClassId],
  );

  // Directory state
  const [assignments, setAssignments] = useState<AssignmentItem[]>(initialAssignments);
  const [loadingList, setLoadingList] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");

  // Unified Create / Edit Assignment Sheet Drawer (with built-in Question Bank & AI Exam Parse slots)
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingAsg, setEditingAsg] = useState<AssignmentItem | null>(null);
  const [drawerSlot, setDrawerSlot] = useState<AssignmentDrawerSlot>("none");
  const [rubricExpanded, setRubricExpanded] = useState(false);
  const [formTitle, setFormTitle] = useState("");
  const [formDesc, setFormDesc] = useState("");
  const [formDueAt, setFormDueAt] = useState(() => buildDefaultAssignmentDueAt());
  const [formMaxScore, setFormMaxScore] = useState("100");
  const [formStatus, setFormStatus] = useState<"draft" | "published" | "closed">("published");
  const [formRubric, setFormRubric] = useState<AssignmentRubricItem[]>(DEFAULT_RUBRIC_ITEMS);
  const [savingAsg, setSavingAsg] = useState(false);

  // Built-in Question Bank slot state
  const [bankQuestions, setBankQuestions] = useState<SchoolQuestionItem[]>([]);
  const [bankSearchQuery, setBankSearchQuery] = useState("");
  const [selectedBankIds, setSelectedBankIds] = useState<string[]>([]);
  const [loadingBank, setLoadingBank] = useState(false);

  // Built-in AI Exam Parse slot state
  const [examFile, setExamFile] = useState<File | null>(null);
  const [parsingExam, setParsingExam] = useState(false);

  // Delete Assignment AlertDialog
  const [deleteTarget, setDeleteTarget] = useState<AssignmentItem | null>(null);

  // Split-Screen Red-Pen Grading State
  const [gradingAssignment, setGradingAssignment] = useState<AssignmentItem | null>(null);
  const [submissions, setSubmissions] = useState<SubmissionItem[]>([]);
  const [loadingSubs, setLoadingSubs] = useState(false);
  const [subFilter, setSubFilter] = useState<"all" | "pending" | "graded">("all");
  const [activeSubId, setActiveSubId] = useState<string | null>(null);
  const [scoreInput, setScoreInput] = useState<number>(85);
  const [feedbackInput, setFeedbackInput] = useState<string>("");
  const [rubricScores, setRubricScores] = useState<Record<string, number>>({});
  const [commentTemplates, setCommentTemplates] = useState<TeacherCommentTemplate[]>([]);
  const [versions, setVersions] = useState<SubmissionVersionItem[]>([]);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [aiSuggestionText, setAiSuggestionText] = useState<string | null>(null);
  const [loadingAISuggestion, setLoadingAISuggestion] = useState(false);
  const [savingGrade, setSavingGrade] = useState(false);
  const [releaseDialogOpen, setReleaseDialogOpen] = useState(false);
  const [returnDialogOpen, setReturnDialogOpen] = useState(false);
  const [returnReason, setReturnReason] = useState("请补充关键推导步骤后重新提交。");

  const loadAssignments = useCallback(async (classId: string) => {
    if (!classId) return;
    setLoadingList(true);
    try {
      const res = await listClassAssignments(classId);
      setAssignments(res.assignments ?? []);
    } catch {
      // keep initialAssignments fallback
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    if (activeClass?.id) {
      void loadAssignments(activeClass.id);
    }
  }, [activeClass?.id, loadAssignments]);

  const openGradingWorkbench = useCallback(async (asg: AssignmentItem) => {
    setGradingAssignment(asg);
    setLoadingSubs(true);
    setAiSuggestionText(null);
    setVersions([]);
    setVersionsOpen(false);
    try {
      const [subsRes, tplRes] = await Promise.allSettled([
        listAssignmentSubmissions(asg.id),
        listCommentTemplatesApi(),
      ]);
      if (subsRes.status === "fulfilled") {
        const list = subsRes.value.submissions ?? [];
        setSubmissions(list);
        if (list.length > 0) {
          const first = list.find((s) => s.status !== "graded") ?? list[0];
          setActiveSubId(first.id);
          setScoreInput(first.score ?? first.autoObjectiveScore ?? Math.round((asg.maxScore || 100) * 0.85));
          setFeedbackInput(first.feedback ?? "");
        } else {
          setActiveSubId(null);
        }
      }
      if (tplRes.status === "fulfilled") {
        setCommentTemplates(tplRes.value.templates ?? []);
      }
    } finally {
      setLoadingSubs(false);
    }
  }, []);

  // Support deep link from Overview -> Grading
  useEffect(() => {
    if (initialGradingAssignmentId && assignments.length > 0) {
      const found = assignments.find((a) => a.id === initialGradingAssignmentId);
      if (found) {
        void openGradingWorkbench(found);
        onClearInitialGrading?.();
      }
    }
  }, [initialGradingAssignmentId, assignments, openGradingWorkbench, onClearInitialGrading]);

  const filteredAssignments = useMemo(() => {
    if (statusFilter === "all") return assignments;
    return assignments.filter((a) => a.status === statusFilter);
  }, [assignments, statusFilter]);

  const filteredSubmissions = useMemo(() => {
    if (subFilter === "pending") return submissions.filter((s) => s.status !== "graded");
    if (subFilter === "graded") return submissions.filter((s) => s.status === "graded");
    return submissions;
  }, [submissions, subFilter]);

  const activeSubmission = useMemo(
    () => submissions.find((s) => s.id === activeSubId) ?? filteredSubmissions[0] ?? null,
    [submissions, activeSubId, filteredSubmissions],
  );

  const selectSubmission = useCallback(
    (sub: SubmissionItem) => {
      setActiveSubId(sub.id);
      setScoreInput(
        sub.score ??
          sub.autoObjectiveScore ??
          Math.round(((gradingAssignment?.maxScore ?? 100) * 85) / 100),
      );
      setFeedbackInput(sub.feedback ?? "");
      setAiSuggestionText(sub.aiFeedback?.feedback ?? null);
      const map: Record<string, number> = {};
      for (const rs of sub.rubricScores ?? []) {
        map[rs.criterion] = rs.score;
      }
      setRubricScores(map);
      setVersions([]);
      setVersionsOpen(false);
    },
    [gradingAssignment?.maxScore],
  );

  const handleSaveGrade = useCallback(async () => {
    if (!activeSubmission || !gradingAssignment) return;
    if (!guardWrite("保存红笔批改成绩")) return;
    setSavingGrade(true);
    try {
      const rubricPayload =
        gradingAssignment.rubric && gradingAssignment.rubric.length > 0
          ? gradingAssignment.rubric.map((r) => ({
              criterion: r.criterion,
              score: rubricScores[r.criterion] ?? Math.round(r.maxPoints * 0.85),
              maxPoints: r.maxPoints,
            }))
          : undefined;
      await gradeSubmission(activeSubmission.id, {
        score: scoreInput,
        feedback: feedbackInput.trim(),
        rubricScores: rubricPayload,
      });
      setSubmissions((prev) =>
        prev.map((s) =>
          s.id === activeSubmission.id
            ? { ...s, score: scoreInput, feedback: feedbackInput.trim(), status: "graded" }
            : s,
        ),
      );
      toast.success(`已用红笔批改「${activeSubmission.studentName}」：${scoreInput} 分`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存批改失败");
    } finally {
      setSavingGrade(false);
    }
  }, [activeSubmission, feedbackInput, gradingAssignment, guardWrite, rubricScores, scoreInput]);

  // Keyboard shortcuts: J / K switch submissions, Cmd/Ctrl+Enter save grade
  useEffect(() => {
    if (!gradingAssignment) return;
    function onKeyDown(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        void handleSaveGrade();
        return;
      }
      if (tag === "input" || tag === "textarea") return;
      if (filteredSubmissions.length === 0) return;
      const idx = filteredSubmissions.findIndex((s) => s.id === activeSubmission?.id);
      if (e.key.toLowerCase() === "j") {
        const next = filteredSubmissions[(idx + 1) % filteredSubmissions.length];
        if (next) selectSubmission(next);
      } else if (e.key.toLowerCase() === "k") {
        const prev =
          filteredSubmissions[(idx - 1 + filteredSubmissions.length) % filteredSubmissions.length];
        if (prev) selectSubmission(prev);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [gradingAssignment, filteredSubmissions, activeSubmission, selectSubmission, handleSaveGrade]);

  const handleLoadVersions = async () => {
    if (!activeSubmission) return;
    setVersionsOpen((prev) => !prev);
    if (versions.length > 0) return;
    try {
      const res = await listSubmissionVersions(activeSubmission.id);
      setVersions(res.versions ?? []);
    } catch {
      setVersions([]);
    }
  };

  const handleRequestAIGrade = async () => {
    if (!activeSubmission || !guardWrite("请求 AI 辅助批改建议")) return;
    setLoadingAISuggestion(true);
    try {
      const res = await requestAIGradeSuggestion(activeSubmission.id, {});
      const sug = res.suggestion;
      if (sug) {
        setAiSuggestionText(
          `建议分：${sug.suggestedScore} 分 · ${sug.feedback}${sug.strengths?.length ? `\n亮点：${sug.strengths.join("；")}` : ""}`,
        );
        if (typeof sug.suggestedScore === "number") setScoreInput(sug.suggestedScore);
        if (sug.feedback && !feedbackInput.trim()) setFeedbackInput(sug.feedback);
      }
      toast.success("已生成 AI 红笔批改建议");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "AI 批改建议获取失败");
    } finally {
      setLoadingAISuggestion(false);
    }
  };

  const handleReleaseGrades = async () => {
    if (!gradingAssignment || !guardWrite("公开发布作业成绩")) return;
    try {
      await releaseAssignmentGrades(gradingAssignment.id);
      toast.success(`已向学生与家长正式发布《${gradingAssignment.titleZh}》成绩`);
      setReleaseDialogOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "发布成绩失败");
    }
  };

  const handleReturnForRevision = async () => {
    if (!activeSubmission || !guardWrite("退回学生重做")) return;
    try {
      await returnSubmissionForRevision(activeSubmission.id, returnReason.trim());
      setSubmissions((prev) =>
        prev.map((s) =>
          s.id === activeSubmission.id ? { ...s, status: "returned", returnReason } : s,
        ),
      );
      toast.success(`已退回「${activeSubmission.studentName}」重做`);
      setReturnDialogOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "退回失败");
    }
  };

  const loadBankQuestions = useCallback(async () => {
    setLoadingBank(true);
    try {
      const res = await listSchoolQuestionsApi({ subject: activeClass?.subject });
      setBankQuestions(res.questions ?? []);
    } catch {
      setBankQuestions([]);
    } finally {
      setLoadingBank(false);
    }
  }, [activeClass?.subject]);

  const openUnifiedCreateDrawer = useCallback(
    (initialSlot: AssignmentDrawerSlot = "none") => {
      setEditingAsg(null);
      setFormTitle("");
      setFormDesc("");
      setFormDueAt(buildDefaultAssignmentDueAt());
      setFormMaxScore("100");
      setFormStatus("published");
      setFormRubric(DEFAULT_RUBRIC_ITEMS);
      setRubricExpanded(false);
      setSelectedBankIds([]);
      setBankSearchQuery("");
      setExamFile(null);
      setDrawerSlot(initialSlot);
      setEditorOpen(true);
      if (initialSlot === "bank") {
        void loadBankQuestions();
      }
    },
    [loadBankQuestions],
  );

  // Support deep action from ⌘K command center
  useEffect(() => {
    if (initialAction === "create-assignment") {
      setGradingAssignment(null);
      openUnifiedCreateDrawer("none");
      onClearInitialAction?.();
    }
  }, [initialAction, onClearInitialAction, openUnifiedCreateDrawer]);

  const openEditEditor = (asg: AssignmentItem) => {
    setEditingAsg(asg);
    setFormTitle(asg.titleZh);
    setFormDesc(asg.descriptionZh);
    setFormDueAt((asg.dueAt || new Date().toISOString()).slice(0, 16));
    setFormMaxScore(String(asg.maxScore ?? 100));
    setFormStatus(asg.status);
    setFormRubric(asg.rubric && asg.rubric.length > 0 ? asg.rubric : DEFAULT_RUBRIC_ITEMS);
    setRubricExpanded(Boolean(asg.rubric && asg.rubric.length > 0));
    setDrawerSlot("none");
    setEditorOpen(true);
  };

  const handleSwitchDrawerSlot = (nextSlot: AssignmentDrawerSlot) => {
    setDrawerSlot(nextSlot);
    if (nextSlot === "bank" && bankQuestions.length === 0 && !loadingBank) {
      void loadBankQuestions();
    }
  };

  const filteredBankQuestions = useMemo(() => {
    const q = bankSearchQuery.trim().toLowerCase();
    if (!q) return bankQuestions;
    return bankQuestions.filter(
      (item) =>
        item.stem.toLowerCase().includes(q) ||
        item.subject.toLowerCase().includes(q) ||
        item.questionType.toLowerCase().includes(q),
    );
  }, [bankQuestions, bankSearchQuery]);

  const rubricTotalPoints = useMemo(
    () => formRubric.reduce((sum, item) => sum + (Number(item.maxPoints) || 0), 0),
    [formRubric],
  );

  const handleSaveAssignment = async () => {
    if (!activeClass || !guardWrite(editingAsg ? "编辑作业" : "发布新作业")) return;
    if (!formTitle.trim()) {
      toast.error("请输入作业标题");
      return;
    }
    setSavingAsg(true);
    try {
      const dueIso = new Date(formDueAt).toISOString();
      const maxScoreNum = Math.max(10, Number(formMaxScore) || 100);
      if (editingAsg) {
        await updateAssignment(editingAsg.id, {
          titleZh: formTitle.trim(),
          titleEn: formTitle.trim(),
          descriptionZh: formDesc.trim(),
          descriptionEn: formDesc.trim(),
          dueAt: dueIso,
          maxScore: maxScoreNum,
          status: formStatus,
          rubric: formRubric,
        });
        toast.success("已更新作业详情");
      } else {
        await createClassAssignment(activeClass.id, {
          titleZh: formTitle.trim(),
          titleEn: formTitle.trim(),
          descriptionZh: formDesc.trim() || "请按要求认真完成并上传解题过程。",
          descriptionEn: formDesc.trim() || "Complete the assignment carefully.",
          dueAt: dueIso,
          maxScore: maxScoreNum,
          status: formStatus,
          rubric: formRubric,
        });
        toast.success("已发布新作业");
      }
      setEditorOpen(false);
      await loadAssignments(activeClass.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存作业失败");
    } finally {
      setSavingAsg(false);
    }
  };

  const handleFillQuestionsFromBank = () => {
    if (selectedBankIds.length === 0) return;
    const picked = bankQuestions
      .filter((q) => selectedBankIds.includes(q.id))
      .map((q, i) => `${i + 1}. ${q.stem}（${q.defaultPoints}分）`)
      .join("\n");
    setFormDesc((prev) => (prev ? `${prev}\n${picked}` : picked));
    toast.success(`已将 ${selectedBankIds.length} 道题回填至当前作业说明`);
    setSelectedBankIds([]);
  };

  const handleParseExam = async () => {
    if (!activeClass || !examFile || !guardWrite("AI 试卷解析导入")) return;
    setParsingExam(true);
    try {
      const res = await parseExamToAssignmentApi({
        file: examFile,
        subject: activeClass.subject || "数学",
        gradeLevel: activeClass.gradeLevel || 9,
      });
      setFormTitle(res.titleZh || examFile.name.replace(/\.[^.]+$/, ""));
      setFormDesc(res.descriptionZh || "由 AI 试卷解析自动导入。");
      toast.success("已完成 AI 试卷解析，已直接回填至当前作业表单");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "试卷解析失败");
    } finally {
      setParsingExam(false);
    }
  };

  const handleRemindMissing = async (asg: AssignmentItem) => {
    if (!guardWrite("一键催交未交作业")) return;
    try {
      const res = await remindMissingSubmissions(asg.id);
      toast.success(`已向 ${res.remindedCount ?? 0} 位未交学生发送温和提醒`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "催交失败");
    }
  };

  const handleDeleteAssignment = async () => {
    if (!deleteTarget || !activeClass || !guardWrite("删除作业")) return;
    try {
      await deleteAssignment(deleteTarget.id);
      toast.success("已将作业移入回收站");
      setDeleteTarget(null);
      await loadAssignments(activeClass.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除失败");
    }
  };

  // ==================== 分屏红笔批改工作台 ====================
  if (gradingAssignment) {
    const pendingCount = submissions.filter((s) => s.status !== "graded").length;
    const maxScore = gradingAssignment.maxScore || 100;
    const scorePercent = Math.round((scoreInput / maxScore) * 100);
    const stampText = `${scoreInput}/${maxScore}`;

    const leftPane = (
      <div className="flex h-full flex-col gap-4 pr-1">
        {/* 提交队列条 */}
        <Paper stock="slip" edge="cut" tilt={false} seed="grading-queue-strip" className="p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="font-hand text-sm font-bold text-ink">
                学生提交队列 ({submissions.length})
              </span>
              <Tally count={Math.min(pendingCount, 20)} size="sm" tone="red" seed="grading-pending-tally" />
            </div>
            <Tabs value={subFilter} onValueChange={(v) => setSubFilter(v as typeof subFilter)}>
              <TabsList className="h-8">
                <TabsTrigger value="all" className="text-xs">全部</TabsTrigger>
                <TabsTrigger value="pending" className="text-xs">待批({pendingCount})</TabsTrigger>
                <TabsTrigger value="graded" className="text-xs">已批</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>

          <ScrollArea className="mt-3 max-h-36">
            <div className="flex flex-wrap gap-2 pb-1">
              {filteredSubmissions.map((sub) => {
                const isSelected = sub.id === activeSubmission?.id;
                return (
                  <Button
                    key={sub.id}
                    type="button"
                    size="sm"
                    variant={isSelected ? "default" : "outline"}
                    onClick={() => selectSubmission(sub)}
                    className="gap-1.5"
                  >
                    <span>{sub.studentName}</span>
                    {sub.status === "graded" ? (
                      <Badge variant="secondary" className="tabular-nums text-xs">
                        {sub.score}分
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="text-xs">待批</Badge>
                    )}
                  </Button>
                );
              })}
            </div>
          </ScrollArea>
        </Paper>

        {/* 学生答卷活页纸 */}
        {loadingSubs ? (
          <LooseleafSectionSkeleton rows={2} />
        ) : !activeSubmission ? (
          <Empty seed="grading-empty-sub">
            <EmptyHeader>
              <EmptyTitle>当前筛选下暂无学生答卷</EmptyTitle>
              <EmptyDescription>等待学生提交，或切换上方提交状态标签查看。</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <Paper
            stock="paper"
            rules="ruled"
            fastener="clip"
            seed={`student-paper-${activeSubmission.id}`}
            className="flex-1 space-y-4 p-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-xs text-ink-muted">学生答卷活页纸</p>
                <h3 className="font-hand text-xl font-bold text-ink">
                  {activeSubmission.studentName} · 《{gradingAssignment.titleZh}》
                </h3>
                <p className="mt-0.5 text-xs text-ink-muted">
                  提交时间：{formatShortDate(activeSubmission.submittedAt)}
                  {activeSubmission.isLate ? " · 迟交" : ""}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {typeof activeSubmission.autoObjectiveScore === "number" ? (
                  <Badge variant="secondary" className="tabular-nums">
                    客观题自动判分：{activeSubmission.autoObjectiveScore} 分
                  </Badge>
                ) : null}
                <Button type="button" size="sm" variant="ghost" onClick={() => void handleLoadVersions()}>
                  <History className="size-3.5" />
                  <span>提交版本 ({activeSubmission.versionCount ?? 1})</span>
                </Button>
              </div>
            </div>

            <Separator />

            <div className="whitespace-pre-wrap font-hand text-base leading-7 text-ink">
              {activeSubmission.content || "（该生未填写文字作答，请查看客观题或附件）"}
            </div>

            {activeSubmission.quizAnswers && activeSubmission.quizAnswers.length > 0 ? (
              <Paper stock="slip" edge="cut" tilt={false} seed="obj-answers" className="space-y-2 p-3.5">
                <p className="font-hand text-sm font-bold text-ink">客观题作答明细</p>
                {activeSubmission.quizAnswers.map((qa, i) => (
                  <div key={qa.questionId} className="flex items-center justify-between text-xs">
                    <span className="text-ink-muted">第 {i + 1} 题</span>
                    <span className="font-mono font-bold text-ink">{qa.answer}</span>
                  </div>
                ))}
              </Paper>
            ) : null}

            <Collapsible open={versionsOpen} onOpenChange={setVersionsOpen}>
              <CollapsibleContent className="space-y-2 pt-2">
                <p className="font-hand text-xs font-bold text-ink-muted">历史提交版本快照</p>
                {versions.length === 0 ? (
                  <p className="text-xs text-ink-muted">暂无更早的历史提交快照。</p>
                ) : (
                  versions.map((v) => (
                    <Paper key={v.id} stock="slip" edge="cut" tilt={false} seed={`ver-${v.id}`} className="p-2.5 text-xs">
                      <span className="font-bold">V{v.versionNumber}</span> · {formatShortDate(v.createdAt)} ·{" "}
                      {v.score !== null ? `${v.score} 分` : "未评分"}
                    </Paper>
                  ))
                )}
              </CollapsibleContent>
            </Collapsible>
          </Paper>
        )}
      </div>
    );

    const rightPane = (
      <div className="flex h-full flex-col gap-4 pl-1">
        <StickyNote color="pink" seed="redpen-grading-note" tilt={false} className="w-full max-w-none space-y-4">
          <StickyNoteTitle className="flex items-center justify-between gap-2">
            <span className="font-hand text-lg font-bold text-red">红笔批改便签</span>
            <Stamp
              text={stampText}
              shape="round"
              ink="red"
              size={64}
              tilt={-8}
              seed={`score-stamp-${scoreInput}`}
            />
          </StickyNoteTitle>

          <StickyNoteContent className="space-y-4">
            {/* 分数滑块 + 数字输入 */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="redpen-score" className="text-xs font-bold text-ink">
                  红笔总分（满分 {maxScore}）
                </Label>
                <span className="font-mono text-sm font-bold tabular-nums text-red">
                  {scoreInput} 分 ({scorePercent}%)
                </span>
              </div>
              <div className="flex items-center gap-3">
                <Slider
                  value={[scoreInput]}
                  max={maxScore}
                  step={1}
                  onValueChange={(vals) => setScoreInput(vals[0] ?? 0)}
                  className="flex-1"
                />
                <Input
                  id="redpen-score"
                  type="number"
                  min={0}
                  max={maxScore}
                  value={scoreInput}
                  onChange={(e) => setScoreInput(Math.max(0, Math.min(maxScore, Number(e.target.value) || 0)))}
                  className="w-20 text-right font-mono tabular-nums"
                />
              </div>
            </div>

            {/* 量规分项打分 */}
            {gradingAssignment.rubric && gradingAssignment.rubric.length > 0 ? (
              <div className="space-y-2 rounded-sm border border-line-soft/70 bg-paper/50 p-3">
                <p className="font-hand text-xs font-bold text-ink">评分量规（Rubric）</p>
                {gradingAssignment.rubric.map((r) => {
                  const val = rubricScores[r.criterion] ?? Math.round(r.maxPoints * 0.85);
                  return (
                    <div key={r.criterion} className="flex items-center justify-between gap-2 text-xs">
                      <span className="truncate text-ink">{r.criterion}</span>
                      <div className="flex items-center gap-1">
                        <Input
                          type="number"
                          min={0}
                          max={r.maxPoints}
                          value={val}
                          onChange={(e) => {
                            const nextVal = Math.max(0, Math.min(r.maxPoints, Number(e.target.value) || 0));
                            const nextMap = { ...rubricScores, [r.criterion]: nextVal };
                            setRubricScores(nextMap);
                            const sum = (gradingAssignment.rubric ?? []).reduce(
                              (acc, item) => acc + (nextMap[item.criterion] ?? Math.round(item.maxPoints * 0.85)),
                              0,
                            );
                            setScoreInput(Math.min(maxScore, sum));
                          }}
                          className="h-7 w-16 text-right font-mono text-xs tabular-nums"
                        />
                        <span className="text-ink-muted">/ {r.maxPoints}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : null}

            {/* AI 辅助批改建议 Callout */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-ink">AI 辅助批改建议</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={loadingAISuggestion || !activeSubmission}
                  onClick={() => void handleRequestAIGrade()}
                >
                  <Sparkles className="size-3.5" />
                  <span>{loadingAISuggestion ? "分析中..." : "生成 AI 建议"}</span>
                </Button>
              </div>
              {aiSuggestionText ? (
                <Callout direction="left" tone="red" arrow={false} className="max-w-none whitespace-pre-wrap text-xs">
                  {aiSuggestionText}
                </Callout>
              ) : null}
            </div>

            {/* 红笔评语 + 评语库 Popover */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="redpen-feedback" className="text-xs font-bold text-ink">
                  红笔评语
                </Label>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button type="button" size="sm" variant="ghost">
                      <MessageSquareQuote className="size-3.5" />
                      <span>评语库</span>
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-72 space-y-1.5 p-2.5">
                    <p className="font-hand text-xs font-bold text-ink">点击插入常用红笔评语</p>
                    {(commentTemplates.length > 0
                      ? commentTemplates.map((t) => t.content)
                      : [
                          "解题思路清晰，步骤规范工整，继续保持！",
                          "配方法符号变换处有小疏漏，已标出，请订正。",
                          "结论正确，建议补充关键辅助线说明。",
                        ]
                    ).map((text, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() =>
                          setFeedbackInput((prev) => (prev ? `${prev}\n${text}` : text))
                        }
                        className="block w-full rounded-sm px-2 py-1.5 text-left text-xs text-ink hover:bg-paper-shade"
                      >
                        {text}
                      </button>
                    ))}
                  </PopoverContent>
                </Popover>
              </div>
              <Textarea
                id="redpen-feedback"
                rows={4}
                value={feedbackInput}
                onChange={(e) => setFeedbackInput(e.target.value)}
                placeholder="写下鼓励与订正要点（⌘/Ctrl+Enter 快速保存，J/K 切换下一份答卷）..."
              />
            </div>
          </StickyNoteContent>

          <StickyNoteFooter className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!activeSubmission}
                onClick={() => setReturnDialogOpen(true)}
              >
                <RotateCcw className="size-3.5" />
                <span>退回重做</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setReleaseDialogOpen(true)}
              >
                <Send className="size-3.5" />
                <span>发布成绩</span>
              </Button>
            </div>
            <Button
              type="button"
              size="sm"
              disabled={savingGrade || !activeSubmission}
              onClick={() => void handleSaveGrade()}
            >
              <CheckCircle2 className="size-4" />
              <span>{savingGrade ? "保存中..." : "保存红笔批改 (⌘↵)"}</span>
            </Button>
          </StickyNoteFooter>
        </StickyNote>
      </div>
    );

    return (
      <div className="flex flex-col gap-5">
        <Paper stock="slip" edge="cut" tilt={false} seed="grading-topbar" className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" size="sm" variant="outline" onClick={() => setGradingAssignment(null)}>
              <ArrowLeft className="size-4" />
              <span>返回作业目录</span>
            </Button>
            <div>
              <h2 className="font-hand text-lg font-bold text-ink">
                分屏红笔批改工作台 · 《{gradingAssignment.titleZh}》
              </h2>
              <p className="text-xs text-ink-muted">
                快捷键：J / K 切换答卷 · ⌘/Ctrl + Enter 保存批改
              </p>
            </div>
          </div>
          <Stamp
            text={`已批 ${submissions.length - pendingCount}/${submissions.length}`}
            shape="rect"
            ink="red"
            w={92}
            h={28}
            tilt={-2}
            seed="grading-progress-stamp"
          />
        </Paper>

        {/* Desktop Resizable Split Screen */}
        <div className="hidden lg:block">
          <ResizablePanelGroup orientation="horizontal" className="min-h-[540px] gap-2">
            <ResizablePanel defaultSize={58} minSize={38}>
              {leftPane}
            </ResizablePanel>
            <ResizableHandle withHandle seed="grading-split-handle" />
            <ResizablePanel defaultSize={42} minSize={32}>
              {rightPane}
            </ResizablePanel>
          </ResizablePanelGroup>
        </div>

        {/* Mobile / Tablet Stacked Layout */}
        <div className="flex flex-col gap-4 lg:hidden">
          {leftPane}
          {rightPane}
        </div>

        {/* 发布成绩确认 AlertDialog */}
        <AlertDialog open={releaseDialogOpen} onOpenChange={setReleaseDialogOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>确认公开发布本次作业成绩？</AlertDialogTitle>
              <AlertDialogDescription>
                发布后，所有已批改学生的分数与红笔评语将同步推送给学生与家长端。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>暂不发布</AlertDialogCancel>
              <AlertDialogAction onClick={() => void handleReleaseGrades()}>
                确认发布成绩
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {/* 退回重做 Dialog */}
        <Dialog open={returnDialogOpen} onOpenChange={setReturnDialogOpen}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>退回重做 · {activeSubmission?.studentName}</DialogTitle>
              <DialogDescription>填写订正要求，学生修改后可再次提交新版本。</DialogDescription>
            </DialogHeader>
            <Textarea
              rows={3}
              value={returnReason}
              onChange={(e) => setReturnReason(e.target.value)}
            />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setReturnDialogOpen(false)}>
                取消
              </Button>
              <Button type="button" onClick={() => void handleReturnForRevision()}>
                确认退回
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    );
  }

  // ==================== 作业目录态 ====================
  return (
    <div className="flex flex-col gap-6">
      <ClassContextBar
        classes={classes}
        selectedClassId={selectedClassId}
        onSelectClassId={onSelectClassId}
        extra={
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="open-assignment-exam-slot-btn"
              onClick={() => openUnifiedCreateDrawer("exam")}
            >
              <FileUp className="size-4" />
              <span>AI 试卷解析导入</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="open-assignment-bank-slot-btn"
              onClick={() => openUnifiedCreateDrawer("bank")}
            >
              <BookOpenCheck className="size-4" />
              <span>校本题库选题</span>
            </Button>
            <Button
              type="button"
              size="sm"
              data-testid="open-assignment-create-drawer-btn"
              onClick={() => openUnifiedCreateDrawer("none")}
            >
              <Plus className="size-4" />
              <span>布置新作业</span>
            </Button>
          </>
        }
      />

      <Paper stock="paper" rules="ruled" seed="assignments-dir-paper" className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-hand text-2xl font-bold text-ink">作业目录与红笔批改入口</h2>
            <p className="text-xs text-ink-muted">
              按状态筛选班级作业，点击「红笔批改」进入 12 栏双纸页分屏批改工作台
            </p>
          </div>

          <Tabs value={statusFilter} onValueChange={(v) => setStatusFilter(v as StatusFilter)}>
            <TabsList>
              <TabsTrigger value="all">全部 ({assignments.length})</TabsTrigger>
              <TabsTrigger value="published">已发布</TabsTrigger>
              <TabsTrigger value="draft">草稿</TabsTrigger>
              <TabsTrigger value="closed">已截止</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        <Separator className="my-4" />

        {loadingList ? (
          <LooseleafSectionSkeleton rows={3} />
        ) : filteredAssignments.length === 0 ? (
          <Empty seed="asg-dir-empty">
            <EmptyHeader>
              <EmptyTitle>当前筛选下暂无作业</EmptyTitle>
              <EmptyDescription>点击右上角「布置新作业」或「AI 试卷解析导入」快速发布。</EmptyDescription>
            </EmptyHeader>
            <Button type="button" size="sm" onClick={() => openUnifiedCreateDrawer("none")}>
              布置第一份作业
            </Button>
          </Empty>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {filteredAssignments.map((asg) => {
              const statusInk =
                asg.status === "published" ? "green" : asg.status === "closed" ? "ink" : "ink-you";
              const statusText =
                asg.status === "published" ? "LIVE" : asg.status === "closed" ? "CLOSED" : "DRAFT";
              return (
                <IndexCard key={asg.id} seed={`asg-card-${asg.id}`} hole>
                  <IndexCardHeader className="pb-2">
                    <div className="flex items-start justify-between gap-2">
                      <IndexCardTitle className="font-hand text-base font-bold text-ink">
                        {asg.titleZh}
                      </IndexCardTitle>
                      <Stamp
                        text={statusText}
                        shape="rect"
                        ink={statusInk}
                        w={62}
                        h={24}
                        tilt={-2}
                        seed={`asg-st-${asg.id}`}
                      />
                    </div>
                  </IndexCardHeader>
                  <IndexCardContent className="space-y-2 text-xs text-ink-soft">
                    <p className="line-clamp-2">{asg.descriptionZh || "暂无作业说明"}</p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline">截止 {formatShortDate(asg.dueAt)}</Badge>
                      <Badge variant="secondary" className="tabular-nums">满分 {asg.maxScore ?? 100}</Badge>
                      {asg.isScheduled ? <Badge variant="outline">定时发布</Badge> : null}
                      {asg.targetGroupIds && asg.targetGroupIds.length > 0 ? (
                        <Badge variant="secondary">分层布置</Badge>
                      ) : null}
                    </div>
                  </IndexCardContent>
                  <IndexCardFooter className="flex flex-wrap items-center justify-between gap-1.5 pt-2">
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => void openGradingWorkbench(asg)}
                    >
                      <ClipboardCheck className="size-3.5" />
                      <span>红笔批改</span>
                    </Button>
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => void handleRemindMissing(asg)}
                        aria-label="一键催交"
                      >
                        <BellRing className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => openEditEditor(asg)}
                      >
                        编辑
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="text-red"
                        onClick={() => setDeleteTarget(asg)}
                        aria-label="删除作业"
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  </IndexCardFooter>
                </IndexCard>
              );
            })}
          </div>
        )}
      </Paper>

      <InlineContextualAgentBar
        role="teacher"
        sectionLabel="作业与红笔批改"
        activeTab="assignments"
        classId={activeClass?.id ?? null}
        classNameLabel={activeClass?.className}
        userId={currentUserId || null}
        entities={[
          ...(activeClass
            ? [{ type: "class" as const, id: activeClass.id, label: activeClass.className }]
            : []),
          ...(editingAsg
            ? [{ type: "assignment" as const, id: editingAsg.id, label: editingAsg.titleZh }]
            : assignments[0]
              ? [{ type: "assignment" as const, id: assignments[0].id, label: assignments[0].titleZh }]
              : []),
        ]}
        contextSummary={`当前班级：${activeClass?.className ?? "全部班级"} · 共 ${assignments.length} 份作业`}
        quickPrompts={[
          "帮我出一套 5 道二次函数分层课后练习（含参考答案）",
          "把这份作业的评分量规拆分为 3 个便于学生自查的维度",
        ]}
        onCardAction={(card, action) => handleTeacherAgentCardAction(card, action, onNavigateTab)}
        onActionUpdated={(action) => {
          if (shouldRefreshOnAgentActionUpdate(action)) {
            if (activeClass?.id) {
              void loadAssignments(activeClass.id);
            }
            onRefreshWorkspace?.();
          }
        }}
      />

      {/* 单一同屏作业发布抽屉（内置校本题库与 AI 试卷解析插槽，无跨弹窗接力） */}
      <Sheet open={editorOpen} onOpenChange={setEditorOpen}>
        <SheetContent
          side="right"
          data-testid="teacher-assignment-unified-drawer"
          className={
            drawerSlot === "none"
              ? "w-full overflow-y-auto sm:max-w-2xl"
              : "w-full overflow-y-auto sm:max-w-4xl"
          }
        >
          <SheetHeader>
            <SheetTitle>{editingAsg ? "编辑作业活页" : "布置新作业"}</SheetTitle>
            <SheetDescription>
              默认已预填常用截止时间与满分；可在同屏切换「校本题库」或「AI 试卷解析」直接回填当前表单。
            </SheetDescription>
          </SheetHeader>

          {/* 同屏辅助插槽切换条 */}
          <div className="mt-4 flex flex-wrap items-center gap-2 border-b border-line-soft pb-3">
            <Button
              type="button"
              size="sm"
              variant={drawerSlot === "none" ? "default" : "outline"}
              data-testid="assignment-slot-tab-none"
              onClick={() => handleSwitchDrawerSlot("none")}
            >
              <span>仅表单编写</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant={drawerSlot === "bank" ? "default" : "outline"}
              data-testid="assignment-slot-tab-bank"
              onClick={() => handleSwitchDrawerSlot("bank")}
            >
              <BookOpenCheck className="size-3.5" />
              <span>校本题库选题</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant={drawerSlot === "exam" ? "default" : "outline"}
              data-testid="assignment-slot-tab-exam"
              onClick={() => handleSwitchDrawerSlot("exam")}
            >
              <FileUp className="size-3.5" />
              <span>AI 试卷解析</span>
            </Button>
          </div>

          <div
            className={
              drawerSlot === "none"
                ? "mt-4 grid grid-cols-1 gap-4"
                : "mt-4 grid grid-cols-1 gap-5 lg:grid-cols-12"
            }
          >
            {/* 左侧主表单 */}
            <div className={drawerSlot === "none" ? "space-y-4" : "space-y-4 lg:col-span-7"}>
              <div className="grid gap-1.5">
                <Label htmlFor="asg-title">作业标题</Label>
                <Input
                  id="asg-title"
                  data-testid="assignment-title-input"
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  placeholder="例如：第 22 章 二次函数顶点式分层练习"
                />
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="asg-desc">作业要求与题目说明</Label>
                <Textarea
                  id="asg-desc"
                  data-testid="assignment-desc-input"
                  rows={6}
                  value={formDesc}
                  onChange={(e) => setFormDesc(e.target.value)}
                  placeholder="填写解题步骤要求、提交格式或附带题干；也可从右侧题库/AI解析直接回填..."
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="grid gap-1.5">
                  <Label htmlFor="asg-due">截止时间</Label>
                  <Input
                    id="asg-due"
                    data-testid="assignment-due-input"
                    type="datetime-local"
                    value={formDueAt}
                    onChange={(e) => setFormDueAt(e.target.value)}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="asg-max">满分</Label>
                  <Input
                    id="asg-max"
                    data-testid="assignment-max-score-input"
                    type="number"
                    value={formMaxScore}
                    onChange={(e) => setFormMaxScore(e.target.value)}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label>状态</Label>
                  <Select
                    value={formStatus}
                    onValueChange={(v) => setFormStatus(v as "draft" | "published" | "closed")}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="published">立即发布</SelectItem>
                      <SelectItem value="draft">保存草稿</SelectItem>
                      <SelectItem value="closed">已截止</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* 可折叠高级评分量规区域 */}
              <div className="rounded-sm border border-line-soft bg-paper-shade/40 p-3">
                <button
                  type="button"
                  data-testid="assignment-rubric-toggle"
                  onClick={() => setRubricExpanded((prev) => !prev)}
                  className="flex w-full items-center justify-between gap-2 text-left"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-hand text-sm font-bold text-ink">
                      高级评分量规（Rubric）
                    </span>
                    <Badge variant="outline" className="tabular-nums text-xs">
                      {formRubric.length} 项 · 共 {rubricTotalPoints} 分
                    </Badge>
                  </div>
                  <ChevronDown
                    className={`size-4 text-ink-muted transition-transform ${rubricExpanded ? "rotate-180" : ""}`}
                  />
                </button>

                <Collapsible open={rubricExpanded} onOpenChange={setRubricExpanded}>
                  <CollapsibleContent className="mt-3 space-y-2 border-t border-line-soft pt-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-ink-muted">
                        自定义各维度名称与分值，批改时支持逐项打分
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setFormRubric((prev) => [
                            ...prev,
                            { criterion: `评分维度 ${prev.length + 1}`, maxPoints: 20, description: "" },
                          ])
                        }
                      >
                        <Plus className="size-3.5" />
                        <span>加一项</span>
                      </Button>
                    </div>
                    {formRubric.map((r, idx) => (
                      <div key={`${r.criterion}-${idx}`} className="flex items-center gap-2">
                        <Input
                          value={r.criterion}
                          onChange={(e) =>
                            setFormRubric((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, criterion: e.target.value } : item,
                              ),
                            )
                          }
                          className="flex-1"
                        />
                        <Input
                          type="number"
                          value={r.maxPoints}
                          onChange={(e) =>
                            setFormRubric((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, maxPoints: Number(e.target.value) || 0 } : item,
                              ),
                            )
                          }
                          className="w-20 tabular-nums"
                        />
                        {formRubric.length > 1 ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            aria-label="移除评分维度"
                            className="px-2 text-ink-muted hover:text-red"
                            onClick={() =>
                              setFormRubric((prev) => prev.filter((_, i) => i !== idx))
                            }
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        ) : null}
                      </div>
                    ))}
                  </CollapsibleContent>
                </Collapsible>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line-soft pt-3">
                <Button type="button" variant="outline" onClick={() => setEditorOpen(false)}>
                  取消
                </Button>
                <Button
                  type="button"
                  data-testid="assignment-submit-btn"
                  disabled={savingAsg}
                  onClick={() => void handleSaveAssignment()}
                >
                  {savingAsg ? "保存中..." : editingAsg ? "保存修改" : "保存并发布"}
                </Button>
              </div>
            </div>

            {/* 右侧内置插槽：校本题库选题 */}
            {drawerSlot === "bank" ? (
              <Paper
                stock="slip"
                edge="cut"
                tilt={false}
                seed="assignment-inline-bank-slot"
                data-testid="assignment-slot-bank-panel"
                className="flex flex-col gap-3 p-4 lg:col-span-5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="font-hand text-base font-bold text-ink">校本题库选题</p>
                    <p className="text-xs text-ink-muted">勾选题目后直接回填左侧作业说明</p>
                  </div>
                  <Badge variant="secondary" className="tabular-nums">
                    已选 {selectedBankIds.length}
                  </Badge>
                </div>

                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-muted" />
                  <Input
                    value={bankSearchQuery}
                    onChange={(e) => setBankSearchQuery(e.target.value)}
                    placeholder="搜索题干关键词..."
                    className="h-8 pl-8 text-xs"
                  />
                </div>

                <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                  {loadingBank ? (
                    <p className="py-4 text-center text-xs text-ink-muted">正在加载校本题库...</p>
                  ) : filteredBankQuestions.length === 0 ? (
                    <Empty seed="qbank-empty">
                      <EmptyHeader>
                        <EmptyTitle>题库暂无匹配题目</EmptyTitle>
                        <EmptyDescription>
                          可直接编写题目，或切换至「AI 试卷解析」导入试卷。
                        </EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  ) : (
                    filteredBankQuestions.map((q) => {
                      const checked = selectedBankIds.includes(q.id);
                      return (
                        <Paper
                          key={q.id}
                          stock="paper"
                          edge="cut"
                          tilt={false}
                          seed={`qb-${q.id}`}
                          className="flex items-start justify-between gap-2.5 p-2.5"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="font-hand text-xs font-bold text-ink">{q.stem}</p>
                            <p className="mt-0.5 text-xs text-ink-muted">
                              {q.subject} · {q.questionType} · {q.defaultPoints} 分
                            </p>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant={checked ? "default" : "outline"}
                            className="h-7 shrink-0 px-2 text-xs"
                            onClick={() =>
                              setSelectedBankIds((prev) =>
                                checked ? prev.filter((id) => id !== q.id) : [...prev, q.id],
                              )
                            }
                          >
                            {checked ? "已选" : "选用"}
                          </Button>
                        </Paper>
                      );
                    })
                  )}
                </div>

                <Button
                  type="button"
                  size="sm"
                  data-testid="assignment-bank-fill-btn"
                  disabled={selectedBankIds.length === 0}
                  onClick={handleFillQuestionsFromBank}
                >
                  回填至作业说明 ({selectedBankIds.length})
                </Button>
              </Paper>
            ) : null}

            {/* 右侧内置插槽：AI 试卷解析 */}
            {drawerSlot === "exam" ? (
              <Paper
                stock="slip"
                edge="cut"
                tilt={false}
                seed="assignment-inline-exam-slot"
                data-testid="assignment-slot-exam-panel"
                className="flex flex-col gap-3 p-4 lg:col-span-5"
              >
                <div>
                  <p className="font-hand text-base font-bold text-ink">AI 试卷解析导入</p>
                  <p className="text-xs text-ink-muted">
                    上传试卷图片、PDF 或 Word 文档，解析结果将直接回填至左侧标题与作业说明，无需切换窗口。
                  </p>
                </div>

                <div className="space-y-2 rounded-sm border border-line-soft bg-paper/75 p-3">
                  <Label htmlFor="asg-exam-file" className="text-xs">
                    选择试卷文件（PDF / Word / 图片）
                  </Label>
                  <Input
                    id="asg-exam-file"
                    type="file"
                    accept=".pdf,.doc,.docx,.png,.jpg,.jpeg"
                    onChange={(e) => setExamFile(e.target.files?.[0] ?? null)}
                  />
                  {examFile ? (
                    <p className="truncate text-xs text-ink-muted">已选文件：{examFile.name}</p>
                  ) : null}
                </div>

                <Button
                  type="button"
                  size="sm"
                  data-testid="assignment-exam-parse-btn"
                  disabled={!examFile || parsingExam}
                  onClick={() => void handleParseExam()}
                >
                  <Sparkles className="size-3.5" />
                  <span>{parsingExam ? "AI 解析中..." : "开始解析并回填"}</span>
                </Button>
              </Paper>
            ) : null}
          </div>
        </SheetContent>
      </Sheet>

      {/* 删除作业确认 AlertDialog */}
      <AlertDialog open={Boolean(deleteTarget)} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认将作业移入回收站？</AlertDialogTitle>
            <AlertDialogDescription>
              作业《{deleteTarget?.titleZh}》将移入回收站，可在 30 天内随时恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleDeleteAssignment()}>确认删除</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
