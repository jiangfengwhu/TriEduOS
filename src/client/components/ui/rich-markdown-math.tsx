import { lazy, memo, Suspense } from "react";
import { cn } from "@/lib/utils";
import type { RichMarkdownMathCoreProps } from "./rich-markdown-math-core";

export type RichMarkdownMathProps = RichMarkdownMathCoreProps;

const LazyRichMarkdownMathCore = lazy(() => import("./rich-markdown-math-core"));

/**
 * 懒加载 Markdown + KaTeX 数学公式渲染组件：
 * - 通过 React.lazy 将 react-markdown / remark / rehype / katex 样式隔离至异步 markdown-vendor 分包，不污染首屏主包；
 * - 通过 React.memo 阻止上游无关重渲染穿透至底层 ReactMarkdown 与 rehype-katex 同步解析链路；
 * - 异步加载阶段与服务端静态渲染（renderToStaticMarkup）均通过 Suspense 回退为纯文本 whitespace-pre-wrap，零空白闪烁。
 */
export const RichMarkdownMath = memo(function RichMarkdownMath({
  content,
  compact = false,
  inline = false,
  className,
  isStreaming = false,
}: RichMarkdownMathProps) {
  if (!content) return null;

  const FallbackTag = inline ? "span" : "div";

  return (
    <Suspense
      fallback={
        <FallbackTag
          data-rich-markdown-fallback="true"
          className={cn(
            inline
              ? "inline min-w-0 max-w-full whitespace-pre-wrap break-words font-sans text-current"
              : "min-w-0 max-w-full whitespace-pre-wrap break-words font-sans text-ink",
            compact || inline ? "text-xs leading-relaxed" : "text-sm leading-relaxed",
            className,
          )}
        >
          {content}
        </FallbackTag>
      }
    >
      <LazyRichMarkdownMathCore
        content={content}
        compact={compact}
        inline={inline}
        className={className}
        isStreaming={isStreaming}
      />
    </Suspense>
  );
});

export default RichMarkdownMath;
