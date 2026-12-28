import type {
  AgentEntityType,
  AgentFocusedEntity,
  Locale,
  UserRole,
} from "../../shared/types";
import { getEntityKey } from "./agent-store";
import type { AIPromptTemplateItem } from "./ai-custom-instructions-api";
import type { GlobalSearchEntityType, GlobalSearchItem } from "./search-api";

export const MENTION_SEARCH_DEBOUNCE_MS = 250;
export const MAX_MANUAL_ATTACHED_ENTITIES = 8;

export type ComposerTriggerKind = "mention" | "slash";

export interface ComposerTriggerMatch {
  kind: ComposerTriggerKind;
  query: string;
  /** 触发符号（@ 或 /）在文本中的起始索引 */
  start: number;
  /** 光标结束索引 */
  end: number;
}

export interface SlashCommandItem {
  id: string;
  /** 展示与过滤用的命令名（不含前导 /） */
  command: string;
  commandEn: string;
  labelZh: string;
  labelEn: string;
  descriptionZh: string;
  descriptionEn: string;
  templateZh: string;
  templateEn: string;
  roles: readonly UserRole[];
  keywords: readonly string[];
  /** 可选：提示该指令对应的工具意图名称 */
  toolIntent?: string;
  /** 指令来源：builtin（内置）或 custom（我的自定义模板） */
  source?: "builtin" | "custom";
  /** 自定义模板是否置顶（置顶模板始终排在内置指令之前） */
  isPinned?: boolean;
  /** 自定义模板使用次数 */
  useCount?: number;
  /** 自定义模板数据库主键 ID */
  templateId?: string;
}

