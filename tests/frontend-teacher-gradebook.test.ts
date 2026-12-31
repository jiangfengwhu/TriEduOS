import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "../src/client/components/ui/button";
import type { GradebookResponse, UpsertGradebookCellResponse } from "../src/shared/types";
import {
  applyOptimisticGradebookCellUpdate,
  createDebouncedGradebookRefreshScheduler,
  cycleGradebookSort,
  DEFAULT_GRADEBOOK_SILENT_REFRESH_DEBOUNCE_MS,
  executeOptimisticGradebookCellCommit,
  filterAndSortGradebookStudents,
  findNextGradebookCell,
  formatBatchGradeResultMessage,
  isDirectEditTriggerKey,
  isGradebookCellEditable,
  makeGradebookCellKey,
  matchesGradebookStudentFilter,
  mergeGradebookWithStructuralSharing,
  rollbackGradebookCell,
  shouldShowFullGradebookLoading,
} from "../src/client/features/teacher/TeacherGradebookView";

const ROOT = resolve(process.cwd());

function createSampleGradebook(classId = "cls_math_01"): GradebookResponse {
  return {
    classId,
    className: "初三（1）班",
    classNameEn: "Grade 9 Class 1",
    totalStudents: 2,
    totalAssignments: 2,
    classAveragePercent: 86,
    overallCompletionRate: 0.9,
    assignments: [
      {
        id: "asg_01",
        titleZh: "二次函数顶点式练习",
        titleEn: "Quadratic Vertex Practice",
        assignmentType: "homework",
        maxScore: 100,
        dueAt: "2026-12-30T12:00:00.000Z",
        status: "published",
        averageScore: 88,
        gradedCount: 2,
        submittedCount: 2,
        completionRate: 1,
      },
      {
        id: "asg_02",
        titleZh: "几何证明阶段测验",
        titleEn: "Geometry Proof Quiz",
        assignmentType: "quiz",
        maxScore: 100,
        dueAt: "2026-12-31T12:00:00.000Z",
        status: "published",
        averageScore: 84,
        gradedCount: 1,
        submittedCount: 1,
        completionRate: 0.5,
      },
    ],
    students: [
      {
        studentId: "stu_01",
        displayName: "林星辰",
        displayNameEn: "Lin Xingchen",
        scores: {
          asg_01: {
            submissionId: "sub_01",
            score: 88,
            status: "graded",
            isDraftGrade: false,
          },
        },
        averageScore: 88,
        completionRate: 0.5,
        gradedCount: 1,
        totalAssignments: 2,
        masteryLevel: "proficient",
      },
      {
        studentId: "stu_02",
        displayName: "周子墨",
        displayNameEn: "Zhou Zimo",
        scores: {
          asg_01: {
            submissionId: "sub_02",
            score: null,
            status: "excused",
          },
          asg_02: {
            submissionId: "sub_03",
            score: 84,
            status: "graded",
          },
        },
        averageScore: 84,
        completionRate: 1,
        gradedCount: 1,
        excusedCount: 1,
        totalAssignments: 2,
        masteryLevel: "proficient",
      },
    ],
    weakPoints: [],
  };
}

