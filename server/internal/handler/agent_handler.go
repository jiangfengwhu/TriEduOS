package handler

import (
	"context"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/agent"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
)

const (
	defaultAgentSSEKeepAliveInterval = 15 * time.Second
	defaultAgentSSEReconcileInterval = 10 * time.Second
)

type agentStreamRuntime interface {
	SubscribeRun(runID string) (<-chan struct{}, func())
	SubscribeRunDeltaStream(runID string) (<-chan agent.RunDeltaStreamEvent, func())
	GetRunDetail(ctx context.Context, user *auth.AuthUser, runID string, afterSeq int) (agent.RunDetailResponse, error)
	GetRunStreamUpdate(ctx context.Context, user *auth.AuthUser, runID string, afterSeq int) (agent.RunDetailResponse, error)
}

type agentConfirmRuntime interface {
	CheckExamAILock(ctx context.Context, user *auth.AuthUser) error
	TryReserveRunSlot(userID string) (func(), error)
	ConfirmAction(ctx context.Context, user *auth.AuthUser, actionID string, in agent.ConfirmActionRequest) (agent.ConfirmActionOutcome, error)
	ScheduleRunWithSlot(runID string, user *auth.AuthUser, opts agent.RunExecutionOptions, releaseSlot func())
}

type agentRunCreator interface {
	TryReserveRunSlot(userID string) (func(), error)
	CreateRun(ctx context.Context, user *auth.AuthUser, in agent.CreateRunRequest) (agent.CreateRunResponse, error)
	ScheduleRunWithSlot(runID string, user *auth.AuthUser, opts agent.RunExecutionOptions, releaseSlot func())
}

type agentEventReplayRuntime interface {
	ReplayRunStreamEvents(runID string, afterSeq uint64) []agent.RunDeltaStreamEvent
}

type agentEventReplayStatusRuntime interface {
	ReplayRunStreamEventsWithStatus(runID string, afterSeq uint64) agent.ReplayEventsResult
}

type agentSteerQueueRuntime interface {
	SteerRun(ctx context.Context, user *auth.AuthUser, runID string, in agent.SteerRunRequest) (agent.SteerRunResponse, error)
	ListSessionQueue(ctx context.Context, user *auth.AuthUser, sessionID string) (agent.SessionQueueResponse, error)
	EnqueueSessionMessage(ctx context.Context, user *auth.AuthUser, sessionID string, in agent.EnqueueSessionMessageRequest, execOpts agent.RunExecutionOptions) (agent.SessionQueueItem, agent.SessionQueueResponse, error)
	UpdateSessionQueueItem(ctx context.Context, user *auth.AuthUser, sessionID string, itemID string, in agent.UpdateSessionQueueItemRequest) (agent.SessionQueueItem, agent.SessionQueueResponse, error)
	DeleteSessionQueueItem(ctx context.Context, user *auth.AuthUser, sessionID string, itemID string) (agent.SessionQueueResponse, error)
	ClearSessionQueue(ctx context.Context, user *auth.AuthUser, sessionID string) (agent.SessionQueueResponse, error)
}

type agentSSEWriter struct {
	mu  sync.Mutex
	sse *sseWriter
}

func newAgentSSEWriter(c *gin.Context) *agentSSEWriter {
	return &agentSSEWriter{sse: beginSSEWithHeartbeat(c, 0)}
}

func (w *agentSSEWriter) send(event string, payload any) bool {
	return w.sendWithID("", event, payload)
}

func (w *agentSSEWriter) sendWithID(id string, event string, payload any) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.sse == nil || w.sse.reqCtx.Err() != nil {
		return false
	}
	return w.sse.sendWithID(id, event, payload)
}

func (w *agentSSEWriter) sendEphemeral(event string, payload any) bool {
	return w.sendWithID("", event, payload)
}

func (w *agentSSEWriter) sendKeepAlive() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.sse == nil {
		return false
	}
	return w.sse.sendComment("keep-alive")
}

func (w *agentSSEWriter) Close() {
	if w == nil || w.sse == nil {
		return
	}
	w.sse.Close()
}

type AgentHandler struct {
	baseHandler
	runtime              *agent.RuntimeService
	streamRuntime        agentStreamRuntime
	confirmRuntime       agentConfirmRuntime
	runCreator           agentRunCreator
	steerQueueRuntime    agentSteerQueueRuntime
	governor             *middleware.AIGovernor
	sseKeepAliveInterval time.Duration
	sseReconcileInterval time.Duration
	recorderMu           sync.RWMutex
	errorRecorder        observability.ErrorRecorder
}

func NewAgentHandler(runtime *agent.RuntimeService, authenticator *auth.Authenticator, isProd bool) *AgentHandler {
	return &AgentHandler{
		baseHandler:          newBaseHandler(authenticator, isProd),
		runtime:              runtime,
		streamRuntime:        runtime,
		confirmRuntime:       runtime,
		runCreator:           runtime,
		steerQueueRuntime:    runtime,
		sseKeepAliveInterval: defaultAgentSSEKeepAliveInterval,
		sseReconcileInterval: defaultAgentSSEReconcileInterval,
	}
}

