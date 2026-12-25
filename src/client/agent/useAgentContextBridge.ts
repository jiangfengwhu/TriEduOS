import { useEffect, useRef } from "react";
import type { AgentContextLayer, AgentWorkspaceActionHandler } from "../lib/agent-store";
import { useOptionalGlobalAgent } from "./GlobalAgentProvider";

export interface AgentContextBridgeOptions {
  targetTab?: string;
  formKeys?: string[];
  onWorkspaceAction?: AgentWorkspaceActionHandler;
}

/**
 * Declarative hook for workspaces and sub-panels to synchronize real-time
 * business context (class, child, focused assignment/chapter/mistake/report)
 * into the Global Agent Drawer and outgoing AI/Agent requests, and optionally
 * receive bidirectional workspace actions (navigate, focusEntity, prefillForm).
 */
export function useAgentContextBridge(
  sourceId: string,
  layer: AgentContextLayer | null | undefined,
  options?: AgentContextBridgeOptions,
): void {
  const agent = useOptionalGlobalAgent();
  const registerContextLayer = agent?.registerContextLayer;
  const unregisterContextLayer = agent?.unregisterContextLayer;
  const registerWorkspaceActionHandler = agent?.registerWorkspaceActionHandler;
  const unregisterWorkspaceActionHandler = agent?.unregisterWorkspaceActionHandler;
  const scopeKey = agent?.scopeKey;

  const serialized = layer ? JSON.stringify(layer) : "";
  const latestLayerRef = useRef<AgentContextLayer | null | undefined>(layer);
  latestLayerRef.current = layer;

  const latestActionHandlerRef = useRef<AgentWorkspaceActionHandler | undefined>(
    options?.onWorkspaceAction,
  );
  latestActionHandlerRef.current = options?.onWorkspaceAction;
  const hasActionHandler = Boolean(options?.onWorkspaceAction);
  const targetTab = options?.targetTab;
  const formKeysKey = options?.formKeys ? options.formKeys.join(",") : "";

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

  useEffect(() => {
    if (!registerWorkspaceActionHandler || !unregisterWorkspaceActionHandler) return;
    if (!hasActionHandler) {
      unregisterWorkspaceActionHandler(sourceId);
      return;
    }
    const formKeys = formKeysKey ? formKeysKey.split(",") : undefined;
    registerWorkspaceActionHandler(
      sourceId,
      (action) => latestActionHandlerRef.current?.(action),
      { targetTab, formKeys },
    );
    return () => {
      unregisterWorkspaceActionHandler(sourceId);
    };
  }, [
    registerWorkspaceActionHandler,
    unregisterWorkspaceActionHandler,
    sourceId,
    scopeKey,
    hasActionHandler,
    targetTab,
    formKeysKey,
  ]);
}
