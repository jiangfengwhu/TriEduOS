package handler

import (
	"fmt"
	"net/http"
	"net/url"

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
	api.GET("/classes/:classId/timetable/export", h.authenticator.RequireAuth("teacher", "admin"), h.ExportClassTimetableCSV)
	api.POST("/classes/:classId/timetable", h.authenticator.RequireAuth("teacher", "admin"), h.CreateTimetableSlot)
	api.POST("/classes/:classId/timetable/copy-day", h.authenticator.RequireAuth("teacher", "admin"), h.CopyTimetableDay)
	api.GET("/classes/:classId/timetable/overrides", h.authenticator.RequireAuth(), h.ListClassTimetableOverrides)
	api.POST("/classes/:classId/timetable/overrides", h.authenticator.RequireAuth("teacher", "admin"), h.CreateTimetableDateOverride)
	api.POST("/timetable/overrides/swap", h.authenticator.RequireAuth("teacher", "admin"), h.SwapTimetableDateOverrides)
	api.DELETE("/timetable/overrides/:overrideId", h.authenticator.RequireAuth("teacher", "admin"), h.DeleteTimetableDateOverride)
	api.GET("/timetable/overrides/:overrideId/handover-pack", h.authenticator.RequireAuth("teacher", "admin"), h.GetTimetableOverrideHandoverPack)
	api.POST("/timetable/overrides/:overrideId/handover-response", h.authenticator.RequireAuth("teacher", "admin"), h.RespondTimetableOverrideHandover)
	api.POST("/timetable/overrides/:overrideId/handover-feedback", h.authenticator.RequireAuth("teacher", "admin"), h.SubmitTimetableOverrideFeedback)
	api.GET("/school/teachers", h.authenticator.RequireAuth("teacher", "admin"), h.ListSchoolTeachers)
	api.GET("/school/timetable/available-teachers", h.authenticator.RequireAuth("teacher", "admin"), h.ListAvailableTeachers)
	api.GET("/school/timetable", h.authenticator.RequireAuth("teacher", "admin"), h.ListSchoolTimetable)
	api.POST("/school/timetable/bulk", h.authenticator.RequireAuth("teacher", "admin"), h.BulkSaveTimetable)
	api.POST("/school/timetable/swap", h.authenticator.RequireAuth("teacher", "admin"), h.SwapTimetableSlots)
	api.POST("/school/timetable/allocate-quotas", h.authenticator.RequireAuth("teacher", "admin"), h.AllocateQuotas)
	api.PUT("/timetable/:slotId", h.authenticator.RequireAuth("teacher", "admin"), h.UpdateTimetableSlot)
	api.DELETE("/timetable/:slotId", h.authenticator.RequireAuth("teacher", "admin"), h.DeleteTimetableSlot)
}

func (h *TimetableHandler) ListClassTimetable(c *gin.Context) {
	user := h.currentUser(c)
	classID := c.Param("classId")
	slots, err := h.ttSvc.ListClassTimetable(c.Request.Context(), user, classID)
	if err != nil {
		h.writeError(c, err)
		return
	}
	weekStart := c.Query("weekStart")
	weekEnd := c.Query("weekEnd")
	if weekStart != "" || weekEnd != "" {
		overrides, ovErr := h.ttSvc.ListClassTimetableOverrides(c.Request.Context(), user, classID, weekStart, weekEnd)
		if ovErr != nil {
			h.writeError(c, ovErr)
			return
		}
		c.JSON(http.StatusOK, gin.H{"slots": slots, "overrides": overrides})
		return
	}
	c.JSON(http.StatusOK, gin.H{"slots": slots})
}

