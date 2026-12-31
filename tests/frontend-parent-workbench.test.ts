import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockFetchParentChildHub,
  mockListParentWeeklyReports,
  mockFetchParentLeaveRequests,
  mockFetchParentThreads,
  mockFetchParentUnreadSummary,
  mockSendParentEncouragement,
  mockAcknowledgeAnnouncement,
  mockFetchParentThreadMessages,
  mockSendParentThreadMessageApi,
  mockListAgentWorkflowsApi,
  mockCreateAgentWorkflowApi,
  mockUpdateAgentWorkflowApi,
  mockToggleAgentWorkflowApi,
} = vi.hoisted(() => ({
  mockFetchParentChildHub: vi.fn(),
  mockListParentWeeklyReports: vi.fn(),
  mockFetchParentLeaveRequests: vi.fn(),
  mockFetchParentThreads: vi.fn(),
  mockFetchParentUnreadSummary: vi.fn(),
  mockSendParentEncouragement: vi.fn(),
  mockAcknowledgeAnnouncement: vi.fn(),
  mockFetchParentThreadMessages: vi.fn(),
  mockSendParentThreadMessageApi: vi.fn(),
  mockListAgentWorkflowsApi: vi.fn(),
  mockCreateAgentWorkflowApi: vi.fn(),
  mockUpdateAgentWorkflowApi: vi.fn(),
  mockToggleAgentWorkflowApi: vi.fn(),
}));

vi.mock("@/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/client/api")>();
  return {
    ...actual,
    fetchParentChildHub: (...args: unknown[]) => mockFetchParentChildHub(...args),
    listParentWeeklyReports: (...args: unknown[]) => mockListParentWeeklyReports(...args),
    fetchParentLeaveRequests: (...args: unknown[]) => mockFetchParentLeaveRequests(...args),
    fetchParentThreads: (...args: unknown[]) => mockFetchParentThreads(...args),
    fetchParentUnreadSummary: (...args: unknown[]) => mockFetchParentUnreadSummary(...args),
    sendParentEncouragement: (...args: unknown[]) => mockSendParentEncouragement(...args),
    acknowledgeAnnouncement: (...args: unknown[]) => mockAcknowledgeAnnouncement(...args),
    fetchParentThreadMessages: (...args: unknown[]) => mockFetchParentThreadMessages(...args),
    sendParentThreadMessageApi: (...args: unknown[]) => mockSendParentThreadMessageApi(...args),
    listAgentWorkflowsApi: (...args: unknown[]) => mockListAgentWorkflowsApi(...args),
    createAgentWorkflowApi: (...args: unknown[]) => mockCreateAgentWorkflowApi(...args),
    updateAgentWorkflowApi: (...args: unknown[]) => mockUpdateAgentWorkflowApi(...args),
    toggleAgentWorkflowApi: (...args: unknown[]) => mockToggleAgentWorkflowApi(...args),
  };
});

vi.mock("@/components/ui/sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("@/components/ui/tabs", async () => {
  const React = await import("react");
  const TabsCtx = React.createContext<{
    value?: string;
    onValueChange?: (val: string) => void;
  }>({});
  return {
    Tabs: ({
      value,
      onValueChange,
      className,
      children,
    }: {
      value?: string;
      onValueChange?: (val: string) => void;
      className?: string;
      children?: React.ReactNode;
    }) =>
      React.createElement(
        TabsCtx,
        { value: { value, onValueChange } },
        React.createElement("div", { className, "data-tabs-value": value }, children),
      ),
    TabsList: ({ className, children }: { className?: string; children?: React.ReactNode }) =>
      React.createElement("div", { role: "tablist", className }, children),
    TabsTrigger: ({
      value,
      className,
      children,
    }: {
      value: string;
      className?: string;
      children?: React.ReactNode;
    }) => {
      const ctx = React.useContext(TabsCtx);
      return React.createElement(
        "button",
        {
          type: "button",
          role: "tab",
          "data-state": ctx.value === value ? "active" : "inactive",
          className,
          onClick: () => ctx.onValueChange?.(value),
        },
        children,
      );
    },
    TabsContent: ({
      value,
      className,
      children,
    }: {
      value: string;
      className?: string;
      children?: React.ReactNode;
    }) => {
      const ctx = React.useContext(TabsCtx);
      return ctx.value === value ? React.createElement("div", { className }, children) : null;
    },
  };
});

vi.mock("@/features/agent/InlineTextAssistTrigger", () => ({
  InlineTextAssistTrigger: () => null,
}));

import { toast } from "@/components/ui/sonner";
import { SandboxProvider } from "../src/client/context/SandboxContext";
import { ParentOverviewView } from "../src/client/features/parent/ParentOverviewView";
import { ParentTimetableNoticesView } from "../src/client/features/parent/ParentTimetableNoticesView";
import {
  findChildAutoWeeklyReportWorkflow,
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
import {
  getRequiredSlicesForParentTab,
  ParentWorkbench,
} from "../src/client/features/workspaces/ParentWorkbench";
import {
  createChildAsyncRequestGuard,
  getDayOfWeekFromDateKey,
  getWeekDateKeys,
  mergeTimetableSlotsWithOverrides,
  normalizePercentage0To100,
  normalizePercentRate,
  resolveParentTodayDateKey,
  scopeParentHubForChild,
} from "../src/client/lib/parent-hub";
import type { ParentWeeklyReportWithChecklist } from "../src/client/api";
import type {
  AgentWorkflowItem,
  HomeSchoolContactTeacher,
  HomeSchoolThreadMessage,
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
    });
    expect(normalizeParentTab("weekly-report")).toEqual({
      tab: "weekly-report",
    });
    expect(normalizeParentTab("timetable")).toEqual({
      tab: "timetable",
    });
    expect(normalizeParentTab("messages")).toEqual({
      tab: "messages",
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
    expect(sharedSrc).toContain("useRoleSandboxWriteGuard");
    expect(sharedSrc).toContain("guardWrite");

    const primitivesSrc = readClient("features/shared/workbench-primitives.tsx");
    expect(primitivesSrc).toContain("useIsSandbox");
    expect(primitivesSrc).toContain("只读体验模式");
    expect(primitivesSrc).toContain("guardWrite");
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
    expect(html).toContain("已调代课");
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
    expect(html).toContain('data-testid="weekly-report-auto-settings-trigger"');
    expect(html).toContain("周报设置");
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
    expect(messagesSrc).toContain("activeChild.studentId");
  });

  it("Wave 53D：ParentWeeklyReportView 折叠自动成长周报设置至顶部 Popover 并保留统一手动生成入口", () => {
    expect(resolveAutoWeeklyReportMode(null, false)).toBeNull();
    expect(resolveAutoWeeklyReportMode(null, "loading")).toBeNull();
    expect(resolveAutoWeeklyReportMode(null, "error")).toBeNull();
    expect(resolveAutoWeeklyReportMode(null, true)).toBe("off");
    expect(resolveAutoWeeklyReportMode(null, "loaded")).toBe("off");
    expect(resolveAutoWeeklyReportMode({ enabled: false, cronExpr: "0 19 * * 5" }, "loaded")).toBe("off");
    expect(resolveAutoWeeklyReportMode({ enabled: true, cronExpr: "0 19 * * 5" }, "loaded")).toBe("friday");
    expect(resolveAutoWeeklyReportMode({ enabled: true, cronExpr: "0 19 * * 0" }, "loaded")).toBe("sunday");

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

    expect(emptyHtml).toContain('data-testid="weekly-report-auto-settings-trigger"');
    expect(emptyHtml).toContain("周报设置");
    expect(emptyHtml).toContain('data-testid="weekly-report-empty-generate-btn"');
    expect(emptyHtml).toContain("生成本周周报");
  });
});

