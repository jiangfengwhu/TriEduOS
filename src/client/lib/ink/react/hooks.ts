"use client"

import * as React from "react"

import type { Knobs } from "@/lib/ink/builder"
import { hashSeed } from "@/lib/ink/rng"
import type { Tier } from "@/lib/ink/types"
import { ensureInkDefs } from "@/lib/ink/react/defs"
import { inkFrame, type Frame } from "@/lib/ink/react/cache"
import { InkSvg } from "@/lib/ink/react/svg"
import {
  DEFAULT_KNOBS, bucketBox, stableStringify,
  type Box, type Density, type Dir, type InkLayerName, type Recipe,
} from "@/lib/ink/recipes"

export interface InkScopeProps {
  "data-density"?: Density
  "data-motion"?: "reduced"
  "data-theme"?: string
}

const NO_SCOPE: InkScopeProps = {}

export interface InkContextValue {
  tier: Tier
  density: Density
  dir: Dir
  motion: "system" | "reduced"
  knobs: Knobs
  hasProvider: boolean
  hasTextures: boolean
  scope?: InkScopeProps
}

export const DEFAULT_INK_CONTEXT: InkContextValue = {
  tier: "lo",
  density: "comfortable",
  dir: "ltr",
  motion: "system",
  knobs: DEFAULT_KNOBS,
  hasProvider: false,
  hasTextures: false,
}

export const InkContext = React.createContext<InkContextValue>(DEFAULT_INK_CONTEXT)

export const useInkContext = (): InkContextValue => React.useContext(InkContext)
export const useInkTier = (): Tier => React.useContext(InkContext).tier
export const useDensity = (): Density => React.useContext(InkContext).density
export const useInkKnobs = (): Knobs => React.useContext(InkContext).knobs

export const useInkScope = (): InkScopeProps => React.useContext(InkContext).scope ?? NO_SCOPE

export const INK_SEED_POOL_SIZE = 8

export function useInkSeed(seed?: string | number): string {
  const id = React.useId()
  if (seed !== undefined) return String(seed)
  return `pool-${hashSeed(id) % INK_SEED_POOL_SIZE}`
}

type AnyRef<T> = React.Ref<T> | undefined

export function mergeRefs<T>(...refs: AnyRef<T>[]): React.RefCallback<T> {
  return (node) => {
    const cleanups: Array<() => void> = []
    for (const ref of refs) {
      if (typeof ref === "function") {
        const c = ref(node)
        cleanups.push(typeof c === "function" ? (c as () => void) : () => ref(null))
      } else if (ref) {
        ;(ref as React.RefObject<T | null>).current = node
        cleanups.push(() => {
          ;(ref as React.RefObject<T | null>).current = null
        })
      }
    }
    return () => {
      for (const c of cleanups) c()
    }
  }
}

export function useMergedRef<T>(...refs: AnyRef<T>[]): React.RefCallback<T> {
  return React.useCallback(mergeRefs(...refs), refs)
}

export const INK_FLUSH_FRAME_BUDGET_MS = 7
export const INK_FLUSH_MAX_ITEMS_PER_FRAME = 12

type SizeCallback = (w: number, h: number) => void
type FlushCandidate = {
  el: Element
  cbs: Set<SizeCallback>
  w: number
  h: number
  priority: number
  order: number
  source: "read" | "resize"
}

let sharedObserver: ResizeObserver | null = null
const watchers = new WeakMap<Element, Set<SizeCallback>>()
const pendingReads = new Map<Element, Set<SizeCallback>>()
const pendingResizes = new Map<Element, [number, number]>()
let flushRafId: number | null = null

function nowMs(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now()
  }
  return Date.now()
}

function readViewportPriority(el: Element): number {
  if (typeof window === "undefined" || typeof el.getBoundingClientRect !== "function") {
    return 1
  }
  const vh = window.innerHeight || 0
  const vw = window.innerWidth || 0
  if (vh <= 0 || vw <= 0) return 1
  const rect = el.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0 && rect.top === 0 && rect.left === 0) {
    return 1
  }
  if (rect.bottom > 0 && rect.top < vh && rect.right > 0 && rect.left < vw) {
    return 0
  }
  if (rect.bottom > -vh && rect.top < vh * 2) {
    return 1
  }
  return 2
}

