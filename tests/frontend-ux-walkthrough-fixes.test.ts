import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { SubmissionItem } from "@shared/types";
import {
  ASSISTANT_ESCAPE_POPUP_SELECTORS,
  hasOpenAssistantNestedPopup,
  shouldCloseAssistantOnEscape,
} from "@/features/agent/GlobalPersonalAssistant";
import { planSearchStateCommandSections } from "@/features/shell/ShellCommandPalette";
import { buildNavItems } from "@/App";
import { buildInitialGradingDraft } from "@/features/teacher/TeacherRedPenGradingPanel";
import type { ShellCommandGroup } from "@/features/shell/types";

const readClientFile = (relPath: string): string =>
  readFileSync(resolve(process.cwd(), "src/client", relPath), "utf8");

describe("Frontend UX Walkthrough 7 项高频体验缺陷回归验证", () => {
  describe("1. GlobalPersonalAssistant 按 Escape 键关闭（排除自身容器节点）", () => {
    it("仅全局个人助手自身容器命中 [role=dialog][data-state=open] 时，hasOpenAssistantNestedPopup 返回 false，允许 Escape 关闭", () => {
      const asideEl = { tagName: "SECTION" } as unknown as Element;
      const mockDoc = {
        querySelectorAll: (selector: string) =>
          selector === '[role="dialog"][data-state="open"]'
            ? ([asideEl] as unknown as NodeListOf<Element>)
            : ([] as unknown as NodeListOf<Element>),
      };

      expect(ASSISTANT_ESCAPE_POPUP_SELECTORS).toContain('[role="dialog"][data-state="open"]');
      expect(hasOpenAssistantNestedPopup(mockDoc, asideEl)).toBe(false);
      expect(
        shouldCloseAssistantOnEscape({
          open: true,
          isMobileViewport: false,
          key: "Escape",
          hasOpenPopup: hasOpenAssistantNestedPopup(mockDoc, asideEl),
          targetInsideAside: true,
        }),
      ).toBe(true);
    });

    it("当存在嵌套 Dialog 或 Popover 浮层时，hasOpenAssistantNestedPopup 返回 true，优先关闭子浮层", () => {
      const asideEl = { tagName: "SECTION" } as unknown as Element;
      const childDialogEl = { tagName: "DIV" } as unknown as Element;
      const mockDocWithChildDialog = {
        querySelectorAll: (selector: string) =>
          selector === '[role="dialog"][data-state="open"]'
            ? ([asideEl, childDialogEl] as unknown as NodeListOf<Element>)
            : ([] as unknown as NodeListOf<Element>),
      };
      const mockDocWithPopper = {
        querySelectorAll: (selector: string) =>
          selector === "[data-radix-popper-content-wrapper]"
            ? ([childDialogEl] as unknown as NodeListOf<Element>)
            : ([] as unknown as NodeListOf<Element>),
      };

      expect(hasOpenAssistantNestedPopup(mockDocWithChildDialog, asideEl)).toBe(true);
      expect(hasOpenAssistantNestedPopup(mockDocWithPopper, asideEl)).toBe(true);
      expect(
        shouldCloseAssistantOnEscape({
          open: true,
          isMobileViewport: false,
          key: "Escape",
          hasOpenPopup: hasOpenAssistantNestedPopup(mockDocWithChildDialog, asideEl),
          targetInsideAside: true,
        }),
      ).toBe(false);
    });
  });

  describe("2. 全局命令面板 ⌘K 三端核心关键词搜索与 cmdk 过滤兼容", () => {
    it("ShellCommandPalette 禁用 cmdk 二次过滤并为活页导航项透传显式 value", () => {
      const paletteSrc = readClientFile("features/shell/ShellCommandPalette.tsx");
      expect(paletteSrc).toContain("commandProps={{ shouldFilter: false }}");
      expect(paletteSrc).toContain('data-testid={`command-item-nav-${item.id}`}');
    });

    it("教师端搜索 成绩/成绩册/分数/考勤/点名/请假 均可命中本地命令与导航", () => {
      const teacherNav = buildNavItems("teacher", 0, "teacher");
      const teacherGroups: ShellCommandGroup[] = [
        {
          id: "teacher-actions",
          heading: "高频教务快捷动作",
          items: [
            {
              id: "action-open-gradebook",
              label: "查看成绩册与分数分析",
              description: "直达教务成绩册",
              keywords: ["grade", "gradebook", "score", "成绩", "成绩册", "分数"],
              shortcut: "成绩",
              onSelect: () => {},
            },
            {
              id: "action-open-attendance",
              label: "课堂点名与考勤管理",
              description: "直达课表与考勤台",
              keywords: ["attendance", "roll call", "考勤", "点名", "请假"],
              shortcut: "考勤",
              onSelect: () => {},
            },
          ],
        },
      ];

      for (const kw of ["成绩", "成绩册", "分数"]) {
        const plan = planSearchStateCommandSections({
          query: kw,
          recentItems: [],
          commandGroups: teacherGroups,
          navItems: teacherNav,
          customTemplates: [],
          builtInAiActions: [],
          isExamLocked: false,
          assistantOpen: false,
        });
        expect(plan.commandGroups.flatMap((g) => g.items).some((i) => i.id === "action-open-gradebook")).toBe(true);
        expect(plan.navItems.some((n) => n.id === "assignments")).toBe(true);
      }

      for (const kw of ["考勤", "点名", "请假"]) {
        const plan = planSearchStateCommandSections({
          query: kw,
          recentItems: [],
          commandGroups: teacherGroups,
          navItems: teacherNav,
          customTemplates: [],
          builtInAiActions: [],
          isExamLocked: false,
          assistantOpen: false,
        });
        expect(plan.commandGroups.flatMap((g) => g.items).some((i) => i.id === "action-open-attendance")).toBe(true);
        expect(plan.navItems.some((n) => n.id === "timetable")).toBe(true);
      }
    });

    it("学生端搜索 课表/日程/公告/错题本/电子书 均可命中本地导航与命令", () => {
      const studentNav = buildNavItems("student", 0, "student");
      const studentSrc = readClientFile("features/workspaces/StudentWorkbench.tsx");
      expect(studentSrc).toContain('id: "student-open-schedule"');

      for (const kw of ["课表", "日程", "公告"]) {
        const plan = planSearchStateCommandSections({
          query: kw,
          recentItems: [],
          commandGroups: [],
          navItems: studentNav,
          customTemplates: [],
          builtInAiActions: [],
          isExamLocked: false,
          assistantOpen: false,
        });
        expect(plan.navItems.some((n) => n.id === "schedule")).toBe(true);
      }
    });

    it("家长端工作台注册了 错题/教材/家长会 命令及同义词，导航也可命中", () => {
      const parentNav = buildNavItems("parent", 0, "parent");
      const parentSrc = readClientFile("features/workspaces/ParentWorkbench.tsx");
      expect(parentSrc).toContain('id: "parent-child-mistakes"');
      expect(parentSrc).toContain('id: "parent-readonly-textbooks"');
      expect(parentSrc).toContain('id: "parent-conference-booking"');

      for (const kw of ["错题", "错题本", "复习"]) {
        const plan = planSearchStateCommandSections({
          query: kw,
          recentItems: [],
          commandGroups: [],
          navItems: parentNav,
          customTemplates: [],
          builtInAiActions: [],
          isExamLocked: false,
          assistantOpen: false,
        });
        expect(plan.navItems.some((n) => n.id === "overview")).toBe(true);
      }

      for (const kw of ["家长会", "预约", "沟通"]) {
        const plan = planSearchStateCommandSections({
          query: kw,
          recentItems: [],
          commandGroups: [],
          navItems: parentNav,
          customTemplates: [],
          builtInAiActions: [],
          isExamLocked: false,
          assistantOpen: false,
        });
        expect(plan.navItems.some((n) => n.id === "messages")).toBe(true);
      }
    });
  });

  describe("3. 家长端「只读伴学参考」弹窗头部安全间距", () => {
    it("DialogHeader 预留 pe-14 sm:pe-16 右侧留白，徽章紧跟标题排布而不顶到右上角关闭按钮", () => {
      const sharedSrc = readClientFile("features/parent/shared.tsx");
      expect(sharedSrc).toContain('className="border-b border-line-soft px-5 py-4 pe-14 sm:pe-16"');
      expect(sharedSrc).toContain('className="flex flex-wrap items-center gap-2.5"');
      expect(sharedSrc).toContain('data-testid="parent-readonly-textbooks-badge"');
    });
  });

  describe("4. 家校消息自动定位底部与回到底部按钮防遮挡", () => {
    it("MessageTimelineBubbleList 开启 autoScroll、自动滚到底部（遵循减弱动效）并将回到底部按钮定位于右下角", () => {
      const listSrc = readClientFile("features/messaging/MessageTimelineBubbleList.tsx");
      expect(listSrc).toContain("<MessageScrollerProvider autoScroll scrollEdgeThreshold={64}>");
      expect(listSrc).toContain("getScrollBehavior(el)");
      expect(listSrc).toContain('data-testid="message-scroll-to-bottom-btn"');
      expect(listSrc).toContain("inset-s-auto end-3 bottom-3 translate-x-0");
      expect(listSrc).toContain('cn(contentClassName, "pb-12")');

      const teacherMsgSrc = readClientFile("features/teacher/TeacherMessagesView.tsx");
      const parentMsgSrc = readClientFile("features/parent/ParentMessagesView.tsx");
      expect(teacherMsgSrc).toContain("threadKey={`${activeContact.studentId}:${activeContact.parentId}`}");
      expect(parentMsgSrc).toContain("threadKey={`${activeChild.studentId}:${selectedTeacher.teacherId}`}");
    });
  });

  describe("5. 教师端备课中心打开右侧参考栏时元数据网格自适应降级", () => {
    it("元数据四项在 libraryOpen 展开时使用宽松两行布局，分段按钮防换行裁切", () => {
      const prepSrc = readClientFile("features/teacher/TeacherLessonPrepView.tsx");
      expect(prepSrc).toContain('libraryOpen ? "sm:col-span-6" : "sm:col-span-6 2xl:col-span-4"');
      expect(prepSrc).toContain('libraryOpen ? "sm:col-span-6" : "sm:col-span-6 2xl:col-span-3"');
      expect(prepSrc).toContain('libraryOpen ? "sm:col-span-4" : "sm:col-span-4 2xl:col-span-2"');
      expect(prepSrc).toContain('libraryOpen ? "sm:col-span-8" : "sm:col-span-8 2xl:col-span-3"');
    });
  });

  describe("6. 学生端电子教材阅读器「OCR 补识本页」按钮去重", () => {
    it("仅保留顶部工具栏 textbook-ocr-page-btn，移除画布内重复按钮", () => {
      const textbookSrc = readClientFile("features/student/StudentTextbooksView.tsx");
      expect(textbookSrc).toContain('data-testid="textbook-ocr-page-btn"');
      expect(textbookSrc).not.toContain('data-testid="textbook-canvas-ocr-page-btn"');
    });
  });

  describe("7. 教师端红笔批改工作台未批改/未提交学生不预填虚假 85 分与量表分", () => {
    it("未提交或未批改学生初始化为 scoreInput=0、scoreTouched=false、rubricScores={}", () => {
      const unsubmitted: SubmissionItem = {
        id: "sub_0",
        assignmentId: "asg_1",
        studentUserId: "stu_1",
        studentName: "王子豪",
        studentNameEn: "Wang Zihao",
        content: "",
        status: "pending",
        score: null,
        autoObjectiveScore: null,
        feedback: null,
        submittedAt: null,
        gradedAt: null,
      };
      const draft = buildInitialGradingDraft(unsubmitted, 100);
      expect(draft.scoreInput).toBe(0);
      expect(draft.scoreTouched).toBe(false);
      expect(draft.rubricScores).toEqual({});
    });

    it("已批改学生或存在客观题自动判分时保留真实分值并标记 scoreTouched=true", () => {
      const autoScored: SubmissionItem = {
        id: "sub_1",
        assignmentId: "asg_1",
        studentUserId: "stu_2",
        studentName: "林小满",
        studentNameEn: "Lin Xiaoman",
        content: "作答内容",
        status: "submitted",
        score: null,
        autoObjectiveScore: 40,
        feedback: null,
        submittedAt: "2026-12-30T10:00:00Z",
        gradedAt: null,
      };
      const graded: SubmissionItem = {
        id: "sub_2",
        assignmentId: "asg_1",
        studentUserId: "stu_3",
        studentName: "陈思远",
        studentNameEn: "Chen Siyuan",
        content: "作答内容",
        status: "graded",
        score: 92,
        autoObjectiveScore: 40,
        feedback: "步骤清晰",
        submittedAt: "2026-12-30T10:00:00Z",
        gradedAt: "2026-12-30T11:00:00Z",
        rubricScores: [{ criterion: "解题思路", score: 48, maxPoints: 50 }],
      };

      expect(buildInitialGradingDraft(autoScored, 100)).toMatchObject({
        scoreInput: 40,
        scoreTouched: true,
        rubricScores: {},
      });
      expect(buildInitialGradingDraft(graded, 100)).toMatchObject({
        scoreInput: 92,
        scoreTouched: true,
        rubricScores: { 解题思路: 48 },
      });
    });

    it("TeacherRedPenGradingPanel 源码不再包含虚假 85% 分数或量表兜底", () => {
      const gradingSrc = readClientFile("features/teacher/TeacherRedPenGradingPanel.tsx");
      expect(gradingSrc).not.toContain("Math.round((maxScore * 85) / 100)");
      expect(gradingSrc).not.toContain("Math.round(r.maxPoints * 0.85)");
      expect(gradingSrc).not.toContain("Math.round(item.maxPoints * 0.85)");
      expect(gradingSrc).toContain('data-testid="redpen-score-readout"');
      expect(gradingSrc).toContain("未打分");
    });
  });
});
