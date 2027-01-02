import type {
  GradebookAssignmentSummary,
  GradebookStudentRow,
  HomeSchoolContactParent,
} from "@shared/types";
import type { BatchMessageRecipientInput } from "@/lib/batch-messaging-api";

export type GradebookMessageCondition =
  | "missing"
  | "ungraded_or_draft"
  | "late"
  | "score_below"
  | "score_above"
  | "filtered_roster";

export type GradebookDeliveryChannel = "parents" | "students" | "both";

export type GradebookTemplateLocale = "zh-CN" | "en";

export interface GradebookLinkedParentInfo {
  parentId: string;
  parentName: string;
  parentNameEn: string;
  relationship: string;
  classId: string;
}

export interface GradebookRecipientRow {
  studentId: string;
  studentNo?: string;
  studentName: string;
  studentNameEn: string;
  score: number | null;
  isDraftGrade: boolean;
  statusSummary: string;
  parents: GradebookLinkedParentInfo[];
  hasLinkedParent: boolean;
}

export interface GradebookStudentNoticeResultState {
  status: "pending" | "sent" | "failed";
  messageId?: string;
  error?: string;
}

export interface GradebookConditionOption {
  value: GradebookMessageCondition;
  label: string;
  shortLabel: string;
  requiresAssignment: boolean;
  requiresThreshold: boolean;
}

export const GRADEBOOK_MESSAGE_CONDITION_OPTIONS: GradebookConditionOption[] = [
  {
    value: "missing",
    label: "未提交",
    shortLabel: "未提交",
    requiresAssignment: true,
    requiresThreshold: false,
  },
  {
    value: "ungraded_or_draft",
    label: "未批改 / 草稿",
    shortLabel: "未批改/草稿",
    requiresAssignment: true,
    requiresThreshold: false,
  },
  {
    value: "late",
    label: "迟交",
    shortLabel: "迟交",
    requiresAssignment: true,
    requiresThreshold: false,
  },
  {
    value: "score_below",
    label: "低于指定分数",
    shortLabel: "低于分数",
    requiresAssignment: true,
    requiresThreshold: true,
  },
  {
    value: "score_above",
    label: "高于指定分数",
    shortLabel: "高于分数",
    requiresAssignment: true,
    requiresThreshold: true,
  },
  {
    value: "filtered_roster",
    label: "当前顶栏筛选结果",
    shortLabel: "当前筛选名单",
    requiresAssignment: false,
    requiresThreshold: false,
  },
];

export const GRADEBOOK_STATUS_FILTER_LABELS: Record<string, { zh: string; en: string }> = {
  all: { zh: "全部学生", en: "All students" },
  missing: { zh: "含缺交学生", en: "Students with missing work" },
  late: { zh: "含迟交学生", en: "Students with late submissions" },
  returned: { zh: "待订正学生", en: "Students needing revision" },
  draft: { zh: "含草稿成绩学生", en: "Students with draft grades" },
  outlier: { zh: "离群异常学生", en: "Outlier students" },
};

export function filterStudentsByGradebookCondition(params: {
  allStudents: readonly GradebookStudentRow[];
  filteredStudents: readonly GradebookStudentRow[];
  condition: GradebookMessageCondition;
  assignmentId: string | null;
  scoreThreshold: number | null;
}): GradebookStudentRow[] {
  const { allStudents, filteredStudents, condition, assignmentId, scoreThreshold } = params;

  if (condition === "filtered_roster") {
    return [...filteredStudents];
  }

  if (!assignmentId) {
    return [];
  }

  return allStudents.filter((student) => {
    const cell = student.scores[assignmentId];
    if (condition === "missing") {
      return !cell || (cell.status === "pending" && (cell.score === null || cell.score === undefined));
    }

    if (!cell || cell.status === "not_assigned" || cell.status === "excused") {
      return false;
    }

    if (condition === "ungraded_or_draft") {
      return (
        cell.status === "submitted" ||
        Boolean(cell.isDraftGrade) ||
        (cell.status === "returned" && (cell.score === null || cell.score === undefined))
      );
    }

    if (condition === "late") {
      return Boolean(cell.isLate || cell.status === "late" || (cell.latePenaltyApplied ?? 0) > 0);
    }

    if (condition === "score_below") {
      if (scoreThreshold === null || Number.isNaN(scoreThreshold)) return false;
      return typeof cell.score === "number" && cell.score < scoreThreshold;
    }

    if (condition === "score_above") {
      if (scoreThreshold === null || Number.isNaN(scoreThreshold)) return false;
      return typeof cell.score === "number" && cell.score > scoreThreshold;
    }

    return false;
  });
}

