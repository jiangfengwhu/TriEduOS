import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { BoardViewport } from "./types";

export interface Point2D {
  x: number;
  y: number;
}

export interface SvgScreenCtmLike {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
  inverse: () => SvgScreenCtmLike;
}

export interface SvgElementCoordinateSource {
  getScreenCTM?: () => SvgScreenCtmLike | null;
  getBoundingClientRect?: () => { left: number; top: number; width: number; height: number };
  createSVGPoint?: () => {
    x: number;
    y: number;
    matrixTransform: (matrix: SvgScreenCtmLike) => { x: number; y: number };
  };
}

/**
 * 将客户端指针坐标（clientX, clientY）通过 SVG getScreenCTM().inverse() 精确映射为 SVG 内部 viewBox 坐标。
 * - 自动消除 preserveAspectRatio="xMidYMid meet" 在固定高度容器内产生的左右/上下留白偏移；
 * - 若运行环境未提供 getScreenCTM() 或返回 null，则按 viewBox 比例留白对齐规则兜底换算。
 */
export function clientPointToSvgPoint(
  svg: SvgElementCoordinateSource | null,
  clientX: number,
  clientY: number,
  svgWidth?: number,
  svgHeight?: number,
): Point2D | null {
  if (!svg) return null;

  const ctm = typeof svg.getScreenCTM === "function" ? svg.getScreenCTM() : null;
  if (ctm && typeof ctm.inverse === "function") {
    try {
      const inv = ctm.inverse();
      if (typeof svg.createSVGPoint === "function") {
        const pt = svg.createSVGPoint();
        pt.x = clientX;
        pt.y = clientY;
        const mapped = pt.matrixTransform(inv);
        if (Number.isFinite(mapped.x) && Number.isFinite(mapped.y)) {
          return { x: mapped.x, y: mapped.y };
        }
      }
      const x = inv.a * clientX + inv.c * clientY + inv.e;
      const y = inv.b * clientX + inv.d * clientY + inv.f;
      if (Number.isFinite(x) && Number.isFinite(y)) {
        return { x, y };
      }
    } catch {
      // 矩阵不可逆时走下方兜底逻辑
    }
  }

  if (typeof svg.getBoundingClientRect !== "function") return null;
  const rect = svg.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;

  const vbW = svgWidth && svgWidth > 0 ? svgWidth : rect.width;
  const vbH = svgHeight && svgHeight > 0 ? svgHeight : rect.height;
  const scale = Math.min(rect.width / vbW, rect.height / vbH);
  const renderedW = vbW * scale;
  const renderedH = vbH * scale;
  const offsetX = (rect.width - renderedW) / 2;
  const offsetY = (rect.height - renderedH) / 2;

  return {
    x: (clientX - rect.left - offsetX) / scale,
    y: (clientY - rect.top - offsetY) / scale,
  };
}

/**
 * 将 SVG 内部 viewBox 坐标换算为数学坐标系坐标。
 */
export function svgPointToMath(
  svgX: number,
  svgY: number,
  svgWidth: number,
  svgHeight: number,
  viewport: BoardViewport,
  precision?: number,
): Point2D {
  const relX = svgX / svgWidth;
  const relY = svgY / svgHeight;
  const rawX = viewport.xMin + relX * (viewport.xMax - viewport.xMin);
  const rawY = viewport.yMax - relY * (viewport.yMax - viewport.yMin);
  if (typeof precision === "number" && precision >= 0) {
    return {
      x: Number(rawX.toFixed(precision)),
      y: Number(rawY.toFixed(precision)),
    };
  }
  return { x: rawX, y: rawY };
}

/**
 * 将客户端指针坐标（clientX, clientY）一步换算为数学坐标系坐标。
 */
export function clientPointToMath(
  svg: SvgElementCoordinateSource | null,
  clientX: number,
  clientY: number,
  svgWidth: number,
  svgHeight: number,
  viewport: BoardViewport,
  precision?: number,
): Point2D | null {
  const svgPt = clientPointToSvgPoint(svg, clientX, clientY, svgWidth, svgHeight);
  if (!svgPt) return null;
  return svgPointToMath(svgPt.x, svgPt.y, svgWidth, svgHeight, viewport, precision);
}

