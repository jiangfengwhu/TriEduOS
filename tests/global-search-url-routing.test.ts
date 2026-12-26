import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SEARCH_DEBOUNCE_MS } from "../src/client/components/CommandCenterDialog";
import {
  isEditableShortcutTarget,
  ShortcutHelpModal,
} from "../src/client/components/ShortcutHelpModal";
import { WorkspaceBreadcrumbs } from "../src/client/components/WorkspaceBreadcrumbs";
import { I18nProvider } from "../src/client/i18n/context";
import { searchGlobalEntities } from "../src/client/lib/search-api";
import {
  buildWorkspaceUrl,
  normalizeTabForRole,
  parseWorkspaceUrl,
} from "../src/client/lib/url-routing";

function renderWithI18n(node: React.ReactElement): string {
  return renderToStaticMarkup(createElement(I18nProvider, null, node));
}

describe("URL State Deep-Link Routing (url-routing.ts)", () => {
  it("parses SPA paths, query params, hash routes, and preserves joinCode", () => {
    expect(
      parseWorkspaceUrl(
        "/teacher/grading",
        "?classId=cls_mid_8a&entityType=assignment&entityId=asg_01",
      ),
    ).toEqual({
      roleHint: "teacher",
      tab: "grading",
      childId: undefined,
      classId: "cls_mid_8a",
      entityType: "assignment",
      entityId: "asg_01",
      joinCode: undefined,
    });

    expect(
      parseWorkspaceUrl("/", "?role=parent&tab=attendance&childId=usr_student_01&joinCode=CLS-1234"),
    ).toEqual({
      roleHint: "parent",
      tab: "attendance",
      childId: "usr_student_01",
      classId: undefined,
      entityType: undefined,
      entityId: undefined,
      joinCode: "CLS-1234",
    });

    expect(
      parseWorkspaceUrl("/", "", "#/student/mistakes?entityType=mistake&entityId=mst_demo_01"),
    ).toEqual({
      roleHint: "student",
      tab: "mistakes",
      childId: undefined,
      classId: undefined,
      entityType: "mistake",
      entityId: "mst_demo_01",
      joinCode: undefined,
    });
  });

  it("normalizes unknown or cross-role tabs safely to overview", () => {
    expect(normalizeTabForRole("teacher", "grading")).toBe("grading");
    expect(normalizeTabForRole("teacher", "homework")).toBe("overview");
    expect(normalizeTabForRole("student", "mistakes")).toBe("mistakes");
    expect(normalizeTabForRole("student", "admin")).toBe("overview");
    expect(normalizeTabForRole("parent", "weekly-reports")).toBe("weekly-reports");
    expect(normalizeTabForRole("parent", "")).toBe("overview");
  });

  it("serializes workspace URLs while preserving unconsumed joinCode and scoping childId to parent", () => {
    const teacherUrl = buildWorkspaceUrl(
      {
        role: "teacher",
        tab: "grading",
        childId: "should_be_ignored",
        classId: "cls_mid_8a",
        entityType: "assignment",
        entityId: "asg_01",
      },
      "?joinCode=CLS-MID8A1&tab=old",
    );
    expect(teacherUrl).toBe(
      "/teacher/grading?joinCode=CLS-MID8A1&classId=cls_mid_8a&entityType=assignment&entityId=asg_01",
    );

    const parentUrl = buildWorkspaceUrl(
      {
        role: "parent",
        tab: "attendance",
        childId: "usr_student_01",
      },
      "?childId=old_child&entityId=old_entity",
    );
    expect(parentUrl).toBe("/parent/attendance?childId=usr_student_01");

    const fallbackUrl = buildWorkspaceUrl({
      role: "student",
      tab: "invalid-tab",
    });
    expect(fallbackUrl).toBe("/student/overview");
  });
});

describe("Global Search API Client (search-api.ts)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("short-circuits blank queries without issuing network requests", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const res = await searchGlobalEntities("   ");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(res.total).toBe(0);
    expect(res.groups).toEqual([]);
  });

  it("calls GET /api/search with clamped limit, entity types, and AbortSignal", async () => {
    const mockPayload = {
      query: "一次函数",
      limit: 20,
      total: 1,
      groups: [
        {
          entityType: "assignment",
          items: [
            {
              entityType: "assignment",
              id: "asg_01",
              title: "一次函数单元测试",
              targetTab: "grading",
            },
          ],
        },
      ],
      items: [
        {
          entityType: "assignment",
          id: "asg_01",
          title: "一次函数单元测试",
          targetTab: "grading",
        },
      ],
      durationMs: 9,
    };

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(mockPayload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const controller = new AbortController();
    const res = await searchGlobalEntities(" 一次函数 ", {
      limit: 99,
      types: ["assignment", "textbook"],
      signal: controller.signal,
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [calledUrl] = fetchSpy.mock.calls[0];
    expect(String(calledUrl)).toContain("/search?q=%E4%B8%80%E6%AC%A1%E5%87%BD%E6%95%B0");
    expect(String(calledUrl)).toContain("limit=20");
    expect(String(calledUrl)).toContain("types=assignment%2Ctextbook");
    expect(String(calledUrl)).not.toContain("studentId=");
    expect(res.total).toBe(1);
    expect(res.groups[0].entityType).toBe("assignment");
  });

  it("serializes optional studentId query param when provided for parent assistant child scoping", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          query: "数学",
          limit: 5,
          total: 0,
          groups: [],
          items: [],
          durationMs: 3,
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      ),
    );

    await searchGlobalEntities("数学", { limit: 5, studentId: " stu_child_a " });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [calledUrl] = fetchSpy.mock.calls[0];
    expect(String(calledUrl)).toContain("studentId=stu_child_a");
  });
});

