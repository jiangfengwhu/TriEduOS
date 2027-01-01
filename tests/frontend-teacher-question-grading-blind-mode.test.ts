import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { AssignmentQuestion, SubmissionItem } from "@shared/types";
import {
  buildBlindStudentLabelMap,
  computeQuestionGradingProgress,
  filterSubmissionsByQuestion,
  findNextPendingSubmissionForQuestion,
  getQuestionScoreEntry,
  getStudentDisplayName,
  pickInitialGradingQuestionId,
} from "../src/client/features/teacher/teacherAssignmentHelpers";

const ROOT = process.cwd();

function makeSubmission(overrides: Partial<SubmissionItem> & { id: string; studentName: string }): SubmissionItem {
  return {
    assignmentId: "asg_1",
    studentUserId: `u_${overrides.id}`,
    studentNameEn: overrides.studentName,
    content: "学生作答正文",
    score: null,
    feedback: null,
    status: "submitted",
    submittedAt: "2027-01-01T08:00:00Z",
    gradedAt: null,
    ...overrides,
  };
}

describe("分屏批改台双视角按题批改与匿名盲评逻辑", () => {
  const questions: AssignmentQuestion[] = [
    { id: "q1", prompt: "客观选择题", points: 20, type: "single_choice", answerKey: "B" },
    { id: "q2", prompt: "主观计算题", points: 30, type: "short_answer", answerKey: "x = 5" },
    { id: "q3", prompt: "主观压轴题", points: 50, type: "essay" },
  ];

  const subs: SubmissionItem[] = [
    makeSubmission({
      id: "sub_1",
      studentName: "张小明",
      questionScores: [
        { questionId: "q1", score: 20, maxPoints: 20, autoGraded: true },
        { questionId: "q2", score: 26, maxPoints: 30, comment: "步骤完整" },
      ],
    }),
    makeSubmission({
      id: "sub_2",
      studentName: "李小红",
      questionScores: [{ questionId: "q1", score: 20, maxPoints: 20, autoGraded: true }],
    }),
    makeSubmission({
      id: "sub_3",
      studentName: "王小刚",
      questionScores: [],
    }),
  ];

  it("1. 匿名盲评为学生生成稳定序号标签，关闭后恢复实名", () => {
    const labelMap = buildBlindStudentLabelMap(subs);
    expect(labelMap.get("sub_1")).toBe("匿名学生 #01");
    expect(labelMap.get("sub_2")).toBe("匿名学生 #02");
    expect(labelMap.get("sub_3")).toBe("匿名学生 #03");

    expect(getStudentDisplayName(subs[1], true, labelMap)).toBe("匿名学生 #02");
    expect(getStudentDisplayName(subs[1], false, labelMap)).toBe("李小红");
  });

  it("2. 准确统计各题已批/总数进度并按本题状态筛选队列", () => {
    const progress = computeQuestionGradingProgress(subs, questions);
    expect(progress.q1).toEqual({ graded: 2, total: 3 });
    expect(progress.q2).toEqual({ graded: 1, total: 3 });
    expect(progress.q3).toEqual({ graded: 0, total: 3 });

    expect(filterSubmissionsByQuestion(subs, "q2", "all").map((s) => s.id)).toEqual([
      "sub_1",
      "sub_2",
      "sub_3",
    ]);
    expect(filterSubmissionsByQuestion(subs, "q2", "pending").map((s) => s.id)).toEqual([
      "sub_2",
      "sub_3",
    ]);
    expect(filterSubmissionsByQuestion(subs, "q2", "graded").map((s) => s.id)).toEqual(["sub_1"]);
    expect(getQuestionScoreEntry(subs[0], "q2")?.comment).toBe("步骤完整");
  });

  it("3. 初始默认聚焦首道主观题，保存后自动跳转下一位本题待批学生", () => {
    expect(pickInitialGradingQuestionId(questions)).toBe("q2");
    expect(pickInitialGradingQuestionId([])).toBeNull();

    // 当前在 sub_1，q2 待批的是 sub_2、sub_3 -> 应跳到 sub_2
    expect(findNextPendingSubmissionForQuestion(subs, "q2", "sub_1")?.id).toBe("sub_2");
    // 当前在 sub_2，q2 待批的还有 sub_3 -> 应跳到 sub_3
    expect(findNextPendingSubmissionForQuestion(subs, "q2", "sub_2")?.id).toBe("sub_3");
    // 当前在 sub_3，环绕后发现 sub_2 仍待批 -> 应跳到 sub_2
    expect(findNextPendingSubmissionForQuestion(subs, "q2", "sub_3")?.id).toBe("sub_2");
  });

  it("4. 前端 API 封装与分屏批改台双视角/盲评/纸面规范契约", () => {
    const apiSrc = readFileSync(resolve(ROOT, "src/client/lib/api.ts"), "utf8");
    const viewSrc = readFileSync(
      resolve(ROOT, "src/client/features/teacher/TeacherAssignmentsView.tsx"),
      "utf8",
    );
    const panelSrc = readFileSync(
      resolve(ROOT, "src/client/features/teacher/TeacherRedPenGradingPanel.tsx"),
      "utf8",
    );

    expect(apiSrc).toContain("export function batchGradeQuestionScores");
    expect(apiSrc).toContain("/questions/${encodeURIComponent(questionId)}/scores");

    expect(viewSrc).toContain('data-testid="grading-mode-toggle"');
    expect(viewSrc).toContain('data-testid="grading-mode-by-question"');
    expect(viewSrc).toContain('data-testid="grading-blind-mode-toggle"');
    expect(viewSrc).toContain('data-testid="grading-question-nav"');
    expect(viewSrc).toContain('data-testid="grading-focused-question-card"');
    expect(viewSrc).toContain('data-testid="grading-photo-question-hint"');
    expect(viewSrc).toContain('rules="none"');

    expect(panelSrc).toContain('data-testid="grading-single-question-card"');
    expect(panelSrc).toContain('data-testid="grading-single-question-score-input"');
    expect(panelSrc).toContain('data-testid="grading-single-q-quick-zero"');
    expect(panelSrc).toContain('data-testid="grading-single-q-quick-half"');
    expect(panelSrc).toContain('data-testid="grading-single-q-quick-full"');
    expect(panelSrc).toContain('data-testid="grading-single-question-comment-input"');
    expect(panelSrc).toContain('data-testid="grading-single-question-save-btn"');
    expect(panelSrc).toContain('rules="none"');
  });
});
