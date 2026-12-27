import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { GradebookResponse, UpsertGradebookCellResponse } from "../src/shared/types";
import {
  applyOptimisticGradebookCellUpdate,
  executeOptimisticGradebookCellCommit,
  makeGradebookCellKey,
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
  });
});