describe("WorkspaceBreadcrumbs & ShortcutHelpModal Components", () => {
  it("renders WorkspaceBreadcrumbs for overview, sub-tabs, and deep-link context", () => {
    const overviewHtml = renderWithI18n(
      createElement(WorkspaceBreadcrumbs, {
        role: "teacher",
        activeTab: "overview",
        activeTabLabel: "总览",
        onNavigateTab: () => {},
      }),
    );
    expect(overviewHtml).toContain('data-testid="workspace-breadcrumbs"');
    expect(overviewHtml).toContain("教师端工作台");
    expect(overviewHtml).not.toContain('data-testid="breadcrumb-home-btn"');

    const detailHtml = renderWithI18n(
      createElement(WorkspaceBreadcrumbs, {
        role: "teacher",
        activeTab: "grading",
        activeTabLabel: "作业与批改",
        contextLabel: "一次函数单元测试",
        onClearContext: () => {},
        onNavigateTab: () => {},
      }),
    );
    expect(detailHtml).toContain('data-testid="breadcrumb-home-btn"');
    expect(detailHtml).toContain("作业与批改");
    expect(detailHtml).toContain('data-testid="breadcrumb-context-label"');
    expect(detailHtml).toContain("一次函数单元测试");
    expect(detailHtml).toContain('data-testid="breadcrumb-clear-context-btn"');
  });

  it("correctly detects editable targets to block single-key ? shortcut inside inputs", () => {
    expect(isEditableShortcutTarget({ tagName: "INPUT" } as unknown as EventTarget)).toBe(true);
    expect(isEditableShortcutTarget({ tagName: "textarea" } as unknown as EventTarget)).toBe(true);
    expect(isEditableShortcutTarget({ tagName: "SELECT" } as unknown as EventTarget)).toBe(true);
    expect(
      isEditableShortcutTarget({
        tagName: "DIV",
        isContentEditable: true,
      } as unknown as EventTarget),
    ).toBe(true);
    expect(
      isEditableShortcutTarget({
        tagName: "DIV",
        getAttribute: (name: string) => (name === "contenteditable" ? "true" : null),
      } as unknown as EventTarget),
    ).toBe(true);
    expect(isEditableShortcutTarget({ tagName: "DIV" } as unknown as EventTarget)).toBe(false);
    expect(isEditableShortcutTarget({ tagName: "BUTTON" } as unknown as EventTarget)).toBe(false);
    expect(isEditableShortcutTarget(null)).toBe(false);
  });

  it("renders ShortcutHelpModal with core shortcuts and role-specific tips for all three roles", () => {
    for (const [role, expectedSnippet] of [
      ["teacher", "所授班级"],
      ["student", "错题本知识点"],
      ["parent", "切换孩子上下文"],
    ] as const) {
      const html = renderWithI18n(
        createElement(ShortcutHelpModal, {
          open: true,
          onClose: () => {},
          role,
        }),
      );
      expect(html).toContain('data-testid="shortcut-help-modal"');
      expect(html).toContain("全站键盘快捷键");
      expect(html).toContain("⌘");
      expect(html).toContain("ESC");
      expect(html).toContain(expectedSnippet);
    }
  });

  it("wires debounced live search, URL routing, breadcrumbs, and ? shortcut help across Shell & App", () => {
    expect(SEARCH_DEBOUNCE_MS).toBeGreaterThanOrEqual(150);
    expect(SEARCH_DEBOUNCE_MS).toBeLessThanOrEqual(400);

    const cmdSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/CommandCenterDialog.tsx"),
      "utf-8",
    );
    expect(cmdSrc).toContain("searchGlobalEntities");
    expect(cmdSrc).toContain("new AbortController()");
    expect(cmdSrc).toContain('data-testid="command-search-loading"');
    expect(cmdSrc).toContain('data-testid="command-search-error"');
    expect(cmdSrc).toContain('data-testid="command-search-empty-entities"');

    const shellSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/AppShell.tsx"),
      "utf-8",
    );
    expect(shellSrc).toContain("WorkspaceBreadcrumbs");
    expect(shellSrc).toContain("ShortcutHelpModal");
    expect(shellSrc).toContain("isEditableShortcutTarget");
    expect(shellSrc).toContain('data-testid="shortcut-help-trigger"');

    const appSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/App.tsx"),
      "utf-8",
    );
    expect(appSrc).toContain("readCurrentWorkspaceUrl");
    expect(appSrc).toContain("syncWorkspaceUrl");
    expect(appSrc).toContain("popstate");
    expect(appSrc).toContain("handleSelectSearchResult");
  });
});
