import { lazy, Suspense } from "react";
import type { MathFormulaInputProps } from "./MathFormulaInput";

const LazyMathFormulaInputInner = lazy(() => import("./MathFormulaInput"));

export function LazyMathFormulaInput(props: MathFormulaInputProps) {
  return (
    <Suspense
      fallback={
        <div className="flex h-16 items-center justify-center rounded-xl border border-indigo-100 bg-indigo-50/30 text-xs text-slate-500">
          {props.locale === "en" ? "Loading visual formula editor..." : "正在加载可视化公式编辑器…"}
        </div>
      }
    >
      <LazyMathFormulaInputInner {...props} />
    </Suspense>
  );
}
