import { useEffect, useState } from "react";
import { Lock, School, Ticket as TicketIcon } from "lucide-react";
import type {
  AgentResultCard,
  AgentResultCardAction,
  ClassroomHighlightItem,
  ParentEncouragementItem,
  StudentTimetableSlot,
} from "@shared/types";
import { joinClassByCode } from "@/api";
import { hasWorkspaceActionContextPayload } from "@/lib/agent-store";
import { normalizeTabAliasForRole } from "@/lib/notification-router";
import { openGlobalAssistant } from "@/features/agent/GlobalAssistantContext";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";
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
import { toast } from "@/components/ui/sonner";

export type StudentTabId =
  | "overview"
  | "assignments"
  | "mistakes"
  | "knowledge-graph"
  | "textbooks"
  | "schedule";

export type StudentScheduleSection = "timetable" | "announcements" | "encouragements";

export interface StudentScheduleSectionFocus {
  section: StudentScheduleSection;
  nonce: number;
}

export interface MistakeNavigationFilter {
  subject?: string;
  knowledgePoint?: string;
  nodeId?: string;
  textbookId?: string;
  chapterId?: string;
  chapterTitle?: string;
}

export interface TextbookFocusTarget {
  textbookId?: string | null;
  chapterId?: string | null;
  pageNumber?: number | null;
  entityLabel?: string;
}

