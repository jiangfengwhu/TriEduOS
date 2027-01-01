package service

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type resilienceSyncBuf struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *resilienceSyncBuf) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *resilienceSyncBuf) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

type resilienceSpyRecorder struct {
	mu      sync.Mutex
	records []observability.ServerErrorRecord
	ch      chan observability.ServerErrorRecord
}

func newResilienceSpyRecorder() *resilienceSpyRecorder {
	return &resilienceSpyRecorder{
		ch: make(chan observability.ServerErrorRecord, 8),
	}
}

func (r *resilienceSpyRecorder) RecordBackendError(_ context.Context, rec observability.ServerErrorRecord) {
	r.mu.Lock()
	r.records = append(r.records, rec)
	r.mu.Unlock()
	select {
	case r.ch <- rec:
	default:
	}
}

func (r *resilienceSpyRecorder) waitOne(t *testing.T, timeout time.Duration) observability.ServerErrorRecord {
	t.Helper()
	select {
	case rec := <-r.ch:
		return rec
	case <-time.After(timeout):
		t.Fatalf("timed out after %v waiting for GoroutinePanic ErrorRecorder record", timeout)
		return observability.ServerErrorRecord{}
	}
}

func parseResilienceJSONLogs(raw string) []map[string]any {
	var out []map[string]any
	for line := range strings.SplitSeq(raw, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var m map[string]any
		if json.Unmarshal([]byte(line), &m) == nil {
			out = append(out, m)
		}
	}
	return out
}

func assertPanicLogAndRecord(
	t *testing.T,
	rawLogs string,
	rec observability.ServerErrorRecord,
	wantReqID string,
	wantRoute string,
	forbiddenSecret string,
) {
	t.Helper()
	if rec.ErrorType != "GoroutinePanic" {
		t.Fatalf("expected ErrorType=GoroutinePanic, got %+v", rec)
	}
	if rec.RequestID != wantReqID {
		t.Fatalf("expected RequestID=%q, got %q", wantReqID, rec.RequestID)
	}
	if rec.Route != wantRoute {
		t.Fatalf("expected Route=%q, got %q", wantRoute, rec.Route)
	}
	if strings.TrimSpace(rec.Stack) == "" {
		t.Fatalf("expected non-empty redacted stack in ServerErrorRecord")
	}
	if forbiddenSecret != "" && (strings.Contains(rec.Message, forbiddenSecret) || strings.Contains(rec.Stack, forbiddenSecret) || strings.Contains(rawLogs, forbiddenSecret)) {
		t.Fatalf("sensitive secret %q leaked in panic record or logs", forbiddenSecret)
	}

	entries := parseResilienceJSONLogs(rawLogs)
	found := false
	for _, e := range entries {
		if e["msg"] == "goroutine_panic_recovered" && e["level"] == "ERROR" {
			if e["request_id"] == wantReqID && strings.TrimSpace(stringFromAny(e["stack"])) != "" {
				found = true
				break
			}
		}
	}
	if !found {
		t.Fatalf("expected ERROR goroutine_panic_recovered log with request_id=%q and stack, got:\n%s", wantReqID, rawLogs)
	}
}

func stringFromAny(v any) string {
	s, _ := v.(string)
	return s
}

func TestCommunicationService_ScheduledMessageLoopPanicRecoveryAndDefaultFallback(t *testing.T) {
	logBuf := &resilienceSyncBuf{}
	observability.InitLogger("production", "info", logBuf)

	// Verify fallback to observability.DefaultErrorRecorder() when SetErrorRecorder is not called.
	spy := newResilienceSpyRecorder()
	prev := observability.DefaultErrorRecorder()
	observability.SetDefaultErrorRecorder(spy)
	t.Cleanup(func() { observability.SetDefaultErrorRecorder(prev) })

	svc := &CommunicationService{
		scheduledMsgSweepFn: func(_ context.Context) (int, error) {
			panic("scheduled msg boom Authorization: Basic dXNlcjpwYXNz")
		},
	}

	ctx := observability.WithRequestID(context.Background(), "req-comm-msg-panic")
	svc.StartScheduledMessageDispatchLoop(ctx, 10*time.Millisecond)

	rec := spy.waitOne(t, 2*time.Second)
	assertPanicLogAndRecord(t, logBuf.String(), rec, "req-comm-msg-panic", "goroutine/communication_scheduled_message_dispatch_loop", "dXNlcjpwYXNz")

	shutdownCtx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := svc.Shutdown(shutdownCtx); err != nil {
		t.Fatalf("expected Shutdown to return cleanly after panic, got %v", err)
	}
}

