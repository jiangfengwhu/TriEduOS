import { useCallback, useEffect, useRef, useState } from "react";
import { useOptionalGlobalAgentActions } from "./GlobalAgentProvider";
import { useAgentContextBridge } from "./useAgentContextBridge";
import {
  AGENT_WORKSPACE_REFRESH_EVENT,
  type AgentContextLayer,
  type AgentWorkspaceAction,
  type AgentWorkspaceRefreshDetail,
  type AgentWorkspaceRefreshDomain,
  type PendingWorkspaceDraft,
} from "../lib/agent-store";

export interface WorkspaceDraftAppliedMeta {
  draftId: string;
  formKey: string;
  label?: string;
  toolName?: string;
  sourceActionId?: string;
  appliedAt: number;
}

export interface UseWorkspaceDraftConsumerOptions<TSnapshot = unknown> {
  sourceId: string;
  contextLayer: AgentContextLayer | null | undefined;
  targetTab: string;
  formKeys: string[];
  /**
   * Called with the incoming draft values when a matching `prefillForm` action
   * or pending workspace draft arrives. Return `false` to reject delivery.
   */
  onApplyDraft: (
    values: Record<string, unknown>,
    meta: { formKey: string; draftId: string; label?: string; toolName?: string },
  ) => boolean | void;
  /**
   * Optional snapshot getter for one-click undo/restore if the user already had
   * unsaved edits in the form before AI prefill.
   */
  captureSnapshot?: () => TSnapshot;
  /**
   * Optional snapshot restorer for one-click undo.
   */
  restoreSnapshot?: (snapshot: TSnapshot) => void;
  /**
   * 面板是否已就绪（如联系人/班级列表等异步依赖加载完成）。默认 `true` 保持向后兼容。
   * 仅当 `isReady === true` 时才尝试应用并消费跨标签草稿。
   */
  isReady?: boolean;
  /**
   * Optional handler for non-prefill actions (`navigate`, `focusEntity`) routed to this panel.
   */
  onOtherWorkspaceAction?: (action: AgentWorkspaceAction) => boolean | void;
}

export interface WorkspaceDraftConsumerResult {
  appliedDraft: WorkspaceDraftAppliedMeta | null;
  canUndo: boolean;
  dismissBanner: () => void;
  undoDraft: () => void;
}

/**
 * Unified declarative consumer hook for business form panels:
 * 1. Registers the panel's context layer + bidirectional `onWorkspaceAction` handler
 *    via `useAgentContextBridge`.
 * 2. On mount / readiness (e.g. after lazy-loading + async data hydration), peeks any
 *    matching `pendingWorkspaceDraft`, applies it via `onApplyDraft`, and only calls
 *    `consumeWorkspaceDraft` when `onApplyDraft` does not return `false`.
 * 3. Deduplicates by `draft.id` so a draft is never applied twice.
 * 4. Tracks an "AI Prefilled" banner state + optional one-click undo snapshot.
 */
