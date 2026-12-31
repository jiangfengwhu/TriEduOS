"use client"

import * as React from "react"
import { Command as CommandPrimitive, useCommandState } from "cmdk"

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Icon } from "@/components/ui/icon"
import { Paper, type PaperProps } from "@/components/ui/paper"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import { useI18n } from "@/i18n/context"
import { useInk, useMergedRef } from "@/lib/ink/react"
import { commandInputRecipe } from "@/lib/ink/recipes/command-ink"
import { cn } from "@/lib/utils"

const LazyMascot = React.lazy(() =>
  import("@/components/ui/mascot").then((m) => ({ default: m.Mascot })),
)

type CommandSheet = Pick<PaperProps, "stock" | "edge" | "tilt" | "tape" | "tapeKind" | "shadow" | "seed">

const NESTED =
  "[[data-slot=popover-content]_&]:before:hidden [[data-slot=dialog-content]_&]:before:hidden [[data-slot=sheet-content]_&]:before:hidden [[data-slot=drawer-content]_&]:before:hidden [[data-slot=hover-card-content]_&]:before:hidden [[data-slot=select-content]_&]:before:hidden [[data-slot=card]_&]:before:hidden [[data-slot=dropdown-menu-content]_&]:before:hidden [[data-slot=dropdown-menu-sub-content]_&]:before:hidden [[data-slot=context-menu-content]_&]:before:hidden [[data-slot=context-menu-sub-content]_&]:before:hidden [[data-slot=menubar-content]_&]:before:hidden [[data-slot=menubar-sub-content]_&]:before:hidden"

function Command({
  className,
  sheet = true,
  children,
  ...props
}: React.ComponentProps<typeof CommandPrimitive> & {
  sheet?: boolean | CommandSheet
}) {
  const paper: CommandSheet = typeof sheet === "object" ? sheet : {}
  return (
    <CommandPrimitive data-slot="command" className={cn("flex h-full w-full flex-col text-popover-foreground", className)} {...props}>
      {sheet ? (
        <Paper data-slot="command-sheet" stock="slip" edge="cut" tilt={false} rules="none" shadow="lift" {...paper} className={cn("flex h-full w-full flex-col", NESTED)}>
          {children}
        </Paper>
      ) : (
        children
      )}
    </CommandPrimitive>
  )
}

function CommandDialog({
  title = "Command Palette",
  description = "Search for a command to run...",
  children,
  className,
  showCloseButton = true,
  stock = "paper",
  edge = "cut",
  tape = false,
  tilt = false,
  seed,
  commandProps,
  ...props
}: React.ComponentProps<typeof Dialog> &
  Pick<PaperProps, "stock" | "edge" | "tape" | "tilt" | "seed"> & {
    title?: string
    description?: string
    className?: string
    showCloseButton?: boolean
    commandProps?: Omit<React.ComponentProps<typeof Command>, "children">
  }) {
  const opener = React.useRef<Element | null>(null)
  return (
    <Dialog {...props}>
      <DialogContent
        stock={stock}
        edge={edge}
        tape={tape}
        tilt={tilt}
        rules="none"
        seed={seed}
        showCloseButton={showCloseButton}
        overlayClassName="z-[1050] bg-black/60 duration-100 dark:bg-black/80"
        onOpenAutoFocus={() => {
          opener.current = document.activeElement
        }}
        onCloseAutoFocus={() => {
          const el = opener.current
          opener.current = null
          const active = document.activeElement
          const moved = active !== null && active !== document.body && active !== el
          if (!moved && el instanceof HTMLElement && el !== document.body && el.isConnected) el.focus({ preventScroll: true })
        }}
        className={cn(
          "relative z-10 mt-[12dvh] mb-auto h-auto max-h-[82dvh] max-w-lg grid-cols-1 gap-0 overflow-hidden rounded-md border border-line bg-paper p-3 text-foreground opacity-100 shadow-2xl duration-100 compact:p-2.5 calm:p-2 dark:border-line/90 dark:bg-paper dark:shadow-[0_24px_64px_rgba(0,0,0,0.78)]",
          "max-sm:mx-3 max-sm:mt-[8dvh] max-sm:mb-auto max-sm:w-[calc(100%-1.5rem)] max-sm:max-w-lg max-sm:pb-3 max-sm:data-[state=open]:slide-in-from-bottom-0 max-sm:data-[state=closed]:slide-out-to-bottom-0",
          className
        )}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <Command sheet={false} {...commandProps} className={cn("h-auto max-h-full min-w-0 overflow-hidden bg-paper text-foreground", commandProps?.className)}>
          {children}
        </Command>
      </DialogContent>
    </Dialog>
  )
}

