import { CheckCircle2, Megaphone, Pin, PinOff, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { AnnouncementItem, SchoolClassSummary } from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import {
  createAnnouncement,
  deleteAnnouncement,
  listAnnouncements,
  toggleAnnouncementPin,
} from "../../lib/api";
import { formatLocalDate } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { useConfirm } from "../ui/ConfirmDialog";

interface AnnouncementsPanelProps {
  classes: SchoolClassSummary[];
  initialAnnouncements: AnnouncementItem[];
  onRefreshDashboard: () => Promise<void>;
}

export function AnnouncementsPanel({
  classes,
  initialAnnouncements,
  onRefreshDashboard,
}: AnnouncementsPanelProps) {
  const { locale, t, pick } = useI18n();
  const confirm = useConfirm();

  const [announcements, setAnnouncements] = useState<AnnouncementItem[]>(initialAnnouncements);
  const [filterClassId, setFilterClassId] = useState<string>("");
  const [loading, setLoading] = useState(false);

  // Composer state
  const [composeClassId, setComposeClassId] = useState<string>("");
  const [annTitle, setAnnTitle] = useState("");
  const [annBody, setAnnBody] = useState("");
  const [annAudience, setAnnAudience] = useState<"all" | "teachers" | "students" | "parents">(
    "all",
  );
  const [annPriority, setAnnPriority] = useState<"normal" | "important" | "urgent">("normal");
  const [publishing, setPublishing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadAnnouncements = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listAnnouncements(filterClassId || undefined);
      setAnnouncements(res.announcements);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setLoading(false);
    }
  }, [filterClassId, t]);

  useEffect(() => {
    void loadAnnouncements();
  }, [loadAnnouncements]);

  async function handlePublish(e: FormEvent) {
    e.preventDefault();
    if (!annTitle.trim() || !annBody.trim()) return;
    setPublishing(true);
    setNotice(null);
    setError(null);
    try {
      await createAnnouncement({
        classId: composeClassId || undefined,
        titleZh: annTitle.trim(),
        titleEn: annTitle.trim(),
        bodyZh: annBody.trim(),
        bodyEn: annBody.trim(),
        audience: annAudience,
        priority: annPriority,
      });
      setAnnTitle("");
      setAnnBody("");
      setNotice(t.common.success);
      await loadAnnouncements();
      await onRefreshDashboard();
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setPublishing(false);
    }
  }

  async function handleTogglePin(ann: AnnouncementItem) {
    setBusyId(ann.id);
    setError(null);
    try {
      await toggleAnnouncementPin(ann.id, !ann.isPinned);
      await loadAnnouncements();
      await onRefreshDashboard();
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(annId: string) {
    const ok = await confirm({
      title: t.confirm.deleteAnnouncementTitle,
      description: t.confirm.deleteAnnouncementDesc,
      variant: "danger",
    });
    if (!ok) return;
    setBusyId(annId);
    setError(null);
    setNotice(null);
    try {
      await deleteAnnouncement(annId);
      setNotice(t.teacher.annDeletedSuccess);
      await loadAnnouncements();
      await onRefreshDashboard();
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setBusyId(null);
    }
  }

  const priorityLabel = (priority: "normal" | "important" | "urgent") => {
    if (priority === "urgent") return t.common.priorityUrgent;
    if (priority === "important") return t.common.priorityImportant;
    return t.common.priorityNormal;
  };

  const classNameById = (classId?: string | null) => {
    if (!classId) return t.teacher.schoolWideOption;
    const found = classes.find((c) => c.id === classId);
    return found ? pick(found.className, found.classNameEn) : classId;
  };

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {/* Announcement Composer */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="mb-4 flex items-center gap-2">
          <Megaphone className="h-5 w-5 text-indigo-600" />
          <h2 className="text-base font-semibold text-slate-900">
            {t.teacher.newAnnouncementTitle}
          </h2>
        </div>

        <form onSubmit={handlePublish} className="space-y-3.5">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">
              {t.teacher.annClassScopeLabel}
            </label>
            <select
              value={composeClassId}
              onChange={(e) => setComposeClassId(e.target.value)}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
            >
              <option value="">{t.teacher.schoolWideOption}</option>
              {classes.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  {pick(cls.className, cls.classNameEn)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">
              {t.teacher.announcementTitleLabel}
            </label>
            <input
              type="text"
              required
              value={annTitle}
              onChange={(e) => setAnnTitle(e.target.value)}
              placeholder={t.teacher.announcementTitlePlaceholder}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">
              {t.teacher.announcementBodyLabel}
            </label>
            <textarea
              rows={4}
              required
              value={annBody}
              onChange={(e) => setAnnBody(e.target.value)}
              placeholder={t.teacher.announcementBodyPlaceholder}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">
                {t.teacher.announcementAudienceLabel}
              </label>
              <select
                value={annAudience}
                onChange={(e) =>
                  setAnnAudience(e.target.value as "all" | "teachers" | "students" | "parents")
                }
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
              >
                <option value="all">{t.common.audienceAll}</option>
                <option value="teachers">{t.common.audienceTeachers}</option>
                <option value="students">{t.common.audienceStudents}</option>
                <option value="parents">{t.common.audienceParents}</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">
                {t.teacher.announcementPriorityLabel}
              </label>
              <select
                value={annPriority}
                onChange={(e) =>
                  setAnnPriority(e.target.value as "normal" | "important" | "urgent")
                }
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
              >
                <option value="normal">{t.common.priorityNormal}</option>
                <option value="important">{t.common.priorityImportant}</option>
                <option value="urgent">{t.common.priorityUrgent}</option>
              </select>
            </div>
          </div>

          {notice && (
            <p className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
              <CheckCircle2 className="h-4 w-4" />
              {notice}
            </p>
          )}
          {error && <p className="text-xs font-medium text-rose-600">{error}</p>}

          <button
            type="submit"
            disabled={publishing || !annTitle.trim() || !annBody.trim()}
            className="w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-indigo-700 disabled:opacity-50"
          >
            {publishing ? t.common.saving : t.teacher.publishAnnouncement}
          </button>
        </form>
      </section>

      {/* Announcements List with Filter, Pin/Unpin & Delete */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900">
            {t.teacher.recentAnnouncements}
          </h2>
          <div className="flex items-center gap-2">
            <label className="text-xs text-slate-500">{t.teacher.annFilterLabel}</label>
            <select
              value={filterClassId}
              onChange={(e) => setFilterClassId(e.target.value)}
              className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700"
            >
              <option value="">{t.teacher.allClassesOption}</option>
              {classes.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  {pick(cls.className, cls.classNameEn)}
                </option>
              ))}
            </select>
          </div>
        </div>

        {loading ? (
          <p className="py-8 text-center text-sm text-slate-400">{t.common.loading}</p>
        ) : announcements.length === 0 ? (
          <p className="py-8 text-center text-sm text-slate-500">{t.teacher.annEmpty}</p>
        ) : (
          <div className="space-y-3">
            {announcements.map((ann) => (
              <article
                key={ann.id}
                className={`rounded-xl border p-4 ${
                  ann.isPinned
                    ? "border-indigo-200 bg-indigo-50/40"
                    : "border-slate-100 bg-slate-50/70"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {ann.isPinned && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                          <Pin className="h-3 w-3" />
                          {t.teacher.annPinnedBadge}
                        </span>
                      )}
                      <span className="rounded-full bg-slate-200/80 px-2 py-0.5 text-[10px] font-medium text-slate-700">
                        {classNameById(ann.classId)}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                          ann.priority === "urgent"
                            ? "bg-rose-100 text-rose-700"
                            : ann.priority === "important"
                              ? "bg-amber-100 text-amber-800"
                              : "bg-slate-100 text-slate-600"
                        }`}
                      >
                        {priorityLabel(ann.priority)}
                      </span>
                    </div>
                    <h3 className="mt-1.5 text-sm font-semibold text-slate-900">
                      {pick(ann.titleZh, ann.titleEn)}
                    </h3>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={busyId === ann.id}
                      onClick={() => void handleTogglePin(ann)}
                      title={ann.isPinned ? t.teacher.annUnpinBtn : t.teacher.annPinBtn}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 hover:text-indigo-700 disabled:opacity-50"
                    >
                      {ann.isPinned ? (
                        <>
                          <PinOff className="h-3 w-3" />
                          <span>{t.teacher.annUnpinBtn}</span>
                        </>
                      ) : (
                        <>
                          <Pin className="h-3 w-3" />
                          <span>{t.teacher.annPinBtn}</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={busyId === ann.id}
                      onClick={() => void handleDelete(ann.id)}
                      title={t.teacher.annDeleteBtn}
                      className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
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
  );
}
