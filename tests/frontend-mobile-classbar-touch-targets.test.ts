import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buttonVariants } from "@/components/ui/button";

const ROOT = resolve(__dirname, "..");

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

describe("响应式两行班级栏与移动端 44px 触控基元升级契约", () => {
  it("1. buttonVariants 在移动端（max-sm）与粗指针（pointer:coarse）下为常规与紧凑按钮提供 44px 触控兜底，桌面端保持原尺寸", () => {
    for (const size of ["default", "xs", "sm", "lg"] as const) {
      const cls = buttonVariants({ size });
      expect(cls, `buttonVariants size=${size} 应包含 max-sm:min-h-11`).toContain(
        "max-sm:min-h-11",
      );
      expect(
        cls,
        `buttonVariants size=${size} 应包含 [@media(pointer:coarse)]:min-h-11`,
      ).toContain("[@media(pointer:coarse)]:min-h-11");
    }

    expect(buttonVariants({ size: "default" })).toContain("h-9");
    expect(buttonVariants({ size: "sm" })).toContain("h-8");
    expect(buttonVariants({ size: "xs" })).toContain("h-6");
    expect(buttonVariants({ size: "lg" })).toContain("h-10");

    for (const size of ["icon", "icon-xs", "icon-sm", "icon-lg"] as const) {
      const cls = buttonVariants({ size });
      expect(cls, `buttonVariants size=${size} 应通过 ::after 扩展移动端热区`).toContain(
        "max-sm:after:absolute",
      );
      expect(cls, `buttonVariants size=${size} 应通过 ::after 扩展粗指针热区`).toContain(
        "[@media(pointer:coarse)]:after:absolute",
      );
    }
  });

  it("2. SelectTrigger 与 DialogCloseMark 具备移动端与粗指针 44px 触控尺寸且保留桌面端原密度", () => {
    const selectSrc = readRepoFile("src/client/components/ui/select.tsx");
    expect(selectSrc).toContain("max-sm:min-h-11");
    expect(selectSrc).toContain("[@media(pointer:coarse)]:min-h-11");
    expect(selectSrc).toContain("data-[size=sm]:h-8");

    const dialogSrc = readRepoFile("src/client/components/ui/dialog.tsx");
    expect(dialogSrc).toContain("max-sm:size-11");
    expect(dialogSrc).toContain("[@media(pointer:coarse)]:size-11");
    expect(dialogSrc).toContain("size-8");
  });

  it("3. ClassContextBar 与 TeacherWorkbench 在移动端呈两行 44px 排布、桌面端保持单行 32px", () => {
    const sharedSrc = readRepoFile("src/client/features/teacher/shared.tsx");
    expect(sharedSrc).toContain("order-1 flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto sm:flex-none");
    expect(sharedSrc).toContain("min-h-11 w-full min-w-0 flex-1 bg-slip");
    expect(sharedSrc).toContain("sm:min-h-0 sm:h-8");
    expect(sharedSrc).toContain("*:data-[slot=select-value]:truncate");
    expect(sharedSrc).toContain("order-2 flex w-full shrink-0 flex-wrap items-center gap-2 sm:order-3 sm:ml-auto sm:w-auto");

    const workbenchSrc = readRepoFile("src/client/features/workspaces/TeacherWorkbench.tsx");
    expect(workbenchSrc).toContain("grid w-full grid-cols-2 gap-2.5 sm:flex sm:w-auto sm:items-center sm:gap-1.5");
    expect(workbenchSrc).toContain('data-testid="teacher-tutor-review-trigger"');
    expect(workbenchSrc).toContain('data-testid="teacher-toolkit-trigger"');
    expect(workbenchSrc).toContain("min-h-11 gap-1.5 px-3 text-sm sm:min-h-0 sm:h-8");
  });

  it("4. StudentOverviewView 移除显式 h-6 覆盖，GlobalPersonalAssistant 与 AppShell 沙盒栏对齐移动端 44px 触控与防重叠间距", () => {
    const overviewSrc = readRepoFile("src/client/features/student/StudentOverviewView.tsx");
    for (const testId of [
      "student-overview-join-class-btn",
      "student-overview-workflows-btn",
      "student-overview-subject-tools-btn",
    ]) {
      const idx = overviewSrc.indexOf(`data-testid="${testId}"`);
      expect(idx, `应找到 ${testId}`).toBeGreaterThan(-1);
      const snippet = overviewSrc.slice(idx, idx + 160);
      expect(snippet, `${testId} 不应再用显式 h-6 覆盖基元高度`).not.toContain("h-6");
    }

    const assistantSrc = readRepoFile("src/client/features/agent/GlobalPersonalAssistant.tsx");
    expect(assistantSrc).toContain("flex shrink-0 items-center gap-2 sm:gap-1");
    for (const testId of [
      "global-assistant-more-menu-trigger",
      "global-assistant-close",
    ]) {
      const idx = assistantSrc.indexOf(`data-testid="${testId}"`);
      expect(idx, `应找到 ${testId}`).toBeGreaterThan(-1);
      const snippet = assistantSrc.slice(Math.max(0, idx - 120), idx + 80);
      expect(snippet, `${testId} 应在移动端满足 44px 宽度`).toContain("max-sm:min-w-11");
    }

    const shellSrc = readRepoFile("src/client/features/shell/AppShell.tsx");
    expect(shellSrc).toContain(
      "grid w-full grid-cols-2 gap-2.5 sm:flex sm:w-auto sm:flex-wrap sm:items-center sm:gap-2",
    );
  });

  it("5. e2e/trirole-smoke.mjs 移动端审计已扩展全教师页签 ClassContextBar 截断检测与 44px 触控门禁", () => {
    const smokeSrc = readRepoFile("e2e/trirole-smoke.mjs");
    expect(smokeSrc).toContain("390px ClassContextBar text clipped");
    expect(smokeSrc).toContain("390px ClassContextBar value overlaps icon");
    expect(smokeSrc).toContain("390px touch target <");
    expect(smokeSrc).toContain("390px CommandDialog close button touch target < 44x44px");
    expect(smokeSrc).toContain("[data-testid='student-overview-join-class-btn']");
    expect(smokeSrc).toContain("[data-testid='student-assignments-mode-list']");
    expect(smokeSrc).toContain("[data-testid='global-assistant-close']");
  });
});
