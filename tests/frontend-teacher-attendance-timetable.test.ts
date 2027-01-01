import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type {
  ClassAttendanceResponse,
  TimetableDateOverride,
  TimetableSlot,
} from "../src/shared/types";
import {
  buildAttendanceDateSlots,
  buildAttendanceRollCallEntries,
  buildSlotByCellKeyMap,
  buildTimetableCellKey,
  getDayOfWeekFromDateString,
  mergeDisplayPeriods,
  normalizeTimetablePeriod,
  pickDefaultAttendanceSlotId,
  refreshAfterLeaveBatchCommit,
} from "../src/client/features/teacher/TeacherAttendanceTimetableView";

function makeSlot(overrides: Partial<TimetableSlot>): TimetableSlot {
  return {
    id: overrides.id ?? "slot_1",
    classId: overrides.classId ?? "cls_mid_8a",
    teacherUserId: overrides.teacherUserId ?? "usr_teacher_1",
    dayOfWeek: overrides.dayOfWeek ?? "Mon",
    periodLabel: overrides.periodLabel ?? "第1节",
    startTime: overrides.startTime ?? "08:30",
    endTime: overrides.endTime ?? "09:15",
    subject: overrides.subject ?? "数学",
    room: overrides.room ?? "教学楼 302",
    note: overrides.note ?? "",
    createdAt: overrides.createdAt ?? "2026-12-28T00:00:00Z",
    updatedAt: overrides.updatedAt ?? "2026-12-28T00:00:00Z",
  };
}

describe("TeacherAttendanceTimetableView — 进班点名花名册回退与合并", () => {
  it("新日期 records 为空但 students 非空时，自动回退花名册并默认预填 present", () => {
    const response: ClassAttendanceResponse = {
      classId: "cls_mid_8a",
      date: "2026-12-28",
      students: [
        {
          studentId: "stu_1",
          displayName: "林晓宇",
          displayNameEn: "Lin Xiaoyu",
          email: "stu1@school.edu",
          studentNo: "202601",
          status: "active",
        },
        {
          studentId: "stu_2",
          displayName: "陈思涵",
          displayNameEn: "Chen Sihan",
          email: "stu2@school.edu",
          studentNo: "202602",
          status: "active",
        },
      ],
      records: [],
    };

    const entries = buildAttendanceRollCallEntries(response);
    expect(entries).toEqual([
      {
        studentId: "stu_1",
        studentName: "林晓宇",
        studentNameEn: "Lin Xiaoyu",
        status: "present",
        hasRecord: false,
      },
      {
        studentId: "stu_2",
        studentName: "陈思涵",
        studentNameEn: "Chen Sihan",
        status: "present",
        hasRecord: false,
      },
    ]);

    // 模拟一键全勤与批量提交 payload 构造
    const submissionRecords = entries.map((entry) => ({
      studentUserId: entry.studentId,
      status: entry.status,
    }));
    expect(submissionRecords).toEqual([
      { studentUserId: "stu_1", status: "present" },
      { studentUserId: "stu_2", status: "present" },
    ]);
  });

  it("部分学生已批准请假（excused）与未点名学生共存时保留已有状态，并兼容历史 records 中的转出学生", () => {
    const response: ClassAttendanceResponse = {
      classId: "cls_mid_8a",
      date: "2026-12-28",
      students: [
        {
          studentId: "stu_1",
          displayName: "林晓宇",
          displayNameEn: "Lin Xiaoyu",
          email: "stu1@school.edu",
        },
        {
          studentId: "stu_2",
          displayName: "陈思涵",
          displayNameEn: "Chen Sihan",
          email: "stu2@school.edu",
        },
      ],
      records: [
        {
          id: "att_1",
          studentId: "stu_1",
          studentName: "林晓宇",
          studentNameEn: "Lin Xiaoyu",
          recordDate: "2026-12-28",
          status: "excused",
          noteZh: "家长请假已批准",
          noteEn: "Approved leave",
        },
        {
          id: "att_old",
          studentId: "stu_transferred",
          studentName: "周子昂",
          studentNameEn: "Zhou Ziang",
          recordDate: "2026-12-28",
          status: "late",
          noteZh: "转班前历史考勤",
          noteEn: "Historical record",
        },
      ],
    };

    const entries = buildAttendanceRollCallEntries(response);
    expect(entries).toEqual([
      {
        studentId: "stu_1",
        studentName: "林晓宇",
        studentNameEn: "Lin Xiaoyu",
        status: "excused",
        hasRecord: true,
      },
      {
        studentId: "stu_2",
        studentName: "陈思涵",
        studentNameEn: "Chen Sihan",
        status: "present",
        hasRecord: false,
      },
      {
        studentId: "stu_transferred",
        studentName: "周子昂",
        studentNameEn: "Zhou Ziang",
        status: "late",
        hasRecord: true,
      },
    ]);
  });

  it("真正空班级（students 与 records 均为空或数据为 null）时维持空态", () => {
    expect(buildAttendanceRollCallEntries(null)).toEqual([]);
    expect(buildAttendanceRollCallEntries(undefined)).toEqual([]);
    expect(
      buildAttendanceRollCallEntries({
        classId: "cls_empty",
        date: "2026-12-28",
        students: [],
        records: [],
      }),
    ).toEqual([]);
  });
});

