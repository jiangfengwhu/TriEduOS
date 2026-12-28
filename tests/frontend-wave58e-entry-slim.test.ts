import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Stamp } from "../src/client/components/ui/stamp";
import { Toaster } from "../src/client/components/ui/sonner";
import {
  badgeSkeleton,
  drawSkeleton as drawSkeletonWithGlyphs,
  paintSkeleton as paintSkeletonWithGlyphs,
  renderSticker,
  stamp,
} from "../src/client/lib/ink/art-draw";
import {
  drawSkeleton as drawSkeletonBase,
  paintSkeleton as paintSkeletonBase,
} from "../src/client/lib/ink/art-skeleton";
import { icons } from "../src/client/lib/ink/art/icons";
import { badgesStamps } from "../src/client/lib/ink/art/stickers/badges-stamps";
import { stickers } from "../src/client/lib/ink/art/stickers";
import { stampPresets } from "../src/client/lib/ink/art/stickers/stamp-presets";
import { Ink } from "../src/client/lib/ink/builder";
import { sealArt } from "../src/client/lib/ink/recipes/seal-ink";

const ROOT = resolve(process.cwd());
const CLIENT_DIR = resolve(ROOT, "src/client");

const EXPECTED_STAMP_PRESETS = [
  "stamp-approved",
  "stamp-draft",
  "stamp-paid",
  "stamp-urgent",
  "stamp-received",
  "stamp-void",
  "stamp-new",
  "stamp-member",
] as const;

