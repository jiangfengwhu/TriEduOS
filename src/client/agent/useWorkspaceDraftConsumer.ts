import { useCallback, useEffect, useRef, useState } from "react";
import { useOptionalGlobalAgentActions } from "./GlobalAgentProvider";
import { useAgentContextBridge } from "./useAgentContextBridge";
import type {
  AgentContextLayer,
  AgentWorkspaceAction,
  PendingWorkspaceDraft,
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
 * 2. On mount (e.g. after lazy-loading on cross-tab navigation), idempotently consumes
 *    any matching `pendingWorkspaceDraft` via synchronous `consumeWorkspaceDraft`.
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
    onOtherWorkspaceAction,
  } = options;

  const agentActions = useOptionalGlobalAgentActions();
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

  // Mount / formKey consumption for drafts queued before this lazy panel mounted
  useEffect(() => {
    if (!consumeWorkspaceDraft) return;
    const allowedKeys = formKeysKey ? formKeysKey.split(",") : [];
    for (const key of allowedKeys) {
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
  }, [consumeWorkspaceDraft, formKeysKey, applyDraftPayload]);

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
