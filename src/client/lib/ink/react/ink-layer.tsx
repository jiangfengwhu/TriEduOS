"use client"

import * as React from "react"

import { useInkCore, type UseInkOptions } from "@/lib/ink/react/hooks"
import { InkSvg } from "@/lib/ink/react/svg"

export type InkProps<P> = UseInkOptions<P>

function syncAttr(host: Element, name: string, present: boolean): void {
  const has = host.hasAttribute(name)
  if (present && !has) host.setAttribute(name, "")
  else if (!present && has) host.removeAttribute(name)
}

export function Ink<P>(props: InkProps<P>) {
  const { hostRef, hostProps, frame, still } = useInkCore(props)
  const ready = frame !== null
  const interactive = hostProps["data-ink-interactive"] !== undefined
  const hasFocusLayer = hostProps["data-ink-focus-layer"] !== undefined
  const svg = React.useRef<SVGSVGElement | null>(null)
  const stateRef = React.useRef({ ready, interactive, hasFocusLayer })
  stateRef.current = { ready, interactive, hasFocusLayer }

  const anchor = React.useCallback(
    (el: SVGSVGElement | null) => {
      svg.current = el
      const host = el?.parentElement
      if (!host) return
      const cur = stateRef.current
      syncAttr(host, "data-ink-host", true)
      syncAttr(host, "data-ink-ready", cur.ready)
      syncAttr(host, "data-ink-interactive", cur.interactive)
      syncAttr(host, "data-ink-focus-layer", cur.hasFocusLayer)
      const stop = hostRef(host)
      return () => {
        if (typeof stop === "function") stop()
        syncAttr(host, "data-ink-host", false)
        syncAttr(host, "data-ink-ready", false)
        syncAttr(host, "data-ink-interactive", false)
        syncAttr(host, "data-ink-focus-layer", false)
      }
    },
    [hostRef],
  )

  React.useLayoutEffect(() => {
    const host = svg.current?.parentElement
    if (!host) return
    syncAttr(host, "data-ink-ready", ready)
    syncAttr(host, "data-ink-interactive", interactive)
    syncAttr(host, "data-ink-focus-layer", hasFocusLayer)
  }, [ready, interactive, hasFocusLayer])

  return <InkSvg ref={anchor} kind={props.kind ?? props.recipe.kind} frame={frame} still={still} />
}
