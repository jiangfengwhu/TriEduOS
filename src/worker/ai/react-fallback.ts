import type {
  AIFinishReason,
  AIMessage,
  AIToolCall,
  AIToolChoice,
  AIToolDefinition,
  Locale,
} from "../../shared/types";

export interface ParsedToolArguments {
  arguments: Record<string, unknown>;
  rawArguments?: string;
  isValid: boolean;
  error?: string;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Safely parse tool arguments from either a JSON string or a pre-parsed object.
 * Does not throw on malformed JSON so the registry can feed structured validation
 * errors back to the model for self-correction.
 */
export function parseToolCallArguments(raw: unknown): ParsedToolArguments {
  if (raw === undefined || raw === null || raw === "") {
    return { arguments: {}, isValid: true };
  }
  if (isPlainObject(raw)) {
    return { arguments: raw, isValid: true };
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) {
      return { arguments: {}, rawArguments: raw, isValid: true };
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isPlainObject(parsed)) {
        return { arguments: parsed, rawArguments: trimmed, isValid: true };
      }
      return {
        arguments: {},
        rawArguments: trimmed,
        isValid: false,
        error: "Tool arguments JSON must decode to a plain object.",
      };
    } catch (error) {
      return {
        arguments: {},
        rawArguments: trimmed,
        isValid: false,
        error: error instanceof Error ? error.message : "Invalid JSON arguments",
      };
    }
  }
  return {
    arguments: {},
    rawArguments: String(raw),
    isValid: false,
    error: "Tool arguments must be a JSON object.",
  };
}

export function extractJsonObjectFromText(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Determine whether a Cloudflare Workers AI model supports native function calling.
 * Smaller or legacy models fall back automatically to the ReAct JSON planner.
 */
export function isWorkersAINativeToolsSupported(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  if (!normalized) return false;

  // Explicitly exclude tiny / legacy models known not to support native tool calling reliably
  if (
    /llama-2|tinyllama|phi-2|qwen1\.5|gemma-2b|gemma-7b|1b-instruct|3b-instruct|1\.5b|0\.5b/.test(
      normalized,
    )
  ) {
    return false;
  }

  return /llama-3\.[123]|llama-4|hermes|functionary|qwen2\.5|mistral|gemma-3/.test(normalized);
}

/**
 * Detect whether an upstream HTTP/SDK error indicates that the endpoint does not
 * support native `tools` / `tool_choice` parameters.
 */
export function isToolProtocolUnsupportedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();

  // Only consider client/protocol rejection errors, not auth (401/403) or transient 500/502/503
  const hasUnsupportedStatus = /\((400|404|422|501)\)/.test(lower);
  const mentionsToolProtocol =
    lower.includes("tool_choice") ||
    lower.includes("tools") ||
    lower.includes("function calling") ||
    lower.includes("tool calling") ||
    lower.includes("functions");
  const mentionsRejection =
    lower.includes("not support") ||
    lower.includes("unsupported") ||
    lower.includes("unknown field") ||
    lower.includes("unrecognized") ||
    lower.includes("unexpected keyword") ||
    lower.includes("invalid_request_error") ||
    lower.includes("does not support") ||
    lower.includes("not implemented");

  return (hasUnsupportedStatus && mentionsToolProtocol) || (mentionsToolProtocol && mentionsRejection);
}

/**
 * Build ReAct JSON planning messages for models/endpoints without native tool calling.
 * Converts historical assistant tool calls and tool results into plain text turns.
 */
