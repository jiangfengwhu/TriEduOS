package auth

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"

	"github.com/gin-gonic/gin"
)

const (
	// ContextUserKey is the Gin context key storing the authenticated *AuthUser.
	ContextUserKey = "auth_user"
	// DefaultSessionCookieName matches SESSION_COOKIE_NAME in src/worker/auth/middleware.ts.
	DefaultSessionCookieName = "trieduos_session"
)

// Authenticator validates opaque PostgreSQL stateful session tokens and short-lived read-only sandbox tokens.
type Authenticator struct {
	cookieName             string
	sessions               SessionResolver
	sandbox                *SandboxSessionStore
	platformFinanceEmails  map[string]struct{}
	platformFinanceUserIDs map[string]struct{}
}

// NewAuthenticator constructs an Authenticator backed by the PostgreSQL stateful session store.
func NewAuthenticator(cookieName string, sessions SessionResolver) *Authenticator {
	if strings.TrimSpace(cookieName) == "" {
		cookieName = DefaultSessionCookieName
	}
	return &Authenticator{
		cookieName: cookieName,
		sessions:   sessions,
		sandbox:    NewSandboxSessionStore(DefaultSandboxSessionTTL),
	}
}

// IssueSandboxSession creates a short-lived read-only sandbox token for the requested role.
func (a *Authenticator) IssueSandboxSession(role string) (*AuthUser, string, int, error) {
	if a == nil || a.sandbox == nil {
		return nil, "", 0, ErrTokenInvalid
	}
	user, token, ttl, err := a.sandbox.Issue(role)
	if err != nil {
		return nil, "", 0, err
	}
	return user, token, int(ttl.Seconds()), nil
}

// RevokeSandboxSession revokes a read-only sandbox token.
func (a *Authenticator) RevokeSandboxSession(token string) {
	if a == nil || a.sandbox == nil {
		return
	}
	a.sandbox.Revoke(strings.TrimSpace(token))
}

// CookieName returns the configured session cookie name.
func (a *Authenticator) CookieName() string {
	if a == nil || strings.TrimSpace(a.cookieName) == "" {
		return DefaultSessionCookieName
	}
	return a.cookieName
}

// ExtractToken reads the credential from Authorization: Bearer <token> or the session cookie.
func (a *Authenticator) ExtractToken(r *http.Request) string {
	if r == nil {
		return ""
	}
	authHeader := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(authHeader) > 7 && strings.EqualFold(authHeader[:7], "Bearer ") {
		if token := strings.TrimSpace(authHeader[7:]); token != "" {
			return token
		}
	}

	if cookie, err := r.Cookie(a.cookieName); err == nil {
		raw := strings.TrimSpace(cookie.Value)
		if raw != "" {
			if decoded, decErr := url.QueryUnescape(raw); decErr == nil {
				return decoded
			}
			return raw
		}
	}
	return ""
}

// AuthenticateToken validates a credential strictly against the stateful PostgreSQL session store,
// enforcing revocation (revoked_at IS NULL), expiration (expires_at > NOW()), and user status ('active').
// Stateless HS256 JWT passthrough is disabled to prevent offline-forged or revoked credentials from bypassing revocation.
func (a *Authenticator) AuthenticateToken(ctx context.Context, token string) (*AuthUser, error) {
	trimmed := strings.TrimSpace(token)
	if trimmed == "" {
		return nil, nil
	}

	if strings.HasPrefix(trimmed, SandboxTokenPrefix) && a.sandbox != nil {
		if user := a.sandbox.Resolve(trimmed); user != nil {
			return user, nil
		}
		return nil, ErrTokenInvalid
	}

	if a.sessions != nil {
		user, err := a.sessions.ResolveSession(ctx, trimmed)
		if err != nil {
			return nil, err
		}
		if user != nil {
			return user, nil
		}
	}

	return nil, ErrTokenInvalid
}

// OptionalAuth resolves the authenticated user if present and attaches it to Gin context without blocking.
func (a *Authenticator) OptionalAuth() gin.HandlerFunc {
	return func(c *gin.Context) {
		token := a.ExtractToken(c.Request)
		if token != "" {
			if user, err := a.AuthenticateToken(c.Request.Context(), token); err == nil && user != nil {
				c.Set(ContextUserKey, user)
			}
		}
		c.Next()
	}
}

