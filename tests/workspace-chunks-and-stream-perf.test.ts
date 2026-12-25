import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import JsxGraphGeometryCanvas from "../src/client/components/stem/JsxGraphGeometryCanvas";
import MatterPhysicsCanvas from "../src/client/components/stem/MatterPhysicsCanvas";
import RichContentMarkdown, {
  StemCanvasBlock,
} from "../src/client/components/ui/RichContentMarkdown";
import {
  preprocessMathMarkdown,
  splitMarkdownIntoBlocks,
} from "../src/client/components/ui/RichContentRenderer";
import { createDeltaBatcher } from "../src/client/lib/rafBatcher";

const ROOT = process.cwd();
const MEMO_SYMBOL = Symbol.for("react.memo");

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("createDeltaBatcher minIntervalMs throttling", () => {
  it("throttles consecutive bursts by minIntervalMs while flushing first frame and explicit flush() immediately", () => {
    vi.useFakeTimers();
    const rafQueue = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;

    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      rafQueue.delete(id);
    });

    const flushRaf = () => {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of entries) cb(performance.now());
    };

    const flushed: string[] = [];
    const batcher = createDeltaBatcher((chunk) => flushed.push(chunk), { minIntervalMs: 60 });

    // First delta schedules immediately on next animation frame
    batcher.push("Hello");
    expect(rafQueue.size).toBe(1);
    flushRaf();
    expect(flushed).toEqual(["Hello"]);

    // Subsequent rapid pushes within 60ms wait for throttle timer instead of firing every frame
    vi.advanceTimersByTime(16);
    batcher.push(" world");
    vi.advanceTimersByTime(16);
    batcher.push("!");
    expect(rafQueue.size).toBe(0);
    expect(flushed).toEqual(["Hello"]);

    // Once minIntervalMs elapses, timer schedules rAF and flushes combined deltas
    vi.advanceTimersByTime(30);
    expect(rafQueue.size).toBe(1);
    flushRaf();
    expect(flushed).toEqual(["Hello", " world!"]);

    // Explicit flush() commits immediately with zero delay
    vi.advanceTimersByTime(5);
    batcher.push(" [END]");
    batcher.flush();
    expect(flushed).toEqual(["Hello", " world!", " [END]"]);

    // cancel() clears pending throttled timer and discards unsent text
    vi.advanceTimersByTime(5);
    batcher.push("discarded");
    batcher.cancel();
    vi.advanceTimersByTime(200);
    flushRaf();
    expect(flushed).toEqual(["Hello", " world!", " [END]"]);
  });
});

describe("splitMarkdownIntoBlocks & O(L) streaming incremental parsing", () => {
  it("splits paragraphs by blank lines while preserving fenced code and display math blocks", () => {
    const md = [
      "第一段：勾股定理 $a^2 + b^2 = c^2$。",
      "",
      "```jsxgraph",
      "{",
      "",
      '  "preset": "triangle"',
      "}",
      "```",
      "",
      "$$",
      "F = ma",
      "",
      "a = \\frac{F}{m}",
      "$$",
      "",
      "最后一段解释。",
    ].join("\n");

    const blocks = splitMarkdownIntoBlocks(md);
    expect(blocks).toHaveLength(4);
    expect(blocks[0]).toBe("第一段：勾股定理 $a^2 + b^2 = c^2$。");
    expect(blocks[1]).toContain("```jsxgraph");
    expect(blocks[1]).toContain('"preset": "triangle"');
    expect(blocks[2]).toContain("F = ma");
    expect(blocks[2]).toContain("a = \\frac{F}{m}");
    expect(blocks[3]).toBe("最后一段解释。");
  });

  it("keeps unclosed fenced code blocks and unclosed display math intact in the tail block while streaming", () => {
    const partialFence = "前言段落\n\n```matter\n{\n\n\"preset\": \"inclined-plane\"";
    const fenceBlocks = splitMarkdownIntoBlocks(partialFence);
    expect(fenceBlocks).toHaveLength(2);
    expect(fenceBlocks[0]).toBe("前言段落");
    expect(fenceBlocks[1]).toContain("```matter");
    expect(fenceBlocks[1]).toContain('"preset": "inclined-plane"');

    const partialMath = "公式推导：\n\n$$\nE = mc^2\n\n\\Delta E =";
    const mathBlocks = splitMarkdownIntoBlocks(partialMath);
    expect(mathBlocks).toHaveLength(2);
    expect(mathBlocks[0]).toBe("公式推导：");
    expect(mathBlocks[1]).toContain("\\Delta E =");
  });

  it("falls back to single block when reference link definitions are present", () => {
    const md = "点击 [TriEduOS][home] 了解更多。\n\n[home]: https://example.com";
    expect(splitMarkdownIntoBlocks(md)).toEqual([md]);
  });

  it("reduces total streaming preprocess work from O(L^2) to near-linear O(L) across 20 paragraphs / 100 frames", () => {
    const paragraphs = Array.from(
      { length: 20 },
      (_, i) =>
        `第 ${i + 1} 段：已知物体密度 ρ_液 且受力满足 $F_${i + 1} = m a_${i + 1}$，原价 $50 现价 $35。`,
    );
    const fullText = paragraphs.join("\n\n");
    const totalFrames = 100;

    let fullReparseChars = 0;
    let incrementalReparseChars = 0;
    let incrementalBlockParses = 0;
    let prevBlocks: string[] = [];

    for (let frame = 1; frame <= totalFrames; frame++) {
      const endIdx = Math.ceil((fullText.length * frame) / totalFrames);
      const snapshot = fullText.slice(0, endIdx);

      // Baseline O(L^2): preprocess entire accumulated string every frame
      preprocessMathMarkdown(snapshot);
      fullReparseChars += snapshot.length;

      // Optimized O(L): only preprocess blocks whose content changed since previous frame
      const blocks = splitMarkdownIntoBlocks(snapshot);
      for (let i = 0; i < blocks.length; i++) {
        if (prevBlocks[i] !== blocks[i]) {
          preprocessMathMarkdown(blocks[i]);
          incrementalReparseChars += blocks[i].length;
          incrementalBlockParses += 1;
        }
      }
      prevBlocks = blocks;
    }

    // Incremental block parsing should cut processed characters by more than 80%
    expect(incrementalReparseChars).toBeLessThan(fullReparseChars * 0.2);
    // Roughly 1 changed tail block per frame (~100) rather than 20 * 100 = 2000
    expect(incrementalBlockParses).toBeLessThan(140);
  });
});

