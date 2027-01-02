import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  filterSubjectToolPluginsByTag,
  getSubjectToolPlugin,
  getSubjectToolShortName,
  listSubjectToolPlugins,
  resolveCanonicalSubjectToolId,
  SUBJECT_FILTER_TABS,
} from "../src/client/features/subject-tools/registry";
import {
  buildSubjectToolCommands,
  SUBJECT_TOOL_COMMAND_ALIASES,
} from "../src/client/features/subject-tools/command-palette";

const ROOT = resolve(__dirname, "..");

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

const EXPECTED_TEN_TOOL_IDS = [
  "math-function-grapher",
  "geometry-function-board",
  "circuit-lab",
  "physics-mechanics-lab",
  "physics-optics-lab",
  "physics-em-thermo-lab",
  "periodic-table",
  "chemistry-solution-lab",
  "biology-lab",
  "geography-astronomy-lab",
] as const;

describe("全学科 10 款互动教具前后端注册表与全站入口对齐", () => {
  it("前端 registry 精确注册全量 10 款教具并支持历史别名解析", () => {
    const plugins = listSubjectToolPlugins();
    const ids = plugins.map((p) => p.id);
    expect(plugins).toHaveLength(10);
    for (const expectedId of EXPECTED_TEN_TOOL_IDS) {
      expect(ids).toContain(expectedId);
    }

    // 别名兼容
    expect(resolveCanonicalSubjectToolId("function-grapher")).toBe("math-function-grapher");
    expect(resolveCanonicalSubjectToolId("function-plotter")).toBe("math-function-grapher");
    expect(getSubjectToolPlugin("function-grapher")?.id).toBe("math-function-grapher");
  });

  it("按 6 大筛选页签（全部/数学/物理/化学/生物/地理天文）正确分类 10 款教具", () => {
    expect(SUBJECT_FILTER_TABS.map((t) => t.key)).toEqual([
      "all",
      "math",
      "physics",
      "chemistry",
      "biology",
      "geography",
    ]);
    const allPlugins = listSubjectToolPlugins();
    expect(filterSubjectToolPluginsByTag(allPlugins, "all")).toHaveLength(10);
    expect(filterSubjectToolPluginsByTag(allPlugins, "math")).toHaveLength(2);
    expect(filterSubjectToolPluginsByTag(allPlugins, "physics")).toHaveLength(4);
    expect(filterSubjectToolPluginsByTag(allPlugins, "chemistry")).toHaveLength(2);
    expect(filterSubjectToolPluginsByTag(allPlugins, "biology")).toHaveLength(1);
    expect(filterSubjectToolPluginsByTag(allPlugins, "geography")).toHaveLength(1);
  });

  it("后端 subjecttool.go 注册了与前端完全一致的 10 款教具 ID", () => {
    const goSrc = readRepoFile("server/internal/subjecttool/subjecttool.go");
    for (const toolId of EXPECTED_TEN_TOOL_IDS) {
      expect(goSrc).toContain(`"${toolId}"`);
    }
    expect(goSrc).toContain("ResolveCanonicalToolID");
    expect(goSrc).toContain(`"function-grapher"`);
  });

  it("全局命令面板 buildSubjectToolCommands 为教师/学生/家长三端均注册全部 10 款教具与中英文检索别名", () => {
    const roles = ["teacher", "student", "parent"] as const;
    for (const role of roles) {
      const opened: string[] = [];
      const group = buildSubjectToolCommands({
        role,
        onOpenSubjectTool: (id) => opened.push(id),
      });
      expect(group.items).toHaveLength(10);
      for (const item of group.items) {
        item.onSelect();
      }
      expect(opened).toHaveLength(10);
      for (const expectedId of EXPECTED_TEN_TOOL_IDS) {
        expect(opened).toContain(expectedId);
      }
    }

    // 验证关键中英文对标别名（Desmos / GeoGebra / PhET / Ptable / 微积分 / 立体几何 / VSEPR / DNA / 等高线 等）
    const allKeywords = Object.values(SUBJECT_TOOL_COMMAND_ALIASES)
      .flat()
      .map((k) => k.toLowerCase());
    for (const required of [
      "desmos",
      "geogebra",
      "phet",
      "ptable",
      "微积分",
      "立体几何",
      "电路",
      "力学",
      "光学",
      "电磁",
      "热力学",
      "周期表",
      "化学配平",
      "vsepr",
      "显微镜",
      "遗传",
      "dna",
      "等高线",
      "时区",
    ]) {
      expect(allKeywords).toContain(required);
    }

    const onOpen = vi.fn();
    const studentMathGroup = buildSubjectToolCommands({
      role: "student",
      subject: "物理",
      onOpenSubjectTool: onOpen,
    });
    // 物理学科优先置顶物理教具
    expect(studentMathGroup.items[0]?.shortcut).toBe("物理");
  });

  it("教师与学生工作台接入统一全宽 SubjectToolWorkspaceModal（含错题本按需验算），家长首屏与工作台解除重型教具挂载", () => {
    const teacherToolkit = readRepoFile("src/client/features/teacher/TeacherClassroomToolkit.tsx");
    const teacherWorkbench = readRepoFile("src/client/features/workspaces/TeacherWorkbench.tsx");
    const studentDrawer = readRepoFile("src/client/features/student/StudentSubjectToolsDrawer.tsx");
    const studentOverview = readRepoFile("src/client/features/student/StudentOverviewView.tsx");
    const studentMistakes = readRepoFile("src/client/features/student/StudentMistakesView.tsx");
    const studentWorkbench = readRepoFile("src/client/features/workspaces/StudentWorkbench.tsx");
    const parentOverview = readRepoFile("src/client/features/parent/ParentOverviewView.tsx");
    const parentWorkbench = readRepoFile("src/client/features/workspaces/ParentWorkbench.tsx");
    const modalSrc = readRepoFile("src/client/features/subject-tools/SubjectToolWorkspaceModal.tsx");
    const agentCardSrc = readRepoFile("src/client/features/agent/AgentCardRegistry.tsx");

    expect(teacherToolkit).toContain("SubjectToolWorkspaceModal");
    expect(teacherToolkit).toContain("SUBJECT_FILTER_TABS");
    expect(teacherWorkbench).toContain("buildSubjectToolCommands");

    expect(studentDrawer).toContain("SUBJECT_FILTER_TABS");
    expect(studentOverview).toContain("student-overview-subject-tools-btn");
    expect(studentMistakes).toContain("matchMistakeSubjectTool");
    expect(studentMistakes).toContain("mistake-open-subject-tool-btn-");
    expect(studentMistakes).toContain("review-front-open-subject-tool");
    expect(studentWorkbench).toContain("LazySubjectToolWorkspaceModal");
    expect(studentWorkbench).toContain("buildSubjectToolCommands");
    expect(studentWorkbench).toContain("student-subject-tools");
    expect(studentWorkbench).toContain("onOpenSubjectTool={examLocked || focusMode ? undefined : handleOpenSubjectTool}");

    expect(parentOverview).not.toContain("parent-overview-subject-tools-btn");
    expect(parentOverview).not.toContain("parent-overview-ai-quota-badge");
    expect(parentWorkbench).not.toContain("LazySubjectToolWorkspaceModal");
    expect(parentWorkbench).not.toContain("parent-subject-tool-workspace-modal");
    expect(parentWorkbench).not.toContain("parent-subject-tools");

    expect(modalSrc).toContain('data-layout-mode="workspace"');
    expect(modalSrc).toContain("SUBJECT_FILTER_TABS");
    expect(modalSrc).toContain("getSubjectToolShortName");
    expect(modalSrc).not.toMatch(/bg-white|slate-\d|transition-all|backdrop-blur|target="_blank"|window\.open/);

    expect(agentCardSrc).toContain("resolveCanonicalSubjectToolId");
    expect(agentCardSrc).toContain("LazySubjectToolHost");
    expect(agentCardSrc).not.toContain("openSubjectToolWorkbench");
  });

  it("10 款内置学科教具均配置简洁、语义完整的切换栏短标题且保留完整 name 不变", () => {
    const expectedShortNames: Record<(typeof EXPECTED_TEN_TOOL_IDS)[number], string> = {
      "math-function-grapher": "函数绘图",
      "geometry-function-board": "2D/3D 几何",
      "periodic-table": "元素周期表",
      "circuit-lab": "交直流电路",
      "physics-mechanics-lab": "物理力学",
      "physics-optics-lab": "物理光波",
      "chemistry-solution-lab": "化学实验",
      "physics-em-thermo-lab": "电磁热力学",
      "biology-lab": "生物实验",
      "geography-astronomy-lab": "地理天文",
    };

    for (const id of EXPECTED_TEN_TOOL_IDS) {
      const plugin = getSubjectToolPlugin(id);
      expect(plugin).toBeDefined();
      expect(plugin!.shortName).toBe(expectedShortNames[id]);
      expect(getSubjectToolShortName(plugin!)).toBe(expectedShortNames[id]);
      expect(plugin!.name.length).toBeGreaterThanOrEqual(plugin!.shortName!.length);
    }

    // 自定义未配置 shortName 的插件自动回退到 name
    expect(getSubjectToolShortName({ name: "自定义实验与探究" })).toBe("自定义实验");
  });
});
