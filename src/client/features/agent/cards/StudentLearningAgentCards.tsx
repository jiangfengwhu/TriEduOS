import { useState } from "react";
import {
  ArrowRight,
  BookMarked,
  GitBranch,
  GraduationCap,
  HelpCircle,
  Info,
  MessageCircleQuestion,
} from "lucide-react";
import type { AgentResultCardAction, AgentResultCardMetric } from "@shared/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Paper } from "@/components/ui/paper";
import { Progress } from "@/components/ui/progress";
import { Stamp } from "@/components/ui/stamp";
import {
  asArray,
  asRecord,
  numVal,
  parseEmbeddedActions,
  parseSingleEmbeddedAction,
  strVal,
} from "../agentCardHelpers";
import {
  CardActionButton,
  CardActionsAndFollowUps,
  CardMetricsGrid,
  CardSourcesFooter,
  type AgentCardRendererProps,
} from "../agentCardPrimitives";

// 2. knowledge_graph_mini
export function KnowledgeGraphMiniCard(props: AgentCardRendererProps) {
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

// 5. practice_and_mistake_interactive
export function PracticeAndMistakeInteractiveCard(props: AgentCardRendererProps) {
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


// 18. student_learning_hub
export function StudentLearningHubCard(props: AgentCardRendererProps) {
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
                const isExtended = asg.isExtended === true;
                const effectiveDueAt = strVal(asg, "effectiveDueAt") || strVal(asg, "dueAt", "近期");
                const originalDueAt = strVal(asg, "originalDueAt");
                const extensionReason = strVal(asg, "extensionReason");
                return (
                  <div
                    key={strVal(asg, "id", `hub-asg-${idx}`)}
                    className="flex items-center justify-between gap-2 rounded-sm bg-paper px-2.5 py-1.5 text-xs"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="truncate font-medium text-ink">{strVal(asg, "titleZh", "待完成作业")}</p>
                        {isExtended ? <Badge variant="secondary">已延期</Badge> : null}
                      </div>
                      <p className="text-ink-muted">
                        {isExtended ? `已延期至 ${effectiveDueAt}` : `截止 ${effectiveDueAt}`}
                        {isExtended && originalDueAt && originalDueAt !== effectiveDueAt
                          ? `（原截止 ${originalDueAt}）`
                          : ""}
                      </p>
                      {isExtended && extensionReason ? (
                        <p className="truncate text-ink-muted">说明：{extensionReason}</p>
                      ) : null}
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
export function SocraticMistakeTutorCard(props: AgentCardRendererProps) {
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

