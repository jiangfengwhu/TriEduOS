import type {
  AgentEntityType,
  AgentFocusedEntity,
  AgentResultCard,
  AgentResultCardAction,
  WorkspaceRole,
} from "../../shared/types";
import type { AgentWorkspaceAction } from "../lib/agent-store";

export interface CardNavigationAdaptInput {
  action: AgentResultCardAction;
  card?: AgentResultCard;
  role?: WorkspaceRole | string;
}

export type AdaptedCardNavigationResult =
  | {
      kind: "socratic_drawer";
      sessionId: string;
      message: string;
    }
  | {
      kind: "workspace_action";
      workspaceAction: AgentWorkspaceAction;
      sharedTutorSessionId?: string;
    }
  | {
      kind: "invalid";
    };

const KNOWN_ENTITY_TYPES = new Set<AgentEntityType>([
  "class",
  "student",
  "assignment",
  "textbook",
  "chapter",
  "mistake",
  "practice",
  "weekly_report",
  "attendance",
  "announcement",
  "message_thread",
  "lesson_plan",
  "knowledge_node",
  "document",
]);

function readTrimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function resolveEntityType(raw: string | undefined): AgentEntityType | undefined {
  if (!raw) return undefined;
  if (KNOWN_ENTITY_TYPES.has(raw as AgentEntityType)) {
    return raw as AgentEntityType;
  }
  return undefined;
}

/**
 * 纯函数卡片导航适配层：
 * 将后端结果卡片的 `kind: "navigate"` 动作载荷统一解析为工作区动作（`navigate` 或 `focusEntity`），
 * 完整保留子页签、班级上下文与实体聚焦参数，同时保持学生端苏格拉底辅导抽屉的既有拦截行为。
 */
export function adaptCardNavigateAction({
  action,
  card,
  role,
}: CardNavigationAdaptInput): AdaptedCardNavigationResult {
  const payload = isPlainRecord(action.payload) ? action.payload : {};
  const tab = readTrimmedString(payload.tab);
  const targetSubtab =
    readTrimmedString(payload.subtab) ?? readTrimmedString(payload.targetSubtab);
  const sessionId = readTrimmedString(payload.sessionId);

  // 保持学生端苏格拉底辅导抽屉模式的既有拦截逻辑
  let sharedTutorSessionId: string | undefined;
  if (sessionId && (tab === "ai-tutor" || card?.cardType === "socratic_tutor")) {
    sharedTutorSessionId = sessionId;
    if (role === "student") {
      return {
        kind: "socratic_drawer",
        sessionId,
        message: action.label,
      };
    }
  }

  const classId = readTrimmedString(payload.classId);
  const assignmentId = readTrimmedString(payload.assignmentId);
  const practiceId = readTrimmedString(payload.practiceId);
  const mistakeId = readTrimmedString(payload.mistakeId);
  const lessonId = readTrimmedString(payload.lessonId);
  const studentId = readTrimmedString(payload.studentId);
  const childStudentId = readTrimmedString(payload.childStudentId) ?? studentId;
  const openProfile360 = payload.openProfile360 === true;
  const actionType = readTrimmedString(payload.actionType);
  const formKey = readTrimmedString(payload.formKey);

  const rawDraftValues = isPlainRecord(payload.draftValues) ? payload.draftValues : undefined;
  const mergedDraftValues: Record<string, unknown> = rawDraftValues ? { ...rawDraftValues } : {};
  if (classId && mergedDraftValues.classId === undefined) {
    mergedDraftValues.classId = classId;
  }
  if (practiceId && mergedDraftValues.practiceId === undefined) {
    mergedDraftValues.practiceId = practiceId;
  }
  if (mistakeId && mergedDraftValues.mistakeId === undefined) {
    mergedDraftValues.mistakeId = mistakeId;
  }
  if (assignmentId && mergedDraftValues.assignmentId === undefined) {
    mergedDraftValues.assignmentId = assignmentId;
  }
  if (lessonId && mergedDraftValues.lessonId === undefined) {
    mergedDraftValues.lessonId = lessonId;
  }
  if (openProfile360) {
    mergedDraftValues.openProfile360 = true;
  }
  const draftValues =
    Object.keys(mergedDraftValues).length > 0 ? mergedDraftValues : undefined;

  // 解析显式与隐式实体聚焦信息
  const explicitEntityType = resolveEntityType(readTrimmedString(payload.entityType));
  const explicitEntityId = readTrimmedString(payload.entityId);
  const explicitEntityLabel = readTrimmedString(payload.entityLabel);
  const fallbackLabel =
    explicitEntityLabel ||
    readTrimmedString(card?.title) ||
    readTrimmedString(action.label);

  let entity: AgentFocusedEntity | undefined;
  if (explicitEntityType && explicitEntityId) {
    entity = {
      type: explicitEntityType,
      id: explicitEntityId,
      label: fallbackLabel || explicitEntityId,
      ...(openProfile360 ? { metadata: { openProfile360: true } } : {}),
    };
  } else if (assignmentId) {
    entity = {
      type: "assignment",
      id: assignmentId,
      label: fallbackLabel || assignmentId,
    };
  } else if (practiceId) {
    entity = {
      type: "practice",
      id: practiceId,
      label: fallbackLabel || practiceId,
    };
  } else if (mistakeId) {
    entity = {
      type: "mistake",
      id: mistakeId,
      label: fallbackLabel || mistakeId,
    };
  } else if (lessonId) {
    entity = {
      type: "lesson_plan",
      id: lessonId,
      label: fallbackLabel || lessonId,
    };
  } else if (openProfile360 && studentId) {
    entity = {
      type: "student",
      id: studentId,
      label: fallbackLabel || studentId,
      metadata: { openProfile360: true },
    };
  }

  const isFocusEntity =
    actionType === "focusEntity" || Boolean(entity) || openProfile360;

  if (isFocusEntity) {
    if (!tab && !entity) {
      return { kind: "invalid" };
    }
    return {
      kind: "workspace_action",
      sharedTutorSessionId,
      workspaceAction: {
        type: "focusEntity",
        targetTab: tab,
        targetSubtab,
        targetFormKey: formKey,
        childStudentId,
        entity,
        draftValues,
        label: action.label,
      },
    };
  }

  if (!tab) {
    return { kind: "invalid" };
  }

  return {
    kind: "workspace_action",
    sharedTutorSessionId,
    workspaceAction: {
      type: "navigate",
      targetTab: tab,
      targetSubtab,
      targetFormKey: formKey,
      childStudentId,
      draftValues,
      label: action.label,
    },
  };
}
