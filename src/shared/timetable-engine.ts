import { solve as solveLP, type Model } from "yalps";
import type {
  DayOfWeek,
  HardSoftScore,
  TeacherQuotaAllocationInput,
  TeacherQuotaAllocationResult,
  TimetableConflict,
  TimetableRecommendedSlot,
} from "./types";

export const SCHOOL_DAYS: readonly DayOfWeek[] = ["Mon", "Tue", "Wed", "Thu", "Fri"];
export const ALL_DAYS: readonly DayOfWeek[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export interface PeriodTemplate {
  index: number;
  periodLabel: string;
  startTime: string;
  endTime: string;
  isMorning: boolean;
}

export const DEFAULT_PERIOD_TEMPLATES: readonly PeriodTemplate[] = [
  { index: 0, periodLabel: "第1节 / P1", startTime: "08:00", endTime: "08:45", isMorning: true },
  { index: 1, periodLabel: "第2节 / P2", startTime: "08:55", endTime: "09:40", isMorning: true },
  { index: 2, periodLabel: "第3节 / P3", startTime: "10:00", endTime: "10:45", isMorning: true },
  { index: 3, periodLabel: "第4节 / P4", startTime: "10:55", endTime: "11:40", isMorning: true },
  { index: 4, periodLabel: "第5节 / P5", startTime: "14:00", endTime: "14:45", isMorning: false },
  { index: 5, periodLabel: "第6节 / P6", startTime: "14:55", endTime: "15:40", isMorning: false },
];

export interface TimetableSlotLike {
  id?: string;
  classId: string;
  className?: string;
  teacherUserId: string;
  teacherName?: string;
  dayOfWeek: DayOfWeek;
  periodLabel?: string;
  startTime: string;
  endTime: string;
  subject: string;
  room?: string;
  note?: string;
}

export interface BlockedTimeWindow {
  teacherUserId?: string;
  classId?: string;
  room?: string;
  dayOfWeek: DayOfWeek;
  startTime: string;
  endTime: string;
  reason?: string;
}

export function parseTimeToMinutes(time: string): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!match) return -1;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return -1;
  return hours * 60 + minutes;
}

export function timesOverlap(
  startA: string,
  endA: string,
  startB: string,
  endB: string,
): boolean {
  const a1 = parseTimeToMinutes(startA);
  const a2 = parseTimeToMinutes(endA);
  const b1 = parseTimeToMinutes(startB);
  const b2 = parseTimeToMinutes(endB);
  if (a1 < 0 || a2 <= a1 || b1 < 0 || b2 <= b1) return false;
  return a1 < b2 && b1 < a2;
}

function normalizeRoom(room?: string | null): string {
  return (room ?? "").trim().toLowerCase();
}

/**
 * Shared pure-TS 3D real-time conflict detector (class, teacher, room, blocked windows).
 * Runs identically in Cloudflare Workers and the React client.
 */
export function detectTimetableSlotConflicts(
  candidate: TimetableSlotLike,
  existingSlots: readonly TimetableSlotLike[],
  options?: {
    ignoreSlotId?: string;
    blockedWindows?: readonly BlockedTimeWindow[];
  },
): TimetableConflict[] {
  const conflicts: TimetableConflict[] = [];
  const ignoreId = options?.ignoreSlotId ?? candidate.id;
  const candidateRoom = normalizeRoom(candidate.room);

  for (const slot of existingSlots) {
    if (ignoreId && slot.id && slot.id === ignoreId) continue;
    if (slot.dayOfWeek !== candidate.dayOfWeek) continue;
    if (!timesOverlap(candidate.startTime, candidate.endTime, slot.startTime, slot.endTime)) {
      continue;
    }

    if (slot.classId === candidate.classId) {
      conflicts.push({
        type: "class",
        dayOfWeek: candidate.dayOfWeek,
        startTime: slot.startTime,
        endTime: slot.endTime,
        entityId: candidate.classId,
        entityLabel: slot.className || candidate.className || candidate.classId,
        conflictingSlotId: slot.id,
        conflictingSubject: slot.subject,
        conflictingClassId: slot.classId,
        message: `Class ${slot.className || candidate.classId} already has ${slot.subject} (${slot.startTime}-${slot.endTime})`,
      });
    }

    if (slot.teacherUserId && candidate.teacherUserId && slot.teacherUserId === candidate.teacherUserId) {
      conflicts.push({
        type: "teacher",
        dayOfWeek: candidate.dayOfWeek,
        startTime: slot.startTime,
        endTime: slot.endTime,
        entityId: candidate.teacherUserId,
        entityLabel: slot.teacherName || candidate.teacherName || candidate.teacherUserId,
        conflictingSlotId: slot.id,
        conflictingSubject: slot.subject,
        conflictingClassId: slot.classId,
        message: `Teacher ${slot.teacherName || candidate.teacherUserId} is teaching ${slot.subject} (${slot.startTime}-${slot.endTime})`,
      });
    }

    const slotRoom = normalizeRoom(slot.room);
    if (candidateRoom && slotRoom && candidateRoom === slotRoom) {
      conflicts.push({
        type: "room",
        dayOfWeek: candidate.dayOfWeek,
        startTime: slot.startTime,
        endTime: slot.endTime,
        entityId: candidate.room?.trim() || slotRoom,
        entityLabel: candidate.room?.trim() || slot.room?.trim() || slotRoom,
        conflictingSlotId: slot.id,
        conflictingSubject: slot.subject,
        conflictingClassId: slot.classId,
        message: `Room ${candidate.room?.trim()} is occupied by ${slot.subject} (${slot.startTime}-${slot.endTime})`,
      });
    }
  }

  if (options?.blockedWindows) {
    for (const bw of options.blockedWindows) {
      if (bw.dayOfWeek !== candidate.dayOfWeek) continue;
      if (!timesOverlap(candidate.startTime, candidate.endTime, bw.startTime, bw.endTime)) continue;
      const matchesTeacher = bw.teacherUserId && bw.teacherUserId === candidate.teacherUserId;
      const matchesClass = bw.classId && bw.classId === candidate.classId;
      const matchesRoom = bw.room && normalizeRoom(bw.room) === candidateRoom && candidateRoom !== "";
      if (matchesTeacher || matchesClass || matchesRoom) {
        conflicts.push({
          type: "blocked",
          dayOfWeek: candidate.dayOfWeek,
          startTime: bw.startTime,
          endTime: bw.endTime,
          entityId: bw.teacherUserId || bw.classId || bw.room || "blocked",
          entityLabel: bw.reason || "Blocked window",
          message: `Blocked window (${bw.startTime}-${bw.endTime}): ${bw.reason || "Unavailable"}`,
        });
      }
    }
  }

  return conflicts;
}