function formatLocalizedCommandResults(locale: string, count: number): string {
  if (locale === "en") {
    return count === 0 ? "No results" : count === 1 ? "1 result" : `${count} results`
  }
  return count === 0 ? "未找到匹配的本地命令或记录" : `找到 ${count} 条匹配结果`
}

function ResultsAnnouncer({ label }: { label?: (count: number) => string }) {
  const { locale } = useI18n()
  const search = useCommandState((s) => s.search) as string
  const count = useCommandState((s) => s.filtered.count) as number
  const resolveLabel = label ?? ((n: number) => formatLocalizedCommandResults(locale, n))
  return (
    <span role="status" aria-live="polite" className="sr-only">
      {search ? resolveLabel(count) : ""}
    </span>
  )
}

function useFreshActiveDescendant(input: React.RefObject<HTMLInputElement | null>) {
  const value = useCommandState((s) => s.value) as string
  const count = useCommandState((s) => s.filtered.count) as number
  const recorded = useCommandState((s) => s.selectedItemId) as string | undefined
  const listRef = React.useRef<HTMLElement | null>(null)

  React.useEffect(() => {
    const el = input.current
    if (!el) return

    if (count === 0) {
      if (el.hasAttribute("aria-activedescendant")) {
        el.removeAttribute("aria-activedescendant")
      }
      return
    }

    if (recorded) {
      const recordedEl = el.ownerDocument.getElementById(recorded)
      if (recordedEl?.getAttribute("aria-selected") === "true") {
        if (el.getAttribute("aria-activedescendant") !== recorded) {
          el.setAttribute("aria-activedescendant", recorded)
        }
        return
      }
    }

    const rafId = window.requestAnimationFrame(() => {
      const currentInput = input.current
      if (!currentInput) return
      const controlsId = currentInput.getAttribute("aria-controls")
      if (!controlsId) return
      if (!listRef.current || !listRef.current.isConnected || listRef.current.id !== controlsId) {
        listRef.current = currentInput.ownerDocument.getElementById(controlsId)
      }
      const row = listRef.current?.querySelector<HTMLElement>('[cmdk-item][aria-selected="true"]')
      if (row?.id) {
        if (currentInput.getAttribute("aria-activedescendant") !== row.id) {
          currentInput.setAttribute("aria-activedescendant", row.id)
        }
      } else if (currentInput.hasAttribute("aria-activedescendant")) {
        currentInput.removeAttribute("aria-activedescendant")
      }
    })

    return () => window.cancelAnimationFrame(rafId)
  }, [input, value, count, recorded])
}

function ActiveDescendant({ input }: { input: React.RefObject<HTMLInputElement | null> }) {
  useFreshActiveDescendant(input)
  return null
}

