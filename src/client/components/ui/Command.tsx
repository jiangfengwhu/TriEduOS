import { Command as CommandPrimitive } from "cmdk";
import { Search } from "lucide-react";
import {
  forwardRef,
  type ComponentPropsWithoutRef,
  type ComponentRef,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { UiInkFrame } from "../../lib/ink/react/ui-ink-frame";
import type { UiFrameParams } from "../../lib/ink/recipes/ui-frame-ink";
import { cn } from "../../lib/utils";
import { Dialog } from "./Dialog";

const COMMAND_INK_PARAMS: UiFrameParams = { corner: 12, tone: "pencil", subtle: true };

export const Command = forwardRef<
  ComponentRef<typeof CommandPrimitive>,
  ComponentPropsWithoutRef<typeof CommandPrimitive>
>(({ className, children, ...props }, ref) => (
  <CommandPrimitive
    ref={ref}
    className={cn(
      "relative flex h-full w-full flex-col overflow-hidden rounded-2xl bg-[var(--surface-elevated)] text-[var(--ink-primary)]",
      className,
    )}
    {...props}
  >
    <UiInkFrame params={COMMAND_INK_PARAMS} kind="command" overlay />
    {children}
  </CommandPrimitive>
));
Command.displayName = "Command";

export interface CommandDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ariaLabel?: string;
  children: ReactNode;
  className?: string;
}

export function CommandDialog({
  open,
  onOpenChange,
  ariaLabel = "Command Menu",
  children,
  className,
}: CommandDialogProps) {
  return (
    <Dialog
      open={open}
      onClose={() => onOpenChange(false)}
      ariaLabel={ariaLabel}
      zIndexClassName="z-[65]"
      maxWidthClassName="max-w-xl"
      backdropClassName="flex items-start justify-center bg-[rgb(var(--ll-shade)/0.42)] px-4 pt-[12vh] backdrop-blur-xs"
      panelClassName={cn(
        "k12-elevated-surface ll-paper-slip flex max-h-[72vh] w-full max-w-xl flex-col overflow-hidden rounded-[var(--ll-radius-paper)] border border-[var(--ll-border-strong)]",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)]",
        className,
      )}
    >
      <div aria-hidden="true" className="h-1 w-full bg-[var(--role-primary)]" />
      <Command className="[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-[var(--ink-muted)]">
        {children}
      </Command>
    </Dialog>
  );
}

export const CommandInput = forwardRef<
  ComponentRef<typeof CommandPrimitive.Input>,
  ComponentPropsWithoutRef<typeof CommandPrimitive.Input>
>(({ className, ...props }, ref) => (
  <div
    className="flex items-center gap-2.5 border-b border-[var(--surface-border)] px-4 transition-colors focus-within:border-[var(--surface-border-focus)]"
    cmdk-input-wrapper=""
  >
    <Search className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
    <CommandPrimitive.Input
      ref={ref}
      className={cn(
        "flex h-12 w-full bg-transparent text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  </div>
));
CommandInput.displayName = "CommandInput";

export const CommandList = forwardRef<
  ComponentRef<typeof CommandPrimitive.List>,
  ComponentPropsWithoutRef<typeof CommandPrimitive.List>
>(({ className, ...props }, ref) => (
  <CommandPrimitive.List
    ref={ref}
    className={cn(
      "k12-scroll-area ll-scroll-area max-h-[360px] overflow-y-auto overflow-x-hidden p-2 [[data-density=compact]_&]:p-1.5 [[data-density=calm]_&]:p-2.5",
      className,
    )}
    {...props}
  />
));
CommandList.displayName = "CommandList";

export const CommandEmpty = forwardRef<
  ComponentRef<typeof CommandPrimitive.Empty>,
  ComponentPropsWithoutRef<typeof CommandPrimitive.Empty>
>(({ className, ...props }, ref) => (
  <CommandPrimitive.Empty
    ref={ref}
    className={cn("py-8 text-center text-xs text-[var(--ll-ink-muted)]", className)}
    {...props}
  />
));
CommandEmpty.displayName = "CommandEmpty";

export const CommandGroup = forwardRef<
  ComponentRef<typeof CommandPrimitive.Group>,
  ComponentPropsWithoutRef<typeof CommandPrimitive.Group>
>(({ className, ...props }, ref) => (
  <CommandPrimitive.Group
    ref={ref}
    className={cn("overflow-hidden py-1 text-[var(--ll-ink)]", className)}
    {...props}
  />
));
CommandGroup.displayName = "CommandGroup";

export const CommandSeparator = forwardRef<
  ComponentRef<typeof CommandPrimitive.Separator>,
  ComponentPropsWithoutRef<typeof CommandPrimitive.Separator>
>(({ className, ...props }, ref) => (
  <CommandPrimitive.Separator
    ref={ref}
    className={cn("my-1.5 h-px bg-[var(--ll-border-light)]", className)}
    {...props}
  />
));
CommandSeparator.displayName = "CommandSeparator";

export const CommandItem = forwardRef<
  ComponentRef<typeof CommandPrimitive.Item>,
  ComponentPropsWithoutRef<typeof CommandPrimitive.Item>
>(({ className, ...props }, ref) => (
  <CommandPrimitive.Item
    ref={ref}
    className={cn(
      "relative flex cursor-pointer items-center justify-between gap-2.5 rounded-[var(--ll-radius-control)] px-3 py-2 text-xs font-medium text-[var(--ll-ink-soft)] transition-colors select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)]",
      "[[data-density=compact]_&]:px-2.5 [[data-density=compact]_&]:py-1.5 [[data-density=calm]_&]:px-3.5 [[data-density=calm]_&]:py-2.5",
      "data-[selected=true]:bg-[var(--ll-paper-2)] data-[selected=true]:text-[var(--ll-ink)]",
      "data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50",
      className,
    )}
    {...props}
  />
));
CommandItem.displayName = "CommandItem";

export function CommandShortcut({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <kbd
      className={cn(
        "ml-auto inline-flex items-center gap-0.5 rounded-[var(--ll-radius-control)] border border-[var(--ll-border-light)] bg-[var(--ll-paper-2)] px-1.5 py-0.5 font-mono text-xs font-medium text-[var(--ll-ink-muted)] tabular-nums",
        className,
      )}
      {...props}
    />
  );
}
