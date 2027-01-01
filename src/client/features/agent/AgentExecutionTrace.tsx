import { memo, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronRight, Compass, Cpu, Wrench } from "lucide-react";
import type { AgentRunStepItem } from "@shared/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Progress } from "@/components/ui/progress";

export interface AgentExecutionTraceProps {
  steps: readonly AgentRunStepItem[];
  isRunning?: boolean;
  defaultOpen?: boolean;
}

const STEP_TYPE_LABEL: Record<AgentRunStepItem["stepType"], string> = {
  plan: "思路规划",
  tool_call: "调用工具",
  tool_result: "工具回执",
  assistant_delta: "流式书写",
  assistant_message: "助教回复",
  result_card: "生成卡片",
  confirmation_required: "等待审批",
  action_confirmed: "已批准",
  action_cancelled: "已取消",
  status_change: "状态变更",
  error: "异常提示",
};

export const AgentExecutionTrace = memo(function AgentExecutionTrace({
  steps,
  isRunning = false,
  defaultOpen = false,
}: AgentExecutionTraceProps) {
  const [open, setOpen] = useState(defaultOpen);

  if (!steps || steps.length === 0) return null;

  const completedSteps = steps.filter(
    (s) => s.stepType === "tool_result" || s.stepType === "result_card" || s.stepType === "assistant_message",
  ).length;
  const progressValue = isRunning
    ? Math.min(92, Math.max(20, Math.round((completedSteps / Math.max(1, steps.length)) * 100)))
    : 100;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy={isRunning}
      className="rounded-sm border border-line-soft bg-paper-shade/45 px-3 py-2.5"
      data-agent-execution-trace="true"
    >
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CollapsibleTrigger asChild>
            <Button type="button" variant="ghost" size="sm" className="h-7 gap-1.5 px-1.5 text-xs">
              {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
              <Cpu className="size-3.5 text-ink-you" />
              <span className="font-hand font-bold tabular-nums text-ink">
                助教推理与工具调用轨迹（{steps.length} 步）
              </span>
            </Button>
          </CollapsibleTrigger>
          <Badge variant={isRunning ? "default" : "secondary"} className="text-xs">
            {isRunning ? "实时推演中" : "已完成推演"}
          </Badge>
        </div>

        <Progress value={progressValue} className="mt-2 h-1.5" aria-label="助教执行进度" />

        <CollapsibleContent className="mt-2.5 space-y-2 border-t border-line-soft pt-2.5">
          {steps.map((step) => {
            const isSteerStep = step.payload?.kind === "run.steered";
            const label = isSteerStep
              ? "已注入中途纠偏"
              : (STEP_TYPE_LABEL[step.stepType] ?? step.stepType);
            const steerMessage =
              isSteerStep && typeof step.payload?.message === "string"
                ? step.payload.message
                : null;
            const toolName =
              typeof step.payload?.toolName === "string"
                ? step.payload.toolName
                : typeof step.payload?.name === "string"
                  ? step.payload.name
                  : null;
            return (
              <div
                key={step.id}
                data-testid={isSteerStep ? "agent-trace-steer-step" : undefined}
                className={
                  isSteerStep
                    ? "flex flex-wrap items-start justify-between gap-2 rounded-sm border border-ink-you/30 bg-paper px-2.5 py-1.5 text-xs dark:bg-card"
                    : "flex flex-wrap items-start justify-between gap-2 text-xs"
                }
              >
                <div className="flex min-w-0 flex-1 items-start gap-2">
                  {isSteerStep ? (
                    <Compass className="mt-0.5 size-3.5 shrink-0 text-ink-you" />
                  ) : step.stepType === "tool_call" ? (
                    <Wrench className="mt-0.5 size-3.5 shrink-0 text-marker" />
                  ) : (
                    <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-green" />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-ink">{step.title}</p>
                    {steerMessage ? (
                      <p className="mt-0.5 break-words text-ink-muted">{steerMessage}</p>
                    ) : null}
                    {toolName ? (
                      <p className="font-mono text-ink-muted">工具：{toolName}</p>
                    ) : null}
                  </div>
                </div>
                <Badge
                  variant={isSteerStep ? "secondary" : "outline"}
                  className="shrink-0 text-xs font-normal tabular-nums"
                >
                  {step.seq > 0 ? `#${step.seq} · ` : ""}{label}
                </Badge>
              </div>
            );
          })}
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
});
