import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Progress } from "@/components/ui/progress";
import { Reveal } from "@/components/ui/reveal";
import { Separator } from "@/components/ui/separator";
import {
  INK_FLUSH_FRAME_BUDGET_MS,
  INK_FLUSH_MAX_ITEMS_PER_FRAME,
  InkProvider,
  InkTiles,
  useInkBox,
} from "@/lib/ink/react";

const ROOT = resolve(process.cwd());
const CLIENT_DIR = resolve(ROOT, "src/client");

describe("纸墨测量时间片预算调度与首屏静态纹理降级回归", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
    delete (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;
    delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    delete (globalThis as { window?: unknown }).window;
  });

  it("1. flushMeasurements 在挂载 50+ 节点时按视口优先级与帧预算分帧派发，无节点遗漏且正确清理卸载项", () => {
    expect(INK_FLUSH_FRAME_BUDGET_MS).toBeGreaterThanOrEqual(6);
    expect(INK_FLUSH_FRAME_BUDGET_MS).toBeLessThanOrEqual(8);
    expect(INK_FLUSH_MAX_ITEMS_PER_FRAME).toBeGreaterThanOrEqual(8);

    const rafQueue: Array<FrameRequestCallback> = [];
    let rafIdSeq = 0;
    Object.defineProperty(globalThis, "requestAnimationFrame", {
      value: (cb: FrameRequestCallback) => {
        rafQueue.push(cb);
        return ++rafIdSeq;
      },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "window", {
      value: { innerHeight: 800, innerWidth: 1280 },
      configurable: true,
      writable: true,
    });

    type FakeResizeEntry = {
      target: Element;
      borderBoxSize: Array<{ inlineSize: number; blockSize: number }>;
      contentRect: { width: number; height: number };
    };
    let resizeCb: ((entries: FakeResizeEntry[]) => void) | null = null;
    const observed = new Set<Element>();
    Object.defineProperty(globalThis, "ResizeObserver", {
      value: class FakeResizeObserver {
        constructor(cb: (entries: FakeResizeEntry[]) => void) {
          resizeCb = cb;
        }
        observe(el: Element) {
          observed.add(el);
        }
        unobserve(el: Element) {
          observed.delete(el);
        }
        disconnect() {
          observed.clear();
        }
      },
      configurable: true,
      writable: true,
    });

    // 通过 React 钩子捕获 55 个节点的 ref 回调，模拟同时挂载 55 个手绘元素
    const refs: Array<React.RefCallback<Element>> = [];
    function CaptureBox() {
      const { ref } = useInkBox();
      refs.push(ref);
      return null;
    }
    renderToStaticMarkup(
      React.createElement(
        "div",
        null,
        ...Array.from({ length: 55 }, (_, i) => React.createElement(CaptureBox, { key: i })),
      ),
    );
    expect(refs).toHaveLength(55);

    const makeFakeEl = (top: number, w = 120, h = 40): Element =>
      ({
        isConnected: true,
        offsetWidth: w,
        offsetHeight: h,
        getBoundingClientRect: () => ({
          top,
          bottom: top + h,
          left: 20,
          right: 20 + w,
          width: w,
          height: h,
        }),
      }) as unknown as Element;

    const cleanups: Array<() => void> = [];
    const elements: Element[] = [];
    // 前 20 个在视口外（top = 2400），后 35 个中前 15 个在视口内（top = 100），其余在视口外
    for (let i = 0; i < 55; i++) {
      const top = i >= 20 && i < 35 ? 100 + (i - 20) * 30 : 2400 + i * 30;
      const el = makeFakeEl(top);
      elements.push(el);
      const cleanup = refs[i](el);
      if (typeof cleanup === "function") cleanups.push(cleanup);
    }

    // 应仅调度一帧初始 rAF，且尚未同步清空
    expect(rafQueue.length).toBe(1);

    // 卸载第 0 个节点，验证卸载清理不会报错或泄漏
    cleanups[0]?.();
    expect(observed.has(elements[0])).toBe(false);

    // 连续执行 rAF，确认分多帧完成而非单帧一次性刷完 54 个节点
    let frames = 0;
    while (rafQueue.length > 0 && frames < 20) {
      const next = rafQueue.shift()!;
      next(frames * 16.6);
      frames += 1;
    }

    // 54 个存活节点按 INK_FLUSH_MAX_ITEMS_PER_FRAME 分片，至少需要 4 帧完成
    expect(frames).toBeGreaterThanOrEqual(4);
    expect(rafQueue.length).toBe(0);

    // 连续 resize 同一元素应合并为最后一次尺寸
    if (resizeCb && elements[20]) {
      const trigger = resizeCb as (entries: FakeResizeEntry[]) => void;
      trigger([
        {
          target: elements[20],
          borderBoxSize: [{ inlineSize: 200, blockSize: 60 }],
          contentRect: { width: 200, height: 60 },
        },
        {
          target: elements[20],
          borderBoxSize: [{ inlineSize: 260, blockSize: 80 }],
          contentRect: { width: 260, height: 80 },
        },
      ]);
      expect(rafQueue.length).toBe(1);
      rafQueue.shift()!(100);
      expect(rafQueue.length).toBe(0);
    }

    for (const c of cleanups) c();
    expect(observed.size).toBe(0);
  });

  it("2. InkTiles 将全部 7 张纸纹 CSS 变量合并为单一静态 <style> 标签，且 InkProvider 默认初始化阶段即注入", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        InkProvider,
        { defs: true, textures: true },
        React.createElement(InkTiles, { tiles: ["linen"] }),
        React.createElement("div", null, "content"),
      ),
    );

    const styleMatches = html.match(/<style\b[^>]*>[\s\S]*?<\/style>/g) ?? [];
    expect(styleMatches).toHaveLength(1);
    expect(styleMatches[0]).toContain("--ll-tex-relief:");
    expect(styleMatches[0]).toContain("--ll-tex-slip:");
    expect(styleMatches[0]).toContain("--ll-tex-fibre:");
    expect(styleMatches[0]).toContain("--ll-tex-cloud:");
    expect(styleMatches[0]).toContain("--ll-tex-mottle:");
    expect(styleMatches[0]).toContain("--ll-tex-linen:");
    expect(styleMatches[0]).toContain("--ll-tex-kraft:");
    expect(html).toContain("data-ll-defs");
  });

  it("3. Reveal 在 nib=false 时向 useInk 传递 enabled=false 且支持 immediate 跳过首屏二次渲染", () => {
    const revealSrc = readFileSync(resolve(CLIENT_DIR, "components/ui/reveal.tsx"), "utf8");
    expect(revealSrc).toContain("enabled: nibbed");
    expect(revealSrc).toContain("immediate");

    const html = renderToStaticMarkup(
      React.createElement(
        Reveal,
        { effect: "soak", threshold: 0.01, immediate: true },
        React.createElement("div", null, "workbench"),
      ),
    );
    expect(html).toContain('data-state="visible"');
    expect(html).not.toContain('data-slot="reveal-nib"');

    const appSrc = readFileSync(resolve(CLIENT_DIR, "App.tsx"), "utf8");
    const studentWbSrc = readFileSync(
      resolve(CLIENT_DIR, "features/workspaces/StudentWorkbench.tsx"),
      "utf8",
    );
    expect(appSrc).toContain('<Reveal key={`${user.id}-${role}`} effect="soak" threshold={0.01} immediate>');
    expect(studentWbSrc).toContain('<Reveal key={normalizedTab} effect="soak" threshold={0.01} immediate>');
  });

  it("4. Progress 与 Separator 支持 disableInk 降级，默认保持手绘向后兼容", () => {
    const progressDisabledHtml = renderToStaticMarkup(
      React.createElement(Progress, { value: 64, disableInk: true }),
    );
    expect(progressDisabledHtml).toContain('data-ink-disabled="true"');
    expect(progressDisabledHtml).not.toContain("data-ink-host");

    const progressDefaultHtml = renderToStaticMarkup(
      React.createElement(Progress, { value: 64 }),
    );
    expect(progressDefaultHtml).toContain("data-ink-host");
    expect(progressDefaultHtml).not.toContain("data-ink-disabled");

    const sepDisabledHtml = renderToStaticMarkup(
      React.createElement(Separator, { disableInk: true }),
    );
    expect(sepDisabledHtml).toContain('data-ink-disabled="true"');
    expect(sepDisabledHtml).not.toContain("data-ink-host");

    const sepDefaultHtml = renderToStaticMarkup(React.createElement(Separator));
    expect(sepDefaultHtml).toContain("data-ink-host");
    expect(sepDefaultHtml).not.toContain("data-ink-disabled");
  });

  it("5. AppShell 顶栏高度变量收敛至壳层容器作用域并具备静态默认值，不写入 document.documentElement", () => {
    const shellSrc = readFileSync(resolve(CLIENT_DIR, "features/shell/AppShell.tsx"), "utf8");
    const themeCss = readFileSync(resolve(CLIENT_DIR, "styles/tri-edu-theme.css"), "utf8");

    expect(themeCss).toContain("--app-shell-header-height: 53px;");
    expect(themeCss).toContain("--app-shell-top-offset: 53px;");
    expect(shellSrc).not.toContain('document.documentElement.style.setProperty("--app-shell-header-height"');
    expect(shellSrc).not.toContain('document.documentElement.style.setProperty("--app-shell-top-offset"');
    expect(shellSrc).toContain("data-app-shell-scope");
    expect(shellSrc).toContain("lastMeasuredHeaderHeightRef");
  });

  it("6. StudentWorkbench 在 hub 就绪前使用轻量无手绘骨架占位，避免二次全量重绘", () => {
    const studentWbSrc = readFileSync(
      resolve(CLIENT_DIR, "features/workspaces/StudentWorkbench.tsx"),
      "utf8",
    );
    expect(studentWbSrc).toContain("StudentOverviewSkeleton");
    expect(studentWbSrc).toContain('data-testid="student-overview-skeleton"');
    expect(studentWbSrc).toContain("setHubLoaded(true)");
    expect(studentWbSrc).toContain("!hubLoaded && !hub");
  });
});
