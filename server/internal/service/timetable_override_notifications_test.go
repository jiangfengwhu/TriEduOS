package service

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type stubTimetableStudentLookup struct {
	students []repository.ClassStudentSummary
	err      error
}

func (s *stubTimetableStudentLookup) ListClassStudents(_ context.Context, _ string) ([]repository.ClassStudentSummary, error) {
	if s.err != nil {
		return nil, s.err
	}
	return s.students, nil
}

type stubTimetableParentLookup struct {
	parents map[string][]string
	err     error
}

func (s *stubTimetableParentLookup) ListLinkedParentIDsByStudents(_ context.Context, _ []string) (map[string][]string, error) {
	if s.err != nil {
		return nil, s.err
	}
	return s.parents, nil
}

func TestBuildTimetableOverrideNotificationsWithActors_DedupAndSkipActor(t *testing.T) {
	ov := &repository.TimetableDateOverride{
		ID:            "tov_sub_1",
		ClassID:       "cls_1",
		ClassName:     "八年级1班",
		ClassNameEn:   "Grade 8 Class 1",
		OverrideDate:  "2026-06-15",
		OverrideType:  "substitute",
		TeacherUserID: "usr_sub_teacher",
		TeacherName:   "王老师",
		TeacherNameEn: "Mr. Wang",
		PeriodLabel:   "第3节",
		StartTime:     "10:00",
		EndTime:       "10:45",
		Subject:       "数学",
		Room:          "302",
		Reason:        "原任课教师外出教研",
	}

	students := []repository.ClassStudentSummary{
		{StudentID: "usr_stu_1", DisplayName: "张宇涵", DisplayNameEn: "Yuhan Zhang"},
		{StudentID: "usr_stu_2", DisplayName: "李思远", DisplayNameEn: "Siyuan Li"},
		{StudentID: "usr_stu_1", DisplayName: "张宇涵", DisplayNameEn: "Yuhan Zhang"}, // duplicate student
	}
	parents := map[string][]string{
		"usr_stu_1": {"usr_par_1", "usr_par_1", "usr_sub_teacher"}, // duplicate parent + parent who is also substitute teacher
		"usr_stu_2": {"usr_par_1", "usr_orig_teacher"},             // shared parent + actor who is also a parent
	}

	// Actor is the original teacher; should be skipped across both teacher and parent roles.
	notifs := BuildTimetableOverrideNotificationsWithActors(TimetableOverrideNotificationInput{
		SchoolID:          "sch_1",
		Override:          ov,
		BaseSlotTeacherID: "usr_orig_teacher",
		ActorUserID:       "usr_orig_teacher",
		Students:          students,
		ParentsByStudent:  parents,
		IsReverted:        false,
	})

	// Expected unique recipients: usr_sub_teacher (teacher), usr_stu_1 (student), usr_stu_2 (student), usr_par_1 (parent) = 4
	if len(notifs) != 4 {
		t.Fatalf("expected 4 deduplicated notifications (skipping actor), got %d: %+v", len(notifs), notifs)
	}

	seen := make(map[string]repository.NotificationInput, len(notifs))
	for _, n := range notifs {
		if n.UserID == "usr_orig_teacher" {
			t.Fatalf("actor user must be skipped, got notification: %+v", n)
		}
		if _, dup := seen[n.UserID]; dup {
			t.Fatalf("duplicate recipient detected: %s", n.UserID)
		}
		seen[n.UserID] = n
	}

	subNotif, ok := seen["usr_sub_teacher"]
	if !ok || subNotif.Role != "teacher" || subNotif.TargetView != "classes:timetable" {
		t.Fatalf("expected substitute teacher notification targeting classes:timetable, got %+v", subNotif)
	}
	if !strings.Contains(subNotif.Title, "代课安排提醒") || !strings.Contains(subNotif.TitleEn, "Substitute Assignment") {
		t.Fatalf("expected bilingual substitute title, got zh=%q en=%q", subNotif.Title, subNotif.TitleEn)
	}

	// When admin is the actor, BOTH substitute teacher and original teacher should be notified.
	notifsByAdmin := BuildTimetableOverrideNotificationsWithActors(TimetableOverrideNotificationInput{
		SchoolID:          "sch_1",
		Override:          ov,
		BaseSlotTeacherID: "usr_orig_teacher",
		ActorUserID:       "usr_admin",
		Students:          students[:1],
		ParentsByStudent:  map[string][]string{"usr_stu_1": {"usr_par_1"}},
		IsReverted:        false,
	})
	roleByUser := make(map[string]string, len(notifsByAdmin))
	for _, n := range notifsByAdmin {
		roleByUser[n.UserID] = n.Role
	}
	if roleByUser["usr_sub_teacher"] != "teacher" || roleByUser["usr_orig_teacher"] != "teacher" {
		t.Fatalf("expected both substitute and original teacher notified when admin acts, got %+v", roleByUser)
	}
}

