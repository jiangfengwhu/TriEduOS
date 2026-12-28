package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type paperScanTestSessionStore struct {
	users map[string]*auth.AuthUser
}

func (s *paperScanTestSessionStore) ResolveSession(_ context.Context, rawToken string) (*auth.AuthUser, error) {
	if u, ok := s.users[rawToken]; ok {
		return u, nil
	}
	return nil, nil
}

type paperScanTestQuotaProvider struct {
	policy      *repository.AIQuotaPolicy
	dailyTokens int64
}

func (p *paperScanTestQuotaProvider) GetEffectiveQuotaPolicy(_ context.Context, schoolID, _ string) (*repository.AIQuotaPolicy, error) {
	if p.policy == nil {
		return nil, nil
	}
	cp := *p.policy
	cp.SchoolID = schoolID
	return &cp, nil
}

func (p *paperScanTestQuotaProvider) GetDailyPlatformTokens(_ context.Context, _, _ string, _ time.Time) (int64, error) {
	return p.dailyTokens, nil
}

type stubPaperScanBatchCreator struct {
	mu           sync.Mutex
	calls        int
	lastMeta     ai.CallMeta
	lastForceMck bool
	fn           func(ctx context.Context, user *auth.AuthUser, assignmentID string, in service.CreatePaperScanBatchInput, releaseGovSlot func()) (*service.PaperScanBatchDetail, error)
}

func (s *stubPaperScanBatchCreator) CreatePaperScanBatchWithGovRelease(
	ctx context.Context,
	user *auth.AuthUser,
	assignmentID string,
	in service.CreatePaperScanBatchInput,
	releaseGovSlot func(),
) (*service.PaperScanBatchDetail, error) {
	s.mu.Lock()
	s.calls++
	s.lastMeta = ai.CallMetaFromContext(ctx)
	s.lastForceMck = ai.IsForceMock(ctx)
	fn := s.fn
	s.mu.Unlock()
	if fn != nil {
		return fn(ctx, user, assignmentID, in, releaseGovSlot)
	}
	if releaseGovSlot != nil {
		releaseGovSlot()
	}
	return &service.PaperScanBatchDetail{
		Batch: repository.PaperScanBatchRecord{ID: "psb_test", Status: "draft", OCRMode: "fallback_manual"},
	}, nil
}

