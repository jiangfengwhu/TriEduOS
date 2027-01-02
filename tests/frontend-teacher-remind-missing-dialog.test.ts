import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AssignmentExtensionItem,
  ClassStudentSummary,
  RemindMissingSubmissionsResponse,
  SubmissionItem,
} from "@shared/types";
import { remindMissingSubmissions } from "@/lib/api";
import {
  formatRemindMissingReceipt,
  groupRemindMissingCandidates,
} from "@/features/teacher/teacherAssignmentHelpers";

const ROOT = resolve(process.cwd());

function makeStudent(overrides: Partial<ClassStudentSummary> & { studentId: string }): ClassStudentSummary {
  return {
    displayName: `学生${overrides.studentId}`,
    displayNameEn: `Student ${overrides.studentId}`,
    email: `${overrides.studentId}@example.com`,
    parentBound: true,
    ...overrides,
  };
}

function makeSubmission(
  overrides: Partial<SubmissionItem> & { studentUserId: string; status: SubmissionItem["status"] },
): SubmissionItem {
  return {
    id: `sub_${overrides.studentUserId}`,
    assignmentId: "asg_1",
    studentName: `学生${overrides.studentUserId}`,
    studentNameEn: `Student ${overrides.studentUserId}`,
    content: "",
    score: null,
    feedback: null,
    submittedAt: null,
    gradedAt: null,
    ...overrides,
  };
}

