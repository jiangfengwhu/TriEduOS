import {
  BellRing,
  CheckCircle2,
  Download,
  Eye,
  Lock,
  Megaphone,
  Paperclip,
  Pencil,
  Pin,
  PinOff,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState, type SubmitEvent } from "react";
import { toast } from "sonner";
import type {
  AgentFocusedEntity,
  AnnouncementItem,
  AnnouncementReceiptsResponse,
  ClientAISettings,
  SchoolClassSummary,
} from "../../../shared/types";
import {
  useAgentWorkspaceRefresh,
  useWorkspaceDraftConsumer,
} from "../../agent/useWorkspaceDraftConsumer";
import { AiPrefillBanner } from "../agent/AiPrefillBanner";
import { useI18n } from "../../i18n/context";
import { useIsSandbox } from "../../context/SandboxContext";
import { SandboxWriteGuard } from "../SandboxWriteGuard";
import {
  buildStorageDownloadUrl,
  createAnnouncement,
  deleteAnnouncement,
  fetchAnnouncementReceipts,
  listAnnouncements,
  remindAnnouncementUnread,
  toggleAnnouncementPin,
  updateAnnouncement,
} from "../../lib/api";
import { formatLocalDate, formatLocalDateTime } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { restoreRecycleBinItem } from "../../lib/recycle-bin-api";
import { useTeacherDraftGuard } from "../../hooks/useTeacherDraftGuard";
import { DraftRecoveryBanner } from "./DraftRecoveryBanner";
import { useConfirm } from "../ui/ConfirmDialog";
import { Dialog } from "../ui/Dialog";
import { FileUploadDropzone } from "../ui/FileUploadDropzone";
import { CardListSkeleton, ContentFadeIn } from "../ui/Skeleton";
import { InlineAIPolishTextarea } from "../common/InlineAIPolishTextarea";

interface AnnouncementsPanelProps {
  classes: SchoolClassSummary[];
  initialAnnouncements: AnnouncementItem[];
  onRefreshDashboard: () => Promise<void>;
  aiSettings?: ClientAISettings;
  currentUserId?: string;
  schoolId?: string;
}

interface AnnouncementDraftPayload {
  classId: string;
  title: string;
  body: string;
  audience: "all" | "teachers" | "students" | "parents";
  priority: "normal" | "important" | "urgent";
}

