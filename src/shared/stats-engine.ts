import {
  ckmeans,
  interquartileRange,
  linearRegression,
  mean,
  median,
  quantile,
  standardDeviation,
  zScore,
} from "simple-statistics";
import type { ScoreDistributionStats, ScoreTrendStats } from "./types";

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function computeScoreDistribution(rawScores: number[]): ScoreDistributionStats | null {
  const scores = rawScores.filter((v) => Number.isFinite(v));
  if (scores.length === 0) return null;

  const sorted = [...scores].sort((a, b) => a - b);
  const avg = mean(sorted);
  const med = median(sorted);
  const sd = sorted.length >= 2 ? standardDeviation(sorted) : 0;
  const q1 = quantile(sorted, 0.25);
  const q3 = quantile(sorted, 0.75);
  const iqr = sorted.length >= 2 ? interquartileRange(sorted) : 0;

  return {
    count: sorted.length,
    mean: round2(avg),
    median: round2(med),
    stdDev: round2(sd),
    q1: round2(q1),
    q3: round2(q3),
    iqr: round2(iqr),
    min: round2(sorted[0]),
    max: round2(sorted[sorted.length - 1]),
  };
}

export function computeStudentZScore(value: number, distribution: ScoreDistributionStats | null): {
  zScore: number | null;
  isOutlier: boolean;
} {
  if (!distribution || distribution.stdDev <= 0.0001) {
    return { zScore: null, isOutlier: false };
  }
  const z = zScore(value, distribution.mean, distribution.stdDev);
  const rounded = round2(z);
  return {
    zScore: rounded,
    isOutlier: Math.abs(rounded) >= 1.5,
  };
}

export function computeScoreTrendRegression(scorePercents: number[]): ScoreTrendStats | null {
  const valid = scorePercents.filter((v) => Number.isFinite(v));
  if (valid.length < 2) return null;

  const pairs: Array<[number, number]> = valid.map((y, idx) => [idx, y]);
  const reg = linearRegression(pairs);
  const slope = round2(reg.m);
  const intercept = round2(reg.b);
  const direction: "improving" | "stable" | "declining" =
    slope > 1.5 ? "improving" : slope < -1.5 ? "declining" : "stable";

  return {
    slope,
    intercept,
    direction,
  };
}

export function clusterStudentScores(rawScores: number[], maxClusters = 3): number[][] {
  const scores = rawScores.filter((v) => Number.isFinite(v));
  if (scores.length === 0) return [];
  const uniqueCount = new Set(scores).size;
  const k = Math.max(1, Math.min(maxClusters, uniqueCount));
  return ckmeans(scores, k);
}
