import type { CSSProperties } from "react";
import { cn } from "../../lib/utils";

export interface BorderBeamProps {
  className?: string;
  duration?: number;
  delay?: number;
  tone?: "indigo" | "emerald" | "amber";
}

/**
 * Magic UI–inspired luminous hairline BorderBeam.
 * Colors are driven by semantic CSS tokens in index.css (zero hardcoded hex in TSX)
 * and degrade cleanly to a static luminous hairline under prefers-reduced-motion.
 */
export function BorderBeam({
  className,
  duration = 8,
  delay = 0,
  tone = "indigo",
}: BorderBeamProps) {
  const style = {
    "--beam-duration": `${duration}s`,
    "--beam-delay": `${delay}s`,
  } as CSSProperties;

  return (
    <div
      aria-hidden="true"
      data-beam-tone={tone}
      style={style}
      className={cn(
        "magic-border-beam pointer-events-none absolute inset-0 rounded-[inherit]",
        className,
      )}
    />
  );
}
