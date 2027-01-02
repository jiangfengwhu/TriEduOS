package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"math"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

const (
	defaultAITestRateLimit = 10
	defaultAIChatRateLimit = 30
	defaultAIRateWindow    = time.Minute
)

type aiTutorStreamer interface {
	PrepareTutorTurn(ctx context.Context, student *auth.AuthUser, sessionID string, in service.SendTutorMessageInput) (*service.PreparedTutorTurn, error)
	SendTutorMessageStream(ctx context.Context, student *auth.AuthUser, turn *service.PreparedTutorTurn, onDelta ai.DeltaCallback) (service.SendTutorMessageResponse, error)
}

type AIHandler struct {
	baseHandler
	svc                   *service.AIService
	tutorStreamer         aiTutorStreamer
	schoolSettingsSvc     *service.SchoolAISettingsService
	customInstructionsSvc *service.AICustomInstructionsService
	meteringStore         repository.AIMeteringStore
	meteringSvc           *service.AIMeteringService
	billingSvc            *service.BillingService
	now                   func() time.Time
	testLimiter           atomic.Pointer[middleware.BoundedRateLimiter]
	chatLimiter           atomic.Pointer[middleware.BoundedRateLimiter]
	governor              *middleware.AIGovernor
	recorderMu            sync.RWMutex
	errorRecorder         observability.ErrorRecorder
}

func NewAIHandler(svc *service.AIService, authenticator *auth.Authenticator, isProd bool) *AIHandler {
	h := &AIHandler{
		baseHandler:   newBaseHandler(authenticator, isProd),
		svc:           svc,
		tutorStreamer: svc,
		now:           func() time.Time { return time.Now().UTC() },
	}
	h.testLimiter.Store(middleware.NewBoundedRateLimiter(defaultAITestRateLimit, defaultAIRateWindow, middleware.DefaultMaxRateLimitEntries))
	h.chatLimiter.Store(middleware.NewBoundedRateLimiter(defaultAIChatRateLimit, defaultAIRateWindow, middleware.DefaultMaxRateLimitEntries))
	return h
}

// SetMeteringStore 注入只读配额与当日用量查询存储（用于 GET /api/ai/quota/me）。
func (h *AIHandler) SetMeteringStore(store repository.AIMeteringStore) {
	if h == nil {
		return
	}
	h.meteringStore = store
}

// SetMeteringService 注入 AI 计量、学校套餐与配额扩容申请服务。
func (h *AIHandler) SetMeteringService(svc *service.AIMeteringService) {
	if h == nil {
		return
	}
	h.meteringSvc = svc
}

// SetBillingService 注入家庭 AI 加量包与合规增购服务。
func (h *AIHandler) SetBillingService(svc *service.BillingService) {
	if h == nil {
		return
	}
	h.billingSvc = svc
}

// SetSchoolSettingsService 注入学校级加密 AI 配置服务。
func (h *AIHandler) SetSchoolSettingsService(svc *service.SchoolAISettingsService) {
	if h == nil {
		return
	}
	h.schoolSettingsSvc = svc
}

// SetCustomInstructionsService 注入个人与班级自定义教学指令及斜杠提示词模板服务。
func (h *AIHandler) SetCustomInstructionsService(svc *service.AICustomInstructionsService) {
	if h == nil {
		return
	}
	h.customInstructionsSvc = svc
}

func setAIObservabilityHeaders(c *gin.Context, provider, model string, degraded bool) {
	if c == nil {
		return
	}
	if degraded {
		c.Header("X-AI-Degraded", "true")
	} else {
		c.Header("X-AI-Degraded", "false")
	}
	if strings.TrimSpace(provider) != "" {
		c.Header("X-AI-Provider", strings.TrimSpace(provider))
	}
	if strings.TrimSpace(model) != "" {
		c.Header("X-AI-Model", strings.TrimSpace(model))
	}
}

// SetGovernor attaches the multi-dimensional AI quota & concurrency governance middleware.
func (h *AIHandler) SetGovernor(gov *middleware.AIGovernor) {
	if h == nil {
		return
	}
	h.governor = gov
}

// SetErrorRecorder attaches an optional observability.ErrorRecorder for SSE stream errors
// and SSE heartbeat goroutine panic persistence.
func (h *AIHandler) SetErrorRecorder(recorder observability.ErrorRecorder) {
	if h == nil {
		return
	}
	h.recorderMu.Lock()
	h.errorRecorder = recorder
	h.recorderMu.Unlock()
}

func (h *AIHandler) getErrorRecorder() observability.ErrorRecorder {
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

func (h *AIHandler) beginSSE(c *gin.Context) *sseWriter {
	return beginSSEWithHeartbeatAndRecorder(c, sseHeartbeatInterval, observability.ErrorRecorderFunc(func(ctx context.Context, rec observability.ServerErrorRecord) {
		if r := h.getErrorRecorder(); r != nil {
			r.RecordBackendError(ctx, rec)
		}
	}))
}

func (h *AIHandler) reportSSEError(c *gin.Context, logEvent, errCode, sanitizedMsg string, meta map[string]any) (string, string) {
	if c == nil {
		return "", observability.RedactString(strings.TrimSpace(sanitizedMsg), observability.DefaultMaxMsgBytes)
	}
	reqCtx := context.Background()
	method := ""
	route := c.FullPath()
	if c.Request != nil {
		reqCtx = c.Request.Context()
		method = c.Request.Method
		if route == "" && c.Request.URL != nil {
			route = observability.RedactURL(c.Request.URL.Path, 256)
		}
	}
	reqID := observability.RequestIDFromGin(c)
	userRole := "anonymous"
	schoolID := ""
	if user := h.currentUser(c); user != nil {
		userRole = user.Role
		schoolID = strings.TrimSpace(user.SchoolID)
	}
	safeMsg := observability.RedactString(strings.TrimSpace(sanitizedMsg), observability.DefaultMaxMsgBytes)
	observability.MarkStreamError(c, errCode, safeMsg)

	attrs := []slog.Attr{
		slog.String("request_id", reqID),
		slog.String("trace_id", reqID),
		slog.String("method", method),
		slog.String("route", route),
		slog.String("user_role", userRole),
		slog.String("school_id", schoolID),
		slog.String("error_code", errCode),
		slog.String("error", safeMsg),
	}
	recordMeta := map[string]any{
		"stream_error": true,
		"method":       method,
		"error_code":   errCode,
	}
	for k, v := range meta {
		recordMeta[k] = v
		if s, ok := v.(string); ok && strings.TrimSpace(s) != "" {
			attrs = append(attrs, slog.String(k, s))
		}
	}
	slog.Default().LogAttrs(reqCtx, slog.LevelError, logEvent, attrs...)

	if rec := h.getErrorRecorder(); rec != nil {
		rec.RecordBackendError(reqCtx, observability.ServerErrorRecord{
			SchoolID:       schoolID,
			RequestID:      reqID,
			ErrorType:      errCode,
			Message:        safeMsg,
			Route:          route,
			Role:           userRole,
			HTTPStatus:     c.Writer.Status(),
			ReleaseVersion: observability.CurrentReleaseVersion(),
			Metadata:       recordMeta,
		})
	}
	return reqID, safeMsg
}

func (h *AIHandler) governMiddleware(endpoint string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if h.governor != nil {
			h.governor.Middleware(endpoint)(c)
			return
		}
		// Even without a governor attached (e.g. standalone unit tests), still enrich CallMeta.
		if c.Request != nil {
			meta := ai.CallMeta{Endpoint: endpoint}
			if user := h.currentUser(c); user != nil {
				meta.SchoolID = user.SchoolID
				meta.UserID = user.ID
				meta.Role = user.Role
			}
			c.Request = c.Request.WithContext(ai.WithCallMeta(c.Request.Context(), meta))
		}
		c.Next()
	}
}

