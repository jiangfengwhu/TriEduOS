"use client"

/**
 * Adapted from kevintngo/looseleaf (MIT License)
 * Copyright (c) 2026 Looseleaf contributors
 * https://github.com/kevintngo/looseleaf
 */

import * as React from "react"

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? React.useLayoutEffect : React.useEffect

import { ensureInkDefs } from "@client/lib/ink/react/defs"
import { useInkContext } from "@client/lib/ink/react/hooks"

export function useEnsureInkDefs(): void {
  const { hasProvider } = useInkContext()
  useIsomorphicLayoutEffect(() => {
    if (!hasProvider) ensureInkDefs()
  }, [hasProvider])
}
