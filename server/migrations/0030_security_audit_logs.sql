-- 0030_security_audit_logs.sql
-- Unified immutable security audit log table for high-risk administrative,
-- grading, authentication, family-link, roster, and destructive content actions.

CREATE TABLE IF NOT EXISTS security_audit_logs (
    id              TEXT PRIMARY KEY,
    school_id       TEXT NOT NULL DEFAULT '',
    actor_id        TEXT NOT NULL DEFAULT '',
    actor_role      TEXT NOT NULL DEFAULT '',
    action          TEXT NOT NULL,
    resource_type   TEXT NOT NULL,
    resource_id     TEXT NOT NULL DEFAULT '',
    before_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    after_snapshot  JSONB NOT NULL DEFAULT '{}'::jsonb,
    ip_address      TEXT NOT NULL DEFAULT '',
    user_agent      TEXT NOT NULL DEFAULT '',
    request_id      TEXT NOT NULL DEFAULT '',
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_security_audit_logs_school_created
    ON security_audit_logs (school_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_security_audit_logs_resource_created
    ON security_audit_logs (resource_type, resource_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_security_audit_logs_school_action_created
    ON security_audit_logs (school_id, action, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_security_audit_logs_school_actor_created
    ON security_audit_logs (school_id, actor_id, created_at DESC);
