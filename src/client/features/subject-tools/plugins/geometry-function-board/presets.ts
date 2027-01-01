import type { GeometryFunctionBoardState, GeometryPresetId } from "../../types";
import {
  createCircumcirclePresetScene,
  createEllipseLocusPresetScene,
  createEulerLinePresetScene,
  createIncirclePresetScene,
  createInscribedAnglePresetScene,
  createPythagoreanPresetScene,
  createVectorParallelogramPresetScene,
} from "./geometry-engine";

export interface GeometryPresetSpec {
  id: GeometryPresetId;
  labelZh: string;
  descriptionZh: string;
  buildState: () => GeometryFunctionBoardState;
}

export const GEOMETRY_BOARD_PRESETS: readonly GeometryPresetSpec[] = [
  {
    id: "circumcircle",
    labelZh: "三角形外接圆（外心）",
    descriptionZh: "拖动顶点 A/B/C，观察三条垂直平分线始终交于外心 O 与外接圆动态联动",
    buildState: () => ({
      presetId: "circumcircle",
      viewport: { xMin: -7, xMax: 7, yMin: -5, yMax: 5.5 },
      functions: [],
      parameters: [],
      shapes: [],
      dynamicScene: createCircumcirclePresetScene() as unknown as Record<string, unknown>,
    }),
  },
  {
    id: "incircle",
    labelZh: "三角形内切圆（内心）",
    descriptionZh: "拖动顶点 A/B/C，观察三条角平分线交于内心 I 与内切圆半径实时联动",
    buildState: () => ({
      presetId: "incircle",
      viewport: { xMin: -7, xMax: 7, yMin: -5, yMax: 5.5 },
      functions: [],
      parameters: [],
      shapes: [],
      dynamicScene: createIncirclePresetScene() as unknown as Record<string, unknown>,
    }),
  },
  {
    id: "inscribed-angle",
    labelZh: "圆周角探究",
    descriptionZh: "同弧所对的圆心角与圆周角实时测量（∠AOB = 2∠APB）",
    buildState: () => ({
      presetId: "inscribed-angle",
      viewport: { xMin: -6, xMax: 6, yMin: -5, yMax: 5 },
      functions: [],
      parameters: [],
      shapes: [],
      dynamicScene: createInscribedAnglePresetScene() as unknown as Record<string, unknown>,
    }),
  },
  {
    id: "pythagorean",
    labelZh: "勾股定理",
    descriptionZh: "经典 3-4-5 直角三角形动态拖拽与三边长度、面积实时度量",
    buildState: () => ({
      presetId: "pythagorean",
      viewport: { xMin: -2, xMax: 8, yMin: -2, yMax: 6 },
      functions: [],
      parameters: [],
      shapes: [],
      dynamicScene: createPythagoreanPresetScene() as unknown as Record<string, unknown>,
    }),
  },
  {
    id: "quadratic",
    labelZh: "二次函数",
    descriptionZh: "探究 y = ax² + bx + c 的开口方向、对称轴与顶点平移",
    buildState: () => ({
      presetId: "quadratic",
      viewport: { xMin: -8, xMax: 8, yMin: -6, yMax: 8 },
      functions: [
        {
          id: "fn-quad",
          expression: "a*x^2 + b*x + c",
          color: "ink-you",
          visible: true,
          label: "抛物线 f(x)",
        },
      ],
      parameters: [
        { name: "a", value: 1, min: -4, max: 4, step: 0.25 },
        { name: "b", value: -2, min: -6, max: 6, step: 0.5 },
        { name: "c", value: -1, min: -6, max: 6, step: 0.5 },
      ],
      shapes: [
        { id: "pt-v", type: "point", x: 1, y: -2, label: "顶点 V" },
      ],
    }),
  },
  {
    id: "linear",
    labelZh: "一次函数",
    descriptionZh: "观察斜率 k 与截距 b 对直线倾斜度与位置的影响",
    buildState: () => ({
      presetId: "linear",
      viewport: { xMin: -8, xMax: 8, yMin: -6, yMax: 6 },
      functions: [
        {
          id: "fn-lin-1",
          expression: "k*x + b",
          color: "ink-you",
          visible: true,
          label: "直线 y = kx + b",
        },
        {
          id: "fn-lin-2",
          expression: "-x + 2",
          color: "marker",
          visible: true,
          label: "参考线 y = -x + 2",
        },
      ],
      parameters: [
        { name: "k", value: 1.5, min: -4, max: 4, step: 0.25 },
        { name: "b", value: -1, min: -5, max: 5, step: 0.5 },
      ],
      shapes: [
        { id: "pt-intercept", type: "point", x: 0, y: -1, label: "截距 B" },
      ],
    }),
  },
  {
    id: "trigonometric",
    labelZh: "三角函数",
    descriptionZh: "动态演示振幅 a、角频率 b 与初相 c 对正弦波的影响",
    buildState: () => ({
      presetId: "trigonometric",
      viewport: { xMin: -7, xMax: 7, yMin: -4, yMax: 4 },
      functions: [
        {
          id: "fn-sin",
          expression: "a*sin(b*x + c)",
          color: "ink-you",
          visible: true,
          label: "正弦波",
        },
        {
          id: "fn-cos",
          expression: "a*cos(b*x)",
          color: "green",
          visible: true,
          label: "余弦波",
        },
      ],
      parameters: [
        { name: "a", value: 2, min: 0.5, max: 3.5, step: 0.25 },
        { name: "b", value: 1, min: 0.5, max: 3, step: 0.25 },
        { name: "c", value: 0, min: -3, max: 3, step: 0.25 },
      ],
      shapes: [],
    }),
  },
];