interface IndexedSlot {
  slot: TimetableSlotLike;
  startMin: number;
  endMin: number;
  normalizedRoom: string;
}

interface IndexedBlockedWindow {
  window: BlockedTimeWindow;
  startMin: number;
  endMin: number;
  normalizedRoom: string;
}

function indexTimetableSlot(slot: TimetableSlotLike): IndexedSlot | null {
  const startMin = parseTimeToMinutes(slot.startTime);
  const endMin = parseTimeToMinutes(slot.endTime);
  if (startMin < 0 || endMin <= startMin) return null;
  return {
    slot,
    startMin,
    endMin,
    normalizedRoom: normalizeRoom(slot.room),
  };
}

function pushToBucket<K, V>(buckets: Map<K, V[]>, key: K, item: V): void {
  let list = buckets.get(key);
  if (!list) {
    list = [];
    buckets.set(key, list);
  }
  list.push(item);
}

/**
 * Validates an entire batch of slots against each other and any untouched existing slots.
 */
export function detectBatchTimetableConflicts(
  incomingSlots: readonly TimetableSlotLike[],
  untouchedExistingSlots: readonly TimetableSlotLike[] = [],
  blockedWindows?: readonly BlockedTimeWindow[],
): TimetableConflict[] {
  const allConflicts: TimetableConflict[] = [];
  const classBuckets = new Map<string, IndexedSlot[]>();
  const teacherBuckets = new Map<string, IndexedSlot[]>();
  const roomBuckets = new Map<string, IndexedSlot[]>();
  const blockedByDay = new Map<DayOfWeek, IndexedBlockedWindow[]>();

  const addToBuckets = (entry: IndexedSlot): void => {
    const { slot, normalizedRoom } = entry;
    pushToBucket(classBuckets, `${slot.dayOfWeek}:${slot.classId}`, entry);
    if (slot.teacherUserId) {
      pushToBucket(teacherBuckets, `${slot.dayOfWeek}:${slot.teacherUserId}`, entry);
    }
    if (normalizedRoom) {
      pushToBucket(roomBuckets, `${slot.dayOfWeek}:${normalizedRoom}`, entry);
    }
  };

  for (let i = 0; i < untouchedExistingSlots.length; i++) {
    const indexed = indexTimetableSlot(untouchedExistingSlots[i]);
    if (indexed) {
      addToBuckets(indexed);
    }
  }

  if (blockedWindows && blockedWindows.length > 0) {
    for (let i = 0; i < blockedWindows.length; i++) {
      const bw = blockedWindows[i];
      const startMin = parseTimeToMinutes(bw.startTime);
      const endMin = parseTimeToMinutes(bw.endTime);
      if (startMin < 0 || endMin <= startMin) continue;
      pushToBucket(blockedByDay, bw.dayOfWeek, {
        window: bw,
        startMin,
        endMin,
        normalizedRoom: normalizeRoom(bw.room),
      });
    }
  }

  for (let i = 0; i < incomingSlots.length; i++) {
    const slot = incomingSlots[i];
    const slotWithKey: TimetableSlotLike = {
      ...slot,
      id: slot.id || `__incoming_${i}`,
    };
    const indexed = indexTimetableSlot(slotWithKey);
    if (!indexed) continue;

    const ignoreId = slotWithKey.id;
    const { startMin: aStart, endMin: aEnd, normalizedRoom: candidateRoom } = indexed;

    const classBucket = classBuckets.get(`${slotWithKey.dayOfWeek}:${slotWithKey.classId}`);
    if (classBucket) {
      for (let j = 0; j < classBucket.length; j++) {
        const entry = classBucket[j];
        if (ignoreId && entry.slot.id && entry.slot.id === ignoreId) continue;
        if (aStart < entry.endMin && entry.startMin < aEnd) {
          const existing = entry.slot;
          allConflicts.push({
            type: "class",
            dayOfWeek: slotWithKey.dayOfWeek,
            startTime: existing.startTime,
            endTime: existing.endTime,
            entityId: slotWithKey.classId,
            entityLabel: existing.className || slotWithKey.className || slotWithKey.classId,
            conflictingSlotId: existing.id,
            conflictingSubject: existing.subject,
            conflictingClassId: existing.classId,
            message: `Class ${existing.className || slotWithKey.classId} already has ${existing.subject} (${existing.startTime}-${existing.endTime})`,
          });
        }
      }
    }

    if (slotWithKey.teacherUserId) {
      const teacherBucket = teacherBuckets.get(
        `${slotWithKey.dayOfWeek}:${slotWithKey.teacherUserId}`,
      );
      if (teacherBucket) {
        for (let j = 0; j < teacherBucket.length; j++) {
          const entry = teacherBucket[j];
          if (ignoreId && entry.slot.id && entry.slot.id === ignoreId) continue;
          if (aStart < entry.endMin && entry.startMin < aEnd) {
            const existing = entry.slot;
            allConflicts.push({
              type: "teacher",
              dayOfWeek: slotWithKey.dayOfWeek,
              startTime: existing.startTime,
              endTime: existing.endTime,
              entityId: slotWithKey.teacherUserId,
              entityLabel:
                existing.teacherName || slotWithKey.teacherName || slotWithKey.teacherUserId,
              conflictingSlotId: existing.id,
              conflictingSubject: existing.subject,
              conflictingClassId: existing.classId,
              message: `Teacher ${existing.teacherName || slotWithKey.teacherUserId} is teaching ${existing.subject} (${existing.startTime}-${existing.endTime})`,
            });
          }
        }
      }
    }

    if (candidateRoom) {
      const roomBucket = roomBuckets.get(`${slotWithKey.dayOfWeek}:${candidateRoom}`);
      if (roomBucket) {
        const trimmedCandidateRoom = slotWithKey.room?.trim();
        for (let j = 0; j < roomBucket.length; j++) {
          const entry = roomBucket[j];
          if (ignoreId && entry.slot.id && entry.slot.id === ignoreId) continue;
          if (aStart < entry.endMin && entry.startMin < aEnd) {
            const existing = entry.slot;
            allConflicts.push({
              type: "room",
              dayOfWeek: slotWithKey.dayOfWeek,
              startTime: existing.startTime,
              endTime: existing.endTime,
              entityId: trimmedCandidateRoom || entry.normalizedRoom,
              entityLabel: trimmedCandidateRoom || existing.room?.trim() || entry.normalizedRoom,
              conflictingSlotId: existing.id,
              conflictingSubject: existing.subject,
              conflictingClassId: existing.classId,
              message: `Room ${trimmedCandidateRoom} is occupied by ${existing.subject} (${existing.startTime}-${existing.endTime})`,
            });
          }
        }
      }
    }

    const dayBlocked = blockedByDay.get(slotWithKey.dayOfWeek);
    if (dayBlocked) {
      for (let j = 0; j < dayBlocked.length; j++) {
        const bwEntry = dayBlocked[j];
        if (!(aStart < bwEntry.endMin && bwEntry.startMin < aEnd)) continue;
        const bw = bwEntry.window;
        const matchesTeacher = bw.teacherUserId && bw.teacherUserId === slotWithKey.teacherUserId;
        const matchesClass = bw.classId && bw.classId === slotWithKey.classId;
        const matchesRoom =
          bw.room && bwEntry.normalizedRoom === candidateRoom && candidateRoom !== "";
        if (matchesTeacher || matchesClass || matchesRoom) {
          allConflicts.push({
            type: "blocked",
            dayOfWeek: slotWithKey.dayOfWeek,
            startTime: bw.startTime,
            endTime: bw.endTime,
            entityId: bw.teacherUserId || bw.classId || bw.room || "blocked",
            entityLabel: bw.reason || "Blocked window",
            message: `Blocked window (${bw.startTime}-${bw.endTime}): ${bw.reason || "Unavailable"}`,
          });
        }
      }
    }

    addToBuckets(indexed);
  }
  return allConflicts;
}

