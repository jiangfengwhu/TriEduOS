"use client"

/**
 * Adapted from kevintngo/looseleaf (MIT License)
 * Copyright (c) 2026 Looseleaf contributors
 * https://github.com/kevintngo/looseleaf
 */

import * as React from "react"

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? React.useLayoutEffect : React.useEffect

import type { Knobs } from "@client/lib/ink/builder"
import type { Tier } from "@client/lib/ink/types"
import type { PaperTileName } from "@client/lib/ink/textures"
import {
  InkContext,
  PROVIDER_DEFAULT_KNOBS as DEFAULT_KNOBS,
  resolveProviderKnobs as resolveKnobs,
  type InkContextValue,
  type InkScopeProps,
} from "@client/lib/ink/react/context"
import type { Density, Dir } from "@client/lib/ink/recipes"

type DefsModule = typeof import("@client/lib/ink/react/defs")
let cachedDefsMod: DefsModule | null = null
let defsModPromise: Promise<DefsModule> | null = null

function loadDefsModule(): Promise<DefsModule> {
  if (cachedDefsMod) return Promise.resolve(cachedDefsMod)
  if (!defsModPromise) {
    defsModPromise = import("@client/lib/ink/react/defs").then((m) => {
      cachedDefsMod = m
      return m
    })
  }
  return defsModPromise
}

function LazyInkDefsAndTiles({
  defs,
  patterns,
  textures,
}: {
  defs: boolean
  patterns?: boolean | readonly PaperTileName[]
  textures?: boolean | readonly PaperTileName[]
}) {
  const [mod, setMod] = React.useState<DefsModule | null>(() => cachedDefsMod)
  React.useEffect(() => {
    if (mod || (!defs && !textures)) return
    let active = true
    void loadDefsModule().then((m) => {
      if (active) setMod(m)
    })
    return () => {
      active = false
    }
  }, [mod, defs, textures])

  if (!mod) {
    return defs ? (
      <svg data-ll-defs="" width={0} height={0} style={{ position: "absolute" }} aria-hidden="true" focusable="false" />
    ) : null
  }
  return (
    <>
      {defs ? <mod.InkDefs patterns={patterns} /> : null}
      {textures ? <mod.InkTiles tiles={textures} /> : null}
    </>
  )
}

export interface InkProviderProps {
  tier?: Tier
  density?: Density
  motion?: "system" | "reduced"
  theme?: string
  dir?: Dir
  knobs?: Partial<Knobs>
  textures?: boolean | readonly PaperTileName[]
  defs?: boolean
  patterns?: boolean | readonly PaperTileName[]
  children?: React.ReactNode
}

const wrapperStyle: React.CSSProperties = { display: "contents" }

const num = (cs: CSSStyleDeclaration, name: string, fallback: number): number => {
  const v = Number.parseFloat(cs.getPropertyValue(name))
  return Number.isFinite(v) ? v : fallback
}

function readKnobs(el: Element): Knobs {
  const cs = getComputedStyle(el)
  return {
    wobble: num(cs, "--ll-wobble", 1),
    misreg: num(cs, "--ll-misreg-k", 1),
    bleed: num(cs, "--ll-bleed", 6) / 6,
    width: num(cs, "--ll-stroke-fine", 1.7) / 1.7,
  }
}

const sameKnobs = (a: Knobs, b: Knobs) => a.wobble === b.wobble && a.misreg === b.misreg && a.bleed === b.bleed && a.width === b.width

const ATTRS = ["data-theme", "data-density", "data-motion", "dir"]

export function InkProvider({ tier = "lo", density: densityProp, motion = "system", theme, dir: dirProp, knobs: knobsProp, textures = false, defs = true, patterns, children }: InkProviderProps) {
  const ref = React.useRef<HTMLDivElement>(null)
  const [css, setCss] = React.useState<Knobs>(DEFAULT_KNOBS)
  const [inheritedDensity, setInheritedDensity] = React.useState<Density>("comfortable")
  const [inheritedDir, setInheritedDir] = React.useState<Dir>("ltr")

  useIsomorphicLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const read = () => {
      const k = readKnobs(el)
      setCss((prev) => (sameKnobs(prev, k) ? prev : k))
      const d = el.parentElement?.closest("[data-density]")?.getAttribute("data-density")
      setInheritedDensity(d === "compact" || d === "calm" ? d : "comfortable")
      const r = el.parentElement?.closest("[dir]")?.getAttribute("dir") ?? el.ownerDocument.documentElement.getAttribute("dir")
      setInheritedDir(r === "rtl" ? "rtl" : "ltr")
    }
    read()
    if (typeof MutationObserver === "undefined") return
    const mo = new MutationObserver(read)
    mo.observe(el, { attributes: true, attributeFilter: ATTRS })
    mo.observe(el.ownerDocument.documentElement, { attributes: true, attributeFilter: ATTRS })
    return () => mo.disconnect()
  }, [theme, densityProp, motion])

  const density = densityProp ?? inheritedDensity
  const dir = dirProp ?? inheritedDir
  const outerScope = React.useContext(InkContext).scope
  const scope = React.useMemo<InkScopeProps>(() => {
    const own: InkScopeProps = {}
    if (densityProp) own["data-density"] = densityProp
    if (motion === "reduced") own["data-motion"] = "reduced"
    if (theme) own["data-theme"] = theme
    return { ...outerScope, ...own }
  }, [outerScope, densityProp, motion, theme])
  const knobsPropKey = knobsProp ? JSON.stringify(knobsProp) : ""
  const knobs = React.useMemo(
    () => resolveKnobs(knobsProp ? { ...css, ...knobsProp } : css, density),
    [css, density, knobsPropKey],
  )
  const value = React.useMemo<InkContextValue>(() => ({ tier, density, dir, motion, knobs, hasProvider: true, scope }), [tier, density, dir, motion, knobs, scope])

  return (
    <InkContext.Provider value={value}>
      <div ref={ref} data-ll-scope="" data-density={densityProp} data-motion={motion === "reduced" ? "reduced" : undefined} data-theme={theme} style={wrapperStyle}>
        <LazyInkDefsAndTiles defs={defs} patterns={patterns} textures={textures} />
        {children}
      </div>
    </InkContext.Provider>
  )
}
