import { Paperclip, Send, Sparkles, X } from "lucide-react";
import { useState, type SubmitEvent } from "react";
import type { PendingMessageAttachment } from "../../hooks/useHomeSchoolMessaging";
import { useI18n } from "../../i18n/context";
import { InlineAIPolishTextarea } from "../common/InlineAIPolishTextarea";
import { FileUploadDropzone } from "../ui/FileUploadDropzone";

export type MessagingThemeVariant = "parent" | "teacher";

export interface ComposerQuickTemplateItem {
  id: string;
  testId: string;
  label: string;
  onSelect: () => void;
}

export interface ComposerQuickTemplatesConfig {
  label: string;
  items: ComposerQuickTemplateItem[];
}

interface ComposerThemeStyles {
  form: string;
  pendingBox: string;
  pendingText: string;
  subjectInput: string;
  attachBtn: string;
  bodyTextarea: string;
  sendBtn: string;
}

const COMPOSER_THEME_STYLES: Record<MessagingThemeVariant, ComposerThemeStyles> = {
  parent: {
    form: "space-y-2.5 border-t border-[var(--surface-border)] p-4",
    pendingBox:
      "flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-1.5 text-xs",
    pendingText: "inline-flex min-w-0 items-center gap-1.5 font-medium text-amber-900",
    subjectInput:
      "w-full rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-3 py-1.5 text-xs focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1",
    attachBtn:
      "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] disabled:opacity-50",
    bodyTextarea:
      "flex-1 resize-none rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-3 py-2 text-xs focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1",
    sendBtn:
      "inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-[var(--role-primary-hover)] disabled:opacity-50",
  },
  teacher: {
    form: "space-y-2.5 border-t border-[var(--surface-border-subtle)] p-4",
    pendingBox:
      "flex items-center justify-between gap-2 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/80 px-3 py-1.5 text-xs",
    pendingText: "inline-flex min-w-0 items-center gap-1.5 font-medium text-[var(--role-soft-ink)]",
    subjectInput:
      "w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1",
    attachBtn:
      "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] disabled:opacity-50",
    bodyTextarea:
      "flex-1 resize-none rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-xs focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1",
    sendBtn:
      "inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-[var(--role-primary-hover)] disabled:opacity-50",
  },
};

export interface MessageComposerProps {
  variant: MessagingThemeVariant;
  scopeId?: string;
  error: string | null;
  subject: string;
  onSubjectChange: (value: string) => void;
  body: string;
  onBodyChange: (value: string) => void;
  pendingAttachment: PendingMessageAttachment | null;
  onRemoveAttachment: () => void;
  onAttachFile?: (file: File) => void | Promise<void>;
  onAttachmentUploaded?: (attachment: PendingMessageAttachment) => void;
  uploadingFile: boolean;
  sending: boolean;
  onSubmit: (e: SubmitEvent<HTMLFormElement>) => void | Promise<void>;
  subjectPlaceholder: string;
  bodyPlaceholder: string;
  sendLabel: string;
  sendingLabel: string;
  quickTemplates?: ComposerQuickTemplatesConfig;
}

export function MessageComposer({
  variant,
  scopeId = "messages",
  error,
  subject,
  onSubjectChange,
  body,
  onBodyChange,
  pendingAttachment,
  onRemoveAttachment,
  onAttachmentUploaded,
  uploadingFile,
  sending,
  onSubmit,
  subjectPlaceholder,
  bodyPlaceholder,
  sendLabel,
  sendingLabel,
  quickTemplates,
}: MessageComposerProps) {
  const { locale, t } = useI18n();
  const l9 = t.loop9;
  const [dropzoneUploading, setDropzoneUploading] = useState(false);
  const styles = COMPOSER_THEME_STYLES[variant];
  const isUploading = uploadingFile || dropzoneUploading;

  return (
    <form onSubmit={onSubmit} className={styles.form}>
      {error && <p className="text-xs font-medium text-rose-600">{error}</p>}
      {quickTemplates && quickTemplates.items.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--ink-muted)]">
            <Sparkles className="h-3 w-3 text-[var(--role-primary)]" />
            <span>{quickTemplates.label}</span>
          </span>
          {quickTemplates.items.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              data-testid={tpl.testId}
              onClick={tpl.onSelect}
              className="rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--role-soft-ink)] transition hover:opacity-85"
            >
              {tpl.label}
            </button>
          ))}
        </div>
      )}
      {pendingAttachment ? (
        <div className={styles.pendingBox}>
          <span className={styles.pendingText}>
            <Paperclip className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{pendingAttachment.name}</span>
          </span>
          <button
            type="button"
            onClick={onRemoveAttachment}
            aria-label={l9.msgRemoveAttachment}
            className="text-rose-600 hover:text-rose-800"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : (
        <FileUploadDropzone
          category="messages"
          scopeId={scopeId}
          compact
          disabled={sending}
          label={l9.msgAttachBtn}
          onUploadingChange={setDropzoneUploading}
          onUploaded={({ object, file }) => {
            onAttachmentUploaded?.({
              key: object.key,
              name: file.name,
              mime: object.contentType || file.type || "application/octet-stream",
              size: object.size ?? file.size,
            });
          }}
        />
      )}
      <input
        type="text"
        value={subject}
        onChange={(e) => onSubjectChange(e.target.value)}
        placeholder={subjectPlaceholder}
        className={styles.subjectInput}
      />
      <div className="flex items-end gap-2">
        {variant === "teacher" ? (
          <div className="min-w-0 flex-1">
            <InlineAIPolishTextarea
              rows={2}
              value={body}
              onValueChange={onBodyChange}
              disabled={sending}
              role="teacher"
              polishScenario="direct_message"
              contextHint={locale === "en" ? "1:1 Teacher Message" : "教师一对一私信"}
              testId="teacher-direct-message-polish"
              placeholder={bodyPlaceholder}
              className={styles.bodyTextarea.replace(/\bflex-1\b/, "w-full")}
            />
          </div>
        ) : (
          <textarea
            rows={2}
            value={body}
            onChange={(e) => onBodyChange(e.target.value)}
            placeholder={bodyPlaceholder}
            className={styles.bodyTextarea}
          />
        )}
        <button
          type="submit"
          disabled={sending || isUploading || (!body.trim() && !pendingAttachment)}
          className={styles.sendBtn}
        >
          <Send className="h-3.5 w-3.5" />
          <span>{sending ? sendingLabel : sendLabel}</span>
        </button>
      </div>
    </form>
  );
}
