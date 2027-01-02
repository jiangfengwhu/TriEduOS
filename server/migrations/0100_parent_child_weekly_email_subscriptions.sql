-- Per-child parent weekly email summary subscriptions with backfill from account-level preferences

CREATE TABLE IF NOT EXISTS parent_child_weekly_email_subscriptions (
  parent_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  student_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  enable_weekly_email_summary INTEGER NOT NULL DEFAULT 0
    CHECK (enable_weekly_email_summary IN (0, 1)),
  weekly_email_frequency TEXT NOT NULL DEFAULT 'off'
    CHECK (weekly_email_frequency IN ('off', 'weekly')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (parent_user_id, student_user_id)
);

CREATE INDEX IF NOT EXISTS idx_parent_child_weekly_email_subs_enabled
  ON parent_child_weekly_email_subscriptions(parent_user_id, student_user_id)
  WHERE enable_weekly_email_summary = 1 AND weekly_email_frequency = 'weekly';

INSERT INTO parent_child_weekly_email_subscriptions (
  parent_user_id,
  student_user_id,
  enable_weekly_email_summary,
  weekly_email_frequency,
  updated_at
)
SELECT
  psl.parent_user_id,
  psl.student_user_id,
  CASE
    WHEN np.enable_weekly_email_summary = 1 AND np.weekly_email_frequency = 'weekly' THEN 1
    ELSE 0
  END,
  CASE
    WHEN np.enable_weekly_email_summary = 1 AND np.weekly_email_frequency = 'weekly' THEN 'weekly'
    ELSE 'off'
  END,
  COALESCE(np.updated_at, NOW())
FROM parent_student_links psl
JOIN notification_preferences np ON np.user_id = psl.parent_user_id
WHERE np.enable_weekly_email_summary = 1
ON CONFLICT (parent_user_id, student_user_id) DO NOTHING;
