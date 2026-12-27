import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..");
const TEACHER_VIEW_PATH = path.join(ROOT, "src/client/views/TeacherWorkspace.tsx");
const TEACHER_COMPONENTS_DIR = path.join(ROOT, "src/client/components/teacher");

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf-8");
}

function listTeacherTsxFiles(): string[] {
  const files = [TEACHER_VIEW_PATH];
  for (const entry of fs.readdirSync(TEACHER_COMPONENTS_DIR, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".tsx")) {
      files.push(path.join(TEACHER_COMPONENTS_DIR, entry.name));
    }
  }
  return files;
}

describe("Looseleaf Teacher Workspace Redesign Guards", () => {
  it("TeacherWorkspace adopts all 6 Looseleaf primitives (Paper, IndexCard, StickyNote, Stamp, FolderTab, DividerRule)", () => {
    const src = readSource("src/client/views/TeacherWorkspace.tsx");
    expect(src).toContain('from "../components/looseleaf"');
    expect(src).toContain('data-testid="teacher-desk-sticky-row"');
    expect(src).toContain("<Paper");
    expect(src).toContain("<StickyNote");
    expect(src).toContain("<IndexCard");
    expect(src).toContain("<FolderTab");
    expect(src).toContain("<Stamp");
    expect(src).toContain("<DividerRule");
    expect(src).toContain('variant="ruled"');
  });

  it("LessonPrepStudio and LessonPlanRichEditor render Looseleaf Paper (with punchedMargin), StickyNote, FolderTab, Stamp, and DividerRule", () => {
    const studioSrc = readSource("src/client/components/teacher/LessonPrepStudio.tsx");
    const editorSrc = readSource("src/client/components/teacher/LessonPlanRichEditor.tsx");

    expect(studioSrc).toContain('from "../looseleaf"');
    expect(studioSrc).toContain("<Paper");
    expect(studioSrc).toContain("<StickyNote");
    expect(studioSrc).toContain("<FolderTab");
    expect(studioSrc).toContain("<Stamp");
    expect(studioSrc).toContain("<DividerRule");

    expect(editorSrc).toContain('from "../looseleaf"');
    expect(editorSrc).toContain("<Paper");
    expect(editorSrc).toContain("punchedMargin");
    expect(editorSrc).toContain('variant="pad"');
    expect(editorSrc).toContain("<DividerRule");
  });

  it("AssignmentsGradingPanel renders Paper list, IndexCard directory, split-screen ruled answer sheet + red-pen StickyNote, Stamp, and DividerRule", () => {
    const src = readSource("src/client/components/teacher/AssignmentsGradingPanel.tsx");
    expect(src).toContain('from "../looseleaf"');
    expect(src).toContain("<Paper");
    expect(src).toContain("<IndexCard");
    expect(src).toContain('<Paper variant="ruled" punchedMargin');
    expect(src).toContain("<StickyNote");
    expect(src).toContain("<Stamp");
    expect(src).toContain("<DividerRule");
  });

  it("GradebookPanel, AttendanceTimetablePanel, ClassroomToolkitDrawer, and TeacherMessagesPanel render authentic Looseleaf React primitives", () => {
    const gbSrc = readSource("src/client/components/teacher/GradebookPanel.tsx");
    const ttSrc = readSource("src/client/components/teacher/AttendanceTimetablePanel.tsx");
    const tkSrc = readSource("src/client/components/teacher/ClassroomToolkitDrawer.tsx");
    const msgSrc = readSource("src/client/components/teacher/TeacherMessagesPanel.tsx");

    expect(gbSrc).toContain('from "../looseleaf"');
    expect(gbSrc).toContain("<Paper");
    expect(gbSrc).toContain("<IndexCard");
    expect(gbSrc).toContain("<Stamp");
    expect(gbSrc).toContain("<DividerRule");

    expect(ttSrc).toContain('from "../looseleaf"');
    expect(ttSrc).toContain("<Paper");
    expect(ttSrc).toContain('variant="graph"');
    expect(ttSrc).toContain("<Stamp");
    expect(ttSrc).toContain("<DividerRule");

    expect(tkSrc).toContain('from "../looseleaf"');
    expect(tkSrc).toContain("<FolderTab");
    expect(tkSrc).toContain("<Paper");
    expect(tkSrc).toContain("<IndexCard");
    expect(tkSrc).toContain("<StickyNote");
    expect(tkSrc).toContain("<Stamp");
    expect(tkSrc).toContain("<DividerRule");

    expect(msgSrc).toContain('from "../looseleaf"');
    expect(msgSrc).toContain("<Paper");
    expect(msgSrc).toContain('variant="ruled"');
    expect(msgSrc).toContain("<Stamp");
    expect(msgSrc).toContain("<DividerRule");
  });

  it("Zero hardcoded bg-white, slate-*, or transition-all across TeacherWorkspace and teacher components", () => {
    const violations: string[] = [];
    const forbidden = /\bbg-white(?:\/\d+)?\b|\bslate-\d+(?:\/\d+)?\b|\btransition-all\b/g;

    for (const filePath of listTeacherTsxFiles()) {
      const content = fs.readFileSync(filePath, "utf-8");
      const lines = content.split("\n");
      lines.forEach((line, idx) => {
        const matches = line.match(forbidden);
        if (matches) {
          violations.push(`${path.relative(ROOT, filePath)}:${idx + 1}: ${matches.join(", ")}`);
        }
      });
    }

    expect(violations).toEqual([]);
  });
});
