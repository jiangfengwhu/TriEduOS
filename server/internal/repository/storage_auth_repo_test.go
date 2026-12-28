package repository

import (
	"context"
	"testing"
)

func TestStorageAuthRepository_NilPoolSafety(t *testing.T) {
	ctx := context.Background()
	repo := NewStorageAuthRepository(nil)

	if rec, err := repo.FindHomeworkSubmissionByAttachmentKey(ctx, "k"); err != nil || rec != nil {
		t.Fatalf("expected (nil, nil), got (%v, %v)", rec, err)
	}
	if rec, err := repo.FindAssignmentByAttachmentKey(ctx, "k"); err != nil || rec != nil {
		t.Fatalf("expected (nil, nil), got (%v, %v)", rec, err)
	}
	if recs, err := repo.FindAssignmentsByAttachmentKey(ctx, "k"); err != nil || recs != nil {
		t.Fatalf("expected (nil, nil), got (%v, %v)", recs, err)
	}
	if bindings, err := repo.FindAttachmentBindingsByKey(ctx, "k"); err != nil || bindings != nil {
		t.Fatalf("expected (nil, nil), got (%v, %v)", bindings, err)
	}
	if kids, err := repo.ListParentLinkedStudentsInClass(ctx, "p", "c"); err != nil || kids != nil {
		t.Fatalf("expected (nil, nil), got (%v, %v)", kids, err)
	}
	if rec, err := repo.FindLessonPlanByAttachmentKey(ctx, "k"); err != nil || rec != nil {
		t.Fatalf("expected (nil, nil), got (%v, %v)", rec, err)
	}
	if rec, err := repo.FindAnnouncementByAttachmentKey(ctx, "k"); err != nil || rec != nil {
		t.Fatalf("expected (nil, nil), got (%v, %v)", rec, err)
	}
	if ok, err := repo.IsParentOfStudent(ctx, "p", "s"); err != nil || ok {
		t.Fatalf("expected (false, nil), got (%v, %v)", ok, err)
	}
	if ok, err := repo.IsClassInSchool(ctx, "c", "sch"); err != nil || ok {
		t.Fatalf("expected (false, nil), got (%v, %v)", ok, err)
	}
}

