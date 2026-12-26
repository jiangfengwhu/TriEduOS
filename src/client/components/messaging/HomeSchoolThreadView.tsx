import { Check, CheckCheck, Download, FileText, Languages, Undo2 } from "lucide-react";
import {
  canRecallMessage,
  getDisplayMessageSubject,
  type useHomeSchoolMessaging,
} from "../../hooks/useHomeSchoolMessaging";
import { useI18n } from "../../i18n/context";
import { buildStorageDownloadUrl } from "../../lib/api";
import { formatLocalDateTime } from "../../lib/datetime";
import { ContentFadeIn, TimelineSkeleton } from "../ui/Skeleton";
import { ImageLightbox } from "./ImageLightbox";
import {
  MessageComposer,
  type ComposerQuickTemplatesConfig,
  type MessagingThemeVariant,
} from "./MessageComposer";

interface ThreadThemeStyles {
  messagesArea: string;
  emptyText: string;
  recalledBubble: string;
  mineBubble: string;
  otherBubble: string;
  mineSubject: string;
  otherSubject: string;
  otherAttachmentLink: string;
  mineTranslationCard: string;
  otherTranslationCard: string;
  metaRow: string;
  readCheckIcon: string;
  translateBtn: string;
}

const THREAD_THEME_STYLES: Record<MessagingThemeVariant, ThreadThemeStyles> = {
  parent: {
    messagesArea: "flex-1 space-y-3 overflow-y-auto bg-[var(--parent-card-sub)] p-4 sm:p-5",
    emptyText: "py-12 text-center text-xs text-[var(--ink-secondary)]",
    recalledBubble:
      "max-w-[85%] rounded-2xl border border-dashed border-[var(--surface-border)] bg-[var(--surface-muted)] px-4 py-2 text-xs italic text-[var(--ink-muted)]",
    mineBubble: "bg-[var(--role-primary)] text-white",
    otherBubble: "border border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-primary)]",
    mineSubject: "text-amber-100",
    otherSubject: "text-[var(--ink-primary)]",
    otherAttachmentLink:
      "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]",
    mineTranslationCard: "border-white/25 bg-black/15 text-amber-50",
    otherTranslationCard: "border-amber-200 bg-amber-50/70 text-[var(--ink-secondary)]",
    metaRow:
      "mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--ink-muted)] tabular-nums",
    readCheckIcon: "h-3 w-3 text-emerald-600",
    translateBtn:
      "inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50",
  },
  teacher: {
    messagesArea: "flex-1 space-y-3 overflow-y-auto bg-[var(--surface-muted)]/40 p-5",
    emptyText: "py-12 text-center text-xs text-[var(--ink-muted)]",
    recalledBubble:
      "max-w-[85%] rounded-2xl border border-dashed border-[var(--surface-border)] bg-[var(--surface-muted)] px-4 py-2 text-xs italic text-[var(--ink-muted)]",
    mineBubble: "bg-[var(--role-primary)] text-white",
    otherBubble: "border border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-primary)]",
    mineSubject: "text-white/95",
    otherSubject: "text-[var(--ink-primary)]",
    otherAttachmentLink: "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]",
    mineTranslationCard: "border-white/25 bg-black/15 text-white/95",
    otherTranslationCard: "border-[var(--role-border)] bg-[var(--role-soft)]/80 text-[var(--ink-secondary)]",
    metaRow: "mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--ink-muted)]",
    readCheckIcon: "h-3 w-3 text-emerald-500",
    translateBtn:
      "inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-medium text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50",
  },
};

export type HomeSchoolMessagingController = ReturnType<typeof useHomeSchoolMessaging>;

export interface HomeSchoolThreadViewProps {
  variant: MessagingThemeVariant;
  currentUserId: string;
  messaging: HomeSchoolMessagingController;
  emptyThreadText: string;
  subjectPlaceholder: string;
  bodyPlaceholder: string;
  sendLabel: string;
  sendingLabel: string;
  quickTemplates?: ComposerQuickTemplatesConfig;
}

