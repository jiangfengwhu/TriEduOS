import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type {
  StudentAssignmentDetail,
  StudentHubResponse,
  StudentTimetableSlot,
  WorkspaceDashboardResponse,
} from "../src/shared/types";
import { I18nProvider } from "../src/client/i18n/context";
import {
  StudentOverviewView,
  formatOverviewPendingAssignmentsSummary,
  getOverviewStampLabels,
} from "../src/client/features/student/StudentOverviewView";
import {
  QuizQuestionCard,
  StudentAssignmentsView,
  formatAssignmentQuestionCountLabel,
  formatQuizStartGateSummary,
  getAssignmentCountStampText,
  getAssignmentStatusStamp,
  hasValidQuestionEarnedScore,
  isQuestionGradePassing,
  resolvePreviousQuestionAnswerFallback,
  resolveReadonlyEmptyQuestionAnswerHint,
  resolveTimedQuizBannerState,
} from "../src/client/features/student/StudentAssignmentsView";

function makeAssignment(overrides: Partial<StudentAssignmentDetail> = {}): StudentAssignmentDetail {
  return {
    id: "asg-1",
    courseId: "course-1",
    courseNameZh: "数学",
    courseNameEn: "Math",
    classId: "cls-1",
    className: "九年级(1)班 · 数学",
    classNameEn: "Grade 9(1) Math",
    titleZh: "第22章 二次函数顶点式与区间最值专项训练",
    titleEn: "Chapter 22 Quadratic Functions",
    descriptionZh: "请完整写出解题步骤与关键推导。",
    descriptionEn: "Write complete solution steps.",
    dueAt: "2026-12-31T12:00:00Z",
    status: "published",
    maxScore: 100,
    assignmentType: "homework",
    questions: [],
    rubric: [],
    submissionId: "sub-1",
    submissionContent: "",
    quizAnswers: [],
    submissionAttachmentKey: null,
    submissionStatus: "pending",
    score: null,
    feedback: null,
    aiSuggestedScore: null,
    aiFeedback: null,
    submittedAt: null,
    gradedAt: null,
    isOverdue: false,
    ...overrides,
  };
}

function makeWorkspace(): WorkspaceDashboardResponse {
  return {
    school: {
      id: "school-1",
      name: "三元示范学校",
      nameEn: "TriEdu Demo School",
      code: "TRIEDU",
      isDemo: true,
    },
    currentUser: {
      id: "stu-1",
      role: "student",
      displayName: "高敏一",
      displayNameEn: "Min Gao",
      classId: "cls-1",
      className: "九年级(1)班",
      classNameEn: "Grade 9(1)",
    },
    assignments: [],
    announcements: [],
  } as unknown as WorkspaceDashboardResponse;
}

function makeHub(overrides: Partial<StudentHubResponse> = {}): StudentHubResponse {
  return {
    enrolledClasses: [{ id: "cls-1", className: "九年级(1)班", gradeLevel: 9 }],
    assignments: [],
    announcements: [],
    timetable: [],
    dailyActivity: {
      streakDays: 3,
      dailyGoal: { completed: 2, total: 5, dueMistakesToday: 1 },
    },
    mistakesSummary: { total: 4, unmastered: 1, dueCount: 1 },
    knowledgeMastery: { nodes: [] },
    ...overrides,
  } as unknown as StudentHubResponse;
}

