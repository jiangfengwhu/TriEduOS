import type { AuthUser } from "../../../shared/types";
import { AuthService, AuthServiceError } from "../../auth/service";
import { TriEduRepository } from "../../db/repository";
import { WorkbenchError } from "../../services/common";
import { DocumentLibraryService } from "../../services/document-library";
import { KnowledgeOerService } from "../../services/knowledge-oer";
import { NotificationService } from "../../services/notification-service";
import { ParentCompanionHubService } from "../../services/parent-companion-hub";
import { StudentLearningHubService } from "../../services/student-learning-hub";
import { TeacherWorkbenchService } from "../../services/teacher-workbench";
import { TextbookCurriculumService } from "../../services/textbook-curriculum";
import { ASSIGNMENT_GRADING_TOOLS } from "./assignment-grading";
import { ATTENDANCE_LEAVE_TOOLS } from "./attendance-leave";
import { AgentGuardError, assertToolRole } from "./guards";
import { HOME_SCHOOL_TOOLS } from "./home-school";
import { KNOWLEDGE_COURSEWARE_TOOLS } from "./knowledge-courseware";
import { validateJsonSchema } from "./schema";
import { STUDENT_LEARNING_TOOLS } from "./student-learning";
import { TIMETABLE_ANNOUNCEMENT_TOOLS } from "./timetable-announcement";
import type {
  AgentFunctionCallingTool,
  AgentResultCard,
  AgentToolAuditRecord,
  AgentToolCategory,
  AgentToolDefinition,
  AgentToolExecuteOptions,
  AgentToolExecutionContext,
  AgentToolExecutionResult,
  AgentToolRiskLevel,
  AgentToolServices,
} from "./types";
import {
  buildCompactLlmSummary,
  createAuditId,
  createConfirmationToken,
  DEFAULT_MAX_LIST_ITEMS,
  truncateList,
} from "./utils";

export function createAgentToolServices(
  db?: D1Database,
  bucket?: R2Bucket,
): AgentToolServices {
  return {
    db,
    bucket,
    authService: new AuthService(db),
    repository: new TriEduRepository(db),
    teacherWorkbench: new TeacherWorkbenchService(db),
    studentLearningHub: new StudentLearningHubService(db),
    parentCompanionHub: new ParentCompanionHubService(db),
    textbookCurriculum: new TextbookCurriculumService(db),
    documentLibrary: new DocumentLibraryService(db, bucket),
    knowledgeOer: new KnowledgeOerService(db),
    notificationService: new NotificationService(db),
  };
}

export const ALL_CORE_AGENT_TOOLS: readonly AgentToolDefinition[] = [
  ...TIMETABLE_ANNOUNCEMENT_TOOLS,
  ...ASSIGNMENT_GRADING_TOOLS,
  ...ATTENDANCE_LEAVE_TOOLS,
  ...STUDENT_LEARNING_TOOLS,
  ...HOME_SCHOOL_TOOLS,
  ...KNOWLEDGE_COURSEWARE_TOOLS,
];

function extractErrorInfo(err: unknown): { code: string; message: string } {
  if (err instanceof AgentGuardError) {
    return { code: err.code, message: err.message };
  }
  if (err instanceof WorkbenchError) {
    return { code: err.code, message: err.message };
  }
  if (err instanceof AuthServiceError) {
    return { code: err.code, message: err.message };
  }
  if (err instanceof Error) {
    return { code: "INTERNAL_ERROR", message: err.message };
  }
  return { code: "INTERNAL_ERROR", message: "Unexpected error while executing tool" };
}

export class AgentToolRegistry {
  private readonly tools = new Map<string, AgentToolDefinition>();

  register<TInput = Record<string, unknown>>(tool: AgentToolDefinition<TInput>): this {
    if (!tool.name?.trim()) {
      throw new Error("Agent tool name must be a non-empty string");
    }
    if (this.tools.has(tool.name)) {
      throw new Error(`Duplicate agent tool registration: "${tool.name}"`);
    }
    this.tools.set(tool.name, tool as AgentToolDefinition);
    return this;
  }