function readSize(el: Element): [number, number] {
  const h = el as HTMLElement
  if (typeof h.offsetWidth === "number") return [h.offsetWidth, h.offsetHeight]
  if (typeof el.getBoundingClientRect !== "function") return [0, 0]
  const r = el.getBoundingClientRect()
  return [r.width, r.height]
}

function entrySize(entry: ResizeObserverEntry): [number, number] {
  const borderBox = entry.borderBoxSize
  if (borderBox && borderBox.length > 0) {
    const first = borderBox[0]
    if (first && first.inlineSize > 0 && first.blockSize > 0) {
      return [first.inlineSize, first.blockSize]
    }
  }
  const rect = entry.contentRect
  if (rect && rect.width > 0 && rect.height > 0) {
    return [rect.width, rect.height]
  }
  return readSize(entry.target)
}

function flushMeasurements(): void {
  flushRafId = null
  const frameStart = nowMs()
  const hasRaf = typeof requestAnimationFrame === "function"

  // Phase 1 (READ ONLY): 集中读取待测元素尺寸与视口优先级，清理已卸载或零尺寸节点
  const candidates: FlushCandidate[] = []
  let order = 0

  if (pendingReads.size > 0) {
    for (const [el, cbs] of Array.from(pendingReads.entries())) {
      if (!el.isConnected || cbs.size === 0) {
        pendingReads.delete(el)
        continue
      }
      const [w, h] = readSize(el)
      if (w > 0 && h > 0) {
        candidates.push({
          el,
          cbs,
          w,
          h,
          priority: readViewportPriority(el),
          order: order++,
          source: "read",
        })
      } else {
        // 零尺寸（如隐藏容器）移除初始读取队列，后续由 ResizeObserver 在可见时补发
        pendingReads.delete(el)
      }
    }
  }

  if (pendingResizes.size > 0) {
    for (const [el, [w, h]] of Array.from(pendingResizes.entries())) {
      const cbs = watchers.get(el)
      if (!cbs || cbs.size === 0 || !el.isConnected || !(w > 0 && h > 0)) {
        pendingResizes.delete(el)
        continue
      }
      candidates.push({
        el,
        cbs,
        w,
        h,
        priority: readViewportPriority(el),
        order: order++,
        source: "resize",
      })
    }
  }

  if (candidates.length > 1) {
    candidates.sort((a, b) => a.priority - b.priority || a.order - b.order)
  }

  // Phase 2 (WRITE / STATE): 按视口优先级在单帧时间片与批量上限内分批派发，剩余留待下一 rAF
  let dispatched = 0
  for (const item of candidates) {
    if (
      hasRaf &&
      dispatched > 0 &&
      (dispatched >= INK_FLUSH_MAX_ITEMS_PER_FRAME ||
        nowMs() - frameStart >= INK_FLUSH_FRAME_BUDGET_MS)
    ) {
      break
    }

    if (item.source === "read") {
      if (pendingReads.get(item.el) !== item.cbs) continue
      pendingReads.delete(item.el)
    } else {
      if (!pendingResizes.has(item.el)) continue
      pendingResizes.delete(item.el)
    }

    if (!item.el.isConnected) continue
    const snapshotCbs = Array.from(item.cbs)
    for (const cb of snapshotCbs) {
      cb(item.w, item.h)
    }
    dispatched += 1
  }

  if (hasRaf && (pendingReads.size > 0 || pendingResizes.size > 0)) {
    scheduleFlush()
  }
}

function scheduleFlush(): void {
  if (flushRafId !== null) return
  if (typeof requestAnimationFrame === "function") {
    flushRafId = requestAnimationFrame(flushMeasurements)
  } else {
    flushMeasurements()
  }
}

function observe(el: Element, cb: SizeCallback): () => void {
  if (typeof ResizeObserver === "undefined") return () => {}
  sharedObserver ??= new ResizeObserver((entries) => {
    for (const e of entries) {
      if (!watchers.has(e.target)) continue
      pendingResizes.set(e.target, entrySize(e))
    }
    if (pendingResizes.size > 0) scheduleFlush()
  })
  let set = watchers.get(el)
  if (!set) {
    watchers.set(el, (set = new Set()))
    sharedObserver.observe(el)
  }
  set.add(cb)
  return () => {
    set.delete(cb)
    if (!set.size) {
      watchers.delete(el)
      pendingResizes.delete(el)
      sharedObserver?.unobserve(el)
    }
  }
}

