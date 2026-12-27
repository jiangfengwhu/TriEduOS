import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { forwardRef, type ComponentPropsWithoutRef, type ComponentRef } from "react";
import { UiInkFrame } from "../../lib/ink/react/ui-ink-frame";
import type { UiFrameParams } from "../../lib/ink/recipes/ui-frame-ink";
import { cn } from "../../lib/utils";

const TOOLTIP_INK_PARAMS: UiFrameParams = { corner: 6, tone: "pencil", subtle: true };

export const TooltipProvider = TooltipPrimitive.Provider;
export const Tooltip = TooltipPrimitive.Root;
export const TooltipTrigger = TooltipPrimitive.Trigger;

export const TooltipContent = forwardRef<
  ComponentRef<typeof TooltipPrimitive.Content>,
  ComponentPropsWithoutRef<typeof TooltipPrimitive.Content>
>(({ className, sideOffset = 6, children, ...props }, ref) => (
  <TooltipPrimitive.Portal>
    <TooltipPrimitive.Content
      ref={ref}
      sideOffset={sideOffset}
      className={cn(
        "ll-paper-slip k12-radix-popover relative z-[80] overflow-hidden rounded-[var(--ll-radius-control)] border border-[var(--ll-border-strong)] bg-[var(--ll-paper-elevated)] px-2.5 py-1.5 compact:px-2 compact:py-1 calm:px-3 calm:py-2 text-xs font-medium text-[var(--ll-ink)] shadow-[var(--ll-shadow-slip)] motion-reduce:animate-none",
        className,
      )}
      {...props}
    >
      <UiInkFrame params={TOOLTIP_INK_PARAMS} kind="tooltip" overlay />
      {children}
    </TooltipPrimitive.Content>
  </TooltipPrimitive.Portal>
));
TooltipContent.displayName = TooltipPrimitive.Content.displayName;
