import { afterEach, describe, expect, it, vi } from "vitest";
import type { SchoolClassSummary } from "../src/shared/types";
import {
  clearAllStoredTeacherClassIds,
  getSyncedClassId,
  getTeacherSelectedClassStorageKey,
  readStoredTeacherClassId,
  removeStoredTeacherClassId,
  resolvePreferredClassId,
  resolveSelectedClassId,
  writeStoredTeacherClassId,
} from "../src/client/components/teacher/useSelectedClassId";
import { resolveInitialLessonPrepClass } from "../src/client/components/teacher/LessonPrepStudio";
import { resolveMessagesClassFilter } from "../src/client/components/teacher/TeacherMessagesPanel";
import { buildAgentContextPayload } from "../src/client/lib/agent-store";

function makeClass(overrides: Partial<SchoolClassSummary> & { id: string }): SchoolClassSummary {
  return {
    stage: "middle",
    gradeLevel: 8,
    className: "初中八年级（2）班",
    classNameEn: "Grade 8 Class 2",
    subject: "数学",
    academicYear: "2025-2026",
    studentCount: 0,
    ...overrides,
  };
}

function installMockLocalStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  const mockStorage: Storage = {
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
  vi.stubGlobal("window", { localStorage: mockStorage });
  return { store, mockStorage };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("resolvePreferredClassId & getSyncedClassId", () => {
  const emptyHighClass = makeClass({
    id: "cls_high_10a",
    stage: "high",
    gradeLevel: 10,
    className: "高中一年级（3）班",
    classNameEn: "Grade 10 Class 3",
    subject: "物理",
    studentCount: 0,
  });
  const activeMidClass = makeClass({
    id: "cls_mid_8a",
    stage: "middle",
    gradeLevel: 8,
    className: "初中八年级（2）班",
    classNameEn: "Grade 8 Class 2",
    subject: "数学",
    studentCount: 2,
  });
  const archivedClass = makeClass({
    id: "cls_archived_7a",
    gradeLevel: 7,
    className: "七年级（1）班",
    studentCount: 25,
    archivedAt: "2025-07-01T00:00:00Z",
  });

  it("prioritizes valid active storedClassId over preferredClassId and studentCount", () => {
    expect(
      resolvePreferredClassId({
        classes: [emptyHighClass, activeMidClass],
        preferredClassId: "cls_mid_8a",
        storedClassId: "cls_high_10a",
      }),
    ).toBe("cls_high_10a");
  });

  it("ignores archived or missing storedClassId and falls back to preferredClassId", () => {
    expect(
      resolvePreferredClassId({
        classes: [archivedClass, emptyHighClass, activeMidClass],
        preferredClassId: "cls_mid_8a",
        storedClassId: "cls_archived_7a",
      }),
    ).toBe("cls_mid_8a");

    expect(
      resolvePreferredClassId({
        classes: [emptyHighClass, activeMidClass],
        preferredClassId: "cls_mid_8a",
        storedClassId: "cls_deleted",
      }),
    ).toBe("cls_mid_8a");
  });

  it("falls back to first unarchived class with studentCount > 0 when preferredClassId is absent", () => {
    expect(
      resolvePreferredClassId({
        classes: [archivedClass, emptyHighClass, activeMidClass],
        preferredClassId: "",
        storedClassId: "",
      }),
    ).toBe("cls_mid_8a");
  });

  it("falls back to first unarchived class when all classes have 0 students, and '' when empty", () => {
    const empty2 = makeClass({ id: "cls_empty_2", studentCount: 0 });
    expect(
      resolvePreferredClassId({
        classes: [archivedClass, emptyHighClass, empty2],
      }),
    ).toBe("cls_high_10a");
    expect(resolvePreferredClassId({ classes: [] })).toBe("");
  });

  it("getSyncedClassId backfills preferred active class rather than empty classes[0]", () => {
    expect(
      getSyncedClassId({
        classes: [emptyHighClass, activeMidClass],
        selectedClassId: "",
        preferredClassId: "cls_mid_8a",
      }),
    ).toBe("cls_mid_8a");

    expect(
      getSyncedClassId({
        classes: [emptyHighClass, activeMidClass],
        selectedClassId: "cls_removed",
        resetOnMissing: true,
      }),
    ).toBe("cls_mid_8a");
  });
});

describe("teacher selectedClassId per-user localStorage isolation & fallback", () => {
  it("isolates stored class IDs by userId and clears all entries on logout/account switch", () => {
    const { store } = installMockLocalStorage({
      "unrelated:key": "keep-me",
    });

    writeStoredTeacherClassId("usr_teacher_1", "cls_mid_8a");
    writeStoredTeacherClassId("usr_teacher_2", "cls_high_10a");

    expect(readStoredTeacherClassId("usr_teacher_1")).toBe("cls_mid_8a");
    expect(readStoredTeacherClassId("usr_teacher_2")).toBe("cls_high_10a");
    expect(store.has(getTeacherSelectedClassStorageKey("usr_teacher_1"))).toBe(true);

    removeStoredTeacherClassId("usr_teacher_1");
    expect(readStoredTeacherClassId("usr_teacher_1")).toBe("");
    expect(readStoredTeacherClassId("usr_teacher_2")).toBe("cls_high_10a");

    clearAllStoredTeacherClassIds();
    expect(readStoredTeacherClassId("usr_teacher_2")).toBe("");
    expect(store.get("unrelated:key")).toBe("keep-me");
  });

  it("handles localStorage failures gracefully without throwing", () => {
    vi.stubGlobal("window", {
      localStorage: {
        get length() {
          throw new Error("SecurityError");
        },
        getItem() {
          throw new Error("SecurityError");
        },
        setItem() {
          throw new Error("QuotaExceededError");
        },
        removeItem() {
          throw new Error("SecurityError");
        },
        key() {
          throw new Error("SecurityError");
        },
      },
    });

    expect(readStoredTeacherClassId("usr_teacher_1")).toBe("");
    expect(() => writeStoredTeacherClassId("usr_teacher_1", "cls_mid_8a")).not.toThrow();
    expect(() => removeStoredTeacherClassId("usr_teacher_1")).not.toThrow();
    expect(() => clearAllStoredTeacherClassIds()).not.toThrow();
  });
});

describe("LessonPrepStudio initial class sync", () => {
  const emptyHighClass = makeClass({
    id: "cls_high_10a",
    stage: "high",
    gradeLevel: 10,
    className: "高中一年级（3）班",
    subject: "物理",
    studentCount: 0,
  });
  const activeMidClass = makeClass({
    id: "cls_mid_8a",
    stage: "middle",
    gradeLevel: 8,
    className: "初中八年级（2）班",
    subject: "数学",
    studentCount: 2,
  });

  it("initializes classId, gradeLevel, and subject from controlled active class instead of classes[0]", () => {
    const res = resolveInitialLessonPrepClass([emptyHighClass, activeMidClass], "cls_mid_8a");
    expect(res.classId).toBe("cls_mid_8a");
    expect(res.activeClass?.gradeLevel).toBe(8);
    expect(res.activeClass?.subject).toBe("数学");
  });

  it("falls back to first populated active class when controlledClassId is absent", () => {
    const res = resolveInitialLessonPrepClass([emptyHighClass, activeMidClass], "");
    expect(res.classId).toBe("cls_mid_8a");
    expect(res.activeClass?.gradeLevel).toBe(8);
  });
});

describe("TeacherMessagesPanel allowEmpty controlled sync boundary", () => {
  const classes = [
    makeClass({ id: "cls_mid_8a", studentCount: 2 }),
    makeClass({ id: "cls_high_10a", studentCount: 0 }),
  ];

  it("syncs with parent active class by default", () => {
    const controlled = resolveMessagesClassFilter({
      classes,
      controlledClassId: "cls_mid_8a",
      allClassesOverride: false,
    });
    expect(
      resolveSelectedClassId({
        classes,
        controlledClassId: controlled,
        localClassId: "",
        allowEmpty: true,
      }),
    ).toBe("cls_mid_8a");
  });

  it("preserves explicit 'all classes' empty selection without being overwritten by parent class", () => {
    const controlled = resolveMessagesClassFilter({
      classes,
      controlledClassId: "cls_mid_8a",
      allClassesOverride: true,
    });
    expect(controlled).toBe("");
    expect(
      resolveSelectedClassId({
        classes,
        controlledClassId: controlled,
        localClassId: "cls_mid_8a",
        allowEmpty: true,
      }),
    ).toBe("");
  });

  it("falls back to empty string when controlledClassId is not in classes", () => {
    expect(
      resolveMessagesClassFilter({
        classes,
        controlledClassId: "cls_archived_missing",
        allClassesOverride: false,
      }),
    ).toBe("");
  });
});

describe("Global AI AgentContextBridge consistency with resolved active class", () => {
  it("broadcasts resolved active classId and className rather than empty classes[0]", () => {
    const classes = [
      makeClass({ id: "cls_high_10a", className: "高中一年级（3）班", studentCount: 0 }),
      makeClass({ id: "cls_mid_8a", className: "初中八年级（2）班", studentCount: 2 }),
    ];

    const resolvedId = resolvePreferredClassId({
      classes,
      preferredClassId: "cls_mid_8a",
    });
    const activeClass = classes.find((c) => c.id === resolvedId);

    const { payload } = buildAgentContextPayload({
      role: "teacher",
      activeTab: "grading",
      layers: {
        "teacher-workspace": {
          classId: activeClass?.id,
          className: activeClass?.className,
        },
      },
    });

    expect(payload.classId).toBe("cls_mid_8a");
    expect(payload.className).toBe("初中八年级（2）班");
  });
});
