-- TriEduOS Migration 0043: Parent Weekly Report Checklist Persistence
-- Forward-only, idempotent PostgreSQL 16 migration.
-- Adds checklist_state_json column to parent_weekly_reports for cross-device companion checklist sync.

ALTER TABLE parent_weekly_reports
  ADD COLUMN IF NOT EXISTS checklist_state_json TEXT NOT NULL DEFAULT '[]';
