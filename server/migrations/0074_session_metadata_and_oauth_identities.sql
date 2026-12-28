-- 0074_session_metadata_and_oauth_identities.sql
-- Wave 65: Add device metadata and last_active_at to user_sessions,
-- and create user_identities table for standard OIDC/OAuth2 SSO binding.

ALTER TABLE user_sessions
    ADD COLUMN IF NOT EXISTS device_type TEXT NOT NULL DEFAULT '';

ALTER TABLE user_sessions
    ADD COLUMN IF NOT EXISTS browser_name TEXT NOT NULL DEFAULT '';

ALTER TABLE user_sessions
    ADD COLUMN IF NOT EXISTS os_name TEXT NOT NULL DEFAULT '';

ALTER TABLE user_sessions
    ADD COLUMN IF NOT EXISTS client_ip TEXT NOT NULL DEFAULT '';

ALTER TABLE user_sessions
    ADD COLUMN IF NOT EXISTS user_agent_summary TEXT NOT NULL DEFAULT '';

ALTER TABLE user_sessions
    ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_user_sessions_user_active
    ON user_sessions (user_id, last_active_at DESC)
    WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS user_identities (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    provider_subject TEXT NOT NULL,
    email TEXT NOT NULL DEFAULT '',
    email_verified BOOLEAN NOT NULL DEFAULT FALSE,
    display_name TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_user_identities_provider_subject UNIQUE (provider, provider_subject)
);

CREATE INDEX IF NOT EXISTS idx_user_identities_user_id
    ON user_identities (user_id);
