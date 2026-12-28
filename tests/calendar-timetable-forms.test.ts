import { describe, expect, it } from "vitest";
import {
  escapeIcsText,
  foldIcsLine,
  generateAssignmentsIcs,
  generateTimetableIcs,
} from "../src/client/lib/ics-export";
import {
  filterCalendarAssignments,
  type CalendarAssignmentItem,
} from "../src/client/features/shared/AssignmentDeadlineCalendar";

describe("RFC 5545 .ics export utilities", () => {
  it("escapes special RFC 5545 TEXT characters", () => {
    expect(escapeIcsText("Math; Unit 1, Part\\2\nBring ruler")).toBe(
      "Math\\; Unit 1\\, Part\\\\2\\nBring ruler",
    );
  });

  it("folds lines longer than 75 UTF-8 octets with CRLF + single space", () => {
    const longLine = "SUMMARY:" + "这是一段非常长的中文作业标题用来验证RFC5545折行规范是否满足75字节限制".repeat(2);
    const folded = foldIcsLine(longLine);
    const segments = folded.split("\r\n");
    expect(segments.length).toBeGreaterThan(1);
    const encoder = new TextEncoder();
    for (let i = 0; i < segments.length; i++) {
      expect(encoder.encode(segments[i]).length).toBeLessThanOrEqual(75);
      if (i > 0) {
        expect(segments[i].startsWith(" ")).toBe(true);
      }
    }
  });

  it("generates valid VCALENDAR/VEVENT payload for assignment deadlines", () => {
    const now = new Date("2026-09-01T08:00:00Z");
    const ics = generateAssignmentsIcs(
      [
        {
          id: "asg-1",
          titleZh: "二次函数综合练习, 第一讲",
          subject: "数学",
          className: "初三(1)班",
          dueAt: "2026-09-03T10:00:00Z",
          statusLabel: "待完成",
        },
        {
          id: "asg-invalid",
          titleZh: "无效日期",
          dueAt: "not-a-date",
        },
      ],
      { calendarName: "TriEduOS 作业日历", locale: "zh-CN", now },
    );

    expect(ics).toContain("BEGIN:VCALENDAR\r\n");
    expect(ics).toContain("VERSION:2.0\r\n");
    expect(ics).toContain("BEGIN:VEVENT\r\n");
    expect(ics).toContain("UID:assignment-asg-1@trieduos.local\r\n");
    expect(ics).toContain("SUMMARY:[数学] 二次函数综合练习\\, 第一讲\r\n");
    expect(ics).not.toContain("asg-invalid");
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });

  it("generates recurring weekly RRULE events for timetable slots", () => {
    const now = new Date("2026-09-01T08:00:00Z"); // Tuesday
    const ics = generateTimetableIcs(
      [
        {
          id: "slot-mon-1",
          dayOfWeek: "Mon",
          periodLabel: "第 1 节",
          startTime: "08:00",
          endTime: "08:45",
          subject: "物理",
          room: "实验楼 201",
          teacherName: "张老师",
          className: "高一(2)班",
        },
      ],
      { calendarName: "高一(2)班周课表", locale: "zh-CN", weeksCount: 16, now },
    );

    expect(ics).toContain("BEGIN:VEVENT\r\n");
    expect(ics).toContain("UID:timetable-slot-mon-1@trieduos.local\r\n");
    expect(ics).toContain("RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=16\r\n");
    expect(ics).toContain("LOCATION:实验楼 201\r\n");
    expect(ics).toContain("SUMMARY:物理 (高一(2)班)\r\n");
    expect(ics).toContain("END:VCALENDAR\r\n");
  });
});

describe("filterCalendarAssignments multi-dimensional filtering", () => {
  const now = new Date(2026, 8, 10, 10, 0, 0); // 2026-09-10 10:00 local

  const sampleItems: CalendarAssignmentItem[] = [
    {
      id: "1",
      titleZh: "逾期数学作业",
      subject: "数学",
      className: "初二(1)班",
      dueAt: new Date(2026, 8, 8, 18, 0, 0).toISOString(),
      status: "pending",
      statusLabelZh: "待完成",
      statusLabelEn: "Pending",
      isCompleted: false,
      isOverdue: true,
    },
    {
      id: "2",
      titleZh: "今日语文作文",
      subject: "语文",
      className: "初二(1)班",
      dueAt: new Date(2026, 8, 10, 20, 0, 0).toISOString(),
      status: "pending",
      statusLabelZh: "待完成",
      statusLabelEn: "Pending",
      isCompleted: false,
      isOverdue: false,
    },
    {
      id: "3",
      titleZh: "三天后英语阅读",
      subject: "英语",
      className: "初二(2)班",
      dueAt: new Date(2026, 8, 13, 18, 0, 0).toISOString(),
      status: "submitted",
      statusLabelZh: "已提交",
      statusLabelEn: "Submitted",
      isCompleted: true,
      isOverdue: false,
    },
    {
      id: "4",
      titleZh: "月底数学月考复习",
      subject: "数学",
      className: "初二(1)班",
      dueAt: new Date(2026, 8, 25, 18, 0, 0).toISOString(),
      status: "graded",
      statusLabelZh: "已批改",
      statusLabelEn: "Graded",
      isCompleted: true,
      isOverdue: false,
    },
  ];

  it("filters by subject, className, and status", () => {
    const res = filterCalendarAssignments(
      sampleItems,
      { subject: "数学", className: "初二(1)班", status: "graded", dueRange: "all" },
      now,
    );
    expect(res.map((x) => x.id)).toEqual(["4"]);
  });

  it("filters overdue items correctly (excludes completed)", () => {
    const res = filterCalendarAssignments(
      sampleItems,
      { subject: "all", className: "all", status: "all", dueRange: "overdue" },
      now,
    );
    expect(res.map((x) => x.id)).toEqual(["1"]);
  });

  it("filters today and next7d ranges accurately", () => {
    const todayRes = filterCalendarAssignments(
      sampleItems,
      { subject: "all", className: "all", status: "all", dueRange: "today" },
      now,
    );
    expect(todayRes.map((x) => x.id)).toEqual(["2"]);

    const next7Res = filterCalendarAssignments(
      sampleItems,
      { subject: "all", className: "all", status: "all", dueRange: "next7d" },
      now,
    );
    expect(next7Res.map((x) => x.id)).toEqual(["2", "3"]);
  });
});
