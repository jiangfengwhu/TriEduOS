import { CheckCircle2, Megaphone, MessageSquareHeart, Send, UserCheck } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { AIProviderId, WorkspaceDashboardResponse } from "../../shared/types";
import { AIChatPanel } from "../components/AIChatPanel";
import { useI18n } from "../i18n/context";
import { createHomeSchoolMessage } from "../lib/api";

interface ParentWorkspaceProps {
  activeTab: string;
  dashboard: WorkspaceDashboardResponse;
  selectedProvider: AIProviderId;
  onRefresh: () => Promise<void>;
}

export function ParentWorkspace({
  activeTab,
  dashboard,
  selectedProvider,
  onRefresh,
}: ParentWorkspaceProps) {
  const { t, pick } = useI18n();
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [sentNotice, setSentNotice] = useState<string | null>(null);

  async function handleSendMessage(e: FormEvent) {
    e.preventDefault();
    if (!subject.trim() || !body.trim()) return;
    setSending(true);
    setSentNotice(null);
    try {
      await createHomeSchoolMessage({
        senderId: dashboard.currentUser.id,
        recipientId: "usr_teacher_01",
        subject: subject.trim(),
        body: body.trim(),
      });
      setSubject("");
      setBody("");
      setSentNotice(t.parent.messageSent);
      await onRefresh();
    } finally {
      setSending(false);
    }
  }

  const attendanceLabel = (status: "present" | "late" | "absent" | "excused") => {
    if (status === "present") return t.common.statusPresent;
    if (status === "late") return t.common.statusLate;
    if (status === "absent") return t.common.statusAbsent;
    return t.common.statusExcused;
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <section className="rounded-2xl border border-amber-100 bg-gradient-to-r from-amber-500 to-orange-500 p-6 text-white shadow-sm">
        <h1 className="text-2xl font-bold tracking-tight">{t.parent.welcomeTitle}</h1>
        <p className="mt-1.5 max-w-2xl text-sm text-amber-50">{t.parent.welcomeSubtitle}</p>
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <ParentStat label={t.parent.statAvgScore} value={String(dashboard.stats.primaryCount)} />
          <ParentStat
            label={t.parent.statCompletedTasks}
            value={String(dashboard.stats.secondaryCount)}
          />
          <ParentStat label={t.parent.statAttendanceRate} value={dashboard.stats.tertiaryValue} />
          <ParentStat
            label={t.parent.statMessages}
            value={String(dashboard.stats.quaternaryCount)}
          />
        </div>
      </section>

      {activeTab === "overview" && (
        <div className="space-y-6">
          {dashboard.childSummary && (
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
                    <UserCheck className="h-6 w-6" />
                  </div>
                  <div>
                    <p className="text-xs font-medium text-slate-500">{t.parent.childCardTitle}</p>
                    <h2 className="text-lg font-bold text-slate-900">
                      {pick(
                        dashboard.childSummary.displayName,
                        dashboard.childSummary.displayNameEn,
                      )}
                    </h2>
                    <p className="text-xs text-slate-500">
                      {pick(dashboard.childSummary.className, dashboard.childSummary.classNameEn)}
                    </p>
                  </div>
                </div>
                <div className="flex gap-4 text-center">
                  <div className="rounded-xl bg-slate-50 px-4 py-2">
                    <p className="text-xs text-slate-500">{t.parent.statAvgScore}</p>
                    <p className="text-lg font-bold text-slate-900">
                      {dashboard.childSummary.averageScore}
                    </p>
                  </div>
                  <div className="rounded-xl bg-slate-50 px-4 py-2">
                    <p className="text-xs text-slate-500">{t.parent.statAttendanceRate}</p>
                    <p className="text-lg font-bold text-emerald-700">
                      {dashboard.childSummary.attendanceRate}%
                    </p>
                  </div>
                </div>
              </div>
            </section>
          )}

          <AIChatPanel
            workspaceRole="parent"
            selectedProvider={selectedProvider}
            title={t.parent.aiAdvisorTitle}
            subtitle={t.parent.aiAdvisorSubtitle}
          />
        </div>
      )}

      {activeTab === "attendance" && (
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <h2 className="mb-4 text-base font-semibold text-slate-900">
              {t.parent.attendanceSummaryTitle}
            </h2>
            <div className="space-y-2.5">
              {dashboard.attendance.map((rec) => (
                <div
                  key={rec.id}
                  className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 p-3.5 text-sm"
                >
                  <div>
                    <p className="font-medium text-slate-900">{rec.recordDate}</p>
                    <p className="text-xs text-slate-500">{pick(rec.noteZh, rec.noteEn)}</p>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                      rec.status === "present"
                        ? "bg-emerald-100 text-emerald-700"
                        : "bg-amber-100 text-amber-800"
                    }`}
                  >
                    {attendanceLabel(rec.status)}
                  </span>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="mb-4 flex items-center gap-2">
              <Megaphone className="h-5 w-5 text-amber-600" />
              <h2 className="text-base font-semibold text-slate-900">{t.parent.noticesTitle}</h2>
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

      {activeTab === "communication" && (
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="mb-4 flex items-center gap-2">
              <MessageSquareHeart className="h-5 w-5 text-amber-600" />
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  {t.parent.communicationTitle}
                </h2>
                <p className="text-xs text-slate-500">{t.parent.communicationSubtitle}</p>
              </div>
            </div>
            <div className="space-y-3">
              {dashboard.messages.map((msg) => (
                <article
                  key={msg.id}
                  className="rounded-xl border border-slate-100 bg-slate-50/70 p-4"
                >
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                    <span className="font-semibold text-slate-800">
                      {pick(msg.senderName, msg.senderNameEn)}
                    </span>
                    <span>{msg.createdAt.slice(0, 10)}</span>
                  </div>
                  <p className="mt-1 text-sm font-semibold text-slate-900">{msg.subject}</p>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">{msg.body}</p>
                </article>
              ))}
            </div>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <h2 className="mb-4 text-base font-semibold text-slate-900">
              {t.parent.newMessageTitle}
            </h2>
            <form onSubmit={handleSendMessage} className="space-y-3.5">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  {t.parent.messageSubjectLabel}
                </label>
                <input
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder={t.parent.messageSubjectPlaceholder}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-amber-500 focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  {t.parent.messageBodyLabel}
                </label>
                <textarea
                  rows={5}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder={t.parent.messageBodyPlaceholder}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-amber-500 focus:bg-white focus:outline-none"
                />
              </div>
              {sentNotice && (
                <p className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                  <CheckCircle2 className="h-4 w-4" />
                  {sentNotice}
                </p>
              )}
              <button
                type="submit"
                disabled={sending || !subject.trim() || !body.trim()}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-amber-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-amber-700 disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
                <span>{sending ? t.common.saving : t.parent.sendMessage}</span>
              </button>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}

function ParentStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-white/15 px-4 py-3 backdrop-blur-xs">
      <p className="text-xs text-amber-50">{label}</p>
      <p className="mt-1 text-2xl font-bold">{value}</p>
    </div>
  );
}
