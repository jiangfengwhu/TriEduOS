"use client"

import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Tabs as TabsPrimitive } from "radix-ui"

import { useScrollCue } from "@/components/ui/scroll-cue-container"
import { useInk, useMergedRef } from "@/lib/ink/react"
import { tabsRecipe } from "@/lib/ink/recipes/tabs-ink"
import { cn } from "@/lib/utils"

const TabsContext = React.createContext<{ orientation: "horizontal" | "vertical"; variant: "default" | "line" }>({ orientation: "horizontal", variant: "default" })

const WIPE_WHEN_ACTIVE = "data-[state=active]:[&>svg_[data-part=swipe]]:animate-[ll-wipe_var(--ll-dur-sheet)_var(--ll-ease-out)_both]"

function Tabs({ className, orientation = "horizontal", ...props }: React.ComponentProps<typeof TabsPrimitive.Root>) {
  const ctx = React.useContext(TabsContext)
  const value = React.useMemo(() => ({ ...ctx, orientation }), [ctx, orientation])
  return (
    <TabsContext value={value}>
      <TabsPrimitive.Root
        data-slot="tabs"
        data-orientation={orientation}
        orientation={orientation}
        className={cn("group/tabs flex gap-3 data-[orientation=horizontal]:flex-col", className)}
        {...props}
      />
    </TabsContext>
  )
}

const tabsListVariants = cva(
  "group/tabs-list inline-flex w-fit max-w-full items-end justify-center text-muted-foreground aria-[orientation=horizontal]:min-h-10 aria-[orientation=horizontal]:h-auto aria-[orientation=horizontal]:justify-start aria-[orientation=horizontal]:overflow-x-auto aria-[orientation=horizontal]:overscroll-x-contain aria-[orientation=vertical]:h-fit aria-[orientation=vertical]:flex-col aria-[orientation=vertical]:items-stretch",
  {
    variants: {
      variant: {
        default: "gap-1",
        line: "gap-1",
      },
      layout: {
        scroll: "aria-[orientation=horizontal]:scroll-smooth",
        wrap: "aria-[orientation=horizontal]:flex-wrap aria-[orientation=horizontal]:overflow-x-visible",
      },
    },
    defaultVariants: {
      variant: "default",
      layout: "scroll",
    },
  }
)

function TabsList({ className, variant = "default", layout = "scroll", ref, ...props }: React.ComponentProps<typeof TabsPrimitive.List> & VariantProps<typeof tabsListVariants>) {
  const ctx = React.useContext(TabsContext)
  const value = React.useMemo(() => ({ ...ctx, variant: variant ?? "default" }), [ctx, variant])
  const enableScrollCue = (layout ?? "scroll") === "scroll" && ctx.orientation === "horizontal"
  const scrollCue = useScrollCue<HTMLDivElement>("horizontal", { enabled: enableScrollCue })
  const mergedRef = useMergedRef<HTMLDivElement>(scrollCue.ref, ref)
  return (
    <TabsContext value={value}>
      <TabsPrimitive.List
        ref={mergedRef}
        data-slot="tabs-list"
        data-variant={variant}
        data-layout={layout}
        {...scrollCue.scrollCueProps}
        className={cn(scrollCue.scrollCueProps.className, tabsListVariants({ variant, layout }), className)}
        {...props}
      />
    </TabsContext>
  )
}

function TabsTrigger({
  className,
  seed,
  disabled,
  ref,
  children,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger> & {
  seed?: string | number
}) {
  const { orientation, variant } = React.useContext(TabsContext)
  const forced = "data-focus-visible" in props || "data-hover" in props
  const { hostRef, hostProps, node } = useInk({
    recipe: tabsRecipe,
    params: { variant, orientation, disabled: !!disabled },
    kind: "tab",
    seed,
    still: true,
    layers: forced ? "all" : undefined,
  })
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      data-orientation={orientation}
      ref={useMergedRef<HTMLButtonElement>(hostRef, ref)}
      {...hostProps}
      disabled={disabled}
      className={cn(
        "relative isolate inline-flex min-h-9 h-9 min-w-0 flex-1 shrink-0 items-center justify-center gap-1.5 px-2.5 sm:px-4 font-hand text-[15px] font-bold whitespace-nowrap text-muted-foreground transition-[translate,color] duration-(--ll-dur-hover) ease-settle hover:text-foreground data-[state=active]:text-foreground disabled:pointer-events-none disabled:text-pencil-text compact:h-8 calm:h-7 calm:text-sm",
        "data-[orientation=horizontal]:pt-1 data-[orientation=vertical]:pt-0.5 data-[orientation=vertical]:w-full data-[orientation=vertical]:justify-start",
        variant === "default" && "data-[orientation=horizontal]:data-[state=active]:-translate-y-0.5 data-[orientation=vertical]:data-[state=active]:translate-x-0.5 data-[orientation=vertical]:rtl:data-[state=active]:-translate-x-0.5",
        "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not(.absolute):not([class*='size-'])]:size-4",
        WIPE_WHEN_ACTIVE,
        className
      )}
      {...props}
    >
      {node}
      {children}
    </TabsPrimitive.Trigger>
  )
}

function TabsContent({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn("flex-1 data-[state=active]:animate-in data-[state=active]:fade-in-0 data-[state=active]:duration-(--ll-dur-fade)", className)}
      {...props}
    />
  )
}

export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants }
