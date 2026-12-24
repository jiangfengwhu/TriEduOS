import { useEffect, useRef } from "react";
import type { AgentContextLayer } from "../lib/agent-store";
import { useOptionalGlobalAgent } from "./GlobalAgentProvider";

/**
 * Declarative hook for workspaces and sub-panels to synchronize real-time
 * business context (class, child, focused assignment/chapter/mistake/report)
 * into the Global Agent Drawer and outgoing AI/Agent requests.
 */
export function useAgentContextBridge(
  sourceId: string,
  layer: AgentContextLayer | null | undefined,
): void {
  const agent = useOptionalGlobalAgent();
  const registerContextLayer = agent?.registerContextLayer;
  const unregisterContextLayer = agent?.unregisterContextLayer;
  const serialized = layer ? JSON.stringify(layer) : "";
  const latestLayerRef = useRef<AgentContextLayer | null | undefined>(layer);
  latestLayerRef.current = layer;

  useEffect(() => {
    if (!registerContextLayer || !unregisterContextLayer) return;
    if (!serialized || !latestLayerRef.current) {
      unregisterContextLayer(sourceId);
      return;
    }
    registerContextLayer(sourceId, latestLayerRef.current);
  }, [registerContextLayer, unregisterContextLayer, sourceId, serialized]);

  useEffect(() => {
    if (!unregisterContextLayer) return;
    return () => {
      unregisterContextLayer(sourceId);
    };
  }, [unregisterContextLayer, sourceId]);
}
