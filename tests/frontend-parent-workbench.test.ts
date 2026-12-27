import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SandboxProvider } from "../src/client/context/SandboxContext";
import { ParentOverviewView } from "../src/client/features/parent/ParentOverviewView";
import { ParentTimetableNoticesView } from "../src/client/features/parent/ParentTimetableNoticesView";
import {
  formatWeeklyReportSubtitlePeriod,
  ParentWeeklyReportView,
  resolveAutoWeeklyReportMode,
} from "../src/client/features/parent/ParentWeeklyReportView";
import {
  formatShortDay,
  normalizeParentTab,
  PARENT_COLD_START_QUICK_PROMPTS,
  ParentUnlinkedGuide,
} from "../src/client/features/parent/shared";
import { ParentWorkbench } from "../src/client/features/workspaces/ParentWorkbench";
import {
  createChildAsyncRequestGuard,
  getDayOfWeekFromDateKey,
  getWeekDateKeys,
  mergeTimetableSlotsWithOverrides,
  resolveParentTodayDateKey,
  scopeParentHubForChild,
} from "../src/client/lib/parent-hub";
import type { ParentWeeklyReportWithChecklist } from "../src/client/api";
import type {
  LinkedChildSummary,
  ParentChildHubResponse,
  StudentTimetableSlot,
  TimetableDateOverride,
  WorkspaceDashboardResponse,
} from "../src/shared/types";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("家长端工作台（ParentWorkbench）4 大核心场景与冷启动修复", () => {
  it("App.tsx 与 ParentWorkbench.tsx 对齐全部 4 个家长端导航入口与 textbooks 深链安全降级", () => {
    const appSrc = readClient("App.tsx");
    const wbSrc = readClient("features/workspaces/ParentWorkbench.tsx");

    const expectedTabs = ["overview", "weekly-report", "timetable", "messages"];
    for (const tab of expectedTabs) {
      expect(appSrc, `App.tsx 家长导航缺少入口: ${tab}`).toContain(`id: "${tab}"`);
    }

    expect(wbSrc).toContain('data-testid="parent-workbench"');
    expect(wbSrc).toContain('data-testid="parent-child-switcher"');
    expect(wbSrc).toContain('data-testid="parent-link-child-button"');
    expect(wbSrc).toContain("ParentOverviewView");
    expect(wbSrc).toContain("ParentWeeklyReportView");
    expect(wbSrc).toContain("ParentTimetableNoticesView");
    expect(wbSrc).toContain("ParentMessagesView");

    expect(normalizeParentTab("textbooks")).toEqual({
      tab: "overview",
      degradedFromTextbooks: true,
    });
    expect(normalizeParentTab("weekly-report")).toEqual({
      tab: "weekly-report",
      degradedFromTextbooks: false,
    });
    expect(normalizeParentTab("timetable")).toEqual({
      tab: "timetable",
      degradedFromTextbooks: false,
    });
    expect(normalizeParentTab("messages")).toEqual({
      tab: "messages",
      degradedFromTextbooks: false,
    });
  });

  it("未绑定孩子的冷启动态下 ParentWorkbench 与 ParentUnlinkedGuide 不再挂载页底 InlineContextualAgentBar，并向全局个人助手注册冷启动建议", () => {
    const coldStartWorkspace = {
      role: "parent",
      currentUser: {
        id: "u_parent_cold",
        role: "parent",
        displayName: "测试家长",
        displayNameEn: "Test Parent",
        email: "parent@example.test",
      },
      school: {
        id: "sch_01",
        name: "三元示范学校",
        nameEn: "TriEdu Demo School",
      },
      linkedChildren: [],
      childSummary: undefined,
    } as unknown as WorkspaceDashboardResponse;

    const html = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(ParentWorkbench, {
          workspace: coldStartWorkspace,
          activeTab: "overview",
          onSelectTab: () => {},
        }),
      }),
    );

    expect(html).toContain('data-testid="parent-workbench"');
    expect(html).toContain('data-parent-unlinked-guide="true"');
    expect(html).not.toContain('data-inline-contextual-ai="true"');
    expect(html).toContain("输入关联码绑定孩子");
    expect(PARENT_COLD_START_QUICK_PROMPTS.length).toBeGreaterThanOrEqual(2);

    const wbSrc = readClient("features/workspaces/ParentWorkbench.tsx");
    expect(wbSrc).toContain("useRegisterAssistantContext");
    expect(wbSrc).toContain("PARENT_COLD_START_QUICK_PROMPTS");

    const guideHtml = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: true,
        onUpgradeToAuth: () => {},
        children: createElement(ParentUnlinkedGuide, {
          parentName: "沙盒家长",
          schoolName: "三元示范学校",
          onOpenLinkDialog: () => {},
        }),
      }),
    );
    expect(guideHtml).not.toContain('data-inline-contextual-ai="true"');
    expect(guideHtml).toContain("输入关联码绑定孩子");
  });

  it("家长端坚持低焦虑正向文案、鼓励互动（小红花/鼓掌/便签）与 SANDBOX_READ_ONLY 写操作守卫", () => {
    const overviewSrc = readClient("features/parent/ParentOverviewView.tsx");
    const weeklySrc = readClient("features/parent/ParentWeeklyReportView.tsx");
    const timetableSrc = readClient("features/parent/ParentTimetableNoticesView.tsx");
    const messagesSrc = readClient("features/parent/ParentMessagesView.tsx");
    const sharedSrc = readClient("features/parent/shared.tsx");

    expect(overviewSrc).toContain('data-parent-view="overview"');
    expect(overviewSrc).not.toContain("<InlineContextualAgentBar");
    expect(overviewSrc).toContain("sendParentEncouragement");
    expect(overviewSrc).toContain("小红花");
    expect(overviewSrc).toContain("鼓掌");
    expect(overviewSrc).toContain("写便签");

    expect(weeklySrc).toContain('data-parent-view="weekly-report"');
    expect(timetableSrc).toContain('data-parent-view="timetable"');
    expect(messagesSrc).toContain('data-parent-view="messages"');

    // 低焦虑原则：家长端概览与冷启动页不展示高压排名词汇
    expect(overviewSrc).not.toContain("班级倒数");
    expect(overviewSrc).not.toContain("排名下滑");
    expect(sharedSrc).toContain("低焦虑");
    expect(sharedSrc).toContain("SANDBOX_READ_ONLY");
    expect(sharedSrc).toContain("guardWrite");
  });
});

