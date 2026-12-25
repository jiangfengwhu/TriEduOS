package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

const (
	defaultAITestRateLimit = 10
	defaultAIChatRateLimit = 30
	defaultAIRateWindow    = time.Minute
)

type aiUserRateLimiter struct {
	mu      sync.Mutex
	limit   int
	window  time.Duration
	now     func() time.Time
	buckets map[string][]time.Time
}

func newAIUserRateLimiter(limit int, window time.Duration) *aiUserRateLimiter {
	if limit <= 0 {
		limit = 10
	}
	if window <= 0 {
		window = time.Minute
	}
	return &aiUserRateLimiter{
		limit:   limit,
		window:  window,
		now:     time.Now,
		buckets: make(map[string][]time.Time),
	}
}

func (l *aiUserRateLimiter) Configure(limit int, window time.Duration) {
	if l == nil {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if limit > 0 {
		l.limit = limit
	}
	if window > 0 {
		l.window = window
	}
	l.buckets = make(map[string][]time.Time)
}

func (l *aiUserRateLimiter) Allow(key string) bool {
	if l == nil {
		return true
	}
	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.now()
	cutoff := now.Add(-l.window)

	// Opportunistic cleanup to avoid unbounded memory growth under many distinct keys.
	if len(l.buckets) > 1024 {
		for k, ts := range l.buckets {
			if len(ts) == 0 || !ts[len(ts)-1].After(cutoff) {
				delete(l.buckets, k)
			}
		}
	}

	existing := l.buckets[key]
	pruned := existing[:0]
	for _, t := range existing {
		if t.After(cutoff) {
			pruned = append(pruned, t)
		}
	}
	if len(pruned) >= l.limit {
		l.buckets[key] = pruned
		return false
	}
	l.buckets[key] = append(pruned, now)
	return true
}

type AIHandler struct {
	svc           *service.AIService
	authenticator *auth.Authenticator
	isProd        bool
	testLimiter   *aiUserRateLimiter
	chatLimiter   *aiUserRateLimiter
	governor      *middleware.AIGovernor
}

func NewAIHandler(svc *service.AIService, authenticator *auth.Authenticator, isProd bool) *AIHandler {
	return &AIHandler{
		svc:           svc,
		authenticator: authenticator,
		isProd:        isProd,
		testLimiter:   newAIUserRateLimiter(defaultAITestRateLimit, defaultAIRateWindow),
		chatLimiter:   newAIUserRateLimiter(defaultAIChatRateLimit, defaultAIRateWindow),
	}
}

// SetGovernor attaches the multi-dimensional AI quota & concurrency governance middleware.
func (h *AIHandler) SetGovernor(gov *middleware.AIGovernor) {
	if h == nil {
		return
	}
	h.governor = gov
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
			if user, ok := auth.CurrentUser(c); ok && user != nil {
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
	if testLimit > 0 {
		h.testLimiter.Configure(testLimit, window)
	}
	if chatLimit > 0 {
		h.chatLimiter.Configure(chatLimit, window)
	}
}

func (h *AIHandler) rateLimitMiddleware(limiter *aiUserRateLimiter) gin.HandlerFunc {
	return func(c *gin.Context) {
		key := c.ClientIP()
		if user, ok := auth.CurrentUser(c); ok && strings.TrimSpace(user.ID) != "" {
			key = "user:" + strings.TrimSpace(user.ID)
		}
		if !limiter.Allow(key) {
			secs := int(limiter.window.Seconds())
			if secs < 1 {
				secs = 1
			}
			c.Header("Retry-After", strconv.Itoa(secs))
			apierror.WriteError(c, apierror.TooManyRequests("RATE_LIMITED", "AI 请求过于频繁，请稍后再试。"), h.isProd)
			return
		}
		c.Next()
	}
}

func (h *AIHandler) validateOptionalBaseURL(raw string) error {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	if _, err := ai.ValidateBaseURL(raw, h.isProd); err != nil {
		return apierror.BadRequest(ai.ErrCodeInvalidBaseURL, "Invalid or restricted baseUrl")
	}
	return nil
}

func mapAISecurityError(err error) error {
	if err == nil {
		return nil
	}
	msg := err.Error()
	if errors.Is(err, ai.ErrCustomEndpointRequiresAPIKey) || strings.Contains(msg, ai.ErrCodeCustomEndpointRequiresAPIKey) {
		return apierror.BadRequest(ai.ErrCodeCustomEndpointRequiresAPIKey, "Custom baseUrl requires an explicit apiKey")
	}
	if errors.Is(err, ai.ErrInvalidBaseURL) || strings.Contains(msg, ai.ErrCodeInvalidBaseURL) {
		return apierror.BadRequest(ai.ErrCodeInvalidBaseURL, "Invalid or restricted baseUrl")
	}
	return err
}

func (h *AIHandler) RegisterRoutes(api *gin.RouterGroup) {
	requireAuth := h.authenticator.RequireAuth()
	teacherOrAdmin := h.authenticator.RequireAuth("teacher", "admin")
	studentOnly := h.authenticator.RequireAuth("student")
	parentOnly := h.authenticator.RequireAuth("parent")
	msgRoles := h.authenticator.RequireAuth("parent", "teacher", "admin")

	// Core AI provider discovery, connectivity check, and general chat (JSON + SSE)
	api.GET("/ai/providers", requireAuth, h.listProviders)
	api.POST("/ai/test", teacherOrAdmin, h.rateLimitMiddleware(h.testLimiter), h.governMiddleware("ai.test"), h.testConnection)
	api.POST("/ai/chat", requireAuth, h.rateLimitMiddleware(h.chatLimiter), h.governMiddleware("ai.chat"), h.chat)

	// Teacher AI endpoints
	api.POST("/teacher/lesson-plans/generate", teacherOrAdmin, h.governMiddleware("teacher.lesson_plan"), h.generateLessonPlan)
	api.POST("/teacher/assignments/generate", teacherOrAdmin, h.governMiddleware("teacher.assignment"), h.generateAssignment)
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
	return beginSSEWithHeartbeat(c, sseHeartbeatInterval)
}

func beginSSEWithHeartbeat(c *gin.Context, interval time.Duration) *sseWriter {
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
		go func() {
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
		}()
	} else {
		close(w.doneCh)
	}
	return w
}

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

func (h *AIHandler) listProviders(c *gin.Context) {
	c.JSON(http.StatusOK, h.svc.ListProviders())
}

func (h *AIHandler) testConnection(c *gin.Context) {
	var in ai.TestConnectionRequest
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.TestConnection(c.Request.Context(), in)
	if err != nil {
		apierror.WriteError(c, mapAISecurityError(err), h.isProd)
		return
	}
	if !res.OK {
		errMsg := strings.TrimSpace(res.Error)
		if strings.Contains(errMsg, ai.ErrCodeCustomEndpointRequiresAPIKey) {
			apierror.WriteError(c, apierror.BadRequest(ai.ErrCodeCustomEndpointRequiresAPIKey, "Custom baseUrl requires an explicit apiKey"), h.isProd)
			return
		}
		if strings.Contains(errMsg, ai.ErrCodeInvalidBaseURL) {
			apierror.WriteError(c, apierror.BadRequest(ai.ErrCodeInvalidBaseURL, "Invalid or restricted baseUrl"), h.isProd)
			return
		}
		if errMsg == "" {
			errMsg = "AI provider connection test failed"
		}
		apierror.WriteError(c, apierror.BadRequest("AI_CONNECTION_FAILED", errMsg), h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *AIHandler) chat(c *gin.Context) {
	var in ai.ChatRequest
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}

	user, _ := auth.CurrentUser(c)
	prep, err := h.svc.PrepareChat(c.Request.Context(), user, in)
	if err != nil {
		apierror.WriteError(c, mapAISecurityError(err), h.isProd)
		return
	}

	if wantsSSEStream(c, in.Stream) {
		sse := beginSSE(c)
		defer sse.Close()
		resp, err := h.svc.ChatStream(c.Request.Context(), prep, func(delta string) {
			sse.send("delta", gin.H{"delta": delta})
		})
		if err != nil {
			errCode := "AI_ERROR"
			errMsg := ai.SanitizeSecret(err.Error(), in.APIKey)
			if strings.Contains(errMsg, ai.ErrCodeCustomEndpointRequiresAPIKey) {
				errCode = ai.ErrCodeCustomEndpointRequiresAPIKey
				errMsg = "Custom baseUrl requires an explicit apiKey"
			} else if strings.Contains(errMsg, ai.ErrCodeInvalidBaseURL) {
				errCode = ai.ErrCodeInvalidBaseURL
				errMsg = "Invalid or restricted baseUrl"
			}
			sse.send("error", gin.H{"error": gin.H{
				"code":    errCode,
				"message": errMsg,
			}})
			return
		}
		sse.send("done", resp)
		return
	}

	resp, err := h.svc.Chat(c.Request.Context(), prep)
	if err != nil {
		apierror.WriteError(c, mapAISecurityError(err), h.isProd)
		return
	}
	c.JSON(http.StatusOK, resp)
}

// ==================== Teacher AI Handlers ====================

func (h *AIHandler) generateLessonPlan(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in ai.GenerateLessonPlanInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.GenerateLessonPlan(c.Request.Context(), user, in)
	if err != nil {
		apierror.WriteError(c, mapAISecurityError(err), h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *AIHandler) generateAssignment(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in ai.GenerateAssignmentInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.GenerateAssignment(c.Request.Context(), user, in)
	if err != nil {
		apierror.WriteError(c, mapAISecurityError(err), h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *AIHandler) aiGradeSubmission(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in ai.RequestProviderConfig
	if err := apierror.BindJSON(c, &in, true); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	suggestion, err := h.svc.GenerateSubmissionAIGrade(c.Request.Context(), user, c.Param("submissionId"), in)
	if err != nil {
		apierror.WriteError(c, mapAISecurityError(err), h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"suggestion": suggestion})
}

// ==================== Student Mistake & Practice AI Handlers ====================

func (h *AIHandler) recognizeMistakePhoto(c *gin.Context) {
	var in ai.RecognizeMistakePhotoInput
	if err := apierror.BindJSONWithLimit(c, &in, false, apierror.LargePayloadMaxJSONBodyBytes); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res := h.svc.RecognizeMistakePhoto(c.Request.Context(), in)
	c.JSON(http.StatusOK, res)
}

func (h *AIHandler) generateMistakePractice(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.GeneratePracticeRequest
	if err := apierror.BindJSON(c, &in, true); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.GenerateMistakePractice(c.Request.Context(), user, c.Param("id"), in)
	if err != nil {
		apierror.WriteError(c, mapAISecurityError(err), h.isProd)
		return
	}
	c.JSON(http.StatusCreated, res)
}

func (h *AIHandler) generateChapterPractice(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.GeneratePracticeRequest
	if err := apierror.BindJSON(c, &in, true); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.GenerateChapterPractice(c.Request.Context(), user, c.Param("textbookId"), c.Param("chapterId"), in)
	if err != nil {
		apierror.WriteError(c, mapAISecurityError(err), h.isProd)
		return
	}
	c.JSON(http.StatusCreated, res)
}

// ==================== Student Socratic Tutor Handlers ====================

func (h *AIHandler) listTutorSessions(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	sessions, err := h.svc.ListTutorSessions(c.Request.Context(), user)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"sessions": sessions})
}

func (h *AIHandler) createTutorSession(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.CreateTutorSessionInput
	if err := apierror.BindJSON(c, &in, true); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	detail, err := h.svc.CreateTutorSession(c.Request.Context(), user, in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusCreated, detail)
}

func (h *AIHandler) getTutorSessionDetail(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	detail, err := h.svc.GetTutorSessionDetail(c.Request.Context(), user, c.Param("id"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, detail)
}

func (h *AIHandler) sendTutorMessage(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.SendTutorMessageInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}

	turn, err := h.svc.PrepareTutorTurn(c.Request.Context(), user, c.Param("id"), in)
	if err != nil {
		apierror.WriteError(c, mapAISecurityError(err), h.isProd)
		return
	}

	if wantsSSEStream(c, in.Stream) {
		sse := beginSSE(c)
		defer sse.Close()
		resp, err := h.svc.SendTutorMessageStream(c.Request.Context(), user, turn, func(delta string) {
			sse.send("delta", gin.H{"delta": delta})
		})
		if err != nil {
			errPayload := gin.H{
				"code":    "AI_ERROR",
				"message": ai.SanitizeSecret(err.Error(), in.APIKey),
			}
			var interrupted *service.TutorStreamInterruptedError
			if errors.As(err, &interrupted) && interrupted != nil && interrupted.PartialSaved {
				errPayload["partialSaved"] = true
			}
			sse.send("error", gin.H{"error": errPayload})
			return
		}
		sse.send("done", resp)
		return
	}

	resp, err := h.svc.SendTutorMessage(c.Request.Context(), user, turn)
	if err != nil {
		apierror.WriteError(c, mapAISecurityError(err), h.isProd)
		return
	}
	c.JSON(http.StatusCreated, resp)
}

func (h *AIHandler) deleteTutorSession(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	if err := h.svc.DeleteTutorSession(c.Request.Context(), user, c.Param("id")); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"deleted": true})
}

func (h *AIHandler) createTutorMasteryCheck(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.TutorMasteryCheckRequest
	if err := apierror.BindJSON(c, &in, true); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.GenerateTutorMasteryCheck(c.Request.Context(), user, c.Param("id"), in)
	if err != nil {
		apierror.WriteError(c, mapAISecurityError(err), h.isProd)
		return
	}
	c.JSON(http.StatusCreated, res)
}

func (h *AIHandler) submitTutorMasteryCheck(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.SubmitTutorMasteryCheckRequest
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.SubmitTutorMasteryCheck(c.Request.Context(), user, c.Param("id"), c.Param("practiceId"), in)
	if err != nil {
		apierror.WriteError(c, mapAISecurityError(err), h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

// ==================== Parent & Messaging AI Handlers ====================

func (h *AIHandler) generateParentWeeklyReport(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.GenerateWeeklyReportInput
	if err := apierror.BindJSON(c, &in, true); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	report, err := h.svc.GenerateParentWeeklyReport(c.Request.Context(), user, c.Param("studentId"), in)
	if err != nil {
		apierror.WriteError(c, mapAISecurityError(err), h.isProd)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"report": report})
}

func (h *AIHandler) translateMessage(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.TranslateMessageInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.TranslateMessage(c.Request.Context(), user, c.Param("messageId"), in)
	if err != nil {
		apierror.WriteError(c, mapAISecurityError(err), h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

// ==================== Document OCR Handler ====================

func (h *AIHandler) submitDocumentOCRPage(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.SubmitOCRPageInput
	if err := apierror.BindJSONWithLimit(c, &in, false, apierror.LargePayloadMaxJSONBodyBytes); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	detail, err := h.svc.SubmitDocumentOCRPage(c.Request.Context(), user, c.Param("id"), in)
	if err != nil {
		apierror.WriteError(c, mapAISecurityError(err), h.isProd)
		return
	}
	c.JSON(http.StatusOK, detail)
}
