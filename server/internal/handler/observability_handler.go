package handler

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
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
	svc                *service.ObservabilityService
	auditSvc           *service.AuditService
	allowSystemScope   bool
	systemAdminEmails  map[string]struct{}
	systemAdminUserIDs map[string]struct{}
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

// SetSystemScopeAccess configures explicit authorization rules for viewing/triaging
// system and pre-auth errors (school_id = ""). By default, system scope is disabled.
func (h *ObservabilityHandler) SetSystemScopeAccess(allowAllAdmins bool, allowedEmails, allowedUserIDs []string) {
	h.allowSystemScope = allowAllAdmins
	if len(allowedEmails) > 0 {
		h.systemAdminEmails = make(map[string]struct{}, len(allowedEmails))
		for _, e := range allowedEmails {
			if normalized := strings.ToLower(strings.TrimSpace(e)); normalized != "" {
				h.systemAdminEmails[normalized] = struct{}{}
			}
		}
	} else {
		h.systemAdminEmails = nil
	}
	if len(allowedUserIDs) > 0 {
		h.systemAdminUserIDs = make(map[string]struct{}, len(allowedUserIDs))
		for _, id := range allowedUserIDs {
			if normalized := strings.TrimSpace(id); normalized != "" {
				h.systemAdminUserIDs[normalized] = struct{}{}
			}
		}
	} else {
		h.systemAdminUserIDs = nil
	}
}

// SetAuditService attaches the security audit logger for error group triage mutations.
func (h *ObservabilityHandler) SetAuditService(auditSvc *service.AuditService) {
	h.auditSvc = auditSvc
}

func (h *ObservabilityHandler) RegisterRoutes(api *gin.RouterGroup) {
	v1 := api.Group("/v1")
	{
		v1.POST("/telemetry/client-errors", h.authenticator.OptionalAuth(), h.ingestClientErrors)

		adminObs := v1.Group("/observability/errors", h.authenticator.RequireAuth("admin"))
		{
			adminObs.GET("/groups", h.listErrorGroups)
			adminObs.GET("/groups/:groupId", h.getErrorGroupDetail)
			adminObs.PATCH("/groups/:groupId", h.updateErrorGroupStatus)
			adminObs.GET("/events", h.listErrorEvents)
		}
	}
}

func (h *ObservabilityHandler) ingestClientErrors(c *gin.Context) {
	clientIP := strings.TrimSpace(c.ClientIP())
	if clientIP == "" {
		clientIP = "unknown-ip"
	}
	role := "anonymous"
	schoolID := ""
	userID := ""
	if user := h.currentUser(c); user != nil {
		role = user.Role
		schoolID = strings.TrimSpace(user.SchoolID)
		userID = strings.TrimSpace(user.ID)
	}

	if !h.svc.AllowClientRequest(clientIP, schoolID, userID) {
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

	if userID == "" && len(events) > h.svc.MaxAnonBatchEvents() {
		h.writeError(c, apierror.TooManyRequests("TELEMETRY_RATE_LIMITED", "Anonymous telemetry batch exceeds event quota"))
		return
	}

	res, err := h.svc.IngestClientErrorsWithActor(
		c.Request.Context(),
		clientIP,
		userID,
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
		if res.RateLimitDropped > 0 {
			h.writeError(c, apierror.TooManyRequests("TELEMETRY_RATE_LIMITED", "Telemetry events rate limited"))
			return
		}
		if res.ValidationDropped == res.Dropped {
			h.writeError(c, apierror.BadRequest("INVALID_TELEMETRY_PAYLOAD", "Error event must include errorType or message"))
			return
		}
	}
	c.JSON(http.StatusAccepted, res)
}

func (h *ObservabilityHandler) canAccessSystemScope(user *auth.AuthUser) bool {
	if user == nil || user.Role != "admin" {
		return false
	}
	if h.allowSystemScope {
		return true
	}
	if id := strings.TrimSpace(user.ID); id != "" && len(h.systemAdminUserIDs) > 0 {
		if _, ok := h.systemAdminUserIDs[id]; ok {
			return true
		}
	}
	if email := strings.ToLower(strings.TrimSpace(user.Email)); email != "" && len(h.systemAdminEmails) > 0 {
		if _, ok := h.systemAdminEmails[email]; ok {
			return true
		}
	}
	return false
}

func parseObservabilityScope(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", repository.ErrorScopeSchool:
		return repository.ErrorScopeSchool, nil
	case repository.ErrorScopeSystem:
		return repository.ErrorScopeSystem, nil
	case repository.ErrorScopeAll:
		return repository.ErrorScopeAll, nil
	default:
		return "", apierror.BadRequest("INVALID_SCOPE", "Invalid 'scope' parameter (expected school, system, or all)")
	}
}

