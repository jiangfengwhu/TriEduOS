import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  BookOpen,
  CheckCircle2,
  HeartHandshake,
  Link2,
  Lock,
  Pin,
  Settings2,
  Sparkles,
  Unlink2,
  UserPlus,
} from "lucide-react";
import type {
  AgentPendingActionItem,
  AgentResultCard,
  AgentResultCardAction,
  AnnouncementItem,
  LinkedChildSummary,
} from "@shared/types";
import {
  acknowledgeAnnouncement,
  redeemParentLinkCode,
  unlinkParentChild,
  updateParentChildRelationship,
} from "@/api";
import { useIsSandbox } from "@/core";
import { hasWorkspaceActionContextPayload } from "@/lib/agent-store";
import { normalizeDateKey } from "@/lib/parent-hub";
import {
  isTabReachableForRole,
  normalizeTabAliasForRole,
  type TabReachabilityOptions,
} from "@/lib/notification-router";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { Reveal } from "@/components/ui/reveal";
import { Seal } from "@/components/ui/seal";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import { AnnouncementFormCard } from "@/features/shared/AnnouncementFormCard";

const LazyParentTextbooksView = lazy(() =>
  import("./ParentTextbooksView").then((m) => ({ default: m.ParentTextbooksView })),
);

export type ParentTabId = "overview" | "weekly-report" | "timetable" | "messages" | "textbooks";

export function handleParentAgentCardAction(
  _card: AgentResultCard,
  action: AgentResultCardAction,
  onNavigateTab?: (tab: ParentTabId) => void,
  options?: TabReachabilityOptions,
): boolean {
  if (action.kind !== "navigate" || !action.payload || typeof action.payload !== "object") {
    return false;
  }
  const payload = action.payload as Record<string, unknown>;
  // 若载荷携带子女 ID、实体定位、教材页码、子页签或预填草稿，交由统一桥接事件流完整消费，严禁提前拦截吞掉上下文
  if (hasWorkspaceActionContextPayload(payload)) {
    return false;
  }
  const rawTab = typeof payload.tab === "string" ? payload.tab.trim() : "";
  if (!rawTab || !onNavigateTab) {
    return false;
  }
  const { tab } = normalizeParentTab(rawTab, options);
  onNavigateTab(tab);
  return true;
}

export function shouldRefreshOnParentActionUpdate(action: AgentPendingActionItem): boolean {
  return action.status === "executed" || action.status === "confirmed";
}

export interface NormalizedParentTabResult {
  tab: ParentTabId;
  degradedFromTextbooks: boolean;
}

/**
 * 家长端路由规范化与 textbooks 深链动态开关守卫：
 * - 统一复用 `normalizeTabAliasForRole("parent", ...)` 对齐旧别名（weekly-reports/reports/attendance/schedule/notices/communication）；
 * - `textbooks` 页签受 `enableParentTextbooksNav` 功能开关控制，默认关闭并安全降级回伴学手账总览（overview），绝不落入空白页。
 */
export function normalizeParentTab(
  tab: string | null | undefined,
  options?: TabReachabilityOptions,
): NormalizedParentTabResult {
  const canonical = normalizeTabAliasForRole("parent", tab);
  if (canonical === "textbooks") {
    if (isTabReachableForRole("parent", "textbooks", options)) {
      return { tab: "textbooks", degradedFromTextbooks: false };
    }
    return { tab: "overview", degradedFromTextbooks: true };
  }
  if (
    canonical === "weekly-report" ||
    canonical === "timetable" ||
    canonical === "messages" ||
    canonical === "overview"
  ) {
    return { tab: canonical, degradedFromTextbooks: false };
  }
  return { tab: "overview", degradedFromTextbooks: false };
}

