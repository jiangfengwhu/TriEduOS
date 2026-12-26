import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ParentOverviewTimelinePanel } from "../src/client/components/parent/ParentOverviewTimelinePanel";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import { I18nProvider } from "../src/client/i18n/context";
import { createDefaultAISettings } from "../src/client/lib/ai-settings";
import {
  clearWorkspacePrefetch,
  fetchOrRefreshParentUnifiedFeed,
  getCachedParentChildHub,
  getCachedParentUnifiedFeed,
  invalidateParentChildHubPrefetch,
  setCachedParentChildHub,
} from "../src/client/lib/workspace-prefetch";
import { ThemeProvider } from "../src/client/theme/context";
import { ParentWorkspace } from "../src/client/views/ParentWorkspace";
import type {
  ParentChildHubResponse,
  ParentUnifiedFeedResponse,
  WorkspaceDashboardResponse,
} from "../src/shared/types";

const mockAISettings = createDefaultAISettings();

function makeDashboard(childCount: 1 | 2): WorkspaceDashboardResponse {
  const children = [
    {
      studentId: "stu-a",
      displayName: "张宇涵",
      displayNameEn: "Yuhan Zhang",
      className: "八年级2班",
      classNameEn: "Grade 8 Class 2",
      relationship: "father" as const,
      attendanceRate: 96,
      averageScore: 88,
      completedAssignments: 4,
      totalAssignments: 5,
    },
    ...(childCount === 2
      ? [
          {
            studentId: "stu-b",
            displayName: "张宇轩",
            displayNameEn: "Yuxuan Zhang",
            className: "五年级1班",
            classNameEn: "Grade 5 Class 1",
            relationship: "father" as const,
            attendanceRate: 92,
            averageScore: 91,
            completedAssignments: 3,
            totalAssignments: 4,
          },
        ]
      : []),
  ];

  return {
    role: "parent",
    dataSource: "postgres",
    school: {
      id: "sch-1",
      name: "实验中学",
      nameEn: "Experimental Middle School",
      code: "EXP-01",
    },
    currentUser: {
      id: "par-1",
      role: "parent",
      displayName: "张伟",
      displayNameEn: "Wei Zhang",
    },
    stats: {
      primaryCount: 88,
      secondaryCount: 4,
      tertiaryValue: "96%",
      quaternaryCount: 90,
    },
    classes: [],
    courses: [],
    assignments: [],
    announcements: [],
    attendance: [],
    materials: [],
    messages: [],
    childSummary: children[0],
    linkedChildren: children,
  };
}

