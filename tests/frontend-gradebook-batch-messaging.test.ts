import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type {
  GradebookAssignmentSummary,
  GradebookStudentRow,
  HomeSchoolContactParent,
} from "../src/shared/types";
import { ApiError } from "../src/client/lib/api";
import {
  formatBatchRateLimitMessage,
  isBatchRateLimitError,
} from "../src/client/lib/batch-messaging-api";
import {
  buildGradebookRecipientRows,
  buildParentBatchRecipients,
  countDraftGradeRecipients,
  extractFailedStudentRecipients,
  filterStudentsByGradebookCondition,
  getGradebookMessageTemplate,
  renderStudentDirectMessageText,
  shouldShowDraftGradeLeakWarning,
} from "../src/client/features/teacher/gradebook-batch-messaging";

const ROOT = resolve(process.cwd());

const SAMPLE_ASSIGNMENT: GradebookAssignmentSummary = {
  id: "asg_quiz_1",
  titleZh: "二次函数随堂测验",
  titleEn: "Quadratic Functions Quiz",
  assignmentType: "quiz",
  maxScore: 100,
  dueAt: "2026-12-30T12:00:00.000Z",
  status: "published",
  averageScore: 76,
  gradedCount: 3,
  submittedCount: 4,
  draftGradedCount: 1,
  completionRate: 0.8,
};

const SAMPLE_STUDENTS: GradebookStudentRow[] = [
  {
    studentId: "stu_missing",
    displayName: "张未交",
    displayNameEn: "Zhang Weijiao",
    scores: {},
    averageScore: null,
    completionRate: 0,
    gradedCount: 0,
    totalAssignments: 1,
    masteryLevel: "no-data",
  },
  {
    studentId: "stu_draft_low",
    displayName: "李草稿",
    displayNameEn: "Li Caogao",
    scores: {
      asg_quiz_1: {
        submissionId: "sub_2",
        score: 52,
        status: "graded",
        isDraftGrade: true,
        isLate: false,
      },
    },
    averageScore: 52,
    completionRate: 1,
    gradedCount: 1,
    totalAssignments: 1,
    masteryLevel: "needs-support",
  },
  {
    studentId: "stu_late_mid",
    displayName: "王迟交",
    displayNameEn: "Wang Chijiao",
    scores: {
      asg_quiz_1: {
        submissionId: "sub_3",
        score: 74,
        status: "graded",
        isDraftGrade: false,
        isLate: true,
        latePenaltyApplied: 5,
      },
    },
    averageScore: 74,
    completionRate: 1,
    gradedCount: 1,
    totalAssignments: 1,
    masteryLevel: "developing",
  },
  {
    studentId: "stu_high",
    displayName: "赵优秀",
    displayNameEn: "Zhao Youxiu",
    scores: {
      asg_quiz_1: {
        submissionId: "sub_4",
        score: 96,
        status: "graded",
        isDraftGrade: false,
        isLate: false,
      },
    },
    averageScore: 96,
    completionRate: 1,
    gradedCount: 1,
    totalAssignments: 1,
    masteryLevel: "excellent",
  },
  {
    studentId: "stu_submitted_ungraded",
    displayName: "孙待批",
    displayNameEn: "Sun Daipi",
    scores: {
      asg_quiz_1: {
        submissionId: "sub_5",
        score: null,
        status: "submitted",
        isDraftGrade: false,
        isLate: false,
      },
    },
    averageScore: null,
    completionRate: 1,
    gradedCount: 0,
    totalAssignments: 1,
    masteryLevel: "no-data",
  },
  {
    studentId: "stu_excused",
    displayName: "周免考",
    displayNameEn: "Zhou Miankao",
    scores: {
      asg_quiz_1: {
        submissionId: "sub_6",
        score: null,
        status: "excused",
      },
    },
    averageScore: null,
    completionRate: 1,
    gradedCount: 0,
    totalAssignments: 1,
    masteryLevel: "no-data",
  },
];

