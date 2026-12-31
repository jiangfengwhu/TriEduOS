import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { hasMathFormula } from "../src/client/features/student/StudentMistakesView";

function readClient(relPath: string): string {
  return readFileSync(resolve(process.cwd(), "src/client", relPath), "utf8");
}

describe("前端 UI 与响应式布局 8 项缺陷回归守卫", () => {
  it("1. TabsTrigger 不再在水平滚动标签中强制 min-w-0 flex-1，改为 flex-none shrink-0", () => {
    const src = readClient("components/ui/tabs.tsx");
    expect(src).toContain("flex-none shrink-0");
    expect(src).not.toContain("min-w-0 flex-1 shrink-0");
  });

  it("2. GradebookDistributionCard 将统计徽章置于标题下方独立行，避免挤压标题", () => {
    const src = readClient("features/teacher/TeacherGradebookView.tsx");
    const cardStart = src.indexOf("const GradebookDistributionCard = memo(");
    const cardEnd = src.indexOf("export function TeacherGradebookView", cardStart);
    const cardSrc = src.slice(cardStart, cardEnd);
    const headerEnd = cardSrc.indexOf("</IndexCardHeader>");
    const statsIdx = cardSrc.indexOf('data-testid="gradebook-statistics-summary"');
    expect(headerEnd).toBeGreaterThan(0);
    expect(statsIdx).toBeGreaterThan(headerEnd);
  });

  it("3. StudentOverviewView 今日自习小目标在移动端上下堆叠并占满宽度", () => {
    const src = readClient("features/student/StudentOverviewView.tsx");
    expect(src).toContain("flex flex-col gap-3 sm:flex-row");
    expect(src).toContain("w-full min-w-0 space-y-1.5 sm:min-w-[220px] sm:flex-1");
  });

  it("4. hasMathFormula 准确识别行内/块级 LaTeX 公式且对纯文本返回 false", () => {
    expect(hasMathFormula("已知方程 $(k-1)x^2 + 2x - 1 = 0$ 有实数根")).toBe(true);
    expect(hasMathFormula("在 $\\odot O$ 中，$\\angle AOB = 110^\\circ$")).toBe(true);
    expect(hasMathFormula("注意判别式与 $a \\neq 0$")).toBe(true);
    expect(hasMathFormula("求值：$$\\frac{1}{2} + \\sqrt{3}$$")).toBe(true);
    expect(hasMathFormula("行内括号公式 \\(x^2 + y^2 = 1\\)")).toBe(true);
    expect(hasMathFormula("第 1 道错题题干内容：请分析关键条件并给出推导步骤。")).toBe(false);
    expect(hasMathFormula("单美元符号 $5 不应误判")).toBe(false);
    expect(hasMathFormula("")).toBe(false);
    expect(hasMathFormula(null)).toBe(false);
  });

  it("5. StudentMistakesView QuickPasteStemBar 输入框在移动端独占首行", () => {
    const src = readClient("features/student/StudentMistakesView.tsx");
    expect(src).toContain('className="w-full text-sm sm:w-auto sm:min-w-[220px] sm:flex-1"');
  });

  it("6. TeacherAssignmentsView 作业卡片头部容器带 w-full min-w-0 且 Stamp 带 shrink-0", () => {
    const src = readClient("features/teacher/TeacherAssignmentsView.tsx");
    expect(src).toContain('className="flex w-full min-w-0 items-center justify-between gap-2"');
    expect(src).toContain('className="min-w-0 flex-1 truncate font-hand text-base font-bold text-ink"');
  });

  it("7. TeacherClassesView 班级档案卡副标题移入内容区且头部按钮禁用墨线并对齐红线", () => {
    const src = readClient("features/teacher/TeacherClassesView.tsx");
    expect(src).toContain('className="space-y-0.5 pt-2 text-xs text-ink-soft"');
    expect(src).toContain('className="max-w-[180px] truncate text-xs text-ink-muted"');
  });

  it("8. ParentWeeklyReportView 行动清单提示语防止孤字折行", () => {
    const src = readClient("features/parent/ParentWeeklyReportView.tsx");
    expect(src).toContain(
      'className="shrink-0 whitespace-nowrap [&_[data-slot=callout-text]]:max-w-none"',
    );
  });
});
