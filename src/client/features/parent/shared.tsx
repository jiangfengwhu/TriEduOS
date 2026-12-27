import { useCallback, useState } from "react";
import { HeartHandshake, Link2, Lock, Sparkles, UserPlus } from "lucide-react";
import type {
  AgentPendingActionItem,
  AgentResultCard,
  AgentResultCardAction,
} from "@shared/types";
import { redeemParentLinkCode } from "@/api";
import { useIsSandbox } from "@/core";
import { normalizeDateKey } from "@/lib/parent-hub";
import { InlineContextualAgentBar } from "@/features/agent/InlineContextualAgentBar";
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

export type ParentTabId = "overview" | "weekly-report" | "timetable" | "messages";

export function handleParentAgentCardAction(
  _card: AgentResultCard,
  action: AgentResultCardAction,
  onNavigateTab?: (tab: ParentTabId) => void,
): boolean {
  if (action.kind !== "navigate" || !action.payload || typeof action.payload !== "object") {
    return false;
  }
  const rawTab = typeof action.payload.tab === "string" ? action.payload.tab.trim() : "";
  if (!rawTab || !onNavigateTab) {
    return false;
  }
  const { tab } = normalizeParentTab(rawTab);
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
 * 家长端路由规范化与 textbooks 深链安全降级守卫：
 * 当未启用家长教材权限或外部深链直达 `textbooks` 时，安全降级回伴学手账总览（overview），绝不落入空白页。
 */
export function normalizeParentTab(tab: string | null | undefined): NormalizedParentTabResult {
  const raw = (tab ?? "").trim().toLowerCase();
  if (raw === "textbooks") {
    return { tab: "overview", degradedFromTextbooks: true };
  }
  if (raw === "weekly-report" || raw === "weekly-reports" || raw === "reports") {
    return { tab: "weekly-report", degradedFromTextbooks: false };
  }
  if (raw === "timetable" || raw === "attendance" || raw === "schedule") {
    return { tab: "timetable", degradedFromTextbooks: false };
  }
  if (raw === "messages" || raw === "communication") {
    return { tab: "messages", degradedFromTextbooks: false };
  }
  return { tab: "overview", degradedFromTextbooks: false };
}

export function useParentSandboxWriteGuard() {
  const isSandbox = useIsSandbox();

  const guardWrite = useCallback(
    (actionLabel = "此操作"): boolean => {
      if (!isSandbox) return true;
      toast.warning(
        `当前处于 30 秒只读沙盒模式（SANDBOX_READ_ONLY），已拦截「${actionLabel}」。请登录正式家长账号后继续。`,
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
  userId = null,
  onNavigateTab,
  onRefreshWorkspace,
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

      {/* 未绑定孩子冷启动态下依然挂载嵌入式上下文 AI 助教条 */}
      <InlineContextualAgentBar
        role="parent"
        sectionLabel="家校伴学冷启动向导"
        activeTab={activeTab}
        contextSummary={`${schoolName} · ${parentName}（尚未关联孩子账号，可先咨询亲子绑定方式、温暖伴学指南或家校沟通话术）`}
        userId={userId}
        entities={[]}
        quickPrompts={PARENT_COLD_START_QUICK_PROMPTS}
        usePersistentAgent
        onCardAction={(card, action) => handleParentAgentCardAction(card, action, onNavigateTab)}
        onActionUpdated={(action) => {
          if (shouldRefreshOnParentActionUpdate(action)) {
            onRefreshWorkspace?.();
          }
        }}
      />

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