const SAMPLE_CONTACTS: HomeSchoolContactParent[] = [
  {
    parentId: "par_1",
    parentName: "张妈妈",
    parentNameEn: "Zhang Mom",
    parentEmail: "zm@school.test",
    relationship: "mother",
    studentId: "stu_missing",
    studentName: "张未交",
    studentNameEn: "Zhang Weijiao",
    classId: "cls_1",
    className: "初三（1）班",
    classNameEn: "Grade 9 Class 1",
    unreadCount: 0,
    lastMessageAt: null,
    lastMessagePreview: null,
  },
  {
    parentId: "par_2",
    parentName: "张爸爸",
    parentNameEn: "Zhang Dad",
    parentEmail: "zd@school.test",
    relationship: "father",
    studentId: "stu_missing",
    studentName: "张未交",
    studentNameEn: "Zhang Weijiao",
    classId: "cls_1",
    className: "初三（1）班",
    classNameEn: "Grade 9 Class 1",
    unreadCount: 0,
    lastMessageAt: null,
    lastMessagePreview: null,
  },
  {
    parentId: "par_3",
    parentName: "李家长",
    parentNameEn: "Li Parent",
    parentEmail: "lp@school.test",
    relationship: "mother",
    studentId: "stu_draft_low",
    studentName: "李草稿",
    studentNameEn: "Li Caogao",
    classId: "cls_1",
    className: "初三（1）班",
    classNameEn: "Grade 9 Class 1",
    unreadCount: 0,
    lastMessageAt: null,
    lastMessagePreview: null,
  },
];

