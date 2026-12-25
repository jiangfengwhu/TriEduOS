-- 0033_observability_school_isolation.sql
-- Add school_id multi-tenant isolation columns, composite unique key (school_id, fingerprint),
-- and school-scoped query indexes to observability error aggregation and event tables.

ALTER TABLE observability_error_groups
    ADD COLUMN IF NOT EXISTS school_id TEXT NOT NULL DEFAULT '';

ALTER TABLE observability_error_events
    ADD COLUMN IF NOT EXISTS school_id TEXT NOT NULL DEFAULT '';

UPDATE observability_error_groups
SET school_id = ''
WHERE school_id IS NULL;

UPDATE observability_error_events
SET school_id = ''
WHERE school_id IS NULL;

ALTER TABLE observability_error_groups
    DROP CONSTRAINT IF EXISTS observability_error_groups_fingerprint_key;

DROP INDEX IF EXISTS observability_error_groups_fingerprint_key;

CREATE UNIQUE INDEX IF NOT EXISTS uq_obs_error_groups_school_fingerprint
    ON observability_error_groups (school_id, fingerprint);

CREATE INDEX IF NOT EXISTS idx_obs_error_groups_school_last_seen
    ON observability_error_groups (school_id, last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_obs_error_groups_school_count_last_seen
    ON observability_error_groups (school_id, occurrence_count DESC, last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_obs_error_events_school_created
    ON observability_error_events (school_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_obs_error_events_school_request_id
    ON observability_error_events (school_id, request_id, created_at DESC)
    WHERE request_id <> '';
