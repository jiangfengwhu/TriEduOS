import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(process.cwd());
const CLIENT_DIR = resolve(ROOT, "src/client");

function collectFiles(dir: string, exts: string[]): string[] {
  const results: string[] = [];
  if (!existsSync(dir)) return results;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...collectFiles(full, exts));
    } else if (exts.some((ext) => entry.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

describe("全局彻底隐藏视觉滚动条、慎用格子纸与 Looseleaf 前端性能回归守卫", () => {
  it("全局 looseleaf.css 与 index.html 跨浏览器彻底隐藏所有滚动条且全站禁止回退为 thin/auto/gutter 或可见滚动条滑块", () => {
    const css = readFileSync(resolve(CLIENT_DIR, "styles/looseleaf.css"), "utf8");
    const indexHtml = readFileSync(resolve(ROOT, "index.html"), "utf8");

    // 首屏 CSS 加载前即在 index.html 隐藏根滚动条，避免初始渲染闪烁
    expect(indexHtml).toContain("scrollbar-width:none");
    expect(indexHtml).toContain("::-webkit-scrollbar{display:none;width:0;height:0}");

    // 跨浏览器全局强制隐藏视觉滚动条（无 @layer 降权风险，保留所有滚轮/触控板/触摸/键盘滚动能力）
    expect(css).toMatch(
      /:root,\s*html,\s*body,\s*\*,\s*\*::before,\s*\*::after\s*\{[\s\S]*scrollbar-width:\s*none\s*!important;/,
    );
    expect(css).toMatch(
      /:root,\s*html,\s*body,\s*\*,\s*\*::before,\s*\*::after\s*\{[\s\S]*-ms-overflow-style:\s*none\s*!important;/,
    );
    expect(css).toMatch(/\*::-webkit-scrollbar,\s*::-webkit-scrollbar\s*\{[\s\S]*display:\s*none\s*!important;/);
    expect(css).toMatch(/\*::-webkit-scrollbar,\s*::-webkit-scrollbar\s*\{[\s\S]*width:\s*0\s*!important;/);
    expect(css).toMatch(/\*::-webkit-scrollbar,\s*::-webkit-scrollbar\s*\{[\s\S]*height:\s*0\s*!important;/);
    expect(css).toContain("*::-webkit-scrollbar-button");
    expect(css).toContain("*::-webkit-scrollbar-track-piece");
    expect(css).toMatch(/::picker\(select\)\s*\{[\s\S]*scrollbar-width:\s*none\s*!important;/);
    expect(css).toMatch(/\[data-slot="scroll-area-scrollbar"\][\s\S]*display:\s*none\s*!important;/);

    // 显式自定义滚动提示视口同样隐藏原生滚动条
    expect(css).toMatch(/\.ll-scroll-cue-viewport\s*\{[\s\S]*scrollbar-width:\s*none;/);
    expect(css).toMatch(/\.ll-scroll-cue-viewport::-webkit-scrollbar\s*\{[\s\S]*display:\s*none;/);

    // Radix ScrollArea 自定义滚动条保持隐藏，避免视觉滚动条重现
    const scrollAreaSrc = readFileSync(resolve(CLIENT_DIR, "components/ui/scroll-area.tsx"), "utf8");
    expect(scrollAreaSrc).toContain("hidden pointer-events-none select-none");
    expect(scrollAreaSrc).toContain('display: "none"');

    // 确认全站无任何 scrollbar-width: thin/auto、scrollbar-gutter、可见 scrollbar-color 或强制 overflow-scroll
    const sourceFiles = collectFiles(CLIENT_DIR, [".ts", ".tsx", ".css"]);
    const violations: string[] = [];
    const forbidden = [
      /scrollbar-width:\s*(?:thin|auto)/i,
      /\[scrollbar-width:(?:thin|auto)\]/i,
      /scrollbar-color:/i,
      /scrollbar-gutter:/i,
      /\boverflow(?:-[xy])?-scroll\b/,
    ];

    for (const file of sourceFiles) {
      const content = readFileSync(file, "utf8");
      const rel = file.slice(ROOT.length + 1);
      for (const regex of forbidden) {
        if (regex.test(content)) {
          violations.push(`${rel} 命中禁止的滚动条覆盖规则: ${regex.source}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("慎用格子纸静态回归守卫：禁止在普通文本/表格/卡片业务页面与 Bubble 默认样式中使用方格/点阵纸底纹", () => {
    const featureFiles = collectFiles(resolve(CLIENT_DIR, "features"), [".ts", ".tsx"]);
    const violations: string[] = [];
    const forbiddenGridPaper = [
      /\bstock\s*=\s*["'](?:graph|dot-grid)["']/,
      /\brules\s*=\s*["'](?:graph|dots)["']/,
      /\bll-stock-graph\b/,
    ];

    for (const file of featureFiles) {
      const content = readFileSync(file, "utf8");
      const rel = file.slice(ROOT.length + 1);
      for (const regex of forbiddenGridPaper) {
        if (regex.test(content)) {
          violations.push(`${rel} 命中禁止的普通页面格子纸底纹: ${regex.source}`);
        }
      }
    }

    // Bubble 组件的 note 变体同样不得把方格纸作为默认底纹
    const bubbleSrc = readFileSync(resolve(CLIENT_DIR, "components/ui/bubble.tsx"), "utf8");
    expect(bubbleSrc).not.toMatch(/outline:\s*["']graph["']/);

    expect(violations).toEqual([]);
  });

  it("fonts.css 全部自定义字体采用 font-display: swap 且仅按需引入 latin 子集", () => {
    const fontsCss = readFileSync(resolve(CLIENT_DIR, "styles/fonts.css"), "utf8");
    expect(fontsCss).not.toContain("font-display: block");
    expect(fontsCss).toContain("font-display: swap");
    expect(fontsCss).toContain("@fontsource/ibm-plex-mono/latin-400.css");
    expect(fontsCss).toContain("@fontsource/kalam/latin-400.css");
  });

  it("<svg data-ink> 引擎采用 rAF 读写分离批处理、ResizeObserverEntry 零同步布局读取与 React.memo 保护", () => {
    const hooksSrc = readFileSync(resolve(CLIENT_DIR, "lib/ink/react/hooks.ts"), "utf8");
    const svgSrc = readFileSync(resolve(CLIENT_DIR, "lib/ink/react/svg.tsx"), "utf8");
    const sheetSrc = readFileSync(resolve(CLIENT_DIR, "lib/ink/paper/sheet-layers.tsx"), "utf8");
    const markSrc = readFileSync(resolve(CLIENT_DIR, "hooks/use-mark-ink.tsx"), "utf8");
    const defsSrc = readFileSync(resolve(CLIENT_DIR, "lib/ink/react/defs.tsx"), "utf8");

    expect(hooksSrc).toContain("requestAnimationFrame");
    expect(hooksSrc).toContain("borderBoxSize");
    expect(hooksSrc).toContain("pendingReads");
    expect(hooksSrc).toContain("hasTextures");

    expect(svgSrc).toContain("React.memo");
    expect(sheetSrc).toContain("React.memo");
    expect(markSrc).toContain("React.memo");
    expect(markSrc).toContain("sharedMarkResizeObserver");
    expect(defsSrc).toContain("React.memo");
  });

  it("App 与三端工作台实施 React.lazy + Suspense 按需分包且稳定顶层上下文回调", () => {
    const appSrc = readFileSync(resolve(CLIENT_DIR, "App.tsx"), "utf8");
    const teacherSrc = readFileSync(
      resolve(CLIENT_DIR, "features/workspaces/TeacherWorkbench.tsx"),
      "utf8",
    );
    const studentSrc = readFileSync(
      resolve(CLIENT_DIR, "features/workspaces/StudentWorkbench.tsx"),
      "utf8",
    );
    const parentSrc = readFileSync(
      resolve(CLIENT_DIR, "features/workspaces/ParentWorkbench.tsx"),
      "utf8",
    );
    const shellSrc = readFileSync(resolve(CLIENT_DIR, "features/shell/AppShell.tsx"), "utf8");

    for (const [name, src] of [
      ["App.tsx", appSrc],
      ["TeacherWorkbench.tsx", teacherSrc],
      ["StudentWorkbench.tsx", studentSrc],
      ["ParentWorkbench.tsx", parentSrc],
      ["AppShell.tsx", shellSrc],
    ]) {
      expect(src, `${name} 应使用 lazy() 懒加载`).toContain("lazy(");
      expect(src, `${name} 应配合 <Suspense> 边界`).toContain("<Suspense");
    }

    // 避免向 SandboxProvider 传递内联箭头函数导致全树重渲染
    expect(appSrc).not.toMatch(/onUpgradeToAuth=\{\s*\(\)\s*=>/);
  });
});
