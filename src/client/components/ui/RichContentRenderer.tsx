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

/**
 * Splits streaming or static Markdown into stable top-level blocks separated by
 * blank lines while keeping multi-line fenced code blocks (``` / ~~~) and
 * multi-line display math blocks ($$...$$) intact even when still unclosed.
 * Falls back to a single block when reference link or footnote definitions are
 * present so cross-block references remain valid.
 */
export function splitMarkdownIntoBlocks(raw: string): string[] {
  if (!raw || !raw.trim()) return [];

  // Preserve reference-style links and footnotes across the entire document
  if (/^[ \t]{0,3}\[[^\]]+\]:[ \t]+\S/m.test(raw)) {
    return [raw];
  }

  const lines = raw.split(/\r?\n/);
  const blocks: string[] = [];
  let currentLines: string[] = [];
  let openFence: { char: "`" | "~"; length: number } | null = null;
  let inDisplayMath = false;

  for (const line of lines) {
    if (openFence) {
      currentLines.push(line);
      const closeMatch = line.match(/^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/);
      if (
        closeMatch &&
        closeMatch[1][0] === openFence.char &&
        closeMatch[1].length >= openFence.length
      ) {
        openFence = null;
      }
      continue;
    }

    if (inDisplayMath) {
      currentLines.push(line);
      if (/(?<!\\)\$\$[ \t]*$/.test(line)) {
        inDisplayMath = false;
      }
      continue;
    }

    const fenceMatch = line.match(/^[ ]{0,3}(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const fenceSeq = fenceMatch[1];
      const fenceChar = fenceSeq[0] as "`" | "~";
      const infoString = fenceMatch[2];
      if (fenceChar === "~" || !infoString.includes("`")) {
        openFence = { char: fenceChar, length: fenceSeq.length };
        currentLines.push(line);
        continue;
      }
    }

    const trimmed = line.trim();
    if (trimmed.startsWith("$$")) {
      const rest = trimmed.slice(2);
      if (!/(?<!\\)\$\$/.test(rest)) {
        inDisplayMath = true;
      }
      currentLines.push(line);
      continue;
    }

    if (trimmed === "") {
      if (currentLines.length > 0) {
        blocks.push(currentLines.join("\n"));
        currentLines = [];
      }
      continue;
    }

    currentLines.push(line);
  }

  if (currentLines.length > 0) {
    blocks.push(currentLines.join("\n"));
  }

  return blocks;
}

const MemoizedMarkdownBlock = memo(function MemoizedMarkdownBlock({
  content,
}: {
  content: string;
}) {
  const processed = useMemo(() => preprocessMathMarkdown(content), [content]);
  return <LazyRichContentMarkdown processed={processed} />;
});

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
  const blocks = useMemo(() => splitMarkdownIntoBlocks(safeContent), [safeContent]);

  if (blocks.length === 0) return null;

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
          {blocks.map((block, index) => (
            <MemoizedMarkdownBlock key={index} content={block} />
          ))}
        </Suspense>
      </div>
    </MarkdownErrorBoundary>
  );
});
