import { describe, expect, it } from "vitest";
import type { ClassAttendanceResponse, TimetableSlot } from "../src/shared/types";
import {
  buildAttendanceRollCallEntries,
  buildSlotByCellKeyMap,
  buildTimetableCellKey,
  mergeDisplayPeriods,
  normalizeTimetablePeriod,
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
