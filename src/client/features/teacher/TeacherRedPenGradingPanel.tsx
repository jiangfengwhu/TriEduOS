import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  BookmarkPlus,
  Check,
  CheckCircle2,
  Layers,
  Loader2,
  MessageSquareQuote,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Search,
  Send,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type {
  AssignmentItem,
  AssignmentQuestion,
  AssignmentRubricItem,
  SubmissionItem,
  TeacherCommentTemplate,
} from "@shared/types";
import {
  buildStorageDownloadUrl,
  createCommentTemplateApi,
  deleteCommentTemplateApi,
  getActiveProviderRequestConfig,
  gradeSubmission,
  isOfflineQueuedError,
  loadClientAISettings,
  requestAIGradeSuggestion,
  updateCommentTemplateApi,
  uploadStorageFile,
} from "@/api";
import { InlineStructuredDraftShell } from "@/features/agent/InlineStructuredDraftShell";
import { InlineTextAssistTrigger } from "@/features/agent/InlineTextAssistTrigger";
import { ClassCommentThread } from "@/features/shared/ClassCommentThread";
import { VoiceAudioBubble } from "@/features/shared/VoiceAudioBubble";
import {
  VoiceRecorderBar,
  type RecordedVoicePayload,
} from "@/features/shared/VoiceRecorderBar";
import {
  buildPreGradeDraft,
  type PreGradeDraft,
} from "@/features/agent/structuredDraftParsers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Slider } from "@/components/ui/slider";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import {
  StickyNote,
  StickyNoteContent,
  StickyNoteFooter,
  StickyNoteTitle,
} from "@/components/ui/sticky-note";
import { Textarea } from "@/components/ui/textarea";
import {
  DEFAULT_FALLBACK_COMMENTS,
  filterCommentTemplates,
  formatCommentCategoryLabel,
  sortCommentTemplates,
} from "./rubricTemplateHelpers";
import {
  buildInitialQuestionScoresMap,
  buildQuestionScoresPayload,
  computeQuestionScoresTotal,
  hasAnyQuestionScoreEntry,
  type GradingDraftSnapshot,
} from "./teacherAssignmentHelpers";
import { useI18nNamespace } from "@/i18n/context";

const RETURN_REVISION_QUICK_CHIPS = [
  "解题步骤不完整",
  "计算错误需订正",
  "拍照模糊请重拍",
  "漏题未作答",
] as const;

export interface RedPenGradingPanelProps {
  gradingAssignment: AssignmentItem;
  activeSubmission: SubmissionItem | null;
  activeClassId?: string;
  currentUserId?: string;
  commentTemplates: TeacherCommentTemplate[];
  onCommentTemplatesChange: (
    updater:
      | TeacherCommentTemplate[]
      | ((prev: TeacherCommentTemplate[]) => TeacherCommentTemplate[]),
  ) => void;
  guardWrite: (actionLabel: string) => boolean;
  gradingDraftCacheRef: RefObject<Map<string, GradingDraftSnapshot>>;
  saveGradeActionRef: RefObject<(() => Promise<void>) | null>;
  onReturnForRevision: (reason: string) => Promise<boolean>;
  onOpenReleaseDialog: () => void;
  onSubmissionGraded: (
    submissionId: string,
    patch: Partial<SubmissionItem>,
  ) => void;
  onAllowCommentsChanged: (assignmentId: string, next: boolean) => void;
  onOpenCommentLibrary?: () => void;
  commentDraftSlot?: ReactNode;
}

export function buildInitialGradingDraft(
  submission: SubmissionItem | null,
  _maxScore: number,
): GradingDraftSnapshot {
  const rubricMap: Record<string, number> = {};
  for (const rs of submission?.rubricScores ?? []) {
    rubricMap[rs.criterion] = rs.score;
  }
  const existingScore =
    typeof submission?.score === "number"
      ? submission.score
      : typeof submission?.autoObjectiveScore === "number"
        ? submission.autoObjectiveScore
        : null;
  return {
    scoreInput: existingScore ?? 0,
    scoreTouched: existingScore !== null,
    feedbackInput: submission?.feedback ?? "",
    recordedVoice: null,
    clearSavedVoice: false,
    rubricScores: rubricMap,
  };
}

interface RedPenRubricSectionProps {
  rubric: AssignmentRubricItem[];
  rubricScores: Record<string, number>;
  onRubricScoreChange: (criterion: string, nextVal: number) => void;
}

