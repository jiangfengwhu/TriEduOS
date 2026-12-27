"use client"

/**
 * Adapted from kevintngo/looseleaf (MIT License)
 * Copyright (c) 2026 Looseleaf contributors
 * https://github.com/kevintngo/looseleaf
 */

import * as React from "react"
import type { Knobs } from "@client/lib/ink/builder"
import type { Tier } from "@client/lib/ink/types"
import type { Density, Dir } from "@client/lib/ink/recipes"

export const PROVIDER_DEFAULT_KNOBS: Knobs = { wobble: 1, misreg: 1, bleed: 1, width: 1 }

export function resolveProviderKnobs(themeKnobs: Knobs, density: Density): Knobs {
  if (density === "calm") return { ...PROVIDER_DEFAULT_KNOBS, bleed: themeKnobs.bleed }
  if (density === "compact") return { ...themeKnobs, misreg: themeKnobs.misreg * 0.85, width: themeKnobs.width * 0.94 }
  return themeKnobs
}

export interface InkScopeProps {
  "data-density"?: Density
  "data-motion"?: "reduced"
  "data-theme"?: string
}

export interface InkContextValue {
  tier: Tier
  density: Density
  dir: Dir
  motion: "system" | "reduced"
  knobs: Knobs
  hasProvider: boolean
  scope?: InkScopeProps
}

export const DEFAULT_INK_CONTEXT: InkContextValue = {
  tier: "lo",
  density: "comfortable",
  dir: "ltr",
  motion: "system",
  knobs: PROVIDER_DEFAULT_KNOBS,
  hasProvider: false,
}

export const InkContext = React.createContext<InkContextValue>(DEFAULT_INK_CONTEXT)
