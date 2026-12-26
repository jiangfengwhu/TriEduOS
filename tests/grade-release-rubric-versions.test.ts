import { afterEach, describe, expect, it, vi } from "vitest";
import {
  collectRubricFromAssignmentApi,
  createRubricTemplateApi,
  listRubricTemplatesApi,
  listSubmissionVersions,
  releaseAssignmentGrades,
  setSubmissionGradeRelease,
  updateRubricTemplateApi,
} from "../src/client/lib/api";
import {
  applyRubricLevelSelection,
  buildDefaultRubricLevels,
  calculateRubricTotalPoints,
  filterDisplaySubmissionVersions,
  getGradeReleasePolicyLabel,
  getSubmissionVersionEventLabel,
  isGradePendingReleaseForViewer,
  normalizeRubricItems,
} from "../src/client/lib/rubricUtils";
import type {
  AssignmentRubricItem,
  RubricTemplateItem,
  SubmissionVersionItem,
} from "../src/shared/types";

describe("多档位量规规范化与历史扁平量规向后兼容", () => {
  it("完整保留历史 3 字段扁平量规且不强行注入 levels", () => {
    const legacy: AssignmentRubricItem[] = [
      { criterion: "内容完整性", maxPoints: 40, description: "涵盖全部题目要求" },
      { criterion: "逻辑与规范", maxPoints: 60, description: "推理严谨、书写工整" },
    ];
    const normalized = normalizeRubricItems(legacy);
    expect(normalized).toHaveLength(2);
    expect(normalized[0]).toEqual({
      criterion: "内容完整性",
      maxPoints: 40,
      description: "涵盖全部题目要求",
    });
    expect(normalized[0].levels).toBeUndefined();
    expect(calculateRubricTotalPoints(normalized)).toBe(100);
  });

  it("自动按分值降序排列多档位并同步修正维度满分", () => {
    const raw: AssignmentRubricItem[] = [
      {
        criterion: " 论点与立意 ",
        maxPoints: 15,
        description: "立意明确",
        levels: [
          { label: "合格", points: 12, description: "基本切题" },
          { label: "优秀", points: 20, description: "深刻独到" },
          { label: "   ", points: 5, description: "无效档位" },
          { label: "良好", points: 16, description: "观点清晰" },
        ],
      },
    ];
    const normalized = normalizeRubricItems(raw);
    expect(normalized).toHaveLength(1);
    expect(normalized[0].criterion).toBe("论点与立意");
    expect(normalized[0].maxPoints).toBe(20);
    expect(normalized[0].levels?.map((l) => l.label)).toEqual(["优秀", "良好", "合格"]);
    expect(normalized[0].levels?.map((l) => l.points)).toEqual([20, 16, 12]);
  });

  it("支持点击量规档位自动填充对应分值并汇总总分", () => {
    const rubric: AssignmentRubricItem[] = [
      {
        criterion: "论点",
        maxPoints: 20,
        description: "",
        levels: [
          { label: "优秀", points: 20, description: "" },
          { label: "良好", points: 16, description: "" },
        ],
      },
      {
        criterion: "结构",
        maxPoints: 10,
        description: "",
        levels: [
          { label: "优秀", points: 10, description: "" },
          { label: "合格", points: 6, description: "" },
        ],
      },
    ];

    const step1 = applyRubricLevelSelection(rubric, [], "论点", {
      label: "良好",
      points: 16,
      description: "",
    });
    expect(step1.totalScore).toBe(16);
    expect(step1.rubricScores[0].selectedLevelLabel).toBe("良好");

    const step2 = applyRubricLevelSelection(rubric, step1.rubricScores, "结构", {
      label: "合格",
      points: 6,
      description: "",
    });
    expect(step2.totalScore).toBe(22);
    expect(step2.rubricScores[1].score).toBe(6);
  });

  it("能够为任意满分生成默认四档评分细则", () => {
    const levels = buildDefaultRubricLevels(25);
    expect(levels).toHaveLength(4);
    expect(levels[0].label).toBe("优秀");
    expect(levels[0].points).toBe(25);
    expect(levels[3].points).toBeLessThan(levels[0].points);
  });
});

