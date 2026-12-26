import { ArrowUpRight, Sparkles } from "lucide-react";
import type { AgentFocusedEntity, WorkspaceRole } from "../../../shared/types";
import { useOptionalGlobalAgentActions } from "../../agent/GlobalAgentProvider";
import { useI18n } from "../../i18n/context";

interface AgentQuickLaunchCardProps {
  role: WorkspaceRole;
  title: string;
  subtitle: string;
  quickPrompts: string[];
  transientEntity?: AgentFocusedEntity;
  testId?: string;
}

export function AgentQuickLaunchCard({
  role,
  title,
  subtitle,
  quickPrompts,
  transientEntity,
  testId = "agent-quick-launch-card",
}: AgentQuickLaunchCardProps) {
  const { t } = useI18n();
  const agent = useOptionalGlobalAgentActions();

  const isParent = role === "parent";

  const iconBg = isParent
    ? "bg-[var(--parent-soft-pill)] text-[var(--role-primary)]"
    : "bg-[var(--role-soft)] text-[var(--role-soft-ink)]";

  const chipClass = isParent
    ? "border-[var(--surface-border)] bg-[var(--parent-card-sub)] text-[var(--parent-soft-pill-ink)] hover:bg-[var(--surface-hover)]"
    : "border-[var(--role-border)] bg-[var(--role-soft)]/70 text-[var(--role-soft-ink)] hover:bg-[var(--surface-hover)]";

  return (
    <section
      data-testid={testId}
      className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${iconBg}`}>
            <Sparkles className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold text-[var(--ink-primary)]">{title}</h3>
              <span className="rounded-full bg-[var(--role-soft)] px-2.5 py-0.5 text-[10px] font-semibold text-[var(--role-soft-ink)]">
                {t.agent.quickLaunchBadge}
              </span>
            </div>
            <p className="mt-1 text-xs text-[var(--ink-secondary)]">{subtitle}</p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => agent?.openDrawer({ transientEntity })}
          className="k12-btn-primary inline-flex shrink-0 items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-[var(--role-primary-ink)] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2"
        >
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t.agent.quickLaunchCta}</span>
          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {quickPrompts.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-2">
          {quickPrompts.map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() =>
                agent?.openDrawer({
                  prompt,
                  autoSend: false,
                  transientEntity,
                })
              }
              className={`rounded-full border px-3.5 py-1.5 text-left text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${chipClass}`}
            >
              {prompt}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
