import {
  Award,
  Check,
  Clock,
  Dices,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Shuffle,
  Sparkles,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  BehaviorLog,
  BehaviorRule,
  ClassStudentSummary,
  StudentBehaviorTotal,
} from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import {
  awardClassroomBehavior,
  createBehaviorRule,
  deleteBehaviorRule,
  fetchClassBehaviorSummary,
} from "../../lib/api";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { Sheet } from "../ui/Sheet";
import { useConfirm } from "../ui/ConfirmDialog";
import { EmptyState } from "../ui/EmptyState";

interface ClassroomToolkitDrawerProps {
  open: boolean;
  onClose: () => void;
  classId: string;
  classNameLabel: string;
  students: ClassStudentSummary[];
  attendanceStatuses?: Record<string, "present" | "late" | "absent" | "excused">;
  timetableSlotId?: string;
  initialTab?: "random" | "groups" | "timer" | "behavior";
}

function playGentleChime() {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.18);
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.55);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.6);
  } catch {
    // Audio playback may be blocked by browser policy; ignore gracefully.
  }
}

export function computeRemainingTimerSeconds(endAtMs: number, nowMs: number): number {
  const remainingMs = endAtMs - nowMs;
  if (remainingMs <= 0) return 0;
  return Math.ceil(remainingMs / 1000);
}

