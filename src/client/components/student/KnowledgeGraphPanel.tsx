import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Background,
  Controls,
  MarkerType,
  ReactFlow,
  type Edge,
  type Node,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import dagre from "@dagrejs/dagre";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  GitBranch,
  Loader2,
  Send,
  ShieldCheck,
  Sigma,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import {
  classifyMasteryBand,
  MASTERY_THRESHOLD_DEVELOPING,
  MASTERY_THRESHOLD_MASTERED,
} from "../../../shared/bkt-engine";
import type {
  AttemptOerQuestionResponse,
  KnowledgeGraphResponse,
  OerQuestionItem,
  OerSourceItem,
} from "../../../shared/types";
import { useOptionalGlobalAgentActions } from "../../agent/GlobalAgentProvider";
import { useAgentContextBridge } from "../../agent/useAgentContextBridge";
import { useI18n } from "../../i18n/context";
import {
  attemptOerQuestionApi,
  fetchOerQuestions,
  fetchOerSources,
  fetchStudentKnowledgeGraph,
} from "../../lib/api";
import { evaluateSymbolicEquivalence } from "../../lib/symbolic-grader";
import { LazyMathFormulaInput } from "../stem/LazyMathFormulaInput";
import { Dialog } from "../ui/Dialog";
import { RichContentRenderer } from "../ui/RichContentRenderer";
import type { TutorLaunchContext } from "./SocraticTutorPanel";

export interface KnowledgeGraphPanelProps {
  locale?: "zh-CN" | "en";
  onOpenTextbookChapter?: (payload: {
    textbookId?: string | null;
    chapterId?: string | null;
    subjectCode?: string | null;
  }) => void;
  onStartTutor?: (opts: TutorLaunchContext) => void;
}

function layoutGraphNodes(
  rawNodes: Node[],
  rawEdges: Edge[],
): { nodes: Node[]; edges: Edge[] } {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: "LR", nodesep: 42, ranksep: 88 });

  const nodeW = 216;
  const nodeH = 78;
  for (const n of rawNodes) {
    g.setNode(n.id, { width: nodeW, height: nodeH });
  }
  for (const e of rawEdges) {
    g.setEdge(e.source, e.target);
  }
  dagre.layout(g);

  const nodes = rawNodes.map((n) => {
    const pos = g.node(n.id);
    return {
      ...n,
      position: {
        x: (pos?.x ?? 0) - nodeW / 2,
        y: (pos?.y ?? 0) - nodeH / 2,
      },
    };
  });

  return { nodes, edges: rawEdges };
}

function isMultiChoiceQuestion(q: OerQuestionItem): boolean {
  if (q.options.length === 0) return false;
  const key = (q.answerKey ?? "").trim();
  return /^[A-Za-z](?:\s*[,;、]\s*[A-Za-z])+$/.test(key);
}

function extractOptionKey(opt: string): string {
  const trimmed = opt.trim();
  const match = trimmed.match(/^([A-Za-z])[.)、:\s]/);
  return match ? match[1].toUpperCase() : trimmed;
}

