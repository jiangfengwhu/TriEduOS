import { describe, expect, it } from "vitest";
import {
  detectMessageSourceLocale,
  isPlaceholderSubject,
  LEAVE_ATTACHMENT_ACCEPT,
  MESSAGE_ATTACHMENT_ACCEPT,
  resolveDefaultTranslationTargetLocale,
  validateAttachmentFile,
} from "../src/client/lib/messaging-utils";
import {
  resolveNotificationNavigation,
  VALID_TABS_BY_ROLE,
} from "../src/client/lib/notification-router";

describe("notification-router: role-aware deep-link routing", () => {
  it("maps teacher attendance and classes:attendance targets to classes + attendance subtab", () => {
    const legacyNav = resolveNotificationNavigation("teacher", "attendance", null, {
      targetEntityId: "lr-123",
      childStudentId: null,
      category: "attendance",
    });
    expect(legacyNav.tab).toBe("classes");
    expect(legacyNav.classesSubtab).toBe("attendance");
    expect(legacyNav.targetEntityId).toBe("lr-123");

    const explicitNav = resolveNotificationNavigation("teacher", "classes:attendance", null, {
      targetEntityId: "lr-456",
      childStudentId: null,
      category: "attendance",
    });
    expect(explicitNav.tab).toBe("classes");
    expect(explicitNav.classesSubtab).toBe("attendance");
    expect(explicitNav.targetEntityId).toBe("lr-456");
  });

  it("maps teacher communication to messages and unknown tabs safely to overview", () => {
    expect(resolveNotificationNavigation("teacher", "communication").tab).toBe("messages");
    expect(resolveNotificationNavigation("teacher", "nonexistent-tab").tab).toBe("overview");
    expect(resolveNotificationNavigation("teacher", null).tab).toBe("overview");
  });

  it("maps parent reports/messages and preserves childStudentId & targetEntityId", () => {
    const rep = resolveNotificationNavigation("parent", "reports", "stu-1", {
      targetEntityId: "rep-1",
      childStudentId: "stu-1",
      category: "grade",
    });
    expect(rep.tab).toBe("weekly-reports");
    expect(rep.childStudentId).toBe("stu-1");
    expect(rep.targetEntityId).toBe("rep-1");

    const msg = resolveNotificationNavigation("parent", "messages", "stu-2");
    expect(msg.tab).toBe("communication");
    expect(msg.childStudentId).toBe("stu-2");

    const ann = resolveNotificationNavigation("parent", "attendance", "stu-1", {
      targetEntityId: "ann-9",
      childStudentId: "stu-1",
      category: "announcement",
    });
    expect(ann.tab).toBe("attendance");
    expect(ann.targetEntityId).toBe("ann-9");
    expect(resolveNotificationNavigation("parent", "unknown_view").tab).toBe("overview");
    expect(resolveNotificationNavigation("parent", "textbooks", "stu-1").tab).toBe("overview");
    expect(
      resolveNotificationNavigation("parent", "textbooks", "stu-1", undefined, {
        featureFlags: { enableParentTextbooksNav: true },
      }).tab,
    ).toBe("textbooks");
  });

  it("maps student assignments to homework and guarantees valid tabs for all roles", () => {
    expect(resolveNotificationNavigation("student", "assignments").tab).toBe("homework");
    expect(resolveNotificationNavigation("student", "bogus").tab).toBe("overview");
    for (const role of ["teacher", "student", "parent"] as const) {
      const result = resolveNotificationNavigation(role, "totally-unknown");
      expect(VALID_TABS_BY_ROLE[role].has(result.tab)).toBe(true);
    }
  });
});

describe("messaging-utils: smart translation direction & placeholder subject filtering", () => {
  it("detects source locale accurately including mixed sentences", () => {
    expect(detectMessageSourceLocale("Please bring your lab coat tomorrow.")).toBe("en");
    expect(detectMessageSourceLocale("明天请带实验服到教室。")).toBe("zh-CN");
    expect(detectMessageSourceLocale("今天 Unit 3 数学测验进步很大！")).toBe("zh-CN");
    expect(detectMessageSourceLocale("Great progress on Unit 3 math quiz today!")).toBe("en");
  });

  it("resolves default translation target into UI locale when message language differs", () => {
    // Chinese UI reading English message -> translate to zh-CN
    expect(resolveDefaultTranslationTargetLocale("Hello, how is Leo doing?", "zh-CN")).toBe("zh-CN");
    // English UI reading Chinese message -> translate to en
    expect(resolveDefaultTranslationTargetLocale("老师您好，孩子今天状态如何？", "en")).toBe("en");
    // Same language as UI -> flip to the other language
    expect(resolveDefaultTranslationTargetLocale("老师您好，孩子今天状态如何？", "zh-CN")).toBe("en");
    expect(resolveDefaultTranslationTargetLocale("Hello, how is Leo doing?", "en")).toBe("zh-CN");
  });

  it("filters empty and legacy/system placeholder subjects", () => {
    expect(isPlaceholderSubject("")).toBe(true);
    expect(isPlaceholderSubject("   ")).toBe(true);
    expect(isPlaceholderSubject(null)).toBe(true);
    expect(isPlaceholderSubject("家校沟通")).toBe(true);
    expect(isPlaceholderSubject("家校沟通 / Home-School Message")).toBe(true);
    expect(isPlaceholderSubject("教师家校沟通 / Teacher Update")).toBe(true);
    expect(isPlaceholderSubject("关于期中考试复习安排")).toBe(false);
    expect(isPlaceholderSubject("Math homework question")).toBe(false);
  });
});

describe("messaging-utils: attachment whitelist aligned with backend storage_service.go", () => {
  it("accepts supported message & leave attachment types and rejects unsupported ones", () => {
    expect(MESSAGE_ATTACHMENT_ACCEPT).not.toContain(".xlsx");
    expect(MESSAGE_ATTACHMENT_ACCEPT).not.toContain(".xls");
    expect(MESSAGE_ATTACHMENT_ACCEPT).not.toContain("image/*");
    expect(LEAVE_ATTACHMENT_ACCEPT).not.toContain("image/*");

    expect(validateAttachmentFile({ name: "photo.jpg", type: "image/jpeg" }, "message").valid).toBe(true);
    expect(validateAttachmentFile({ name: "notes.md", type: "text/markdown" }, "message").valid).toBe(true);
    expect(validateAttachmentFile({ name: "notes.md", type: "" }, "message").valid).toBe(true);
    expect(validateAttachmentFile({ name: "doc.pdf", type: "application/pdf" }, "leave").valid).toBe(true);

    // Rejected types
    expect(
      validateAttachmentFile(
        { name: "grades.xlsx", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
        "message",
      ).valid,
    ).toBe(false);
    expect(validateAttachmentFile({ name: "anim.gif", type: "image/gif" }, "message").valid).toBe(false);
    expect(validateAttachmentFile({ name: "live.heic", type: "image/heic" }, "leave").valid).toBe(false);
    expect(validateAttachmentFile({ name: "report.docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }, "leave").valid).toBe(false);
  });
});
