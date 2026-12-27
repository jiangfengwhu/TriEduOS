import "katex/dist/katex.min.css";
import "katex/contrib/mhchem";
import { lazy, memo, Suspense, useMemo } from "react";
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import rehypeKatex from "rehype-katex";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import type { JsxGraphCanvasConfig } from "../stem/JsxGraphGeometryCanvas";
import { validateAndSanitizeJsxGraphConfig } from "../stem/jsxGraphSanitizer";
import type { MafsCanvasConfig } from "../stem/MafsFunctionCanvas";
import type { MatterPhysicsConfig } from "../stem/MatterPhysicsCanvas";
import { useI18n } from "../../i18n/context";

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

function useSafeLocale(): "zh-CN" | "en" {
  try {
    return useI18n().locale;
  } catch {
    if (typeof document !== "undefined" && document.documentElement.lang === "en") {
      return "en";
    }
    return "zh-CN";
  }
}

export const StemCanvasBlock = memo(function StemCanvasBlock({
  kind,
  rawCode,
}: {
  kind: StemCanvasKind;
  rawCode: string;
}) {
  const isEn = useSafeLocale() === "en";
  const { parsed, jsxValidation } = useMemo(() => {
    let nextParsed: Record<string, unknown> | null = null;
    try {
      const obj = JSON.parse(rawCode.trim() || "{}");
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        nextParsed = obj as Record<string, unknown>;
      }
    } catch {
      nextParsed = null;
    }

    const nextJsxValidation =
      kind === "jsxgraph" && nextParsed
        ? validateAndSanitizeJsxGraphConfig(nextParsed)
        : null;

    return { parsed: nextParsed, jsxValidation: nextJsxValidation };
  }, [kind, rawCode]);

  if (!parsed) {
    return (
      <div className="my-2 rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-3 text-xs text-[var(--tone-warning-ink)]">
        <p className="font-semibold">
          {isEn
            ? "Failed to parse STEM canvas config (showing raw config fallback)"
            : "学科画布配置解析失败（已降级展示原始配置）"}
        </p>
        <pre className="mt-1.5 overflow-x-auto rounded bg-[var(--surface-card)] p-2 font-mono text-xs text-[var(--ink-primary)]">
          {rawCode}
        </pre>
      </div>
    );
  }

  let validatedJsxGraphConfig: JsxGraphCanvasConfig | null = null;
  if (kind === "jsxgraph") {
    if (!jsxValidation || !jsxValidation.ok) {
      return (
        <div
          role="alert"
          className="my-2 rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-3 text-xs text-[var(--tone-warning-ink)]"
        >
          <p className="font-semibold">
            {isEn
              ? "Geometry canvas config blocked by security validation (read-only fallback)"
              : "几何画布配置未通过安全校验（已安全降级为只读提示）"}
          </p>
          <p className="mt-1 text-xs opacity-90">{jsxValidation?.error}</p>
        </div>
      );
    }
    validatedJsxGraphConfig = jsxValidation.config;
  }

  return (
    <Suspense
      fallback={
        <div className="my-3 flex h-44 items-center justify-center rounded-[var(--ll-radius-card)] border border-[var(--ll-border)] bg-[var(--ll-paper-2)] text-xs text-[var(--ll-ink-soft)]">
          {isEn ? "Loading interactive STEM canvas..." : "正在按需加载交互式学科画布…"}
        </div>
      }
    >
      {kind === "mafs" ? (
        <LazyMafsCanvas config={parsed as MafsCanvasConfig} />
      ) : kind === "jsxgraph" && validatedJsxGraphConfig ? (
        <LazyJsxGraphCanvas config={validatedJsxGraphConfig} />
      ) : (
        <LazyMatterPhysicsCanvas config={parsed as MatterPhysicsConfig} />
      )}
    </Suspense>
  );
});

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function isSafeHref(href: string | undefined): boolean {
  if (!href) return false;
  const trimmed = href.trim();
  if (!trimmed) return false;
  if (hasControlChar(trimmed)) return false;
  if (trimmed.startsWith("#")) return true;
  if (trimmed.startsWith("/")) {
    const lowerPath = trimmed.toLowerCase();
    if (
      lowerPath.startsWith("//") ||
      lowerPath.startsWith("/\\") ||
      lowerPath.startsWith("/%5c") ||
      lowerPath.startsWith("/%2f")
    ) {
      return false;
    }
    return true;
  }
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("http://") ||
    lower.startsWith("https://") ||
    lower.startsWith("mailto:")
  ) {
    return true;
  }
  return false;
}

const KATEX_MATHML_TAGS = [
  "math",
  "semantics",
  "mrow",
  "mi",
  "mo",
  "mn",
  "ms",
  "mtext",
  "mspace",
  "msqrt",
  "mroot",
  "mfrac",
  "msup",
  "msub",
  "msubsup",
  "mover",
  "munder",
  "munderover",
  "mtable",
  "mtr",
  "mtd",
  "mpadded",
  "mphantom",
  "mstyle",
  "menclose",
  "annotation",
];

const KATEX_SVG_TAGS = ["svg", "path", "line", "rect", "g"];

export const MARKDOWN_SANITIZE_SCHEMA = {
  ...defaultSchema,
  tagNames: [
    ...(defaultSchema.tagNames ?? []),
    ...KATEX_MATHML_TAGS,
    ...KATEX_SVG_TAGS,
  ],
  protocols: {
    ...defaultSchema.protocols,
    href: ["http", "https", "mailto"],
  },
  attributes: {
    ...defaultSchema.attributes,
    "*": [...(defaultSchema.attributes?.["*"] ?? []), "ariaHidden", "ariaLabel"],
    code: [
      ...(defaultSchema.attributes?.code ?? []),
      ["className", /^language-[a-z0-9_-]+$/i, "math-inline", "math-display"],
    ],
    span: [
      ...(defaultSchema.attributes?.span ?? []),
      ["className", /^[a-z0-9_-]+$/i],
      "style",
    ],
    div: [
      ...(defaultSchema.attributes?.div ?? []),
      ["className", /^(?:katex|math)[a-z0-9_-]*$/i],
    ],
    math: ["xmlns", "display"],
    annotation: ["encoding"],
    mfrac: ["linethickness"],
    mspace: ["width", "height", "depth"],
    mstyle: ["mathvariant", "scriptlevel", "displaystyle"],
    mo: ["fence", "separator", "stretchy", "symmetric", "lspace", "rspace", "minsize", "maxsize"],
    mtable: ["columnalign", "rowspacing", "columnspacing"],
    mtd: ["columnalign", "columnspan", "rowspan"],
    svg: ["xmlns", "width", "height", "viewBox", "preserveAspectRatio", "focusable"],
    path: ["d"],
    line: ["x1", "y1", "x2", "y2", "stroke", "strokeWidth"],
    rect: ["x", "y", "width", "height", "fill"],
  },
};

const REMARK_PLUGINS: NonNullable<Options["remarkPlugins"]> = [
  remarkGfm,
  [remarkMath, { singleDollarTextMath: true }],
];

const REHYPE_PLUGINS: NonNullable<Options["rehypePlugins"]> = [
  [rehypeKatex, { throwOnError: false, strict: false, trust: false, errorColor: "#b45309" }],
  [rehypeSanitize, MARKDOWN_SANITIZE_SCHEMA],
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
    <div className="my-2 overflow-x-auto rounded-[var(--ll-radius-control)] border border-[var(--ll-border-subtle)]">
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
