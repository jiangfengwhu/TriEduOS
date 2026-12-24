-- Migration 0011: Clean user-facing region stage notes (remove internal metadata tags)
UPDATE curriculum_regions
SET
  stage_note_zh = '五四学制与六三学制并存（按地市自动区分学制）',
  stage_note_en = 'Coexisting 5-4 & 6-3 Systems (auto-adapted by city)'
WHERE code = 'shandong';
