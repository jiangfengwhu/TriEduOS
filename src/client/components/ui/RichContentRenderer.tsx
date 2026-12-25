import { Component, type ErrorInfo, lazy, memo, Suspense, useMemo, type ReactNode } from "react";
import { reportError } from "../../lib/errorReporter";

const LazyRichContentMarkdown = lazy(() => import("./RichContentMarkdown"));

/**
 * Protects currency amounts like "$50" or "原价 $50，现价 $35" from being
 * misparsed as inline LaTeX math while preserving valid math such as
 * "$a^2 + b^2 = c^2$", "$x = 3$", "$3 + 4 = 7$", and "$$...$$".
 * Also safely normalizes standalone physics/math CJK subscript notation
 * such as "V_排", "F_示", "ρ_液" into inline LaTeX "$V_{\\text{排}}$"
 * while skipping code blocks, inline code, URLs, and English snake_case identifiers.
 */
export function preprocessMathMarkdown(raw: string): string {
  if (!raw) return raw;
  const hasDollar = raw.includes("$");
  const hasUnderscore = raw.includes("_");
  if (!hasDollar && !hasUnderscore) return raw;

  // Split by fenced code blocks, inline code spans, and block math $$...$$
  const segments = raw.split(/(```[\s\S]*?```|`[^`\n]+`|\$\$[\s\S]*?\$\$)/g);

  return segments
    .map((segment, index) => {
      // Odd indices are captured code/block-math segments -> keep untouched
      if (index % 2 === 1) return segment;
      if (!segment.includes("$") && !segment.includes("_")) return segment;

      return segment
        .split("\n")
        .map((line) => normalizePhysicsSubscriptsInLine(protectCurrencyInLine(line)))
        .join("\n");
    })
    .join("");
}

/**
 * Converts standalone physics/math CJK subscript expressions (e.g. V_排, F_示, ρ_液, G_物)
 * outside existing inline $...$ math and URLs into KaTeX-safe inline math.
 * Strictly ignores English snake_case identifiers like user_id or max_score.
 */
function normalizePhysicsSubscriptsInLine(line: string): string {
  if (!line.includes("_")) return line;

  // Split out existing inline math $...$ and URLs so they remain untouched
  const parts = line.split(/((?<!\\)\$[^$\n]+?(?<!\\)\$|https?:\/\/[^\s)]+)/g);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part;
      if (!part.includes("_")) return part;

      return part.replace(
        /(?<![A-Za-z0-9_\\$])([A-Za-z\u0391-\u03C9]{1,2})_([\u4e00-\u9fff]{1,4})(?![A-Za-z0-9_])/g,
        (_match, symbol: string, sub: string) => `$${symbol}_{\\text{${sub}}}$`,
      );
    })
    .join("");
}

function protectCurrencyInLine(line: string): string {
  if (!line.includes("$")) return line;

  // First, inspect paired $...$ candidates on this line, escaping currency/prose false positives
  // and splitting into [non-math, valid-math, non-math, ...] so standalone currency checks
  // never corrupt valid inline math like "$3 + 4 = 7$".
  const tokens: Array<{ text: string; isValidMath: boolean }> = [];
  const pairedRegex = /(?<!\\)\$([^$\n]+?)(?<!\\)\$/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pairedRegex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ text: line.slice(lastIndex, match.index), isValidMath: false });
    }
    const full = match[0];
    const inner = match[1];
    const trimmed = inner.trim();

    if (!trimmed) {
      tokens.push({ text: full, isValidMath: false });
    } else if (/^\s|\s$/.test(inner)) {
      tokens.push({ text: `\\$${inner}\\$`, isValidMath: false });
    } else {
      const startsWithCurrencyNumber = /^\d[\d,]*(?:\.\d+)?(?:\s|[,，。；;、]|$)/.test(inner);
      const hasProseAfterNumber = /^\d[\d,]*(?:\.\d+)?(?:\s*[,，。；;、]|\s+[a-zA-Z\u4e00-\u9fff])/.test(
        inner,
      );
      const hasCjk = /[\u4e00-\u9fff]/.test(inner);
      const hasMathCue = /[\\^_=+\-*/<>(){}[\]|]/.test(inner);

      if (hasProseAfterNumber || (startsWithCurrencyNumber && !hasMathCue) || (hasCjk && !hasMathCue)) {
        tokens.push({ text: `\\$${inner}\\$`, isValidMath: false });
      } else {
        tokens.push({ text: full, isValidMath: true });
      }
    }

    lastIndex = match.index + full.length;
  }

  if (lastIndex < line.length) {
    tokens.push({ text: line.slice(lastIndex), isValidMath: false });
  }

  // Also escape any remaining standalone currency like "$50" or "$12.99." outside valid inline math
  return tokens
    .map((token) => {
      if (token.isValidMath) return token.text;
      return token.text.replace(
        /(?<!\\)\$(\d[\d,]*(?:\.\d+)?)(?=\s|$|[.,，。；;!?！？)）\]】])/g,
        (_full, amount: string) => `\\$${amount}`,
      );
    })
    .join("");
}

interface MarkdownBoundaryProps {
  fallbackText: string;
  className?: string;
  children: ReactNode;
}

interface MarkdownBoundaryState {
  hasError: boolean;
}

class MarkdownErrorBoundary extends Component<MarkdownBoundaryProps, MarkdownBoundaryState> {
  state: MarkdownBoundaryState = { hasError: false };

  static getDerivedStateFromError(): MarkdownBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    reportError({
      error,
      errorType: "MarkdownErrorBoundary",
      message: error?.message || "Markdown render failed",
      stack: error?.stack,
      componentStack: info.componentStack ?? undefined,
    });
  }

  componentDidUpdate(prevProps: MarkdownBoundaryProps) {
    if (prevProps.fallbackText !== this.props.fallbackText && this.state.hasError) {
      this.setState({ hasError: false });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className={`whitespace-pre-wrap break-words ${this.props.className ?? ""}`}>
          {this.props.fallbackText}
        </div>
      );
    }
    return this.props.children;
  }
}

export interface RichContentRendererProps {
  content: string;
  className?: string;
  inverted?: boolean;
  compact?: boolean;
}

export const RichContentRenderer = memo(function RichContentRenderer({
  content,
  className = "",
  inverted = false,
  compact = false,
}: RichContentRendererProps) {
  const safeContent = typeof content === "string" ? content : "";
  const processed = useMemo(() => preprocessMathMarkdown(safeContent), [safeContent]);

  if (!safeContent.trim()) return null;

  return (
    <MarkdownErrorBoundary fallbackText={safeContent} className={className}>
      <div
        className={`rich-content ${inverted ? "rich-content-inverted" : ""} ${
          compact ? "text-xs" : "text-sm"
        } ${className}`}
      >
        <Suspense
          fallback={
            <div className="space-y-1.5 py-0.5" aria-busy="true" aria-label="Loading rich content">
              <div className="k12-skeleton-shimmer h-3.5 w-11/12 rounded-md" />
              <div className="k12-skeleton-shimmer h-3.5 w-3/4 rounded-md" />
            </div>
          }
        >
          <LazyRichContentMarkdown processed={processed} />
        </Suspense>
      </div>
    </MarkdownErrorBoundary>
  );
});
