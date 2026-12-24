import { Hono } from "hono";
import { cors } from "hono/cors";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type {
  AIChatRequest,
  AIMessage,
  AITestConnectionRequest,
  ChapterProgressStatus,
  FsrsRating,
  K12Stage,
  Locale,
  ParentAIChatContext,
  WorkspaceRole,
} from "../shared/types";
import { createAIRegistry, isValidProviderId } from "./ai/registry";
import {
  generateParentWeeklyReport,
  generateSocraticTutorReply,
  generateSocraticTutorReplyStream,
  generateStructuredAssignmentContent,
  generateStructuredLessonPlan,
  generateSubmissionAIGrade,
  generateTargetedPracticeQuestions,
} from "./ai/structured";
import { sanitizeSecret } from "./ai/types";
import {
  buildClearSessionCookie,
  buildSessionCookie,
  extractSessionToken,
  requireAuthUser,
  resolveOptionalAuthUser,
} from "./auth/middleware";
import { sendPasswordResetEmail } from "./auth/mailer";
import { AuthService, AuthServiceError } from "./auth/service";
import { TriEduRepository } from "./db/repository";
import type { Env } from "./env";
import { DocumentLibraryService } from "./services/document-library";
import { KnowledgeOerService } from "./services/knowledge-oer";
import { NotificationService, type CreateNotificationInput } from "./services/notification-service";
import { ParentCompanionHubService } from "./services/parent-companion-hub";
import { StudentLearningHubService } from "./services/student-learning-hub";
import { TeacherWorkbenchService, WorkbenchError } from "./services/teacher-workbench";
import { TextbookCurriculumService } from "./services/textbook-curriculum";
import { allocateTeacherQuotasWithYALPS } from "../shared/timetable-engine";
import { R2StorageService, type StorageCategory } from "./storage/r2";

const VALID_WORKSPACE_ROLES: readonly WorkspaceRole[] = ["teacher", "student", "parent"];
const VALID_CATEGORIES: readonly StorageCategory[] = [
  "homework",
  "lesson-materials",
  "textbook-docs",
  "avatars",
  "announcements",
  "mistake-photos",
  "leave-attachments",
  "messages",
];

function formatSSEEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function wantsSSEStream(acceptHeader: string | undefined, bodyStream?: boolean): boolean {
  return bodyStream === true || Boolean(acceptHeader && acceptHeader.includes("text/event-stream"));
}

function createSSEResponse(
  producer: (send: (event: string, data: unknown) => void) => Promise<void>,
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(formatSSEEvent(event, data)));
        } catch {
          closed = true;
        }
      };
      try {
        await producer(send);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Stream error";
        send("error", { error: { code: "AI_ERROR", message } });
      } finally {
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            // Stream already closed by client abort
          }
        }
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

function buildParentAdvisorSystemPrompt(
  locale: Locale,
  childInfo: {
    displayName: string;
    displayNameEn: string;
    className: string;
    classNameEn: string;
    attendanceRate?: number;
    averageScore?: number | null;
    completedAssignments?: number;
    totalAssignments?: number;
    weakPoints?: string[];
  },
  parentContext?: ParentAIChatContext,
): string {
  const childName = locale === "en" ? childInfo.displayNameEn : childInfo.displayName;
  const className = locale === "en" ? childInfo.classNameEn : childInfo.className;
  const metrics = parentContext?.metrics;
  const attRate = metrics?.attendanceRate ?? childInfo.attendanceRate;
  const avgScore = metrics?.averageScore !== undefined ? metrics.averageScore : childInfo.averageScore;
  const completed = metrics?.completedAssignments ?? childInfo.completedAssignments;
  const total = metrics?.totalAssignments ?? childInfo.totalAssignments;
  const weakList = [
    ...(parentContext?.weakPoints ?? []),
    ...(childInfo.weakPoints ?? []),
  ].filter(Boolean);
  const uniqueWeak = Array.from(new Set(weakList)).slice(0, 6);

  if (locale === "en") {
    return [
      "You are TriEduOS Parent Advisor, helping parents understand their child's learning progress and providing warm, constructive, actionable home-support plans.",
      `Child: ${childName} (${className}).`,
      parentContext?.weekStart && parentContext?.weekEnd
        ? `Weekly Report Period: ${parentContext.weekStart} to ${parentContext.weekEnd}.`
        : "",
      attRate !== undefined ? `Attendance Rate: ${attRate}%.` : "",
      avgScore !== undefined && avgScore !== null ? `Average Score: ${avgScore}.` : "",
      completed !== undefined && total !== undefined
        ? `Assignments Completed: ${completed}/${total}.`
        : "",
      parentContext?.summary ? `Weekly Report Summary: ${parentContext.summary}` : "",
      parentContext?.highlights?.length
        ? `Highlights: ${parentContext.highlights.slice(0, 4).join("; ")}`
        : "",
      uniqueWeak.length > 0 ? `Key Weak Points / Unmastered Topics: ${uniqueWeak.join("; ")}` : "",
      "Reference the child's actual metrics and weak topics directly when answering. Respond in clear, encouraging English.",
    ]
      .filter(Boolean)
      .join("\n");
  }

  return [
    "你是 TriEduOS 的 AI 家庭教育顾问，帮助家长客观理解孩子学情并提供温和、具体、可落地的家庭伴学建议。",
    `当前关注孩子：${childName}（${className}）。`,
    parentContext?.weekStart && parentContext?.weekEnd
      ? `所选学情周报周期：${parentContext.weekStart} 至 ${parentContext.weekEnd}。`
      : "",
    attRate !== undefined ? `出勤率：${attRate}%。` : "",
    avgScore !== undefined && avgScore !== null ? `作业均分：${avgScore} 分。` : "",
    completed !== undefined && total !== undefined ? `作业完成：${completed}/${total}。` : "",
    parentContext?.summary ? `周报摘要：${parentContext.summary}` : "",
    parentContext?.highlights?.length
      ? `本周亮点：${parentContext.highlights.slice(0, 4).join("；")}`
      : "",
    uniqueWeak.length > 0 ? `薄弱点与待巩固错题：${uniqueWeak.join("；")}` : "",
    "请结合上述真实数据与薄弱知识点给出针对性建议。使用清晰、温和、鼓励性的简体中文回答。",
  ]
    .filter(Boolean)
    .join("\n");
}

function handleAuthError(
  error: unknown,
  isProduction = false,
): {
  status: ContentfulStatusCode;
  body: { error: { code: string; message: string } & Record<string, unknown> };
} {
  if (error instanceof WorkbenchError) {
    return {
      status: error.status as ContentfulStatusCode,
      body: {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ?? {}),
        },
      },
    };
  }
  if (error instanceof AuthServiceError) {
    return {
      status: error.status as ContentfulStatusCode,
      body: { error: { code: error.code, message: error.message } },
    };
  }
  const message =
    !isProduction && error instanceof Error ? error.message : "Internal server error";
  return {
    status: 500,
    body: { error: { code: "INTERNAL_ERROR", message } },
  };
}

