import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { en } from "../src/client/i18n/dictionaries/en";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import { clearSensitiveClientStorageForUser } from "../src/client/lib/logout-cleanup";
import { VALID_TABS_BY_ROLE } from "../src/client/lib/notification-router";
import {
  buildTeacherDraftStorageKey,
  clearTeacherDraft,
  readTeacherDraft,
  TEACHER_DRAFT_KEY_PREFIX,
  writeTeacherDraft,
  type TeacherDraftKeyScope,
} from "../src/client/lib/teacher-draft-guard";

function readClientFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), "src/client", relPath), "utf8");
}

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  public throwOnSet = false;

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) ?? null) : null;
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    if (this.throwOnSet) {
      const err = new Error("QuotaExceededError");
      err.name = "QuotaExceededError";
      throw err;
    }
    this.map.set(key, value);
  }
}

describe("Teacher Draft Guard & Recycle Bin", () => {
  let mockLocalStorage: MemoryStorage;
  let mockSessionStorage: MemoryStorage;

  beforeEach(() => {
    mockLocalStorage = new MemoryStorage();
    mockSessionStorage = new MemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: mockLocalStorage,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "sessionStorage", {
      value: mockSessionStorage,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    mockLocalStorage.clear();
    mockSessionStorage.clear();
  });

  it("isolates draft keys across userId, schoolId, entityType, and entityId", () => {
    const scopeA: TeacherDraftKeyScope = {
      userId: "teacher_1",
      schoolId: "school_a",
      entityType: "assignment",
      entityId: "new",
    };
    const scopeB: TeacherDraftKeyScope = {
      userId: "teacher_2",
      schoolId: "school_a",
      entityType: "assignment",
      entityId: "new",
    };
    const scopeOtherSchool: TeacherDraftKeyScope = {
      userId: "teacher_1",
      schoolId: "school_b",
      entityType: "assignment",
      entityId: "new",
    };

    expect(buildTeacherDraftStorageKey(scopeA)).toBe(
      `${TEACHER_DRAFT_KEY_PREFIX}teacher_1:school_a:assignment:new`,
    );

    writeTeacherDraft(scopeA, { title: "Teacher 1 Draft" }, mockLocalStorage);
    writeTeacherDraft(scopeB, { title: "Teacher 2 Draft" }, mockLocalStorage);
    writeTeacherDraft(scopeOtherSchool, { title: "School B Draft" }, mockLocalStorage);

    expect(readTeacherDraft<{ title: string }>(scopeA, mockLocalStorage)?.data.title).toBe(
      "Teacher 1 Draft",
    );
    expect(readTeacherDraft<{ title: string }>(scopeB, mockLocalStorage)?.data.title).toBe(
      "Teacher 2 Draft",
    );
    expect(readTeacherDraft<{ title: string }>(scopeOtherSchool, mockLocalStorage)?.data.title).toBe(
      "School B Draft",
    );

    clearTeacherDraft(scopeA, mockLocalStorage);
    expect(readTeacherDraft(scopeA, mockLocalStorage)).toBeNull();
    expect(readTeacherDraft<{ title: string }>(scopeB, mockLocalStorage)?.data.title).toBe(
      "Teacher 2 Draft",
    );
  });

  it("degrades silently on QuotaExceededError and ignores corrupted JSON", () => {
    const scope: TeacherDraftKeyScope = {
      userId: "teacher_1",
      schoolId: "school_a",
      entityType: "lesson_plan",
      entityId: "lp_42",
    };

    mockLocalStorage.throwOnSet = true;
    expect(() => writeTeacherDraft(scope, { topic: "Fractions" }, mockLocalStorage)).not.toThrow();
    expect(writeTeacherDraft(scope, { topic: "Fractions" }, mockLocalStorage)).toBeNull();

    mockLocalStorage.throwOnSet = false;
    mockLocalStorage.setItem(buildTeacherDraftStorageKey(scope), "{invalid-json");
    expect(readTeacherDraft(scope, mockLocalStorage)).toBeNull();
  });

  it("clears only the departing teacher's drafts on logout", () => {
    const teacher1Scope: TeacherDraftKeyScope = {
      userId: "teacher_1",
      schoolId: "school_a",
      entityType: "announcement",
      entityId: "new",
    };
    const teacher2Scope: TeacherDraftKeyScope = {
      userId: "teacher_2",
      schoolId: "school_a",
      entityType: "announcement",
      entityId: "new",
    };

    writeTeacherDraft(teacher1Scope, { title: "T1 Unsaved" }, mockLocalStorage);
    writeTeacherDraft(teacher2Scope, { title: "T2 Unsaved" }, mockLocalStorage);

    clearSensitiveClientStorageForUser("teacher_1", {
      localStorage: mockLocalStorage,
      sessionStorage: mockSessionStorage,
    });

    expect(readTeacherDraft(teacher1Scope, mockLocalStorage)).toBeNull();
    expect(readTeacherDraft<{ title: string }>(teacher2Scope, mockLocalStorage)?.data.title).toBe(
      "T2 Unsaved",
    );
  });

  it("updates delete confirmation copy to reflect 30-day Recycle Bin retention in zh-CN and en", () => {
    expect(zhCN.confirm.deleteAssignmentDesc).toContain("30");
    expect(zhCN.confirm.deleteAssignmentDesc).toContain("回收站");
    expect(zhCN.confirm.deleteLessonPlanDesc).toContain("30");
    expect(zhCN.confirm.deleteAnnouncementDesc).toContain("30");

    expect(en.confirm.deleteAssignmentDesc).toContain("30 days");
    expect(en.confirm.deleteAssignmentDesc).toContain("Recycle Bin");
    expect(en.confirm.deleteLessonPlanDesc).toContain("30 days");
    expect(en.confirm.deleteAnnouncementDesc).toContain("30 days");

    expect(zhCN.nav.teacher.recycleBin).toBe("回收站");
    expect(en.nav.teacher.recycleBin).toBe("Recycle Bin");
  });

  it("wires Recycle Bin into teacher navigation, router, command palette, and workspace", () => {
    expect(VALID_TABS_BY_ROLE.teacher.has("recycle-bin")).toBe(true);

    const appShellSrc = readClientFile("components/AppShell.tsx");
    expect(appShellSrc).toContain('id: "recycle-bin"');
    expect(appShellSrc).toContain("t.nav.teacher.recycleBin");

    const workspaceSrc = readClientFile("views/TeacherWorkspace.tsx");
    expect(workspaceSrc).toContain('activeTab === "recycle-bin"');
    expect(workspaceSrc).toContain("<RecycleBinPanel");

    const cmdSrc = readClientFile("components/CommandCenterDialog.tsx");
    expect(cmdSrc).toContain('"recycle-bin"');
  });

  it("integrates Draft Guard and Recycle Bin undo toast into all 3 teacher authoring editors", () => {
    const editors = [
      "components/teacher/AssignmentsGradingPanel.tsx",
      "components/teacher/LessonPrepStudio.tsx",
      "components/teacher/AnnouncementsPanel.tsx",
    ];

    for (const file of editors) {
      const src = readClientFile(file);
      expect(src).toContain("useTeacherDraftGuard");
      expect(src).toContain("DraftRecoveryBanner");
      expect(src).toContain("clearDraft()");
      expect(src).toContain("restoreRecycleBinItem");
      expect(src).toContain("deletedToBinToast");
    }
  });
});