// SetGovernor attaches the multi-dimensional AI quota & concurrency governance middleware.
func (h *AgentHandler) SetGovernor(gov *middleware.AIGovernor) {
	if h == nil {
		return
	}
	h.governor = gov
}

// SetErrorRecorder attaches an optional observability.ErrorRecorder for SSE stream errors.
func (h *AgentHandler) SetErrorRecorder(recorder observability.ErrorRecorder) {
	if h == nil {
		return
	}
	h.recorderMu.Lock()
	h.errorRecorder = recorder
	h.recorderMu.Unlock()
}

func (h *AgentHandler) getErrorRecorder() observability.ErrorRecorder {
	if h != nil {
		h.recorderMu.RLock()
		rec := h.errorRecorder
		h.recorderMu.RUnlock()
		if rec != nil {
			return rec
		}
	}
	return observability.DefaultErrorRecorder()
}

func (h *AgentHandler) governMiddleware(endpoint string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if h.governor != nil {
			h.governor.Middleware(endpoint)(c)
			return
		}
		c.Next()
	}
}

func (h *AgentHandler) governMiddlewareAsync(endpoint string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if h.governor != nil {
			h.governor.MiddlewareAsync(endpoint)(c)
			return
		}
		c.Next()
	}
}

func (h *AgentHandler) governEnqueueMiddleware(endpoint string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if h.governor != nil {
			h.governor.MiddlewareEnqueueCheck(endpoint)(c)
			return
		}
		c.Next()
	}
}

func combineSlotReleases(fns ...func()) func() {
	var once sync.Once
	return func() {
		once.Do(func() {
			for _, fn := range fns {
				if fn != nil {
					fn()
				}
			}
		})
	}
}

func (h *AgentHandler) getStreamRuntime() agentStreamRuntime {
	if h.streamRuntime != nil {
		return h.streamRuntime
	}
	return h.runtime
}

func (h *AgentHandler) getConfirmRuntime() agentConfirmRuntime {
	if h.confirmRuntime != nil {
		return h.confirmRuntime
	}
	return h.runtime
}

func (h *AgentHandler) getSteerQueueRuntime() agentSteerQueueRuntime {
	if h.steerQueueRuntime != nil {
		return h.steerQueueRuntime
	}
	return h.runtime
}

func (h *AgentHandler) RegisterRoutes(api *gin.RouterGroup) {
	requireAuth := h.authenticator.RequireAuth()

	g := api.Group("/agent", requireAuth)
	{
		// Sessions
		g.POST("/sessions", h.createSession)
		g.GET("/sessions", h.listSessions)
		g.GET("/sessions/:sessionId", h.getSessionDetail)
		g.PATCH("/sessions/:sessionId", h.renameSession)
		g.DELETE("/sessions/:sessionId", h.archiveSession)

		// Runs & Event Stream (JSON / SSE)
		g.GET("/runs", h.listRuns)
		g.POST("/runs", h.governMiddlewareAsync("agent.run"), h.createRun)
		g.POST("/sessions/:sessionId/runs", h.governMiddlewareAsync("agent.run"), h.createSessionRun)
		g.GET("/runs/:runId", h.getRunDetail)
		g.GET("/runs/:runId/events", h.streamRunEvents)
		g.POST("/runs/:runId/steer", h.steerRun)
		g.POST("/runs/:runId/cancel", h.cancelRun)
		g.POST("/runs/:runId/retry", h.governMiddlewareAsync("agent.run"), h.retryRun)

		// Session-level Follow-up Queue
		g.GET("/sessions/:sessionId/queue", h.listSessionQueue)
		g.POST("/sessions/:sessionId/queue", h.governEnqueueMiddleware("agent.run"), h.enqueueSessionMessage)
		g.PATCH("/sessions/:sessionId/queue/:itemId", h.updateSessionQueueItem)
		g.DELETE("/sessions/:sessionId/queue/:itemId", h.deleteSessionQueueItem)
		g.DELETE("/sessions/:sessionId/queue", h.clearSessionQueue)

		// HITL Pending Actions & Deterministic Card Tool Invocation
		g.POST("/sessions/:sessionId/actions/invoke", h.governMiddleware("agent.action.invoke"), h.invokeCardTool)
		g.GET("/actions", h.listActions)
		g.GET("/actions/:actionId", h.getAction)
		g.POST("/actions/:actionId/confirm", h.governMiddlewareAsync("agent.action.confirm"), h.confirmAction)
		g.POST("/actions/:actionId/cancel", h.cancelAction)

		// Audit Logs
		g.GET("/audit-logs", h.listAuditLogs)

		// Scheduled Workflows
		g.GET("/workflows/templates", h.listWorkflowTemplates)
		g.GET("/workflows", h.listWorkflows)
		g.POST("/workflows", h.createWorkflow)
		g.PATCH("/workflows/:workflowId", h.updateWorkflow)
		g.POST("/workflows/:workflowId/toggle", h.toggleWorkflow)
		g.DELETE("/workflows/:workflowId", h.deleteWorkflow)
		g.GET("/workflows/:workflowId/runs", h.listWorkflowRuns)
		g.POST("/workflows/:workflowId/trigger", h.governMiddlewareAsync(agent.AgentRunEndpointWorkflowManual), h.triggerWorkflowNow)
	}
}

