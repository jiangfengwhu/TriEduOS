package handler

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/agent"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
)

type AgentHandler struct {
	runtime       *agent.RuntimeService
	authenticator *auth.Authenticator
	isProd        bool
}

func NewAgentHandler(runtime *agent.RuntimeService, authenticator *auth.Authenticator, isProd bool) *AgentHandler {
	return &AgentHandler{
		runtime:       runtime,
		authenticator: authenticator,
		isProd:        isProd,
	}
}

func (h *AgentHandler) RegisterRoutes(api *gin.RouterGroup) {
	requireAuth := h.authenticator.RequireAuth()

	g := api.Group("/agent", requireAuth)
	{
		// Sessions
		g.POST("/sessions", h.createSession)
		g.GET("/sessions", h.listSessions)
		g.GET("/sessions/:sessionId", h.getSessionDetail)
		g.DELETE("/sessions/:sessionId", h.archiveSession)

		// Runs & Event Stream (JSON / SSE)
		g.POST("/runs", h.createRun)
		g.POST("/sessions/:sessionId/runs", h.createSessionRun)
		g.GET("/runs/:runId", h.getRunDetail)
		g.GET("/runs/:runId/events", h.streamRunEvents)
		g.POST("/runs/:runId/cancel", h.cancelRun)

		// HITL Pending Actions
		g.GET("/actions", h.listActions)
		g.GET("/actions/:actionId", h.getAction)
		g.POST("/actions/:actionId/confirm", h.confirmAction)
		g.POST("/actions/:actionId/cancel", h.cancelAction)

		// Audit Logs
		g.GET("/audit-logs", h.listAuditLogs)
	}
}

func (h *AgentHandler) createSession(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in agent.CreateSessionRequest
	if err := apierror.BindJSON(c, &in, true); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	session, err := h.runtime.CreateSession(c.Request.Context(), user, in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"session": session})
}

func (h *AgentHandler) listSessions(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var studentID *string
	if raw := strings.TrimSpace(c.Query("studentId")); raw != "" {
		studentID = &raw
	}
	limit := parsePositiveIntQuery(c, "limit", 30)
	sessions, err := h.runtime.ListSessions(c.Request.Context(), user, studentID, limit)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"sessions": sessions})
}

func (h *AgentHandler) getSessionDetail(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	sessionID := strings.TrimSpace(c.Param("sessionId"))
	detail, err := h.runtime.GetSessionDetail(c.Request.Context(), user, sessionID)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, detail)
}

func (h *AgentHandler) archiveSession(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	sessionID := strings.TrimSpace(c.Param("sessionId"))
	session, err := h.runtime.ArchiveSession(c.Request.Context(), user, sessionID)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"session": session})
}

func (h *AgentHandler) createRun(c *gin.Context) {
	h.handleCreateRun(c, "")
}

func (h *AgentHandler) createSessionRun(c *gin.Context) {
	h.handleCreateRun(c, strings.TrimSpace(c.Param("sessionId")))
}

func (h *AgentHandler) handleCreateRun(c *gin.Context, sessionIDOverride string) {
	user, _ := auth.CurrentUser(c)
	var in agent.CreateRunRequest
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	if sessionIDOverride != "" {
		in.SessionID = sessionIDOverride
	}

	var providerID ai.ProviderID
	if trimmedProvider := strings.TrimSpace(in.Provider); trimmedProvider != "" {
		norm, ok := ai.NormalizeProviderID(trimmedProvider)
		if !ok {
			apierror.WriteError(c, apierror.BadRequest("INVALID_PROVIDER", "不支持的模型提供商。"), h.isProd)
			return
		}
		providerID = norm
		in.Provider = string(norm)
	}

	res, err := h.runtime.CreateRun(c.Request.Context(), user, in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}

	allowFallback := true
	if in.AllowFallback != nil {
		allowFallback = *in.AllowFallback
	}
	h.runtime.ScheduleRun(res.Run.ID, user, agent.RunExecutionOptions{
		Provider:      providerID,
		Model:         strings.TrimSpace(in.Model),
		APIKey:        strings.TrimSpace(in.APIKey),
		BaseURL:       strings.TrimSpace(in.BaseURL),
		AllowFallback: allowFallback,
		MaxSteps:      in.MaxSteps,
		AgentContext:  in.AgentContext,
		RequestID:     observability.RequestIDFromGin(c),
	})

	c.JSON(http.StatusAccepted, res)
}

func (h *AgentHandler) getRunDetail(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	runID := strings.TrimSpace(c.Param("runId"))
	afterSeq := parseNonNegativeIntQuery(c, "afterSeq", 0)
	detail, err := h.runtime.GetRunDetail(c.Request.Context(), user, runID, afterSeq)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, detail)
}

