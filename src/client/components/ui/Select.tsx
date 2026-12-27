import * as SelectPrimitive from "@radix-ui/react-select";
import { Check, ChevronDown, ChevronUp } from "lucide-react";
import { forwardRef, type ComponentPropsWithoutRef, type ComponentRef } from "react";
import { UiInkFrame } from "../../lib/ink/react/ui-ink-frame";
import type { UiFrameParams } from "../../lib/ink/recipes/ui-frame-ink";
import { cn } from "../../lib/utils";

const SELECT_TRIGGER_INK_PARAMS: UiFrameParams = { corner: 8, tone: "pencil", subtle: true };
const SELECT_INVALID_INK_PARAMS: UiFrameParams = { corner: 8, tone: "danger", subtle: false };
const SELECT_CONTENT_INK_PARAMS: UiFrameParams = { corner: 10, tone: "pencil", subtle: true };

export const Select = SelectPrimitive.Root;
export const SelectGroup = SelectPrimitive.Group;
export const SelectValue = SelectPrimitive.Value;

export interface SelectTriggerProps
  extends ComponentPropsWithoutRef<typeof SelectPrimitive.Trigger> {
  size?: "xs" | "sm" | "default";
  invalid?: boolean;
}

export const SelectTrigger = forwardRef<
  ComponentRef<typeof SelectPrimitive.Trigger>,
  SelectTriggerProps
>(({ className, children, size = "default", invalid = false, ...props }, ref) => (
  <SelectPrimitive.Trigger
    ref={ref}
    aria-invalid={invalid || undefined}
    className={cn(
      "ll-pressable relative flex w-full items-center justify-between gap-2 rounded-[var(--ll-radius-control)] border bg-[var(--surface-input)] text-[var(--ll-ink)] shadow-[inset_0_1px_2px_rgba(42,36,32,0.05)] transition-[border-color,background-color,box-shadow] duration-150 cursor-pointer",
      "placeholder:text-[var(--ll-ink-muted)]",
      "hover:border-[var(--ll-border-strong)]",
      "focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus:ring-2 focus:ring-[var(--input-focus-ring)] focus-visible:outline-none",
      "disabled:cursor-not-allowed disabled:bg-[var(--surface-muted)] disabled:opacity-55",
      "[&>span]:line-clamp-1",
      size === "xs"
        ? "h-8 px-2.5 text-xs"
        : size === "sm"
          ? "h-9 px-3 text-xs"
          : "h-[var(--ll-control-h)] px-3.5 text-sm",
      invalid
        ? "border-[var(--tone-danger-border)] focus:border-[var(--tone-danger-ink)]/70 focus:ring-[var(--tone-danger-border)]"
        : "border-[var(--ll-border)]",
      className,
    )}
    {...props}
  >
    <UiInkFrame
      params={invalid ? SELECT_INVALID_INK_PARAMS : SELECT_TRIGGER_INK_PARAMS}
      kind="select-trigger"
      overlay
    />
    {children}
    <SelectPrimitive.Icon asChild>
      <ChevronDown className="h-4 w-4 shrink-0 text-[var(--ll-ink-muted)]" aria-hidden="true" />
    </SelectPrimitive.Icon>
  </SelectPrimitive.Trigger>
));
SelectTrigger.displayName = SelectPrimitive.Trigger.displayName;

export const SelectScrollUpButton = forwardRef<
  ComponentRef<typeof SelectPrimitive.ScrollUpButton>,
  ComponentPropsWithoutRef<typeof SelectPrimitive.ScrollUpButton>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.ScrollUpButton
    ref={ref}
    className={cn(
      "flex cursor-default items-center justify-center py-1 text-[var(--ll-ink-muted)]",
      className,
    )}
    {...props}
  >
    <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
  </SelectPrimitive.ScrollUpButton>
));
SelectScrollUpButton.displayName = SelectPrimitive.ScrollUpButton.displayName;

