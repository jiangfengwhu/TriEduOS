import {
  Calendar,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  KeyRound,
  Link2,
  Megaphone,
  TrendingUp,
  Users,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import type { ClientAISettings, WorkspaceDashboardResponse } from "../../shared/types";
import { AIChatPanel } from "../components/AIChatPanel";
import { useI18n } from "../i18n/context";
import { createParentLinkCode, joinClassByCode } from "../lib/api";

interface StudentWorkspaceProps {
  activeTab: string;
  dashboard: WorkspaceDashboardResponse;
  aiSettings: ClientAISettings;
  onRefresh: () => Promise<void>;
}

export function StudentWorkspace({
  activeTab,
  dashboard,
  aiSettings,
  onRefresh,
}: StudentWorkspaceProps) {
  const { t, pick } = useI18n();
  const [inviteCode, setInviteCode] = useState("");
  const [joining, setJoining] = useState(false);
  const [joinNotice, setJoinNotice] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);

  const [generatingLink, setGeneratingLink] = useState(false);
  const [latestLinkCode, setLatestLinkCode] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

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
      setJoinError(err instanceof Error ? err.message : "Failed to join class");
    } finally {
      setJoining(false);
    }
  }

  async function handleGenerateParentLinkCode() {
    setGeneratingLink(true);
    try {
      const res = await createParentLinkCode();
      setLatestLinkCode(res.linkCode.code);
      await onRefresh();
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

  const submissionBadge = (status?: "pending" | "submitted" | "graded" | "late") => {
    if (status === "graded") {
      return { label: t.common.submissionGraded, cls: "bg-emerald-100 text-emerald-700" };
    }
    if (status === "submitted") {
      return { label: t.common.submissionSubmitted, cls: "bg-sky-100 text-sky-700" };
    }
    if (status === "late") {
      return { label: t.common.submissionLate, cls: "bg-rose-100 text-rose-700" };
    }
    return { label: t.common.submissionPending, cls: "bg-amber-100 text-amber-800" };
  };

  const activeLinkCodes = dashboard.parentLinkCodes ?? [];
  const displayedLinkCode = latestLinkCode || activeLinkCodes[0]?.code || null;

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <section className="rounded-2xl border border-emerald-100 bg-gradient-to-r from-emerald-600 to-teal-600 p-6 text-white shadow-sm">
        <h1 className="text-2xl font-bold tracking-tight">{t.student.welcomeTitle}</h1>
        <p className="mt-1.5 max-w-2xl text-sm text-emerald-100">{t.student.welcomeSubtitle}</p>
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <StudentStat label={t.student.statCourses} value={String(dashboard.stats.primaryCount)} />
          <StudentStat
            label={t.student.statPendingHomework}
            value={String(dashboard.stats.secondaryCount)}
          />
          <StudentStat label={t.student.statAvgScore} value={dashboard.stats.tertiaryValue} />
          <StudentStat
            label={t.student.statCompleted}
            value={String(dashboard.stats.quaternaryCount)}
          />
        </div>
      </section>

      {activeTab === "overview" && (
        <div className="space-y-6">
          {/* Enrolled Classes + Join Class + Parent Link Code */}
          <div className="grid gap-6 lg:grid-cols-2">
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
              <div className="mb-4 flex items-center gap-2">
                <Users className="h-5 w-5 text-emerald-600" />
                <h2 className="text-base font-semibold text-slate-900">
                  {t.student.myClassesTitle}
                </h2>
              </div>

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

              {dashboard.classes.length === 0 ? (
                <p className="text-xs text-slate-500">{t.student.noEnrolledClasses}</p>
              ) : (
                <div className="space-y-2.5">
                  {dashboard.classes.map((cls) => (
                    <div
                      key={cls.id}
                      className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 p-3"
                    >
                      <div>
                        <p className="text-sm font-semibold text-slate-900">
                          {pick(cls.className, cls.classNameEn)}
                        </p>
                        <p className="text-xs text-slate-500">
                          {t.stages[cls.stage]} · G{cls.gradeLevel} · {cls.academicYear}
                        </p>
                      </div>
                      <span className="text-xs font-medium text-emerald-700">
                        {cls.studentCount} {t.common.studentsUnit}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Parent Link Code Card */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
              <div className="mb-3 flex items-center gap-2">
                <Link2 className="h-5 w-5 text-emerald-600" />
                <h2 className="text-base font-semibold text-slate-900">
                  {t.student.parentLinkTitle}
                </h2>
              </div>
              <p className="text-xs leading-relaxed text-slate-500">
                {t.student.parentLinkSubtitle}
              </p>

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

          <div className="grid gap-6 lg:grid-cols-2">
            {/* Daily Schedule */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
              <div className="mb-4 flex items-center gap-2">
                <Calendar className="h-5 w-5 text-emerald-600" />
                <h2 className="text-base font-semibold text-slate-900">
                  {t.student.todayScheduleTitle}
                </h2>
              </div>
              <div className="space-y-3">
                {dashboard.courses.length === 0 ? (
                  <p className="text-sm text-slate-500">{t.common.noData}</p>
                ) : (
                  dashboard.courses.map((course) => (
                    <div
                      key={course.id}
                      className="rounded-xl border border-slate-100 bg-slate-50/70 p-4"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-sm font-semibold text-slate-900">
                            {pick(course.nameZh, course.nameEn)}
                          </p>
                          <p className="mt-0.5 text-xs text-slate-500">
                            {t.common.teacherLabel}: {pick(course.teacherName, course.teacherNameEn)}
                          </p>
                        </div>
                        <span className="rounded-lg bg-emerald-50 px-2 py-0.5 font-mono text-xs font-medium text-emerald-700">
                          {course.code}
                        </span>
                      </div>
                      <div className="mt-2.5 flex flex-wrap gap-2">
                        {course.schedule.map((slot, idx) => (
                          <span
                            key={`${course.id}-${idx}`}
                            className="rounded-lg bg-white px-2.5 py-1 text-xs text-slate-600 shadow-2xs"
                          >
                            {slot.day} {slot.time} · {t.common.roomLabel} {slot.room}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>

            {/* Notices */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
              <div className="mb-4 flex items-center gap-2">
                <Megaphone className="h-5 w-5 text-emerald-600" />
                <h2 className="text-base font-semibold text-slate-900">
                  {t.student.recentNoticesTitle}
                </h2>
              </div>
              <div className="space-y-3">
                {dashboard.announcements.map((ann) => (
                  <article
                    key={ann.id}
                    className="rounded-xl border border-slate-100 bg-slate-50/70 p-4"
                  >
                    <h3 className="text-sm font-semibold text-slate-900">
                      {pick(ann.titleZh, ann.titleEn)}
                    </h3>
                    <p className="mt-1 text-xs leading-relaxed text-slate-600">
                      {pick(ann.bodyZh, ann.bodyEn)}
                    </p>
                    <p className="mt-2 text-[11px] text-slate-400">
                      {pick(ann.authorName, ann.authorNameEn)} · {ann.publishedAt.slice(0, 10)}
                    </p>
                  </article>
                ))}
              </div>
            </section>
          </div>
        </div>
      )}

      {activeTab === "homework" && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
          <div className="mb-4 flex items-center gap-2">
            <ClipboardCheck className="h-5 w-5 text-emerald-600" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">{t.student.homeworkTitle}</h2>
              <p className="text-xs text-slate-500">{t.student.homeworkSubtitle}</p>
            </div>
          </div>
          <div className="space-y-3">
            {dashboard.assignments.length === 0 ? (
              <p className="text-sm text-slate-500">{t.common.noData}</p>
            ) : (
              dashboard.assignments.map((asg) => {
                const badge = submissionBadge(asg.submissionStatus);
                return (
                  <div
                    key={asg.id}
                    className="rounded-xl border border-slate-200 bg-slate-50/50 p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <h3 className="font-semibold text-slate-900">
                          {pick(asg.titleZh, asg.titleEn)}
                        </h3>
                        <p className="text-xs text-emerald-700">
                          {pick(asg.courseNameZh, asg.courseNameEn)}
                        </p>
                      </div>
                      <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${badge.cls}`}>
                        {badge.label}
                      </span>
                    </div>
                    <p className="mt-2 text-sm text-slate-600">
                      {pick(asg.descriptionZh, asg.descriptionEn)}
                    </p>
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-3 text-xs text-slate-500">
                      <span>
                        {t.common.dueDate}: {asg.dueAt.slice(0, 10)}
                      </span>
                      {typeof asg.score === "number" && (
                        <span className="font-semibold text-emerald-700">
                          {t.common.score}: {asg.score}/{asg.maxScore}
                        </span>
                      )}
                    </div>
                    {asg.feedback && (
                      <p className="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
                        <span className="font-semibold">{t.student.teacherFeedbackLabel}: </span>
                        {asg.feedback}
                      </p>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </section>
      )}

      {activeTab === "ai-tutor" && (
        <AIChatPanel
          workspaceRole="student"
          aiSettings={aiSettings}
          title={t.student.aiTutorTitle}
          subtitle={t.student.aiTutorSubtitle}
        />
      )}

      {activeTab === "progress" && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
          <div className="mb-4 flex items-center gap-2">
            <TrendingUp className="h-5 w-5 text-emerald-600" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">{t.student.progressTitle}</h2>
              <p className="text-xs text-slate-500">{t.student.progressSubtitle}</p>
            </div>
          </div>
          <div className="space-y-4">
            <h3 className="text-sm font-semibold text-slate-700">{t.student.subjectMasteryTitle}</h3>
            {dashboard.courses.length === 0 ? (
              <p className="text-sm text-slate-500">{t.common.noData}</p>
            ) : (
              dashboard.courses.map((course, idx) => {
                const mastery = [94, 88, 91][idx % 3];
                return (
                  <div key={course.id} className="space-y-1.5">
                    <div className="flex items-center justify-between text-sm">
                      <span className="font-medium text-slate-800">
                        {pick(course.nameZh, course.nameEn)}
                      </span>
                      <span className="font-semibold text-emerald-700">{mastery}%</span>
                    </div>
                    <div className="h-2.5 overflow-hidden rounded-full bg-slate-100">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-500"
                        style={{ width: `${mastery}%` }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      )}
    </div>
  );
}

function StudentStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-white/15 px-4 py-3 backdrop-blur-xs">
      <p className="text-xs text-emerald-100">{label}</p>
      <p className="mt-1 text-2xl font-bold">{value}</p>
    </div>
  );
}