  registerMany(tools: readonly AgentToolDefinition[]): this {
    for (const tool of tools) {
      this.register(tool);
    }
    return this;
  }

  get(name: string): AgentToolDefinition | undefined {
    return this.tools.get(name);
  }

  listAll(): AgentToolDefinition[] {
    return Array.from(this.tools.values());
  }

  /**
   * Filters tools by the server-verified user's role and exports standard Function Calling schemas.
   * Unauthorized tools are never exposed to the LLM context.
   */
  listToolsForUser(user: AuthUser): AgentFunctionCallingTool[] {
    if (!user || !user.role) return [];
    const visible: AgentFunctionCallingTool[] = [];
    for (const tool of this.tools.values()) {
      if (!tool.allowedRoles.includes(user.role)) continue;
      visible.push({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
        },
        category: tool.category,
        riskLevel: tool.riskLevel,
        requiresConfirmation: Boolean(tool.requiresConfirmation || tool.riskLevel === "high_risk"),
      });
    }
    return visible;
  }

  /**
   * Unified execution pipeline:
   * 1. Tool lookup
   * 2. RBAC role check (server-verified AuthUser)
   * 3. Zero-dependency JSON Schema validation
   * 4. Multi-tenant data isolation guard
   * 5. High-risk confirmation gate
   * 6. Domain service execution
   * 7. List truncation + AgentResultCard & audit assembly
   */
  async execute(
    toolName: string,
    rawArgs: unknown,
    options: AgentToolExecuteOptions,
  ): Promise<AgentToolExecutionResult> {
    const startedAt = Date.now();
    const auditId = createAuditId();
    const timestamp = new Date().toISOString();
    const confirmed = Boolean(options.confirmed);

    const finalize = async (
      status: "ok" | "pending_confirmation" | "error",
      card: AgentResultCard,
      meta: {
        category: AgentToolCategory | "unknown";
        riskLevel: AgentToolRiskLevel;
        errorCode?: string;
        llmSummary?: string;
        data?: unknown;
      },
    ): Promise<AgentToolExecutionResult> => {
      const audit: AgentToolAuditRecord = {
        auditId,
        toolName,
        category: meta.category,
        userId: options.user?.id ?? "anonymous",
        userRole: options.user?.role ?? "anonymous",
        schoolId: options.user?.schoolId ?? "unknown",
        riskLevel: meta.riskLevel,
        status,
        confirmed,
        durationMs: Math.max(0, Date.now() - startedAt),
        timestamp,
        errorCode: meta.errorCode,
        summary: card.summary,
      };

      if (options.auditSink) {
        try {
          await options.auditSink(audit);
        } catch {
          // Audit sink errors must never break tool response delivery
        }
      }

      return {
        ok: status === "ok",
        toolName,
        status,
        card,
        llmSummary: meta.llmSummary ?? buildCompactLlmSummary(card),
        data: meta.data,
        audit,
      };
    };

    // 1. Tool lookup
    const tool = this.tools.get(toolName);
    if (!tool) {
      const card: AgentResultCard = {
        cardType: "error",
        title: "未找到对应工具",
        summary: `工具 "${toolName}" 未在注册表中注册。`,
        status: "error",
        riskLevel: "read",
        errorCode: "TOOL_NOT_FOUND",
        auditId,
      };
      return finalize("error", card, {
        category: "unknown",
        riskLevel: "read",
        errorCode: "TOOL_NOT_FOUND",
      });
    }

    // 2. RBAC role check
    let verifiedUser: AuthUser;
    try {
      verifiedUser = assertToolRole(options.user, tool.allowedRoles);
    } catch (err) {
      const info = extractErrorInfo(err);
      const card: AgentResultCard = {
        cardType: "error",
        title: "权限校验未通过",
        summary: info.message,
        status: "error",
        riskLevel: tool.riskLevel,
        errorCode: info.code,
        auditId,
      };
      return finalize("error", card, {
        category: tool.category,
        riskLevel: tool.riskLevel,
        errorCode: info.code,
      });
    }

    // 3. JSON Schema input validation
    const validation = validateJsonSchema(tool.inputSchema, rawArgs);
    if (!validation.ok) {
      const card: AgentResultCard = {
        cardType: "error",
        title: "参数校验失败",
        summary: validation.message,
        status: "error",
        riskLevel: tool.riskLevel,
        errorCode: "VALIDATION_ERROR",
        validationErrors: validation.errors,
        auditId,
      };
      return finalize("error", card, {
        category: tool.category,
        riskLevel: tool.riskLevel,
        errorCode: "VALIDATION_ERROR",
      });
    }

    const services = options.services ?? createAgentToolServices(options.db, options.bucket);
    const execCtx: AgentToolExecutionContext = {
      user: verifiedUser,
      db: options.db ?? services.db,
      bucket: options.bucket ?? services.bucket,
      services,
      confirmed,
      confirmationToken: options.confirmationToken,
      locale: options.locale ?? verifiedUser.preferredLocale ?? "zh-CN",
      requestId: options.requestId,
      maxListItems: options.maxListItems ?? DEFAULT_MAX_LIST_ITEMS,
      auditSink: options.auditSink,
    };

    try {
      // 4. Data isolation guard
      if (tool.guard) {
        await tool.guard(validation.value, execCtx);
      }

      // 5. High-risk confirmation gate
      const needsConfirmation = Boolean(
        tool.requiresConfirmation || tool.riskLevel === "high_risk",
      );
      if (needsConfirmation && !execCtx.confirmed) {
        const preview = tool.buildConfirmationPreview
          ? await tool.buildConfirmationPreview(validation.value, execCtx)
          : {
              title: `待确认高风险操作：${tool.name}`,
              summary: `工具 ${tool.name} 属于高风险操作，请用户明确确认后再执行数据库写入。`,
            };

        const confirmationToken = createConfirmationToken(tool.name);
        const card: AgentResultCard = {
          cardType: "confirmation",
          title: preview.title,
          summary: preview.summary,
          status: "pending_confirmation",
          riskLevel: tool.riskLevel,
          metrics: preview.metrics,
          items: preview.items,
          confirmationToken,
          actions: [
            {
              id: "confirm",
              label: "确认执行",
              kind: "confirm",
              payload: {
                toolName: tool.name,
                confirmationToken,
                args: validation.value,
              },
            },
            {
              id: "cancel",
              label: "取消",
              kind: "cancel",
              payload: { toolName: tool.name },
            },
          ],
          auditId,
        };

        return finalize("pending_confirmation", card, {
          category: tool.category,
          riskLevel: tool.riskLevel,
        });
      }

      // 6. Domain service execution
      const result = await tool.execute(validation.value, execCtx);

      // 7. List truncation & structured card assembly
      let finalItems = result.items;
      let finalTotalCount = result.totalCount;
      let finalTruncated = result.truncated;

      if (finalItems && finalItems.length > execCtx.maxListItems) {
        const sliced = truncateList(finalItems, execCtx.maxListItems);
        finalItems = sliced.items;
        finalTotalCount = finalTotalCount ?? sliced.totalCount;
        finalTruncated = true;
      }

      const card: AgentResultCard = {
        cardType: result.cardType,
        title: result.title,
        summary: result.summary,
        status: "ok",
        riskLevel: tool.riskLevel,
        metrics: result.metrics,
        items: finalItems,
        actions: result.actions,
        totalCount: finalTotalCount,
        truncated: finalTruncated,
        auditId,
      };

      return finalize("ok", card, {
        category: tool.category,
        riskLevel: tool.riskLevel,
        llmSummary: result.llmSummary,
        data: result.data,
      });
    } catch (err) {
      const info = extractErrorInfo(err);
      const card: AgentResultCard = {
        cardType: "error",
        title: "工具执行被拦截或失败",
        summary: info.message,
        status: "error",
        riskLevel: tool.riskLevel,
        errorCode: info.code,
        auditId,
      };
      return finalize("error", card, {
        category: tool.category,
        riskLevel: tool.riskLevel,
        errorCode: info.code,
      });
    }
  }
}

export function createDefaultAgentToolRegistry(): AgentToolRegistry {
  return new AgentToolRegistry().registerMany(ALL_CORE_AGENT_TOOLS);
}