/**
 * Suggests conflict-free time slots for a given class/teacher/room across Mon–Fri.
 */
export function recommendAvailableSlots(
  params: {
    classId: string;
    teacherUserId: string;
    room?: string;
    ignoreSlotId?: string;
  },
  existingSlots: readonly TimetableSlotLike[],
  templates: readonly PeriodTemplate[] = DEFAULT_PERIOD_TEMPLATES,
  maxSuggestions = 6,
): TimetableRecommendedSlot[] {
  const suggestions: TimetableRecommendedSlot[] = [];
  for (const day of SCHOOL_DAYS) {
    for (const tpl of templates) {
      const conflicts = detectTimetableSlotConflicts(
        {
          id: params.ignoreSlotId,
          classId: params.classId,
          teacherUserId: params.teacherUserId,
          dayOfWeek: day,
          startTime: tpl.startTime,
          endTime: tpl.endTime,
          subject: "",
          room: params.room,
        },
        existingSlots,
        { ignoreSlotId: params.ignoreSlotId },
      );
      if (conflicts.length === 0) {
        suggestions.push({
          dayOfWeek: day,
          periodLabel: tpl.periodLabel,
          startTime: tpl.startTime,
          endTime: tpl.endTime,
        });
        if (suggestions.length >= maxSuggestions) return suggestions;
      }
    }
  }
  return suggestions;
}

// ==================== Two-Phase Heuristic Timetable Solver (Timefold-inspired HardSoftScore) ====================

export interface AutoScheduleLessonDemand {
  classId: string;
  className?: string;
  subject: string;
  teacherUserId: string;
  teacherName?: string;
  room?: string;
  weeklyPeriods: number;
  isCoreSubject?: boolean;
}

export interface AutoScheduleInput {
  demands: AutoScheduleLessonDemand[];
  days?: DayOfWeek[];
  periods?: PeriodTemplate[];
  blockedWindows?: BlockedTimeWindow[];
  maxLocalSearchIterations?: number;
  seed?: number;
}

