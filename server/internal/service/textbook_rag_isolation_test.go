package service

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type tenantScopedRAGStub struct {
	mu       sync.Mutex
	entries  map[string]struct {
		schoolID string
		summary  *ai.TextbookContextSummary
	}
	calls []struct {
		schoolID   string
		textbookID string
		chapterID  string
	}
}

func newTenantScopedRAGStub() *tenantScopedRAGStub {
	return &tenantScopedRAGStub{
		entries: map[string]struct {
			schoolID string
			summary  *ai.TextbookContextSummary
		}{
			"tb_public::ch_public": {
				schoolID: "",
				summary: &ai.TextbookContextSummary{
					TextbookID:         "tb_public",
					RegionNameZh:       "全国",
					TitleZh:            "人教版八年级数学（公共）",
					EditionName:        "人教版",
					Publisher:          "人民教育出版社",
					Stage:              "junior",
					GradeLevel:         8,
					SubjectZh:          "数学",
					ChapterID:          "ch_public",
					ChapterCode:        "第11章",
					ChapterTitleZh:     "三角形基础",
					LearningObjectives: "掌握三角形内角和定理",
					KeyPoints:          []string{"三角形内角和"},
				},
			},
			"tb_school_a::ch_school_a": {
				schoolID: "sch_a",
				summary: &ai.TextbookContextSummary{
					TextbookID:         "tb_school_a",
					RegionNameZh:       "武汉",
					TitleZh:            "A校校本竞赛数学讲义",
					EditionName:        "A校自编",
					Publisher:          "A校教研室",
					Stage:              "junior",
					GradeLevel:         8,
					SubjectZh:          "数学",
					ChapterID:          "ch_school_a",
					ChapterCode:        "第1讲",
					ChapterTitleZh:     "A校机密压轴模型",
					LearningObjectives: "掌握A校独家几何变换模型",
					KeyPoints:          []string{"A校核心模型"},
				},
			},
			"tb_school_b::ch_school_b": {
				schoolID: "sch_b",
				summary: &ai.TextbookContextSummary{
					TextbookID:         "tb_school_b",
					RegionNameZh:       "上海",
					TitleZh:            "B校专有物理实验手册",
					EditionName:        "B校自编",
					Publisher:          "B校教研室",
					Stage:              "junior",
					GradeLevel:         9,
					SubjectZh:          "物理",
					ChapterID:          "ch_school_b",
					ChapterCode:        "第3讲",
					ChapterTitleZh:     "B校机密电学专题",
					LearningObjectives: "B校专有电路分析秘籍",
					KeyPoints:          []string{"B校绝密知识点"},
				},
			},
		},
	}
}

func (s *tenantScopedRAGStub) GetTextbookChapterContext(_ context.Context, schoolID, textbookID, chapterID string) (*ai.TextbookContextSummary, error) {
	s.mu.Lock()
	s.calls = append(s.calls, struct {
		schoolID   string
		textbookID string
		chapterID  string
	}{schoolID: schoolID, textbookID: textbookID, chapterID: chapterID})
	s.mu.Unlock()

	normSchool := strings.TrimSpace(schoolID)
	tb := strings.TrimSpace(textbookID)
	ch := strings.TrimSpace(chapterID)
	if tb == "" && ch == "" {
		return nil, nil
	}

	canAccess := func(owner string) bool {
		if owner == "" {
			return true
		}
		return normSchool != "" && owner == normSchool
	}

	if tb != "" && ch != "" {
		entry, ok := s.entries[tb+"::"+ch]
		if !ok || !canAccess(entry.schoolID) {
			return nil, nil
		}
		cp := *entry.summary
		return &cp, nil
	}
	for k, entry := range s.entries {
		if !canAccess(entry.schoolID) {
			continue
		}
		if (ch != "" && strings.HasSuffix(k, "::"+ch)) || (tb != "" && strings.HasPrefix(k, tb+"::")) {
			cp := *entry.summary
			return &cp, nil
		}
	}
	return nil, nil
}

func (s *tenantScopedRAGStub) BuildCoursewareContext(_ context.Context, _, _ string, _ []string, _, _ string, _ int) (string, error) {
	return "", nil
}