describe("Wave 58E 首屏入口瘦身：印章预设子集、Toaster 轻量图标与 art-draw 字形解耦", () => {
  it("stamp-presets 抽离 8 个轻量印章预设并与 badgesStamps / stickers 桶文件完全一致", () => {
    expect(Object.keys(stampPresets).sort()).toEqual([...EXPECTED_STAMP_PRESETS].sort());
    for (const key of EXPECTED_STAMP_PRESETS) {
      expect(stampPresets[key].gen).toBe("stamp");
      expect(badgesStamps[key]).toEqual(stampPresets[key]);
      expect(stickers[key]).toEqual(stampPresets[key]);
    }

    const stampSrc = readFileSync(resolve(CLIENT_DIR, "components/ui/stamp.tsx"), "utf8");
    const stampBtnSrc = readFileSync(resolve(CLIENT_DIR, "components/ui/stamp-button.tsx"), "utf8");

    expect(stampSrc).toContain("@/lib/ink/art/stickers/stamp-presets");
    expect(stampSrc).not.toMatch(/from\s+["']@\/lib\/ink\/art\/stickers["']/);
    expect(stampBtnSrc).toContain("@/lib/ink/art/stickers/stamp-presets");
    expect(stampBtnSrc).not.toMatch(/from\s+["']@\/lib\/ink\/art\/stickers["']/);
  });

  it("Stamp 正确渲染内置预设与自定义文案，并在未知预设且无 text 时返回 null", () => {
    for (const presetName of EXPECTED_STAMP_PRESETS) {
      const html = renderToStaticMarkup(React.createElement(Stamp, { name: presetName }));
      expect(html).toContain('data-slot="stamp"');
      expect(html).toContain(`data-stamp="${presetName}"`);
      expect(html).toContain(`aria-label="${stampPresets[presetName].text}"`);
      expect(html).toContain("<path");
    }

    const customHtml = renderToStaticMarkup(
      React.createElement(Stamp, { text: "EXCELLENT", shape: "round", ink: "green", seed: "wave58e" }),
    );
    expect(customHtml).toContain('data-slot="stamp"');
    expect(customHtml).toContain('data-stamp="EXCELLENT"');
    expect(customHtml).toContain('aria-label="EXCELLENT"');
    expect(customHtml).toContain("<path");

    const unknownHtml = renderToStaticMarkup(React.createElement(Stamp, { name: "not-a-stamp-preset" }));
    expect(unknownHtml).toBe("");
  });

  it("sonner.tsx 不静态导入 Icon，改用 lucide-react 轻量图标并保留外部 icons 覆盖与无障碍属性", () => {
    const sonnerSrc = readFileSync(resolve(CLIENT_DIR, "components/ui/sonner.tsx"), "utf8");

    expect(sonnerSrc).not.toContain("@/components/ui/icon");
    expect(sonnerSrc).toContain("lucide-react");
    for (const iconName of ["CircleCheck", "Info", "TriangleAlert", "OctagonX", "LoaderCircle", "X"]) {
      expect(sonnerSrc).toContain(iconName);
    }
    expect(sonnerSrc).toContain('aria-hidden="true"');
    expect(sonnerSrc).toContain("...icons");

    const markup = renderToStaticMarkup(React.createElement(Toaster, { theme: "light" }));
    expect(markup).toBeTypeOf("string");
  });

  it("art-skeleton.ts 不依赖字形表与印章生成器，基础组件仅引用 art-skeleton", () => {
    const skeletonSrc = readFileSync(resolve(CLIENT_DIR, "lib/ink/art-skeleton.ts"), "utf8");
    expect(skeletonSrc).not.toContain("glyph-text");
    expect(skeletonSrc).not.toContain("glyphs");
    expect(skeletonSrc).not.toContain("badge-gen");
    expect(skeletonSrc).not.toContain("rubber-stamp");

    const skeletonOnlyFiles = [
      "components/ui/icon.tsx",
      "components/ui/label.tsx",
      "components/ui/doodle.tsx",
      "components/ui/asterisk.tsx",
      "components/ui/spinner.tsx",
      "components/ui/mascot.tsx",
      "components/ui/seal.tsx",
      "lib/ink/art/mascot-draw.ts",
    ];
    for (const rel of skeletonOnlyFiles) {
      const src = readFileSync(resolve(CLIENT_DIR, rel), "utf8");
      expect(src, `${rel} 不应直接引用 art-draw`).not.toContain("@/lib/ink/art-draw");
      expect(src, `${rel} 应引用 art-skeleton`).toContain("@/lib/ink/art-skeleton");
    }
  });

  it("基础骨架绘制对无文本图标输出与基线一致，扩展模块可正常绘制印章、徽章与印记文字路径", () => {
    const iconDef = icons["circle-check"];
    expect(iconDef).toBeDefined();

    const baseIcon = drawSkeletonBase(iconDef, 20, "circle-check", { tone: "ui", kind: "icon" });
    const fullIcon = drawSkeletonWithGlyphs(iconDef, 20, "circle-check", { tone: "ui", kind: "icon" });
    expect(baseIcon.svg).toContain("<path");
    expect(baseIcon.svg).toBe(fullIcon.svg);

    // 验证 paintSkeleton 支持注入可选 textRenderer（size >= 80 使用 master 变体，包含主标题与副标题两处 't' 图元）
    let textRendererCalls = 0;
    const badgeDef = badgeSkeleton("TOP", { shape: "scallop", color: "lemon", sub: "2026" });
    const customInk = new Ink("badge-custom", { tier: "lo" });
    paintSkeletonBase(customInk, badgeDef, 96, {
      kind: "sticker",
      tone: "doodle",
      textRenderer: () => {
        textRendererCalls += 1;
      },
    });
    expect(textRendererCalls).toBe(2);

    // 扩展模块绘制徽章时应包含矢量文字路径
    const fullInk = new Ink("badge-full", { tier: "lo" });
    const baseNoTextInk = new Ink("badge-full", { tier: "lo" });
    paintSkeletonWithGlyphs(fullInk, badgeDef, 96, { kind: "sticker", tone: "doodle" });
    paintSkeletonBase(baseNoTextInk, badgeDef, 96, { kind: "sticker", tone: "doodle" });
    const fullBadgeSvg = fullInk.toSvg({ w: 96, h: 96 }).svg;
    const noTextBadgeSvg = baseNoTextInk.toSvg({ w: 96, h: 96 }).svg;
    expect(fullBadgeSvg.length).toBeGreaterThan(noTextBadgeSvg.length);

    // 印章、贴纸与印记渲染输出有效 SVG
    const stampSvg = stamp("APPROVED", "rect", { ink: "green", seed: "approved" });
    expect(stampSvg.svg).toContain("<path");
    expect(stampSvg.w).toBeGreaterThan(0);

    const stickerBadge = renderSticker(
      { gen: "badge", text: "A+", shape: "starburst", color: "lemon" },
      84,
      "badge-seed",
    );
    expect(stickerBadge.svg).toContain("<path");

    const sealSvg = sealArt({ variant: "ring", text: "OK", ring: "VERIFIED" }, 96, "seal-seed");
    expect(sealSvg.svg).toContain("<path");
  });
});
