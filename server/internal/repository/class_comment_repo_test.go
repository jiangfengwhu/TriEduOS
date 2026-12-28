package repository

import (
	"context"
	"slices"
	"testing"
	"time"
)

func TestNormalizeListCommentsOptions(t *testing.T) {
	gotDefault := NormalizeListCommentsOptions(ListCommentsOptions{})
	if gotDefault.Limit != DefaultClassCommentPageSize || gotDefault.Offset != 0 || gotDefault.Before != "" {
		t.Fatalf("expected default options, got %+v", gotDefault)
	}

	gotClamped := NormalizeListCommentsOptions(ListCommentsOptions{
		Limit:  999,
		Offset: -10,
		Before: "  2026-12-27T10:00:00Z  ",
	})
	if gotClamped.Limit != MaxClassCommentPageSize || gotClamped.Offset != 0 || gotClamped.Before != "2026-12-27T10:00:00Z" {
		t.Fatalf("expected clamped options, got %+v", gotClamped)
	}
}

func TestCommentBeforeCursorRoundTrip(t *testing.T) {
	ts := "2026-12-27T10:15:30.123456Z"
	cursor := FormatCommentBeforeCursor(ts, "cmt_abc123")
	if cursor != ts+"|cmt_abc123" {
		t.Fatalf("unexpected cursor format: %q", cursor)
	}

	parsedTime, parsedID, ok := ParseCommentBeforeCursor(cursor)
	if !ok {
		t.Fatalf("expected cursor to parse")
	}
	wantTime, _ := time.Parse(time.RFC3339Nano, ts)
	if !parsedTime.Equal(wantTime) || parsedID != "cmt_abc123" {
		t.Fatalf("unexpected parsed cursor: time=%v id=%q", parsedTime, parsedID)
	}

	// Plain timestamp cursor
	plainTime, plainID, ok := ParseCommentBeforeCursor(ts)
	if !ok || !plainTime.Equal(wantTime) || plainID != "" {
		t.Fatalf("expected plain timestamp cursor to parse, got ok=%v time=%v id=%q", ok, plainTime, plainID)
	}

	// Invalid cursor
	if _, _, ok := ParseCommentBeforeCursor("not-a-timestamp"); ok {
		t.Fatalf("expected invalid cursor to return ok=false")
	}
}

