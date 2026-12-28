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

describe("纸墨风细滚动条与 Looseleaf 前端性能回归守卫", () => {
  it("全局 looseleaf.css 提供纸墨风默认细滚动条，且仅在 .ll-scroll-cue-viewport 等自定义滚动提示容器内隐藏原生滚动条", () => {
    const css = readFileSync(resolve(CLIENT_DIR, "styles/looseleaf.css"), "utf8");

    // 默认细滚动条（兼容 Firefox / 标准与 WebKit/Chromium/Safari，适配明暗纸墨主题）
    expect(css).toMatch(/scrollbar-width:\s*thin;/);
    expect(css).toContain("scrollbar-color:");
    expect(css).toContain("::-webkit-scrollbar-thumb");
    expect(css).toContain("var(--ll-ink)");

    // 显式自定义滚动提示视口仍隐藏原生滚动条
    expect(css).toMatch(/\.ll-scroll-cue-viewport\s*\{[\s\S]*scrollbar-width:\s*none;/);
    expect(css).toMatch(/\.ll-scroll-cue-viewport::-webkit-scrollbar\s*\{[\s\S]*display:\s*none;/);

    // 确认不再全局强制隐藏所有元素的原生滚动条
    expect(css).not.toMatch(/html,\s*body,\s*\*\s*\{[^}]*scrollbar-width:\s*none;/);

    // 确认无非预期的大宽系统默认 auto 滚动条覆盖
    const sourceFiles = collectFiles(CLIENT_DIR, [".ts", ".tsx", ".css"]);
    const violations: string[] = [];
    const forbidden = [
      /scrollbar-width:\s*auto/i,
      /\[scrollbar-width:auto\]/i,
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
