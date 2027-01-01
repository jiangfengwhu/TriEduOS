import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AssignmentItem, AssignmentQuestion, SubmissionItem } from "@shared/types";
import { IndexCard } from "@/components/ui/index-card";
import {
  AssignmentCard,
  buildInitialQuestionScoresMap,
  formatAssignmentProgressBadge,
  hasAnyQuestionScoreEntry,
  normalizeQuestionOptionAnalytics,
  resolveAssignmentStatusStamp,
} from "@/features/teacher/TeacherAssignmentsView";

const ROOT = resolve(process.cwd());

function readTeacherFile(fileName: string): string {
  return readFileSync(resolve(ROOT, "src/client/features/teacher", fileName), "utf8");
}

function makeAssignment(overrides: Partial<AssignmentItem> = {}): AssignmentItem {
  return {
    id: "asg_ux_1",
    courseId: "crs_1",
    classId: "cls_1",
    courseNameZh: "九年级数学",
    courseNameEn: "Grade 9 Math",
    titleZh: "二次函数顶点式专题练习",
    titleEn: "Quadratic Vertex Practice",
    descriptionZh: "完成二次函数顶点坐标与开口方向练习。",
    descriptionEn: "",
    dueAt: "2026-12-28T21:00:00.000Z",
    status: "published",
    maxScore: 100,
    submittedCount: 18,
    totalStudents: 30,
    draftGradedCount: 4,
    releasedGradedCount: 8,
    ...overrides,
  };
}

