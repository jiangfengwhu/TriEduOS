-- Loop 9 Task 2: Home-School Messaging Attachments, Soft Recall & Bilingual Translation Cache
PRAGMA foreign_keys = ON;

ALTER TABLE home_school_messages ADD COLUMN attachment_key TEXT;
ALTER TABLE home_school_messages ADD COLUMN attachment_name TEXT;
ALTER TABLE home_school_messages ADD COLUMN attachment_mime TEXT;
ALTER TABLE home_school_messages ADD COLUMN attachment_size INTEGER;
ALTER TABLE home_school_messages ADD COLUMN recalled_at TEXT;
ALTER TABLE home_school_messages ADD COLUMN recalled_by TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE home_school_messages ADD COLUMN translations_json TEXT;

CREATE INDEX IF NOT EXISTS idx_messages_attachment_key
  ON home_school_messages(attachment_key)
  WHERE attachment_key IS NOT NULL;
