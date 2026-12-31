import { Ink, type InkResult } from '@/lib/ink/builder'
import { area, densifyClosed, ellipsePoly, polyPath, roundRectPoly } from '@/lib/ink/geom'
import type { PaintKey } from '@/lib/ink/paint'
import { clamp, type Rng } from '@/lib/ink/rng'
import type { Pt } from '@/lib/ink/types'
import type { StampGen } from '@/lib/ink/art/types'

export interface StampOpts extends Partial<Omit<StampGen, 'gen' | 'text' | 'shape' | 'kind'>> {
  seed?: string | number
  grain?: boolean
}

const INK: Record<NonNullable<StampGen['ink']>, PaintKey> = { red: 'red', 'ink-you': 'ink-you', green: 'green', ink: 'ink', marker: 'marker' }

const FONT_TYPE = 'var(--font-type, monospace)'
const FONT_HAND = 'var(--font-hand, sans-serif)'

function isAsciiOnly(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7f) return false
  }
  return true
}

function fontFor(text: string): string {
  return isAsciiOnly(text) ? FONT_TYPE : FONT_HAND
}

function estimateTextWidth(text: string, fontSize: number, spacingRatio = 0): number {
  const chars = Array.from(text)
  if (chars.length === 0) return 0
  let units = 0
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    const code = ch.charCodeAt(0)
    if (ch === ' ') units += 0.38
    else if (code <= 0x7f) units += 0.64
    else units += 1.04
    if (i < chars.length - 1) units += spacingRatio
  }
  return units * fontSize
}

const flip = (pts: Pt[]): Pt[] => (area(pts) > 0 ? pts.slice().reverse() : pts)

function ring(outer: Pt[], inner: Pt[]): string {
  const o = area(outer) < 0 ? outer.slice().reverse() : outer
  const i = area(inner) > 0 ? inner.slice().reverse() : inner
  return polyPath(o, 10) + polyPath(i, 10)
}

function star(cx: number, cy: number, ro: number, ri: number, rot = -90): Pt[] {
  const p: Pt[] = []
  for (let i = 0; i < 10; i++) {
    const a = ((rot + i * 36) * Math.PI) / 180
    const r = i % 2 ? ri : ro
    p.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r])
  }
  return p
}

function dashes(poly: Pt[], len: number, gap: number, w: number, rng: Rng): string {
  let d = ''
  const m = poly.length
  let carry = 0
  let on = true
  let left = len
  for (let i = 0; i < m; i++) {
    const a = poly[i], b = poly[(i + 1) % m]
    const L = Math.hypot(b[0] - a[0], b[1] - a[1])
    const ux = (b[0] - a[0]) / (L || 1), uy = (b[1] - a[1]) / (L || 1)
    let s = carry
    while (s < L) {
      const step = Math.min(left, L - s)
      if (on && step > 0.5) {
        const p0: Pt = [a[0] + ux * s, a[1] + uy * s], p1: Pt = [a[0] + ux * (s + step), a[1] + uy * (s + step)]
        const nx = -uy * w * 0.5, ny = ux * w * 0.5
        d += polyPath([[p0[0] + nx, p0[1] + ny], [p1[0] + nx, p1[1] + ny], [p1[0] - nx, p1[1] - ny], [p0[0] - nx, p0[1] - ny]], 10)
      }
      s += step
      left -= step
      if (left <= 0.01) {
        on = !on
        left = (on ? len : gap) * (0.85 + rng() * 0.3)
      }
    }
    carry = 0
  }
  return d
}

function cleanRect(x: number, y: number, w: number, h: number, r: number): Pt[] {
  return densifyClosed(roundRectPoly(x, y, w, h, r, 5), 5)
}