const VALID_STUDENT_TABS: ReadonlySet<string> = new Set<StudentTabId>([
  "overview",
  "assignments",
  "mistakes",
  "knowledge-graph",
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
  const rawTabLower = rawTab.toLowerCase();
  if (rawTabLower === "tutor" || rawTabLower === "ai-tutor") {
    const sessionId =
      typeof payload.sessionId === "string" && payload.sessionId.trim()
        ? payload.sessionId.trim()
        : undefined;
    const prompt =
      typeof payload.prompt === "string" && payload.prompt.trim()
        ? payload.prompt.trim()
        : undefined;
    const subject =
      typeof payload.subject === "string" && payload.subject.trim()
        ? payload.subject.trim()
        : undefined;
    const knowledgePoint =
      typeof payload.knowledgePoint === "string" && payload.knowledgePoint.trim()
        ? payload.knowledgePoint.trim()
        : undefined;
    openGlobalAssistant({
      mode: "socratic",
      sessionId,
      tutorContext:
        subject || knowledgePoint
          ? {
              subject,
              knowledgePoint,
              prompt,
            }
          : undefined,
      prompt,
      autoSend: false,
    });
    return true;
  }
  const normalizedTab = normalizeTabAliasForRole("student", rawTab);
  const assignmentId =
    typeof payload.assignmentId === "string" ? payload.assignmentId.trim() : "";
  if (
    normalizedTab === "assignments" &&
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
  if (onNavigateTab && VALID_STUDENT_TABS.has(normalizedTab)) {
    onNavigateTab(normalizedTab as StudentTabId);
    return true;
  }
  return false;
}

export interface TutorLaunchContext {
  sessionId?: string;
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

export const STUDENT_FOCUS_MODE_STORAGE_KEY = "trieduos:student-focus-mode";
export const STUDENT_FOCUS_MODE_EVENT = "trieduos:student-focus-mode";

export function readStudentFocusMode(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(STUDENT_FOCUS_MODE_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeStudentFocusMode(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STUDENT_FOCUS_MODE_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // 忽略隐私模式下 localStorage 写入失败
  }
  try {
    window.dispatchEvent(
      new CustomEvent<{ enabled: boolean }>(STUDENT_FOCUS_MODE_EVENT, {
        detail: { enabled },
      }),
    );
  } catch {
    // 忽略非浏览器测试环境中 CustomEvent 不可用
  }
}

export type TimetableWeekdayKey = "Sun" | "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat";

export const TIMETABLE_WEEKDAY_KEYS: readonly TimetableWeekdayKey[] = [
  "Sun",
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
] as const;

export const TIMETABLE_WEEKDAY_LABELS: Record<TimetableWeekdayKey, string> = {
  Mon: "周一",
  Tue: "周二",
  Wed: "周三",
  Thu: "周四",
  Fri: "周五",
  Sat: "周六",
  Sun: "周日",
};

export type TimetableSlotPhase = "ongoing" | "next" | "upcoming" | "finished" | "other_day";

export interface TimetableSlotLiveMeta {
  phase: TimetableSlotPhase;
  label?: string;
  detail?: string;
  progressPercent?: number;
  remainingMinutes?: number;
  minutesUntilStart?: number;
}

export interface EvaluatedTimetableSchedule {
  todayKey: TimetableWeekdayKey;
  todayLabel: string;
  isWeekend: boolean;
  todaySlots: StudentTimetableSlot[];
  mondayPreviewSlots: StudentTimetableSlot[];
  ongoingSlot: StudentTimetableSlot | null;
  nextSlot: StudentTimetableSlot | null;
  slotStatusMap: Map<string, TimetableSlotLiveMeta>;
}

export function parseTimeToMinutes(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = value.trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (
    !Number.isFinite(hours) ||
    !Number.isFinite(minutes) ||
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59
  ) {
    return null;
  }
  return hours * 60 + minutes;
}

function formatDurationMinutesZh(totalMinutes: number): string {
  const mins = Math.max(1, Math.round(totalMinutes));
  if (mins < 60) return `${mins} 分钟`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
}

export function evaluateTimetableSchedule(
  slots: StudentTimetableSlot[],
  now: Date = new Date(),
): EvaluatedTimetableSchedule {
  const todayKey = TIMETABLE_WEEKDAY_KEYS[now.getDay()] ?? "Mon";
  const todayLabel = TIMETABLE_WEEKDAY_LABELS[todayKey];
  const isWeekend = todayKey === "Sat" || todayKey === "Sun";
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  const sortByStart = (list: StudentTimetableSlot[]) =>
    [...list].sort((a, b) => {
      const aMin = parseTimeToMinutes(a.startTime);
      const bMin = parseTimeToMinutes(b.startTime);
      if (aMin !== null && bMin !== null && aMin !== bMin) return aMin - bMin;
      return a.startTime.localeCompare(b.startTime);
    });

  const todaySlots = sortByStart(slots.filter((s) => s.dayOfWeek === todayKey));
  const mondayPreviewSlots = sortByStart(slots.filter((s) => s.dayOfWeek === "Mon"));
  const slotStatusMap = new Map<string, TimetableSlotLiveMeta>();

  let ongoingSlot: StudentTimetableSlot | null = null;
  let nextSlot: StudentTimetableSlot | null = null;

  for (const slot of slots) {
    if (slot.dayOfWeek !== todayKey) {
      slotStatusMap.set(slot.id, { phase: "other_day" });
    }
  }

  for (const slot of todaySlots) {
    const isCancelled = slot.overrideType === "cancelled" || Boolean(slot.isCancelled);
    const startMin = parseTimeToMinutes(slot.startTime);
    const endMin = parseTimeToMinutes(slot.endTime);

    if (isCancelled || startMin === null || endMin === null || endMin <= startMin) {
      slotStatusMap.set(slot.id, { phase: "other_day" });
      continue;
    }

    if (nowMinutes >= startMin && nowMinutes < endMin) {
      const remainingMinutes = Math.max(1, endMin - nowMinutes);
      const duration = Math.max(1, endMin - startMin);
      const progressPercent = Math.min(
        100,
        Math.max(0, Math.round(((nowMinutes - startMin) / duration) * 100)),
      );
      if (!ongoingSlot) {
        ongoingSlot = slot;
      }
      slotStatusMap.set(slot.id, {
        phase: "ongoing",
        label: "正在上课",
        detail: `距下课还有 ${formatDurationMinutesZh(remainingMinutes)}`,
        progressPercent,
        remainingMinutes,
      });
    } else if (nowMinutes < startMin) {
      const minutesUntilStart = startMin - nowMinutes;
      if (!nextSlot) {
        nextSlot = slot;
        slotStatusMap.set(slot.id, {
          phase: "next",
          label: "下一节",
          detail: `${formatDurationMinutesZh(minutesUntilStart)}后开始`,
          minutesUntilStart,
        });
      } else {
        slotStatusMap.set(slot.id, {
          phase: "upcoming",
          detail: `${formatDurationMinutesZh(minutesUntilStart)}后开始`,
          minutesUntilStart,
        });
      }
    } else {
      slotStatusMap.set(slot.id, {
        phase: "finished",
        label: "已结束",
      });
    }
  }

  return {
    todayKey,
    todayLabel,
    isWeekend,
    todaySlots,
    mondayPreviewSlots,
    ongoingSlot,
    nextSlot,
    slotStatusMap,
  };
}

/**
 * 基于当前实时课表状态计算学习书桌「今日课表摘要」展示窗口（默认最多 4 节）：
 * - 当日总节数不超过 maxVisible 时完整返回；
 * - 存在正在上课或下一节时，以其所在索引为锚点向后展示，尾部不足时向前补齐；
 * - 当日课程全部结束后，展示最后 maxVisible 节。
 */
export function selectTodayTimetableWindow(
  schedule: Pick<EvaluatedTimetableSchedule, "todaySlots" | "ongoingSlot" | "nextSlot">,
  maxVisible = 4,
): StudentTimetableSlot[] {
  const { todaySlots, ongoingSlot, nextSlot } = schedule;
  const limit = Math.max(1, Math.floor(maxVisible));
  if (todaySlots.length <= limit) {
    return todaySlots;
  }

  const anchorSlot = ongoingSlot ?? nextSlot;
  if (!anchorSlot) {
    return todaySlots.slice(-limit);
  }

  const anchorIndex = todaySlots.findIndex((slot) => slot.id === anchorSlot.id);
  if (anchorIndex === -1) {
    return todaySlots.slice(-limit);
  }

  const maxStart = Math.max(0, todaySlots.length - limit);
  const startIndex = Math.min(anchorIndex, maxStart);
  return todaySlots.slice(startIndex, startIndex + limit);
}

/** 按分钟边界平滑刷新当前本地时间，避免每秒高频重渲染 */
export function useMinuteClock(): Date {
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    if (typeof window === "undefined") return;
    let intervalId: number | null = null;
    const msUntilNextMinute = Math.max(1000, 60_000 - (Date.now() % 60_000));
    const timeoutId = window.setTimeout(() => {
      setNow(new Date());
      intervalId = window.setInterval(() => {
        setNow(new Date());
      }, 60_000);
    }, msUntilNextMinute);

    return () => {
      window.clearTimeout(timeoutId);
      if (intervalId !== null) {
        window.clearInterval(intervalId);
      }
    };
  }, []);

  return now;
}

export interface JoinClassDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onJoined?: () => void;
  initialCode?: string | null;
}

export function JoinClassDialog({
  open,
  onOpenChange,
  onJoined,
  initialCode,
}: JoinClassDialogProps) {
  const { isSandbox, guardWrite } = useRoleSandboxWriteGuard("学生");
  const [inviteCode, setInviteCode] = useState(() => (initialCode ?? "").trim().toUpperCase());
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      const normalized = (initialCode ?? "").trim().toUpperCase();
      if (normalized) {
        setInviteCode(normalized);
      }
    } else {
      setInviteCode("");
    }
  }, [open, initialCode]);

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
      <DialogContent className="sm:max-w-md" data-testid="student-join-class-dialog">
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
