"use client"

import * as React from "react"

import { cn } from "@/lib/utils"
import { useEnsureInkDefs } from "@/lib/ink/react"
import { stampPresets } from "@/lib/ink/art/stickers/stamp-presets"
import { stamp } from "@/lib/ink/art/rubber-stamp"
import { memo } from "@/lib/ink/art-skeleton"
import type { StampGen, StickerDef } from "@/lib/ink/art/types"

const Stamp = React.memo(function Stamp({
  name,
  text,
  shape,
  ink,
  sub,
  ring,
  w,
  h,
  size,
  tilt,
  ghost,
  dashed,
  grain,
  seed,
  label,
  className,
  style,
  ...props
}: Omit<React.ComponentProps<"svg">, "name" | "children" | "viewBox"> & {
  name?: string
  text?: string
  shape?: StampGen["shape"]
  ink?: StampGen["ink"]
  sub?: string
  ring?: string
  w?: number
  h?: number
  size?: number
  tilt?: number
  ghost?: boolean
  dashed?: boolean
  grain?: boolean
  seed?: string | number
  label?: string
}) {
  useEnsureInkDefs()
  const preset = name ? ((stampPresets as Record<string, StickerDef>)[name] as StampGen | undefined) : undefined
  const p = preset && "gen" in preset && preset.gen === "stamp" ? preset : undefined
  const t = text ?? p?.text
  const sh = shape ?? p?.shape ?? "rect"
  const resolvedInk = ink ?? p?.ink
  const resolvedSub = sub ?? p?.sub
  const resolvedRing = ring ?? p?.ring
  const resolvedW = size ?? w ?? p?.w
  const resolvedH = size ?? h ?? p?.h
  const resolvedTilt = tilt ?? p?.tilt
  const resolvedGhost = ghost ?? p?.ghost
  const resolvedDashed = dashed ?? p?.dashed
  const resolvedStars = p?.stars
  const resolvedWear = p?.wear
  const resolvedSeed = seed ?? name ?? t

  const res = React.useMemo(() => {
    if (!t) return null
    const opts = {
      ink: resolvedInk,
      sub: resolvedSub,
      ring: resolvedRing,
      w: resolvedW,
      h: resolvedH,
      tilt: resolvedTilt,
      ghost: resolvedGhost,
      dashed: resolvedDashed,
      grain,
      stars: resolvedStars,
      wear: resolvedWear,
      seed: resolvedSeed,
    }
    return memo(`stamp|${t}|${sh}|${JSON.stringify(opts)}`, () => stamp(t, sh, opts))
  }, [
    t,
    sh,
    resolvedInk,
    resolvedSub,
    resolvedRing,
    resolvedW,
    resolvedH,
    resolvedTilt,
    resolvedGhost,
    resolvedDashed,
    grain,
    resolvedStars,
    resolvedWear,
    resolvedSeed,
  ])

  if (!t || !res) return null
  return (
    <svg
      data-slot="stamp"
      data-ink="stamp"
      data-stamp={name ?? t}
      role="img"
      aria-label={label ?? t}
      focusable="false"
      viewBox={`0 0 ${res.w} ${res.h}`}
      width={res.w}
      height={res.h}
      style={style}
      className={cn("pointer-events-none shrink-0 overflow-visible", className)}
      dangerouslySetInnerHTML={{ __html: res.svg }}
      {...props}
    />
  )
})

export { Stamp }