describe("TeacherGradebookView 单格原位乐观更新、防重入与静默刷新", () => {
  it("仅在首次加载或切换班级且无本地数据时触发全表 loading，静默刷新绝不卸载表格", () => {
    const classAGradebook = createSampleGradebook("cls_math_01");

    // 首次进入无本地数据 -> 允许全表骨架屏
    expect(shouldShowFullGradebookLoading(null, "cls_math_01")).toBe(true);
    // 切换至不同班级且无本地数据 -> 允许全表骨架屏
    expect(shouldShowFullGradebookLoading(classAGradebook, "cls_math_02")).toBe(true);
    // 同班级已有本地数据 -> 不触发全表骨架屏
    expect(shouldShowFullGradebookLoading(classAGradebook, "cls_math_01")).toBe(false);
    // 静默刷新模式 -> 任何情况下都不触发全表 loading
    expect(shouldShowFullGradebookLoading(classAGradebook, "cls_math_01", { silent: true })).toBe(false);
    expect(shouldShowFullGradebookLoading(null, "cls_math_01", { silent: true })).toBe(false);
    expect(shouldShowFullGradebookLoading(classAGradebook, "cls_math_02", { silent: true })).toBe(false);
  });

  it("原位乐观更新仅变更目标单元格并保留其他学生行引用，回滚可恢复原分值/免考态/空值", () => {
    const base = createSampleGradebook();

    // 1. 已有分值单元格更新为新分数
    const updatedScore = applyOptimisticGradebookCellUpdate(base, "stu_01", "asg_01", {
      status: "graded",
      score: 96,
    });
    expect(updatedScore.nextGradebook.students[0].scores.asg_01.score).toBe(96);
    expect(updatedScore.nextGradebook.students[0].scores.asg_01.status).toBe("graded");
    expect(updatedScore.previousCell?.score).toBe(88);
    // 未修改的学生行保持原引用，避免无关整表重建
    expect(updatedScore.nextGradebook.students[1]).toBe(base.students[1]);

    const rolledBackScore = rollbackGradebookCell(
      updatedScore.nextGradebook,
      "stu_01",
      "asg_01",
      updatedScore.previousCell,
    );
    expect(rolledBackScore.students[0].scores.asg_01.score).toBe(88);
    expect(rolledBackScore.students[0].scores.asg_01.status).toBe("graded");

    // 2. 原本为空的单元格切换为免考 EX，再精准回滚删除该键
    const updatedEmpty = applyOptimisticGradebookCellUpdate(base, "stu_01", "asg_02", {
      status: "excused",
      score: null,
    });
    expect(updatedEmpty.previousCell).toBeUndefined();
    expect(updatedEmpty.nextGradebook.students[0].scores.asg_02).toEqual({
      status: "excused",
      score: null,
    });

    const rolledBackEmpty = rollbackGradebookCell(
      updatedEmpty.nextGradebook,
      "stu_01",
      "asg_02",
      updatedEmpty.previousCell,
    );
    expect(rolledBackEmpty.students[0].scores.asg_02).toBeUndefined();
  });

  it("单格保存立即原位乐观更新并仅标记当前单元格保存态，成功后触发静默刷新且绝不触发全表 loading", async () => {
    let state: GradebookResponse | null = createSampleGradebook();
    const inFlightCells = new Set<string>();
    const savingEvents: string[] = [];
    const silentRefreshes: string[] = [];
    const loadingTransitions: boolean[] = [];
    const toasts: Array<{ type: "success" | "error"; msg: string }> = [];

    let resolveApi!: (val: UpsertGradebookCellResponse) => void;
    const upsertCell = vi.fn(
      () =>
        new Promise<UpsertGradebookCellResponse>((resolve) => {
          resolveApi = resolve;
        }),
    );

    const commitPromise = executeOptimisticGradebookCellCommit({
      classId: "cls_math_01",
      studentId: "stu_01",
      assignmentId: "asg_01",
      raw: "95",
      inFlightCells,
      getGradebook: () => state,
      applyGradebookUpdate: (updater) => {
        state = updater(state);
      },
      onSavingStart: (key) => savingEvents.push(`start:${key}`),
      onSavingEnd: (key) => savingEvents.push(`end:${key}`),
      upsertCell,
      onSilentRefresh: (classId) => {
        const showLoading = shouldShowFullGradebookLoading(state, classId, { silent: true });
        loadingTransitions.push(showLoading);
        silentRefreshes.push(classId);
      },
      onSuccessMessage: (msg) => toasts.push({ type: "success", msg }),
      onErrorMessage: (msg) => toasts.push({ type: "error", msg }),
    });

    const cellKey = makeGradebookCellKey("stu_01", "asg_01");
    // 请求尚未返回时，单元格已原位乐观更新且处于局部保存态
    expect(state?.students[0].scores.asg_01.score).toBe(95);
    expect(inFlightCells.has(cellKey)).toBe(true);
    expect(savingEvents).toEqual([`start:${cellKey}`]);

    resolveApi({
      cell: {
        submissionId: "sub_01",
        assignmentId: "asg_01",
        studentId: "stu_01",
        status: "graded",
        score: 95,
        isDraftGrade: true,
      },
    });

    const outcome = await commitPromise;
    expect(outcome).toBe("committed");
    expect(upsertCell).toHaveBeenCalledTimes(1);
    expect(state?.students[0].scores.asg_01.isDraftGrade).toBe(true);
    expect(inFlightCells.has(cellKey)).toBe(false);
    expect(savingEvents).toEqual([`start:${cellKey}`, `end:${cellKey}`]);
    expect(silentRefreshes).toEqual(["cls_math_01"]);
    expect(loadingTransitions).toEqual([false]);
    expect(toasts).toEqual([{ type: "success", msg: "已录入成绩：95 分" }]);
  });

  it("inFlightCellsRef 防重入守卫阻止 Enter 与 onBlur 并发重复提交同一单元格", async () => {
    let state: GradebookResponse | null = createSampleGradebook();
    const inFlightCells = new Set<string>();

    let resolveApi!: () => void;
    const upsertCell = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveApi = resolve;
        }),
    );

    const baseDeps = {
      classId: "cls_math_01",
      studentId: "stu_01",
      assignmentId: "asg_01",
      raw: "92",
      inFlightCells,
      getGradebook: () => state,
      applyGradebookUpdate: (updater: (prev: GradebookResponse | null) => GradebookResponse | null) => {
        state = updater(state);
      },
      onSavingStart: vi.fn(),
      onSavingEnd: vi.fn(),
      upsertCell,
      onSilentRefresh: vi.fn(),
      onSuccessMessage: vi.fn(),
      onErrorMessage: vi.fn(),
    };

    // 模拟 Enter 与紧随其后的 onBlur 并发触发
    const enterCommit = executeOptimisticGradebookCellCommit(baseDeps);
    const blurCommit = executeOptimisticGradebookCellCommit(baseDeps);

    expect(await blurCommit).toBe("skipped");
    expect(upsertCell).toHaveBeenCalledTimes(1);

    resolveApi();
    expect(await enterCommit).toBe("committed");
    expect(inFlightCells.size).toBe(0);

    // 完成后再次修改同一单元格应允许正常提交
    const secondEdit = executeOptimisticGradebookCellCommit({
      ...baseDeps,
      raw: "EX",
      upsertCell: vi.fn().mockResolvedValue(undefined),
    });
    expect(await secondEdit).toBe("committed");
    expect(state?.students[0].scores.asg_01.status).toBe("excused");
    expect(state?.students[0].scores.asg_01.score).toBeNull();
  });

  it("请求失败时精准回滚目标单元格原值并给出错误提示，且不覆盖其他单元格并发修改", async () => {
    let state: GradebookResponse | null = createSampleGradebook();
    const inFlightCells = new Set<string>();
    const silentRefresh = vi.fn();
    const errors: string[] = [];

    let rejectCell1!: (err: Error) => void;
    const upsertCell1 = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectCell1 = reject;
        }),
    );

    const commitCell1 = executeOptimisticGradebookCellCommit({
      classId: "cls_math_01",
      studentId: "stu_01",
      assignmentId: "asg_01",
      raw: "99",
      inFlightCells,
      getGradebook: () => state,
      applyGradebookUpdate: (updater) => {
        state = updater(state);
      },
      onSavingStart: vi.fn(),
      onSavingEnd: vi.fn(),
      upsertCell: upsertCell1,
      onSilentRefresh: silentRefresh,
      onSuccessMessage: vi.fn(),
      onErrorMessage: (msg) => errors.push(msg),
    });

    // 在单元格 1 请求在途期间，教师并发修改另一个单元格（stu_02, asg_02）并成功
    const commitCell2 = await executeOptimisticGradebookCellCommit({
      classId: "cls_math_01",
      studentId: "stu_02",
      assignmentId: "asg_02",
      raw: "91",
      inFlightCells,
      getGradebook: () => state,
      applyGradebookUpdate: (updater) => {
        state = updater(state);
      },
      onSavingStart: vi.fn(),
      onSavingEnd: vi.fn(),
      upsertCell: vi.fn().mockResolvedValue(undefined),
      onSilentRefresh: vi.fn(),
      onSuccessMessage: vi.fn(),
      onErrorMessage: vi.fn(),
    });
    expect(commitCell2).toBe("committed");
    expect(state?.students[0].scores.asg_01.score).toBe(99);
    expect(state?.students[1].scores.asg_02.score).toBe(91);

    // 单元格 1 保存失败 -> 仅精准回滚 (stu_01, asg_01) 到 88，保留 (stu_02, asg_02) 的 91
    rejectCell1(new Error("网络超时"));
    const outcome = await commitCell1;

    expect(outcome).toBe("rolled_back");
    expect(state?.students[0].scores.asg_01.score).toBe(88);
    expect(state?.students[0].scores.asg_01.status).toBe("graded");
    expect(state?.students[1].scores.asg_02.score).toBe(91);
    expect(silentRefresh).not.toHaveBeenCalled();
    expect(inFlightCells.size).toBe(0);
    expect(errors[0]).toContain("保存成绩失败");
    expect(errors[0]).toContain("网络超时");
  });

  it("TeacherGradebookView 源码满足静默刷新、防重入与 Looseleaf 纸墨规范静态守卫", () => {
    const src = readFileSync(
      resolve(ROOT, "src/client/features/teacher/TeacherGradebookView.tsx"),
      "utf8",
    );

    expect(src).toContain("inFlightCellsRef");
    expect(src).toContain("savingCellKey");
    expect(src).toContain("shouldShowFullGradebookLoading");
    expect(src).toContain("{ silent: true }");
    // 遵守全局隐藏滚动条与禁止常驻 animate-pulse 规范
    expect(src).not.toMatch(/animate-pulse/);
    expect(src).not.toMatch(/scrollbar-width:\s*(?:thin|auto)/i);
    expect(src).toContain("batchGradeAssignmentColumnApi");
    expect(src).toContain("DropdownMenu");
    expect(src).toContain("overwriteGraded");
    expect(src).toContain("overwriteExcused");
  });
});

