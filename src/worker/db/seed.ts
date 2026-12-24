/**
 * Programmatic D1 seed helper for local development and automated tests.
 * Uses idempotent INSERT OR IGNORE statements aligned with migrations/0002_seed_demo_data.sql.
 */
export const SEED_STATEMENTS: readonly string[] = [
  `INSERT OR IGNORE INTO schools (id, name, name_en, code, stage_range, timezone, default_locale)
   VALUES ('sch_triedu_01', '星辰实验学校（小初高十二年一贯制）', 'Starlight Experimental K12 School', 'STARLIGHT-K12', 'k12', 'Asia/Shanghai', 'zh-CN')`,

  `INSERT OR IGNORE INTO users (id, school_id, email, phone, display_name, display_name_en, role, preferred_locale)
   VALUES
     ('usr_teacher_01', 'sch_triedu_01', 'lin.mei@trieduos.edu', '13800138001', '林梅老师', 'Ms. Mei Lin', 'teacher', 'zh-CN'),
     ('usr_teacher_02', 'sch_triedu_01', 'chen.hao@trieduos.edu', '13800138002', '陈浩老师', 'Mr. Hao Chen', 'teacher', 'zh-CN'),
     ('usr_student_01', 'sch_triedu_01', 'zhang.yuhan@trieduos.edu', '13800138011', '张宇涵', 'Yuhan Zhang', 'student', 'zh-CN'),
     ('usr_student_02', 'sch_triedu_01', 'li.xinyi@trieduos.edu', '13800138012', '李欣怡', 'Xinyi Li', 'student', 'en'),
     ('usr_parent_01', 'sch_triedu_01', 'zhang.wei@parent.trieduos.edu', '13800138021', '张伟（家长）', 'Wei Zhang (Parent)', 'parent', 'zh-CN'),
     ('usr_admin_01', 'sch_triedu_01', 'admin@trieduos.edu', '13800138099', '王教务主任', 'Director Wang', 'admin', 'zh-CN')`,

  `INSERT OR IGNORE INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, academic_year, homeroom_teacher_id)
   VALUES
     ('cls_elem_5a', 'sch_triedu_01', 'elementary', 5, '小学五年级（1）班', 'Grade 5 Class 1 (Elementary)', '2025-2026', 'usr_teacher_02'),
     ('cls_mid_8a', 'sch_triedu_01', 'middle', 8, '初中八年级（2）班', 'Grade 8 Class 2 (Middle School)', '2025-2026', 'usr_teacher_01'),
     ('cls_high_10a', 'sch_triedu_01', 'high', 10, '高中一年级（3）班', 'Grade 10 Class 3 (High School)', '2025-2026', 'usr_teacher_01')`,

  `INSERT OR IGNORE INTO role_profiles (id, user_id, role, class_id, employee_no, student_no, subjects_json, metadata_json)
   VALUES
     ('prf_teacher_01', 'usr_teacher_01', 'teacher', 'cls_mid_8a', 'T2025001', NULL, '["MATH","PHYS"]', '{"title":"Senior Mathematics Teacher"}'),
     ('prf_teacher_02', 'usr_teacher_02', 'teacher', 'cls_elem_5a', 'T2025002', NULL, '["ENG","CHN"]', '{"title":"English & Homeroom Teacher"}'),
     ('prf_student_01', 'usr_student_01', 'student', 'cls_mid_8a', NULL, 'S2025080201', '["MATH","CHN","ENG","PHYS"]', '{"seatNo":12}'),
     ('prf_student_02', 'usr_student_02', 'student', 'cls_mid_8a', NULL, 'S2025080202', '["MATH","CHN","ENG","PHYS"]', '{"seatNo":15}'),
     ('prf_parent_01', 'usr_parent_01', 'parent', 'cls_mid_8a', NULL, NULL, '[]', '{"preferredChannel":"in-app"}'),
     ('prf_admin_01', 'usr_admin_01', 'admin', NULL, 'A2025001', NULL, '[]', '{"department":"Academic Affairs"}')`,

  `INSERT OR IGNORE INTO parent_student_links (id, parent_user_id, student_user_id, relationship, is_primary)
   VALUES ('psl_01', 'usr_parent_01', 'usr_student_01', 'father', 1)`,

  `INSERT OR IGNORE INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage, schedule_json)
   VALUES
     ('crs_math_8a', 'sch_triedu_01', 'cls_mid_8a', 'usr_teacher_01', 'MATH-8', '八年级数学（一次函数与几何）', 'Grade 8 Mathematics (Linear Functions & Geometry)', 'middle', '[{"day":"Mon","time":"08:30-09:15","room":"B-204"}]'),
     ('crs_phys_8a', 'sch_triedu_01', 'cls_mid_8a', 'usr_teacher_01', 'PHYS-8', '八年级物理（力学基础与实验）', 'Grade 8 Physics (Mechanics & Lab)', 'middle', '[{"day":"Tue","time":"09:25-10:10","room":"Lab-302"}]'),
     ('crs_eng_8a', 'sch_triedu_01', 'cls_mid_8a', 'usr_teacher_02', 'ENG-8', '八年级英语（阅读与听说）', 'Grade 8 English (Reading & Speaking)', 'middle', '[{"day":"Fri","time":"08:30-09:15","room":"B-204"}]')`,

  `INSERT OR IGNORE INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, description_zh, description_en, due_at, max_score, status)
   VALUES
     ('asg_01', 'crs_math_8a', 'cls_mid_8a', 'usr_teacher_01', '一次函数图像与斜率练习', 'Linear Functions & Slope Practice', '完成第 4 章练习题 1-8，并上传解题步骤。', 'Complete Chapter 4 problems 1-8 and attach step-by-step solutions.', '2026-12-26T12:00:00Z', 100, 'published'),
     ('asg_02', 'crs_phys_8a', 'cls_mid_8a', 'usr_teacher_01', '浮力实验数据记录报告', 'Buoyancy Lab Observation Report', '整理实验测得的弹簧测力计读数并总结阿基米德原理。', 'Organize spring scale measurements and summarize Archimedes principle.', '2026-12-28T12:00:00Z', 100, 'published')`,

  `INSERT OR IGNORE INTO submissions (id, assignment_id, student_user_id, content, score, feedback, status, submitted_at, graded_at)
   VALUES
     ('sub_01', 'asg_01', 'usr_student_01', '已完成全部 8 道题。', 94, '思路清晰！', 'graded', '2026-12-22T11:30:00Z', '2026-12-22T15:00:00Z')`,

  `INSERT OR IGNORE INTO attendance_records (id, class_id, student_user_id, recorded_by, record_date, status, note_zh, note_en)
   VALUES
     ('att_01', 'cls_mid_8a', 'usr_student_01', 'usr_teacher_01', '2026-12-23', 'present', '按时到校', 'On time')`,

  `INSERT OR IGNORE INTO announcements (id, school_id, class_id, author_user_id, audience, title_zh, title_en, body_zh, body_en, priority, published_at)
   VALUES
     ('ann_01', 'sch_triedu_01', 'cls_mid_8a', 'usr_teacher_01', 'all', '本周五数学阶段性测验与答疑安排', 'Friday Math Quiz & Office Hours Schedule', '本周五上午第 2 节进行一次函数单元测验。', 'Linear functions unit quiz is this Friday period 2.', 'important', '2026-12-23T02:00:00Z')`,

  `INSERT OR IGNORE INTO home_school_messages (id, school_id, class_id, sender_user_id, recipient_user_id, student_user_id, subject, body, created_at)
   VALUES
     ('msg_01', 'sch_triedu_01', 'cls_mid_8a', 'usr_teacher_01', 'usr_parent_01', 'usr_student_01', '数学学习进展反馈', '宇涵本周课堂表现优秀。', '2026-12-22T10:30:00Z')`,
];

export async function seedDemoDatabase(db: D1Database): Promise<{ executed: number }> {
  const statements = SEED_STATEMENTS.map((sql) => db.prepare(sql));
  await db.batch(statements);
  return { executed: statements.length };
}