export function AnnouncementsPanel({
  classes,
  initialAnnouncements,
  onRefreshDashboard,
  aiSettings,
  currentUserId,
  schoolId,
}: AnnouncementsPanelProps) {
  const { locale, t, pick } = useI18n();
  const isSandbox = useIsSandbox();
  const confirm = useConfirm();
  const receiptsTitleId = useId();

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
  const [annAttach, setAnnAttach] = useState<{
    key: string;
    name: string;
    mime: string;
  } | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [receiptModalAnn, setReceiptModalAnn] = useState<AnnouncementItem | null>(null);
  const [receiptsData, setReceiptsData] = useState<AnnouncementReceiptsResponse | null>(null);
  const [loadingReceipts, setLoadingReceipts] = useState(false);
  const [receiptTab, setReceiptTab] = useState<"unread" | "read">("unread");
  const [remindingUnread, setRemindingUnread] = useState(false);
  const [remindNotice, setRemindNotice] = useState<string | null>(null);
  const [remindError, setRemindError] = useState<string | null>(null);

  // Edit Announcement Modal State (non-destructive, preserves receipts)
  const [editingAnn, setEditingAnn] = useState<AnnouncementItem | null>(null);

  const announcementAgentContext = useMemo(() => {
    const focusedAnn = receiptModalAnn || editingAnn;
    const effectiveClassId =
      focusedAnn?.classId || composeClassId || filterClassId || "";
    const activeClass = classes.find((c) => c.id === effectiveClassId);
    const entities: AgentFocusedEntity[] = [];
    if (focusedAnn) {
      entities.push({
        type: "announcement",
        id: focusedAnn.id,
        label: pick(focusedAnn.titleZh, focusedAnn.titleEn),
        sublabel: focusedAnn.priority,
      });
    }
    if (!effectiveClassId && entities.length === 0) return null;
    return {
      classId: effectiveClassId || undefined,
      className: activeClass ? pick(activeClass.className, activeClass.classNameEn) : undefined,
      entities,
    };
  }, [classes, receiptModalAnn, editingAnn, composeClassId, filterClassId, pick]);
  const annDraftConsumer = useWorkspaceDraftConsumer({
    sourceId: "teacher-announcements",
    contextLayer: announcementAgentContext,
    targetTab: "admin",
    formKeys: ["announcement"],
    captureSnapshot: () => ({
      composeClassId,
      annTitle,
      annBody,
      annAudience,
      annPriority,
    }),
    restoreSnapshot: (snap) => {
      setComposeClassId(snap.composeClassId);
      setAnnTitle(snap.annTitle);
      setAnnBody(snap.annBody);
      setAnnAudience(snap.annAudience);
      setAnnPriority(snap.annPriority);
    },
    onApplyDraft: (values) => {
      if (typeof values.classId === "string") {
        setComposeClassId(values.classId.trim());
      }
      const nextTitle =
        (typeof values.titleZh === "string" && values.titleZh.trim()) ||
        (typeof values.titleEn === "string" && values.titleEn.trim()) ||
        (typeof values.title === "string" && values.title.trim()) ||
        "";
      if (nextTitle) setAnnTitle(nextTitle);
      const nextBody =
        (typeof values.bodyZh === "string" && values.bodyZh.trim()) ||
        (typeof values.bodyEn === "string" && values.bodyEn.trim()) ||
        (typeof values.body === "string" && values.body.trim()) ||
        "";
      if (nextBody) setAnnBody(nextBody);
      if (
        values.audience === "all" ||
        values.audience === "teachers" ||
        values.audience === "students" ||
        values.audience === "parents"
      ) {
        setAnnAudience(values.audience);
      }
      if (
        values.priority === "normal" ||
        values.priority === "important" ||
        values.priority === "urgent"
      ) {
        setAnnPriority(values.priority);
      }
      return true;
    },
  });
  const [editTitle, setEditTitle] = useState("");
  const [editBody, setEditBody] = useState("");
  const [editAudience, setEditAudience] = useState<"all" | "teachers" | "students" | "parents">(
    "all",
  );
  const [editPriority, setEditPriority] = useState<"normal" | "important" | "urgent">("normal");
  const [editAttach, setEditAttach] = useState<{
    key: string;
    name: string;
    mime: string;
  } | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const composeDraftData = useMemo<AnnouncementDraftPayload>(
    () => ({
      classId: composeClassId,
      title: annTitle,
      body: annBody,
      audience: annAudience,
      priority: annPriority,
    }),
    [composeClassId, annTitle, annBody, annAudience, annPriority],
  );
  const isComposeDirty = Boolean(annTitle.trim() || annBody.trim());
  const composeDraftGuard = useTeacherDraftGuard<AnnouncementDraftPayload>({
    enabled: true,
    userId: currentUserId ?? "",
    schoolId: schoolId ?? "default",
    entityType: "announcement",
    entityId: "new",
    data: composeDraftData,
    isDirty: isComposeDirty,
    onRestore: (draft) => {
      setComposeClassId(draft.classId ?? "");
      setAnnTitle(draft.title ?? "");
      setAnnBody(draft.body ?? "");
      setAnnAudience(draft.audience ?? "all");
      setAnnPriority(draft.priority ?? "normal");
      toast.success(t.draftGuard.restoredToast);
    },
  });

  const editDraftData = useMemo<AnnouncementDraftPayload>(
    () => ({
      classId: editingAnn?.classId ?? "",
      title: editTitle,
      body: editBody,
      audience: editAudience,
      priority: editPriority,
    }),
    [editingAnn?.classId, editTitle, editBody, editAudience, editPriority],
  );
  const isEditDirty = useMemo(() => {
    if (!editingAnn) return false;
    const origTitle = pick(editingAnn.titleZh, editingAnn.titleEn);
    const origBody = pick(editingAnn.bodyZh, editingAnn.bodyEn);
    return (
      editTitle !== origTitle ||
      editBody !== origBody ||
      editAudience !== editingAnn.audience ||
      editPriority !== editingAnn.priority ||
      (editAttach?.key ?? null) !== (editingAnn.attachmentKey ?? null)
    );
  }, [editingAnn, editTitle, editBody, editAudience, editPriority, editAttach, pick]);

  const editDraftGuard = useTeacherDraftGuard<AnnouncementDraftPayload>({
    enabled: Boolean(editingAnn),
    userId: currentUserId ?? "",
    schoolId: schoolId ?? "default",
    entityType: "announcement",
    entityId: editingAnn?.id ?? "edit",
    data: editDraftData,
    isDirty: isEditDirty,
    onRestore: (draft) => {
      setEditTitle(draft.title ?? "");
      setEditBody(draft.body ?? "");
      setEditAudience(draft.audience ?? "all");
      setEditPriority(draft.priority ?? "normal");
      toast.success(t.draftGuard.restoredToast);
    },
  });

  async function handleRequestCloseEditModal() {
    if (isEditDirty) {
      editDraftGuard.flushDraftNow();
      const ok = await confirm({
        title: t.draftGuard.unsavedConfirmTitle,
        description: t.draftGuard.unsavedConfirmDesc,
        confirmLabel: t.draftGuard.unsavedConfirmDiscardBtn,
        cancelLabel: t.confirm.cancel,
      });
      if (!ok) return;
    }
    setEditingAnn(null);
  }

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

  useAgentWorkspaceRefresh(["announcements"], () => {
    void loadAnnouncements();
  });

  async function handlePublish(e: SubmitEvent<HTMLFormElement>) {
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
        attachmentKey: annAttach?.key ?? null,
        attachmentName: annAttach?.name ?? null,
        attachmentMime: annAttach?.mime ?? null,
      });
      setAnnTitle("");
      setAnnBody("");
      setAnnAttach(null);
      composeDraftGuard.clearDraft();
      setNotice(t.common.success);
      await loadAnnouncements();
      await onRefreshDashboard();
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setPublishing(false);
    }
  }

  function startEditAnnouncement(ann: AnnouncementItem) {
    setEditingAnn(ann);
    setEditTitle(pick(ann.titleZh, ann.titleEn));
    setEditBody(pick(ann.bodyZh, ann.bodyEn));
    setEditAudience(ann.audience);
    setEditPriority(ann.priority);
    setEditAttach(
      ann.attachmentKey
        ? {
            key: ann.attachmentKey,
            name: ann.attachmentName || ann.attachmentKey.split("/").pop() || "attachment",
            mime: ann.attachmentMime || "application/octet-stream",
          }
        : null,
    );
  }

  async function handleSaveEditAnnouncement(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!editingAnn || !editTitle.trim() || !editBody.trim()) return;
    setSavingEdit(true);
    setError(null);
    setNotice(null);
    try {
      await updateAnnouncement(editingAnn.id, {
        titleZh: editTitle.trim(),
        titleEn: editTitle.trim(),
        bodyZh: editBody.trim(),
        bodyEn: editBody.trim(),
        audience: editAudience,
        priority: editPriority,
        attachmentKey: editAttach?.key ?? null,
        attachmentName: editAttach?.name ?? null,
        attachmentMime: editAttach?.mime ?? null,
      });
      editDraftGuard.clearDraft();
      setEditingAnn(null);
      setNotice(t.loop7.announcementUpdatedSuccess);
      await loadAnnouncements();
      await onRefreshDashboard();
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleRemindUnread(parentIds?: string[]) {
    if (!receiptModalAnn || remindingUnread) return;
    setRemindingUnread(true);
    setRemindNotice(null);
    setRemindError(null);
    try {
      const res = await remindAnnouncementUnread(receiptModalAnn.id, parentIds);
      setRemindNotice(
        t.loop7.remindUnreadSuccess.replace("{count}", String(res.remindedCount)),
      );
    } catch (err) {
      setRemindError(getLocalizedErrorMessage(err, t));
    } finally {
      setRemindingUnread(false);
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
      toast.success(t.recycleBin.deletedToBinToast, {
        action: {
          label: t.recycleBin.undoBtn,
          onClick: () => {
            void (async () => {
              try {
                await restoreRecycleBinItem("announcement", annId);
                toast.success(t.recycleBin.restoredToast);
                await loadAnnouncements();
                await onRefreshDashboard();
              } catch (restoreErr) {
                toast.error(getLocalizedErrorMessage(restoreErr, t));
              }
            })();
          },
        },
      });
      await loadAnnouncements();
      await onRefreshDashboard();
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setBusyId(null);
    }
  }

  async function handleOpenReceipts(ann: AnnouncementItem) {
    setReceiptModalAnn(ann);
    setReceiptTab("unread");
    setLoadingReceipts(true);
    setReceiptsData(null);
    setRemindNotice(null);
    setRemindError(null);
    setError(null);
    try {
      const data = await fetchAnnouncementReceipts(ann.id);
      setReceiptsData(data);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setLoadingReceipts(false);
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
      <section className="min-w-0 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs">
        <div className="mb-4 flex items-center gap-2">
          <Megaphone className="h-5 w-5 text-[var(--role-soft-ink)]" />
          <h2 className="text-base font-semibold text-[var(--ink-primary)]">
            {t.teacher.newAnnouncementTitle}
          </h2>
        </div>

        <AiPrefillBanner
          appliedDraft={annDraftConsumer.appliedDraft}
          canUndo={annDraftConsumer.canUndo}
          onUndo={annDraftConsumer.undoDraft}
          onDismiss={annDraftConsumer.dismissBanner}
          className="mb-3.5"
        />

        {composeDraftGuard.pendingDraft && (
          <div className="mb-3.5">
            <DraftRecoveryBanner
              savedAt={composeDraftGuard.pendingDraft.savedAt}
              onRestore={composeDraftGuard.restorePendingDraft}
              onDiscard={() => {
                composeDraftGuard.discardPendingDraft();
                toast.info(t.draftGuard.discardedToast);
              }}
              testIdPrefix="announcement-compose-draft"
            />
          </div>
        )}

        <form onSubmit={handlePublish} className="space-y-3.5">
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
              {t.teacher.annClassScopeLabel}
            </label>
            <select
              value={composeClassId}
              onChange={(e) => setComposeClassId(e.target.value)}
              className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm"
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
            <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
              {t.teacher.announcementTitleLabel}
            </label>
            <input
              type="text"
              required
              value={annTitle}
              onChange={(e) => setAnnTitle(e.target.value)}
              placeholder={t.teacher.announcementTitlePlaceholder}
              className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3.5 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
              {t.teacher.announcementBodyLabel}
            </label>
            <InlineAIPolishTextarea
              rows={4}
              required
              value={annBody}
              onValueChange={setAnnBody}
              aiSettings={aiSettings}
              userId={currentUserId}
              placeholder={t.teacher.announcementBodyPlaceholder}
              polishScenario="announcement"
              contextHint={locale === "en" ? "School/Class Announcement Body" : "家校公告正文"}
              testId="announcement-create-body-polish"
              className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3.5 py-2 text-sm focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="min-w-0">
              <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                {t.teacher.announcementAudienceLabel}
              </label>
              <select
                value={annAudience}
                onChange={(e) =>
                  setAnnAudience(e.target.value as "all" | "teachers" | "students" | "parents")
                }
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm"
              >
                <option value="all">{t.common.audienceAll}</option>
                <option value="teachers">{t.common.audienceTeachers}</option>
                <option value="students">{t.common.audienceStudents}</option>
                <option value="parents">{t.common.audienceParents}</option>
              </select>
            </div>
            <div className="min-w-0">
              <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                {t.teacher.announcementPriorityLabel}
              </label>
              <select
                value={annPriority}
                onChange={(e) =>
                  setAnnPriority(e.target.value as "normal" | "important" | "urgent")
                }
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm"
              >
                <option value="normal">{t.common.priorityNormal}</option>
                <option value="important">{t.common.priorityImportant}</option>
                <option value="urgent">{t.common.priorityUrgent}</option>
              </select>
            </div>
          </div>

          {/* Single Attachment Upload (PNG/JPEG/WebP/PDF <= 10MB) */}
          <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 p-3">
            <div className="space-y-2">
              <div>
                <p className="text-xs font-medium text-[var(--ink-secondary)]">
                  {t.loop7.announcementAttachmentLabel}
                </p>
                <p className="text-xs text-[var(--ink-muted)]">{t.loop7.announcementAttachmentHint}</p>
              </div>
              {annAttach ? (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs">
                  <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-[var(--role-soft-ink)]">
                    <Paperclip className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{annAttach.name}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setAnnAttach(null)}
                    className="shrink-0 text-xs font-medium text-rose-600 hover:underline"
                  >
                    {t.loop7.announcementRemoveAttachment}
                  </button>
                </div>
              ) : (
                <FileUploadDropzone
                  category="announcements"
                  scopeId={composeClassId || "school"}
                  compact
                  disabled={publishing}
                  label={t.loop7.announcementUploadBtn}
                  onError={(msg) => setError(msg)}
                  onUploaded={({ object, file }) => {
                    setAnnAttach({
                      key: object.key,
                      name: file.name,
                      mime: object.contentType || file.type || "application/octet-stream",
                    });
                    setError(null);
                  }}
                />
              )}
            </div>
          </div>

          {notice && (
            <p className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
              <CheckCircle2 className="h-4 w-4" />
              {notice}
            </p>
          )}
          {error && <p className="text-xs font-medium text-rose-600">{error}</p>}

          {composeDraftGuard.draftSavedAt && isComposeDirty && (
            <p className="text-xs text-[var(--ink-muted)]" data-testid="announcement-compose-draft-hint">
              {t.draftGuard.savedAtHint.replace(
                "{time}",
                formatLocalDateTime(composeDraftGuard.draftSavedAt, locale),
              )}
            </p>
          )}

          <SandboxWriteGuard
            hint={t.auth.sandboxReadOnlyPublishAnnouncementHint}
            tooltipAlign="left"
            className="w-full"
          >
            <button
              type="submit"
              data-testid="publish-announcement-btn"
              disabled={isSandbox || publishing || !annTitle.trim() || !annBody.trim()}
              aria-disabled={isSandbox || undefined}
              className={`inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2.5 text-sm font-medium text-white transition hover:bg-[var(--role-primary-hover)] disabled:opacity-50 ${
                isSandbox ? "pointer-events-none" : ""
              }`}
            >
              {isSandbox && <Lock className="h-3.5 w-3.5" aria-hidden="true" />}
              <span>{publishing ? t.common.saving : t.teacher.publishAnnouncement}</span>
            </button>
          </SandboxWriteGuard>
        </form>
      </section>

      {/* Announcements List with Filter, Pin/Unpin & Delete */}
      <section className="min-w-0 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-[var(--ink-primary)]">
            {t.teacher.recentAnnouncements}
          </h2>
          <div className="flex items-center gap-2">
            <label className="text-xs text-[var(--ink-muted)]">{t.teacher.annFilterLabel}</label>
            <select
              value={filterClassId}
              onChange={(e) => setFilterClassId(e.target.value)}
              className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)]"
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
          <CardListSkeleton count={3} />
        ) : announcements.length === 0 ? (
          <p className="py-8 text-center text-sm text-[var(--ink-muted)]">{t.teacher.annEmpty}</p>
        ) : (
          <ContentFadeIn className="space-y-3">
            {announcements.map((ann) => (
              <article
                key={ann.id}
                className={`rounded-xl border p-4 ${
                  ann.isPinned
                    ? "border-[var(--role-border)] bg-[var(--role-soft)]/50"
                    : "border-[var(--surface-border-subtle)] bg-[var(--surface-muted)]/70"
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {ann.isPinned && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--role-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)]">
                          <Pin className="h-3 w-3" />
                          {t.teacher.annPinnedBadge}
                        </span>
                      )}
                      <span className="rounded-full bg-[var(--surface-hover)]/80 px-2 py-0.5 text-xs font-medium text-[var(--ink-secondary)]">
                        {classNameById(ann.classId)}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                          ann.priority === "urgent"
                            ? "bg-rose-100 text-rose-700"
                            : ann.priority === "important"
                              ? "bg-amber-100 text-amber-800"
                              : "bg-[var(--surface-muted)] text-[var(--ink-secondary)]"
                        }`}
                      >
                        {priorityLabel(ann.priority)}
                      </span>
                      {ann.updatedAt && (
                        <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs font-semibold text-sky-700">
                          {t.loop7.announcementUpdatedBadge}
                        </span>
                      )}
                    </div>
                    <h3 className="mt-1.5 text-sm font-semibold text-[var(--ink-primary)]">
                      {pick(ann.titleZh, ann.titleEn)}
                    </h3>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={busyId === ann.id}
                      onClick={() => startEditAnnouncement(ann)}
                      title={t.loop7.editAnnouncementBtn}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--role-soft-ink)] disabled:opacity-50"
                    >
                      <Pencil className="h-3 w-3" />
                      <span>{t.loop7.editAnnouncementBtn}</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyId === ann.id}
                      onClick={() => void handleTogglePin(ann)}
                      title={ann.isPinned ? t.teacher.annUnpinBtn : t.teacher.annPinBtn}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--role-soft-ink)] disabled:opacity-50"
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
                      className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-1.5 text-[var(--ink-muted)] hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">
                  {pick(ann.bodyZh, ann.bodyEn)}
                </p>
                {ann.attachmentKey && (
                  <a
                    href={buildStorageDownloadUrl(ann.attachmentKey, "inline")}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-medium text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]"
                  >
                    <Download className="h-3 w-3" />
                    <span>{ann.attachmentName || t.loop7.announcementDownloadAttachment}</span>
                  </a>
                )}
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-[var(--ink-muted)] tabular-nums">
                    {pick(ann.authorName, ann.authorNameEn)} ·{" "}
                    {formatLocalDate(ann.publishedAt, locale)}
                  </p>
                  {typeof ann.targetParentCount === "number" && (
                    <div className="flex items-center gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-medium text-[var(--ink-secondary)] tabular-nums">
                          {t.teacher.annReceiptsProgress
                            .replace("{acked}", String(ann.acknowledgedCount ?? 0))
                            .replace("{total}", String(ann.targetParentCount))}
                        </span>
                        {ann.targetParentCount > 0 && (
                          <div className="h-1.5 w-16 overflow-hidden rounded-full bg-[var(--surface-hover)]">
                            <div
                              className="h-full rounded-full bg-emerald-500 transition-[width]"
                              style={{
                                width: `${Math.min(
                                  100,
                                  Math.round(
                                    ((ann.acknowledgedCount ?? 0) / ann.targetParentCount) * 100,
                                  ),
                                )}%`,
                              }}
                            />
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleOpenReceipts(ann)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] px-2 py-0.5 text-xs font-medium text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]"
                      >
                        <Eye className="h-3 w-3" />
                        <span>{t.teacher.annViewReceiptsBtn}</span>
                      </button>
                    </div>
                  )}
                </div>
              </article>
            ))}
          </ContentFadeIn>
        )}
      </section>

      {/* Announcement Receipts Drawer / Modal */}
      <Dialog
        open={Boolean(receiptModalAnn)}
        onClose={() => setReceiptModalAnn(null)}
        labelledBy={receiptsTitleId}
        maxWidthClassName="max-w-lg"
      >
        {receiptModalAnn && (
          <div className="flex max-h-[82vh] flex-col overflow-hidden">
            <div className="flex items-center justify-between border-b border-[var(--surface-border)] px-5 py-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Users className="h-4 w-4 text-[var(--role-soft-ink)]" />
                  <h3 id={receiptsTitleId} className="text-sm font-semibold text-[var(--ink-primary)]">
                    {t.teacher.annReceiptsModalTitle}
                  </h3>
                </div>
                <p className="mt-0.5 truncate text-xs text-[var(--ink-muted)]">
                  {pick(receiptModalAnn.titleZh, receiptModalAnn.titleEn)}
                </p>
              </div>
              <button
                type="button"
                aria-label={t.common.closeDialog}
                onClick={() => setReceiptModalAnn(null)}
                className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-secondary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {loadingReceipts ? (
              <div className="p-5">
                <CardListSkeleton count={3} />
              </div>
            ) : !receiptsData || (receiptsData.targetParentCount ?? receiptsData.totalParents ?? 0) === 0 ? (
              <p className="py-12 text-center text-sm text-[var(--ink-muted)]">
                {t.teacher.annReceiptsNoTargetParents}
              </p>
            ) : (
              <>
                <div className="flex items-center gap-2 border-b border-[var(--surface-border-subtle)] bg-[var(--surface-muted)]/70 px-5 py-2.5">
                  <button
                    type="button"
                    onClick={() => setReceiptTab("unread")}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                      receiptTab === "unread"
                        ? "bg-amber-600 text-white"
                        : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                    }`}
                  >
                    {t.teacher.annReceiptsUnreadTab} ({receiptsData.unacknowledged.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setReceiptTab("read")}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                      receiptTab === "read"
                        ? "bg-emerald-600 text-white"
                        : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                    }`}
                  >
                    {t.teacher.annReceiptsReadTab} ({receiptsData.acknowledged.length})
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-5">
                  {receiptTab === "unread" ? (
                    receiptsData.unacknowledged.length === 0 ? (
                      <p className="py-8 text-center text-sm font-medium text-emerald-700">
                        {t.teacher.annReceiptsAllRead}
                      </p>
                    ) : (
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <button
                            type="button"
                            disabled={remindingUnread}
                            onClick={() => void handleRemindUnread()}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                          >
                            <BellRing className="h-3.5 w-3.5" />
                            <span>{t.loop7.remindAllUnreadBtn}</span>
                          </button>
                          {remindNotice && (
                            <span className="text-xs font-medium text-emerald-700">
                              {remindNotice}
                            </span>
                          )}
                          {remindError && (
                            <span className="text-xs font-medium text-rose-600">{remindError}</span>
                          )}
                        </div>
                        <ul className="space-y-2">
                          {receiptsData.unacknowledged.map((item) => (
                            <li
                              key={item.parentId}
                              className="flex items-center justify-between gap-2 rounded-xl border border-amber-100 bg-amber-50/40 px-3.5 py-2.5 text-xs"
                            >
                              <div>
                                <p className="font-semibold text-[var(--ink-primary)]">
                                  {pick(item.parentName, item.parentNameEn)}
                                </p>
                                {item.studentNames.length > 0 && (
                                  <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                                    {t.teacher.messagesStudentLabel}: {item.studentNames.join("、")}
                                  </p>
                                )}
                              </div>
                              <button
                                type="button"
                                disabled={remindingUnread}
                                onClick={() => void handleRemindUnread([item.parentId])}
                                className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-[var(--surface-card)] px-2.5 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-50 disabled:opacity-50"
                              >
                                <BellRing className="h-3 w-3" />
                                <span>{t.loop7.remindSingleUnreadBtn}</span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )
                  ) : receiptsData.acknowledged.length === 0 ? (
                    <p className="py-8 text-center text-sm text-[var(--ink-muted)]">{t.common.noData}</p>
                  ) : (
                    <ul className="space-y-2">
                      {receiptsData.acknowledged.map((item) => (
                        <li
                          key={item.parentId}
                          className="flex items-center justify-between rounded-xl border border-emerald-100 bg-emerald-50/40 px-3.5 py-2.5 text-xs"
                        >
                          <div>
                            <p className="font-semibold text-[var(--ink-primary)]">
                              {pick(item.parentName, item.parentNameEn)}
                            </p>
                            {item.studentNames.length > 0 && (
                              <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                                {t.teacher.messagesStudentLabel}: {item.studentNames.join("、")}
                              </p>
                            )}
                          </div>
                          {item.acknowledgedAt && (
                            <span className="text-xs text-emerald-700 tabular-nums">
                              {t.teacher.annReceiptsAcknowledgedAt}{" "}
                              {formatLocalDate(item.acknowledgedAt, locale)}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </Dialog>

      {/* Non-Destructive Edit Announcement Modal */}
      <Dialog
        open={Boolean(editingAnn)}
        onClose={() => void handleRequestCloseEditModal()}
        ariaLabel={t.loop7.editAnnouncementTitle}
        maxWidthClassName="max-w-lg"
        panelClassName="w-full max-w-lg rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-elevated)] p-6 shadow-[var(--shadow-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2"
      >
        {editingAnn && (
          <>
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-base font-bold text-[var(--ink-primary)]">
                {t.loop7.editAnnouncementTitle}
              </h3>
              <button
                type="button"
                onClick={() => void handleRequestCloseEditModal()}
                className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                aria-label={t.common.closeDialog}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {editDraftGuard.pendingDraft && (
              <div className="mt-3">
                <DraftRecoveryBanner
                  savedAt={editDraftGuard.pendingDraft.savedAt}
                  onRestore={editDraftGuard.restorePendingDraft}
                  onDiscard={() => {
                    editDraftGuard.discardPendingDraft();
                    toast.info(t.draftGuard.discardedToast);
                  }}
                  testIdPrefix="announcement-edit-draft"
                />
              </div>
            )}
            <form onSubmit={handleSaveEditAnnouncement} className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                  {t.teacher.announcementTitleLabel}
                </label>
                <input
                  type="text"
                  required
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                  {t.teacher.announcementBodyLabel}
                </label>
                <InlineAIPolishTextarea
                  rows={4}
                  required
                  value={editBody}
                  onValueChange={setEditBody}
                  aiSettings={aiSettings}
                  userId={currentUserId}
                  polishScenario="announcement"
                  contextHint={locale === "en" ? "Edit School/Class Announcement Body" : "编辑家校公告正文"}
                  testId="announcement-edit-body-polish"
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <select
                  value={editAudience}
                  onChange={(e) =>
                    setEditAudience(e.target.value as "all" | "teachers" | "students" | "parents")
                  }
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm"
                >
                  <option value="all">{t.common.audienceAll}</option>
                  <option value="teachers">{t.common.audienceTeachers}</option>
                  <option value="students">{t.common.audienceStudents}</option>
                  <option value="parents">{t.common.audienceParents}</option>
                </select>
                <select
                  value={editPriority}
                  onChange={(e) =>
                    setEditPriority(e.target.value as "normal" | "important" | "urgent")
                  }
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm"
                >
                  <option value="normal">{t.common.priorityNormal}</option>
                  <option value="important">{t.common.priorityImportant}</option>
                  <option value="urgent">{t.common.priorityUrgent}</option>
                </select>
              </div>
              <div className="space-y-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 p-3">
                <span className="block text-xs font-medium text-[var(--ink-secondary)]">
                  {t.loop7.announcementAttachmentLabel}
                </span>
                {editAttach ? (
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--surface-card)] px-2.5 py-1 text-xs">
                    <span className="truncate text-[var(--role-soft-ink)]">{editAttach.name}</span>
                    <button
                      type="button"
                      onClick={() => setEditAttach(null)}
                      className="text-xs text-rose-600 hover:underline"
                    >
                      {t.loop7.announcementRemoveAttachment}
                    </button>
                  </div>
                ) : (
                  <FileUploadDropzone
                    category="announcements"
                    scopeId={editingAnn?.classId || "school"}
                    compact
                    disabled={savingEdit}
                    label={t.loop7.announcementUploadBtn}
                    onError={(msg) => setError(msg)}
                    onUploaded={({ object, file }) => {
                      setEditAttach({
                        key: object.key,
                        name: file.name,
                        mime: object.contentType || file.type || "application/octet-stream",
                      });
                      setError(null);
                    }}
                  />
                )}
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => void handleRequestCloseEditModal()}
                  className="rounded-xl border border-[var(--surface-border)] px-4 py-2 text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                >
                  {t.confirm.cancel}
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="rounded-xl bg-[var(--role-primary)] px-4 py-2 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                >
                  {savingEdit ? t.common.saving : t.loop7.saveAnnouncementBtn}
                </button>
              </div>
            </form>
          </>
        )}
      </Dialog>
    </div>
  );
}
