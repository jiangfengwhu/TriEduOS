-- 0044_ai_metering_cost_and_token_details.sql
-- Incremental, idempotent schema extension for cache/reasoning token breakdown
-- and integer micro-USD estimated cost accounting on ai_usage_logs.

ALTER TABLE ai_usage_logs
  ADD COLUMN IF NOT EXISTS cached_tokens BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cache_creation_tokens BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reasoning_tokens BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS estimated_cost_micros BIGINT NOT NULL DEFAULT 0;