// =================== Wave 58H：轻量级内存 DOM 垫片（供 React 19 createRoot 在 Node 环境运行） ===================

type MiniListener = (event: Record<string, unknown>) => void;

class MiniNode {
  nodeType: number;
  parentNode: MiniElement | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDocument;

  constructor(nodeType: number, ownerDocument: MiniDocument) {
    this.nodeType = nodeType;
    this.ownerDocument = ownerDocument;
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }

  get parentElement(): MiniElement | null {
    return this.parentNode;
  }

  get children(): MiniElement[] {
    return this.childNodes.filter((c): c is MiniElement => c instanceof MiniElement);
  }

  set textContent(val: string) {
    for (const c of this.childNodes) {
      c.parentNode = null;
    }
    this.childNodes = [];
    if (val) {
      this.appendChild(this.ownerDocument.createTextNode(val));
    }
  }

  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this as unknown as MiniElement;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends MiniNode>(newChild: T, refChild: MiniNode | null): T {
    if (newChild.parentNode) {
      newChild.parentNode.removeChild(newChild);
    }
    newChild.parentNode = this as unknown as MiniElement;
    if (!refChild) {
      this.childNodes.push(newChild);
      return newChild;
    }
    const idx = this.childNodes.indexOf(refChild);
    if (idx === -1) {
      this.childNodes.push(newChild);
    } else {
      this.childNodes.splice(idx, 0, newChild);
    }
    return newChild;
  }

  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
}

class MiniText extends MiniNode {
  private _text: string;

  constructor(text: string, ownerDocument: MiniDocument) {
    super(3, ownerDocument);
    this._text = String(text);
  }

  get nodeValue(): string {
    return this._text;
  }

  set nodeValue(val: string) {
    this._text = String(val);
  }

  override get textContent(): string {
    return this._text;
  }

  override set textContent(val: string) {
    this._text = String(val);
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI: string;
  style: Record<string, unknown> = {
    setProperty(name: string, val: string) {
      this[name] = val;
    },
    removeProperty(name: string) {
      delete this[name];
    },
  };
  dataset: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  scrollTop = 0;
  scrollHeight = 100;
  clientHeight = 100;
  private attributes = new Map<string, string>();
  private listeners = new Map<string, Set<MiniListener>>();

  constructor(
    tagName: string,
    ownerDocument: MiniDocument,
    namespaceURI = "http://www.w3.org/1999/xhtml",
  ) {
    super(1, ownerDocument);
    this.tagName = tagName.toUpperCase();
    this.namespaceURI = namespaceURI;
  }

  get nodeName(): string {
    return this.tagName;
  }

  get className(): string {
    return this.attributes.get("class") ?? "";
  }

  set className(val: string) {
    this.attributes.set("class", String(val));
  }

  get id(): string {
    return this.attributes.get("id") ?? "";
  }

  set id(val: string) {
    this.attributes.set("id", String(val));
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  toggleAttribute(name: string, force?: boolean): boolean {
    const has = this.attributes.has(name);
    const next = force !== undefined ? Boolean(force) : !has;
    if (next) {
      this.attributes.set(name, "");
    } else {
      this.attributes.delete(name);
    }
    return next;
  }

  getBoundingClientRect() {
    return { top: 0, left: 0, right: 200, bottom: 40, width: 200, height: 40, x: 0, y: 0 };
  }

  scrollTo(): void {
    // no-op
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }

  blur(): void {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
  }

  querySelector(_selector: string): MiniElement | null {
    return null;
  }

  querySelectorAll(_selector: string): MiniElement[] {
    return [];
  }

  closest(_selector: string): MiniElement | null {
    return null;
  }

  matches(_selector: string): boolean {
    return false;
  }

  contains(other: MiniNode | null): boolean {
    if (!other) return false;
    if (other === this) return true;
    for (const child of this.childNodes) {
      if (child === other) return true;
      if (child instanceof MiniElement && child.contains(other)) return true;
    }
    return false;
  }

  addEventListener(type: string, fn: MiniListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: MiniListener): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(event: Record<string, unknown>): boolean {
    const set = this.listeners.get(String(event.type));
    if (set) {
      for (const fn of Array.from(set)) {
        fn(event);
      }
    }
    return true;
  }

  findByAttr(attr: string, value: string): MiniElement | null {
    if (this.getAttribute(attr) === value) return this;
    for (const child of this.childNodes) {
      if (child instanceof MiniElement) {
        const found = child.findByAttr(attr, value);
        if (found) return found;
      }
    }
    return null;
  }

  findAllByTag(tag: string): MiniElement[] {
    const out: MiniElement[] = [];
    if (this.tagName === tag.toUpperCase()) out.push(this);
    for (const child of this.childNodes) {
      if (child instanceof MiniElement) {
        out.push(...child.findAllByTag(tag));
      }
    }
    return out;
  }
}

class MiniDocument {
  nodeType = 9;
  hidden = false;
  visibilityState: "visible" | "hidden" = "visible";
  activeElement: MiniElement | null = null;
  documentElement: MiniElement;
  body: MiniElement;
  head: MiniElement;
  defaultView: unknown;
  private listeners = new Map<string, Set<MiniListener>>();

  constructor() {
    this.documentElement = new MiniElement("html", this);
    this.head = new MiniElement("head", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }

  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }

  createElementNS(ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this, ns);
  }

  createTextNode(text: string): MiniText {
    return new MiniText(text, this);
  }

  createComment(_data: string): MiniNode {
    return new MiniNode(8, this);
  }

  getElementById(id: string): MiniElement | null {
    return this.documentElement.findByAttr("id", id);
  }

  querySelector(_selector: string): MiniElement | null {
    return null;
  }

  querySelectorAll(_selector: string): MiniElement[] {
    return [];
  }

  addEventListener(type: string, fn: MiniListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: MiniListener): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(event: Record<string, unknown>): boolean {
    const set = this.listeners.get(String(event.type));
    if (set) {
      for (const fn of Array.from(set)) {
        fn(event);
      }
    }
    return true;
  }
}

function getMiniReactProps(el: MiniElement | null): Record<string, (...args: unknown[]) => unknown> {
  if (!el) return {};
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) return {};
  return (el as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[key] ?? {};
}

function createParentWorkspaceFixture(children: LinkedChildSummary[]): WorkspaceDashboardResponse {
  return {
    role: "parent",
    currentUser: {
      id: "u_parent_58h",
      role: "parent",
      displayName: "林妈妈",
      displayNameEn: "Lin Mom",
      email: "parent58h@example.test",
    },
    school: {
      id: "sch_01",
      name: "三元示范学校",
      nameEn: "TriEdu Demo School",
    },
    linkedChildren: children,
  } as unknown as WorkspaceDashboardResponse;
}

describe("Wave 58H：家长工作台按页签按需加载、细粒度局部刷新与消息区零闪烁回归", () => {
  let prevDocument: unknown;
  let prevDocumentCtor: unknown;
  let prevWindow: unknown;
  let prevElement: unknown;
  let prevHTMLElement: unknown;
  let prevSVGElement: unknown;
  let prevHTMLIFrameElement: unknown;
  let prevNode: unknown;
  let prevGetComputedStyle: unknown;
  let prevResizeObserver: unknown;
  let prevMatchMedia: unknown;
  let prevRAF: unknown;
  let prevCAF: unknown;
  let prevActEnv: unknown;
  let miniDoc: MiniDocument;
  let container: MiniElement;
  let root: Root | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    const g = globalThis as Record<string, unknown>;
    prevDocument = g.document;
    prevDocumentCtor = g.Document;
    prevWindow = g.window;
    prevElement = g.Element;
    prevHTMLElement = g.HTMLElement;
    prevSVGElement = g.SVGElement;
    prevHTMLIFrameElement = g.HTMLIFrameElement;
    prevNode = g.Node;
    prevGetComputedStyle = g.getComputedStyle;
    prevResizeObserver = g.ResizeObserver;
    prevMatchMedia = g.matchMedia;
    prevRAF = g.requestAnimationFrame;
    prevCAF = g.cancelAnimationFrame;
    prevActEnv = g.IS_REACT_ACT_ENVIRONMENT;

    miniDoc = new MiniDocument();
    const fakeGetComputedStyle = () => ({
      display: "block",
      direction: "ltr",
      getPropertyValue: () => "",
    });
    const fakeWindow: Record<string, unknown> = {
      document: miniDoc,
      Document: MiniDocument,
      Element: MiniElement,
      HTMLElement: MiniElement,
      SVGElement: MiniElement,
      HTMLIFrameElement: class {},
      Node: MiniNode,
      setTimeout,
      clearTimeout,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      matchMedia: () => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
      }),
      getComputedStyle: fakeGetComputedStyle,
      requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
      cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    };
    miniDoc.defaultView = fakeWindow;