// SetRateLimits overrides the per-user rate limits for /api/ai/test and /api/ai/chat (primarily for testing).
func (h *AIHandler) SetRateLimits(testLimit, chatLimit int, window time.Duration) {
	if h == nil {
		return
	}
	if window <= 0 {
		window = defaultAIRateWindow
	}
	if testLimit > 0 {
		h.testLimiter.Store(middleware.NewBoundedRateLimiter(testLimit, window, middleware.DefaultMaxRateLimitEntries))
	}
	if chatLimit > 0 {
		h.chatLimiter.Store(middleware.NewBoundedRateLimiter(chatLimit, window, middleware.DefaultMaxRateLimitEntries))
	}
}

func (h *AIHandler) rateLimitMiddleware(limiterPtr *atomic.Pointer[middleware.BoundedRateLimiter]) gin.HandlerFunc {
	return func(c *gin.Context) {
		var limiter *middleware.BoundedRateLimiter
		if limiterPtr != nil {
			limiter = limiterPtr.Load()
		}
		key := c.ClientIP()
		if user := h.currentUser(c); user != nil && strings.TrimSpace(user.ID) != "" {
			key = "user:" + strings.TrimSpace(user.ID)
		}
		if allowed, retryAfter := limiter.Allow(key); !allowed {
			secs := max(int(math.Ceil(retryAfter.Seconds())), 1)
			c.Header("Retry-After", strconv.Itoa(secs))
			h.writeError(c, apierror.TooManyRequests("RATE_LIMITED", "AI 请求过于频繁，请稍后再试。"))
			return
		}
		c.Next()
	}
}

func (h *AIHandler) validateOptionalBaseURL(raw string) error {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	if _, err := ai.ValidateBaseURL(raw, h.isProduction); err != nil {
		return apierror.BadRequest(ai.ErrCodeInvalidBaseURL, "Invalid or restricted baseUrl")
	}
	return nil
}

func mapAISecurityError(err error) error {
	if err == nil {
		return nil
	}
	if appErr, ok := errors.AsType[*apierror.AppError](err); ok && (appErr.Code == ai.ErrCodeCustomEndpointRequiresAPIKey || appErr.Code == ai.ErrCodeInvalidBaseURL || appErr.Code == ai.ErrCodeBYOKRequired) {
		return err
	}
	msg := err.Error()
	if errors.Is(err, ai.ErrBYOKRequired) || strings.Contains(msg, ai.ErrCodeBYOKRequired) {
		return apierror.TooManyRequests(ai.ErrCodeBYOKRequired, "当前学校或角色今日平台 AI Token 配额已用尽，请明日再试或在设置中配置自有 API Key（BYOK）。")
	}
	if errors.Is(err, ai.ErrCustomEndpointRequiresAPIKey) || strings.Contains(msg, ai.ErrCodeCustomEndpointRequiresAPIKey) {
		return apierror.BadRequest(ai.ErrCodeCustomEndpointRequiresAPIKey, "Custom baseUrl requires an explicit apiKey")
	}
	if errors.Is(err, ai.ErrInvalidBaseURL) || strings.Contains(msg, ai.ErrCodeInvalidBaseURL) {
		return apierror.BadRequest(ai.ErrCodeInvalidBaseURL, "Invalid or restricted baseUrl")
	}
	return err
}

// resolveSSEStreamError maps streaming errors to standard business error codes
// (e.g. BYOK_REQUIRED, AI_DAILY_QUOTA_EXCEEDED, QUOTA_EXCEEDED, EXAM_IN_PROGRESS_AI_LOCKED,
// EXAM_LOCKED) and sanitizes any leaked caller API key before emitting SSE `event: error`.
func resolveSSEStreamError(err error, apiKey string) (string, string) {
	code, msg, _ := resolveSSEStreamErrorDetail(err, apiKey)
	return code, msg
}

const prodAISSEInternalErrorMessage = "AI 服务暂时不可用，请稍后重试。"

func resolveSSEStreamErrorDetail(err error, apiKey string) (code string, msg string, isInternal bool) {
	if err == nil {
		return "AI_ERROR", "", true
	}
	rawMsg := ai.SanitizeSecret(err.Error(), apiKey)

	if appErr, ok := errors.AsType[*apierror.AppError](err); ok && appErr != nil {
		code := strings.TrimSpace(appErr.Code)
		msg := ai.SanitizeSecret(strings.TrimSpace(appErr.Message), apiKey)
		if msg == "" {
			msg = rawMsg
		}
		if code != "" {
			internal := appErr.Status == 0 || appErr.Status >= http.StatusInternalServerError
			return code, msg, internal
		}
	}

	switch {
	case errors.Is(err, ai.ErrBYOKRequired):
		return "BYOK_REQUIRED", "当前学校或角色今日平台 AI Token 配额已用尽，请明日再试或在设置中配置自有 API Key（BYOK）。", false
	case strings.Contains(rawMsg, "BYOK_REQUIRED"):
		return "BYOK_REQUIRED", rawMsg, false
	case strings.Contains(rawMsg, service.ErrCodeExamInProgressAILocked):
		return service.ErrCodeExamInProgressAILocked, rawMsg, false
	case strings.Contains(rawMsg, "EXAM_LOCKED"):
		return "EXAM_LOCKED", rawMsg, false
	case strings.Contains(rawMsg, ai.ErrCodeBYOKRequired):
		return ai.ErrCodeBYOKRequired, rawMsg, false
	case strings.Contains(rawMsg, "QUOTA_EXCEEDED"):
		return "QUOTA_EXCEEDED", rawMsg, false
	case errors.Is(err, ai.ErrCustomEndpointRequiresAPIKey) || strings.Contains(rawMsg, ai.ErrCodeCustomEndpointRequiresAPIKey):
		return ai.ErrCodeCustomEndpointRequiresAPIKey, "Custom baseUrl requires an explicit apiKey", false
	case errors.Is(err, ai.ErrInvalidBaseURL) || strings.Contains(rawMsg, ai.ErrCodeInvalidBaseURL):
		return ai.ErrCodeInvalidBaseURL, "Invalid or restricted baseUrl", false
	default:
		return "AI_ERROR", rawMsg, true
	}
}

func (h *AIHandler) sseClientErrorMessage(safeMsg string, isInternal bool) string {
	if h != nil && h.isProduction && isInternal {
		return prodAISSEInternalErrorMessage
	}
	return safeMsg
}

