package handler

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

// TimetableHandler serves class & school timetable CRUD, bulk save, and quota allocation endpoints.
type TimetableHandler struct {
	baseHandler
	ttSvc *service.TimetableService
}

func NewTimetableHandler(ttSvc *service.TimetableService, authenticator *auth.Authenticator, isProduction bool) *TimetableHandler {
	return &TimetableHandler{
		baseHandler: newBaseHandler(authenticator, isProduction),
		ttSvc:       ttSvc,
	}
}

func (h *TimetableHandler) RegisterRoutes(api *gin.RouterGroup) {
	api.GET("/classes/:classId/timetable", h.authenticator.RequireAuth(), h.ListClassTimetable)
	api.POST("/classes/:classId/timetable", h.authenticator.RequireAuth("teacher", "admin"), h.CreateTimetableSlot)
	api.GET("/school/timetable", h.authenticator.RequireAuth("teacher", "admin"), h.ListSchoolTimetable)
	api.POST("/school/timetable/bulk", h.authenticator.RequireAuth("teacher", "admin"), h.BulkSaveTimetable)
	api.POST("/school/timetable/allocate-quotas", h.authenticator.RequireAuth("teacher", "admin"), h.AllocateQuotas)
	api.PUT("/timetable/:slotId", h.authenticator.RequireAuth("teacher", "admin"), h.UpdateTimetableSlot)
	api.DELETE("/timetable/:slotId", h.authenticator.RequireAuth("teacher", "admin"), h.DeleteTimetableSlot)
}

func (h *TimetableHandler) ListClassTimetable(c *gin.Context) {
	user := h.currentUser(c)
	slots, err := h.ttSvc.ListClassTimetable(c.Request.Context(), user, c.Param("classId"))
	h.writeJSON(c, http.StatusOK, gin.H{"slots": slots}, err)
}

func (h *TimetableHandler) ListSchoolTimetable(c *gin.Context) {
	user := h.currentUser(c)
	slots, err := h.ttSvc.ListSchoolTimetable(c.Request.Context(), user, service.SchoolTimetableFilters{
		ClassID:       c.Query("classId"),
		TeacherUserID: c.Query("teacherUserId"),
		TeacherName:   c.Query("teacherName"),
		Room:          c.Query("room"),
	})
	if err != nil {
		h.writeError(c, err)
		return
	}
	teachers, rooms := service.ExtractSchoolTimetableFacets(slots)
	c.JSON(http.StatusOK, gin.H{
		"slots":    slots,
		"teachers": teachers,
		"rooms":    rooms,
	})
}

func (h *TimetableHandler) CreateTimetableSlot(c *gin.Context) {
	user := h.currentUser(c)
	var body service.CreateTimetableSlotInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	slot, err := h.ttSvc.CreateTimetableSlot(c.Request.Context(), user, c.Param("classId"), body)
	h.writeJSON(c, http.StatusCreated, gin.H{"slot": slot}, err)
}

func (h *TimetableHandler) UpdateTimetableSlot(c *gin.Context) {
	user := h.currentUser(c)
	var body service.UpdateTimetableSlotInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	slot, err := h.ttSvc.UpdateTimetableSlot(c.Request.Context(), user, c.Param("slotId"), body)
	h.writeJSON(c, http.StatusOK, gin.H{"slot": slot}, err)
}

func (h *TimetableHandler) DeleteTimetableSlot(c *gin.Context) {
	user := h.currentUser(c)
	err := h.ttSvc.DeleteTimetableSlot(c.Request.Context(), user, c.Param("slotId"))
	h.writeJSON(c, http.StatusOK, gin.H{"deleted": true}, err)
}

func (h *TimetableHandler) BulkSaveTimetable(c *gin.Context) {
	user := h.currentUser(c)
	var body service.TimetableBulkSaveInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	res, err := h.ttSvc.BulkSaveTimetableSlots(c.Request.Context(), user, body)
	h.writeJSON(c, http.StatusCreated, res, err)
}

func (h *TimetableHandler) AllocateQuotas(c *gin.Context) {
	var body struct {
		Teachers     []service.TeacherQuotaSpec `json:"teachers"`
		Requirements []service.SubjectQuotaSpec `json:"requirements"`
	}
	if !h.bindJSON(c, &body, false) {
		return
	}
	if body.Teachers == nil || body.Requirements == nil {
		h.writeError(c, apierror.BadRequest("VALIDATION_ERROR", "teachers and requirements arrays are required"))
		return
	}
	res := service.AllocateTeacherQuotas(service.TeacherQuotaInput{
		Teachers:     body.Teachers,
		Requirements: body.Requirements,
	})
	c.JSON(http.StatusOK, res)
}