func (h *AgentHandler) streamRunEvents(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	runID := strings.TrimSpace(c.Param("runId"))
	afterSeq := parseNonNegativeIntQuery(c, "afterSeq", 0)

	wantsSSE := wantsSSEStream(c, false)
	var notifyCh <-chan struct{}
	var deltaCh <-chan agent.RunDeltaEvent
	if wantsSSE {
		var unsub func()
		notifyCh, unsub = h.runtime.SubscribeRun(runID)
		defer unsub()

		var unsubDelta func()
		deltaCh, unsubDelta = h.runtime.SubscribeRunDeltas(runID)
		defer unsubDelta()
	}

	initial, err := h.runtime.GetRunDetail(c.Request.Context(), user, runID, afterSeq)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}

	if !wantsSSE {
		c.JSON(http.StatusOK, initial)
		return
	}

	sse := beginSSE(c)
	sse.send("snapshot", gin.H{
		"run":            initial.Run,
		"pendingActions": initial.PendingActions,
		"lastSeq":        initial.LastSeq,
	})

	cursor := afterSeq
	for _, step := range initial.Steps {
		sse.send("step", step)
		if step.Seq > cursor {
			cursor = step.Seq
		}
	}

	if isAgentRunTerminalOrPaused(initial.Run.Status) {
		sse.send("sync", initial)
		sse.send("done", gin.H{
			"runId":   initial.Run.ID,
			"status":  initial.Run.Status,
			"lastSeq": initial.LastSeq,
		})
		return
	}

	pollTicker := time.NewTicker(400 * time.Millisecond)
	defer pollTicker.Stop()

	maxStreamTimer := time.NewTimer(25 * time.Second)
	defer maxStreamTimer.Stop()

	latest := initial
	for {
		select {
		case <-c.Request.Context().Done():
			return
		case <-maxStreamTimer.C:
			if detail, fetchErr := h.runtime.GetRunDetail(c.Request.Context(), user, runID, cursor); fetchErr == nil {
				for _, step := range detail.Steps {
					sse.send("step", step)
					if step.Seq > cursor {
						cursor = step.Seq
					}
				}
				latest = detail
			}
			sse.send("sync", latest)
			sse.send("done", gin.H{
				"runId":   latest.Run.ID,
				"status":  latest.Run.Status,
				"lastSeq": latest.LastSeq,
			})
			return
		case ev := <-deltaCh:
			sse.send("delta", ev)
			continue
		case <-notifyCh:
		case <-pollTicker.C:
		}

		detail, fetchErr := h.runtime.GetRunDetail(c.Request.Context(), user, runID, cursor)
		if fetchErr != nil {
			_, code, msg := agent.ExtractErrorInfo(fetchErr)
			if code == "" {
				code = "STREAM_ERROR"
			}
			if msg == "" {
				msg = fetchErr.Error()
			}
			sse.send("error", gin.H{
				"error": gin.H{
					"code":    code,
					"message": msg,
				},
			})
			return
		}
		for _, step := range detail.Steps {
			sse.send("step", step)
			if step.Seq > cursor {
				cursor = step.Seq
			}
		}
		latest = detail
		if isAgentRunTerminalOrPaused(detail.Run.Status) {
			sse.send("sync", detail)
			sse.send("done", gin.H{
				"runId":   detail.Run.ID,
				"status":  detail.Run.Status,
				"lastSeq": detail.LastSeq,
			})
			return
		}
	}
}

func (h *AgentHandler) cancelRun(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	runID := strings.TrimSpace(c.Param("runId"))
	run, err := h.runtime.CancelRun(c.Request.Context(), user, runID)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"run": run})
}

func (h *AgentHandler) listActions(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	status := strings.TrimSpace(c.Query("status"))
	runID := strings.TrimSpace(c.Query("runId"))
	limit := parsePositiveIntQuery(c, "limit", 50)
	actions, err := h.runtime.ListPendingActions(c.Request.Context(), user, status, runID, limit)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"actions": actions})
}

func (h *AgentHandler) getAction(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	actionID := strings.TrimSpace(c.Param("actionId"))
	action, err := h.runtime.GetPendingAction(c.Request.Context(), user, actionID)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"action": action})
}

func (h *AgentHandler) confirmAction(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	actionID := strings.TrimSpace(c.Param("actionId"))
	var in agent.ConfirmActionRequest
	if err := apierror.BindJSON(c, &in, true); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	outcome, err := h.runtime.ConfirmAction(c.Request.Context(), user, actionID, in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	if outcome.ShouldResumeRun && outcome.Run.ID != "" {
		h.runtime.ScheduleRun(outcome.Run.ID, user, agent.RunExecutionOptions{
			RequestID: observability.RequestIDFromGin(c),
		})
	}
	c.JSON(http.StatusOK, outcome)
}

func (h *AgentHandler) cancelAction(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	actionID := strings.TrimSpace(c.Param("actionId"))
	var in agent.CancelActionRequest
	if err := apierror.BindJSON(c, &in, true); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	outcome, err := h.runtime.CancelAction(c.Request.Context(), user, actionID, in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, outcome)
}

func (h *AgentHandler) listAuditLogs(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	runID := strings.TrimSpace(c.Query("runId"))
	pendingActionID := strings.TrimSpace(c.Query("pendingActionId"))
	limit := parsePositiveIntQuery(c, "limit", 50)
	logs, err := h.runtime.ListAuditLogs(c.Request.Context(), user, runID, pendingActionID, limit)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"logs": logs})
}

func isAgentRunTerminalOrPaused(status string) bool {
	switch status {
	case "completed", "failed", "cancelled", "timed_out", "awaiting_confirmation":
		return true
	default:
		return false
	}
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
