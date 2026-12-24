-- TriEduOS: Per-criterion Rubric Scores on Submissions
-- Backward-compatible nullable JSON column storing RubricScoreItem[].

ALTER TABLE submissions ADD COLUMN rubric_scores_json TEXT;
