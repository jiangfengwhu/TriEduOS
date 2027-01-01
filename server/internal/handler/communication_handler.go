package handler

import (
	"fmt"
	"net/http"
	"net/url"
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

type CommunicationHandler struct {
	baseHandler
	svc              *service.CommunicationService
	auditSvc         *service.AuditService
	batchSendLimiter *middleware.BoundedRateLimiter
	idempotencyMW    gin.HandlerFunc
}

func NewCommunicationHandler(svc *service.CommunicationService, authenticator *auth.Authenticator, isProd bool) *CommunicationHandler {
	return &CommunicationHandler{
		baseHandler:      newBaseHandler(authenticator, isProd),
		svc:              svc,
		batchSendLimiter: middleware.NewBoundedRateLimiter(10, time.Minute, middleware.DefaultMaxRateLimitEntries),
	}
}

func (h *CommunicationHandler) SetAuditService(auditSvc *service.AuditService) {
	h.auditSvc = auditSvc
}

func (h *CommunicationHandler) SetBatchSendRateLimiter(limiter *middleware.BoundedRateLimiter) {
	if limiter != nil {
		h.batchSendLimiter = limiter
	}
}

func (h *CommunicationHandler) SetIdempotencyMiddleware(mw gin.HandlerFunc) {
	h.idempotencyMW = mw
}

func (h *CommunicationHandler) withIdempotency(authMW gin.HandlerFunc, target gin.HandlerFunc) []gin.HandlerFunc {
	if h.idempotencyMW != nil {
		return []gin.HandlerFunc{authMW, h.idempotencyMW, target}
	}
	return []gin.HandlerFunc{authMW, target}
}

func (h *CommunicationHandler) RegisterRoutes(api *gin.RouterGroup) {
	anyAuth := h.authenticator.RequireAuth()
	teacherOrAdmin := h.authenticator.RequireAuth("teacher", "admin")
	parentOnly := h.authenticator.RequireAuth("parent")
	parentOrAdmin := h.authenticator.RequireAuth("parent", "admin")
	msgRoles := h.authenticator.RequireAuth("parent", "teacher", "admin")

	// Notifications & Preferences
	api.GET("/badges/summary", anyAuth, h.getBadgeSummary)
	api.GET("/notifications", anyAuth, h.listNotifications)
	api.POST("/notifications/read-all", anyAuth, h.markAllNotificationsRead)
	api.POST("/notifications/:id/read", anyAuth, h.markNotificationRead)
	api.GET("/notification-preferences", anyAuth, h.getNotificationPreferences)
	api.PUT("/notification-preferences", anyAuth, h.updateNotificationPreferences)

	// Announcements & Receipts
	api.GET("/announcements", anyAuth, h.listAnnouncements)
	api.POST("/announcements", teacherOrAdmin, h.createAnnouncement)
	api.PATCH("/announcements/:id", teacherOrAdmin, h.updateAnnouncement)
	api.POST("/announcements/:id/remind", teacherOrAdmin, h.remindUnreadParents)
	api.PATCH("/announcements/:id/pin", teacherOrAdmin, h.pinAnnouncement)
	api.DELETE("/announcements/:id", teacherOrAdmin, h.deleteAnnouncement)
	api.POST("/announcements/:id/acknowledge", anyAuth, h.acknowledgeAnnouncement)
	api.GET("/announcements/:id/receipts", teacherOrAdmin, h.getAnnouncementReceipts)
	api.GET("/announcements/:id/receipts/export", teacherOrAdmin, h.exportAnnouncementReceiptsCSV)
	api.GET("/announcements/:id/form", anyAuth, h.getAnnouncementForm)
	api.POST("/announcements/:id/form/submit", anyAuth, h.submitAnnouncementForm)
	api.GET("/announcements/:id/form/summary", teacherOrAdmin, h.getAnnouncementFormSummary)
	api.GET("/announcements/:id/form/export", teacherOrAdmin, h.exportAnnouncementFormCSV)
	api.POST("/announcements/:id/form/remind", teacherOrAdmin, h.remindUnsubmittedFormParents)

	// Home-School Messaging
	api.POST("/messages", h.withIdempotency(anyAuth, h.sendDirectMessage)...)
	api.DELETE("/messages/:messageId/recall", msgRoles, h.recallMessage)
	api.GET("/parent/unread-summary", parentOrAdmin, h.getParentUnreadSummary)
	api.GET("/parent/children/:studentId/threads", parentOnly, h.listParentThreads)
	api.GET("/parent/children/:studentId/threads/:teacherId/messages", parentOnly, h.getParentThreadMessages)
	api.POST("/parent/children/:studentId/threads/:teacherId/messages", h.withIdempotency(parentOnly, h.sendParentThreadMessage)...)
	api.POST("/parent/children/:studentId/threads/:teacherId/messages/:messageId/cancel", parentOnly, h.cancelParentScheduledMessage)
	api.POST("/parent/children/:studentId/threads/:teacherId/messages/:messageId/send-now", parentOnly, h.sendParentScheduledMessageNow)
	api.GET("/teacher/messages/threads", teacherOrAdmin, h.listTeacherThreads)
	api.GET("/teacher/messages/threads/:studentId/:parentId", teacherOrAdmin, h.getTeacherThreadMessages)
	api.POST("/teacher/messages/threads/:studentId/:parentId", h.withIdempotency(teacherOrAdmin, h.sendTeacherThreadMessage)...)
	api.POST("/teacher/messages/batch", teacherOrAdmin, h.batchSendRateLimitMiddleware(), h.sendTeacherBatchMessages)

	// Parent Child Overview, Hub, Unified Feed & Weekly Reports
	api.GET("/parent/feed", parentOnly, h.getUnifiedParentFeed)
	api.GET("/parent/children/:studentId/overview", parentOnly, h.getChildOverview)
	api.GET("/parent/children/:studentId/hub", parentOnly, h.getChildHub)
	api.GET("/parent/children/:studentId/reports", parentOnly, h.listWeeklyReports)
	api.GET("/parent/children/:studentId/reports/:reportId", parentOnly, h.getWeeklyReport)
	api.PATCH("/parent/children/:studentId/reports/:reportId", parentOnly, h.updateWeeklyReport)
	api.PATCH("/parent/children/:studentId/reports/:reportId/checklist", parentOnly, h.updateWeeklyReportChecklist)
	api.GET("/parent/children/:studentId/weekly-email-summary/preview", parentOnly, h.getParentWeeklyEmailSummaryPreview)
	api.POST("/parent/children/:studentId/weekly-email-summary/test", parentOnly, h.sendTestParentWeeklyEmailSummary)
}

func (h *CommunicationHandler) getBadgeSummary(c *gin.Context) {
	user := h.currentUser(c)
	skipParam := c.Query("skipMessages")
	skipMessages := skipParam == "1" || skipParam == "true"

	res, err := h.svc.GetBadgeSummary(c.Request.Context(), user, skipMessages)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *CommunicationHandler) listNotifications(c *gin.Context) {
	user := h.currentUser(c)
	unreadParam := c.Query("unreadOnly")
	unreadOnly := unreadParam == "1" || unreadParam == "true"
	category := c.Query("category")
	limit := parseIntQuery(c, "limit", 0)
	offset := parseIntQuery(c, "offset", 0)

	res, err := h.svc.ListNotifications(c.Request.Context(), user, unreadOnly, category, limit, offset)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *CommunicationHandler) markAllNotificationsRead(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.MarkAllNotificationsRead(c.Request.Context(), user)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *CommunicationHandler) markNotificationRead(c *gin.Context) {
	user := h.currentUser(c)
	item, err := h.svc.MarkNotificationRead(c.Request.Context(), user, c.Param("id"))
	h.writeJSON(c, http.StatusOK, gin.H{"notification": item}, err)
}

func (h *CommunicationHandler) getNotificationPreferences(c *gin.Context) {
	user := h.currentUser(c)
	pref, err := h.svc.GetNotificationPreferences(c.Request.Context(), user.ID)
	h.writeJSON(c, http.StatusOK, gin.H{"preferences": pref}, err)
}

func (h *CommunicationHandler) updateNotificationPreferences(c *gin.Context) {
	user := h.currentUser(c)
	var in service.UpdateNotificationPreferencesInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	pref, err := h.svc.UpdateNotificationPreferences(c.Request.Context(), user, in)
	h.writeJSON(c, http.StatusOK, gin.H{"preferences": pref}, err)
}

func (h *CommunicationHandler) listAnnouncements(c *gin.Context) {
	user := h.currentUser(c)
	items, err := h.svc.ListAnnouncements(c.Request.Context(), user, c.Query("classId"))
	h.writeJSON(c, http.StatusOK, gin.H{"announcements": items}, err)
}

func (h *CommunicationHandler) createAnnouncement(c *gin.Context) {
	user := h.currentUser(c)
	var in service.CreateAnnouncementInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	created, err := h.svc.CreateAnnouncement(c.Request.Context(), user, in)
	h.writeJSON(c, http.StatusCreated, gin.H{"announcement": created}, err)
}

func (h *CommunicationHandler) updateAnnouncement(c *gin.Context) {
	user := h.currentUser(c)
	var in service.UpdateAnnouncementInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	updated, err := h.svc.UpdateAnnouncement(c.Request.Context(), user, c.Param("id"), in)
	h.writeJSON(c, http.StatusOK, gin.H{"announcement": updated}, err)
}

func (h *CommunicationHandler) remindUnreadParents(c *gin.Context) {
	user := h.currentUser(c)
	var in struct {
		ParentIDs     *[]string `json:"parentIds"`
		ParentUserIDs *[]string `json:"parentUserIds"`
	}
	if !h.bindJSON(c, &in, true) {
		return
	}
	var (
		targetParentIDs []string
		explicitTargets bool
	)
	if in.ParentIDs != nil {
		explicitTargets = true
		targetParentIDs = *in.ParentIDs
	} else if in.ParentUserIDs != nil {
		explicitTargets = true
		targetParentIDs = *in.ParentUserIDs
	}
	res, err := h.svc.RemindUnreadParents(c.Request.Context(), user, c.Param("id"), targetParentIDs, explicitTargets)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *CommunicationHandler) pinAnnouncement(c *gin.Context) {
	user := h.currentUser(c)
	var in struct {
		IsPinned *bool `json:"isPinned"`
	}
	if !h.bindJSON(c, &in, true) {
		return
	}
	res, err := h.svc.SetAnnouncementPinned(c.Request.Context(), user, c.Param("id"), in.IsPinned)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *CommunicationHandler) deleteAnnouncement(c *gin.Context) {
	user := h.currentUser(c)
	ctx := c.Request.Context()
	annID := c.Param("id")
	var beforeSnap map[string]any
	if h.auditSvc != nil {
		beforeSnap = h.auditSvc.LoadAnnouncementSnapshot(ctx, annID)
	}
	if err := h.svc.DeleteAnnouncement(ctx, user, annID); err != nil {
		h.writeError(c, err)
		return
	}
	if h.auditSvc != nil && user != nil {
		if err := h.auditSvc.Record(ctx, service.AuditRecordInput{
			SchoolID:       user.SchoolID,
			ActorID:        user.ID,
			ActorRole:      user.Role,
			Action:         "announcement.delete",
			ResourceType:   "announcement",
			ResourceID:     annID,
			BeforeSnapshot: beforeSnap,
			AfterSnapshot:  map[string]any{"deleted": true},
		}); err != nil {
			h.writeError(c, err)
			return
		}
	}
	c.JSON(http.StatusOK, gin.H{"deleted": true})
}

func (h *CommunicationHandler) acknowledgeAnnouncement(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.AcknowledgeAnnouncement(c.Request.Context(), user, c.Param("id"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *CommunicationHandler) getAnnouncementReceipts(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.GetAnnouncementReceipts(c.Request.Context(), user, c.Param("id"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *CommunicationHandler) exportAnnouncementReceiptsCSV(c *gin.Context) {
	user := h.currentUser(c)
	filename, data, err := h.svc.ExportAnnouncementReceiptsCSV(c.Request.Context(), user, c.Param("id"))
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.Header("Content-Type", "text/csv; charset=utf-8")
	c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="announcement-receipts.csv"; filename*=UTF-8''%s`, url.PathEscape(filename)))
	c.Header("X-Content-Type-Options", "nosniff")
	c.Data(http.StatusOK, "text/csv; charset=utf-8", data)
}

func (h *CommunicationHandler) getAnnouncementForm(c *gin.Context) {
	user := h.currentUser(c)
	form, err := h.svc.GetAnnouncementForm(c.Request.Context(), user, c.Param("id"))
	h.writeJSON(c, http.StatusOK, gin.H{"form": form}, err)
}

func (h *CommunicationHandler) submitAnnouncementForm(c *gin.Context) {
	user := h.currentUser(c)
	var in service.SubmitAnnouncementFormInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	sub, err := h.svc.SubmitAnnouncementForm(c.Request.Context(), user, c.Param("id"), in)
	h.writeJSON(c, http.StatusOK, gin.H{"submission": sub}, err)
}

func (h *CommunicationHandler) getAnnouncementFormSummary(c *gin.Context) {
	user := h.currentUser(c)
	summary, err := h.svc.GetAnnouncementFormSummary(c.Request.Context(), user, c.Param("id"))
	h.writeJSON(c, http.StatusOK, summary, err)
}

func (h *CommunicationHandler) exportAnnouncementFormCSV(c *gin.Context) {
	user := h.currentUser(c)
	filename, data, err := h.svc.ExportAnnouncementFormCSV(c.Request.Context(), user, c.Param("id"))
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.Header("Content-Type", "text/csv; charset=utf-8")
	c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="announcement-form.csv"; filename*=UTF-8''%s`, url.PathEscape(filename)))
	c.Header("X-Content-Type-Options", "nosniff")
	c.Data(http.StatusOK, "text/csv; charset=utf-8", data)
}

func (h *CommunicationHandler) remindUnsubmittedFormParents(c *gin.Context) {
	user := h.currentUser(c)
	var in struct {
		ParentIDs     *[]string `json:"parentIds"`
		ParentUserIDs *[]string `json:"parentUserIds"`
	}
	if !h.bindJSON(c, &in, true) {
		return
	}
	var (
		targetParentIDs []string
		explicitTargets bool
	)
	if in.ParentIDs != nil {
		explicitTargets = true
		targetParentIDs = *in.ParentIDs
	} else if in.ParentUserIDs != nil {
		explicitTargets = true
		targetParentIDs = *in.ParentUserIDs
	}
	res, err := h.svc.RemindUnsubmittedFormParents(c.Request.Context(), user, c.Param("id"), targetParentIDs, explicitTargets)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *CommunicationHandler) sendDirectMessage(c *gin.Context) {
	user := h.currentUser(c)
	var in service.DirectMessageInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	msg, err := h.svc.SendDirectMessage(c.Request.Context(), user, in)
	h.writeJSON(c, http.StatusCreated, gin.H{"message": msg}, err)
}

func (h *CommunicationHandler) recallMessage(c *gin.Context) {
	user := h.currentUser(c)
	ctx := c.Request.Context()
	msgID := c.Param("messageId")
	var beforeSnap map[string]any
	if h.auditSvc != nil {
		beforeSnap = h.auditSvc.LoadMessageSnapshot(ctx, msgID)
	}
	res, err := h.svc.RecallMessage(ctx, user, msgID)
	if err != nil {
		h.writeError(c, err)
		return
	}
	if h.auditSvc != nil && user != nil {
		if err := h.auditSvc.Record(ctx, service.AuditRecordInput{
			SchoolID:       user.SchoolID,
			ActorID:        user.ID,
			ActorRole:      user.Role,
			Action:         "message.recall",
			ResourceType:   "home_school_message",
			ResourceID:     msgID,
			BeforeSnapshot: beforeSnap,
			AfterSnapshot:  map[string]any{"recalled": true},
		}); err != nil {
			h.writeError(c, err)
			return
		}
	}
	c.JSON(http.StatusOK, res)
}

func (h *CommunicationHandler) getParentUnreadSummary(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.GetUnreadSummaryForParent(c.Request.Context(), user)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *CommunicationHandler) listParentThreads(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.ListParentThreads(c.Request.Context(), user, c.Param("studentId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func parseThreadMessagesQueryOptions(c *gin.Context) (repository.ThreadMessagesQueryOptions, error) {
	opts := repository.ThreadMessagesQueryOptions{
		Limit: repository.DefaultThreadMessagesLimit,
	}
	if rawLimit := strings.TrimSpace(c.Query("limit")); rawLimit != "" {
		v, err := strconv.Atoi(rawLimit)
		if err != nil || v < 1 || v > repository.MaxThreadMessagesLimit {
			return repository.ThreadMessagesQueryOptions{}, apierror.BadRequest(
				"INVALID_LIMIT",
				fmt.Sprintf("limit must be an integer between 1 and %d", repository.MaxThreadMessagesLimit),
			)
		}
		opts.Limit = v
	}

	rawCursor := strings.TrimSpace(c.Query("beforeCursor"))
	if rawCursor != "" {
		cursor, err := repository.ParseThreadMessageCursor(rawCursor)
		if err != nil {
			return repository.ThreadMessagesQueryOptions{}, err
		}
		opts.Before = cursor
		return opts, nil
	}

	rawBeforeCreatedAt := strings.TrimSpace(c.Query("beforeCreatedAt"))
	rawBeforeID := strings.TrimSpace(c.Query("beforeId"))
	if rawBeforeCreatedAt != "" || rawBeforeID != "" {
		if rawBeforeCreatedAt == "" || rawBeforeID == "" {
			return repository.ThreadMessagesQueryOptions{}, apierror.BadRequest(
				"INVALID_CURSOR",
				"beforeCreatedAt and beforeId must both be provided",
			)
		}
		ts, err := time.Parse(time.RFC3339Nano, rawBeforeCreatedAt)
		if err != nil {
			return repository.ThreadMessagesQueryOptions{}, apierror.BadRequest(
				"INVALID_CURSOR",
				"Invalid beforeCreatedAt timestamp",
			)
		}
		opts.Before = &repository.ThreadMessagesCursor{
			CreatedAt: ts.UTC(),
			ID:        rawBeforeID,
		}
	}

	return opts, nil
}

func (h *CommunicationHandler) getParentThreadMessages(c *gin.Context) {
	user := h.currentUser(c)
	opts, err := parseThreadMessagesQueryOptions(c)
	if err != nil {
		h.writeError(c, err)
		return
	}
	res, err := h.svc.GetParentThreadMessages(c.Request.Context(), user, c.Param("studentId"), c.Param("teacherId"), opts)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *CommunicationHandler) sendParentThreadMessage(c *gin.Context) {
	user := h.currentUser(c)
	var in service.SendThreadMessageInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	msg, err := h.svc.SendParentThreadMessage(c.Request.Context(), user, c.Param("studentId"), c.Param("teacherId"), in)
	h.writeJSON(c, http.StatusCreated, gin.H{"message": msg}, err)
}

func (h *CommunicationHandler) cancelParentScheduledMessage(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.CancelParentScheduledMessage(
		c.Request.Context(),
		user,
		c.Param("studentId"),
		c.Param("teacherId"),
		c.Param("messageId"),
	)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *CommunicationHandler) sendParentScheduledMessageNow(c *gin.Context) {
	user := h.currentUser(c)
	msg, err := h.svc.SendParentScheduledMessageNow(
		c.Request.Context(),
		user,
		c.Param("studentId"),
		c.Param("teacherId"),
		c.Param("messageId"),
	)
	h.writeJSON(c, http.StatusOK, gin.H{"message": msg}, err)
}

func parseUnreadOnlyQuery(raw string) bool {
	v := strings.ToLower(strings.TrimSpace(raw))
	return v == "1" || v == "true"
}

func (h *CommunicationHandler) listTeacherThreads(c *gin.Context) {
	user := h.currentUser(c)
	unreadOnly := parseUnreadOnlyQuery(c.Query("unreadOnly"))
	res, err := h.svc.ListTeacherThreads(c.Request.Context(), user, c.Query("classId"), unreadOnly)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *CommunicationHandler) getTeacherThreadMessages(c *gin.Context) {
	user := h.currentUser(c)
	opts, err := parseThreadMessagesQueryOptions(c)
	if err != nil {
		h.writeError(c, err)
		return
	}
	res, err := h.svc.GetTeacherThreadMessages(c.Request.Context(), user, c.Param("studentId"), c.Param("parentId"), opts)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *CommunicationHandler) sendTeacherThreadMessage(c *gin.Context) {
	user := h.currentUser(c)
	var in service.SendThreadMessageInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	msg, err := h.svc.SendTeacherThreadMessage(c.Request.Context(), user, c.Param("studentId"), c.Param("parentId"), in)
	h.writeJSON(c, http.StatusCreated, gin.H{"message": msg}, err)
}

func (h *CommunicationHandler) batchSendRateLimitMiddleware() gin.HandlerFunc {
	return middleware.RateLimitMiddleware(middleware.RateLimitConfig{
		Scope:         "teacher-message-batch",
		IPLimiter:     nil, // Per-teacher user dimension only, avoiding false positives on shared school NAT IPs.
		TargetLimiter: h.batchSendLimiter,
		TargetKey:     middleware.AuthenticatedUserKey,
		Message:       "批量发送请求过于频繁，请稍后重试。 / Too many batch message requests. Please try again later.",
	})
}

func (h *CommunicationHandler) sendTeacherBatchMessages(c *gin.Context) {
	user := h.currentUser(c)
	ctx := c.Request.Context()
	var in service.BatchTeacherMessageInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.svc.SendTeacherBatchMessages(ctx, user, in)
	if err != nil {
		h.writeError(c, err)
		return
	}

	if !res.IdempotentReplay && h.auditSvc != nil && user != nil {
		if err := h.auditSvc.Record(ctx, service.AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "message.batch_send",
			ResourceType: "teacher_message_batch",
			ResourceID:   res.BatchID,
			AfterSnapshot: map[string]any{
				"batchId":     res.BatchID,
				"status":      res.Status,
				"totalCount":  res.TotalCount,
				"sentCount":   res.SentCount,
				"failedCount": res.FailedCount,
			},
		}); err != nil {
			h.writeError(c, err)
			return
		}
	}

	statusCode := http.StatusCreated
	if res.IdempotentReplay {
		statusCode = http.StatusOK
	}
	c.JSON(statusCode, res)
}

func (h *CommunicationHandler) getChildOverview(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.GetChildOverview(c.Request.Context(), user, c.Param("studentId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func extractParentTimezoneContext(c *gin.Context) service.ParentTimezoneContext {
	clientDate := strings.TrimSpace(c.Query("clientDate"))
	if clientDate == "" {
		clientDate = strings.TrimSpace(c.GetHeader("X-Client-Date"))
	}
	var tzOffset *int
	rawOffset := strings.TrimSpace(c.Query("tzOffset"))
	if rawOffset == "" {
		rawOffset = strings.TrimSpace(c.GetHeader("X-Timezone-Offset"))
	}
	if rawOffset != "" {
		if parsed, err := strconv.Atoi(rawOffset); err == nil {
			tzOffset = &parsed
		}
	}
	return service.ParentTimezoneContext{
		Timezone:   extractRequestTimezone(c),
		ClientDate: clientDate,
		TzOffset:   tzOffset,
	}
}

func (h *CommunicationHandler) getChildHub(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.GetChildHub(c.Request.Context(), user, c.Param("studentId"), extractParentTimezoneContext(c))
	h.writeJSON(c, http.StatusOK, res, err)
}

// getUnifiedParentFeed 返回当前家长全部已绑定子女的聚合动态流与今日待办。
func (h *CommunicationHandler) getUnifiedParentFeed(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.GetUnifiedParentFeed(c.Request.Context(), user, extractParentTimezoneContext(c))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *CommunicationHandler) listWeeklyReports(c *gin.Context) {
	user := h.currentUser(c)
	reports, err := h.svc.ListWeeklyReports(c.Request.Context(), user, c.Param("studentId"))
	h.writeJSON(c, http.StatusOK, gin.H{"reports": reports}, err)
}

func (h *CommunicationHandler) getWeeklyReport(c *gin.Context) {
	user := h.currentUser(c)
	rep, err := h.svc.GetWeeklyReport(c.Request.Context(), user, c.Param("studentId"), c.Param("reportId"))
	h.writeJSON(c, http.StatusOK, gin.H{"report": rep}, err)
}

func (h *CommunicationHandler) updateWeeklyReport(c *gin.Context) {
	user := h.currentUser(c)
	var in service.UpdateWeeklyReportInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	rep, err := h.svc.UpdateWeeklyReport(
		c.Request.Context(),
		user,
		c.Param("studentId"),
		c.Param("reportId"),
		in,
	)
	h.writeJSON(c, http.StatusOK, gin.H{"report": rep}, err)
}

func (h *CommunicationHandler) updateWeeklyReportChecklist(c *gin.Context) {
	user := h.currentUser(c)
	var in struct {
		ActionIDs []string `json:"actionIds"`
	}
	if !h.bindJSON(c, &in, false) {
		return
	}
	reportID := c.Param("reportId")
	checklistState, err := h.svc.UpdateWeeklyReportChecklist(
		c.Request.Context(),
		user,
		c.Param("studentId"),
		reportID,
		in.ActionIDs,
	)
	h.writeJSON(c, http.StatusOK, gin.H{
		"reportId":       reportID,
		"checklistState": checklistState,
	}, err)
}

func (h *CommunicationHandler) getParentWeeklyEmailSummaryPreview(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.GetParentWeeklyEmailSummaryPreview(c.Request.Context(), user, c.Param("studentId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *CommunicationHandler) sendTestParentWeeklyEmailSummary(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.SendTestParentWeeklyEmailSummary(c.Request.Context(), user, c.Param("studentId"))
	h.writeJSON(c, http.StatusOK, res, err)
}