describe("教师端定向催交：API 透传、分组过滤与完整回执测试", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("1. remindMissingSubmissions API 请求体构造与向后兼容", () => {
    it("传入非空 studentIds 时去重裁剪并通过 JSON body 透传至后端接口", async () => {
      const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(
          JSON.stringify({
            assignmentId: "asg_1",
            remindedStudents: 2,
            remindedParents: 2,
            notifiedParents: 2,
            alreadyRemindedCount: 0,
            skippedWithoutParent: 0,
            remindedCount: 2,
            remindedStudentIds: ["stu_1", "stu_2"],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

      const res = await remindMissingSubmissions("asg_1", {
        studentIds: [" stu_1 ", "stu_2", "stu_1", ""],
      });

      expect(res.remindedStudents).toBe(2);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] ?? [];
      expect(String(url)).toContain("/api/assignments/asg_1/remind-missing");
      expect(init?.method).toBe("POST");
      expect(init?.body).toBe(JSON.stringify({ studentIds: ["stu_1", "stu_2"] }));
    });

    it("无参调用或 studentIds 为空数组时不发送 body，保持向后兼容", async () => {
      const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
        new Response(
          JSON.stringify({
            assignmentId: "asg_2",
            remindedStudents: 1,
            remindedParents: 1,
            notifiedParents: 1,
            alreadyRemindedCount: 0,
            skippedWithoutParent: 0,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

      await remindMissingSubmissions("asg_2");
      await remindMissingSubmissions("asg_2", { studentIds: [] });
      await remindMissingSubmissions("asg_2", { studentIds: ["   "] });

      expect(fetchMock).toHaveBeenCalledTimes(3);
      for (const call of fetchMock.mock.calls) {
        const [, init] = call;
        expect(init?.method).toBe("POST");
        expect(init?.body).toBeUndefined();
      }
    });
  });

  describe("2. 未提交 / 待订正分组与 targetStudentIds 交集过滤", () => {
    const roster: ClassStudentSummary[] = [
      makeStudent({ studentId: "stu_no_sub", displayName: "林一", studentNo: "01", parentBound: true }),
      makeStudent({ studentId: "stu_pending", displayName: "陈二", studentNo: "02", parentBound: false }),
      makeStudent({
        studentId: "stu_returned",
        displayName: "张三",
        studentNo: "03",
        parentBound: undefined,
        linkedParents: [{ parentId: "p_3", displayName: "张父", displayNameEn: "Parent", relationship: "father" }],
      }),
      makeStudent({ studentId: "stu_submitted", displayName: "李四", studentNo: "04", parentBound: true }),
      makeStudent({ studentId: "stu_graded", displayName: "王五", studentNo: "05", parentBound: true }),
      makeStudent({ studentId: "stu_excused", displayName: "赵六", studentNo: "06", parentBound: true }),
    ];

    const submissions: SubmissionItem[] = [
      makeSubmission({ studentUserId: "stu_pending", status: "pending" }),
      makeSubmission({
        studentUserId: "stu_returned",
        status: "returned",
        returnReason: "第 3 题解题步骤不完整",
      }),
      makeSubmission({ studentUserId: "stu_submitted", status: "submitted" }),
      makeSubmission({ studentUserId: "stu_graded", status: "graded", score: 92 }),
      makeSubmission({ studentUserId: "stu_excused", status: "excused" }),
    ];

    it("全班作业按后端一致口径分为「未提交」（无记录/pending）与「待订正」（returned）两组", () => {
      const grouped = groupRemindMissingCandidates(roster, submissions);

      expect(grouped.unsubmitted.map((s) => s.studentId)).toEqual(["stu_no_sub", "stu_pending"]);
      expect(grouped.unsubmitted[0]?.parentBound).toBe(true);
      expect(grouped.unsubmitted[1]?.parentBound).toBe(false);

      expect(grouped.returned.map((s) => s.studentId)).toEqual(["stu_returned"]);
      expect(grouped.returned[0]?.parentBound).toBe(true);
      expect(grouped.returned[0]?.returnReason).toBe("第 3 题解题步骤不完整");

      expect(grouped.all.map((s) => s.studentId)).toEqual([
        "stu_no_sub",
        "stu_pending",
        "stu_returned",
      ]);
    });

    it("分层/指定学生作业仅保留 targetStudentIds 交集学生", () => {
      const grouped = groupRemindMissingCandidates(roster, submissions, [
        "stu_pending",
        "stu_returned",
        "stu_submitted",
        "stu_non_existent",
      ]);

      expect(grouped.unsubmitted.map((s) => s.studentId)).toEqual(["stu_pending"]);
      expect(grouped.returned.map((s) => s.studentId)).toEqual(["stu_returned"]);
      expect(grouped.all.map((s) => s.studentId)).toEqual(["stu_pending", "stu_returned"]);
    });

    it("全员均已提交/已批改/已免交时返回空分组", () => {
      const allDoneRoster = roster.filter((s) =>
        ["stu_submitted", "stu_graded", "stu_excused"].includes(s.studentId),
      );
      const grouped = groupRemindMissingCandidates(allDoneRoster, submissions);
      expect(grouped.unsubmitted).toHaveLength(0);
      expect(grouped.returned).toHaveLength(0);
      expect(grouped.all).toHaveLength(0);
      expect(grouped.excludedExtendedCount).toBe(0);
    });

    it("自动排除处于有效延期窗口（extendedDueAt > now）的未交与待订正学生，同时保留延期已过期的学生", () => {
      const nowMs = Date.parse("2027-03-10T12:00:00.000Z");
      const makeExtension = (
        studentId: string,
        extendedDueAt: string,
      ): AssignmentExtensionItem => ({
        id: `ext_${studentId}`,
        assignmentId: "asg_1",
        studentId,
        displayName: `学生${studentId}`,
        displayNameEn: `Student ${studentId}`,
        extendedDueAt,
        waiveLatePenalty: true,
        reason: "病假延期",
        grantedBy: "tch_1",
        submissionStatus: "pending",
        isLate: false,
        latePenaltyApplied: 0,
        score: null,
        createdAt: "2027-03-09T08:00:00.000Z",
        updatedAt: "2027-03-09T08:00:00.000Z",
      });

      const extensions: AssignmentExtensionItem[] = [
        // 有效延期（未提交学生）-> 排除并计入 excludedExtendedCount
        makeExtension("stu_no_sub", "2027-03-12T12:00:00.000Z"),
        // 有效延期（待订正学生）-> 排除并计入 excludedExtendedCount
        makeExtension("stu_returned", "2027-03-11T12:00:00.000Z"),
        // 已过期延期（pending 学生）-> 仍应保留在催交名单中
        makeExtension("stu_pending", "2027-03-10T11:59:59.000Z"),
        // 已提交学生的有效延期 -> 不属于催交候选，不计入 excludedExtendedCount
        makeExtension("stu_submitted", "2027-03-12T12:00:00.000Z"),
      ];

      const grouped = groupRemindMissingCandidates(roster, submissions, null, extensions, nowMs);
      expect(grouped.excludedExtendedCount).toBe(2);
      expect(grouped.unsubmitted.map((s) => s.studentId)).toEqual(["stu_pending"]);
      expect(grouped.returned).toHaveLength(0);
      expect(grouped.all.map((s) => s.studentId)).toEqual(["stu_pending"]);
    });
  });

  describe("3. 完整学生/家长送达与 12 小时去重回执文案生成", () => {
    it("全量成功且无去重、无未绑家长时展示清晰的学生与家长触达数", () => {
      const res: RemindMissingSubmissionsResponse = {
        assignmentId: "asg_1",
        remindedStudents: 5,
        remindedParents: 6,
        notifiedParents: 6,
        alreadyRemindedCount: 0,
        skippedWithoutParent: 0,
      };
      const receipt = formatRemindMissingReceipt(res);
      expect(receipt.tone).toBe("success");
      expect(receipt.message).toBe("已提醒 5 位学生，同步通知 6 位家长");
    });

    it("存在 12 小时去重跳过与未绑定家长时完整拼接所有回执项，且支持 remindedParents 回退 notifiedParents", () => {
      const res: RemindMissingSubmissionsResponse = {
        assignmentId: "asg_1",
        remindedStudents: 3,
        notifiedParents: 2,
        alreadyRemindedCount: 2,
        skippedWithoutParent: 1,
      };
      const receipt = formatRemindMissingReceipt(res);
      expect(receipt.tone).toBe("success");
      expect(receipt.remindedParents).toBe(2);
      expect(receipt.message).toBe(
        "已提醒 3 位学生，同步通知 2 位家长，12 小时内已提醒跳过 2 人，1 人未绑定家长",
      );
    });

    it("所选学生在 12 小时内均已被提醒时返回 info 提示而非误报失败", () => {
      const res: RemindMissingSubmissionsResponse = {
        assignmentId: "asg_1",
        remindedStudents: 0,
        remindedParents: 0,
        notifiedParents: 0,
        alreadyRemindedCount: 4,
        skippedWithoutParent: 0,
      };
      const receipt = formatRemindMissingReceipt(res);
      expect(receipt.tone).toBe("info");
      expect(receipt.message).toContain("4");
      expect(receipt.message).toContain("12 小时");
      expect(receipt.message).toContain("自动跳过");
    });

    it("无可提醒学生且无去重时返回 info 提示", () => {
      const res: RemindMissingSubmissionsResponse = {
        assignmentId: "asg_1",
        remindedStudents: 0,
        remindedParents: 0,
        notifiedParents: 0,
        alreadyRemindedCount: 0,
        skippedWithoutParent: 0,
      };
      const receipt = formatRemindMissingReceipt(res);
      expect(receipt.tone).toBe("info");
      expect(receipt.message).toContain("无需提醒");
    });

    it("存在 skippedExtendedCount 时在成功回执与零发送回执中清晰展示有效延期跳过人数", () => {
      const partial = formatRemindMissingReceipt({
        assignmentId: "asg_1",
        remindedStudents: 2,
        remindedParents: 2,
        notifiedParents: 2,
        alreadyRemindedCount: 1,
        skippedWithoutParent: 0,
        skippedExtendedCount: 3,
      });
      expect(partial.tone).toBe("success");
      expect(partial.skippedExtendedCount).toBe(3);
      expect(partial.message).toBe(
        "已提醒 2 位学生，同步通知 2 位家长，12 小时内已提醒跳过 1 人，有效延期跳过 3 人",
      );

      const allExtended = formatRemindMissingReceipt({
        assignmentId: "asg_1",
        remindedStudents: 0,
        remindedParents: 0,
        notifiedParents: 0,
        alreadyRemindedCount: 0,
        skippedWithoutParent: 0,
        skippedExtendedCount: 2,
      });
      expect(allExtended.tone).toBe("info");
      expect(allExtended.skippedExtendedCount).toBe(2);
      expect(allExtended.message).toContain("2 位学生处于有效延期窗口内");

      const mixedZero = formatRemindMissingReceipt({
        assignmentId: "asg_1",
        remindedStudents: 0,
        remindedParents: 0,
        notifiedParents: 0,
        alreadyRemindedCount: 1,
        skippedWithoutParent: 0,
        skippedExtendedCount: 2,
      });
      expect(mixedZero.tone).toBe("info");
      expect(mixedZero.message).toContain("12 小时内已提醒 1 人");
      expect(mixedZero.message).toContain("有效延期 2 人");
    });
  });

  describe("4. 宽居中确认弹窗规范与视图集成回归校验", () => {
    it("TeacherAssignmentsView 通过 guardWrite 后打开懒加载宽居中弹窗，不在主视图裸调 remindMissingSubmissions", () => {
      const viewSrc = readFileSync(
        resolve(ROOT, "src/client/features/teacher/TeacherAssignmentsView.tsx"),
        "utf8",
      );
      expect(viewSrc).toContain('import("./TeacherRemindMissingDialog")');
      expect(viewSrc).toContain('if (!guardWrite("一键催交未交作业")) return;');
      expect(viewSrc).toContain("setRemindTarget(asg);");
      expect(viewSrc).toContain("<LazyRemindMissingDialog");
      expect(viewSrc).not.toContain("remindMissingSubmissions(asg.id)");
    });

    it("TeacherRemindMissingDialog 严格遵循宽居中 Dialog、plain paper 与无微字号规范", () => {
      const dialogSrc = readFileSync(
        resolve(ROOT, "src/client/features/teacher/TeacherRemindMissingDialog.tsx"),
        "utf8",
      );
      expect(dialogSrc).toContain('data-layout-mode="workspace"');
      expect(dialogSrc).toContain('rules="none"');
      expect(dialogSrc).toContain('data-testid="teacher-remind-missing-dialog"');
      expect(dialogSrc).not.toContain("SheetContent");
      expect(dialogSrc).not.toMatch(/text-\[(10|11)px\]/);
      expect(dialogSrc).not.toContain("bg-white");
      expect(dialogSrc).toContain("fetchAssignmentExtensionsApi(assignment.id).catch(() => null)");
      expect(dialogSrc).toContain('data-testid="remind-missing-excluded-extended"');
      expect(dialogSrc).toContain("已自动排除");
    });
  });
});