func TestBuildTimetableOverrideNotificationsWithActors_FourScenariosBilingual(t *testing.T) {
	baseStudents := []repository.ClassStudentSummary{
		{StudentID: "stu_1", DisplayName: "陈明", DisplayNameEn: "Ming Chen"},
	}
	baseParents := map[string][]string{"stu_1": {"par_1"}}

	cases := []struct {
		name           string
		overrideType   string
		isReverted     bool
		expectSeverity string
		wantZhKeyword  string
		wantEnKeyword  string
	}{
		{
			name:           "substitute",
			overrideType:   "substitute",
			isReverted:     false,
			expectSeverity: "info",
			wantZhKeyword:  "临时代课",
			wantEnKeyword:  "Substitute Teacher",
		},
		{
			name:           "reschedule",
			overrideType:   "reschedule",
			isReverted:     false,
			expectSeverity: "info",
			wantZhKeyword:  "临时调课",
			wantEnKeyword:  "Class Rescheduled",
		},
		{
			name:           "cancelled",
			overrideType:   "cancelled",
			isReverted:     false,
			expectSeverity: "warning",
			wantZhKeyword:  "临时停课",
			wantEnKeyword:  "cancelled",
		},
		{
			name:           "reverted",
			overrideType:   "reschedule",
			isReverted:     true,
			expectSeverity: "info",
			wantZhKeyword:  "恢复原",
			wantEnKeyword:  "restored",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ov := &repository.TimetableDateOverride{
				ID:            "tov_" + tc.name,
				ClassID:       "cls_1",
				ClassName:     "七年级2班",
				ClassNameEn:   "Grade 7 Class 2",
				OverrideDate:  "2026-06-18",
				OverrideType:  tc.overrideType,
				TeacherUserID: "tch_2",
				TeacherName:   "刘老师",
				TeacherNameEn: "Ms. Liu",
				PeriodLabel:   "第4节",
				StartTime:     "11:00",
				EndTime:       "11:45",
				Subject:       "英语",
				Room:          "B204",
				Reason:        "教研活动",
			}

			notifs := BuildTimetableOverrideNotificationsWithActors(TimetableOverrideNotificationInput{
				SchoolID:          "sch_1",
				Override:          ov,
				BaseSlotTeacherID: "tch_1",
				ActorUserID:       "tch_admin",
				Students:          baseStudents,
				ParentsByStudent:  baseParents,
				IsReverted:        tc.isReverted,
			})
			if len(notifs) != 4 {
				t.Fatalf("expected 4 notifications (2 teachers + 1 student + 1 parent), got %d", len(notifs))
			}
			for _, n := range notifs {
				if n.Severity != tc.expectSeverity {
					t.Fatalf("expected severity %q, got %q", tc.expectSeverity, n.Severity)
				}
				if strings.TrimSpace(n.Title) == "" || strings.TrimSpace(n.TitleEn) == "" {
					t.Fatalf("expected bilingual titles, got zh=%q en=%q", n.Title, n.TitleEn)
				}
				if !strings.Contains(n.Title+n.Body, tc.wantZhKeyword) {
					t.Fatalf("expected zh keyword %q in title=%q body=%q", tc.wantZhKeyword, n.Title, n.Body)
				}
				if !strings.Contains(strings.ToLower(n.TitleEn+n.BodyEn), strings.ToLower(tc.wantEnKeyword)) {
					t.Fatalf("expected en keyword %q in titleEn=%q bodyEn=%q", tc.wantEnKeyword, n.TitleEn, n.BodyEn)
				}
			}
		})
	}
}