// RequireAuth enforces authentication and optional role-based access control.
// Error responses match the nested envelope `{ error: { code, message, requestId? } }` used by TriEduOS.
func (a *Authenticator) RequireAuth(allowedRoles ...string) gin.HandlerFunc {
	return func(c *gin.Context) {
		buildErrBody := func(code, message string) gin.H {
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
			return gin.H{"error": payload}
		}

		token := a.ExtractToken(c.Request)
		if token == "" {
			c.AbortWithStatusJSON(http.StatusUnauthorized, buildErrBody("UNAUTHORIZED", "Authentication required"))
			return
		}

		user, err := a.AuthenticateToken(c.Request.Context(), token)
		if err != nil || user == nil {
			c.AbortWithStatusJSON(http.StatusUnauthorized, buildErrBody("UNAUTHORIZED", "Invalid or expired authentication credentials"))
			return
		}

		if len(allowedRoles) > 0 && !containsRole(allowedRoles, user.Role) {
			c.AbortWithStatusJSON(http.StatusForbidden, buildErrBody("FORBIDDEN", fmt.Sprintf("Role %q is not authorized for this resource", user.Role)))
			return
		}

		c.Set(ContextUserKey, user)
		c.Next()
	}
}

// SetPlatformFinanceAllowlist configures explicit user IDs or emails that are granted
// platform-level finance review privileges in addition to the dedicated `platform_finance` role.
// Ordinary tenant school `admin` users are never implicitly authorized.
func (a *Authenticator) SetPlatformFinanceAllowlist(emails, userIDs []string) {
	if a == nil {
		return
	}
	if len(emails) > 0 {
		a.platformFinanceEmails = make(map[string]struct{}, len(emails))
		for _, raw := range emails {
			if normalized := strings.ToLower(strings.TrimSpace(raw)); normalized != "" {
				a.platformFinanceEmails[normalized] = struct{}{}
			}
		}
	} else {
		a.platformFinanceEmails = nil
	}
	if len(userIDs) > 0 {
		a.platformFinanceUserIDs = make(map[string]struct{}, len(userIDs))
		for _, raw := range userIDs {
			if normalized := strings.TrimSpace(raw); normalized != "" {
				a.platformFinanceUserIDs[normalized] = struct{}{}
			}
		}
	} else {
		a.platformFinanceUserIDs = nil
	}
}

// IsPlatformFinanceUser reports whether the authenticated user holds platform-level
// finance review privileges (either via the dedicated `platform_finance` role or an explicit allowlist).
func (a *Authenticator) IsPlatformFinanceUser(user *AuthUser) bool {
	if user == nil || user.IsSandbox {
		return false
	}
	if IsPlatformFinanceRole(user.Role) || user.IsPlatformFinance {
		return true
	}
	if a == nil {
		return false
	}
	if id := strings.TrimSpace(user.ID); id != "" && len(a.platformFinanceUserIDs) > 0 {
		if _, ok := a.platformFinanceUserIDs[id]; ok {
			return true
		}
	}
	if email := strings.ToLower(strings.TrimSpace(user.Email)); email != "" && len(a.platformFinanceEmails) > 0 {
		if _, ok := a.platformFinanceEmails[email]; ok {
			return true
		}
	}
	return false
}

// RequirePlatformFinance enforces authentication and platform-level finance authorization.
// Ordinary tenant school `admin` sessions are always rejected with 403 PLATFORM_FINANCE_FORBIDDEN.
func (a *Authenticator) RequirePlatformFinance(onDenied ...func(c *gin.Context, user *AuthUser)) gin.HandlerFunc {
	return func(c *gin.Context) {
		buildErrBody := func(code, message string) gin.H {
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
			return gin.H{"error": payload}
		}

		token := a.ExtractToken(c.Request)
		if token == "" {
			c.AbortWithStatusJSON(http.StatusUnauthorized, buildErrBody("UNAUTHORIZED", "Authentication required"))
			return
		}

		user, err := a.AuthenticateToken(c.Request.Context(), token)
		if err != nil || user == nil {
			c.AbortWithStatusJSON(http.StatusUnauthorized, buildErrBody("UNAUTHORIZED", "Invalid or expired authentication credentials"))
			return
		}

		if !a.IsPlatformFinanceUser(user) {
			for _, fn := range onDenied {
				if fn != nil {
					fn(c, user)
				}
			}
			c.AbortWithStatusJSON(http.StatusForbidden, buildErrBody("PLATFORM_FINANCE_FORBIDDEN", "仅平台财务审核员可访问对公采购审核接口"))
			return
		}

		userCopy := *user
		userCopy.IsPlatformFinance = true
		c.Set(ContextUserKey, &userCopy)
		c.Next()
	}
}

// CurrentUser extracts the authenticated user from Gin context.
func CurrentUser(c *gin.Context) (*AuthUser, bool) {
	if c == nil {
		return nil, false
	}
	val, exists := c.Get(ContextUserKey)
	if !exists {
		return nil, false
	}
	user, ok := val.(*AuthUser)
	return user, ok && user != nil
}

func containsRole(roles []string, target string) bool {
	return slices.Contains(roles, target)
}
