import type { AgentEditableField } from "../../shared/types";
import type { AgentToolDefinition, AgentToolRiskLevel, JsonSchema } from "./tools/types";

export const DEFAULT_WRITE_ACTION_TTL_SECONDS = 15 * 60; // 15 minutes
export const DEFAULT_HIGH_RISK_ACTION_TTL_SECONDS = 10 * 60; // 10 minutes

export interface HitlPolicyDecision {
  requiresConfirmation: boolean;
  effectiveRiskLevel: AgentToolRiskLevel;
  ttlSeconds: number;
  editableFields: AgentEditableField[];
  impactSummary: string;
}

/**
 * Explicit server-side editable field whitelist per tool.
 * Immutable target/identity fields (e.g. leaveRequestId, submissionId, studentId, announcementId)
 * are intentionally omitted so confirmation edits cannot hijack unrelated entities.
 * Fields such as classId on creation tools remain subject to full RBAC + multi-tenant guard re-validation.
 */
const TOOL_EDITABLE_FIELD_WHITELIST: Record<string, readonly string[]> = {
  publish_announcement: ["classId", "titleZh", "titleEn", "bodyZh", "bodyEn", "audience", "priority"],
  remind_unread_parents: ["parentIds"],
  create_class_assignment: [
    "classId",
    "targetClassIds",
    "titleZh",
    "titleEn",
    "descriptionZh",
    "descriptionEn",
    "dueAt",
    "publishAt",
    "assignmentType",
    "status",
    "maxScore",
  ],
  grade_assignment_submission: ["score", "feedback"],
  remind_missing_submissions: ["message"],
  record_class_attendance: ["attendanceDate", "records", "notifyGuardiansOnAnomaly"],
  review_leave_request: ["decision", "reviewNote"],
  create_parent_leave_request: ["leaveType", "startDate", "endDate", "reason"],
  send_home_school_message: ["body", "subject"],
  list_and_ack_notifications: ["markAllRead"],
  schedule_mistake_review: ["rating", "elapsedMs"],
};

const FIELD_LABELS: Record<string, string> = {
  titleZh: "中文标题",
  titleEn: "英文标题",
  bodyZh: "中文正文",
  bodyEn: "英文正文",
  descriptionZh: "中文说明",
  descriptionEn: "英文说明",
  body: "消息内容",
  audience: "目标受众",
  priority: "优先级",
  classId: "目标班级",
  targetClassIds: "多班级目标列表",
  parentIds: "提醒家长列表",
  subject: "学科 / 主题",
  dueAt: "截止时间",
  publishAt: "定时发布时间",
  assignmentType: "作业类型",
  status: "发布状态",
  maxScore: "满分分值",
  score: "评分",
  feedback: "评语反馈",
  message: "催交提醒内容",
  attendanceDate: "考勤日期",
  records: "考勤明细",
  notifyGuardiansOnAnomaly: "异常时通知家长",
  decision: "审批结论",
  reviewNote: "审批备注",
  leaveType: "请假类型",
  startDate: "开始日期",
  endDate: "结束日期",
  reason: "请假原因",
  markAllRead: "全部标记已读",
  rating: "掌握度评分",
  elapsedMs: "复习耗时（毫秒）",
};

function mapSchemaType(
  schema?: JsonSchema,
): AgentEditableField["type"] {
  const t = schema?.type;
  if (
    t === "string" ||
    t === "number" ||
    t === "integer" ||
    t === "boolean" ||
    t === "array" ||
    t === "object"
  ) {
    return t;
  }
  return "string";
}

export function buildEditableFields(tool: AgentToolDefinition): AgentEditableField[] {
  const props = tool.inputSchema.properties ?? {};
  const requiredSet = new Set(tool.inputSchema.required ?? []);
  const whitelist = TOOL_EDITABLE_FIELD_WHITELIST[tool.name];

  const allowedNames = whitelist
    ? whitelist.filter((name) => name in props)
    : Object.keys(props).filter(
        (name) =>
          !name.endsWith("Id") &&
          !name.endsWith("Ids") &&
          name !== "id",
      );

  return allowedNames.map((name) => {
    const prop = props[name];
    return {
      name,
      label: FIELD_LABELS[name] ?? prop?.description ?? name,
      type: mapSchemaType(prop),
      required: requiredSet.has(name),
      ...(prop?.enum ? { enum: prop.enum } : {}),
      ...(prop?.description ? { description: prop.description } : {}),
    };
  });
}