func (h *AIHandler) RegisterRoutes(api *gin.RouterGroup) {
	requireAuth := h.authenticator.RequireAuth()
	quotaRoles := h.authenticator.RequireAuth("teacher", "student", "parent", "admin")
	adminOnly := h.authenticator.RequireAuth("admin")
	teacherOrAdmin := h.authenticator.RequireAuth("teacher", "admin")
	studentOnly := h.authenticator.RequireAuth("student")
	parentOnly := h.authenticator.RequireAuth("parent")
	msgRoles := h.authenticator.RequireAuth("parent", "teacher", "admin")

	// Core AI provider discovery, public/auth status, personal quota status, school encrypted settings, connectivity check, and general chat (JSON + SSE)
	api.GET("/ai/status", h.authenticator.OptionalAuth(), h.getAIStatus)
	api.GET("/ai/quota/me", quotaRoles, h.getMyAIQuota)
	api.POST("/ai/quota/requests", quotaRoles, h.submitQuotaExpansionRequest)
	api.GET("/ai/quota/requests/me", quotaRoles, h.listMyQuotaExpansionRequests)
	// 家庭 AI 加量包（透明定价展示、仅家长可购/退款、学生仅可通知家长）
	api.GET("/ai/family-packs/catalog", quotaRoles, h.getFamilyPackCatalog)
	api.GET("/ai/family-packs/me", parentOnly, h.listMyFamilyAIPacks)
	api.POST("/ai/family-packs/purchase", parentOnly, h.purchaseFamilyAIPack)
	api.POST("/ai/family-packs/:id/confirm-sandbox", parentOnly, h.confirmSandboxFamilyAIPack)
	api.POST("/ai/family-packs/:id/cancel", requireAuth, h.cancelFamilyAIPack)
	api.POST("/ai/family-packs/:id/refund", parentOnly, h.refundFamilyAIPack)
	api.POST("/ai/family-packs/notify-parent", studentOnly, h.notifyParentFamilyPack)
	api.GET("/ai/providers", requireAuth, h.listProviders)
	api.GET("/school/ai-settings", adminOnly, h.getSchoolAISettings)
	api.PUT("/school/ai-settings", adminOnly, h.upsertSchoolAISettings)
	api.DELETE("/school/ai-settings", adminOnly, h.deleteSchoolAISettings)
	api.POST("/school/ai-settings/test", adminOnly, h.rateLimitMiddleware(&h.testLimiter), h.governMiddleware("school.ai_settings.test"), h.testSchoolAISettings)
	api.POST("/ai/test", quotaRoles, h.rateLimitMiddleware(&h.testLimiter), h.governMiddleware("ai.test"), h.testConnection)
	api.POST("/ai/chat", requireAuth, h.rateLimitMiddleware(&h.chatLimiter), h.governMiddleware("ai.chat"), h.chat)
	api.POST("/ai/inline-polish", quotaRoles, h.rateLimitMiddleware(&h.chatLimiter), h.governMiddleware("ai.inline_polish"), h.inlinePolish)
	api.POST("/ai/structured-draft", quotaRoles, h.rateLimitMiddleware(&h.chatLimiter), h.governMiddleware("ai.structured_draft"), h.structuredDraft)

	// Custom AI Instructions (user & class scope) & Custom Slash Prompt Templates
	api.GET("/ai/instructions", requireAuth, h.listCustomInstructions)
	api.PUT("/ai/instructions/personal", requireAuth, h.upsertPersonalInstruction)
	api.DELETE("/ai/instructions/personal", requireAuth, h.deletePersonalInstruction)
	api.PUT("/ai/instructions/classes/:classId", teacherOrAdmin, h.upsertClassInstruction)
	api.DELETE("/ai/instructions/classes/:classId", teacherOrAdmin, h.deleteClassInstruction)
	api.GET("/ai/prompt-templates", requireAuth, h.listPromptTemplates)
	api.POST("/ai/prompt-templates", requireAuth, h.createPromptTemplate)
	api.PUT("/ai/prompt-templates/:id", requireAuth, h.updatePromptTemplate)
	api.DELETE("/ai/prompt-templates/:id", requireAuth, h.deletePromptTemplate)
	api.POST("/ai/prompt-templates/:id/use", requireAuth, h.recordPromptTemplateUse)

	// Teacher AI endpoints
	api.POST("/teacher/lesson-plans/generate", teacherOrAdmin, h.governMiddleware("teacher.lesson_plan"), h.generateLessonPlan)
	api.POST("/teacher/assignments/generate", teacherOrAdmin, h.governMiddleware("teacher.assignment"), h.generateAssignment)
	api.POST("/ai/assignments/parse-exam", teacherOrAdmin, h.governMiddleware("teacher.parse_exam"), h.parseExamToAssignment)
	api.POST("/submissions/:submissionId/ai-grade", teacherOrAdmin, h.governMiddleware("teacher.ai_grade"), h.aiGradeSubmission)

	// Student Mistake Photo Vision & Targeted Practice
	api.POST("/student/mistakes/recognize-photo", studentOnly, h.governMiddleware("student.mistake_photo"), h.recognizeMistakePhoto)
	api.POST("/student/mistakes/:id/practice", studentOnly, h.governMiddleware("student.mistake_practice"), h.generateMistakePractice)
	api.POST("/student/textbooks/:textbookId/chapters/:chapterId/practice", studentOnly, h.governMiddleware("student.chapter_practice"), h.generateChapterPractice)

	// Student Socratic AI Tutor (CRUD + JSON/SSE message turn + Mastery Variant Self-Check)
	api.GET("/student/tutor/sessions", studentOnly, h.listTutorSessions)
	api.POST("/student/tutor/sessions", studentOnly, h.createTutorSession)
	api.GET("/student/tutor/sessions/:id", studentOnly, h.getTutorSessionDetail)
	api.POST("/student/tutor/sessions/:id/messages", studentOnly, h.governMiddleware("student.tutor.message"), h.sendTutorMessage)
	api.POST("/student/tutor/sessions/:id/mastery-check", studentOnly, h.governMiddleware("student.tutor.mastery_check"), h.createTutorMasteryCheck)
	api.POST("/student/tutor/sessions/:id/mastery-check/:practiceId/submit", studentOnly, h.governMiddleware("student.tutor.mastery_submit"), h.submitTutorMasteryCheck)
	api.DELETE("/student/tutor/sessions/:id", studentOnly, h.deleteTutorSession)

	// Home-School Read-Only AI Tutor Review & Guardrail Alert Acknowledgment (parent / teacher / admin)
	api.GET("/tutor/review/students/:studentId/sessions", msgRoles, h.listReviewTutorSessions)
	api.GET("/tutor/review/students/:studentId/sessions/:sessionId", msgRoles, h.getReviewTutorSessionDetail)
	api.GET("/tutor/review/students/:studentId/agent-sessions/:agentSessionId", msgRoles, h.getReviewAgentSessionDetail)
	api.GET("/tutor/review/students/:studentId/guardrail-events", msgRoles, h.listReviewGuardrailEvents)
	api.POST("/tutor/review/guardrail-events/:eventId/ack", msgRoles, h.acknowledgeReviewGuardrailEvent)
	api.POST("/tutor/review/students/:studentId/mistake-reinforcement", teacherOrAdmin, h.pushReviewMistakeReinforcement)

	// Parent Weekly Report AI Generation & Home-School Message AI Translation
	api.POST("/parent/children/:studentId/reports/generate", parentOnly, h.governMiddleware("parent.weekly_report"), h.generateParentWeeklyReport)
	api.POST("/messages/:messageId/translate", msgRoles, h.governMiddleware("message.translate"), h.translateMessage)

	// Document OCR Page Recognition & Persistence
	api.POST("/documents/:id/ocr-page", teacherOrAdmin, h.governMiddleware("document.ocr_page"), h.submitDocumentOCRPage)
}

func wantsSSEStream(c *gin.Context, streamFlag bool) bool {
	if streamFlag {
		return true
	}
	return strings.Contains(strings.ToLower(c.GetHeader("Accept")), "text/event-stream")
}

var sseHeartbeatInterval = 15 * time.Second

type sseWriter struct {
	c       *gin.Context
	reqCtx  context.Context
	flusher http.Flusher
	mu      sync.Mutex
	seq     int64
	closed  bool
	stopCh  chan struct{}
	doneCh  chan struct{}
}

func beginSSE(c *gin.Context) *sseWriter {
	return beginSSEWithHeartbeatAndRecorder(c, sseHeartbeatInterval, observability.ErrorRecorderFunc(func(ctx context.Context, rec observability.ServerErrorRecord) {
		if r := observability.DefaultErrorRecorder(); r != nil {
			r.RecordBackendError(ctx, rec)
		}
	}))
}

func beginSSEWithHeartbeat(c *gin.Context, interval time.Duration) *sseWriter {
	return beginSSEWithHeartbeatAndRecorder(c, interval, observability.ErrorRecorderFunc(func(ctx context.Context, rec observability.ServerErrorRecord) {
		if r := observability.DefaultErrorRecorder(); r != nil {
			r.RecordBackendError(ctx, rec)
		}
	}))
}

