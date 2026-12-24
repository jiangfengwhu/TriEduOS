import { Hono } from "hono";
import { cors } from "hono/cors";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type {
  AIChatRequest,
  AITestConnectionRequest,
  K12Stage,
  Locale,
  WorkspaceRole,
} from "../shared/types";
import { createAIRegistry, isValidProviderId } from "./ai/registry";
import { sanitizeSecret } from "./ai/types";
import {
  buildClearSessionCookie,
  buildSessionCookie,
  extractSessionToken,
  requireAuthUser,
  resolveOptionalAuthUser,
} from "./auth/middleware";
import { AuthService, AuthServiceError } from "./auth/service";
import { TriEduRepository } from "./db/repository";
import type { Env } from "./env";
import { R2StorageService, type StorageCategory } from "./storage/r2";

const VALID_WORKSPACE_ROLES: readonly WorkspaceRole[] = ["teacher", "student", "parent"];
const VALID_CATEGORIES: readonly StorageCategory[] = ["homework", "lesson-materials", "avatars"];

function handleAuthError(error: unknown): { status: ContentfulStatusCode; body: { error: { code: string; message: string } } } {
  if (error instanceof AuthServiceError) {
    return {
      status: error.status as ContentfulStatusCode,
      body: { error: { code: error.code, message: error.message } },
    };
  }
  const message = error instanceof Error ? error.message : "Internal server error";
  return {
    status: 500,
    body: { error: { code: "INTERNAL_ERROR", message } },
  };
}

export function createApp() {
  const app = new Hono<{ Bindings: Env }>();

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

    const registry = createAIRegistry(c.env);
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
        messages: body.messages,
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
    });

    return c.json({ announcement: created }, 201);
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

  // -------------------- R2 Object Storage (Authenticated) --------------------

  app.get("/api/storage/objects", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

    const prefix = c.req.query("prefix") || "schools/sch_triedu_01/";
    const storage = new R2StorageService(c.env.STORAGE);
    const objects = await storage.list(prefix);
    return c.json({ objects });
  });

  app.post("/api/storage/upload", async (c) => {
    const auth = await requireAuthUser(c);
    if ("response" in auth) return auth.response;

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

    if (category === "lesson-materials" && auth.user.role !== "teacher" && auth.user.role !== "admin") {
      return c.json(
        { error: { code: "FORBIDDEN", message: "Only teachers can upload lesson materials" } },
        403,
      );
    }

    if (!body.filename?.trim() || !body.content) {
      return c.json(
        { error: { code: "VALIDATION_ERROR", message: "filename and content are required" } },
        400,
      );
    }

    const storage = new R2StorageService(c.env.STORAGE);
    try {
      const object = await storage.upload({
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
    const storage = new R2StorageService(c.env.STORAGE);
    const file = await storage.get(key);
    if (!file) {
      return c.json({ error: { code: "NOT_FOUND", message: "Object not found" } }, 404);
    }
    return new Response(file.body.slice(), {
      headers: {
        "Content-Type": file.contentType,
        "Content-Disposition": `attachment; filename="${file.filename}"`,
      },
    });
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
