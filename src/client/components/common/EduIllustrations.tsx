import type { SVGProps } from "react";

/**
 * Custom lightweight local vector illustrations for TriEduOS v3.
 * All graphics use CSS custom properties / currentColor to adapt seamlessly
 * across both Day (#F8F7F4) and Dark Obsidian (#09090B) themes without external URLs.
 */

export function AuthTeacherPreviewSvg(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 220 44" fill="none" aria-hidden="true" {...props}>
      {/* Structured lesson prep bars representing syllabus alignment */}
      <rect x="0" y="6" width="220" height="8" rx="4" fill="currentColor" fillOpacity="0.1" />
      <rect x="0" y="6" width="168" height="8" rx="4" fill="currentColor" fillOpacity="0.72" />
      <rect x="0" y="21" width="132" height="6" rx="3" fill="currentColor" fillOpacity="0.1" />
      <rect x="0" y="21" width="96" height="6" rx="3" fill="currentColor" fillOpacity="0.45" />
      <rect x="142" y="21" width="78" height="6" rx="3" fill="currentColor" fillOpacity="0.1" />
      <rect x="142" y="21" width="66" height="6" rx="3" fill="#34d399" fillOpacity="0.82" />
      {/* Interactive lab indicator dots */}
      <circle cx="6" cy="38" r="2.5" fill="#34d399" fillOpacity="0.9" />
      <circle cx="16" cy="38" r="2.5" fill="#34d399" fillOpacity="0.55" />
      <circle cx="26" cy="38" r="2.5" fill="currentColor" fillOpacity="0.28" />
    </svg>
  );
}

export function AuthStudentConstellationSvg(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 240 68" fill="none" aria-hidden="true" {...props}>
      {/* Subtle coordinate guide lines */}
      <line x1="8" y1="54" x2="232" y2="54" stroke="currentColor" strokeOpacity="0.1" strokeWidth="1" />
      <line x1="8" y1="30" x2="232" y2="30" stroke="currentColor" strokeOpacity="0.06" strokeWidth="1" />
      {/* Dashed prerequisite edge */}
      <path
        d="M28 48 L88 22"
        stroke="#38bdf8"
        strokeOpacity="0.55"
        strokeWidth="1.4"
        strokeDasharray="3 3"
      />
      {/* Mastered solid path */}
      <path
        d="M88 22 L156 38 L210 18"
        stroke="#34d399"
        strokeOpacity="0.75"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Secondary branch */}
      <path
        d="M88 22 L124 50 L156 38"
        stroke="currentColor"
        strokeOpacity="0.24"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
      {/* Constellation nodes */}
      <circle cx="28" cy="48" r="6" fill="#38bdf8" fillOpacity="0.18" />
      <circle cx="28" cy="48" r="3.4" fill="#38bdf8" />
      <circle cx="88" cy="22" r="7.5" fill="#34d399" fillOpacity="0.2" />
      <circle cx="88" cy="22" r="4.2" fill="#34d399" />
      <circle cx="124" cy="50" r="2.6" fill="currentColor" fillOpacity="0.4" />
      <circle cx="156" cy="38" r="5.5" fill="#34d399" fillOpacity="0.16" />
      <circle cx="156" cy="38" r="3.2" fill="#6ee7b7" />
      <circle cx="210" cy="18" r="3.2" fill="currentColor" fillOpacity="0.52" />
    </svg>
  );
}

export function AuthParentTrendSvg(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 220 34" fill="none" aria-hidden="true" {...props}>
      <path
        d="M6 27 C 40 25, 62 21, 96 18 C 130 15, 162 11, 212 6"
        stroke="#fbbf24"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <path
        d="M6 27 C 40 25, 62 21, 96 18 C 130 15, 162 11, 212 6 L212 32 L6 32 Z"
        fill="#fbbf24"
        fillOpacity="0.09"
      />
      <circle cx="96" cy="18" r="2.6" fill="#fbbf24" fillOpacity="0.78" />
      <circle cx="156" cy="12" r="2.6" fill="#fbbf24" fillOpacity="0.88" />
      <circle cx="212" cy="6" r="3.4" fill="#fde68a" />
    </svg>
  );
}

/**
 * Brilliant.org-inspired matte mathematical area-under-curve visualization
 * for the Student Workspace Hero challenge card.
 */
