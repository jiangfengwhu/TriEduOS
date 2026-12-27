"use client"

/**
 * Adapted from kevintngo/looseleaf (MIT License)
 * Copyright (c) 2026 Looseleaf contributors
 * https://github.com/kevintngo/looseleaf
 */

import * as React from "react"

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? React.useLayoutEffect : React.useEffect

import type { InkResult } from "@client/lib/ink/builder"
import { ensureInkDefs } from "@client/lib/ink/react/defs"
import { useInkContext } from "@client/lib/ink/react/hooks"

export function PropSvg({ res, kind, ...props }: { res: InkResult; kind: string } & Omit<React.ComponentProps<"svg">, "children">) {
  const { hasProvider } = useInkContext()
  useIsomorphicLayoutEffect(() => {
    if (!hasProvider) ensureInkDefs()
  }, [hasProvider])
  return (
    <svg
      data-ink={kind}
      aria-hidden="true"
      focusable="false"
      width={res.w}
      height={res.h}
      viewBox={`0 0 ${res.w} ${res.h}`}
      {...props}
      style={{ overflow: "visible", ...props.style }}
      dangerouslySetInnerHTML={{ __html: res.svg }}
    />
  )
}
