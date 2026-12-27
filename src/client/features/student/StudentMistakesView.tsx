import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookMarked,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Edit3,
  Filter,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Undo2,
} from "lucide-react";
import type {
  FsrsRating,
  MistakeDifficulty,
  MistakeMasteryStatus,
  MistakeNotebookItem,
  MistakePreviousFsrsSnapshot,
  MistakeReviewStats,
} from "@shared/types";
import {
  createStudentMistake,
  deleteStudentMistake,
  getStudentMistakeReviewStats,
  listDueStudentMistakes,
  listStudentMistakes,
  reviewStudentMistake,
  undoStudentMistakeReview,
  updateStudentMistake,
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
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { FlipCard, FlipCardBack, FlipCardFront } from "@/components/ui/flip-card";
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
import { Progress } from "@/components/ui/progress";
import { Seal } from "@/components/ui/seal";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import { StickyNote, StickyNoteContent, StickyNoteTitle } from "@/components/ui/sticky-note";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tally } from "@/components/ui/tally";
import { Textarea } from "@/components/ui/textarea";
import {
  formatShortDate,
  handleStudentAgentCardAction,
  shouldRefreshOnStudentActionUpdate,
  StudentSectionSkeleton,
  useStudentSandboxWriteGuard,
  type StudentTabId,
  type TutorLaunchContext,
} from "./shared";

export interface StudentMistakesViewProps {
  userId?: string | null;
  studentId?: string | null;
  studentName?: string | null;
  initialMode?: "catalog" | "review";
  onClearInitialMode?: () => void;
  onLaunchTutor?: (ctx: TutorLaunchContext) => void;
  onNavigateTab?: (tab: StudentTabId) => void;
  onRefreshHub?: () => void;
}

interface LastUndoRecord {
  mistakeId: string;
  reviewLogId: string;
  previousSnapshot: MistakePreviousFsrsSnapshot;
  mistakeTitle: string;
}

const DIFFICULTY_LABELS: Record<MistakeDifficulty, string> = {
  easy: "基础",
  medium: "中等",
  hard: "进阶",
};

const MASTERY_STAMPS: Record<MistakeMasteryStatus, string> = {
  unmastered: "TODO",
  reviewing: "REVIEW",
  mastered: "MASTERED",
};

const RATING_META: Array<{
  rating: FsrsRating;
  label: string;
  stamp: string;
  ink: "red" | "ink" | "ink-you" | "green";
  fallbackInterval: string;
}> = [
  { rating: 1, label: "重来", stamp: "AGAIN", ink: "red", fallbackInterval: "10 分钟后" },
  { rating: 2, label: "困难", stamp: "HARD", ink: "ink", fallbackInterval: "1 天后" },
  { rating: 3, label: "良好", stamp: "GOOD", ink: "ink-you", fallbackInterval: "3 天后" },
  { rating: 4, label: "简单", stamp: "EASY", ink: "green", fallbackInterval: "7 天后" },
];