func beginSSEWithHeartbeatAndRecorder(c *gin.Context, interval time.Duration, recorder observability.ErrorRecorder) *sseWriter {
	c.Header("Content-Type", "text/event-stream; charset=utf-8")
	c.Header("Cache-Control", "no-cache, no-transform")
	c.Header("Connection", "keep-alive")
	c.Header("X-Accel-Buffering", "no")
	c.Status(http.StatusOK)

	flusher, _ := c.Writer.(http.Flusher)
	if flusher != nil {
		flusher.Flush()
	}
	reqCtx := c.Request.Context()
	w := &sseWriter{
		c:       c,
		reqCtx:  reqCtx,
		flusher: flusher,
		stopCh:  make(chan struct{}),
		doneCh:  make(chan struct{}),
	}

	if interval > 0 {
		observability.SafeGo(reqCtx, "ai_sse_heartbeat", recorder, func() {
			defer close(w.doneCh)
			ticker := time.NewTicker(interval)
			defer ticker.Stop()
			for {
				select {
				case <-w.stopCh:
					return
				case <-reqCtx.Done():
					return
				case <-ticker.C:
					w.sendComment("keep-alive")
				}
			}
		})
	} else {
		close(w.doneCh)
	}
	return w
}

var sseIDSanitizer = strings.NewReplacer("\r", "", "\n", "")

