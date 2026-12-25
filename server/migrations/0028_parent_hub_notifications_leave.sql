-- 0028: Parent hub, bilingual/silent notifications, and half-day leave duration slots

-- 1. Extend notifications with bilingual English fields and quiet-hours silence flag
ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS title_en TEXT NOT NULL DEFAULT '';

ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS body_en TEXT NOT NULL DEFAULT '';

ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS is_silent INTEGER NOT NULL DEFAULT 0 CHECK (is_silent IN (0, 1));

-- 2. Extend leave_requests with half-day granularity (full_day | morning | afternoon)
ALTER TABLE leave_requests
  ADD COLUMN IF NOT EXISTS duration_slot TEXT NOT NULL DEFAULT 'full_day'
    CHECK (duration_slot IN ('full_day', 'morning', 'afternoon'));
