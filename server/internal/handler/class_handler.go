package handler

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

// ClassHandler serves /api/classes/*, invite codes, enrollment, and class roster endpoints.
type ClassHandler struct {
	classSvc        *service.ClassService
	authenticator   *auth.Authenticator
	isProduction    bool
	joinRateLimiter gin.HandlerFunc
}

func NewClassHandler(classSvc *service.ClassService, authenticator *auth.Authenticator, isProduction bool) *ClassHandler {
	return &ClassHandler{
		classSvc:        classSvc,
		authenticator:   authenticator,
		isProduction:    isProduction,
		joinRateLimiter: middleware.NewDefaultAuthRateLimiters().JoinClass,
	}
}

// SetJoinRateLimiter overrides the rate-limit middleware for POST /api/classes/join.
func (h *ClassHandler) SetJoinRateLimiter(mw gin.HandlerFunc) {
	if h != nil && mw != nil {
		h.joinRateLimiter = mw
	}
}

func (h *ClassHandler) RegisterRoutes(api *gin.RouterGroup) {
	joinLimiter := h.joinRateLimiter
	if joinLimiter == nil {
		joinLimiter = middleware.NewDefaultAuthRateLimiters().JoinClass
	}
	api.GET("/classes", h.authenticator.RequireAuth("teacher", "student", "admin"), h.ListClasses)
	api.POST("/classes", h.authenticator.RequireAuth("teacher", "admin"), h.CreateClass)
	api.POST("/classes/join", h.authenticator.RequireAuth("student"), joinLimiter, h.JoinClass)
	api.GET("/classes/:classId/invite-code", h.authenticator.RequireAuth("teacher", "admin"), h.GetInviteCode)
	api.POST("/classes/:classId/invite-code/rotate", h.authenticator.RequireAuth("teacher", "admin"), h.RotateInviteCode)
	api.PATCH("/classes/:classId/invite-code", h.authenticator.RequireAuth("teacher", "admin"), h.UpdateInviteCode)

	// Class Roster
	api.GET("/classes/:classId/students", h.authenticator.RequireAuth("teacher", "admin"), h.ListClassStudents)
	api.DELETE("/classes/:classId/students/:studentId", h.authenticator.RequireAuth("teacher", "admin"), h.RemoveStudentFromClass)
	api.POST("/classes/:classId/students/import", h.authenticator.RequireAuth("teacher", "admin"), h.BatchImportStudents)
}

func (h *ClassHandler) ListClasses(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	classes, err := h.classSvc.ListClassesForUser(c.Request.Context(), user)
	if err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	c.JSON(http.StatusOK, gin.H{"classes": classes})
}

func (h *ClassHandler) CreateClass(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var body service.CreateClassInput
	if err := apierror.BindJSON(c, &body, false); err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	schoolClass, inviteCode, err := h.classSvc.CreateClass(c.Request.Context(), user, body)
	if err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"class": schoolClass, "inviteCode": inviteCode})
}

func (h *ClassHandler) GetInviteCode(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	inviteCode, err := h.classSvc.GetOrCreateClassInviteCode(c.Request.Context(), user, c.Param("classId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	c.JSON(http.StatusOK, gin.H{"inviteCode": inviteCode})
}

func (h *ClassHandler) RotateInviteCode(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	inviteCode, err := h.classSvc.RotateClassInviteCode(c.Request.Context(), user, c.Param("classId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	c.JSON(http.StatusOK, gin.H{"inviteCode": inviteCode})
}

func (h *ClassHandler) UpdateInviteCode(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var body service.UpdateInviteCodeInput
	if err := apierror.BindJSON(c, &body, false); err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	inviteCode, err := h.classSvc.UpdateClassInviteCode(c.Request.Context(), user, c.Param("classId"), body)
	if err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	c.JSON(http.StatusOK, gin.H{"inviteCode": inviteCode})
}

func (h *ClassHandler) JoinClass(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var body struct {
		Code string `json:"code"`
	}
	if err := apierror.BindJSON(c, &body, false); err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	res, err := h.classSvc.JoinClassByCode(c.Request.Context(), user, body.Code)
	if err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"class":           res.SchoolClass,
		"enrolled":        true,
		"alreadyEnrolled": res.AlreadyEnrolled,
	})
}

func (h *ClassHandler) ListClassStudents(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	students, err := h.classSvc.ListClassStudents(c.Request.Context(), user, c.Param("classId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	c.JSON(http.StatusOK, gin.H{"students": students})
}

func (h *ClassHandler) RemoveStudentFromClass(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	classID := c.Param("classId")
	studentID := c.Param("studentId")
	if err := h.classSvc.RemoveStudentFromClass(c.Request.Context(), user, classID, studentID); err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	c.JSON(http.StatusOK, gin.H{"removed": true, "classId": classID, "studentId": studentID})
}

func (h *ClassHandler) BatchImportStudents(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var body struct {
		Emails []string `json:"emails"`
	}
	if err := apierror.BindJSON(c, &body, false); err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	res, err := h.classSvc.BatchImportClassStudents(c.Request.Context(), user, c.Param("classId"), body.Emails)
	if err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	c.JSON(http.StatusOK, res)
}