describe("第 6 轮学生端学习书桌与活页作业缺陷修复回归测试", () => {
  describe("1. 分题得分显示判断与只读空题回退文案", () => {
    it("按总分批改但未录入分题得分（earnedPoints 缺失）时不显示 0 / Y 分红标", () => {
      expect(hasValidQuestionEarnedScore(undefined)).toBe(false);
      expect(hasValidQuestionEarnedScore(null)).toBe(false);
      expect(
        hasValidQuestionEarnedScore({
          questionId: "q1",
          isObjective: false,
          maxPoints: 30,
          studentAnswer: "",
        }),
      ).toBe(false);
      expect(
        hasValidQuestionEarnedScore({
          questionId: "q1",
          isObjective: false,
          earnedPoints: Number.NaN,
          maxPoints: 30,
          studentAnswer: "",
        }),
      ).toBe(false);
      expect(
        hasValidQuestionEarnedScore({
          questionId: "q1",
          isObjective: false,
          earnedPoints: 28,
          maxPoints: 30,
          studentAnswer: "解答过程",
        }),
      ).toBe(true);
      expect(
        hasValidQuestionEarnedScore({
          questionId: "q1",
          isObjective: true,
          isCorrect: false,
          earnedPoints: 0,
          maxPoints: 10,
          studentAnswer: "B",
        }),
      ).toBe(true);
    });

    it("已录入有效分题得分时正确判断通过/失分样式", () => {
      expect(
        isQuestionGradePassing({
          questionId: "q1",
          isObjective: true,
          isCorrect: true,
          earnedPoints: 10,
          maxPoints: 10,
          studentAnswer: "A",
        }),
      ).toBe(true);
      expect(
        isQuestionGradePassing({
          questionId: "q2",
          isObjective: false,
          earnedPoints: 26,
          maxPoints: 30,
          studentAnswer: "步骤正确",
        }),
      ).toBe(true);
      expect(
        isQuestionGradePassing({
          questionId: "q3",
          isObjective: false,
          earnedPoints: 10,
          maxPoints: 30,
          studentAnswer: "不完整",
        }),
      ).toBe(false);
    });

    it("已批改只读视图中空分题作答不渲染可编辑占位符，且根据补充解答内容展示清晰提示", () => {
      expect(resolveReadonlyEmptyQuestionAnswerHint(true)).toBe("作答见下方补充解答区");
      expect(resolveReadonlyEmptyQuestionAnswerHint(false)).toBe("未单独填写分题作答");

      const noop = () => {};
      const htmlWithSupplementary = renderToStaticMarkup(
        createElement(QuizQuestionCard, {
          question: { id: "q1", type: "short_answer", prompt: "求顶点坐标", points: 30 },
          index: 0,
          answer: "",
          prevAnswer: "",
          hasSupplementaryContent: true,
          isReturned: false,
          showRevisionCompare: false,
          canEditAnswers: false,
          canUseSubjectTools: false,
          stemBarOpen: false,
          assignmentSubject: "数学",
          grade: {
            questionId: "q1",
            isObjective: false,
            maxPoints: 30,
            studentAnswer: "",
          },
          hydrationKey: "asg-1:1",
          onDraftMirrorChange: noop,
          onCommitAnswer: noop,
          onQuestionFocus: noop,
          onRegisterTextarea: noop,
          onRegisterSubjectiveHandle: noop,
        }),
      );

      expect(htmlWithSupplementary).toContain("30 分");
      expect(htmlWithSupplementary).not.toContain("0 / 30 分");
      expect(htmlWithSupplementary).not.toContain("question-score-badge-q1");
      expect(htmlWithSupplementary).toContain("作答见下方补充解答区");
      expect(htmlWithSupplementary).not.toContain("在此写下你的解题步骤与答案");
    });
  });

  describe("2. 限时测验开考前准备态 vs 开考进行中态区分与横幅去重", () => {
    it("未点击确认开始测验（无有效 startedAt）返回 preparing，正式开考返回 active", () => {
      expect(
        resolveTimedQuizBannerState({
          assignmentType: "quiz",
          submissionStatus: "pending",
          startedAt: null,
        }),
      ).toBe("preparing");
      expect(
        resolveTimedQuizBannerState({
          assignmentType: "quiz",
          submissionStatus: "pending",
          startedAt: "2026-12-31T09:00:00Z",
        }),
      ).toBe("active");
      expect(
        resolveTimedQuizBannerState({
          assignmentType: "quiz",
          submissionStatus: "graded",
          startedAt: "2026-12-31T09:00:00Z",
        }),
      ).toBe("none");
      expect(
        resolveTimedQuizBannerState({
          assignmentType: "homework",
          submissionStatus: "pending",
          startedAt: null,
        }),
      ).toBe("none");
    });

    it("开考前准备态仅渲染单条准备横幅，绝不提前出现「限时测验进行中」", () => {
      const quiz = makeAssignment({
        id: "quiz-1",
        titleZh: "一元二次方程与圆周角定理限时诊断测",
        assignmentType: "quiz",
        timeLimitMinutes: 30,
        submissionStatus: "pending",
        startedAt: null,
        questions: [],
      });

      const html = renderToStaticMarkup(
        createElement(StudentAssignmentsView, {
          assignments: [quiz],
          userId: "stu-1",
          initialAssignmentId: "quiz-1",
        }),
      );

      expect(html).toContain('data-exam-phase="preparing"');
      expect(html).toContain("限时测验考前准备");
      expect(html).toContain("开考后将自动锁定 AI 助教与搜题");
      expect(html).not.toContain("限时测验进行中");
      expect(html).not.toContain("防作弊锁已开启");
      expect(html).toContain("本测验为开放作答题型，满分 100 分。");
    });
  });

  describe("3. 学生端学习书桌与活页作业英文印章中英文双语本地化", () => {
    it("学习书桌印章在 zh-CN 下展示中文，在 en 下保持英文", () => {
      const zh = getOverviewStampLabels("zh-CN");
      expect(zh.study).toBe("自习");
      expect(zh.focus).toBe("专注");
      expect(zh.today).toBe("今日");
      expect(zh.overrideShifted).toBe("已调代课");
      expect(zh.overrideCancelled).toBe("已停课");
      expect(zh.flowerText(5)).toBe("5朵");

      const en = getOverviewStampLabels("en");
      expect(en.study).toBe("STUDY");
      expect(en.focus).toBe("FOCUS");
      expect(en.today).toBe("TODAY");
      expect(en.overrideShifted).toBe("Shifted");
      expect(en.overrideCancelled).toBe("Cancelled");
      expect(en.flowerText(5)).toBe("5★");
    });

    it("活页作业印章在 zh-CN 与 en 下正确映射 TASKS/REDO/TODO/QUIZ/PTS", () => {
      expect(getAssignmentCountStampText(7, "zh-CN")).toBe("共 7 项");
      expect(getAssignmentCountStampText(7, "en")).toBe("7 TASKS");

      expect(
        getAssignmentStatusStamp(
          { submissionStatus: "graded", score: 94, isOverdue: false, assignmentType: "homework" },
          "zh-CN",
        ).text,
      ).toBe("94 分");
      expect(
        getAssignmentStatusStamp(
          { submissionStatus: "graded", score: 94, isOverdue: false, assignmentType: "homework" },
          "en",
        ).text,
      ).toBe("94 PTS");

      expect(
        getAssignmentStatusStamp(
          { submissionStatus: "returned", score: null, isOverdue: false, assignmentType: "homework" },
          "zh-CN",
        ).text,
      ).toBe("待订正");
      expect(
        getAssignmentStatusStamp(
          { submissionStatus: "returned", score: null, isOverdue: false, assignmentType: "homework" },
          "en",
        ).text,
      ).toBe("REDO");

      expect(
        getAssignmentStatusStamp(
          { submissionStatus: "pending", score: null, isOverdue: false, assignmentType: "homework" },
          "zh-CN",
        ).text,
      ).toBe("待完成");
      expect(
        getAssignmentStatusStamp(
          { submissionStatus: "pending", score: null, isOverdue: false, assignmentType: "quiz" },
          "zh-CN",
        ).text,
      ).toBe("限时测");
      expect(
        getAssignmentStatusStamp(
          { submissionStatus: "pending", score: null, isOverdue: false, assignmentType: "quiz" },
          "en",
        ).text,
      ).toBe("QUIZ");
    });

    it("学习书桌今日课表调代课采用紧凑「已调代课」徽章且为截断课程名提供 title 提示", () => {
      vi.useFakeTimers();
      try {
        // 2026-12-28 周一
        vi.setSystemTime(new Date(2026, 11, 28, 9, 15, 0));
        const slot = {
          id: "slot-phy",
          classId: "cls-1",
          className: "九年级(1)班",
          classNameEn: "Grade 9(1)",
          teacherUserId: "tch-1",
          teacherName: "王老师",
          teacherNameEn: "Mr. Wang",
          dayOfWeek: "Mon",
          periodLabel: "第 3 节",
          startTime: "10:00",
          endTime: "10:45",
          subject: "物理（实验探究与电路综合调代课）",
          room: "理化实验室 203",
          overrideType: "substitute",
          overrideReason: "王老师临时调课",
        } as unknown as StudentTimetableSlot;
        const html = renderToStaticMarkup(
          createElement(I18nProvider, {
            initialLocale: "zh-CN",
            children: createElement(StudentOverviewView, {
              workspace: makeWorkspace(),
              hub: makeHub({ timetable: [slot] }),
              encouragements: null,
              onNavigateTab: () => {},
              onOpenAssignment: () => {},
              onOpenMistakeReview: () => {},
              onLaunchTutor: () => {},
            }),
          }),
        );

        expect(html).toContain('data-testid="overview-slot-override-badge-slot-phy"');
        expect(html).toContain("已调代课");
        expect(html).toContain('title="第 3 节 · 物理（实验探究与电路综合调代课）"');
        expect(html).not.toContain('data-stamp="SHIFT"');
        expect(html).not.toContain('data-stamp="STUDY"');
        expect(html).not.toContain('data-stamp="FOCUS"');
        expect(html).not.toContain('data-stamp="TODAY"');
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("4. 待完成作业计数口径统一 & 退回订正上次原答案回退文案", () => {
    it("3 份普通待交 + 1 份退回订正时，汇总总数为 4 且标注「含 1 份待订正」", () => {
      const summary = formatOverviewPendingAssignmentsSummary(3, 1);
      expect(summary.totalCount).toBe(4);
      expect(summary.returnedNote).toBe("含 1 份待订正");

      const onlyRegular = formatOverviewPendingAssignmentsSummary(3, 0);
      expect(onlyRegular.totalCount).toBe(3);
      expect(onlyRegular.returnedNote).toBeNull();

      const hub = makeHub({
        assignments: [
          makeAssignment({ id: "p1", titleZh: "作业1", submissionStatus: "pending" }),
          makeAssignment({ id: "p2", titleZh: "作业2", submissionStatus: "pending" }),
          makeAssignment({ id: "p3", titleZh: "作业3", submissionStatus: "pending" }),
          makeAssignment({ id: "r1", titleZh: "化学订正卷", submissionStatus: "returned" }),
        ],
      });

      const html = renderToStaticMarkup(
        createElement(StudentOverviewView, {
          workspace: makeWorkspace(),
          hub,
          encouragements: null,
          onNavigateTab: () => {},
          onOpenAssignment: () => {},
          onOpenMistakeReview: () => {},
          onLaunchTutor: () => {},
        }),
      );

      expect(html).toContain('data-testid="overview-pending-assignments-summary"');
      expect(html).toContain(">4<");
      expect(html).toContain("含 1 份待订正");
    });

    it("退回订正分题无单独答案但有补充解答时提示「见下方补充解答对照区」，全空时才提示「（上次未作答）」", () => {
      expect(resolvePreviousQuestionAnswerFallback("x = 2", "补充解答")).toBeNull();
      expect(resolvePreviousQuestionAnswerFallback("", "2H2 + O2 = 2H2O")).toBe(
        "见下方补充解答对照区",
      );
      expect(resolvePreviousQuestionAnswerFallback("   ", "   ")).toBe("（上次未作答）");
    });
  });

  describe("5. 0 题作业/互动教具卡片与限时测验确认文案格式化", () => {
    it("0 题时区分互动探究任务与自由作答题，有题时显示题目数", () => {
      expect(
        formatAssignmentQuestionCountLabel({
          questions: [{ id: "q1", type: "short_answer", prompt: "t", points: 10 }],
          descriptionZh: "",
        }),
      ).toBe("题目数：1 题");

      expect(
        formatAssignmentQuestionCountLabel({
          questions: [],
          descriptionZh: '请拖动参数观察抛物线：\n```subject-tool\n{"toolId":"math-geometry","state":{}}\n```',
        }),
      ).toBe("互动探究任务");

      expect(
        formatAssignmentQuestionCountLabel({
          questions: [],
          descriptionZh: "请上传手写解题步骤。",
        }),
      ).toBe("自由作答题");

      expect(formatQuizStartGateSummary(0, 100)).toBe("本测验为开放作答题型，满分 100 分。");
      expect(formatQuizStartGateSummary(5, 100)).toBe("本测验共 5 道题，满分 100 分。");
    });
  });

  describe("6. 去除横线纸纹理穿透，保持素纸面", () => {
    it("StudentOverviewView 与 StudentAssignmentsView 不再使用 rules=\"ruled\"", () => {
      const overviewSrc = fs.readFileSync(
        path.resolve("src/client/features/student/StudentOverviewView.tsx"),
        "utf8",
      );
      const assignmentsSrc = fs.readFileSync(
        path.resolve("src/client/features/student/StudentAssignmentsView.tsx"),
        "utf8",
      );

      expect(overviewSrc).not.toContain('rules="ruled"');
      expect(assignmentsSrc).not.toContain('rules="ruled"');

      const listHtml = renderToStaticMarkup(
        createElement(StudentAssignmentsView, {
          assignments: [makeAssignment({ id: "a1", questions: [] })],
          userId: "stu-1",
        }),
      );
      expect(listHtml).not.toContain('data-rules="ruled"');
      expect(listHtml).not.toContain('data-rules="index"');
    });
  });
});
