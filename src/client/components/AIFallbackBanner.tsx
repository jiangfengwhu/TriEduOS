import { AlertTriangle, Info, Settings2 } from "lucide-react";
import { useI18n } from "../i18n/context";

export interface AIFallbackBannerProps {
  visible?: boolean;
  degraded?: boolean;
  usedFallback?: boolean;
  reason?: string | null;
  provider?: string | null;
  model?: string | null;
  canConfigure?: boolean;
  onOpenConfig?: () => void;
  variant?: "default" | "warm";
  className?: string;
}

/**
 * 统一的 AI 降级态提示横幅组件：当后端回退至本地模拟引擎或触发降级时，
 * 清晰说明原因，并在教师/管理员端提供一键打开学校级 AI 配置弹窗的入口。
 */
export function AIFallbackBanner({
  visible,
  degraded,
  usedFallback,
  reason,
  provider,
  model,
  canConfigure = false,
  onOpenConfig,
  variant = "default",
  className = "",
}: AIFallbackBannerProps) {
  const { t } = useI18n();
  const isDegraded = Boolean(visible || degraded || usedFallback);
  if (!isDegraded) return null;

  const isWarm = variant === "warm";
  const displayReason = reason?.trim() || (isWarm ? t.ai.fallbackBannerWarmDesc : t.ai.fallbackBannerDefaultReason);
  const title = isWarm ? t.ai.fallbackBannerWarmTitle : t.ai.fallbackBannerTitle;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="ai-fallback-banner"
      className={`flex flex-wrap items-start justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs ${
        isWarm
          ? "border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]"
          : "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
      } ${className}`.trim()}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        {isWarm ? (
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        ) : (
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        )}
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{title}</span>
            {(provider || model) && (
              <span className="rounded-full border border-current/20 bg-current/5 px-2 py-0.5 font-mono text-[10px]">
                {[provider, model].filter(Boolean).join(" · ")}
              </span>
            )}
          </div>
          <p className="leading-relaxed opacity-90">{displayReason}</p>
        </div>
      </div>

      {canConfigure && onOpenConfig && (
        <button
          type="button"
          onClick={onOpenConfig}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-current/25 bg-[var(--surface-card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--ink-primary)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
        >
          <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t.ai.fallbackBannerOpenConfig}</span>
        </button>
      )}
    </div>
  );
}
