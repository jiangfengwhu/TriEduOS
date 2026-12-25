package handler

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

const maxTelemetryBodyBytes = 32 * 1024 // 32 KiB

type ObservabilityHandler struct {
	baseHandler
	svc *service.ObservabilityService
}

func NewObservabilityHandler(
	svc *service.ObservabilityService,
	authenticator *auth.Authenticator,
	isProd bool,
) *ObservabilityHandler {
	return &ObservabilityHandler{
		baseHandler: newBaseHandler(authenticator, isProd),
		svc:         svc,
	}
}

func (h *ObservabilityHandler) RegisterRoutes(api *gin.RouterGroup) {
	v1 := api.Group("/v1")
	{
		v1.POST("/telemetry/client-errors", h.authenticator.OptionalAuth(), h.ingestClientErrors)

		adminObs := v1.Group("/observability/errors", h.authenticator.RequireAuth("admin"))
		{
			adminObs.GET("/groups", h.listErrorGroups)
			adminObs.GET("/groups/:groupId", h.getErrorGroupDetail)
			adminObs.GET("/events", h.listErrorEvents)
		}
	}
}

func (h *ObservabilityHandler) ingestClientErrors(c *gin.Context) {
	clientIP := strings.TrimSpace(c.ClientIP())
	if !h.svc.AllowClientIP(clientIP) {
		h.writeError(c, apierror.TooManyRequests("TELEMETRY_RATE_LIMITED", "Too many telemetry requests"))
		return
	}

	if c.Request == nil || c.Request.Body == nil {
		h.writeError(c, apierror.BadRequest("INVALID_JSON", "Request body must be valid JSON"))
		return
	}

	limited := io.LimitReader(c.Request.Body, maxTelemetryBodyBytes+1)
	raw, err := io.ReadAll(limited)
	if err != nil {
		h.writeError(c, apierror.BadRequest("INVALID_JSON", "Failed to read telemetry payload"))
		return
	}
	if len(raw) > maxTelemetryBodyBytes {
		h.writeError(c, apierror.BadRequest("PAYLOAD_TOO_LARGE", "Telemetry payload exceeds 32 KiB limit"))
		return
	}
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		h.writeError(c, apierror.BadRequest("INVALID_JSON", "Request body must be valid JSON"))
		return
	}

	var events []service.ClientErrorPayload
	var batch struct {
		Events []service.ClientErrorPayload `json:"events"`
	}
	if err := json.Unmarshal(trimmed, &batch); err == nil && len(batch.Events) > 0 {
		events = batch.Events
	} else {
		var single service.ClientErrorPayload
		if err := json.Unmarshal(trimmed, &single); err != nil {
			h.writeError(c, apierror.BadRequest("INVALID_JSON", "Request body must be valid JSON"))
			return
		}
		if strings.TrimSpace(single.Message) == "" && strings.TrimSpace(single.ErrorType) == "" {
			h.writeError(c, apierror.BadRequest("INVALID_TELEMETRY_PAYLOAD", "Error event must include errorType or message"))
			return
		}
		events = []service.ClientErrorPayload{single}
	}

	role := "anonymous"
	schoolID := ""
	if user := h.currentUser(c); user != nil {
		role = user.Role
		schoolID = strings.TrimSpace(user.SchoolID)
	}

	res, err := h.svc.IngestClientErrors(
		c.Request.Context(),
		clientIP,
		role,
		schoolID,
		observability.RequestIDFromGin(c),
		events,
	)
	if err != nil {
		h.writeError(c, err)
		return
	}
	if res.Accepted == 0 && res.Dropped > 0 {
		h.writeError(c, apierror.TooManyRequests("TELEMETRY_RATE_LIMITED", "Telemetry events rate limited"))
		return
	}
	c.JSON(http.StatusAccepted, res)
}

func (h *ObservabilityHandler) requireAdminSchoolID(c *gin.Context) (string, bool) {
	user := h.currentUser(c)
	if user == nil || user.Role != "admin" {
		h.writeError(c, apierror.Forbidden("FORBIDDEN", "Only school administrators can access observability diagnostics"))
		return "", false
	}
	schoolID := strings.TrimSpace(user.SchoolID)
	if schoolID == "" {
		h.writeError(c, apierror.Forbidden("FORBIDDEN", "Administrator school scope is required"))
		return "", false
	}
	return schoolID, true
}

func (h *ObservabilityHandler) listErrorGroups(c *gin.Context) {
	schoolID, ok := h.requireAdminSchoolID(c)
	if !ok {
		return
	}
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

	filter := repository.ErrorGroupFilter{
		SchoolID:       schoolID,
		Source:         strings.TrimSpace(c.Query("source")),
		ReleaseVersion: strings.TrimSpace(c.Query("releaseVersion")),
		Route:          strings.TrimSpace(c.Query("route")),
		Role:           strings.TrimSpace(c.Query("role")),
		From:           fromTime,
		To:             toTime,
		SortBy:         strings.TrimSpace(c.Query("sortBy")),
		Limit:          parseQueryIntBounded(c.Query("limit"), 20, 1, 100),
		Offset:         parseQueryIntBounded(c.Query("offset"), 0, 0, 100000),
	}

	groups, total, err := h.svc.ListErrorGroups(c.Request.Context(), filter)
	h.writeJSON(c, http.StatusOK, gin.H{
		"groups": groups,
		"total":  total,
		"limit":  filter.Limit,
		"offset": filter.Offset,
	}, err)
}

func (h *ObservabilityHandler) getErrorGroupDetail(c *gin.Context) {
	schoolID, ok := h.requireAdminSchoolID(c)
	if !ok {
		return
	}
	groupID := strings.TrimSpace(c.Param("groupId"))
	limit := parseQueryIntBounded(c.Query("limit"), 20, 1, 100)
	detail, err := h.svc.GetErrorGroupDetail(c.Request.Context(), schoolID, groupID, limit)
	h.writeJSON(c, http.StatusOK, detail, err)
}

func (h *ObservabilityHandler) listErrorEvents(c *gin.Context) {
	schoolID, ok := h.requireAdminSchoolID(c)
	if !ok {
		return
	}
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

	filter := repository.ErrorEventFilter{
		SchoolID:       schoolID,
		RequestID:      strings.TrimSpace(c.Query("requestId")),
		GroupID:        strings.TrimSpace(c.Query("groupId")),
		Source:         strings.TrimSpace(c.Query("source")),
		ReleaseVersion: strings.TrimSpace(c.Query("releaseVersion")),
		Route:          strings.TrimSpace(c.Query("route")),
		Role:           strings.TrimSpace(c.Query("role")),
		From:           fromTime,
		To:             toTime,
		Limit:          parseQueryIntBounded(c.Query("limit"), 20, 1, 100),
		Offset:         parseQueryIntBounded(c.Query("offset"), 0, 0, 100000),
	}

	events, total, err := h.svc.ListErrorEvents(c.Request.Context(), filter)
	h.writeJSON(c, http.StatusOK, gin.H{
		"events": events,
		"total":  total,
		"limit":  filter.Limit,
		"offset": filter.Offset,
	}, err)
}

func parseOptionalRFC3339(raw string) (*time.Time, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	t, err := time.Parse(time.RFC3339, trimmed)
	if err != nil {
		return nil, err
	}
	utc := t.UTC()
	return &utc, nil
}

func parseQueryIntBounded(raw string, fallback, minVal, maxVal int) int {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fallback
	}
	v, err := strconv.Atoi(trimmed)
	if err != nil {
		return fallback
	}
	if v < minVal {
		return minVal
	}
	if v > maxVal {
		return maxVal
	}
	return v
}
