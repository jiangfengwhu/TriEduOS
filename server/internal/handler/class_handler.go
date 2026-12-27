package handler

import (
	"fmt"
	"net/http"
	"net/url"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

// ClassHandler serves /api/classes/*, invite codes, enrollment, and class roster endpoints.
type ClassHandler struct {
	baseHandler
	classSvc        *service.ClassService
	joinRateLimiter gin.HandlerFunc
}

func NewClassHandler(classSvc *service.ClassService, authenticator *auth.Authenticator, isProduction bool) *ClassHandler {
	return &ClassHandler{
		baseHandler:     newBaseHandler(authenticator, isProduction),
		classSvc:        classSvc,
		joinRateLimiter: middleware.NewDefaultAuthRateLimiters().JoinClass,
	}
}

func (h *ClassHandler) RegisterRoutes(api *gin.RouterGroup) {
	joinLimiter := h.joinRateLimiter
	if joinLimiter == nil {
		joinLimiter = middleware.NewDefaultAuthRateLimiters().JoinClass
	}
	api.GET("/classes", h.authenticator.RequireAuth("teacher", "student", "admin"), h.ListClasses)
	api.POST("/classes", h.authenticator.RequireAuth("teacher", "admin"), h.CreateClass)
	api.PATCH("/classes/:classId", h.authenticator.RequireAuth("teacher", "admin"), h.UpdateClass)
	api.POST("/classes/:classId/archive", h.authenticator.RequireAuth("teacher", "admin"), h.ArchiveClass)
	api.POST("/classes/:classId/restore", h.authenticator.RequireAuth("teacher", "admin"), h.RestoreClass)
	api.POST("/classes/:classId/promote", h.authenticator.RequireAuth("teacher", "admin"), h.PromoteClass)
	api.POST("/classes/join", h.authenticator.RequireAuth("student"), joinLimiter, h.JoinClass)
	api.GET("/classes/:classId/invite-code", h.authenticator.RequireAuth("teacher", "admin"), h.GetInviteCode)
	api.POST("/classes/:classId/invite-code/rotate", h.authenticator.RequireAuth("teacher", "admin"), h.RotateInviteCode)
	api.PATCH("/classes/:classId/invite-code", h.authenticator.RequireAuth("teacher", "admin"), h.UpdateInviteCode)

	// Class Collaborators
	api.GET("/classes/:classId/teachers", h.authenticator.RequireAuth("teacher", "admin"), h.ListClassTeachers)
	api.POST("/classes/:classId/teachers", h.authenticator.RequireAuth("teacher", "admin"), h.AddClassTeacher)
	api.DELETE("/classes/:classId/teachers/:teacherId", h.authenticator.RequireAuth("teacher", "admin"), h.RemoveClassTeacher)

	// Class Roster
	api.GET("/classes/:classId/students", h.authenticator.RequireAuth("teacher", "admin"), h.ListClassStudents)
	api.GET("/classes/:classId/students/export", h.authenticator.RequireAuth("teacher", "admin"), h.ExportClassStudentsCSV)
	api.DELETE("/classes/:classId/students/:studentId", h.authenticator.RequireAuth("teacher", "admin"), h.RemoveStudentFromClass)
	api.POST("/classes/:classId/students/:studentId/reset-password", h.authenticator.RequireAuth("teacher", "admin"), h.ResetClassStudentPassword)
	api.POST("/classes/:classId/students/import", h.authenticator.RequireAuth("teacher", "admin"), h.BatchImportStudents)
	api.GET("/classes/:classId/pre-invites", h.authenticator.RequireAuth("teacher", "admin"), h.ListClassPreInvites)
	api.DELETE("/classes/:classId/pre-invites/:preInviteId", h.authenticator.RequireAuth("teacher", "admin"), h.RevokeClassPreInvite)

	// Class Study Groups
	api.GET("/classes/:classId/study-groups", h.authenticator.RequireAuth("teacher", "admin"), h.ListClassStudyGroups)
	api.POST("/classes/:classId/study-groups", h.authenticator.RequireAuth("teacher", "admin"), h.CreateClassStudyGroup)
	api.PUT("/classes/:classId/study-groups/:groupId", h.authenticator.RequireAuth("teacher", "admin"), h.UpdateClassStudyGroup)
	api.DELETE("/classes/:classId/study-groups/:groupId", h.authenticator.RequireAuth("teacher", "admin"), h.DeleteClassStudyGroup)
}

func (h *ClassHandler) ListClasses(c *gin.Context) {
	user := h.currentUser(c)
	status := c.Query("status")
	classes, err := h.classSvc.ListClassesForUserWithStatus(c.Request.Context(), user, status)
	h.writeJSON(c, http.StatusOK, gin.H{"classes": classes}, err)
}

func (h *ClassHandler) UpdateClass(c *gin.Context) {
	user := h.currentUser(c)
	var body service.UpdateClassInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	updated, err := h.classSvc.UpdateClass(c.Request.Context(), user, c.Param("classId"), body)
	h.writeJSON(c, http.StatusOK, gin.H{"class": updated}, err)
}

func (h *ClassHandler) ArchiveClass(c *gin.Context) {
	user := h.currentUser(c)
	archived, err := h.classSvc.ArchiveClass(c.Request.Context(), user, c.Param("classId"))
	h.writeJSON(c, http.StatusOK, gin.H{"class": archived}, err)
}

func (h *ClassHandler) RestoreClass(c *gin.Context) {
	user := h.currentUser(c)
	restored, err := h.classSvc.RestoreClass(c.Request.Context(), user, c.Param("classId"))
	h.writeJSON(c, http.StatusOK, gin.H{"class": restored}, err)
}

func (h *ClassHandler) PromoteClass(c *gin.Context) {
	user := h.currentUser(c)
	var body service.PromoteClassInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	res, err := h.classSvc.PromoteClass(c.Request.Context(), user, c.Param("classId"), body)
	h.writeJSON(c, http.StatusCreated, res, err)
}

func (h *ClassHandler) ListClassTeachers(c *gin.Context) {
	user := h.currentUser(c)
	teachers, err := h.classSvc.ListClassTeachers(c.Request.Context(), user, c.Param("classId"))
	h.writeJSON(c, http.StatusOK, gin.H{"teachers": teachers}, err)
}

func (h *ClassHandler) AddClassTeacher(c *gin.Context) {
	user := h.currentUser(c)
	var body service.AddClassTeacherInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	teacher, err := h.classSvc.AddClassTeacher(c.Request.Context(), user, c.Param("classId"), body)
	h.writeJSON(c, http.StatusCreated, gin.H{"teacher": teacher}, err)
}

func (h *ClassHandler) RemoveClassTeacher(c *gin.Context) {
	user := h.currentUser(c)
	classID := c.Param("classId")
	teacherID := c.Param("teacherId")
	err := h.classSvc.RemoveClassTeacher(c.Request.Context(), user, classID, teacherID)
	h.writeJSON(c, http.StatusOK, gin.H{"removed": true, "classId": classID, "teacherId": teacherID}, err)
}

func (h *ClassHandler) ExportClassStudentsCSV(c *gin.Context) {
	user := h.currentUser(c)
	filename, data, err := h.classSvc.ExportClassStudentsCSV(c.Request.Context(), user, c.Param("classId"))
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.Header("Content-Type", "text/csv; charset=utf-8")
	c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="class-roster.csv"; filename*=UTF-8''%s`, url.PathEscape(filename)))
	c.Header("X-Content-Type-Options", "nosniff")
	c.Data(http.StatusOK, "text/csv; charset=utf-8", data)
}

func (h *ClassHandler) CreateClass(c *gin.Context) {
	user := h.currentUser(c)
	var body service.CreateClassInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	schoolClass, inviteCode, err := h.classSvc.CreateClass(c.Request.Context(), user, body)
	h.writeJSON(c, http.StatusCreated, gin.H{"class": schoolClass, "inviteCode": inviteCode}, err)
}

func (h *ClassHandler) GetInviteCode(c *gin.Context) {
	user := h.currentUser(c)
	inviteCode, err := h.classSvc.GetOrCreateClassInviteCode(c.Request.Context(), user, c.Param("classId"))
	h.writeJSON(c, http.StatusOK, gin.H{"inviteCode": inviteCode}, err)
}

func (h *ClassHandler) RotateInviteCode(c *gin.Context) {
	user := h.currentUser(c)
	inviteCode, err := h.classSvc.RotateClassInviteCode(c.Request.Context(), user, c.Param("classId"))
	h.writeJSON(c, http.StatusOK, gin.H{"inviteCode": inviteCode}, err)
}

func (h *ClassHandler) UpdateInviteCode(c *gin.Context) {
	user := h.currentUser(c)
	var body service.UpdateInviteCodeInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	inviteCode, err := h.classSvc.UpdateClassInviteCode(c.Request.Context(), user, c.Param("classId"), body)
	h.writeJSON(c, http.StatusOK, gin.H{"inviteCode": inviteCode}, err)
}

func (h *ClassHandler) JoinClass(c *gin.Context) {
	user := h.currentUser(c)
	var body struct {
		Code string `json:"code"`
	}
	if !h.bindJSON(c, &body, false) {
		return
	}
	res, err := h.classSvc.JoinClassByCode(c.Request.Context(), user, body.Code)
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"class":           res.SchoolClass,
		"enrolled":        true,
		"alreadyEnrolled": res.AlreadyEnrolled,
	})
}

func (h *ClassHandler) ListClassStudents(c *gin.Context) {
	user := h.currentUser(c)
	students, err := h.classSvc.ListClassStudents(c.Request.Context(), user, c.Param("classId"))
	h.writeJSON(c, http.StatusOK, gin.H{"students": students}, err)
}

func (h *ClassHandler) RemoveStudentFromClass(c *gin.Context) {
	user := h.currentUser(c)
	classID := c.Param("classId")
	studentID := c.Param("studentId")
	err := h.classSvc.RemoveStudentFromClass(c.Request.Context(), user, classID, studentID)
	h.writeJSON(c, http.StatusOK, gin.H{"removed": true, "classId": classID, "studentId": studentID}, err)
}

func (h *ClassHandler) ResetClassStudentPassword(c *gin.Context) {
	user := h.currentUser(c)
	var body service.ResetClassStudentPasswordInput
	if !h.bindJSON(c, &body, true) {
		return
	}
	res, err := h.classSvc.ResetClassStudentPassword(c.Request.Context(), user, c.Param("classId"), c.Param("studentId"), body)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *ClassHandler) BatchImportStudents(c *gin.Context) {
	user := h.currentUser(c)
	var body struct {
		Emails []string                             `json:"emails"`
		Items  []service.BatchImportStudentRowInput `json:"items"`
	}
	if !h.bindJSON(c, &body, false) {
		return
	}
	var (
		res *service.BatchImportStudentsResult
		err error
	)
	if len(body.Items) > 0 {
		res, err = h.classSvc.BatchImportClassStudentRows(c.Request.Context(), user, c.Param("classId"), body.Items)
	} else {
		res, err = h.classSvc.BatchImportClassStudents(c.Request.Context(), user, c.Param("classId"), body.Emails)
	}
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *ClassHandler) ListClassPreInvites(c *gin.Context) {
	user := h.currentUser(c)
	preInvites, err := h.classSvc.ListClassPreInvites(c.Request.Context(), user, c.Param("classId"))
	h.writeJSON(c, http.StatusOK, gin.H{"preInvites": preInvites}, err)
}

func (h *ClassHandler) RevokeClassPreInvite(c *gin.Context) {
	user := h.currentUser(c)
	classID := c.Param("classId")
	preInviteID := c.Param("preInviteId")
	err := h.classSvc.RevokeClassPreInvite(c.Request.Context(), user, classID, preInviteID)
	h.writeJSON(c, http.StatusOK, gin.H{"revoked": true, "classId": classID, "preInviteId": preInviteID}, err)
}

func (h *ClassHandler) ListClassStudyGroups(c *gin.Context) {
	user := h.currentUser(c)
	groups, err := h.classSvc.ListClassStudyGroups(c.Request.Context(), user, c.Param("classId"))
	h.writeJSON(c, http.StatusOK, gin.H{"studyGroups": groups}, err)
}

func (h *ClassHandler) CreateClassStudyGroup(c *gin.Context) {
	user := h.currentUser(c)
	var body service.StudyGroupInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	group, err := h.classSvc.CreateClassStudyGroup(c.Request.Context(), user, c.Param("classId"), body)
	h.writeJSON(c, http.StatusCreated, gin.H{"studyGroup": group}, err)
}

func (h *ClassHandler) UpdateClassStudyGroup(c *gin.Context) {
	user := h.currentUser(c)
	var body service.StudyGroupInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	group, err := h.classSvc.UpdateClassStudyGroup(c.Request.Context(), user, c.Param("classId"), c.Param("groupId"), body)
	h.writeJSON(c, http.StatusOK, gin.H{"studyGroup": group}, err)
}

func (h *ClassHandler) DeleteClassStudyGroup(c *gin.Context) {
	user := h.currentUser(c)
	classID := c.Param("classId")
	groupID := c.Param("groupId")
	err := h.classSvc.DeleteClassStudyGroup(c.Request.Context(), user, classID, groupID)
	h.writeJSON(c, http.StatusOK, gin.H{"deleted": true, "classId": classID, "groupId": groupID}, err)
}
