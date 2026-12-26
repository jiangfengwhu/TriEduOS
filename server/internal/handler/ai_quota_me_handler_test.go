package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type quotaMeStubStore struct {
	*memAIMeteringStore
	policyErr   error
	dailyErr    error
	roleTokens  map[string]int64 // key: schoolID + ":" + role
}

func newQuotaMeStubStore() *quotaMeStubStore {
	return &quotaMeStubStore{
		memAIMeteringStore: newMemAIMeteringStore(),
		roleTokens:         make(map[string]int64),
	}
}

func (s *quotaMeStubStore) GetEffectiveQuotaPolicy(ctx context.Context, schoolID, role string) (*repository.AIQuotaPolicy, error) {
	if s.policyErr != nil {
		return nil, s.policyErr
	}
	return s.memAIMeteringStore.GetEffectiveQuotaPolicy(ctx, schoolID, role)
}

func (s *quotaMeStubStore) GetDailyPlatformTokens(ctx context.Context, schoolID, role string, date time.Time) (int64, error) {
	if s.dailyErr != nil {
		return 0, s.dailyErr
	}
	if v, ok := s.roleTokens[schoolID+":"+role]; ok {
		return v, nil
	}
	return s.memAIMeteringStore.GetDailyPlatformTokens(ctx, schoolID, role, date)
}

func setupAIQuotaMeRouter(t *testing.T, store repository.AIMeteringStore, fixedNow time.Time) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)

	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	aiSvc := service.NewAIService(reg, nil, nil, nil, nil)
	authenticator := auth.NewAuthenticator("unit-test-secret-key-32bytes-ok!!", auth.DefaultSessionCookieName, &multiSchoolStubSessionStore{})
	h := NewAIHandler(aiSvc, authenticator, false)
	h.SetMeteringStore(store)
	h.now = func() time.Time { return fixedNow }

	r := gin.New()
	api := r.Group("/api")
	h.RegisterRoutes(api)
	return r
}

func TestAIQuotaMeRoleAuth(t *testing.T) {
	fixedNow := time.Date(2026, 6, 15, 10, 30, 0, 0, time.UTC)
	store := newQuotaMeStubStore()
	r := setupAIQuotaMeRouter(t, store, fixedNow)

	// Unauthenticated -> 401
	reqUnauth := httptest.NewRequest(http.MethodGet, "/api/ai/quota/me", nil)
	wUnauth := httptest.NewRecorder()
	r.ServeHTTP(wUnauth, reqUnauth)
	if wUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated request, got %d", wUnauth.Code)
	}

	// All 4 allowed roles -> 200
	for _, role := range []string{"teacher", "student", "parent", "admin"} {
		req := httptest.NewRequest(http.MethodGet, "/api/ai/quota/me", nil)
		req.Header.Set("Authorization", msBearer("usr_"+role, "sch_a", role))
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("expected 200 for role %q, got %d body=%s", role, w.Code, w.Body.String())
		}
		var resp MyAIQuotaResponse
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatalf("decode response for role %q failed: %v", role, err)
		}
		if resp.Role != role {
			t.Fatalf("expected role=%q, got %q", role, resp.Role)
		}
		if resp.ResetAt != "2026-06-16T00:00:00Z" {
			t.Fatalf("expected resetAt=2026-06-16T00:00:00Z, got %q", resp.ResetAt)
		}
		// Never leak schoolId in response payload
		if strings.Contains(w.Body.String(), "sch_a") {
			t.Fatalf("response must not leak schoolId, got body=%s", w.Body.String())
		}
	}
}

