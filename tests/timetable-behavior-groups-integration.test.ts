import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ClassroomToolkitDrawer,
  buildGroupsFromStudyGroups,
  toggleStudyGroupSelection,
} from "../src/client/components/teacher/ClassroomToolkitDrawer";
import { StudentProfile360Drawer } from "../src/client/components/teacher/StudentProfile360Drawer";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import { I18nProvider } from "../src/client/i18n/context";
import { en } from "../src/client/i18n/dictionaries/en";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import type {
  ClassStudentSummary,
  ClassStudyGroup,
  StudentProfile360Response,
} from "../src/shared/types";

const SAMPLE_STUDENTS: ClassStudentSummary[] = [
  {
    studentId: "stu_1",
    displayName: "张宇涵",
    displayNameEn: "Yuhan Zhang",
    email: "yuhan@trieduos.edu",
    enrolledAt: "2026-09-01T08:00:00.000Z",
  },
  {
    studentId: "stu_2",
    displayName: "李思远",
    displayNameEn: "Siyuan Li",
    email: "siyuan@trieduos.edu",
    enrolledAt: "2026-09-01T08:00:00.000Z",
  },
  {
    studentId: "stu_3",
    displayName: "陈明",
    displayNameEn: "Ming Chen",
    email: "ming@trieduos.edu",
    enrolledAt: "2026-09-01T08:00:00.000Z",
  },
];

const SAMPLE_STUDY_GROUPS: ClassStudyGroup[] = [
  {
    id: "sg_1",
    schoolId: "sch_1",
    classId: "cls_1",
    name: "探究一组",
    tier: "challenge",
    description: "",
    studentIds: ["stu_1", "stu_2"],
    createdBy: "tch_1",
    createdAt: "2026-06-01T08:00:00.000Z",
    updatedAt: "2026-06-01T08:00:00.000Z",
  },
  {
    id: "sg_2",
    schoolId: "sch_1",
    classId: "cls_1",
    name: "互助二组",
    tier: "custom",
    description: "",
    studentIds: ["stu_3", "stu_dropped"],
    createdBy: "tch_1",
    createdAt: "2026-06-01T08:00:00.000Z",
    updatedAt: "2026-06-01T08:00:00.000Z",
  },
];

function makeBaseProfile360(
  overrides: Partial<StudentProfile360Response> = {},
): StudentProfile360Response {
  return {
    classId: "cls_1",
    className: "八年级1班",
    classNameEn: "Grade 8 Class 1",
    student: {
      studentId: "stu_1",
      displayName: "张宇涵",
      displayNameEn: "Yuhan Zhang",
      email: "yuhan@trieduos.edu",
    },
    scoreTrend: [],
    attendance: {
      total: 10,
      present: 9,
      late: 1,
      absent: 0,
      excused: 0,
      attendanceRate: 90,
      recentExceptions: [],
    },
    mistakes: [],
    weakKnowledgeNodes: [],
    linkedParents: [],
    canContactParent: false,
    ...overrides,
  };
}

describe("StudentProfile360Drawer — Classroom Behavior Performance Section", () => {
  it("renders classroom behavior totals and recent logs when present", () => {
    const profile = makeBaseProfile360({
      behavior: {
        totalPoints: 7,
        positiveCount: 3,
        needsWorkCount: 1,
        recentLogs: [
          {
            id: "cbl_1",
            labelZh: "主动板演解题",
            labelEn: "Board Solution",
            category: "positive",
            delta: 2,
            comment: "步骤规范清晰",
            teacherName: "林老师",
            teacherNameEn: "Ms. Lin",
            createdAt: "2026-06-12T09:15:00Z",
          },
          {
            id: "cbl_2",
            labelZh: "课堂走神提醒",
            labelEn: "Focus Reminder",
            category: "needs_work",
            delta: -1,
            comment: "",
            teacherName: "林老师",
            teacherNameEn: "Ms. Lin",
            createdAt: "2026-06-11T10:00:00Z",
          },
        ],
      },
    });

    const html = renderToStaticMarkup(
      createElement(StudentProfile360Drawer, {
        open: true,
        classId: "cls_1",
        studentId: "stu_1",
        locale: "zh-CN",
        onClose: () => {},
        initialProfile: profile,
      }),
    );

    expect(html).toContain('data-testid="profile360-behavior-section"');
    expect(html).toContain("课堂行为表现");
    expect(html).toContain("+7");
    expect(html).toContain("主动板演解题");
    expect(html).toContain("步骤规范清晰");
    expect(html).toContain("课堂走神提醒");
  });

  it("renders friendly empty state when student has no classroom behavior logs", () => {
    const profile = makeBaseProfile360({
      behavior: {
        totalPoints: 0,
        positiveCount: 0,
        needsWorkCount: 0,
        recentLogs: [],
      },
    });

    const html = renderToStaticMarkup(
      createElement(StudentProfile360Drawer, {
        open: true,
        classId: "cls_1",
        studentId: "stu_1",
        locale: "zh-CN",
        onClose: () => {},
        initialProfile: profile,
      }),
    );

    expect(html).toContain('data-testid="profile360-behavior-section"');
    expect(html).toContain("该生在本班暂无课堂行为积分记录");
  });
});