func TestTextbookRAGIsolation_AllEntryPointsEnforceSchoolBoundary(t *testing.T) {
	var (
		mu             sync.Mutex
		capturedBodies []string
	)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		raw, _ := json.Marshal(body)
		mu.Lock()
		capturedBodies = append(capturedBodies, string(raw))
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": "gpt-4o-mini",
			"choices": []map[string]any{
				{"message": map[string]any{"role": "assistant", "content": `{"title":"测试","objectives":["目标1"],"keyPoints":["重点1"],"sections":[],"questions":[{"type":"short_answer","prompt":"题目1","points":10,"answerKey":"略","knowledgePoint":"数学"}]}`}, "finish_reason": "stop"},
			},
			"usage": map[string]any{"prompt_tokens": 10, "completion_tokens": 10, "total_tokens": 20},
		})
	}))
	defer upstream.Close()

	reg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: "openai",
		OpenAIAPIKey:    "sk-test-rag-isolation",
		OpenAIBaseURL:   upstream.URL,
		OpenAIModel:     "gpt-4o-mini",
	}, upstream.Client())

	rag := newTenantScopedRAGStub()
	svc := NewAIService(reg, nil, nil, nil, nil)
	svc.SetTextbookRAGStore(rag)

	teacherA := &auth.AuthUser{ID: "tch_a", SchoolID: "sch_a", Role: "teacher"}
	studentA := &auth.AuthUser{ID: "stu_a", SchoolID: "sch_a", Role: "student"}

	tbB := "tb_school_b"
	chB := "ch_school_b"
	tbPub := "tb_public"
	chPub := "ch_public"
	tbA := "tb_school_a"
	chA := "ch_school_a"

	// 1. GenerateLessonPlan: cross-school textbook B must NOT leak into outbound prompt
	if _, err := svc.GenerateLessonPlan(context.Background(), teacherA, ai.GenerateLessonPlanInput{
		Subject:    "数学",
		Topic:      "几何复习",
		TextbookID: &tbB,
		ChapterID:  &chB,
	}); err != nil {
		t.Fatalf("GenerateLessonPlan(cross-school) unexpected error: %v", err)
	}

	// 2. GenerateAssignment: public textbook + school B chapter mix must NOT leak school B metadata
	if _, err := svc.GenerateAssignment(context.Background(), teacherA, ai.GenerateAssignmentInput{
		Subject:    "数学",
		Topic:      "综合练习",
		TextbookID: &tbPub,
		ChapterID:  &chB,
	}); err != nil {
		t.Fatalf("GenerateAssignment(mixed) unexpected error: %v", err)
	}

	// 3. GenerateChapterPractice: cross-school returns 404 NOT_FOUND; same-school & public succeed
	_, err := svc.GenerateChapterPractice(context.Background(), studentA, tbB, chB, GeneratePracticeRequest{})
	if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusNotFound {
		t.Fatalf("expected 404 NOT_FOUND for cross-school GenerateChapterPractice, got %v", err)
	}
	_, err = svc.GenerateChapterPractice(context.Background(), studentA, tbPub, chB, GeneratePracticeRequest{})
	if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusNotFound {
		t.Fatalf("expected 404 NOT_FOUND for public textbook + school B chapter mix, got %v", err)
	}

	svc.savePracticeSessionFn = func(_ context.Context, in repository.SavePracticeSessionInput) (*repository.PracticeSessionRow, error) {
		return &repository.PracticeSessionRow{ID: "ps_1", Subject: in.Subject, KnowledgePoint: in.KnowledgePoint, Title: in.Title}, nil
	}
	if _, err := svc.GenerateChapterPractice(context.Background(), studentA, tbA, chA, GeneratePracticeRequest{}); err != nil {
		t.Fatalf("expected same-school GenerateChapterPractice to succeed, got %v", err)
	}
	if _, err := svc.GenerateChapterPractice(context.Background(), studentA, tbPub, chPub, GeneratePracticeRequest{}); err != nil {
		t.Fatalf("expected public textbook GenerateChapterPractice to succeed, got %v", err)
	}

	// 4. GenerateMistakePractice: passes studentA.SchoolID and blocks school B textbook
	svc.getMistakeByIDFn = func(_ context.Context, id string) (*repository.MistakeRow, error) {
		return &repository.MistakeRow{
			ID:             id,
			StudentUserID:  studentA.ID,
			Subject:        "数学",
			KnowledgePoint: "三角形",
			QuestionText:   "求三角形内角和",
		}, nil
	}
	if _, err := svc.GenerateMistakePractice(context.Background(), studentA, "mst_1", GeneratePracticeRequest{
		TextbookID: &tbB,
		ChapterID:  &chB,
	}); err != nil {
		t.Fatalf("GenerateMistakePractice unexpected error: %v", err)
	}

	// 5. GenerateTutorMasteryCheck: passes studentA.SchoolID and blocks school B textbook
	svc.getTutorSessionDetailFn = func(_ context.Context, _, sessionID string) (*repository.TutorSessionDetail, error) {
		return &repository.TutorSessionDetail{
			Session: repository.TutorSessionItem{
				ID:         sessionID,
				Subject:    "数学",
				Title:      "辅导",
				TextbookID: &tbB,
				ChapterID:  &chB,
			},
		}, nil
	}
	if _, err := svc.GenerateTutorMasteryCheck(context.Background(), studentA, "ts_1", TutorMasteryCheckRequest{}); err != nil {
		t.Fatalf("GenerateTutorMasteryCheck unexpected error: %v", err)
	}

	// Verify NO outbound LLM request ever received School B's proprietary textbook metadata
	mu.Lock()
	allBodies := strings.Join(capturedBodies, "\n")
	mu.Unlock()
	for _, secret := range []string{"B校专有物理实验手册", "B校机密电学专题", "B校绝密知识点"} {
		if strings.Contains(allBodies, secret) {
			t.Fatalf("cross-school textbook metadata %q leaked into outbound LLM prompt!", secret)
		}
	}

	// Verify same-school and public metadata WERE allowed
	if !strings.Contains(allBodies, "A校校本竞赛数学讲义") {
		t.Fatalf("expected same-school textbook metadata to be injected")
	}
	if !strings.Contains(allBodies, "人教版八年级数学（公共）") {
		t.Fatalf("expected public textbook metadata to be injected")
	}
}

