import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ParentOverviewTimelinePanel } from "../src/client/components/parent/ParentOverviewTimelinePanel";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import { I18nProvider } from "../src/client/i18n/context";
import { appendParentTimezoneParams } from "../src/client/lib/api";
import {
  buildTodayCompanionSummary,
  groupParentTimelineEvents,
  isAttendanceRecordForDate,
  isTimelineEventToday,
  resolveParentTodayDateKey,
  resolveTimelineEventDateKey,
} from "../src/client/lib/parent-hub";
import { ThemeProvider } from "../src/client/theme/context";
import type {
  AttendanceItem,
  ParentChildHubResponse,
  ParentTimelineEvent,
} from "../src/shared/types";

function makeAttendanceRecord(recordDate: string, status: AttendanceItem["status"] = "present"): AttendanceItem {
  return {
    id: `att-${recordDate}`,
    classId: "cls-1",
    studentId: "stu-1",
    studentName: "张宇涵",
    studentNameEn: "Yuhan Zhang",
    recordDate,
    status,
    noteZh: "",
    noteEn: "",
  };
}

function makeAttendanceTimelineEvent(
  recordDate: string,
  timestamp: string,
  badgeZh: string = "正常到校",
  badgeEn: string = "Present",
): ParentTimelineEvent {
  return {
    id: `tl_att_${recordDate}`,
    type: "attendance",
    timestamp,
    recordDate,
    titleZh: `考勤记录：${badgeZh}`,
    titleEn: `Attendance: ${badgeEn}`,
    detailZh: `${recordDate} 考勤状态：${badgeZh}`,
    detailEn: `Attendance on ${recordDate}: ${badgeEn}`,
    badgeZh,
    badgeEn,
    tone: "emerald",
    classId: "cls-1",
  };
}

