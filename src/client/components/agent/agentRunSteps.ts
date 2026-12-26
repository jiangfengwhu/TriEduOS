import type {
  AgentContextPayload,
  AgentRunItem,
  AgentRunStepItem,
} from "../../../shared/types";

export interface AgentToolCallSummary {
  id: string;
  toolName: string;
  title: string;
  status: "running" | "completed" | "error";
  durationMs?: number;
  args?: Record<string, unknown>;
  result?: unknown;
}

export interface AgentSourceItem {
  id: string;
  label: string;
  kind: string;
  sublabel?: string;
}

const COVERED_TRACE_STEP_TYPES = new Set<string>([
  "assistant_delta",
  "result_card",
  "thinking",
  "plan",
  "tool_call",
  "tool_result",
]);

/**
 * Filters out steps already rendered by dedicated UI components (`AgentReasoningBlock`,
 * `AgentToolCallCard`, streaming reply, and `AgentResultCardView`), keeping only
 * residual steps such as `error`, `confirmation_required`, or uncategorized system steps.
 */
export function filterResidualTraceSteps(
  steps: readonly AgentRunStepItem[],
): AgentRunStepItem[] {
  return steps.filter((step) => !COVERED_TRACE_STEP_TYPES.has(String(step.stepType ?? "")));
}

/**
 * Extracts reasoning / planning text from run steps for the AI Elements Reasoning block.
 */
export function extractRunReasoning(steps: readonly AgentRunStepItem[]): string {
  const lines: string[] = [];
  for (const step of steps) {
    const stepType = String(step.stepType ?? "");
    const payload = step.payload ?? {};
    const reasoningText =
      typeof payload.reasoning === "string"
        ? payload.reasoning
        : typeof payload.thought === "string"
          ? payload.thought
          : typeof payload.summary === "string" &&
              (stepType === "thinking" || stepType === "plan" || stepType === "status")
            ? payload.summary
            : "";

    if (reasoningText.trim()) {
      lines.push(reasoningText.trim());
    } else if (stepType === "thinking" || stepType === "plan") {
      if (step.title?.trim()) {
        lines.push(step.title.trim());
      }
    }
  }
  return lines.join("\n\n");
}

/**
 * Pairs tool_call and tool_result steps into structured AI Elements Tool call cards.
 */
export function extractRunToolCalls(steps: readonly AgentRunStepItem[]): AgentToolCallSummary[] {
  const calls: AgentToolCallSummary[] = [];
  const byCallId = new Map<string, AgentToolCallSummary>();

  for (const step of steps) {
    const payload = step.payload ?? {};
    const rawToolName =
      typeof payload.toolName === "string" && payload.toolName.trim()
        ? payload.toolName.trim()
        : undefined;
    const rawCallId =
      typeof payload.toolCallId === "string" && payload.toolCallId.trim()
        ? payload.toolCallId.trim()
        : undefined;
    const durationMs =
      typeof payload.durationMs === "number" ? payload.durationMs : undefined;

    if (step.stepType === "tool_call") {
      const id = rawCallId ?? `${step.runId}-tool-${step.seq}`;
      const args =
        payload.args && typeof payload.args === "object" && !Array.isArray(payload.args)
          ? (payload.args as Record<string, unknown>)
          : payload.input && typeof payload.input === "object" && !Array.isArray(payload.input)
            ? (payload.input as Record<string, unknown>)
            : undefined;
      const entry: AgentToolCallSummary = {
        id,
        toolName: rawToolName ?? step.title,
        title: step.title,
        status: "running",
        durationMs,
        args,
      };
      calls.push(entry);
      byCallId.set(id, entry);
      if (rawToolName && !byCallId.has(`name:${rawToolName}`)) {
        byCallId.set(`name:${rawToolName}`, entry);
      }
    } else if (step.stepType === "tool_result") {
      const isError =
        payload.ok === false ||
        typeof payload.error === "string" ||
        payload.status === "error";
      const matched =
        (rawCallId ? byCallId.get(rawCallId) : undefined) ??
        (rawToolName
          ? [...calls].reverse().find((c) => c.toolName === rawToolName && c.status === "running")
          : undefined);

      const resultData =
        payload.result !== undefined
          ? payload.result
          : payload.output !== undefined
            ? payload.output
            : payload.summary !== undefined
              ? payload.summary
              : payload.error;

      if (matched) {
        matched.status = isError ? "error" : "completed";
        if (durationMs !== undefined) matched.durationMs = durationMs;
        if (resultData !== undefined) matched.result = resultData;
      } else {
        const id = rawCallId ?? `${step.runId}-tool-res-${step.seq}`;
        calls.push({
          id,
          toolName: rawToolName ?? step.title,
          title: step.title,
          status: isError ? "error" : "completed",
          durationMs,
          result: resultData,
        });
      }
    }
  }

  return calls;
}

/**
 * Derives citation/source capsules from structured result cards and attached context entities.
 */
export function extractRunSources(
  run: AgentRunItem,
  context?: AgentContextPayload | null,
): AgentSourceItem[] {
  const sources: AgentSourceItem[] = [];
  const seen = new Set<string>();

  if (Array.isArray(run.resultCards)) {
    for (let i = 0; i < run.resultCards.length; i++) {
      const card = run.resultCards[i];
      const title = String(card.title ?? card.name ?? "").trim();
      const kind = String(card.uiComponent ?? card.cardType ?? card.type ?? "card").trim();
      if (!title) continue;
      const key = `card:${kind}:${title}`;
      if (seen.has(key)) continue;
      seen.add(key);
      sources.push({
        id: card.cardId ?? `card-${i}`,
        label: title,
        kind,
        sublabel: typeof card.summary === "string" ? card.summary.slice(0, 60) : undefined,
      });
    }
  }

  if (context?.className) {
    const key = `class:${context.classId ?? context.className}`;
    if (!seen.has(key)) {
      seen.add(key);
      sources.push({
        id: key,
        label: context.className,
        kind: "class",
      });
    }
  }

  if (context?.studentName) {
    const key = `student:${context.studentId ?? context.studentName}`;
    if (!seen.has(key)) {
      seen.add(key);
      sources.push({
        id: key,
        label: context.studentName,
        kind: "student",
      });
    }
  }

  if (Array.isArray(context?.entities)) {
    for (const ent of context.entities) {
      const key = `entity:${ent.type}:${ent.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      sources.push({
        id: key,
        label: ent.label,
        kind: ent.type,
        sublabel: ent.sublabel,
      });
    }
  }

  return sources.slice(0, 6);
}
