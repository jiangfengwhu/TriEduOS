import { useEffect, useMemo, useState } from "react";
import type { AgentFocusedEntity } from "@shared/types";
import {
  useRegisterAssistantContext,
  type AssistantContextPatch,
} from "@/features/agent/GlobalAssistantContext";
import { MAX_MANUAL_ATTACHED_ENTITIES } from "@/lib/composer-commands";

export const TEACHER_VIEW_CONTEXT_DEBOUNCE_MS = 180;
export const TEACHER_VIEW_CONTEXT_MAX_SUMMARY_LENGTH = 160;
export const TEACHER_VIEW_CONTEXT_MAX_ENTITIES = MAX_MANUAL_ATTACHED_ENTITIES; // 8
export const TEACHER_CLASSES_MAX_SELECTED_STUDENTS = 5;

export interface TeacherViewClassRef {
  id: string;
  className: string;
  subject?: string | null;
  studentCount?: number;
}

export interface TeacherViewStudentRef {
  id: string;
  name: string;
  studentNo?: string | null;
}

export interface TeacherAssignmentsViewContextInput {
  view: "assignments";
  activeClass: TeacherViewClassRef | null;
  statusFilter: string;
  assignmentCount: number;
  gradingAssignment?: {
    id: string;
    title: string;
    maxScore?: number | null;
  } | null;
  activeSubmission?: {
    id: string;
    studentId: string;
    studentName: string;
    status: string;
    score?: number | null;
  } | null;
  submissionFilter?: string;
  submissionCount?: number;
  pendingSubmissionCount?: number;
}

export interface TeacherGradebookViewContextInput {
  view: "gradebook";
  activeClass: TeacherViewClassRef | null;
  studentCount: number;
  assignmentCount: number;
  draftAssignmentCount: number;
  classAveragePercent?: number | null;
  isWeightedConfigured?: boolean;
  focusedStudent?: TeacherViewStudentRef | null;
  focusedAssignment?: {
    id: string;
    title: string;
    maxScore?: number | null;
  } | null;
}

export interface TeacherTimetableViewContextInput {
  view: "timetable";
  activeClass: TeacherViewClassRef | null;
  activeSubTab: "timetable" | "attendance" | "leaves";
  attendanceDate: string;
  slotCount: number;
  overrideCount: number;
  absentCount: number;
  pendingLeaveCount: number;
  selectedLeaveCount: number;
  handoverOverrideId?: string | null;
  handoverSubject?: string | null;
}

export interface TeacherMessagesViewContextInput {
  view: "messages";
  activeClass: TeacherViewClassRef | null;
  contactCount: number;
  unreadContactCount: number;
  announcementCount: number;
  activeContact?: {
    studentId: string;
    studentName: string;
    parentId: string;
    parentName?: string | null;
    unreadCount?: number;
  } | null;
  activeReceipt?: {
    announcementId: string;
    title: string;
    readCount?: number;
    unreadCount?: number;
  } | null;
}

export interface TeacherClassesViewContextInput {
  view: "classes";
  activeClass: TeacherViewClassRef | null;
  statusFilter: string;
  studentCount: number;
  studyGroupCount: number;
  searchQuery?: string;
  selectedStudents?: readonly TeacherViewStudentRef[];
  profileStudent?: TeacherViewStudentRef | null;
}

export interface TeacherLessonPrepViewContextInput {
  view: "lesson-prep";
  activeClass: TeacherViewClassRef | null;
  activePlanId?: string | null;
  topic: string;
  subject: string;
  duration: string;
}

export type TeacherViewAssistantContextInput =
  | TeacherAssignmentsViewContextInput
  | TeacherGradebookViewContextInput
  | TeacherTimetableViewContextInput
  | TeacherMessagesViewContextInput
  | TeacherClassesViewContextInput
  | TeacherLessonPrepViewContextInput;

const SENSITIVE_TEXT_PATTERNS: readonly RegExp[] = [
  /(?:密码|口令|认领码|重置码|临时密码|token|password|claim[_\s-]?code|reset[_\s-]?token)\s*[:：=]?\s*[A-Za-z0-9._-]{4,}/gi,
  /\b1[3-9]\d{9}\b/g, // 中国大陆手机号脱敏
];

const SENSITIVE_META_KEY_REGEX =
  /(password|passwd|secret|token|claim|phone|mobile|tel|body|content|message|reset)/i;

