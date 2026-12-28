import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Lock,
  MessageSquare,
  Pin,
  RefreshCw,
  Reply,
  Send,
  Trash2,
  X,
} from "lucide-react";
import type { ClassCommentItem, ClassCommentTargetType } from "@shared/types";
import { updateAnnouncement } from "@/api";
import { getScrollBehavior } from "@/lib/scroll-behavior";
import {
  type ClassCommentListParams,
  createAnnouncementCommentApi,
  createAssignmentCommentApi,
  createClassQACommentApi,
  createSubmissionCommentApi,
  deleteClassCommentApi,
  listAnnouncementCommentsApi,
  listAssignmentCommentsApi,
  listClassQACommentsApi,
  listSubmissionCommentsApi,
  MAX_CLASS_COMMENT_CHARS,
  type PaginatedClassCommentListResponse,
  setAssignmentCommentsSettingApi,
  updateClassCommentApi,
  validateClassCommentDraft,
} from "@/lib/class-comments-api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";
import { Textarea } from "@/components/ui/textarea";

export type ClassCommentThreadVariant = "teacher" | "student" | "parent";

export interface ClassCommentThreadProps {
  targetType: ClassCommentTargetType;
  targetId: string;
  variant: ClassCommentThreadVariant;
  title?: string;
  subtitle?: string;
  placeholder?: string;
  defaultExpanded?: boolean;
  collapsible?: boolean;
  allowToggleComments?: boolean;
  initialAllowComments?: boolean;
  onAllowCommentsChanged?: (next: boolean) => void;
  guardWrite?: (actionLabel: string) => boolean;
  emptyHint?: string;
  testIdPrefix?: string;
}

const ROLE_LABELS: Record<ClassCommentItem["authorRole"], string> = {
  teacher: "老师",
  admin: "教务",
  student: "同学",
  parent: "家长",
};

function formatCommentTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const DEFAULT_COMMENT_PAGE_SIZE = 50;

function mergeCommentsOrdered(
  existing: ClassCommentItem[],
  incoming: ClassCommentItem[],
): ClassCommentItem[] {
  const byId = new Map<string, ClassCommentItem>();
  for (const item of existing) {
    byId.set(item.id, item);
  }
  for (const item of incoming) {
    byId.set(item.id, item);
  }
  return Array.from(byId.values()).sort((a, b) => {
    if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
    const cmp = a.createdAt.localeCompare(b.createdAt);
    return cmp !== 0 ? cmp : a.id.localeCompare(b.id);
  });
}

async function fetchCommentsByTarget(
  targetType: ClassCommentTargetType,
  targetId: string,
  params?: ClassCommentListParams,
): Promise<PaginatedClassCommentListResponse> {
  switch (targetType) {
    case "assignment":
      return listAssignmentCommentsApi(targetId, params);
    case "submission":
      return listSubmissionCommentsApi(targetId, params);
    case "announcement":
      return listAnnouncementCommentsApi(targetId, params);
    case "class_qa":
      return listClassQACommentsApi(targetId, params);
  }
}

async function postCommentByTarget(
  targetType: ClassCommentTargetType,
  targetId: string,
  body: string,
  parentCommentId?: string | null,
): Promise<{ comment: ClassCommentItem }> {
  const payload = { body, parentCommentId: parentCommentId ?? undefined };
  switch (targetType) {
    case "assignment":
      return createAssignmentCommentApi(targetId, payload);
    case "submission":
      return createSubmissionCommentApi(targetId, payload);
    case "announcement":
      return createAnnouncementCommentApi(targetId, payload);
    case "class_qa":
      return createClassQACommentApi(targetId, payload);
  }
}

/**
 * 班级答疑讨论区与作业/公告评论流通用 Looseleaf 组件。
 * 严格遵循三端视觉差异化：
 * - teacher：沉稳专业工作台（带置顶、标记已解决、软删除与评论开关）
 * - student：明亮低干扰学习空间（清晰区分公开答疑与私密复核，带实时字符计数）
 * - parent：温暖低焦虑卡片（温和追问与只读说明，不展示尖锐警示）
 */
