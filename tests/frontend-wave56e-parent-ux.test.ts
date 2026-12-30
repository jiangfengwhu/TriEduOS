import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SandboxProvider } from "../src/client/context/SandboxContext";
import { ParentOverviewView } from "../src/client/features/parent/ParentOverviewView";
import {
  applyLeaveReasonChip,
  LEAVE_DURATION_OPTIONS,
  LEAVE_REASON_QUICK_CHIPS,
  LEAVE_TYPE_OPTIONS,
  ParentTimetableNoticesView,
  resolveTimetableSlotLeaveDuration,
} from "../src/client/features/parent/ParentTimetableNoticesView";
import { ParentWorkbench } from "../src/client/features/workspaces/ParentWorkbench";
import type {
  AnnouncementItem,
  LinkedChildSummary,
  ParentChildHubResponse,
  StudentTimetableSlot,
  WorkspaceDashboardResponse,
} from "../src/shared/types";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

function createMockChild(id: string, name: string, className: string): LinkedChildSummary {
  return {
    studentId: id,
    displayName: name,
    displayNameEn: name,
    relationship: "mother",
    className,
    classNameEn: className,
    attendanceRate: 0.98,
    completedAssignments: 9,
    totalAssignments: 10,
    averageScore: 93,
  };
}

function createMockWorkspace(children: LinkedChildSummary[]): WorkspaceDashboardResponse {
  return {
    role: "parent",
    currentUser: {
      id: "u_parent_56e",
      role: "parent",
      displayName: "林妈妈",
      displayNameEn: "Lin Mom",
      email: "parent56e@example.test",
    },
    school: {
      id: "sch_01",
      name: "三元示范学校",
      nameEn: "TriEdu Demo School",
    },
    linkedChildren: children,
  } as unknown as WorkspaceDashboardResponse;
}

function createMockAnnouncement(
  id: string,
  titleZh: string,
  acknowledgedByMe: boolean,
  isPinned = false,
): AnnouncementItem {
  return {
    id,
    classId: "cls_01",
    audience: "parents",
    titleZh,
    titleEn: titleZh,
    bodyZh: `${titleZh}的正文摘要，请家长知悉并确认回执。`,
    bodyEn: `${titleZh} summary`,
    priority: "normal",
    isPinned,
    authorName: "张老师",
    authorNameEn: "Teacher Zhang",
    publishedAt: "2026-12-23T08:00:00Z",
    acknowledgedByMe,
  };
}

function createMockHub(
  studentId: string,
  displayName: string,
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
          comment: "今天清晰讲完了几何辅助线思路！",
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
    timeline: [],
    todayDateKey: "2026-12-23",
    ...overrides,
  };
}

