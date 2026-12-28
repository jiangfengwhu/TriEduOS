package service

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type memAIMeteringStore struct {
	mu          sync.Mutex
	policies    map[string]repository.AIQuotaPolicy
	dailyTokens map[string]int64
}

func newMemAIMeteringStore() *memAIMeteringStore {
	return &memAIMeteringStore{
		policies:    make(map[string]repository.AIQuotaPolicy),
		dailyTokens: make(map[string]int64),
	}
}

func (m *memAIMeteringStore) RecordUsageEvent(_ context.Context, ev ai.UsageEvent) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if ev.KeySource == ai.KeySourcePlatform && ev.TotalTokens > 0 {
		m.dailyTokens[ev.SchoolID+"|*"] += int64(ev.TotalTokens)
		if ev.Role != "" {
			m.dailyTokens[ev.SchoolID+"|"+ev.Role] += int64(ev.TotalTokens)
		}
	}
	return nil
}

func (m *memAIMeteringStore) QueryUsageReport(_ context.Context, _ repository.AIUsageFilter) (*repository.AIUsageReport, error) {
	return &repository.AIUsageReport{}, nil
}

func (m *memAIMeteringStore) ListQuotaPolicies(_ context.Context, schoolID string) ([]repository.AIQuotaPolicy, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []repository.AIQuotaPolicy
	for _, p := range m.policies {
		if p.SchoolID == schoolID {
			out = append(out, p)
		}
	}
	return out, nil
}

func (m *memAIMeteringStore) GetEffectiveQuotaPolicy(_ context.Context, schoolID, role string) (*repository.AIQuotaPolicy, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if p, ok := m.policies[schoolID+"|"+role]; ok && p.Enabled {
		cp := p
		return &cp, nil
	}
	if p, ok := m.policies[schoolID+"|*"]; ok && p.Enabled {
		cp := p
		return &cp, nil
	}
	return nil, nil
}

func (m *memAIMeteringStore) UpsertQuotaPolicy(_ context.Context, in repository.UpsertAIQuotaPolicyInput) (*repository.AIQuotaPolicy, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	p := repository.AIQuotaPolicy{
		SchoolID:        in.SchoolID,
		Role:            in.Role,
		DailyTokenLimit: in.DailyTokenLimit,
		RPMLimit:        in.RPMLimit,
		MaxConcurrent:   in.MaxConcurrent,
		Enabled:         in.Enabled,
	}
	m.policies[in.SchoolID+"|"+in.Role] = p
	cp := p
	return &cp, nil
}

func (m *memAIMeteringStore) DeleteQuotaPolicy(_ context.Context, schoolID, role string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.policies, schoolID+"|"+role)
	return nil
}

func (m *memAIMeteringStore) GetDailyPlatformTokens(_ context.Context, schoolID, role string, _ time.Time) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if role == "" {
		role = "*"
	}
	return m.dailyTokens[schoolID+"|"+role], nil
}

type meteringTestSessionStore struct {
	user *auth.AuthUser
}

func (s *meteringTestSessionStore) ResolveSession(_ context.Context, rawToken string) (*auth.AuthUser, error) {
	if rawToken == "stu-sync-token" {
		return s.user, nil
	}
	return nil, nil
}

