import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SchoolClassSummary, TimetableSlot } from "../src/shared/types";
import {
  useTeacherDraftGuard,
  type UseTeacherDraftGuardOptions,
  type UseTeacherDraftGuardResult,
} from "../src/client/hooks/useTeacherDraftGuard";
import {
  readTeacherDraft,
  writeTeacherDraft,
  type TeacherDraftKeyScope,
} from "../src/client/lib/teacher-draft-guard";
import {
  buildAssignmentDraftEntityId,
  isAssignmentDraftDirty,
  normalizeRestoredAssignmentDraft,
  type TeacherAssignmentDraftData,
} from "../src/client/features/teacher/TeacherAssignmentsView";
import { parseTimetableCsvText, parseTimetableSheet } from "../src/client/lib/timetable-import";
import {
  applySubjectTeacherMapToSlots,
  buildDefaultSubjectTeacherMap,
} from "../src/client/features/teacher/TeacherAttendanceTimetableView";

type EventListenerFn = (event: unknown) => void;

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function installHookTestEnv() {
  const storage = createMemoryStorage();
  const windowListeners = new Map<string, Set<EventListenerFn>>();
  const docListeners = new Map<string, Set<EventListenerFn>>();

  const miniDoc = {
    nodeType: 9,
    visibilityState: "visible" as "visible" | "hidden",
    activeElement: null,
    createElement(tag: string) {
      return {
        nodeType: 1,
        tagName: tag.toUpperCase(),
        childNodes: [] as unknown[],
        ownerDocument: miniDoc,
        appendChild(child: unknown) {
          this.childNodes.push(child);
          return child;
        },
        removeChild(child: unknown) {
          const idx = this.childNodes.indexOf(child);
          if (idx >= 0) this.childNodes.splice(idx, 1);
          return child;
        },
        insertBefore(child: unknown) {
          this.childNodes.push(child);
          return child;
        },
        addEventListener() {
          // noop
        },
        removeEventListener() {
          // noop
        },
      };
    },
    createTextNode(text: string) {
      return { nodeType: 3, nodeValue: text, ownerDocument: miniDoc };
    },
    createComment(text: string) {
      return { nodeType: 8, nodeValue: text, ownerDocument: miniDoc };
    },
    addEventListener(type: string, fn: EventListenerFn) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: EventListenerFn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatch(type: string, event: unknown = {}) {
      for (const fn of docListeners.get(type) ?? []) {
        fn(event);
      }
    },
  };

  class DummyIFrameElement {}

  const miniWin = {
    document: miniDoc,
    localStorage: storage,
    HTMLIFrameElement: DummyIFrameElement,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener(type: string, fn: EventListenerFn) {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: EventListenerFn) {
      windowListeners.get(type)?.delete(fn);
    },
    dispatch(type: string, event: unknown = {}) {
      for (const fn of windowListeners.get(type) ?? []) {
        fn(event);
      }
    },
  };

  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
  const prevIFrame = (globalThis as Record<string, unknown>).HTMLIFrameElement;

  (globalThis as Record<string, unknown>).window = miniWin;
  (globalThis as Record<string, unknown>).document = miniDoc;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as Record<string, unknown>).HTMLIFrameElement = DummyIFrameElement;

  return {
    storage,
    miniWin,
    miniDoc,
    container: miniDoc.createElement("div"),
    cleanup() {
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
      (globalThis as Record<string, unknown>).HTMLIFrameElement = prevIFrame;
    },
  };
}

const MOCK_CLASSES: SchoolClassSummary[] = [
  {
    id: "cls_8a",
    className: "初二（1）班",
    classNameEn: "Grade 8 Class 1",
    stage: "middle",
    gradeLevel: 8,
    academicYear: "2026-2027",
    subject: "数学",
    homeroomTeacherId: "tch_homeroom_1",
    studentCount: 40,
  },
  {
    id: "cls_8b",
    className: "初二（2）班",
    classNameEn: "Grade 8 Class 2",
    stage: "middle",
    gradeLevel: 8,
    academicYear: "2026-2027",
    subject: "英语",
    homeroomTeacherId: "tch_homeroom_2",
    studentCount: 38,
  },
];

