"use client"

import * as React from "react"
import { Checkbox as CheckboxPrimitive } from "radix-ui"

import { useInk, useMergedRef } from "@/lib/ink/react"
import { checkboxRecipe } from "@/lib/ink/recipes/checkbox-ink"
import { REVEAL_DASH, REVEAL_WHEN_CHECKED, REVEAL_WHEN_INDETERMINATE, markTouched } from "@/lib/ink/recipes/draw-on-ink"
import { cn } from "@/lib/utils"

function Checkbox({
  className,
  seed,
  disabled,
  disableInk = false,
  ref,
  onClickCapture,
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive.Root> & {
  seed?: string | number
  disableInk?: boolean
}) {
  const invalid = props["aria-invalid"] === true || props["aria-invalid"] === "true"
  const forced = "data-focus-visible" in props
  const { hostRef, hostProps, node } = useInk({
    recipe: checkboxRecipe,
    params: { disabled: !!disabled, invalid },
    kind: "checkbox",
    seed,
    layers: forced ? "all" : undefined,
    enabled: !disableInk,
  })
  const mergedRef = useMergedRef<HTMLButtonElement>(hostRef, ref)
  const inkNode = disableInk ? null : node
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      ref={disableInk ? ref : mergedRef}
      {...(disableInk ? { "data-ink-disabled": "true" } : hostProps)}
      disabled={disabled}
      onClickCapture={(e) => {
        if (!disableInk) markTouched(e)
        onClickCapture?.(e)
      }}
      className={cn(
        "peer relative isolate size-4 shrink-0 after:absolute after:-inset-1.5 disabled:cursor-not-allowed",
        disableInk
          ? [
              "rounded-sm border bg-paper transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 disabled:opacity-50",
              invalid
                ? "border-red focus-visible:ring-red"
                : "border-line hover:border-ink-soft focus-visible:ring-ink-you",
              "data-[state=checked]:border-marker data-[state=checked]:bg-marker/90 data-[state=checked]:text-primary-foreground",
              "data-[state=indeterminate]:border-marker data-[state=indeterminate]:bg-marker/90 data-[state=indeterminate]:text-primary-foreground",
            ]
          : [
              REVEAL_DASH,
              REVEAL_WHEN_CHECKED,
              REVEAL_WHEN_INDETERMINATE,
              "group-hover/field:[&>svg_[data-layer=hover]]:visible group-hover/field:[&>svg_[data-layer=hover]]:opacity-100",
              "has-[+[data-slot=label]:hover]:[&>svg_[data-layer=hover]]:visible has-[+[data-slot=label]:hover]:[&>svg_[data-layer=hover]]:opacity-100",
              "has-[+input+[data-slot=label]:hover]:[&>svg_[data-layer=hover]]:visible has-[+input+[data-slot=label]:hover]:[&>svg_[data-layer=hover]]:opacity-100",
            ],
        className
      )}
      {...props}
    >
      {inkNode}
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className={cn(
          "pointer-events-none absolute inset-0 place-content-center leading-none font-bold",
          disableInk
            ? "grid text-xs data-[state=checked]:before:content-['✓'] data-[state=indeterminate]:before:content-['–']"
            : "hidden forced-colors:grid forced-colors:data-[state=checked]:before:content-['✓'] forced-colors:data-[state=indeterminate]:before:content-['–']"
        )}
      />
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox }
