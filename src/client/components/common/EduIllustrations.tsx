export type HeroSubjectTheme =
  | "math"
  | "physics"
  | "chemistry"
  | "biology"
  | "language"
  | "humanities"
  | "general";

export function resolveHeroSubjectTheme(subject?: string | null): HeroSubjectTheme {
  const s = (subject || "").trim().toLowerCase();
  if (!s) return "general";
  if (s.includes("数学") || s.includes("math") || s.includes("代数") || s.includes("几何")) {
    return "math";
  }
  if (s.includes("物理") || s.includes("phys")) {
    return "physics";
  }
  if (s.includes("化学") || s.includes("chem")) {
    return "chemistry";
  }
  if (s.includes("生物") || s.includes("bio")) {
    return "biology";
  }
  if (
    s.includes("语文") ||
    s.includes("英语") ||
    s.includes("chinese") ||
    s.includes("english") ||
    s.includes("阅读") ||
    s.includes("作文")
  ) {
    return "language";
  }
  if (
    s.includes("历史") ||
    s.includes("地理") ||
    s.includes("道德") ||
    s.includes("政治") ||
    s.includes("history") ||
    s.includes("geo") ||
    s.includes("politic")
  ) {
    return "humanities";
  }
  return "general";
}

interface StudentHeroVisualProps {
  subject?: string | null;
  className?: string;
}

/**
 * Subject-adaptive Hero visual illustration for the student overview card.
 * Renders calculus/parabola visuals ONLY for mathematics tasks; non-math tasks
 * automatically receive subject-appropriate motifs (physics wave, chemistry ring,
 * language open book, biology helix, humanities globe, or general learning compass).
 */
export function StudentHeroMathVisual({ subject, className = "h-24 w-32" }: StudentHeroVisualProps) {
  const theme = resolveHeroSubjectTheme(subject);

  if (theme === "math") {
    return (
      <svg
        viewBox="0 0 140 100"
        fill="none"
        aria-hidden="true"
        data-subject-theme="math"
        className={className}
      >
        <rect x="8" y="8" width="124" height="84" rx="16" fill="#ECFDF5" stroke="#A7F3D0" strokeWidth="1.5" />
        <line x1="22" y1="74" x2="118" y2="74" stroke="#6EE7B7" strokeWidth="1.5" strokeLinecap="round" />
        <line x1="70" y1="20" x2="70" y2="82" stroke="#6EE7B7" strokeWidth="1.5" strokeLinecap="round" />
        <path
          d="M28 70 Q70 16 112 70"
          stroke="#059669"
          strokeWidth="2.5"
          strokeLinecap="round"
          fill="none"
        />
        <circle cx="70" cy="43" r="4" fill="#10B981" />
        <text x="86" y="34" fill="#047857" fontSize="11" fontWeight="700" fontFamily="monospace">
          f(x)
        </text>
      </svg>
    );
  }

  if (theme === "physics") {
    return (
      <svg
        viewBox="0 0 140 100"
        fill="none"
        aria-hidden="true"
        data-subject-theme="physics"
        className={className}
      >
        <rect x="8" y="8" width="124" height="84" rx="16" fill="#EFF6FF" stroke="#BFDBFE" strokeWidth="1.5" />
        <path
          d="M22 52 C34 24, 48 24, 60 52 C72 80, 86 80, 98 52 C106 34, 114 34, 120 52"
          stroke="#2563EB"
          strokeWidth="2.5"
          strokeLinecap="round"
          fill="none"
        />
        <line x1="20" y1="52" x2="122" y2="52" stroke="#93C5FD" strokeWidth="1.2" strokeDasharray="3 3" />
        <circle cx="60" cy="52" r="3.5" fill="#1D4ED8" />
        <text x="92" y="30" fill="#1D4ED8" fontSize="10" fontWeight="700" fontFamily="monospace">
          F=ma
        </text>
      </svg>
    );
  }

  if (theme === "chemistry") {
    return (
      <svg
        viewBox="0 0 140 100"
        fill="none"
        aria-hidden="true"
        data-subject-theme="chemistry"
        className={className}
      >
        <rect x="8" y="8" width="124" height="84" rx="16" fill="#F0FDF4" stroke="#BBF7D0" strokeWidth="1.5" />
        <polygon
          points="70,22 92,35 92,61 70,74 48,61 48,35"
          stroke="#0D9488"
          strokeWidth="2.2"
          fill="#CCFBF1"
          fillOpacity="0.45"
        />
        <circle cx="70" cy="48" r="10" stroke="#0F766E" strokeWidth="1.5" strokeDasharray="3 2" />
        <circle cx="92" cy="35" r="3.5" fill="#0D9488" />
        <circle cx="48" cy="61" r="3.5" fill="#14B8A6" />
        <text x="98" y="72" fill="#0F766E" fontSize="10" fontWeight="700" fontFamily="monospace">
          H2O
        </text>
      </svg>
    );
  }

  if (theme === "biology") {
    return (
      <svg
        viewBox="0 0 140 100"
        fill="none"
        aria-hidden="true"
        data-subject-theme="biology"
        className={className}
      >
        <rect x="8" y="8" width="124" height="84" rx="16" fill="#ECFDF5" stroke="#A7F3D0" strokeWidth="1.5" />
        <path
          d="M42 74 C42 40, 74 22, 102 26 C98 58, 76 76, 42 74 Z"
          fill="#D1FAE5"
          stroke="#059669"
          strokeWidth="2.2"
        />
        <path d="M44 72 C62 56, 78 42, 98 28" stroke="#047857" strokeWidth="1.8" strokeLinecap="round" />
        <path d="M62 56 L58 44 M76 44 L86 48" stroke="#10B981" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }

  if (theme === "language") {
    return (
      <svg
        viewBox="0 0 140 100"
        fill="none"
        aria-hidden="true"
        data-subject-theme="language"
        className={className}
      >
        <rect x="8" y="8" width="124" height="84" rx="16" fill="#FFFBEB" stroke="#FDE68A" strokeWidth="1.5" />
        <path
          d="M28 32 C44 28, 58 30, 70 38 C82 30, 96 28, 112 32 L112 72 C96 68, 82 70, 70 76 C58 70, 44 68, 28 72 Z"
          fill="#FFFFFF"
          stroke="#D97706"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <line x1="70" y1="38" x2="70" y2="76" stroke="#F59E0B" strokeWidth="1.8" />
        <line x1="38" y1="45" x2="60" y2="47" stroke="#FCD34D" strokeWidth="2" strokeLinecap="round" />
        <line x1="38" y1="55" x2="58" y2="57" stroke="#FCD34D" strokeWidth="2" strokeLinecap="round" />
        <line x1="80" y1="47" x2="102" y2="45" stroke="#FCD34D" strokeWidth="2" strokeLinecap="round" />
        <line x1="82" y1="57" x2="102" y2="55" stroke="#FCD34D" strokeWidth="2" strokeLinecap="round" />
      </svg>
    );
  }

  if (theme === "humanities") {
    return (
      <svg
        viewBox="0 0 140 100"
        fill="none"
        aria-hidden="true"
        data-subject-theme="humanities"
        className={className}
      >
        <rect x="8" y="8" width="124" height="84" rx="16" fill="#FFF7ED" stroke="#FED7AA" strokeWidth="1.5" />
        <circle cx="70" cy="50" r="24" fill="#FFFFFF" stroke="#EA580C" strokeWidth="2" />
        <ellipse cx="70" cy="50" rx="11" ry="24" stroke="#FB923C" strokeWidth="1.5" />
        <line x1="46" y1="50" x2="94" y2="50" stroke="#FB923C" strokeWidth="1.5" />
        <path d="M51 37 Q70 43 89 37" stroke="#FDBA74" strokeWidth="1.4" fill="none" />
        <path d="M51 63 Q70 57 89 63" stroke="#FDBA74" strokeWidth="1.4" fill="none" />
      </svg>
    );
  }

  return (
    <svg
      viewBox="0 0 140 100"
      fill="none"
      aria-hidden="true"
      data-subject-theme="general"
      className={className}
    >
      <rect x="8" y="8" width="124" height="84" rx="16" fill="#F0FDF4" stroke="#BBF7D0" strokeWidth="1.5" />
      <circle cx="70" cy="50" r="22" fill="#FFFFFF" stroke="#10B981" strokeWidth="2" />
      <polygon points="70,32 76,50 70,68 64,50" fill="#10B981" fillOpacity="0.85" />
      <circle cx="70" cy="50" r="3" fill="#FFFFFF" />
    </svg>
  );
}
