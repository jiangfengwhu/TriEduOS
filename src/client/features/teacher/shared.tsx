import { useCallback, useMemo } from "react";
import { Lock, School, ShieldCheck } from "lucide-react";
import type {
  AgentPendingActionItem,
  AgentResultCard,
  AgentResultCardAction,
  SchoolClassSummary,
} from "@shared/types";
import { useIsSandbox } from "@/core";
import { hasWorkspaceActionContextPayload } from "@/lib/agent-store";
import {
  groupTeacherClassesByRole,
  isSubstituteClassRole,
} from "@/lib/class-role-capabilities";
import { Badge } from "@/components/ui/badge";
import { Paper } from "@/components/ui/paper";
import { Reveal } from "@/components/ui/reveal";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";

export type TeacherTabId =
  | "overview"
  | "classes"
  | "lesson-prep"
  | "assignments"
  | "gradebook"
  | "timetable"
  | "toolkit"
  | "messages"
  | "system";

const VALID_TEACHER_TABS: ReadonlySet<string> = new Set<TeacherTabId>([
  "overview",
  "classes",
  "lesson-prep",
  "assignments",
  "gradebook",
  "timetable",
  "toolkit",
  "messages",
  "system",
]);

export function handleTeacherAgentCardAction(
  _card: AgentResultCard,
  action: AgentResultCardAction,
  onNavigateTab?: (tab: TeacherTabId) => void,
  onOpenGradingForAssignment?: (assignmentId: string, classId?: string) => void,
): boolean {
  if (action.kind !== "navigate" || !action.payload || typeof action.payload !== "object") {
    return false;
  }
  const payload = action.payload as Record<string, unknown>;
  const rawTab = typeof payload.tab === "string" ? payload.tab.trim() : "";
  const assignmentId =
    typeof payload.assignmentId === "string" ? payload.assignmentId.trim() : "";
  const classId =
    typeof payload.classId === "string" ? payload.classId.trim() : undefined;

  if (
    (rawTab === "grading" || rawTab === "assignments") &&
    assignmentId &&
    onOpenGradingForAssignment &&
    !hasWorkspaceActionContextPayload(payload, ["assignmentId", "classId"])
  ) {
    onOpenGradingForAssignment(assignmentId, classId);
    return true;
  }
  // 携带班级/学生/教材页码/子页签/实体或草稿上下文时放行至统一桥接层
  if (hasWorkspaceActionContextPayload(payload)) {
    return false;
  }
  const normalizedTab = rawTab === "grading" ? "assignments" : rawTab;
  if (onNavigateTab && VALID_TEACHER_TABS.has(normalizedTab)) {
    onNavigateTab(normalizedTab as TeacherTabId);
    return true;
  }
  return false;
}

export function shouldRefreshOnAgentActionUpdate(action: AgentPendingActionItem): boolean {
  return action.status === "executed" || action.status === "confirmed";
}

export function useSandboxWriteGuard() {
  const isSandbox = useIsSandbox();

  const guardWrite = useCallback(
    (actionLabel = "此操作"): boolean => {
      if (!isSandbox) return true;
      toast.warning(`当前为 30 秒只读体验模式，已拦截「${actionLabel}」。请登录正式教师账号后继续。`);
      return false;
    },
    [isSandbox],
  );

  return { isSandbox, guardWrite };
}

