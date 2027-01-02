import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import type {
  HomeSchoolContactTeacher,
  HomeSchoolThreadMessage,
  LinkedChildSummary,
  ParentChildHubResponse,
} from "@shared/types";
import { I18nProvider, SandboxProvider } from "@/core";
import { buildNavItems } from "@/App";
import {
  DEFAULT_FEATURE_FLAGS_BY_ROLE,
  resetFeatureFlagOverrides,
} from "@/lib/featureFlags";
import { FamilyAIPackDialog } from "@/features/agent/FamilyAIPackDialog";
import {
  formatAttachmentSize,
  isImageAttachmentMime,
  MessageTimelineBubbleList,
} from "@/features/messaging/MessageTimelineBubbleList";
import {
  formatTeacherSalutation,
  ParentMessagesView,
} from "@/features/parent/ParentMessagesView";
import { ParentOverviewView } from "@/features/parent/ParentOverviewView";
import { ParentTimetableNoticesView } from "@/features/parent/ParentTimetableNoticesView";
import { ParentWeeklyReportView } from "@/features/parent/ParentWeeklyReportView";
import type { ParentWeeklyReportWithChecklist } from "@/api";

const ROOT = resolve(process.cwd());
const readClient = (relPath: string) =>
  readFileSync(resolve(ROOT, "src/client", relPath), "utf8");

function makeChild(overrides: Partial<LinkedChildSummary> = {}): LinkedChildSummary {
  return {
    studentId: "stu_1",
    displayName: "林小满",
    displayNameEn: "Xiaoman Lin",
    className: "初二(1)班",
    classNameEn: "Grade 8 Class 1",
    relationship: "mother",
    attendanceRate: 96,
    completedAssignments: 4,
    totalAssignments: 5,
    averageScore: 92,
    ...overrides,
  };
}

function makeHub(overrides: Partial<ParentChildHubResponse> = {}): ParentChildHubResponse {
  return {
    child: makeChild(),
    todayDateKey: "2026-12-23",
    enrolledClasses: [
      {
        id: "cls_1",
        stage: "middle",
        gradeLevel: 8,
        className: "初二(1)班",
        classNameEn: "Grade 8 Class 1",
        academicYear: "2026-2027",
        studentCount: 38,
      },
    ],
    assignmentSummary: {
      total: 5,
      completed: 4,
      graded: 3,
      pending: 1,
      averageScore: 92,
    },
    attendanceSummary: {
      total: 20,
      present: 19,
      late: 0,
      absent: 0,
      excused: 1,
      rate: 95,
    },
    mistakesSummary: {
      total: 5,
      unmastered: 2,
      reviewing: 1,
      mastered: 2,
      masteryRate: 40,
      bySubject: [],
    },
    assignments: [
      {
        id: "asg_1",
        classId: "cls_1",
        className: "初二(1)班",
        classNameEn: "Grade 8 Class 1",
        courseId: "crs_math",
        courseNameZh: "数学",
        courseNameEn: "Math",
        titleZh: "勾股定理练习",
        titleEn: "Pythagorean Theorem",
        assignmentType: "homework",
        dueAt: "2026-12-25T23:59:00Z",
        status: "published",
        maxScore: 100,
        submissionStatus: "pending",
        score: null,
        feedback: null,
        aiSuggestedScore: null,
        aiFeedback: null,
        submittedAt: null,
        gradedAt: null,
      },
    ],
    attendanceRecords: [],
    announcements: [
      {
        id: "ann_1",
        classId: "cls_1",
        audience: "parents",
        titleZh: "周五家长开放日通知",
        titleEn: "Open Day Notice",
        bodyZh: "欢迎各位家长于本周五下午到校参观。",
        bodyEn: "Welcome to open day.",
        priority: "important",
        isPinned: true,
        acknowledgedAt: null,
        publishedAt: "2026-12-23T08:00:00Z",
        authorName: "林梅老师",
        authorNameEn: "Teacher Lin",
      },
    ],
    classroomHighlights: {
      weeklyPraiseCount: 1,
      todayPraiseCount: 1,
      totalFlowerCount: 1,
      items: [
        {
          id: "hl_1",
          classId: "cls_1",
          className: "初二(1)班",
          classNameEn: "Grade 8 Class 1",
          teacherName: "林梅老师",
          teacherNameEn: "Teacher Lin",
          labelZh: "课堂互动",
          labelEn: "Participation",
          delta: 1,
          comment: "课堂主动分享解题思路",
          createdAt: "2026-12-23T10:00:00Z",
          encouragement: {
            totalCount: 0,
            flowerCount: 0,
            heartCount: 0,
            clapCount: 0,
            myReactions: {},
            recentNotes: [],
          },
        },
      ],
    },
    timetable: [],
    timeline: [
      {
        id: "tl_dup_hl",
        type: "praise",
        timestamp: "2026-12-23T10:00:00Z",
        titleZh: "课堂表扬",
        titleEn: "Classroom Praise",
        detailZh: "课堂主动分享解题思路",
        detailEn: "Shared solution actively",
        badgeZh: "表扬",
        badgeEn: "Praise",
        tone: "emerald",
      },
      {
        id: "tl_unique",
        type: "attendance",
        timestamp: "2026-12-23T07:45:00Z",
        titleZh: "晨读准时到校",
        titleEn: "On Time",
        detailZh: "07:45 打卡入班",
        detailEn: "Arrived at 07:45",
        badgeZh: "出勤",
        badgeEn: "Attendance",
        tone: "emerald",
      },
    ],
    ...overrides,
  };
}

