import { useEffect, useMemo, useState } from "react";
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
  ShieldCheck,
} from "lucide-react";
import type {
  KnowledgeGraphResponse,
  OerQuestionItem,
  OerSourceItem,
} from "../../../shared/types";
import { useAgentContextBridge } from "../../agent/useAgentContextBridge";
import {
  fetchOerQuestions,
  fetchOerSources,
  fetchStudentKnowledgeGraph,
} from "../../lib/api";

interface KnowledgeGraphPanelProps {
  locale: "zh-CN" | "en";
}

function layoutDagNodes(
  rawNodes: Node[],
  rawEdges: Edge[],
): { nodes: Node[]; edges: Edge[] } {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: "LR", nodesep: 42, ranksep: 88 });

  const nodeW = 210;
  const nodeH = 74;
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

export default function KnowledgeGraphPanel({ locale }: KnowledgeGraphPanelProps) {
  const isZh = locale === "zh-CN";
  const [graph, setGraph] = useState<KnowledgeGraphResponse | null>(null);
  const [oerSources, setOerSources] = useState<OerSourceItem[]>([]);
  const [oerQuestions, setOerQuestions] = useState<OerQuestionItem[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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
        setError(err instanceof Error ? err.message : "Failed to load knowledge graph");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  const weakPrerequisites = useMemo(() => {
    if (!graph) return [];
    const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
    const blockerMap = new Map<string, string[]>();
    for (const [targetId, rootIds] of Object.entries(graph.weakRootCauses ?? {})) {
      const targetNode = nodeMap.get(targetId);
      const targetLabel = targetNode ? (isZh ? targetNode.nameZh : targetNode.nameEn) : targetId;
      for (const rootId of rootIds) {
        if (!blockerMap.has(rootId)) blockerMap.set(rootId, []);
        blockerMap.get(rootId)!.push(targetLabel);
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

  const knowledgeGraphBridgeLayer = useMemo(() => {
    if (!graph) return null;
    const selectedNode = selectedNodeId
      ? graph.nodes.find((n) => n.id === selectedNodeId) ?? null
      : null;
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
        sublabel: `${isZh ? "薄弱先修" : "Weak prereq"} ${Math.round(wp.pKnow * 100)}%`,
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
      summary: summaryParts.join("｜") || `知识图谱共 ${graph.nodes.length} 个节点`,
    };
  }, [graph, isZh, selectedNodeId, weakPrerequisites]);

  useAgentContextBridge("knowledge-graph", knowledgeGraphBridgeLayer);

  const { nodes, edges } = useMemo(() => {
    if (!graph) return { nodes: [] as Node[], edges: [] as Edge[] };

    const rfNodes: Node[] = graph.nodes.map((node) => {
      const pct = Math.round(node.pKnow * 100);
      const isWeakPrereq = weakPrereqSet.has(node.id);
      const isMastered = node.pKnow >= 0.85;
      const isWeak = node.pKnow < 0.6;
      const borderColor = isWeakPrereq
        ? "#e11d48"
        : isMastered
          ? "#10b981"
          : isWeak
            ? "#f59e0b"
            : "#6366f1";
      const bgColor = isWeakPrereq
        ? "#fff1f2"
        : isMastered
          ? "#ecfdf5"
          : isWeak
            ? "#fffbeb"
            : "#eef2ff";

      return {
        id: node.id,
        data: {
          label: (
            <div className="text-left">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs font-bold text-slate-900">
                  {isZh ? node.nameZh : node.nameEn}
                </span>
                <span
                  className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold"
                  style={{ backgroundColor: borderColor, color: "#ffffff" }}
                >
                  {pct}%
                </span>
              </div>
              <div className="mt-1 flex items-center justify-between text-[10px] text-slate-600">
                <span>{isZh ? node.subjectZh : node.subjectEn}</span>
                <span>
                  {node.attempts > 0
                    ? `${node.correctCount}/${node.attempts} ${isZh ? "次作答" : "obs"}`
                    : isZh
                      ? "先验 BKT"
                      : "Prior BKT"}
                </span>
              </div>
            </div>
          ),
        },
        position: { x: 0, y: 0 },
        style: {
          width: 210,
          borderRadius: 12,
          border: `2px solid ${borderColor}`,
          background: bgColor,
          padding: "8px 10px",
          boxShadow: isWeakPrereq
            ? "0 0 0 3px rgba(225, 29, 72, 0.16)"
            : "0 2px 6px rgba(15, 23, 42, 0.06)",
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

    return layoutDagNodes(rfNodes, rfEdges);
  }, [graph, isZh, weakPrereqSet]);

  const selectedNode = useMemo(
    () => graph?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [graph, selectedNodeId],
  );

  const filteredOerQuestions = useMemo(() => {
    if (!selectedNodeId) return oerQuestions.slice(0, 6);
    const matched = oerQuestions.filter((q) => q.knowledgeNodeId === selectedNodeId);
    return matched.length > 0 ? matched : oerQuestions.slice(0, 4);
  }, [oerQuestions, selectedNodeId]);

  if (loading) {
    return (
      <div className="flex items-center justify-center rounded-2xl border border-slate-200 bg-white py-16 text-sm text-slate-500">
        <Loader2 className="mr-2 h-5 w-5 animate-spin text-indigo-600" />
        {isZh ? "正在计算 BKT 知识点掌握概率与 DAG 依赖图谱..." : "Loading BKT knowledge graph..."}
      </div>
    );
  }

  if (error || !graph) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-700">
        {error || (isZh ? "知识图谱加载失败" : "Unable to load knowledge graph")}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Weak Prerequisite Diagnosis Banner */}
      {weakPrerequisites.length > 0 ? (
        <div className="rounded-2xl border border-rose-200 bg-rose-50/80 p-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
            <div className="flex-1">
              <h4 className="text-sm font-bold text-rose-900">
                {isZh
                  ? "BKT 前置薄弱溯源预警（建议优先补齐底层前置知识点）"
                  : "BKT Weak Prerequisite Trace (Prioritize Foundational Skills)"}
              </h4>
              <div className="mt-2 flex flex-wrap gap-2">
                {weakPrerequisites.map((wp) => (
                  <button
                    key={wp.nodeId}
                    type="button"
                    onClick={() => setSelectedNodeId(wp.nodeId)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-800 shadow-2xs hover:bg-rose-100"
                  >
                    <GitBranch className="h-3.5 w-3.5 text-rose-600" />
                    <span>{isZh ? wp.nameZh : wp.nameEn}</span>
                    <span className="rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                      {Math.round(wp.pKnow * 100)}%
                    </span>
                    {wp.blocksNodes.length > 0 && (
                      <span className="text-[11px] text-rose-600">
                        → {isZh ? "影响" : "blocks"} {wp.blocksNodes.join("、")}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-2.5 rounded-2xl border border-emerald-200 bg-emerald-50/80 px-4 py-3 text-xs font-medium text-emerald-800">
          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          {isZh
            ? "当前前置知识点掌握稳固，可继续向高阶综合专题推进。"
            : "Prerequisite knowledge nodes are solid. Ready for advanced topics."}
        </div>
      )}

      {/* Interactive React Flow DAG Canvas */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
          <div className="flex items-center gap-2">
            <GitBranch className="h-4 w-4 text-indigo-600" />
            <h4 className="text-sm font-bold text-slate-900">
              {isZh ? "知识点有向无环图 (DAG) · BKT 贝叶斯掌握度追踪" : "Knowledge Graph (DAG) · BKT Mastery"}
            </h4>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600">
            <span className="inline-flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" />
              {isZh ? "已掌握 ≥85%" : "Mastered ≥85%"}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-full bg-indigo-500" />
              {isZh ? "巩固中 60-84%" : "Developing 60-84%"}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-full bg-amber-500" />
              {isZh ? "薄弱 <60%" : "Weak <60%"}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-full bg-rose-600" />
              {isZh ? "阻塞后续的前置薄弱点" : "Blocking Prerequisite"}
            </span>
          </div>
        </div>

        <div className="h-[380px] w-full bg-slate-50/60">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            fitView
            onNodeClick={(_ev, node) => setSelectedNodeId(node.id)}
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={18} size={1} color="#cbd5e1" />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>

        {selectedNode && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 bg-indigo-50/40 px-4 py-3 text-xs">
            <div>
              <span className="font-bold text-slate-900">
                {isZh ? selectedNode.nameZh : selectedNode.nameEn}
              </span>
              <span className="ml-2 text-slate-600">
                BKT P(Known) = {Math.round(selectedNode.pKnow * 100)}% ·{" "}
                {isZh ? "观测次数" : "Observations"}: {selectedNode.attempts} (
                {isZh ? "正确" : "Correct"}: {selectedNode.correctCount})
              </span>
            </div>
            <button
              type="button"
              onClick={() => setSelectedNodeId(null)}
              className="font-medium text-indigo-600 hover:underline"
            >
              {isZh ? "显示全部节点题库" : "Show all OER questions"}
            </button>
          </div>
        )}
      </div>

      {/* License-Gated OER Question Bank */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-emerald-600" />
            <h4 className="text-sm font-bold text-slate-900">
              {isZh ? "合规开源题库 (OER · 许可证白名单门禁)" : "License-Gated OER Question Bank"}
            </h4>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {oerSources.map((src) => (
              <span
                key={src.id}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                  src.status === "approved"
                    ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                    : "bg-rose-50 text-rose-700 border border-rose-200"
                }`}
              >
                <ShieldCheck className="h-3 w-3" />
                {src.name} ({src.contentLicense})
              </span>
            ))}
          </div>
        </div>

        {filteredOerQuestions.length === 0 ? (
          <p className="mt-3 text-xs text-slate-500">
            {isZh
              ? "当前暂无已挂载的开源题库题目。"
              : "No approved OER questions available yet."}
          </p>
        ) : (
          <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
            {filteredOerQuestions.map((q) => (
              <div
                key={q.id}
                className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded bg-indigo-100 px-1.5 py-0.5 font-semibold text-indigo-700">
                    {q.sourceName || "OER"}
                  </span>
                  <span className="text-[11px] text-slate-500">
                    {q.knowledgePointRoutes[0] || q.subjectCode}
                  </span>
                </div>
                <p className="mt-2 font-medium text-slate-800">{q.questionText}</p>
                {q.options.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {q.options.map((opt, idx) => (
                      <span
                        key={idx}
                        className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-700"
                      >
                        {opt}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