export default function KnowledgeGraphPanel({
  locale: localeProp,
  onOpenTextbookChapter,
  onStartTutor,
}: KnowledgeGraphPanelProps) {
  const i18n = useI18n();
  const activeLocale = i18n.locale ?? localeProp ?? "zh-CN";
  const isZh = activeLocale !== "en";
  const agent = useOptionalGlobalAgentActions();

  const [graph, setGraph] = useState<KnowledgeGraphResponse | null>(null);
  const [oerSources, setOerSources] = useState<OerSourceItem[]>([]);
  const [oerQuestions, setOerQuestions] = useState<OerQuestionItem[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [showAllSubjectPractice, setShowAllSubjectPractice] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Interactive practice state keyed by questionId
  const [answersByQid, setAnswersByQid] = useState<Record<string, string>>({});
  const [multiAnswersByQid, setMultiAnswersByQid] = useState<Record<string, string[]>>({});
  const [formulaModeByQid, setFormulaModeByQid] = useState<Record<string, boolean>>({});
  const [submittingQid, setSubmittingQid] = useState<string | null>(null);
  const [resultsByQid, setResultsByQid] = useState<Record<string, AttemptOerQuestionResponse>>({});
  const [attemptErrorByQid, setAttemptErrorByQid] = useState<Record<string, string>>({});

  const refreshGraph = useCallback(async (signal?: AbortSignal) => {
    try {
      const gRes = await fetchStudentKnowledgeGraph(undefined, signal);
      if (!signal?.aborted) {
        setGraph(gRes);
      }
    } catch {
      // keep existing graph state on background refresh failure
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    Promise.all([
      fetchStudentKnowledgeGraph(undefined, controller.signal),
      fetchOerSources(controller.signal).catch(() => ({ sources: [] })),
      fetchOerQuestions(undefined, controller.signal).catch(() => ({ questions: [] })),
    ])
      .then(([gRes, sRes, qRes]) => {
        setGraph(gRes);
        setOerSources(sRes.sources);
        setOerQuestions(qRes.questions);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(
          err instanceof Error
            ? err.message
            : isZh
              ? "学习路径图加载失败"
              : "Failed to load knowledge map",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [isZh]);

  const weakPrerequisites = useMemo(() => {
    if (!graph) return [];
    const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
    const blockerMap = new Map<string, string[]>();
    const rawWeakMap = graph.weakPrerequisites ?? graph.weakRootCauses ?? {};
    for (const [targetId, rootIds] of Object.entries(rawWeakMap)) {
      const targetNode = nodeMap.get(targetId);
      const targetLabel = targetNode ? (isZh ? targetNode.nameZh : targetNode.nameEn) : targetId;
      for (const rootId of rootIds) {
        if (!blockerMap.has(rootId)) blockerMap.set(rootId, []);
        if (!blockerMap.get(rootId)!.includes(targetLabel)) {
          blockerMap.get(rootId)!.push(targetLabel);
        }
      }
    }
    return Array.from(blockerMap.entries())
      .map(([nodeId, blocksNodes]) => {
        const n = nodeMap.get(nodeId);
        if (!n) return null;
        return {
          nodeId: n.id,
          nameZh: n.nameZh,
          nameEn: n.nameEn,
          pKnow: n.pKnow,
          blocksNodes,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
  }, [graph, isZh]);

  const weakPrereqSet = useMemo(() => {
    return new Set(weakPrerequisites.map((item) => item.nodeId));
  }, [weakPrerequisites]);

  const selectedNode = useMemo(
    () => graph?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [graph, selectedNodeId],
  );

  const selectedNodeWeakPrereqs = useMemo(() => {
    if (!graph || !selectedNode) return [];
    const rawWeakMap = graph.weakPrerequisites ?? graph.weakRootCauses ?? {};
    const ids = rawWeakMap[selectedNode.id] ?? [];
    const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
    return ids
      .map((id) => nodeMap.get(id))
      .filter((n): n is NonNullable<typeof n> => Boolean(n));
  }, [graph, selectedNode]);

  const knowledgeGraphBridgeLayer = useMemo(() => {
    if (!graph) return null;
    const entities: Array<{
      type: "knowledge_node";
      id: string;
      label: string;
      sublabel?: string;
    }> = [];
    if (selectedNode) {
      entities.push({
        type: "knowledge_node",
        id: selectedNode.id,
        label: isZh ? selectedNode.nameZh : selectedNode.nameEn,
        sublabel: `${Math.round(selectedNode.pKnow * 100)}%`,
      });
    }
    for (const wp of weakPrerequisites.slice(0, 3)) {
      if (selectedNode && wp.nodeId === selectedNode.id) continue;
      entities.push({
        type: "knowledge_node",
        id: wp.nodeId,
        label: isZh ? wp.nameZh : wp.nameEn,
        sublabel: `${isZh ? "薄弱前置" : "Weak prereq"} ${Math.round(wp.pKnow * 100)}%`,
      });
    }
    const summaryParts: string[] = [];
    if (selectedNode) {
      summaryParts.push(
        `当前选中知识点：${selectedNode.nameZh}（掌握度 ${Math.round(selectedNode.pKnow * 100)}%）`,
      );
    }
    if (weakPrerequisites.length > 0) {
      summaryParts.push(
        `薄弱前置节点：${weakPrerequisites
          .slice(0, 3)
          .map((w) => `${w.nameZh}(${Math.round(w.pKnow * 100)}%)`)
          .join("、")}`,
      );
    }
    return {
      entities,
      summary: summaryParts.join("｜") || `学习路径图共 ${graph.nodes.length} 个知识点`,
    };
  }, [graph, isZh, selectedNode, weakPrerequisites]);

  useAgentContextBridge("knowledge-graph", knowledgeGraphBridgeLayer);

  const openNodeDrawer = useCallback((nodeId: string) => {
    setSelectedNodeId(nodeId);
    setShowAllSubjectPractice(false);
    setDrawerOpen(true);
  }, []);

  const { nodes, edges } = useMemo(() => {
    if (!graph) return { nodes: [] as Node[], edges: [] as Edge[] };

    const rfNodes: Node[] = graph.nodes.map((node) => {
      const pct = Math.round(node.pKnow * 100);
      const isWeakPrereq = weakPrereqSet.has(node.id);
      const band = classifyMasteryBand(node.pKnow);

      const borderColor = isWeakPrereq
        ? "var(--tone-danger-border)"
        : band === "mastered"
          ? "var(--tone-success-border)"
          : band === "developing"
            ? "var(--tone-info-border)"
            : "var(--tone-warning-border)";
      const bgColor = isWeakPrereq
        ? "var(--tone-danger-bg)"
        : band === "mastered"
          ? "var(--tone-success-bg)"
          : band === "developing"
            ? "var(--tone-info-bg)"
            : "var(--tone-warning-bg)";
      const badgeBg = isWeakPrereq
        ? "#e11d48"
        : band === "mastered"
          ? "#059669"
          : band === "developing"
            ? "#4f46e5"
            : "#d97706";

      return {
        id: node.id,
        data: {
          label: (
            <div className="text-left">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs font-bold text-[var(--ink-primary)]">
                  {isZh ? node.nameZh : node.nameEn}
                </span>
                <span
                  className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold text-white tabular-nums"
                  style={{ backgroundColor: badgeBg }}
                >
                  {pct}%
                </span>
              </div>
              <div className="mt-1 flex items-center justify-between text-[10px] text-[var(--ink-secondary)]">
                <span>{isZh ? node.subjectZh : node.subjectEn}</span>
                <span>
                  {node.attempts > 0
                    ? `${node.correctCount}/${node.attempts} ${isZh ? "次作答" : "tries"}`
                    : isZh
                      ? "待练习"
                      : "Not started"}
                </span>
              </div>
            </div>
          ),
        },
        position: { x: 0, y: 0 },
        style: {
          width: 216,
          borderRadius: 12,
          border: `2px solid ${borderColor}`,
          background: bgColor,
          padding: "8px 10px",
          cursor: "pointer",
          boxShadow: isWeakPrereq
            ? "0 0 0 3px rgba(225, 29, 72, 0.18)"
            : "0 2px 6px rgba(15, 23, 42, 0.08)",
        },
      };
    });

    const rfEdges: Edge[] = graph.edges.map((e) => {
      const isPrereqHighlight = weakPrereqSet.has(e.sourceNodeId);
      return {
        id: e.id,
        source: e.sourceNodeId,
        target: e.targetNodeId,
        animated: isPrereqHighlight,
        style: {
          stroke: isPrereqHighlight ? "#e11d48" : "#64748b",
          strokeWidth: isPrereqHighlight ? 2.4 : 1.5,
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: isPrereqHighlight ? "#e11d48" : "#64748b",
        },
      };
    });

    return layoutGraphNodes(rfNodes, rfEdges);
  }, [graph, isZh, weakPrereqSet]);

  const matchedDrawerQuestions = useMemo(() => {
    if (!selectedNode) return [];
    return oerQuestions.filter((q) => q.knowledgeNodeId === selectedNode.id);
  }, [oerQuestions, selectedNode]);

  const subjectPracticeQuestions = useMemo(() => {
    if (!selectedNode) return oerQuestions;
    const bySubject = oerQuestions.filter(
      (q) =>
        q.subjectCode &&
        selectedNode.subjectCode &&
        q.subjectCode.toLowerCase() === selectedNode.subjectCode.toLowerCase(),
    );
    return bySubject.length > 0 ? bySubject : oerQuestions;
  }, [oerQuestions, selectedNode]);

  const drawerQuestions = showAllSubjectPractice
    ? subjectPracticeQuestions
    : matchedDrawerQuestions;

  const bankPreviewQuestions = useMemo(() => {
    return oerQuestions.slice(0, 6);
  }, [oerQuestions]);

  const handleTriggerTutor = useCallback(
    (prompt: string) => {
      if (selectedNode && onStartTutor) {
        setDrawerOpen(false);
        onStartTutor({
          subject: isZh ? selectedNode.subjectZh : selectedNode.subjectEn,
          textbookId: selectedNode.textbookId ?? undefined,
          chapterId: selectedNode.chapterId ?? undefined,
          knowledgePoint: isZh ? selectedNode.nameZh : selectedNode.nameEn,
          initialPrompt: prompt,
        });
        return;
      }
      if (agent) {
        agent.openDrawer({
          prompt,
          transientEntity: selectedNode
            ? {
                type: "knowledge_node",
                id: selectedNode.id,
                label: isZh ? selectedNode.nameZh : selectedNode.nameEn,
                sublabel: `${Math.round(selectedNode.pKnow * 100)}%`,
              }
            : undefined,
        });
      }
    },
    [agent, isZh, onStartTutor, selectedNode],
  );

  const handleSubmitQuestion = useCallback(
    async (q: OerQuestionItem) => {
      const isMulti = isMultiChoiceQuestion(q);
      const rawAnswer = isMulti
        ? (multiAnswersByQid[q.id] ?? []).slice().sort().join(",")
        : (answersByQid[q.id] ?? "").trim();
      if (!rawAnswer) return;

      setSubmittingQid(q.id);
      setAttemptErrorByQid((prev) => {
        const next = { ...prev };
        delete next[q.id];
        return next;
      });

      try {
        let symbolicMatched = false;
        // For formula/open-ended questions with a reference answer, check symbolic equivalence
        if (q.options.length === 0 && q.answerKey) {
          try {
            const sym = await evaluateSymbolicEquivalence(rawAnswer, q.answerKey, "isEqual");
            symbolicMatched = sym.matched;
          } catch {
            // Fall back to server string/normalized comparison
          }
        }

        const res = await attemptOerQuestionApi(q.id, {
          answer: rawAnswer,
          symbolicMatched: symbolicMatched || undefined,
        });
        setResultsByQid((prev) => ({ ...prev, [q.id]: res }));

        // Immediately patch mastery on matching node for instant feedback
        const updatedNodeId = res.mastery?.nodeId ?? res.knowledgeNodeId;
        const updatedPKnow = res.mastery?.pKnow ?? res.pKnow;
        const updatedAttempts = res.mastery?.attempts ?? res.attempts;
        const updatedCorrectCount = res.mastery?.correctCount ?? res.correctCount;
        const updatedBand = res.mastery?.masteryBand ?? res.masteryBand;

        if (updatedNodeId && typeof updatedPKnow === "number") {
          setGraph((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              nodes: prev.nodes.map((n) =>
                n.id === updatedNodeId
                  ? {
                      ...n,
                      pKnow: updatedPKnow,
                      masteryBand: updatedBand ?? n.masteryBand,
                      attempts: typeof updatedAttempts === "number" ? updatedAttempts : n.attempts,
                      correctCount:
                        typeof updatedCorrectCount === "number"
                          ? updatedCorrectCount
                          : n.correctCount,
                    }
                  : n,
              ),
            };
          });
          // Recompute weakPrerequisites in the background
          void refreshGraph();
        }
      } catch (err) {
        setAttemptErrorByQid((prev) => ({
          ...prev,
          [q.id]:
            err instanceof Error
              ? err.message
              : isZh
                ? "提交作答失败，请稍后重试"
                : "Failed to submit answer",
        }));
      } finally {
        setSubmittingQid(null);
      }
    },
    [answersByQid, isZh, multiAnswersByQid, refreshGraph],
  );

  if (loading) {
    return (
      <div className="flex items-center justify-center rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] py-16 text-sm text-[var(--ink-secondary)]">
        <Loader2 className="mr-2 h-5 w-5 animate-spin text-emerald-600" />
        {isZh ? "正在加载学习路径图与掌握度分析..." : "Loading knowledge map & mastery..."}
      </div>
    );
  }

  if (error || !graph) {
    return (
      <div className="rounded-2xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] p-5 text-sm text-[var(--tone-danger-ink)]">
        {error || (isZh ? "学习路径图加载失败" : "Unable to load knowledge map")}
      </div>
    );
  }

  const masteredPct = Math.round(MASTERY_THRESHOLD_MASTERED * 100);
  const developingPct = Math.round(MASTERY_THRESHOLD_DEVELOPING * 100);

  return (
    <div className="space-y-5">
      {/* Weak Prerequisite Diagnosis Banner */}
      {weakPrerequisites.length > 0 ? (
        <div className="rounded-2xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] p-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[var(--tone-danger-ink)]" />
            <div className="flex-1">
              <h4 className="text-sm font-bold text-[var(--tone-danger-ink)]">
                {isZh
                  ? "前置基础薄弱提醒（建议优先巩固以下基础知识点）"
                  : "Foundational Skills to Strengthen First"}
              </h4>
              <div className="mt-2 flex flex-wrap gap-2">
                {weakPrerequisites.map((wp) => (
                  <button
                    key={wp.nodeId}
                    type="button"
                    onClick={() => openNodeDrawer(wp.nodeId)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--tone-danger-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-medium text-[var(--tone-danger-ink)] shadow-2xs transition hover:opacity-90"
                  >
                    <GitBranch className="h-3.5 w-3.5" />
                    <span>{isZh ? wp.nameZh : wp.nameEn}</span>
                    <span className="rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold text-white tabular-nums">
                      {Math.round(wp.pKnow * 100)}%
                    </span>
                    {wp.blocksNodes.length > 0 && (
                      <span className="text-[11px] opacity-85">
                        → {isZh ? "影响" : "unlocks"} {wp.blocksNodes.join(isZh ? "、" : ", ")}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-2.5 rounded-2xl border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-4 py-3 text-xs font-medium text-[var(--tone-success-ink)]">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          {isZh
            ? "当前前置知识点掌握稳固，可继续向高阶综合专题推进。"
            : "Foundational knowledge is solid. Ready for advanced topics."}
        </div>
      )}

      {/* Interactive Knowledge Map Canvas */}
      <div className="overflow-hidden rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--surface-border)] px-4 py-3">
          <div className="flex items-center gap-2">
            <GitBranch className="h-4 w-4 text-emerald-600" />
            <div>
              <h4 className="text-sm font-bold text-[var(--ink-primary)]">
                {isZh ? "学科学习路径图 · 知识点掌握度" : "Subject Knowledge Map · Mastery Progress"}
              </h4>
              <p className="text-[11px] text-[var(--ink-secondary)]">
                {isZh
                  ? "点击任意知识点卡片，即可在右侧抽屉开始针对性练习或跳转教材"
                  : "Click any topic card to practice, review textbook chapters, or ask your AI tutor"}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--ink-secondary)] tabular-nums">
            <span className="inline-flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" />
              {isZh ? `已掌握 ≥${masteredPct}%` : `Mastered ≥${masteredPct}%`}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-full bg-indigo-500" />
              {isZh
                ? `巩固中 ${developingPct}–${masteredPct - 1}%`
                : `Developing ${developingPct}–${masteredPct - 1}%`}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-full bg-amber-500" />
              {isZh ? `需加强 <${developingPct}%` : `Needs Focus <${developingPct}%`}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-full bg-rose-600" />
              {isZh ? "薄弱前置点" : "Weak Prerequisite"}
            </span>
          </div>
        </div>

        <div className="h-[380px] w-full bg-[var(--surface-canvas)]">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            fitView
            onNodeClick={(_ev, node) => openNodeDrawer(node.id)}
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={18} size={1} color="var(--chart-grid)" />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>

        {selectedNode && !drawerOpen && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--surface-border)] bg-[var(--tone-info-bg)] px-4 py-3 text-xs">
            <div className="text-[var(--ink-primary)]">
              <span className="font-bold">
                {isZh ? selectedNode.nameZh : selectedNode.nameEn}
              </span>
              <span className="ml-2 text-[var(--ink-secondary)] tabular-nums">
                {isZh ? "掌握度" : "Mastery"} {Math.round(selectedNode.pKnow * 100)}% ·{" "}
                {isZh ? "作答次数" : "Attempts"}: {selectedNode.attempts} (
                {isZh ? "正确" : "Correct"}: {selectedNode.correctCount})
              </span>
            </div>
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              {isZh ? "打开针对性练习" : "Open Practice Drawer"}
            </button>
          </div>
        )}
      </div>

      {/* Curated Practice Bank Preview */}
      <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-emerald-600" />
            <h4 className="text-sm font-bold text-[var(--ink-primary)]">
              {isZh ? "精选巩固题库" : "Curated Practice Bank"}
            </h4>
          </div>
          {oerSources.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {oerSources
                .filter((src) => src.status === "approved")
                .map((src) => (
                  <span
                    key={src.id}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--tone-success-ink)]"
                  >
                    <ShieldCheck className="h-3 w-3" />
                    {src.name}
                  </span>
                ))}
            </div>
          )}
        </div>

        {bankPreviewQuestions.length === 0 ? (
          <p className="mt-3 text-xs text-[var(--ink-secondary)]">
            {isZh
              ? "当前暂无已挂载的巩固练习题，可点击上方知识点让 AI 学伴出题。"
              : "No practice questions available yet. Click any topic above to generate questions with your AI tutor."}
          </p>
        ) : (
          <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
            {bankPreviewQuestions.map((q) => (
              <div
                key={q.id}
                className="flex flex-col justify-between rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-3 text-xs"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded bg-[var(--tone-info-bg)] px-1.5 py-0.5 font-semibold text-[var(--tone-info-ink)]">
                      {q.sourceName || (isZh ? "题库" : "Practice")}
                    </span>
                    <span className="text-[11px] text-[var(--ink-secondary)]">
                      {q.knowledgePointRoutes[0] || q.subjectCode}
                    </span>
                  </div>
                  <div className="mt-2 font-medium text-[var(--ink-primary)]">
                    <RichContentRenderer content={q.questionText} compact />
                  </div>
                </div>
                {q.knowledgeNodeId && (
                  <div className="mt-2.5 flex justify-end">
                    <button
                      type="button"
                      onClick={() => openNodeDrawer(q.knowledgeNodeId!)}
                      className="text-[11px] font-semibold text-emerald-600 hover:underline"
                    >
                      {isZh ? "去作答 →" : "Practice →"}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Slide-Over Interactive Practice Drawer */}
      <Dialog
        open={drawerOpen && Boolean(selectedNode)}
        onClose={() => setDrawerOpen(false)}
        variant="drawer"
        maxWidthClassName="max-w-xl"
        ariaLabel={
          selectedNode
            ? `${isZh ? selectedNode.nameZh : selectedNode.nameEn} - ${isZh ? "针对性练习" : "Targeted Practice"}`
            : isZh
              ? "针对性练习"
              : "Targeted Practice"
        }
      >
        {selectedNode && (
          <div className="flex h-full flex-col">
            {/* Drawer Header */}
            <div className="border-b border-[var(--surface-border)] bg-[var(--surface-elevated)] px-5 py-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-md bg-[var(--tone-info-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--tone-info-ink)]">
                      {isZh ? selectedNode.subjectZh : selectedNode.subjectEn}
                    </span>
                    <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-[11px] font-bold text-white tabular-nums">
                      {isZh ? "当前掌握度" : "Mastery"} {Math.round(selectedNode.pKnow * 100)}%
                    </span>
                  </div>
                  <h3 className="mt-1.5 text-base font-bold text-[var(--ink-primary)]">
                    {isZh ? selectedNode.nameZh : selectedNode.nameEn}
                  </h3>
                  <p className="mt-0.5 text-xs text-[var(--ink-secondary)] tabular-nums">
                    {isZh
                      ? `累计作答 ${selectedNode.attempts} 次 · 答对 ${selectedNode.correctCount} 次`
                      : `${selectedNode.attempts} attempts · ${selectedNode.correctCount} correct`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  aria-label={isZh ? "关闭抽屉" : "Close drawer"}
                  className="rounded-lg p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink-primary)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Action CTAs: Textbook + Socratic AI Tutor */}
              <div className="mt-3 flex flex-wrap gap-2">
                {onOpenTextbookChapter && (
                  <button
                    type="button"
                    onClick={() => {
                      setDrawerOpen(false);
                      onOpenTextbookChapter({
                        textbookId: selectedNode.textbookId ?? null,
                        chapterId: selectedNode.chapterId ?? null,
                        subjectCode: selectedNode.subjectCode ?? null,
                      });
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-primary)] transition hover:bg-[var(--surface-muted)]"
                  >
                    <BookOpen className="h-3.5 w-3.5 text-emerald-600" />
                    {isZh ? "前往教材复习" : "Open Textbook"}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    handleTriggerTutor(
                      isZh
                        ? `请用苏格拉底启发式方式帮我梳理「${selectedNode.nameZh}」的核心思路，先从最基础的概念提问引导我。`
                        : `Please guide me through "${selectedNode.nameEn}" using Socratic questions starting from the fundamentals.`,
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-700"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {isZh ? "问苏格拉底 AI 学伴" : "Ask AI Tutor"}
                </button>
              </div>

              {/* Weak prerequisite jump pills */}
              {selectedNodeWeakPrereqs.length > 0 && (
                <div className="mt-3 rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3 py-2 text-xs text-[var(--tone-warning-ink)]">
                  <p className="font-semibold">
                    {isZh ? "建议先巩固前置知识点：" : "Recommended prerequisites to review first:"}
                  </p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {selectedNodeWeakPrereqs.map((pre) => (
                      <button
                        key={pre.id}
                        type="button"
                        onClick={() => openNodeDrawer(pre.id)}
                        className="rounded-lg border border-[var(--tone-warning-border)] bg-[var(--surface-card)] px-2 py-0.5 text-[11px] font-semibold text-[var(--tone-warning-ink)] tabular-nums hover:opacity-85"
                      >
                        {isZh ? pre.nameZh : pre.nameEn} ({Math.round(pre.pKnow * 100)}%)
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Drawer Body: Interactive Practice Questions */}
            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
              {showAllSubjectPractice && (
                <div className="flex items-center justify-between rounded-xl border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-3 py-2 text-xs text-[var(--tone-info-ink)]">
                  <span>
                    {isZh ? "当前显示该学科全部可用练习题" : "Showing all available subject practice"}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowAllSubjectPractice(false)}
                    className="font-semibold underline"
                  >
                    {isZh ? "返回当前知识点" : "Back to topic"}
                  </button>
                </div>
              )}

              {drawerQuestions.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[var(--surface-border)] bg-[var(--surface-muted)] p-6 text-center">
                  <BookOpen className="mx-auto h-8 w-8 text-[var(--ink-muted)]" />
                  <h4 className="mt-2.5 text-sm font-bold text-[var(--ink-primary)]">
                    {isZh ? "该知识点暂无配套练习题" : "No targeted practice questions yet"}
                  </h4>
                  <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                    {isZh
                      ? "你可以让 AI 学伴立即围绕该知识点出 3 道分层巩固题，或浏览同学科其他练习。"
                      : "Ask your AI tutor to generate 3 targeted questions for this topic, or browse all subject practice."}
                  </p>
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        handleTriggerTutor(
                          isZh
                            ? `请围绕知识点「${selectedNode.nameZh}」出 3 道由浅入深的针对性练习题（先出题不要直接给答案），等我作答后再逐步点评。`
                            : `Please generate 3 progressive practice questions on "${selectedNode.nameEn}" without revealing answers first, and review my responses step by step.`,
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      {isZh ? "让 AI 学伴出 3 道针对性练习" : "Ask AI Tutor for 3 Questions"}
                    </button>
                    {subjectPracticeQuestions.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowAllSubjectPractice(true)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3.5 py-2 text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-elevated)]"
                      >
                        {isZh ? "查看全部学科练习" : "View All Subject Practice"}
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                drawerQuestions.map((q, idx) => {
                  const isMulti = isMultiChoiceQuestion(q);
                  const currentSingle = answersByQid[q.id] ?? "";
                  const currentMulti = multiAnswersByQid[q.id] ?? [];
                  const useFormula = Boolean(formulaModeByQid[q.id]);
                  const result = resultsByQid[q.id];
                  const attemptError = attemptErrorByQid[q.id];
                  const isSubmitting = submittingQid === q.id;
                  const canSubmit = isMulti
                    ? currentMulti.length > 0
                    : currentSingle.trim().length > 0;

                  return (
                    <article
                      key={q.id}
                      className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 shadow-2xs"
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-bold text-emerald-600">
                          {isZh ? `第 ${idx + 1} 题` : `Question ${idx + 1}`}
                          {isMulti ? (isZh ? " · 多选" : " · Multi-select") : ""}
                        </span>
                        <span className="rounded bg-[var(--surface-muted)] px-2 py-0.5 text-[var(--ink-secondary)]">
                          {q.sourceName || (isZh ? "巩固题库" : "Practice")}
                        </span>
                      </div>

                      <div className="mt-2 text-sm font-medium text-[var(--ink-primary)]">
                        <RichContentRenderer content={q.questionText} compact />
                      </div>

                      {/* Choice Options */}
                      {q.options.length > 0 ? (
                        <div className="mt-3 space-y-2">
                          {q.options.map((opt, optIdx) => {
                            const key = extractOptionKey(opt);
                            const selected = isMulti
                              ? currentMulti.includes(key)
                              : currentSingle === key || currentSingle === opt;

                            return (
                              <button
                                key={optIdx}
                                type="button"
                                disabled={isSubmitting}
                                onClick={() => {
                                  if (isMulti) {
                                    setMultiAnswersByQid((prev) => {
                                      const cur = prev[q.id] ?? [];
                                      const next = cur.includes(key)
                                        ? cur.filter((k) => k !== key)
                                        : [...cur, key];
                                      return { ...prev, [q.id]: next };
                                    });
                                  } else {
                                    setAnswersByQid((prev) => ({ ...prev, [q.id]: key }));
                                  }
                                }}
                                className={`flex w-full items-center gap-2.5 rounded-xl border px-3 py-2 text-left text-xs transition ${
                                  selected
                                    ? "border-emerald-500 bg-[var(--tone-success-bg)] font-semibold text-[var(--tone-success-ink)]"
                                    : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-primary)] hover:border-emerald-400"
                                }`}
                              >
                                <span
                                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[10px] font-bold ${
                                    selected
                                      ? "border-emerald-600 bg-emerald-600 text-white"
                                      : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)]"
                                  }`}
                                >
                                  {key.length <= 2 ? key : optIdx + 1}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <RichContentRenderer content={opt} compact />
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        /* Open-ended / Formula input */
                        <div className="mt-3 space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-[11px] font-medium text-[var(--ink-secondary)]">
                              {isZh ? "输入你的答案：" : "Your answer:"}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setFormulaModeByQid((prev) => ({
                                  ...prev,
                                  [q.id]: !prev[q.id],
                                }))
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-primary)] hover:opacity-85"
                            >
                              <Sigma className="h-3 w-3 text-indigo-600" />
                              {useFormula
                                ? isZh
                                  ? "切换普通输入"
                                  : "Plain text"
                                : isZh
                                  ? "公式键盘"
                                  : "Formula keyboard"}
                            </button>
                          </div>

                          {useFormula ? (
                            <LazyMathFormulaInput
                              value={currentSingle}
                              onChange={(val) =>
                                setAnswersByQid((prev) => ({ ...prev, [q.id]: val }))
                              }
                              locale={activeLocale}
                              compact
                              disabled={isSubmitting}
                            />
                          ) : (
                            <input
                              type="text"
                              value={currentSingle}
                              disabled={isSubmitting}
                              onChange={(e) =>
                                setAnswersByQid((prev) => ({ ...prev, [q.id]: e.target.value }))
                              }
                              placeholder={
                                isZh ? "输入答案或数学表达式..." : "Enter answer or expression..."
                              }
                              className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-xs text-[var(--ink-primary)] focus:border-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                            />
                          )}
                        </div>
                      )}

                      <div className="mt-3 flex items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={!canSubmit || isSubmitting}
                          onClick={() => void handleSubmitQuestion(q)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-50"
                        >
                          {isSubmitting ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Send className="h-3.5 w-3.5" />
                          )}
                          {isZh ? "提交作答" : "Submit Answer"}
                        </button>
                      </div>

                      {attemptError && (
                        <p className="mt-2 text-xs font-medium text-[var(--tone-danger-ink)]">
                          {attemptError}
                        </p>
                      )}

                      {result && (
                        <div
                          className={`mt-3 rounded-xl border p-3 text-xs ${
                            result.isCorrect
                              ? "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                              : "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 font-bold">
                            <span className="inline-flex items-center gap-1.5">
                              {result.isCorrect ? (
                                <CheckCircle2 className="h-4 w-4" />
                              ) : (
                                <XCircle className="h-4 w-4" />
                              )}
                              {result.isCorrect
                                ? isZh
                                  ? "回答正确！掌握度已提升"
                                  : "Correct! Mastery updated"
                                : isZh
                                  ? "还差一点，看看解析再巩固一下"
                                  : "Not quite — review the explanation below"}
                            </span>
                            {typeof (result.mastery?.pKnow ?? result.pKnow) === "number" && (
                              <span className="rounded-full bg-[var(--surface-card)] px-2 py-0.5 text-[11px] tabular-nums">
                                {isZh ? "最新掌握度" : "Mastery"}{" "}
                                {Math.round((result.mastery?.pKnow ?? result.pKnow ?? 0) * 100)}%
                              </span>
                            )}
                          </div>

                          {result.answerKey && (
                            <div className="mt-1.5">
                              <span className="font-semibold">
                                {isZh ? "参考答案：" : "Reference Answer: "}
                              </span>
                              <RichContentRenderer content={result.answerKey} compact />
                            </div>
                          )}

                          {result.explanation && (
                            <div className="mt-1.5">
                              <span className="font-semibold">
                                {isZh ? "题目解析：" : "Explanation: "}
                              </span>
                              <RichContentRenderer content={result.explanation} compact />
                            </div>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })
              )}
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
