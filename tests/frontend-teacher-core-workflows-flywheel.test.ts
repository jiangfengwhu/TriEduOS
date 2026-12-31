import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AssignmentQuestion,
  AssignmentQuestionAnalyticsResponse,
  GradebookStudentRow,
  SubmissionItem,
} from "../src/shared/types";
import {
  collectQuestionsFromAssignmentApi,
  fetchClassGradebookWeightsApi,
  fetchStudentProfile360Api,
  getAssignmentQuestionAnalyticsApi,
  translateMessageApi,
  updateClassGradebookWeightsApi,
} from "../src/client/api";
import { resolveTeacherPrefillRoute } from "../src/client/features/workspaces/TeacherWorkbench";
import { buildLessonPlanToAssignmentDraft } from "../src/client/features/teacher/TeacherLessonPrepView";
import {
  getGradebookHeatmapCellClass,
  resolveStudentDisplayScore,
} from "../src/client/features/teacher/TeacherGradebookView";
import {
  buildInitialQuestionScoresMap,
  buildQuestionScoresPayload,
  computeQuestionScoresTotal,
} from "../src/client/features/teacher/TeacherAssignmentsView";
import {
  buildQuestionAnalyticsRemediationContext,
  formatRemediationAdditionalContext,
} from "../src/client/lib/remediation-context";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("教师端 7 项核心工作流与 4 项跨页飞轮：API 契约守卫", () => {
  it("6 个新增前端 API 封装均已导出并命中正确的 Go 后端路由与 HTTP 方法", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
      text: async () => JSON.stringify({ ok: true }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await collectQuestionsFromAssignmentApi({
      assignmentId: "asg_101",
      subjectCode: "MATH",
      gradeLevel: 9,
    });
    await fetchClassGradebookWeightsApi("cls_1");
    await updateClassGradebookWeightsApi("cls_1", {
      weights: { homework: 40, quiz: 20, midterm: 20, final: 20 },
      missingCategoryPolicy: "normalize",
    });
    await getAssignmentQuestionAnalyticsApi("asg_101");
    await fetchStudentProfile360Api("cls_1", "stu_9");
    await translateMessageApi("msg_42", { targetLocale: "en", provider: "openai" });

    expect(fetchMock).toHaveBeenCalledTimes(6);

    const calls = fetchMock.mock.calls.map(([url, init]) => ({
      url: String(url),
      method: (init as RequestInit | undefined)?.method ?? "GET",
      body: (init as RequestInit | undefined)?.body,
    }));

    expect(calls[0].url).toContain("/api/teacher/question-bank/from-assignment");
    expect(calls[0].method).toBe("POST");
    expect(JSON.parse(String(calls[0].body))).toMatchObject({
      assignmentId: "asg_101",
      subjectCode: "MATH",
      gradeLevel: 9,
    });

    expect(calls[1].url).toContain("/api/classes/cls_1/gradebook/weights");
    expect(calls[1].method).toBe("GET");

    expect(calls[2].url).toContain("/api/classes/cls_1/gradebook/weights");
    expect(calls[2].method).toBe("PUT");
    expect(JSON.parse(String(calls[2].body))).toMatchObject({
      weights: { homework: 40, quiz: 20, midterm: 20, final: 20 },
      missingCategoryPolicy: "normalize",
    });

    expect(calls[3].url).toContain("/api/assignments/asg_101/question-analytics");
    expect(calls[3].method).toBe("GET");

    expect(calls[4].url).toContain("/api/classes/cls_1/students/stu_9/profile360");
    expect(calls[4].method).toBe("GET");

    expect(calls[5].url).toContain("/api/messages/msg_42/translate");
    expect(calls[5].method).toBe("POST");
    expect(JSON.parse(String(calls[5].body))).toMatchObject({
      targetLocale: "en",
      provider: "openai",
    });
  });

  it("教师端关键视图已恢复 StudentProfile360LoopbackCard、BYOD 教材、双语翻译与 chapterId 透传", () => {
    const classesSrc = readClient("features/teacher/TeacherClassesView.tsx");
    expect(classesSrc).toContain("StudentProfile360LoopbackCard");
    expect(classesSrc).toContain("fetchStudentProfile360Api");
    expect(classesSrc).toContain('data-testid="student-profile360-sheet"');

    const prepSrc = readClient("features/teacher/TeacherLessonPrepView.tsx");
    expect(prepSrc).toContain("CustomTextbookWizardDialog");
    expect(prepSrc).toContain("formatRemediationAdditionalContext");
    expect(prepSrc).toContain("setSelectedChapterId(plan.chapterId");
    expect(prepSrc).toContain('data-testid="lesson-prep-to-assignment-btn"');

    const msgSrc = readClient("features/teacher/TeacherMessagesView.tsx");
    expect(msgSrc).toContain("translateMessageApi");
    expect(msgSrc).toContain("resolveDefaultTranslationTargetLocale");

    const bubbleSrc = readClient("features/messaging/MessageTimelineBubbleList.tsx");
    expect(bubbleSrc).toContain("onTranslateMessage");
    expect(bubbleSrc).toContain("translationsByMessageId");

    const gradebookSrc = readClient("features/teacher/TeacherGradebookView.tsx");
    expect(gradebookSrc).toContain("fetchClassGradebookWeightsApi");
    expect(gradebookSrc).toContain("updateClassGradebookWeightsApi");
    expect(gradebookSrc).toContain('data-testid="gradebook-weights-sheet"');
    expect(gradebookSrc).toContain('data-testid="gradebook-heatmap-toggle"');
    expect(gradebookSrc).toContain("normalizeRemediationContext");

    const assignmentsSrc = [
      readClient("features/teacher/TeacherAssignmentsView.tsx"),
      readClient("features/teacher/TeacherRedPenGradingPanel.tsx"),
    ].join("\n");
    expect(assignmentsSrc).toContain("collectQuestionsFromAssignmentApi");
    expect(assignmentsSrc).toContain("getAssignmentQuestionAnalyticsApi");
    expect(assignmentsSrc).toContain("buildQuestionAnalyticsRemediationContext");
    expect(assignmentsSrc).toContain("questionScores");
  });
});

