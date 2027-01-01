import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { NotificationItem, StudentAssignmentDetail } from "@shared/types";
import {
  buildClassCommentListQuery,
  MAX_CLASS_COMMENT_CHARS,
  validateClassCommentDraft,
} from "../src/client/lib/class-comments-api";
import { resolveNotificationNavigation } from "../src/client/lib/notification-router";
import { ClassCommentThread } from "../src/client/features/shared/ClassCommentThread";
import {
  canOpenStudentPrivateComments,
  StudentAssignmentsView,
} from "../src/client/features/student/StudentAssignmentsView";
import {
  filterStudentStripNotifications,
  resolveStudentNotificationAction,
} from "../src/client/features/workspaces/StudentWorkbench";

const ROOT = resolve(process.cwd());

function makeNotification(overrides: Partial<NotificationItem>): NotificationItem {
  return {
    id: "notif_1",
    schoolId: "sch_1",
    userId: "stu_1",
    role: "student",
    category: "message",
    severity: "info",
    title: "测试通知",
    body: "通知内容",
    targetView: "schedule",
    targetEntityId: null,
    childStudentId: null,
    isRead: false,
    readAt: null,
    createdAt: "2026-12-27T10:00:00Z",
    ...overrides,
  };
}

function makeStudentAssignment(
  overrides: Partial<StudentAssignmentDetail>,
): StudentAssignmentDetail {
  return {
    id: "asg_01",
    courseId: "crs_01",
    courseNameZh: "数学",
    courseNameEn: "Mathematics",
    classId: "cls_01",
    className: "九年级一班",
    classNameEn: "Grade 9 Class 1",
    titleZh: "二次函数专题练习",
    titleEn: "Quadratic Functions",
    descriptionZh: "完成全部题目并写出过程",
    descriptionEn: "Finish all questions",
    assignmentType: "homework",
    dueAt: "2026-12-30T12:00:00Z",
    maxScore: 100,
    status: "published",
    allowComments: true,
    questions: [],
    rubric: [],
    submissionId: "sub_pending_01",
    submissionContent: "",
    quizAnswers: [],
    submissionAttachmentKey: null,
    submissionStatus: "pending",
    score: null,
    feedback: null,
    aiSuggestedScore: null,
    aiFeedback: null,
    submittedAt: null,
    gradedAt: null,
    isOverdue: false,
    ...overrides,
  };
}

describe("班级答疑讨论区与作业/公告评论流（前端校验与三端组件渲染）", () => {
  it("validateClassCommentDraft 正确校验空白与 1000 字符上限", () => {
    expect(validateClassCommentDraft("   \n\t  ")).toEqual({
      ok: false,
      error: "请输入评论内容后再发送",
    });

    const exact = "题".repeat(MAX_CLASS_COMMENT_CHARS);
    expect(validateClassCommentDraft(`  ${exact}  `)).toEqual({
      ok: true,
      text: exact,
    });

    const over = "题".repeat(MAX_CLASS_COMMENT_CHARS + 1);
    const overRes = validateClassCommentDraft(over);
    expect(overRes.ok).toBe(false);
    if (!overRes.ok) {
      expect(overRes.error).toContain("1000");
    }
  });

  it("学生端作业公开答疑在关闭评论时隐藏输入框并展示关闭提示", () => {
    const html = renderToStaticMarkup(
      React.createElement(ClassCommentThread, {
        targetType: "assignment",
        targetId: "asg_01",
        variant: "student",
        defaultExpanded: true,
        initialAllowComments: false,
        testIdPrefix: "stu-asg-closed",
      }),
    );
    expect(html).toContain("评论已关闭");
    expect(html).toContain("stu-asg-closed-closed-notice");
    expect(html).not.toContain("stu-asg-closed-input");
  });

  it("教师端作业公开答疑展示允许评论开关与输入框", () => {
    const html = renderToStaticMarkup(
      React.createElement(ClassCommentThread, {
        targetType: "assignment",
        targetId: "asg_01",
        variant: "teacher",
        defaultExpanded: true,
        allowToggleComments: true,
        initialAllowComments: true,
        testIdPrefix: "tea-asg-open",
      }),
    );
    expect(html).toContain("允许评论");
    expect(html).toContain("tea-asg-open-allow-toggle");
    expect(html).toContain("tea-asg-open-input");
  });

  it("家长端在作业私密评论中展示温暖只读提示且不渲染输入框", () => {
    const html = renderToStaticMarkup(
      React.createElement(ClassCommentThread, {
        targetType: "submission",
        targetId: "sub_01",
        variant: "parent",
        defaultExpanded: true,
        testIdPrefix: "par-sub-readonly",
      }),
    );
    expect(html).toContain("仅师生私密可见");
    expect(html).toContain("par-sub-readonly-readonly-notice");
    expect(html).not.toContain("par-sub-readonly-input");
  });

  it("家长端在公告评论开启时可展示追问输入框", () => {
    const html = renderToStaticMarkup(
      React.createElement(ClassCommentThread, {
        targetType: "announcement",
        targetId: "ann_01",
        variant: "parent",
        defaultExpanded: true,
        initialAllowComments: true,
        testIdPrefix: "par-ann-open",
      }),
    );
    expect(html).toContain("par-ann-open-input");
    expect(html).toContain("发布评论");
  });
});

