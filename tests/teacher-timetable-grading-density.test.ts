import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { build24HourTimeOptions } from "../src/client/components/teacher/AttendanceTimetablePanel";
import { en } from "../src/client/i18n/dictionaries/en";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";

function readClientFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

describe("Wave 22 Track D — 教师端全宽五日课表抽屉排课、批改快捷键与首屏密度治理", () => {
  it("将周课表重构为全宽五日网格与右侧排课抽屉，并在关闭抽屉时清空 editingSlotId", () => {
    const src = readClientFile("src/client/components/teacher/AttendanceTimetablePanel.tsx");

    // 移除课表视图中常驻左侧三栏排课布局，释放全宽给周课表
    const timetableSectionIdx = src.indexOf('{mode === "timetable" && (');
    expect(timetableSectionIdx).toBeGreaterThan(-1);
    const timetableSrc = src.slice(timetableSectionIdx);
    expect(timetableSrc).not.toContain("xl:grid-cols-3");
    expect(timetableSrc).not.toContain("xl:col-span-2");

    // 工具栏新增「+ 添加课表时段」抽屉入口
    expect(src).toContain('data-testid="timetable-add-slot-btn"');
    expect(src).toContain("onClick={openNewSlotDrawer}");

    // 使用右侧滑出 Dialog(variant="drawer") 承载排课表单，天然支持 Esc 与遮罩关闭
    expect(src).toContain("open={slotDrawerOpen}");
    expect(src).toContain("onClose={closeSlotDrawer}");
    expect(src).toContain('variant="drawer"');
    expect(src).toContain('data-testid="timetable-slot-drawer-form"');
    expect(src).toContain('data-testid="timetable-drawer-close-btn"');

    // 关闭抽屉时重置表单并清空 editingSlotId
    const closeFnMatch = src.match(/function closeSlotDrawer\(\) \{[\s\S]*?\n {2}\}/);
    expect(closeFnMatch).not.toBeNull();
    expect(closeFnMatch?.[0]).toContain("setSlotDrawerOpen(false)");
    expect(closeFnMatch?.[0]).toContain("resetSlotForm()");
    expect(src).toContain("setEditingSlotId(null)");

    // 点击已有课程编辑与点击空白格均打开抽屉
    const startEditMatch = src.match(/function startEditSlot\([\s\S]*?\n {2}\}/);
    expect(startEditMatch?.[0]).toContain("setSlotDrawerOpen(true)");

    // 默认五日全宽自适应无右溢，开启周末 7 列模式提供横向滚动与提示
    expect(src).toContain('data-testid="weekly-timetable-grid"');
    expect(src).toContain("table-fixed");
    expect(src).toContain('showWeekend ? "min-w-[960px]" : "min-w-[640px] md:min-w-0"');
    expect(src).toContain('data-testid="timetable-weekend-scroll-hint"');
  });

  it("提供 24 小时制 HH:mm 步进选择器并完全移除原生 input type=time", () => {
    // 5 分钟步进覆盖 00:00 ~ 23:55 共 288 项，无 AM/PM
    const defaultOptions = build24HourTimeOptions(5);
    expect(defaultOptions).toHaveLength(288);
    expect(defaultOptions[0]).toBe("00:00");
    expect(defaultOptions).toContain("08:30");
    expect(defaultOptions).toContain("14:45");
    expect(defaultOptions[defaultOptions.length - 1]).toBe("23:55");
    expect(defaultOptions.every((item) => /^\d{2}:\d{2}$/.test(item))).toBe(true);
    expect(defaultOptions.some((item) => /AM|PM/i.test(item))).toBe(false);

    // 兼容非 5 分钟步进的历史时段值并按时间顺序插入
    const withCustom = build24HourTimeOptions(5, "08:12");
    expect(withCustom).toContain("08:12");
    expect(withCustom.indexOf("08:12")).toBe(withCustom.indexOf("08:10") + 1);

    // 排课抽屉与临时调代课弹窗均不再使用原生 type="time"
    const src = readClientFile("src/client/components/teacher/AttendanceTimetablePanel.tsx");
    expect(src).not.toContain('type="time"');
    expect(src).toContain('testId="timetable-start-time-select"');
    expect(src).toContain('testId="timetable-end-time-select"');
    expect(src).toContain('testId="override-start-time-select"');
    expect(src).toContain('testId="override-end-time-select"');
  });

  it("课程卡片操作栏使用 whitespace-nowrap shrink-0 短标签并保留完整语义 title 与 aria-label", () => {
    const src = readClientFile("src/client/components/teacher/AttendanceTimetablePanel.tsx");

    expect(src).toContain('data-testid="timetable-card-actions"');
    expect(src).toContain("ttQuickAttendanceShort");
    expect(src).toContain("ttQuickLessonPrepShort");
    expect(src).toContain("ttQuickOverrideShort");
    expect(src).toContain("title={t.classroomOps.ttQuickAttendance}");
    expect(src).toContain("aria-label={t.classroomOps.ttQuickAttendance}");
    expect(src).toContain("title={t.classroomOps.ttQuickLessonPrep}");
    expect(src).toContain("aria-label={t.classroomOps.ttQuickLessonPrep}");
    expect(src).toContain("title={t.classroomOps.ttQuickOverride}");
    expect(src).toContain("aria-label={t.classroomOps.ttQuickOverride}");
    expect(src).toContain("shrink-0 items-center gap-0.5 whitespace-nowrap");

    // 中英文短标签与完整语义校验
    expect(zhCN.classroomOps.ttQuickAttendanceShort).toBe("考勤");
    expect(zhCN.classroomOps.ttQuickLessonPrepShort).toBe("教案");
    expect(zhCN.classroomOps.ttQuickOverrideShort).toBe("调代");
    expect(zhCN.classroomOps.ttQuickAttendance).toBe("本节考勤");
    expect(en.classroomOps.ttQuickAttendanceShort).toBe("Attend");
    expect(en.classroomOps.ttQuickLessonPrepShort).toBe("Plan");
    expect(en.classroomOps.ttQuickOverrideShort).toBe("Sub");
  });

  it("清理作业批改底栏重复的 ⌘/Ctrl+Enter 快捷键并补齐已交/已批进度角标前缀", () => {
    const agSrc = readClientFile("src/client/components/teacher/AssignmentsGradingPanel.tsx");

    // grading-shortcut-hints 区块内不再重复出现 ⌘/Ctrl+Enter
    const hintMatch = agSrc.match(
      /data-testid="grading-shortcut-hints"[\s\S]*?<\/span>\s*<\/div>/,
    );
    expect(hintMatch).not.toBeNull();
    expect(hintMatch?.[0]).toContain("J/K");
    expect(hintMatch?.[0]).not.toContain("⌘/Ctrl+Enter");

    // ⌘/Ctrl+Enter 仅保留在「保存并下一位」按钮内
    const occurrences = agSrc.match(/⌘\/Ctrl\+Enter/g) ?? [];
    expect(occurrences).toHaveLength(1);

    // 国际化词条统一为 ⌘/Ctrl+Enter，不再混写 Cmd/Ctrl+Enter
    expect(zhCN.teacher.subShortcutHint).toContain("⌘/Ctrl+Enter");
    expect(zhCN.teacher.subShortcutHint).not.toContain("Cmd/Ctrl+Enter");
    expect(en.teacher.subShortcutHint).toContain("⌘/Ctrl+Enter");
    expect(en.teacher.subShortcutHint).not.toContain("Cmd/Ctrl+Enter");

    // 作业卡片与批改队列角标补齐语义前缀
    expect(agSrc).toContain('data-testid="assignment-card-submitted-badge"');
    expect(agSrc).toContain("{t.teacher.asgSubmittedPrefix}");
    expect(agSrc).toContain('data-testid="grading-queue-progress-badge"');
    expect(agSrc).toContain("{t.teacher.subGradedPrefix}");
    expect(zhCN.teacher.asgSubmittedPrefix).toBe("已交");
    expect(zhCN.teacher.subGradedPrefix).toBe("已批");
    expect(en.teacher.asgSubmittedPrefix).toBe("Submitted");
    expect(en.teacher.subGradedPrefix).toBe("Graded");
  });

  it("班级花名册页在存在活跃班级时默认收起建班表单并提供切换按钮，无活跃班级时自动展开", () => {
    const wsSrc = readClientFile("src/client/views/TeacherWorkspace.tsx");

    expect(wsSrc).toContain(
      "const [createClassExpanded, setCreateClassExpanded] = useState(\n    () => dashboard.classes.length === 0,\n  );",
    );
    expect(wsSrc).toContain("const hasActiveClasses = dashboard.classes.length > 0;");
    expect(wsSrc).toContain("const showCreateClassForm = createClassExpanded || !hasActiveClasses;");
    expect(wsSrc).toContain('data-testid="create-class-form-panel"');
    expect(wsSrc).toContain('data-testid="toggle-create-class-btn"');
    expect(wsSrc).toContain("aria-expanded={showCreateClassForm}");
  });

  it("为教师端网格与弹性子容器补齐 min-w-0 以防止 390px 移动端横向溢出", () => {
    const msgSrc = readClientFile("src/client/components/teacher/TeacherMessagesPanel.tsx");
    expect(msgSrc).toContain('data-testid="teacher-messages-roster-pane"');
    expect(msgSrc).toContain("k12-card-surface min-w-0 rounded-2xl p-4 lg:col-span-4");
    expect(msgSrc).toContain('data-testid="teacher-messages-thread-pane"');
    expect(msgSrc).toContain("k12-card-surface flex min-h-[480px] max-h-[680px] min-w-0 flex-col rounded-2xl lg:col-span-8");
    expect(msgSrc).toContain('<div className="flex min-w-0 items-center gap-2">');

    const annSrc = readClientFile("src/client/components/teacher/AnnouncementsPanel.tsx");
    const annMinW0Sections = annSrc.match(
      /<section className="min-w-0 rounded-2xl border border-\[var\(--surface-border\)\] bg-\[var\(--surface-card\)\] p-5 shadow-2xs">/g,
    );
    expect(annMinW0Sections?.length ?? 0).toBeGreaterThanOrEqual(2);

    const agSrc = readClientFile("src/client/components/teacher/AssignmentsGradingPanel.tsx");
    expect(agSrc).toContain(
      '<aside className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 shadow-2xs lg:col-span-4">',
    );
    expect(agSrc).toContain(
      '<section className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] shadow-2xs lg:col-span-8">',
    );

    const wsSrc = readClientFile("src/client/views/TeacherWorkspace.tsx");
    expect(wsSrc).toContain("min-w-0 space-y-2.5 rounded-xl border p-4");
  });
});
