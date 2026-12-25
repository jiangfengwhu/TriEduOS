import { motion, useReducedMotion } from "motion/react";
import { useId, type SVGProps } from "react";
import { cn } from "../../lib/utils";

export interface AnimatedGridPatternProps extends SVGProps<SVGSVGElement> {
  width?: number;
  height?: number;
  x?: number;
  y?: number;
  strokeDasharray?: string | number;
  maxOpacity?: number;
  duration?: number;
}

const DEFAULT_CELLS: ReadonlyArray<{ col: number; row: number; delay: number }> = [
  { col: 2, row: 1, delay: 0.2 },
  { col: 5, row: 2, delay: 1.1 },
  { col: 8, row: 1, delay: 2.0 },
  { col: 3, row: 4, delay: 0.8 },
  { col: 7, row: 5, delay: 1.6 },
  { col: 10, row: 3, delay: 2.4 },
  { col: 4, row: 7, delay: 1.3 },
  { col: 9, row: 7, delay: 0.5 },
  { col: 1, row: 9, delay: 2.1 },
  { col: 6, row: 9, delay: 1.8 },
  { col: 11, row: 6, delay: 0.9 },
  { col: 12, row: 2, delay: 2.7 },
];

/**
 * Magic UI–inspired AnimatedGridPattern with deterministic cell coordinates
 * (zero hydration/layout jitter) and full prefers-reduced-motion static fallback.
 */
export function AnimatedGridPattern({
  width = 40,
  height = 40,
  x = -1,
  y = -1,
  strokeDasharray = 0,
  maxOpacity = 0.22,
  duration = 4.5,
  className,
  ...props
}: AnimatedGridPatternProps) {
  const id = useId();
  const shouldReduceMotion = useReducedMotion();

  return (
    <svg
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inset-0 h-full w-full",
        className,
      )}
      {...props}
    >
      <defs>
        <pattern
          id={id}
          width={width}
          height={height}
          patternUnits="userSpaceOnUse"
          x={x}
          y={y}
        >
          <path
            d={`M.5 ${height}V.5H${width}`}
            fill="none"
            stroke="currentColor"
            strokeDasharray={strokeDasharray}
          />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${id})`} />
      <svg x={x} y={y} className="overflow-visible">
        {DEFAULT_CELLS.map(({ col, row, delay }) =>
          shouldReduceMotion ? (
            <rect
              key={`${col}-${row}`}
              width={width - 1}
              height={height - 1}
              x={col * width + 1}
              y={row * height + 1}
              fill="currentColor"
              fillOpacity={maxOpacity * 0.45}
              strokeWidth="0"
            />
          ) : (
            <motion.rect
              key={`${col}-${row}`}
              width={width - 1}
              height={height - 1}
              x={col * width + 1}
              y={row * height + 1}
              fill="currentColor"
              strokeWidth="0"
              initial={{ opacity: 0.04 }}
              animate={{ opacity: [0.04, maxOpacity, 0.04] }}
              transition={{
                duration,
                repeat: Infinity,
                delay,
                ease: "easeInOut",
              }}
            />
          ),
        )}
      </svg>
    </svg>
  );
}
