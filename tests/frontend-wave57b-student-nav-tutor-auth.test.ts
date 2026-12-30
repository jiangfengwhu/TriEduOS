import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AuthScreen } from "../src/client/features/auth/AuthScreen";
import { I18nProvider, ThemeProvider } from "../src/client/core";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

function readServer(relPath: string): string {
  return readFileSync(resolve(ROOT, "server", relPath), "utf8");
}

describe("Wave 57B：学生端导航收口（保留专项苏格拉底导学空间）与登录页去重回归", () => {
  it("1. App.tsx 学生端导航精简为 5 项（裁撤独立 tutor 与 knowledge-graph），且不改动教师端与家长端导航", () => {
    const appSrc = readClient("App.tsx");
    const studentBlockMatch = appSrc.match(
      /if \(role === "student"\) \{([\s\S]*?)return \[([\s\S]*?)\];\s*\}/,
    );
    expect(studentBlockMatch, "未找到 App.tsx 中的 student 导航分支").not.toBeNull();
    const studentNavBlock = studentBlockMatch?.[2] ?? "";

    const navIds = Array.from(studentNavBlock.matchAll(/id:\s*"([^"]+)"/g)).map((m) => m[1]);
    expect(navIds).toEqual([
      "overview",
      "assignments",
      "mistakes",
      "textbooks",
      "schedule",
    ]);
    expect(navIds).not.toContain("knowledge-graph");
    expect(navIds).not.toContain("tutor");

    // 教师端核心入口与家长端导航入口保持完整
    expect(appSrc).toContain('id: "classes"');
    expect(appSrc).toContain('id: "lesson-prep"');
    expect(appSrc).toContain('matchTabs: ["assignments", "gradebook"]');
    expect(appSrc).toContain('id: "weekly-report"');
    expect(appSrc).toContain('id: "messages"');
  });

  it("2. StudentWorkbench 保留 knowledge-graph 与旧 tutor 兼容回退，原位唤起右侧全局助手苏格拉底模式", () => {
    const wbSrc = readClient("features/workspaces/StudentWorkbench.tsx");
    expect(wbSrc).toContain('activeTab === "knowledge-graph"');
    expect(wbSrc).toContain('activeTab === "tutor" || activeTab === "ai-tutor"');
    expect(wbSrc).not.toContain("<StudentTutorView");
    expect(wbSrc).not.toContain("StudentTutorDrawer");
    expect(
      existsSync(resolve(ROOT, "src/client/features/student/StudentTutorView.tsx")),
      "不应再保留独立的 StudentTutorView.tsx 页面组件",
    ).toBe(false);
    expect(
      existsSync(resolve(ROOT, "src/client/features/student/StudentTutorDrawer.tsx")),
      "不应存在独立的 StudentTutorDrawer.tsx 抽屉组件",
    ).toBe(false);
    expect(wbSrc).not.toContain('data-testid="student-workbench-utility-bar"');
    expect(wbSrc).not.toContain('data-testid="student-workbench-join-class-btn"');
    expect(wbSrc).not.toContain('data-testid="student-workbench-ai-settings-btn"');
    expect(wbSrc).toContain('data-testid="student-exam-lock-badge"');
    expect(wbSrc).toContain('mode: "socratic"');
    expect(wbSrc).toContain("examLocked");
    expect(wbSrc).toContain("useRegisterAssistantContext");
  });

  it("3. StudentOverviewView 承载紧凑「加入班级」与今日摘要，StudentScheduleNoticesView 成为课表/公告回执/鼓励墙唯一宿主", () => {
    const overviewSrc = readClient("features/student/StudentOverviewView.tsx");
    const scheduleSrc = readClient("features/student/StudentScheduleNoticesView.tsx");

    // Overview 不再承载完整鼓励墙与重复 AI 配置按钮，支持无表单普通公告原位已读回执，班级信息旁保留紧凑加入班级入口
    expect(overviewSrc).not.toContain('data-testid="student-encouragement-wall"');
    expect(overviewSrc).toContain('data-testid="overview-ack-announcement-btn"');
    expect(overviewSrc).toContain("onOpenJoinClass");
    expect(overviewSrc).toContain('data-testid="student-overview-join-class-btn"');
    expect(overviewSrc).not.toContain("onOpenAISettings");
    expect(overviewSrc).toContain('data-testid="overview-announcements-summary-card"');
    expect(overviewSrc).toContain('data-testid="overview-encouragements-summary-card"');

    // ScheduleNotices 保持唯一完整宿主，且不再重复渲染顶部加入班级/AI配置按钮
    expect(scheduleSrc).toContain('data-testid="student-encouragement-wall"');
    expect(scheduleSrc).toContain("acknowledgeAnnouncement");
    expect(scheduleSrc).not.toContain("onOpenJoinClass");
    expect(scheduleSrc).not.toContain("onOpenAISettings");
  });

  it("4. StudentMistakesView 合并「知识掌握」二级页签并复用 StudentKnowledgeGraphView", () => {
    const mistakesSrc = readClient("features/student/StudentMistakesView.tsx");
    const graphSrc = readClient("features/student/StudentKnowledgeGraphView.tsx");

    expect(mistakesSrc).toContain('data-testid="mistakes-tab-knowledge"');
    expect(mistakesSrc).toContain('value="knowledge"');
    expect(mistakesSrc).toContain("StudentKnowledgeGraphView");
    expect(mistakesSrc).toContain("embedded");
    expect(mistakesSrc).toContain('data-testid="mistakes-launch-tutor-btn"');

    expect(graphSrc).toContain("embedded?: boolean");
    expect(graphSrc).toContain('data-testid="knowledge-launch-tutor-btn"');
  });

  it("5. 全局助手内苏格拉底导学保留防泄题考试锁与只读沙盒守卫，且学生端各视图零残留 InlineContextualAgentBar", () => {
    const socraticHookSrc = readClient("features/agent/useStudentSocraticTutor.ts");
    const assignmentsSrc = readClient("features/student/StudentAssignmentsView.tsx");

    expect(socraticHookSrc).toContain("EXAM_IN_PROGRESS_AI_LOCKED_CODE");
    expect(socraticHookSrc).toContain("isExamInProgressAILockedError");
    expect(socraticHookSrc).toContain("useRoleSandboxWriteGuard");

    expect(assignmentsSrc).toContain("onExamLockChange");
    expect(assignmentsSrc).toContain('data-testid="assignment-launch-tutor-btn"');
    expect(assignmentsSrc).toContain('data-exam-lock="true"');

    const views = [
      "features/student/StudentOverviewView.tsx",
      "features/student/StudentAssignmentsView.tsx",
      "features/student/StudentMistakesView.tsx",
      "features/student/StudentKnowledgeGraphView.tsx",
      "features/student/StudentTextbooksView.tsx",
      "features/student/StudentScheduleNoticesView.tsx",
    ];
    for (const file of views) {
      expect(readClient(file), `${file} 不应残留 InlineContextualAgentBar`).not.toContain(
        "<InlineContextualAgentBar",
      );
    }
  });

  it("6. AuthScreen 在 demoLoginEnabled=false 时零演示按钮，demoLoginEnabled=true 时显示演示快捷登录，且移除关于页签与技术栈文案", () => {
    const renderAuth = (demoLoginEnabled: boolean) =>
      renderToStaticMarkup(
        createElement(
          ThemeProvider,
          null,
          createElement(
            I18nProvider,
            null,
            createElement(AuthScreen, {
              onAuthenticated: () => {},
              demoLoginEnabled,
            }),
          ),
        ),
      );

    const disabledHtml = renderAuth(false);

    expect(disabledHtml).not.toContain('data-testid="auth-demo-folder"');
    expect(disabledHtml).not.toContain('data-testid="auth-demo-teacher"');
    expect(disabledHtml).not.toContain('data-testid="auth-demo-student"');
    expect(disabledHtml).not.toContain('data-testid="auth-demo-parent"');
    expect(disabledHtml).not.toContain("关于活页重建");
    expect(disabledHtml).not.toContain("React 19");
    expect(disabledHtml).not.toContain("FSRS");
    expect(disabledHtml).not.toContain('data-testid="auth-login-mode-standard"');
    expect(disabledHtml).not.toContain('data-testid="auth-login-mode-student-no"');
    expect(disabledHtml).toContain('data-testid="auth-login-identifier-input"');
    expect(disabledHtml).toContain('data-testid="auth-toggle-optional-class-code"');

    const enabledHtml = renderAuth(true);

    expect(enabledHtml).toContain('data-testid="auth-demo-folder"');
    expect(enabledHtml).toContain('data-testid="auth-demo-teacher"');
    expect(enabledHtml).toContain('data-testid="auth-demo-student"');
    expect(enabledHtml).toContain('data-testid="auth-demo-parent"');

    // 后端 /api/auth/session 同步下发 capabilities.demoLoginEnabled
    const authHandlerSrc = readServer("internal/handler/auth_handler.go");
    expect(authHandlerSrc).toContain('"capabilities"');
    expect(authHandlerSrc).toContain('"demoLoginEnabled"');
  });
});
