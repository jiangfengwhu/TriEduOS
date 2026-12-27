import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AuthUser, WorkspaceDashboardResponse } from "../src/shared/types";
import { SandboxProvider, ThemeProvider } from "../src/client/core";
import { InkProvider } from "../src/client/lib/ink/react";
import { AuthScreen } from "../src/client/features/auth/AuthScreen";
import { InlineContextualAgentBar } from "../src/client/features/agent/InlineContextualAgentBar";
import { AppShell } from "../src/client/features/shell/AppShell";
import { TeacherWorkbench } from "../src/client/features/workspaces/TeacherWorkbench";
import { StudentWorkbench } from "../src/client/features/workspaces/StudentWorkbench";
import { ParentWorkbench } from "../src/client/features/workspaces/ParentWorkbench";

const MOCK_TEACHER: AuthUser = {
  id: "u_teacher_1",
  schoolId: "sch_triedu_01",
  email: "lin@school.edu.cn",
  displayName: "林老师",
  displayNameEn: "Ms. Lin",
  role: "teacher",
  preferredLocale: "zh-CN",
  isSandbox: false,
};

const MOCK_WORKSPACE: WorkspaceDashboardResponse = {
  role: "teacher",
  dataSource: "postgres",
  school: { id: "sch_triedu_01", name: "三元示范中学", nameEn: "TriEdu School", code: "TRIEDU" },
  currentUser: {
    id: "u_teacher_1",
    displayName: "林老师",
    displayNameEn: "Ms. Lin",
    role: "teacher",
  },
  stats: {
    primaryCount: 3,
    secondaryCount: 12,
    tertiaryValue: "98%",
    quaternaryCount: 4,
  },
  classes: [
    {
      id: "cls_1",
      stage: "middle",
      gradeLevel: 9,
      className: "九年级(1)班",
      classNameEn: "Grade 9 Class 1",
      subject: "数学",
      academicYear: "2026-2027",
      studentCount: 38,
    },
  ],
  courses: [],
  assignments: [],
  attendance: [],
  announcements: [],
  messages: [],
  materials: [],
};

function wrapProviders(node: React.ReactNode, isSandbox = false): string {
  return renderToStaticMarkup(
    React.createElement(
      ThemeProvider,
      null,
      React.createElement(
        InkProvider,
        { defs: true, textures: true },
        React.createElement(
          SandboxProvider,
          { isSandbox, onUpgradeToAuth: () => {}, children: node },
        ),
      ),
    ),
  );
}

describe("Milestone 1: Rebuilt Looseleaf AuthScreen, AppShell, AI Bar & Three-Role Workbenches", () => {
  it("renders AuthScreen with open notebook, role sticky notes, sandbox tour, and demo accounts", () => {
    const html = wrapProviders(
      React.createElement(AuthScreen, { onAuthenticated: () => {} }),
    );
    expect(html).toContain("三元教育活页工作台");
    expect(html).toContain("欢迎回到书桌");
    expect(html).toContain("30 秒免注册");
    expect(html).toContain("演示账号一键体验");
    expect(html).toContain("林老师");
    expect(html).toContain("陈同学");
    expect(html).toContain("陈家长");
  });

  it("renders AppShell with Sidebar, ⌘K trigger, sandbox banner, and TeacherWorkbench + InlineContextualAgentBar", () => {
    const html = wrapProviders(
      React.createElement(
        AppShell,
        {
          user: { ...MOCK_TEACHER, isSandbox: true },
          role: "teacher",
          schoolName: "三元示范中学",
          navItems: [{ id: "overview", label: "备课概览", icon: React.createElement("span") }],
          activeTab: "overview",
          onSelectTab: () => {},
          savedAccounts: [],
          onSwitchAccount: () => {},
          onRemoveSavedAccount: () => {},
          onLogout: () => {},
          onLogoutAll: () => {},
          children: React.createElement(TeacherWorkbench, {
            workspace: MOCK_WORKSPACE,
            activeTab: "overview",
            onSelectTab: () => {},
          }),
        },
      ),
      true,
    );

    expect(html).toContain("三元教育活页台");
    expect(html).toContain("SANDBOX_READ_ONLY");
    expect(html).toContain("⌘K");
    expect(html).toContain("活页 AI 助教");
    expect(html).toContain("九年级(1)班");
  });

  it("renders StudentWorkbench, ParentWorkbench, and standalone InlineContextualAgentBar cleanly", () => {
    const studentHtml = wrapProviders(
      React.createElement(StudentWorkbench, {
        workspace: { ...MOCK_WORKSPACE, role: "student" },
        activeTab: "overview",
        onSelectTab: () => {},
      }),
    );
    expect(studentHtml).toContain("学生自习本");
    expect(studentHtml).toContain("翻开今天的活页本吧");

    const parentHtml = wrapProviders(
      React.createElement(ParentWorkbench, {
        workspace: { ...MOCK_WORKSPACE, role: "parent" },
        activeTab: "overview",
        onSelectTab: () => {},
      }),
    );
    expect(parentHtml).toContain("家长陪伴台");
    expect(parentHtml).toContain("低焦虑陪伴原则");

    const agentHtml = wrapProviders(
      React.createElement(InlineContextualAgentBar, {
        role: "teacher",
        sectionLabel: "课堂教案",
        contextSummary: "二次函数图像与性质",
      }),
    );
    expect(agentHtml).toContain("活页 AI 助教");
    expect(agentHtml).toContain("二次函数图像与性质");
  });
});
