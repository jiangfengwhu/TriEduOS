-- 0029_observability_errors.sql
-- PostgreSQL 16 native error aggregation groups and sampled error events tables
-- for full-stack observability (frontend telemetry + backend 5xx/panic capture).

CREATE TABLE IF NOT EXISTS observability_error_groups (
    id                 TEXT PRIMARY KEY,
    fingerprint        TEXT NOT NULL UNIQUE,
    source             TEXT NOT NULL CHECK (source IN ('frontend', 'backend')),
    error_type         TEXT NOT NULL,
    normalized_message TEXT NOT NULL,
    sample_message     TEXT NOT NULL,
    sample_stack       TEXT NOT NULL DEFAULT '',
    route              TEXT NOT NULL DEFAULT '',
    release_version    TEXT NOT NULL DEFAULT '',
    status_code        INTEGER,
    affected_roles     TEXT[] NOT NULL DEFAULT '{}',
    occurrence_count   BIGINT NOT NULL DEFAULT 1,
    first_seen_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS observability_error_events (
    id              TEXT PRIMARY KEY,
    group_id        TEXT NOT NULL REFERENCES observability_error_groups(id) ON DELETE CASCADE,
    event_id        TEXT NOT NULL DEFAULT '',
    request_id      TEXT NOT NULL DEFAULT '',
    source          TEXT NOT NULL CHECK (source IN ('frontend', 'backend')),
    error_type      TEXT NOT NULL,
    message         TEXT NOT NULL,
    stack           TEXT NOT NULL DEFAULT '',
    route           TEXT NOT NULL DEFAULT '',
    release_version TEXT NOT NULL DEFAULT '',
    role            TEXT NOT NULL DEFAULT 'anonymous',
    http_status     INTEGER,
    metadata        JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_obs_error_groups_source_last_seen
    ON observability_error_groups (source, last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_obs_error_groups_release_last_seen
    ON observability_error_groups (release_version, last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_obs_error_groups_route_last_seen
    ON observability_error_groups (route, last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_obs_error_groups_count_last_seen
    ON observability_error_groups (occurrence_count DESC, last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_obs_error_events_request_id
    ON observability_error_events (request_id, created_at DESC)
    WHERE request_id <> '';

CREATE INDEX IF NOT EXISTS idx_obs_error_events_group_created
    ON observability_error_events (group_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_obs_error_events_source_release_created
    ON observability_error_events (source, release_version, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_obs_error_events_route_role_created
    ON observability_error_events (route, role, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_obs_error_events_created_at
    ON observability_error_events (created_at DESC);
