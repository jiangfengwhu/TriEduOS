"use client"

import * as React from "react"

import { useInkTextureSchedule, useIdleReady } from "@/lib/ink/react/idle"
import { svgPatternDefs, type PaperTileName } from "@/lib/ink/textures"

export const PAPER_DEF_TILES: readonly PaperTileName[] = ["fibre", "relief", "slip", "kraft", "cloud"]

export function PaperDefs({
  tiles = PAPER_DEF_TILES,
  defer = false,
}: {
  tiles?: readonly PaperTileName[]
  defer?: boolean
}) {
  const schedule = useInkTextureSchedule()
  const idleReady = useIdleReady(defer, !schedule.ready)
  const html = React.useMemo(() => (idleReady ? svgPatternDefs({ tiles }) : ""), [idleReady, tiles])
  if (!idleReady) return null
  return (
    <svg data-ll-paper-defs="" width={0} height={0} style={{ position: "absolute" }} aria-hidden="true" focusable="false">
      <defs dangerouslySetInnerHTML={{ __html: html }} />
    </svg>
  )
}

export function ensurePaperDefs(tiles: readonly PaperTileName[]): void {
  if (typeof document === "undefined") return
  const missing = tiles.filter((t) => !document.getElementById(`ll-tex-${t}-img`))
  if (!missing.length) return
  const holder = document.createElement("div")
  holder.innerHTML = `<svg data-ll-paper-defs="" width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><defs>${svgPatternDefs({ tiles: missing })}</defs></svg>`
  const svg = holder.firstElementChild
  if (svg) document.body.appendChild(svg)
}