func (w *sseWriter) send(event string, payload any) {
	if w == nil || w.reqCtx.Err() != nil {
		return
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed || w.reqCtx.Err() != nil {
		return
	}
	w.seq++
	_, _ = fmt.Fprintf(w.c.Writer, "id: %d\nevent: %s\ndata: %s\n\n", w.seq, event, string(raw))
	if w.flusher != nil {
		w.flusher.Flush()
	}
}

// sendWithID writes an SSE frame with an explicit id field (when non-empty).
// When id is empty, the id: line is omitted so ephemeral events do not overwrite
// the client's Last-Event-ID checkpoint.
func (w *sseWriter) sendWithID(id string, event string, payload any) bool {
	if w == nil || w.reqCtx.Err() != nil {
		return false
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return false
	}
	safeID := sseIDSanitizer.Replace(strings.TrimSpace(id))
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed || w.reqCtx.Err() != nil {
		return false
	}
	if safeID != "" {
		if _, err := fmt.Fprintf(w.c.Writer, "id: %s\nevent: %s\ndata: %s\n\n", safeID, event, string(raw)); err != nil {
			return false
		}
	} else {
		if _, err := fmt.Fprintf(w.c.Writer, "event: %s\ndata: %s\n\n", event, string(raw)); err != nil {
			return false
		}
	}
	if w.flusher != nil {
		w.flusher.Flush()
	}
	return true
}

func (w *sseWriter) sendComment(comment string) bool {
	if w == nil || w.reqCtx.Err() != nil {
		return false
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed || w.reqCtx.Err() != nil {
		return false
	}
	if _, err := fmt.Fprintf(w.c.Writer, ": %s\n\n", comment); err != nil {
		return false
	}
	if w.flusher != nil {
		w.flusher.Flush()
	}
	return true
}

func (w *sseWriter) Close() {
	if w == nil {
		return
	}
	w.mu.Lock()
	if !w.closed {
		w.closed = true
		close(w.stopCh)
	}
	w.mu.Unlock()
	<-w.doneCh
}

// ==================== Core AI Handlers ====================

func (h *AIHandler) getAIStatus(c *gin.Context) {
	if h.schoolSettingsSvc != nil {
		status := h.schoolSettingsSvc.GetPublicStatus(c.Request.Context(), h.currentUser(c))
		setAIObservabilityHeaders(c, status.Provider, status.Model, status.Degraded)
		c.JSON(http.StatusOK, status)
		return
	}
	providers := h.svc.ListProviders()
	isMock := providers.ActiveProvider == ai.ProviderMock
	model := ""
	for _, p := range providers.Providers {
		if p.ID == providers.ActiveProvider {
			model = p.Model
			break
		}
	}
	status := service.AIStatusResponse{
		Ready:            !isMock,
		Mode:             "live",
		Source:           "env",
		Degraded:         isMock,
		Provider:         string(providers.ActiveProvider),
		Model:            model,
		SchoolConfigured: false,
	}
	if isMock {
		status.Mode = "mock"
		status.Source = "mock"
		status.DegradeReason = "未配置真实外部 AI 密钥，当前运行于本地演示降级模式。"
	}
	setAIObservabilityHeaders(c, status.Provider, status.Model, status.Degraded)
	c.JSON(http.StatusOK, status)
}

// MyAIQuotaResponse 表示当前登录用户所属学校与自身角色生效的聚合 AI 平台配额状态。
// 严禁包含其他用户或全校明细数据。
type MyAIQuotaResponse struct {
	Role                      string                            `json:"role"`
	PolicyRole                string                            `json:"policyRole"`
	Enabled                   bool                              `json:"enabled"`
	Unlimited                 bool                              `json:"unlimited"`
	DailyTokenLimit           int64                             `json:"dailyTokenLimit"`
	TodayPlatformTokens       int64                             `json:"todayPlatformTokens"`
	RemainingTokens           *int64                            `json:"remainingTokens"`
	Exceeded                  bool                              `json:"exceeded"`
	RPMLimit                  int                               `json:"rpmLimit"`
	MaxConcurrent             int                               `json:"maxConcurrent"`
	ResetAt                   string                            `json:"resetAt"`
	Degraded                  bool                              `json:"degraded,omitempty"`
	CanUsePersonalBYOK        bool                              `json:"canUsePersonalByok"`
	SchoolPlan                *service.SchoolPlanSummary        `json:"schoolPlan,omitempty"`
	PendingExpansionRequest   *repository.QuotaExpansionRequest `json:"pendingExpansionRequest,omitempty"`
	FamilyPackRemainingTokens int64                             `json:"familyPackRemainingTokens,omitempty"`
	FamilyPackActiveCount     int                               `json:"familyPackActiveCount,omitempty"`
}

func nextUTCMidnightRFC3339(now time.Time) string {
	u := now.UTC()
	next := time.Date(u.Year(), u.Month(), u.Day()+1, 0, 0, 0, 0, time.UTC)
	return next.Format(time.RFC3339)
}

func (h *AIHandler) getMyAIQuota(c *gin.Context) {
	now := time.Now().UTC()
	if h != nil && h.now != nil {
		now = h.now().UTC()
	}

	user := h.currentUser(c)
	role := ""
	schoolID := ""
	if user != nil {
		role = strings.TrimSpace(user.Role)
		schoolID = strings.TrimSpace(user.SchoolID)
	}

	resp := MyAIQuotaResponse{
		Role:               role,
		Unlimited:          true,
		ResetAt:            nextUTCMidnightRFC3339(now),
		CanUsePersonalBYOK: role == "teacher" || role == "admin",
	}
	if h != nil && h.meteringSvc != nil && user != nil && schoolID != "" {
		planSummary, pendingReq := h.meteringSvc.GetMemberPlanAndPendingSummary(c.Request.Context(), user, now)
		resp.SchoolPlan = planSummary
		resp.PendingExpansionRequest = pendingReq
	}
	if h != nil && h.billingSvc != nil && user != nil && schoolID != "" && (role == "parent" || role == "student") {
		if bonusTokens, activeCnt, bErr := h.billingSvc.GetUserActiveFamilyPackSummary(c.Request.Context(), schoolID, user.ID, role, now); bErr == nil {
			resp.FamilyPackRemainingTokens = bonusTokens
			resp.FamilyPackActiveCount = activeCnt
		}
	}

	// 无有效 schoolId 或未注入 meteringStore 时优雅降级，不阻断客户端设置弹窗打开。
	if schoolID == "" || h == nil || h.meteringStore == nil {
		resp.Degraded = true
		c.JSON(http.StatusOK, resp)
		return
	}

	ctx := c.Request.Context()
	policy, err := h.meteringStore.GetEffectiveQuotaPolicy(ctx, schoolID, role)
	if err != nil {
		slog.WarnContext(ctx, "ai_quota_me_policy_lookup_failed",
			slog.String("role", role),
			slog.String("error", err.Error()),
		)
		resp.Degraded = true
		c.JSON(http.StatusOK, resp)
		return
	}

	usageRole := role
	if usageRole == "" {
		usageRole = "*"
	}
	if policy != nil {
		resp.PolicyRole = strings.TrimSpace(policy.Role)
		resp.Enabled = policy.Enabled
		resp.DailyTokenLimit = policy.DailyTokenLimit
		resp.RPMLimit = policy.RPMLimit
		resp.MaxConcurrent = policy.MaxConcurrent
		if resp.PolicyRole != "" {
			usageRole = resp.PolicyRole
		}
	}

	usedTokens, err := h.meteringStore.GetDailyPlatformTokens(ctx, schoolID, usageRole, now)
	if err != nil {
		slog.WarnContext(ctx, "ai_quota_me_daily_usage_lookup_failed",
			slog.String("role", role),
			slog.String("usage_role", usageRole),
			slog.String("error", err.Error()),
		)
		resp.Degraded = true
		c.JSON(http.StatusOK, resp)
		return
	}
	if usedTokens < 0 {
		usedTokens = 0
	}
	resp.TodayPlatformTokens = usedTokens

	if policy != nil && policy.Enabled && policy.DailyTokenLimit > 0 {
		resp.Unlimited = false
		remaining := max(policy.DailyTokenLimit-usedTokens, 0)
		resp.RemainingTokens = &remaining
		resp.Exceeded = usedTokens >= policy.DailyTokenLimit && resp.FamilyPackRemainingTokens <= 0
	} else {
		resp.Unlimited = true
		resp.RemainingTokens = nil
		resp.Exceeded = false
	}

	c.JSON(http.StatusOK, resp)
}

func (h *AIHandler) submitQuotaExpansionRequest(c *gin.Context) {
	if h == nil || h.meteringSvc == nil {
		h.writeError(c, apierror.ServiceUnavailable("AI_QUOTA_REQUEST_UNAVAILABLE", "扩容申请服务暂未启用"))
		return
	}
	var in service.SubmitQuotaExpansionRequestInput
	if !h.bindJSON(c, &in, true) {
		return
	}
	res, err := h.meteringSvc.SubmitQuotaExpansionRequest(c.Request.Context(), h.currentUser(c), in)
	if err != nil {
		h.writeError(c, err)
		return
	}
	status := http.StatusCreated
	if res.Deduplicated {
		status = http.StatusOK
	}
	c.JSON(status, res)
}

func (h *AIHandler) listMyQuotaExpansionRequests(c *gin.Context) {
	if h == nil || h.meteringSvc == nil {
		c.JSON(http.StatusOK, gin.H{"requests": []repository.QuotaExpansionRequest{}})
		return
	}
	items, err := h.meteringSvc.ListMyQuotaExpansionRequests(c.Request.Context(), h.currentUser(c))
	h.writeJSON(c, http.StatusOK, gin.H{"requests": items}, err)
}

func (h *AIHandler) getFamilyPackCatalog(c *gin.Context) {
	payload := gin.H{
		"packs":    service.DefaultFamilyAIPackCatalog(),
		"currency": "CNY",
	}
	if h != nil && h.billingSvc != nil {
		payload["gateway"] = h.billingSvc.GatewayMeta()
	}
	c.JSON(http.StatusOK, payload)
}

func (h *AIHandler) listMyFamilyAIPacks(c *gin.Context) {
	if h == nil || h.billingSvc == nil {
		c.JSON(http.StatusOK, gin.H{"packs": []repository.FamilyAIPack{}})
		return
	}
	packs, err := h.billingSvc.ListMyFamilyAIPacks(c.Request.Context(), h.currentUser(c))
	h.writeJSON(c, http.StatusOK, gin.H{"packs": packs}, err)
}

func (h *AIHandler) purchaseFamilyAIPack(c *gin.Context) {
	if h == nil || h.billingSvc == nil {
		h.writeError(c, apierror.ServiceUnavailable("BILLING_UNAVAILABLE", "家庭 AI 加量包服务暂未启用"))
		return
	}
	var in service.PurchaseFamilyPackInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.billingSvc.PurchaseFamilyAIPack(c.Request.Context(), h.currentUser(c), in)
	h.writeJSON(c, http.StatusCreated, res, err)
}

func (h *AIHandler) confirmSandboxFamilyAIPack(c *gin.Context) {
	if h == nil || h.billingSvc == nil {
		h.writeError(c, apierror.ServiceUnavailable("BILLING_UNAVAILABLE", "家庭 AI 加量包服务暂未启用"))
		return
	}
	pack, err := h.billingSvc.ConfirmSandboxFamilyAIPack(c.Request.Context(), h.currentUser(c), strings.TrimSpace(c.Param("id")))
	h.writeJSON(c, http.StatusOK, gin.H{"pack": pack}, err)
}

func (h *AIHandler) cancelFamilyAIPack(c *gin.Context) {
	user := h.currentUser(c)
	if user == nil || strings.TrimSpace(user.Role) != "parent" {
		h.writeError(c, apierror.Forbidden("MINOR_PAYMENT_FORBIDDEN", "依据 K-12 未成年人支付保护规范，仅限家长账号取消家庭 AI 加量包订单"))
		return
	}
	if h == nil || h.billingSvc == nil {
		h.writeError(c, apierror.ServiceUnavailable("BILLING_UNAVAILABLE", "家庭 AI 加量包服务暂未启用"))
		return
	}
	pack, err := h.billingSvc.CancelFamilyAIPack(c.Request.Context(), user, strings.TrimSpace(c.Param("id")))
	h.writeJSON(c, http.StatusOK, gin.H{"pack": pack}, err)
}

func (h *AIHandler) refundFamilyAIPack(c *gin.Context) {
	if h == nil || h.billingSvc == nil {
		h.writeError(c, apierror.ServiceUnavailable("BILLING_UNAVAILABLE", "家庭 AI 加量包服务暂未启用"))
		return
	}
	var in service.RefundFamilyPackRequest
	if !h.bindJSON(c, &in, true) {
		return
	}
	pack, err := h.billingSvc.RefundFamilyAIPack(c.Request.Context(), h.currentUser(c), strings.TrimSpace(c.Param("id")), in)
	h.writeJSON(c, http.StatusOK, gin.H{"pack": pack}, err)
}

func (h *AIHandler) notifyParentFamilyPack(c *gin.Context) {
	if h == nil || h.billingSvc == nil {
		h.writeError(c, apierror.ServiceUnavailable("BILLING_UNAVAILABLE", "家长提醒服务暂未启用"))
		return
	}
	var in service.NotifyParentFamilyPackInput
	if !h.bindJSON(c, &in, true) {
		return
	}
	res, err := h.billingSvc.NotifyParentForFamilyPack(c.Request.Context(), h.currentUser(c), in)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AIHandler) getSchoolAISettings(c *gin.Context) {
	if h.schoolSettingsSvc == nil {
		h.writeError(c, apierror.Internal("学校级 AI 配置服务未启用。"))
		return
	}
	view, err := h.schoolSettingsSvc.GetSchoolSettings(c.Request.Context(), h.currentUser(c))
	h.writeJSON(c, http.StatusOK, view, err)
}

func (h *AIHandler) upsertSchoolAISettings(c *gin.Context) {
	if h.schoolSettingsSvc == nil {
		h.writeError(c, apierror.Internal("学校级 AI 配置服务未启用。"))
		return
	}
	user := h.currentUser(c)
	var in service.UpsertSchoolAISettingsInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	view, err := h.schoolSettingsSvc.UpsertSchoolSettings(c.Request.Context(), user, in)
	if err == nil && h.governor != nil && user != nil {
		h.governor.InvalidateSchoolBYOK(user.SchoolID)
	}
	h.writeJSON(c, http.StatusOK, view, mapAISecurityError(err))
}

func (h *AIHandler) deleteSchoolAISettings(c *gin.Context) {
	if h.schoolSettingsSvc == nil {
		h.writeError(c, apierror.Internal("学校级 AI 配置服务未启用。"))
		return
	}
	user := h.currentUser(c)
	err := h.schoolSettingsSvc.DeleteSchoolSettings(c.Request.Context(), user)
	if err == nil && h.governor != nil && user != nil {
		h.governor.InvalidateSchoolBYOK(user.SchoolID)
	}
	h.writeJSON(c, http.StatusOK, gin.H{"deleted": true}, err)
}

func (h *AIHandler) testSchoolAISettings(c *gin.Context) {
	if h.schoolSettingsSvc == nil {
		h.writeError(c, apierror.Internal("学校级 AI 配置服务未启用。"))
		return
	}
	var in service.TestSchoolAISettingsInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.schoolSettingsSvc.TestSchoolSettings(c.Request.Context(), h.currentUser(c), in)
	if err != nil {
		h.writeError(c, mapAISecurityError(err))
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *AIHandler) listProviders(c *gin.Context) {
	c.JSON(http.StatusOK, h.svc.ListProviders())
}

func (h *AIHandler) testConnection(c *gin.Context) {
	var in ai.TestConnectionRequest
	if !h.bindJSON(c, &in, false) {
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		h.writeError(c, err)
		return
	}
	// Students and parents may only test their own explicit BYOK API key (or local mock),
	// never probing server-configured or school-managed credentials.
	user := h.currentUser(c)
	if user != nil && user.Role != "teacher" && user.Role != "admin" {
		normProv, _ := ai.NormalizeProviderID(in.Provider)
		if normProv != ai.ProviderMock && strings.TrimSpace(in.APIKey) == "" {
			h.writeError(c, apierror.BadRequest("VALIDATION_ERROR", "请先填写个人 API Key 后再测试连接。"))
			return
		}
	}
	res, err := h.svc.TestConnection(c.Request.Context(), in)
	if err != nil {
		h.writeError(c, mapAISecurityError(err))
		return
	}
	if !res.OK {
		errMsg := strings.TrimSpace(res.Error)
		if strings.Contains(errMsg, ai.ErrCodeBYOKRequired) {
			h.writeError(c, apierror.TooManyRequests(ai.ErrCodeBYOKRequired, "当前学校或角色今日平台 AI Token 配额已用尽，请明日再试或在设置中配置自有 API Key（BYOK）。"))
			return
		}
		if strings.Contains(errMsg, ai.ErrCodeCustomEndpointRequiresAPIKey) {
			h.writeError(c, apierror.BadRequest(ai.ErrCodeCustomEndpointRequiresAPIKey, "Custom baseUrl requires an explicit apiKey"))
			return
		}
		if strings.Contains(errMsg, ai.ErrCodeInvalidBaseURL) {
			h.writeError(c, apierror.BadRequest(ai.ErrCodeInvalidBaseURL, "Invalid or restricted baseUrl"))
			return
		}
		if errMsg == "" {
			errMsg = "AI provider connection test failed"
		}
		h.writeError(c, apierror.BadRequest("AI_CONNECTION_FAILED", errMsg))
		return
	}
	c.JSON(http.StatusOK, res)
}

type aiStreamPipelineConfig[T any] struct {
	stream            bool
	apiKey            string
	logEvent          string
	errorMeta         map[string]any
	successStatus     int
	streamFn          func(ctx context.Context, onDelta ai.DeltaCallback) (T, error)
	syncFn            func(ctx context.Context) (T, error)
	observabilityFn   func(resp T) (provider, model string, degraded bool)
	enrichStreamError func(err error, meta map[string]any, errPayload gin.H)
}

func serveAIStreamOrJSON[T any](h *AIHandler, c *gin.Context, cfg aiStreamPipelineConfig[T]) {
	if wantsSSEStream(c, cfg.stream) {
		sse := h.beginSSE(c)
		defer sse.Close()
		resp, err := cfg.streamFn(c.Request.Context(), func(delta string) {
			sse.send("delta", gin.H{"delta": delta})
		})
		if err != nil {
			errCode, errMsg, isInternal := resolveSSEStreamErrorDetail(err, cfg.apiKey)
			meta := make(map[string]any, len(cfg.errorMeta)+1)
			maps.Copy(meta, cfg.errorMeta)
			errPayload := gin.H{}
			if cfg.enrichStreamError != nil {
				cfg.enrichStreamError(err, meta, errPayload)
			}
			reqID, safeMsg := h.reportSSEError(c, cfg.logEvent, errCode, errMsg, meta)
			errPayload["code"] = errCode
			errPayload["message"] = h.sseClientErrorMessage(safeMsg, isInternal)
			errPayload["requestId"] = reqID
			sse.send("error", gin.H{"error": errPayload})
			return
		}
		sse.send("done", resp)
		return
	}

	resp, err := cfg.syncFn(c.Request.Context())
	if err == nil && cfg.observabilityFn != nil {
		provider, model, degraded := cfg.observabilityFn(resp)
		setAIObservabilityHeaders(c, provider, model, degraded)
	}
	status := cfg.successStatus
	if status == 0 {
		status = http.StatusOK
	}
	h.writeJSON(c, status, resp, mapAISecurityError(err))
}

func (h *AIHandler) servePreparedChatResponse(c *gin.Context, prep *service.PreparedChat, stream bool, apiKey, logEvent string, errorMeta map[string]any) {
	serveAIStreamOrJSON(h, c, aiStreamPipelineConfig[ai.ChatResponse]{
		stream:        stream,
		apiKey:        apiKey,
		logEvent:      logEvent,
		errorMeta:     errorMeta,
		successStatus: http.StatusOK,
		streamFn: func(ctx context.Context, onDelta ai.DeltaCallback) (ai.ChatResponse, error) {
			return h.svc.ChatStream(ctx, prep, onDelta)
		},
		syncFn: func(ctx context.Context) (ai.ChatResponse, error) {
			return h.svc.Chat(ctx, prep)
		},
		observabilityFn: func(resp ai.ChatResponse) (string, string, bool) {
			return string(resp.Provider), resp.Model, resp.UsedFallback
		},
	})
}

func (h *AIHandler) chat(c *gin.Context) {
	var in service.ChatWithOptionsRequest
	if !h.bindJSON(c, &in, false) {
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		h.writeError(c, err)
		return
	}

	user := h.currentUser(c)
	prep, err := h.svc.PrepareChatWithOptions(c.Request.Context(), user, in.ChatRequest, in.InlinePolish)
	if err != nil {
		h.writeError(c, mapAISecurityError(err))
		return
	}

	h.servePreparedChatResponse(c, prep, in.Stream, in.APIKey, "ai_chat_stream_error", map[string]any{
		"provider": strings.TrimSpace(string(in.Provider)),
		"model":    strings.TrimSpace(in.Model),
	})
}

func (h *AIHandler) inlinePolish(c *gin.Context) {
	var in service.InlinePolishRequest
	if !h.bindJSON(c, &in, false) {
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		h.writeError(c, err)
		return
	}

	user := h.currentUser(c)
	prep, err := h.svc.PrepareInlinePolish(c.Request.Context(), user, in)
	if err != nil {
		h.writeError(c, mapAISecurityError(err))
		return
	}

	h.servePreparedChatResponse(c, prep, in.Stream, in.APIKey, "ai_inline_polish_stream_error", map[string]any{
		"provider": strings.TrimSpace(string(in.Provider)),
		"model":    strings.TrimSpace(in.Model),
		"action":   strings.TrimSpace(in.Action),
		"scenario": strings.TrimSpace(in.Scenario),
	})
}

func (h *AIHandler) structuredDraft(c *gin.Context) {
	var in service.StructuredDraftRequest
	if !h.bindJSON(c, &in, false) {
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		h.writeError(c, err)
		return
	}

	user := h.currentUser(c)
	prep, err := h.svc.PrepareStructuredDraft(c.Request.Context(), user, in)
	if err != nil {
		h.writeError(c, mapAISecurityError(err))
		return
	}

	h.servePreparedChatResponse(c, prep, in.Stream, in.APIKey, "ai_structured_draft_stream_error", map[string]any{
		"provider": strings.TrimSpace(string(in.Provider)),
		"model":    strings.TrimSpace(in.Model),
		"scenario": strings.TrimSpace(in.Scenario),
		"mode":     strings.TrimSpace(in.Mode),
	})
}

// ==================== Teacher AI Handlers ====================

func (h *AIHandler) generateLessonPlan(c *gin.Context) {
	user := h.currentUser(c)
	var in ai.GenerateLessonPlanInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		h.writeError(c, err)
		return
	}
	res, err := h.svc.GenerateLessonPlan(c.Request.Context(), user, in)
	if err == nil {
		setAIObservabilityHeaders(c, string(res.Provider), res.Model, res.UsedFallback)
	}
	h.writeJSON(c, http.StatusOK, res, mapAISecurityError(err))
}

func (h *AIHandler) generateAssignment(c *gin.Context) {
	user := h.currentUser(c)
	var in ai.GenerateAssignmentInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		h.writeError(c, err)
		return
	}
	res, err := h.svc.GenerateAssignment(c.Request.Context(), user, in)
	if err == nil {
		setAIObservabilityHeaders(c, string(res.Provider), res.Model, res.UsedFallback)
	}
	h.writeJSON(c, http.StatusOK, res, mapAISecurityError(err))
}

func (h *AIHandler) parseExamToAssignment(c *gin.Context) {
	user := h.currentUser(c)
	var in service.ParseExamRequest

	contentType := strings.ToLower(strings.TrimSpace(c.ContentType()))
	if strings.HasPrefix(contentType, "multipart/form-data") {
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, service.MaxExamUploadBytes+2*1024*1024)
		fileHeader, err := c.FormFile("file")
		if err != nil {
			h.writeError(c, apierror.BadRequest("VALIDATION_ERROR", "请通过 file 字段上传 PDF、DOCX 或试卷图片。"))
			return
		}
		if fileHeader.Size > service.MaxExamUploadBytes {
			h.writeError(c, apierror.BadRequest("PAYLOAD_TOO_LARGE", fmt.Sprintf("试卷文件超过 %dMB 上限，请压缩后重试。", service.MaxExamUploadBytes/(1024*1024))))
			return
		}
		f, err := fileHeader.Open()
		if err != nil {
			h.writeError(c, apierror.BadRequest("VALIDATION_ERROR", "无法读取上传的试卷文件。"))
			return
		}
		defer func() { _ = f.Close() }()
		data, err := io.ReadAll(io.LimitReader(f, service.MaxExamUploadBytes+1))
		if err != nil {
			h.writeError(c, apierror.BadRequest("VALIDATION_ERROR", "读取试卷文件内容失败。"))
			return
		}
		if len(data) > service.MaxExamUploadBytes {
			h.writeError(c, apierror.BadRequest("PAYLOAD_TOO_LARGE", fmt.Sprintf("试卷文件超过 %dMB 上限，请压缩后重试。", service.MaxExamUploadBytes/(1024*1024))))
			return
		}
		in.FileBytes = data
		in.FileName = fileHeader.Filename
		in.MimeType = fileHeader.Header.Get("Content-Type")
		in.Subject = strings.TrimSpace(c.PostForm("subject"))
		in.Stage = strings.TrimSpace(c.PostForm("stage"))
		in.Locale = strings.TrimSpace(c.PostForm("locale"))
		in.Provider = strings.TrimSpace(c.PostForm("provider"))
		in.Model = strings.TrimSpace(c.PostForm("model"))
		in.APIKey = strings.TrimSpace(c.PostForm("apiKey"))
		in.BaseURL = strings.TrimSpace(c.PostForm("baseUrl"))
		if g, err := strconv.Atoi(strings.TrimSpace(c.PostForm("gradeLevel"))); err == nil && g > 0 {
			in.GradeLevel = g
		}
		if ms, err := strconv.Atoi(strings.TrimSpace(c.PostForm("maxScore"))); err == nil && ms > 0 {
			in.MaxScore = ms
		}
	} else {
		if !h.bindJSONWithLimit(c, &in, false, apierror.LargePayloadMaxJSONBodyBytes) {
			return
		}
	}

	if ai.IsRequireBYOK(c.Request.Context()) && strings.TrimSpace(in.APIKey) == "" {
		h.writeError(c, apierror.Forbidden(ai.ErrCodeBYOKRequired, "检测到请求声明使用自有 API Key（BYOK），但未提供有效的个人 apiKey，请填写后重试。"))
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		h.writeError(c, err)
		return
	}
	res, err := h.svc.ParseExamToAssignment(c.Request.Context(), user, in)
	if err == nil {
		setAIObservabilityHeaders(c, string(res.Provider), res.Model, res.UsedFallback)
	}
	h.writeJSON(c, http.StatusOK, res, mapAISecurityError(err))
}