describe("家长端导航重构、移动端底部栏与家校沟通升级", () => {
  beforeEach(() => {
    resetFeatureFlagOverrides();
  });

  describe("1. 导航 4 核心收敛、按需教材抽屉与移动端底部导航角色隔离", () => {
    it("家长端导航收口为 4 项核心导航，并支持未读公告与消息角标", () => {
      expect(DEFAULT_FEATURE_FLAGS_BY_ROLE.parent).toEqual({});
      const navItems = buildNavItems("parent", 3, "parent", { unreadAnnouncements: 2 });
      expect(navItems.map((i) => i.id)).toEqual([
        "overview",
        "weekly-report",
        "timetable",
        "messages",
      ]);
      expect(navItems.find((i) => i.id === "timetable")?.badge).toBeUndefined();
      expect(navItems.find((i) => i.id === "messages")?.badge).toBe(5);
    });

    it("AppShell 仅在 role === 'parent' 时挂载 < md 底部 4 格导航并带安全区与底部避让", () => {
      const shellSrc = readClient("features/shell/AppShell.tsx");
      expect(shellSrc).toContain('data-testid="parent-mobile-bottom-nav"');
      expect(shellSrc).toContain('role === "parent"');
      expect(shellSrc).toContain("env(safe-area-inset-bottom");
      expect(shellSrc).toContain("md:hidden");
      expect(shellSrc).toContain("pb-[calc(5.25rem+env(safe-area-inset-bottom");
      expect(shellSrc).not.toContain("backdrop-blur");
    });

    it("ParentOverviewView 提供按需核对课本入口并挂载 ParentReadonlyTextbooksDrawer", () => {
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
            }),
          }),
        }),
      );

      expect(html).toContain('data-testid="parent-homework-open-textbook-drawer"');
      expect(html).toContain("核对课本");
      expect(html).toContain('data-testid="parent-mistake-worksheet-card"');
      expect(html).toContain('data-testid="parent-print-mistakes-worksheet-btn"');
      expect(html).toContain('data-testid="parent-backfill-worksheet-btn"');
    });
  });

  describe("2. 家庭 AI 额度加量包 K-12 合规隔离与常态入口", () => {
    it("FamilyAIPackDialog 严格禁止向 student 角色渲染", () => {
      const studentHtml = renderToStaticMarkup(
        createElement(I18nProvider, {
          initialLocale: "zh-CN",
          children: createElement(SandboxProvider, {
            isSandbox: false,
            onUpgradeToAuth: () => {},
            children: createElement(FamilyAIPackDialog, {
              role: "student",
              open: true,
              onOpenChange: () => {},
            }),
          }),
        }),
      );
      expect(studentHtml).toBe("");
    });

    it("AppShell 将家庭 AI 额度事件路由至统一设置中心，ParentOverviewView 清理 Hero 商业徽章且保留按需配额耗尽引导与偏好设置入口", () => {
      const shellSrc = readClient("features/shell/AppShell.tsx");
      const prefsSrc = readClient("features/shell/UnifiedPreferencesDrawer.tsx");
      const assistantSrc = readClient("features/agent/GlobalPersonalAssistant.tsx");
      const inlineAssistSrc = readClient("features/agent/InlineTextAssistTrigger.tsx");
      const overviewSrc = readClient("features/parent/ParentOverviewView.tsx");

      expect(shellSrc).toContain("OPEN_FAMILY_AI_PACK_EVENT");
      expect(shellSrc).toContain('openPreferencesCenter("family-ai"');
      expect(prefsSrc).toContain("FamilyAIPackPanel");
      expect(assistantSrc).toContain("FamilyAIPackDialog");
      expect(inlineAssistSrc).toContain("requestOpenFamilyAIPackDialog");
      expect(overviewSrc).not.toContain('data-testid="parent-overview-ai-quota-badge"');
      expect(overviewSrc).not.toContain('data-testid="parent-overview-subject-tools-btn"');
      expect(overviewSrc).not.toContain("fetchMyFamilyAIPacks");
    });
  });

  describe("3. 通知回执跨页同步、时间线去重与周报页瘦身重构", () => {
    it("ParentOverviewView 时间线去重：已在上方展示的课堂表扬不重复出现在最近动态", () => {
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
              sharedAckedNoticeIds: { ann_1: true },
            }),
          }),
        }),
      );

      // 跨页同步已读：ann_1 在 externalAckedNoticeIds 中为 true 时直接隐藏待回执卡片，不渲染 ALL CLEAR 占位与重复底部时间轴
      expect(html).not.toContain('data-testid="parent-overview-notices-card"');
      expect(html).not.toContain("ALL CLEAR");
      expect(html).not.toContain("近期伴学时间轴");
      // 课堂表扬仅出现 1 次
      const praiseMatches = html.match(/课堂主动分享解题思路/g) ?? [];
      expect(praiseMatches.length).toBe(1);
    });

    it("ParentWeeklyReportView 移除错题卷卡片、折叠自动周报进 Popover、统一生成按钮并收敛微调编辑至正纸右上角", () => {
      const report: ParentWeeklyReportWithChecklist = {
        id: "rep_1",
        studentId: "stu_1",
        weekStart: "2026-12-17",
        weekEnd: "2026-12-23",
        title: "第 16 周成长周报",
        summary: "本周节奏稳步推进。",
        highlights: ["课堂专注"],
        weakPoints: ["应用题审题"],
        parentTips: ["睡前聊聊校园趣事"],
        studyHabits: ["按时整理错题"],
        metricsSnapshot: {
          attendanceRate: 96,
          presentCount: 5,
          excusedCount: 0,
          completedAssignments: 4,
          totalAssignments: 5,
          masteredMistakes: 3,
          reviewingMistakes: 1,
          unmasteredMistakes: 1,
          totalMistakes: 5,
        },
        createdAt: "2026-12-23T12:00:00Z",
        checklistState: [],
      } as unknown as ParentWeeklyReportWithChecklist;

      const html = renderToStaticMarkup(
        createElement(I18nProvider, {
          initialLocale: "zh-CN",
          children: createElement(SandboxProvider, {
            isSandbox: false,
            onUpgradeToAuth: () => {},
            children: createElement(ParentWeeklyReportView, {
              activeChild: makeChild(),
              reports: [report],
            }),
          }),
        }),
      );

      expect(html).toContain('data-testid="parent-weekly-tab-weekly"');
      expect(html).toContain('data-testid="parent-weekly-tab-term-cards"');
      expect(html).toContain('data-testid="weekly-report-auto-settings-trigger"');
      expect(html).toContain("周报设置");
      expect(html).toContain('data-testid="parent-ai-weekly-draft-btn"');
      expect(html).toContain("微调编辑");
      expect(html).not.toContain('data-testid="parent-mistake-worksheet-card"');
    });
  });

  describe("4. 子女关系管理 API 与 UI 契约", () => {
    it("api.ts 紧邻 redeemParentLinkCode 封装 PATCH/DELETE 子女关系接口，ParentWorkbench 挂载管理弹窗", () => {
      const apiSrc = readClient("lib/api.ts");
      const sharedSrc = readClient("features/parent/shared.tsx");
      const wbSrc = readClient("features/workspaces/ParentWorkbench.tsx");

      const redeemIdx = apiSrc.indexOf("export function redeemParentLinkCode");
      const updateIdx = apiSrc.indexOf("export function updateParentChildRelationship");
      const unlinkIdx = apiSrc.indexOf("export function unlinkParentChild");
      expect(redeemIdx).toBeGreaterThan(-1);
      expect(updateIdx).toBeGreaterThan(redeemIdx);
      expect(unlinkIdx).toBeGreaterThan(updateIdx);
      expect(unlinkIdx - redeemIdx).toBeLessThan(2000);

      expect(sharedSrc).toContain("ManageChildRelationshipPopover");
      expect(sharedSrc).not.toContain("ManageChildRelationshipDialog");
      expect(sharedSrc).toContain('data-testid="parent-manage-child-button"');
      expect(wbSrc).toContain("ManageChildRelationshipPopover");
    });
  });

  describe("5. 家校信箱称谓去重、中文未读印章、附件渲染、AI 译文与快捷模板", () => {
    it("formatTeacherSalutation 正确去重「老师」后缀", () => {
      expect(formatTeacherSalutation("林梅老师")).toBe("林梅老师");
      expect(formatTeacherSalutation("林梅")).toBe("林梅老师");
      expect(formatTeacherSalutation("  王建国老师  ")).toBe("王建国老师");
      expect(formatTeacherSalutation("")).toBe("老师");
    });

    it("ParentMessagesView 渲染去重称谓、中文未读印章、快捷模板与附件按钮", () => {
      const teachers: HomeSchoolContactTeacher[] = [
        {
          teacherId: "t_1",
          displayName: "林梅老师",
          displayNameEn: "Teacher Lin",
          email: "lin@school.edu",
          classId: "cls_1",
          className: "初二(1)班",
          classNameEn: "Grade 8 Class 1",
          subjects: ["语文"],
          unreadCount: 2,
          lastMessagePreview: "家长您好，本周作文有很大进步",
          lastMessageAt: "2026-12-23T09:00:00Z",
        },
      ];

      const html = renderToStaticMarkup(
        createElement(I18nProvider, {
          initialLocale: "zh-CN",
          children: createElement(SandboxProvider, {
            isSandbox: false,
            onUpgradeToAuth: () => {},
            children: createElement(ParentMessagesView, {
              activeChild: makeChild(),
              currentUserId: "parent_1",
              teachers,
            }),
          }),
        }),
      );

      expect(html).toContain("致 林梅老师的信笺");
      expect(html).not.toContain("林梅老师 老师");
      expect(html).toContain("2 条未读");
      expect(html).not.toContain("2 UNREAD");
      expect(html).toContain('data-testid="parent-msg-quick-templates"');
      expect(html).toContain('data-testid="parent-msg-attach-btn"');
      expect(html).toContain('data-testid="parent-msg-file-input"');
      expect(html).toContain('data-testid="parent-auto-translate-toggle"');
      expect(html).toContain("自动翻译");

      const teacherMsgSrc = readClient("features/teacher/TeacherMessagesView.tsx");
      expect(teacherMsgSrc).toContain('data-testid="teacher-auto-translate-toggle"');
      expect(teacherMsgSrc).toContain("useAutoTranslateMessages");
    });

    it("MessageTimelineBubbleList 正确渲染图片缩略图附件、非图片文件下载卡片、AI 译文框与已读/未读回执", () => {
      expect(isImageAttachmentMime("image/png", "photo.png")).toBe(true);
      expect(isImageAttachmentMime("application/pdf", "homework.pdf")).toBe(false);
      expect(isImageAttachmentMime(null, "scan.jpg")).toBe(true);
      expect(formatAttachmentSize(512)).toBe("512 B");
      expect(formatAttachmentSize(2048)).toBe("2.0 KB");
      expect(formatAttachmentSize(2 * 1024 * 1024)).toBe("2.0 MB");

      const messages: HomeSchoolThreadMessage[] = [
        {
          id: "m_img",
          classId: "cls_1",
          studentUserId: "stu_1",
          senderId: "t_1",
          senderName: "林梅老师",
          senderNameEn: "Teacher Lin",
          senderRole: "teacher",
          recipientId: "parent_1",
          recipientName: "小满妈妈",
          recipientNameEn: "Mom",
          subject: "",
          body: "Good job on today's reading!",
          readAt: null,
          createdAt: "2026-12-23T09:00:00Z",
          isRecalled: false,
          attachmentKey: "messages/t_1/note.png",
          attachmentName: "课堂笔记.png",
          attachmentMime: "image/png",
          attachmentSize: 45200,
        },
        {
          id: "m_pdf",
          classId: "cls_1",
          studentUserId: "stu_1",
          senderId: "parent_1",
          senderName: "小满妈妈",
          senderNameEn: "Mom",
          senderRole: "parent",
          recipientId: "t_1",
          recipientName: "林梅老师",
          recipientNameEn: "Teacher Lin",
          subject: "",
          body: "附上复诊证明",
          readAt: "2026-12-23T09:10:00Z",
          createdAt: "2026-12-23T09:05:00Z",
          isRecalled: false,
          attachmentKey: "messages/p_1/proof.pdf",
          attachmentName: "复诊证明.pdf",
          attachmentMime: "application/pdf",
          attachmentSize: 128000,
        },
        {
          id: "m_unread",
          classId: "cls_1",
          studentUserId: "stu_1",
          senderId: "parent_1",
          senderName: "小满妈妈",
          senderNameEn: "Mom",
          senderRole: "parent",
          recipientId: "t_1",
          recipientName: "林梅老师",
          recipientNameEn: "Teacher Lin",
          subject: "",
          body: "明天放学我亲自来接",
          readAt: null,
          createdAt: "2026-12-23T09:12:00Z",
          isRecalled: false,
        },
      ];

      const html = renderToStaticMarkup(
        createElement(MessageTimelineBubbleList, {
          messages,
          isMine: (m) => m.senderId === "parent_1",
          voiceTestIdPrefix: "parent-msg-voice",
          formatDate: (val) => (val === "2026-12-23T09:10:00Z" ? "12-23 09:10" : "12-23 09:00"),
          onRecall: () => {},
          onTranslateMessage: () => {},
          translationsByMessageId: {
            m_img: {
              translatedText: "今天的阅读表现很棒！",
              targetLocale: "zh-CN",
              visible: true,
            },
          },
          showSenderHeader: true,
          recalledText: "（已撤回）",
          recallIcon: null,
          recallButtonClassName: "",
          emptyText: "暂无消息",
          scrollerClassName: "",
          contentClassName: "",
        }),
      );

      expect(html).toContain('data-testid="message-image-attachment-m_img"');
      expect(html).toContain("课堂笔记.png");
      expect(html).toContain('data-testid="message-file-attachment-m_pdf"');
      expect(html).toContain("复诊证明.pdf");
      expect(html).toContain('data-testid="message-file-preview-btn-m_pdf"');
      expect(html).toContain('download="复诊证明.pdf"');
      expect(html).not.toContain('target="_blank"');
      expect(html).toContain('data-testid="message-translate-btn-m_img"');
      expect(html).toContain('data-testid="message-translation-box-m_img"');
      expect(html).toContain("今天的阅读表现很棒！");
      expect(html).toContain('data-testid="message-read-receipt-m_pdf"');
      expect(html).toContain('title="已读于 12-23 09:10"');
      expect(html).toContain('data-testid="message-read-receipt-m_unread"');
      expect(html).not.toContain('data-testid="message-read-receipt-m_img"');
    });
  });

  describe("6. 多班请假班级选择器契约", () => {
    it("ParentTimetableNoticesView 支持多班请假班级选择与课表点选带入 slot.classId", () => {
      const timetableSrc = readClient("features/parent/ParentTimetableNoticesView.tsx");
      expect(timetableSrc).toContain("enrolledClasses.length > 1");
      expect(timetableSrc).toContain('data-testid="leave-class-select"');
      expect(timetableSrc).toContain("slot.classId");
      expect(timetableSrc).toContain("classId: targetClassId");

      // 确保多班 hub 渲染稳定不报错
      const multiClassHub = makeHub({
        enrolledClasses: [
          {
            id: "cls_1",
            stage: "middle",
            gradeLevel: 8,
            className: "初二(1)班",
            classNameEn: "Grade 8 Class 1",
            academicYear: "2026-2027",
            studentCount: 38,
          },
          {
            id: "cls_2",
            stage: "middle",
            gradeLevel: 8,
            className: "数学竞赛拓展班",
            classNameEn: "Math Olympiad",
            academicYear: "2026-2027",
            studentCount: 24,
          },
        ],
      });

      const html = renderToStaticMarkup(
        createElement(I18nProvider, {
          initialLocale: "zh-CN",
          children: createElement(SandboxProvider, {
            isSandbox: false,
            onUpgradeToAuth: () => {},
            children: createElement(ParentTimetableNoticesView, {
              activeChild: makeChild(),
              hub: multiClassHub,
              leaveRequests: [],
            }),
          }),
        }),
      );
      expect(html).toContain('data-parent-view="timetable"');
    });
  });
});
