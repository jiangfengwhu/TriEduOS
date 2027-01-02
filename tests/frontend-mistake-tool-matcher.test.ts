import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { MistakeNotebookItem } from "../src/shared/types";
import { I18nProvider, SandboxProvider, ThemeProvider } from "../src/client/core";
import { matchMistakeSubjectTool } from "../src/client/features/subject-tools/mistake-tool-matcher";
import { MistakeCatalogCard } from "../src/client/features/student/StudentMistakesView";

function makeMistake(overrides: Partial<MistakeNotebookItem>): MistakeNotebookItem {
  return {
    id: "m-1",
    studentUserId: "stu-1",
    classId: "cls-1",
    courseId: null,
    assignmentId: null,
    submissionId: null,
    subject: "数学",
    knowledgePoint: "二次函数图像与性质",
    questionText: "已知抛物线 y = x^2 - 2x - 3，求顶点坐标。",
    studentAnswer: "(1, -2)",
    correctAnswer: "(1, -4)",
    errorReason: "配方常数项符号出错",
    difficulty: "medium",
    masteryStatus: "reviewing",
    notes: "",
    sourceType: "manual",
    practiceCount: 1,
    lastPracticedAt: null,
    createdAt: "2026-09-01T08:00:00Z",
    updatedAt: "2026-09-01T08:00:00Z",
    ...overrides,
  };
}

function renderMistakeCard(
  item: MistakeNotebookItem,
  options?: { effectiveExamLocked?: boolean; hasOpenSubjectTool?: boolean },
): string {
  return renderToStaticMarkup(
    React.createElement(
      ThemeProvider,
      null,
      React.createElement(
        I18nProvider,
        {
          initialLocale: "zh-CN",
          children: React.createElement(
            SandboxProvider,
            {
              isSandbox: false,
              onUpgradeToAuth: () => {},
              children: React.createElement(MistakeCatalogCard, {
                item,
                diagnoseNonce: 0,
                menuOpen: false,
                savingDifficulty: false,
                effectiveExamLocked: options?.effectiveExamLocked ?? false,
                isExamLocked: options?.effectiveExamLocked ?? false,
                hasLaunchTutor: true,
                hasOpenTextbook: false,
                hasOpenSubjectTool: options?.hasOpenSubjectTool ?? true,
                onOpenSubjectTool: options?.hasOpenSubjectTool === false ? undefined : () => {},
                guardWrite: () => true,
                onItemUpdated: () => {},
                onCycleDifficulty: () => {},
                onOpenOrTogglePractice: () => {},
                onClosePractice: () => {},
                onTogglePracticeHint: () => {},
                onUpdatePracticeAnswer: () => {},
                onSubmitPractice: () => {},
                onToggleMastered: () => {},
                onToggleMenu: () => {},
                onCloseMenu: () => {},
                onTriggerDiagnose: () => {},
                onLaunchTutor: () => {},
                onDeleteRequest: () => {},
                onRequestDiagnosisDraft: async () => ({
                  errorType: "calculation",
                  rootCause: "",
                  knowledgeTags: [],
                  errorReason: "",
                  reviewSuggestions: "",
                  knowledgePoint: item.knowledgePoint,
                }),
                onConfirmCardDiagnosis: async () => {},
              }),
            },
          ),
        },
      ),
    ),
  );
}

