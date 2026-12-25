package handler

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

// AuditHandler exposes read-only school-scoped security audit logs for administrators.
// By design, no mutation or deletion endpoints are provided.
type AuditHandler struct {
	baseHandler
	svc *service.AuditService
}

func NewAuditHandler(svc *service.AuditService, authenticator *auth.Authenticator, isProd bool) *AuditHandler {
	return &AuditHandler{
		baseHandler: newBaseHandler(authenticator, isProd),
		svc:         svc,
	}
}

func (h *AuditHandler) RegisterRoutes(api *gin.RouterGroup) {
	adminOnly := h.authenticator.RequireAuth("admin")
	api.GET("/admin/audit-logs", adminOnly, h.listAuditLogs)
}

func (h *AuditHandler) listAuditLogs(c *gin.Context) {
	admin := h.currentUser(c)

	fromTime, err := parseOptionalRFC3339(c.Query("from"))
	if err != nil {
		h.writeError(c, apierror.BadRequest("INVALID_TIME_RANGE", "Invalid 'from' timestamp (expected RFC3339)"))
		return
	}
	toTime, err := parseOptionalRFC3339(c.Query("to"))
	if err != nil {
		h.writeError(c, apierror.BadRequest("INVALID_TIME_RANGE", "Invalid 'to' timestamp (expected RFC3339)"))
		return
	}

	actorID := strings.TrimSpace(c.Query("actor_id"))
	if actorID == "" {
		actorID = strings.TrimSpace(c.Query("actorId"))
	}
	resourceType := strings.TrimSpace(c.Query("resource_type"))
	if resourceType == "" {
		resourceType = strings.TrimSpace(c.Query("resourceType"))
	}
	resourceID := strings.TrimSpace(c.Query("resource_id"))
	if resourceID == "" {
		resourceID = strings.TrimSpace(c.Query("resourceId"))
	}

	filter := repository.SecurityAuditLogFilter{
		Action:       strings.TrimSpace(c.Query("action")),
		ActorID:      actorID,
		ResourceType: resourceType,
		ResourceID:   resourceID,
		From:         fromTime,
		To:           toTime,
		Limit:        parseQueryIntBounded(c.Query("limit"), 20, 1, 100),
		Offset:       parseQueryIntBounded(c.Query("offset"), 0, 0, 100000),
	}

	logs, total, err := h.svc.ListAuditLogs(c.Request.Context(), admin, filter)
	h.writeJSON(c, http.StatusOK, gin.H{
		"logs":   logs,
		"total":  total,
		"limit":  filter.Limit,
		"offset": filter.Offset,
	}, err)
}
