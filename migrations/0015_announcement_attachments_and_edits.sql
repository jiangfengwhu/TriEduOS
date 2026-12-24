-- TriEduOS Loop 7: Announcement Attachments, Non-Destructive Edits & Remind Cooldown
-- Backward-compatible ALTER TABLE preserving all existing announcement_receipts.

ALTER TABLE announcements ADD COLUMN attachment_key TEXT;
ALTER TABLE announcements ADD COLUMN attachment_name TEXT;
ALTER TABLE announcements ADD COLUMN attachment_mime TEXT;
ALTER TABLE announcements ADD COLUMN updated_at TEXT;
ALTER TABLE announcements ADD COLUMN last_reminded_at TEXT;
