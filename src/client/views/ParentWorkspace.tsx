import {
  CheckCircle2,
  Link2,
  Megaphone,
  MessageSquareHeart,
  Send,
  UserCheck,
  Users,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import type { ClientAISettings, WorkspaceDashboardResponse } from "../../shared/types";
import { AIChatPanel } from "../components/AIChatPanel";
import { useI18n } from "../i18n/context";
import { createHomeSchoolMessage, redeemParentLinkCode } from "../lib/api";

interface ParentWorkspaceProps {
  activeTab: string;
  dashboard: WorkspaceDashboardResponse;
  aiSettings: ClientAISettings;
  selectedChildId?: string;
  onSelectChild: (studentId: string) => void;
  onRefresh: (studentId?: string) => Promise<void>;
}

export function ParentWorkspace({
  activeTab,
  dashboard,
  aiSettings,
  selectedChildId,
  onSelectChild,
  onRefresh,
}: ParentWorkspaceProps) {
  const { t, pick } = useI18n();
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [sentNotice, setSentNotice] = useState<string | null>(null);

  const [linkCode, setLinkCode] = useState("");
  const [relationship, setRelationship] = useState<"mother" | "father" | "guardian">("mother");
  const [redeeming, setRedeeming] = useState(false);
  const [linkNotice, setLinkNotice] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);

  const linkedChildren = dashboard.linkedChildren ?? [];
  const activeChildId = selectedChildId || dashboard.childSummary?.studentId;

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
      onSelectChild(res.child.studentId);
      await onRefresh(res.child.studentId);
    } catch (err) {
      setLinkError(err instanceof Error ? err.message : "Failed to redeem link code");
    } finally {
      setRedeeming(false);
    }
  }

  async function handleSendMessage(e: FormEvent) {
    e.preventDefault();
    if (!subject.trim() || !body.trim()) return;
    setSending(true);
    setSentNotice(null);
    try {
      await createHomeSchoolMessage({
        recipientId: "usr_teacher_01",
        studentId: activeChildId,
        subject: subject.trim(),
        body: body.trim(),
      });
      setSubject("");
      setBody("");
      setSentNotice(t.parent.messageSent);
      await onRefresh(activeChildId);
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
          {/* Linked Children Switcher */}
          {linkedChildren.length > 0 && (
            <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
              <div className="mb-2.5 flex items-center gap-2 text-xs font-semibold text-slate-600">
                <Users className="h-4 w-4 text-amber-600" />
                <span>{t.parent.linkedChildrenTitle}</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {linkedChildren.map((child) => {
                  const isActive = child.studentId === activeChildId;
                  return (
                    <button
                      key={child.studentId}
                      type="button"
                      onClick={() => onSelectChild(child.studentId)}
                      className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                        isActive
                          ? "border-amber-500 bg-amber-50 text-amber-800 ring-2 ring-amber-500/20"
                          : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                      }`}
                    >
                      <UserCheck className="h-3.5 w-3.5" />
                      <span>{pick(child.displayName, child.displayNameEn)}</span>
                      <span className="text-[11px] font-normal text-slate-500">
                        ({pick(child.className, child.classNameEn)})
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Selected Child Summary OR Empty State */}
          {dashboard.childSummary ? (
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
          ) : (
            <section className="rounded-2xl border border-amber-200 bg-amber-50/50 p-5 text-sm text-amber-900">
              {t.parent.noLinkedChildren}
            </section>
          )}

          {/* Redeem Parent Link Code Card */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="mb-2 flex items-center gap-2">
              <Link2 className="h-5 w-5 text-amber-600" />
              <h2 className="text-base font-semibold text-slate-900">{t.parent.linkChildTitle}</h2>
            </div>
            <p className="text-xs text-slate-500">{t.parent.linkChildSubtitle}</p>

            <form
              onSubmit={handleRedeemLinkCode}
              className="mt-4 flex flex-wrap items-center gap-2.5"
            >
              <input
                type="text"
                value={linkCode}
                onChange={(e) => setLinkCode(e.target.value.toUpperCase())}
                placeholder={t.parent.linkCodePlaceholder}
                className="min-w-[200px] flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 font-mono text-xs uppercase focus:border-amber-500 focus:bg-white focus:outline-none"
              />
              <select
                value={relationship}
                onChange={(e) =>
                  setRelationship(e.target.value as "mother" | "father" | "guardian")
                }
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

          <AIChatPanel
            workspaceRole="parent"
            aiSettings={aiSettings}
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
              {dashboard.attendance.length === 0 ? (
                <p className="text-sm text-slate-500">{t.common.noData}</p>
              ) : (
                dashboard.attendance.map((rec) => (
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
                ))
              )}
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
