import { createElement } from "react";
import type { ShellCommandGroup } from "@/features/shell/types";
import { getSubjectTagLabel, listSubjectToolPlugins } from "./registry";
import type { BuiltinSubjectToolId, SubjectToolId, SubjectToolRole } from "./types";

/**
 * 全站 10 款原生学科教具的 `⌘K` 中英文常用别名映射，
 * 确保输入 Desmos / GeoGebra / PhET / Ptable 或任一学科关键词均可直达对应站内工作台。
 */
export const SUBJECT_TOOL_COMMAND_ALIASES: Readonly<Record<BuiltinSubjectToolId, readonly string[]>> = {
  "periodic-table": [
    "Ptable",
    "ptable",
    "元素周期表",
    "周期表",
    "化学元素表",
    "温度相态",
    "热力图",
    "电子轨道",
    "同位素",
    "化合物",
    "摩尔质量",
  ],
  "math-function-grapher": [
    "Desmos",
    "desmos",
    "function-grapher",
    "函数图像",
    "函数绘图",
    "微积分",
    "导数",
    "积分",
    "统计回归",
    "概率",
    "矩阵",
    "科学计算器",
  ],
  "geometry-function-board": [
    "GeoGebra",
    "geogebra",
    "ggb",
    "几何画板",
    "动态几何",
    "立体几何",
    "3D几何",
    "尺规作图",
    "圆锥曲线",
  ],
  "circuit-lab": [
    "PhET",
    "phet",
    "电路",
    "电路仿真",
    "交直流电路",
    "示波器",
    "RLC",
    "RC",
    "二极管",
    "自由搭电路",
    "物理仿真",
  ],
  "physics-mechanics-lab": [
    "PhET",
    "phet",
    "力学",
    "力学仿真",
    "斜面",
    "单摆",
    "抛体",
    "碰撞",
    "简谐振动",
    "万有引力",
    "流体",
    "物理仿真",
  ],
  "physics-optics-lab": [
    "PhET",
    "phet",
    "光学",
    "光波",
    "光学仿真",
    "透镜成像",
    "折射",
    "干涉",
    "衍射",
    "多普勒",
    "物理仿真",
  ],
  "chemistry-solution-lab": [
    "PhET",
    "phet",
    "化学仿真",
    "酸碱滴定",
    "溶液浓度",
    "化学配平",
    "配平",
    "化学计量",
    "VSEPR",
    "平衡电化学",
  ],
  "physics-em-thermo-lab": [
    "PhET",
    "phet",
    "电磁",
    "热力学",
    "静电场",
    "电磁感应",
    "法拉第",
    "洛伦兹力",
    "粒子偏转",
    "理想气体",
    "物理仿真",
  ],
  "biology-lab": [
    "生物",
    "生物实验",
    "显微镜",
    "细胞",
    "质壁分离",
    "遗传",
    "孟德尔",
    "DNA",
    "RNA",
    "密码子",
    "酶",
    "光合作用",
  ],
  "geography-astronomy-lab": [
    "地理",
    "天文",
    "地理天文",
    "自转",
    "公转",
    "太阳高度",
    "等高线",
    "地形剖面",
    "大气环流",
    "洋流",
    "板块",
    "时区",
  ],
};

export interface BuildSubjectToolCommandsOptions {
  role: SubjectToolRole;
  subject?: string | null;
  onOpenSubjectTool: (toolId: SubjectToolId) => void;
  groupId?: string;
  heading?: string;
}

/**
 * 构建三端（教师 / 学生 / 家长）全局命令面板（⌘K）的「内置学科工具与仿真实验」快捷命令分组，
 * 动态读取全部已注册的 10 款原生学科教具并附加中英文学科别名。
 */
export function buildSubjectToolCommands(
  options: BuildSubjectToolCommandsOptions,
): ShellCommandGroup {
  const plugins = listSubjectToolPlugins({
    role: options.role,
    subject: options.subject,
  });

  const defaultGroupId = `${options.role}-subject-tools`;
  const defaultHeading = "内置学科工具与仿真实验";

  return {
    id: options.groupId ?? defaultGroupId,
    heading: options.heading ?? defaultHeading,
    items: plugins.map((plugin) => {
      const Icon = plugin.icon;
      const primarySubjectLabel = plugin.subjects[0]
        ? getSubjectTagLabel(plugin.subjects[0])
        : "学科";
      const extraAliases =
        SUBJECT_TOOL_COMMAND_ALIASES[plugin.id as BuiltinSubjectToolId] ?? [];
      const keywords = Array.from(
        new Set([
          ...plugin.keywords,
          ...extraAliases,
          ...plugin.subjects.map((tag) => getSubjectTagLabel(tag)),
          "课堂工具箱",
          "学科工具",
          "学科教具",
          "教具",
          "实验室",
          "toolbox",
          "subject tool",
        ]),
      );

      return {
        id: `action-subject-tool-${plugin.id}`,
        label: plugin.name,
        description: plugin.description,
        keywords,
        icon: createElement(Icon, { className: "size-4" }),
        shortcut: primarySubjectLabel,
        onSelect: () => {
          options.onOpenSubjectTool(plugin.id);
        },
      };
    }),
  };
}