function createMockChild(id: string, name: string, className: string): LinkedChildSummary {
  return {
    studentId: id,
    displayName: name,
    displayNameEn: name,
    relationship: "mother",
    className,
    classNameEn: className,
    attendanceRate: 0.98,
    completedAssignments: 8,
    totalAssignments: 10,
    averageScore: 92,
  };
}

function createMockHub(
  studentId: string,
  displayName: string,
  todayDateKey: string,
  overrides: Partial<ParentChildHubResponse> = {},
): ParentChildHubResponse {
  return {
    child: {
      studentId,
      displayName,
      displayNameEn: displayName,
      relationship: "mother",
      className: "初二(1)班",
      classNameEn: "Grade 8 Class 1",
    },
    enrolledClasses: [],
    attendanceSummary: {
      total: 10,
      present: 10,
      late: 0,
      absent: 0,
      excused: 0,
      rate: 1,
    },
    attendanceRecords: [],
    assignmentSummary: {
      total: 10,
      completed: 9,
      graded: 8,
      pending: 1,
      averageScore: null,
    },
    assignments: [],
    mistakesSummary: {
      total: 4,
      mastered: 3,
      reviewing: 1,
      unmastered: 0,
      masteryRate: 0.75,
      bySubject: [],
    },
    timetable: [],
    timetableOverrides: [],
    announcements: [],
    classroomHighlights: {
      weeklyPraiseCount: 0,
      todayPraiseCount: 0,
      totalFlowerCount: 0,
      items: [],
    },
    timeline: [],
    todayDateKey,
    ...overrides,
  };
}

