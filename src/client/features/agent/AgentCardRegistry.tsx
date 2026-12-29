import { createContext, lazy, Suspense, useContext, useState, type ComponentType } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Award,
  BarChart3,
  BookMarked,
  BookOpen,
  BookOpenCheck,
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  ExternalLink,
  FileText,
  FolderSearch,
  GitBranch,
  GraduationCap,
  HeartHandshake,
  HelpCircle,
  Info,
  Layers,
  ListChecks,
  Loader2,
  MessageCircleQuestion,
  Sparkles,
  Trash2,
  UserCheck,
} from "lucide-react";
import type {
  AgentResultCard,
  AgentResultCardAction,
  AgentResultCardFollowUpChip,
  AgentResultCardMetric,
  WorkspaceRole,
} from "@shared/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Highlight } from "@/components/ui/highlight";
import {
  IndexCard,
  IndexCardContent,
  IndexCardFooter,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
import { Paper } from "@/components/ui/paper";
import { Progress } from "@/components/ui/progress";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { Seal } from "@/components/ui/seal";
import { Stamp } from "@/components/ui/stamp";
import {
  StickyNote,
  StickyNoteContent,
  StickyNoteFooter,
  StickyNoteTitle,
} from "@/components/ui/sticky-note";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { SubjectToolId } from "@/features/subject-tools/types";

const LazySubjectToolHost = lazy(() =>
  import("@/features/subject-tools/SubjectToolHost").then((m) => ({
    default: m.SubjectToolHost,
  })),
);

export const REGISTERED_UI_COMPONENTS = [
  "timetable_conflict_preview",
  "knowledge_graph_mini",
  "approval_and_reminder_list",
  "gradebook_distribution_chart",
  "practice_and_mistake_interactive",
  "assignment_grading_list",
  "student_profile_360",
  "question_analytics",
  "question_bank",
  "companion_overview",
  "behavior_praise",
  "timetable_overrides",
  "subject_tool",
  "lesson_plan_card",
  "textbook_courseware_search",
  "class_assignment_list",
  "class_mistakes_cluster",
  "student_learning_hub",
  "socratic_mistake_tutor",
  "recycle_bin_manager",
] as const;

export type RegisteredUIComponentName = (typeof REGISTERED_UI_COMPONENTS)[number];

export type CardActionLockStatus = "invoking" | "completed" | "awaiting_confirmation";

export interface CardActionLockState {
  status: CardActionLockStatus;
  pendingActionId?: string;
  decision?: string;
}

export type CardActionStatesMap = Record<string, CardActionLockState>;

const READ_ONLY_CARD_TOOL_PREFIXES = [
  "query_",
  "get_",
  "list_",
  "fetch_",
  "search_",
  "preview_",
  "analyze_",
  "read_",
  "inspect_",
];

const REPEATABLE_LEARNING_CARD_TOOLS: ReadonlySet<string> = new Set([
  "generate_weak_point_practice",
  "start_or_resume_socratic_tutor",
]);

export function resolveNormalizedCardId(
  card: Pick<AgentResultCard, "cardId">,
  index: number,
  scopePrefix?: string,
): string {
  const explicit = typeof card.cardId === "string" ? card.cardId.trim() : "";
  if (explicit) return explicit;
  const cleanPrefix = typeof scopePrefix === "string" ? scopePrefix.trim() : "";
  return cleanPrefix ? `${cleanPrefix}-genui-card-${index}` : `genui-card-${index}`;
}

export function buildCardActionKey(cardId: string, actionId: string): string {
  return `${cardId}::${actionId}`;
}

export function shouldPersistCardActionLock(action: AgentResultCardAction): boolean {
  if (action.kind !== "invoke_tool") return false;
  const payload =
    action.payload && typeof action.payload === "object" ? action.payload : {};
  const lockPolicy =
    typeof payload.lockPolicy === "string" ? payload.lockPolicy.trim().toLowerCase() : "";
  if (lockPolicy === "repeatable" || payload.repeatable === true) {
    return false;
  }
  const toolName =
    typeof payload.toolName === "string" ? payload.toolName.trim().toLowerCase() : "";
  if (!toolName) return true;
  if (REPEATABLE_LEARNING_CARD_TOOLS.has(toolName)) {
    return false;
  }
  if (READ_ONLY_CARD_TOOL_PREFIXES.some((prefix) => toolName.startsWith(prefix))) {
    return false;
  }
  return true;
}

export const CardActionStatesContext = createContext<CardActionStatesMap | undefined>(undefined);

export interface AgentCardRendererProps {
  card: AgentResultCard;
  cardId: string;
  title: string;
  summary?: string;
  metrics: AgentResultCardMetric[];
  sources: string[];
  actions: AgentResultCardAction[];
  followUps: AgentResultCardFollowUpChip[];
  invokingActionId?: string | null;
  cardActionStates?: CardActionStatesMap;
  role?: WorkspaceRole;
  onFollowUp?: (prompt: string) => void;
  onCardAction?: (
    card: AgentResultCard,
    action: AgentResultCardAction,
    resolvedCardId?: string,
  ) => void;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asArray<T = Record<string, unknown>>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function strVal(rec: Record<string, unknown>, key: string, fallback = ""): string {
  const v = rec[key];
  return typeof v === "string" && v.trim() ? v.trim() : fallback;
}

function numVal(rec: Record<string, unknown>, key: string, fallback = 0): number {
  const v = rec[key];
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const parsed = Number(v);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function formatMetricValue(metric: AgentResultCardMetric): string {
  if (metric.value === null || metric.value === undefined) return "—";
  const base = String(metric.value);
  return metric.unit ? `${base}${metric.unit}` : base;
}

function parseEmbeddedActions(raw: unknown): AgentResultCardAction[] {
  if (!Array.isArray(raw)) return [];
  const out: AgentResultCardAction[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    const id = strVal(rec, "id");
    const label = strVal(rec, "label");
    const kind = strVal(rec, "kind");
    if (id && label && kind) {
      out.push({
        id,
        label,
        kind,
        variant: strVal(rec, "variant") || undefined,
        disabled: typeof rec.disabled === "boolean" ? rec.disabled : undefined,
        payload: asRecord(rec.payload),
      });
    }
  }
  return out;
}

function parseSingleEmbeddedAction(raw: unknown): AgentResultCardAction | null {
  const rec = asRecord(raw);
  const id = strVal(rec, "id");
  const label = strVal(rec, "label");
  const kind = strVal(rec, "kind");
  if (!id || !label || !kind) return null;
  return {
    id,
    label,
    kind,
    variant: strVal(rec, "variant") || undefined,
    disabled: typeof rec.disabled === "boolean" ? rec.disabled : undefined,
    payload: asRecord(rec.payload),
  };
}

export function CardActionButton({
  card,
  cardId,
  action,
  invokingActionId,
  cardActionStates,
  onCardAction,
  compact = false,
}: {
  card: AgentResultCard;
  cardId: string;
  action: AgentResultCardAction;
  invokingActionId?: string | null;
  cardActionStates?: CardActionStatesMap;
  onCardAction?: (
    card: AgentResultCard,
    action: AgentResultCardAction,
    resolvedCardId?: string,
  ) => void;
  compact?: boolean;
}) {
  const ctxStates = useContext(CardActionStatesContext);
  const resolvedStates = cardActionStates ?? ctxStates;
  const key = buildCardActionKey(cardId, action.id);
  const lockState = resolvedStates?.[key];
  const isInvoking = invokingActionId === key || lockState?.status === "invoking";
  const isCompleted = lockState?.status === "completed";
  const isAwaitingConfirmation = lockState?.status === "awaiting_confirmation";
  const isBusyOther =
    Boolean(invokingActionId) &&
    invokingActionId !== key &&
    action.kind === "invoke_tool" &&
    !isCompleted &&
    !isAwaitingConfirmation;
  const variant =
    isCompleted || isAwaitingConfirmation
      ? "secondary"
      : action.variant === "primary"
        ? "default"
        : action.variant === "danger"
          ? "destructive"
          : "outline";

  const labelText = isInvoking
    ? "执行中..."
    : isCompleted
      ? "已执行"
      : isAwaitingConfirmation
        ? "待确认"
        : action.label;

  return (
    <Button
      type="button"
      size="sm"
      variant={variant}
      className={compact ? "h-7 px-2 text-xs" : undefined}
      disabled={
        Boolean(action.disabled) ||
        isInvoking ||
        isCompleted ||
        isAwaitingConfirmation ||
        isBusyOther
      }
      title={isBusyOther ? "当前有其他操作执行中，请稍候" : undefined}
      data-card-action-id={action.id}
      data-card-action-kind={action.kind}
      data-card-action-key={key}
      data-card-action-state={
        isInvoking
          ? "invoking"
          : isCompleted
            ? "completed"
            : isAwaitingConfirmation
              ? "awaiting_confirmation"
              : isBusyOther
                ? "busy_other"
                : "idle"
      }
      onClick={() => onCardAction?.(card, action, cardId)}
    >
      {isInvoking ? (
        <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
      ) : isCompleted ? (
        <CheckCircle2 className="size-3.5 text-green" />
      ) : isAwaitingConfirmation ? (
        <Clock className="size-3.5 text-marker" />
      ) : (
        <ExternalLink className="size-3.5" />
      )}
      <span>{labelText}</span>
    </Button>
  );
}

export function CardMetricsGrid({
  cardId,
  metrics,
}: {
  cardId: string;
  metrics: AgentResultCardMetric[];
}) {
  if (metrics.length === 0) return null;
  return (
    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4" data-card-metrics="true">
      {metrics.map((metric, mi) => (
        <IndexCard key={`${cardId}-m-${mi}`} seed={`genui-metric-${cardId}-${mi}`} className="p-0">
          <IndexCardHeader className="px-3 pt-2.5 pb-1">
            <IndexCardTitle className="text-xs text-ink-muted">{metric.label}</IndexCardTitle>
          </IndexCardHeader>
          <IndexCardContent className="px-3 pb-2.5 font-hand text-xl font-bold tabular-nums text-ink">
            {formatMetricValue(metric)}
          </IndexCardContent>
        </IndexCard>
      ))}
    </div>
  );
}

export function CardActionsAndFollowUps({
  card,
  cardId,
  actions,
  followUps,
  invokingActionId,
  cardActionStates,
  onCardAction,
  onFollowUp,
}: {
  card: AgentResultCard;
  cardId: string;
  actions: AgentResultCardAction[];
  followUps: AgentResultCardFollowUpChip[];
  invokingActionId?: string | null;
  cardActionStates?: CardActionStatesMap;
  onCardAction?: (
    card: AgentResultCard,
    action: AgentResultCardAction,
    resolvedCardId?: string,
  ) => void;
  onFollowUp?: (prompt: string) => void;
}) {
  if (actions.length === 0 && followUps.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 pt-1" data-card-actions="true">
      {actions.map((action) => (
        <CardActionButton
          key={action.id}
          card={card}
          cardId={cardId}
          action={action}
          invokingActionId={invokingActionId}
          cardActionStates={cardActionStates}
          onCardAction={onCardAction}
        />
      ))}
      {followUps.map((chip, ci) => (
        <Button
          key={chip.id ?? `${cardId}-chip-${ci}`}
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 px-2.5 text-xs"
          onClick={() => onFollowUp?.(chip.prompt)}
        >
          <Sparkles className="size-3" />
          <span>{chip.label}</span>
        </Button>
      ))}
    </div>
  );
}

export function CardSourcesFooter({ cardId, sources }: { cardId: string; sources: string[] }) {
  if (sources.length === 0) return null;
  return (
    <IndexCardFooter className="flex flex-wrap items-center gap-1.5 border-t border-line-soft px-0 pt-2 pb-0 text-xs text-ink-muted">
      <BookOpenCheck className="size-3.5 shrink-0" />
      <span>引用来源：</span>
      {sources.map((src, si) => (
        <Badge key={`${cardId}-src-${si}`} variant="outline" className="text-xs font-normal">
          {src}
        </Badge>
      ))}
    </IndexCardFooter>
  );
}

// 1. timetable_conflict_preview
function TimetableConflictPreviewCard(props: AgentCardRendererProps) {
  const { card, cardId, title, summary, sources, actions, followUps, invokingActionId, onCardAction, onFollowUp } =
    props;
  const payload = asRecord(card.uiPayload);
  const totalSlots = numVal(payload, "totalSlots");
  const conflictCount = numVal(payload, "conflictCount");
  const conflictsByType = asRecord(payload.conflictsByType);
  const classConflicts = asArray(conflictsByType.class);
  const teacherConflicts = asArray(conflictsByType.teacher);
  const roomConflicts = asArray(conflictsByType.room);
  const days = asArray(payload.days);

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "排课节次", value: totalSlots },
          { label: "冲突总数", value: conflictCount },
          { label: "教师冲突", value: teacherConflicts.length },
          { label: "教室冲突", value: roomConflicts.length },
        ];

  return (
    <Paper
      stock="index-card"
      seed={`genui-tt-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="timetable_conflict_preview"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <CalendarDays className="size-4 text-ink-you" />
            <span>{title}</span>
          </h4>
          {summary ? <p className="text-sm text-ink-soft">{summary}</p> : null}
        </div>
        <Stamp
          text={conflictCount > 0 ? "CONFLICT" : "TIMETABLE"}
          shape="rect"
          ink={conflictCount > 0 ? "red" : "green"}
          w={92}
          h={26}
          tilt={-2}
          seed={`stamp-tt-${cardId}`}
        />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

      {conflictCount > 0 ? (
        <Callout direction="left" tone="red" arrow={false} seed={`callout-tt-${cardId}`}>
          检测到 {conflictCount} 处排课冲突（班级 {classConflicts.length} · 教师 {teacherConflicts.length} · 教室{" "}
          {roomConflicts.length}）
        </Callout>
      ) : null}

      {days.length > 0 ? (
        <ScrollCueContainer direction="horizontal">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>星期</TableHead>
                <TableHead>时段</TableHead>
                <TableHead>学科 / 班级</TableHead>
                <TableHead>教师 / 教室</TableHead>
                <TableHead>状态</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {days.flatMap((dayRec) => {
                const dayLabel = strVal(dayRec, "dayOfWeek", "—");
                return asArray(dayRec.slots).map((slot, si) => {
                  const hasConflict = Boolean(slot.hasConflict);
                  return (
                    <TableRow key={strVal(slot, "id", `${dayLabel}-${si}`)}>
                      <TableCell className="font-medium">{dayLabel}</TableCell>
                      <TableCell className="text-xs text-ink-muted">
                        {strVal(slot, "startTime")}–{strVal(slot, "endTime")}
                      </TableCell>
                      <TableCell>
                        {strVal(slot, "subject", "课程")}
                        {strVal(slot, "className") ? ` · ${strVal(slot, "className")}` : ""}
                      </TableCell>
                      <TableCell className="text-xs text-ink-muted">
                        {[strVal(slot, "teacherName"), strVal(slot, "room")].filter(Boolean).join(" / ") || "—"}
                      </TableCell>
                      <TableCell>
                        <Badge variant={hasConflict ? "destructive" : "secondary"}>
                          {hasConflict ? "冲突" : "正常"}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  );
                });
              })}
            </TableBody>
          </Table>
        </ScrollCueContainer>
      ) : null}

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}

// 2. knowledge_graph_mini
function KnowledgeGraphMiniCard(props: AgentCardRendererProps) {
  const {
    card,
    cardId,
    title,
    summary,
    sources,
    actions,
    followUps,
    invokingActionId,
    cardActionStates,
    role,
    onCardAction,
    onFollowUp,
  } = props;
  const payload = asRecord(card.uiPayload);
  const summaryRec = asRecord(payload.summary);
  const nodes = asArray(payload.nodes);
  const edges = asArray(payload.edges);
  const weakPrereqMap = asRecord(payload.weakPrerequisites);
  const studentName = strVal(payload, "studentName");
  const subjectCode = strVal(payload, "subjectCode");
  const effectiveRole = (strVal(payload, "userRole") || role || "").toLowerCase();
  const isStudent = effectiveRole === "student";

  // Build quick node lookup by id
  const nodeById = new Map<string, Record<string, unknown>>();
  for (const n of nodes) {
    const id = strVal(n, "id");
    if (id) nodeById.set(id, n);
  }

  // Build incoming prerequisite map from edges + weakPrerequisites
  const incomingPrereqs = new Map<string, string[]>();
  const outgoingTargets = new Map<string, string[]>();
  for (const e of edges) {
    const src = strVal(e, "sourceNodeId");
    const dst = strVal(e, "targetNodeId");
    if (!src || !dst) continue;
    const prevIn = incomingPrereqs.get(dst) ?? [];
    if (!prevIn.includes(src)) prevIn.push(src);
    incomingPrereqs.set(dst, prevIn);
    const prevOut = outgoingTargets.get(src) ?? [];
    if (!prevOut.includes(dst)) prevOut.push(dst);
    outgoingTargets.set(src, prevOut);
  }

  // Default selected node: first weak node (or first node overall)
  const defaultSelectedId = (() => {
    const weakNode = nodes.find((n) => strVal(n, "masteryBand") === "weak");
    return strVal(weakNode ?? nodes[0] ?? {}, "id");
  })();
  const [selectedNodeId, setSelectedNodeId] = useState<string>(defaultSelectedId);
  const selectedNode =
    (selectedNodeId ? nodeById.get(selectedNodeId) : undefined) ?? nodes[0] ?? null;
  const activeNodeId = selectedNode ? strVal(selectedNode, "id") : "";

  // Collect direct prerequisite IDs for the active node (from weakPrerequisites + incoming edges)
  const activePrereqIds = (() => {
    if (!activeNodeId) return [] as string[];
    const set = new Set<string>();
    const wp = weakPrereqMap[activeNodeId];
    if (Array.isArray(wp)) {
      for (const item of wp) {
        if (typeof item === "string" && item.trim()) set.add(item.trim());
      }
    }
    for (const src of incomingPrereqs.get(activeNodeId) ?? []) {
      set.add(src);
    }
    return Array.from(set);
  })();
  const activePrereqSet = new Set(activePrereqIds);

  // Build an ordered prerequisite chain (topological order of nodes participating in edges)
  const orderedChainNodes: Record<string, unknown>[] = (() => {
    if (edges.length === 0) return [];
    const participating = new Set<string>();
    for (const e of edges) {
      const s = strVal(e, "sourceNodeId");
      const d = strVal(e, "targetNodeId");
      if (s && nodeById.has(s)) participating.add(s);
      if (d && nodeById.has(d)) participating.add(d);
    }
    const inDegree = new Map<string, number>();
    for (const id of participating) inDegree.set(id, 0);
    for (const e of edges) {
      const s = strVal(e, "sourceNodeId");
      const d = strVal(e, "targetNodeId");
      if (participating.has(s) && participating.has(d)) {
        inDegree.set(d, (inDegree.get(d) ?? 0) + 1);
      }
    }
    const queue = Array.from(participating).filter((id) => (inDegree.get(id) ?? 0) === 0);
    const orderedIds: string[] = [];
    const visited = new Set<string>();
    while (queue.length > 0 && orderedIds.length < 6) {
      const cur = queue.shift()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      orderedIds.push(cur);
      for (const nxt of outgoingTargets.get(cur) ?? []) {
        if (!participating.has(nxt)) continue;
        const deg = (inDegree.get(nxt) ?? 1) - 1;
        inDegree.set(nxt, deg);
        if (deg <= 0 && !visited.has(nxt)) queue.push(nxt);
      }
    }
    for (const id of participating) {
      if (!visited.has(id) && orderedIds.length < 6) orderedIds.push(id);
    }
    return orderedIds
      .map((id) => nodeById.get(id))
      .filter((n): n is Record<string, unknown> => Boolean(n));
  })();

  const chainIdSet = new Set(orderedChainNodes.map((n) => strVal(n, "id")));
  const remainingNodes = nodes.filter((n) => !chainIdSet.has(strVal(n, "id"))).slice(0, 6);

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "知识点总数", value: numVal(summaryRec, "totalNodes", nodes.length) },
          { label: "已掌握", value: numVal(summaryRec, "masteredCount") },
          { label: "薄弱项", value: numVal(summaryRec, "weakCount") },
          { label: "平均掌握度", value: `${Math.round(numVal(summaryRec, "avgPKnow") * 100)}%` },
        ];

  const selectedName = selectedNode ? strVal(selectedNode, "nameZh", "未命名知识点") : "";
  const selectedSubject = selectedNode ? strVal(selectedNode, "subjectZh") || subjectCode : subjectCode;
  const selectedPKnow = selectedNode ? Math.round(numVal(selectedNode, "pKnow") * 100) : 0;
  const selectedBand = selectedNode ? strVal(selectedNode, "masteryBand", "weak") : "weak";
  const selectedMistakes = selectedNode ? numVal(selectedNode, "mistakeCount") : 0;

  const drillDownActions: AgentResultCardAction[] = selectedNode
    ? isStudent
      ? [
          {
            id: `kg-drill-practice-${activeNodeId || "node"}`,
            label: `一键练题：${selectedName}`,
            kind: "invoke_tool",
            variant: "primary",
            payload: {
              toolName: "generate_weak_point_practice",
              args: {
                subject: selectedSubject || "综合",
                knowledgePoint: selectedName,
                questionCount: 3,
              },
            },
          },
          {
            id: `kg-drill-tutor-${activeNodeId || "node"}`,
            label: "苏格拉底辅导",
            kind: "invoke_tool",
            variant: "secondary",
            payload: {
              toolName: "start_or_resume_socratic_tutor",
              args: {
                subject: selectedSubject || "综合",
                knowledgePoint: selectedName,
              },
            },
          },
        ]
      : [
          {
            id: `kg-drill-advice-${activeNodeId || "node"}`,
            label: `获取补弱建议：${selectedName}`,
            kind: "prompt",
            variant: "secondary",
            payload: {
              prompt: `请结合${studentName || "该学生"}在「${selectedName}」（当前掌握度 ${selectedPKnow}%）及其前置薄弱依赖上的表现，给出针对性的复习与辅导建议。`,
            },
          },
        ]
    : [];

  return (
    <Paper
      stock="index-card"
      seed={`genui-kg-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="knowledge_graph_mini"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <GitBranch className="size-4 text-ink-you" />
            <span>{title}</span>
          </h4>
          {summary ? (
            <p className="text-sm text-ink-soft">{summary}</p>
          ) : studentName ? (
            <p className="text-sm text-ink-soft">
              {studentName} 的知识点掌握与先修依赖迷你图谱
            </p>
          ) : null}
        </div>
        <Stamp text="GRAPH" shape="rect" ink="ink-you" w={76} h={26} tilt={-2} seed={`stamp-kg-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

      {nodes.length > 0 ? (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          {/* 左侧：先修依赖拓扑链路与可点击节点 */}
          <div className="flex flex-col justify-between gap-3 rounded-sm border border-line-soft bg-paper-shade/35 p-3 lg:col-span-7">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-xs text-ink-muted">
                <span className="font-medium">先修依赖链路（点击节点下钻）</span>
                {edges.length > 0 ? <span>由浅入深 →</span> : null}
              </div>

              {orderedChainNodes.length > 0 ? (
                <div
                  className="flex flex-wrap items-center gap-1.5"
                  data-kg-dependency-chain="true"
                >
                  {orderedChainNodes.map((node, idx) => {
                    const nid = strVal(node, "id", `chain-${idx}`);
                    const pKnow = Math.round(numVal(node, "pKnow") * 100);
                    const band = strVal(node, "masteryBand", "weak");
                    const isSelected = nid === activeNodeId;
                    const isPrereq = activePrereqSet.has(nid);
                    return (
                      <div key={nid} className="flex items-center gap-1.5">
                        <button
                          type="button"
                          aria-pressed={isSelected}
                          onClick={() => setSelectedNodeId(nid)}
                          data-kg-node-id={nid}
                          data-kg-selected={isSelected ? "true" : "false"}
                          data-kg-prereq-highlight={isPrereq ? "true" : "false"}
                          className={`min-w-[112px] rounded-sm border px-2.5 py-2 text-left transition-[background-color,border-color,transform] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1 ${
                            isSelected
                              ? "border-2 border-ink-you bg-paper shadow-xs ring-2 ring-ink-you/15"
                              : isPrereq
                                ? "border-dashed border-hi bg-hi/5 hover:border-ink-you"
                                : "border-line-soft bg-paper/80 hover:border-ink-you/60"
                          }`}
                        >
                          <div className="truncate text-xs font-semibold text-ink">
                            {strVal(node, "nameZh", "未命名知识点")}
                          </div>
                          <div className="mt-1 flex items-center gap-1">
                            <Badge
                              variant={
                                band === "weak"
                                  ? "destructive"
                                  : band === "mastered"
                                    ? "default"
                                    : "secondary"
                              }
                              className="px-1.5 py-0 text-xs"
                            >
                              {pKnow}% {band === "weak" ? "薄弱" : band === "mastered" ? "已掌握" : "巩固中"}
                            </Badge>
                            {isPrereq ? (
                              <span className="rounded-xs bg-hi/40 px-1 text-xs font-semibold text-ink">
                                前置
                              </span>
                            ) : null}
                          </div>
                        </button>
                        {idx < orderedChainNodes.length - 1 ? (
                          <ArrowRight className="size-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {remainingNodes.length > 0 ? (
                <div className="space-y-1.5">
                  {orderedChainNodes.length > 0 ? (
                    <p className="text-xs text-ink-muted">其他知识点（点击切换诊断）</p>
                  ) : null}
                  {remainingNodes.map((node, idx) => {
                    const nid = strVal(node, "id", `kg-node-${idx}`);
                    const pKnow = Math.round(numVal(node, "pKnow") * 100);
                    const band = strVal(node, "masteryBand", "weak");
                    const isSelected = nid === activeNodeId;
                    const isPrereq = activePrereqSet.has(nid);
                    return (
                      <button
                        key={nid}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => setSelectedNodeId(nid)}
                        data-kg-node-id={nid}
                        data-kg-selected={isSelected ? "true" : "false"}
                        data-kg-prereq-highlight={isPrereq ? "true" : "false"}
                        className={`w-full space-y-1 rounded-sm border px-3 py-2 text-left transition-[background-color,border-color,transform] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1 ${
                          isSelected
                            ? "border-2 border-ink-you bg-paper ring-2 ring-ink-you/15"
                            : isPrereq
                              ? "border-dashed border-hi bg-hi/5"
                              : "border-line-soft bg-paper/70 hover:border-ink-you/60"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                          <span className="font-medium text-ink">
                            {strVal(node, "nameZh", "未命名知识点")}
                            {strVal(node, "subjectZh") ? (
                              <span className="ml-1.5 text-xs text-ink-muted">
                                · {strVal(node, "subjectZh")}
                              </span>
                            ) : null}
                          </span>
                          <Badge
                            variant={
                              band === "weak"
                                ? "destructive"
                                : band === "mastered"
                                  ? "default"
                                  : "secondary"
                            }
                          >
                            {band === "weak" ? "薄弱" : band === "mastered" ? "已掌握" : "巩固中"} {pKnow}%
                          </Badge>
                        </div>
                        <Progress
                          value={pKnow}
                          size="sm"
                          tone={band === "weak" ? "hi" : band === "mastered" ? "green" : "marker"}
                          aria-label={`${strVal(node, "nameZh")} 掌握度`}
                        />
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>

            {edges.length > 0 ? (
              <p className="flex items-center gap-1.5 text-xs text-ink-muted">
                <Info className="size-3.5 shrink-0 text-ink-you" />
                <span>已识别 {edges.length} 条先修知识依赖链路，建议优先补齐前置薄弱节点。</span>
              </p>
            ) : null}
          </div>

          {/* 右侧：选中节点下钻诊断抽屉 */}
          {selectedNode ? (
            <div
              className="flex flex-col justify-between gap-3 rounded-sm border border-line-soft bg-paper p-3 lg:col-span-5"
              data-kg-drilldown="true"
            >
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h5 className="text-sm font-semibold text-ink">当前选中：{selectedName}</h5>
                  <Badge variant={selectedMistakes > 0 ? "destructive" : "secondary"}>
                    关联错题 {selectedMistakes} 道
                  </Badge>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs text-ink-muted">
                    <span>掌握度评估</span>
                    <span className="font-medium text-ink">
                      {selectedPKnow}%（{selectedBand === "weak" ? "薄弱" : selectedBand === "mastered" ? "已掌握" : "巩固中"}）
                    </span>
                  </div>
                  <Progress
                    value={selectedPKnow}
                    size="sm"
                    tone={selectedBand === "weak" ? "hi" : selectedBand === "mastered" ? "green" : "marker"}
                    aria-label={`${selectedName} 掌握度`}
                  />
                </div>

                <div className="rounded-sm border border-line-soft bg-paper-shade/40 p-2.5 text-xs">
                  <p className="mb-1 font-medium text-ink-muted">诊断溯源</p>
                  {activePrereqIds.length > 0 ? (
                    <p className="leading-relaxed text-ink">
                      前置薄弱依赖：
                      {activePrereqIds
                        .map((pid) => {
                          const pn = nodeById.get(pid);
                          if (!pn) return pid;
                          return `${strVal(pn, "nameZh", pid)} (${Math.round(numVal(pn, "pKnow") * 100)}%)`;
                        })
                        .join("、")}
                    </p>
                  ) : (
                    <p className="leading-relaxed text-ink-soft">
                      该节点暂无直接前置薄弱依赖，可围绕当前知识点开展专项巩固。
                    </p>
                  )}
                </div>
              </div>

              {drillDownActions.length > 0 ? (
                <div className="flex flex-col gap-1.5" data-kg-drilldown-actions="true">
                  {drillDownActions.map((act) => (
                    <CardActionButton
                      key={act.id}
                      card={card}
                      cardId={cardId}
                      action={act}
                      invokingActionId={invokingActionId}
                      cardActionStates={cardActionStates}
                      onCardAction={onCardAction}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        cardActionStates={cardActionStates}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}

const LEAVE_STATUS_LABELS: Record<
  string,
  { label: string; variant: "destructive" | "secondary" | "outline" }
> = {
  pending: { label: "待审批", variant: "destructive" },
  awaiting_confirmation: { label: "待确认", variant: "outline" },
  approved: { label: "已批准", variant: "secondary" },
  rejected: { label: "已驳回", variant: "outline" },
  cancelled: { label: "已取消", variant: "outline" },
  canceled: { label: "已取消", variant: "outline" },
  completed: { label: "已处理", variant: "secondary" },
};

export function resolveLeaveStatusDisplay(status: string): {
  label: string;
  variant: "destructive" | "secondary" | "outline";
} {
  const normalized = status.trim().toLowerCase();
  return LEAVE_STATUS_LABELS[normalized] ?? { label: status, variant: "secondary" };
}

// 3. approval_and_reminder_list
function ApprovalAndReminderListCard(props: AgentCardRendererProps) {
  const {
    card,
    cardId,
    title,
    summary,
    sources,
    actions,
    followUps,
    invokingActionId,
    cardActionStates,
    onCardAction,
    onFollowUp,
  } = props;
  const ctxStates = useContext(CardActionStatesContext);
  const resolvedStates = cardActionStates ?? ctxStates;
  const payload = asRecord(card.uiPayload);
  const leaves = asArray(payload.leaves);
  const announcements = asArray(payload.announcements);

  return (
    <Paper
      stock="index-card"
      seed={`genui-approval-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="approval_and_reminder_list"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <ClipboardCheck className="size-4 text-ink-you" />
            <span>{title}</span>
          </h4>
          {summary ? <p className="text-sm text-ink-soft">{summary}</p> : null}
        </div>
        <Stamp text="APPROVAL" shape="rect" ink="ink-you" w={90} h={26} tilt={-2} seed={`stamp-appr-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={props.metrics} />

      {leaves.length > 0 ? (
        <div className="space-y-2">
          <p className="text-xs font-medium text-ink-muted">请假审批清单（{leaves.length}）</p>
          {leaves.map((lv, idx) => {
            const itemActions = parseEmbeddedActions(lv.actions);
            const rawStatus = strVal(lv, "status", "pending");
            let effectiveStatus = rawStatus;
            for (const act of itemActions) {
              const stLock = resolvedStates?.[buildCardActionKey(cardId, act.id)];
              if (stLock?.status === "completed") {
                effectiveStatus = stLock.decision || "completed";
                break;
              }
              if (stLock?.status === "awaiting_confirmation") {
                effectiveStatus = "awaiting_confirmation";
              }
            }
            const statusDisplay = resolveLeaveStatusDisplay(effectiveStatus);
            return (
              <div
                key={strVal(lv, "requestId", `lv-${idx}`)}
                className="flex flex-wrap items-start justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/35 px-3 py-2 text-sm"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-ink">{strVal(lv, "studentName", "学生")}</span>
                    <Badge variant="outline">{strVal(lv, "leaveType", "请假")}</Badge>
                    <Badge variant={statusDisplay.variant} data-leave-status={effectiveStatus}>
                      {statusDisplay.label}
                    </Badge>
                  </div>
                  <p className="text-xs text-ink-muted">
                    {strVal(lv, "startDate")} ~ {strVal(lv, "endDate")} · {strVal(lv, "reason", "无事由说明")}
                  </p>
                </div>
                {itemActions.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {itemActions.map((act) => (
                      <CardActionButton
                        key={act.id}
                        card={card}
                        cardId={cardId}
                        action={act}
                        invokingActionId={invokingActionId}
                        cardActionStates={resolvedStates}
                        onCardAction={onCardAction}
                        compact
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {announcements.length > 0 ? (
        <div className="space-y-2">
          <p className="text-xs font-medium text-ink-muted">公告回执催读（{announcements.length}）</p>
          {announcements.map((ann, idx) => {
            const itemActions = parseEmbeddedActions(ann.actions);
            const ack = numVal(ann, "acknowledgedCount");
            const total = numVal(ann, "totalParents");
            const unread = numVal(ann, "unreadParents");
            const pct = total > 0 ? Math.round((ack / total) * 100) : 100;
            return (
              <div
                key={strVal(ann, "announcementId", `ann-${idx}`)}
                className="space-y-1.5 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-2 text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-ink">{strVal(ann, "titleZh", "班级公告")}</span>
                  <div className="flex items-center gap-1.5">
                    <Badge variant={unread > 0 ? "destructive" : "secondary"}>
                      已读 {ack}/{total}
                    </Badge>
                    {itemActions.map((act) => (
                      <CardActionButton
                        key={act.id}
                        card={card}
                        cardId={cardId}
                        action={act}
                        invokingActionId={invokingActionId}
                        cardActionStates={resolvedStates}
                        onCardAction={onCardAction}
                        compact
                      />
                    ))}
                  </div>
                </div>
                <Progress value={pct} size="sm" tone={unread > 0 ? "marker" : "green"} aria-label="公告已读率" />
              </div>
            );
          })}
        </div>
      ) : null}

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        cardActionStates={resolvedStates}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}

// 4. gradebook_distribution_chart
function GradebookDistributionChartCard(props: AgentCardRendererProps) {
  const { card, cardId, title, summary, sources, actions, followUps, invokingActionId, onCardAction, onFollowUp } =
    props;
  const payload = asRecord(card.uiPayload);
  const bands = asArray(payload.bands);
  const atRiskStudents = asArray(payload.atRiskStudents);
  const weakPoints = asArray<unknown>(payload.weakPoints);

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "班级均分", value: numVal(payload, "averagePercent"), unit: "%" },
          { label: "中位数", value: numVal(payload, "medianPercent"), unit: "%" },
          { label: "及格率", value: numVal(payload, "passRatePercent"), unit: "%" },
          { label: "参评人数", value: numVal(payload, "evaluatedCount") },
        ];

  return (
    <Paper
      stock="index-card"
      seed={`genui-gb-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="gradebook_distribution_chart"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <BarChart3 className="size-4 text-ink-you" />
            <span>{title}</span>
          </h4>
          {summary ? <p className="text-sm text-ink-soft">{summary}</p> : null}
        </div>
        <Stamp text="GRADEBOOK" shape="rect" ink="ink-you" w={96} h={26} tilt={-2} seed={`stamp-gb-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

      {bands.length > 0 ? (
        <div className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/30 p-3">
          <p className="text-xs font-medium text-ink-muted">分数段分布</p>
          {bands.map((band, bi) => {
            const pct = numVal(band, "percent");
            const tone = strVal(band, "tone");
            return (
              <div key={strVal(band, "key", `band-${bi}`)} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-ink">{strVal(band, "label", strVal(band, "key"))}</span>
                  <span className="text-ink-muted">
                    {numVal(band, "count")} 人（{pct}%）
                  </span>
                </div>
                <Progress
                  value={pct}
                  size="sm"
                  tone={tone === "danger" ? "hi" : tone === "success" ? "green" : "marker"}
                  aria-label={strVal(band, "label")}
                />
              </div>
            );
          })}
        </div>
      ) : null}

      {atRiskStudents.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-ink-muted">预警关注学生（{atRiskStudents.length}）</p>
          {atRiskStudents.map((stu, idx) => {
            const drillAction = parseSingleEmbeddedAction(stu.action);
            return (
              <div
                key={strVal(stu, "studentId", `risk-${idx}`)}
                className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/35 px-3 py-1.5 text-sm"
              >
                <div className="flex items-center gap-2">
                  <AlertTriangle className="size-3.5 text-red" />
                  <span className="font-medium text-ink">{strVal(stu, "displayName")}</span>
                  <Badge variant="destructive">{numVal(stu, "average")} 分</Badge>
                </div>
                {drillAction ? (
                  <CardActionButton
                    card={card}
                    cardId={cardId}
                    action={drillAction}
                    invokingActionId={invokingActionId}
                    onCardAction={onCardAction}
                    compact
                  />
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {weakPoints.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-ink-muted">薄弱知识点：</span>
          {weakPoints.map((wp, wi) => {
            const label =
              typeof wp === "string"
                ? wp
                : strVal(asRecord(wp), "nameZh") || strVal(asRecord(wp), "knowledgePoint") || strVal(asRecord(wp), "label");
            if (!label) return null;
            return (
              <Badge key={`wp-${wi}`} variant="outline">
                {label}
              </Badge>
            );
          })}
        </div>
      ) : null}

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}

// 5. practice_and_mistake_interactive
function PracticeAndMistakeInteractiveCard(props: AgentCardRendererProps) {
  const { card, cardId, title, summary, sources, actions, followUps, invokingActionId, onCardAction, onFollowUp } =
    props;
  const payload = asRecord(card.uiPayload);
  const mode = strVal(payload, "mode", "practice");
  const questions = asArray(payload.questions);
  const mistakes = asArray(payload.mistakes);
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});

  const toggleReveal = (id: string) => {
    setRevealedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <Paper
      stock="paper"
      rules="ruled"
      seed={`genui-pm-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="practice_and_mistake_interactive"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <BookMarked className="size-4 text-marker" />
            <span>{title}</span>
          </h4>
          {summary ? <p className="text-sm text-ink-soft">{summary}</p> : null}
        </div>
        <Stamp
          text={mode === "mistake_review" ? "MISTAKE" : "PRACTICE"}
          shape="rect"
          ink="ink-you"
          w={88}
          h={26}
          tilt={-2}
          seed={`stamp-pm-${cardId}`}
        />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={props.metrics} />

      {mode === "practice" && questions.length > 0 ? (
        <div className="space-y-2.5">
          {questions.map((q, idx) => {
            const qid = strVal(q, "id", `q-${idx}`);
            const options = asArray<string>(q.options);
            const addMistake = parseSingleEmbeddedAction(q.addMistakeAction);
            const revealed = Boolean(revealedIds[qid]);
            return (
              <div
                key={qid}
                className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/30 p-3 text-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="font-medium text-ink">
                    第 {numVal(q, "index", idx + 1)} 题 · {strVal(q, "prompt")}
                  </p>
                  <Badge variant="secondary">{numVal(q, "points", 10)} 分</Badge>
                </div>
                {options.length > 0 ? (
                  <ul className="space-y-1 pl-3 text-xs text-ink-soft">
                    {options.map((opt, oi) => (
                      <li key={`${qid}-opt-${oi}`}>{opt}</li>
                    ))}
                  </ul>
                ) : null}
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    onClick={() => toggleReveal(qid)}
                  >
                    <HelpCircle className="size-3.5" />
                    <span>{revealed ? "收起解析" : "查看提示与答案"}</span>
                  </Button>
                  {addMistake ? (
                    <CardActionButton
                      card={card}
                      cardId={cardId}
                      action={addMistake}
                      invokingActionId={invokingActionId}
                      onCardAction={onCardAction}
                      compact
                    />
                  ) : null}
                </div>
                {revealed ? (
                  <Callout direction="left" tone="green" arrow={false} seed={`callout-q-${qid}`}>
                    {strVal(q, "hint") ? `提示：${strVal(q, "hint")} · ` : ""}
                    参考答案：{strVal(q, "referenceAnswer", "略")}
                    {strVal(q, "explanation") ? `（${strVal(q, "explanation")}）` : ""}
                  </Callout>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {mode !== "practice" && mistakes.length > 0 ? (
        <div className="space-y-2.5">
          {mistakes.map((m, idx) => {
            const mid = strVal(m, "id", `m-${idx}`);
            const ratingActions = parseEmbeddedActions(m.ratingActions);
            return (
              <div
                key={mid}
                className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/30 p-3 text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-ink">
                    {strVal(m, "knowledgePoint", "错题复盘")}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {strVal(m, "subject") ? <Badge variant="outline">{strVal(m, "subject")}</Badge> : null}
                    <Badge variant="secondary">已复习 {numVal(m, "reps")} 次</Badge>
                  </div>
                </div>
                <p className="text-sm text-ink-soft">{strVal(m, "questionText")}</p>
                {strVal(m, "errorReason") ? (
                  <p className="text-xs text-ink-muted">错因记录：{strVal(m, "errorReason")}</p>
                ) : null}
                {ratingActions.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-ink-muted">FSRS 掌握自评：</span>
                    {ratingActions.map((act) => (
                      <CardActionButton
                        key={act.id}
                        card={card}
                        cardId={cardId}
                        action={act}
                        invokingActionId={invokingActionId}
                        onCardAction={onCardAction}
                        compact
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}

// 6. assignment_grading_list
function AssignmentGradingListCard(props: AgentCardRendererProps) {
  const { card, cardId, title, summary, sources, actions, followUps, invokingActionId, onCardAction, onFollowUp } =
    props;
  const payload = asRecord(card.uiPayload);
  const assignment = asRecord(payload.assignment);
  const counts = asRecord(payload.counts);
  const submissions = asArray(payload.submissions);

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "已批改", value: numVal(counts, "graded") },
          { label: "待批改", value: numVal(counts, "submitted") },
          { label: "已打回", value: numVal(counts, "returned") },
          { label: "未提交", value: numVal(counts, "pending") },
        ];

  return (
    <Paper
      stock="index-card"
      seed={`genui-asg-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="assignment_grading_list"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <GraduationCap className="size-4 text-ink-you" />
            <span>{strVal(assignment, "titleZh", title)}</span>
          </h4>
          {summary ? <p className="text-sm text-ink-soft">{summary}</p> : null}
        </div>
        <Stamp text="GRADING" shape="rect" ink="ink-you" w={86} h={26} tilt={-2} seed={`stamp-asg-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

      {submissions.length > 0 ? (
        <ScrollCueContainer direction="horizontal">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>学生</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>得分 / AI 建议</TableHead>
                <TableHead>快捷操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {submissions.map((sub, idx) => {
                const subActions = parseEmbeddedActions(sub.actions);
                const status = strVal(sub, "status", "pending");
                return (
                  <TableRow key={strVal(sub, "submissionId", `sub-${idx}`)}>
                    <TableCell className="font-medium">{strVal(sub, "studentName", "学生")}</TableCell>
                    <TableCell>
                      <Badge variant={status === "graded" ? "default" : status === "pending" ? "destructive" : "secondary"}>
                        {status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs text-ink-muted">
                      {sub.score !== undefined && sub.score !== null ? `${String(sub.score)} 分` : "待评分"}
                      {sub.aiSuggestedScore !== undefined ? ` · AI 建议 ${String(sub.aiSuggestedScore)} 分` : ""}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1.5">
                        {subActions.map((act) => (
                          <CardActionButton
                            key={act.id}
                            card={card}
                            cardId={cardId}
                            action={act}
                            invokingActionId={invokingActionId}
                            onCardAction={onCardAction}
                            compact
                          />
                        ))}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </ScrollCueContainer>
      ) : null}

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}

// 7. student_profile_360
function StudentProfile360Card(props: AgentCardRendererProps) {
  const { card, cardId, title, summary, sources, actions, followUps, invokingActionId, onCardAction, onFollowUp } =
    props;
  const payload = asRecord(card.uiPayload);
  const attendance = asRecord(payload.attendance);
  const recentScores = asArray(payload.recentScores);
  const weakNodes = asArray(payload.weakNodes);
  const guardians = asArray(payload.guardians);

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "正常出勤", value: numVal(attendance, "present") },
          { label: "迟到 / 缺勤", value: `${numVal(attendance, "late")}/${numVal(attendance, "absent")}` },
          { label: "近期作业", value: recentScores.length },
          { label: "薄弱知识点", value: weakNodes.length },
        ];

  return (
    <Paper
      stock="index-card"
      seed={`genui-p360-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="student_profile_360"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <UserCheck className="size-4 text-ink-you" />
            <span>
              {title}
              {strVal(payload, "studentName") ? ` · ${strVal(payload, "studentName")}` : ""}
            </span>
          </h4>
          {summary ? (
            <p className="text-sm text-ink-soft">{summary}</p>
          ) : strVal(payload, "className") ? (
            <p className="text-sm text-ink-soft">{strVal(payload, "className")} 360° 综合学情画像</p>
          ) : null}
        </div>
        <Stamp text="360°" shape="rect" ink="ink-you" w={72} h={26} tilt={-2} seed={`stamp-p360-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

      {weakNodes.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-ink-muted">薄弱知识点：</span>
          {weakNodes.map((n, ni) => (
            <Badge key={strVal(n, "id", `wn-${ni}`)} variant="destructive">
              {strVal(n, "nameZh")} ({Math.round(numVal(n, "pKnow") * 100)}%)
            </Badge>
          ))}
        </div>
      ) : null}

      {recentScores.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-ink-muted">近期成绩走势</p>
          {recentScores.slice(0, 5).map((sc, si) => (
            <div
              key={strVal(sc, "assignmentId", `sc-${si}`)}
              className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-1.5 text-sm"
            >
              <span className="text-ink">{strVal(sc, "titleZh", "近期作业")}</span>
              <Badge variant="secondary">
                {sc.score !== undefined && sc.score !== null ? String(sc.score) : "—"} / {String(sc.maxScore ?? 100)}
              </Badge>
            </div>
          ))}
        </div>
      ) : null}

      {guardians.length > 0 ? (
        <p className="text-xs text-ink-muted">
          绑定家长：{guardians.map((g) => strVal(g, "displayName", "家长")).join("、")}
        </p>
      ) : null}

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}

// 8. question_analytics
function QuestionAnalyticsCard(props: AgentCardRendererProps) {
  const { card, cardId, title, summary, sources, actions, followUps, invokingActionId, onCardAction, onFollowUp } =
    props;
  const payload = asRecord(card.uiPayload);
  const questions = asArray(payload.questions);
  const knowledgePoints = asArray<string>(payload.knowledgePoints);

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "提交份数", value: numVal(payload, "totalSubmissions") },
          { label: "题目总数", value: numVal(payload, "totalQuestions", questions.length) },
          { label: "低得分题", value: numVal(payload, "lowScoreCount") },
        ];

  return (
    <Paper
      stock="index-card"
      seed={`genui-qa-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="question_analytics"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <BarChart3 className="size-4 text-ink-you" />
            <span>{strVal(payload, "titleZh", title)}</span>
          </h4>
          {summary ? <p className="text-sm text-ink-soft">{summary}</p> : null}
        </div>
        <Stamp text="ANALYTICS" shape="rect" ink="ink-you" w={96} h={26} tilt={-2} seed={`stamp-qa-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

      {knowledgePoints.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-ink-muted">涉及知识点：</span>
          {knowledgePoints.map((kp, i) => (
            <Badge key={`qa-kp-${i}`} variant="outline">
              {kp}
            </Badge>
          ))}
        </div>
      ) : null}

      {questions.length > 0 ? (
        <div className="space-y-2">
          {questions.slice(0, 8).map((q, idx) => {
            const rate = numVal(q, "scoreRate");
            const distractor = strVal(q, "mostConfusingDistractor");
            return (
              <div
                key={strVal(q, "questionId", `qa-q-${idx}`)}
                className="space-y-1 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-2 text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-ink">
                    第 {numVal(q, "index", idx + 1)} 题 · {strVal(q, "prompt")}
                  </span>
                  <Badge variant={rate < 60 ? "destructive" : "secondary"}>得分率 {rate}%</Badge>
                </div>
                <Progress value={rate} size="sm" tone={rate < 60 ? "hi" : "green"} aria-label="题目得分率" />
                {distractor ? (
                  <p className="text-xs text-ink-muted">高频干扰项：{distractor}</p>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}

// 9. question_bank
function QuestionBankCard(props: AgentCardRendererProps) {
  const { card, cardId, title, summary, sources, actions, followUps, invokingActionId, onCardAction, onFollowUp } =
    props;
  const payload = asRecord(card.uiPayload);
  const questions = asArray(payload.questions);

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "匹配总数", value: numVal(payload, "totalCount", questions.length) },
          { label: "当前展示", value: numVal(payload, "displayCount", questions.length) },
          { label: "涉及学科", value: numVal(payload, "subjectCount") },
        ];

  return (
    <Paper
      stock="index-card"
      seed={`genui-qb-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="question_bank"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <BookOpenCheck className="size-4 text-ink-you" />
            <span>{title}</span>
          </h4>
          {summary ? <p className="text-sm text-ink-soft">{summary}</p> : null}
        </div>
        <Stamp text="BANK" shape="rect" ink="ink-you" w={76} h={26} tilt={-2} seed={`stamp-qb-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

      {questions.length > 0 ? (
        <div className="space-y-2">
          {questions.slice(0, 8).map((q, idx) => {
            const kps = asArray<string>(q.knowledgePoints);
            return (
              <div
                key={strVal(q, "id", `qb-${idx}`)}
                className="space-y-1 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-2 text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-ink">{strVal(q, "prompt")}</span>
                  <div className="flex items-center gap-1.5">
                    {strVal(q, "difficulty") ? <Badge variant="secondary">{strVal(q, "difficulty")}</Badge> : null}
                    <Badge variant="outline">复用 {numVal(q, "usageCount")} 次</Badge>
                  </div>
                </div>
                {kps.length > 0 ? (
                  <div className="flex flex-wrap gap-1">
                    {kps.map((kp, ki) => (
                      <Badge key={`qb-kp-${idx}-${ki}`} variant="outline" className="text-xs font-normal">
                        {kp}
                      </Badge>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}

// 10. companion_overview
function CompanionOverviewCard(props: AgentCardRendererProps) {
  const { card, cardId, title, summary, sources, actions, followUps, invokingActionId, onCardAction, onFollowUp } =
    props;
  const payload = asRecord(card.uiPayload);
  const childName = strVal(payload, "childName", "孩子");
  const todayTimetable = asArray(payload.todayTimetable);
  const actionableAssignments = asArray(payload.actionableAssignments);
  const weakKnowledgePoints = asArray(payload.weakKnowledgePoints);

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "在读班级", value: numVal(payload, "enrolledCount") },
          { label: "近期出勤", value: numVal(payload, "attendanceRate"), unit: "%" },
          { label: "待关注作业", value: actionableAssignments.length },
          { label: "成长周报", value: numVal(payload, "reportCount") },
        ];

  return (
    <Paper
      stock="paper"
      rules="ruled"
      seed={`genui-comp-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="companion_overview"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <HeartHandshake className="size-4 text-green" />
            <span>{title}</span>
          </h4>
          {summary ? (
            <p className="text-sm leading-relaxed text-ink-soft">
              <Highlight tone="yellow" cover="under" seed={`comp-hi-${cardId}`}>
                {summary}
              </Highlight>
            </p>
          ) : (
            <p className="text-sm text-ink-soft">{childName} 今日学习与温和陪伴概览</p>
          )}
        </div>
        <Stamp text="COMPANION" shape="rect" ink="green" w={98} h={26} tilt={-2} seed={`stamp-comp-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

      {todayTimetable.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-ink-muted">今日课程：</span>
          {todayTimetable.slice(0, 6).map((slot, si) => (
            <Badge key={`comp-tt-${si}`} variant="secondary">
              {strVal(slot, "subject", "课程")}
              {strVal(slot, "startTime") ? ` ${strVal(slot, "startTime")}` : ""}
            </Badge>
          ))}
        </div>
      ) : null}

      {actionableAssignments.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-ink-muted">待完成作业提醒</p>
          {actionableAssignments.slice(0, 4).map((asg, ai) => (
            <div
              key={strVal(asg, "id", `comp-asg-${ai}`)}
              className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-1.5 text-sm"
            >
              <span className="flex items-center gap-1.5 text-ink">
                <CheckCircle2 className="size-3.5 text-green" />
                <span>{strVal(asg, "titleZh", strVal(asg, "title", "作业"))}</span>
              </span>
              {strVal(asg, "dueAt") ? <Badge variant="outline">{strVal(asg, "dueAt")}</Badge> : null}
            </div>
          ))}
        </div>
      ) : null}

      {weakKnowledgePoints.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-ink-muted">温和巩固方向：</span>
          {weakKnowledgePoints.slice(0, 5).map((kp, ki) => (
            <Badge key={`comp-kp-${ki}`} variant="outline">
              {strVal(kp, "nameZh", strVal(kp, "knowledgePoint", "知识点"))}
            </Badge>
          ))}
        </div>
      ) : null}

      <Callout direction="left" tone="green" arrow={false} seed={`callout-comp-${cardId}`}>
        低焦虑温和陪伴建议：先肯定孩子今天的努力，再轻松陪伴完成 1 个小目标。
      </Callout>

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}

// 11. behavior_praise
function BehaviorPraiseCard(props: AgentCardRendererProps) {
  const { card, cardId, title, summary, sources, actions, followUps, invokingActionId, onCardAction, onFollowUp } =
    props;
  const payload = asRecord(card.uiPayload);
  const logs = asArray(payload.logs);

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "累计积分", value: numVal(payload, "totalPoints") },
          { label: "课堂表扬", value: numVal(payload, "positiveCount") },
          { label: "待改进项", value: numVal(payload, "needsWorkCount") },
        ];

  return (
    <StickyNote
      color="yellow"
      seed={`genui-praise-${cardId}`}
      tilt={false}
      className="w-full max-w-none"
      data-genui-component="behavior_praise"
    >
      <StickyNoteTitle className="flex flex-wrap items-center justify-between gap-2 text-base font-bold">
        <span className="flex items-center gap-1.5">
          <Award className="size-4 text-marker" />
          <span>{title}</span>
        </span>
        <Seal
          variant="starburst"
          text="STAR"
          tone="marker"
          size={34}
          seed={`genui-praise-seal-${cardId}`}
          decorative
        />
      </StickyNoteTitle>
      <StickyNoteContent className="space-y-3 text-sm leading-relaxed">
        {summary ? <p>{summary}</p> : null}

        <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

        {logs.length > 0 ? (
          <ul className="space-y-1.5">
            {logs.slice(0, 8).map((log, idx) => {
              const delta = numVal(log, "delta");
              return (
                <li
                  key={strVal(log, "id", `praise-log-${idx}`)}
                  className="flex flex-wrap items-start justify-between gap-2 rounded-sm border border-line-soft bg-paper/60 px-2.5 py-1.5"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <span className="font-medium text-ink">· {strVal(log, "labelZh", "课堂表扬")}</span>
                    {strVal(log, "comment") ? (
                      <p className="text-xs text-ink-soft">{strVal(log, "comment")}</p>
                    ) : null}
                    <p className="text-xs text-ink-muted">
                      {[strVal(log, "teacherName"), strVal(log, "className")].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <Badge variant={delta >= 0 ? "secondary" : "outline"}>
                    {delta >= 0 ? `+${delta}` : String(delta)} 分
                  </Badge>
                </li>
              );
            })}
          </ul>
        ) : null}

        <CardActionsAndFollowUps
          card={card}
          cardId={cardId}
          actions={actions}
          followUps={followUps}
          invokingActionId={invokingActionId}
          onCardAction={onCardAction}
          onFollowUp={onFollowUp}
        />
      </StickyNoteContent>
      {sources.length > 0 ? (
        <StickyNoteFooter className="flex flex-wrap items-center gap-1.5 pt-2 text-xs text-ink-muted">
          <span>来源：{sources.join(" · ")}</span>
        </StickyNoteFooter>
      ) : null}
    </StickyNote>
  );
}

// 12. timetable_overrides
function TimetableOverridesCard(props: AgentCardRendererProps) {
  const { card, cardId, title, summary, sources, actions, followUps, invokingActionId, onCardAction, onFollowUp } =
    props;
  const payload = asRecord(card.uiPayload);
  const overrides = asArray(payload.overrides);
  const fromDate = strVal(payload, "fromDate");
  const toDate = strVal(payload, "toDate");

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "变动总数", value: numVal(payload, "totalCount", overrides.length) },
          { label: "调/代课", value: numVal(payload, "adjustCount") },
          { label: "停课", value: numVal(payload, "cancelCount") },
        ];

  return (
    <Paper
      stock="index-card"
      seed={`genui-tov-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="timetable_overrides"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <CalendarClock className="size-4 text-ink-you" />
            <span>{title}</span>
          </h4>
          {summary ? (
            <p className="text-sm text-ink-soft">{summary}</p>
          ) : fromDate || toDate ? (
            <p className="text-sm text-ink-soft">
              周期：{fromDate || "—"} 至 {toDate || "—"}
            </p>
          ) : null}
        </div>
        <Stamp text="OVERRIDE" shape="rect" ink="ink-you" w={90} h={26} tilt={-2} seed={`stamp-tov-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

      {overrides.length > 0 ? (
        <ScrollCueContainer direction="horizontal">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>日期</TableHead>
                <TableHead>类型</TableHead>
                <TableHead>课程 / 时段</TableHead>
                <TableHead>说明</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {overrides.map((ov, idx) => {
                const isCancel = strVal(ov, "overrideType").toLowerCase().includes("cancel");
                return (
                  <TableRow key={strVal(ov, "id", `ov-${idx}`)}>
                    <TableCell className="font-medium">{strVal(ov, "overrideDate", "—")}</TableCell>
                    <TableCell>
                      <Badge variant={isCancel ? "destructive" : "secondary"}>
                        {strVal(ov, "typeLabel", strVal(ov, "overrideType", "调整"))}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs text-ink">
                      {strVal(ov, "subject", "课程")}
                      {strVal(ov, "startTime") ? ` (${strVal(ov, "startTime")}–${strVal(ov, "endTime")})` : ""}
                    </TableCell>
                    <TableCell className="text-xs text-ink-muted">
                      {strVal(ov, "reason") ||
                        [strVal(ov, "teacherName"), strVal(ov, "room")].filter(Boolean).join(" / ") ||
                        "—"}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </ScrollCueContainer>
      ) : (
        <p className="text-xs text-ink-muted">当前周期暂无临时调代课或停课记录，按常规课表上课即可。</p>
      )}

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}

// 13. subject_tool（历史学科教具 GenUI 卡片只读兼容视图，按需懒加载且不再拉起全局工作台弹窗）
function SubjectToolGenUICard(props: AgentCardRendererProps) {
  const { card, cardId, title, summary, sources, actions, followUps, invokingActionId, onCardAction, onFollowUp } =
    props;
  const payload = asRecord(card.uiPayload);
  const toolId = (strVal(payload, "toolId") || strVal(payload, "tool_id")) as SubjectToolId;
  const resolvedTitle = strVal(payload, "title", title);
  const subject = strVal(payload, "subject") || undefined;
  const caption = strVal(payload, "caption") || summary || "";
  const guidingQuestion = strVal(payload, "guidingQuestion") || strVal(payload, "guiding_question");
  const initialState =
    payload.initialState && typeof payload.initialState === "object" && !Array.isArray(payload.initialState)
      ? (payload.initialState as Record<string, unknown>)
      : payload.initial_state && typeof payload.initial_state === "object" && !Array.isArray(payload.initial_state)
        ? (payload.initial_state as Record<string, unknown>)
        : undefined;

  return (
    <Paper
      stock="index-card"
      seed={`genui-st-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="subject_tool"
      data-subject-tool-card-id={toolId || "unknown"}
    >
      {caption ? <p className="text-sm leading-relaxed text-ink-soft">{caption}</p> : null}

      {toolId ? (
        <Suspense
          fallback={
            <div className="flex min-h-24 items-center justify-center gap-2 rounded-sm border border-dashed border-line-soft bg-paper-shade/40 p-4 text-xs text-ink-muted">
              <Loader2 className="size-4 animate-spin text-ink-you motion-reduce:animate-none" />
              <span>正在按需加载历史教具只读视图...</span>
            </div>
          }
        >
          <LazySubjectToolHost
            toolId={toolId}
            title={resolvedTitle}
            subject={subject}
            mode="readonly"
            initialState={initialState}
          />
        </Suspense>
      ) : (
        <div className="rounded-sm border border-dashed border-line-soft bg-paper-shade/40 p-3 text-xs text-ink-muted">
          学科教具卡片缺少有效的 toolId 参数，无法加载对应只读视图。
        </div>
      )}

      {guidingQuestion ? (
        <Callout direction="left" tone="marker" arrow={false} seed={`callout-st-${cardId}`}>
          <span className="font-medium">探究思考：</span>
          {guidingQuestion}
        </Callout>
      ) : null}

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}

// 14. lesson_plan_card
function LessonPlanCard(props: AgentCardRendererProps) {
  const {
    card,
    cardId,
    title,
    summary,
    sources,
    actions,
    followUps,
    invokingActionId,
    cardActionStates,
    onCardAction,
    onFollowUp,
  } = props;
  const payload = asRecord(card.uiPayload);
  const stageLabel = strVal(payload, "stageLabel", "初中");
  const gradeLevel = numVal(payload, "gradeLevel");
  const subject = strVal(payload, "subject", "学科");
  const topic = strVal(payload, "topic", title);
  const durationMinutes = numVal(payload, "durationMinutes", 45);
  const objectives = asArray<string>(payload.objectives).filter((s) => typeof s === "string" && s.trim());
  const keyPoints = asArray<string>(payload.keyPoints).filter((s) => typeof s === "string" && s.trim());
  const difficultPoints = asArray<string>(payload.difficultPoints).filter((s) => typeof s === "string" && s.trim());
  const teachingFlow = asArray(payload.teachingFlow);
  const exercises = asArray(payload.differentiatedExercises);
  const notes = strVal(payload, "notes");

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "学段/年级", value: gradeLevel > 0 ? `${stageLabel} · ${gradeLevel}年级` : stageLabel },
          { label: "学科", value: subject },
          { label: "课时时长", value: durationMinutes, unit: "分钟" },
          { label: "教学环节", value: teachingFlow.length },
        ];

  return (
    <Paper
      stock="index-card"
      seed={`genui-lp-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="lesson_plan_card"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <FileText className="size-4 text-green" />
            <span>{title || `教案：《${topic}》`}</span>
          </h4>
          {summary ? (
            <p className="text-sm text-ink-soft">{summary}</p>
          ) : (
            <p className="text-xs text-ink-muted">
              {stageLabel} · {gradeLevel > 0 ? `${gradeLevel} 年级 · ` : ""}
              {subject} · {durationMinutes} 分钟
            </p>
          )}
        </div>
        <Stamp text="LESSON" shape="rect" ink="green" w={82} h={26} tilt={-2} seed={`stamp-lp-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

      {objectives.length > 0 ? (
        <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-3 text-sm">
          <p className="mb-1.5 text-xs font-semibold text-ink-muted">教学目标（{objectives.length}）</p>
          <ul className="space-y-1 text-xs leading-relaxed text-ink">
            {objectives.map((obj, idx) => (
              <li key={`${cardId}-obj-${idx}`} className="flex items-start gap-1.5">
                <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-green" />
                <span>{obj}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {keyPoints.length > 0 || difficultPoints.length > 0 ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {keyPoints.length > 0 ? (
            <div className="rounded-sm border border-line-soft bg-paper-shade/25 p-2.5 text-xs">
              <p className="mb-1 font-semibold text-ink-you">教学重点</p>
              <div className="flex flex-wrap gap-1">
                {keyPoints.map((kp, i) => (
                  <Badge key={`${cardId}-kp-${i}`} variant="secondary">
                    {kp}
                  </Badge>
                ))}
              </div>
            </div>
          ) : null}
          {difficultPoints.length > 0 ? (
            <div className="rounded-sm border border-line-soft bg-paper-shade/25 p-2.5 text-xs">
              <p className="mb-1 font-semibold text-hi">教学难点</p>
              <div className="flex flex-wrap gap-1">
                {difficultPoints.map((dp, i) => (
                  <Badge key={`${cardId}-dp-${i}`} variant="destructive">
                    {dp}
                  </Badge>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {teachingFlow.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-ink-muted">教学环节时间轴</p>
          <div className="space-y-1.5 border-l-2 border-line-soft pl-3">
            {teachingFlow.map((step, idx) => {
              const mins = numVal(step, "durationMinutes");
              return (
                <div
                  key={`${cardId}-flow-${idx}`}
                  className="rounded-sm border border-line-soft bg-paper px-2.5 py-1.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="font-semibold text-ink">
                      {idx + 1}. {strVal(step, "title", `环节 ${idx + 1}`)}
                    </span>
                    {mins > 0 ? <Badge variant="outline">{mins} 分钟</Badge> : null}
                  </div>
                  {strVal(step, "activity") ? (
                    <p className="mt-0.5 text-ink-soft">{strVal(step, "activity")}</p>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {exercises.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-ink-muted">分层练习设计（{exercises.length}）</p>
          <div className="space-y-1.5">
            {exercises.map((ex, idx) => (
              <div
                key={`${cardId}-ex-${idx}`}
                className="flex items-start gap-2 rounded-sm border border-line-soft bg-paper-shade/30 px-2.5 py-1.5 text-xs"
              >
                <Badge variant="outline" className="shrink-0">
                  {strVal(ex, "level", "分层")}
                </Badge>
                <span className="text-ink">{strVal(ex, "prompt")}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {notes ? (
        <Callout direction="left" tone="marker" arrow={false} seed={`callout-lp-${cardId}`}>
          <span className="font-medium">板书与反思备注：</span>
          {notes}
        </Callout>
      ) : null}

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        cardActionStates={cardActionStates}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}

// 15. textbook_courseware_search
function TextbookCoursewareSearchCard(props: AgentCardRendererProps) {
  const {
    card,
    cardId,
    title,
    summary,
    sources,
    actions,
    followUps,
    invokingActionId,
    cardActionStates,
    onCardAction,
    onFollowUp,
  } = props;
  const payload = asRecord(card.uiPayload);
  const mode = strVal(payload, "mode", "textbook");
  const bindings = asArray(payload.bindings);
  const documents = asArray(payload.documents);
  const chapterContext = asRecord(payload.chapterContext);
  const chapters = asArray(chapterContext.chapters);
  const aiExcerpt = strVal(payload, "aiExcerpt");

  return (
    <Paper
      stock="index-card"
      seed={`genui-tb-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="textbook_courseware_search"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            {mode === "courseware" ? (
              <FolderSearch className="size-4 text-ink-you" />
            ) : (
              <BookOpen className="size-4 text-ink-you" />
            )}
            <span>{title}</span>
          </h4>
          {summary ? <p className="text-sm text-ink-soft">{summary}</p> : null}
        </div>
        <Stamp
          text={mode === "courseware" ? "COURSEWARE" : "TEXTBOOK"}
          shape="rect"
          ink="ink-you"
          w={96}
          h={26}
          tilt={-2}
          seed={`stamp-tb-${cardId}`}
        />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={props.metrics} />

      {bindings.length > 0 ? (
        <div className="space-y-2">
          <p className="text-xs font-semibold text-ink-muted">教材版本绑定（{bindings.length}）</p>
          {bindings.map((b, idx) => {
            const locateAct = parseSingleEmbeddedAction(b.locateAction);
            const prepAct = parseSingleEmbeddedAction(b.prepAction);
            return (
              <div
                key={strVal(b, "id", `tb-${idx}`)}
                className="flex flex-wrap items-start justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-2 text-sm"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-ink">{strVal(b, "titleZh", "教材")}</span>
                    {strVal(b, "subjectZh") ? <Badge variant="secondary">{strVal(b, "subjectZh")}</Badge> : null}
                    {strVal(b, "semester") ? <Badge variant="outline">{strVal(b, "semester")}</Badge> : null}
                  </div>
                  <p className="text-xs text-ink-muted">
                    {[strVal(b, "className"), strVal(b, "editionName")].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {locateAct ? (
                    <CardActionButton
                      card={card}
                      cardId={cardId}
                      action={locateAct}
                      invokingActionId={invokingActionId}
                      cardActionStates={cardActionStates}
                      onCardAction={onCardAction}
                      compact
                    />
                  ) : null}
                  {prepAct ? (
                    <CardActionButton
                      card={card}
                      cardId={cardId}
                      action={prepAct}
                      invokingActionId={invokingActionId}
                      cardActionStates={cardActionStates}
                      onCardAction={onCardAction}
                      compact
                    />
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {strVal(chapterContext, "curriculumStandard") || chapters.length > 0 ? (
        <div className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/25 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-ink">
              课标与章节要点：{strVal(chapterContext, "titleZh", "当前教材")}
            </span>
            {strVal(chapterContext, "editionName") ? (
              <Badge variant="outline">{strVal(chapterContext, "editionName")}</Badge>
            ) : null}
          </div>
          {strVal(chapterContext, "curriculumStandard") ? (
            <p className="leading-relaxed text-ink-soft">{strVal(chapterContext, "curriculumStandard")}</p>
          ) : null}
          {chapters.length > 0 ? (
            <div className="space-y-1 pt-1">
              {chapters.map((ch, i) => (
                <div key={strVal(ch, "id", `ch-${i}`)} className="rounded-sm bg-paper px-2.5 py-1.5">
                  <span className="font-medium text-ink">{strVal(ch, "titleZh")}</span>
                  {strVal(ch, "keyPoints") ? (
                    <span className="ml-2 text-ink-muted">{strVal(ch, "keyPoints")}</span>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {documents.length > 0 ? (
        <div className="space-y-2">
          <p className="text-xs font-semibold text-ink-muted">命中课件与教材文档（{documents.length}）</p>
          {documents.map((doc, idx) => {
            const locateAct = parseSingleEmbeddedAction(doc.locateAction);
            const prepAct = parseSingleEmbeddedAction(doc.prepAction);
            return (
              <div
                key={strVal(doc, "id", `doc-${idx}`)}
                className="space-y-1.5 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-2 text-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-ink">{strVal(doc, "filename", "未命名文档")}</span>
                      <Badge variant="outline">{strVal(doc, "sourceType", "courseware")}</Badge>
                      <Badge variant="secondary">{numVal(doc, "wordCount")} 字</Badge>
                    </div>
                    {strVal(doc, "summaryText") ? (
                      <p className="mt-1 text-xs leading-relaxed text-ink-soft">{strVal(doc, "summaryText")}</p>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {locateAct ? (
                      <CardActionButton
                        card={card}
                        cardId={cardId}
                        action={locateAct}
                        invokingActionId={invokingActionId}
                        cardActionStates={cardActionStates}
                        onCardAction={onCardAction}
                        compact
                      />
                    ) : null}
                    {prepAct ? (
                      <CardActionButton
                        card={card}
                        cardId={cardId}
                        action={prepAct}
                        invokingActionId={invokingActionId}
                        cardActionStates={cardActionStates}
                        onCardAction={onCardAction}
                        compact
                      />
                    ) : null}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {aiExcerpt ? (
        <Callout direction="left" tone="green" arrow={false} seed={`callout-cw-${cardId}`}>
          <span className="font-medium">AI 上下文摘要：</span>
          {aiExcerpt}
        </Callout>
      ) : null}

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        cardActionStates={cardActionStates}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}

// 16. class_assignment_list
function ClassAssignmentListCard(props: AgentCardRendererProps) {
  const {
    card,
    cardId,
    title,
    summary,
    sources,
    actions,
    followUps,
    invokingActionId,
    cardActionStates,
    role,
    onCardAction,
    onFollowUp,
  } = props;
  const payload = asRecord(card.uiPayload);
  const assignments = asArray(payload.assignments);
  const effectiveRole = (strVal(payload, "userRole") || role || "").toLowerCase();
  const isStudent = effectiveRole === "student";

  const statusBadge = (status: string): { label: string; variant: "default" | "secondary" | "destructive" | "outline" } => {
    switch (status.toLowerCase()) {
      case "published":
        return { label: "已发布", variant: "default" };
      case "draft":
        return { label: "草稿", variant: "outline" };
      case "closed":
        return { label: "已截止", variant: "secondary" };
      case "submitted":
        return { label: "已提交", variant: "secondary" };
      case "graded":
        return { label: "已批改", variant: "default" };
      case "returned":
        return { label: "待订正", variant: "destructive" };
      case "pending":
        return { label: "待完成", variant: "destructive" };
      default:
        return { label: status || "进行中", variant: "secondary" };
    }
  };

  return (
    <Paper
      stock="index-card"
      seed={`genui-asglist-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="class_assignment_list"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <ListChecks className="size-4 text-ink-you" />
            <span>{title}</span>
          </h4>
          {summary ? <p className="text-sm text-ink-soft">{summary}</p> : null}
        </div>
        <Stamp text="HOMEWORK" shape="rect" ink="ink-you" w={92} h={26} tilt={-2} seed={`stamp-asgl-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={props.metrics} />

      {assignments.length > 0 ? (
        <div className="space-y-2">
          {assignments.map((asg, idx) => {
            const itemActions = parseEmbeddedActions(asg.actions);
            const rawStatus = isStudent
              ? strVal(asg, "submissionStatus", strVal(asg, "status", "pending"))
              : strVal(asg, "status", "published");
            const badge = statusBadge(rawStatus);
            const submitted = numVal(asg, "submittedCount");
            const graded = numVal(asg, "gradedCount");
            const totalStu = numVal(asg, "totalStudents");
            const submitPct = totalStu > 0 ? Math.round((submitted / totalStu) * 100) : 0;
            const maxScore = numVal(asg, "maxScore", 100);
            const hasScore = asg.score !== null && asg.score !== undefined && asg.score !== "";

            return (
              <div
                key={strVal(asg, "id", `asg-${idx}`)}
                className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-2.5 text-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-ink">{strVal(asg, "titleZh", "未命名作业")}</span>
                      <Badge variant={badge.variant}>{badge.label}</Badge>
                      <Badge variant="outline">
                        {strVal(asg, "assignmentType") === "quiz" ? "随堂测验" : "课后作业"}
                      </Badge>
                    </div>
                    <p className="text-xs text-ink-muted">
                      截止 {strVal(asg, "dueAt", "未设截止时间")} · 满分 {maxScore}
                      {isStudent && hasScore ? ` · 得分 ${String(asg.score)}/${maxScore}` : ""}
                    </p>
                  </div>
                  {itemActions.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {itemActions.map((act) => (
                        <CardActionButton
                          key={act.id}
                          card={card}
                          cardId={cardId}
                          action={act}
                          invokingActionId={invokingActionId}
                          cardActionStates={cardActionStates}
                          onCardAction={onCardAction}
                          compact
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
                {!isStudent && totalStu > 0 ? (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs text-ink-muted">
                      <span>
                        已提交 {submitted}/{totalStu}（已批改 {graded}）
                      </span>
                      <span>{submitPct}%</span>
                    </div>
                    <Progress
                      value={submitPct}
                      size="sm"
                      tone={submitPct >= 80 ? "green" : submitPct >= 50 ? "marker" : "hi"}
                      aria-label={`${strVal(asg, "titleZh")} 提交进度`}
                    />
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        cardActionStates={cardActionStates}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}

// 17. class_mistakes_cluster
function ClassMistakesClusterCard(props: AgentCardRendererProps) {
  const {
    card,
    cardId,
    title,
    summary,
    sources,
    actions,
    followUps,
    invokingActionId,
    cardActionStates,
    onCardAction,
    onFollowUp,
  } = props;
  const payload = asRecord(card.uiPayload);
  const groups = asArray(payload.knowledgeGroups);
  const frequentMistakes = asArray(payload.frequentMistakes);
  const totalStudents = numVal(payload, "totalStudents");

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "未掌握错题", value: numVal(payload, "totalUnmasteredMistakes") },
          {
            label: "涉及学生",
            value:
              totalStudents > 0
                ? `${numVal(payload, "affectedStudents")}/${totalStudents}`
                : numVal(payload, "affectedStudents"),
          },
          { label: "涉及比例", value: `${Math.round(numVal(payload, "affectedRatio") * 100)}%` },
          { label: "薄弱知识点", value: groups.length },
        ];

  return (
    <Paper
      stock="index-card"
      seed={`genui-cmc-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="class_mistakes_cluster"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <Layers className="size-4 text-green" />
            <span>{title}</span>
          </h4>
          {summary ? <p className="text-sm text-ink-soft">{summary}</p> : null}
        </div>
        <Stamp text="TEACHING" shape="rect" ink="green" w={90} h={26} tilt={-2} seed={`stamp-cmc-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

      {groups.length > 0 ? (
        <div className="divide-y divide-line-soft border-y border-line-soft">
          {groups.map((g, idx) => {
            const kp = strVal(g, "knowledgePoint", "薄弱知识点");
            const subj = strVal(g, "subject");
            const stuCount = numVal(g, "studentCount");
            const groupTotalStu = numVal(g, "totalStudents", totalStudents);
            const ratioPct = Math.round(numVal(g, "studentRatio") * 100);
            const hasPKnow = typeof g.avgPKnow === "number" && Number.isFinite(g.avgPKnow);
            const masteryPct = hasPKnow ? Math.round((g.avgPKnow as number) * 100) : Math.max(0, 100 - ratioPct);
            const reasons = asArray<string>(g.topErrorReasons).filter((r) => typeof r === "string" && r.trim());

            return (
              <div key={`${cardId}-grp-${idx}`} className="space-y-2 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {subj ? <Badge variant="secondary">{subj}</Badge> : null}
                    <span className="text-sm font-semibold text-ink">{kp}</span>
                    <Badge variant="outline">{numVal(g, "mistakeCount")} 题</Badge>
                  </div>
                  <span className="text-xs text-ink-muted">
                    涉及 {groupTotalStu > 0 ? `${stuCount}/${groupTotalStu}` : stuCount} 名学生 · {ratioPct}%
                  </span>
                </div>

                <div className="flex items-center gap-3">
                  <div className="flex-1">
                    <Progress
                      value={masteryPct}
                      size="sm"
                      tone={masteryPct < 55 ? "hi" : masteryPct < 75 ? "marker" : "green"}
                      aria-label={`${kp} 掌握度`}
                    />
                  </div>
                  <span className="w-20 text-right text-xs font-semibold text-hi">掌握度 {masteryPct}%</span>
                </div>

                {reasons.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-ink-muted">高频错因：</span>
                    {reasons.map((r, ri) => (
                      <Badge key={`${cardId}-rsn-${idx}-${ri}`} variant="destructive" className="font-normal">
                        {r}
                      </Badge>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {frequentMistakes.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-ink-muted">典型高频错题（{frequentMistakes.length}）</p>
          {frequentMistakes.slice(0, 3).map((fm, idx) => (
            <div
              key={strVal(fm, "id", `fm-${idx}`)}
              className="rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-2 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-ink">{strVal(fm, "knowledgePoint")}</span>
                <Badge variant="destructive">{numVal(fm, "mistakeCount")} 人次出错</Badge>
              </div>
              <p className="mt-1 text-ink-soft">{strVal(fm, "questionText")}</p>
            </div>
          ))}
        </div>
      ) : null}

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        cardActionStates={cardActionStates}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}

// 18. student_learning_hub
function StudentLearningHubCard(props: AgentCardRendererProps) {
  const {
    card,
    cardId,
    title,
    summary,
    sources,
    actions,
    followUps,
    invokingActionId,
    cardActionStates,
    onCardAction,
    onFollowUp,
  } = props;
  const payload = asRecord(card.uiPayload);
  const pendingAssignments = asArray(payload.pendingAssignments);
  const todayTimetable = asArray(payload.todayTimetable);
  const mistakesTotal = numVal(payload, "mistakesTotal");
  const dueMistakesCount = numVal(payload, "dueMistakesCount");
  const avgScore = payload.averageScorePercent;

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "待完成作业", value: numVal(payload, "pendingAssignmentCount", pendingAssignments.length) },
          { label: "课表节数", value: numVal(payload, "timetableCount", todayTimetable.length) },
          { label: "错题总数", value: mistakesTotal },
          { label: "平均分", value: avgScore !== null && avgScore !== undefined ? `${String(avgScore)}%` : "—" },
        ];

  return (
    <Paper
      stock="index-card"
      seed={`genui-slh-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="student_learning_hub"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <GraduationCap className="size-4 text-green" />
            <span>{title}</span>
          </h4>
          {summary ? <p className="text-sm text-ink-soft">{summary}</p> : null}
        </div>
        <Stamp text="STUDY HUB" shape="rect" ink="green" w={96} h={26} tilt={-2} seed={`stamp-slh-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {/* 待完成作业栏 */}
        <div className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/30 p-3">
          <div className="flex items-center justify-between text-xs font-semibold text-ink-muted">
            <span>待完成作业（{pendingAssignments.length}）</span>
            {dueMistakesCount > 0 ? <Badge variant="destructive">到期错题 {dueMistakesCount}</Badge> : null}
          </div>
          {pendingAssignments.length > 0 ? (
            <div className="space-y-1.5">
              {pendingAssignments.map((asg, idx) => {
                const act = parseSingleEmbeddedAction(asg.action);
                return (
                  <div
                    key={strVal(asg, "id", `hub-asg-${idx}`)}
                    className="flex items-center justify-between gap-2 rounded-sm bg-paper px-2.5 py-1.5 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-ink">{strVal(asg, "titleZh", "待完成作业")}</p>
                      <p className="text-ink-muted">截止 {strVal(asg, "dueAt", "近期")}</p>
                    </div>
                    {act ? (
                      <CardActionButton
                        card={card}
                        cardId={cardId}
                        action={act}
                        invokingActionId={invokingActionId}
                        cardActionStates={cardActionStates}
                        onCardAction={onCardAction}
                        compact
                      />
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-xs text-ink-muted">当前暂无待完成作业，可优先复习错题或预习新课。</p>
          )}
        </div>

        {/* 今日课表概览栏 */}
        <div className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/30 p-3">
          <p className="text-xs font-semibold text-ink-muted">课表概览（{todayTimetable.length}）</p>
          {todayTimetable.length > 0 ? (
            <div className="space-y-1.5">
              {todayTimetable.slice(0, 6).map((slot, idx) => (
                <div
                  key={`${cardId}-tt-${idx}`}
                  className="flex items-center justify-between gap-2 rounded-sm bg-paper px-2.5 py-1.5 text-xs"
                >
                  <span className="font-medium text-ink">{strVal(slot, "subject", "课程")}</span>
                  <span className="text-ink-muted">
                    {[strVal(slot, "dayOfWeek"), `${strVal(slot, "startTime")}-${strVal(slot, "endTime")}`]
                      .filter(Boolean)
                      .join(" · ")}
                    {strVal(slot, "room") ? ` · ${strVal(slot, "room")}` : ""}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-ink-muted">今日暂无排课记录。</p>
          )}
        </div>
      </div>

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        cardActionStates={cardActionStates}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}

// 19. socratic_mistake_tutor
function SocraticMistakeTutorCard(props: AgentCardRendererProps) {
  const {
    card,
    cardId,
    title,
    summary,
    sources,
    actions,
    followUps,
    invokingActionId,
    cardActionStates,
    onCardAction,
    onFollowUp,
  } = props;
  const payload = asRecord(card.uiPayload);
  const mode = strVal(payload, "mode", "mistake_detail");
  const subject = strVal(payload, "subject");
  const knowledgePoint = strVal(payload, "knowledgePoint");
  const questionText = strVal(payload, "questionText");
  const studentAnswer = strVal(payload, "studentAnswer");
  const correctAnswer = strVal(payload, "correctAnswer");
  const errorReason = strVal(payload, "errorReason");
  const masteryStatus = strVal(payload, "masteryStatus");
  const sessionStatus = strVal(payload, "sessionStatus");
  const sessionTitle = strVal(payload, "sessionTitle");

  return (
    <Paper
      stock="index-card"
      seed={`genui-smt-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="socratic_mistake_tutor"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <MessageCircleQuestion className="size-4 text-ink-you" />
            <span>{title}</span>
          </h4>
          {summary ? <p className="text-sm text-ink-soft">{summary}</p> : null}
        </div>
        <Stamp
          text={mode === "session" ? "SOCRATIC" : "MISTAKE"}
          shape="rect"
          ink="ink-you"
          w={90}
          h={26}
          tilt={-2}
          seed={`stamp-smt-${cardId}`}
        />
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {subject ? <Badge variant="secondary">{subject}</Badge> : null}
        {knowledgePoint ? <Badge variant="outline">{knowledgePoint}</Badge> : null}
        {masteryStatus ? (
          <Badge variant={masteryStatus === "mastered" ? "default" : "destructive"}>
            {masteryStatus === "mastered" ? "已掌握" : masteryStatus === "reviewing" ? "复习中" : "待攻克"}
          </Badge>
        ) : null}
        {sessionStatus ? <Badge variant="default">{sessionStatus}</Badge> : null}
      </div>

      <CardMetricsGrid cardId={cardId} metrics={props.metrics} />

      {mode === "session" && sessionTitle ? (
        <div className="rounded-sm border-l-2 border-green bg-paper-shade/40 px-3 py-2 text-xs text-ink">
          导学主题：<span className="font-semibold">{sessionTitle}</span>（采用启发式追问，不直接剧透答案）
        </div>
      ) : null}

      {questionText ? (
        <div className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/30 p-3 text-sm">
          <p className="text-xs font-semibold text-ink-muted">错题题干</p>
          <p className="leading-relaxed text-ink">{questionText}</p>
          {studentAnswer ? (
            <p className="text-xs text-ink-muted">
              原作答：<span className="text-ink">{studentAnswer}</span>
            </p>
          ) : null}
          {correctAnswer ? (
            <p className="text-xs text-green">
              参考答案：<span className="font-medium">{correctAnswer}</span>
            </p>
          ) : null}
        </div>
      ) : null}

      {errorReason ? (
        <div className="rounded-sm border-l-2 border-red bg-paper-shade/40 px-3 py-2 text-xs text-ink">
          <span className="font-semibold text-red">错因分析：</span>
          {errorReason}
        </div>
      ) : null}

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        cardActionStates={cardActionStates}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}

// 20. recycle_bin_manager
function RecycleBinManagerCard(props: AgentCardRendererProps) {
  const {
    card,
    cardId,
    title,
    summary,
    sources,
    actions,
    followUps,
    invokingActionId,
    cardActionStates,
    onCardAction,
    onFollowUp,
  } = props;
  const payload = asRecord(card.uiPayload);
  const groups = asArray(payload.groups);
  const retentionDays = numVal(payload, "retentionDays", 30);

  return (
    <Paper
      stock="index-card"
      seed={`genui-rb-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="recycle_bin_manager"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <Trash2 className="size-4 text-hi" />
            <span>{title}</span>
          </h4>
          {summary ? (
            <p className="text-sm text-ink-soft">{summary}</p>
          ) : (
            <p className="text-xs text-ink-muted">回收站保留期 {retentionDays} 天，恢复前需人工确认。</p>
          )}
        </div>
        <Stamp text="RECYCLE" shape="rect" ink="red" w={86} h={26} tilt={-2} seed={`stamp-rb-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={props.metrics} />

      {groups.length > 0 ? (
        <div className="space-y-2.5">
          {groups.map((grp, gi) => {
            const grpItems = asArray(grp.items);
            return (
              <div key={strVal(grp, "entityType", `rb-grp-${gi}`)} className="space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-ink-muted">
                  <span>{strVal(grp, "label", "教学资产")}</span>
                  <Badge variant="outline">{numVal(grp, "count", grpItems.length)} 项</Badge>
                </div>
                {grpItems.map((it, ii) => {
                  const restoreAct = parseSingleEmbeddedAction(it.restoreAction);
                  const remaining = numVal(it, "remainingDays");
                  return (
                    <div
                      key={strVal(it, "id", `rb-it-${gi}-${ii}`)}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-2 text-sm"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-ink">{strVal(it, "titleZh", "已删除资产")}</span>
                          <Badge variant={remaining <= 5 ? "destructive" : "secondary"}>
                            剩余 {remaining} 天
                          </Badge>
                        </div>
                        <p className="text-xs text-ink-muted">
                          {[strVal(it, "className"), strVal(it, "deletedAt") ? `删除于 ${strVal(it, "deletedAt")}` : ""]
                            .filter(Boolean)
                            .join(" · ") || strVal(it, "entityTypeLabel")}
                        </p>
                      </div>
                      {restoreAct ? (
                        <CardActionButton
                          card={card}
                          cardId={cardId}
                          action={restoreAct}
                          invokingActionId={invokingActionId}
                          cardActionStates={cardActionStates}
                          onCardAction={onCardAction}
                          compact
                        />
                      ) : null}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="rounded-sm border border-dashed border-line-soft px-3 py-2 text-xs text-ink-muted">
          当前回收站为空，暂无待恢复的教学资产。
        </p>
      )}

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        cardActionStates={cardActionStates}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}

export const AGENT_CARD_REGISTRY: Record<RegisteredUIComponentName, ComponentType<AgentCardRendererProps>> = {
  timetable_conflict_preview: TimetableConflictPreviewCard,
  knowledge_graph_mini: KnowledgeGraphMiniCard,
  approval_and_reminder_list: ApprovalAndReminderListCard,
  gradebook_distribution_chart: GradebookDistributionChartCard,
  practice_and_mistake_interactive: PracticeAndMistakeInteractiveCard,
  assignment_grading_list: AssignmentGradingListCard,
  student_profile_360: StudentProfile360Card,
  question_analytics: QuestionAnalyticsCard,
  question_bank: QuestionBankCard,
  companion_overview: CompanionOverviewCard,
  behavior_praise: BehaviorPraiseCard,
  timetable_overrides: TimetableOverridesCard,
  subject_tool: SubjectToolGenUICard,
  lesson_plan_card: LessonPlanCard,
  textbook_courseware_search: TextbookCoursewareSearchCard,
  class_assignment_list: ClassAssignmentListCard,
  class_mistakes_cluster: ClassMistakesClusterCard,
  student_learning_hub: StudentLearningHubCard,
  socratic_mistake_tutor: SocraticMistakeTutorCard,
  recycle_bin_manager: RecycleBinManagerCard,
};

export function resolveRegisteredCardComponent(
  uiComponent?: string | null,
): ComponentType<AgentCardRendererProps> | null {
  if (!uiComponent) return null;
  const key = uiComponent.trim() as RegisteredUIComponentName;
  return Object.prototype.hasOwnProperty.call(AGENT_CARD_REGISTRY, key)
    ? AGENT_CARD_REGISTRY[key]
    : null;
}
