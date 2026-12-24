-- TriEduOS: Announcement Parent Receipt Acknowledgements
-- Tracks parent receipt confirmations for class and school-wide announcements.

CREATE TABLE IF NOT EXISTS announcement_receipts (
  announcement_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  acknowledged_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (announcement_id, user_id),
  FOREIGN KEY (announcement_id) REFERENCES announcements(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_announcement_receipts_ann
  ON announcement_receipts (announcement_id);
