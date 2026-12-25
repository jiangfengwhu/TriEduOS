import { afterEach, describe, expect, it, vi } from "vitest";
import { en } from "../src/client/i18n/dictionaries/en";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import { listSchoolTimetable } from "../src/client/lib/api";
import {
  buildBulkOverwritePreview,
  buildDefaultAutoScheduleConfigs,
  normalizeSchoolTimetableResponse,
} from "../src/client/lib/timetable-utils";
import type { SchoolClassSummary, TimetableSlot } from "../src/shared/types";

describe("School Timetable API Contract & Frontend Guardrails", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("serializes classId, teacherUserId, teacherName, and room in listSchoolTimetable", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ slots: [], teachers: [], rooms: [] }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await listSchoolTimetable({
      classId: "cls_1",
      teacherUserId: "usr_t1",
      teacherName: "林梅",
      room: "教学楼301",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const requestedUrl = String(fetchMock.mock.calls[0][0]);
    const parsed = new URL(requestedUrl, "http://localhost");
    expect(parsed.pathname).toBe("/api/school/timetable");
    expect(parsed.searchParams.get("classId")).toBe("cls_1");
    expect(parsed.searchParams.get("teacherUserId")).toBe("usr_t1");
    expect(parsed.searchParams.get("teacherName")).toBe("林梅");
    expect(parsed.searchParams.get("room")).toBe("教学楼301");
  });

  it("normalizes missing or malformed teachers/rooms without throwing TypeError", () => {
    const sampleSlots: TimetableSlot[] = [
      {
        id: "tt_1",
        classId: "cls_1",
        className: "八年级(1)班",
        teacherUserId: "usr_t1",
        teacherName: "林梅",
        dayOfWeek: "Mon",
        periodLabel: "第1节",
        startTime: "08:00",
        endTime: "08:45",
        subject: "数学",
        room: "教学楼301",
        note: "",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
      {
        id: "tt_2",
        classId: "cls_2",
        className: "八年级(2)班",
        teacherUserId: "usr_t2",
        teacherName: "",
        dayOfWeek: "Tue",
        periodLabel: "第2节",
        startTime: "08:55",
        endTime: "09:40",
        subject: "英语",
        room: "  ",
        note: "",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ];

    // Legacy backend omitting teachers and rooms
    const derived = normalizeSchoolTimetableResponse({
      slots: sampleSlots,
      teachers: undefined,
      rooms: undefined,
    });
    expect(derived.slots).toHaveLength(2);
    expect(derived.teachers).toEqual(["usr_t2", "林梅"].sort());
    expect(derived.rooms).toEqual(["教学楼301"]);

    // Completely empty/null payload
    const empty = normalizeSchoolTimetableResponse(null);
    expect(empty.slots).toEqual([]);
    expect(empty.teachers).toEqual([]);
    expect(empty.rooms).toEqual([]);
  });

  it("derives default auto-schedule configs from real classes without hardcoded Math/Room-101", () => {
    const classes: SchoolClassSummary[] = [
      {
        id: "cls_8a",
        stage: "middle",
        gradeLevel: 8,
        className: "八年级(1)班",
        classNameEn: "Grade 8 Class 1",
        subject: "物理",
        academicYear: "2026-2027",
        homeroomTeacherId: "usr_t1",
        studentCount: 40,
      },
      {
        id: "cls_8b",
        stage: "middle",
        gradeLevel: 8,
        className: "八年级(2)班",
        classNameEn: "Grade 8 Class 2",
        subject: "",
        academicYear: "2026-2027",
        homeroomTeacherId: "usr_t2",
        studentCount: 38,
      },
    ];
    const existingSlots: TimetableSlot[] = [
      {
        id: "tt_1",
        classId: "cls_8a",
        teacherUserId: "usr_t1",
        teacherName: "林梅",
        dayOfWeek: "Mon",
        periodLabel: "第1节",
        startTime: "08:00",
        endTime: "08:45",
        subject: "物理",
        room: "理化实验室201",
        note: "",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ];

    const configs = buildDefaultAutoScheduleConfigs(classes, existingSlots, 6);
    expect(configs).toHaveLength(2);
    expect(configs[0].subject).toBe("物理");
    expect(configs[0].room).toBe("理化实验室201");
    expect(configs[0].teacherLabel).toBe("林梅");
    expect(configs[1].subject).toBe("");
    expect(configs[1].room).toBe("");
    for (const cfg of configs) {
      expect(cfg.subject).not.toBe("Math");
      expect(cfg.room).not.toMatch(/^Room-10\d$/);
    }
  });

  it("computes affected class lesson count diffs and 3D conflict checks for bulk overwrite preview", () => {
    const classes: SchoolClassSummary[] = [
      {
        id: "cls_8a",
        stage: "middle",
        gradeLevel: 8,
        className: "八年级(1)班",
        classNameEn: "Grade 8 Class 1",
        subject: "数学",
        academicYear: "2026-2027",
        homeroomTeacherId: "usr_t1",
        studentCount: 40,
      },
      {
        id: "cls_8b",
        stage: "middle",
        gradeLevel: 8,
        className: "八年级(2)班",
        classNameEn: "Grade 8 Class 2",
        subject: "英语",
        academicYear: "2026-2027",
        homeroomTeacherId: "usr_t2",
        studentCount: 38,
      },
    ];
    const existing: TimetableSlot[] = [
      {
        id: "tt_old_1",
        classId: "cls_8a",
        teacherUserId: "usr_t1",
        dayOfWeek: "Mon",
        periodLabel: "第1节",
        startTime: "08:00",
        endTime: "08:45",
        subject: "数学",
        room: "301",
        note: "",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
      {
        id: "tt_old_2",
        classId: "cls_8a",
        teacherUserId: "usr_t1",
        dayOfWeek: "Tue",
        periodLabel: "第1节",
        startTime: "08:00",
        endTime: "08:45",
        subject: "数学",
        room: "301",
        note: "",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
      // Untouched class slot that will conflict with incoming room 302 on Mon 08:00-08:45
      {
        id: "tt_untouched",
        classId: "cls_8b",
        teacherUserId: "usr_t2",
        dayOfWeek: "Mon",
        periodLabel: "第1节",
        startTime: "08:00",
        endTime: "08:45",
        subject: "英语",
        room: "302",
        note: "",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ];

    const incoming = [
      {
        classId: "cls_8a",
        teacherUserId: "usr_t1",
        dayOfWeek: "Mon" as const,
        periodLabel: "第1节",
        startTime: "08:00",
        endTime: "08:45",
        subject: "数学",
        room: "302",
      },
      {
        classId: "cls_8a",
        teacherUserId: "usr_t1",
        dayOfWeek: "Wed" as const,
        periodLabel: "第2节",
        startTime: "08:55",
        endTime: "09:40",
        subject: "数学",
        room: "301",
      },
      {
        classId: "cls_8a",
        teacherUserId: "usr_t1",
        dayOfWeek: "Thu" as const,
        periodLabel: "第3节",
        startTime: "10:00",
        endTime: "10:45",
        subject: "数学",
        room: "301",
      },
    ];

    const preview = buildBulkOverwritePreview(existing, incoming, ["cls_8a"], classes);
    expect(preview.affectedClasses).toEqual([
      {
        classId: "cls_8a",
        className: "八年级(1)班",
        existingCount: 2,
        incomingCount: 3,
      },
    ]);
    expect(preview.totalExistingCount).toBe(2);
    expect(preview.totalIncomingCount).toBe(3);
    expect(preview.conflicts).toHaveLength(1);
    expect(preview.conflicts[0].type).toBe("room");
  });

  it("keeps timetable scheduling i18n copy free of internal solver jargon", () => {
    const forbidden = /\b(Timefold|YALPS|MRV|Hard|Soft)\b/i;
    const keys = Object.keys(zhCN.loop7).filter(
      (k) => k.startsWith("autoSchedule") || k.startsWith("yalpsQuota") || k.startsWith("quotaStatus") || k.startsWith("bulkConfirm"),
    ) as Array<keyof typeof zhCN.loop7>;

    for (const key of keys) {
      expect(zhCN.loop7[key], `zhCN.loop7.${key}`).not.toMatch(forbidden);
      expect(en.loop7[key], `en.loop7.${key}`).not.toMatch(forbidden);
    }
  });
});
