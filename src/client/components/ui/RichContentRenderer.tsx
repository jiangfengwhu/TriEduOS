import "katex/dist/katex.min.css";
import "katex/dist/contrib/mhchem.js";
import "katex/contrib/mhchem";
import { Component, lazy, Suspense, type ReactNode } from "react";

if (typeof document !== "undefined") {
  void import("katex/contrib/copy-tex");
}
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import type { JsxGraphCanvasConfig } from "../stem/JsxGraphGeometryCanvas";
import type { MafsCanvasConfig } from "../stem/MafsFunctionCanvas";
import type { MatterPhysicsConfig } from "../stem/MatterPhysicsCanvas";

const LazyMafsCanvas = lazy(() => import("../stem/MafsFunctionCanvas"));
const LazyJsxGraphCanvas = lazy(() => import("../stem/JsxGraphGeometryCanvas"));
const LazyMatterPhysicsCanvas = lazy(() => import("../stem/MatterPhysicsCanvas"));

type StemCanvasKind = "mafs" | "jsxgraph" | "matter";

function detectStemCanvasLanguage(className?: string): StemCanvasKind | null {
  if (!className) return null;
  const match = className.match(/language-([a-z0-9_-]+)/i);
  if (!match) return null;
  const lang = match[1].toLowerCase();
  if (lang === "mafs" || lang === "stem-mafs") return "mafs";
  if (lang === "jsxgraph" || lang === "stem-jsxgraph" || lang === "geometry") return "jsxgraph";
  if (lang === "matter" || lang === "physics" || lang === "stem-physics") return "matter";
  return null;
}

function StemCanvasBlock({ kind, rawCode }: { kind: StemCanvasKind; rawCode: string }) {
  let parsed: Record<string, unknown> | null = null;
  try {
    const obj = JSON.parse(rawCode.trim() || "{}");
    if (obj && typeof obj === "object" && !Array.isArray(obj)) {
      parsed = obj as Record<string, unknown>;
    }
  } catch {
    parsed = null;
  }

  if (!parsed) {
    return (
      <div className="my-2 rounded-xl border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-900">
        <p className="font-semibold">学科画布配置解析失败（已降级展示原始配置）</p>
        <pre className="mt-1.5 overflow-x-auto rounded bg-white/80 p-2 font-mono text-[11px] text-slate-700">
          {rawCode}
        </pre>
      </div>
    );
  }

  return (
    <Suspense
      fallback={
        <div className="my-3 flex h-44 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-xs text-slate-500">
          正在按需加载交互式学科画布…
        </div>
      }
    >
      {kind === "mafs" ? (
        <LazyMafsCanvas config={parsed as MafsCanvasConfig} />
      ) : kind === "jsxgraph" ? (
        <LazyJsxGraphCanvas config={parsed as JsxGraphCanvasConfig} />
      ) : (
        <LazyMatterPhysicsCanvas config={parsed as MatterPhysicsConfig} />
      )}
    </Suspense>
  );
}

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

function isSafeHref(href: string | undefined): boolean {
  if (!href) return false;
  const trimmed = href.trim().toLowerCase();
  if (!trimmed) return false;
  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("mailto:") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("#")
  ) {
    return true;
  }
  return false;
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

interface RichContentRendererProps {
  content: string;
  className?: string;
  inverted?: boolean;
  compact?: boolean;
}

export function RichContentRenderer({
  content,
  className = "",
  inverted = false,
  compact = false,
}: RichContentRendererProps) {
  const safeContent = typeof content === "string" ? content : "";
  if (!safeContent.trim()) return null;

  const processed = preprocessMathMarkdown(safeContent);

  return (
    <MarkdownErrorBoundary fallbackText={safeContent} className={className}>
      <div
        className={`rich-content ${inverted ? "rich-content-inverted" : ""} ${
          compact ? "text-xs" : "text-sm"
        } ${className}`}
      >
        <ReactMarkdown
          remarkPlugins={[remarkGfm, [remarkMath, { singleDollarTextMath: true }]]}
          rehypePlugins={[[rehypeKatex, { throwOnError: false, strict: false, errorColor: "#b45309" }]]}
          components={{
            a: ({ href, children }) => {
              if (!isSafeHref(href)) {
                return <span>{children}</span>;
              }
              return (
                <a href={href} target="_blank" rel="noopener noreferrer">
                  {children}
                </a>
              );
            },
            table: ({ children }) => (
              <div className="my-2 overflow-x-auto rounded-lg">
                <table>{children}</table>
              </div>
            ),
            pre: ({ children }) => {
              // If the child <code> is a declarative STEM canvas block, unwrap <pre>
              const childEl = Array.isArray(children) ? children[0] : children;
              if (
                childEl &&
                typeof childEl === "object" &&
                "props" in childEl &&
                detectStemCanvasLanguage(
                  (childEl as { props?: { className?: string } }).props?.className,
                )
              ) {
                return <>{children}</>;
              }
              return <pre>{children}</pre>;
            },
            code: ({ className: codeClassName, children, ...props }) => {
              const stemKind = detectStemCanvasLanguage(codeClassName);
              if (stemKind) {
                const rawText = Array.isArray(children)
                  ? children.map(String).join("")
                  : String(children ?? "");
                return <StemCanvasBlock kind={stemKind} rawCode={rawText} />;
              }
              return (
                <code className={codeClassName} {...props}>
                  {children}
                </code>
              );
            },
          }}
        >
          {processed}
        </ReactMarkdown>
      </div>
    </MarkdownErrorBoundary>
  );
}
