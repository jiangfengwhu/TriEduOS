import * as React from "react"

import { inkViewBox } from "@/lib/ink/builder"
import type { Frame } from "@/lib/ink/react/cache"

const svgStyleCache = new Map<number, React.CSSProperties>()

function getInkSvgStyle(pad: number): React.CSSProperties {
  let style = svgStyleCache.get(pad)
  if (!style) {
    style = {
      position: "absolute",
      pointerEvents: "none",
      left: -pad,
      top: -pad,
      width: `calc(100% + ${2 * pad}px)`,
      height: `calc(100% + ${2 * pad}px)`,
      overflow: "visible",
      contain: "layout style",
      zIndex: -1,
    }
    svgStyleCache.set(pad, style)
  }
  return style
}

export interface InkSvgProps {
  kind: string
  frame: Frame | null
  still?: boolean
  ref?: React.Ref<SVGSVGElement>
}

export const InkSvg = React.memo(
  function InkSvg({ kind, frame, still, ref }: InkSvgProps) {
    const pad = frame?.pad ?? 0
    const hasRest = Boolean(frame?.layers.includes("rest"))
    const hasHover = Boolean(frame?.layers.includes("hover"))
    const hasFocus = Boolean(frame?.layers.includes("focus"))
    return (
      <svg
        ref={ref}
        data-ink={kind}
        data-still={still ? "" : undefined}
        data-has-rest={hasRest ? "" : undefined}
        data-has-hover={hasHover ? "" : undefined}
        data-has-focus={hasFocus ? "" : undefined}
        aria-hidden="true"
        focusable="false"
        className="pointer-events-none absolute"
        viewBox={frame ? inkViewBox(frame) : undefined}
        preserveAspectRatio="none"
        style={getInkSvgStyle(pad)}
      >
        {frame?.layers.map((name) => (
          <g key={name} data-layer={name} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: frame.parts[name] ?? "" }} />
        ))}
      </svg>
    )
  },
  (prev, next) =>
    prev.kind === next.kind &&
    prev.still === next.still &&
    prev.ref === next.ref &&
    prev.frame?.key === next.frame?.key &&
    prev.frame?.layers.length === next.frame?.layers.length,
)