describe("教师端「作业与成绩」5 项真实 UX 缺陷回归测试", () => {
  describe("1. 【P0】作业目录卡片印章本地化、过期状态纠偏与提交/待批进度呈现", () => {
    it("中文界面下按 status 与 dueAt 正确区分「进行中」「已截止」「草稿」，英文界面保留对应英文印章", () => {
      const now = new Date("2026-12-31T10:00:00.000Z");

      const overduePublished = resolveAssignmentStatusStamp(
        { status: "published", dueAt: "2026-12-28T21:00:00.000Z" },
        "zh-CN",
        now,
      );
      expect(overduePublished).toMatchObject({
        text: "已截止",
        ink: "ink",
        seedKey: "closed",
        isOverdue: true,
      });

      const activePublished = resolveAssignmentStatusStamp(
        { status: "published", dueAt: "2027-01-05T21:00:00.000Z" },
        "zh-CN",
        now,
      );
      expect(activePublished).toMatchObject({
        text: "进行中",
        ink: "green",
        seedKey: "live",
        isOverdue: false,
      });

      const draftZh = resolveAssignmentStatusStamp(
        { status: "draft", dueAt: "2026-12-28T21:00:00.000Z" },
        "zh-CN",
        now,
      );
      expect(draftZh).toMatchObject({
        text: "草稿",
        ink: "ink-you",
        seedKey: "draft",
        isOverdue: false,
      });

      const overdueEn = resolveAssignmentStatusStamp(
        { status: "published", dueAt: "2026-12-28T21:00:00.000Z" },
        "en-US",
        now,
      );
      expect(overdueEn.text).toBe("CLOSED");
    });

    it("根据 submittedCount / totalStudents / gradedCount 生成清晰的提交与待批进度标签", () => {
      expect(
        formatAssignmentProgressBadge({
          submittedCount: 18,
          totalStudents: 30,
          draftGradedCount: 4,
          releasedGradedCount: 8,
        }),
      ).toMatchObject({
        text: "已交 18/30 · 待批 6",
        pendingCount: 6,
      });

      expect(
        formatAssignmentProgressBadge({
          submittedCount: 12,
          totalStudents: 12,
          draftGradedCount: 2,
          releasedGradedCount: 10,
        }),
      ).toMatchObject({
        text: "已交 12/12 · 已批完",
        pendingCount: 0,
      });

      expect(
        formatAssignmentProgressBadge({
          submittedCount: 0,
          totalStudents: 25,
          draftGradedCount: 0,
          releasedGradedCount: 0,
        }),
      ).toMatchObject({
        text: "已交 0/25",
        pendingCount: 0,
      });

      expect(formatAssignmentProgressBadge({})).toBeNull();
    });

    it("AssignmentCard 渲染中文状态印章（不出现 LIVE）及提交/待批进度徽章", () => {
      const html = renderToStaticMarkup(
        createElement(AssignmentCard, {
          assignment: makeAssignment(),
          onOpenGrading: () => {},
          onRemindMissing: () => {},
          onClone: () => {},
          onEdit: () => {},
          onDelete: () => {},
        }),
      );

      expect(html).not.toContain(">LIVE<");
      expect(html).toContain("已截止");
      expect(html).toContain('data-testid="assignment-progress-badge-asg_ux_1"');
      expect(html).toContain("已交 18/30 · 待批 6");
    });
  });

  describe("2. 【P1】教务成绩册右侧「个人均分」固定吸右 + 底部统计图去除错位横线", () => {
    it("TeacherGradebookView 右侧汇总列配置 sticky right-0 与不透明纸面底色，底部两张统计卡使用 rules=\"none\"", () => {
      const gradebookSrc = readTeacherFile("TeacherGradebookView.tsx");

      expect(gradebookSrc).toContain(
        'className="min-w-24 border-l border-line-soft bg-paper text-right font-bold sm:sticky sm:right-0 sm:z-10',
      );
      expect(gradebookSrc).toContain(
        "border-l border-line-soft bg-paper text-right font-mono font-bold tabular-nums text-ink sm:sticky sm:right-0 sm:z-10",
      );
      expect(gradebookSrc).toContain('<IndexCard seed="gradebook-dist-card" rules="none" hole className="h-full">');
      expect(gradebookSrc).toContain('<IndexCard seed="gradebook-weak-card" rules="none" hole className="h-full">');
    });

    it("IndexCard 默认无横线规则层，仅在显式传入 rules=\"index\" 时渲染索引卡横线", () => {
      const defaultCleanHtml = renderToStaticMarkup(
        createElement(IndexCard, { seed: "card-default-clean" }, "默认无横线"),
      );
      const explicitIndexHtml = renderToStaticMarkup(
        createElement(IndexCard, { seed: "card-ruled", rules: "index" }, "显式索引卡横线"),
      );

      expect(defaultCleanHtml).not.toContain('data-slot="paper-rules"');
      expect(explicitIndexHtml).toContain('data-slot="paper-rules"');
    });
  });

  describe("3. 【P1】逐题得分率与干扰项分析防误标正确答案 & 选项标签自适应布局", () => {
    it("学生答案存选项正文而标准答案为字母时，双向归一化归并计数且绝不将正确答案标为最高干扰项", () => {
      const options = [
        "A. (3, 5)，开口向下",
        "B. (3, 5)，开口向上",
        "C. (-3, 5)，开口向下",
        "D. (-3, 5)，开口向上",
      ];
      const normalized = normalizeQuestionOptionAnalytics(
        {
          answerKey: "A",
          answeredCount: 4,
          optionDistribution: [
            { option: "A", count: 0, percent: 0, isCorrect: true, isDistractor: false },
            { option: "B", count: 1, percent: 25, isCorrect: false, isDistractor: false },
            { option: "C", count: 0, percent: 0, isCorrect: false, isDistractor: false },
            { option: "D", count: 0, percent: 0, isCorrect: false, isDistractor: false },
            {
              option: "(3, 5)，开口向下",
              count: 3,
              percent: 75,
              isCorrect: false,
              isDistractor: true,
            },
          ],
          mostConfusingDistractor: "(3, 5)，开口向下",
        },
        options,
      );

      const optA = normalized.optionDistribution.find((o) => o.option === "A");
      const optB = normalized.optionDistribution.find((o) => o.option === "B");
      expect(optA).toMatchObject({ count: 3, percent: 75, isCorrect: true, isDistractor: false });
      expect(optB).toMatchObject({ count: 1, percent: 25, isCorrect: false, isDistractor: true });
      expect(normalized.mostConfusingDistractor).toBe("B");
      expect(normalized.optionDistribution.length).toBe(4);
    });

    it("标准答案为选项正文而学生答案为字母时，同样正确识别并排除正确答案", () => {
      const options = ["(3, 5)，开口向下", "(3, 5)，开口向上"];
      const normalized = normalizeQuestionOptionAnalytics(
        {
          answerKey: "(3, 5)，开口向下",
          answeredCount: 2,
          optionDistribution: [
            { option: "A", count: 2, percent: 100, isCorrect: false, isDistractor: true },
            { option: "B", count: 0, percent: 0, isCorrect: false, isDistractor: false },
          ],
          mostConfusingDistractor: "A",
        },
        options,
      );

      expect(normalized.mostConfusingDistractor).toBeNull();
      expect(normalized.optionDistribution[0]).toMatchObject({
        option: "A",
        count: 2,
        isCorrect: true,
        isDistractor: false,
      });
    });

    it("选项分布采用标签在上 + 进度条在下的布局，并为长标签提供单行 truncate 与 title 提示", () => {
      const viewSrc = readTeacherFile("TeacherAssignmentsView.tsx");
      expect(viewSrc).toContain('className="min-w-0 flex-1 truncate font-mono font-bold text-ink"');
      expect(viewSrc).toContain("title={optLabel}");
      expect(viewSrc).not.toContain('className="w-10 font-mono font-bold text-ink"');
    });
  });

  describe("4. 【P1】红笔批改工作台逐题打分空态区分、汇总防误清零与队列徽章高对比度", () => {
    const sampleQuestions: AssignmentQuestion[] = [
      { id: "q1", type: "short_answer", prompt: "求顶点坐标", points: 40 },
      { id: "q2", type: "short_answer", prompt: "画出图像草图", points: 60 },
    ];

    it("已有总分但未录逐题分时，buildInitialQuestionScoresMap 不再预填 0 且 hasAnyQuestionScoreEntry 为 false", () => {
      const submission: SubmissionItem = {
        id: "sub_78",
        assignmentId: "asg_1",
        studentUserId: "stu_1",
        studentName: "陈思涵",
        studentNameEn: "Chen Sihan",
        status: "graded",
        score: 78,
        feedback: null,
        submittedAt: "2026-12-30T10:00:00.000Z",
        gradedAt: "2026-12-30T12:00:00.000Z",
        content: "解题过程",
      };

      const initialMap = buildInitialQuestionScoresMap(sampleQuestions, submission);
      expect(initialMap).toEqual({});
      expect(hasAnyQuestionScoreEntry(sampleQuestions, initialMap)).toBe(false);

      // 显式录入 0 分与未录入需明确区分
      const explicitZeroMap = buildInitialQuestionScoresMap(sampleQuestions, {
        ...submission,
        questionScores: [{ questionId: "q1", score: 0, maxPoints: 40 }],
      });
      expect(explicitZeroMap).toEqual({ q1: 0 });
      expect(hasAnyQuestionScoreEntry(sampleQuestions, explicitZeroMap)).toBe(true);
    });

    it("TeacherRedPenGradingPanel 逐题打分未录入时占位符为 — 且禁用「汇总至总分」按钮，队列选中徽章具备高对比度", () => {
      const panelSrc = readTeacherFile("TeacherRedPenGradingPanel.tsx");
      const viewSrc = readTeacherFile("TeacherAssignmentsView.tsx");

      expect(panelSrc).toContain('placeholder="—"');
      expect(panelSrc).toContain("disabled={!hasEntries}");
      expect(panelSrc).toContain('data-testid="grading-question-scores-empty-hint"');
      expect(panelSrc).toContain("if (!hasAnyQuestionScoreEntry(gradingAssignment.questions, questionScoresMapRef.current))");

      expect(viewSrc).toContain("border-ink/35 bg-paper font-semibold tabular-nums text-xs text-ink");
      expect(viewSrc).not.toContain("border-paper/45 bg-paper/20 tabular-nums text-xs text-paper");
    });
  });

  describe("5. 【P2】AI 试卷解析文件上传控件中文本地化", () => {
    it("TeacherAssignmentEditorDrawer 隐藏原生英文 file input 并提供纸墨风格中文上传按钮与清除功能", () => {
      const drawerSrc = readTeacherFile("TeacherAssignmentEditorDrawer.tsx");

      expect(drawerSrc).toContain('data-testid="assignment-exam-file-input"');
      expect(drawerSrc).toContain('className="sr-only"');
      expect(drawerSrc).toContain('data-testid="assignment-exam-file-trigger"');
      expect(drawerSrc).toContain("选择试卷文件（PDF / Word / 图片）");
      expect(drawerSrc).toContain('data-testid="assignment-exam-file-clear"');
      expect(drawerSrc).toContain("清除已选试卷文件");
      expect(drawerSrc).not.toContain('<Input\n                    id="asg-exam-file"\n                    type="file"');
    });
  });
});
