import type { StudentAssignmentDetail, StudentSubmitAssignmentRequest } from "../../shared/types";
import {
  buildAutoSubmitPayload,
  computeClockOffsetMs,
  computeDeadlineMs,
  computeRemainingSeconds,
  resolveDraftHydration,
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
 * Formats remaining seconds as `MM:SS` (or `HH:MM:SS` when >= 1 hour).
 */
export function formatCountdownClock(remainingSec: number): string {
  const safe = Math.max(0, Math.floor(remainingSec));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) {
    return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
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
 * Builds the auto-submit request payload from either an active in-memory live draft
 * (when the student is currently viewing the quiz) or the persisted localStorage draft
 * (when the student is on another tab or another assignment).
 */
export function buildCrossTabAutoSubmitPayload(params: {
  assignment: StudentAssignmentDetail;
  userId: string;
  liveDraft?: LiveDraftSnapshot | null;
  readStorage?: (key: string) => string | null;
}): StudentSubmitAssignmentRequest {
  const { assignment, userId, liveDraft, readStorage } = params;
  if (liveDraft) {
    return buildAutoSubmitPayload({
      assignment,
      answerText: liveDraft.answerText,
      quizAnswers: liveDraft.quizAnswers,
      flaggedIds: liveDraft.flaggedIds,
      attachmentKey: liveDraft.attachmentKey,
      attachmentTouched: liveDraft.attachmentTouched,
    });
  }

  let rawDraft: string | null = null;
  const key = timedQuizDraftStorageKey(userId, assignment.id);
  try {
    if (readStorage) {
      rawDraft = readStorage(key);
    } else if (typeof window !== "undefined") {
      rawDraft = window.localStorage.getItem(key);
    }
  } catch {
    rawDraft = null;
  }

  const hydrated = resolveDraftHydration(assignment, rawDraft);
  return buildAutoSubmitPayload({
    assignment,
    answerText: hydrated.answerText,
    quizAnswers: hydrated.quizAnswers,
    flaggedIds: hydrated.flaggedIds,
    attachmentKey: hydrated.attachmentKey,
    attachmentTouched: hydrated.attachmentTouched,
  });
}

/**
 * Shared per-assignment re-entrancy lock preventing concurrent submissions from
 * StudentWorkspace's global timer and StudentAssignmentsPanel's manual submit button.
 */
export class TimedQuizSubmissionLock {
  private readonly inFlight = new Set<string>();

  tryAcquire(assignmentId: string): boolean {
    if (this.inFlight.has(assignmentId)) {
      return false;
    }
    this.inFlight.add(assignmentId);
    return true;
  }

  release(assignmentId: string): void {
    this.inFlight.delete(assignmentId);
  }

  isLocked(assignmentId: string): boolean {
    return this.inFlight.has(assignmentId);
  }
}

export interface WorkspaceTimedQuizGuardController {
  startedAtMap: Record<string, string>;
  deadlineAtMap: Record<string, string>;
  clockOffsetMs: number;
  activeQuizzes: ActiveTimedQuizEntry[];
  autoSubmitPhaseMap: Record<string, TimedQuizAutoSubmitPhase>;
  autoSubmitErrorMap: Record<string, string | null>;
  submissionLock: TimedQuizSubmissionLock;
  registerStartedAttempt: (params: {
    assignmentId: string;
    startedAt: string;
    deadlineAt?: string | null;
    serverNow?: string | null;
  }) => void;
  setAutoSubmitPhase: (assignmentId: string, phase: TimedQuizAutoSubmitPhase) => void;
  clearAutoSubmitError: (assignmentId: string) => void;
  triggerAutoSubmit: (
    assignmentId: string,
    options?: { manualRetry?: boolean },
  ) => Promise<void>;
  registerLiveDraftProvider: (
    provider: ((assignmentId: string) => LiveDraftSnapshot | null) | null,
  ) => void;
}
