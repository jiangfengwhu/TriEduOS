import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HELP_ARTICLES,
  KEYBOARD_SHORTCUTS,
  TEACHER_ONBOARDING_STEPS,
  loadTeacherOnboardingProgress,
  saveTeacherOnboardingProgress,
  searchHelpArticles,
} from "../src/client/features/shell/help-content";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe("help-content", () => {
  beforeEach(() => {
    vi.stubGlobal("window", {
      localStorage: createMemoryStorage(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("filters help articles by role and pins activeTab matches first", () => {
    const teacherGradebookResults = searchHelpArticles("teacher", "gradebook", "");
    expect(teacherGradebookResults.length).toBeGreaterThan(0);
    // Should never leak student-only or parent-only articles into teacher view
    for (const item of teacherGradebookResults) {
      expect(["teacher", "all"]).toContain(item.article.role);
    }
    // Top result should be pinned for the active gradebook tab
    expect(teacherGradebookResults[0].isPinnedForTab).toBe(true);
    expect(teacherGradebookResults[0].article.tabIds).toContain("gradebook");
  });

  it("supports fast fuzzy keyword search across title, keywords, and steps", () => {
    const startedAt = performance.now();
    const results = searchHelpArticles("student", "assignments", "断网 提交");
    const elapsedMs = performance.now() - startedAt;

    expect(elapsedMs).toBeLessThan(200);
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].article.id).toBe("student-qs-submit-homework");
  });

  it("includes core shortcuts including Cmd+/ for help drawer", () => {
    const helpShortcut = KEYBOARD_SHORTCUTS.find((s) => s.id === "sc-help-feedback");
    expect(helpShortcut).toBeDefined();
    expect(helpShortcut?.keys).toEqual(["⌘", "/"]);
    expect(HELP_ARTICLES.length).toBeGreaterThanOrEqual(8);
    expect(TEACHER_ONBOARDING_STEPS.length).toBe(5);
  });

  it("persists teacher onboarding progress scoped by userId and schoolId", () => {
    saveTeacherOnboardingProgress("teacher-1", "school-a", {
      "create-class": true,
      "setup-timetable": false,
    });
    saveTeacherOnboardingProgress("teacher-1", "school-b", {
      "create-class": false,
    });

    expect(loadTeacherOnboardingProgress("teacher-1", "school-a")).toEqual({
      "create-class": true,
      "setup-timetable": false,
    });
    expect(loadTeacherOnboardingProgress("teacher-1", "school-b")).toEqual({
      "create-class": false,
    });
    expect(loadTeacherOnboardingProgress("teacher-2", "school-a")).toEqual({});
  });
});
