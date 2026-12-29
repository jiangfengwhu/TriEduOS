import "katex/dist/katex.min.css";
import { memo, useEffect, useRef, type ComponentProps, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeKatex from "rehype-katex";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import {
  attachScrollCueToElement,
  useScrollCue,
} from "@/components/ui/scroll-cue-container";
import { cn } from "@/lib/utils";

export interface RichMarkdownMathCoreProps {
  content: string;
  compact?: boolean;
  className?: string;
}

/**
 * 自定义 XSS 净化白名单：
 * - 基于 rehype-sanitize defaultSchema，默认过滤 <script>、<iframe>、on* 事件与 javascript: 协议；
 * - 显式放行 remark-math 生成的 math-inline / math-display / language-math 类名与代码块语言类名，
 *   再交由后续 rehype-katex 将公式节点渲染为 KaTeX DOM，避免误删公式节点。
 */
const SANITIZE_SCHEMA = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    code: [
      ...(defaultSchema.attributes?.code ?? []),
      ["className", /^language-[\w-]+$/, "language-math", "math-inline", "math-display"],
    ],
    pre: [
      ...(defaultSchema.attributes?.pre ?? []),
      ["className", /^language-[\w-]+$/],
    ],
    span: [
      ...(defaultSchema.attributes?.span ?? []),
      ["className", "math-inline", "math-display"],
    ],
    div: [
      ...(defaultSchema.attributes?.div ?? []),
      ["className", "math-inline", "math-display"],
    ],
  },
};

const REMARK_PLUGINS = [remarkGfm, remarkMath];

const REHYPE_PLUGINS = [
  [rehypeSanitize, SANITIZE_SCHEMA],
  [rehypeKatex, { throwOnError: false, strict: "ignore" }],
] as NonNullable<ComponentProps<typeof ReactMarkdown>["rehypePlugins"]>;

function MarkdownScrollPre({ children }: { children?: ReactNode }) {
  const scrollCue = useScrollCue<HTMLPreElement>("horizontal");
  return (
    <pre
      ref={scrollCue.ref}
      data-slot="markdown-pre"
      {...scrollCue.scrollCueProps}
      className={cn(
        scrollCue.scrollCueProps.className,
        "my-2 max-w-full overflow-x-auto rounded-sm border border-line-soft bg-paper-shade/60 p-2.5 font-mono text-xs leading-relaxed text-ink first:mt-0 last:mb-0 [&>code]:border-0 [&>code]:bg-transparent [&>code]:p-0",
      )}
    >
      {children}
    </pre>
  );
}

function MarkdownScrollTable({ children }: { children?: ReactNode }) {
  const scrollCue = useScrollCue<HTMLDivElement>("horizontal");
  return (
    <div
      ref={scrollCue.ref}
      data-slot="markdown-table-container"
      {...scrollCue.scrollCueProps}
      className={cn(
        scrollCue.scrollCueProps.className,
        "my-2 max-w-full overflow-x-auto first:mt-0 last:mb-0",
      )}
    >
      <table className="w-full border-collapse border border-line-soft text-left text-xs">
        {children}
      </table>
    </div>
  );
}

