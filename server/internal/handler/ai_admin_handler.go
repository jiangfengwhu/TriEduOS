package handler

import (
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

// AIAdminHandler exposes school-isolated AI cost analytics and quota policy management APIs for administrators.
type AIAdminHandler struct {
	svc           *service.AIMeteringService
	authenticator *auth.Authenticator
	isProd        bool
}

func NewAIAdminHandler(svc *service.AIMeteringService, authenticator *auth.Authenticator, isProd bool) *AIAdminHandler {
	return &AIAdminHandler{
		svc:           svc,
		authenticator: authenticator,
		isProd:        isProd,
	}
}

func (h *AIAdminHandler) RegisterRoutes(api *gin.RouterGroup) {
	adminOnly := h.authenticator.RequireAuth("admin")
	g := api.Group("/admin/ai", adminOnly)
	{
		g.GET("/usage/summary", h.getUsageSummary)
		g.GET("/quotas", h.listQuotas)
		g.PUT("/quotas", h.upsertQuota)
		g.DELETE("/quotas/:role", h.deleteQuota)
	}
}

func parseOptionalTimeOrDate(raw string, endOfDay bool) (*time.Time, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	if t, err := time.Parse(time.RFC3339, trimmed); err == nil {
		u := t.UTC()
		return &u, nil
	}
	if t, err := time.Parse("2006-01-02", trimmed); err == nil {
		u := t.UTC()
		if endOfDay {
			u = u.Add(24*time.Hour - time.Nanosecond)
		}
		return &u, nil
	}
	return nil, apierror.BadRequest("INVALID_TIME_RANGE", "时间格式无效，请使用 RFC3339 或 YYYY-MM-DD 格式")
}

func firstNonEmptyQuery(c *gin.Context, keys ...string) string {
	for _, k := range keys {
		if v := strings.TrimSpace(c.Query(k)); v != "" {
			return v
		}
	}
	return ""
}

func (h *AIAdminHandler) getUsageSummary(c *gin.Context) {
	admin, _ := auth.CurrentUser(c)

	fromTime, err := parseOptionalTimeOrDate(c.Query("from"), false)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	toTime, err := parseOptionalTimeOrDate(c.Query("to"), true)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}

	filter := repository.AIUsageFilter{
		SchoolID:  firstNonEmptyQuery(c, "schoolId", "school_id"),
		UserID:    firstNonEmptyQuery(c, "userId", "user_id"),
		Role:      strings.TrimSpace(c.Query("role")),
		Endpoint:  strings.TrimSpace(c.Query("endpoint")),
		Provider:  strings.TrimSpace(c.Query("provider")),
		Model:     strings.TrimSpace(c.Query("model")),
		KeySource: firstNonEmptyQuery(c, "keySource", "key_source"),
		From:      fromTime,
		To:        toTime,
	}

	report, err := h.svc.QueryUsageReport(c.Request.Context(), admin, filter)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, report)
}

func (h *AIAdminHandler) listQuotas(c *gin.Context) {
	admin, _ := auth.CurrentUser(c)
	reqSchool := firstNonEmptyQuery(c, "schoolId", "school_id")
	res, err := h.svc.ListQuotaPolicies(c.Request.Context(), admin, reqSchool)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *AIAdminHandler) upsertQuota(c *gin.Context) {
	admin, _ := auth.CurrentUser(c)
	var in service.UpsertQuotaPolicyRequest
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	policy, err := h.svc.UpsertQuotaPolicy(c.Request.Context(), admin, in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"policy": policy})
}

func (h *AIAdminHandler) deleteQuota(c *gin.Context) {
	admin, _ := auth.CurrentUser(c)
	reqSchool := firstNonEmptyQuery(c, "schoolId", "school_id")
	role := strings.TrimSpace(c.Param("role"))
	if err := h.svc.DeleteQuotaPolicy(c.Request.Context(), admin, reqSchool, role); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"deleted": true, "role": role})
}
