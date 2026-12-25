import { describe, expect, it } from "vitest";
import type { ClassStudyGroup } from "../src/shared/types";
import {
  defaultDueDateTimeInput,
  formatLocalDateTimeInput,
  formatRemindMissingSummary,
  getDeadlinePresetValue,
  isoUtcToLocalDateTimeInput,
  localDateTimeInputToIsoUtc,
  matchStudyGroupsForLayer,
} from "../src/client/lib/assignment-deadline";

describe("assignment-deadline & targeting helpers (Wave 16)", () => {
  it("round-trips local datetime-local input to ISO UTC and back without T12:00:00Z hardcoding", () => {
    const localInput = "2026-05-18T21:30";
    const iso = localDateTimeInputToIsoUtc(localInput);
    expect(iso).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    // Round-trip back to local datetime-local must preserve exact YYYY-MM-DDTHH:mm
    expect(isoUtcToLocalDateTimeInput(iso)).toBe(localInput);
  });

  it("handles date-only fallback and rejects empty/invalid values", () => {
    const iso = localDateTimeInputToIsoUtc("2026-06-01");
    expect(isoUtcToLocalDateTimeInput(iso)).toBe("2026-06-01T21:30");
    expect(() => localDateTimeInputToIsoUtc("   ")).toThrow();
    expect(() => localDateTimeInputToIsoUtc("not-a-date")).toThrow();
    expect(isoUtcToLocalDateTimeInput(null)).toBe("");
    expect(isoUtcToLocalDateTimeInput("invalid")).toBe("");
  });

  it("computes default due datetime and all 3 deadline presets accurately", () => {
    // Wednesday 2026-05-13 14:15 local time
    const wed = new Date(2026, 4, 13, 14, 15, 0, 0);
    expect(defaultDueDateTimeInput(3, wed)).toBe("2026-05-16T21:30");
    expect(getDeadlinePresetValue("tonight2130", wed)).toBe("2026-05-13T21:30");
    expect(getDeadlinePresetValue("tomorrow2000", wed)).toBe("2026-05-14T20:00");
    // Upcoming Sunday is 2026-05-17
    expect(getDeadlinePresetValue("weekend2000", wed)).toBe("2026-05-17T20:00");

    // Sunday after 20:00 should roll to next Sunday
    const sunLate = new Date(2026, 4, 17, 20, 30, 0, 0);
    expect(getDeadlinePresetValue("weekend2000", sunLate)).toBe("2026-05-24T20:00");

    // Sunday before 20:00 stays on the same Sunday
    const sunEarly = new Date(2026, 4, 17, 10, 0, 0, 0);
    expect(getDeadlinePresetValue("weekend2000", sunEarly)).toBe("2026-05-17T20:00");

    expect(formatLocalDateTimeInput(sunEarly)).toBe("2026-05-17T10:00");
  });

  it("matches study groups by lesson-plan layerFilter tier", () => {
    const groups: ClassStudyGroup[] = [
      {
        id: "grp_f1",
        schoolId: "sch_1",
        classId: "cls_1",
        name: "基础夯实组 A",
        tier: "foundation",
        description: "",
        studentIds: ["stu_1", "stu_2"],
        createdBy: "tea_1",
        createdAt: "2026-05-01T00:00:00Z",
        updatedAt: "2026-05-01T00:00:00Z",
      },
      {
        id: "grp_s1",
        schoolId: "sch_1",
        classId: "cls_1",
        name: "标准进阶组",
        tier: "standard",
        description: "",
        studentIds: ["stu_3"],
        createdBy: "tea_1",
        createdAt: "2026-05-01T00:00:00Z",
        updatedAt: "2026-05-01T00:00:00Z",
      },
      {
        id: "grp_c1",
        schoolId: "sch_1",
        classId: "cls_1",
        name: "竞赛拓展组",
        tier: "challenge",
        description: "",
        studentIds: ["stu_4"],
        createdBy: "tea_1",
        createdAt: "2026-05-01T00:00:00Z",
        updatedAt: "2026-05-01T00:00:00Z",
      },
      {
        id: "grp_f2",
        schoolId: "sch_1",
        classId: "cls_1",
        name: "基础夯实组 B",
        tier: "foundation",
        description: "",
        studentIds: ["stu_5"],
        createdBy: "tea_1",
        createdAt: "2026-05-01T00:00:00Z",
        updatedAt: "2026-05-01T00:00:00Z",
      },
    ];

    expect(matchStudyGroupsForLayer(groups, "foundation")).toEqual(["grp_f1", "grp_f2"]);
    expect(matchStudyGroupsForLayer(groups, "standard")).toEqual(["grp_s1"]);
    expect(matchStudyGroupsForLayer(groups, "challenge")).toEqual(["grp_c1"]);
    expect(matchStudyGroupsForLayer(groups, "all")).toEqual([]);
    expect(matchStudyGroupsForLayer(groups, undefined)).toEqual([]);
  });

  it("formats dual-channel manual reminder feedback accurately", () => {
    const templates = {
      none: "All students submitted",
      dualSuccess: "Reminded {students} student(s) & {parents} parent(s) (skipped {skipped})",
    };

    expect(
      formatRemindMissingSummary(
        {
          assignmentId: "asg_1",
          remindedStudents: 0,
          remindedParents: 0,
          alreadyRemindedCount: 0,
          skippedWithoutParent: 0,
          remindedCount: 0,
          notifiedParents: 0,
          remindedStudentIds: [],
        },
        templates,
      ),
    ).toBe("All students submitted");

    expect(
      formatRemindMissingSummary(
        {
          assignmentId: "asg_1",
          remindedStudents: 3,
          remindedParents: 2,
          alreadyRemindedCount: 1,
          skippedWithoutParent: 1,
          remindedCount: 3,
          notifiedParents: 2,
          remindedStudentIds: ["s1", "s2", "s3"],
        },
        templates,
      ),
    ).toBe("Reminded 3 student(s) & 2 parent(s) (skipped 1)");
  });
});
