/**
 * Adapted from kevintngo/looseleaf (MIT License)
 * Copyright (c) 2026 Looseleaf contributors
 * https://github.com/kevintngo/looseleaf
 */
export { InkDefs, InkTiles, ensureInkDefs, ensureInkFonts } from "@client/lib/ink/react/defs"
export { useEnsureInkDefs } from "@client/lib/ink/react/ensure-defs"
export { IconSizeContext, useIconSize } from "@client/lib/ink/react/icon-size"
export { InkProvider, type InkProviderProps } from "@client/lib/ink/react/provider"
export { Ink, type InkProps } from "@client/lib/ink/react/ink-layer"
export { InkSvg } from "@client/lib/ink/react/svg"
export {
  InkContext, DEFAULT_INK_CONTEXT, mergeRefs, useDensity, useInk, useInkBox, useInkContext, useInkCore, useInkKnobs, useInkScope, useInkSeed, useInkTier, useMergedRef,
  type InkContextValue, type InkHostProps, type InkScopeProps, type UseInkCore, type UseInkOptions, type UseInkResult,
} from "@client/lib/ink/react/hooks"
export { frameKey, frameSvg, inkCache, inkFrame, type Frame, type FrameRequest } from "@client/lib/ink/react/cache"
export { INK_LAYER_ORDER, bucketBox } from "@client/lib/ink/recipes"
