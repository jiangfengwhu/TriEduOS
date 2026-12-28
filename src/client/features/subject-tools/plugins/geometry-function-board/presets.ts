import type { GeometryFunctionBoardState, GeometryPresetId } from "../../types";

export interface GeometryPresetSpec {
  id: GeometryPresetId;
  labelZh: string;
  descriptionZh: string;
  buildState: () => GeometryFunctionBoardState;
}

export const GEOMETRY_BOARD_PRESETS: readonly GeometryPresetSpec[] = [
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
  {
    id: "pythagorean",
    labelZh: "勾股定理",
    descriptionZh: "经典 3-4-5 直角三角形与边长实时标注演示",
    buildState: () => ({
      presetId: "pythagorean",
      viewport: { xMin: -2, xMax: 8, yMin: -2, yMax: 6 },
      functions: [],
      parameters: [
        { name: "k", value: 1, min: 0.5, max: 1.5, step: 0.25 },
      ],
      shapes: [
        {
          id: "tri-pyth",
          type: "polygon",
          label: "Rt△ABC",
          showLengths: true,
          points: [
            { x: 0, y: 0, label: "C(0,0)" },
            { x: 4, y: 0, label: "B(4,0)" },
            { x: 0, y: 3, label: "A(0,3)" },
          ],
        },
      ],
    }),
  },
  {
    id: "inscribed-angle",
    labelZh: "圆周角探究",
    descriptionZh: "同弧所对的圆心角与圆周角几何构型示例",
    buildState: () => ({
      presetId: "inscribed-angle",
      viewport: { xMin: -6, xMax: 6, yMin: -5, yMax: 5 },
      functions: [],
      parameters: [],
      shapes: [
        { id: "cir-o", type: "circle", cx: 0, cy: 0, r: 4, label: "⊙O (r=4)" },
        { id: "pt-o", type: "point", x: 0, y: 0, label: "O" },
        { id: "pt-a", type: "point", x: -3.2, y: -2.4, label: "A" },
        { id: "pt-b", type: "point", x: 3.2, y: -2.4, label: "B" },
        { id: "pt-p", type: "point", x: 0, y: 4, label: "P" },
        { id: "seg-oa", type: "segment", x1: 0, y1: 0, x2: -3.2, y2: -2.4, showLength: true },
        { id: "seg-ob", type: "segment", x1: 0, y1: 0, x2: 3.2, y2: -2.4, showLength: true },
        { id: "seg-pa", type: "segment", x1: 0, y1: 4, x2: -3.2, y2: -2.4, showLength: true },
        { id: "seg-pb", type: "segment", x1: 0, y1: 4, x2: 3.2, y2: -2.4, showLength: true },
      ],
    }),
  },
];

export function getGeometryPresetState(id: GeometryPresetId): GeometryFunctionBoardState {
  const found = GEOMETRY_BOARD_PRESETS.find((p) => p.id === id);
  return found ? found.buildState() : GEOMETRY_BOARD_PRESETS[0].buildState();
}
