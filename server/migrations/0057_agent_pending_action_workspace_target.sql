-- 0057_agent_pending_action_workspace_target.sql
-- Persist HITL workspace prefill target metadata on agent_pending_actions as SSOT.

ALTER TABLE agent_pending_actions
    ADD COLUMN IF NOT EXISTS workspace_target_json TEXT;