describe("错题知识点到核心理科教具的按需映射与学生错题本接入", () => {
  it("数学函数类错题精准映射到 math-function-grapher", () => {
    const linear = matchMistakeSubjectTool({ subject: "数学", knowledgePoint: "一次函数图像与斜率" });
    const quadratic = matchMistakeSubjectTool({ subject: "高一数学", knowledgePoint: "二次函数最值与抛物线" });
    const trig = matchMistakeSubjectTool({ subject: "Math", knowledgePoint: "Trigonometric function sine graph" });
    const exp = matchMistakeSubjectTool({ subject: "数学", knowledgePoint: "指数函数与对数函数单调性" });

    expect(linear?.toolId).toBe("math-function-grapher");
    expect(linear?.buttonLabel).toBe("用函数画板验算");
    expect(quadratic?.toolId).toBe("math-function-grapher");
    expect(trig?.toolId).toBe("math-function-grapher");
    expect(exp?.toolId).toBe("math-function-grapher");
  });

  it("数学几何类错题精准映射到 geometry-function-board", () => {
    const triangle = matchMistakeSubjectTool({ subject: "数学", knowledgePoint: "相似三角形判定" });
    const circle = matchMistakeSubjectTool({ subject: "初中数学", knowledgePoint: "圆的切线与圆周角" });
    const analytic = matchMistakeSubjectTool({ subject: "高中数学", knowledgePoint: "解析几何直线与圆" });
    const transform = matchMistakeSubjectTool({ subject: "数学", knowledgePoint: "图形平移与旋转对称" });

    expect(triangle?.toolId).toBe("geometry-function-board");
    expect(triangle?.buttonLabel).toBe("用几何画板验算");
    expect(circle?.toolId).toBe("geometry-function-board");
    expect(analytic?.toolId).toBe("geometry-function-board");
    expect(transform?.toolId).toBe("geometry-function-board");
  });

  it("物理力学与电路错题分别映射到 physics-mechanics-lab 与 circuit-lab", () => {
    const mechanics = matchMistakeSubjectTool({ subject: "物理", knowledgePoint: "斜面受力分析与牛顿第二定律" });
    const friction = matchMistakeSubjectTool({ subject: "高一物理", knowledgePoint: "摩擦力与二力平衡" });
    const circuit = matchMistakeSubjectTool({ subject: "物理", knowledgePoint: "欧姆定律与串并联电路" });
    const power = matchMistakeSubjectTool({ subject: "Physics", knowledgePoint: "Series and parallel resistor circuit" });

    expect(mechanics?.toolId).toBe("physics-mechanics-lab");
    expect(mechanics?.buttonLabel).toBe("用力学实验验算");
    expect(friction?.toolId).toBe("physics-mechanics-lab");
    expect(circuit?.toolId).toBe("circuit-lab");
    expect(circuit?.buttonLabel).toBe("用电路实验验算");
    expect(power?.toolId).toBe("circuit-lab");
  });

  it("语文、英语、其他学科或未匹配知识点一律返回 null，保持零多余按钮噪音", () => {
    expect(matchMistakeSubjectTool({ subject: "语文", knowledgePoint: "文言文虚词与古诗鉴赏" })).toBeNull();
    expect(matchMistakeSubjectTool({ subject: "语文", knowledgePoint: "圆形意象赏析" })).toBeNull();
    expect(matchMistakeSubjectTool({ subject: "英语", knowledgePoint: "定语从句与非谓语动词" })).toBeNull();
    expect(matchMistakeSubjectTool({ subject: "历史", knowledgePoint: "工业革命" })).toBeNull();
    expect(matchMistakeSubjectTool({ subject: "化学", knowledgePoint: "酸碱中和滴定" })).toBeNull();
    expect(matchMistakeSubjectTool({ subject: "数学", knowledgePoint: "有理数四则运算" })).toBeNull();
    expect(matchMistakeSubjectTool({ subject: "数学", knowledgePoint: "古典概型概率统计" })).toBeNull();
    expect(matchMistakeSubjectTool({ subject: "物理", knowledgePoint: "声现象与噪声防治" })).toBeNull();
    expect(matchMistakeSubjectTool({ subject: "数学", knowledgePoint: "   " })).toBeNull();
    expect(matchMistakeSubjectTool({ subject: "", knowledgePoint: "二次函数" })).toBeNull();
  });

  it("MistakeCatalogCard 按需渲染轻量验算按钮：匹配理科显示，语文/未匹配不显示，考试锁定时完全隐藏", () => {
    const mathCardHtml = renderMistakeCard(
      makeMistake({ id: "m-func", subject: "数学", knowledgePoint: "二次函数图像" }),
    );
    expect(mathCardHtml).toContain('data-testid="mistake-open-subject-tool-btn-m-func"');
    expect(mathCardHtml).toContain('data-subject-tool-id="math-function-grapher"');
    expect(mathCardHtml).toContain("用函数画板验算");

    const physicsCardHtml = renderMistakeCard(
      makeMistake({ id: "m-circuit", subject: "物理", knowledgePoint: "串并联电路与欧姆定律" }),
    );
    expect(physicsCardHtml).toContain('data-testid="mistake-open-subject-tool-btn-m-circuit"');
    expect(physicsCardHtml).toContain('data-subject-tool-id="circuit-lab"');
    expect(physicsCardHtml).toContain("用电路实验验算");

    const chineseCardHtml = renderMistakeCard(
      makeMistake({ id: "m-zh", subject: "语文", knowledgePoint: "现代文阅读理解" }),
    );
    expect(chineseCardHtml).not.toContain("mistake-open-subject-tool-btn-m-zh");

    const unmatchedMathHtml = renderMistakeCard(
      makeMistake({ id: "m-prob", subject: "数学", knowledgePoint: "概率统计初步" }),
    );
    expect(unmatchedMathHtml).not.toContain("mistake-open-subject-tool-btn-m-prob");

    const lockedMathHtml = renderMistakeCard(
      makeMistake({ id: "m-locked", subject: "数学", knowledgePoint: "二次函数图像" }),
      { effectiveExamLocked: true },
    );
    expect(lockedMathHtml).not.toContain("mistake-open-subject-tool-btn-m-locked");
  });
});
