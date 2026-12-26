import type {
  AssignmentLatePolicy,
  ClassStudyGroup,
  Locale,
  RemindMissingSubmissionsResponse,
  StudentAssignmentDetail,
} from "../../shared/types";
import { formatLocalDateTime } from "./datetime";

export type DeadlinePresetKey = "tonight2130" | "tomorrow2000" | "weekend2000";

export type StudentPolicyLockReason = "closed" | "block" | "window_expired" | null;
export type StudentUnsubmitLockReason =
  | "closed"
  | "block"
  | "window_expired"
  | "timed_quiz_expired"
  | null;

export interface StudentAssignmentPolicyEvaluation {
  policy: AssignmentLatePolicy;
  isClosed: boolean;
  isPastDue: boolean;
  isLocked: boolean;
  lockReason: StudentPolicyLockReason;
  graceDeadlineIso: string | null;
  isTimedQuizExpired: boolean;
  timedQuizExpiresAtIso: string | null;
  canStart: boolean;
  canSubmit: boolean;
  canUnsubmit: boolean;
  unsubmitLockReason: StudentUnsubmitLockReason;
}

/**
 * Formats an ISO UTC timestamp as local timezone `YYYY-MM-DD HH:mm` for student-facing displays.
 */
export function formatStudentDueDateTime(
  isoValue: string | null | undefined,
  locale: Locale = "zh-CN",
  timeZone?: string,
): string {
  return formatLocalDateTime(isoValue, locale, timeZone);
}

/**
 * Evaluates student assignment late-submission policy, closed state, and timed-quiz expiry
 * in strict parity with backend `evaluateLateSubmissionPolicy`, `validateStartAttemptPolicy`,
 * and `validateUnsubmitPolicy`.
 */
export function evaluateStudentAssignmentPolicy(
  asg: Pick<
    StudentAssignmentDetail,
    | "dueAt"
    | "latePolicy"
    | "lateWindowMinutes"
    | "lateDeductPercent"
    | "submissionStatus"
    | "status"
    | "timeLimitMinutes"
    | "startedAt"
  >,
  nowMs: number,
  options?: {
    overrideStartedAt?: string | null;
    overrideDeadlineAt?: string | null;
  },
): StudentAssignmentPolicyEvaluation {
  const rawPolicy = (asg.latePolicy ?? "allow").toLowerCase().trim();
  const policy: AssignmentLatePolicy =
    rawPolicy === "block" || rawPolicy === "window" || rawPolicy === "deduct"
      ? rawPolicy
      : "allow";

  const isClosed = asg.status === "closed";
  const isGraded = asg.submissionStatus === "graded";

  const dueMs = Date.parse(asg.dueAt);
  const isPastDue = !Number.isNaN(dueMs) && nowMs > dueMs;

  let graceDeadlineIso: string | null = null;
  if (policy === "window" && !Number.isNaN(dueMs) && (asg.lateWindowMinutes ?? 0) > 0) {
    const windowMin = Math.max(0, asg.lateWindowMinutes ?? 0);
    graceDeadlineIso = new Date(dueMs + windowMin * 60_000).toISOString();
  }

  // Compute timed quiz expiration (started_at + time_limit_minutes <= now)
  const effectiveStartedAt = options?.overrideStartedAt ?? asg.startedAt ?? null;
  let timedQuizExpiresAtIso: string | null = null;
  let isTimedQuizExpired = false;
  if ((asg.timeLimitMinutes ?? 0) > 0 && effectiveStartedAt) {
    const explicitDeadlineMs = options?.overrideDeadlineAt
      ? Date.parse(options.overrideDeadlineAt)
      : Number.NaN;
    const startMs = Date.parse(effectiveStartedAt);
    const expiresMs = Number.isFinite(explicitDeadlineMs)
      ? explicitDeadlineMs
      : Number.isFinite(startMs)
        ? startMs + (asg.timeLimitMinutes ?? 0) * 60_000
        : Number.NaN;
    if (Number.isFinite(expiresMs)) {
      timedQuizExpiresAtIso = new Date(expiresMs).toISOString();
      isTimedQuizExpired = nowMs >= expiresMs;
    }
  }

  if (isClosed) {
    return {
      policy,
      isClosed: true,
      isPastDue,
      isLocked: true,
      lockReason: "closed",
      graceDeadlineIso,
      isTimedQuizExpired,
      timedQuizExpiresAtIso,
      canStart: false,
      canSubmit: false,
      canUnsubmit: false,
      unsubmitLockReason: "closed",
    };
  }

  if (asg.status !== "published" || isGraded) {
    return {
      policy,
      isClosed: false,
      isPastDue: false,
      isLocked: false,
      lockReason: null,
      graceDeadlineIso,
      isTimedQuizExpired,
      timedQuizExpiresAtIso,
      canStart: false,
      canSubmit: false,
      canUnsubmit: false,
      unsubmitLockReason: null,
    };
  }

  let lockReason: StudentPolicyLockReason = null;
  if (isPastDue) {
    if (policy === "block") {
      lockReason = "block";
    } else if (policy === "window") {
      const windowMin = Math.max(0, asg.lateWindowMinutes ?? 0);
      const graceMs = dueMs + windowMin * 60_000;
      graceDeadlineIso = new Date(graceMs).toISOString();
      if (nowMs > graceMs) {
        lockReason = "window_expired";
      }
    }
  }

  const isLocked = lockReason !== null;
  const unsubmitLockReason: StudentUnsubmitLockReason =
    lockReason ?? (isTimedQuizExpired ? "timed_quiz_expired" : null);

  return {
    policy,
    isClosed: false,
    isPastDue,
    isLocked,
    lockReason,
    graceDeadlineIso,
    isTimedQuizExpired,
    timedQuizExpiresAtIso,
    canStart: !isLocked,
    canSubmit: !isLocked,
    canUnsubmit: unsubmitLockReason === null,
    unsubmitLockReason,
  };
}