describe("家长端跨时区考勤归一化与单一对账逻辑（UTC-8 / UTC+0 / UTC+8）", () => {
  it("appendParentTimezoneParams 正确注入 tz、clientDate 与 tzOffset 并兼容已有 query", () => {
    const sampleDate = new Date(2026, 11, 26, 17, 43, 0);
    const url1 = appendParentTimezoneParams("/parent/children/stu_1/hub", sampleDate);
    expect(url1).toContain("/parent/children/stu_1/hub?tz=");
    expect(url1).toContain("clientDate=2026-12-26");
    expect(url1).toContain(`tzOffset=${encodeURIComponent(String(sampleDate.getTimezoneOffset()))}`);

    const url2 = appendParentTimezoneParams("/parent/feed?foo=1", sampleDate);
    expect(url2).toContain("/parent/feed?foo=1&tz=");
    expect(url2).toContain("clientDate=2026-12-26");
  });

  it("跨日边界（UTC-8 / UTC+0 / UTC+8）下 buildTodayCompanionSummary 与 groupParentTimelineEvents 对今日考勤结论 100% 一致", () => {
    // 同一真实时刻 2026-12-27T01:43:00.000Z：
    // - UTC-8 本地日期为 2026-12-26
    // - UTC+0 本地日期为 2026-12-27
    // - UTC+8 本地日期为 2026-12-27
    const instant = new Date("2026-12-27T01:43:00.000Z");

    const scenarios: Array<{
      name: string;
      serverTodayDateKey: string;
      recordDate: string;
      eventTimestamp: string;
      expectIsToday: boolean;
    }> = [
      {
        name: "UTC-8 跨日边界：客户端今日 2026-12-26，服务端存在 2026-12-27 考勤记录（复现原同屏矛盾场景）",
        serverTodayDateKey: "2026-12-26",
        recordDate: "2026-12-27",
        // 即使旧时间戳落在 2026-12-27T01:43:00Z（UTC-8 本地是 12-26 17:43），显式 recordDate 仍确保不误归入“今天”
        eventTimestamp: "2026-12-27T01:43:00.000Z",
        expectIsToday: false,
      },
      {
        name: "UTC-8 当日已登记：客户端今日 2026-12-26，考勤记录 recordDate=2026-12-26",
        serverTodayDateKey: "2026-12-26",
        recordDate: "2026-12-26",
        eventTimestamp: "2026-12-26T16:30:00.000Z",
        expectIsToday: true,
      },
      {
        name: "UTC+0 当日已登记：客户端今日 2026-12-27，考勤记录 recordDate=2026-12-27",
        serverTodayDateKey: "2026-12-27",
        recordDate: "2026-12-27",
        eventTimestamp: "2026-12-27T01:43:00.000Z",
        expectIsToday: true,
      },
      {
        name: "UTC+8 当日已登记：客户端今日 2026-12-27，考勤记录 recordDate=2026-12-27",
        serverTodayDateKey: "2026-12-27",
        recordDate: "2026-12-27",
        eventTimestamp: "2026-12-27T00:30:00.000Z",
        expectIsToday: true,
      },
      {
        name: "UTC+8 昨日考勤：客户端今日 2026-12-27，考勤记录 recordDate=2026-12-26",
        serverTodayDateKey: "2026-12-27",
        recordDate: "2026-12-26",
        eventTimestamp: "2026-12-26T00:30:00.000Z",
        expectIsToday: false,
      },
    ];

    for (const sc of scenarios) {
      const attRec = makeAttendanceRecord(sc.recordDate, "present");
      const attEv = makeAttendanceTimelineEvent(sc.recordDate, sc.eventTimestamp);

      const summary = buildTodayCompanionSummary(
        {
          timetable: [],
          timetableOverrides: [],
          attendanceRecords: [attRec],
          assignments: [],
          todayDateKey: sc.serverTodayDateKey,
        },
        instant,
      );

      const todayKey = resolveParentTodayDateKey(sc.serverTodayDateKey, instant);
      const grouped = groupParentTimelineEvents([attEv], todayKey, instant);

      const summaryHasTodayAttendance = summary.todayAttendance !== null;
      const timelineHasTodayAttendance = grouped.today.some((e) => e.id === attEv.id);

      expect(summaryHasTodayAttendance, `${sc.name}: summary`).toBe(sc.expectIsToday);
      expect(timelineHasTodayAttendance, `${sc.name}: timeline`).toBe(sc.expectIsToday);
      expect(summaryHasTodayAttendance, `${sc.name}: top & bottom must agree`).toBe(
        timelineHasTodayAttendance,
      );
      expect(isAttendanceRecordForDate(attRec, todayKey)).toBe(sc.expectIsToday);
      expect(isTimelineEventToday(attEv, todayKey)).toBe(sc.expectIsToday);
    }
  });

  it("缺失 todayDateKey 与 recordDate 时平滑向后兼容回退到本地日期计算", () => {
    const localNow = new Date(2026, 5, 10, 14, 0, 0);
    expect(resolveParentTodayDateKey(undefined, localNow)).toBe("2026-06-10");
    expect(resolveParentTodayDateKey("invalid-date", localNow)).toBe("2026-06-10");

    const legacyEvent: ParentTimelineEvent = {
      id: "tl_att_legacy",
      type: "attendance",
      timestamp: localNow.toISOString(),
      titleZh: "考勤记录：正常到校",
      titleEn: "Attendance: Present",
      detailZh: "2026-06-10 考勤状态：正常到校",
      detailEn: "Attendance on 2026-06-10: Present",
      badgeZh: "正常到校",
      badgeEn: "Present",
      tone: "emerald",
    };
    expect(resolveTimelineEventDateKey(legacyEvent)).toBe("2026-06-10");
    const grouped = groupParentTimelineEvents([legacyEvent], "2026-06-10", localNow);
    expect(grouped.today).toHaveLength(1);
  });

  it("ParentOverviewTimelinePanel 渲染时不会出现顶部“今日待登记”与下方“今天”分组考勤同屏矛盾", () => {
    const hub: ParentChildHubResponse = {
      child: {
        studentId: "stu-1",
        displayName: "张宇涵",
        displayNameEn: "Yuhan Zhang",
        relationship: "father",
        className: "八年级2班",
        classNameEn: "Grade 8 Class 2",
      },
      enrolledClasses: [],
      attendanceSummary: {
        total: 1,
        present: 1,
        late: 0,
        absent: 0,
        excused: 0,
        rate: 100,
      },
      attendanceRecords: [makeAttendanceRecord("2026-12-27", "present")],
      assignmentSummary: {
        total: 0,
        completed: 0,
        graded: 0,
        pending: 0,
        returned: 0,
        averageScore: null,
      },
      assignments: [],
      mistakesSummary: {
        total: 0,
        mastered: 0,
        reviewing: 0,
        unmastered: 0,
        masteryRate: 100,
        bySubject: [],
      },
      timetable: [],
      timetableOverrides: [],
      announcements: [],
      timeline: [makeAttendanceTimelineEvent("2026-12-27", "2026-12-27T01:43:00.000Z")],
      todayDateKey: "2026-12-26",
    };

    const html = renderToStaticMarkup(
      createElement(
        ThemeProvider,
        null,
        createElement(
          I18nProvider,
          null,
          createElement(
            ConfirmProvider,
            null,
            createElement(ParentOverviewTimelinePanel, {
              hub,
              loading: false,
              hasLinkedChild: true,
              onChildLinked: async () => {},
            }),
          ),
        ),
      ),
    );

    // 顶部显示今日待登记，且时间轴不出现“今天”分组（该考勤归入“本周”）
    expect(html).toContain("今日待登记");
    expect(html).not.toContain(">今天<");
  });
});