    g.document = miniDoc;
    g.Document = MiniDocument;
    g.window = fakeWindow;
    g.Element = MiniElement;
    g.HTMLElement = MiniElement;
    g.SVGElement = MiniElement;
    g.HTMLIFrameElement = fakeWindow.HTMLIFrameElement;
    g.Node = MiniNode;
    g.getComputedStyle = fakeGetComputedStyle;
    g.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    g.matchMedia = fakeWindow.matchMedia;
    g.requestAnimationFrame = fakeWindow.requestAnimationFrame;
    g.cancelAnimationFrame = fakeWindow.cancelAnimationFrame;
    g.IS_REACT_ACT_ENVIRONMENT = true;

    container = miniDoc.createElement("div");
    miniDoc.body.appendChild(container);
    root = createRoot(container as unknown as Element);

    mockListParentWeeklyReports.mockResolvedValue({ reports: [] });
    mockFetchParentLeaveRequests.mockResolvedValue({ leaveRequests: [] });
    mockFetchParentThreads.mockResolvedValue({ teachers: [] });
    mockFetchParentUnreadSummary.mockResolvedValue({ unreadByChild: {} });
    mockListAgentWorkflowsApi.mockResolvedValue({ workflows: [] });
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    const g = globalThis as Record<string, unknown>;
    g.document = prevDocument;
    g.Document = prevDocumentCtor;
    g.window = prevWindow;
    g.Element = prevElement;
    g.HTMLElement = prevHTMLElement;
    g.SVGElement = prevSVGElement;
    g.HTMLIFrameElement = prevHTMLIFrameElement;
    g.Node = prevNode;
    g.getComputedStyle = prevGetComputedStyle;
    g.ResizeObserver = prevResizeObserver;
    g.matchMedia = prevMatchMedia;
    g.requestAnimationFrame = prevRAF;
    g.cancelAnimationFrame = prevCAF;
    g.IS_REACT_ACT_ENVIRONMENT = prevActEnv;
  });

  it("getRequiredSlicesForParentTab 精确收敛 4 个页签的最小数据切片", () => {
    expect(getRequiredSlicesForParentTab("overview")).toEqual(["hub", "unreadSummary"]);
    expect(getRequiredSlicesForParentTab("weekly-report")).toEqual(["reports"]);
    expect(getRequiredSlicesForParentTab("timetable")).toEqual(["hub", "leaveRequests"]);
    expect(getRequiredSlicesForParentTab("messages")).toEqual(["threads", "hub", "unreadSummary"]);
  });

  it("首屏默认 overview 仅发 2 次请求，跨页签按需加载且切回已加载页签不重复拉取", async () => {
    const childA = createMockChild("stu_a", "林小满", "初二(1)班");
    const ws = createParentWorkspaceFixture([childA]);
    const hubA = createMockHub("stu_a", "林小满", "2026-12-23");
    mockFetchParentChildHub.mockResolvedValue(hubA);
    mockFetchParentUnreadSummary.mockResolvedValue({ unreadByChild: { stu_a: 2 } });

    const renderWorkbench = async (tab: string) => {
      await act(async () => {
        root?.render(
          createElement(SandboxProvider, {
            isSandbox: false,
            onUpgradeToAuth: () => {},
            children: createElement(ParentWorkbench, {
              workspace: ws,
              activeTab: tab,
              onSelectTab: () => {},
            }),
          }),
        );
      });
    };

    // 1. 首屏默认 overview：仅调用 fetchParentChildHub + fetchParentUnreadSummary（共 2 次请求）
    await renderWorkbench("overview");
    expect(mockFetchParentChildHub).toHaveBeenCalledTimes(1);
    expect(mockFetchParentChildHub).toHaveBeenCalledWith("stu_a");
    expect(mockFetchParentUnreadSummary).toHaveBeenCalledTimes(1);
    expect(mockListParentWeeklyReports).toHaveBeenCalledTimes(0);
    expect(mockFetchParentLeaveRequests).toHaveBeenCalledTimes(0);
    expect(mockFetchParentThreads).toHaveBeenCalledTimes(0);

    // 2. 首次切至 weekly-report：仅按需拉取 reports
    await renderWorkbench("weekly-report");
    expect(mockListParentWeeklyReports).toHaveBeenCalledTimes(1);
    expect(mockListParentWeeklyReports).toHaveBeenCalledWith("stu_a");
    expect(mockFetchParentChildHub).toHaveBeenCalledTimes(1);
    expect(mockFetchParentLeaveRequests).toHaveBeenCalledTimes(0);
    expect(mockFetchParentThreads).toHaveBeenCalledTimes(0);

    // 3. 首次切至 timetable：hub 已缓存复用，仅按需拉取 leaveRequests
    await renderWorkbench("timetable");
    expect(mockFetchParentLeaveRequests).toHaveBeenCalledTimes(1);
    expect(mockFetchParentLeaveRequests).toHaveBeenCalledWith("stu_a");
    expect(mockFetchParentChildHub).toHaveBeenCalledTimes(1);
    expect(mockFetchParentThreads).toHaveBeenCalledTimes(0);

    // 4. 首次切至 messages：unreadSummary 已缓存复用，仅按需拉取 threads
    await renderWorkbench("messages");
    expect(mockFetchParentThreads).toHaveBeenCalledTimes(1);
    expect(mockFetchParentThreads).toHaveBeenCalledWith("stu_a");
    expect(mockFetchParentUnreadSummary).toHaveBeenCalledTimes(1);

    // 5. 来回切回已加载页签：0 次重复请求
    await renderWorkbench("overview");
    await renderWorkbench("weekly-report");
    await renderWorkbench("timetable");
    await renderWorkbench("messages");
    expect(mockFetchParentChildHub).toHaveBeenCalledTimes(1);
    expect(mockFetchParentUnreadSummary).toHaveBeenCalledTimes(1);
    expect(mockListParentWeeklyReports).toHaveBeenCalledTimes(1);
    expect(mockFetchParentLeaveRequests).toHaveBeenCalledTimes(1);
    expect(mockFetchParentThreads).toHaveBeenCalledTimes(1);
  });

  it("总览页送小红花 0 次额外重拉，单条公告回执仅局部刷新 hub 且不触发 onRefreshWorkspace", async () => {
    const childA = createMockChild("stu_a", "林小满", "初二(1)班");
    const ws = createParentWorkspaceFixture([childA]);
    const onRefreshWorkspace = vi.fn();
    const hubA = createMockHub("stu_a", "林小满", "2026-12-23", {
      classroomHighlights: {
        weeklyPraiseCount: 1,
        todayPraiseCount: 1,
        totalFlowerCount: 2,
        items: [
          {
            id: "hl_01",
            classId: "cls_01",
            className: "初二(1)班",
            classNameEn: "Grade 8 Class 1",
            subject: "数学",
            teacherName: "王老师",
            teacherNameEn: "Teacher Wang",
            labelZh: "主动上台讲题",
            labelEn: "Active Sharing",
            delta: 1,
            comment: "解题思路非常清晰",
            createdAt: "2026-12-23T09:00:00Z",
            encouragement: {
              flowerCount: 2,
              clapCount: 1,
              heartCount: 0,
              totalCount: 3,
              myReactions: {},
              recentNotes: [],
            },
          },
        ],
      },
      announcements: [
        {
          id: "ann_01",
          classId: "cls_01",
          audience: "parents",
          titleZh: "期末家长会安排",
          titleEn: "Parent Meeting",
          bodyZh: "请家长周五晚准时参会",
          bodyEn: "Join on Friday evening",
          priority: "important",
          isPinned: true,
          authorName: "张老师",
          authorNameEn: "Teacher Zhang",
          publishedAt: "2026-12-23T08:00:00Z",
          acknowledgedByMe: false,
        },
      ],
    });
    mockFetchParentChildHub.mockResolvedValue(hubA);
    mockSendParentEncouragement.mockResolvedValue({
      summary: { flowerCount: 3, clapCount: 1, heartCount: 0, totalCount: 4 },
    });
    mockAcknowledgeAnnouncement.mockResolvedValue({ ok: true });

    await act(async () => {
      root?.render(
        createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentWorkbench, {
            workspace: ws,
            activeTab: "overview",
            onSelectTab: () => {},
            onRefreshWorkspace,
          }),
        }),
      );
    });

    expect(mockFetchParentChildHub).toHaveBeenCalledTimes(1);
    expect(mockFetchParentUnreadSummary).toHaveBeenCalledTimes(1);

    // 1. 点击「小红花」按钮：仅触发 sendParentEncouragement，0 次额外重拉，不触发 onRefreshWorkspace
    const flowerBtn = container
      .findAllByTag("button")
      .find((btn) => btn.textContent.includes("小红花"));
    expect(flowerBtn).toBeTruthy();

    await act(async () => {
      await getMiniReactProps(flowerBtn ?? null).onClick?.();
    });

    expect(mockSendParentEncouragement).toHaveBeenCalledTimes(1);
    expect(mockFetchParentChildHub).toHaveBeenCalledTimes(1);
    expect(mockFetchParentUnreadSummary).toHaveBeenCalledTimes(1);
    expect(onRefreshWorkspace).toHaveBeenCalledTimes(0);
    expect(container.textContent).toContain("小红花 (3)");

    // 2. 总览页支持原地单条通知签收：点击「确认已阅」仅局部刷新 hub，不触发 onRefreshWorkspace
    const goNoticesBtn = container.findByAttr("data-testid", "parent-overview-go-notices-btn");
    expect(goNoticesBtn).toBeTruthy();
    const ackBtn = container.findByAttr("data-testid", "parent-overview-ack-ann_01");
    expect(ackBtn).toBeTruthy();
    await act(async () => {
      await getMiniReactProps(ackBtn).onClick?.();
    });
    expect(mockAcknowledgeAnnouncement).toHaveBeenCalledTimes(1);
    expect(mockFetchParentChildHub).toHaveBeenCalledTimes(2);
    expect(mockFetchParentUnreadSummary).toHaveBeenCalledTimes(1);
    expect(mockListParentWeeklyReports).toHaveBeenCalledTimes(0);
    expect(mockFetchParentLeaveRequests).toHaveBeenCalledTimes(0);
    expect(mockFetchParentThreads).toHaveBeenCalledTimes(0);
    expect(onRefreshWorkspace).toHaveBeenCalledTimes(0);
    expect(container.findByAttr("data-testid", "parent-overview-notices-card")).toBeNull();
  });

  it("ParentMessagesView 发送消息仅局部刷新 threads 与 unreadSummary，不触发 onRefreshWorkspace 且不重复拉取会话历史", async () => {
    const childA = createMockChild("stu_a", "林小满", "初二(1)班");
    const ws = createParentWorkspaceFixture([childA]);
    const onRefreshWorkspace = vi.fn();
    const makeTeacher = (preview: string): HomeSchoolContactTeacher => ({
      teacherId: "t_01",
      displayName: "王老师",
      displayNameEn: "Teacher Wang",
      email: "wang@example.test",
      classId: "cls_01",
      className: "初二(1)班",
      classNameEn: "Grade 8 Class 1",
      subjects: ["数学"],
      unreadCount: 0,
      lastMessagePreview: preview,
      lastMessageAt: "2026-12-23T09:00:00Z",
    });

    const initialMsg: HomeSchoolThreadMessage = {
      id: "msg_1",
      classId: "cls_01",
      studentUserId: "stu_a",
      senderId: "t_01",
      senderName: "王老师",
      senderNameEn: "Teacher Wang",
      senderRole: "teacher",
      recipientId: "u_parent_58h",
      recipientName: "林妈妈",
      recipientNameEn: "Lin Mom",
      subject: "课堂反馈",
      body: "林小满今天课堂表现很积极！",
      readAt: "2026-12-23T09:01:00Z",
      isRecalled: false,
      createdAt: "2026-12-23T09:00:00Z",
    };
    const sentMsg: HomeSchoolThreadMessage = {
      id: "msg_2",
      classId: "cls_01",
      studentUserId: "stu_a",
      senderId: "u_parent_58h",
      senderName: "林妈妈",
      senderNameEn: "Lin Mom",
      senderRole: "parent",
      recipientId: "t_01",
      recipientName: "王老师",
      recipientNameEn: "Teacher Wang",
      subject: "课堂反馈",
      body: "谢谢王老师反馈，辛苦了！",
      readAt: null,
      isRecalled: false,
      createdAt: "2026-12-23T09:05:00Z",
    };

    mockFetchParentThreads
      .mockResolvedValueOnce({ teachers: [makeTeacher("林小满今天课堂表现很积极！")] })
      .mockResolvedValueOnce({ teachers: [makeTeacher("谢谢王老师反馈，辛苦了！")] });
    mockFetchParentUnreadSummary.mockResolvedValue({ unreadByChild: { stu_a: 0 } });
    mockFetchParentThreadMessages.mockResolvedValue({ messages: [initialMsg] });
    mockSendParentThreadMessageApi.mockResolvedValue({ message: sentMsg });

    // 预热懒加载模块，确保 Vitest 动态 import 确定性完成
    await import("../src/client/features/parent/ParentMessagesView");

    // 通过 ParentWorkbench 直接进入 messages 页签，端到端验证局部刷新链路
    await act(async () => {
      root?.render(
        createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentWorkbench, {
            workspace: ws,
            activeTab: "messages",
            onSelectTab: () => {},
            onRefreshWorkspace,
          }),
        }),
      );
    });
    // 等待懒加载的 ParentMessagesView 与首轮消息加载完成
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(mockFetchParentThreads).toHaveBeenCalledTimes(1);
    expect(mockFetchParentUnreadSummary).toHaveBeenCalledTimes(1);
    expect(mockFetchParentChildHub).toHaveBeenCalledTimes(1);
    expect(mockFetchParentThreadMessages).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("林小满今天课堂表现很积极！");

    // 填写草稿并提交表单发送消息
    const textarea = container.findAllByTag("textarea")[0];
    expect(textarea).toBeTruthy();
    const replyText = "谢谢王老师反馈，辛苦了！";
    await act(async () => {
      getMiniReactProps(textarea).onChange?.({
        target: { value: replyText, selectionStart: replyText.length },
        currentTarget: { value: replyText, selectionStart: replyText.length },
      });
    });

    const form = container.findAllByTag("form")[0];
    expect(form).toBeTruthy();
    await act(async () => {
      await getMiniReactProps(form).onSubmit?.({ preventDefault: vi.fn() });
    });
    await act(async () => {
      await Promise.resolve();
    });

    // 发送消息仅触发 1 次写请求 + 局部刷新 threads 与 unreadSummary，不重新触发 hub（仅挂载 1 次）/reports/leaveRequests 或 onRefreshWorkspace
    expect(mockSendParentThreadMessageApi).toHaveBeenCalledTimes(1);
    expect(mockFetchParentThreads).toHaveBeenCalledTimes(2);
    expect(mockFetchParentUnreadSummary).toHaveBeenCalledTimes(2);
    expect(mockFetchParentChildHub).toHaveBeenCalledTimes(1);
    expect(mockListParentWeeklyReports).toHaveBeenCalledTimes(0);
    expect(mockFetchParentLeaveRequests).toHaveBeenCalledTimes(0);
    expect(onRefreshWorkspace).toHaveBeenCalledTimes(0);
    // 核心断言：teachers 引用刷新后，不重复调用 fetchParentThreadMessages，也不闪烁加载态
    expect(mockFetchParentThreadMessages).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("谢谢王老师反馈，辛苦了！");
    expect(container.textContent).not.toContain("正在翻阅往来信笺...");
  });

  it("多子女快速切换时严格丢弃子女 A 晚到响应且清空切片缓存，不串数据", async () => {
    const childA = createMockChild("stu_a", "林小满", "初二(1)班");
    const childB = createMockChild("stu_b", "林小夏", "初一(3)班");
    const ws = createParentWorkspaceFixture([childA, childB]);

    let resolveHubA!: (hub: ParentChildHubResponse) => void;
    let resolveHubB!: (hub: ParentChildHubResponse) => void;
    const hubAPromise = new Promise<ParentChildHubResponse>((r) => {
      resolveHubA = r;
    });
    const hubBPromise = new Promise<ParentChildHubResponse>((r) => {
      resolveHubB = r;
    });

    mockFetchParentChildHub.mockImplementation((studentId: string) =>
      studentId === "stu_a" ? hubAPromise : hubBPromise,
    );

    const hubA = createMockHub("stu_a", "林小满", "2026-12-23", {
      classroomHighlights: {
        weeklyPraiseCount: 1,
        todayPraiseCount: 1,
        totalFlowerCount: 1,
        items: [
          {
            id: "hl_a_stale",
            classId: "cls_a",
            className: "初二(1)班",
            classNameEn: "Grade 8 Class 1",
            subject: "物理",
            teacherName: "陈老师",
            teacherNameEn: "Teacher Chen",
            labelZh: "仅属于林小满的晚到表扬",
            labelEn: "Stale A",
            delta: 1,
            comment: "不应出现在林小夏界面",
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
    const hubB = createMockHub("stu_b", "林小夏", "2026-12-23", {
      classroomHighlights: {
        weeklyPraiseCount: 1,
        todayPraiseCount: 1,
        totalFlowerCount: 2,
        items: [
          {
            id: "hl_b_fresh",
            classId: "cls_b",
            className: "初一(3)班",
            classNameEn: "Grade 7 Class 3",
            subject: "语文",
            teacherName: "周老师",
            teacherNameEn: "Teacher Zhou",
            labelZh: "林小夏专属朗读之星",
            labelEn: "Reading Star B",
            delta: 1,
            comment: "朗读声情并茂",
            createdAt: "2026-12-23T09:00:00Z",
            encouragement: {
              flowerCount: 2,
              clapCount: 0,
              heartCount: 0,
              totalCount: 2,
              myReactions: {},
              recentNotes: [],
            },
          },
        ],
      },
    });

    // 1. 挂载默认选中子女 A（发起 hubA + unreadSummary，共 2 次请求）
    await act(async () => {
      root?.render(
        createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentWorkbench, {
            workspace: ws,
            activeTab: "overview",
            onSelectTab: () => {},
          }),
        }),
      );
    });
    expect(mockFetchParentChildHub).toHaveBeenCalledWith("stu_a");

    // 2. 在子女 A 请求未返回前，切换至子女 B
    const childBTab = container
      .findAllByTag("button")
      .find((btn) => btn.textContent.includes("林小夏"));
    expect(childBTab).toBeTruthy();

    await act(async () => {
      getMiniReactProps(childBTab ?? null).onClick?.();
      // Radix TabsTrigger 也可通过 onMouseDown / 键盘触发，直接兜底调用
      getMiniReactProps(childBTab ?? null).onMouseDown?.({ button: 0, ctrlKey: false });
    });

    // 子女 B 请求先返回
    await act(async () => {
      resolveHubB(hubB);
      await Promise.resolve();
    });

    // 子女 A 晚到响应随后到达，必须被严格丢弃
    await act(async () => {
      resolveHubA(hubA);
      await Promise.resolve();
    });

    // 验证界面只呈现林小夏数据，严禁泄漏林小满的晚到表扬
    expect(container.textContent).toContain("林小夏专属朗读之星");
    expect(container.textContent).not.toContain("仅属于林小满的晚到表扬");
    // 整个过程中未触发任何非 overview 页签的冗余接口
    expect(mockListParentWeeklyReports).toHaveBeenCalledTimes(0);
    expect(mockFetchParentLeaveRequests).toHaveBeenCalledTimes(0);
    expect(mockFetchParentThreads).toHaveBeenCalledTimes(0);
  });

  it("4 个懒加载切片（hub/reports/leaveRequests/threads）接口失败时展示中文错误提示与单切片重试并恢复", async () => {
    const childA = createMockChild("stu_a", "林小满", "初二(1)班");
    const ws = createParentWorkspaceFixture([childA]);
    const hubA = createMockHub("stu_a", "林小满", "2026-12-23", {
      attendanceSummary: { total: 3, present: 2, late: 0, absent: 1, excused: 0, rate: 67 },
    });

    await import("../src/client/features/parent/ParentWeeklyReportView");
    await import("../src/client/features/parent/ParentTimetableNoticesView");
    await import("../src/client/features/parent/ParentMessagesView");

    const renderTab = async (tab: string) => {
      await act(async () => {
        root?.render(
          createElement(SandboxProvider, {
            isSandbox: false,
            onUpgradeToAuth: () => {},
            children: createElement(ParentWorkbench, {
              workspace: ws,
              activeTab: tab,
              onSelectTab: () => {},
            }),
          }),
        );
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
    };

    // 1. hub 失败：overview 展示错误条与重试按钮，且重试后恢复今日伴学视图
    mockFetchParentChildHub
      .mockRejectedValueOnce(new Error("HTTP 500 /api/parent/children/stu_a/hub"))
      .mockResolvedValueOnce(hubA);

    await renderTab("overview");
    expect(container.findByAttr("data-testid", "parent-hub-error-alert")).toBeTruthy();
    expect(container.textContent).toContain("伴学概况暂时未能加载");
    expect(container.textContent).not.toContain("HTTP 500");
    expect(container.textContent).not.toContain("/api/parent/");
    expect(container.findByAttr("data-testid", "parent-today-companion-section")).toBeNull();

    const retryHubBtn = container.findByAttr("data-testid", "parent-hub-retry-btn");
    expect(retryHubBtn).toBeTruthy();
    await act(async () => {
      getMiniReactProps(retryHubBtn).onClick?.();
      await Promise.resolve();
    });
    expect(container.findByAttr("data-testid", "parent-hub-error-alert")).toBeNull();
    expect(container.findByAttr("data-testid", "parent-today-companion-section")).toBeTruthy();

    // 2. reports 失败：weekly-report 展示错误条与重试按钮
    mockListParentWeeklyReports
      .mockRejectedValueOnce(new Error("500 Internal Server Error"))
      .mockResolvedValueOnce({ reports: [] });

    await renderTab("weekly-report");
    expect(container.findByAttr("data-testid", "parent-reports-error-alert")).toBeTruthy();
    expect(container.textContent).toContain("成长周报暂时未能加载");
    expect(container.textContent).not.toContain("尚未生成成长周报");
    const retryReportsBtn = container.findByAttr("data-testid", "parent-reports-retry-btn");
    expect(retryReportsBtn).toBeTruthy();
    await act(async () => {
      getMiniReactProps(retryReportsBtn).onClick?.();
      await Promise.resolve();
    });
    expect(container.findByAttr("data-testid", "parent-reports-error-alert")).toBeNull();

    // 3. leaveRequests 失败：timetable 展示请假记录错误条与重试按钮
    mockFetchParentLeaveRequests
      .mockRejectedValueOnce(new Error("Network error"))
      .mockResolvedValueOnce({ leaveRequests: [] });

    await renderTab("timetable");
    expect(container.findByAttr("data-testid", "parent-leave-requests-error-alert")).toBeTruthy();
    expect(container.textContent).toContain("请假记录暂时未能加载");
    const retryLeaveBtn = container.findByAttr("data-testid", "parent-leave-requests-retry-btn");
    expect(retryLeaveBtn).toBeTruthy();
    await act(async () => {
      getMiniReactProps(retryLeaveBtn).onClick?.();
      await Promise.resolve();
    });
    expect(container.findByAttr("data-testid", "parent-leave-requests-error-alert")).toBeNull();

    // 4. threads 失败：messages 展示联系人错误条与重试按钮
    mockFetchParentThreads
      .mockRejectedValueOnce(new Error("502 Bad Gateway"))
      .mockResolvedValueOnce({ teachers: [] });

    await renderTab("messages");
    expect(container.findByAttr("data-testid", "parent-threads-error-alert")).toBeTruthy();
    expect(container.textContent).toContain("家校沟通联系人暂时未能加载");
    const retryThreadsBtn = container.findByAttr("data-testid", "parent-threads-retry-btn");
    expect(retryThreadsBtn).toBeTruthy();
    await act(async () => {
      getMiniReactProps(retryThreadsBtn).onClick?.();
      await Promise.resolve();
    });
    expect(container.findByAttr("data-testid", "parent-threads-error-alert")).toBeNull();
  });

  it("自动周报工作流加载失败时禁用切换、阻止关闭伪成功提示，并支持重试加载恢复；多子女严格隔离不串扰", async () => {
    const childB = createMockChild("stu_b", "林小夏", "初一(3)班");
    const wfA: AgentWorkflowItem = {
      id: "wf_child_a",
      schoolId: "sch_01",
      userId: "u_parent_58h",
      role: "parent",
      studentId: "stu_a",
      classId: null,
      name: "林小满每周成长周报",
      templateType: "parent_weekly_growth_brief",
      cronExpr: "0 19 * * 5",
      timezone: "Asia/Shanghai",
      customPrompt: "",
      enabled: true,
      lastRunAt: null,
      lastRunStatus: null,
      lastRunId: null,
      lastSessionId: null,
      lastErrorMessage: null,
      nextRunAt: null,
      createdAt: "2026-12-20T00:00:00Z",
      updatedAt: "2026-12-20T00:00:00Z",
    };

    // 1. 模拟工作流列表接口失败
    mockListAgentWorkflowsApi
      .mockRejectedValueOnce(new Error("net::ERR_ABORTED"))
      .mockResolvedValueOnce({ workflows: [wfA] });

    await act(async () => {
      root?.render(
        createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentWeeklyReportView, {
            activeChild: childB,
            reports: [],
            defaultAutoSettingsOpen: true,
          }),
        }),
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    const searchRoot = container.ownerDocument.body;
    const bar = searchRoot.findByAttr("data-testid", "weekly-report-auto-schedule-bar");
    expect(bar?.getAttribute("data-auto-workflow-status")).toBe("error");
    expect(searchRoot.textContent).toContain("配置加载失败");
    const offBtn = searchRoot.findByAttr("data-testid", "weekly-report-auto-off");
    expect(offBtn?.hasAttribute("disabled") || Boolean(getMiniReactProps(offBtn).disabled)).toBe(true);

    // 即使强行触发关闭按钮 onClick，也严禁弹出伪成功提示或调用接口
    await act(async () => {
      await getMiniReactProps(offBtn).onClick?.();
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(mockToggleAgentWorkflowApi).not.toHaveBeenCalled();

    // 2. 点击重试加载配置：服务端误返回子女 A 的工作流，子女 B 必须严格忽略并显示「已关闭」
    const retryBtn = searchRoot.findByAttr("data-testid", "weekly-report-auto-retry");
    expect(retryBtn).toBeTruthy();
    await act(async () => {
      getMiniReactProps(retryBtn).onClick?.();
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(
      searchRoot
        .findByAttr("data-testid", "weekly-report-auto-schedule-bar")
        ?.getAttribute("data-auto-workflow-status"),
    ).toBe("loaded");
    expect(searchRoot.textContent).toContain("自动周报已关闭");

    // 为子女 B 开启周五周报时，必须调用 createAgentWorkflowApi（studentId: stu_b），绝不改动 wf_child_a
    mockCreateAgentWorkflowApi.mockResolvedValueOnce({
      workflow: { ...wfA, id: "wf_child_b", studentId: "stu_b" },
    });
    const fridayBtn = searchRoot.findByAttr("data-testid", "weekly-report-auto-friday");
    expect(fridayBtn?.hasAttribute("disabled") || Boolean(getMiniReactProps(fridayBtn).disabled)).toBe(false);
    await act(async () => {
      await getMiniReactProps(fridayBtn).onClick?.();
    });
    expect(mockUpdateAgentWorkflowApi).not.toHaveBeenCalled();
    expect(mockCreateAgentWorkflowApi).toHaveBeenCalledWith(
      expect.objectContaining({
        templateType: "parent_weekly_growth_brief",
        studentId: "stu_b",
        cronExpr: "0 19 * * 5",
        enabled: true,
      }),
    );
  });
});

describe("家长端百分制归一化、错题掌握率边界与多子女自动周报严格匹配", () => {
  it("normalizePercentage0To100 与 normalizePercentRate 准确处理 0-100 标度与边界值", () => {
    expect(normalizePercentage0To100(67)).toBe(67);
    expect(normalizePercentage0To100(66.7)).toBe(67);
    expect(normalizePercentage0To100(100)).toBe(100);
    expect(normalizePercentage0To100(0)).toBe(0);
    expect(normalizePercentage0To100(1)).toBe(1);
    expect(normalizePercentage0To100(-8)).toBe(0);
    expect(normalizePercentage0To100(135)).toBe(100);
    expect(normalizePercentage0To100(null)).toBeNull();
    expect(normalizePercentage0To100(undefined, 95)).toBe(95);
    expect(normalizePercentage0To100(Number.NaN, 0)).toBe(0);

    expect(normalizePercentRate(0.67)).toBe(67);
    expect(normalizePercentRate(67)).toBe(67);
    expect(normalizePercentRate(100)).toBe(100);
    expect(normalizePercentRate(null, 0.95)).toBe(95);
  });

  it("ParentOverviewView 收敛为今日行动收件箱（不再重复渲染顶部 KPI 卡片），并在 hubError 时展示错误提示与重试按钮", () => {
    const childA: LinkedChildSummary = {
      ...createMockChild("stu_a", "林小满", "初二(1)班"),
      attendanceRate: 98,
    };
    const childB: LinkedChildSummary = {
      ...createMockChild("stu_b", "林小夏", "初一(3)班"),
      attendanceRate: 67,
    };
    const hubB = createMockHub("stu_b", "林小夏", "2026-12-23", {
      attendanceSummary: { total: 3, present: 2, late: 0, absent: 1, excused: 0, rate: 66.7 },
      mistakesSummary: {
        total: 0,
        mastered: 0,
        reviewing: 0,
        unmastered: 0,
        masteryRate: 100,
        bySubject: [],
      },
    });
    const wsWithChildASummary = {
      ...createParentWorkspaceFixture([childA, childB]),
      childSummary: {
        studentId: "stu_a",
        displayName: "林小满",
        displayNameEn: "Lin A",
        className: "初二(1)班",
        classNameEn: "Grade 8 Class 1",
        attendanceRate: 98,
        completedAssignments: 10,
        totalAssignments: 10,
        averageScore: 95,
      },
    } as unknown as WorkspaceDashboardResponse;

    const normalHtml = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(ParentOverviewView, {
          workspace: wsWithChildASummary,
          activeChild: childB,
          hub: hubB,
          onNavigateTab: () => {},
        }),
      }),
    );

    expect(normalHtml).not.toContain('data-testid="parent-overview-kpi-grid"');
    expect(normalHtml).toContain('data-testid="parent-today-companion-section"');
    expect(normalHtml).toContain('data-testid="parent-print-mistakes-worksheet-btn"');
    expect(normalHtml).toContain('data-testid="parent-backfill-worksheet-btn"');

    // hubError 时展示错误提示与重试按钮，且不泄漏首位孩子摘要
    const errorHtml = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(ParentOverviewView, {
          workspace: wsWithChildASummary,
          activeChild: childB,
          hub: null,
          hubError: "孩子近期伴学概况加载失败，请点击重新加载。",
          onRetryHub: () => {},
          onNavigateTab: () => {},
        }),
      }),
    );

    expect(errorHtml).toContain('data-testid="parent-hub-error-alert"');
    expect(errorHtml).toContain('data-testid="parent-hub-retry-btn"');
    expect(errorHtml).not.toContain('data-testid="parent-today-companion-section"');
  });

  it("ParentWeeklyReportView 指标卡显示 67% 而非 6700%，且 findChildAutoWeeklyReportWorkflow 严格按 studentId 匹配", () => {
    const child = { ...createMockChild("stu_rep", "林小满", "初二(1)班"), attendanceRate: 67 };
    const report67: ParentWeeklyReportWithChecklist = {
      id: "rep_67",
      studentUserId: "stu_rep",
      parentUserId: "u_parent",
      locale: "zh-CN",
      weekStart: "2026-12-17",
      weekEnd: "2026-12-23",
      title: "林小满第 16 周成长周报",
      summary: "本周稳步前进。",
      highlights: ["课堂专注度提升"],
      weakPoints: [],
      studyHabits: [],
      parentTips: [],
      metricsSnapshot: {
        attendanceRate: 66.7,
        presentCount: 2,
        lateCount: 0,
        absentCount: 1,
        excusedCount: 0,
        averageScore: null,
        completedAssignments: 4,
        totalAssignments: 5,
        gradedAssignments: 4,
        totalMistakes: 2,
        masteredMistakes: 2,
        reviewingMistakes: 0,
        unmasteredMistakes: 0,
        previousPeriod: {
          weekStart: "2026-12-10",
          weekEnd: "2026-12-16",
          attendanceRate: 80,
          attendanceRecordsCount: 5,
          completedAssignments: 4,
          totalAssignments: 5,
          averageScore: null,
          totalMistakes: 2,
          masteredMistakes: 1,
        },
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
          reports: [report67],
        }),
      }),
    );

    expect(html).toContain("67%");
    expect(html).not.toContain("6700%");
    expect(html).not.toContain("8000%");

    const wfA: AgentWorkflowItem = {
      id: "wf_a",
      schoolId: "sch_01",
      userId: "u_parent",
      role: "parent",
      studentId: "stu_a",
      classId: null,
      name: "A 自动周报",
      templateType: "parent_weekly_growth_brief",
      cronExpr: "0 19 * * 5",
      timezone: "Asia/Shanghai",
      customPrompt: "",
      enabled: true,
      lastRunAt: null,
      lastRunStatus: null,
      lastRunId: null,
      lastSessionId: null,
      lastErrorMessage: null,
      nextRunAt: null,
      createdAt: "2026-12-20T00:00:00Z",
      updatedAt: "2026-12-20T00:00:00Z",
    };
    expect(findChildAutoWeeklyReportWorkflow([wfA], "stu_a")?.id).toBe("wf_a");
    expect(findChildAutoWeeklyReportWorkflow([wfA], "stu_b")).toBeNull();
    expect(findChildAutoWeeklyReportWorkflow([wfA], "")).toBeNull();
  });

  it("Wave 72E：无分科数据时展示诚实空态而非假学科图表，错题巩固率正确展示较上周环比，且定时周报使用浏览器时区", () => {
    const child = createMockChild("stu_72e", "林小满", "初二(1)班");
    const baseReport: ParentWeeklyReportWithChecklist = {
      id: "rep_72e",
      studentUserId: "stu_72e",
      parentUserId: "u_parent",
      locale: "zh-CN",
      weekStart: "2026-12-21",
      weekEnd: "2026-12-27",
      title: "林小满成长周报",
      summary: "本周节奏稳定，错题巩固有进步。",
      highlights: ["数学课主动上台讲解"],
      weakPoints: ["英语听力细节需加强"],
      studyHabits: [],
      parentTips: ["家长自定义陪伴备注：周末一起复盘错题"],
      metricsSnapshot: {
        attendanceRate: 100,
        presentCount: 5,
        lateCount: 0,
        absentCount: 0,
        excusedCount: 0,
        averageScore: 91,
        completedAssignments: 5,
        totalAssignments: 5,
        gradedAssignments: 5,
        totalMistakes: 4,
        masteredMistakes: 3, // 75%
        reviewingMistakes: 1,
        unmasteredMistakes: 0,
        previousPeriod: {
          weekStart: "2026-12-14",
          weekEnd: "2026-12-20",
          attendanceRate: 100,
          attendanceRecordsCount: 5,
          completedAssignments: 4,
          totalAssignments: 5,
          averageScore: 88,
          totalMistakes: 4,
          masteredMistakes: 2, // 50% -> +25%
        },
        parentActionItems: [
          {
            id: "act_1",
            title: "轻松聊一聊本周收获",
            durationMinutes: 10,
            openingScript: "这周哪道题最有成就感？",
          },
        ],
      },
      aiProvider: null,
      aiModel: null,
      usedFallback: false,
      createdAt: "2026-12-27",
      checklistState: [],
    };

    // 1. 无 subjectBreakdown：渲染诚实空态，不含硬编码假数据；展示正环比 +25%；同时可见 parentTips
    const emptySubjectHtml = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(ParentWeeklyReportView, {
          activeChild: child,
          reports: [baseReport],
        }),
      }),
    );
    expect(emptySubjectHtml).toContain('data-testid="weekly-report-subject-empty"');
    expect(emptySubjectHtml).toContain("本周暂无分科作业统计");
    expect(emptySubjectHtml).not.toContain(">92<");
    expect(emptySubjectHtml).not.toContain(">96<");
    expect(emptySubjectHtml).toContain('data-testid="weekly-report-mistake-wow"');
    expect(emptySubjectHtml).toContain("较上周 +25%");
    expect(emptySubjectHtml).toContain('data-testid="weekly-report-parent-tips"');
    expect(emptySubjectHtml).toContain("家长自定义陪伴备注：周末一起复盘错题");

    // 2. 负环比与持平场景
    const downReport: ParentWeeklyReportWithChecklist = {
      ...baseReport,
      id: "rep_72e_down",
      metricsSnapshot: {
        ...baseReport.metricsSnapshot,
        totalMistakes: 4,
        masteredMistakes: 1, // 25% vs prev 50% -> -25%
      },
    };
    const downHtml = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(ParentWeeklyReportView, {
          activeChild: child,
          reports: [downReport],
        }),
      }),
    );
    expect(downHtml).toContain("较上周 -25%");

    const flatReport: ParentWeeklyReportWithChecklist = {
      ...baseReport,
      id: "rep_72e_flat",
      metricsSnapshot: {
        ...baseReport.metricsSnapshot,
        totalMistakes: 4,
        masteredMistakes: 2, // 50% vs prev 50% -> 持平
      },
    };
    const flatHtml = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(ParentWeeklyReportView, {
          activeChild: child,
          reports: [flatReport],
        }),
      }),
    );
    expect(flatHtml).toContain("与上周持平");

    // 3. 上周期无错题时不展示误导性环比；有真实 subjectBreakdown 时展示图表而非空态
    const noPrevMistakesReport: ParentWeeklyReportWithChecklist = {
      ...baseReport,
      id: "rep_72e_real_subj",
      metricsSnapshot: {
        ...baseReport.metricsSnapshot,
        subjectBreakdown: [
          {
            subjectZh: "物理",
            subjectEn: "Physics",
            totalAssignments: 4,
            completedAssignments: 3,
            gradedAssignments: 3,
            averageScore: 86,
            totalMistakes: 1,
            masteredMistakes: 1,
          },
        ],
        previousPeriod: {
          ...baseReport.metricsSnapshot.previousPeriod!,
          totalMistakes: 0,
          masteredMistakes: 0,
        },
      },
    };
    const realSubjHtml = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(ParentWeeklyReportView, {
          activeChild: child,
          reports: [noPrevMistakesReport],
        }),
      }),
    );
    expect(realSubjHtml).not.toContain('data-testid="weekly-report-subject-empty"');
    expect(realSubjHtml).toContain("物理");
    expect(realSubjHtml).not.toContain('data-testid="weekly-report-mistake-wow"');

    // 4. 静态源码护栏：草稿真持久化 + 零假兜底 + 浏览器时区
    const weeklySrc = readClient("features/parent/ParentWeeklyReportView.tsx");
    expect(weeklySrc).toContain("updateParentWeeklyReportApi");
    expect(weeklySrc).not.toContain("id: `weekly-draft-");
    expect(weeklySrc).not.toContain('aiProvider: "inline-draft"');
    expect(weeklySrc).toContain("getBrowserTimezone()");
    expect(weeklySrc).not.toContain('timezone: "Asia/Shanghai"');
  });
});
