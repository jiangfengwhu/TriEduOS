import {
  dateChrono,
  defineScheduler,
  Rating,
  schedulerDesiredRetentionMiddleware,
  schedulerFuzzingMiddleware,
  schedulerLearningStepsMiddleware,
  schedulerMaximumIntervalMiddleware,
  schedulerMonotonicIntervalMiddleware,
  schedulerScheduledDaysMiddleware,
  schedulerStatsMiddleware,
  State,
  type Grade,
  type ScheduleStatus,
} from "ts-fsrs";
import { FSRS6Model, migrateFSRS6Parameters } from "ts-fsrs/models/fsrs-6";
import type { FsrsRating, MistakeFsrsState, MistakeMasteryStatus } from "./types";

const LEARNING_STEPS = ["1m", "10m"] as const;
const RELEARNING_STEPS = ["10m"] as const;
const MS_PER_DAY = 86_400_000;
const FALLBACK_CARD_ID = "mistake-card";

const DEFAULT_FSRS_SCHEDULER = defineScheduler({
  model: FSRS6Model,
  chrono: dateChrono,
})
  .use(
    schedulerDesiredRetentionMiddleware,
    schedulerFuzzingMiddleware,
    schedulerStatsMiddleware,
    schedulerScheduledDaysMiddleware,
    schedulerLearningStepsMiddleware,
    schedulerMaximumIntervalMiddleware,
    schedulerMonotonicIntervalMiddleware,
  )
  .create({
    config: {
      fractionalDays: false,
      weights: migrateFSRS6Parameters(),
      enableShortTerm: true,
      numRelearningSteps: RELEARNING_STEPS.length,
      desiredRetention: 0.9,
      learningSteps: [...LEARNING_STEPS],
      relearningSteps: [...RELEARNING_STEPS],
      allowModelOverride: false,
      enableFuzz: false,
      maximumInterval: 365,
    },
  });

type FsrsSchedulerCard = ReturnType<typeof DEFAULT_FSRS_SCHEDULER.newCard>;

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

function stateToScheduleStatus(state: State): ScheduleStatus {
  switch (state) {
    case State.Learning:
    case State.Relearning:
      return "learning";
    case State.Review:
      return "review";
    case State.New:
    default:
      return "new";
  }
}

function toTsFsrsCard(input: FsrsCardInput, now: Date): FsrsSchedulerCard {
  const reps = Number(input.fsrsReps ?? 0);
  const stateVal = Number(input.fsrsState ?? 0);
  if (reps <= 0 && stateVal === 0 && !input.fsrsLastReviewAt) {
    return DEFAULT_FSRS_SCHEDULER.newCard({ now });
  }

  const due = input.dueAt ? new Date(input.dueAt) : now;
  const lastReview = input.fsrsLastReviewAt ? new Date(input.fsrsLastReviewAt) : null;
  const state = (stateVal >= 0 && stateVal <= 3 ? stateVal : State.New) as State;

  return {
    cardId: FALLBACK_CARD_ID,
    dueAt: Number.isNaN(due.getTime()) ? now : due,
    lastReviewAt: lastReview && !Number.isNaN(lastReview.getTime()) ? lastReview : null,
    stability: Number(input.fsrsStability ?? 0),
    difficulty: Number(input.fsrsDifficulty ?? 0),
    scheduledDays: Math.max(0, Math.round(Number(input.fsrsScheduledDays ?? 0))),
    learningStep: Math.max(0, Math.round(Number(input.fsrsLearningSteps ?? 0))),
    reps: Math.max(0, Math.round(reps)),
    lapses: Math.max(0, Math.round(Number(input.fsrsLapses ?? 0))),
    state,
    scheduleStatus: stateToScheduleStatus(state),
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
  if (card.state === State.New || card.reps === 0 || !card.lastReviewAt || card.stability <= 0) {
    return 0;
  }
  try {
    const elapsedDays = Math.max(
      0,
      Math.floor((now.getTime() - card.lastReviewAt.getTime()) / MS_PER_DAY),
    );
    const raw = DEFAULT_FSRS_SCHEDULER.model.forgettingCurve(
      { stability: card.stability, difficulty: card.difficulty },
      elapsedDays,
    );
    if (!Number.isFinite(raw)) return 0;
    return Math.max(0, Math.min(1, Math.round(raw * 10000) / 10000));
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
  const previewByGrade = new Map<Grade, FsrsSchedulerCard>();
  for (const item of DEFAULT_FSRS_SCHEDULER.preview({ card, now })) {
    previewByGrade.set(item.grade, item.card);
  }

  const buildOption = (rating: FsrsRating): FsrsPreviewOption => {
    const grade = ratingToGrade(rating);
    const nextCard = previewByGrade.get(grade);
    if (!nextCard) {
      throw new Error(`Missing FSRS preview result for rating ${rating}`);
    }
    const intervalMinutes = Math.max(
      1,
      Math.round((nextCard.dueAt.getTime() - now.getTime()) / 60000),
    );
    return {
      rating,
      dueAt: nextCard.dueAt.toISOString(),
      scheduledDays: nextCard.scheduledDays,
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
  const { card: nextCard } = DEFAULT_FSRS_SCHEDULER.review({ card, now, grade });

  const fsrsState: MistakeFsrsState = {
    dueAt: nextCard.dueAt.toISOString(),
    state: nextCard.state,
    stability: Math.round(nextCard.stability * 10000) / 10000,
    difficulty: Math.round(nextCard.difficulty * 10000) / 10000,
    reps: nextCard.reps,
    lapses: nextCard.lapses,
    scheduledDays: nextCard.scheduledDays,
    learningSteps: nextCard.learningStep,
    lastReviewAt: now.toISOString(),
    retrievability: computeRetrievability(
      {
        dueAt: nextCard.dueAt.toISOString(),
        fsrsState: nextCard.state,
        fsrsStability: nextCard.stability,
        fsrsDifficulty: nextCard.difficulty,
        fsrsReps: nextCard.reps,
        fsrsLapses: nextCard.lapses,
        fsrsScheduledDays: nextCard.scheduledDays,
        fsrsLearningSteps: nextCard.learningStep,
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