func TestClassCommentRepository_Postgres_ContextAndParentLinkedStudents(t *testing.T) {
	pool, _ := setupSearchPostgresTestPool(t)
	ctx := context.Background()
	repo := NewClassCommentRepository(pool)

	futurePublish := time.Now().UTC().Add(3 * time.Hour).Truncate(time.Second)
	setupSQL := []string{
		`INSERT INTO schools (id, name, name_en, code) VALUES
		  ('sch_cc_other', '外校评论测试学校', 'Other CC School', 'SCH-CC-OTHER')`,
		`INSERT INTO users (id, school_id, email, role, display_name, display_name_en) VALUES
		  ('usr_cc_teacher', 'sch_triedu_01', 'cc_t@triedu.cn', 'teacher', '评论测试教师', 'CC Teacher'),
		  ('usr_cc_parent', 'sch_triedu_01', 'cc_p@triedu.cn', 'parent', '评论测试家长', 'CC Parent'),
		  ('usr_cc_stu_a', 'sch_triedu_01', 'cc_sa@triedu.cn', 'student', '学生甲', 'Student A'),
		  ('usr_cc_stu_b', 'sch_triedu_01', 'cc_sb@triedu.cn', 'student', '学生乙', 'Student B'),
		  ('usr_cc_stu_c', 'sch_triedu_01', 'cc_sc@triedu.cn', 'student', '学生丙', 'Student C'),
		  ('usr_cc_stu_other', 'sch_cc_other', 'cc_so@other.cn', 'student', '外校学生', 'Other Student')`,
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id) VALUES
		  ('cls_cc_1', 'sch_triedu_01', 'middle', 8, '评论测试1班', 'CC Class 1', '数学', '2025-2026', 'usr_cc_teacher'),
		  ('cls_cc_2', 'sch_triedu_01', 'middle', 8, '评论测试2班', 'CC Class 2', '数学', '2025-2026', 'usr_cc_teacher'),
		  ('cls_cc_other', 'sch_cc_other', 'middle', 8, '外校班', 'Other Class', '数学', '2025-2026', 'usr_cc_teacher')`,
		`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES
		  ('enr_cc_a', 'cls_cc_1', 'usr_cc_stu_a'),
		  ('enr_cc_b', 'cls_cc_1', 'usr_cc_stu_b'),
		  ('enr_cc_c', 'cls_cc_2', 'usr_cc_stu_c'),
		  ('enr_cc_o', 'cls_cc_other', 'usr_cc_stu_other')`,
		`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship, is_primary) VALUES
		  ('psl_cc_a', 'usr_cc_parent', 'usr_cc_stu_a', 'mother', 1),
		  ('psl_cc_b', 'usr_cc_parent', 'usr_cc_stu_b', 'mother', 0),
		  ('psl_cc_c', 'usr_cc_parent', 'usr_cc_stu_c', 'mother', 0),
		  ('psl_cc_o', 'usr_cc_parent', 'usr_cc_stu_other', 'mother', 0)`,
		`INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage) VALUES
		  ('crs_cc_1', 'sch_triedu_01', 'cls_cc_1', 'usr_cc_teacher', 'MATH-CC1', '数学', 'Math', 'middle')`,
	}
	for _, stmt := range setupSQL {
		if _, err := pool.Exec(ctx, stmt); err != nil {
			t.Fatalf("seed SQL failed: %v\nSQL: %s", err, stmt)
		}
	}

	if _, err := pool.Exec(
		ctx,
		`INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, description_zh, description_en, status, publish_at, due_at, target_student_ids_json)
		 VALUES
		  ('asg_cc_immediate', 'crs_cc_1', 'cls_cc_1', 'usr_cc_teacher', '立即发布作业', 'Immediate HW', 'desc', 'desc', 'published', NULL, NOW() + INTERVAL '2 days', '[]'),
		  ('asg_cc_scheduled', 'crs_cc_1', 'cls_cc_1', 'usr_cc_teacher', '定时发布作业', 'Scheduled HW', 'desc', 'desc', 'published', $1, NOW() + INTERVAL '2 days', '["usr_cc_stu_a"]')`,
		futurePublish,
	); err != nil {
		t.Fatalf("seed assignments failed: %v", err)
	}

	t.Run("GetAssignmentCommentContext returns PublishAt and TargetStudentIDsJSON", func(t *testing.T) {
		imm, err := repo.GetAssignmentCommentContext(ctx, "asg_cc_immediate")
		if err != nil {
			t.Fatalf("GetAssignmentCommentContext(immediate) failed: %v", err)
		}
		if imm.PublishAt != nil {
			t.Fatalf("expected nil PublishAt for immediate assignment, got %v", imm.PublishAt)
		}

		sched, err := repo.GetAssignmentCommentContext(ctx, "asg_cc_scheduled")
		if err != nil {
			t.Fatalf("GetAssignmentCommentContext(scheduled) failed: %v", err)
		}
		if sched.PublishAt == nil || !sched.PublishAt.UTC().Equal(futurePublish) {
			t.Fatalf("expected PublishAt=%v, got %v", futurePublish, sched.PublishAt)
		}
		if sched.TargetStudentIDsJSON != `["usr_cc_stu_a"]` {
			t.Fatalf("unexpected TargetStudentIDsJSON: %q", sched.TargetStudentIDsJSON)
		}
	})

	t.Run("ListParentLinkedStudentsInClass isolates by class and school", func(t *testing.T) {
		kids, err := repo.ListParentLinkedStudentsInClass(ctx, "sch_triedu_01", "usr_cc_parent", "cls_cc_1")
		if err != nil {
			t.Fatalf("ListParentLinkedStudentsInClass(cls_cc_1) failed: %v", err)
		}
		want := []string{"usr_cc_stu_a", "usr_cc_stu_b"}
		if !slices.Equal(kids, want) {
			t.Fatalf("got kids=%v, want %v", kids, want)
		}

		otherSchoolKids, err := repo.ListParentLinkedStudentsInClass(ctx, "sch_triedu_01", "usr_cc_parent", "cls_cc_other")
		if err != nil {
			t.Fatalf("ListParentLinkedStudentsInClass(other school) failed: %v", err)
		}
		if len(otherSchoolKids) != 0 {
			t.Fatalf("expected empty kids for cross-school class, got %v", otherSchoolKids)
		}

		unlinkedKids, err := repo.ListParentLinkedStudentsInClass(ctx, "sch_triedu_01", "usr_nonexistent", "cls_cc_1")
		if err != nil {
			t.Fatalf("ListParentLinkedStudentsInClass(unlinked) failed: %v", err)
		}
		if len(unlinkedKids) != 0 {
			t.Fatalf("expected empty kids for unlinked parent, got %v", unlinkedKids)
		}
	})
}
