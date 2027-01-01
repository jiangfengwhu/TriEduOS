-- 0093_notification_conference_category.sql
-- 扩展 notifications.category CHECK 约束，允许 'conference' 家长会通知分类（幂等可重放）

ALTER TABLE notifications
  DROP CONSTRAINT IF EXISTS notifications_category_check;

ALTER TABLE notifications
  ADD CONSTRAINT notifications_category_check
  CHECK (category IN ('grade', 'assignment', 'announcement', 'attendance', 'message', 'agent', 'conference'));
