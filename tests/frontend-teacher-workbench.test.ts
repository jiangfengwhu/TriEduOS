import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("教师端工作台（TeacherWorkbench）9 大核心场景", () => {
  it("App.tsx 与 TeacherWorkbench.tsx 对齐全部 9 个教师端导航入口与路由分发", () => {
    const appSrc = readClient("App.tsx");
    const wbSrc = readClient("features/workspaces/TeacherWorkbench.tsx");

    const expectedTabs = [
      "overview",
      "classes",
      "lesson-prep",
      "assignments",
      "gradebook",
      "timetable",
      "toolkit",
      "messages",
      "system",
    ];

    for (const tab of expectedTabs) {
      expect(appSrc, `App.tsx 教师导航缺少入口: ${tab}`).toContain(`id: "${tab}"`);
    }

    expect(wbSrc).toContain('data-testid="teacher-workbench"');
    expect(wbSrc).toContain("TeacherOverviewView");
    expect(wbSrc).toContain("TeacherClassesView");
    expect(wbSrc).toContain("TeacherLessonPrepView");
    expect(wbSrc).toContain("TeacherAssignmentsView");
    expect(wbSrc).toContain("TeacherGradebookView");
    expect(wbSrc).toContain("TeacherAttendanceTimetableView");
    expect(wbSrc).toContain("TeacherClassroomToolkit");
    expect(wbSrc).toContain("TeacherMessagesView");
    expect(wbSrc).toContain("TeacherSystemSettingsView");
  });

  it("核心教学子视图均挂载嵌入式 InlineContextualAgentBar 而非独立全局悬浮抽屉", () => {
    const inlineExpectedViews = [
      "features/teacher/TeacherOverviewView.tsx",
      "features/teacher/TeacherClassesView.tsx",
      "features/teacher/TeacherLessonPrepView.tsx",
      "features/teacher/TeacherAssignmentsView.tsx",
      "features/teacher/TeacherGradebookView.tsx",
      "features/teacher/TeacherAttendanceTimetableView.tsx",
      "features/teacher/TeacherMessagesView.tsx",
    ];

    for (const view of inlineExpectedViews) {
      const src = readClient(view);
      expect(src, `${view} 未挂载 InlineContextualAgentBar`).toContain(
        "<InlineContextualAgentBar",
      );
      expect(src).toContain('role="teacher"');
    }
  });

  it("教师端共享守卫实现 SANDBOX_READ_ONLY 写操作拦截并覆盖关键写视图", () => {
    const sharedSrc = readClient("features/teacher/shared.tsx");
    expect(sharedSrc).toContain("useIsSandbox");
    expect(sharedSrc).toContain("SANDBOX_READ_ONLY");
    expect(sharedSrc).toContain("guardWrite");

    const writeViews = [
      "features/teacher/TeacherClassesView.tsx",
      "features/teacher/TeacherLessonPrepView.tsx",
      "features/teacher/TeacherAssignmentsView.tsx",
      "features/teacher/TeacherGradebookView.tsx",
      "features/teacher/TeacherAttendanceTimetableView.tsx",
      "features/teacher/TeacherMessagesView.tsx",
      "features/teacher/TeacherSystemSettingsView.tsx",
    ];

    for (const view of writeViews) {
      const src = readClient(view);
      expect(src, `${view} 应接入只读沙盒写操作守卫`).toMatch(/guardWrite|useIsSandbox/);
    }
  });
});
