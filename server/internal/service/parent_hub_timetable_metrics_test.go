package service

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestParentHub_PeriodAttendanceOverridesAndDashboardMetricsParity_PG(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL integration test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("pgxpool.New: %v", err)
	}
	defer pool.Close()

	migDir := filepath.Join("..", "..", "migrations")
	if _, err := db.RunMigrations(ctx, pool, migDir); err != nil {
		t.Fatalf("RunMigrations: %v", err)
	}

	suffix := fmt.Sprintf("phub_%d", time.Now().UnixNano())
	schoolID := "sch_" + suffix
	teacherID := "usr_t_" + suffix
	subTeacherID := "usr_tsub_" + suffix
	parentID := "usr_p_" + suffix
	studentID := "usr_s_" + suffix
	otherStudentID := "usr_s2_" + suffix
	classID := "cls_" + suffix
	courseID := "crs_" + suffix
	slot1ID := "slot1_" + suffix
	slot2ID := "slot2_" + suffix
	ovSubID := "ov_sub_" + suffix
	ovCancelID := "ov_can_" + suffix
	asg1ID := "asg1_" + suffix
	asg2ID := "asg2_" + suffix
	asgOtherID := "asg_oth_" + suffix
	sub1ID := "sub1_" + suffix
	sub2ID := "sub2_" + suffix

	t.Cleanup(func() {
		cCtx, cCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cCancel()
		_, _ = pool.Exec(cCtx, `DELETE FROM submissions WHERE id = ANY($1)`, []string{sub1ID, sub2ID})
		_, _ = pool.Exec(cCtx, `DELETE FROM assignments WHERE id = ANY($1)`, []string{asg1ID, asg2ID, asgOtherID})
		_, _ = pool.Exec(cCtx, `DELETE FROM attendance_records WHERE student_user_id = $1`, studentID)
		_, _ = pool.Exec(cCtx, `DELETE FROM timetable_date_overrides WHERE id = ANY($1)`, []string{ovSubID, ovCancelID})
		_, _ = pool.Exec(cCtx, `DELETE FROM class_timetable_slots WHERE id = ANY($1)`, []string{slot1ID, slot2ID})
		_, _ = pool.Exec(cCtx, `DELETE FROM subjects_courses WHERE id = $1`, courseID)
		_, _ = pool.Exec(cCtx, `DELETE FROM parent_student_links WHERE parent_user_id = $1`, parentID)
		_, _ = pool.Exec(cCtx, `DELETE FROM class_enrollments WHERE class_id = $1`, classID)
		_, _ = pool.Exec(cCtx, `DELETE FROM grades_classes WHERE id = $1`, classID)
		_, _ = pool.Exec(cCtx, `DELETE FROM users WHERE id = ANY($1)`, []string{teacherID, subTeacherID, parentID, studentID, otherStudentID})
		_, _ = pool.Exec(cCtx, `DELETE FROM schools WHERE id = $1`, schoolID)
	})

	if _, err := pool.Exec(ctx, `INSERT INTO schools (id, code, name, name_en) VALUES ($1, $2, '实验学校', 'Lab School')`, schoolID, "code_"+suffix); err != nil {
		t.Fatalf("insert school: %v", err)
	}
	for _, u := range []struct{ id, role, name string }{
		{teacherID, "teacher", "林老师"},
		{subTeacherID, "teacher", "王代课"},
		{parentID, "parent", "张妈妈"},
		{studentID, "student", "张宇涵"},
		{otherStudentID, "student", "李明"},
	} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO users (id, school_id, email, display_name, display_name_en, role) VALUES ($1, $2, $3, $4, $4, $5)`,
			u.id, schoolID, u.id+"@test.edu", u.name, u.role,
		); err != nil {
			t.Fatalf("insert user %s: %v", u.id, err)
		}
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
		 VALUES ($1, $2, 'middle', 8, '八年级一班', 'Grade 8 Class 1', '数学', '2025-2026', $3)`,
		classID, schoolID, teacherID,
	); err != nil {
		t.Fatalf("insert class: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3), ($4, $2, $5)`,
		"ce1_"+suffix, classID, studentID, "ce2_"+suffix, otherStudentID,
	); err != nil {
		t.Fatalf("insert enrollments: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship) VALUES ($1, $2, $3, 'mother')`,
		"psl_"+suffix, parentID, studentID,
	); err != nil {
		t.Fatalf("insert parent link: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage)
		 VALUES ($1, $2, $3, $4, $5, '数学', 'Math', 'middle')`,
		courseID, schoolID, classID, teacherID, "MATH_"+suffix,
	); err != nil {
		t.Fatalf("insert course: %v", err)
	}

	// Timetable slots + overrides for today
	if _, err := pool.Exec(ctx,
		`INSERT INTO class_timetable_slots (id, school_id, class_id, teacher_user_id, day_of_week, period_label, start_time, end_time, subject, room, note)
		 VALUES ($1, $2, $3, $4, 'Mon', '第1节', '08:15', '09:00', '数学', '301', ''),
		        ($5, $2, $3, $4, 'Mon', '第6节', '15:00', '16:30', '体育', '操场', '')`,
		slot1ID, schoolID, classID, teacherID, slot2ID,
	); err != nil {
		t.Fatalf("insert slots: %v", err)
	}
	nowUTC := time.Now().UTC()
	todayStr := nowUTC.Format("2006-01-02")
	if _, err := pool.Exec(ctx,
		`INSERT INTO timetable_date_overrides (id, school_id, class_id, base_slot_id, override_date, override_type, teacher_user_id, period_label, start_time, end_time, subject, room, reason, created_by)
		 VALUES ($1, $2, $3, $4, $5, 'substitute', $6, '第1节', '08:15', '09:00', '数学', '301', '区教研代课', $7),
		        ($8, $2, $3, $9, $5, 'cancelled', NULL, '第6节', '15:00', '16:30', '体育', '操场', '暴雨停课', $7)`,
		ovSubID, schoolID, classID, slot1ID, todayStr, subTeacherID, teacherID,
		ovCancelID, slot2ID,
	); err != nil {
		t.Fatalf("insert overrides: %v", err)
	}

	// Insert 36 period attendance records within the last 6 days (6 periods/day) + 1 older than 30 days
	// Status mix within 30d: 32 present, 2 excused, 2 late => (32+2)/36 = 94%
	for d := range 6 {
		recDate := nowUTC.AddDate(0, 0, -d).Format("2006-01-02")
		for p := 1; p <= 6; p++ {
			status := "present"
			if d == 0 && p == 5 {
				status = "excused"
			} else if d == 1 && p == 5 {
				status = "excused"
			} else if d == 0 && p == 6 {
				status = "late"
			} else if d == 1 && p == 6 {
				status = "late"
			}
			slotRef := fmt.Sprintf("slot_%d_%s", p, suffix)
			if p == 1 {
				slotRef = slot1ID
			}
			if _, err := pool.Exec(ctx,
				`INSERT INTO attendance_records (id, class_id, student_user_id, record_date, timetable_slot_id, period_label, status, note_zh, note_en, recorded_by)
				 VALUES ($1, $2, $3, $4, $5, $6, $7, '', '', $8)`,
				fmt.Sprintf("att_%d_%d_%s", d, p, suffix),
				classID, studentID, recDate, slotRef, fmt.Sprintf("第%d节", p), status, teacherID,
			); err != nil {
				t.Fatalf("insert attendance d=%d p=%d: %v", d, p, err)
			}
		}
	}
	// Record 40 days ago (outside 30-day window)
	oldDate := nowUTC.AddDate(0, 0, -40).Format("2006-01-02")
	if _, err := pool.Exec(ctx,
		`INSERT INTO attendance_records (id, class_id, student_user_id, record_date, timetable_slot_id, period_label, status, note_zh, note_en, recorded_by)
		 VALUES ($1, $2, $3, $4, '', '', 'absent', '', '', $5)`,
		"att_old_"+suffix, classID, studentID, oldDate, teacherID,
	); err != nil {
		t.Fatalf("insert old attendance: %v", err)
	}

	// Mixed maxScore assignments: 18/20 (90%) + 80/100 (80%) => normalized avg 85%
	dueAt := nowUTC.Add(4 * time.Hour)
	pastPub := nowUTC.Add(-1 * time.Hour)
	if _, err := pool.Exec(ctx,
		`INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, assignment_type, due_at, max_score, status, publish_at, late_policy, late_window_minutes, late_deduct_percent, target_student_ids_json)
		 VALUES ($1, $2, $3, $4, '小测验', 'Mini Quiz', 'quiz', $5, 20, 'published', $6, 'window', 60, 0, $7),
		        ($8, $2, $3, $4, '单元练习', 'Unit Practice', 'homework', $5, 100, 'published', $6, 'block', 0, 0, '[]'),
		        ($9, $2, $3, $4, '他人定向作业', 'Other Targeted', 'homework', $5, 100, 'published', $6, 'allow', 0, 0, $10)`,
		asg1ID, courseID, classID, teacherID, dueAt, pastPub, fmt.Sprintf(`[%q]`, studentID),
		asg2ID, asgOtherID, fmt.Sprintf(`[%q]`, otherStudentID),
	); err != nil {
		t.Fatalf("insert assignments: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO submissions (id, assignment_id, student_user_id, content, status, score, submitted_at, graded_at)
		 VALUES ($1, $2, $3, 'ok', 'graded', 18, $4, $4),
		        ($5, $6, $3, 'ok', 'graded', 80, $4, $4)`,
		sub1ID, asg1ID, studentID, nowUTC, sub2ID, asg2ID,
	); err != nil {
		t.Fatalf("insert submissions: %v", err)
	}

	parentUser := &auth.AuthUser{
		ID:       parentID,
		SchoolID: schoolID,
		Role:     "parent",
	}

	commSvc := NewCommunicationService(repository.NewCommunicationRepository(pool), nil, nil)
	hub, err := commSvc.GetChildHub(ctx, parentUser, studentID)
	if err != nil {
		t.Fatalf("GetChildHub: %v", err)
	}

	// 1. Verify 30-day period attendance is NOT truncated at 30 and excludes >30d records
	attSummary := hub["attendanceSummary"].(map[string]any)
	if attSummary["total"].(int) != 36 {
		t.Fatalf("expected 36 period attendance records in 30d window (no LIMIT 30 truncation), got %v", attSummary["total"])
	}
	if attSummary["rate"].(int) != 94 {
		t.Fatalf("expected 94%% attendance rate ((32+2)/36), got %v", attSummary["rate"])
	}
	attRecs := hub["attendanceRecords"].([]map[string]any)
	if len(attRecs) != 36 {
		t.Fatalf("expected 36 attendanceRecords, got %d", len(attRecs))
	}
	if attRecs[0]["periodLabel"].(string) == "" || attRecs[0]["timetableSlotId"].(string) == "" {
		t.Fatalf("expected periodLabel and timetableSlotId on period attendance record, got %+v", attRecs[0])
	}

	// Verify timeline attendance events do not hardcode T08:00:00.000Z and include period label
	timeline := hub["timeline"].([]map[string]any)
	checkedAttTimeline := false
	for _, ev := range timeline {
		if ev["type"].(string) == "attendance" {
			checkedAttTimeline = true
			if strings.HasSuffix(ev["timestamp"].(string), "T08:00:00.000Z") {
				t.Fatalf("timeline attendance timestamp should not be hardcoded T08:00:00.000Z: %+v", ev)
			}
			if !strings.Contains(ev["titleZh"].(string), "第") {
				t.Fatalf("expected period label in attendance timeline titleZh, got %q", ev["titleZh"])
			}
		}
	}
	if !checkedAttTimeline {
		t.Fatalf("expected at least one attendance event in timeline")
	}

	// 2. Verify base timetable slots include real teacherName / teacherNameEn and timetableOverrides returned
	ttSlots, ok := hub["timetable"].([]map[string]any)
	if !ok || len(ttSlots) != 2 {
		t.Fatalf("expected 2 base timetable slots, got %T (%d)", hub["timetable"], len(ttSlots))
	}
	for _, sl := range ttSlots {
		if got, _ := sl["teacherName"].(string); got != "林老师" {
			t.Fatalf("expected base timetable slot teacherName=%q, got %q (slot=%+v)", "林老师", got, sl)
		}
		if got, _ := sl["teacherNameEn"].(string); got != "林老师" {
			t.Fatalf("expected base timetable slot teacherNameEn=%q, got %q (slot=%+v)", "林老师", got, sl)
		}
	}
	overrides := hub["timetableOverrides"].([]repository.TimetableDateOverride)
	if len(overrides) != 2 {
		t.Fatalf("expected 2 timetableOverrides, got %d", len(overrides))
	}

	// 3. Verify assignment latePolicy, lateCutoffAt, isTargeted, and visibility isolation
	asgs := hub["assignments"].([]map[string]any)
	if len(asgs) != 2 {
		t.Fatalf("expected 2 visible assignments (other-student targeted excluded), got %d", len(asgs))
	}
	asgSummary := hub["assignmentSummary"].(map[string]any)
	hubAvgPtr := asgSummary["averageScore"].(*int)
	if hubAvgPtr == nil || *hubAvgPtr != 85 {
		t.Fatalf("expected GetChildHub normalized averageScore=85, got %v", hubAvgPtr)
	}
	foundTargetedWindow := false
	for _, a := range asgs {
		if a["id"].(string) == asg1ID {
			foundTargetedWindow = true
			if !a["isTargeted"].(bool) || a["latePolicy"].(string) != "window" || a["lateCutoffAt"].(*string) == nil {
				t.Fatalf("expected targeted window assignment metadata, got %+v", a)
			}
		}
	}
	if !foundTargetedWindow {
		t.Fatalf("expected to find targeted window assignment %s", asg1ID)
	}

	// 4. Verify GetWorkspaceDashboard (parent role) matches GetChildHub metrics exactly
	asgSvc := NewAssignmentService(repository.NewAssignmentRepository(pool), repository.NewClassRepository(pool), repository.NewCommunicationRepository(pool), nil)
	dash, err := asgSvc.GetWorkspaceDashboard(ctx, parentUser, "parent", studentID)
	if err != nil {
		t.Fatalf("GetWorkspaceDashboard(parent): %v", err)
	}
	if dash.Stats.PrimaryCount != *hubAvgPtr {
		t.Fatalf("parent dashboard PrimaryCount (%d) != GetChildHub normalized averageScore (%d)", dash.Stats.PrimaryCount, *hubAvgPtr)
	}
	wantAttRate := fmt.Sprintf("%d%%", attSummary["rate"].(int))
	if dash.Stats.TertiaryValue != wantAttRate {
		t.Fatalf("parent dashboard TertiaryValue (%q) != GetChildHub attendance rate (%q)", dash.Stats.TertiaryValue, wantAttRate)
	}
}