function CommandInput({
  className,
  wrapperClassName,
  seed,
  resultsLabel,
  ref,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Input> & { wrapperClassName?: string; seed?: string | number; resultsLabel?: (count: number) => string }) {
  const { hostRef, hostProps, node } = useInk({ recipe: commandInputRecipe, params: {}, kind: "rule", seed, still: true })
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  return (
    <div
      data-slot="command-input-wrapper"
      data-ink-focus="within"
      ref={hostRef}
      {...hostProps}
      className={cn(
        "relative isolate flex h-12 min-w-0 items-center gap-2 px-3 text-(--ll-input-ink) group-has-[[data-part=x]]/dialog:pe-12 compact:h-10 calm:h-9",
        wrapperClassName
      )}
    >
      {node}
      <Icon name="search" size={18} className="shrink-0 text-ink-soft" />
      <CommandPrimitive.Input
        data-slot="command-input"
        ref={useMergedRef<HTMLInputElement>(inputRef, ref)}
        className={cn(
          "flex h-10 min-w-0 w-full bg-transparent py-3 font-hand text-base caret-(--ll-caret) outline-hidden placeholder:text-(--ll-placeholder) disabled:cursor-not-allowed disabled:text-pencil-text calm:text-[15px]",
          className
        )}
        {...props}
      />
      <ActiveDescendant input={inputRef} />
      <ResultsAnnouncer label={resultsLabel} />
    </div>
  )
}

function CommandList({ className, ref, ...props }: React.ComponentProps<typeof CommandPrimitive.List>) {
  return (
    <div className="relative">
      <CommandPrimitive.List
        data-slot="command-list"
        ref={ref}
        className={cn(
          "max-h-[min(60dvh,420px)] scroll-py-1 overflow-x-hidden overflow-y-auto overscroll-contain p-1 pb-5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          className
        )}
        {...props}
      />
      <div
        aria-hidden="true"
        data-slot="command-list-fade"
        className="ll-command-scroll-fade pointer-events-none absolute inset-x-0 bottom-0 h-5"
      />
    </div>
  )
}

function CommandEmpty({ className, children, mascot = true, ...props }: React.ComponentProps<typeof CommandPrimitive.Empty> & { mascot?: boolean }) {
  const { locale } = useI18n()
  const fallbackEmptyText = locale === "en" ? "No results" : "未找到匹配的本地命令或记录"
  return (
    <CommandPrimitive.Empty data-slot="command-empty" className={cn("grid justify-items-center gap-1 px-4 py-5 text-center font-script text-xl leading-tight text-ink-muted", className)} {...props}>
      {mascot ? (
        <React.Suspense fallback={<div className="size-16" aria-hidden="true" />}>
          <LazyMascot pose="search" size={64} />
        </React.Suspense>
      ) : null}
      <span>{children ?? fallbackEmptyText}</span>
    </CommandPrimitive.Empty>
  )
}

function CommandLoading({ className, children, ...props }: React.ComponentProps<typeof CommandPrimitive.Loading>) {
  return (
    <CommandPrimitive.Loading data-slot="command-loading" className={cn("flex items-center justify-center gap-2 px-4 py-4 font-hand text-sm text-ink-muted", className)} {...props}>
      <Spinner variant="loops" size={14} />
      <span>{children}</span>
    </CommandPrimitive.Loading>
  )
}

function CommandGroup({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.Group>) {
  return (
    <CommandPrimitive.Group
      data-slot="command-group"
      className={cn(
        "p-1 text-foreground [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:font-type [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-ink-muted",
        className
      )}
      {...props}
    />
  )
}

function CommandSeparator({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.Separator>) {
  return (
    <CommandPrimitive.Separator asChild {...props}>
      <Separator
        role="none"
        disableInk
        data-slot="command-separator"
        className={cn("pointer-events-none -mx-1 my-1 w-auto", className)}
      />
    </CommandPrimitive.Separator>
  )
}

function CommandItem({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.Item>) {
  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      className={cn(
        "relative flex min-h-9 cursor-default items-center gap-2 px-2 py-1.5 font-hand text-base outline-hidden select-none compact:min-h-8 calm:min-h-7 calm:py-1 calm:text-[15px]",
        "data-[selected=true]:ll-swipe data-[disabled=true]:pointer-events-none data-[disabled=true]:text-pencil-text",
        "forced-colors:data-[selected=true]:bg-[color:Highlight]! forced-colors:data-[selected=true]:text-[color:HighlightText]! forced-colors:data-[selected=true]:[&_svg]:text-[color:HighlightText]!",
        "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not(.absolute):not([class*='size-'])]:size-4 [&_svg:not(.absolute):not([class*='text-'])]:text-ink-soft",
        className
      )}
      {...props}
    />
  )
}

function CommandShortcut({ className, children, ...props }: React.ComponentProps<"span">) {
  return (
    <span data-slot="command-shortcut" className={cn("ms-auto inline-flex items-center gap-1 text-xs text-muted-foreground", className)} {...props}>
      {typeof children === "string" ? (
        <kbd
          data-slot="kbd"
          data-ink-disabled="true"
          className="inline-flex h-5 w-fit min-w-5 items-center justify-center rounded border border-pencil-mark/50 bg-paper-shade/80 px-1.5 font-hand text-xs leading-none font-normal whitespace-nowrap text-muted-foreground shadow-[0_1px_0_var(--ll-pencil-mark)] select-none"
        >
          {children}
        </kbd>
      ) : (
        children
      )}
    </span>
  )
}

export { Command, CommandDialog, CommandInput, CommandList, CommandEmpty, CommandLoading, CommandGroup, CommandItem, CommandShortcut, CommandSeparator, useCommandState, useFreshActiveDescendant }
