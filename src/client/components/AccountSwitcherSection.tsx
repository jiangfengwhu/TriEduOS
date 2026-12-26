import { AlertCircle, Check, Loader2, UserPlus, X } from "lucide-react";
import type { AuthUser, SavedAccountItem, WorkspaceDashboardResponse } from "../../shared/types";
import { useI18n } from "../i18n/context";

export interface AccountSwitcherSectionProps {
  authUser: AuthUser;
  dashboard: WorkspaceDashboardResponse | null;
  savedAccounts: SavedAccountItem[];
  switchingUserId?: string | null;
  variant?: "menu" | "drawer";
  onSwitchAccount: (account: SavedAccountItem) => void;
  onAddAccount: () => void;
  onRemoveAccount: (account: SavedAccountItem) => void;
}

export function buildEffectiveAccountList(
  authUser: AuthUser,
  dashboard: WorkspaceDashboardResponse | null,
  savedAccounts: SavedAccountItem[],
): SavedAccountItem[] {
  if (savedAccounts.length > 0) {
    return savedAccounts;
  }
  return [
    {
      userId: authUser.id,
      email: authUser.email,
      displayName: authUser.displayName,
      displayNameEn: authUser.displayNameEn,
      role: authUser.role,
      schoolId: authUser.schoolId,
      schoolName: dashboard?.school.name ?? "",
      schoolNameEn: dashboard?.school.nameEn ?? "",
      avatarKey: authUser.avatarKey ?? undefined,
      isDemo: authUser.isDemo,
      isCurrent: true,
      status: "active",
    },
  ];
}

export function AccountSwitcherSection({
  authUser,
  dashboard,
  savedAccounts,
  switchingUserId = null,
  variant = "menu",
  onSwitchAccount,
  onAddAccount,
  onRemoveAccount,
}: AccountSwitcherSectionProps) {
  const { t, pick } = useI18n();
  const accounts = buildEffectiveAccountList(authUser, dashboard, savedAccounts);
  const isMenu = variant === "menu";

  return (
    <div
      data-testid={isMenu ? "account-switcher-section" : "mobile-account-switcher-section"}
      className={isMenu ? "border-b border-[var(--surface-border)] px-3 py-2" : "space-y-2"}
    >
      <div className="mb-1.5 flex items-center justify-between gap-2 px-0.5">
        <p className="text-[11px] font-medium text-[var(--ink-muted)]">
          {t.auth.switchAccountSection}
        </p>
        {accounts.length > 1 && (
          <span className="rounded-full border border-[var(--surface-border)] bg-[var(--surface-muted)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ink-muted)] tabular-nums">
            {accounts.length}
          </span>
        )}
      </div>

      <div className="space-y-1">
        {accounts.map((acc) => {
          const name = pick(acc.displayName, acc.displayNameEn) || acc.email;
          const initial = name.trim().charAt(0).toUpperCase() || "U";
          const schoolLabel = pick(acc.schoolName, acc.schoolNameEn) || acc.email;
          const roleLabel = t.roles[acc.role] ?? acc.role;
          const isExpired = acc.status === "expired";
          const isSwitching = switchingUserId === acc.userId;

          return (
            <div
              key={acc.userId}
              data-testid={`saved-account-row-${acc.userId}`}
              className={`group flex items-center gap-1 rounded-xl border transition ${
                acc.isCurrent
                  ? "border-[var(--role-border)] bg-[var(--role-soft)]/70"
                  : isExpired
                    ? "border-[var(--tone-warning-border)]/70 bg-[var(--tone-warning-bg)]/40 hover:bg-[var(--tone-warning-bg)]/70"
                    : "border-transparent bg-[var(--surface-muted)]/60 hover:border-[var(--surface-border)] hover:bg-[var(--surface-hover)]"
              }`}
            >
              <button
                type="button"
                role={isMenu ? "menuitem" : undefined}
                aria-current={acc.isCurrent ? "true" : undefined}
                disabled={acc.isCurrent || Boolean(switchingUserId)}
                data-testid={`switch-account-btn-${acc.userId}`}
                onClick={() => onSwitchAccount(acc)}
                className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:cursor-default"
              >
                <span
                  aria-hidden="true"
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold ${
                    acc.isCurrent
                      ? "border-[var(--role-primary)] bg-[var(--role-primary)] text-white"
                      : isExpired
                        ? "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                        : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)]"
                  }`}
                >
                  {isSwitching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : initial}
                </span>

                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-xs font-semibold text-[var(--ink-primary)]">
                      {name}
                    </span>
                    {acc.isCurrent && (
                      <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[var(--role-border)] bg-[var(--surface-card)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--role-soft-ink)]">
                        <Check className="h-2.5 w-2.5" />
                        <span>{t.auth.currentAccountBadge}</span>
                      </span>
                    )}
                    {isExpired && !acc.isCurrent && (
                      <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-warning-ink)]">
                        <AlertCircle className="h-2.5 w-2.5" />
                        <span>{t.auth.expiredAccountBadge}</span>
                      </span>
                    )}
                  </span>

                  <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--ink-muted)]">
                    <span className="shrink-0 rounded bg-[var(--surface-card)] px-1 py-0.25 text-[10px] font-medium text-[var(--ink-secondary)]">
                      {roleLabel}
                    </span>
                    <span className="truncate">{schoolLabel}</span>
                  </span>
                </span>
              </button>

              {!acc.isCurrent && (
                <button
                  type="button"
                  data-testid={`remove-saved-account-${acc.userId}`}
                  disabled={Boolean(switchingUserId)}
                  aria-label={t.auth.removeAccountAriaLabel.replace("{name}", name)}
                  title={t.auth.removeAccountAriaLabel.replace("{name}", name)}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemoveAccount(acc);
                  }}
                  className="mr-1.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-[var(--ink-muted)] transition hover:bg-[var(--tone-danger-bg)] hover:text-[var(--tone-danger-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          );
        })}
      </div>

      <button
        type="button"
        role={isMenu ? "menuitem" : undefined}
        data-testid={isMenu ? "add-another-account-btn" : "mobile-add-another-account-btn"}
        disabled={Boolean(switchingUserId)}
        onClick={onAddAccount}
        className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
      >
        <UserPlus className="h-3.5 w-3.5" />
        <span>{t.auth.addAnotherAccount}</span>
      </button>
    </div>
  );
}