export function useWorkspaceDraftConsumer<TSnapshot = unknown>(
  options: UseWorkspaceDraftConsumerOptions<TSnapshot>,
): WorkspaceDraftConsumerResult {
  const {
    sourceId,
    contextLayer,
    targetTab,
    formKeys,
    onApplyDraft,
    captureSnapshot,
    restoreSnapshot,
    isReady = true,
    onOtherWorkspaceAction,
  } = options;

  const agentActions = useOptionalGlobalAgentActions();
  const peekWorkspaceDraft = agentActions?.peekWorkspaceDraft;
  const consumeWorkspaceDraft = agentActions?.consumeWorkspaceDraft;

  const [appliedDraft, setAppliedDraft] = useState<WorkspaceDraftAppliedMeta | null>(null);
  const [previousSnapshot, setPreviousSnapshot] = useState<TSnapshot | null>(null);
  const consumedIdsRef = useRef<Set<string>>(new Set());

  const onApplyDraftRef = useRef(onApplyDraft);
  onApplyDraftRef.current = onApplyDraft;
  const captureSnapshotRef = useRef(captureSnapshot);
  captureSnapshotRef.current = captureSnapshot;
  const restoreSnapshotRef = useRef(restoreSnapshot);
  restoreSnapshotRef.current = restoreSnapshot;
  const onOtherActionRef = useRef(onOtherWorkspaceAction);
  onOtherActionRef.current = onOtherWorkspaceAction;
  const isReadyRef = useRef(isReady);
  isReadyRef.current = isReady;
  const formKeysKey = formKeys.join(",");

  const applyDraftPayload = useCallback(
    (
      draftId: string,
      formKey: string,
      values: Record<string, unknown>,
      meta?: { label?: string; toolName?: string; sourceActionId?: string },
    ): boolean => {
      if (consumedIdsRef.current.has(draftId)) {
        return true;
      }
      const snapshot = captureSnapshotRef.current ? captureSnapshotRef.current() : null;
      const applied = onApplyDraftRef.current(values, {
        formKey,
        draftId,
        label: meta?.label,
        toolName: meta?.toolName,
      });
      if (applied === false) {
        return false;
      }
      consumedIdsRef.current.add(draftId);
      if (snapshot !== null) {
        setPreviousSnapshot(snapshot);
      }
      setAppliedDraft({
        draftId,
        formKey,
        label: meta?.label,
        toolName: meta?.toolName,
        sourceActionId: meta?.sourceActionId,
        appliedAt: Date.now(),
      });
      return true;
    },
    [],
  );

  const handleWorkspaceAction = useCallback(
    (action: AgentWorkspaceAction): boolean | void => {
      if (action.type === "prefillForm") {
        const key = action.targetFormKey?.trim() || "";
        const allowedKeys = formKeysKey ? formKeysKey.split(",") : [];
        if (allowedKeys.length > 0 && key && !allowedKeys.includes(key)) {
          return false;
        }
        // 面板尚未就绪时暂不消费，保留在 pendingWorkspaceDraft 中等待 isReady 变为 true
        if (!isReadyRef.current) {
          return false;
        }
        const draftId = action.id?.trim() || `action_${Date.now()}`;
        const ok = applyDraftPayload(draftId, key || allowedKeys[0] || "generic", action.draftValues ?? {}, {
          label: action.label,
          toolName: action.toolName,
          sourceActionId: action.sourceActionId,
        });
        if (ok && consumeWorkspaceDraft && key) {
          // Clear matching pendingWorkspaceDraft so mount effect won't re-consume
          consumeWorkspaceDraft(key);
        }
        return ok;
      }
      if (onOtherActionRef.current) {
        return onOtherActionRef.current(action);
      }
      return false;
    },
    [applyDraftPayload, consumeWorkspaceDraft, formKeysKey],
  );

  useAgentContextBridge(sourceId, contextLayer, {
    targetTab,
    formKeys,
    onWorkspaceAction: handleWorkspaceAction,
  });

  // 就绪门控消费：仅在 isReady === true 时先窥视并应用草稿，应用成功后再调用 consumeWorkspaceDraft 销毁
  useEffect(() => {
    if (!isReady || !consumeWorkspaceDraft) return;
    const allowedKeys = formKeysKey ? formKeysKey.split(",") : [];
    for (const key of allowedKeys) {
      if (peekWorkspaceDraft) {
        const pending: PendingWorkspaceDraft | null = peekWorkspaceDraft(key);
        if (pending) {
          const applied = applyDraftPayload(pending.id, pending.formKey, pending.values, {
            label: pending.label,
            toolName: pending.toolName,
            sourceActionId: pending.sourceActionId,
          });
          if (applied) {
            consumeWorkspaceDraft(key);
          }
          break;
        }
      } else {
        const pending: PendingWorkspaceDraft | null = consumeWorkspaceDraft(key);
        if (pending) {
          applyDraftPayload(pending.id, pending.formKey, pending.values, {
            label: pending.label,
            toolName: pending.toolName,
            sourceActionId: pending.sourceActionId,
          });
          break;
        }
      }
    }
  }, [isReady, peekWorkspaceDraft, consumeWorkspaceDraft, formKeysKey, applyDraftPayload]);

  const dismissBanner = useCallback(() => {
    setAppliedDraft(null);
    setPreviousSnapshot(null);
  }, []);

  const undoDraft = useCallback(() => {
    if (previousSnapshot !== null && restoreSnapshotRef.current) {
      restoreSnapshotRef.current(previousSnapshot);
    }
    setAppliedDraft(null);
    setPreviousSnapshot(null);
  }, [previousSnapshot]);

  return {
    appliedDraft,
    canUndo: previousSnapshot !== null && Boolean(restoreSnapshot),
    dismissBanner,
    undoDraft,
  };
}

/**
 * 订阅由 GlobalAgentProvider 在 HITL 动作确认落库后广播的业务域静默刷新事件。
 */
export function useAgentWorkspaceRefresh(
  domains: readonly AgentWorkspaceRefreshDomain[],
  onRefresh: (detail: AgentWorkspaceRefreshDetail) => void,
  enabled = true,
): void {
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const domainsKey = domains.join(",");

  useEffect(() => {
    if (!enabled || typeof window === "undefined" || !domainsKey) return;
    const targetDomains = new Set(domainsKey.split(","));
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<AgentWorkspaceRefreshDetail>).detail;
      if (!detail || !Array.isArray(detail.domains)) return;
      if (detail.domains.some((d) => targetDomains.has(d))) {
        onRefreshRef.current(detail);
      }
    };
    window.addEventListener(AGENT_WORKSPACE_REFRESH_EVENT, handler);
    return () => window.removeEventListener(AGENT_WORKSPACE_REFRESH_EVENT, handler);
  }, [domainsKey, enabled]);
}