export function stamp(text: string, shape: StampGen['shape'], o: StampOpts = {}): InkResult {
  const key = INK[o.ink ?? 'red']
  const seed = `stamp:${o.seed ?? text}:${shape}`
  const round = shape === 'round' || shape === 'burst'
  const W = o.w ?? (round ? 96 : shape === 'void' ? 160 : 160)
  const H = o.h ?? (round ? W : shape === 'void' ? 64 : 56)
  const compactRound = round && Math.min(W, H) <= 72
  const ink = new Ink(seed, { tier: 'lo', grain: o.grain ?? !compactRound })
  const rng = ink.rng.fork('stamp')
  const tilt = o.tilt ?? (rng.range(-5, 5))
  const cx = W / 2, cy = H / 2
  const TXT = text.toUpperCase()

  const impression = (r: Rng, alpha: number): void => {
    let d = ''
    const outerW = clamp(H * 0.045, 2, 3), innerW = 1.1
    if (shape === 'rect') {
      const a = cleanRect(0, 0, W, H, 5)
      const b = cleanRect(outerW, outerW, W - 2 * outerW, H - 2 * outerW, 3.4)
      d += ring(a, b)
      const gap = 3.1
      const c = cleanRect(outerW + gap, outerW + gap, W - 2 * (outerW + gap), H - 2 * (outerW + gap), 2.4)
      const e = cleanRect(outerW + gap + innerW, outerW + gap + innerW, W - 2 * (outerW + gap + innerW), H - 2 * (outerW + gap + innerW), 2)
      d += o.dashed ? dashes(c, 5.5, 3.2, innerW + 0.3, r.fork('dash')) : ring(c, e)
      const innerH = H - 2 * (outerW + gap + innerW)
      const innerW2 = W - 2 * (outerW + gap + innerW) - 10
      const sub = o.sub
      const isAsciiMain = isAsciiOnly(TXT)
      const spacingRatio = isAsciiMain ? 0.06 : 0.04
      const fitMain = innerW2 / Math.max(0.8, estimateTextWidth(TXT, 1, spacingRatio))
      const mainSize = clamp(Math.min(innerH * (sub ? 0.48 : 0.64), fitMain), 6, isAsciiMain ? 32 : 24)
      ink.text(cx, sub ? cy - innerH * 0.12 : cy, TXT, {
        size: mainSize,
        fill: key,
        op: alpha,
        anchor: 'middle',
        weight: 700,
        baseline: 'central',
        font: fontFor(TXT),
      })
      if (sub) {
        const subText = isAsciiOnly(sub) ? sub.toUpperCase() : sub
        const fitSub = innerW2 / Math.max(0.8, estimateTextWidth(subText, 1, 0.05))
        const sm = clamp(Math.min(innerH * 0.22, fitSub), 5.5, 11)
        ink.text(cx, cy + innerH * 0.28, subText, {
          size: sm,
          fill: key,
          op: alpha,
          anchor: 'middle',
          weight: 600,
          baseline: 'central',
          font: fontFor(subText),
        })
      }
    } else if (shape === 'round' || shape === 'burst') {
      const R = W / 2
      const ringOuterW = compactRound ? 2.0 : 2.6
      const rin = R * (compactRound ? 0.72 : 0.63)
      if (shape === 'burst') {
        const pts: Pt[] = []
        for (let i = 0; i < 24; i++) {
          const a = (i / 24) * Math.PI * 2 - Math.PI / 2
          const rr = i % 2 ? R * 0.82 : R - 1
          pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr])
        }
        d += ring(pts, densifyClosed(ellipsePoly(cx, cy, R * 0.76, R * 0.76, 48), 4))
        d += ring(densifyClosed(ellipsePoly(cx, cy, R * 0.66, R * 0.66, 48), 4), densifyClosed(ellipsePoly(cx, cy, R * 0.66 - 1.1, R * 0.66 - 1.1, 48), 4))
      } else {
        const a = densifyClosed(ellipsePoly(cx, cy, R - 0.5, R - 0.5, 60), 5)
        const b = densifyClosed(ellipsePoly(cx, cy, R - 0.5 - ringOuterW, R - 0.5 - ringOuterW, 60), 5)
        d += ring(a, b)
        d += ring(densifyClosed(ellipsePoly(cx, cy, rin, rin, 48), 4), densifyClosed(ellipsePoly(cx, cy, rin - 1.1, rin - 1.1, 48), 4))
      }
      const inner = shape === 'burst' ? R * 0.6 : R * (compactRound ? 0.7 : 0.62)
      const isAsciiMain = isAsciiOnly(TXT)
      const spacingRatio = compactRound ? 0.04 : 0.06
      const availW = inner * (compactRound ? 1.72 : 1.62)
      const fitMain = availW / Math.max(0.8, estimateTextWidth(TXT, 1, spacingRatio))
      const mainSize = clamp(Math.min(W * (compactRound ? 0.28 : 0.24), fitMain), 6, isAsciiMain ? 28 : 20)
      ink.text(cx, o.sub ? cy - mainSize * 0.22 : cy, TXT, {
        size: mainSize,
        fill: key,
        op: alpha,
        anchor: 'middle',
        weight: 700,
        baseline: 'central',
        font: fontFor(TXT),
      })
      if (o.sub) {
        const subText = isAsciiOnly(o.sub) ? o.sub.toUpperCase() : o.sub
        const fitSub = (inner * 1.45) / Math.max(0.8, estimateTextWidth(subText, 1, 0.05))
        const subSize = clamp(Math.min(Math.max(5.5, mainSize * 0.36), fitSub), 5, 10)
        ink.text(cx, cy + mainSize * 0.56, subText, {
          size: subSize,
          fill: key,
          op: alpha,
          anchor: 'middle',
          weight: 600,
          baseline: 'central',
          font: fontFor(subText),
        })
      }
      const ns = o.stars ?? (shape === 'round' ? 2 : 0)
      for (let i = 0; i < ns; i++) {
        const sx = cx + (i === 0 ? -1 : 1) * inner * 0.68
        d += polyPath(star(sx, cy - mainSize * 0.72 - 3, 2.6, 1.1, -90), 10)
      }
      if (shape === 'round') {
        const rim = o.ring ?? ''
        const rimText = isAsciiOnly(rim) ? rim.toUpperCase() : rim
        const chars = Array.from(rimText)
        if (chars.length) {
          const rr = (R - 0.5 - ringOuterW + rin) / 2
          const span = chars.length >= 12 ? 300 : chars.length * 26
          const arcStep = (rr * ((span * Math.PI) / 180)) / chars.length
          const sz = clamp(arcStep / (isAsciiOnly(rimText) ? 0.86 : 1.1), 4.8, 9.2)
          const rimFont = fontFor(rimText)
          chars.forEach((ch, i) => {
            if (ch === ' ') return
            const ang = -90 - span / 2 + ((i + 0.5) / chars.length) * span
            const A = (ang * Math.PI) / 180
            const x = cx + Math.cos(A) * rr
            const y = cy + Math.sin(A) * rr
            const rot = ang + 90
            ink.group({ transform: `rotate(${rot.toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)})` }, () => {
              ink.text(x, y, ch, {
                size: sz,
                fill: key,
                op: alpha,
                anchor: 'middle',
                weight: 700,
                baseline: 'central',
                font: rimFont,
              })
            }, 'text')
          })
        }
      }
    } else {
      const isAsciiMain = isAsciiOnly(TXT)
      const fitVoid = (W * 0.84) / Math.max(0.8, estimateTextWidth(TXT, 1, 0.04))
      const voidSize = clamp(Math.min(H * 0.62, fitVoid), 8, isAsciiMain ? 42 : 34)
      ink.group({ transform: `rotate(-8 ${cx.toFixed(1)} ${cy.toFixed(1)})` }, () => {
        ink.text(cx, cy, TXT, {
          size: voidSize,
          fill: key,
          op: alpha,
          anchor: 'middle',
          weight: 800,
          baseline: 'central',
          font: fontFor(TXT),
        })
      }, 'text')
      const bar = densifyClosed([[cx - W * 0.44, cy + 3.5], [cx + W * 0.44, cy - 3.2], [cx + W * 0.44, cy - 0.2], [cx - W * 0.44, cy + 6.4]], 5)
      d += polyPath(flip(bar), 10)
    }
    ink.flat('text', d, key, alpha, { bbox: [-6, -6, W + 6, H + 6] })
  }

  ink.group({ transform: `rotate(${(tilt).toFixed(2)} ${cx.toFixed(1)} ${cy.toFixed(1)})` }, () => {
    if (o.ghost) ink.group({ transform: `translate(${(1.6).toFixed(1)} ${(-1.3).toFixed(1)}) rotate(0.8 ${cx.toFixed(1)} ${cy.toFixed(1)})` }, () => impression(rng.fork('ghost'), 0.2), 'stamp')
    impression(rng.fork('main'), compactRound ? 1 : 0.92)
  }, 'stamp')
  return ink.toSvg({ w: W, h: H, pad: 10 })
}
