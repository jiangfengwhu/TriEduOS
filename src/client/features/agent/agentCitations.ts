import type {
  AgentCitationEntityType,
  AgentCitationItem,
  AgentContextPayload,
  AgentResultCard,
  AgentRunItem,
  AgentRunStepItem,
  WorkspaceRole,
} from "@shared/types";
import {
  isTabReachableForRole,
  normalizeTabAliasForRole,
} from "@/lib/notification-router";

export interface AgentSourcePillItem {
  id: string;
  citationId?: string;
  entityType: AgentCitationEntityType | string;
  entityId: string;
  label: string;
  kindLabel: string;
  sublabel?: string;
  snippet?: string;
  targetTab?: string;
  targetSubtab?: string;
  pageNumber?: number;
  classId?: string;
  studentId?: string;
  assignmentId?: string;
  textbookId?: string;
  chapterId?: string;
  toolName?: string;
  navigable: boolean;
}

export interface CitationNavigationPayload {
  tab: string;
  subtab?: string;
  entityType: string;
  entityId: string;
  entityLabel: string;
  classId?: string;
  studentId?: string;
  assignmentId?: string;
  textbookId?: string;
  chapterId?: string;
  pageNumber?: number;
  [key: string]: unknown;
}

const MAX_SOURCE_PILLS = 10;

const VALID_TABS_BY_ROLE: Record<WorkspaceRole, ReadonlySet<string>> = {
  teacher: new Set([
    "overview",
    "classes",
    "lesson-prep",
    "assignments",
    "gradebook",
    "timetable",
    "toolkit",
    "messages",
    "system",
  ]),
  student: new Set([
    "overview",
    "assignments",
    "mistakes",
    "knowledge-graph",
    "textbooks",
    "schedule",
  ]),
  parent: new Set(["overview", "weekly-report", "timetable", "messages", "textbooks"]),
};

const ENTITY_KIND_LABELS: Record<string, string> = {
  textbook: "教材",
  chapter: "教材章节",
  courseware: "课件文档",
  assignment: "作业",
  submission: "作业提交",
  student: "学生档案",
  mistake: "错题本",
  announcement: "班级公告",
  class: "班级",
  knowledge_node: "知识点",
  tutor: "苏格拉底辅导",
  socratic: "苏格拉底辅导",
  context: "当前上下文",
};

export function getCitationKindLabel(entityType: string): string {
  const key = entityType.trim().toLowerCase();
  return ENTITY_KIND_LABELS[key] ?? "参考来源";
}