export function buildReactPromptMessages(
  messages: readonly AIMessage[],
  tools: readonly AIToolDefinition[],
  toolChoice?: AIToolChoice,
): AIMessage[] {
  const toolSpecs = tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));

  const choiceDirective =
    toolChoice === "required"
      ? "You MUST call at least one tool before giving a final answer."
      : toolChoice && typeof toolChoice === "object" && toolChoice.type === "function"
        ? `You MUST call the tool "${toolChoice.name}" next.`
        : "Call a tool only when external data or actions are needed; otherwise return a final answer.";

  const reactSystemDirective = [
    "You have access to the following tools via a strict JSON ReAct protocol:",
    JSON.stringify(toolSpecs, null, 2),
    choiceDirective,
    "Respond ONLY with a single valid JSON object matching one of these exact schemas:",
    '1) To invoke a tool: {"type":"tool_call","tool":"<tool_name>","arguments":{...}}',
    '2) To invoke multiple tools: {"type":"tool_calls","tool_calls":[{"name":"<tool_name>","arguments":{...}}]}',
    '3) To return the final answer: {"type":"final","reply":"<your final response>"}',
  ].join("\n\n");

  const converted: AIMessage[] = [];
  let injectedSystem = false;

  for (const msg of messages) {
    if (msg.role === "system") {
      if (!injectedSystem) {
        converted.push({
          role: "system",
          content: `${msg.content}\n\n${reactSystemDirective}`,
        });
        injectedSystem = true;
      } else {
        converted.push({ role: "system", content: msg.content });
      }
      continue;
    }

    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      const actionPayload =
        msg.toolCalls.length === 1
          ? {
              type: "tool_call",
              tool: msg.toolCalls[0].name,
              arguments: msg.toolCalls[0].arguments,
            }
          : {
              type: "tool_calls",
              tool_calls: msg.toolCalls.map((tc) => ({
                name: tc.name,
                arguments: tc.arguments,
              })),
            };
      converted.push({
        role: "assistant",
        content: JSON.stringify(actionPayload),
      });
      continue;
    }

    if (msg.role === "tool") {
      const label = msg.toolName || msg.toolCallId || "tool";
      converted.push({
        role: "user",
        content: `[Tool Result: ${label}] ${msg.content}`,
      });
      continue;
    }

    converted.push({
      role: msg.role === "assistant" ? "assistant" : "user",
      content: msg.content,
    });
  }

  if (!injectedSystem) {
    converted.unshift({
      role: "system",
      content: reactSystemDirective,
    });
  }

  return converted;
}

export interface ReactParseResult {
  reply: string;
  toolCalls?: AIToolCall[];
  finishReason: AIFinishReason;
}

function makeReactToolCallId(index: number): string {
  return `react_tc_${index}_${crypto.randomUUID().slice(0, 8)}`;
}

/**
 * Parse a ReAct JSON response into unified `{ reply, toolCalls, finishReason }`.
 * Falls back gracefully to plain text reply when the output is not a tool action.
 */
export function parseReactResponse(rawText: string): ReactParseResult {
  const trimmed = rawText.trim();
  const parsed = extractJsonObjectFromText(trimmed);

  if (!parsed) {
    return {
      reply: trimmed,
      finishReason: "stop",
    };
  }

  const actionType =
    typeof parsed.type === "string"
      ? parsed.type.toLowerCase()
      : typeof parsed.action === "string"
        ? parsed.action.toLowerCase()
        : "";

  // Case 1: Multiple tool calls
  if (
    (actionType === "tool_calls" || Array.isArray(parsed.tool_calls)) &&
    Array.isArray(parsed.tool_calls)
  ) {
    const toolCalls: AIToolCall[] = [];
    for (let i = 0; i < parsed.tool_calls.length; i += 1) {
      const item = parsed.tool_calls[i];
      if (!isPlainObject(item)) continue;
      const name =
        typeof item.name === "string"
          ? item.name.trim()
          : typeof item.tool === "string"
            ? item.tool.trim()
            : "";
      if (!name) continue;
      const parsedArgs = parseToolCallArguments(item.arguments ?? item.input ?? {});
      toolCalls.push({
        id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : makeReactToolCallId(i),
        name,
        arguments: parsedArgs.arguments,
        ...(parsedArgs.rawArguments !== undefined ? { rawArguments: parsedArgs.rawArguments } : {}),
      });
    }
    if (toolCalls.length > 0) {
      const thought = typeof parsed.thought === "string" ? parsed.thought.trim() : "";
      return {
        reply: thought,
        toolCalls,
        finishReason: "tool_calls",
      };
    }
  }

  // Case 2: Single tool call
  const singleToolName =
    typeof parsed.tool === "string"
      ? parsed.tool.trim()
      : typeof parsed.name === "string" && actionType === "tool_call"
        ? parsed.name.trim()
        : "";

  if (singleToolName && (actionType === "tool_call" || actionType === "" || actionType === "call")) {
    const parsedArgs = parseToolCallArguments(parsed.arguments ?? parsed.input ?? {});
    const id =
      typeof parsed.id === "string" && parsed.id.trim()
        ? parsed.id.trim()
        : makeReactToolCallId(0);
    const thought = typeof parsed.thought === "string" ? parsed.thought.trim() : "";
    return {
      reply: thought,
      toolCalls: [
        {
          id,
          name: singleToolName,
          arguments: parsedArgs.arguments,
          ...(parsedArgs.rawArguments !== undefined
            ? { rawArguments: parsedArgs.rawArguments }
            : {}),
        },
      ],
      finishReason: "tool_calls",
    };
  }

  // Case 3: Explicit final answer
  const finalReply =
    typeof parsed.reply === "string"
      ? parsed.reply.trim()
      : typeof parsed.final_answer === "string"
        ? parsed.final_answer.trim()
        : typeof parsed.answer === "string"
          ? parsed.answer.trim()
          : "";

  if (finalReply) {
    return {
      reply: finalReply,
      finishReason: "stop",
    };
  }

  return {
    reply: trimmed,
    finishReason: "stop",
  };
}

