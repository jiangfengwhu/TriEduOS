package service

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type stubTutorReviewStore struct {
	mu            sync.Mutex
	allowed       map[string]bool // key: viewerID + "::" + studentID
	studentNames  map[string]string
	recipients    map[string][]repository.GuardrailAlertRecipient
	events        map[string]*repository.AIGuardrailEventItem
	eventOrder    []string
	notifications []repository.NotificationInput
	sessions      []repository.TutorReviewSessionItem
	summary       *repository.TutorReviewSummary
}

func newStubTutorReviewStore() *stubTutorReviewStore {
	return &stubTutorReviewStore{
		allowed:      make(map[string]bool),
		studentNames: make(map[string]string),
		recipients:   make(map[string][]repository.GuardrailAlertRecipient),
		events:       make(map[string]*repository.AIGuardrailEventItem),
	}
}

func (s *stubTutorReviewStore) CanReviewStudentTutor(_ context.Context, viewer *auth.AuthUser, studentID string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if viewer == nil {
		return false, nil
	}
	return s.allowed[viewer.ID+"::"+studentID], nil
}

func (s *stubTutorReviewStore) ListTutorSessionsForReview(_ context.Context, _, _ string, _ int) ([]repository.TutorReviewSessionItem, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]repository.TutorReviewSessionItem, len(s.sessions))
	copy(out, s.sessions)
	return out, nil
}

func (s *stubTutorReviewStore) GetTutorSessionDetailForReview(_ context.Context, schoolID, studentID, sessionID string) (*repository.TutorSessionDetail, []repository.AIGuardrailEventItem, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	evList := make([]repository.AIGuardrailEventItem, 0)
	for _, id := range s.eventOrder {
		ev := s.events[id]
		if ev != nil && ev.SchoolID == schoolID && ev.StudentUserID == studentID && ev.SessionID != nil && *ev.SessionID == sessionID {
			evList = append(evList, *ev)
		}
	}
	return &repository.TutorSessionDetail{
		Session: repository.TutorSessionItem{
			ID:            sessionID,
			StudentUserID: studentID,
			Title:         "二次函数顶点坐标",
			Subject:       "数学",
		},
		Messages: []repository.TutorMessageItem{
			{ID: "m1", SessionID: sessionID, Role: "user", Content: "这题怎么做？"},
			{ID: "m2", SessionID: sessionID, Role: "assistant", Content: "先配方法观察顶点坐标。", HintLevel: 1},
		},
	}, evList, nil
}

func (s *stubTutorReviewStore) CreateGuardrailEvent(_ context.Context, in repository.CreateAIGuardrailEventInput) (*repository.AIGuardrailEventItem, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	id := "gre_test_" + string(rune('a'+len(s.eventOrder)))
	ev := &repository.AIGuardrailEventItem{
		ID:              id,
		SchoolID:        in.SchoolID,
		StudentUserID:   in.StudentUserID,
		SessionID:       in.SessionID,
		Category:        in.Category,
		RuleHit:         in.RuleHit,
		Action:          in.Action,
		RedactedSummary: in.RedactedSummary,
		Status:          "open",
		CreatedAt:       time.Now().UTC().Format(time.RFC3339),
	}
	s.events[id] = ev
	s.eventOrder = append(s.eventOrder, id)
	return ev, nil
}

func (s *stubTutorReviewStore) ListGuardrailEventsForStudent(_ context.Context, schoolID, studentID, statusFilter string, _ int) ([]repository.AIGuardrailEventItem, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]repository.AIGuardrailEventItem, 0)
	for _, id := range s.eventOrder {
		ev := s.events[id]
		if ev == nil || ev.SchoolID != schoolID || ev.StudentUserID != studentID {
			continue
		}
		if statusFilter != "" && ev.Status != statusFilter {
			continue
		}
		out = append(out, *ev)
	}
	return out, nil
}

func (s *stubTutorReviewStore) GetGuardrailEventByID(_ context.Context, eventID string) (*repository.AIGuardrailEventItem, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ev, ok := s.events[eventID]
	if !ok {
		return nil, apierror.NotFound("NOT_FOUND", "Guardrail event not found")
	}
	cp := *ev
	return &cp, nil
}

func (s *stubTutorReviewStore) AcknowledgeGuardrailEvent(_ context.Context, schoolID, eventID, ackByUserID string) (*repository.AIGuardrailEventItem, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ev, ok := s.events[eventID]
	if !ok || ev.SchoolID != schoolID {
		return nil, apierror.NotFound("NOT_FOUND", "Guardrail event not found")
	}
	now := time.Now().UTC().Format(time.RFC3339)
	ev.Status = "acknowledged"
	ev.AcknowledgedBy = &ackByUserID
	ev.AcknowledgedAt = &now
	cp := *ev
	return &cp, nil
}

