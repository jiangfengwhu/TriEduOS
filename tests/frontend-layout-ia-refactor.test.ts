import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { en } from "../src/client/i18n/dictionaries/en";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";

function readClientFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), "src/client", relPath), "utf8");
}

describe("Frontend UI Layout & IA Refactor Contracts", () => {
  it("provides 1:1 zh-CN and en navigation section labels for all three roles", () => {
    const requiredKeys = [
      "teacherCore",
      "teacherResources",
      "teacherSystem",
      "studentCore",
      "studentGrowth",
      "parentCore",
      "parentReference",
    ] as const;

    for (const key of requiredKeys) {
      expect(zhCN.nav.sections[key].trim().length).toBeGreaterThan(0);
      expect(en.nav.sections[key].trim().length).toBeGreaterThan(0);
    }
  });

  it("groups AppShell sidebar navigation into IA sections and widens wide-screen workspace", () => {
    const src = readClientFile("components/AppShell.tsx");

    expect(src).toContain('section: "teacher-core"');
    expect(src).toContain('section: "teacher-resources"');
    expect(src).toContain('section: "teacher-system"');
    expect(src).toContain('section: "student-core"');
    expect(src).toContain('section: "student-growth"');
    expect(src).toContain('data-testid={`nav-section-${group.key}`}');

    // Slimmer desktop sidebar + wider max-w-[1440px] container
    expect(src).toContain("max-w-[1440px]");
    expect(src).toContain("lg:w-60 xl:w-64");

    // Avoid redundant breadcrumbs on overview without entity focus
    expect(src).toContain('activeTab !== "overview" || Boolean(activeEntityLabel)');
  });

  it("separates ParentWorkbenchShell desktop navigation into core companion vs reference sections", () => {
    const src = readClientFile("components/parent/ParentWorkbenchShell.tsx");

    expect(src).toContain('data-testid="parent-desktop-nav-core"');
    expect(src).toContain('data-testid="parent-desktop-nav-reference"');
    expect(src).toContain("xl:max-w-7xl");
    expect(src).toContain('data-testid="parent-bottom-nav"');
  });

  it("uses semantic surfaces and responsive 12-col layout in StudentOverviewPanel", () => {
    const src = readClientFile("components/student/StudentOverviewPanel.tsx");

    expect(src).toContain("lg:grid-cols-12");
    expect(src).toContain("lg:col-span-7 xl:col-span-8");
    expect(src).toContain("lg:col-span-5 xl:col-span-4");
  });

  it("provides mobile Master-Detail toggle and semantic tokens in TeacherMessagesPanel", () => {
    const src = readClientFile("components/teacher/TeacherMessagesPanel.tsx");

    expect(src).toContain('data-testid="teacher-messages-roster-pane"');
    expect(src).toContain('data-testid="teacher-messages-thread-pane"');
    expect(src).toContain('data-testid="teacher-messages-back-btn"');
    expect(src).toContain("mobileDetailVisible");
    expect(src).not.toContain("bg-rose-500");
  });

  it("uses semantic tokens on TeacherWorkspace sub-tab switchers and class cards", () => {
    const src = readClientFile("views/TeacherWorkspace.tsx");

    expect(src).not.toContain("text-slate-600 hover:bg-slate-100");
    expect(src).toContain("k12-card-surface min-w-0 rounded-2xl p-5");
    expect(src).toContain("useWorkspaceFocusMode");
  });
});