describe("Wave 50C：多子女慢网乱序响应丢弃与严格状态零泄漏隔离", () => {
  it("ParentWorkbench 使用 requestSeqRef、activeStudentIdRef 与 key={activeChild.studentId} 严格隔离 4 大子视图", () => {
    const wbSrc = readClient("features/workspaces/ParentWorkbench.tsx");
    expect(wbSrc).toContain("requestSeqRef");
    expect(wbSrc).toContain("activeStudentIdRef");
    expect(wbSrc).toContain(
      "seq !== requestSeqRef.current || studentId !== activeStudentIdRef.current",
    );
    expect(wbSrc).toContain("scopeParentHubForChild");

    const keyMatches = wbSrc.match(/key=\{activeChild\.studentId\}/g) ?? [];
    expect(keyMatches.length).toBeGreaterThanOrEqual(4);
  });

  it("慢网乱序场景下：子女 A 晚到响应被丢弃，来回切换 A -> B -> A 状态零串台不卡死", async () => {
    const guard = createChildAsyncRequestGuard();
    const appliedLog: Array<{ studentId: string; payload: string }> = [];
    let currentViewState: { studentId: string; payload: string } | null = null;

    let resolveChildA!: (v: string) => void;
    let resolveChildB!: (v: string) => void;
    let resolveChildASecond!: (v: string) => void;

    const childAPromise = new Promise<string>((r) => {
      resolveChildA = r;
    });
    const childBPromise = new Promise<string>((r) => {
      resolveChildB = r;
    });
    const childASecondPromise = new Promise<string>((r) => {
      resolveChildASecond = r;
    });

    const runLoad = async (studentId: string, fetcher: Promise<string>) => {
      // 切换瞬间先清空旧子女展示
      currentViewState = null;
      const req = guard.begin(studentId);
      const payload = await fetcher;
      if (!req.isCurrent()) {
        return false;
      }
      currentViewState = { studentId, payload };
      appliedLog.push(currentViewState);
      return true;
    };

    // 1. 发起子女 A 请求（慢网未返回），随即切换到子女 B
    const loadA1 = runLoad("stu_a", childAPromise);
    const loadB = runLoad("stu_b", childBPromise);

    // 2. 子女 B 先返回并写入状态
    resolveChildB("hub-child-b");
    expect(await loadB).toBe(true);
    expect(currentViewState).toEqual({ studentId: "stu_b", payload: "hub-child-b" });

    // 3. 子女 A 的旧请求晚到，必须被严格丢弃，绝不覆盖子女 B
    resolveChildA("stale-hub-child-a");
    expect(await loadA1).toBe(false);
    expect(currentViewState).toEqual({ studentId: "stu_b", payload: "hub-child-b" });

    // 4. 再次切回子女 A，能够正常刷新而不卡死
    const loadA2 = runLoad("stu_a", childASecondPromise);
    expect(currentViewState).toBeNull();
    resolveChildASecond("fresh-hub-child-a");
    expect(await loadA2).toBe(true);
    expect(currentViewState).toEqual({ studentId: "stu_a", payload: "fresh-hub-child-a" });

    expect(appliedLog).toEqual([
      { studentId: "stu_b", payload: "hub-child-b" },
      { studentId: "stu_a", payload: "fresh-hub-child-a" },
    ]);
  });

  it("scopeParentHubForChild 与子视图在收到错配子女 hub 时实现零泄漏隔离", () => {
    const childA = createMockChild("stu_a", "林小满", "初二(1)班");
    const childB = createMockChild("stu_b", "林小夏", "初一(3)班");
    const hubA = createMockHub("stu_a", "林小满", "2026-12-23", {
      announcements: [
        {
          id: "ann_a_only",
          classId: "cls_a",
          audience: "parents",
          titleZh: "仅属于林小满的班级机密通知",
          titleEn: "Child A Secret Notice",
          bodyZh: "请林小满家长查收实验服尺码表",
          bodyEn: "Size chart for Child A",
          priority: "important",
          isPinned: true,
          authorName: "张老师",
          authorNameEn: "Teacher Zhang",
          publishedAt: "2026-12-23T08:00:00Z",
          acknowledgedByMe: false,
        },
      ],
      classroomHighlights: {
        weeklyPraiseCount: 3,
        todayPraiseCount: 1,
        totalFlowerCount: 2,
        items: [
          {
            id: "hl_a_only",
            classId: "cls_a",
            className: "初二(1)班",
            classNameEn: "Grade 8 Class 1",
            subject: "物理",
            teacherName: "陈老师",
            teacherNameEn: "Teacher Chen",
            labelZh: "林小满专属物理实验之星",
            labelEn: "Physics Star",
            delta: 2,
            comment: "仅属于林小满的课堂表扬内容",
            createdAt: "2026-12-23T09:00:00Z",
            encouragement: {
              flowerCount: 1,
              clapCount: 0,
              heartCount: 0,
              totalCount: 1,
              myReactions: {},
              recentNotes: [],
            },
          },
        ],
      },
    });

    expect(scopeParentHubForChild(hubA, childA.studentId)).toBe(hubA);
    expect(scopeParentHubForChild(hubA, childB.studentId)).toBeNull();
    expect(scopeParentHubForChild(hubA, "")).toBeNull();

    // 即使上层误传了子女 A 的 hub 给子女 B 的子视图，渲染结果也绝不泄漏子女 A 数据
    const overviewHtmlForB = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(ParentOverviewView, {
          workspace: null,
          activeChild: childB,
          hub: hubA,
          onNavigateTab: () => {},
        }),
      }),
    );
    expect(overviewHtmlForB).toContain("林小夏");
    expect(overviewHtmlForB).not.toContain("林小满专属物理实验之星");
    expect(overviewHtmlForB).not.toContain("仅属于林小满的课堂表扬内容");

    const timetableHtmlForB = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(ParentTimetableNoticesView, {
          activeChild: childB,
          hub: hubA,
          leaveRequests: [],
        }),
      }),
    );
    expect(timetableHtmlForB).toContain("林小夏");
    expect(timetableHtmlForB).not.toContain("仅属于林小满的班级机密通知");
  });
});

