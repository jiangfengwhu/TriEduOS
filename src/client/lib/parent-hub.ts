import type {
  AgentFocusedEntity,
  AttendanceItem,
  DayOfWeek,
  ParentChildAssignmentItem,
  ParentChildHubResponse,
  StudentTimetableSlot,
} from "../../shared/types";
import { formatLocalDateTime } from "./datetime";

const ORDERED_DAYS: DayOfWeek[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export const VALID_PARENT_TABS = new Set([
  "overview",
  "weekly-reports",
  "attendance",
  "communication",
  "textbooks",
]);

/**
 * Validates parent notification targetView against the supported parent tab whitelist,
 * normalizing legacy aliases (e.g. "reports" -> "weekly-reports") and falling back to
 * "overview" on unknown values so parent navigation never lands on a blank screen.
 */
export function resolveParentNotificationTab(targetView: string | null | undefined): string {
  const normalized = targetView?.trim() ?? "";
  if (!normalized) return "overview";
  if (normalized === "reports") return "weekly-reports";
  if (VALID_PARENT_TABS.has(normalized)) return normalized;
  return "overview";
}

export function getLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getDayOfWeekKey(date: Date): DayOfWeek {
  const jsDay = date.getDay(); // 0=Sun, 1=Mon...
  return jsDay === 0 ? "Sun" : ORDERED_DAYS[jsDay - 1];
}

export interface TodayCompanionSummary {
  todayDay: DayOfWeek;
  todayDateKey: string;
  todaySlots: StudentTimetableSlot[];
  schoolEndTime: string | null;
  todayAttendance: AttendanceItem | null;
  dueTodayCount: number;
  overdueCount: number;
  returnedCount: number;
  pendingCount: number;
}

/**
 * Aggregates today's timetable preview, school end time, today's attendance status,
 * and urgent homework counts from the existing ParentChildHubResponse payload.
 */
export function buildTodayCompanionSummary(
  hub: Pick<ParentChildHubResponse, "timetable" | "attendanceRecords" | "assignments">,
  now: Date = new Date(),
): TodayCompanionSummary {
  const todayDay = getDayOfWeekKey(now);
  const todayDateKey = getLocalDateKey(now);
  const nowMs = now.getTime();

  const todaySlots = (hub.timetable ?? [])
    .filter((s) => s.dayOfWeek === todayDay)
    .slice()
    .sort((a, b) => a.startTime.localeCompare(b.startTime));

  const schoolEndTime =
    todaySlots.length > 0 ? todaySlots[todaySlots.length - 1].endTime || null : null;

  const todayAttendance =
    (hub.attendanceRecords ?? []).find((r) => r.recordDate === todayDateKey) ?? null;

  let dueTodayCount = 0;
  let overdueCount = 0;
  let returnedCount = 0;
  let pendingCount = 0;

  for (const asg of hub.assignments ?? []) {
    if (asg.submissionStatus === "returned") {
      returnedCount++;
      continue;
    }
    if (asg.submissionStatus === "pending") {
      pendingCount++;
      const dueMs = Date.parse(asg.dueAt);
      if (!Number.isNaN(dueMs)) {
        if (dueMs < nowMs) {
          overdueCount++;
        } else {
          const dueKey = getLocalDateKey(new Date(dueMs));
          if (dueKey === todayDateKey) {
            dueTodayCount++;
          }
        }
      }
    }
  }

  return {
    todayDay,
    todayDateKey,
    todaySlots,
    schoolEndTime,
    todayAttendance,
    dueTodayCount,
    overdueCount,
    returnedCount,
    pendingCount,
  };
}

export interface AssignmentSubjectOption {
  key: string;
  labelZh: string;
  labelEn: string;
  count: number;
}

export interface GroupedAssignmentsResult {
  subjects: AssignmentSubjectOption[];
  pendingAndOverdue: ParentChildAssignmentItem[];
  returned: ParentChildAssignmentItem[];
  completed: ParentChildAssignmentItem[];
}

export function isAssignmentOverdue(
  asg: Pick<ParentChildAssignmentItem, "submissionStatus" | "dueAt">,
  nowMs: number = Date.now(),
): boolean {
  if (asg.submissionStatus !== "pending") return false;
  const dueMs = Date.parse(asg.dueAt);
  return !Number.isNaN(dueMs) && dueMs < nowMs;
}

/**
 * Extracts subject filter options and partitions assignments into three prioritized groups:
 * 1) pendingAndOverdue (overdue first, then earliest due date)
 * 2) returned (needs revision)
 * 3) completed (submitted / graded / late)
 */
export function groupAndFilterAssignments(
  assignments: readonly ParentChildAssignmentItem[],
  selectedSubject: string = "all",
  nowMs: number = Date.now(),
): GroupedAssignmentsResult {
  const subjectMap = new Map<string, AssignmentSubjectOption>();
  for (const asg of assignments) {
    const key = asg.courseNameZh || asg.courseNameEn || asg.className;
    const existing = subjectMap.get(key);
    if (existing) {
      existing.count++;
    } else {
      subjectMap.set(key, {
        key,
        labelZh: asg.courseNameZh || asg.className,
        labelEn: asg.courseNameEn || asg.classNameEn || asg.courseNameZh,
        count: 1,
      });
    }
  }

  const filtered =
    selectedSubject === "all"
      ? assignments
      : assignments.filter(
          (asg) => (asg.courseNameZh || asg.courseNameEn || asg.className) === selectedSubject,
        );

  const pendingAndOverdue: ParentChildAssignmentItem[] = [];
  const returned: ParentChildAssignmentItem[] = [];
  const completed: ParentChildAssignmentItem[] = [];

  for (const asg of filtered) {
    if (asg.submissionStatus === "pending") {
      pendingAndOverdue.push(asg);
    } else if (asg.submissionStatus === "returned") {
      returned.push(asg);
    } else {
      completed.push(asg);
    }
  }

  // Sort pending: overdue first, then soonest due date
  pendingAndOverdue.sort((a, b) => {
    const aOver = isAssignmentOverdue(a, nowMs) ? 0 : 1;
    const bOver = isAssignmentOverdue(b, nowMs) ? 0 : 1;
    if (aOver !== bOver) return aOver - bOver;
    return Date.parse(a.dueAt) - Date.parse(b.dueAt);
  });

  // Sort returned & completed by most recent due date first
  returned.sort((a, b) => Date.parse(b.dueAt) - Date.parse(a.dueAt));
  completed.sort((a, b) => Date.parse(b.dueAt) - Date.parse(a.dueAt));

  return {
    subjects: Array.from(subjectMap.values()),
    pendingAndOverdue,
    returned,
    completed,
  };
}

/**
 * Builds a pre-filled AI home-tutoring prompt and focused entity for a single assignment card.
 */
export function buildHomeworkTutoringContext(
  asg: ParentChildAssignmentItem,
  childName: string,
  locale: "zh-CN" | "en",
  timeZone?: string,
): { prompt: string; entity: AgentFocusedEntity } {
  const title = locale === "en" ? asg.titleEn || asg.titleZh : asg.titleZh || asg.titleEn;
  const subject =
    locale === "en" ? asg.courseNameEn || asg.courseNameZh : asg.courseNameZh || asg.courseNameEn;
  const dueDate = asg.dueAt ? formatLocalDateTime(asg.dueAt, locale, timeZone) : "";
  const feedbackText = asg.feedback?.trim() || "";
  const childLabel = childName || (locale === "en" ? "my child" : "孩子");

  const prompt =
    locale === "en"
      ? `Please advise me on how to gently guide ${childLabel} at home for the ${subject} assignment "${title}" (due ${dueDate}, status: ${asg.submissionStatus}${feedbackText ? `, teacher feedback: "${feedbackText}"` : ""}). Give me 3 step-by-step home coaching tips without doing the work for them.`
      : `请给我一些温和、可落地的家庭伴学建议：如何引导${childLabel}在家完成${subject}作业《${title}》（截止日期 ${dueDate}，当前状态：${asg.submissionStatus === "returned" ? "待订正" : asg.submissionStatus === "pending" ? "待提交" : "已完成"}${feedbackText ? `，老师评语：「${feedbackText}」` : ""}）？请给出分步辅导方法和鼓励话术。`;

  return {
    prompt,
    entity: {
      type: "assignment",
      id: asg.id,
      label: title,
      sublabel: subject,
    },
  };
}