function scheduleInitialRead(el: Element, cb: SizeCallback): () => void {
  if (typeof requestAnimationFrame !== "function") {
    const [w, h] = readSize(el)
    if (w > 0 && h > 0) cb(w, h)
    return () => {}
  }
  let set = pendingReads.get(el)
  if (!set) {
    pendingReads.set(el, (set = new Set()))
  }
  set.add(cb)
  scheduleFlush()
  return () => {
    set.delete(cb)
    if (!set.size) pendingReads.delete(el)
  }
}

export function useInkBox(o: { size?: readonly [number, number]; enabled?: boolean } = {}): { ref: React.RefCallback<Element>; box: Box | null } {
  const enabled = o.enabled ?? true
  const [box, setBox] = React.useState<Box | null>(() => (enabled && o.size ? bucketBox(o.size[0], o.size[1]) : null))
  const ref = React.useCallback(
    (el: Element | null) => {
      if (!enabled || !el) return
      const applySize: SizeCallback = (w, h) => {
        if (!(w > 0 && h > 0)) return
        const b = bucketBox(w, h)
        setBox((prev) => (prev && prev.w === b.w && prev.h === b.h ? prev : b))
      }
      const cancelInitial = scheduleInitialRead(el, applySize)
      const stopObserve = observe(el, applySize)
      return () => {
        cancelInitial()
        stopObserve()
      }
    },
    [enabled],
  )
  return { ref, box: enabled ? box : null }
}

export interface UseInkOptions<P> {
  recipe: Recipe<P>
  params: P
  kind?: string
  pad?: number
  size?: readonly [number, number]
  tier?: Tier
  layers?: "lazy" | "all" | readonly InkLayerName[]
  seed?: string | number
  still?: boolean
  /** 是否启用手绘测量与渲染，默认 true；设为 false 时跳过观察器、事件监听与帧计算 */
  enabled?: boolean
}

export interface InkHostProps {
  "data-ink-host": ""
  "data-ink-ready"?: ""
  "data-ink-focus-layer"?: ""
  "data-ink-interactive"?: ""
}

export interface UseInkCore {
  hostRef: React.RefCallback<HTMLElement>
  hostProps: InkHostProps
  frame: Frame | null
  box: Box | null
  seed: string
  still: boolean
}

const EMPTY: readonly InkLayerName[] = []
const HOST_PROPS_IDLE: InkHostProps = { "data-ink-host": "" }
const HOST_PROPS_READY: InkHostProps = { "data-ink-host": "", "data-ink-ready": "" }
const HOST_PROPS_READY_FOCUS: InkHostProps = {
  "data-ink-host": "",
  "data-ink-ready": "",
  "data-ink-focus-layer": "",
}
const HOST_PROPS_READY_INTERACTIVE: InkHostProps = {
  "data-ink-host": "",
  "data-ink-ready": "",
  "data-ink-interactive": "",
}
const HOST_PROPS_READY_FOCUS_INTERACTIVE: InkHostProps = {
  "data-ink-host": "",
  "data-ink-ready": "",
  "data-ink-focus-layer": "",
  "data-ink-interactive": "",
}

const TRIGGERS: Partial<Record<InkLayerName, readonly string[]>> = {
  focus: ["focusin"],
  hover: ["pointerenter"],
  pressed: ["pointerdown", "keydown"],
}

function focusVisible(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true
  try {
    return target.matches(":focus-visible")
  } catch {
    return true
  }
}

function detectDir(el: Element): Dir | null {
  const d =
    (typeof el.closest === "function" ? el.closest("[dir]")?.getAttribute("dir") : null) ??
    el.ownerDocument?.documentElement?.getAttribute?.("dir")
  return d === "rtl" || d === "ltr" ? d : null
}