describe("ClassroomToolkitDrawer — Study Groups Persistence & Group Batch Selection", () => {
  it("toggleStudyGroupSelection selects all enrolled group members and toggles them off cleanly", () => {
    const validIds = new Set(["stu_1", "stu_2", "stu_3"]);

    // Select group 1 (stu_1, stu_2) ignoring non-enrolled stu_999
    const afterSelect = toggleStudyGroupSelection([], ["stu_1", "stu_2", "stu_999"], validIds);
    expect(afterSelect).toEqual(["stu_1", "stu_2"]);

    // Add group 2 (stu_3) while keeping group 1 selected
    const afterBoth = toggleStudyGroupSelection(afterSelect, ["stu_3"], validIds);
    expect(afterBoth).toEqual(["stu_1", "stu_2", "stu_3"]);

    // Clicking group 1 again deselects only group 1 members while keeping stu_3
    const afterDeselect = toggleStudyGroupSelection(afterBoth, ["stu_1", "stu_2"], validIds);
    expect(afterDeselect).toEqual(["stu_3"]);

    // Partial selection of group 1 -> clicking group 1 selects the remaining member without duplicates
    const afterPartial = toggleStudyGroupSelection(["stu_1"], ["stu_1", "stu_2"], validIds);
    expect(afterPartial).toEqual(["stu_1", "stu_2"]);
  });

  it("buildGroupsFromStudyGroups maps saved study groups to enrolled students and skips dropped members", () => {
    const mapped = buildGroupsFromStudyGroups(SAMPLE_STUDY_GROUPS, SAMPLE_STUDENTS);
    expect(mapped.groups).toHaveLength(2);
    expect(mapped.names).toEqual(["探究一组", "互助二组"]);
    expect(mapped.sourceIds).toEqual(["sg_1", "sg_2"]);
    expect(mapped.groups[0].map((s) => s.studentId)).toEqual(["stu_1", "stu_2"]);
    expect(mapped.groups[1].map((s) => s.studentId)).toEqual(["stu_3"]);
  });

  it("renders load saved study groups action in groups tab and quick-select pills in behavior tab", () => {
    const groupsTabHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(
          ConfirmProvider,
          null,
          createElement(ClassroomToolkitDrawer, {
            open: true,
            onClose: () => {},
            classId: "cls_1",
            classNameLabel: "八年级1班",
            students: SAMPLE_STUDENTS,
            initialTab: "groups",
            initialStudyGroups: SAMPLE_STUDY_GROUPS,
          }),
        ),
      ),
    );
    expect(groupsTabHtml).toContain('data-testid="toolkit-load-study-groups-btn"');
    expect(groupsTabHtml).toContain("载入已有学习小组（2）");

    const behaviorTabHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(
          ConfirmProvider,
          null,
          createElement(ClassroomToolkitDrawer, {
            open: true,
            onClose: () => {},
            classId: "cls_1",
            classNameLabel: "八年级1班",
            students: SAMPLE_STUDENTS,
            initialTab: "behavior",
            initialStudyGroups: SAMPLE_STUDY_GROUPS,
          }),
        ),
      ),
    );
    expect(behaviorTabHtml).toContain('data-testid="behavior-study-group-pills"');
    expect(behaviorTabHtml).toContain("按学习小组快选");
    expect(behaviorTabHtml).toContain("探究一组");
    expect(behaviorTabHtml).toContain("互助二组");
  });

  it("maintains 1:1 zh-CN and en i18n parity for study group classroomOps keys and API wiring", () => {
    const keys = [
      "groupsSaveAsStudyGroupsBtn",
      "groupsSavingStudyGroupsBtn",
      "groupsLoadStudyGroupsBtn",
      "groupsLoadStudyGroupsCount",
      "groupsNameInputAria",
      "groupsSaveSuccess",
      "groupsLoadSuccess",
      "groupsNoSavedStudyGroups",
      "behaviorStudyGroupQuickSelectLabel",
      "behaviorStudyGroupQuickSelectHint",
    ] as const;

    for (const key of keys) {
      expect(zhCN.classroomOps[key].trim().length).toBeGreaterThan(0);
      expect(en.classroomOps[key].trim().length).toBeGreaterThan(0);
    }

    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/teacher/ClassroomToolkitDrawer.tsx"),
      "utf8",
    );
    expect(src).toContain("listClassStudyGroups");
    expect(src).toContain("createClassStudyGroup");
    expect(src).toContain("updateClassStudyGroup");
  });
});
