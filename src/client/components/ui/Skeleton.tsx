import type { ReactNode } from "react";

interface SkeletonProps {
  className?: string;
}

export function Skeleton({ className = "h-4 w-full" }: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={`k12-skeleton-shimmer rounded-xl ${className}`}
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
    <div className="space-y-6" aria-busy="true" aria-live="polite">
      <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-6 shadow-2xs">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="mt-2 h-4 w-80 max-w-full" />
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Skeleton className="h-20 w-full rounded-xl" />
          <Skeleton className="h-20 w-full rounded-xl" />
          <Skeleton className="h-20 w-full rounded-xl" />
          <Skeleton className="h-20 w-full rounded-xl" />
        </div>
      </div>
      <div className="grid gap-6 xl:grid-cols-2">
        <div className="space-y-3 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs">
          <Skeleton className="h-5 w-36" />
          <Skeleton className="h-16 w-full rounded-xl" />
          <Skeleton className="h-16 w-full rounded-xl" />
        </div>
        <div className="space-y-3 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs">
          <Skeleton className="h-5 w-36" />
          <Skeleton className="h-16 w-full rounded-xl" />
          <Skeleton className="h-16 w-full rounded-xl" />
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
          className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 shadow-2xs"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-5 w-2/5 max-w-[240px]" />
              <Skeleton className="h-3.5 w-3/4 max-w-[420px]" />
            </div>
            <Skeleton className="h-6 w-16 shrink-0 rounded-full" />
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
    <div className="grid gap-5 lg:grid-cols-12" aria-busy="true" aria-live="polite">
      <div className="space-y-3 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 shadow-2xs lg:col-span-4">
        <Skeleton className="h-5 w-32" />
        <Skeleton className="h-9 w-full rounded-xl" />
        <Skeleton className="h-16 w-full rounded-xl" />
        <Skeleton className="h-16 w-full rounded-xl" />
        <Skeleton className="h-16 w-full rounded-xl" />
      </div>
      <div className="space-y-4 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs lg:col-span-8">
        <div className="flex items-center justify-between gap-3">
          <Skeleton className="h-6 w-52" />
          <Skeleton className="h-8 w-24 rounded-xl" />
        </div>
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="h-32 w-full rounded-xl" />
        <Skeleton className="h-24 w-full rounded-xl" />
      </div>
    </div>
  );
}

export function TimelineSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div
      className="space-y-4 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs"
      aria-busy="true"
      aria-live="polite"
    >
      <div className="flex items-center justify-between gap-3">
        <Skeleton className="h-5 w-40" />
        <div className="flex gap-2">
          <Skeleton className="h-7 w-14 rounded-full" />
          <Skeleton className="h-7 w-14 rounded-full" />
        </div>
      </div>
      <div className="space-y-3 pl-4">
        {Array.from({ length: count }).map((_, idx) => (
          <div
            key={idx}
            className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 p-3.5"
          >
            <div className="flex items-center justify-between gap-2">
              <Skeleton className="h-4 w-48" />
              <Skeleton className="h-5 w-14 rounded-full" />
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
      className="overflow-hidden rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 shadow-2xs"
      aria-busy="true"
      aria-live="polite"
    >
      <div className="mb-4 flex items-center justify-between gap-3">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-8 w-28 rounded-xl" />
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
            className="grid gap-3 border-t border-[var(--surface-border)]/70 pt-2.5"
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