describe("放分策略与待发布状态展示判断", () => {
  it("草稿未放分或 gradePendingRelease=true 时对学生/家长隐藏成绩", () => {
    expect(isGradePendingReleaseForViewer({ gradePendingRelease: true })).toBe(true);
    expect(isGradePendingReleaseForViewer({ gradeReleaseStatus: "draft" })).toBe(true);
    expect(
      isGradePendingReleaseForViewer({
        gradePendingRelease: false,
        gradeReleaseStatus: "released",
      }),
    ).toBe(false);
    expect(isGradePendingReleaseForViewer({})).toBe(false);
  });

  it("正确返回放分策略与版本触发事件中文标签", () => {
    expect(getGradeReleasePolicyLabel("manual")).toBe("手动统一放分");
    expect(getGradeReleasePolicyLabel("immediate")).toBe("批改后立即放分");
    expect(getGradeReleasePolicyLabel(undefined)).toBe("批改后立即放分");

    expect(getSubmissionVersionEventLabel("current")).toBe("当前版本");
    expect(getSubmissionVersionEventLabel("submit")).toBe("首次提交归档");
    expect(getSubmissionVersionEventLabel("return")).toBe("退回订正前归档");
    expect(getSubmissionVersionEventLabel("resubmit")).toBe("重新提交前归档");
    expect(getSubmissionVersionEventLabel("regrade_snapshot")).toBe("重评前快照");
    expect(getSubmissionVersionEventLabel("manual_snapshot")).toBe("手动快照");
  });
});