func (h *AIHandler) aiGradeSubmission(c *gin.Context) {
	user := h.currentUser(c)
	var in ai.RequestProviderConfig
	if !h.bindJSON(c, &in, true) {
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		h.writeError(c, err)
		return
	}
	suggestion, err := h.svc.GenerateSubmissionAIGrade(c.Request.Context(), user, c.Param("submissionId"), in)
	if err == nil {
		setAIObservabilityHeaders(c, string(suggestion.Provider), suggestion.Model, suggestion.UsedFallback)
	}
	h.writeJSON(c, http.StatusOK, gin.H{"suggestion": suggestion}, mapAISecurityError(err))
}

// ==================== Student Mistake & Practice AI Handlers ====================

func (h *AIHandler) recognizeMistakePhoto(c *gin.Context) {
	user := h.currentUser(c)
	if err := h.svc.CheckExamAILock(c.Request.Context(), user); err != nil {
		h.writeError(c, err)
		return
	}
	var in ai.RecognizeMistakePhotoInput
	if !h.bindJSONWithLimit(c, &in, false, apierror.LargePayloadMaxJSONBodyBytes) {
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		h.writeError(c, err)
		return
	}
	res, err := h.svc.RecognizeMistakePhoto(c.Request.Context(), user, in)
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *AIHandler) generateMistakePractice(c *gin.Context) {
	user := h.currentUser(c)
	var in service.GeneratePracticeRequest
	if !h.bindJSON(c, &in, true) {
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		h.writeError(c, err)
		return
	}
	res, err := h.svc.GenerateMistakePractice(c.Request.Context(), user, c.Param("id"), in)
	h.writeJSON(c, http.StatusCreated, res, mapAISecurityError(err))
}

