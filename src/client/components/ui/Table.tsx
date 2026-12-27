import type { HTMLAttributes, TdHTMLAttributes, ThHTMLAttributes } from "react";
import { UiInkFrame } from "../../lib/ink/react/ui-ink-frame";
import type { UiFrameParams } from "../../lib/ink/recipes/ui-frame-ink";
import { cn } from "../../lib/utils";

const TABLE_INK_PARAMS: UiFrameParams = { corner: 10, tone: "pencil", subtle: true };

export function Table({ className, ...props }: HTMLAttributes<HTMLTableElement>) {
  return (
    <div className="ll-paper relative w-full overflow-x-auto rounded-[var(--ll-radius-card)] border border-[var(--ll-border)] bg-[var(--ll-paper-note)] shadow-[var(--ll-shadow-card)]">
      <UiInkFrame params={TABLE_INK_PARAMS} kind="table" overlay />
      <table
        className={cn("w-full border-collapse text-left text-sm text-[var(--ll-ink)]", className)}
        {...props}
      />
    </div>
  );
}

export function TableHeader({ className, ...props }: HTMLAttributes<HTMLTableSectionElement>) {
  return (
    <thead
      className={cn(
        "border-b border-[var(--ll-border)] bg-[var(--ll-paper-pad)] text-xs font-semibold text-[var(--ll-ink-soft)]",
        className,
      )}
      {...props}
    />
  );
}

export function TableBody({ className, ...props }: HTMLAttributes<HTMLTableSectionElement>) {
  return <tbody className={cn("divide-y divide-[var(--ll-border-subtle)]", className)} {...props} />;
}

export function TableRow({ className, ...props }: HTMLAttributes<HTMLTableRowElement>) {
  return (
    <tr
      className={cn(
        "transition-colors duration-150 hover:bg-[var(--surface-hover)]/70",
        className,
      )}
      {...props}
    />
  );
}

export function TableHead({ className, ...props }: ThHTMLAttributes<HTMLTableCellElement>) {
  return (
    <th
      className={cn(
        "px-3.5 py-2.5 compact:px-2.5 compact:py-1.5 calm:px-4 calm:py-3 text-left text-xs font-semibold text-[var(--ll-ink-soft)]",
        className,
      )}
      {...props}
    />
  );
}

export function TableCell({ className, ...props }: TdHTMLAttributes<HTMLTableCellElement>) {
  return (
    <td
      className={cn(
        "px-3.5 py-2.5 compact:px-2.5 compact:py-1.5 calm:px-4 calm:py-3 align-middle text-sm text-[var(--ll-ink)] tabular-nums",
        className,
      )}
      {...props}
    />
  );
}
