import type { StudentAssignmentDetail } from "../../shared/types";
import {
  computeClockOffsetMs,
  computeDeadlineMs,
  computeRemainingSeconds,
} from "./assignment-draft-timer";

export type TimedQuizAutoSubmitPhase = "idle" | "submitting" | "failed" | "submitted";
export type TimedQuizAlertLevel = "normal" | "warn5m" | "warn1m" | "expired";

export interface ActiveTimedQuizEntry {
  assignment: StudentAssignmentDetail;
  startedAt: string;
  deadlineAt: string | null;
  deadlineMs: number;
  remainingSec: number;
  alertLevel: TimedQuizAlertLevel;
}

export interface LiveDraftSnapshot {
  answerText: string;
  quizAnswers: Record<string, string>;
  flaggedIds: Record<string, boolean>;
  attachmentKey: string | null;
  attachmentTouched: boolean;
}

export function timedQuizDraftStorageKey(userId: string, assignmentId: string): string {
  return `triedu:draft:${userId}:${assignmentId}`;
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

/**
 * Shared per-assignment re-entrancy lock preventing concurrent submissions from
 * StudentWorkspace's global timer and StudentAssignmentsPanel's manual submit button.
 */
export class TimedQuizSubmissionLock {
  private readonly inFlight = new Set<string>();

  release(assignmentId: string): void {
    this.inFlight.delete(assignmentId);
  }

  isLocked(assignmentId: string): boolean {
    return this.inFlight.has(assignmentId);
  }
}