func (h *AgentHandler) createSession(c *gin.Context) {
	user := h.currentUser(c)
	var in agent.CreateSessionRequest
	if !h.bindJSON(c, &in, true) {
		return
	}
	session, err := h.runtime.CreateSession(c.Request.Context(), user, in)
	h.writeJSON(c, http.StatusCreated, gin.H{"session": session}, err)
}

func (h *AgentHandler) listSessions(c *gin.Context) {
	user := h.currentUser(c)
	var studentID *string
	if raw := strings.TrimSpace(c.Query("studentId")); raw != "" {
		studentID = &raw
	}
	query := strings.TrimSpace(c.Query("q"))
	limit := parsePositiveIntQuery(c, "limit", 30)
	sessions, err := h.runtime.ListSessions(c.Request.Context(), user, studentID, query, limit)
	h.writeJSON(c, http.StatusOK, gin.H{"sessions": sessions}, err)
}

func (h *AgentHandler) renameSession(c *gin.Context) {
	user := h.currentUser(c)
	sessionID := strings.TrimSpace(c.Param("sessionId"))
	var in agent.UpdateSessionRequest
	if !h.bindJSON(c, &in, false) {
		return
	}
	session, err := h.runtime.RenameSession(c.Request.Context(), user, sessionID, in.Title)
	h.writeJSON(c, http.StatusOK, gin.H{"session": session}, err)
}

func (h *AgentHandler) getSessionDetail(c *gin.Context) {
	user := h.currentUser(c)
	sessionID := strings.TrimSpace(c.Param("sessionId"))
	detail, err := h.runtime.GetSessionDetail(c.Request.Context(), user, sessionID)
	h.writeJSON(c, http.StatusOK, detail, err)
}

func (h *AgentHandler) archiveSession(c *gin.Context) {
	user := h.currentUser(c)
	sessionID := strings.TrimSpace(c.Param("sessionId"))
	session, err := h.runtime.ArchiveSession(c.Request.Context(), user, sessionID)
	h.writeJSON(c, http.StatusOK, gin.H{"session": session}, err)
}

func (h *AgentHandler) createRun(c *gin.Context) {
	h.handleCreateRun(c, "")
}

func (h *AgentHandler) createSessionRun(c *gin.Context) {
	h.handleCreateRun(c, strings.TrimSpace(c.Param("sessionId")))
}

func (h *AgentHandler) handleCreateRun(c *gin.Context, sessionIDOverride string) {
	user := h.currentUser(c)
	var in agent.CreateRunRequest
	if !h.bindJSONWithLimit(c, &in, false, apierror.LargePayloadMaxJSONBodyBytes) {
		return
	}
	if sessionIDOverride != "" {
		in.SessionID = sessionIDOverride
	}

	sanitizedAttachments, imgErr := ai.ResolveEffectiveImageAttachments(in.ImageDataURL, in.Attachments)
	if imgErr != nil {
		h.writeError(c, imgErr)
		return
	}
	in.Attachments = sanitizedAttachments
	if len(sanitizedAttachments) > 0 {
		in.ImageDataURL = sanitizedAttachments[0].DataURL
	} else {
		in.ImageDataURL = ""
	}

	var providerID ai.ProviderID
	if trimmedProvider := strings.TrimSpace(in.Provider); trimmedProvider != "" {
		norm, ok := ai.NormalizeProviderID(trimmedProvider)
		if !ok {
			h.writeError(c, apierror.BadRequest("INVALID_PROVIDER", "不支持的模型提供商。"))
			return
		}
		providerID = norm
		in.Provider = string(norm)
	}

	runCreator := h.runCreator
	if runCreator == nil {
		runCreator = h.runtime
	}
	releaseSlot, slotErr := runCreator.TryReserveRunSlot(user.ID)
	if slotErr != nil {
		c.Header("Retry-After", "5")
		h.writeError(c, slotErr)
		return
	}

	res, err := runCreator.CreateRun(c.Request.Context(), user, in)
	if err != nil {
		releaseSlot()
		h.writeError(c, err)
		return
	}

	allowFallback := true
	if in.AllowFallback != nil {
		allowFallback = *in.AllowFallback
	}
	releaseGovSlot := middleware.TakeAIGovernorRelease(c)
	combinedRelease := combineSlotReleases(releaseSlot, releaseGovSlot)
	runCreator.ScheduleRunWithSlot(res.Run.ID, user, agent.RunExecutionOptions{
		Provider:      providerID,
		Model:         strings.TrimSpace(in.Model),
		APIKey:        strings.TrimSpace(in.APIKey),
		BaseURL:       strings.TrimSpace(in.BaseURL),
		AllowFallback: allowFallback,
		MaxSteps:      in.MaxSteps,
		AgentContext:  in.AgentContext,
		RequestID:     observability.RequestIDFromGin(c),
		RequireBYOK:   ai.IsRequireBYOK(c.Request.Context()),
		ForceMock:     ai.IsForceMock(c.Request.Context()),
	}, combinedRelease)

	c.JSON(http.StatusAccepted, res)
}

func (h *AgentHandler) getRunDetail(c *gin.Context) {
	user := h.currentUser(c)
	runID := strings.TrimSpace(c.Param("runId"))
	afterSeq := parseNonNegativeIntQuery(c, "afterSeq", 0)
	detail, err := h.runtime.GetRunDetail(c.Request.Context(), user, runID, afterSeq)
	h.writeJSON(c, http.StatusOK, detail, err)
}

