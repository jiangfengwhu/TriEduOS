import type { Ink, InkResult } from '@/lib/ink/builder'
import type { PaintKey } from '@/lib/ink/paint'
import type { Pt } from '@/lib/ink/types'
import { capHeight, hasAllGlyphs, measureText, textPath } from '@/lib/ink/art/glyph-text'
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
  const resolvedFont = font ?? 'hand'
  const key = (colour ? (colour === 'acc' ? accent : colour.endsWith('~') ? colour.slice(0, -1) : colour) : inkKey) as PaintKey
  const cx = x * k + origin[0]
  const baselineY = y * k + origin[1]
  const cap = capHeight(resolvedFont, px)
  if (!hasAllGlyphs(resolvedFont, text)) {
    const fontSize = Math.max(8, px * 0.78)
    const cy = baselineY - cap * 0.5
    ink.text(cx, cy, text, {
      size: fontSize,
      fill: key,
      anchor: 'middle',
      weight: 700,
      baseline: 'central',
      font: resolvedFont === 'type' ? 'var(--font-type, monospace)' : 'var(--font-hand, sans-serif)',
    })
    const halfW = measureText(resolvedFont, text, px) * 0.5
    silhouette.lines.push(openPath([[cx - halfW, cy], [cx + halfW, cy]]))
    silhouette.pts.push([cx - halfW, cy - fontSize * 0.5], [cx + halfW, cy + fontSize * 0.5])
    return
  }
  const t = textPath(text, cx, baselineY, px, rng, { font: resolvedFont, jitter: 0 })
  ink.flat('text', t.d, key, 1, { bbox: t.bbox })
  silhouette.lines.push(openPath([[t.bbox[0], baselineY - cap * 0.5], [t.bbox[2], baselineY - cap * 0.5]]))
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
