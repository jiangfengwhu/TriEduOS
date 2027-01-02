import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  BookOpen,
  Check,
  CheckCircle2,
  HeartHandshake,
  Link2,
  Lock,
  Pin,
  Settings2,
  Sparkles,
  Unlink2,
  UserPlus,
  X,
} from "lucide-react";
import type {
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
import {
  hasWorkspaceActionContextPayload,
  type PendingEntityFocus,
} from "@/lib/agent-store";
import { formatShortMonthDayTime } from "@/lib/datetime";
import { normalizeDateKey } from "@/lib/parent-hub";
import {
  normalizeTabAliasForRole,
  type TabReachabilityOptions,
} from "@/lib/notification-router";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import {
  Dialog,
  DialogContent,
  DialogDescription,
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
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Seal } from "@/components/ui/seal";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import { useI18n } from "@/i18n/context";
import { AnnouncementFormCard } from "@/features/shared/AnnouncementFormCard";
import {
  useRoleSandboxWriteGuard,
  WorkbenchSectionSkeleton,
} from "@/features/shared/workbench-primitives";

const LazyParentTextbooksView = lazy(() =>
  import("./ParentTextbooksView").then((m) => ({ default: m.ParentTextbooksView })),
);

export type ParentTabId = "overview" | "weekly-report" | "timetable" | "messages";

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

export interface NormalizedParentTabResult {
  tab: ParentTabId;
}

/**
 * 家长端路由规范化：
 * - 统一复用 `normalizeTabAliasForRole("parent", ...)` 对齐旧别名（weekly-reports/reports/attendance/schedule/notices/communication/textbooks）；
 * - 历史 `textbooks` 深链统一映射至伴学手账总览（overview），并由工作台按需拉起宽幅只读教材弹窗。
 */
export function normalizeParentTab(
  tab: string | null | undefined,
  _options?: TabReachabilityOptions,
): NormalizedParentTabResult {
  const canonical = normalizeTabAliasForRole("parent", tab);
  if (
    canonical === "weekly-report" ||
    canonical === "timetable" ||
    canonical === "messages" ||
    canonical === "overview"
  ) {
    return { tab: canonical };
  }
  return { tab: "overview" };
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

export const PARENT_RELATIONSHIP_OPTIONS: ReadonlyArray<{
  value: "mother" | "father" | "guardian";
  label: string;
}> = [
  { value: "mother", label: "妈妈" },
  { value: "father", label: "爸爸" },
  { value: "guardian", label: "监护人" },
];

export interface InlineLinkChildFormProps {
  onLinked?: () => void;
  onCancel?: () => void;
  compact?: boolean;
  inputIdPrefix?: string;
  testId?: string;
}

/**
 * 主工作区原位「亲子关联码绑定」表单：
 * - 未绑定家长在引导页主工作区零弹窗直填提交；
 * - 已绑定家长添加二孩时在主工作区顶部原位展开卡片完成输入。
 */
export function InlineLinkChildForm({
  onLinked,
  onCancel,
  compact = false,
  inputIdPrefix = "parent-link",
  testId = "parent-inline-link-form",
}: InlineLinkChildFormProps) {
  const { isSandbox, guardWrite } = useRoleSandboxWriteGuard("家长");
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
      onLinked?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "关联失败，请核对邀请码是否有效");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      data-testid={testId}
      className={compact ? "space-y-3" : "space-y-4"}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-12 sm:items-end">
        <div className="space-y-1.5 sm:col-span-5">
          <Label htmlFor={`${inputIdPrefix}-code-input`}>亲子关联码</Label>
          <Input
            id={`${inputIdPrefix}-code-input`}
            data-testid={`${testId}-code-input`}
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="输入 6~8 位关联码，例如：FAM8K2P"
            maxLength={24}
            autoComplete="off"
            disabled={submitting}
          />
        </div>

        <div className="space-y-1.5 sm:col-span-4">
          <Label id={`${inputIdPrefix}-rel-label`}>您与孩子的称谓</Label>
          <div
            role="radiogroup"
            aria-labelledby={`${inputIdPrefix}-rel-label`}
            data-testid={`${testId}-relationship`}
            className="inline-flex w-full rounded-full border border-line-soft bg-paper-shade/60 p-0.5"
          >
            {PARENT_RELATIONSHIP_OPTIONS.map((opt) => {
              const selected = relationship === opt.value;
              return (
                <Button
                  key={opt.value}
                  type="button"
                  variant="ghost"
                  role="radio"
                  aria-checked={selected}
                  data-testid={`${testId}-rel-${opt.value}`}
                  disabled={submitting}
                  onClick={() => setRelationship(opt.value)}
                  className={`h-auto flex-1 rounded-full px-2.5 py-1.5 text-xs font-medium transition-colors ${
                    selected
                      ? "bg-ink text-paper shadow-xs"
                      : "text-ink-soft hover:text-ink"
                  }`}
                >
                  {opt.label}
                </Button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 sm:col-span-3">
          {onCancel ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={submitting}
              onClick={onCancel}
            >
              取消
            </Button>
          ) : null}
          <Button
            type="submit"
            size="sm"
            disabled={submitting}
            data-testid={`${testId}-submit`}
            className="min-h-9 flex-1 sm:min-h-0 sm:flex-initial"
          >
            <UserPlus className="size-4" />
            <span>{submitting ? "正在关联..." : "确认关联孩子"}</span>
          </Button>
        </div>
      </div>

      {isSandbox ? (
        <div className="flex items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2 text-xs text-ink-muted">
          <Lock className="size-3.5 shrink-0" />
          <span>当前处于只读沙盒模式，绑定写操作将在提交时被安全拦截。</span>
        </div>
      ) : null}
    </form>
  );
}

export interface ParentUnlinkedGuideProps {
  parentName: string;
  schoolName: string;
  onOpenLinkDialog?: () => void;
  activeTab?: ParentTabId;
  userId?: string | null;
  onNavigateTab?: (tab: ParentTabId) => void;
  onRefreshWorkspace?: () => void;
}

export const PARENT_UNLINKED_LINK_INPUT_ID_PREFIX = "parent-unlinked-link";
export const PARENT_UNLINKED_LINK_CODE_INPUT_ID = `${PARENT_UNLINKED_LINK_INPUT_ID_PREFIX}-code-input`;

export const PARENT_COLD_START_QUICK_PROMPTS = [
  "如何向班主任或孩子获取亲子关联码并完成绑定？",
  "绑定孩子前，家长伴学手账可以如何帮我建立低焦虑家庭对话？",
  "帮我起草一条向班主任咨询亲子关联码的礼貌家校沟通留言",
];

export function ParentUnlinkedGuide({
  parentName,
  schoolName,
  activeTab = "overview",
  onRefreshWorkspace,
}: ParentUnlinkedGuideProps) {
  const { locale } = useI18n();
  const isEn = locale === "en";
  return (
    <div
      className="flex flex-col gap-6"
      data-parent-unlinked-guide="true"
      data-parent-view={activeTab}
    >
      <Paper stock="paper" rules="none" seed="parent-unlinked-hero" className="p-6 sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2">
            <p className="text-sm text-ink-muted">{schoolName} · 家长陪伴台 · 温暖家校伴学手账</p>
            <h2 className="font-hand text-2xl font-bold text-ink sm:text-3xl">
              欢迎来到伴学书桌，{parentName}
            </h2>
            <p className="max-w-2xl text-sm leading-relaxed text-ink-soft">
              秉承低焦虑陪伴原则，我们不展示冷冰冰的班级排名。在下方输入班主任或孩子提供的关联码即可开启课堂闪光点、成长周报、五日周课表与家校沟通。
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Seal
              variant="scallop"
              text={isEn ? "HOME" : "家校"}
              tone="green"
              size={48}
              seed="parent-unlinked-seal"
              decorative
            />
            <Stamp
              text={isEn ? "WELCOME" : "欢迎"}
              shape="rect"
              ink="green"
              w={84}
              h={30}
              tilt={-2}
              seed="parent-unlinked-stamp"
            />
          </div>
        </div>

        {/* 主工作区原位嵌入亲子关联码与称谓表单（零弹窗直填提交） */}
        <div className="mt-6 rounded-sm border border-line-soft bg-paper-shade/35 p-4 sm:p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Link2 className="size-4 text-green" />
              <span className="font-hand text-base font-bold text-ink">输入关联码绑定孩子</span>
            </div>
            <Callout direction="left" tone="green" seed="parent-unlinked-callout">
              零弹窗一步开启温暖陪伴
            </Callout>
          </div>
          <InlineLinkChildForm
            onLinked={onRefreshWorkspace}
            inputIdPrefix={PARENT_UNLINKED_LINK_INPUT_ID_PREFIX}
            testId="parent-unlinked-inline-link-form"
          />
        </div>
      </Paper>

      {/* 周报预览示例卡 */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <IndexCard seed="unlinked-preview-1" rules="none" hole className="min-h-0 max-w-none pb-4">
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

        <IndexCard seed="unlinked-preview-2" rules="none" hole className="min-h-0 max-w-none pb-4">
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

        <IndexCard seed="unlinked-preview-3" rules="none" hole className="min-h-0 max-w-none pb-4">
          <IndexCardHeader>
            <IndexCardTitle className="flex items-center gap-2 font-hand text-base font-bold text-ink">
              <Link2 className="size-4 text-ink-you" />
              <span>在线请假与家校信箱</span>
            </IndexCardTitle>
          </IndexCardHeader>
          <IndexCardContent className="text-sm leading-relaxed text-ink-soft">
            查看五日周课表与临时调代课印章，一键提交请假条并跟踪审批状态，直接与班主任安心通信。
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
    <div
      className={
        isCompact
          ? items.length > 1
            ? "grid grid-cols-1 gap-3 md:grid-cols-2"
            : "grid grid-cols-1 gap-3"
          : "space-y-3"
      }
    >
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
                      ? formatShortMonthDayTime(ann.publishedAt, "近期")
                      : `发布时间：${formatShortMonthDayTime(ann.publishedAt, "近期")}`}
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

// -------------------- 亲子关系轻量 Popover（零文本输入、一键称谓切换、内联二次解绑） --------------------

export interface ManageChildRelationshipPopoverProps {
  child: LinkedChildSummary;
  onUpdated?: (studentId: string, relationship: "mother" | "father" | "guardian") => void;
  onUnlinked?: (studentId: string) => void;
  triggerClassName?: string;
}

export function ManageChildRelationshipPopover({
  child,
  onUpdated,
  onUnlinked,
  triggerClassName,
}: ManageChildRelationshipPopoverProps) {
  const { isSandbox, guardWrite } = useRoleSandboxWriteGuard("家长");
  const normalizedInitial: "mother" | "father" | "guardian" =
    child.relationship === "mother" || child.relationship === "father"
      ? child.relationship
      : "guardian";
  const [open, setOpen] = useState(false);
  const [relationship, setRelationship] = useState<"mother" | "father" | "guardian">(
    normalizedInitial,
  );
  const [saving, setSaving] = useState(false);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const [unlinking, setUnlinking] = useState(false);

  useEffect(() => {
    setRelationship(normalizedInitial);
    setConfirmUnlink(false);
  }, [child.studentId, normalizedInitial, open]);

  const handleSelectRelationship = async (nextRel: "mother" | "father" | "guardian") => {
    if (nextRel === relationship || saving || unlinking) return;
    if (!guardWrite("修改亲子关系")) return;
    setSaving(true);
    try {
      await updateParentChildRelationship(child.studentId, nextRel);
      setRelationship(nextRel);
      toast.success(`已将与「${child.displayName}」的亲子称谓更新为「${relationshipLabel(nextRel)}」`);
      onUpdated?.(child.studentId, nextRel);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "修改亲子关系失败，请稍后重试");
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmUnlink = async () => {
    if (!guardWrite("解绑子女账号")) {
      setConfirmUnlink(false);
      return;
    }
    setUnlinking(true);
    try {
      await unlinkParentChild(child.studentId);
      toast.success(`已解除与「${child.displayName}」的账号绑定`);
      setConfirmUnlink(false);
      setOpen(false);
      onUnlinked?.(child.studentId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "解绑失败，请稍后重试");
    } finally {
      setUnlinking(false);
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className={
            triggerClassName ??
            "min-h-9 shrink-0 whitespace-nowrap text-ink-muted hover:text-ink sm:min-h-0"
          }
          data-testid="parent-manage-child-button"
        >
          <Settings2 className="size-3.5" />
          <span>管理关系</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        seed={`manage-child-rel-${child.studentId}`}
        data-testid="parent-manage-child-popover"
        className="w-72 space-y-3 p-3.5"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate font-hand text-sm font-bold text-ink">
              管理亲子称谓 · {child.displayName}
            </p>
            <p className="truncate text-xs text-ink-muted">
              {child.className || "已关联学生"} · 点击即保存
            </p>
          </div>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-label="关闭管理关系菜单"
            className="h-6 w-6 p-0 text-ink-muted"
            onClick={() => setOpen(false)}
          >
            <X className="size-3.5" />
          </Button>
        </div>

        <div
          role="radiogroup"
          aria-label={`选择与 ${child.displayName} 的亲子称谓`}
          data-testid="manage-child-relationship-options"
          className="grid grid-cols-3 gap-1.5"
        >
          {PARENT_RELATIONSHIP_OPTIONS.map((opt) => {
            const selected = relationship === opt.value;
            return (
              <Button
                key={opt.value}
                type="button"
                size="sm"
                variant={selected ? "default" : "outline"}
                role="radio"
                aria-checked={selected}
                disabled={saving || unlinking}
                data-testid={`manage-child-rel-option-${opt.value}`}
                onClick={() => void handleSelectRelationship(opt.value)}
                className="h-8 gap-1 px-2 text-xs"
              >
                {selected ? <Check className="size-3" /> : null}
                <span>{opt.label}</span>
              </Button>
            );
          })}
        </div>

        {isSandbox ? (
          <div className="flex items-center gap-1.5 rounded-sm border border-line-soft bg-paper-shade/50 px-2.5 py-1.5 text-xs text-ink-muted">
            <Lock className="size-3 shrink-0" />
            <span>只读沙盒模式下修改与解绑将被安全拦截。</span>
          </div>
        ) : null}

        <div className="border-t border-line-soft pt-2.5">
          {confirmUnlink ? (
            <div
              className="space-y-2 rounded-sm border border-red/30 bg-paper-shade/40 p-2.5"
              data-testid="parent-unlink-inline-confirm"
            >
              <p className="text-xs leading-relaxed text-ink">
                确认解除与「{child.displayName}」的绑定？孩子学习数据不受影响，可凭新关联码重新绑定。
              </p>
              <div className="flex items-center justify-end gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={unlinking}
                  onClick={() => setConfirmUnlink(false)}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="destructive"
                  disabled={unlinking}
                  data-testid="parent-unlink-confirm-btn"
                  onClick={() => void handleConfirmUnlink()}
                >
                  {unlinking ? "解绑中..." : "确认解绑"}
                </Button>
              </div>
            </div>
          ) : (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="w-full justify-start text-xs text-red hover:bg-red/10 hover:text-red"
              data-testid="manage-child-unlink-trigger"
              disabled={saving || unlinking}
              onClick={() => {
                if (!guardWrite("解绑子女账号")) return;
                setConfirmUnlink(true);
              }}
            >
              <Unlink2 className="size-3.5" />
              <span>解除与 {child.displayName} 的绑定</span>
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

// -------------------- 按需只读教材参考抽屉 --------------------

export interface ParentReadonlyTextbooksDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeChild: LinkedChildSummary;
  subjectHint?: string | null;
  notificationFocus?: {
    targetEntityId: string | null;
    category?: string | null;
    nonce: number;
  } | null;
  onClearNotificationFocus?: () => void;
  pendingEntityFocus?: PendingEntityFocus | null;
  onClearEntityFocus?: () => void;
}

export function ParentReadonlyTextbooksDrawer({
  open,
  onOpenChange,
  activeChild,
  subjectHint,
  notificationFocus,
  onClearNotificationFocus,
  pendingEntityFocus,
  onClearEntityFocus,
}: ParentReadonlyTextbooksDrawerProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="parent-readonly-textbooks-drawer"
        data-layout-mode="workspace"
        className="flex h-[92vh] max-h-[92vh] w-full max-w-[min(96vw,1280px)] flex-col gap-0 overflow-hidden bg-paper p-0 sm:max-w-[min(96vw,1280px)] max-sm:h-[94dvh] max-sm:max-h-[94dvh]"
      >
        <DialogHeader className="border-b border-line-soft px-5 py-4 pe-14 sm:pe-16">
          <div className="flex flex-wrap items-center gap-2.5">
            <DialogTitle className="flex items-center gap-2 font-hand text-xl text-ink">
              <BookOpen className="size-5 shrink-0 text-ink-you" />
              <span>
                课本原文只读参考 · {activeChild.displayName}
                {subjectHint ? `（${subjectHint}）` : ""}
              </span>
            </DialogTitle>
            <Badge
              variant="secondary"
              className="shrink-0 gap-1"
              data-testid="parent-readonly-textbooks-badge"
            >
              <Lock className="size-3.5" />
              <span>只读伴学参考</span>
            </Badge>
          </div>
          <DialogDescription className="text-xs text-ink-muted">
            按需核对孩子当前学科教材目录与课本原文，看完关闭即回到伴学手账。
          </DialogDescription>
        </DialogHeader>
        <ScrollCueContainer
          direction="vertical"
          showScrollButtons={false}
          className="min-h-0 flex-1"
          viewportClassName="p-4 sm:p-5"
        >
          {open ? (
            <Suspense fallback={<WorkbenchSectionSkeleton rows={2} seed="parent-skeleton-sheet" />}>
              <LazyParentTextbooksView
                activeChild={activeChild}
                initialSubject={subjectHint}
                embedded={true}
                notificationFocus={notificationFocus}
                onClearNotificationFocus={onClearNotificationFocus}
                pendingEntityFocus={pendingEntityFocus}
                onClearEntityFocus={onClearEntityFocus}
              />
            </Suspense>
          ) : null}
        </ScrollCueContainer>
      </DialogContent>
    </Dialog>
  );
}