func resolveStreamResumeCursor(c *gin.Context) (afterSeq int, ephemeralAfterSeq uint64) {
	afterSeq = parseNonNegativeIntQuery(c, "afterSeq", 0)
	if c == nil || c.Request == nil {
		return afterSeq, 0
	}
	rawLastID := strings.TrimSpace(c.GetHeader("Last-Event-ID"))
	if rawLastID == "" {
		return afterSeq, 0
	}
	if suffix, ok := strings.CutPrefix(rawLastID, "ephemeral:"); ok {
		if parsed, err := strconv.ParseUint(strings.TrimSpace(suffix), 10, 64); err == nil && parsed > 0 {
			ephemeralAfterSeq = parsed
		}
		return afterSeq, ephemeralAfterSeq
	}
	if parsed, err := strconv.Atoi(rawLastID); err == nil && parsed >= 0 {
		if parsed > afterSeq {
			afterSeq = parsed
		}
	}
	return afterSeq, 0
}

func sendAgentStreamEvent(sse *agentSSEWriter, ev agent.RunDeltaStreamEvent) bool {
	send := func(eventName string) bool {
		if ev.Seq > 0 {
			return sse.sendWithID("ephemeral:"+strconv.FormatUint(ev.Seq, 10), eventName, ev)
		}
		return sse.sendEphemeral(eventName, ev)
	}
	switch ev.NormalizedEventType() {
	case agent.StreamEventTypeCardPreview:
		if ev.CardPreview != nil {
			return send(agent.StreamEventTypeCardPreview)
		}
	case agent.StreamEventTypeCitationDelta:
		if len(ev.Citations) > 0 {
			return send(agent.StreamEventTypeCitationDelta)
		}
	case agent.StreamEventTypeRunSteered:
		if ev.RunSteered != nil {
			return send(agent.StreamEventTypeRunSteered)
		}
	default:
		if ev.Delta != "" {
			return send(agent.StreamEventTypeDelta)
		}
	}
	return true
}

