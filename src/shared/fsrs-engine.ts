import {
  createEmptyCard,
  fsrs,
  generatorParameters,
  Rating,
  State,
  type Card,
  type Grade,
} from "ts-fsrs";
import type { FsrsRating, MistakeFsrsState, MistakeMasteryStatus } from "./types";

const DEFAULT_FSRS_INSTANCE = fsrs(
  generatorParameters({
    request_retention: 0.9,
    maximum_interval: 365,
    enable_fuzz: true,
    enable_short_term: true,
    learning_steps: ["1m", "10m"],
    relearning_steps: ["10m"],
  }),
);

export interface FsrsCardInput {
  dueAt?: string | null;
  fsrsState?: number | null;
  fsrsStability?: number | null;
  fsrsDifficulty?: number | null;
  fsrsReps?: number | null;
  fsrsLapses?: number | null;
  fsrsScheduledDays?: number | null;
  fsrsLearningSteps?: number | null;
  fsrsLastReviewAt?: string | null;
}

export interface FsrsPreviewOption {
  rating: FsrsRating;
  dueAt: string;
  scheduledDays: number;
  intervalMinutes: number;
  intervalLabelZh: string;
  intervalLabelEn: string;
  nextState: number;
}

export interface FsrsReviewOutcome {
  stateBefore: number;
  fsrs: MistakeFsrsState;
  derivedMasteryStatus: MistakeMasteryStatus;
}

function toTsFsrsCard(input: FsrsCardInput, now: Date): Card {
  const reps = Number(input.fsrsReps ?? 0);
  const stateVal = Number(input.fsrsState ?? 0);
  if (reps <= 0 && stateVal === 0 && !input.fsrsLastReviewAt) {
    return createEmptyCard(now);
  }

  const due = input.dueAt ? new Date(input.dueAt) : now;
  const lastReview = input.fsrsLastReviewAt ? new Date(input.fsrsLastReviewAt) : undefined;

  return {
    due: Number.isNaN(due.getTime()) ? now : due,
    stability: Number(input.fsrsStability ?? 0),
    difficulty: Number(input.fsrsDifficulty ?? 0),
    scheduled_days: Math.max(0, Math.round(Number(input.fsrsScheduledDays ?? 0))),
    learning_steps: Math.max(0, Math.round(Number(input.fsrsLearningSteps ?? 0))),
    reps: Math.max(0, Math.round(reps)),
    lapses: Math.max(0, Math.round(Number(input.fsrsLapses ?? 0))),
    state: (stateVal >= 0 && stateVal <= 3 ? stateVal : State.New) as State,
    last_review: lastReview && !Number.isNaN(lastReview.getTime()) ? lastReview : undefined,
  };
}

function ratingToGrade(rating: FsrsRating): Grade {
  switch (rating) {
    case 1:
      return Rating.Again;
    case 2:
      return Rating.Hard;
    case 3:
      return Rating.Good;
    case 4:
      return Rating.Easy;
  }
}

export function formatIntervalLabel(intervalMinutes: number, locale: "zh-CN" | "en"): string {
  const mins = Math.max(1, Math.round(intervalMinutes));
  if (mins < 60) {
    return locale === "en" ? `${mins}m` : `${mins} 分钟`;
  }
  const hours = Math.round(mins / 60);
  if (hours < 24) {
    return locale === "en" ? `${hours}h` : `${hours} 小时`;
  }
  const days = Math.round(mins / 1440);
  if (days < 30) {
    return locale === "en" ? `${days}d` : `${days} 天`;
  }
  const months = Math.round((days / 30) * 10) / 10;
  return locale === "en" ? `${months}mo` : `${months} 个月`;
}

export function computeRetrievability(input: FsrsCardInput, now: Date = new Date()): number {
  const card = toTsFsrsCard(input, now);
  if (card.state === State.New || card.reps === 0 || !card.last_review) {
    return 0;
  }
  try {
    const raw = DEFAULT_FSRS_INSTANCE.retrievability(card, now);
    const num = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(num)) return 0;
    return Math.max(0, Math.min(1, Math.round(num * 10000) / 10000));
  } catch {
    return 0;
  }
}

export function deriveMasteryStatusFromFsrs(
  state: number,
  stability: number,
  rating: FsrsRating,
): MistakeMasteryStatus {
  if (rating === 1 || state === State.Relearning) {
    return "unmastered";
  }
  if (state === State.Review && stability >= 5) {
    return "mastered";
  }
  if (rating === 4 && stability >= 3) {
    return "mastered";
  }
  return "reviewing";
}

export function previewMistakeSchedule(
  input: FsrsCardInput,
  now: Date = new Date(),
): Record<FsrsRating, FsrsPreviewOption> {
  const card = toTsFsrsCard(input, now);
  const recordLog = DEFAULT_FSRS_INSTANCE.repeat(card, now);

  const buildOption = (rating: FsrsRating): FsrsPreviewOption => {
    const grade = ratingToGrade(rating);
    const nextCard = recordLog[grade].card;
    const intervalMinutes = Math.max(
      1,
      Math.round((nextCard.due.getTime() - now.getTime()) / 60000),
    );
    return {
      rating,
      dueAt: nextCard.due.toISOString(),
      scheduledDays: nextCard.scheduled_days,
      intervalMinutes,
      intervalLabelZh: formatIntervalLabel(intervalMinutes, "zh-CN"),
      intervalLabelEn: formatIntervalLabel(intervalMinutes, "en"),
      nextState: nextCard.state,
    };
  };

  return {
    1: buildOption(1),
    2: buildOption(2),
    3: buildOption(3),
    4: buildOption(4),
  };
}

export function reviewMistakeCard(
  input: FsrsCardInput,
  rating: FsrsRating,
  now: Date = new Date(),
): FsrsReviewOutcome {
  const card = toTsFsrsCard(input, now);
  const stateBefore = Number(card.state);
  const grade = ratingToGrade(rating);
  const next = DEFAULT_FSRS_INSTANCE.next(card, now, grade);
  const nextCard = next.card;

  const fsrsState: MistakeFsrsState = {
    dueAt: nextCard.due.toISOString(),
    state: nextCard.state,
    stability: Math.round(nextCard.stability * 10000) / 10000,
    difficulty: Math.round(nextCard.difficulty * 10000) / 10000,
    reps: nextCard.reps,
    lapses: nextCard.lapses,
    scheduledDays: nextCard.scheduled_days,
    learningSteps: nextCard.learning_steps,
    lastReviewAt: now.toISOString(),
    retrievability: computeRetrievability(
      {
        dueAt: nextCard.due.toISOString(),
        fsrsState: nextCard.state,
        fsrsStability: nextCard.stability,
        fsrsDifficulty: nextCard.difficulty,
        fsrsReps: nextCard.reps,
        fsrsLapses: nextCard.lapses,
        fsrsScheduledDays: nextCard.scheduled_days,
        fsrsLearningSteps: nextCard.learning_steps,
        fsrsLastReviewAt: now.toISOString(),
      },
      now,
    ),
  };

  return {
    stateBefore,
    fsrs: fsrsState,
    derivedMasteryStatus: deriveMasteryStatusFromFsrs(
      nextCard.state,
      nextCard.stability,
      rating,
    ),
  };
}

export function scoreRatioToFsrsRating(scoreRatio: number): FsrsRating {
  if (scoreRatio >= 0.95) return 4; // Easy
  if (scoreRatio >= 0.75) return 3; // Good
  if (scoreRatio >= 0.5) return 2; // Hard
  return 1; // Again
}
