import { GraduationCap, HeartHandshake, Info, School } from "lucide-react";
import type { WorkspaceRole } from "../../shared/types";
import { useI18n } from "../i18n/context";

export interface SandboxReadOnlyBannerProps {
  role: WorkspaceRole;
  onSwitchRole: (nextRole: WorkspaceRole) => void;
  onUpgradeToAuth: () => void;
  /**
   * When true (e.g. ParentWorkbenchShell where the top bar omits the center role switcher),
   * renders inline quick-switch buttons for Teacher / Student / Parent right inside the banner.
   */
  showRoleSwitcher?: boolean;
}

export function SandboxReadOnlyBanner({
  role,
  onSwitchRole,
  onUpgradeToAuth,
  showRoleSwitcher = false,
}: SandboxReadOnlyBannerProps) {
  const { t } = useI18n();

  return (
    <div
      role="status"
      data-testid="sandbox-readonly-banner"
      className="w-full border-b border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
    >
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2.5 px-4 py-2 sm:px-6">
        <div className="flex min-w-0 flex-1 items-center gap-2 text-xs font-medium sm:text-[13px]">
          <Info className="h-4 w-4 shrink-0 opacity-90" aria-hidden="true" />
          <span className="leading-snug">{t.auth.sandboxBannerMessage}</span>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {showRoleSwitcher && (
            <div
              role="tablist"
              aria-label={t.roles.switchWorkspace}
              data-testid="sandbox-banner-role-switcher"
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--tone-warning-border)] bg-[var(--surface-card)]/80 p-0.5"
            >
              {(["teacher", "student", "parent"] as const).map((item) => {
                const active = role === item;
                return (
                  <button
                    key={item}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`sandbox-banner-switch-${item}`}
                    onClick={() => onSwitchRole(item)}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium whitespace-nowrap transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                      active
                        ? "bg-[var(--role-primary)] text-white shadow-2xs"
                        : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    {item === "teacher" && <School className="h-3.5 w-3.5 shrink-0" />}
                    {item === "student" && <GraduationCap className="h-3.5 w-3.5 shrink-0" />}
                    {item === "parent" && <HeartHandshake className="h-3.5 w-3.5 shrink-0" />}
                    <span>{t.roles[item]}</span>
                  </button>
                );
              })}
            </div>
          )}

          <button
            type="button"
            data-testid="sandbox-upgrade-auth-btn"
            onClick={onUpgradeToAuth}
            className="shrink-0 rounded-lg bg-[var(--role-primary)] px-3.5 py-1.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-[var(--role-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
          >
            {t.auth.sandboxSignInRegisterCta}
          </button>
        </div>
      </div>
    </div>
  );
}