export function StudentHeroMathVisual({
  formulaLabel = "f(x) = 0.4x² + 1.2",
  integralLabel = "∫ f(x) dx",
  className = "",
}: {
  formulaLabel?: string;
  integralLabel?: string;
  className?: string;
}) {
  return (
    <div
      className={`student-hero-visual-frame relative overflow-hidden rounded-2xl p-4 ${className}`.trim()}
      aria-hidden="true"
    >
      <div className="mb-2 flex items-center justify-between gap-2 font-mono text-[11px] text-emerald-100/80">
        <span>{formulaLabel}</span>
        <span>{integralLabel}</span>
      </div>
      <svg viewBox="0 0 320 132" fill="none" className="h-[118px] w-full">
        {/* Subtle grid lines */}
        <line x1="28" y1="24" x2="302" y2="24" stroke="white" strokeOpacity="0.08" strokeWidth="1" />
        <line x1="28" y1="54" x2="302" y2="54" stroke="white" strokeOpacity="0.08" strokeWidth="1" />
        <line x1="28" y1="84" x2="302" y2="84" stroke="white" strokeOpacity="0.08" strokeWidth="1" />

        {/* Coordinate axes */}
        <line x1="46" y1="12" x2="46" y2="112" stroke="white" strokeOpacity="0.28" strokeWidth="1.2" />
        <line x1="26" y1="104" x2="302" y2="104" stroke="white" strokeOpacity="0.28" strokeWidth="1.2" />

        {/* Riemann sum matte area bars between a and b */}
        <rect x="86" y="83" width="24" height="21" rx="2" fill="#34d399" fillOpacity="0.22" stroke="#6ee7b7" strokeOpacity="0.34" strokeWidth="1" />
        <rect x="114" y="75" width="24" height="29" rx="2" fill="#34d399" fillOpacity="0.28" stroke="#6ee7b7" strokeOpacity="0.38" strokeWidth="1" />
        <rect x="142" y="65" width="24" height="39" rx="2" fill="#34d399" fillOpacity="0.34" stroke="#6ee7b7" strokeOpacity="0.42" strokeWidth="1" />
        <rect x="170" y="53" width="24" height="51" rx="2" fill="#34d399" fillOpacity="0.4" stroke="#6ee7b7" strokeOpacity="0.46" strokeWidth="1" />
        <rect x="198" y="39" width="24" height="65" rx="2" fill="#34d399" fillOpacity="0.46" stroke="#6ee7b7" strokeOpacity="0.52" strokeWidth="1" />

        {/* Dashed bounds a and b */}
        <line x1="86" y1="81" x2="86" y2="108" stroke="#a7f3d0" strokeOpacity="0.7" strokeWidth="1.2" strokeDasharray="3 3" />
        <line x1="222" y1="36" x2="222" y2="108" stroke="#a7f3d0" strokeOpacity="0.7" strokeWidth="1.2" strokeDasharray="3 3" />

        {/* Smooth quadratic curve */}
        <path
          d="M52 91 Q 152 68, 274 16"
          stroke="#6ee7b7"
          strokeWidth="2.4"
          strokeLinecap="round"
        />

        {/* Endpoint anchors */}
        <circle cx="86" cy="83" r="3.2" fill="#ecfdf5" />
        <circle cx="222" cy="39" r="3.5" fill="#ecfdf5" />

        {/* Bound labels */}
        <text x="82" y="122" fill="#a7f3d0" fontSize="11" fontFamily="ui-monospace, monospace">
          a
        </text>
        <text x="218" y="122" fill="#a7f3d0" fontSize="11" fontFamily="ui-monospace, monospace">
          b
        </text>
      </svg>
    </div>
  );
}

/**
 * Circular mastery / memory retention ring for Bento cards.
 */
export function StudentMasteryRingSvg({
  percent,
  label,
}: {
  percent: number;
  label: string;
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const r = 18;
  const circumference = 2 * Math.PI * r;
  const dashOffset = circumference * (1 - clamped / 100);

  return (
    <div
      className="relative flex h-12 w-12 shrink-0 items-center justify-center"
      aria-label={label}
    >
      <svg viewBox="0 0 44 44" className="h-12 w-12 -rotate-90" aria-hidden="true">
        <circle
          cx="22"
          cy="22"
          r={r}
          fill="none"
          stroke="var(--chart-grid)"
          strokeWidth="4"
        />
        <circle
          cx="22"
          cy="22"
          r={r}
          fill="none"
          stroke="var(--role-primary)"
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
        />
      </svg>
      <span className="absolute text-[11px] font-bold text-[var(--ink-primary)] tabular-nums">
        {clamped}%
      </span>
    </div>
  );
}
