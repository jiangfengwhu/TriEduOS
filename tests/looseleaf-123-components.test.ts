import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { InkProvider } from "../src/client/lib/ink/react";
import { Button } from "../src/client/components/ui/button";
import { Desk } from "../src/client/components/ui/desk";
import { IndexCard, IndexCardContent, IndexCardTitle } from "../src/client/components/ui/index-card";
import { Notebook, NotebookTitle } from "../src/client/components/ui/notebook";
import { Paper } from "../src/client/components/ui/paper";
import { Seal } from "../src/client/components/ui/seal";
import { Stamp } from "../src/client/components/ui/stamp";
import { StickyNote, StickyNoteContent, StickyNoteTitle } from "../src/client/components/ui/sticky-note";

const UI_DIR = path.resolve(__dirname, "../src/client/components/ui");

describe("Milestone 1: All 123 Authentic Looseleaf UI Components", () => {
  it("contains all 123 real Looseleaf .tsx component files", () => {
    const files = fs
      .readdirSync(UI_DIR)
      .filter((name) => name.endsWith(".tsx"))
      .sort();
    expect(files).toHaveLength(123);
    expect(files).toContain("button.tsx");
    expect(files).toContain("desk.tsx");
    expect(files).toContain("notebook.tsx");
    expect(files).toContain("folder.tsx");
    expect(files).toContain("paper.tsx");
    expect(files).toContain("index-card.tsx");
    expect(files).toContain("sticky-note.tsx");
    expect(files).toContain("stamp.tsx");
    expect(files).toContain("seal.tsx");
    expect(files).toContain("peel-corner.tsx");
    expect(files).toContain("prompt-input.tsx");
    expect(files).toContain("message-scroller.tsx");
    expect(files).toContain("sidebar.tsx");
    expect(files).toContain("command.tsx");
    expect(files).toContain("sonner.tsx");
  });

  it("dynamically imports every single one of the 123 Looseleaf components without error", async () => {
    const files = fs
      .readdirSync(UI_DIR)
      .filter((name) => name.endsWith(".tsx"))
      .sort();

    for (const file of files) {
      const mod = await import(`../src/client/components/ui/${file}`);
      expect(Object.keys(mod).length, `${file} should export symbols`).toBeGreaterThan(0);
    }
  }, 30000);

  it("renders core Looseleaf paper & ink primitives inside <InkProvider defs textures>", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        InkProvider,
        { defs: true, textures: true },
        React.createElement(
          Desk,
          { seed: "test-desk" },
          React.createElement(
            Notebook,
            { seed: "test-notebook" },
            React.createElement(NotebookTitle, null, "三元教育活页本"),
          ),
          React.createElement(
            Paper,
            { seed: "test-paper" },
            React.createElement(Button, null, "开始备课"),
            React.createElement(Stamp, { text: "已审阅", seed: "test-stamp" }),
            React.createElement(Seal, { text: "TriEduOS", seed: "test-seal" }),
          ),
          React.createElement(
            IndexCard,
            { seed: "test-card" },
            React.createElement(IndexCardTitle, null, "授课班级"),
            React.createElement(IndexCardContent, null, "3"),
          ),
          React.createElement(
            StickyNote,
            { color: "yellow", seed: "test-note" },
            React.createElement(StickyNoteTitle, null, "今日备忘"),
            React.createElement(StickyNoteContent, null, "记得批改二次函数作业"),
          ),
        ),
      ),
    );

    expect(html).toContain("三元教育活页本");
    expect(html).toContain("开始备课");
    expect(html).toContain("data-ink");
    expect(html).toContain("授课班级");
    expect(html).toContain("今日备忘");
  });
});
