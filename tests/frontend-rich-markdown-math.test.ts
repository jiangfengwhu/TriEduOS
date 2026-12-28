import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveManualChunk } from "../vite.config";
import { RichMarkdownMath } from "../src/client/components/ui/rich-markdown-math";
import { RichMarkdownMathCore } from "../src/client/components/ui/rich-markdown-math-core";
import { AgentMessageBubble } from "../src/client/features/agent/AgentMessageBubble";

const ROOT = resolve(process.cwd());

describe("RichMarkdownMath 懒加载公式与 Markdown 富文本渲染组件", () => {
  describe("1. RichMarkdownMathCore：LaTeX 数学公式与 GFM 富文本渲染", () => {
    it("原生渲染行内二次函数配方公式与块级欧姆定律分式公式", () => {
      const md = [
        "二次函数顶点式可写作 $y = a(x - h)^2 + k$，其中顶点坐标为 $(h, k)$。",
        "",
        "$$",
        "I = \\frac{U}{R}",
        "$$",
      ].join("\n");

      const html = renderToStaticMarkup(
        createElement(RichMarkdownMathCore, { content: md }),
      );

      expect(html).toContain('data-rich-markdown-math="true"');
      expect(html).toContain('class="katex"');
      expect(html).toContain('class="katex-display"');
      expect(html).toContain("mfrac");
      expect(html).toContain("二次函数顶点式可写作");
    });

    it("正确渲染 GFM 表格、标题、列表、引用块与代码块，并为表格和代码块提供横向滚动容器", () => {
      const md = [
        "### 欧姆定律物理量对照",
        "",
        "| 物理量 | 符号 | 国际单位 |",
        "| --- | --- | --- |",
        "| 电流 | $I$ | A |",
        "| 电压 | $U$ | V |",
        "| 电阻 | $R$ | $\\Omega$ |",
        "",
        "> 提示：电阻由导体自身性质决定，与电压和电流无关。",
        "",
        "行内代码 `I = U / R` 与代码块：",
        "",
        "```python",
        "def calc_current(u, r):",
        "    return u / r",
        "```",
      ].join("\n");

      const html = renderToStaticMarkup(
        createElement(RichMarkdownMathCore, { content: md }),
      );

      expect(html).toContain("<h3");
      expect(html).toContain("<table");
      expect(html).toContain("overflow-x-auto");
      expect(html).toContain("国际单位");
      expect(html).toContain("<blockquote");
      expect(html).toContain("<pre");
      expect(html).toContain("<code");
      expect(html).toContain("calc_current");
    });

    it("过滤 XSS 恶意标签、事件属性与 javascript: 链接，同时保留合法数学公式", () => {
      const malicious = [
        "安全公式：$a^2 + b^2 = c^2$",
        "",
        '<script>alert("xss")</script>',
        "",
        '<iframe src="https://evil.example/embed"></iframe>',
        "",
        '<img src="x" onerror="alert(1)" />',
        "",
        "[点击领取](javascript:alert(1))",
        "",
        "[安全文档](https://example.org/math)",
      ].join("\n");

      const html = renderToStaticMarkup(
        createElement(RichMarkdownMathCore, { content: malicious }),
      );

      expect(html).toContain('class="katex"');
      expect(html).not.toContain("<script");
      expect(html).not.toContain("<iframe");
      expect(html).not.toMatch(/\bonerror=/i);
      expect(html).not.toMatch(/href="javascript:/i);
      expect(html).toContain('href="https://example.org/math"');
      expect(html).toContain('rel="noopener noreferrer"');
    });

    it("对流式输出中的未闭合或非法 LaTeX 公式优雅降级且不抛出异常", () => {
      const brokenSamples = [
        "正在推导：$y = a(x - h)^2 +",
        "半截分式：$$\\frac{1}{$$",
        "未知宏：$$\\nonexistentcmd{x} + 1$$",
        "未闭合代码块：\n```ts\nconst x = 1;",
      ];

      for (const sample of brokenSamples) {
        const html = renderToStaticMarkup(
          createElement(RichMarkdownMathCore, { content: sample }),
        );
        expect(html).toContain('data-rich-markdown-math="true"');
        expect(html.length).toBeGreaterThan(0);
      }
    });

    it("compact 模式应用紧凑字阶与行距", () => {
      const html = renderToStaticMarkup(
        createElement(RichMarkdownMathCore, {
          content: "核心规律：$F = ma$",
          compact: true,
        }),
      );

      expect(html).toContain("text-xs");
      expect(html).toContain('class="katex"');
    });
  });

  describe("2. RichMarkdownMath 懒加载封装与 SSR 回退", () => {
    it("renderToStaticMarkup 下通过 Suspense 即时回退至纯文本 whitespace-pre-wrap，无空白闪烁", () => {
      const text = "由勾股定理得 $a^2 + b^2 = c^2$";
      const html = renderToStaticMarkup(
        createElement(RichMarkdownMath, { content: text }),
      );

      expect(html).toContain('data-rich-markdown-fallback="true"');
      expect(html).toContain("whitespace-pre-wrap");
      expect(html).toContain(text);
    });

    it("空内容返回空输出", () => {
      const html = renderToStaticMarkup(
        createElement(RichMarkdownMath, { content: "" }),
      );
      expect(html).toBe("");
    });
  });

  describe("3. Looseleaf 视觉护栏、分包路由与核心 AI 界面接入契约", () => {
    it("新增组件严格遵守 Looseleaf 视觉护栏（无 <12px、无 bg-white/backdrop-blur/gradient/slate-/transition-all）", () => {
      for (const relPath of [
        "src/client/components/ui/rich-markdown-math.tsx",
        "src/client/components/ui/rich-markdown-math-core.tsx",
      ]) {
        const src = readFileSync(resolve(ROOT, relPath), "utf-8");
        expect(src).not.toMatch(/text-\[(10|11)px\]|backdrop-blur|bg-gradient-to-|bg-white|slate-/);
        expect(src).not.toContain("transition-all");
      }
    });

    it("vite.config.ts 将 KaTeX 与 Markdown 生态依赖归入异步 markdown-vendor 分包", () => {
      expect(resolveManualChunk("/app/node_modules/katex/dist/katex.mjs")).toBe("markdown-vendor");
      expect(resolveManualChunk("/app/node_modules/react-markdown/index.js")).toBe("markdown-vendor");
      expect(resolveManualChunk("/app/node_modules/remark-math/index.js")).toBe("markdown-vendor");
      expect(resolveManualChunk("/app/node_modules/remark-gfm/index.js")).toBe("markdown-vendor");
      expect(resolveManualChunk("/app/node_modules/rehype-katex/index.js")).toBe("markdown-vendor");
      expect(resolveManualChunk("/app/node_modules/rehype-sanitize/index.js")).toBe("markdown-vendor");
    });

    it("AgentMessageBubble 静态渲染回归：助教消息走 RichMarkdownMath 渲染，用户消息与占位态保持纯文本", () => {
      const assistantHtml = renderToStaticMarkup(
        createElement(AgentMessageBubble, {
          role: "assistant",
          content: "配方步骤：$x^2 + 2x + 1 = (x + 1)^2$",
          workspaceRole: "student",
        }),
      );
      expect(
        assistantHtml.includes('data-rich-markdown-math="true"') ||
          assistantHtml.includes('data-rich-markdown-fallback="true"'),
      ).toBe(true);
      expect(assistantHtml).toContain("配方步骤：");

      const emptyAssistantHtml = renderToStaticMarkup(
        createElement(AgentMessageBubble, {
          role: "assistant",
          content: "",
          placeholder: "正在思考...",
          workspaceRole: "student",
        }),
      );
      expect(emptyAssistantHtml).not.toContain('data-rich-markdown-math="true"');
      expect(emptyAssistantHtml).not.toContain('data-rich-markdown-fallback="true"');
      expect(emptyAssistantHtml).toContain("正在思考...");

      const userHtml = renderToStaticMarkup(
        createElement(AgentMessageBubble, {
          role: "user",
          content: "$x^2 + 2x$ 怎么配方？",
          workspaceRole: "student",
        }),
      );
      expect(userHtml).not.toContain('data-rich-markdown-math="true"');
      expect(userHtml).not.toContain('data-rich-markdown-fallback="true"');
      expect(userHtml).toContain("$x^2 + 2x$ 怎么配方？");
    });

    it("4 处核心 AI 展示组件均已接入懒加载 RichMarkdownMath 且未直接导入 core 或 katex", () => {
      for (const relPath of [
        "src/client/features/agent/AgentMessageBubble.tsx",
        "src/client/features/agent/GlobalPersonalAssistant.tsx",
        "src/client/features/student/StudentTutorView.tsx",
        "src/client/features/student/TextbookInlineAnalysisCard.tsx",
      ]) {
        const src = readFileSync(resolve(ROOT, relPath), "utf-8");
        expect(src).toContain('from "@/components/ui/rich-markdown-math"');
        expect(src).not.toContain("rich-markdown-math-core");
        expect(src).not.toContain("katex/dist/katex.min.css");
      }
    });
  });
});
