"use client"

import * as React from "react"

import { GRAINS } from "@/lib/ink/builder"
import { useInkTextureSchedule, useIdleReady } from "@/lib/ink/react/idle"
import { PAPER_TILES, inkDefsSvg, svgMaskDefs, svgPatternDefs, textureCssVars, type GrainMaskKind, type PaperTileName } from "@/lib/ink/textures"

export const InkDefs = React.memo(function InkDefs({
  kinds = GRAINS,
  patterns,
  defer = false,
}: {
  kinds?: readonly GrainMaskKind[]
  patterns?: boolean | readonly PaperTileName[]
  defer?: boolean
}) {
  const schedule = useInkTextureSchedule()
  const idleReady = useIdleReady(defer, !schedule.ready)
  const token = React.useRef<object>({})
  const [hidden, setHidden] = React.useState(false)
  const tiles = patterns === true ? "all" : patterns ? patterns.join(",") : ""
  const html = React.useMemo(() => (idleReady ? defsMarkup(kinds, tiles) : ""), [idleReady, kinds, tiles])

  React.useLayoutEffect(() => {
    if (!idleReady) return
    ensureInkFonts()
    const me = token.current
    const recheck = () => setHidden(first() !== me || hasInjected())
    instances.set(me, recheck)
    recheck()
    return () => {
      instances.delete(me)
      for (const other of instances.values()) queueMicrotask(other)
    }
  }, [idleReady])

  if (!idleReady || hidden) return null
  return (
    <svg data-ll-defs="" width={0} height={0} style={{ position: "absolute" }} aria-hidden="true" focusable="false">
      <defs dangerouslySetInnerHTML={{ __html: html }} />
    </svg>
  )
})

export const InkTiles = React.memo(function InkTiles({
  tiles,
  defer = false,
  owner = false,
}: {
  tiles: readonly PaperTileName[] | true
  defer?: boolean
  /** 标记由 InkProvider 顶层统一注入，不受 managedAllTiles 去重跳过 */
  owner?: boolean
}) {
  const schedule = useInkTextureSchedule()
  const idleReady = useIdleReady(defer, !schedule.ready)
  if (!idleReady) return null
  if (!owner && schedule.managedAllTiles) return null
  const names = tiles === true ? ALL_PAPER_TILE_NAMES : tiles
  if (names.length === 0) return null
  const key = tiles === true ? "all" : names.join(",")
  return (
    <style href={tiles === true ? "ll-tex-all" : `ll-tex-${names.join("-")}`} precedence="low">
      {mergedTileCss(key, names)}
    </style>
  )
})

const ALL_PAPER_TILE_NAMES = Object.keys(PAPER_TILES) as PaperTileName[]
const tileCssCache = new Map<string, string>()
function mergedTileCss(key: string, names: readonly PaperTileName[]): string {
  let s = tileCssCache.get(key)
  if (s === undefined) {
    s = textureCssVars(names)
    tileCssCache.set(key, s)
  }
  return s
}

const instances = new Map<object, () => void>()
const first = () => instances.keys().next().value

const hasInjected = () => document.querySelector('[data-ll-defs="injected"]') !== null

const markupCache = new Map<string, string>()
function defsMarkup(kinds: readonly GrainMaskKind[], tiles: string): string {
  const key = `${kinds.join(",")}|${tiles}`
  let s = markupCache.get(key)
  if (s === undefined) {
    // 默认复用 objectBoundingBox 颗粒蒙版定义，避免大画布 userSpaceOnUse 光栅化阻塞主线程
    s = svgMaskDefs({ kinds })
    if (tiles) s += svgPatternDefs(tiles === "all" ? {} : { tiles: tiles.split(",") as PaperTileName[] })
    markupCache.set(key, s)
  }
  return s
}

export const KEVIN_SANS_CSS = "https://kevintngo.github.io/looseleaf/fonts/kevin-sans.css"

export function ensureInkFonts(): void {
  if (typeof document === "undefined" || typeof document.querySelector !== "function" || document.querySelector("[data-ll-fonts]")) return
  let present = false
  document.fonts?.forEach((face) => {
    if (face.family.replace(/["']/g, "").startsWith("Kevin Sans")) present = true
  })
  if (present) return
  // Fonts are locally bundled via src/client/styles/fonts.css; avoid blocking external CDN fetches
  // when local stylesheets are already loaded on the page.
  if (document.styleSheets && document.styleSheets.length > 0) return
  const link = document.createElement("link")
  link.rel = "stylesheet"
  link.href = KEVIN_SANS_CSS
  link.setAttribute("data-ll-fonts", "")
  document.head?.appendChild(link)
}

export function ensureInkDefs(): void {
  ensureInkFonts()
  if (
    typeof document === "undefined" ||
    instances.size > 0 ||
    typeof document.querySelector !== "function" ||
    typeof document.getElementById !== "function"
  ) {
    return
  }
  if (document.querySelector("[data-ll-defs]") || document.getElementById("ll-felt-0")) return
  const holder = document.createElement("div")
  holder.innerHTML = inkDefsSvg({ kinds: GRAINS })
  const svg = holder.firstElementChild
  if (!svg) return
  svg.setAttribute("data-ll-defs", "injected")
  document.body?.appendChild(svg)
}
