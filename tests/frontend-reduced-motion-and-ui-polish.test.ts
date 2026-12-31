import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getScrollBehavior, prefersReducedMotion } from "@/lib/scroll-behavior";

const ROOT = resolve(__dirname, "..");
const CLIENT_DIR = resolve(ROOT, "src/client");
const UI_DIR = resolve(CLIENT_DIR, "components/ui");

function walkTsxFiles(dir: string, excludeDirNames: ReadonlySet<string> = new Set()): string[] {
  const result: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      if (excludeDirNames.has(entry)) continue;
      result.push(...walkTsxFiles(fullPath, excludeDirNames));
    } else if (fullPath.endsWith(".ts") || fullPath.endsWith(".tsx")) {
      result.push(fullPath);
    }
  }
  return result;
}

describe("统一减弱动效滚动工具与微交互/原语规范回归护栏", () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
    if (originalDocument === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      (globalThis as { document?: unknown }).document = originalDocument;
    }
  });

  it("1. getScrollBehavior 与 prefersReducedMotion 同时响应媒体查询与 [data-motion='reduced']", () => {
    // 默认无减弱动效 -> smooth
    (globalThis as { window?: unknown }).window = {
      matchMedia: () => ({ matches: false }),
    };
    (globalThis as { document?: unknown }).document = {
      documentElement: { getAttribute: () => null },
      body: { getAttribute: () => null },
      querySelector: () => null,
    };
    expect(prefersReducedMotion()).toBe(false);
    expect(getScrollBehavior()).toBe("smooth");

    // 仅媒体查询 prefers-reduced-motion: reduce -> auto
    (globalThis as { window?: unknown }).window = {
      matchMedia: (q: string) => ({ matches: q.includes("prefers-reduced-motion: reduce") }),
    };
    expect(prefersReducedMotion()).toBe(true);
    expect(getScrollBehavior()).toBe("auto");

    // 仅 DOM 根节点 [data-motion="reduced"] -> auto
    (globalThis as { window?: unknown }).window = {
      matchMedia: () => ({ matches: false }),
    };
    (globalThis as { document?: unknown }).document = {
      documentElement: { getAttribute: (k: string) => (k === "data-motion" ? "reduced" : null) },
      body: { getAttribute: () => null },
      querySelector: () => null,
    };
    expect(prefersReducedMotion()).toBe(true);
    expect(getScrollBehavior()).toBe("auto");

    // 仅目标元素祖先存在 [data-motion="reduced"] -> auto
    (globalThis as { document?: unknown }).document = {
      documentElement: { getAttribute: () => null },
      body: { getAttribute: () => null },
      querySelector: () => null,
    };
    const fakeEl = {
      closest: (sel: string) => (sel === '[data-motion="reduced"]' ? {} : null),
    } as unknown as Element;
    expect(prefersReducedMotion(fakeEl)).toBe(true);
    expect(getScrollBehavior(fakeEl)).toBe("auto");
  });

  it("2. 全仓 src/client/ 不再存在绕过 getScrollBehavior() 的硬编码 behavior: 'smooth'", () => {
    const violations: string[] = [];
    for (const file of walkTsxFiles(CLIENT_DIR)) {
      const rel = relative(ROOT, file);
      if (rel === "src/client/lib/scroll-behavior.ts") continue;
      const content = readFileSync(file, "utf8");
      if (/behavior\s*:\s*["']smooth["']/.test(content)) {
        violations.push(rel);
      }
    }
    expect(violations).toEqual([]);
  });

  it("3. tri-edu-theme.css 为 .paper-scan-indeterminate-bar 提供 prefers-reduced-motion 与 [data-motion='reduced'] 静态兜底", () => {
    const css = readFileSync(resolve(CLIENT_DIR, "styles/tri-edu-theme.css"), "utf8");
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*\.paper-scan-indeterminate-bar[\s\S]*animation:\s*none;/);
    expect(css).toMatch(/\[data-motion="reduced"\]\s*\.paper-scan-indeterminate-bar\s*\{[\s\S]*animation:\s*none;/);
  });

  it("4. components/ui/ 零 text-[11px]、零 transition-all，且 sheet.tsx 关闭文案随语言本地化", () => {
    const uiFiles = walkTsxFiles(UI_DIR);
    const tinyFontViolations: string[] = [];
    const transitionAllViolations: string[] = [];

    for (const file of uiFiles) {
      const rel = relative(ROOT, file);
      const src = readFileSync(file, "utf8");
      if (src.includes("text-[11px]")) tinyFontViolations.push(rel);
      if (/\btransition-all\b/.test(src)) transitionAllViolations.push(rel);
    }

    expect(tinyFontViolations).toEqual([]);
    expect(transitionAllViolations).toEqual([]);

    const sheetSrc = readFileSync(resolve(UI_DIR, "sheet.tsx"), "utf8");
    expect(sheetSrc).toContain("useI18n");
    expect(sheetSrc).toContain('locale === "en" ? "Close" : "关闭"');
    expect(sheetSrc).not.toContain('<span className="sr-only">Close</span>');
  });

  it("5. PhotoAnnotationCanvas 工具栏与预览按钮具备完整中文 aria-label、aria-pressed、按压触感与焦点环，且横向区使用 ScrollCueContainer", () => {
    const src = readFileSync(
      resolve(CLIENT_DIR, "components/assignments/PhotoAnnotationCanvas.tsx"),
      "utf8",
    );
    expect(src).toContain("ScrollCueContainer");
    expect(src).not.toContain("overflow-x-auto");
    expect(src).toContain('aria-label={`选择画笔颜色：${swatch.label}`}');
    expect(src).toContain('aria-label={`选择画笔粗细：${preset.label}`}');
    expect(src).toContain('aria-label="放大查看老师红笔批改图"');
    expect(src).toContain("aria-pressed={color === swatch.value}");
    expect(src).toContain("aria-pressed={strokeWidth === preset.value}");
    expect(src).toContain("active:scale-[0.98]");
    expect(src).toContain("focus-visible:ring-2");
  });

  it("6. 目标骨架屏文件均已接入 <Reveal>，目标空状态均已补齐 <EmptyMedia>", () => {
    const skeletonRevealFiles = [
      "src/client/features/shared/workbench-primitives.tsx",
      "src/client/features/shell/NotificationInboxDrawer.tsx",
      "src/client/features/shell/NotificationPreferencesDialog.tsx",
      "src/client/features/student/TextbookInlineAnalysisCard.tsx",
      "src/client/features/teacher/SubstituteHandoverPackSheet.tsx",
    ];
    for (const rel of skeletonRevealFiles) {
      const src = readFileSync(resolve(ROOT, rel), "utf8");
      expect(src, `${rel} 应接入 <Reveal>`).toContain("<Reveal");
    }

    const emptyMediaTargets = [
      { file: "src/client/features/teacher/SchoolStaffManagementPanel.tsx", seed: "staff-empty" },
      { file: "src/client/features/teacher/TeacherAssignmentsView.tsx", seed: "question-analytics-empty" },
      { file: "src/client/features/teacher/TeacherClassesView.tsx", seed: "profile360-empty" },
      { file: "src/client/features/teacher/TermReportCardDrawer.tsx", seed: "trc-empty" },
    ];
    for (const { file, seed } of emptyMediaTargets) {
      const src = readFileSync(resolve(ROOT, file), "utf8");
      const idx = src.indexOf(`seed="${seed}"`);
      expect(idx, `${file} 应包含 ${seed}`).toBeGreaterThan(-1);
      const block = src.slice(idx, idx + 400);
      expect(block, `${file} (${seed}) 应包含 <EmptyMedia`).toContain("<EmptyMedia");
    }
  });

  it("7. e2e/trirole-smoke.mjs 包含 prefers-reduced-motion: reduce 媒体模拟护栏与全 18 页签移动端覆盖", () => {
    const smokeSrc = readFileSync(resolve(ROOT, "e2e/trirole-smoke.mjs"), "utf8");
    expect(smokeSrc).toContain("auditReducedMotionCompliance");
    expect(smokeSrc).toContain('emulateMedia({ reducedMotion: "reduce" })');
    expect(smokeSrc).toContain("(prefers-reduced-motion: reduce)");
    expect(smokeSrc).toContain("global-assistant-expanded");
    expect(smokeSrc).toContain("parent-account-security");
    expect(smokeSrc).toContain("teacher-import-students");
  });

  it("8. 6 个业务文件原生按钮具备触感按压反馈与减弱动效回退，3 处弹窗常驻受控挂载，4 处骨架屏已接入 <Reveal>", () => {
    const tactileFiles = [
      "src/client/features/shell/HelpFeedbackDrawer.tsx",
      "src/client/features/student/StudentMistakesView.tsx",
      "src/client/features/teacher/TeacherGradebookView.tsx",
      "src/client/features/ops/AdminObservabilityWorkbench.tsx",
      "src/client/features/shell/AppShell.tsx",
      "src/client/features/teacher/TeacherAssignmentEditorDrawer.tsx",
    ];
    for (const rel of tactileFiles) {
      const src = readFileSync(resolve(ROOT, rel), "utf8");
      expect(src, `${rel} 应包含 active:scale-[0.98]`).toContain("active:scale-[0.98]");
      expect(src, `${rel} 应包含 motion-reduce:active:scale-100`).toContain(
        "motion-reduce:active:scale-100",
      );
    }

    const assistantSrc = readFileSync(
      resolve(ROOT, "src/client/features/agent/GlobalPersonalAssistant.tsx"),
      "utf8",
    );
    expect(assistantSrc).toContain("open={Boolean(previewImage)}");
    expect(assistantSrc).toContain("lastPreviewImage");
    expect(assistantSrc).toContain('<Reveal effect="soak" threshold={0.01}>');

    const stuAsgSrc = readFileSync(
      resolve(ROOT, "src/client/features/student/StudentAssignmentsView.tsx"),
      "utf8",
    );
    expect(stuAsgSrc).toContain("open={Boolean(previewAttachmentKey)}");
    expect(stuAsgSrc).toContain("lastPreviewAttachmentKey");

    const appSrc = readFileSync(resolve(ROOT, "src/client/App.tsx"), "utf8");
    expect(appSrc).toContain("reauthMounted");
    expect(appSrc).toContain("open={reauthRequired}");

    for (const rel of [
      "src/client/features/student/StudentWorkflowsSheet.tsx",
      "src/client/features/share/PublicSharePage.tsx",
      "src/client/features/ops/PlatformObservabilityPage.tsx",
    ]) {
      const src = readFileSync(resolve(ROOT, rel), "utf8");
      expect(src, `${rel} 应接入 <Reveal effect="soak" threshold={0.01}>`).toContain(
        '<Reveal effect="soak" threshold={0.01}',
      );
    }
  });

  it("9. AIInstructionsAndPromptsTab 纯图标按钮具备中文 aria-label，6 个基础组件完成简体中文化，且已移除零引用 motion 依赖", () => {
    const aiTabSrc = readFileSync(
      resolve(ROOT, "src/client/features/shell/AIInstructionsAndPromptsTab.tsx"),
      "utf8",
    );
    expect(aiTabSrc).toContain('aria-label={tpl.isPinned ? "取消置顶" : "置顶"}');
    expect(aiTabSrc).toContain('aria-label="编辑模板"');
    expect(aiTabSrc).toContain('aria-label="删除模板"');

    const sidebarSrc = readFileSync(resolve(UI_DIR, "sidebar.tsx"), "utf8");
    expect(sidebarSrc).not.toContain("Toggle Sidebar");
    expect(sidebarSrc).toContain("切换侧边栏");

    const spinnerSrc = readFileSync(resolve(UI_DIR, "spinner.tsx"), "utf8");
    expect(spinnerSrc).not.toContain('aria-label="Loading"');
    expect(spinnerSrc).toContain('aria-label="加载中"');

    const paginationSrc = readFileSync(resolve(UI_DIR, "pagination.tsx"), "utf8");
    expect(paginationSrc).not.toContain("Go to previous page");
    expect(paginationSrc).not.toContain("More pages");
    expect(paginationSrc).toContain("上一页");
    expect(paginationSrc).toContain("下一页");

    const breadcrumbSrc = readFileSync(resolve(UI_DIR, "breadcrumb.tsx"), "utf8");
    expect(breadcrumbSrc).not.toContain('aria-label="breadcrumb"');
    expect(breadcrumbSrc).toContain('aria-label="面包屑导航"');

    const codeBlockSrc = readFileSync(resolve(UI_DIR, "code-block.tsx"), "utf8");
    expect(codeBlockSrc).not.toContain('aria-label="Copy code"');
    expect(codeBlockSrc).toContain('aria-label="复制代码"');

    const chartSrc = readFileSync(resolve(UI_DIR, "chart.tsx"), "utf8");
    expect(chartSrc).not.toContain('"Bar chart"');
    expect(chartSrc).not.toContain('"Heat map"');
    expect(chartSrc).toContain('"柱状图"');
    expect(chartSrc).toContain('"热力图"');

    const pkg = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    expect(pkg.dependencies?.motion).toBeUndefined();
  });
});
