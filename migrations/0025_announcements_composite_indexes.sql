-- Migration 0025: Announcements Composite Indexes
-- Supplements 0024_performance_composite_indexes.sql with school-scoped and class-scoped
-- pinned + published_at descending composite indexes for announcement listing queries.
-- All indexes use IF NOT EXISTS for forward-only idempotency.

CREATE INDEX IF NOT EXISTS idx_announcements_school_pinned_pub
  ON announcements(school_id, is_pinned DESC, published_at DESC);

CREATE INDEX IF NOT EXISTS idx_announcements_class_pinned_pub
  ON announcements(class_id, is_pinned DESC, published_at DESC);
