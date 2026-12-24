import { Calendar, ClipboardCheck, Megaphone, TrendingUp } from "lucide-react";
import type { AIProviderId, WorkspaceDashboardResponse } from "../../shared/types";
import { AIChatPanel } from "../components/AIChatPanel";
import { useI18n } from "../i18n/context";

interface StudentWorkspaceProps {
  activeTab: string;
  dashboard: WorkspaceDashboardResponse;
  selectedProvider: AIProviderId;
}

export function StudentWorkspace({
  activeTab,
  dashboard,
  selectedProvider,
}: StudentWorkspaceProps) {
  const { t, pick } = useI18n();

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
              {dashboard.courses.map((course) => (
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
              ))}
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
            {dashboard.assignments.map((asg) => {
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
            })}
          </div>
        </section>
      )}

      {activeTab === "ai-tutor" && (
        <AIChatPanel
          workspaceRole="student"
          selectedProvider={selectedProvider}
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
            {dashboard.courses.map((course, idx) => {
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
            })}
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
