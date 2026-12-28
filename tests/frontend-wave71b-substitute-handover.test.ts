import { describe, expect, it } from "vitest";
import type { AvailableTeacherItem } from "../src/shared/types";
import {
  groupAvailableTeachers,
  parseHandoverEntityId,
} from "../src/client/features/teacher/SubstituteHandoverPackSheet";
import { resolveTeacherPrefillRoute } from "../src/client/features/workspaces/TeacherWorkbench";

describe("Wave 71B: substitute handover deep-link & available teacher grouping", () => {
  it("parses handover:<overrideId>:<classId> entity IDs cleanly", () => {
    expect(parseHandoverEntityId("handover:ov-123:cls-456")).toEqual({
      overrideId: "ov-123",
      classId: "cls-456",
    });
    expect(parseHandoverEntityId("handover:ov-only")).toEqual({
      overrideId: "ov-only",
      classId: undefined,
    });
    expect(parseHandoverEntityId("handover:")).toBeNull();
    expect(parseHandoverEntityId("assignment:asg-1")).toBeNull();
    expect(parseHandoverEntityId("")).toBeNull();
    expect(parseHandoverEntityId(null)).toBeNull();
  });

  it("resolves teacher notification deep-link to timetable + handover drawer + target class", () => {
    const resolved = resolveTeacherPrefillRoute({
      tab: "classes:timetable",
      entityId: "handover:ov-999:cls-math-1",
    });
    expect(resolved).toEqual({
      tab: "timetable",
      classId: "cls-math-1",
      handoverOverrideId: "ov-999",
      formKey: undefined,
    });
  });

  it("groups available teachers into recommended_same_subject > available_other > conflicted", () => {
    const teachers: AvailableTeacherItem[] = [
      {
        id: "t-same",
        displayName: "王数学",
        displayNameEn: "Wang Math",
        email: "wang@school.edu",
        role: "teacher",
        subjects: ["数学"],
        available: true,
        sameSubject: true,
        recommendationGroup: "recommended_same_subject",
        dailySlotCount: 2,
        conflicts: [],
      },
      {
        id: "t-other",
        displayName: "李物理",
        displayNameEn: "Li Physics",
        email: "li@school.edu",
        role: "teacher",
        subjects: ["物理"],
        available: true,
        sameSubject: false,
        recommendationGroup: "available_other",
        dailySlotCount: 1,
        conflicts: [],
      },
      {
        id: "t-busy",
        displayName: "张忙碌",
        displayNameEn: "Zhang Busy",
        email: "zhang@school.edu",
        role: "teacher",
        subjects: ["数学"],
        available: false,
        sameSubject: true,
        recommendationGroup: "conflicted",
        dailySlotCount: 4,
        conflicts: [
          {
            classId: "c-2",
            className: "高一(2)班",
            subject: "数学",
            startTime: "08:55",
            endTime: "09:40",
            source: "base_slot",
          },
        ],
      },
    ];

    const grouped = groupAvailableTeachers(teachers);
    expect(grouped.recommendedSameSubject.map((t) => t.id)).toEqual(["t-same"]);
    expect(grouped.availableOther.map((t) => t.id)).toEqual(["t-other"]);
    expect(grouped.conflicted.map((t) => t.id)).toEqual(["t-busy"]);
  });
});
