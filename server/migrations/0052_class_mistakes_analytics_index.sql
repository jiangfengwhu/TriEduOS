-- 0052: 全班错题聚合分析复合索引
-- 面向按班级与在册学生集合聚合未掌握/复习中错题的查询优化，避免大班或跨学期查询全表扫描。

-- 1. 班级维度按掌握状态与更新时间倒序聚合索引
CREATE INDEX IF NOT EXISTS idx_student_mistakes_class_status_updated
  ON student_mistakes(class_id, mastery_status, updated_at DESC);

-- 2. 兼容历史无 class_id 错题：按学校 + 学生集合 + 掌握状态 + 更新时间兜底聚合索引
CREATE INDEX IF NOT EXISTS idx_student_mistakes_school_student_status_updated
  ON student_mistakes(school_id, student_user_id, mastery_status, updated_at DESC);

-- 3. 教材与章节过滤复合索引
CREATE INDEX IF NOT EXISTS idx_student_mistakes_textbook_chapter_status
  ON student_mistakes(textbook_id, chapter_id, mastery_status);