export function getGeometryPresetState(id: GeometryPresetId): GeometryFunctionBoardState {
  const found = GEOMETRY_BOARD_PRESETS.find((p) => p.id === id);
  return found ? found.buildState() : GEOMETRY_BOARD_PRESETS[0].buildState();
}

export type ExtendedGeometryPresetId = "euler-line" | "ellipse-locus" | "vector-parallelogram";

export interface ExtendedGeometryPresetSpec {
  id: ExtendedGeometryPresetId;
  labelZh: string;
  descriptionZh: string;
  buildState: () => GeometryFunctionBoardState;
}

/**
 * 进阶经典 K12 动态几何预设（保持 GEOMETRY_BOARD_PRESETS 原 7 项契约完全向后兼容）。
 */
export const EXTENDED_GEOMETRY_PRESETS: readonly ExtendedGeometryPresetSpec[] = [
  {
    id: "euler-line",
    labelZh: "欧拉线（重心/垂心/外心）",
    descriptionZh: "拖动顶点 A/B/C，探究三角形外心 O、重心 G、垂心 H 始终共线且 GH = 2·OG",
    buildState: () => ({
      presetId: "custom",
      viewport: { xMin: -7, xMax: 7, yMin: -5, yMax: 5.5 },
      functions: [],
      parameters: [],
      shapes: [],
      dynamicScene: createEulerLinePresetScene() as unknown as Record<string, unknown>,
    }),
  },
  {
    id: "ellipse-locus",
    labelZh: "椭圆定义与焦点轨迹",
    descriptionZh: "拖动动点 P 或焦点 F₁/F₂，动态观察 |PF₁| + |PF₂| = 2a 与准线联动",
    buildState: () => ({
      presetId: "custom",
      viewport: { xMin: -7, xMax: 7, yMin: -5, yMax: 5 },
      functions: [],
      parameters: [],
      shapes: [],
      dynamicScene: createEllipseLocusPresetScene() as unknown as Record<string, unknown>,
    }),
  },
  {
    id: "vector-parallelogram",
    labelZh: "向量平行四边形法则",
    descriptionZh: "拖动终点 A/B，实时验证向量和 u+v、向量差 u-v 与数量积 u·v",
    buildState: () => ({
      presetId: "custom",
      viewport: { xMin: -5, xMax: 8, yMin: -4, yMax: 6 },
      functions: [],
      parameters: [],
      shapes: [],
      dynamicScene: createVectorParallelogramPresetScene() as unknown as Record<string, unknown>,
    }),
  },
];
