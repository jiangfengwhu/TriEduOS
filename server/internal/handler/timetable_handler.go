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
	ttSvc         *service.TimetableService
	authenticator *auth.Authenticator
	isProduction  bool
}

func NewTimetableHandler(ttSvc *service.TimetableService, authenticator *auth.Authenticator, isProduction bool) *TimetableHandler {
	return &TimetableHandler{
		ttSvc:         ttSvc,
		authenticator: authenticator,
		isProduction:  isProduction,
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
	user, _ := auth.CurrentUser(c)
	slots, err := h.ttSvc.ListClassTimetable(c.Request.Context(), user, c.Param("classId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	c.JSON(http.StatusOK, gin.H{"slots": slots})
}

func (h *TimetableHandler) ListSchoolTimetable(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	slots, err := h.ttSvc.ListSchoolTimetable(c.Request.Context(), user, service.SchoolTimetableFilters{
		ClassID:       c.Query("classId"),
		TeacherUserID: c.Query("teacherUserId"),
		TeacherName:   c.Query("teacherName"),
		Room:          c.Query("room"),
	})
	if err != nil {
		apierror.WriteError(c, err, h.isProduction)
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
	user, _ := auth.CurrentUser(c)
	var body service.CreateTimetableSlotInput
	if err := apierror.BindJSON(c, &body, false); err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	slot, err := h.ttSvc.CreateTimetableSlot(c.Request.Context(), user, c.Param("classId"), body)
	if err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"slot": slot})
}

func (h *TimetableHandler) UpdateTimetableSlot(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var body service.UpdateTimetableSlotInput
	if err := apierror.BindJSON(c, &body, false); err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	slot, err := h.ttSvc.UpdateTimetableSlot(c.Request.Context(), user, c.Param("slotId"), body)
	if err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	c.JSON(http.StatusOK, gin.H{"slot": slot})
}

func (h *TimetableHandler) DeleteTimetableSlot(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	if err := h.ttSvc.DeleteTimetableSlot(c.Request.Context(), user, c.Param("slotId")); err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	c.JSON(http.StatusOK, gin.H{"deleted": true})
}

func (h *TimetableHandler) BulkSaveTimetable(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var body service.TimetableBulkSaveInput
	if err := apierror.BindJSON(c, &body, false); err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	res, err := h.ttSvc.BulkSaveTimetableSlots(c.Request.Context(), user, body)
	if err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	c.JSON(http.StatusCreated, res)
}

func (h *TimetableHandler) AllocateQuotas(c *gin.Context) {
	var body struct {
		Teachers     []service.TeacherQuotaSpec `json:"teachers"`
		Requirements []service.SubjectQuotaSpec `json:"requirements"`
	}
	if err := apierror.BindJSON(c, &body, false); err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	if body.Teachers == nil || body.Requirements == nil {
		apierror.WriteError(c, apierror.BadRequest("VALIDATION_ERROR", "teachers and requirements arrays are required"), h.isProduction)
		return
	}
	res := service.AllocateTeacherQuotas(service.TeacherQuotaInput{
		Teachers:     body.Teachers,
		Requirements: body.Requirements,
	})
	c.JSON(http.StatusOK, res)
}
