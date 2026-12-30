import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveManualChunk } from "../vite.config";

const { reactMarkdownCalls, attachScrollCueSpy } = vi.hoisted(() => ({
  reactMarkdownCalls: [] as string[],
  attachScrollCueSpy: vi.fn(),
}));

vi.mock("react-markdown", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-markdown")>();
  const ActualReactMarkdown = actual.default;
  const TrackedReactMarkdown = (props: ComponentProps<typeof ActualReactMarkdown>) => {
    reactMarkdownCalls.push(typeof props.children === "string" ? props.children : "");
    return ActualReactMarkdown(props);
  };
  return {
    ...actual,
    default: TrackedReactMarkdown,
  };
});

vi.mock("@/components/ui/scroll-cue-container", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/scroll-cue-container")>();
  return {
    ...actual,
    attachScrollCueToElement: (
      el: HTMLElement,
      direction?: Parameters<typeof actual.attachScrollCueToElement>[1],
    ) => {
      attachScrollCueSpy(el, direction);
      return actual.attachScrollCueToElement(el, direction);
    },
  };
});

import { RichMarkdownMath } from "../src/client/components/ui/rich-markdown-math";
import {
  RichMarkdownMathCore,
  splitMarkdownIntoSafeBlocks,
} from "../src/client/components/ui/rich-markdown-math-core";
import { AgentExecutionTrace } from "../src/client/features/agent/AgentExecutionTrace";
import { AgentGenUICards } from "../src/client/features/agent/AgentGenUICards";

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

    it("2 处核心 AI 展示组件均已接入懒加载 RichMarkdownMath 且未直接导入 core 或 katex", () => {
      for (const relPath of [
        "src/client/features/agent/GlobalPersonalAssistant.tsx",
        "src/client/features/student/TextbookInlineAnalysisCard.tsx",
      ]) {
        const src = readFileSync(resolve(ROOT, relPath), "utf-8");
        expect(src).toContain('from "@/components/ui/rich-markdown-math"');
        expect(src).not.toContain("rich-markdown-math-core");
        expect(src).not.toContain("katex/dist/katex.min.css");
      }
    });
  });

  describe("4. 流式安全块拆分器（splitMarkdownIntoSafeBlocks）与语法边界", () => {
    it("按空行拆分普通段落并合并连续空行", () => {
      const md = "第一段介绍二次函数。\n\n\n\n第二段介绍顶点公式。\n\n第三段总结。";
      expect(splitMarkdownIntoSafeBlocks(md)).toEqual([
        "第一段介绍二次函数。",
        "第二段介绍顶点公式。",
        "第三段总结。",
      ]);
      expect(splitMarkdownIntoSafeBlocks("")).toEqual([]);
    });

    it("不会在未闭合或已闭合的围栏代码块（``` / ~~~）内部因空行断块", () => {
      const closedFence = [
        "前置说明",
        "",
        "```python",
        "def solve(a, b):",
        "",
        "    # 内部含空行与 $$ 符号",
        "    return f'$${a + b}$$'",
        "```",
        "",
        "后续结论",
      ].join("\n");
      expect(splitMarkdownIntoSafeBlocks(closedFence)).toEqual([
        "前置说明",
        "```python\ndef solve(a, b):\n\n    # 内部含空行与 $$ 符号\n    return f'$${a + b}$$'\n```",
        "后续结论",
      ]);

      const unclosedFence = [
        "前置说明",
        "",
        "~~~ts",
        "const x = 1;",
        "",
        "const y = 2;",
      ].join("\n");
      expect(splitMarkdownIntoSafeBlocks(unclosedFence)).toEqual([
        "前置说明",
        "~~~ts\nconst x = 1;\n\nconst y = 2;",
      ]);
    });

    it("不会在未闭合或已闭合的 $$ 块级公式内部因空行断块，且正确处理单行 $$ 与行内代码 `$$`", () => {
      const closedMath = [
        "推导开始，行内代码 `$$` 不应触发公式状态：",
        "",
        "$$",
        "\\begin{aligned}",
        "F &= ma \\\\",
        "",
        "a &= \\frac{F}{m}",
        "\\end{aligned}",
        "$$",
        "",
        "单行公式：",
        "",
        "$$E = mc^2$$",
        "",
        "未闭合公式：",
        "",
        "$$",
        "\\int_0^1 x^2 \\, dx",
        "",
        "+ C",
      ].join("\n");

      expect(splitMarkdownIntoSafeBlocks(closedMath)).toEqual([
        "推导开始，行内代码 `$$` 不应触发公式状态：",
        "$$\n\\begin{aligned}\nF &= ma \\\\\n\na &= \\frac{F}{m}\n\\end{aligned}\n$$",
        "单行公式：",
        "$$E = mc^2$$",
        "未闭合公式：",
        "$$\n\\int_0^1 x^2 \\, dx\n\n+ C",
      ]);
    });

    it("流式分块渲染与流式结束收敛对未闭合公式、未闭合代码块、表格与 XSS 载荷均保持安全与语义一致", () => {
      const streamingSamples = [
        "行内公式 $x^2 + 1 = 0$\n\n$$\n\\frac{1}{",
        "第一段\n\n```ts\nconst a = 1;\n\nconst b = 2;",
        [
          "合法公式：$a^2 + b^2 = c^2$",
          "",
          '<script>alert("xss-stream")</script>',
          "",
          '<iframe src="https://evil.example"></iframe>',
          "",
          '<img src="x" onerror="alert(2)" />',
          "",
          "[恶意链接](javascript:alert(3))",
          "",
          "| 项 | 值 |",
          "| --- | --- |",
          "| $U$ | 12V |",
        ].join("\n"),
      ];

      for (const sample of streamingSamples) {
        const streamingHtml = renderToStaticMarkup(
          createElement(RichMarkdownMathCore, { content: sample, isStreaming: true }),
        );
        const finalHtml = renderToStaticMarkup(
          createElement(RichMarkdownMathCore, { content: sample, isStreaming: false }),
        );

        expect(streamingHtml).toContain('data-rich-markdown-math="true"');
        expect(streamingHtml).not.toContain("<script");
        expect(streamingHtml).not.toContain("<iframe");
        expect(streamingHtml).not.toMatch(/\bonerror=/i);
        expect(streamingHtml).not.toMatch(/href="javascript:/i);

        expect(finalHtml).not.toContain("<script");
        expect(finalHtml).not.toContain("<iframe");
        expect(finalHtml).not.toMatch(/\bonerror=/i);
        expect(finalHtml).not.toMatch(/href="javascript:/i);
      }

      // 完整文档：流式态收敛为非流式态后与标准全文渲染 100% 一致
      const completeDoc = [
        "### 牛顿运动定律推导",
        "",
        "行内公式 $F = ma$ 与块级公式：",
        "",
        "$$",
        "v^2 - v_0^2 = 2as",
        "$$",
        "",
        "| 物理量 | 单位 |",
        "| --- | --- |",
        "| 位移 $s$ | m |",
        "",
        "```python",
        "def displacement(v0, a, t):",
        "    return v0 * t + 0.5 * a * t * t",
        "```",
      ].join("\n");

      const streamingFinalHtml = renderToStaticMarkup(
        createElement(RichMarkdownMathCore, { content: completeDoc, isStreaming: false }),
      );
      const baselineHtml = renderToStaticMarkup(
        createElement(RichMarkdownMathCore, { content: completeDoc }),
      );
      expect(streamingFinalHtml).toBe(baselineHtml);
    });
  });

  describe("5. 流式记忆化基准与 .katex-display 观察器延迟绑定回归保护", () => {
    class MiniNode {
      nodeType: number;
      parentNode: MiniNode | null = null;
      childNodes: MiniNode[] = [];
      ownerDocument: MiniDocument;

      constructor(nodeType: number, ownerDocument: MiniDocument) {
        this.nodeType = nodeType;
        this.ownerDocument = ownerDocument;
      }

      get firstChild(): MiniNode | null {
        return this.childNodes[0] ?? null;
      }

      get nextSibling(): MiniNode | null {
        if (!this.parentNode) return null;
        const idx = this.parentNode.childNodes.indexOf(this);
        return idx >= 0 && idx + 1 < this.parentNode.childNodes.length
          ? this.parentNode.childNodes[idx + 1]!
          : null;
      }

      appendChild(child: MiniNode): MiniNode {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        this.childNodes.push(child);
        return child;
      }

      insertBefore(newNode: MiniNode, refNode: MiniNode | null): MiniNode {
        if (!refNode) return this.appendChild(newNode);
        if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
        const idx = this.childNodes.indexOf(refNode);
        newNode.parentNode = this;
        if (idx === -1) this.childNodes.push(newNode);
        else this.childNodes.splice(idx, 0, newNode);
        return newNode;
      }

      removeChild(child: MiniNode): MiniNode {
        const idx = this.childNodes.indexOf(child);
        if (idx >= 0) {
          this.childNodes.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      }
    }

    class MiniText extends MiniNode {
      private _text: string;

      constructor(text: string, ownerDocument: MiniDocument) {
        super(3, ownerDocument);
        this._text = text;
      }

      get nodeValue(): string {
        return this._text;
      }

      set nodeValue(val: string) {
        this._text = String(val ?? "");
      }

      get textContent(): string {
        return this._text;
      }

      set textContent(val: string) {
        this._text = String(val ?? "");
      }
    }

    class MiniElement extends MiniNode {
      tagName: string;
      nodeName: string;
      namespaceURI: string;
      attributes = new Map<string, string>();
      style: Record<string, unknown> = {
        setProperty(key: string, val: string) {
          this[key] = val;
        },
        removeProperty(key: string) {
          delete this[key];
        },
      };
      scrollLeft = 0;
      scrollTop = 0;
      clientWidth = 400;
      scrollWidth = 400;
      clientHeight = 300;
      scrollHeight = 300;
      private listeners = new Map<string, Set<(e: unknown) => void>>();

      constructor(tag: string, ownerDocument: MiniDocument, ns = "http://www.w3.org/1999/xhtml") {
        super(1, ownerDocument);
        this.tagName = tag.toUpperCase();
        this.nodeName = this.tagName;
        this.namespaceURI = ns;
      }

      setAttribute(name: string, value: string): void {
        this.attributes.set(name, String(value));
      }

      getAttribute(name: string): string | null {
        return this.attributes.get(name) ?? null;
      }

      hasAttribute(name: string): boolean {
        return this.attributes.has(name);
      }

      removeAttribute(name: string): void {
        this.attributes.delete(name);
      }

      get className(): string {
        return this.attributes.get("class") ?? "";
      }

      set className(val: string) {
        this.attributes.set("class", String(val ?? ""));
      }

      get classList() {
        return {
          add: (...tokens: string[]) => {
            const set = new Set((this.getAttribute("class") ?? "").split(/\s+/).filter(Boolean));
            for (const t of tokens) {
              if (t) set.add(t);
            }
            this.setAttribute("class", Array.from(set).join(" "));
          },
          remove: (...tokens: string[]) => {
            const set = new Set((this.getAttribute("class") ?? "").split(/\s+/).filter(Boolean));
            for (const t of tokens) {
              set.delete(t);
            }
            this.setAttribute("class", Array.from(set).join(" "));
          },
          contains: (token: string) =>
            (this.getAttribute("class") ?? "").split(/\s+/).includes(token),
        };
      }

      addEventListener(type: string, cb: (e: unknown) => void): void {
        let set = this.listeners.get(type);
        if (!set) {
          set = new Set();
          this.listeners.set(type, set);
        }
        set.add(cb);
      }

      removeEventListener(type: string, cb: (e: unknown) => void): void {
        this.listeners.get(type)?.delete(cb);
      }

      getListenerCount(type: string): number {
        return this.listeners.get(type)?.size ?? 0;
      }

      querySelectorAll(selector: string): MiniElement[] {
        const results: MiniElement[] = [];
        const walk = (node: MiniNode) => {
          for (const child of node.childNodes) {
            if (child instanceof MiniElement) {
              if (selector.startsWith(".") && child.classList.contains(selector.slice(1))) {
                results.push(child);
              }
              walk(child);
            }
          }
        };
        walk(this);
        return results;
      }

      get textContent(): string {
        return this.childNodes.map((c) => (c instanceof MiniText || c instanceof MiniElement ? c.textContent : "")).join("");
      }

      set textContent(val: string) {
        this.childNodes = [];
        if (val) {
          this.appendChild(new MiniText(String(val), this.ownerDocument));
        }
      }
    }

    class MiniDocument {
      nodeType = 9;
      body: MiniElement;
      documentElement: MiniElement;
      activeElement: MiniElement | null = null;
      defaultView: unknown = null;

      constructor() {
        this.documentElement = new MiniElement("html", this);
        this.body = new MiniElement("body", this);
        this.documentElement.appendChild(this.body);
      }

      addEventListener(): void {}

      removeEventListener(): void {}

      createElement(tag: string): MiniElement {
        return new MiniElement(tag, this);
      }

      createElementNS(ns: string, tag: string): MiniElement {
        return new MiniElement(tag, this, ns);
      }

      createTextNode(text: string): MiniText {
        return new MiniText(text, this);
      }

      createComment(_data: string): MiniNode {
        return new MiniNode(8, this);
      }
    }

    let miniDoc: MiniDocument;
    let container: MiniElement;
    let root: Root | null = null;
    let prevWindow: unknown;
    let prevDocument: unknown;
    let prevActEnv: unknown;
    let prevRaf: unknown;
    let prevCancelRaf: unknown;
    let prevResizeObserver: unknown;
    let prevMutationObserver: unknown;
    let prevHTMLElement: unknown;
    let prevElement: unknown;
    let prevNode: unknown;
    let prevHTMLIFrameElement: unknown;

    beforeEach(() => {
      reactMarkdownCalls.length = 0;
      attachScrollCueSpy.mockClear();

      miniDoc = new MiniDocument();
      container = miniDoc.createElement("div");
      miniDoc.body.appendChild(container);

      const g = globalThis as Record<string, unknown>;
      prevWindow = g.window;
      prevDocument = g.document;
      prevActEnv = g.IS_REACT_ACT_ENVIRONMENT;
      prevRaf = g.requestAnimationFrame;
      prevCancelRaf = g.cancelAnimationFrame;
      prevResizeObserver = g.ResizeObserver;
      prevMutationObserver = g.MutationObserver;
      prevHTMLElement = g.HTMLElement;
      prevElement = g.Element;
      prevNode = g.Node;
      prevHTMLIFrameElement = g.HTMLIFrameElement;

      g.IS_REACT_ACT_ENVIRONMENT = true;
      g.HTMLElement = MiniElement;
      g.Element = MiniElement;
      g.Node = MiniNode;
      g.document = miniDoc;
      const miniWindow = {
        document: miniDoc,
        HTMLElement: MiniElement,
        Element: MiniElement,
        Node: MiniNode,
        HTMLIFrameElement: class {},
        addEventListener: () => {},
        removeEventListener: () => {},
      };
      miniDoc.defaultView = miniWindow;
      g.window = miniWindow;
      g.HTMLIFrameElement = miniWindow.HTMLIFrameElement;
      g.requestAnimationFrame = (cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      };
      g.cancelAnimationFrame = () => {};
      g.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
      g.MutationObserver = class {
        observe() {}
        disconnect() {}
      };

      root = createRoot(container as unknown as Element);
    });

    afterEach(async () => {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
        root = null;
      }
      const g = globalThis as Record<string, unknown>;
      g.window = prevWindow;
      g.document = prevDocument;
      g.IS_REACT_ACT_ENVIRONMENT = prevActEnv;
      g.requestAnimationFrame = prevRaf;
      g.cancelAnimationFrame = prevCancelRaf;
      g.ResizeObserver = prevResizeObserver;
      g.MutationObserver = prevMutationObserver;
      g.HTMLElement = prevHTMLElement;
      g.Element = prevElement;
      g.Node = prevNode;
      g.HTMLIFrameElement = prevHTMLIFrameElement;
    });

    it("模拟 200 帧含 16 个块级公式的流式追加：已闭合公式块仅编译 1 次、观察器零重复绑定、总耗时显著优于全量基线", async () => {
      // 构造 16 个前置公式块（总计 32 个已闭合段落/公式块）+ 1 个活跃尾部块
      const prefixBlocks: string[] = [];
      const formulaBlocks: string[] = [];
      for (let i = 1; i <= 16; i += 1) {
        const heading = `### 推导步骤 ${i}：二次函数与微积分恒等式`;
        const formula = `$$\n\\sum_{k=1}^{${i}} k^2 = \\frac{${i}(${i}+1)(2\\cdot ${i}+1)}{6} + \\int_0^1 x^{${i}} \\, dx\n$$`;
        prefixBlocks.push(heading, formula);
        formulaBlocks.push(formula);
      }
      const prefixDoc = prefixBlocks.join("\n\n");

      // 先渲染已闭合的前缀文档（模拟流式已到达第 16 个公式后）
      const frames: string[] = [prefixDoc];
      let tail = "";
      for (let frame = 1; frame <= 200; frame += 1) {
        tail += `第${frame}字`;
        frames.push(`${prefixDoc}\n\n${tail}`);
      }

      // 1) 流式记忆化模式（isStreaming = true）
      const streamingStart = performance.now();
      for (const frameContent of frames) {
        await act(async () => {
          root?.render(
            createElement(RichMarkdownMathCore, {
              content: frameContent,
              isStreaming: true,
            }),
          );
        });
      }
      const streamingElapsedMs = performance.now() - streamingStart;

      // 验证全部 16 个已闭合公式块在整个 200 帧流式追加中各自仅编译了 1 次
      const callCountByBlock = new Map<string, number>();
      for (const block of reactMarkdownCalls) {
        callCountByBlock.set(block, (callCountByBlock.get(block) ?? 0) + 1);
      }
      for (const formula of formulaBlocks) {
        expect(callCountByBlock.get(formula)).toBe(1);
      }

      // 验证流式进行期间不触发任何 .katex-display 观察器销毁与重建
      expect(attachScrollCueSpy).toHaveBeenCalledTimes(0);

      // 2) 流式结束收敛（isStreaming: true -> false）：一次性为全部 16 个 .katex-display 完成绑定
      const finalContent = frames[frames.length - 1]!;
      await act(async () => {
        root?.render(
          createElement(RichMarkdownMathCore, {
            content: finalContent,
            isStreaming: false,
          }),
        );
      });

      const katexDisplayNodes = container.querySelectorAll(".katex-display");
      expect(katexDisplayNodes.length).toBe(16);
      expect(attachScrollCueSpy).toHaveBeenCalledTimes(16);
      for (const node of katexDisplayNodes) {
        expect(node.getListenerCount("scroll")).toBe(1);
      }

      // 3) 对比基线（未开启 isStreaming 时每帧全量重解析，取前 10 帧对比平均每帧耗时）
      await act(async () => {
        root?.unmount();
      });
      root = createRoot(container as unknown as Element);
      reactMarkdownCalls.length = 0;
      attachScrollCueSpy.mockClear();

      const baselineSampleFrames = frames.slice(0, 10);
      const baselineStart = performance.now();
      for (const frameContent of baselineSampleFrames) {
        await act(async () => {
          root?.render(
            createElement(RichMarkdownMathCore, {
              content: frameContent,
              isStreaming: false,
            }),
          );
        });
      }
      const baselineElapsedMs = performance.now() - baselineStart;

      const avgStreamingMsPerFrame = streamingElapsedMs / frames.length;
      const avgBaselineMsPerFrame = baselineElapsedMs / baselineSampleFrames.length;

      // 流式记忆化每帧均耗时应显著低于全量重解析基线（至少快 3 倍以上）
      expect(avgStreamingMsPerFrame).toBeLessThan(avgBaselineMsPerFrame * 0.35);
    }, 15_000);

    it("GlobalPersonalAssistant 透传 isStreaming 且移除冗余浅拷贝，下游追踪与卡片组件保持 React.memo 浅比较缓存", () => {
      const assistantSrc = readFileSync(
        resolve(ROOT, "src/client/features/agent/GlobalPersonalAssistant.tsx"),
        "utf-8",
      );

      expect(assistantSrc).toContain(
        "<RichMarkdownMath content={turn.content} isStreaming={isStreaming} />",
      );
      expect(assistantSrc).toContain(
        "<RichMarkdownMath content={cleanedAssistantText} isStreaming={isStreaming} />",
      );
      expect(assistantSrc).toContain(
        "<AgentExecutionTrace steps={effectiveSteps} isRunning={isStreaming} />",
      );
      expect(assistantSrc).not.toContain("steps={[...effectiveSteps]}");
      expect(assistantSrc).not.toContain("cards={[...latestResultCards]}");

      expect((AgentExecutionTrace as unknown as { $$typeof?: symbol }).$$typeof).toBe(
        Symbol.for("react.memo"),
      );
      expect((AgentGenUICards as unknown as { $$typeof?: symbol }).$$typeof).toBe(
        Symbol.for("react.memo"),
      );
    });
  });
});