func TestAIMeteringService_RealTimeGovernanceCacheSync(t *testing.T) {
	gin.SetMode(gin.TestMode)
	store := newMemAIMeteringStore()
	meteringSvc := NewAIMeteringService(store)
	defer func() { _ = meteringSvc.Shutdown(context.Background()) }()

	now := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	meteringSvc.now = func() time.Time { return now }

	gov := middleware.NewAIGovernor(middleware.AIGovernanceConfig{
		QuotaProvider:      store,
		PolicyCacheTTL:     5 * time.Minute,
		DailyUsageCacheTTL: 5 * time.Minute,
		Now:                func() time.Time { return now },
	})
	meteringSvc.SetGovernanceCallbacks(
		gov.InvalidateQuotaPolicy,
		gov.AddDailyPlatformTokens,
		gov.InvalidateDailyPlatformTokens,
	)

	authenticator := auth.NewAuthenticator("trieduos_session", &meteringTestSessionStore{
		user: &auth.AuthUser{ID: "stu-1", SchoolID: "sch-sync", Role: "student"},
	})

	r := gin.New()
	r.POST("/ai/chat", authenticator.RequireAuth(), gov.Middleware("ai.chat"), func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	doReq := func() *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/ai/chat", strings.NewReader(`{}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer stu-sync-token")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}

	admin := &auth.AuthUser{ID: "adm-1", SchoolID: "sch-sync", Role: "admin"}

	// Prime negative policy cache (no policy -> 200 OK)
	if w := doReq(); w.Code != http.StatusOK {
		t.Fatalf("expected initial 200, got %d", w.Code)
	}

	// Admin sets a strict 1000-token daily limit -> must immediately invalidate governor policy cache
	if _, err := meteringSvc.UpsertQuotaPolicy(context.Background(), admin, UpsertQuotaPolicyRequest{
		Role:            "*",
		DailyTokenLimit: 1000,
		RPMLimit:        50,
		MaxConcurrent:   4,
	}); err != nil {
		t.Fatalf("UpsertQuotaPolicy failed: %v", err)
	}

	// Request 2 primes daily usage cache at 0 tokens -> 200 OK
	if w2 := doReq(); w2.Code != http.StatusOK {
		t.Fatalf("expected 200 at 0 tokens, got %d", w2.Code)
	}

	// BYOK usage must NOT increment platform token cache
	hook := meteringSvc.UsageHook()
	hook(context.Background(), ai.UsageEvent{
		SchoolID:    "sch-sync",
		Role:        "student",
		KeySource:   ai.KeySourceBYOK,
		TotalTokens: 5000,
		CreatedAt:   now,
	})
	if w3 := doReq(); w3.Code != http.StatusOK {
		t.Fatalf("expected 200 after BYOK usage, got %d", w3.Code)
	}

	// Platform usage of 1200 tokens must immediately push cached usage over 1000 -> next request returns 429
	hook(context.Background(), ai.UsageEvent{
		SchoolID:    "sch-sync",
		Role:        "student",
		KeySource:   ai.KeySourcePlatform,
		TotalTokens: 1200,
		CreatedAt:   now,
	})
	if w4 := doReq(); w4.Code != http.StatusTooManyRequests || !strings.Contains(w4.Body.String(), "AI_DAILY_QUOTA_EXCEEDED") {
		t.Fatalf("expected immediate 429 AI_DAILY_QUOTA_EXCEEDED after platform token hook, got %d body=%s", w4.Code, w4.Body.String())
	}

	// Admin deletes policy -> immediately allowed again
	if err := meteringSvc.DeleteQuotaPolicy(context.Background(), admin, "sch-sync", "*"); err != nil {
		t.Fatalf("DeleteQuotaPolicy failed: %v", err)
	}
	if w5 := doReq(); w5.Code != http.StatusOK {
		t.Fatalf("expected immediate 200 after DeleteQuotaPolicy, got %d body=%s", w5.Code, w5.Body.String())
	}
}