describe("前后端 API 契约对齐验证（放分、量规模板库、提交版本历史）", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("setSubmissionGradeRelease 发送布尔 release 字段（立即放分 / 重新隐藏）", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        submission: {
          id: "sub_1",
          gradeReleaseStatus: "released",
          gradeReleasedAt: "2026-12-26T12:00:00Z",
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await setSubmissionGradeRelease("sub_1", "released");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("/submissions/sub_1/release");
    const releaseInit = fetchMock.mock.calls[0][1] as RequestInit;
    expect(releaseInit.method).toBe("PUT");
    expect(JSON.parse(String(releaseInit.body))).toEqual({ release: true });

    await setSubmissionGradeRelease("sub_1", "draft");
    const hideInit = fetchMock.mock.calls[1][1] as RequestInit;
    expect(JSON.parse(String(hideInit.body))).toEqual({ release: false });
  });

  it("量规模板库 API 严格对齐后端字段 creatorUserId / subjectCode / gradeLevel / items", async () => {
    const sampleTemplate: RubricTemplateItem = {
      id: "rub_1",
      schoolId: "sch_1",
      creatorUserId: "tch_1",
      scope: "school",
      subjectCode: "math",
      gradeLevel: 8,
      title: "几何证明量规",
      description: "适用于八年级",
      items: [
        {
          criterion: "逻辑推导",
          maxPoints: 20,
          description: "推理严密",
          levels: [{ label: "优秀", points: 20, description: "无误" }],
        },
      ],
      totalPoints: 20,
      usageCount: 3,
      createdAt: "2026-12-26T10:00:00Z",
      updatedAt: "2026-12-26T10:00:00Z",
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ templates: [sampleTemplate] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({ template: sampleTemplate }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ template: sampleTemplate }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({ template: sampleTemplate }),
      });
    vi.stubGlobal("fetch", fetchMock);

    // 1. 列表查询参数使用 subjectCode（而非 subject / gradeBand）
    const listRes = await listRubricTemplatesApi({
      scope: "school",
      subjectCode: "math",
      q: "几何",
    });
    const listUrl = new URL(String(fetchMock.mock.calls[0][0]), "http://localhost");
    expect(listUrl.pathname).toBe("/api/teacher/rubric-templates");
    expect(listUrl.searchParams.get("scope")).toBe("school");
    expect(listUrl.searchParams.get("subjectCode")).toBe("math");
    expect(listUrl.searchParams.get("q")).toBe("几何");
    expect(listUrl.searchParams.has("subject")).toBe(false);
    expect(listUrl.searchParams.has("gradeBand")).toBe(false);
    expect(listRes.templates[0].creatorUserId).toBe("tch_1");
    expect(listRes.templates[0].items).toHaveLength(1);

    // 2. 新建模板发送 subjectCode / gradeLevel / items
    await createRubricTemplateApi({
      title: "几何证明量规",
      scope: "school",
      subjectCode: "math",
      gradeLevel: 8,
      description: "适用于八年级",
      items: sampleTemplate.items,
    });
    const createBody = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body));
    expect(createBody).toMatchObject({
      title: "几何证明量规",
      scope: "school",
      subjectCode: "math",
      gradeLevel: 8,
    });
    expect(Array.isArray(createBody.items)).toBe(true);
    expect(createBody.rubricItems).toBeUndefined();
    expect(createBody.subject).toBeUndefined();
    expect(createBody.gradeBand).toBeUndefined();

    // 3. 更新模板发送 items
    await updateRubricTemplateApi("rub_1", {
      title: "几何证明量规 v2",
      subjectCode: "math",
      gradeLevel: 9,
      items: sampleTemplate.items,
    });
    const updateBody = JSON.parse(String((fetchMock.mock.calls[2][1] as RequestInit).body));
    expect(updateBody.gradeLevel).toBe(9);
    expect(updateBody.items).toHaveLength(1);

    // 4. 从作业收藏模板发送 subjectCode / gradeLevel
    await collectRubricFromAssignmentApi({
      assignmentId: "asg_1",
      title: "期中写作·量规",
      scope: "personal",
      subjectCode: "chinese",
      gradeLevel: 7,
    });
    const collectBody = JSON.parse(String((fetchMock.mock.calls[3][1] as RequestInit).body));
    expect(collectBody).toEqual({
      assignmentId: "asg_1",
      title: "期中写作·量规",
      scope: "personal",
      subjectCode: "chinese",
      gradeLevel: 7,
    });
  });

  it("releaseAssignmentGrades 正确解析 alreadyReleasedCount 与 totalGradedCount", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        assignmentId: "asg_1",
        releasedCount: 3,
        alreadyReleasedCount: 2,
        totalGradedCount: 5,
        releasedSubmissionIds: ["sub_1", "sub_2", "sub_3"],
        notifiedStudents: 3,
        notifiedParents: 2,
        gradesReleasedAt: "2026-12-26T12:00:00Z",
        idempotentNoop: false,
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await releaseAssignmentGrades("asg_1");
    expect(res.releasedCount).toBe(3);
    expect(res.alreadyReleasedCount).toBe(2);
    expect(res.totalGradedCount).toBe(5);
    expect(res.gradesReleasedAt).toBe("2026-12-26T12:00:00Z");
  });

  it("提交版本历史契约支持 isCurrent 与 answers，教师端并排对比过滤掉 current 条目", async () => {
    const mockVersions: SubmissionVersionItem[] = [
      {
        id: "sver_1",
        submissionId: "sub_1",
        assignmentId: "asg_1",
        studentUserId: "stu_1",
        versionNumber: 1,
        triggerEvent: "return",
        content: "第一版作答",
        answers: [{ questionId: "q1", answer: "A" }],
        score: 70,
        feedback: "请补充推导",
        gradeReleaseStatus: "released",
        submittedAt: "2026-12-25T10:00:00Z",
        gradedAt: "2026-12-25T11:00:00Z",
        createdAt: "2026-12-25T12:00:00Z",
        isCurrent: false,
      },
      {
        id: "current_sub_1",
        submissionId: "sub_1",
        assignmentId: "asg_1",
        studentUserId: "stu_1",
        versionNumber: 2,
        triggerEvent: "current",
        content: "订正后作答",
        answers: [{ questionId: "q1", answer: "B" }],
        score: 95,
        feedback: "订正准确",
        gradeReleaseStatus: "released",
        submittedAt: "2026-12-26T10:00:00Z",
        gradedAt: "2026-12-26T11:00:00Z",
        createdAt: "2026-12-26T11:00:00Z",
        isCurrent: true,
      },
    ];

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        submissionId: "sub_1",
        versions: mockVersions,
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await listSubmissionVersions("sub_1");
    expect(res.versions).toHaveLength(2);
    expect(res.versions[0].answers?.[0].answer).toBe("A");
    expect(res.versions[1].isCurrent).toBe(true);

    // 教师端并排对比模式过滤掉 isCurrent 条目，避免当前版本与自己对比
    const teacherCompareList = filterDisplaySubmissionVersions(res.versions, "teacher", true);
    expect(teacherCompareList).toHaveLength(1);
    expect(teacherCompareList[0].id).toBe("sver_1");

    // 学生端保留全部版本（含当前版本）
    const studentList = filterDisplaySubmissionVersions(res.versions, "student", false);
    expect(studentList).toHaveLength(2);
    expect(getSubmissionVersionEventLabel(studentList[1].triggerEvent)).toBe("当前版本");
  });
});
