import {
  Award,
  BookOpen,
  CalendarCheck,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Link2,
  Megaphone,
  Sparkles,
  UserCheck,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import type { ParentChildHubResponse, ParentTimelineEvent } from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { redeemParentLinkCode } from "../../lib/api";
import { formatLocalDate } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";

interface ParentOverviewTimelinePanelProps {
  hub: ParentChildHubResponse | null;
  loading: boolean;
  hubError?: string | null;
  hasLinkedChild?: boolean;
  onRetry?: () => void;
  onChildLinked: (studentId: string) => Promise<void>;
}

export function ParentOverviewTimelinePanel({
  hub,
  loading,
  hubError,
  hasLinkedChild,
  onRetry,
  onChildLinked,
}: ParentOverviewTimelinePanelProps) {
  const { locale, t, pick } = useI18n();
  const [timelineFilter, setTimelineFilter] = useState<"all" | "attendance" | "grade" | "announcement">("all");

  // Link another child state
  const [linkCode, setLinkCode] = useState("");
  const [relationship, setRelationship] = useState<"mother" | "father" | "guardian">("mother");
  const [redeeming, setRedeeming] = useState(false);
  const [linkNotice, setLinkNotice] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);

  async function handleRedeemLinkCode(e: FormEvent) {
    e.preventDefault();
    if (!linkCode.trim()) return;
    setRedeeming(true);
    setLinkNotice(null);
    setLinkError(null);
    try {
      const res = await redeemParentLinkCode({
        code: linkCode.trim(),
        relationship,
      });
      setLinkCode("");
      setLinkNotice(t.parent.linkChildSuccess);
      await onChildLinked(res.child.studentId);
    } catch (err) {
      setLinkError(getLocalizedErrorMessage(err, t));
    } finally {
      setRedeeming(false);
    }
  }

  const filteredTimeline: ParentTimelineEvent[] = (hub?.timeline ?? []).filter(
    (ev) => timelineFilter === "all" || ev.type === timelineFilter,
  );

  const badgeClasses = (tone: ParentTimelineEvent["tone"]) => {
    if (tone === "emerald") return "bg-emerald-100 text-emerald-700";
    if (tone === "amber") return "bg-amber-100 text-amber-800";
    if (tone === "rose") return "bg-rose-100 text-rose-700";
    if (tone === "indigo") return "bg-indigo-100 text-indigo-700";
    return "bg-slate-100 text-slate-700";
  };

  const timelineIcon = (type: ParentTimelineEvent["type"]) => {
    if (type === "attendance") return <CalendarCheck className="h-4 w-4 text-emerald-600" />;
    if (type === "grade") return <Award className="h-4 w-4 text-indigo-600" />;
    return <Megaphone className="h-4 w-4 text-amber-600" />;
  };

  const submissionStatusLabel = (status: "pending" | "submitted" | "graded" | "late") => {
    if (status === "graded") return t.common.submissionGraded;
    if (status === "submitted") return t.common.submissionSubmitted;
    if (status === "late") return t.common.submissionLate;
    return t.common.submissionPending;
  };

  return (
    <div className="space-y-6">
      {hubError && hub && (
        <InlineErrorAlert message={hubError} retryLabel={t.common.retry} onRetry={onRetry} />
      )}

      {loading && !hub ? (
        <div className="flex min-h-[200px] items-center justify-center rounded-2xl border border-slate-200 bg-white text-sm text-slate-500">
          {t.common.loading}
        </div>
      ) : hubError && !hub ? (
        <InlineErrorAlert message={hubError} retryLabel={t.common.retry} onRetry={onRetry} />
      ) : hub ? (
        <>
          {/* Selected Child Snapshot + Attendance & Mistake Mastery Cards */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
                  <UserCheck className="h-6 w-6" />
                </div>
                <div>
                  <p className="text-xs font-medium text-slate-500">{t.parent.childCardTitle}</p>
                  <h2 className="text-lg font-bold text-slate-900">
                    {pick(hub.child.displayName, hub.child.displayNameEn)}
                  </h2>
                  <p className="text-xs text-slate-500">
                    {pick(hub.child.className, hub.child.classNameEn)}
                  </p>
                </div>
              </div>

              {/* Attendance Breakdown Pills */}
              <div className="flex flex-wrap gap-2 text-xs">
                <span className="rounded-xl bg-emerald-50 px-3 py-1.5 font-semibold text-emerald-700">
                  {t.parent.attendanceCountsPresent}: {hub.attendanceSummary.present}
                </span>
                <span className="rounded-xl bg-amber-50 px-3 py-1.5 font-semibold text-amber-800">
                  {t.parent.attendanceCountsLate}: {hub.attendanceSummary.late}
                </span>
                <span className="rounded-xl bg-rose-50 px-3 py-1.5 font-semibold text-rose-700">
                  {t.parent.attendanceCountsAbsent}: {hub.attendanceSummary.absent}
                </span>
                <span className="rounded-xl bg-slate-100 px-3 py-1.5 font-semibold text-slate-700">
                  {t.parent.attendanceCountsExcused}: {hub.attendanceSummary.excused}
                </span>
              </div>
            </div>
          </section>

          {/* Main Grid: Unified School Performance Timeline + Mistake Mastery & Grades */}
          <div className="grid gap-6 xl:grid-cols-12">
            {/* Unified School Performance Timeline */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs xl:col-span-7">
              <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <Clock className="h-5 w-5 text-amber-600" />
                    <h2 className="text-base font-semibold text-slate-900">
                      {t.parent.timelineTitle}
                    </h2>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-500">{t.parent.timelineSubtitle}</p>
                </div>

                <div className="flex flex-wrap gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1">
                  {(
                    [
                      { id: "all", label: t.parent.timelineFilterAll },
                      { id: "attendance", label: t.parent.timelineFilterAttendance },
                      { id: "grade", label: t.parent.timelineFilterGrades },
                      { id: "announcement", label: t.parent.timelineFilterAnnouncements },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setTimelineFilter(item.id)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                        timelineFilter === item.id
                          ? "bg-amber-600 text-white shadow-2xs"
                          : "text-slate-600 hover:bg-white hover:text-slate-900"
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              {filteredTimeline.length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-200 py-8 text-center text-sm text-slate-500">
                  {t.parent.timelineEmpty}
                </p>
              ) : (
                <div className="space-y-3">
                  {filteredTimeline.map((event) => (
                    <article
                      key={event.id}
                      className="flex gap-3 rounded-xl border border-slate-100 bg-slate-50/70 p-3.5"
                    >
                      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white shadow-2xs">
                        {timelineIcon(event.type)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h3 className="text-sm font-semibold text-slate-900">
                            {pick(event.titleZh, event.titleEn)}
                          </h3>
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${badgeClasses(
                              event.tone,
                            )}`}
                          >
                            {pick(event.badgeZh, event.badgeEn)}
                          </span>
                        </div>
                        <p className="mt-1 text-xs leading-relaxed text-slate-600">
                          {pick(event.detailZh, event.detailEn)}
                        </p>
                        <p className="mt-1.5 text-[11px] text-slate-400 tabular-nums">
                          {formatLocalDate(event.timestamp, locale)}
                        </p>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>

            {/* Right Column: Mistake Mastery + Homework/Quiz Grades & Feedback */}
            <div className="space-y-6 xl:col-span-5">
              {/* Mistake Mastery Card */}
              <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <BookOpen className="h-5 w-5 text-amber-600" />
                    <h2 className="text-base font-semibold text-slate-900">
                      {t.parent.mistakesSummaryTitle}
                    </h2>
                  </div>
                  <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-bold text-amber-700">
                    {hub.mistakesSummary.masteryRate}%
                  </span>
                </div>

                {hub.mistakesSummary.total === 0 ? (
                  <p className="text-xs text-slate-500">{t.parent.mistakesEmpty}</p>
                ) : (
                  <div className="space-y-3">
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="rounded-xl bg-emerald-50 p-2.5">
                        <p className="text-[11px] text-emerald-700">
                          {t.parent.mistakesMasteredLabel}
                        </p>
                        <p className="mt-0.5 text-lg font-bold text-emerald-800">
                          {hub.mistakesSummary.mastered}
                        </p>
                      </div>
                      <div className="rounded-xl bg-amber-50 p-2.5">
                        <p className="text-[11px] text-amber-700">
                          {t.parent.mistakesReviewingLabel}
                        </p>
                        <p className="mt-0.5 text-lg font-bold text-amber-800">
                          {hub.mistakesSummary.reviewing}
                        </p>
                      </div>
                      <div className="rounded-xl bg-rose-50 p-2.5">
                        <p className="text-[11px] text-rose-700">
                          {t.parent.mistakesUnmasteredLabel}
                        </p>
                        <p className="mt-0.5 text-lg font-bold text-rose-800">
                          {hub.mistakesSummary.unmastered}
                        </p>
                      </div>
                    </div>

                    <div className="space-y-2">
                      {hub.mistakesSummary.bySubject.map((sub) => {
                        const pct = sub.total > 0 ? Math.round((sub.mastered / sub.total) * 100) : 0;
                        return (
                          <div key={sub.subject} className="rounded-xl bg-slate-50 p-2.5 text-xs">
                            <div className="flex items-center justify-between font-medium text-slate-700">
                              <span>{sub.subject}</span>
                              <span>
                                {sub.mastered}/{sub.total} ({pct}%)
                              </span>
                            </div>
                            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-200">
                              <div
                                className="h-full rounded-full bg-emerald-500 transition-all"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </section>

              {/* Homework & Quiz Grades + Feedback */}
              <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
                <div className="mb-3 flex items-center gap-2">
                  <ClipboardCheck className="h-5 w-5 text-amber-600" />
                  <h2 className="text-base font-semibold text-slate-900">
                    {t.parent.gradesFeedbackTitle}
                  </h2>
                </div>

                {hub.assignments.length === 0 ? (
                  <p className="text-xs text-slate-500">{t.parent.gradesNoAssignments}</p>
                ) : (
                  <div className="space-y-3">
                    {hub.assignments.map((asg) => (
                      <div
                        key={asg.id}
                        className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5 text-xs"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <p className="text-sm font-semibold text-slate-900">
                              {pick(asg.titleZh, asg.titleEn)}
                            </p>
                            <p className="mt-0.5 text-slate-500 tabular-nums">
                              {pick(asg.courseNameZh, asg.courseNameEn)} · {t.common.dueDate}:{" "}
                              {formatLocalDate(asg.dueAt, locale)}
                            </p>
                          </div>
                          {typeof asg.score === "number" ? (
                            <span className="shrink-0 rounded-full bg-emerald-100 px-2.5 py-0.5 font-bold text-emerald-700 tabular-nums">
                              {asg.score}/{asg.maxScore}
                            </span>
                          ) : (
                            <span className="shrink-0 rounded-full bg-slate-200/80 px-2.5 py-0.5 font-medium text-slate-700">
                              {submissionStatusLabel(asg.submissionStatus)}
                            </span>
                          )}
                        </div>

                        {asg.feedback && (
                          <div className="mt-2 rounded-lg bg-white p-2.5 text-slate-700">
                            <span className="font-semibold text-slate-900">
                              {t.parent.gradesTeacherFeedback}:{" "}
                            </span>
                            {asg.feedback}
                          </div>
                        )}

                        {asg.aiFeedback?.feedback && (
                          <div className="mt-2 rounded-lg border border-indigo-100 bg-indigo-50/50 p-2.5 text-indigo-900">
                            <span className="inline-flex items-center gap-1 font-semibold">
                              <Sparkles className="h-3 w-3 text-indigo-600" />
                              {t.parent.gradesAiFeedback}:
                            </span>{" "}
                            {asg.aiFeedback.feedback}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </div>
        </>
      ) : !hasLinkedChild ? (
        <section className="rounded-2xl border border-amber-200 bg-amber-50/50 p-5 text-sm text-amber-900">
          {t.parent.noLinkedChildren}
        </section>
      ) : null}

      {/* Redeem Parent Link Code Card */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="mb-2 flex items-center gap-2">
          <Link2 className="h-5 w-5 text-amber-600" />
          <h2 className="text-base font-semibold text-slate-900">{t.parent.linkChildTitle}</h2>
        </div>
        <p className="text-xs text-slate-500">{t.parent.linkChildSubtitle}</p>

        <form onSubmit={handleRedeemLinkCode} className="mt-4 flex flex-wrap items-center gap-2.5">
          <input
            type="text"
            value={linkCode}
            onChange={(e) => setLinkCode(e.target.value.toUpperCase())}
            placeholder={t.parent.linkCodePlaceholder}
            className="min-w-[200px] flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 font-mono text-xs uppercase focus:border-amber-500 focus:bg-white focus:outline-none"
          />
          <select
            value={relationship}
            onChange={(e) => setRelationship(e.target.value as "mother" | "father" | "guardian")}
            aria-label={t.parent.relationshipLabel}
            className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700"
          >
            <option value="mother">{t.parent.relMother}</option>
            <option value="father">{t.parent.relFather}</option>
            <option value="guardian">{t.parent.relGuardian}</option>
          </select>
          <button
            type="submit"
            disabled={redeeming || !linkCode.trim()}
            className="rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-amber-700 disabled:opacity-50"
          >
            {redeeming ? t.parent.redeemingLink : t.parent.redeemLinkButton}
          </button>
        </form>

        {linkNotice && (
          <p className="mt-2.5 inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
            <CheckCircle2 className="h-4 w-4" />
            {linkNotice}
          </p>
        )}
        {linkError && <p className="mt-2.5 text-xs font-medium text-rose-600">{linkError}</p>}
      </section>
    </div>
  );
}
