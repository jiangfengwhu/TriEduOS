import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RichMarkdownMathCore } from "@/components/ui/rich-markdown-math-core";
import { buildReviewLast7DaysChartData } from "@/features/student/StudentMistakesView";

const ROOT = process.cwd();

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

describe("错题本 FSRS 复习展示、卡片滚动、变式公式渲染与拍照提示修复", () => {
  it("1. buildReviewLast7DaysChartData 正确映射近 7 天星期标签并与当日复习数同步", () => {
    const series = buildReviewLast7DaysChartData(
      [
        { date: "2026-12-21", count: 2 },
        { date: "2026-12-22", count: 4 },
        { date: "2026-12-23", count: 3 },
        { date: "2026-12-24", count: 5 },
        { date: "2026-12-25", count: 6 },
        { date: "2026-12-26", count: 4 },
        { date: "2026-12-27", count: 1 },
      ],
      3,
    );

    expect(series).toHaveLength(7);
    expect(series.map((d) => d.dayLabel)).toEqual([
      "周一",
      "周二",
      "周三",
      "周四",
      "周五",
      "周六",
      "周日",
    ]);
    expect(series[0].count).toBe(2);
    expect(series[4].count).toBe(6);
    expect(series[6].count).toBe(3);
  });

  it("2. buildReviewLast7DaysChartData 在 stats.last7Days 缺失时降级生成 7 天序列", () => {
    const fixedNow = new Date(2026, 11, 27, 10, 0, 0);
    const series = buildReviewLast7DaysChartData(undefined, 2, fixedNow);

    expect(series).toHaveLength(7);
    expect(series.slice(0, 6).every((d) => d.count === 0)).toBe(true);
    expect(series[6].count).toBe(2);
    expect(series[6].dayLabel).toBe("周日");
  });

  it("3. StudentMistakesView 间隔复习顶栏渲染近 7 天柱状趋势图（无网格线）与连续复习天数徽章", () => {
    const src = readRepoFile("src/client/features/student/StudentMistakesView.tsx");
    expect(src).toContain('data-testid="review-7day-trend-chart"');
    expect(src).toContain('data-testid="review-streak-badge"');
    expect(src).toContain("近 7 天复习趋势");
    expect(src).toContain("连续 {reviewStreakDays} 天");
    expect(src).toContain("showGrid={false}");
    expect(src).toContain("buildReviewLast7DaysChartData(stats?.last7Days, reviewedToday)");
  });

  it("4. FlipCard Face 容器启用内部纵向滚动与隐藏滚动条，StudentMistakesView 使用响应式最小/最大高度", () => {
    const flipCardSrc = readRepoFile("src/client/components/ui/flip-card.tsx");
    expect(flipCardSrc).toContain("overflow-y-auto");
    expect(flipCardSrc).toContain("overscroll-contain");
    expect(flipCardSrc).toContain("[scrollbar-width:none]");
    expect(flipCardSrc).toContain("[&::-webkit-scrollbar]:hidden");
    expect(flipCardSrc).toContain("min-h-0");

    const mistakesSrc = readRepoFile("src/client/features/student/StudentMistakesView.tsx");
    expect(mistakesSrc).toContain("min-h-80");
    expect(mistakesSrc).toContain("sm:min-h-96");
    expect(mistakesSrc).toContain("max-h-[min(34rem,70vh)]");
    expect(mistakesSrc).not.toContain('className="h-80 w-full max-w-2xl sm:h-96"');
  });

  it("5. RichMarkdownMathCore inline 模式渲染行内 span 与 KaTeX 数学公式，无块级 <p> 包裹", () => {
    const hintHtml = renderToStaticMarkup(
      createElement(RichMarkdownMathCore, {
        content: "利用求根公式 $x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$ 判断判别式",
        inline: true,
      }),
    );
    expect(hintHtml).toContain('data-rich-markdown-inline="true"');
    expect(hintHtml).toContain("katex");
    expect(hintHtml).not.toMatch(/<p[\s>]/);

    const optHtml = renderToStaticMarkup(
      createElement(RichMarkdownMathCore, {
        content: "A. $\\vec{a} \\cdot \\vec{b} = 0$ 且 $\\sqrt{2} > 1$",
        inline: true,
      }),
    );
    expect(optHtml).toContain('data-rich-markdown-inline="true"');
    expect(optHtml).toContain("katex");
    expect(optHtml).not.toMatch(/<p[\s>]/);
  });

  it("6. 单题变式练习的思路提示与客观题选项均通过 <RichMarkdownMath inline /> 渲染", () => {
    const mistakesSrc = readRepoFile("src/client/features/student/StudentMistakesView.tsx");
    expect(mistakesSrc).toContain("content={q.hint}");
    expect(mistakesSrc).toContain("content={opt}");
    expect(mistakesSrc).not.toContain("提示：{q.hint}");
  });

  it("7. MistakePhotoCropper 两处状态提示已修正为「下方表单」，无「右侧表单」残留", () => {
    const cropperSrc = readRepoFile("src/client/features/student/MistakePhotoCropper.tsx");
    expect(cropperSrc).toContain("识别结果已填入下方表单");
    expect(cropperSrc).toContain("识别结果将填入下方表单");
    expect(cropperSrc).not.toContain("右侧表单");
  });
});
