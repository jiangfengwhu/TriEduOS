package handler

import (
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type CommunicationHandler struct {
	svc           *service.CommunicationService
	auditSvc      *service.AuditService
	authenticator *auth.Authenticator
	isProd        bool
}

func NewCommunicationHandler(svc *service.CommunicationService, authenticator *auth.Authenticator, isProd bool) *CommunicationHandler {
	return &CommunicationHandler{svc: svc, authenticator: authenticator, isProd: isProd}
}

func (h *CommunicationHandler) SetAuditService(auditSvc *service.AuditService) {
	h.auditSvc = auditSvc
}

func (h *CommunicationHandler) RegisterRoutes(api *gin.RouterGroup) {
	anyAuth := h.authenticator.RequireAuth()
	teacherOrAdmin := h.authenticator.RequireAuth("teacher", "admin")
	parentOnly := h.authenticator.RequireAuth("parent")
	parentOrAdmin := h.authenticator.RequireAuth("parent", "admin")
	msgRoles := h.authenticator.RequireAuth("parent", "teacher", "admin")

	// Notifications & Preferences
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

	// Home-School Messaging
	api.POST("/messages", anyAuth, h.sendDirectMessage)
	api.DELETE("/messages/:messageId/recall", msgRoles, h.recallMessage)
	api.GET("/parent/unread-summary", parentOrAdmin, h.getParentUnreadSummary)
	api.GET("/parent/children/:studentId/threads", parentOnly, h.listParentThreads)
	api.GET("/parent/children/:studentId/threads/:teacherId/messages", parentOnly, h.getParentThreadMessages)
	api.POST("/parent/children/:studentId/threads/:teacherId/messages", parentOnly, h.sendParentThreadMessage)
	api.GET("/teacher/messages/threads", teacherOrAdmin, h.listTeacherThreads)
	api.GET("/teacher/messages/threads/:studentId/:parentId", teacherOrAdmin, h.getTeacherThreadMessages)
	api.POST("/teacher/messages/threads/:studentId/:parentId", teacherOrAdmin, h.sendTeacherThreadMessage)

	// Parent Child Overview, Hub & Weekly Reports
	api.GET("/parent/children/:studentId/overview", parentOnly, h.getChildOverview)
	api.GET("/parent/children/:studentId/hub", parentOnly, h.getChildHub)
	api.GET("/parent/children/:studentId/reports", parentOnly, h.listWeeklyReports)
	api.GET("/parent/children/:studentId/reports/:reportId", parentOnly, h.getWeeklyReport)
}

func (h *CommunicationHandler) listNotifications(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	unreadParam := c.Query("unreadOnly")
	unreadOnly := unreadParam == "1" || unreadParam == "true"
	category := c.Query("category")
	limit, _ := strconv.Atoi(c.Query("limit"))
	offset, _ := strconv.Atoi(c.Query("offset"))

	res, err := h.svc.ListNotifications(c.Request.Context(), user, unreadOnly, category, limit, offset)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *CommunicationHandler) markAllNotificationsRead(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	res, err := h.svc.MarkAllNotificationsRead(c.Request.Context(), user)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *CommunicationHandler) markNotificationRead(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	item, err := h.svc.MarkNotificationRead(c.Request.Context(), user, c.Param("id"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"notification": item})
}

func (h *CommunicationHandler) getNotificationPreferences(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	pref, err := h.svc.GetNotificationPreferences(c.Request.Context(), user.ID)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"preferences": pref})
}

func (h *CommunicationHandler) updateNotificationPreferences(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.UpdateNotificationPreferencesInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	pref, err := h.svc.UpdateNotificationPreferences(c.Request.Context(), user, in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"preferences": pref})
}

