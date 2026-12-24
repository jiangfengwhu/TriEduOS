import { Hono } from "hono";
import { cors } from "hono/cors";
import type { AIChatRequest, Locale, WorkspaceRole } from "../shared/types";
import { createAIRegistry, isValidProviderId } from "./ai/registry";
import { TriEduRepository } from "./db/repository";
import type { Env } from "./env";
import { R2StorageService, type StorageCategory } from "./storage/r2";

const VALID_WORKSPACE_ROLES: readonly WorkspaceRole[] = ["teacher", "student", "parent"];
const VALID_CATEGORIES: readonly StorageCategory[] = ["homework", "lesson-materials", "avatars"];

export function createApp() {
  const app = new Hono<{ Bindings: Env }>();

  app.use("/api/*", cors());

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

  app.get("/api/ai/providers", (c) => {
    const registry = createAIRegistry(c.env);
    return c.json(registry.listProviders());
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

    const role: WorkspaceRole = VALID_WORKSPACE_ROLES.includes(body.role as WorkspaceRole)
      ? (body.role as WorkspaceRole)
      : "student";
    const locale: Locale = body.locale === "en" ? "en" : "zh-CN";

    const registry = createAIRegistry(c.env);
    try {
      const response = await registry.chat({
        provider: body.provider,
        model: body.model,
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
      const message = error instanceof Error ? error.message : "AI request failed";
      return c.json({ error: { code: "AI_ERROR", message } }, 502);
    }
  });

  app.get("/api/workspace/:role", async (c) => {
    const roleParam = c.req.param("role") as WorkspaceRole;
    if (!VALID_WORKSPACE_ROLES.includes(roleParam)) {
      return c.json(
        { error: { code: "INVALID_ROLE", message: "Role must be teacher, student, or parent" } },
        400,
      );
    }

    const repo = new TriEduRepository(c.env.DB);
    const storage = new R2StorageService(c.env.STORAGE);
    const materials = await storage.list();
    const dashboard = await repo.getWorkspaceDashboard(roleParam, materials);
    return c.json(dashboard);
  });

  app.post("/api/announcements", async (c) => {
    let body: {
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

    const repo = new TriEduRepository(c.env.DB);
    const created = await repo.createAnnouncement({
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
    let body: {
      senderId?: string;
      recipientId?: string;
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

    const repo = new TriEduRepository(c.env.DB);
    const created = await repo.createMessage({
      senderId: body.senderId,
      recipientId: body.recipientId,
      subject: body.subject.trim(),
      body: body.body.trim(),
    });

    return c.json({ message: created }, 201);
  });

  app.get("/api/storage/objects", async (c) => {
    const prefix = c.req.query("prefix") || "schools/sch_triedu_01/";
    const storage = new R2StorageService(c.env.STORAGE);
    const objects = await storage.list(prefix);
    return c.json({ objects });
  });

  app.post("/api/storage/upload", async (c) => {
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