func (h *TimetableHandler) ExportClassTimetableCSV(c *gin.Context) {
	user := h.currentUser(c)
	filename, data, err := h.ttSvc.ExportClassTimetableCSV(c.Request.Context(), user, c.Param("classId"))
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.Header("Content-Type", "text/csv; charset=utf-8")
	c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="class-timetable.csv"; filename*=UTF-8''%s`, url.PathEscape(filename)))
	c.Header("X-Content-Type-Options", "nosniff")
	c.Data(http.StatusOK, "text/csv; charset=utf-8", data)
}

func (h *TimetableHandler) ListSchoolTeachers(c *gin.Context) {
	user := h.currentUser(c)
	teachers, err := h.ttSvc.ListSchoolTeachers(c.Request.Context(), user)
	h.writeJSON(c, http.StatusOK, gin.H{"teachers": teachers}, err)
}

func (h *TimetableHandler) ListClassTimetableOverrides(c *gin.Context) {
	user := h.currentUser(c)
	overrides, err := h.ttSvc.ListClassTimetableOverrides(
		c.Request.Context(),
		user,
		c.Param("classId"),
		c.Query("fromDate"),
		c.Query("toDate"),
	)
	h.writeJSON(c, http.StatusOK, gin.H{"overrides": overrides}, err)
}

func (h *TimetableHandler) CreateTimetableDateOverride(c *gin.Context) {
	user := h.currentUser(c)
	var body service.CreateTimetableDateOverrideInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	ov, err := h.ttSvc.CreateTimetableDateOverride(c.Request.Context(), user, c.Param("classId"), body)
	h.writeJSON(c, http.StatusCreated, gin.H{"override": ov}, err)
}

func (h *TimetableHandler) DeleteTimetableDateOverride(c *gin.Context) {
	user := h.currentUser(c)
	err := h.ttSvc.DeleteTimetableDateOverride(c.Request.Context(), user, c.Param("overrideId"))
	h.writeJSON(c, http.StatusOK, gin.H{"deleted": true}, err)
}

func (h *TimetableHandler) ListAvailableTeachers(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.ttSvc.ListAvailableTeachers(c.Request.Context(), user, service.AvailableTeachersQuery{
		Date:       c.Query("date"),
		StartTime:  c.Query("startTime"),
		EndTime:    c.Query("endTime"),
		Subject:    c.Query("subject"),
		BaseSlotID: c.Query("baseSlotId"),
		ClassID:    c.Query("classId"),
	})
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *TimetableHandler) GetTimetableOverrideHandoverPack(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.ttSvc.GetTimetableOverrideHandoverPack(c.Request.Context(), user, c.Param("overrideId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *TimetableHandler) RespondTimetableOverrideHandover(c *gin.Context) {
	user := h.currentUser(c)
	var body service.RespondHandoverInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	ov, err := h.ttSvc.RespondTimetableOverrideHandover(c.Request.Context(), user, c.Param("overrideId"), body)
	h.writeJSON(c, http.StatusOK, gin.H{"override": ov}, err)
}

func (h *TimetableHandler) SubmitTimetableOverrideFeedback(c *gin.Context) {
	user := h.currentUser(c)
	var body service.SubmitHandoverFeedbackInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	ov, err := h.ttSvc.SubmitTimetableOverrideFeedback(c.Request.Context(), user, c.Param("overrideId"), body)
	h.writeJSON(c, http.StatusOK, gin.H{"override": ov}, err)
}

func (h *TimetableHandler) SwapTimetableDateOverrides(c *gin.Context) {
	user := h.currentUser(c)
	var body service.SwapTimetableDateOverridesInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	res, err := h.ttSvc.SwapTimetableDateOverrides(c.Request.Context(), user, body)
	h.writeJSON(c, http.StatusCreated, res, err)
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

func (h *TimetableHandler) CopyTimetableDay(c *gin.Context) {
	user := h.currentUser(c)
	var body service.CopyTimetableDayInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	res, err := h.ttSvc.CopyTimetableDay(c.Request.Context(), user, c.Param("classId"), body)
	h.writeJSON(c, http.StatusCreated, res, err)
}

func (h *TimetableHandler) SwapTimetableSlots(c *gin.Context) {
	user := h.currentUser(c)
	var body service.SwapTimetableSlotsInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	res, err := h.ttSvc.SwapTimetableSlots(c.Request.Context(), user, body)
	h.writeJSON(c, http.StatusOK, res, err)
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
