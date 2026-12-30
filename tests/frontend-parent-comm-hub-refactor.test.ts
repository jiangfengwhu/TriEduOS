import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type {
  AnnouncementItem,
  HomeSchoolContactTeacher,
  LinkedChildSummary,
  ParentChildAssignmentItem,
  ParentChildHubResponse,
} from "@shared/types";
import { I18nProvider, SandboxProvider } from "@/core";
import {
  ParentMessagesView,
  resolveTeacherForHomework,
} from "@/features/parent/ParentMessagesView";
import { ParentOverviewView } from "@/features/parent/ParentOverviewView";
import {
  LEAVE_REASON_QUICK_CHIPS,
  ParentTimetableNoticesView,
} from "@/features/parent/ParentTimetableNoticesView";
import { ParentWeeklyReportView } from "@/features/parent/ParentWeeklyReportView";
import {
  ManageChildRelationshipPopover,
  PARENT_RELATIONSHIP_OPTIONS,
  ParentUnlinkedGuide,
} from "@/features/parent/shared";
import { getRequiredSlicesForParentTab } from "@/features/workspaces/ParentWorkbench";

const ROOT = resolve(import.meta.dirname, "..");

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

function makeChild(studentId = "stu_1", displayName = "林小满"): LinkedChildSummary {
  return {
    studentId,
    displayName,
    displayNameEn: "Lin Xiaoman",
    relationship: "mother",
    className: "初二(1)班",
    classNameEn: "Grade 8 Class 1",
    attendanceRate: 98,
    completedAssignments: 4,
    totalAssignments: 5,
    averageScore: 92,
  };
}

function makeTeacher(overrides: Partial<HomeSchoolContactTeacher> = {}): HomeSchoolContactTeacher {
  return {
    teacherId: "t_math",
    displayName: "王建国老师",
    displayNameEn: "Teacher Wang",
    email: "wang@school.edu",
    classId: "cls_1",
    className: "初二(1)班",
    classNameEn: "Grade 8 Class 1",
    subjects: ["数学"],
    unreadCount: 1,
    lastMessagePreview: "本周应用题进步很大",
    lastMessageAt: "2026-12-23T09:00:00Z",
    ...overrides,
  };
}

function makeHub(overrides: Partial<ParentChildHubResponse> = {}): ParentChildHubResponse {
  const assignments: ParentChildAssignmentItem[] = [
    {
      id: "asg_pending",
      courseId: "course_math",
      classId: "cls_1",
      className: "初二(1)班",
      classNameEn: "Grade 8 Class 1",
      courseNameZh: "数学",
      courseNameEn: "Math",
      titleZh: "二次函数巩固练习",
      titleEn: "Quadratic Practice",
      assignmentType: "homework",
      status: "published",
      dueAt: "2026-12-25T20:00:00Z",
      maxScore: 100,
      submissionStatus: "pending",
      score: null,
      aiSuggestedScore: null,
      aiFeedback: null,
      feedback: "",
      submittedAt: null,
      gradedAt: null,
    },
    {
      id: "asg_returned",
      courseId: "course_chinese",
      classId: "cls_1",
      className: "初二(1)班",
      classNameEn: "Grade 8 Class 1",
      courseNameZh: "语文",
      courseNameEn: "Chinese",
      titleZh: "文言文翻译订正",
      titleEn: "Classical Chinese Revision",
      assignmentType: "homework",
      status: "published",
      dueAt: "2026-12-24T20:00:00Z",
      maxScore: 100,
      submissionStatus: "returned",
      score: 78,
      aiSuggestedScore: null,
      aiFeedback: null,
      feedback: "第 2 句词类活用再对照课本注释订正一下。",
      voiceFeedbackKey: "voice/feedback-returned.webm",
      voiceFeedbackDurationSec: 12,
      submittedAt: "2026-12-22T18:00:00Z",
      gradedAt: "2026-12-23T09:00:00Z",
    },
  ];
  const announcements: AnnouncementItem[] = [
    {
      id: "ann_unread_1",
      classId: "cls_1",
      audience: "parents",
      titleZh: "元旦文艺汇演家长通知",
      titleEn: "New Year Performance Notice",
      bodyZh: "请家长周四前确认回执。",
      bodyEn: "Please acknowledge by Thursday.",
      priority: "important",
      isPinned: true,
      authorName: "林梅老师",
      authorNameEn: "Teacher Lin",
      publishedAt: "2026-12-23T08:00:00Z",
      acknowledgedByMe: false,
    },
  ];
  return {
    child: makeChild(),
    enrolledClasses: [
      {
        id: "cls_1",
        stage: "middle",
        gradeLevel: 8,
        className: "初二(1)班",
        classNameEn: "Grade 8 Class 1",
        subject: "综合",
        academicYear: "2026-2027",
        studentCount: 40,
      },
    ],
    attendanceSummary: { total: 10, present: 10, late: 0, absent: 0, excused: 0, rate: 100 },
    attendanceRecords: [],
    assignmentSummary: { total: 2, completed: 0, graded: 0, pending: 2, returned: 1, averageScore: 78 },
    assignments,
    mistakesSummary: {
      total: 4,
      mastered: 2,
      reviewing: 1,
      unmastered: 1,
      masteryRate: 50,
      bySubject: [],
    },
    announcements,
    timetable: [],
    classroomHighlights: {
      weeklyPraiseCount: 1,
      todayPraiseCount: 1,
      totalFlowerCount: 2,
      items: [],
    },
    timeline: [],
    todayDateKey: "2026-12-23",
    ...overrides,
  };
}

