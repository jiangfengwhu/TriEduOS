import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type {
  AgentPendingActionItem,
  AgentResultCard,
  AgentRunStepItem,
  HomeSchoolContactTeacher,
  LeaveRequest,
  LinkedChildSummary,
  ParentChildHubResponse,
  WorkspaceDashboardResponse,
} from "../src/shared/types";
import type { ParentWeeklyReportWithChecklist } from "../src/client/api";
import { SandboxProvider } from "../src/client/context/SandboxContext";
import { InkProvider } from "../src/client/lib/ink/react";
import { InlineContextualAgentBar } from "../src/client/features/agent/InlineContextualAgentBar";
import { ParentMessagesView } from "../src/client/features/parent/ParentMessagesView";
import { ParentOverviewView } from "../src/client/features/parent/ParentOverviewView";
import { ParentTimetableNoticesView } from "../src/client/features/parent/ParentTimetableNoticesView";
import { ParentWeeklyReportView } from "../src/client/features/parent/ParentWeeklyReportView";
import { normalizeParentTab } from "../src/client/features/parent/shared";
import { ParentWorkbench } from "../src/client/features/workspaces/ParentWorkbench";

const CLIENT_ROOT = path.resolve(__dirname, "../src/client");
const FEATURES_DIR = path.resolve(CLIENT_ROOT, "features");
const PARENT_DIR = path.resolve(FEATURES_DIR, "parent");
const AGENT_DIR = path.resolve(FEATURES_DIR, "agent");

function collectTsxFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsxFiles(full));
    } else if (entry.name.endsWith(".tsx") || entry.name.endsWith(".ts")) {
      results.push(full);
    }
  }
  return results;
}

const mockChild: LinkedChildSummary = {
  studentId: "stu-lin-01",
  displayName: "林知夏",
  displayNameEn: "Lin Zhixia",
  relationship: "mother",
  className: "九年级(1)班",
  classNameEn: "Grade 9 Class 1",
  attendanceRate: 0.98,
  completedAssignments: 11,
  totalAssignments: 12,
  averageScore: 91,
};

function buildMockParentWorkspace(linked = true): WorkspaceDashboardResponse {
  return {
    role: "parent",
    dataSource: "postgres",
    school: {
      id: "sch-01",
      name: "三元示范中学",
      nameEn: "TriEdu Demo High School",
      code: "SYZX",
    },
    currentUser: {
      id: "par-lin-01",
      displayName: "林知夏妈妈",
      displayNameEn: "Lin's Mother",
      role: "parent",
    },
    stats: {
      primaryCount: linked ? 1 : 0,
      secondaryCount: 3,
      tertiaryValue: "98%",
      quaternaryCount: 2,
    },
    classes: [],
    courses: [],
    assignments: [],
    attendance: [],
    announcements: [],
    messages: [],
    materials: [],
    linkedChildren: linked ? [mockChild] : [],
    childSummary: linked
      ? {
          studentId: mockChild.studentId,
          displayName: mockChild.displayName,
          displayNameEn: mockChild.displayNameEn,
          className: mockChild.className,
          classNameEn: mockChild.classNameEn,
          attendanceRate: mockChild.attendanceRate,
          completedAssignments: mockChild.completedAssignments,
          totalAssignments: mockChild.totalAssignments,
          averageScore: mockChild.averageScore,
        }
      : undefined,
  } as unknown as WorkspaceDashboardResponse;
}