describe("成绩册原地条件群发逻辑与安全守卫", () => {
  it("按未提交、未批改/草稿、迟交、低分、高分与当前顶栏筛选精准匹配学生名单", () => {
    const missing = filterStudentsByGradebookCondition({
      allStudents: SAMPLE_STUDENTS,
      filteredStudents: [SAMPLE_STUDENTS[0], SAMPLE_STUDENTS[2]],
      condition: "missing",
      assignmentId: "asg_quiz_1",
      scoreThreshold: null,
    });
    expect(missing.map((s) => s.studentId)).toEqual(["stu_missing"]);

    const ungradedOrDraft = filterStudentsByGradebookCondition({
      allStudents: SAMPLE_STUDENTS,
      filteredStudents: [],
      condition: "ungraded_or_draft",
      assignmentId: "asg_quiz_1",
      scoreThreshold: null,
    });
    expect(ungradedOrDraft.map((s) => s.studentId)).toEqual([
      "stu_draft_low",
      "stu_submitted_ungraded",
    ]);

    const late = filterStudentsByGradebookCondition({
      allStudents: SAMPLE_STUDENTS,
      filteredStudents: [],
      condition: "late",
      assignmentId: "asg_quiz_1",
      scoreThreshold: null,
    });
    expect(late.map((s) => s.studentId)).toEqual(["stu_late_mid"]);

    const below60 = filterStudentsByGradebookCondition({
      allStudents: SAMPLE_STUDENTS,
      filteredStudents: [],
      condition: "score_below",
      assignmentId: "asg_quiz_1",
      scoreThreshold: 60,
    });
    expect(below60.map((s) => s.studentId)).toEqual(["stu_draft_low"]);

    const above90 = filterStudentsByGradebookCondition({
      allStudents: SAMPLE_STUDENTS,
      filteredStudents: [],
      condition: "score_above",
      assignmentId: "asg_quiz_1",
      scoreThreshold: 90,
    });
    expect(above90.map((s) => s.studentId)).toEqual(["stu_high"]);

    const filteredRoster = filterStudentsByGradebookCondition({
      allStudents: SAMPLE_STUDENTS,
      filteredStudents: [SAMPLE_STUDENTS[0], SAMPLE_STUDENTS[2]],
      condition: "filtered_roster",
      assignmentId: null,
      scoreThreshold: null,
    });
    expect(filteredRoster.map((s) => s.studentId)).toEqual(["stu_missing", "stu_late_mid"]);
  });

  it("准确映射绑定家长（含双亲绑定）并显式统计未绑定家长跳过数与勾选剔除", () => {
    const rows = buildGradebookRecipientRows({
      students: [SAMPLE_STUDENTS[0], SAMPLE_STUDENTS[1], SAMPLE_STUDENTS[2]],
      contacts: SAMPLE_CONTACTS,
      assignment: SAMPLE_ASSIGNMENT,
      condition: "filtered_roster",
      activeFilterLabel: "含缺交学生",
    });

    expect(rows[0].hasLinkedParent).toBe(true);
    expect(rows[0].parents).toHaveLength(2);
    expect(rows[1].hasLinkedParent).toBe(true);
    expect(rows[2].hasLinkedParent).toBe(false);

    // 取消勾选 stu_draft_low 后，仅包含 stu_missing 的两位家长，并将 stu_late_mid 归为未绑定跳过
    const selected = new Set(["stu_missing", "stu_late_mid"]);
    const plan = buildParentBatchRecipients(rows, selected, "cls_1");
    expect(plan.recipients).toEqual([
      { studentId: "stu_missing", parentId: "par_1", classId: "cls_1" },
      { studentId: "stu_missing", parentId: "par_2", classId: "cls_1" },
    ]);
    expect(plan.skippedUnboundStudents.map((s) => s.studentId)).toEqual(["stu_late_mid"]);
  });

  it("在分数条件命中未发布草稿成绩时触发防泄露提示，并支持提取失败学生重试", () => {
    const rows = buildGradebookRecipientRows({
      students: [SAMPLE_STUDENTS[1], SAMPLE_STUDENTS[3]],
      contacts: SAMPLE_CONTACTS,
      assignment: SAMPLE_ASSIGNMENT,
      condition: "score_below",
    });
    expect(countDraftGradeRecipients(rows)).toBe(1);
    expect(shouldShowDraftGradeLeakWarning("score_below", rows)).toBe(true);
    expect(shouldShowDraftGradeLeakWarning("missing", rows)).toBe(false);

    const failedStudents = extractFailedStudentRecipients(rows, {
      stu_draft_low: { status: "sent", messageId: "msg_1" },
      stu_high: { status: "failed", error: "网络波动" },
    });
    expect(failedStudents.map((r) => r.studentId)).toEqual(["stu_high"]);
  });

  it("内置中英文话术模板并支持学生站内通知占位符替换与 429 限流提示", () => {
    const zhTpl = getGradebookMessageTemplate({
      condition: "score_below",
      locale: "zh-CN",
      assignmentTitle: "二次函数随堂测验",
      scoreThreshold: 60,
    });
    expect(zhTpl.subject).toContain("二次函数随堂测验");
    expect(zhTpl.body).toContain("{{studentName}}");
    expect(zhTpl.body).toContain("低于 60 分");

    const enTpl = getGradebookMessageTemplate({
      condition: "missing",
      locale: "en",
      assignmentTitle: "Quadratic Quiz",
    });
    expect(enTpl.subject).toContain("Quadratic Quiz");
    expect(enTpl.body).toContain("{{parentName}}");

    const rendered = renderStudentDirectMessageText(
      "{{parentName}}您好，{{className}}{{studentName}}请及时补交。",
      "zh-CN",
      { studentName: "林星辰", className: "初三（1）班" },
    );
    expect(rendered).toBe("林星辰同学您好，初三（1）班林星辰请及时补交。");

    const err429 = new ApiError(429, "Too many requests", "RATE_LIMITED", { retryAfterSeconds: 25 });
    expect(isBatchRateLimitError(err429)).toBe(true);
    expect(formatBatchRateLimitMessage(err429, "zh-CN")).toContain("25 秒");
    expect(formatBatchRateLimitMessage(err429, "en")).toContain("25 seconds");
  });

  it("静态规范守卫：宽幅居中 Dialog、零侧边栏表单、零外链、正确接入成绩册双入口", () => {
    const dialogSrc = readFileSync(
      resolve(ROOT, "src/client/features/teacher/GradebookBatchMessageDialog.tsx"),
      "utf8",
    );
    const gradebookSrc = readFileSync(
      resolve(ROOT, "src/client/features/teacher/TeacherGradebookView.tsx"),
      "utf8",
    );

    // 宽幅居中 Dialog（禁止侧边栏或窄抽屉）
    expect(dialogSrc).toContain('data-layout-mode="workspace"');
    expect(dialogSrc).toContain("max-w-5xl");
    expect(dialogSrc).toContain('rules="none"');
    expect(dialogSrc).not.toContain("SheetContent");
    expect(dialogSrc).not.toContain("window.open");
    expect(dialogSrc).not.toContain('target="_blank"');
    expect(dialogSrc).toContain("sendTeacherBatchMessagesApi");
    expect(dialogSrc).toContain("createBatchIdempotencyKey");
    expect(dialogSrc).toContain("scrollbar-none");

    // 成绩册双触发入口：作业列下拉菜单 + 顶栏状态筛选器
    expect(gradebookSrc).toContain("按条件通知学生/家长...");
    expect(gradebookSrc).toContain("通知当前筛选名单");
    expect(gradebookSrc).toContain("gradebook-notify-filtered-btn");
    expect(gradebookSrc).toContain("gradebook-notify-col-");
    expect(gradebookSrc).toContain("LazyGradebookBatchMessageDialog");
  });
});