func (h *AgentHandler) streamRunEvents(c *gin.Context) {
	user := h.currentUser(c)
	runID := strings.TrimSpace(c.Param("runId"))
	afterSeq, ephemeralAfterSeq := resolveStreamResumeCursor(c)
	sr := h.getStreamRuntime()

	wantsSSE := wantsSSEStream(c, false)
	var notifyCh <-chan struct{}
	var deltaCh <-chan agent.RunDeltaStreamEvent
	if wantsSSE {
		var unsub func()
		notifyCh, unsub = sr.SubscribeRun(runID)
		defer unsub()

		var unsubDelta func()
		deltaCh, unsubDelta = sr.SubscribeRunDeltaStream(runID)
		defer unsubDelta()
	}

	initial, err := sr.GetRunDetail(c.Request.Context(), user, runID, afterSeq)
	if err != nil {
		h.writeError(c, err)
		return
	}

	if !wantsSSE {
		c.JSON(http.StatusOK, initial)
		return
	}

	sse := newAgentSSEWriter(c)
	defer sse.Close()
	if !sse.sendEphemeral("snapshot", gin.H{
		"run":            initial.Run,
		"pendingActions": initial.PendingActions,
		"lastSeq":        initial.LastSeq,
	}) {
		return
	}

	cursor := afterSeq
	for _, step := range initial.Steps {
		if !sse.sendWithID(strconv.Itoa(step.Seq), "step", step) {
			return
		}
		if step.Seq > cursor {
			cursor = step.Seq
		}
	}

	if isAgentRunTerminalOrPaused(initial.Run.Status) {
		lastSeqID := strconv.Itoa(initial.LastSeq)
		sse.sendWithID(lastSeqID, "sync", initial)
		sse.sendWithID(lastSeqID, "done", gin.H{
			"runId":   initial.Run.ID,
			"status":  initial.Run.Status,
			"lastSeq": initial.LastSeq,
		})
		return
	}

	var lastEphemeralSeq uint64
	if ephemeralAfterSeq > 0 {
		lastEphemeralSeq = ephemeralAfterSeq
		needReplaySync := false
		if statusReplayer, ok := sr.(agentEventReplayStatusRuntime); ok {
			replayRes := statusReplayer.ReplayRunStreamEventsWithStatus(runID, ephemeralAfterSeq)
			for _, replayed := range replayRes.Events {
				if replayed.Seq <= lastEphemeralSeq {
					continue
				}
				if !sendAgentStreamEvent(sse, replayed) {
					return
				}
				lastEphemeralSeq = replayed.Seq
				if replayed.RequiresSync {
					needReplaySync = true
				}
			}
			if replayRes.Missed || replayRes.OversizeDropped {
				needReplaySync = true
			}
		} else if replayer, ok := sr.(agentEventReplayRuntime); ok {
			replayedEvents := replayer.ReplayRunStreamEvents(runID, ephemeralAfterSeq)
			if len(replayedEvents) == 0 {
				needReplaySync = true
			}
			for _, replayed := range replayedEvents {
				if replayed.Seq <= lastEphemeralSeq {
					continue
				}
				if !sendAgentStreamEvent(sse, replayed) {
					return
				}
				lastEphemeralSeq = replayed.Seq
				if replayed.RequiresSync {
					needReplaySync = true
				}
			}
		} else {
			needReplaySync = true
		}
		if needReplaySync {
			if !sse.sendWithID(strconv.Itoa(initial.LastSeq), "sync", initial) {
				return
			}
		}
	}

	keepAliveInterval := h.sseKeepAliveInterval
	if keepAliveInterval <= 0 {
		keepAliveInterval = defaultAgentSSEKeepAliveInterval
	}
	reconcileInterval := h.sseReconcileInterval
	if reconcileInterval <= 0 {
		reconcileInterval = defaultAgentSSEReconcileInterval
	}

	keepAliveTicker := time.NewTicker(keepAliveInterval)
	defer keepAliveTicker.Stop()

	reconcileTicker := time.NewTicker(reconcileInterval)
	defer reconcileTicker.Stop()

	drainPendingDeltas := func() {
		for {
			select {
			case ev, ok := <-deltaCh:
				if !ok {
					return
				}
				if ev.Seq > 0 && ev.Seq <= lastEphemeralSeq {
					continue
				}
				if !sendAgentStreamEvent(sse, ev) {
					return
				}
				if ev.Seq > lastEphemeralSeq {
					lastEphemeralSeq = ev.Seq
				}
			default:
				return
			}
		}
	}

	for {
		forceSync := false
		select {
		case <-c.Request.Context().Done():
			return
		case <-keepAliveTicker.C:
			if !sse.sendKeepAlive() {
				return
			}
			continue
		case ev, ok := <-deltaCh:
			if !ok {
				continue
			}
			if ev.Seq == 0 || ev.Seq > lastEphemeralSeq {
				if !sendAgentStreamEvent(sse, ev) {
					return
				}
				if ev.Seq > lastEphemeralSeq {
					lastEphemeralSeq = ev.Seq
				}
			}
			if !ev.RequiresSync {
				continue
			}
			forceSync = true
		case <-notifyCh:
		case <-reconcileTicker.C:
		}

		var detail agent.RunDetailResponse
		var fetchErr error
		if forceSync {
			detail, fetchErr = sr.GetRunDetail(c.Request.Context(), user, runID, cursor)
		} else {
			detail, fetchErr = sr.GetRunStreamUpdate(c.Request.Context(), user, runID, cursor)
		}
		if fetchErr != nil {
			if c.Request.Context().Err() != nil {
				return
			}
			status, code, msg := agent.ExtractErrorInfo(fetchErr)
			if code == "" {
				code = "STREAM_ERROR"
			}
			if msg == "" {
				msg = fetchErr.Error()
			}
			safeMsg := observability.RedactString(strings.TrimSpace(msg), observability.DefaultMaxMsgBytes)
			observability.MarkStreamError(c, code, safeMsg)

			reqID := observability.RequestIDFromGin(c)
			route := c.FullPath()
			if route == "" && c.Request != nil && c.Request.URL != nil {
				route = observability.RedactURL(c.Request.URL.Path, 256)
			}
			method := ""
			if c.Request != nil {
				method = c.Request.Method
			}
			userRole := "anonymous"
			schoolID := ""
			if user != nil {
				userRole = user.Role
				schoolID = strings.TrimSpace(user.SchoolID)
			}
			slog.Default().LogAttrs(c.Request.Context(), slog.LevelError, "agent_stream_error",
				slog.String("request_id", reqID),
				slog.String("trace_id", reqID),
				slog.String("method", method),
				slog.String("route", route),
				slog.String("user_role", userRole),
				slog.String("school_id", schoolID),
				slog.String("run_id", runID),
				slog.Bool("force_sync", forceSync),
				slog.Int("error_status", status),
				slog.String("error_code", code),
				slog.String("error", safeMsg),
			)
			if rec := h.getErrorRecorder(); rec != nil {
				rec.RecordBackendError(c.Request.Context(), observability.ServerErrorRecord{
					SchoolID:       schoolID,
					RequestID:      reqID,
					ErrorType:      code,
					Message:        safeMsg,
					Route:          route,
					Role:           userRole,
					HTTPStatus:     c.Writer.Status(),
					ReleaseVersion: observability.CurrentReleaseVersion(),
					Metadata: map[string]any{
						"stream_error": true,
						"method":       method,
						"run_id":       runID,
						"force_sync":   forceSync,
						"error_status": status,
						"error_code":   code,
					},
				})
			}

			clientMsg := safeMsg
			if h.isProduction && (status == 0 || status >= http.StatusInternalServerError) {
				clientMsg = "服务暂时不可用，请稍后重试。"
			}
			sse.send("error", gin.H{
				"error": gin.H{
					"code":      code,
					"message":   clientMsg,
					"requestId": reqID,
				},
			})
			return
		}
		isTerminalOrPaused := isAgentRunTerminalOrPaused(detail.Run.Status)
		if isTerminalOrPaused {
			drainPendingDeltas()
		}
		for _, step := range detail.Steps {
			if !sse.sendWithID(strconv.Itoa(step.Seq), "step", step) {
				return
			}
			if step.Seq > cursor {
				cursor = step.Seq
			}
		}
		if forceSync && !isTerminalOrPaused {
			if !sse.sendWithID(strconv.Itoa(detail.LastSeq), "sync", detail) {
				return
			}
		}
		if isTerminalOrPaused {
			lastSeqID := strconv.Itoa(detail.LastSeq)
			sse.sendWithID(lastSeqID, "sync", detail)
			sse.sendWithID(lastSeqID, "done", gin.H{
				"runId":   detail.Run.ID,
				"status":  detail.Run.Status,
				"lastSeq": detail.LastSeq,
			})
			return
		}
	}
}