describe("TeacherWorkbench 跨页路由与上下文总线契约", () => {
  it("resolveTeacherPrefillRoute 将 gradebook_weights 准确映射为 gradebookAction=open-weights", () => {
    const resolved = resolveTeacherPrefillRoute({
      formKey: "gradebook_weights",
      classId: "cls_math_9",
    });
    expect(resolved).toEqual({
      tab: "gradebook",
      classId: "cls_math_9",
      gradebookAction: "open-weights",
      formKey: "gradebook_weights",
    });
  });

  it("TeacherWorkbench 完整接通 4 条跨页教学飞轮回调与状态消费", () => {
    const wbSrc = readClient("features/workspaces/TeacherWorkbench.tsx");
    expect(wbSrc).toContain("pendingAssignmentDraft");
    expect(wbSrc).toContain("pendingRemediationContext");
    expect(wbSrc).toContain("pendingGradebookAction");
    expect(wbSrc).toContain("pendingMessageStudentId");
    expect(wbSrc).toContain("onCreateTargetedAssignment={handleDeliverAssignmentDraft}");
    expect(wbSrc).toContain("onMessageStudent={handleOpenDirectMessageForStudent}");
    expect(wbSrc).toContain("onCreateAssignmentFromPlan={handleDeliverAssignmentDraft}");
    expect(wbSrc).toContain("onStartRemediationLesson={handleDeliverRemediationContext}");
  });
});

