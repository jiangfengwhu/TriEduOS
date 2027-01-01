import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildNavItems } from "../src/client/App";
import {
  normalizeTabAliasForRole,
  resolveNotificationNavigation,
} from "../src/client/lib/notification-router";
import { resolveAppNotificationNavigation } from "../src/client/features/shell/NotificationInboxDrawer";
import { shouldPreservePendingMessagesSectionOnChildChange } from "../src/client/features/workspaces/ParentWorkbench";

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

describe("家长端班级公告深链契约、切子女竞态防护与收件箱装订留白", () => {
  describe("1. 统一公告深链与历史通知兼容兜底", () => {
    it("新公告通知（targetView='messages', category='announcement'）直接落位 messages 并透传 section='notices'", () => {
      const target = resolveNotificationNavigation("parent", "messages", "stu_child_b", {
        category: "announcement",
        targetEntityId: "ann_100",
        childStudentId: "stu_child_b",
      });
      expect(target).toEqual({
        tab: "messages",
        section: "notices",
        targetEntityId: "ann_100",
        childStudentId: "stu_child_b",
        category: "announcement",
      });
    });

    it("历史库旧公告通知（targetView='attendance', category='announcement'）直接落位 messages 并透传 section='notices'", () => {
      const target = resolveNotificationNavigation("parent", "attendance", "stu_child_a", {
        category: "announcement",
        targetEntityId: "ann_legacy_1",
        childStudentId: "stu_child_a",
      });
      expect(target).toEqual({
        tab: "messages",
        section: "notices",
        targetEntityId: "ann_legacy_1",
        childStudentId: "stu_child_a",
        category: "announcement",
      });
    });

    it("旧 notices 别名统一映射至 messages 并透传 section='notices'", () => {
      expect(normalizeTabAliasForRole("parent", "notices")).toBe("messages");
      const target = resolveNotificationNavigation("parent", "notices", "stu_child_b");
      expect(target).toEqual({
        tab: "messages",
        section: "notices",
        targetEntityId: null,
        childStudentId: "stu_child_b",
        category: null,
      });
    });

    it("考勤类通知（targetView='attendance', category='attendance'）继续落位 timetable", () => {
      const target = resolveNotificationNavigation("parent", "attendance", "stu_child_a", {
        category: "attendance",
        targetEntityId: "lv_1",
        childStudentId: "stu_child_a",
      });
      expect(target).toEqual({
        tab: "timetable",
        targetEntityId: "lv_1",
        childStudentId: "stu_child_a",
        category: "attendance",
      });
    });

    it("resolveAppNotificationNavigation 对新旧公告通知均返回 messages", () => {
      expect(
        resolveAppNotificationNavigation("parent", {
          category: "announcement",
          targetView: "messages",
          targetEntityId: "ann_1",
          childStudentId: "stu_child_b",
        }).tab,
      ).toBe("messages");

      expect(
        resolveAppNotificationNavigation("parent", {
          category: "announcement",
          targetView: "attendance",
          targetEntityId: "ann_legacy",
          childStudentId: "stu_child_b",
        }).tab,
      ).toBe("messages");

      expect(
        resolveAppNotificationNavigation("parent", {
          category: "announcement",
          targetView: "notices",
          targetEntityId: "ann_alias",
          childStudentId: "stu_child_b",
        }).tab,
      ).toBe("messages");
    });
  });

  describe("2. 多子女切换竞态防护", () => {
    it("跨子女点击子女 B 公告通知切至子女 B 时保留 pendingMessagesSection", () => {
      expect(
        shouldPreservePendingMessagesSectionOnChildChange("stu_child_b", {
          notificationFocus: {
            targetEntityId: "ann_b_1",
            category: "announcement",
            section: "notices",
            childStudentId: "stu_child_b",
            nonce: 1,
          },
        }),
      ).toBe(true);
    });

    it("用户手动切换至非目标子女 A 时清空 pendingMessagesSection", () => {
      expect(
        shouldPreservePendingMessagesSectionOnChildChange("stu_child_a", {
          notificationFocus: {
            targetEntityId: "ann_b_1",
            category: "announcement",
            section: "notices",
            childStudentId: "stu_child_b",
            nonce: 1,
          },
        }),
      ).toBe(false);
    });

    it("无待执行深链聚焦时切换子女应清空 pendingMessagesSection", () => {
      expect(shouldPreservePendingMessagesSectionOnChildChange("stu_child_a", {})).toBe(false);
    });

    it("ParentMessagesView 切子女重置副作用同步保留公告与家长会深链焦点", () => {
      const src = readRepoFile("src/client/features/parent/ParentMessagesView.tsx");
      expect(src).toContain("preserveNoticeFocus");
      expect(src).toContain("preserveConferenceFocus");
      expect(src).toContain('notificationFocus.section === "notices"');
      expect(src).toContain('notificationFocus.section === "letters"');
    });
  });

  describe("3. 侧栏角标对齐与收件箱只读未读摘要条、装订环安全留白", () => {
    it("家长端侧栏未读公告与未读家校消息统一归口至家校信箱角标", () => {
      const items = buildNavItems("parent", 1, "parent", {
        unreadAnnouncements: 2,
      });
      expect(items.find((i) => i.id === "timetable")?.badge).toBeUndefined();
      expect(items.find((i) => i.id === "messages")?.badge).toBe(3);
    });

    it("NotificationInboxDrawer 移除外层 p-0、提供 pl-9/sm:pl-10 装订安全留白并保持零输入只读未读摘要条", () => {
      const src = readRepoFile("src/client/features/shell/NotificationInboxDrawer.tsx");
      expect(src).not.toContain("overflow-x-hidden p-0");
      expect(src).toContain("pl-9 sm:max-w-md sm:pl-10");
      expect(src).toContain("待查看未读摘要");
      expect(src).toContain("查看未读公告");
      expect(src).toContain("前往家校信箱");
      expect(src).toContain('data-testid="notification-parent-unread-summary"');
      expect(src).toContain('rules="none"');
      expect(src).not.toContain("<Input");
      expect(src).not.toContain("<input");
    });
  });
});