func (h *AgentHandler) listRuns(c *gin.Context) {
	user := h.currentUser(c)
	status := strings.TrimSpace(c.Query("status"))
	sessionID := strings.TrimSpace(c.Query("sessionId"))
	var studentID *string
	if raw := strings.TrimSpace(c.Query("studentId")); raw != "" {
		studentID = &raw
	}
	limit := parsePositiveIntQuery(c, "limit", 20)
	res, err := h.runtime.ListRuns(c.Request.Context(), user, status, sessionID, studentID, limit)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AgentHandler) retryRun(c *gin.Context) {
	user := h.currentUser(c)
	runID := strings.TrimSpace(c.Param("runId"))
	var in agent.RetryRunRequest
	if !h.bindJSON(c, &in, true) {
		return
	}

	var providerID ai.ProviderID
	if trimmedProvider := strings.TrimSpace(in.Provider); trimmedProvider != "" {
		norm, ok := ai.NormalizeProviderID(trimmedProvider)
		if !ok {
			h.writeError(c, apierror.BadRequest("INVALID_PROVIDER", "不支持的模型提供商。"))
			return
		}
		providerID = norm
		in.Provider = string(norm)
	}

	releaseSlot, slotErr := h.runtime.TryReserveRunSlot(user.ID)
	if slotErr != nil {
		c.Header("Retry-After", "5")
		h.writeError(c, slotErr)
		return
	}

	res, err := h.runtime.RetryRun(c.Request.Context(), user, runID, in)
	if err != nil {
		releaseSlot()
		h.writeError(c, err)
		return
	}

	if providerID == "" && res.Run.Provider != nil && strings.TrimSpace(*res.Run.Provider) != "" {
		if norm, ok := ai.NormalizeProviderID(*res.Run.Provider); ok {
			providerID = norm
		}
	}
	model := strings.TrimSpace(in.Model)
	if model == "" && res.Run.Model != nil {
		model = strings.TrimSpace(*res.Run.Model)
	}
	allowFallback := true
	if in.AllowFallback != nil {
		allowFallback = *in.AllowFallback
	}
	releaseGovSlot := middleware.TakeAIGovernorRelease(c)
	combinedRelease := combineSlotReleases(releaseSlot, releaseGovSlot)
	h.runtime.ScheduleRunWithSlot(res.Run.ID, user, agent.RunExecutionOptions{
		Provider:      providerID,
		Model:         model,
		APIKey:        strings.TrimSpace(in.APIKey),
		BaseURL:       strings.TrimSpace(in.BaseURL),
		AllowFallback: allowFallback,
		MaxSteps:      in.MaxSteps,
		AgentContext:  in.AgentContext,
		RequestID:     observability.RequestIDFromGin(c),
		RequireBYOK:   ai.IsRequireBYOK(c.Request.Context()),
		ForceMock:     ai.IsForceMock(c.Request.Context()),
	}, combinedRelease)

	c.JSON(http.StatusAccepted, res)
}

func (h *AgentHandler) cancelRun(c *gin.Context) {
	user := h.currentUser(c)
	runID := strings.TrimSpace(c.Param("runId"))
	run, err := h.runtime.CancelRun(c.Request.Context(), user, runID)
	h.writeJSON(c, http.StatusOK, gin.H{"run": run}, err)
}

func (h *AgentHandler) steerRun(c *gin.Context) {
	user := h.currentUser(c)
	runID := strings.TrimSpace(c.Param("runId"))
	var in agent.SteerRunRequest
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.getSteerQueueRuntime().SteerRun(c.Request.Context(), user, runID, in)
	if err != nil {
		h.writeError(c, err)
		return
	}
	status := http.StatusAccepted
	if res.Status == "terminal" {
		status = http.StatusOK
	}
	c.JSON(status, res)
}

