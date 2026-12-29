import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type {
  HomeSchoolContactTeacher,
  HomeSchoolThreadMessage,
  LinkedChildSummary,
} from "@shared/types";

const {
  mockFetchParentThreadMessages,
  mockSendParentThreadMessageApi,
  mockCancelScheduledParentMessageApi,
  mockSendScheduledParentMessageNowApi,
  mockTranslateMessageApi,
  mockUploadStorageFile,
  mockSandboxState,
} = vi.hoisted(() => ({
  mockFetchParentThreadMessages: vi.fn(),
  mockSendParentThreadMessageApi: vi.fn(),
  mockCancelScheduledParentMessageApi: vi.fn(),
  mockSendScheduledParentMessageNowApi: vi.fn(),
  mockTranslateMessageApi: vi.fn(),
  mockUploadStorageFile: vi.fn(),
  mockSandboxState: {
    isSandbox: false,
    guardWrite: vi.fn(() => true),
  },
}));

vi.mock("@/api", () => ({
  buildStorageDownloadUrl: (key: string, disposition?: string) =>
    `/api/storage/download?key=${encodeURIComponent(key)}&disposition=${disposition ?? "inline"}`,
  fetchParentThreadMessages: mockFetchParentThreadMessages,
  sendParentThreadMessageApi: mockSendParentThreadMessageApi,
  cancelScheduledParentMessageApi: mockCancelScheduledParentMessageApi,
  sendScheduledParentMessageNowApi: mockSendScheduledParentMessageNowApi,
  translateMessageApi: mockTranslateMessageApi,
  uploadStorageFile: mockUploadStorageFile,
  isOfflineQueuedError: () => false,
  recallMessageApi: vi.fn(),
}));

vi.mock("@/core", () => ({
  useI18n: () => ({ locale: "zh", t: (k: string) => k }),
}));

vi.mock("@/components/ui/sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("@/features/agent/InlineTextAssistTrigger", () => ({
  InlineTextAssistTrigger: () => null,
}));

vi.mock("@/lib/use-agent-workspace-refresh", () => ({
  useAgentWorkspaceRefresh: () => {},
}));

vi.mock("@/lib/datetime", async () => {
  const actual = await vi.importActual<typeof import("@/lib/datetime")>("@/lib/datetime");
  return {
    ...actual,
    formatShortMonthDayTime: (v?: string | null) => v ?? "",
  };
});

vi.mock("@/features/shared/workbench-primitives", async () => {
  const actual = await vi.importActual<typeof import("@/features/shared/workbench-primitives")>(
    "@/features/shared/workbench-primitives",
  );
  return {
    ...actual,
    useRoleSandboxWriteGuard: () => mockSandboxState,
  };
});

import {
  formatQuietHoursNextAvailable,
  ParentMessagesView,
} from "@/features/parent/ParentMessagesView";
import { MessageTimelineBubbleList } from "@/features/messaging/MessageTimelineBubbleList";

const activeChild: LinkedChildSummary = {
  studentId: "stu_1",
  displayName: "林小宇",
  displayNameEn: "Xiaoyu Lin",
  relationship: "mother",
  className: "初二(1)班",
  classNameEn: "Grade 8 Class 1",
  attendanceRate: 98,
  averageScore: 91,
  completedAssignments: 12,
  totalAssignments: 12,
};

const quietTeacher: HomeSchoolContactTeacher = {
  teacherId: "tch_quiet",
  displayName: "林梅",
  displayNameEn: "Mei Lin",
  email: "linmei@school.cn",
  classId: "cls_1",
  className: "初二(1)班",
  classNameEn: "Grade 8 Class 1",
  subjects: ["数学"],
  subjectsEn: ["Math"],
  unreadCount: 0,
  lastMessageAt: null,
  lastMessagePreview: null,
  quietHoursStart: "22:00",
  quietHoursEnd: "07:00",
  inQuietHours: true,
  nextAvailableAt: "2026-12-24T23:00:00Z", // 2026-12-25 07:00 Asia/Shanghai
};

const officeHoursTeacher: HomeSchoolContactTeacher = {
  ...quietTeacher,
  teacherId: "tch_office",
  displayName: "陈晨",
  displayNameEn: "Chen Chen",
  inQuietHours: false,
  nextAvailableAt: null,
};

describe("formatQuietHoursNextAvailable", () => {
  it("formats same-day and next-day office hours in Asia/Shanghai", () => {
    const eveningNow = new Date("2026-12-24T14:30:00Z"); // 2026-12-24 22:30 CST
    expect(formatQuietHoursNextAvailable("2026-12-24T23:00:00Z", eveningNow)).toBe("明日 07:00");

    const noonNow = new Date("2026-12-24T05:15:00Z"); // 2026-12-24 13:15 CST
    expect(formatQuietHoursNextAvailable("2026-12-24T06:30:00Z", noonNow)).toBe("今日 14:30");

    expect(formatQuietHoursNextAvailable(null, eveningNow)).toBe("下一办公时段");
  });
});

