import type { Ink, InkResult } from '@/lib/ink/builder'
import type { PaintKey } from '@/lib/ink/paint'
import type { Pt } from '@/lib/ink/types'
import { capHeight, textPath } from '@/lib/ink/art/glyph-text'
import { isGen, type ArtDef, type StickerDef } from '@/lib/ink/art/types'
import { badgeSkeleton } from '@/lib/ink/art/badge-gen'
import { stamp } from '@/lib/ink/art/rubber-stamp'
import {
  dieCut as dieCutBase,
  drawSkeleton as drawSkeletonBase,
  memo,
  paintSkeleton as paintSkeletonBase,
  partsFor,
  variantFor,
  type BBox,
  type DieCutOpts,
  type DieCutResult,
  type DrawOpts,
  type Silhouette,
  type SkeletonResult,
  type SkeletonTextContext,
  type SkeletonTextRenderer,
  type TextPart,
  type Variant,
} from '@/lib/ink/art-skeleton'

export { badgeSkeleton }
export type { BadgeOpts } from '@/lib/ink/art/badge-gen'
export { stamp }
export type { StampOpts } from '@/lib/ink/art/rubber-stamp'
export { measureText, textPath } from '@/lib/ink/art/glyph-text'
export type { ArtDef, ArtKind, Part } from '@/lib/ink/art/types'
export { memo, partsFor, variantFor }
export type {
  BBox,
  DieCutOpts,
  DieCutResult,
  DrawOpts,
  Silhouette,
  SkeletonResult,
  SkeletonTextContext,
  SkeletonTextRenderer,
  TextPart,
  Variant,
}

export const glyphTextRenderer: SkeletonTextRenderer = ({ ink, part, k, origin, accent, inkKey, rng, silhouette, openPath }) => {
  const [, text, x, y, em, colour, font] = part
  const px = em * k
  const key = (colour ? (colour === 'acc' ? accent : colour.endsWith('~') ? colour.slice(0, -1) : colour) : inkKey) as PaintKey
  const t = textPath(text, x * k + origin[0], y * k + origin[1], px, rng, { font: font ?? 'hand', jitter: 0 })
  ink.flat('text', t.d, key, 1, { bbox: t.bbox })
  const cap = capHeight(font ?? 'hand', px)
  silhouette.lines.push(openPath([[t.bbox[0], y * k + origin[1] - cap * 0.5], [t.bbox[2], y * k + origin[1] - cap * 0.5]]))
  silhouette.pts.push([t.bbox[0], t.bbox[1]], [t.bbox[2], t.bbox[3]])
}

export function paintSkeleton(ink: Ink, def: ArtDef, size: number, o: DrawOpts = {}, origin: Pt = [0, 0]): ReturnType<typeof paintSkeletonBase> {
  return paintSkeletonBase(ink, def, size, { textRenderer: glyphTextRenderer, ...o }, origin)
}

export function drawSkeleton(def: ArtDef, size: number, seed: string | number, o: DrawOpts = {}): SkeletonResult {
  return drawSkeletonBase(def, size, seed, { textRenderer: glyphTextRenderer, ...o })
}

export function dieCut(def: ArtDef, size: number, seed: string | number, o: DieCutOpts = {}): DieCutResult {
  return dieCutBase(def, size, seed, { textRenderer: glyphTextRenderer, ...o })
}

export function renderSticker(def: StickerDef, size: number, seed: string | number, o: DieCutOpts = {}): DieCutResult | InkResult {
  if (isGen(def)) {
    if (def.gen === 'badge') return dieCut(badgeSkeleton(def.text, def), size, seed, o)
    return stamp(def.text, def.shape, { ...def, seed })
  }
  return dieCut(def, size, seed, o)
}
