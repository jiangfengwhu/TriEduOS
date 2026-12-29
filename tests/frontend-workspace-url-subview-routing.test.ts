import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  buildStandaloneHashSubView,
  buildWorkspaceHashUrl,
  buildWorkspaceUrl,
  isSubViewAllowedForRole,
  normalizeTabForRole,
  parseStandaloneHashSubView,
  parseWorkspaceUrl,
} from "@/lib/url-routing";
import {
  WorkspacePageView,
  WorkspaceRouteProvider,
} from "@/features/shell/WorkspaceRouteContext";

describe("轻量零依赖 URL 子视图路由与四端主工作区二级视图回归测试", () => {
  describe("1. 四端 URL Hash 序列化与深链解析（含实体 ID、子页签与上级子视图）", () => {
    it("教师端主标签页与二级工作区子视图双向序列化与解析", () => {
      const url = buildWorkspaceHashUrl(
        {
          role: "teacher",
          tab: "assignments",
          subview: "assignment-editor",
          entityId: "asg_2026_01",
          subtab: "bank",
        },
        "/",
        "?joinCode=CLASS8A",
      );
      expect(url).toBe(
        "/?joinCode=CLASS8A#/teacher/assignments?subview=assignment-editor&subtab=bank&entityId=asg_2026_01",
      );

      const parsed = parseWorkspaceUrl("/", "?joinCode=CLASS8A", url.slice(url.indexOf("#")));
      expect(parsed.roleHint).toBe("teacher");
      expect(parsed.tab).toBe("assignments");
      expect(parsed.subview).toBe("assignment-editor");
      expect(parsed.subtab).toBe("bank");
      expect(parsed.entityId).toBe("asg_2026_01");
      expect(parsed.joinCode).toBe("CLASS8A");
    });

    it("教师端多级栈式子视图（学生 360° 画像 -> 学期报告单）完整保留 parentSubview", () => {
      const url = buildWorkspaceHashUrl({
        role: "teacher",
        tab: "classes",
        subview: "term-report-card",
        parentSubview: "student-360",
        entityId: "stu_1001",
      });
      expect(url).toBe(
        "/#/teacher/classes?subview=term-report-card&parentSubview=student-360&entityId=stu_1001",
      );
      const parsed = parseWorkspaceUrl("/", "", url.slice(url.indexOf("#")));
      expect(parsed.roleHint).toBe("teacher");
      expect(parsed.tab).toBe("classes");
      expect(parsed.subview).toBe("term-report-card");
      expect(parsed.parentSubview).toBe("student-360");
      expect(parsed.entityId).toBe("stu_1001");
    });

    it("学生端与家长端 URL 路由同步与刷新恢复参数解析", () => {
      const studentUrl = buildWorkspaceHashUrl({
        role: "student",
        tab: "mistakes",
        subview: "preferences",
        subtab: "appearance",
      });
      const parsedStudent = parseWorkspaceUrl("/", "", studentUrl.slice(studentUrl.indexOf("#")));
      expect(parsedStudent.roleHint).toBe("student");
      expect(parsedStudent.tab).toBe("mistakes");
      expect(parsedStudent.subview).toBe("preferences");
      expect(parsedStudent.subtab).toBe("appearance");

      const parentUrl = buildWorkspaceHashUrl({
        role: "parent",
        tab: "weekly-report",
        subview: "ai-automation-hub",
        subtab: "parent-companion",
        childId: "stu_child_99",
      });
      const parsedParent = parseWorkspaceUrl("/", "", parentUrl.slice(parentUrl.indexOf("#")));
      expect(parsedParent.roleHint).toBe("parent");
      expect(parsedParent.tab).toBe("weekly-report");
      expect(parsedParent.subview).toBe("ai-automation-hub");
      expect(parsedParent.subtab).toBe("parent-companion");
      expect(parsedParent.childId).toBe("stu_child_99");
    });

    it("运维独立路径 /ops/observability 保留 pathname 并通过 Hash 承载工单与错误分组子视图", () => {
      const feedbackUrl = buildStandaloneHashSubView(
        { subview: "obs-feedback", entityId: "fb_42" },
        "/ops/observability",
        "",
      );
      expect(feedbackUrl).toBe("/ops/observability#subview=obs-feedback&entityId=fb_42");
      const parsedFeedback = parseStandaloneHashSubView(feedbackUrl.slice(feedbackUrl.indexOf("#")));
      expect(parsedFeedback).toEqual({
        subview: "obs-feedback",
        entityId: "fb_42",
        subtab: undefined,
      });

      const clearedUrl = buildStandaloneHashSubView(null, "/ops/observability", "");
      expect(clearedUrl).toBe("/ops/observability");
      expect(parseStandaloneHashSubView("")).toBeNull();
    });

    it("向后兼容旧 buildWorkspaceUrl 契约且不破坏 /share/... 路径解析", () => {
      expect(buildWorkspaceUrl({ role: "teacher", tab: "assignments" })).toBe("/teacher/assignments");
      expect(buildWorkspaceUrl({ role: "student", tab: "textbooks" })).toBe("/student/textbooks");
      expect(buildWorkspaceUrl({ role: "parent", tab: "messages" })).toBe("/parent/messages");
    });
  });

  describe("2. 四端权限守卫与未授权/失效深链优雅回退", () => {
    it("isSubViewAllowedForRole 严格隔离角色与管理员专属子视图", () => {
      // 教师端教学子视图仅教师/管理员可见
      expect(isSubViewAllowedForRole("teacher", "assignment-editor", "teacher")).toBe(true);
      expect(isSubViewAllowedForRole("teacher", "student-360", "teacher")).toBe(true);
      expect(isSubViewAllowedForRole("teacher", "conference-detail", "teacher")).toBe(true);
      expect(isSubViewAllowedForRole("student", "assignment-editor", "student")).toBe(false);
      expect(isSubViewAllowedForRole("parent", "student-360", "parent")).toBe(false);

      // 运维工单与错误分组详情仅 admin 角色可见
      expect(isSubViewAllowedForRole("teacher", "obs-feedback", "admin")).toBe(true);
      expect(isSubViewAllowedForRole("teacher", "obs-error-group", "admin")).toBe(true);
      expect(isSubViewAllowedForRole("teacher", "obs-feedback", "teacher")).toBe(false);
      expect(isSubViewAllowedForRole("student", "obs-error-group", "student")).toBe(false);

      // 三端通用二级工作区（帮助反馈、偏好设置、AI 自动化中心）放行
      for (const role of ["teacher", "student", "parent"] as const) {
        expect(isSubViewAllowedForRole(role, "help-feedback", role)).toBe(true);
        expect(isSubViewAllowedForRole(role, "preferences", role)).toBe(true);
        expect(isSubViewAllowedForRole(role, "ai-automation-hub", role)).toBe(true);
      }

      // 未知或失效 subview 一律拒绝
      expect(isSubViewAllowedForRole("teacher", "nonexistent-subview", "admin")).toBe(false);
      expect(isSubViewAllowedForRole("student", "", "student")).toBe(false);
    });

    it("无效或跨角色页签均通过 normalizeTabForRole 安全回退至 overview", () => {
      expect(normalizeTabForRole("teacher", "system", { userRole: "teacher" })).toBe("overview");
      expect(normalizeTabForRole("teacher", "system", { userRole: "admin" })).toBe("system");
      expect(normalizeTabForRole("student", "classes", { userRole: "student" })).toBe("overview");
      expect(normalizeTabForRole("parent", "lesson-prep", { userRole: "parent" })).toBe("overview");
      expect(normalizeTabForRole("teacher", "invalid-tab-xyz", { userRole: "teacher" })).toBe(
        "overview",
      );
    });
  });

  describe("3. WorkspacePageView 渲染契约（面包屑返回栏 + workspace-page 标识 + SSR 降级兼容）", () => {
    it("在 WorkspaceRouteProvider 内正确渲染 data-layout-mode=\"workspace-page\"、面包屑与返回按钮", () => {
      const html = renderToStaticMarkup(
        createElement(WorkspaceRouteProvider, {
          role: "teacher",
          userRole: "teacher",
          activeTab: "assignments",
          activeTabLabel: "作业与成绩",
          children: createElement(WorkspacePageView, {
            open: true,
            onClose: () => {},
            subviewId: "assignment-editor",
            testId: "teacher-assignment-unified-drawer",
            breadcrumbLabel: "布置新作业",
            title: "布置新作业",
            description: "支持校本题库与量规资源库联动",
            isDirty: true,
            children: createElement("div", null, "作业编辑主体表单"),
          }),
        }),
      );

      expect(html).toContain('data-testid="teacher-assignment-unified-drawer"');
      expect(html).toContain('data-layout-mode="workspace-page"');
      expect(html).toContain('data-subview-id="assignment-editor"');
      expect(html).toContain('data-testid="workspace-page-breadcrumb"');
      expect(html).toContain('data-testid="workspace-page-back-btn"');
      expect(html).toContain("作业与成绩");
      expect(html).toContain("布置新作业");
      expect(html).toContain("作业编辑主体表单");
    });

    it("在无 WorkspaceRouteProvider 的独立单测环境下仍可降级渲染不报错", () => {
      const html = renderToStaticMarkup(
        createElement(WorkspacePageView, {
          open: true,
          onClose: () => {},
          subviewId: "help-feedback",
          testId: "help-feedback-drawer",
          breadcrumbLabel: "帮助中心与问题反馈",
          title: "帮助中心与问题反馈",
          children: createElement("p", null, "帮助内容"),
        }),
      );

      expect(html).toContain('data-testid="help-feedback-drawer"');
      expect(html).toContain('data-layout-mode="workspace-page"');
      expect(html).toContain("帮助内容");
    });

    it("open=false 时不渲染二级工作区内容", () => {
      const html = renderToStaticMarkup(
        createElement(WorkspacePageView, {
          open: false,
          onClose: () => {},
          subviewId: "student-360",
          testId: "student-profile360-sheet",
          breadcrumbLabel: "360° 学情画像",
          title: "360° 学情画像",
          children: createElement("p", null, "不可见内容"),
        }),
      );
      expect(html).toBe("");
    });
  });

  describe("4. 浏览器前进/后退（popstate）与刷新恢复契约验证", () => {
    it("模拟连续进入多级子视图并后退时，Hash URL 轨迹可被无损回溯与刷新恢复", () => {
      const historyStack: string[] = [];
      const push = (url: string) => historyStack.push(url);
      const back = () => {
        if (historyStack.length > 1) historyStack.pop();
        return historyStack[historyStack.length - 1];
      };

      // 1. 教师进入教学书桌 -> 班级花名册 -> 学生 360° 画像 -> 学期报告单
      push(buildWorkspaceHashUrl({ role: "teacher", tab: "overview" }));
      push(buildWorkspaceHashUrl({ role: "teacher", tab: "classes" }));
      push(
        buildWorkspaceHashUrl({
          role: "teacher",
          tab: "classes",
          subview: "student-360",
          entityId: "stu_8a_01",
        }),
      );
      push(
        buildWorkspaceHashUrl({
          role: "teacher",
          tab: "classes",
          subview: "term-report-card",
          parentSubview: "student-360",
          entityId: "stu_8a_01",
        }),
      );

      // 刷新恢复：当前 URL 直接解析到学期报告单及上级 student-360
      const refreshed = parseWorkspaceUrl(
        "/",
        "",
        historyStack[historyStack.length - 1].slice(historyStack[historyStack.length - 1].indexOf("#")),
      );
      expect(refreshed.roleHint).toBe("teacher");
      expect(refreshed.tab).toBe("classes");
      expect(refreshed.subview).toBe("term-report-card");
      expect(refreshed.parentSubview).toBe("student-360");
      expect(refreshed.entityId).toBe("stu_8a_01");

      // 第 1 次浏览器后退：回到学生 360° 画像
      const afterBack1 = back();
      const parsed1 = parseWorkspaceUrl("/", "", afterBack1.slice(afterBack1.indexOf("#")));
      expect(parsed1.tab).toBe("classes");
      expect(parsed1.subview).toBe("student-360");
      expect(parsed1.entityId).toBe("stu_8a_01");

      // 第 2 次浏览器后退：回到班级花名册列表（不退出应用）
      const afterBack2 = back();
      const parsed2 = parseWorkspaceUrl("/", "", afterBack2.slice(afterBack2.indexOf("#")));
      expect(parsed2.tab).toBe("classes");
      expect(parsed2.subview).toBeUndefined();

      // 第 3 次浏览器后退：回到教学书桌 overview
      const afterBack3 = back();
      const parsed3 = parseWorkspaceUrl("/", "", afterBack3.slice(afterBack3.indexOf("#")));
      expect(parsed3.tab).toBe("overview");
      expect(parsed3.subview).toBeUndefined();
    });

    it("公开分享路径 /share/... 与平台运维路径 /ops/observability 不受 Hash 子视图污染", () => {
      // /ops/observability 进出二级详情时 pathname 始终保持 /ops/observability
      const opsDetailUrl = buildStandaloneHashSubView(
        { subview: "obs-error-group", entityId: "grp_500" },
        "/ops/observability",
        "?scope=system",
      );
      expect(opsDetailUrl.startsWith("/ops/observability?scope=system#")).toBe(true);
      const parsedOps = parseStandaloneHashSubView(opsDetailUrl.slice(opsDetailUrl.indexOf("#")));
      expect(parsedOps?.subview).toBe("obs-error-group");
      expect(parsedOps?.entityId).toBe("grp_500");

      // /share/abc123 不含 role 段，parseWorkspaceUrl 不会误判为业务页签
      const shareParsed = parseWorkspaceUrl("/share/abc123", "", "");
      expect(shareParsed.roleHint).toBeUndefined();
      expect(shareParsed.tab).toBeUndefined();
      expect(shareParsed.subview).toBeUndefined();
    });
  });
});
