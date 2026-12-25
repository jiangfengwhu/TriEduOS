import {
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  LogOut,
  MonitorSmartphone,
  ShieldAlert,
  User,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useState, type SubmitEvent } from "react";
import type { AuthUser, UserSessionSummary } from "../../shared/types";
import { useI18n } from "../i18n/context";
import {
  changePasswordApi,
  fetchActiveSessionsApi,
  revokeAllSessionsApi,
  updateUserProfileApi,
} from "../lib/api";
import { getLocalizedErrorMessage } from "../lib/errors";
import { useConfirm } from "./ui/ConfirmDialog";
import { Dialog } from "./ui/Dialog";

interface ChangePasswordModalProps {
  open: boolean;
  onClose: () => void;
  authUser: AuthUser;
  onUserUpdated?: (user: AuthUser) => void;
  onSignOut?: () => void;
}

type AccountTab = "profile" | "sessions" | "password";

export function ChangePasswordModal({
  open,
  onClose,
  authUser,
  onUserUpdated,
  onSignOut,
}: ChangePasswordModalProps) {
  const { locale, t } = useI18n();
  const confirm = useConfirm();
  const l9 = t.loop9;
  const titleId = useId();
  const displayNameId = useId();
  const displayNameEnId = useId();
  const phoneId = useId();
  const currentId = useId();
  const nextId = useId();
  const confirmId = useId();

  const [activeTab, setActiveTab] = useState<AccountTab>("profile");

  // Profile state
  const [displayName, setDisplayName] = useState(authUser.displayName);
  const [displayNameEn, setDisplayNameEn] = useState(authUser.displayNameEn);
  const [phone, setPhone] = useState(authUser.phone ?? "");
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileSuccess, setProfileSuccess] = useState(false);

  // Sessions state
  const [sessions, setSessions] = useState<UserSessionSummary[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [sessionsMessage, setSessionsMessage] = useState<string | null>(null);
  const [revoking, setRevoking] = useState(false);

  // Password state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    setSessionsError(null);
    try {
      const res = await fetchActiveSessionsApi();
      setSessions(res.sessions);
    } catch (err) {
      setSessionsError(getLocalizedErrorMessage(err, t, t.common.loadFailed));
    } finally {
      setSessionsLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (open) {
      setDisplayName(authUser.displayName);
      setDisplayNameEn(authUser.displayNameEn);
      setPhone(authUser.phone ?? "");
      setProfileError(null);
      setProfileSuccess(false);
      setSessionsMessage(null);
      setSessionsError(null);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setShowCurrent(false);
      setShowNew(false);
      setError(null);
      setSuccess(false);
    }
  }, [open, authUser]);

  useEffect(() => {
    if (open && activeTab === "sessions") {
      void loadSessions();
    }
  }, [open, activeTab, loadSessions]);

  async function handleProfileSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (authUser.isDemo) return;
    setProfileError(null);
    setProfileSuccess(false);
    setProfileSaving(true);
    try {
      const res = await updateUserProfileApi({
        displayName: displayName.trim(),
        displayNameEn: displayNameEn.trim(),
        phone: phone.trim() || null,
      });
      onUserUpdated?.(res.user);
      setProfileSuccess(true);
    } catch (err) {
      setProfileError(getLocalizedErrorMessage(err, t));
    } finally {
      setProfileSaving(false);
    }
  }

  async function handleRevokeSessions(keepCurrent: boolean) {
    if (authUser.isDemo) return;
    const ok = await confirm({
      title: keepCurrent ? l9.revokeOtherSessionsBtn : l9.revokeAllSessionsBtn,
      description: l9.sessionsSubtitle,
      confirmLabel: keepCurrent ? l9.revokeOtherSessionsBtn : l9.revokeAllSessionsBtn,
      variant: "danger",
    });
    if (!ok) return;

    setRevoking(true);
    setSessionsError(null);
    setSessionsMessage(null);
    try {
      await revokeAllSessionsApi(keepCurrent);
      if (!keepCurrent) {
        onClose();
        onSignOut?.();
        return;
      }
      setSessionsMessage(l9.revokeOthersSuccess);
      await loadSessions();
    } catch (err) {
      setSessionsError(getLocalizedErrorMessage(err, t));
    } finally {
      setRevoking(false);
    }
  }

  async function handlePasswordSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (authUser.isDemo) return;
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

  function formatDateTime(iso: string): string {
    try {
      return new Date(iso).toLocaleString(locale === "zh-CN" ? "zh-CN" : "en-US", {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return iso;
    }
  }

  return (
    <Dialog open={open} onClose={onClose} labelledBy={titleId} maxWidthClassName="max-w-lg">
      <div className="flex items-start justify-between border-b border-[var(--surface-border)] px-6 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--role-soft)] text-[var(--role-primary)]">
            <KeyRound className="h-4.5 w-4.5" />
          </div>
          <div>
            <h2 id={titleId} className="text-base font-semibold text-[var(--ink-primary)]">
              {l9.accountSettingsTitle}
            </h2>
            <p className="mt-0.5 text-xs text-[var(--ink-muted)]">{authUser.email}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
          aria-label={t.ai.close}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Tabs */}
      <div
        role="tablist"
        aria-label={l9.accountSettingsTitle}
        className="flex border-b border-[var(--surface-border)] bg-[var(--surface-muted)]/50 px-6 pt-2"
      >
        {(
          [
            { id: "profile", label: l9.accountTabProfile, icon: User },
            { id: "sessions", label: l9.accountTabSessions, icon: MonitorSmartphone },
            { id: "password", label: l9.accountTabPassword, icon: KeyRound },
          ] as const
        ).map(({ id, label, icon: Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`account-tab-${id}`}
              onClick={() => setActiveTab(id)}
              className={`-mb-px inline-flex items-center gap-1.5 border-b-2 px-3.5 py-2.5 text-xs font-semibold transition ${
                active
                  ? "border-[var(--role-primary)] text-[var(--role-primary)]"
                  : "border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{label}</span>
            </button>
          );
        })}
      </div>

      <div className="px-6 py-5">
        {authUser.isDemo && (
          <div className="mb-4 flex items-start gap-2 rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3.5 py-2.5 text-xs text-[var(--tone-warning-ink)]">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{l9.demoReadonlyNotice}</span>
          </div>
        )}

        {activeTab === "profile" && (
          <form onSubmit={handleProfileSubmit} className="space-y-4">
            <div>
              <label
                htmlFor={displayNameId}
                className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]"
              >
                {l9.profileDisplayNameLabel}
              </label>
              <input
                id={displayNameId}
                type="text"
                required
                disabled={authUser.isDemo}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3.5 py-2.5 text-sm text-[var(--ink-primary)] focus:border-[var(--role-primary)] focus:bg-[var(--surface-card)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1 disabled:opacity-60"
              />
            </div>

            <div>
              <label
                htmlFor={displayNameEnId}
                className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]"
              >
                {l9.profileDisplayNameEnLabel}
              </label>
              <input
                id={displayNameEnId}
                type="text"
                disabled={authUser.isDemo}
                value={displayNameEn}
                onChange={(e) => setDisplayNameEn(e.target.value)}
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3.5 py-2.5 text-sm text-[var(--ink-primary)] focus:border-[var(--role-primary)] focus:bg-[var(--surface-card)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1 disabled:opacity-60"
              />
            </div>

            <div>
              <label
                htmlFor={phoneId}
                className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]"
              >
                {l9.profilePhoneLabel}
              </label>
              <input
                id={phoneId}
                type="tel"
                disabled={authUser.isDemo}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder={l9.profilePhonePlaceholder}
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3.5 py-2.5 text-sm text-[var(--ink-primary)] focus:border-[var(--role-primary)] focus:bg-[var(--surface-card)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1 disabled:opacity-60"
              />
            </div>

            {profileError && (
              <div
                role="alert"
                className="rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3.5 py-2.5 text-xs text-[var(--tone-danger-ink)]"
              >
                {profileError}
              </div>
            )}

            {profileSuccess && (
              <div className="flex items-center gap-2 rounded-xl border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-3.5 py-2.5 text-xs font-medium text-[var(--tone-success-ink)]">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{l9.profileSavedSuccess}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-[var(--surface-border)] px-4 py-2 text-sm font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)]"
              >
                {t.ai.close}
              </button>
              <button
                type="submit"
                disabled={authUser.isDemo || profileSaving}
                className="k12-btn-primary rounded-xl px-4 py-2 text-sm font-semibold text-white transition disabled:opacity-50"
              >
                {profileSaving ? l9.profileSavingBtn : l9.profileSaveBtn}
              </button>
            </div>
          </form>
        )}

        {activeTab === "sessions" && (
          <div className="space-y-4">
            <p className="text-xs text-[var(--ink-muted)]">{l9.sessionsSubtitle}</p>

            {sessionsError && (
              <div
                role="alert"
                className="rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3.5 py-2.5 text-xs text-[var(--tone-danger-ink)]"
              >
                {sessionsError}
              </div>
            )}

            {sessionsMessage && (
              <div className="flex items-center gap-2 rounded-xl border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-3.5 py-2.5 text-xs font-medium text-[var(--tone-success-ink)]">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{sessionsMessage}</span>
              </div>
            )}

            <div className="max-h-56 space-y-2 overflow-y-auto">
              {sessionsLoading ? (
                <p className="py-4 text-center text-xs text-[var(--ink-muted)]">
                  {t.common.loading}
                </p>
              ) : sessions.length === 0 ? (
                <p className="py-4 text-center text-xs text-[var(--ink-muted)]">
                  {l9.sessionsEmpty}
                </p>
              ) : (
                sessions.map((s) => (
                  <div
                    key={s.id}
                    className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 ${
                      s.isCurrent
                        ? "border-[var(--role-border)] bg-[var(--role-soft)]/40"
                        : "border-[var(--surface-border)] bg-[var(--surface-muted)]/40"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <MonitorSmartphone className="h-4 w-4 shrink-0 text-[var(--ink-secondary)]" />
                        <span className="truncate text-xs font-semibold text-[var(--ink-primary)]">
                          {s.id.slice(0, 12)}…
                        </span>
                        {s.isCurrent && (
                          <span className="rounded-full border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--tone-success-ink)]">
                            {l9.sessionCurrentBadge}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-[11px] text-[var(--ink-muted)]">
                        {l9.sessionCreatedLabel}: {formatDateTime(s.createdAt)} ·{" "}
                        {l9.sessionExpiresLabel}: {formatDateTime(s.expiresAt)}
                      </p>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--surface-border)] pt-3">
              <button
                type="button"
                disabled={authUser.isDemo || revoking}
                onClick={() => void handleRevokeSessions(true)}
                className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3.5 py-2 text-xs font-semibold text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] disabled:opacity-50"
              >
                {l9.revokeOtherSessionsBtn}
              </button>
              <button
                type="button"
                disabled={authUser.isDemo || revoking}
                onClick={() => void handleRevokeSessions(false)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3.5 py-2 text-xs font-semibold text-[var(--tone-danger-ink)] transition hover:opacity-90 disabled:opacity-50"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>{l9.revokeAllSessionsBtn}</span>
              </button>
            </div>
          </div>
        )}

        {activeTab === "password" && (
          <form onSubmit={handlePasswordSubmit} className="space-y-4">
            <div>
              <label
                htmlFor={currentId}
                className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]"
              >
                {t.auth.currentPasswordLabel}
              </label>
              <div className="relative">
                <input
                  id={currentId}
                  type={showCurrent ? "text" : "password"}
                  required
                  disabled={authUser.isDemo}
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder={t.auth.currentPasswordPlaceholder}
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] py-2.5 pr-10 pl-3.5 text-sm text-[var(--ink-primary)] focus:border-[var(--role-primary)] focus:bg-[var(--surface-card)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1 disabled:opacity-60"
                />
                <button
                  type="button"
                  onClick={() => setShowCurrent((v) => !v)}
                  aria-label={showCurrent ? t.auth.hidePassword : t.auth.showPassword}
                  className="absolute inset-y-0 right-0 flex items-center px-3 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                >
                  {showCurrent ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor={nextId}
                className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]"
              >
                {t.auth.newPasswordLabel}
              </label>
              <div className="relative">
                <input
                  id={nextId}
                  type={showNew ? "text" : "password"}
                  required
                  disabled={authUser.isDemo}
                  minLength={8}
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder={t.auth.newPasswordPlaceholder}
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] py-2.5 pr-10 pl-3.5 text-sm text-[var(--ink-primary)] focus:border-[var(--role-primary)] focus:bg-[var(--surface-card)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1 disabled:opacity-60"
                />
                <button
                  type="button"
                  onClick={() => setShowNew((v) => !v)}
                  aria-label={showNew ? t.auth.hidePassword : t.auth.showPassword}
                  className="absolute inset-y-0 right-0 flex items-center px-3 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                >
                  {showNew ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor={confirmId}
                className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]"
              >
                {t.auth.confirmPasswordLabel}
              </label>
              <input
                id={confirmId}
                type={showNew ? "text" : "password"}
                required
                disabled={authUser.isDemo}
                minLength={8}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder={t.auth.confirmPasswordPlaceholder}
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3.5 py-2.5 text-sm text-[var(--ink-primary)] focus:border-[var(--role-primary)] focus:bg-[var(--surface-card)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1 disabled:opacity-60"
              />
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3.5 py-2.5 text-xs text-[var(--tone-danger-ink)]"
              >
                {error}
              </div>
            )}

            {success && (
              <div className="flex items-center gap-2 rounded-xl border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-3.5 py-2.5 text-xs font-medium text-[var(--tone-success-ink)]">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{t.auth.changePasswordSuccess}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-[var(--surface-border)] px-4 py-2 text-sm font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)]"
              >
                {t.ai.close}
              </button>
              <button
                type="submit"
                disabled={authUser.isDemo || submitting}
                className="k12-btn-primary rounded-xl px-4 py-2 text-sm font-semibold text-white transition disabled:opacity-50"
              >
                {submitting ? t.auth.changePasswordSubmitting : t.auth.changePasswordSubmit}
              </button>
            </div>
          </form>
        )}
      </div>
    </Dialog>
  );
}