describe("TeacherAttendanceTimetableView — 周课表节次规范化去重与网格匹配", () => {
  it("normalizeTimetablePeriod 正确解析中英文及双语节次标签，并保留非编号自定义节次", () => {
    expect(normalizeTimetablePeriod("第1节")).toEqual({
      key: "period:1",
      label: "第1节",
      periodNumber: 1,
    });
    expect(normalizeTimetablePeriod("第1节 / P1")).toEqual({
      key: "period:1",
      label: "第1节",
      periodNumber: 1,
    });
    expect(normalizeTimetablePeriod("  P2 ")).toEqual({
      key: "period:2",
      label: "第2节",
      periodNumber: 2,
    });
    expect(normalizeTimetablePeriod("Period 3")).toEqual({
      key: "period:3",
      label: "第3节",
      periodNumber: 3,
    });
    expect(normalizeTimetablePeriod("  早读  ")).toEqual({
      key: "custom:早读",
      label: "早读",
      periodNumber: null,
    });
    expect(normalizeTimetablePeriod("晚自习1")).toEqual({
      key: "custom:晚自习1",
      label: "晚自习1",
      periodNumber: null,
    });
  });

  it("双语节次标签（第1节 / P1、第2节 / P2）与默认 PERIODS 合并去重，保留后端实际时间与纯中文标签", () => {
    const slots: TimetableSlot[] = [
      makeSlot({
        id: "slot_mon_p1",
        dayOfWeek: "Mon",
        periodLabel: "第1节 / P1",
        startTime: "08:30",
        endTime: "09:15",
        subject: "数学",
      }),
      makeSlot({
        id: "slot_tue_p1",
        dayOfWeek: "Tue",
        periodLabel: "P1",
        startTime: "08:30",
        endTime: "09:15",
        subject: "语文",
      }),
      makeSlot({
        id: "slot_mon_p2",
        dayOfWeek: "Mon",
        periodLabel: "第2节 / P2",
        startTime: "09:25",
        endTime: "10:10",
        subject: "英语",
      }),
    ];

    const periods = mergeDisplayPeriods(slots);
    expect(periods).toHaveLength(6);
    expect(periods.map((p) => p.label)).toEqual([
      "第1节",
      "第2节",
      "第3节",
      "第4节",
      "第5节",
      "第6节",
    ]);
    expect(periods[0]).toMatchObject({
      key: "period:1",
      label: "第1节",
      start: "08:30",
      end: "09:15",
    });
    expect(periods[1]).toMatchObject({
      key: "period:2",
      label: "第2节",
      start: "09:25",
      end: "10:10",
    });
    // 未被后端槽位覆盖的第3节保持默认模板时间
    expect(periods[2]).toMatchObject({
      key: "period:3",
      label: "第3节",
      start: "10:00",
      end: "10:45",
    });
  });

  it("slotByCellKey 按规范化节次键匹配双语排课，且保留非编号自定义节次按时间排序", () => {
    const slots: TimetableSlot[] = [
      makeSlot({
        id: "slot_morning",
        dayOfWeek: "Mon",
        periodLabel: " 早读 ",
        startTime: "07:30",
        endTime: "07:50",
        subject: "语文晨读",
      }),
      makeSlot({
        id: "slot_p1_bilingual",
        dayOfWeek: "Mon",
        periodLabel: "第1节 / P1",
        startTime: "08:30",
        endTime: "09:15",
        subject: "数学",
      }),
      makeSlot({
        id: "slot_evening",
        dayOfWeek: "Thu",
        periodLabel: "晚自习",
        startTime: "19:00",
        endTime: "20:00",
        subject: "综合答疑",
      }),
    ];

    const periods = mergeDisplayPeriods(slots);
    expect(periods.map((p) => p.label)).toEqual([
      "早读",
      "第1节",
      "第2节",
      "第3节",
      "第4节",
      "第5节",
      "第6节",
      "晚自习",
    ]);

    const slotMap = buildSlotByCellKeyMap(slots);
    expect(slotMap.get(buildTimetableCellKey("Mon", "第1节"))?.id).toBe("slot_p1_bilingual");
    expect(slotMap.get(buildTimetableCellKey("Mon", "P1"))?.id).toBe("slot_p1_bilingual");
    expect(slotMap.get(buildTimetableCellKey("Mon", "早读"))?.id).toBe("slot_morning");
    expect(slotMap.get(buildTimetableCellKey("Thu", "晚自习"))?.id).toBe("slot_evening");
  });
});

