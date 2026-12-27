import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SheetLayers } from "@/lib/ink/paper/sheet-layers";
import type { Frame } from "@/lib/ink/react/cache";
import { useInk, useInkCore, type InkHostProps, type UseInkCore } from "@/lib/ink/react/hooks";
import { InkSvg } from "@/lib/ink/react/svg";
import { defineRecipe } from "@/lib/ink/recipes";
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

    // 默认使用外扩 15% 的 objectBoundingBox 蒙版与大范围 pattern 填充，确保颗粒比例一致且边缘零裁切
    expect(defaultDefs).toContain('x="-0.15" y="-0.15" width="1.3" height="1.3"');
    expect(defaultDefs).toContain('<rect x="-4000" y="-4000" width="9000" height="9000" fill="url(#ll-felt-pat-0)"/>');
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

    // enabled=false 时完全不调用 recipe.draw，仅 enabledFocus 触发一次
    expect(drawCalls).toBe(1);
    expect(disabledCore).not.toBeNull();
    expect(disabledCore!.frame).toBeNull();
    expect(disabledCore!.box).toBeNull();
    expect(disabledCore!.hostProps).toEqual({ "data-ink-host": "" });
    expect(disabledNode).toBeNull();

    // 启用且含 focus 图层时输出 data-ink-focus-layer，不含 focus 图层时不输出
    expect(enabledFocusHostProps).toEqual({
      "data-ink-host": "",
      "data-ink-ready": "",
      "data-ink-focus-layer": "",
    });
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
});