func (h *AIHandler) generateChapterPractice(c *gin.Context) {
	user := h.currentUser(c)
	var in service.GeneratePracticeRequest
	if !h.bindJSON(c, &in, true) {
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		h.writeError(c, err)
		return
	}
	res, err := h.svc.GenerateChapterPractice(c.Request.Context(), user, c.Param("textbookId"), c.Param("chapterId"), in)
	h.writeJSON(c, http.StatusCreated, res, mapAISecurityError(err))
}

// ==================== Student Socratic Tutor Handlers ====================

func (h *AIHandler) listTutorSessions(c *gin.Context) {
	user := h.currentUser(c)
	sessions, err := h.svc.ListTutorSessions(c.Request.Context(), user)
	h.writeJSON(c, http.StatusOK, gin.H{"sessions": sessions}, err)
}

func (h *AIHandler) createTutorSession(c *gin.Context) {
	user := h.currentUser(c)
	var in service.CreateTutorSessionInput
	if !h.bindJSON(c, &in, true) {
		return
	}
	detail, err := h.svc.CreateTutorSession(c.Request.Context(), user, in)
	h.writeJSON(c, http.StatusCreated, detail, err)
}

func (h *AIHandler) getTutorSessionDetail(c *gin.Context) {
	user := h.currentUser(c)
	detail, err := h.svc.GetTutorSessionDetail(c.Request.Context(), user, c.Param("id"))
	h.writeJSON(c, http.StatusOK, detail, err)
}

