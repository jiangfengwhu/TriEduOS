-- TriEduOS Loop 7: Announcement Attachments, Non-Destructive Edits & Remind Cooldown
-- Backward-compatible ALTER TABLE preserving all existing announcement_receipts.

ALTER TABLE announcements ADD COLUMN IF NOT EXISTS attachment_key TEXT;
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS attachment_name TEXT;
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS attachment_mime TEXT;
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS last_reminded_at TIMESTAMPTZ;
