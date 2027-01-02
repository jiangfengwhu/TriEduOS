import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeOffsetDueDateLocal,
  resolveDisplayDueDate,
  toDatetimeLocalValue,
  validateExtensionFormInput,
} from "../src/client/features/teacher/AssignmentExtensionsDialog";

const ROOT = resolve(__dirname, "..");

describe("作业个性化延期（Differentiated Assignment Due Overrides）前端工具与契约", () => {
  it("validateExtensionFormInput 严格校验学生选择、发布时间下界与默认全局截止时间下界", () => {
    const publishAt = "2027-03-01T08:00:00Z";
    const globalDueAt = "2027-03-10T14:00:00Z";

    expect(
      validateExtensionFormInput({
        studentIds: [],
        extendedDueAtLocal: "2027-03-12T14:00",
        globalDueAt,
        publishAt,
      }),
    ).toContain("至少选择一位");

    expect(
      validateExtensionFormInput({
        studentIds: ["stu_1"],
        extendedDueAtLocal: "2027-02-28T08:00",
        globalDueAt,
        publishAt,
      }),
    ).toContain("发布时间");

    expect(
      validateExtensionFormInput({
        studentIds: ["stu_1"],
        extendedDueAtLocal: toDatetimeLocalValue("2027-03-09T14:00:00Z"),
        globalDueAt,
        publishAt,
      }),
    ).toContain("全局截止时间");

    // 显式允许修正时仍须晚于发布时间
    expect(
      validateExtensionFormInput({
        studentIds: ["stu_1"],
        extendedDueAtLocal: toDatetimeLocalValue("2027-03-09T14:00:00Z"),
        globalDueAt,
        publishAt,
        allowEarlierThanDueAt: true,
      }),
    ).toBeNull();

    // 合法延期（晚于全局截止时间）
    expect(
      validateExtensionFormInput({
        studentIds: ["stu_1", "stu_2"],
        extendedDueAtLocal: toDatetimeLocalValue("2027-03-12T14:00:00Z"),
        globalDueAt,
        publishAt,
      }),
    ).toBeNull();
  });

  it("computeOffsetDueDateLocal 与 resolveDisplayDueDate 正确计算偏移与个人有效截止时间", () => {
    const base = "2027-03-10T14:00:00.000Z";
    const plus48 = computeOffsetDueDateLocal(base, 48);
    expect(plus48).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);

    const extended = resolveDisplayDueDate({
      dueAt: "2027-03-12T14:00:00Z",
      effectiveDueAt: "2027-03-12T14:00:00Z",
      originalDueAt: "2027-03-10T14:00:00Z",
      isExtended: true,
    });
    expect(extended.isExtended).toBe(true);
    expect(extended.effectiveDueAt).toBe("2027-03-12T14:00:00Z");
    expect(extended.originalDueAt).toBe("2027-03-10T14:00:00Z");

    const normal = resolveDisplayDueDate({
      dueAt: "2027-03-10T14:00:00Z",
      isExtended: false,
    });
    expect(normal.isExtended).toBe(false);
    expect(normal.effectiveDueAt).toBe("2027-03-10T14:00:00Z");
    expect(normal.originalDueAt).toBeNull();
  });

  it("源码守卫：延期管理采用主工作区与宽幅居中弹窗（无侧边栏表单/方格纸），三端均接入延期徽标", () => {
    const dialogSrc = readFileSync(
      resolve(ROOT, "src/client/features/teacher/AssignmentExtensionsDialog.tsx"),
      "utf8",
    );
    const teacherAsgSrc = readFileSync(
      resolve(ROOT, "src/client/features/teacher/TeacherAssignmentsView.tsx"),
      "utf8",
    );
    const gradebookSrc = readFileSync(
      resolve(ROOT, "src/client/features/teacher/TeacherGradebookView.tsx"),
      "utf8",
    );
    const studentAsgSrc = readFileSync(
      resolve(ROOT, "src/client/features/student/StudentAssignmentsView.tsx"),
      "utf8",
    );
    const parentOverviewSrc = readFileSync(
      resolve(ROOT, "src/client/features/parent/ParentOverviewView.tsx"),
      "utf8",
    );

    // 宽幅居中弹窗与素纸规范
    expect(dialogSrc).toContain('data-layout-mode="workspace"');
    expect(dialogSrc).toContain('rules="none"');
    expect(dialogSrc).toContain("recalculateSubmitted");
    expect(dialogSrc).toContain("默认保留原评分");
    expect(dialogSrc).not.toContain("SheetContent");
    expect(dialogSrc).not.toContain("window.open");

    // 教师作业详情主工作区入口
    expect(teacherAsgSrc).toContain("assignment-extensions-tab-btn");
    expect(teacherAsgSrc).toContain("LazyAssignmentExtensionsPanel");

    // 教师成绩册单列单元格已延期徽标与宽幅弹窗入口
    expect(gradebookSrc).toContain("gradebook-extended-badge-");
    expect(gradebookSrc).toContain("gradebook-open-extension-");
    expect(gradebookSrc).toContain("LazyAssignmentExtensionsDialog");

    // 学生端与家长端有效截止时间与已延期标识
    expect(studentAsgSrc).toContain("student-assignment-extended-badge-");
    expect(studentAsgSrc).toContain("student-assignment-list-extended-badge-");
    expect(parentOverviewSrc).toContain("parent-assignment-extended-badge-");
  });
});
