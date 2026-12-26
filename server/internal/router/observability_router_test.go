package router

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type okDBHealth struct{}

func (okDBHealth) CheckHealth(_ context.Context) error { return nil }

func TestRouterHealthRequestIDAndCORSHeaders(t *testing.T) {
	cfg := config.Load()
	cfg.AppEnv = "production"
	cfg.CORSAllowOrigins = []string{"https://eduos.297782.xyz"}

	var obsSvc *service.ObservabilityService
	engine := New(Dependencies{
		Config:   cfg,
		DBHealth: okDBHealth{},
		OnObservabilityReady: func(s *service.ObservabilityService) {
			obsSvc = s
		},
	})
	t.Cleanup(func() {
		if obsSvc != nil {
			_ = obsSvc.Shutdown(context.Background())
		}
	})

	// 1. GET /api/health always returns X-Request-ID
	req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	req.Header.Set("Origin", "https://eduos.297782.xyz")
	w := httptest.NewRecorder()
	engine.ServeHTTP(w, req)

	reqID := w.Header().Get("X-Request-ID")
	if reqID == "" {
		t.Fatalf("expected X-Request-ID header on GET /api/health")
	}
	allowHeaders := w.Header().Get("Access-Control-Allow-Headers")
	if !strings.Contains(allowHeaders, "X-Request-ID") {
		t.Fatalf("expected Access-Control-Allow-Headers to contain X-Request-ID, got %q", allowHeaders)
	}
	exposeHeaders := w.Header().Get("Access-Control-Expose-Headers")
	if !strings.Contains(exposeHeaders, "X-Request-ID") {
		t.Fatalf("expected Access-Control-Expose-Headers to contain X-Request-ID, got %q", exposeHeaders)
	}

	// 2. Upstream valid X-Request-ID is echoed verbatim and health JSON exposes releaseVersion
	prevBuildVer := observability.BuildVersion
	observability.BuildVersion = "a1b2c3d4e5f6"
	t.Cleanup(func() { observability.BuildVersion = prevBuildVer })

	req2 := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	req2.Header.Set("X-Request-ID", "nginx-req-20261225")
	w2 := httptest.NewRecorder()
	engine.ServeHTTP(w2, req2)
	if got := w2.Header().Get("X-Request-ID"); got != "nginx-req-20261225" {
		t.Fatalf("expected upstream X-Request-ID echoed, got %q", got)
	}
	var healthResp HealthResponse
	if err := json.Unmarshal(w2.Body.Bytes(), &healthResp); err != nil {
		t.Fatalf("unmarshal /api/health response: %v", err)
	}
	if healthResp.ReleaseVersion != "a1b2c3d4e5f6" {
		t.Fatalf("expected health releaseVersion=a1b2c3d4e5f6, got %q", healthResp.ReleaseVersion)
	}
}

func TestRouterServerErrorObserverNilContextNoPanic(t *testing.T) {
	obsSvc := service.NewObservabilityService(nil, service.ObservabilityOptions{})
	t.Cleanup(func() { _ = obsSvc.Shutdown(context.Background()) })

	observer := newServerErrorObserver(obsSvc)
	ev := apierror.ServerErrorEvent{
		RequestID: "req-nil-ctx-001",
		Method:    http.MethodPost,
		Route:     "/api/test",
		Status:    http.StatusInternalServerError,
		Code:      "INTERNAL_ERROR",
		Message:   "boom",
	}

	// Must not panic when *gin.Context is nil
	observer(nil, ev)

	// Must not panic when *gin.Context is non-nil but c.Request is nil
	observer(&gin.Context{Request: nil}, ev)
}
