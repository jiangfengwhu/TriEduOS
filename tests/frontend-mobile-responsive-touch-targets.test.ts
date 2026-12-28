import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { I18nProvider, ThemeProvider } from "@/core";
import { InkProvider } from "@/lib/ink/react";
import { AuthScreen } from "@/features/auth/AuthScreen";

const ROOT = resolve(__dirname, "..");
const readClient = (relPath: string) =>
  readFileSync(resolve(ROOT, "src/client", relPath), "utf8");

describe("移动端响应式布局、36px 触控下限与登录页系统性打磨", () => {
  it("AuthScreen 默认渲染不暴露 SCHOOL_BOOTSTRAP_TOKEN、移除过时纸条文案并保证标签与链接热区达标", () => {
    const html = renderToStaticMarkup(
      createElement(ThemeProvider, {
        children: createElement(I18nProvider, {
          children: createElement(InkProvider, {
            children: createElement(AuthScreen, {
              onAuthenticated: () => {},
              sandboxTourEnabled: true,
              demoLoginEnabled: false,
            }),
          }),
        }),
      }),
    );

    expect(html).toContain('data-testid="auth-tab-login"');
    expect(html).toContain('data-testid="auth-tab-register"');
    expect(html).toContain('data-testid="auth-toggle-optional-class-code"');
    expect(html).not.toContain("SCHOOL_BOOTSTRAP_TOKEN");
    expect(html).not.toContain("嵌入式纸条 AI 助教");
    expect(html).toContain("全局个人 AI 助手（⌘J）");

    const authSrc = readClient("features/auth/AuthScreen.tsx");
    expect(authSrc).toContain('data-testid="auth-bootstrap-admin-hint-toggle"');
    expect(authSrc).toContain('data-testid="auth-bootstrap-admin-hint-detail"');
    expect(authSrc).toContain("grid w-full grid-cols-2");
    expect(authSrc).toContain("min-h-9 shrink-0 px-2 py-1");

    const tabsSrc = readClient("components/ui/tabs.tsx");
    expect(tabsSrc).toContain("px-2.5 sm:px-4");
  });

  it("AppShell 顶栏全局搜索按钮在移动端隐藏重复 ⌘K 徽章并满足 36px 触控下限", () => {
    const shellSrc = readClient("features/shell/AppShell.tsx");
    const cmdStart = shellSrc.indexOf('data-testid="app-shell-command-trigger"');
    expect(cmdStart).toBeGreaterThan(-1);
    const cmdSnippet = shellSrc.slice(cmdStart - 160, cmdStart + 600);
    expect(cmdSnippet).toContain("min-h-9 min-w-9 sm:min-h-0 sm:min-w-0");
    expect(cmdSnippet).toContain("hidden rounded bg-paper-shade");
    expect(cmdSnippet).toContain("sm:inline-flex");
  });

  it("Sonner Toast 与主题样式保持移动端紧凑内边距并避免 ll-paper 覆盖原生绝对定位", () => {
    const sonnerSrc = readClient("components/ui/sonner.tsx");
    expect(sonnerSrc).toContain("px-3 py-2.5");
    expect(sonnerSrc).toContain("sm:p-4");

    const themeCss = readClient("styles/tri-edu-theme.css");
    expect(themeCss).toContain("[data-sonner-toaster] [data-sonner-toast].ll-paper");
    expect(themeCss).toContain("position: absolute;");
  });

  it("教师端备课页与作业页在移动端实现标题纵向堆叠与操作栏左对齐", () => {
    const lessonSrc = readClient("features/teacher/TeacherLessonPrepView.tsx");
    expect(lessonSrc).toContain("flex-col gap-3 sm:flex-row sm:items-start sm:justify-between");
    expect(lessonSrc).toContain("justify-start gap-2 sm:justify-end");

    const asgSrc = readClient("features/teacher/TeacherAssignmentsView.tsx");
    expect(asgSrc).toContain("justify-start gap-2 sm:justify-end");
  });

  it("全站共享原语与家长/助手视图在移动端满足 >=36px 触控下限且保持桌面端紧凑密度", () => {
    const sidebarSrc = readClient("components/ui/sidebar.tsx");
    expect(sidebarSrc).toContain('cn("size-10 sm:size-7", className)');

    const scrollCueSrc = readClient("components/ui/scroll-cue-container.tsx");
    expect(scrollCueSrc).toContain("size-9 shrink-0 items-center justify-center rounded-sm");
    expect(scrollCueSrc).toContain("sm:size-6");
    expect(scrollCueSrc).toContain("size-9 shrink-0 items-center justify-center rounded-full");
    expect(scrollCueSrc).toContain("sm:size-7");

    const parentWbSrc = readClient("features/workspaces/ParentWorkbench.tsx");
    expect(parentWbSrc).toContain("min-h-9 px-2.5 text-xs text-ink-muted hover:text-ink sm:min-h-0 sm:h-7 sm:px-2");

    const weeklySrc = readClient("features/parent/ParentWeeklyReportView.tsx");
    expect(weeklySrc).toContain("min-h-9 gap-1.5 sm:min-h-0");

    const assistantSrc = readClient("features/agent/GlobalPersonalAssistant.tsx");
    expect(assistantSrc).toContain("min-h-9 h-9 gap-1 px-2");
    expect(assistantSrc).toContain("size-9 shrink-0 text-ink-muted hover:text-red sm:size-6");
  });
});
