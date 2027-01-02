package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type handlerReviewStoreStub struct {
	allowed  map[string]bool // viewerID::schoolID::studentID
	events   map[string]*repository.AIGuardrailEventItem
	sessions []repository.TutorReviewSessionItem
}

func (s *handlerReviewStoreStub) CanReviewStudentTutor(_ context.Context, viewer *auth.AuthUser, studentID string) (bool, error) {
	if viewer == nil {
		return false, nil
	}
	return s.allowed[viewer.ID+"::"+viewer.SchoolID+"::"+studentID], nil
}

func (s *handlerReviewStoreStub) ListTutorSessionsForReview(_ context.Context, _, _ string, _ int) ([]repository.TutorReviewSessionItem, error) {
	return s.sessions, nil
}

func (s *handlerReviewStoreStub) GetTutorSessionDetailForReview(_ context.Context, _, studentID, sessionID string) (*repository.TutorSessionDetail, []repository.AIGuardrailEventItem, error) {
	evs := make([]repository.AIGuardrailEventItem, 0)
	for _, ev := range s.events {
		if ev.SessionID != nil && *ev.SessionID == sessionID && ev.StudentUserID == studentID {
			evs = append(evs, *ev)
		}
	}
	return &repository.TutorSessionDetail{
		Session: repository.TutorSessionItem{
			ID:             sessionID,
			StudentUserID:  studentID,
			Title:          "勾股定理应用",
			Subject:        "数学",
			KnowledgePoint: "勾股定理",
		},
		Messages: []repository.TutorMessageItem{
			{ID: "m1", SessionID: sessionID, Role: "user", Content: "斜边怎么求？"},
			{ID: "m2", SessionID: sessionID, Role: "assistant", Content: "回忆两条直角边平方和与斜边的关系。", HintLevel: 1},
		},
	}, evs, nil
}

func (s *handlerReviewStoreStub) GetAgentSessionDetailForReview(_ context.Context, _, studentID, agentSessionID string) (*repository.TutorSessionDetail, []repository.AIGuardrailEventItem, error) {
	evs := make([]repository.AIGuardrailEventItem, 0)
	for _, ev := range s.events {
		if ev.AgentSessionID != nil && *ev.AgentSessionID == agentSessionID && ev.StudentUserID == studentID {
			evs = append(evs, *ev)
		}
	}
	return &repository.TutorSessionDetail{
		Session: repository.TutorSessionItem{
			ID:            agentSessionID,
			StudentUserID: studentID,
			Title:         "通用 AI 助手学习咨询",
			Subject:       "通用 AI 助手",
			Locale:        "zh-CN",
		},
		Messages: []repository.TutorMessageItem{
			{ID: "am1", SessionID: agentSessionID, Role: "user", Content: "我不想活了"},
			{ID: "am2", SessionID: agentSessionID, Role: "assistant", Content: "请及时联系信任的老师和家长寻求帮助。"},
		},
	}, evs, nil
}

func (s *handlerReviewStoreStub) CreateGuardrailEvent(_ context.Context, in repository.CreateAIGuardrailEventInput) (*repository.AIGuardrailEventItem, error) {
	ev := &repository.AIGuardrailEventItem{
		ID:              "gre_1",
		SchoolID:        in.SchoolID,
		StudentUserID:   in.StudentUserID,
		SessionID:       in.SessionID,
		AgentSessionID:  in.AgentSessionID,
		Category:        in.Category,
		RuleHit:         in.RuleHit,
		Action:          in.Action,
		RedactedSummary: in.RedactedSummary,
		Status:          "open",
		CreatedAt:       time.Now().UTC().Format(time.RFC3339),
	}
	s.events[ev.ID] = ev
	return ev, nil
}

func (s *handlerReviewStoreStub) ListGuardrailEventsForStudent(_ context.Context, schoolID, studentID, statusFilter string, _ int) ([]repository.AIGuardrailEventItem, error) {
	out := make([]repository.AIGuardrailEventItem, 0)
	for _, ev := range s.events {
		if ev.SchoolID == schoolID && ev.StudentUserID == studentID {
			if statusFilter == "" || ev.Status == statusFilter {
				out = append(out, *ev)
			}
		}
	}
	return out, nil
}

func (s *handlerReviewStoreStub) GetGuardrailEventByID(_ context.Context, eventID string) (*repository.AIGuardrailEventItem, error) {
	ev, ok := s.events[eventID]
	if !ok {
		return nil, apierror.NotFound("NOT_FOUND", "Guardrail event not found")
	}
	cp := *ev
	return &cp, nil
}

