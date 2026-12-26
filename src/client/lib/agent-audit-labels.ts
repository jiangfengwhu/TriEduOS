import type { Locale } from "../../shared/types";

interface BilingualPair {
  zh: string;
  en: string;
}

const AUDIT_TOOL_LABELS: Record<string, BilingualPair> = {
  acknowledge_parent_announcement: {
    zh: "签收校园公告",
    en: "Acknowledge Announcement",
  },
  add_student_mistake: {
    zh: "收录错题到错题本",
    en: "Add Mistake to Notebook",
  },
  collect_questions_to_bank: {
    zh: "收藏题目至校本题库",
    en: "Save Questions to Bank",
  },
  create_and_save_lesson_plan: {
    zh: "创建并保存教案",
    en: "Create & Save Lesson Plan",
  },
  create_class_assignment: {
    zh: "创建班级作业",
    en: "Create Class Assignment",
  },
  create_parent_leave_request: {
    zh: "提交子女请假申请",
    en: "Submit Leave Request",
  },
  create_teacher_comment_template: {
    zh: "新增评语模板",
    en: "Create Comment Template",
  },
  generate_weak_point_practice: {
    zh: "生成薄弱点变式练习",
    en: "Generate Targeted Practice",
  },
  get_assignment_question_analytics: {
    zh: "分析作业逐题作答情况",
    en: "Analyze Assignment Questions",
  },
  get_child_behavior_praise: {
    zh: "查询子女课堂表扬记录",
    en: "View Child Behavior Praise",
  },
  get_child_companion_overview: {
    zh: "查询子女成长伴学概览",
    en: "View Child Learning Overview",
  },
  get_child_timetable_overrides: {
    zh: "查询子女课表调课变动",
    en: "Check Timetable Overrides",
  },
  get_class_gradebook_analytics: {
    zh: "分析班级成绩分布",
    en: "Analyze Class Gradebook",
  },
  get_class_gradebook_weights: {
    zh: "查询班级成绩权重配置",
    en: "View Gradebook Weights",
  },
  get_gradebook: {
    zh: "查询班级成绩册",
    en: "View Gradebook",
  },
  get_student_learning_hub: {
    zh: "查询学生学习总览",
    en: "View Student Learning Hub",
  },
  get_student_profile_360: {
    zh: "查询学生学情画像",
    en: "View Student 360 Profile",
  },
  get_timetable: {
    zh: "查询课程表",
    en: "View Timetable",
  },
  grade_assignment_submission: {
    zh: "批改学生作业提交",
    en: "Grade Assignment Submission",
  },
  list_and_ack_notifications: {
    zh: "查看并确认通知消息",
    en: "View & Acknowledge Notifications",
  },
  list_assignment_submissions: {
    zh: "查询作业提交明细",
    en: "List Assignment Submissions",
  },
  list_class_assignments: {
    zh: "查询班级作业列表",
    en: "List Class Assignments",
  },
  list_class_students_and_parents: {
    zh: "查询班级学生与家长名册",
    en: "List Class Roster & Parents",
  },
  list_due_mistakes: {
    zh: "查询到期复习错题",
    en: "List Due Mistake Reviews",
  },
  list_pending_leaves_and_announcements: {
    zh: "查询待审请假与公告",
    en: "List Pending Leaves & Notices",
  },
  list_teacher_comment_templates: {
    zh: "查询教师评语模板",
    en: "List Comment Templates",
  },
  publish_announcement: {
    zh: "发布校园公告",
    en: "Publish Announcement",
  },
  publish_assignment: {
    zh: "发布班级作业",
    en: "Publish Assignment",
  },
  query_student_knowledge_graph: {
    zh: "查询知识图谱掌握度",
    en: "Query Knowledge Graph",
  },
  record_class_attendance: {
    zh: "登记班级考勤",
    en: "Record Class Attendance",
  },
  remind_missing_submissions: {
    zh: "提醒未交作业学生",
    en: "Remind Missing Submissions",
  },
  remind_unread_parents: {
    zh: "提醒未读公告家长",
    en: "Remind Unread Parents",
  },
  review_leave_request: {
    zh: "审批请假申请",
    en: "Review Leave Request",
  },
  schedule_mistake_review: {
    zh: "安排错题复习计划",
    en: "Schedule Mistake Review",
  },
  search_courseware_documents: {
    zh: "检索课件与讲义资料",
    en: "Search Courseware Documents",
  },
  search_school_question_bank: {
    zh: "检索校本题库",
    en: "Search School Question Bank",
  },
  search_textbook_curriculum: {
    zh: "检索教材章节与知识点",
    en: "Search Textbook Curriculum",
  },
  send_home_school_message: {
    zh: "发送家校沟通消息",
    en: "Send Home-School Message",
  },
  start_or_resume_socratic_tutor: {
    zh: "启动苏格拉底启发辅导",
    en: "Start Socratic Tutor",
  },
  update_class_gradebook_weights: {
    zh: "更新班级成绩权重",
    en: "Update Gradebook Weights",
  },
};

