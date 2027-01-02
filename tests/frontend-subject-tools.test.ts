import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SchoolClassSummary } from "@shared/types";
import { SandboxProvider } from "@/context/SandboxContext";
import { ThemeProvider } from "@/theme/context";
import {
  BUILTIN_SUBJECT_TOOL_IDS,
  createDefaultCircuitLabState,
  createDefaultGeometryBoardState,
  createDefaultPeriodicTableState,
  deserializeCircuitLabState,
  deserializeGeometryBoardState,
  deserializePeriodicTableState,
  extractSubjectToolBlocks,
  filterSubjectToolSlashCommands,
  getSubjectToolPlugin,
  listSubjectToolPlugins,
  normalizeSubjectTag,
  parseSubjectToolBlocks,
  partitionSubjectToolPluginsBySubject,
  registerSubjectToolPlugin,
  removeSubjectToolBlockAt,
  replaceSubjectToolBlockAt,
  serializeSubjectToolBlock,
  stripSubjectToolBlocksForSpeech,
  SubjectToolContentRenderer,
  SubjectToolHost,
  unregisterSubjectToolPlugin,
  type SubjectToolPlugin,
} from "@/features/subject-tools";
import { PERIODIC_ELEMENTS } from "@/features/subject-tools/plugins/periodic-table/elements-data";
import PeriodicTablePlugin from "@/features/subject-tools/plugins/periodic-table/PeriodicTablePlugin";
import {
  compileGraphExpression,
  computeNiceStep,
} from "@/features/subject-tools/plugins/shared/math-expression-core";
import { GEOMETRY_BOARD_PRESETS } from "@/features/subject-tools/plugins/geometry-function-board/presets";
import GeometryFunctionBoardPlugin from "@/features/subject-tools/plugins/geometry-function-board/GeometryFunctionBoardPlugin";
import { solveCircuitState } from "@/features/subject-tools/plugins/circuit-lab/circuit-engine";
import CircuitLabPlugin from "@/features/subject-tools/plugins/circuit-lab/CircuitLabPlugin";
import { TeacherClassroomToolkit } from "@/features/teacher/TeacherClassroomToolkit";

const ROOT = resolve(process.cwd());
const SUBJECT_TOOLS_DIR = resolve(ROOT, "src/client/features/subject-tools");

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