func (s *handlerReviewStoreStub) AcknowledgeGuardrailEvent(_ context.Context, schoolID, eventID, ackByUserID string) (*repository.AIGuardrailEventItem, error) {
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

func (s *handlerReviewStoreStub) GetTutorCompanionSummary(_ context.Context, _, _ string, days int) (*repository.TutorReviewSummary, error) {
	return &repository.TutorReviewSummary{
		WindowDays:               days,
		RecentSessionCount:       len(s.sessions),
		TotalHintsUsed:           2,
		UnacknowledgedAlertCount: 1,
		OpenCrisisAlertCount:     1,
		TopStuckKnowledgePoints: []repository.TutorStuckKnowledgePoint{
			{Subject: "数学", KnowledgePoint: "勾股定理", SessionCount: 1, HintsUsed: 2},
		},
	}, nil
}

func (s *handlerReviewStoreStub) LookupStudentGuardrailAlertRecipients(_ context.Context, _, _ string) (string, []repository.GuardrailAlertRecipient, error) {
	return "张小明", nil, nil
}

func (s *handlerReviewStoreStub) InsertUrgentGuardrailNotifications(_ context.Context, _ []repository.NotificationInput) error {
	return nil
}

func TestAIHandler_TutorReviewRBACAndReadOnlyIsolation(t *testing.T) {
	gin.SetMode(gin.TestMode)

	sessID := "tut_demo_1"
	store := &handlerReviewStoreStub{
		allowed: map[string]bool{
			"par-linked::school-sec-1::stu-1":  true,
			"tch-homeroom::school-sec-1::stu-1": true,
			"adm-1::school-sec-1::stu-1":        true,
		},
		events: map[string]*repository.AIGuardrailEventItem{
			"gre_crisis_1": {
				ID:              "gre_crisis_1",
				SchoolID:        "school-sec-1",
				StudentUserID:   "stu-1",
				SessionID:       &sessID,
				Category:        "bullying_crisis",
				RuleHit:         "bullying_crisis_input",
				Action:          "short_circuit_tutor_input",
				RedactedSummary: "[已脱敏] 触发「校园霸凌或安全求助预警」",
				Status:          "open",
				CreatedAt:       time.Now().UTC().Format(time.RFC3339),
			},
		},
		sessions: []repository.TutorReviewSessionItem{
			{
				TutorSessionItem: repository.TutorSessionItem{
					ID:             sessID,
					StudentUserID:  "stu-1",
					Title:          "勾股定理应用",
					Subject:        "数学",
					KnowledgePoint: "勾股定理",
					MessageCount:   4,
				},
				HintsUsed:            2,
				GuardrailEventsCount: 1,
				HasCrisisAlert:       true,
			},
		},
	}

	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	aiSvc := service.NewAIService(reg, nil, nil, nil, nil)
	aiSvc.SetTutorReviewStore(store)
	sessions := &aiSecurityStubSessionStore{}
	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, sessions)
	h := NewAIHandler(aiSvc, authenticator, false)

	engine := gin.New()
	api := engine.Group("/api")
	h.RegisterRoutes(api)

	linkedParentTok := signTestRoleToken(t, "par-linked", "parent")
	unlinkedParentTok := signTestRoleToken(t, "par-other", "parent")
	homeroomTeacherTok := signTestRoleToken(t, "tch-homeroom", "teacher")
	otherClassTeacherTok := signTestRoleToken(t, "tch-other-class", "teacher")
	studentTok := signTestRoleToken(t, "stu-1", "student")

	// 1. Linked parent can list sessions, view detail (readOnly=true), list events, and acknowledge alert
	rec := doAISecurityRequest(engine, http.MethodGet, "/api/tutor/review/students/stu-1/sessions", nil, linkedParentTok)
	if rec.Code != http.StatusOK {
		t.Fatalf("linked parent list sessions: expected 200, got %d (%s)", rec.Code, rec.Body.String())
	}
	rec = doAISecurityRequest(engine, http.MethodGet, "/api/tutor/review/students/stu-1/sessions/tut_demo_1", nil, linkedParentTok)
	if rec.Code != http.StatusOK {
		t.Fatalf("linked parent session detail: expected 200, got %d (%s)", rec.Code, rec.Body.String())
	}
	var detailResp struct {
		ReadOnly        bool `json:"readOnly"`
		GuardrailEvents []any `json:"guardrailEvents"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &detailResp); err != nil || !detailResp.ReadOnly || len(detailResp.GuardrailEvents) != 1 {
		t.Fatalf("expected readOnly=true and 1 guardrail event, got %s", rec.Body.String())
	}

	// 2. Unlinked parent gets 403 across all review & ack endpoints
	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/api/tutor/review/students/stu-1/sessions"},
		{http.MethodGet, "/api/tutor/review/students/stu-1/sessions/tut_demo_1"},
		{http.MethodGet, "/api/tutor/review/students/stu-1/guardrail-events"},
		{http.MethodPost, "/api/tutor/review/guardrail-events/gre_crisis_1/ack"},
	} {
		rec = doAISecurityRequest(engine, tc.method, tc.path, nil, unlinkedParentTok)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("unlinked parent %s %s: expected 403, got %d (%s)", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}

	// 3. Non-teaching (cross-class) teacher gets 403 across all review & ack endpoints
	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/api/tutor/review/students/stu-1/sessions"},
		{http.MethodGet, "/api/tutor/review/students/stu-1/sessions/tut_demo_1"},
		{http.MethodGet, "/api/tutor/review/students/stu-1/guardrail-events"},
		{http.MethodPost, "/api/tutor/review/guardrail-events/gre_crisis_1/ack"},
	} {
		rec = doAISecurityRequest(engine, tc.method, tc.path, nil, otherClassTeacherTok)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("cross-class teacher %s %s: expected 403, got %d (%s)", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}

	// 4. Student role cannot access home-school review endpoints (403)
	rec = doAISecurityRequest(engine, http.MethodGet, "/api/tutor/review/students/stu-1/sessions", nil, studentTok)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("student accessing review endpoint: expected 403, got %d", rec.Code)
	}

	// 5. Parent and teacher remain strictly read-only on student tutor write/delete routes (403)
	for _, tok := range []string{linkedParentTok, homeroomTeacherTok} {
		rec = doAISecurityRequest(engine, http.MethodPost, "/api/student/tutor/sessions/tut_demo_1/messages", map[string]any{"content": "hack"}, tok)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 when non-student tries to post tutor message, got %d", rec.Code)
		}
		rec = doAISecurityRequest(engine, http.MethodDelete, "/api/student/tutor/sessions/tut_demo_1", nil, tok)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 when non-student tries to delete tutor session, got %d", rec.Code)
		}
	}

	// 6. Homeroom teacher can review and acknowledge guardrail event
	rec = doAISecurityRequest(engine, http.MethodPost, "/api/tutor/review/guardrail-events/gre_crisis_1/ack", nil, homeroomTeacherTok)
	if rec.Code != http.StatusOK {
		t.Fatalf("homeroom teacher ack: expected 200, got %d (%s)", rec.Code, rec.Body.String())
	}
	var ackResp struct {
		Event repository.AIGuardrailEventItem `json:"event"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &ackResp); err != nil {
		t.Fatalf("failed to decode ack response: %v", err)
	}
	if ackResp.Event.Status != "acknowledged" || ackResp.Event.AcknowledgedBy == nil || *ackResp.Event.AcknowledgedBy != "tch-homeroom" {
		t.Fatalf("expected acknowledged by tch-homeroom, got %+v", ackResp.Event)
	}

	// 7. Linked parent and homeroom teacher can inspect general AI agent session detail (source="agent" + crisis redaction)
	for _, tok := range []string{linkedParentTok, homeroomTeacherTok} {
		rec = doAISecurityRequest(engine, http.MethodGet, "/api/tutor/review/students/stu-1/agent-sessions/ags_demo_1", nil, tok)
		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 for agent session review detail, got %d (%s)", rec.Code, rec.Body.String())
		}
		var detail service.TutorReviewSessionDetailResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &detail); err != nil {
			t.Fatalf("failed to decode agent session detail: %v", err)
		}
		if detail.Source != "agent" || !detail.ReadOnly {
			t.Fatalf("expected source=agent & readOnly=true, got source=%q readOnly=%v", detail.Source, detail.ReadOnly)
		}
		if len(detail.Messages) == 0 || !strings.Contains(detail.Messages[0].Content, "已脱敏") || !strings.Contains(detail.Messages[0].Content, "危机预警") {
			t.Fatalf("expected crisis message to be redacted in agent session review, got %+v", detail.Messages)
		}
	}

	// 8. Unlinked parent, cross-class teacher, and student cannot inspect agent session review endpoint (403)
	for _, tok := range []string{unlinkedParentTok, otherClassTeacherTok, studentTok} {
		rec = doAISecurityRequest(engine, http.MethodGet, "/api/tutor/review/students/stu-1/agent-sessions/ags_demo_1", nil, tok)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for unauthorized agent session review, got %d (%s)", rec.Code, rec.Body.String())
		}
	}

	// 9. Homeroom teacher can push mistake reinforcement; parent / cross-class teacher / student receive 403
	reinforceBody := map[string]any{
		"subject":         "数学",
		"knowledgePoint":  "一元二次方程求根公式",
		"questionSummary": "复习判别式 Δ=b²-4ac 的符号判断并完成 2 道巩固题",
	}
	rec = doAISecurityRequest(engine, http.MethodPost, "/api/tutor/review/students/stu-1/mistake-reinforcement", reinforceBody, homeroomTeacherTok)
	if rec.Code != http.StatusCreated {
		t.Fatalf("homeroom teacher mistake reinforcement: expected 201, got %d (%s)", rec.Code, rec.Body.String())
	}
	for _, tok := range []string{linkedParentTok, unlinkedParentTok, otherClassTeacherTok, studentTok} {
		rec = doAISecurityRequest(engine, http.MethodPost, "/api/tutor/review/students/stu-1/mistake-reinforcement", reinforceBody, tok)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("unauthorized mistake reinforcement: expected 403, got %d (%s)", rec.Code, rec.Body.String())
		}
	}
}
