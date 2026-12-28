"use client"

import * as React from "react"

import { BlockSvg, MARK_WIPE, useMarkPhase } from "@/hooks/use-mark-ink"
import { useInkContext, useInkCore, useMergedRef } from "@/lib/ink/react"
import type { MarkPen, MarkWeight } from "@/lib/ink/recipes/text-marks-ink"
import { tallyBox, tallyRecipe } from "@/lib/ink/recipes/tally-ink"
import { cn } from "@/lib/utils"

const SIZES = { sm: 14, md: 22, lg: 34 } as const
const DEFAULT_MAX_COUNT = 20

function Tally({
  count,
  maxCount = DEFAULT_MAX_COUNT,
  size = "md",
  tone = "ink",
  weight = "regular",
  label,
  animate = false,
  show = true,
  delay,
  seed,
  className,
  style,
  ref,
  ...props
}: Omit<React.ComponentProps<"span">, "children"> & {
  count: number
  maxCount?: number
  size?: keyof typeof SIZES | number
  tone?: MarkPen
  weight?: MarkWeight
  label?: string
  animate?: boolean
  show?: boolean
  delay?: number
  seed?: string | number
}) {
  const raw = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0))
  const limit = Math.max(1, Math.min(99, Math.floor(Number.isFinite(maxCount) ? maxCount : DEFAULT_MAX_COUNT)))
  const n = Math.min(raw, limit)
  const overflow = Math.max(0, raw - n)
  const gh = typeof size === "number" ? size : SIZES[size]
  const box = tallyBox(n, gh)
  const { dir } = useInkContext()
  const { hostRef, hostProps, frame } = useInkCore({
    recipe: tallyRecipe,
    params: { count: n, gh, tone, weight, rtl: dir === "rtl" },
    size: [Math.max(4, box.w), box.h],
    seed,
  })
  const { phaseRef, phaseProps } = useMarkPhase({ animate, show })
  const mergedRef = useMergedRef<HTMLElement>(hostRef, phaseRef, ref as React.Ref<HTMLElement> | undefined)
  const inkBoxRef = useMergedRef<HTMLElement>(hostRef, phaseRef)
  const delayStyle = animate ? ({ "--ll-draw-delay": `${delay ?? 0}ms` } as React.CSSProperties) : undefined

  if (overflow > 0) {
    return (
      <span
        data-slot="tally"
        data-count={raw}
        data-rendered-count={n}
        data-overflow={overflow}
        role="img"
        aria-label={label ?? String(raw)}
        ref={ref}
        style={style}
        className={cn("inline-flex shrink-0 items-center gap-1 align-middle outline-none", className)}
        {...props}
      >
        <span
          ref={inkBoxRef}
          {...(show ? hostProps : {})}
          {...phaseProps}
          style={{ width: box.w, height: box.h, ...delayStyle }}
          className={cn("relative isolate inline-block shrink-0 align-middle", animate && MARK_WIPE)}
        >
          {show && frame ? <BlockSvg kind="tally" frame={frame} keep /> : null}
        </span>
        {show ? (
          <span
            data-slot="tally-overflow"
            aria-hidden="true"
            className="ll-num shrink-0 font-hand text-xs font-bold leading-none tabular-nums text-ink-muted"
          >
            +{overflow}
          </span>
        ) : null}
      </span>
    )
  }

  return (
    <span
      data-slot="tally"
      data-count={raw}
      role="img"
      aria-label={label ?? String(raw)}
      ref={mergedRef}
      {...(show ? hostProps : {})}
      {...phaseProps}
      style={{ width: box.w, height: box.h, ...delayStyle, ...style }}
      className={cn("relative isolate inline-block shrink-0 align-middle outline-none", animate && MARK_WIPE, className)}
      {...props}
    >
      {show && frame ? <BlockSvg kind="tally" frame={frame} keep /> : null}
    </span>
  )
}

export { Tally }