describe("Wave 60C: 教师草稿保护防覆盖与卸载落盘 (useTeacherDraftGuard)", () => {
  let env: ReturnType<typeof installHookTestEnv>;
  let root: Root | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    env = installHookTestEnv();
    root = createRoot(env.container as unknown as Element);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    vi.useRealTimers();
    env.cleanup();
  });

  it("存在 pendingDraft 待恢复横幅时暂停 500ms 自动保存及 unload/pagehide/visibilitychange 写入，恢复后重新启用", async () => {
    const scope: TeacherDraftKeyScope = {
      userId: "tch_1",
      schoolId: "sch_1",
      entityType: "assignment",
      entityId: "new:cls_8a",
    };
    writeTeacherDraft(scope, { title: "原始未提交草稿" }, env.storage);

    const hookBox: { current: UseTeacherDraftGuardResult<{ title: string }> | null } = {
      current: null,
    };
    const onRestore = vi.fn();

    function Harness(props: UseTeacherDraftGuardOptions<{ title: string }>) {
      hookBox.current = useTeacherDraftGuard(props);
      return null;
    }

    await act(async () => {
      root?.render(
        createElement(Harness, {
          enabled: true,
          userId: "tch_1",
          schoolId: "sch_1",
          entityType: "assignment",
          entityId: "new:cls_8a",
          data: { title: "" },
          isDirty: false,
          onRestore,
        }),
      );
    });

    expect(hookBox.current?.pendingDraft?.data).toEqual({ title: "原始未提交草稿" });

    // 教师在未处理恢复横幅前误触输入
    await act(async () => {
      root?.render(
        createElement(Harness, {
          enabled: true,
          userId: "tch_1",
          schoolId: "sch_1",
          entityType: "assignment",
          entityId: "new:cls_8a",
          data: { title: "误触输入的几个字" },
          isDirty: true,
          onRestore,
        }),
      );
    });

    // 超过 1 秒后仍不得覆盖本地待恢复草稿
    await act(async () => {
      vi.advanceTimersByTime(1500);
    });
    expect(readTeacherDraft<{ title: string }>(scope, env.storage)?.data).toEqual({
      title: "原始未提交草稿",
    });

    // 触发 beforeunload / pagehide / visibilitychange 同样不得覆盖
    env.miniWin.dispatch("beforeunload", { preventDefault: vi.fn() });
    env.miniWin.dispatch("pagehide", {});
    env.miniDoc.visibilityState = "hidden";
    env.miniDoc.dispatch("visibilitychange", {});
    expect(readTeacherDraft<{ title: string }>(scope, env.storage)?.data).toEqual({
      title: "原始未提交草稿",
    });

    // 点击恢复草稿
    await act(async () => {
      hookBox.current?.restorePendingDraft();
    });
    expect(onRestore).toHaveBeenCalledWith({ title: "原始未提交草稿" });
    expect(hookBox.current?.pendingDraft).toBeNull();

    // 恢复后的新编辑在 500ms 后正常落盘
    await act(async () => {
      root?.render(
        createElement(Harness, {
          enabled: true,
          userId: "tch_1",
          schoolId: "sch_1",
          entityType: "assignment",
          entityId: "new:cls_8a",
          data: { title: "恢复后继续完善的新标题" },
          isDirty: true,
          onRestore,
        }),
      );
    });
    await act(async () => {
      vi.advanceTimersByTime(550);
    });
    expect(readTeacherDraft<{ title: string }>(scope, env.storage)?.data).toEqual({
      title: "恢复后继续完善的新标题",
    });
  });

  it("200ms 内切换 scopeKey、关闭抽屉（enabled=false）或卸载组件时同步落盘未满 500ms 的脏修改", async () => {
    const scopeA: TeacherDraftKeyScope = {
      userId: "tch_1",
      schoolId: "sch_1",
      entityType: "assignment",
      entityId: "new:cls_8a",
    };
    const scopeB: TeacherDraftKeyScope = {
      userId: "tch_1",
      schoolId: "sch_1",
      entityType: "assignment",
      entityId: "new:cls_8b",
    };

    function Harness(props: UseTeacherDraftGuardOptions<{ title: string }>) {
      useTeacherDraftGuard(props);
      return null;
    }

    // 1. 在 A 班编辑并仅等待 200ms 后切换到 B 班 -> 同步落盘 A 班
    await act(async () => {
      root?.render(
        createElement(Harness, {
          enabled: true,
          userId: "tch_1",
          schoolId: "sch_1",
          entityType: "assignment",
          entityId: "new:cls_8a",
          data: { title: "A 班快速输入未满500ms" },
          isDirty: true,
        }),
      );
    });
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(readTeacherDraft<{ title: string }>(scopeA, env.storage)).toBeNull();

    await act(async () => {
      root?.render(
        createElement(Harness, {
          enabled: true,
          userId: "tch_1",
          schoolId: "sch_1",
          entityType: "assignment",
          entityId: "new:cls_8b",
          data: { title: "" },
          isDirty: false,
        }),
      );
    });
    expect(readTeacherDraft<{ title: string }>(scopeA, env.storage)?.data).toEqual({
      title: "A 班快速输入未满500ms",
    });

    // 2. 在 B 班编辑并在 150ms 内关闭抽屉（enabled=false） -> 同步落盘 B 班
    await act(async () => {
      root?.render(
        createElement(Harness, {
          enabled: true,
          userId: "tch_1",
          schoolId: "sch_1",
          entityType: "assignment",
          entityId: "new:cls_8b",
          data: { title: "B 班关闭抽屉前修改" },
          isDirty: true,
        }),
      );
    });
    await act(async () => {
      vi.advanceTimersByTime(150);
    });
    await act(async () => {
      root?.render(
        createElement(Harness, {
          enabled: false,
          userId: "tch_1",
          schoolId: "sch_1",
          entityType: "assignment",
          entityId: "new:cls_8b",
          data: { title: "B 班关闭抽屉前修改" },
          isDirty: true,
        }),
      );
    });
    expect(readTeacherDraft<{ title: string }>(scopeB, env.storage)?.data).toEqual({
      title: "B 班关闭抽屉前修改",
    });
  });

  it("提交后调用 clearDraft 并立即关闭抽屉不会在清理阶段回写草稿", async () => {
    const scope: TeacherDraftKeyScope = {
      userId: "tch_1",
      schoolId: "sch_1",
      entityType: "assignment",
      entityId: "new:cls_8a",
    };
    const hookBox: { current: UseTeacherDraftGuardResult<{ title: string }> | null } = {
      current: null,
    };

    function Harness(props: UseTeacherDraftGuardOptions<{ title: string }>) {
      hookBox.current = useTeacherDraftGuard(props);
      return null;
    }

    await act(async () => {
      root?.render(
        createElement(Harness, {
          enabled: true,
          userId: "tch_1",
          schoolId: "sch_1",
          entityType: "assignment",
          entityId: "new:cls_8a",
          data: { title: "即将提交的作业" },
          isDirty: true,
        }),
      );
    });

    await act(async () => {
      hookBox.current?.clearDraft();
      root?.render(
        createElement(Harness, {
          enabled: false,
          userId: "tch_1",
          schoolId: "sch_1",
          entityType: "assignment",
          entityId: "new:cls_8a",
          data: { title: "即将提交的作业" },
          isDirty: true,
        }),
      );
    });

    expect(readTeacherDraft<{ title: string }>(scope, env.storage)).toBeNull();
  });
});