func (h *AgentHandler) listSessionQueue(c *gin.Context) {
	user := h.currentUser(c)
	sessionID := strings.TrimSpace(c.Param("sessionId"))
	res, err := h.getSteerQueueRuntime().ListSessionQueue(c.Request.Context(), user, sessionID)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AgentHandler) enqueueSessionMessage(c *gin.Context) {
	user := h.currentUser(c)
	sessionID := strings.TrimSpace(c.Param("sessionId"))
	var in agent.EnqueueSessionMessageRequest
	if !h.bindJSONWithLimit(c, &in, false, apierror.LargePayloadMaxJSONBodyBytes) {
		return
	}

	var providerID ai.ProviderID
	if trimmedProvider := strings.TrimSpace(in.Provider); trimmedProvider != "" {
		norm, ok := ai.NormalizeProviderID(trimmedProvider)
		if !ok {
			h.writeError(c, apierror.BadRequest("INVALID_PROVIDER", "不支持的模型提供商。"))
			return
		}
		providerID = norm
		in.Provider = string(norm)
	}

	allowFallback := true
	if in.AllowFallback != nil {
		allowFallback = *in.AllowFallback
	}
	execOpts := agent.RunExecutionOptions{
		Provider:      providerID,
		Model:         strings.TrimSpace(in.Model),
		APIKey:        strings.TrimSpace(in.APIKey),
		BaseURL:       strings.TrimSpace(in.BaseURL),
		AllowFallback: allowFallback,
		MaxSteps:      in.MaxSteps,
		AgentContext:  in.AgentContext,
		RequestID:     observability.RequestIDFromGin(c),
		RequireBYOK:   ai.IsRequireBYOK(c.Request.Context()),
		ForceMock:     ai.IsForceMock(c.Request.Context()),
	}

	item, queueResp, err := h.getSteerQueueRuntime().EnqueueSessionMessage(c.Request.Context(), user, sessionID, in, execOpts)
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{
		"item":      item,
		"sessionId": queueResp.SessionID,
		"maxSize":   queueResp.MaxSize,
		"items":     queueResp.Items,
	})
}

func (h *AgentHandler) updateSessionQueueItem(c *gin.Context) {
	user := h.currentUser(c)
	sessionID := strings.TrimSpace(c.Param("sessionId"))
	itemID := strings.TrimSpace(c.Param("itemId"))
	var in agent.UpdateSessionQueueItemRequest
	if !h.bindJSON(c, &in, false) {
		return
	}
	item, queueResp, err := h.getSteerQueueRuntime().UpdateSessionQueueItem(c.Request.Context(), user, sessionID, itemID, in)
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"item":      item,
		"sessionId": queueResp.SessionID,
		"maxSize":   queueResp.MaxSize,
		"items":     queueResp.Items,
	})
}

func (h *AgentHandler) deleteSessionQueueItem(c *gin.Context) {
	user := h.currentUser(c)
	sessionID := strings.TrimSpace(c.Param("sessionId"))
	itemID := strings.TrimSpace(c.Param("itemId"))
	res, err := h.getSteerQueueRuntime().DeleteSessionQueueItem(c.Request.Context(), user, sessionID, itemID)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AgentHandler) clearSessionQueue(c *gin.Context) {
	user := h.currentUser(c)
	sessionID := strings.TrimSpace(c.Param("sessionId"))
	res, err := h.getSteerQueueRuntime().ClearSessionQueue(c.Request.Context(), user, sessionID)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AgentHandler) invokeCardTool(c *gin.Context) {
	user := h.currentUser(c)
	if err := h.runtime.CheckExamAILock(c.Request.Context(), user); err != nil {
		h.writeError(c, err)
		return
	}
	sessionID := strings.TrimSpace(c.Param("sessionId"))
	var in agent.InvokeCardToolRequest
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.runtime.InvokeCardTool(c.Request.Context(), user, sessionID, in, observability.RequestIDFromGin(c))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AgentHandler) listActions(c *gin.Context) {
	user := h.currentUser(c)
	status := strings.TrimSpace(c.Query("status"))
	runID := strings.TrimSpace(c.Query("runId"))
	limit := parsePositiveIntQuery(c, "limit", 50)
	actions, err := h.runtime.ListPendingActions(c.Request.Context(), user, status, runID, limit)
	h.writeJSON(c, http.StatusOK, gin.H{"actions": actions}, err)
}

func (h *AgentHandler) getAction(c *gin.Context) {
	user := h.currentUser(c)
	actionID := strings.TrimSpace(c.Param("actionId"))
	action, err := h.runtime.GetPendingAction(c.Request.Context(), user, actionID)
	h.writeJSON(c, http.StatusOK, gin.H{"action": action}, err)
}

func (h *AgentHandler) confirmAction(c *gin.Context) {
	user := h.currentUser(c)
	cr := h.getConfirmRuntime()
	if err := cr.CheckExamAILock(c.Request.Context(), user); err != nil {
		h.writeError(c, err)
		return
	}
	actionID := strings.TrimSpace(c.Param("actionId"))
	var in agent.ConfirmActionRequest
	if !h.bindJSON(c, &in, true) {
		return
	}
	userID := ""
	if user != nil {
		userID = user.ID
	}
	releaseSlot, slotErr := cr.TryReserveRunSlot(userID)
	if slotErr != nil {
		c.Header("Retry-After", "5")
		h.writeError(c, slotErr)
		return
	}
	slotHandedOff := false
	defer func() {
		if !slotHandedOff && releaseSlot != nil {
			releaseSlot()
		}
	}()

	outcome, err := cr.ConfirmAction(c.Request.Context(), user, actionID, in)
	if err != nil {
		h.writeError(c, err)
		return
	}
	if outcome.ShouldResumeRun && outcome.Run.ID != "" {
		releaseGovSlot := middleware.TakeAIGovernorRelease(c)
		combinedRelease := combineSlotReleases(releaseSlot, releaseGovSlot)
		slotHandedOff = true
		cr.ScheduleRunWithSlot(outcome.Run.ID, user, agent.RunExecutionOptions{
			RequestID:   observability.RequestIDFromGin(c),
			RequireBYOK: ai.IsRequireBYOK(c.Request.Context()),
			ForceMock:   ai.IsForceMock(c.Request.Context()),
		}, combinedRelease)
	}
	c.JSON(http.StatusOK, outcome)
}