const RISK_LEVEL_LABELS: Record<
  string,
  { zh: string; en: string; tone: "neutral" | "warning" | "danger" }
> = {
  read: { zh: "只读查询", en: "Read-only", tone: "neutral" },
  write: { zh: "写入变更", en: "Write", tone: "warning" },
  high_risk: { zh: "高风险操作", en: "High Risk", tone: "danger" },
};

const DECISION_LABELS: Record<string, BilingualPair> = {
  auto_approved: { zh: "自动放行", en: "Auto-approved" },
  approved: { zh: "已确认执行", en: "Approved" },
  confirmed: { zh: "已确认执行", en: "Confirmed" },
  user_approved: { zh: "人工确认通过", en: "User Approved" },
  rejected: { zh: "已拒绝", en: "Rejected" },
  user_rejected: { zh: "人工拒绝", en: "User Rejected" },
  denied: { zh: "已拦截", en: "Denied" },
  cancelled: { zh: "已取消", en: "Cancelled" },
  canceled: { zh: "已取消", en: "Cancelled" },
  expired: { zh: "已过期", en: "Expired" },
  pending: { zh: "待确认", en: "Pending" },
  blocked: { zh: "已拦截", en: "Blocked" },
};

const OUTCOME_LABELS: Record<string, { zh: string; en: string; isError: boolean }> = {
  ok: { zh: "执行成功", en: "Succeeded", isError: false },
  success: { zh: "执行成功", en: "Succeeded", isError: false },
  completed: { zh: "已完成", en: "Completed", isError: false },
  failed: { zh: "执行失败", en: "Failed", isError: true },
  error: { zh: "执行异常", en: "Error", isError: true },
  blocked: { zh: "已拦截", en: "Blocked", isError: true },
  denied: { zh: "权限拒绝", en: "Denied", isError: true },
  forbidden: { zh: "无权限", en: "Forbidden", isError: true },
  cancelled: { zh: "已取消", en: "Cancelled", isError: false },
  canceled: { zh: "已取消", en: "Cancelled", isError: false },
  expired: { zh: "已过期", en: "Expired", isError: true },
  timeout: { zh: "执行超时", en: "Timed Out", isError: true },
  pending: { zh: "处理中", en: "Pending", isError: false },
};

function humanizeSnakeCase(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return trimmed
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

export function formatAuditToolLabel(toolName: string | null | undefined, locale: Locale): string {
  const normalized = (toolName ?? "").trim();
  if (!normalized) {
    return locale === "en" ? "System Action" : "系统操作";
  }
  const hit = AUDIT_TOOL_LABELS[normalized];
  if (hit) {
    return locale === "en" ? hit.en : hit.zh;
  }
  const humanized = humanizeSnakeCase(normalized);
  return locale === "en" ? humanized : `系统工具（${humanized}）`;
}

export function formatAuditRiskLevel(
  riskLevel: string | null | undefined,
  locale: Locale,
): { label: string; tone: "neutral" | "warning" | "danger" } {
  const normalized = (riskLevel ?? "").trim().toLowerCase();
  const hit = RISK_LEVEL_LABELS[normalized];
  if (hit) {
    return {
      label: locale === "en" ? hit.en : hit.zh,
      tone: hit.tone,
    };
  }
  const fallback = humanizeSnakeCase(riskLevel ?? "") || (locale === "en" ? "Standard" : "常规");
  return { label: fallback, tone: "neutral" };
}

export function formatAuditDecision(decision: string | null | undefined, locale: Locale): string {
  const normalized = (decision ?? "").trim().toLowerCase();
  if (!normalized) {
    return locale === "en" ? "Recorded" : "已记录";
  }
  const hit = DECISION_LABELS[normalized];
  if (hit) {
    return locale === "en" ? hit.en : hit.zh;
  }
  return humanizeSnakeCase(normalized);
}

export function formatAuditOutcomeStatus(
  outcomeStatus: string | null | undefined,
  locale: Locale,
): { label: string; isError: boolean } {
  const normalized = (outcomeStatus ?? "").trim().toLowerCase();
  if (!normalized) {
    return {
      label: locale === "en" ? "Unknown" : "状态未知",
      isError: false,
    };
  }
  const hit = OUTCOME_LABELS[normalized];
  if (hit) {
    return {
      label: locale === "en" ? hit.en : hit.zh,
      isError: hit.isError,
    };
  }
  return {
    label: humanizeSnakeCase(normalized),
    isError: true,
  };
}
