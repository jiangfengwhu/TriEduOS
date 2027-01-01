import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";

const ROOT = resolve(__dirname, "..");
const readClient = (relPath: string) =>
  readFileSync(resolve(ROOT, "src/client", relPath), "utf8");

describe("教师端系统性响应适配与表格、书信、课表结构重构回归守卫", () => {
  it("1. TeacherClassesView 家长绑定徽章采用紧凑单行并保留悬停全量文案，次高频操作收纳至行尾更多菜单", () => {
    const src = readClient("features/teacher/TeacherClassesView.tsx");
    expect(src).toContain("已绑定 · ${linkedParents[0].displayName}");
    expect(src).toContain("title={fullParentsTooltip}");
    expect(src).toContain("h-auto min-h-6 max-w-full whitespace-nowrap");
    expect(src).toContain("data-testid={`roster-more-actions-${stu.studentId}`}");
    expect(src).toContain("data-testid={`roster-reset-password-${stu.studentId}`}");
    expect(src).toContain("data-testid={`roster-remove-student-${stu.studentId}`}");
    expect(src).toContain('data-testid="student-password-reset-popover"');
  });

  it("2. TeacherGradebookView 在 <640px 取消右侧吸顶、支持按学生卡片视图切换且筛选热区 >=36px", () => {
    const src = readClient("features/teacher/TeacherGradebookView.tsx");
    expect(src).toContain("sm:sticky sm:right-0 sm:z-10");
    expect(src).not.toContain('className="sticky right-0 z-10');
    expect(src).toContain('data-testid="gradebook-view-mode-switcher"');
    expect(src).toContain('data-testid="gradebook-view-mode-cards"');
    expect(src).toContain('data-testid="gradebook-view-mode-table"');
    expect(src).toContain('data-testid="gradebook-mobile-cards"');
    expect(src).toContain("min-h-9 px-2.5 text-xs sm:min-h-0 sm:h-7");
  });

  it("3. TeacherAttendanceTimetableView 移动端提供单日课表与单行紧凑工具栏，课程卡防溢出且空位按钮 >=40px", () => {
    const src = readClient("features/teacher/TeacherAttendanceTimetableView.tsx");
    expect(src).toContain('data-testid="timetable-mobile-toolbar"');
    expect(src).toContain('data-testid="timetable-more-actions-btn"');
    expect(src).toContain('data-testid="timetable-mobile-single-day"');
    expect(src).toContain('data-testid="timetable-mobile-day-switcher"');
    expect(src).toContain('data-testid="timetable-mobile-day-list"');
    expect(src).toContain("min-h-11 h-auto w-full justify-center rounded-md border border-dashed");
    expect(src).toContain("min-h-20 min-w-0 overflow-hidden");
    expect(src).toContain("size-full min-h-10 h-auto justify-center");
  });

  it("4. TeacherMessagesView 移除硬编码 h-[560px] 改为视口 Flex 锁底，ScrollCueContainer 使用透明 mask-image 渐隐", () => {
    const msgSrc = readClient("features/teacher/TeacherMessagesView.tsx");
    expect(msgSrc).not.toContain("h-[560px]");
    expect(msgSrc).toContain('data-testid="teacher-messages-split-pane"');
    expect(msgSrc).toContain("100dvh");
    expect(msgSrc).toContain("min-h-0 flex-1 flex-col");

    const cueSrc = readClient("components/ui/scroll-cue-container.tsx");
    expect(cueSrc).toContain('data-fade-mode="mask"');
    expect(cueSrc).toContain('"--ll-scroll-cue-bg": "transparent"');
    expect(cueSrc).toContain("maskImage:");

    const html = renderToStaticMarkup(
      createElement(
        ScrollCueContainer,
        { direction: "horizontal" },
        createElement("div", null, "测试滚动内容"),
      ),
    );
    expect(html).toContain('data-fade-mode="mask"');
    expect(html).toContain("--ll-scroll-cue-bg:transparent");
  });

  it("5. 活页备课移动端默认折叠元数据与次要工具按钮，且全链路高频交互按钮移动端 >=36px", () => {
    const lessonSrc = readClient("features/teacher/TeacherLessonPrepView.tsx");
    expect(lessonSrc).toContain('!window.matchMedia?.("(max-width: 639px)")?.matches');
    expect(lessonSrc).toContain('data-testid="lesson-prep-meta-toggle-btn"');
    expect(lessonSrc).toContain("hidden min-h-9 sm:inline-flex sm:min-h-0");

    const editorSrc = readClient("features/teacher/LessonInlineEditor.tsx");
    expect(editorSrc).toContain("min-h-9 gap-1 px-2 text-xs sm:min-h-0 sm:h-7");

    const wbSrc = readClient("features/workspaces/TeacherWorkbench.tsx");
    expect(wbSrc).toContain("min-h-9 flex-1 gap-1.5 px-2.5 text-xs sm:min-h-0 sm:h-7 sm:flex-none");

    const asgSrc = readClient("features/teacher/TeacherAssignmentsView.tsx");
    expect(asgSrc).toContain("min-h-9 px-2.5 text-xs sm:min-h-0 sm:h-7");
  });
});