describe("教师端核心辅助函数行为回归测试", () => {
  it("buildLessonPlanToAssignmentDraft 正确保留教材/章节与分层作业题目", () => {
    const draft = buildLessonPlanToAssignmentDraft({
      activePlanId: "lp_01",
      topic: "二次函数顶点式与图像平移",
      subject: "数学",
      textbookId: "tb_math_9",
      chapterId: "ch_quad_02",
      keyPointsText: "顶点式 y=a(x-h)^2+k、配方法符号变换",
      tierContent: {
        foundation: "将 y=x^2-4x+3 化为顶点式并写出顶点坐标",
        advanced: "求抛物线向左平移 2 个单位后的解析式",
        challenge: "结合最值问题讨论含参二次函数",
      },
      targetClassId: "cls_9a",
    });

    expect(draft.sourceLessonPlanId).toBe("lp_01");
    expect(draft.targetClassId).toBe("cls_9a");
    expect(draft.textbookId).toBe("tb_math_9");
    expect(draft.chapterId).toBe("ch_quad_02");
    expect(draft.questions.length).toBe(3);
    expect(draft.knowledgePoints).toContain("顶点式 y=a(x-h)^2+k");
    expect(draft.questions[0].prompt).toContain("基础层");
    expect(draft.descriptionZh).toContain("顶点式 y=a(x-h)^2+k");
  });

  it("成绩册热力图配色与加权总评优先级解析正确", () => {
    expect(getGradebookHeatmapCellClass(95, 100, true)).toContain("green");
    expect(getGradebookHeatmapCellClass(75, 100, true)).toContain("ink-you");
    expect(getGradebookHeatmapCellClass(65, 100, true)).toContain("marker");
    expect(getGradebookHeatmapCellClass(50, 100, true)).toContain("red");
    expect(getGradebookHeatmapCellClass(95, 100, false)).toBe("");
    expect(getGradebookHeatmapCellClass(null, 100, true)).toBe("");

    const weightedStudent: GradebookStudentRow = {
      studentId: "stu_1",
      displayName: "林星辰",
      displayNameEn: "Lin",
      scores: {},
      averageScore: 82,
      weightedAverageScore: 88.5,
      zScore: -1.6,
      isOutlier: true,
      gradedCount: 4,
      totalAssignments: 4,
      completionRate: 1,
      masteryLevel: "proficient",
    };
    expect(resolveStudentDisplayScore(weightedStudent, [], true)).toEqual({
      value: 88.5,
      isWeighted: true,
    });
    expect(resolveStudentDisplayScore(weightedStudent, [], false)).toEqual({
      value: 82,
      isWeighted: false,
    });
  });

  it("逐题打分初始化、总分汇总与提交载荷构造正确", () => {
    const questions: AssignmentQuestion[] = [
      { id: "q1", type: "single_choice", prompt: "题目1", points: 20 },
      { id: "q2", type: "short_answer", prompt: "题目2", points: 30 },
    ];
    const mockSubmission = {
      id: "sub_1",
      assignmentId: "asg_1",
      studentUserId: "stu_1",
      studentName: "林星辰",
      status: "submitted",
      questionScores: [{ questionId: "q1", score: 18, maxPoints: 20 }],
    } as SubmissionItem;

    const initial = buildInitialQuestionScoresMap(questions, mockSubmission);
    expect(initial.q1).toBe(18);
    expect(initial.q2).toBeUndefined();

    const updated = { ...initial, q2: 26 };
    expect(computeQuestionScoresTotal(questions, updated)).toBe(44);

    const payload = buildQuestionScoresPayload(questions, { q1: 25, q2: 26 });
    expect(payload).toBeDefined();
    expect(payload).toHaveLength(2);
    expect(payload?.[0]).toEqual({
      questionId: "q1",
      score: 20, // clamped to maxPoints
      maxPoints: 20,
    });
    expect(payload?.[1]).toEqual({
      questionId: "q2",
      score: 26,
      maxPoints: 30,
    });
  });

  it("逐题薄弱分析可无缝构造补救备课上下文并生成 AI 补充指令", () => {
    const analytics: AssignmentQuestionAnalyticsResponse = {
      assignmentId: "asg_88",
      titleZh: "二次函数综合测验",
      titleEn: "Quadratic Quiz",
      classId: "cls_9a",
      maxScore: 30,
      totalSubmissions: 30,
      knowledgePoints: ["配方法", "顶点式"],
      questions: [
        {
          questionId: "q1",
          index: 1,
          prompt: "求二次函数顶点坐标",
          type: "short_answer",
          maxPoints: 20,
          answeredCount: 30,
          totalSubmissions: 30,
          averageScore: 10,
          scoreRate: 50,
          lowScoreRate: 0.4,
          mostConfusingDistractor: "顶点符号写反",
          subjectiveErrorSummary: ["配方法漏除二次项系数"],
        },
        {
          questionId: "q2",
          index: 2,
          prompt: "基础代入求值",
          type: "single_choice",
          maxPoints: 10,
          answeredCount: 30,
          totalSubmissions: 30,
          averageScore: 9.2,
          scoreRate: 92,
          lowScoreRate: 0.05,
        },
      ],
    };

    const remediationCtx = buildQuestionAnalyticsRemediationContext(analytics);
    expect(remediationCtx.classId).toBe("cls_9a");
    expect(remediationCtx.sourceAssignmentId).toBe("asg_88");
    expect(remediationCtx.knowledgePoints).toEqual(["配方法", "顶点式"]);
    expect(remediationCtx.frequentMistakes).toHaveLength(1);
    expect(remediationCtx.frequentMistakes?.[0].prompt).toBe("求二次函数顶点坐标");

    const promptNote = formatRemediationAdditionalContext(remediationCtx, "zh-CN");
    expect(promptNote).toContain("配方法");
    expect(promptNote).toContain("二次函数综合测验");
    expect(promptNote).toContain("求二次函数顶点坐标");
  });
});