export function formatShortDate(value?: string | null): string {
  if (!value) return "未设置";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value.slice(0, 16);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const h = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${m}-${day} ${h}:${min}`;
}

export function formatDateOnly(value?: string | null): string {
  if (!value) return new Date().toISOString().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value.slice(0, 10);
  return d.toISOString().slice(0, 10);
}

export function ClassContextBar({
  classes,
  selectedClassId,
  onSelectClassId,
  middle,
  extra,
}: {
  classes: SchoolClassSummary[];
  selectedClassId: string;
  onSelectClassId: (classId: string) => void;
  middle?: React.ReactNode;
  extra?: React.ReactNode;
}) {
  const isSandbox = useIsSandbox();
  const currentClass = classes.find((c) => c.id === selectedClassId) ?? classes[0];
  const isSubstituteClass = isSubstituteClassRole(currentClass?.myRole);
  const { teachingClasses, substituteClasses } = useMemo(
    () => groupTeacherClassesByRole(classes),
    [classes],
  );
  const hasBothGroups = teachingClasses.length > 0 && substituteClasses.length > 0;

  return (
    <Paper
      stock="slip"
      edge="cut"
      tilt={false}
      seed="teacher-class-context-bar"
      className="flex flex-wrap items-center gap-2 px-3 py-2 sm:gap-2.5 sm:px-3.5 sm:py-2"
    >
      <div className="order-1 flex min-w-0 flex-1 flex-wrap items-center gap-2 sm:flex-none">
        <div className="hidden shrink-0 items-center gap-1.5 text-xs font-bold text-ink md:flex">
          <School className="size-3.5 text-ink-you" />
          <span>当前授课班级</span>
        </div>
        {classes.length > 0 ? (
          <Select value={currentClass?.id ?? ""} onValueChange={onSelectClassId}>
            <SelectTrigger
              className="h-8 min-w-0 flex-1 text-xs sm:w-auto sm:flex-none sm:min-w-52 sm:max-w-xs"
              aria-label="切换当前授课班级"
              data-testid="class-context-select-trigger"
            >
              <SelectValue placeholder="选择班级" />
            </SelectTrigger>
            <SelectContent data-testid="class-context-select-content">
              {teachingClasses.length > 0 ? (
                <SelectGroup data-testid="class-group-teaching">
                  <SelectLabel>我的任教班级</SelectLabel>
                  {teachingClasses.map((cls) => (
                    <SelectItem key={cls.id} value={cls.id}>
                      {cls.className} · {cls.subject || "综合"}（{cls.studentCount}人）
                    </SelectItem>
                  ))}
                </SelectGroup>
              ) : null}
              {hasBothGroups ? <SelectSeparator /> : null}
              {substituteClasses.length > 0 ? (
                <SelectGroup data-testid="class-group-substitute">
                  <SelectLabel>今日代课</SelectLabel>
                  {substituteClasses.map((cls) => (
                    <SelectItem key={cls.id} value={cls.id}>
                      [代课] {cls.className} · {cls.subject || "综合"}（{cls.studentCount}人）
                    </SelectItem>
                  ))}
                </SelectGroup>
              ) : null}
            </SelectContent>
          </Select>
        ) : (
          <Badge variant="outline" className="shrink-0">暂无班级</Badge>
        )}
        {isSubstituteClass ? (
          <Badge
            variant="secondary"
            data-testid="substitute-class-badge"
            className="shrink-0 gap-1 border border-line-soft text-xs font-medium text-ink-you"
          >
            <ShieldCheck className="size-3.5 shrink-0" />
            <span>临时授信代课 · 仅课表考勤/课堂行为/交接包/作业只读</span>
          </Badge>
        ) : null}
        {isSandbox ? (
          <Badge variant="secondary" className="hidden shrink-0 gap-1 text-xs sm:inline-flex">
            <Lock className="size-3" />
            只读沙盒预览
          </Badge>
        ) : null}
      </div>
      {middle ? (
        <div className="order-3 flex w-full min-w-0 items-center sm:order-2 sm:w-auto">
          {middle}
        </div>
      ) : null}
      {extra ? (
        <div className="order-2 flex shrink-0 flex-wrap items-center gap-1.5 sm:order-3 sm:ml-auto sm:gap-2">
          {extra}
        </div>
      ) : null}
    </Paper>
  );
}

export function LooseleafSectionSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <Reveal effect="soak" threshold={0.01}>
      <Paper stock="paper" seed="teacher-skeleton-sheet" className="space-y-4 p-6">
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
    </Reveal>
  );
}
