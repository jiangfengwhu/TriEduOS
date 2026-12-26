import type {
  DayOfWeek,
  MasteryPathNodeStatus,
  StudentAssignmentDetail,
  StudentHubResponse,
  StudentTimetableSlot,
} from "../../shared/types";

export const WEEK_DAYS: DayOfWeek[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const JS_DAY_TO_DOW: DayOfWeek[] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * Shared XP reward constants used across Hero task cards and deriveStudentMotivationalStats.
 */
export const STUDENT_XP_REWARDS = {
  assignment: 60,
  mistakeReview: 25,
} as const;

export function computeStudentTaskCounts(assignments: StudentAssignmentDetail[]): {
  pendingCount: number;
  completedCount: number;
  returnedCount: number;
} {
  let pendingCount = 0;
  let completedCount = 0;
  let returnedCount = 0;
  for (const a of assignments) {
    if (a.submissionStatus === "returned") {
      returnedCount++;
      pendingCount++;
    } else if (a.submissionStatus === "pending") {
      pendingCount++;
    } else if (
      a.submissionStatus === "submitted" ||
      a.submissionStatus === "graded" ||
      a.submissionStatus === "late"
    ) {
      completedCount++;
    }
  }
  return { pendingCount, completedCount, returnedCount };
}

function parseDueAtMs(raw?: string | null): number {
  if (!raw) return Number.POSITIVE_INFINITY;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? Number.POSITIVE_INFINITY : ms;
}

export function sortStudentOverviewTasks(
  assignments: StudentAssignmentDetail[],
  limit = 5,
): StudentAssignmentDetail[] {
  const rank = (status: string): number => {
    switch (status) {
      case "returned":
        return 0;
      case "pending":
        return 1;
      case "late":
        return 2;
      case "submitted":
        return 3;
      default:
        return 4;
    }
  };
  return [...assignments]
    .sort((a, b) => {
      const rankDiff = rank(a.submissionStatus) - rank(b.submissionStatus);
      if (rankDiff !== 0) return rankDiff;
      const dueDiff = parseDueAtMs(a.dueAt) - parseDueAtMs(b.dueAt);
      if (dueDiff !== 0) return dueDiff;
      return a.id.localeCompare(b.id);
    })
    .slice(0, limit);
}

export interface CheckinDayStatus {
  dateKey: string;
  dayOfWeek: DayOfWeek;
  isToday: boolean;
  checkedIn: boolean;
}

export interface StudentMotivationalMetrics {
  totalGoal: number;
  doneGoal: number;
  ratio: number;
  streakDays: number;
  checkedInToday: boolean;
  streakProtected: boolean;
  isGoalCompleted: boolean;
  isEmptyGoal: boolean;
  activeDates: string[];
  last7DaysCheckin: CheckinDayStatus[];
  badges: string[];
  totalXp: number;
}

export interface MasteryPathItem {
  id: string;
  label: string;
  subjectLabel: string;
  subjectCode: string;
  status: MasteryPathNodeStatus;
  pKnowPercent: number;
  attempts: number;
  correctCount: number;
}

/**
 * Builds the student overview mastery path strictly from real BKT observations in hub.knowledgeMastery.
 * Never infers "mastered" from absence of pending assignments or ungraded/low-score submissions.
 */
export function deriveMasteryPathNodes(
  hub: StudentHubResponse | null,
  pick: (zh?: string | null, enText?: string | null) => string,
  limit = 6,
): MasteryPathItem[] {
  const km = hub?.knowledgeMastery;
  if (!km || !Array.isArray(km.nodes) || km.nodes.length === 0) {
    return [];
  }
  return km.nodes.slice(0, limit).map((node) => {
    const status: MasteryPathNodeStatus =
      node.attempts <= 0
        ? "upcoming"
        : node.pKnow >= 0.8 || node.status === "mastered"
          ? "mastered"
          : "in_progress";
    return {
      id: node.nodeId,
      label: pick(node.nameZh, node.nameEn) || node.nodeId,
      subjectLabel: pick(node.subjectZh, node.subjectEn) || node.subjectCode,
      subjectCode: node.subjectCode,
      status,
      pKnowPercent: Math.round(Math.max(0, Math.min(1, node.pKnow)) * 100),
      attempts: node.attempts,
      correctCount: node.correctCount,
    };
  });
}

function formatLocalDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function buildLast7DaysCheckin(
  activeDates: string[],
  now: Date = new Date(),
): CheckinDayStatus[] {
  const activeSet = new Set(activeDates);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const series: CheckinDayStatus[] = [];
  for (let offset = 6; offset >= 0; offset--) {
    const d = new Date(today);
    d.setDate(today.getDate() - offset);
    const dateKey = formatLocalDateKey(d);
    series.push({
      dateKey,
      dayOfWeek: JS_DAY_TO_DOW[d.getDay()] ?? "Mon",
      isToday: offset === 0,
      checkedIn: activeSet.has(dateKey),
    });
  }
  return series;
}

export function deriveStudentMotivationalStats(
  hub: StudentHubResponse | null,
  assignments: StudentAssignmentDetail[],
  pick: (zh?: string | null, enText?: string | null) => string,
  labels: {
    badgeTopSubject: string;
    badgeConsistent: string;
  },
  now: Date = new Date(),
): StudentMotivationalMetrics {
  const dailyActivity = hub?.dailyActivity;
  const streakDays = dailyActivity ? Math.max(0, dailyActivity.streakDays) : 0;
  const checkedInToday = dailyActivity?.checkedInToday ?? false;
  const activeDates = dailyActivity?.activeDates ?? [];
  const last7DaysCheckin = buildLast7DaysCheckin(activeDates, now);
  const yesterdayCheckedIn = last7DaysCheckin[last7DaysCheckin.length - 2]?.checkedIn ?? false;
  const streakProtected = !checkedInToday && (yesterdayCheckedIn || streakDays > 0);
  const doneGoal = dailyActivity ? Math.max(0, dailyActivity.dailyGoal.completed) : 0;
  const totalGoal = dailyActivity ? Math.max(0, dailyActivity.dailyGoal.total) : 0;
  const isEmptyGoal = totalGoal === 0;
  const isGoalCompleted = totalGoal > 0 && doneGoal >= totalGoal;
  const ratio = isEmptyGoal ? 0 : Math.min(1, doneGoal / totalGoal);

  const badges: string[] = [];
  const topGraded = assignments
    .filter((a) => typeof a.score === "number" && a.maxScore > 0)
    .sort((a, b) => (b.score ?? 0) / b.maxScore - (a.score ?? 0) / a.maxScore)[0];
  if (topGraded) {
    const rawCourseName = pick(topGraded.courseNameZh, topGraded.courseNameEn) || "";
    const subjectName = rawCourseName.replace(/（.*?）|\(.*?\)/g, "").trim().slice(0, 6);
    if (subjectName) {
      badges.push(labels.badgeTopSubject.replace("{subject}", subjectName));
    }
  }
  if (streakDays >= 3) {
    badges.push(labels.badgeConsistent);
  }

  const { completedCount } = computeStudentTaskCounts(assignments);
  const masteredMistakes = hub?.mistakesSummary?.mastered ?? 0;
  const totalXp =
    completedCount * STUDENT_XP_REWARDS.assignment +
    masteredMistakes * STUDENT_XP_REWARDS.mistakeReview;

  return {
    totalGoal,
    doneGoal,
    ratio,
    streakDays,
    checkedInToday,
    streakProtected,
    isGoalCompleted,
    isEmptyGoal,
    activeDates,
    last7DaysCheckin,
    badges: badges.slice(0, 2),
    totalXp,
  };
}

export type ScheduleSlotLiveStatus = "in_progress" | "upcoming" | "ended" | "cancelled";

export interface AnalyzedTodaySlot {
  slot: StudentTimetableSlot;
  status: ScheduleSlotLiveStatus;
  startsInMinutes: number | null;
}

export interface TodayScheduleAnalysis {
  todayDow: DayOfWeek;
  todaySlots: AnalyzedTodaySlot[];
  nextUpcomingSlot: {
    slot: StudentTimetableSlot;
    dayOfWeek: DayOfWeek;
    daysAhead: number;
  } | null;
}

export function parseHHMMToMinutes(timeStr: string): number | null {
  const match = /^(\d{1,2}):(\d{2})/.exec((timeStr || "").trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (Number.isNaN(h) || Number.isNaN(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

export function analyzeTodaySchedule(
  timetable: StudentTimetableSlot[],
  now: Date = new Date(),
): TodayScheduleAnalysis {
  const todayDow = JS_DAY_TO_DOW[now.getDay()] ?? "Mon";
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  const rawToday = timetable
    .filter((s) => s.dayOfWeek === todayDow)
    .sort((a, b) => (a.startTime || "").localeCompare(b.startTime || ""));

  let foundFirstUpcoming = false;
  const todaySlots: AnalyzedTodaySlot[] = rawToday.map((slot) => {
    if (slot.isCancelled || slot.overrideType === "cancelled") {
      return { slot, status: "cancelled", startsInMinutes: null };
    }
    const startMin = parseHHMMToMinutes(slot.startTime);
    const endMin = parseHHMMToMinutes(slot.endTime);
    if (startMin !== null && endMin !== null) {
      if (nowMinutes >= startMin && nowMinutes < endMin) {
        return { slot, status: "in_progress", startsInMinutes: 0 };
      }
      if (nowMinutes < startMin) {
        const diff = startMin - nowMinutes;
        const startsInMinutes = !foundFirstUpcoming ? diff : null;
        foundFirstUpcoming = true;
        return { slot, status: "upcoming", startsInMinutes };
      }
      return { slot, status: "ended", startsInMinutes: null };
    }
    return { slot, status: "upcoming", startsInMinutes: null };
  });

  let nextUpcomingSlot: TodayScheduleAnalysis["nextUpcomingSlot"] = null;
  if (todaySlots.length === 0 && timetable.length > 0) {
    const todayIdx = WEEK_DAYS.indexOf(todayDow);
    for (let offset = 1; offset <= 7; offset++) {
      const candidateDay = WEEK_DAYS[(todayIdx + offset) % 7];
      const daySlots = timetable
        .filter((s) => s.dayOfWeek === candidateDay)
        .sort((a, b) => (a.startTime || "").localeCompare(b.startTime || ""));
      if (daySlots.length > 0) {
        nextUpcomingSlot = {
          slot: daySlots[0],
          dayOfWeek: candidateDay,
          daysAhead: offset,
        };
        break;
      }
    }
  }

  return {
    todayDow,
    todaySlots,
    nextUpcomingSlot,
  };
}
