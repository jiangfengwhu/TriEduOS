/**
 * Adapted from kevintngo/looseleaf (MIT License)
 * Copyright (c) 2026 Looseleaf contributors
 * https://github.com/kevintngo/looseleaf
 */
import { box } from '@client/lib/ink/shapes'
import { checkLines } from '@client/lib/ink/shapes'
import { defineRecipe } from '@client/lib/ink/recipes'
import { reveal, revealId } from '@client/lib/ink/recipes/draw-on-ink'
import { MIRROR } from '@client/lib/ink/recipes/paper-set-ink'

export const STICKY_BOX = { size: 17, inset: 11, top: 10 } as const

export const stickyNoteRecipe = defineRecipe<Record<string, never>>({
  id: 'sticky-note-decor',
  kind: 'sticky',
  layers: ['rest', 'checked'],
  pad: 6,
  draw(ink, { w, h }, _p, ctx) {
    const s = STICKY_BOX.size
    const x = w - STICKY_BOX.inset - s
    const y = STICKY_BOX.top
    const mirror = ctx.dir === 'rtl'
    const inMirror = (fn: () => void) => (mirror ? ink.group({ transform: MIRROR(w) }, fn) : fn())
    ink.layer('rest', () => inMirror(() => box(ink, x, y, s, s, { pen: 'ink.fine', corner: 2.5, opts: { alpha: 0.6 } })))
    ink.layer('checked', () =>
      inMirror(() => reveal(ink, { id: revealId(ctx.seed, 't'), lines: checkLines(ink.next('tick'), x + 2, y, s + 1), pen: 'greenfelt', box: { w, h }, revealWidth: 7, width: 1.15 })),
    )
  },
})
