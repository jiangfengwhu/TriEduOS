import "mafs/core.css";
import { Coordinates, Mafs, Plot, Point, Theme, useMovablePoint, Vector } from "mafs";
import { useEffect, useMemo, useRef } from "react";
import { useI18n } from "../../i18n/context";
import { compileSafeMathExpression } from "../../lib/math-expression";
import type { MafsCanvasConfig, StemLocale } from "./stemWorkbenchUtils";

export type { MafsCanvasConfig };

export interface MafsFunctionCanvasProps {
  config: MafsCanvasConfig;
  locale?: StemLocale;
  onPointChange?: (snapshot: { x: number; y: number; firstY: number }) => void;
}

const COLOR_MAP: Record<string, string> = {
  blue: Theme.blue,
  indigo: Theme.indigo,
  red: Theme.red,
  green: Theme.green,
  orange: Theme.orange,
  pink: Theme.pink,
  violet: Theme.violet,
};

function resolveColor(c?: string, fallback = Theme.blue): string {
  if (!c) return fallback;
  return COLOR_MAP[c.toLowerCase()] ?? c;
}

export default function MafsFunctionCanvas({
  config,
  locale: localeProp,
  onPointChange,
}: MafsFunctionCanvasProps) {
  const { locale: contextLocale } = useI18n();
  const isEn = (localeProp ?? contextLocale) === "en";
  const initialPt = config.movablePoint?.initial ?? [1, 1];
  const movable = useMovablePoint(initialPt, { color: Theme.pink });
  const onPointChangeRef = useRef(onPointChange);

  useEffect(() => {
    onPointChangeRef.current = onPointChange;
  }, [onPointChange]);

  const compiledFunctions = useMemo(() => {
    const list =
      config.functions && config.functions.length > 0
        ? config.functions
        : [{ expr: "a * sin(x)", color: "blue", label: "f(x) = a·sin(x)" }];
    return list.map((fn, idx) => {
      try {
        return {
          ...fn,
          evalFn: compileSafeMathExpression(fn.expr),
          color: resolveColor(fn.color, idx === 0 ? Theme.blue : Theme.indigo),
        };
      } catch {
        return {
          ...fn,
          evalFn: () => Number.NaN,
          color: resolveColor(fn.color, Theme.red),
        };
      }
    });
  }, [config.functions]);

  const compiledParametrics = useMemo(() => {
    return (config.parametric ?? []).map((p) => {
      try {
        return {
          ...p,
          evalX: compileSafeMathExpression(p.x),
          evalY: compileSafeMathExpression(p.y),
          color: resolveColor(p.color, Theme.green),
        };
      } catch {
        return null;
      }
    });
  }, [config.parametric]);

  const [mx, my] = movable.point;
  const firstY = useMemo(() => {
    const first = compiledFunctions[0];
    if (!first) return Number.NaN;
    return first.evalFn({ x: mx, a: my, b: mx, c: 0, k: my });
  }, [compiledFunctions, mx, my]);

  useEffect(() => {
    onPointChangeRef.current?.({ x: mx, y: my, firstY });
  }, [mx, my, firstY]);

  const height = Math.min(460, Math.max(220, config.height ?? 300));

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-[var(--tone-info-border)] bg-[var(--surface-card)] shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--surface-border)] bg-[var(--tone-info-bg)] px-3.5 py-2 text-xs">
        <div className="flex items-center gap-2 font-semibold text-[var(--tone-info-ink)]">
          <span className="rounded bg-[var(--role-primary)] px-1.5 py-0.5 text-[10px] font-bold text-white">
            {isEn ? "Function Lab" : "函数图像"}
          </span>
          <span>{config.title || (isEn ? "Interactive Function Grapher" : "交互式函数坐标系")}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[var(--ink-secondary)] tabular-nums">
          <span>
            {isEn ? "Control Point" : "控制点"} P({mx.toFixed(2)}, {my.toFixed(2)})
          </span>
          {Number.isFinite(firstY) && (
            <span className="rounded bg-[var(--surface-card)] px-1.5 py-0.5 text-[var(--tone-info-ink)]">
              f({mx.toFixed(2)}) = {firstY.toFixed(2)}
            </span>
          )}
        </div>
      </div>

      <div style={{ height }} className="w-full">
        <Mafs
          height={height}
          viewBox={{
            x: config.viewBox?.x ?? [-5, 5],
            y: config.viewBox?.y ?? [-3.5, 3.5],
          }}
          preserveAspectRatio={false}
        >
          <Coordinates.Cartesian />
          {compiledFunctions.map((fn, idx) => (
            <Plot.OfX
              key={`${fn.expr}-${idx}`}
              y={(x) => fn.evalFn({ x, a: my, b: mx, c: 0, k: my })}
              color={fn.color}
            />
          ))}
          {compiledParametrics.map((p, idx) =>
            p ? (
              <Plot.Parametric
                key={`param-${idx}`}
                domain={p.domain ?? [0, Math.PI * 2]}
                xy={(t) => [
                  p.evalX({ t, a: my, b: mx }),
                  p.evalY({ t, a: my, b: mx }),
                ]}
                color={p.color}
              />
            ) : null,
          )}
          {(config.vectors ?? []).map((v, idx) => (
            <Vector
              key={`vec-${idx}`}
              tail={v.tail ?? [0, 0]}
              tip={v.tip}
              color={resolveColor(v.color, Theme.orange)}
            />
          ))}
          {Number.isFinite(firstY) && <Point x={mx} y={firstY} color={Theme.blue} />}
          {movable.element}
        </Mafs>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--surface-border)] bg-[var(--surface-muted)] px-3.5 py-1.5 text-[11px] text-[var(--ink-secondary)]">
        <span>
          {isEn
            ? "Drag the pink control point to observe live function & coordinate changes"
            : "拖动粉色控制点可实时观察函数与坐标变化"}
        </span>
        <div className="flex flex-wrap gap-2">
          {compiledFunctions.map((fn, idx) => (
            <span key={idx} className="font-mono text-[var(--ink-primary)]">
              {fn.label || `y = ${fn.expr}`}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
