import "katex/dist/katex.min.css";
import "katex/dist/contrib/mhchem.js";
import "katex/contrib/mhchem";
import { lazy, memo, Suspense } from "react";
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import type { JsxGraphCanvasConfig } from "../stem/JsxGraphGeometryCanvas";
import type { MafsCanvasConfig } from "../stem/MafsFunctionCanvas";
import type { MatterPhysicsConfig } from "../stem/MatterPhysicsCanvas";

if (typeof document !== "undefined") {
  void import("katex/contrib/copy-tex");
}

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

const REMARK_PLUGINS: NonNullable<Options["remarkPlugins"]> = [
  remarkGfm,
  [remarkMath, { singleDollarTextMath: true }],
];

const REHYPE_PLUGINS: NonNullable<Options["rehypePlugins"]> = [
  [rehypeKatex, { throwOnError: false, strict: false, errorColor: "#b45309" }],
];

const MARKDOWN_COMPONENTS: Components = {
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
    const childEl = Array.isArray(children) ? children[0] : children;
    if (
      childEl &&
      typeof childEl === "object" &&
      "props" in childEl &&
      detectStemCanvasLanguage((childEl as { props?: { className?: string } }).props?.className)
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
};

export interface RichContentMarkdownProps {
  processed: string;
}

const RichContentMarkdown = memo(function RichContentMarkdown({
  processed,
}: RichContentMarkdownProps) {
  return (
    <ReactMarkdown
      remarkPlugins={REMARK_PLUGINS}
      rehypePlugins={REHYPE_PLUGINS}
      components={MARKDOWN_COMPONENTS}
    >
      {processed}
    </ReactMarkdown>
  );
});

export default RichContentMarkdown;
