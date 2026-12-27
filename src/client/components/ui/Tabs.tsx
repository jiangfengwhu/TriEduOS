import * as TabsPrimitive from "@radix-ui/react-tabs";
import {
  forwardRef,
  type ComponentPropsWithoutRef,
  type ComponentRef,
  type ReactNode,
} from "react";
import { UiInkFrame } from "../../lib/ink/react/ui-ink-frame";
import type { UiFrameParams } from "../../lib/ink/recipes/ui-frame-ink";
import { cn } from "../../lib/utils";

const TABS_LIST_INK_PARAMS: UiFrameParams = { corner: 8, tone: "pencil", subtle: true };

export const Tabs = TabsPrimitive.Root;

export const TabsList = forwardRef<
  ComponentRef<typeof TabsPrimitive.List>,
  ComponentPropsWithoutRef<typeof TabsPrimitive.List>
>(({ className, children, ...props }, ref) => (
  <TabsPrimitive.List
    ref={ref}
    className={cn(
      "relative inline-flex items-center gap-1 rounded-[var(--ll-radius-control)] border border-[var(--ll-border)] bg-[var(--ll-paper-2)] p-1 text-[var(--ink-secondary)]",
      className,
    )}
    {...props}
  >
    <UiInkFrame params={TABS_LIST_INK_PARAMS} kind="tabs-list" overlay />
    {children}
  </TabsPrimitive.List>
));
TabsList.displayName = TabsPrimitive.List.displayName;

export const TabsTrigger = forwardRef<
  ComponentRef<typeof TabsPrimitive.Trigger>,
  ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Trigger
    ref={ref}
    className={cn(
      "ll-pressable inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-transparent px-3 py-1.5 compact:px-2.5 compact:py-1 calm:px-3.5 calm:py-2 text-xs font-semibold text-[var(--ink-secondary)] cursor-pointer",
      "hover:text-[var(--ink-primary)]",
      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)]",
      "disabled:pointer-events-none disabled:opacity-50",
      "data-[state=active]:border-[var(--ll-border)] data-[state=active]:bg-[var(--ll-paper-elevated)] data-[state=active]:text-[var(--ink-primary)] data-[state=active]:shadow-[var(--ll-shadow-card)]",
      className,
    )}
    {...props}
  />
));
TabsTrigger.displayName = TabsPrimitive.Trigger.displayName;

export const TabsContent = forwardRef<
  ComponentRef<typeof TabsPrimitive.Content>,
  ComponentPropsWithoutRef<typeof TabsPrimitive.Content>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Content
    ref={ref}
    className={cn(
      "mt-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-canvas)]",
      className,
    )}
    {...props}
  />
));
TabsContent.displayName = TabsPrimitive.Content.displayName;

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
}

interface SegmentedControlProps<T extends string> {
  value: T;
  onValueChange: (value: T) => void;
  options: Array<SegmentedOption<T>>;
  ariaLabel: string;
  className?: string;
  size?: "sm" | "md";
}

/**
 * Origin UI–inspired SegmentedControl built on `@radix-ui/react-tabs`
 * with full arrow-key keyboard navigation and crisp active pill indicator.
 */
export function SegmentedControl<T extends string>({
  value,
  onValueChange,
  options,
  ariaLabel,
  className,
  size = "md",
}: SegmentedControlProps<T>) {
  return (
    <TabsPrimitive.Root
      value={value}
      onValueChange={(next) => onValueChange(next as T)}
      className="w-full"
    >
      <TabsPrimitive.List
        role="radiogroup"
        aria-label={ariaLabel}
        className={cn(
          "relative grid w-full gap-1 rounded-[var(--ll-radius-control)] border border-[var(--ll-border)] bg-[var(--ll-paper-2)] p-1",
          className,
        )}
        style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
      >
        <UiInkFrame params={TABS_LIST_INK_PARAMS} kind="segmented-control" overlay />
        {options.map((opt) => (
          <TabsPrimitive.Trigger
            key={opt.value}
            value={opt.value}
            role="radio"
            aria-checked={value === opt.value}
            className={cn(
              "ll-pressable inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-transparent font-semibold text-[var(--ll-ink-soft)] transition-colors duration-150 cursor-pointer",
              "hover:text-[var(--ll-ink)]",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)]",
              size === "sm"
                ? "px-2.5 py-1.5 compact:py-1 text-xs"
                : "px-3 py-2 compact:py-1.5 calm:py-2.5 text-xs sm:text-[13px]",
              "data-[state=active]:border-[var(--ll-border)] data-[state=active]:bg-[var(--ll-paper-elevated)] data-[state=active]:text-[var(--ll-ink)] data-[state=active]:shadow-[var(--ll-shadow-card)]",
            )}
          >
            {opt.icon}
            <span className="truncate">{opt.label}</span>
          </TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
    </TabsPrimitive.Root>
  );
}
