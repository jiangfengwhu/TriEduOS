package handler

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

const (
	maxFeedbackBodyBytes           = 16 * 1024               // 16 KiB
	maxFeedbackAttachmentBodyBytes = (5 << 20) + (512 << 10) // 5 MiB image + 512 KiB multipart framing
)

type FeedbackHandler struct {
	baseHandler
	svc               *service.FeedbackService
	auditSvc          *service.AuditService
	submitLimiter     *middleware.BoundedRateLimiter
	attachmentLimiter *middleware.BoundedRateLimiter
	idempotencyMW     gin.HandlerFunc
}

func NewFeedbackHandler(
	svc *service.FeedbackService,
	authenticator *auth.Authenticator,
	isProd bool,
) *FeedbackHandler {
	return &FeedbackHandler{
		baseHandler:       newBaseHandler(authenticator, isProd),
		svc:               svc,
		submitLimiter:     middleware.NewBoundedRateLimiter(10, time.Minute, middleware.DefaultMaxRateLimitEntries),
		attachmentLimiter: middleware.NewBoundedRateLimiter(30, time.Minute, middleware.DefaultMaxRateLimitEntries),
	}
}

func (h *FeedbackHandler) SetAuditService(auditSvc *service.AuditService) {
	h.auditSvc = auditSvc
}

func (h *FeedbackHandler) SetSubmitRateLimiter(limiter *middleware.BoundedRateLimiter) {
	if limiter != nil {
		h.submitLimiter = limiter
	}
}

func (h *FeedbackHandler) SetIdempotencyMiddleware(mw gin.HandlerFunc) {
	h.idempotencyMW = mw
}

func (h *FeedbackHandler) RegisterRoutes(api *gin.RouterGroup) {
	v1 := api.Group("/v1")
	{
		submitHandlers := []gin.HandlerFunc{h.authenticator.RequireAuth()}
		if h.idempotencyMW != nil {
			submitHandlers = append(submitHandlers, h.idempotencyMW)
		}
		submitHandlers = append(submitHandlers, h.submitFeedback)
		v1.POST("/feedback", submitHandlers...)
		v1.GET("/feedback/mine", h.authenticator.RequireAuth(), h.listMyFeedback)
		v1.POST("/feedback/attachments", h.authenticator.RequireAuth(), h.uploadFeedbackAttachment)
		v1.GET("/feedback/attachments/:attachmentId", h.authenticator.RequireAuth(), h.getFeedbackAttachment)

		adminFeedback := v1.Group("/observability/feedback", h.authenticator.RequireAuth("admin"))
		{
			adminFeedback.GET("", h.listSchoolFeedback)
			adminFeedback.PATCH("/:feedbackId", h.updateSchoolFeedbackStatus)
		}
	}
}

func (h *FeedbackHandler) submitFeedback(c *gin.Context) {
	user := h.currentUser(c)
	if user == nil {
		h.writeError(c, apierror.Unauthorized("UNAUTHORIZED", "请先登录后再提交问题反馈"))
		return
	}

	if h.submitLimiter != nil {
		rateKey := strings.TrimSpace(user.SchoolID) + ":" + strings.TrimSpace(user.ID)
		if rateKey == ":" {
			rateKey = strings.TrimSpace(c.ClientIP())
		}
		if allowed, _ := h.submitLimiter.Allow(rateKey); !allowed {
			h.writeError(c, apierror.TooManyRequests("FEEDBACK_RATE_LIMITED", "提交反馈过于频繁，请 1 分钟后再试"))
			return
		}
	}

	if c.Request == nil || c.Request.Body == nil {
		h.writeError(c, apierror.BadRequest("INVALID_JSON", "请求体不能为空"))
		return
	}
	raw, err := io.ReadAll(io.LimitReader(c.Request.Body, maxFeedbackBodyBytes+1))
	if err != nil {
		h.writeError(c, apierror.BadRequest("INVALID_JSON", "读取反馈请求内容失败"))
		return
	}
	if len(raw) > maxFeedbackBodyBytes {
		h.writeError(c, apierror.BadRequest("PAYLOAD_TOO_LARGE", "反馈内容超过 16 KiB 上限，请精简后再提交"))
		return
	}
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		h.writeError(c, apierror.BadRequest("INVALID_JSON", "请求体必须为有效 JSON"))
		return
	}

	var input service.SubmitFeedbackInput
	if err := json.Unmarshal(trimmed, &input); err != nil {
		h.writeError(c, apierror.BadRequest("INVALID_JSON", "请求体 JSON 格式不正确"))
		return
	}

	ticket, err := h.svc.SubmitFeedback(
		c.Request.Context(),
		user,
		observability.RequestIDFromGin(c),
		input,
	)
	if err != nil {
		h.writeError(c, err)
		return
	}

	h.writeJSON(c, http.StatusCreated, gin.H{
		"feedback":    ticket,
		"receiptCode": ticket.ReceiptCode,
	}, nil)
}

