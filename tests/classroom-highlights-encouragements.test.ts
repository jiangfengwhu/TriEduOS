import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ClassroomHighlightsCard } from "../src/client/components/parent/ClassroomHighlightsCard";
import { ParentOverviewTimelinePanel } from "../src/client/components/parent/ParentOverviewTimelinePanel";
import { StudentEncouragementsCard } from "../src/client/components/student/StudentEncouragementsCard";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import { I18nProvider } from "../src/client/i18n/context";
import { en } from "../src/client/i18n/dictionaries/en";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import type {
  ClassroomHighlightsSummary,
  ParentChildHubResponse,
  ParentEncouragementItem,
  StudentEncouragementsResponse,
} from "../src/shared/types";

describe("课堂闪光点时间线与家长鼓励贴纸回执闭环", () => {
  const sampleEncouragementItem: ParentEncouragementItem = {
    id: "enc_1",
    schoolId: "sch_1",
    studentUserId: "stu_1",
    parentUserId: "p_1",
    parentName: "张妈妈",
    parentNameEn: "Mrs. Zhang",
    targetType: "behavior_log",
    targetId: "beh_praise_1",
    reactionType: "flower",
    note: "宝贝今天真棒！",
    createdAt: "2026-06-10T09:30:00Z",
    updatedAt: "2026-06-10T09:30:00Z",
  };

  const sampleHighlights: ClassroomHighlightsSummary = {
    weeklyPraiseCount: 3,
    todayPraiseCount: 1,
    totalFlowerCount: 2,
    items: [
      {
        id: "beh_praise_1",
        classId: "cls_1",
        className: "初二（3）班",
        classNameEn: "Grade 8 Class 3",
        subject: "数学",
        teacherName: "林老师",
        teacherNameEn: "Ms. Lin",
        labelZh: "主动举手解答难题",
        labelEn: "Volunteered to solve a hard problem",
        delta: 3,
        comment: "板演二次函数压轴题思路特别清晰，获得全班掌声！",
        createdAt: "2026-06-10T09:15:00Z",
        encouragement: {
          totalCount: 1,
          flowerCount: 1,
          heartCount: 0,
          clapCount: 0,
          myReactions: { flower: "enc_1" },
          myNote: "宝贝今天真棒！",
          recentNotes: [sampleEncouragementItem],
        },
      },
    ],
  };

  it("ClassroomHighlightsCard 渲染暖色闪光点卡片、送花按钮、快捷评语与已送达回执", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(ClassroomHighlightsCard, {
          studentId: "stu_1",
          childDisplayName: "张宇涵",
          highlights: sampleHighlights,
        }),
      ),
    );

    expect(html).toContain("parent-classroom-highlights-card");
    expect(html).toContain("本周已获 3 次表扬");
    expect(html).toContain("主动举手解答难题");
    expect(html).toContain("板演二次函数压轴题思路特别清晰，获得全班掌声！");
    expect(html).toContain("林老师");
    expect(html).toContain("送小红花");
    expect(html).toContain("点赞");
    expect(html).toContain("鼓掌");
    expect(html).toContain("宝贝今天真棒！");
    expect(html).toContain("已同步至张宇涵的成长手账");
  });

  it("ClassroomHighlightsCard 在无表扬记录时展示温和空状态", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(ClassroomHighlightsCard, {
          studentId: "stu_1",
          childDisplayName: "张宇涵",
          highlights: {
            weeklyPraiseCount: 0,
            todayPraiseCount: 0,
            totalFlowerCount: 0,
            items: [],
          },
        }),
      ),
    );

    expect(html).toContain("classroom-highlights-empty");
    expect(html).toContain("暂未收到新的课堂闪光点");
  });

  it("ParentOverviewTimelinePanel 渲染课堂闪光点卡片、praise 筛选标签与时间线鼓励回执栏", () => {
    const hub: ParentChildHubResponse = {
      child: {
        studentId: "stu_1",
        displayName: "张宇涵",
        displayNameEn: "Yuhan Zhang",
        relationship: "mother",
        className: "初二（3）班",
        classNameEn: "Grade 8 Class 3",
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
      attendanceRecords: [],
      assignmentSummary: {
        total: 4,
        completed: 4,
        graded: 3,
        pending: 0,
        returned: 0,
        averageScore: 94,
      },
      assignments: [],
      mistakesSummary: {
        total: 6,
        mastered: 5,
        reviewing: 0,
        unmastered: 1,
        masteryRate: 83,
        bySubject: [],
      },
      timetable: [],
      timetableOverrides: [],
      announcements: [],
      classroomHighlights: sampleHighlights,
      timeline: [
        {
          id: "tl_praise_beh_praise_1",
          type: "praise",
          titleZh: "课堂闪光点 · 主动举手解答难题",
          titleEn: "Classroom Highlight · Volunteered to solve a hard problem",
          detailZh: "板演二次函数压轴题思路特别清晰，获得全班掌声！",
          detailEn: "板演二次函数压轴题思路特别清晰，获得全班掌声！",
          badgeZh: "课堂表扬 +3",
          badgeEn: "Praise +3",
          timestamp: "2026-06-10T09:15:00Z",
          tone: "amber",
          classId: "cls_1",
          behaviorLogId: "beh_praise_1",
          targetType: "behavior_log",
          targetId: "beh_praise_1",
          delta: 3,
          teacherName: "林老师",
          teacherNameEn: "Ms. Lin",
          encouragement: sampleHighlights.items[0].encouragement,
        },
        {
          id: "tl_grade_asg_1",
          type: "grade",
          titleZh: "已批改：二次函数阶段练习",
          titleEn: "Graded: Quadratic Practice",
          detailZh: "得分 96 / 100",
          detailEn: "Score 96 / 100",
          badgeZh: "96 分",
          badgeEn: "96 pts",
          timestamp: "2026-06-09T16:00:00Z",
          tone: "emerald",
          classId: "cls_1",
          targetType: "assignment",
          targetId: "asg_1",
          encouragement: {
            totalCount: 0,
            flowerCount: 0,
            heartCount: 0,
            clapCount: 0,
            recentNotes: [],
          },
        },
      ],
    };

    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ConfirmProvider,
          null,
          React.createElement(ParentOverviewTimelinePanel, {
            hub,
            loading: false,
            hasLinkedChild: true,
            onChildLinked: async () => {},
            focusEntityId: "beh_praise_1",
          }),
        ),
      ),
    );

    expect(html).toContain("parent-classroom-highlights-card");
    expect(html).toContain("课堂闪光点");
    expect(html).toContain("课堂闪光点 · 主动举手解答难题");
    expect(html).toContain("已批改：二次函数阶段练习");
    expect(html).toContain("encouragement-bar-behavior_log-beh_praise_1");
    expect(html).toContain("encouragement-bar-assignment-asg_1");
  });

  it("StudentEncouragementsCard 渲染来自老师的表扬与家长的花朵留言", () => {
    const initialData: StudentEncouragementsResponse = {
      studentId: "stu_1",
      weeklyPraiseCount: 3,
      totalPraiseCount: 3,
      totalFlowerCount: 2,
      totalEncouragementCount: 2,
      highlights: sampleHighlights.items,
      recentEncouragements: [sampleEncouragementItem],
    };

    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(StudentEncouragementsCard, {
          initialData,
        }),
      ),
    );

    expect(html).toContain("student-encouragements-card");
    expect(html).toContain("课堂闪光点与家庭鼓励");
    expect(html).toContain("主动举手解答难题");
    expect(html).toContain("张妈妈");
    expect(html).toContain("宝贝今天真棒！");
    expect(html).toContain("收到 2 朵小红花");
  });

  it("新增组件遵循字号、动效与无障碍聚焦规范，且中英文词典键完全对齐", () => {
    const filesToCheck = [
      "src/client/components/parent/ClassroomHighlightsCard.tsx",
      "src/client/components/student/StudentEncouragementsCard.tsx",
    ];
    for (const relPath of filesToCheck) {
      const source = fs.readFileSync(path.resolve(process.cwd(), relPath), "utf-8");
      expect(source).not.toMatch(/text-\[(?:9|10|11)px\]/);
      expect(source).not.toContain("uppercase tracking-wider");
      expect(source).not.toContain("animate-pulse");
      expect(source).not.toContain("border-dashed");
      expect(source).not.toMatch(/[^-]focus:outline-none/);
    }

    const zhParentKeys = Object.keys(zhCN.parent).sort();
    const enParentKeys = Object.keys(en.parent).sort();
    expect(zhParentKeys).toEqual(enParentKeys);
  });
});