describe("RichContentMarkdown mhchem deduplication and StemCanvasBlock memoization", () => {
  it("renders chemical equations (\\ce{H2O}) with single ESM mhchem import", () => {
    const mdSrc = fs.readFileSync(
      path.resolve(ROOT, "src/client/components/ui/RichContentMarkdown.tsx"),
      "utf8",
    );
    expect(mdSrc).toContain('import "katex/contrib/mhchem"');
    expect(mdSrc).not.toContain('import "katex/dist/contrib/mhchem.js"');

    const html = renderToStaticMarkup(
      createElement(RichContentMarkdown, { processed: "水的化学式是 $\\ce{H2O}$。" }),
    );
    expect(html).toContain("katex");
    expect(html).toContain("H");
    expect(html).toContain("O");
  });

  it("wraps StemCanvasBlock, JsxGraphGeometryCanvas, and MatterPhysicsCanvas in React.memo", () => {
    expect((StemCanvasBlock as unknown as { $$typeof?: symbol }).$$typeof).toBe(MEMO_SYMBOL);
    expect((JsxGraphGeometryCanvas as unknown as { $$typeof?: symbol }).$$typeof).toBe(MEMO_SYMBOL);
    expect((MatterPhysicsCanvas as unknown as { $$typeof?: symbol }).$$typeof).toBe(MEMO_SYMBOL);
  });

  it("memoizes JSON.parse inside StemCanvasBlock and stabilizes JsxGraphGeometryCanvas effect key", () => {
    const mdSrc = fs.readFileSync(
      path.resolve(ROOT, "src/client/components/ui/RichContentMarkdown.tsx"),
      "utf8",
    );
    expect(mdSrc).toMatch(/export const StemCanvasBlock = memo\(/);
    expect(mdSrc).toContain("useMemo(() => {");

    const jxgSrc = fs.readFileSync(
      path.resolve(ROOT, "src/client/components/stem/JsxGraphGeometryCanvas.tsx"),
      "utf8",
    );
    expect(jxgSrc).toContain("const configKey = useMemo(");
    expect(jxgSrc).toContain("[boardDomId, configKey, isEn]");
    expect(jxgSrc).toContain("loadJsxGraphModule()");
  });

  it("hibernates MatterPhysicsCanvas rAF loop when paused or document.hidden and deduplicates telemetry", () => {
    const matterSrc = fs.readFileSync(
      path.resolve(ROOT, "src/client/components/stem/MatterPhysicsCanvas.tsx"),
      "utf8",
    );
    expect(matterSrc).toContain("visibilitychange");
    expect(matterSrc).toContain("!document.hidden");
    expect(matterSrc).toContain("const renderFrame = () =>");
    expect(matterSrc).toContain("const emitTelemetryIfChanged = () =>");
    expect(matterSrc).toContain("stopLoop()");
    expect(matterSrc).toContain("syncLoopRef.current?.()");
  });
});

describe("Workspace lazy-loading & Vite chunk boundary regression guards", () => {
  it("lazy-loads non-overview panels in Teacher/Student/Parent workspaces without static EChartsBox leakage", () => {
    const teacherSrc = fs.readFileSync(
      path.resolve(ROOT, "src/client/views/TeacherWorkspace.tsx"),
      "utf8",
    );
    for (const panel of [
      "AnnouncementsPanel",
      "AssignmentsGradingPanel",
      "AttendanceTimetablePanel",
      "GradebookPanel",
      "LessonPrepStudio",
      "TeacherMessagesPanel",
      "TextbookLibraryPanel",
    ]) {
      expect(teacherSrc).not.toMatch(new RegExp(`import\\s*\\{[^}]*\\b${panel}\\b[^}]*\\}\\s*from`));
      expect(teacherSrc).toContain(`const ${panel} = lazy(`);
    }

    const studentSrc = fs.readFileSync(
      path.resolve(ROOT, "src/client/views/StudentWorkspace.tsx"),
      "utf8",
    );
    for (const panel of [
      "MistakeNotebookPanel",
      "SocraticTutorPanel",
      "StudentAssignmentsPanel",
      "StudentProgressPanel",
      "TextbookLibraryPanel",
    ]) {
      expect(studentSrc).not.toMatch(new RegExp(`import\\s*\\{[^}]*\\b${panel}\\b[^}]*\\}\\s*from`));
      expect(studentSrc).toContain(`const ${panel} = lazy(`);
    }
    // Overview stays synchronous
    expect(studentSrc).toContain('import { StudentOverviewPanel } from "../components/student/StudentOverviewPanel"');

    const parentSrc = fs.readFileSync(
      path.resolve(ROOT, "src/client/views/ParentWorkspace.tsx"),
      "utf8",
    );
    for (const panel of [
      "ParentMessagingPanel",
      "ParentTimetableNoticesPanel",
      "ParentWeeklyReportPanel",
      "TextbookLibraryPanel",
    ]) {
      expect(parentSrc).not.toMatch(new RegExp(`import\\s*\\{[^}]*\\b${panel}\\b[^}]*\\}\\s*from`));
      expect(parentSrc).toContain(`const ${panel} = lazy(`);
    }
    expect(parentSrc).toContain(
      'import { ParentOverviewTimelinePanel } from "../components/parent/ParentOverviewTimelinePanel"',
    );
  });

  it("removes unused BoxplotChart from EChartsBox and isolates tiny-invariant and echarts in vite.config.ts", () => {
    const echartsBoxSrc = fs.readFileSync(
      path.resolve(ROOT, "src/client/components/charts/EChartsBox.tsx"),
      "utf8",
    );
    expect(echartsBoxSrc).not.toContain("BoxplotChart");
    expect(echartsBoxSrc).toContain("BarChart");
    expect(echartsBoxSrc).toContain("LineChart");
    expect(echartsBoxSrc).toContain("RadarChart");
    expect(echartsBoxSrc).toContain("ScatterChart");

    const viteConfigSrc = fs.readFileSync(path.resolve(ROOT, "vite.config.ts"), "utf8");
    expect(viteConfigSrc).toContain('node_modules/tiny-invariant/');
    expect(viteConfigSrc).toContain('"vendor-echarts"');
  });

  it("verifies built dist/client/assets chunk boundaries when production build output is present", () => {
    const assetsDir = path.resolve(ROOT, "dist/client/assets");
    if (!fs.existsSync(assetsDir)) {
      return;
    }

    const jsFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith(".js"));
    const readImports = (prefix: string) => {
      const file = jsFiles.find((f) => f.startsWith(prefix));
      expect(file, `Expected chunk starting with ${prefix}`).toBeDefined();
      const code = fs.readFileSync(path.join(assetsDir, file!), "utf8");
      return {
        file: file!,
        code,
        imports: [...code.matchAll(/from\s*"\.\/([^"]+\.js)"/g)].map((m) => m[1]),
      };
    };

    const mafs = readImports("vendor-mafs-");
    expect(mafs.imports.some((imp) => imp.startsWith("vendor-pdfjs-"))).toBe(false);

    for (const workspacePrefix of [
      "TeacherWorkspace-",
      "StudentWorkspace-",
      "ParentWorkspace-",
    ]) {
      const ws = readImports(workspacePrefix);
      expect(ws.imports.some((imp) => imp.startsWith("EChartsBox-"))).toBe(false);
      expect(ws.imports.some((imp) => imp.startsWith("vendor-echarts-"))).toBe(false);
      expect(ws.imports.some((imp) => imp.startsWith("TextbookLibraryPanel-"))).toBe(false);
    }

    const echartsVendor = readImports("vendor-echarts-");
    expect(echartsVendor.code).not.toContain("BoxplotChart");
    expect(echartsVendor.code).not.toContain("BoxplotSeries");
  });
});