export function useParentSandboxWriteGuard() {
  const isSandbox = useIsSandbox();

  const guardWrite = useCallback(
    (actionLabel = "此操作"): boolean => {
      if (!isSandbox) return true;
      toast.warning(
        `当前处于 30 秒只读体验模式，已拦截「${actionLabel}」。请登录正式家长账号后继续。`,
      );
      return false;
    },
    [isSandbox],
  );

  return { isSandbox, guardWrite };
}

export function formatParentDate(value?: string | null): string {
  if (!value) return "近期";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value.slice(0, 16);
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hours = String(d.getHours()).padStart(2, "0");
  const mins = String(d.getMinutes()).padStart(2, "0");
  return `${month}-${day} ${hours}:${mins}`;
}

export function formatShortDay(value?: string | null): string {
  if (!value) return "—";
  const directKey = normalizeDateKey(value);
  if (directKey) return directKey;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value.slice(0, 10);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function relationshipLabel(rel?: string | null): string {
  if (rel === "mother") return "妈妈";
  if (rel === "father") return "爸爸";
  return "监护人";
}

export function ParentSectionSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <Reveal effect="soak" threshold={0.01}>
      <Paper stock="paper" seed="parent-skeleton-sheet" className="space-y-4 p-6">
        <Skeleton className="h-7 w-56" />
        <Skeleton className="h-4 w-80 max-w-full" />
        <div className="grid grid-cols-1 gap-4 pt-2 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: rows }).map((_, i) => (
            <div key={i} className="space-y-2.5 rounded-sm border border-line-soft p-4">
              <Skeleton className="h-5 w-36" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-2/3" />
            </div>
          ))}
        </div>
      </Paper>
    </Reveal>
  );
}

export interface LinkChildDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onLinked?: () => void;
}