const MENTION_BOUNDARY_REGEX = /[\s,，。、;；:：!！?？(（[【{「『]/;

/**
 * 识别全局输入框光标处是否处于 `@` 引用或 `/` 斜杠指令触发态。
 * 严格守卫：中文/日文等 IME 组合输入态（isComposing === true）绝不触发任何浮层。
 */
export function detectComposerTrigger(
  value: string,
  caretIndex: number,
  isComposing: boolean,
): ComposerTriggerMatch | null {
  if (isComposing) return null;
  if (!value || caretIndex <= 0) return null;

  const safeCaret = Math.min(Math.max(0, caretIndex), value.length);
  const prefix = value.slice(0, safeCaret);

  const mentionMatch = findMentionTrigger(prefix, safeCaret);
  const slashMatch = findSlashTrigger(prefix, safeCaret);

  if (mentionMatch && slashMatch) {
    return mentionMatch.start > slashMatch.start ? mentionMatch : slashMatch;
  }
  return mentionMatch ?? slashMatch;
}

function findMentionTrigger(prefix: string, caret: number): ComposerTriggerMatch | null {
  const atIdx = prefix.lastIndexOf("@");
  if (atIdx === -1) return null;

  // @ 必须位于文本开头或分隔符之后，避免邮箱地址（如 a@b.com）误触
  if (atIdx > 0 && !MENTION_BOUNDARY_REGEX.test(prefix[atIdx - 1])) {
    return null;
  }

  const query = prefix.slice(atIdx + 1);
  if (/\s/.test(query) || query.length > 50) {
    return null;
  }

  return {
    kind: "mention",
    query,
    start: atIdx,
    end: caret,
  };
}

function findSlashTrigger(prefix: string, caret: number): ComposerTriggerMatch | null {
  const slashIdx = prefix.lastIndexOf("/");
  if (slashIdx === -1) return null;

  // `/` 必须位于行首或空格/换行之后，避免 URL 或分数（如 1/2）误触
  if (slashIdx > 0 && !/\s/.test(prefix[slashIdx - 1])) {
    return null;
  }

  const query = prefix.slice(slashIdx + 1);
  if (/\s/.test(query) || query.length > 32) {
    return null;
  }

  return {
    kind: "slash",
    query,
    start: slashIdx,
    end: caret,
  };
}

/**
 * 选中 `@` 候选实体后，清除输入框中的 `@query` 触发片段并返回新的文本与光标位置。
 */
export function applyMentionSelection(
  value: string,
  trigger: ComposerTriggerMatch,
): { nextValue: string; nextCaret: number } {
  const before = value.slice(0, trigger.start);
  const after = value.slice(trigger.end);

  // 避免移除触发片段后产生多余双空格
  if (before.endsWith(" ") && after.startsWith(" ")) {
    const nextValue = before + after.slice(1);
    return { nextValue, nextCaret: before.length };
  }

  const nextValue = before + after;
  return { nextValue, nextCaret: before.length };
}

/**
 * 选中 `/` 斜杠指令后，将 `/query` 替换为对应的结构化指令模板并返回新的文本与光标位置。
 */
export function applySlashSelection(
  value: string,
  trigger: ComposerTriggerMatch,
  command: SlashCommandItem,
  locale: Locale,
): { nextValue: string; nextCaret: number } {
  const template = locale === "en" ? command.templateEn : command.templateZh;
  const before = value.slice(0, trigger.start);
  const after = value.slice(trigger.end);
  const spacerAfter = after.length > 0 && !after.startsWith(" ") ? " " : "";
  const nextValue = `${before}${template}${spacerAfter}${after}`;
  const nextCaret = before.length + template.length;
  return { nextValue, nextCaret };
}

/**
 * 将后端 GET /api/search 返回的 GlobalSearchEntityType 映射为 AgentEntityType。
 */
export function mapSearchEntityTypeToAgentType(
  entityType: GlobalSearchEntityType,
): AgentEntityType {
  switch (entityType) {
    case "class":
      return "class";
    case "student":
      return "student";
    case "assignment":
      return "assignment";
    case "announcement":
      return "announcement";
    case "textbook":
      return "textbook";
    case "lesson_plan":
      return "lesson_plan";
    case "mistake":
      return "mistake";
    case "course":
      return "document";
    case "class_qa":
      return "class_qa";
  }
}

/**
 * 将跨实体搜索结果项转换为可挂载至 AgentContextPayload.entities 的 AgentFocusedEntity。
 */
export function mapSearchItemToAgentEntity(
  item: GlobalSearchItem,
  locale: Locale,
): AgentFocusedEntity {
  const label = locale === "en" && item.titleEn ? item.titleEn : item.title;
  const sublabel = locale === "en" && item.subtitleEn ? item.subtitleEn : item.subtitle;

  return {
    type: mapSearchEntityTypeToAgentType(item.entityType),
    id: item.id,
    label: label.trim() || item.id,
    ...(sublabel ? { sublabel } : {}),
    metadata: {
      ...(item.meta ?? {}),
      manualAttached: true,
      sourceEntityType: item.entityType,
      targetTab: item.targetTab,
      ...(item.classId ? { classId: item.classId } : {}),
      ...(item.childStudentId ? { childStudentId: item.childStudentId } : {}),
    },
  };
}

/**
 * 幂等去重合并实体列表（基于 `type:id` 唯一键）。
 */
export function mergeUniqueAgentEntities(
  existing: readonly AgentFocusedEntity[],
  incoming: AgentFocusedEntity,
): AgentFocusedEntity[] {
  const key = getEntityKey(incoming);
  const idx = existing.findIndex((ent) => getEntityKey(ent) === key);
  if (idx === -1) {
    return [...existing, incoming];
  }
  const next = [...existing];
  next[idx] = {
    ...existing[idx],
    ...incoming,
    metadata: {
      ...(existing[idx].metadata ?? {}),
      ...(incoming.metadata ?? {}),
    },
  };
  return next;
}

/**
 * 判断实体是否为通过 `@` 或 `+` 手动跨页附加的实体。
 */
export function isManuallyAttachedEntity(entity: AgentFocusedEntity): boolean {
  return entity.metadata?.manualAttached === true;
}

/**
 * 为实体补充 `metadata.manualAttached = true` 标记（用于手动快捷挂载当前页实体或搜索结果）。
 */
export function markEntityManuallyAttached(entity: AgentFocusedEntity): AgentFocusedEntity {
  return {
    ...entity,
    metadata: {
      ...(entity.metadata ?? {}),
      manualAttached: true,
    },
  };
}

/**
 * 合并页面自动感知实体与用户手动挂载实体，基于 `type:id` 幂等去重并保留 `manualAttached: true`。
 */
export function mergeContextEntities(
  pageEntities: readonly AgentFocusedEntity[] | undefined,
  manualEntities: readonly AgentFocusedEntity[],
): AgentFocusedEntity[] {
  let merged: AgentFocusedEntity[] = [];
  for (const ent of pageEntities ?? []) {
    merged = mergeUniqueAgentEntities(merged, ent);
  }
  for (const ent of manualEntities) {
    merged = mergeUniqueAgentEntities(merged, markEntityManuallyAttached(ent));
  }
  return merged;
}

/**
 * 获取跨实体搜索类型的双语分组标题。
 */
export function getSearchEntityGroupLabel(
  entityType: GlobalSearchEntityType,
  locale: Locale,
): string {
  const isEn = locale === "en";
  switch (entityType) {
    case "class":
      return isEn ? "Classes" : "班级";
    case "student":
      return isEn ? "Students" : "学生";
    case "assignment":
      return isEn ? "Assignments" : "作业";
    case "announcement":
      return isEn ? "Announcements" : "公告";
    case "textbook":
      return isEn ? "Textbooks" : "教材";
    case "lesson_plan":
      return isEn ? "Lesson Plans" : "教案";
    case "mistake":
      return isEn ? "Mistakes" : "错题";
    case "course":
      return isEn ? "Courses" : "课程";
    case "class_qa":
      return isEn ? "Class Q&A" : "班级答疑";
  }
}

/**
 * 角色感知的 `/` 斜杠快捷指令注册表。
 */
export const SLASH_COMMANDS: readonly SlashCommandItem[] = [
  // ---- 教师指令 ----
  {
    id: "teacher-analyze-class",
    command: "分析学情",
    commandEn: "analyze-class",
    labelZh: "分析班级学情",
    labelEn: "Analyze Class Performance",
    descriptionZh: "汇总成绩分布、及格率与需重点关注学生名单",
    descriptionEn: "Summarize score distribution, pass rate, and at-risk students",
    templateZh: "请结合当前已挂载的班级或作业上下文，分析学情分布、薄弱知识点并列出需重点关注的学生：",
    templateEn: "Analyze class performance, weak knowledge points, and students needing support based on the attached context: ",
    roles: ["teacher", "admin"],
    keywords: ["学情", "成绩", "分析", "风险", "analytics", "gradebook", "score"],
    toolIntent: "analyze_class_performance",
  },
  {
    id: "teacher-lesson-plan",
    command: "生成教案",
    commandEn: "lesson-plan",
    labelZh: "生成分层教案",
    labelEn: "Generate Lesson Plan",
    descriptionZh: "按教学主题与已引用教材生成 45 分钟结构化分层教案",
    descriptionEn: "Draft a 45-minute differentiated lesson plan from topic and attached textbook",
    templateZh: "请为当前班级生成一份 45 分钟结构化分层教案（含教学目标、重难点与分层练习），主题：",
    templateEn: "Generate a 45-minute differentiated lesson plan (objectives, key/difficult points, exercises) on topic: ",
    roles: ["teacher"],
    keywords: ["备课", "教案", "分层", "教学设计", "lesson", "prep", "plan"],
    toolIntent: "generate_lesson_plan",
  },
  {
    id: "teacher-announcement",
    command: "起草公告",
    commandEn: "draft-notice",
    labelZh: "起草班级公告",
    labelEn: "Draft Class Announcement",
    descriptionZh: "起草家校通知草稿并在确认后发布至指定班级",
    descriptionEn: "Draft a clear parent/student announcement ready for review",
    templateZh: "请帮我起草一份温和清晰的班级通知公告，主题与要点：",
    templateEn: "Help me draft a warm and clear class announcement covering: ",
    roles: ["teacher", "admin"],
    keywords: ["公告", "通知", "家校", "发布", "announcement", "notice", "publish"],
    toolIntent: "create_announcement",
  },
  {
    id: "teacher-assignment-remind",
    command: "催交作业",
    commandEn: "remind-homework",
    labelZh: "作业进度与催交",
    labelEn: "Assignment Progress & Reminder",
    descriptionZh: "排查未提交/待批改学生并起草礼貌提醒",
    descriptionEn: "Check missing submissions and draft polite reminders",
    templateZh: "请查询已关联作业的提交进度，列出未提交名单并起草一条礼貌的催交提醒：",
    templateEn: "Check submission status for the attached assignment, list missing students, and draft a polite reminder: ",
    roles: ["teacher"],
    keywords: ["作业", "未交", "批改", "提醒", "assignment", "homework", "missing", "remind"],
    toolIntent: "list_assignment_submissions",
  },
  {
    id: "teacher-attendance-leave",
    command: "查考勤请假",
    commandEn: "attendance",
    labelZh: "汇总考勤与请假",
    labelEn: "Attendance & Leave Summary",
    descriptionZh: "查看待审批请假单及近期考勤异常记录",
    descriptionEn: "Review pending leave requests and recent attendance anomalies",
    templateZh: "请汇总当前班级的待审批请假单和近期考勤异常情况：",
    templateEn: "Summarize pending leave requests and recent attendance anomalies for the current class: ",
    roles: ["teacher", "admin"],
    keywords: ["考勤", "请假", "审批", "缺勤", "attendance", "leave"],
    toolIntent: "list_leave_requests",
  },
  {
    id: "teacher-question-analytics",
    command: "逐题分析",
    commandEn: "question-analytics",
    labelZh: "作业逐题得分率分析",
    labelEn: "Assignment Question Analytics",
    descriptionZh: "统计当前作业逐题得分率与高频错因，辅助讲评",
    descriptionEn: "Analyze per-question accuracy and frequent error patterns for the current assignment",
    templateZh: "请分析当前作业的逐题得分率与高频错因，并给出课堂讲评重点：",
    templateEn: "Analyze per-question accuracy and frequent mistakes for the current assignment: ",
    roles: ["teacher"],
    keywords: ["逐题", "错因", "得分率", "批改", "讲评", "question", "analytics", "grading"],
    toolIntent: "get_assignment_question_analytics",
  },
  {
    id: "teacher-grade-submission",
    command: "草拟评语",
    commandEn: "draft-feedback",
    labelZh: "批改与评语草拟",
    labelEn: "Draft Grading Feedback",
    descriptionZh: "结合当前学生答卷生成鼓励性、针对性的红笔评语",
    descriptionEn: "Draft constructive, targeted grading feedback for the focused student submission",
    templateZh: "请结合当前聚焦学生的答卷表现，草拟一段具体且具鼓励性的红笔评语与改进建议：",
    templateEn: "Draft specific, encouraging grading feedback and next-step advice for the focused student submission: ",
    roles: ["teacher"],
    keywords: ["评语", "批改", "红笔", "打分", "grade", "feedback", "rubric"],
    toolIntent: "grade_assignment_submission",
  },
  {
    id: "teacher-gradebook-weight",
    command: "成绩册诊断",
    commandEn: "gradebook-audit",
    labelZh: "成绩分布与权重/免考",
    labelEn: "Gradebook Weights & Excused Audit",
    descriptionZh: "诊断成绩波动、核查草稿未发布列并协助配置权重或免考",
    descriptionEn: "Audit score distribution, unpublished drafts, weights, or excused entries",
    templateZh: "请结合当前成绩册分析成绩分布、异常波动学生，并检查是否需要调整权重或标记免考：",
    templateEn: "Audit the current gradebook distribution, score anomalies, weight settings, or excused entries: ",
    roles: ["teacher"],
    keywords: ["成绩册", "权重", "免考", "均分", "草稿", "gradebook", "weight", "excused"],
    toolIntent: "set_gradebook_weights",
  },
  {
    id: "teacher-parent-communicate",
    command: "家校催读沟通",
    commandEn: "parent-outreach",
    labelZh: "家校沟通与未读催读",
    labelEn: "Parent Outreach & Unread Reminder",
    descriptionZh: "针对当前会话草拟温和私信，或对公告未读家长发起礼貌催读",
    descriptionEn: "Draft a warm parent message or remind parents who have not read an announcement",
    templateZh: "请结合当前家校会话或公告回执，帮我草拟温和清晰的家长沟通话术或未读催读提醒：",
    templateEn: "Draft a warm parent message or polite unread announcement reminder based on the current context: ",
    roles: ["teacher", "admin"],
    keywords: ["家校", "私信", "催读", "回执", "群发", "家长", "parent", "message", "remind"],
    toolIntent: "remind_unread_parents",
  },
  {
    id: "teacher-student-profile-360",
    command: "学情画像",
    commandEn: "student-360",
    labelZh: "学生 360° 学情画像",
    labelEn: "Student 360° Learning Profile",
    descriptionZh: "综合成绩、考勤、错题与作业表现生成学生全景画像与分组建议",
    descriptionEn: "Generate a holistic 360° student learning profile and study group recommendation",
    templateZh: "请调取当前聚焦学生的 360° 学情画像，总结优势学科、薄弱环节与分层辅导建议：",
    templateEn: "Retrieve the 360° learning profile for the focused student(s) with strengths, gaps, and grouping advice: ",
    roles: ["teacher", "admin"],
    keywords: ["画像", "360", "学生", "分层", "分组", "花名册", "profile", "student", "group"],
    toolIntent: "get_student_profile_360",
  },

  // ---- 学生指令 ----
  {
    id: "student-explain-mistake",
    command: "错题解析",
    commandEn: "explain-mistake",
    labelZh: "启发式错题解析",
    labelEn: "Guided Mistake Explanation",
    descriptionZh: "用苏格拉底引导拆解错因，不直接给最终答案",
    descriptionEn: "Break down mistakes step-by-step with Socratic hints",
    templateZh: "请针对我挂载的错题或知识点，分步引导我找出错因并给出类似巩固题：",
    templateEn: "Guide me step-by-step to understand the root cause of the attached mistake and suggest a practice question: ",
    roles: ["student"],
    keywords: ["错题", "解析", "订正", "思路", "mistake", "explain", "socratic"],
    toolIntent: "explain_mistake",
  },
  {
    id: "student-review-plan",
    command: "复习计划",
    commandEn: "review-plan",
    labelZh: "制定今日复习计划",
    labelEn: "Build Study & Review Plan",
    descriptionZh: "结合待交作业与错题复习节奏安排今晚学习清单",
    descriptionEn: "Create a focused study checklist from pending homework and due reviews",
    templateZh: "请结合我的待交作业与到期错题，制定一份今晚 45 分钟的高效复习计划：",
    templateEn: "Create a 45-minute study plan for tonight based on my pending assignments and due mistake reviews: ",
    roles: ["student"],
    keywords: ["复习", "计划", "清单", "作业", "review", "plan", "study", "schedule"],
    toolIntent: "build_study_plan",
  },
  {
    id: "student-practice-quiz",
    command: "出巩固题",
    commandEn: "practice-quiz",
    labelZh: "生成薄弱点巩固题",
    labelEn: "Generate Practice Questions",
    descriptionZh: "围绕当前教材章节或薄弱知识点出 3 道梯度练习题",
    descriptionEn: "Generate 3 progressive practice questions for a target concept",
    templateZh: "请围绕以下知识点或已挂载章节，出 3 道由易到难的巩固练习题（先隐藏答案）：",
    templateEn: "Generate 3 progressive practice questions (hide answers first) on this topic or attached chapter: ",
    roles: ["student"],
    keywords: ["练习", "出题", "测验", "巩固", "quiz", "practice", "exercise"],
    toolIntent: "generate_practice_quiz",
  },

  // ---- 家长指令 ----
  {
    id: "parent-companion-guide",
    command: "亲子伴学",
    commandEn: "companion-guide",
    labelZh: "低焦虑亲子伴学话术",
    labelEn: "Low-Anxiety Coaching Script",
    descriptionZh: "针对孩子近期薄弱点生成 10 分钟温和引导话术",
    descriptionEn: "Generate a gentle 10-minute home coaching script for weak areas",
    templateZh: "请结合孩子近期学情或已挂载的作业/错题，给我一段温和不焦虑的 10 分钟亲子伴学引导话术：",
    templateEn: "Based on my child's recent progress or attached context, give me a gentle 10-minute home coaching script: ",
    roles: ["parent"],
    keywords: ["伴学", "引导", "话术", "鼓励", "亲子", "companion", "coaching", "guide"],
    toolIntent: "parent_coaching_script",
  },
  {
    id: "parent-weekly-report",
    command: "解读周报",
    commandEn: "weekly-report",
    labelZh: "解读孩子学情周报",
    labelEn: "Explain Weekly Report",
    descriptionZh: "提炼本周进步亮点与下周家庭配合重点",
    descriptionEn: "Highlight weekly progress and key focus areas for next week",
    templateZh: "请帮我解读孩子本周的学情周报，总结 2 个进步亮点和 1 个下周家庭配合建议：",
    templateEn: "Summarize my child's weekly report with 2 progress highlights and 1 practical focus area for next week: ",
    roles: ["parent"],
    keywords: ["周报", "学情", "亮点", "总结", "report", "weekly", "summary"],
    toolIntent: "summarize_weekly_report",
  },
  {
    id: "parent-contact-teacher",
    command: "联系老师",
    commandEn: "message-teacher",
    labelZh: "起草家校沟通私信",
    labelEn: "Draft Message to Teacher",
    descriptionZh: "起草礼貌清晰的家校反馈或请假说明发给老师",
    descriptionEn: "Draft a polite and concise message to the teacher",
    templateZh: "请帮我起草一条发给班主任/任课老师的礼貌私信，沟通事项：",
    templateEn: "Help me draft a polite and concise message to the teacher regarding: ",
    roles: ["parent"],
    keywords: ["老师", "私信", "请假", "沟通", "teacher", "message", "leave"],
    toolIntent: "draft_parent_message",
  },

  // ---- 管理员指令 ----
  {
    id: "admin-campus-overview",
    command: "校级概览",
    commandEn: "campus-overview",
    labelZh: "校级教学运行概览",
    labelEn: "Campus Operations Overview",
    descriptionZh: "汇总各班级教学进度、考勤与待处理事项",
    descriptionEn: "Summarize school-wide class progress, attendance, and pending items",
    templateZh: "请汇总当前校级各班级的教学进度、考勤异常与待审批事项：",
    templateEn: "Summarize campus-wide class progress, attendance anomalies, and pending approvals: ",
    roles: ["admin"],
    keywords: ["校级", "概览", "统计", "管理", "admin", "campus", "overview"],
    toolIntent: "campus_overview",
  },
  {
    id: "admin-risk-audit",
    command: "排查风险",
    commandEn: "risk-audit",
    labelZh: "排查重点关注与预警",
    labelEn: "Audit Academic & Attendance Risks",
    descriptionZh: "筛选高缺勤、连续未交作业或成绩下滑的班级与学生",
    descriptionEn: "Identify classes or students with attendance or academic warning signs",
    templateZh: "请排查近期存在考勤异常、作业缺交或学情预警的班级与重点关注名单：",
    templateEn: "Audit recent attendance anomalies, missing homework, and academic risk alerts across classes: ",
    roles: ["admin"],
    keywords: ["风险", "预警", "排查", "审计", "risk", "audit", "alert"],
    toolIntent: "audit_campus_risks",
  },
];

/**
 * 将后端持久化的自定义提示词模板映射为统一的 SlashCommandItem。
 */
export function mapCustomPromptTemplateToSlashCommand(
  tpl: AIPromptTemplateItem,
  role: UserRole,
): SlashCommandItem {
  const cleanCmd = tpl.command.replace(/^\/+/, "").trim();
  const title = tpl.title.trim() || cleanCmd;
  const desc = tpl.description.trim() || tpl.content.slice(0, 60);
  return {
    id: `custom-${tpl.id}`,
    command: cleanCmd,
    commandEn: cleanCmd,
    labelZh: title,
    labelEn: title,
    descriptionZh: desc,
    descriptionEn: desc,
    templateZh: tpl.content,
    templateEn: tpl.content,
    roles: [role],
    keywords: Array.isArray(tpl.keywords) ? tpl.keywords : [],
    source: "custom",
    isPinned: Boolean(tpl.isPinned),
    useCount: tpl.useCount ?? 0,
    templateId: tpl.id,
  };
}

/**
 * 合并用户自定义提示词模板与内置 SLASH_COMMANDS，并按置顶优先、我的模板优先、当前视图关联指令优先、前缀匹配优先排序。
 */
export function mergeSlashCommands(
  role: UserRole,
  locale: Locale,
  query = "",
  customTemplates: readonly AIPromptTemplateItem[] = [],
  priorityToolIntents: readonly string[] = [],
): SlashCommandItem[] {
  const customItems = customTemplates.map((tpl) => mapCustomPromptTemplateToSlashCommand(tpl, role));
  const builtinItems = SLASH_COMMANDS.filter((cmd) => cmd.roles.includes(role)).map((cmd) => ({
    ...cmd,
    source: "builtin" as const,
  }));

  const combined = [...customItems, ...builtinItems];
  const q = query.trim().toLowerCase();
  const priorityIndexMap = new Map<string, number>();
  priorityToolIntents.forEach((intent, idx) => {
    const clean = intent.trim();
    if (clean && !priorityIndexMap.has(clean)) {
      priorityIndexMap.set(clean, idx);
    }
  });

  const matched = q
    ? combined.filter((cmd) => {
        const haystack = [
          cmd.command,
          cmd.commandEn,
          cmd.labelZh,
          cmd.labelEn,
          cmd.descriptionZh,
          cmd.descriptionEn,
          ...cmd.keywords,
        ]
          .join(" ")
          .toLowerCase();
        return haystack.includes(q);
      })
    : combined;

  return matched.sort((a, b) => {
    const aPinned = a.source === "custom" && a.isPinned ? 0 : 1;
    const bPinned = b.source === "custom" && b.isPinned ? 0 : 1;
    if (aPinned !== bPinned) return aPinned - bPinned;

    const aCustom = a.source === "custom" ? 0 : 1;
    const bCustom = b.source === "custom" ? 0 : 1;
    if (aCustom !== bCustom) return aCustom - bCustom;

    if (q) {
      const aPrimary = (locale === "en" ? a.commandEn : a.command).toLowerCase();
      const bPrimary = (locale === "en" ? b.commandEn : b.command).toLowerCase();
      const aStarts = aPrimary.startsWith(q) ? 0 : 1;
      const bStarts = bPrimary.startsWith(q) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
    }

    if (priorityIndexMap.size > 0 && a.source !== "custom" && b.source !== "custom") {
      const aRank = a.toolIntent ? (priorityIndexMap.get(a.toolIntent) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
      const bRank = b.toolIntent ? (priorityIndexMap.get(b.toolIntent) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
      if (aRank !== bRank) return aRank - bRank;
    }

    if (a.source === "custom" && b.source === "custom") {
      return (b.useCount ?? 0) - (a.useCount ?? 0);
    }
    return 0;
  });
}

/**
 * 按当前用户角色（teacher / student / parent / admin）与关键词实时过滤斜杠指令。
 * 可选传入用户自定义模板列表与当前视图优先工具意图列表，自动合并并按置顶优先排序。
 */
export function getSlashCommandsForRole(
  role: UserRole,
  locale: Locale,
  query = "",
  customTemplates: readonly AIPromptTemplateItem[] = [],
  priorityToolIntents: readonly string[] = [],
): SlashCommandItem[] {
  return mergeSlashCommands(role, locale, query, customTemplates, priorityToolIntents);
}

/**
 * 获取斜杠指令在当前语言下的展示命令名（带前导 `/`）。
 */
export function formatSlashCommandDisplay(cmd: SlashCommandItem, locale: Locale): string {
  return `/${locale === "en" ? cmd.commandEn : cmd.command}`;
}
