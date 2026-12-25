import { Component, type ErrorInfo, lazy, memo, Suspense, useMemo, type ReactNode } from "react";
import { reportError } from "../../lib/errorReporter";

const LazyRichContentMarkdown = lazy(() => import("./RichContentMarkdown"));

/**
 * Protects currency amounts like "$50" or "原价 $50，现价 $35" from being
 * misparsed as inline LaTeX math while preserving valid math such as
 * "$a^2 + b^2 = c^2$", "$x = 3$", "$3 + 4 = 7$", and "$$...$$".
 */
export function preprocessMathMarkdown(raw: string): string {
  if (!raw || !raw.includes("$")) return raw;

  // Split by fenced code blocks, inline code spans, and block math $$...$$
  const segments = raw.split(/(```[\s\S]*?```|`[^`\n]+`|\$\$[\s\S]*?\$\$)/g);

  return segments
    .map((segment, index) => {
      // Odd indices are captured code/block-math segments -> keep untouched
      if (index % 2 === 1) return segment;
      if (!segment.includes("$")) return segment;

      return segment
        .split("\n")
        .map((line) => protectCurrencyInLine(line))
        .join("\n");
    })
    .join("");
}

function protectCurrencyInLine(line: string): string {
  if (!line.includes("$")) return line;

  // First, check paired $...$ candidates on this line
  let result = line.replace(/(?<!\\)\$([^$\n]+?)(?<!\\)\$/g, (full, inner: string) => {
    const trimmed = inner.trim();
    if (!trimmed) return full;

    // Leading/trailing whitespace inside $ ... $ is not valid Pandoc/remark inline math
    if (/^\s|\s$/.test(inner)) {
      return `\\$${inner}\\$`;
    }

    // If inner text starts with a currency number followed by prose (e.g. "50，现价 " or "50 and ")
    const startsWithCurrencyNumber = /^\d[\d,]*(?:\.\d+)?(?:\s|[,，。；;、]|$)/.test(inner);
    const hasProseAfterNumber = /^\d[\d,]*(?:\.\d+)?(?:\s*[,，。；;、]|\s+[a-zA-Z\u4e00-\u9fff])/.test(
      inner,
    );
    const hasCjk = /[\u4e00-\u9fff]/.test(inner);
    const hasMathCue = /[\\^_=+\-*/<>(){}[\]|]/.test(inner);

    if (hasProseAfterNumber || (startsWithCurrencyNumber && !hasMathCue) || (hasCjk && !hasMathCue)) {
      return `\\$${inner}\\$`;
    }

    return full;
  });

  // Also escape any remaining standalone currency like "$50" or "$12.99"
  result = result.replace(
    /(?<!\\)\$(\d[\d,]*(?:\.\d+)?)(?=\s|$|[,，。；;!?！？)）\]】])/g,
    (_full, amount: string) => `\\$${amount}`,
  );

  return result;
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
          fallback={<div className="whitespace-pre-wrap break-words">{safeContent}</div>}
        >
          <LazyRichContentMarkdown processed={processed} />
        </Suspense>
      </div>
    </MarkdownErrorBoundary>
  );
});