func TestAIQuotaMeEffectivePolicyUnlimitedAndExceeded(t *testing.T) {
	fixedNow := time.Date(2026, 6, 15, 18, 0, 0, 0, time.UTC)
	store := newQuotaMeStubStore()

	// School A: wildcard policy (100,000), student specific policy (10,000), teacher unlimited policy (0)
	_, _ = store.UpsertQuotaPolicy(context.Background(), repository.UpsertAIQuotaPolicyInput{
		SchoolID: "sch_a", Role: "*", DailyTokenLimit: 100000, RPMLimit: 40, MaxConcurrent: 6, Enabled: true, UpdatedBy: "adm_a",
	})
	_, _ = store.UpsertQuotaPolicy(context.Background(), repository.UpsertAIQuotaPolicyInput{
		SchoolID: "sch_a", Role: "student", DailyTokenLimit: 10000, RPMLimit: 15, MaxConcurrent: 2, Enabled: true, UpdatedBy: "adm_a",
	})
	_, _ = store.UpsertQuotaPolicy(context.Background(), repository.UpsertAIQuotaPolicyInput{
		SchoolID: "sch_a", Role: "teacher", DailyTokenLimit: 0, RPMLimit: 60, MaxConcurrent: 8, Enabled: true, UpdatedBy: "adm_a",
	})

	// School B usage should never leak into School A
	store.roleTokens["sch_b:*"] = 999999
	store.roleTokens["sch_a:*"] = 25000
	store.roleTokens["sch_a:student"] = 12000 // exceeded!
	store.roleTokens["sch_a:teacher"] = 4500

	r := setupAIQuotaMeRouter(t, store, fixedNow)

	// 1. Parent inherits wildcard "*" policy (100,000 limit, 25,000 used, 75,000 remaining)
	reqParent := httptest.NewRequest(http.MethodGet, "/api/ai/quota/me", nil)
	reqParent.Header.Set("Authorization", msBearer("p1", "sch_a", "parent"))
	wParent := httptest.NewRecorder()
	r.ServeHTTP(wParent, reqParent)
	if wParent.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", wParent.Code)
	}
	var parentResp MyAIQuotaResponse
	if err := json.Unmarshal(wParent.Body.Bytes(), &parentResp); err != nil {
		t.Fatalf("decode parent response failed: %v", err)
	}
	if parentResp.PolicyRole != "*" || parentResp.Unlimited || parentResp.Exceeded {
		t.Fatalf("unexpected parent policy flags: %+v", parentResp)
	}
	if parentResp.DailyTokenLimit != 100000 || parentResp.TodayPlatformTokens != 25000 {
		t.Fatalf("unexpected parent token numbers: %+v", parentResp)
	}
	if parentResp.RemainingTokens == nil || *parentResp.RemainingTokens != 75000 {
		t.Fatalf("expected remainingTokens=75000, got %+v", parentResp.RemainingTokens)
	}
	if parentResp.RPMLimit != 40 || parentResp.MaxConcurrent != 6 {
		t.Fatalf("expected rpm=40 maxConcurrent=6, got %+v", parentResp)
	}

	// 2. Student has specific policy and has exceeded (12,000 >= 10,000 -> remaining=0, exceeded=true)
	reqStudent := httptest.NewRequest(http.MethodGet, "/api/ai/quota/me", nil)
	reqStudent.Header.Set("Authorization", msBearer("s1", "sch_a", "student"))
	wStudent := httptest.NewRecorder()
	r.ServeHTTP(wStudent, reqStudent)
	var studentResp MyAIQuotaResponse
	if err := json.Unmarshal(wStudent.Body.Bytes(), &studentResp); err != nil {
		t.Fatalf("decode student response failed: %v", err)
	}
	if studentResp.PolicyRole != "student" || studentResp.Unlimited || !studentResp.Exceeded {
		t.Fatalf("expected student exceeded=true, got %+v", studentResp)
	}
	if studentResp.RemainingTokens == nil || *studentResp.RemainingTokens != 0 {
		t.Fatalf("expected remainingTokens=0 when exceeded, got %+v", studentResp.RemainingTokens)
	}

	// 3. Teacher has dailyTokenLimit=0 -> unlimited=true, remainingTokens=nil, exceeded=false
	reqTeacher := httptest.NewRequest(http.MethodGet, "/api/ai/quota/me", nil)
	reqTeacher.Header.Set("Authorization", msBearer("t1", "sch_a", "teacher"))
	wTeacher := httptest.NewRecorder()
	r.ServeHTTP(wTeacher, reqTeacher)
	var teacherResp MyAIQuotaResponse
	if err := json.Unmarshal(wTeacher.Body.Bytes(), &teacherResp); err != nil {
		t.Fatalf("decode teacher response failed: %v", err)
	}
	if !teacherResp.Unlimited || teacherResp.Exceeded || teacherResp.RemainingTokens != nil {
		t.Fatalf("expected teacher unlimited=true remainingTokens=nil, got %+v", teacherResp)
	}
	if teacherResp.TodayPlatformTokens != 4500 || teacherResp.RPMLimit != 60 {
		t.Fatalf("expected teacher usage=4500 rpm=60, got %+v", teacherResp)
	}
}