describe("TeacherGradebookView 电子表格键盘导航、多维筛选排序与列级批处理", () => {
  function createRichGradebook(): GradebookResponse {
    return {
      classId: "cls_math_09",
      className: "初三（2）班",
      classNameEn: "Grade 9 Class 2",
      totalStudents: 4,
      totalAssignments: 3,
      classAveragePercent: 82,
      overallCompletionRate: 0.75,
      assignments: [
        {
          id: "asg_1",
          titleZh: "二次函数基础练习",
          titleEn: "Quadratic Basics",
          assignmentType: "homework",
          maxScore: 100,
          dueAt: "2026-12-20T12:00:00.000Z",
          status: "published",
          draftGradedCount: 1,
          averageScore: 86,
          gradedCount: 3,
          submittedCount: 3,
          completionRate: 0.75,
        },
        {
          id: "asg_2",
          titleZh: "圆的性质随堂测验",
          titleEn: "Circle Quiz",
          assignmentType: "quiz",
          maxScore: 100,
          dueAt: "2026-12-22T12:00:00.000Z",
          status: "published",
          draftGradedCount: 0,
          averageScore: 78,
          gradedCount: 2,
          submittedCount: 3,
          completionRate: 0.75,
        },
        {
          id: "asg_3",
          titleZh: "期中综合模拟",
          titleEn: "Midterm Mock",
          assignmentType: "midterm",
          maxScore: 100,
          dueAt: "2026-12-25T12:00:00.000Z",
          status: "published",
          draftGradedCount: 0,
          averageScore: 80,
          gradedCount: 2,
          submittedCount: 2,
          completionRate: 0.5,
        },
      ],
      students: [
        {
          studentId: "s1",
          displayName: "林星辰",
          displayNameEn: "Lin Xingchen",
          scores: {
            asg_1: { score: 92, status: "graded", isDraftGrade: true },
            asg_2: { score: null, status: "not_assigned" },
            asg_3: { score: 90, status: "graded" },
          },
          averageScore: 91,
          weightedAverageScore: 91.5,
          completionRate: 1,
          gradedCount: 2,
          totalAssignments: 3,
          masteryLevel: "excellent",
        },
        {
          studentId: "s2",
          displayName: "周子墨",
          displayNameEn: "Zhou Zimo",
          scores: {
            asg_1: { score: 78, status: "graded", isLate: true, latePenaltyApplied: 5 },
            asg_2: { score: null, status: "returned", revisionCount: 1 },
            asg_3: { score: 76, status: "graded" },
          },
          averageScore: 77,
          weightedAverageScore: 76.8,
          completionRate: 0.67,
          gradedCount: 2,
          totalAssignments: 3,
          masteryLevel: "developing",
        },
        {
          studentId: "s3",
          displayName: "陈雨桐",
          displayNameEn: "Chen Yutong",
          scores: {
            asg_1: { score: null, status: "not_assigned" },
            asg_2: { score: 85, status: "graded" },
          },
          averageScore: 85,
          weightedAverageScore: 85,
          completionRate: 0.5,
          gradedCount: 1,
          totalAssignments: 3,
          masteryLevel: "proficient",
        },
        {
          studentId: "s4",
          displayName: "王明轩",
          displayNameEn: "Wang Mingxuan",
          scores: {
            asg_1: { score: 54, status: "graded" },
            asg_2: { score: null, status: "excused" },
            asg_3: { score: null, status: "pending" },
          },
          averageScore: 54,
          weightedAverageScore: 54,
          completionRate: 0.67,
          gradedCount: 1,
          excusedCount: 1,
          totalAssignments: 3,
          masteryLevel: "needs-support",
          zScore: -2.1,
          isOutlier: true,
        },
      ],
      weakPoints: [],
    };
  }

  it("findNextGradebookCell 按方向移动焦点并自动跳过 not_assigned 单元格", () => {
    const gb = createRichGradebook();

    // 水平右移：(s1, asg_1) -> 跳过 (s1, asg_2)[not_assigned] -> (s1, asg_3)
    expect(findNextGradebookCell(gb.students, gb.assignments, "s1", "asg_1", "right")).toEqual({
      studentId: "s1",
      assignmentId: "asg_3",
      cellKey: "s1:asg_3",
    });

    // 水平左移：(s1, asg_3) -> 跳过 (s1, asg_2)[not_assigned] -> (s1, asg_1)
    expect(findNextGradebookCell(gb.students, gb.assignments, "s1", "asg_3", "left")).toEqual({
      studentId: "s1",
      assignmentId: "asg_1",
      cellKey: "s1:asg_1",
    });

    // 纵向下移：(s2, asg_1) -> 跳过 (s3, asg_1)[not_assigned] -> (s4, asg_1)
    expect(findNextGradebookCell(gb.students, gb.assignments, "s2", "asg_1", "down")).toEqual({
      studentId: "s4",
      assignmentId: "asg_1",
      cellKey: "s4:asg_1",
    });

    // 纵向上移：(s4, asg_1) -> 跳过 (s3, asg_1)[not_assigned] -> (s2, asg_1)
    expect(findNextGradebookCell(gb.students, gb.assignments, "s4", "asg_1", "up")).toEqual({
      studentId: "s2",
      assignmentId: "asg_1",
      cellKey: "s2:asg_1",
    });

    // 边界处无下一单元格返回 null
    expect(findNextGradebookCell(gb.students, gb.assignments, "s1", "asg_1", "up")).toBeNull();
    expect(findNextGradebookCell(gb.students, gb.assignments, "s4", "asg_3", "right")).toBeNull();
    expect(findNextGradebookCell(gb.students, gb.assignments, "s4", "asg_3", "down")).toBeNull();

    // not_assigned 单元格不可编辑，excused / pending 单元格可编辑
    expect(isGradebookCellEditable(gb.students[0], "asg_2")).toBe(false);
    expect(isGradebookCellEditable(gb.students[3], "asg_2")).toBe(true);
    expect(isGradebookCellEditable(gb.students[3], "asg_3")).toBe(true);
  });

  it("isDirectEditTriggerKey 仅响应数字、小数点与 EX 起始键并忽略组合快捷键", () => {
    expect(isDirectEditTriggerKey({ key: "8" })).toBe(true);
    expect(isDirectEditTriggerKey({ key: "." })).toBe(true);
    expect(isDirectEditTriggerKey({ key: "e" })).toBe(true);
    expect(isDirectEditTriggerKey({ key: "E" })).toBe(true);
    expect(isDirectEditTriggerKey({ key: "e", ctrlKey: true })).toBe(false);
    expect(isDirectEditTriggerKey({ key: "5", metaKey: true })).toBe(false);
    expect(isDirectEditTriggerKey({ key: "5", altKey: true })).toBe(false);
    expect(isDirectEditTriggerKey({ key: "a" })).toBe(false);
    expect(isDirectEditTriggerKey({ key: "Enter" })).toBe(false);
  });

  it("支持中英文姓名搜索与 6 种多维状态筛选，且不篡改原始学生列表", () => {
    const gb = createRichGradebook();
    const originalOrder = gb.students.map((s) => s.studentId);

    // 中文名搜索
    expect(
      gb.students
        .filter((s) => matchesGradebookStudentFilter(s, gb.assignments, "星辰", "all"))
        .map((s) => s.studentId),
    ).toEqual(["s1"]);

    // 英文名不区分大小写搜索
    expect(
      gb.students
        .filter((s) => matchesGradebookStudentFilter(s, gb.assignments, "zimo", "all"))
        .map((s) => s.studentId),
    ).toEqual(["s2"]);

    // 含缺交：s3(asg_3 缺失) 与 s4(asg_3 pending 无分)；s1 的 asg_2 为 not_assigned 不算缺交
    expect(
      gb.students
        .filter((s) => matchesGradebookStudentFilter(s, gb.assignments, "", "missing"))
        .map((s) => s.studentId),
    ).toEqual(["s3", "s4"]);

    // 含迟交
    expect(
      gb.students
        .filter((s) => matchesGradebookStudentFilter(s, gb.assignments, "", "late"))
        .map((s) => s.studentId),
    ).toEqual(["s2"]);

    // 待订正
    expect(
      gb.students
        .filter((s) => matchesGradebookStudentFilter(s, gb.assignments, "", "returned"))
        .map((s) => s.studentId),
    ).toEqual(["s2"]);

    // 含草稿
    expect(
      gb.students
        .filter((s) => matchesGradebookStudentFilter(s, gb.assignments, "", "draft"))
        .map((s) => s.studentId),
    ).toEqual(["s1"]);

    // 离群学生
    expect(
      gb.students
        .filter((s) => matchesGradebookStudentFilter(s, gb.assignments, "", "outlier"))
        .map((s) => s.studentId),
    ).toEqual(["s4"]);

    expect(gb.students.map((s) => s.studentId)).toEqual(originalOrder);
  });

  it("表头循环排序支持姓名、作业列与总评的默认/升序/降序切换，空值始终置底", () => {
    const gb = createRichGradebook();

    const s1 = cycleGradebookSort(null, { kind: "assignment", assignmentId: "asg_1" });
    expect(s1).toEqual({ key: { kind: "assignment", assignmentId: "asg_1" }, direction: "asc" });
    const s2 = cycleGradebookSort(s1, { kind: "assignment", assignmentId: "asg_1" });
    expect(s2).toEqual({ key: { kind: "assignment", assignmentId: "asg_1" }, direction: "desc" });
    const s3 = cycleGradebookSort(s2, { kind: "assignment", assignmentId: "asg_1" });
    expect(s3).toBeNull();

    // 按 asg_1 升序：s4(54), s2(78), s1(92), s3(not_assigned -> 置底)
    const ascAsg1 = filterAndSortGradebookStudents(gb.students, gb.assignments, {
      searchQuery: "",
      statusFilter: "all",
      sortState: s1,
      useWeightedTotal: false,
    });
    expect(ascAsg1.map((s) => s.studentId)).toEqual(["s4", "s2", "s1", "s3"]);

    // 按 asg_1 降序：s1(92), s2(78), s4(54), s3(not_assigned -> 仍置底)
    const descAsg1 = filterAndSortGradebookStudents(gb.students, gb.assignments, {
      searchQuery: "",
      statusFilter: "all",
      sortState: s2,
      useWeightedTotal: false,
    });
    expect(descAsg1.map((s) => s.studentId)).toEqual(["s1", "s2", "s4", "s3"]);

    // 排序后键盘向下导航严格跟随视图顺序
    expect(findNextGradebookCell(descAsg1, gb.assignments, "s1", "asg_1", "down")?.studentId).toBe(
      "s2",
    );

    // 按加权总评降序：s1(91.5), s3(85), s2(76.8), s4(54)
    const descTotal = filterAndSortGradebookStudents(gb.students, gb.assignments, {
      searchQuery: "",
      statusFilter: "all",
      sortState: { key: { kind: "total" }, direction: "desc" },
      useWeightedTotal: true,
    });
    expect(descTotal.map((s) => s.studentId)).toEqual(["s1", "s3", "s2", "s4"]);
  });

  it("formatBatchGradeResultMessage 清晰反馈更新人数与跳过人数明细", () => {
    expect(
      formatBatchGradeResultMessage("fill_default", {
        assignmentId: "asg_1",
        classId: "cls_1",
        mode: "fill_default",
        updatedCount: 6,
        skippedGradedCount: 0,
        skippedExcusedCount: 0,
        skippedSubmittedCount: 0,
      }),
    ).toBe("已完成「未交批量赋默认分」：共更新 6 人");

    expect(
      formatBatchGradeResultMessage("excuse_missing", {
        assignmentId: "asg_1",
        classId: "cls_1",
        mode: "excuse_missing",
        updatedCount: 4,
        skippedGradedCount: 12,
        skippedExcusedCount: 1,
        skippedSubmittedCount: 2,
      }),
    ).toBe("已完成「未交批量免考 (EX)」：更新 4 人，跳过 15 人（已评分 12、已免考 1、已提交 2）");
  });

  it("src/client/lib/api.ts 正确封装 POST /classes/:classId/assignments/:assignmentId/batch-grade", () => {
    const apiSrc = readFileSync(resolve(ROOT, "src/client/lib/api.ts"), "utf8");
    expect(apiSrc).toContain("export function batchGradeAssignmentColumnApi(");
    expect(apiSrc).toContain(
      "/classes/${encodeURIComponent(classId)}/assignments/${encodeURIComponent(assignmentId)}/batch-grade",
    );
  });
});

