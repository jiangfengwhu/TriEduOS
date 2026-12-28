import { useCallback, useState } from "react";
import { Lock, School, Ticket as TicketIcon } from "lucide-react";
import type {
  AgentPendingActionItem,
  AgentResultCard,
  AgentResultCardAction,
  ClassroomHighlightItem,
  ParentEncouragementItem,
} from "@shared/types";
import { joinClassByCode } from "@/api";
import { useIsSandbox } from "@/core";
import { hasWorkspaceActionContextPayload } from "@/lib/agent-store";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";

export type StudentTabId =
  | "overview"
  | "assignments"
  | "mistakes"
  | "knowledge-graph"
  | "tutor"
  | "textbooks"
  | "schedule";

const VALID_STUDENT_TABS: ReadonlySet<string> = new Set<StudentTabId>([
  "overview",
  "assignments",
  "mistakes",
  "knowledge-graph",
  "tutor",
  "textbooks",
  "schedule",
]);

export function handleStudentAgentCardAction(
  _card: AgentResultCard,
  action: AgentResultCardAction,
  onNavigateTab?: (tab: StudentTabId) => void,
  onOpenAssignment?: (assignmentId: string) => void,
): boolean {
  if (action.kind !== "navigate" || !action.payload || typeof action.payload !== "object") {
    return false;
  }
  const payload = action.payload as Record<string, unknown>;
  const rawTab = typeof payload.tab === "string" ? payload.tab.trim() : "";
  const assignmentId =
    typeof payload.assignmentId === "string" ? payload.assignmentId.trim() : "";
  if (
    rawTab === "assignments" &&
    assignmentId &&
    onOpenAssignment &&
    !hasWorkspaceActionContextPayload(payload, ["assignmentId"])
  ) {
    onOpenAssignment(assignmentId);
    return true;
  }
  // 携带实体/错题/教材页码/子页签或草稿上下文时放行至统一桥接层
  if (hasWorkspaceActionContextPayload(payload)) {
    return false;
  }
  const normalizedTab = rawTab === "timetable" ? "schedule" : rawTab;
  if (onNavigateTab && VALID_STUDENT_TABS.has(normalizedTab)) {
    onNavigateTab(normalizedTab as StudentTabId);
    return true;
  }
  return false;
}

export function shouldRefreshOnStudentActionUpdate(action: AgentPendingActionItem): boolean {
  return action.status === "executed" || action.status === "confirmed";
}

export interface TutorLaunchContext {
  subject?: string;
  knowledgePoint?: string;
  mistakeId?: string | null;
  prompt?: string;
  sourceTab?: string;
  sourceLabel?: string;
  excerpt?: string;
  pageContext?: string;
}

export interface StudentNotificationFocus {
  targetEntityId: string | null;
  category?: string | null;
  nonce: number;
}

export interface EncouragementFocusResolution {
  mode: "highlight" | "encouragement" | "wall";
  itemId: string | null;
}

export const ENCOURAGEMENT_HIGHLIGHT_DURATION_MS = 2000;

export function resolveEncouragementFocusTarget(
  targetEntityId: string | null | undefined,
  highlights: ClassroomHighlightItem[],
  recentEncouragements: ParentEncouragementItem[],
): EncouragementFocusResolution {
  const normalized = (targetEntityId ?? "").trim();
  if (!normalized) {
    return { mode: "wall", itemId: null };
  }
  const matchedHighlight = highlights.find((h) => h.id === normalized);
  if (matchedHighlight) {
    return { mode: "highlight", itemId: matchedHighlight.id };
  }
  const matchedEnc = recentEncouragements.find(
    (e) => e.id === normalized || e.targetId === normalized,
  );
  if (matchedEnc) {
    return { mode: "encouragement", itemId: matchedEnc.id };
  }
  return { mode: "wall", itemId: null };
}

export function useStudentSandboxWriteGuard() {
  const isSandbox = useIsSandbox();

  const guardWrite = useCallback(
    (actionLabel = "此操作"): boolean => {
      if (!isSandbox) return true;
      toast.warning(
        `当前处于 30 秒只读体验模式，已拦截「${actionLabel}」。请登录正式学生账号后继续。`,
      );
      return false;
    },
    [isSandbox],
  );

  return { isSandbox, guardWrite };
}

export function formatShortDate(value?: string | null): string {
  if (!value) return "灵活安排";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value.slice(0, 16);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const h = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${m}-${day} ${h}:${min}`;
}

export function formatSecondsClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  return hrs > 0 ? `${String(hrs).padStart(2, "0")}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function masteryBandLabel(band: "mastered" | "developing" | "weak"): string {
  if (band === "mastered") return "已掌握";
  if (band === "developing") return "巩固中";
  return "待加强";
}

export function StudentSectionSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <Paper stock="paper" seed="student-skeleton-sheet" className="space-y-4 p-6">
      <Skeleton className="h-7 w-52" />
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

export interface JoinClassDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onJoined?: () => void;
}

export function JoinClassDialog({ open, onOpenChange, onJoined }: JoinClassDialogProps) {
  const { isSandbox, guardWrite } = useStudentSandboxWriteGuard();
  const [inviteCode, setInviteCode] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    const cleaned = inviteCode.trim().toUpperCase();
    if (!cleaned) {
      toast.error("请先输入老师发放的班级邀请码");
      return;
    }
    if (!guardWrite("加入班级")) return;

    setSubmitting(true);
    try {
      const res = await joinClassByCode(cleaned);
      toast.success(`已成功加入「${res.class.className}」`);
      setInviteCode("");
      onOpenChange(false);
      onJoined?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加入班级失败，请核对邀请码");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-hand text-xl">
            <School className="size-5 text-ink-you" />
            <span>凭邀请码加入班级</span>
          </DialogTitle>
          <DialogDescription>
            输入任课老师在课堂上公布的 6~8 位班级邀请码，即可同步班级作业、课表与公告。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="student-join-class-code">班级邀请码</Label>
            <Input
              id="student-join-class-code"
              value={inviteCode}
              onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
              placeholder="例如：MATH9A 或 8F2K9P"
              autoComplete="off"
              maxLength={24}
              disabled={submitting}
            />
          </div>

          {isSandbox ? (
            <div className="flex items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2 text-xs text-ink-muted">
              <Lock className="size-3.5 shrink-0" />
              <span>当前处于只读沙盒模式，加入班级写操作将在提交时被安全拦截。</span>
            </div>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" disabled={submitting}>
              <TicketIcon className="size-4" />
              <span>{submitting ? "正在验证..." : "确认加入班级"}</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
