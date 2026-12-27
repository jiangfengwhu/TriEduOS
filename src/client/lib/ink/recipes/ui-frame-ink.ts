/**
 * Lightweight hand-drawn outline recipe for TriEduOS ui/ primitives.
 * Built on the kevintngo/looseleaf ink engine (MIT License).
 */
import { defineRecipe } from "@client/lib/ink/recipes";
import { box, focusRing } from "@client/lib/ink/shapes";

export interface UiFrameParams {
  corner?: number;
  tone?: "ink" | "pencil" | "focus" | "danger";
  dashed?: boolean;
  subtle?: boolean;
}

export const uiFrameRecipe = defineRecipe<UiFrameParams>({
  id: "ui-frame",
  kind: "frame",
  layers: ["rest", "focus"],
  lazy: ["focus"],
  pad: 6,
  draw(ink, { w, h }, { corner = 8, tone = "pencil", subtle = false }, ctx) {
    const r = Math.min(corner, w / 2, h / 2);
    ctx.lazy("focus", (fink) => focusRing(fink, 0, 0, w, h, { r }));
    if (ctx.lazyOnly) return;

    ink.layer("rest", () => {
      const pen =
        tone === "danger"
          ? "red"
          : tone === "focus"
            ? "blue.fine"
            : tone === "ink"
              ? ctx.calm
                ? "pencil.fine"
                : "ink.fine"
              : "pencil.fine";
      box(ink, 0.75, 0.75, Math.max(2, w - 1.5), Math.max(2, h - 1.5), {
        pen,
        corner: r,
        opts: {
          alpha: subtle ? 0.42 : 0.72,
          width: ctx.calm ? 0.9 : 1.15,
        },
      });
    });
  },
});
