import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  formatStemParameterSummary,
  insertTextAtCursor,
  normalizeMathFormulaLocale,
  resolveGradedReadOnlyDisplay,
  serializeStemCanvasBlock,
  validateMafsExpression,
  type JsxGraphCanvasConfig,
  type MafsCanvasConfig,
  type MatterPhysicsConfig,
} from "../src/client/components/stem/stemWorkbenchUtils";

describe("Student STEM Workbench Drawer & Homework Formula/Preview/Graded Suite", () => {
  describe("STEM Canvas Markdown Fence Serialization", () => {
    it("serializes Mafs, JSXGraph, and Matter configs into valid RichContentMarkdown fenced blocks", () => {
      const mafsCfg: MafsCanvasConfig = {
        title: "二次函数探究",
        viewBox: { x: [-5, 5], y: [-4, 6] },
        functions: [{ expr: "0.5*x^2 - 2", color: "blue", label: "f(x) = 0.5x^2 - 2" }],
        movablePoint: { initial: [1.5, -0.88] },
        height: 280,
      };
      const mafsFence = serializeStemCanvasBlock("mafs", mafsCfg);
      expect(mafsFence.startsWith("```mafs\n")).toBe(true);
      expect(mafsFence.endsWith("\n```")).toBe(true);
      const parsedMafs = JSON.parse(
        mafsFence.replace(/^```mafs\n/, "").replace(/\n```$/, ""),
      ) as MafsCanvasConfig;
      expect(parsedMafs).toEqual(mafsCfg);

      const jsxCfg: JsxGraphCanvasConfig = {
        title: "三角形外接圆",
        preset: "triangle-circumcircle",
        boundingbox: [-6, 6, 6, -6],
        axis: true,
        grid: true,
      };
      const jsxFence = serializeStemCanvasBlock("jsxgraph", jsxCfg);
      expect(jsxFence.startsWith("```jsxgraph\n")).toBe(true);
      expect(jsxFence.endsWith("\n```")).toBe(true);
      const parsedJsx = JSON.parse(
        jsxFence.replace(/^```jsxgraph\n/, "").replace(/\n```$/, ""),
      ) as JsxGraphCanvasConfig;
      expect(parsedJsx).toEqual(jsxCfg);

      const matterCfg: MatterPhysicsConfig = {
        title: "斜面滑块受力分析",
        preset: "inclined-plane",
        angleDeg: 30,
        friction: 0.12,
        gravity: 1.0,
      };
      const matterFence = serializeStemCanvasBlock("matter", matterCfg);
      expect(matterFence.startsWith("```matter\n")).toBe(true);
      expect(matterFence.endsWith("\n```")).toBe(true);
      const parsedMatter = JSON.parse(
        matterFence.replace(/^```matter\n/, "").replace(/\n```$/, ""),
      ) as MatterPhysicsConfig;
      expect(parsedMatter).toEqual(matterCfg);
    });

    it("formats bilingual parameter summaries for all three disciplines", () => {
      const mafsZh = formatStemParameterSummary(
        "mafs",
        {
          title: "二次函数",
          functions: [{ expr: "x^2 - 1", label: "y = x^2 - 1" }],
          viewBox: { x: [-4, 4], y: [-2, 6] },
        },
        "zh-CN",
        { mafsPoint: { x: 2, y: 3, firstY: 3 } },
      );
      expect(mafsZh).toContain("函数画板参数摘要");
      expect(mafsZh).toContain("y = x^2 - 1");
      expect(mafsZh).toContain("P(2.00, 3.00)");

      const jsxEn = formatStemParameterSummary(
        "jsxgraph",
        { title: "Circle Tangent", preset: "circle-tangent", axis: true, grid: false },
        "en",
        { geometryPoints: [{ name: "O", x: 0, y: 0 }, { name: "T", x: 1.5, y: 2 }] },
      );
      expect(jsxEn).toContain("Geometry Lab Summary");
      expect(jsxEn).toContain("Circle & Tangent Line");
      expect(jsxEn).toContain("T(1.50, 2.00)");

      const matterEn = formatStemParameterSummary(
        "matter",
        { title: "Ramp Lab", preset: "inclined-plane", angleDeg: 32, friction: 0.14, gravity: 1.2 },
        "en",
        { physicsTelemetry: { speed: 3.45, x: 220, y: 180 } },
      );
      expect(matterEn).toContain("Physics Lab Summary");
      expect(matterEn).toContain("32^\\circ");
      expect(matterEn).toContain("0.14");
      expect(matterEn).toContain("3.45");
    });
  });

  describe("Cursor-Position Text & Block Insertion", () => {
    it("inserts inline formula at middle cursor position with natural spacing and accurate offset", () => {
      const source = "由勾股定理可得结论成立。";
      const cursorAt = "由勾股定理可得".length; // 7
      const formula = "$a^2 + b^2 = c^2$";

      const result = insertTextAtCursor(source, formula, cursorAt, cursorAt, {
        padInlineSpace: true,
      });

      expect(result.nextValue).toBe("由勾股定理可得 $a^2 + b^2 = c^2$ 结论成立。");
      // Cursor lands right after the inserted formula (before the trailing space)
      expect(result.nextValue.slice(0, result.nextCursor)).toBe("由勾股定理可得 $a^2 + b^2 = c^2$");
    });

    it("replaces selected text range cleanly when selectionEnd > selectionStart", () => {
      const source = "解得 x = [待填] ，满足条件。";
      const start = source.indexOf("[待填]");
      const end = start + "[待填]".length;

      const result = insertTextAtCursor(source, "$\\frac{1}{2}$", start, end, {
        padInlineSpace: true,
      });

      expect(result.nextValue).toBe("解得 x = $\\frac{1}{2}$ ，满足条件。");
      expect(result.nextValue.slice(0, result.nextCursor)).toBe("解得 x = $\\frac{1}{2}$");
    });

    it("handles start, end, empty source, and reversed/out-of-bounds selection safely", () => {
      const emptyRes = insertTextAtCursor("", "$x^2$", 0, 0, { padInlineSpace: true });
      expect(emptyRes.nextValue).toBe("$x^2$");
      expect(emptyRes.nextCursor).toBe("$x^2$".length);

      const clampedRes = insertTextAtCursor("abc", "$y$", 99, -5);
      expect(clampedRes.nextValue).toBe("$y$");
      expect(clampedRes.nextCursor).toBe("$y$".length);
    });

    it("inserts fenced STEM canvas block with clean blank-line separation in the middle of prose", () => {
      const source = "函数图像如下所示：\n由此可得最小值为 -2。";
      const cursorAt = "函数图像如下所示：".length;
      const block = serializeStemCanvasBlock("mafs", {
        functions: [{ expr: "0.5*x^2 - 2" }],
      });

      const result = insertTextAtCursor(source, block, cursorAt, cursorAt, { block: true });
      expect(result.nextValue).toContain(`函数图像如下所示：\n\n${block}\n\n由此可得最小值为 -2。`);
      expect(result.nextValue.slice(0, result.nextCursor)).toBe(`函数图像如下所示：\n\n${block}`);
    });
  });

  describe("Mafs Safe Expression Whitelist Validation", () => {
    it("accepts valid algebraic, trigonometric, and logarithmic expressions", () => {
      for (const expr of [
        "0.5*x^2 - 2",
        "a * sin(x) + cos(2*x)",
        "y = sqrt(x) + pi/2",
        "f(x) = exp(-x^2) + ln(x)",
        "abs(x - 1) / 2",
      ]) {
        expect(validateMafsExpression(expr, "zh-CN").valid).toBe(true);
      }
    });

    it("rejects empty expressions, unbalanced parentheses, and unsafe or unknown identifiers", () => {
      expect(validateMafsExpression("   ", "zh-CN").valid).toBe(false);
      expect(validateMafsExpression("sin(x", "en").valid).toBe(false);
      expect(validateMafsExpression("window.alert(1)", "zh-CN").valid).toBe(false);
      expect(validateMafsExpression("process.exit(1)", "en").valid).toBe(false);
      expect(validateMafsExpression("eval(x)", "en").valid).toBe(false);
      expect(validateMafsExpression("constructor(1)", "zh-CN").valid).toBe(false);
      expect(validateMafsExpression("foo(x) + 1", "zh-CN").valid).toBe(false);
    });
  });

  describe("Locale Propagation & Graded Read-Only Display Helpers", () => {
    it("normalizes locale values to 'zh-CN' or 'en'", () => {
      expect(normalizeMathFormulaLocale("en")).toBe("en");
      expect(normalizeMathFormulaLocale("zh-CN")).toBe("zh-CN");
      expect(normalizeMathFormulaLocale(undefined)).toBe("zh-CN");
    });

    it("resolves graded read-only display for filled and empty answers in both languages", () => {
      const filled = resolveGradedReadOnlyDisplay("由 $\\ce{2H2 + O2 -> 2H2O}$ 可知", "zh-CN");
      expect(filled.isEmpty).toBe(false);
      expect(filled.content).toContain("\\ce{2H2 + O2 -> 2H2O}");

      const emptyZh = resolveGradedReadOnlyDisplay("   ", "zh-CN");
      expect(emptyZh.isEmpty).toBe(true);
      expect(emptyZh.emptyLabel).toBe("未作答");

      const emptyEn = resolveGradedReadOnlyDisplay(null, "en");
      expect(emptyEn.isEmpty).toBe(true);
      expect(emptyEn.emptyLabel).toBe("No response submitted");
    });
  });

  describe("Lazy-Loading, Locale Forwarding & Canvas Lifecycle Guards", () => {
    it("lazy-loads StemWorkbenchDrawer, passes locale to LazyMathFormulaInput, and renders graded answers with RichContentRenderer", () => {
      const panelSrc = readFileSync(
        path.resolve(process.cwd(), "src/client/components/student/StudentAssignmentsPanel.tsx"),
        "utf-8",
      );

      expect(panelSrc).toContain('lazy(() => import("../stem/StemWorkbenchDrawer"))');
      expect(panelSrc).not.toMatch(/import\s+.*StemWorkbenchDrawer.*from\s+["']/);

      const formulaInvocations = panelSrc.match(/<LazyMathFormulaInput[\s\S]*?\/>/g) ?? [];
      expect(formulaInvocations.length).toBeGreaterThanOrEqual(2);
      for (const invocation of formulaInvocations) {
        expect(invocation).toContain("locale={normalizedLocale}");
      }

      expect(panelSrc).toContain("resolveGradedReadOnlyDisplay");
      expect(panelSrc).toContain("insertTextAtCursor");
    });

    it("enforces JSXGraph freeBoard and Matter.js engine/world cleanup on unmount", () => {
      const jsxSrc = readFileSync(
        path.resolve(process.cwd(), "src/client/components/stem/JsxGraphGeometryCanvas.tsx"),
        "utf-8",
      );
      expect(jsxSrc).toContain("JXG.JSXGraph.initBoard");
      expect(jsxSrc).toContain("freeBoard(board)");

      const matterSrc = readFileSync(
        path.resolve(process.cwd(), "src/client/components/stem/MatterPhysicsCanvas.tsx"),
        "utf-8",
      );
      expect(matterSrc).toContain("cancelAnimationFrame(rafId)");
      expect(matterSrc).toContain("World.clear");
      expect(matterSrc).toContain("Engine.clear");
    });
  });
});
