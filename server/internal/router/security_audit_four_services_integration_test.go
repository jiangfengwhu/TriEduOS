package router

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"testing"
	"time"
)

// TestSecurityAuditFourServices_RouterWiringAndSchoolIsolation verifies end-to-end via NewRouter + PostgreSQL 16
// that TimetableService, PaperScanService, TextbookService, and ClassCommentService are all wired with AuditService,
// write all 7 expected audit actions to security_audit_logs, and enforce strict school-level tenant isolation on
// GET /api/admin/audit-logs.
func TestSecurityAuditFourServices_RouterWiringAndSchoolIsolation(t *testing.T) {
	fx := setupSecurityIDORFixture(t)
	env := fx.env
	ctx := context.Background()

	// Seed a second teacher in School A for substitute timetable override.
	subTeacherA := seedSecUser(t, env, "usr_sec_sub_a", fx.schoolA, "sec_sub_a@test.local", "Pass1234!", "teacher", "代课教师A")

	// Seed a base timetable slot for classA1.
	baseSlotID := "slot_sec_a1"
	if _, err := env.pool.Exec(ctx,
		`INSERT INTO class_timetable_slots (id, school_id, class_id, day_of_week, period_label, start_time, end_time, subject, teacher_user_id, room)
		 VALUES ($1, $2, $3, 'Thu', '第1节', '08:00', '08:45', '数学', $4, 'A-101')`,
		baseSlotID, fx.schoolA, fx.classA1, fx.teacherA1.ID,
	); err != nil {
		t.Fatalf("seed class_timetable_slots: %v", err)
	}

	// 1. timetable.override.create
	rec := env.doJSON(http.MethodPost, "/api/classes/"+fx.classA1+"/timetable/overrides", map[string]any{
		"baseSlotId":    baseSlotID,
		"overrideDate":  "2026-04-16",
		"overrideType":  "substitute",
		"teacherUserId": subTeacherA.ID,
		"reason":        "教研活动安排跨班代课",
	}, fx.teacherA1.Token)
	if rec.Code != http.StatusCreated && rec.Code != http.StatusOK {
		t.Fatalf("create timetable override expected 200/201, got %d: %s", rec.Code, rec.Body.String())
	}
	var ovResp struct {
		ID       string `json:"id"`
		Override *struct {
			ID string `json:"id"`
		} `json:"override"`
	}
	secDecodeJSON(t, rec, &ovResp)
	overrideID := ovResp.ID
	if overrideID == "" && ovResp.Override != nil {
		overrideID = ovResp.Override.ID
	}
	if overrideID == "" {
		t.Fatalf("create timetable override returned empty id: %s", rec.Body.String())
	}

	// 2. timetable.override.delete
	rec = env.doJSON(http.MethodDelete, "/api/timetable/overrides/"+overrideID, nil, fx.teacherA1.Token)
	if rec.Code != http.StatusOK {
		t.Fatalf("delete timetable override expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	// 3. paper_scan.batch.overwrite_confirm (overwrite existing non-pending submission fx.subA1)
	batchID := "psb_sec_a1"
	pageID := "psp_sec_a1"
	fileKey := fmt.Sprintf("schools/%s/homework/%s/scan_p1.jpg", fx.schoolA, fx.teacherA1.ID)
	if _, err := env.pool.Exec(ctx,
		`INSERT INTO paper_scan_batches (id, school_id, class_id, assignment_id, teacher_user_id, status, total_pages, matched_count, archived_count)
		 VALUES ($1, $2, $3, $4, $5, 'draft', 1, 1, 0)`,
		batchID, fx.schoolA, fx.classA1, fx.asgA1, fx.teacherA1.ID,
	); err != nil {
		t.Fatalf("seed paper_scan_batches: %v", err)
	}
	if _, err := env.pool.Exec(ctx,
		`INSERT INTO paper_scan_pages (id, batch_id, school_id, page_index, file_key, filename, content_type, match_status, matched_student_id)
		 VALUES ($1, $2, $3, 1, $4, 'scan_p1.jpg', 'image/jpeg', 'auto_matched', $5)`,
		pageID, batchID, fx.schoolA, fileKey, fx.studentA1.ID,
	); err != nil {
		t.Fatalf("seed paper_scan_pages: %v", err)
	}
	rec = env.doJSON(http.MethodPost, "/api/paper-scans/"+batchID+"/confirm", map[string]any{
		"confirmOverwrite": true,
	}, fx.teacherA1.Token)
	if rec.Code != http.StatusOK {
		t.Fatalf("confirm paper scan batch overwrite expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	// 4 & 5. textbook.binding.delete & textbook.custom.delete
	customTBID := "tb_sec_custom_a1"
	if _, err := env.pool.Exec(ctx,
		`INSERT INTO textbooks (
			id, region_code, stage, school_system, grade_level, semester, semester_en,
			subject_code, subject_zh, subject_en, title_zh, title_en, edition_name,
			publisher, revision_year, curriculum_standard_zh, curriculum_standard_en,
			school_id, created_by_user_id
		 ) VALUES (
			$1, 'national_pep', 'middle', '6-3', 8, '上册', 'Fall',
			'math', '数学', 'Math', 'A校校本数学导学', 'School A Math', '校本版',
			'A校教研组', 2026, '校本课程标准', 'School Standard',
			$2, $3
		 )`,
		customTBID, fx.schoolA, fx.teacherA1.ID,
	); err != nil {
		t.Fatalf("seed custom textbook: %v", err)
	}
	bindingID := "ctb_sec_a1"
	if _, err := env.pool.Exec(ctx,
		`INSERT INTO class_textbooks (id, school_id, class_id, subject_code, subject_zh, textbook_id, bound_by_user_id, note)
		 VALUES ($1, $2, $3, 'math', '数学', $4, $5, '秋季学期主教材')`,
		bindingID, fx.schoolA, fx.classA1, customTBID, fx.teacherA1.ID,
	); err != nil {
		t.Fatalf("seed class_textbooks: %v", err)
	}

	rec = env.doJSON(http.MethodDelete, "/api/textbooks/bindings/"+bindingID, nil, fx.teacherA1.Token)
	if rec.Code != http.StatusOK {
		t.Fatalf("delete textbook binding expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	rec = env.doJSON(http.MethodDelete, "/api/textbooks/custom/"+customTBID, nil, fx.teacherA1.Token)
	if rec.Code != http.StatusOK {
		t.Fatalf("delete custom textbook expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	// 6 & 7. class_comment.moderate & class_comment.delete
	cmtModID := "cmt_sec_a1"
	cmtSelfID := "cmt_sec_a2"
	if _, err := env.pool.Exec(ctx,
		`INSERT INTO class_comments (id, school_id, class_id, target_type, target_id, visibility, author_user_id, author_role, body)
		 VALUES
		   ($1, $2, $3, 'assignment', $4, 'public', $5, 'student', '老师这道题第二步如何化简？'),
		   ($6, $2, $3, 'assignment', $4, 'public', $5, 'student', '我发错位置了准备自己撤回')`,
		cmtModID, fx.schoolA, fx.classA1, fx.asgA1, fx.studentA1.ID, cmtSelfID,
	); err != nil {
		t.Fatalf("seed class_comments: %v", err)
	}

	rec = env.doJSON(http.MethodPatch, "/api/comments/"+cmtModID, map[string]any{
		"isPinned":   true,
		"isResolved": true,
	}, fx.teacherA1.Token)
	if rec.Code != http.StatusOK {
		t.Fatalf("moderate comment expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	rec = env.doJSON(http.MethodDelete, "/api/comments/"+cmtModID, nil, fx.teacherA1.Token)
	if rec.Code != http.StatusOK {
		t.Fatalf("moderator delete comment expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	rec = env.doJSON(http.MethodDelete, "/api/comments/"+cmtSelfID, nil, fx.studentA1.Token)
	if rec.Code != http.StatusOK {
		t.Fatalf("student self-delete comment expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	// Query GET /api/admin/audit-logs as School A admin for all 7 actions, and verify School B admin sees 0.
	fromStr := time.Now().UTC().Add(-10 * time.Minute).Format(time.RFC3339)
	toStr := time.Now().UTC().Add(10 * time.Minute).Format(time.RFC3339)
	expectedCounts := map[string]int{
		"timetable.override.create":         1,
		"timetable.override.delete":         1,
		"paper_scan.batch.overwrite_confirm": 1,
		"textbook.binding.delete":           1,
		"textbook.custom.delete":            1,
		"class_comment.moderate":            1,
		"class_comment.delete":              2,
	}

	for action, wantCount := range expectedCounts {
		q := url.Values{}
		q.Set("action", action)
		q.Set("from", fromStr)
		q.Set("to", toStr)

		recA := env.doJSON(http.MethodGet, "/api/admin/audit-logs?"+q.Encode(), nil, fx.adminA.Token)
		if recA.Code != http.StatusOK {
			t.Fatalf("adminA query %s expected 200, got %d: %s", action, recA.Code, recA.Body.String())
		}
		var outA struct {
			Logs []struct {
				SchoolID       string         `json:"schoolId"`
				Action         string         `json:"action"`
				ResourceType   string         `json:"resourceType"`
				ResourceID     string         `json:"resourceId"`
				BeforeSnapshot map[string]any `json:"beforeSnapshot"`
				AfterSnapshot  map[string]any `json:"afterSnapshot"`
			} `json:"logs"`
			Total int64 `json:"total"`
		}
		secDecodeJSON(t, recA, &outA)
		if len(outA.Logs) != wantCount {
			t.Fatalf("adminA action=%s expected %d logs, got %d (body=%s)", action, wantCount, len(outA.Logs), recA.Body.String())
		}
		for _, lg := range outA.Logs {
			if lg.SchoolID != fx.schoolA {
				t.Fatalf("expected schoolId=%s for action=%s, got %s", fx.schoolA, action, lg.SchoolID)
			}
		}

		// School B admin must see 0 records from School A
		recB := env.doJSON(http.MethodGet, "/api/admin/audit-logs?"+q.Encode(), nil, fx.adminB.Token)
		if recB.Code != http.StatusOK {
			t.Fatalf("adminB query %s expected 200, got %d: %s", action, recB.Code, recB.Body.String())
		}
		var outB struct {
			Logs  []map[string]any `json:"logs"`
			Total int64            `json:"total"`
		}
		secDecodeJSON(t, recB, &outB)
		if len(outB.Logs) != 0 || outB.Total != 0 {
			t.Fatalf("cross-school leak for action=%s: adminB saw %d records", action, len(outB.Logs))
		}
	}
}
