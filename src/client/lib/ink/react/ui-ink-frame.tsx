"use client";

/**
 * Lightweight code-split wrapper for TriEduOS ui/ primitives.
 * Dynamically loads InkLayer + uiFrameRecipe so base ui/ controls imported
 * by the App entry shell keep the initial entry bundle lean (< 120 KB gzip).
 */
import * as React from "react";
import type { UiFrameParams } from "@client/lib/ink/recipes/ui-frame-ink";

interface LoadedUiInk {
  Ink: typeof import("@client/lib/ink/react/ink-layer").Ink;
  uiFrameRecipe: typeof import("@client/lib/ink/recipes/ui-frame-ink").uiFrameRecipe;
}

let cachedUiInk: LoadedUiInk | null = null;
let uiInkPromise: Promise<LoadedUiInk> | null = null;

function loadUiInk(): Promise<LoadedUiInk> {
  if (cachedUiInk) return Promise.resolve(cachedUiInk);
  if (!uiInkPromise) {
    uiInkPromise = Promise.all([
      import("@client/lib/ink/react/ink-layer"),
      import("@client/lib/ink/recipes/ui-frame-ink"),
    ]).then(([layerMod, recipeMod]) => {
      cachedUiInk = {
        Ink: layerMod.Ink,
        uiFrameRecipe: recipeMod.uiFrameRecipe,
      };
      return cachedUiInk;
    });
  }
  return uiInkPromise;
}

export interface UiInkFrameProps {
  params?: UiFrameParams;
  kind?: string;
  seed?: string | number;
  overlay?: boolean;
}

const DEFAULT_UI_FRAME_PARAMS: UiFrameParams = {};

export function UiInkFrame({
  params = DEFAULT_UI_FRAME_PARAMS,
  kind = "ui-frame",
  seed,
  overlay = true,
}: UiInkFrameProps) {
  const [loaded, setLoaded] = React.useState<LoadedUiInk | null>(() => cachedUiInk);

  React.useEffect(() => {
    if (loaded) return;
    let active = true;
    void loadUiInk().then((mod) => {
      if (active) setLoaded(mod);
    });
    return () => {
      active = false;
    };
  }, [loaded]);

  if (!loaded) return null;
  const { Ink, uiFrameRecipe } = loaded;
  return (
    <Ink
      recipe={uiFrameRecipe}
      params={params}
      kind={kind}
      seed={seed}
      overlay={overlay}
    />
  );
}
