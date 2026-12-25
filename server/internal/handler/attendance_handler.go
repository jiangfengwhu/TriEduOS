package handler

import (
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

// AttendanceHandler serves attendance and student/parent leave request endpoints.
type AttendanceHandler struct {
	attSvc        *service.AttendanceService
	authenticator *auth.Authenticator
	isProduction  bool
}

func NewAttendanceHandler(attSvc *service.AttendanceService, authenticator *auth.Authenticator, isProduction bool) *AttendanceHandler {
	return &AttendanceHandler{
		attSvc:        attSvc,
		authenticator: authenticator,
		isProduction:  isProduction,
	}
}

func (h *AttendanceHandler) RegisterRoutes(api *gin.RouterGroup) {
	// Class Attendance
	api.GET("/classes/:classId/attendance", h.authenticator.RequireAuth("teacher", "admin"), h.GetClassAttendance)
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
	user, _ := auth.CurrentUser(c)
	limit, _ := strconv.Atoi(c.Query("limit"))
	offset, _ := strconv.Atoi(c.Query("offset"))

	res, err := h.attSvc.GetClassAttendance(c.Request.Context(), user, c.Param("classId"), service.AttendanceQueryOptions{
		Date:     c.Query("date"),
		FromDate: c.Query("fromDate"),
		ToDate:   c.Query("toDate"),
		Limit:    limit,
		Offset:   offset,
	})
	if err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *AttendanceHandler) BulkUpsertAttendance(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var body struct {
		RecordDate               string                        `json:"recordDate"`
		Records                  []service.BulkAttendanceEntry `json:"records"`
		NotifyGuardiansOnAnomaly bool                          `json:"notifyGuardiansOnAnomaly"`
	}
	if err := apierror.BindJSON(c, &body, false); err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}

	res, err := h.attSvc.BulkUpsertAttendance(
		c.Request.Context(),
		user,
		c.Param("classId"),
		body.RecordDate,
		body.Records,
		body.NotifyGuardiansOnAnomaly,
	)
	if err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *AttendanceHandler) ListClassLeaveRequests(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	list, err := h.attSvc.ListClassLeaveRequests(c.Request.Context(), user, c.Param("classId"), c.Query("status"))
	if err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	c.JSON(http.StatusOK, gin.H{"leaveRequests": list})
}

func (h *AttendanceHandler) ReviewLeaveRequest(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var body service.ReviewLeaveRequestInput
	if err := apierror.BindJSON(c, &body, false); err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}

	res, err := h.attSvc.ReviewClassLeaveRequest(c.Request.Context(), user, c.Param("classId"), c.Param("requestId"), body)
	if err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *AttendanceHandler) ListParentLeaveRequests(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	list, err := h.attSvc.ListParentLeaveRequests(c.Request.Context(), user, c.Param("studentId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	c.JSON(http.StatusOK, gin.H{"leaveRequests": list})
}

func (h *AttendanceHandler) CreateParentLeaveRequest(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var body service.CreateLeaveRequestInput
	if err := apierror.BindJSON(c, &body, false); err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}

	lr, err := h.attSvc.CreateParentLeaveRequest(c.Request.Context(), user, c.Param("studentId"), body)
	if err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"leaveRequest": lr})
}

func (h *AttendanceHandler) CancelParentLeaveRequest(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	lr, err := h.attSvc.CancelParentLeaveRequest(c.Request.Context(), user, c.Param("studentId"), c.Param("requestId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	c.JSON(http.StatusOK, gin.H{"leaveRequest": lr})
}