function makeMockUnifiedFeed(): ParentUnifiedFeedResponse {
  const nowIso = new Date().toISOString();
  return {
    children: [
      {
        studentId: "stu-a",
        displayName: "张宇涵",
        displayNameEn: "Yuhan Zhang",
        relationship: "father",
        className: "八年级2班",
        classNameEn: "Grade 8 Class 2",
        attendanceSummary: { total: 10, present: 9, late: 1, absent: 0, excused: 0, rate: 90 },
        assignmentSummary: {
          total: 5,
          completed: 4,
          graded: 2,
          pending: 1,
          returned: 0,
          averageScore: 82,
        },
      },
      {
        studentId: "stu-b",
        displayName: "张宇轩",
        displayNameEn: "Yuxuan Zhang",
        relationship: "father",
        className: "五年级1班",
        classNameEn: "Grade 5 Class 1",
        attendanceSummary: { total: 10, present: 10, late: 0, absent: 0, excused: 0, rate: 100 },
        assignmentSummary: {
          total: 4,
          completed: 4,
          graded: 2,
          pending: 0,
          returned: 0,
          averageScore: 93,
        },
      },
    ],
    todayTodoAssignments: [
      {
        id: "asg-1",
        studentId: "stu-a",
        childName: "张宇涵",
        childNameEn: "Yuhan Zhang",
        classId: "cls-1",
        className: "八年级2班",
        classNameEn: "Grade 8 Class 2",
        courseId: "crs-1",
        courseNameZh: "数学",
        courseNameEn: "Math",
        titleZh: "二次函数巩固练习",
        titleEn: "Quadratic Practice",
        assignmentType: "homework",
        dueAt: nowIso,
        maxScore: 100,
        submissionStatus: "pending",
        isOverdue: false,
        isDueToday: true,
      },
    ],
    attendanceSummaries: [
      {
        studentId: "stu-a",
        childName: "张宇涵",
        childNameEn: "Yuhan Zhang",
        className: "八年级2班",
        classNameEn: "Grade 8 Class 2",
        total: 10,
        present: 9,
        late: 1,
        absent: 0,
        excused: 0,
        rate: 90,
      },
      {
        studentId: "stu-b",
        childName: "张宇轩",
        childNameEn: "Yuxuan Zhang",
        className: "五年级1班",
        classNameEn: "Grade 5 Class 1",
        total: 10,
        present: 10,
        late: 0,
        absent: 0,
        excused: 0,
        rate: 100,
      },
    ],
    announcements: [],
    timeline: [
      {
        id: "tl_asg_stu-a_1",
        type: "grade",
        timestamp: nowIso,
        titleZh: "期中数学随堂测验",
        titleEn: "Midterm Math Quiz",
        detailZh: "数学已完成批改，得分 36/50。",
        detailEn: "Math graded: 36/50.",
        badgeZh: "36/50",
        badgeEn: "36/50",
        tone: "rose",
        actionHint: "low_score",
        classId: "cls-1",
        className: "八年级2班",
        classNameEn: "Grade 8 Class 2",
        studentId: "stu-a",
        childName: "张宇涵",
        childNameEn: "Yuhan Zhang",
        subject: "数学",
      },
      {
        id: "tl_ann_school_1",
        type: "announcement",
        timestamp: nowIso,
        titleZh: "全校秋季运动会通知",
        titleEn: "School Sports Day",
        detailZh: "本周五上午举行全校运动会。",
        detailEn: "Sports day this Friday morning.",
        badgeZh: "校园公告",
        badgeEn: "Notice",
        tone: "indigo",
        announcementId: "ann-school-1",
        acknowledgedByMe: false,
        acknowledgedAt: null,
      },
    ],
    summary: {
      childCount: 2,
      pendingAssignments: 1,
      dueTodayAssignments: 1,
      overdueAssignments: 0,
      returnedAssignments: 0,
      attendanceRate: 95,
      absentCount: 0,
      lateCount: 1,
      unreadAnnouncements: 1,
      lowScoreCount: 1,
      gradeThreshold: 80,
    },
  };
}

afterEach(() => {
  clearWorkspacePrefetch();
  vi.restoreAllMocks();
});

