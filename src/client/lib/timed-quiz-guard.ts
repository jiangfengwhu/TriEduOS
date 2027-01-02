import type { StudentAssignmentDetail } from "../../shared/types";

export type TimedQuizAlertLevel = "normal" | "warn5m" | "warn1m" | "expired";

export interface ActiveTimedQuizEntry {
  assignment: StudentAssignmentDetail;
  startedAt: string;
  deadlineAt: string | null;
  deadlineMs: number;
  remainingSec: number;
  alertLevel: TimedQuizAlertLevel;
}

function computeClockOffsetMs(
  serverNow?: string | null,
  localNowMs: number = Date.now(),
): number | null {
  if (!serverNow) return null;
  const parsed = Date.parse(serverNow);
  if (!Number.isFinite(parsed)) return null;
  return parsed - localNowMs;
}

function computeDeadlineMs(
  startedAt: string,
  timeLimitMinutes: number,
  explicitDeadlineAt?: string | null,
): number | null {
  if (explicitDeadlineAt) {
    const parsedDeadline = Date.parse(explicitDeadlineAt);
    if (Number.isFinite(parsedDeadline)) {
      return parsedDeadline;
    }
  }
  const parsedStart = Date.parse(startedAt);
  if (!Number.isFinite(parsedStart) || timeLimitMinutes <= 0) {
    return null;
  }
  return parsedStart + timeLimitMinutes * 60 * 1000;
}

function computeRemainingSeconds(
  deadlineMs: number,
  clockOffsetMs: number,
  localNowMs: number = Date.now(),
): number {
  const calibratedNowMs = localNowMs + clockOffsetMs;
  return Math.max(0, Math.ceil((deadlineMs - calibratedNowMs) / 1000));
}

/**
 * Classifies remaining seconds for a timed quiz into warning tiers:
 * - expired: 0s
 * - warn1m: 1..60s
 * - warn5m: 61..300s
 * - normal: >300s
 */
export function resolveTimedQuizAlertLevel(remainingSec: number): TimedQuizAlertLevel {
  if (remainingSec <= 0) return "expired";
  if (remainingSec <= 60) return "warn1m";
  if (remainingSec <= 300) return "warn5m";
  return "normal";
}

/**
 * Extracts all currently in-progress timed quizzes across the student's assignment list,
 * sorted by soonest remaining time first.
 */
export function collectActiveTimedQuizzes(params: {
  assignments: StudentAssignmentDetail[];
  startedAtMap: Record<string, string>;
  deadlineAtMap: Record<string, string>;
  clockOffsetMs: number;
  localNowMs?: number;
}): ActiveTimedQuizEntry[] {
  const { assignments, startedAtMap, deadlineAtMap, clockOffsetMs, localNowMs = Date.now() } =
    params;
  const active: ActiveTimedQuizEntry[] = [];

  for (const asg of assignments) {
    if (asg.status !== "published") continue;
    if (!asg.timeLimitMinutes || asg.timeLimitMinutes <= 0) continue;
    if (
      asg.submissionStatus === "submitted" ||
      asg.submissionStatus === "late" ||
      asg.submissionStatus === "graded"
    ) {
      continue;
    }
    const startedAt = startedAtMap[asg.id] ?? asg.startedAt ?? null;
    if (!startedAt) continue;

    const deadlineAt = deadlineAtMap[asg.id] ?? null;
    const deadlineMs = computeDeadlineMs(startedAt, asg.timeLimitMinutes, deadlineAt);
    if (deadlineMs === null) continue;

    const remainingSec = computeRemainingSeconds(deadlineMs, clockOffsetMs, localNowMs);
    active.push({
      assignment: asg,
      startedAt,
      deadlineAt,
      deadlineMs,
      remainingSec,
      alertLevel: resolveTimedQuizAlertLevel(remainingSec),
    });
  }

  active.sort((a, b) => a.remainingSec - b.remainingSec);
  return active;
}

/**
 * Computes the best available server clock offset (in ms) from a list of student assignments.
 */
export function deriveClockOffsetFromAssignments(
  assignments: Pick<StudentAssignmentDetail, "serverNow">[],
  localNowMs: number = Date.now(),
): number | null {
  for (const asg of assignments) {
    if (asg.serverNow) {
      const offset = computeClockOffsetMs(asg.serverNow, localNowMs);
      if (offset !== null) return offset;
    }
  }
  return null;
}