/**
 * Returns localized concise badge text describing an assignment's late submission policy.
 */
export function formatLatePolicyBadgeText(
  asg: Pick<
    StudentAssignmentDetail,
    "dueAt" | "latePolicy" | "lateWindowMinutes" | "lateDeductPercent"
  >,
  locale: Locale,
  options?: { includeGraceDeadline?: boolean; timeZone?: string },
): string {
  const policy = asg.latePolicy ?? "allow";
  if (policy === "block") {
    return locale === "en" ? "No late submissions" : "禁止补交";
  }
  if (policy === "window" && (asg.lateWindowMinutes ?? 0) > 0) {
    if (options?.includeGraceDeadline) {
      const dueMs = Date.parse(asg.dueAt);
      if (Number.isFinite(dueMs)) {
        const graceIso = new Date(dueMs + (asg.lateWindowMinutes ?? 0) * 60_000).toISOString();
        const graceFormatted = formatLocalDateTime(graceIso, locale, options.timeZone);
        return locale === "en"
          ? `Grace until ${graceFormatted}`
          : `宽限至 ${graceFormatted}`;
      }
    }
    return locale === "en"
      ? `${asg.lateWindowMinutes}m grace window`
      : `宽限 ${asg.lateWindowMinutes} 分钟`;
  }
  if (policy === "deduct" && (asg.lateDeductPercent ?? 0) > 0) {
    return locale === "en"
      ? `-${asg.lateDeductPercent}% if late`
      : `迟交扣 ${asg.lateDeductPercent}%`;
  }
  return locale === "en" ? "Late allowed" : "允许迟交";
}

/**
 * Returns a localized human-readable explanation for why start/submit/unsubmit is disabled.
 */
export function formatLatePolicyLockMessage(
  reason: StudentUnsubmitLockReason,
  asg: Pick<StudentAssignmentDetail, "lateWindowMinutes" | "timeLimitMinutes">,
  locale: Locale,
  action: "start" | "submit" | "unsubmit" = "submit",
): string {
  if (!reason) return "";
  if (reason === "closed") {
    if (action === "start") {
      return locale === "en"
        ? "This assignment is closed and can no longer be started."
        : "该作业已关闭，无法开始限时答题。";
    }
    if (action === "unsubmit") {
      return locale === "en"
        ? "This assignment is closed and cannot be unsubmitted."
        : "该作业已关闭，无法撤回提交。";
    }
    return locale === "en"
      ? "This assignment is closed and no longer accepts submissions."
      : "该作业已关闭，当前无法提交或重新提交。";
  }
  if (reason === "window_expired") {
    const mins = asg.lateWindowMinutes ?? 0;
    if (action === "start") {
      return locale === "en"
        ? `The ${mins}-minute grace window has expired. You can no longer start this timed quiz.`
        : `已超过截止后 ${mins} 分钟宽限窗口，无法开始限时测验。`;
    }
    if (action === "unsubmit") {
      return locale === "en"
        ? `The ${mins}-minute grace window has expired; unsubmitting is disabled to protect your submission.`
        : `已超过 ${mins} 分钟宽限窗口，撤回后将无法重交，已禁用撤回提交。`;
    }
    return locale === "en"
      ? `The ${mins}-minute grace window after the deadline has expired. Submissions are now closed.`
      : `该作业已超过截止后 ${mins} 分钟宽限窗口，当前无法提交或重新提交。`;
  }
  if (reason === "block") {
    if (action === "start") {
      return locale === "en"
        ? "This assignment is past its deadline and does not allow late attempts."
        : "该作业已过截止时间且禁止补交，无法开始限时测验。";
    }
    if (action === "unsubmit") {
      return locale === "en"
        ? "Past due with late submissions blocked; unsubmitting is disabled to prevent losing your submission."
        : "作业已逾期且禁止补交，撤回后将无法重新提交，已禁用撤回提交。";
    }
    return locale === "en"
      ? "This assignment is past its deadline and locked against late submissions."
      : "该作业已过截止时间且设置为「禁止补交」，当前无法提交或重新提交。";
  }
  if (reason === "timed_quiz_expired") {
    return locale === "en"
      ? "The timed quiz window has expired, so this submission can no longer be unsubmitted."
      : "限时测验计时已结束，无法撤回已提交答卷。";
  }
  return "";
}

