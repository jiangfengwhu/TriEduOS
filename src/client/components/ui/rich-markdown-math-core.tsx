import "katex/dist/katex.min.css";
import {
  createContext,
  lazy,
  memo,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeKatex from "rehype-katex";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import {
  attachScrollCueToElement,
  useScrollCue,
} from "@/components/ui/scroll-cue-container";
import { detectDocumentPreviewKind } from "@/features/shared/document-preview-utils";
import { useLazyOverlayMount, useRetainedOverlayData } from "@/hooks/use-lazy-overlay-mount";
import { cn } from "@/lib/utils";

const LazyInAppDocumentPreviewDialog = lazy(() =>
  import("@/features/shared/InAppDocumentPreviewDialog").then((m) => ({
    default: m.InAppDocumentPreviewDialog,
  })),
);
const LazyInAppWebPreviewDialog = lazy(() =>
  import("@/features/shared/InAppWebPreviewDialog").then((m) => ({
    default: m.InAppWebPreviewDialog,
  })),
);

interface MarkdownPreviewTarget {
  href: string;
  title: string;
  kind: "document" | "web";
}

const MarkdownLinkOpenContext = createContext<((target: MarkdownPreviewTarget) => void) | null>(
  null,
);

function shouldOpenInAppDocument(href: string): boolean {
  if (/\/api\/storage\/download\b/i.test(href) || /\/api\/textbooks\/[^/]+\/pdf\b/i.test(href)) {
    return true;
  }
  const detected = detectDocumentPreviewKind({ url: href });
  return detected !== "binary";
}

function MarkdownAnchor({
  href,
  children,
}: {
  href?: string;
  children?: ReactNode;
}) {
  const openLink = useContext(MarkdownLinkOpenContext);
  const resolvedHref = typeof href === "string" ? href.trim() : "";
  const isExternal = /^https?:\/\//i.test(resolvedHref);
  const isDocument = resolvedHref ? shouldOpenInAppDocument(resolvedHref) : false;

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!resolvedHref || !openLink) return;
    if (isDocument) {
      event.preventDefault();
      openLink({
        href: resolvedHref,
        title: typeof children === "string" ? children : "",
        kind: "document",
      });
      return;
    }
    if (isExternal) {
      event.preventDefault();
      openLink({
        href: resolvedHref,
        title: typeof children === "string" ? children : "",
        kind: "web",
      });
    }
  };

  return (
    <a
      href={resolvedHref || undefined}
      rel={isExternal ? "noopener noreferrer" : undefined}
      onClick={handleClick}
      className="text-ink-you underline underline-offset-2 hover:text-ink"
    >
      {children}
    </a>
  );
}

export interface RichMarkdownMathCoreProps {
  content: string;
  compact?: boolean;
  inline?: boolean;
  className?: string;
  isStreaming?: boolean;
}

function countUnescapedDoubleDollars(line: string, inMathBlock: boolean): number {
  let count = 0;
  let inInlineCode = false;
  let inlineTickLen = 0;
  let i = 0;

  while (i < line.length) {
    const ch = line[i];
    if (ch === "\\" && !inInlineCode) {
      i += 2;
      continue;
    }
    if (!inMathBlock && ch === "`") {
      let tickLen = 1;
      while (i + tickLen < line.length && line[i + tickLen] === "`") {
        tickLen += 1;
      }
      if (!inInlineCode) {
        inInlineCode = true;
        inlineTickLen = tickLen;
      } else if (tickLen === inlineTickLen) {
        inInlineCode = false;
        inlineTickLen = 0;
      }
      i += tickLen;
      continue;
    }
    if (!inInlineCode && ch === "$" && line[i + 1] === "$") {
      count += 1;
      i += 2;
      continue;
    }
    i += 1;
  }

  return count;
}

/**
 * 安全段落块拆分器：
 * - 流式输出期间按空行边界切分文档，同时追踪未闭合的围栏代码块（``` / ~~~）与 $$ 块级公式，
 *   避免在代码块或公式内部错误断块；
 * - 连续空行自动合并，未闭合的围栏或公式完整保留在最后一个活跃尾部块中。
 */