export function buildImpactSummary(
  tool: AgentToolDefinition,
  args: Record<string, unknown>,
  effectiveRiskLevel: AgentToolRiskLevel,
): string {
  const riskTag =
    effectiveRiskLevel === "high_risk" ? "【高风险写操作】" : "【写操作需确认】";

  switch (tool.name) {
    case "publish_announcement": {
      const scope = !args.classId ? "全校师生及家长" : `班级 ${String(args.classId)}`;
      const title =
        typeof args.titleZh === "string"
          ? args.titleZh
          : typeof args.titleEn === "string"
            ? args.titleEn
            : "未命名公告";
      return `${riskTag}将向${scope}发布公告《${title}》并推送站内通知，确认前不会写入数据库或发送通知。`;
    }
    case "create_class_assignment": {
      const title =
        typeof args.titleZh === "string"
          ? args.titleZh
          : typeof args.titleEn === "string"
            ? args.titleEn
            : "未命名作业";
      const classId = typeof args.classId === "string" ? args.classId : "指定班级";
      return `${riskTag}将在班级 ${classId} 创建作业《${title}》并通知班级学生，确认前不会落库。`;
    }
    case "grade_assignment_submission": {
      const submissionId = typeof args.submissionId === "string" ? args.submissionId : "指定提交";
      const score = args.score !== undefined ? `${String(args.score)} 分` : "待定分数";
      return `${riskTag}将为作业提交 ${submissionId} 录入成绩（${score}）并更新学生成绩通知。`;
    }
    case "remind_missing_submissions":
    case "remind_unread_parents": {
      return `${riskTag}将批量向未完成或未读家长/学生发送站内催办提醒，确认前不会触发外发消息。`;
    }
    case "record_class_attendance": {
      const count = Array.isArray(args.records) ? args.records.length : 0;
      const notify = args.notifyGuardiansOnAnomaly ? "并向异常学生家长发送通知" : "不自动外发家长通知";
      return `${riskTag}将批量写入 ${count} 条班级考勤记录（${notify}），确认前不会修改考勤表。`;
    }
    case "review_leave_request": {
      const decision = args.decision === "approved" ? "批准" : args.decision === "rejected" ? "驳回" : String(args.decision ?? "审批");
      const reqId = typeof args.leaveRequestId === "string" ? args.leaveRequestId : "指定请假单";
      return `${riskTag}将${decision}请假申请 ${reqId}；若批准将同步覆盖对应日期考勤为请假并通知家长。`;
    }
    case "create_parent_leave_request": {
      const start = typeof args.startDate === "string" ? args.startDate : "";
      const end = typeof args.endDate === "string" ? args.endDate : "";
      return `${riskTag}将提交学生请假申请（${start}${end ? ` 至 ${end}` : ""}）并通知班主任审批。`;
    }
    case "send_home_school_message": {
      return `${riskTag}将向家校沟通会话发送正式消息并推送站内提醒，确认前不会发出。`;
    }
    default:
      return `${riskTag}将执行工具 ${tool.name} 并修改业务数据，请核对参数后确认执行。`;
  }
}

export function evaluateHitlPolicy(
  tool: AgentToolDefinition,
  args: Record<string, unknown>,
): HitlPolicyDecision {
  // Read tools execute automatically without human approval
  if (tool.riskLevel === "read" && !tool.requiresConfirmation) {
    return {
      requiresConfirmation: false,
      effectiveRiskLevel: "read",
      ttlSeconds: 0,
      editableFields: [],
      impactSummary: "",
    };
  }

  // list_and_ack_notifications is read-only when neither markAllRead nor ackNotificationId is provided
  if (
    tool.name === "list_and_ack_notifications" &&
    !args.markAllRead &&
    !args.ackNotificationId
  ) {
    return {
      requiresConfirmation: false,
      effectiveRiskLevel: "read",
      ttlSeconds: 0,
      editableFields: [],
      impactSummary: "",
    };
  }

  // Elevate school-wide announcements to high_risk
  let effectiveRiskLevel: AgentToolRiskLevel = tool.riskLevel;
  if (tool.name === "publish_announcement" && !args.classId) {
    effectiveRiskLevel = "high_risk";
  }

  const requiresConfirmation =
    effectiveRiskLevel === "high_risk" ||
    effectiveRiskLevel === "write" ||
    Boolean(tool.requiresConfirmation);

  const ttlSeconds =
    effectiveRiskLevel === "high_risk"
      ? DEFAULT_HIGH_RISK_ACTION_TTL_SECONDS
      : DEFAULT_WRITE_ACTION_TTL_SECONDS;

  return {
    requiresConfirmation,
    effectiveRiskLevel,
    ttlSeconds,
    editableFields: requiresConfirmation ? buildEditableFields(tool) : [],
    impactSummary: requiresConfirmation
      ? buildImpactSummary(tool, args, effectiveRiskLevel)
      : "",
  };
}

export type EditedParamsValidationResult =
  | { ok: true; mergedParams: Record<string, unknown>; changedFields: string[] }
  | {
      ok: false;
      code: "VALIDATION_ERROR" | "FIELD_NOT_EDITABLE";
      message: string;
      disallowedFields?: string[];
    };

export function validateAndMergeEditedParams(
  paramsSnapshot: Record<string, unknown>,
  editedParams: unknown,
  editableFields: readonly AgentEditableField[],
): EditedParamsValidationResult {
  if (editedParams === undefined || editedParams === null) {
    return { ok: true, mergedParams: { ...paramsSnapshot }, changedFields: [] };
  }

  if (typeof editedParams !== "object" || Array.isArray(editedParams)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "editedParams 必须为 JSON 对象。",
    };
  }

  const record = editedParams as Record<string, unknown>;
  const allowedSet = new Set(editableFields.map((f) => f.name));
  const disallowedFields: string[] = [];

  for (const key of Object.keys(record)) {
    if (!allowedSet.has(key)) {
      disallowedFields.push(key);
    }
  }

  if (disallowedFields.length > 0) {
    return {
      ok: false,
      code: "FIELD_NOT_EDITABLE",
      message: `以下字段不允许在确认阶段编辑：${disallowedFields.join(", ")}`,
      disallowedFields,
    };
  }

  const mergedParams: Record<string, unknown> = { ...paramsSnapshot };
  const changedFields: string[] = [];
  for (const [key, val] of Object.entries(record)) {
    if (val !== undefined) {
      mergedParams[key] = val;
      changedFields.push(key);
    }
  }

  return { ok: true, mergedParams, changedFields };
}