describe("ParentMessagesView quiet hours & scheduled delivery UI", () => {
  it("renders quiet hours badges in teacher list, header, and non-blocking banner when teacher is in quiet hours", () => {
    mockSandboxState.isSandbox = false;
    const html = renderToStaticMarkup(
      createElement(ParentMessagesView, {
        activeChild,
        currentUserId: "par_1",
        teachers: [quietTeacher, officeHoursTeacher],
      }),
    );

    expect(html).toContain('data-testid="teacher-quiet-hours-badge-tch_quiet"');
    expect(html).not.toContain('data-testid="teacher-quiet-hours-badge-tch_office"');
    expect(html).toContain('data-testid="thread-header-quiet-hours-badge"');
    expect(html).toContain("免打扰中 22:00–07:00");
    expect(html).toContain('data-testid="parent-quiet-hours-banner"');
    expect(html).toContain('data-testid="quiet-hours-mode-scheduled"');
    expect(html).toContain('data-testid="quiet-hours-mode-immediate"');
    expect(html).toContain("定时至办公时段送达");
    expect(html).toContain("立即发送");
  });

  it("omits quiet hours badge and banner when selected teacher is in normal office hours", () => {
    mockSandboxState.isSandbox = false;
    const html = renderToStaticMarkup(
      createElement(ParentMessagesView, {
        activeChild,
        currentUserId: "par_1",
        teachers: [officeHoursTeacher],
      }),
    );

    expect(html).not.toContain('data-testid="thread-header-quiet-hours-badge"');
    expect(html).not.toContain('data-testid="parent-quiet-hours-banner"');
    expect(html).not.toContain('data-testid="quiet-hours-mode-scheduled"');
  });

  it("disables quiet hours scheduled and immediate mode controls in sandbox mode", () => {
    mockSandboxState.isSandbox = true;
    const html = renderToStaticMarkup(
      createElement(ParentMessagesView, {
        activeChild,
        currentUserId: "par_1",
        teachers: [quietTeacher],
      }),
    );

    expect(html).toContain("当前处于只读体验模式，发送信笺将被安全拦截。");
    expect(html).toMatch(/data-testid="quiet-hours-mode-scheduled"[^>]*disabled=""/);
    expect(html).toMatch(/data-testid="quiet-hours-mode-immediate"[^>]*disabled=""/);
    mockSandboxState.isSandbox = false;
  });
});

describe("MessageTimelineBubbleList scheduled messages rendering", () => {
  const scheduledMsg: HomeSchoolThreadMessage = {
    id: "msg_sched_1",
    classId: "cls_1",
    studentUserId: "stu_1",
    senderId: "par_1",
    senderName: "林妈妈",
    senderNameEn: "Mom Lin",
    senderRole: "parent",
    recipientId: "tch_quiet",
    recipientName: "林梅",
    recipientNameEn: "Mei Lin",
    subject: "",
    body: "老师您好，明天孩子稍微晚到十分钟。",
    readAt: null,
    createdAt: "2026-12-24T14:40:00Z",
    scheduledAt: "2026-12-24T23:00:00Z",
    deliveryStatus: "scheduled",
  };

  it("renders scheduled badge with send-now and cancel actions instead of recall for pending scheduled messages", () => {
    const html = renderToStaticMarkup(
      createElement(MessageTimelineBubbleList, {
        messages: [scheduledMsg],
        isMine: (m) => m.senderId === "par_1",
        voiceTestIdPrefix: "parent-msg-voice",
        formatDate: (v) => v ?? "",
        onRecall: vi.fn(),
        onCancelScheduled: vi.fn(),
        onSendScheduledNow: vi.fn(),
        showSenderHeader: true,
        recalledText: "（此条留言已撤回）",
        recallIcon: null,
        recallButtonClassName: "h-6 px-1.5 text-xs",
        emptyText: "空",
        scrollerClassName: "",
        contentClassName: "",
      }),
    );

    expect(html).toContain('data-testid="scheduled-message-badge-msg_sched_1"');
    expect(html).toContain("待送达");
    expect(html).toContain("2026-12-24T23:00:00Z");
    expect(html).toContain('data-testid="scheduled-message-send-now-msg_sched_1"');
    expect(html).toContain('data-testid="scheduled-message-cancel-msg_sched_1"');
    expect(html).not.toContain(">撤回<");
  });

  it("disables scheduled timeline actions in sandbox mode", () => {
    const html = renderToStaticMarkup(
      createElement(MessageTimelineBubbleList, {
        messages: [scheduledMsg],
        isMine: (m) => m.senderId === "par_1",
        voiceTestIdPrefix: "parent-msg-voice",
        formatDate: (v) => v ?? "",
        onRecall: vi.fn(),
        onCancelScheduled: vi.fn(),
        onSendScheduledNow: vi.fn(),
        isSandbox: true,
        showSenderHeader: true,
        recalledText: "（此条留言已撤回）",
        recallIcon: null,
        recallButtonClassName: "h-6 px-1.5 text-xs",
        emptyText: "空",
        scrollerClassName: "",
        contentClassName: "",
      }),
    );

    expect(html).toMatch(/data-testid="scheduled-message-send-now-msg_sched_1"[^>]*disabled=""/);
    expect(html).toMatch(/data-testid="scheduled-message-cancel-msg_sched_1"[^>]*disabled=""/);
  });
});