describe("PR #356 班级问答与私密批改评论前端交互缺陷回归测试", () => {
  it("1. StudentWorkbench 通知过滤保留作业/公告回复与鼓励通知，并按目标正确路由", () => {
    const notifications: NotificationItem[] = [
      makeNotification({
        id: "n_asg_reply",
        category: "assignment",
        targetView: "assignments",
        targetEntityId: "asg_42",
        title: "老师回复了你的作业私密留言",
      }),
      makeNotification({
        id: "n_qa_reply",
        category: "assignment",
        targetView: "schedule",
        targetEntityId: "cls_9a",
        title: "老师回复了班级答疑",
      }),
      makeNotification({
        id: "n_ann_reply",
        category: "announcement",
        targetView: "schedule",
        targetEntityId: "ann_7",
        title: "老师回复了公告追问",
      }),
      makeNotification({
        id: "n_enc",
        category: "message",
        targetView: "schedule",
        targetEntityId: "enc_3",
        title: "收到新鼓励",
      }),
      makeNotification({
        id: "n_read",
        category: "assignment",
        targetView: "assignments",
        targetEntityId: "asg_99",
        isRead: true,
      }),
      makeNotification({
        id: "n_attendance",
        category: "attendance",
        targetView: "schedule",
      }),
    ];

    const filtered = filterStudentStripNotifications(notifications);
    expect(filtered.map((n) => n.id)).toEqual([
      "n_asg_reply",
      "n_qa_reply",
      "n_ann_reply",
      "n_enc",
    ]);

    expect(resolveStudentNotificationAction(notifications[0])).toEqual({
      targetTab: "assignments",
      assignmentId: "asg_42",
      shouldFocusEncouragement: false,
      badgeLabel: "作业回复提醒",
      actionLabel: "查看作业详情",
    });

    expect(resolveStudentNotificationAction(notifications[1])).toEqual({
      targetTab: "schedule",
      assignmentId: null,
      shouldFocusEncouragement: false,
      badgeLabel: "班级答疑提醒",
      actionLabel: "查看班级答疑",
    });

    expect(resolveStudentNotificationAction(notifications[2])).toEqual({
      targetTab: "schedule",
      assignmentId: null,
      shouldFocusEncouragement: false,
      badgeLabel: "公告回复提醒",
      actionLabel: "查看公告与课表",
    });

    expect(resolveStudentNotificationAction(notifications[3])).toEqual({
      targetTab: "schedule",
      assignmentId: null,
      shouldFocusEncouragement: true,
      badgeLabel: "新鼓励提醒",
      actionLabel: "定位查看鼓励",
    });
  });

  it("2. StudentAssignmentsView 对 pending 状态作业（含草稿 submissionId）锁定私密评论区", () => {
    const pendingWithSubId = makeStudentAssignment({
      id: "asg_pending",
      submissionId: "sub_draft_01",
      submissionStatus: "pending",
    });
    const submitted = makeStudentAssignment({
      id: "asg_submitted",
      submissionId: "sub_done_01",
      submissionStatus: "submitted",
    });
    const graded = makeStudentAssignment({
      id: "asg_graded",
      submissionId: "sub_graded_01",
      submissionStatus: "graded",
      score: 95,
    });
    const missingSubId = makeStudentAssignment({
      id: "asg_no_sub",
      submissionId: null,
      submissionStatus: "submitted",
    });

    expect(canOpenStudentPrivateComments(pendingWithSubId)).toBe(false);
    expect(canOpenStudentPrivateComments(submitted)).toBe(true);
    expect(canOpenStudentPrivateComments(graded)).toBe(true);
    expect(canOpenStudentPrivateComments(missingSubId)).toBe(false);

    const pendingHtml = renderToStaticMarkup(
      React.createElement(StudentAssignmentsView, {
        assignments: [pendingWithSubId],
        initialAssignmentId: pendingWithSubId.id,
      }),
    );
    expect(pendingHtml).toContain("student-asg-private-comments-locked");
    expect(pendingHtml).toContain("提交本次作业后即可开启与任课老师的一对一私密评论流");
    expect(pendingHtml).not.toContain('data-testid="student-asg-private-comments"');

    const gradedHtml = renderToStaticMarkup(
      React.createElement(StudentAssignmentsView, {
        assignments: [graded],
        initialAssignmentId: graded.id,
      }),
    );
    expect(gradedHtml).toContain('data-testid="student-asg-private-comments"');
    expect(gradedHtml).toContain("student-asg-private-comments-input");
    expect(gradedHtml).not.toContain("student-asg-private-comments-locked");
  });

  it("3. TeacherMessagesView 新建公告显式重置 annAllowComments 为 true", () => {
    const src = readFileSync(
      resolve(ROOT, "src/client/features/teacher/TeacherMessagesView.tsx"),
      "utf8",
    );
    const match = src.match(/const openCreateAnnouncement = \(\) => \{[\s\S]*?\};/);
    expect(match).not.toBeNull();
    expect(match?.[0]).toContain("setAnnAllowComments(true)");
  });

  it("4. ClassCommentThread 切换 targetId/targetType 时重置草稿与回复目标，且三处视图挂载点均绑定含 targetId 的 key", () => {
    const threadSrc = readFileSync(
      resolve(ROOT, "src/client/features/shared/ClassCommentThread.tsx"),
      "utf8",
    );
    expect(threadSrc).toMatch(
      /useEffect\(\(\) => \{[\s\S]*?setDraft\(""\);[\s\S]*?setReplyTo\(null\);[\s\S]*?\}, \[targetId, targetType\]\);/,
    );

    const teacherMessagesSrc = readFileSync(
      resolve(ROOT, "src/client/features/teacher/TeacherMessagesView.tsx"),
      "utf8",
    );
    expect(teacherMessagesSrc).toContain("key={`announcement-${ann.id}`}");
    expect(teacherMessagesSrc).toContain("key={`class_qa-${activeClass.id}`}");

    const studentScheduleSrc = readFileSync(
      resolve(ROOT, "src/client/features/student/StudentScheduleNoticesView.tsx"),
      "utf8",
    );
    expect(studentScheduleSrc).toContain("key={`announcement-${ann.id}`}");
    expect(studentScheduleSrc).toContain("key={`class_qa-${classId}`}");

    const studentAssignmentsSrc = readFileSync(
      resolve(ROOT, "src/client/features/student/StudentAssignmentsView.tsx"),
      "utf8",
    );
    expect(studentAssignmentsSrc).toContain("key={`assignment-${activeAssignment.id}`}");
    expect(studentAssignmentsSrc).toContain("key={`submission-${activeAssignment.submissionId}`}");
  });

  it("5. buildClassCommentListQuery 正确编码 limit/before/offset 分页参数，且空参数向后兼容", () => {
    expect(buildClassCommentListQuery()).toBe("");
    expect(buildClassCommentListQuery({})).toBe("");
    expect(
      buildClassCommentListQuery({
        limit: 50,
        before: "2026-12-27T10:00:00Z|cmt_1",
        offset: 10,
      }),
    ).toBe("?limit=50&before=2026-12-27T10%3A00%3A00Z%7Ccmt_1&offset=10");
  });

  it("6. ClassCommentThread 区分加载失败与空态、支持加载更早评论、删除二次确认及点击回复聚焦滚动", () => {
    const threadSrc = readFileSync(
      resolve(ROOT, "src/client/features/shared/ClassCommentThread.tsx"),
      "utf8",
    );
    expect(threadSrc).toContain("loadError && comments.length === 0");
    expect(threadSrc).toContain("`${tid}-error`");
    expect(threadSrc).toContain("`${tid}-retry`");
    expect(threadSrc).toContain("`${tid}-load-more`");
    expect(threadSrc).toContain("加载更早评论");
    expect(threadSrc).toContain("comment-delete-confirm-");
    expect(threadSrc).toContain("pendingDeleteId");
    expect(threadSrc).toContain("inputRef");
    expect(threadSrc).toContain("scrollIntoView");
  });

  it("7. notification-router 三端公告评论通知对齐 timetable/messages/schedule 并兼容历史 notices", () => {
    expect(resolveNotificationNavigation("parent", "timetable").tab).toBe("timetable");
    expect(resolveNotificationNavigation("parent", "notices").tab).toBe("messages");
    expect(resolveNotificationNavigation("parent", "notices").section).toBe("notices");
    expect(resolveNotificationNavigation("teacher", "messages").tab).toBe("messages");
    expect(resolveNotificationNavigation("teacher", "notices").tab).toBe("messages");
    expect(resolveNotificationNavigation("student", "schedule").tab).toBe("schedule");
    expect(resolveNotificationNavigation("student", "notices").tab).toBe("schedule");
  });
});