export function formatGradebookRecipientCellSummary(
  student: GradebookStudentRow,
  assignment: GradebookAssignmentSummary | null,
  condition: GradebookMessageCondition,
  activeFilterLabel?: string,
): { summary: string; score: number | null; isDraftGrade: boolean } {
  if (condition === "filtered_roster" || !assignment) {
    const avg =
      typeof student.weightedAverageScore === "number"
        ? student.weightedAverageScore
        : student.averageScore;
    const avgText = typeof avg === "number" ? `均分 ${avg.toFixed(1)}` : "暂无均分";
    const prefix = activeFilterLabel ? `${activeFilterLabel} · ` : "";
    return {
      summary: `${prefix}${avgText}`,
      score: avg ?? null,
      isDraftGrade: Object.values(student.scores).some((c) => Boolean(c?.isDraftGrade)),
    };
  }

  const cell = student.scores[assignment.id];
  if (!cell || (cell.status === "pending" && (cell.score === null || cell.score === undefined))) {
    return { summary: "未提交", score: null, isDraftGrade: false };
  }
  if (cell.status === "excused") {
    return { summary: "免考 (EX)", score: null, isDraftGrade: false };
  }
  if (cell.status === "not_assigned") {
    return { summary: "未布置", score: null, isDraftGrade: false };
  }

  const parts: string[] = [];
  if (typeof cell.score === "number") {
    parts.push(`${cell.score} / ${assignment.maxScore} 分`);
  } else if (cell.status === "submitted") {
    parts.push("已交待批改");
  } else if (cell.status === "returned") {
    parts.push("待订正");
  }

  if (cell.isDraftGrade) {
    parts.push("草稿未发布");
  }
  if (cell.isLate || cell.status === "late" || (cell.latePenaltyApplied ?? 0) > 0) {
    parts.push(
      cell.latePenaltyApplied && cell.latePenaltyApplied > 0
        ? `迟交 -${cell.latePenaltyApplied}`
        : "迟交",
    );
  }

  return {
    summary: parts.length > 0 ? parts.join(" · ") : "待处理",
    score: typeof cell.score === "number" ? cell.score : null,
    isDraftGrade: Boolean(cell.isDraftGrade),
  };
}

export function buildGradebookRecipientRows(params: {
  students: readonly GradebookStudentRow[];
  contacts: readonly HomeSchoolContactParent[];
  assignment: GradebookAssignmentSummary | null;
  condition: GradebookMessageCondition;
  activeFilterLabel?: string;
}): GradebookRecipientRow[] {
  const { students, contacts, assignment, condition, activeFilterLabel } = params;

  const parentsByStudent = new Map<string, GradebookLinkedParentInfo[]>();
  for (const contact of contacts) {
    const list = parentsByStudent.get(contact.studentId) ?? [];
    if (!list.some((p) => p.parentId === contact.parentId)) {
      list.push({
        parentId: contact.parentId,
        parentName: contact.parentName,
        parentNameEn: contact.parentNameEn,
        relationship: contact.relationship,
        classId: contact.classId,
      });
      parentsByStudent.set(contact.studentId, list);
    }
  }

  return students.map((student) => {
    const parents = parentsByStudent.get(student.studentId) ?? [];
    const cellInfo = formatGradebookRecipientCellSummary(
      student,
      assignment,
      condition,
      activeFilterLabel,
    );
    return {
      studentId: student.studentId,
      studentNo: student.studentNo,
      studentName: student.displayName,
      studentNameEn: student.displayNameEn || student.displayName,
      score: cellInfo.score,
      isDraftGrade: cellInfo.isDraftGrade,
      statusSummary: cellInfo.summary,
      parents,
      hasLinkedParent: parents.length > 0,
    };
  });
}