func TestPaperScanWorksheetHandler_AsyncGovernanceMiddleware(t *testing.T) {
	gin.SetMode(gin.TestMode)

	teacher := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_01", Role: "teacher"}
	demoTeacher := &auth.AuthUser{ID: "usr_demo", SchoolID: "sch_01", Role: "teacher", IsDemo: true}
	sessionStore := &paperScanTestSessionStore{
		users: map[string]*auth.AuthUser{
			"teacher-token": teacher,
			"demo-token":    demoTeacher,
		},
	}
	authenticator := auth.NewAuthenticator("trieduos_session", sessionStore)

	t.Run("daily quota exhausted returns 429 AI_DAILY_QUOTA_EXCEEDED without invoking service", func(t *testing.T) {
		gov := middleware.NewAIGovernor(middleware.AIGovernanceConfig{
			QuotaProvider: &paperScanTestQuotaProvider{
				policy: &repository.AIQuotaPolicy{
					Role:            "*",
					DailyTokenLimit: 100,
					RPMLimit:        50,
					MaxConcurrent:   2,
					Enabled:         true,
				},
				dailyTokens: 500,
			},
		})
		stub := &stubPaperScanBatchCreator{}
		h := NewPaperScanWorksheetHandler(nil, nil, authenticator, false)
		h.paperScanCreator = stub
		h.SetGovernor(gov)

		engine := gin.New()
		h.RegisterRoutes(engine.Group("/api"))

		req := httptest.NewRequest(http.MethodPost, "/api/assignments/asg_01/paper-scans", strings.NewReader(`{"files":[{"fileKey":"schools/sch_01/p1.jpg","filename":"p1.jpg","contentType":"image/jpeg"}]}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer teacher-token")
		w := httptest.NewRecorder()
		engine.ServeHTTP(w, req)

		if w.Code != http.StatusTooManyRequests || !strings.Contains(w.Body.String(), "AI_DAILY_QUOTA_EXCEEDED") {
			t.Fatalf("expected 429 AI_DAILY_QUOTA_EXCEEDED, got status=%d body=%s", w.Code, w.Body.String())
		}
		if stub.calls != 0 {
			t.Fatalf("expected 0 service calls when quota exhausted, got %d", stub.calls)
		}
	})

	t.Run("async concurrency slot is held across background job and released without leaks on completion or error", func(t *testing.T) {
		gov := middleware.NewAIGovernor(middleware.AIGovernanceConfig{
			DefaultUserRPM:      100,
			DefaultSchoolRPM:    100,
			DefaultUserConcurr:  1,
			DefaultSchoolConcur: 1,
		})

		finishBg := make(chan struct{})
		bgDone := make(chan struct{})
		var bgStarted atomic.Bool

		stub := &stubPaperScanBatchCreator{}
		stub.fn = func(_ context.Context, _ *auth.AuthUser, _ string, _ service.CreatePaperScanBatchInput, releaseGovSlot func()) (*service.PaperScanBatchDetail, error) {
			if bgStarted.CompareAndSwap(false, true) {
				go func() {
					defer close(bgDone)
					defer func() {
						if releaseGovSlot != nil {
							releaseGovSlot()
						}
					}()
					<-finishBg
				}()
				return &service.PaperScanBatchDetail{
					Batch: repository.PaperScanBatchRecord{ID: "psb_async_1", Status: "processing", OCRMode: "vision"},
				}, nil
			}
			if releaseGovSlot != nil {
				releaseGovSlot()
			}
			return &service.PaperScanBatchDetail{
				Batch: repository.PaperScanBatchRecord{ID: "psb_sync_2", Status: "draft", OCRMode: "fallback_manual"},
			}, nil
		}

		h := NewPaperScanWorksheetHandler(nil, nil, authenticator, false)
		h.paperScanCreator = stub
		h.SetGovernor(gov)

		engine := gin.New()
		h.RegisterRoutes(engine.Group("/api"))

		postScan := func(body string) *httptest.ResponseRecorder {
			req := httptest.NewRequest(http.MethodPost, "/api/assignments/asg_01/paper-scans", strings.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Authorization", "Bearer teacher-token")
			w := httptest.NewRecorder()
			engine.ServeHTTP(w, req)
			return w
		}

		validBody := `{"files":[{"fileKey":"schools/sch_01/p1.jpg","filename":"p1.jpg","contentType":"image/jpeg"}]}`

		// 1. First request returns 201 immediately while holding the async governance slot.
		w1 := postScan(validBody)
		if w1.Code != http.StatusCreated {
			t.Fatalf("first request expected 201, got %d %s", w1.Code, w1.Body.String())
		}
		stub.mu.Lock()
		meta := stub.lastMeta
		stub.mu.Unlock()
		if meta.SchoolID != "sch_01" || meta.UserID != "usr_t1" || meta.Role != "teacher" || meta.Endpoint != "teacher.paper_scan.batch" {
			t.Fatalf("unexpected CallMeta injected by MiddlewareAsync: %+v", meta)
		}

		// 2. Second concurrent request is blocked with 429 because the first async job still holds the slot.
		w2 := postScan(validBody)
		if w2.Code != http.StatusTooManyRequests {
			t.Fatalf("expected second concurrent request to be rejected with 429 while async job holds slot, got %d %s", w2.Code, w2.Body.String())
		}

		// 3. Release the first async job's slot; third request must now succeed.
		close(finishBg)
		<-bgDone

		w3 := postScan(validBody)
		if w3.Code != http.StatusCreated {
			t.Fatalf("third request after slot release expected 201, got %d %s", w3.Code, w3.Body.String())
		}

		// 4. Invalid JSON fails before TakeAIGovernorRelease -> MiddlewareAsync defer releases slot automatically.
		wBadJSON := postScan(`{bad json`)
		if wBadJSON.Code != http.StatusBadRequest {
			t.Fatalf("invalid JSON expected 400, got %d %s", wBadJSON.Code, wBadJSON.Body.String())
		}
		wAfterBadJSON := postScan(validBody)
		if wAfterBadJSON.Code != http.StatusCreated {
			t.Fatalf("request after invalid JSON expected 201 (no slot leak), got %d %s", wAfterBadJSON.Code, wAfterBadJSON.Body.String())
		}

		// 5. Service returning an error after taking slot must release it cleanly.
		stub.mu.Lock()
		stub.fn = func(_ context.Context, _ *auth.AuthUser, _ string, _ service.CreatePaperScanBatchInput, releaseGovSlot func()) (*service.PaperScanBatchDetail, error) {
			if releaseGovSlot != nil {
				releaseGovSlot()
			}
			return nil, apierror.BadRequest("VALIDATION_ERROR", "simulated error")
		}
		stub.mu.Unlock()
		wErr := postScan(validBody)
		if wErr.Code != http.StatusBadRequest {
			t.Fatalf("service error expected 400, got %d %s", wErr.Code, wErr.Body.String())
		}

		stub.mu.Lock()
		stub.fn = nil
		stub.mu.Unlock()
		wAfterErr := postScan(validBody)
		if wAfterErr.Code != http.StatusCreated {
			t.Fatalf("request after service error expected 201 (no slot leak), got %d %s", wAfterErr.Code, wAfterErr.Body.String())
		}
	})

	t.Run("demo user receives ForceMock flag from MiddlewareAsync", func(t *testing.T) {
		gov := middleware.NewAIGovernor(middleware.AIGovernanceConfig{
			DemoForceMock: true,
		})
		stub := &stubPaperScanBatchCreator{}
		h := NewPaperScanWorksheetHandler(nil, nil, authenticator, false)
		h.paperScanCreator = stub
		h.SetGovernor(gov)

		engine := gin.New()
		h.RegisterRoutes(engine.Group("/api"))

		req := httptest.NewRequest(http.MethodPost, "/api/assignments/asg_01/paper-scans", strings.NewReader(`{"files":[{"fileKey":"schools/sch_01/demo.jpg","filename":"demo.jpg","contentType":"image/jpeg"}]}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer demo-token")
		w := httptest.NewRecorder()
		engine.ServeHTTP(w, req)

		if w.Code != http.StatusCreated {
			t.Fatalf("demo request expected 201, got %d %s", w.Code, w.Body.String())
		}
		stub.mu.Lock()
		gotForceMock := stub.lastForceMck
		gotMeta := stub.lastMeta
		stub.mu.Unlock()
		if !gotForceMock || !gotMeta.IsDemo || gotMeta.Endpoint != "teacher.paper_scan.batch" {
			t.Fatalf("expected ForceMock=true and IsDemo=true for demo user, got forceMock=%v meta=%+v", gotForceMock, gotMeta)
		}
	})
}
