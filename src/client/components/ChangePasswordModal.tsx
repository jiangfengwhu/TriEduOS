import { CheckCircle2, Eye, EyeOff, KeyRound, X } from "lucide-react";
import { useEffect, useId, useState, type FormEvent } from "react";
import { useI18n } from "../i18n/context";
import { changePasswordApi } from "../lib/api";
import { getLocalizedErrorMessage } from "../lib/errors";
import { Dialog } from "./ui/Dialog";

interface ChangePasswordModalProps {
  open: boolean;
  onClose: () => void;
}

export function ChangePasswordModal({ open, onClose }: ChangePasswordModalProps) {
  const { t } = useI18n();
  const titleId = useId();
  const currentId = useId();
  const nextId = useId();
  const confirmId = useId();

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    if (open) {
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setShowCurrent(false);
      setShowNew(false);
      setError(null);
      setSuccess(false);
    }
  }, [open]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(false);

    if (newPassword.length < 8) {
      setError(t.errors.WEAK_PASSWORD);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t.auth.passwordMismatch);
      return;
    }

    setSubmitting(true);
    try {
      await changePasswordApi({ currentPassword, newPassword });
      setSuccess(true);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} labelledBy={titleId} maxWidthClassName="max-w-md">
      <div className="flex items-start justify-between border-b border-slate-100 px-6 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
            <KeyRound className="h-4.5 w-4.5" />
          </div>
          <div>
            <h2 id={titleId} className="text-base font-semibold text-slate-900">
              {t.auth.changePasswordTitle}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">{t.auth.changePasswordSubtitle}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
          aria-label={t.ai.close}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4 px-6 py-5">
        <div>
          <label htmlFor={currentId} className="mb-1.5 block text-xs font-semibold text-slate-700">
            {t.auth.currentPasswordLabel}
          </label>
          <div className="relative">
            <input
              id={currentId}
              type={showCurrent ? "text" : "password"}
              required
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder={t.auth.currentPasswordPlaceholder}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2.5 pr-10 pl-3.5 text-sm text-slate-900 focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
            />
            <button
              type="button"
              onClick={() => setShowCurrent((v) => !v)}
              aria-label={showCurrent ? t.auth.hidePassword : t.auth.showPassword}
              className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-600"
            >
              {showCurrent ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <div>
          <label htmlFor={nextId} className="mb-1.5 block text-xs font-semibold text-slate-700">
            {t.auth.newPasswordLabel}
          </label>
          <div className="relative">
            <input
              id={nextId}
              type={showNew ? "text" : "password"}
              required
              minLength={8}
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={t.auth.newPasswordPlaceholder}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2.5 pr-10 pl-3.5 text-sm text-slate-900 focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
            />
            <button
              type="button"
              onClick={() => setShowNew((v) => !v)}
              aria-label={showNew ? t.auth.hidePassword : t.auth.showPassword}
              className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-600"
            >
              {showNew ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <div>
          <label htmlFor={confirmId} className="mb-1.5 block text-xs font-semibold text-slate-700">
            {t.auth.confirmPasswordLabel}
          </label>
          <input
            id={confirmId}
            type={showNew ? "text" : "password"}
            required
            minLength={8}
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder={t.auth.confirmPasswordPlaceholder}
            className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
          />
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700"
          >
            {error}
          </div>
        )}

        {success && (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>{t.auth.changePasswordSuccess}</span>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
          >
            {t.ai.close}
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="k12-btn-primary rounded-xl px-4 py-2 text-sm font-semibold text-white transition disabled:opacity-60"
          >
            {submitting ? t.auth.changePasswordSubmitting : t.auth.changePasswordSubmit}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
