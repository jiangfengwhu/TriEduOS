import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALLOWED_SUBVIEWS_BY_ROLE,
  buildWorkspaceHashUrl,
  buildWorkspaceUrl,
  isSubViewAllowedForRole,
  parseWorkspaceUrl,
} from "../src/client/lib/url-routing";

const ROOT = resolve(import.meta.dirname, "..");

function readClientFile(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

describe("Teacher Prep 7:5 Split, Timetable Wide Override Form & Secondary Subviews", () => {
  describe("1. URL routing subview whitelist & round-trip", () => {
    it("registers roster-import, timetable-import, and substitute-handover for teacher only", () => {
      for (const subview of ["roster-import", "timetable-import", "substitute-handover"]) {
        expect(ALLOWED_SUBVIEWS_BY_ROLE.teacher.has(subview)).toBe(true);
        expect(isSubViewAllowedForRole("teacher", subview, "teacher")).toBe(true);
        expect(isSubViewAllowedForRole("student", subview, "student")).toBe(false);
        expect(isSubViewAllowedForRole("parent", subview, "parent")).toBe(false);
      }
    });

    it("builds and parses roster-import, timetable-import, and substitute-handover URLs cleanly", () => {
      const rosterUrl = buildWorkspaceUrl({
        role: "teacher",
        tab: "classes",
        subview: "roster-import",
        classId: "cls_8a",
      });
      expect(rosterUrl).toBe("/teacher/classes?subview=roster-import&classId=cls_8a");
      expect(parseWorkspaceUrl("/teacher/classes", "?subview=roster-import&classId=cls_8a")).toMatchObject({
        roleHint: "teacher",
        tab: "classes",
        subview: "roster-import",
        classId: "cls_8a",
      });

      const timetableUrl = buildWorkspaceHashUrl(
        {
          role: "teacher",
          tab: "timetable",
          subview: "timetable-import",
        },
        "/",
      );
      expect(timetableUrl).toBe("/#/teacher/timetable?subview=timetable-import");
      expect(parseWorkspaceUrl("/", "", "#/teacher/timetable?subview=timetable-import")).toMatchObject({
        roleHint: "teacher",
        tab: "timetable",
        subview: "timetable-import",
      });

      const handoverUrl = buildWorkspaceHashUrl(
        {
          role: "teacher",
          tab: "timetable",
          subview: "substitute-handover",
          entityId: "ov_sub_1001",
        },
        "/",
      );
      expect(handoverUrl).toBe("/#/teacher/timetable?subview=substitute-handover&entityId=ov_sub_1001");
      expect(
        parseWorkspaceUrl("/", "", "#/teacher/timetable?subview=substitute-handover&entityId=ov_sub_1001"),
      ).toMatchObject({
        roleHint: "teacher",
        tab: "timetable",
        subview: "substitute-handover",
        entityId: "ov_sub_1001",
      });
    });
  });

  describe("2. TeacherLessonPrepView 7:5 non-blocking read-only split reference pane", () => {
    it("uses lg:grid-cols-12 with 7:5 split, zero-input reference pane, and top-toolbar wide dialogs", () => {
      const src = readClientFile("src/client/features/teacher/TeacherLessonPrepView.tsx");
      expect(src).toContain('data-testid="lesson-prep-split-canvas"');
      expect(src).toContain('libraryOpen ? "lg:col-span-7" : "lg:col-span-8"');
      expect(src).toContain('libraryOpen\n              ? "flex flex-col gap-4 lg:col-span-5"');
      expect(src).toContain('data-testid="lesson-reference-mode-switcher"');
      expect(src).toContain('data-testid="lesson-reference-tab-insights"');
      expect(src).toContain('data-testid="lesson-drawer-tab-plans"');
      expect(src).toContain('data-testid="lesson-drawer-tab-textbook"');
      expect(src).toContain('data-testid="lesson-textbook-switcher"');
      expect(src).toContain('data-testid="lesson-textbook-bindings-dialog"');
      expect(src).toContain('data-testid="lesson-textbook-bindings-panel"');
      expect(src).toContain('data-testid="lesson-textbook-upload-btn"');

      // Right reference pane must contain zero form inputs/selects/textareas
      const refStart = src.indexOf('data-testid="lesson-reference-drawer"');
      const worksheetStart = src.indexOf("<PrintableWorksheetDialog", refStart);
      expect(refStart).toBeGreaterThan(-1);
      expect(worksheetStart).toBeGreaterThan(refStart);
      const rightPane = src.slice(refStart, worksheetStart);
      expect(rightPane).not.toMatch(
        /<(form|input|textarea|select|Input|Textarea|Select|PromptInputTextarea)\b/,
      );
    });
  });

  describe("3. TeacherAttendanceTimetableView slim popover & 3-field progressive wide override dialog", () => {
    it("converges slot popover to read-only summary + quick menu and moves override form to wide Dialog with dirty guard", () => {
      const src = readClientFile("src/client/features/teacher/TeacherAttendanceTimetableView.tsx");
      expect(src).toContain("data-testid={`timetable-slot-summary-${slot.id}`}");
      expect(src).toContain("data-testid={`slot-mode-override-${slot.id}`}");
      expect(src).toContain("data-testid={`slot-mode-edit-${slot.id}`}");
      expect(src).toContain('data-testid="timetable-override-dialog"');
      expect(src).toContain("sm:max-w-2xl");
      expect(src).toContain('data-testid="timetable-override-auto-lesson-hint"');
      expect(src).toContain('data-testid="timetable-override-more-options-toggle"');
      expect(src).toContain('data-testid="timetable-override-more-options-panel"');
      expect(src).toContain('data-testid="timetable-override-dirty-guard"');
      expect(src).toContain("onInteractOutside");
      expect(src).toContain("onEscapeKeyDown");
      expect(src).not.toContain("AlertDialog");
    });

    it("syncs timetable-import and substitute-handover subviews via useWorkspaceUrlSubView", () => {
      const src = readClientFile("src/client/features/teacher/TeacherAttendanceTimetableView.tsx");
      expect(src).toContain("useWorkspaceUrlSubView");
      expect(src).toContain('subviewId="timetable-import"');
      expect(src).toContain('urlSubView?.subview === "timetable-import"');
      expect(src).toContain('urlSubView?.subview === "substitute-handover"');
    });
  });

  describe("4. TeacherClassesView & SubstituteHandoverPackSheet WorkspacePageView migration", () => {
    it("wires roster-import and substitute-handover to WorkspacePageView", () => {
      const classesSrc = readClientFile("src/client/features/teacher/TeacherClassesView.tsx");
      expect(classesSrc).toContain('subviewId="roster-import"');
      expect(classesSrc).toContain('urlSubView?.subview === "roster-import"');
      expect(classesSrc).toContain('data-testid="teacher-import-students-dialog"');

      const handoverSrc = readClientFile("src/client/features/teacher/SubstituteHandoverPackSheet.tsx");
      expect(handoverSrc).toContain('subviewId="substitute-handover"');
      expect(handoverSrc).toContain('data-testid="handover-pack-drawer"');
      expect(handoverSrc).not.toContain("<DialogContent");
    });
  });
});