/**
 * Deterministic ReAct planner for MockAIProvider so local dev & fallback modes
 * exercise the exact same tool-calling contract without external API keys.
 */
export function buildMockReactPlan(params: {
  messages: readonly AIMessage[];
  tools: readonly AIToolDefinition[];
  toolChoice?: AIToolChoice;
  locale: Locale;
}): ReactParseResult {
  const toolMessages = params.messages.filter((m) => m.role === "tool");

  if (toolMessages.length > 0) {
    const summaries = toolMessages.map(
      (m) => `- ${m.toolName || m.toolCallId || "tool"}: ${m.content.slice(0, 200)}`,
    );
    const reply =
      params.locale === "en"
        ? `[TriEduOS Local ReAct Summary]\nCompleted tool execution with the following results:\n${summaries.join("\n")}`
        : `【TriEduOS 本地 ReAct 规划总结】\n已调用工具并汇总结果：\n${summaries.join("\n")}`;

    return parseReactResponse(JSON.stringify({ type: "final", reply }));
  }

  const lastUserPrompt =
    [...params.messages].reverse().find((m) => m.role === "user")?.content?.trim() ?? "";

  let selectedTool: AIToolDefinition | undefined;
  if (params.toolChoice && typeof params.toolChoice === "object" && params.toolChoice.type === "function") {
    const targetName = params.toolChoice.name;
    selectedTool = params.tools.find((t) => t.name === targetName);
  }
  if (!selectedTool) {
    const lowerPrompt = lastUserPrompt.toLowerCase();
    selectedTool =
      params.tools.find(
        (t) =>
          lowerPrompt.includes(t.name.toLowerCase()) ||
          t.name
            .toLowerCase()
            .split(/[_-]+/)
            .some((token) => token.length >= 3 && lowerPrompt.includes(token)),
      ) ?? params.tools[0];
  }

  if (!selectedTool) {
    return {
      reply:
        params.locale === "en"
          ? "No tools available to execute."
          : "当前没有可用的工具。",
      finishReason: "stop",
    };
  }

  const args: Record<string, unknown> = {};
  const properties = selectedTool.parameters.properties ?? {};
  const required = new Set(selectedTool.parameters.required ?? []);
  for (const [key, schema] of Object.entries(properties)) {
    if (!required.has(key) && Object.keys(args).length >= 2) continue;
    const propType = typeof schema.type === "string" ? schema.type : "string";
    if (propType === "number" || propType === "integer") {
      args[key] = 1;
    } else if (propType === "boolean") {
      args[key] = true;
    } else if (propType === "array") {
      args[key] = [];
    } else if (propType === "object") {
      args[key] = {};
    } else {
      args[key] = lastUserPrompt || key;
    }
  }

  const reactActionJson = JSON.stringify({
    type: "tool_call",
    tool: selectedTool.name,
    arguments: args,
  });

  return parseReactResponse(reactActionJson);
}
