import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");

function readClientFile(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

describe("Heavy workflows (>30s) layout guard: main workspace secondary views & no narrow sidebars", () => {
  /**
   * 已升级为主工作区二级视图（`WorkspacePageView` -> `data-layout-mode="workspace-page"`）的高频重型工作区：
   * - 必须通过 `WorkspacePageView` 渲染于主工作区画布（而非窄侧栏 `SheetContent` 或宽幅 `DialogContent`）；
   * - 严禁残留为规避子弹窗嵌套而手写的 `onInteractOutside` / `onEscapeKeyDown` 事件拦截补丁。
   */
  const upgradedWorkspacePageViews: Array<{
    name: string;
    file: string;
    testId: string;
    forbidAnySheet?: boolean;
    forbidNestedInterceptPatch?: boolean;
  }> = [
    {
      name: "教师端 · 作业布置与编辑表单",
      file: "src/client/features/teacher/TeacherAssignmentEditorDrawer.tsx",
      testId: "teacher-assignment-unified-drawer",
      forbidAnySheet: true,
      forbidNestedInterceptPatch: true,
    },
    {
      name: "教师端 · 单次作业逐题得分率与干扰项分析",
      file: "src/client/features/teacher/TeacherAssignmentsView.tsx",
      testId: "assignment-question-analytics-sheet",
      forbidAnySheet: true,
      forbidNestedInterceptPatch: true,
    },
    {
      name: "教师端 · 评分量规与评语资源库",
      file: "src/client/features/teacher/RubricTemplateManagerSheet.tsx",
      testId: "rubric-template-manager-sheet",
      forbidAnySheet: true,
      forbidNestedInterceptPatch: true,
    },
    {
      name: "教师端 · 批量扫卷归档",
      file: "src/client/features/teacher/PaperScanArchiveDialog.tsx",
      testId: "paper-scan-archive-dialog",
      forbidAnySheet: true,
      forbidNestedInterceptPatch: true,
    },
    {
      name: "教师端 · 学生 360° 学情画像与一键干预",
      file: "src/client/features/teacher/TeacherClassesView.tsx",
      testId: "student-profile360-sheet",
      // 该文件另含 30s 内「协管教师管理」轻量快览 Sheet，因此仅校验 360° 画像工作区容器本身
      forbidAnySheet: false,
      forbidNestedInterceptPatch: true,
    },
    {
      name: "教师端 · 学生批量导入（Excel/CSV 列映射）",
      file: "src/client/features/teacher/TeacherClassesView.tsx",
      testId: "teacher-import-students-dialog",
      forbidAnySheet: true,
      forbidNestedInterceptPatch: true,
    },
    {
      name: "教师端 · 二维矩阵课表批量导入",
      file: "src/client/features/teacher/TeacherAttendanceTimetableView.tsx",
      testId: "timetable-import-dialog",
      forbidAnySheet: true,
      // 该文件另含定向调代课居中宽弹窗的脏表单遮罩防误触拦截，因此仅校验 WorkspacePageView 容器本身
      forbidNestedInterceptPatch: false,
    },
    {
      name: "教师端 · 代课教学交接包",
      file: "src/client/features/teacher/SubstituteHandoverPackSheet.tsx",
      testId: "handover-pack-drawer",
      forbidAnySheet: true,
      forbidNestedInterceptPatch: true,
    },
    {
      name: "教师端 · 学期成绩评语报告单",
      file: "src/client/features/teacher/TermReportCardDrawer.tsx",
      testId: "term-report-card-drawer",
      forbidAnySheet: true,
      forbidNestedInterceptPatch: true,
    },
    {
      name: "家长端 · 学期成绩评语报告单详情阅读",
      file: "src/client/features/parent/ParentTermReportCardSection.tsx",
      testId: "parent-term-report-card-detail-sheet",
      forbidAnySheet: true,
      forbidNestedInterceptPatch: true,
    },
    {
      name: "教师端 · 家长会三标签预约花名册管理",
      file: "src/client/features/teacher/TeacherConferencePanel.tsx",
      testId: "teacher-conference-detail-workspace",
      forbidAnySheet: true,
      forbidNestedInterceptPatch: true,
    },
    {
      name: "运维管理员 · 用户反馈工单处置工作区",
      file: "src/client/features/ops/AdminObservabilityWorkbench.tsx",
      testId: "obs-feedback-detail-sheet",
      forbidAnySheet: true,
      forbidNestedInterceptPatch: true,
    },
    {
      name: "运维管理员 · 错误分组详情与堆栈样本排查",
      file: "src/client/features/ops/AdminObservabilityWorkbench.tsx",
      testId: "obs-detail-sheet",
      forbidAnySheet: true,
      forbidNestedInterceptPatch: true,
    },
    {
      name: "全局 · 偏好设置中心",
      file: "src/client/features/shell/UnifiedPreferencesDrawer.tsx",
      testId: "unified-preferences-drawer",
      forbidAnySheet: true,
      forbidNestedInterceptPatch: true,
    },
    {
      name: "全局 · 帮助中心与问题反馈",
      file: "src/client/features/shell/HelpFeedbackDrawer.tsx",
      testId: "help-feedback-drawer",
      forbidAnySheet: true,
      forbidNestedInterceptPatch: true,
    },
  ];

  /**
   * 其余 >30s 重型工作流：严禁回退至窄侧边栏 `SheetContent`，
   * 必须位于主工作区二级视图（`WorkspacePageView`）或非嵌套宽幅工作区容器内。
   */
  const remainingHeavyWorkspaces: Array<{
    name: string;
    file: string;
    testId: string;
    forbidAnySheet?: boolean;
  }> = [
    {
      name: "共享 · 公告收集表汇总统计与催办",
      file: "src/client/features/shared/AnnouncementFormCard.tsx",
      testId: "announcement-form-summary-sheet",
      forbidAnySheet: true,
    },
    {
      name: "学生端 · 学科互动教具画板",
      file: "src/client/features/student/StudentSubjectToolsDrawer.tsx",
      testId: "student-subject-tools-drawer",
      forbidAnySheet: true,
    },
    {
      name: "学生端 · 定时学习提醒与伴学计划",
      file: "src/client/features/student/StudentWorkflowsSheet.tsx",
      testId: "student-workflows-sheet",
      forbidAnySheet: true,
    },
    {
      name: "家长端 · 课本原文只读参考阅读器",
      file: "src/client/features/parent/shared.tsx",
      testId: "parent-readonly-textbooks-drawer",
      forbidAnySheet: true,
    },
  ];

  it("WorkspacePageView 主工作区二级视图容器具备 data-layout-mode=\"workspace-page\" 与面包屑返回栏", () => {
    const ctxSrc = readClientFile("src/client/features/shell/WorkspaceRouteContext.tsx");
    expect(ctxSrc).toContain('data-layout-mode="workspace-page"');
    expect(ctxSrc).toContain('data-testid="workspace-page-breadcrumb"');
    expect(ctxSrc).toContain('data-testid="workspace-page-back-btn"');
    expect(ctxSrc).toContain("WorkspaceDirtyLeaveDialog");
    expect(ctxSrc).not.toContain("@/components/ui/alert-dialog");
    expect(ctxSrc).not.toContain("<SheetContent");

    const dialogSrc = readClientFile("src/client/features/shell/WorkspaceDirtyLeaveDialog.tsx");
    expect(dialogSrc).toContain('data-testid="workspace-dirty-leave-dialog"');
    expect(dialogSrc).toContain('data-testid="workspace-dirty-leave-cancel"');
    expect(dialogSrc).toContain('data-testid="workspace-dirty-leave-confirm"');

    const shellSrc = readClientFile("src/client/features/shell/AppShell.tsx");
    expect(shellSrc).toContain('data-testid="app-shell-subview-host"');
  });

  for (const item of upgradedWorkspacePageViews) {
    it(`${item.name} (${item.testId}) 已升级为主工作区二级视图 WorkspacePageView 且无弹窗嵌套补丁`, () => {
      const src = readClientFile(item.file);
      const dataTestIdAttr = `data-testid="${item.testId}"`;
      const testIdAttr = `testId="${item.testId}"`;
      const idx =
        src.indexOf(dataTestIdAttr) !== -1
          ? src.indexOf(dataTestIdAttr)
          : src.indexOf(testIdAttr);
      expect(
        idx,
        `${item.file} 应通过 WorkspacePageView 挂载 ${dataTestIdAttr} 或 ${testIdAttr}`,
      ).toBeGreaterThan(-1);

      const surrounding = src.slice(Math.max(0, idx - 320), idx + 360);
      expect(surrounding).toContain("<WorkspacePageView");
      expect(surrounding).not.toContain("<DialogContent");
      expect(surrounding).not.toContain("<SheetContent");

      if (item.forbidAnySheet) {
        expect(src).not.toContain("<SheetContent");
      }
      if (item.forbidNestedInterceptPatch) {
        expect(src).not.toContain("onInteractOutside");
        expect(src).not.toContain("onEscapeKeyDown");
      }
    });
  }

  for (const item of remainingHeavyWorkspaces) {
    it(`${item.name} (${item.testId}) 严禁落入窄侧边栏 Sheet 且禁止嵌套工作区级弹窗`, () => {
      const src = readClientFile(item.file);
      const idx = src.indexOf(`data-testid="${item.testId}"`);
      const wsIdx = src.indexOf(`testId="${item.testId}"`);
      const anchor = idx >= 0 ? idx : wsIdx;
      expect(anchor).toBeGreaterThan(-1);

      const surrounding = src.slice(Math.max(0, anchor - 320), anchor + 360);
      expect(surrounding).not.toContain("<SheetContent");
      const isWorkspacePage = surrounding.includes("<WorkspacePageView");
      const isWideWorkspaceDialog =
        surrounding.includes("<DialogContent") &&
        surrounding.includes('data-layout-mode="workspace"') &&
        surrounding.includes("max-w-[min(");
      expect(isWorkspacePage || isWideWorkspaceDialog).toBe(true);

      if (item.forbidAnySheet) {
        expect(src).not.toContain("<SheetContent");
      }
    });
  }

  it("全局 AI 个人助手采用居中宽屏专注工作区，严禁回退至窄侧边栏或窄抽屉", () => {
    const src = readClientFile("src/client/features/agent/GlobalPersonalAssistant.tsx");
    expect(src).toContain('data-layout-mode="workspace"');
    expect(src).not.toContain('data-layout-mode="sidebar"');
    expect(src).not.toContain("<aside");
    expect(src).not.toContain("<SheetContent");
    expect(src).toContain("max-w-5xl");
    expect(src).not.toContain("fixed inset-0");
    expect(src).not.toContain("backdrop-blur");
    expect(src).not.toContain("w-[340px]");
    expect(src).not.toContain("xl:w-[380px]");
    // 禁止在助手对话内直接挂载重型规则管理或工作流编排面板
    expect(src).not.toContain("AIInstructionsAndPromptsTab");
    expect(src).not.toContain("TeacherAgentWorkflowsPanel");
  });

  it("家长端自动周报窄浮层仅保留状态、三态开关与宽屏入口，禁止塞入千字表单与 CRUD", () => {
    const src = readClientFile("src/client/features/parent/ParentWeeklyReportView.tsx");
    expect(src).toContain('data-testid="weekly-report-open-automation-hub"');
    expect(src).not.toContain('data-testid="weekly-report-auto-prompt-input"');
    expect(src).not.toContain('data-testid="parent-custom-workflow-form"');
  });

  it("AI 自动化与指令中心挂载于全宽主工作区而非窄侧栏", () => {
    const src = readClientFile("src/client/features/shell/AIAutomationHubWorkspace.tsx");
    expect(src).toContain('data-testid="ai-automation-hub-workspace"');
    expect(src).toContain('data-layout-mode="workspace"');
    expect(src).not.toContain("<SheetContent");
  });

  it("教师端备课参考栏已升级为主画布 7:5 非阻塞只读对照分栏，且严格零输入", () => {
    const src = readClientFile("src/client/features/teacher/TeacherLessonPrepView.tsx");
    const splitIdx = src.indexOf('data-testid="lesson-prep-split-canvas"');
    const refIdx = src.indexOf('data-testid="lesson-reference-drawer"');
    const worksheetIdx = src.indexOf("<PrintableWorksheetDialog", refIdx);
    const bindingsDialogIdx = src.indexOf('data-testid="lesson-textbook-bindings-dialog"');
    expect(splitIdx).toBeGreaterThan(-1);
    expect(refIdx).toBeGreaterThan(splitIdx);
    expect(worksheetIdx).toBeGreaterThan(refIdx);
    expect(bindingsDialogIdx).toBeGreaterThan(worksheetIdx);

    expect(src).toContain("lg:col-span-7");
    expect(src).toContain("lg:col-span-5");
    expect(src).not.toContain("<SheetContent");

    const refPaneSlice = src.slice(refIdx, worksheetIdx);
    expect(refPaneSlice).not.toContain("<DialogContent");
    expect(refPaneSlice).not.toMatch(
      /<(form|input|textarea|select|Input|Textarea|Select|PromptInputTextarea)\b/,
    );
    expect(refPaneSlice).not.toContain('data-testid="lesson-textbook-bindings-panel"');
  });

  it("AppShell 主内容区采用 max-w-7xl 以充分利用宽屏工作区空间", () => {
    const src = readClientFile("src/client/features/shell/AppShell.tsx");
    expect(src).toContain('data-testid="app-shell-main"');
    expect(src).toContain("max-w-7xl");
  });
});