func (h *FeedbackHandler) listMyFeedback(c *gin.Context) {
	user := h.currentUser(c)
	if user == nil {
		h.writeError(c, apierror.Unauthorized("UNAUTHORIZED", "请先登录后再查看个人反馈记录"))
		return
	}

	limit := parseQueryIntBounded(c.Query("limit"), 20, 1, repository.MaxMyFeedbackPageLimit)
	offset := parseQueryIntBounded(c.Query("offset"), 0, 0, 100000)
	status := strings.TrimSpace(c.Query("status"))

	items, total, summary, err := h.svc.ListMyFeedback(c.Request.Context(), user, status, limit, offset)
	if err != nil {
		h.writeError(c, err)
		return
	}

	h.writeJSON(c, http.StatusOK, gin.H{
		"items":   items,
		"total":   total,
		"limit":   limit,
		"offset":  offset,
		"summary": summary,
	}, nil)
}

func (h *FeedbackHandler) uploadFeedbackAttachment(c *gin.Context) {
	user := h.currentUser(c)
	if user == nil {
		h.writeError(c, apierror.Unauthorized("UNAUTHORIZED", "请先登录后再上传截图附件"))
		return
	}

	if h.attachmentLimiter != nil {
		rateKey := strings.TrimSpace(user.SchoolID) + ":" + strings.TrimSpace(user.ID)
		if rateKey == ":" {
			rateKey = strings.TrimSpace(c.ClientIP())
		}
		if allowed, _ := h.attachmentLimiter.Allow(rateKey); !allowed {
			h.writeError(c, apierror.TooManyRequests("FEEDBACK_ATTACHMENT_RATE_LIMITED", "上传截图过于频繁，请稍后再试"))
			return
		}
	}

	reqCT := strings.ToLower(c.GetHeader("Content-Type"))
	if !strings.Contains(reqCT, "multipart/form-data") {
		h.writeError(c, apierror.BadRequest("INVALID_FORM_DATA", "请使用 multipart/form-data 格式上传截图附件"))
		return
	}

	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxFeedbackAttachmentBodyBytes)
	if err := c.Request.ParseMultipartForm(2 << 20); err != nil {
		if _, ok := errors.AsType[*http.MaxBytesError](err); ok || strings.Contains(err.Error(), "http: request body too large") {
			h.writeError(c, apierror.PayloadTooLarge("FILE_TOO_LARGE", "单张截图不能超过 5 MiB，请压缩后重试"))
			return
		}
		h.writeError(c, apierror.BadRequest("INVALID_FORM_DATA", "解析截图上传表单失败"))
		return
	}
	defer func() {
		if c.Request.MultipartForm != nil {
			_ = c.Request.MultipartForm.RemoveAll()
		}
	}()

	file, header, err := c.Request.FormFile("file")
	if err != nil {
		h.writeError(c, apierror.BadRequest("VALIDATION_ERROR", "请选择要上传的截图文件（字段名 file）"))
		return
	}
	defer func() { _ = file.Close() }()

	fileCT := header.Header.Get("Content-Type")
	if strings.TrimSpace(fileCT) == "" {
		fileCT = "application/octet-stream"
	}

	att, err := h.svc.UploadFeedbackAttachment(
		c.Request.Context(),
		user,
		header.Filename,
		fileCT,
		file,
	)
	if err != nil {
		if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
			h.writeError(c, apierror.PayloadTooLarge("FILE_TOO_LARGE", "单张截图不能超过 5 MiB，请压缩后重试"))
			return
		}
		h.writeError(c, err)
		return
	}

	h.writeJSON(c, http.StatusCreated, gin.H{
		"attachment": att,
	}, nil)
}

