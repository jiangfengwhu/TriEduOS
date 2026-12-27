import * as SwitchPrimitive from "@radix-ui/react-switch";
import { forwardRef, type ComponentPropsWithoutRef, type ComponentRef } from "react";
import { UiInkFrame } from "../../lib/ink/react/ui-ink-frame";
import type { UiFrameParams } from "../../lib/ink/recipes/ui-frame-ink";
import { cn } from "../../lib/utils";

const SWITCH_INK_PARAMS: UiFrameParams = { corner: 999, tone: "pencil", subtle: true };

export interface SwitchProps
  extends Omit<ComponentPropsWithoutRef<typeof SwitchPrimitive.Root>, "onChange"> {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  size?: "sm" | "md";
}

export const Switch = forwardRef<ComponentRef<typeof SwitchPrimitive.Root>, SwitchProps>(
  ({ checked, onCheckedChange, disabled = false, size = "md", className, ...props }, ref) => {
    const isSm = size === "sm";
    return (
      <SwitchPrimitive.Root
        ref={ref}
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        className={cn(
          "ll-pressable peer relative inline-flex shrink-0 cursor-pointer items-center rounded-full border transition-colors duration-150",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--ll-paper)]",
          "disabled:cursor-not-allowed disabled:opacity-50",
          isSm ? "h-4.5 w-8 p-0.5" : "h-5.5 w-9.5 p-0.5",
          "data-[state=checked]:border-[var(--role-primary-hover)] data-[state=checked]:bg-[var(--role-primary)]",
          "data-[state=unchecked]:border-[var(--ll-border-strong)] data-[state=unchecked]:bg-[var(--ll-paper-2)]",
          className,
        )}
        {...props}
      >
        <UiInkFrame params={SWITCH_INK_PARAMS} kind="switch" overlay />
        <SwitchPrimitive.Thumb
          className={cn(
            "pointer-events-none block rounded-full border border-[var(--ll-border)]/70 bg-[var(--ll-paper-elevated)] shadow-[var(--ll-shadow-hair)] ring-0 transition-transform duration-150 motion-reduce:transition-none",
            isSm ? "h-3.5 w-3.5" : "h-4 w-4",
            isSm
              ? "data-[state=checked]:translate-x-3.5 data-[state=unchecked]:translate-x-0"
              : "data-[state=checked]:translate-x-4 data-[state=unchecked]:translate-x-0",
          )}
        />
      </SwitchPrimitive.Root>
    );
  },
);

Switch.displayName = "Switch";