export function ClassroomToolkitDrawer({
  open,
  onClose,
  classId,
  classNameLabel,
  students,
  attendanceStatuses,
  timetableSlotId = "",
  initialTab = "random",
}: ClassroomToolkitDrawerProps) {
  const { t, pick } = useI18n();
  const confirm = useConfirm();
  const titleId = useId();
  const [confirmingRuleDelete, setConfirmingRuleDelete] = useState(false);
  // Focus trap, Escape (paused during rule-delete ConfirmDialog) & backdrop handled by Sheet

  const [activeTab, setActiveTab] = useState<"random" | "groups" | "timer" | "behavior">(initialTab);
  const [fullscreen, setFullscreen] = useState(false);

  // ---------------- Random Picker State ----------------
  const [excludeAbsent, setExcludeAbsent] = useState(true);
  const [pickedIds, setPickedIds] = useState<string[]>([]);
  const [currentPickedId, setCurrentPickedId] = useState<string | null>(null);
  const [isRolling, setIsRolling] = useState(false);
  const rollTimerRef = useRef<number | null>(null);

  const clearRandomRollTimer = useCallback(() => {
    if (rollTimerRef.current !== null && typeof window !== "undefined") {
      window.clearInterval(rollTimerRef.current);
      rollTimerRef.current = null;
    }
    setIsRolling(false);
  }, []);

  const eligibleStudents = useMemo(() => {
    if (!excludeAbsent || !attendanceStatuses) return students;
    return students.filter((s) => {
      const st = attendanceStatuses[s.studentId];
      return st !== "absent" && st !== "excused";
    });
  }, [students, excludeAbsent, attendanceStatuses]);

  const remainingStudents = useMemo(
    () => eligibleStudents.filter((s) => !pickedIds.includes(s.studentId)),
    [eligibleStudents, pickedIds],
  );

  const currentPickedStudent = useMemo(
    () => students.find((s) => s.studentId === currentPickedId) ?? null,
    [students, currentPickedId],
  );

  function handlePickRandom() {
    if (eligibleStudents.length === 0) return;
    clearRandomRollTimer();
    let pool = remainingStudents;
    let nextPicked = [...pickedIds];
    if (pool.length === 0) {
      pool = eligibleStudents;
      nextPicked = [];
    }
    setIsRolling(true);
    let ticks = 0;
    rollTimerRef.current = window.setInterval(() => {
      const preview = pool[Math.floor(Math.random() * pool.length)];
      if (preview) setCurrentPickedId(preview.studentId);
      ticks++;
      if (ticks >= 8) {
        if (rollTimerRef.current !== null) {
          window.clearInterval(rollTimerRef.current);
          rollTimerRef.current = null;
        }
        const winner = pool[Math.floor(Math.random() * pool.length)];
        if (winner) {
          setCurrentPickedId(winner.studentId);
          setPickedIds([...nextPicked, winner.studentId]);
        }
        setIsRolling(false);
      }
    }, 55);
  }

  // ---------------- Group Maker State ----------------
  const [groupMode, setGroupMode] = useState<"count" | "size">("count");
  const [groupParam, setGroupParam] = useState<number>(4);
  const [groups, setGroups] = useState<ClassStudentSummary[][]>([]);

  const generateGroups = useCallback(() => {
    if (eligibleStudents.length === 0) {
      setGroups([]);
      return;
    }
    const shuffled = [...eligibleStudents];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = shuffled[i];
      shuffled[i] = shuffled[j];
      shuffled[j] = tmp;
    }
    const numGroups =
      groupMode === "count"
        ? Math.max(1, Math.min(groupParam, shuffled.length))
        : Math.max(1, Math.ceil(shuffled.length / Math.max(1, groupParam)));
    const next: ClassStudentSummary[][] = Array.from({ length: numGroups }, () => []);
    shuffled.forEach((stu, idx) => {
      next[idx % numGroups].push(stu);
    });
    setGroups(next);
  }, [eligibleStudents, groupMode, groupParam]);

  function moveStudentToGroup(studentId: string, fromIdx: number, toIdx: number) {
    if (fromIdx === toIdx) return;
    setGroups((prev) => {
      const copy = prev.map((g) => [...g]);
      const memberIdx = copy[fromIdx]?.findIndex((s) => s.studentId === studentId) ?? -1;
      if (memberIdx < 0) return prev;
      const [member] = copy[fromIdx].splice(memberIdx, 1);
      copy[toIdx]?.push(member);
      return copy;
    });
  }

  // ---------------- Countdown Timer State ----------------
  const [timerTotalSec, setTimerTotalSec] = useState<number>(180);
  const [timerRemainSec, setTimerRemainSec] = useState<number>(180);
  const [timerRunning, setTimerRunning] = useState<boolean>(false);
  const [customMinInput, setCustomMinInput] = useState<string>("5");
  const timerDoneRef = useRef(false);
  const timerEndAtRef = useRef<number | null>(null);
  const timerIntervalRef = useRef<number | null>(null);
  const timerRemainSecRef = useRef(timerRemainSec);
  timerRemainSecRef.current = timerRemainSec;

  const clearCountdownTimer = useCallback(() => {
    if (timerIntervalRef.current !== null && typeof window !== "undefined") {
      window.clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
  }, []);

  const syncTimerRemaining = useCallback(() => {
    const endAt = timerEndAtRef.current;
    if (endAt === null) return;
    const remain = computeRemainingTimerSeconds(endAt, Date.now());
    setTimerRemainSec(remain);
    if (remain <= 0) {
      timerEndAtRef.current = null;
      clearCountdownTimer();
      setTimerRunning(false);
      if (!timerDoneRef.current) {
        timerDoneRef.current = true;
        playGentleChime();
      }
    }
  }, [clearCountdownTimer]);

  useEffect(() => {
    if (!open || !timerRunning || typeof window === "undefined") {
      clearCountdownTimer();
      return;
    }

    if (timerEndAtRef.current === null) {
      timerEndAtRef.current = Date.now() + timerRemainSecRef.current * 1000;
    }

    syncTimerRemaining();
    timerIntervalRef.current = window.setInterval(syncTimerRemaining, 250);

    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        syncTimerRemaining();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    return () => {
      clearCountdownTimer();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [open, timerRunning, syncTimerRemaining, clearCountdownTimer]);

  useEffect(() => {
    if (!open) {
      clearRandomRollTimer();
      if (timerEndAtRef.current !== null) {
        syncTimerRemaining();
        timerEndAtRef.current = null;
      }
      clearCountdownTimer();
      setTimerRunning(false);
    }
  }, [open, clearRandomRollTimer, clearCountdownTimer, syncTimerRemaining]);

  useEffect(() => {
    return () => {
      clearRandomRollTimer();
      clearCountdownTimer();
      timerEndAtRef.current = null;
    };
  }, [clearRandomRollTimer, clearCountdownTimer]);

  function applyTimerMinutes(mins: number) {
    const safe = Math.max(1, Math.min(120, Math.round(mins)));
    clearCountdownTimer();
    timerEndAtRef.current = null;
    setTimerRunning(false);
    timerDoneRef.current = false;
    setTimerTotalSec(safe * 60);
    setTimerRemainSec(safe * 60);
  }

  function handleToggleTimer() {
    if (timerRunning) {
      syncTimerRemaining();
      timerEndAtRef.current = null;
      clearCountdownTimer();
      setTimerRunning(false);
      return;
    }
    const baseSec = timerRemainSec === 0 ? timerTotalSec : timerRemainSec;
    if (timerRemainSec === 0) {
      setTimerRemainSec(timerTotalSec);
    }
    timerDoneRef.current = false;
    timerEndAtRef.current = Date.now() + baseSec * 1000;
    setTimerRunning(true);
  }

  function handleResetTimer() {
    clearCountdownTimer();
    timerEndAtRef.current = null;
    setTimerRunning(false);
    timerDoneRef.current = false;
    setTimerRemainSec(timerTotalSec);
  }

  const formattedTimer = useMemo(() => {
    const m = Math.floor(timerRemainSec / 60);
    const s = timerRemainSec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }, [timerRemainSec]);

  const timerProgressPct = timerTotalSec > 0 ? Math.round((timerRemainSec / timerTotalSec) * 100) : 0;

  // ---------------- Behavior Points State ----------------
  const [rules, setRules] = useState<BehaviorRule[]>([]);
  const [studentTotals, setStudentTotals] = useState<StudentBehaviorTotal[]>([]);
  const [recentLogs, setRecentLogs] = useState<BehaviorLog[]>([]);
  const [loadingBehavior, setLoadingBehavior] = useState(false);
  const [behaviorError, setBehaviorError] = useState<string | null>(null);
  const [behaviorNotice, setBehaviorNotice] = useState<string | null>(null);
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [behaviorCategoryTab, setBehaviorCategoryTab] = useState<"positive" | "needs_work">("positive");
  const [behaviorComment, setBehaviorComment] = useState("");
  const [awarding, setAwarding] = useState(false);

  const [newRuleZh, setNewRuleZh] = useState("");
  const [newRuleEn, setNewRuleEn] = useState("");
  const [newRuleDelta, setNewRuleDelta] = useState<number>(1);
  const [creatingRule, setCreatingRule] = useState(false);

  const latestClassIdRef = useRef(classId);
  latestClassIdRef.current = classId;
  const behaviorRequestSeqRef = useRef(0);

  // Reset all class-scoped interactive state immediately when switching classes
  useEffect(() => {
    clearRandomRollTimer();
    behaviorRequestSeqRef.current += 1;
    setPickedIds([]);
    setCurrentPickedId(null);
    setGroups([]);
    setSelectedStudentIds([]);
    setBehaviorNotice(null);
    setBehaviorError(null);
    setBehaviorComment("");
    setNewRuleZh("");
    setNewRuleEn("");
    setNewRuleDelta(1);
    setRules([]);
    setStudentTotals([]);
    setRecentLogs([]);
    setLoadingBehavior(false);
  }, [classId, clearRandomRollTimer]);

  const loadBehaviorSummary = useCallback(async () => {
    const targetClassId = classId;
    if (!targetClassId) return;
    const requestSeq = ++behaviorRequestSeqRef.current;
    setLoadingBehavior(true);
    setBehaviorError(null);
    try {
      const res = await fetchClassBehaviorSummary(targetClassId, 30);
      if (
        requestSeq !== behaviorRequestSeqRef.current ||
        latestClassIdRef.current !== targetClassId
      ) {
        return;
      }
      setRules(res.rules);
      setStudentTotals(res.students);
      setRecentLogs(res.recentLogs);
    } catch (err) {
      if (
        requestSeq !== behaviorRequestSeqRef.current ||
        latestClassIdRef.current !== targetClassId
      ) {
        return;
      }
      setBehaviorError(getLocalizedErrorMessage(err, t));
    } finally {
      if (
        requestSeq === behaviorRequestSeqRef.current &&
        latestClassIdRef.current === targetClassId
      ) {
        setLoadingBehavior(false);
      }
    }
  }, [classId, t]);

  useEffect(() => {
    if (open && classId) {
      void loadBehaviorSummary();
    }
  }, [open, classId, loadBehaviorSummary]);

  const totalsByStudentId = useMemo(() => {
    const map = new Map<string, StudentBehaviorTotal>();
    for (const s of studentTotals) {
      map.set(s.studentUserId, s);
    }
    return map;
  }, [studentTotals]);

  const filteredRules = useMemo(
    () => rules.filter((r) => r.category === behaviorCategoryTab),
    [rules, behaviorCategoryTab],
  );

  async function handleAward(rule: BehaviorRule, targetIds?: string[]) {
    const targetClassId = classId;
    const validStudentSet = new Set(students.map((s) => s.studentId));
    const ids = (targetIds ?? selectedStudentIds).filter((id) => validStudentSet.has(id));
    if (!targetClassId || ids.length === 0) return;
    setAwarding(true);
    setBehaviorError(null);
    setBehaviorNotice(null);
    try {
      await awardClassroomBehavior(targetClassId, {
        studentUserIds: ids,
        ruleId: rule.id,
        comment: behaviorComment.trim() || undefined,
        timetableSlotId: timetableSlotId || undefined,
        notifyParents: true,
      });
      if (latestClassIdRef.current !== targetClassId) return;
      setBehaviorComment("");
      setBehaviorNotice(t.classroomOps.behaviorAwardSuccess);
      await loadBehaviorSummary();
    } catch (err) {
      if (latestClassIdRef.current !== targetClassId) return;
      setBehaviorError(getLocalizedErrorMessage(err, t));
    } finally {
      if (latestClassIdRef.current === targetClassId) {
        setAwarding(false);
      }
    }
  }

  async function handleCreateRule() {
    const targetClassId = classId;
    if (!targetClassId || !newRuleZh.trim()) return;
    setCreatingRule(true);
    setBehaviorError(null);
    try {
      const signedDelta =
        behaviorCategoryTab === "positive"
          ? Math.abs(newRuleDelta || 1)
          : -Math.abs(newRuleDelta || 1);
      await createBehaviorRule(targetClassId, {
        labelZh: newRuleZh.trim(),
        labelEn: newRuleEn.trim() || newRuleZh.trim(),
        category: behaviorCategoryTab,
        defaultDelta: signedDelta,
        scope: "class",
      });
      if (latestClassIdRef.current !== targetClassId) return;
      setNewRuleZh("");
      setNewRuleEn("");
      await loadBehaviorSummary();
    } catch (err) {
      if (latestClassIdRef.current !== targetClassId) return;
      setBehaviorError(getLocalizedErrorMessage(err, t));
    } finally {
      if (latestClassIdRef.current === targetClassId) {
        setCreatingRule(false);
      }
    }
  }

  async function handleDeleteRule(rule: BehaviorRule) {
    const targetClassId = classId;
    if (!targetClassId) return;
    setConfirmingRuleDelete(true);
    let confirmed = false;
    try {
      confirmed = await confirm({
        title: t.classroomOps.behaviorRuleDeleteConfirmTitle,
        description: t.classroomOps.behaviorRuleDeleteConfirmDesc.replace(
          "{name}",
          pick(rule.labelZh, rule.labelEn || rule.labelZh),
        ),
        variant: "danger",
      });
    } finally {
      setConfirmingRuleDelete(false);
    }
    if (!confirmed || latestClassIdRef.current !== targetClassId) return;
    try {
      await deleteBehaviorRule(targetClassId, rule.id);
      if (latestClassIdRef.current !== targetClassId) return;
      await loadBehaviorSummary();
    } catch (err) {
      if (latestClassIdRef.current !== targetClassId) return;
      setBehaviorError(getLocalizedErrorMessage(err, t));
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      dataTestId="classroom-toolkit-drawer"
      labelledBy={titleId}
      closeOnEscape={!confirmingRuleDelete}
      maxWidthClassName={fullscreen ? "max-w-none" : "max-w-2xl"}
      panelClassName={`flex h-full flex-col bg-[var(--surface-elevated)] shadow-[var(--shadow-elevated)] transition-[max-width] duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-inset ${
        fullscreen ? "w-full" : "w-full max-w-2xl"
      }`}
    >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--surface-border)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--role-soft)] text-[var(--role-soft-ink)]">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h2 id={titleId} className="text-sm font-semibold text-[var(--ink-primary)]">
                {t.classroomOps.toolkitTitle}
              </h2>
              <p className="text-xs text-[var(--ink-muted)]">{classNameLabel}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setFullscreen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--surface-border)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
              <span>
                {fullscreen
                  ? t.classroomOps.toolkitFullscreenExit
                  : t.classroomOps.toolkitFullscreenEnter}
              </span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t.common.closeDialog}
              className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Tool Tabs */}
        <div className="flex flex-wrap gap-1.5 border-b border-[var(--surface-border)] bg-[var(--surface-muted)]/80 px-5 py-2.5">
          {(
            [
              { key: "random", label: t.classroomOps.toolkitTabRandom, icon: Dices },
              { key: "groups", label: t.classroomOps.toolkitTabGroups, icon: Users },
              { key: "timer", label: t.classroomOps.toolkitTabTimer, icon: Clock },
              { key: "behavior", label: t.classroomOps.toolkitTabBehavior, icon: Award },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                  active
                    ? "bg-[var(--role-primary)] text-white shadow-2xs"
                    : "bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {behaviorNotice && (
            <div className="mb-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-700">
              {behaviorNotice}
            </div>
          )}
          {behaviorError && (
            <div className="mb-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
              {behaviorError}
            </div>
          )}

          {/* TAB 1: RANDOM PICKER */}
          {activeTab === "random" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 px-3.5 py-2.5">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[var(--ink-secondary)]">
                  <input
                    type="checkbox"
                    checked={excludeAbsent}
                    onChange={(e) => {
                      setExcludeAbsent(e.target.checked);
                      setPickedIds([]);
                    }}
                    className="rounded border-[var(--surface-border)] text-[var(--role-primary)] focus:ring-[var(--role-primary)]"
                  />
                  <span>{t.classroomOps.randomExcludeAbsent}</span>
                </label>
                <span className="text-xs font-medium text-[var(--ink-muted)] tabular-nums">
                  {t.classroomOps.randomRemainingCount.replace(
                    "{count}",
                    String(remainingStudents.length),
                  )}
                </span>
              </div>

              <div
                className={`flex flex-col items-center justify-center rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/50 text-center ${
                  fullscreen ? "min-h-[320px] p-10" : "min-h-[210px] p-6"
                }`}
              >
                {eligibleStudents.length === 0 ? (
                  <p className="text-sm text-[var(--ink-muted)]">{t.classroomOps.randomNoEligible}</p>
                ) : currentPickedStudent ? (
                  <div className="space-y-3">
                    <p
                      className={`font-bold tracking-tight text-[var(--ink-primary)] ${
                        fullscreen ? "text-5xl" : "text-3xl"
                      }`}
                    >
                      {pick(
                        currentPickedStudent.displayName,
                        currentPickedStudent.displayNameEn || currentPickedStudent.displayName,
                      )}
                    </p>
                    <p className="text-xs font-medium text-[var(--ink-muted)]">
                      {totalsByStudentId.get(currentPickedStudent.studentId)?.totalPoints ?? 0}{" "}
                      {t.classroomOps.behaviorPointsUnit}
                    </p>
                    {!isRolling && rules.length > 0 && (
                      <div className="pt-2">
                        <p className="mb-2 text-[11px] font-medium text-[var(--ink-muted)]">
                          {t.classroomOps.randomQuickAward}
                        </p>
                        <div className="flex flex-wrap justify-center gap-1.5">
                          {rules.slice(0, 6).map((rule) => (
                            <button
                              key={rule.id}
                              type="button"
                              disabled={awarding}
                              onClick={() => void handleAward(rule, [currentPickedStudent.studentId])}
                              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                                rule.category === "positive"
                                  ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                                  : "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100"
                              }`}
                            >
                              <span>{pick(rule.labelZh, rule.labelEn || rule.labelZh)}</span>
                              <span className="font-bold tabular-nums">
                                {rule.defaultDelta > 0 ? `+${rule.defaultDelta}` : rule.defaultDelta}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-sm text-[var(--ink-muted)]">{t.classroomOps.randomPickBtn}</p>
                )}
              </div>

              <div className="flex items-center justify-center gap-2.5">
                <button
                  type="button"
                  disabled={isRolling || eligibleStudents.length === 0}
                  onClick={handlePickRandom}
                  className="inline-flex items-center gap-2 rounded-xl bg-[var(--role-primary)] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                >
                  <Dices className="h-4 w-4" />
                  <span>{t.classroomOps.randomPickBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    clearRandomRollTimer();
                    setPickedIds([]);
                    setCurrentPickedId(null);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--surface-border)] px-3.5 py-2.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>{t.classroomOps.randomResetBtn}</span>
                </button>
              </div>
            </div>
          )}

          {/* TAB 2: GROUP MAKER */}
          {activeTab === "groups" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 p-3">
                <select
                  value={groupMode}
                  onChange={(e) => setGroupMode(e.target.value as "count" | "size")}
                  className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-primary)]"
                >
                  <option value="count">{t.classroomOps.groupsModeByCount}</option>
                  <option value="size">{t.classroomOps.groupsModeBySize}</option>
                </select>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={groupParam}
                  onChange={(e) => setGroupParam(Math.max(1, Number(e.target.value) || 2))}
                  className="w-20 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-primary)] tabular-nums"
                />
                <button
                  type="button"
                  onClick={generateGroups}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--role-primary)] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)]"
                >
                  <Shuffle className="h-3.5 w-3.5" />
                  <span>
                    {groups.length > 0
                      ? t.classroomOps.groupsShuffleBtn
                      : t.classroomOps.groupsGenerateBtn}
                  </span>
                </button>
              </div>

              {groups.length === 0 ? (
                <EmptyState
                  illustration="assignments"
                  title={t.classroomOps.groupsEmptyTitle}
                  description={t.classroomOps.groupsEmptyDesc}
                  compact
                  action={
                    <button
                      type="button"
                      disabled={eligibleStudents.length === 0}
                      onClick={generateGroups}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3.5 py-1.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-[var(--role-primary-hover)] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                    >
                      <Shuffle className="h-3.5 w-3.5" />
                      <span>{t.classroomOps.groupsGenerateBtn}</span>
                    </button>
                  }
                />
              ) : (
                <div className={`grid gap-3 ${fullscreen ? "sm:grid-cols-3 lg:grid-cols-4" : "sm:grid-cols-2"}`}>
                  {groups.map((grp, gIdx) => (
                    <div
                      key={gIdx}
                      className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 shadow-2xs"
                    >
                      <div className="mb-2 flex items-center justify-between border-b border-[var(--surface-border-subtle)] pb-1.5">
                        <span className="text-xs font-bold text-[var(--ink-primary)]">
                          {t.classroomOps.groupsGroupTitle.replace("{index}", String(gIdx + 1))}
                        </span>
                        <span className="rounded-full bg-[var(--surface-muted)] px-2 py-0.5 text-[10px] font-semibold text-[var(--ink-secondary)] tabular-nums">
                          {grp.length}
                        </span>
                      </div>
                      <ul className="space-y-1.5">
                        {grp.map((stu) => (
                          <li
                            key={stu.studentId}
                            className="flex items-center justify-between gap-2 rounded-lg bg-[var(--surface-muted)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)]"
                          >
                            <span className="truncate font-medium">
                              {pick(stu.displayName, stu.displayNameEn || stu.displayName)}
                            </span>
                            {groups.length > 1 && (
                              <select
                                aria-label={t.classroomOps.groupsMoveStudentAria}
                                value={gIdx}
                                onChange={(e) =>
                                  moveStudentToGroup(stu.studentId, gIdx, Number(e.target.value))
                                }
                                className="rounded border border-[var(--surface-border)] bg-[var(--surface-input)] px-1 py-0.5 text-[10px] text-[var(--ink-secondary)]"
                              >
                                {groups.map((_, targetIdx) => (
                                  <option key={targetIdx} value={targetIdx}>
                                    #{targetIdx + 1}
                                  </option>
                                ))}
                              </select>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 3: COUNTDOWN TIMER */}
          {activeTab === "timer" && (
            <div className="space-y-5">
              <div
                className={`flex flex-col items-center justify-center rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/50 text-center ${
                  fullscreen ? "min-h-[300px] p-10" : "min-h-[200px] p-6"
                }`}
              >
                <p
                  className={`font-bold tabular-nums tracking-tight ${
                    timerRemainSec === 0 ? "text-amber-600" : "text-[var(--ink-primary)]"
                  } ${fullscreen ? "text-7xl" : "text-5xl"}`}
                >
                  {formattedTimer}
                </p>
                {timerRemainSec === 0 && (
                  <p className="mt-2 text-sm font-semibold text-amber-700">
                    {t.classroomOps.timerFinished}
                  </p>
                )}
                <div className="mt-5 h-2.5 w-full max-w-md overflow-hidden rounded-full bg-[var(--surface-hover)]">
                  <div
                    className="h-full rounded-full bg-[var(--role-primary)] transition-[width] duration-500"
                    style={{ width: `${timerProgressPct}%` }}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-2">
                {[1, 3, 5, 10].map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => applyTimerMinutes(m)}
                    className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] tabular-nums"
                  >
                    {t.classroomOps.timerMinutesShort.replace("{minutes}", String(m))}
                  </button>
                ))}
                <div className="inline-flex items-center gap-1">
                  <input
                    type="number"
                    min={1}
                    max={120}
                    value={customMinInput}
                    onChange={(e) => setCustomMinInput(e.target.value)}
                    aria-label={t.classroomOps.timerCustomMinutes}
                    className="w-16 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-1.5 text-xs text-[var(--ink-primary)] focus:bg-[var(--surface-input-focus)]"
                  />
                  <button
                    type="button"
                    onClick={() => applyTimerMinutes(Number(customMinInput) || 5)}
                    className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                  >
                    <Check className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={handleToggleTimer}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[var(--role-primary-hover)]"
                >
                  {timerRunning ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                  <span>{timerRunning ? t.classroomOps.timerPause : t.classroomOps.timerStart}</span>
                </button>
                <button
                  type="button"
                  onClick={handleResetTimer}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--surface-border)] px-4 py-2.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>{t.classroomOps.timerReset}</span>
                </button>
              </div>
            </div>
          )}

          {/* TAB 4: BEHAVIOR POINTS */}
          {activeTab === "behavior" && (
            <div className="space-y-4">
              {/* Student multi-select roster with points */}
              <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/50 p-3">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--ink-primary)]">
                    {t.classroomOps.behaviorSelectedCount.replace(
                      "{count}",
                      String(selectedStudentIds.length),
                    )}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedStudentIds(students.map((s) => s.studentId))}
                      className="text-xs font-medium text-[var(--role-soft-ink)] hover:underline"
                    >
                      {t.classroomOps.behaviorSelectAll}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedStudentIds([])}
                      className="text-xs font-medium text-[var(--ink-muted)] hover:underline"
                    >
                      {t.classroomOps.behaviorClearSelection}
                    </button>
                  </div>
                </div>
                <div className="grid max-h-48 grid-cols-2 gap-1.5 overflow-y-auto sm:grid-cols-3">
                  {students.map((stu) => {
                    const selected = selectedStudentIds.includes(stu.studentId);
                    const total = totalsByStudentId.get(stu.studentId)?.totalPoints ?? 0;
                    return (
                      <button
                        key={stu.studentId}
                        type="button"
                        onClick={() =>
                          setSelectedStudentIds((prev) =>
                            prev.includes(stu.studentId)
                              ? prev.filter((id) => id !== stu.studentId)
                              : [...prev, stu.studentId],
                          )
                        }
                        className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-left text-xs transition ${
                          selected
                            ? "border-[var(--role-primary)] bg-[var(--role-soft)] font-semibold text-[var(--role-soft-ink)]"
                            : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:border-[var(--surface-border-focus)]"
                        }`}
                      >
                        <span className="truncate">
                          {pick(stu.displayName, stu.displayNameEn || stu.displayName)}
                        </span>
                        <span
                          className={`ml-1 shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                            total >= 0
                              ? "bg-emerald-100 text-emerald-700"
                              : "bg-amber-100 text-amber-800"
                          }`}
                        >
                          {total > 0 ? `+${total}` : total}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Rule Category Switch & Quick Award Buttons */}
              <div className="space-y-2.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3.5">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setBehaviorCategoryTab("positive")}
                    className={`rounded-lg px-3 py-1 text-xs font-semibold ${
                      behaviorCategoryTab === "positive"
                        ? "bg-emerald-600 text-white"
                        : "bg-[var(--surface-muted)] text-[var(--ink-secondary)]"
                    }`}
                  >
                    {t.classroomOps.behaviorPositiveTab}
                  </button>
                  <button
                    type="button"
                    onClick={() => setBehaviorCategoryTab("needs_work")}
                    className={`rounded-lg px-3 py-1 text-xs font-semibold ${
                      behaviorCategoryTab === "needs_work"
                        ? "bg-amber-600 text-white"
                        : "bg-[var(--surface-muted)] text-[var(--ink-secondary)]"
                    }`}
                  >
                    {t.classroomOps.behaviorNeedsWorkTab}
                  </button>
                </div>

                <input
                  type="text"
                  value={behaviorComment}
                  onChange={(e) => setBehaviorComment(e.target.value)}
                  placeholder={t.classroomOps.behaviorCommentPlaceholder}
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                />

                <div className="flex flex-wrap gap-2">
                  {filteredRules.map((rule) => (
                    <div key={rule.id} className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        disabled={awarding || selectedStudentIds.length === 0}
                        onClick={() => void handleAward(rule)}
                        className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
                          rule.category === "positive"
                            ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                            : "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100"
                        }`}
                      >
                        <span>{pick(rule.labelZh, rule.labelEn || rule.labelZh)}</span>
                        <span className="tabular-nums">
                          {rule.defaultDelta > 0 ? `+${rule.defaultDelta}` : rule.defaultDelta}
                        </span>
                      </button>
                      {rule.classId && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteRule(rule)}
                          aria-label={t.classroomOps.behaviorRuleDeleteBtn}
                          className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-rose-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                {/* Add custom rule */}
                <div className="mt-2 border-t border-[var(--surface-border-subtle)] pt-2.5">
                  <p className="mb-1.5 text-[11px] font-semibold text-[var(--ink-secondary)]">
                    {t.classroomOps.behaviorAddRuleTitle}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <input
                      type="text"
                      value={newRuleZh}
                      onChange={(e) => setNewRuleZh(e.target.value)}
                      placeholder={t.classroomOps.behaviorRuleLabelZh}
                      className="min-w-[120px] flex-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1 text-xs focus:bg-[var(--surface-input-focus)]"
                    />
                    <input
                      type="text"
                      value={newRuleEn}
                      onChange={(e) => setNewRuleEn(e.target.value)}
                      placeholder={t.classroomOps.behaviorRuleLabelEn}
                      className="min-w-[120px] flex-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1 text-xs focus:bg-[var(--surface-input-focus)]"
                    />
                    <input
                      type="number"
                      min={1}
                      max={20}
                      value={newRuleDelta}
                      onChange={(e) => setNewRuleDelta(Math.max(1, Number(e.target.value) || 1))}
                      aria-label={t.classroomOps.behaviorRuleDelta}
                      className="w-16 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-1 text-xs tabular-nums"
                    />
                    <button
                      type="button"
                      disabled={creatingRule || !newRuleZh.trim()}
                      onClick={() => void handleCreateRule()}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{t.classroomOps.behaviorRuleCreateBtn}</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Recent Behavior Feed */}
              <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3.5">
                <h3 className="mb-2 text-xs font-semibold text-[var(--ink-primary)]">
                  {t.classroomOps.behaviorRecentLogs}
                </h3>
                {loadingBehavior ? (
                  <p className="text-xs text-[var(--ink-muted)]">{t.common.loading}</p>
                ) : recentLogs.length === 0 ? (
                  <p className="text-xs text-[var(--ink-muted)]">{t.classroomOps.behaviorEmptyLogs}</p>
                ) : (
                  <ul className="max-h-48 space-y-1.5 overflow-y-auto">
                    {recentLogs.map((log) => (
                      <li
                        key={log.id}
                        className="flex items-center justify-between gap-2 rounded-lg bg-[var(--surface-muted)] px-2.5 py-1.5 text-xs"
                      >
                        <div className="min-w-0">
                          <span className="font-semibold text-[var(--ink-primary)]">
                            {pick(log.studentName, log.studentNameEn || log.studentName)}
                          </span>
                          <span className="mx-1.5 text-[var(--ink-muted)]">·</span>
                          <span className="text-[var(--ink-secondary)]">
                            {pick(log.labelZh, log.labelEn || log.labelZh)}
                          </span>
                          {log.comment && (
                            <span className="ml-1.5 text-[var(--ink-muted)]">({log.comment})</span>
                          )}
                        </div>
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums ${
                            log.delta >= 0
                              ? "bg-emerald-100 text-emerald-700"
                              : "bg-amber-100 text-amber-800"
                          }`}
                        >
                          {log.delta > 0 ? `+${log.delta}` : log.delta}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>
    </Sheet>
  );
}