export function useInkCore<P>(o: UseInkOptions<P>): UseInkCore {
  const enabled = o.enabled ?? true
  const ctx = useInkContext()
  const seed = useInkSeed(o.seed)
  const tier = o.tier ?? ctx.tier
  const { recipe } = o
  const { ref: boxRef, box } = useInkBox({ size: o.size, enabled })
  const [lazyOn, setLazyOn] = React.useState<readonly InkLayerName[]>(EMPTY)
  const [seen, setSeen] = React.useState<{ dir: Dir; under: Dir } | null>(null)
  const dir = seen && (!ctx.hasProvider || seen.under === ctx.dir) ? seen.dir : ctx.dir

  const want = React.useCallback((layer: InkLayerName) => setLazyOn((cur) => (cur.includes(layer) ? cur : [...cur, layer])), [])
  const lazyDecl = recipe.lazy

  const hostRef = React.useCallback(
    (el: HTMLElement | null) => {
      if (!enabled || !el) return
      const stopBox = boxRef(el)
      const cleanups: Array<() => void> = []
      if (typeof stopBox === "function") cleanups.push(stopBox)
      const d = detectDir(el)
      if (d && d !== ctx.dir) {
        setSeen((prev) => (prev && prev.dir === d && prev.under === ctx.dir ? prev : { dir: d, under: ctx.dir }))
      }
      for (const layer of lazyDecl) {
        for (const type of TRIGGERS[layer] ?? []) {
          const on = (e: Event) => {
            if (layer === "focus" && !focusVisible(e.target)) return
            if (e.type === "keydown" && (e as KeyboardEvent).key !== "Enter" && (e as KeyboardEvent).key !== " ") return
            want(layer)
          }
          el.addEventListener(type, on, { passive: true })
          cleanups.push(() => el.removeEventListener(type, on))
        }
      }
      if (
        lazyDecl.includes("focus") &&
        typeof el.contains === "function" &&
        el.contains(el.ownerDocument?.activeElement ?? null) &&
        focusVisible(el.ownerDocument?.activeElement ?? null)
      ) {
        want("focus")
      }
      if (!ctx.hasProvider) ensureInkDefs()
      return () => {
        for (const c of cleanups) c()
      }
    },
    [enabled, boxRef, lazyDecl, want, ctx.hasProvider, ctx.dir],
  )

  const eager: readonly InkLayerName[] = !enabled
    ? EMPTY
    : o.layers === "all" || (o.layers === undefined && tier === "hi")
      ? lazyDecl
      : Array.isArray(o.layers)
        ? (o.layers as readonly InkLayerName[])
        : EMPTY
  const lazyKey = enabled ? [...new Set([...eager, ...lazyOn])].sort().join(",") : ""
  const paramsKey = enabled ? stableStringify(o.params) : ""
  const frame = React.useMemo(
    () =>
      enabled && box
        ? inkFrame(recipe, {
            box, params: o.params, seed, tier, density: ctx.density, dir, knobs: ctx.knobs, pad: o.pad, paramsKey,
            lazy: lazyKey ? (lazyKey.split(",") as InkLayerName[]) : undefined,
          })
        : null,
    [enabled, recipe, box, seed, tier, ctx.density, dir, ctx.knobs, o.pad, paramsKey, lazyKey],
  )
  const still = o.still ?? (ctx.density === "calm" || ctx.motion === "reduced")
  const hasFocusLayer = Boolean(frame && frame.layers.includes("focus"))
  const interactive = Boolean(
    frame &&
      !still &&
      (recipe.lazy.length > 0 || frame.layers.some((l) => l !== "rest")),
  )
  const hostProps: InkHostProps = frame
    ? hasFocusLayer
      ? interactive
        ? HOST_PROPS_READY_FOCUS_INTERACTIVE
        : HOST_PROPS_READY_FOCUS
      : interactive
        ? HOST_PROPS_READY_INTERACTIVE
        : HOST_PROPS_READY
    : HOST_PROPS_IDLE
  return { hostRef, hostProps, frame, box, seed, still }
}

export interface UseInkResult {
  hostRef: React.RefCallback<HTMLElement>
  hostProps: InkHostProps
  node: React.ReactElement | null
  box: Box | null
  seed: string
}

export function useInk<P>(o: UseInkOptions<P>): UseInkResult {
  const { hostRef, hostProps, frame, box, seed, still } = useInkCore(o)
  const node = frame ? React.createElement(InkSvg, { key: "ink", kind: o.kind ?? o.recipe.kind, frame, still }) : null
  return { hostRef, hostProps, node, box, seed }
}
