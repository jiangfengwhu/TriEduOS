-- 为学生苏格拉底导学消息表增加结构化 GenUI 卡片持久化列（如学科互动教具卡片）
ALTER TABLE student_tutor_messages
  ADD COLUMN IF NOT EXISTS result_cards_json TEXT NOT NULL DEFAULT '[]';