describe("Wave 50C：UTC-8 / UTC+0 / UTC+8 跨时区课表调代课匹配与请假默认日期统一", () => {
  it("ParentTimetableNoticesView 移除本地 todayIsoDate / new Date()，统一复用 resolveParentTodayDateKey 与 getWeekDateKeys", () => {
    const src = readClient("features/parent/ParentTimetableNoticesView.tsx");
    expect(src).not.toContain("todayIsoDate");
    expect(src).not.toContain("new Date(");
    expect(src).toContain("resolveParentTodayDateKey");
    expect(src).toContain("getWeekDateKeys");
    expect(src).toContain("mergeTimetableSlotsWithOverrides");
    expect(src).toContain("startDateDirty");
    expect(src).toContain("endDateDirty");
  });

  it("getWeekDateKeys 支持 YYYY-MM-DD 日期键且保持 Date 与无参向后兼容", () => {
    // 周日边界（2026-12-27 为周日，所在周为 12-21 ~ 12-27）
    expect(getWeekDateKeys("2026-12-27")).toEqual({
      Mon: "2026-12-21",
      Tue: "2026-12-22",
      Wed: "2026-12-23",
      Thu: "2026-12-24",
      Fri: "2026-12-25",
      Sat: "2026-12-26",
      Sun: "2026-12-27",
    });

    // 周一边界（2026-12-28 为周一，跨年周为 2026-12-28 ~ 2027-01-03）
    expect(getWeekDateKeys("2026-12-28")).toEqual({
      Mon: "2026-12-28",
      Tue: "2026-12-29",
      Wed: "2026-12-30",
      Thu: "2026-12-31",
      Fri: "2027-01-01",
      Sat: "2027-01-02",
      Sun: "2027-01-03",
    });

    // 夏令时切换日（2026-03-08）依然精确无漂移
    expect(getWeekDateKeys("2026-03-08").Mon).toBe("2026-03-02");
    expect(getWeekDateKeys("2026-03-08").Sun).toBe("2026-03-08");

    // Date 与无参调用保持兼容
    const fromDate = getWeekDateKeys(new Date(2026, 11, 23, 12, 0, 0));
    expect(fromDate.Mon).toBe("2026-12-21");
    expect(fromDate.Wed).toBe("2026-12-23");
    expect(getWeekDateKeys().Mon).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("在 UTC-8 / UTC+0 / UTC+8 跨日边界下，请假默认日期与周课表调代课匹配完全一致", () => {
    // 服务端校历时区（Asia/Shanghai, UTC+8）已进入 2026-12-23（周三）
    const serverTodayDateKey = "2026-12-23";
    // 分别模拟浏览器本地时钟在 UTC-8（仍是 12-22 18:00）、UTC+0（12-23 02:00）、UTC+8（12-23 10:00）
    const simulatedClientClocks = [
      { label: "UTC-8", now: new Date("2026-12-22T18:00:00Z") },
      { label: "UTC+0", now: new Date("2026-12-23T02:00:00Z") },
      { label: "UTC+8", now: new Date("2026-12-23T10:00:00Z") },
    ];

    const baseWedSlots: StudentTimetableSlot[] = [
      {
        id: "slot_wed_1",
        classId: "cls_01",
        className: "初二(1)班",
        classNameEn: "Grade 8 Class 1",
        teacherUserId: "t_orig",
        teacherName: "王老师",
        dayOfWeek: "Wed",
        periodLabel: "第 1 节",
        startTime: "08:00",
        endTime: "08:45",
        subject: "数学",
        room: "201",
        note: "",
        createdAt: "2026-09-01T00:00:00Z",
        updatedAt: "2026-09-01T00:00:00Z",
      },
    ];

    const overrides: TimetableDateOverride[] = [
      {
        id: "ovr_wed_1",
        schoolId: "sch_01",
        classId: "cls_01",
        baseSlotId: "slot_wed_1",
        overrideDate: "2026-12-23",
        overrideType: "substitute",
        teacherUserId: "t_sub",
        teacherName: "李代课老师",
        periodLabel: "第 1 节",
        startTime: "08:00",
        endTime: "08:45",
        subject: "数学（代课）",
        room: "205",
        reason: "王老师外出教研",
        createdBy: "t_admin",
        createdAt: "2026-12-22T00:00:00Z",
        updatedAt: "2026-12-22T00:00:00Z",
      },
    ];

    for (const clock of simulatedClientClocks) {
      const resolvedToday = resolveParentTodayDateKey(serverTodayDateKey, clock.now);
      expect(resolvedToday, `${clock.label} 应以服务端 todayDateKey 为基准`).toBe("2026-12-23");
      expect(getDayOfWeekFromDateKey(resolvedToday, clock.now)).toBe("Wed");

      const weekKeys = getWeekDateKeys(resolvedToday);
      expect(weekKeys.Wed).toBe("2026-12-23");

      const mergedWed = mergeTimetableSlotsWithOverrides(baseWedSlots, overrides, weekKeys.Wed);
      expect(mergedWed).toHaveLength(1);
      expect(mergedWed[0].overrideType).toBe("substitute");
      expect(mergedWed[0].overrideTeacherName).toBe("李代课老师");
      expect(mergedWed[0].room).toBe("205");
    }

    // 验证 ParentTimetableNoticesView 渲染结果直接消费 hub.todayDateKey 与 timetableOverrides
    const child = createMockChild("stu_tz", "周明远", "初二(1)班");
    const hub = createMockHub("stu_tz", "周明远", serverTodayDateKey, {
      timetable: baseWedSlots,
      timetableOverrides: overrides,
    });

    const html = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(ParentTimetableNoticesView, {
          activeChild: child,
          hub,
          leaveRequests: [],
        }),
      }),
    );

    expect(html).toContain('data-today-date-key="2026-12-23"');
    expect(html).toContain('data-date-key="2026-12-23"');
    expect(html).toContain('data-is-today="true"');
    expect(html).toContain("李代课老师");
    expect(html).toContain("SUB");
  });
});