export function ClassCommentThread({
  targetType,
  targetId,
  variant,
  title,
  subtitle,
  placeholder,
  defaultExpanded = false,
  collapsible = true,
  allowToggleComments = false,
  initialAllowComments = true,
  onAllowCommentsChanged,
  guardWrite,
  emptyHint,
  testIdPrefix,
}: ClassCommentThreadProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [comments, setComments] = useState<ClassCommentItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [allowComments, setAllowComments] = useState(initialAllowComments);
  const [canPost, setCanPost] = useState(variant !== "parent" || targetType === "announcement");
  const [canManage, setCanManage] = useState(variant === "teacher");
  const [draft, setDraft] = useState("");
  const [replyTo, setReplyTo] = useState<ClassCommentItem | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [togglingSetting, setTogglingSetting] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setAllowComments(initialAllowComments);
  }, [initialAllowComments]);

  useEffect(() => {
    setDraft("");
    setReplyTo(null);
    setPendingDeleteId(null);
    setComments([]);
    setHasMore(false);
    setNextBefore(null);
    setTotalCount(null);
    setLoadError(null);
    setLoadedOnce(false);
  }, [targetId, targetType]);

  const loadComments = useCallback(async () => {
    if (!targetId) return;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetchCommentsByTarget(targetType, targetId, {
        limit: DEFAULT_COMMENT_PAGE_SIZE,
      });
      const fetched = res.comments ?? [];
      setComments(fetched);
      setHasMore(Boolean(res.hasMore));
      setNextBefore(res.nextBefore ?? null);
      setTotalCount(typeof res.total === "number" ? res.total : fetched.length);
      setAllowComments(res.allowComments);
      setCanPost(res.canPost);
      setCanManage(res.canManage);
      setLoadedOnce(true);
    } catch (err) {
      const message = err instanceof Error ? err.message : "加载评论失败";
      setLoadError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }, [targetId, targetType]);

  const handleLoadEarlier = useCallback(async () => {
    if (!targetId || loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const nonPinnedCount = comments.filter((c) => !c.isPinned).length;
      const res = await fetchCommentsByTarget(targetType, targetId, {
        limit: DEFAULT_COMMENT_PAGE_SIZE,
        before: nextBefore ?? undefined,
        offset: nextBefore ? undefined : nonPinnedCount,
      });
      const fetched = res.comments ?? [];
      setComments((prev) => mergeCommentsOrdered(prev, fetched));
      setHasMore(Boolean(res.hasMore));
      setNextBefore(res.nextBefore ?? null);
      if (typeof res.total === "number") {
        setTotalCount(res.total);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加载更早评论失败");
    } finally {
      setLoadingMore(false);
    }
  }, [comments, hasMore, loadingMore, nextBefore, targetId, targetType]);

  const handleSelectReply = useCallback((item: ClassCommentItem) => {
    setReplyTo(item);
    const focusInput = () => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      if (typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ behavior: getScrollBehavior(el), block: "nearest" });
      }
    };
    focusInput();
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(focusInput);
    }
  }, []);

  useEffect(() => {
    if (!expanded) return;
    void loadComments();
  }, [expanded, loadComments]);

  const commentById = useMemo(() => {
    const map = new Map<string, ClassCommentItem>();
    for (const item of comments) {
      map.set(item.id, item);
    }
    return map;
  }, [comments]);

  const isPrivate = targetType === "submission";
  const resolvedTitle =
    title ??
    (targetType === "submission"
      ? "师生私密评论"
      : targetType === "assignment"
        ? "作业公开答疑"
        : targetType === "announcement"
          ? "公告追问与回复"
          : "班级答疑讨论区");

  const resolvedPlaceholder =
    placeholder ??
    (targetType === "submission"
      ? "仅自己与任课老师可见，可就题目扣分或评语进一步沟通..."
      : targetType === "announcement"
        ? "对通知时间、材料清单有疑问？写下你的追问..."
        : "写下你的问题或解答，全班同学与老师均可看到...");

  const charCount = useMemo(() => Array.from(draft.trim()).length, [draft]);
  const tid = testIdPrefix ?? `comment-thread-${targetType}-${targetId}`;

  const handleSubmit = async () => {
    if (guardWrite && !guardWrite("发表评论")) return;
    const validated = validateClassCommentDraft(draft);
    if (!validated.ok) {
      toast.error(validated.error);
      return;
    }
    setSubmitting(true);
    try {
      const res = await postCommentByTarget(
        targetType,
        targetId,
        validated.text,
        replyTo?.id ?? null,
      );
      setComments((prev) => mergeCommentsOrdered(prev, [res.comment]));
      setTotalCount((prev) => (prev === null ? null : prev + 1));
      setLoadError(null);
      setDraft("");
      setReplyTo(null);
      toast.success(isPrivate ? "已发送私密留言" : "评论已发布");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "发布评论失败");
    } finally {
      setSubmitting(false);
    }
  };

  const handleTogglePin = async (item: ClassCommentItem) => {
    if (guardWrite && !guardWrite("置顶评论")) return;
    try {
      const res = await updateClassCommentApi(item.id, { isPinned: !item.isPinned });
      setComments((prev) => {
        const next = prev.map((c) => (c.id === item.id ? res.comment : c));
        return next.sort((a, b) => {
          if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
          return a.createdAt.localeCompare(b.createdAt);
        });
      });
      toast.success(res.comment.isPinned ? "已置顶该条讨论" : "已取消置顶");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "操作失败");
    }
  };

  const handleToggleResolved = async (item: ClassCommentItem) => {
    if (guardWrite && !guardWrite("标记答疑已解决")) return;
    try {
      const res = await updateClassCommentApi(item.id, { isResolved: !item.isResolved });
      setComments((prev) => prev.map((c) => (c.id === item.id ? res.comment : c)));
      toast.success(res.comment.isResolved ? "已标记为已解答" : "已取消已解答标记");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "操作失败");
    }
  };

  const handleDelete = async (item: ClassCommentItem) => {
    if (guardWrite && !guardWrite("删除评论")) return;
    try {
      await deleteClassCommentApi(item.id);
      setComments((prev) => prev.filter((c) => c.id !== item.id));
      setTotalCount((prev) => (prev === null ? null : Math.max(0, prev - 1)));
      setPendingDeleteId((prev) => (prev === item.id ? null : prev));
      toast.success("评论已移除");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除评论失败");
    }
  };

  const handleToggleAllowComments = async (nextAllow: boolean) => {
    if (guardWrite && !guardWrite("切换评论开关")) return;
    setTogglingSetting(true);
    try {
      if (targetType === "assignment") {
        await setAssignmentCommentsSettingApi(targetId, nextAllow);
      } else if (targetType === "announcement") {
        await updateAnnouncement(targetId, { allowComments: nextAllow });
      }
      setAllowComments(nextAllow);
      onAllowCommentsChanged?.(nextAllow);
      toast.success(nextAllow ? "已开启评论" : "已关闭评论");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "切换评论开关失败");
    } finally {
      setTogglingSetting(false);
    }
  };

  const stock = variant === "parent" ? "slip" : variant === "teacher" ? "index-card" : "paper";

  return (
    <Paper
      stock={stock}
      seed={`cmt-${targetType}-${targetId}`}
      data-testid={tid}
      className="space-y-3 p-3.5 sm:p-4"
    >
      {/* 头部标题与展开/开关操作栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {isPrivate ? (
            <Lock className="size-4 text-ink-you" />
          ) : (
            <MessageSquare className="size-4 text-marker" />
          )}
          <span className="font-hand text-base font-bold text-ink">{resolvedTitle}</span>
          {isPrivate ? (
            <Badge variant="outline" className="text-xs">
              仅师生私密可见
            </Badge>
          ) : null}
          {loadedOnce ? (
            <Badge variant="secondary" className="text-xs">
              {totalCount ?? comments.length} 条
            </Badge>
          ) : null}
          {!allowComments && targetType !== "submission" && targetType !== "class_qa" ? (
            <Badge variant="outline" className="text-xs text-ink-muted">
              评论已关闭
            </Badge>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {allowToggleComments &&
          canManage &&
          (targetType === "assignment" || targetType === "announcement") ? (
            <div className="flex items-center gap-1.5">
              <input
                type="checkbox"
                id={`${tid}-allow-toggle`}
                data-testid={`${tid}-allow-toggle`}
                checked={allowComments}
                disabled={togglingSetting}
                onChange={(e) => void handleToggleAllowComments(e.target.checked)}
                className="h-3.5 w-3.5 cursor-pointer rounded border-border accent-accent"
              />
              <Label
                htmlFor={`${tid}-allow-toggle`}
                className="cursor-pointer text-xs text-ink-soft"
              >
                允许评论
              </Label>
            </div>
          ) : null}

          {expanded ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={loading}
              aria-label="刷新评论"
              onClick={() => void loadComments()}
            >
              <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            </Button>
          ) : null}

          {collapsible ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid={`${tid}-toggle`}
              aria-expanded={expanded}
              onClick={() => setExpanded((prev) => !prev)}
            >
              <span>{expanded ? "收起讨论" : "展开讨论"}</span>
              {expanded ? (
                <ChevronUp className="size-3.5" />
              ) : (
                <ChevronDown className="size-3.5" />
              )}
            </Button>
          ) : null}
        </div>
      </div>

      {subtitle ? <p className="text-xs leading-relaxed text-ink-muted">{subtitle}</p> : null}

      {expanded ? (
        <div className="space-y-3">
          <Separator />

          {/* 评论列表 */}
          {loading && !loadedOnce ? (
            <p className="py-3 text-center text-xs text-ink-muted">正在加载讨论记录...</p>
          ) : loadError && comments.length === 0 ? (
            <div
              data-testid={`${tid}-error`}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-red/30 bg-red/5 px-3 py-2.5 text-xs text-red"
            >
              <div className="flex items-center gap-1.5">
                <AlertCircle className="size-3.5 shrink-0" />
                <span>评论加载失败：{loadError}</span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid={`${tid}-retry`}
                disabled={loading}
                onClick={() => void loadComments()}
                className="h-7 gap-1 px-2 text-xs"
              >
                <RefreshCw className={`size-3 ${loading ? "animate-spin" : ""}`} />
                <span>重试</span>
              </Button>
            </div>
          ) : comments.length === 0 ? (
            <p className="py-3 text-center text-xs text-ink-muted">
              {emptyHint ??
                (isPrivate
                  ? "暂无私密沟通记录，有问题可以直接在这里向老师留言。"
                  : "暂无讨论内容，欢迎发起第一条提问。")}
            </p>
          ) : (
            <div className="space-y-2.5" data-testid={`${tid}-list`}>
              {hasMore ? (
                <div className="flex justify-center">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={loadingMore}
                    data-testid={`${tid}-load-more`}
                    onClick={() => void handleLoadEarlier()}
                    className="h-7 text-xs"
                  >
                    {loadingMore ? "正在加载更早评论..." : "加载更早评论"}
                  </Button>
                </div>
              ) : null}
              {comments.map((item) => {
                const parent = item.parentCommentId ? commentById.get(item.parentCommentId) : null;
                const isTeacherSide = item.authorRole === "teacher" || item.authorRole === "admin";
                return (
                  <div
                    key={item.id}
                    data-testid={`comment-item-${item.id}`}
                    className={`rounded-md border px-3 py-2.5 ${
                      item.isPinned
                        ? "border-marker/60 bg-marker/5"
                        : isTeacherSide
                          ? "border-ink-you/40 bg-paper-warm"
                          : "border-rule bg-paper"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-bold text-ink">{item.authorName}</span>
                        <Badge
                          variant={isTeacherSide ? "default" : "secondary"}
                          className="text-xs"
                        >
                          {ROLE_LABELS[item.authorRole] ?? item.authorRole}
                        </Badge>
                        {item.isPinned ? (
                          <Badge variant="outline" className="gap-1 text-xs text-marker">
                            <Pin className="size-3" />
                            <span>置顶</span>
                          </Badge>
                        ) : null}
                        {item.isResolved ? (
                          <Badge variant="outline" className="gap-1 text-xs text-green">
                            <CheckCircle2 className="size-3" />
                            <span>已解答</span>
                          </Badge>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-1">
                        <span className="text-xs text-ink-muted">
                          {formatCommentTime(item.createdAt)}
                        </span>
                        {canPost && (allowComments || canManage) ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-xs text-ink-muted"
                            data-testid={`comment-reply-${item.id}`}
                            onClick={() => handleSelectReply(item)}
                          >
                            <Reply className="size-3" />
                            <span>回复</span>
                          </Button>
                        ) : null}
                        {item.canManage ? (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-xs text-ink-muted"
                              data-testid={`comment-pin-${item.id}`}
                              onClick={() => void handleTogglePin(item)}
                            >
                              <Pin className="size-3" />
                              <span>{item.isPinned ? "取消置顶" : "置顶"}</span>
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-xs text-ink-muted"
                              data-testid={`comment-resolve-${item.id}`}
                              onClick={() => void handleToggleResolved(item)}
                            >
                              <CheckCircle2 className="size-3" />
                              <span>{item.isResolved ? "重开" : "已解答"}</span>
                            </Button>
                          </>
                        ) : null}
                        {item.canDelete ? (
                          pendingDeleteId === item.id ? (
                            <span className="inline-flex items-center gap-1">
                              <Button
                                type="button"
                                size="sm"
                                variant="destructive"
                                className="h-7 px-2 text-xs"
                                data-testid={`comment-delete-confirm-${item.id}`}
                                onClick={() => void handleDelete(item)}
                              >
                                确认删除
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="h-7 px-1.5 text-xs text-ink-muted"
                                data-testid={`comment-delete-cancel-${item.id}`}
                                onClick={() => setPendingDeleteId(null)}
                              >
                                取消
                              </Button>
                            </span>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-xs text-red"
                              data-testid={`comment-delete-${item.id}`}
                              aria-label="删除评论"
                              onClick={() => setPendingDeleteId(item.id)}
                            >
                              <Trash2 className="size-3" />
                            </Button>
                          )
                        ) : null}
                      </div>
                    </div>

                    {parent ? (
                      <div className="mt-1.5 rounded border-l-2 border-ink-you/50 bg-paper-warm px-2.5 py-1 text-xs text-ink-muted">
                        回复 {parent.authorName}：{parent.body}
                      </div>
                    ) : null}

                    <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-ink">
                      {item.body}
                    </p>
                  </div>
                );
              })}
            </div>
          )}

          {/* 发帖输入区或关闭/只读提示 */}
          {!allowComments && !canManage ? (
            <div
              data-testid={`${tid}-closed-notice`}
              className="rounded-md border border-dashed border-rule bg-paper-warm px-3 py-2 text-xs text-ink-muted"
            >
              老师已关闭此处的评论功能，当前仅可浏览历史问答记录。
            </div>
          ) : !canPost ? (
            <div
              data-testid={`${tid}-readonly-notice`}
              className="rounded-md border border-dashed border-rule bg-paper-warm px-3 py-2 text-xs text-ink-muted"
            >
              {variant === "parent"
                ? "家长端当前为温暖只读视角，可了解师生答疑过程，让孩子独立与老师沟通作答。"
                : "当前角色仅支持查看历史讨论记录。"}
            </div>
          ) : (
            <div className="space-y-2 pt-1">
              {replyTo ? (
                <div className="flex items-center justify-between gap-2 rounded bg-paper-warm px-2.5 py-1 text-xs text-ink-muted">
                  <span className="truncate">
                    正在回复 <strong className="text-ink">{replyTo.authorName}</strong>：{replyTo.body}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-6 px-1.5"
                    onClick={() => setReplyTo(null)}
                  >
                    <X className="size-3" />
                  </Button>
                </div>
              ) : null}

              <Textarea
                ref={inputRef}
                rows={2}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={resolvedPlaceholder}
                maxLength={MAX_CLASS_COMMENT_CHARS + 50}
                data-testid={`${tid}-input`}
                className="text-sm"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span
                  className={`text-xs ${
                    charCount > MAX_CLASS_COMMENT_CHARS ? "font-bold text-red" : "text-ink-muted"
                  }`}
                >
                  {charCount} / {MAX_CLASS_COMMENT_CHARS}
                </span>
                <Button
                  type="button"
                  size="sm"
                  data-testid={`${tid}-submit`}
                  disabled={submitting || charCount === 0 || charCount > MAX_CLASS_COMMENT_CHARS}
                  onClick={() => void handleSubmit()}
                >
                  <Send className="size-3.5" />
                  <span>{submitting ? "发送中..." : isPrivate ? "发送私密留言" : "发布评论"}</span>
                </Button>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </Paper>
  );
}
