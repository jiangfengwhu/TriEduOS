-- 0047_observability_group_triage_and_event_id_index.sql
-- Add error group triage lifecycle columns (status, resolved_at, resolved_by, resolved_in_release),
-- status-aware query indexes, and a partial event_id lookup index for observability_error_events.

ALTER TABLE observability_error_groups
    ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'open';

ALTER TABLE observability_error_groups
    ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ;

ALTER TABLE observability_error_groups
    ADD COLUMN IF NOT EXISTS resolved_by TEXT NOT NULL DEFAULT '';

ALTER TABLE observability_error_groups
    ADD COLUMN IF NOT EXISTS resolved_in_release TEXT NOT NULL DEFAULT '';

UPDATE observability_error_groups
SET status = 'open'
WHERE status IS NULL OR status NOT IN ('open', 'resolved', 'ignored');

UPDATE observability_error_groups
SET resolved_by = ''
WHERE resolved_by IS NULL;

UPDATE observability_error_groups
SET resolved_in_release = ''
WHERE resolved_in_release IS NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint c
        JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE c.conname = 'chk_obs_error_groups_status'
          AND n.nspname = current_schema()
    ) THEN
        ALTER TABLE observability_error_groups
            ADD CONSTRAINT chk_obs_error_groups_status
            CHECK (status IN ('open', 'resolved', 'ignored'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_obs_error_groups_school_status_last_seen
    ON observability_error_groups (school_id, status, last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_obs_error_groups_school_status_count
    ON observability_error_groups (school_id, status, occurrence_count DESC, last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_obs_error_events_school_event_id
    ON observability_error_events (school_id, event_id, created_at DESC)
    WHERE event_id <> '';