export function HomeSchoolThreadView({
  variant,
  currentUserId,
  messaging,
  emptyThreadText,
  subjectPlaceholder,
  bodyPlaceholder,
  sendLabel,
  sendingLabel,
  quickTemplates,
}: HomeSchoolThreadViewProps) {
  const { locale, t, pick } = useI18n();
  const l9 = t.loop9;
  const styles = THREAD_THEME_STYLES[variant];

  return (
    <>
      <div ref={messaging.messagesContainerRef} className={styles.messagesArea}>
        {messaging.loadingMessages ? (
          <TimelineSkeleton count={4} />
        ) : messaging.messages.length === 0 ? (
          <p className={styles.emptyText}>{emptyThreadText}</p>
        ) : (
          <ContentFadeIn className="space-y-3">
            {messaging.messages.map((msg) => {
            const isMine = msg.senderId === currentUserId;
            const cleanSubject = getDisplayMessageSubject(msg.subject);
            const withinRecallWindow = canRecallMessage(msg, currentUserId);
            const shownTranslation = messaging.visibleTranslations[msg.id];
            const isImageAttachment = Boolean(
              msg.attachmentKey && msg.attachmentMime?.startsWith("image/"),
            );
            return (
              <div
                key={msg.id}
                className={`flex flex-col ${isMine ? "items-end" : "items-start"}`}
              >
                {msg.isRecalled ? (
                  <div className={styles.recalledBubble}>
                    {isMine ? l9.msgRecalledMine : l9.msgRecalledOther}
                  </div>
                ) : (
                  <div
                    className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm shadow-2xs ${
                      isMine ? styles.mineBubble : styles.otherBubble
                    }`}
                  >
                    {cleanSubject && (
                      <p
                        className={`mb-1 text-xs font-semibold ${
                          isMine ? styles.mineSubject : styles.otherSubject
                        }`}
                      >
                        {cleanSubject}
                      </p>
                    )}
                    {msg.body && (
                      <p className="whitespace-pre-wrap text-xs leading-relaxed">{msg.body}</p>
                    )}
                    {msg.attachmentKey && (
                      <div className="mt-2">
                        {isImageAttachment ? (
                          <button
                            type="button"
                            onClick={() =>
                              messaging.setLightboxUrl(
                                buildStorageDownloadUrl(msg.attachmentKey!, "inline"),
                              )
                            }
                            className="block overflow-hidden rounded-xl border border-black/10"
                          >
                            <img
                              src={buildStorageDownloadUrl(msg.attachmentKey, "inline")}
                              alt={msg.attachmentName || t.common.imagePreviewAlt}
                              className="max-h-48 max-w-full object-cover"
                            />
                          </button>
                        ) : (
                          <a
                            href={buildStorageDownloadUrl(msg.attachmentKey, "inline")}
                            target="_blank"
                            rel="noreferrer"
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                              isMine
                                ? "border-white/25 bg-black/20 text-white hover:bg-black/30"
                                : styles.otherAttachmentLink
                            }`}
                          >
                            <FileText className="h-3.5 w-3.5 shrink-0" />
                            <span className="max-w-[180px] truncate">
                              {msg.attachmentName || l9.msgDownloadAttachment}
                            </span>
                            <Download className="h-3 w-3 shrink-0" />
                          </a>
                        )}
                      </div>
                    )}
                    {shownTranslation && (
                      <div
                        className={`mt-2 rounded-xl border px-3 py-2 text-xs ${
                          isMine ? styles.mineTranslationCard : styles.otherTranslationCard
                        }`}
                      >
                        <div className="mb-0.5 flex items-center justify-between gap-2">
                          <p className="text-[10px] font-semibold opacity-80">
                            {l9.msgTranslationLabel}
                          </p>
                          <button
                            type="button"
                            disabled={messaging.translatingId === msg.id}
                            onClick={() =>
                              void messaging.handleTranslate(
                                msg,
                                shownTranslation.locale === "zh-CN" ? "en" : "zh-CN",
                              )
                            }
                            className="text-[10px] font-semibold underline opacity-85 hover:opacity-100 disabled:opacity-50"
                          >
                            {shownTranslation.locale === "zh-CN"
                              ? l9.msgTranslateSwitchToEn
                              : l9.msgTranslateSwitchToZh}
                          </button>
                        </div>
                        <p className="whitespace-pre-wrap leading-relaxed">
                          {shownTranslation.text}
                        </p>
                      </div>
                    )}
                  </div>
                )}
                <div className={styles.metaRow}>
                  <span>{pick(msg.senderName, msg.senderNameEn)}</span>
                  <span>·</span>
                  <span>{formatLocalDateTime(msg.createdAt, locale)}</span>
                  {isMine && !msg.isRecalled && (
                    <span className="inline-flex items-center gap-0.5">
                      {msg.readAt ? (
                        <>
                          <CheckCheck className={styles.readCheckIcon} />
                          <span>{t.parent.chatReadStatus}</span>
                        </>
                      ) : (
                        <>
                          <Check className="h-3 w-3" />
                          <span>{t.parent.chatUnreadStatus}</span>
                        </>
                      )}
                    </span>
                  )}
                  {!msg.isRecalled && msg.body.trim() && (
                    <button
                      type="button"
                      disabled={messaging.translatingId === msg.id}
                      onClick={() => void messaging.handleTranslate(msg)}
                      className={styles.translateBtn}
                    >
                      <Languages className="h-3 w-3" />
                      <span>
                        {messaging.translatingId === msg.id
                          ? l9.msgTranslating
                          : shownTranslation
                            ? l9.msgHideTranslationBtn
                            : l9.msgTranslateBtn}
                      </span>
                    </button>
                  )}
                  {withinRecallWindow && (
                    <button
                      type="button"
                      disabled={messaging.recallingId === msg.id}
                      onClick={() => void messaging.handleRecall(msg)}
                      className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                    >
                      <Undo2 className="h-3 w-3" />
                      <span>{l9.msgRecallBtn}</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          </ContentFadeIn>
        )}
      </div>

      <MessageComposer
        variant={variant}
        scopeId={currentUserId}
        error={messaging.error}
        subject={messaging.subject}
        onSubjectChange={messaging.setSubject}
        body={messaging.body}
        onBodyChange={messaging.setBody}
        pendingAttachment={messaging.pendingAttachment}
        onRemoveAttachment={() => messaging.setPendingAttachment(null)}
        onAttachFile={messaging.handleAttachFile}
        onAttachmentUploaded={(attachment) => {
          messaging.setError(null);
          messaging.setPendingAttachment(attachment);
        }}
        uploadingFile={messaging.uploadingFile}
        sending={messaging.sending}
        onSubmit={messaging.handleSend}
        subjectPlaceholder={subjectPlaceholder}
        bodyPlaceholder={bodyPlaceholder}
        sendLabel={sendLabel}
        sendingLabel={sendingLabel}
        quickTemplates={quickTemplates}
      />

      <ImageLightbox
        imageUrl={messaging.lightboxUrl}
        alt={t.common.imagePreviewAlt}
        onClose={() => messaging.setLightboxUrl(null)}
      />
    </>
  );
}