func TestStorageAuthRepository_PostgresQueries(t *testing.T) {
	pool, _ := openTracedTestPool(t)
	ctx := context.Background()
	repo := NewStorageAuthRepository(pool)

	subKey := "schools/sch_triedu_01/homework/usr_student_01/1700000001-sub.pdf"
	asgKey := "schools/sch_triedu_01/homework/usr_teacher_01/1700000002-asg.pdf"
	lpKey := "schools/sch_triedu_01/lesson-materials/cls_mid_8a/1700000003-slides.pdf"
	lpKeyPrefix := "schools/sch_triedu_01/lesson-materials/cls_mid_8a/1700000003-slides"
	annKey := "schools/sch_triedu_01/announcements/cls_mid_8a/1700000004-notice.pdf"

	if _, err := pool.Exec(ctx, `
		INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, attachment_key, target_student_ids_json, due_at, status)
		VALUES ('asg_storage_auth_1', 'crs_math_8a', 'cls_mid_8a', 'usr_teacher_01', '存储鉴权作业', 'Storage Auth HW', $1, '["usr_student_01"]', NOW() + INTERVAL '2 days', 'published')
		ON CONFLICT (id) DO UPDATE SET attachment_key = EXCLUDED.attachment_key, target_student_ids_json = EXCLUDED.target_student_ids_json
	`, asgKey); err != nil {
		t.Fatalf("seed assignment: %v", err)
	}

	if _, err := pool.Exec(ctx, `
		INSERT INTO submissions (id, assignment_id, student_user_id, content, attachment_key, status)
		VALUES ('sub_storage_auth_1', 'asg_storage_auth_1', 'usr_student_01', 'done', $1, 'submitted')
		ON CONFLICT (assignment_id, student_user_id) DO UPDATE SET attachment_key = EXCLUDED.attachment_key
	`, subKey); err != nil {
		t.Fatalf("seed submission: %v", err)
	}

	if _, err := pool.Exec(ctx, `
		INSERT INTO lesson_plans (id, school_id, class_id, teacher_user_id, stage, grade_level, subject, topic, attachment_keys_json)
		VALUES ('lp_storage_auth_1', 'sch_triedu_01', 'cls_mid_8a', 'usr_teacher_01', 'middle', 8, 'math', 'Storage Auth Topic', $1)
		ON CONFLICT (id) DO UPDATE SET attachment_keys_json = EXCLUDED.attachment_keys_json
	`, `["`+lpKey+`"]`); err != nil {
		t.Fatalf("seed lesson_plan: %v", err)
	}

	if _, err := pool.Exec(ctx, `
		INSERT INTO announcements (id, school_id, class_id, author_user_id, audience, title_zh, title_en, body_zh, body_en, attachment_key)
		VALUES ('ann_storage_auth_1', 'sch_triedu_01', 'cls_mid_8a', 'usr_teacher_01', 'students', '存储公告', 'Storage Ann', '正文', 'Body', $1)
		ON CONFLICT (id) DO UPDATE SET attachment_key = EXCLUDED.attachment_key
	`, annKey); err != nil {
		t.Fatalf("seed announcement: %v", err)
	}

	subRec, err := repo.FindHomeworkSubmissionByAttachmentKey(ctx, subKey)
	if err != nil || subRec == nil {
		t.Fatalf("FindHomeworkSubmissionByAttachmentKey failed: rec=%v err=%v", subRec, err)
	}
	if subRec.SchoolID != "sch_triedu_01" || subRec.ClassID != "cls_mid_8a" || subRec.StudentUserID != "usr_student_01" || subRec.MatchedVoiceFeedback {
		t.Fatalf("unexpected submission auth record: %+v", subRec)
	}

	voiceKey := "schools/sch_triedu_01/homework/usr_teacher_01/1700000005-voice.webm"
	if _, err := pool.Exec(ctx, `
		UPDATE submissions
		SET voice_feedback_key = $1, grade_release_status = 'draft'
		WHERE id = 'sub_storage_auth_1'
	`, voiceKey); err != nil {
		t.Fatalf("seed submission voice feedback key: %v", err)
	}
	voiceRec, err := repo.FindHomeworkSubmissionByAttachmentKey(ctx, voiceKey)
	if err != nil || voiceRec == nil {
		t.Fatalf("FindHomeworkSubmissionByAttachmentKey(voiceKey) failed: rec=%v err=%v", voiceRec, err)
	}
	if !voiceRec.MatchedVoiceFeedback || voiceRec.GradeReleaseStatus != "draft" || voiceRec.StudentUserID != "usr_student_01" {
		t.Fatalf("unexpected voice feedback auth record: %+v", voiceRec)
	}
	subRecAfterVoice, err := repo.FindHomeworkSubmissionByAttachmentKey(ctx, subKey)
	if err != nil || subRecAfterVoice == nil || subRecAfterVoice.MatchedVoiceFeedback {
		t.Fatalf("expected student attachment key not to match voice feedback: rec=%+v err=%v", subRecAfterVoice, err)
	}
	voiceBindings, err := repo.FindAttachmentBindingsByKey(ctx, voiceKey)
	if err != nil || len(voiceBindings) != 1 || voiceBindings[0].EntityType != AttachmentEntitySubmission || voiceBindings[0].OwnerUserID != "usr_teacher_01" {
		t.Fatalf("FindAttachmentBindingsByKey(voiceKey) failed: bindings=%+v err=%v", voiceBindings, err)
	}

	asgRec, err := repo.FindAssignmentByAttachmentKey(ctx, asgKey)
	if err != nil || asgRec == nil {
		t.Fatalf("FindAssignmentByAttachmentKey failed: rec=%v err=%v", asgRec, err)
	}
	if asgRec.SchoolID != "sch_triedu_01" || asgRec.ClassID != "cls_mid_8a" || asgRec.Status != "published" || asgRec.TargetStudentIDsJSON != `["usr_student_01"]` {
		t.Fatalf("unexpected assignment auth record: %+v", asgRec)
	}
	asgList, err := repo.FindAssignmentsByAttachmentKey(ctx, asgKey)
	if err != nil || len(asgList) != 1 || asgList[0].TargetStudentIDsJSON != `["usr_student_01"]` {
		t.Fatalf("FindAssignmentsByAttachmentKey failed: list=%+v err=%v", asgList, err)
	}
	bindings, err := repo.FindAttachmentBindingsByKey(ctx, asgKey)
	if err != nil || len(bindings) != 1 || bindings[0].EntityType != AttachmentEntityAssignment || bindings[0].OwnerUserID != "usr_teacher_01" {
		t.Fatalf("FindAttachmentBindingsByKey failed: bindings=%+v err=%v", bindings, err)
	}
	kids, err := repo.ListParentLinkedStudentsInClass(ctx, "usr_parent_01", "cls_mid_8a")
	if err != nil || len(kids) == 0 {
		t.Fatalf("ListParentLinkedStudentsInClass failed: kids=%+v err=%v", kids, err)
	}

	lpRec, err := repo.FindLessonPlanByAttachmentKey(ctx, lpKey)
	if err != nil || lpRec == nil {
		t.Fatalf("FindLessonPlanByAttachmentKey failed: rec=%v err=%v", lpRec, err)
	}
	if lpRec.SchoolID != "sch_triedu_01" || lpRec.ClassID == nil || *lpRec.ClassID != "cls_mid_8a" {
		t.Fatalf("unexpected lesson plan auth record: %+v", lpRec)
	}
	// Exact JSON element match must not false-match a prefix substring
	if noMatch, err := repo.FindLessonPlanByAttachmentKey(ctx, lpKeyPrefix); err != nil || noMatch != nil {
		t.Fatalf("expected nil for substring non-match, got rec=%v err=%v", noMatch, err)
	}

	annRec, err := repo.FindAnnouncementByAttachmentKey(ctx, annKey)
	if err != nil || annRec == nil {
		t.Fatalf("FindAnnouncementByAttachmentKey failed: rec=%v err=%v", annRec, err)
	}
	if annRec.SchoolID != "sch_triedu_01" || annRec.ClassID == nil || *annRec.ClassID != "cls_mid_8a" || annRec.Audience != "students" {
		t.Fatalf("unexpected announcement auth record: %+v", annRec)
	}

	linked, err := repo.IsParentOfStudent(ctx, "usr_parent_01", "usr_student_01")
	if err != nil || !linked {
		t.Fatalf("expected seeded parent link to return true, got (%v, %v)", linked, err)
	}
	notLinked, err := repo.IsParentOfStudent(ctx, "usr_parent_01", "usr_student_unknown")
	if err != nil || notLinked {
		t.Fatalf("expected unlinked student to return false, got (%v, %v)", notLinked, err)
	}

	inSchool, err := repo.IsClassInSchool(ctx, "cls_mid_8a", "sch_triedu_01")
	if err != nil || !inSchool {
		t.Fatalf("expected cls_mid_8a in sch_triedu_01, got (%v, %v)", inSchool, err)
	}
	wrongSchool, err := repo.IsClassInSchool(ctx, "cls_mid_8a", "sch_other")
	if err != nil || wrongSchool {
		t.Fatalf("expected cls_mid_8a not in sch_other, got (%v, %v)", wrongSchool, err)
	}

	// Verify paper_scan_pages occupancy is surfaced by FindAttachmentBindingsByKey.
	scanKey := "schools/sch_triedu_01/homework/usr_teacher_01/1700000099-scan.jpg"
	if _, err := pool.Exec(ctx, `
		INSERT INTO paper_scan_batches (id, school_id, class_id, assignment_id, teacher_user_id, status, total_pages, ocr_mode)
		VALUES ('psb_storage_auth_1', 'sch_triedu_01', 'cls_mid_8a', 'asg_storage_auth_1', 'usr_teacher_01', 'draft', 1, 'fallback_manual')
		ON CONFLICT (id) DO NOTHING
	`); err != nil {
		t.Fatalf("seed paper_scan_batch: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO paper_scan_pages (id, batch_id, school_id, page_index, file_key, filename, content_type, match_status)
		VALUES ('psp_storage_auth_1', 'psb_storage_auth_1', 'sch_triedu_01', 0, $1, 'scan.jpg', 'image/jpeg', 'unmatched')
		ON CONFLICT (id) DO UPDATE SET file_key = EXCLUDED.file_key
	`, scanKey); err != nil {
		t.Fatalf("seed paper_scan_page: %v", err)
	}
	scanBindings, err := repo.FindAttachmentBindingsByKey(ctx, scanKey)
	if err != nil || len(scanBindings) != 1 || scanBindings[0].EntityType != AttachmentEntityPaperScanPage || scanBindings[0].OwnerUserID != "usr_teacher_01" || scanBindings[0].SchoolID != "sch_triedu_01" {
		t.Fatalf("FindAttachmentBindingsByKey(scanKey) failed: bindings=%+v err=%v", scanBindings, err)
	}
}

func TestBuildIsSubstituteTeacherForLessonPlanTodaySQL_OwnershipGuards(t *testing.T) {
	sql := buildIsSubstituteTeacherForLessonPlanTodaySQL()
	requiredClauses := []string{
		"JOIN lesson_plans lp",
		"lp.school_id = tdo.school_id",
		"lp.deleted_at IS NULL",
		"lp.class_id IS NULL OR BTRIM(lp.class_id) = '' OR lp.class_id = tdo.class_id",
		"lp.teacher_user_id = tdo.created_by",
		"creator.role = 'admin'",
		"lp.teacher_user_id = bs.teacher_user_id",
	}
	for _, clause := range requiredClauses {
		if !containsSubstring(sql, clause) {
			t.Fatalf("expected IsSubstituteTeacherForLessonPlanToday SQL to contain %q, got:\n%s", clause, sql)
		}
	}
}

func containsSubstring(s, sub string) bool {
	return len(sub) == 0 || (len(s) >= len(sub) && func() bool {
		for i := 0; i <= len(s)-len(sub); i++ {
			if s[i:i+len(sub)] == sub {
				return true
			}
		}
		return false
	}())
}