func parseObservabilityStatus(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "":
		return "", nil
	case "all":
		return "all", nil
	case repository.ErrorGroupStatusOpen:
		return repository.ErrorGroupStatusOpen, nil
	case repository.ErrorGroupStatusResolved:
		return repository.ErrorGroupStatusResolved, nil
	case repository.ErrorGroupStatusIgnored:
		return repository.ErrorGroupStatusIgnored, nil
	default:
		return "", apierror.BadRequest("INVALID_STATUS", "Invalid 'status' parameter (expected open, resolved, ignored, or all)")
	}
}

func (h *ObservabilityHandler) requireAdminAccess(c *gin.Context) (user *auth.AuthUser, schoolID string, canSystem bool, ok bool) {
	user = h.currentUser(c)
	if user == nil || user.Role != "admin" {
		h.writeError(c, apierror.Forbidden("FORBIDDEN", "Only school administrators can access observability diagnostics"))
		return nil, "", false, false
	}
	schoolID = strings.TrimSpace(user.SchoolID)
	canSystem = h.canAccessSystemScope(user)
	if schoolID == "" && !canSystem {
		h.writeError(c, apierror.Forbidden("FORBIDDEN", "Administrator school scope is required"))
		return nil, "", false, false
	}
	return user, schoolID, canSystem, true
}

func (h *ObservabilityHandler) requireAdminScopedAccess(c *gin.Context, rawScope string) (user *auth.AuthUser, schoolID, scope string, canSystem bool, ok bool) {
	user, schoolID, canSystem, ok = h.requireAdminAccess(c)
	if !ok {
		return nil, "", "", false, false
	}
	if schoolID == "" {
		trimmedRaw := strings.ToLower(strings.TrimSpace(rawScope))
		if trimmedRaw == "" {
			return user, "", repository.ErrorScopeSystem, canSystem, true
		}
		if trimmedRaw == repository.ErrorScopeSchool {
			h.writeError(c, apierror.Forbidden("SCHOOL_SCOPE_REQUIRED", "当前平台超管未绑定所属学校，仅支持查看 system 范围异常"))
			return nil, "", "", false, false
		}
		parsedScope, err := parseObservabilityScope(rawScope)
		if err != nil {
			h.writeError(c, err)
			return nil, "", "", false, false
		}
		if parsedScope == repository.ErrorScopeAll {
			parsedScope = repository.ErrorScopeSystem
		}
		return user, "", parsedScope, canSystem, true
	}
	var err error
	scope, err = parseObservabilityScope(rawScope)
	if err != nil {
		h.writeError(c, err)
		return nil, "", "", false, false
	}
	if (scope == repository.ErrorScopeSystem || scope == repository.ErrorScopeAll) && !canSystem {
		h.writeError(c, apierror.Forbidden("SYSTEM_OBSERVABILITY_FORBIDDEN", "当前管理员未获得系统与认证前异常诊断授权"))
		return nil, "", "", false, false
	}
	return user, schoolID, scope, canSystem, true
}