func TestAIService_RecognizeMistakePhotoAndDocumentOCR_SchoolVisionAndCallMeta(t *testing.T) {
	const samplePNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"choices": [{
				"finish_reason": "stop",
				"message": {
					"content": "{\"subject\":\"数学\",\"knowledgePoint\":\"勾股定理\",\"questionText\":\"求斜边\",\"studentAnswer\":\"6\",\"correctAnswer\":\"5\",\"errorReason\":\"计算错误\"}"
				}
			}],
			"usage": {"prompt_tokens": 50, "completion_tokens": 20, "total_tokens": 70}
		}`))
	}))
	defer srv.Close()

	var (
		mu     sync.Mutex
		events []ai.UsageEvent
	)
	reg := ai.NewRegistryWithOptions(config.AIConfig{DefaultProvider: "mock"}, srv.Client(), ai.RegistryOptions{
		UsageHook: func(_ context.Context, ev ai.UsageEvent) {
			mu.Lock()
			events = append(events, ev)
			mu.Unlock()
		},
	})
	reg.SetSchoolConfigResolver(func(_ context.Context, schoolID string) (*ai.SchoolAIConfig, error) {
		if schoolID == "school-v1" {
			return &ai.SchoolAIConfig{
				Provider: ai.ProviderOpenAI,
				APIKey:   "sk-school-vision-ocr",
				BaseURL:  srv.URL,
				Model:    "gpt-4o",
			}, nil
		}
		return nil, nil
	})

	svc := NewAIService(reg, nil, nil, nil, nil)
	svc.getDocDetailFn = func(_ context.Context, _ *auth.AuthUser, docID string) (map[string]any, error) {
		return map[string]any{"document": repository.TextbookDocumentItem{ID: docID, SchoolID: "school-v1", UploaderID: "tch-7"}}, nil
	}
	svc.saveOCRPageFn = func(_ context.Context, _ string, _ *string, _ int, _ string) error {
		return nil
	}

	student := &auth.AuthUser{ID: "stu-42", SchoolID: "school-v1", Role: "student"}
	photoRes, err := svc.RecognizeMistakePhoto(context.Background(), student, ai.RecognizeMistakePhotoInput{
		ImageDataURL: samplePNG,
	})
	if err != nil || !photoRes.Recognized || photoRes.Draft == nil {
		t.Fatalf("expected RecognizeMistakePhoto success via school vision config, got res=%+v err=%v", photoRes, err)
	}

	teacher := &auth.AuthUser{ID: "tch-7", SchoolID: "school-v1", Role: "teacher"}
	if _, err := svc.SubmitDocumentOCRPage(context.Background(), teacher, "doc-1", SubmitOCRPageInput{
		PageNumber:   1,
		ImageDataURL: samplePNG,
	}); err != nil {
		t.Fatalf("expected SubmitDocumentOCRPage success via school vision config, got err=%v", err)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(events) != 2 {
		t.Fatalf("expected 2 usage events, got %d", len(events))
	}
	if events[0].Endpoint != "student.mistake_photo" || events[0].SchoolID != "school-v1" || events[0].UserID != "stu-42" || events[0].Role != "student" || events[0].KeySource != ai.KeySourceBYOK {
		t.Fatalf("unexpected mistake_photo usage event: %+v", events[0])
	}
	if events[1].Endpoint != "document.ocr_page" || events[1].SchoolID != "school-v1" || events[1].UserID != "tch-7" || events[1].Role != "teacher" || events[1].KeySource != ai.KeySourceBYOK {
		t.Fatalf("unexpected document.ocr_page usage event: %+v", events[1])
	}
}

type slowMemAIMeteringStore struct {
	*memAIMeteringStore
	delay   time.Duration
	countMu sync.Mutex
	count   int
}

func (s *slowMemAIMeteringStore) RecordUsageEvent(ctx context.Context, ev ai.UsageEvent) error {
	if s.delay > 0 {
		time.Sleep(s.delay)
	}
	if err := s.memAIMeteringStore.RecordUsageEvent(ctx, ev); err != nil {
		return err
	}
	s.countMu.Lock()
	s.count++
	s.countMu.Unlock()
	return nil
}

func (s *slowMemAIMeteringStore) recordedCount() int {
	s.countMu.Lock()
	defer s.countMu.Unlock()
	return s.count
}

func TestAIMeteringService_FlushAndShutdown(t *testing.T) {
	store := &slowMemAIMeteringStore{
		memAIMeteringStore: newMemAIMeteringStore(),
		delay:              15 * time.Millisecond,
	}
	svc := NewAIMeteringService(store)
	hook := svc.UsageHook()

	for range 4 {
		hook(context.Background(), ai.UsageEvent{
			SchoolID:    "sch_flush_test",
			UserID:      "usr_1",
			Role:        "student",
			Endpoint:    "ai.chat",
			Provider:    ai.ProviderMock,
			KeySource:   ai.KeySourcePlatform,
			TotalTokens: 10,
		})
	}

	flushCtx, flushCancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer flushCancel()
	if err := svc.Flush(flushCtx); err != nil {
		t.Fatalf("Flush failed: %v", err)
	}
	if got := store.recordedCount(); got != 4 {
		t.Fatalf("expected 4 persisted usage events after Flush, got %d", got)
	}

	shutCtx, shutCancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer shutCancel()
	if err := svc.Shutdown(shutCtx); err != nil {
		t.Fatalf("Shutdown failed: %v", err)
	}

	// Flush after Shutdown must return immediately without blocking.
	postCtx, postCancel := context.WithTimeout(context.Background(), time.Second)
	defer postCancel()
	if err := svc.Flush(postCtx); err != nil {
		t.Fatalf("Flush after Shutdown failed: %v", err)
	}
}

type failingMeteringStore struct {
	*memAIMeteringStore
}

func (f *failingMeteringStore) RecordUsageEvent(_ context.Context, _ ai.UsageEvent) error {
	return errors.New("metering db write failed")
}

func TestAIMeteringService_PersistFailurePropagatesRequestID(t *testing.T) {
	prevLogger := slog.Default()
	t.Cleanup(func() { slog.SetDefault(prevLogger) })

	logBuf := &lockedBuffer{}
	observability.InitLogger("production", "warn", logBuf)

	store := &failingMeteringStore{memAIMeteringStore: newMemAIMeteringStore()}
	svc := NewAIMeteringService(store)
	t.Cleanup(func() { _ = svc.Shutdown(context.Background()) })

	ctx := observability.WithRequestID(context.Background(), "req-ai-metering-trace-001")
	svc.UsageHook()(ctx, ai.UsageEvent{
		SchoolID:    "sch_trace",
		Endpoint:    "ai.chat",
		Provider:    ai.ProviderMock,
		KeySource:   ai.KeySourcePlatform,
		TotalTokens: 42,
	})

	flushCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := svc.Flush(flushCtx); err != nil {
		t.Fatalf("Flush failed: %v", err)
	}

	line := strings.TrimSpace(logBuf.String())
	if !strings.Contains(line, "ai_metering_persist_failed") {
		t.Fatalf("expected ai_metering_persist_failed warn log, got: %s", line)
	}
	var parsed map[string]any
	if err := json.Unmarshal([]byte(line), &parsed); err != nil {
		t.Fatalf("invalid JSON log line: %v (raw=%s)", err, line)
	}
	if parsed["request_id"] != "req-ai-metering-trace-001" || parsed["trace_id"] != "req-ai-metering-trace-001" {
		t.Fatalf("expected request_id/trace_id propagated in metering warn log, got %+v", parsed)
	}
}
