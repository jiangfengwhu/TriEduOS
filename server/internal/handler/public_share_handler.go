package handler

import (
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

// PublicShareHandler serves authenticated share-link management endpoints and
// rate-limited unauthenticated /api/public/share/:token endpoints.
type PublicShareHandler struct {
	baseHandler
	svc              *service.PublicShareService
	publicReadLimit  *middleware.BoundedRateLimiter
	publicWriteLimit *middleware.BoundedRateLimiter
}

func NewPublicShareHandler(
	svc *service.PublicShareService,
	authenticator *auth.Authenticator,
	isProd bool,
) *PublicShareHandler {
	return &PublicShareHandler{
		baseHandler:      newBaseHandler(authenticator, isProd),
		svc:              svc,
		publicReadLimit:  middleware.NewBoundedRateLimiter(60, time.Minute, middleware.DefaultMaxRateLimitEntries),
		publicWriteLimit: middleware.NewBoundedRateLimiter(20, time.Minute, middleware.DefaultMaxRateLimitEntries),
	}
}

func (h *PublicShareHandler) RegisterRoutes(api *gin.RouterGroup) {
	shareRoles := h.authenticator.RequireAuth("teacher", "admin", "parent")

	// Authenticated management routes
	api.POST("/share-links", shareRoles, h.createShareLink)
	api.GET("/share-links", shareRoles, h.listShareLinks)
	api.DELETE("/share-links/:id", shareRoles, h.revokeShareLink)

	// Unauthenticated public read-only & announcement receipt routes (IP + token rate-limited)
	api.GET("/public/share/:token", h.publicRateLimitMiddleware(h.publicReadLimit, "read"), h.getPublicShare)
	api.POST("/public/share/:token/receipt", h.publicRateLimitMiddleware(h.publicWriteLimit, "receipt"), h.submitPublicReceipt)
}

func (h *PublicShareHandler) publicRateLimitMiddleware(limiter *middleware.BoundedRateLimiter, action string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if limiter == nil {
			c.Next()
			return
		}
		ip := strings.TrimSpace(c.ClientIP())
		if ip == "" {
			ip = "unknown"
		}
		token := strings.TrimSpace(c.Param("token"))
		if len(token) > 32 {
			token = token[:32]
		}

		// Rate limit by both IP and IP+token to block brute-force enumeration and receipt flooding.
		ipKey := fmt.Sprintf("public_share:%s:ip:%s", action, ip)
		if allowed, retryAfter := limiter.Allow(ipKey); !allowed {
			if retryAfter > 0 {
				c.Header("Retry-After", fmt.Sprintf("%d", int(retryAfter.Seconds())+1))
			}
			h.writeError(c, apierror.New(http.StatusTooManyRequests, "RATE_LIMITED", "请求过于频繁，请稍后再试"))
			c.Abort()
			return
		}
		if token != "" {
			tokenKey := fmt.Sprintf("public_share:%s:tok:%s:%s", action, ip, token)
			if allowed, retryAfter := limiter.Allow(tokenKey); !allowed {
				if retryAfter > 0 {
					c.Header("Retry-After", fmt.Sprintf("%d", int(retryAfter.Seconds())+1))
				}
				h.writeError(c, apierror.New(http.StatusTooManyRequests, "RATE_LIMITED", "请求过于频繁，请稍后再试"))
				c.Abort()
				return
			}
		}
		c.Next()
	}
}

func (h *PublicShareHandler) createShareLink(c *gin.Context) {
	user := h.currentUser(c)
	var body service.CreateShareLinkInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	created, err := h.svc.CreateShareLink(c.Request.Context(), user, body)
	h.writeJSON(c, http.StatusCreated, gin.H{"shareLink": created}, err)
}

func (h *PublicShareHandler) listShareLinks(c *gin.Context) {
	user := h.currentUser(c)
	resType := strings.TrimSpace(c.Query("resourceType"))
	resID := strings.TrimSpace(c.Query("resourceId"))
	if resType != "" && !service.IsValidShareResourceType(resType) {
		h.writeError(c, apierror.BadRequest("INVALID_RESOURCE_TYPE", "resourceType must be announcement, assignment, or weekly_report"))
		return
	}
	if resID != "" && resType == "" {
		h.writeError(c, apierror.BadRequest("VALIDATION_ERROR", "resourceType is required when resourceId is provided"))
		return
	}
	includeRevoked := c.Query("includeRevoked") == "1" || c.Query("includeRevoked") == "true"
	links, err := h.svc.ListShareLinks(
		c.Request.Context(),
		user,
		resType,
		resID,
		includeRevoked,
	)
	h.writeJSON(c, http.StatusOK, gin.H{"shareLinks": links}, err)
}

func (h *PublicShareHandler) revokeShareLink(c *gin.Context) {
	user := h.currentUser(c)
	err := h.svc.RevokeShareLink(c.Request.Context(), user, c.Param("id"))
	h.writeJSON(c, http.StatusOK, gin.H{"revoked": true, "id": c.Param("id")}, err)
}

func (h *PublicShareHandler) getPublicShare(c *gin.Context) {
	passcode := strings.TrimSpace(c.GetHeader("X-Share-Passcode"))
	if passcode == "" {
		passcode = strings.TrimSpace(c.Query("passcode"))
	}
	res, err := h.svc.GetPublicShare(c.Request.Context(), c.Param("token"), passcode)
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, res)
}

func (h *PublicShareHandler) submitPublicReceipt(c *gin.Context) {
	var body service.SubmitPublicReceiptInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	if strings.TrimSpace(body.Passcode) == "" {
		body.Passcode = strings.TrimSpace(c.GetHeader("X-Share-Passcode"))
	}
	res, err := h.svc.SubmitPublicAnnouncementReceipt(
		c.Request.Context(),
		c.Param("token"),
		body,
		c.ClientIP(),
	)
	h.writeJSON(c, http.StatusCreated, res, err)
}