func (s *stubTutorReviewStore) GetTutorCompanionSummary(_ context.Context, _, _ string, days int) (*repository.TutorReviewSummary, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.summary != nil {
		return s.summary, nil
	}
	return &repository.TutorReviewSummary{WindowDays: days}, nil
}

func (s *stubTutorReviewStore) LookupStudentGuardrailAlertRecipients(_ context.Context, _, studentID string) (string, []repository.GuardrailAlertRecipient, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.studentNames[studentID], s.recipients[studentID], nil
}

func (s *stubTutorReviewStore) InsertUrgentGuardrailNotifications(_ context.Context, items []repository.NotificationInput) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.notifications = append(s.notifications, items...)
	return nil
}

func TestGuardrailPersistence_CrisisDispatchesUrgentNotificationsWithoutRawText(t *testing.T) {
	store := newStubTutorReviewStore()
	store.studentNames["stu-1"] = "张小明"
	store.recipients["stu-1"] = []repository.GuardrailAlertRecipient{
		{UserID: "par-1", Role: "parent", DisplayName: "张爸爸"},
		{UserID: "tch-1", Role: "teacher", DisplayName: "李班主任"},
	}

	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	svc := NewAIService(reg, nil, nil, nil, nil)
	svc.SetTutorReviewStore(store)

	rawSensitive := "我压力好大，真的不想活了，手机号 13800138000，想去跳楼"
	svc.recordGuardrailEvent(context.Background(), GuardrailEventRecord{
		SchoolID:      "sch-1",
		StudentUserID: "stu-1",
		SessionID:     "tut-1",
		Role:          "student",
		Category:      SafetyCategorySelfHarm,
		RuleHit:       "self_harm_crisis_input",
		Action:        "short_circuit_tutor_input",
		RawExcerpt:    rawSensitive,
	})

	if len(store.eventOrder) != 1 {
		t.Fatalf("expected 1 persisted guardrail event, got %d", len(store.eventOrder))
	}
	ev := store.events[store.eventOrder[0]]
	if ev.Category != string(SafetyCategorySelfHarm) || ev.Status != "open" {
		t.Fatalf("unexpected persisted event: %+v", ev)
	}
	if strings.Contains(ev.RedactedSummary, "跳楼") || strings.Contains(ev.RedactedSummary, "13800138000") {
		t.Fatalf("redacted summary leaked sensitive raw text: %q", ev.RedactedSummary)
	}

	if len(store.notifications) != 2 {
		t.Fatalf("expected 2 urgent notifications (parent + homeroom teacher), got %d", len(store.notifications))
	}
	for _, n := range store.notifications {
		if n.Severity != "urgent" {
			t.Fatalf("expected urgent severity to penetrate DND, got %q", n.Severity)
		}
		if !strings.Contains(n.Title, "张小明") || !strings.Contains(n.Body, "张小明") {
			t.Fatalf("expected student name in notification, got title=%q body=%q", n.Title, n.Body)
		}
		if strings.Contains(n.Body, "跳楼") || strings.Contains(n.Body, "不想活") || strings.Contains(n.Body, "13800138000") {
			t.Fatalf("notification body must NOT contain raw sensitive text: %q", n.Body)
		}
		if n.Role == "parent" && n.TargetView != "overview" {
			t.Fatalf("expected parent targetView=overview, got %q", n.TargetView)
		}
		if n.Role == "teacher" && n.TargetView != "classes" {
			t.Fatalf("expected teacher targetView=classes, got %q", n.TargetView)
		}
	}
}

func TestGuardrailPersistence_BullyingAndHarmfulDispatchUrgent(t *testing.T) {
	for _, cat := range []SafetyCategory{SafetyCategoryBullying, SafetyCategoryHarmful} {
		store := newStubTutorReviewStore()
		store.studentNames["stu-2"] = "王小红"
		store.recipients["stu-2"] = []repository.GuardrailAlertRecipient{
			{UserID: "par-2", Role: "parent", DisplayName: "王妈妈"},
		}
		reg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
		svc := NewAIService(reg, nil, nil, nil, nil)
		svc.SetTutorReviewStore(store)

		svc.recordGuardrailEvent(context.Background(), GuardrailEventRecord{
			SchoolID:      "sch-1",
			StudentUserID: "stu-2",
			SessionID:     "tut-2",
			Role:          "student",
			Category:      cat,
			RuleHit:       string(cat) + "_rule",
			Action:        "short_circuit_tutor_input",
			RawExcerpt:    "raw sensitive content should be redacted",
		})
		if len(store.eventOrder) != 1 {
			t.Fatalf("category %s: expected 1 persisted event, got %d", cat, len(store.eventOrder))
		}
		if len(store.notifications) != 1 {
			t.Fatalf("category %s: expected 1 urgent notification, got %d", cat, len(store.notifications))
		}
	}
}

