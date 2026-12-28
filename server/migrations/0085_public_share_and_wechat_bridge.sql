-- 渐进式微信与 Excel 共存桥接：免登录只读分享链接与公告免登录回执数据模型（PostgreSQL 16）。
-- 幂等迁移，延续 0084_parent_conference_booking.sql。
-- 注：家长周报家庭行动清单已由 0043_parent_weekly_checklist.sql（parent_weekly_reports.checklist_state_json）持久化，本迁移直接复用，不重复建表。

CREATE TABLE IF NOT EXISTS public_share_links (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  resource_type TEXT NOT NULL
    CHECK (resource_type IN ('announcement', 'assignment', 'weekly_report')),
  resource_id TEXT NOT NULL,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  class_id TEXT REFERENCES grades_classes(id) ON DELETE SET NULL,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  passcode_hash TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_public_share_links_school_resource
  ON public_share_links(school_id, resource_type, resource_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_public_share_links_creator
  ON public_share_links(created_by, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_public_share_links_active_expires
  ON public_share_links(expires_at)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS public_announcement_receipts (
  id TEXT PRIMARY KEY,
  share_link_id TEXT NOT NULL REFERENCES public_share_links(id) ON DELETE CASCADE,
  announcement_id TEXT NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  student_name TEXT NOT NULL,
  signer_note TEXT NOT NULL DEFAULT '',
  ip_hash TEXT NOT NULL DEFAULT '',
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 同一公告下同一学生姓名（忽略首尾空白与大小写）仅保留一条免登录回执，支持幂等重提
CREATE UNIQUE INDEX IF NOT EXISTS uq_public_announcement_receipts_ann_student
  ON public_announcement_receipts(announcement_id, LOWER(TRIM(student_name)));

CREATE INDEX IF NOT EXISTS idx_public_announcement_receipts_ann_confirmed
  ON public_announcement_receipts(announcement_id, confirmed_at DESC);

CREATE INDEX IF NOT EXISTS idx_public_announcement_receipts_share_link
  ON public_announcement_receipts(share_link_id);
