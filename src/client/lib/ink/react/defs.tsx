"use client"

/**
 * Adapted from kevintngo/looseleaf (MIT License)
 * Copyright (c) 2026 Looseleaf contributors
 * https://github.com/kevintngo/looseleaf
 */

import * as React from "react"

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? React.useLayoutEffect : React.useEffect

import type { GrainMaskKind, PaperTileName } from "@client/lib/ink/textures"

const DEFAULT_GRAINS: readonly GrainMaskKind[] = ["felt", "graphite", "waxy", "marker"]

type TexturesModule = typeof import("@client/lib/ink/textures")

let cachedTexturesMod: TexturesModule | null = null
let texturesModPromise: Promise<TexturesModule> | null = null

function loadTexturesModule(): Promise<TexturesModule> {
  if (cachedTexturesMod) return Promise.resolve(cachedTexturesMod)
  if (!texturesModPromise) {
    texturesModPromise = import("@client/lib/ink/textures").then((mod) => {
      cachedTexturesMod = mod
      return mod
    })
  }
  return texturesModPromise
}

export function InkDefs({
  kinds = DEFAULT_GRAINS,
  patterns,
}: {
  kinds?: readonly GrainMaskKind[]
  patterns?: boolean | readonly PaperTileName[]
}) {
  const token = React.useRef<object>({})
  const [hidden, setHidden] = React.useState(false)
  const [texturesMod, setTexturesMod] = React.useState<TexturesModule | null>(() => cachedTexturesMod)
  const tiles = patterns === true ? "all" : patterns ? patterns.join(",") : ""
  const html = React.useMemo(
    () => (texturesMod ? defsMarkup(texturesMod, kinds, tiles) : ""),
    [texturesMod, kinds, tiles],
  )

  React.useEffect(() => {
    if (texturesMod) return
    let active = true
    void loadTexturesModule().then((mod) => {
      if (active) setTexturesMod(mod)
    })
    return () => {
      active = false
    }
  }, [texturesMod])

  useIsomorphicLayoutEffect(() => {
    ensureInkFonts()
    const me = token.current
    const recheck = () => setHidden(first() !== me || hasInjected())
    instances.set(me, recheck)
    recheck()
    return () => {
      instances.delete(me)
      for (const other of instances.values()) queueMicrotask(other)
    }
  }, [])

  if (hidden) return null
  return (
    <svg data-ll-defs="" width={0} height={0} style={{ position: "absolute" }} aria-hidden="true" focusable="false">
      <defs dangerouslySetInnerHTML={{ __html: html }} />
    </svg>
  )
}

export function InkTiles({ tiles }: { tiles: readonly PaperTileName[] | true }) {
  const [texturesMod, setTexturesMod] = React.useState<TexturesModule | null>(() => cachedTexturesMod)

  React.useEffect(() => {
    if (texturesMod) return
    let active = true
    void loadTexturesModule().then((mod) => {
      if (active) setTexturesMod(mod)
    })
    return () => {
      active = false
    }
  }, [texturesMod])

  if (!texturesMod) return null
  const names = tiles === true ? (Object.keys(texturesMod.PAPER_TILES) as PaperTileName[]) : tiles
  return (
    <>
      {names.map((name) => (
        <style key={name} href={`ll-tex-${name}`} precedence="low">
          {tileCss(texturesMod, name)}
        </style>
      ))}
    </>
  )
}

const tileCssCache = new Map<PaperTileName, string>()
function tileCss(mod: TexturesModule, name: PaperTileName): string {
  let s = tileCssCache.get(name)
  if (s === undefined) tileCssCache.set(name, (s = mod.textureCssVars([name])))
  return s
}

const instances = new Map<object, () => void>()
const first = () => instances.keys().next().value

const hasInjected = () => document.querySelector('[data-ll-defs="injected"]') !== null

const markupCache = new Map<string, string>()
function defsMarkup(mod: TexturesModule, kinds: readonly GrainMaskKind[], tiles: string): string {
  const key = `${kinds.join(",")}|${tiles}`
  let s = markupCache.get(key)
  if (s === undefined) {
    s = mod.svgMaskDefs({ kinds })
    if (tiles) s += mod.svgPatternDefs(tiles === "all" ? {} : { tiles: tiles.split(",") as PaperTileName[] })
    markupCache.set(key, s)
  }
  return s
}

export const KEVIN_SANS_CSS = "https://kevintngo.github.io/looseleaf/fonts/kevin-sans.css"

export function ensureInkFonts(): void {
  if (typeof document === "undefined" || document.querySelector("[data-ll-fonts]")) return
  let present = false
  document.fonts?.forEach((face) => {
    if (face.family.replace(/["']/g, "").startsWith("Kevin Sans")) present = true
  })
  if (present) return
  const link = document.createElement("link")
  link.rel = "stylesheet"
  link.href = KEVIN_SANS_CSS
  link.setAttribute("data-ll-fonts", "")
  document.head.appendChild(link)
}

export function ensureInkDefs(): void {
  ensureInkFonts()
  if (typeof document === "undefined" || instances.size > 0) return
  if (document.querySelector("[data-ll-defs]") || document.getElementById("ll-felt-0")) return
  void loadTexturesModule().then((mod) => {
    if (instances.size > 0 || document.querySelector("[data-ll-defs]") || document.getElementById("ll-felt-0")) return
    const holder = document.createElement("div")
    holder.innerHTML = mod.inkDefsSvg({ kinds: DEFAULT_GRAINS })
    const svg = holder.firstElementChild
    if (!svg) return
    svg.setAttribute("data-ll-defs", "injected")
    document.body.appendChild(svg)
  })
}
