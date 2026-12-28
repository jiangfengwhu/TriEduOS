import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { RichMarkdownMathCore } from "@/components/ui/rich-markdown-math-core";
import {
  formatGradingVersionTriggerLabel,
  GradingContentErrorBoundary,
  GradingQuizAnswersDetail,
  GradingSubmissionRichBody,
} from "@/features/teacher/TeacherAssignmentsView";

const ROOT = resolve(process.cwd());

const SAMPLE_MIXED_SUBMISSION = [
  "由配方法可得二次函数顶点式 $y = a(x - h)^2 + k$，其中顶点为 $(2, -1)$。",
  "",
  "```subject-tool",
  JSON.stringify({
    toolId: "geometry-function-board",
    title: "二次函数图像验证",
    state: {
      expressions: [{ id: "f1", expr: "x^2 - 4*x + 3", color: "#2b6cb0", visible: true }],
    },
  }),
  "```",
].join("\n");

const SAMPLE_BROKEN_TOOL_SUBMISSION = [
  "推导步骤：$I = \\frac{U}{R}$",
  "",
  "```subject-tool",
  "{ invalid json payload :::",
  "```",
  "",
  "```subject-tool",
  JSON.stringify({ toolId: "unknown-lab-v99", title: "未知学科教具", state: {} }),
  "```",
].join("\n");