describe("Wave 56E：家长端单子女界面瘦身与高频动作低摩擦重构", () => {
  it("需求 1：单子女场景不渲染占高多子女 kraft 切换条，改用轻量信息条；多子女场景保留切换器", () => {
    const childA = createMockChild("stu_a", "林小满", "初二(1)班");
    const childB = createMockChild("stu_b", "林小夏", "初一(3)班");

    const singleChildHtml = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(ParentWorkbench, {
          workspace: createMockWorkspace([childA]),
          activeTab: "overview",
          onSelectTab: () => {},
        }),
      }),
    );

    expect(singleChildHtml).not.toContain('data-testid="parent-child-switcher"');
    expect(singleChildHtml).toContain('data-testid="parent-single-child-bar"');
    expect(singleChildHtml).toContain("林小满");
    expect(singleChildHtml).toContain("初二(1)班");
    expect(singleChildHtml).toContain('data-testid="parent-link-child-button"');
    expect(singleChildHtml).toContain("关联孩子");

    const multiChildHtml = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(ParentWorkbench, {
          workspace: createMockWorkspace([childA, childB]),
          activeTab: "overview",
          onSelectTab: () => {},
        }),
      }),
    );

    expect(multiChildHtml).toContain('data-testid="parent-child-switcher"');
    expect(multiChildHtml).not.toContain('data-testid="parent-single-child-bar"');
    expect(multiChildHtml).toContain("林小满");
    expect(multiChildHtml).toContain("林小夏");
    expect(multiChildHtml).toContain('data-testid="parent-link-child-button"');
  });

  it("需求 2：总览页 5 列卡存在未读通知时展示紧凑条数摘要与「前往处理通知回执」直达入口，全部已读时呈现安稳空态", () => {
    const child = createMockChild("stu_a", "林小满", "初二(1)班");
    const unreadHub = createMockHub("stu_a", "林小满", {
      announcements: [
        createMockAnnouncement("ann_1", "期末家长会安排通知", false, true),
        createMockAnnouncement("ann_2", "冬季校服征订回执", false),
        createMockAnnouncement("ann_3", "元旦假期安全提示", false),
        createMockAnnouncement("ann_4", "第四条待回执通知", false),
        createMockAnnouncement("ann_5", "已确认的历史通知", true),
      ],
    });

    const unreadHtml = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(ParentOverviewView, {
          workspace: createMockWorkspace([child]),
          activeChild: child,
          hub: unreadHub,
          onNavigateTab: () => {},
        }),
      }),
    );

    expect(unreadHtml).toContain('data-testid="parent-overview-notices-card"');
    expect(unreadHtml).toContain('data-testid="parent-overview-unread-count"');
    expect(unreadHtml).toContain("4 条未读");
    expect(unreadHtml).toContain('data-testid="parent-overview-go-notices-btn"');
    expect(unreadHtml).toContain("查看全部通知与讨论");
    expect(unreadHtml).toContain('data-testid="parent-overview-ack-all-btn"');
    expect(unreadHtml).toContain('data-testid="parent-overview-ack-ann_1"');
    expect(unreadHtml).toContain("期末家长会安排通知");
    expect(unreadHtml).toContain("冬季校服征订回执");
    expect(unreadHtml).toContain("元旦假期安全提示");
    expect(unreadHtml).toContain("第四条待回执通知");

    const allClearHub = createMockHub("stu_a", "林小满", {
      announcements: [createMockAnnouncement("ann_5", "已确认的历史通知", true)],
    });

    const allClearHtml = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(ParentOverviewView, {
          workspace: createMockWorkspace([child]),
          activeChild: child,
          hub: allClearHub,
          onNavigateTab: () => {},
        }),
      }),
    );

    expect(allClearHtml).not.toContain('data-testid="parent-overview-notices-card"');
    expect(allClearHtml).not.toContain("ALL CLEAR");
    expect(allClearHtml).not.toContain("翻开本周成长周报");
    expect(allClearHtml).not.toContain("给班主任写信");
    expect(allClearHtml).not.toContain('data-testid="parent-overview-go-notices-btn"');
  });

  it("需求 2：课堂表扬便签墙移除全屏模态 Dialog，改为原地便签输入并经沙盒写保护与跨子女草稿重置", () => {
    const overviewSrc = readClient("features/parent/ParentOverviewView.tsx");
    const sharedSrc = readClient("features/parent/shared.tsx");
    expect(overviewSrc).not.toContain("@/components/ui/dialog");
    expect(overviewSrc).not.toContain("<Dialog");
    expect(overviewSrc).toContain("editingNoteId");
    expect(overviewSrc).toContain('data-inline-note-editor="true"');
    expect(overviewSrc).toContain("maxLength={200}");
    expect(overviewSrc).toContain("贴到书桌");
    expect(overviewSrc).toContain("setEditingNoteId(null)");
    expect(overviewSrc).toContain("ParentNoticeAckCardList");
    expect(sharedSrc).toContain("setLocalAckedIds({})");
    expect(sharedSrc).toContain('guardWrite("确认班级通知已读回执")');
    expect(sharedSrc).toContain('guardWrite("一键确认全部通知已读回执")');
    expect(overviewSrc).toContain('guardWrite("给孩子发送温暖鼓励")');
  });

  it("需求 3：课表通知页移除重复考勤四宫格，支持交互式课表请假预填、分段胶囊与快捷事由芯片及批量回执", () => {
    expect(resolveTimetableSlotLeaveDuration("08:00")).toBe("morning");
    expect(resolveTimetableSlotLeaveDuration("11:45")).toBe("morning");
    expect(resolveTimetableSlotLeaveDuration("12:00")).toBe("afternoon");
    expect(resolveTimetableSlotLeaveDuration("14:30")).toBe("afternoon");
    expect(resolveTimetableSlotLeaveDuration(undefined)).toBe("morning");

    expect(LEAVE_TYPE_OPTIONS.map((o) => o.value)).toEqual(["sick", "personal"]);
    expect(LEAVE_DURATION_OPTIONS.map((o) => o.value)).toEqual(["full_day", "morning", "afternoon"]);
    expect(LEAVE_REASON_QUICK_CHIPS.length).toBeGreaterThanOrEqual(4);
    expect(LEAVE_REASON_QUICK_CHIPS.length).toBeLessThanOrEqual(6);

    expect(applyLeaveReasonChip("", "发烧/感冒就医")).toBe("发烧/感冒就医");
    expect(applyLeaveReasonChip("发烧/感冒就医", "发烧/感冒就医")).toBe("发烧/感冒就医");
    expect(applyLeaveReasonChip("发烧/感冒就医", "复诊检查")).toBe("发烧/感冒就医，复诊检查");

    const slots: StudentTimetableSlot[] = [
      {
        id: "slot_am",
        classId: "cls_01",
        className: "初二(1)班",
        classNameEn: "Grade 8 Class 1",
        teacherUserId: "t_1",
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
      {
        id: "slot_pm",
        classId: "cls_01",
        className: "初二(1)班",
        classNameEn: "Grade 8 Class 1",
        teacherUserId: "t_2",
        teacherName: "陈老师",
        dayOfWeek: "Wed",
        periodLabel: "第 5 节",
        startTime: "14:00",
        endTime: "14:45",
        subject: "物理",
        room: "305",
        note: "",
        createdAt: "2026-09-01T00:00:00Z",
        updatedAt: "2026-09-01T00:00:00Z",
      },
    ];

    const child = createMockChild("stu_a", "林小满", "初二(1)班");
    const hub = createMockHub("stu_a", "林小满", {
      timetable: slots,
      announcements: [
        createMockAnnouncement("ann_1", "春游安全通知", false),
        createMockAnnouncement("ann_2", "疫苗接种回执", false),
      ],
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

    // 移除重复的近期考勤统计卡
    expect(html).not.toContain("近期考勤统计卡");
    expect(html).toContain('data-testid="parent-leave-progress-section"');

    // 星期表头可点击发起全天请假，上午/下午课程格可点击发起对应时段请假
    expect(html).toContain('data-testid="timetable-day-leave-Wed"');
    expect(html).toContain('data-leave-date="2026-12-23"');
    expect(html).toContain('data-testid="timetable-slot-leave-Wed-slot_am"');
    expect(html).toContain('data-leave-slot="morning"');
    expect(html).toContain('data-testid="timetable-slot-leave-Wed-slot_pm"');
    expect(html).toContain('data-leave-slot="afternoon"');

    // 课表页纯净聚焦周课表与请假（无冗余三段 Tabs）；通知与家长会已归位至家校沟通中心
    expect(html).not.toContain('data-testid="parent-timetable-section-tabs"');
    expect(html).not.toContain('data-testid="parent-timetable-tab-conference"');
    expect(html).not.toContain('data-testid="parent-timetable-tab-notices"');

    // 源码结构校验：内联可折叠请假表单、单日默认+跨天开关、分段胶囊、多班 Select、快捷事由芯片、沙盒写保护、无本地 new Date(
    const timetableSrc = readClient("features/parent/ParentTimetableNoticesView.tsx");
    const messagesSrc = readClient("features/parent/ParentMessagesView.tsx");
    expect(timetableSrc).toContain('data-testid="parent-inline-leave-form"');
    expect(timetableSrc).toContain('data-testid="leave-multiday-toggle"');
    expect(timetableSrc).toContain('data-testid="leave-class-select"');
    expect(timetableSrc).toContain('data-testid="leave-type-segmented"');
    expect(timetableSrc).toContain('data-testid="leave-slot-segmented"');
    expect(timetableSrc).toContain('data-testid="leave-reason-chips"');
    expect(timetableSrc).toContain('guardWrite("提交请假申请")');
    expect(timetableSrc).not.toContain("new Date(");
    expect(messagesSrc).toContain("useParentNoticeAck");
    expect(messagesSrc).toContain('data-testid="parent-messages-section-tabs"');
    expect(messagesSrc).toContain('data-testid="messages-ack-all-notices-btn"');
  });
});