describe("Wave 60C: 作业草稿跨班隔离与完整字段持久化", () => {
  it("新建作业 entityId 包含班级维度隔离，编辑态保留作业 ID", () => {
    expect(buildAssignmentDraftEntityId(null, "cls_8a")).toBe("new:cls_8a");
    expect(buildAssignmentDraftEntityId(null, "cls_8b")).toBe("new:cls_8b");
    expect(buildAssignmentDraftEntityId(null, "")).toBe("new:unassigned");
    expect(buildAssignmentDraftEntityId("asg_101", "cls_8a")).toBe("asg_101");
  });

  it("完整字段纳入脏检查与恢复逻辑，并向下兼容缺失新字段的旧版 version:1 草稿", () => {
    const baseline = normalizeRestoredAssignmentDraft(null, "2026-12-30T21:00");
    const edited: TeacherAssignmentDraftData = {
      ...baseline,
      titleZh: "二次函数综合练习",
      gradeReleasePolicy: "manual",
      targetMode: "groups",
      selectedTargetGroupIds: ["grp_1", "grp_2"],
      selectedTargetStudentIds: [],
      textbookId: "tb_math_9",
      chapterId: "ch_22",
      lateWindowMinutes: 30,
      lateDeductPercent: 10,
      timeLimitGraceSeconds: 60,
      attachmentKey: "uploads/exam-22.pdf",
    };

    expect(isAssignmentDraftDirty(baseline, baseline)).toBe(false);
    expect(isAssignmentDraftDirty(edited, baseline)).toBe(true);
    expect(
      isAssignmentDraftDirty({ ...baseline, gradeReleasePolicy: "manual" }, baseline),
    ).toBe(true);
    expect(
      isAssignmentDraftDirty({ ...baseline, textbookId: "tb_math_9" }, baseline),
    ).toBe(true);
    expect(
      isAssignmentDraftDirty({ ...baseline, lateWindowMinutes: 15 }, baseline),
    ).toBe(true);
    expect(
      isAssignmentDraftDirty({ ...baseline, attachmentKey: "att_1" }, baseline),
    ).toBe(true);

    // 完整草稿恢复无损还原
    const restoredFull = normalizeRestoredAssignmentDraft(edited, "2026-12-30T21:00");
    expect(restoredFull).toEqual(edited);

    // 旧版 version:1 草稿仅包含基础字段时安全补全默认值
    const legacyV1Draft = {
      titleZh: "旧版草稿标题",
      descriptionZh: "旧版说明",
      dueAt: "2026-12-31T21:00",
      maxScore: "100",
      status: "draft" as const,
    };
    const restoredLegacy = normalizeRestoredAssignmentDraft(legacyV1Draft, "2026-12-30T21:00");
    expect(restoredLegacy.titleZh).toBe("旧版草稿标题");
    expect(restoredLegacy.gradeReleasePolicy).toBe("immediate");
    expect(restoredLegacy.targetMode).toBe("all");
    expect(restoredLegacy.selectedTargetGroupIds).toEqual([]);
    expect(restoredLegacy.selectedTargetStudentIds).toEqual([]);
    expect(restoredLegacy.textbookId).toBe("");
    expect(restoredLegacy.chapterId).toBe("");
    expect(restoredLegacy.lateWindowMinutes).toBe(0);
    expect(restoredLegacy.lateDeductPercent).toBe(0);
    expect(restoredLegacy.timeLimitGraceSeconds).toBe(0);
    expect(restoredLegacy.attachmentKey).toBe("");
  });
});