export interface AutoScheduleProgress {
  phase: "construction" | "local_search" | "done";
  iteration: number;
  score: HardSoftScore;
}

export interface AutoScheduleResult {
  slots: TimetableSlotLike[];
  initialScore: HardSoftScore;
  finalScore: HardSoftScore;
  conflicts: TimetableConflict[];
  durationMs: number;
  iterations: number;
}

interface LessonUnit {
  unitIndex: number;
  classId: string;
  className?: string;
  subject: string;
  teacherUserId: string;
  teacherName?: string;
  room: string;
  isCoreSubject: boolean;
}

function isCoreSubjectName(subject: string): boolean {
  const s = subject.toLowerCase();
  return (
    s.includes("数学") ||
    s.includes("math") ||
    s.includes("语文") ||
    s.includes("chinese") ||
    s.includes("英语") ||
    s.includes("english") ||
    s.includes("物理") ||
    s.includes("physics")
  );
}

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Evaluates HardSoftScore for a full schedule:
 * - Hard score: negative count of class/teacher/room overlaps and blocked-window violations.
 * - Soft score: rewards core subjects in morning, balanced daily teacher load, and minimal gaps.
 */
export function evaluateScheduleScore(
  assignments: Int32Array,
  units: readonly LessonUnit[],
  days: readonly DayOfWeek[],
  periods: readonly PeriodTemplate[],
  blockedMask: Uint8Array,
): HardSoftScore {
  const numSlots = days.length * periods.length;
  const numDays = days.length;
  const numPeriods = periods.length;

  let hardScore = 0;
  let softScore = 0;

  const classSlotCounts = new Map<string, number>();
  const teacherSlotCounts = new Map<string, number>();
  const roomSlotCounts = new Map<string, number>();
  const teacherDayCounts = new Map<string, number>();
  const classDayPeriods = new Map<string, number[]>();
  const classDaySubjects = new Map<string, Map<string, number>>();

  for (let i = 0; i < units.length; i++) {
    const slotIdx = assignments[i];
    if (slotIdx < 0 || slotIdx >= numSlots) {
      hardScore -= 10;
      continue;
    }
    const unit = units[i];
    if (blockedMask[i * numSlots + slotIdx] === 1) {
      hardScore -= 1;
    }

    const ck = `${unit.classId}|${slotIdx}`;
    const cPrev = classSlotCounts.get(ck) ?? 0;
    if (cPrev > 0) hardScore -= 1;
    classSlotCounts.set(ck, cPrev + 1);

    const tk = `${unit.teacherUserId}|${slotIdx}`;
    const tPrev = teacherSlotCounts.get(tk) ?? 0;
    if (tPrev > 0) hardScore -= 1;
    teacherSlotCounts.set(tk, tPrev + 1);

    if (unit.room) {
      const rk = `${unit.room}|${slotIdx}`;
      const rPrev = roomSlotCounts.get(rk) ?? 0;
      if (rPrev > 0) hardScore -= 1;
      roomSlotCounts.set(rk, rPrev + 1);
    }

    const dayIdx = Math.floor(slotIdx / numPeriods);
    const periodIdx = slotIdx % numPeriods;

    // Soft 1: Core subjects preferred in morning
    if (unit.isCoreSubject) {
      softScore += periods[periodIdx].isMorning ? 4 : -2;
    }

    // Soft 2: Track teacher daily load
    const tdKey = `${unit.teacherUserId}|${dayIdx}`;
    teacherDayCounts.set(tdKey, (teacherDayCounts.get(tdKey) ?? 0) + 1);

    // Soft 3: Track class day periods for gap minimization
    const cdKey = `${unit.classId}|${dayIdx}`;
    let pList = classDayPeriods.get(cdKey);
    if (!pList) {
      pList = [];
      classDayPeriods.set(cdKey, pList);
    }
    pList.push(periodIdx);

    // Soft 4: Avoid repeating same subject too many times on same day
    let subjMap = classDaySubjects.get(cdKey);
    if (!subjMap) {
      subjMap = new Map();
      classDaySubjects.set(cdKey, subjMap);
    }
    const prevSubjCount = subjMap.get(unit.subject) ?? 0;
    if (prevSubjCount >= 2) {
      softScore -= 3;
    } else if (prevSubjCount === 1) {
      softScore -= 1;
    }
    subjMap.set(unit.subject, prevSubjCount + 1);
  }

  // Penalize uneven teacher daily load (> 4 periods/day)
  for (const count of teacherDayCounts.values()) {
    if (count > 4) {
      softScore -= (count - 4) * 4;
    }
  }

  // Penalize idle gaps inside a class's day
  for (const pList of classDayPeriods.values()) {
    if (pList.length <= 1) continue;
    pList.sort((a, b) => a - b);
    const span = pList[pList.length - 1] - pList[0] + 1;
    const gaps = span - pList.length;
    if (gaps > 0) {
      softScore -= gaps * 2;
    }
  }

  // Small bonus for using days evenly
  if (numDays > 0) {
    softScore += 0;
  }

  return { hardScore, softScore };
}

/**
 * Pure TypeScript two-phase heuristic timetable solver:
 * Phase 1: Minimum Remaining Values (MRV) greedy construction with conflict-free slot selection.
 * Phase 2: Simulated Annealing local search optimizing HardSoftScore (hard constraints first, then soft).
 */