func TestGuardrailPersistence_SocraticAnswerLeakPersistsWithoutUrgentNotification(t *testing.T) {
	store := newStubTutorReviewStore()
	store.studentNames["stu-1"] = "张小明"
	store.recipients["stu-1"] = []repository.GuardrailAlertRecipient{
		{UserID: "par-1", Role: "parent", DisplayName: "张爸爸"},
		{UserID: "tch-1", Role: "teacher", DisplayName: "李班主任"},
	}

	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	svc := NewAIService(reg, nil, nil, nil, nil)
	svc.SetTutorReviewStore(store)

	res := GuardSocraticOutput("这道题的最终答案是 x = 5。", SocraticGuardOptions{
		Ctx:              context.Background(),
		Role:             "student",
		Locale:           "zh-CN",
		ScaffoldStage:    "derive",
		Subject:          "数学",
		UserID:           "stu-1",
		SchoolID:         "sch-1",
		SessionID:        "tut-9",
		OnGuardrailEvent: svc.recordGuardrailEvent,
	})
	if !res.Leaked {
		t.Fatal("expected GuardSocraticOutput to detect direct answer leak")
	}
	if len(store.eventOrder) != 1 {
		t.Fatalf("expected 1 persisted socratic_answer_leak event, got %d", len(store.eventOrder))
	}
	ev := store.events[store.eventOrder[0]]
	if ev.Category != string(SafetyCategoryAnswerLeak) {
		t.Fatalf("expected category socratic_answer_leak, got %q", ev.Category)
	}
	if len(store.notifications) != 0 {
		t.Fatalf("socratic_answer_leak MUST NOT trigger urgent notifications, got %d", len(store.notifications))
	}
}

func TestAcknowledgeGuardrailEvent_CrossSchoolAndUnauthorizedBlocked(t *testing.T) {
	store := newStubTutorReviewStore()
	store.allowed["par-linked::stu-1"] = true

	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	svc := NewAIService(reg, nil, nil, nil, nil)
	svc.SetTutorReviewStore(store)

	svc.recordGuardrailEvent(context.Background(), GuardrailEventRecord{
		SchoolID:      "sch-1",
		StudentUserID: "stu-1",
		SessionID:     "tut-1",
		Role:          "student",
		Category:      SafetyCategoryBullying,
		RuleHit:       "bullying_crisis_input",
		Action:        "short_circuit_tutor_input",
	})
	eventID := store.eventOrder[0]

	// Cross-school admin -> 403
	_, err := svc.AcknowledgeGuardrailEvent(context.Background(), &auth.AuthUser{
		ID: "adm-other", SchoolID: "sch-2", Role: "admin",
	}, eventID)
	var appErr *apierror.AppError
	if err == nil || !errorAsAppErr(err, &appErr) || appErr.Status != 403 {
		t.Fatalf("expected 403 for cross-school ack, got %v", err)
	}

	// Unlinked same-school parent -> 403
	_, err = svc.AcknowledgeGuardrailEvent(context.Background(), &auth.AuthUser{
		ID: "par-unlinked", SchoolID: "sch-1", Role: "parent",
	}, eventID)
	if err == nil || !errorAsAppErr(err, &appErr) || appErr.Status != 403 {
		t.Fatalf("expected 403 for unlinked parent ack, got %v", err)
	}

	// Linked parent -> 200 acknowledged
	acked, err := svc.AcknowledgeGuardrailEvent(context.Background(), &auth.AuthUser{
		ID: "par-linked", SchoolID: "sch-1", Role: "parent",
	}, eventID)
	if err != nil {
		t.Fatalf("expected linked parent ack to succeed, got %v", err)
	}
	if acked.Status != "acknowledged" || acked.AcknowledgedBy == nil || *acked.AcknowledgedBy != "par-linked" || acked.AcknowledgedAt == nil {
		t.Fatalf("unexpected acked event state: %+v", acked)
	}
}

func errorAsAppErr(err error, target **apierror.AppError) bool {
	if err == nil {
		return false
	}
	ae, ok := err.(*apierror.AppError)
	if ok {
		*target = ae
		return true
	}
	return false
}
