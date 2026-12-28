-- 0064_observability_indexes_and_cleanup_tuning.sql
-- Strictly numbered sequentially after 0063_bkt_fsrs_integrity_and_pagination.sql.
-- 1. Adds a standalone B-Tree index on observability_error_groups(last_seen_at) for CleanupExpired.
-- 2. Adds pg_trgm GIN indexes on observability_error_groups(route) and observability_error_events(route)
--    for ILIKE '%...%' route diagnostics filters (reusing public.pg_trgm enabled in 0038).
-- 3. Adds a GIN index on observability_error_groups(affected_roles) for role = ANY(affected_roles).
-- 4. Drops redundant legacy global indexes from 0029 superseded by 0033 tenant-scoped indexes
--    and the new pg_trgm route indexes to reduce write amplification.

DO $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('trieduos_extension_pg_trgm'));
    IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
        CREATE EXTENSION pg_trgm WITH SCHEMA public;
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_obs_error_groups_last_seen_at
    ON observability_error_groups (last_seen_at ASC);

CREATE INDEX IF NOT EXISTS idx_obs_error_groups_route_trgm
    ON observability_error_groups USING gin (route public.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_obs_error_events_route_trgm
    ON observability_error_events USING gin (route public.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_obs_error_groups_affected_roles_gin
    ON observability_error_groups USING gin (affected_roles);

DROP INDEX IF EXISTS idx_obs_error_groups_count_last_seen;
DROP INDEX IF EXISTS idx_obs_error_events_request_id;
DROP INDEX IF EXISTS idx_obs_error_groups_route_last_seen;
DROP INDEX IF EXISTS idx_obs_error_events_route_role_created;
