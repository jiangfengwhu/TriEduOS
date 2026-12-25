import type { HomeSchoolContactParent } from "../../shared/types";

export type SemanticTone = "danger" | "warning" | "info" | "success" | "neutral";

/**
 * Classifies FSRS memory retrievability (0..1) into a semantic status tone.
 * - < 40% (including 0%): danger (urgent review needed)
 * - 40% - 74%: warning (fading memory)
 * - >= 75%: success (healthy retention)
 */
export function getRetentionBadgeTone(retrievability: number): "danger" | "warning" | "success" {
  const pct = Math.round(Math.max(0, Math.min(1, Number.isFinite(retrievability) ? retrievability : 0)) * 100);
  if (pct < 40) return "danger";
  if (pct < 75) return "warning";
  return "success";
}

export function getRetentionBadgeClasses(retrievability: number): string {
  const tone = getRetentionBadgeTone(retrievability);
  if (tone === "danger") {
    return "border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]";
  }
  if (tone === "warning") {
    return "border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]";
  }
  return "border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]";
}

/**
 * Classifies assignment submission progress into a semantic tone.
 * - totalStudents <= 0: neutral (no students enrolled)
 * - submittedCount <= 0: warning (nobody submitted yet)
 * - 0 < submittedCount < totalStudents: info (in progress)
 * - submittedCount >= totalStudents && totalStudents > 0: success (all submitted)
 */
export function getSubmissionProgressTone(
  submittedCount: number,
  totalStudents: number,
): "neutral" | "warning" | "info" | "success" {
  if (!Number.isFinite(totalStudents) || totalStudents <= 0) return "neutral";
  if (!Number.isFinite(submittedCount) || submittedCount <= 0) return "warning";
  if (submittedCount >= totalStudents) return "success";
  return "info";
}

export function getSubmissionProgressClasses(
  submittedCount: number,
  totalStudents: number,
): string {
  const tone = getSubmissionProgressTone(submittedCount, totalStudents);
  if (tone === "neutral") {
    return "border border-[var(--tone-neutral-border)] bg-[var(--tone-neutral-bg)] text-[var(--tone-neutral-ink)]";
  }
  if (tone === "warning") {
    return "border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]";
  }
  if (tone === "info") {
    return "border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]";
  }
  return "border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]";
}

/**
 * Normalizes any ISO datetime or date-like string to consistent YYYY-MM-DD.
 */
