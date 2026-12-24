import {
  BookOpen,
  Calendar,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Copy,
  Download,
  FileText,
  KeyRound,
  Link2,
  Megaphone,
  Pin,
  Sparkles,
  Users,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import type {
  DayOfWeek,
  StudentHubResponse,
  WorkspaceDashboardResponse,
} from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { buildStorageDownloadUrl, createParentLinkCode, joinClassByCode } from "../../lib/api";
import { formatGradeLevel, formatLocalDate } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";

interface StudentOverviewPanelProps {
  dashboard: WorkspaceDashboardResponse;
  hub: StudentHubResponse | null;
  loadingHub: boolean;
  onRefresh: () => Promise<void>;
  onOpenTab: (tab: string) => void;
  onStartTutor: (opts: { subject?: string; assignmentId?: string }) => void;
}

const WEEK_DAYS: DayOfWeek[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function StudentOverviewPanel({
  dashboard,
  hub,
  loadingHub,
  onRefresh,
  onOpenTab,
  onStartTutor,
}: StudentOverviewPanelProps) {
  const { locale, t, pick } = useI18n();
  const [inviteCode, setInviteCode] = useState("");
  const [joining, setJoining] = useState(false);
  const [joinNotice, setJoinNotice] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);

  const [generatingLink, setGeneratingLink] = useState(false);
  const [latestLinkCode, setLatestLinkCode] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  const dayLabel: Record<DayOfWeek, string> = {
    Mon: t.teacher.ttDaysMon,
    Tue: t.teacher.ttDaysTue,
    Wed: t.teacher.ttDaysWed,
    Thu: t.teacher.ttDaysThu,
    Fri: t.teacher.ttDaysFri,
    Sat: t.teacher.ttDaysSat,
    Sun: t.teacher.ttDaysSun,
  };

  async function handleJoinClass(e: FormEvent) {
    e.preventDefault();
    if (!inviteCode.trim()) return;
    setJoining(true);
    setJoinNotice(null);
    setJoinError(null);
    try {
      await joinClassByCode(inviteCode.trim());
      setInviteCode("");
      setJoinNotice(t.student.joinClassSuccess);
      await onRefresh();
    } catch (err) {
      setJoinError(getLocalizedErrorMessage(err, t));
    } finally {
      setJoining(false);
    }
  }

  async function handleGenerateParentLinkCode() {
    setGeneratingLink(true);
    setLinkError(null);
    try {
      const res = await createParentLinkCode();
      setLatestLinkCode(res.linkCode.code);
      await onRefresh();
    } catch (err) {
      setLinkError(getLocalizedErrorMessage(err, t));
    } finally {
      setGeneratingLink(false);
    }
  }

  function handleCopy(code: string) {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(code);
    }
    setCopiedCode(code);
    setTimeout(() => setCopiedCode(null), 1800);
  }

  const activeLinkCodes = dashboard.parentLinkCodes ?? [];
  const displayedLinkCode = latestLinkCode || activeLinkCodes[0]?.code || null;

  const assignments = hub?.assignments ?? [];
  const timetable = hub?.timetable ?? [];
  const materials = hub?.materials ?? [];
  const r2Materials = hub?.r2Materials ?? [];
  const announcements = hub?.announcements ?? dashboard.announcements;
  const enrolledClasses = hub?.enrolledClasses ?? dashboard.classes;

  const todayTasks = assignments.slice(0, 5);
  const activeWeekDays = WEEK_DAYS.filter(
    (day) => day !== "Sat" && day !== "Sun" || timetable.some((s) => s.dayOfWeek === day),
  );

  const showColdStartJoinCard = !loadingHub && enrolledClasses.length === 0;

  return (
    <div className="space-y-6">
      {/* Cold-Start Onboarding Card when student has no enrolled classes */}
      {showColdStartJoinCard && (
        <section className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-5 shadow-2xs">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white">
              <KeyRound className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-semibold text-slate-900">
                {t.parent.studentOnboardingTitle}
              </h2>
              <p className="mt-1 text-sm text-slate-600">{t.parent.studentOnboardingSubtitle}</p>
              <form onSubmit={handleJoinClass} className="mt-4 flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                  placeholder={t.student.joinClassPlaceholder}
                  className="flex-1 rounded-xl border border-emerald-200 bg-white px-3.5 py-2.5 font-mono text-sm uppercase focus:border-emerald-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={joining || !inviteCode.trim()}
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-50"
                >
                  <KeyRound className="h-4 w-4" />
                  <span>{joining ? t.student.joiningClass : t.student.joinClassButton}</span>
                </button>
              </form>
              {joinNotice && (
                <p className="mt-2.5 inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                  <CheckCircle2 className="h-4 w-4" />
                  {joinNotice}
                </p>
              )}
              {joinError && <p className="mt-2.5 text-xs font-medium text-rose-600">{joinError}</p>}
            </div>
          </div>
        </section>
      )}

      {/* Row 1: Today's Tasks + Class Announcements */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ClipboardCheck className="h-5 w-5 text-emerald-600" />
              <h2 className="text-base font-semibold text-slate-900">
                {t.student.todayTasksTitle}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => onOpenTab("homework")}
              className="text-xs font-semibold text-emerald-700 hover:text-emerald-800"
            >
              {t.student.viewAllTasks} →
            </button>
          </div>

          {loadingHub && !hub ? (
            <p className="text-sm text-slate-500">{t.common.loading}</p>
          ) : todayTasks.length === 0 ? (
            <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">
              {t.student.todayTasksEmpty}
            </p>
          ) : (
            <div className="space-y-3">
              {todayTasks.map((asg) => {
                const statusBadge =
                  asg.submissionStatus === "graded"
                    ? { label: t.common.submissionGraded, cls: "bg-emerald-100 text-emerald-700" }
                    : asg.submissionStatus === "submitted"
                      ? { label: t.common.submissionSubmitted, cls: "bg-sky-100 text-sky-700" }
                      : asg.submissionStatus === "late"
                        ? { label: t.common.submissionLate, cls: "bg-rose-100 text-rose-700" }
                        : { label: t.common.submissionPending, cls: "bg-amber-100 text-amber-800" };
                return (
                  <div
                    key={asg.id}
                    className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5 transition hover:border-emerald-200"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded-md bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 shadow-2xs">
                            {asg.assignmentType === "quiz"
                              ? t.student.quizBadge
                              : t.student.homeworkBadge}
                          </span>
                          {asg.isOverdue && (
                            <span className="rounded-md bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-700">
                              {t.student.overdueBadge}
                            </span>
                          )}
                        </div>
                        <p className="mt-1.5 text-sm font-semibold text-slate-900">
                          {pick(asg.titleZh, asg.titleEn)}
                        </p>
                        <p className="text-xs text-emerald-700">
                          {pick(asg.courseNameZh, asg.courseNameEn)}
                        </p>
                      </div>
                      <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${statusBadge.cls}`}>
                        {statusBadge.label}
                      </span>
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                      <span className="inline-flex items-center gap-1 tabular-nums">
                        <Clock className="h-3.5 w-3.5" />
                        {t.common.dueDate}: {formatLocalDate(asg.dueAt, locale)}
                      </span>
                      <div className="flex items-center gap-2">
                        {typeof asg.score === "number" && (
                          <span className="font-semibold text-emerald-700 tabular-nums">
                            {asg.score}/{asg.maxScore}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            onStartTutor({
                              subject: pick(asg.courseNameZh, asg.courseNameEn),
                              assignmentId: asg.id,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100"
                        >
                          <Sparkles className="h-3 w-3" />
                          {t.student.askTutorBtn}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Class Announcements */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
          <div className="mb-4 flex items-center gap-2">
            <Megaphone className="h-5 w-5 text-emerald-600" />
            <h2 className="text-base font-semibold text-slate-900">
              {t.student.recentNoticesTitle}
            </h2>
          </div>
          {announcements.length === 0 ? (
            <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">{t.common.noData}</p>
          ) : (
            <div className="space-y-3">
              {announcements.map((ann) => (
                <article
                  key={ann.id}
                  className={`rounded-xl border p-4 ${
                    ann.isPinned
                      ? "border-amber-200 bg-amber-50/40"
                      : "border-slate-100 bg-slate-50/70"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900">
                      {pick(ann.titleZh, ann.titleEn)}
                    </h3>
                    <div className="flex items-center gap-1.5">
                      {ann.isPinned && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                          <Pin className="h-3 w-3" />
                          {t.teacher.annPinnedBadge}
                        </span>
                      )}
                      {ann.priority !== "normal" && (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                            ann.priority === "urgent"
                              ? "bg-rose-100 text-rose-700"
                              : "bg-indigo-100 text-indigo-700"
                          }`}
                        >
                          {ann.priority === "urgent"
                            ? t.common.priorityUrgent
                            : t.common.priorityImportant}
                        </span>
                      )}
                    </div>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
                    {pick(ann.bodyZh, ann.bodyEn)}
                  </p>
                  <p className="mt-2 text-[11px] text-slate-400 tabular-nums">
                    {pick(ann.authorName, ann.authorNameEn)} ·{" "}
                    {formatLocalDate(ann.publishedAt, locale)}
                  </p>
                </article>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Row 2: Weekly Class Timetable */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="mb-4 flex items-center gap-2">
          <Calendar className="h-5 w-5 text-emerald-600" />
          <h2 className="text-base font-semibold text-slate-900">
            {t.student.weeklyTimetableTitle}
          </h2>
        </div>

        {timetable.length === 0 ? (
          <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">
            {t.student.weeklyTimetableEmpty}
          </p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {activeWeekDays.map((day) => {
              const slots = timetable.filter((s) => s.dayOfWeek === day);
              return (
                <div
                  key={day}
                  className="rounded-xl border border-slate-200/80 bg-slate-50/60 p-3"
                >
                  <p className="mb-2.5 border-b border-slate-200/70 pb-1.5 text-xs font-bold text-slate-700">
                    {dayLabel[day]}
                  </p>
                  {slots.length === 0 ? (
                    <p className="text-xs text-slate-400">—</p>
                  ) : (
                    <div className="space-y-2">
                      {slots.map((slot) => (
                        <div
                          key={slot.id}
                          className="rounded-lg border border-emerald-100 bg-white p-2.5 shadow-2xs"
                        >
                          <p className="text-[11px] font-semibold text-emerald-700">
                            {slot.startTime}–{slot.endTime}
                            {slot.periodLabel ? ` · ${slot.periodLabel}` : ""}
                          </p>
                          <p className="mt-0.5 text-xs font-semibold text-slate-900">
                            {slot.subject}
                          </p>
                          <p className="mt-0.5 text-[11px] text-slate-500">
                            {slot.room ? `${t.common.roomLabel} ${slot.room}` : ""}
                            {slot.room && slot.note ? " · " : ""}
                            {slot.note}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Row 3: Class Materials / Lesson Resources */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="mb-4 flex items-center gap-2">
          <BookOpen className="h-5 w-5 text-emerald-600" />
          <h2 className="text-base font-semibold text-slate-900">
            {t.student.classMaterialsTitle}
          </h2>
        </div>

        {materials.length === 0 && r2Materials.length === 0 ? (
          <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">
            {t.student.classMaterialsEmpty}
          </p>
        ) : (
          <div className="space-y-4">
            {materials.map((lp) => (
              <div
                key={lp.id}
                className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                      {lp.subject}
                    </span>
                    <h3 className="mt-1.5 text-sm font-bold text-slate-900">{lp.topic}</h3>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {pick(lp.className, lp.classNameEn)} · {t.common.teacherLabel}:{" "}
                      {pick(lp.teacherName, lp.teacherNameEn)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onStartTutor({ subject: lp.subject })}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {t.student.askTutorBtn}
                  </button>
                </div>

                {lp.keyPoints.length > 0 && (
                  <div className="mt-3">
                    <p className="text-xs font-semibold text-slate-700">{t.student.keyPointsLabel}</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-slate-600">
                      {lp.keyPoints.map((kp, i) => (
                        <li key={i}>{kp}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {lp.attachmentKeys.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {lp.attachmentKeys.map((key) => {
                      const filename = key.split("/").pop() || key;
                      return (
                        <a
                          key={key}
                          href={buildStorageDownloadUrl(key)}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-emerald-300 hover:text-emerald-700"
                        >
                          <Download className="h-3.5 w-3.5 text-emerald-600" />
                          <span>{filename}</span>
                        </a>
                      );
                    })}
                  </div>
                )}
              </div>
            ))}

            {r2Materials.length > 0 && (
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {r2Materials.map((file) => (
                  <a
                    key={file.key}
                    href={buildStorageDownloadUrl(file.key)}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3 text-xs transition hover:border-emerald-300 hover:bg-emerald-50/30"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <FileText className="h-4 w-4 shrink-0 text-emerald-600" />
                      <span className="truncate font-medium text-slate-800">{file.filename}</span>
                    </div>
                    <Download className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  </a>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Row 4: Enrolled Classes + Parent Link Code */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
          <div className="mb-4 flex items-center gap-2">
            <Users className="h-5 w-5 text-emerald-600" />
            <h2 className="text-base font-semibold text-slate-900">{t.student.myClassesTitle}</h2>
          </div>

          {!showColdStartJoinCard && (
            <>
              <form onSubmit={handleJoinClass} className="mb-4 flex gap-2">
                <input
                  type="text"
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                  placeholder={t.student.joinClassPlaceholder}
                  className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 font-mono text-xs uppercase focus:border-emerald-500 focus:bg-white focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={joining || !inviteCode.trim()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-50"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>{joining ? t.student.joiningClass : t.student.joinClassButton}</span>
                </button>
              </form>

              {joinNotice && (
                <p className="mb-3 inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                  <CheckCircle2 className="h-4 w-4" />
                  {joinNotice}
                </p>
              )}
              {joinError && <p className="mb-3 text-xs font-medium text-rose-600">{joinError}</p>}
            </>
          )}

          {enrolledClasses.length === 0 ? (
            <p className="text-xs text-slate-500">{t.student.noEnrolledClasses}</p>
          ) : (
            <div className="space-y-2.5">
              {enrolledClasses.map((cls) => (
                <div
                  key={cls.id}
                  className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 p-3"
                >
                  <div>
                    <p className="text-sm font-semibold text-slate-900">
                      {pick(cls.className, cls.classNameEn)}
                    </p>
                    <p className="text-xs text-slate-500">
                      {t.stages[cls.stage]} · {formatGradeLevel(cls.gradeLevel, locale)} ·{" "}
                      {cls.academicYear}
                    </p>
                  </div>
                  <span className="text-xs font-medium text-emerald-700 tabular-nums">
                    {cls.studentCount} {t.common.studentsUnit}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
          <div className="mb-3 flex items-center gap-2">
            <Link2 className="h-5 w-5 text-emerald-600" />
            <h2 className="text-base font-semibold text-slate-900">{t.student.parentLinkTitle}</h2>
          </div>
          <p className="text-xs leading-relaxed text-slate-500">{t.student.parentLinkSubtitle}</p>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={generatingLink}
              onClick={() => void handleGenerateParentLinkCode()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:opacity-50"
            >
              <Link2 className="h-3.5 w-3.5" />
              <span>
                {generatingLink ? t.student.generatingLinkCode : t.student.generateLinkCode}
              </span>
            </button>
          </div>

          {linkError && <p className="mt-3 text-xs font-medium text-rose-600">{linkError}</p>}

          {displayedLinkCode && (
            <div className="mt-4 flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50/60 px-4 py-3">
              <div>
                <p className="text-[11px] font-medium text-emerald-700">
                  {t.student.activeLinkCodeLabel}
                </p>
                <code className="mt-0.5 block font-mono text-base font-bold tracking-wider text-emerald-900">
                  {displayedLinkCode}
                </code>
              </div>
              <button
                type="button"
                onClick={() => handleCopy(displayedLinkCode)}
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-white px-3 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-50"
              >
                <Copy className="h-3.5 w-3.5" />
                <span>
                  {copiedCode === displayedLinkCode ? t.teacher.copied : t.teacher.copyCode}
                </span>
              </button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
