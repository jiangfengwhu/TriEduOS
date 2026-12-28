package handler

import (
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

// ParentConferenceHandler 提供教师端家长会发布/管理与家长端自助预约/改约/取消 HTTP 接口。
type ParentConferenceHandler struct {
	baseHandler
	svc           *service.ParentConferenceService
	remindLimiter *middleware.BoundedRateLimiter
}

// NewParentConferenceHandler 构造家长会预约处理器。
func NewParentConferenceHandler(
	svc *service.ParentConferenceService,
	authenticator *auth.Authenticator,
	isProd bool,
) *ParentConferenceHandler {
	return &ParentConferenceHandler{
		baseHandler:   newBaseHandler(authenticator, isProd),
		svc:           svc,
		remindLimiter: middleware.NewBoundedRateLimiter(10, time.Minute, middleware.DefaultMaxRateLimitEntries),
	}
}

// SetRemindRateLimiter 允许注入自定义限流器（复用 batchSendLimiter 或单测覆盖）。
func (h *ParentConferenceHandler) SetRemindRateLimiter(limiter *middleware.BoundedRateLimiter) {
	if limiter != nil {
		h.remindLimiter = limiter
	}
}

func (h *ParentConferenceHandler) remindRateLimitMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		if h.remindLimiter == nil {
			c.Next()
			return
		}
		key := c.ClientIP()
		if user := h.currentUser(c); user != nil {
			key = user.ID
		}
		if allowed, retryAfter := h.remindLimiter.Allow(key); !allowed {
			retrySec := int(retryAfter.Seconds()) + 1
			h.writeError(c, apierror.WithDetails(
				http.StatusTooManyRequests,
				"RATE_LIMITED",
				"Too many reminder requests, please try again shortly",
				map[string]any{"retryAfterSeconds": retrySec},
			))
			c.Abort()
			return
		}
		c.Next()
	}
}

// RegisterRoutes 将家长会预约路由挂载至 /api 路由组。
func (h *ParentConferenceHandler) RegisterRoutes(api *gin.RouterGroup) {
	teacherOrAdmin := h.authenticator.RequireAuth("teacher", "admin")
	parentOnly := h.authenticator.RequireAuth("parent")

	// 教师端：一键拆档预览、发布/管理活动、取消单档、催约未预约家长
	api.POST("/teacher/conferences/preview", teacherOrAdmin, h.previewSlots)
	api.GET("/teacher/conferences", teacherOrAdmin, h.listTeacherEvents)
	api.POST("/teacher/conferences", teacherOrAdmin, h.createEvent)
	api.GET("/teacher/conferences/:eventId", teacherOrAdmin, h.getTeacherEventDetail)
	api.PATCH("/teacher/conferences/:eventId", teacherOrAdmin, h.updateEvent)
	api.POST("/teacher/conferences/:eventId/slots/:slotId/cancel", teacherOrAdmin, h.cancelSlot)
	api.POST("/teacher/conferences/:eventId/remind-unbooked", teacherOrAdmin, h.remindRateLimitMiddleware(), h.remindUnbooked)

	// 家长端：查询孩子班级开放活动、自助抢约、原子改约、取消预约
	api.GET("/parent/children/:studentId/conferences", parentOnly, h.listParentEvents)
	api.POST("/parent/conferences/:eventId/bookings", parentOnly, h.bookSlot)
	api.PATCH("/parent/conferences/bookings/:bookingId", parentOnly, h.rescheduleBooking)
	api.DELETE("/parent/conferences/bookings/:bookingId", parentOnly, h.cancelBooking)
}

func (h *ParentConferenceHandler) previewSlots(c *gin.Context) {
	user := h.currentUser(c)
	var req service.ConferenceSlotPreviewRequest
	if !h.bindJSON(c, &req, false) {
		return
	}
	res, err := h.svc.PreviewSlotsAndConflicts(c.Request.Context(), user, req)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *ParentConferenceHandler) listTeacherEvents(c *gin.Context) {
	user := h.currentUser(c)
	classID := c.Query("classId")
	events, err := h.svc.ListTeacherEvents(c.Request.Context(), user, classID)
	h.writeJSON(c, http.StatusOK, gin.H{"events": events}, err)
}

func (h *ParentConferenceHandler) createEvent(c *gin.Context) {
	user := h.currentUser(c)
	var req service.CreateConferenceEventRequest
	if !h.bindJSON(c, &req, false) {
		return
	}
	res, err := h.svc.CreateEvent(c.Request.Context(), user, req)
	h.writeJSON(c, http.StatusCreated, res, err)
}

func (h *ParentConferenceHandler) getTeacherEventDetail(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.GetTeacherEventDetail(c.Request.Context(), user, c.Param("eventId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *ParentConferenceHandler) updateEvent(c *gin.Context) {
	user := h.currentUser(c)
	var req service.UpdateConferenceEventRequest
	if !h.bindJSON(c, &req, false) {
		return
	}
	ev, err := h.svc.UpdateEvent(c.Request.Context(), user, c.Param("eventId"), req)
	h.writeJSON(c, http.StatusOK, gin.H{"event": ev}, err)
}

func (h *ParentConferenceHandler) cancelSlot(c *gin.Context) {
	user := h.currentUser(c)
	var body struct {
		Reason string `json:"reason"`
	}
	if !h.bindJSON(c, &body, true) {
		return
	}
	res, err := h.svc.CancelSlot(c.Request.Context(), user, c.Param("eventId"), c.Param("slotId"), body.Reason)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *ParentConferenceHandler) remindUnbooked(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.RemindUnbookedParents(c.Request.Context(), user, c.Param("eventId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *ParentConferenceHandler) listParentEvents(c *gin.Context) {
	user := h.currentUser(c)
	items, err := h.svc.ListParentEvents(c.Request.Context(), user, c.Param("studentId"))
	h.writeJSON(c, http.StatusOK, gin.H{"conferences": items}, err)
}

func (h *ParentConferenceHandler) bookSlot(c *gin.Context) {
	user := h.currentUser(c)
	var req service.ParentBookSlotRequest
	if !h.bindJSON(c, &req, false) {
		return
	}
	booking, err := h.svc.BookSlot(c.Request.Context(), user, c.Param("eventId"), req)
	h.writeJSON(c, http.StatusCreated, gin.H{"booking": booking}, err)
}

func (h *ParentConferenceHandler) rescheduleBooking(c *gin.Context) {
	user := h.currentUser(c)
	var req service.ParentRescheduleBookingRequest
	if !h.bindJSON(c, &req, false) {
		return
	}
	booking, err := h.svc.RescheduleBooking(c.Request.Context(), user, c.Param("bookingId"), req)
	h.writeJSON(c, http.StatusOK, gin.H{"booking": booking}, err)
}

func (h *ParentConferenceHandler) cancelBooking(c *gin.Context) {
	user := h.currentUser(c)
	err := h.svc.CancelBooking(c.Request.Context(), user, c.Param("bookingId"))
	h.writeJSON(c, http.StatusOK, gin.H{"cancelled": true}, err)
}