func (h *AIHandler) sendTutorMessage(c *gin.Context) {
	user := h.currentUser(c)
	var in service.SendTutorMessageInput
	if !h.bindJSONWithLimit(c, &in, false, apierror.LargePayloadMaxJSONBodyBytes) {
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		h.writeError(c, err)
		return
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

	tutorSvc := h.tutorStreamer
	if tutorSvc == nil {
		tutorSvc = h.svc
	}
	turn, err := tutorSvc.PrepareTutorTurn(c.Request.Context(), user, c.Param("id"), in)
	if err != nil {
		h.writeError(c, mapAISecurityError(err))
		return
	}

	serveAIStreamOrJSON(h, c, aiStreamPipelineConfig[service.SendTutorMessageResponse]{
		stream:   in.Stream,
		apiKey:   in.APIKey,
		logEvent: "ai_tutor_stream_error",
		errorMeta: map[string]any{
			"provider": strings.TrimSpace(string(in.Provider)),
			"model":    strings.TrimSpace(in.Model),
		},
		successStatus: http.StatusCreated,
		streamFn: func(ctx context.Context, onDelta ai.DeltaCallback) (service.SendTutorMessageResponse, error) {
			return tutorSvc.SendTutorMessageStream(ctx, user, turn, onDelta)
		},
		syncFn: func(ctx context.Context) (service.SendTutorMessageResponse, error) {
			return h.svc.SendTutorMessage(ctx, user, turn)
		},
		observabilityFn: func(resp service.SendTutorMessageResponse) (string, string, bool) {
			return string(resp.Provider), resp.Model, resp.UsedFallback
		},
		enrichStreamError: func(err error, meta map[string]any, errPayload gin.H) {
			partialSaved := false
			if interrupted, ok := errors.AsType[*service.TutorStreamInterruptedError](err); ok && interrupted != nil && interrupted.PartialSaved {
				partialSaved = true
			}
			meta["partial_saved"] = partialSaved
			if partialSaved {
				errPayload["partialSaved"] = true
			}
		},
	})
}

func (h *AIHandler) deleteTutorSession(c *gin.Context) {
	user := h.currentUser(c)
	err := h.svc.DeleteTutorSession(c.Request.Context(), user, c.Param("id"))
	h.writeJSON(c, http.StatusOK, gin.H{"deleted": true}, err)
}

func (h *AIHandler) createTutorMasteryCheck(c *gin.Context) {
	user := h.currentUser(c)
	var in service.TutorMasteryCheckRequest
	if !h.bindJSON(c, &in, true) {
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		h.writeError(c, err)
		return
	}
	res, err := h.svc.GenerateTutorMasteryCheck(c.Request.Context(), user, c.Param("id"), in)
	h.writeJSON(c, http.StatusCreated, res, mapAISecurityError(err))
}

func (h *AIHandler) submitTutorMasteryCheck(c *gin.Context) {
	user := h.currentUser(c)
	var in service.SubmitTutorMasteryCheckRequest
	if !h.bindJSON(c, &in, false) {
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		h.writeError(c, err)
		return
	}
	res, err := h.svc.SubmitTutorMasteryCheck(c.Request.Context(), user, c.Param("id"), c.Param("practiceId"), in)
	h.writeJSON(c, http.StatusOK, res, mapAISecurityError(err))
}

// ==================== Parent & Messaging AI Handlers ====================

func (h *AIHandler) generateParentWeeklyReport(c *gin.Context) {
	user := h.currentUser(c)
	var in service.GenerateWeeklyReportInput
	if !h.bindJSON(c, &in, true) {
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		h.writeError(c, err)
		return
	}
	tzCtx := extractParentTimezoneContext(c)
	if strings.TrimSpace(in.Timezone) == "" {
		in.Timezone = tzCtx.Timezone
	}
	if strings.TrimSpace(in.ClientDate) == "" {
		in.ClientDate = tzCtx.ClientDate
	}
	if in.TzOffset == nil {
		in.TzOffset = tzCtx.TzOffset
	}
	report, err := h.svc.GenerateParentWeeklyReport(c.Request.Context(), user, c.Param("studentId"), in)
	h.writeJSON(c, http.StatusCreated, gin.H{"report": report}, mapAISecurityError(err))
}

func (h *AIHandler) translateMessage(c *gin.Context) {
	user := h.currentUser(c)
	var in service.TranslateMessageInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		h.writeError(c, err)
		return
	}
	res, err := h.svc.TranslateMessage(c.Request.Context(), user, c.Param("messageId"), in)
	h.writeJSON(c, http.StatusOK, res, mapAISecurityError(err))
}

// ==================== Document OCR Handler ====================

func (h *AIHandler) submitDocumentOCRPage(c *gin.Context) {
	user := h.currentUser(c)
	var in service.SubmitOCRPageInput
	if !h.bindJSONWithLimit(c, &in, false, apierror.LargePayloadMaxJSONBodyBytes) {
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		h.writeError(c, err)
		return
	}
	detail, err := h.svc.SubmitDocumentOCRPage(c.Request.Context(), user, c.Param("id"), in)
	h.writeJSON(c, http.StatusOK, detail, mapAISecurityError(err))
}

// ==================== Home-School Read-Only Tutor Review & Guardrail Handlers ====================

func (h *AIHandler) listReviewTutorSessions(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.ListStudentTutorSessionsForReview(c.Request.Context(), user, c.Param("studentId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AIHandler) getReviewTutorSessionDetail(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.GetStudentTutorSessionDetailForReview(c.Request.Context(), user, c.Param("studentId"), c.Param("sessionId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AIHandler) getReviewAgentSessionDetail(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.GetStudentAgentSessionDetailForReview(c.Request.Context(), user, c.Param("studentId"), c.Param("agentSessionId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AIHandler) pushReviewMistakeReinforcement(c *gin.Context) {
	user := h.currentUser(c)
	var in service.PushMistakeReinforcementInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.svc.PushStudentMistakeReinforcement(c.Request.Context(), user, c.Param("studentId"), in)
	h.writeJSON(c, http.StatusCreated, res, err)
}

func (h *AIHandler) listReviewGuardrailEvents(c *gin.Context) {
	user := h.currentUser(c)
	statusFilter := strings.TrimSpace(c.Query("status"))
	events, err := h.svc.ListStudentGuardrailEventsForReview(c.Request.Context(), user, c.Param("studentId"), statusFilter)
	h.writeJSON(c, http.StatusOK, gin.H{
		"studentId": c.Param("studentId"),
		"events":    events,
	}, err)
}

func (h *AIHandler) acknowledgeReviewGuardrailEvent(c *gin.Context) {
	user := h.currentUser(c)
	event, err := h.svc.AcknowledgeGuardrailEvent(c.Request.Context(), user, c.Param("eventId"))
	h.writeJSON(c, http.StatusOK, gin.H{"event": event}, err)
}
