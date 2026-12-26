-- 0042_multimodal_chat_attachments.sql
-- Persist lightweight multimodal attachment metadata (name, mimeType, thumbnail dataUrl)
-- for student Socratic tutor messages and global agent runs.

ALTER TABLE student_tutor_messages
  ADD COLUMN IF NOT EXISTS attachments_json TEXT NOT NULL DEFAULT '[]';

ALTER TABLE agent_runs
  ADD COLUMN IF NOT EXISTS attachments_json TEXT NOT NULL DEFAULT '[]';
