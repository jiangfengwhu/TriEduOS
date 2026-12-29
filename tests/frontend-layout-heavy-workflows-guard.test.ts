import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");

function readClientFile(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

describe("Heavy workflows (>30s) must not be trapped in narrow sidebars", () => {
  const migratedHeavyWorkspaces: Array<{
    name: string;
    file: string;
    testId: string;
    forbidAnySheet?: boolean;
  }> = [
    {
      name: "教师端 · 作业布置与编辑表单",
      file: "src/client/features/teacher/TeacherAssignmentsView.tsx",
      testId: "teacher-assignment-unified-drawer",
      forbidAnySheet: true,
    },
    {
      name: "教师端 · 单次作业逐题得分率与干扰项分析",
      file: "src/client/features/teacher/TeacherAssignmentsView.tsx",
      testId: "assignment-question-analytics-sheet",
      forbidAnySheet: true,
    },
    {
      name: "教师端 · 学生 360° 学情画像与一键干预",
      file: "src/client/features/teacher/TeacherClassesView.tsx",
      testId: "student-profile360-sheet",
      // 该文件另含 30s 内「协管教师管理」轻量快览 Sheet，因此仅校验 360° 画像工作区容器本身
      forbidAnySheet: false,
    },
    {
      name: "教师端 · 代课教学交接包",
      file: "src/client/features/teacher/SubstituteHandoverPackSheet.tsx",
      testId: "handover-pack-drawer",
      forbidAnySheet: true,
    },
    {
      name: "教师端 · 家长会三标签预约花名册管理",
      file: "src/client/features/teacher/TeacherConferencePanel.tsx",
      testId: "teacher-conference-detail-workspace",
      forbidAnySheet: true,
    },
    {
      name: "运维管理员 · 用户反馈工单处置工作区",
      file: "src/client/features/ops/AdminObservabilityWorkbench.tsx",
      testId: "obs-feedback-detail-sheet",
      forbidAnySheet: true,
    },
    {
      name: "运维管理员 · 错误分组详情与堆栈样本排查",
      file: "src/client/features/ops/AdminObservabilityWorkbench.tsx",
      testId: "obs-detail-sheet",
      forbidAnySheet: true,
    },
    {
      name: "家长端 · 学期成绩评语报告单详情阅读",
      file: "src/client/features/parent/ParentTermReportCardSection.tsx",
      testId: "parent-term-report-card-detail-sheet",
      forbidAnySheet: true,
    },
    {
      name: "共享 · 公告收集表汇总统计与催办",
      file: "src/client/features/shared/AnnouncementFormCard.tsx",
      testId: "announcement-form-summary-sheet",
      forbidAnySheet: true,
    },
    {
      name: "教师端 · 学期成绩评语报告单",
      file: "src/client/features/teacher/TermReportCardDrawer.tsx",
      testId: "term-report-card-drawer",
      forbidAnySheet: true,
    },
    {
      name: "教师端 · 评分量规模板库管理",
      file: "src/client/features/teacher/RubricTemplateManagerSheet.tsx",
      testId: "rubric-template-manager-sheet",
      forbidAnySheet: true,
    },
    {
      name: "教师端 · 历史教案库与关联教材阅读",
      file: "src/client/features/teacher/TeacherLessonPrepView.tsx",
      testId: "lesson-reference-drawer",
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
    {
      name: "全局 · 偏好设置中心",
      file: "src/client/features/shell/UnifiedPreferencesDrawer.tsx",
      testId: "unified-preferences-drawer",
      forbidAnySheet: true,
    },
    {
      name: "全局 · 帮助中心与问题反馈",
      file: "src/client/features/shell/HelpFeedbackDrawer.tsx",
      testId: "help-feedback-drawer",
      forbidAnySheet: true,
    },
  ];

  for (const item of migratedHeavyWorkspaces) {
    it(`${item.name} (${item.testId}) 使用宽幅居中 Dialog 工作区而非窄侧边栏 Sheet`, () => {
      const src = readClientFile(item.file);
      const idx = src.indexOf(`data-testid="${item.testId}"`);
      expect(idx).toBeGreaterThan(-1);

      const surrounding = src.slice(Math.max(0, idx - 260), idx + 360);
      expect(surrounding).toContain("<DialogContent");
      expect(surrounding).toContain('data-layout-mode="workspace"');
      expect(surrounding).toContain("max-w-[min(");
      expect(surrounding).not.toContain("<SheetContent");

      if (item.forbidAnySheet) {
        expect(src).not.toContain("<SheetContent");
      }
    });
  }

  it("全局 AI 个人助手支持默认轻量侧栏 + 一键无缝展开宽屏专注工作区", () => {
    const src = readClientFile("src/client/features/agent/GlobalPersonalAssistant.tsx");
    expect(src).toContain('data-testid="global-assistant-expand-toggle"');
    expect(src).toContain('data-layout-mode={workspaceExpanded ? "workspace" : "sidebar"}');
    expect(src).toContain("max-w-5xl");
    expect(src).not.toContain("fixed inset-0");
    expect(src).not.toContain("backdrop-blur");
    // 桌面轻量侧栏宽度收敛，避免在 1280px 视口过度挤压主内容区
    expect(src).toContain("w-[340px]");
    expect(src).toContain("xl:w-[380px]");
    // 禁止在窄侧栏内直接挂载重型规则管理或工作流编排面板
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

  it("AppShell 主内容区采用 max-w-7xl 以充分利用宽屏工作区空间", () => {
    const src = readClientFile("src/client/features/shell/AppShell.tsx");
    expect(src).toContain('data-testid="app-shell-main"');
    expect(src).toContain("max-w-7xl");
  });
});