export function LinkChildDialog({ open, onOpenChange, onLinked }: LinkChildDialogProps) {
  const { isSandbox, guardWrite } = useParentSandboxWriteGuard();
  const [code, setCode] = useState("");
  const [relationship, setRelationship] = useState<"mother" | "father" | "guardian">("mother");
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    const cleaned = code.trim().toUpperCase();
    if (!cleaned) {
      toast.error("请输入班主任或孩子提供的亲子关联码");
      return;
    }
    if (!guardWrite("关联孩子账号")) return;

    setSubmitting(true);
    try {
      const res = await redeemParentLinkCode({ code: cleaned, relationship });
      toast.success(`已成功关联「${res.child.displayName}」的伴学手账`);
      setCode("");
      onOpenChange(false);
      onLinked?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "关联失败，请核对邀请码是否有效");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-hand text-xl">
            <Link2 className="size-5 text-green" />
            <span>输入亲子关联码，开启温暖伴学</span>
          </DialogTitle>
          <DialogDescription>
            向班主任或孩子获取 6~8 位亲子关联码，即可同步查看课堂闪光点、成长周报、课表请假与家校信笺。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="parent-link-code-input">亲子关联码</Label>
            <Input
              id="parent-link-code-input"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="例如：FAM8K2P"
              maxLength={24}
              autoComplete="off"
              disabled={submitting}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="parent-relationship-select">您与孩子的关系</Label>
            <Select
              value={relationship}
              onValueChange={(v) => setRelationship(v as "mother" | "father" | "guardian")}
            >
              <SelectTrigger id="parent-relationship-select">
                <SelectValue placeholder="选择亲子关系" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="mother">妈妈</SelectItem>
                <SelectItem value="father">爸爸</SelectItem>
                <SelectItem value="guardian">监护人</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {isSandbox ? (
            <div className="flex items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2 text-xs text-ink-muted">
              <Lock className="size-3.5 shrink-0" />
              <span>当前处于只读沙盒模式，绑定写操作将在提交时被安全拦截。</span>
            </div>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" disabled={submitting}>
              <UserPlus className="size-4" />
              <span>{submitting ? "正在关联..." : "确认关联孩子"}</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export interface ParentUnlinkedGuideProps {
  parentName: string;
  schoolName: string;
  onOpenLinkDialog: () => void;
  activeTab?: ParentTabId;
  userId?: string | null;
  onNavigateTab?: (tab: ParentTabId) => void;
  onRefreshWorkspace?: () => void;
}

export const PARENT_COLD_START_QUICK_PROMPTS = [
  "如何向班主任或孩子获取亲子关联码并完成绑定？",
  "绑定孩子前，家长伴学手账可以如何帮我建立低焦虑家庭对话？",
  "帮我起草一条向班主任咨询亲子关联码的礼貌家校沟通留言",
];

export function ParentUnlinkedGuide({
  parentName,
  schoolName,
  onOpenLinkDialog,
  activeTab = "overview",
}: ParentUnlinkedGuideProps) {
  return (
    <div
      className="flex flex-col gap-6"
      data-parent-unlinked-guide="true"
      data-parent-view={activeTab}
    >
      <Paper stock="paper" rules="ruled" seed="parent-unlinked-hero" className="p-6 sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2">
            <p className="text-sm text-ink-muted">{schoolName} · 家长陪伴台 · 温暖家校伴学手账</p>
            <h2 className="font-hand text-2xl font-bold text-ink sm:text-3xl">
              欢迎来到伴学书桌，{parentName}
            </h2>
            <p className="max-w-2xl text-sm leading-relaxed text-ink-soft">
              秉承低焦虑陪伴原则，我们不展示冷冰冰的班级排名。关联孩子账号后即可在这里看到课堂闪光点、温暖成长周报、五日方格纸课表，并随时与班主任书信沟通。
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Seal
              variant="scallop"
              text="HOME"
              tone="green"
              size={48}
              seed="parent-unlinked-seal"
              decorative
            />
            <Stamp
              text="WELCOME"
              shape="rect"
              ink="green"
              w={84}
              h={30}
              tilt={-2}
              seed="parent-unlinked-stamp"
            />
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-4">
          <Button type="button" data-testid="parent-unlinked-open-link-btn" onClick={onOpenLinkDialog}>
            <UserPlus className="size-4" />
            <span>输入关联码绑定孩子</span>
          </Button>
          <Callout direction="left" tone="green" seed="parent-unlinked-callout">
            3 步开启低焦虑温暖陪伴
          </Callout>
        </div>
      </Paper>

      {/* 周报预览示例卡 */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <IndexCard seed="unlinked-preview-1" hole>
          <IndexCardHeader>
            <IndexCardTitle className="flex items-center gap-2 font-hand text-base font-bold text-ink">
              <Sparkles className="size-4 text-marker" />
              <span>课堂闪光点便签墙</span>
            </IndexCardTitle>
          </IndexCardHeader>
          <IndexCardContent className="text-sm leading-relaxed text-ink-soft">
            第一时间收到老师发来的课堂表扬，一键送出小红花、鼓掌或手写鼓励便签，让孩子感受到家庭的肯定。
          </IndexCardContent>
          <IndexCardFooter>
            <Badge variant="secondary">正向激励 · 零排名焦虑</Badge>
          </IndexCardFooter>
        </IndexCard>

        <IndexCard seed="unlinked-preview-2" hole>
          <IndexCardHeader>
            <IndexCardTitle className="flex items-center gap-2 font-hand text-base font-bold text-ink">
              <HeartHandshake className="size-4 text-green" />
              <span>印制版成长周报预览</span>
            </IndexCardTitle>
          </IndexCardHeader>
          <IndexCardContent className="text-sm leading-relaxed text-ink-soft">
            每周生成一封活页信纸质感的成长周报，汇总出勤节奏、错题巩固趋势与 3 条可落地的家庭对话开场白。
          </IndexCardContent>
          <IndexCardFooter>
            <Badge variant="secondary">AI 汇总 · 支持打印留念</Badge>
          </IndexCardFooter>
        </IndexCard>

        <IndexCard seed="unlinked-preview-3" hole>
          <IndexCardHeader>
            <IndexCardTitle className="flex items-center gap-2 font-hand text-base font-bold text-ink">
              <Link2 className="size-4 text-ink-you" />
              <span>在线请假与家校信箱</span>
            </IndexCardTitle>
          </IndexCardHeader>
          <IndexCardContent className="text-sm leading-relaxed text-ink-soft">
            查看五日方格纸周课表与临时调代课印章，一键提交请假条并跟踪审批状态，直接与班主任安心通信。
          </IndexCardContent>
          <IndexCardFooter>
            <Badge variant="secondary">多子女一键切换</Badge>
          </IndexCardFooter>
        </IndexCard>
      </div>
    </div>
  );
}

// -------------------- 共享班级通知回执 Hook 与确认组件 --------------------

export interface UseParentNoticeAckOptions {
  studentId: string;
  announcements: AnnouncementItem[];
  guardWrite: (actionLabel?: string) => boolean;
  onRefreshChildHub?: () => void;
  sharedAckedIds?: Record<string, boolean>;
  onMarkAckedIds?: (ids: string[]) => void;
}

export interface UseParentNoticeAckResult {
  ackedNoticeIds: Record<string, boolean>;
  ackingNoticeId: string | null;
  batchAckingNotices: boolean;
  unreadAnnouncements: AnnouncementItem[];
  isAnnouncementAcked: (ann: AnnouncementItem) => boolean;
  handleAckSingleNotice: (id: string) => Promise<void>;
  handleAckAllNotices: () => Promise<void>;
}

export function useParentNoticeAck({
  studentId,
  announcements,
  guardWrite,
  onRefreshChildHub,
  sharedAckedIds,
  onMarkAckedIds,
}: UseParentNoticeAckOptions): UseParentNoticeAckResult {
  const [localAckedIds, setLocalAckedIds] = useState<Record<string, boolean>>({});
  const [ackingNoticeId, setAckingNoticeId] = useState<string | null>(null);
  const [batchAckingNotices, setBatchAckingNotices] = useState(false);

  useEffect(() => {
    setLocalAckedIds({});
    setAckingNoticeId(null);
    setBatchAckingNotices(false);
  }, [studentId]);

  const ackedNoticeIds = useMemo(
    () => (sharedAckedIds ? { ...localAckedIds, ...sharedAckedIds } : localAckedIds),
    [localAckedIds, sharedAckedIds],
  );

  const isAnnouncementAcked = useCallback(
    (ann: AnnouncementItem) => Boolean(ann.acknowledgedByMe || ackedNoticeIds[ann.id]),
    [ackedNoticeIds],
  );

  const unreadAnnouncements = useMemo(
    () => announcements.filter((ann) => !isAnnouncementAcked(ann)),
    [announcements, isAnnouncementAcked],
  );

  const markIdsAcked = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      setLocalAckedIds((prev) => {
        const next = { ...prev };
        for (const id of ids) next[id] = true;
        return next;
      });
      onMarkAckedIds?.(ids);
    },
    [onMarkAckedIds],
  );

  const handleAckSingleNotice = useCallback(
    async (id: string) => {
      if (!guardWrite("确认班级通知已读回执")) return;
      setAckingNoticeId(id);
      try {
        await acknowledgeAnnouncement(id);
        markIdsAcked([id]);
        toast.success("已提交通知已读回执");
        onRefreshChildHub?.();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "提交回执失败");
      } finally {
        setAckingNoticeId(null);
      }
    },
    [guardWrite, markIdsAcked, onRefreshChildHub],
  );

  const handleAckAllNotices = useCallback(async () => {
    if (unreadAnnouncements.length === 0) return;
    if (!guardWrite("一键确认全部通知已读回执")) return;
    setBatchAckingNotices(true);
    try {
      const results = await Promise.allSettled(
        unreadAnnouncements.map(async (ann) => {
          await acknowledgeAnnouncement(ann.id);
          return ann.id;
        }),
      );
      const succeededIds = results
        .filter((r): r is PromiseFulfilledResult<string> => r.status === "fulfilled")
        .map((r) => r.value);
      const failedCount = results.length - succeededIds.length;
      if (succeededIds.length > 0) {
        markIdsAcked(succeededIds);
        onRefreshChildHub?.();
      }
      if (failedCount === 0) {
        toast.success(`已一次性确认 ${succeededIds.length} 条通知回执`);
      } else if (succeededIds.length > 0) {
        toast.warning(`已确认 ${succeededIds.length} 条通知，另有 ${failedCount} 条失败，请稍后重试`);
      } else {
        toast.error("批量提交回执失败，请稍后重试");
      }
    } finally {
      setBatchAckingNotices(false);
    }
  }, [guardWrite, markIdsAcked, onRefreshChildHub, unreadAnnouncements]);

  return {
    ackedNoticeIds,
    ackingNoticeId,
    batchAckingNotices,
    unreadAnnouncements,
    isAnnouncementAcked,
    handleAckSingleNotice,
    handleAckAllNotices,
  };
}

export interface ParentNoticeAckCardListProps {
  items: AnnouncementItem[];
  variant: "compact" | "full";
  isAcked: (ann: AnnouncementItem) => boolean;
  ackingNoticeId: string | null;
  batchAckingNotices: boolean;
  onAckSingle: (id: string) => void | Promise<void>;
  ackTestIdPrefix?: string;
  highlightedNoticeId?: string | null;
  onItemRef?: (id: string, el: HTMLDivElement | null) => void;
  renderExtraFooter?: (ann: AnnouncementItem) => ReactNode;
  studentUserId?: string;
  onFormSubmitted?: () => void;
}

export function ParentNoticeAckCardList({
  items,
  variant,
  isAcked,
  ackingNoticeId,
  batchAckingNotices,
  onAckSingle,
  ackTestIdPrefix = "parent-notice-ack",
  highlightedNoticeId,
  onItemRef,
  renderExtraFooter,
  studentUserId,
  onFormSubmitted,
}: ParentNoticeAckCardListProps) {
  const isCompact = variant === "compact";

  return (
    <div className={isCompact ? "space-y-2.5" : "space-y-3"}>
      {items.map((ann) => {
        const acked = isAcked(ann);
        const isHighlighted = highlightedNoticeId === ann.id;
        const isSubmittingThis = ackingNoticeId === ann.id;

        return (
          <div
            key={ann.id}
            ref={(el) => onItemRef?.(ann.id, el)}
            data-announcement-id={ann.id}
            data-highlighted={isHighlighted ? "true" : undefined}
            className={
              isHighlighted
                ? "rounded-sm ring-2 ring-marker ring-offset-2 ring-offset-paper"
                : undefined
            }
          >
            <Paper
              stock="slip"
              seed={`${variant}-notice-${ann.id}`}
              className={isCompact ? "space-y-1.5 p-3" : "space-y-2 p-4"}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {ann.isPinned ? (
                      <Badge
                        variant="default"
                        className={isCompact ? "gap-0.5 px-1.5 py-0 text-xs" : "gap-1"}
                      >
                        <Pin className="size-3" />
                        <span>置顶</span>
                      </Badge>
                    ) : null}
                    <h4
                      className={
                        isCompact
                          ? "truncate font-hand text-sm font-bold text-ink"
                          : "font-hand text-base font-bold text-ink"
                      }
                    >
                      {ann.titleZh}
                    </h4>
                  </div>
                  <p
                    className={
                      isCompact
                        ? "line-clamp-2 text-xs leading-relaxed text-ink-soft"
                        : "text-sm leading-relaxed text-ink-soft"
                    }
                  >
                    {ann.bodyZh}
                  </p>
                  <p className="text-xs text-ink-muted">
                    {isCompact
                      ? formatParentDate(ann.publishedAt)
                      : `发布时间：${formatParentDate(ann.publishedAt)}`}
                  </p>
                </div>

                <div className="shrink-0 print:hidden">
                  {acked ? (
                    <Badge variant="secondary" className="gap-1">
                      <CheckCircle2 className="size-3.5 text-green" />
                      <span>已确认回执</span>
                    </Badge>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant={isCompact ? "outline" : "default"}
                      className={isCompact ? "h-7 shrink-0 px-2 text-xs" : undefined}
                      data-testid={`${ackTestIdPrefix}-${ann.id}`}
                      disabled={isSubmittingThis || batchAckingNotices}
                      onClick={() => void onAckSingle(ann.id)}
                    >
                      <CheckCircle2 className={isCompact ? "size-3.5 text-green" : "size-3.5"} />
                      <span>
                        {isSubmittingThis
                          ? "提交中"
                          : isCompact
                            ? "确认已读"
                            : "确认已读回执"}
                      </span>
                    </Button>
                  )}
                </div>
              </div>
              {ann.form ? (
                <div className="pt-1 print:hidden">
                  <AnnouncementFormCard
                    announcementId={ann.id}
                    form={ann.form}
                    studentUserId={studentUserId}
                    onSubmitted={() => onFormSubmitted?.()}
                  />
                </div>
              ) : null}
              {renderExtraFooter ? renderExtraFooter(ann) : null}
            </Paper>
          </div>
        );
      })}
    </div>
  );
}

// -------------------- 亲子关系编辑与解绑弹窗 --------------------

export interface ManageChildRelationshipDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  child: LinkedChildSummary | null;
  onUpdated?: (studentId: string, relationship: "mother" | "father" | "guardian") => void;
  onUnlinked?: (studentId: string) => void;
}

