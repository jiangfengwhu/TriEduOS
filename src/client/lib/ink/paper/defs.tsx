"use client"

/**
 * Adapted from kevintngo/looseleaf (MIT License)
 * Copyright (c) 2026 Looseleaf contributors
 * https://github.com/kevintngo/looseleaf
 */

import * as React from "react"

import type { PaperTileName } from "@client/lib/ink/textures"

type TexturesModule = typeof import("@client/lib/ink/textures")
let cachedPaperTexturesMod: TexturesModule | null = null
let paperTexturesModPromise: Promise<TexturesModule> | null = null

function loadPaperTextures(): Promise<TexturesModule> {
  if (cachedPaperTexturesMod) return Promise.resolve(cachedPaperTexturesMod)
  if (!paperTexturesModPromise) {
    paperTexturesModPromise = import("@client/lib/ink/textures").then((mod) => {
      cachedPaperTexturesMod = mod
      return mod
    })
  }
  return paperTexturesModPromise
}

export const PAPER_DEF_TILES: readonly PaperTileName[] = ["fibre", "relief", "slip", "kraft", "cloud"]

export function PaperDefs({ tiles = PAPER_DEF_TILES }: { tiles?: readonly PaperTileName[] }) {
  const [mod, setMod] = React.useState<TexturesModule | null>(() => cachedPaperTexturesMod)
  React.useEffect(() => {
    if (mod) return
    let active = true
    void loadPaperTextures().then((m) => {
      if (active) setMod(m)
    })
    return () => {
      active = false
    }
  }, [mod])

  const html = React.useMemo(() => (mod ? mod.svgPatternDefs({ tiles }) : ""), [mod, tiles])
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
  void loadPaperTextures().then((mod) => {
    const stillMissing = tiles.filter((t) => !document.getElementById(`ll-tex-${t}-img`))
    if (!stillMissing.length) return
    const holder = document.createElement("div")
    holder.innerHTML = `<svg data-ll-paper-defs="" width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><defs>${mod.svgPatternDefs({ tiles: stillMissing })}</defs></svg>`
    const svg = holder.firstElementChild
    if (svg) document.body.appendChild(svg)
  })
}