/**
 * 对动态文本（标题、搜索词、摘要）执行空白归一化、敏感信息脱敏与长度截断。
 */
export function sanitizeTeacherContextText(raw: string | null | undefined, maxLength = 48): string {
  if (!raw) return "";
  let cleaned = raw.replace(/\s+/g, " ").trim();
  for (const pattern of SENSITIVE_TEXT_PATTERNS) {
    cleaned = cleaned.replace(pattern, "[已脱敏]");
  }
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLength - 1))}…`;
}

function sanitizeEntityMetadata(
  meta?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (SENSITIVE_META_KEY_REGEX.test(key)) continue;
    if (typeof value === "string") {
      safe[key] = sanitizeTeacherContextText(value, 64);
    } else if (typeof value === "number" || typeof value === "boolean") {
      safe[key] = value;
    }
  }
  return Object.keys(safe).length > 0 ? safe : undefined;
}

function pushUniqueEntity(
  list: AgentFocusedEntity[],
  entity: AgentFocusedEntity | null | undefined,
): void {
  if (!entity) return;
  if (list.length >= TEACHER_VIEW_CONTEXT_MAX_ENTITIES) return;
  const id = entity.id.trim();
  const label = sanitizeTeacherContextText(entity.label, 48);
  if (!id || !label) return;
  const key = `${entity.type}:${id}`;
  if (list.some((item) => `${item.type}:${item.id}` === key)) return;
  const sublabel = entity.sublabel ? sanitizeTeacherContextText(entity.sublabel, 40) : undefined;
  const metadata = sanitizeEntityMetadata(entity.metadata);
  list.push({
    type: entity.type,
    id,
    label,
    ...(sublabel ? { sublabel } : {}),
    ...(metadata ? { metadata } : {}),
  });
}

function buildClassEntity(activeClass: TeacherViewClassRef | null): AgentFocusedEntity | null {
  if (!activeClass?.id) return null;
  return {
    type: "class",
    id: activeClass.id,
    label: activeClass.className,
    sublabel: activeClass.subject || undefined,
  };
}

/**
 * 纯函数构建器：将教师端 6 大核心业务子视图状态转换为类型安全、已脱敏且无顶层 studentId 的 AssistantContextPatch。
 *
 * 严格护栏：
 * 1. 严禁写入顶层 `studentId` 字段（聚焦学生必须通过 `entities` 注入），避免触发 `scopeKey` 抖动。
 * 2. `entities` 数量上限为 8 条，`contextSummary` 长度不超过 160 字符，`quickPrompts` 保持 2–3 条。
 * 3. 严禁透传临时密码、认领码、重置令牌、家长手机号或私信正文。
 */
export function buildTeacherViewAssistantContextPatch(
  input: TeacherViewAssistantContextInput,
): AssistantContextPatch {
  const entities: AgentFocusedEntity[] = [];
  pushUniqueEntity(entities, buildClassEntity(input.activeClass));

  const classLabel = sanitizeTeacherContextText(input.activeClass?.className || "当前班级", 24);

  switch (input.view) {
    case "assignments": {
      const grading = input.gradingAssignment;
      const activeSub = input.activeSubmission;
      if (grading?.id) {
        pushUniqueEntity(entities, {
          type: "assignment",
          id: grading.id,
          label: grading.title,
          sublabel: grading.maxScore ? `满分 ${grading.maxScore}` : undefined,
        });
      }
      if (activeSub?.studentId) {
        pushUniqueEntity(entities, {
          type: "student",
          id: activeSub.studentId,
          label: activeSub.studentName,
          sublabel:
            activeSub.status === "graded" && typeof activeSub.score === "number"
              ? `已批 ${activeSub.score} 分`
              : "待批改答卷",
          metadata: {
            submissionId: activeSub.id,
            status: activeSub.status,
          },
        });
      }

      const summaryRaw = grading
        ? activeSub
          ? `红笔批改台：《${sanitizeTeacherContextText(grading.title, 28)}》· 聚焦学生 ${sanitizeTeacherContextText(activeSub.studentName, 16)}（待批 ${input.pendingSubmissionCount ?? 0}/${input.submissionCount ?? 0}）`
          : `红笔批改台：《${sanitizeTeacherContextText(grading.title, 32)}》（共 ${input.submissionCount ?? 0} 份提交，待批 ${input.pendingSubmissionCount ?? 0} 份）`
        : `${classLabel} · 作业管理（筛选：${input.statusFilter}，共 ${input.assignmentCount} 份作业）`;

      const quickPrompts = grading
        ? activeSub
          ? [
              `为 ${sanitizeTeacherContextText(activeSub.studentName, 12)} 的《${sanitizeTeacherContextText(grading.title, 18)}》草拟鼓励性红笔评语`,
              `分析《${sanitizeTeacherContextText(grading.title, 18)}》的逐题得分率与高频错因`,
              "列出当前作业未提交学生并起草催交提醒",
            ]
          : [
              `分析《${sanitizeTeacherContextText(grading.title, 18)}》的逐题得分率与高频错因`,
              "列出当前作业未提交学生并起草催交提醒",
              "总结本份作业共性薄弱点并生成课堂讲评提纲",
            ]
        : [
            `汇总 ${classLabel} 待批改作业与未提交名单`,
            "为当前班级布置一份分层巩固作业草稿",
            "分析本班近期作业高频错因与讲评重点",
          ];

      return {
        sectionLabel: grading ? "作业与红笔批改" : "作业管理",
        classId: input.activeClass?.id ?? null,
        classNameLabel: input.activeClass?.className,
        entities,
        contextSummary: sanitizeTeacherContextText(summaryRaw, TEACHER_VIEW_CONTEXT_MAX_SUMMARY_LENGTH),
        quickPrompts,
        prioritySlashIntents: grading
          ? [
              "grade_assignment_submission",
              "get_assignment_question_analytics",
              "list_assignment_submissions",
              "analyze_class_performance",
            ]
          : [
              "list_assignment_submissions",
              "get_assignment_question_analytics",
              "analyze_class_performance",
            ],
      };
    }

    case "gradebook": {
      if (input.focusedStudent?.id) {
        pushUniqueEntity(entities, {
          type: "student",
          id: input.focusedStudent.id,
          label: input.focusedStudent.name,
          sublabel: input.focusedStudent.studentNo ? `学号 ${input.focusedStudent.studentNo}` : "聚焦学生",
        });
      }
      if (input.focusedAssignment?.id) {
        pushUniqueEntity(entities, {
          type: "assignment",
          id: input.focusedAssignment.id,
          label: input.focusedAssignment.title,
          sublabel: input.focusedAssignment.maxScore ? `满分 ${input.focusedAssignment.maxScore}` : undefined,
        });
      }

      const avgPart =
        typeof input.classAveragePercent === "number"
          ? `班均 ${Math.round(input.classAveragePercent)}%`
          : "班均待计算";
      const focusPart =
        input.focusedStudent && input.focusedAssignment
          ? ` · 聚焦 ${sanitizeTeacherContextText(input.focusedStudent.name, 14)} / 《${sanitizeTeacherContextText(input.focusedAssignment.title, 20)}》`
          : "";
      const summaryRaw = `${classLabel} · 教务成绩册（${input.studentCount} 名学生 · ${input.assignmentCount} 列作业 · ${avgPart} · 草稿列 ${input.draftAssignmentCount}）${focusPart}`;

      const quickPrompts =
        input.focusedStudent && input.focusedAssignment
          ? [
              `解读 ${sanitizeTeacherContextText(input.focusedStudent.name, 12)} 在《${sanitizeTeacherContextText(input.focusedAssignment.title, 18)}》及近期成绩的波动原因`,
              "分析当前班级成绩分布与需重点关注学生名单",
              input.isWeightedConfigured
                ? "复核当前成绩册加权规则并检查免考设置"
                : "为当前成绩册建议合理的分类权重配置",
            ]
          : [
              `分析 ${classLabel} 成绩分布、及格率与薄弱知识点`,
              input.draftAssignmentCount > 0
                ? `检查当前 ${input.draftAssignmentCount} 列未发布草稿成绩是否完整`
                : "为当前成绩册建议合理的分类权重或免考规则",
              "筛选成绩波动较大的学生并生成家校沟通要点",
            ];

      return {
        sectionLabel: "教务成绩册",
        classId: input.activeClass?.id ?? null,
        classNameLabel: input.activeClass?.className,
        entities,
        contextSummary: sanitizeTeacherContextText(summaryRaw, TEACHER_VIEW_CONTEXT_MAX_SUMMARY_LENGTH),
        quickPrompts,
        prioritySlashIntents: [
          "set_gradebook_weights",
          "analyze_class_performance",
          "get_student_profile_360",
          "get_assignment_question_analytics",
        ],
      };
    }

    case "timetable": {
      const subTabLabels: Record<TeacherTimetableViewContextInput["activeSubTab"], string> = {
        timetable: "五日周课表",
        attendance: "进班点名考勤",
        leaves: "家长请假审批",
      };
      const dateClean = sanitizeTeacherContextText(input.attendanceDate, 16);
      if (input.activeClass?.id) {
        pushUniqueEntity(entities, {
          type: "attendance",
          id: `${input.activeClass.id}:${dateClean || "today"}`,
          label: `${dateClean || "今日"} 考勤与课表`,
          sublabel:
            input.activeSubTab === "leaves"
              ? `待审请假 ${input.pendingLeaveCount} 条`
              : input.activeSubTab === "attendance"
                ? `缺勤 ${input.absentCount} 人`
                : `${input.slotCount} 节排课 · 调代课 ${input.overrideCount}`,
        });
      }

      const handoverPart = input.handoverOverrideId
        ? ` · 正在处理代课交接${input.handoverSubject ? `（${sanitizeTeacherContextText(input.handoverSubject, 16)}）` : ""}`
        : "";
      const leaveSelectionPart =
        input.activeSubTab === "leaves" && input.selectedLeaveCount > 0
          ? `（已勾选 ${input.selectedLeaveCount} 条）`
          : "";
      const summaryRaw = `${classLabel} · ${subTabLabels[input.activeSubTab]}（${dateClean} · 缺勤 ${input.absentCount} 人 · 待审请假 ${input.pendingLeaveCount} 条${leaveSelectionPart}）${handoverPart}`;

      const quickPrompts =
        input.activeSubTab === "leaves"
          ? [
              `汇总 ${classLabel} 待审批请假单并按事由给出审批建议`,
              "核对已批准请假是否与今日考勤自动同步",
              "起草一条致家长的请假审批确认回复",
            ]
          : input.activeSubTab === "attendance"
            ? [
                `汇总 ${dateClean} ${classLabel} 缺勤与考勤异常学生`,
                "对今日缺勤学生起草礼貌的家校关怀消息",
                "统计本班近期出勤趋势与高频迟到预警",
              ]
            : [
                input.handoverOverrideId
                  ? "为当前调代课生成一份清晰的代课交接摘要"
                  : `梳理 ${classLabel} 本周排课与调代课变动`,
                "汇总本班待审请假单与今日考勤概况",
                "结合本周课表规划课堂小测与讲评节奏",
              ];

      return {
        sectionLabel: "课表与考勤",
        classId: input.activeClass?.id ?? null,
        classNameLabel: input.activeClass?.className,
        entities,
        contextSummary: sanitizeTeacherContextText(summaryRaw, TEACHER_VIEW_CONTEXT_MAX_SUMMARY_LENGTH),
        quickPrompts,
        prioritySlashIntents: [
          "list_leave_requests",
          "remind_unread_parents",
          "analyze_class_performance",
        ],
      };
    }

    case "messages": {
      if (input.activeContact?.studentId && input.activeContact.parentId) {
        const threadId = `${input.activeContact.studentId}:${input.activeContact.parentId}`;
        pushUniqueEntity(entities, {
          type: "message_thread",
          id: threadId,
          label: `${sanitizeTeacherContextText(input.activeContact.studentName, 16)} 家长会话`,
          sublabel:
            input.activeContact.parentName
              ? sanitizeTeacherContextText(input.activeContact.parentName, 16)
              : undefined,
          metadata: {
            unreadCount: input.activeContact.unreadCount ?? 0,
          },
        });
        pushUniqueEntity(entities, {
          type: "student",
          id: input.activeContact.studentId,
          label: input.activeContact.studentName,
          sublabel: "当前家校沟通学生",
        });
      }

      if (input.activeReceipt?.announcementId) {
        pushUniqueEntity(entities, {
          type: "announcement",
          id: input.activeReceipt.announcementId,
          label: input.activeReceipt.title,
          sublabel:
            typeof input.activeReceipt.unreadCount === "number"
              ? `未读 ${input.activeReceipt.unreadCount} 人`
              : "已读回执",
          metadata: {
            readCount: input.activeReceipt.readCount ?? 0,
            unreadCount: input.activeReceipt.unreadCount ?? 0,
          },
        });
      }

      const focusPart = input.activeReceipt
        ? ` · 查看公告回执《${sanitizeTeacherContextText(input.activeReceipt.title, 22)}》（未读 ${input.activeReceipt.unreadCount ?? 0} 人）`
        : input.activeContact
          ? ` · 当前私信：${sanitizeTeacherContextText(input.activeContact.studentName, 14)} 家长`
          : "";
      const summaryRaw = `${classLabel} · 家校书信（${input.contactCount} 位联系人，未读 ${input.unreadContactCount} · ${input.announcementCount} 条公告）${focusPart}`;

      const quickPrompts = input.activeReceipt
        ? [
            `对《${sanitizeTeacherContextText(input.activeReceipt.title, 18)}》的未读家长起草一条礼貌催读提醒`,
            "总结当前公告要点并改写为更温和的家校通知",
            `查看 ${classLabel} 近期公告的家长阅读完成情况`,
          ]
        : input.activeContact
          ? [
              `结合 ${sanitizeTeacherContextText(input.activeContact.studentName, 12)} 近期学情，草拟一段温和清晰的家校沟通私信`,
              `调取 ${sanitizeTeacherContextText(input.activeContact.studentName, 12)} 的 360° 学情画像作为沟通参考`,
              "起草一份发给全班家长的本周学习提醒公告",
            ]
          : [
              `为 ${classLabel} 起草一份温和清晰的班级通知公告`,
              "排查未读公告家长并准备批量催读提醒",
              "起草一份面向家长群的本周作业与复习配合建议",
            ];

      return {
        sectionLabel: "家校书信",
        classId: input.activeClass?.id ?? null,
        classNameLabel: input.activeClass?.className,
        entities,
        contextSummary: sanitizeTeacherContextText(summaryRaw, TEACHER_VIEW_CONTEXT_MAX_SUMMARY_LENGTH),
        quickPrompts,
        prioritySlashIntents: [
          "remind_unread_parents",
          "create_announcement",
          "get_student_profile_360",
        ],
      };
    }

    case "classes": {
      if (input.profileStudent?.id) {
        pushUniqueEntity(entities, {
          type: "student",
          id: input.profileStudent.id,
          label: input.profileStudent.name,
          sublabel: input.profileStudent.studentNo
            ? `360° 画像 · 学号 ${input.profileStudent.studentNo}`
            : "360° 学情画像",
        });
      }

      const selectedList = (input.selectedStudents ?? []).slice(
        0,
        TEACHER_CLASSES_MAX_SELECTED_STUDENTS,
      );
      for (const stu of selectedList) {
        pushUniqueEntity(entities, {
          type: "student",
          id: stu.id,
          label: stu.name,
          sublabel: stu.studentNo ? `学号 ${stu.studentNo}` : "已勾选学生",
        });
      }

      const safeQuery = sanitizeTeacherContextText(input.searchQuery, 20);
      const selectedTotal = input.selectedStudents?.length ?? 0;
      const queryPart = safeQuery ? ` · 筛选「${safeQuery}」` : "";
      const selectionPart = selectedTotal > 0 ? ` · 已勾选 ${selectedTotal} 名学生` : "";
      const summaryRaw = `${classLabel} · 班级花名册（${input.studentCount} 名学生 · ${input.studyGroupCount} 个学习小组 · 状态 ${input.statusFilter}）${queryPart}${selectionPart}`;

      const quickPrompts = input.profileStudent
        ? [
            `分析 ${sanitizeTeacherContextText(input.profileStudent.name, 12)} 的 360° 学情画像与提分建议`,
            `为 ${sanitizeTeacherContextText(input.profileStudent.name, 12)} 定制一组针对性薄弱点练习`,
            `草拟发给 ${sanitizeTeacherContextText(input.profileStudent.name, 12)} 家长的阶段性反馈`,
          ]
        : selectedTotal > 0
          ? [
              `调取已勾选 ${selectedTotal} 名学生的 360° 学情画像并给出分层分组建议`,
              "为已勾选学生设计一份针对性分层作业草稿",
              "起草面向已勾选学生家长的关怀沟通话术",
            ]
          : [
              `分析 ${classLabel} 整体学情并给出分层学习小组编组建议`,
              "筛选本班近期需要重点关注的学生名单",
              "起草一份新学期/阶段性班级家校共育公告",
            ];

      return {
        sectionLabel: "班级花名册",
        classId: input.activeClass?.id ?? null,
        classNameLabel: input.activeClass?.className,
        entities,
        contextSummary: sanitizeTeacherContextText(summaryRaw, TEACHER_VIEW_CONTEXT_MAX_SUMMARY_LENGTH),
        quickPrompts,
        prioritySlashIntents: [
          "get_student_profile_360",
          "analyze_class_performance",
          "create_announcement",
        ],
      };
    }

    case "lesson-prep": {
      const safeTopic = sanitizeTeacherContextText(input.topic || "当前教案", 40);
      const safeSubject = sanitizeTeacherContextText(input.subject || "综合", 16);
      const safeDuration = sanitizeTeacherContextText(input.duration || "45", 8);
      if (input.activePlanId) {
        pushUniqueEntity(entities, {
          type: "lesson_plan",
          id: input.activePlanId,
          label: safeTopic,
          sublabel: `${safeSubject} · ${safeDuration} 分钟`,
        });
      }

      const summaryRaw = `正在备课：《${safeTopic}》（${safeSubject} · ${safeDuration} 分钟）`;
      const quickPrompts = [
        `帮我为《${safeTopic}》设计 3 道由浅入深的随堂检测题`,
        "把这份教案改写成 1 份简洁的课堂板书提纲",
        `结合 ${classLabel} 高频错题补充本课分层巩固练习`,
      ];

      return {
        sectionLabel: "活页备课",
        classId: input.activeClass?.id ?? null,
        classNameLabel: input.activeClass?.className,
        entities,
        contextSummary: sanitizeTeacherContextText(summaryRaw, TEACHER_VIEW_CONTEXT_MAX_SUMMARY_LENGTH),
        quickPrompts,
        prioritySlashIntents: [
          "generate_lesson_plan",
          "analyze_class_performance",
          "list_assignment_submissions",
        ],
      };
    }
  }
}

function areStringArraysEqual(
  a?: readonly string[],
  b?: readonly string[],
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function areFocusedEntitiesEqual(
  a?: readonly AgentFocusedEntity[],
  b?: readonly AgentFocusedEntity[],
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].type !== b[i].type ||
      a[i].id !== b[i].id ||
      a[i].label !== b[i].label ||
      a[i].sublabel !== b[i].sublabel
    ) {
      return false;
    }
  }
  return true;
}

function areTeacherContextPatchesShallowEqual(
  prev: AssistantContextPatch | null,
  next: AssistantContextPatch | null,
): boolean {
  if (prev === next) return true;
  if (!prev || !next) return false;
  return (
    prev.sectionLabel === next.sectionLabel &&
    prev.classId === next.classId &&
    prev.classNameLabel === next.classNameLabel &&
    prev.contextSummary === next.contextSummary &&
    areFocusedEntitiesEqual(prev.entities, next.entities) &&
    areStringArraysEqual(prev.quickPrompts, next.quickPrompts) &&
    areStringArraysEqual(prev.prioritySlashIntents, next.prioritySlashIntents)
  );
}

/**
 * 统一的教师端业务子视图全局助手上下文注册 Hook：
 * - 判别联合类型覆盖 assignments / gradebook / timetable / messages / classes / lesson-prep 六大视图；
 * - 内置脱敏、实体上限（≤8）、摘要截断（≤160）、180ms 防抖与浅比较；
 * - 严格禁止写入顶层 `studentId`，防止触发 `scopeKey` 抖动中断后台轮询。
 */
export function useTeacherViewAssistantContext(
  input: TeacherViewAssistantContextInput | null,
  debounceMs = TEACHER_VIEW_CONTEXT_DEBOUNCE_MS,
): void {
  const nextPatch = useMemo<AssistantContextPatch | null>(
    () => (input ? buildTeacherViewAssistantContextPatch(input) : null),
    [input],
  );

  const [debouncedPatch, setDebouncedPatch] = useState<AssistantContextPatch | null>(() => nextPatch);

  useEffect(() => {
    if (areTeacherContextPatchesShallowEqual(debouncedPatch, nextPatch)) {
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedPatch((prev) =>
        areTeacherContextPatchesShallowEqual(prev, nextPatch) ? prev : nextPatch,
      );
    }, debounceMs);
    return () => clearTimeout(timer);
  }, [debounceMs, debouncedPatch, nextPatch]);

  useRegisterAssistantContext(debouncedPatch, "view");
}
