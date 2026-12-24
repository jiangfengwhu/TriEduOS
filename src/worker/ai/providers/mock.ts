import type { AIChatRequest, AIProviderStatus } from "../../../shared/types";
import { buildMockReactPlan } from "../react-fallback";
import type { AIProviderAdapter, AIProviderInvocationResult } from "../types";
import { buildInvocationResult, buildProviderStatus } from "./shared";

export class MockAIProvider implements AIProviderAdapter {
  readonly id = "mock" as const;
  readonly name = "TriEduOS Local Dev AI (Fallback)";
  readonly mode = "local-fallback" as const;
  readonly defaultModel = "triedu-k12-dev-v1";
  readonly capabilities = {
    chat: true,
    streaming: false,
    systemPrompt: true,
    maxContextTokens: 8192,
    toolCalling: false,
    structuredOutput: false,
  };

  isConfigured(): boolean {
    return true;
  }

  getStatus(isDefault: boolean): AIProviderStatus {
    return buildProviderStatus(
      this,
      isDefault,
      "Always available for local development and safe fallback",
    );
  }

  async chat(request: AIChatRequest): Promise<AIProviderInvocationResult> {
    const locale = request.locale ?? "zh-CN";
    const role = request.role ?? "student";

    if (request.tools && request.tools.length > 0 && request.toolChoice !== "none") {
      const plan = buildMockReactPlan({
        messages: request.messages,
        tools: request.tools,
        toolChoice: request.toolChoice,
        locale,
      });
      return buildInvocationResult({
        reply: plan.reply,
        model: request.model || this.defaultModel,
        messages: request.messages,
        toolCalls: plan.toolCalls,
        finishReason: plan.finishReason,
        usedReactFallback: true,
      });
    }

    const lastUserMessage =
      [...request.messages].reverse().find((m) => m.role === "user")?.content?.trim() ?? "";

    const reply = buildMockReply(lastUserMessage, role, locale);
    return buildInvocationResult({
      reply,
      model: request.model || this.defaultModel,
      messages: request.messages,
      finishReason: "stop",
    });
  }
}

function buildMockReply(
  prompt: string,
  role: NonNullable<AIChatRequest["role"]>,
  locale: NonNullable<AIChatRequest["locale"]>,
): string {
  const topic = prompt || (locale === "zh-CN" ? "课堂学习任务" : "your K12 workflow");

  if (locale === "en") {
    if (role === "teacher") {
      return [
        `[TriEduOS Teacher Copilot — Dev Fallback]`,
        `Lesson & Teaching Plan for: "${topic}"`,
        `1. Learning Objective: Align core concepts with Grade 8 K12 curriculum standards.`,
        `2. 45-Min Class Flow: Warm-up (5m) -> Guided Discovery (15m) -> Interactive Practice (15m) -> Exit Ticket & Reflection (10m).`,
        `3. Differentiated Homework: Provide 2 foundational problems + 1 real-world extension prompt.`,
      ].join("\n");
    }
    if (role === "parent") {
      return [
        `[TriEduOS Parent Insights — Dev Fallback]`,
        `Guidance on: "${topic}"`,
        `• Current Progress: Your child has strong momentum in Mathematics (94/100 on the latest unit) and steady attendance.`,
        `• Home Support Tip: Spend 15 minutes reviewing worked examples together and encourage explaining the steps out loud.`,
      ].join("\n");
    }
    return [
      `[TriEduOS AI Tutor — Dev Fallback]`,
      `Great question about "${topic}"! Let's break it down step by step:`,
      `1. Identify the known quantities and the goal of the problem.`,
      `2. Write down the key formula or rule (e.g., y = kx + b for linear functions).`,
      `3. Substitute values carefully and verify your result with a quick sanity check.`,
      `Would you like a practice problem to test your understanding?`,
    ].join("\n");
  }

  if (role === "teacher") {
    return [
      `【TriEduOS 教师备课助手 · 本地开发模式】`,
      `围绕「${topic}」生成的 45 分钟教学设计建议：`,
      `1. 教学目标：紧扣小初高新课标核心素养，突出概念建构与迁移应用。`,
      `2. 课堂节奏：情境导入（5分钟）→ 探究推导（15分钟）→ 分层演练（15分钟）→ 课堂小结与随堂检测（10分钟）。`,
      `3. 分层作业建议：基础巩固题 2 道 + 生活情境拓展题 1 道，可一键发布至班级作业中心。`,
    ].join("\n");
  }

  if (role === "parent") {
    return [
      `【TriEduOS 家校成长助手 · 本地开发模式】`,
      `关于「${topic}」的伴学建议：`,
      `• 学情亮点：孩子近期数学测验表现优秀（94分），课堂参与度高。`,
      `• 家庭陪伴建议：建议每天安排 15 分钟错题复盘，让孩子用“小老师”的方式复述解题思路，效果更佳。`,
    ].join("\n");
  }

  return [
    `【TriEduOS AI 学习导师 · 本地开发模式】`,
    `很棒的问题！关于「${topic}」，我们按 3 步来拆解：`,
    `1. 审题定位：先圈出已知条件与最终要求解的目标量。`,
    `2. 关联公式：回忆对应知识点（例如一次函数 y = kx + b 中斜率 k 与截距 b 的含义）。`,
    `3. 代入验算：一步步代入计算，并将结果带回原题检验合理性。`,
    `需要我为你出一道同类型的巩固练习题吗？`,
  ].join("\n");
}