function buildMarkdownComponents(compact: boolean): Components {
  return {
    p: ({ children }) => (
      <p className={cn(compact ? "my-1" : "my-1.5", "first:mt-0 last:mb-0 leading-relaxed")}>
        {children}
      </p>
    ),
    h1: ({ children }) => (
      <h1
        className={cn(
          "font-bold text-ink first:mt-0",
          compact ? "mt-2 mb-1 text-sm" : "mt-3 mb-1.5 text-base",
        )}
      >
        {children}
      </h1>
    ),
    h2: ({ children }) => (
      <h2
        className={cn(
          "font-bold text-ink first:mt-0",
          compact ? "mt-2 mb-1 text-sm" : "mt-2.5 mb-1 text-sm",
        )}
      >
        {children}
      </h2>
    ),
    h3: ({ children }) => (
      <h3
        className={cn(
          "font-semibold text-ink first:mt-0",
          compact ? "mt-1.5 mb-1 text-xs" : "mt-2 mb-1 text-sm",
        )}
      >
        {children}
      </h3>
    ),
    h4: ({ children }) => (
      <h4 className="mt-2 mb-1 text-xs font-semibold text-ink first:mt-0">{children}</h4>
    ),
    ul: ({ children }) => (
      <ul
        className={cn(
          "list-disc pl-5 first:mt-0 last:mb-0",
          compact ? "my-1 space-y-0.5" : "my-1.5 space-y-1",
        )}
      >
        {children}
      </ul>
    ),
    ol: ({ children }) => (
      <ol
        className={cn(
          "list-decimal pl-5 first:mt-0 last:mb-0",
          compact ? "my-1 space-y-0.5" : "my-1.5 space-y-1",
        )}
      >
        {children}
      </ol>
    ),
    li: ({ children }) => <li className="leading-relaxed">{children}</li>,
    blockquote: ({ children }) => (
      <blockquote className="my-2 rounded-r-sm border-l-2 border-line-soft bg-paper-shade/60 py-1 pr-2.5 pl-3 text-ink-soft first:mt-0 last:mb-0">
        {children}
      </blockquote>
    ),
    pre: ({ children }) => <MarkdownScrollPre>{children}</MarkdownScrollPre>,
    code: ({ className, children, ...props }) => (
      <code
        className={cn(
          "rounded-sm border border-line-soft/60 bg-paper-shade/60 px-1 py-0.5 font-mono text-xs text-ink",
          className,
        )}
        {...props}
      >
        {children}
      </code>
    ),
    table: ({ children }) => <MarkdownScrollTable>{children}</MarkdownScrollTable>,
    thead: ({ children }) => <thead className="bg-paper-shade/60 text-ink">{children}</thead>,
    th: ({ children }) => (
      <th className="border border-line-soft px-2.5 py-1.5 font-semibold text-ink">{children}</th>
    ),
    td: ({ children }) => (
      <td className="border border-line-soft px-2.5 py-1.5 text-ink-soft">{children}</td>
    ),
    hr: () => <hr className="my-2.5 border-line-soft" />,
    strong: ({ children }) => <strong className="font-semibold text-ink">{children}</strong>,
    a: ({ href, children }) => {
      const isExternal = typeof href === "string" && /^https?:\/\//i.test(href);
      return (
        <a
          href={href}
          target={isExternal ? "_blank" : undefined}
          rel={isExternal ? "noopener noreferrer" : undefined}
          className="text-ink-you underline underline-offset-2 hover:text-ink"
        >
          {children}
        </a>
      );
    },
  };
}

const DEFAULT_COMPONENTS = buildMarkdownComponents(false);
const COMPACT_COMPONENTS = buildMarkdownComponents(true);

export const RichMarkdownMathCore = memo(function RichMarkdownMathCore({
  content,
  compact = false,
  className,
}: RichMarkdownMathCoreProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!content) return;
    const root = rootRef.current;
    if (!root || typeof root.querySelectorAll !== "function") return;
    const cleanups: Array<() => void> = [];
    const nodes = root.querySelectorAll(".katex-display");
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (node) {
        cleanups.push(attachScrollCueToElement(node as HTMLElement, "horizontal"));
      }
    }
    return () => {
      for (const cleanup of cleanups) {
        cleanup();
      }
    };
  }, [content, compact]);

  if (!content) return null;

  return (
    <div
      ref={rootRef}
      data-rich-markdown-math="true"
      className={cn(
        "min-w-0 max-w-full break-words font-sans text-ink",
        compact ? "text-xs leading-relaxed" : "text-sm leading-relaxed",
        "[&_.katex]:text-current [&_.katex-display]:my-2 [&_.katex-display]:max-w-full [&_.katex-display]:overflow-x-auto [&_.katex-display]:overflow-y-hidden [&_.katex-display]:py-1",
        className,
      )}
    >
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        components={compact ? COMPACT_COMPONENTS : DEFAULT_COMPONENTS}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});

export default RichMarkdownMathCore;
