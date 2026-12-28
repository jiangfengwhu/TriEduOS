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
	baseHandler
	svc *service.AIMeteringService
}

func NewAIAdminHandler(svc *service.AIMeteringService, authenticator *auth.Authenticator, isProd bool) *AIAdminHandler {
	return &AIAdminHandler{
		baseHandler: newBaseHandler(authenticator, isProd),
		svc:         svc,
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
		g.GET("/plan", h.getSchoolPlan)
		g.PUT("/plan", h.upsertSchoolPlan)
		g.GET("/quota-requests", h.listQuotaExpansionRequests)
		g.PATCH("/quota-requests/:id", h.reviewQuotaExpansionRequest)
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
	admin := h.currentUser(c)

	fromTime, err := parseOptionalTimeOrDate(c.Query("from"), false)
	if err != nil {
		h.writeError(c, err)
		return
	}
	toTime, err := parseOptionalTimeOrDate(c.Query("to"), true)
	if err != nil {
		h.writeError(c, err)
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
	h.writeJSON(c, http.StatusOK, report, err)
}

func (h *AIAdminHandler) listQuotas(c *gin.Context) {
	admin := h.currentUser(c)
	reqSchool := firstNonEmptyQuery(c, "schoolId", "school_id")
	res, err := h.svc.ListQuotaPolicies(c.Request.Context(), admin, reqSchool)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AIAdminHandler) upsertQuota(c *gin.Context) {
	admin := h.currentUser(c)
	var in service.UpsertQuotaPolicyRequest
	if !h.bindJSON(c, &in, false) {
		return
	}
	policy, err := h.svc.UpsertQuotaPolicy(c.Request.Context(), admin, in)
	h.writeJSON(c, http.StatusOK, gin.H{"policy": policy}, err)
}

func (h *AIAdminHandler) deleteQuota(c *gin.Context) {
	admin := h.currentUser(c)
	reqSchool := firstNonEmptyQuery(c, "schoolId", "school_id")
	role := strings.TrimSpace(c.Param("role"))
	err := h.svc.DeleteQuotaPolicy(c.Request.Context(), admin, reqSchool, role)
	h.writeJSON(c, http.StatusOK, gin.H{"deleted": true, "role": role}, err)
}

func (h *AIAdminHandler) getSchoolPlan(c *gin.Context) {
	admin := h.currentUser(c)
	reqSchool := firstNonEmptyQuery(c, "schoolId", "school_id")
	res, err := h.svc.GetSchoolPlanOverview(c.Request.Context(), admin, reqSchool)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AIAdminHandler) upsertSchoolPlan(c *gin.Context) {
	admin := h.currentUser(c)
	var in service.UpsertSchoolPlanRequest
	if !h.bindJSON(c, &in, false) {
		return
	}
	plan, err := h.svc.UpsertSchoolPlan(c.Request.Context(), admin, in)
	h.writeJSON(c, http.StatusOK, gin.H{"plan": plan}, err)
}

func (h *AIAdminHandler) listQuotaExpansionRequests(c *gin.Context) {
	admin := h.currentUser(c)
	reqSchool := firstNonEmptyQuery(c, "schoolId", "school_id")
	status := strings.TrimSpace(c.Query("status"))
	items, err := h.svc.ListSchoolQuotaExpansionRequests(c.Request.Context(), admin, reqSchool, status)
	h.writeJSON(c, http.StatusOK, gin.H{"requests": items}, err)
}

func (h *AIAdminHandler) reviewQuotaExpansionRequest(c *gin.Context) {
	admin := h.currentUser(c)
	requestID := strings.TrimSpace(c.Param("id"))
	var in service.ReviewQuotaExpansionRequestInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.svc.ReviewQuotaExpansionRequest(c.Request.Context(), admin, requestID, in)
	h.writeJSON(c, http.StatusOK, res, err)
}