const RedPenRubricSection = memo(function RedPenRubricSection({
  rubric,
  rubricScores,
  onRubricScoreChange,
}: RedPenRubricSectionProps) {
  const { tn } = useI18nNamespace("teacher");
  return (
    <div className="space-y-2 rounded-sm border border-line-soft/70 bg-paper/50 p-3">
      <p className="font-hand text-xs font-bold text-ink">
        {tn("redpen.rubricTitle", "评分量规（Rubric）")}
      </p>
      {rubric.map((r) => {
        const hasVal = rubricScores[r.criterion] !== undefined;
        const val = hasVal ? rubricScores[r.criterion] : "";
        return (
          <div key={r.criterion} className="flex items-center justify-between gap-2 text-xs">
            <span className="truncate text-ink">{r.criterion}</span>
            <div className="flex items-center gap-1">
              <Input
                type="number"
                min={0}
                max={r.maxPoints}
                value={val}
                placeholder="—"
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  const nextVal =
                    raw === ""
                      ? 0
                      : Math.max(0, Math.min(r.maxPoints, Number(raw) || 0));
                  onRubricScoreChange(r.criterion, nextVal);
                }}
                className="h-7 w-16 text-right font-mono text-xs tabular-nums"
              />
              <span className="text-ink-muted">/ {r.maxPoints}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
});

interface RedPenPreGradeSectionProps {
  activeSubmissionId: string | null;
  onGenerate: () => Promise<PreGradeDraft>;
  onConfirm: (draft: PreGradeDraft) => void;
}

const RedPenPreGradeSection = memo(function RedPenPreGradeSection({
  activeSubmissionId,
  onGenerate,
  onConfirm,
}: RedPenPreGradeSectionProps) {
  const { tn } = useI18nNamespace("teacher");
  const renderPreGradeDraft = useCallback(
    (
      draft: PreGradeDraft,
      updateDraft: (updater: (prev: PreGradeDraft) => PreGradeDraft) => void,
    ) => (
      <div className="space-y-2.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Label htmlFor="pregrade-draft-score" className="text-xs font-bold text-ink">
              {tn("redpen.suggestedScore", "建议得分（满分 {max}）", { max: draft.maxScore })}
            </Label>
            {(draft.analyzedImageCount ?? 0) > 0 ? (
              <Badge variant="outline" className="text-xs">
                {tn("redpen.visionPages", "视觉识图 {count} 页", {
                  count: draft.analyzedImageCount ?? 0,
                })}
              </Badge>
            ) : null}
          </div>
          <Input
            id="pregrade-draft-score"
            type="number"
            min={0}
            max={draft.maxScore}
            value={draft.suggestedScore}
            data-testid="grading-pregrade-score-input"
            onChange={(e) =>
              updateDraft((prev) => ({
                ...prev,
                suggestedScore: Math.max(
                  0,
                  Math.min(prev.maxScore, Number(e.target.value) || 0),
                ),
              }))
            }
            className="h-8 w-24 text-right font-mono tabular-nums"
          />
        </div>

        {draft.strengths.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-ink-muted">{tn("redpen.strengthsLabel", "答卷亮点：")}</span>
            {draft.strengths.slice(0, 3).map((s, idx) => (
              <Badge key={idx} variant="secondary" className="text-xs">
                {s}
              </Badge>
            ))}
          </div>
        ) : null}

        {draft.rubricScores.length > 0 ? (
          <div className="space-y-1.5 rounded-sm border border-line-soft bg-paper/70 p-2">
            <p className="font-hand text-xs font-bold text-ink">量规分项建议</p>
            {draft.rubricScores.map((item, idx) => (
              <div key={`${item.criterion}-${idx}`} className="flex items-center justify-between gap-2">
                <span className="truncate text-ink-soft">{item.criterion}</span>
                <div className="flex items-center gap-1">
                  <Input
                    type="number"
                    min={0}
                    max={item.maxPoints}
                    value={item.score}
                    onChange={(e) => {
                      const nextVal = Math.max(
                        0,
                        Math.min(item.maxPoints, Number(e.target.value) || 0),
                      );
                      updateDraft((prev) => {
                        const nextRubric = prev.rubricScores.map((r, i) =>
                          i === idx ? { ...r, score: nextVal } : r,
                        );
                        const sum = nextRubric.reduce((acc, r) => acc + r.score, 0);
                        return {
                          ...prev,
                          rubricScores: nextRubric,
                          suggestedScore: Math.min(prev.maxScore, sum),
                        };
                      });
                    }}
                    className="h-7 w-16 text-right font-mono text-xs tabular-nums"
                  />
                  <span className="text-ink-muted">/ {item.maxPoints}</span>
                </div>
              </div>
            ))}
          </div>
        ) : null}

        <div className="space-y-1">
          <Label htmlFor="pregrade-draft-feedback" className="text-xs font-bold text-ink">
            建议评语草稿
          </Label>
          <Textarea
            id="pregrade-draft-feedback"
            rows={3}
            value={draft.feedback}
            data-testid="grading-pregrade-feedback-input"
            onChange={(e) => updateDraft((prev) => ({ ...prev, feedback: e.target.value }))}
            className="text-xs"
          />
        </div>
      </div>
    ),
    [tn],
  );

  return (
    <div className="space-y-2">
      <InlineStructuredDraftShell<PreGradeDraft>
        key={`pregrade-${activeSubmissionId ?? "none"}`}
        title="AI 智能预批草稿"
        description="可直接在下方微调建议得分、分项分值与评语，点击「确认落位」写入红笔批改框"
        triggerLabel="AI 智能预批"
        confirmLabel="确认落位到评分框"
        loadingLabel="正在结合答卷与量规生成预批草稿..."
        disabled={!activeSubmissionId}
        seed={`pregrade-draft-${activeSubmissionId ?? "none"}`}
        testIdPrefix="grading-pregrade-draft"
        onGenerate={onGenerate}
        onConfirm={onConfirm}
        renderDraft={renderPreGradeDraft}
      />
    </div>
  );
});

interface RedPenCommentBankPopoverProps {
  commentTemplates: TeacherCommentTemplate[];
  onCommentTemplatesChange: RedPenGradingPanelProps["onCommentTemplatesChange"];
  guardWrite: (actionLabel: string) => boolean;
  hasFeedback: boolean;
  getCurrentFeedback: () => string;
  onInsertComment: (text: string) => void;
  onOpenCommentLibrary?: () => void;
}

const RedPenCommentBankPopover = memo(function RedPenCommentBankPopover({
  commentTemplates,
  onCommentTemplatesChange,
  guardWrite,
  hasFeedback,
  getCurrentFeedback,
  onInsertComment,
  onOpenCommentLibrary,
}: RedPenCommentBankPopoverProps) {
  const [commentSearch, setCommentSearch] = useState("");
  const [commentCategoryFilter, setCommentCategoryFilter] = useState("all");
  const [creatingCommentOpen, setCreatingCommentOpen] = useState(false);
  const [newCommentCategory, setNewCommentCategory] = useState("鼓励肯定");
  const [newCommentContent, setNewCommentContent] = useState("");
  const [newCommentPinned, setNewCommentPinned] = useState(false);
  const [savingNewComment, setSavingNewComment] = useState(false);
  const [collectingCurrentComment, setCollectingCurrentComment] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingCommentCategory, setEditingCommentCategory] = useState("");
  const [editingCommentContent, setEditingCommentContent] = useState("");
  const [mutatingCommentId, setMutatingCommentId] = useState<string | null>(null);

  const commentCategoryOptions = useMemo(() => {
    const set = new Set<string>();
    for (const tpl of commentTemplates) {
      if (tpl.category?.trim()) set.add(tpl.category.trim());
    }
    return Array.from(set);
  }, [commentTemplates]);

  const sortedFilteredComments = useMemo(
    () =>
      filterCommentTemplates(
        sortCommentTemplates(commentTemplates),
        commentSearch,
        commentCategoryFilter,
      ),
    [commentCategoryFilter, commentSearch, commentTemplates],
  );

  const handleCollectCurrentFeedback = async () => {
    if (!guardWrite("收藏当前红笔评语")) return;
    const content = getCurrentFeedback().trim();
    if (!content) {
      toast.warning("请先在下方输入红笔评语后再收藏");
      return;
    }
    setCollectingCurrentComment(true);
    try {
      const res = await createCommentTemplateApi({
        category: commentCategoryFilter !== "all" ? commentCategoryFilter : "鼓励肯定",
        content,
        isPinned: false,
      });
      onCommentTemplatesChange((prev) =>
        sortCommentTemplates([res.template, ...prev.filter((item) => item.id !== res.template.id)]),
      );
      toast.success("已收藏当前红笔评语至云端评语库");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "收藏评语失败，请重试");
    } finally {
      setCollectingCurrentComment(false);
    }
  };

  const handleCreateInlineComment = async () => {
    if (!guardWrite("新建红笔评语")) return;
    const content = newCommentContent.trim();
    if (!content) {
      toast.warning("请输入评语正文");
      return;
    }
    setSavingNewComment(true);
    try {
      const res = await createCommentTemplateApi({
        category: newCommentCategory.trim() || "鼓励肯定",
        content,
        isPinned: newCommentPinned,
      });
      onCommentTemplatesChange((prev) =>
        sortCommentTemplates([res.template, ...prev.filter((item) => item.id !== res.template.id)]),
      );
      setNewCommentContent("");
      setNewCommentPinned(false);
      setCreatingCommentOpen(false);
      toast.success("已新增评语模板");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "新增评语失败，请重试");
    } finally {
      setSavingNewComment(false);
    }
  };

  const handleTogglePinComment = async (tpl: TeacherCommentTemplate) => {
    if (!guardWrite("置顶评语模板")) return;
    setMutatingCommentId(tpl.id);
    try {
      const res = await updateCommentTemplateApi(tpl.id, {
        category: tpl.category,
        content: tpl.content,
        isPinned: !tpl.isPinned,
      });
      onCommentTemplatesChange((prev) =>
        sortCommentTemplates(prev.map((item) => (item.id === res.template.id ? res.template : item))),
      );
      toast.success(res.template.isPinned ? "已置顶该评语" : "已取消置顶");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新置顶状态失败");
    } finally {
      setMutatingCommentId(null);
    }
  };

  const handleStartEditComment = (tpl: TeacherCommentTemplate) => {
    setEditingCommentId(tpl.id);
    setEditingCommentCategory(tpl.category || "鼓励肯定");
    setEditingCommentContent(tpl.content);
  };

  const handleSaveEditComment = async (tpl: TeacherCommentTemplate) => {
    if (!guardWrite("编辑评语模板")) return;
    const content = editingCommentContent.trim();
    if (!content) {
      toast.warning("评语正文不能为空");
      return;
    }
    setMutatingCommentId(tpl.id);
    try {
      const res = await updateCommentTemplateApi(tpl.id, {
        category: editingCommentCategory.trim() || tpl.category || "general",
        content,
        isPinned: tpl.isPinned,
      });
      onCommentTemplatesChange((prev) =>
        sortCommentTemplates(prev.map((item) => (item.id === res.template.id ? res.template : item))),
      );
      setEditingCommentId(null);
      toast.success("已更新评语模板");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新评语模板失败，请重试");
    } finally {
      setMutatingCommentId(null);
    }
  };

  const handleDeleteComment = async (tpl: TeacherCommentTemplate) => {
    if (!guardWrite("删除评语模板")) return;
    setMutatingCommentId(tpl.id);
    try {
      await deleteCommentTemplateApi(tpl.id);
      onCommentTemplatesChange((prev) => prev.filter((item) => item.id !== tpl.id));
      if (editingCommentId === tpl.id) {
        setEditingCommentId(null);
      }
      toast.success("已删除该评语模板");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除评语模板失败");
    } finally {
      setMutatingCommentId(null);
    }
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          data-testid="grading-comment-bank-trigger"
        >
          <MessageSquareQuote className="size-3.5" />
          <span>评语库</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        data-testid="grading-comment-bank-popover"
        className="w-96 max-w-[calc(100vw-2rem)] space-y-2.5 p-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-hand text-sm font-bold text-ink">常用红笔评语库</p>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={collectingCurrentComment || !hasFeedback}
              data-testid="comment-bank-collect-current-btn"
              onClick={() => void handleCollectCurrentFeedback()}
            >
              {collectingCurrentComment ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <BookmarkPlus className="size-3" />
              )}
              <span>收藏当前评语</span>
            </Button>
            <Button
              type="button"
              size="xs"
              variant={creatingCommentOpen ? "secondary" : "ghost"}
              data-testid="comment-bank-toggle-create-btn"
              onClick={() => setCreatingCommentOpen((prev) => !prev)}
            >
              <Plus className="size-3.5" />
              <span>新建</span>
            </Button>
            {onOpenCommentLibrary ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                data-testid="comment-bank-open-library-btn"
                onClick={onOpenCommentLibrary}
              >
                <Layers className="size-3" />
                <span>管理库</span>
              </Button>
            ) : null}
          </div>
        </div>

        {creatingCommentOpen ? (
          <div
            data-testid="comment-bank-inline-create-form"
            className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/40 p-2.5"
          >
            <div className="flex items-center gap-2">
              <Input
                value={newCommentCategory}
                onChange={(e) => setNewCommentCategory(e.target.value)}
                placeholder="分类（如：鼓励肯定）"
                aria-label="新建评语分类"
                data-testid="comment-bank-create-category"
                className="h-8 flex-1 text-xs"
              />
              <Button
                type="button"
                size="xs"
                variant={newCommentPinned ? "default" : "outline"}
                onClick={() => setNewCommentPinned((prev) => !prev)}
              >
                <Pin className="size-3" />
                <span>{newCommentPinned ? "已置顶" : "置顶"}</span>
              </Button>
            </div>
            <Textarea
              rows={2}
              value={newCommentContent}
              onChange={(e) => setNewCommentContent(e.target.value)}
              placeholder="输入可复用的红笔评语正文..."
              aria-label="新建评语正文"
              data-testid="comment-bank-create-content"
              className="text-xs"
            />
            <div className="flex items-center justify-end gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={savingNewComment}
                onClick={() => setCreatingCommentOpen(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                size="xs"
                disabled={savingNewComment}
                data-testid="comment-bank-create-submit"
                onClick={() => void handleCreateInlineComment()}
              >
                {savingNewComment ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <Check className="size-3" />
                )}
                <span>{savingNewComment ? "保存中..." : "保存至云端"}</span>
              </Button>
            </div>
          </div>
        ) : null}

        {commentTemplates.length > 0 ? (
          <div className="space-y-1.5">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-muted" />
              <Input
                value={commentSearch}
                onChange={(e) => setCommentSearch(e.target.value)}
                placeholder="搜索评语关键词或分类..."
                data-testid="comment-bank-search-input"
                className="h-8 pl-8 text-xs"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <Button
                type="button"
                size="xs"
                variant={commentCategoryFilter === "all" ? "default" : "ghost"}
                data-testid="comment-bank-cat-all"
                onClick={() => setCommentCategoryFilter("all")}
              >
                全部 ({commentTemplates.length})
              </Button>
              {commentCategoryOptions.map((cat) => (
                <Button
                  key={cat}
                  type="button"
                  size="xs"
                  variant={commentCategoryFilter === cat ? "default" : "ghost"}
                  onClick={() => setCommentCategoryFilter(cat)}
                >
                  {formatCommentCategoryLabel(cat)}
                </Button>
              ))}
            </div>
          </div>
        ) : null}

        <ScrollArea className="max-h-64 pr-1">
          {commentTemplates.length === 0 ? (
            <div className="space-y-1.5" data-testid="comment-bank-fallback-list">
              <p className="text-xs text-ink-muted">
                暂无云端评语，以下为快捷示例（点击插入，新建或收藏后将自动同步至云端）：
              </p>
              {DEFAULT_FALLBACK_COMMENTS.map((text, i) => (
                <Button
                  key={i}
                  type="button"
                  variant="ghost"
                  onClick={() => onInsertComment(text)}
                  className="h-auto w-full justify-start rounded-sm px-2 py-1.5 text-left font-sans text-xs font-normal whitespace-normal text-ink hover:bg-paper-shade"
                >
                  {text}
                </Button>
              ))}
            </div>
          ) : sortedFilteredComments.length === 0 ? (
            <p className="py-6 text-center text-xs text-ink-muted">
              当前筛选条件下暂无匹配评语
            </p>
          ) : (
            <div className="space-y-1.5" data-testid="comment-bank-cloud-list">
              {sortedFilteredComments.map((tpl) => {
                const isEditing = editingCommentId === tpl.id;
                const isBusy = mutatingCommentId === tpl.id;
                if (isEditing) {
                  return (
                    <div
                      key={tpl.id}
                      data-testid={`comment-bank-edit-row-${tpl.id}`}
                      className="space-y-1.5 rounded-sm border border-line bg-paper-shade/40 p-2"
                    >
                      <Input
                        value={editingCommentCategory}
                        onChange={(e) => setEditingCommentCategory(e.target.value)}
                        placeholder="分类标签"
                        className="h-7 text-xs"
                      />
                      <Textarea
                        rows={2}
                        value={editingCommentContent}
                        onChange={(e) => setEditingCommentContent(e.target.value)}
                        className="text-xs"
                      />
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={isBusy}
                          onClick={() => setEditingCommentId(null)}
                        >
                          <X className="size-3" />
                          <span>取消</span>
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          disabled={isBusy}
                          data-testid={`comment-bank-save-edit-${tpl.id}`}
                          onClick={() => void handleSaveEditComment(tpl)}
                        >
                          {isBusy ? (
                            <Loader2 className="size-3 animate-spin" />
                          ) : (
                            <Check className="size-3" />
                          )}
                          <span>保存</span>
                        </Button>
                      </div>
                    </div>
                  );
                }
                return (
                  <div
                    key={tpl.id}
                    data-testid={`comment-bank-item-${tpl.id}`}
                    className="group flex items-start gap-1 rounded-sm border border-line-soft/60 bg-paper/60 p-1.5 hover:bg-paper-shade/50"
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => onInsertComment(tpl.content)}
                      className="h-auto min-w-0 flex-1 flex-col items-start justify-start gap-1 rounded-sm px-1.5 py-1 text-left font-sans text-xs font-normal whitespace-normal text-ink hover:bg-transparent"
                    >
                      <span className="leading-relaxed">{tpl.content}</span>
                      <span className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                        {tpl.isPinned ? (
                          <Badge variant="secondary" className="px-1.5 py-0 text-xs">
                            置顶
                          </Badge>
                        ) : null}
                        <span>{formatCommentCategoryLabel(tpl.category)}</span>
                      </span>
                    </Button>
                    <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={isBusy}
                        aria-label={tpl.isPinned ? "取消置顶" : "置顶评语"}
                        data-testid={`comment-bank-pin-${tpl.id}`}
                        className="h-7 w-7 p-0 text-ink-muted hover:text-ink"
                        onClick={() => void handleTogglePinComment(tpl)}
                      >
                        {tpl.isPinned ? (
                          <PinOff className="size-3.5 text-ink-you" />
                        ) : (
                          <Pin className="size-3.5" />
                        )}
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={isBusy}
                        aria-label="编辑评语"
                        data-testid={`comment-bank-edit-${tpl.id}`}
                        className="h-7 w-7 p-0 text-ink-muted hover:text-ink"
                        onClick={() => handleStartEditComment(tpl)}
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={isBusy}
                        aria-label="删除评语"
                        data-testid={`comment-bank-delete-${tpl.id}`}
                        className="h-7 w-7 p-0 text-ink-muted hover:text-red"
                        onClick={() => void handleDeleteComment(tpl)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
});

interface RedPenFeedbackSectionProps {
  activeSubmissionId: string | null;
  activeSubmissionStudentName: string | null;
  assignmentTitleZh: string;
  currentUserId?: string;
  maxScore: number;
  stampScore: number;
  feedbackInput: string;
  onFeedbackChange: (next: string) => void;
  commentTemplates: TeacherCommentTemplate[];
  onCommentTemplatesChange: RedPenGradingPanelProps["onCommentTemplatesChange"];
  guardWrite: (actionLabel: string) => boolean;
  getCurrentFeedback: () => string;
  onInsertComment: (text: string) => void;
  onOpenCommentLibrary?: () => void;
  commentDraftSlot?: ReactNode;
}

const RedPenFeedbackSection = memo(function RedPenFeedbackSection({
  activeSubmissionId,
  activeSubmissionStudentName,
  assignmentTitleZh,
  currentUserId,
  maxScore,
  stampScore,
  feedbackInput,
  onFeedbackChange,
  commentTemplates,
  onCommentTemplatesChange,
  guardWrite,
  getCurrentFeedback,
  onInsertComment,
  onOpenCommentLibrary,
  commentDraftSlot,
}: RedPenFeedbackSectionProps) {
  const feedbackTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <Label htmlFor="redpen-feedback" className="text-xs font-bold text-ink">
          红笔评语
        </Label>
        <div className="flex flex-wrap items-center gap-1">
          <RedPenCommentBankPopover
            commentTemplates={commentTemplates}
            onCommentTemplatesChange={onCommentTemplatesChange}
            guardWrite={guardWrite}
            hasFeedback={Boolean(feedbackInput.trim())}
            getCurrentFeedback={getCurrentFeedback}
            onInsertComment={onInsertComment}
            onOpenCommentLibrary={onOpenCommentLibrary}
          />
        </div>
      </div>
      {commentDraftSlot}
      <InlineTextAssistTrigger
        key={`grading-feedback-assist-${activeSubmissionId ?? "none"}`}
        role="teacher"
        scenario="grading_feedback"
        value={feedbackInput}
        onChange={onFeedbackChange}
        targetRef={feedbackTextareaRef}
        userId={currentUserId}
        disabled={!activeSubmissionId}
        contextHint={
          activeSubmissionId
            ? `作业:《${assignmentTitleZh}》 · 学生:${activeSubmissionStudentName ?? ""} · 得分:${stampScore}/${maxScore}`
            : undefined
        }
        testIdPrefix="grading-feedback-assist"
      />
      <Textarea
        ref={feedbackTextareaRef}
        id="redpen-feedback"
        rows={4}
        value={feedbackInput}
        onChange={(e) => onFeedbackChange(e.target.value)}
        placeholder="写下鼓励与订正要点（⌘/Ctrl+Enter 快速保存，J/K 切换下一份答卷）..."
      />
    </>
  );
});

interface RedPenQuestionScoresSectionProps {
  questions: AssignmentQuestion[];
  questionScoresMap: Record<string, number>;
  maxScore: number;
  onQuestionScoreChange: (questionId: string, nextVal: number | undefined) => void;
  onSyncQuestionScores: () => void;
}

const RedPenQuestionScoresSection = memo(function RedPenQuestionScoresSection({
  questions,
  questionScoresMap,
  maxScore,
  onQuestionScoreChange,
  onSyncQuestionScores,
}: RedPenQuestionScoresSectionProps) {
  const hasEntries = hasAnyQuestionScoreEntry(questions, questionScoresMap);
  const summedScore = computeQuestionScoresTotal(questions, questionScoresMap);

  return (
    <div
      className="space-y-2 rounded-sm border border-line-soft bg-paper/70 p-2.5"
      data-testid="grading-question-scores-section"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-bold text-ink">
          {hasEntries ? `逐题打分（已汇总 ${summedScore} / ${maxScore} 分）` : "逐题打分（未录入）"}
        </span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={!hasEntries}
          title={
            hasEntries
              ? "将已录入的逐题分汇总写入红笔总分"
              : "尚未录入逐题分，录入至少一题后方可汇总，防止误将总分清零"
          }
          className="h-6 px-2 text-xs text-ink-you disabled:cursor-not-allowed disabled:opacity-50"
          data-testid="grading-question-scores-sync-btn"
          onClick={onSyncQuestionScores}
        >
          汇总至总分
        </Button>
      </div>
      {!hasEntries ? (
        <p className="text-xs text-ink-muted" data-testid="grading-question-scores-empty-hint">
          尚未录入逐题分；录入任一题分数后即可启用「汇总至总分」，避免误清零已有总分。
        </p>
      ) : null}
      <div className="space-y-1.5">
        {questions.map((q, qIdx) => {
          const qMax = Number(q.points) > 0 ? Number(q.points) : 10;
          const hasVal =
            typeof questionScoresMap[q.id] === "number" &&
            Number.isFinite(questionScoresMap[q.id]);
          const qVal = hasVal ? questionScoresMap[q.id] : "";
          return (
            <div key={q.id} className="flex items-center justify-between gap-2 text-xs">
              <span className="min-w-0 flex-1 truncate text-ink-soft" title={q.prompt}>
                第 {qIdx + 1} 题 · {q.prompt}
              </span>
              <div className="flex shrink-0 items-center gap-1">
                <Input
                  type="number"
                  min={0}
                  max={qMax}
                  step={0.5}
                  data-testid={`grading-q-score-${q.id}`}
                  value={qVal}
                  placeholder="—"
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    if (raw === "") {
                      onQuestionScoreChange(q.id, undefined);
                      return;
                    }
                    const nextVal = Math.max(0, Math.min(qMax, Number(raw) || 0));
                    onQuestionScoreChange(q.id, nextVal);
                  }}
                  className="h-7 w-16 text-right font-mono text-xs tabular-nums"
                />
                <span className="w-10 text-right text-ink-muted tabular-nums">/ {qMax}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
});

interface RedPenWrongQuestionsSectionProps {
  questions: AssignmentQuestion[];
  wrongQuestionIds: string[];
  aiSuggestedWrongQuestionIds: string[];
  onAdoptAiSuggested: () => void;
  onToggleWrongQuestion: (questionId: string) => void;
}

const RedPenWrongQuestionsSection = memo(function RedPenWrongQuestionsSection({
  questions,
  wrongQuestionIds,
  aiSuggestedWrongQuestionIds,
  onAdoptAiSuggested,
  onToggleWrongQuestion,
}: RedPenWrongQuestionsSectionProps) {
  return (
    <div
      className="space-y-2 rounded-sm border border-line-soft bg-paper/70 p-2.5"
      data-testid="grading-wrong-questions-section"
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="text-xs font-bold text-ink">
          标记错题入库（已选 {wrongQuestionIds.length} 题）
        </span>
        {aiSuggestedWrongQuestionIds.length > 0 ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-xs text-ink-you"
            data-testid="grading-adopt-ai-wrong-questions-btn"
            onClick={onAdoptAiSuggested}
          >
            <Sparkles className="size-3" />
            <span>采纳 AI 建议错题 ({aiSuggestedWrongQuestionIds.length})</span>
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {questions.map((q, qIdx) => {
          const selected = wrongQuestionIds.includes(q.id);
          const aiSuggested = aiSuggestedWrongQuestionIds.includes(q.id);
          return (
            <Button
              key={q.id}
              type="button"
              size="sm"
              variant={selected ? "destructive" : "outline"}
              className="h-7 gap-1 px-2 text-xs"
              data-testid={`grading-wrong-question-chip-${q.id}`}
              onClick={() => onToggleWrongQuestion(q.id)}
            >
              <span>第 {qIdx + 1} 题</span>
              {aiSuggested && !selected ? (
                <span className="text-xs opacity-75">AI建议</span>
              ) : null}
            </Button>
          );
        })}
      </div>
    </div>
  );
});

interface RedPenVoiceFeedbackSectionProps {
  hasActiveSubmission: boolean;
  savedVoiceFeedbackKey: string | null;
  savedVoiceFeedbackDurationSec: number | null;
  recordedVoice: RecordedVoicePayload | null;
  clearSavedVoice: boolean;
  savingGrade: boolean;
  onClearSavedVoice: () => void;
  onRecordedVoiceChange: (next: RecordedVoicePayload | null) => void;
}

const RedPenVoiceFeedbackSection = memo(function RedPenVoiceFeedbackSection({
  hasActiveSubmission,
  savedVoiceFeedbackKey,
  savedVoiceFeedbackDurationSec,
  recordedVoice,
  clearSavedVoice,
  savingGrade,
  onClearSavedVoice,
  onRecordedVoiceChange,
}: RedPenVoiceFeedbackSectionProps) {
  return (
    <div
      className="space-y-1.5 rounded-sm border border-line-soft bg-paper/70 p-2.5"
      data-testid="grading-voice-feedback-section"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-bold text-ink">口述语音评语（可选）</span>
        {savedVoiceFeedbackKey && !clearSavedVoice && !recordedVoice ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 gap-1 px-1.5 text-xs text-ink-muted hover:text-red"
            data-testid="grading-voice-clear-saved-btn"
            onClick={onClearSavedVoice}
          >
            <Trash2 className="size-3" />
            <span>移除已保存语音</span>
          </Button>
        ) : null}
      </div>
      {savedVoiceFeedbackKey && !clearSavedVoice && !recordedVoice ? (
        <VoiceAudioBubble
          src={buildStorageDownloadUrl(savedVoiceFeedbackKey, "inline")}
          durationSec={savedVoiceFeedbackDurationSec}
          compact
          testId="grading-saved-voice-player"
        />
      ) : null}
      <VoiceRecorderBar
        value={recordedVoice}
        onChange={onRecordedVoiceChange}
        disabled={savingGrade || !hasActiveSubmission}
        filenamePrefix="voice-feedback"
        compact
        testIdPrefix="grading-voice-recorder"
      />
    </div>
  );
});

interface RedPenCommentThreadsSectionProps {
  assignmentId: string;
  allowComments: boolean;
  submissionId: string | null;
  submissionStudentName: string | null;
  guardWrite: (actionLabel: string) => boolean;
  onAssignmentAllowCommentsChanged: (next: boolean) => void;
}

const RedPenCommentThreadsSection = memo(function RedPenCommentThreadsSection({
  assignmentId,
  allowComments,
  submissionId,
  submissionStudentName,
  guardWrite,
  onAssignmentAllowCommentsChanged,
}: RedPenCommentThreadsSectionProps) {
  return (
    <>
      {/* 学生提交私密评论流（仅任课教师与提交学生可见） */}
      {submissionId ? (
        <ClassCommentThread
          key={`sub-cmt-${submissionId}`}
          targetType="submission"
          targetId={submissionId}
          variant="teacher"
          title={`师生私密评论 · ${submissionStudentName ?? ""}`}
          subtitle="一对一复核评分与过程反馈，回复后将自动推送站内提醒给该生。"
          defaultExpanded
          guardWrite={guardWrite}
          testIdPrefix="teacher-sub-private-comments"
        />
      ) : null}

      {/* 作业公开答疑评论流（含快捷开关与置顶/已解答管理） */}
      <ClassCommentThread
        key={`asg-cmt-${assignmentId}`}
        targetType="assignment"
        targetId={assignmentId}
        variant="teacher"
        title="作业公开答疑"
        subtitle="全班学生均可查看的题干答疑区，可随时开关评论、置顶精华解答或软删除不当留言。"
        defaultExpanded={false}
        allowToggleComments
        initialAllowComments={allowComments}
        onAllowCommentsChanged={onAssignmentAllowCommentsChanged}
        guardWrite={guardWrite}
        testIdPrefix="teacher-asg-public-comments"
      />
    </>
  );
});

const RedPenGradingPanel = memo(function RedPenGradingPanel({
  gradingAssignment,
  activeSubmission,
  activeClassId: _activeClassId,
  currentUserId,
  commentTemplates,
  onCommentTemplatesChange,
  guardWrite,
  gradingDraftCacheRef,
  saveGradeActionRef,
  onReturnForRevision,
  onOpenReleaseDialog,
  onSubmissionGraded,
  onAllowCommentsChanged,
  onOpenCommentLibrary,
  commentDraftSlot,
}: RedPenGradingPanelProps) {
  const { tn } = useI18nNamespace("teacher");
  const [returnPopoverOpen, setReturnPopoverOpen] = useState(false);
  const [returnReasonDraft, setReturnReasonDraft] = useState(() =>
    tn("redpen.defaultReturnReason", "请补充关键推导步骤后重新提交。"),
  );
  const [returningSubmission, setReturningSubmission] = useState(false);
  const maxScore = gradingAssignment.maxScore || 100;
  const subId = activeSubmission?.id ?? null;

  const getInitialSnapshot = (): GradingDraftSnapshot => {
    if (subId) {
      const cached = gradingDraftCacheRef.current.get(subId);
      if (cached) return cached;
    }
    return buildInitialGradingDraft(activeSubmission, maxScore);
  };

  const initial = getInitialSnapshot();
  const [syncedSubId, setSyncedSubId] = useState<string | null>(subId);
  const [scoreInput, setScoreInput] = useState<number>(initial.scoreInput);
  const [scoreTouched, setScoreTouched] = useState<boolean>(initial.scoreTouched ?? true);
  const [feedbackInput, setFeedbackInput] = useState<string>(initial.feedbackInput);
  const [recordedVoice, setRecordedVoice] = useState<RecordedVoicePayload | null>(
    initial.recordedVoice,
  );
  const [clearSavedVoice, setClearSavedVoice] = useState<boolean>(initial.clearSavedVoice);
  const [rubricScores, setRubricScores] = useState<Record<string, number>>(initial.rubricScores);
  const [savingGrade, setSavingGrade] = useState(false);
  const [wrongQuestionIds, setWrongQuestionIds] = useState<string[]>([]);
  const [aiSuggestedWrongQuestionIds, setAiSuggestedWrongQuestionIds] = useState<string[]>([]);
  const [questionScoresMap, setQuestionScoresMap] = useState<Record<string, number>>(() =>
    buildInitialQuestionScoresMap(gradingAssignment.questions, activeSubmission),
  );
  const [questionScoresTouched, setQuestionScoresTouched] = useState(
    Boolean(activeSubmission?.questionScores && activeSubmission.questionScores.length > 0),
  );

  const feedbackInputRef = useRef(feedbackInput);
  feedbackInputRef.current = feedbackInput;
  const rubricScoresRef = useRef(rubricScores);
  rubricScoresRef.current = rubricScores;
  const questionScoresMapRef = useRef(questionScoresMap);
  questionScoresMapRef.current = questionScoresMap;

  // Sync local grading form when switching between submissions
  const prevSubIdRef = useRef<string | null>(subId);
  useEffect(() => {
    if (prevSubIdRef.current === subId) return;
    prevSubIdRef.current = subId;
    const next =
      (subId ? gradingDraftCacheRef.current.get(subId) : undefined) ??
      buildInitialGradingDraft(activeSubmission, maxScore);
    setSyncedSubId(subId);
    setScoreInput(next.scoreInput);
    setScoreTouched(next.scoreTouched ?? true);
    setFeedbackInput(next.feedbackInput);
    setRecordedVoice(next.recordedVoice);
    setClearSavedVoice(next.clearSavedVoice);
    setRubricScores(next.rubricScores);
    setWrongQuestionIds([]);
    setAiSuggestedWrongQuestionIds([]);
    setQuestionScoresMap(
      buildInitialQuestionScoresMap(gradingAssignment.questions, activeSubmission),
    );
    setQuestionScoresTouched(
      Boolean(activeSubmission?.questionScores && activeSubmission.questionScores.length > 0),
    );
  }, [subId, activeSubmission, gradingAssignment.questions, maxScore, gradingDraftCacheRef]);

  // Keep lightweight ref cache in sync so crossing 1024px breakpoint never loses unsaved draft
  useEffect(() => {
    if (!subId) return;
    gradingDraftCacheRef.current.set(subId, {
      scoreInput,
      scoreTouched,
      feedbackInput,
      recordedVoice,
      clearSavedVoice,
      rubricScores,
    });
  }, [
    subId,
    scoreInput,
    scoreTouched,
    feedbackInput,
    recordedVoice,
    clearSavedVoice,
    rubricScores,
    gradingDraftCacheRef,
  ]);

  const handleSaveGrade = useCallback(async () => {
    if (!activeSubmission || !gradingAssignment) return;
    if (!guardWrite(tn("redpen.guardSave", "保存红笔批改成绩"))) return;
    setSavingGrade(true);
    try {
      const hasRubricEntries = Object.keys(rubricScores).length > 0;
      const rubricPayload =
        gradingAssignment.rubric && gradingAssignment.rubric.length > 0 && hasRubricEntries
          ? gradingAssignment.rubric.map((r) => ({
              criterion: r.criterion,
              score: rubricScores[r.criterion] ?? 0,
              maxPoints: r.maxPoints,
            }))
          : undefined;
      let voiceFeedbackKey: string | null | undefined = undefined;
      let voiceFeedbackMime: string | null | undefined = undefined;
      let voiceFeedbackDurationSec: number | null | undefined = undefined;
      let clearVoiceFeedback = false;

      if (recordedVoice) {
        const uploaded = await uploadStorageFile({
          file: recordedVoice.file,
          category: "homework",
          scopeId: currentUserId || "teacher",
        });
        voiceFeedbackKey = uploaded.object.key;
        voiceFeedbackMime = uploaded.object.contentType || recordedVoice.mime;
        voiceFeedbackDurationSec = recordedVoice.durationSec;
      } else if (clearSavedVoice) {
        clearVoiceFeedback = true;
      }

      const questionScoresPayload =
        questionScoresTouched &&
        gradingAssignment.questions &&
        gradingAssignment.questions.length > 0
          ? buildQuestionScoresPayload(gradingAssignment.questions, questionScoresMap)
          : undefined;

      const gradedRes = await gradeSubmission(
        activeSubmission.id,
        {
          score: scoreInput,
          feedback: feedbackInput.trim(),
          voiceFeedbackKey,
          voiceFeedbackMime,
          voiceFeedbackDurationSec,
          clearVoiceFeedback,
          rubricScores: rubricPayload,
          questionScores: questionScoresPayload,
          wrongQuestionIds: wrongQuestionIds.length > 0 ? wrongQuestionIds : undefined,
        },
        { offlineLabel: `批改「${activeSubmission.studentName}」作业（${scoreInput} 分）` },
      );
      const nextVoiceKey =
        gradedRes.submission?.voiceFeedbackKey !== undefined
          ? gradedRes.submission.voiceFeedbackKey
          : clearVoiceFeedback
            ? null
            : voiceFeedbackKey ?? activeSubmission.voiceFeedbackKey ?? null;
      const nextVoiceMime =
        gradedRes.submission?.voiceFeedbackMime !== undefined
          ? gradedRes.submission.voiceFeedbackMime
          : clearVoiceFeedback
            ? null
            : voiceFeedbackMime ?? activeSubmission.voiceFeedbackMime ?? null;
      const nextVoiceDur =
        gradedRes.submission?.voiceFeedbackDurationSec !== undefined
          ? gradedRes.submission.voiceFeedbackDurationSec
          : clearVoiceFeedback
            ? null
            : voiceFeedbackDurationSec ?? activeSubmission.voiceFeedbackDurationSec ?? null;

      if (recordedVoice?.previewUrl) {
        URL.revokeObjectURL(recordedVoice.previewUrl);
      }
      setRecordedVoice(null);
      setClearSavedVoice(false);
      gradingDraftCacheRef.current.delete(activeSubmission.id);
      onSubmissionGraded(activeSubmission.id, {
        score: scoreInput,
        feedback: feedbackInput.trim(),
        voiceFeedbackKey: nextVoiceKey,
        voiceFeedbackMime: nextVoiceMime,
        voiceFeedbackDurationSec: nextVoiceDur,
        ...(questionScoresPayload ? { questionScores: questionScoresPayload } : {}),
        status: "graded",
      });
      toast.success(`已用红笔批改「${activeSubmission.studentName}」：${scoreInput} 分`);
    } catch (err) {
      if (isOfflineQueuedError(err)) {
        toast.info(err.message);
        return;
      }
      toast.error(err instanceof Error ? err.message : "保存批改失败");
    } finally {
      setSavingGrade(false);
    }
  }, [
    activeSubmission,
    clearSavedVoice,
    currentUserId,
    feedbackInput,
    gradingAssignment,
    gradingDraftCacheRef,
    guardWrite,
    onSubmissionGraded,
    questionScoresMap,
    tn,
    questionScoresTouched,
    recordedVoice,
    rubricScores,
    scoreInput,
    wrongQuestionIds,
  ]);

  useEffect(() => {
    saveGradeActionRef.current = handleSaveGrade;
    return () => {
      if (saveGradeActionRef.current === handleSaveGrade) {
        saveGradeActionRef.current = null;
      }
    };
  }, [handleSaveGrade, saveGradeActionRef]);

  const handleGeneratePreGradeDraft = useCallback(async (): Promise<PreGradeDraft> => {
    if (!activeSubmission || !gradingAssignment) {
      throw new Error("请先选择一份学生答卷");
    }
    if (!guardWrite("请求 AI 智能预批草稿")) {
      throw new Error("当前为体验沙盒模式，请登录后使用 AI 智能预批");
    }
    const aiConfig = getActiveProviderRequestConfig(loadClientAISettings(currentUserId));
    const res = await requestAIGradeSuggestion(activeSubmission.id, aiConfig);
    if (!res.suggestion) {
      throw new Error("未获取到 AI 预批建议，请重试");
    }
    return buildPreGradeDraft(res.suggestion, gradingAssignment.maxScore || 100);
  }, [activeSubmission, currentUserId, gradingAssignment, guardWrite]);

  const handleConfirmPreGradeDraft = useCallback(
    (draft: PreGradeDraft) => {
      const boundedScore = Math.max(0, Math.min(maxScore, Math.round(draft.suggestedScore)));
      setScoreInput(boundedScore);
      setScoreTouched(true);
      if (draft.rubricScores.length > 0) {
        const nextMap: Record<string, number> = { ...rubricScoresRef.current };
        for (const item of draft.rubricScores) {
          nextMap[item.criterion] = Math.max(0, Math.min(item.maxPoints, Math.round(item.score)));
        }
        rubricScoresRef.current = nextMap;
        setRubricScores(nextMap);
      }
      if (draft.feedback.trim()) {
        setFeedbackInput(draft.feedback.trim());
      }
      if (draft.suggestedWrongQuestionIds && draft.suggestedWrongQuestionIds.length > 0) {
        setAiSuggestedWrongQuestionIds(draft.suggestedWrongQuestionIds);
      }
      toast.success(`已落位 AI 预批草稿：${boundedScore} 分与红笔评语`);
    },
    [maxScore],
  );

  const handleRubricScoreChange = useCallback(
    (criterion: string, nextVal: number) => {
      const nextMap = { ...rubricScoresRef.current, [criterion]: nextVal };
      rubricScoresRef.current = nextMap;
      setRubricScores(nextMap);
      const sum = (gradingAssignment.rubric ?? []).reduce(
        (acc, item) => acc + (nextMap[item.criterion] ?? 0),
        0,
      );
      setScoreInput(Math.min(maxScore, sum));
      setScoreTouched(true);
    },
    [gradingAssignment.rubric, maxScore],
  );

  const getCurrentFeedback = useCallback(() => feedbackInputRef.current, []);

  const handleInsertComment = useCallback((text: string) => {
    setFeedbackInput((prev) => (prev ? `${prev}\n${text}` : text));
  }, []);

  const handleQuestionScoreChange = useCallback(
    (questionId: string, nextVal: number | undefined) => {
      const updated = { ...questionScoresMapRef.current };
      if (nextVal === undefined) {
        delete updated[questionId];
      } else {
        updated[questionId] = nextVal;
      }
      questionScoresMapRef.current = updated;
      setQuestionScoresMap(updated);
      const hasEntries = hasAnyQuestionScoreEntry(gradingAssignment.questions, updated);
      setQuestionScoresTouched(hasEntries);
      if (hasEntries) {
        const summed = Math.min(
          maxScore,
          computeQuestionScoresTotal(gradingAssignment.questions, updated),
        );
        setScoreInput(summed);
        setScoreTouched(true);
      }
    },
    [gradingAssignment.questions, maxScore],
  );

  const handleSyncQuestionScores = useCallback(() => {
    if (!hasAnyQuestionScoreEntry(gradingAssignment.questions, questionScoresMapRef.current)) {
      return;
    }
    const total = Math.min(
      maxScore,
      computeQuestionScoresTotal(gradingAssignment.questions, questionScoresMapRef.current),
    );
    setQuestionScoresTouched(true);
    setScoreInput(total);
    setScoreTouched(true);
  }, [gradingAssignment.questions, maxScore]);

  const handleAdoptAiWrongQuestions = useCallback(() => {
    setWrongQuestionIds(aiSuggestedWrongQuestionIds);
  }, [aiSuggestedWrongQuestionIds]);

  const handleToggleWrongQuestion = useCallback((questionId: string) => {
    setWrongQuestionIds((prev) =>
      prev.includes(questionId) ? prev.filter((id) => id !== questionId) : [...prev, questionId],
    );
  }, []);

  const handleClearSavedVoice = useCallback(() => {
    setClearSavedVoice(true);
  }, []);

  const handleRecordedVoiceChange = useCallback((next: RecordedVoicePayload | null) => {
    setRecordedVoice(next);
    if (next) setClearSavedVoice(false);
  }, []);

  const handlePublicAllowCommentsChanged = useCallback(
    (next: boolean) => {
      onAllowCommentsChanged(gradingAssignment.id, next);
    },
    [gradingAssignment.id, onAllowCommentsChanged],
  );

  const deferredScoreInput = useDeferredValue(scoreInput);
  const deferredSyncedSubId = useDeferredValue(syncedSubId);
  const stampScore = deferredSyncedSubId === syncedSubId ? deferredScoreInput : scoreInput;
  const stampSeed = `score-stamp-${activeSubmission?.id ?? gradingAssignment.id}`;
  const scorePercent = Math.round((scoreInput / maxScore) * 100);
  const stampText = scoreTouched ? `${stampScore}/${maxScore}` : tn("redpen.ungraded", "未打分");

  return (
    <div className="flex h-full flex-col gap-4 pl-1">
      <StickyNote color="pink" seed="redpen-grading-note" tilt={false} className="w-full max-w-none space-y-4">
        <StickyNoteTitle className="flex items-center justify-between gap-2">
          <span className="font-hand text-lg font-bold text-red">
            {tn("redpen.noteTitle", "红笔批改便签")}
          </span>
          <Stamp
            text={stampText}
            shape="round"
            ink="red"
            size={64}
            tilt={-8}
            seed={stampSeed}
          />
        </StickyNoteTitle>

        <StickyNoteContent className="space-y-4">
          {/* 分数滑块 + 数字输入 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="redpen-score" className="text-xs font-bold text-ink">
                {tn("redpen.totalScoreLabel", "红笔总分（满分 {max}）", { max: maxScore })}
              </Label>
              <span
                data-testid="redpen-score-readout"
                className={`font-mono text-sm font-bold tabular-nums ${scoreTouched ? "text-red" : "text-ink-muted"}`}
              >
                {scoreTouched
                  ? tn("redpen.scoreReadout", "{score} 分 ({percent}%)", {
                      score: scoreInput,
                      percent: scorePercent,
                    })
                  : tn("redpen.ungraded", "未打分")}
              </span>
            </div>
            <div className="flex items-center gap-3">
              <Slider
                value={[scoreInput]}
                max={maxScore}
                step={1}
                onValueChange={(vals) => {
                  setScoreInput(vals[0] ?? 0);
                  setScoreTouched(true);
                }}
                className="flex-1"
              />
              <Input
                id="redpen-score"
                type="number"
                min={0}
                max={maxScore}
                value={scoreTouched ? scoreInput : ""}
                placeholder="未打分"
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  if (raw === "") {
                    setScoreInput(0);
                    setScoreTouched(false);
                    return;
                  }
                  setScoreInput(Math.max(0, Math.min(maxScore, Number(raw) || 0)));
                  setScoreTouched(true);
                }}
                className="w-20 text-right font-mono tabular-nums"
              />
            </div>
          </div>

          {/* 量规分项打分 */}
          {gradingAssignment.rubric && gradingAssignment.rubric.length > 0 ? (
            <RedPenRubricSection
              rubric={gradingAssignment.rubric}
              rubricScores={rubricScores}
              onRubricScoreChange={handleRubricScoreChange}
            />
          ) : null}

          {/* AI 智能预批原位结构化草稿 */}
          <RedPenPreGradeSection
            activeSubmissionId={subId}
            onGenerate={handleGeneratePreGradeDraft}
            onConfirm={handleConfirmPreGradeDraft}
          />

          {/* 红笔评语 + 原位 AI 起草/选区改写/差异对比 + 评语库 Popover + 逐题/错题/语音子区 */}
          <div className="space-y-1.5">
            <RedPenFeedbackSection
              activeSubmissionId={subId}
              activeSubmissionStudentName={activeSubmission?.studentName ?? null}
              assignmentTitleZh={gradingAssignment.titleZh}
              currentUserId={currentUserId}
              maxScore={maxScore}
              stampScore={stampScore}
              feedbackInput={feedbackInput}
              onFeedbackChange={setFeedbackInput}
              commentTemplates={commentTemplates}
              onCommentTemplatesChange={onCommentTemplatesChange}
              guardWrite={guardWrite}
              getCurrentFeedback={getCurrentFeedback}
              onInsertComment={handleInsertComment}
              onOpenCommentLibrary={onOpenCommentLibrary}
              commentDraftSlot={commentDraftSlot}
            />

            {/* 逐题打分与总分自动汇总（支持混合卷客观题保留 + 主观题逐题赋分） */}
            {gradingAssignment.questions && gradingAssignment.questions.length > 0 ? (
              <RedPenQuestionScoresSection
                questions={gradingAssignment.questions}
                questionScoresMap={questionScoresMap}
                maxScore={maxScore}
                onQuestionScoreChange={handleQuestionScoreChange}
                onSyncQuestionScores={handleSyncQuestionScores}
              />
            ) : null}

            {/* 标记错题入库（结构化题单时可用，供扫卷与主观题精准收录错题本） */}
            {gradingAssignment.questions && gradingAssignment.questions.length > 0 ? (
              <RedPenWrongQuestionsSection
                questions={gradingAssignment.questions}
                wrongQuestionIds={wrongQuestionIds}
                aiSuggestedWrongQuestionIds={aiSuggestedWrongQuestionIds}
                onAdoptAiSuggested={handleAdoptAiWrongQuestions}
                onToggleWrongQuestion={handleToggleWrongQuestion}
              />
            ) : null}

            {/* 语音批改评语录制与试听 */}
            <RedPenVoiceFeedbackSection
              hasActiveSubmission={Boolean(activeSubmission)}
              savedVoiceFeedbackKey={activeSubmission?.voiceFeedbackKey ?? null}
              savedVoiceFeedbackDurationSec={activeSubmission?.voiceFeedbackDurationSec ?? null}
              recordedVoice={recordedVoice}
              clearSavedVoice={clearSavedVoice}
              savingGrade={savingGrade}
              onClearSavedVoice={handleClearSavedVoice}
              onRecordedVoiceChange={handleRecordedVoiceChange}
            />
          </div>
        </StickyNoteContent>

        <StickyNoteFooter className="flex flex-wrap items-center justify-between gap-2 pt-2">
          <div className="flex items-center gap-1.5">
            <Popover
              open={returnPopoverOpen}
              onOpenChange={(nextOpen) => {
                setReturnPopoverOpen(nextOpen);
                if (nextOpen) {
                  setReturnReasonDraft(
                    feedbackInput.trim() || "请补充关键推导步骤后重新提交。",
                  );
                }
              }}
            >
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!activeSubmission}
                  data-testid="grading-return-revision-trigger"
                >
                  <RotateCcw className="size-3.5" />
                  <span>退回重做</span>
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className="w-80 space-y-2.5 p-3"
                data-testid="grading-return-revision-popover"
              >
                <div className="space-y-0.5">
                  <p className="font-hand text-sm font-bold text-ink">
                    退回重做 · {activeSubmission?.studentName}
                  </p>
                  <p className="text-xs text-ink-muted">
                    已自动带入当前红笔评语，点选下方标签可快速追加订正要求。
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {RETURN_REVISION_QUICK_CHIPS.map((chip) => (
                    <Button
                      key={chip}
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-6 px-2 text-xs"
                      onClick={() =>
                        setReturnReasonDraft((prev) => {
                          const trimmed = prev.trim();
                          if (!trimmed) return chip;
                          if (trimmed.includes(chip)) return trimmed;
                          return `${trimmed}；${chip}`;
                        })
                      }
                    >
                      {chip}
                    </Button>
                  ))}
                </div>
                <Textarea
                  rows={3}
                  data-testid="grading-return-revision-input"
                  value={returnReasonDraft}
                  onChange={(e) => setReturnReasonDraft(e.target.value)}
                  placeholder="填写退回重做的具体订正要求..."
                  className="text-xs"
                />
                <div className="flex items-center justify-end gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={returningSubmission}
                    onClick={() => setReturnPopoverOpen(false)}
                  >
                    取消
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    data-testid="grading-return-revision-confirm-btn"
                    disabled={returningSubmission || !returnReasonDraft.trim()}
                    onClick={() => {
                      setReturningSubmission(true);
                      void onReturnForRevision(returnReasonDraft.trim())
                        .then((ok) => {
                          if (ok) {
                            setReturnPopoverOpen(false);
                          }
                        })
                        .finally(() => {
                          setReturningSubmission(false);
                        });
                    }}
                  >
                    {returningSubmission ? "退回中..." : "确认退回"}
                  </Button>
                </div>
              </PopoverContent>
            </Popover>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={onOpenReleaseDialog}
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

      <RedPenCommentThreadsSection
        assignmentId={gradingAssignment.id}
        allowComments={gradingAssignment.allowComments ?? true}
        submissionId={activeSubmission?.id ?? null}
        submissionStudentName={activeSubmission?.studentName ?? null}
        guardWrite={guardWrite}
        onAssignmentAllowCommentsChanged={handlePublicAllowCommentsChanged}
      />
    </div>
  );
});

export { RedPenGradingPanel };