export function resolveRoleSafeTargetTab(
  role: WorkspaceRole,
  rawTab?: string | null,
  entityType?: string | null,
): string | undefined {
  const validTabs = VALID_TABS_BY_ROLE[role];
  const candidate = (rawTab ?? "").trim();

  if (candidate) {
    // 兼容后端或旧卡片的别称映射
    if (role === "teacher") {
      if (candidate === "grading") return "assignments";
      if (candidate === "admin") return "messages";
    }
    if (role === "student") {
      if (candidate === "timetable") return "schedule";
      if (candidate === "tutor" || candidate === "ai-tutor") return "overview";
    }
    if (role === "parent") {
      const canonical = normalizeTabAliasForRole("parent", candidate);
      if (canonical === "textbooks") {
        return isTabReachableForRole("parent", "textbooks") ? "textbooks" : "overview";
      }
      if (validTabs.has(canonical)) {
        return canonical;
      }
    }
    if (validTabs.has(candidate)) {
      return candidate;
    }
  }

  const et = (entityType ?? "").trim().toLowerCase();
  if (!et || et === "context") return undefined;

  if (role === "student") {
    if (et === "textbook" || et === "chapter" || et === "courseware") return "textbooks";
    if (et === "assignment" || et === "submission") return "assignments";
    if (et === "mistake") return "mistakes";
    if (et === "knowledge_node") return "knowledge-graph";
    if (et === "announcement" || et === "timetable") return "schedule";
    if (et === "tutor" || et === "socratic") return "overview";
    return undefined;
  }

  if (role === "parent") {
    if (et === "announcement" || et === "timetable" || et === "leave_request") return "timetable";
    if (et === "weekly_report") return "weekly-report";
    if (et === "message") return "messages";
    if (et === "textbook" || et === "chapter" || et === "courseware") {
      return isTabReachableForRole("parent", "textbooks") ? "textbooks" : "overview";
    }
    if (
      et === "assignment" ||
      et === "submission" ||
      et === "student" ||
      et === "mistake" ||
      et === "knowledge_node"
    ) {
      return "overview";
    }
    return undefined;
  }

  // teacher
  if (et === "textbook" || et === "chapter" || et === "courseware") return "lesson-prep";
  if (et === "assignment" || et === "submission" || et === "mistake" || et === "knowledge_node") {
    return "assignments";
  }
  if (et === "gradebook") return "gradebook";
  if (et === "student" || et === "class") return "classes";
  if (et === "announcement" || et === "message") return "messages";
  if (et === "timetable" || et === "leave_request") return "timetable";
  return undefined;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function readTrimmedString(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  return typeof v === "string" ? v.trim() : "";
}

function parseRawCitation(raw: unknown): AgentCitationItem | null {
  if (!isPlainObject(raw)) return null;
  const entityType = readTrimmedString(raw, "entityType");
  const entityId = readTrimmedString(raw, "entityId");
  const label = readTrimmedString(raw, "label");
  if (!entityType || !entityId || !label) return null;

  const citationId =
    readTrimmedString(raw, "citationId") || `cit_${entityType.toLowerCase()}_${entityId}`;
  const rawPage = raw.pageNumber;
  const pageNumber =
    typeof rawPage === "number" && Number.isFinite(rawPage) && rawPage > 0
      ? Math.floor(rawPage)
      : undefined;

  return {
    citationId,
    entityType,
    entityId,
    label,
    sublabel: readTrimmedString(raw, "sublabel") || undefined,
    snippet: readTrimmedString(raw, "snippet") || undefined,
    targetTab: readTrimmedString(raw, "targetTab") || undefined,
    targetSubtab: readTrimmedString(raw, "targetSubtab") || undefined,
    pageNumber,
    classId: readTrimmedString(raw, "classId") || undefined,
    studentId: readTrimmedString(raw, "studentId") || undefined,
    assignmentId: readTrimmedString(raw, "assignmentId") || undefined,
    textbookId: readTrimmedString(raw, "textbookId") || undefined,
    chapterId: readTrimmedString(raw, "chapterId") || undefined,
    toolName: readTrimmedString(raw, "toolName") || undefined,
  };
}

export function extractCitationsFromSteps(steps?: readonly AgentRunStepItem[]): AgentCitationItem[] {
  if (!steps || steps.length === 0) return [];
  const out: AgentCitationItem[] = [];
  for (const step of steps) {
    if (step.stepType !== "tool_result" && step.stepType !== "assistant_message") {
      continue;
    }
    const rawList = step.payload?.citations;
    if (!Array.isArray(rawList)) continue;
    for (const item of rawList) {
      const parsed = parseRawCitation(item);
      if (parsed) out.push(parsed);
    }
  }
  return out;
}

export interface ExtractRunSourcesParams {
  run?: Pick<AgentRunItem, "citations" | "resultCards"> | null;
  citations?: readonly AgentCitationItem[];
  steps?: readonly AgentRunStepItem[];
  resultCards?: readonly AgentResultCard[];
  agentContext?: AgentContextPayload | null;
  role: WorkspaceRole;
}

/**
 * 优先提取后端结构化 `citations`（来自 run.citations 或步骤 payload），
 * 若历史记录缺少结构化引用，则平滑回退到既有 `resultCards` 与 `agentContext` 来源标签。
 */
export function extractRunSources({
  run,
  citations,
  steps,
  resultCards,
  agentContext,
  role,
}: ExtractRunSourcesParams): AgentSourcePillItem[] {
  const combinedCitations: AgentCitationItem[] = [];
  if (Array.isArray(run?.citations)) {
    for (const c of run.citations) {
      const parsed = parseRawCitation(c);
      if (parsed) combinedCitations.push(parsed);
    }
  }
  if (Array.isArray(citations)) {
    for (const c of citations) {
      const parsed = parseRawCitation(c);
      if (parsed) combinedCitations.push(parsed);
    }
  }
  if (Array.isArray(steps) && steps.length > 0) {
    combinedCitations.push(...extractCitationsFromSteps(steps));
  }

  const seen = new Set<string>();
  const result: AgentSourcePillItem[] = [];

  if (combinedCitations.length > 0) {
    for (const c of combinedCitations) {
      if (result.length >= MAX_SOURCE_PILLS) break;
      const key = `${c.entityType.toLowerCase()}::${c.entityId}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const resolvedTab = resolveRoleSafeTargetTab(role, c.targetTab, c.entityType);
      result.push({
        id: c.citationId || key,
        citationId: c.citationId,
        entityType: c.entityType,
        entityId: c.entityId,
        label: c.label,
        kindLabel: getCitationKindLabel(c.entityType),
        sublabel: c.sublabel,
        snippet: c.snippet,
        targetTab: resolvedTab,
        targetSubtab: c.targetSubtab,
        pageNumber: c.pageNumber,
        classId: c.classId,
        studentId: c.studentId,
        assignmentId: c.assignmentId,
        textbookId: c.textbookId,
        chapterId: c.chapterId,
        toolName: c.toolName,
        navigable: Boolean(resolvedTab),
      });
    }
    return result;
  }

  // 向后兼容回退：旧版无 citations 运行记录从 resultCards 与 agentContext 构造只读来源标签
  const cards = resultCards ?? run?.resultCards ?? [];
  for (const card of cards) {
    if (result.length >= MAX_SOURCE_PILLS) break;
    const title = typeof card.title === "string" ? card.title.trim() : "";
    if (!title) continue;
    const cardId = (card.cardId ?? card.cardType ?? title).trim();
    const key = `card::${cardId}`;
    if (seen.has(key)) continue;
    seen.add(key);

    result.push({
      id: key,
      entityType: "context",
      entityId: cardId,
      label: title,
      kindLabel: "检索卡片",
      sublabel: typeof card.summary === "string" && card.summary.trim() ? card.summary.trim() : undefined,
      navigable: false,
    });
  }

  if (agentContext) {
    if (agentContext.className?.trim() && result.length < MAX_SOURCE_PILLS) {
      const id = agentContext.classId?.trim() || agentContext.className.trim();
      const key = `context::class::${id}`;
      if (!seen.has(key)) {
        seen.add(key);
        result.push({
          id: key,
          entityType: "context",
          entityId: id,
          label: agentContext.className.trim(),
          kindLabel: "当前班级",
          navigable: false,
        });
      }
    }
    if (agentContext.studentName?.trim() && result.length < MAX_SOURCE_PILLS) {
      const id = agentContext.studentId?.trim() || agentContext.studentName.trim();
      const key = `context::student::${id}`;
      if (!seen.has(key)) {
        seen.add(key);
        result.push({
          id: key,
          entityType: "context",
          entityId: id,
          label: agentContext.studentName.trim(),
          kindLabel: "当前学生",
          navigable: false,
        });
      }
    }
    if (Array.isArray(agentContext.entities)) {
      for (const ent of agentContext.entities) {
        if (result.length >= MAX_SOURCE_PILLS) break;
        const lbl = ent?.label?.trim();
        const eid = ent?.id?.trim();
        if (!lbl || !eid) continue;
        const key = `context::${ent.type}::${eid}`;
        if (seen.has(key)) continue;
        seen.add(key);
        result.push({
          id: key,
          entityType: "context",
          entityId: eid,
          label: lbl,
          kindLabel: getCitationKindLabel(ent.type),
          navigable: false,
        });
      }
    }
  }

  return result;
}

/**
 * 构建角色边界安全的工作区深链导航载荷，复用 AGENT_WORKSPACE_ACTION_EVENT。
 * - 家长端严格校验单孩上下文边界，拒绝跨子女跳转。
 * - 学生端保留苏格拉底辅导（tutor）与学习视图路由边界，不越权进入教师视图。
 */
export function buildCitationNavigationPayload(
  source: AgentSourcePillItem,
  role: WorkspaceRole,
  activeStudentId?: string | null,
): CitationNavigationPayload | null {
  if (!source.navigable) return null;

  const targetTab = resolveRoleSafeTargetTab(role, source.targetTab, source.entityType);
  if (!targetTab) return null;

  const currentChildId = activeStudentId?.trim() || "";
  if (role === "parent" && currentChildId && source.studentId?.trim()) {
    if (source.studentId.trim() !== currentChildId) {
      return null;
    }
  }

  const payload: CitationNavigationPayload = {
    tab: targetTab,
    entityType: source.entityType,
    entityId: source.entityId,
    entityLabel: source.label,
  };
  if (source.targetSubtab) payload.subtab = source.targetSubtab;
  if (source.classId) payload.classId = source.classId;
  if (source.studentId) {
    payload.studentId = source.studentId;
  } else if (role === "parent" && currentChildId) {
    payload.studentId = currentChildId;
  }
  if (source.assignmentId) payload.assignmentId = source.assignmentId;
  if (source.textbookId) payload.textbookId = source.textbookId;
  if (source.chapterId) payload.chapterId = source.chapterId;
  if (typeof source.pageNumber === "number" && source.pageNumber > 0) {
    payload.pageNumber = source.pageNumber;
  }

  return payload;
}

/**
 * 与工作区事件总线保持一致的自定义事件名常量，避免共享消息/卡片层反向依赖 InlineContextualAgentBar。
 */
export const AGENT_CITATION_WORKSPACE_ACTION_EVENT = "trieduos:agent-workspace-action";

export interface CitationWorkspaceNavigationEventDetail {
  kind: "navigate";
  role: WorkspaceRole;
  actionId: string;
  label: string;
  payload: CitationNavigationPayload;
}

export interface DispatchCitationNavigationOptions {
  source: AgentSourcePillItem;
  role: WorkspaceRole;
  activeStudentId?: string | null;
  onSelectSource?: (source: AgentSourcePillItem) => boolean | void;
}

/**
 * 统一的来源胶囊点击深链派发函数：
 * 1. 若调用方传入自定义 `onSelectSource` 且显式返回 `true`，则由调用方接管；
 * 2. 否则按当前角色与子女边界构建安全导航载荷，向 window 派发 `trieduos:agent-workspace-action` 事件。
 * 可供「全局个人助手」、`StudentTutorView` 与共享卡片渲染层直接复用，零耦合 `InlineContextualAgentBar` 或 `AppShell`。
 */
export function dispatchCitationNavigation({
  source,
  role,
  activeStudentId,
  onSelectSource,
}: DispatchCitationNavigationOptions): boolean {
  if (onSelectSource) {
    const handled = onSelectSource(source);
    if (handled === true) {
      return true;
    }
  }

  const navPayload = buildCitationNavigationPayload(source, role, activeStudentId);
  if (!navPayload) {
    return false;
  }

  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent<CitationWorkspaceNavigationEventDetail>(
        AGENT_CITATION_WORKSPACE_ACTION_EVENT,
        {
          detail: {
            kind: "navigate",
            role,
            actionId: source.citationId || source.id,
            label: source.label,
            payload: navPayload,
          },
        },
      ),
    );
    return true;
  }

  return false;
}

