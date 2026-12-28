import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { TimetableSlot } from "@shared/types";
import { resolveOverrideTargetSlot } from "../src/client/features/teacher/TeacherAttendanceTimetableView";
import { buildDefaultAssignmentDueAt } from "../src/client/features/teacher/TeacherAssignmentsView";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("Wave 54B: 教师高频教务原位直编与动作型 ⌘K 命令中心", () => {
  describe("1. 动作型 ⌘K 命令中心（AppShell + TeacherWorkbench + App）", () => {
    it("AppShell 扩展可选 commandGroups 属性并向后兼容学生端/家长端", () => {
      const shellSrc = readClient("features/shell/AppShell.tsx");
      const typesSrc = readClient("features/shell/types.ts");
      const paletteSrc = readClient("features/shell/ShellCommandPalette.tsx");
      const appSrc = readClient("App.tsx");

      expect(typesSrc).toContain("export interface ShellCommandItem");
      expect(typesSrc).toContain("export interface ShellCommandGroup");
      expect(shellSrc).toContain("export type { ShellCommandGroup, ShellCommandItem, ShellNavItem }");
      expect(shellSrc).toContain("commandGroups?: ShellCommandGroup[]");
      expect(paletteSrc).toContain("data-testid={`command-group-${group.id}`}");
      expect(paletteSrc).toContain("data-testid={`command-item-${item.id}`}");

      // 仅教师端注入动态命令，学生端与家长端保持 undefined
      expect(appSrc).toContain('commandGroups={role === "teacher" ? teacherCommandGroups : undefined}');
      expect(appSrc).toContain("onCommandGroupsChange={setTeacherCommandGroups}");
    });

    it("TeacherWorkbench 注入高频教务动作、切班列表、本班学生与作业检索分组", () => {
      const wbSrc = readClient("features/workspaces/TeacherWorkbench.tsx");

      expect(wbSrc).toContain('id: "teacher-actions"');
      expect(wbSrc).toContain('id: "teacher-classes"');
      expect(wbSrc).toContain('id: "teacher-students"');
      expect(wbSrc).toContain('id: "teacher-assignments"');

      // 四项高频快捷动作
      expect(wbSrc).toContain("新建作业 / 发布作业");
      expect(wbSrc).toContain("新增排课 / 登记调代课");
      expect(wbSrc).toContain("查看待审请假");
      expect(wbSrc).toContain("新建分层小组");

      // 使用按班级缓存的轻量学生索引，避免按键高并发请求
      expect(wbSrc).toContain("studentCacheRef");
      expect(wbSrc).toContain("listClassStudents");
    });
  });

  describe("2. 课表定向调代课修复、原位快排与请假单点撤销（TeacherAttendanceTimetableView）", () => {
    const sampleSlots: TimetableSlot[] = [
      {
        id: "slot-mon-1",
        classId: "cls-1",
        teacherUserId: "t-1",
        dayOfWeek: "Mon",
        periodLabel: "第1节",
        startTime: "08:00",
        endTime: "08:45",
        subject: "数学",
        room: "301",
        note: "",
        createdAt: "2026-09-01T00:00:00Z",
        updatedAt: "2026-09-01T00:00:00Z",
      },
      {
        id: "slot-wed-3",
        classId: "cls-1",
        teacherUserId: "t-1",
        dayOfWeek: "Wed",
        periodLabel: "第3节",
        startTime: "10:00",
        endTime: "10:45",
        subject: "物理",
        room: "实验室 202",
        note: "",
        createdAt: "2026-09-01T00:00:00Z",
        updatedAt: "2026-09-01T00:00:00Z",
      },
    ];

    it("resolveOverrideTargetSlot 严格按显式 targetSlotId 绑定，绝不回退到 slots[0]", () => {
      expect(resolveOverrideTargetSlot(sampleSlots, "")).toBeNull();
      expect(resolveOverrideTargetSlot(sampleSlots, null)).toBeNull();
      expect(resolveOverrideTargetSlot(sampleSlots, undefined)).toBeNull();
      expect(resolveOverrideTargetSlot(sampleSlots, "non-existent")).toBeNull();

      const matched = resolveOverrideTargetSlot(sampleSlots, "slot-wed-3");
      expect(matched?.id).toBe("slot-wed-3");
      expect(matched?.subject).toBe("物理");
      expect(matched?.room).toBe("实验室 202");
    });

    it("移除 slots[0] 硬编码与请假 AlertDialog，支持原位 Popover、撤销 Toast 与批量审批", () => {
      const src = readClient("features/teacher/TeacherAttendanceTimetableView.tsx");

      // 彻底移除 slots[0] 硬编码与冗余 slotSheetOpen 抽屉
      expect(src).not.toContain("slots[0]");
      expect(src).not.toContain("slotSheetOpen");
      expect(src).toContain("resolveOverrideTargetSlot");
      expect(src).toContain("updateTimetableSlot");

      // 原位快排与已有节次 Popover
      expect(src).toContain("data-testid={`timetable-empty-${d.key}-${p.label}`}");
      expect(src).toContain("data-testid={`timetable-slot-${slot.id}`}");
      expect(src).toContain("data-testid={`confirm-targeted-override-${slot.id}`}");

      // 移除请假审批 AlertDialog，改为单点撤销 Toast + 批量审批 + 离页刷盘保护
      expect(src).not.toContain("AlertDialog");
      expect(src).toContain('label: "撤销"');
      expect(src).toContain("visibilitychange");
      expect(src).toContain("flushAllPendingLeaveBatches");
      expect(src).toContain('data-testid="leave-batch-toolbar"');
      expect(src).toContain('data-testid="leave-batch-approve-btn"');
      expect(src).toContain('data-testid="leave-batch-reject-btn"');
      expect(src).toContain("guardWrite");
    });
  });

  describe("3. 花名册多选批量编组与减少模态堆叠（TeacherClassesView）", () => {
    it("彻底移除 students.slice(0, 3) 硬编码，提供行勾选、浮动操作条与显式成员多选器", () => {
      const src = readClient("features/teacher/TeacherClassesView.tsx");

      expect(src).not.toContain("students.slice(0, 3)");
      expect(src).toContain("studentIds: groupMemberIds");
      expect(src).toContain("请至少选择 1 名学生加入分层小组");

      // 行多选与底部浮动批量条
      expect(src).toContain('data-testid="roster-select-all-checkbox"');
      expect(src).toContain("data-testid={`roster-select-${stu.studentId}`}");
      expect(src).toContain('data-testid="roster-batch-action-bar"');
      expect(src).toContain('data-testid="roster-batch-create-group-btn"');

      // 原位展开面板与显式成员多选器（统一凭证中心替代分散面板）
      expect(src).toContain('data-testid="study-group-inline-panel"');
      expect(src).toContain('data-testid="study-group-member-search"');
      expect(src).toContain('data-testid="study-group-member-picker"');
      expect(src).toContain('data-testid="class-credentials-center-panel"');
      expect(src).toContain('data-testid="credentials-invite-panel"');

      // 收拢低频/只读弹窗后，<Dialog 挂载数量应显著减少（从 6 个减至 3 个）
      const dialogMatches = src.match(/<Dialog\b/g) ?? [];
      expect(dialogMatches.length).toBeLessThanOrEqual(3);
    });
  });

  describe("4. 单一同屏作业发布抽屉（TeacherAssignmentsView）", () => {
    it("buildDefaultAssignmentDueAt 预填 3 天后 21:00 的本地时间格式", () => {
      const fixedNow = new Date(2026, 8, 10, 14, 30, 0); // 2026-09-10
      expect(buildDefaultAssignmentDueAt(fixedNow)).toBe("2026-09-13T21:00");
    });

    it("将作业表单、校本题库与 AI 试卷解析整合为单一 Sheet 抽屉并折叠高级量规", () => {
      const src = readClient("features/teacher/TeacherAssignmentsView.tsx");

      expect(src).toContain('data-testid="teacher-assignment-unified-drawer"');
      expect(src).toContain('data-testid="assignment-slot-tab-bank"');
      expect(src).toContain('data-testid="assignment-slot-tab-exam"');
      expect(src).toContain('data-testid="assignment-slot-bank-panel"');
      expect(src).toContain('data-testid="assignment-slot-exam-panel"');
      expect(src).toContain('data-testid="assignment-rubric-toggle"');

      // 不再存在跨弹窗接力状态
      expect(src).not.toContain("setBankOpen(");
      expect(src).not.toContain("setExamParseOpen(");
    });
  });
});