func (h *FeedbackHandler) getFeedbackAttachment(c *gin.Context) {
	user := h.currentUser(c)
	if user == nil {
		h.writeError(c, apierror.Unauthorized("UNAUTHORIZED", "请先登录后再查看截图附件"))
		return
	}

	attachmentID := strings.TrimSpace(c.Param("attachmentId"))
	if attachmentID == "" {
		h.writeError(c, apierror.BadRequest("MISSING_ATTACHMENT_ID", "缺少截图附件标识"))
		return
	}

	res, err := h.svc.OpenFeedbackAttachment(c.Request.Context(), user, attachmentID)
	if err != nil {
		h.writeError(c, err)
		return
	}
	defer func() { _ = res.Body.Close() }()

	c.Header("Content-Disposition", fmt.Sprintf(`%s; filename="%s"`, res.Disposition, res.Filename))
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("Cache-Control", "private, max-age=300")
	if res.ContentType != "" {
		c.Header("Content-Type", res.ContentType)
	}
	http.ServeContent(c.Writer, c.Request, res.Filename, res.ModTime, res.Body)
}

func (h *FeedbackHandler) listSchoolFeedback(c *gin.Context) {
	user := h.currentUser(c)
	if user == nil || user.Role != "admin" {
		h.writeError(c, apierror.Forbidden("FORBIDDEN", "仅学校管理员可查看校内反馈工单"))
		return
	}
	schoolID := strings.TrimSpace(user.SchoolID)
	if schoolID == "" {
		h.writeError(c, apierror.Forbidden("SCHOOL_SCOPE_REQUIRED", "当前管理员未绑定所属学校，无法查询校内反馈"))
		return
	}

	filter := repository.FeedbackListFilter{
		SchoolID: schoolID,
		Status:   strings.TrimSpace(c.Query("status")),
		Category: strings.TrimSpace(c.Query("category")),
		UserRole: strings.TrimSpace(c.Query("role")),
		Query:    strings.TrimSpace(c.Query("q")),
		Limit:    parseQueryIntBounded(c.Query("limit"), 20, 1, 100),
		Offset:   parseQueryIntBounded(c.Query("offset"), 0, 0, 100000),
	}

	items, total, summary, err := h.svc.ListSchoolFeedback(c.Request.Context(), filter)
	if err != nil {
		h.writeError(c, err)
		return
	}
	h.writeJSON(c, http.StatusOK, gin.H{
		"items":   items,
		"total":   total,
		"limit":   filter.Limit,
		"offset":  filter.Offset,
		"summary": summary,
	}, nil)
}

func (h *FeedbackHandler) updateSchoolFeedbackStatus(c *gin.Context) {
	user := h.currentUser(c)
	if user == nil || user.Role != "admin" {
		h.writeError(c, apierror.Forbidden("FORBIDDEN", "仅学校管理员可处理反馈工单"))
		return
	}
	schoolID := strings.TrimSpace(user.SchoolID)
	if schoolID == "" {
		h.writeError(c, apierror.Forbidden("SCHOOL_SCOPE_REQUIRED", "当前管理员未绑定所属学校"))
		return
	}
	feedbackID := strings.TrimSpace(c.Param("feedbackId"))

	var req struct {
		Status         string `json:"status"`
		ResolutionNote string `json:"resolutionNote"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		h.writeError(c, apierror.BadRequest("INVALID_JSON", "请求体必须为有效 JSON"))
		return
	}

	before, updated, err := h.svc.UpdateSchoolFeedbackStatus(
		c.Request.Context(),
		schoolID,
		feedbackID,
		req.Status,
		req.ResolutionNote,
		user.ID,
	)
	if err != nil {
		h.writeError(c, err)
		return
	}

	if h.auditSvc != nil && before != nil && updated != nil {
		if auditErr := h.auditSvc.Record(c.Request.Context(), service.AuditRecordInput{
			SchoolID:     schoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "observability.feedback.status_update",
			ResourceType: "user_feedback_ticket",
			ResourceID:   updated.ID,
			BeforeSnapshot: map[string]any{
				"status":         before.Status,
				"resolutionNote": before.ResolutionNote,
			},
			AfterSnapshot: map[string]any{
				"status":         updated.Status,
				"resolutionNote": updated.ResolutionNote,
				"resolvedBy":     updated.ResolvedBy,
			},
		}); auditErr != nil {
			slog.WarnContext(c.Request.Context(), "feedback_status_audit_failed",
				slog.String("feedback_id", updated.ID),
				slog.String("error", observability.RedactString(auditErr.Error(), 256)),
			)
		}
	}

	h.writeJSON(c, http.StatusOK, gin.H{
		"feedback": updated,
	}, nil)
}
