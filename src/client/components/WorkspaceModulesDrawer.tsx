import { RotateCcw, ShieldCheck, X } from "lucide-react";
import { useI18n } from "../i18n/context";
import {
  clearStoredFeatureFlagOverrides,
  DEFAULT_FEATURE_FLAGS_BY_ROLE,
  FEATURE_FLAG_METADATA,
  getStoredFeatureFlagOverrides,
  getToggleableFeatureFlagKeysForRole,
  setStoredFeatureFlagOverride,
  useFeatureFlags,
  type FeatureFlagRole,
} from "../lib/featureFlags";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { Sheet, SheetBody, SheetFooter } from "./ui/Sheet";
import { Switch } from "./ui/Switch";

export interface WorkspaceModulesDrawerProps {
  open: boolean;
  onClose: () => void;
  role: FeatureFlagRole;
  userId: string;
  displayName: string;
}

export function WorkspaceModulesDrawer({
  open,
  onClose,
  role,
  userId,
  displayName,
}: WorkspaceModulesDrawerProps) {
  const { locale, t } = useI18n();
  const featureFlags = useFeatureFlags(role, userId);
  const toggleableKeys = getToggleableFeatureFlagKeysForRole(role);
  const roleDefaults = DEFAULT_FEATURE_FLAGS_BY_ROLE[role];
  const storedOverrides = getStoredFeatureFlagOverrides(userId);
  const hasCustomOverrides = toggleableKeys.some(
    (key) => key in storedOverrides || featureFlags[key] !== roleDefaults[key],
  );

  return (
    <Sheet
      open={open}
      onClose={onClose}
      side="right"
      labelledBy="workspace-modules-drawer-title"
      dataTestId="workspace-modules-drawer"
      maxWidthClassName="max-w-[460px]"
      panelClassName="flex h-full w-full max-w-[460px] flex-col border-l border-[var(--ll-border)] bg-[var(--ll-paper-elevated)] text-[var(--ink-primary)] shadow-[var(--ll-shadow-slip)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-inset"
    >
      {/* Drawer Header */}
      <div className="shrink-0 border-b border-[var(--ll-border-subtle)] bg-[var(--ll-paper-elevated)] px-6 pt-5 pb-4">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2
              id="workspace-modules-drawer-title"
              className="text-lg font-bold tracking-tight text-[var(--ink-primary)]"
            >
              {t.workspaceModules.drawerTitle}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[var(--ink-muted)]">
              {t.workspaceModules.drawerSubtitle}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            data-testid="workspace-modules-close-btn"
            aria-label={t.common.closeDialog}
            onClick={onClose}
            className="shrink-0 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Account-Scoped Local Persistence Notice */}
        <div
          data-testid="workspace-modules-local-notice"
          className="mt-4 flex items-center gap-2.5 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)] px-3.5 py-2.5 text-xs font-medium text-[var(--role-soft-ink)]"
        >
          <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="leading-snug">
            {t.workspaceModules.localOnlyNotice.replace("{name}", displayName)}
          </span>
        </div>
      </div>

      {/* Role-Filtered Module Cards */}
      <SheetBody className="space-y-3 bg-[var(--ll-paper)] px-6 py-4">
        {toggleableKeys.length === 0 ? (
          <div className="rounded-[var(--ll-radius-card)] border border-[var(--ll-border)] bg-[var(--surface-card)] p-6 text-center text-xs text-[var(--ink-muted)]">
            {t.workspaceModules.emptyState}
          </div>
        ) : (
          toggleableKeys.map((key) => {
            const meta = FEATURE_FLAG_METADATA[key];
            const title = locale === "en" ? meta.titleEn : meta.titleZh;
            const description = locale === "en" ? meta.descriptionEn : meta.descriptionZh;
            const enabled = featureFlags[key];
            const defaultEnabled = roleDefaults[key];
            const isCustomized = enabled !== defaultEnabled;

            return (
              <div
                key={key}
                data-testid={`workspace-module-card-${key}`}
                className="flex items-start justify-between gap-4 rounded-[var(--ll-radius-card)] border border-[var(--ll-border)] bg-[var(--surface-card)] p-4 shadow-[var(--ll-shadow-card)] transition-colors hover:border-[var(--ll-border-strong)]"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
                      {title}
                    </h3>
                    {defaultEnabled && (
                      <Badge
                        variant="role"
                        data-testid={`workspace-module-default-badge-${key}`}
                        className="text-xs"
                      >
                        {t.workspaceModules.defaultOnBadge}
                      </Badge>
                    )}
                    {isCustomized && (
                      <Badge
                        variant="warning"
                        data-testid={`workspace-module-customized-badge-${key}`}
                        className="text-xs"
                      >
                        {t.workspaceModules.customizedBadge}
                      </Badge>
                    )}
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">
                    {description}
                  </p>
                </div>
                <Switch
                  checked={enabled}
                  onCheckedChange={(nextChecked) => {
                    setStoredFeatureFlagOverride(
                      key,
                      nextChecked === defaultEnabled ? null : nextChecked,
                      userId,
                    );
                  }}
                  aria-label={t.workspaceModules.toggleAriaLabel.replace("{module}", title)}
                  data-testid={`workspace-module-switch-${key}`}
                  className="mt-0.5"
                />
              </div>
            );
          })
        )}
      </SheetBody>

      {/* Sticky Footer */}
      <SheetFooter className="justify-between border-t border-[var(--ll-border)] bg-[var(--ll-paper-elevated)] px-6 py-4">
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="workspace-modules-reset-btn"
          disabled={!hasCustomOverrides}
          onClick={() => clearStoredFeatureFlagOverrides(userId)}
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t.workspaceModules.resetDefaultsBtn}</span>
        </Button>
        <Button
          type="button"
          variant="default"
          size="sm"
          data-testid="workspace-modules-done-btn"
          onClick={onClose}
        >
          {t.workspaceModules.doneBtn}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
