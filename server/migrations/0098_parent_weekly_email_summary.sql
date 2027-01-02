-- Parent Weekly Email Summary Subscription Preferences & Delivery Idempotency

ALTER TABLE notification_preferences
  ADD COLUMN IF NOT EXISTS enable_weekly_email_summary INTEGER NOT NULL DEFAULT 0
    CHECK (enable_weekly_email_summary IN (0, 1));

ALTER TABLE notification_preferences
  ADD COLUMN IF NOT EXISTS weekly_email_frequency TEXT NOT NULL DEFAULT 'off'
    CHECK (weekly_email_frequency IN ('off', 'weekly'));

ALTER TABLE parent_weekly_reports
  ADD COLUMN IF NOT EXISTS email_sent_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_parent_weekly_reports_email_sent
  ON parent_weekly_reports(parent_user_id, student_user_id, week_start, week_end)
  WHERE email_sent_at IS NOT NULL;
