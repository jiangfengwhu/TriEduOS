import type { AgentFocusedEntity } from "@shared/types";
import type { AssistantContextPatch } from "@/features/agent/GlobalAssistantContext";
import { MAX_MANUAL_ATTACHED_ENTITIES } from "@/lib/composer-commands";

export const STUDENT_VIEW_CONTEXT_MAX_SUMMARY_LENGTH = 160;
export const STUDENT_VIEW_CONTEXT_MAX_ENTITIES = MAX_MANUAL_ATTACHED_ENTITIES; // 8

const SENSITIVE_TEXT_PATTERNS: readonly RegExp[] = [
  /(?:密码|口令|认领码|重置码|临时密码|token|password|claim[_\s-]?code|reset[_\s-]?token)\s*[:：=]?\s*[A-Za-z0-9._-]{4,}/gi,
  /\b1[3-9]\d{9}\b/g,
];

export function sanitizeStudentContextText(raw: string | null | undefined, maxLength = 48): string {
  if (!raw) return "";
  let cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  for (const pattern of SENSITIVE_TEXT_PATTERNS) {
    cleaned = cleaned.replace(pattern, "[已脱敏]");
  }
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

function dedupeAndCapEntities(
  items: readonly AgentFocusedEntity[],
  maxCount = STUDENT_VIEW_CONTEXT_MAX_ENTITIES,
): AgentFocusedEntity[] {
  const seen = new Set<string>();
  const result: AgentFocusedEntity[] = [];
  for (const item of items) {
    const id = item.id?.trim();
    const label = sanitizeStudentContextText(item.label, 48);
    if (!id || !label) continue;
    const key = `${item.type}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const sublabel = sanitizeStudentContextText(item.sublabel, 48);
    result.push({
      type: item.type,
      id,
      label,
      ...(sublabel ? { sublabel } : {}),
    });
    if (result.length >= maxCount) break;
  }
  return result;
}

export interface StudentKnowledgeGraphFocusContext {
  selectedNode: {
    id: string;
    label: string;
    subject: string;
    masteryBandLabel: string;
    masteryScore?: number;
  } | null;
  subject: string;
  summary: {
    totalNodes: number;
    mastered: number;
    developing: number;
    weak: number;
  };
}

export interface StudentMistakesAssistantContextInput {
  mode: "catalog" | "review" | "knowledge";
  isExamLocked: boolean;
  totalMistakes: number;
  filteredMistakesCount: number;
  dueCount: number;
  reviewedToday: number;
  subjectFilter?: string;
  masteryFilter?: string;
  focusedMistake?: {
    id: string;
    subject: string;
    knowledgePoint: string;
    questionText?: string;
    masteryStatus?: string;
  } | null;
  catalogMistakes?: readonly {
    id: string;
    subject: string;
    knowledgePoint: string;
    questionText?: string;
  }[];
  activeReviewCard?: {
    id: string;
    subject: string;
    knowledgePoint: string;
    questionText?: string;
  } | null;
  activePractice?: {
    mistakeId: string;
    sessionId?: string | null;
    subject: string;
    knowledgePoint: string;
    questionCount?: number;
    completed?: boolean;
  } | null;
  knowledgeFocus?: StudentKnowledgeGraphFocusContext | null;
}

export function buildStudentMistakesAssistantContextPatch(
  input: StudentMistakesAssistantContextInput,
): AssistantContextPatch {
  const isExamLocked = Boolean(input.isExamLocked);

  if (input.mode === "knowledge") {
    const kf = input.knowledgeFocus;
    const entitiesRaw: AgentFocusedEntity[] = [];
    if (kf?.selectedNode) {
      entitiesRaw.push({
        type: "knowledge_node",
        id: kf.selectedNode.id,
        label: kf.selectedNode.label,
        sublabel: `${kf.selectedNode.subject} · ${kf.selectedNode.masteryBandLabel}`,
      });
    }
    const parts: string[] = ["知识图谱"];
    if (kf?.selectedNode) {
      parts.push(
        `聚焦节点「${sanitizeStudentContextText(kf.selectedNode.label, 28)}」（${sanitizeStudentContextText(kf.selectedNode.subject, 16)} · ${kf.selectedNode.masteryBandLabel}）`,
      );
    } else if (kf) {
      parts.push(
        `共 ${kf.summary.totalNodes} 个知识点（薄弱 ${kf.summary.weak} / 进阶 ${kf.summary.developing} / 已掌握 ${kf.summary.mastered}）`,
      );
    } else {
      parts.push(`错题本共 ${input.totalMistakes} 题`);
    }
    return {
      sectionLabel: kf?.selectedNode
        ? `知识图谱 · ${sanitizeStudentContextText(kf.selectedNode.label, 24)}`
        : "知识图谱",
      entities: dedupeAndCapEntities(entitiesRaw),
      contextSummary: sanitizeStudentContextText(
        parts.join(" · "),
        STUDENT_VIEW_CONTEXT_MAX_SUMMARY_LENGTH,
      ),
      isExamLocked,
    };
  }

  if (input.mode === "review") {
    const entitiesRaw: AgentFocusedEntity[] = [];
    const card = input.activeReviewCard;
    if (card?.id) {
      const cardTitle = card.knowledgePoint || card.questionText || `${card.subject}错题`;
      entitiesRaw.push({
        type: "practice",
        id: `review:${card.id}`,
        label: `${card.subject} · ${cardTitle}`,
        sublabel: "FSRS 间隔巩固复习",
      });
      entitiesRaw.push({
        type: "mistake",
        id: card.id,
        label: cardTitle,
        sublabel: card.subject,
      });
    }
    const parts: string[] = [
      `错题巩固复习 · 待复习 ${input.dueCount} 题 · 今日已复习 ${input.reviewedToday} 题`,
    ];
    if (card) {
      parts.push(
        `当前卡片：${sanitizeStudentContextText(card.subject, 16)}「${sanitizeStudentContextText(card.knowledgePoint || card.questionText, 28)}」`,
      );
    }
    return {
      sectionLabel: "巩固练习 · 间隔复习",
      entities: dedupeAndCapEntities(entitiesRaw),
      contextSummary: sanitizeStudentContextText(
        parts.join(" · "),
        STUDENT_VIEW_CONTEXT_MAX_SUMMARY_LENGTH,
      ),
      isExamLocked,
    };
  }

  // catalog 模式（含卡片内变式巩固练习）
  const entitiesRaw: AgentFocusedEntity[] = [];
  if (input.activePractice?.mistakeId) {
    const p = input.activePractice;
    entitiesRaw.push({
      type: "practice",
      id: p.sessionId?.trim() || `practice:${p.mistakeId}`,
      label: `${p.subject} · ${p.knowledgePoint || "变式巩固练习"}`,
      sublabel: p.completed ? "已完成巩固练习" : `巩固练习${p.questionCount ? `（${p.questionCount} 题）` : ""}`,
    });
    entitiesRaw.push({
      type: "mistake",
      id: p.mistakeId,
      label: p.knowledgePoint || `${p.subject}错题`,
      sublabel: p.subject,
    });
  }

  if (input.focusedMistake?.id) {
    entitiesRaw.push({
      type: "mistake",
      id: input.focusedMistake.id,
      label: input.focusedMistake.knowledgePoint || input.focusedMistake.questionText || "错题",
      sublabel: input.focusedMistake.subject,
    });
  }

  for (const item of (input.catalogMistakes ?? []).slice(0, 3)) {
    entitiesRaw.push({
      type: "mistake",
      id: item.id,
      label: item.knowledgePoint || item.questionText || `${item.subject}错题`,
      sublabel: item.subject,
    });
  }

  const parts: string[] = [];
  if (input.activePractice) {
    parts.push(
      `巩固练习：${sanitizeStudentContextText(input.activePractice.subject, 16)}「${sanitizeStudentContextText(input.activePractice.knowledgePoint, 24)}」`,
    );
  } else {
    parts.push(`错题本共 ${input.totalMistakes} 题（当前筛选 ${input.filteredMistakesCount} 题，待复习 ${input.dueCount} 题）`);
    if (input.subjectFilter && input.subjectFilter !== "all") {
      parts.push(`学科：${sanitizeStudentContextText(input.subjectFilter, 16)}`);
    }
    if (input.focusedMistake) {
      parts.push(
        `聚焦错题：${sanitizeStudentContextText(input.focusedMistake.knowledgePoint || input.focusedMistake.questionText, 24)}`,
      );
    }
  }

  return {
    sectionLabel: input.activePractice ? "错题本 · 巩固练习" : "错题本",
    entities: dedupeAndCapEntities(entitiesRaw),
    contextSummary: sanitizeStudentContextText(
      parts.join(" · "),
      STUDENT_VIEW_CONTEXT_MAX_SUMMARY_LENGTH,
    ),
    isExamLocked,
  };
}

export interface StudentScheduleNoticesAssistantContextInput {
  classId?: string | null;
  classNameLabel?: string | null;
  isExamLocked: boolean;
  timetableSlotCount: number;
  liveScheduleLabel?: string | null;
  totalAnnouncements: number;
  unreadAnnouncementCount: number;
  focusedAnnouncement?: {
    id: string;
    title: string;
    authorName?: string | null;
    acknowledged?: boolean;
  } | null;
  additionalAnnouncements?: readonly {
    id: string;
    title: string;
    acknowledged?: boolean;
  }[];
  weeklyPraiseCount: number;
  totalPraiseCount: number;
  recentEncouragementCount: number;
}

export function buildStudentScheduleNoticesAssistantContextPatch(
  input: StudentScheduleNoticesAssistantContextInput,
): AssistantContextPatch {
  const classId = (input.classId ?? "").trim() || undefined;
  const classNameLabel = sanitizeStudentContextText(input.classNameLabel, 36) || undefined;
  const entitiesRaw: AgentFocusedEntity[] = [];

  if (classId) {
    entitiesRaw.push({
      type: "class",
      id: classId,
      label: classNameLabel || "我的班级",
      sublabel: `周课表 ${input.timetableSlotCount} 节`,
    });
  }

  if (input.focusedAnnouncement?.id) {
    entitiesRaw.push({
      type: "announcement",
      id: input.focusedAnnouncement.id,
      label: input.focusedAnnouncement.title,
      sublabel: input.focusedAnnouncement.acknowledged ? "已提交回执" : "待阅读回执",
    });
  }

  for (const ann of (input.additionalAnnouncements ?? []).slice(0, 2)) {
    entitiesRaw.push({
      type: "announcement",
      id: ann.id,
      label: ann.title,
      sublabel: ann.acknowledged ? "已回执" : "待回执",
    });
  }

  const parts: string[] = ["课表与班级通知"];
  if (input.liveScheduleLabel) {
    parts.push(sanitizeStudentContextText(input.liveScheduleLabel, 36));
  } else {
    parts.push(`本周排课 ${input.timetableSlotCount} 节`);
  }
  parts.push(`班级公告 ${input.totalAnnouncements} 条（未回执 ${input.unreadAnnouncementCount} 条）`);
  if (input.focusedAnnouncement?.title) {
    parts.push(`当前公告：《${sanitizeStudentContextText(input.focusedAnnouncement.title, 24)}》`);
  }
  if (input.weeklyPraiseCount > 0 || input.recentEncouragementCount > 0) {
    parts.push(
      `本周表扬 ${input.weeklyPraiseCount} 次 · 鼓励便签 ${input.recentEncouragementCount} 条`,
    );
  }

  const patch: AssistantContextPatch = {
    sectionLabel: "课表与班级通知",
    entities: dedupeAndCapEntities(entitiesRaw),
    contextSummary: sanitizeStudentContextText(
      parts.join(" · "),
      STUDENT_VIEW_CONTEXT_MAX_SUMMARY_LENGTH,
    ),
    isExamLocked: Boolean(input.isExamLocked),
  };
  if (classId) patch.classId = classId;
  if (classNameLabel) patch.classNameLabel = classNameLabel;
  return patch;
}
