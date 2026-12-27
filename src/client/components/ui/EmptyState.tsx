import type { ReactNode } from "react";
import { UiInkFrame } from "../../lib/ink/react/ui-ink-frame";
import type { UiFrameParams } from "../../lib/ink/recipes/ui-frame-ink";

const EMPTY_INK_PARAMS: UiFrameParams = { corner: 12, tone: "pencil", subtle: true };

export type EmptyStateIllustration =
  | "assignments"
  | "messages"
  | "notifications"
  | "ai"
  | "mistakes"
  | "schedule";

export interface EmptyStateProps {
  illustration: EmptyStateIllustration;
  title: string;
  description?: string;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}

function IllustrationSvg({ type, compact }: { type: EmptyStateIllustration; compact: boolean }) {
  const sizeClass = compact ? "h-12 w-12" : "h-16 w-16";

  switch (type) {
    case "assignments":
      return (
        <svg
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className={`${sizeClass} k12-empty-float shrink-0`}
        >
          <rect
            x="12"
            y="10"
            width="40"
            height="46"
            rx="8"
            fill="var(--role-soft)"
            stroke="var(--role-primary)"
            strokeWidth="1.75"
          />
          <rect
            x="22"
            y="6"
            width="20"
            height="8"
            rx="4"
            fill="var(--surface-card)"
            stroke="var(--role-primary)"
            strokeWidth="1.75"
          />
          <path
            d="M21 26L25 30L33 22"
            stroke="var(--role-primary)"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M37 26H44"
            stroke="var(--ink-muted)"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
          <path
            d="M21 38H43"
            stroke="var(--ink-muted)"
            strokeWidth="1.75"
            strokeLinecap="round"
            opacity="0.7"
          />
          <path
            d="M21 45H35"
            stroke="var(--ink-muted)"
            strokeWidth="1.75"
            strokeLinecap="round"
            opacity="0.5"
          />
        </svg>
      );

    case "messages":
      return (
        <svg
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className={`${sizeClass} k12-empty-float shrink-0`}
        >
          <rect
            x="8"
            y="12"
            width="36"
            height="26"
            rx="8"
            fill="var(--role-soft)"
            stroke="var(--role-primary)"
            strokeWidth="1.75"
          />
          <path
            d="M16 38L12 46L22 38"
            fill="var(--role-soft)"
            stroke="var(--role-primary)"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <rect
            x="24"
            y="26"
            width="32"
            height="22"
            rx="7"
            fill="var(--surface-card)"
            stroke="var(--role-primary)"
            strokeWidth="1.75"
          />
          <circle cx="34" cy="37" r="2" fill="var(--role-primary)" />
          <circle cx="40" cy="37" r="2" fill="var(--role-primary)" opacity="0.65" />
          <circle cx="46" cy="37" r="2" fill="var(--role-primary)" opacity="0.35" />
          <path
            d="M16 21H34"
            stroke="var(--role-primary)"
            strokeWidth="1.75"
            strokeLinecap="round"
            opacity="0.7"
          />
        </svg>
      );

    case "notifications":
      return (
        <svg
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className={`${sizeClass} k12-empty-float shrink-0`}
        >
          <circle cx="32" cy="32" r="24" fill="var(--role-soft)" />
          <path
            d="M32 14C24.8 14 19 19.8 19 27V36L15 41H49L45 36V27C45 19.8 39.2 14 32 14Z"
            fill="var(--surface-card)"
            stroke="var(--role-primary)"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <path
            d="M27.5 45C28.4 47.4 30.1 49 32 49C33.9 49 35.6 47.4 36.5 45"
            stroke="var(--role-primary)"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
          <circle cx="45" cy="18" r="4" fill="var(--role-primary)" opacity="0.25" />
          <circle cx="45" cy="18" r="2" fill="var(--role-primary)" />
        </svg>
      );

    case "ai":
      return (
        <svg
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className={`${sizeClass} k12-empty-float shrink-0`}
        >
          <rect
            x="10"
            y="14"
            width="44"
            height="36"
            rx="12"
            fill="var(--role-soft)"
            stroke="var(--role-primary)"
            strokeWidth="1.75"
          />
          <path
            d="M32 22L34.4 28.6L41 31L34.4 33.4L32 40L29.6 33.4L23 31L29.6 28.6L32 22Z"
            fill="var(--surface-card)"
            stroke="var(--role-primary)"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <circle cx="46" cy="22" r="2.2" fill="var(--role-primary)" opacity="0.7" />
          <circle cx="18" cy="40" r="1.8" fill="var(--role-primary)" opacity="0.5" />
          <path
            d="M24 54H40"
            stroke="var(--ink-muted)"
            strokeWidth="1.75"
            strokeLinecap="round"
            opacity="0.55"
          />
        </svg>
      );

    case "mistakes":
      return (
        <svg
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className={`${sizeClass} k12-empty-float shrink-0`}
        >
          <circle
            cx="20"
            cy="22"
            r="7"
            fill="var(--role-soft)"
            stroke="var(--role-primary)"
            strokeWidth="1.75"
          />
          <circle
            cx="45"
            cy="19"
            r="6"
            fill="var(--surface-card)"
            stroke="var(--role-primary)"
            strokeWidth="1.75"
          />
          <circle
            cx="33"
            cy="44"
            r="8"
            fill="var(--role-soft)"
            stroke="var(--role-primary)"
            strokeWidth="1.75"
          />
          <path
            d="M26.5 20.5L39 19.5M23.5 28L29.5 37M42 24.5L36.5 37"
            stroke="var(--role-primary)"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeDasharray="2 3"
          />
          <path
            d="M29.5 44L32 46.5L37 41.5"
            stroke="var(--role-primary)"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "schedule":
      return (
        <svg
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          className={`${sizeClass} k12-empty-float shrink-0`}
        >
          <rect
            x="10"
            y="14"
            width="44"
            height="38"
            rx="8"
            fill="var(--surface-card)"
            stroke="var(--role-primary)"
            strokeWidth="1.75"
          />
          <path
            d="M10 24H54"
            stroke="var(--role-primary)"
            strokeWidth="1.75"
          />
          <path
            d="M21 10V17M43 10V17"
            stroke="var(--role-primary)"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <rect x="17" y="30" width="10" height="7" rx="2" fill="var(--role-soft)" stroke="var(--role-primary)" strokeWidth="1.25" />
          <rect x="31" y="30" width="16" height="7" rx="2" fill="var(--role-soft)" />
          <path
            d="M17 44H36"
            stroke="var(--ink-muted)"
            strokeWidth="1.75"
            strokeLinecap="round"
            opacity="0.65"
          />
        </svg>
      );
  }
}

export function EmptyState({
  illustration,
  title,
  description,
  action,
  compact = false,
  className = "",
}: EmptyStateProps) {
  return (
    <div
      className={`ll-paper k12-content-enter relative flex flex-col items-center justify-center rounded-[var(--ll-radius-paper)] border border-[var(--ll-border)] bg-[var(--ll-paper-note)]/90 text-center shadow-[var(--ll-shadow-card)] ${
        compact ? "gap-2 px-4 py-5" : "gap-2.5 px-6 py-8 compact:py-5 calm:py-10"
      } ${className}`.trim()}
    >
      <UiInkFrame params={EMPTY_INK_PARAMS} kind="empty" overlay />
      <IllustrationSvg type={illustration} compact={compact} />
      <div className="max-w-xs space-y-1">
        <p
          className={`font-semibold text-[var(--ink-primary)] ${
            compact ? "text-xs" : "text-sm"
          }`}
        >
          {title}
        </p>
        {description && (
          <p
            className={`leading-relaxed text-[var(--ink-secondary)] ${
              compact ? "text-xs" : "text-xs"
            }`}
          >
            {description}
          </p>
        )}
      </div>
      {action && <div className="mt-1 flex flex-wrap items-center justify-center gap-2">{action}</div>}
    </div>
  );
}