describe("Wave 60C: 二维矩阵课表超 10 节外推、强制选班与学科教师映射", () => {
  it("导入 12 节无时间段矩阵课表时，第 11、12 节按 10 分钟课间 + 45 分钟课时单调外推且标注 inferredPeriods", () => {
    const csvLines = [
      "节次,周一,周二,周三,周四,周五",
      "第1节,语文,数学,英语,物理,数学",
      "第2节,数学,英语,语文,数学,语文",
      "第3节,英语,物理,数学,语文,英语",
      "第4节,物理,化学,历史,英语,化学",
      "第5节,生物,地理,政治,化学,物理",
      "第6节,体育,音乐,美术,信息,班会",
      "第7节,数学,语文,物理,英语,数学",
      "第8节,英语,数学,化学,语文,物理",
      "第9节,语文,数学,英语,物理,化学",
      "第10节,晚自习一,晚自习一,晚自习一,晚自习一,晚自习一",
      "第11节,晚自习二,晚自习二,晚自习二,晚自习二,晚自习二",
      "第12节,晚自习三,晚自习三,晚自习三,晚自习三,晚自习三",
    ].join("\n");

    const parsed = parseTimetableCsvText(csvLines, {
      classes: MOCK_CLASSES,
      targetClassId: "cls_8a",
    });

    expect(parsed.format).toBe("matrix");
    expect(parsed.errors).toEqual([]);
    expect(parsed.replaceClassIds).toEqual(["cls_8a"]);

    const p10 = parsed.slots.find((s) => s.periodLabel === "第10节");
    const p11 = parsed.slots.find((s) => s.periodLabel === "第11节");
    const p12 = parsed.slots.find((s) => s.periodLabel === "第12节");

    expect(p10?.startTime).toBe("19:55");
    expect(p10?.endTime).toBe("20:40");
    expect(p10?.timeInferred).toBeUndefined();

    expect(p11?.startTime).toBe("20:50");
    expect(p11?.endTime).toBe("21:35");
    expect(p11?.timeInferred).toBe(true);

    expect(p12?.startTime).toBe("21:45");
    expect(p12?.endTime).toBe("22:30");
    expect(p12?.timeInferred).toBe(true);

    // 绝不回退 08:00-08:45 导致与第 1 节冲突
    const p11Slots = parsed.slots.filter((s) => s.periodLabel === "第11节");
    expect(p11Slots.every((s) => s.startTime !== "08:00")).toBe(true);

    expect(parsed.inferredPeriods).toEqual([
      { row: 12, periodLabel: "第11节", startTime: "20:50", endTime: "21:35" },
      { row: 13, periodLabel: "第12节", startTime: "21:45", endTime: "22:30" },
    ]);
  });

  it("超 10 节自动外推超过 23:59 时记录 INVALID_TIME_RANGE 错误", () => {
    const rows: string[][] = [
      ["节次", "周一", "周二"],
      ...Array.from({ length: 14 }, (_, idx) => [`第${idx + 1}节`, "语文", "数学"]),
    ];

    const parsed = parseTimetableSheet(rows, {
      classes: MOCK_CLASSES,
      targetClassId: "cls_8a",
    });

    // 第13节 22:40-23:25 合法；第14节 23:35-24:20 超 23:59 报错
    expect(parsed.slots.some((s) => s.periodLabel === "第13节" && s.endTime === "23:25")).toBe(true);
    expect(parsed.slots.some((s) => s.periodLabel === "第14节")).toBe(false);
    expect(parsed.errors.some((e) => e.code === "INVALID_TIME_RANGE" && e.row === 15)).toBe(true);
  });

  it("未传 targetClassId 时返回 UNKNOWN_CLASS 错误且绝不静默兜底 options.classes[0]", () => {
    const csv = "节次,周一,周二\n第1节,语文,数学";
    const parsedEmpty = parseTimetableCsvText(csv, {
      classes: MOCK_CLASSES,
      targetClassId: "",
    });
    expect(parsedEmpty.slots).toEqual([]);
    expect(parsedEmpty.replaceClassIds).toEqual([]);
    expect(parsedEmpty.errors).toHaveLength(1);
    expect(parsedEmpty.errors[0]?.code).toBe("UNKNOWN_CLASS");

    const parsedUndefined = parseTimetableCsvText(csv, {
      classes: MOCK_CLASSES,
    });
    expect(parsedUndefined.slots).toEqual([]);
    expect(parsedUndefined.replaceClassIds).toEqual([]);
    expect(parsedUndefined.errors[0]?.code).toBe("UNKNOWN_CLASS");
  });

  it("支持 subjectTeacherMap 替换任课教师、输出去重 subjects，并按历史排课 -> 班主任兜底推导映射", () => {
    const csv = "节次,周一,周二,周三\n第1节,语文,数学,英语\n第2节,数学,物理,语文";
    const parsed = parseTimetableCsvText(csv, {
      classes: MOCK_CLASSES,
      targetClassId: "cls_8a",
      subjectTeacherMap: {
        数学: "tch_math_01",
        英语: "tch_eng_02",
      },
    });

    expect(parsed.subjects).toEqual(["语文", "数学", "英语", "物理"]);
    const mathSlots = parsed.slots.filter((s) => s.subject === "数学");
    expect(mathSlots.every((s) => s.teacherUserId === "tch_math_01")).toBe(true);
    const engSlots = parsed.slots.filter((s) => s.subject === "英语");
    expect(engSlots.every((s) => s.teacherUserId === "tch_eng_02")).toBe(true);
    // 未映射的科目回退至目标班级班主任
    const chineseSlots = parsed.slots.filter((s) => s.subject === "语文");
    expect(chineseSlots.every((s) => s.teacherUserId === "tch_homeroom_1")).toBe(true);

    // 历史排课优先 -> 本校排课 -> 班主任回退
    const classSlots: TimetableSlot[] = [
      {
        id: "slot_1",
        classId: "cls_8a",
        teacherUserId: "tch_math_cls",
        dayOfWeek: "Mon",
        periodLabel: "第1节",
        startTime: "08:00",
        endTime: "08:45",
        subject: "数学",
        room: "301",
        note: "",
        createdAt: "2026-12-20T08:00:00Z",
        updatedAt: "2026-12-20T08:00:00Z",
      },
    ];
    const schoolSlots: TimetableSlot[] = [
      ...classSlots,
      {
        id: "slot_2",
        classId: "cls_8b",
        teacherUserId: "tch_phy_school",
        dayOfWeek: "Tue",
        periodLabel: "第2节",
        startTime: "08:55",
        endTime: "09:40",
        subject: "物理",
        room: "实验室",
        note: "",
        createdAt: "2026-12-20T08:00:00Z",
        updatedAt: "2026-12-20T08:00:00Z",
      },
    ];

    const defaults = buildDefaultSubjectTeacherMap({
      subjects: ["数学", "物理", "语文"],
      classSlots,
      schoolSlots,
      homeroomTeacherId: "tch_homeroom_1",
    });

    expect(defaults["数学"]).toEqual({ teacherUserId: "tch_math_cls", source: "class_history" });
    expect(defaults["物理"]).toEqual({ teacherUserId: "tch_phy_school", source: "school_history" });
    expect(defaults["语文"]).toEqual({
      teacherUserId: "tch_homeroom_1",
      source: "homeroom_fallback",
    });

    const updatedSlots = applySubjectTeacherMapToSlots(parsed.slots, {
      语文: "tch_cn_99",
      数学: "tch_math_01",
    });
    expect(
      updatedSlots.filter((s) => s.subject === "语文").every((s) => s.teacherUserId === "tch_cn_99"),
    ).toBe(true);

    // 静态核对：课表导入弹窗不包含 classes[0]?.id 兜底且包含强制选班占位文案
    const timetableViewSrc = readFileSync(
      resolve(__dirname, "../src/client/features/teacher/TeacherAttendanceTimetableView.tsx"),
      "utf8",
    );
    expect(timetableViewSrc).toContain("请选择目标班级");
    expect(timetableViewSrc).toContain("timetable-subject-teacher-map");
    expect(timetableViewSrc).not.toContain("targetClassId: importTargetClassId || classes[0]");
  });
});
