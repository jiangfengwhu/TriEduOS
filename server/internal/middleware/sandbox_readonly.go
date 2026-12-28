package middleware

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

// SandboxReadOnlyMiddleware strictly blocks all mutating HTTP requests, AI quota-consuming
// write endpoints, cross-tenant sandbox access, and sensitive unisolated school-wide read
// endpoints for read-only sandbox tour sessions (user.IsSandbox == true or sbx_ tokens).
func SandboxReadOnlyMiddleware(authenticator *auth.Authenticator) gin.HandlerFunc {
	abortForbidden := func(c *gin.Context, code, message string) {
		payload := gin.H{
			"code":    code,
			"message": message,
		}
		if reqID := strings.TrimSpace(c.GetString("request_id")); reqID != "" {
			payload["requestId"] = reqID
		} else if c.Writer != nil {
			if reqID := strings.TrimSpace(c.Writer.Header().Get("X-Request-ID")); reqID != "" {
				payload["requestId"] = reqID
			}
		}
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": payload})
	}

	return func(c *gin.Context) {
		if c == nil || c.Request == nil {
			c.Next()
			return
		}

		path := strings.TrimSuffix(strings.TrimSpace(c.Request.URL.Path), "/")

		// Always allow explicit sandbox session lifecycle / authentication upgrade endpoints.
		switch path {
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

		if user == nil || !user.IsSandbox {
			c.Next()
			return
		}

		// Defense-in-depth tenant isolation: sandbox sessions MUST strictly bind to SandboxSchoolID
		// and are never permitted to operate under DefaultSchoolID or any production tenant.
		schoolID := strings.TrimSpace(user.SchoolID)
		if schoolID != auth.SandboxSchoolID || schoolID == auth.DefaultSchoolID {
			abortForbidden(
				c,
				"SANDBOX_TENANT_FORBIDDEN",
				"沙盒体验会话仅允许访问隔离沙盒租户，禁止访问默认学校或生产租户数据。",
			)
			return
		}

		switch c.Request.Method {
		case http.MethodOptions:
			c.Next()
			return
		case http.MethodGet, http.MethodHead:
			if isBlockedSandboxReadPath(path) {
				abortForbidden(
					c,
					"SANDBOX_READ_ONLY",
					"当前处于只读沙盒体验模式，暂不支持访问全局搜索、文档分块或教材原文件下载接口；请登录正式账号后继续操作。",
				)
				return
			}
			c.Next()
			return
		}

		abortForbidden(
			c,
			"SANDBOX_READ_ONLY",
			"当前处于 30 秒只读沙盒体验模式，暂不支持修改生产数据或消耗正式 AI 配额；请登录或注册正式账号后继续操作。",
		)
	}
}

func isBlockedSandboxReadPath(path string) bool {
	if path == "/api/search" || strings.HasPrefix(path, "/api/search/") {
		return true
	}
	if strings.HasPrefix(path, "/api/documents/") && strings.HasSuffix(path, "/chunks") {
		return true
	}
	if strings.HasPrefix(path, "/api/textbooks/") && strings.HasSuffix(path, "/pdf") {
		return true
	}
	return false
}