describe("Wave 50C：周报趋势空态引导、同日结束日期去重与跨子女会话重置", () => {
  it("formatShortDay 与 formatWeeklyReportSubtitlePeriod 正确处理同日去重与负时区日期键", () => {
    expect(formatShortDay("2026-12-23")).toBe("2026-12-23");
    // 生成日期与统计结束日期同日：严禁重复拼接 2026-12-23
    expect(formatWeeklyReportSubtitlePeriod("2026-12-17", "2026-12-23", "2026-12-23")).toBe(
      "2026-12-17 ~ 2026-12-23",
    );
    // 生成日期晚于统计结束日期：清晰标明「生成于」
    expect(formatWeeklyReportSubtitlePeriod("2026-12-17", "2026-12-23", "2026-12-24")).toBe(
      "2026-12-17 ~ 2026-12-23 · 生成于 2026-12-24",
    );
    // 起止同日：去重为单日
    expect(formatWeeklyReportSubtitlePeriod("2026-12-23", "2026-12-23", "2026-12-23")).toBe(
      "2026-12-23",
    );
  });

  it("单期周报且无历史对比时展示清晰趋势空态引导（指向可见「生成新一期周报」按钮）且副标题同日去重", () => {
    const child = createMockChild("stu_rep", "林小满", "初二(1)班");
    const singleReport: ParentWeeklyReportWithChecklist = {
      id: "rep_01",
      studentUserId: "stu_rep",
      parentUserId: "u_parent",
      locale: "zh-CN",
      weekStart: "2026-12-17",
      weekEnd: "2026-12-23",
      title: "林小满第 16 周成长周报",
      summary: "本周节奏稳定，课堂参与积极。",
      highlights: ["数学课主动上台讲解"],
      weakPoints: [],
      studyHabits: ["每日睡前 15 分钟阅读"],
      parentTips: ["多肯定孩子的自主规划"],
      metricsSnapshot: {
        attendanceRate: 1,
        presentCount: 5,
        lateCount: 0,
        absentCount: 0,
        excusedCount: 0,
        averageScore: null,
        completedAssignments: 8,
        totalAssignments: 8,
        gradedAssignments: 8,
        totalMistakes: 2,
        masteredMistakes: 2,
        reviewingMistakes: 0,
        unmasteredMistakes: 0,
      },
      aiProvider: null,
      aiModel: null,
      usedFallback: false,
      createdAt: "2026-12-23",
      checklistState: [],
    };

    const html = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(ParentWeeklyReportView, {
          activeChild: child,
          reports: [singleReport],
        }),
      }),
    );

    expect(html).toContain('data-testid="weekly-report-trend-empty"');
    expect(html).toContain("生成新一期周报");
    expect(html).not.toContain("点击上方「上周」");
    expect(html).toContain("2026-12-17 ~ 2026-12-23");
    expect(html).not.toContain("2026-12-23 · 2026-12-23");
  });

  it("ParentWeeklyReportView 与 ParentMessagesView 在切换子女时重置选中周报、教师会话与草稿", () => {
    const weeklySrc = readClient("features/parent/ParentWeeklyReportView.tsx");
    const messagesSrc = readClient("features/parent/ParentMessagesView.tsx");

    expect(weeklySrc).toContain("setSelectedReportId(null)");
    expect(weeklySrc).toContain("[activeChild.studentId]");

    expect(messagesSrc).toContain("threadReqSeqRef");
    expect(messagesSrc).toContain("setSelectedTeacherId(null)");
    expect(messagesSrc).toContain('setDraft("")');
    expect(messagesSrc).toContain("[activeChild.studentId]");
  });

  it("Wave 53D：ParentWeeklyReportView 展示自动成长周报状态条（周五/周日/关闭）并保留手动生成入口", () => {
    expect(resolveAutoWeeklyReportMode(null, false)).toBe("friday");
    expect(resolveAutoWeeklyReportMode(null, true)).toBe("off");
    expect(resolveAutoWeeklyReportMode({ enabled: false, cronExpr: "0 19 * * 5" }, true)).toBe("off");
    expect(resolveAutoWeeklyReportMode({ enabled: true, cronExpr: "0 19 * * 5" }, true)).toBe("friday");
    expect(resolveAutoWeeklyReportMode({ enabled: true, cronExpr: "0 19 * * 0" }, true)).toBe("sunday");

    const child = createMockChild("stu_auto", "林小满", "初二(1)班");
    const emptyHtml = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(ParentWeeklyReportView, {
          activeChild: child,
          reports: [],
        }),
      }),
    );

    expect(emptyHtml).toContain('data-testid="weekly-report-auto-schedule-bar"');
    expect(emptyHtml).toContain('data-testid="weekly-report-auto-friday"');
    expect(emptyHtml).toContain('data-testid="weekly-report-auto-sunday"');
    expect(emptyHtml).toContain('data-testid="weekly-report-auto-off"');
    expect(emptyHtml).toContain("每周五 19:00");
    expect(emptyHtml).toContain("每周日 19:00");
    expect(emptyHtml).toContain("生成本周成长周报");
  });
});
