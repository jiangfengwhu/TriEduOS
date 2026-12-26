import { lazy, Suspense } from "react";
import type { MathFormulaInputProps } from "./MathFormulaInput";

const LazyMathFormulaInputInner = lazy(() => import("./MathFormulaInput"));

export function LazyMathFormulaInput(props: MathFormulaInputProps) {
  return (
    <Suspense
      fallback={
        <div className="flex h-16 items-center justify-center rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/40 text-xs text-[var(--ink-muted)]">
          {props.locale === "en" ? "Loading visual formula editor..." : "正在加载可视化公式编辑器…"}
        </div>
      }
    >
      <LazyMathFormulaInputInner {...props} />
    </Suspense>
  );
}