func TestAIQuotaMeGracefulDegradation(t *testing.T) {
	fixedNow := time.Date(2026, 6, 15, 23, 59, 0, 0, time.UTC)

	t.Run("missing schoolId degrades gracefully", func(t *testing.T) {
		store := newQuotaMeStubStore()
		r := setupAIQuotaMeRouter(t, store, fixedNow)
		req := httptest.NewRequest(http.MethodGet, "/api/ai/quota/me", nil)
		req.Header.Set("Authorization", msBearer("t_noschool", "", "teacher"))
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("expected 200 on missing schoolId, got %d", w.Code)
		}
		var resp MyAIQuotaResponse
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatalf("decode failed: %v", err)
		}
		if !resp.Degraded || !resp.Unlimited || resp.ResetAt != "2026-06-16T00:00:00Z" {
			t.Fatalf("expected degraded unlimited response, got %+v", resp)
		}
	})

	t.Run("nil metering store degrades gracefully", func(t *testing.T) {
		r := setupAIQuotaMeRouter(t, nil, fixedNow)
		req := httptest.NewRequest(http.MethodGet, "/api/ai/quota/me", nil)
		req.Header.Set("Authorization", msBearer("t1", "sch_a", "teacher"))
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("expected 200 on nil store, got %d", w.Code)
		}
		var resp MyAIQuotaResponse
		_ = json.Unmarshal(w.Body.Bytes(), &resp)
		if !resp.Degraded || !resp.Unlimited {
			t.Fatalf("expected degraded unlimited response, got %+v", resp)
		}
	})

	t.Run("policy lookup error degrades gracefully", func(t *testing.T) {
		store := newQuotaMeStubStore()
		store.policyErr = errors.New("db connection timeout")
		r := setupAIQuotaMeRouter(t, store, fixedNow)
		req := httptest.NewRequest(http.MethodGet, "/api/ai/quota/me", nil)
		req.Header.Set("Authorization", msBearer("s1", "sch_a", "student"))
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("expected 200 on policy error, got %d", w.Code)
		}
		var resp MyAIQuotaResponse
		_ = json.Unmarshal(w.Body.Bytes(), &resp)
		if !resp.Degraded || !resp.Unlimited {
			t.Fatalf("expected degraded unlimited response, got %+v", resp)
		}
	})

	t.Run("daily usage lookup error degrades gracefully", func(t *testing.T) {
		store := newQuotaMeStubStore()
		store.dailyErr = errors.New("daily usage query failed")
		r := setupAIQuotaMeRouter(t, store, fixedNow)
		req := httptest.NewRequest(http.MethodGet, "/api/ai/quota/me", nil)
		req.Header.Set("Authorization", msBearer("s1", "sch_a", "student"))
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("expected 200 on daily usage error, got %d", w.Code)
		}
		var resp MyAIQuotaResponse
		_ = json.Unmarshal(w.Body.Bytes(), &resp)
		if !resp.Degraded || !resp.Unlimited {
			t.Fatalf("expected degraded unlimited response, got %+v", resp)
		}
	})
}