/**
 * 将客户端像素拖拽位移（dxClient, dyClient）按当前 SVG 缩放比例换算为数学视口平移量。
 */
export function clientDeltaToMathDelta(
  svg: SvgElementCoordinateSource | null,
  dxClient: number,
  dyClient: number,
  svgWidth: number,
  svgHeight: number,
  viewport: BoardViewport,
): Point2D | null {
  if (!svg) return null;
  const xSpan = viewport.xMax - viewport.xMin;
  const ySpan = viewport.yMax - viewport.yMin;

  const ctm = typeof svg.getScreenCTM === "function" ? svg.getScreenCTM() : null;
  if (ctm && Math.abs(ctm.a) > 1e-9 && Math.abs(ctm.d) > 1e-9) {
    const dxSvg = dxClient / ctm.a;
    const dySvg = dyClient / ctm.d;
    return {
      x: (-dxSvg / svgWidth) * xSpan,
      y: (dySvg / svgHeight) * ySpan,
    };
  }

  if (typeof svg.getBoundingClientRect !== "function") return null;
  const rect = svg.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const scale = Math.min(rect.width / svgWidth, rect.height / svgHeight);
  const dxSvg = dxClient / scale;
  const dySvg = dyClient / scale;
  return {
    x: (-dxSvg / svgWidth) * xSpan,
    y: (dySvg / svgHeight) * ySpan,
  };
}

export interface UseSvgCanvasInteractionOptions {
  svgRef: RefObject<SVGSVGElement | null>;
  svgWidth: number;
  svgHeight: number;
  viewport: BoardViewport;
  /** 非被动滚轮缩放回调（factor > 1 缩小视口范围外扩，factor < 1 放大） */
  onWheelZoom?: (factor: number, event: globalThis.WheelEvent) => void;
  /** 滚轮向上放大系数，默认 0.85 */
  zoomInFactor?: number;
  /** 滚轮向下缩小系数，默认 1.15 */
  zoomOutFactor?: number;
  /** 数学坐标小数保留位数（不传则保留浮点原值） */
  precision?: number;
}

/**
 * 公共 SVG 画布交互基座 Hook：
 * 1. 使用 svg.getScreenCTM().inverse() 精确反算客户端指针到 SVG / 数学坐标；
 * 2. 通过原生 addEventListener("wheel", handler, { passive: false }) 拦截画布缩放滚轮，
 *    阻止外层页面或弹窗滚动容器穿透滚动。
 */
export function useSvgCanvasInteraction({
  svgRef,
  svgWidth,
  svgHeight,
  viewport,
  onWheelZoom,
  zoomInFactor = 0.85,
  zoomOutFactor = 1.15,
  precision,
}: UseSvgCanvasInteractionOptions) {
  const onWheelZoomRef = useRef(onWheelZoom);
  onWheelZoomRef.current = onWheelZoom;

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;

    const handleNativeWheel = (event: globalThis.WheelEvent) => {
      const handler = onWheelZoomRef.current;
      if (!handler) return;
      event.preventDefault();
      event.stopPropagation();
      handler(event.deltaY > 0 ? zoomOutFactor : zoomInFactor, event);
    };

    el.addEventListener("wheel", handleNativeWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", handleNativeWheel);
    };
  }, [svgRef, zoomInFactor, zoomOutFactor]);

  const clientToSvg = useCallback(
    (clientX: number, clientY: number): Point2D | null =>
      clientPointToSvgPoint(svgRef.current, clientX, clientY, svgWidth, svgHeight),
    [svgRef, svgWidth, svgHeight],
  );

  const clientToMath = useCallback(
    (clientX: number, clientY: number): Point2D | null =>
      clientPointToMath(svgRef.current, clientX, clientY, svgWidth, svgHeight, viewport, precision),
    [svgRef, svgWidth, svgHeight, viewport, precision],
  );

  const clientDeltaToMath = useCallback(
    (dxClient: number, dyClient: number, refViewport: BoardViewport = viewport): Point2D | null =>
      clientDeltaToMathDelta(svgRef.current, dxClient, dyClient, svgWidth, svgHeight, refViewport),
    [svgRef, svgWidth, svgHeight, viewport],
  );

  return {
    clientToSvg,
    clientToMath,
    clientDeltaToMath,
  };
}
