package repository

import (
	"context"
	"errors"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
)

func TestParentConferenceBooking_ConcurrencyRescheduleAndPrivacy_PG(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL 未设置，跳过 PostgreSQL 16 家长会并发抢约与隔离集成测试")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: dsn})
	if err != nil {
		t.Fatalf("failed to open postgres: %v", err)
	}
	defer pool.Close()

	if _, _, err := db.RunMigrationsWithEmbeddedFallback(ctx, pool, ""); err != nil {
		t.Fatalf("failed to run migrations: %v", err)
	}

	suffix := auth.NewID("pcpg", 6)
	schoolA := "sch_a_" + suffix
	schoolB := "sch_b_" + suffix
	classA := "cls_a_" + suffix
	teacherA := "tch_a_" + suffix
	parent1 := "par_1_" + suffix
	parent2 := "par_2_" + suffix
	parent3 := "par_3_" + suffix
	student1 := "stu_1_" + suffix
	student2 := "stu_2_" + suffix
	student3 := "stu_3_" + suffix

	defer func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM schools WHERE id IN ($1, $2)`, schoolA, schoolB)
	}()

	// 准备多租户隔离与家长-学生绑定测试数据
	for _, stmt := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO schools (id, name, name_en, code) VALUES ($1, '测试学校A', 'Test School A', $2)`, []any{schoolA, "CODEA_" + suffix}},
		{`INSERT INTO schools (id, name, name_en, code) VALUES ($1, '测试学校B', 'Test School B', $2)`, []any{schoolB, "CODEB_" + suffix}},
		{`INSERT INTO users (id, school_id, email, role, display_name, display_name_en, status) VALUES ($1, $2, $3, 'teacher', '王老师', 'Teacher Wang', 'active')`, []any{teacherA, schoolA, teacherA + "@test.local"}},
		{`INSERT INTO users (id, school_id, email, role, display_name, display_name_en, status) VALUES ($1, $2, $3, 'parent', '张家长', 'Parent Zhang', 'active')`, []any{parent1, schoolA, parent1 + "@test.local"}},
		{`INSERT INTO users (id, school_id, email, role, display_name, display_name_en, status) VALUES ($1, $2, $3, 'parent', '李家长', 'Parent Li', 'active')`, []any{parent2, schoolA, parent2 + "@test.local"}},
		{`INSERT INTO users (id, school_id, email, role, display_name, display_name_en, status) VALUES ($1, $2, $3, 'parent', '赵家长', 'Parent Zhao', 'active')`, []any{parent3, schoolA, parent3 + "@test.local"}},
		{`INSERT INTO users (id, school_id, email, role, display_name, display_name_en, status) VALUES ($1, $2, $3, 'student', '张小明', 'Student Zhang', 'active')`, []any{student1, schoolA, student1 + "@test.local"}},
		{`INSERT INTO users (id, school_id, email, role, display_name, display_name_en, status) VALUES ($1, $2, $3, 'student', '李小红', 'Student Li', 'active')`, []any{student2, schoolA, student2 + "@test.local"}},
		{`INSERT INTO users (id, school_id, email, role, display_name, display_name_en, status) VALUES ($1, $2, $3, 'student', '赵小刚', 'Student Zhao', 'active')`, []any{student3, schoolA, student3 + "@test.local"}},
		{`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, academic_year, homeroom_teacher_id) VALUES ($1, $2, 'middle', 9, '九年级一班', 'Grade 9 Class 1', '2026-2027', $3)`, []any{classA, schoolA, teacherA}},
		{`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3)`, []any{"ce1_" + suffix, classA, student1}},
		{`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3)`, []any{"ce2_" + suffix, classA, student2}},
		{`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3)`, []any{"ce3_" + suffix, classA, student3}},
		{`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship) VALUES ($1, $2, $3, 'guardian')`, []any{"psl1_" + suffix, parent1, student1}},
		{`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship) VALUES ($1, $2, $3, 'guardian')`, []any{"psl2_" + suffix, parent2, student2}},
		{`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship) VALUES ($1, $2, $3, 'guardian')`, []any{"psl3_" + suffix, parent3, student3}},
	} {
		if _, err := pool.Exec(ctx, stmt.sql, stmt.args...); err != nil {
			t.Fatalf("seed failed (%s): %v", stmt.sql, err)
		}
	}

	repo := NewParentConferenceRepository(pool)

	// 0. 校验班级关联家长-学生配对查询返回精确 (parent_user_id, student_user_id)
	pairs, err := repo.ListClassLinkedParentStudents(ctx, schoolA, classA)
	if err != nil {
		t.Fatalf("ListClassLinkedParentStudents failed: %v", err)
	}
	if len(pairs) != 3 {
		t.Fatalf("expected 3 parent-student pairs in classA, got %d: %+v", len(pairs), pairs)
	}
	pairSet := make(map[string]string, len(pairs))
	for _, p := range pairs {
		pairSet[p.ParentUserID] = p.StudentUserID
	}
	if pairSet[parent1] != student1 || pairSet[parent2] != student2 || pairSet[parent3] != student3 {
		t.Fatalf("unexpected parent-student pairs: %+v", pairs)
	}
	now := time.Now().UTC()
	slot1Start := now.Add(90 * time.Minute)
	slot2Start := now.Add(105 * time.Minute)
	eventID := "pce_" + suffix
	slot1ID := "pcs1_" + suffix
	slot2ID := "pcs2_" + suffix

	ev, err := repo.CreateEventWithSlots(ctx, ParentConferenceEventInsert{
		ID:                  eventID,
		SchoolID:            schoolA,
		ClassID:             classA,
		TeacherUserID:       teacherA,
		Title:               "期中家长一对一面谈",
		EventType:           "conference",
		EventDate:           slot1Start.Format("2006-01-02"),
		StartTime:           "14:00",
		EndTime:             "14:30",
		SlotDurationMinutes: 15,
		SlotCapacity:        1,
		Location:            "301教室",
		RemindBeforeMinutes: 120,
		CreatedByUserID:     teacherA,
	}, []ParentConferenceSlotInsert{
		{ID: slot1ID, SlotIndex: 0, StartAt: slot1Start, EndAt: slot1Start.Add(15 * time.Minute), StartTime: "14:00", EndTime: "14:15", Capacity: 1},
		{ID: slot2ID, SlotIndex: 1, StartAt: slot2Start, EndAt: slot2Start.Add(15 * time.Minute), StartTime: "14:15", EndTime: "14:30", Capacity: 1},
	})
	if err != nil || ev == nil {
		t.Fatalf("CreateEventWithSlots failed: %v", err)
	}

	// 1. 并发抢约测试：3 位家长同时抢约仅剩 1 个名额的 slot1，仅允许 1 人成功、其余返回 409
	type contender struct {
		parentID  string
		studentID string
		note      string
	}
	contenders := []contender{
		{parent1, student1, "家长1私密备注"},
		{parent2, student2, "家长2私密备注"},
		{parent3, student3, "家长3私密备注"},
	}

	var (
		wg            sync.WaitGroup
		successCount  atomic.Int32
		conflictCount atomic.Int32
		winnerMu      sync.Mutex
		winnerBooking *ParentConferenceMyBooking
		winnerParent  string
		loserCont     contender
	)
	startBarrier := make(chan struct{})
	for _, c := range contenders {
		wg.Add(1)
		go func(c contender) {
			defer wg.Done()
			<-startBarrier
			b, err := repo.BookSlotAtomic(ctx, schoolA, eventID, slot1ID, c.studentID, c.parentID, c.note, now)
			if err == nil && b != nil {
				successCount.Add(1)
				winnerMu.Lock()
				winnerBooking = b
				winnerParent = c.parentID
				winnerMu.Unlock()
				return
			}
			var apiErr *apierror.AppError
			if errors.As(err, &apiErr) && apiErr.Status == 409 {
				conflictCount.Add(1)
				winnerMu.Lock()
				loserCont = c
				winnerMu.Unlock()
				return
			}
			t.Errorf("unexpected non-409 error for %s: %v", c.parentID, err)
		}(c)
	}
	close(startBarrier)
	wg.Wait()

	if successCount.Load() != 1 || conflictCount.Load() != 2 {
		t.Fatalf("expected 1 success and 2 conflicts, got success=%d conflict=%d", successCount.Load(), conflictCount.Load())
	}

	// 校验数据库 booked_count 与实际有效预约行数完全一致
	var dbBookedCount, activeRows int
	if err := pool.QueryRow(ctx, `SELECT booked_count FROM parent_conference_slots WHERE id = $1`, slot1ID).Scan(&dbBookedCount); err != nil {
		t.Fatalf("query booked_count failed: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM parent_conference_bookings WHERE slot_id = $1 AND status = 'confirmed'`, slot1ID).Scan(&activeRows); err != nil {
		t.Fatalf("query active rows failed: %v", err)
	}
	if dbBookedCount != 1 || activeRows != 1 {
		t.Fatalf("booked_count mismatch: dbBookedCount=%d activeRows=%d", dbBookedCount, activeRows)
	}

	// 2. 跨校租户隔离校验：schoolB 无法查询到 schoolA 的活动
	otherSchoolEv, err := repo.GetEventByID(ctx, schoolB, eventID)
	if err != nil {
		t.Fatalf("GetEventByID schoolB error: %v", err)
	}
	if otherSchoolEv != nil {
		t.Fatalf("expected nil event for cross-school query, got %+v", otherSchoolEv)
	}

	// 3. 原子改约测试：先让落选家长预约 slot2（占满 slot2），再让 winner 尝试改约至已满的 slot2
	loserBooking, err := repo.BookSlotAtomic(ctx, schoolA, eventID, slot2ID, loserCont.studentID, loserCont.parentID, loserCont.note, now)
	if err != nil || loserBooking == nil {
		t.Fatalf("loser booking slot2 failed: %v", err)
	}
	_, err = repo.RescheduleBookingAtomic(ctx, schoolA, winnerBooking.ID, slot2ID, winnerParent, nil, now)
	var apiErr *apierror.AppError
	if !errors.As(err, &apiErr) || apiErr.Status != 409 {
		t.Fatalf("expected 409 when rescheduling to full slot2, got: %v", err)
	}
	// 确认原预约仍保持在 slot1 且计数不变
	var winnerSlotAfterFail string
	if err := pool.QueryRow(ctx, `SELECT slot_id FROM parent_conference_bookings WHERE id = $1 AND status = 'confirmed'`, winnerBooking.ID).Scan(&winnerSlotAfterFail); err != nil {
		t.Fatalf("query winner booking failed: %v", err)
	}
	if winnerSlotAfterFail != slot1ID {
		t.Fatalf("expected winner booking to remain on slot1, got %s", winnerSlotAfterFail)
	}

	// 4. 会前提醒幂等认领测试：首次认领返回 2 条有效预约，第二次认领返回 0 条
	claimed1, err := repo.ClaimUpcomingReminders(ctx, now, 50)
	if err != nil {
		t.Fatalf("ClaimUpcomingReminders #1 failed: %v", err)
	}
	if len(claimed1) != 2 {
		t.Fatalf("expected 2 claimed reminders, got %d", len(claimed1))
	}
	claimed2, err := repo.ClaimUpcomingReminders(ctx, now, 50)
	if err != nil {
		t.Fatalf("ClaimUpcomingReminders #2 failed: %v", err)
	}
	if len(claimed2) != 0 {
		t.Fatalf("expected 0 claimed reminders on repeat scan, got %d", len(claimed2))
	}
}
