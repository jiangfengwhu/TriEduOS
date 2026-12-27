import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { extractSSETextDelta, parseSSEBuffer } from "../src/client/core/sse";

const ROOT = path.resolve(__dirname, "..");

describe("Milestone 1: Authentic Looseleaf Foundation & Clean Rebuild Guards", () => {
  it("retains MIT license attribution for kevintngo/looseleaf", () => {
    const licensePath = path.join(ROOT, "src/client/components/ui/LICENSE-LOOSELEAF.md");
    expect(fs.existsSync(licensePath)).toBe(true);
    const content = fs.readFileSync(licensePath, "utf8");
    expect(content).toContain("MIT License");
    expect(content).toContain("Looseleaf");
  });

  it("includes authentic looseleaf.css, fonts.css, Kevin Sans woff2, and TriEduOS dark/CJK adaptation", () => {
    const looseleafCss = path.join(ROOT, "src/client/styles/looseleaf.css");
    const fontsCss = path.join(ROOT, "src/client/styles/fonts.css");
    const themeCss = path.join(ROOT, "src/client/styles/tri-edu-theme.css");
    const fontRegular = path.join(ROOT, "src/client/styles/fonts/KevinSans-Regular.woff2");
    const fontBold = path.join(ROOT, "src/client/styles/fonts/KevinSans-Bold.woff2");

    expect(fs.existsSync(looseleafCss)).toBe(true);
    expect(fs.statSync(looseleafCss).size).toBeGreaterThan(35000);
    expect(fs.existsSync(fontRegular)).toBe(true);
    expect(fs.existsSync(fontBold)).toBe(true);

    const fontsContent = fs.readFileSync(fontsCss, "utf8");
    expect(fontsContent).toContain("@fontsource/caveat");
    expect(fontsContent).toContain("@fontsource/kalam");
    expect(fontsContent).toContain("@fontsource/special-elite");
    expect(fontsContent).toContain("@fontsource/ibm-plex-mono");
    expect(fontsContent).toContain("Kevin Sans");

    const themeContent = fs.readFileSync(themeCss, "utf8");
    expect(themeContent).toContain('[data-theme="dark"]');
    expect(themeContent).toContain("PingFang SC");
    expect(themeContent).toContain("--ll-desk:");
  });

  it("completely removes legacy src/client/views and legacy src/client/index.css", () => {
    expect(fs.existsSync(path.join(ROOT, "src/client/views"))).toBe(false);
    expect(fs.existsSync(path.join(ROOT, "src/client/index.css"))).toBe(false);
  });

  it("documents the complete Go backend API contract in Simplified Chinese", () => {
    const docPath = path.join(ROOT, "docs/frontend-rebuild-api-contract.md");
    expect(fs.existsSync(docPath)).toBe(true);
    const content = fs.readFileSync(docPath, "utf8");
    expect(content).toContain("/api/auth/session");
    expect(content).toContain("/api/workspace/:role");
    expect(content).toContain("SANDBOX_READ_ONLY");
    expect(content).toContain("/api/ai/chat");
    expect(content).toContain("Feature Flags");
  });

  it("parses SSE event frames and extracts text deltas cleanly", () => {
    const raw =
      ': ping\n\n' +
      'event: delta\ndata: {"content":"你好，"}\n\n' +
      'event: delta\ndata: {"delta":"书桌"}\n\n' +
      'data: [DONE]\n\n' +
      'event: partial\ndata: {"half":';

    const { frames, remainder } = parseSSEBuffer(raw);
    expect(frames).toHaveLength(3);
    expect(extractSSETextDelta(frames[0].data)).toBe("你好，");
    expect(extractSSETextDelta(frames[1].data)).toBe("书桌");
    expect(extractSSETextDelta(frames[2].data)).toBe("");
    expect(remainder).toContain("partial");
  });
});