func (h *ObservabilityHandler) listErrorGroups(c *gin.Context) {
	_, schoolID, scope, canSystem, ok := h.requireAdminScopedAccess(c, c.Query("scope"))
	if !ok {
		return
	}
	statusFilter, err := parseObservabilityStatus(c.Query("status"))
	if err != nil {
		h.writeError(c, err)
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
		Scope:          scope,
		Status:         statusFilter,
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
	if err != nil {
		h.writeError(c, err)
		return
	}
	summary, err := h.svc.SummarizeErrorGroups(c.Request.Context(), filter)
	if err != nil {
		h.writeError(c, err)
		return
	}
	h.writeJSON(c, http.StatusOK, gin.H{
		"groups":               groups,
		"total":                total,
		"limit":                filter.Limit,
		"offset":               filter.Offset,
		"summary":              summary,
		"canAccessSystemScope": canSystem,
		"scope":                scope,
	}, nil)
}

func (h *ObservabilityHandler) getErrorGroupDetail(c *gin.Context) {
	_, schoolID, canSystem, ok := h.requireAdminAccess(c)
	if !ok {
		return
	}
	groupID := strings.TrimSpace(c.Param("groupId"))
	limit := parseQueryIntBounded(c.Query("limit"), 20, 1, 100)
	offset := parseQueryIntBounded(c.Query("offset"), 0, 0, 100000)
	detail, err := h.svc.GetErrorGroupDetailScoped(c.Request.Context(), schoolID, canSystem, groupID, limit, offset)
	h.writeJSON(c, http.StatusOK, detail, err)
}

func (h *ObservabilityHandler) updateErrorGroupStatus(c *gin.Context) {
	user, schoolID, canSystem, ok := h.requireAdminAccess(c)
	if !ok {
		return
	}
	groupID := strings.TrimSpace(c.Param("groupId"))

	var req struct {
		Status            string `json:"status"`
		ResolvedInRelease string `json:"resolvedInRelease"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		h.writeError(c, apierror.BadRequest("INVALID_JSON", "Request body must be valid JSON"))
		return
	}

	before, updated, err := h.svc.UpdateErrorGroupStatus(
		c.Request.Context(),
		schoolID,
		canSystem,
		groupID,
		req.Status,
		user.ID,
		req.ResolvedInRelease,
	)
	if err != nil {
		h.writeError(c, err)
		return
	}

	if h.auditSvc != nil && before != nil && updated != nil {
		auditSchoolID := updated.SchoolID
		if auditSchoolID == "" {
			auditSchoolID = schoolID
		}
		if auditErr := h.auditSvc.Record(c.Request.Context(), service.AuditRecordInput{
			SchoolID:     auditSchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "observability.error_group.status_update",
			ResourceType: "observability_error_group",
			ResourceID:   updated.ID,
			BeforeSnapshot: map[string]any{
				"schoolId":          before.SchoolID,
				"status":            before.Status,
				"resolvedInRelease": before.ResolvedInRelease,
			},
			AfterSnapshot: map[string]any{
				"schoolId":          updated.SchoolID,
				"status":            updated.Status,
				"resolvedBy":        updated.ResolvedBy,
				"resolvedAt":        updated.ResolvedAt,
				"resolvedInRelease": updated.ResolvedInRelease,
			},
		}); auditErr != nil {
			slog.WarnContext(c.Request.Context(), "observability_group_status_audit_failed",
				slog.String("group_id", updated.ID),
				slog.String("actor_id", user.ID),
				slog.String("error", observability.RedactString(auditErr.Error(), 256)),
			)
		}
	}

	h.writeJSON(c, http.StatusOK, gin.H{
		"group": updated,
	}, nil)
}

func (h *ObservabilityHandler) listErrorEvents(c *gin.Context) {
	_, schoolID, scope, _, ok := h.requireAdminScopedAccess(c, c.Query("scope"))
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
		Scope:          scope,
		EventID:        strings.TrimSpace(c.Query("eventId")),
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
		"scope":  scope,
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
