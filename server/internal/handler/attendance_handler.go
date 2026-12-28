package handler

import (
	"fmt"
	"net/http"
	"net/url"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

// AttendanceHandler serves attendance and student/parent leave request endpoints.
type AttendanceHandler struct {
	baseHandler
	attSvc *service.AttendanceService
}

func NewAttendanceHandler(attSvc *service.AttendanceService, authenticator *auth.Authenticator, isProduction bool) *AttendanceHandler {
	return &AttendanceHandler{
		baseHandler: newBaseHandler(authenticator, isProduction),
		attSvc:      attSvc,
	}
}

func (h *AttendanceHandler) RegisterRoutes(api *gin.RouterGroup) {
	// Class Attendance
	api.GET("/classes/:classId/attendance", h.authenticator.RequireAuth("teacher", "admin"), h.GetClassAttendance)
	api.GET("/classes/:classId/attendance/export", h.authenticator.RequireAuth("teacher", "admin"), h.ExportClassAttendanceCSV)
	api.POST("/classes/:classId/attendance/bulk", h.authenticator.RequireAuth("teacher", "admin"), h.BulkUpsertAttendance)

	// Class Leave Requests (Teacher Review)
	api.GET("/classes/:classId/leave-requests", h.authenticator.RequireAuth("teacher", "admin"), h.ListClassLeaveRequests)
	api.PATCH("/classes/:classId/leave-requests/:requestId/review", h.authenticator.RequireAuth("teacher", "admin"), h.ReviewLeaveRequest)

	// Parent Leave Requests
	api.GET("/parent/children/:studentId/leave-requests", h.authenticator.RequireAuth("parent"), h.ListParentLeaveRequests)
	api.POST("/parent/children/:studentId/leave-requests", h.authenticator.RequireAuth("parent"), h.CreateParentLeaveRequest)
	api.PATCH("/parent/children/:studentId/leave-requests/:requestId/cancel", h.authenticator.RequireAuth("parent"), h.CancelParentLeaveRequest)
}

func (h *AttendanceHandler) GetClassAttendance(c *gin.Context) {
	user := h.currentUser(c)
	limit := parseIntQuery(c, "limit", 0)
	offset := parseIntQuery(c, "offset", 0)

	var slotPtr *string
	if rawSlot, ok := c.GetQuery("timetableSlotId"); ok {
		slotPtr = &rawSlot
	}

	res, err := h.attSvc.GetClassAttendance(c.Request.Context(), user, c.Param("classId"), service.AttendanceQueryOptions{
		Date:            c.Query("date"),
		FromDate:        c.Query("fromDate"),
		ToDate:          c.Query("toDate"),
		TimetableSlotID: slotPtr,
		Limit:           limit,
		Offset:          offset,
	})
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AttendanceHandler) ExportClassAttendanceCSV(c *gin.Context) {
	user := h.currentUser(c)
	var slotPtr *string
	if rawSlot, ok := c.GetQuery("timetableSlotId"); ok {
		slotPtr = &rawSlot
	}
	filename, data, err := h.attSvc.ExportClassAttendanceCSV(c.Request.Context(), user, c.Param("classId"), service.AttendanceQueryOptions{
		Date:            c.Query("date"),
		FromDate:        c.Query("fromDate"),
		ToDate:          c.Query("toDate"),
		TimetableSlotID: slotPtr,
	})
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.Header("Content-Type", "text/csv; charset=utf-8")
	c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="class-attendance.csv"; filename*=UTF-8''%s`, url.PathEscape(filename)))
	c.Header("X-Content-Type-Options", "nosniff")
	c.Data(http.StatusOK, "text/csv; charset=utf-8", data)
}

func (h *AttendanceHandler) BulkUpsertAttendance(c *gin.Context) {
	user := h.currentUser(c)
	var body struct {
		RecordDate               string                        `json:"recordDate"`
		TimetableSlotID          string                        `json:"timetableSlotId"`
		PeriodLabel              string                        `json:"periodLabel"`
		Records                  []service.BulkAttendanceEntry `json:"records"`
		NotifyGuardiansOnAnomaly bool                          `json:"notifyGuardiansOnAnomaly"`
	}
	if !h.bindJSON(c, &body, false) {
		return
	}

	res, err := h.attSvc.BulkUpsertAttendanceForSlot(
		c.Request.Context(),
		user,
		c.Param("classId"),
		body.RecordDate,
		body.TimetableSlotID,
		body.PeriodLabel,
		body.Records,
		body.NotifyGuardiansOnAnomaly,
	)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AttendanceHandler) ListClassLeaveRequests(c *gin.Context) {
	user := h.currentUser(c)
	list, err := h.attSvc.ListClassLeaveRequests(c.Request.Context(), user, c.Param("classId"), c.Query("status"))
	h.writeJSON(c, http.StatusOK, gin.H{"leaveRequests": list}, err)
}

func (h *AttendanceHandler) ReviewLeaveRequest(c *gin.Context) {
	user := h.currentUser(c)
	var body service.ReviewLeaveRequestInput
	if !h.bindJSON(c, &body, false) {
		return
	}

	res, err := h.attSvc.ReviewClassLeaveRequest(c.Request.Context(), user, c.Param("classId"), c.Param("requestId"), body)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AttendanceHandler) ListParentLeaveRequests(c *gin.Context) {
	user := h.currentUser(c)
	list, err := h.attSvc.ListParentLeaveRequests(c.Request.Context(), user, c.Param("studentId"))
	h.writeJSON(c, http.StatusOK, gin.H{"leaveRequests": list}, err)
}

func (h *AttendanceHandler) CreateParentLeaveRequest(c *gin.Context) {
	user := h.currentUser(c)
	var body service.CreateLeaveRequestInput
	if !h.bindJSON(c, &body, false) {
		return
	}

	lr, err := h.attSvc.CreateParentLeaveRequest(c.Request.Context(), user, c.Param("studentId"), body)
	h.writeJSON(c, http.StatusCreated, gin.H{"leaveRequest": lr}, err)
}

func (h *AttendanceHandler) CancelParentLeaveRequest(c *gin.Context) {
	user := h.currentUser(c)
	lr, err := h.attSvc.CancelParentLeaveRequest(c.Request.Context(), user, c.Param("studentId"), c.Param("requestId"))
	h.writeJSON(c, http.StatusOK, gin.H{"leaveRequest": lr}, err)
}