export function countDraftGradeRecipients(rows: readonly GradebookRecipientRow[]): number {
  let count = 0;
  for (const row of rows) {
    if (row.isDraftGrade) count += 1;
  }
  return count;
}

export function shouldShowDraftGradeLeakWarning(
  condition: GradebookMessageCondition,
  selectedRows: readonly GradebookRecipientRow[],
): boolean {
  if (condition !== "score_below" && condition !== "score_above" && condition !== "ungraded_or_draft") {
    return false;
  }
  return countDraftGradeRecipients(selectedRows) > 0;
}

export function buildParentBatchRecipients(
  rows: readonly GradebookRecipientRow[],
  selectedStudentIds: ReadonlySet<string>,
  fallbackClassId: string,
): {
  recipients: BatchMessageRecipientInput[];
  skippedUnboundStudents: GradebookRecipientRow[];
} {
  const recipients: BatchMessageRecipientInput[] = [];
  const skippedUnboundStudents: GradebookRecipientRow[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    if (!selectedStudentIds.has(row.studentId)) continue;
    if (row.parents.length === 0) {
      skippedUnboundStudents.push(row);
      continue;
    }
    for (const parent of row.parents) {
      const pairKey = `${row.studentId}::${parent.parentId}`;
      if (seen.has(pairKey)) continue;
      seen.add(pairKey);
      recipients.push({
        studentId: row.studentId,
        parentId: parent.parentId,
        classId: parent.classId || fallbackClassId || undefined,
      });
    }
  }

  return { recipients, skippedUnboundStudents };
}

export function extractFailedStudentRecipients(
  rows: readonly GradebookRecipientRow[],
  studentResults: Record<string, GradebookStudentNoticeResultState>,
): GradebookRecipientRow[] {
  return rows.filter((row) => studentResults[row.studentId]?.status === "failed");
}