func TestDispatchTimetableOverrideNotifications_AsyncFailureNonBlocking(t *testing.T) {
	var wg sync.WaitGroup
	wg.Add(1)

	var dispatchedCount int
	var mu sync.Mutex

	svc := NewTimetableService(nil, nil)
	svc.studentLookup = &stubTimetableStudentLookup{
		students: []repository.ClassStudentSummary{
			{StudentID: "stu_1", DisplayName: "张宇涵", DisplayNameEn: "Yuhan Zhang"},
		},
	}
	svc.attRepo = &stubTimetableParentLookup{
		err: errors.New("simulated parent lookup db error"),
	}
	svc.notifyDispatcher = func(_ context.Context, _ *pgxpool.Pool, items []repository.NotificationInput) error {
		defer wg.Done()
		mu.Lock()
		dispatchedCount = len(items)
		mu.Unlock()
		return errors.New("simulated notification dispatch failure")
	}

	ov := &repository.TimetableDateOverride{
		ID:            "tov_async_1",
		ClassID:       "cls_1",
		OverrideDate:  "2026-06-20",
		OverrideType:  "substitute",
		TeacherUserID: "tch_sub",
		PeriodLabel:   "第1节",
		StartTime:     "08:00",
		EndTime:       "08:45",
		Subject:       "数学",
	}

	// Must not panic or block even when parent lookup and notification dispatch both fail.
	svc.dispatchTimetableOverrideNotifications(context.Background(), "sch_1", "tch_actor", "tch_orig", ov, false)

	done := make(chan struct{})
	go func() {
		wg.Wait()
		close(done)
	}()

	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for async notification dispatch")
	}

	mu.Lock()
	defer mu.Unlock()
	// Even though parent lookup failed, substitute teacher + original teacher + student = 3 should still dispatch.
	if dispatchedCount != 3 {
		t.Fatalf("expected 3 notifications dispatched despite parent lookup failure, got %d", dispatchedCount)
	}
}

func TestDispatchTimetableOverrideNotifications_PanicLogsErrorStackAndRecordsGoroutinePanic(t *testing.T) {
	logBuf := &obsTestSyncBuffer{}
	observability.InitLogger("production", "info", logBuf)

	spy := &obsTestSpyRecorder{notify: make(chan struct{}, 2)}
	prevRec := observability.DefaultErrorRecorder()
	observability.SetDefaultErrorRecorder(spy)
	t.Cleanup(func() {
		observability.SetDefaultErrorRecorder(prevRec)
	})

	secret := "sk-timetable-secret-1234567890"
	svc := NewTimetableService(nil, nil)
	svc.studentLookup = &stubTimetableStudentLookup{
		students: []repository.ClassStudentSummary{
			{StudentID: "stu_1", DisplayName: "张宇涵", DisplayNameEn: "Yuhan Zhang"},
		},
	}
	svc.notifyDispatcher = func(_ context.Context, _ *pgxpool.Pool, _ []repository.NotificationInput) error {
		panic("simulated timetable dispatcher crash with " + secret)
	}

	ov := &repository.TimetableDateOverride{
		ID:            "tov_panic_1",
		ClassID:       "cls_1",
		OverrideDate:  "2026-06-21",
		OverrideType:  "substitute",
		TeacherUserID: "tch_sub",
		PeriodLabel:   "第2节",
		StartTime:     "09:00",
		EndTime:       "09:45",
		Subject:       "数学",
	}

	reqCtx := observability.WithRequestID(context.Background(), "req-tt-panic-1")
	svc.dispatchTimetableOverrideNotifications(reqCtx, "sch_1", "tch_actor", "tch_orig", ov, false)

	select {
	case <-spy.notify:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for GoroutinePanic record from timetable_override_notifications")
	}

	records := spy.snapshot()
	if len(records) != 1 {
		t.Fatalf("expected 1 GoroutinePanic record, got %d: %+v", len(records), records)
	}
	rec := records[0]
	if rec.ErrorType != "GoroutinePanic" || rec.Route != "goroutine/timetable_override_notifications" || rec.RequestID != "req-tt-panic-1" {
		t.Fatalf("unexpected GoroutinePanic record: %+v", rec)
	}
	if strings.TrimSpace(rec.Stack) == "" {
		t.Fatalf("expected non-empty debug.Stack() in GoroutinePanic record")
	}
	if strings.Contains(rec.Message, secret) || strings.Contains(rec.Stack, secret) {
		t.Fatalf("GoroutinePanic record leaked secret: %+v", rec)
	}
	if rec.Metadata["override_id"] != "tov_panic_1" {
		t.Fatalf("expected override_id metadata on GoroutinePanic record, got %+v", rec.Metadata)
	}

	rawLogs := logBuf.String()
	if strings.Contains(rawLogs, secret) {
		t.Fatalf("logs leaked secret: %s", rawLogs)
	}
	var sawErrLog bool
	for _, entry := range parseServiceJSONLogs(rawLogs) {
		if entry["msg"] == "goroutine_panic_recovered" && entry["level"] == "ERROR" &&
			entry["goroutine"] == "timetable_override_notifications" &&
			entry["request_id"] == "req-tt-panic-1" &&
			entry["override_id"] == "tov_panic_1" {
			if stack, _ := entry["stack"].(string); strings.TrimSpace(stack) != "" {
				sawErrLog = true
			}
		}
	}
	if !sawErrLog {
		t.Fatalf("expected ERROR goroutine_panic_recovered log with stack and request_id, got:\n%s", rawLogs)
	}
}
