import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { getRosterTierGroupBadgeClassName } from "../src/client/features/teacher/TeacherClassesView";
import { indexCardRecipe, type IndexCardParams } from "../src/client/lib/ink/recipes/index-card-ink";

const ROOT = resolve(__dirname, "..");

function readClientFile(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

function runIndexCardGrow(
  w: number,
  h: number,
  params: IndexCardParams,
): [number, number, number, number] {
  let grown: [number, number, number, number] = [0, 0, w, h];
  const fakeRng = {
    gauss: () => 0,
    range: () => 0,
    next: () => 0.5,
  };
  const fakeInk = {
    seed: 12345,
    layer: (_name: string, fn: () => void) => fn(),
    next: () => fakeRng,
    raw: () => {},
    grow: (box: [number, number, number, number]) => {
      grown = box;
    },
  };
  indexCardRecipe.draw(
    fakeInk as unknown as Parameters<typeof indexCardRecipe.draw>[0],
    { w, h },
    params,
    { dir: "ltr" } as unknown as Parameters<typeof indexCardRecipe.draw>[3],
  );
  return grown;
}

describe("第 9 轮移动端与暗色模式 UX 修复回归验证", () => {
  it("【P0】CommandPalette 使用独立高层级不透明纸面面板与明确遮罩层", () => {
    const dialogSrc = readClientFile("src/client/components/ui/dialog.tsx");
    const commandSrc = readClientFile("src/client/components/ui/command.tsx");
    const paletteSrc = readClientFile("src/client/features/shell/ShellCommandPalette.tsx");

    expect(dialogSrc).toContain("overlayClassName?: string");
    expect(dialogSrc).toContain("relative z-10");
    expect(dialogSrc).toContain("border border-line/80 bg-paper");

    expect(commandSrc).toContain('stock = "paper"');
    expect(commandSrc).toContain('edge = "cut"');
    expect(commandSrc).toContain("tape = false");
    expect(commandSrc).toContain("tilt = false");
    expect(commandSrc).toContain('rules="none"');
    expect(commandSrc).toContain("z-[1050]");
    expect(commandSrc).toContain("dark:bg-black/80");
    expect(commandSrc).not.toContain("backdrop-blur");
    expect(commandSrc).toContain("max-sm:data-[state=open]:slide-in-from-bottom-0");

    expect(paletteSrc).toContain('edge="cut"');
    expect(paletteSrc).toContain("tilt={false}");
  });

  it("【P0】indexCardRecipe 无突出装饰时不再向 card 外扩 26px，且 AppShell main 启用 overflow-x-clip", () => {
    const plainBounds = runIndexCardGrow(358, 120, {
      hole: true,
      flag: "none",
      stack: 0,
    });
    expect(plainBounds).toEqual([0, 0, 358, 120]);

    const flaggedBounds = runIndexCardGrow(358, 120, {
      hole: true,
      flag: "tomato",
      stack: 0,
    });
    expect(flaggedBounds[0]).toBeLessThan(0);
    expect(flaggedBounds[2]).toBeGreaterThan(358);

    const appShellSrc = readClientFile("src/client/features/shell/AppShell.tsx");
    const mainBlock = appShellSrc.match(/<main[\s\S]{0,600}data-testid="app-shell-main"[\s\S]{0,600}>/)?.[0] ?? "";
    expect(mainBlock.match(/overflow-x-clip/g)?.length).toBe(2);
  });

  it("【P0】工作台核心视图移除穿透文字的横线/网格底纹，并收紧移动端空白与装订留白", () => {
    const overviewSrc = readClientFile("src/client/features/teacher/TeacherOverviewView.tsx");
    expect(overviewSrc).toContain('seed="teacher-desk-header"');
    expect(overviewSrc).not.toContain('rules="ruled" seed="teacher-desk-header"');
    expect(overviewSrc).not.toContain('rules="ruled" seed="ov-recent-assignments"');
    expect(overviewSrc).not.toContain("min-h-56");

    const lessonPrepSrc = readClientFile("src/client/features/teacher/TeacherLessonPrepView.tsx");
    expect(lessonPrepSrc).toContain('seed="lesson-prep-notebook"');
    expect(lessonPrepSrc).toContain('rules="none"');
    expect(lessonPrepSrc).toContain("max-sm:px-4 max-sm:[&>svg[data-ink=notebook]]:hidden");

    const assignmentsSrc = readClientFile("src/client/features/teacher/TeacherAssignmentsView.tsx");
    expect(assignmentsSrc).toContain('rules="none" seed="assignments-dir-paper"');
    expect(assignmentsSrc).not.toContain('rules="ruled" seed="assignments-dir-paper"');

    const classesSrc = readClientFile("src/client/features/teacher/TeacherClassesView.tsx");
    expect(classesSrc).toContain('rules="none" seed="classes-header-sheet"');
    expect(classesSrc).not.toContain('rules="ruled" seed="classes-header-sheet"');

    const teacherMsgSrc = readClientFile("src/client/features/teacher/TeacherMessagesView.tsx");
    expect(teacherMsgSrc).toContain('stock="index-card" rules="none" seed="msg-contacts-dir"');
    expect(teacherMsgSrc).toContain('stock="paper" rules="none" seed="msg-letter-pane"');
    expect(teacherMsgSrc).toContain('stock="paper" rules="none" seed="ann-board-paper"');

    const studentSchedSrc = readClientFile("src/client/features/student/StudentScheduleNoticesView.tsx");
    expect(studentSchedSrc).toContain('rules="none" seed="student-schedule-header"');
    expect(studentSchedSrc).toContain('stock="index-card" rules="none" seed="student-schedule-highlights"');
  });

  it("【P1】横向标签栏防裁切：学生/教师使用 ScrollCueContainer，家长信箱 3 页签采用移动端三列等宽网格", () => {
    const scrollCueFiles = [
      "src/client/features/student/StudentTextbooksView.tsx",
      "src/client/features/teacher/TeacherMessagesView.tsx",
    ];
    for (const file of scrollCueFiles) {
      const src = readClientFile(file);
      expect(src).toContain("ScrollCueContainer");
      expect(src).toContain('direction="horizontal"');
      expect(src).toContain('className="w-max max-w-none overflow-x-visible"');
    }

    const parentMsgSrc = readClientFile("src/client/features/parent/ParentMessagesView.tsx");
    expect(parentMsgSrc).toContain("grid w-full grid-cols-3");
    expect(parentMsgSrc).not.toContain("w-max");
  });

  it("【P1】班级花名册分层分组列使用语义化 12px Badge，明暗主题高对比度", () => {
    const sprintCls = getRosterTierGroupBadgeClassName("冲刺提高组");
    expect(sprintCls).toContain("text-xs");
    expect(sprintCls).toContain("text-ink-you");
    expect(sprintCls).toContain("bg-ink-you/10");
    expect(sprintCls).toContain("dark:text-ink-you");

    const baseCls = getRosterTierGroupBadgeClassName("基础巩固组");
    expect(baseCls).toContain("text-xs");
    expect(baseCls).toContain("text-orange-text");
    expect(baseCls).toContain("bg-orange-text/10");
    expect(baseCls).toContain("dark:text-orange-text");

    const expCls = getRosterTierGroupBadgeClassName("进阶拓展组");
    expect(expCls).toContain("text-xs");
    expect(expCls).toContain("text-check-ink");
    expect(expCls).toContain("bg-green/10");
    expect(expCls).toContain("dark:text-green");

    const defaultCls = getRosterTierGroupBadgeClassName("A组");
    expect(defaultCls).toContain("text-xs");
    expect(defaultCls).toContain("text-ink");
  });

  it("【A11y】SidebarInset 渲染为语义中性 div，避免与 AppShell app-shell-main 形成双层嵌套 main 地标", () => {
    const sidebarSrc = readClientFile("src/client/components/ui/sidebar.tsx");
    expect(sidebarSrc).toContain('function SidebarInset({ className, ...props }: React.ComponentProps<"div">)');
    expect(sidebarSrc).toMatch(/<div\s+data-slot="sidebar-inset"/);
    expect(sidebarSrc).not.toMatch(/<main\b/);

    const appShellSrc = readClientFile("src/client/features/shell/AppShell.tsx");
    const mainTagMatches = appShellSrc.match(/<main\b/g) ?? [];
    expect(mainTagMatches).toHaveLength(1);
    expect(appShellSrc).toContain('data-testid="app-shell-main"');
  });
});