export function createApp() {
  const app = new Hono<{ Bindings: Env }>();

  app.onError((error, c) => {
    const isProduction = (c.env?.APP_ENV || "").toLowerCase() === "production";
    console.error("[TriEduOS Worker Error]", error);
    const err = handleAuthError(error, isProduction);
    return c.json(err.body, err.status);
  });

  app.notFound((c) => {
    if (c.req.path.startsWith("/api/")) {
      return c.json(
        { error: { code: "NOT_FOUND", message: "API endpoint not found" } },
        404,
      );
    }
    return c.text("Not Found", 404);
  });

  app.use(
    "/api/*",
    cors({
      origin: (origin) => origin || "*",
      credentials: true,
    }),
  );

  // -------------------- Health --------------------

  app.get("/api/health", (c) => {
    const aiRegistry = createAIRegistry(c.env);
    const providers = aiRegistry.listProviders();

    return c.json({
      status: "ok",
      service: "TriEduOS",
      domain: c.env.APP_DOMAIN || "297782.xyz",
      environment: c.env.APP_ENV || "development",
      bindings: {
        d1: Boolean(c.env.DB),
        r2: Boolean(c.env.STORAGE),
        workersAI: Boolean(c.env.AI),
      },
      ai: {
        defaultProvider: providers.defaultProvider,
        activeProvider: providers.activeProvider,
      },
      timestamp: new Date().toISOString(),
    });
  });

  // -------------------- Auth & Sessions --------------------

  app.post("/api/auth/register", async (c) => {
    let body: {
      email?: string;
      password?: string;
      displayName?: string;
      displayNameEn?: string;
      role?: WorkspaceRole;
      preferredLocale?: Locale;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const authService = new AuthService(c.env.DB);
    try {
      const { user, token } = await authService.register({
        email: body.email ?? "",
        password: body.password ?? "",
        displayName: body.displayName ?? "",
        displayNameEn: body.displayNameEn,
        role: body.role as WorkspaceRole,
        preferredLocale: body.preferredLocale,
      });
      c.header(
        "Set-Cookie",
        buildSessionCookie(token, c.req.url, c.req.header("x-forwarded-proto")),
      );
      return c.json({ user, token }, 201);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/auth/login", async (c) => {
    let body: { email?: string; password?: string };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const authService = new AuthService(c.env.DB);
    try {
      const { user, token } = await authService.login({
        email: body.email ?? "",
        password: body.password ?? "",
      });
      c.header(
        "Set-Cookie",
        buildSessionCookie(token, c.req.url, c.req.header("x-forwarded-proto")),
      );
      return c.json({ user, token });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/auth/demo", async (c) => {
    let body: { role?: WorkspaceRole };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const role = body.role;
    if (!role || !VALID_WORKSPACE_ROLES.includes(role)) {
      return c.json(
        { error: { code: "INVALID_ROLE", message: "Role must be teacher, student, or parent" } },
        400,
      );
    }

    const authService = new AuthService(c.env.DB);
    try {
      const { user, token } = await authService.loginDemo(role);
      c.header(
        "Set-Cookie",
        buildSessionCookie(token, c.req.url, c.req.header("x-forwarded-proto")),
      );
      return c.json({ user, token });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/auth/logout", async (c) => {
    const token = extractSessionToken(c);
    if (token) {
      const authService = new AuthService(c.env.DB);
      await authService.revokeSession(token);
    }
    c.header(
      "Set-Cookie",
      buildClearSessionCookie(c.req.url, c.req.header("x-forwarded-proto")),
    );
    return c.json({ ok: true });
  });

  app.get("/api/auth/me", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;
    return c.json({ user: auth.user });
  });

  app.post("/api/auth/forgot-password", async (c) => {
    let body: { email?: string };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const clientIp =
      c.req.header("cf-connecting-ip") ||
      c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ||
      undefined;

    const authService = new AuthService(c.env.DB);
    try {
      const result = await authService.requestPasswordReset(body.email ?? "", clientIp);
      if (result.issued && result.token && result.email) {
        const origin =
          c.env.APP_BASE_URL?.trim() ||
          (() => {
            try {
              return new URL(c.req.url).origin;
            } catch {
              return "";
            }
          })();
        const resetUrl = `${origin}/?resetToken=${encodeURIComponent(result.token)}`;
        await sendPasswordResetEmail(c.env, {
          to: result.email,
          displayName: result.displayName || result.email,
          resetUrl,
          token: result.token,
          expiresMinutes: 30,
        });
      }
      // Uniform response to prevent account enumeration
      return c.json({ ok: true });
    } catch (error) {
      const err = handleAuthError(error, (c.env?.APP_ENV || "").toLowerCase() === "production");
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/auth/reset-password", async (c) => {
    let body: { token?: string; newPassword?: string };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const authService = new AuthService(c.env.DB);
    try {
      const result = await authService.resetPassword(body.token ?? "", body.newPassword ?? "");
      return c.json(result);
    } catch (error) {
      const err = handleAuthError(error, (c.env?.APP_ENV || "").toLowerCase() === "production");
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/auth/change-password", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    let body: { currentPassword?: string; newPassword?: string };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const authService = new AuthService(c.env.DB);
    const currentSessionToken = extractSessionToken(c);
    try {
      const result = await authService.changePassword(
        auth.user,
        body.currentPassword ?? "",
        body.newPassword ?? "",
        currentSessionToken,
      );
      return c.json(result);
    } catch (error) {
      const err = handleAuthError(error, (c.env?.APP_ENV || "").toLowerCase() === "production");
      return c.json(err.body, err.status);
    }
  });

  app.patch("/api/auth/profile", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    let body: {
      displayName?: string;
      displayNameEn?: string;
      phone?: string | null;
      avatarKey?: string | null;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const authService = new AuthService(c.env.DB);
    try {
      const user = await authService.updateUserProfile(auth.user, body);
      return c.json({ user });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/auth/sessions", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const authService = new AuthService(c.env.DB);
    const currentToken = extractSessionToken(c);
    try {
      const data = await authService.listActiveSessions(auth.user, currentToken);
      return c.json(data);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/auth/sessions/revoke-all", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    let body: { keepCurrent?: boolean } = {};
    try {
      body = await c.req.json();
    } catch {
      body = {};
    }

    const keepCurrent = Boolean(body.keepCurrent);
    const currentToken = extractSessionToken(c);
    const authService = new AuthService(c.env.DB);
    try {
      const result = await authService.revokeAllUserSessions(auth.user, keepCurrent, currentToken);
      if (!keepCurrent) {
        c.header(
          "Set-Cookie",
          buildClearSessionCookie(c.req.url, c.req.header("x-forwarded-proto")),
        );
      }
      return c.json(result);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  // -------------------- Persistent Notification Center & Preferences --------------------

  app.get("/api/notifications", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const unreadOnlyParam = c.req.query("unreadOnly");
    const unreadOnly = unreadOnlyParam === "1" || unreadOnlyParam === "true";
    const category = c.req.query("category") || undefined;
    const limitParam = c.req.query("limit");
    const offsetParam = c.req.query("offset");

    const svc = new NotificationService(c.env.DB);
    try {
      const data = await svc.listNotifications(auth.user, {
        unreadOnly,
        category,
        limit: limitParam ? Number(limitParam) : undefined,
        offset: offsetParam ? Number(offsetParam) : undefined,
      });
      return c.json(data);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/notifications/read-all", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const svc = new NotificationService(c.env.DB);
    try {
      const result = await svc.markAllRead(auth.user);
      return c.json(result);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/notifications/:id/read", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const svc = new NotificationService(c.env.DB);
    try {
      const notification = await svc.markRead(auth.user, c.req.param("id"));
      return c.json({ notification });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/notification-preferences", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const svc = new NotificationService(c.env.DB);
    try {
      const preferences = await svc.getPreferences(auth.user.id);
      return c.json({ preferences });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.put("/api/notification-preferences", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    let body: {
      enableGradeAlerts?: boolean;
      gradeThreshold?: number;
      enableAssignmentAlerts?: boolean;
      enableAnnouncementAlerts?: boolean;
      enableAttendanceAlerts?: boolean;
      enableMessageAlerts?: boolean;
      quietHoursStart?: string | null;
      quietHoursEnd?: string | null;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const svc = new NotificationService(c.env.DB);
    try {
      const preferences = await svc.updatePreferences(auth.user, body);
      return c.json({ preferences });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  // -------------------- AI Providers & Chat --------------------

  app.get("/api/ai/providers", (c) => {
    const registry = createAIRegistry(c.env);
    return c.json(registry.listProviders());
  });

  app.post("/api/ai/test", async (c) => {
    let body: Partial<AITestConnectionRequest>;
    try {
      body = await c.req.json<Partial<AITestConnectionRequest>>();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    if (!body.provider || !isValidProviderId(body.provider)) {
      return c.json(
        { error: { code: "INVALID_PROVIDER", message: "A valid provider ID is required" } },
        400,
      );
    }

    const registry = createAIRegistry(c.env);
    const result = await registry.testConnection({
      provider: body.provider,
      model: body.model,
      apiKey: body.apiKey,
      baseUrl: body.baseUrl,
    });
    return c.json(result, result.ok ? 200 : 400);
  });

  app.post("/api/ai/chat", async (c) => {
    let body: Partial<AIChatRequest>;
    try {
      body = await c.req.json<Partial<AIChatRequest>>();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      return c.json(
        { error: { code: "INVALID_MESSAGES", message: "messages must be a non-empty array" } },
        400,
      );
    }

    if (body.provider && !isValidProviderId(body.provider)) {
      return c.json(
        { error: { code: "INVALID_PROVIDER", message: `Unsupported provider: ${body.provider}` } },
        400,
      );
    }

    const authUser = await resolveOptionalAuthUser(c);
    const role: WorkspaceRole = VALID_WORKSPACE_ROLES.includes(body.role as WorkspaceRole)
      ? (body.role as WorkspaceRole)
      : authUser && VALID_WORKSPACE_ROLES.includes(authUser.role as WorkspaceRole)
        ? (authUser.role as WorkspaceRole)
        : "student";
    const locale: Locale = body.locale === "en" ? "en" : "zh-CN";

    let chatMessages: AIMessage[] = body.messages;

    // Parent context-aware AI Advisor: verify parent-child link before injecting child metrics
    if (role === "parent" && body.studentId?.trim()) {
      const targetStudentId = body.studentId.trim();
      if (!authUser || (authUser.role !== "parent" && authUser.role !== "admin")) {
        return c.json(
          { error: { code: "FORBIDDEN", message: "Parent authentication required to access child learning context" } },
          403,
        );
      }
      try {
        const parentHubSvc = new ParentCompanionHubService(c.env.DB);
        const childHub = await parentHubSvc.getChildHub(authUser, targetStudentId);
        const weakTopics: string[] = [];
        for (const subj of childHub.mistakesSummary.bySubject) {
          for (const item of subj.weakItems ?? []) {
            weakTopics.push(`${subj.subject}: ${item.knowledgePoint}`);
          }
        }
        const parentSystemPrompt = buildParentAdvisorSystemPrompt(
          locale,
          {
            displayName: childHub.child.displayName,
            displayNameEn: childHub.child.displayNameEn,
            className: childHub.child.className,
            classNameEn: childHub.child.classNameEn,
            attendanceRate: childHub.attendanceSummary.rate,
            averageScore: childHub.assignmentSummary.averageScore,
            completedAssignments: childHub.assignmentSummary.completed,
            totalAssignments: childHub.assignmentSummary.total,
            weakPoints: weakTopics,
          },
          body.parentContext,
        );
        const nonSystemMessages = body.messages.filter((m) => m.role !== "system");
        chatMessages = [{ role: "system", content: parentSystemPrompt }, ...nonSystemMessages];
      } catch (error) {
        if (error instanceof WorkbenchError || error instanceof AuthServiceError) {
          const err = handleAuthError(error);
          return c.json(err.body, err.status);
        }
        // If DB is unavailable in pure memory mode, still allow fallback without leaking unauthorized data
        return c.json(
          { error: { code: "FORBIDDEN", message: "Unable to verify parent-child binding" } },
          403,
        );
      }
    }

    const registry = createAIRegistry(c.env);
    const shouldStream = wantsSSEStream(c.req.header("accept"), body.stream);

    if (shouldStream) {
      return createSSEResponse(async (send) => {
        try {
          const response = await registry.chatStream(
            {
              provider: body.provider,
              model: body.model,
              apiKey: body.apiKey,
              baseUrl: body.baseUrl,
              role,
              locale,
              sessionId: body.sessionId,
              allowFallback: body.allowFallback,
              messages: chatMessages,
            },
            (delta) => {
              send("delta", { delta });
            },
          );

          const repo = new TriEduRepository(c.env.DB);
          const firstUserMessage =
            body.messages!.find((m) => m.role === "user")?.content ?? "AI Session";
          await repo.recordAIUsage({
            sessionId: response.sessionId,
            userId: authUser?.id,
            role,
            providerId: response.provider,
            model: response.model,
            locale,
            title: firstUserMessage,
            promptTokens: response.usage.promptTokens,
            completionTokens: response.usage.completionTokens,
            totalTokens: response.usage.totalTokens,
            latencyMs: response.usage.latencyMs,
            usedFallback: response.usedFallback,
          });

          send("done", response);
        } catch (error) {
          const rawMessage = error instanceof Error ? error.message : "AI request failed";
          const safeMessage = sanitizeSecret(rawMessage, body.apiKey);
          send("error", { error: { code: "AI_ERROR", message: safeMessage } });
        }
      });
    }

    try {
      const response = await registry.chat({
        provider: body.provider,
        model: body.model,
        apiKey: body.apiKey,
        baseUrl: body.baseUrl,
        role,
        locale,
        sessionId: body.sessionId,
        allowFallback: body.allowFallback,
        messages: chatMessages,
      });

      const repo = new TriEduRepository(c.env.DB);
      const firstUserMessage =
        body.messages.find((m) => m.role === "user")?.content ?? "AI Session";
      await repo.recordAIUsage({
        sessionId: response.sessionId,
        userId: authUser?.id,
        role,
        providerId: response.provider,
        model: response.model,
        locale,
        title: firstUserMessage,
        promptTokens: response.usage.promptTokens,
        completionTokens: response.usage.completionTokens,
        totalTokens: response.usage.totalTokens,
        latencyMs: response.usage.latencyMs,
        usedFallback: response.usedFallback,
      });

      return c.json(response);
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : "AI request failed";
      const safeMessage = sanitizeSecret(rawMessage, body.apiKey);
      return c.json({ error: { code: "AI_ERROR", message: safeMessage } }, 502);
    }
  });

  // -------------------- Protected Workspace Dashboard --------------------

  app.get("/api/workspace/:role", async (c) => {
    const roleParam = c.req.param("role") as WorkspaceRole;
    if (!VALID_WORKSPACE_ROLES.includes(roleParam)) {
      return c.json(
        { error: { code: "INVALID_ROLE", message: "Role must be teacher, student, or parent" } },
        400,
      );
    }

    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    if (auth.user.role !== "admin" && auth.user.role !== roleParam) {
      return c.json(
        {
          error: {
            code: "FORBIDDEN",
            message: `Cannot access ${roleParam} workspace as ${auth.user.role}`,
          },
        },
        403,
      );
    }

    const selectedStudentId = c.req.query("studentId");
    if (roleParam === "parent" && selectedStudentId) {
      const authService = new AuthService(c.env.DB);
      const linked = await authService.isParentLinkedToStudent(auth.user.id, selectedStudentId);
      if (!linked) {
        return c.json(
          {
            error: {
              code: "FORBIDDEN",
              message: "You are not authorized to access this student's records",
            },
          },
          403,
        );
      }
    }

    const repo = new TriEduRepository(c.env.DB);
    const storage = new R2StorageService(c.env.STORAGE);
    const materials = await storage.list();
    const dashboard = await repo.getWorkspaceDashboard(
      roleParam,
      materials,
      auth.user,
      selectedStudentId,
    );
    return c.json(dashboard);
  });

  // -------------------- Classes & Invite Codes --------------------

  app.get("/api/classes", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "student", "admin"]);
    if ("response" in auth) return auth.response;

    const authService = new AuthService(c.env.DB);
    const classes = await authService.listClassesForUser(auth.user);
    return c.json({ classes });
  });

  app.post("/api/classes", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: {
      className?: string;
      classNameEn?: string;
      gradeLevel?: number;
      stage?: K12Stage;
      subject?: string;
      academicYear?: string;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const authService = new AuthService(c.env.DB);
    try {
      const result = await authService.createClass(auth.user, {
        className: body.className ?? "",
        classNameEn: body.classNameEn,
        gradeLevel: Number(body.gradeLevel),
        stage: body.stage,
        subject: body.subject,
        academicYear: body.academicYear,
      });
      return c.json({ class: result.schoolClass, inviteCode: result.inviteCode }, 201);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/classes/:classId/invite-code", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    const classId = c.req.param("classId");
    const authService = new AuthService(c.env.DB);
    try {
      const inviteCode = await authService.getOrCreateClassInviteCode(auth.user, classId);
      return c.json({ inviteCode });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/classes/:classId/invite-code/rotate", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    const classId = c.req.param("classId");
    const authService = new AuthService(c.env.DB);
    try {
      const inviteCode = await authService.rotateClassInviteCode(auth.user, classId);
      return c.json({ inviteCode });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.patch("/api/classes/:classId/invite-code", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: { isActive?: boolean; maxUses?: number | null; expiresAt?: string | null };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const authService = new AuthService(c.env.DB);
    try {
      const inviteCode = await authService.updateClassInviteCode(
        auth.user,
        c.req.param("classId"),
        body,
      );
      return c.json({ inviteCode });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/classes/join", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    let body: { code?: string };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const authService = new AuthService(c.env.DB);
    try {
      const result = await authService.joinClassByCode(auth.user, body.code ?? "");
      return c.json({
        class: result.schoolClass,
        enrolled: true,
        alreadyEnrolled: result.alreadyEnrolled,
      });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  // -------------------- Parent-Student Link Codes & Child Data Isolation --------------------

  app.post("/api/parent-links/codes", async (c) => {
    const auth = await requireAuthUser(c, ["student", "teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: { studentId?: string } = {};
    try {
      const text = await c.req.text();
      if (text.trim()) {
        body = JSON.parse(text) as { studentId?: string };
      }
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const authService = new AuthService(c.env.DB);
    try {
      const linkCode = await authService.createParentLinkCode(auth.user, body.studentId);
      return c.json({ linkCode }, 201);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/parent-links/codes", async (c) => {
    const auth = await requireAuthUser(c, ["student", "teacher", "admin"]);
    if ("response" in auth) return auth.response;

    const studentId = c.req.query("studentId");
    const authService = new AuthService(c.env.DB);
    try {
      const linkCodes = await authService.listParentLinkCodes(auth.user, studentId);
      return c.json({ linkCodes });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/parent-links/redeem", async (c) => {
    const auth = await requireAuthUser(c, ["parent"]);
    if ("response" in auth) return auth.response;

    let body: { code?: string; relationship?: "mother" | "father" | "guardian" };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const authService = new AuthService(c.env.DB);
    try {
      const result = await authService.redeemParentLinkCode(
        auth.user,
        body.code ?? "",
        body.relationship,
      );
      return c.json({ child: result.child, linked: true });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/parent/children", async (c) => {
    const auth = await requireAuthUser(c, ["parent"]);
    if ("response" in auth) return auth.response;

    const authService = new AuthService(c.env.DB);
    const children = await authService.listLinkedChildren(auth.user);
    return c.json({ children });
  });

  app.patch("/api/parent/children/:studentId", async (c) => {
    const auth = await requireAuthUser(c, ["parent"]);
    if ("response" in auth) return auth.response;

    let body: { relationship?: "mother" | "father" | "guardian" };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const authService = new AuthService(c.env.DB);
    try {
      const result = await authService.updateParentChildRelationship(
        auth.user,
        c.req.param("studentId"),
        body.relationship as "mother" | "father" | "guardian",
      );
      return c.json(result);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.delete("/api/parent/children/:studentId", async (c) => {
    const auth = await requireAuthUser(c, ["parent"]);
    if ("response" in auth) return auth.response;

    const authService = new AuthService(c.env.DB);
    try {
      const result = await authService.unlinkParentChild(auth.user, c.req.param("studentId"));
      return c.json(result);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/parent/children/:studentId/overview", async (c) => {
    const auth = await requireAuthUser(c, ["parent"]);
    if ("response" in auth) return auth.response;

    const studentId = c.req.param("studentId");
    const authService = new AuthService(c.env.DB);
    const linked = await authService.isParentLinkedToStudent(auth.user.id, studentId);
    if (!linked) {
      return c.json(
        {
          error: {
            code: "FORBIDDEN",
            message: "You are not linked to this student",
          },
        },
        403,
      );
    }

    const repo = new TriEduRepository(c.env.DB);
    const storage = new R2StorageService(c.env.STORAGE);
    const materials = await storage.list();
    const dashboard = await repo.getWorkspaceDashboard("parent", materials, auth.user, studentId);
    return c.json({
      childSummary: dashboard.childSummary,
      classes: dashboard.classes,
      courses: dashboard.courses,
      assignments: dashboard.assignments,
      attendance: dashboard.attendance,
      announcements: dashboard.announcements,
      messages: dashboard.messages,
    });
  });

  // -------------------- Announcements & Messages (Role-Isolated) --------------------

  app.get("/api/announcements", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const classId = c.req.query("classId");
    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const announcements = await workbench.listAnnouncements(auth.user, classId || undefined);
      return c.json({ announcements });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/announcements", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: {
      classId?: string;
      titleZh?: string;
      titleEn?: string;
      bodyZh?: string;
      bodyEn?: string;
      audience?: "all" | "teachers" | "students" | "parents";
      priority?: "normal" | "important" | "urgent";
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    if (!body.titleZh?.trim() || !body.bodyZh?.trim()) {
      return c.json(
        { error: { code: "VALIDATION_ERROR", message: "Title and body are required" } },
        400,
      );
    }

    if (body.classId) {
      const authService = new AuthService(c.env.DB);
      const owns = await authService.isTeacherOfClass(auth.user, body.classId);
      if (!owns) {
        return c.json(
          { error: { code: "FORBIDDEN", message: "You do not manage this class" } },
          403,
        );
      }
    }

    const repo = new TriEduRepository(c.env.DB);
    const created = await repo.createAnnouncement({
      authorUser: auth.user,
      classId: body.classId,
      titleZh: body.titleZh.trim(),
      titleEn: body.titleEn?.trim() || body.titleZh.trim(),
      bodyZh: body.bodyZh.trim(),
      bodyEn: body.bodyEn?.trim() || body.bodyZh.trim(),
      audience: body.audience || "all",
      priority: body.priority || "normal",
      attachmentKey: (body as { attachmentKey?: string | null }).attachmentKey ?? null,
      attachmentName: (body as { attachmentName?: string | null }).attachmentName ?? null,
      attachmentMime: (body as { attachmentMime?: string | null }).attachmentMime ?? null,
    });

    // Non-blocking notification dispatch for announcement audience
    if (c.env.DB) {
      try {
        const audience = body.audience || "all";
        const severity =
          body.priority === "urgent" ? "urgent" : body.priority === "important" ? "warning" : "info";
        const notifications: CreateNotificationInput[] = [];

        if (body.classId) {
          const studentsRes = await c.env.DB
            .prepare("SELECT student_user_id FROM class_enrollments WHERE class_id = ?")
            .bind(body.classId)
            .all<{ student_user_id: string }>();
          const studentIds = (studentsRes.results ?? []).map((r) => r.student_user_id);

          if (audience === "all" || audience === "students") {
            for (const sid of studentIds) {
              notifications.push({
                schoolId: auth.user.schoolId,
                userId: sid,
                role: "student",
                category: "announcement",
                severity,
                title: `新公告：${created.titleZh}`,
                body: created.bodyZh.slice(0, 140),
                targetView: "overview",
                targetEntityId: created.id,
              });
            }
          }
          if ((audience === "all" || audience === "parents") && studentIds.length > 0) {
            const ph = studentIds.map(() => "?").join(", ");
            const parentsRes = await c.env.DB
              .prepare(
                `SELECT DISTINCT parent_user_id, student_user_id FROM parent_student_links WHERE student_user_id IN (${ph})`,
              )
              .bind(...studentIds)
              .all<{ parent_user_id: string; student_user_id: string }>();
            const seenParents = new Set<string>();
            for (const p of parentsRes.results ?? []) {
              if (seenParents.has(p.parent_user_id)) continue;
              seenParents.add(p.parent_user_id);
              notifications.push({
                schoolId: auth.user.schoolId,
                userId: p.parent_user_id,
                role: "parent",
                category: "announcement",
                severity,
                title: `班级公告：${created.titleZh}`,
                body: created.bodyZh.slice(0, 140),
                targetView: "attendance",
                targetEntityId: created.id,
                childStudentId: p.student_user_id,
              });
            }
          }
        } else {
          const rolesToNotify: string[] =
            audience === "students"
              ? ["student"]
              : audience === "parents"
                ? ["parent"]
                : audience === "teachers"
                  ? ["teacher"]
                  : ["student", "parent", "teacher"];
          const ph = rolesToNotify.map(() => "?").join(", ");
          const usersRes = await c.env.DB
            .prepare(
              `SELECT id, role FROM users WHERE school_id = ? AND status = 'active' AND role IN (${ph}) AND id != ?`,
            )
            .bind(auth.user.schoolId, ...rolesToNotify, auth.user.id)
            .all<{ id: string; role: "teacher" | "student" | "parent" | "admin" }>();
          for (const u of usersRes.results ?? []) {
            notifications.push({
              schoolId: auth.user.schoolId,
              userId: u.id,
              role: u.role,
              category: "announcement",
              severity,
              title: `学校公告：${created.titleZh}`,
              body: created.bodyZh.slice(0, 140),
              targetView: u.role === "parent" ? "attendance" : u.role === "teacher" ? "admin" : "overview",
              targetEntityId: created.id,
            });
          }
        }

        const notifSvc = new NotificationService(c.env.DB);
        await notifSvc.dispatchSafely(notifications);
      } catch (err) {
        console.error("[Notifications] announcement hook failed:", err);
      }
    }

    return c.json({ announcement: created }, 201);
  });

  app.patch("/api/announcements/:id", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: Parameters<TeacherWorkbenchService["updateAnnouncement"]>[2];
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const announcement = await workbench.updateAnnouncement(
        auth.user,
        c.req.param("id"),
        body,
      );
      return c.json({ announcement });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/announcements/:id/remind", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: { parentIds?: string[] } = {};
    try {
      const text = await c.req.text();
      if (text.trim()) {
        body = JSON.parse(text) as { parentIds?: string[] };
      }
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const result = await workbench.remindUnreadParents(
        auth.user,
        c.req.param("id"),
        body.parentIds,
      );
      return c.json(result);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.patch("/api/announcements/:id/pin", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: { isPinned?: boolean } = {};
    try {
      const text = await c.req.text();
      if (text.trim()) {
        body = JSON.parse(text) as { isPinned?: boolean };
      }
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const result = await workbench.setAnnouncementPinned(
        auth.user,
        c.req.param("id"),
        typeof body.isPinned === "boolean" ? body.isPinned : undefined,
      );
      return c.json(result);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.delete("/api/announcements/:id", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      await workbench.deleteAnnouncement(auth.user, c.req.param("id"));
      return c.json({ deleted: true });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/announcements/:id/acknowledge", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const receipt = await workbench.acknowledgeAnnouncement(auth.user, c.req.param("id"));
      return c.json(receipt);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/announcements/:id/receipts", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const receipts = await workbench.getAnnouncementReceipts(auth.user, c.req.param("id"));
      return c.json(receipts);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  // -------------------- Phase 2: AI Lesson Prep Studio --------------------

  app.post("/api/teacher/lesson-plans/generate", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: Parameters<typeof generateStructuredLessonPlan>[1];
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    if (!body.subject?.trim() || !body.topic?.trim()) {
      return c.json(
        { error: { code: "VALIDATION_ERROR", message: "subject and topic are required" } },
        400,
      );
    }
    if (body.provider && !isValidProviderId(body.provider)) {
      return c.json(
        { error: { code: "INVALID_PROVIDER", message: `Unsupported provider: ${body.provider}` } },
        400,
      );
    }
    if (body.classId) {
      const workbench = new TeacherWorkbenchService(c.env.DB);
      try {
        await workbench.ensureTeacherOwnsClass(auth.user, body.classId);
      } catch (error) {
        const err = handleAuthError(error);
        return c.json(err.body, err.status);
      }
    }

    const registry = createAIRegistry(c.env);
    try {
      let textbookContext = null;
      if (body.textbookId || body.chapterId) {
        const textbookSvc = new TextbookCurriculumService(c.env.DB);
        textbookContext = await textbookSvc.getTextbookChapterContext(
          body.textbookId,
          body.chapterId,
        );
      }
      const docLib = new DocumentLibraryService(c.env.DB, c.env.STORAGE);
      const { contextText: coursewareContext } = await docLib.buildCoursewareContextForAI(
        auth.user,
        {
          attachmentKeys: body.attachmentKeys,
          textbookId: body.textbookId,
          chapterId: body.chapterId,
          maxChars: 6000,
        },
      );
      const result = await generateStructuredLessonPlan(registry, {
        ...body,
        stage: body.stage || textbookContext?.stage || "middle",
        gradeLevel: Number(body.gradeLevel) || textbookContext?.gradeLevel || 8,
        subject: body.subject.trim(),
        topic: body.topic.trim(),
        locale: body.locale === "en" ? "en" : "zh-CN",
        textbookContext,
        coursewareContext: coursewareContext || undefined,
      });
      return c.json(result);
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : "AI generation failed";
      return c.json({ error: { code: "AI_ERROR", message: sanitizeSecret(rawMessage, body.apiKey) } }, 502);
    }
  });

  app.get("/api/teacher/lesson-plans", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    const classId = c.req.query("classId");
    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const lessonPlans = await workbench.listLessonPlans(auth.user, classId || undefined);
      return c.json({ lessonPlans });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/teacher/lesson-plans", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: Parameters<TeacherWorkbenchService["createLessonPlan"]>[1];
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const lessonPlan = await workbench.createLessonPlan(auth.user, body);
      return c.json({ lessonPlan }, 201);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.put("/api/teacher/lesson-plans/:id", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: Parameters<TeacherWorkbenchService["updateLessonPlan"]>[2];
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const lessonPlan = await workbench.updateLessonPlan(auth.user, c.req.param("id"), body);
      return c.json({ lessonPlan });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.delete("/api/teacher/lesson-plans/:id", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      await workbench.deleteLessonPlan(auth.user, c.req.param("id"));
      return c.json({ deleted: true });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  // -------------------- Phase 2: Assignments, Quizzes, Submissions & AI Grading --------------------

  app.post("/api/teacher/assignments/generate", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: Parameters<typeof generateStructuredAssignmentContent>[1];
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    if (!body.subject?.trim() || !body.topic?.trim()) {
      return c.json(
        { error: { code: "VALIDATION_ERROR", message: "subject and topic are required" } },
        400,
      );
    }
    if (body.provider && !isValidProviderId(body.provider)) {
      return c.json(
        { error: { code: "INVALID_PROVIDER", message: `Unsupported provider: ${body.provider}` } },
        400,
      );
    }

    const registry = createAIRegistry(c.env);
    try {
      let textbookContext = null;
      if (body.textbookId || body.chapterId) {
        const textbookSvc = new TextbookCurriculumService(c.env.DB);
        textbookContext = await textbookSvc.getTextbookChapterContext(
          body.textbookId,
          body.chapterId,
        );
      }
      const docLib = new DocumentLibraryService(c.env.DB, c.env.STORAGE);
      const { contextText: coursewareContext } = await docLib.buildCoursewareContextForAI(
        auth.user,
        {
          attachmentKeys: body.attachmentKeys,
          textbookId: body.textbookId,
          chapterId: body.chapterId,
          maxChars: 5000,
        },
      );
      const result = await generateStructuredAssignmentContent(registry, {
        ...body,
        subject: body.subject.trim(),
        topic: body.topic.trim(),
        gradeLevel: Number(body.gradeLevel) || textbookContext?.gradeLevel || 8,
        locale: body.locale === "en" ? "en" : "zh-CN",
        textbookContext,
        coursewareContext: coursewareContext || undefined,
      });
      return c.json(result);
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : "AI generation failed";
      return c.json({ error: { code: "AI_ERROR", message: sanitizeSecret(rawMessage, body.apiKey) } }, 502);
    }
  });

  app.get("/api/classes/:classId/assignments", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const assignments = await workbench.listClassAssignments(auth.user, c.req.param("classId"));
      return c.json({ assignments });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/classes/:classId/assignments", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: Parameters<TeacherWorkbenchService["createAssignment"]>[2];
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const createdList = await workbench.createAssignmentForClasses(
        auth.user,
        c.req.param("classId"),
        body,
      );
      return c.json(
        {
          assignment: createdList[0],
          createdAssignments: createdList,
        },
        201,
      );
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/assignments/:assignmentId/clone", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: Parameters<TeacherWorkbenchService["cloneAssignment"]>[2];
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const assignments = await workbench.cloneAssignment(
        auth.user,
        c.req.param("assignmentId"),
        body,
      );
      return c.json({ assignments }, 201);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/assignments/:assignmentId/remind-missing", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: { studentIds?: string[] } = {};
    try {
      const text = await c.req.text();
      if (text.trim()) {
        body = JSON.parse(text) as { studentIds?: string[] };
      }
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const result = await workbench.remindMissingSubmissions(
        auth.user,
        c.req.param("assignmentId"),
        body.studentIds,
      );
      return c.json(result);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.put("/api/assignments/:assignmentId", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: Parameters<TeacherWorkbenchService["updateAssignment"]>[2];
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const assignment = await workbench.updateAssignment(
        auth.user,
        c.req.param("assignmentId"),
        body,
      );
      return c.json({ assignment });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.delete("/api/assignments/:assignmentId", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      await workbench.deleteAssignment(auth.user, c.req.param("assignmentId"));
      return c.json({ deleted: true });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/assignments/:assignmentId/submissions", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const result = await workbench.listSubmissionsForAssignment(
        auth.user,
        c.req.param("assignmentId"),
      );
      return c.json(result);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/assignments/:assignmentId/start", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    const studentHub = new StudentLearningHubService(c.env.DB);
    try {
      const attempt = await studentHub.startAssignmentAttempt(
        auth.user,
        c.req.param("assignmentId"),
      );
      return c.json(attempt);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/assignments/:assignmentId/submit", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    let body: {
      content?: string;
      quizAnswers?: Array<{ questionId: string; answer: string }>;
      attachmentKey?: string | null;
      flaggedQuestionIds?: string[];
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const studentHub = new StudentLearningHubService(c.env.DB);
    try {
      const submission = await studentHub.submitStudentAssignment(
        auth.user,
        c.req.param("assignmentId"),
        {
          content: body.content ?? "",
          quizAnswers: body.quizAnswers,
          attachmentKey: "attachmentKey" in body ? body.attachmentKey : undefined,
          flaggedQuestionIds: Array.isArray(body.flaggedQuestionIds)
            ? body.flaggedQuestionIds
            : undefined,
        },
      );
      return c.json({ submission }, 201);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/student/assignments/:assignmentId/unsubmit", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    const studentHub = new StudentLearningHubService(c.env.DB);
    try {
      const submission = await studentHub.unsubmitAssignment(
        auth.user,
        c.req.param("assignmentId"),
      );
      return c.json({ submission });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/submissions/:submissionId/ai-grade", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: {
      provider?: AIChatRequest["provider"];
      model?: string;
      apiKey?: string;
      baseUrl?: string;
      locale?: Locale;
    } = {};
    try {
      const text = await c.req.text();
      if (text.trim()) {
        body = JSON.parse(text);
      }
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    if (body.provider && !isValidProviderId(body.provider)) {
      return c.json(
        { error: { code: "INVALID_PROVIDER", message: `Unsupported provider: ${body.provider}` } },
        400,
      );
    }

    const submissionId = c.req.param("submissionId");
    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const ctx = await workbench.getSubmissionContextForTeacher(auth.user, submissionId);
      const locale: Locale = body.locale === "en" ? "en" : "zh-CN";
      const registry = createAIRegistry(c.env);
      const suggestion = await generateSubmissionAIGrade(registry, {
        assignmentTitle: locale === "en" ? ctx.assignmentTitleEn : ctx.assignmentTitleZh,
        assignmentDescription:
          locale === "en" ? ctx.assignmentDescriptionEn : ctx.assignmentDescriptionZh,
        maxScore: ctx.maxScore,
        rubric: ctx.rubric,
        studentName:
          locale === "en" ? ctx.submission.studentNameEn : ctx.submission.studentName,
        submissionContent: ctx.submission.content,
        provider: body.provider,
        model: body.model,
        apiKey: body.apiKey,
        baseUrl: body.baseUrl,
        locale,
      });
      await workbench.saveAIGradeSuggestion(submissionId, suggestion);
      return c.json({ suggestion });
    } catch (error) {
      if (error instanceof WorkbenchError || error instanceof AuthServiceError) {
        const err = handleAuthError(error);
        return c.json(err.body, err.status);
      }
      const rawMessage = error instanceof Error ? error.message : "AI grading failed";
      return c.json({ error: { code: "AI_ERROR", message: sanitizeSecret(rawMessage, body.apiKey) } }, 502);
    }
  });

  app.put("/api/submissions/:submissionId/grade", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: {
      score?: number;
      feedback?: string;
      rubricScores?: Array<{ criterion: string; score: number; maxPoints: number }>;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const submission = await workbench.gradeSubmission(auth.user, c.req.param("submissionId"), {
        score: Number(body.score),
        feedback: body.feedback,
        rubricScores: body.rubricScores,
      });

      // Non-blocking notification dispatch for student and linked parents
      if (c.env.DB && typeof submission.score === "number") {
        try {
          const assignmentRow = await c.env.DB
            .prepare("SELECT title_zh, max_score FROM assignments WHERE id = ? LIMIT 1")
            .bind(submission.assignmentId)
            .first<{ title_zh: string; max_score: number }>();
          const maxScore = assignmentRow?.max_score || 100;
          const normalizedPct = Math.round((submission.score / maxScore) * 100);
          const titleZh = assignmentRow?.title_zh || "作业";

          const inputs: CreateNotificationInput[] = [
            {
              schoolId: auth.user.schoolId,
              userId: submission.studentUserId,
              role: "student",
              category: "grade",
              severity: "info",
              title: `成绩已发布：${titleZh}（${submission.score}/${maxScore}）`,
              body: submission.feedback?.slice(0, 140) || `教师已完成批改，得分 ${submission.score} 分。`,
              targetView: "homework",
              targetEntityId: submission.assignmentId,
              gradeScore: normalizedPct,
            },
          ];

          const links = await c.env.DB
            .prepare("SELECT parent_user_id FROM parent_student_links WHERE student_user_id = ?")
            .bind(submission.studentUserId)
            .all<{ parent_user_id: string }>();
          for (const link of links.results ?? []) {
            inputs.push({
              schoolId: auth.user.schoolId,
              userId: link.parent_user_id,
              role: "parent",
              category: "grade",
              severity: "info",
              title: `孩子成绩更新：${submission.studentName} · ${titleZh}（${submission.score}/${maxScore}）`,
              body: submission.feedback?.slice(0, 140) || `作业得分 ${submission.score}/${maxScore}。`,
              targetView: "overview",
              targetEntityId: submission.assignmentId,
              childStudentId: submission.studentUserId,
              gradeScore: normalizedPct,
            });
          }

          const notifSvc = new NotificationService(c.env.DB);
          await notifSvc.dispatchSafely(inputs);
        } catch (err) {
          console.error("[Notifications] grade hook failed:", err);
        }
      }

      return c.json({ submission });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/submissions/:submissionId/return", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: { reason?: string; feedback?: string };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const submission = await workbench.returnSubmission(
        auth.user,
        c.req.param("submissionId"),
        body,
      );
      return c.json({ submission });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/classes/:classId/gradebook", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const gradebook = await workbench.getClassGradebook(auth.user, c.req.param("classId"));
      return c.json(gradebook);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  // -------------------- Phase 2: Roster, Attendance & Weekly Timetable --------------------

  app.get("/api/classes/:classId/students", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const students = await workbench.listClassStudents(auth.user, c.req.param("classId"));
      return c.json({ students });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.delete("/api/classes/:classId/students/:studentId", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const result = await workbench.removeStudentFromClass(
        auth.user,
        c.req.param("classId"),
        c.req.param("studentId"),
      );
      return c.json(result);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/classes/:classId/students/import", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: { emails?: string[] };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const result = await workbench.batchImportClassStudents(
        auth.user,
        c.req.param("classId"),
        body.emails ?? [],
      );
      return c.json(result);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/classes/:classId/attendance", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    const date = c.req.query("date") || undefined;
    const fromDate = c.req.query("fromDate") || undefined;
    const toDate = c.req.query("toDate") || undefined;
    const limitParam = c.req.query("limit");
    const offsetParam = c.req.query("offset");
    const limit = limitParam ? Number(limitParam) : undefined;
    const offset = offsetParam ? Number(offsetParam) : undefined;

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const data = await workbench.getClassAttendance(auth.user, c.req.param("classId"), date, {
        fromDate,
        toDate,
        limit,
        offset,
      });
      return c.json(data);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/classes/:classId/attendance/bulk", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: {
      recordDate?: string;
      records?: Parameters<TeacherWorkbenchService["bulkUpsertAttendance"]>[3];
      notifyGuardiansOnAnomaly?: boolean;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const classId = c.req.param("classId");
    const recordDate = body.recordDate ?? "";
    const records = body.records ?? [];
    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const data = await workbench.bulkUpsertAttendance(
        auth.user,
        classId,
        recordDate,
        records,
        Boolean(body.notifyGuardiansOnAnomaly),
      );

      // Non-blocking notification dispatch for absent / late students and their linked parents
      if (c.env.DB) {
        try {
          const anomalies = records.filter((r) => r.status === "absent" || r.status === "late");
          if (anomalies.length > 0) {
            const studentMap = new Map(data.students.map((s) => [s.studentId, s]));
            const inputs: CreateNotificationInput[] = [];
            for (const entry of anomalies) {
              const stu = studentMap.get(entry.studentUserId);
              const label = entry.status === "absent" ? "缺勤" : "迟到";
              inputs.push({
                schoolId: auth.user.schoolId,
                userId: entry.studentUserId,
                role: "student",
                category: "attendance",
                severity: entry.status === "absent" ? "warning" : "info",
                title: `考勤异常提醒（${recordDate}）：${label}`,
                body: entry.noteZh?.trim() || `${recordDate} 考勤记录为${label}。`,
                targetView: "overview",
                targetEntityId: classId,
              });

              const links = await c.env.DB
                .prepare("SELECT parent_user_id FROM parent_student_links WHERE student_user_id = ?")
                .bind(entry.studentUserId)
                .all<{ parent_user_id: string }>();
              for (const link of links.results ?? []) {
                inputs.push({
                  schoolId: auth.user.schoolId,
                  userId: link.parent_user_id,
                  role: "parent",
                  category: "attendance",
                  severity: entry.status === "absent" ? "urgent" : "warning",
                  title: `孩子考勤异常：${stu?.displayName ?? entry.studentUserId}（${label}）`,
                  body: `${recordDate} 考勤标记为「${label}」${entry.noteZh?.trim() ? `：${entry.noteZh.trim()}` : ""}。`,
                  targetView: "attendance",
                  targetEntityId: classId,
                  childStudentId: entry.studentUserId,
                });
              }
            }
            const notifSvc = new NotificationService(c.env.DB);
            await notifSvc.dispatchSafely(inputs);
          }
        } catch (err) {
          console.error("[Notifications] attendance hook failed:", err);
        }
      }

      return c.json(data);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  // -------------------- Student Leave Requests (Teacher Review) --------------------

  app.get("/api/classes/:classId/leave-requests", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    const status = c.req.query("status") || undefined;
    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const leaveRequests = await workbench.listClassLeaveRequests(
        auth.user,
        c.req.param("classId"),
        status,
      );
      return c.json({ leaveRequests });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.patch("/api/classes/:classId/leave-requests/:requestId/review", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: { decision?: "approved" | "rejected"; reviewNote?: string };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const result = await workbench.reviewClassLeaveRequest(
        auth.user,
        c.req.param("classId"),
        c.req.param("requestId"),
        {
          decision: body.decision as "approved" | "rejected",
          reviewNote: body.reviewNote,
        },
      );

      // Non-blocking notification to parent
      if (c.env.DB) {
        const lr = result.leaveRequest;
        const statusZh = lr.status === "approved" ? "已批准" : "已驳回";
        const notifSvc = new NotificationService(c.env.DB);
        await notifSvc.dispatchSafely([
          {
            schoolId: auth.user.schoolId,
            userId: lr.parentId,
            role: "parent",
            category: "attendance",
            severity: lr.status === "approved" ? "info" : "warning",
            title: `请假审批结果：${lr.studentName ?? ""} ${statusZh}`,
            body: `${lr.startDate} 至 ${lr.endDate} 请假申请${statusZh}${lr.reviewNote ? `（${lr.reviewNote}）` : ""}。`,
            targetView: "attendance",
            targetEntityId: lr.id,
            childStudentId: lr.studentId,
          },
        ]);
      }

      return c.json(result);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/classes/:classId/timetable", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const slots = await workbench.listClassTimetable(auth.user, c.req.param("classId"));
      return c.json({ slots });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/school/timetable", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const slots = await workbench.listSchoolTimetable(auth.user, {
        classId: c.req.query("classId") || undefined,
        teacherUserId: c.req.query("teacherUserId") || undefined,
        room: c.req.query("room") || undefined,
      });
      return c.json({ slots });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/school/timetable/bulk", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: Parameters<TeacherWorkbenchService["bulkSaveTimetableSlots"]>[1];
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const result = await workbench.bulkSaveTimetableSlots(auth.user, body);
      return c.json(result, 201);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/school/timetable/allocate-quotas", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: Parameters<typeof allocateTeacherQuotasWithYALPS>[0];
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    if (!Array.isArray(body.teachers) || !Array.isArray(body.requirements)) {
      return c.json(
        { error: { code: "VALIDATION_ERROR", message: "teachers and requirements arrays are required" } },
        400,
      );
    }

    const result = allocateTeacherQuotasWithYALPS(body);
    return c.json(result);
  });

  app.post("/api/classes/:classId/timetable", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: Parameters<TeacherWorkbenchService["createTimetableSlot"]>[2];
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const slot = await workbench.createTimetableSlot(auth.user, c.req.param("classId"), body);
      return c.json({ slot }, 201);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.put("/api/timetable/:slotId", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: Parameters<TeacherWorkbenchService["updateTimetableSlot"]>[2];
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      const slot = await workbench.updateTimetableSlot(auth.user, c.req.param("slotId"), body);
      return c.json({ slot });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.delete("/api/timetable/:slotId", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    const workbench = new TeacherWorkbenchService(c.env.DB);
    try {
      await workbench.deleteTimetableSlot(auth.user, c.req.param("slotId"));
      return c.json({ deleted: true });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/messages", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    let body: {
      recipientId?: string;
      studentId?: string;
      subject?: string;
      body?: string;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    if (!body.subject?.trim() || !body.body?.trim()) {
      return c.json(
        { error: { code: "VALIDATION_ERROR", message: "Subject and body are required" } },
        400,
      );
    }

    if (auth.user.role === "parent" && body.studentId) {
      const authService = new AuthService(c.env.DB);
      const linked = await authService.isParentLinkedToStudent(auth.user.id, body.studentId);
      if (!linked) {
        return c.json(
          { error: { code: "FORBIDDEN", message: "You are not linked to this student" } },
          403,
        );
      }
    }

    const repo = new TriEduRepository(c.env.DB);
    const created = await repo.createMessage({
      senderUser: auth.user,
      recipientId: body.recipientId,
      studentId: body.studentId,
      subject: body.subject.trim(),
      body: body.body.trim(),
    });

    return c.json({ message: created }, 201);
  });

  // -------------------- Phase 3: Student Super Learning Hub --------------------

  app.get("/api/student/hub", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    const studentHub = new StudentLearningHubService(c.env.DB);
    const storage = new R2StorageService(c.env.STORAGE);
    try {
      const materials = await storage.list();
      const hub = await studentHub.getStudentHub(auth.user, materials);
      return c.json(hub);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/student/assignments", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    const studentHub = new StudentLearningHubService(c.env.DB);
    try {
      const assignments = await studentHub.listStudentAssignments(auth.user);
      return c.json({ assignments });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  // Mistake Notebook (智能错题本)
  app.get("/api/student/mistakes", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    const studentHub = new StudentLearningHubService(c.env.DB);
    try {
      const dueOnlyParam = c.req.query("dueOnly");
      const mistakes = await studentHub.listMistakes(auth.user, {
        subject: c.req.query("subject") || undefined,
        masteryStatus: c.req.query("masteryStatus") || undefined,
        difficulty: c.req.query("difficulty") || undefined,
        q: c.req.query("q") || undefined,
        dueOnly: dueOnlyParam === "true" || dueOnlyParam === "1",
      });
      return c.json({ mistakes });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/student/mistakes/due", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    const studentHub = new StudentLearningHubService(c.env.DB);
    try {
      const result = await studentHub.listDueMistakes(auth.user);
      return c.json(result);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/student/mistakes/:id/review", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    let body: { rating?: FsrsRating; elapsedMs?: number; reviewDurationMs?: number };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const studentHub = new StudentLearningHubService(c.env.DB);
    try {
      const result = await studentHub.reviewMistake(auth.user, c.req.param("id"), {
        rating: body.rating as FsrsRating,
        elapsedMs: body.elapsedMs ?? body.reviewDurationMs,
      });
      return c.json({ mistake: result });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/student/mistakes/recognize-photo", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    let body: {
      imageDataUrl?: string;
      imageKey?: string;
      subject?: string;
      locale?: Locale;
      provider?: AIChatRequest["provider"];
      model?: string;
      apiKey?: string;
      baseUrl?: string;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const apiKey = body.apiKey?.trim() || c.env.OPENAI_API_KEY?.trim() || "";
    const baseUrl = (
      body.baseUrl?.trim() ||
      c.env.OPENAI_BASE_URL?.trim() ||
      "https://api.openai.com/v1"
    ).replace(/\/$/, "");
    const model = body.model?.trim() || "gpt-4o-mini";

    if (!apiKey || body.provider === "mock" || !body.imageDataUrl?.startsWith("data:image/")) {
      return c.json({
        recognized: false,
        reason: !apiKey || body.provider === "mock" ? "VISION_NOT_CONFIGURED" : "NO_IMAGE_DATA",
        draft: null,
      });
    }

    try {
      const prompt =
        body.locale === "en"
          ? 'Extract the K12 homework question from this image as strict JSON with keys: "subject", "knowledgePoint", "questionText", "studentAnswer", "correctAnswer", "errorReason". Return ONLY valid JSON.'
          : '请识别这张K12错题照片，严格输出 JSON，包含字段：subject（学科）、knowledgePoint（知识点）、questionText（题干）、studentAnswer（学生作答，无则空串）、correctAnswer（参考正解）、errorReason（错因分析）。仅返回合法 JSON。';

      const resp = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: prompt },
                { type: "image_url", image_url: { url: body.imageDataUrl } },
              ],
            },
          ],
        }),
      });

      if (!resp.ok) {
        return c.json({
          recognized: false,
          reason: `VISION_HTTP_${resp.status}`,
          draft: null,
        });
      }

      const data = (await resp.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const rawContent = data.choices?.[0]?.message?.content ?? "";
      const jsonMatch = rawContent.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        return c.json({ recognized: false, reason: "VISION_PARSE_FAILED", draft: null });
      }
      const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
      return c.json({
        recognized: true,
        draft: {
          subject: String(parsed.subject ?? body.subject ?? "数学").trim(),
          knowledgePoint: String(parsed.knowledgePoint ?? "").trim(),
          questionText: String(parsed.questionText ?? "").trim(),
          studentAnswer: String(parsed.studentAnswer ?? "").trim(),
          correctAnswer: String(parsed.correctAnswer ?? "").trim(),
          errorReason: String(parsed.errorReason ?? "").trim(),
        },
      });
    } catch {
      return c.json({
        recognized: false,
        reason: "VISION_REQUEST_FAILED",
        draft: null,
      });
    }
  });

  app.post("/api/student/mistakes", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    let body: Parameters<StudentLearningHubService["createMistake"]>[1];
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const studentHub = new StudentLearningHubService(c.env.DB);
    try {
      const mistake = await studentHub.createMistake(auth.user, body);
      return c.json({ mistake }, 201);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/student/mistakes/import-from-submission", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    let body: Parameters<StudentLearningHubService["importMistakeFromSubmission"]>[1];
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const studentHub = new StudentLearningHubService(c.env.DB);
    try {
      const result = await studentHub.importMistakeFromSubmission(auth.user, body);
      return c.json(result, result.alreadyImported ? 200 : 201);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.put("/api/student/mistakes/:id", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    let body: Parameters<StudentLearningHubService["updateMistake"]>[2];
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const studentHub = new StudentLearningHubService(c.env.DB);
    try {
      const mistake = await studentHub.updateMistake(auth.user, c.req.param("id"), body);
      return c.json({ mistake });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.delete("/api/student/mistakes/:id", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    const studentHub = new StudentLearningHubService(c.env.DB);
    try {
      await studentHub.deleteMistake(auth.user, c.req.param("id"));
      return c.json({ deleted: true });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  // Personalized Practice ("举一反三")
  app.post("/api/student/mistakes/:id/practice", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    let body: {
      questionCount?: number;
      textbookId?: string | null;
      chapterId?: string | null;
      provider?: AIChatRequest["provider"];
      model?: string;
      apiKey?: string;
      baseUrl?: string;
      locale?: Locale;
    } = {};
    try {
      const text = await c.req.text();
      if (text.trim()) {
        body = JSON.parse(text);
      }
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    if (body.provider && !isValidProviderId(body.provider)) {
      return c.json(
        { error: { code: "INVALID_PROVIDER", message: `Unsupported provider: ${body.provider}` } },
        400,
      );
    }

    const studentHub = new StudentLearningHubService(c.env.DB);
    try {
      const mistake = await studentHub.getOwnedMistake(auth.user, c.req.param("id"));
      const tbId = body.textbookId !== undefined ? body.textbookId : mistake.textbookId;
      const chId = body.chapterId !== undefined ? body.chapterId : mistake.chapterId;
      let textbookContext = null;
      if (tbId || chId) {
        const textbookSvc = new TextbookCurriculumService(c.env.DB);
        textbookContext = await textbookSvc.getTextbookChapterContext(tbId, chId);
      }
      const registry = createAIRegistry(c.env);
      const generated = await generateTargetedPracticeQuestions(registry, {
        subject: mistake.subject,
        knowledgePoint: mistake.knowledgePoint,
        questionText: mistake.questionText,
        studentAnswer: mistake.studentAnswer,
        correctAnswer: mistake.correctAnswer,
        errorReason: mistake.errorReason,
        questionCount: body.questionCount,
        textbookContext,
        provider: body.provider,
        model: body.model,
        apiKey: body.apiKey,
        baseUrl: body.baseUrl,
        locale: body.locale === "en" ? "en" : "zh-CN",
      });

      const session = await studentHub.savePracticeSession(auth.user, {
        mistakeId: mistake.id,
        subject: mistake.subject,
        knowledgePoint: mistake.knowledgePoint,
        title: generated.title,
        questions: generated.questions,
        aiProvider: generated.provider,
        aiModel: generated.model,
      });

      return c.json(
        {
          session,
          provider: generated.provider,
          model: generated.model,
          usedFallback: generated.usedFallback,
        },
        201,
      );
    } catch (error) {
      if (error instanceof WorkbenchError || error instanceof AuthServiceError) {
        const err = handleAuthError(error);
        return c.json(err.body, err.status);
      }
      const rawMessage = error instanceof Error ? error.message : "Practice generation failed";
      return c.json(
        { error: { code: "AI_ERROR", message: sanitizeSecret(rawMessage, body.apiKey) } },
        502,
      );
    }
  });

  app.get("/api/student/practice", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    const studentHub = new StudentLearningHubService(c.env.DB);
    try {
      const sessions = await studentHub.listPracticeSessions(
        auth.user,
        c.req.query("mistakeId") || undefined,
      );
      return c.json({ sessions });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/student/practice/:sessionId/submit", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    let body: {
      answers?: Array<{ questionId: string; answer: string }>;
      provider?: AIChatRequest["provider"];
      model?: string;
      apiKey?: string;
      baseUrl?: string;
      locale?: Locale;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const studentHub = new StudentLearningHubService(c.env.DB);
    const registry = createAIRegistry(c.env);
    try {
      const result = await studentHub.submitPracticeSession(
        auth.user,
        c.req.param("sessionId"),
        body.answers ?? [],
        {
          registry,
          provider: body.provider,
          model: body.model,
          apiKey: body.apiKey,
          baseUrl: body.baseUrl,
          locale: body.locale === "en" ? "en" : "zh-CN",
        },
      );
      return c.json(result);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  // Socratic AI Tutor (D1 Persisted)
  app.get("/api/student/tutor/sessions", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    const studentHub = new StudentLearningHubService(c.env.DB);
    try {
      const sessions = await studentHub.listTutorSessions(auth.user);
      return c.json({ sessions });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/student/tutor/sessions", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    let body: Parameters<StudentLearningHubService["createTutorSession"]>[1] = {};
    try {
      const text = await c.req.text();
      if (text.trim()) {
        body = JSON.parse(text);
      }
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const studentHub = new StudentLearningHubService(c.env.DB);
    try {
      const detail = await studentHub.createTutorSession(auth.user, body);
      return c.json(detail, 201);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/student/tutor/sessions/:id", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    const studentHub = new StudentLearningHubService(c.env.DB);
    try {
      const detail = await studentHub.getTutorSessionDetail(auth.user, c.req.param("id"));
      return c.json(detail);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/student/tutor/sessions/:id/messages", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    let body: {
      content?: string;
      requestHint?: boolean;
      stream?: boolean;
      provider?: AIChatRequest["provider"];
      model?: string;
      apiKey?: string;
      baseUrl?: string;
      locale?: Locale;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const content = body.content?.trim();
    if (!content) {
      return c.json(
        { error: { code: "VALIDATION_ERROR", message: "Message content is required" } },
        400,
      );
    }
    if (body.provider && !isValidProviderId(body.provider)) {
      return c.json(
        { error: { code: "INVALID_PROVIDER", message: `Unsupported provider: ${body.provider}` } },
        400,
      );
    }

    const sessionId = c.req.param("id");
    const studentHub = new StudentLearningHubService(c.env.DB);
    try {
      const detail = await studentHub.getTutorSessionDetail(auth.user, sessionId);
      const contextSummary = await studentHub.getTutorSessionContextSummary(
        auth.user,
        detail.session,
      );
      const previousAssistantTurns = detail.messages.filter((m) => m.role === "assistant").length;
      const hintLevel = body.requestHint ? previousAssistantTurns + 1 : 0;

      const registry = createAIRegistry(c.env);
      const shouldStream = wantsSSEStream(c.req.header("accept"), body.stream);
      const tutorCtx = {
        subject: detail.session.subject,
        contextSummary,
        history: detail.messages.map((m) => ({ role: m.role, content: m.content })),
        studentMessage: content,
        hintLevel: Math.max(1, hintLevel),
        requestHint: Boolean(body.requestHint),
        provider: body.provider,
        model: body.model,
        apiKey: body.apiKey,
        baseUrl: body.baseUrl,
        locale: body.locale === "en" ? ("en" as Locale) : detail.session.locale,
      };

      if (shouldStream) {
        return createSSEResponse(async (send) => {
          try {
            const aiResult = await generateSocraticTutorReplyStream(
              registry,
              tutorCtx,
              (delta) => {
                send("delta", { delta });
              },
            );

            const saved = await studentHub.appendTutorMessages(auth.user, sessionId, {
              userContent: content,
              assistantContent: aiResult.reply,
              hintLevel,
              aiProvider: aiResult.provider,
              aiModel: aiResult.model,
            });

            send("done", {
              ...saved,
              provider: aiResult.provider,
              model: aiResult.model,
              usedFallback: aiResult.usedFallback,
            });
          } catch (error) {
            const rawMessage =
              error instanceof Error ? error.message : "Socratic tutor request failed";
            send("error", {
              error: { code: "AI_ERROR", message: sanitizeSecret(rawMessage, body.apiKey) },
            });
          }
        });
      }

      const aiResult = await generateSocraticTutorReply(registry, tutorCtx);

      const saved = await studentHub.appendTutorMessages(auth.user, sessionId, {
        userContent: content,
        assistantContent: aiResult.reply,
        hintLevel,
        aiProvider: aiResult.provider,
        aiModel: aiResult.model,
      });

      return c.json(
        {
          ...saved,
          provider: aiResult.provider,
          model: aiResult.model,
          usedFallback: aiResult.usedFallback,
        },
        201,
      );
    } catch (error) {
      if (error instanceof WorkbenchError || error instanceof AuthServiceError) {
        const err = handleAuthError(error);
        return c.json(err.body, err.status);
      }
      const rawMessage = error instanceof Error ? error.message : "Socratic tutor request failed";
      return c.json(
        { error: { code: "AI_ERROR", message: sanitizeSecret(rawMessage, body.apiKey) } },
        502,
      );
    }
  });

  app.delete("/api/student/tutor/sessions/:id", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    const studentHub = new StudentLearningHubService(c.env.DB);
    try {
      await studentHub.deleteTutorSession(auth.user, c.req.param("id"));
      return c.json({ deleted: true });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  // Learning Progress & Mastery Dashboard
  app.get("/api/student/progress", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    const studentHub = new StudentLearningHubService(c.env.DB);
    try {
      const progress = await studentHub.getStudentProgress(auth.user);
      return c.json(progress);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  // -------------------- Phase 4: Parent Companion & Home-School Communication Hub --------------------

  app.get("/api/parent/children/:studentId/hub", async (c) => {
    const auth = await requireAuthUser(c, ["parent"]);
    if ("response" in auth) return auth.response;

    const studentId = c.req.param("studentId");
    const parentHub = new ParentCompanionHubService(c.env.DB);
    try {
      const hub = await parentHub.getChildHub(auth.user, studentId);
      return c.json(hub);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/parent/children/:studentId/reports", async (c) => {
    const auth = await requireAuthUser(c, ["parent"]);
    if ("response" in auth) return auth.response;

    const studentId = c.req.param("studentId");
    const parentHub = new ParentCompanionHubService(c.env.DB);
    try {
      const reports = await parentHub.listWeeklyReports(auth.user, studentId);
      return c.json({ reports });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/parent/children/:studentId/reports/:reportId", async (c) => {
    const auth = await requireAuthUser(c, ["parent"]);
    if ("response" in auth) return auth.response;

    const studentId = c.req.param("studentId");
    const reportId = c.req.param("reportId");
    const parentHub = new ParentCompanionHubService(c.env.DB);
    try {
      const report = await parentHub.getWeeklyReport(auth.user, studentId, reportId);
      return c.json({ report });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/parent/children/:studentId/reports/generate", async (c) => {
    const auth = await requireAuthUser(c, ["parent"]);
    if ("response" in auth) return auth.response;

    let body: {
      provider?: string;
      model?: string;
      apiKey?: string;
      baseUrl?: string;
      locale?: Locale;
      weekStart?: string;
      weekEnd?: string;
    } = {};
    try {
      const text = await c.req.text();
      if (text.trim()) {
        body = JSON.parse(text) as typeof body;
      }
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    if (body.provider && !isValidProviderId(body.provider)) {
      return c.json(
        { error: { code: "INVALID_PROVIDER", message: `Unsupported provider: ${body.provider}` } },
        400,
      );
    }

    const studentId = c.req.param("studentId");
    const locale: Locale = body.locale === "en" ? "en" : "zh-CN";
    const parentHub = new ParentCompanionHubService(c.env.DB);
    const registry = createAIRegistry(c.env);

    try {
      const { schoolId, context } = await parentHub.buildWeeklyReportAIContext(
        auth.user,
        studentId,
        body.weekStart,
        body.weekEnd,
      );
      const aiResult = await generateParentWeeklyReport(registry, {
        ...context,
        provider: body.provider as Parameters<typeof generateParentWeeklyReport>[1]["provider"],
        model: body.model,
        apiKey: body.apiKey,
        baseUrl: body.baseUrl,
        locale,
      });

      const report = await parentHub.saveWeeklyReport({
        schoolId,
        studentId,
        parentId: auth.user.id,
        locale,
        weekStart: context.weekStart,
        weekEnd: context.weekEnd,
        metrics: context.metrics,
        aiResult,
      });

      return c.json({ report }, 201);
    } catch (error) {
      if (error instanceof WorkbenchError || error instanceof AuthServiceError) {
        const err = handleAuthError(error);
        return c.json(err.body, err.status);
      }
      const rawMessage = error instanceof Error ? error.message : "Weekly report generation failed";
      return c.json(
        { error: { code: "AI_ERROR", message: sanitizeSecret(rawMessage, body.apiKey) } },
        502,
      );
    }
  });

  app.get("/api/parent/unread-summary", async (c) => {
    const auth = await requireAuthUser(c, ["parent", "admin"]);
    if ("response" in auth) return auth.response;

    const parentHub = new ParentCompanionHubService(c.env.DB);
    try {
      const summary = await parentHub.getUnreadSummaryForParent(auth.user);
      return c.json(summary);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/parent/children/:studentId/threads", async (c) => {
    const auth = await requireAuthUser(c, ["parent"]);
    if ("response" in auth) return auth.response;

    const studentId = c.req.param("studentId");
    const parentHub = new ParentCompanionHubService(c.env.DB);
    try {
      const threads = await parentHub.listParentThreads(auth.user, studentId);
      return c.json(threads);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/parent/children/:studentId/threads/:teacherId/messages", async (c) => {
    const auth = await requireAuthUser(c, ["parent"]);
    if ("response" in auth) return auth.response;

    const studentId = c.req.param("studentId");
    const teacherId = c.req.param("teacherId");
    const parentHub = new ParentCompanionHubService(c.env.DB);
    try {
      const result = await parentHub.getParentThreadMessages(auth.user, studentId, teacherId);
      return c.json(result);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  // -------------------- Parent Student Leave Requests --------------------

  app.get("/api/parent/children/:studentId/leave-requests", async (c) => {
    const auth = await requireAuthUser(c, ["parent"]);
    if ("response" in auth) return auth.response;

    const parentHub = new ParentCompanionHubService(c.env.DB);
    try {
      const leaveRequests = await parentHub.listParentLeaveRequests(
        auth.user,
        c.req.param("studentId"),
      );
      return c.json({ leaveRequests });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/parent/children/:studentId/leave-requests", async (c) => {
    const auth = await requireAuthUser(c, ["parent"]);
    if ("response" in auth) return auth.response;

    let body: {
      classId?: string;
      leaveType?: "sick" | "personal";
      startDate?: string;
      endDate?: string;
      reason?: string;
      attachmentKey?: string | null;
      attachmentName?: string | null;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const parentHub = new ParentCompanionHubService(c.env.DB);
    try {
      const leaveRequest = await parentHub.createParentLeaveRequest(
        auth.user,
        c.req.param("studentId"),
        {
          classId: body.classId,
          leaveType: body.leaveType as "sick" | "personal",
          startDate: body.startDate ?? "",
          endDate: body.endDate ?? "",
          reason: body.reason ?? "",
          attachmentKey: body.attachmentKey ?? null,
          attachmentName: body.attachmentName ?? null,
        },
      );

      // Non-blocking notification to class homeroom / subject teachers
      if (c.env.DB) {
        try {
          const teacherIds = new Set<string>();
          const cls = await c.env.DB
            .prepare("SELECT homeroom_teacher_id FROM grades_classes WHERE id = ? LIMIT 1")
            .bind(leaveRequest.classId)
            .first<{ homeroom_teacher_id: string | null }>();
          if (cls?.homeroom_teacher_id) teacherIds.add(cls.homeroom_teacher_id);

          const courses = await c.env.DB
            .prepare("SELECT DISTINCT teacher_user_id FROM subjects_courses WHERE class_id = ?")
            .bind(leaveRequest.classId)
            .all<{ teacher_user_id: string }>();
          for (const row of courses.results ?? []) {
            teacherIds.add(row.teacher_user_id);
          }

          const notifSvc = new NotificationService(c.env.DB);
          await notifSvc.dispatchSafely(
            Array.from(teacherIds).map((tid) => ({
              schoolId: auth.user.schoolId,
              userId: tid,
              role: "teacher",
              category: "attendance",
              severity: "info",
              title: `新请假申请：${leaveRequest.studentName ?? ""}`,
              body: `${leaveRequest.startDate} 至 ${leaveRequest.endDate}（${leaveRequest.leaveType === "sick" ? "病假" : "事假"}）：${leaveRequest.reason.slice(0, 100)}`,
              targetView: "attendance",
              targetEntityId: leaveRequest.id,
            })),
          );
        } catch (err) {
          console.error("[Notifications] leave create hook failed:", err);
        }
      }

      return c.json({ leaveRequest }, 201);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.patch("/api/parent/children/:studentId/leave-requests/:requestId/cancel", async (c) => {
    const auth = await requireAuthUser(c, ["parent"]);
    if ("response" in auth) return auth.response;

    const parentHub = new ParentCompanionHubService(c.env.DB);
    try {
      const leaveRequest = await parentHub.cancelParentLeaveRequest(
        auth.user,
        c.req.param("studentId"),
        c.req.param("requestId"),
      );
      return c.json({ leaveRequest });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/parent/children/:studentId/threads/:teacherId/messages", async (c) => {
    const auth = await requireAuthUser(c, ["parent"]);
    if ("response" in auth) return auth.response;

    let body: {
      subject?: string;
      body?: string;
      classId?: string | null;
      attachmentKey?: string | null;
      attachmentName?: string | null;
      attachmentMime?: string | null;
      attachmentSize?: number | null;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const studentId = c.req.param("studentId");
    const teacherId = c.req.param("teacherId");
    const parentHub = new ParentCompanionHubService(c.env.DB);
    try {
      const message = await parentHub.sendParentThreadMessage(auth.user, studentId, teacherId, {
        subject: body.subject,
        body: body.body ?? "",
        classId: body.classId,
        attachmentKey: body.attachmentKey ?? null,
        attachmentName: body.attachmentName ?? null,
        attachmentMime: body.attachmentMime ?? null,
        attachmentSize: body.attachmentSize ?? null,
      });

      if (c.env.DB) {
        const notifSvc = new NotificationService(c.env.DB);
        await notifSvc.dispatchSafely([
          {
            schoolId: auth.user.schoolId,
            userId: teacherId,
            role: "teacher",
            category: "message",
            severity: "info",
            title: `新家校私信：${auth.user.displayName}`,
            body: message.body ? message.body.slice(0, 120) : `[附件] ${message.attachmentName ?? ""}`,
            targetView: "messages",
            targetEntityId: message.id,
          },
        ]);
      }

      return c.json({ message }, 201);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  // Teacher side of Two-Way Home-School Messaging
  app.get("/api/teacher/messages/threads", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    const classId = c.req.query("classId") || undefined;
    const parentHub = new ParentCompanionHubService(c.env.DB);
    try {
      const result = await parentHub.listTeacherThreads(auth.user, classId);
      return c.json(result);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/teacher/messages/threads/:studentId/:parentId", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    const studentId = c.req.param("studentId");
    const parentId = c.req.param("parentId");
    const parentHub = new ParentCompanionHubService(c.env.DB);
    try {
      const result = await parentHub.getTeacherThreadMessages(auth.user, studentId, parentId);
      return c.json(result);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/teacher/messages/threads/:studentId/:parentId", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: {
      subject?: string;
      body?: string;
      classId?: string | null;
      attachmentKey?: string | null;
      attachmentName?: string | null;
      attachmentMime?: string | null;
      attachmentSize?: number | null;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const studentId = c.req.param("studentId");
    const parentId = c.req.param("parentId");
    const parentHub = new ParentCompanionHubService(c.env.DB);
    try {
      const message = await parentHub.sendTeacherThreadMessage(auth.user, studentId, parentId, {
        subject: body.subject,
        body: body.body ?? "",
        classId: body.classId,
        attachmentKey: body.attachmentKey ?? null,
        attachmentName: body.attachmentName ?? null,
        attachmentMime: body.attachmentMime ?? null,
        attachmentSize: body.attachmentSize ?? null,
      });

      if (c.env.DB) {
        const notifSvc = new NotificationService(c.env.DB);
        await notifSvc.dispatchSafely([
          {
            schoolId: auth.user.schoolId,
            userId: parentId,
            role: "parent",
            category: "message",
            severity: "info",
            title: `教师私信：${auth.user.displayName}`,
            body: message.body ? message.body.slice(0, 120) : `[附件] ${message.attachmentName ?? ""}`,
            targetView: "communication",
            targetEntityId: message.id,
            childStudentId: studentId,
          },
        ]);
      }

      return c.json({ message }, 201);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.delete("/api/messages/:messageId/recall", async (c) => {
    const auth = await requireAuthUser(c, ["parent", "teacher", "admin"]);
    if ("response" in auth) return auth.response;

    const parentHub = new ParentCompanionHubService(c.env.DB);
    try {
      const result = await parentHub.recallMessage(auth.user, c.req.param("messageId"));
      return c.json(result);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/messages/:messageId/translate", async (c) => {
    const auth = await requireAuthUser(c, ["parent", "teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: {
      targetLocale?: Locale;
      provider?: string;
      model?: string;
      apiKey?: string;
      baseUrl?: string;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const parentHub = new ParentCompanionHubService(c.env.DB);
    try {
      const result = await parentHub.translateMessage(
        auth.user,
        c.req.param("messageId"),
        body.targetLocale as Locale,
        c.env,
        {
          provider: isValidProviderId(body.provider) ? body.provider : undefined,
          model: body.model,
          apiKey: body.apiKey,
          baseUrl: body.baseUrl,
        },
      );
      return c.json(result);
    } catch (error) {
      if (error instanceof WorkbenchError || error instanceof AuthServiceError) {
        const err = handleAuthError(error);
        return c.json(err.body, err.status);
      }
      const rawMessage = error instanceof Error ? error.message : "Translation failed";
      return c.json(
        { error: { code: "AI_ERROR", message: sanitizeSecret(rawMessage, body.apiKey) } },
        502,
      );
    }
  });

  // -------------------- Phase 5: Built-in K12 Textbook & Regional Curriculum System --------------------

  app.get("/api/textbooks/regions", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const svc = new TextbookCurriculumService(c.env.DB);
    try {
      const regions = await svc.listRegions();
      return c.json({ regions });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/textbooks/bindings", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const svc = new TextbookCurriculumService(c.env.DB);
    try {
      const bindings = await svc.listBindings(auth.user, {
        classId: c.req.query("classId") || undefined,
        studentId: c.req.query("studentId") || undefined,
      });
      return c.json({ bindings });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/textbooks/bindings", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: {
      classId?: string;
      textbookId?: string;
      subjectCode?: string;
      note?: string;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const svc = new TextbookCurriculumService(c.env.DB);
    try {
      const binding = await svc.upsertBinding(auth.user, {
        classId: body.classId ?? "",
        textbookId: body.textbookId ?? "",
        subjectCode: body.subjectCode,
        note: body.note,
      });
      return c.json({ binding }, 201);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.delete("/api/textbooks/bindings/:id", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    const svc = new TextbookCurriculumService(c.env.DB);
    try {
      await svc.deleteBinding(auth.user, c.req.param("id"));
      return c.json({ deleted: true });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/textbooks", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const gradeParam = c.req.query("grade");
    const grade = gradeParam ? Number(gradeParam) : undefined;
    const svc = new TextbookCurriculumService(c.env.DB);
    try {
      const region = c.req.query("region") || undefined;
      const stage = c.req.query("stage") || undefined;
      const q = c.req.query("q") || undefined;
      const [textbooks, facets] = await Promise.all([
        svc.listTextbooks({
          region,
          stage,
          schoolSystem: c.req.query("school_system") || c.req.query("schoolSystem") || undefined,
          grade: grade && Number.isFinite(grade) ? grade : undefined,
          semester: c.req.query("semester") || undefined,
          subject: c.req.query("subject") || undefined,
          publisher: c.req.query("publisher") || undefined,
          q,
        }),
        svc.getTextbookFacets({ region, stage, q }),
      ]);
      return c.json({ textbooks, facets });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/textbooks/:id", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const svc = new TextbookCurriculumService(c.env.DB);
    try {
      const detail = await svc.getTextbookDetail(c.req.param("id"));
      return c.json(detail);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  // Loop 8: Student Textbook Progress, Bookmarks & Direct Knowledge-Point Practice
  app.get("/api/student/textbooks/:id/progress", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    const svc = new TextbookCurriculumService(c.env.DB);
    try {
      const progress = await svc.getStudentTextbookProgress(auth.user, c.req.param("id"));
      return c.json(progress);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.put("/api/student/textbooks/:textbookId/chapters/:chapterId/progress", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    let body: {
      status?: ChapterProgressStatus;
      isBookmarked?: boolean;
      notes?: string;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const svc = new TextbookCurriculumService(c.env.DB);
    try {
      const progress = await svc.upsertStudentChapterProgress(
        auth.user,
        c.req.param("textbookId"),
        c.req.param("chapterId"),
        body,
      );
      return c.json({ progress });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/student/textbooks/:textbookId/chapters/:chapterId/practice", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    let body: {
      knowledgePoint?: string;
      questionCount?: number;
      provider?: AIChatRequest["provider"];
      model?: string;
      apiKey?: string;
      baseUrl?: string;
      locale?: Locale;
    } = {};
    try {
      const text = await c.req.text();
      if (text.trim()) {
        body = JSON.parse(text);
      }
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    if (body.provider && !isValidProviderId(body.provider)) {
      return c.json(
        { error: { code: "INVALID_PROVIDER", message: `Unsupported provider: ${body.provider}` } },
        400,
      );
    }

    const textbookId = c.req.param("textbookId");
    const chapterId = c.req.param("chapterId");
    const textbookSvc = new TextbookCurriculumService(c.env.DB);
    const studentHub = new StudentLearningHubService(c.env.DB);
    try {
      const textbookContext = await textbookSvc.getTextbookChapterContext(textbookId, chapterId);
      if (!textbookContext) {
        return c.json(
          { error: { code: "NOT_FOUND", message: "Textbook or chapter not found" } },
          404,
        );
      }
      const keyPoints = textbookContext.keyPoints ?? [];
      const kp =
        body.knowledgePoint?.trim() ||
        keyPoints[0] ||
        textbookContext.chapterTitleZh ||
        textbookContext.titleZh;
      const subject = textbookContext.subjectZh || textbookContext.subjectCode || "数学";
      const registry = createAIRegistry(c.env);
      const generated = await generateTargetedPracticeQuestions(registry, {
        subject,
        knowledgePoint: kp,
        questionText: `${textbookContext.titleZh} · ${textbookContext.chapterTitleZh || ""} 同步巩固：${kp}`,
        studentAnswer: "",
        correctAnswer: keyPoints.join("；") || kp,
        errorReason: "章节知识点同步练习",
        questionCount: Math.min(5, Math.max(3, Number(body.questionCount) || 3)),
        textbookContext,
        provider: body.provider,
        model: body.model,
        apiKey: body.apiKey,
        baseUrl: body.baseUrl,
        locale: body.locale === "en" ? "en" : "zh-CN",
      });

      const session = await studentHub.savePracticeSession(auth.user, {
        mistakeId: null,
        textbookId,
        chapterId,
        subject,
        knowledgePoint: kp,
        title: generated.title || `${kp} 同步专项练习`,
        questions: generated.questions,
        aiProvider: generated.provider,
        aiModel: generated.model,
      });

      return c.json(
        {
          session,
          provider: generated.provider,
          model: generated.model,
          usedFallback: generated.usedFallback,
        },
        201,
      );
    } catch (error) {
      if (error instanceof WorkbenchError || error instanceof AuthServiceError) {
        const err = handleAuthError(error);
        return c.json(err.body, err.status);
      }
      const rawMessage = error instanceof Error ? error.message : "Chapter practice generation failed";
      return c.json(
        { error: { code: "AI_ERROR", message: sanitizeSecret(rawMessage, body.apiKey) } },
        502,
      );
    }
  });

  // -------------------- Loop 8: Knowledge Graph DAG + BKT & License-Gated OER Bank --------------------

  app.get("/api/student/knowledge-graph", async (c) => {
    const auth = await requireAuthUser(c, ["student"]);
    if ("response" in auth) return auth.response;

    const svc = new KnowledgeOerService(c.env.DB);
    try {
      const graph = await svc.getStudentKnowledgeGraph(
        auth.user,
        c.req.query("subject") || undefined,
      );
      return c.json(graph);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/knowledge-graph/edges", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: {
      sourceNodeId?: string;
      targetNodeId?: string;
      relationType?: "prerequisite" | "related" | "extends";
      weight?: number;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const svc = new KnowledgeOerService(c.env.DB);
    try {
      const edge = await svc.createKnowledgeEdge(auth.user, {
        sourceNodeId: body.sourceNodeId ?? "",
        targetNodeId: body.targetNodeId ?? "",
        relationType: body.relationType === "related" ? "related" : "prerequisite",
        weight: body.weight,
      });
      return c.json({ edge }, 201);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/oer/sources", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const svc = new KnowledgeOerService(c.env.DB);
    try {
      const sources = await svc.listOerSources();
      return c.json({ sources });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/oer/import", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: Parameters<KnowledgeOerService["importOerSource"]>[1];
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const svc = new KnowledgeOerService(c.env.DB);
    try {
      const result = await svc.importOerSource(auth.user, body);
      return c.json(result, 201);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/oer/questions", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const svc = new KnowledgeOerService(c.env.DB);
    try {
      const questions = await svc.listOerQuestions({
        subjectCode: c.req.query("subjectCode") || c.req.query("subject") || undefined,
        difficulty: c.req.query("difficulty") || undefined,
        knowledgeNodeId: c.req.query("knowledgeNodeId") || undefined,
      });
      return c.json({ questions });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  // -------------------- R2 Object Storage (Authenticated) --------------------

  app.get("/api/storage/objects", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const prefix = c.req.query("prefix") || "schools/sch_triedu_01/";
    const storage = new R2StorageService(c.env.STORAGE);
    const objects = await storage.list(prefix);
    return c.json({ objects });
  });

  const ALLOWED_MULTIPART_MIME_TYPES = new Set([
    "application/pdf",
    "application/vnd.ms-powerpoint",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "text/markdown",
    "text/plain",
    "image/png",
    "image/jpeg",
    "image/webp",
  ]);

  const SAFE_INLINE_MIME_TYPES = new Set([
    "image/png",
    "image/jpeg",
    "image/webp",
    "application/pdf",
    "text/plain",
  ]);

  app.post("/api/storage/upload", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const reqContentType = (c.req.header("content-type") || "").toLowerCase();
    const storage = new R2StorageService(c.env.STORAGE);

    if (reqContentType.includes("multipart/form-data")) {
      let formData: FormData;
      try {
        formData = await c.req.formData();
      } catch {
        return c.json(
          { error: { code: "INVALID_FORM_DATA", message: "Invalid multipart form data" } },
          400,
        );
      }

      const rawCategory = String(formData.get("category") ?? "lesson-materials");
      const category = VALID_CATEGORIES.includes(rawCategory as StorageCategory)
        ? (rawCategory as StorageCategory)
        : "lesson-materials";

      if (
        (category === "lesson-materials" || category === "textbook-docs") &&
        auth.user.role !== "teacher" &&
        auth.user.role !== "admin"
      ) {
        return c.json(
          { error: { code: "FORBIDDEN", message: `Only teachers can upload ${category}` } },
          403,
        );
      }

      if (
        (category === "leave-attachments" || category === "messages") &&
        auth.user.role !== "parent" &&
        auth.user.role !== "teacher" &&
        auth.user.role !== "admin"
      ) {
        return c.json(
          { error: { code: "FORBIDDEN", message: `Not authorized to upload to ${category}` } },
          403,
        );
      }

      const fileEntry = formData.get("file");
      if (!fileEntry || typeof fileEntry === "string") {
        return c.json(
          { error: { code: "VALIDATION_ERROR", message: "file field is required" } },
          400,
        );
      }

      const file = fileEntry as File;
      const mimeType = (file.type || "application/octet-stream").split(";")[0].trim().toLowerCase();
      const lowerName = (file.name || "").toLowerCase();
      const isAllowedExt =
        lowerName.endsWith(".md") ||
        lowerName.endsWith(".txt") ||
        lowerName.endsWith(".pdf") ||
        lowerName.endsWith(".ppt") ||
        lowerName.endsWith(".pptx") ||
        lowerName.endsWith(".doc") ||
        lowerName.endsWith(".docx") ||
        lowerName.endsWith(".png") ||
        lowerName.endsWith(".jpg") ||
        lowerName.endsWith(".jpeg") ||
        lowerName.endsWith(".webp");

      const IMAGE_ONLY_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
      const LEAVE_ATTACHMENT_MIME_TYPES = new Set([
        "image/png",
        "image/jpeg",
        "image/webp",
        "application/pdf",
      ]);
      if (category === "mistake-photos" && !IMAGE_ONLY_MIME_TYPES.has(mimeType)) {
        return c.json(
          {
            error: {
              code: "UNSUPPORTED_MEDIA_TYPE",
              message: `mistake-photos only allows PNG, JPEG, or WebP images (got ${mimeType})`,
            },
          },
          400,
        );
      }
      if (category === "leave-attachments" && !LEAVE_ATTACHMENT_MIME_TYPES.has(mimeType)) {
        return c.json(
          {
            error: {
              code: "UNSUPPORTED_MEDIA_TYPE",
              message: `leave-attachments only allows JPEG, PNG, WebP, or PDF files (got ${mimeType})`,
            },
          },
          400,
        );
      }

      if (!ALLOWED_MULTIPART_MIME_TYPES.has(mimeType) && !(mimeType === "application/octet-stream" && isAllowedExt)) {
        return c.json(
          {
            error: {
              code: "UNSUPPORTED_MEDIA_TYPE",
              message: `Unsupported file type: ${mimeType || file.name}`,
            },
          },
          400,
        );
      }

      const scopeId =
        category === "mistake-photos" ||
        category === "leave-attachments" ||
        category === "messages"
          ? auth.user.id
          : String(formData.get("scopeId") ?? "crs_math_8a").trim() || "crs_math_8a";
      try {
        const buffer = await file.arrayBuffer();
        const object = await storage.upload({
          schoolId: auth.user.schoolId,
          category,
          scopeId,
          filename: file.name || "upload",
          contentType: mimeType === "application/octet-stream" && lowerName.endsWith(".md")
            ? "text/markdown; charset=utf-8"
            : mimeType || "application/octet-stream",
          body: buffer,
        });
        return c.json({ object }, 201);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Upload failed";
        return c.json({ error: { code: "UPLOAD_ERROR", message } }, 400);
      }
    }

    let body: {
      category?: StorageCategory;
      scopeId?: string;
      filename?: string;
      contentType?: string;
      content?: string;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const category = VALID_CATEGORIES.includes(body.category as StorageCategory)
      ? (body.category as StorageCategory)
      : "lesson-materials";

    if (
      (category === "lesson-materials" || category === "textbook-docs") &&
      auth.user.role !== "teacher" &&
      auth.user.role !== "admin"
    ) {
      return c.json(
        { error: { code: "FORBIDDEN", message: `Only teachers can upload ${category}` } },
        403,
      );
    }

    if (!body.filename?.trim() || !body.content) {
      return c.json(
        { error: { code: "VALIDATION_ERROR", message: "filename and content are required" } },
        400,
      );
    }

    try {
      const object = await storage.upload({
        schoolId: auth.user.schoolId,
        category,
        scopeId: body.scopeId || "crs_math_8a",
        filename: body.filename.trim(),
        contentType: body.contentType || "text/plain; charset=utf-8",
        body: body.content,
      });
      return c.json({ object }, 201);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Upload failed";
      return c.json({ error: { code: "UPLOAD_ERROR", message } }, 400);
    }
  });

  app.get("/api/storage/download", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const key = c.req.query("key");
    if (!key) {
      return c.json(
        { error: { code: "MISSING_KEY", message: "Query parameter 'key' is required" } },
        400,
      );
    }

    const expectedPrefix = `schools/${auth.user.schoolId}/`;
    if (key.startsWith("schools/") && !key.startsWith(expectedPrefix) && auth.user.role !== "admin") {
      return c.json(
        { error: { code: "FORBIDDEN", message: "Not authorized to access this object" } },
        403,
      );
    }

    // Strict per-student ownership isolation for mistake-photos
    if (key.includes("/mistake-photos/") && auth.user.role !== "admin") {
      const ownMistakePrefix = `schools/${auth.user.schoolId}/mistake-photos/${auth.user.id}/`;
      if (!key.startsWith(ownMistakePrefix)) {
        return c.json(
          {
            error: {
              code: "FORBIDDEN",
              message: "Not authorized to access another student's mistake photo",
            },
          },
          403,
        );
      }
    }

    // Strict ownership & class-teacher isolation for leave-attachments
    if (key.includes("/leave-attachments/") && auth.user.role !== "admin") {
      const ownPrefix = `schools/${auth.user.schoolId}/leave-attachments/${auth.user.id}/`;
      let authorized = false;
      if (c.env.DB) {
        const leaveRow = await c.env.DB
          .prepare("SELECT parent_id, class_id FROM leave_requests WHERE attachment_key = ? LIMIT 1")
          .bind(key)
          .first<{ parent_id: string; class_id: string }>();
        if (leaveRow) {
          if (leaveRow.parent_id === auth.user.id) {
            authorized = true;
          } else if (auth.user.role === "teacher") {
            const authService = new AuthService(c.env.DB);
            authorized = await authService.isTeacherOfClass(auth.user, leaveRow.class_id);
          }
        } else if (key.startsWith(ownPrefix)) {
          // Pre-submission preview by the uploader
          authorized = true;
        }
      } else if (key.startsWith(ownPrefix)) {
        authorized = true;
      }

      if (!authorized) {
        return c.json(
          {
            error: {
              code: "FORBIDDEN",
              message: "Not authorized to access this leave attachment",
            },
          },
          403,
        );
      }
    }

    // Strict participant isolation & recalled-message block for messages attachments
    if (key.includes("/messages/")) {
      const ownPrefix = `schools/${auth.user.schoolId}/messages/${auth.user.id}/`;
      let authorized = false;
      if (c.env.DB) {
        const msgRow = await c.env.DB
          .prepare(
            "SELECT sender_user_id, recipient_user_id, recalled_at FROM home_school_messages WHERE attachment_key = ? LIMIT 1",
          )
          .bind(key)
          .first<{
            sender_user_id: string;
            recipient_user_id: string;
            recalled_at: string | null;
          }>();

        if (msgRow) {
          if (msgRow.recalled_at) {
            return c.json(
              {
                error: {
                  code: "MESSAGE_RECALLED",
                  message: "Attachment is unavailable because the message was recalled",
                },
              },
              410,
            );
          }
          if (
            auth.user.role === "admin" ||
            msgRow.sender_user_id === auth.user.id ||
            msgRow.recipient_user_id === auth.user.id
          ) {
            authorized = true;
          }
        } else if (auth.user.role === "admin" || key.startsWith(ownPrefix)) {
          authorized = true;
        }
      } else if (auth.user.role === "admin" || key.startsWith(ownPrefix)) {
        authorized = true;
      }

      if (!authorized) {
        return c.json(
          {
            error: {
              code: "FORBIDDEN",
              message: "Not authorized to access this message attachment",
            },
          },
          403,
        );
      }
    }

    // Strict school/class/role isolation for BYOD textbook-docs
    if (key.includes("/textbook-docs/")) {
      const docLib = new DocumentLibraryService(c.env.DB, c.env.STORAGE);
      const allowed = await docLib.canUserAccessR2Key(auth.user, key);
      if (!allowed) {
        return c.json(
          {
            error: {
              code: "FORBIDDEN",
              message: "Not authorized to access this textbook document",
            },
          },
          403,
        );
      }
    }

    const storage = new R2StorageService(c.env.STORAGE);
    const file = await storage.get(key);
    if (!file) {
      return c.json({ error: { code: "NOT_FOUND", message: "Object not found" } }, 404);
    }

    const requestedDisposition = c.req.query("disposition");
    const baseMime = file.contentType.split(";")[0].trim().toLowerCase();
    const isInline = requestedDisposition === "inline" && SAFE_INLINE_MIME_TYPES.has(baseMime);
    const disposition = isInline ? "inline" : "attachment";

    return new Response(file.body.slice(), {
      headers: {
        "Content-Type": file.contentType,
        "Content-Disposition": `${disposition}; filename="${file.filename}"`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  });

  // -------------------- Loop 10: BYOD Textbook Documents, Courseware Parsing & Annotations --------------------

  app.get("/api/documents", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const textbookId = c.req.query("textbookId") || undefined;
    const chapterId = c.req.query("chapterId") || undefined;
    const rawSource = c.req.query("sourceType");
    const sourceType =
      rawSource === "textbook" || rawSource === "courseware" ? rawSource : undefined;
    const rawKeys = c.req.query("r2Keys");
    const r2Keys = rawKeys
      ? rawKeys
          .split(",")
          .map((k) => k.trim())
          .filter(Boolean)
      : undefined;

    const docLib = new DocumentLibraryService(c.env.DB, c.env.STORAGE);
    try {
      const documents = await docLib.listDocuments(auth.user, {
        textbookId,
        chapterId,
        sourceType,
        r2Keys,
      });
      return c.json({ documents });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/documents/parse", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: Parameters<DocumentLibraryService["registerAndParseDocument"]>[1];
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const docLib = new DocumentLibraryService(c.env.DB, c.env.STORAGE);
    try {
      const origin = new URL(c.req.url).origin;
      const detail = await docLib.registerAndParseDocument(auth.user, body, {
        cMapUrl: `${origin}/pdfjs/cmaps/`,
      });
      return c.json(detail, 201);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/documents/reparse", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: { r2Key?: string; filename?: string; mimeType?: string; textbookId?: string; chapterId?: string; classId?: string };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    if (!body.r2Key?.trim()) {
      return c.json(
        { error: { code: "VALIDATION_ERROR", message: "r2Key is required" } },
        400,
      );
    }

    const storage = new R2StorageService(c.env.STORAGE);
    const stored = await storage.get(body.r2Key.trim());
    const docLib = new DocumentLibraryService(c.env.DB, c.env.STORAGE);
    try {
      const origin = new URL(c.req.url).origin;
      const detail = await docLib.registerAndParseDocument(
        auth.user,
        {
          r2Key: body.r2Key.trim(),
          filename: body.filename || stored?.filename || body.r2Key.split("/").pop() || "document",
          mimeType: body.mimeType || stored?.contentType || "application/octet-stream",
          fileSize: stored?.body.byteLength,
          sourceType: body.r2Key.includes("/textbook-docs/") ? "textbook" : "courseware",
          textbookId: body.textbookId ?? null,
          chapterId: body.chapterId ?? null,
          classId: body.classId ?? null,
        },
        { cMapUrl: `${origin}/pdfjs/cmaps/` },
      );
      return c.json(detail);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.get("/api/documents/:id", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const docLib = new DocumentLibraryService(c.env.DB, c.env.STORAGE);
    try {
      const detail = await docLib.getDocumentDetail(auth.user, c.req.param("id"));
      return c.json(detail);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.delete("/api/documents/:id", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    const docLib = new DocumentLibraryService(c.env.DB, c.env.STORAGE);
    try {
      await docLib.deleteDocument(auth.user, c.req.param("id"));
      return c.json({ deleted: true });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/documents/:id/ocr-page", async (c) => {
    const auth = await requireAuthUser(c, ["teacher", "admin"]);
    if ("response" in auth) return auth.response;

    let body: {
      pageNumber?: number;
      imageDataUrl?: string;
      extractedText?: string;
      provider?: string;
      model?: string;
      apiKey?: string;
      baseUrl?: string;
      locale?: Locale;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const pageNumber = Math.max(1, Math.floor(Number(body.pageNumber) || 1));
    let ocrText = (body.extractedText || "").trim();

    if (!ocrText && body.imageDataUrl) {
      // Invoke Vision / AI registry to recognize scanned page image
      const registry = createAIRegistry(c.env);
      const locale: Locale = body.locale === "en" ? "en" : "zh-CN";
      try {
        const aiRes = await registry.chat({
          provider: body.provider && isValidProviderId(body.provider) ? body.provider : undefined,
          model: body.model,
          apiKey: body.apiKey,
          baseUrl: body.baseUrl,
          role: "teacher",
          locale,
          allowFallback: true,
          messages: [
            {
              role: "system",
              content:
                locale === "en"
                  ? "You are a K12 document OCR assistant. Transcribe the scanned textbook/courseware page into clean structured Markdown text with LaTeX formulas where applicable."
                  : "你是 K12 教材讲义视觉识别助手。请将扫描页中的标题、正文、公式（用 LaTeX 表示）和例题整理为清晰的结构化 Markdown 文本。",
            },
            {
              role: "user",
              content: `请识别扫描课件第 ${pageNumber} 页内容（已上传压缩图像 ${Math.round(body.imageDataUrl.length / 1024)} KB）。`,
            },
          ],
        });
        ocrText = aiRes.reply.trim();
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Vision OCR failed";
        return c.json(
          { error: { code: "AI_ERROR", message: sanitizeSecret(msg, body.apiKey) } },
          502,
        );
      }
    }

    if (!ocrText) {
      return c.json(
        { error: { code: "VALIDATION_ERROR", message: "imageDataUrl or extractedText is required" } },
        400,
      );
    }

    const docLib = new DocumentLibraryService(c.env.DB, c.env.STORAGE);
    try {
      const detail = await docLib.saveOcrPageText(auth.user, c.req.param("id"), pageNumber, ocrText);
      return c.json(detail);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.post("/api/documents/:id/annotations", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    let body: Parameters<DocumentLibraryService["createAnnotation"]>[2];
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        400,
      );
    }

    const docLib = new DocumentLibraryService(c.env.DB, c.env.STORAGE);
    try {
      const annotation = await docLib.createAnnotation(auth.user, c.req.param("id"), body);
      return c.json({ annotation }, 201);
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  app.delete("/api/documents/:id/annotations/:annotationId", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const docLib = new DocumentLibraryService(c.env.DB, c.env.STORAGE);
    try {
      await docLib.deleteAnnotation(auth.user, c.req.param("id"), c.req.param("annotationId"));
      return c.json({ deleted: true });
    } catch (error) {
      const err = handleAuthError(error);
      return c.json(err.body, err.status);
    }
  });

  // Fallback to Cloudflare Workers Static Assets for frontend routes
  app.all("*", async (c) => {
    if (c.env.ASSETS) {
      return c.env.ASSETS.fetch(c.req.raw);
    }
    return c.json(
      { error: { code: "NOT_FOUND", message: "Route not found" } },
      404,
    );
  });

  return app;
}

const app = createApp();
export default app;
