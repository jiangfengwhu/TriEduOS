import { useEffect, useRef } from "react";
import type { AgentContextLayer, AgentWorkspaceActionHandler } from "../lib/agent-store";
import { useOptionalGlobalAgentActions } from "./GlobalAgentProvider";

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
  const agentActions = useOptionalGlobalAgentActions();
  const registerContextLayer = agentActions?.registerContextLayer;
  const unregisterContextLayer = agentActions?.unregisterContextLayer;
  const registerWorkspaceActionHandler = agentActions?.registerWorkspaceActionHandler;
  const unregisterWorkspaceActionHandler = agentActions?.unregisterWorkspaceActionHandler;

  const lastSerializedRef = useRef<string>("");
  const lastRegisteredSourceIdRef = useRef<string>(sourceId);

  const latestActionHandlerRef = useRef<AgentWorkspaceActionHandler | undefined>(
    options?.onWorkspaceAction,
  );
  latestActionHandlerRef.current = options?.onWorkspaceAction;
  const hasActionHandler = Boolean(options?.onWorkspaceAction);
  const targetTab = options?.targetTab;
  const formKeysKey = options?.formKeys ? options.formKeys.join(",") : "";

  useEffect(() => {
    if (!registerContextLayer || !unregisterContextLayer) return;

    if (lastRegisteredSourceIdRef.current !== sourceId) {
      lastRegisteredSourceIdRef.current = sourceId;
      lastSerializedRef.current = "";
    }

    if (!layer) {
      if (lastSerializedRef.current !== "") {
        lastSerializedRef.current = "";
        unregisterContextLayer(sourceId);
      }
      return;
    }

    const serialized = JSON.stringify(layer);
    if (serialized === lastSerializedRef.current) {
      return;
    }
    lastSerializedRef.current = serialized;
    registerContextLayer(sourceId, layer);
  }, [registerContextLayer, unregisterContextLayer, sourceId, layer]);

  useEffect(() => {
    if (!unregisterContextLayer) return;
    return () => {
      lastSerializedRef.current = "";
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
    hasActionHandler,
    targetTab,
    formKeysKey,
  ]);
}