describe("家长端多孩统一动态流、无闪烁快照缓存与低分预警呈现", () => {
  it("workspace-prefetch 严格按 userId::studentId 隔离单孩 Hub 快照，并缓存与清理聚合动态流", async () => {
    const hubA = { child: { studentId: "stu-a" } } as unknown as ParentChildHubResponse;
    const hubB = { child: { studentId: "stu-b" } } as unknown as ParentChildHubResponse;

    setCachedParentChildHub("par-1", "stu-a", hubA);
    setCachedParentChildHub("par-1", "stu-b", hubB);

    expect(getCachedParentChildHub("par-1", "stu-a")).toBe(hubA);
    expect(getCachedParentChildHub("par-1", "stu-b")).toBe(hubB);
    expect(getCachedParentChildHub("par-2", "stu-a")).toBeNull();

    const feed = makeMockUnifiedFeed();
    const fetcher = vi.fn().mockResolvedValue(feed);
    const loaded = await fetchOrRefreshParentUnifiedFeed("par-1", undefined, { fetcher });
    expect(loaded).toBe(feed);
    expect(getCachedParentUnifiedFeed("par-1")).toBe(feed);

    invalidateParentChildHubPrefetch("par-1", "stu-a");
    expect(getCachedParentChildHub("par-1", "stu-a")).toBeNull();
    expect(getCachedParentChildHub("par-1", "stu-b")).toBe(hubB);
    expect(getCachedParentUnifiedFeed("par-1")).toBeNull();
  });

  it("多孩家长（>=2 名子女）展示「全部孩子」聚合切换入口，单孩家长保持精简不展示冗余按钮", () => {
    const multiHtml = renderToStaticMarkup(
      createElement(
        ThemeProvider,
        null,
        createElement(
          I18nProvider,
          null,
          createElement(
            ConfirmProvider,
            null,
            createElement(ParentWorkspace, {
              activeTab: "overview",
              dashboard: makeDashboard(2),
              aiSettings: mockAISettings,
              selectedChildId: "stu-a",
              onSelectChild: () => {},
              onRefresh: async () => {},
            }),
          ),
        ),
      ),
    );

    expect(multiHtml).toContain('data-testid="parent-overview-child-switcher"');
    expect(multiHtml).toContain('data-testid="parent-switch-all-children-btn"');
    expect(multiHtml).toContain("全部孩子");

    const singleHtml = renderToStaticMarkup(
      createElement(
        ThemeProvider,
        null,
        createElement(
          I18nProvider,
          null,
          createElement(
            ConfirmProvider,
            null,
            createElement(ParentWorkspace, {
              activeTab: "overview",
              dashboard: makeDashboard(1),
              aiSettings: mockAISettings,
              selectedChildId: "stu-a",
              onSelectChild: () => {},
              onRefresh: async () => {},
            }),
          ),
        ),
      ),
    );

    expect(singleHtml).not.toContain('data-testid="parent-switch-all-children-btn"');
    expect(singleHtml).not.toContain('data-testid="parent-overview-child-switcher"');
  });

  it("ParentWorkspace 切换子女时不再无条件执行 setHub(null) 导致整页空白闪烁", () => {
    const workspaceSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/views/ParentWorkspace.tsx"),
      "utf8",
    );
    expect(workspaceSrc).toContain("getCachedParentChildHub(");
    expect(workspaceSrc).toContain("fetchOrRefreshParentUnifiedFeed(");
    expect(workspaceSrc).not.toContain(
      "Immediately clear previous child's hub snapshot",
    );
  });

  it("ParentOverviewTimelinePanel 聚合视图渲染子女姓名/班级徽章、全校公告去重标识、快捷筛选与低分预警卡片", () => {
    const feed = makeMockUnifiedFeed();
    const html = renderToStaticMarkup(
      createElement(
        ThemeProvider,
        null,
        createElement(
          I18nProvider,
          null,
          createElement(ParentOverviewTimelinePanel, {
            hub: null,
            loading: false,
            hasLinkedChild: true,
            unifiedMode: true,
            unifiedFeed: feed,
            unifiedLoading: false,
            onChildLinked: async () => {},
            onContactTeacher: () => {},
            onSelectChildFromFeed: () => {},
          }),
        ),
      ),
    );

    expect(html).toContain('data-testid="parent-unified-feed-panel"');
    expect(html).toContain('data-testid="parent-unified-child-filter"');
    expect(html).toContain('data-testid="parent-unified-filter-all"');
    expect(html).toContain('data-testid="parent-unified-filter-stu-a"');
    expect(html).toContain('data-testid="parent-unified-filter-stu-b"');
    expect(html).toContain('data-testid="parent-feed-child-badge"');
    expect(html).toContain("张宇涵");
    expect(html).toContain("八年级2班");
    expect(html).toContain('data-testid="parent-feed-schoolwide-badge"');
    expect(html).toContain("全校公告");
    expect(html).toContain('data-testid="parent-low-score-badge"');
    expect(html).toContain("低分关注");
    expect(html).toContain('data-testid="parent-unified-todo-list"');
    expect(html).toContain("二次函数巩固练习");
  });
});