describe("TeacherGradebookView 性能优化：无墨线轻量按钮、防抖合批静默刷新与结构共享", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("Button 传入 disableInk 时不渲染 svg[data-ink] 或 data-ink-host，并提供纯 CSS 交互态类", () => {
    const props: React.ComponentProps<typeof Button> & { "data-gradebook-cell-trigger": string } = {
      type: "button",
      variant: "ghost",
      disableInk: true,
      "data-gradebook-cell-trigger": "true",
    };
    const html = renderToStaticMarkup(React.createElement(Button, props, "95"));

    expect(html).not.toContain("data-ink=");
    expect(html).not.toContain("data-ink-host");
    expect(html).not.toContain("data-ink-sink");
    expect(html).toContain('data-ink-disabled="true"');
    expect(html).toContain('data-gradebook-cell-trigger="true"');
    expect(html).toContain("hover:bg-paper-shade/80");
    expect(html).toContain("focus-visible:ring-2");

    const buttonSrc = readFileSync(resolve(ROOT, "src/client/components/ui/button.tsx"), "utf8");
    expect(buttonSrc).toContain("disableInk = false");
    expect(buttonSrc).toContain("enabled: !disableInk");
  });

  it("连续提交 10 个单元格时，upsertGradebookCellApi 调用 10 次，静默全表刷新在防抖窗口后仅合并执行 1 次", async () => {
    vi.useFakeTimers();

    const students = Array.from({ length: 10 }, (_, idx) => ({
      studentId: `stu_${idx + 1}`,
      displayName: `学生${idx + 1}`,
      displayNameEn: `Student ${idx + 1}`,
      scores: {},
      averageScore: null,
      completionRate: 0,
      gradedCount: 0,
      totalAssignments: 1,
      masteryLevel: "no-data" as const,
    }));

    let state: GradebookResponse | null = {
      ...createSampleGradebook("cls_perf_01"),
      totalStudents: 10,
      totalAssignments: 1,
      assignments: [createSampleGradebook("cls_perf_01").assignments[0]],
      students,
    };

    const inFlightCells = new Set<string>();
    const upsertCell = vi.fn().mockResolvedValue(undefined);
    const silentRefresh = vi.fn().mockResolvedValue(undefined);
    const scheduler = createDebouncedGradebookRefreshScheduler({
      delayMs: DEFAULT_GRADEBOOK_SILENT_REFRESH_DEBOUNCE_MS,
      hasInFlightCommits: () => inFlightCells.size > 0,
      onRefresh: silentRefresh,
    });

    for (let i = 0; i < 10; i += 1) {
      const outcome = await executeOptimisticGradebookCellCommit({
        classId: "cls_perf_01",
        studentId: `stu_${i + 1}`,
        assignmentId: "asg_01",
        raw: String(80 + i),
        inFlightCells,
        getGradebook: () => state,
        applyGradebookUpdate: (updater) => {
          state = updater(state);
        },
        onSavingStart: vi.fn(),
        onSavingEnd: vi.fn(),
        upsertCell,
        onSilentRefresh: (classId) => scheduler.schedule(classId),
        onSuccessMessage: vi.fn(),
        onErrorMessage: vi.fn(),
      });
      expect(outcome).toBe("committed");
      vi.advanceTimersByTime(150);
    }

    expect(upsertCell).toHaveBeenCalledTimes(10);
    expect(silentRefresh).toHaveBeenCalledTimes(0);

    await vi.advanceTimersByTimeAsync(DEFAULT_GRADEBOOK_SILENT_REFRESH_DEBOUNCE_MS);
    expect(silentRefresh).toHaveBeenCalledTimes(1);
    expect(silentRefresh).toHaveBeenCalledWith("cls_perf_01");

    scheduler.dispose();
  });

  it("存在在途单格提交时延后静默刷新，同班级单飞去重，切换班级或卸载时立即取消挂起定时器", async () => {
    vi.useFakeTimers();

    let inFlightCount = 1;
    let resolveFirstRefresh!: () => void;
    const onRefresh = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveFirstRefresh = resolve;
        }),
    );

    const scheduler = createDebouncedGradebookRefreshScheduler({
      delayMs: 600,
      hasInFlightCommits: () => inFlightCount > 0,
      onRefresh,
    });

    // 1. 有在途提交时，到期自动顺延，不提前刷新
    scheduler.schedule("cls_a");
    await vi.advanceTimersByTimeAsync(600);
    expect(onRefresh).toHaveBeenCalledTimes(0);

    // 2. 在途提交完成后，下一个防抖窗口触发 1 次刷新
    inFlightCount = 0;
    await vi.advanceTimersByTimeAsync(600);
    expect(onRefresh).toHaveBeenCalledTimes(1);

    // 3. 刷新飞行期间再次 schedule，单飞去重不并发，待完成后补跑 1 次
    scheduler.schedule("cls_a");
    await vi.advanceTimersByTimeAsync(600);
    expect(onRefresh).toHaveBeenCalledTimes(1);

    resolveFirstRefresh();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(600);
    expect(onRefresh).toHaveBeenCalledTimes(2);

    // 4. 切换班级调用 cancel()，不触发旧班级残留刷新
    resolveFirstRefresh();
    await Promise.resolve();
    scheduler.schedule("cls_a");
    scheduler.cancel();
    await vi.advanceTimersByTimeAsync(1200);
    expect(onRefresh).toHaveBeenCalledTimes(2);

    // 5. 组件卸载调用 dispose()，后续定时器与新调度均不再触发
    scheduler.schedule("cls_b");
    scheduler.dispose();
    await vi.advanceTimersByTimeAsync(1200);
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });

  it("mergeGradebookWithStructuralSharing 保留未变更学生行与单元格引用，并准确更新已变更行与全班统计", () => {
    const prev = createSampleGradebook("cls_math_01");
    const nextFromServer: GradebookResponse = {
      ...createSampleGradebook("cls_math_01"),
      classAveragePercent: 90,
      weakPoints: [
        {
          assignmentId: "asg_02",
          titleZh: "几何证明阶段测验",
          titleEn: "Geometry Proof Quiz",
          averagePercent: 72,
          belowThresholdCount: 3,
          knowledgeGaps: ["全等三角形判定"],
        },
      ],
      students: [
        {
          ...prev.students[0],
          averageScore: 94,
          scores: {
            asg_01: { ...prev.students[0].scores.asg_01 },
            asg_02: {
              submissionId: "sub_new",
              score: 100,
              status: "graded",
              isDraftGrade: true,
            },
          },
        },
        {
          ...prev.students[1],
          scores: {
            asg_01: { ...prev.students[1].scores.asg_01 },
            asg_02: { ...prev.students[1].scores.asg_02 },
          },
        },
      ],
    };

    const merged = mergeGradebookWithStructuralSharing(prev, nextFromServer);

    // 全班统计与薄弱知识点准确更新
    expect(merged.classAveragePercent).toBe(90);
    expect(merged.weakPoints).toHaveLength(1);

    // 未变更的学生行（stu_02）保持完全相同的对象引用与 scores 引用
    expect(merged.students[1]).toBe(prev.students[1]);
    expect(merged.students[1].scores).toBe(prev.students[1].scores);

    // 已变更的学生行（stu_01）更新为新引用，但其内部未变更的 asg_01 单元格仍复用原引用
    expect(merged.students[0]).not.toBe(prev.students[0]);
    expect(merged.students[0].averageScore).toBe(94);
    expect(merged.students[0].scores.asg_01).toBe(prev.students[0].scores.asg_01);
    expect(merged.students[0].scores.asg_02.score).toBe(100);

    // 切换班级时直接采用新数据
    const otherClass = createSampleGradebook("cls_math_02");
    expect(mergeGradebookWithStructuralSharing(prev, otherClass)).toBe(otherClass);
  });

  it("TeacherGradebookView 源码在单元格按钮与作业列菜单按钮启用 disableInk，并接入防抖调度器与结构共享", () => {
    const src = readFileSync(
      resolve(ROOT, "src/client/features/teacher/TeacherGradebookView.tsx"),
      "utf8",
    );

    expect(src).toContain("disableInk");
    expect(src).toContain("createDebouncedGradebookRefreshScheduler");
    expect(src).toContain("mergeGradebookWithStructuralSharing");
    expect(src).toContain("silentRefreshSchedulerRef");
    // 确认三处高频按钮均声明了 disableInk
    const disableInkMatches = src.match(/\bdisableInk\b/g) ?? [];
    expect(disableInkMatches.length).toBeGreaterThanOrEqual(3);
  });

  it("单元格与行头去墨水轻量化、剥离 ledger 纸纹重算、接入 useDeferredValue 与重型子视图按需懒加载", () => {
    const src = readFileSync(
      resolve(ROOT, "src/client/features/teacher/TeacherGradebookView.tsx"),
      "utf8",
    );
    const chartSrc = readFileSync(
      resolve(ROOT, "src/client/features/teacher/GradebookDistributionChart.tsx"),
      "utf8",
    );

    // 1. 单元格不再使用 Stamp 手绘 SVG，不再静态导入 Stamp
    expect(src).not.toContain('from "@/components/ui/stamp"');
    expect(src).not.toContain("<Stamp");
    expect(src).toContain('data-gradebook-pill="excused"');
    expect(src).toContain('data-gradebook-pill="draft"');

    // 确认 GradebookCell 内部不再渲染 <Button，改用语义化原生 <button> 且保留核心属性
    const cellStart = src.indexOf("const GradebookCell = memo(function GradebookCell(");
    const rowStart = src.indexOf("const GradebookRow = memo(function GradebookRow(");
    expect(cellStart).toBeGreaterThan(-1);
    expect(rowStart).toBeGreaterThan(cellStart);
    const cellBlock = src.slice(cellStart, rowStart);
    expect(cellBlock).not.toContain("<Button");
    expect(cellBlock).toContain('data-gradebook-cell-trigger="true"');
    expect(cellBlock).toContain("gradebook-open-paper-");
    expect(cellBlock).toContain("gradebook-returned-badge-");
    expect(cellBlock).toContain("gradebook-late-badge-");
    expect((cellBlock.match(/\bdisableInk\b/g) ?? []).length).toBeGreaterThanOrEqual(2);

    // 确认 GradebookRow 行头离群 Badge 启用 disableInk
    const distStart = src.indexOf(
      "const GradebookDistributionCard = memo(function GradebookDistributionCard(",
    );
    expect(distStart).toBeGreaterThan(rowStart);
    const rowBlock = src.slice(rowStart, distStart);
    expect(rowBlock).toContain("gradebook-outlier-badge-");
    expect(rowBlock).toContain("disableInk");

    // 2. 剥离包裹成绩矩阵的 <Paper stock="ledger" rules="ledger">
    expect(src).not.toContain('rules="ledger"');
    expect(src).not.toContain('stock="ledger"');
    expect(src).toContain('data-testid="gradebook-ledger-surface"');

    // 3. 搜索筛选接入 useDeferredValue，visibleStudents 消费延迟查询值
    expect(src).toContain("useDeferredValue(searchQuery)");
    expect(src).toContain("searchQuery: deferredSearchQuery");

    // 4. 分布图表与学期报告单抽屉拆分为 lazy() + Suspense，且抽屉仅在打开态条件挂载
    expect(src).not.toContain('from "@/components/ui/chart"');
    expect(src).not.toContain('import { TermReportCardDrawer } from "./TermReportCardDrawer"');
    expect(src).toContain('lazy(() => import("./GradebookDistributionChart"))');
    expect(src).toContain('import("./TermReportCardDrawer")');
    expect(src).toContain("<Suspense");
    expect(src).toContain("activeClass?.id && reportCardDrawerOpen");

    // 确认独立图表子模块正确封装 ChartContainer 与 BarChart
    expect(chartSrc).toContain('from "@/components/ui/chart"');
    expect(chartSrc).toContain("<ChartContainer");
    expect(chartSrc).toContain("<BarChart");
    expect(chartSrc).toContain("integerAxis");
  });
});
