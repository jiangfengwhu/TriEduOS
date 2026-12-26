import { describe, expect, it } from "vitest";
import {
  buildClassMistakesAssignmentDraft,
  buildQuestionAnalyticsRemediationContext,
  formatRemediationAdditionalContext,
  inferQuestionTypeFromMistake,
  normalizeRemediationContext,
} from "../src/client/lib/remediation-context";
import type {
  AssignmentQuestionAnalyticsResponse,
  ClassFrequentMistakeItem,
  ClassMistakesAnalyticsResponse,
} from "../src/shared/types";

describe("全班错题聚合与结构化补救上下文", () => {
  it("保持对纯 topic 字符串传参的向后兼容", () => {
    const res = normalizeRemediationContext("  一次函数斜率与象限  ", "cls_0801");
    expect(res).toEqual({
      topic: "一次函数斜率与象限",
      classId: "cls_0801",
    });
  });

  it("逐题分析构造补救上下文时不再截断 24 字题干，完整保留教材章节、干扰项与多道低分题", () => {
    const longStem1 =
      "已知一次函数 y = -2x + 3 的图像与 x 轴交于点 A，与 y 轴交于点 B，求三角形 AOB 的面积并说明函数经过哪些象限。";
    const longStem2 =
      "解分式方程 1/(x-2) + 3 = 2/(x^2-4)，请完整写出通分、去分母及验根过程，说明为何需要检验增根。";

    const analytics: AssignmentQuestionAnalyticsResponse = {
      assignmentId: "asg_01",
      classId: "cls_0801",
      titleZh: "八年级数学一次函数单元测试",
      titleEn: "Grade 8 Linear Functions Unit Test",
      maxScore: 100,
      totalSubmissions: 32,
      textbookId: "tb_math_g8",
      chapterId: "ch_math_g8_19",
      knowledgePoints: ["一次函数图像与性质", "分式方程增根检验"],
      questions: [
        {
          questionId: "q1",
          index: 1,
          type: "single_choice",
          prompt: longStem1,
          maxPoints: 10,
          totalSubmissions: 32,
          answeredCount: 32,
          averageScore: 4.5,
          scoreRate: 45,
          lowScoreRate: 56.25,
          mostConfusingDistractor: "B（误判斜率为正）",
        },
        {
          questionId: "q2",
          index: 2,
          type: "problem-solving",
          prompt: longStem2,
          maxPoints: 15,
          totalSubmissions: 32,
          answeredCount: 30,
          averageScore: 8.1,
          scoreRate: 54,
          lowScoreRate: 46.7,
          subjectiveErrorSummary: ["多数学生未进行增根检验"],
        },
      ],
    };

    const ctx = buildQuestionAnalyticsRemediationContext(analytics);
    expect(ctx.classId).toBe("cls_0801");
    expect(ctx.textbookId).toBe("tb_math_g8");
    expect(ctx.chapterId).toBe("ch_math_g8_19");
    expect(ctx.knowledgePoints).toEqual(["一次函数图像与性质", "分式方程增根检验"]);
    expect(ctx.frequentMistakes).toHaveLength(2);
    expect(ctx.frequentMistakes?.[0]?.prompt).toBe(longStem1);
    expect(ctx.frequentMistakes?.[0]?.mostConfusingDistractor).toBe("B（误判斜率为正）");
    expect(ctx.frequentMistakes?.[1]?.prompt).toBe(longStem2);

    const notes = formatRemediationAdditionalContext(ctx, "zh-CN");
    expect(notes).toContain(longStem1);
    expect(notes).toContain(longStem2);
    expect(notes).toContain("B（误判斜率为正）");
    expect(notes).toContain("多数学生未进行增根检验");
  });

  it("全班高频错题转讲评卷草稿时保留多题型结构并支持全班/未掌握学生分组发布", () => {
    const mistakes: ClassFrequentMistakeItem[] = [
      {
        id: "mst_choice_01",
        knowledgePoint: "一次函数图像",
        subject: "数学",
        questionText: "下列关于 y=-2x+3 的说法正确的是？ A. 过第三象限 B. y随x增大而减小 C. 截距为-3 D. 斜率为2",
        correctAnswer: "B",
        errorReasons: ["斜率正负号与单调性混淆"],
        mistakeCount: 11,
        studentCount: 9,
        studentRatio: 25,
        difficulty: "medium",
        textbookId: "tb_math_g8",
        chapterId: "ch_math_g8_19",
        latestAt: "2026-12-20T08:00:00Z",
        studentIds: ["stu_1", "stu_2"],
      },
      {
        id: "mst_tf_02",
        knowledgePoint: "分式方程",
        subject: "数学",
        questionText: "判断：解分式方程去分母后所得整式方程的解一定是原分式方程的解。",
        correctAnswer: "错误",
        errorReasons: ["忽略增根检验"],
        mistakeCount: 8,
        studentCount: 7,
        studentRatio: 19.4,
        difficulty: "easy",
        latestAt: "2026-12-20T09:00:00Z",
        studentIds: ["stu_2", "stu_3"],
      },
      {
        id: "mst_ps_03",
        knowledgePoint: "几何证明",
        subject: "数学",
        questionText: "如图，已知 AB=AC，AD 平分角 BAC，求证：BD=CD 并写出完整证明过程。",
        correctAnswer: "SAS 全等证明",
        errorReasons: ["缺少公共边说明"],
        mistakeCount: 6,
        studentCount: 5,
        studentRatio: 13.9,
        difficulty: "hard",
        latestAt: "2026-12-20T10:00:00Z",
        studentIds: ["stu_3"],
      },
    ];

    expect(inferQuestionTypeFromMistake(mistakes[0]!).type).toBe("single_choice");
    expect(inferQuestionTypeFromMistake(mistakes[1]!).type).toBe("true_false");
    expect(inferQuestionTypeFromMistake(mistakes[2]!).type).toBe("problem-solving");

    const analytics: ClassMistakesAnalyticsResponse = {
      classId: "cls_0801",
      className: "八年级(1)班",
      classNameEn: "Grade 8 Class 1",
      classSubject: "数学",
      totalStudents: 36,
      totalUnmasteredMistakes: 25,
      affectedStudents: 12,
      knowledgeGroups: [],
      frequentMistakes: mistakes,
      weakNodes: [],
      generatedAt: "2026-12-20T10:00:00Z",
    };

    const classDraft = buildClassMistakesAssignmentDraft({
      analytics,
      mistakes,
      audience: "class",
      locale: "zh-CN",
    });
    expect(classDraft.targetClassId).toBe("cls_0801");
    expect(classDraft.targetStudentIds).toBeUndefined();
    expect(classDraft.textbookId).toBe("tb_math_g8");
    expect(classDraft.chapterId).toBe("ch_math_g8_19");
    expect(classDraft.questions.map((q) => q.type)).toEqual([
      "single_choice",
      "true_false",
      "problem-solving",
    ]);

    const targetedDraft = buildClassMistakesAssignmentDraft({
      analytics,
      mistakes,
      audience: "unmastered",
      locale: "zh-CN",
    });
    expect(targetedDraft.targetStudentIds).toEqual(["stu_1", "stu_2", "stu_3"]);
  });
});
