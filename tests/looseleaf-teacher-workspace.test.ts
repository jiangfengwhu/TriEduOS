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
  it("TeacherWorkspace adopts Looseleaf Paper, IndexCard, StickyNote, Stamp, and FolderTab primitives", () => {
    const src = readSource("src/client/views/TeacherWorkspace.tsx");
    expect(src).toContain('from "../components/looseleaf"');
    expect(src).toContain('data-testid="teacher-desk-sticky-row"');
    expect(src).toContain("<StickyNote");
    expect(src).toContain("<IndexCard");
    expect(src).toContain("<FolderTab");
    expect(src).toContain("<Stamp");
    expect(src).toContain('variant="ruled"');
  });

  it("LessonPrepStudio and LessonPlanRichEditor render Looseleaf binder paper and punched margin", () => {
    const studioSrc = readSource("src/client/components/teacher/LessonPrepStudio.tsx");
    const editorSrc = readSource("src/client/components/teacher/LessonPlanRichEditor.tsx");

    expect(studioSrc).toContain('from "../looseleaf"');
    expect(studioSrc).toContain("<StickyNote");
    expect(studioSrc).toContain("<FolderTab");
    expect(studioSrc).toContain("<Stamp");
    expect(studioSrc).toContain("ll-paper");

    expect(editorSrc).toContain("ll-paper");
    expect(editorSrc).toContain("ll-punched-margin");
    expect(editorSrc).toContain("ll-paper-pad");
  });

  it("AssignmentsGradingPanel renders IndexCard directory and split-screen ruled answer sheet + red-pen StickyNote", () => {
    const src = readSource("src/client/components/teacher/AssignmentsGradingPanel.tsx");
    expect(src).toContain('from "../looseleaf"');
    expect(src).toContain("<IndexCard");
    expect(src).toContain('<Paper variant="ruled" punchedMargin');
    expect(src).toContain('<StickyNote');
    expect(src).toContain("<Stamp");
  });

  it("GradebookPanel, AttendanceTimetablePanel, ClassroomToolkitDrawer, and TeacherMessagesPanel adopt Looseleaf surfaces", () => {
    const gbSrc = readSource("src/client/components/teacher/GradebookPanel.tsx");
    const ttSrc = readSource("src/client/components/teacher/AttendanceTimetablePanel.tsx");
    const tkSrc = readSource("src/client/components/teacher/ClassroomToolkitDrawer.tsx");
    const msgSrc = readSource("src/client/components/teacher/TeacherMessagesPanel.tsx");

    expect(gbSrc).toContain("ll-paper");
    expect(gbSrc).toContain("<Stamp");

    expect(ttSrc).toContain("ll-paper-graph");
    expect(ttSrc).toContain("--ll-paper-pad");

    expect(tkSrc).toContain('from "../looseleaf"');
    expect(tkSrc).toContain("<FolderTab");
    expect(tkSrc).toContain("<Paper");

    expect(msgSrc).toContain("ll-paper");
    expect(msgSrc).toContain("<Stamp");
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