export function formatIsoDateOnly(value: string | null | undefined): string {
  if (!value) return "";
  const trimmed = value.trim();
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return trimmed;
  const y = parsed.getFullYear();
  const m = String(parsed.getMonth() + 1).padStart(2, "0");
  const d = String(parsed.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export type WeeklyPresetKey = "thisWeek" | "lastWeek" | null;

/**
 * Determines whether the currently selected weekly report range matches a quick preset.
 */
export function getWeeklyPresetMatch(
  weekStart: string,
  weekEnd: string,
  thisWeek: { start: string; end: string },
  lastWeek: { start: string; end: string },
): WeeklyPresetKey {
  if (weekStart === thisWeek.start && weekEnd === thisWeek.end) return "thisWeek";
  if (weekStart === lastWeek.start && weekEnd === lastWeek.end) return "lastWeek";
  return null;
}

/**
 * Determines whether class dispersion statistics (Std Dev & IQR) carry meaningful signal.
 * Hides degenerate 0-dispersion pills when sample size < 3 or stdDev === 0 && iqr === 0.
 */
export function shouldShowDispersionStats(
  gradedSampleCount: number,
  stdDev: number,
  iqr: number,
): boolean {
  if (!Number.isFinite(gradedSampleCount) || gradedSampleCount < 3) return false;
  if (stdDev === 0 && iqr === 0) return false;
  return true;
}

/**
 * Determines whether gradebook distribution charts and extreme range carry meaningful signal.
 * Hides degenerate single-bar/single-point charts and min–max range when graded sample size < 3.
 */
export function shouldShowGradebookCharts(gradedSampleCount: number): boolean {
  return Number.isFinite(gradedSampleCount) && gradedSampleCount >= 3;
}

/**
 * Filters teacher-parent message contacts by search query and optional unread-only switch.
 */
export function filterTeacherContacts(
  contacts: HomeSchoolContactParent[],
  searchQuery: string,
  unreadOnly: boolean,
): HomeSchoolContactParent[] {
  const q = searchQuery.trim().toLowerCase();
  return contacts.filter((c) => {
    if (unreadOnly && (c.unreadCount ?? 0) <= 0) return false;
    if (!q) return true;
    return (
      c.parentName.toLowerCase().includes(q) ||
      c.parentNameEn.toLowerCase().includes(q) ||
      c.studentName.toLowerCase().includes(q) ||
      c.studentNameEn.toLowerCase().includes(q) ||
      c.className.toLowerCase().includes(q) ||
      c.classNameEn.toLowerCase().includes(q)
    );
  });
}

export type TeacherReplyTemplateId = "homework_reminder" | "classroom_praise" | "leave_confirm";

export interface TeacherReplyTemplateSpec {
  id: TeacherReplyTemplateId;
  labelZh: string;
  labelEn: string;
}

export const TEACHER_REPLY_TEMPLATES: readonly TeacherReplyTemplateSpec[] = [
  { id: "homework_reminder", labelZh: "作业提醒", labelEn: "Homework Reminder" },
  { id: "classroom_praise", labelZh: "课堂表扬", labelEn: "Classroom Praise" },
  { id: "leave_confirm", labelZh: "请假确认", labelEn: "Leave Confirmation" },
];

export function buildTeacherReplyTemplate(
  templateId: TeacherReplyTemplateId,
  locale: "zh-CN" | "en",
  context?: { parentName?: string; studentName?: string },
): { subject: string; body: string } {
  const student = context?.studentName?.trim() || (locale === "en" ? "your child" : "孩子");
  const parent = context?.parentName?.trim() || (locale === "en" ? "Parent" : "家长");

  if (locale === "en") {
    switch (templateId) {
      case "homework_reminder":
        return {
          subject: `Homework Reminder — ${student}`,
          body: `Hi ${parent}, this is a gentle reminder that ${student} still has an upcoming homework assignment to submit. Please help check and remind them to complete it on time. Thank you!`,
        };
      case "classroom_praise":
        return {
          subject: `Great Progress in Class — ${student}`,
          body: `Hi ${parent}, I wanted to share that ${student} showed great focus and active participation in class today. Keep up the wonderful effort!`,
        };
      case "leave_confirm":
        return {
          subject: `Leave Request Confirmed — ${student}`,
          body: `Hi ${parent}, we have received and noted the leave arrangement for ${student}. We will share today's class notes and homework once they return.`,
        };
    }
  }

  switch (templateId) {
    case "homework_reminder":
      return {
        subject: `作业提交提醒 — ${student}`,
        body: `${parent}您好，温馨提醒您关注${student}近期有一项作业尚未提交，烦请督促孩子按时完成并提交，如有困难欢迎随时与我沟通。`,
      };
    case "classroom_praise":
      return {
        subject: `课堂表现表扬 — ${student}`,
        body: `${parent}您好，今天${student}在课堂上听讲非常专注，积极参与互动思考，进步很明显！特此向您反馈，一起鼓励孩子继续保持。`,
      };
    case "leave_confirm":
      return {
        subject: `请假事宜确认 — ${student}`,
        body: `${parent}您好，${student}的请假申请已收到并做好登记。请让孩子安心休息，返校后我会同步当天课堂重点与作业安排。`,
      };
  }
}

export type BatchMessageVariableToken = "{{parentName}}" | "{{studentName}}" | "{{className}}";

export interface BatchMessageVariableSpec {
  token: BatchMessageVariableToken;
  labelZh: string;
  labelEn: string;
}

export const BATCH_MESSAGE_VARIABLES: readonly BatchMessageVariableSpec[] = [
  { token: "{{parentName}}", labelZh: "家长称呼", labelEn: "Parent Name" },
  { token: "{{studentName}}", labelZh: "学生姓名", labelEn: "Student Name" },
  { token: "{{className}}", labelZh: "班级名称", labelEn: "Class Name" },
];

export interface BatchMessageTemplateContext {
  parentName?: string;
  studentName?: string;
  className?: string;
}

export function buildBatchTeacherReplyTemplate(
  templateId: TeacherReplyTemplateId,
  locale: "zh-CN" | "en",
): { subject: string; body: string } {
  if (locale === "en") {
    switch (templateId) {
      case "homework_reminder":
        return {
          subject: "Homework Reminder — {{studentName}} ({{className}})",
          body: "Hi {{parentName}}, this is a gentle reminder that {{studentName}} in {{className}} still has an upcoming homework assignment to submit. Please help check and remind them to complete it on time. Thank you!",
        };
      case "classroom_praise":
        return {
          subject: "Great Progress in Class — {{studentName}} ({{className}})",
          body: "Hi {{parentName}}, I wanted to share that {{studentName}} in {{className}} showed great focus and active participation in class today. Keep up the wonderful effort!",
        };
      case "leave_confirm":
        return {
          subject: "Leave Request Confirmed — {{studentName}} ({{className}})",
          body: "Hi {{parentName}}, we have received and noted the leave arrangement for {{studentName}} ({{className}}). We will share today's class notes and homework once they return.",
        };
    }
  }

  switch (templateId) {
    case "homework_reminder":
      return {
        subject: "作业提交提醒 — {{studentName}}（{{className}}）",
        body: "{{parentName}}您好，温馨提醒您关注{{className}}的{{studentName}}近期有一项作业尚未提交，烦请督促孩子按时完成并提交，如有困难欢迎随时与我沟通。",
      };
    case "classroom_praise":
      return {
        subject: "课堂表现表扬 — {{studentName}}（{{className}}）",
        body: "{{parentName}}您好，今天{{className}}的{{studentName}}在课堂上听讲非常专注，积极参与互动思考，进步很明显！特此向您反馈，一起鼓励孩子继续保持。",
      };
    case "leave_confirm":
      return {
        subject: "请假事宜确认 — {{studentName}}（{{className}}）",
        body: "{{parentName}}您好，{{className}}的{{studentName}}请假申请已收到并做好登记。请让孩子安心休息，返校后我会同步当天课堂重点与作业安排。",
      };
  }
}

/**
 * Pure plain-text renderer for whitelisted batch messaging placeholders.
 * Uses single-pass replacement matching backend RenderBatchMessageTemplate semantics
 * (no expression evaluation, no HTML interpretation, no recursive substitution).
 */
export function renderBatchMessageTemplate(
  template: string,
  locale: "zh-CN" | "en",
  context?: BatchMessageTemplateContext,
): string {
  const isEn = locale === "en";
  const values: Record<BatchMessageVariableToken, string> = {
    "{{studentName}}": context?.studentName?.trim() || (isEn ? "your child" : "孩子"),
    "{{parentName}}": context?.parentName?.trim() || (isEn ? "Parent" : "家长"),
    "{{className}}": context?.className?.trim() || (isEn ? "Class" : "班级"),
  };
  return template.replace(
    /\{\{(?:studentName|parentName|className)\}\}/g,
    (match) => values[match as BatchMessageVariableToken] ?? match,
  );
}