describe("家长端五大重构：三合一沟通中心、内联表单、概览融合与周报归档", () => {
  it("1. 家校沟通三合一中心：包含家校书信/班级通知回执/家长会预约三页签，且工作台 messages 切片包含 hub", () => {
    expect(getRequiredSlicesForParentTab("messages")).toEqual(["threads", "hub", "unreadSummary"]);

    const teachers = [
      makeTeacher({ teacherId: "t_homeroom", displayName: "林梅老师", subjects: ["语文"] }),
      makeTeacher({ teacherId: "t_math", displayName: "王建国老师", subjects: ["数学"] }),
    ];

    // 任课老师匹配优先命中学科，否则回退首位联系人
    expect(resolveTeacherForHomework(teachers, { subjectHint: "数学" })?.teacherId).toBe("t_math");
    expect(resolveTeacherForHomework(teachers, { subjectHint: "物理" })?.teacherId).toBe("t_homeroom");

    const html = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "zh-CN",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentMessagesView, {
            activeChild: makeChild(),
            currentUserId: "u_parent",
            teachers,
            hub: makeHub(),
          }),
        }),
      }),
    );

    expect(html).toContain('data-testid="parent-messages-section-tabs"');
    expect(html).toContain('data-testid="parent-messages-tab-letters"');
    expect(html).toContain('data-testid="parent-messages-tab-notices"');
    expect(html).toContain('data-testid="parent-messages-tab-conference"');
    expect(html).toContain("家校书信");
    expect(html).toContain("班级通知回执");
    expect(html).toContain("家长会预约");
  });

  it("2. 课表页纯净聚焦周课表与内联折叠请假，快捷事由芯片自带病假/事假联动类型", () => {
    expect(LEAVE_REASON_QUICK_CHIPS.length).toBeGreaterThanOrEqual(4);
    expect(LEAVE_REASON_QUICK_CHIPS.some((c) => c.leaveType === "sick")).toBe(true);
    expect(LEAVE_REASON_QUICK_CHIPS.some((c) => c.leaveType === "personal")).toBe(true);

    const ttSrc = readClient("features/parent/ParentTimetableNoticesView.tsx");
    expect(ttSrc).not.toContain("@/components/ui/dialog");
    expect(ttSrc).not.toContain("ParentConferenceSection");
    expect(ttSrc).toContain('data-testid="parent-inline-leave-form"');
    expect(ttSrc).toContain('data-testid="leave-multiday-toggle"');
    expect(ttSrc).toContain("跨天请假");

    const html = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(ParentTimetableNoticesView, {
          activeChild: makeChild(),
          hub: makeHub(),
          leaveRequests: [],
        }),
      }),
    );
    expect(html).not.toContain('data-testid="parent-timetable-section-tabs"');
    expect(html).toContain("发起请假申请");
  });

  it("3. 概览页融合评语/朗读/语音气泡与「问任课老师」入口，移除重复评语便签墙与底部时间轴", () => {
    const html = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "zh-CN",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentOverviewView, {
            workspace: null,
            activeChild: makeChild(),
            hub: makeHub(),
            onNavigateTab: () => {},
            onAskTeacherAboutHomework: () => {},
          }),
        }),
      }),
    );

    expect(html).not.toContain('data-testid="parent-graded-feedback-section"');
    expect(html).not.toContain("近期伴学时间轴");
    expect(html).toContain('data-testid="parent-homework-ask-teacher-asg_pending"');
    expect(html).toContain('data-testid="parent-homework-ask-teacher-asg_returned"');
    expect(html).toContain("问任课老师");
    expect(html).toContain('data-testid="parent-homework-feedback-asg_returned"');
    expect(html).toContain('data-testid="parent-asg-voice-feedback-asg_returned"');
    expect(html).toContain('data-testid="parent-overview-notices-card"');
    expect(html).toContain('data-testid="parent-overview-ack-ann_unread_1"');

    const overviewSrc = readClient("features/parent/ParentOverviewView.tsx");
    expect(overviewSrc).toContain("ReadAloudButton");
    expect(overviewSrc).toContain("parent-asg-feedback-tts-");
  });

  it("4. 未关联引导页主工作区直嵌绑定表单，已关联关系管理退化为无文本框轻量化 Popover", () => {
    expect(PARENT_RELATIONSHIP_OPTIONS.map((o) => o.value)).toEqual([
      "mother",
      "father",
      "guardian",
    ]);

    const unlinkedHtml = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(ParentUnlinkedGuide, {
          parentName: "林妈妈",
          schoolName: "三元示范学校",
        }),
      }),
    );
    expect(unlinkedHtml).toContain('data-testid="parent-unlinked-inline-link-form"');
    expect(unlinkedHtml).toContain("确认关联孩子");

    const popoverHtml = renderToStaticMarkup(
      createElement(SandboxProvider, {
        isSandbox: false,
        onUpgradeToAuth: () => {},
        children: createElement(ManageChildRelationshipPopover, {
          child: makeChild(),
        }),
      }),
    );
    expect(popoverHtml).toContain('data-testid="parent-manage-child-button"');
    expect(popoverHtml).toContain("管理关系");

    const sharedSrc = readClient("features/parent/shared.tsx");
    expect(sharedSrc).not.toContain("LinkChildDialog");
    expect(sharedSrc).not.toContain("ManageChildRelationshipDialog");
  });

  it("5. 成长周报采用双平铺页签（成长周报 / 学期报告单归档），学期报告单详情升级为 WorkspacePageView", () => {
    const html = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "zh-CN",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentWeeklyReportView, {
            activeChild: makeChild(),
            reports: [],
          }),
        }),
      }),
    );

    expect(html).toContain('data-testid="parent-weekly-report-subtabs"');
    expect(html).toContain('data-testid="parent-weekly-tab-weekly"');
    expect(html).toContain('data-testid="parent-weekly-tab-term-cards"');
    expect(html).toContain("成长周报");
    expect(html).toContain("学期报告单归档");
    expect(html).toContain('data-testid="weekly-report-auto-settings-trigger"');
    expect(html).toContain("周报设置");

    const trcSrc = readClient("features/parent/ParentTermReportCardSection.tsx");
    expect(trcSrc).toContain("<WorkspacePageView");
    expect(trcSrc).not.toContain("@/components/ui/dialog");
    expect(trcSrc).toContain('testId="parent-term-report-card-detail-sheet"');
  });
});