const mockHub: ParentChildHubResponse = {
  child: {
    studentId: mockChild.studentId,
    displayName: mockChild.displayName,
    displayNameEn: mockChild.displayNameEn,
    relationship: "mother",
    className: mockChild.className,
    classNameEn: mockChild.classNameEn,
  },
  enrolledClasses: [],
  attendanceSummary: {
    total: 20,
    present: 19,
    late: 0,
    absent: 0,
    excused: 1,
    rate: 0.95,
  },
  attendanceRecords: [],
  assignmentSummary: {
    total: 12,
    completed: 11,
    graded: 10,
    pending: 1,
    averageScore: 91,
  },
  assignments: [],
  mistakesSummary: {
    total: 10,
    mastered: 7,
    reviewing: 2,
    unmastered: 1,
    masteryRate: 0.7,
    bySubject: [],
  },
  timetable: [
    {
      id: "slot-1",
      schoolId: "sch-01",
      classId: "cls-9a",
      className: "九年级(1)班",
      classNameEn: "Grade 9 Class 1",
      dayOfWeek: "Mon",
      periodLabel: "第 1 节",
      startTime: "08:00",
      endTime: "08:45",
      subject: "数学",
      teacherName: "陈启明",
      room: "教学楼 301",
      overrideType: "substitute",
      overrideTeacherName: "周晓岚",
    } as unknown as ParentChildHubResponse["timetable"][number],
  ],
  announcements: [
    {
      id: "ann-p-1",
      classId: "cls-9a",
      titleZh: "本周五家长开放日与课堂观摩邀请",
      bodyZh: "欢迎各位家长于周五上午 9:00 到班观摩数学与物理实验课，并请在线确认回执。",
      isPinned: true,
      acknowledgedByMe: false,
      publishedAt: "2026-12-26T08:30:00Z",
    } as unknown as ParentChildHubResponse["announcements"][number],
  ],
  classroomHighlights: {
    weeklyPraiseCount: 3,
    todayPraiseCount: 1,
    totalFlowerCount: 4,
    items: [
      {
        id: "hl-1",
        classId: "cls-9a",
        className: "九年级(1)班",
        classNameEn: "Grade 9 Class 1",
        subject: "数学",
        teacherName: "陈启明",
        teacherNameEn: "Chen Qiming",
        labelZh: "课堂主动板演解题",
        labelEn: "Active Board Solution",
        delta: 2,
        comment: "用配方法清晰讲解了二次函数顶点坐标的推导步骤，全班鼓掌！",
        createdAt: "2026-12-26T09:15:00Z",
        encouragement: {
          totalCount: 2,
          flowerCount: 1,
          heartCount: 0,
          clapCount: 1,
          recentNotes: [],
        },
      },
    ],
  },
  timeline: [
    {
      id: "tl-1",
      type: "praise",
      timestamp: "2026-12-26T09:15:00Z",
      titleZh: "数学课收获表扬：课堂主动板演解题",
      titleEn: "Classroom Praise",
      detailZh: "陈启明老师点赞了二次函数顶点式推导。",
      detailEn: "Praised by Teacher Chen.",
      badgeZh: "课堂闪光",
      badgeEn: "Highlight",
      tone: "emerald",
    },
  ],
};

const mockWeeklyReport: ParentWeeklyReportWithChecklist = {
  id: "rep-2026-w52",
  studentUserId: mockChild.studentId,
  parentUserId: "par-lin-01",
  locale: "zh-CN",
  weekStart: "2026-12-21",
  weekEnd: "2026-12-27",
  title: "林知夏 第 17 周温暖成长周报",
  summary: "本周知夏在数学几何与函数复习中表现非常专注，作业按时率高，课堂互动更加自信。",
  highlights: ["数学课主动上台板演配方法解题，思路条理清晰。"],
  weakPoints: ["圆周角综合题的辅助线构造可再搭配 2 道变式题巩固。"],
  studyHabits: ["晚自习前能主动整理错题活页本。"],
  parentTips: ["今晚可以请孩子当一次小老师，讲讲数学课上画抛物线的小窍门。"],
  metricsSnapshot: {
    attendanceRate: 0.98,
    presentCount: 19,
    lateCount: 0,
    absentCount: 0,
    excusedCount: 1,
    averageScore: 91,
    completedAssignments: 11,
    totalAssignments: 12,
    gradedAssignments: 10,
    totalMistakes: 10,
    masteredMistakes: 7,
    reviewingMistakes: 2,
    unmasteredMistakes: 1,
    subjectBreakdown: [
      {
        subjectZh: "数学",
        subjectEn: "Math",
        completedAssignments: 4,
        totalAssignments: 4,
        gradedAssignments: 4,
        averageScore: 93,
        totalMistakes: 4,
        masteredMistakes: 3,
      },
    ],
    parentActionItems: [
      {
        id: "act-1",
        title: "听孩子复述一道本周最得意的数学题",
        durationMinutes: 10,
        openingScript: "听说你这周在数学课上板演特别棒，能给妈妈讲讲思路吗？",
      },
    ],
  },
  aiProvider: "mock",
  aiModel: "triedu-companion",
  usedFallback: false,
  createdAt: "2026-12-26T10:00:00Z",
  checklistState: [],
};

const mockLeaveRequests: LeaveRequest[] = [
  {
    id: "lv-1",
    schoolId: "sch-01",
    classId: "cls-9a",
    studentId: mockChild.studentId,
    parentId: "par-lin-01",
    leaveType: "sick",
    durationSlot: "morning",
    startDate: "2026-12-28",
    endDate: "2026-12-28",
    reason: "上午复查视力，下午准时返校上课。",
    attachmentKey: null,
    attachmentName: null,
    status: "pending",
    reviewerId: null,
    reviewNote: "",
    reviewedAt: null,
    createdAt: "2026-12-26T08:00:00Z",
    updatedAt: "2026-12-26T08:00:00Z",
  },
];

