import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SchoolClassSummary } from "../src/shared/types";
import { buildNavItems } from "@/App";
import {
  canClassRolePerform,
  getTeacherTabAccessForClassRole,
  groupTeacherClassesByRole,
  isSubstituteClassRole,
  isTeacherCommandAllowedForClassRole,
  type ClassAction,
} from "@/lib/class-role-capabilities";
import { SubstituteAccessGuardPanel } from "@/features/teacher/SubstituteAccessGuardPanel";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

function makeClass(overrides: Partial<SchoolClassSummary> & { id: string; className: string }): SchoolClassSummary {
  return {
    stage: "high",
    gradeLevel: 10,
    classNameEn: overrides.className,
    subject: "数学",
    studentCount: 38,
    academicYear: "2026-2027",
    ...overrides,
  };
}

describe("班级角色能力矩阵与全站代课边界守卫", () => {
  describe("1. 前端 canClassRolePerform 与后端 CanClassRolePerform 能力矩阵对齐", () => {
    const allActions: ClassAction[] = [
      "read",
      "assignment_read",
      "attendance",
      "behavior",
      "communicate",
      "notify",
      "announcement_manage",
      "timetable_write",
      "lifecycle_manage",
    ];

    it("admin 与 homeroom 具备全部 9 项班级能力", () => {
      for (const role of ["admin", "homeroom"] as const) {
        for (const action of allActions) {
          expect(canClassRolePerform(role, action), `${role} -> ${action}`).toBe(true);
        }
      }
    });

    it("subject_teacher 放行除 lifecycle_manage 外的全部能力", () => {
      for (const action of allActions) {
        const expected = action !== "lifecycle_manage";
        expect(canClassRolePerform("subject_teacher", action), action).toBe(expected);
      }
    });

    it("assistant 放行只读、作业只读、考勤、行为、家校沟通与通知，禁止公告管理、排课写入与生命周期管理", () => {
      const allowed = new Set<ClassAction>([
        "read",
        "assignment_read",
        "attendance",
        "behavior",
        "communicate",
        "notify",
      ]);
      for (const action of allActions) {
        expect(canClassRolePerform("assistant", action), action).toBe(allowed.has(action));
      }
    });

    it("substitute 仅放行 read、assignment_read、attendance、behavior，其余一律 fail-closed", () => {
      const allowed = new Set<ClassAction>([
        "read",
        "assignment_read",
        "attendance",
        "behavior",
      ]);
      for (const action of allActions) {
        expect(canClassRolePerform("substitute", action), action).toBe(allowed.has(action));
      }
    });

    it("未知角色与空角色严格 fail-closed", () => {
      for (const role of ["", " ", null, undefined, "student", "parent", "guest"]) {
        for (const action of allActions) {
          expect(canClassRolePerform(role, action), `${String(role)} -> ${action}`).toBe(false);
        }
      }
    });
  });

  describe("2. 全局班级切换栏分组（我的任教班级 vs 今日代课）", () => {
    it("按 myRole === 'substitute' 拆分为两个独立分组并保持原有顺序", () => {
      const classes = [
        makeClass({ id: "c-1", className: "高一(1)班", myRole: "homeroom" }),
        makeClass({ id: "c-sub-1", className: "高二(3)班", myRole: "substitute", subject: "物理" }),
        makeClass({ id: "c-2", className: "高一(2)班", myRole: "subject_teacher" }),
        makeClass({ id: "c-sub-2", className: "高三(5)班", myRole: "substitute", subject: "数学" }),
        makeClass({ id: "c-3", className: "高一(4)班" }),
      ];

      const grouped = groupTeacherClassesByRole(classes);
      expect(grouped.teachingClasses.map((c) => c.id)).toEqual(["c-1", "c-2", "c-3"]);
      expect(grouped.substituteClasses.map((c) => c.id)).toEqual(["c-sub-1", "c-sub-2"]);
      expect(isSubstituteClassRole("substitute")).toBe(true);
      expect(isSubstituteClassRole("homeroom")).toBe(false);
    });

    it("ClassContextBar 使用 SelectGroup 展示「我的任教班级」与「今日代课」并在全局顶部渲染代课徽标", () => {
      const sharedSrc = readClient("features/teacher/shared.tsx");
      expect(sharedSrc).toContain("groupTeacherClassesByRole");
      expect(sharedSrc).toContain('data-testid="class-group-teaching"');
      expect(sharedSrc).toContain("我的任教班级");
      expect(sharedSrc).toContain('data-testid="class-group-substitute"');
      expect(sharedSrc).toContain("今日代课");
      expect(sharedSrc).toContain('data-testid="substitute-class-badge"');

      // 局部考勤课表页已移除重复的 substitute-class-badge
      const timetableSrc = readClient("features/teacher/TeacherAttendanceTimetableView.tsx");
      expect(timetableSrc).not.toContain('data-testid="substitute-class-badge"');
    });
  });

  describe("3. 侧栏导航状态标注与 ⌘K 写操作拦截", () => {
    it("选中代课班级时，侧栏清晰标注受限模块（备课/家校）与只读模块（花名册/作业）", () => {
      const subNav = buildNavItems("teacher", 2, "teacher", { activeClassRole: "substitute" });
      const byId = Object.fromEntries(subNav.map((item) => [item.id, item]));

      expect(byId["overview"].statusTag).toBeUndefined();
      expect(byId["timetable"].statusTag).toBeUndefined();
      expect(byId["classes"].statusTag).toBe("只读");
      expect(byId["classes"].statusTone).toBe("readonly");
      expect(byId["assignments"].statusTag).toBe("只读");
      expect(byId["assignments"].statusTone).toBe("readonly");
      expect(byId["lesson-prep"].statusTag).toBe("受限");
      expect(byId["lesson-prep"].statusTone).toBe("restricted");
      expect(byId["messages"].statusTag).toBe("受限");
      expect(byId["messages"].statusTone).toBe("restricted");
      // 保留未读角标不被覆盖
      expect(byId["messages"].badge).toBe(2);
    });

    it("常规任教班级（homeroom / subject_teacher）侧栏不附加受限或只读标签", () => {
      for (const role of ["homeroom", "subject_teacher", "admin", null] as const) {
        const nav = buildNavItems("teacher", 0, "teacher", { activeClassRole: role });
        expect(nav.every((item) => item.statusTag === undefined)).toBe(true);
      }
    });

    it("代课角色在 ⌘K 中隐藏写操作指令，保留课堂工具箱等安全能力", () => {
      const blockedIds = [
        "action-upload-textbook",
        "action-create-assignment",
        "action-create-announcement",
        "action-send-parent-message",
        "action-create-lesson-plan",
        "action-timetable-slot",
        "action-pending-leaves",
        "action-create-study-group",
        "action-agent-workflows",
      ];
      for (const id of blockedIds) {
        expect(isTeacherCommandAllowedForClassRole("substitute", id), id).toBe(false);
        expect(isTeacherCommandAllowedForClassRole("homeroom", id), id).toBe(true);
      }
      expect(isTeacherCommandAllowedForClassRole("substitute", "action-classroom-toolkit")).toBe(true);
    });
  });

  describe("4. 跨面板守卫、代课权限引导页与作业只读模式", () => {
    it("受限面板（gradebook / messages / lesson-prep）在代课身份下解析为 restricted", () => {
      expect(getTeacherTabAccessForClassRole("substitute", "gradebook").level).toBe("restricted");
      expect(getTeacherTabAccessForClassRole("substitute", "messages").level).toBe("restricted");
      expect(getTeacherTabAccessForClassRole("substitute", "lesson-prep").level).toBe("restricted");
      expect(getTeacherTabAccessForClassRole("substitute", "assignments").level).toBe("readonly");
      expect(getTeacherTabAccessForClassRole("substitute", "timetable").level).toBe("full");
      expect(getTeacherTabAccessForClassRole("homeroom", "gradebook").level).toBe("full");
    });

    it("SubstituteAccessGuardPanel 渲染代课班级名、授权清单与 3 个一键快捷按钮", () => {
      const subClass = makeClass({ id: "c-sub", className: "八年级(3)班", myRole: "substitute" });
      const teachingClass = makeClass({ id: "c-own", className: "八年级(1)班", myRole: "homeroom" });

      const html = renderToStaticMarkup(
        createElement(SubstituteAccessGuardPanel, {
          activeClass: subClass,
          blockedTab: "gradebook",
          firstTeachingClass: teachingClass,
          onOpenHandoverPack: vi.fn(),
          onOpenAttendance: vi.fn(),
          onSwitchToTeachingClass: vi.fn(),
        }),
      );

      expect(html).toContain('data-testid="substitute-access-guard-panel"');
      expect(html).toContain('data-blocked-tab="gradebook"');
      expect(html).toContain("教务成绩册");
      expect(html).toContain("八年级(3)班");
      expect(html).toContain("今日教学交接包");
      expect(html).toContain("课表与点名考勤");
      expect(html).toContain("已发布作业（只读）");
      expect(html).toContain('data-testid="substitute-guard-open-handover"');
      expect(html).toContain('data-testid="substitute-guard-open-attendance"');
      expect(html).toContain('data-testid="substitute-guard-switch-teaching-class"');
      expect(html).toContain("八年级(1)班");
    });

    it("TeacherWorkbench 在挂载受限子视图前拦截并渲染 SubstituteAccessGuardPanel，TeacherAssignmentsView 支持代课只读态", () => {
      const wbSrc = readClient("features/workspaces/TeacherWorkbench.tsx");
      const guardIdx = wbSrc.indexOf('activeTabAccess.level === "restricted"');
      const gradebookIdx = wbSrc.indexOf("<TeacherGradebookView");
      const messagesIdx = wbSrc.indexOf("<TeacherMessagesView");
      const lessonPrepIdx = wbSrc.indexOf("<TeacherLessonPrepView");
      expect(guardIdx).toBeGreaterThan(-1);
      expect(guardIdx).toBeLessThan(gradebookIdx);
      expect(guardIdx).toBeLessThan(messagesIdx);
      expect(guardIdx).toBeLessThan(lessonPrepIdx);

      const asgSrc = readClient("features/teacher/TeacherAssignmentsView.tsx");
      expect(asgSrc).toContain("isSubstituteReadOnly");
      expect(asgSrc).toContain('data-testid="assignments-substitute-readonly-banner"');
      expect(asgSrc).toContain('data-testid="assignment-substitute-readonly-dialog"');
    });
  });
});
