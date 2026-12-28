import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Sticker } from "@/components/ui/sticker";
import { Ink as InkBuilder, SMALL_CONTROL_MASK_THRESHOLD } from "@/lib/ink/builder";
import { SheetLayers } from "@/lib/ink/paper/sheet-layers";
import { inkCache, inkFrame, type Frame } from "@/lib/ink/react/cache";
import {
  INK_SEED_POOL_SIZE,
  useInk,
  useInkCore,
  useInkSeed,
  type InkHostProps,
  type UseInkCore,
} from "@/lib/ink/react/hooks";
import { InkSvg } from "@/lib/ink/react/svg";
import { DEFAULT_KNOBS, defineRecipe } from "@/lib/ink/recipes";
import { badgeRecipe } from "@/lib/ink/recipes/badge-ink";
import { buttonRecipe } from "@/lib/ink/recipes/button-ink";
import { tabsRecipe } from "@/lib/ink/recipes/tabs-ink";
import { GRAIN_KINDS, GRAIN_VARIANTS, inkDefsSvg, svgMaskDefs } from "@/lib/ink/textures";

const ROOT = resolve(process.cwd());
const CLIENT_DIR = resolve(ROOT, "src/client");

describe("Looseleaf 前端运行时交互流畅度与渲染性能回归", () => {
  it("svgMaskDefs() 与 inkDefsSvg() 默认采用 objectBoundingBox 蒙版，保留全部颗粒 pattern 并兼容显式 region", () => {
    const defaultDefs = svgMaskDefs();

    // 不再默认生成 8192x8192 的 userSpaceOnUse 蒙版
    expect(defaultDefs).not.toContain('maskUnits="userSpaceOnUse"');
    expect(defaultDefs).not.toContain('width="8192"');
    expect(defaultDefs).not.toContain('height="8192"');

    // 默认使用外扩 15% 的 objectBoundingBox 蒙版，内部填充矩形采用显式用户空间数值避免在 0x0 定义容器中退化为空蒙版，不再输出 9000x9000 超大矩形
    expect(defaultDefs).toContain('x="-0.15" y="-0.15" width="1.3" height="1.3"');
    expect(defaultDefs).toContain('<rect x="-512" y="-512" width="4096" height="4096" fill="url(#ll-felt-pat-0)"/>');
    expect(defaultDefs).not.toContain('width="130%"');
    expect(defaultDefs).not.toContain('height="130%"');
    expect(defaultDefs).not.toContain('width="9000"');
    expect(defaultDefs).not.toContain('height="9000"');
    expect(defaultDefs).not.toContain('x="-4000"');
    expect(defaultDefs).not.toContain('y="-4000"');
    expect(defaultDefs).toContain('patternUnits="userSpaceOnUse"');

    // 保留全部颗粒类型与 6 个相位变体的 pattern 与 mask 定义
    for (const kind of GRAIN_KINDS) {
      expect(defaultDefs).toContain(`id="ll-${kind}-img"`);
      expect(defaultDefs).toContain(`<mask id="ll-${kind}" x="-0.15" y="-0.15" width="1.3" height="1.3">`);
      for (let v = 0; v < GRAIN_VARIANTS; v++) {
        expect(defaultDefs).toContain(`id="ll-${kind}-pat-${v}"`);
        expect(defaultDefs).toContain(`<mask id="ll-${kind}-${v}" x="-0.15" y="-0.15" width="1.3" height="1.3">`);
      }
    }

    // inkDefsSvg() 同步继承默认 bbox 蒙版
    const fullSvg = inkDefsSvg();
    expect(fullSvg).not.toContain('maskUnits="userSpaceOnUse"');
    expect(fullSvg).toContain('x="-0.15" y="-0.15" width="1.3" height="1.3"');

    // 显式传入自定义 region 时保持 userSpaceOnUse 向后兼容
    const customDefs = svgMaskDefs({
      kinds: ["felt"],
      region: { x: -100, y: -120, width: 640, height: 480 },
    });
    expect(customDefs).toContain('maskUnits="userSpaceOnUse" x="-100" y="-120" width="640" height="480"');
    expect(customDefs).toContain('<rect x="-100" y="-120" width="640" height="480" fill="url(#ll-felt-pat-0)"/>');
  });

  it("useInkCore / useInk 在 enabled=false 时跳过帧计算并返回稳定空结果，启用后按需输出 data-ink-focus-layer", () => {
    let drawCalls = 0;
    const focusRecipe = defineRecipe<{ tone: string }>({
      id: "test-perf-focus-recipe",
      kind: "button",
      layers: ["rest", "hover", "focus"],
      lazy: ["hover", "focus"],
      pad: 4,
      draw(ink) {
        drawCalls += 1;
        ink.raw('<path d="M0 0 L10 10"/>');
        ink.layer("hover", () => {
          ink.raw('<path d="M0 1 L10 11"/>');
        });
        ink.layer("focus", () => {
          ink.raw('<path d="M0 2 L10 12"/>');
        });
      },
    });

    const plainRecipe = defineRecipe<{ tone: string }>({
      id: "test-perf-plain-recipe",
      kind: "rule",
      layers: ["rest"],
      lazy: [],
      pad: 2,
      draw(ink) {
        ink.raw('<path d="M0 0 L20 0"/>');
      },
    });

    let disabledCore: UseInkCore | null = null;
    let disabledNode: React.ReactElement | null = null;
    let enabledFocusHostProps: InkHostProps | null = null;
    let enabledStillHostProps: InkHostProps | null = null;
    let enabledPlainHostProps: InkHostProps | null = null;

    function Probe() {
      disabledCore = useInkCore({
        recipe: focusRecipe,
        params: { tone: "disabled" },
        size: [120, 40],
        layers: "all",
        seed: "perf-disabled",
        enabled: false,
      });
      const disabledInk = useInk({
        recipe: focusRecipe,
        params: { tone: "disabled" },
        size: [120, 40],
        layers: "all",
        seed: "perf-disabled-ink",
        enabled: false,
      });
      disabledNode = disabledInk.node;

      const enabledFocus = useInkCore({
        recipe: focusRecipe,
        params: { tone: "enabled" },
        size: [120, 40],
        layers: "all",
        seed: "perf-enabled-focus",
        enabled: true,
      });
      enabledFocusHostProps = enabledFocus.hostProps;

      const enabledStill = useInkCore({
        recipe: focusRecipe,
        params: { tone: "still" },
        size: [120, 40],
        layers: "all",
        seed: "perf-enabled-still",
        still: true,
        enabled: true,
      });
      enabledStillHostProps = enabledStill.hostProps;

      const enabledPlain = useInkCore({
        recipe: plainRecipe,
        params: { tone: "plain" },
        size: [120, 12],
        seed: "perf-enabled-plain",
        enabled: true,
      });
      enabledPlainHostProps = enabledPlain.hostProps;

      return React.createElement("div");
    }

    renderToStaticMarkup(React.createElement(Probe));

    // enabled=false 时完全不调用 recipe.draw，仅 enabledFocus 与 enabledStill 各触发一次
    expect(drawCalls).toBe(2);
    expect(disabledCore).not.toBeNull();
    expect(disabledCore!.frame).toBeNull();
    expect(disabledCore!.box).toBeNull();
    expect(disabledCore!.hostProps).toEqual({ "data-ink-host": "" });
    expect(disabledNode).toBeNull();

    // 启用且含非 rest 交互图层（且 still=false）时输出 data-ink-interactive 与 data-ink-focus-layer
    expect(enabledFocusHostProps).toEqual({
      "data-ink-host": "",
      "data-ink-ready": "",
      "data-ink-focus-layer": "",
      "data-ink-interactive": "",
    });
    // still=true 时不输出 data-ink-interactive
    expect(enabledStillHostProps).toEqual({
      "data-ink-host": "",
      "data-ink-ready": "",
      "data-ink-focus-layer": "",
    });
    // 纯静态 rest 配方不输出 data-ink-interactive 与 data-ink-focus-layer
    expect(enabledPlainHostProps).toEqual({
      "data-ink-host": "",
      "data-ink-ready": "",
    });
  });

  it("Paper 与 Card 组件按 drawn / handRules 条件向 Ink Hook 传递 enabled 门控", () => {
    const paperSrc = readFileSync(resolve(CLIENT_DIR, "components/ui/paper.tsx"), "utf8");
    const cardSrc = readFileSync(resolve(CLIENT_DIR, "components/ui/card.tsx"), "utf8");

    expect(paperSrc).toMatch(/useInkFaces\(\{[\s\S]*?enabled:\s*drawn/);
    expect(paperSrc).toMatch(/useInk\(\{[\s\S]*?recipe:\s*handRulesRecipe[\s\S]*?enabled:\s*handRules/);
    expect(cardSrc).toMatch(/useInk\(\{[\s\S]*?recipe:\s*cardRuleRecipe[\s\S]*?enabled:\s*drawn/);
  });

  it("InkSvg 与 SheetLayers 写出 data-has-* 属性并启用 layout/style 隔离，looseleaf.css 不再使用高开销 :has([data-layer=...])", () => {
    const fullFrame: Frame = {
      key: "test-full",
      parts: {
        rest: '<path d="M0 0 L10 0"/>',
        hover: '<path d="M0 2 L10 2"/>',
        focus: '<path d="M0 4 L10 4"/>',
      },
      layers: ["rest", "hover", "focus"],
      pad: 4,
      w: 100,
      h: 40,
      chars: 60,
    };

    const noRestFrame: Frame = {
      key: "test-no-rest",
      parts: {
        disabled: '<path d="M0 0 L10 10"/>',
      },
      layers: ["disabled"],
      pad: 2,
      w: 40,
      h: 40,
      chars: 20,
    };

    const fullSvgHtml = renderToStaticMarkup(
      React.createElement(InkSvg, { kind: "button", frame: fullFrame }),
    );
    expect(fullSvgHtml).toContain('data-has-rest=""');
    expect(fullSvgHtml).toContain('data-has-hover=""');
    expect(fullSvgHtml).toContain('data-has-focus=""');
    expect(fullSvgHtml).toContain("contain:layout style");
    expect(fullSvgHtml).not.toContain("contain:paint");

    const noRestSvgHtml = renderToStaticMarkup(
      React.createElement(InkSvg, { kind: "badge", frame: noRestFrame }),
    );
    expect(noRestSvgHtml).not.toContain("data-has-rest");
    expect(noRestSvgHtml).not.toContain("data-has-hover");
    expect(noRestSvgHtml).not.toContain("data-has-focus");

    const sheetHtml = renderToStaticMarkup(
      React.createElement(SheetLayers, { kind: "sheet", frame: fullFrame }),
    );
    expect(sheetHtml).toContain('data-has-rest=""');
    expect(sheetHtml).toContain('data-has-hover=""');
    expect(sheetHtml).toContain('data-has-focus=""');
    expect(sheetHtml).toContain("contain:layout style");

    const css = readFileSync(resolve(CLIENT_DIR, "styles/looseleaf.css"), "utf8");
    expect(css).not.toContain(':has([data-layer="rest"])');
    expect(css).not.toContain(':has([data-layer="hover"])');
    expect(css).not.toContain(':has(> svg[data-ink] [data-layer="focus"])');
    expect(css).toContain("svg[data-ink]:not([data-has-rest])");
    expect(css).toContain("svg[data-ink]:where([data-has-hover]");
    expect(css).toContain("[data-ink-focus-layer]");
  });

  it("useInkSeed 对未显式传入 seed 的调用映射到有界确定性种子池，显式 seed 保持原样", () => {
    const pooledSeeds: string[] = [];
    const explicitSeeds: string[] = [];

    function SeedItem({ seed }: { seed?: string | number }) {
      const value = useInkSeed(seed);
      if (seed === undefined) pooledSeeds.push(value);
      else explicitSeeds.push(value);
      return React.createElement("span", null, value);
    }

    function SeedProbe() {
      return React.createElement(
        "div",
        null,
        ...Array.from({ length: 24 }, (_, i) => React.createElement(SeedItem, { key: `p-${i}` })),
        React.createElement(SeedItem, { key: "e-1", seed: "custom-seed" }),
        React.createElement(SeedItem, { key: "e-2", seed: 42 }),
      );
    }

    renderToStaticMarkup(React.createElement(SeedProbe));

    expect(INK_SEED_POOL_SIZE).toBeGreaterThanOrEqual(4);
    expect(INK_SEED_POOL_SIZE).toBeLessThanOrEqual(8);
    expect(pooledSeeds).toHaveLength(24);
    for (const s of pooledSeeds) {
      expect(s).toMatch(/^pool-[0-7]$/);
    }
    expect(new Set(pooledSeeds).size).toBeLessThanOrEqual(INK_SEED_POOL_SIZE);
    expect(explicitSeeds).toEqual(["custom-seed", "42"]);
  });

  it("buttonRecipe / badgeRecipe / tabsRecipe 将 hover 声明为惰性图层，初始挂载跳过 hover 并在按需请求时补齐缓存", () => {
    expect(buttonRecipe.lazy).toContain("hover");
    expect(badgeRecipe.lazy).toContain("hover");
    expect(tabsRecipe.lazy).toContain("hover");

    inkCache.clear();
    const baseReq = {
      tier: "lo" as const,
      density: "comfortable" as const,
      dir: "ltr" as const,
      knobs: DEFAULT_KNOBS,
    };

    const btnInitial = inkFrame(buttonRecipe, {
      ...baseReq,
      box: { w: 120, h: 36 },
      params: { variant: "default", size: "default" },
      seed: "pool-0",
    });
    expect(btnInitial.layers).toContain("rest");
    expect(btnInitial.layers).not.toContain("hover");

    const hitsBefore = inkCache.stats().hits;
    const btnHover = inkFrame(buttonRecipe, {
      ...baseReq,
      box: { w: 120, h: 36 },
      params: { variant: "default", size: "default" },
      seed: "pool-0",
      lazy: ["hover"],
    });
    expect(btnHover.layers).toContain("hover");
    expect(btnHover.parts.hover).toBeTruthy();
    expect(inkCache.stats().hits).toBeGreaterThan(hitsBefore);

    const badgeInitial = inkFrame(badgeRecipe, {
      ...baseReq,
      box: { w: 80, h: 24 },
      params: { variant: "outline", size: "default", hoverable: true },
      seed: "pool-1",
    });
    expect(badgeInitial.layers).not.toContain("hover");
    const badgeHover = inkFrame(badgeRecipe, {
      ...baseReq,
      box: { w: 80, h: 24 },
      params: { variant: "outline", size: "default", hoverable: true },
      seed: "pool-1",
      lazy: ["hover"],
    });
    expect(badgeHover.layers).toContain("hover");
    expect(badgeHover.parts.hover).toBeTruthy();

    const tabInitial = inkFrame(tabsRecipe, {
      ...baseReq,
      box: { w: 112, h: 36 },
      params: { variant: "default", orientation: "horizontal" },
      seed: "pool-2",
    });
    expect(tabInitial.layers).not.toContain("hover");
    const tabHover = inkFrame(tabsRecipe, {
      ...baseReq,
      box: { w: 112, h: 36 },
      params: { variant: "default", orientation: "horizontal" },
      seed: "pool-2",
      lazy: ["hover"],
    });
    expect(tabHover.layers).toContain("hover");
    expect(tabHover.parts.hover).toBeTruthy();

    // 确认 Button / Badge / TabsTrigger 均支持程序化 data-hover 急切渲染
    const buttonSrc = readFileSync(resolve(CLIENT_DIR, "components/ui/button.tsx"), "utf8");
    const badgeSrc = readFileSync(resolve(CLIENT_DIR, "components/ui/badge.tsx"), "utf8");
    const tabsSrc = readFileSync(resolve(CLIENT_DIR, "components/ui/tabs.tsx"), "utf8");
    expect(buttonSrc).toContain('"data-hover" in props');
    expect(badgeSrc).toContain('"data-hover" in props');
    expect(tabsSrc).toContain('"data-hover" in props');
  });

  it("Sticker 缓存键不含实例 uid，命中模板缓存后为多实例安全重写内部 SVG 引用 ID", () => {
    const stickerSrc = readFileSync(resolve(CLIENT_DIR, "components/ui/sticker.tsx"), "utf8");
    expect(stickerSrc).not.toContain("|${uid}`");

    const html = renderToStaticMarkup(
      React.createElement(
        "div",
        null,
        React.createElement(Sticker, { name: "done", size: 64, peel: true, seed: "same-seed" }),
        React.createElement(Sticker, { name: "done", size: 64, peel: true, seed: "same-seed" }),
      ),
    );

    expect(html).not.toContain("__LL_STICKER_ID__");
    const fillIds = Array.from(html.matchAll(/<g id="(ll-[^"]+)f">/g), (m) => m[1]);
    expect(fillIds).toHaveLength(2);
    expect(fillIds[0]).not.toBe(fillIds[1]);
    expect(html).toContain(`href="#${fillIds[0]}f"`);
    expect(html).toContain(`href="#${fillIds[1]}f"`);
  });

  it("Ink.toSvg 对宽或高小于 48px 的小控件默认跳过材质蒙版，大控件与显式 grain/stamp 完整保留蒙版", () => {
    expect(SMALL_CONTROL_MASK_THRESHOLD).toBe(48);

    const smallInk = new InkBuilder("small-btn");
    smallInk.stroke([[2, 18], [98, 18]], "ink");
    const smallRes = smallInk.toSvg({ w: 100, h: 36 });
    expect(smallRes.svg).not.toContain('mask="url(#');

    const largeInk = new InkBuilder("large-card");
    largeInk.stroke([[4, 4], [200, 4]], "ink");
    const largeRes = largeInk.toSvg({ w: 240, h: 120 });
    expect(largeRes.svg).toContain('mask="url(#ll-felt-');

    const forcedSmallInk = new InkBuilder("forced-small", { grain: true });
    forcedSmallInk.stroke([[2, 12], [28, 12]], "ink");
    const forcedSmallRes = forcedSmallInk.toSvg({ w: 32, h: 24 });
    expect(forcedSmallRes.svg).toContain('mask="url(#ll-felt-');

    const smallStampInk = new InkBuilder("small-stamp");
    smallStampInk.flat("stamp", "M0 0 L20 0 L20 20 Z", "red", 0.9);
    const smallStampRes = smallStampInk.toSvg({ w: 32, h: 32 });
    expect(smallStampRes.svg).toContain('mask="url(#ll-stamp-');
  });

  it("looseleaf.css 保持单层隔离、全部 :has(...) 限定至纸墨宿主，且过渡规则限定在 [data-ink-interactive]", () => {
    const css = readFileSync(resolve(CLIENT_DIR, "styles/looseleaf.css"), "utf8");

    // 1. svg[data-ink] 不再重复声明 isolation: isolate，仅宿主保留单层隔离
    const svgInkBlock = css.match(/svg\[data-ink\]\s*\{[^}]*\}/)?.[0] ?? "";
    expect(svgInkBlock).toBeTruthy();
    expect(svgInkBlock).not.toContain("isolation: isolate");
    expect(css).toMatch(/:where\(\[data-ink-host\],\s*\.ll-ink-host\)\s*\{[^}]*isolation:\s*isolate;/);

    // 2. 不存在未限定宿主的全局 :has( 选择器
    const hasLines = css
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.includes(":has("));
    expect(hasLines.length).toBeGreaterThan(0);
    for (const line of hasLines) {
      expect(line.startsWith(":is([data-ink-host], .ll-ink-host)")).toBe(true);
    }

    // 3. 通用过渡声明限定在 :is([data-ink-host], .ll-ink-host)[data-ink-interactive] > svg[data-ink]
    expect(css).toContain(":is([data-ink-host], .ll-ink-host)[data-ink-interactive] > svg[data-ink]");
    expect(css).not.toContain(":where(svg[data-ink]) {\n    transition:");
    expect(css).not.toContain(":where(svg[data-ink] [data-hide-on]) {\n    transition:");

    // 4. InkLayer 在写入/移除宿主属性前判等并在初始挂载同步写入 ready/interactive
    const inkLayerSrc = readFileSync(resolve(CLIENT_DIR, "lib/ink/react/ink-layer.tsx"), "utf8");
    expect(inkLayerSrc).toContain("host.hasAttribute(");
    expect(inkLayerSrc).toContain('"data-ink-interactive"');
  });
});
