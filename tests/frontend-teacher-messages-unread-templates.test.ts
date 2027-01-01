import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { HomeSchoolContactParent, TeacherMessageTemplateItem } from "@shared/types";
import {
  applyMessageTemplatePlaceholders,
  DEFAULT_K12_MESSAGE_TEMPLATES,
  filterAndSortTeacherContacts,
  findNextUnreadContact,
  getContactKey,
  mergeMessageTemplatesWithDefaults,
} from "../src/client/features/teacher/messageTemplateHelpers";

const ROOT = process.cwd();

function makeContact(overrides: Partial<HomeSchoolContactParent> = {}): HomeSchoolContactParent {
  return {
    parentId: "p-1",
    parentName: "陈妈妈",
    parentNameEn: "Mrs. Chen",
    parentEmail: "chen@example.com",
    relationship: "mother",
    studentId: "stu-1",
    studentName: "陈明",
    studentNameEn: "Chen Ming",
    classId: "cls-1",
    className: "初三(1)班",
    classNameEn: "Grade 9 Class 1",
    unreadCount: 0,
    lastMessageAt: null,
    lastMessagePreview: null,
    ...overrides,
  };
}

describe("教师端家校书信：未读筛选、下一条未读与持久化模板库", () => {
  it("准确替换 {student_name}、{parent_name}、{class_name} 占位符", () => {
    const contact = makeContact({
      parentName: "林妈妈",
      studentName: "林晓",
      className: "高一(3)班",
    });
    const filled = applyMessageTemplatePlaceholders(
      "{parent_name}您好，{student_name}在{class_name}表现非常优秀！",
      contact,
    );
    expect(filled).toBe("林妈妈您好，林晓在高一(3)班表现非常优秀！");

    const fallback = applyMessageTemplatePlaceholders(
      "{parent_name}您好，{student_name}在{class_name}表现很好。",
      null,
    );
    expect(fallback).toBe("家长您好，孩子在本班表现很好。");
  });

  it("内置 K12 默认模板覆盖作业提醒、请假确认、表扬反馈、活动通知四大场景，且自定义模板优先排前", () => {
    const categories = new Set(DEFAULT_K12_MESSAGE_TEMPLATES.map((t) => t.category));
    expect(categories.has("homework")).toBe(true);
    expect(categories.has("leave")).toBe(true);
    expect(categories.has("praise")).toBe(true);
    expect(categories.has("activity")).toBe(true);

    const custom: TeacherMessageTemplateItem = {
      id: "mtpl_1",
      schoolId: "sch_1",
      creatorUserId: "t_1",
      scope: "personal",
      category: "praise",
      title: "期中进步表扬",
      content: "{parent_name}您好，{student_name}本次期中进步显著！",
      isPinned: true,
      usageCount: 3,
      createdAt: "2026-12-26T00:00:00Z",
      updatedAt: "2026-12-26T00:00:00Z",
    };
    const merged = mergeMessageTemplatesWithDefaults([custom]);
    expect(merged[0]?.id).toBe("mtpl_1");
    expect(merged.length).toBe(1 + DEFAULT_K12_MESSAGE_TEMPLATES.length);
  });

  it("仅看未读筛选与关键字搜索叠加生效，未读优先排序，且保留当前正在回复的已读会话", () => {
    const c1 = makeContact({ studentId: "s1", parentId: "p1", studentName: "陈明", parentName: "陈妈妈", unreadCount: 0 });
    const c2 = makeContact({ studentId: "s2", parentId: "p2", studentName: "李华", parentName: "李爸爸", unreadCount: 1 });
    const c3 = makeContact({ studentId: "s3", parentId: "p3", studentName: "王芳", parentName: "王妈妈", unreadCount: 4 });
    const contacts = [c1, c2, c3];

    // 全部模式：未读置顶（未读多者在前）
    const allSorted = filterAndSortTeacherContacts(contacts, {
      searchQuery: "",
      unreadOnly: false,
    });
    expect(allSorted.map((c) => c.studentId)).toEqual(["s3", "s2", "s1"]);

    // 仅看未读模式：仅显示 unreadCount > 0
    const unreadOnly = filterAndSortTeacherContacts(contacts, {
      searchQuery: "",
      unreadOnly: true,
    });
    expect(unreadOnly.map((c) => c.studentId)).toEqual(["s3", "s2"]);

    // 仅看未读 + 关键字搜索叠加
    const unreadAndSearch = filterAndSortTeacherContacts(contacts, {
      searchQuery: "李",
      unreadOnly: true,
    });
    expect(unreadAndSearch.map((c) => c.studentId)).toEqual(["s2"]);

    // 打开 c1（假设刚被标记为已读）时通过 retainedUnreadKey 保留在列表中不被瞬间移出视野
    const retained = filterAndSortTeacherContacts(contacts, {
      searchQuery: "",
      unreadOnly: true,
      retainedUnreadKey: getContactKey(c1),
    });
    expect(retained.map((c) => c.studentId)).toEqual(["s3", "s2", "s1"]);
  });

  it("下一条未读按序轮转跳转并支持关键字过滤", () => {
    const c1 = makeContact({ studentId: "s1", parentId: "p1", studentName: "陈明", parentName: "陈妈妈", unreadCount: 0 });
    const c2 = makeContact({ studentId: "s2", parentId: "p2", studentName: "李华", parentName: "李爸爸", unreadCount: 2 });
    const c3 = makeContact({ studentId: "s3", parentId: "p3", studentName: "王芳", parentName: "王妈妈", unreadCount: 1 });
    const contacts = [c1, c2, c3];

    expect(findNextUnreadContact(contacts, c1)?.studentId).toBe("s2");
    expect(findNextUnreadContact(contacts, c2)?.studentId).toBe("s3");
    expect(findNextUnreadContact(contacts, c3)?.studentId).toBe("s2");
    expect(findNextUnreadContact([c1], c1)).toBeNull();
  });

  it("遵循顶部工具栏未读筛选、左侧目录零输入、宽幅居中管理弹窗与 rules='none' 规范", () => {
    const viewSrc = readFileSync(
      resolve(ROOT, "src/client/features/teacher/TeacherMessagesView.tsx"),
      "utf8",
    );
    const dialogSrc = readFileSync(
      resolve(ROOT, "src/client/features/teacher/TeacherMessageTemplateManagerDialog.tsx"),
      "utf8",
    );

    expect(viewSrc).toContain('data-testid="teacher-messages-filter-all"');
    expect(viewSrc).toContain('data-testid="teacher-messages-filter-unread"');
    expect(viewSrc).toContain('data-testid="teacher-messages-next-unread-btn"');
    expect(viewSrc).toContain('data-testid="teacher-msg-template-picker-btn"');
    expect(viewSrc).toContain('data-testid="teacher-msg-manage-templates-btn"');

    expect(dialogSrc).toContain('data-layout-mode="workspace"');
    expect(dialogSrc).toContain('rules="none"');
    expect(dialogSrc).toContain("guardWrite(");
  });
});