const mockTeachers: HomeSchoolContactTeacher[] = [
  {
    teacherId: "tch-chen-01",
    displayName: "陈启明",
    displayNameEn: "Chen Qiming",
    email: "chen@triedu.local",
    classId: "cls-9a",
    className: "九年级(1)班",
    classNameEn: "Grade 9 Class 1",
    subjects: ["数学", "班主任"],
    unreadCount: 1,
    lastMessageAt: "2026-12-26T09:30:00Z",
    lastMessagePreview: "知夏这周课堂发言很积极，家长开放日欢迎来班里看看！",
  },
];

function wrapProviders(node: React.ReactElement, isSandbox = false): string {
  return renderToStaticMarkup(
    React.createElement(
      InkProvider,
      { defs: true, textures: true },
      React.createElement(SandboxProvider, {
        isSandbox,
        onUpgradeToAuth: () => {},
        children: node,
      }),
    ),
  );
}

describe("Milestone 4: Parent Workbench, GenUI/HITL & Full-Site Looseleaf Audit", () => {
  it("passes full-site zero-redline static audit across src/client/App.tsx and all src/client/features/**", () => {
    const featureFiles = collectTsxFiles(FEATURES_DIR);
    const appFile = path.resolve(CLIENT_ROOT, "App.tsx");
    const allAppFiles = [appFile, ...featureFiles];

    expect(allAppFiles.length).toBeGreaterThanOrEqual(20);

    for (const filePath of allAppFiles) {
      const content = fs.readFileSync(filePath, "utf8");
      const rel = path.relative(path.resolve(__dirname, ".."), filePath);

      expect(content, `${rel} must not contain custom fixed inset-0 overlay`).not.toMatch(
        /\bfixed\s+inset-0\b/,
      );
      expect(content, `${rel} must not contain slate-* classes`).not.toMatch(
        /\b(?:bg|text|border|ring|from|to|via)-slate-\d+\b/,
      );
      expect(content, `${rel} must not contain transition-all`).not.toMatch(/\btransition-all\b/);
      expect(content, `${rel} must not hardcode bg-white`).not.toMatch(/\bbg-white\b/);
    }
  });

  it("uses authentic Looseleaf UI components across parent and agent modules", () => {
    const combinedSource = [...collectTsxFiles(PARENT_DIR), ...collectTsxFiles(AGENT_DIR)]
      .map((f) => fs.readFileSync(f, "utf8"))
      .join("\n");

    const requiredImports = [
      "@/components/ui/paper",
      "@/components/ui/index-card",
      "@/components/ui/sticky-note",
      "@/components/ui/stamp",
      "@/components/ui/seal",
      "@/components/ui/tally",
      "@/components/ui/callout",
      "@/components/ui/quote",
      "@/components/ui/highlight",
      "@/components/ui/chart",
      "@/components/ui/bubble",
      "@/components/ui/message-scroller",
      "@/components/ui/prompt-input",
      "@/components/ui/dialog",
      "@/components/ui/alert-dialog",
      "@/components/ui/collapsible",
      "@/components/ui/progress",
      "@/components/ui/tabs",
      "@/components/ui/table",
      "@/components/ui/empty",
    ];

    for (const imp of requiredImports) {
      expect(combinedSource, `Missing Looseleaf import ${imp}`).toContain(imp);
    }
  });

  it("enforces parent textbooks deep-link safe degradation back to overview", () => {
    const res = normalizeParentTab("textbooks");
    expect(res.tab).toBe("overview");
    expect(res.degradedFromTextbooks).toBe(true);

    const html = wrapProviders(
      React.createElement(ParentWorkbench, {
        workspace: buildMockParentWorkspace(true),
        activeTab: "textbooks",
        onSelectTab: () => {},
      }),
    );
    expect(html).toContain('data-parent-textbooks-guard="degraded-to-overview"');
    expect(html).toContain('data-parent-view="overview"');
    expect(html).toContain("林知夏");
  });

  it("renders warm ParentUnlinkedGuide when no children are linked", () => {
    const html = wrapProviders(
      React.createElement(ParentWorkbench, {
        workspace: buildMockParentWorkspace(false),
        activeTab: "overview",
        onSelectTab: () => {},
      }),
    );
    expect(html).toContain('data-parent-unlinked-guide="true"');
    expect(html).toContain("输入关联码绑定孩子");
    expect(html).toContain("印制版成长周报预览");
  });

  it("renders all 4 parent views cleanly via SSR", () => {
    const overviewHtml = wrapProviders(
      React.createElement(ParentOverviewView, {
        workspace: buildMockParentWorkspace(true),
        activeChild: mockChild,
        hub: mockHub,
        onNavigateTab: () => {},
      }),
    );
    expect(overviewHtml).toContain('data-parent-view="overview"');
    expect(overviewHtml).toContain("课堂闪光点与表扬便签墙");
    expect(overviewHtml).toContain("课堂主动板演解题");
    expect(overviewHtml).toContain('data-inline-contextual-ai="true"');

    const reportHtml = wrapProviders(
      React.createElement(ParentWeeklyReportView, {
        activeChild: mockChild,
        reports: [mockWeeklyReport],
      }),
    );
    expect(reportHtml).toContain('data-parent-view="weekly-report"');
    expect(reportHtml).toContain("林知夏 第 17 周温暖成长周报");
    expect(reportHtml).toContain("多周出勤与作业完成趋势");
    expect(reportHtml).toContain("家庭陪伴行动清单");

    const timetableHtml = wrapProviders(
      React.createElement(ParentTimetableNoticesView, {
        activeChild: mockChild,
        hub: mockHub,
        leaveRequests: mockLeaveRequests,
      }),
    );
    expect(timetableHtml).toContain('data-parent-view="timetable"');
    expect(timetableHtml).toContain("周一至周五方格纸课表");
    expect(timetableHtml).toContain("请假审批进度");
    expect(timetableHtml).toContain("本周五家长开放日与课堂观摩邀请");

    const messagesHtml = wrapProviders(
      React.createElement(ParentMessagesView, {
        activeChild: mockChild,
        currentUserId: "par-lin-01",
        teachers: mockTeachers,
      }),
    );
    expect(messagesHtml).toContain('data-parent-view="messages"');
    expect(messagesHtml).toContain("家校纸质信笺沟通");
    expect(messagesHtml).toContain("陈启明");
  });

  it("renders InlineContextualAgentBar with GenUI cards, HITL confirmation card, and execution trace", () => {
    const mockCards: AgentResultCard[] = [
      {
        cardId: "card-companion-1",
        cardType: "parent_companion_overview",
        title: "林知夏本周伴学亮点卡",
        summary: "课堂参与积极，数学与物理作业保持全勤按时提交。",
        metrics: [
          { label: "出勤率", value: 98, unit: "%" },
          { label: "课堂表扬", value: 3, unit: "次" },
        ],
        items: [{ id: "i1", title: "数学课主动板演配方法", badge: "+2 分" }],
        data: { sources: ["九年级(1)班课堂记录", "本周家校周报"] },
      },
      {
        cardId: "card-praise-1",
        cardType: "classroom_praise_note",
        title: "课堂闪光表扬便签",
        summary: "陈启明老师点赞了孩子的解题思路。",
        items: [{ id: "p1", title: "思路清晰、表达大方", badge: "小红花" }],
      },
    ];

    const mockHitl: AgentPendingActionItem = {
      id: "act-hitl-1",
      runId: "run-1",
      sessionId: "sess-1",
      stepSeq: 3,
      schoolId: "sch-01",
      actorUserId: "par-lin-01",
      actorRole: "parent",
      toolName: "create_parent_leave_request",
      toolCallId: "tc-1",
      riskLevel: "write",
      title: "代填上午病假请假条",
      summary: "将为林知夏提交 12 月 28 日上午病假申请至班主任陈启明老师。",
      impactSummary: "提交后将通知班主任审批",
      paramsSnapshot: { studentName: "林知夏", date: "2026-12-28", slot: "morning" },
      editableFields: [],
      editedParams: null,
      idempotencyKey: "idem-1",
      status: "pending",
      expiresAt: "2026-12-27T00:00:00Z",
      decidedBy: null,
      decidedAt: null,
      confirmedAt: null,
      executedAt: null,
      result: null,
      errorMessage: null,
      createdAt: "2026-12-26T10:00:00Z",
      updatedAt: "2026-12-26T10:00:00Z",
    };

    const mockSteps: AgentRunStepItem[] = [
      {
        id: "step-1",
        runId: "run-1",
        seq: 1,
        stepType: "plan",
        title: "读取林知夏本周出勤与课堂闪光点",
        payload: {},
        createdAt: "2026-12-26T10:00:01Z",
      },
      {
        id: "step-2",
        runId: "run-1",
        seq: 2,
        stepType: "tool_call",
        title: "查询家长伴学全景 Hub",
        payload: { toolName: "get_parent_child_hub" },
        createdAt: "2026-12-26T10:00:02Z",
      },
    ];

    const html = wrapProviders(
      React.createElement(InlineContextualAgentBar, {
        role: "parent",
        sectionLabel: "家校伴学手账",
        contextSummary: "林知夏（九年级(1)班）",
        initialResultCards: mockCards,
        initialPendingActions: [mockHitl],
        initialTraceSteps: mockSteps,
      }),
      true,
    );

    expect(html).toContain('data-inline-contextual-ai="true"');
    expect(html).toContain('data-agent-genui-cards="true"');
    expect(html).toContain("林知夏本周伴学亮点卡");
    expect(html).toContain("课堂闪光表扬便签");
    expect(html).toContain("引用来源：");
    expect(html).toContain('data-agent-hitl-card="true"');
    expect(html).toContain("代填上午病假请假条");
    expect(html).toContain("只读沙盒模式已开启");
    expect(html).toContain('data-agent-execution-trace="true"');
    expect(html).toContain("助教推理与工具调用轨迹");
  });

  it("aligns AuthScreen, AppShell, and three-role workbenches data-testid contracts with e2e/trirole-smoke.mjs", async () => {
    const authSrc = fs.readFileSync(
      path.resolve(FEATURES_DIR, "auth/AuthScreen.tsx"),
      "utf8",
    );
    const shellSrc = fs.readFileSync(
      path.resolve(FEATURES_DIR, "shell/AppShell.tsx"),
      "utf8",
    );
    const appSrc = fs.readFileSync(path.resolve(CLIENT_ROOT, "App.tsx"), "utf8");
    const teacherWbSrc = fs.readFileSync(
      path.resolve(FEATURES_DIR, "workspaces/TeacherWorkbench.tsx"),
      "utf8",
    );
    const studentWbSrc = fs.readFileSync(
      path.resolve(FEATURES_DIR, "workspaces/StudentWorkbench.tsx"),
      "utf8",
    );
    const parentWbSrc = fs.readFileSync(
      path.resolve(FEATURES_DIR, "workspaces/ParentWorkbench.tsx"),
      "utf8",
    );

    for (const id of [
      "auth-screen",
      "auth-login-identifier-input",
      "auth-login-password-input",
      "auth-login-submit",
      "auth-demo-accounts-toggle",
      "auth-demo-teacher",
      "auth-demo-student",
      "auth-demo-parent",
      "auth-sandbox-teacher",
      "auth-sandbox-student",
      "auth-sandbox-parent",
    ]) {
      expect(authSrc, `AuthScreen.tsx missing data-testid="${id}"`).toContain(
        `data-testid="${id}"`,
      );
    }

    for (const id of [
      "app-shell-sidebar",
      "app-shell-desktop-nav",
      "app-shell-header",
      "app-shell-main",
      "app-shell-theme-toggle",
    ]) {
      expect(shellSrc, `AppShell.tsx missing data-testid="${id}"`).toContain(
        `data-testid="${id}"`,
      );
    }
    expect(shellSrc).toContain("nav-item-${role}-${item.id}");
    expect(teacherWbSrc).toContain('data-testid="teacher-workbench"');
    expect(studentWbSrc).toContain('data-testid="student-workbench"');
    expect(parentWbSrc).toContain('data-testid="parent-workbench"');

    const smokeMod = (await import(
      path.resolve(__dirname, "../e2e/trirole-smoke.mjs")
    )) as {
      DESKTOP_NAV_SELECTOR: string;
      TRI_ROLE_ENTRIES: Array<{
        role: string;
        demoTestId?: string;
        navItems: Array<{ id: string; labelZh: string }>;
      }>;
    };

    expect(smokeMod.DESKTOP_NAV_SELECTOR).toContain("app-shell-desktop-nav");
    expect(smokeMod.TRI_ROLE_ENTRIES).toHaveLength(3);
    for (const roleSpec of smokeMod.TRI_ROLE_ENTRIES) {
      expect(roleSpec.demoTestId).toBe(`auth-demo-${roleSpec.role}`);
      for (const item of roleSpec.navItems) {
        expect(
          appSrc,
          `App.tsx missing nav item id="${item.id}" for role=${roleSpec.role}`,
        ).toContain(`id: "${item.id}"`);
        expect(
          appSrc,
          `App.tsx missing nav item label="${item.labelZh}" for role=${roleSpec.role}`,
        ).toContain(`label: "${item.labelZh}"`);
      }
    }
  });
});
