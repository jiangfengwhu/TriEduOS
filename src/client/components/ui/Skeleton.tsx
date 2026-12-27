import type { ReactNode } from "react";

interface SkeletonProps {
  className?: string;
}

export function Skeleton({ className = "h-4 w-full" }: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={`k12-skeleton-shimmer rounded-[var(--ll-radius-control)] border border-[var(--ll-border-subtle)]/70 ${className}`}
    />
  );
}

export function ContentFadeIn({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={`k12-content-enter ${className}`.trim()}>{children}</div>;
}

export function WorkspaceSkeleton() {
  return (
    <div className="space-y-[var(--ll-space-section-gap)]" aria-busy="true" aria-live="polite">
      <div className="ll-paper rounded-[var(--ll-radius-paper)] border border-[var(--ll-border)] bg-[var(--ll-paper)] p-[var(--ll-space-card-pad)] shadow-[var(--ll-shadow-card)]">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="mt-2 h-4 w-80 max-w-full" />
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Skeleton className="h-20 w-full rounded-[var(--ll-radius-control)]" />
          <Skeleton className="h-20 w-full rounded-[var(--ll-radius-control)]" />
          <Skeleton className="h-20 w-full rounded-[var(--ll-radius-control)]" />
          <Skeleton className="h-20 w-full rounded-[var(--ll-radius-control)]" />
        </div>
      </div>
      <div className="grid gap-[var(--ll-space-section-gap)] xl:grid-cols-2">
        <div className="ll-paper space-y-3 rounded-[var(--ll-radius-paper)] border border-[var(--ll-border)] bg-[var(--ll-paper)] p-[var(--ll-space-card-pad)] shadow-[var(--ll-shadow-card)]">
          <Skeleton className="h-5 w-36" />
          <Skeleton className="h-16 w-full rounded-[var(--ll-radius-control)]" />
          <Skeleton className="h-16 w-full rounded-[var(--ll-radius-control)]" />
        </div>
        <div className="ll-paper space-y-3 rounded-[var(--ll-radius-paper)] border border-[var(--ll-border)] bg-[var(--ll-paper)] p-[var(--ll-space-card-pad)] shadow-[var(--ll-shadow-card)]">
          <Skeleton className="h-5 w-36" />
          <Skeleton className="h-16 w-full rounded-[var(--ll-radius-control)]" />
          <Skeleton className="h-16 w-full rounded-[var(--ll-radius-control)]" />
        </div>
      </div>
    </div>
  );
}

export function CardListSkeleton({
  count = 3,
  className = "",
}: {
  count?: number;
  className?: string;
}) {
  return (
    <div className={`space-y-3 ${className}`.trim()} aria-busy="true" aria-live="polite">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="ll-paper rounded-[var(--ll-radius-paper)] border border-[var(--ll-border)] bg-[var(--ll-paper)] p-[var(--ll-space-card-pad)] shadow-[var(--ll-shadow-card)]"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-5 w-2/5 max-w-[240px]" />
              <Skeleton className="h-3.5 w-3/4 max-w-[420px]" />
            </div>
            <Skeleton className="h-6 w-16 shrink-0 rounded-md" />
          </div>
          <div className="mt-3 flex items-center gap-2">
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="h-3.5 w-20" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function SplitWorkbenchSkeleton() {
  return (
    <div className="grid gap-[var(--ll-space-section-gap)] lg:grid-cols-12" aria-busy="true" aria-live="polite">
      <div className="ll-paper space-y-3 rounded-[var(--ll-radius-paper)] border border-[var(--ll-border)] bg-[var(--ll-paper)] p-[var(--ll-space-card-pad)] shadow-[var(--ll-shadow-card)] lg:col-span-4">
        <Skeleton className="h-5 w-32" />
        <Skeleton className="h-9 w-full rounded-[var(--ll-radius-control)]" />
        <Skeleton className="h-16 w-full rounded-[var(--ll-radius-control)]" />
        <Skeleton className="h-16 w-full rounded-[var(--ll-radius-control)]" />
        <Skeleton className="h-16 w-full rounded-[var(--ll-radius-control)]" />
      </div>
      <div className="ll-paper space-y-4 rounded-[var(--ll-radius-paper)] border border-[var(--ll-border)] bg-[var(--ll-paper)] p-[var(--ll-space-card-pad)] shadow-[var(--ll-shadow-card)] lg:col-span-8">
        <div className="flex items-center justify-between gap-3">
          <Skeleton className="h-6 w-52" />
          <Skeleton className="h-8 w-24 rounded-[var(--ll-radius-control)]" />
        </div>
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="h-32 w-full rounded-[var(--ll-radius-control)]" />
        <Skeleton className="h-24 w-full rounded-[var(--ll-radius-control)]" />
      </div>
    </div>
  );
}

export function TimelineSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div
      className="ll-paper space-y-4 rounded-[var(--ll-radius-paper)] border border-[var(--ll-border)] bg-[var(--ll-paper)] p-[var(--ll-space-card-pad)] shadow-[var(--ll-shadow-card)]"
      aria-busy="true"
      aria-live="polite"
    >
      <div className="flex items-center justify-between gap-3">
        <Skeleton className="h-5 w-40" />
        <div className="flex gap-2">
          <Skeleton className="h-7 w-14 rounded-md" />
          <Skeleton className="h-7 w-14 rounded-md" />
        </div>
      </div>
      <div className="space-y-3 pl-4">
        {Array.from({ length: count }).map((_, idx) => (
          <div
            key={idx}
            className="rounded-[var(--ll-radius-card)] border border-[var(--ll-border-subtle)] bg-[var(--ll-paper-2)]/75 p-3.5"
          >
            <div className="flex items-center justify-between gap-2">
              <Skeleton className="h-4 w-48" />
              <Skeleton className="h-5 w-14 rounded-md" />
            </div>
            <Skeleton className="mt-2 h-3.5 w-3/4" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function TableSkeleton({ rows = 5, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <div
      className="ll-paper overflow-hidden rounded-[var(--ll-radius-paper)] border border-[var(--ll-border)] bg-[var(--ll-paper)] p-[var(--ll-space-card-pad)] shadow-[var(--ll-shadow-card)]"
      aria-busy="true"
      aria-live="polite"
    >
      <div className="mb-4 flex items-center justify-between gap-3">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-8 w-28 rounded-[var(--ll-radius-control)]" />
      </div>
      <div className="space-y-2.5">
        <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {Array.from({ length: cols }).map((_, i) => (
            <Skeleton key={`h-${i}`} className="h-4 w-full" />
          ))}
        </div>
        {Array.from({ length: rows }).map((_, r) => (
          <div
            key={`r-${r}`}
            className="grid gap-3 border-t border-[var(--ll-border-subtle)] pt-2.5"
            style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
          >
            {Array.from({ length: cols }).map((_, c) => (
              <Skeleton key={`c-${r}-${c}`} className="h-4 w-full" />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
