import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("学生端工作台（StudentWorkbench）5 大核心场景与沉浸式苏格拉底导学", () => {
  it("App.tsx 与 StudentWorkbench.tsx 对齐 5 个学生端顶层导航入口、兼容回退与沉浸式苏格拉底导学页", () => {
    const appSrc = readClient("App.tsx");
    const wbSrc = readClient("features/workspaces/StudentWorkbench.tsx");

    const expectedTabs = ["overview", "assignments", "mistakes", "textbooks", "schedule"];
    for (const tab of expectedTabs) {
      expect(appSrc, `App.tsx 学生导航缺少入口: ${tab}`).toContain(`id: "${tab}"`);
    }

    expect(wbSrc).toContain('data-testid="student-workbench"');
    expect(wbSrc).toContain("StudentOverviewView");
    expect(wbSrc).toContain("StudentAssignmentsView");
    expect(wbSrc).toContain("StudentMistakesView");
    expect(wbSrc).toContain("StudentTutorView");
    expect(wbSrc).not.toContain("StudentTutorDrawer");
    expect(wbSrc).toContain("StudentTextbooksView");
    expect(wbSrc).toContain("StudentScheduleNoticesView");
  });

  it("各子视图具备语义 data-student-view 标记，且教材阅读器保留 .pdf-page-surface 纯白纸面", () => {
    const viewFiles: Array<[string, string]> = [
      ["features/student/StudentOverviewView.tsx", 'data-student-view="overview"'],
      ["features/student/StudentAssignmentsView.tsx", 'data-student-view="assignments"'],
      ["features/student/StudentMistakesView.tsx", 'data-student-view="mistakes"'],
      ["features/student/StudentKnowledgeGraphView.tsx", 'data-student-view="knowledge-graph"'],
      ["features/student/StudentTutorView.tsx", 'data-student-view="tutor"'],
      ["features/student/StudentTextbooksView.tsx", 'data-student-view="textbooks"'],
      ["features/student/StudentScheduleNoticesView.tsx", 'data-student-view="schedule"'],
    ];

    for (const [file, marker] of viewFiles) {
      const src = readClient(file);
      expect(src, `${file} 缺少语义标记 ${marker}`).toContain(marker);
    }

    const textbooksSrc = readClient("features/student/StudentTextbooksView.tsx");
    expect(textbooksSrc).toContain("pdf-page-surface");
    expect(textbooksSrc).toContain('data-student-view="textbook-reader"');
  });

  it("学生端学习视图零残留 InlineContextualAgentBar，收口为沉浸式 StudentTutorView 并接入全局个人助手上下文与考试锁定", () => {
    const studentViews = [
      "features/student/StudentOverviewView.tsx",
      "features/student/StudentAssignmentsView.tsx",
      "features/student/StudentMistakesView.tsx",
      "features/student/StudentKnowledgeGraphView.tsx",
      "features/student/StudentTextbooksView.tsx",
      "features/student/StudentScheduleNoticesView.tsx",
    ];
    for (const file of studentViews) {
      const src = readClient(file);
      expect(src, `${file} 不应残留 InlineContextualAgentBar`).not.toContain("<InlineContextualAgentBar");
      expect(src, `${file} 不应残留 data-inline-contextual-ai`).not.toContain("data-inline-contextual-ai");
    }

    const wbSrc = readClient("features/workspaces/StudentWorkbench.tsx");
    expect(wbSrc).toContain("useRegisterAssistantContext");
    expect(wbSrc).toContain("handleStudentAgentCardAction");
    expect(wbSrc).toContain("<StudentTutorView");
    expect(wbSrc).not.toContain("<StudentTutorDrawer");
    expect(wbSrc).toContain('data-testid="student-tutor-trigger"');

    const assignmentsSrc = readClient("features/student/StudentAssignmentsView.tsx");
    expect(assignmentsSrc).toContain("useRegisterAssistantContext");
    expect(assignmentsSrc).toContain("isExamLocked");

    const sharedSrc = readClient("features/student/shared.tsx");
    expect(sharedSrc).toContain("useIsSandbox");
    expect(sharedSrc).toContain("SANDBOX_READ_ONLY");
    expect(sharedSrc).toContain("guardWrite");
  });
});
