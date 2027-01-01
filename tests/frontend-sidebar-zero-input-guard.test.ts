import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");
const FEATURES_DIR = resolve(ROOT, "src/client/features");

const FORBIDDEN_INPUT_PATTERN =
  /<(form|input|textarea|select|Input|Textarea|Select|PromptInputTextarea)\b/;

function walkTsxFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTsxFiles(full, out);
    } else if (entry.name.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

function readClientFile(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

function extractTagBlocks(source: string, tagName: string): string[] {
  const blocks: string[] = [];
  const openRe = new RegExp(`<${tagName}\\b`, "g");
  const closeToken = `</${tagName}>`;
  let match: RegExpExecArray | null;
  while ((match = openRe.exec(source)) !== null) {
    const start = match.index;
    const end = source.indexOf(closeToken, start);
    if (end !== -1) {
      blocks.push(source.slice(start, end + closeToken.length));
    }
  }
  return blocks;
}

describe("Sidebar & narrow drawer zero-input architecture guard", () => {
  const featureFiles = walkTsxFiles(FEATURES_DIR);

  it("全站所有 <SheetContent> 窄抽屉严禁包含任何输入控件或表单", () => {
    const violations: string[] = [];
    for (const file of featureFiles) {
      const src = readFileSync(file, "utf8");
      if (!src.includes("<SheetContent")) continue;
      const blocks = extractTagBlocks(src, "SheetContent");
      for (const block of blocks) {
        const hit = block.match(FORBIDDEN_INPUT_PATTERN);
        if (hit) {
          violations.push(`${relative(ROOT, file)} (<SheetContent> 中发现 <${hit[1]}>)`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("全站所有 <aside> 侧边栏严禁包含任何输入控件或表单", () => {
    const violations: string[] = [];
    for (const file of featureFiles) {
      const src = readFileSync(file, "utf8");
      if (!src.includes("<aside")) continue;
      const blocks = extractTagBlocks(src, "aside");
      for (const block of blocks) {
        const hit = block.match(FORBIDDEN_INPUT_PATTERN);
        if (hit) {
          violations.push(`${relative(ROOT, file)} (<aside> 中发现 <${hit[1]}>)`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("AppShell 左侧 <Sidebar> 仅保留纯导航与账号切换菜单，严禁包含输入控件", () => {
    const src = readClientFile("src/client/features/shell/AppShell.tsx");
    const blocks = extractTagBlocks(src, "Sidebar");
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      expect(block).not.toMatch(FORBIDDEN_INPUT_PATTERN);
    }
  });

  it("全局 AI 个人助手已彻底移除窄侧栏与移动端 Sheet，统一为居中宽屏工作区", () => {
    const src = readClientFile("src/client/features/agent/GlobalPersonalAssistant.tsx");
    expect(src).not.toContain('from "@/components/ui/sheet"');
    expect(src).not.toContain("<SheetContent");
    expect(src).not.toContain("<aside");
    expect(src).not.toContain('data-layout-mode="sidebar"');
    expect(src).toContain('data-layout-mode="workspace"');
    expect(src).toContain("max-w-5xl");
  });

  it("学生端电子教材阅读器右侧批注栏保持零输入，便签编辑区位于主画布下方非遮挡区且已退役遮挡弹窗", () => {
    const src = readClientFile("src/client/features/student/StudentTextbooksView.tsx");
    const composerIdx = src.indexOf('data-testid="textbook-inline-note-composer"');
    const sidebarIdx = src.indexOf('data-testid="textbook-notes-sidebar"');
    const tocIdx = src.indexOf("<Sheet open={tocOpen}");
    expect(composerIdx).toBeGreaterThan(-1);
    expect(sidebarIdx).toBeGreaterThan(composerIdx);
    expect(tocIdx).toBeGreaterThan(sidebarIdx);
    expect(src).not.toContain('data-testid="textbook-note-composer-dialog"');

    const composerSection = src.slice(composerIdx, sidebarIdx);
    expect(composerSection).toContain("<form");
    expect(composerSection).toContain("<Textarea");
    expect(composerSection).toContain("<Select");

    const sidebarSection = src.slice(sidebarIdx, tocIdx);
    expect(sidebarSection).not.toMatch(FORBIDDEN_INPUT_PATTERN);
    expect(sidebarSection).toContain('data-testid="open-textbook-note-dialog-btn"');
  });

  it("教师端协管教师管理与课堂工具箱均已从右侧 Sheet 升级为居中宽屏 Dialog", () => {
    const classesSrc = readClientFile("src/client/features/teacher/TeacherClassesView.tsx");
    expect(classesSrc).not.toContain('from "@/components/ui/sheet"');
    expect(classesSrc).not.toContain("<SheetContent");
    expect(classesSrc).toContain('data-testid="co-teachers-dialog"');

    const toolkitSrc = readClientFile("src/client/features/teacher/TeacherClassroomToolkit.tsx");
    expect(toolkitSrc).not.toContain('from "@/components/ui/sheet"');
    expect(toolkitSrc).not.toContain("<SheetContent");
    expect(toolkitSrc).toContain('data-testid="teacher-classroom-toolkit-dialog"');
  });

  it("教师端家校书信左侧联系人目录保持纯导航零输入，搜索框位于主工作区顶部工具栏", () => {
    const src = readClientFile("src/client/features/teacher/TeacherMessagesView.tsx");
    const toolbarIdx = src.indexOf('data-testid="teacher-messages-contact-toolbar"');
    const sidebarIdx = src.indexOf('data-testid="teacher-messages-contacts-sidebar"');
    expect(toolbarIdx).toBeGreaterThan(-1);
    expect(sidebarIdx).toBeGreaterThan(toolbarIdx);

    const toolbarSlice = src.slice(toolbarIdx, sidebarIdx);
    expect(toolbarSlice).toContain('data-testid="teacher-messages-contact-search"');

    // 取左侧联系人目录到右侧书信主区域之间的片段，确保无输入控件
    const rightPaneIdx = src.indexOf("lg:col-span-8", sidebarIdx);
    expect(rightPaneIdx).toBeGreaterThan(sidebarIdx);
    const sidebarSlice = src.slice(sidebarIdx, rightPaneIdx);
    expect(sidebarSlice).not.toMatch(FORBIDDEN_INPUT_PATTERN);
  });

  it("学科互动教具全量插件均已移除右侧窄栏输入布局，统一采用 SubjectToolWorkspaceLayout 画布下置双栏", () => {
    const pluginsDir = resolve(ROOT, "src/client/features/subject-tools/plugins");
    const pluginFiles = walkTsxFiles(pluginsDir);
    expect(pluginFiles.length).toBeGreaterThanOrEqual(7);

    const forbiddenSidebarGridRe = /\b(?:md|lg|xl):col-span-(?:4|5)\b/;
    const gridViolations: string[] = [];
    const layoutMissing: string[] = [];

    for (const file of pluginFiles) {
      const src = readFileSync(file, "utf8");
      const rel = relative(ROOT, file);
      const hit = src.match(forbiddenSidebarGridRe);
      if (hit) {
        gridViolations.push(`${rel} (包含窄侧栏栅格 ${hit[0]})`);
      }
      if (file.endsWith("Plugin.tsx") && !src.includes("SubjectToolWorkspaceLayout")) {
        layoutMissing.push(`${rel} (未使用 SubjectToolWorkspaceLayout)`);
      }
    }

    expect(gridViolations).toEqual([]);
    expect(layoutMissing).toEqual([]);

    const geoSrc = readClientFile(
      "src/client/features/subject-tools/plugins/geometry-function-board/GeometryFunctionBoardPlugin.tsx",
    );
    expect(geoSrc).toContain('controlsTestId="geo-controls-panel"');
  });
});
