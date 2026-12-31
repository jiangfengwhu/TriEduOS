import type { SchoolClassSummary } from "@shared/types";

/**
 * 与后端 server/internal/repository/class_access_scope.go 对齐的班级角色枚举。
 */
export type ClassRole = "admin" | "homeroom" | "subject_teacher" | "assistant" | "substitute";

/**
 * 与后端 ClassAction 枚举严格对齐的班级操作能力矩阵。
 */
export type ClassAction =
  | "read"
  | "assignment_read"
  | "attendance"
  | "behavior"
  | "communicate"
  | "notify"
  | "announcement_manage"
  | "timetable_write"
  | "lifecycle_manage";

export type TeacherPanelAccessLevel = "full" | "readonly" | "restricted";

export interface TeacherPanelAccessInfo {
  level: TeacherPanelAccessLevel;
  statusTag?: string;
  statusTone?: "readonly" | "restricted";
  reason?: string;
}

const ROLE_ACTIONS: Record<ClassRole, ReadonlySet<ClassAction>> = {
  admin: new Set<ClassAction>([
    "read",
    "assignment_read",
    "attendance",
    "behavior",
    "communicate",
    "notify",
    "announcement_manage",
    "timetable_write",
    "lifecycle_manage",
  ]),
  homeroom: new Set<ClassAction>([
    "read",
    "assignment_read",
    "attendance",
    "behavior",
    "communicate",
    "notify",
    "announcement_manage",
    "timetable_write",
    "lifecycle_manage",
  ]),
  subject_teacher: new Set<ClassAction>([
    "read",
    "assignment_read",
    "attendance",
    "behavior",
    "communicate",
    "notify",
    "announcement_manage",
    "timetable_write",
  ]),
  assistant: new Set<ClassAction>([
    "read",
    "assignment_read",
    "attendance",
    "behavior",
    "communicate",
    "notify",
  ]),
  substitute: new Set<ClassAction>(["read", "assignment_read", "attendance", "behavior"]),
};

/**
 * 与后端 CanClassRolePerform 对齐的前端 fail-closed 权限矩阵判定。
 * 未知或空角色一律返回 false。
 */
export function canClassRolePerform(role: string | null | undefined, action: ClassAction): boolean {
  const normalized = (role ?? "").trim() as ClassRole;
  const allowed = ROLE_ACTIONS[normalized];
  if (!allowed) return false;
  return allowed.has(action);
}

export function isSubstituteClassRole(role: string | null | undefined): boolean {
  return (role ?? "").trim() === "substitute";
}

export interface GroupedTeacherClasses {
  teachingClasses: SchoolClassSummary[];
  substituteClasses: SchoolClassSummary[];
}

/**
 * 将教师班级列表按 myRole === "substitute" 拆分为「我的任教班级」与「今日代课」两组，
 * 保持各自内部原始排序不变。
 */
export function groupTeacherClassesByRole(classes: SchoolClassSummary[]): GroupedTeacherClasses {
  const teachingClasses: SchoolClassSummary[] = [];
  const substituteClasses: SchoolClassSummary[] = [];
  for (const cls of classes) {
    if (isSubstituteClassRole(cls.myRole)) {
      substituteClasses.push(cls);
    } else {
      teachingClasses.push(cls);
    }
  }
  return { teachingClasses, substituteClasses };
}

/**
 * 根据当前选中班级的 myRole 解析教师工作台各面板的访问边界与侧栏状态标注。
 * 非代课角色（或未选择班级）均返回 full，保持原有体验无侵入。
 */
export function getTeacherTabAccessForClassRole(
  role: SchoolClassSummary["myRole"] | string | null | undefined,
  tabId: string,
): TeacherPanelAccessInfo {
  if (!isSubstituteClassRole(role)) {
    return { level: "full" };
  }

  switch (tabId) {
    case "gradebook":
      return {
        level: "restricted",
        statusTag: "受限",
        statusTone: "restricted",
        reason: "当日代课临时授信不包含成绩册查看与录入权限，请切回您的常规任教班级后操作。",
      };
    case "messages":
      return {
        level: "restricted",
        statusTag: "受限",
        statusTone: "restricted",
        reason: "当日代课临时授信不包含班级公告发布与家校群发权限，以免误向代课班家长发送通知。",
      };
    case "lesson-prep":
      return {
        level: "restricted",
        statusTag: "受限",
        statusTone: "restricted",
        reason: "当日代课暂不开放该班教案与教材编辑，请通过「今日交接包」查看原任教师备课教案。",
      };
    case "assignments":
      return {
        level: "readonly",
        statusTag: "只读",
        statusTone: "readonly",
        reason: "当前为代课只读模式，仅展示已发布作业题干与截止时间，隐藏草稿、标准答案及红笔批改入口。",
      };
    case "classes":
      return {
        level: "readonly",
        statusTag: "只读",
        statusTone: "readonly",
        reason: "当前为代课只读花名册视图，可用于课堂查人与点名核对。",
      };
    default:
      return { level: "full" };
  }
}

const SUBSTITUTE_BLOCKED_COMMANDS = new Set<string>([
  "action-upload-textbook",
  "action-create-assignment",
  "action-create-announcement",
  "action-send-parent-message",
  "action-create-lesson-plan",
  "action-open-gradebook",
  "action-timetable-slot",
  "action-pending-leaves",
  "action-create-study-group",
  "action-agent-workflows",
]);

/**
 * 判断 ⌘K 快捷指令在当前班级角色下是否允许展示与执行。
 */
export function isTeacherCommandAllowedForClassRole(
  role: SchoolClassSummary["myRole"] | string | null | undefined,
  commandId: string,
): boolean {
  if (!isSubstituteClassRole(role)) return true;
  return !SUBSTITUTE_BLOCKED_COMMANDS.has(commandId);
}

export const RESTRICTED_TAB_DISPLAY_NAMES: Record<string, string> = {
  gradebook: "教务成绩册",
  messages: "家校书信与班级公告",
  "lesson-prep": "活页备课与教材编辑",
};
