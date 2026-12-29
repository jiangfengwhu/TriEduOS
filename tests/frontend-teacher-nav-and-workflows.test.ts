import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildNavItems, resolveTeacherTabWithFallback } from "@/App";
import { isShellNavItemActive } from "@/features/shell/AppShell";
import { computeAssignmentProgress } from "@/features/teacher/TeacherOverviewView";
import { flattenTextbookChapters } from "@/features/teacher/TeacherLessonPrepView";
import type { AssignmentItem, TextbookChapterNode } from "../src/shared/types";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("教师端导航架构重构与核心教学流联动", () => {
  describe("1. 一级导航收口与角色隔离（App.tsx / AppShell.tsx）", () => {
    it("普通教师侧栏收口为 6 项核心教学入口，不含独立 toolkit 或 system 项", () => {
      const items = buildNavItems("teacher", 3, "teacher");
      expect(items.map((item) => item.id)).toEqual([
        "overview",
        "classes",
        "lesson-prep",
        "assignments",
        "timetable",
        "messages",
      ]);
      expect(items.every((item) => item.group !== "admin")).toBe(true);
      expect(items.find((item) => item.id === "messages")?.badge).toBe(3);

      const assignmentsItem = items.find((item) => item.id === "assignments");
      expect(assignmentsItem?.matchTabs).toEqual(["assignments", "gradebook"]);
      expect(isShellNavItemActive(assignmentsItem!, "assignments")).toBe(true);
      expect(isShellNavItemActive(assignmentsItem!, "gradebook")).toBe(true);
      expect(isShellNavItemActive(assignmentsItem!, "overview")).toBe(false);
    });

    it("管理员（admin）在独立管理员分组下保留 system 校级治理入口", () => {
      const items = buildNavItems("teacher", 0, "admin");
      expect(items).toHaveLength(7);
      const adminItems = items.filter((item) => item.group === "admin");
      expect(adminItems.map((item) => item.id)).toEqual(["system"]);
    });

    it("兼容旧书签与深链：toolkit 打开抽屉并回落，非管理员 system 回落 overview 并提示", () => {
      const toolkitRes = resolveTeacherTabWithFallback("toolkit", "teacher", "lesson-prep");
      expect(toolkitRes.tab).toBe("lesson-prep");
      expect(toolkitRes.openToolkitSheet).toBe(true);
      expect(toolkitRes.notice).toContain("课堂工具箱");

      const toolkitFallback = resolveTeacherTabWithFallback("toolkit", "teacher", "toolkit");
      expect(toolkitFallback.tab).toBe("overview");
      expect(toolkitFallback.openToolkitSheet).toBe(true);

      const teacherSystem = resolveTeacherTabWithFallback("system", "teacher", "classes");
      expect(teacherSystem.tab).toBe("overview");
      expect(teacherSystem.openToolkitSheet).toBeUndefined();
      expect(teacherSystem.notice).toContain("偏好设置 -> AI 配额");
      expect(teacherSystem.notice).not.toContain("顶栏「个人 AI」");

      const adminSystem = resolveTeacherTabWithFallback("system", "admin", "overview");
      expect(adminSystem).toEqual({ tab: "system" });

      const legacyGrading = resolveTeacherTabWithFallback("grading", "teacher", "overview");
      expect(legacyGrading).toEqual({ tab: "assignments" });
    });
  });

  describe("2. 教学书桌真实作业进度计算（TeacherOverviewView.tsx）", () => {
    function makeAssignment(
      overrides: Partial<
        Pick<
          AssignmentItem,
          "submittedCount" | "totalStudents" | "draftGradedCount" | "releasedGradedCount"
        >
      >,
    ) {
      return {
        submittedCount: 0,
        draftGradedCount: 0,
        releasedGradedCount: 0,
        totalStudents: 40,
        ...overrides,
      };
    }

    it("0 提交时恒返回 0%，绝不出现虚假 72% / 100%", () => {
      const emptyWithRoster = computeAssignmentProgress(
        makeAssignment({ submittedCount: 0, totalStudents: 40 }),
      );
      expect(emptyWithRoster.percent).toBe(0);
      expect(emptyWithRoster.submittedCount).toBe(0);
      expect(emptyWithRoster.gradedCount).toBe(0);
      expect(emptyWithRoster.totalStudents).toBe(40);
      expect(emptyWithRoster.detailText).toContain("0/40");

      const emptyNoRoster = computeAssignmentProgress(
        makeAssignment({ submittedCount: 0, totalStudents: 0 }),
      );
      expect(emptyNoRoster.percent).toBe(0);
      expect(emptyNoRoster.detailText).toBe("暂无提交");
    });

    it("按真实提交数与批改数（draft + released）计算百分比并支持班级人数兜底", () => {
      const partial = computeAssignmentProgress(
        makeAssignment({
          submittedCount: 30,
          draftGradedCount: 6,
          releasedGradedCount: 9,
          totalStudents: 40,
        }),
      );
      expect(partial.percent).toBe(75);
      expect(partial.gradedCount).toBe(15);
      expect(partial.detailText).toContain("已交 30/40");
      expect(partial.detailText).toContain("已批 15/30");

      const fallbackTotal = computeAssignmentProgress(
        makeAssignment({
          submittedCount: 10,
          draftGradedCount: 0,
          releasedGradedCount: 10,
          totalStudents: 0,
        }),
        20,
      );
      expect(fallbackTotal.totalStudents).toBe(20);
      expect(fallbackTotal.percent).toBe(50);
      expect(fallbackTotal.gradedCount).toBe(10);
    });
  });

  describe("3. 备课台教材章节树扁平化（TeacherLessonPrepView.tsx）", () => {
    it("按层级顺序展开单元与小节目录树，保留章节 ID、类型与页码范围", () => {
      const tree: TextbookChapterNode[] = [
        {
          id: "ch-1",
          textbookId: "tb-1",
          parentId: null,
          sortOrder: 1,
          nodeType: "unit",
          code: "U1",
          titleZh: "第一章 集合与常用逻辑用语",
          titleEn: "Chapter 1 Sets",
          learningObjectives: "",
          keyPoints: [],
          curriculumStandard: "",
          startPage: 1,
          endPage: 35,
          children: [
            {
              id: "ch-1-1",
              textbookId: "tb-1",
              parentId: "ch-1",
              sortOrder: 1,
              nodeType: "section",
              code: "1.1",
              titleZh: "1.1 集合的概念",
              titleEn: "1.1 Concept of Sets",
              learningObjectives: "",
              keyPoints: [],
              curriculumStandard: "",
              startPage: 2,
              endPage: 6,
              children: [],
            },
            {
              id: "ch-1-2",
              textbookId: "tb-1",
              parentId: "ch-1",
              sortOrder: 2,
              nodeType: "section",
              code: "1.2",
              titleZh: "1.2 集合间的基本关系",
              titleEn: "1.2 Relations",
              learningObjectives: "",
              keyPoints: [],
              curriculumStandard: "",
              startPage: 7,
              endPage: 12,
              children: [],
            },
          ],
        },
        {
          id: "ch-2",
          textbookId: "tb-1",
          parentId: null,
          sortOrder: 2,
          nodeType: "unit",
          code: "U2",
          titleZh: "第二章 一元二次函数、方程和不等式",
          titleEn: "Chapter 2 Quadratics",
          learningObjectives: "",
          keyPoints: [],
          curriculumStandard: "",
          startPage: 36,
          endPage: 60,
          children: [],
        },
      ];

      const flat = flattenTextbookChapters(tree);
      expect(
        flat.map((item) => ({ id: item.id, nodeType: item.nodeType, startPage: item.startPage })),
      ).toEqual([
        { id: "ch-1", nodeType: "unit", startPage: 1 },
        { id: "ch-1-1", nodeType: "section", startPage: 2 },
        { id: "ch-1-2", nodeType: "section", startPage: 7 },
        { id: "ch-2", nodeType: "unit", startPage: 36 },
      ]);
    });
  });

  describe("4. 全局班级上下文、模块级回收站、成绩册联动与 Looseleaf 视觉守卫", () => {
    it("ClassContextBar 已提升至 TeacherWorkbench 顶栏，6 个子视图均不再重复渲染本地班级切换条", () => {
      const wbSrc = readClient("features/workspaces/TeacherWorkbench.tsx");
      expect(wbSrc).toContain('data-testid="teacher-global-class-bar"');
      expect(wbSrc).toContain('data-testid="teacher-toolkit-trigger"');
      expect(wbSrc).toContain('data-testid="teacher-assignments-gradebook-switcher"');
      expect(wbSrc).toContain("handleOpenGradingCellFromGradebook");

      const subViews = [
        "features/teacher/TeacherLessonPrepView.tsx",
        "features/teacher/TeacherAssignmentsView.tsx",
        "features/teacher/TeacherGradebookView.tsx",
        "features/teacher/TeacherAttendanceTimetableView.tsx",
        "features/teacher/TeacherClassroomToolkit.tsx",
        "features/teacher/TeacherMessagesView.tsx",
      ];
      for (const file of subViews) {
        const src = readClient(file);
        expect(src, `${file} 不应再重复渲染局部 ClassContextBar`).not.toContain("<ClassContextBar");
      }
    });

    it("课堂工具箱不再硬截断 8 名学生，提供全班搜索与滚动容器", () => {
      const toolkitSrc = readClient("features/teacher/TeacherClassroomToolkit.tsx");
      expect(toolkitSrc).not.toContain("rosterPool.slice(0, 8)");
      expect(toolkitSrc).toContain('data-testid="toolkit-praise-search"');
      expect(toolkitSrc).toContain('data-testid="toolkit-praise-roster"');
    });

    it("教学书桌已移除重复公告 Tab，改为家校书信快捷入口", () => {
      const overviewSrc = readClient("features/teacher/TeacherOverviewView.tsx");
      expect(overviewSrc).not.toContain('value="announcements"');
      expect(overviewSrc).toContain('data-testid="overview-messages-shortcut"');
    });

    it("备课台、作业台、家校书信均接入模块级回收站抽屉，成绩册与批改台实现双向联动", () => {
      expect(readClient("features/teacher/TeacherLessonPrepView.tsx")).toContain(
        'data-testid="lesson-prep-recycle-bin-btn"',
      );
      expect(readClient("features/teacher/TeacherAssignmentsView.tsx")).toContain(
        'data-testid="assignments-recycle-bin-btn"',
      );
      expect(readClient("features/teacher/TeacherMessagesView.tsx")).toContain(
        'data-testid="messages-recycle-bin-btn"',
      );

      expect(readClient("features/teacher/TeacherGradebookView.tsx")).toContain("onOpenGradingCell");
      expect(readClient("features/teacher/TeacherAssignmentsView.tsx")).toContain(
        'data-testid="grading-return-gradebook-btn"',
      );

      const lessonPrepSrc = readClient("features/teacher/TeacherLessonPrepView.tsx");
      expect(lessonPrepSrc).not.toContain("textbooks.slice(0, 3)");
      expect(lessonPrepSrc).toContain('data-testid="lesson-reference-drawer"');
      expect(lessonPrepSrc).toContain('data-testid="lesson-excerpt-chapter-btn"');
    });

    it("管理员视图严格隔离校级 AI 设置与校级 KPI 卡片，仅 isAdmin 可见", () => {
      const sysSrc = readClient("features/teacher/TeacherSystemSettingsView.tsx");
      expect(sysSrc).toContain('data-testid="admin-school-ai-card"');
      expect(sysSrc).toContain("{isAdmin ? (");
    });

    it("所有新增与修改的教师端视图均严格遵守 Looseleaf 视觉守卫规则", () => {
      const touchedFiles = [
        "App.tsx",
        "features/shell/AppShell.tsx",
        "features/workspaces/TeacherWorkbench.tsx",
        "features/teacher/TeacherRecycleBinSheet.tsx",
        "features/teacher/TeacherSystemSettingsView.tsx",
        "features/teacher/TeacherClassroomToolkit.tsx",
        "features/teacher/TeacherOverviewView.tsx",
        "features/teacher/TeacherGradebookView.tsx",
        "features/teacher/TeacherAssignmentsView.tsx",
        "features/teacher/TeacherAttendanceTimetableView.tsx",
        "features/teacher/TeacherMessagesView.tsx",
        "features/teacher/TeacherLessonPrepView.tsx",
      ];

      for (const file of touchedFiles) {
        const src = readClient(file);
        expect(src, `${file} 不得使用 fixed inset-0`).not.toContain("fixed inset-0");
        expect(src, `${file} 不得使用 slate-*`).not.toMatch(/\bslate-\d+/);
        expect(src, `${file} 不得使用 transition-all`).not.toContain("transition-all");
        expect(src, `${file} 不得使用 backdrop-blur`).not.toContain("backdrop-blur");
        expect(src, `${file} 不得使用 InlineContextualAgentBar`).not.toContain(
          "InlineContextualAgentBar",
        );
      }
    });
  });
});
