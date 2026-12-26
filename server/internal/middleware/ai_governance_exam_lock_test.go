package middleware

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func TestAIGovernor_ExamLockCheckerBlocksStudentOnly(t *testing.T) {
	gin.SetMode(gin.TestMode)

	var locked atomic.Bool
	locked.Store(true)
	var checkerCalls atomic.Int32

	authenticator := newGovTestAuth()
	gov := NewAIGovernor(AIGovernanceConfig{
		DefaultUserRPM:      1,
		DefaultSchoolRPM:    20,
		DefaultUserConcurr:  4,
		DefaultSchoolConcur: 20,
		RPMWindow:           time.Minute,
		ExamLockChecker: func(_ context.Context, user *auth.AuthUser) error {
			checkerCalls.Add(1)
			if locked.Load() && user != nil && user.Role == "student" {
				return apierror.Forbidden("EXAM_IN_PROGRESS_AI_LOCKED", "限时测验进行中，AI 助手已锁定。")
			}
			return nil
		},
	})

	var syncHandlerCalls atomic.Int32
	var asyncHandlerCalls atomic.Int32

	r := gin.New()
	r.POST("/api/student/practice/:sessionId/submit", authenticator.RequireAuth(), gov.Middleware("student.practice.submit"), func(c *gin.Context) {
		syncHandlerCalls.Add(1)
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})
	r.POST("/api/agent/sessions/:sessionId/actions/invoke", authenticator.RequireAuth(), gov.MiddlewareAsync("agent.action.invoke"), func(c *gin.Context) {
		asyncHandlerCalls.Add(1)
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})
	r.POST("/api/public/ai-probe", gov.Middleware("public.probe"), func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	doReq := func(path, authHeader string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, path, bytes.NewBufferString(`{"answer":"x=1"}`))
		req.Header.Set("Content-Type", "application/json")
		if authHeader != "" {
			req.Header.Set("Authorization", authHeader)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}

	// 1. Locked student blocked on Middleware with 403 EXAM_IN_PROGRESS_AI_LOCKED
	wSync := doReq("/api/student/practice/ps_1/submit", "Bearer tok:stu_1:sch_1:student")
	if wSync.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for locked student on Middleware, got %d body=%s", wSync.Code, wSync.Body.String())
	}
	if !strings.Contains(wSync.Body.String(), "EXAM_IN_PROGRESS_AI_LOCKED") {
		t.Fatalf("expected EXAM_IN_PROGRESS_AI_LOCKED in response body, got %s", wSync.Body.String())
	}
	if syncHandlerCalls.Load() != 0 {
		t.Fatalf("expected downstream sync handler not to execute when locked")
	}

	// 2. Locked student blocked on MiddlewareAsync with 403 EXAM_IN_PROGRESS_AI_LOCKED
	wAsync := doReq("/api/agent/sessions/sess_1/actions/invoke", "Bearer tok:stu_1:sch_1:student")
	if wAsync.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for locked student on MiddlewareAsync, got %d body=%s", wAsync.Code, wAsync.Body.String())
	}
	if !strings.Contains(wAsync.Body.String(), "EXAM_IN_PROGRESS_AI_LOCKED") {
		t.Fatalf("expected EXAM_IN_PROGRESS_AI_LOCKED in async response body, got %s", wAsync.Body.String())
	}
	if asyncHandlerCalls.Load() != 0 {
		t.Fatalf("expected downstream async handler not to execute when locked")
	}

	// 3. Unlock student: blocked requests must not have consumed the RPM quota (DefaultUserRPM=1)
	locked.Store(false)
	wUnlocked := doReq("/api/student/practice/ps_1/submit", "Bearer tok:stu_1:sch_1:student")
	if wUnlocked.Code != http.StatusOK {
		t.Fatalf("expected 200 after student unlocks (blocked requests should not burn RPM), got %d body=%s", wUnlocked.Code, wUnlocked.Body.String())
	}
	if syncHandlerCalls.Load() != 1 {
		t.Fatalf("expected sync handler to execute once after unlock, got %d", syncHandlerCalls.Load())
	}

	// 4. Non-student roles (teacher, parent, admin) and anonymous requests must bypass ExamLockChecker
	locked.Store(true)
	callsBeforeNonStudent := checkerCalls.Load()

	for _, role := range []string{"teacher", "parent", "admin"} {
		w := doReq("/api/agent/sessions/sess_1/actions/invoke", "Bearer tok:u_"+role+":sch_1:"+role)
		if w.Code != http.StatusOK {
			t.Fatalf("expected 200 for %s even while student exam lock is active, got %d body=%s", role, w.Code, w.Body.String())
		}
	}
	wAnon := doReq("/api/public/ai-probe", "")
	if wAnon.Code != http.StatusOK {
		t.Fatalf("expected 200 for anonymous route, got %d body=%s", wAnon.Code, wAnon.Body.String())
	}
	if checkerCalls.Load() != callsBeforeNonStudent {
		t.Fatalf("expected ExamLockChecker not to be called for non-student/anonymous requests, delta=%d", checkerCalls.Load()-callsBeforeNonStudent)
	}
}
