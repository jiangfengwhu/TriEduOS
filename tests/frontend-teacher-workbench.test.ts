import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("教师端工作台（TeacherWorkbench）核心场景与导航收口", () => {
  it("App.tsx 与 TeacherWorkbench.tsx 对齐 6 个教师端主导航入口、管理员独立分组及路由分发", () => {
    const appSrc = readClient("App.tsx");
    const wbSrc = readClient("features/workspaces/TeacherWorkbench.tsx");

    const expectedPrimaryTabs = [
      "overview",
      "classes",
      "lesson-prep",
      "assignments",
      "timetable",
      "messages",
    ];

    for (const tab of expectedPrimaryTabs) {
      expect(appSrc, `App.tsx 教师导航缺少入口: ${tab}`).toContain(`id: "${tab}"`);
    }
    expect(appSrc).toContain('group: "admin"');
    expect(appSrc).not.toContain('id: "toolkit"');

    expect(wbSrc).toContain('data-testid="teacher-workbench"');
    expect(wbSrc).toContain("TeacherOverviewView");
    expect(wbSrc).toContain("TeacherClassesView");
    expect(wbSrc).toContain("TeacherLessonPrepView");
    expect(wbSrc).toContain("TeacherAssignmentsView");
    expect(wbSrc).toContain("TeacherGradebookView");
    expect(wbSrc).toContain("TeacherAttendanceTimetableView");
    expect(wbSrc).toContain("TeacherClassroomToolkitSheet");
    expect(wbSrc).toContain("TeacherMessagesView");
    expect(wbSrc).toContain("TeacherSystemSettingsView");
    expect(wbSrc).toContain("TeacherRecycleBinSheet");
  });

  it("教师端 7 大子视图均已移除页底 InlineContextualAgentBar，统一由工作台向全局个人助手注入实时上下文", () => {
    const teacherViews = [
      "features/teacher/TeacherOverviewView.tsx",
      "features/teacher/TeacherClassesView.tsx",
      "features/teacher/TeacherLessonPrepView.tsx",
      "features/teacher/TeacherAssignmentsView.tsx",
      "features/teacher/TeacherGradebookView.tsx",
      "features/teacher/TeacherAttendanceTimetableView.tsx",
      "features/teacher/TeacherMessagesView.tsx",
    ];

    for (const view of teacherViews) {
      const src = readClient(view);
      expect(src, `${view} 不应残留 InlineContextualAgentBar`).not.toContain(
        "<InlineContextualAgentBar",
      );
      expect(src, `${view} 不应残留 data-inline-contextual-ai`).not.toContain(
        "data-inline-contextual-ai",
      );
    }

    const wbSrc = readClient("features/workspaces/TeacherWorkbench.tsx");
    expect(wbSrc).toContain("useRegisterAssistantContext");
    expect(wbSrc).toContain("handleTeacherAgentCardAction");
  });

  it("教师端共享守卫实现 SANDBOX_READ_ONLY 写操作拦截并覆盖关键写视图", () => {
    const sharedSrc = readClient("features/teacher/shared.tsx");
    expect(sharedSrc).toContain("useIsSandbox");

    const primitivesSrc = readClient("features/shared/workbench-primitives.tsx");
    expect(primitivesSrc).toContain("useIsSandbox");
    expect(primitivesSrc).toContain("只读体验模式");
    expect(primitivesSrc).toContain("guardWrite");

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