func TestCommunicationService_ScheduledAnnouncementLoopPanicRecovery(t *testing.T) {
	logBuf := &resilienceSyncBuf{}
	observability.InitLogger("production", "info", logBuf)

	spy := newResilienceSpyRecorder()
	svc := &CommunicationService{
		scheduledAnnSweepFn: func(_ context.Context) (int, error) {
			panic("scheduled announcement boom claim_code=CLM-PANIC-001")
		},
	}
	svc.SetErrorRecorder(spy)

	ctx := observability.WithRequestID(context.Background(), "req-comm-ann-panic")
	svc.StartScheduledAnnouncementPublishLoop(ctx, 10*time.Millisecond)

	rec := spy.waitOne(t, 2*time.Second)
	assertPanicLogAndRecord(t, logBuf.String(), rec, "req-comm-ann-panic", "goroutine/communication_scheduled_announcement_publish_loop", "CLM-PANIC-001")

	shutdownCtx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := svc.Shutdown(shutdownCtx); err != nil {
		t.Fatalf("expected Shutdown to return cleanly after panic, got %v", err)
	}
}

func TestCommunicationService_ShutdownStopsBothLoopsCleanly(t *testing.T) {
	msgTicked := make(chan struct{}, 1)
	annTicked := make(chan struct{}, 1)

	svc := &CommunicationService{
		scheduledMsgSweepFn: func(_ context.Context) (int, error) {
			select {
			case msgTicked <- struct{}{}:
			default:
			}
			return 0, nil
		},
		scheduledAnnSweepFn: func(_ context.Context) (int, error) {
			select {
			case annTicked <- struct{}{}:
			default:
			}
			return 0, nil
		},
	}

	parentCtx := context.Background()
	svc.StartScheduledMessageDispatchLoop(parentCtx, 10*time.Millisecond)
	svc.StartScheduledAnnouncementPublishLoop(parentCtx, 10*time.Millisecond)

	select {
	case <-msgTicked:
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for scheduled message loop tick")
	}
	select {
	case <-annTicked:
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for scheduled announcement loop tick")
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := svc.Shutdown(shutdownCtx); err != nil {
		t.Fatalf("expected Shutdown to stop both loops cleanly before deadline, got %v", err)
	}
	// Second Shutdown call must be idempotent and non-blocking.
	if err := svc.Shutdown(shutdownCtx); err != nil {
		t.Fatalf("expected idempotent Shutdown to return nil, got %v", err)
	}
}

type panickingBillingStore struct {
	*stubBillingStore
}

func (p *panickingBillingStore) ApplyDueScheduledPlanChanges(_ context.Context, _ time.Time) ([]repository.AppliedScheduledPlanChange, error) {
	panic("billing settlement boom Authorization: Basic YWRtaW46cGFzcw==")
}

func TestBillingService_ScheduledSettlementLoopPanicRecovery(t *testing.T) {
	logBuf := &resilienceSyncBuf{}
	observability.InitLogger("production", "info", logBuf)

	spy := newResilienceSpyRecorder()
	svc := NewBillingService(&panickingBillingStore{stubBillingStore: newStubBillingStore()}, nil)
	svc.SetErrorRecorder(spy)

	ctx := observability.WithRequestID(context.Background(), "req-billing-loop-panic")
	svc.StartScheduledPlanSettlementLoop(ctx, 10*time.Millisecond)

	rec := spy.waitOne(t, 2*time.Second)
	assertPanicLogAndRecord(t, logBuf.String(), rec, "req-billing-loop-panic", "goroutine/billing_scheduled_plan_settlement_loop", "YWRtaW46cGFzcw==")

	shutdownCtx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := svc.Shutdown(shutdownCtx); err != nil {
		t.Fatalf("expected BillingService.Shutdown to return cleanly after panic, got %v", err)
	}
}

func TestFeedbackService_AsyncNotificationPanicRecoveryAndRequestIDPropagation(t *testing.T) {
	logBuf := &resilienceSyncBuf{}
	observability.InitLogger("production", "info", logBuf)

	spy := newResilienceSpyRecorder()
	store := repository.NewMemoryFeedbackStore()
	svc := NewFeedbackService(store)
	svc.SetErrorRecorder(spy)
	svc.SetNotifier(func(_ context.Context, _ []repository.NotificationInput) error {
		panic("feedback notifier boom claim_code=CLM-FB-777")
	})

	parentCtx, cancelParent := context.WithCancel(observability.WithRequestID(context.Background(), "req-feedback-panic-1"))
	defer cancelParent()

	before := &repository.UserFeedbackTicket{
		ID:          "fb_1001",
		SchoolID:    "sch_01",
		UserID:      "usr_s1",
		UserRole:    "student",
		ReceiptCode: "FB-2026-0001",
		Status:      repository.FeedbackStatusOpen,
	}
	updated := &repository.UserFeedbackTicket{
		ID:          "fb_1001",
		SchoolID:    "sch_01",
		UserID:      "usr_s1",
		UserRole:    "student",
		ReceiptCode: "FB-2026-0001",
		Status:      repository.FeedbackStatusResolved,
	}

	svc.dispatchStatusNotificationAsync(parentCtx, before, updated)
	// Cancel parentCtx immediately to verify context.WithoutCancel keeps request_id alive.
	cancelParent()
	svc.WaitPendingNotifications()

	rec := spy.waitOne(t, time.Second)
	assertPanicLogAndRecord(t, logBuf.String(), rec, "req-feedback-panic-1", "goroutine/feedback_status_notification", "CLM-FB-777")
	if rec.Metadata["feedback_id"] != "fb_1001" || rec.Metadata["receipt_code"] != "FB-2026-0001" {
		t.Fatalf("expected feedback metadata on panic record, got %+v", rec.Metadata)
	}
}

type panickingProfile360Source struct{}

func (p *panickingProfile360Source) IsTeacherOfClass(_ context.Context, _ *auth.AuthUser, _ string) (bool, error) {
	return true, nil
}
func (p *panickingProfile360Source) IsStudentEnrolledInClass(_ context.Context, _, _ string) (bool, error) {
	return true, nil
}
func (p *panickingProfile360Source) GetStudentBasicInfo(_ context.Context, _ string) (*studentProfile360BasicInfo, error) {
	return &studentProfile360BasicInfo{DisplayName: "张小明", DisplayNameEn: "Xiaoming Zhang", Email: "xm@school.edu"}, nil
}
func (p *panickingProfile360Source) GetClassInfo(_ context.Context, _ string) (*studentProfile360ClassInfo, error) {
	return &studentProfile360ClassInfo{ClassName: "高一(2)班", ClassNameEn: "Grade 10 Class 2", ClassSubject: "数学"}, nil
}
func (p *panickingProfile360Source) ListRecentScores(_ context.Context, _, _ string) ([]studentProfile360RecentScoreRow, error) {
	score := 92.0
	return []studentProfile360RecentScoreRow{
		{AssignmentID: "asg_1", TitleZh: "函数测验", MaxScore: 100, StudentScore: &score},
	}, nil
}
func (p *panickingProfile360Source) ListRecentAttendance(_ context.Context, _, _ string) ([]studentProfile360AttendanceRow, error) {
	panic("attendance branch boom Authorization: Basic c3R1ZGVudDpzZWNyZXQ=")
}
func (p *panickingProfile360Source) ListActiveMistakes(_ context.Context, _ string) ([]studentProfile360MistakeRow, error) {
	return nil, nil
}
func (p *panickingProfile360Source) GetKnowledgeGraph(_ context.Context, _ string) (map[string]any, error) {
	return map[string]any{"nodes": []any{}}, nil
}
func (p *panickingProfile360Source) GetBehaviorSummary(_ context.Context, _, _ string) map[string]any {
	return emptyStudentProfile360Behavior()
}
func (p *panickingProfile360Source) ListLinkedParents(_ context.Context, _ string) ([]studentProfile360ParentRow, error) {
	return nil, nil
}
func (p *panickingProfile360Source) GetHomeSchoolLoopback(_ context.Context, _, _ string, hasLinkedParent bool, _ time.Time) map[string]any {
	return emptyStudentHomeSchoolLoopback(hasLinkedParent)
}

func TestTeacherWorkflowService_StudentProfile360SingleBranchPanicDegradesGracefully(t *testing.T) {
	logBuf := &resilienceSyncBuf{}
	observability.InitLogger("production", "info", logBuf)

	spy := newResilienceSpyRecorder()
	svc := &TeacherWorkflowService{
		profile360Source: &panickingProfile360Source{},
	}
	svc.SetErrorRecorder(spy)

	ctx := observability.WithRequestID(context.Background(), "req-profile360-panic-1")
	teacher := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_01", Role: "teacher"}
	res, err := svc.GetStudentProfile360(ctx, teacher, "cls_01", "stu_01")
	if err != nil {
		t.Fatalf("expected single-branch panic to degrade gracefully instead of returning error, got: %v", err)
	}
	if res == nil {
		t.Fatal("expected non-nil profile360 response")
	}

	// Verify healthy branches succeeded while panicked attendance branch kept degraded defaults.
	if res["className"] != "高一(2)班" {
		t.Fatalf("expected healthy class_info branch data preserved, got: %+v", res["className"])
	}
	if scores, ok := res["recentScores"].([]map[string]any); !ok || len(scores) != 1 {
		t.Fatalf("expected healthy recent_scores branch data preserved, got: %+v", res["recentScores"])
	}
	if att, ok := res["attendance"].(map[string]any); !ok {
		t.Fatalf("expected degraded attendance section present, got: %+v", res["attendance"])
	} else if summary, ok := att["summary"].(map[string]int); !ok || summary["total"] != 0 {
		t.Fatalf("expected degraded attendance summary total=0, got: %+v", att["summary"])
	}

	rec := spy.waitOne(t, time.Second)
	assertPanicLogAndRecord(t, logBuf.String(), rec, "req-profile360-panic-1", "goroutine/student_profile360_attendance", "c3R1ZGVudDpzZWNyZXQ=")
	if rec.Metadata["branch"] != "attendance" || rec.Metadata["class_id"] != "cls_01" || rec.Metadata["student_id"] != "stu_01" {
		t.Fatalf("expected branch/class_id/student_id metadata on panic record, got %+v", rec.Metadata)
	}
}