export function getGradebookMessageTemplate(params: {
  condition: GradebookMessageCondition;
  locale: GradebookTemplateLocale;
  assignmentTitle?: string;
  scoreThreshold?: number | null;
  statusFilterKey?: string;
}): { subject: string; body: string } {
  const { condition, locale, assignmentTitle, scoreThreshold, statusFilterKey } = params;
  const isEn = locale === "en";
  const asgName = assignmentTitle?.trim() || (isEn ? "the recent assignment" : "本次作业");
  const thresholdText =
    typeof scoreThreshold === "number" && !Number.isNaN(scoreThreshold)
      ? String(scoreThreshold)
      : isEn
        ? "the target score"
        : "目标分数";
  const filterMeta =
    GRADEBOOK_STATUS_FILTER_LABELS[statusFilterKey ?? "all"] ?? GRADEBOOK_STATUS_FILTER_LABELS.all;
  const filterLabel = isEn ? filterMeta.en : filterMeta.zh;

  if (isEn) {
    switch (condition) {
      case "missing":
        return {
          subject: `Reminder: Missing submission for "${asgName}"`,
          body: `Hello {{parentName}}, {{studentName}} has not yet submitted "${asgName}" in {{className}}. Please help remind {{studentName}} to complete and submit it as soon as possible. Feel free to reach out if any support is needed.`,
        };
      case "ungraded_or_draft":
        return {
          subject: `Update on "${asgName}" progress`,
          body: `Hello {{parentName}}, we are currently reviewing "{{studentName}}"'s work for "${asgName}" in {{className}}. Please encourage {{studentName}} to review any feedback or revision notes once grades are officially released.`,
        };
      case "late":
        return {
          subject: `Follow-up: Late submission for "${asgName}"`,
          body: `Hello {{parentName}}, {{studentName}}'s submission for "${asgName}" in {{className}} was turned in after the deadline. Let's work together to help {{studentName}} plan homework time more steadily going forward.`,
        };
      case "score_below":
        return {
          subject: `Study support follow-up for "${asgName}"`,
          body: `Hello {{parentName}}, based on recent work in "${asgName}" (below ${thresholdText}) in {{className}}, {{studentName}} could benefit from targeted review on the key concepts. Let's arrange a quick follow-up or practice plan together.`,
        };
      case "score_above":
        return {
          subject: `Great progress on "${asgName}"`,
          body: `Hello {{parentName}}, great news! {{studentName}} showed strong mastery on "${asgName}" (above ${thresholdText}) in {{className}}. Thank you for your continued encouragement at home!`,
        };
      case "filtered_roster":
      default:
        return {
          subject: `{{className}} Learning Follow-up (${filterLabel})`,
          body: `Hello {{parentName}}, this is a quick learning check-in regarding {{studentName}} in {{className}} (${filterLabel}). Please review recent assignments together and let me know if any extra support would be helpful.`,
        };
    }
  }

  switch (condition) {
    case "missing":
      return {
        subject: `《${asgName}》未提交作业提醒`,
        body: `{{parentName}}您好，{{className}}的《${asgName}》目前尚未收到{{studentName}}同学的提交记录。烦请提醒并协助孩子尽快补交；如在完成过程中遇到困难，欢迎随时在平台与我联系。`,
      };
    case "ungraded_or_draft":
      return {
        subject: `《${asgName}》批改进度与复盘提醒`,
        body: `{{parentName}}您好，{{className}}《${asgName}》正在批改复核中。待成绩正式发布后，烦请提醒{{studentName}}同学及时查看评语与错题解析，做好巩固订正。`,
      };
    case "late":
      return {
        subject: `《${asgName}》迟交情况沟通`,
        body: `{{parentName}}您好，{{className}}{{studentName}}同学本次《${asgName}》为迟交提交。建议家校配合帮助孩子合理规划晚间作业节奏，养成按时提交的好习惯。`,
      };
    case "score_below":
      return {
        subject: `《${asgName}》阶段学习辅导建议`,
        body: `{{parentName}}您好，结合{{className}}《${asgName}》的完成情况（低于 ${thresholdText} 分），{{studentName}}同学在核心知识点上还有巩固提升空间。建议近期针对薄弱题型加强练习，如需安排课后答疑欢迎随时沟通。`,
      };
    case "score_above":
      return {
        subject: `《${asgName}》优秀表现表扬`,
        body: `{{parentName}}您好，喜报！{{className}}{{studentName}}同学在本次《${asgName}》中表现优异（高于 ${thresholdText} 分），知识掌握扎实。特此表扬，感谢您一直以来的支持与鼓励！`,
      };
    case "filtered_roster":
    default:
      return {
        subject: `{{className}}近期学习跟进提醒（${filterLabel}）`,
        body: `{{parentName}}您好，关于{{className}}{{studentName}}同学近期学习情况（${filterLabel}），特发来阶段跟进提醒。烦请关注近期作业完成与订正进度，如有需要欢迎随时与我沟通。`,
      };
  }
}

export function renderStudentDirectMessageText(
  template: string,
  locale: GradebookTemplateLocale,
  values: { studentName: string; className: string },
): string {
  const isEn = locale === "en";
  const student = values.studentName.trim() || (isEn ? "Student" : "同学");
  const className = values.className.trim() || (isEn ? "Class" : "班级");
  const parentFallback = isEn ? student : `${student}同学`;
  return template
    .replaceAll("{{studentName}}", student)
    .replaceAll("{{className}}", className)
    .replaceAll("{{parentName}}", parentFallback);
}
