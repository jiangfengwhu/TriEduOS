import { useMemo } from "react";
import { Lock, School, ShieldCheck } from "lucide-react";
import type {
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
      className="flex flex-wrap items-center gap-2.5 px-3.5 py-3 sm:gap-2.5 sm:px-3.5 sm:py-2"
    >
      <div className="order-1 flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto sm:flex-none">
        <div className="hidden shrink-0 items-center gap-1.5 text-xs font-bold text-ink md:flex">
          <School className="size-3.5 text-ink-you" />
          <span>当前授课班级</span>
        </div>
        {classes.length > 0 ? (
          <Select value={currentClass?.id ?? ""} onValueChange={onSelectClassId}>
            <SelectTrigger
              className="min-h-11 w-full min-w-0 flex-1 bg-slip text-sm *:data-[slot=select-value]:truncate sm:min-h-0 sm:h-8 sm:w-auto sm:flex-none sm:min-w-52 sm:max-w-xs sm:text-xs"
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
        <div className="order-2 flex w-full shrink-0 flex-wrap items-center gap-2 sm:order-3 sm:ml-auto sm:w-auto sm:gap-2">
          {extra}
        </div>
      ) : null}
    </Paper>
  );
}