describe("教师端批改工作台富文本、数学公式与互动教具只读渲染", () => {
  describe("1. 答卷正文与客观题明细只读渲染", () => {
    it("批改台正文对包含 LaTeX 公式和 subject-tool 围栏块的答卷以只读模式渲染，且不暴露编辑移除按钮", () => {
      const html = renderToStaticMarkup(
        createElement(GradingSubmissionRichBody, {
          content: SAMPLE_MIXED_SUBMISSION,
          subject: "初中数学",
          resetKey: "submission-sub-1",
          emptyText: "（该生未填写文字作答，请查看客观题或附件）",
        }),
      );

      expect(html).toContain('data-testid="grading-submission-rich-content"');
      expect(html).toContain('data-testid="subject-tool-content-renderer"');
      expect(html).toContain("二次函数顶点式");
      expect(html).toContain("只读查看");
      expect(html).toContain('data-testid="subject-tool-loading-geometry-function-board"');
      expect(html).not.toContain("移除教具块");
      expect(html).not.toContain("```subject-tool");
    });

    it("空内容或纯空白答卷保留既有空状态提示文案", () => {
      const html = renderToStaticMarkup(
        createElement(GradingSubmissionRichBody, {
          content: "   \n  ",
          subject: "初中数学",
          resetKey: "submission-empty",
          emptyText: "（该生未填写文字作答，请查看客观题或附件）",
        }),
      );

      expect(html).toContain("（该生未填写文字作答，请查看客观题或附件）");
      expect(html).not.toContain('data-testid="subject-tool-content-renderer"');
    });

    it("客观题作答明细接入 RichMarkdownMath compact 渲染并兼容空作答占位", () => {
      const html = renderToStaticMarkup(
        createElement(GradingQuizAnswersDetail, {
          resetKeyPrefix: "submission-sub-1",
          answers: [
            { questionId: "q1", answer: "$x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$" },
            { questionId: "q2", answer: "   " },
          ],
        }),
      );

      expect(html).toContain("客观题作答明细");
      expect(html).toContain('data-testid="grading-quiz-answer-q1"');
      expect(
        html.includes('data-rich-markdown-math="true"') ||
          html.includes('data-rich-markdown-fallback="true"'),
      ).toBe(true);
      expect(html).toContain("text-xs");
      expect(html).toContain('data-testid="grading-quiz-answer-q2"');
      expect(html).toContain("（未作答）");

      // 直接验证 compact 模式下公式核心渲染与 XSS 净化
      const coreHtml = renderToStaticMarkup(
        createElement(RichMarkdownMathCore, {
          content: '$F = ma$ <script>alert("xss")</script>',
          compact: true,
        }),
      );
      expect(coreHtml).toContain('class="katex"');
      expect(coreHtml).toContain("text-xs");
      expect(coreHtml).not.toContain("<script");
    });

    it("无客观题答案时不渲染明细卡片", () => {
      const html = renderToStaticMarkup(
        createElement(GradingQuizAnswersDetail, {
          resetKeyPrefix: "submission-empty-quiz",
          answers: [],
        }),
      );
      expect(html).toBe("");
    });
  });

  describe("2. 历史提交版本快照只读对照与损坏教具容错", () => {
    it("历史版本触发事件标签映射完整准确", () => {
      expect(formatGradingVersionTriggerLabel("return")).toBe("退回订正快照");
      expect(formatGradingVersionTriggerLabel("resubmit")).toBe("订正重交");
      expect(formatGradingVersionTriggerLabel("submit")).toBe("提交记录");
      expect(formatGradingVersionTriggerLabel("current")).toBe("当前版本");
      expect(formatGradingVersionTriggerLabel("regrade_snapshot")).toBe("重评快照");
      expect(formatGradingVersionTriggerLabel("manual_snapshot")).toBe("历史版本");
    });

    it("损坏的 subject-tool JSON 与未注册 toolId 在只读渲染中优雅降级且不抛出异常", () => {
      const html = renderToStaticMarkup(
        createElement(GradingSubmissionRichBody, {
          content: SAMPLE_BROKEN_TOOL_SUBMISSION,
          subject: "初中物理",
          resetKey: "version-v1",
          emptyText: "（该版本未填写文字作答）",
          testId: "grading-version-rich-content-v1",
        }),
      );

      expect(html).toContain('data-testid="grading-version-rich-content-v1"');
      expect(html).toContain('data-testid="subject-tool-content-renderer"');
      expect(html).toContain("推导步骤");
      expect(html).toContain("invalid json payload");
      expect(html).toContain("unknown-lab-v99");
    });
  });

  describe("3. GradingContentErrorBoundary 局部错误边界与跨答卷重置", () => {
    it("正常状态下透传子节点且不渲染降级提示", () => {
      const html = renderToStaticMarkup(
        createElement(GradingContentErrorBoundary, {
          resetKey: "sub-ok",
          fallbackText: "原始答卷文本",
          children: createElement("div", { "data-testid": "healthy-child" }, "正常渲染内容"),
        }),
      );

      expect(html).toContain('data-testid="healthy-child"');
      expect(html).toContain("正常渲染内容");
      expect(html).not.toContain('data-testid="grading-content-error-fallback"');
    });

    it("捕获渲染异常后回退为 whitespace-pre-wrap 原始纯文本并支持随 resetKey 切换重置", () => {
      expect(GradingContentErrorBoundary.getDerivedStateFromError()).toEqual({
        hasError: true,
      });

      const prevProps = {
        resetKey: "submission-1",
        fallbackText: "学生原始答案：\n$a^2 + b^2 = c^2$",
        children: createElement("div", null, "broken"),
      };
      const boundary = new GradingContentErrorBoundary(prevProps);
      boundary.state = { hasError: true };

      const fallbackHtml = renderToStaticMarkup(boundary.render() as React.ReactElement);
      expect(fallbackHtml).toContain('data-testid="grading-content-error-fallback"');
      expect(fallbackHtml).toContain("富文本或互动教具渲染异常，已自动回退为纯文本展示，不影响继续批改。");
      expect(fallbackHtml).toContain("重试渲染");
      expect(fallbackHtml).toContain("whitespace-pre-wrap");
      expect(fallbackHtml).toContain("学生原始答案：");
      expect(fallbackHtml).toContain("$a^2 + b^2 = c^2$");

      // 紧凑模式降级（用于客观题行内答案）
      const compactBoundary = new GradingContentErrorBoundary({
        resetKey: "quiz-1",
        fallbackText: "$\\frac{1}{2}$",
        compact: true,
        children: createElement("span", null, "broken"),
      });
      compactBoundary.state = { hasError: true };
      const compactHtml = renderToStaticMarkup(compactBoundary.render() as React.ReactElement);
      expect(compactHtml).toContain("已降级纯文本");
      expect(compactHtml).toContain("whitespace-pre-wrap");
      expect(compactHtml).toContain("$\\frac{1}{2}$");

      // 模拟按 J / K 切换答卷，resetKey 变化时自动清除错误态
      const unchangedSetStateSpy = vi.fn();
      boundary.setState = unchangedSetStateSpy as typeof boundary.setState;

      // resetKey 未变化时不重置
      boundary.componentDidUpdate(prevProps);
      expect(unchangedSetStateSpy).not.toHaveBeenCalled();

      // resetKey 变化后自动重置 hasError: false
      const switchedBoundary = new GradingContentErrorBoundary({
        ...prevProps,
        resetKey: "submission-2",
      });
      switchedBoundary.state = { hasError: true };
      const switchedSetStateSpy = vi.fn();
      switchedBoundary.setState = switchedSetStateSpy as typeof switchedBoundary.setState;
      switchedBoundary.componentDidUpdate(prevProps);
      expect(switchedSetStateSpy).toHaveBeenCalledWith({ hasError: false });
    });
  });

  describe("4. TeacherAssignmentsView 源码契约与异步分包护栏", () => {
    it("导入懒加载 RichMarkdownMath（不直接引入 core/katex），并保持历史版本与布置作业契约", () => {
      const src = readFileSync(
        resolve(ROOT, "src/client/features/teacher/TeacherAssignmentsView.tsx"),
        "utf8",
      );

      expect(src).toContain('from "@/components/ui/rich-markdown-math"');
      expect(src).not.toContain("rich-markdown-math-core");
      expect(src).not.toContain("katex/dist/katex.min.css");

      // 批改台使用 readonly 模式，布置作业抽屉保留 embedded 模式
      expect(src).toContain('mode="readonly"');
      expect(src).toContain('mode="embedded"');

      // 历史版本快照支持展开与重置
      expect(src).toContain("expandedVersionIds");
      expect(src).toContain("setExpandedVersionIds({})");
      expect(src).toContain("GradingSubmissionRichBody");
      expect(src).toContain("GradingQuizAnswersDetail");
      expect(src).toContain("GradingContentErrorBoundary");
    });
  });
});
