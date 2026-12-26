package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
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
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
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
	baseHandler
	svc               *service.AIService
	schoolSettingsSvc *service.SchoolAISettingsService
	meteringStore     repository.AIMeteringStore
	now               func() time.Time
	testLimiter       *aiUserRateLimiter
	chatLimiter       *aiUserRateLimiter
	governor          *middleware.AIGovernor
}

func NewAIHandler(svc *service.AIService, authenticator *auth.Authenticator, isProd bool) *AIHandler {
	return &AIHandler{
		baseHandler: newBaseHandler(authenticator, isProd),
		svc:         svc,
		now:         func() time.Time { return time.Now().UTC() },
		testLimiter: newAIUserRateLimiter(defaultAITestRateLimit, defaultAIRateWindow),
		chatLimiter: newAIUserRateLimiter(defaultAIChatRateLimit, defaultAIRateWindow),
	}
}

// SetMeteringStore 注入只读配额与当日用量查询存储（用于 GET /api/ai/quota/me）。
func (h *AIHandler) SetMeteringStore(store repository.AIMeteringStore) {
	if h == nil {
		return
	}
	h.meteringStore = store
}

// SetSchoolSettingsService 注入学校级加密 AI 配置服务。
func (h *AIHandler) SetSchoolSettingsService(svc *service.SchoolAISettingsService) {
	if h == nil {
		return
	}
	h.schoolSettingsSvc = svc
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
		if user := h.currentUser(c); user != nil && strings.TrimSpace(user.ID) != "" {
			key = "user:" + strings.TrimSpace(user.ID)
		}
		if !limiter.Allow(key) {
			secs := max(int(limiter.window.Seconds()), 1)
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

func (h *AIHandler) RegisterRoutes(api *gin.RouterGroup) {
	requireAuth := h.authenticator.RequireAuth()
	quotaRoles := h.authenticator.RequireAuth("teacher", "student", "parent", "admin")
	teacherOrAdmin := h.authenticator.RequireAuth("teacher", "admin")
	studentOnly := h.authenticator.RequireAuth("student")
	parentOnly := h.authenticator.RequireAuth("parent")
	msgRoles := h.authenticator.RequireAuth("parent", "teacher", "admin")

	// Core AI provider discovery, public/auth status, personal quota status, school encrypted settings, connectivity check, and general chat (JSON + SSE)
	api.GET("/ai/status", h.authenticator.OptionalAuth(), h.getAIStatus)
	api.GET("/ai/quota/me", quotaRoles, h.getMyAIQuota)
	api.GET("/ai/providers", requireAuth, h.listProviders)
	api.GET("/school/ai-settings", teacherOrAdmin, h.getSchoolAISettings)
	api.PUT("/school/ai-settings", teacherOrAdmin, h.upsertSchoolAISettings)
	api.DELETE("/school/ai-settings", teacherOrAdmin, h.deleteSchoolAISettings)
	api.POST("/school/ai-settings/test", teacherOrAdmin, h.rateLimitMiddleware(h.testLimiter), h.testSchoolAISettings)
	api.POST("/ai/test", quotaRoles, h.rateLimitMiddleware(h.testLimiter), h.governMiddleware("ai.test"), h.testConnection)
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
		observability.SafeGo(reqCtx, "ai_sse_heartbeat", nil, func() {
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
	Role                string `json:"role"`
	PolicyRole          string `json:"policyRole"`
	Enabled             bool   `json:"enabled"`
	Unlimited           bool   `json:"unlimited"`
	DailyTokenLimit     int64  `json:"dailyTokenLimit"`
	TodayPlatformTokens int64  `json:"todayPlatformTokens"`
	RemainingTokens     *int64 `json:"remainingTokens"`
	Exceeded            bool   `json:"exceeded"`
	RPMLimit            int    `json:"rpmLimit"`
	MaxConcurrent       int    `json:"maxConcurrent"`
	ResetAt             string `json:"resetAt"`
	Degraded            bool   `json:"degraded,omitempty"`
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
		Role:      role,
		Unlimited: true,
		ResetAt:   nextUTCMidnightRFC3339(now),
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
		remaining := policy.DailyTokenLimit - usedTokens
		if remaining < 0 {
			remaining = 0
		}
		resp.RemainingTokens = &remaining
		resp.Exceeded = usedTokens >= policy.DailyTokenLimit
	} else {
		resp.Unlimited = true
		resp.RemainingTokens = nil
		resp.Exceeded = false
	}

	c.JSON(http.StatusOK, resp)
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

func (h *AIHandler) chat(c *gin.Context) {
	var in ai.ChatRequest
	if !h.bindJSON(c, &in, false) {
		return
	}
	if err := h.validateOptionalBaseURL(in.BaseURL); err != nil {
		h.writeError(c, err)
		return
	}

	user := h.currentUser(c)
	prep, err := h.svc.PrepareChat(c.Request.Context(), user, in)
	if err != nil {
		h.writeError(c, mapAISecurityError(err))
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
	if err == nil {
		setAIObservabilityHeaders(c, string(resp.Provider), resp.Model, resp.UsedFallback)
	}
	h.writeJSON(c, http.StatusOK, resp, mapAISecurityError(err))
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
	res := h.svc.RecognizeMistakePhoto(c.Request.Context(), user, in)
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
	imageDataURL, imgErr := ai.ResolveEffectiveImageDataURL(in.ImageDataURL, in.Attachments)
	if imgErr != nil {
		h.writeError(c, imgErr)
		return
	}
	in.ImageDataURL = imageDataURL

	turn, err := h.svc.PrepareTutorTurn(c.Request.Context(), user, c.Param("id"), in)
	if err != nil {
		h.writeError(c, mapAISecurityError(err))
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
	if err == nil {
		setAIObservabilityHeaders(c, string(resp.Provider), resp.Model, resp.UsedFallback)
	}
	h.writeJSON(c, http.StatusCreated, resp, mapAISecurityError(err))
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
