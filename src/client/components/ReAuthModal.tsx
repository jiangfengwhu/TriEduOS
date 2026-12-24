import { Eye, EyeOff, KeyRound, LogOut, ShieldAlert, Sparkles } from "lucide-react";
import { useId, useState, type SubmitEvent } from "react";
import type { AuthUser, WorkspaceRole } from "../../shared/types";
import { useI18n } from "../i18n/context";
import { loginAccount, loginDemoAccount } from "../lib/api";
import { getLocalizedErrorMessage } from "../lib/errors";
import { Dialog } from "./ui/Dialog";

interface ReAuthModalProps {
  open: boolean;
  authUser: AuthUser;
  role: WorkspaceRole;
  onReauthenticated: (user: AuthUser) => void;
  onSwitchAccount: () => void;
}

export function ReAuthModal({
  open,
  authUser,
  role,
  onReauthenticated,
  onSwitchAccount,
}: ReAuthModalProps) {
  const { t } = useI18n();
  const titleId = useId();
  const passwordId = useId();

  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await loginAccount({
        email: authUser.email,
        password,
      });
      setPassword("");
      onReauthenticated(res.user);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t, t.auth.authErrorDefault));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDemoReauth() {
    setError(null);
    setDemoLoading(true);
    try {
      const res = await loginDemoAccount(role);
      setPassword("");
      onReauthenticated(res.user);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t, t.auth.authErrorDefault));
    } finally {
      setDemoLoading(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={() => {}}
      labelledBy={titleId}
      role="alertdialog"
      zIndexClassName="z-[60]"
      maxWidthClassName="max-w-md"
      closeOnBackdropClick={false}
      closeOnEscape={false}
    >
      <div className="flex items-start gap-3 border-b border-[var(--surface-border)] px-6 py-4">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]">
          <ShieldAlert className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <h2 id={titleId} className="text-base font-bold text-[var(--ink-primary)]">
            {t.auth.reauthTitle}
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-[var(--ink-secondary)]">
            {t.auth.reauthSubtitle}
          </p>
        </div>
      </div>

      <div className="space-y-4 px-6 py-5">
        <div>
          <span className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]">
            {t.auth.reauthEmailLabel}
          </span>
          <div className="flex h-11 items-center rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3.5 text-sm font-medium text-[var(--ink-primary)]">
            {authUser.email}
          </div>
        </div>

        {authUser.isDemo ? (
          <div className="space-y-3">
            {error && (
              <div
                role="alert"
                className="rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3.5 py-2.5 text-xs text-[var(--tone-danger-ink)]"
              >
                {error}
              </div>
            )}
            <button
              type="button"
              disabled={demoLoading}
              onClick={() => void handleDemoReauth()}
              className="k12-btn-primary inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl text-sm font-semibold text-white transition disabled:opacity-60"
            >
              <Sparkles className="h-4 w-4" />
              <span>{demoLoading ? t.auth.reauthSubmitting : t.auth.reauthDemoBtn}</span>
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor={passwordId}
                className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]"
              >
                {t.auth.passwordLabel}
              </label>
              <div className="relative">
                <input
                  id={passwordId}
                  type={showPassword ? "text" : "password"}
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t.auth.passwordPlaceholder}
                  className="h-11 w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] pr-11 pl-3.5 text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] transition focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? t.auth.hidePassword : t.auth.showPassword}
                  className="absolute inset-y-0 right-0 flex items-center px-3.5 text-[var(--ink-muted)] transition hover:text-[var(--ink-primary)]"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3.5 py-2.5 text-xs text-[var(--tone-danger-ink)]"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="k12-btn-primary inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl text-sm font-semibold text-white transition disabled:opacity-60"
            >
              <KeyRound className="h-4 w-4" />
              <span>{submitting ? t.auth.reauthSubmitting : t.auth.reauthSubmit}</span>
            </button>
          </form>
        )}

        <div className="border-t border-[var(--surface-border)] pt-3">
          <button
            type="button"
            onClick={onSwitchAccount}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3.5 py-2 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>{t.auth.reauthSwitchAccount}</span>
          </button>
          <p className="mt-1.5 text-center text-[11px] text-[var(--ink-muted)]">
            {t.auth.reauthSwitchHint}
          </p>
        </div>
      </div>
    </Dialog>
  );
}