func (h *CommunicationHandler) listAnnouncements(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	items, err := h.svc.ListAnnouncements(c.Request.Context(), user, c.Query("classId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"announcements": items})
}

func (h *CommunicationHandler) createAnnouncement(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.CreateAnnouncementInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	created, err := h.svc.CreateAnnouncement(c.Request.Context(), user, in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"announcement": created})
}

func (h *CommunicationHandler) updateAnnouncement(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.UpdateAnnouncementInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	updated, err := h.svc.UpdateAnnouncement(c.Request.Context(), user, c.Param("id"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"announcement": updated})
}

func (h *CommunicationHandler) remindUnreadParents(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in struct {
		ParentIDs     *[]string `json:"parentIds"`
		ParentUserIDs *[]string `json:"parentUserIds"`
	}
	if err := apierror.BindJSON(c, &in, true); err != nil {
		apierror.WriteError(c, err, h.isProd)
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
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *CommunicationHandler) pinAnnouncement(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in struct {
		IsPinned *bool `json:"isPinned"`
	}
	if err := apierror.BindJSON(c, &in, true); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.SetAnnouncementPinned(c.Request.Context(), user, c.Param("id"), in.IsPinned)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *CommunicationHandler) deleteAnnouncement(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	ctx := c.Request.Context()
	annID := c.Param("id")
	var beforeSnap map[string]any
	if h.auditSvc != nil {
		beforeSnap = h.auditSvc.LoadAnnouncementSnapshot(ctx, annID)
	}
	if err := h.svc.DeleteAnnouncement(ctx, user, annID); err != nil {
		apierror.WriteError(c, err, h.isProd)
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
			apierror.WriteError(c, err, h.isProd)
			return
		}
	}
	c.JSON(http.StatusOK, gin.H{"deleted": true})
}

func (h *CommunicationHandler) acknowledgeAnnouncement(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	res, err := h.svc.AcknowledgeAnnouncement(c.Request.Context(), user, c.Param("id"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *CommunicationHandler) getAnnouncementReceipts(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	res, err := h.svc.GetAnnouncementReceipts(c.Request.Context(), user, c.Param("id"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *CommunicationHandler) sendDirectMessage(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.DirectMessageInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	msg, err := h.svc.SendDirectMessage(c.Request.Context(), user, in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"message": msg})
}

func (h *CommunicationHandler) recallMessage(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	ctx := c.Request.Context()
	msgID := c.Param("messageId")
	var beforeSnap map[string]any
	if h.auditSvc != nil {
		beforeSnap = h.auditSvc.LoadMessageSnapshot(ctx, msgID)
	}
	res, err := h.svc.RecallMessage(ctx, user, msgID)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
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
			apierror.WriteError(c, err, h.isProd)
			return
		}
	}
	c.JSON(http.StatusOK, res)
}

func (h *CommunicationHandler) getParentUnreadSummary(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	res, err := h.svc.GetUnreadSummaryForParent(c.Request.Context(), user)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *CommunicationHandler) listParentThreads(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	res, err := h.svc.ListParentThreads(c.Request.Context(), user, c.Param("studentId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *CommunicationHandler) getParentThreadMessages(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	res, err := h.svc.GetParentThreadMessages(c.Request.Context(), user, c.Param("studentId"), c.Param("teacherId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *CommunicationHandler) sendParentThreadMessage(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.SendThreadMessageInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	msg, err := h.svc.SendParentThreadMessage(c.Request.Context(), user, c.Param("studentId"), c.Param("teacherId"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"message": msg})
}

func (h *CommunicationHandler) listTeacherThreads(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	res, err := h.svc.ListTeacherThreads(c.Request.Context(), user, c.Query("classId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *CommunicationHandler) getTeacherThreadMessages(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	res, err := h.svc.GetTeacherThreadMessages(c.Request.Context(), user, c.Param("studentId"), c.Param("parentId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *CommunicationHandler) sendTeacherThreadMessage(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.SendThreadMessageInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	msg, err := h.svc.SendTeacherThreadMessage(c.Request.Context(), user, c.Param("studentId"), c.Param("parentId"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"message": msg})
}

func (h *CommunicationHandler) getChildOverview(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	res, err := h.svc.GetChildOverview(c.Request.Context(), user, c.Param("studentId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *CommunicationHandler) getChildHub(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	res, err := h.svc.GetChildHub(c.Request.Context(), user, c.Param("studentId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *CommunicationHandler) listWeeklyReports(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	reports, err := h.svc.ListWeeklyReports(c.Request.Context(), user, c.Param("studentId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"reports": reports})
}

func (h *CommunicationHandler) getWeeklyReport(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	rep, err := h.svc.GetWeeklyReport(c.Request.Context(), user, c.Param("studentId"), c.Param("reportId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"report": rep})
}
