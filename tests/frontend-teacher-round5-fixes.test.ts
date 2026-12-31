import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { StudentProfile360ScoreItem } from "../src/shared/types";
import {
  formatProfile360ScoreDisplay,
  getClassCardStatusStampText,
} from "../src/client/features/teacher/TeacherClassesView";
import { formatTimetableOverrideSummary } from "../src/client/features/teacher/TeacherAttendanceTimetableView";

describe("Round 5 teacher workbench bug fixes & UI readability", () => {
  describe("1. Student 360° profile recent scores formatting", () => {
    it("formats backend standard fields (studentScore / classAvgPercent) cleanly without undefined or NaN", () => {
      const graded: StudentProfile360ScoreItem = {
        assignmentId: "asg_1",
        titleZh: "力学综合周测",
        titleEn: "Mechanics Weekly Quiz",
        assignmentType: "quiz",
        dueAt: "2026-12-30T10:00:00Z",
        maxScore: 100,
        status: "graded",
        studentScore: 78,
        studentPercent: 78,
        classAvgScore: 89,
        classAvgPercent: 89,
      };
      const out = formatProfile360ScoreDisplay(graded);
      expect(out).toEqual({
        scoreText: "78/100",
        hasScore: true,
        classAvgText: "班均 89%",
        hasClassAvg: true,
      });
      expect(out.scoreText).not.toContain("undefined");
      expect(out.classAvgText).not.toContain("NaN");
    });

    it("handles zero score, submitted-pending-grade, unsubmitted, and missing class average gracefully", () => {
      const zeroScore: StudentProfile360ScoreItem = {
        assignmentId: "asg_zero",
        titleZh: "零分边界测试",
        titleEn: "Zero Score",
        assignmentType: "homework",
        dueAt: "2026-12-30T10:00:00Z",
        maxScore: 100,
        status: "graded",
        studentScore: 0,
        classAvgScore: 74,
        classAvgPercent: null,
      };
      expect(formatProfile360ScoreDisplay(zeroScore)).toEqual({
        scoreText: "0/100",
        hasScore: true,
        classAvgText: "班均 74%",
        hasClassAvg: true,
      });

      const unsubmitted: StudentProfile360ScoreItem = {
        assignmentId: "asg_pending",
        titleZh: "未提交作业",
        titleEn: "Pending",
        assignmentType: "homework",
        dueAt: "2026-12-31T10:00:00Z",
        maxScore: 100,
        status: "pending",
        studentScore: null,
        classAvgScore: null,
        classAvgPercent: null,
      };
      expect(formatProfile360ScoreDisplay(unsubmitted)).toEqual({
        scoreText: "未提交",
        hasScore: false,
        classAvgText: "班均 —",
        hasClassAvg: false,
      });

      const waitingGrade: StudentProfile360ScoreItem = {
        assignmentId: "asg_sub",
        titleZh: "已提交待批改",
        titleEn: "Submitted",
        assignmentType: "homework",
        dueAt: "2026-12-31T10:00:00Z",
        maxScore: 100,
        status: "submitted",
        studentScore: undefined,
        classAvgPercent: undefined,
      };
      expect(formatProfile360ScoreDisplay(waitingGrade)).toEqual({
        scoreText: "待批改",
        hasScore: false,
        classAvgText: "班均 —",
        hasClassAvg: false,
      });
    });
  });

  describe("2. Substitute override modal removes exposed (__auto__) sentinel", () => {
    it("does not display internal (__auto__) string to users in TeacherAttendanceTimetableView", () => {
      const src = readFileSync(
        resolve(process.cwd(), "src/client/features/teacher/TeacherAttendanceTimetableView.tsx"),
        "utf8",
      );
      expect(src).not.toContain("（__auto__）");
      expect(src).toContain('"自动匹配本班最新教案"');
    });
  });

  describe("3. Home-school letters loading state prevents empty state flash", () => {
    it("wires loading state and Chinese loadingText into MessageTimelineBubbleList in TeacherMessagesView", () => {
      const msgSrc = readFileSync(
        resolve(process.cwd(), "src/client/features/teacher/TeacherMessagesView.tsx"),
        "utf8",
      );
      expect(msgSrc).toContain("loading={isThreadLoading}");
      expect(msgSrc).toContain('loadingText="正在加载家校书信记录..."');
      expect(msgSrc).toContain("loadedThreadKey");

      const listSrc = readFileSync(
        resolve(process.cwd(), "src/client/features/messaging/MessageTimelineBubbleList.tsx"),
        "utf8",
      );
      expect(listSrc).toContain('data-testid="thread-messages-loading"');
    });
  });

  describe("4. Class roster & leave approval localization and unlined paper readability", () => {
    it("localizes class archive card stamp text to Chinese by default and English for en locale", () => {
      expect(getClassCardStatusStampText(false, true, 32, "zh-CN")).toBe("当前选中");
      expect(getClassCardStatusStampText(true, false, 32, "zh-CN")).toBe("已归档");
      expect(getClassCardStatusStampText(false, false, 32, "zh-CN")).toBe("32人");

      expect(getClassCardStatusStampText(false, true, 32, "en")).toBe("SELECTED");
      expect(getClassCardStatusStampText(true, false, 32, "en")).toBe("ARCHIVED");
      expect(getClassCardStatusStampText(false, false, 32, "en")).toBe("32 students");
    });

    it("removes misaligned ledger/ruled lines from roster table and leave approval queue/cards", () => {
      const classesSrc = readFileSync(
        resolve(process.cwd(), "src/client/features/teacher/TeacherClassesView.tsx"),
        "utf8",
      );
      expect(classesSrc).toContain('stock="paper" rules="none" seed={`roster-${activeClass.id}`}');
      expect(classesSrc).not.toContain('rules="ledger" seed={`roster-${activeClass.id}`}');

      const ttSrc = readFileSync(
        resolve(process.cwd(), "src/client/features/teacher/TeacherAttendanceTimetableView.tsx"),
        "utf8",
      );
      expect(ttSrc).toContain('stock="paper" rules="none" seed="leave-queue-paper"');
      expect(ttSrc).not.toContain('rules="ruled" seed="leave-queue-paper"');
      expect(ttSrc).toContain('data-testid={`leave-status-badge-${req.id}`}');
    });
  });

  describe("5. Five-day timetable slot override badge & tooltip", () => {
    it("formats clear Chinese badge labels and hover tooltips for substitute and cancelled overrides", () => {
      const sub = formatTimetableOverrideSummary({
        overrideDate: "2026-12-31",
        overrideType: "substitute",
        subject: "物理",
        teacherName: "张老师",
        room: "Lab-302",
        reason: "外出教研",
      });
      expect(sub.label).toBe("已调代课");
      expect(sub.isCancelled).toBe(false);
      expect(sub.tooltip).toBe("2026-12-31 已调代课 · 物理 · 代课：张老师 · 教室 Lab-302 · 原因：外出教研");

      const cancel = formatTimetableOverrideSummary({
        overrideDate: "2026-12-31",
        overrideType: "cancelled",
        subject: "物理",
        teacherName: "张老师",
        room: "Lab-302",
        reason: "期中考试",
      });
      expect(cancel.label).toBe("已停课");
      expect(cancel.isCancelled).toBe(true);
      expect(cancel.tooltip).toBe("2026-12-31 已停课 · 物理 · 教室 Lab-302 · 原因：期中考试");
    });

    it("renders compact readable Badge (text-xs / 12px) instead of tiny Stamp in timetable slots", () => {
      const ttSrc = readFileSync(
        resolve(process.cwd(), "src/client/features/teacher/TeacherAttendanceTimetableView.tsx"),
        "utf8",
      );
      expect(ttSrc).toContain('data-testid={`timetable-slot-override-badge-${slot.id}`}');
      expect(ttSrc).toContain("font-sans text-xs font-semibold leading-none");
      expect(ttSrc).not.toContain('text={ov.overrideType === "cancelled" ? "停课" : "调代课"}');
    });
  });
});