func (h *AgentHandler) cancelAction(c *gin.Context) {
	user := h.currentUser(c)
	actionID := strings.TrimSpace(c.Param("actionId"))
	var in agent.CancelActionRequest
	if !h.bindJSON(c, &in, true) {
		return
	}
	outcome, err := h.runtime.CancelAction(c.Request.Context(), user, actionID, in)
	h.writeJSON(c, http.StatusOK, outcome, err)
}

func (h *AgentHandler) listAuditLogs(c *gin.Context) {
	user := h.currentUser(c)
	runID := strings.TrimSpace(c.Query("runId"))
	pendingActionID := strings.TrimSpace(c.Query("pendingActionId"))
	limit := parsePositiveIntQuery(c, "limit", 50)
	logs, err := h.runtime.ListAuditLogs(c.Request.Context(), user, runID, pendingActionID, limit)
	h.writeJSON(c, http.StatusOK, gin.H{"logs": logs}, err)
}

func (h *AgentHandler) listWorkflowTemplates(c *gin.Context) {
	user := h.currentUser(c)
	templates, err := h.runtime.ListWorkflowTemplates(user)
	h.writeJSON(c, http.StatusOK, gin.H{"templates": templates}, err)
}

func (h *AgentHandler) listWorkflows(c *gin.Context) {
	user := h.currentUser(c)
	var studentID *string
	if raw := strings.TrimSpace(c.Query("studentId")); raw != "" {
		studentID = &raw
	}
	workflows, err := h.runtime.ListWorkflows(c.Request.Context(), user, studentID)
	if err != nil {
		h.writeError(c, err)
		return
	}
	templates, _ := h.runtime.ListWorkflowTemplates(user)
	c.JSON(http.StatusOK, gin.H{
		"workflows": workflows,
		"templates": templates,
	})
}

func (h *AgentHandler) createWorkflow(c *gin.Context) {
	user := h.currentUser(c)
	var in agent.CreateWorkflowRequest
	if !h.bindJSON(c, &in, false) {
		return
	}
	workflow, err := h.runtime.CreateWorkflow(c.Request.Context(), user, in)
	h.writeJSON(c, http.StatusCreated, gin.H{"workflow": workflow}, err)
}

func (h *AgentHandler) updateWorkflow(c *gin.Context) {
	user := h.currentUser(c)
	workflowID := strings.TrimSpace(c.Param("workflowId"))
	var in agent.UpdateWorkflowRequest
	if !h.bindJSON(c, &in, false) {
		return
	}
	workflow, err := h.runtime.UpdateWorkflow(c.Request.Context(), user, workflowID, in)
	h.writeJSON(c, http.StatusOK, gin.H{"workflow": workflow}, err)
}

func (h *AgentHandler) toggleWorkflow(c *gin.Context) {
	user := h.currentUser(c)
	workflowID := strings.TrimSpace(c.Param("workflowId"))
	var in agent.ToggleWorkflowRequest
	if !h.bindJSON(c, &in, false) {
		return
	}
	workflow, err := h.runtime.ToggleWorkflow(c.Request.Context(), user, workflowID, in.Enabled)
	h.writeJSON(c, http.StatusOK, gin.H{"workflow": workflow}, err)
}

func (h *AgentHandler) deleteWorkflow(c *gin.Context) {
	user := h.currentUser(c)
	workflowID := strings.TrimSpace(c.Param("workflowId"))
	err := h.runtime.DeleteWorkflow(c.Request.Context(), user, workflowID)
	h.writeJSON(c, http.StatusOK, gin.H{"deleted": true}, err)
}

func (h *AgentHandler) listWorkflowRuns(c *gin.Context) {
	user := h.currentUser(c)
	workflowID := strings.TrimSpace(c.Param("workflowId"))
	limit := parsePositiveIntQuery(c, "limit", 20)
	runs, err := h.runtime.ListWorkflowRuns(c.Request.Context(), user, workflowID, limit)
	h.writeJSON(c, http.StatusOK, gin.H{"runs": runs}, err)
}

func (h *AgentHandler) triggerWorkflowNow(c *gin.Context) {
	user := h.currentUser(c)
	workflowID := strings.TrimSpace(c.Param("workflowId"))
	releaseGovSlot := middleware.TakeAIGovernorRelease(c)
	res, err := h.runtime.TriggerWorkflowNow(c.Request.Context(), user, workflowID, agent.RunExecutionOptions{
		AllowFallback: true,
		RequestID:     observability.RequestIDFromGin(c),
		RequireBYOK:   ai.IsRequireBYOK(c.Request.Context()),
		ForceMock:     ai.IsForceMock(c.Request.Context()),
		Endpoint:      agent.AgentRunEndpointWorkflowManual,
	}, releaseGovSlot)
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.JSON(http.StatusAccepted, res)
}

func isAgentRunTerminalOrPaused(status string) bool {
	switch status {
	case "completed", "failed", "cancelled", "timed_out", "awaiting_confirmation":
		return true
	default:
		return false
	}
}