export function StudentMistakesView({
  userId = null,
  studentId = null,
  studentName = null,
  initialMode,
  onClearInitialMode,
  onLaunchTutor,
  onNavigateTab,
  onRefreshHub,
}: StudentMistakesViewProps) {
  const { guardWrite } = useStudentSandboxWriteGuard();
  const [mode, setMode] = useState<"catalog" | "review">(initialMode ?? "catalog");
  const [loading, setLoading] = useState(true);
  const [mistakes, setMistakes] = useState<MistakeNotebookItem[]>([]);
  const [dueQueue, setDueQueue] = useState<MistakeNotebookItem[]>([]);
  const [stats, setStats] = useState<MistakeReviewStats | null>(null);

  // Filters
  const [filterOpen, setFilterOpen] = useState(false);
  const [subjectFilter, setSubjectFilter] = useState("all");
  const [masteryFilter, setMasteryFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");

  // FlipCard review state
  const [flipped, setFlipped] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [reviewedInSession, setReviewedInSession] = useState(0);
  const [lastUndo, setLastUndo] = useState<LastUndoRecord | null>(null);
  const cardShownAtRef = useRef<number>(Date.now());

  // Create / Edit / Delete dialogs
  const [formOpen, setFormOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<MistakeNotebookItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MistakeNotebookItem | null>(null);
  const [savingForm, setSavingForm] = useState(false);

  // Form fields
  const [formSubject, setFormSubject] = useState("数学");
  const [formKnowledgePoint, setFormKnowledgePoint] = useState("");
  const [formQuestionText, setFormQuestionText] = useState("");
  const [formStudentAnswer, setFormStudentAnswer] = useState("");
  const [formCorrectAnswer, setFormCorrectAnswer] = useState("");
  const [formErrorReason, setFormErrorReason] = useState("");
  const [formDifficulty, setFormDifficulty] = useState<MistakeDifficulty>("medium");
  const [formNotes, setFormNotes] = useState("");

  useEffect(() => {
    if (initialMode) {
      setMode(initialMode);
      onClearInitialMode?.();
    }
  }, [initialMode, onClearInitialMode]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [allRes, dueRes, statsRes] = await Promise.allSettled([
        listStudentMistakes(),
        listDueStudentMistakes(),
        getStudentMistakeReviewStats(),
      ]);
      if (allRes.status === "fulfilled") {
        setMistakes(allRes.value.mistakes ?? []);
      }
      if (dueRes.status === "fulfilled") {
        const items = dueRes.value.items ?? dueRes.value.dueMistakes ?? [];
        setDueQueue(items);
      }
      if (statsRes.status === "fulfilled") {
        setStats(statsRes.value);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeReviewCard = dueQueue[0] ?? null;

  useEffect(() => {
    cardShownAtRef.current = Date.now();
    setFlipped(false);
  }, [activeReviewCard?.id]);

  const handleUndoReview = useCallback(
    async (record: LastUndoRecord | null) => {
      if (!record) return;
      if (!guardWrite("撤销错题复习评分")) return;
      try {
        await undoStudentMistakeReview(record.mistakeId, {
          reviewLogId: record.reviewLogId,
          previousSnapshot: record.previousSnapshot,
        });
        setLastUndo(null);
        setReviewedInSession((n) => Math.max(0, n - 1));
        toast.success(`已撤销「${record.mistakeTitle}」的上一次复习评分`);
        void loadData();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "撤销复习评分失败");
      }
    },
    [guardWrite, loadData],
  );

  // Ctrl+Z / Cmd+Z keyboard shortcut to undo last review rating
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (mode !== "review" || !lastUndo) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        void handleUndoReview(lastUndo);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleUndoReview, lastUndo, mode]);

  const handleRateCard = async (rating: FsrsRating) => {
    if (!activeReviewCard || reviewing) return;
    if (!guardWrite("提交错题复习记忆评分")) return;

    setReviewing(true);
    const elapsedMs = Math.max(500, Date.now() - cardShownAtRef.current);
    try {
      const res = await reviewStudentMistake(activeReviewCard.id, { rating, elapsedMs });
      const undoInfo: LastUndoRecord | null =
        res.reviewLog && res.previousSnapshot
          ? {
              mistakeId: activeReviewCard.id,
              reviewLogId: res.reviewLog.id,
              previousSnapshot: res.previousSnapshot,
              mistakeTitle: activeReviewCard.knowledgePoint || activeReviewCard.subject,
            }
          : null;

      setLastUndo(undoInfo);
      setReviewedInSession((n) => n + 1);
      setDueQueue((prev) => prev.slice(1));
      setMistakes((prev) =>
        prev.map((m) => (m.id === activeReviewCard.id ? res.mistake : m)),
      );

      const ratingLabel = RATING_META.find((r) => r.rating === rating)?.label ?? "已评分";
      toast.success(`已记录「${ratingLabel}」，系统已规划下次记忆巩固时间`, {
        action: undoInfo
          ? {
              label: "撤销 (Ctrl+Z)",
              onClick: () => void handleUndoReview(undoInfo),
            }
          : undefined,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "提交记忆评分失败");
    } finally {
      setReviewing(false);
    }
  };

  const openCreateDialog = () => {
    setEditingItem(null);
    setFormSubject("数学");
    setFormKnowledgePoint("");
    setFormQuestionText("");
    setFormStudentAnswer("");
    setFormCorrectAnswer("");
    setFormErrorReason("");
    setFormDifficulty("medium");
    setFormNotes("");
    setFormOpen(true);
  };

  const openEditDialog = (item: MistakeNotebookItem) => {
    setEditingItem(item);
    setFormSubject(item.subject);
    setFormKnowledgePoint(item.knowledgePoint);
    setFormQuestionText(item.questionText);
    setFormStudentAnswer(item.studentAnswer);
    setFormCorrectAnswer(item.correctAnswer);
    setFormErrorReason(item.errorReason);
    setFormDifficulty(item.difficulty);
    setFormNotes(item.notes);
    setFormOpen(true);
  };

  const handleSaveMistake = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!formKnowledgePoint.trim() || !formQuestionText.trim()) {
      toast.error("请填写知识点名称与原题内容");
      return;
    }
    if (!guardWrite(editingItem ? "编辑错题笔记" : "新增错题")) return;

    setSavingForm(true);
    try {
      if (editingItem) {
        const res = await updateStudentMistake(editingItem.id, {
          subject: formSubject.trim() || "数学",
          knowledgePoint: formKnowledgePoint.trim(),
          questionText: formQuestionText.trim(),
          studentAnswer: formStudentAnswer.trim(),
          correctAnswer: formCorrectAnswer.trim(),
          errorReason: formErrorReason.trim(),
          difficulty: formDifficulty,
          notes: formNotes.trim(),
        });
        setMistakes((prev) => prev.map((m) => (m.id === editingItem.id ? res.mistake : m)));
        toast.success("已更新错题活页卡片");
      } else {
        const res = await createStudentMistake({
          subject: formSubject.trim() || "数学",
          knowledgePoint: formKnowledgePoint.trim(),
          questionText: formQuestionText.trim(),
          studentAnswer: formStudentAnswer.trim(),
          correctAnswer: formCorrectAnswer.trim(),
          errorReason: formErrorReason.trim(),
          difficulty: formDifficulty,
          notes: formNotes.trim(),
        });
        setMistakes((prev) => [res.mistake, ...prev]);
        toast.success("已将新错题收录进活页错题本");
      }
      setFormOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存错题失败");
    } finally {
      setSavingForm(false);
    }
  };

  const handleToggleMastered = async (item: MistakeNotebookItem) => {
    if (!guardWrite("更新错题掌握状态")) return;
    const nextStatus: MistakeMasteryStatus =
      item.masteryStatus === "mastered" ? "reviewing" : "mastered";
    try {
      const res = await updateStudentMistake(item.id, { masteryStatus: nextStatus });
      setMistakes((prev) => prev.map((m) => (m.id === item.id ? res.mistake : m)));
      toast.success(nextStatus === "mastered" ? "已盖章标记为「已掌握」" : "已重新放回复习队列");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新状态失败");
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    if (!guardWrite("删除错题记录")) {
      setDeleteTarget(null);
      return;
    }
    try {
      await deleteStudentMistake(deleteTarget.id);
      setMistakes((prev) => prev.filter((m) => m.id !== deleteTarget.id));
      setDueQueue((prev) => prev.filter((m) => m.id !== deleteTarget.id));
      toast.success("已从错题本移除该卡片");
      setDeleteTarget(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除错题失败");
    }
  };

  const subjects = useMemo(() => {
    const set = new Set<string>();
    for (const m of mistakes) {
      if (m.subject) set.add(m.subject);
    }
    return Array.from(set);
  }, [mistakes]);

  const filteredMistakes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return mistakes.filter((m) => {
      if (subjectFilter !== "all" && m.subject !== subjectFilter) return false;
      if (masteryFilter !== "all" && m.masteryStatus !== masteryFilter) return false;
      if (q) {
        const hay = `${m.subject} ${m.knowledgePoint} ${m.questionText} ${m.errorReason}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [masteryFilter, mistakes, searchQuery, subjectFilter]);

  const reviewedToday = (stats?.reviewedToday ?? 0) + reviewedInSession;
  const reviewTotalTarget = Math.max(1, reviewedToday + dueQueue.length);
  const reviewPercent = Math.min(100, Math.round((reviewedToday / reviewTotalTarget) * 100));

  return (
    <div className="flex flex-col gap-6" data-student-view="mistakes">
      {/* 顶部纸眉 */}
      <Paper stock="paper" rules="ruled" fastener="clip" seed="student-mistakes-header" className="space-y-4 p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h1 className="font-hand text-2xl font-bold text-ink">活页错题本与科学间隔复习</h1>
            <p className="text-sm text-ink-muted">
              用翻卡自测巩固记忆，按遗忘曲线自动排期；支持 Ctrl+Z 随时撤销上一次自评
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" onClick={openCreateDialog}>
              <Plus className="size-4" />
              <span>新增错题卡</span>
            </Button>
            <Seal
              variant="scallop"
              text={`DUE ${dueQueue.length}`}
              tone="marker"
              size={54}
              seed="mistakes-due-seal"
            />
          </div>
        </div>

        <Tabs value={mode} onValueChange={(v) => setMode(v as "catalog" | "review")}>
          <TabsList>
            <TabsTrigger value="catalog">错题活页目录 ({mistakes.length})</TabsTrigger>
            <TabsTrigger value="review">沉浸翻转复习 ({dueQueue.length} 道到期)</TabsTrigger>
          </TabsList>

          {/* =================== 错题活页目录 =================== */}
          <TabsContent value="catalog" className="mt-4 space-y-4">
            <Collapsible open={filterOpen} onOpenChange={setFilterOpen}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <Input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索知识点、题干或错因..."
                  className="w-full sm:w-72"
                  aria-label="搜索错题"
                />
                <CollapsibleTrigger asChild>
                  <Button type="button" variant="outline" size="sm">
                    <Filter className="size-4" />
                    <span>学科与掌握度筛选</span>
                    {filterOpen ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
                  </Button>
                </CollapsibleTrigger>
              </div>

              <CollapsibleContent className="mt-3">
                <Paper stock="slip" seed="mistakes-filter-bar" className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-3">
                  <div className="space-y-1">
                    <Label>按学科</Label>
                    <Select value={subjectFilter} onValueChange={setSubjectFilter}>
                      <SelectTrigger>
                        <SelectValue placeholder="全部学科" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">全部学科</SelectItem>
                        {subjects.map((sub) => (
                          <SelectItem key={sub} value={sub}>
                            {sub}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1">
                    <Label>按掌握状态</Label>
                    <Select value={masteryFilter} onValueChange={setMasteryFilter}>
                      <SelectTrigger>
                        <SelectValue placeholder="全部状态" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">全部状态</SelectItem>
                        <SelectItem value="unmastered">待巩固</SelectItem>
                        <SelectItem value="reviewing">复习中</SelectItem>
                        <SelectItem value="mastered">已掌握</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="flex items-end">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setSubjectFilter("all");
                        setMasteryFilter("all");
                        setSearchQuery("");
                      }}
                    >
                      <RotateCcw className="size-3.5" />
                      <span>重置筛选</span>
                    </Button>
                  </div>
                </Paper>
              </CollapsibleContent>
            </Collapsible>

            {loading ? (
              <StudentSectionSkeleton rows={3} />
            ) : filteredMistakes.length === 0 ? (
              <Paper stock="index-card" seed="mistakes-empty" className="p-8">
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>活页错题本还是空的</EmptyTitle>
                    <EmptyDescription>
                      点击右上角「新增错题卡」手动记录，或在批改后的作业页一键收录错题。
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              </Paper>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {filteredMistakes.map((item) => (
                  <IndexCard key={item.id} seed={`mistake-card-${item.id}`} hole>
                    <IndexCardHeader className="h-auto min-h-[49px] flex-row items-start justify-between gap-2 pt-2 pb-2.5">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="outline">{item.subject}</Badge>
                          <Badge variant="secondary">{DIFFICULTY_LABELS[item.difficulty]}</Badge>
                        </div>
                        <IndexCardTitle className="font-hand text-base leading-snug font-bold text-ink">
                          {item.knowledgePoint}
                        </IndexCardTitle>
                      </div>
                      <Stamp
                        text={MASTERY_STAMPS[item.masteryStatus]}
                        shape="rect"
                        ink={
                          item.masteryStatus === "mastered"
                            ? "green"
                            : item.masteryStatus === "reviewing"
                              ? "ink-you"
                              : "red"
                        }
                        w={74}
                        h={26}
                        tilt={-3}
                        seed={`m-stamp-${item.id}`}
                      />
                    </IndexCardHeader>

                    <IndexCardContent className="space-y-2.5 pt-2 text-sm">
                      <p className="line-clamp-3 font-medium text-ink">{item.questionText}</p>
                      {item.errorReason ? (
                        <p className="rounded-sm border border-line-soft bg-paper-shade/40 px-2.5 py-1.5 text-xs text-ink-soft">
                          错因自查：{item.errorReason}
                        </p>
                      ) : null}
                      {item.notes ? (
                        <p className="text-xs text-ink-muted">个人反思：{item.notes}</p>
                      ) : null}
                      <p className="text-xs text-ink-muted">
                        下次复习：{formatShortDate(item.dueAt || item.fsrs?.dueAt)}
                      </p>
                    </IndexCardContent>

                    <IndexCardFooter className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => openEditDialog(item)}
                        >
                          <Edit3 className="size-3.5" />
                          <span>编辑笔记</span>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => void handleToggleMastered(item)}
                        >
                          <CheckCircle2 className="size-3.5" />
                          <span>{item.masteryStatus === "mastered" ? "重温" : "标为掌握"}</span>
                        </Button>
                        {onLaunchTutor ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              onLaunchTutor({
                                subject: item.subject,
                                knowledgePoint: item.knowledgePoint,
                                mistakeId: item.id,
                                prompt: `这道关于「${item.knowledgePoint}」的错题我卡壳了：${item.questionText}，请用提问带我理顺思路。`,
                              })
                            }
                          >
                            <Sparkles className="size-3.5" />
                            <span>问助教</span>
                          </Button>
                        ) : null}
                      </div>

                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={`删除错题 ${item.knowledgePoint}`}
                        onClick={() => setDeleteTarget(item)}
                      >
                        <Trash2 className="size-4 text-red" />
                      </Button>
                    </IndexCardFooter>
                  </IndexCard>
                ))}
              </div>
            )}
          </TabsContent>

          {/* =================== 沉浸翻转复习流 =================== */}
          <TabsContent value="review" className="mt-5 space-y-5">
            {/* 今日复习进度与正字计数 */}
            <Paper stock="slip" seed="review-progress-bar" className="space-y-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <BookMarked className="size-4 text-marker" />
                  <span className="font-hand text-base font-bold text-ink">
                    今日复习进度：已完成 {reviewedToday} 题，剩余 {dueQueue.length} 题
                  </span>
                  <Tally
                    count={Math.max(1, reviewedToday)}
                    size="sm"
                    tone="blue"
                    seed="review-today-tally"
                  />
                </div>
                {lastUndo ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void handleUndoReview(lastUndo)}
                  >
                    <Undo2 className="size-3.5" />
                    <span>撤销上次评分 (Ctrl+Z)</span>
                  </Button>
                ) : null}
              </div>
              <Progress value={reviewPercent} />
            </Paper>

            {activeReviewCard ? (
              <div className="mx-auto flex w-full max-w-2xl flex-col items-center gap-6">
                <FlipCard
                  flipped={flipped}
                  onFlippedChange={setFlipped}
                  label="翻转查看错题解析与反思"
                  className="h-80 w-full max-w-2xl sm:h-96"
                >
                  <FlipCardFront
                    seed={`flip-front-${activeReviewCard.id}`}
                    className="items-start justify-between p-6 text-left font-sans text-base"
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline">{activeReviewCard.subject}</Badge>
                        <Badge variant="secondary">{activeReviewCard.knowledgePoint}</Badge>
                      </div>
                      <span className="text-xs text-ink-muted">点击卡片翻面看解析</span>
                    </div>

                    <div className="my-auto space-y-3 py-2">
                      <p className="font-hand text-xl font-bold leading-snug text-ink">
                        {activeReviewCard.questionText}
                      </p>
                      {activeReviewCard.errorReason ? (
                        <p className="text-sm text-ink-muted">
                          上次错因提示：{activeReviewCard.errorReason}
                        </p>
                      ) : null}
                    </div>

                    <div className="flex w-full items-center justify-between text-xs text-ink-muted">
                      <span>先在脑中回想解题第一步，再轻点翻开背面</span>
                      <span>第 {reviewedInSession + 1} 张</span>
                    </div>
                  </FlipCardFront>

                  <FlipCardBack
                    seed={`flip-back-${activeReviewCard.id}`}
                    className="items-start justify-between p-6 text-left font-sans text-base"
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="font-hand text-base font-bold text-ink-you">
                        标准解析与个人反思
                      </span>
                      <Badge variant="outline">{activeReviewCard.knowledgePoint}</Badge>
                    </div>

                    <div className="my-auto space-y-3 py-2 text-sm">
                      <div>
                        <p className="text-xs font-bold text-green">参考正解</p>
                        <p className="mt-0.5 leading-relaxed text-ink">
                          {activeReviewCard.correctAnswer || "请结合课堂笔记与公式推导核对步骤。"}
                        </p>
                      </div>
                      {activeReviewCard.studentAnswer ? (
                        <div>
                          <p className="text-xs font-bold text-red">当时的作答</p>
                          <p className="mt-0.5 text-ink-soft">{activeReviewCard.studentAnswer}</p>
                        </div>
                      ) : null}
                      {activeReviewCard.notes ? (
                        <div>
                          <p className="text-xs font-bold text-ink-muted">我的避坑便签</p>
                          <p className="mt-0.5 text-ink-soft">{activeReviewCard.notes}</p>
                        </div>
                      ) : null}
                    </div>

                    <div className="text-xs text-ink-muted">
                      根据刚才的回忆流畅度，点击下方 4 档印章按钮记录掌握情况
                    </div>
                  </FlipCardBack>
                </FlipCard>

                {/* 4 档记忆自评印章按钮 */}
                <div className="w-full space-y-2">
                  <p className="text-center text-xs text-ink-muted">
                    记忆自评印章（选定后自动计算下一次巩固间隔）
                  </p>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {RATING_META.map((meta) => {
                      const preview = activeReviewCard.schedulePreview?.[meta.rating];
                      return (
                        <Button
                          key={meta.rating}
                          type="button"
                          variant="outline"
                          disabled={reviewing}
                          onClick={() => void handleRateCard(meta.rating)}
                          className="flex h-auto flex-col items-center gap-1.5 py-3"
                        >
                          <Stamp
                            text={meta.stamp}
                            shape="rect"
                            ink={meta.ink}
                            w={66}
                            h={26}
                            tilt={-2}
                            seed={`rate-stamp-${meta.rating}`}
                          />
                          <span className="font-hand text-sm font-bold text-ink">
                            {meta.label}
                          </span>
                          <span className="text-xs text-ink-muted">
                            {preview?.intervalLabelZh || meta.fallbackInterval}
                          </span>
                        </Button>
                      );
                    })}
                  </div>
                </div>
              </div>
            ) : (
              <StickyNote color="green" seed="review-all-done" tilt={false} className="mx-auto max-w-xl">
                <StickyNoteTitle className="font-hand text-xl font-bold">
                  今天的到期错题全部复习完啦！
                </StickyNoteTitle>
                <StickyNoteContent className="space-y-2 text-sm leading-relaxed">
                  <p>
                    你今天已经完成了 {reviewedToday} 次有效回忆巩固，大脑正在把这些知识点写进长期记忆。
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setMode("catalog")}
                  >
                    回到错题活页目录
                  </Button>
                </StickyNoteContent>
              </StickyNote>
            )}
          </TabsContent>
        </Tabs>
      </Paper>

      <InlineContextualAgentBar
        role="student"
        sectionLabel="活页错题本"
        activeTab="mistakes"
        userId={userId}
        studentId={studentId ?? userId}
        studentName={studentName}
        entities={
          dueQueue[0]
            ? [
                {
                  type: "mistake",
                  id: dueQueue[0].id,
                  label: dueQueue[0].knowledgePoint || dueQueue[0].questionText.slice(0, 24),
                  sublabel: dueQueue[0].subject,
                },
              ]
            : mistakes[0]
              ? [
                  {
                    type: "mistake",
                    id: mistakes[0].id,
                    label: mistakes[0].knowledgePoint || mistakes[0].questionText.slice(0, 24),
                    sublabel: mistakes[0].subject,
                  },
                ]
              : []
        }
        contextSummary={`已收录 ${mistakes.length} 道错题，今日到期复习 ${dueQueue.length} 道`}
        defaultExpanded={false}
        onCardAction={(card, action) => handleStudentAgentCardAction(card, action, onNavigateTab)}
        onActionUpdated={(action) => {
          if (shouldRefreshOnStudentActionUpdate(action)) {
            void loadData();
            onRefreshHub?.();
          }
        }}
      />

      {/* 新增 / 编辑错题 Dialog */}
      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="font-hand text-xl">
              {editingItem ? "编辑错题活页卡" : "新增错题活页卡"}
            </DialogTitle>
            <DialogDescription>
              写清题干、错因与反思便签，系统会自动为你安排后续的间隔复习节奏。
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={(e) => void handleSaveMistake(e)} className="space-y-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="mistake-subject">学科</Label>
                <Input
                  id="mistake-subject"
                  value={formSubject}
                  onChange={(e) => setFormSubject(e.target.value)}
                  placeholder="数学 / 物理 / 英语"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="mistake-difficulty">难度</Label>
                <Select
                  value={formDifficulty}
                  onValueChange={(v) => setFormDifficulty(v as MistakeDifficulty)}
                >
                  <SelectTrigger id="mistake-difficulty">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="easy">基础</SelectItem>
                    <SelectItem value="medium">中等</SelectItem>
                    <SelectItem value="hard">进阶</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="mistake-kp">知识点</Label>
              <Input
                id="mistake-kp"
                value={formKnowledgePoint}
                onChange={(e) => setFormKnowledgePoint(e.target.value)}
                placeholder="例如：二次函数顶点式与配方法"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="mistake-q">原题题干</Label>
              <Textarea
                id="mistake-q"
                rows={3}
                value={formQuestionText}
                onChange={(e) => setFormQuestionText(e.target.value)}
                placeholder="输入原题内容..."
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="mistake-my-ans">当时作答</Label>
                <Textarea
                  id="mistake-my-ans"
                  rows={2}
                  value={formStudentAnswer}
                  onChange={(e) => setFormStudentAnswer(e.target.value)}
                  placeholder="记录当时写错的思路"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="mistake-correct-ans">参考正解</Label>
                <Textarea
                  id="mistake-correct-ans"
                  rows={2}
                  value={formCorrectAnswer}
                  onChange={(e) => setFormCorrectAnswer(e.target.value)}
                  placeholder="写下正确推导与结论"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="mistake-reason">错因分析</Label>
              <Input
                id="mistake-reason"
                value={formErrorReason}
                onChange={(e) => setFormErrorReason(e.target.value)}
                placeholder="例如：配方时漏乘二次项系数"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="mistake-notes">考前避坑反思笔记</Label>
              <Textarea
                id="mistake-notes"
                rows={2}
                value={formNotes}
                onChange={(e) => setFormNotes(e.target.value)}
                placeholder="提醒下次做同类题要注意什么..."
              />
            </div>

            <Separator />

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setFormOpen(false)}>
                取消
              </Button>
              <Button type="submit" disabled={savingForm}>
                {savingForm ? "保存中..." : "保存错题卡"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 删除确认 AlertDialog */}
      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确定删除这张错题活页卡吗？</AlertDialogTitle>
            <AlertDialogDescription>
              删除「{deleteTarget?.knowledgePoint}」后，该卡片的复习记录将同步清除且无法恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>保留卡片</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleConfirmDelete()}>
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
