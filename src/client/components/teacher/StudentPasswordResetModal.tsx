import { AlertTriangle, Check, Copy, KeyRound, Link2, Loader2, ShieldCheck, X } from "lucide-react";
import { useEffect, useId, useState } from "react";
import type { StudentPasswordResetTokenResponse } from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { issueStudentPasswordResetToken } from "../../lib/api";
import { formatLocalDateTime } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { Dialog } from "../ui/Dialog";

export interface StudentPasswordResetTarget {
  studentId: string;
  displayName: string;
  displayNameEn: string;
  email: string;
}

interface StudentPasswordResetModalProps {
  open: boolean;
  student: StudentPasswordResetTarget | null;
  onClose: () => void;
}

export function StudentPasswordResetModal({
  open,
  student,
  onClose,
}: StudentPasswordResetModalProps) {
  const { locale, t, pick } = useI18n();
  const titleId = useId();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<StudentPasswordResetTokenResponse | null>(null);
  const [copiedField, setCopiedField] = useState<"token" | "link" | null>(null);

  // Clear sensitive one-time reset token immediately when modal closes or target changes.
  useEffect(() => {
    if (!open) {
      setIssued(null);
      setError(null);
      setLoading(false);
      setCopiedField(null);
    }
  }, [open, student?.studentId]);

  if (!student) return null;

  const studentName = pick(student.displayName, student.displayNameEn);

  async function handleGenerate() {
    if (!student) return;
    setLoading(true);
    setError(null);
    setCopiedField(null);
    try {
      const res = await issueStudentPasswordResetToken(student.studentId);
      setIssued(res);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setLoading(false);
    }
  }

  function handleCopy(value: string, field: "token" | "link") {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(value);
    }
    setCopiedField(field);
    window.setTimeout(() => {
      setCopiedField((prev) => (prev === field ? null : prev));
    }, 2000);
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      maxWidthClassName="max-w-lg"
    >
      <div className="flex items-start justify-between gap-3 border-b border-[var(--surface-border)] px-5 py-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
            <KeyRound className="h-4.5 w-4.5" />
          </div>
          <div>
            <h2 id={titleId} className="text-base font-bold text-[var(--ink-primary)]">
              {t.teacher.rosterResetModalTitle}
            </h2>
            <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
              {t.teacher.rosterResetModalSubtitle}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t.ai.close}
          className="rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="space-y-4 overflow-y-auto px-5 py-4">
        {/* Target student summary */}
        <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 px-3.5 py-2.5">
          <div className="text-sm font-semibold text-[var(--ink-primary)]">{studentName}</div>
          <div className="text-xs text-[var(--ink-muted)]">{student.email}</div>
        </div>

        {/* One-time security warning */}
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-xs leading-relaxed text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <span>{t.teacher.rosterResetModalWarning}</span>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700"
          >
            {error}
          </div>
        )}

        {issued ? (
          <div className="space-y-3.5">
            <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-800">
              <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
              <span>
                {t.teacher.rosterResetExpiresAtLabel}：
                <strong>{formatLocalDateTime(issued.expiresAt, locale)}</strong>
              </span>
            </div>

            {/* One-time token */}
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-xs font-semibold text-[var(--ink-secondary)]">
                  {t.teacher.rosterResetTokenLabel}
                </span>
                <button
                  type="button"
                  onClick={() => handleCopy(issued.token, "token")}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-1 text-xs font-medium text-[var(--role-soft-ink)] transition hover:bg-[var(--role-soft)]"
                >
                  {copiedField === "token" ? (
                    <Check className="h-3 w-3 text-emerald-600" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  <span>
                    {copiedField === "token" ? t.teacher.copied : t.teacher.rosterResetCopyTokenBtn}
                  </span>
                </button>
              </div>
              <div className="rounded-xl border border-[var(--ll-border)] bg-[var(--ll-paper-pad)] px-3.5 py-2.5 font-mono text-xs break-all font-semibold text-[var(--ink-primary)] select-all">
                {issued.token}
              </div>
            </div>

            {/* Direct reset link */}
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--ink-secondary)]">
                  <Link2 className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                  <span>{t.teacher.rosterResetLinkLabel}</span>
                </span>
                <button
                  type="button"
                  onClick={() => handleCopy(issued.resetUrl, "link")}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)]"
                >
                  {copiedField === "link" ? (
                    <Check className="h-3 w-3 text-emerald-600" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  <span>
                    {copiedField === "link" ? t.teacher.copied : t.teacher.rosterResetCopyLinkBtn}
                  </span>
                </button>
              </div>
              <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3.5 py-2.5 font-mono text-xs break-all text-[var(--ink-secondary)] select-all">
                {issued.resetUrl}
              </div>
            </div>
          </div>
        ) : (
          <div className="pt-1">
            <button
              type="button"
              disabled={loading}
              onClick={() => void handleGenerate()}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-amber-600 px-4 text-sm font-semibold text-white transition hover:bg-amber-700 disabled:opacity-60"
            >
              {loading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <KeyRound className="h-4 w-4" />
              )}
              <span>
                {loading ? t.teacher.rosterResetGenerating : t.teacher.rosterResetGenerateBtn}
              </span>
            </button>
          </div>
        )}
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-[var(--surface-border)] px-5 py-3">
        <button
          type="button"
          onClick={onClose}
          className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-2 text-xs font-semibold text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)]"
        >
          {issued ? t.teacher.rosterResetDoneBtn : t.confirm.cancel}
        </button>
      </div>
    </Dialog>
  );
}