func TestCreateTutorSession_RejectsPersistingCrossSchoolTextbookRefs(t *testing.T) {
	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	rag := newTenantScopedRAGStub()
	svc := NewAIService(reg, nil, nil, nil, nil)
	svc.SetTextbookRAGStore(rag)

	studentA := &auth.AuthUser{ID: "stu_a", SchoolID: "sch_a", Role: "student"}
	tbB := "tb_school_b"
	chB := "ch_school_b"
	tbA := "tb_school_a"
	chA := "ch_school_a"

	var savedCross repository.CreateTutorSessionRowInput
	svc.createTutorSessionFn = func(_ context.Context, in repository.CreateTutorSessionRowInput) (*repository.TutorSessionDetail, error) {
		savedCross = in
		return &repository.TutorSessionDetail{
			Session: repository.TutorSessionItem{
				ID:         "ts_cross",
				TextbookID: in.TextbookID,
				ChapterID:  in.ChapterID,
				Title:      in.Title,
			},
		}, nil
	}

	// Cross-school textbook/chapter must be stripped before persistence
	if _, err := svc.CreateTutorSession(context.Background(), studentA, CreateTutorSessionInput{
		TextbookID: &tbB,
		ChapterID:  &chB,
	}); err != nil {
		t.Fatalf("CreateTutorSession(cross-school) unexpected error: %v", err)
	}
	if savedCross.TextbookID != nil || savedCross.ChapterID != nil {
		t.Fatalf("expected cross-school textbook/chapter IDs to be cleared before persistence, got tb=%v ch=%v", savedCross.TextbookID, savedCross.ChapterID)
	}

	// Same-school textbook/chapter must be preserved
	if _, err := svc.CreateTutorSession(context.Background(), studentA, CreateTutorSessionInput{
		TextbookID: &tbA,
		ChapterID:  &chA,
	}); err != nil {
		t.Fatalf("CreateTutorSession(same-school) unexpected error: %v", err)
	}
	if savedCross.TextbookID == nil || *savedCross.TextbookID != tbA || savedCross.ChapterID == nil || *savedCross.ChapterID != chA {
		t.Fatalf("expected same-school textbook/chapter IDs to be persisted, got tb=%v ch=%v", savedCross.TextbookID, savedCross.ChapterID)
	}
}
