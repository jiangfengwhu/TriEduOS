/**
 * Lightweight hand-drawn outline recipe for TriEduOS ui/ primitives.
 * Built on the kevintngo/looseleaf ink engine (MIT License).
 */
import { defineRecipe } from "@client/lib/ink/recipes";
import { box, dashedBox, focusRing } from "@client/lib/ink/shapes";

export interface UiFrameParams {
  corner?: number;
  tone?: "ink" | "pencil" | "focus" | "danger" | "warning" | "success";
  dashed?: boolean;
  subtle?: boolean;
}

export const uiFrameRecipe = defineRecipe<UiFrameParams>({
  id: "ui-frame",
  kind: "frame",
  layers: ["rest", "focus"],
  lazy: ["focus"],
  pad: 6,
  draw(ink, { w, h }, { corner = 8, tone = "pencil", dashed = false, subtle = false }, ctx) {
    const r = Math.min(corner, w / 2, h / 2);
    ctx.lazy("focus", (fink) => focusRing(fink, 0, 0, w, h, { r }));
    if (ctx.lazyOnly) return;

    ink.layer("rest", () => {
      const pen =
        tone === "danger"
          ? "red"
          : tone === "focus"
            ? "blue.fine"
            : tone === "success"
              ? "green.fine"
              : tone === "warning"
                ? "orange.fine"
                : tone === "ink"
                  ? ctx.calm
                    ? "pencil.fine"
                    : "ink.fine"
                  : "pencil.fine";
      const width = ctx.calm ? 0.9 : ctx.density === "compact" ? 1.05 : 1.15;
      const alpha = subtle ? 0.42 : 0.72;
      const bw = Math.max(2, w - 1.5);
      const bh = Math.max(2, h - 1.5);

      if (dashed) {
        dashedBox(ink, 0.75, 0.75, bw, bh, {
          pen,
          r,
          dash: ctx.density === "compact" ? 6 : 8,
          gap: ctx.density === "compact" ? 4 : 5,
          opts: { alpha, width },
        });
      } else {
        box(ink, 0.75, 0.75, bw, bh, {
          pen,
          corner: r,
          opts: { alpha, width },
        });
      }
    });
  },
});
