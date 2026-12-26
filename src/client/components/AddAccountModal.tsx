import {
  AlertTriangle,
  Eye,
  EyeOff,
  GraduationCap,
  HeartHandshake,
  KeyRound,
  Mail,
  School,
  Sparkles,
  UserPlus,
  X,
} from "lucide-react";
import { useEffect, useId, useState, type SubmitEvent } from "react";
import type { AuthUser, SavedAccountItem, WorkspaceRole } from "../../shared/types";
import { useI18n } from "../i18n/context";
import { getAuthRecoveryStatus, loginAccount, loginDemoAccount } from "../lib/api";
import { getLocalizedErrorMessage } from "../lib/errors";
import { Dialog } from "./ui/Dialog";

export interface AddAccountModalProps {
  open: boolean;
  onClose: () => void;
  onAccountAdded: (user: AuthUser) => void;
  /** When set, opens in expired-account re-verification mode with email prefilled. */
  reauthTarget?: Pick<
    SavedAccountItem,
    "userId" | "email" | "displayName" | "displayNameEn" | "role" | "isDemo"
  > | null;
}

export function AddAccountModal({
  open,
  onClose,
  onAccountAdded,
  reauthTarget = null,
}: AddAccountModalProps) {
  const { t, pick } = useI18n();
  const titleId = useId();
  const emailId = useId();
  const passwordId = useId();

  const isReauthMode = Boolean(reauthTarget);
  const [email, setEmail] = useState(reauthTarget?.email ?? "");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [demoLoading, setDemoLoading] = useState<WorkspaceRole | null>(null);
  const [demoLoginEnabled, setDemoLoginEnabled] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setEmail(reauthTarget?.email ?? "");
    setPassword("");
    setShowPassword(false);
    setError(null);
  }, [open, reauthTarget]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void getAuthRecoveryStatus()
      .then((res) => {
        if (!cancelled && typeof res.demoLoginEnabled === "boolean") {
          setDemoLoginEnabled(res.demoLoginEnabled);
        }
      })
      .catch(() => {
        // Keep demoLoginEnabled false on network failure
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  async function handleSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await loginAccount({
        email: email.trim(),
        password,
      });
      setPassword("");
      onAccountAdded(res.user);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t, t.auth.authErrorDefault));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDemoAdd(targetRole: WorkspaceRole) {
    setError(null);
    setDemoLoading(targetRole);
    try {
      const res = await loginDemoAccount(targetRole);
      onAccountAdded(res.user);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t, t.auth.authErrorDefault));
    } finally {
      setDemoLoading(null);
    }
  }

  const reauthDisplayName = reauthTarget
    ? pick(reauthTarget.displayName, reauthTarget.displayNameEn)
    : "";

  const reauthDemoRole: WorkspaceRole | null =
    reauthTarget?.isDemo &&
    (reauthTarget.role === "teacher" ||
      reauthTarget.role === "student" ||
      reauthTarget.role === "parent")
      ? reauthTarget.role
      : null;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      zIndexClassName="z-[60]"
      maxWidthClassName="max-w-md"
    >
      <div
        data-testid="add-account-modal"
        className="overflow-hidden rounded-2xl bg-[var(--surface-elevated)] text-[var(--ink-primary)]"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--surface-border)] px-6 py-4">
          <div className="flex items-start gap-3 min-w-0">
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${
                isReauthMode
                  ? "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                  : "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
              }`}
            >
              {isReauthMode ? (
                <AlertTriangle className="h-5 w-5" />
              ) : (
                <UserPlus className="h-5 w-5" />
              )}
            </div>
            <div className="min-w-0">
              <h2 id={titleId} className="text-base font-bold text-[var(--ink-primary)]">
                {isReauthMode ? t.auth.reauthExpiredAccountTitle : t.auth.addAccountTitle}
              </h2>
              <p className="mt-0.5 text-xs leading-relaxed text-[var(--ink-secondary)]">
                {isReauthMode ? t.auth.reauthExpiredAccountSubtitle : t.auth.addAccountSubtitle}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.common.closeDialog}
            className="rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="space-y-4 px-6 py-5">
          {isReauthMode && reauthTarget && (
            <div
              role="status"
              data-testid="expired-account-reauth-banner"
              className="flex items-start gap-2.5 rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3.5 py-2.5 text-xs text-[var(--tone-warning-ink)]"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0">
                <p className="font-semibold truncate">{reauthDisplayName}</p>
                <p className="mt-0.5 opacity-90">{t.auth.reauthExpiredAccountBanner}</p>
              </div>
            </div>
          )}

          {reauthDemoRole ? (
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
                disabled={demoLoading !== null}
                onClick={() => void handleDemoAdd(reauthDemoRole)}
                className="k12-btn-primary inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl text-sm font-semibold text-white transition disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2"
              >
                <Sparkles className="h-4 w-4" />
                <span>
                  {demoLoading !== null ? t.auth.addAccountSubmitting : t.auth.reauthDemoBtn}
                </span>
              </button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor={emailId}
                  className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]"
                >
                  {t.auth.emailLabel}
                </label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]" />
                  <input
                    id={emailId}
                    type="email"
                    required
                    readOnly={isReauthMode}
                    autoComplete="username"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder={t.auth.emailPlaceholder}
                    className={`h-11 w-full rounded-xl border border-[var(--surface-border)] pr-3.5 pl-10 text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] transition focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1 ${
                      isReauthMode ? "bg-[var(--surface-muted)]" : "bg-[var(--surface-input)]"
                    }`}
                  />
                </div>
              </div>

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
                    className="absolute inset-y-0 right-0 flex items-center px-3.5 text-[var(--ink-muted)] transition hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--role-primary)]"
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

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="inline-flex h-10 items-center justify-center rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  {t.auth.addAccountCancel}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  data-testid="add-account-submit-btn"
                  className="k12-btn-primary inline-flex h-10 items-center justify-center gap-1.5 rounded-xl px-4 text-xs font-semibold text-white transition disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>
                    {submitting
                      ? t.auth.addAccountSubmitting
                      : isReauthMode
                        ? t.auth.reauthSubmit
                        : t.auth.addAccountSubmit}
                  </span>
                </button>
              </div>
            </form>
          )}

          {!isReauthMode && demoLoginEnabled && (
            <div className="border-t border-[var(--surface-border)] pt-4">
              <p className="mb-2 text-[11px] font-medium text-[var(--ink-muted)]">
                {t.auth.addAccountDemoHint}
              </p>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { role: "teacher" as const, icon: School, label: t.roles.teacher },
                    { role: "student" as const, icon: GraduationCap, label: t.roles.student },
                    { role: "parent" as const, icon: HeartHandshake, label: t.roles.parent },
                  ] as const
                ).map(({ role: demoRole, icon: Icon, label }) => (
                  <button
                    key={demoRole}
                    type="button"
                    disabled={demoLoading !== null}
                    data-testid={`add-demo-account-${demoRole}`}
                    onClick={() => void handleDemoAdd(demoRole)}
                    className="flex items-center justify-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-2 text-xs font-medium text-[var(--ink-secondary)] transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