export function splitMarkdownIntoSafeBlocks(content: string): string[] {
  if (!content) return [];
  const lines = content.split("\n");
  const blocks: string[] = [];
  let currentLines: string[] = [];
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let inMathBlock = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (inFence) {
      currentLines.push(line);
      const closeMatch = /^(`{3,}|~{3,})$/.exec(trimmed);
      if (closeMatch && closeMatch[1]![0] === fenceChar && closeMatch[1]!.length >= fenceLen) {
        inFence = false;
        fenceChar = "";
        fenceLen = 0;
      }
      continue;
    }

    if (!inMathBlock) {
      const openMatch = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
      if (openMatch) {
        const marker = openMatch[1]!;
        const info = openMatch[2] ?? "";
        const char = marker[0]!;
        if (!(char === "`" && info.includes("`"))) {
          inFence = true;
          fenceChar = char;
          fenceLen = marker.length;
          currentLines.push(line);
          continue;
        }
      }
    }

    if (!inMathBlock && trimmed === "") {
      if (currentLines.length > 0) {
        blocks.push(currentLines.join("\n"));
        currentLines = [];
      }
      continue;
    }

    currentLines.push(line);

    const doubleDollarCount = countUnescapedDoubleDollars(line, inMathBlock);
    if (doubleDollarCount % 2 === 1) {
      inMathBlock = !inMathBlock;
    }
  }

  if (currentLines.length > 0) {
    blocks.push(currentLines.join("\n"));
  }

  return blocks;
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

function buildMarkdownComponents(compact: boolean, inline = false): Components {
  return {
    p: ({ children }) =>
      inline ? (
        <span className="inline leading-relaxed">{children}</span>
      ) : (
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
    a: ({ href, children }) => <MarkdownAnchor href={href}>{children}</MarkdownAnchor>,
  };
}

const DEFAULT_COMPONENTS = buildMarkdownComponents(false, false);
const COMPACT_COMPONENTS = buildMarkdownComponents(true, false);
const INLINE_COMPONENTS = buildMarkdownComponents(true, true);

interface MemoizedMarkdownBlockProps {
  content: string;
  compact: boolean;
}

const MemoizedMarkdownBlock = memo(function MemoizedMarkdownBlock({
  content,
  compact,
}: MemoizedMarkdownBlockProps) {
  return (
    <ReactMarkdown
      remarkPlugins={REMARK_PLUGINS}
      rehypePlugins={REHYPE_PLUGINS}
      components={compact ? COMPACT_COMPONENTS : DEFAULT_COMPONENTS}
    >
      {content}
    </ReactMarkdown>
  );
});

export const RichMarkdownMathCore = memo(function RichMarkdownMathCore({
  content,
  compact = false,
  inline = false,
  className,
  isStreaming = false,
}: RichMarkdownMathCoreProps) {
  const rootRef = useRef<HTMLElement | null>(null);
  const attachedScrollCuesRef = useRef<Map<HTMLElement, () => void>>(new Map());
  const [previewTarget, setPreviewTarget] = useState<MarkdownPreviewTarget | null>(null);
  const retainedPreviewTarget = useRetainedOverlayData(previewTarget);
  const previewMounted = useLazyOverlayMount(Boolean(previewTarget));

  const handleOpenLink = useCallback((target: MarkdownPreviewTarget) => {
    setPreviewTarget(target);
  }, []);

  const streamingBlocks = useMemo(
    () => (isStreaming ? splitMarkdownIntoSafeBlocks(content) : null),
    [content, isStreaming],
  );

  useEffect(() => {
    const attached = attachedScrollCuesRef.current;

    if (!content) {
      for (const cleanup of attached.values()) {
        cleanup();
      }
      attached.clear();
      return;
    }

    // 流式输出期间跳过 .katex-display 观察器全量重绑，待流式结束后一次性完成绑定
    if (isStreaming) return;

    const root = rootRef.current;
    if (!root || typeof root.querySelectorAll !== "function") return;

    const currentNodes = new Set<HTMLElement>();
    const nodes = root.querySelectorAll(".katex-display");
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i] as HTMLElement | undefined;
      if (node) {
        currentNodes.add(node);
      }
    }

    for (const [el, cleanup] of attached.entries()) {
      if (!currentNodes.has(el)) {
        cleanup();
        attached.delete(el);
      }
    }

    for (const node of currentNodes) {
      if (!attached.has(node)) {
        attached.set(node, attachScrollCueToElement(node, "horizontal"));
      }
    }
  }, [content, compact, isStreaming]);

  useEffect(() => {
    const attached = attachedScrollCuesRef.current;
    return () => {
      for (const cleanup of attached.values()) {
        cleanup();
      }
      attached.clear();
    };
  }, []);

  if (!content) return null;

  const resolvedComponents = inline
    ? INLINE_COMPONENTS
    : compact
      ? COMPACT_COMPONENTS
      : DEFAULT_COMPONENTS;

  return (
    <MarkdownLinkOpenContext.Provider value={handleOpenLink}>
      {inline ? (
        <span
          ref={(node) => {
            rootRef.current = node;
          }}
          data-rich-markdown-math="true"
          data-rich-markdown-inline="true"
          className={cn(
            "inline min-w-0 max-w-full break-words font-sans text-current text-xs leading-relaxed",
            "[&_.katex]:text-current [&_.katex-display]:my-1 [&_.katex-display]:max-w-full [&_.katex-display]:overflow-x-auto [&_.katex-display]:overflow-y-hidden",
            className,
          )}
        >
          <ReactMarkdown
            remarkPlugins={REMARK_PLUGINS}
            rehypePlugins={REHYPE_PLUGINS}
            components={resolvedComponents}
          >
            {content}
          </ReactMarkdown>
        </span>
      ) : (
        <div
          ref={(node) => {
            rootRef.current = node;
          }}
          data-rich-markdown-math="true"
          className={cn(
            "min-w-0 max-w-full break-words font-sans text-ink",
            compact ? "text-xs leading-relaxed" : "text-sm leading-relaxed",
            "[&_.katex]:text-current [&_.katex-display]:my-2 [&_.katex-display]:max-w-full [&_.katex-display]:overflow-x-auto [&_.katex-display]:overflow-y-hidden [&_.katex-display]:py-1",
            className,
          )}
        >
          {streamingBlocks ? (
            streamingBlocks.map((block, index) => (
              <MemoizedMarkdownBlock key={index} content={block} compact={compact} />
            ))
          ) : (
            <ReactMarkdown
              remarkPlugins={REMARK_PLUGINS}
              rehypePlugins={REHYPE_PLUGINS}
              components={resolvedComponents}
            >
              {content}
            </ReactMarkdown>
          )}
        </div>
      )}
      {previewMounted && retainedPreviewTarget ? (
        <Suspense fallback={null}>
          {retainedPreviewTarget.kind === "document" ? (
            <LazyInAppDocumentPreviewDialog
              open={Boolean(previewTarget)}
              onOpenChange={(open) => {
                if (!open) setPreviewTarget(null);
              }}
              url={retainedPreviewTarget.href}
              title={retainedPreviewTarget.title || undefined}
              testId="markdown-in-app-doc-preview-dialog"
            />
          ) : (
            <LazyInAppWebPreviewDialog
              open={Boolean(previewTarget)}
              onOpenChange={(open) => {
                if (!open) setPreviewTarget(null);
              }}
              url={retainedPreviewTarget.href}
              title={retainedPreviewTarget.title || "站内参考链接预览"}
              mode="reference"
              testId="markdown-in-app-web-preview-dialog"
            />
          )}
        </Suspense>
      ) : null}
    </MarkdownLinkOpenContext.Provider>
  );
});

export default RichMarkdownMathCore;
