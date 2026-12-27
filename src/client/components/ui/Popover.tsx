import * as PopoverPrimitive from "@radix-ui/react-popover";
import { forwardRef, type ComponentPropsWithoutRef, type ComponentRef } from "react";
import { UiInkFrame } from "../../lib/ink/react/ui-ink-frame";
import type { UiFrameParams } from "../../lib/ink/recipes/ui-frame-ink";
import { cn } from "../../lib/utils";

const POPOVER_INK_PARAMS: UiFrameParams = { corner: 10, tone: "pencil", subtle: true };

export const Popover = PopoverPrimitive.Root;
export const PopoverTrigger = PopoverPrimitive.Trigger;
export const PopoverAnchor = PopoverPrimitive.Anchor;
export const PopoverClose = PopoverPrimitive.Close;

export const PopoverContent = forwardRef<
  ComponentRef<typeof PopoverPrimitive.Content>,
  ComponentPropsWithoutRef<typeof PopoverPrimitive.Content>
>(({ className, align = "center", sideOffset = 6, children, ...props }, ref) => (
  <PopoverPrimitive.Portal>
    <PopoverPrimitive.Content
      ref={ref}
      align={align}
      sideOffset={sideOffset}
      className={cn(
        "k12-elevated-surface ll-paper-slip k12-popover-enter k12-radix-popover relative z-[60] w-72 rounded-[var(--ll-radius-paper)] border border-[var(--ll-border-strong)] bg-[var(--ll-paper-elevated)] p-[var(--ll-space-card-pad)] text-[var(--ll-ink)] shadow-[var(--ll-shadow-slip)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] motion-reduce:animate-none",
        className,
      )}
      {...props}
    >
      <UiInkFrame params={POPOVER_INK_PARAMS} kind="popover" overlay />
      {children}
    </PopoverPrimitive.Content>
  </PopoverPrimitive.Portal>
));
PopoverContent.displayName = PopoverPrimitive.Content.displayName;
