package handler

import (
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

// baseHandler holds shared authentication and error-handling dependencies
// embedded by HTTP handlers in this package.
type baseHandler struct {
	authenticator *auth.Authenticator
	isProduction  bool
}

func newBaseHandler(authenticator *auth.Authenticator, isProduction bool) baseHandler {
	return baseHandler{
		authenticator: authenticator,
		isProduction:  isProduction,
	}
}

func (b baseHandler) currentUser(c *gin.Context) *auth.AuthUser {
	user, _ := auth.CurrentUser(c)
	return user
}

func (b baseHandler) writeError(c *gin.Context, err error) {
	apierror.WriteError(c, err, b.isProduction)
}

func (b baseHandler) bindJSON(c *gin.Context, dst any, optional bool) bool {
	if err := apierror.BindJSON(c, dst, optional); err != nil {
		b.writeError(c, err)
		return false
	}
	return true
}

func (b baseHandler) bindJSONWithLimit(c *gin.Context, dst any, optional bool, maxBytes int64) bool {
	if err := apierror.BindJSONWithLimit(c, dst, optional, maxBytes); err != nil {
		b.writeError(c, err)
		return false
	}
	return true
}

func (b baseHandler) writeJSON(c *gin.Context, status int, payload any, err error) {
	if err != nil {
		b.writeError(c, err)
		return
	}
	c.JSON(status, payload)
}

func parseIntQuery(c *gin.Context, key string, fallback int) int {
	raw := strings.TrimSpace(c.Query(key))
	if raw == "" {
		return fallback
	}
	v, err := strconv.Atoi(raw)
	if err != nil {
		return fallback
	}
	return v
}

func parsePositiveIntQuery(c *gin.Context, key string, fallback int) int {
	raw := strings.TrimSpace(c.Query(key))
	if raw == "" {
		return fallback
	}
	v, err := strconv.Atoi(raw)
	if err != nil || v <= 0 {
		return fallback
	}
	return v
}

func parseNonNegativeIntQuery(c *gin.Context, key string, fallback int) int {
	raw := strings.TrimSpace(c.Query(key))
	if raw == "" {
		return fallback
	}
	v, err := strconv.Atoi(raw)
	if err != nil || v < 0 {
		return fallback
	}
	return v
}