describe("可扩展学科互动教具插件系统（第一阶段）", () => {
  describe("1. 插件注册表、学科归一化与开放扩展能力", () => {
    it("内置首批三大插件元数据完整，且全部按需懒加载不静态引入插件实现", () => {
      expect(BUILTIN_SUBJECT_TOOL_IDS).toEqual([
        "periodic-table",
        "math-function-grapher",
        "geometry-function-board",
        "circuit-lab",
        "physics-mechanics-lab",
        "physics-optics-lab",
        "chemistry-solution-lab",
        "physics-em-thermo-lab",
        "biology-lab",
        "geography-astronomy-lab",
      ]);

      for (const id of BUILTIN_SUBJECT_TOOL_IDS) {
        const plugin = getSubjectToolPlugin(id);
        expect(plugin, `缺少内置插件 ${id}`).toBeDefined();
        expect(plugin?.name.length).toBeGreaterThan(0);
        expect(plugin?.description.length).toBeGreaterThan(0);
        expect(plugin?.subjects.length).toBeGreaterThan(0);
        expect(plugin?.roles).toContain("teacher");
        expect(plugin?.roles).toContain("student");
        expect(typeof plugin?.lazyLoader).toBe("function");
      }

      const registrySrc = readFileSync(resolve(SUBJECT_TOOLS_DIR, "registry.ts"), "utf8");
      const indexSrc = readFileSync(resolve(SUBJECT_TOOLS_DIR, "index.ts"), "utf8");
      expect(registrySrc).toContain('import("./plugins/periodic-table/PeriodicTablePlugin")');
      expect(registrySrc).toContain(
        'import("./plugins/function-grapher/FunctionGrapherPlugin")',
      );
      expect(registrySrc).toContain(
        'import("./plugins/geometry-function-board/GeometryFunctionBoardPlugin")',
      );
      expect(registrySrc).toContain('import("./plugins/circuit-lab/CircuitLabPlugin")');
      expect(registrySrc).toContain(
        'import("./plugins/physics-mechanics-lab/PhysicsMechanicsLabPlugin")',
      );
      expect(registrySrc).toContain(
        'import("./plugins/physics-optics-lab/PhysicsOpticsLabPlugin")',
      );
      expect(registrySrc).toContain(
        'import("./plugins/chemistry-solution-lab/ChemistrySolutionLabPlugin")',
      );
      expect(registrySrc).not.toMatch(/from\s+["']\.\/plugins\//);
      expect(indexSrc).not.toMatch(/from\s+["']\.\/plugins\//);
    });

    it("学科标签归一化与按当前班级学科自动置顶/折叠分组准确", () => {
      expect(normalizeSubjectTag("九年级化学")).toBe("chemistry");
      expect(normalizeSubjectTag("高中数学")).toBe("math");
      expect(normalizeSubjectTag("初中物理")).toBe("physics");
      expect(normalizeSubjectTag("Physics")).toBe("physics");
      expect(normalizeSubjectTag("未知学科")).toBeNull();

      const chemPartition = partitionSubjectToolPluginsBySubject("九年级化学", "teacher");
      expect(chemPartition.normalizedSubject).toBe("chemistry");
      expect(chemPartition.matched.map((p) => p.id)).toEqual([
        "periodic-table",
        "chemistry-solution-lab",
      ]);
      expect(chemPartition.others.map((p) => p.id)).toEqual([
        "math-function-grapher",
        "geometry-function-board",
        "circuit-lab",
        "physics-mechanics-lab",
        "physics-optics-lab",
        "physics-em-thermo-lab",
        "biology-lab",
        "geography-astronomy-lab",
      ]);

      const mathOrdered = listSubjectToolPlugins({ role: "teacher", subject: "数学" });
      expect(mathOrdered.slice(0, 2).map((p) => p.id)).toEqual([
        "math-function-grapher",
        "geometry-function-board",
      ]);

      const slashMatched = filterSubjectToolSlashCommands("电路", "数学", "teacher");
      expect(slashMatched.map((p) => p.id)).toEqual(["circuit-lab"]);
    });

    it("支持通过 registerSubjectToolPlugin 零侵入注册扩展新学科插件", () => {
      const customPlugin: SubjectToolPlugin<{ zoom: number }> = {
        id: "geo-atlas-demo",
        name: "地理等高线演示台",
        description: "用于验证插件基座零侵入扩展能力的测试插件",
        subjects: ["geography"],
        roles: ["teacher", "student"],
        icon: () => null,
        keywords: ["地理", "等高线"],
        createDefaultState: () => ({ zoom: 1 }),
        deserializeState: () => ({ zoom: 1 }),
        serializeState: (s) => JSON.stringify(s),
        lazyLoader: async () => ({ default: () => null }),
      };

      registerSubjectToolPlugin(customPlugin);
      try {
        expect(getSubjectToolPlugin("geo-atlas-demo")?.name).toBe("地理等高线演示台");
        const geoPart = partitionSubjectToolPluginsBySubject("地理", "teacher");
        expect(geoPart.matched.map((p) => p.id)).toEqual([
          "geography-astronomy-lab",
          "geo-atlas-demo",
        ]);
      } finally {
        unregisterSubjectToolPlugin("geo-atlas-demo");
      }
      expect(getSubjectToolPlugin("geo-atlas-demo")).toBeUndefined();
    });
  });

  describe("2. 合规安全与设计系统零红线静态门禁", () => {
    it("subject-tools 全部源码禁用 eval / new Function，且零红线样式违规", () => {
      const files = collectTsFiles(SUBJECT_TOOLS_DIR);
      expect(files.length).toBeGreaterThanOrEqual(10);

      const forbidden = [
        { name: "eval(", re: /\beval\s*\(/ },
        { name: "new Function", re: /\bnew\s+Function\s*\(/ },
        { name: "fixed inset-0", re: /\bfixed\s+inset-0\b/ },
        { name: "slate-*", re: /\b(?:bg|text|border|ring)-slate-\d+/ },
        { name: "transition-all", re: /\btransition-all\b/ },
        { name: "backdrop-blur", re: /\bbackdrop-blur/ },
        { name: "bg-white", re: /\bbg-white\b/ },
        { name: "bg-gradient-to-*", re: /\bbg-gradient-to-/ },
        { name: "animate-pulse", re: /\banimate-pulse\b/ },
      ];

      const violations: string[] = [];
      for (const file of files) {
        const src = readFileSync(file, "utf8");
        const rel = file.slice(ROOT.length + 1);
        for (const rule of forbidden) {
          if (rule.re.test(src)) {
            violations.push(`${rel} 命中禁止规则 [${rule.name}]`);
          }
        }
      }
      expect(violations).toEqual([]);
    });
  });

  describe("3. 首批三大内置插件核心功能与 initialState 容错反序列化", () => {
    it("化学元素周期表：完整 118 种元素数据、容错反序列化与指定高亮/选中渲染", () => {
      expect(PERIODIC_ELEMENTS).toHaveLength(118);
      for (let z = 1; z <= 118; z += 1) {
        const el = PERIODIC_ELEMENTS[z - 1];
        expect(el.atomicNumber).toBe(z);
        expect(el.symbol.length).toBeGreaterThan(0);
        expect(el.nameZh.length).toBeGreaterThan(0);
        expect(el.electronShells.length).toBeGreaterThan(0);
        expect(el.k12Notes.length).toBeGreaterThan(5);
      }

      const fallback = deserializePeriodicTableState("invalid-json{{{");
      expect(fallback).toEqual(createDefaultPeriodicTableState());

      const hydrated = deserializePeriodicTableState({
        highlightedElements: ["Fe", 29, "Fe", ""],
        selectedElement: "Cu",
        categoryFilter: "transition-metal",
        searchQuery: "铜",
      });
      expect(hydrated.highlightedElements).toEqual(["Fe", "29"]);
      expect(hydrated.selectedElement).toBe("Cu");
      expect(hydrated.categoryFilter).toBe("transition-metal");

      const html = renderToStaticMarkup(
        React.createElement(PeriodicTablePlugin, {
          theme: "light",
          subject: "化学",
          mode: "interactive",
          initialState: {
            highlightedElements: ["Fe", "Cu"],
            selectedElement: "Fe",
          },
        }),
      );
      expect(html).toContain('data-testid="periodic-table-plugin"');
      expect(html).toContain('data-testid="pt-element-Fe"');
      expect(html).toContain('data-testid="pt-element-Og"');
      expect(html).toContain("Iron");
      expect(html).toContain("Fe₃O₄");
      expect(html).toContain("已高亮 2 种");
    });

    it("几何与函数动态画板：安全表达式求值器、K12 预设、状态容错反序列化与 SVG 渲染", () => {
      const quad = compileGraphExpression("a*x^2 + b*x + c");
      expect(quad.ok).toBe(true);
      if (quad.ok) {
        expect(quad.evaluate({ x: 2, a: 1, b: -2, c: -1 })).toBe(-1);
        expect(quad.evaluate({ x: 3, a: 1, b: -2, c: -1 })).toBe(2);
      }

      const trig = compileGraphExpression("2sin(x) + cos(0)");
      expect(trig.ok).toBe(true);
      if (trig.ok) {
        expect(trig.evaluate({ x: Math.PI / 2 })).toBeCloseTo(3, 5);
      }

      // 共享内核统一能力：Unicode 符号规范化（π / √ / ²）、tan 极点防护与拼写纠错
      const unicodeExpr = compileGraphExpression("√x + sin(π/2) + x²");
      expect(unicodeExpr.ok).toBe(true);
      if (unicodeExpr.ok) {
        expect(unicodeExpr.evaluate({ x: 4 })).toBeCloseTo(2 + 1 + 16, 5);
      }

      const tanExpr = compileGraphExpression("tan(x)");
      expect(tanExpr.ok).toBe(true);
      if (tanExpr.ok) {
        expect(Number.isNaN(tanExpr.evaluate({ x: Math.PI / 2 }))).toBe(true);
      }

      const typoExpr = compileGraphExpression("sinn(x)");
      expect(typoExpr.ok).toBe(false);
      if (!typoExpr.ok) {
        expect(typoExpr.error).toContain("sin");
      }

      // 除零返回 NaN 而不抛错
      const divZero = compileGraphExpression("1 / x");
      expect(divZero.ok).toBe(true);
      if (divZero.ok) {
        expect(Number.isNaN(divZero.evaluate({ x: 0 }))).toBe(true);
      }

      // 恶意注入或非法字符被拒绝
      const malicious = compileGraphExpression("alert(1); window.location");
      expect(malicious.ok).toBe(false);

      // 坐标轴刻度步长计算（1 / 2 / 5 × 10^k）
      expect(computeNiceStep(10)).toBe(1);
      expect(computeNiceStep(20)).toBe(2);
      expect(computeNiceStep(40)).toBe(5);
      expect(computeNiceStep(80)).toBe(10);
      expect(computeNiceStep(0.08)).toBeCloseTo(0.01, 10);
      expect(computeNiceStep(0)).toBe(1e-6);

      expect(GEOMETRY_BOARD_PRESETS.map((p) => p.id)).toEqual([
        "circumcircle",
        "incircle",
        "inscribed-angle",
        "pythagorean",
        "quadratic",
        "linear",
        "trigonometric",
      ]);

      const badBoard = deserializeGeometryBoardState({
        viewport: { xMin: "nan", xMax: -100 },
        parameters: [{ name: "badName", value: 1 }],
      });
      expect(badBoard.viewport.xMax).toBeGreaterThan(badBoard.viewport.xMin);
      expect(badBoard.parameters).toEqual([]);

      const defBoard = createDefaultGeometryBoardState();
      const html = renderToStaticMarkup(
        React.createElement(GeometryFunctionBoardPlugin, {
          theme: "dark",
          subject: "数学",
          mode: "interactive",
          initialState: defBoard,
        }),
      );
      expect(html).toContain('data-testid="geometry-function-board-plugin"');
      expect(html).toContain('data-testid="geo-svg-canvas"');
      expect(html).toContain('data-testid="geo-param-a"');
      expect(html).toContain("勾股定理");
      expect(html).toContain("圆周角探究");
    });

    it("物理电路实验台：串联/并联/欧姆定律/混联实时求解、断路与短路告警及 SVG 渲染", () => {
      // 串联电路：9V / (6Ω + 6Ω) = 0.75A
      const seriesState = createDefaultCircuitLabState("series");
      const seriesRes = solveCircuitState(seriesState);
      expect(seriesRes.isOpenCircuit).toBe(false);
      expect(seriesRes.isShortCircuit).toBe(false);
      expect(seriesRes.equivalentResistanceOhm).toBeCloseTo(12, 5);
      expect(seriesRes.totalCurrentA).toBeCloseTo(0.75, 5);
      expect(seriesRes.readings[1]?.brightnessPct).toBeGreaterThan(0);

      // 断开开关 -> 电流为 0
      const openRes = solveCircuitState({ ...seriesState, mainSwitchClosed: false });
      expect(openRes.isOpenCircuit).toBe(true);
      expect(openRes.totalCurrentA).toBe(0);

      // 并联电路：9V, R1=12Ω (0.75A), L1=8Ω (1.125A) -> 总电流 1.875A
      const parallelState = createDefaultCircuitLabState("parallel");
      const parallelRes = solveCircuitState(parallelState);
      expect(parallelRes.totalCurrentA).toBeCloseTo(9 / 12 + 9 / 8, 5);

      // 欧姆定律：6V / (10Ω + 5Ω) = 0.4A
      const ohmState = createDefaultCircuitLabState("ohms-law");
      const ohmRes = solveCircuitState(ohmState);
      expect(ohmRes.totalCurrentA).toBeCloseTo(0.4, 5);

      // 混联电路：9V, R1=6Ω + (12Ω // 12Ω = 6Ω) = 12Ω -> 总电流 0.75A
      const mixedState = createDefaultCircuitLabState("mixed");
      const mixedRes = solveCircuitState(mixedState);
      expect(mixedRes.equivalentResistanceOhm).toBeCloseTo(12, 5);
      expect(mixedRes.totalCurrentA).toBeCloseTo(0.75, 5);

      // 阻值归零 -> 触发短路告警
      const shortState = deserializeCircuitLabState({
        presetId: "series",
        voltageV: 12,
        mainSwitchClosed: true,
        components: [
          { id: "r1", resistanceOhm: 0 },
          { id: "l1", resistanceOhm: 0 },
        ],
      });
      const shortRes = solveCircuitState(shortState);
      expect(shortRes.isShortCircuit).toBe(true);
      expect(shortRes.shortCircuitReason).toContain("短路");

      const html = renderToStaticMarkup(
        React.createElement(CircuitLabPlugin, {
          theme: "light",
          subject: "物理",
          mode: "interactive",
          initialState: shortState,
        }),
      );
      expect(html).toContain('data-testid="circuit-lab-plugin"');
      expect(html).toContain('data-testid="circuit-short-alert"');
      expect(html).toContain("短路");
    });
  });

  describe("4. 活页块编解码、通用宿主组件与工具箱/活页视图集成", () => {
    it("活页 subject-tool 围栏块支持完整序列化、解析、原位更新、移除与朗读文本剥离", () => {
      const fence = serializeSubjectToolBlock({
        toolId: "periodic-table",
        title: "元素周期表探究",
        state: { highlightedElements: ["Na", "Cl"], selectedElement: "Cl" },
      });
      const doc = `请观察钠与氯的位置关系：\n\n${fence}\n\n思考：二者如何形成离子键？`;

      const segments = parseSubjectToolBlocks(doc);
      expect(segments.map((s) => s.type)).toEqual(["text", "tool", "text"]);

      const matches = extractSubjectToolBlocks(doc);
      expect(matches).toHaveLength(1);
      expect(matches[0].block.toolId).toBe("periodic-table");
      expect(matches[0].block.state.selectedElement).toBe("Cl");

      const updatedDoc = replaceSubjectToolBlockAt(doc, matches[0], {
        highlightedElements: ["K", "Br"],
        selectedElement: "K",
      });
      const updatedMatches = extractSubjectToolBlocks(updatedDoc);
      expect(updatedMatches[0].block.state.selectedElement).toBe("K");

      const speechText = stripSubjectToolBlocksForSpeech(updatedDoc);
      expect(speechText).toContain("【互动教具：元素周期表探究】");
      expect(speechText).not.toContain("```subject-tool");

      const removedDoc = removeSubjectToolBlockAt(updatedDoc, updatedMatches[0]);
      expect(extractSubjectToolBlocks(removedDoc)).toHaveLength(0);
      expect(removedDoc).toContain("请观察钠与氯的位置关系");
      expect(removedDoc).toContain("思考：二者如何形成离子键？");
    });

    it("SubjectToolHost 支持未知插件降级提示、主题注入与 onOpenInWorkbench 回调预留", () => {
      const missingHtml = renderToStaticMarkup(
        React.createElement(SubjectToolHost, {
          toolId: "unknown-tool-xyz",
          mode: "embedded",
        }),
      );
      expect(missingHtml).toContain('data-testid="subject-tool-missing-unknown-tool-xyz"');
      expect(missingHtml).toContain("未找到学科教具插件");

      const onOpen = vi.fn();
      const hostHtml = renderToStaticMarkup(
        React.createElement(
          ThemeProvider,
          {
            children: React.createElement(SubjectToolHost, {
              toolId: "circuit-lab",
              subject: "物理",
              mode: "embedded",
              onOpenInWorkbench: onOpen,
            }),
          },
        ),
      );
      expect(hostHtml).toContain('data-testid="subject-tool-host-circuit-lab"');
      expect(hostHtml).toContain('data-testid="subject-tool-open-workbench-circuit-lab"');
      expect(hostHtml).toContain("在工作台打开");
    });

    it("教师课堂工具箱按当前选中班级学科自动置顶对应教具并折叠归类其他学科教具", () => {
      const mockClasses: SchoolClassSummary[] = [
        {
          id: "cls_chem_9",
          stage: "middle",
          className: "九年级（2）班",
          classNameEn: "Grade 9 Class 2",
          gradeLevel: 9,
          subject: "化学",
          academicYear: "2026-2027",
          studentCount: 36,
        },
      ];

      const html = renderToStaticMarkup(
        React.createElement(SandboxProvider, {
          isSandbox: true,
          onUpgradeToAuth: () => {},
          children: React.createElement(TeacherClassroomToolkit, {
            classes: mockClasses,
            selectedClassId: "cls_chem_9",
            onSelectClassId: () => {},
            compact: true,
          }),
        }),
      );

      expect(html).toContain('data-testid="toolkit-subject-tools-section"');
      expect(html).toContain('data-testid="toolkit-subject-tool-periodic-table"');
      expect(html).not.toContain('data-testid="toolkit-external-tools-section"');
      expect(html).not.toContain("geogebra.org");
      expect(html).not.toContain("desmos.com");
      expect(html).not.toContain("phet.colorado.edu");
      expect(html).not.toContain("ptable.com");
    });

    it("SubjectToolContentRenderer 按需懒加载只读兼容，并停止教案与作业新建自研教具入口", () => {
      const fence = serializeSubjectToolBlock({
        toolId: "geometry-function-board",
        state: createDefaultGeometryBoardState() as unknown as Record<string, unknown>,
      });
      const readonlyHtml = renderToStaticMarkup(
        React.createElement(SubjectToolContentRenderer, {
          content: `题干说明\n\n${fence}`,
          subject: "数学",
          mode: "readonly",
        }),
      );
      expect(readonlyHtml).toContain("题干说明");
      expect(readonlyHtml).toContain('data-testid="subject-tool-host-loading-geometry-function-board"');

      const studentViewSrc = readFileSync(
        resolve(ROOT, "src/client/features/student/StudentAssignmentsView.tsx"),
        "utf8",
      );
      expect(studentViewSrc).toContain("SubjectToolContentRenderer");
      expect(studentViewSrc).toContain('mode={isEditable ? "interactive" : "readonly"}');

      const lessonEditorSrc = readFileSync(
        resolve(ROOT, "src/client/features/teacher/LessonInlineEditor.tsx"),
        "utf8",
      );
      expect(lessonEditorSrc).not.toContain("filterSubjectToolSlashCommands");
      expect(lessonEditorSrc).toContain("SubjectToolContentRenderer");

      const teacherAsgSrc = readFileSync(
        resolve(ROOT, "src/client/features/teacher/TeacherAssignmentsView.tsx"),
        "utf8",
      );
      expect(teacherAsgSrc).not.toContain("assignment-insert-subject-tool-btn");
      expect(teacherAsgSrc).toContain("SubjectToolContentRenderer");
    });
  });
});