export const SelectScrollDownButton = forwardRef<
  ComponentRef<typeof SelectPrimitive.ScrollDownButton>,
  ComponentPropsWithoutRef<typeof SelectPrimitive.ScrollDownButton>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.ScrollDownButton
    ref={ref}
    className={cn(
      "flex cursor-default items-center justify-center py-1 text-[var(--ll-ink-muted)]",
      className,
    )}
    {...props}
  >
    <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
  </SelectPrimitive.ScrollDownButton>
));
SelectScrollDownButton.displayName = SelectPrimitive.ScrollDownButton.displayName;

export const SelectContent = forwardRef<
  ComponentRef<typeof SelectPrimitive.Content>,
  ComponentPropsWithoutRef<typeof SelectPrimitive.Content>
>(({ className, children, position = "popper", ...props }, ref) => (
  <SelectPrimitive.Portal>
    <SelectPrimitive.Content
      ref={ref}
      position={position}
      className={cn(
        "k12-elevated-surface ll-paper-slip k12-radix-popover relative z-[70] max-h-80 min-w-[8rem] overflow-hidden rounded-[var(--ll-radius-paper)] border border-[var(--ll-border-strong)] bg-[var(--ll-paper-elevated)] text-[var(--ll-ink)] shadow-[var(--ll-shadow-slip)] motion-reduce:animate-none",
        position === "popper" &&
          "data-[side=bottom]:translate-y-1 data-[side=left]:-translate-x-1 data-[side=right]:translate-x-1 data-[side=top]:-translate-y-1",
        className,
      )}
      {...props}
    >
      <UiInkFrame params={SELECT_CONTENT_INK_PARAMS} kind="select-content" overlay />
      <SelectScrollUpButton />
      <SelectPrimitive.Viewport
        className={cn(
          "p-1",
          position === "popper" &&
            "h-[var(--radix-select-trigger-height)] w-full min-w-[var(--radix-select-trigger-width)]",
        )}
      >
        {children}
      </SelectPrimitive.Viewport>
      <SelectScrollDownButton />
    </SelectPrimitive.Content>
  </SelectPrimitive.Portal>
));
SelectContent.displayName = SelectPrimitive.Content.displayName;

export const SelectLabel = forwardRef<
  ComponentRef<typeof SelectPrimitive.Label>,
  ComponentPropsWithoutRef<typeof SelectPrimitive.Label>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.Label
    ref={ref}
    className={cn(
      "px-2.5 py-1.5 text-xs font-semibold text-[var(--ll-ink-muted)]",
      className,
    )}
    {...props}
  />
));
SelectLabel.displayName = SelectPrimitive.Label.displayName;

export const SelectItem = forwardRef<
  ComponentRef<typeof SelectPrimitive.Item>,
  ComponentPropsWithoutRef<typeof SelectPrimitive.Item>
>(({ className, children, ...props }, ref) => (
  <SelectPrimitive.Item
    ref={ref}
    className={cn(
      "relative flex w-full cursor-pointer select-none items-center rounded-[var(--ll-radius-control)] py-1.5 compact:py-1 calm:py-2 pl-8 pr-2.5 text-xs text-[var(--ll-ink)] outline-none transition-colors duration-100",
      "focus:bg-[var(--surface-hover)] focus:text-[var(--ll-ink)]",
      "data-[state=checked]:bg-[var(--role-soft)] data-[state=checked]:font-semibold data-[state=checked]:text-[var(--role-soft-ink)]",
      "data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
      className,
    )}
    {...props}
  >
    <span className="absolute left-2.5 flex h-3.5 w-3.5 items-center justify-center">
      <SelectPrimitive.ItemIndicator>
        <Check className="h-3.5 w-3.5 text-[var(--role-primary)]" aria-hidden="true" />
      </SelectPrimitive.ItemIndicator>
    </span>
    <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
  </SelectPrimitive.Item>
));
SelectItem.displayName = SelectPrimitive.Item.displayName;

export const SelectSeparator = forwardRef<
  ComponentRef<typeof SelectPrimitive.Separator>,
  ComponentPropsWithoutRef<typeof SelectPrimitive.Separator>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.Separator
    ref={ref}
    className={cn("-mx-1 my-1 h-px bg-[var(--ll-border-subtle)]", className)}
    {...props}
  />
));
SelectSeparator.displayName = SelectPrimitive.Separator.displayName;