function makeOverride(overrides: Partial<TimetableDateOverride>): TimetableDateOverride {
  return {
    id: overrides.id ?? "ov_1",
    schoolId: overrides.schoolId ?? "sch_1",
    classId: overrides.classId ?? "cls_mid_8a",
    baseSlotId: overrides.baseSlotId ?? null,
    overrideDate: overrides.overrideDate ?? "2026-12-30",
    overrideType: overrides.overrideType ?? "substitute",
    teacherUserId: overrides.teacherUserId ?? "usr_teacher_2",
    periodLabel: overrides.periodLabel ?? "第1节",
    startTime: overrides.startTime ?? "08:00",
    endTime: overrides.endTime ?? "08:45",
    subject: overrides.subject ?? "数学",
    room: overrides.room ?? "302",
    reason: overrides.reason ?? "",
    createdBy: overrides.createdBy ?? "usr_teacher_1",
    createdAt: overrides.createdAt ?? "2026-12-28T00:00:00Z",
    updatedAt: overrides.updatedAt ?? "2026-12-28T00:00:00Z",
  };
}

describe("TeacherAttendanceTimetableView — 按节次点名课表联动与自动默认", () => {
  it("getDayOfWeekFromDateString 本地解析 YYYY-MM-DD 为对应星期", () => {
    expect(getDayOfWeekFromDateString("2026-12-28")).toBe("Mon");
    expect(getDayOfWeekFromDateString("2026-12-30")).toBe("Wed");
    expect(getDayOfWeekFromDateString("2027-01-03")).toBe("Sun");
    expect(getDayOfWeekFromDateString("invalid")).toBeNull();
  });

  it("buildAttendanceDateSlots 按所选日期星期过滤课节、叠加调/代/停课标记并按 startTime 升序排列", () => {
    const slots: TimetableSlot[] = [
      makeSlot({
        id: "slot_wed_p4",
        dayOfWeek: "Wed",
        periodLabel: "第4节",
        startTime: "10:55",
        endTime: "11:40",
        subject: "物理",
      }),
      makeSlot({
        id: "slot_wed_p1",
        dayOfWeek: "Wed",
        periodLabel: "第1节",
        startTime: "08:00",
        endTime: "08:45",
        subject: "语文",
      }),
      makeSlot({
        id: "slot_wed_p2",
        dayOfWeek: "Wed",
        periodLabel: "第2节 / P2",
        startTime: "08:55",
        endTime: "09:40",
        subject: "数学",
      }),
      makeSlot({
        id: "slot_thu_p1",
        dayOfWeek: "Thu",
        periodLabel: "第1节",
        startTime: "08:00",
        endTime: "08:45",
        subject: "英语",
      }),
    ];

    const overrides: TimetableDateOverride[] = [
      makeOverride({
        id: "ov_cancel_p1",
        baseSlotId: "slot_wed_p1",
        overrideDate: "2026-12-30",
        overrideType: "cancelled",
        periodLabel: "第1节",
      }),
      makeOverride({
        id: "ov_reschedule_p4",
        baseSlotId: "slot_wed_p4",
        overrideDate: "2026-12-30",
        overrideType: "reschedule",
        periodLabel: "第4节",
        startTime: "10:15",
        endTime: "11:00",
        subject: "物理实验",
      }),
    ];

    const result = buildAttendanceDateSlots(slots, overrides, "2026-12-30");
    expect(result.map((r) => r.slotId)).toEqual(["slot_wed_p1", "slot_wed_p2", "slot_wed_p4"]);
    expect(result[0]).toMatchObject({
      slotId: "slot_wed_p1",
      isCancelled: true,
      overrideLabel: "停课",
    });
    expect(result[0]?.displayLabel).toContain("（停课）");
    expect(result[1]).toMatchObject({
      slotId: "slot_wed_p2",
      periodLabel: "第2节",
      isCancelled: false,
      overrideLabel: null,
    });
    expect(result[2]).toMatchObject({
      slotId: "slot_wed_p4",
      startTime: "10:15",
      endTime: "11:00",
      subject: "物理实验",
      overrideLabel: "调课",
    });
    expect(result[2]?.displayLabel).toContain("（调课）");

    // 无排课日期（周日）返回空数组
    expect(buildAttendanceDateSlots(slots, overrides, "2027-01-03")).toEqual([]);
  });

  it("pickDefaultAttendanceSlotId 今日自动匹配当前或下一节非停课课节，非今日或无排课回落全天汇总", () => {
    const slots: TimetableSlot[] = [
      makeSlot({
        id: "slot_p1",
        dayOfWeek: "Wed",
        periodLabel: "第1节",
        startTime: "08:00",
        endTime: "08:45",
        subject: "语文",
      }),
      makeSlot({
        id: "slot_p2",
        dayOfWeek: "Wed",
        periodLabel: "第2节",
        startTime: "08:55",
        endTime: "09:40",
        subject: "数学",
      }),
      makeSlot({
        id: "slot_p4",
        dayOfWeek: "Wed",
        periodLabel: "第4节",
        startTime: "10:55",
        endTime: "11:40",
        subject: "物理",
      }),
    ];
    const overrides: TimetableDateOverride[] = [
      makeOverride({
        id: "ov_cancel_p1",
        baseSlotId: "slot_p1",
        overrideDate: "2026-12-30",
        overrideType: "cancelled",
      }),
    ];
    const daySlots = buildAttendanceDateSlots(slots, overrides, "2026-12-30");

    // 今日 08:10：第1节已停课，自动跳过并选中下一节第2节
    expect(pickDefaultAttendanceSlotId(daySlots, "2026-12-30", new Date(2026, 11, 30, 8, 10))).toBe(
      "slot_p2",
    );
    // 今日 09:10：正处于第2节时间段
    expect(pickDefaultAttendanceSlotId(daySlots, "2026-12-30", new Date(2026, 11, 30, 9, 10))).toBe(
      "slot_p2",
    );
    // 今日 10:00：课间自动选中下一节第4节
    expect(
      pickDefaultAttendanceSlotId(daySlots, "2026-12-30", new Date(2026, 11, 30, 10, 0)),
    ).toBe("slot_p4");
    // 今日 16:00：课节已全部结束，回落当日最近一节
    expect(
      pickDefaultAttendanceSlotId(daySlots, "2026-12-30", new Date(2026, 11, 30, 16, 0)),
    ).toBe("slot_p4");
    // 非今日日期回落全天汇总
    expect(pickDefaultAttendanceSlotId(daySlots, "2026-12-30", new Date(2026, 11, 31, 9, 10))).toBe(
      "",
    );
    // 无排课日期回落全天汇总
    expect(pickDefaultAttendanceSlotId([], "2027-01-03", new Date(2027, 0, 3, 9, 10))).toBe("");
  });

  it("refreshAfterLeaveBatchCommit 在选中课节时透传 timetableSlotId", async () => {
    const fetchLeaves = vi.fn().mockResolvedValue({ leaveRequests: [] });
    const fetchAttendance = vi.fn().mockResolvedValue({
      classId: "cls_mid_8a",
      date: "2026-12-30",
      students: [],
      records: [],
    });

    await refreshAfterLeaveBatchCommit({
      classId: "cls_mid_8a",
      decision: "approved",
      approvedItems: [{ startDate: "2026-12-30", endDate: "2026-12-30" }],
      attendanceDate: "2026-12-30",
      timetableSlotId: "slot_wed_p2",
      fetchLeaves,
      fetchAttendance,
    });

    expect(fetchAttendance).toHaveBeenCalledWith("cls_mid_8a", {
      date: "2026-12-30",
      timetableSlotId: "slot_wed_p2",
    });
  });

  it("源码护栏：考勤工具栏具备课节选择器、透传 timetableSlotId/periodLabel 且使用 rules=\"none\"", () => {
    const src = readFileSync(
      resolve(__dirname, "../src/client/features/teacher/TeacherAttendanceTimetableView.tsx"),
      "utf8",
    );
    expect(src).toContain('data-testid="attendance-slot-select"');
    expect(src).toContain("timetableSlotId: selectedAttendanceSlot.slotId");
    expect(src).toContain("periodLabel: selectedAttendanceSlot.periodLabel");
    expect(src).toContain("exportClassAttendanceCsv");
    expect(src).toContain('rules="none" seed="attendance-rollcall-paper"');
  });
});
