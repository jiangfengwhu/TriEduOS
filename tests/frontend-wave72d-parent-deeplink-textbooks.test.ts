import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildNavItems } from "@/App";
import {
  DEFAULT_FEATURE_FLAGS_BY_ROLE,
  resetFeatureFlagOverrides,
} from "@/lib/featureFlags";
import {
  resolveNotificationNavigation,
  WORKSPACE_TAB_IDS_BY_ROLE,
} from "@/lib/notification-router";
import {
  resolveParentNotificationTab,
  VALID_PARENT_TABS,
} from "@/lib/parent-hub";
import { parseWorkspaceUrl } from "@/lib/url-routing";
import { resolveRoleSafeTargetTab } from "@/features/agent/agentCitations";
import { normalizeParentTab } from "@/features/parent/shared";
import { ParentTextbooksView } from "@/features/parent/ParentTextbooksView";
import { getRequiredSlicesForParentTab } from "@/features/workspaces/ParentWorkbench";
import type { LinkedChildSummary } from "../src/shared/types";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("Wave 72D：家长端统一深链聚焦、课表未读公告角标与只读教材视图", () => {
  beforeEach(() => {
    resetFeatureFlagOverrides();
  });

  afterEach(() => {
    resetFeatureFlagOverrides();
  });

  describe("1. 家长端唯一页签权威契约与旧别名归一化", () => {
    it("VALID_PARENT_TABS 与 WORKSPACE_TAB_IDS_BY_ROLE.parent 保持单一真相源一致", () => {
      expect(Array.from(VALID_PARENT_TABS).sort()).toEqual(
        [...WORKSPACE_TAB_IDS_BY_ROLE.parent].sort(),
      );
      expect(VALID_PARENT_TABS.has("weekly-report")).toBe(true);
      expect(VALID_PARENT_TABS.has("timetable")).toBe(true);
      expect(VALID_PARENT_TABS.has("messages")).toBe(true);
      expect(VALID_PARENT_TABS.has("textbooks")).toBe(false);
      expect(VALID_PARENT_TABS.has("weekly-reports")).toBe(false);
      expect(VALID_PARENT_TABS.has("attendance")).toBe(false);
      expect(VALID_PARENT_TABS.has("communication")).toBe(false);
    });

    it("resolveParentNotificationTab 与 normalizeParentTab 统一归一化全部家长旧页签别名", () => {
      const aliasCases: Array<[string, string]> = [
        ["weekly-reports", "weekly-report"],
        ["reports", "weekly-report"],
        ["attendance", "timetable"],
        ["schedule", "timetable"],
        ["notices", "messages"],
        ["communication", "messages"],
        ["textbooks", "overview"],
      ];

      for (const [legacy, canonical] of aliasCases) {
        expect(resolveParentNotificationTab(legacy)).toBe(canonical);
        expect(normalizeParentTab(legacy)).toEqual({
          tab: canonical,
        });
        expect(resolveNotificationNavigation("parent", legacy).tab).toBe(canonical);
      }
    });

    it("历史 textbooks 深链统一收敛回 overview 并由工作台拉起只读教材弹窗", () => {
      expect(DEFAULT_FEATURE_FLAGS_BY_ROLE.parent).toEqual({});
      expect(normalizeParentTab("textbooks")).toEqual({
        tab: "overview",
      });
      expect(resolveParentNotificationTab("textbooks")).toBe("overview");
    });
  });

  describe("2. 家长侧边栏未读公告角标与 4 核心导航收敛", () => {
    it("buildNavItems 固定展示 4 个核心导航并将未读公告与家校消息角标统一归口至 messages", () => {
      const items = buildNavItems("parent", 2, "parent", {
        unreadAnnouncements: 4,
      });
      const timetableItem = items.find((i) => i.id === "timetable");
      const messagesItem = items.find((i) => i.id === "messages");
      const textbooksItem = items.find((i) => i.id === "textbooks");

      expect(items.map((i) => i.id)).toEqual([
        "overview",
        "weekly-report",
        "timetable",
        "messages",
      ]);
      expect(timetableItem?.badge).toBeUndefined();
      expect(messagesItem?.badge).toBe(6);
      expect(textbooksItem).toBeUndefined();

      // 无未读公告时不展示角标
      const zeroBadgeItems = buildNavItems("parent", 0, "parent", {
        unreadAnnouncements: 0,
      });
      expect(zeroBadgeItems.find((i) => i.id === "timetable")?.badge).toBeUndefined();
      expect(zeroBadgeItems.find((i) => i.id === "messages")?.badge).toBeUndefined();
    });
  });

  describe("3. AI 引用白名单与家长教材深链可达性", () => {
    it("resolveRoleSafeTargetTab 将家长端教材类引用统一收口至 overview", () => {
      expect(resolveRoleSafeTargetTab("parent", "textbooks", "textbook")).toBe("overview");
      expect(resolveRoleSafeTargetTab("parent", undefined, "textbook")).toBe("overview");
      expect(resolveRoleSafeTargetTab("parent", undefined, "chapter")).toBe("overview");
      expect(resolveRoleSafeTargetTab("parent", undefined, "courseware")).toBe("overview");
      expect(resolveRoleSafeTargetTab("parent", "attendance", "announcement")).toBe("timetable");
      expect(resolveRoleSafeTargetTab("parent", "notices", "announcement")).toBe("messages");
      expect(resolveRoleSafeTargetTab("parent", "weekly-reports", "weekly_report")).toBe(
        "weekly-report",
      );
      expect(resolveRoleSafeTargetTab("parent", "communication", "message")).toBe("messages");
    });

    it("parseWorkspaceUrl 正确解析家长端 childId、entityId 与旧页签别名", () => {
      const parsed = parseWorkspaceUrl(
        "/parent/attendance",
        "?childId=stu_child_2&entityType=announcement&entityId=ann_42",
      );
      expect(parsed.roleHint).toBe("parent");
      expect(parsed.tab).toBe("attendance");
      expect(parsed.childId).toBe("stu_child_2");
      expect(parsed.entityType).toBe("announcement");
      expect(parsed.entityId).toBe("ann_42");
    });
  });

  describe("4. ParentTextbooksView 只读视图与深链透传契约", () => {
    const sampleChild: LinkedChildSummary = {
      studentId: "stu_child_1",
      displayName: "林小宇",
      displayNameEn: "Lin Xiaoyu",
      relationship: "mother",
      className: "初二(1)班",
      classNameEn: "Grade 8 Class 1",
      attendanceRate: 98,
      completedAssignments: 10,
      totalAssignments: 10,
      averageScore: 91,
    };

    it("ParentTextbooksView SSR 渲染只读标识且不暴露任何写入型编辑控件", () => {
      const html = renderToStaticMarkup(
        createElement(ParentTextbooksView, {
          activeChild: sampleChild,
        }),
      );
      expect(html).toContain('data-parent-view="textbooks"');
      expect(html).toContain('data-readonly="true"');
      expect(html).toContain("林小宇 的教材与学情标准");
      expect(html).toContain("只读伴学参考");
      expect(html).not.toContain("上传教材");
      expect(html).not.toContain("添加教材");
      expect(html).not.toContain("删除教材");
      expect(html).not.toContain("新建批注");

      const src = readClient("features/parent/ParentTextbooksView.tsx");
      expect(src).not.toContain("addWorkbenchTextbooks");
      expect(src).not.toContain("removeWorkbenchTextbook");
      expect(src).not.toContain("createDocumentAnnotationApi");
      expect(src).not.toContain("deleteDocumentAnnotationApi");
      expect(src).not.toContain("updateStudentChapterProgress");
      expect(src).not.toContain("createCustomTextbookApi");
    });

    it("ParentTextbooksView 在 embedded 模式下跳过内部重复纸眉与 READ ONLY 印章，并支持 initialSubject 透传", () => {
      const embeddedHtml = renderToStaticMarkup(
        createElement(ParentTextbooksView, {
          activeChild: sampleChild,
          initialSubject: "数学",
          embedded: true,
        }),
      );
      expect(embeddedHtml).toContain('data-parent-view="textbooks"');
      expect(embeddedHtml).toContain('data-readonly="true"');
      expect(embeddedHtml).not.toContain("林小宇 的教材与学情标准");
      expect(embeddedHtml).not.toContain("READ ONLY");

      const sharedSrc = readClient("features/parent/shared.tsx");
      expect(sharedSrc).toContain("initialSubject={subjectHint}");
      expect(sharedSrc).toContain("embedded={true}");
      expect(sharedSrc).toContain('data-layout-mode="workspace"');
      expect(sharedSrc).toContain("max-w-[min(96vw,1280px)]");
      expect(sharedSrc).toContain('data-testid="parent-readonly-textbooks-badge"');
    });

    it("App.tsx 与 ParentWorkbench 完整透传 notificationFocus、onRefreshBadges 与 ParentReadonlyTextbooksDrawer", () => {
      expect(getRequiredSlicesForParentTab("overview")).toEqual(["hub", "unreadSummary"]);
      expect(getRequiredSlicesForParentTab("timetable")).toEqual(["hub", "leaveRequests"]);

      const appSrc = readClient("App.tsx");
      expect(appSrc).toContain("unreadAnnouncements");
      expect(appSrc).toContain("refreshBadgeCounts");
      expect(appSrc).toContain("onRefreshBadges={refreshBadgeCounts}");
      expect(appSrc).toContain("notificationFocus={notificationFocus}");
      expect(appSrc).toContain("parsed.childId");
      expect(appSrc).toContain("parsed.entityId");

      const wbSrc = readClient("features/workspaces/ParentWorkbench.tsx");
      expect(wbSrc).toContain("ParentReadonlyTextbooksDrawer");
      expect(wbSrc).toContain("onClearNotificationFocus");
      expect(wbSrc).toContain("onRefreshBadges");

      const ttSrc = readClient("features/parent/ParentTimetableNoticesView.tsx");
      expect(ttSrc).toContain("highlightedLeaveId");

      const msgSrc = readClient("features/parent/ParentMessagesView.tsx");
      expect(msgSrc).toContain("highlightedNoticeId");
      expect(msgSrc).toContain('setNoticeFilter("all")');

      const ovSrc = readClient("features/parent/ParentOverviewView.tsx");
      expect(ovSrc).toContain("highlightedAssignmentId");
      expect(ovSrc).toContain("highlightedHighlightId");
    });
  });
});
