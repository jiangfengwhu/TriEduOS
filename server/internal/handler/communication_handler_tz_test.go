package handler

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestExtractParentTimezoneContext(t *testing.T) {
	gin.SetMode(gin.TestMode)

	t.Run("优先读取 query 中的 tz、clientDate 与 tzOffset", func(t *testing.T) {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest(
			http.MethodGet,
			"/api/parent/feed?tz=America/Los_Angeles&clientDate=2026-12-26&tzOffset=480",
			nil,
		)

		got := extractParentTimezoneContext(c)
		if got.Timezone != "America/Los_Angeles" {
			t.Fatalf("expected tz=America/Los_Angeles, got %q", got.Timezone)
		}
		if got.ClientDate != "2026-12-26" {
			t.Fatalf("expected clientDate=2026-12-26, got %q", got.ClientDate)
		}
		if got.TzOffset == nil || *got.TzOffset != 480 {
			t.Fatalf("expected tzOffset=480, got %v", got.TzOffset)
		}
	})

	t.Run("query 缺失时回退读取 Header", func(t *testing.T) {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		req := httptest.NewRequest(http.MethodGet, "/api/parent/children/stu_1/hub", nil)
		req.Header.Set("X-Timezone", "Asia/Shanghai")
		req.Header.Set("X-Client-Date", "2026-12-27")
		req.Header.Set("X-Timezone-Offset", "-480")
		c.Request = req

		got := extractParentTimezoneContext(c)
		if got.Timezone != "Asia/Shanghai" || got.ClientDate != "2026-12-27" || got.TzOffset == nil || *got.TzOffset != -480 {
			t.Fatalf("unexpected header fallback result: %+v", got)
		}
	})

	t.Run("无参数或非法 tzOffset 时安全返回空值以向后兼容", func(t *testing.T) {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest(http.MethodGet, "/api/parent/feed?tzOffset=invalid", nil)

		got := extractParentTimezoneContext(c)
		if got.Timezone != "" || got.ClientDate != "" || got.TzOffset != nil {
			t.Fatalf("expected empty context on missing/invalid params, got %+v", got)
		}
	})
}
