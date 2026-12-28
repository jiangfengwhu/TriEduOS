import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { InkProvider } from "../src/client/lib/ink/react";
import {
  ENCOURAGEMENT_HIGHLIGHT_DURATION_MS,
  resolveEncouragementFocusTarget,
} from "../src/client/features/student/StudentOverviewView";
import {
  BehaviorLogEncouragementBadge,
  StudentProfile360LoopbackCard,
} from "../src/client/features/teacher/StudentProfile360LoopbackCard";
import type {
  ClassroomHighlightItem,
  ParentEncouragementItem,
  StudentProfile360BehaviorLog,
  StudentProfile360HomeSchoolLoopback,
} from "../src/shared/types";

const ROOT = resolve(process.cwd());

function renderWithInk(node: React.ReactElement): string {
  return renderToStaticMarkup(React.createElement(InkProvider, { children: node }));
}

describe("师家生正向激励与伴学回流闭环（Wave 54D 前端验证）", () => {
  describe("1. 学生端通知直达总览页鼓励卡片与 2 秒高亮定位", () => {
    const sampleHighlights: ClassroomHighlightItem[] = [
      {
        id: "cbl_hl_1",
        classId: "cls_mid_8a",
        className: "八年级(1)班",
        classNameEn: "Grade 8 Class 1",
        teacherName: "林梅",
        teacherNameEn: "Ms. Lin",
        labelZh: "积极发言",
        labelEn: "Active Participation",
        delta: 2,
        comment: "一次函数斜率推导清晰",
        createdAt: "2026-12-27T08:00:00Z",
        encouragement: {
          totalCount: 1,
          flowerCount: 1,
          heartCount: 0,
          clapCount: 0,
          recentNotes: [],
        },
      },
    ];

    const sampleEncouragements: ParentEncouragementItem[] = [
      {
        id: "enc_asg_1",
        schoolId: "sch_triedu_01",
        studentUserId: "usr_student_01",
        parentUserId: "usr_parent_01",
        parentName: "张妈妈",
        parentNameEn: "Ms. Zhang",
        targetType: "assignment",
        targetId: "asg_math_09",
        reactionType: "heart",
        note: "这次作业书写很工整，继续保持！",
        createdAt: "2026-12-27T09:00:00Z",
        updatedAt: "2026-12-27T09:00:00Z",
      },
    ];

    it("准确解析课堂闪光点、作业鼓励与默认鼓励墙目标，并保持 2 秒高亮时长", () => {
      expect(ENCOURAGEMENT_HIGHLIGHT_DURATION_MS).toBe(2000);

      expect(
        resolveEncouragementFocusTarget("cbl_hl_1", sampleHighlights, sampleEncouragements),
      ).toEqual({ mode: "highlight", itemId: "cbl_hl_1" });

      expect(
        resolveEncouragementFocusTarget("asg_math_09", sampleHighlights, sampleEncouragements),
      ).toEqual({ mode: "encouragement", itemId: "enc_asg_1" });

      expect(
        resolveEncouragementFocusTarget("unknown_id", sampleHighlights, sampleEncouragements),
      ).toEqual({ mode: "wall", itemId: null });

      expect(
        resolveEncouragementFocusTarget(null, sampleHighlights, sampleEncouragements),
      ).toEqual({ mode: "wall", itemId: null });
    });

    it("StudentWorkbench 与 StudentScheduleNoticesView 完整接线通知直达、平滑滚动与高亮语义标记", () => {
      const wbSrc = readFileSync(
        resolve(ROOT, "src/client/features/workspaces/StudentWorkbench.tsx"),
        "utf8",
      );
      const scheduleSrc = readFileSync(
        resolve(ROOT, "src/client/features/student/StudentScheduleNoticesView.tsx"),
        "utf8",
      );

      expect(wbSrc).toContain("fetchNotificationsApi");
      expect(wbSrc).toContain("markNotificationReadApi");
      expect(wbSrc).toContain('data-testid="student-notification-strip"');
      expect(wbSrc).toContain('data-testid="student-notification-jump-btn"');
      expect(wbSrc).toContain("notificationFocus={effectiveNotificationFocus}");

      expect(scheduleSrc).toContain('data-testid="student-encouragement-wall"');
      expect(scheduleSrc).toContain("student-highlight-item-${item.id}");
      expect(scheduleSrc).toContain("scrollIntoView");
      expect(scheduleSrc).toContain("ENCOURAGEMENT_HIGHLIGHT_DURATION_MS");
      expect(scheduleSrc).not.toContain("animate-pulse");
    });
  });

  describe("2. 教师学生 360 档案只读「家校协同回流」卡片与行为共鸣徽章", () => {
    it("正确渲染本周伴学进度、近 30 天家长鼓励汇总及正向行为共鸣徽章（不含私密短评原文）", () => {
      const loopback: StudentProfile360HomeSchoolLoopback = {
        hasLinkedParent: true,
        weeklyChecklist: {
          hasWeeklyReport: true,
          weekStart: "2026-12-21",
          weekEnd: "2026-12-27",
          completedCount: 3,
          totalCount: 4,
          completionRate: 75,
        },
        recentEncouragements: {
          windowDays: 30,
          totalCount: 5,
          flowerCount: 3,
          heartCount: 1,
          clapCount: 1,
          notedCount: 2,
          activeParentCount: 1,
        },
      };

      const logs: StudentProfile360BehaviorLog[] = [
        {
          id: "cbl_pos_1",
          labelZh: "小组协作",
          category: "positive",
          delta: 2,
          createdAt: "2026-12-26T10:00:00Z",
          encouragementCount: 2,
          flowerCount: 1,
          heartCount: 1,
          hasParentNote: true,
        },
        {
          id: "cbl_neg_1",
          labelZh: "需要专注",
          category: "needs_work",
          delta: -1,
          createdAt: "2026-12-25T10:00:00Z",
          encouragementCount: 1,
          hasParentNote: false,
        },
      ];

      const html = renderWithInk(
        React.createElement(StudentProfile360LoopbackCard, {
          loopback,
          recentPositiveLogs: logs,
          studentName: "张宇涵",
        }),
      );

      expect(html).toContain('data-testid="student-profile360-loopback-card"');
      expect(html).toContain("家校协同回流 · 张宇涵");
      expect(html).toContain("2026-12-21 ~ 2026-12-27");
      expect(html).toContain("75%");
      expect(html).toContain("共 5 次");
      expect(html).toContain("小红花 3");
      expect(html).toContain("含亲子寄语 2 条");
      expect(html).toContain('data-testid="behavior-log-encouragement-badge-cbl_pos_1"');
      expect(html).toContain("家长共鸣 ×2");
      expect(html).toContain("含家长寄语");
      // needs_work 记录不渲染正向共鸣徽章
      expect(html).not.toContain("behavior-log-encouragement-badge-cbl_neg_1");
      // 隐私保护说明存在
      expect(html).toContain("不透出家长写给孩子的私密短评原文");
    });

    it("在未绑定家长与暂无周报场景下优雅降级并展示温和引导", () => {
      const unlinkedHtml = renderWithInk(
        React.createElement(StudentProfile360LoopbackCard, {
          loopback: {
            hasLinkedParent: false,
            weeklyChecklist: {
              hasWeeklyReport: false,
              weekStart: "",
              weekEnd: "",
              completedCount: 0,
              totalCount: 0,
              completionRate: 0,
            },
            recentEncouragements: {
              windowDays: 30,
              totalCount: 0,
              flowerCount: 0,
              heartCount: 0,
              clapCount: 0,
              notedCount: 0,
              activeParentCount: 0,
            },
          },
        }),
      );
      expect(unlinkedHtml).toContain('data-testid="student-profile360-unlinked-guidance"');
      expect(unlinkedHtml).toContain("该生暂未绑定家长账号");

      const noReportHtml = renderWithInk(
        React.createElement(StudentProfile360LoopbackCard, {
          loopback: {
            hasLinkedParent: true,
            weeklyChecklist: {
              hasWeeklyReport: false,
              weekStart: "",
              weekEnd: "",
              completedCount: 0,
              totalCount: 0,
              completionRate: 0,
            },
            recentEncouragements: {
              windowDays: 30,
              totalCount: 0,
              flowerCount: 0,
              heartCount: 0,
              clapCount: 0,
              notedCount: 0,
              activeParentCount: 0,
            },
          },
        }),
      );
      expect(noReportHtml).toContain("暂无近期周报");

      const emptyBadge = renderToStaticMarkup(
        React.createElement(BehaviorLogEncouragementBadge, {
          log: { id: "cbl_zero", category: "positive", encouragementCount: 0 },
        }),
      );
      expect(emptyBadge).toBe("");
    });
  });
});
