package handler

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

// ClassCommentHandler 处理作业公开评论、提交私密评论、公告追问与班级答疑讨论区 HTTP 接口。
type ClassCommentHandler struct {
	baseHandler
	svc         *service.ClassCommentService
	postLimiter *middleware.BoundedRateLimiter
}

func NewClassCommentHandler(svc *service.ClassCommentService, authenticator *auth.Authenticator, isProd bool) *ClassCommentHandler {
	return &ClassCommentHandler{
		baseHandler: newBaseHandler(authenticator, isProd),
		svc:         svc,
		postLimiter: middleware.NewBoundedRateLimiter(20, time.Minute, middleware.DefaultMaxRateLimitEntries),
	}
}

func (h *ClassCommentHandler) RegisterRoutes(api *gin.RouterGroup) {
	anyAuth := h.authenticator.RequireAuth()
	teacherOrAdmin := h.authenticator.RequireAuth("teacher", "admin")
	rateLimit := h.commentRateLimitMiddleware()

	// 作业公开答疑评论流与开关
	api.GET("/assignments/:assignmentId/comments", anyAuth, h.listAssignmentComments)
	api.POST("/assignments/:assignmentId/comments", anyAuth, rateLimit, h.createAssignmentComment)
	api.PATCH("/assignments/:assignmentId/comments-setting", teacherOrAdmin, h.setAssignmentCommentsSetting)

	// 作业提交私密评论流
	api.GET("/submissions/:submissionId/comments", anyAuth, h.listSubmissionComments)
	api.POST("/submissions/:submissionId/comments", anyAuth, rateLimit, h.createSubmissionComment)

	// 班级公告追问评论流
	api.GET("/announcements/:id/comments", anyAuth, h.listAnnouncementComments)
	api.POST("/announcements/:id/comments", anyAuth, rateLimit, h.createAnnouncementComment)

	// 班级答疑讨论区
	api.GET("/classes/:classId/qa-comments", anyAuth, h.listClassQAComments)
	api.POST("/classes/:classId/qa-comments", anyAuth, rateLimit, h.createClassQAComment)

	// 单条评论管理（置顶/标记已解决/软删除）
	api.PATCH("/comments/:commentId", teacherOrAdmin, h.updateCommentModeration)
	api.DELETE("/comments/:commentId", anyAuth, h.deleteComment)
}

func (h *ClassCommentHandler) commentRateLimitMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		if h.postLimiter == nil {
			c.Next()
			return
		}
		user := h.currentUser(c)
		key := "comment:" + c.ClientIP()
		if user != nil && user.ID != "" {
			key = "comment:user:" + user.ID
		}
		allowed, retryAfter := h.postLimiter.Allow(key)
		if !allowed {
			sec := int(retryAfter.Seconds())
			if sec < 1 {
				sec = 1
			}
			c.Header("Retry-After", strconv.Itoa(sec))
			h.writeError(c, apierror.TooManyRequests("RATE_LIMITED", "发帖过于频繁，请稍后再试"))
			c.Abort()
			return
		}
		c.Next()
	}
}

// parseListCommentsOptions 安全解析评论列表查询参数（limit/offset/before），
// 忽略非法或空值并交由 repository.NormalizeListCommentsOptions 统一规范化与钳位。
func parseListCommentsOptions(c *gin.Context) repository.ListCommentsOptions {
	if c == nil {
		return repository.NormalizeListCommentsOptions(repository.ListCommentsOptions{})
	}
	return repository.NormalizeListCommentsOptions(repository.ListCommentsOptions{
		Limit:  parsePositiveIntQuery(c, "limit", 0),
		Offset: parseNonNegativeIntQuery(c, "offset", 0),
		Before: strings.TrimSpace(c.Query("before")),
	})
}

func (h *ClassCommentHandler) listAssignmentComments(c *gin.Context) {
	user := h.currentUser(c)
	opts := parseListCommentsOptions(c)
	res, err := h.svc.ListAssignmentComments(c.Request.Context(), user, c.Param("assignmentId"), opts)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *ClassCommentHandler) createAssignmentComment(c *gin.Context) {
	user := h.currentUser(c)
	var in service.CreateClassCommentInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	item, err := h.svc.CreateAssignmentComment(c.Request.Context(), user, c.Param("assignmentId"), in)
	h.writeJSON(c, http.StatusCreated, gin.H{"comment": item}, err)
}

func (h *ClassCommentHandler) setAssignmentCommentsSetting(c *gin.Context) {
	user := h.currentUser(c)
	var body struct {
		AllowComments bool `json:"allowComments"`
	}
	if !h.bindJSON(c, &body, false) {
		return
	}
	res, err := h.svc.SetAssignmentAllowComments(c.Request.Context(), user, c.Param("assignmentId"), body.AllowComments)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *ClassCommentHandler) listSubmissionComments(c *gin.Context) {
	user := h.currentUser(c)
	opts := parseListCommentsOptions(c)
	res, err := h.svc.ListSubmissionComments(c.Request.Context(), user, c.Param("submissionId"), opts)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *ClassCommentHandler) createSubmissionComment(c *gin.Context) {
	user := h.currentUser(c)
	var in service.CreateClassCommentInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	item, err := h.svc.CreateSubmissionComment(c.Request.Context(), user, c.Param("submissionId"), in)
	h.writeJSON(c, http.StatusCreated, gin.H{"comment": item}, err)
}

func (h *ClassCommentHandler) listAnnouncementComments(c *gin.Context) {
	user := h.currentUser(c)
	opts := parseListCommentsOptions(c)
	res, err := h.svc.ListAnnouncementComments(c.Request.Context(), user, c.Param("id"), opts)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *ClassCommentHandler) createAnnouncementComment(c *gin.Context) {
	user := h.currentUser(c)
	var in service.CreateClassCommentInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	item, err := h.svc.CreateAnnouncementComment(c.Request.Context(), user, c.Param("id"), in)
	h.writeJSON(c, http.StatusCreated, gin.H{"comment": item}, err)
}

func (h *ClassCommentHandler) listClassQAComments(c *gin.Context) {
	user := h.currentUser(c)
	opts := parseListCommentsOptions(c)
	res, err := h.svc.ListClassQAComments(c.Request.Context(), user, c.Param("classId"), opts)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *ClassCommentHandler) createClassQAComment(c *gin.Context) {
	user := h.currentUser(c)
	var in service.CreateClassCommentInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	item, err := h.svc.CreateClassQAComment(c.Request.Context(), user, c.Param("classId"), in)
	h.writeJSON(c, http.StatusCreated, gin.H{"comment": item}, err)
}

func (h *ClassCommentHandler) updateCommentModeration(c *gin.Context) {
	user := h.currentUser(c)
	var in service.UpdateClassCommentInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	item, err := h.svc.UpdateCommentModeration(c.Request.Context(), user, c.Param("commentId"), in)
	h.writeJSON(c, http.StatusOK, gin.H{"comment": item}, err)
}

func (h *ClassCommentHandler) deleteComment(c *gin.Context) {
	user := h.currentUser(c)
	err := h.svc.DeleteComment(c.Request.Context(), user, c.Param("commentId"))
	h.writeJSON(c, http.StatusOK, gin.H{"deleted": true}, err)
}
