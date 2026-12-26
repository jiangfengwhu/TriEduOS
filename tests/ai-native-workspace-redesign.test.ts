import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.resolve(ROOT, relPath), "utf8");
}

describe("AI-Native Centered Workspace & Site-Wide UI Simplification", () => {
  it("renders GlobalAgentDrawer as a centered floating workspace on desktop with compact/expanded toggle and mobile bottom sheet", () => {
    const drawerSrc = readSrc("src/client/components/agent/GlobalAgentDrawer.tsx");

    // Centered floating desktop workspace (no longer docked on the right edge)
    expect(drawerSrc).toContain('data-workspace-layout="centered"');
    expect(drawerSrc).toContain("data-workspace-size={workspaceSize}");
    expect(drawerSrc).toContain("lg:top-1/2 lg:left-1/2 lg:-translate-x-1/2 lg:-translate-y-1/2");
    expect(drawerSrc).not.toContain("lg:right-0 lg:left-auto lg:w-[460px]");

    // Compact <-> Expanded widescreen toggle
    expect(drawerSrc).toContain('data-testid="agent-workspace-size-toggle"');
    expect(drawerSrc).toContain("trieduos.agent.workspaceSize");
    expect(drawerSrc).toContain("lg:w-[min(1140px,calc(100vw-48px))]");
    expect(drawerSrc).toContain("lg:w-[min(820px,calc(100vw-48px))]");

    // Mobile bottom sheet adaptation
    expect(drawerSrc).toContain("rounded-t-3xl");
    expect(drawerSrc).toContain("max-h-[92dvh]");
  });

  it("removes floating GlobalAgentDock and GlobalAgentFloatingTrigger from AppShell and ParentWorkbenchShell in favor of InlineContextualAgentBar", () => {
    const appShellSrc = readSrc("src/client/components/AppShell.tsx");
    const parentShellSrc = readSrc("src/client/components/parent/ParentWorkbenchShell.tsx");
    const inlineBarSrc = readSrc("src/client/components/agent/InlineContextualAgentBar.tsx");

    expect(appShellSrc).not.toContain("<GlobalAgentDock");
    expect(appShellSrc).not.toContain("<GlobalAgentFloatingTrigger");
    expect(appShellSrc).not.toContain("LazyGlobalAgentDrawer");
    expect(parentShellSrc).not.toContain("<GlobalAgentDock");
    expect(parentShellSrc).not.toContain("<GlobalAgentFloatingTrigger");
    expect(parentShellSrc).not.toContain("LazyGlobalAgentDrawer");

    expect(inlineBarSrc).toContain('data-inline-contextual-ai="true"');
    expect(inlineBarSrc).toContain("motion-reduce:animate-none");
  });

  it("uses matte dual-theme tokens and progressive disclosure on Teacher, Student, and Parent overviews", () => {
    const teacherSrc = readSrc("src/client/views/TeacherWorkspace.tsx");
    const studentSrc = readSrc("src/client/components/student/StudentOverviewPanel.tsx");
    const parentSrc = readSrc("src/client/components/parent/ParentOverviewTimelinePanel.tsx");

    // Teacher: overview stats default collapsed into compact inline summary pills
    expect(teacherSrc).toContain("useState<boolean>(false)");

    // Student: matte hero surface (no hardcoded light emerald gradient) + collapsible secondary sections
    expect(studentSrc).not.toContain("from-emerald-50/90 via-white to-teal-50/60");
    expect(studentSrc).toContain('data-testid="toggle-weekly-timetable"');
    expect(studentSrc).toContain('data-testid="toggle-class-materials"');

    // Parent: progressive disclosure for mistake drill-down
    expect(parentSrc).toContain('data-testid="parent-mistakes-toggle"');
  });
});
