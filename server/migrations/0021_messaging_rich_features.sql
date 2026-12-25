-- Loop 9 Task 2: Home-School Messaging Attachments, Soft Recall & Bilingual Translation Cache

ALTER TABLE home_school_messages ADD COLUMN IF NOT EXISTS attachment_key TEXT;
ALTER TABLE home_school_messages ADD COLUMN IF NOT EXISTS attachment_name TEXT;
ALTER TABLE home_school_messages ADD COLUMN IF NOT EXISTS attachment_mime TEXT;
ALTER TABLE home_school_messages ADD COLUMN IF NOT EXISTS attachment_size INTEGER;
ALTER TABLE home_school_messages ADD COLUMN IF NOT EXISTS recalled_at TIMESTAMPTZ;
ALTER TABLE home_school_messages ADD COLUMN IF NOT EXISTS recalled_by TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE home_school_messages ADD COLUMN IF NOT EXISTS translations_json TEXT;

CREATE INDEX IF NOT EXISTS idx_messages_attachment_key
  ON home_school_messages(attachment_key)
  WHERE attachment_key IS NOT NULL;
