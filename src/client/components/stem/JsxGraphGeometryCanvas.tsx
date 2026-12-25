/**
 * Dynamic Plane Geometry Canvas powered by JSXGraph (v1.14.4).
 * Explicit license selection: MIT License branch (LICENSE.MIT from MIT OR LGPL-3.0-or-later).
 * Strictly calls JXG.JSXGraph.freeBoard(board) in React 19 StrictMode cleanup to prevent
 * duplicate boards or memory leaks across mount/unmount cycles.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useI18n } from "../../i18n/context";
import type {
  JsxGraphCanvasConfig,
  JsxGraphElementSpec,
  StemLocale,
} from "./stemWorkbenchUtils";

export type { JsxGraphCanvasConfig, JsxGraphElementSpec };

export interface JsxGraphGeometryCanvasProps {
  config: JsxGraphCanvasConfig;
  locale?: StemLocale;
  onBoardSnapshot?: (snapshot: { points: Array<{ name: string; x: number; y: number }> }) => void;
}

interface JxgPointLike {
  elType?: string;
  name?: string;
  X?: () => number;
  Y?: () => number;
  visProp?: { visible?: boolean };
}

interface JxgBoard {
  create: (type: string, parents: unknown[], attrs?: Record<string, unknown>) => unknown;
  on?: (event: string, handler: () => void) => void;
  objectsList?: JxgPointLike[];
}

interface JxgModule {
  JSXGraph: {
    initBoard: (containerId: string, attrs: Record<string, unknown>) => JxgBoard;
    freeBoard: (board: JxgBoard) => void;
  };
}

export default function JsxGraphGeometryCanvas({
  config,
  locale: localeProp,
  onBoardSnapshot,
}: JsxGraphGeometryCanvasProps) {
  const { locale: contextLocale } = useI18n();
  const isEn = (localeProp ?? contextLocale) === "en";
  const rawId = useId();
  const boardDomId = `jxg-board-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [error, setError] = useState<string | null>(null);
  const height = Math.min(460, Math.max(240, config.height ?? 320));
  const onBoardSnapshotRef = useRef(onBoardSnapshot);

  useEffect(() => {
    onBoardSnapshotRef.current = onBoardSnapshot;
  }, [onBoardSnapshot]);

  const configKey = useMemo(() => JSON.stringify(config), [config]);

  useEffect(() => {
    let cancelled = false;
    let board: JxgBoard | null = null;
    let jxgRef: JxgModule | null = null;
    const parsedConfig = JSON.parse(configKey) as JsxGraphCanvasConfig;

    function emitPointSnapshot(activeBoard: JxgBoard) {
      if (!onBoardSnapshotRef.current || !Array.isArray(activeBoard.objectsList)) return;
      const points: Array<{ name: string; x: number; y: number }> = [];
      for (const obj of activeBoard.objectsList) {
        if (
          obj.elType === "point" &&
          obj.name &&
          obj.visProp?.visible !== false &&
          typeof obj.X === "function" &&
          typeof obj.Y === "function"
        ) {
          const x = obj.X();
          const y = obj.Y();
          if (Number.isFinite(x) && Number.isFinite(y)) {
            points.push({ name: obj.name, x, y });
          }
        }
      }
      onBoardSnapshotRef.current({ points });
    }

    async function mountBoard() {
      try {
        // Explicit MIT branch usage of jsxgraph/jsxgraph
        const mod = await import("jsxgraph");
        const JXG = ((mod as unknown as { default?: JxgModule }).default ??
          (mod as unknown as JxgModule)) as JxgModule;

        if (cancelled) return;
        const container = document.getElementById(boardDomId);
        if (!container) return;
        container.innerHTML = "";

        jxgRef = JXG;
        board = JXG.JSXGraph.initBoard(boardDomId, {
          boundingbox: parsedConfig.boundingbox ?? [-5, 5, 5, -5],
          axis: parsedConfig.axis ?? true,
          grid: parsedConfig.grid ?? true,
          showCopyright: false,
          showNavigation: true,
          keepaspectratio: true,
        });

        const refs = new Map<string, unknown>();

        if (parsedConfig.elements && parsedConfig.elements.length > 0) {
          for (const el of parsedConfig.elements) {
            const resolvedParents = el.parents.map((p) =>
              typeof p === "string" && refs.has(p) ? refs.get(p) : p,
            );
            const created = board.create(el.type, resolvedParents, el.attrs ?? {});
            if (el.id) refs.set(el.id, created);
          }
        } else if (parsedConfig.preset === "circle-tangent") {
          const O = board.create("point", [0, 0], { name: "O", fixed: true, color: "#4f46e5" });
          const R = board.create("point", [2.5, 0], { name: "R", color: "#0ea5e9" });
          const c = board.create("circle", [O, R], { strokeColor: "#4f46e5", strokeWidth: 2 });
          const T = board.create("glider", [1.5, 2, c], { name: "T", color: "#e11d48" });
          const radius = board.create("segment", [O, T], { strokeColor: "#64748b", dash: 2 });
          board.create("perpendicular", [radius, T], {
            strokeColor: "#059669",
            strokeWidth: 2,
            name: isEn ? "Tangent" : "切线",
          });
        } else if (parsedConfig.preset === "parabola-focus") {
          const F = board.create("point", [0, 1.5], {
            name: isEn ? "F (Focus)" : "F(焦点)",
            color: "#e11d48",
          });
          const d1 = board.create("point", [-4, -1.5], { visible: false });
          const d2 = board.create("point", [4, -1.5], { visible: false });
          const dir = board.create("line", [d1, d2], {
            strokeColor: "#64748b",
            dash: 2,
            name: isEn ? "Directrix" : "准线",
          });
          board.create("parabola", [F, dir], { strokeColor: "#4f46e5", strokeWidth: 2 });
        } else {
          // Default: Interactive triangle with circumcircle and centroid
          const A = board.create("point", [-2.5, -1.5], { name: "A", color: "#4f46e5" });
          const B = board.create("point", [2.8, -1.2], { name: "B", color: "#4f46e5" });
          const C = board.create("point", [0.4, 2.6], { name: "C", color: "#4f46e5" });
          board.create("polygon", [A, B, C], {
            borders: { strokeColor: "#4f46e5", strokeWidth: 2 },
            fillColor: "#6366f1",
            fillOpacity: 0.1,
          });
          board.create("circumcircle", [A, B, C], {
            strokeColor: "#059669",
            strokeWidth: 1.5,
            dash: 2,
          });
          const M = board.create("midpoint", [A, B], { name: "M", color: "#0ea5e9", size: 2 });
          board.create("segment", [C, M], { strokeColor: "#0ea5e9", dash: 1 });
        }

        const mountedBoard = board;
        emitPointSnapshot(mountedBoard);
        mountedBoard.on?.("up", () => emitPointSnapshot(mountedBoard));
        setError(null);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to initialize JSXGraph board");
        }
      }
    }

    void mountBoard();

    return () => {
      cancelled = true;
      if (board && jxgRef) {
        try {
          jxgRef.JSXGraph.freeBoard(board);
        } catch {
          // Board already freed
        }
        board = null;
      }
      const container = document.getElementById(boardDomId);
      if (container) {
        container.innerHTML = "";
      }
    };
  }, [boardDomId, configKey, isEn]);

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-[var(--tone-success-border)] bg-[var(--surface-card)] shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--surface-border)] bg-[var(--tone-success-bg)] px-3.5 py-2 text-xs">
        <div className="flex items-center gap-2 font-semibold text-[var(--tone-success-ink)]">
          <span className="rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
            {isEn ? "Geometry Lab" : "动态几何"}
          </span>
          <span>{config.title || (isEn ? "Interactive Geometry Board" : "动态平面几何画板")}</span>
        </div>
        <span className="text-[11px] text-[var(--ink-secondary)]">
          {isEn ? "Drag vertices to explore geometric properties" : "拖动顶点可实时探究几何性质"}
        </span>
      </div>

      {error ? (
        <div className="p-4 text-xs text-rose-600">{error}</div>
      ) : (
        <div
          id={boardDomId}
          className="jxgbox w-full bg-white"
          style={{ height }}
        />
      )}
    </div>
  );
}
