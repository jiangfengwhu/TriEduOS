-- 0091_student_mistakes_weak_topn_index.sql
-- 为家长端主页 GetChildHub 按学科 Top-N 弱项错题窗口查询新增部分复合索引，
-- 过滤已掌握记录并匹配 PARTITION BY subject ORDER BY updated_at DESC, created_at DESC, id DESC，
-- 避免随历史错题增长触发全量排序。

CREATE INDEX IF NOT EXISTS idx_student_mistakes_student_subject_weak_updated
    ON student_mistakes (student_user_id, subject, updated_at DESC, created_at DESC, id DESC)
    WHERE mastery_status IN ('unmastered', 'reviewing');
