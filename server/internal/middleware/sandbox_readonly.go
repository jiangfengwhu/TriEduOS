package middleware

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

// SandboxReadOnlyMiddleware strictly blocks all mutating HTTP requests and AI quota-consuming
// write endpoints for read-only sandbox tour sessions (user.IsSandbox == true).
// Only safe read methods (GET, HEAD, OPTIONS) and explicit sandbox session lifecycle /
// authentication upgrade endpoints (/api/auth/logout, /api/auth/sandbox-tour, /api/auth/login,
// /api/auth/register, /api/auth/accounts/switch, /api/auth/demo) are permitted.
func SandboxReadOnlyMiddleware(authenticator *auth.Authenticator) gin.HandlerFunc {
	return func(c *gin.Context) {
		if c == nil || c.Request == nil {
			c.Next()
			return
		}
		switch c.Request.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
			c.Next()
			return
		}

		switch c.Request.URL.Path {
		case "/api/auth/logout",
			"/api/auth/sandbox-tour",
			"/api/auth/login",
			"/api/auth/register",
			"/api/auth/accounts/switch",
			"/api/auth/demo":
			c.Next()
			return
		}

		var user *auth.AuthUser
		if existing, ok := auth.CurrentUser(c); ok && existing != nil {
			user = existing
		} else if authenticator != nil {
			if token := authenticator.ExtractToken(c.Request); strings.HasPrefix(token, auth.SandboxTokenPrefix) {
				if resolved, err := authenticator.AuthenticateToken(c.Request.Context(), token); err == nil && resolved != nil {
					user = resolved
				}
			}
		}

		if user != nil && user.IsSandbox {
			payload := gin.H{
				"code":    "SANDBOX_READ_ONLY",
				"message": "当前处于 30 秒只读沙盒体验模式，暂不支持修改生产数据或消耗正式 AI 配额；请登录或注册正式账号后继续操作。",
			}
			if reqID := strings.TrimSpace(c.GetString("request_id")); reqID != "" {
				payload["requestId"] = reqID
			} else if c.Writer != nil {
				if reqID := strings.TrimSpace(c.Writer.Header().Get("X-Request-ID")); reqID != "" {
					payload["requestId"] = reqID
				}
			}
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": payload})
			return
		}

		c.Next()
	}
}