export function solveTimetableHeuristic(
  input: AutoScheduleInput,
  onProgress?: (progress: AutoScheduleProgress) => void,
): AutoScheduleResult {
  const startMs = Date.now();
  const days = input.days && input.days.length > 0 ? input.days : [...SCHOOL_DAYS];
  const periods =
    input.periods && input.periods.length > 0 ? input.periods : [...DEFAULT_PERIOD_TEMPLATES];
  const numSlots = days.length * periods.length;
  const numPeriods = periods.length;
  const rand = createMulberry32(input.seed ?? 202607);

  // Expand demands into atomic lesson units
  const units: LessonUnit[] = [];
  for (const d of input.demands) {
    const count = Math.max(0, Math.floor(d.weeklyPeriods));
    const room = normalizeRoom(d.room);
    const isCore = d.isCoreSubject ?? isCoreSubjectName(d.subject);
    for (let k = 0; k < count; k++) {
      units.push({
        unitIndex: units.length,
        classId: d.classId,
        className: d.className,
        subject: d.subject,
        teacherUserId: d.teacherUserId,
        teacherName: d.teacherName,
        room,
        isCoreSubject: isCore,
      });
    }
  }

  const numUnits = units.length;
  if (numUnits === 0) {
    return {
      slots: [],
      initialScore: { hardScore: 0, softScore: 0 },
      finalScore: { hardScore: 0, softScore: 0 },
      conflicts: [],
      durationMs: Date.now() - startMs,
      iterations: 0,
    };
  }

  // Precompute blocked window bitmask
  const blockedMask = new Uint8Array(numUnits * numSlots);
  if (input.blockedWindows && input.blockedWindows.length > 0) {
    for (let u = 0; u < numUnits; u++) {
      const unit = units[u];
      for (let s = 0; s < numSlots; s++) {
        const day = days[Math.floor(s / numPeriods)];
        const period = periods[s % numPeriods];
        for (const bw of input.blockedWindows) {
          if (bw.dayOfWeek !== day) continue;
          if (!timesOverlap(period.startTime, period.endTime, bw.startTime, bw.endTime)) continue;
          if (
            (bw.teacherUserId && bw.teacherUserId === unit.teacherUserId) ||
            (bw.classId && bw.classId === unit.classId) ||
            (bw.room && unit.room && normalizeRoom(bw.room) === unit.room)
          ) {
            blockedMask[u * numSlots + s] = 1;
            break;
          }
        }
      }
    }
  }

  // Phase 1: MRV-ordered construction
  // Map entity IDs to dense integer indices for O(1) conflict checks
  const classIndexMap = new Map<string, number>();
  const teacherIndexMap = new Map<string, number>();
  const roomIndexMap = new Map<string, number>();
  const unitClassIdx = new Int32Array(numUnits);
  const unitTeacherIdx = new Int32Array(numUnits);
  const unitRoomIdx = new Int32Array(numUnits);
  const teacherLoadTotal = new Int32Array(numUnits + 1);

  for (let i = 0; i < numUnits; i++) {
    const u = units[i];
    if (!classIndexMap.has(u.classId)) classIndexMap.set(u.classId, classIndexMap.size);
    unitClassIdx[i] = classIndexMap.get(u.classId)!;

    if (!teacherIndexMap.has(u.teacherUserId)) {
      teacherIndexMap.set(u.teacherUserId, teacherIndexMap.size);
    }
    const tIdx = teacherIndexMap.get(u.teacherUserId)!;
    unitTeacherIdx[i] = tIdx;
    teacherLoadTotal[tIdx] += 1;

    if (u.room) {
      if (!roomIndexMap.has(u.room)) roomIndexMap.set(u.room, roomIndexMap.size);
      unitRoomIdx[i] = roomIndexMap.get(u.room)!;
    } else {
      unitRoomIdx[i] = -1;
    }
  }

  const numClasses = classIndexMap.size;
  const numTeachers = teacherIndexMap.size;
  const numRooms = roomIndexMap.size;

  const classUsed = new Uint16Array(numClasses * numSlots);
  const teacherUsed = new Uint16Array(numTeachers * numSlots);
  const roomUsed = new Uint16Array(Math.max(1, numRooms) * numSlots);

  // Order units by most constrained first (highest teacher load + room + core)
  const order = Array.from({ length: numUnits }, (_, idx) => idx).sort((a, b) => {
    const scoreA =
      teacherLoadTotal[unitTeacherIdx[a]] * 3 +
      (unitRoomIdx[a] >= 0 ? 4 : 0) +
      (units[a].isCoreSubject ? 2 : 0);
    const scoreB =
      teacherLoadTotal[unitTeacherIdx[b]] * 3 +
      (unitRoomIdx[b] >= 0 ? 4 : 0) +
      (units[b].isCoreSubject ? 2 : 0);
    return scoreB - scoreA;
  });

  const assignments = new Int32Array(numUnits).fill(-1);

  const slotConflictCost = (uIdx: number, s: number): number => {
    let cost = 0;
    if (blockedMask[uIdx * numSlots + s] === 1) cost += 2;
    if (classUsed[unitClassIdx[uIdx] * numSlots + s] > 0) cost += 1;
    if (teacherUsed[unitTeacherIdx[uIdx] * numSlots + s] > 0) cost += 1;
    const rIdx = unitRoomIdx[uIdx];
    if (rIdx >= 0 && roomUsed[rIdx * numSlots + s] > 0) cost += 1;
    return cost;
  };

  for (const uIdx of order) {
    let bestSlot = 0;
    let bestHard = Number.POSITIVE_INFINITY;
    let bestSoftTie = Number.NEGATIVE_INFINITY;
    const startOffset = Math.floor(rand() * numSlots);

    for (let step = 0; step < numSlots; step++) {
      const s = (startOffset + step) % numSlots;
      const hard = slotConflictCost(uIdx, s);
      const periodIdx = s % numPeriods;
      const softTie = units[uIdx].isCoreSubject
        ? periods[periodIdx].isMorning
          ? 2
          : 0
        : periods[periodIdx].isMorning
          ? 0
          : 1;

      if (hard < bestHard || (hard === bestHard && softTie > bestSoftTie)) {
        bestHard = hard;
        bestSoftTie = softTie;
        bestSlot = s;
        if (hard === 0 && softTie >= 2) break;
      }
    }

    assignments[uIdx] = bestSlot;
    classUsed[unitClassIdx[uIdx] * numSlots + bestSlot] += 1;
    teacherUsed[unitTeacherIdx[uIdx] * numSlots + bestSlot] += 1;
    if (unitRoomIdx[uIdx] >= 0) {
      roomUsed[unitRoomIdx[uIdx] * numSlots + bestSlot] += 1;
    }
  }

  const initialScore = evaluateScheduleScore(assignments, units, days, periods, blockedMask);
  onProgress?.({ phase: "construction", iteration: 0, score: initialScore });

  // Phase 2: Fast incremental-conflict Simulated Annealing local search
  const maxIterations = Math.min(
    input.maxLocalSearchIterations ?? Math.max(800, Math.min(4000, numUnits * 12)),
    8000,
  );
  let currentHard = initialScore.hardScore;
  let currentSoft = initialScore.softScore;
  const bestAssignments = new Int32Array(assignments);
  let bestHard = currentHard;
  let bestSoft = currentSoft;

  const teacherDayCount = new Int16Array(numTeachers * days.length);
  for (let i = 0; i < numUnits; i++) {
    const d = Math.floor(assignments[i] / numPeriods);
    teacherDayCount[unitTeacherIdx[i] * days.length + d] += 1;
  }

  const unitSlotHardDelta = (uIdx: number, oldS: number, newS: number): number => {
    const cIdx = unitClassIdx[uIdx];
    const tIdx = unitTeacherIdx[uIdx];
    const rIdx = unitRoomIdx[uIdx];

    let oldConflicts = blockedMask[uIdx * numSlots + oldS];
    if (classUsed[cIdx * numSlots + oldS] > 1) oldConflicts += 1;
    if (teacherUsed[tIdx * numSlots + oldS] > 1) oldConflicts += 1;
    if (rIdx >= 0 && roomUsed[rIdx * numSlots + oldS] > 1) oldConflicts += 1;

    let newConflicts = blockedMask[uIdx * numSlots + newS];
    if (classUsed[cIdx * numSlots + newS] > 0) newConflicts += 1;
    if (teacherUsed[tIdx * numSlots + newS] > 0) newConflicts += 1;
    if (rIdx >= 0 && roomUsed[rIdx * numSlots + newS] > 0) newConflicts += 1;

    // hardScore is negative conflicts, so delta = oldConflicts - newConflicts
    return oldConflicts - newConflicts;
  };

  const unitSlotSoftDelta = (uIdx: number, oldS: number, newS: number): number => {
    const unit = units[uIdx];
    let delta = 0;
    const oldP = oldS % numPeriods;
    const newP = newS % numPeriods;
    if (unit.isCoreSubject) {
      const oldMorning = periods[oldP].isMorning ? 4 : -2;
      const newMorning = periods[newP].isMorning ? 4 : -2;
      delta += newMorning - oldMorning;
    }

    const oldD = Math.floor(oldS / numPeriods);
    const newD = Math.floor(newS / numPeriods);
    if (oldD !== newD) {
      const tIdx = unitTeacherIdx[uIdx];
      const oldLoad = teacherDayCount[tIdx * days.length + oldD];
      const newLoad = teacherDayCount[tIdx * days.length + newD];
      const oldPenalty = oldLoad > 4 ? (oldLoad - 4) * 4 : 0;
      const newPenalty = newLoad > 4 ? (newLoad - 4) * 4 : 0;
      const afterOldPenalty = oldLoad - 1 > 4 ? (oldLoad - 5) * 4 : 0;
      const afterNewPenalty = newLoad + 1 > 4 ? (newLoad - 3) * 4 : 0;
      delta += oldPenalty + newPenalty - (afterOldPenalty + afterNewPenalty);
    }
    return delta;
  };

  const applyMove = (uIdx: number, newS: number) => {
    const oldS = assignments[uIdx];
    if (oldS === newS) return;
    const cIdx = unitClassIdx[uIdx];
    const tIdx = unitTeacherIdx[uIdx];
    const rIdx = unitRoomIdx[uIdx];

    classUsed[cIdx * numSlots + oldS] -= 1;
    teacherUsed[tIdx * numSlots + oldS] -= 1;
    if (rIdx >= 0) roomUsed[rIdx * numSlots + oldS] -= 1;
    teacherDayCount[tIdx * days.length + Math.floor(oldS / numPeriods)] -= 1;

    assignments[uIdx] = newS;
    classUsed[cIdx * numSlots + newS] += 1;
    teacherUsed[tIdx * numSlots + newS] += 1;
    if (rIdx >= 0) roomUsed[rIdx * numSlots + newS] += 1;
    teacherDayCount[tIdx * days.length + Math.floor(newS / numPeriods)] += 1;
  };

  // Group units by class for fast O(periods) intra-class 2-opt swap moves
  const unitsByClass: number[][] = Array.from({ length: numClasses }, () => []);
  for (let i = 0; i < numUnits; i++) {
    unitsByClass[unitClassIdx[i]].push(i);
  }

  const unitHasConflict = (uIdx: number): boolean => {
    const s = assignments[uIdx];
    const cIdx = unitClassIdx[uIdx];
    const tIdx = unitTeacherIdx[uIdx];
    const rIdx = unitRoomIdx[uIdx];
    return (
      blockedMask[uIdx * numSlots + s] === 1 ||
      classUsed[cIdx * numSlots + s] > 1 ||
      teacherUsed[tIdx * numSlots + s] > 1 ||
      (rIdx >= 0 && roomUsed[rIdx * numSlots + s] > 1)
    );
  };

  // Targeted hard-conflict repair (handles 100%-dense 30-class schedules via single move + intra-class swap)
  if (currentHard < 0) {
    for (let pass = 0; pass < 30 && currentHard < 0; pass++) {
      let improved = false;
      for (let i = 0; i < numUnits && currentHard < 0; i++) {
        const uIdx = order[i];
        if (!unitHasConflict(uIdx)) continue;
        const oldS = assignments[uIdx];

        // 1) Try best single-unit move
        let bestDelta = 0;
        let bestS = -1;
        for (let s = 0; s < numSlots; s++) {
          if (s === oldS) continue;
          const d = unitSlotHardDelta(uIdx, oldS, s);
          if (d > bestDelta) {
            bestDelta = d;
            bestS = s;
          }
        }
        if (bestS >= 0) {
          const dSoft = unitSlotSoftDelta(uIdx, oldS, bestS);
          applyMove(uIdx, bestS);
          currentHard += bestDelta;
          currentSoft += dSoft;
          improved = true;
          continue;
        }

        // 2) Try intra-class 2-opt swap (crucial when class timetable is 100% full)
        const cUnits = unitsByClass[unitClassIdx[uIdx]];
        let bestSwapV = -1;
        let bestSwapHard = 0;
        for (const vIdx of cUnits) {
          if (vIdx === uIdx) continue;
          const sU = assignments[uIdx];
          const sV = assignments[vIdx];
          if (sU === sV) continue;

          // Compute exact hard delta of swapping uIdx <-> vIdx
          const d1 = unitSlotHardDelta(uIdx, sU, sV);
          applyMove(uIdx, sV);
          const d2 = unitSlotHardDelta(vIdx, sV, sU);
          applyMove(uIdx, sU);
          const totalHardDelta = d1 + d2;
          if (totalHardDelta > bestSwapHard) {
            bestSwapHard = totalHardDelta;
            bestSwapV = vIdx;
          }
        }
        if (bestSwapV >= 0) {
          const sU = assignments[uIdx];
          const sV = assignments[bestSwapV];
          const dHard1 = unitSlotHardDelta(uIdx, sU, sV);
          const dSoft1 = unitSlotSoftDelta(uIdx, sU, sV);
          applyMove(uIdx, sV);
          const dHard2 = unitSlotHardDelta(bestSwapV, sV, sU);
          const dSoft2 = unitSlotSoftDelta(bestSwapV, sV, sU);
          applyMove(bestSwapV, sU);
          currentHard += dHard1 + dHard2;
          currentSoft += dSoft1 + dSoft2;
          improved = true;
        }
      }
      if (!improved) break;
    }

    const repaired = evaluateScheduleScore(assignments, units, days, periods, blockedMask);
    currentHard = repaired.hardScore;
    currentSoft = repaired.softScore;
    if (currentHard > bestHard || (currentHard === bestHard && currentSoft > bestSoft)) {
      bestHard = currentHard;
      bestSoft = currentSoft;
      bestAssignments.set(assignments);
    }
  }

  let temperature = 8.0;
  const coolingRate = 0.9985;

  for (let iter = 1; iter <= maxIterations; iter++) {
    const uIdx = Math.floor(rand() * numUnits);
    const oldS = assignments[uIdx];

    // 50% intra-class 2-opt swap (works even on 100%-dense schedules), 50% single-unit move
    const cUnits = unitsByClass[unitClassIdx[uIdx]];
    if (cUnits.length > 1 && rand() < 0.5) {
      const vIdx = cUnits[Math.floor(rand() * cUnits.length)];
      if (vIdx !== uIdx && assignments[vIdx] !== oldS) {
        const sV = assignments[vIdx];
        const dHard1 = unitSlotHardDelta(uIdx, oldS, sV);
        const dSoft1 = unitSlotSoftDelta(uIdx, oldS, sV);
        applyMove(uIdx, sV);
        const dHard2 = unitSlotHardDelta(vIdx, sV, oldS);
        const dSoft2 = unitSlotSoftDelta(vIdx, sV, oldS);
        const dHard = dHard1 + dHard2;
        const dSoft = dSoft1 + dSoft2;

        const accept =
          dHard > 0 ||
          (dHard === 0 && (dSoft >= 0 || rand() < Math.exp(dSoft / Math.max(0.1, temperature))));

        if (accept) {
          applyMove(vIdx, oldS);
          currentHard += dHard;
          currentSoft += dSoft;
          if (currentHard > bestHard || (currentHard === bestHard && currentSoft > bestSoft)) {
            bestHard = currentHard;
            bestSoft = currentSoft;
            bestAssignments.set(assignments);
          }
        } else {
          // Revert uIdx
          applyMove(uIdx, oldS);
        }
      }
    } else {
      const newS = Math.floor(rand() * numSlots);
      if (newS !== oldS) {
        const dHard = unitSlotHardDelta(uIdx, oldS, newS);
        const dSoft = unitSlotSoftDelta(uIdx, oldS, newS);

        const accept =
          dHard > 0 ||
          (dHard === 0 && (dSoft >= 0 || rand() < Math.exp(dSoft / Math.max(0.1, temperature))));

        if (accept) {
          applyMove(uIdx, newS);
          currentHard += dHard;
          currentSoft += dSoft;

          if (currentHard > bestHard || (currentHard === bestHard && currentSoft > bestSoft)) {
            bestHard = currentHard;
            bestSoft = currentSoft;
            bestAssignments.set(assignments);
          }
        }
      }
    }

    temperature *= coolingRate;

    if (onProgress && iter % 500 === 0) {
      onProgress({
        phase: "local_search",
        iteration: iter,
        score: { hardScore: bestHard, softScore: bestSoft },
      });
    }
  }

  const finalScore = evaluateScheduleScore(bestAssignments, units, days, periods, blockedMask);
  const resultSlots: TimetableSlotLike[] = units.map((u, idx) => {
    const s = bestAssignments[idx];
    const dayIdx = Math.floor(s / numPeriods);
    const periodIdx = s % numPeriods;
    const period = periods[periodIdx];
    return {
      id: `auto_${idx + 1}`,
      classId: u.classId,
      className: u.className,
      teacherUserId: u.teacherUserId,
      teacherName: u.teacherName,
      dayOfWeek: days[dayIdx],
      periodLabel: period.periodLabel,
      startTime: period.startTime,
      endTime: period.endTime,
      subject: u.subject,
      room: u.room ? u.room.toUpperCase() : "",
      note: "",
    };
  });

  const conflicts = detectBatchTimetableConflicts(resultSlots, [], input.blockedWindows);
  onProgress?.({ phase: "done", iteration: maxIterations, score: finalScore });

  return {
    slots: resultSlots,
    initialScore,
    finalScore,
    conflicts,
    durationMs: Date.now() - startMs,
    iterations: maxIterations,
  };
}

