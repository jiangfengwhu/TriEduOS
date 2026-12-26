import { describe, expect, it } from "vitest";
import { convertLessonPlanExercisesToQuestions } from "../src/client/components/teacher/LessonPrepStudio";
import type { LessonPlanExercise } from "../src/shared/types";

describe("convertLessonPlanExercisesToQuestions", () => {
  it("preserves objective question type, options, answerKey, and allowMultiple", () => {
    const exercises: LessonPlanExercise[] = [
      {
        level: "foundation",
        prompt: "直角三角形两直角边为 3 和 4，斜边长是？",
        hint: "运用勾股定理",
        type: "single_choice",
        options: ["A. 5", "B. 6", "C. 7"],
        answerKey: "A",
        allowMultiple: false,
      },
      {
        level: "standard",
        prompt: "下列哪些方程是一元二次方程？",
        type: "multiple_choice",
        options: ["A. x^2 - 1 = 0", "B. x + 2 = 0", "C. 2x^2 + 3x = 1"],
        answerKey: "A,C",
        allowMultiple: true,
      },
      {
        level: "standard",
        prompt: "勾股定理适用于所有三角形。",
        type: "true_false",
        options: ["正确", "错误"],
        answerKey: "错误",
      },
    ];

    const questions = convertLessonPlanExercisesToQuestions(exercises, "test");
    expect(questions).toHaveLength(3);

    expect(questions[0]).toEqual({
      id: "lpq_1_test",
      prompt: "直角三角形两直角边为 3 和 4，斜边长是？\n（提示：运用勾股定理）",
      points: 33,
      type: "single_choice",
      options: ["A. 5", "B. 6", "C. 7"],
      answerKey: "A",
      allowMultiple: false,
    });

    expect(questions[1]).toEqual({
      id: "lpq_2_test",
      prompt: "下列哪些方程是一元二次方程？",
      points: 33,
      type: "multiple_choice",
      options: ["A. x^2 - 1 = 0", "B. x + 2 = 0", "C. 2x^2 + 3x = 1"],
      answerKey: "A,C",
      allowMultiple: true,
    });

    expect(questions[2]).toEqual({
      id: "lpq_3_test",
      prompt: "勾股定理适用于所有三角形。",
      points: 33,
      type: "true_false",
      options: ["正确", "错误"],
      answerKey: "错误",
    });
  });

  it("falls back to short-answer for historical exercises without structured type", () => {
    const legacyExercises: LessonPlanExercise[] = [
      {
        level: "foundation",
        prompt: "请简述牛顿第一定律的内容。",
        hint: "注意关键词：不受外力",
      },
      {
        level: "challenge",
        prompt: "结合生活实例解释惯性现象。",
      },
    ];

    const questions = convertLessonPlanExercisesToQuestions(legacyExercises, "legacy");
    expect(questions).toEqual([
      {
        id: "lpq_1_legacy",
        prompt: "请简述牛顿第一定律的内容。\n（提示：注意关键词：不受外力）",
        points: 50,
        type: "short-answer",
      },
      {
        id: "lpq_2_legacy",
        prompt: "结合生活实例解释惯性现象。",
        points: 50,
        type: "short-answer",
      },
    ]);
  });
});