export function ManageChildRelationshipDialog({
  open,
  onOpenChange,
  child,
  onUpdated,
  onUnlinked,
}: ManageChildRelationshipDialogProps) {
  const { isSandbox, guardWrite } = useParentSandboxWriteGuard();
  const [relationship, setRelationship] = useState<"mother" | "father" | "guardian">("guardian");
  const [saving, setSaving] = useState(false);
  const [unlinkConfirmOpen, setUnlinkConfirmOpen] = useState(false);
  const [unlinking, setUnlinking] = useState(false);

  useEffect(() => {
    if (!child) return;
    const normalized =
      child.relationship === "mother" || child.relationship === "father"
        ? child.relationship
        : "guardian";
    setRelationship(normalized);
  }, [child, open]);

  if (!child) return null;

  const handleSave = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!guardWrite("修改亲子关系")) return;
    setSaving(true);
    try {
      await updateParentChildRelationship(child.studentId, relationship);
      toast.success(`已将与「${child.displayName}」的亲子关系更新为「${relationshipLabel(relationship)}」`);
      onOpenChange(false);
      onUpdated?.(child.studentId, relationship);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "修改亲子关系失败，请稍后重试");
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmUnlink = async () => {
    if (!guardWrite("解绑子女账号")) {
      setUnlinkConfirmOpen(false);
      return;
    }
    setUnlinking(true);
    try {
      await unlinkParentChild(child.studentId);
      toast.success(`已解除与「${child.displayName}」的账号绑定`);
      setUnlinkConfirmOpen(false);
      onOpenChange(false);
      onUnlinked?.(child.studentId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "解绑失败，请稍后重试");
    } finally {
      setUnlinking(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className="sm:max-w-md"
          data-testid="parent-manage-child-dialog"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 font-hand text-xl">
              <Settings2 className="size-5 text-ink-you" />
              <span>管理亲子关系 · {child.displayName}</span>
            </DialogTitle>
            <DialogDescription>
              可更新您与 {child.displayName}（{child.className || "已关联学生"}）的称谓关系，或在误绑/毕业后安全解除关联。
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="manage-child-relationship-select">您与孩子的关系</Label>
              <Select
                value={relationship}
                onValueChange={(v) => setRelationship(v as "mother" | "father" | "guardian")}
              >
                <SelectTrigger
                  id="manage-child-relationship-select"
                  data-testid="manage-child-relationship-select"
                >
                  <SelectValue placeholder="选择亲子关系" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="mother">妈妈</SelectItem>
                  <SelectItem value="father">爸爸</SelectItem>
                  <SelectItem value="guardian">监护人</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {isSandbox ? (
              <div className="flex items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2 text-xs text-ink-muted">
                <Lock className="size-3.5 shrink-0" />
                <span>当前处于只读沙盒模式，修改关系与解绑写操作将被安全拦截。</span>
              </div>
            ) : null}

            <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <p className="text-xs font-bold text-ink">解除亲子绑定</p>
                  <p className="text-xs text-ink-muted">
                    解绑后将不再显示该子女的伴学记录，可随时凭新关联码重新绑定。
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="border-red/40 text-red hover:bg-red/10"
                  data-testid="manage-child-unlink-trigger"
                  disabled={saving || unlinking}
                  onClick={() => {
                    if (!guardWrite("解绑子女账号")) return;
                    setUnlinkConfirmOpen(true);
                  }}
                >
                  <Unlink2 className="size-3.5" />
                  <span>解绑子女</span>
                </Button>
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button
                type="submit"
                disabled={saving || unlinking}
                data-testid="manage-child-save-btn"
              >
                <span>{saving ? "保存中..." : "保存关系"}</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={unlinkConfirmOpen} onOpenChange={setUnlinkConfirmOpen}>
        <AlertDialogContent data-testid="parent-unlink-confirm-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle className="font-hand text-xl">
              确认解除与「{child.displayName}」的绑定？
            </AlertDialogTitle>
            <AlertDialogDescription>
              解绑后您将无法继续查看 {child.displayName} 的课表、周报与家校消息；孩子的学校学习数据不受任何影响，日后可通过新关联码重新关联。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={unlinking}>取消</AlertDialogCancel>
            <AlertDialogAction
              data-testid="parent-unlink-confirm-btn"
              disabled={unlinking}
              onClick={(e) => {
                e.preventDefault();
                void handleConfirmUnlink();
              }}
            >
              {unlinking ? "正在解绑..." : "确认解绑"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

// -------------------- 按需只读教材参考抽屉 --------------------

export interface ParentReadonlyTextbooksDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeChild: LinkedChildSummary;
  subjectHint?: string | null;
}

export function ParentReadonlyTextbooksDrawer({
  open,
  onOpenChange,
  activeChild,
  subjectHint,
}: ParentReadonlyTextbooksDrawerProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="parent-readonly-textbooks-drawer"
        data-layout-mode="workspace"
        className="flex h-[92vh] max-h-[92vh] w-full max-w-[min(96vw,1280px)] flex-col gap-0 overflow-hidden bg-paper p-0 sm:max-w-[min(96vw,1280px)] max-sm:h-[94dvh] max-sm:max-h-[94dvh]"
      >
        <DialogHeader className="border-b border-line-soft px-5 py-4">
          <DialogTitle className="flex items-center gap-2 font-hand text-xl text-ink">
            <BookOpen className="size-5 text-ink-you" />
            <span>
              课本原文只读参考 · {activeChild.displayName}
              {subjectHint ? `（${subjectHint}）` : ""}
            </span>
          </DialogTitle>
          <DialogDescription className="text-xs text-ink-muted">
            按需核对孩子当前学科教材目录与课本原文，看完关闭即回到伴学手账。
          </DialogDescription>
        </DialogHeader>
        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          {open ? (
            <Suspense fallback={<ParentSectionSkeleton rows={2} />}>
              <LazyParentTextbooksView activeChild={activeChild} />
            </Suspense>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