// ==================== Lightweight LP/ILP Teacher Quota & Elective Allocator (YALPS 0.6.4, MIT) ====================

/**
 * Solves teacher weekly period quota / elective assignment subproblems using MIT-licensed yalps@0.6.4.
 * Assigns each (classId, subject) requirement to eligible teachers while respecting maxWeeklyPeriods
 * and balancing teacher loads + subject preferences.
 */
export function allocateTeacherQuotasWithYALPS(
  input: TeacherQuotaAllocationInput,
): TeacherQuotaAllocationResult {
  if (input.teachers.length === 0 || input.requirements.length === 0) {
    return {
      feasible: true,
      status: "optimal",
      assignments: [],
      teacherLoads: {},
    };
  }

  const constraints: Record<string, { equal?: number; max?: number; min?: number }> = {};
  const variables: Record<string, Record<string, number>> = {};
  const integers: string[] = [];

  const teacherMap = new Map(input.teachers.map((t) => [t.teacherId, t]));

  // Teacher max capacity constraints
  for (const teacher of input.teachers) {
    constraints[`cap_${teacher.teacherId}`] = { max: Math.max(0, teacher.maxWeeklyPeriods) };
  }

  const varMeta = new Map<
    string,
    { classId: string; subject: string; teacherId: string; periods: number }
  >();

  // Each requirement must be assigned to exactly 1 eligible teacher (binary choice)
  input.requirements.forEach((req, rIdx) => {
    const reqKey = `req_${rIdx}`;
    constraints[reqKey] = { equal: 1 };

    const eligible = req.eligibleTeacherIds.filter((tid) => teacherMap.has(tid));
    eligible.forEach((teacherId, tOrder) => {
      const teacher = teacherMap.get(teacherId)!;
      const varName = `x_${rIdx}_${teacherId}`;
      const prefersSubject =
        teacher.preferredSubjects?.some(
          (s) => s.trim().toLowerCase() === req.subject.trim().toLowerCase(),
        ) ?? false;
      // Objective score: prefer matching subjects and teachers with higher remaining capacity
      const score = (prefersSubject ? 100 : 60) + teacher.maxWeeklyPeriods * 0.5 - tOrder * 0.01;

      variables[varName] = {
        score,
        [reqKey]: 1,
        [`cap_${teacherId}`]: req.weeklyPeriods,
      };
      integers.push(varName);
      varMeta.set(varName, {
        classId: req.classId,
        subject: req.subject,
        teacherId,
        periods: req.weeklyPeriods,
      });
    });
  });

  const model: Model = {
    direction: "maximize",
    objective: "score",
    constraints,
    variables,
    integers,
  };

  const solution = solveLP(model);
  const teacherLoads: Record<string, number> = {};
  for (const t of input.teachers) {
    teacherLoads[t.teacherId] = 0;
  }

  const assignments: TeacherQuotaAllocationResult["assignments"] = [];
  if (solution.status === "optimal") {
    for (const [varName, value] of solution.variables) {
      if (value >= 0.5) {
        const meta = varMeta.get(varName);
        if (meta) {
          assignments.push(meta);
          teacherLoads[meta.teacherId] = (teacherLoads[meta.teacherId] ?? 0) + meta.periods;
        }
      }
    }
  }

  return {
    feasible: solution.status === "optimal",
    status: solution.status,
    assignments,
    teacherLoads,
  };
}