/**
 * Formats localized late submission / late penalty status badges for submitted or graded work.
 */
export function formatLateSubmissionStatusLabels(
  asg: Pick<StudentAssignmentDetail, "isLate" | "latePenaltyApplied" | "submissionStatus">,
  locale: Locale,
): { lateLabel: string | null; penaltyLabel: string | null } {
  const isLate = Boolean(asg.isLate || asg.submissionStatus === "late");
  const penalty = asg.latePenaltyApplied ?? 0;
  return {
    lateLabel: isLate ? (locale === "en" ? "Submitted Late" : "逾期提交") : null,
    penaltyLabel:
      penalty > 0
        ? locale === "en"
          ? `Late Penalty -${penalty} pts`
          : `迟交扣分 -${penalty} 分`
        : null,
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * Formats a local Date instance as `YYYY-MM-DDTHH:mm` suitable for `<input type="datetime-local">`.
 */
export function formatLocalDateTimeInput(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/**
 * Converts a `<input type="datetime-local">` value (`YYYY-MM-DDTHH:mm` in user's local timezone)
 * into a standard ISO 8601 UTC string (`YYYY-MM-DDTHH:mm:ss.sssZ`).
 * Falls back cleanly if a date-only string (`YYYY-MM-DD`) is passed.
 */
export function localDateTimeInputToIsoUtc(localValue: string): string {
  const trimmed = localValue.trim();
  if (!trimmed) {
    throw new Error("Deadline value is required");
  }
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? `${trimmed}T21:30`
    : trimmed;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid local datetime value: ${localValue}`);
  }
  return parsed.toISOString();
}

/**
 * Converts an ISO 8601 UTC timestamp into a local `YYYY-MM-DDTHH:mm` value
 * for `<input type="datetime-local">`.
 */
export function isoUtcToLocalDateTimeInput(isoValue: string | null | undefined): string {
  if (!isoValue || !isoValue.trim()) return "";
  const parsed = new Date(isoValue);
  if (Number.isNaN(parsed.getTime())) return "";
  return formatLocalDateTimeInput(parsed);
}

/**
 * Computes a default deadline `daysAhead` days from `now` at 21:30 local time.
 */
export function defaultDueDateTimeInput(daysAhead = 3, now = new Date()): string {
  const d = new Date(now.getTime());
  d.setDate(d.getDate() + daysAhead);
  d.setHours(21, 30, 0, 0);
  return formatLocalDateTimeInput(d);
}

/**
 * Computes quick deadline preset values in local `YYYY-MM-DDTHH:mm` format.
 */
export function getDeadlinePresetValue(preset: DeadlinePresetKey, now = new Date()): string {
  const d = new Date(now.getTime());
  if (preset === "tonight2130") {
    d.setHours(21, 30, 0, 0);
    return formatLocalDateTimeInput(d);
  }
  if (preset === "tomorrow2000") {
    d.setDate(d.getDate() + 1);
    d.setHours(20, 0, 0, 0);
    return formatLocalDateTimeInput(d);
  }
  // "weekend2000": upcoming Sunday at 20:00 local time (if today is Sunday after 20:00, next Sunday)
  const dayOfWeek = d.getDay(); // 0 = Sunday
  let daysUntilSunday = (7 - dayOfWeek) % 7;
  if (daysUntilSunday === 0 && d.getHours() >= 20) {
    daysUntilSunday = 7;
  }
  d.setDate(d.getDate() + daysUntilSunday);
  d.setHours(20, 0, 0, 0);
  return formatLocalDateTimeInput(d);
}

/**
 * Matches study group IDs whose tier equals the incoming lesson-plan layerFilter
 * (`foundation` | `standard` | `challenge`).
 */
export function matchStudyGroupsForLayer(
  groups: ClassStudyGroup[],
  layerFilter?: "all" | "foundation" | "standard" | "challenge",
): string[] {
  if (!layerFilter || layerFilter === "all") return [];
  return groups.filter((g) => g.tier === layerFilter).map((g) => g.id);
}

/**
 * Formats dual-channel manual reminder response into a localized teacher toast message.
 */
export function formatRemindMissingSummary(
  res: RemindMissingSubmissionsResponse,
  templates: {
    none: string;
    dualSuccess: string;
  },
): string {
  const students = res.remindedStudents ?? res.remindedCount ?? 0;
  const parents = res.remindedParents ?? res.notifiedParents ?? 0;
  const skipped = res.alreadyRemindedCount ?? 0;
  if (students === 0 && skipped === 0) {
    return templates.none;
  }
  return templates.dualSuccess
    .replace("{students}", String(students))
    .replace("{parents}", String(parents))
    .replace("{skipped}", String(skipped));
}
